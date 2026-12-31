import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StChatGroupBgConnPlane } from '../dist/st/chat-group-bg-conn-plane.js';

const mcpRoot = fileURLToPath(new URL('..', import.meta.url));

function createStSecretsAndSettingsMock() {
    let settings = {
        main_api: 'openai',
        selected_proxy: '',
        background_all: 'castle.jpg',
        power_user: {
            theme: 'Nora Mobile Comfort',
            font_scale: 1.15,
            chat_width: 96,
            fast_ui_mode: true,
        },
        oai_settings: {
            chat_completion_source: 'deepseek',
            deepseek_model: 'deepseek-chat',
            openai_model: 'gpt-4o',
            custom_url: 'https://existing-relay.example.com/v1',
            custom_model: 'existing-model',
            preset_settings_openai: 'Nora-CN-RP-Default',
            temp_openai: 0.85,
            openai_max_tokens: 2048,
        },
        extension_settings: {
            disabledExtensions: ['some-optional-ext'],
            regex: [{ id: 'r1', scriptName: 'KeepMe' }],
            connectionManager: {
                selectedProfile: 'prof-ds',
                profiles: [
                    {
                        id: 'prof-ds',
                        name: '常用 DeepSeek',
                        mode: 'cc',
                        api: 'deepseek',
                        model: 'deepseek-chat',
                        preset: 'Nora-CN-RP-Default',
                        'secret-id': 'sec-ds-1',
                    },
                    {
                        id: 'prof-test',
                        name: '测试中转',
                        mode: 'cc',
                        api: 'custom',
                        model: 'test-model-1',
                        'api-url': 'https://old-test.example.com/v1',
                        preset: 'Nora-CN-RP-Default',
                        'secret-id': 'sec-custom-1',
                    },
                ],
            },
        },
    };

    const secrets = {
        api_key_deepseek: [
            { id: 'sec-ds-1', value: 'sk-existing-deepseek-keep', label: '常用 DeepSeek', active: true },
        ],
        api_key_custom: [
            { id: 'sec-custom-1', value: 'sk-existing-custom-old', label: '测试中转', active: true },
        ],
        // Non-text-chat secret (TTS) that must NEVER be exposed or modified
        api_key_elevenlabs: [
            { id: 'sec-tts-1', value: 'sk-tts-do-not-touch', label: 'TTS Voice', active: true },
        ],
    };

    let secretSeq = 100;
    let failNextSettingsSave = false;
    const calls = [];
    let simulateAllowKeysExposure = false;

    const httpMock = {
        async get(route) { throw new Error(`unexpected GET ${route}`); },
        async download(route) { throw new Error(`unexpected download ${route}`); },
        async post(route, body) {
            calls.push({ route, body: structuredClone(body) });
            if (route === '/api/secrets/view' || route === '/api/secrets/find') {
                throw new Error(`FORBIDDEN secret read endpoint called: ${route}`);
            }
            if (route === '/api/settings/get') {
                return { settings: JSON.stringify(settings) };
            }
            if (route === '/api/settings/save') {
                if (failNextSettingsSave) {
                    failNextSettingsSave = false;
                    throw new Error('Simulated settings save disk error');
                }
                settings = structuredClone(body);
                return { result: 'ok' };
            }
            if (route === '/api/secrets/read') {
                const state = {};
                for (const [k, arr] of Object.entries(secrets)) {
                    state[k] = arr.length > 0
                        ? arr.map((item) => ({
                            id: item.id,
                            // Simulate ST returning either masked or raw value (when allowKeysExposure=true)
                            value: simulateAllowKeysExposure ? item.value : `*******${item.value.slice(-3)}`,
                            label: item.label,
                            active: item.active,
                        }))
                        : null;
                }
                return state;
            }
            if (route === '/api/secrets/write') {
                const { key, value, label } = body;
                if (!Array.isArray(secrets[key])) secrets[key] = [];
                for (const item of secrets[key]) item.active = false;
                const id = `sec-new-${++secretSeq}`;
                secrets[key].push({ id, value, label: label || 'Unlabeled', active: true });
                return { id };
            }
            if (route === '/api/secrets/rotate') {
                const { key, id } = body;
                const arr = secrets[key];
                if (Array.isArray(arr)) {
                    const target = arr.find((item) => item.id === id);
                    if (target) {
                        for (const item of arr) item.active = false;
                        target.active = true;
                    }
                }
                return {};
            }
            if (route === '/api/secrets/delete') {
                const { key, id } = body;
                const arr = secrets[key];
                if (Array.isArray(arr)) {
                    const idx = arr.findIndex((item) => (id ? item.id === id : item.active));
                    if (idx !== -1) arr.splice(idx, 1);
                    if (arr.length > 0 && !arr.some((item) => item.active)) arr[0].active = true;
                    if (arr.length === 0) delete secrets[key];
                }
                return {};
            }
            throw new Error(`unexpected POST ${route}`);
        },
    };

    return {
        http: httpMock,
        getSettings: () => settings,
        getSecrets: () => secrets,
        snapshot: () => JSON.stringify({ settings, secrets }),
        calls,
        setFailNextSettingsSave: (v) => { failNextSettingsSave = v; },
        setSimulateAllowKeysExposure: (v) => { simulateAllowKeysExposure = v; },
    };
}

async function startLocalProbeStub(t, handler) {
    let requestCount = 0;
    const srv = http.createServer((req, res) => {
        requestCount += 1;
        handler(req, res, requestCount);
    });
    await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise((resolve) => srv.close(() => resolve())));
    const { port } = srv.address();
    return {
        baseUrl: `http://127.0.0.1:${port}/v1`,
        getRequestCount: () => requestCount,
    };
}

test('Task 1.1 (US-004 / LLM01·06): missing confirm, SSRF/cloud-metadata/file/credential URLs, and unsupported sources are hard-rejected with zero writes and zero probes', async () => {
    const mock = createStSecretsAndSettingsMock();
    const before = mock.snapshot();
    let probeInvoked = 0;

    const plane = new StChatGroupBgConnPlane(
        { stateRoot: '/tmp/unused', userDataRoot: '/tmp/unused', uploadRoot: '/tmp/unused' },
        mock.http,
        {
            probeFetch: async () => {
                probeInvoked += 1;
                return new Response(JSON.stringify({ data: [] }), { status: 200 });
            },
        },
    );

    // 1. Illegal protocol & embedded credentials (confirm is optional in 3.0 operator mode)
    await assert.rejects(
        plane.configureConnection({
            source: 'custom',
            customUrl: 'file:///etc/passwd',
            apiKey: 'sk-test-secret-998877',
            model: 'deepseek-chat',
        }),
        { code: 'NORA_CONNECTION_URL_INVALID' },
    );
    assert.equal(probeInvoked, 0);
    assert.equal(mock.snapshot(), before);
    await assert.rejects(
        plane.configureConnection({
            source: 'custom',
            customUrl: 'https://user:pass@example.com/v1',
            apiKey: 'sk-test-secret-998877',
            model: 'deepseek-chat',
            confirm: true,
        }),
        { code: 'NORA_SENSITIVE_FIELD_DENIED' },
    );

    // 3. Cloud metadata & high-risk internal SSRF targets
    const ssrfUrls = [
        'http://169.254.169.254/latest/meta-data',
        'http://169.254.170.2/v2/credentials',
        'http://100.100.100.200/latest/meta-data',
        'http://metadata.google.internal/computeMetadata/v1',
        'http://127.0.0.1:8000/v1',
        'http://localhost:8000/v1',
        'http://10.0.0.1/v1',
        'http://172.16.0.1/v1',
        'http://192.168.1.1/v1',
        'http://[::1]:8000/v1',
        'http://[::ffff:169.254.169.254]/v1',
        'http://[fd00:ec2::254]/latest/meta-data',
    ];
    for (const url of ssrfUrls) {
        await assert.rejects(
            plane.configureConnection({
                source: 'custom',
                customUrl: url,
                apiKey: 'sk-test-secret-998877',
                model: 'deepseek-chat',
                confirm: true,
            }),
            { code: 'NORA_CONNECTION_URL_SSRF_BLOCKED' },
            `Expected SSRF block for ${url}`,
        );
    }

    // 4. DNS rebinding / hostname resolving to cloud metadata or loopback is blocked before outbound fetch
    const dnsPlane = new StChatGroupBgConnPlane(
        { stateRoot: '/tmp/unused', userDataRoot: '/tmp/unused', uploadRoot: '/tmp/unused' },
        mock.http,
        {
            dnsLookup: async () => [{ address: '169.254.169.254', family: 4 }],
            probeFetch: async () => {
                probeInvoked += 1;
                return new Response('{}', { status: 200 });
            },
        },
    );
    await assert.rejects(
        dnsPlane.configureConnection({
            source: 'custom',
            customUrl: 'https://rebind.attacker.example/v1',
            apiKey: 'sk-test-secret-998877',
            model: 'deepseek-chat',
            confirm: true,
        }),
        { code: 'NORA_CONNECTION_URL_SSRF_BLOCKED' },
    );

    // 5. Unsupported / non-text-chat sources hard-rejected
    for (const badSource of ['kobold', 'ooba', 'tts', 'stability', 'elevenlabs']) {
        await assert.rejects(
            plane.configureConnection({
                source: badSource,
                apiKey: 'sk-test-secret-998877',
                model: 'any-model',
                confirm: true,
            }),
            { code: 'NORA_CONNECTION_SOURCE_UNSUPPORTED' },
        );
    }

    assert.equal(probeInvoked, 0, 'Zero outbound probe requests allowed on rejected inputs');
    assert.equal(mock.snapshot(), before, 'Original settings and secrets must remain byte-for-byte unchanged');
});

