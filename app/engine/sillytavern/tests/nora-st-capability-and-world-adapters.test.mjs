import { describe } from 'node:test';

// Await each domain block so its hooks and global fixtures finish before the next.

// nora-st-capability-adapter.test.mjs
await describe("st capability adapter", async () => {
    /* global globalThis */

    const { default: assert } = await import("node:assert/strict");
    const { default: test } = await import("node:test");

    const { createStCardAdapter } = await import("../public/scripts/nora-adapters/st-card-adapter.js");
    const { createWorldHelperIdentity } = await import("../public/scripts/nora-worlds/world-helper-identity.js");

    const HELPER_EXTENSION = 'third-party/JS-Slash-Runner';
    const PROMPT_TEMPLATE_EXTENSION = 'third-party/ST-Prompt-Template';

    test('World authorization survives a card binding change but is not inherited by a new World', async () => {
        const card = characterWithCapabilities();
        let worlds = [{ world_id: 'world-a', name: 'Same', runtime_card: { binding: { avatar: card.avatar } } }];
        const identity = createWorldHelperIdentity();
        identity.configure(() => worlds);
        const context = runtimeContext(card, { helperAllowed: false });
        const adapter = createStCardAdapter(() => context, { saveUiSettings() {}, helperIdentity: identity });
        await adapter.enableCharacterCapabilities(card);
        assert.deepEqual(context.extensionSettings.tavern_helper.script.enabled.characters, ['nora-world:world-a']);
        card.avatar = 'replacement-file.png';
        worlds[0].runtime_card.binding.avatar = card.avatar;
        assert.equal(adapter.characterCapabilities(card).helperAllowed, true);
        worlds = [{ ...worlds[0], world_id: 'world-b' }];
        assert.equal(adapter.characterCapabilities(card).helperAllowed, false);
    });

    test('authorizing one World does not authorize another World made from the same named card', async () => {
        const first = { ...characterWithCapabilities(), avatar: 'same--nora-first.png' };
        const second = { ...characterWithCapabilities(), avatar: 'same--nora-second.png' };
        const context = runtimeContext(first, { helperAllowed: false });
        context.characters.push(second);
        const adapter = createStCardAdapter(() => context, { saveUiSettings() {} });
        await adapter.enableCharacterCapabilities(first);
        context.characterId = 1;
        assert.equal(adapter.characterCapabilities(first).helperAllowed, true);
        assert.equal(adapter.characterCapabilities(second).helperAllowed, false);
        assert.equal(adapter.characterCapabilities(second).helperPrompted, false);
        first.name = 'Renamed first World';
        assert.equal(adapter.characterCapabilities(first).helperAllowed, true);
    });

    test('explicit World targeting wins over the active page for consent and readiness', async () => {
        const card = characterWithCapabilities(), context = runtimeContext(card, { helperAllowed: false });
        const identity = createWorldHelperIdentity();
        identity.configure(() => ['a', 'b'].map(world_id => ({ world_id, runtime_card: { binding: { avatar: card.avatar } } })));
        context.chatMetadata = { nora_world: { id: 'b' } };
        const adapter = createStCardAdapter(() => context, { saveUiSettings() {}, helperIdentity: identity });
        await adapter.enableCharacterCapabilities(card, { worldId: 'a' });
        assert.equal(adapter.characterCapabilities(card).helperAllowed, false);
        assert.equal(adapter.characterCapabilities(card, { worldId: 'a' }).helperAllowed, true);
        await adapter.ensureCharacterCapability(card, 'tavern_helper', { worldId: 'a' });
        await assert.rejects(adapter.ensureCharacterCapability(card, 'tavern_helper'), { code: 'NORA_TAVERN_HELPER_NOT_AUTHORIZED' });
        await assert.rejects(adapter.enableCharacterCapabilities(card, { worldId: 'deleted' }), { code: 'NORA_HELPER_WORLD_UNRESOLVED' });
        assert.deepEqual(context.extensionSettings.tavern_helper.script.enabled.characters, ['nora-world:a']);
    });

    function runtimeContext(character, { active = ['regex', HELPER_EXTENSION], regexAllowed = true, helperAllowed = true } = {}) {
        return {
            characters: [character],
            characterId: 0,
            extensionSettings: {
                tavern_helper: {
                    script: {
                        enabled: { global: true, presets: [], characters: helperAllowed ? [character.avatar] : [] },
                        popuped: { presets: [], characters: [] },
                    },
                },
            },
            accountStorage: { getItem: () => null, setItem() {} },
            regex: {
                isCharacterAllowed: () => regexAllowed,
                allowCharacter() {},
            },
            getActiveExtensionNames: () => [...active],
            activateExtensionNames: async names => names,
            loadWorldInfo: async () => null,
        };
    }

    function characterWithCapabilities() {
        return {
            name: '测试角色',
            avatar: '测试角色.png',
            data: {
                character_book: { entries: [{ comment: '[initvar]', content: '{}' }] },
                extensions: {
                    regex_scripts: [{ scriptName: '显示规则' }],
                    tavern_helper: {
                        scripts: [{
                            type: 'script',
                            name: 'MVU Runtime',
                            enabled: true,
                            content: 'await import(\'https://testingcf.jsdelivr.net/gh/MagicalAstrogy/MagVarUpdate/artifact/bundle.js\')',
                        }],
                    },
                },
            },
        };
    }

    test('proves Regex readiness from extension activation, scripts and character authorization', async () => {
        const character = characterWithCapabilities();
        const context = runtimeContext(character);
        const adapter = createStCardAdapter(() => context, { saveUiSettings() {} });

        assert.deepEqual(await adapter.ensureCharacterCapability(character, 'regex'), {
            engine: 'sillytavern',
            extension: 'regex',
            extension_active: true,
            script_count: 1,
            character_allowed: true,
        });
    });

    test('loads Prompt Template only for cards that declare EJS-compatible content', async (t) => {
        const previous = globalThis.EjsTemplate;
        t.after(() => {
            if (previous === undefined) delete globalThis.EjsTemplate;
            else globalThis.EjsTemplate = previous;
        });
        const character = {
            name: '模板角色',
            avatar: 'template.png',
            data: { first_mes: '<%= getvar("opening") %>', extensions: {} },
        };
        const active = new Set();
        const activations = [];
        const context = runtimeContext(character, { active: [] });
        context.activateExtensionNames = async names => {
            activations.push([...names]);
            names.forEach(name => active.add(name));
            globalThis.EjsTemplate = { evalTemplate() {} };
            return names;
        };
        context.getActiveExtensionNames = () => [...active];
        const adapter = createStCardAdapter(() => context, { saveUiSettings() {} });

        const inspection = adapter.characterCapabilities(character);
        assert.equal(inspection.promptTemplateDeclared, true);
        assert.deepEqual(inspection.promptTemplateReasons, ['ejs-syntax']);
        const evidence = await adapter.ensureCharacterCapability(character, 'prompt_template');
        assert.deepEqual(activations, [[PROMPT_TEMPLATE_EXTENSION]]);
        assert.equal(evidence.api, 'EjsTemplate.evalTemplate');
    });

    test('does not declare Prompt Template for an ordinary roleplay card', () => {
        const character = { name: '普通角色', avatar: 'plain.png', data: { first_mes: '你好。', extensions: {} } };
        const adapter = createStCardAdapter(() => runtimeContext(character), { saveUiSettings() {} });
        const inspection = adapter.characterCapabilities(character);
        assert.equal(inspection.promptTemplateDeclared, false);
        assert.equal(inspection.extensions.includes(PROMPT_TEMPLATE_EXTENSION), false);
    });

    test('activates Regex on demand before reporting the capability ready', async () => {
        const character = characterWithCapabilities();
        const active = new Set();
        const activations = [];
        const context = runtimeContext(character, { active: [] });
        context.getActiveExtensionNames = () => [...active];
        context.activateExtensionNames = async (names) => {
            activations.push([...names]);
            names.forEach(name => active.add(name));
            return names;
        };
        const adapter = createStCardAdapter(() => context, { saveUiSettings() {} });

        const evidence = await adapter.ensureCharacterCapability(character, 'regex');

        assert.deepEqual(activations, [['regex']]);
        assert.equal(evidence.extension_active, true);
    });

    test('proves Tavern Helper readiness from Runner activation, scripts and character authorization', async () => {
        const character = characterWithCapabilities();
        const context = runtimeContext(character);
        const adapter = createStCardAdapter(() => context, { saveUiSettings() {} });

        assert.deepEqual(await adapter.ensureCharacterCapability(character, 'tavern_helper'), {
            engine: 'sillytavern',
            extension: HELPER_EXTENSION,
            extension_active: true,
            script_count: 1,
            character_allowed: true,
        });
    });

    test('notifies the Nora action Adapter after Tavern Helper activation', async (t) => {
        const previous = globalThis.__NORA_TAVERN_HELPER_READY__;
        t.after(() => {
            if (previous === undefined) delete globalThis.__NORA_TAVERN_HELPER_READY__;
            else globalThis.__NORA_TAVERN_HELPER_READY__ = previous;
        });
        let notifications = 0;
        globalThis.__NORA_TAVERN_HELPER_READY__ = () => { notifications += 1; return true; };
        const character = characterWithCapabilities();
        const context = runtimeContext(character);
        const adapter = createStCardAdapter(() => context, { saveUiSettings() {} });

        await adapter.ensureCharacterCapability(character, 'tavern_helper');

        assert.equal(notifications, 1);
    });

    test('proves embedded MVU readiness only when its public variable-data interface is visible', async (t) => {
        const previousMvu = globalThis.Mvu;
        t.after(() => {
            if (previousMvu === undefined) delete globalThis.Mvu;
            else globalThis.Mvu = previousMvu;
        });
        globalThis.Mvu = { getMvuData: () => ({ stat_data: {}, schema: {} }) };
        const character = characterWithCapabilities();
        const context = runtimeContext(character);
        const adapter = createStCardAdapter(() => context, { saveUiSettings() {} });

        assert.deepEqual(await adapter.ensureCharacterCapability(character, 'mvu'), {
            engine: 'sillytavern',
            runtime_source: 'embedded',
            helper_active: true,
            api: 'getMvuData',
            api_visible: true,
            runtime_ready: true,
            data_initialized: true,
            update_protocol: 'initialization-only',
            split_model_supported: false,
            update_operational: null,
            update_entry_count: 0,
            inspection_reasons: ['initvar', 'embedded-runtime'],
        });
    });

    test('accepts an initialized legacy MVU card that does not publish a Zod schema', async (t) => {
        const previousMvu = globalThis.Mvu;
        t.after(() => {
            if (previousMvu === undefined) delete globalThis.Mvu;
            else globalThis.Mvu = previousMvu;
        });
        globalThis.Mvu = { getMvuData: () => ({ stat_data: { day: 1 } }) };
        const character = characterWithCapabilities();
        const context = runtimeContext(character);
        const adapter = createStCardAdapter(() => context, { saveUiSettings() {} });

        const evidence = await adapter.ensureCharacterCapability(character, 'mvu');

        assert.equal(evidence.data_initialized, true);
        assert.equal(evidence.api_visible, true);
    });

    test('does not declare MVU ready when its variable snapshot is still missing', async (t) => {
        const previousMvu = globalThis.Mvu;
        t.after(() => {
            if (previousMvu === undefined) delete globalThis.Mvu;
            else globalThis.Mvu = previousMvu;
        });
        globalThis.Mvu = { getMvuData() {} };
        const character = characterWithCapabilities();
        const context = runtimeContext(character);
        const adapter = createStCardAdapter(() => context, { saveUiSettings() {} });

        await assert.rejects(
            adapter.ensureCharacterCapability(character, 'mvu'),
            error => error?.code === 'NORA_MVU_INITVAR_UNAVAILABLE',
        );
    });

    test('asks MVU itself to initialize the active chat before declaring readiness', async (t) => {
        const previousMvu = globalThis.Mvu;
        t.after(() => {
            if (previousMvu === undefined) delete globalThis.Mvu;
            else globalThis.Mvu = previousMvu;
        });
        let variables;
        let initializationCalls = 0;
        globalThis.Mvu = {
            getMvuData: () => variables,
            async ensureCurrentChatInitialized() {
                initializationCalls += 1;
                variables = { stat_data: { day: 1 }, schema: {} };
                return true;
            },
        };
        const character = characterWithCapabilities();
        const context = runtimeContext(character);
        const adapter = createStCardAdapter(() => context, { saveUiSettings() {} });

        const evidence = await adapter.ensureCharacterCapability(character, 'mvu');

        assert.equal(initializationCalls, 1);
        assert.equal(evidence.data_initialized, true);
    });

    test('returns a stable error code when a declared capability is not authorized', async () => {
        const character = characterWithCapabilities();
        const context = runtimeContext(character, { regexAllowed: false });
        const adapter = createStCardAdapter(() => context, { saveUiSettings() {} });

        await assert.rejects(
            adapter.ensureCharacterCapability(character, 'regex'),
            error => error?.code === 'NORA_REGEX_NOT_AUTHORIZED' && error?.retryable === true,
        );
    });

    test('activates only the extension dependencies of the capability being checked', async (t) => {
        const previousEnsure = globalThis.__NORA_ENSURE_MVU_READY__;
        t.after(() => {
            if (previousEnsure === undefined) delete globalThis.__NORA_ENSURE_MVU_READY__;
            else globalThis.__NORA_ENSURE_MVU_READY__ = previousEnsure;
        });
        globalThis.__NORA_ENSURE_MVU_READY__ = async () => ({
            getMvuData: () => ({ stat_data: {}, schema: {} }),
        });
        const character = {
            name: '管理型 MVU 角色',
            avatar: 'managed-mvu.png',
            data: {
                character_book: { entries: [{ comment: '[initvar]', content: '{}' }] },
                extensions: { tavern_helper: { scripts: [] } },
            },
        };
        const active = new Set(['regex']);
        const activations = [];
        const context = runtimeContext(character, { active: [] });
        context.getActiveExtensionNames = () => [...active];
        context.activateExtensionNames = async (names) => {
            activations.push([...names]);
            names.forEach(name => active.add(name));
            return names;
        };
        const adapter = createStCardAdapter(() => context, { saveUiSettings() {} });

        await adapter.ensureCharacterCapability(character, 'tavern_helper');
        await adapter.ensureCharacterCapability(character, 'mvu');

        assert.deepEqual(activations, [
            [HELPER_EXTENSION],
            ['third-party/nora-mvu'],
        ]);
    });

    test('rerenders only while the requested Runtime Card is still active', async () => {
        const character = characterWithCapabilities();
        const context = runtimeContext(character);
        let refreshes = 0;
        context.refreshCurrentChatDisplay = async () => { refreshes += 1; };
        const adapter = createStCardAdapter(() => context, { saveUiSettings() {} });

        assert.equal(await adapter.rerenderCharacterChat(character.avatar), true);
        assert.equal(await adapter.rerenderCharacterChat('another-world.png'), false);
        assert.equal(refreshes, 1);
    });

    test('saves a card persona without hydrating the hidden ST persona UI', async () => {
        const calls = [];
        const context = runtimeContext(characterWithCapabilities());
        context.setUserName = (name, options) => calls.push(['name', name, options]);
        context.updatePersonaDescription = async (description, options) => calls.push(['description', description, options]);
        const adapter = createStCardAdapter(() => context, { saveUiSettings() {} });

        await adapter.savePersona({ name: 'Nora', description: 'Traveler' });

        assert.deepEqual(calls, [
            ['name', 'Nora', { toastPersonaNameChange: false }],
            ['description', 'Traveler', { syncUi: false }],
        ]);
    });
});

