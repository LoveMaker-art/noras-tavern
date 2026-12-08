import { describe } from 'node:test';

// Await each domain block so its hooks and global fixtures finish before the next.

// nora-preset-deletion.test.mjs
await describe("preset deletion", async () => {
    const { default: assert } = await import("node:assert/strict");
    const { default: test } = await import("node:test");
    const { readFileSync } = await import("node:fs");
    const { default: vm } = await import("node:vm");
    const { default: ts } = await import("typescript");
    const { createStPresetAdapter } = await import("../public/scripts/nora-adapters/st-preset-adapter.js");

    const source = ts.createSourceFile('preset-manager.js', readFileSync(new URL('../public/scripts/preset-manager.js', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    const declaration = source.statements.find(node => ts.isClassDeclaration(node) && node.name.text === 'PresetManager');
    const method = declaration.members.find(node => node.name?.getText(source) === 'deletePreset').getText(source);

    function fixture() {
        const presets = [{ prompts: [], prompt_order: [], openai_max_tokens: 4000 }, { prompts: [], prompt_order: [], openai_max_tokens: 2000 }];
        const names = { Alpha: 0, Beta: 1 }, requests = [], selections = [];
        const settings = { preset_settings_openai: 'Alpha', openai_max_tokens: 4000, prompts: [], prompt_order: [] };
        const worlds = [{ preset: structuredClone(presets[0]) }, { preset: structuredClone(presets[1]) }];
        let status = 200, networkError = false, generating = false, release;
        const disk = new Set(Object.keys(names));
        const manager = {
            apiId: 'openai', isKeyedApi: () => false,
            getPresetList: () => ({ presets, preset_names: names }),
            getAllPresets: () => Object.keys(names),
            getSelectedPresetName: () => settings.preset_settings_openai,
            findPreset: name => names[name],
            selectPreset: async index => { selections.push(index); Object.assign(settings, presets[index]); },
            ...vm.runInNewContext(`({${method}})`, { getRequestHeaders: () => ({}), fetch: async (url, options) => {
                const body = JSON.parse(options.body);
                requests.push({ url, body });
                if (release) await release;
                if (networkError) throw new Error('network unavailable');
                if (status === 200) disk.delete(body.name);
                return { ok: status === 200, status };
            } }),
        };
        const runtime = { getPresetManager: () => manager, chatCompletionSettings: settings,
            getChatCompletionPromptManager: () => ({ isPromptToggleAllowed: () => true }), isGenerating: () => generating };
        return { adapter: createStPresetAdapter(() => runtime), manager, presets, names, settings, worlds, disk, requests, selections,
            status: value => { status = value; }, networkError: () => { networkError = true; }, generating: () => { generating = true; },
            pause: promise => { release = promise; } };
    }

    test('deleting the selected template keeps runtime and all World copies unchanged, including the final template', async () => {
        const f = fixture(), settings = structuredClone(f.settings), worlds = structuredClone(f.worlds);
        await f.adapter.deletePreset(f.adapter.readPreset('Alpha', { storedOnly: true }));
        assert.deepEqual(f.names, { Beta: 0 });
        assert.equal(f.presets[0].openai_max_tokens, 2000);
        assert.equal(f.disk.has('Alpha'), false);
        assert.deepEqual(f.selections, []);
        assert.deepEqual(f.settings, settings);
        assert.deepEqual(f.worlds, worlds);
        await f.adapter.deletePreset(f.adapter.readPreset('Beta', { storedOnly: true }));
        assert.deepEqual(f.names, {});
        assert.deepEqual(f.presets, []);
        assert.deepEqual(f.settings, settings);
    });

    test('server failure and network failure preserve the library and active configuration', async () => {
        for (const mode of ['status', 'network']) {
            const f = fixture(), before = structuredClone({ presets: f.presets, names: f.names, settings: f.settings });
            if (mode === 'status') f.status(403); else f.networkError();
            await assert.rejects(f.adapter.deletePreset(f.adapter.readPreset('Alpha', { storedOnly: true })));
            assert.deepEqual({ presets: f.presets, names: f.names, settings: f.settings }, before);
            assert.equal(f.disk.has('Alpha'), true);
            assert.deepEqual(f.selections, []);
        }
    });

    test('stale, missing, generating and concurrent deletes are rejected before a duplicate request', async () => {
        const f = fixture(), snapshot = f.adapter.readPreset('Alpha', { storedOnly: true });
        f.presets[0].openai_max_tokens = 5000;
        await assert.rejects(f.adapter.deletePreset(snapshot), /改变/);
        await assert.rejects(f.adapter.deletePreset({ name: 'Missing' }), /不存在/);
        assert.equal(f.requests.length, 0);
        let resolve;
        f.pause(new Promise(done => { resolve = done; }));
        const pending = f.adapter.deletePreset(f.adapter.readPreset('Alpha', { storedOnly: true }));
        await assert.rejects(f.adapter.deletePreset(snapshot), /等待/);
        resolve(); await pending;
        assert.equal(f.requests.length, 1);
        f.generating();
        await assert.rejects(f.adapter.deletePreset(f.adapter.readPreset('Beta', { storedOnly: true })), /等待/);
    });

    test('native deletion still switches presets on success when skipSwitch is not requested', async () => {
        const f = fixture();
        assert.equal(await f.manager.deletePreset('Alpha'), true);
        assert.deepEqual(f.selections, [0]);
        assert.equal(f.settings.openai_max_tokens, 2000);
    });
});

// nora-preset-model-boundary.test.mjs
await describe("preset model boundary", async () => {
    const { default: test } = await import("node:test");
    const { default: assert } = await import("node:assert/strict");
    const { default: fs } = await import("node:fs/promises");
    const { default: vm } = await import("node:vm");
    const { default: ts } = await import("typescript");
    const { validateWorldPresetParameters } = await import("../public/scripts/nora-worlds/world-preset.js");

    const source = await fs.readFile(new URL('../public/scripts/openai.js', import.meta.url), 'utf8');
    const ast = ts.createSourceFile('openai.js', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    const names = ['configureCustomChatCompletion', 'configureProviderChatCompletion', 'getChatCompletionModelLimits'];
    const functions = ast.statements.filter(ts.isFunctionDeclaration).filter(node => names.includes(node.name?.text))
        .map(node => node.getText(ast).replace(/^export /, '')).join('\n');
    assert.equal(functions.match(/function /g).length, 3);

    function nativeContext() {
        const state = vm.createContext({
            model_list: [], main_api: 'openai',
            oai_settings: { chat_completion_source: 'custom', openai_max_context: 65536, openai_max_tokens: 8192,
                temp_openai: 0.3, top_p_openai: 0.85, prompts: [{ identifier: 'keep' }], prompt_order: [], custom_model: 'before' },
            chat_completion_sources: { CUSTOM: 'custom' },
            event_types: { MAIN_API_CHANGED: 'api', CHATCOMPLETION_SOURCE_CHANGED: 'source' },
            eventSource: { emit: async () => {} },
            getChatCompletionModel: () => 'selected',
            cancelStatusCheck() {}, forceCharacterEditorTokenize() {}, updateFeatureSupportFlags() {},
            saveSettingsDebounced() {}, changeMainAPI() {}, startStatusLoading() {}, getStatusOpen: async () => {},
        });
        vm.runInContext(functions, state);
        return state;
    }

    test('real native connection functions preserve all generation settings when overrides are omitted', async () => {
        for (const source of ['custom', 'claude', 'makersuite']) {
            const context = nativeContext();
            const before = structuredClone(context.oai_settings);
            if (source === 'custom') await context.configureCustomChatCompletion({ url: 'https://test.invalid/v1', model: 'new' });
            else await context.configureProviderChatCompletion({ source, model: 'new' });
            for (const key of ['openai_max_context', 'openai_max_tokens', 'temp_openai', 'top_p_openai', 'prompts', 'prompt_order']) {
                assert.deepEqual(context.oai_settings[key], before[key], `${source}: ${key}`);
            }
            assert.equal(context.oai_settings.chat_completion_source, source);
        }
    });

    test('explicit legacy configuration still accepts budgets; invalid overrides are rejected', async () => {
        const context = nativeContext();
        await context.configureCustomChatCompletion({ url: 'https://test.invalid/v1', model: 'new', context: 32768, maxTokens: 4096 });
        assert.equal(context.oai_settings.openai_max_context, 32768);
        assert.equal(context.oai_settings.openai_max_tokens, 4096);
        await assert.rejects(context.configureProviderChatCompletion({ source: 'claude', model: 'new', context: -1 }), /positive/);
        assert.equal(context.oai_settings.openai_max_context, 32768);
    });

    test('capacity checks use only returned metadata for the selected model, never a guessed limit', () => {
        const context = nativeContext();
        context.model_list = [{ id: 'other', context_length: 1000 }, { id: 'selected' }];
        let limits = context.getChatCompletionModelLimits();
        assert.equal(limits.context, null); assert.equal(limits.tokens, null);
        const preset = { temperature: 0, top_p: 1, openai_max_context: 65536, openai_max_tokens: 4096 };
        assert.doesNotThrow(() => validateWorldPresetParameters(preset, limits));
        context.model_list[1] = { id: 'selected', context_length: 32768, top_provider: { max_completion_tokens: 2048 } };
        limits = context.getChatCompletionModelLimits();
        assert.throws(() => validateWorldPresetParameters(preset, limits), /32768/);
        assert.throws(() => validateWorldPresetParameters({ ...preset, openai_max_context: 32768 }, limits), /2048/);
        assert.equal(preset.openai_max_context, 65536, 'No silent clamping');
    });

    test('text model form has one connection-only scope; separate MVU limits remain', async () => {
        const controller = await fs.readFile(new URL('../../../native-extensions/nora-ui/model-controller.js', import.meta.url), 'utf8');
        const form = controller.slice(controller.indexOf('function openConfigForm'), controller.indexOf('async function save(event)'));
        assert.doesNotMatch(form, /name="(?:context|tokens)"/);
        for (const name of ['name', 'base', 'model', 'key']) assert.ok(form.includes(`name="${name}"`));
        const mvu = controller.slice(controller.indexOf('function openMvuConfigForm'), controller.indexOf('async function saveMvuConfig'));
        assert.match(mvu, /name="context"/); assert.match(mvu, /name="tokens"/);
        const css = await fs.readFile(new URL('../../../native-extensions/nora-ui/style.css', import.meta.url), 'utf8');
        assert.match(css, /\.nora-fixed-editor \.nora-sheet, \.nora-preset-modal \.nora-sheet \{ height: min\(680px, 84vh\)/);
        assert.doesNotMatch(css, /\.nora-preset-modal \.nora-sheet \{[^}]*width:/);
    });
});

// nora-preset-presentation.test.mjs
await describe("preset presentation", async () => {
    await import("./fixtures/nora-zh-locale.mjs");
    const { default: assert } = await import("node:assert/strict");
    const { default: test } = await import("node:test");
    const { createStPresetAdapter } = await import("../public/scripts/nora-adapters/st-preset-adapter.js");

    test('preset import does not apply; explicit apply keeps connections and filters unapproved scripts before events', async () => {
        const values = []; const names = {}; const selected = []; const saved = [];
        const settings = { bind_preset_to_connection: true, custom_url: 'unchanged', preset_settings_openai: '' };
        const manager = { getAllPresets: () => Object.keys(names), getSelectedPresetName: () => settings.preset_settings_openai,
            getPresetList: () => ({ presets: values, preset_names: names }), findPreset: name => names[name],
            savePreset: async (...args) => saved.push(args),
            selectPreset: async index => { selected.push(structuredClone(values[index])); assert.equal(settings.bind_preset_to_connection, false); settings.preset_settings_openai = Object.keys(names)[index]; } };
        const adapter = createStPresetAdapter(() => ({ getPresetManager: () => manager, chatCompletionSettings: settings }));
        const preset = { prompts: [{ identifier: 'main', content: 'Story instructions' }], prompt_order: [{ character_id: 100001, order: [] }],
            extensions: { tavern_helper: { scripts: [{ content: 'unsafe' }] }, custom: { preserved: true } }, custom_url: 'different' };
        await adapter.importPreset('Test preset', preset);
        assert.equal(saved[0][2].skipUpdate, true); assert.equal(selected.length, 0);
        assert.deepEqual(adapter.listPresets().items[0].preset, preset);
        await adapter.applyPreset('Test preset');
        assert.equal(selected[0].extensions.tavern_helper, undefined);
        assert.deepEqual(selected[0].extensions.custom, { preserved: true });
        assert.deepEqual(values[0], preset, 'Original stored preset remains intact');
        assert.equal(settings.bind_preset_to_connection, true); assert.equal(settings.custom_url, 'unchanged');
        await adapter.applyPreset('Test preset', { enableScripts: true });
        assert.deepEqual(selected[1].extensions.tavern_helper, preset.extensions.tavern_helper);
        await assert.rejects(adapter.importPreset('Test preset', preset), /同名/);
        await assert.rejects(adapter.importPreset('Bad', { description: 'A card, not a preset' }), /prompts/);
        await assert.rejects(adapter.importPreset('__proto__', preset), /有效/);
        manager.selectPreset = async () => { throw new Error('failure'); };
        await assert.rejects(adapter.applyPreset('Test preset'), /failure/);
        assert.deepEqual(values[0], preset); assert.equal(settings.bind_preset_to_connection, true);
    });
    const { describePreset } = await import("../../../native-extensions/nora-ui/preset-presentation.js");
    const { createLibraryController } = await import("../../../native-extensions/nora-ui/library-controller.js");

    const preset = { temperature: 0, top_p: 0.95, openai_max_tokens: 2000, openai_max_context: 32000,
        prompts: [{ identifier: 'a', name: 'First', content: 'A' }, { identifier: 'b', name: 'Second', content: 'B' }, { identifier: 'c', content: 'C' }],
        prompt_order: [{ character_id: 100000, order: [{ identifier: 'a', enabled: true }] },
            { character_id: 100001, order: [{ identifier: 'b', enabled: true }, { identifier: 'a', enabled: false }] }] };

    test('preview follows ST global order, preserves zero parameters, and does not mutate the preset', () => {
        const before = structuredClone(preset);
        const view = describePreset(preset);
        assert.deepEqual(view.rows.map(row => [row.identifier, row.enabled, row.listed]), [['b', true, true], ['a', false, true], ['c', false, false]]);
        assert.equal(view.parameters[0].value, 0);
        assert.equal(view.scripts, 0);
        assert.deepEqual(preset, before);
        for (const order of [[], [{ character_id: 100001, order: [] }], [{ character_id: 100000, order: [{ identifier: 'a', enabled: true }] }]]) {
            const missing = describePreset({ ...preset, prompt_order: order });
            assert.equal(missing.configured, false);
            assert.ok(missing.rows.every(row => row.enabled === null));
        }
    });

    test('script presence uses the existing canonical, legacy, folder and serialized-map normalizer', () => {
        const scripts = [{ type: 'folder', scripts: [{ type: 'script', id: 'a', content: 'code' }] }];
        for (const extensions of [{ tavern_helper: { scripts } }, { TavernHelper_scripts: scripts }, { tavern_helper: [['scripts', scripts]] }]) {
            assert.equal(describePreset({ extensions }).scripts, 1);
        }
        assert.equal(describePreset({ extensions: { tavern_helper: {}, TavernHelper_scripts: scripts } }).scripts, 0);
    });

    function ui() {
        const nodes = new Map();
        const node = selector => {
            if (!nodes.has(selector)) nodes.set(selector, { innerHTML: '', handlers: {}, value: '', checked: false,
                addEventListener(type, handler) { this.handlers[type] = handler; }, insertBefore() {} });
            return nodes.get(selector);
        };
        let content = ''; let generating = false; const calls = [];
        const items = [{ name: 'Alpha', preset }, { name: 'Beta', preset }];
        const controller = createLibraryController({
            presets: { listPresets: () => ({ items, selected: 'Alpha' }), applyPreset: async (...args) => calls.push(args),
                readPreset: name => ({ name, current: name === 'Alpha', preset, revision: '1', runtimeRevision: '1', toggleable: ['a', 'b', 'c'] }) },
            dialogs: { open: (_title, body) => { content = body; return {}; }, close() {}, setCloseGuard() {}, toast() {}, normalizeError: e => e.message, confirm: async () => true },
            operations: { isBusy: () => false, run: async (_key, fn) => fn() }, isGenerating: () => generating,
            select: selector => selector === '[data-scripts]' && !content.includes('data-scripts') ? null : node(selector),
            selectAll: (selector, root) => selector === '[data-preset]' ? [...root.innerHTML.matchAll(/data-preset="(\d+)"/g)].map(match => {
                const button = node(`row-${match[1]}`); button.dataset = { preset: match[1] }; return button;
            }) : [],
            escapeHtml: value => String(value).replaceAll('<', '&lt;'), refresh() {},
        });
        return { controller, node, calls, content: () => content, generating: value => { generating = value; } };
    }

    test('template search preserves query on return without implying a global active preset', async () => {
        const f = ui();
        await f.controller.openPresets();
        assert.doesNotMatch(f.node('[data-preset-results]').innerHTML, /aria-current="true"/);
        assert.doesNotMatch(f.node('[data-preset-results]').innerHTML, /聊天补全预设/);
        const search = f.node('[data-preset-search]');
        search.value = 'bEtA'; search.handlers.input({ currentTarget: search });
        assert.doesNotMatch(f.node('[data-preset-results]').innerHTML, /Alpha/);
        f.node('row-1').handlers.click();
        assert.match(f.content(), /nora-preset-footer/);
        assert.doesNotMatch(f.content(), /data-scripts/);
        assert.match(f.content(), /<details[^>]* open/);
        assert.ok(f.content().indexOf('nora-preset-footer') > f.content().indexOf('nora-preset-prompts'));
        await f.node('[data-back]').handlers.click();
        assert.match(f.content(), /value="bEtA"/);
        search.value = 'missing'; search.handlers.input({ currentTarget: search });
        assert.match(f.node('[data-preset-results]').innerHTML, /没有匹配/);
    });

    test('unchanged library templates cannot apply globally or execute scripts', async () => {
        const f = ui();
        await f.controller.openPresets(); f.node('row-1').handlers.click();
        const button = f.node('[data-apply]');
        f.generating(true); await button.handlers.click({ currentTarget: button });
        assert.equal(f.calls.length, 0);
        f.generating(false); await button.handlers.click({ currentTarget: button });
        assert.deepEqual(f.calls, []);
    });
});

// nora-default-story-prompt.test.mjs
await describe("default story prompt", async () => {
    const { default: assert } = await import("node:assert/strict");
    const { default: fs } = await import("node:fs");
    const { default: vm } = await import("node:vm");
    const { default: test } = await import("node:test");
    const { default: ts } = await import("typescript");
    const constants = await import("../public/scripts/constants.js");

    const readJson = relative => JSON.parse(fs.readFileSync(new URL(relative, import.meta.url), 'utf8'));
    const main = preset => preset.prompts.find(prompt => prompt.identifier === 'main').content;
    const packaged = main(readJson('../default/content/presets/openai/Default.json'));

    function initializer(file, name) {
        const source = fs.readFileSync(new URL(file, import.meta.url), 'utf8');
        const parsed = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
        const declaration = parsed.statements.filter(ts.isVariableStatement)
            .flatMap(node => [...node.declarationList.declarations])
            .find(node => node.name.getText(parsed) === name);
        assert.ok(declaration, name);
        return vm.runInNewContext(`(${declaration.initializer.getText(parsed)})`, { ...constants });
    }

    test('prompt manager and chat completion fallback use the packaged Chinese default exactly', () => {
        assert.ok(packaged.startsWith('# 角色\n'));
        assert.equal(main(initializer('../public/scripts/PromptManager.js', 'chatCompletionDefaultPrompts')), packaged);
        assert.equal(initializer('../public/scripts/openai.js', 'default_main_prompt'), packaged);
    });

    test('new user and text-completion defaults agree with the same story prompt', () => {
        const settings = readJson('../default/content/settings.json');
        assert.equal(main(settings.oai_settings), packaged);
        assert.equal(settings.power_user.sysprompt.content, packaged);
        assert.equal(readJson('../default/content/presets/sysprompt/Neutral - Chat.json').content, packaged);
    });
});

// nora-generation-defaults.test.mjs
await describe("generation defaults", async () => {
    const { default: test } = await import("node:test");
    const { default: assert } = await import("node:assert/strict");
    const { default: fs } = await import("node:fs/promises");
    const { default: ts } = await import("typescript");
    const { createWorldPreset } = await import("../public/scripts/nora-worlds/world-preset.js");
    const { initializeHeadlessMvuSettings } = await import("../../../native-extensions/nora-mvu/runtime.js");

    test('fresh settings, built-in Default and native fallback agree on 30000 / 4000', async () => {
        const settings = JSON.parse(await fs.readFile(new URL('../default/content/settings.json', import.meta.url)));
        const preset = JSON.parse(await fs.readFile(new URL('../default/content/presets/openai/Default.json', import.meta.url)));
        const source = await fs.readFile(new URL('../public/scripts/openai.js', import.meta.url), 'utf8');
        const ast = ts.createSourceFile('openai.js', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
        const defaults = ast.statements.filter(ts.isVariableStatement).flatMap(node => [...node.declarationList.declarations])
            .find(node => node.name.getText(ast) === 'default_settings').initializer;
        const scalar = key => Number(defaults.properties.find(node => node.name?.getText(ast) === key).initializer.getText(ast));
        for (const [key, expected] of [['openai_max_context', 30000], ['openai_max_tokens', 4000]]) {
            assert.equal(settings.oai_settings[key], expected);
            assert.equal(preset[key], expected);
            assert.equal(scalar(key), expected);
            assert.equal(createWorldPreset('Default', preset).preset[key], expected);
        }
    });

    test('new MVU settings use defaults, existing limits remain explicit even without a version marker', () => {
        const fresh = initializeHeadlessMvuSettings({ extensionSettings: {} });
        assert.equal(fresh['额外模型解析配置']['最大上下文token数'], 30000);
        assert.equal(fresh['额外模型解析配置']['最大回复token数'], 4000);
        for (const marker of [undefined, { settingsVersion: 5 }]) {
            const settings = initializeHeadlessMvuSettings({ extensionSettings: {
                nora_mvu: marker,
                mvu_settings: { '额外模型解析配置': { '最大上下文token数': 64000, '最大回复token数': 20000 } },
            } });
            assert.equal(settings['额外模型解析配置']['最大上下文token数'], 64000);
            assert.equal(settings['额外模型解析配置']['最大回复token数'], 20000);
        }
    });

    test('importing a custom preset never replaces its own budget with new defaults', () => {
        const original = { prompts: [], prompt_order: [{ character_id: 100001, order: [] }], openai_max_context: 65536, openai_max_tokens: 8192 };
        const result = createWorldPreset('Custom', original);
        assert.equal(result.preset.openai_max_context, 65536);
        assert.equal(result.preset.openai_max_tokens, 8192);
    });
});
