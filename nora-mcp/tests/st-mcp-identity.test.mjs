import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { loadConfig } from '../dist/config.js';

const mcpRoot = fileURLToPath(new URL('..', import.meta.url));

function withEnv(overrides, fn) {
    const saved = {};
    const keys = new Set([
        ...Object.keys(overrides),
        ...Object.keys(process.env).filter(k => k.startsWith('ST_MCP_') || k.startsWith('NORA_MCP_') || k === 'HERMES_HOME'),
    ]);
    for (const key of keys) {
        saved[key] = process.env[key];
        delete process.env[key];
    }
    for (const [key, val] of Object.entries(overrides)) {
        if (val !== undefined) process.env[key] = val;
    }
    try {
        return fn();
    } finally {
        for (const [key, val] of Object.entries(saved)) {
            if (val === undefined) delete process.env[key];
            else process.env[key] = val;
        }
    }
}

test('package.json exposes st-mcp primary bin, nora-mcp compatibility alias, and version 0.4.0', async () => {
    const pkg = JSON.parse(await fs.readFile(path.join(mcpRoot, 'package.json'), 'utf8'));
    assert.equal(pkg.version, '0.4.0');
    assert.equal(pkg.bin['st-mcp'], './dist/server.js');
    assert.equal(pkg.bin['nora-mcp'], './dist/server.js');
    assert.match(pkg.description, /st-mcp|SillyTavern/i);
});

test('loadConfig prefers ST_MCP_* over NORA_MCP_* and preserves full backward compatibility', () => {
    const cfgPreferred = withEnv({
        ST_MCP_MODE: 'operator',
        NORA_MCP_MODE: 'read-only',
        ST_MCP_RUNTIME_MODE: 'vanilla-st',
        NORA_MCP_RUNTIME_MODE: 'legacy',
        ST_MCP_STATE_ROOT: '/tmp/st-state',
        NORA_MCP_STATE_ROOT: '/tmp/nora-state',
        ST_MCP_PROJECT_ROOT: '/tmp/st-proj',
        NORA_MCP_PROJECT_ROOT: '/tmp/nora-proj',
        ST_MCP_ST_ROOT: '/tmp/st-root',
        NORA_MCP_ST_ROOT: '/tmp/nora-st-root',
        ST_MCP_NATIVE_DATA_ROOT: '/tmp/st-native',
        NORA_MCP_NATIVE_DATA_ROOT: '/tmp/nora-native',
        ST_MCP_USER_DATA_ROOT: '/tmp/st-user',
        NORA_MCP_USER_DATA_ROOT: '/tmp/nora-user',
        ST_MCP_CONFIG_PATH: '/tmp/st-config.yaml',
        NORA_MCP_CONFIG_PATH: '/tmp/nora-config.yaml',
        ST_MCP_BASE_URL: 'http://127.0.0.1:8123',
        NORA_MCP_BASE_URL: 'http://127.0.0.1:8799',
        ST_MCP_HERMES_HOME: '/tmp/st-hermes',
        NORA_MCP_HERMES_HOME: '/tmp/nora-hermes',
        ST_MCP_UPLOAD_ROOT: '/tmp/st-uploads',
        NORA_MCP_UPLOAD_ROOT: '/tmp/nora-uploads',
        ST_MCP_TIMEOUT_MS: '15000',
        NORA_MCP_TIMEOUT_MS: '45000',
        ST_MCP_MODEL_TIMEOUT_MS: '120000',
        NORA_MCP_MODEL_TIMEOUT_MS: '240000',
        ST_MCP_GIT_TIMEOUT_MS: '55000',
        NORA_MCP_GIT_TIMEOUT_MS: '40000',
        ST_MCP_LOG_DIRS: '/tmp/st-logs',
        NORA_MCP_LOG_DIRS: '/tmp/nora-logs',
    }, () => loadConfig());

    assert.equal(cfgPreferred.mode, 'operator');
    assert.equal(cfgPreferred.runtimeMode, 'vanilla-st');
    assert.equal(cfgPreferred.stateRoot, path.resolve('/tmp/st-state'));
    assert.equal(cfgPreferred.projectRoot, path.resolve('/tmp/st-proj'));
    assert.equal(cfgPreferred.stRoot, path.resolve('/tmp/st-root'));
    assert.equal(cfgPreferred.nativeDataRoot, path.resolve('/tmp/st-native'));
    assert.equal(cfgPreferred.userDataRoot, path.resolve('/tmp/st-user'));
    assert.equal(cfgPreferred.configPath, path.resolve('/tmp/st-config.yaml'));
    assert.equal(cfgPreferred.baseUrl, 'http://127.0.0.1:8123');
    assert.equal(cfgPreferred.hermesHome, path.resolve('/tmp/st-hermes'));
    assert.equal(cfgPreferred.uploadRoot, path.resolve('/tmp/st-uploads'));
    assert.equal(cfgPreferred.timeoutMs, 15000);
    assert.equal(cfgPreferred.modelTimeoutMs, 120000);
    assert.equal(cfgPreferred.gitTimeoutMs, 55000);
    assert.deepEqual(cfgPreferred.logDirs, [path.resolve('/tmp/st-logs')]);

    // Legacy NORA_MCP_* only still works identically
    const cfgLegacy = withEnv({
        NORA_MCP_MODE: 'operator',
        NORA_MCP_RUNTIME_MODE: 'vanilla-st',
        NORA_MCP_STATE_ROOT: '/tmp/legacy-state',
        NORA_MCP_BASE_URL: 'http://127.0.0.1:8000',
        NORA_MCP_TIMEOUT_MS: '22000',
    }, () => loadConfig());

    assert.equal(cfgLegacy.mode, 'operator');
    assert.equal(cfgLegacy.runtimeMode, 'vanilla-st');
    assert.equal(cfgLegacy.stateRoot, path.resolve('/tmp/legacy-state'));
    assert.equal(cfgLegacy.baseUrl, 'http://127.0.0.1:8000');
    assert.equal(cfgLegacy.timeoutMs, 22000);

    // Missing both ST_MCP_STATE_ROOT and NORA_MCP_STATE_ROOT throws
    assert.throws(() => withEnv({}, () => loadConfig()), /ST_MCP_STATE_ROOT|NORA_MCP_STATE_ROOT/);
});

