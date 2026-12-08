import { describe } from 'node:test';

// Await each domain block so its hooks and global fixtures finish before the next.

// nora-model-display.test.mjs
await describe("model display", async () => {
    await import("./helpers/nora-locale-fixture.mjs");
    const { default: assert } = await import("node:assert/strict");
    const { readFileSync } = await import("node:fs");
    const { spawnSync } = await import("node:child_process");
    const { default: test } = await import("node:test");
    const { fileURLToPath } = await import("node:url");

    const PYTHON = process.env.NORA_TEST_PYTHON || 'python3';

    const { projectTextModelChoices, projectTextModelDisplay } = await import("../../../native-extensions/nora-ui/model-display.js");
    const { createModelProfiles } = await import("../public/scripts/nora-adapters/model-profiles.js");

    test('a clean release template exposes no configured model in UI or model controls', () => {
        const defaults = JSON.parse(readFileSync(new URL('../default/content/settings.json', import.meta.url), 'utf8'));
        const uiSettings = defaults.extension_settings.nora_ui;
        assert.deepEqual(projectTextModelChoices(uiSettings), []);
        assert.deepEqual(projectTextModelDisplay({ nativeModel: defaults.oai_settings, uiSettings }), {
            configured: false, source: 'none', label: '尚未配置模型', model: '',
        });
        const controls = createModelProfiles({ model: {}, settings: () => uiSettings, persist: async () => {} });
        assert.deepEqual(controls.list(), []);
    });

    test('Hermes remains a selectable non-deletable option after custom models are added', () => {
        assert.deepEqual(projectTextModelChoices({
            activeModel: 'custom',
            modelProfiles: [{ id: 'custom', name: '我的模型', model: 'custom-model' }],
            hermesModel: { provider: 'clawling', model: 'deepseek-v4-flash' },
        }), [
            {
                id: 'hermes',
                name: 'clawling',
                model: 'deepseek-v4-flash',
                source: 'hermes',
                active: false,
                deletable: false,
            },
            {
                id: 'custom',
                name: '我的模型',
                model: 'custom-model',
                source: 'profile',
                active: true,
                deletable: true,
            },
        ]);
    });

    test('Hermes-managed model displays its provider and model without exposing transport details', () => {
        assert.deepEqual(projectTextModelDisplay({
            nativeModel: { custom_url: 'https://example.invalid/v1', custom_model: 'deepseek-v4-flash' },
            uiSettings: {
                activeModel: '',
                modelProfiles: [],
                hermesModel: { provider: 'clawling', model: 'deepseek-v4-flash' },
            },
        }), {
            configured: true,
            source: 'hermes',
            label: 'clawling · deepseek-v4-flash',
            model: 'deepseek-v4-flash',
        });
    });

    test('an unowned native model id is not presented as a configured Nora model', () => {
        assert.deepEqual(projectTextModelDisplay({
            nativeModel: { custom_url: 'https://example.invalid/v1', custom_model: 'deepseek-v4-flash' },
            uiSettings: { activeModel: '', modelProfiles: [] },
        }), {
            configured: false,
            source: 'none',
            label: '尚未配置模型',
            model: '',
        });
    });

    test('an explicitly selected Nora profile takes precedence over the Hermes default', () => {
        assert.deepEqual(projectTextModelDisplay({
            nativeModel: { custom_url: 'https://example.invalid/v1', custom_model: 'custom-model' },
            uiSettings: {
                activeModel: 'custom',
                modelProfiles: [{ id: 'custom', name: '我的模型', model: 'custom-model' }],
                hermesModel: { provider: 'clawling', model: 'deepseek-v4-flash' },
            },
        }), {
            configured: true,
            source: 'profile',
            label: '我的模型 · custom-model',
            model: 'custom-model',
        });
    });

    test('Hermes bootstrap projects provider and model metadata without projecting credentials', () => {
        const modulePath = fileURLToPath(new URL('../../../native_model_config.py', import.meta.url));
        const script = `
import importlib.util, json, sys
spec = importlib.util.spec_from_file_location("native_model_config", sys.argv[1])
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
result = module.update_settings({"extension_settings": {"nora_ui": {"activeModel": ""}}}, {
    "provider": "clawling",
    "model": "deepseek-v4-flash",
    "base_url": "https://example.invalid/v1",
    "api_key": "must-not-leak",
    "context": 200000,
    "max_tokens": 30000,
})
print(json.dumps(result["extension_settings"]["nora_ui"], sort_keys=True))
`;
        const result = spawnSync(PYTHON, ['-c', script, modulePath], { encoding: 'utf8' });
        assert.equal(result.status, 0, result.stderr);
        assert.deepEqual(JSON.parse(result.stdout), {
            activeModel: '',
            hermesModel: {
                base: 'https://example.invalid/v1',
                context: 200000,
                model: 'deepseek-v4-flash',
                provider: 'clawling',
                secretId: '',
                tokens: 30000,
            },
        });
        assert.doesNotMatch(result.stdout, /must-not-leak/);
    });

    test('Hermes metadata refresh preserves an explicitly active user model', () => {
        const modulePath = fileURLToPath(new URL('../../../native_model_config.py', import.meta.url));
        const script = `
import importlib.util, json, sys
spec = importlib.util.spec_from_file_location("native_model_config", sys.argv[1])
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
settings = {
    "main_api": "openai",
    "oai_settings": {"custom_url": "https://user.invalid/v1", "custom_model": "user-model"},
    "extension_settings": {"nora_ui": {"activeModel": "custom", "modelProfiles": [{"id": "custom"}]}}
}
result = module.update_settings(settings, {
    "provider": "clawling", "model": "deepseek-v4-flash", "base_url": "https://hermes.invalid/v1",
    "api_key": "must-not-leak", "context": 200000, "max_tokens": 30000,
}, secret_id="hermes-secret", activate=False, active_secret_id="user-secret")
print(json.dumps(result, sort_keys=True))
`;
        const result = spawnSync(PYTHON, ['-c', script, modulePath], { encoding: 'utf8' });
        assert.equal(result.status, 0, result.stderr);
        const settings = JSON.parse(result.stdout);
        assert.equal(settings.extension_settings.nora_ui.activeModel, 'custom');
        assert.equal(settings.oai_settings.custom_model, 'user-model');
        assert.equal(settings.extension_settings.nora_ui.hermesModel.secretId, 'hermes-secret');
        assert.equal(settings.extension_settings.nora_ui.modelProfiles[0].secretId, 'user-secret');
        assert.doesNotMatch(result.stdout, /must-not-leak/);
    });
});

