import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const mcpRoot = fileURLToPath(new URL('..', import.meta.url));

test('Stdio st-mcp -> vanilla ST 1.19.1 end-to-end exercises new control planes, confirm gates, reserved-ext guard, and audit log', async t => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-mcp-e2e-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const dataRoot = path.join(root, 'vanilla-st');
    const userDataRoot = path.join(dataRoot, 'default-user');
    const stRoot = path.join(root, 'st-app');
    const logsDir = path.join(root, 'logs');
    const configPath = path.join(root, 'vanilla-st-runtime', 'config.yaml');

    for (const dir of [
        path.join(userDataRoot, 'chats', 'Alice'),
        path.join(userDataRoot, 'OpenAI Settings'),
        path.join(userDataRoot, 'extensions', 'JS-Slash-Runner'),
        path.join(userDataRoot, 'User Avatars'),
        stRoot,
        logsDir,
        path.dirname(configPath),
    ]) {
        await fs.mkdir(dir, { recursive: true });
    }
    await fs.writeFile(path.join(stRoot, 'package.json'), JSON.stringify({ name: 'sillytavern', version: '1.19.1' }));
    await fs.writeFile(path.join(userDataRoot, 'secrets.json'), JSON.stringify({ api_key_openai: 'sk-super-secret-e2e' }));
    await fs.writeFile(
        path.join(userDataRoot, 'chats', 'Alice', 'session.jsonl'),
        [
            JSON.stringify({ user_name: 'Player', character_name: 'Alice', chat_metadata: { note_prompt: 'Init note', note_depth: 4, note_interval: 1 } }),
            JSON.stringify({ name: 'Alice', is_user: false, mes: 'Greetings.' }),
        ].join('\n') + '\n',
    );

    const worldbooks = new Map();
    let settings = {
        main_api: 'openai',
        world_info: { globalSelect: [] },
        oai_settings: {
            chat_completion_source: 'openai',
            openai_model: 'gpt-4o',
            api_key_custom: 'sk-never-show-this',
        },
        power_user: {
            personas: {},
            persona_descriptions: {},
            default_persona: null,
        },
        extension_settings: {
            disabledExtensions: [],
            regex: [],
            connectionManager: {
                selectedProfile: 'p1',
                profiles: [{ id: 'p1', name: 'Primary', mode: 'cc', api: 'openai', model: 'gpt-4o', 'secret-id': 'hidden-sec' }],
            },
        },
    };

    const readBody = (req) => new Promise((resolve) => {
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    });

    const srv = http.createServer(async (req, res) => {
        if (req.url === '/version') {
            res.setHeader('content-type', 'application/json');
            res.end(JSON.stringify({ pkgVersion: '1.19.1', gitBranch: 'release' }));
            return;
        }
        if (req.url === '/csrf-token') {
            res.setHeader('content-type', 'application/json');
            res.end(JSON.stringify({ token: 'csrf-e2e' }));
            return;
        }
        const raw = await readBody(req);
        const body = raw ? JSON.parse(raw) : {};
        res.setHeader('content-type', 'application/json');
        if (req.url === '/api/settings/get') {
            res.end(JSON.stringify({ settings: JSON.stringify(settings) }));
            return;
        }
        if (req.url === '/api/settings/save') {
            settings = body;
            res.end(JSON.stringify({ result: 'ok' }));
            return;
        }
        if (req.url === '/api/worldinfo/list') {
            res.end(JSON.stringify([...worldbooks.keys()].map(name => ({ file_id: name, name, extensions: {} }))));
            return;
        }
        if (req.url === '/api/worldinfo/get') {
            res.end(JSON.stringify(worldbooks.get(body.name) || { entries: {} }));
            return;
        }
        if (req.url === '/api/worldinfo/edit') {
            worldbooks.set(body.name, body.data);
            res.end(JSON.stringify({ ok: true }));
            return;
        }
        res.statusCode = 404;
        res.end(JSON.stringify({ error: 'not found' }));
    });
    await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
    t.after(() => srv.close());
    const port = srv.address().port;
    await fs.writeFile(configPath, `port: ${port}\ndataRoot: ${JSON.stringify(dataRoot)}\nlisten: false\n`);

    const transport = new StdioClientTransport({
        command: process.execPath,
        args: [path.join(mcpRoot, 'dist', 'server.js')],
        env: {
            PATH: process.env.PATH || '',
            ST_MCP_MODE: 'operator',
            ST_MCP_RUNTIME_MODE: 'vanilla-st',
            ST_MCP_STATE_ROOT: root,
            ST_MCP_ST_ROOT: stRoot,
            ST_MCP_NATIVE_DATA_ROOT: dataRoot,
            ST_MCP_USER_DATA_ROOT: userDataRoot,
            ST_MCP_CONFIG_PATH: configPath,
            ST_MCP_BASE_URL: `http://127.0.0.1:${port}`,
            ST_MCP_LOG_DIRS: logsDir,
        },
        stderr: 'pipe',
    });
    const client = new Client({ name: 'st-e2e-client', version: '0.1.0' });
    await client.connect(transport);
    t.after(() => client.close().catch(() => {}));

    const callJson = async (name, args) => {
        const res = await client.callTool({ name, arguments: args });
        return { isError: res.isError === true, data: JSON.parse(res.content[0].text) };
    };

    // 1. Worldbook create + upsert entry + set global
    const wbMissingConfirm = await callJson('st.worldbook.create', { name: 'Lore' });
    assert.equal(wbMissingConfirm.isError, true);
    assert.equal(wbMissingConfirm.data.code, 'CONFIRMATION_REQUIRED');

    const wbCreated = await callJson('st.worldbook.create', { name: 'Lore', confirm: true });
    assert.equal(wbCreated.isError, false);
    assert.equal(wbCreated.data.book, 'Lore');

    const entryAdded = await callJson('st.worldbook.upsert_entry', {
        book: 'Lore',
        key: ['citadel'],
        content: 'Ancient stone fortress.',
        sticky: 2,
        confirm: true,
    });
    assert.equal(entryAdded.isError, false);
    assert.equal(entryAdded.data.uid, 0);

    const glob = await callJson('st.worldbook.set_global', { books: ['Lore'], confirm: true });
    assert.equal(glob.isError, false);
    assert.deepEqual(glob.data.globalSelect, ['Lore']);

    // 2. Author's Note get works without confirm, update enforces confirm
    const noteGet = await callJson('st.chat.authors_note', { action: 'get', avatar: 'Alice.png', chatFile: 'session.jsonl' });
    assert.equal(noteGet.isError, false);
    assert.equal(noteGet.data.note.prompt, 'Init note');

    const noteNoConfirm = await callJson('st.chat.authors_note', { action: 'update', avatar: 'Alice.png', chatFile: 'session.jsonl', prompt: 'New' });
    assert.equal(noteNoConfirm.isError, true);
    assert.equal(noteNoConfirm.data.code, 'CONFIRMATION_REQUIRED');

    const noteUpd = await callJson('st.chat.authors_note', { action: 'update', avatar: 'Alice.png', chatFile: 'session.jsonl', prompt: 'Updated note', depth: 3, confirm: true });
    assert.equal(noteUpd.isError, false);
    assert.equal(noteUpd.data.note.prompt, 'Updated note');

    // 3. Connection get never leaks secrets
    const conn = await callJson('st.connection.get', {});
    assert.equal(conn.isError, false);
    const connStr = JSON.stringify(conn.data);
    assert.equal(connStr.includes('sk-super-secret-e2e'), false);
    assert.equal(connStr.includes('sk-never-show-this'), false);
    assert.equal(connStr.includes('hidden-sec'), false);

    // 4. Uninstall built-in reserved extension rejected
    const uninstallBuiltIn = await callJson('st.extension.uninstall', { extensionName: 'JS-Slash-Runner', confirm: true });
    assert.equal(uninstallBuiltIn.isError, true);
    assert.equal(uninstallBuiltIn.data.code, 'NORA_EXTENSION_RESERVED_NAME');

    // 5. Audit log recorded structured receipts with zero secrets
    const auditLog = await fs.readFile(path.join(logsDir, 'nora-mcp-ops.jsonl'), 'utf8');
    assert.match(auditLog, /st\.worldbook\.create/);
    assert.match(auditLog, /st\.chat\.authors_note/);
    assert.match(auditLog, /st\.connection\.get/);
    assert.equal(auditLog.includes('sk-super-secret'), false);
});

