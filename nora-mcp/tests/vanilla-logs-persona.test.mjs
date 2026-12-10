import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { readVanillaStLogs } from '../dist/st/logs-reader.js';
import { readSoulFile, updateSoulFile } from '../dist/st/persona-soul.js';

test('US-006 Scene 6.1: st.logs.read redacts sk-*, Bearer, eyJ* to <REDACTED> and blocks secrets.json / traversal', async t => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'nora-logs-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const logsDir = path.join(root, 'logs');
    const userDataRoot = path.join(root, 'vanilla-st', 'default-user');
    await fs.mkdir(logsDir, { recursive: true });
    await fs.mkdir(userDataRoot, { recursive: true });

    await fs.writeFile(path.join(userDataRoot, 'secrets.json'), JSON.stringify({ api_key_openai: 'sk-real-secret-999' }));
    await fs.writeFile(path.join(root, '.env'), 'SECRET=12345');
    const logPath = path.join(logsDir, 'sillytavern.log');
    await fs.writeFile(logPath, [
        '2026-12-10 [INFO] Server listening on 127.0.0.1:8000',
        '2026-12-10 [ERROR] Extension failed with key sk-test123 and Authorization: Bearer xyz',
        '2026-12-10 [ERROR] JWT token eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjMifQ.abc123 failed',
        '2026-12-10 [WARN] Proxy https://user:superpass@proxy.example/v1 refused connection',
    ].join('\n'));

    // Symlink in logs dir pointing to secrets.json MUST be blocked
    await fs.symlink(path.join(userDataRoot, 'secrets.json'), path.join(logsDir, 'sneaky.log'));

    const cfg = { stateRoot: root, userDataRoot, logDirs: [logsDir] };
    const result = await readVanillaStLogs(cfg, { file: 'sillytavern.log', tailLines: 50 });
    assert.equal(result.ok, true);
    assert.equal(result.readOnly, true);
    assert.equal(result.redacted, true);
    assert.equal(result.content.includes('sk-test123'), false);
    assert.equal(result.content.includes('Bearer xyz'), false);
    assert.equal(result.content.includes('eyJhbGci'), false);
    assert.equal(result.content.includes('superpass'), false);
    assert.ok(result.content.includes('<REDACTED>'));

    // Credential files hard-blocked
    await assert.rejects(readVanillaStLogs(cfg, { file: 'secrets.json' }), { code: 'NORA_CREDENTIAL_ACCESS_DENIED' });
    await assert.rejects(readVanillaStLogs(cfg, { file: '../.env' }), { code: 'NORA_CREDENTIAL_ACCESS_DENIED' });
    // Symlink escape hard-blocked
    await assert.rejects(readVanillaStLogs(cfg, { file: 'sneaky.log' }), { code: 'NORA_PATH_TRAVERSAL_DENIED' });
    // Directory traversal hard-blocked
    await assert.rejects(readVanillaStLogs(cfg, { file: '../outside.log' }), { code: 'NORA_PATH_TRAVERSAL_DENIED' });
});

test('US-006 Scene 6.2: nora.persona.update_soul enforces confirm, auto-backs up SOUL.md, and hard-blocks AGENTS.md / USER.md', async t => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'nora-soul-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const soulPath = path.join(root, 'SOUL.md');
    const agentsPath = path.join(root, 'AGENTS.md');
    const userPath = path.join(root, 'USER.md');
    await fs.writeFile(soulPath, '# Nora Soul v1\nWarm and witty.\n');
    await fs.writeFile(agentsPath, '# Protected AGENTS.md\n');
    await fs.writeFile(userPath, '# Protected USER.md\n');

    const cfg = { hermesHome: root };
    const readBefore = await readSoulFile(cfg);
    assert.equal(readBefore.ok, true);
    assert.match(readBefore.content, /Warm and witty/);

    // Missing confirmation rejected
    await assert.rejects(
        updateSoulFile(cfg, { content: '# Nora Soul v2\nDirect and playful.\n' }),
        { code: 'CONFIRMATION_REQUIRED' },
    );
    assert.equal(await fs.readFile(soulPath, 'utf8'), '# Nora Soul v1\nWarm and witty.\n');

    // Protected files hard-blocked
    for (const forbidden of ['AGENTS.md', 'USER.md', 'greeting.md', '../SOUL.md', 'config.yaml']) {
        await assert.rejects(
            updateSoulFile(cfg, { targetFile: forbidden, content: 'overwrite', confirm: true }),
            { code: 'NORA_PROTECTED_FILE_DENIED' },
        );
    }

    // Empty content blocked
    await assert.rejects(
        updateSoulFile(cfg, { content: '   \n  ', confirm: true }),
        { code: 'NORA_SOUL_CONTENT_EMPTY' },
    );

    // Authorized update creates backup first, then atomically updates SOUL.md
    const updated = await updateSoulFile(cfg, {
        content: '# Nora Soul v2\nDirect and playful.\n',
        reason: 'User asked for more direct tone',
        confirm: true,
    });
    assert.equal(updated.ok, true);
    assert.equal(updated.saved, true);
    assert.equal(updated.target, 'SOUL.md');
    assert.ok(updated.backupPath);
    assert.equal(await fs.readFile(updated.backupPath, 'utf8'), '# Nora Soul v1\nWarm and witty.\n');
    assert.equal(await fs.readFile(soulPath, 'utf8'), '# Nora Soul v2\nDirect and playful.\n');
    // AGENTS.md and USER.md byte-for-byte unchanged
    assert.equal(await fs.readFile(agentsPath, 'utf8'), '# Protected AGENTS.md\n');
    assert.equal(await fs.readFile(userPath, 'utf8'), '# Protected USER.md\n');

    // Symlinked SOUL.md pointing to AGENTS.md hard-blocked
    await fs.unlink(soulPath);
    await fs.symlink(agentsPath, soulPath);
    await assert.rejects(
        updateSoulFile(cfg, { content: 'hacked', confirm: true }),
        { code: 'NORA_PATH_TRAVERSAL_DENIED' },
    );
    assert.equal(await fs.readFile(agentsPath, 'utf8'), '# Protected AGENTS.md\n');
});