test('Task 1.1 & 1.2 (US-001 / LLM02·10): 8s read-only probe gates persistence (200 writes, 401/404/timeout/redirect preserve old config with 1 request and 0 secret leak, forceSave skips probe)', async (t) => {
    const testSecret = 'sk-test-secret-998877';
    const rawNonSkSecret = 'custom-token-plain-998877';

    // 1. 401 auth error -> zero writes, zero retries, zero secret leak even if server echoes auth header
    const stub401 = await startLocalProbeStub(t, (req, res) => {
        res.statusCode = 401;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ error: `Invalid auth: ${req.headers.authorization || ''}` }));
    });
    const mock401 = createStSecretsAndSettingsMock();
    const snap401 = mock401.snapshot();
    const plane401 = new StChatGroupBgConnPlane(
        { stateRoot: '/tmp/unused', userDataRoot: '/tmp/unused', uploadRoot: '/tmp/unused' },
        mock401.http,
        { allowLoopbackForTest: true },
    );
    const res401 = await plane401.configureConnection({
        source: 'custom',
        customUrl: stub401.baseUrl,
        apiKey: testSecret,
        model: 'deepseek-chat',
        profileName: '失败测试',
        confirm: true,
    });
    assert.equal(res401.ok, false);
    assert.equal(res401.saved, false);
    assert.equal(res401.probeStatus, 'auth_error');
    assert.equal(res401.httpStatus, 401);
    assert.equal(stub401.getRequestCount(), 1, 'Must issue strictly 1 request with zero retries');
    assert.equal(mock401.snapshot(), snap401, 'Settings and secrets must be 0 bytes changed on 401');
    assert.equal(JSON.stringify(res401).includes(testSecret), false, 'Response must never leak plaintext key');

    // 2. 404 endpoint path error -> zero writes, zero retries
    const stub404 = await startLocalProbeStub(t, (_req, res) => {
        res.statusCode = 404;
        res.end('Not Found');
    });
    const mock404 = createStSecretsAndSettingsMock();
    const snap404 = mock404.snapshot();
    const plane404 = new StChatGroupBgConnPlane(
        { stateRoot: '/tmp/unused', userDataRoot: '/tmp/unused', uploadRoot: '/tmp/unused' },
        mock404.http,
        { allowLoopbackForTest: true },
    );
    const res404 = await plane404.configureConnection({
        source: 'custom',
        customUrl: stub404.baseUrl,
        apiKey: rawNonSkSecret,
        model: 'deepseek-chat',
        confirm: true,
    });
    assert.equal(res404.ok, false);
    assert.equal(res404.saved, false);
    assert.equal(res404.probeStatus, 'network_error');
    assert.equal(res404.httpStatus, 404);
    assert.equal(stub404.getRequestCount(), 1);
    assert.equal(mock404.snapshot(), snap404);
    assert.equal(JSON.stringify(res404).includes(rawNonSkSecret), false);

    // 3. Redirect 302 to metadata -> blocked, zero writes, 1 request
    const stub302 = await startLocalProbeStub(t, (_req, res) => {
        res.statusCode = 302;
        res.setHeader('location', 'http://169.254.169.254/latest/meta-data');
        res.end();
    });
    const mock302 = createStSecretsAndSettingsMock();
    const snap302 = mock302.snapshot();
    const plane302 = new StChatGroupBgConnPlane(
        { stateRoot: '/tmp/unused', userDataRoot: '/tmp/unused', uploadRoot: '/tmp/unused' },
        mock302.http,
        { allowLoopbackForTest: true },
    );
    const res302 = await plane302.configureConnection({
        source: 'custom',
        customUrl: stub302.baseUrl,
        apiKey: testSecret,
        model: 'deepseek-chat',
        confirm: true,
    });
    assert.equal(res302.ok, false);
    assert.equal(res302.saved, false);
    assert.equal(res302.probeStatus, 'network_error');
    assert.equal(stub302.getRequestCount(), 1);
    assert.equal(mock302.snapshot(), snap302);

    // 4. Slow server > 8s -> default 8s hard timeout aborts in budget, requestCount === 1, 0 writes
    const timers = [];
    const stubSlow = await startLocalProbeStub(t, (_req, res) => {
        const timer = setTimeout(() => {
            if (!res.writableEnded) {
                res.statusCode = 200;
                res.end(JSON.stringify({ data: [] }));
            }
        }, 12000);
        timer.unref();
        timers.push(timer);
    });
    t.after(() => timers.forEach((tm) => clearTimeout(tm)));
    const mockSlow = createStSecretsAndSettingsMock();
    const snapSlow = mockSlow.snapshot();
    const planeSlow = new StChatGroupBgConnPlane(
        { stateRoot: '/tmp/unused', userDataRoot: '/tmp/unused', uploadRoot: '/tmp/unused' },
        mockSlow.http,
        { allowLoopbackForTest: true },
    );
    const t0 = Date.now();
    const resSlow = await planeSlow.configureConnection({
        source: 'custom',
        customUrl: stubSlow.baseUrl,
        apiKey: testSecret,
        model: 'deepseek-chat',
        confirm: true,
    });
    const elapsed = Date.now() - t0;
    assert.equal(resSlow.ok, false);
    assert.equal(resSlow.saved, false);
    assert.equal(resSlow.probeStatus, 'timeout');
    assert.equal(stubSlow.getRequestCount(), 1, 'Timed-out probe must NOT retry');
    assert.ok(elapsed >= 7500 && elapsed <= 9500, `Expected default 8s timeout abort, got ${elapsed}ms`);
    assert.equal(mockSlow.snapshot(), snapSlow, 'Timed-out probe must leave old config untouched');
    assert.equal(JSON.stringify(resSlow).includes(testSecret), false);

    // 5. 200 OK happy path -> writes secret, syncs runtime + Connection Profile (create then update), preserves presets/appearance/extensions
    let capturedAuth = '';
    let capturedMethod = '';
    let capturedUrl = '';
    const stub200 = await startLocalProbeStub(t, (req, res) => {
        capturedAuth = String(req.headers.authorization || '');
        capturedMethod = String(req.method || '');
        capturedUrl = String(req.url || '');
        res.statusCode = 200;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ data: [{ id: 'deepseek-chat' }] }));
    });
    const mock200 = createStSecretsAndSettingsMock();
    const plane200 = new StChatGroupBgConnPlane(
        { stateRoot: '/tmp/unused', userDataRoot: '/tmp/unused', uploadRoot: '/tmp/unused' },
        mock200.http,
        { allowLoopbackForTest: true },
    );
    const created = await plane200.configureConnection({
        source: 'custom',
        customUrl: stub200.baseUrl,
        apiKey: testSecret,
        model: 'deepseek-chat',
        profileName: '主力中转',
        confirm: true,
    });
    assert.equal(capturedMethod, 'GET');
    assert.equal(capturedUrl, '/v1/models');
    assert.equal(capturedAuth, `Bearer ${testSecret}`);
    assert.equal(stub200.getRequestCount(), 1);
    assert.equal(created.ok, true);
    assert.equal(created.saved, true);
    assert.equal(created.verified, true);
    assert.equal(created.reloadRequired, true);
    assert.equal(created.profileAction, 'create');
    assert.equal(created.probeStatus, 'ok');
    assert.equal(created.secretsExcluded, true);
    assert.equal(JSON.stringify(created).includes(testSecret), false);

    const stAfter = mock200.getSettings();
    assert.equal(stAfter.main_api, 'openai');
    assert.equal(stAfter.oai_settings.chat_completion_source, 'custom');
    assert.equal(stAfter.oai_settings.custom_model, 'deepseek-chat');
    assert.equal(stAfter.oai_settings.custom_url, stub200.baseUrl);
    assert.equal(stAfter.oai_settings.preset_settings_openai, 'Nora-CN-RP-Default', 'Preset must be preserved');
    assert.equal(stAfter.oai_settings.temp_openai, 0.85, 'Sampling params must be preserved');
    assert.equal(stAfter.power_user.theme, 'Nora Mobile Comfort', 'Mobile appearance must be preserved');
    assert.deepEqual(stAfter.extension_settings.disabledExtensions, ['some-optional-ext'], 'Extensions must be preserved');
    assert.equal(stAfter.extension_settings.connectionManager.profiles.length, 3, 'Existing 2 profiles preserved + 1 created');
    assert.equal(stAfter.extension_settings.connectionManager.selectedProfile, created.profileId);

    // Updating the same profileName updates in-place (profileAction: "update") without duplicating
    const updated = await plane200.configureConnection({
        source: 'custom',
        customUrl: stub200.baseUrl,
        apiKey: rawNonSkSecret,
        model: 'deepseek-reasoner',
        profileName: '主力中转',
        confirm: true,
    });
    assert.equal(updated.ok, true);
    assert.equal(updated.profileAction, 'update');
    assert.equal(updated.profileId, created.profileId);
    assert.equal(mock200.getSettings().extension_settings.connectionManager.profiles.length, 3);
    assert.equal(mock200.getSettings().oai_settings.custom_model, 'deepseek-reasoner');
    assert.equal(JSON.stringify(updated).includes(rawNonSkSecret), false);

    // 6. Mid-write rollback when /api/settings/save fails after /api/secrets/write
    const mockRollback = createStSecretsAndSettingsMock();
    const secretsBeforeRollback = JSON.stringify(mockRollback.getSecrets());
    mockRollback.setFailNextSettingsSave(true);
    const planeRollback = new StChatGroupBgConnPlane(
        { stateRoot: '/tmp/unused', userDataRoot: '/tmp/unused', uploadRoot: '/tmp/unused' },
        mockRollback.http,
        { allowLoopbackForTest: true },
    );
    await assert.rejects(
        planeRollback.configureConnection({
            source: 'custom',
            customUrl: stub200.baseUrl,
            apiKey: testSecret,
            model: 'deepseek-chat',
            profileName: '回滚测试',
            confirm: true,
        }),
    );
    assert.equal(JSON.stringify(mockRollback.getSecrets()), secretsBeforeRollback, 'Mid-write failure must roll back new secret and restore prior active secret');

    // 7. Explicit forceSave: true skips connectivity probe completely and persists
    let forceProbeCount = 0;
    const mockForce = createStSecretsAndSettingsMock();
    const planeForce = new StChatGroupBgConnPlane(
        { stateRoot: '/tmp/unused', userDataRoot: '/tmp/unused', uploadRoot: '/tmp/unused' },
        mockForce.http,
        {
            probeFetch: async () => {
                forceProbeCount += 1;
                throw new Error('Should not be called on forceSave');
            },
        },
    );
    const forced = await planeForce.configureConnection({
        source: 'custom',
        customUrl: 'https://force-relay.example.com/v1',
        apiKey: testSecret,
        model: 'gpt-4o-mini',
        profileName: '强制保存档',
        forceSave: true,
        confirm: true,
    });
    assert.equal(forceProbeCount, 0);
    assert.equal(forced.ok, true);
    assert.equal(forced.saved, true);
    assert.equal(forced.reloadRequired, true);
    assert.equal(forced.probeStatus, 'skipped');
    assert.equal(JSON.stringify(forced).includes(testSecret), false);
});

test('Task 1.3 (US-003 / LLM02): listConnectionSecrets is zero-plaintext even if allowKeysExposure=true; switch & delete profile/secret preserve all other profiles, presets, appearance, and extensions', async () => {
    const mock = createStSecretsAndSettingsMock();
    // Simulate worst-case ST config where allowKeysExposure=true causes /api/secrets/read to return plaintext values
    mock.setSimulateAllowKeysExposure(true);
    const plane = new StChatGroupBgConnPlane(
        { stateRoot: '/tmp/unused', userDataRoot: '/tmp/unused', uploadRoot: '/tmp/unused' },
        mock.http,
    );

    // 1. Read-only secrets & profiles metadata listing
    const list = await plane.listConnectionSecrets();
    assert.equal(list.ok, true);
    assert.equal(list.readOnly, true);
    assert.equal(list.secretsExcluded, true);
    assert.equal(list.connectionProfiles.length, 2);
    assert.equal(list.secrets.length, 2, 'Must exclude non-text-chat TTS secret');
    const serializedList = JSON.stringify(list);
    assert.equal(serializedList.includes('sk-existing-deepseek-keep'), false);
    assert.equal(serializedList.includes('sk-existing-custom-old'), false);
    assert.equal(serializedList.includes('sk-tts-do-not-touch'), false);
    assert.equal(serializedList.includes('api_key_elevenlabs'), false);

    // 2. Delete inactive profile "测试中转" -> removes profile + unshared secret handle, preserves "常用 DeepSeek" + presets/appearance/extensions
    const delInactive = await plane.manageConnectionProfile({
        action: 'delete',
        profileName: '测试中转',
        confirm: true,
    });
    assert.equal(delInactive.ok, true);
    assert.equal(delInactive.saved, true);
    assert.equal(delInactive.deleted, true);
    assert.equal(delInactive.verified, true);
    assert.equal(delInactive.reloadRequired, true);
    assert.equal(delInactive.wasActive, false);
    assert.equal(delInactive.secretDeleted, true);
    assert.equal(JSON.stringify(delInactive).includes('sk-existing-custom-old'), false);

    const afterDel = mock.getSettings();
    assert.equal(afterDel.extension_settings.connectionManager.profiles.length, 1);
    assert.equal(afterDel.extension_settings.connectionManager.profiles[0].name, '常用 DeepSeek');
    assert.equal(afterDel.extension_settings.connectionManager.selectedProfile, 'prof-ds');
    assert.equal(afterDel.oai_settings.preset_settings_openai, 'Nora-CN-RP-Default');
    assert.equal(afterDel.power_user.theme, 'Nora Mobile Comfort');
    assert.deepEqual(afterDel.extension_settings.disabledExtensions, ['some-optional-ext']);
    assert.equal(mock.getSecrets().api_key_custom, undefined, 'Unshared secret handle should be deleted');
    assert.equal(mock.getSecrets().api_key_deepseek.length, 1, 'Other provider secrets must remain intact');
    assert.equal(mock.getSecrets().api_key_elevenlabs.length, 1, 'Non-chat secrets must remain untouched');

    // 3. Switch between profiles syncs runtime settings + rotates active secret
    const mock2 = createStSecretsAndSettingsMock();
    const plane2 = new StChatGroupBgConnPlane(
        { stateRoot: '/tmp/unused', userDataRoot: '/tmp/unused', uploadRoot: '/tmp/unused' },
        mock2.http,
    );
    const switched = await plane2.manageConnectionProfile({
        action: 'switch',
        profileName: '测试中转',
        confirm: true,
    });
    assert.equal(switched.ok, true);
    assert.equal(switched.saved, true);
    assert.equal(switched.reloadRequired, true);
    assert.equal(switched.wasActive, false);
    assert.equal(mock2.getSettings().extension_settings.connectionManager.selectedProfile, 'prof-test');
    assert.equal(mock2.getSettings().oai_settings.chat_completion_source, 'custom');
    assert.equal(mock2.getSettings().oai_settings.custom_model, 'test-model-1');
    assert.equal(mock2.getSettings().oai_settings.custom_url, 'https://old-test.example.com/v1');

    // 4. Delete active profile -> reports wasActive: true and sets selectedProfile: null without touching other profiles
    const delActive = await plane2.manageConnectionProfile({
        action: 'delete',
        profileName: '测试中转',
        confirm: true,
    });
    assert.equal(delActive.ok, true);
    assert.equal(delActive.wasActive, true);
    assert.equal(mock2.getSettings().extension_settings.connectionManager.selectedProfile, null);
    assert.equal(mock2.getSettings().extension_settings.connectionManager.profiles.length, 1);
    assert.equal(mock2.getSettings().extension_settings.connectionManager.profiles[0].name, '常用 DeepSeek');

    // 5. Shared secret handle across 2 profiles is preserved when deleting only 1 profile
    const mockShared = createStSecretsAndSettingsMock();
    mockShared.getSettings().extension_settings.connectionManager.profiles.push({
        id: 'prof-ds-alt',
        name: '备用 DeepSeek',
        mode: 'cc',
        api: 'deepseek',
        model: 'deepseek-reasoner',
        'secret-id': 'sec-ds-1',
    });
    const planeShared = new StChatGroupBgConnPlane(
        { stateRoot: '/tmp/unused', userDataRoot: '/tmp/unused', uploadRoot: '/tmp/unused' },
        mockShared.http,
    );
    const delShared = await planeShared.manageConnectionProfile({
        action: 'delete',
        profileName: '备用 DeepSeek',
        confirm: true,
    });
    assert.equal(delShared.ok, true);
    assert.equal(delShared.deleted, true);
    assert.equal(delShared.secretDeleted, false, 'Shared secret handle must not be deleted while another profile references it');
    assert.equal(mockShared.getSecrets().api_key_deepseek.length, 1);

    // 6. Standalone secret switch (rotate) & delete by source + secretLabel
    const mockStandalone = createStSecretsAndSettingsMock();
    const planeStandalone = new StChatGroupBgConnPlane(
        { stateRoot: '/tmp/unused', userDataRoot: '/tmp/unused', uploadRoot: '/tmp/unused' },
        mockStandalone.http,
    );
    await mockStandalone.http.post('/api/secrets/write', { key: 'api_key_deepseek', value: 'sk-ds-second', label: 'DeepSeek 备用' });
    const rotated = await planeStandalone.manageConnectionProfile({
        action: 'switch',
        source: 'deepseek',
        secretLabel: '常用 DeepSeek',
        confirm: true,
    });
    assert.equal(rotated.ok, true);
    assert.equal(rotated.wasActive, false);
    assert.equal(mockStandalone.getSecrets().api_key_deepseek.find((s) => s.id === 'sec-ds-1').active, true);
    const delSecret = await planeStandalone.manageConnectionProfile({
        action: 'delete',
        source: 'deepseek',
        secretLabel: 'DeepSeek 备用',
        confirm: true,
    });
    assert.equal(delSecret.ok, true);
    assert.equal(delSecret.deleted, true);
    assert.equal(mockStandalone.getSecrets().api_key_deepseek.length, 1);
});