test('Regression: st.chat.authors_note action:get works in read-only mode while action:update is blocked', async t => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-mcp-ro-an-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const dataRoot = path.join(root, 'vanilla-st');
    const userDataRoot = path.join(dataRoot, 'default-user');
    const stRoot = path.join(root, 'st-app');
    const logsDir = path.join(root, 'logs');
    const configPath = path.join(root, 'vanilla-st-runtime', 'config.yaml');
    for (const dir of [path.join(userDataRoot, 'chats', 'Alice'), stRoot, logsDir, path.dirname(configPath)]) {
        await fs.mkdir(dir, { recursive: true });
    }
    await fs.writeFile(path.join(stRoot, 'package.json'), JSON.stringify({ name: 'sillytavern', version: '1.19.1' }));
    const chatPath = path.join(userDataRoot, 'chats', 'Alice', 'session.jsonl');
    const initialChat = [
        JSON.stringify({ user_name: 'Player', character_name: 'Alice', chat_metadata: { note_prompt: 'Read-only note', note_depth: 3, note_interval: 1 } }),
        JSON.stringify({ name: 'Alice', is_user: false, mes: 'Hello.' }),
    ].join('\n') + '\n';
    await fs.writeFile(chatPath, initialChat);

    const srv = http.createServer((req, res) => {
        res.setHeader('content-type', 'application/json');
        if (req.url === '/version') {
            res.end(JSON.stringify({ pkgVersion: '1.19.1', gitBranch: 'release' }));
            return;
        }
        if (req.url === '/csrf-token') {
            res.end(JSON.stringify({ token: 'csrf-ro' }));
            return;
        }
        res.statusCode = 404;
        res.end(JSON.stringify({ error: 'not found' }));
    });
    await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
    t.after(() => srv.close());
    const port = srv.address().port;
    await fs.writeFile(configPath, `port: ${port}\ndataRoot: ${JSON.stringify(dataRoot)}\nlisten: false\n`);

    const transport = new StdioClientTransport({
        command: process.execPath,
        args: [path.join(mcpRoot, 'dist', 'server.js')],
        env: {
            PATH: process.env.PATH || '',
            ST_MCP_MODE: 'read-only',
            ST_MCP_RUNTIME_MODE: 'vanilla-st',
            ST_MCP_STATE_ROOT: root,
            ST_MCP_ST_ROOT: stRoot,
            ST_MCP_NATIVE_DATA_ROOT: dataRoot,
            ST_MCP_USER_DATA_ROOT: userDataRoot,
            ST_MCP_CONFIG_PATH: configPath,
            ST_MCP_BASE_URL: `http://127.0.0.1:${port}`,
            ST_MCP_LOG_DIRS: logsDir,
        },
        stderr: 'pipe',
    });
    const client = new Client({ name: 'st-ro-client', version: '0.1.0' });
    await client.connect(transport);
    t.after(() => client.close().catch(() => {}));

    const got = await client.callTool({
        name: 'st.chat.authors_note',
        arguments: { action: 'get', avatar: 'Alice.png', chatFile: 'session.jsonl' },
    });
    assert.equal(got.isError === true, false);
    const gotData = JSON.parse(got.content[0].text);
    assert.equal(gotData.ok, true);
    assert.equal(gotData.note.prompt, 'Read-only note');

    const blocked = await client.callTool({
        name: 'st.chat.authors_note',
        arguments: { action: 'update', avatar: 'Alice.png', chatFile: 'session.jsonl', prompt: 'Mutated', confirm: true },
    });
    assert.equal(blocked.isError, true);
    const blockedData = JSON.parse(blocked.content[0].text);
    assert.equal(blockedData.code, 'NORA_READ_ONLY_DENIED');
    assert.equal(await fs.readFile(chatPath, 'utf8'), initialChat);
});