// nora-launcher-model.test.mjs
await describe("launcher model", async () => {
    await import("./helpers/nora-locale-fixture.mjs");
    const { default: assert } = await import("node:assert/strict");
    const { default: test } = await import("node:test");
    const { createStModelAdapter } = await import("../public/scripts/nora-adapters/st-model-adapter.js");
    const { createModelProfiles } = await import("../public/scripts/nora-adapters/model-profiles.js");
    const { projectTextModelDisplay } = await import("../../../native-extensions/nora-ui/model-display.js");

    for (const [source, modelField, secretKey] of [
        ['claude', 'claude_model', 'api_key_claude'], ['makersuite', 'google_model', 'api_key_makersuite'],
    ]) {
        test(`${source}: managed model is selected, reconnects natively, and can be reselected`, async t => {
            const requests = [], connections = [];
            t.mock.method(globalThis, 'fetch', async (url, options) => {
                const payload = JSON.parse(options.body); requests.push({ url, payload });
                return { ok: true, status: 200, json: async () => url.endsWith('/read') ? { [secretKey]: [{ id: 'old', active: true }] } : {} };
            });
            const runtime = {
                mainApi: 'openai', onlineStatus: 'no_connection',
                chatCompletionSettings: { chat_completion_source: source, [modelField]: 'fixture-model', openai_max_context: 8192, openai_max_tokens: 2048 },
                getRequestHeaders: () => ({}),
                configureProviderChatCompletion: async options => { connections.push(options); runtime.onlineStatus = 'connected'; },
                configureCustomChatCompletion: async () => { throw new Error('Native provider must not use custom OpenAI protocol'); },
            };
            const adapter = createStModelAdapter(() => runtime);
            await adapter.ensureReady();
            assert.equal(connections[0].source, source);
            const ui = { activeModel: 'custom-user', modelProfiles: [], hermesModel: {
                source, secretKey, provider: 'Fixture Provider', model: 'fixture-model', secretId: 'managed',
                base: 'https://provider.invalid', context: 8192, tokens: 2048,
            } };
            const profiles = createModelProfiles({ model: adapter.actions, settings: () => ui, persist: async () => {} });
            await profiles.select('hermes');
            assert.equal(ui.activeModel, '');
            assert.deepEqual(requests.find(request => request.url.endsWith('/rotate')).payload, { key: secretKey, id: 'managed' });
            assert.equal(connections.at(-1).source, source);
            for (const call of connections) {
                assert.equal(call.context, undefined, 'Reconnect and select do not overwrite the World context budget');
                assert.equal(call.maxTokens, undefined, 'Reconnect and select do not overwrite the World response budget');
            }
            assert.equal(projectTextModelDisplay({ nativeModel: runtime.chatCompletionSettings, uiSettings: ui }).label, 'Fixture Provider · fixture-model');
        });
    }

    test('OpenAI-compatible imported defaults retain the original custom protocol', async t => {
        let configured;
        t.mock.method(globalThis, 'fetch', async () => ({ ok: true, status: 200, json: async () => ({ api_key_custom: [{ id: 'managed', active: true }] }) }));
        const adapter = createStModelAdapter(() => ({ getRequestHeaders: () => ({}),
            configureCustomChatCompletion: async options => { configured = options; },
        }));
        await adapter.actions.configureModel({ source: 'custom', base: 'https://relay.invalid/v1', model: 'relay-model', secretId: 'managed', context: 8192, tokens: 2048 });
        assert.equal(configured.url, 'https://relay.invalid/v1');
        assert.equal(configured.model, 'relay-model');
        assert.equal(configured.apiKey, '', 'key stays in backend secret store');
        assert.equal(configured.context, undefined);
        assert.equal(configured.maxTokens, undefined);
    });
});