test('Stdio MCP -> pure vanilla ST 1.19.0 HTTP integration covers all 6 guardrails without legacy /api/nora-worlds-v2/status', async t => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'nora-vanilla-stdio-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const dataRoot = path.join(root, 'vanilla-st');
    const userDataRoot = path.join(dataRoot, 'default-user');
    const uploadRoot = path.join(root, 'imports');
    const logsDir = path.join(root, 'logs');
    const hermesHome = path.join(root, 'hermes');
    const stRoot = path.join(root, 'st-app');
    const configPath = path.join(root, 'vanilla-st-runtime', 'config.yaml');

    for (const dir of [
        path.join(userDataRoot, 'characters'),
        path.join(userDataRoot, 'chats', 'Aria'),
        path.join(userDataRoot, 'themes'),
        path.join(userDataRoot, 'OpenAI Settings'),
        path.join(userDataRoot, 'extensions', 'JS-Slash-Runner'),
        uploadRoot,
        logsDir,
        hermesHome,
        stRoot,
        path.dirname(configPath),
    ]) {
        await fs.mkdir(dir, { recursive: true });
    }
    await fs.writeFile(path.join(stRoot, 'package.json'), JSON.stringify({ name: 'sillytavern', version: '1.19.0' }));
    await fs.writeFile(path.join(hermesHome, 'SOUL.md'), '# Original Nora Soul\n');
    await fs.writeFile(path.join(hermesHome, 'AGENTS.md'), '# Original AGENTS\n');
    await fs.writeFile(path.join(hermesHome, 'USER.md'), '# Original USER\n');
    await fs.writeFile(path.join(hermesHome, 'MEMORY.md'), '# Original MEMORY\n');
    await fs.writeFile(path.join(userDataRoot, 'themes', 'Nora Mobile Comfort.json'), JSON.stringify({ name: 'Nora Mobile Comfort', font_scale: 1.1, chat_width: 96 }));
    await fs.writeFile(path.join(userDataRoot, 'OpenAI Settings', 'Nora-CN-RP-Default.json'), JSON.stringify({ temperature: 1.0 }));
    await fs.writeFile(path.join(logsDir, 'st.log'), 'ERROR: token sk-stdio999 Bearer secretabc eyJhbGciOiJIUzI1NiJ9.payload.sig\n');
    await fs.writeFile(
        path.join(uploadRoot, 'aria.json'),
        JSON.stringify({ spec: 'chara_card_v2', data: { name: 'Aria', description: 'Hello', extensions: { tavern_helper: {} } } }),
    );
    const chatLines = [JSON.stringify({ character_name: 'Aria', user_name: 'Player', chat_metadata: {} })];
    for (let i = 0; i < 40; i++) {
        chatLines.push(JSON.stringify({ name: i % 2 ? 'Aria' : 'Player', is_user: i % 2 === 0, mes: `Turn ${i}: ${i === 5 ? '找到了神秘怀表' : '普通剧情推进'}` }));
    }
    chatLines.push('{"name":"Aria","mes":"unterminated');
    await fs.writeFile(path.join(userDataRoot, 'chats', 'Aria', 'chat.jsonl'), chatLines.join('\n'));

    let settings = {
        main_api: 'openai',
        power_user: { theme: 'Default', font_scale: 1.0 },
        oai_settings: { chat_completion_source: 'custom', custom_url: 'https://keep.example/v1', custom_model: 'keep-model', preset_settings_openai: 'Default' },
        extension_settings: { disabledExtensions: ['third-party/JS-Slash-Runner'] },
    };
    const characters = [];
    let legacyStatusCalled = false;

    const httpServer = http.createServer(async (req, res) => {
        res.setHeader('Content-Type', 'application/json');
        if (req.url === '/api/nora-worlds-v2/status') {
            legacyStatusCalled = true;
            res.statusCode = 404;
            res.end(JSON.stringify({ error: 'not found on vanilla ST' }));
            return;
        }
        if (req.url === '/version') {
            res.end(JSON.stringify({ pkgVersion: '1.19.0', gitBranch: 'release' }));
            return;
        }
        if (req.url === '/csrf-token') {
            res.setHeader('Set-Cookie', 'st_session=ok; Path=/');
            res.end(JSON.stringify({ token: 'vanilla-csrf' }));
            return;
        }
        if (req.method !== 'GET' && req.headers['x-csrf-token'] !== 'vanilla-csrf') {
            res.statusCode = 403;
            res.end('Invalid CSRF token');
            return;
        }
        if (req.url === '/api/extensions/discover') {
            res.end(JSON.stringify([{ type: 'local', name: 'third-party/JS-Slash-Runner' }]));
            return;
        }
        if (req.url === '/api/settings/get') {
            res.end(JSON.stringify({ settings: JSON.stringify(settings), openai_setting_names: ['Nora-CN-RP-Default'] }));
            return;
        }
        if (req.url === '/api/settings/save') {
            const chunks = [];
            for await (const c of req) chunks.push(c);
            settings = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            res.end(JSON.stringify({ result: 'ok' }));
            return;
        }
        if (req.url === '/api/characters/import') {
            for await (const _c of req) { /* drain multipart */ }
            characters.push({ avatar: 'Aria.png', name: 'Aria' });
            res.end(JSON.stringify({ file_name: 'Aria' }));
            return;
        }
        if (req.url === '/api/characters/all') {
            res.end(JSON.stringify(characters));
            return;
        }
        res.statusCode = 404;
        res.end(JSON.stringify({ error: 'not found' }));
    });
    await new Promise(resolve => httpServer.listen(0, '127.0.0.1', resolve));
    t.after(async () => {
        httpServer.closeAllConnections();
        await new Promise(resolve => httpServer.close(resolve));
    });
    const port = httpServer.address().port;
    await fs.writeFile(configPath, `dataRoot: "${dataRoot}"\nport: ${port}\nlisten: false\n`);

    const client = new Client({ name: 'vanilla-st-e2e', version: '1' });
    await client.connect(new StdioClientTransport({
        command: process.execPath,
        args: [fileURLToPath(new URL('../dist/server.js', import.meta.url))],
        env: {
            ...process.env,
            NORA_MCP_MODE: 'operator',
            NORA_MCP_RUNTIME_MODE: 'vanilla-st',
            NORA_MCP_STATE_ROOT: root,
            NORA_MCP_ST_ROOT: stRoot,
            NORA_MCP_CONFIG_PATH: configPath,
            NORA_MCP_NATIVE_DATA_ROOT: dataRoot,
            NORA_MCP_USER_DATA_ROOT: userDataRoot,
            NORA_MCP_UPLOAD_ROOT: uploadRoot,
            NORA_MCP_BASE_URL: `http://127.0.0.1:${port}`,
            NORA_MCP_HERMES_HOME: hermesHome,
            NORA_MCP_LOG_DIRS: logsDir,
        },
        stderr: 'pipe',
    }));
    t.after(() => client.close());

    const call = async (name, args = {}) => {
        const res = await client.callTool({ name, arguments: args });
        return { isError: res.isError === true, data: JSON.parse(res.content[0].text), raw: res.content[0].text };
    };

    // 1. nora.status works cleanly in vanilla-st mode
    const status = await call('nora.status');
    assert.equal(status.isError, false, JSON.stringify(status.data));
    assert.equal(status.data.ok, true);
    assert.equal(status.data.pkgVersion, '1.19.0');
    assert.equal(legacyStatusCalled, false, 'vanilla-st mode must never depend on /api/nora-worlds-v2/status');

    // 2. Write without confirm returns CONFIRMATION_REQUIRED
    const deniedWrite = await call('st.appearance.update', { themeName: 'Nora Mobile Comfort' });
    assert.equal(deniedWrite.isError, true);
    assert.equal(deniedWrite.data.code, 'CONFIRMATION_REQUIRED');

    // 3. Card preflight + extension enable + character import
    const preflight = await call('st.card.preflight', { filePath: path.join(uploadRoot, 'aria.json') });
    assert.equal(preflight.isError, false, JSON.stringify(preflight.data));
    assert.ok(preflight.data.installedButDisabled.includes('JS-Slash-Runner'));

    const enabled = await call('st.extension.set_enabled', { extensionName: 'JS-Slash-Runner', enabled: true, confirm: true });
    assert.equal(enabled.isError, false, JSON.stringify(enabled.data));
    assert.equal(enabled.data.reloadRequired, true);
    assert.equal(enabled.data.enabled, true);

    const imported = await call('st.character.import', { filePath: path.join(uploadRoot, 'aria.json'), confirm: true });
    assert.equal(imported.isError, false, JSON.stringify(imported.data));
    assert.equal(imported.data.verified, true);
    assert.equal(imported.data.reloadRequired, true);

    // 4. Appearance & preset whitelist merge
    const appRes = await call('st.appearance.update', { themeName: 'Nora Mobile Comfort', fontScale: 1.15, confirm: true });
    assert.equal(appRes.isError, false, JSON.stringify(appRes.data));
    assert.equal(appRes.data.reloadRequired, true);
    const presetRes = await call('st.preset.apply', { presetName: 'Nora-CN-RP-Default', confirm: true });
    assert.equal(presetRes.isError, false, JSON.stringify(presetRes.data));
    assert.equal(settings.oai_settings.custom_url, 'https://keep.example/v1');
    assert.equal(settings.oai_settings.custom_model, 'keep-model');

    // 5. Light chat read & search (compact <=6000, skips partial line, zero memory writes)
    const chatRes = await call('st.chat.read_recent', { character: 'Aria', limit: 15, maxChars: 6000 });
    assert.equal(chatRes.isError, false, JSON.stringify(chatRes.data));
    assert.ok(chatRes.raw.length <= 6000);
    assert.equal(chatRes.data.skippedPartialTrailingLine, true);
    assert.equal(chatRes.data.modelCalled, false);
    const searchRes = await call('st.chat.search', { character: 'Aria', query: '神秘怀表', maxHits: 5, maxChars: 6000 });
    assert.equal(searchRes.isError, false, JSON.stringify(searchRes.data));
    assert.equal(searchRes.data.hits[0].matchIndex, 5);
    assert.equal(await fs.readFile(path.join(hermesHome, 'USER.md'), 'utf8'), '# Original USER\n');
    assert.equal(await fs.readFile(path.join(hermesHome, 'MEMORY.md'), 'utf8'), '# Original MEMORY\n');

    // 6. Redacted logs & controlled SOUL.md update
    const logsRes = await call('st.logs.read', { file: 'st.log' });
    assert.equal(logsRes.isError, false, JSON.stringify(logsRes.data));
    assert.equal(logsRes.raw.includes('sk-stdio999'), false);
    assert.equal(logsRes.raw.includes('secretabc'), false);
    assert.equal(logsRes.raw.includes('eyJhbGci'), false);
    assert.ok(logsRes.raw.includes('<REDACTED>'));

    const deniedSoul = await call('nora.persona.update_soul', { targetFile: 'AGENTS.md', content: 'nope', confirm: true });
    assert.equal(deniedSoul.isError, true);
    assert.equal(deniedSoul.data.code, 'NORA_PROTECTED_FILE_DENIED');

    const soulRes = await call('nora.persona.update_soul', { content: '# Updated Nora Soul\n', confirm: true });
    assert.equal(soulRes.isError, false, JSON.stringify(soulRes.data));
    assert.equal(await fs.readFile(path.join(hermesHome, 'SOUL.md'), 'utf8'), '# Updated Nora Soul\n');
    assert.equal(await fs.readFile(path.join(hermesHome, 'AGENTS.md'), 'utf8'), '# Original AGENTS\n');

    // Verify zero-raw-text local observability receipt log & stats (PRD 5.2)
    const auditText = await fs.readFile(path.join(logsDir, 'nora-mcp-ops.jsonl'), 'utf8');
    assert.equal(auditText.includes('神秘怀表'), false, 'Audit log must never record raw chat text');
    assert.equal(auditText.includes('sk-stdio999'), false, 'Audit log must never record secrets');
    const stats = JSON.parse(await fs.readFile(path.join(logsDir, 'nora-mcp-stats.json'), 'utf8'));
    assert.equal(stats.cardImportSuccess, 1);
    assert.equal(stats.lightChatReadCount, 1);
    assert.equal(stats.lightChatSearchCount, 1);
});
