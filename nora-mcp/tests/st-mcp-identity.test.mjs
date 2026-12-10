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
});