// nora-model-removal.test.mjs
await describe("model removal", async () => {
    const { default: assert } = await import("node:assert/strict");
    const { default: fs } = await import("node:fs");
    const { default: test } = await import("node:test");
    const { planModelRemoval } = await import("../../../native-extensions/nora-ui/model-controller.js");

    const modelControllerSource = fs.readFileSync(new URL('../../../native-extensions/nora-ui/model-controller.js', import.meta.url), 'utf8');
    const style = fs.readFileSync(new URL('../../../native-extensions/nora-ui/style.css', import.meta.url), 'utf8');

    const profiles = [
        { id: 'first', name: 'First' },
        { id: 'second', name: 'Second' },
    ];

    test('removing an inactive model preserves the active model and backend', () => {
        assert.deepEqual(planModelRemoval(profiles, 'first', 'second'), {
            remaining: [profiles[0]],
            nextActive: 'first',
            fallback: null,
            clearBackend: false,
        });
    });

    test('removing the active model selects a remaining fallback', () => {
        assert.deepEqual(planModelRemoval(profiles, 'first', 'first'), {
            remaining: [profiles[1]],
            nextActive: 'second',
            fallback: profiles[1],
            clearBackend: false,
        });
    });

    test('removing the final active model clears the backend configuration', () => {
        assert.deepEqual(planModelRemoval([profiles[0]], 'first', 'first'), {
            remaining: [],
            nextActive: '',
            fallback: null,
            clearBackend: true,
        });
    });

    test('removing the final active user model falls back to the Hermes system model when available', () => {
        assert.deepEqual(planModelRemoval([profiles[0]], 'first', 'first', true), {
            remaining: [],
            nextActive: '',
            fallback: { id: 'hermes', source: 'hermes' },
            clearBackend: false,
        });
    });

    test('all saved models expose a confirmed delete action', () => {
        assert.doesNotMatch(modelControllerSource, /disabled title="当前使用中的模型不能直接删除"/);
        assert.match(modelControllerSource, /dialogs\.confirm\(\{[^}]*title:\s*tr\(["']删除模型配置["']\)/s);
        assert.match(modelControllerSource, /profileActions\.remove\(id\)/);
        assert.match(modelControllerSource, /settingsDomain\.saveUiSettings\(\{ immediate: true \}\)/);
        assert.doesNotMatch(modelControllerSource, /runtime\./);
        assert.doesNotMatch(style, /\.nora-model-delete:disabled\s*\{[^}]*visibility:\s*hidden/);
    });
});