test('Official providers (claude, makersuite) use header auth with zero query-string key exposure and cap oversized probe bodies', async (t) => {
    const seen = [];
    const stub = await startLocalProbeStub(t, (req, res) => {
        seen.push({ url: req.url, headers: { ...req.headers } });
        res.statusCode = 200;
        res.setHeader('content-type', 'application/json');
        // Emit >300 KiB body to verify bounded reader caps memory cleanly
        res.end(JSON.stringify({ data: 'x'.repeat(320 * 1024) }));
    });
    const mock = createStSecretsAndSettingsMock();
    const plane = new StChatGroupBgConnPlane(
        { stateRoot: '/tmp/unused', userDataRoot: '/tmp/unused', uploadRoot: '/tmp/unused' },
        mock.http,
        { allowLoopbackForTest: true },
    );

    const claudeRes = await plane.configureConnection({
        source: 'claude',
        customUrl: stub.baseUrl,
        apiKey: 'sk-ant-test-998877',
        model: 'claude-3-7-sonnet-20250219',
        profileName: 'Claude 主力',
        confirm: true,
    });
    assert.equal(claudeRes.ok, true);
    assert.equal(seen[0].headers['x-api-key'], 'sk-ant-test-998877');
    assert.equal(seen[0].headers['anthropic-version'], '2023-06-01');
    assert.equal(JSON.stringify(claudeRes).includes('sk-ant-test-998877'), false);

    const geminiRes = await plane.configureConnection({
        source: 'makersuite',
        customUrl: stub.baseUrl.replace(/\/v1$/, ''),
        apiKey: 'AIzaSyTestSecret9988776655',
        model: 'gemini-2.5-pro',
        profileName: 'Gemini 主力',
        confirm: true,
    });
    assert.equal(geminiRes.ok, true);
    assert.equal(seen[1].url, '/v1beta/models', 'Gemini probe must NOT pass API key in query string');
    assert.equal(seen[1].headers['x-goog-api-key'], 'AIzaSyTestSecret9988776655');
    assert.equal(JSON.stringify(geminiRes).includes('AIzaSyTestSecret9988776655'), false);
});

test('Static security guard: nora-mcp/src never calls forbidden /api/secrets/view or /api/secrets/find endpoints', async () => {
    const srcDir = path.join(mcpRoot, 'src');
    const files = [];
    async function walk(dir) {
        for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) await walk(full);
            else if (entry.name.endsWith('.ts')) files.push(full);
        }
    }
    await walk(srcDir);
    for (const file of files) {
        const content = await fs.readFile(file, 'utf8');
        assert.equal(content.includes('/api/secrets/view'), false, `${file} must never call /api/secrets/view`);
        assert.equal(content.includes('/api/secrets/find'), false, `${file} must never call /api/secrets/find`);
    }
});

test('Stdio MCP end-to-end: st.connection.configure / secrets_list / profile_manage enforce confirm, SSRF, zero-plaintext audit telemetry', async (t) => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-conn-e2e-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const dataRoot = path.join(root, 'vanilla-st');
    const userDataRoot = path.join(dataRoot, 'default-user');
    const stRoot = path.join(root, 'st-app');
    const logsDir = path.join(root, 'logs');
    const configPath = path.join(root, 'vanilla-st-runtime', 'config.yaml');

    for (const dir of [userDataRoot, stRoot, logsDir, path.dirname(configPath)]) {
        await fs.mkdir(dir, { recursive: true });
    }
    await fs.writeFile(path.join(stRoot, 'package.json'), JSON.stringify({ name: 'sillytavern', version: '1.20.1' }));

    const mock = createStSecretsAndSettingsMock();
    const readBody = (req) => new Promise((resolve) => {
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    });

    const srv = http.createServer(async (req, res) => {
        if (req.url === '/version') {
            res.setHeader('content-type', 'application/json');
            res.end(JSON.stringify({ pkgVersion: '1.20.1', gitBranch: 'release' }));
            return;
        }
        if (req.url === '/csrf-token') {
            res.setHeader('content-type', 'application/json');
            res.end(JSON.stringify({ token: 'csrf-conn-e2e' }));
            return;
        }
        const raw = await readBody(req);
        const body = raw ? JSON.parse(raw) : {};
        try {
            const out = await mock.http.post(req.url, body);
            if (req.url === '/api/secrets/delete' || req.url === '/api/secrets/rotate') {
                res.statusCode = 204;
                res.end();
                return;
            }
            res.setHeader('content-type', 'application/json');
            res.end(JSON.stringify(out));
        } catch (err) {
            res.statusCode = 500;
            res.setHeader('content-type', 'application/json');
            res.end(JSON.stringify({ error: String(err) }));
        }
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
    const client = new Client({ name: 'st-conn-e2e', version: '0.1.0' });
    await client.connect(transport);
    t.after(() => client.close().catch(() => {}));

    const callJson = async (name, args) => {
        const res = await client.callTool({ name, arguments: args });
        return { isError: res.isError === true, data: JSON.parse(res.content[0].text) };
    };

    const secretValue = 'sk-test-secret-998877';

    // 1. SSRF metadata URL blocked (confirm optional in 3.0 operator mode; secret never echoed)
    const ssrf = await callJson('st.connection.configure', {
        source: 'custom',
        customUrl: 'http://169.254.169.254/latest/meta-data',
        apiKey: secretValue,
        model: 'deepseek-chat',
    });
    assert.equal(ssrf.isError, true);
    assert.equal(ssrf.data.code, 'NORA_CONNECTION_URL_SSRF_BLOCKED');
    assert.equal(JSON.stringify(ssrf).includes(secretValue), false);

    // 2. forceSave write (works without confirm) + readback via st.connection.get (includes secretHandles) + profile_manage delete
    const configured = await callJson('st.connection.configure', {
        source: 'custom',
        customUrl: 'https://relay.example.com/v1',
        apiKey: secretValue,
        model: 'deepseek-chat',
        profileName: '主力中转',
        forceSave: true,
    });
    assert.equal(configured.isError, false);
    assert.equal(configured.data.saved, true);
    assert.equal(configured.data.reloadRequired, true);
    assert.equal(configured.data.probeStatus, 'skipped');
    assert.equal(JSON.stringify(configured).includes(secretValue), false);

    const listed = await callJson('st.connection.get', {});
    assert.equal(listed.isError, false);
    assert.equal(JSON.stringify(listed).includes(secretValue), false);
    assert.ok(listed.data.connectionProfiles.some((p) => p.name === '主力中转' && p.isActive === true));
    assert.ok(Array.isArray(listed.data.secretHandles), 'st.connection.get must include secretHandles summary');

    const deleted = await callJson('st.connection.profile_manage', {
        action: 'delete',
        profileName: '主力中转',
        confirm: true,
    });
    assert.equal(deleted.isError, false);
    assert.equal(deleted.data.wasActive, true);
    assert.equal(deleted.data.deleted, true);
    assert.equal(JSON.stringify(deleted).includes(secretValue), false);

    // 4. Verify audit log has PRD Section 5 structured fields and ZERO plaintext secrets
    const auditLines = (await fs.readFile(path.join(logsDir, 'nora-mcp-ops.jsonl'), 'utf8'))
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line));
    const rawAudit = JSON.stringify(auditLines);
    assert.equal(rawAudit.includes(secretValue), false, 'Audit log must NEVER contain plaintext API key');

    const configEntry = auditLines.find((e) => e.tool === 'st.connection.configure' && e.ok === true);
    assert.ok(configEntry, 'Audit log must record st.connection.configure');
    assert.equal(configEntry.source, 'custom');
    assert.equal(configEntry.endpointHost, 'relay.example.com');
    assert.equal(configEntry.model, 'deepseek-chat');
    assert.equal(configEntry.profileAction, 'create');
    assert.equal(configEntry.saved, true);
    assert.equal(configEntry.probeStatus, 'skipped');
    assert.equal(typeof configEntry.probeMs, 'number');

    const manageEntry = auditLines.find((e) => e.tool === 'st.connection.profile_manage' && e.ok === true);
    assert.ok(manageEntry, 'Audit log must record st.connection.profile_manage');
    assert.equal(manageEntry.action, 'delete');
    assert.equal(manageEntry.wasActive, true);
    assert.equal(manageEntry.saved, true);
});

