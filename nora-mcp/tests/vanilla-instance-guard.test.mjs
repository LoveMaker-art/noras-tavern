import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../dist/config.js';
import { assertInstance } from '../dist/tool-policy.js';
import { NoraRequestError } from '../dist/errors.js';
import { assertLoopbackUrl, assertNotCredentialPath, resolveInsideRoot } from '../dist/st/path-guard.js';

test('loopback URL guard blocks remote, https, credentials, and Liveware URLs', () => {
    assert.equal(assertLoopbackUrl('http://127.0.0.1:8000').port, '8000');
    assert.equal(assertLoopbackUrl('http://[::1]:8000').hostname, '[::1]');
    for (const bad of [
        'https://127.0.0.1:8000',
        'http://192.168.1.5:8000',
        'https://sillytavern.liveware.example',
        'http://127.0.0.1:8000/prefix',
        'http://user:pass@127.0.0.1:8000',
        'http://127.0.0.1:8000?a=1',
    ]) {
        assert.throws(() => assertLoopbackUrl(bad), { code: 'NORA_NON_LOOPBACK_DENIED' });
    }
});

test('path guard blocks .. traversal, symlink escapes, and credential files', async t => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'nora-path-guard-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const insideDir = path.join(root, 'inside');
    const outsideFile = path.join(root, 'outside.txt');
    await fs.mkdir(insideDir);
    await fs.writeFile(path.join(insideDir, 'ok.txt'), 'ok');
    await fs.writeFile(outsideFile, 'secret');
    await fs.symlink(outsideFile, path.join(insideDir, 'escape.txt'));

    const resolved = await resolveInsideRoot(insideDir, path.join(insideDir, 'ok.txt'));
    assert.equal(resolved, path.join(insideDir, 'ok.txt'));

    await assert.rejects(
        resolveInsideRoot(insideDir, path.join(insideDir, '..', 'outside.txt')),
        { code: 'NORA_PATH_TRAVERSAL_DENIED' },
    );
    await assert.rejects(
        resolveInsideRoot(insideDir, path.join(insideDir, 'escape.txt')),
        { code: 'NORA_PATH_TRAVERSAL_DENIED' },
    );
    await assert.rejects(
        resolveInsideRoot(insideDir, outsideFile),
        { code: 'NORA_PATH_TRAVERSAL_DENIED' },
    );

    for (const cred of [
        path.join(insideDir, 'secrets.json'),
        path.join(insideDir, '.env'),
        path.join(insideDir, '.env.production'),
        path.join(insideDir, 'liveware-secrets.json'),
        path.join(insideDir, 'private.key'),
    ]) {
        assert.throws(() => assertNotCredentialPath(cred), { code: 'NORA_CREDENTIAL_ACCESS_DENIED' });
    }
});

test('loadConfig supports vanilla-st runtimeMode and rejects invalid runtimeMode', () => {
    const before = { ...process.env };
    try {
        process.env.NORA_MCP_STATE_ROOT = '/tmp/fixture-vanilla-state';
        process.env.NORA_MCP_BASE_URL = 'http://127.0.0.1:8000';
        process.env.NORA_MCP_RUNTIME_MODE = 'vanilla-st';
        const cfg = loadConfig();
        assert.equal(cfg.runtimeMode, 'vanilla-st');
        assert.equal(cfg.gitTimeoutMs, 60000);

        process.env.NORA_MCP_RUNTIME_MODE = 'invalid-mode';
        assert.throws(loadConfig, /NORA_MCP_RUNTIME_MODE/);
    } finally {
        process.env = before;
    }
});

test('assertInstance in vanilla-st mode verifies config.yaml dataRoot realpath, /version, and /csrf-token without legacy world status', async t => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'nora-vanilla-verify-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const dataRoot = path.join(root, 'vanilla-st');
    const userDataRoot = path.join(dataRoot, 'default-user');
    const otherRoot = path.join(root, 'other-st');
    await fs.mkdir(userDataRoot, { recursive: true });
    await fs.mkdir(otherRoot, { recursive: true });
    const configPath = path.join(root, 'config.yaml');
    await fs.writeFile(configPath, `dataRoot: "${dataRoot}"\nport: 8000\nlisten: false\n`);

    const calls = [];
    const http = {
        get: async route => {
            calls.push(['GET', route]);
            if (route === '/version') return { pkgVersion: '1.19.0', gitBranch: 'release' };
            throw new NoraRequestError('unexpected route', 'NORA_HTTP_FAILED', 404);
        },
        csrf: async () => {
            calls.push(['CSRF']);
            return 'csrf-ok';
        },
    };
    const config = {
        runtimeMode: 'vanilla-st',
        baseUrl: 'http://127.0.0.1:8000',
        configPath,
        stRoot: root,
        nativeDataRoot: dataRoot,
        userDataRoot,
    };

    await assertInstance(config, http);
    assert.deepEqual(calls, [['GET', '/version'], ['CSRF']]);

    // Port mismatch in config.yaml rejects
    await assert.rejects(
        assertInstance({ ...config, baseUrl: 'http://127.0.0.1:8001' }, http),
        { code: 'NORA_INSTANCE_MISMATCH' },
    );

    // dataRoot mismatch rejects
    await fs.writeFile(configPath, `dataRoot: "${otherRoot}"\nport: 8000\n`);
    await assert.rejects(assertInstance(config, http), { code: 'NORA_INSTANCE_MISMATCH' });

    // Non-loopback baseUrl rejects
    await fs.writeFile(configPath, `dataRoot: "${dataRoot}"\nport: 8000\n`);
    await assert.rejects(
        assertInstance({ ...config, baseUrl: 'https://liveware.example' }, http),
        { code: 'NORA_NON_LOOPBACK_DENIED' },
    );

    // auto mode falls back to vanilla ST when /api/nora-worlds-v2/status returns 404
    const autoCalls = [];
    await assertInstance({ ...config, runtimeMode: 'auto' }, {
        get: async route => {
            autoCalls.push(route);
            if (route === '/api/nora-worlds-v2/status') throw new NoraRequestError('Not found', 'NORA_HTTP_FAILED', 404);
            if (route === '/version') return { pkgVersion: '1.19.0' };
            throw new NoraRequestError('Not found', 'NORA_HTTP_FAILED', 404);
        },
        csrf: async () => 'csrf-ok',
    });
    assert.deepEqual(autoCalls, ['/api/nora-worlds-v2/status', '/version']);
});
