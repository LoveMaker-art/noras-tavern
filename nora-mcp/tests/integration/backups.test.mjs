import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const sha256 = value => crypto.createHash('sha256').update(value).digest('hex');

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

test('actual stdio MCP → backup HTTP verifies read, export, protection, isolation and replay-safe restore', async t => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'nora-mcp-backup-e2e-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const directories = {
        root,
        characters: path.join(root, 'characters'),
        chats: path.join(root, 'chats'),
        backups: path.join(root, 'backups'),
    };
    for (const dir of Object.values(directories)) await fs.mkdir(dir, { recursive: true });

    const worlds = {
        a: { worldId: 'world:backup-a', sessionId: 'session:backup-a', chatFile: path.join(directories.chats, 'backup-a.jsonl') },
        b: { worldId: 'world:backup-b', sessionId: 'session:backup-b', chatFile: path.join(directories.chats, 'backup-b.jsonl') },
    };
    const headerA = { chat_metadata: { nora_world: { id: worlds.a.worldId }, nora_session: { id: worlds.a.sessionId } } };
    const headerB = { chat_metadata: { nora_world: { id: worlds.b.worldId }, nora_session: { id: worlds.b.sessionId } } };
    const original = [
        headerA,
        { name: 'NPC', mes: 'x'.repeat(5000), extra: { stat_data: { hp: 10 } } },
        { is_user: true, mes: 'Open at nine' },
    ].map(JSON.stringify).join('\n');
    const otherBefore = Buffer.from([headerB, { name: 'Other', mes: 'Unchanged story' }].map(JSON.stringify).join('\n'));
    await fs.writeFile(worlds.a.chatFile, original);
    await fs.writeFile(worlds.b.chatFile, otherBefore);

    const snapshots = new Map();
    const restoredReceipts = new Map();
    const busySessions = new Set();
    let sequence = 0;

    async function capture({ worldId, sessionId, data, protect = false, mvuState = 'unverified' }) {
        const bytes = Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8');
        const id = crypto.randomUUID();
        const record = {
            id,
            worldId,
            sessionId,
            sha256: sha256(bytes),
            bytes: bytes.length,
            createdAt: Date.now() + (++sequence),
            protected: protect,
            mvuState,
        };
        await fs.writeFile(path.join(directories.backups, `chat_nora1_${id}.jsonl`), bytes);
        snapshots.set(id, { record, bytes });
        return record;
    }

    const saved = await capture({ worldId: worlds.a.worldId, sessionId: worlds.a.sessionId, data: original, mvuState: 'confirmed' });
    const other = await capture({ worldId: worlds.b.worldId, sessionId: worlds.b.sessionId, data: otherBefore });

    const chatFileFor = (worldId, sessionId) => {
        if (worldId === worlds.a.worldId && sessionId === worlds.a.sessionId) return worlds.a.chatFile;
        if (worldId === worlds.b.worldId && sessionId === worlds.b.sessionId) return worlds.b.chatFile;
        return null;
    };
    const revisionFor = async filePath => sha256(await fs.readFile(filePath));
    const maxBytesBudget = () => {
        const envBudget = Number(process.env.SILLYTAVERN_BACKUPS_CHAT_RETENTION_MAXBYTES);
        return Number.isSafeInteger(envBudget) && envBudget > 0 ? envBudget : 512 * 1024 * 1024;
    };

    let advertisedRoot = root;
    let received = 0;

    const server = http.createServer(async (req, res) => {
        if (req.method === 'GET' && req.url === '/csrf-token') {
            return sendJson(res, 200, { token: 'fixture' }, { 'Set-Cookie': 'session=fixture; Path=/' });
        }
        if (req.method === 'GET' && req.url === '/api/nora-worlds-v2/status') {
            return sendJson(res, 200, { userDataRoot: advertisedRoot });
        }
        received++;
        if (req.headers['x-csrf-token'] !== 'fixture' || !req.headers.cookie?.includes('session=fixture')) {
            return sendJson(res, 403, { error: 'Forbidden' });
        }
        const body = await readJsonBody(req);
        const policy = { maxPerSession: 50, maxAgeDays: 30, maxBytes: maxBytesBudget() };

        if (req.url === '/api/backups/chat/managed') {
            const items = [...snapshots.values()].map(entry => ({ ...entry.record }));
            const totalBytes = items.reduce((sum, item) => sum + item.bytes, 0);
            const protectedItems = items.filter(item => item.protected);
            const protectedBytes = protectedItems.reduce((sum, item) => sum + item.bytes, 0);
            return sendJson(res, 200, {
                snapshots: items,
                totalBytes,
                legacyFiles: 0,
                warnings: [],
                policy,
                overBudget: totalBytes > policy.maxBytes,
                capacity: {
                    protectedCount: protectedItems.length,
                    protectedBytes,
                    protectedCountExceeded: protectedItems.length > policy.maxPerSession,
                    protectedLimitReached: protectedItems.length > policy.maxPerSession || protectedBytes >= policy.maxBytes,
                },
            });
        }

        if (req.url === '/api/backups/chat/read') {
            const entry = snapshots.get(body.id);
            if (!entry || entry.record.sha256 !== body.sha256) {
                return sendJson(res, 409, { code: 'NORA_BACKUP_CHANGED', error: 'Backup changed' });
            }
            const lines = entry.bytes.toString('utf8').split('\n').filter(Boolean).map(JSON.parse).slice(1);
            const offset = body.offset ?? 0;
            const limit = body.limit ?? 20;
            const messages = lines.slice(offset, offset + limit).map(item => {
                const text = String(item.mes || '');
                const truncated = text.length > 4000;
                return { text: truncated ? text.slice(0, 4000) : text, truncated };
            });
            return sendJson(res, 200, {
                messageCount: lines.length,
                messages,
                hasMore: offset + limit < lines.length,
            });
        }

        if (req.url === '/api/backups/chat/snapshot') {
            const entry = snapshots.get(body.id);
            if (!entry || entry.record.sha256 !== body.sha256) {
                return sendJson(res, 409, { code: 'NORA_BACKUP_CHANGED', error: 'Backup changed' });
            }
            res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
            return res.end(entry.bytes);
        }

        if (req.url === '/api/backups/chat/protect') {
            const entry = snapshots.get(body.id);
            if (!entry || entry.record.sha256 !== body.sha256) {
                return sendJson(res, 409, { code: 'NORA_BACKUP_CHANGED', error: 'Backup changed' });
            }
            entry.record.protected = Boolean(body.protected);
            return sendJson(res, 200, { status: 'updated', id: entry.record.id, protected: entry.record.protected });
        }

        if (req.url === '/api/backups/chat/remove') {
            const entry = snapshots.get(body.id);
            if (!entry || entry.record.sha256 !== body.sha256) {
                return sendJson(res, 409, { code: 'NORA_BACKUP_CHANGED', error: 'Backup changed' });
            }
            if (entry.record.protected) {
                return sendJson(res, 409, { code: 'NORA_BACKUP_PROTECTED', error: 'Backup is protected' });
            }
            snapshots.delete(body.id);
            await fs.rm(path.join(directories.backups, `chat_nora1_${body.id}.jsonl`), { force: true });
            return sendJson(res, 200, { status: 'deleted', id: body.id });
        }

        if (req.url === '/api/backups/chat/restore-preview') {
            const entry = snapshots.get(body.id);
            if (!entry) return sendJson(res, 404, { code: 'NORA_BACKUP_NOT_FOUND', error: 'Backup missing' });
            if (entry.record.worldId !== body.worldId || entry.record.sessionId !== body.sessionId) {
                return sendJson(res, 409, { code: 'NORA_BACKUP_RESTORE_SCOPE_MISMATCH', error: 'Scope mismatch' });
            }
            const filePath = chatFileFor(body.worldId, body.sessionId);
            return sendJson(res, 200, {
                previewOnly: true,
                snapshot: { id: entry.record.id, sha256: entry.record.sha256 },
                current: { revision: await revisionFor(filePath) },
            });
        }

        if (req.url === '/api/backups/chat/restore') {
            const replayKey = JSON.stringify([body.id, body.worldId, body.sessionId, body.sha256, body.expectedRevision]);
            if (restoredReceipts.has(replayKey)) {
                return sendJson(res, 200, { ...restoredReceipts.get(replayKey), status: 'already-restored' });
            }
            const entry = snapshots.get(body.id);
            if (!entry || entry.record.sha256 !== body.sha256) {
                return sendJson(res, 409, { code: 'NORA_BACKUP_CHANGED', error: 'Backup changed' });
            }
            if (entry.record.worldId !== body.worldId || entry.record.sessionId !== body.sessionId) {
                return sendJson(res, 409, { code: 'NORA_BACKUP_RESTORE_SCOPE_MISMATCH', error: 'Scope mismatch' });
            }
            if (busySessions.has(`${body.worldId}::${body.sessionId}`)) {
                return sendJson(res, 409, { code: 'NORA_CHAT_OPERATION_BUSY', error: 'Session busy' });
            }
            const filePath = chatFileFor(body.worldId, body.sessionId);
            const currentBytes = await fs.readFile(filePath);
            if (sha256(currentBytes) !== body.expectedRevision) {
                return sendJson(res, 409, { code: 'NORA_BACKUP_RESTORE_STALE', error: 'Stale revision' });
            }
            const totalProtectedBytes = [...snapshots.values()]
                .filter(item => item.record.protected)
                .reduce((sum, item) => sum + item.record.bytes, 0);
            let protectedBackupId = null;
            let backupWarning;
            if (totalProtectedBytes + currentBytes.length > policy.maxBytes) {
                backupWarning = { status: 'failed', code: 'NORA_BACKUP_BUDGET_EXCEEDED' };
            } else {
                const safetyCopy = await capture({
                    worldId: body.worldId,
                    sessionId: body.sessionId,
                    data: currentBytes,
                    protect: false,
                });
                protectedBackupId = safetyCopy.id;
            }
            await fs.writeFile(filePath, entry.bytes);
            const receipt = {
                status: 'restored',
                worldId: body.worldId,
                sessionId: body.sessionId,
                protectedBackupId,
                ...(backupWarning ? { backupWarning } : {}),
            };
            restoredReceipts.set(replayKey, receipt);
            return sendJson(res, 200, receipt);
        }

        return sendJson(res, 404, { error: 'Not found' });
    });

    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));

    const client = new Client({ name: 'backup-isolation', version: '1' });
    await client.connect(new StdioClientTransport({
        command: process.execPath,
        args: [fileURLToPath(new URL('../../dist/server.js', import.meta.url))],
        env: {
            ...process.env,
            NORA_MCP_STATE_ROOT: root,
            NORA_MCP_USER_DATA_ROOT: root,
            NORA_MCP_MODE: 'operator',
            NORA_MCP_BASE_URL: `http://127.0.0.1:${server.address().port}`,
        },
        stderr: 'pipe',
    }));
    t.after(() => client.close());

    async function call(name, args = {}) {
        const result = await client.callTool({ name, arguments: args });
        let data;
        try { data = JSON.parse(result.content[0].text); }
        catch {
            assert.equal(result.isError, true, 'Only SDK validation errors may be non-JSON');
            data = { validationError: true };
        }
        return { error: result.isError === true, data };
    }

    const scopeA = { worldId: worlds.a.worldId, sessionId: worlds.a.sessionId };
    const scopeB = { worldId: worlds.b.worldId, sessionId: worlds.b.sessionId };
    const listed = await call('nora.backup.list', { ...scopeA, limit: 1 });
    assert.equal(listed.error, false);
    assert.equal(listed.data.totalMatched, 1);
    const item = listed.data.snapshots[0], proof = { id: item.id, sha256: item.sha256 };
    assert.equal(item.id, saved.id);
    const window = await call('nora.backup.read', { ...proof, offset: 0, limit: 1 });
    assert.equal(window.error, false);
    assert.equal(window.data.messageCount, 2);
    assert.equal(window.data.messages.length, 1);
    assert.equal(window.data.messages[0].text.length, 4000);
    assert.equal(window.data.messages[0].truncated, true);
    assert.equal(window.data.messages[0].extra, undefined);
    assert.equal(window.data.hasMore, true);
    const page2 = await call('nora.backup.read', { ...proof, offset: 1, limit: 1 });
    assert.equal(page2.data.messages[0].text, 'Open at nine');
    const countBefore = received;
    const denied = await call('nora.backup.delete', proof);
    assert.equal(denied.error, true);
    assert.equal(received, countBefore, 'Missing approval is rejected before any backend call');
    assert.equal((await call('nora.backup.read', { ...proof, sha256: '0'.repeat(64) })).data.code, 'NORA_BACKUP_CHANGED');
    assert.equal((await call('nora.backup.delete', { ...proof, sha256: '0'.repeat(64), confirm: true })).data.code, 'NORA_BACKUP_CHANGED');
    assert.equal((await call('nora.backup.protect', { ...proof, protected: true, confirm: true })).data.status, 'updated');
    assert.equal((await call('nora.backup.delete', { ...proof, confirm: true })).data.code, 'NORA_BACKUP_PROTECTED');
    assert.ok((await call('nora.backup.list')).data.snapshots.find(x => x.id === saved.id).protected);
    await call('nora.backup.protect', { ...proof, protected: false, confirm: true });
    const exported = await call('nora.backup.download', { ...proof, confirm: true });
    assert.equal(exported.error, false);
    assert.equal(await fs.readFile(exported.data.path, 'utf8'), original);
    assert.equal(exported.data.sha256, proof.sha256);
    const exportedStat = await fs.stat(exported.data.path);
    assert.equal(exportedStat.isFile(), true);
    if (process.platform !== 'win32') assert.equal(exportedStat.mode & 0o777, 0o600);
    assert.equal((await call('nora.backup.restore_preview', { id: saved.id, ...scopeB })).data.code, 'NORA_BACKUP_RESTORE_SCOPE_MISMATCH');
    let preview = (await call('nora.backup.restore_preview', { id: saved.id, ...scopeA })).data;
    assert.equal(preview.previewOnly, true);
    assert.equal(preview.snapshot.sha256, proof.sha256);
    const stale = { ...proof, ...scopeA, expectedRevision: preview.current.revision };
    const continued = `${original}\n${JSON.stringify({ mes: 'A later message' })}`;
    await fs.writeFile(worlds.a.chatFile, continued);
    assert.equal((await call('nora.backup.restore', { ...stale, confirm: true })).data.code, 'NORA_BACKUP_RESTORE_STALE');
    assert.equal(await fs.readFile(worlds.a.chatFile, 'utf8'), continued);
    preview = (await call('nora.backup.restore_preview', { id: saved.id, ...scopeA })).data;
    const accepted = { ...proof, ...scopeA, expectedRevision: preview.current.revision, confirm: true };
    assert.equal((await call('nora.backup.restore', { ...accepted, confirm: false })).error, true);
    busySessions.add(`${scopeA.worldId}::${scopeA.sessionId}`);
    try { assert.equal((await call('nora.backup.restore', accepted)).data.code, 'NORA_CHAT_OPERATION_BUSY'); }
    finally { busySessions.delete(`${scopeA.worldId}::${scopeA.sessionId}`); }
    const restored = await call('nora.backup.restore', accepted);
    assert.equal(restored.error, false, JSON.stringify(restored.data));
    assert.equal(restored.data.status, 'restored');
    assert.equal(restored.data.reloadRequired, true);
    assert.equal(snapshots.get(restored.data.protectedBackupId).bytes.toString('utf8'), continued);
    assert.equal((await call('nora.backup.restore', accepted)).data.status, 'already-restored');
    const restoredLines = (await fs.readFile(worlds.a.chatFile, 'utf8')).split('\n').map(JSON.parse);
    assert.equal(restoredLines.length, 3);
    assert.deepEqual(restoredLines[1].extra, { stat_data: { hp: 10 } });
    await call('nora.backup.protect', { ...proof, protected: true, confirm: true });
    await fs.writeFile(worlds.a.chatFile, [...restoredLines, { mes: 'After restore' }].map(JSON.stringify).join('\n'));
    const budgetKey = 'SILLYTAVERN_BACKUPS_CHAT_RETENTION_MAXBYTES', previousBudget = process.env[budgetKey];
    process.env[budgetKey] = '1';
    t.after(() => { if (previousBudget === undefined) delete process.env[budgetKey]; else process.env[budgetKey] = previousBudget; });
    const exhausted = await call('nora.backup.list', scopeA);
    assert.equal(exhausted.data.capacity.protectedCount, 1);
    assert.equal(exhausted.data.capacity.protectedLimitReached, true);
    preview = (await call('nora.backup.restore_preview', { id: saved.id, ...scopeA })).data;
    const warnedProof = { ...proof, ...scopeA, expectedRevision: preview.current.revision, confirm: true };
    const warned = await call('nora.backup.restore', warnedProof);
    assert.equal(warned.error, false);
    assert.equal(warned.data.status, 'restored');
    assert.equal(warned.data.protectedBackupId, null);
    assert.equal(warned.data.backupWarning.code, 'NORA_BACKUP_BUDGET_EXCEEDED');
    assert.equal((await call('nora.backup.restore', warnedProof)).data.status, 'already-restored');
    if (previousBudget === undefined) delete process.env[budgetKey]; else process.env[budgetKey] = previousBudget;
    assert.deepEqual(await fs.readFile(worlds.b.chatFile), otherBefore, 'Other World is unchanged');
    const otherItem = (await call('nora.backup.list', scopeB)).data.snapshots.find(x => x.id === other.id);
    assert.equal((await call('nora.backup.delete', { id: other.id, sha256: otherItem.sha256, confirm: true })).data.status, 'deleted');
    assert.deepEqual(await fs.readFile(worlds.b.chatFile), otherBefore, 'Deleting its backup never deletes the chat');
    advertisedRoot = directories.characters;
    assert.equal((await call('nora.backup.list')).data.code, 'NORA_INSTANCE_MISMATCH');
});