// nora-st-world-adapter.test.mjs
await describe("st world adapter", async () => {
    const { default: assert } = await import("node:assert/strict");
    const { default: test } = await import("node:test");

    const { createStWorldAdapter } = await import("../public/scripts/nora-adapters/st-world-adapter.js");

    test('hydrates a complete snapshot card into the ST runtime without scanning the card library', () => {
        const runtime = {
            characters: [{ avatar: 'one.png', name: 'Stale', data: { description: 'old' } }],
            selectCharacterById() {},
            updateChatMetadata() {},
            saveMetadata() {},
        };
        const adapter = createStWorldAdapter(() => runtime);

        assert.equal(adapter.ensureCharacter({ avatar: 'one.png', name: 'One', data: { description: 'fresh' } }), 0);
        assert.deepEqual(runtime.characters, [{ avatar: 'one.png', name: 'One', data: { description: 'fresh' } }]);

        assert.equal(adapter.ensureCharacter({ avatar: 'two.png', name: 'Two', data: {} }), 1);
        assert.equal(runtime.characters[1].avatar, 'two.png');
    });

    test('World-owned context is injected once and cleared on ordinary World activation and close', async () => {
        const prompts = [];
        const runtime = { characters: [], chat: [], chatMetadata: {}, powerUserSettings: {},
            selectCharacterById() {}, updateChatMetadata() {}, saveMetadata() {},
            async activateNoraWorldSnapshot() {}, async closeCurrentChat() {},
            setExtensionPrompt(...args) { prompts.push(args); } };
        const adapter = createStWorldAdapter(() => runtime);
        const context = { schema_version: 1, characters: [], relationships: [], player: { profile: {}, persistent_status: {} }, author_note: 'isolate-world', language: 'en' };
        await adapter.activateSnapshot(0, { plan: { story_context: context } });
        assert.match(prompts.at(-1)[1], /isolate-world/);
        await adapter.activateSnapshot(1, { plan: {} });
        assert.equal(prompts.at(-1)[1], '');
        adapter.applyStoryContext(context);
        await adapter.closeChat();
        assert.equal(prompts.at(-1)[1], '');
    });

    test('saves the World persona without hydrating the hidden ST persona UI', async () => {
        const calls = [];
        const runtime = {
            characters: [],
            characterId: null,
            chatId: '',
            chat: [],
            chatMetadata: {},
            powerUserSettings: { persona_description: '' },
            name1: '',
            selectCharacterById() {},
            updateChatMetadata() {},
            saveMetadata() {},
            setUserName(name, options) { calls.push(['name', name, options]); },
            async updatePersonaDescription(description, options) { calls.push(['description', description, options]); },
        };
        const adapter = createStWorldAdapter(() => runtime);

        await adapter.savePersona({ name: 'Nora', description: 'Traveler' });

        assert.deepEqual(calls, [
            ['name', 'Nora', { toastPersonaNameChange: false }],
            ['description', 'Traveler', { syncUi: false }],
        ]);
        calls.length = 0;
        await adapter.savePersona({ name: '  ', description: '' });
        assert.deepEqual(calls, [
            ['name', '玩家', { toastPersonaNameChange: false }],
            ['description', '', { syncUi: false }],
        ], 'post-activation synchronization must not undo the default player identity');
    });

    test('delegates aggregate activation to one native snapshot transaction', async () => {
        const calls = [];
        const runtime = {
            characters: [{ avatar: 'one.png' }], characterId: null, chatId: '', chat: [], chatMetadata: {},
            powerUserSettings: { persona_description: '' }, name1: '',
            selectCharacterById() {}, updateChatMetadata() {}, saveMetadata() {},
            async activateNoraWorldSnapshot(characterId, snapshot) {
                calls.push({ characterId, snapshot });
            },
        };
        const adapter = createStWorldAdapter(() => runtime);
        const snapshot = { schema: 'nora-world-snapshot/v1', revision: 'one' };
        await adapter.activateSnapshot(0, snapshot);
        assert.deepEqual(calls, [{ characterId: 0, snapshot }]);
    });
});