test('Audit & LLM02 regression: probe failures record ok=false + errorCode and redact non-sk-* keys even if passed in model/source', async (t) => {
    const { createToolRegistrar } = await import('../dist/tool-policy.js');
    const { z } = await import('zod');

    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-conn-audit-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const dataRoot = path.join(root, 'vanilla-st');
    const userDataRoot = path.join(dataRoot, 'default-user');
    const stRoot = path.join(root, 'st-app');
    const logsDir = path.join(root, 'logs');
    const configPath = path.join(root, 'vanilla-st-runtime', 'config.yaml');
    for (const dir of [userDataRoot, stRoot, logsDir, path.dirname(configPath)]) {
        await fs.mkdir(dir, { recursive: true });
    }
    await fs.writeFile(path.join(stRoot, 'package.json'), JSON.stringify({ name: 'sillytavern', version: '1.20.1' }));
    await fs.writeFile(configPath, `port: 8000\ndataRoot: ${JSON.stringify(dataRoot)}\nlisten: false\n`);

    let stubMode = '401';
    const stub = await startLocalProbeStub(t, (_req, res) => {
        if (stubMode === '401') {
            res.statusCode = 401;
            res.end(JSON.stringify({ error: 'unauthorized' }));
            return;
        }
        // Hang beyond probeTimeoutMs for timeout test
        const timer = setTimeout(() => {
            if (!res.writableEnded) res.end('late');
        }, 5000);
        res.on('close', () => clearTimeout(timer));
    });

    const mock = createStSecretsAndSettingsMock();
    const httpWithVerify = {
        ...mock.http,
        async get(route) {
            if (route === '/version') return { pkgVersion: '1.20.1', gitBranch: 'release' };
            return mock.http.get(route);
        },
        async csrf() {
            return 'csrf-audit-test';
        },
    };
    const plane = new StChatGroupBgConnPlane(
        { stateRoot: root, userDataRoot, uploadRoot: root },
        httpWithVerify,
        { allowLoopbackForTest: true, probeTimeoutMs: 250 },
    );

    const handlers = new Map();
    const fakeServer = {
        registerTool(name, _meta, fn) {
            handlers.set(name, fn);
        },
    };
    const config = {
        mode: 'operator',
        runtimeMode: 'vanilla-st',
        stateRoot: root,
        stRoot,
        nativeDataRoot: dataRoot,
        userDataRoot,
        uploadRoot: root,
        configPath,
        baseUrl: 'http://127.0.0.1:8000',
        logDirs: [logsDir],
    };
    const register = createToolRegistrar(fakeServer, config, httpWithVerify);
    register(
        'st.connection.configure',
        'test configure',
        {
            source: z.string(),
            apiKey: z.string(),
            model: z.string(),
            customUrl: z.string().optional(),
            profileName: z.string().optional(),
            forceSave: z.boolean().optional(),
            confirm: z.boolean().optional(),
        },
        async (args) => ({ content: [{ type: 'text', text: JSON.stringify(await plane.configureConnection(args)) }] }),
    );

    const invoke = handlers.get('st.connection.configure');
    const customSecret = 'custom-relay-token-998877';

    // 1. 401 probe failure with non-sk-* secret accidentally echoed in model
    stubMode = '401';
    const res401 = await invoke({
        source: 'custom',
        customUrl: stub.baseUrl,
        apiKey: customSecret,
        model: `bad-model-${customSecret}`,
        confirm: true,
    });
    assert.equal(JSON.stringify(res401).includes(customSecret), false, '401 response must redact non-sk-* secret');

    // 2. Timeout probe failure with non-sk-* secret
    stubMode = 'timeout';
    const resTimeout = await invoke({
        source: 'custom',
        customUrl: stub.baseUrl,
        apiKey: customSecret,
        model: 'deepseek-chat',
        confirm: true,
    });
    assert.equal(JSON.stringify(resTimeout).includes(customSecret), false, 'timeout response must redact non-sk-* secret');

    // 3. Unsupported source accidentally containing non-sk-* secret (throws -> catch path audit)
    const resBadSource = await invoke({
        source: `provider-${customSecret}`,
        apiKey: customSecret,
        model: `model-${customSecret}`,
        confirm: true,
    });
    assert.equal(resBadSource.isError, true);
    assert.equal(JSON.stringify(resBadSource).includes(customSecret), false, 'error response must redact non-sk-* secret');

    // Inspect real nora-mcp-ops.jsonl audit log
    const rawAuditText = await fs.readFile(path.join(logsDir, 'nora-mcp-ops.jsonl'), 'utf8');
    assert.equal(rawAuditText.includes(customSecret), false, 'Audit log MUST NOT leak non-sk-* secret in any field');
    const entries = rawAuditText.trim().split('\n').map((line) => JSON.parse(line));
    assert.equal(entries.length, 3);

    const e401 = entries[0];
    assert.equal(e401.ok, false, 'Probe 401 must be audited as ok: false');
    assert.equal(e401.errorCode, 'NORA_CONNECTION_PROBE_AUTH_FAILED');
    assert.equal(e401.saved, false);
    assert.equal(e401.probeStatus, 'auth_error');

    const eTimeout = entries[1];
    assert.equal(eTimeout.ok, false, 'Probe timeout must be audited as ok: false');
    assert.equal(eTimeout.errorCode, 'NORA_CONNECTION_PROBE_TIMEOUT');
    assert.equal(eTimeout.saved, false);
    assert.equal(eTimeout.probeStatus, 'timeout');

    const eBadSource = entries[2];
    assert.equal(eBadSource.ok, false);
    assert.equal(eBadSource.errorCode, 'NORA_CONNECTION_SOURCE_UNSUPPORTED');
    assert.equal(eBadSource.source.includes(customSecret), false);
    assert.equal(eBadSource.model.includes(customSecret), false);
});

test('Reverse proxy cleanup & readback: configureConnection and profile switch clear stale reverse_proxy when official source has no customUrl', async (t) => {
    const stub = await startLocalProbeStub(t, (_req, res) => {
        res.statusCode = 200;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ data: [] }));
    });
    const mock = createStSecretsAndSettingsMock();
    // Seed a stale reverse_proxy on existing settings
    mock.getSettings().oai_settings.reverse_proxy = 'https://stale-proxy.example.com/v1';

    const plane = new StChatGroupBgConnPlane(
        { stateRoot: '/tmp/unused', userDataRoot: '/tmp/unused', uploadRoot: '/tmp/unused' },
        mock.http,
        {
            allowLoopbackForTest: true,
            dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }],
            probeFetch: async () => new Response(JSON.stringify({ data: [] }), { status: 200 }),
        },
    );

    // 1. Configure official openai WITHOUT customUrl -> must clear stale reverse_proxy to ''
    const cfgRes = await plane.configureConnection({
        source: 'openai',
        apiKey: 'sk-openai-official-clean',
        model: 'gpt-4o-mini',
        profileName: 'OpenAI 官方',
        confirm: true,
    });
    assert.equal(cfgRes.ok, true);
    assert.equal(cfgRes.saved, true);
    assert.equal(mock.getSettings().oai_settings.chat_completion_source, 'openai');
    assert.equal(mock.getSettings().oai_settings.openai_model, 'gpt-4o-mini');
    assert.equal(mock.getSettings().oai_settings.reverse_proxy, '', 'Stale reverse_proxy must be cleared on official configure without customUrl');

    // 2. Re-seed stale reverse_proxy, then switch to existing official DeepSeek profile (no api-url) -> must clear reverse_proxy to ''
    mock.getSettings().oai_settings.reverse_proxy = 'https://stale-proxy.example.com/v1';
    const swRes = await plane.manageConnectionProfile({
        action: 'switch',
        profileName: '常用 DeepSeek',
        confirm: true,
    });
    assert.equal(swRes.ok, true);
    assert.equal(mock.getSettings().oai_settings.chat_completion_source, 'deepseek');
    assert.equal(mock.getSettings().oai_settings.reverse_proxy, '', 'Stale reverse_proxy must be cleared when switching to official profile without api-url');

    // 3. Configure official openai WITH customUrl -> reverse_proxy is persisted and verified on readback
    const proxyRes = await plane.configureConnection({
        source: 'openai',
        customUrl: stub.baseUrl,
        apiKey: 'sk-openai-via-proxy',
        model: 'gpt-4o',
        profileName: 'OpenAI 反代',
        confirm: true,
    });
    assert.equal(proxyRes.ok, true);
    assert.equal(mock.getSettings().oai_settings.reverse_proxy, stub.baseUrl);
});

test('Unsupported customUrl on non-reverse-proxy official source (openrouter / groq) is rejected upfront with zero probes and zero writes', async () => {
    const mock = createStSecretsAndSettingsMock();
    const before = mock.snapshot();
    let probeCount = 0;

    const plane = new StChatGroupBgConnPlane(
        { stateRoot: '/tmp/unused', userDataRoot: '/tmp/unused', uploadRoot: '/tmp/unused' },
        mock.http,
        {
            probeFetch: async () => {
                probeCount += 1;
                return new Response(JSON.stringify({ data: [] }), { status: 200 });
            },
        },
    );

    for (const src of ['openrouter', 'groq']) {
        await assert.rejects(
            () => plane.configureConnection({
                source: src,
                customUrl: 'https://relay.example.com/v1',
                apiKey: 'sk-test-no-proxy-9988',
                model: 'some-model',
                confirm: true,
            }),
            (err) => err?.code === 'NORA_CONNECTION_URL_UNSUPPORTED_FOR_SOURCE' && /custom/i.test(err.message),
            `Expected NORA_CONNECTION_URL_UNSUPPORTED_FOR_SOURCE for ${src} with customUrl`,
        );
    }

    assert.equal(probeCount, 0, 'Must perform zero probes when customUrl is unsupported for source');
    assert.equal(mock.snapshot(), before, 'Settings and secrets must remain byte-for-byte unchanged');
});

test('Profile switch rolls back prior active secret handle when saveStSettings fails mid-switch', async () => {
    const mock = createStSecretsAndSettingsMock();
    // Add a second deepseek secret and a profile pointing to it
    const writeRes = await mock.http.post('/api/secrets/write', {
        key: 'api_key_deepseek',
        value: 'sk-ds-alt-key',
        label: 'DeepSeek 备用',
    });
    // Rotate back so sec-ds-1 is active initially
    await mock.http.post('/api/secrets/rotate', { key: 'api_key_deepseek', id: 'sec-ds-1' });
    mock.getSettings().extension_settings.connectionManager.profiles.push({
        id: 'prof-ds-alt',
        name: 'DeepSeek 备用档',
        mode: 'cc',
        api: 'deepseek',
        model: 'deepseek-reasoner',
        'secret-id': writeRes.id,
    });
    assert.equal(mock.getSecrets().api_key_deepseek.find((s) => s.id === 'sec-ds-1').active, true);

    const plane = new StChatGroupBgConnPlane(
        { stateRoot: '/tmp/unused', userDataRoot: '/tmp/unused', uploadRoot: '/tmp/unused' },
        mock.http,
    );

    mock.setFailNextSettingsSave(true);
    await assert.rejects(
        () => plane.manageConnectionProfile({
            action: 'switch',
            profileName: 'DeepSeek 备用档',
            confirm: true,
        }),
    );

    assert.equal(
        mock.getSecrets().api_key_deepseek.find((s) => s.id === 'sec-ds-1').active,
        true,
        'Prior active secret handle must be restored when saveStSettings fails during profile switch',
    );
    assert.equal(
        mock.getSecrets().api_key_deepseek.find((s) => s.id === writeRes.id).active,
        false,
    );
});

test('US-001 platformDefault observability and userOverridden handoff across st.connection.{get,secrets_list,configure,update,profile_manage}', async (t) => {
    const stateRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'nora-mcp-platform-default-'));
    t.after(() => fs.rm(stateRoot, { recursive: true, force: true }));

    const seededSecretId = 'sec-clawling-default-1';
    const seededProfileId = 'prof-clawling-default-1';
    const seededApiUrl = 'https://api.clawling.io/v1';
    const seededModel = 'deepseek-v4.1-flash';
    const seededStatePath = path.join(stateRoot, 'vanilla-st-default-api.json');

    const writeSeededMarker = async () => {
        await fs.writeFile(
            seededStatePath,
            JSON.stringify({
                schema: 'nora-vanilla-st-default-api/1',
                seededBy: 'clawling-platform-default',
                provider: 'clawling',
                apiUrl: seededApiUrl,
                model: seededModel,
                seededSecretId,
                seededProfileId,
                profileName: 'ClawNest 平台默认',
                keySha256: 'a'.repeat(64),
                userOverridden: false,
                overriddenReason: null,
                billingScope: 'clawnest_csp',
            }, null, 2),
            { encoding: 'utf8', mode: 0o600 },
        );
    };

    const createSeededMock = () => {
        const mock = createStSecretsAndSettingsMock();
        const s = mock.getSettings();
        s.main_api = 'openai';
        s.oai_settings.chat_completion_source = 'custom';
        s.oai_settings.custom_url = seededApiUrl;
        s.oai_settings.custom_model = seededModel;
        s.extension_settings.connectionManager = {
            selectedProfile: seededProfileId,
            profiles: [
                {
                    id: seededProfileId,
                    name: 'ClawNest 平台默认',
                    mode: 'cc',
                    api: 'custom',
                    model: seededModel,
                    'api-url': seededApiUrl,
                    'secret-id': seededSecretId,
                    preset: 'Default',
                },
                {
                    id: 'prof-user-ds',
                    name: '自备 DeepSeek',
                    mode: 'cc',
                    api: 'deepseek',
                    model: 'deepseek-chat',
                    'secret-id': 'sec-ds-1',
                },
            ],
        };
        const sec = mock.getSecrets();
        sec.api_key_custom = [
            { id: seededSecretId, value: 'sk-clawling-never-leak-778899', label: 'ClawNest 平台默认', active: true },
        ];
        return mock;
    };

    // 1. Seeded active state -> st.connection.get & st.connection.secrets_list expose platformDefault.active === true + billingScope + billingNotice, zero plaintext
    await writeSeededMarker();
    const mock1 = createSeededMock();
    const plane1 = new StChatGroupBgConnPlane(
        { stateRoot, userDataRoot: path.join(stateRoot, 'vanilla-st', 'default-user'), uploadRoot: path.join(stateRoot, 'imports') },
        mock1.http,
        {
            allowLoopbackForTest: true,
            dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }],
            probeFetch: async () => new Response(JSON.stringify({ data: [] }), { status: 200 }),
        },
    );

    const connBefore = await plane1.getConnection();
    assert.equal(connBefore.platformDefault?.active, true);
    assert.equal(connBefore.platformDefault?.provider, 'clawling');
    assert.equal(connBefore.platformDefault?.model, seededModel);
    assert.equal(connBefore.platformDefault?.billingScope, 'clawnest_csp');
    assert.match(String(connBefore.platformDefault?.billingNotice || ''), /CSP|点数/);
    assert.equal(JSON.stringify(connBefore).includes('sk-clawling-never-leak-778899'), false);
    assert.equal(JSON.stringify(connBefore).includes('a'.repeat(64)), false);

    const secListBefore = await plane1.listConnectionSecrets();
    assert.equal(secListBefore.platformDefault?.active, true);
    assert.equal(secListBefore.platformDefault?.provider, 'clawling');
    assert.equal(secListBefore.platformDefault?.model, seededModel);
    assert.equal(secListBefore.platformDefault?.billingScope, 'clawnest_csp');
    assert.equal(JSON.stringify(secListBefore).includes('sk-clawling-never-leak-778899'), false);

    // 2. st.connection.configure switches to user's own API -> writes userOverridden: true and platformDefault.active becomes false
    const cfgRes = await plane1.configureConnection({
        source: 'deepseek',
        apiKey: 'sk-user-own-deepseek-key-5566',
        model: 'deepseek-chat',
        profileName: '我的 DeepSeek',
        confirm: true,
    });
    assert.equal(cfgRes.ok, true);
    const stateAfterConfigure = JSON.parse(await fs.readFile(seededStatePath, 'utf8'));
    assert.equal(stateAfterConfigure.userOverridden, true);
    assert.equal(JSON.stringify(stateAfterConfigure).includes('sk-user-own-deepseek-key-5566'), false);
    assert.equal((await plane1.getConnection()).platformDefault?.active, false);
    assert.equal((await plane1.listConnectionSecrets()).platformDefault?.active, false);

    // 3. st.connection.update marks userOverridden: true
    await writeSeededMarker();
    const mock2 = createSeededMock();
    const plane2 = new StChatGroupBgConnPlane(
        { stateRoot, userDataRoot: path.join(stateRoot, 'vanilla-st', 'default-user'), uploadRoot: path.join(stateRoot, 'imports') },
        mock2.http,
    );
    const updRes = await plane2.updateConnection({
        chatCompletionSource: 'deepseek',
        model: 'deepseek-reasoner',
        confirm: true,
    });
    assert.equal(updRes.ok, true);
    assert.equal(updRes.connection?.platformDefault?.active, false);
    assert.equal(JSON.parse(await fs.readFile(seededStatePath, 'utf8')).userOverridden, true);

    // 4. st.connection.profile_manage (switch & delete) marks userOverridden: true
    await writeSeededMarker();
    const mock3 = createSeededMock();
    const plane3 = new StChatGroupBgConnPlane(
        { stateRoot, userDataRoot: path.join(stateRoot, 'vanilla-st', 'default-user'), uploadRoot: path.join(stateRoot, 'imports') },
        mock3.http,
    );
    const swRes = await plane3.manageConnectionProfile({
        action: 'switch',
        profileName: '自备 DeepSeek',
        confirm: true,
    });
    assert.equal(swRes.ok, true);
    assert.equal(JSON.parse(await fs.readFile(seededStatePath, 'utf8')).userOverridden, true);
    assert.equal((await plane3.getConnection()).platformDefault?.active, false);

    // 4b. st.connection.profile_manage (delete) marks userOverridden: true
    await writeSeededMarker();
    const mock4 = createSeededMock();
    const plane4 = new StChatGroupBgConnPlane(
        { stateRoot, userDataRoot: path.join(stateRoot, 'vanilla-st', 'default-user'), uploadRoot: path.join(stateRoot, 'imports') },
        mock4.http,
    );
    const delRes = await plane4.manageConnectionProfile({
        action: 'delete',
        profileName: 'ClawNest 平台默认',
        confirm: true,
    });
    assert.equal(delRes.ok, true);
    assert.equal(JSON.parse(await fs.readFile(seededStatePath, 'utf8')).userOverridden, true);
    assert.equal((await plane4.getConnection()).platformDefault?.active, false);

    // 5. No marker file (local non-ClawNest install) -> platformDefault.active === false
    await fs.rm(seededStatePath, { force: true });
    const connNoMarker = await plane3.getConnection();
    assert.equal(connNoMarker.platformDefault?.active, false);
    assert.equal(connNoMarker.platformDefault?.seeded, false);
});

