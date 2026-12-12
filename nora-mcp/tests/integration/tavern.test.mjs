import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

async function readJsonBody(req) {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString('utf8');
    return raw ? JSON.parse(raw) : {};
}

function sendJson(res, status, body, headers = {}) {
    res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
    res.end(JSON.stringify(body));
}

test('stdio MCP → isolated HTTP enforces CSRF/cookies, confirm gates, model-call guard, and instance isolation', async t => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'nora-mcp-e2e-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const directories = {
        root,
        characters: path.join(root, 'characters'),
        uploads: path.join(root, 'uploads'),
        backgrounds: path.join(root, 'backgrounds'),
    };
    for (const dir of Object.values(directories)) await fs.mkdir(dir, { recursive: true });

    const serverFile = fileURLToPath(new URL('../../dist/server.js', import.meta.url));
    const operations = new Map();
    const worlds = new Map();
    const controlClients = [{ clientId: 'fixture-client-1', worldId: 'world:fixture-1', sessionId: 'session:fixture-1' }];
    const controlOps = new Map();
    const sessionMessages = [
        { id: 0, is_user: true, text: 'fixture 0' },
        { id: 1, is_user: false, text: 'fixture 1' },
        { id: 2, is_user: true, text: 'fixture 2' },
        { id: 3, is_user: false, text: 'fixture 3' },
    ];
    let sessionSignature = 'a'.repeat(64);
    let advertisedRoot = root;
    let csrfRejections = 0;

    const server = http.createServer(async (req, res) => {
        const url = new URL(req.url, 'http://127.0.0.1');
        if (req.method === 'GET' && url.pathname === '/csrf-token') {
            return sendJson(res, 200, { token: 'fixture-token' }, { 'Set-Cookie': 'session=fixture; Path=/' });
        }
        if (req.method === 'GET' && url.pathname === '/api/nora-worlds-v2/status') {
            return sendJson(res, 200, { enabled: true, schema: 2, userDataRoot: advertisedRoot });
        }
        if (req.method !== 'GET' && (req.headers['x-csrf-token'] !== 'fixture-token' || !req.headers.cookie?.includes('session=fixture'))) {
            csrfRejections++;
            return sendJson(res, 403, { error: 'Invalid CSRF token' });
        }

        if (req.method === 'GET' && url.pathname === '/api/nora-worlds-v2/worlds') {
            return sendJson(res, 200, { worlds: [...worlds.values()] });
        }
        if (req.method === 'POST' && url.pathname === '/api/nora-worlds-v2/worlds') {
            const body = await readJsonBody(req);
            const idempotencyKey = body.idempotency_key || body.idempotencyKey;
            const existing = operations.get(idempotencyKey);
            if (existing) return sendJson(res, 200, { operation: existing });
            const worldId = 'world:fixture-1';
            const sessionId = 'session:fixture-1';
            const op = { operation_id: `op:${idempotencyKey}`, status: 'COMPLETED', world_id: worldId };
            operations.set(idempotencyKey, op);
            worlds.set(worldId, {
                world_id: worldId,
                name: body.name,
                sessions: { default_session_id: sessionId, items: [{ session_id: sessionId }] },
            });
            return sendJson(res, 200, { operation: op });
        }
        if (req.method === 'GET' && url.pathname.startsWith('/api/nora-worlds-v2/operations/')) {
            const opId = decodeURIComponent(url.pathname.split('/').pop());
            const op = [...operations.values()].find(item => item.operation_id === opId);
            return sendJson(res, op ? 200 : 404, op ? { operation: op } : { error: 'Not found' });
        }
        if (req.method === 'POST' && url.pathname === '/api/nora-story-ledger/inspect') {
            return sendJson(res, 200, {
                totalTurns: Math.floor(sessionMessages.length / 2),
                messages: sessionMessages,
                running: false,
                expectedSignature: sessionSignature,
            });
        }
        if (req.method === 'POST' && url.pathname === '/api/nora-story-ledger/edit') {
            const body = await readJsonBody(req);
            if (body.expectedSignature !== sessionSignature) {
                return sendJson(res, 409, { code: 'NORA_LEDGER_EDIT_STALE', error: 'Stale signature' });
            }
            sessionMessages.splice(body.messageId + 1);
            sessionMessages[body.messageId].text = body.text;
            sessionSignature = 'b'.repeat(64);
            return sendJson(res, 200, { saved: true, frontendApplied: false });
        }
        if (req.method === 'GET' && url.pathname === '/api/nora-controls/clients') {
            return sendJson(res, 200, { clients: controlClients });
        }
        if (req.method === 'GET' && url.pathname === '/api/nora-controls/catalog') {
            return sendJson(res, 200, {
                actions: {
                    'mvu.enabled': { model: true, readOnly: false },
                    'world.inspect': { readOnly: true },
                    'models.select': { readOnly: false },
                },
            });
        }
        if (req.method === 'POST' && (url.pathname === '/api/nora-controls/read' || url.pathname === '/api/nora-controls/execute')) {
            const body = await readJsonBody(req);
            if (url.pathname === '/api/nora-controls/read' && body.action === 'mvu.enabled') {
                return sendJson(res, 403, { code: 'NORA_CONTROL_WRITE_DENIED', error: 'Write denied' });
            }
            const existing = controlOps.get(body.idempotencyKey);
            if (existing) return sendJson(res, 200, existing);
            const op = { id: `ctrl:${body.idempotencyKey}`, status: 'completed', result: { saved: true, action: body.action } };
            controlOps.set(body.idempotencyKey, op);
            return sendJson(res, 200, op);
        }
        if (req.method === 'GET' && url.pathname.startsWith('/api/nora-controls/operations/')) {
            const opId = decodeURIComponent(url.pathname.split('/').pop());
            const op = [...controlOps.values()].find(item => item.id === opId);
            return sendJson(res, op ? 200 : 404, op || { error: 'Not found' });
        }
        if (req.method === 'POST' && url.pathname === '/api/nora-worlds-v2/backgrounds/import') {
            for await (const _chunk of req) { /* drain multipart upload */ }
            await fs.writeFile(path.join(directories.backgrounds, 'background.png'), 'ok');
            return sendJson(res, 200, { url: '/backgrounds/background.png' });
        }
        return sendJson(res, 404, { error: `Unhandled route: ${req.method} ${url.pathname}` });
    });

    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
    const base = `http://127.0.0.1:${server.address().port}`;

    const client = new Client({ name: 'isolated-tavern-test', version: '1' });
    await client.connect(new StdioClientTransport({
        command: process.execPath,
        args: [serverFile],
        env: {
            ...process.env,
            NORA_MCP_STATE_ROOT: root,
            NORA_MCP_USER_DATA_ROOT: root,
            NORA_MCP_PROJECT_ROOT: root,
            NORA_MCP_MODE: 'operator',
            NORA_MCP_BASE_URL: base,
            NORA_MCP_UPLOAD_ROOT: directories.uploads,
        },
        stderr: 'pipe',
    }));
    t.after(() => client.close());

    const call = async (name, args = {}) => {
        const result = await client.callTool({ name, arguments: args });
        return { ...result, data: JSON.parse(result.content[0].text) };
    };

    const key = 'integration:create-once';
    const created = await call('nora.world.create', { name: 'MCP fixture', idempotencyKey: key, confirm: true });
    assert.equal(created.isError, false, JSON.stringify(created.data));
    const operation = (await call('nora.operation.get', { operationId: created.data.operation.operation_id })).data.operation;
    assert.equal(operation.status, 'COMPLETED');
    const repeated = await call('nora.world.create', { name: 'MCP fixture', idempotencyKey: key, confirm: true });
    assert.equal(repeated.data.operation.operation_id, operation.operation_id);
    const listed = await call('nora.world.list');
    assert.equal(listed.data.worlds.length, 1, 'same key cannot duplicate the World');

    const scope = { worldId: 'world:fixture-1', sessionId: 'session:fixture-1' };
    const before = await call('nora.session.read', { ...scope, limit: 4 });
    assert.equal(before.isError, false);
    assert.equal(before.data.totalTurns, 2);
    assert.equal(before.data.messages.length, 4);

    const unauthorized = await call('nora.ledger.configure', { ...scope, enabled: true, confirm: true });
    assert.equal(unauthorized.data.code, 'NORA_MODEL_CALL_NOT_AUTHORIZED');

    const edit = {
        ...scope,
        messageId: 2,
        text: '  edited second turn\n',
        expectedSignature: before.data.expectedSignature,
        confirm: true,
        allowModelCall: true,
    };
    const edited = await call('nora.session.edit', edit);
    assert.equal(edited.isError, false, JSON.stringify(edited.data));
    assert.equal(edited.data.saved, true);
    assert.equal(edited.data.frontendApplied, false);
    const after = await call('nora.session.read', scope);
    assert.equal(after.data.messages.length, 3);
    assert.equal(after.data.messages.at(-1).text, edit.text);
    const stale = await call('nora.session.edit', edit);
    assert.equal(stale.isError, true);
    assert.equal(stale.data.code, 'NORA_LEDGER_EDIT_STALE');

    const clientsResp = await call('nora.control.clients');
    assert.equal(clientsResp.data.clients[0].clientId, 'fixture-client-1');
    const catalog = await call('nora.control.catalog');
    assert.equal(catalog.data.actions['mvu.enabled'].model, true);
    const target = { clientId: 'fixture-client-1', ...scope };
    const refused = await call('nora.control.read', { ...target, action: 'mvu.enabled', params: { enabled: true }, idempotencyKey: 'read-cannot-mutate' });
    assert.equal(refused.isError, true);
    assert.equal(refused.data.code, 'NORA_CONTROL_WRITE_DENIED');

    const mvuReq = { ...target, action: 'mvu.enabled', params: { enabled: false }, idempotencyKey: 'integration:mvu-disable', confirm: true, allowModelCall: true };
    const submitted = await call('nora.control.execute', mvuReq);
    assert.equal(submitted.isError, false, JSON.stringify(submitted.data));
    const replay = await call('nora.control.execute', mvuReq);
    assert.equal(replay.data.id, submitted.data.id);

    const imageFile = path.join(directories.uploads, 'background.png');
    await fs.writeFile(imageFile, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZQmcAAAAASUVORK5CYII=', 'base64'));
    const image = await call('nora.background.import', { filePath: imageFile, confirm: true });
    assert.equal(image.isError, false, JSON.stringify(image.data));
    assert.equal(image.data.url, '/backgrounds/background.png');

    advertisedRoot = directories.characters;
    const mismatch = await call('nora.session.read', scope);
    assert.equal(mismatch.data.code, 'NORA_INSTANCE_MISMATCH');
    assert.equal(csrfRejections, 0, 'cold writes carry correct token AND cookie, no redundant rejection round-trip');
});