test('Stdio MCP server identifies itself as st-mcp 0.4.0 when started with ST_MCP_* env vars', async t => {
    const tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-mcp-id-')));
    t.after(() => fs.rm(tmp, { recursive: true, force: true }));

    const transport = new StdioClientTransport({
        command: process.execPath,
        args: [path.join(mcpRoot, 'dist', 'server.js')],
        env: {
            PATH: process.env.PATH || '',
            ST_MCP_MODE: 'read-only',
            ST_MCP_RUNTIME_MODE: 'vanilla-st',
            ST_MCP_STATE_ROOT: tmp,
            ST_MCP_BASE_URL: 'http://127.0.0.1:8000',
        },
        stderr: 'pipe',
    });
    const client = new Client({ name: 'st-mcp-identity-test', version: '0.1.0' });
    await client.connect(transport);
    t.after(() => client.close().catch(() => {}));

    const serverVersion = client.getServerVersion();
    assert.equal(serverVersion?.name, 'st-mcp');
    assert.equal(serverVersion?.version, '0.4.0');

    const { tools } = await client.listTools();
    assert.equal(tools.length, 57, 'vanilla-st read-only must expose the 57 active read-capable tools (51 st.* incl. mixed read-only sub-actions + 6 nora.*)');
    assert.ok(tools.some(t => t.name === 'st.play.snapshot'));
    assert.ok(tools.some(t => t.name === 'st.chat.authors_note'));
    assert.ok(tools.some(t => t.name === 'st.worldbook.settings_get'));
    assert.ok(tools.some(t => t.name === 'st.tag.list'));
    assert.ok(tools.some(t => t.name === 'st.theme.manage'));
    assert.ok(tools.some(t => t.name === 'st.regex.manage'));
    assert.ok(tools.some(t => t.name === 'st.user_persona.manage'));
    assert.ok(tools.some(t => t.name === 'st.background.manage'));
    assert.ok(tools.some(t => t.name === 'st.chat.recent'));
    assert.ok(tools.some(t => t.name === 'st.chat.group_read'));
    assert.ok(tools.some(t => t.name === 'st.chat.bookmarks'));
    assert.ok(tools.some(t => t.name === 'st.variables.manage'));
    assert.ok(tools.some(t => t.name === 'st.extension.git'));
    assert.ok(tools.some(t => t.name === 'st.tokenizer.count'));
    assert.ok(tools.some(t => t.name === 'st.snapshot.manage'));
    assert.ok(tools.some(t => t.name === 'st.databank.manage'));
    assert.ok(tools.some(t => t.name === 'st.summarize.manage'));
    assert.ok(tools.some(t => t.name === 'st.vectors.manage'));
    assert.ok(tools.some(t => t.name === 'st.translate.manage'));
    assert.ok(tools.some(t => t.name === 'st.sprites.manage'));
    assert.ok(tools.some(t => t.name === 'st.gallery.manage'));
    assert.ok(tools.some(t => t.name === 'st.assets.manage'));
    assert.ok(tools.some(t => t.name === 'st.advanced_ui.manage'));
    assert.ok(tools.some(t => t.name === 'st.config.inspect'));
    assert.ok(tools.some(t => t.name === 'st.card.search_public'));
    assert.ok(tools.some(t => t.name === 'st.card.fetch_public'));
    assert.ok(tools.some(t => t.name === 'nora.telemetry.manage'));
    for (const tool of tools) {
        assert.ok(
            tool.name.startsWith('st.') || ['nora.status', 'nora.control_map', 'nora.config_locations', 'nora.local_index', 'nora.persona.read_soul', 'nora.telemetry.manage'].includes(tool.name),
            `Unexpected legacy or write tool exposed in vanilla-st read-only: ${tool.name}`,
        );
    }
});