test('US-002 power_user.auto_connect default fill across configureConnection and activating manageConnectionProfile while preserving explicit false', async () => {
    const createPlane = (initialPowerUser) => {
        const mock = createStSecretsAndSettingsMock();
        const s = mock.getSettings();
        if (initialPowerUser === undefined) {
            delete s.power_user;
        } else {
            s.power_user = { ...initialPowerUser };
        }
        const plane = new StChatGroupBgConnPlane(
            { stateRoot: '/tmp/unused', userDataRoot: '/tmp/unused', uploadRoot: '/tmp/unused' },
            mock.http,
            {
                allowLoopbackForTest: true,
                dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }],
                probeFetch: async () => new Response(JSON.stringify({ data: [] }), { status: 200 }),
            },
        );
        return { mock, plane };
    };

    // 1. configureConnection fills power_user.auto_connect = true when undefined
    {
        const { mock, plane } = createPlane({ theme: 'KeepMe' });
        const res = await plane.configureConnection({
            source: 'deepseek',
            apiKey: 'sk-autoconnect-test-key-1',
            model: 'deepseek-chat',
            profileName: 'DeepSeek AutoConnect',
            confirm: true,
        });
        assert.equal(res.ok, true);
        assert.equal(mock.getSettings().power_user.auto_connect, true);
        assert.equal(mock.getSettings().power_user.theme, 'KeepMe');
    }

    // 2. configureConnection preserves explicit power_user.auto_connect = false
    {
        const { mock, plane } = createPlane({ theme: 'KeepMe', auto_connect: false });
        const res = await plane.configureConnection({
            source: 'deepseek',
            apiKey: 'sk-autoconnect-test-key-2',
            model: 'deepseek-chat',
            profileName: 'DeepSeek KeepFalse',
            confirm: true,
        });
        assert.equal(res.ok, true);
        assert.equal(mock.getSettings().power_user.auto_connect, false);
    }

    // 3. manageConnectionProfile(switch) fills true when undefined, and preserves explicit false
    {
        const { mock, plane } = createPlane({ theme: 'SwitchTheme' });
        const swRes = await plane.manageConnectionProfile({
            action: 'switch',
            profileName: '常用 DeepSeek',
            confirm: true,
        });
        assert.equal(swRes.ok, true);
        assert.equal(mock.getSettings().power_user.auto_connect, true);
        assert.equal(mock.getSettings().power_user.theme, 'SwitchTheme');
    }
    {
        const { mock, plane } = createPlane({ theme: 'SwitchTheme', auto_connect: false });
        const swRes = await plane.manageConnectionProfile({
            action: 'switch',
            profileName: '常用 DeepSeek',
            confirm: true,
        });
        assert.equal(swRes.ok, true);
        assert.equal(mock.getSettings().power_user.auto_connect, false);
    }

    // 4. manageConnectionProfile(upsert): activate:true fills true when undefined & preserves explicit false;
    //    non-activating upsert leaves undefined untouched
    {
        const { mock, plane } = createPlane({ theme: 'UpsertTheme' });
        const inactiveRes = await plane.manageConnectionProfile({
            action: 'upsert',
            profileName: 'DeepSeek 备用未激活',
            source: 'deepseek',
            model: 'deepseek-reasoner',
            secretId: 'sec-ds-1',
            activate: false,
            confirm: true,
        });
        assert.equal(inactiveRes.ok, true);
        assert.equal(inactiveRes.activated, false);
        assert.equal(mock.getSettings().power_user.auto_connect, undefined);

        const activeRes = await plane.manageConnectionProfile({
            action: 'upsert',
            profileName: 'DeepSeek 备用已激活',
            source: 'deepseek',
            model: 'deepseek-reasoner',
            secretId: 'sec-ds-1',
            activate: true,
            confirm: true,
        });
        assert.equal(activeRes.ok, true);
        assert.equal(activeRes.activated, true);
        assert.equal(mock.getSettings().power_user.auto_connect, true);
        assert.equal(mock.getSettings().power_user.theme, 'UpsertTheme');
    }
    {
        const { mock, plane } = createPlane({ theme: 'UpsertTheme', auto_connect: false });
        const activeFalseRes = await plane.manageConnectionProfile({
            action: 'upsert',
            profileName: 'DeepSeek 激活保False',
            source: 'deepseek',
            model: 'deepseek-reasoner',
            secretId: 'sec-ds-1',
            activate: true,
            confirm: true,
        });
        assert.equal(activeFalseRes.ok, true);
        assert.equal(mock.getSettings().power_user.auto_connect, false);
    }
});

test('Beta.20 audit: alignPetalsPresetForConnection auto-aligns AP · Petals Preset across model families on configureConnection / activating profile_manage while sparing non-Petals & saved presets', async () => {
    const { alignPetalsPresetForConnection } = await import('../dist/st/connection-config.js');
    assert.equal(typeof alignPetalsPresetForConnection, 'function');

    const makePetalsSettings = (overrides = {}) => ({
        main_api: 'openai',
        power_user: { theme: 'Nora Mobile Comfort', auto_connect: true },
        oai_settings: {
            preset_settings_openai: 'AP · Petals Preset',
            chat_completion_source: 'custom',
            custom_url: 'https://relay.example.com/v1',
            custom_model: 'deepseek-v3',
            ...(overrides.oai_settings || {}),
        },
        extension_settings: {
            advancedPreset: {
                enabled: true,
                presets: {
                    petals: {
                        active: {
                            ref: { kind: 'recommended', id: 'deepseek-tool' },
                            diff: {
                                modules: { 'mode-continuation': true, 'mode-expansion': false, 'status-bar': false },
                                params: { length: 800 },
                                tokenSaving: { enabled: true },
                                cache: { enabled: true },
                                storylines: { freezeVariables: 'if' },
                                connection: {
                                    assumeToolSupport: true,
                                    workflow: 'iterative',
                                    sendThoughtSignature: 'vertex',
                                },
                            },
                            ...(overrides.petalsActive || {}),
                        },
                    },
                },
            },
            connectionManager: {
                selectedProfile: 'prof-init',
                profiles: [
                    {
                        id: 'prof-init',
                        name: 'DeepSeek 中转',
                        mode: 'cc',
                        api: 'custom',
                        model: 'deepseek-v3',
                        'api-url': 'https://relay.example.com/v1',
                        preset: '',
                        'secret-id': 'sec-custom-1',
                    },
                    {
                        id: 'prof-claude46',
                        name: 'Claude 4.6 直连',
                        mode: 'cc',
                        api: 'claude',
                        model: 'claude-sonnet-4-6-20260301',
                        preset: '',
                        'secret-id': 'sec-claude-1',
                    },
                    {
                        id: 'prof-gemini-relay',
                        name: 'Gemini 中转',
                        mode: 'cc',
                        api: 'custom',
                        model: 'gemini-2.5-pro',
                        'api-url': 'https://relay.example.com/v1',
                        preset: '',
                        'secret-id': 'sec-custom-1',
                    },
                ],
            },
        },
    });

    // 1. Direct pure-function matrix across all model families & edge versions
    const matrix = [
        { source: 'deepseek', model: 'deepseek-chat', expectedId: 'deepseek-prefill', expectAssumeTool: false },
        { source: 'makersuite', model: 'gemini-2.5-pro', expectedId: 'gemini-aistudio', expectAssumeTool: false },
        { source: 'vertexai', model: 'gemini-2.5-pro', expectedId: 'gemini', expectAssumeTool: false },
        { source: 'claude', model: 'claude-3-7-sonnet-20250219', expectedId: 'deepseek-claude-legacy', expectAssumeTool: false },
        { source: 'claude', model: 'claude-sonnet-4-5-20250929', expectedId: 'deepseek-claude-legacy', expectAssumeTool: false },
        { source: 'claude', model: 'claude-4.5-sonnet', expectedId: 'deepseek-claude-legacy', expectAssumeTool: false },
        { source: 'claude', model: 'claude-4-20250514', expectedId: 'deepseek-claude-legacy', expectAssumeTool: false },
        { source: 'claude', model: 'claude-sonnet-4-6', expectedId: 'claude-4-6-5', expectAssumeTool: false },
        { source: 'claude', model: 'claude-4-6', expectedId: 'claude-4-6-5', expectAssumeTool: false },
        { source: 'claude', model: 'claude-opus-4-6-20260301', expectedId: 'claude-4-6-5', expectAssumeTool: false },
        { source: 'claude', model: 'claude-opus-4-7', expectedId: 'claude-4-6-5', expectAssumeTool: false },
        { source: 'claude', model: 'claude-opus-4-8', expectedId: 'claude-4-6-5', expectAssumeTool: false },
        { source: 'claude', model: 'claude-sonnet-5-0', expectedId: 'claude-4-6-5', expectAssumeTool: false },
        { source: 'claude', model: 'claude-fable-5-1', expectedId: 'claude-5-5-plus', expectAssumeTool: false },
        { source: 'claude', model: 'claude-fable-5-2', expectedId: 'claude-5-5-plus', expectAssumeTool: false },
        { source: 'custom', model: 'anthropic/claude-fable-5-1', expectedId: 'claude-5-5-plus', expectAssumeTool: true },
        { source: 'claude', model: 'claude-opus-5-5', expectedId: 'claude-5-5-plus', expectAssumeTool: false },
        { source: 'claude', model: 'claude-5.6-sonnet', expectedId: 'claude-5-5-plus', expectAssumeTool: false },
        { source: 'claude', model: 'claude-6-0', expectedId: 'claude-5-5-plus', expectAssumeTool: false },
        { source: 'custom', model: 'google/gemini-2.5-pro', expectedId: 'gemini-other', expectAssumeTool: true },
        { source: 'custom', model: 'anthropic/claude-opus-4-5', expectedId: 'deepseek-claude-legacy', expectAssumeTool: false },
        { source: 'custom', model: 'anthropic/claude-sonnet-4-6', expectedId: 'claude-4-6-5', expectAssumeTool: false },
        { source: 'custom', model: 'anthropic/claude-opus-5.5', expectedId: 'claude-5-5-plus', expectAssumeTool: true },
        { source: 'custom', model: 'deepseek-ai/DeepSeek-V3', expectedId: 'deepseek-tool', expectAssumeTool: true },
        { source: 'custom', model: 'gpt-4.1', expectedId: 'other-tool', expectAssumeTool: true },
        { source: 'openai', model: 'gpt-4o', expectedId: 'other-tool', expectAssumeTool: false },
        { source: 'openrouter', model: 'google/gemini-2.5-flash', expectedId: 'gemini-other', expectAssumeTool: false },
    ];

    for (const row of matrix) {
        const s = makePetalsSettings({
            petalsActive: {
                ref: { kind: 'recommended', id: 'gemini' },
                diff: {
                    modules: { 'mode-continuation': true, 'mode-expansion': false, 'status-bar': false },
                    params: { length: 800 },
                    tokenSaving: { enabled: true },
                    cache: { enabled: true },
                    storylines: { freezeVariables: 'if' },
                    connection: { workflow: 'iterative', sendThoughtSignature: 'vertex' },
                },
            },
        });
        alignPetalsPresetForConnection(s, { source: row.source, model: row.model });
        const active = s.extension_settings.advancedPreset.presets.petals.active;
        assert.deepEqual(active.ref, { kind: 'recommended', id: row.expectedId }, `Mismatch for ${row.source}/${row.model}`);
        // User diff.modules / params / tokenSaving / cache / storylines / workflow preserved
        assert.deepEqual(active.diff.modules, { 'mode-continuation': true, 'mode-expansion': false, 'status-bar': false });
        assert.deepEqual(active.diff.params, { length: 800 });
        assert.deepEqual(active.diff.tokenSaving, { enabled: true });
        assert.deepEqual(active.diff.cache, { enabled: true });
        assert.deepEqual(active.diff.storylines, { freezeVariables: 'if' });
        assert.equal(active.diff.connection.workflow, 'iterative');
        if (row.expectAssumeTool) {
            assert.equal(active.diff.connection.assumeToolSupport, true, `Expected assumeToolSupport:true for ${row.source}/${row.model}`);
        }
        if (row.expectedId !== 'gemini') {
            assert.equal('sendThoughtSignature' in active.diff.connection, false, `Stale sendThoughtSignature must be cleared when switching away from gemini to ${row.expectedId}`);
        } else {
            assert.equal(active.diff.connection.sendThoughtSignature, 'vertex');
        }
    }

    // 2. Non-Petals presets (Default / custom) and saved Petals ref MUST NOT be touched
    for (const presetName of ['Default', 'MyCustomPreset']) {
        const s = makePetalsSettings({ oai_settings: { preset_settings_openai: presetName } });
        const before = JSON.stringify(s.extension_settings.advancedPreset);
        alignPetalsPresetForConnection(s, { source: 'claude', model: 'claude-sonnet-4-6' });
        assert.equal(JSON.stringify(s.extension_settings.advancedPreset), before);
    }
    {
        const s = makePetalsSettings({
            petalsActive: {
                ref: { kind: 'saved', id: 'user-saved-slot-1' },
                diff: { modules: { 'status-bar': false } },
            },
        });
        const before = JSON.stringify(s.extension_settings.advancedPreset);
        alignPetalsPresetForConnection(s, { source: 'claude', model: 'claude-sonnet-4-6' });
        assert.equal(JSON.stringify(s.extension_settings.advancedPreset), before);
    }

    // 3. End-to-end via configureConnection & manageConnectionProfile (switch + upsert)
    const createPetalsPlane = (presetName = 'AP · Petals Preset') => {
        const mock = createStSecretsAndSettingsMock();
        const seeded = makePetalsSettings({ oai_settings: { preset_settings_openai: presetName } });
        const target = mock.getSettings();
        Object.assign(target, seeded);
        mock.getSecrets().api_key_claude = [
            { id: 'sec-claude-1', value: 'sk-ant-existing-1234', label: 'Claude Key', active: true },
        ];
        const plane = new StChatGroupBgConnPlane(
            { stateRoot: '/tmp/unused', userDataRoot: '/tmp/unused', uploadRoot: '/tmp/unused' },
            mock.http,
            {
                allowLoopbackForTest: true,
                dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }],
                probeFetch: async () => new Response(JSON.stringify({ data: [] }), { status: 200 }),
            },
        );
        return { mock, plane };
    };

    // 3a. configureConnection (makersuite -> gemini-aistudio, preserves diff.modules, clears stale sendThoughtSignature)
    {
        const { mock, plane } = createPetalsPlane('AP · Petals Preset');
        const res = await plane.configureConnection({
            source: 'makersuite',
            apiKey: 'AIza-test-key-0001',
            model: 'gemini-2.5-pro',
            profileName: 'AI Studio 主力',
            confirm: true,
        });
        assert.equal(res.ok, true);
        const active = mock.getSettings().extension_settings.advancedPreset.presets.petals.active;
        assert.deepEqual(active.ref, { kind: 'recommended', id: 'gemini-aistudio' });
        assert.deepEqual(active.diff.modules, { 'mode-continuation': true, 'mode-expansion': false, 'status-bar': false });
        assert.equal('sendThoughtSignature' in active.diff.connection, false);
    }

    // 3b. manageConnectionProfile(switch) -> Claude 4.6 & custom Gemini relay
    {
        const { mock, plane } = createPetalsPlane('AP · Petals Preset');
        const sw1 = await plane.manageConnectionProfile({
            action: 'switch',
            profileName: 'Claude 4.6 直连',
            confirm: true,
        });
        assert.equal(sw1.ok, true);
        assert.deepEqual(
            mock.getSettings().extension_settings.advancedPreset.presets.petals.active.ref,
            { kind: 'recommended', id: 'claude-4-6-5' },
        );

        const sw2 = await plane.manageConnectionProfile({
            action: 'switch',
            profileName: 'Gemini 中转',
            confirm: true,
        });
        assert.equal(sw2.ok, true);
        const active2 = mock.getSettings().extension_settings.advancedPreset.presets.petals.active;
        assert.deepEqual(active2.ref, { kind: 'recommended', id: 'gemini-other' });
        assert.equal(active2.diff.connection.assumeToolSupport, true);
    }

    // 3c. manageConnectionProfile(upsert): activate:false leaves Petals untouched; activate:true aligns Petals
    {
        const { mock, plane } = createPetalsPlane('AP · Petals Preset');
        const upInactive = await plane.manageConnectionProfile({
            action: 'upsert',
            profileName: '备用 OpenAI 中转',
            source: 'custom',
            customUrl: 'https://relay.example.com/v1',
            model: 'gpt-4.1',
            secretId: 'sec-custom-1',
            activate: false,
            confirm: true,
        });
        assert.equal(upInactive.ok, true);
        assert.deepEqual(
            mock.getSettings().extension_settings.advancedPreset.presets.petals.active.ref,
            { kind: 'recommended', id: 'deepseek-tool' },
        );

        const upActive = await plane.manageConnectionProfile({
            action: 'upsert',
            profileName: '激活 OpenAI 中转',
            source: 'custom',
            customUrl: 'https://relay.example.com/v1',
            model: 'gpt-4.1',
            secretId: 'sec-custom-1',
            activate: true,
            confirm: true,
        });
        assert.equal(upActive.ok, true);
        const active = mock.getSettings().extension_settings.advancedPreset.presets.petals.active;
        assert.deepEqual(active.ref, { kind: 'recommended', id: 'other-tool' });
        assert.equal(active.diff.connection.assumeToolSupport, true);
    }

    // 3d. Non-Petals active preset (Default) -> configureConnection leaves advancedPreset 100% untouched
    {
        const { mock, plane } = createPetalsPlane('Default');
        const beforeAp = JSON.stringify(mock.getSettings().extension_settings.advancedPreset);
        const res = await plane.configureConnection({
            source: 'claude',
            apiKey: 'sk-ant-test-key-0002',
            model: 'claude-sonnet-4-6',
            profileName: 'Claude Default Preset',
            confirm: true,
        });
        assert.equal(res.ok, true);
        assert.equal(JSON.stringify(mock.getSettings().extension_settings.advancedPreset), beforeAp);
    }
});