test('Stdio MCP hides all 51 retired 1.x legacy tools in vanilla-st operator mode while preserving 147 tools in legacy mode', async t => {
    const tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-mcp-surface-')));
    t.after(() => fs.rm(tmp, { recursive: true, force: true }));

    const startClient = async (runtimeMode) => {
        const transport = new StdioClientTransport({
            command: process.execPath,
            args: [path.join(mcpRoot, 'dist', 'server.js')],
            env: {
                PATH: process.env.PATH || '',
                ST_MCP_MODE: 'operator',
                ST_MCP_RUNTIME_MODE: runtimeMode,
                ST_MCP_STATE_ROOT: tmp,
                ST_MCP_BASE_URL: 'http://127.0.0.1:8000',
            },
            stderr: 'pipe',
        });
        const client = new Client({ name: `st-mcp-surface-${runtimeMode}`, version: '0.1.0' });
        await client.connect(transport);
        t.after(() => client.close().catch(() => {}));
        return client;
    };

    const vanillaClient = await startClient('vanilla-st');
    const vanillaToolDefs = (await vanillaClient.listTools()).tools;
    const vanillaTools = vanillaToolDefs.map((item) => item.name);
    assert.equal(vanillaTools.length, 97, 'vanilla-st operator must expose exactly 97 active tools (90 st.* + 7 nora.*)');

    const appearanceUpdateTool = vanillaToolDefs.find((item) => item.name === 'st.appearance.update');
    assert.ok(appearanceUpdateTool, 'st.appearance.update must be registered in vanilla-st operator mode');
    assert.match(
        appearanceUpdateTool.description || '',
        /:root\s*\{\s*--nora-safe-bottom-override:\s*52px;\s*\}/,
        'st.appearance.update tool description must expose :root { --nora-safe-bottom-override: 52px; }',
    );
    assert.match(appearanceUpdateTool.description || '', /0px/);
    assert.match(appearanceUpdateTool.description || '', /#chat \.mes_text/);
    const customCssSchema = appearanceUpdateTool.inputSchema?.properties?.customCss;
    assert.ok(customCssSchema && typeof customCssSchema.description === 'string', 'customCss schema must carry a description');
    assert.match(
        customCssSchema.description,
        /:root\s*\{\s*--nora-safe-bottom-override:\s*52px;\s*\}/,
        'customCss parameter description must expose :root { --nora-safe-bottom-override: 52px; }',
    );
    assert.match(customCssSchema.description, /0px/);
    assert.match(customCssSchema.description, /#chat \.mes_text/);
    for (const retired of [
        'nora.world.list', 'nora.world.import', 'nora.story.progress', 'nora.story.card',
        'nora.ledger.status', 'nora.backup.list', 'nora.library.list', 'nora.control.execute',
        'nora.mvu_model.get', 'nora.preset.import', 'nora.operation.get', 'nora.session.read',
        'nora.background.import', 'nora.export',
    ]) {
        assert.ok(!vanillaTools.includes(retired), `Retired 1.x tool leaked in vanilla-st mode: ${retired}`);
    }
    for (const active of [
        'st.card.create', 'st.card.search_public', 'st.card.fetch_public', 'st.play.snapshot',
        'st.character.import', 'st.character.manage', 'st.chat.read_recent', 'st.extension.install',
        'st.worldbook.settings_get', 'st.worldbook.settings_update', 'st.worldbook.manage',
        'st.tag.list', 'st.tag.manage', 'st.preset.manage', 'st.theme.manage',
        'st.regex.manage', 'st.quick_reply.manage', 'st.user_persona.manage', 'st.extension.git',
        'st.chat.recent', 'st.chat.group_read', 'st.chat.import', 'st.chat.bookmarks',
        'st.variables.manage', 'st.tokenizer.count', 'st.snapshot.manage',
        'st.databank.manage', 'st.summarize.manage', 'st.vectors.manage', 'st.translate.manage',
        'st.sprites.manage', 'st.gallery.manage', 'st.assets.manage', 'st.advanced_ui.manage', 'st.config.inspect',
        'st.connection.secrets_list', 'st.connection.configure', 'st.connection.profile_manage',
        'nora.status', 'nora.control_map', 'nora.config_locations', 'nora.local_index',
        'nora.persona.read_soul', 'nora.persona.update_soul', 'nora.telemetry.manage',
    ]) {
        assert.ok(vanillaTools.includes(active), `Expected 2.0 tool missing in vanilla-st mode: ${active}`);
    }

    const controlMapRes = await vanillaClient.callTool({ name: 'nora.control_map', arguments: {} });
    const controlMap = JSON.parse(controlMapRes.content[0].text);
    assert.equal(controlMap.runtimeMode, 'vanilla-st');
    assert.equal(controlMap.retiredLegacyTools, 'hidden-in-vanilla-st');
    assert.equal(controlMap.availableTools.length, 97);
    assert.equal(controlMap.frontendExecution, 'not-used-in-vanilla-st');

    const locationsRes = await vanillaClient.callTool({ name: 'nora.config_locations', arguments: {} });
    const locations = JSON.parse(locationsRes.content[0].text);
    assert.equal(locations.runtimeMode, 'vanilla-st');
    assert.ok(!JSON.stringify(locations).includes('nora-world-core'), 'vanilla-st config_locations must not advertise retired nora-world-core');
    assert.ok(!JSON.stringify(locations).includes('story_profile_runtime'), 'vanilla-st config_locations must not advertise retired story_profile_runtime');

    const legacyClient = await startClient('legacy');
    const legacyTools = (await legacyClient.listTools()).tools.map((item) => item.name);
    assert.equal(legacyTools.length, 148, 'legacy operator mode must preserve all 148 tools for 1.x compatibility');
    assert.ok(legacyTools.includes('nora.world.import'));
    assert.ok(legacyTools.includes('nora.story.progress'));
});