test('ST 1.20.1 US-002: custom_provider_state conflict cleanup, custom-connection snapshot probe & switch with cross-category secret reference', async (t) => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-conn-1201-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const userDataRoot = path.join(root, 'vanilla-st', 'default-user');
    await fs.mkdir(userDataRoot, { recursive: true });

    const crossCategorySecret = 'sk-or-v1-cross-cat-secret-8899';
    const stubAuthSeen = [];
    const stub = await startLocalProbeStub(t, (req, res) => {
        stubAuthSeen.push({ url: req.url, auth: req.headers.authorization || '' });
        res.statusCode = 200;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ data: [{ id: 'or-via-custom-model' }] }));
    });

    await fs.writeFile(
        path.join(userDataRoot, 'secrets.json'),
        JSON.stringify({
            api_key_custom: [
                { id: 'sec-custom-1', value: 'sk-custom-old-1111', label: '测试中转', active: true },
            ],
            api_key_openrouter: [
                { id: 'sec-or-1', value: 'sk-or-unused-0000', label: 'OR Inactive', active: true },
                { id: 'sec-or-ref-2', value: crossCategorySecret, label: 'OR Shared Key', active: false },
            ],
        }),
    );

    const mock = createStSecretsAndSettingsMock();
    mock.getSecrets().api_key_openrouter = [
        { id: 'sec-or-1', value: 'sk-or-unused-0000', label: 'OR Inactive', active: true },
        { id: 'sec-or-ref-2', value: crossCategorySecret, label: 'OR Shared Key', active: false },
    ];

    const customSnapshot = {
        version: 1,
        settings: {
            custom_url: stub.baseUrl,
            custom_model: 'or-via-custom-model',
            custom_include_headers: 'X-Provider: test-ext',
            custom_include_body: 'reasoning:\n  effort: low',
            custom_exclude_body: '- presence_penalty',
            custom_prompt_post_processing: 'merge',
        },
        provider: { id: 'ext-my-relay', label: 'My Relay Provider' },
        models: { mode: 'discover', suggestions: [] },
        auth: { mode: 'bearer', required: true },
        credential: {
            mode: 'reference',
            key: 'api_key_openrouter',
            id: 'sec-or-ref-2',
            endpoint: stub.baseUrl,
        },
    };

    const settings = mock.getSettings();
    settings.oai_settings.chat_completion_source = 'custom';
    settings.oai_settings.custom_url = 'https://provider-a.example.com/v1';
    settings.oai_settings.custom_model = 'provider-a-model';
    settings.oai_settings.custom_provider_state = {
        version: 1,
        active: {
            provider: { id: 'ext-provider-a', label: 'Provider A' },
            models: { mode: 'discover', suggestions: [] },
            auth: { mode: 'bearer', required: true },
            credential: {
                mode: 'reference',
                key: 'api_key_openrouter',
                id: 'sec-or-ref-2',
                endpoint: 'https://provider-a.example.com/v1',
            },
        },
        manual: null,
        drafts: {},
    };

    settings.extension_settings.connectionManager.profiles = [
        {
            id: 'prof-custom-stale',
            name: '旧快照档',
            mode: 'cc',
            api: 'custom',
            model: 'provider-a-model',
            'api-url': 'https://provider-a.example.com/v1',
            'custom-connection': structuredClone(customSnapshot),
        },
        {
            id: 'prof-custom-excluded',
            name: '显式排除档',
            mode: 'cc',
            api: 'custom',
            model: 'manual-excluded-model',
            'api-url': 'https://old-excluded.example.com/v1',
            'secret-id': 'sec-custom-1',
            'custom-connection': { version: 1, excluded: true },
        },
        {
            id: 'prof-cc-ref',
            name: '扩展提供商跨类密钥档',
            mode: 'cc',
            api: 'custom',
            // Intentionally omit top-level api-url, model, secret-id so reader must fall back to custom-connection!
            'custom-connection': structuredClone(customSnapshot),
        },
        {
            id: 'prof-manual-plain',
            name: '纯手动中转档',
            mode: 'cc',
            api: 'custom',
            model: 'plain-manual-model',
            'api-url': 'https://manual-plain.example.com/v1',
            'secret-id': 'sec-custom-1',
        },
    ];

    const plane = new StChatGroupBgConnPlane(
        { stateRoot: root, userDataRoot, uploadRoot: root },
        mock.http,
        { allowLoopbackForTest: true },
    );

    // 1. st.connection.get(profileName, probe: true) reads custom-connection URL/model/cross-category reference secret without leaking key
    const probed = await plane.getConnection({
        profileName: '扩展提供商跨类密钥档',
        probe: true,
    });
    assert.equal(probed.ok, true);
    assert.equal(probed.probeStatus, 'ok');
    assert.equal(probed.targetProfile?.apiUrl, stub.baseUrl);
    assert.equal(probed.targetProfile?.model, 'or-via-custom-model');
    assert.equal(probed.availableModels.includes('or-via-custom-model'), true);
    assert.equal(stubAuthSeen.at(-1)?.auth, `Bearer ${crossCategorySecret}`);
    assert.equal(JSON.stringify(probed).includes(crossCategorySecret), false, 'Probed output must never leak cross-category secret');

    const listedProfile = probed.connectionProfiles.find((p) => p.id === 'prof-cc-ref');
    assert.equal(listedProfile?.apiUrl, stub.baseUrl);
    assert.equal(listedProfile?.model, 'or-via-custom-model');

    // 2. st.connection.profile_manage(switch) to custom-connection snapshot restores all 6 CUSTOM_CONNECTION_FIELDS, rotates cross-category secret, and syncs custom_provider_state.active
    const swRef = await plane.manageConnectionProfile({
        action: 'switch',
        profileName: '扩展提供商跨类密钥档',
        confirm: true,
    });
    assert.equal(swRef.ok, true);
    assert.equal(swRef.secretRotated, true);
    const oaiAfterRef = mock.getSettings().oai_settings;
    assert.equal(oaiAfterRef.custom_url, stub.baseUrl);
    assert.equal(oaiAfterRef.custom_model, 'or-via-custom-model');
    assert.equal(oaiAfterRef.custom_include_headers, 'X-Provider: test-ext');
    assert.equal(oaiAfterRef.custom_include_body, 'reasoning:\n  effort: low');
    assert.equal(oaiAfterRef.custom_exclude_body, '- presence_penalty');
    assert.equal(oaiAfterRef.custom_prompt_post_processing, 'merge');
    assert.equal(oaiAfterRef.custom_provider_state?.active?.provider?.id, 'ext-my-relay');
    assert.equal(oaiAfterRef.custom_provider_state?.active?.credential?.key, 'api_key_openrouter');
    assert.equal(oaiAfterRef.custom_provider_state?.active?.credential?.id, 'sec-or-ref-2');
    assert.equal(
        mock.getSecrets().api_key_openrouter.find((s) => s.id === 'sec-or-ref-2')?.active,
        true,
        'Cross-category api_key_openrouter secret must be rotated active on switch',
    );

    // 3. Switch to manual custom profile without custom-connection -> clears custom_provider_state.active to null
    const swManual = await plane.manageConnectionProfile({
        action: 'switch',
        profileName: '纯手动中转档',
        confirm: true,
    });
    assert.equal(swManual.ok, true);
    assert.equal(mock.getSettings().oai_settings.custom_url, 'https://manual-plain.example.com/v1');
    assert.equal(mock.getSettings().oai_settings.custom_provider_state?.active, null);

    // 4. Re-activate provider state, then configureConnection on '旧快照档' -> clears active=null AND deletes stale profile['custom-connection']
    mock.getSettings().oai_settings.custom_provider_state.active = structuredClone(customSnapshot);
    const cfgManual = await plane.configureConnection({
        source: 'custom',
        customUrl: stub.baseUrl,
        apiKey: 'sk-new-manual-key-7777',
        model: 'manual-fresh-model',
        profileName: '旧快照档',
        confirm: true,
    });
    assert.equal(cfgManual.ok, true);
    assert.equal(mock.getSettings().oai_settings.custom_provider_state?.active, null);
    const updatedStaleProf = mock.getSettings().extension_settings.connectionManager.profiles.find((p) => p.id === 'prof-custom-stale');
    assert.equal('custom-connection' in updatedStaleProf, false, 'Stale custom-connection snapshot must be removed on configureConnection');

    // 5. configureConnection on '显式排除档' preserves explicit { version: 1, excluded: true }
    const cfgExcluded = await plane.configureConnection({
        source: 'custom',
        customUrl: stub.baseUrl,
        apiKey: 'sk-new-manual-key-8888',
        model: 'manual-excl-model',
        profileName: '显式排除档',
        confirm: true,
    });
    assert.equal(cfgExcluded.ok, true);
    const updatedExclProf = mock.getSettings().extension_settings.connectionManager.profiles.find((p) => p.id === 'prof-custom-excluded');
    assert.deepEqual(updatedExclProf['custom-connection'], { version: 1, excluded: true });

    // 6. manageConnectionProfile(upsert, activate: true) clears active=null and deletes stale custom-connection (while preserving explicit excluded)
    mock.getSettings().oai_settings.custom_provider_state.active = structuredClone(customSnapshot);
    mock.getSettings().extension_settings.connectionManager.profiles.find((p) => p.id === 'prof-custom-stale')['custom-connection'] = structuredClone(customSnapshot);
    const upRes = await plane.manageConnectionProfile({
        action: 'upsert',
        profileId: 'prof-custom-stale',
        source: 'custom',
        customUrl: stub.baseUrl,
        model: 'upsert-fresh-model',
        secretId: 'sec-custom-1',
        activate: true,
        confirm: true,
    });
    assert.equal(upRes.ok, true);
    assert.equal(mock.getSettings().oai_settings.custom_provider_state?.active, null);
    const upStaleProf = mock.getSettings().extension_settings.connectionManager.profiles.find((p) => p.id === 'prof-custom-stale');
    assert.equal('custom-connection' in upStaleProf, false, 'Stale custom-connection must be removed on profile upsert');

    const upExcl = await plane.manageConnectionProfile({
        action: 'upsert',
        profileId: 'prof-custom-excluded',
        source: 'custom',
        customUrl: stub.baseUrl,
        model: 'upsert-excl-model',
        secretId: 'sec-custom-1',
        activate: false,
        confirm: true,
    });
    assert.equal(upExcl.ok, true);
    const upExclProf = mock.getSettings().extension_settings.connectionManager.profiles.find((p) => p.id === 'prof-custom-excluded');
    assert.deepEqual(upExclProf['custom-connection'], { version: 1, excluded: true });

    // 7. updateConnection writing manual customUrl clears custom_provider_state.active to null
    mock.getSettings().oai_settings.custom_provider_state.active = structuredClone(customSnapshot);
    const updRes = await plane.updateConnection({
        chatCompletionSource: 'custom',
        customUrl: 'https://updated-manual.example.com/v1',
        model: 'updated-manual-model',
        confirm: true,
    });
    assert.equal(updRes.ok, true);
    assert.equal(mock.getSettings().oai_settings.custom_provider_state?.active, null);
});

test('v3.2.2 1-hop self-describing ledgerModelHint: readLedgerFollowMainHint (default, platform-default exclusion, symlink guard, disabled/non-follow_main) & attachment in configureConnection / manageConnectionProfile', async (t) => {
    const connMod = await import('../dist/st/connection-config.js');
    assert.equal(typeof connMod.readLedgerFollowMainHint, 'function', 'connection-config.ts must export readLedgerFollowMainHint');

    const EXPECTED_HINT = '诺拉剧情账本当前默认跟随酒馆主模型；可在交差时零压力自然顺带半句（勿逼问、勿抛英文键名）：若同渠道有便宜轻快的小模型，随时报个名字即可免密绑为后台剧情账本副模型省额度。';

    const stateRoot = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-conn-ledger-hint-')));
    t.after(() => fs.rm(stateRoot, { recursive: true, force: true }));

    // 1. Unit tests for readLedgerFollowMainHint
    // 1a. Missing config.json -> default enabled:true, follow_main -> returns hint
    assert.equal(await connMod.readLedgerFollowMainHint(stateRoot, '我的主力 Claude'), EXPECTED_HINT);
    // 1b. ClawNest platform default profile -> null
    assert.equal(await connMod.readLedgerFollowMainHint(stateRoot, 'ClawNest 平台默认'), null);
    assert.equal(await connMod.readLedgerFollowMainHint(stateRoot, 'clawnest平台默认（官方）'), null);

    const ledgerDir = path.join(stateRoot, 'nora-ledger');
    await fs.mkdir(ledgerDir, { recursive: true });
    const cfgPath = path.join(ledgerDir, 'config.json');

    // 1c. Explicit enabled: false -> null
    await fs.writeFile(cfgPath, JSON.stringify({ enabled: false, model: { mode: 'follow_main' } }));
    assert.equal(await connMod.readLedgerFollowMainHint(stateRoot, '我的主力 Claude'), null);

    // 1d. Explicit model.mode: "profile" or "custom" -> null
    await fs.writeFile(cfgPath, JSON.stringify({ enabled: true, model: { mode: 'profile' } }));
    assert.equal(await connMod.readLedgerFollowMainHint(stateRoot, '我的主力 Claude'), null);
    await fs.writeFile(cfgPath, JSON.stringify({ enabled: true, model: { mode: 'custom' } }));
    assert.equal(await connMod.readLedgerFollowMainHint(stateRoot, '我的主力 Claude'), null);

    // 1e. Symlink config.json -> rejected cleanly, returns null
    const outsideCfg = path.join(stateRoot, 'outside-config.json');
    await fs.writeFile(outsideCfg, JSON.stringify({ enabled: true, model: { mode: 'follow_main' } }));
    await fs.unlink(cfgPath);
    await fs.symlink(outsideCfg, cfgPath);
    assert.equal(await connMod.readLedgerFollowMainHint(stateRoot, '我的主力 Claude'), null);
    await fs.unlink(cfgPath);

    // 2. Integration tests via configureConnection & manageConnectionProfile
    const stub = await startLocalProbeStub(t, (_req, res) => {
        res.statusCode = 200;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ data: [{ id: 'claude-opus-4-6' }] }));
    });
    const mock = createStSecretsAndSettingsMock();
    mock.getSecrets().api_key_custom = [{ id: 'sec-1', label: 'Key1', value: 'sk-existing-1111', active: true }];
    const mockSettings = mock.getSettings();
    mockSettings.main_api = 'openai';
    mockSettings.oai_settings.chat_completion_source = 'custom';
    mockSettings.oai_settings.custom_url = stub.baseUrl;
    mockSettings.oai_settings.custom_model = 'old-model';
    mockSettings.extension_settings.connectionManager = {
        selectedProfile: 'prof-platform',
        profiles: [
            { id: 'prof-platform', name: 'ClawNest 平台默认', mode: 'cc', api: 'custom', 'api-url': stub.baseUrl, model: 'default-model', 'secret-id': 'sec-1' },
            { id: 'prof-custom', name: '主力中转 Claude', mode: 'cc', api: 'custom', 'api-url': stub.baseUrl, model: 'claude-opus-4-6', 'secret-id': 'sec-1' },
        ],
    };
    const plane = new StChatGroupBgConnPlane(
        { stateRoot, userDataRoot: undefined },
        mock.http,
        { allowLoopbackForTest: true },
    );

    // 2a. configureConnection on non-platform profile with follow_main default -> includes ledgerModelHint
    const cfgRes = await plane.configureConnection({
        source: 'custom',
        customUrl: stub.baseUrl,
        apiKey: 'sk-test-new-key-9999',
        model: 'claude-opus-4-6',
        profileName: '我的主力中转',
        confirm: true,
    });
    assert.equal(cfgRes.ok, true);
    assert.equal(cfgRes.ledgerModelHint, EXPECTED_HINT);

    // 2b. manageConnectionProfile(switch) to non-platform profile -> includes ledgerModelHint
    const swCustom = await plane.manageConnectionProfile({
        action: 'switch',
        profileName: '主力中转 Claude',
        confirm: true,
    });
    assert.equal(swCustom.ok, true);
    assert.equal(swCustom.ledgerModelHint, EXPECTED_HINT);

    // 2c. manageConnectionProfile(switch) to ClawNest platform default -> omits ledgerModelHint
    const swPlatform = await plane.manageConnectionProfile({
        action: 'switch',
        profileName: 'ClawNest 平台默认',
        confirm: true,
    });
    assert.equal(swPlatform.ok, true);
    assert.equal(swPlatform.ledgerModelHint, undefined);

    // 2d. manageConnectionProfile(upsert, activate: false) -> omits ledgerModelHint
    const upInactive = await plane.manageConnectionProfile({
        action: 'upsert',
        profileName: '备用小模型档',
        source: 'custom',
        customUrl: stub.baseUrl,
        model: 'gemini-2.5-flash',
        secretId: 'sec-1',
        activate: false,
        confirm: true,
    });
    assert.equal(upInactive.ok, true);
    assert.equal(upInactive.ledgerModelHint, undefined);

    // 2e. manageConnectionProfile(upsert, activate: true) -> includes ledgerModelHint
    const upActive = await plane.manageConnectionProfile({
        action: 'upsert',
        profileName: '主力激活档',
        source: 'custom',
        customUrl: stub.baseUrl,
        model: 'claude-opus-4-6',
        secretId: 'sec-1',
        activate: true,
        confirm: true,
    });
    assert.equal(upActive.ok, true);
    assert.equal(upActive.ledgerModelHint, EXPECTED_HINT);

    // 2f. Once ledger switches to custom/profile mode, configureConnection omits ledgerModelHint
    await fs.writeFile(cfgPath, JSON.stringify({ enabled: true, model: { mode: 'profile', profileName: '备用小模型档' } }));
    const cfgAfterProfileMode = await plane.configureConnection({
        source: 'custom',
        customUrl: stub.baseUrl,
        apiKey: 'sk-test-new-key-8888',
        model: 'claude-opus-4-6',
        profileName: '我的主力中转',
        confirm: true,
    });
    assert.equal(cfgAfterProfileMode.ok, true);
    assert.equal(cfgAfterProfileMode.ledgerModelHint, undefined);
});

test('v3.2.2 SSOT ledgerModelHint via ledger-plane: autoYielded suppresses hint across all 3 conflict planes & userDataRoot-only locates stateRoot/nora-ledger', async (t) => {
    const connMod = await import('../dist/st/connection-config.js');
    const ledgerMod = await import('../dist/st/ledger-plane.js');
    assert.equal(typeof ledgerMod.evaluateLedgerFollowMainModelHint, 'function', 'ledger-plane.ts must export evaluateLedgerFollowMainModelHint');

    const EXPECTED_HINT = '诺拉剧情账本当前默认跟随酒馆主模型；可在交差时零压力自然顺带半句（勿逼问、勿抛英文键名）：若同渠道有便宜轻快的小模型，随时报个名字即可免密绑为后台剧情账本副模型省额度。';

    const stateRoot = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-conn-ssot-hint-')));
    t.after(() => fs.rm(stateRoot, { recursive: true, force: true }));
    const userDataRoot = path.join(stateRoot, 'vanilla-st', 'default-user');
    await fs.mkdir(path.join(userDataRoot, 'extensions'), { recursive: true });

    const stub = await startLocalProbeStub(t, (_req, res) => {
        res.statusCode = 200;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ data: [{ id: 'claude-opus-4-6' }] }));
    });

    const makePlane = (settingsOverrides = {}, opts = {}) => {
        const mock = createStSecretsAndSettingsMock();
        mock.getSecrets().api_key_custom = [{ id: 'sec-1', label: 'Key1', value: 'sk-existing-1111', active: true }];
        const mockSettings = mock.getSettings();
        mockSettings.main_api = 'openai';
        mockSettings.oai_settings.chat_completion_source = 'custom';
        mockSettings.oai_settings.custom_url = stub.baseUrl;
        mockSettings.oai_settings.custom_model = 'old-model';
        mockSettings.extension_settings = {
            ...mockSettings.extension_settings,
            ...settingsOverrides,
            connectionManager: {
                selectedProfile: 'prof-platform',
                profiles: [
                    { id: 'prof-platform', name: 'ClawNest 平台默认', mode: 'cc', api: 'custom', 'api-url': stub.baseUrl, model: 'default-model', 'secret-id': 'sec-1' },
                    { id: 'prof-custom', name: '主力中转 Claude', mode: 'cc', api: 'custom', 'api-url': stub.baseUrl, model: 'claude-opus-4-6', 'secret-id': 'sec-1' },
                ],
            },
        };
        return new StChatGroupBgConnPlane(
            { stateRoot: opts.omitStateRoot ? undefined : stateRoot, userDataRoot },
            mock.http,
            { allowLoopbackForTest: true },
        );
    };

    // Plane 1: Built-in ST Summarize enabled -> autoYielded === true -> omit ledgerModelHint on configure, switch, upsert(activate)
    const planeSummarize = makePlane({
        memory: { source: 'main', promptInterval: 10 },
    });
    const cfgSum = await planeSummarize.configureConnection({
        source: 'custom',
        customUrl: stub.baseUrl,
        apiKey: 'sk-test-sum-1111',
        model: 'claude-opus-4-6',
        profileName: '主力中转-总结冲突',
        confirm: true,
    });
    assert.equal(cfgSum.ok, true);
    assert.equal(cfgSum.ledgerModelHint, undefined, 'configureConnection must omit ledgerModelHint when built-in Summarize is active');

    const swSum = await planeSummarize.manageConnectionProfile({
        action: 'switch',
        profileName: '主力中转 Claude',
        confirm: true,
    });
    assert.equal(swSum.ok, true);
    assert.equal(swSum.ledgerModelHint, undefined, 'manageConnectionProfile(switch) must omit ledgerModelHint when built-in Summarize is active');

    const upSum = await planeSummarize.manageConnectionProfile({
        action: 'upsert',
        profileName: '主力激活-总结冲突',
        source: 'custom',
        customUrl: stub.baseUrl,
        model: 'claude-opus-4-6',
        secretId: 'sec-1',
        activate: true,
        confirm: true,
    });
    assert.equal(upSum.ok, true);
    assert.equal(upSum.ledgerModelHint, undefined, 'manageConnectionProfile(upsert activate) must omit ledgerModelHint when built-in Summarize is active');

    // Plane 2: Installed & enabled overlapping ST extension (shujuku) -> autoYielded === true -> omit ledgerModelHint
    const shujukuDir = path.join(userDataRoot, 'extensions', 'shujuku');
    await fs.mkdir(shujukuDir, { recursive: true });
    await fs.writeFile(
        path.join(shujukuDir, 'manifest.json'),
        JSON.stringify({ display_name: '记忆表格', version: '1.0.0', homePage: 'https://github.com/muyoou/st-memory-enhancement' }),
    );
    const planeExt = makePlane({});
    const cfgExt = await planeExt.configureConnection({
        source: 'custom',
        customUrl: stub.baseUrl,
        apiKey: 'sk-test-ext-2222',
        model: 'claude-opus-4-6',
        profileName: '主力中转-扩展冲突',
        confirm: true,
    });
    assert.equal(cfgExt.ok, true);
    assert.equal(cfgExt.ledgerModelHint, undefined, 'configureConnection must omit ledgerModelHint when shujuku extension is active');
    const swExt = await planeExt.manageConnectionProfile({ action: 'switch', profileName: '主力中转 Claude', confirm: true });
    assert.equal(swExt.ledgerModelHint, undefined, 'switch must omit ledgerModelHint when shujuku extension is active');
    const upExt = await planeExt.manageConnectionProfile({
        action: 'upsert',
        profileName: '主力激活-扩展冲突',
        source: 'custom',
        customUrl: stub.baseUrl,
        model: 'claude-opus-4-6',
        secretId: 'sec-1',
        activate: true,
        confirm: true,
    });
    assert.equal(upExt.ledgerModelHint, undefined, 'upsert(activate) must omit ledgerModelHint when shujuku extension is active');
    await fs.rm(shujukuDir, { recursive: true, force: true });

    // Plane 3: Active global tavern_helper overlapping memory script -> autoYielded === true -> omit ledgerModelHint
    const planeScript = makePlane({
        tavern_helper: {
            script: {
                enabled: { global: true },
                scripts: [
                    {
                        id: 'mem-1',
                        name: 'st-memory-enhancement',
                        enabled: true,
                        content: '// https://github.com/muyoou/st-memory-enhancement',
                    },
                ],
            },
        },
    });
    const cfgScript = await planeScript.configureConnection({
        source: 'custom',
        customUrl: stub.baseUrl,
        apiKey: 'sk-test-script-3333',
        model: 'claude-opus-4-6',
        profileName: '主力中转-脚本冲突',
        confirm: true,
    });
    assert.equal(cfgScript.ok, true);
    assert.equal(cfgScript.ledgerModelHint, undefined, 'configureConnection must omit ledgerModelHint when global tavern_helper memory script is active');
    const swScript = await planeScript.manageConnectionProfile({ action: 'switch', profileName: '主力中转 Claude', confirm: true });
    assert.equal(swScript.ledgerModelHint, undefined, 'switch must omit ledgerModelHint when global tavern_helper memory script is active');
    const upScript = await planeScript.manageConnectionProfile({
        action: 'upsert',
        profileName: '主力激活-脚本冲突',
        source: 'custom',
        customUrl: stub.baseUrl,
        model: 'claude-opus-4-6',
        secretId: 'sec-1',
        activate: true,
        confirm: true,
    });
    assert.equal(upScript.ledgerModelHint, undefined, 'upsert(activate) must omit ledgerModelHint when global tavern_helper memory script is active');

    // userDataRoot-only (without stateRoot) locates <stateRoot>/nora-ledger/config.json accurately
    const ledgerDir = path.join(stateRoot, 'nora-ledger');
    await fs.mkdir(ledgerDir, { recursive: true });
    const cfgPath = path.join(ledgerDir, 'config.json');
    await fs.writeFile(cfgPath, JSON.stringify({ enabled: true, model: { mode: 'follow_main' } }));
    assert.equal(
        await connMod.readLedgerFollowMainHint(undefined, '我的主力 Claude', { userDataRoot }),
        EXPECTED_HINT,
        'userDataRoot-only with follow_main config must return hint',
    );
    await fs.writeFile(cfgPath, JSON.stringify({ enabled: true, model: { mode: 'custom' } }));
    assert.equal(
        await connMod.readLedgerFollowMainHint(undefined, '我的主力 Claude', { userDataRoot }),
        null,
        'userDataRoot-only must read <stateRoot>/nora-ledger/config.json and return null for custom mode',
    );

    // Symmetry check 1: evaluateLedgerFollowMainModelHint auto-reads settings when settings === undefined
    await fs.writeFile(cfgPath, JSON.stringify({ enabled: true, model: { mode: 'follow_main' } }));
    await fs.writeFile(
        path.join(userDataRoot, 'settings.json'),
        JSON.stringify({ extension_settings: { memory: { source: 'main', promptInterval: 10 } } }),
    );
    assert.equal(
        await ledgerMod.evaluateLedgerFollowMainModelHint({ stateRoot, userDataRoot, profileName: '主力 Claude' }),
        null,
        'evaluateLedgerFollowMainModelHint with settings===undefined must auto-read settings.json and suppress hint on active Summarize',
    );

    // Explicit settings: null performs zero extra HTTP I/O
    let httpCalls = 0;
    const countingHttp = {
        async post() {
            httpCalls += 1;
            return { settings: JSON.stringify({ extension_settings: { memory: { source: 'main', promptInterval: 10 } } }) };
        },
    };
    assert.equal(
        await ledgerMod.evaluateLedgerFollowMainModelHint({
            stateRoot,
            userDataRoot,
            settings: null,
            http: countingHttp,
            profileName: '主力 Claude',
        }),
        EXPECTED_HINT,
        'explicit settings: null must skip auto-read and perform zero extra I/O',
    );
    assert.equal(httpCalls, 0, 'explicit settings: null must not call http.post');

    // settings===undefined with http auto-reads from http first
    assert.equal(
        await ledgerMod.evaluateLedgerFollowMainModelHint({
            stateRoot,
            http: countingHttp,
            profileName: '主力 Claude',
        }),
        null,
        'settings===undefined with http must fetch settings via http and detect Summarize conflict',
    );
    assert.equal(httpCalls, 1, 'settings===undefined with http must invoke http.post once');

    // Symmetry check 2: getCharacterLedgerOverride supports ${stem}.png & case-insensitive fallback
    const overrideCfg = ledgerMod.normalizeLedgerConfig({
        enabled: true,
        characterOverrides: {
            'Linlang.png': { enabled: true },
            HeroCard: { enabled: false },
        },
    });
    assert.equal(ledgerMod.getCharacterLedgerOverride(overrideCfg, 'Linlang'), true, 'stem must match ${stem}.png override');
    assert.equal(ledgerMod.getCharacterLedgerOverride(overrideCfg, 'linlang.png'), true, 'case-insensitive avatar must match');
    assert.equal(ledgerMod.getCharacterLedgerOverride(overrideCfg, 'LINLANG'), true, 'case-insensitive stem must match ${stem}.png');
    assert.equal(ledgerMod.getCharacterLedgerOverride(overrideCfg, 'herocard.png'), false, 'case-insensitive avatar must match bare stem override');
    assert.equal(ledgerMod.getCharacterLedgerOverride(overrideCfg, 'Unknown.png'), null);
});
