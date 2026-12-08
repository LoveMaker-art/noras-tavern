import { describe } from 'node:test';

// Await each domain block so its hooks and global fixtures finish before the next.

// nora-world-readonly.test.mjs
await describe("world readonly", async () => {
    const { default: assert } = await import("node:assert/strict");
    const { default: crypto } = await import("node:crypto");
    const { default: fs } = await import("node:fs");
    const { default: os } = await import("node:os");
    const { default: path } = await import("node:path");
    const { default: test } = await import("node:test");
    const { createNoraWorldCore } = await import("../src/nora-world-core/index.js");
    const { documentFileName } = await import("../src/nora-world-core/atomic-json.js");
    const { WorldStore } = await import("../src/nora-world-core/store.js");

    function fixture(t) {
        const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'nora-world-readonly-'));
        t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
        const root = path.join(parent, 'core');
        const store = new WorldStore({ root });
        function write(world, name = documentFileName(world.world_id)) {
            const directory = path.join(root, 'worlds'); fs.mkdirSync(directory, { recursive: true });
            fs.writeFileSync(path.join(directory, name), typeof world === 'string' ? world : JSON.stringify(world));
        }
        return { parent, root, store, write };
    }

    function world(id = 'world:read-only', overrides = {}) {
        return { schema_version: 2, world_id: id, revision: 1, name: id, persona: { name: '', description: '' },
            lifecycle: { status: 'READY', error: null }, source: { type: 'manual', sha256: '', original_name: '', format: '' },
            runtime_card: { resource_id: `resource:${id}`, engine: 'sillytavern', binding: { avatar: `${id.replace(':', '-')}.png` }, ownership: 'owned' },
            sessions: { default_session_id: `session:${id}`, items: [{ session_id: `session:${id}`, engine: 'sillytavern',
                binding: { chat_id: `chat-${id}` }, opening_state: 'empty' }] },
            knowledge: [], capabilities: { declared: [], status: 'READY', items: {} },
            created_at: '2026-10-21T00:00:00.000Z', updated_at: '2026-10-21T00:00:00.000Z', ...overrides };
    }

    function snapshot(root) {
        const result = {};
        function visit(directory) {
            for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
                const target = path.join(directory, entry.name), relative = path.relative(root, target);
                if (entry.isDirectory()) { result[relative] = 'directory'; visit(target); }
                else result[relative] = [fs.statSync(target).mtimeMs, crypto.createHash('sha256').update(fs.readFileSync(target)).digest('hex')];
            }
        }
        visit(root); return result;
    }

    test('cold read returns no worlds without creating storage, journals, quarantine or writer state', async t => {
        const f = fixture(t), before = snapshot(f.parent);
        const core = createNoraWorldCore({ root: f.root, materializer: { materialize: () => assert.fail('read must not materialize') } });
        assert.deepEqual(await core.inspectWorlds(), []);
        assert.deepEqual(await f.store.inspectList(), []);
        assert.deepEqual(snapshot(f.parent), before);
    });

    test('read-only snapshots remain fresh and immutable without priming or replacing the writer cache', async t => {
        const f = fixture(t), first = world(); f.write(first);
        const before = snapshot(f.parent);
        const observed = await f.store.inspectList();
        observed[0].name = 'caller mutation';
        assert.equal((await f.store.inspectList())[0].name, first.name);
        assert.deepEqual(snapshot(f.parent), before);
        f.write({ ...first, name: 'external revision', revision: 2 });
        assert.equal((await f.store.list())[0].name, 'external revision', 'cold inspection must not set writer loaded/cache state');
        f.write({ ...first, name: 'newer external revision', revision: 3 });
        assert.equal((await f.store.inspectList())[0].name, 'newer external revision');
        assert.equal((await f.store.list())[0].name, 'external revision', 'inspection must not replace the already-loaded writer cache');
    });

    test('corrupt manifests fail read-only in place and retain the existing writer quarantine behavior', async t => {
        const f = fixture(t); f.write('{broken', 'broken.json');
        const before = snapshot(f.parent);
        await assert.rejects(f.store.inspectList(), { code: 'NORA_WORLD_STORAGE_CORRUPT' });
        assert.deepEqual(snapshot(f.parent), before);
        assert.deepEqual(await f.store.list(), []);
        assert.equal(fs.existsSync(path.join(f.root, 'worlds/broken.json')), false);
        assert.equal(fs.readdirSync(path.join(f.root, 'quarantine/worlds')).length, 1);
    });

    for (const kind of ['world identity', 'import operation', 'resource definition']) {
        test(`read-only snapshot rejects duplicate ${kind} without isolating or dropping either source`, async t => {
            const f = fixture(t), first = world('world:first');
            const second = world('world:second');
            if (kind === 'world identity') second.world_id = first.world_id;
            if (kind === 'import operation') {
                first.source = second.source = { ...first.source, import_operation_id: 'operation:shared', import_command_digest: 'a'.repeat(64) };
            }
            if (kind === 'resource definition') second.runtime_card.resource_id = first.runtime_card.resource_id;
            f.write(first, 'first.json'); f.write(second, 'second.json');
            const before = snapshot(f.parent);
            await assert.rejects(f.store.inspectList(), { code: 'NORA_WORLD_STORAGE_CORRUPT' });
            assert.deepEqual(snapshot(f.parent), before);
        });
    }

    test('read-only directory and file access errors stay explicit and never create replacement storage', async t => {
        const f = fixture(t); f.write(world());
        const denied = new WorldStore({ root: f.root, fileSystem: { readdir: async () => { throw Object.assign(new Error('fixture permission denied'), { code: 'EACCES' }); } } });
        const before = snapshot(f.parent);
        await assert.rejects(denied.inspectList(), { code: 'NORA_WORLD_STORAGE_UNREADABLE' });
        assert.deepEqual(snapshot(f.parent), before);
        const obstruction = path.join(f.parent, 'not-a-directory');
        fs.writeFileSync(obstruction, 'preserve this file');
        // Windows reports ENOENT rather than ENOTDIR below a regular file.
        const blocked = new WorldStore({ root: path.join(obstruction, 'core'), fileSystem: {
            ...fs.promises,
            readdir: async () => { throw Object.assign(new Error('fixture missing path'), { code: 'ENOENT' }); },
        } });
        const obstructedBefore = snapshot(f.parent);
        await assert.rejects(blocked.inspectList(), { code: 'NORA_WORLD_STORAGE_UNREADABLE' });
        assert.deepEqual(snapshot(f.parent), obstructedBefore);
    });
});

// nora-world-ui-boundary.test.mjs
await describe("world ui boundary", async () => {
    await import("./helpers/nora-locale-fixture.mjs");
    const { default: assert } = await import("node:assert/strict");
    const { default: fs } = await import("node:fs");
    const { default: path } = await import("node:path");
    const { default: test } = await import("node:test");

    const { createWorldCoreRuntime } = await import("../public/scripts/nora-worlds/world-core-runtime.js");

    function deferred() {
        let resolve;
        const promise = new Promise(accept => { resolve = accept; });
        return { promise, resolve };
    }

    function manifest(overrides = {}) {
        return {
            world_id: 'world:one',
            revision: 1,
            name: 'One',
            persona: { name: '', description: '' },
            lifecycle: { status: 'READY', error: null },
            runtime_card: { binding: { avatar: 'one.png' } },
            sessions: {
                default_session_id: 'session:one',
                items: [{ session_id: 'session:one', binding: { avatar: 'one.png', chat_id: 'chat-one' }, opening_state: 'empty' }],
            },
            capabilities: { declared: ['mvu'], status: 'PENDING', items: { mvu: { status: 'PENDING' } } },
            ...overrides,
        };
    }

    test('authoritative World list is available before pending import recovery settles', async () => {
        const recovery = deferred();
        const recovered = manifest({ world_id: 'world:recovered', name: 'Recovered' });
        let worlds = [manifest()];
        let listCalls = 0;
        const states = [];
        const runtime = createWorldCoreRuntime({
            read: () => ({ characters: [], activeCharacter: null, metadata: {}, chatId: '' }),
        }, {
            client: {
                pendingCreation: () => ({ idempotencyKey: 'browser:pending', operationId: 'operation:pending' }),
                resumePendingCreation: async () => recovery.promise,
                list: async () => {
                    listCalls += 1;
                    return worlds;
                },
                prepareSnapshot: async () => { throw new Error('not used'); },
            },
            refreshCharacters: async () => {},
        });
        runtime.subscribe(state => states.push(state.operation.status));

        const listed = await runtime.refresh();
        assert.deepEqual(listed.map(world => world.id), ['world:one']);
        assert.equal(runtime.status().operation.status, 'RUNNING');
        assert.equal(listCalls, 1);

        worlds = [manifest(), recovered];
        recovery.resolve({ operation: { operation_id: 'operation:pending' }, world: recovered });
        await new Promise(resolve => setImmediate(resolve));
        await new Promise(resolve => setImmediate(resolve));

        assert.deepEqual(runtime.list().map(world => world.id), ['world:one', 'world:recovered']);
        assert.equal(runtime.status().operation.status, 'COMPLETED');
        assert.ok(states.includes('RUNNING'));
        assert.ok(states.includes('COMPLETED'));
    });

    test('product World read model trusts the authoritative lifecycle without requiring a preloaded card library', async () => {
        const runtime = createWorldCoreRuntime({
            read: () => ({ characters: [], activeCharacter: null, metadata: {}, chatId: '' }),
        }, {
            client: {
                list: async () => [manifest()],
                prepareSnapshot: async () => { throw new Error('not used'); },
            },
        });
        await runtime.refresh();
        const [world] = runtime.list();

        assert.equal(world.id, 'world:one');
        assert.equal(world.available, true);
        assert.equal(world.openingState, 'empty');
        assert.equal(world.meta, '世界 · 增强能力加载中');
        for (const privateField of ['character', 'characterId', 'characterAvatar', 'chatId', 'chatName', 'manifest']) {
            assert.equal(Object.hasOwn(world, privateField), false, `${privateField} leaked through the product World model`);
        }
    });

    test('repair and delete stay behind the World Runtime interface and refresh the authoritative list', async () => {
        let worlds = [manifest({ lifecycle: { status: 'FAILED', error: { code: 'NORA_WORLD_NEEDS_REPAIR' } } })];
        const calls = [];
        const runtime = createWorldCoreRuntime({
            read: () => ({ characters: [{ avatar: 'one.png' }], activeCharacter: null, metadata: {}, chatId: '' }),
        }, {
            client: {
                list: async () => worlds,
                prepareSnapshot: async () => { throw new Error('not used'); },
                async repairWorld(worldId, options) {
                    calls.push({ kind: 'repair', worldId, options });
                    worlds = [manifest()];
                    return { world: worlds[0], operation: { operation_id: 'operation:repair', status: 'COMPLETED' } };
                },
                async deleteWorld(worldId, options) {
                    calls.push({ kind: 'delete', worldId, options });
                    worlds = [];
                    return { world: manifest({ lifecycle: { status: 'DELETED', error: null } }), operation: { operation_id: 'operation:delete', status: 'COMPLETED' } };
                },
            },
            refreshCharacters: async () => {},
        });

        await runtime.refresh();
        const repaired = await runtime.repair('world:one', { idempotencyKey: 'repair:one' });
        assert.equal(repaired.available, true);
        await runtime.remove('world:one', { idempotencyKey: 'delete:one', expectedPlan: 'a'.repeat(64) });
        assert.deepEqual(runtime.list(), []);
        assert.deepEqual(calls, [
            { kind: 'repair', worldId: 'world:one', options: { idempotencyKey: 'repair:one' } },
            { kind: 'delete', worldId: 'world:one', options: { idempotencyKey: 'delete:one', expectedPlan: 'a'.repeat(64) } },
        ]);
    });

    test('World Runtime activation owns the complete snapshot transaction', async () => {
        const calls = [];
        const pending = manifest({
            capabilities: {
                declared: ['prompt_template'],
                status: 'PENDING',
                items: { prompt_template: { status: 'PENDING' } },
            },
        });
        const ready = structuredClone(pending);
        ready.capabilities.status = 'READY';
        ready.capabilities.items.prompt_template.status = 'READY';
        const runtimeState = {
            characters: [{ avatar: 'one.png', data: { first_mes: '<%= getvar("opening") %>' } }],
            activeCharacter: null,
            metadata: {},
            chatId: '',
        };
        const runtime = createWorldCoreRuntime({ read: () => runtimeState }, {
            client: {
                list: async () => [pending],
                beginCapabilityAttempt: async () => ({ attempt: { attempt_id: 'attempt:prompt' } }),
                settleCapabilityAttempt: async () => ({ world: ready }),
                prepareSnapshot: async () => {
                    calls.push('snapshot');
                    return { plan: { world_id: 'world:one' }, character: runtimeState.characters[0], worldbooks: [] };
                },
            },
            executeSnapshot: async (_snapshot, _runtime, options) => {
                assert.equal(typeof options.measure, 'function');
                assert.equal('beforeRender' in options, false);
                calls.push('render');
            },
        });

        await runtime.refresh();
        await runtime.activate('world:one');

        assert.deepEqual(calls, ['snapshot', 'render']);
    });

    test('adding lore updates the authoritative manifest and current ST runtime book', async () => {
        let current = manifest();
        const calls = [];
        const runtime = createWorldCoreRuntime({
            read: () => ({
                characters: [{ avatar: 'one.png', data: { extensions: {} } }],
                activeCharacter: { avatar: 'one.png' },
                metadata: { nora_world: { id: 'world:one' }, nora_session: { id: 'session:one' } },
                chatId: 'chat-one',
            }),
            async applyWorldbook(name, book) { calls.push({ name, book }); },
        }, {
            client: {
                list: async () => [current],
                prepareSnapshot: async () => { throw new Error('not used'); },
                async addWorldSetting(worldId, setting, options) {
                    assert.equal(worldId, 'world:one');
                    assert.equal(setting.content, '始终下雨。');
                    assert.equal(options.expectedRevision, 1);
                    current = { ...current, revision: 2 };
                    return {
                        world: current,
                        resource: { binding: { name: 'One 自建设定' } },
                        entry_id: '0',
                        entry: { uid: 0, content: setting.content },
                        book: { entries: { 0: { uid: 0, content: setting.content } } },
                    };
                },
            },
        });
        await runtime.refresh();

        const result = await runtime.addSetting({ type: 'constant', title: '', content: '始终下雨。', keys: [] });

        assert.equal(result.world.revision, 2);
        assert.equal(result.runtimeApplied, true);
        assert.deepEqual(calls, [{ name: 'One 自建设定', book: result.book }]);
    });

    test('Nora World UI carries only worldId and has one open/capability owner', () => {
        const uiRoot = path.resolve(import.meta.dirname, '../../../native-extensions/nora-ui');
        const worldController = fs.readFileSync(path.join(uiRoot, 'world-controller.js'), 'utf8');
        const startupController = fs.readFileSync(path.join(uiRoot, 'startup-controller.js'), 'utf8');
        const creationController = fs.readFileSync(path.join(uiRoot, 'world-creation-controller.js'), 'utf8');
        const worldbookController = fs.readFileSync(path.join(uiRoot, 'worldbook-controller.js'), 'utf8');
        const style = fs.readFileSync(path.join(uiRoot, 'style.css'), 'utf8');

        assert.doesNotMatch(worldController, /data-character=|data-chat=/);
        assert.match(worldController, /worldRuntime\.activate\(current\.id\)/);
        assert.doesNotMatch(worldController, /beforeRender|prepareWorldCapabilities/);
        assert.match(worldController, /loadWorldCapabilities\(world\.id\)/);
        assert.match(worldController, /worldRuntime\.remove\(worldId, \{ expectedPlan: preview\.token \}\)/);
        assert.match(worldController, /confirmAction\(\{/);
        assert.doesNotMatch(startupController, /loadWorldCapabilities|promptCharacterCapabilities|primeActiveWorldbook/);
        assert.match(creationController, /async function openCreatedWorld[\s\S]*await openWorldById\(worldId/);
        assert.match(creationController, /await openCreatedWorld\(importedWorldId/);
        assert.doesNotMatch(creationController, /capabilities\.load\(world\)/);
        assert.match(worldbookController, /data-add-world-setting/);
        assert.match(worldbookController, /worldRuntime\.addSetting/);
        assert.match(style, /#nora-panel \.nora-add-setting \{[^}]*width: 100%/);
    });
});

// nora-world-preset.test.mjs
await describe("world preset", async () => {
    const { default: test } = await import("node:test");
    const { default: assert } = await import("node:assert/strict");
    const { default: fs } = await import("node:fs/promises");
    const { default: os } = await import("node:os");
    const { default: path } = await import("node:path");
    const { default: vm } = await import("node:vm");
    const { default: ts } = await import("typescript");
    const { createWorldPreset, normalizeWorldPreset, WORLD_PRESET_FIELDS } = await import("../public/scripts/nora-worlds/world-preset.js");
    const { worldPresetProjection } = await import("../public/scripts/nora-worlds/world-preset-projection.js");
    const { createNoraWorldCore } = await import("../src/nora-world-core/index.js");
    const { createStWorldAdapter } = await import("../public/scripts/nora-adapters/st-world-adapter.js");
    const { createWorldCoreRuntime } = await import("../public/scripts/nora-worlds/world-core-runtime.js");

    const definition = ts.createSourceFile('openai.js', await fs.readFile(new URL('../public/scripts/openai.js', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    const declaration = definition.statements.filter(ts.isVariableStatement).flatMap(node => [...node.declarationList.declarations]).find(node => node.name.getText(definition) === 'settingsToUpdate');
    const fields = vm.runInNewContext('(' + declaration.initializer.getText(definition) + ')');

    test('snapshot parameter whitelist uses native generation keys and excludes connection fields', () => {
        for (const field of WORLD_PRESET_FIELDS) {
            assert.ok(fields[field], field);
            assert.equal(fields[field][3], false, field);
        }
    });

    test('product bundle and native module identities share one live preset projection', async () => {
        const second = await import('../public/scripts/nora-worlds/world-preset-projection.js?native-module');
        assert.equal(second.worldPresetProjection, worldPresetProjection);
        let calls = 0;
        worldPresetProjection.bind('shared', () => calls++);
        second.worldPresetProjection.restore('shared');
        assert.equal(calls, 1);
        worldPresetProjection.clear();
    });
    const preset = (name, enabled, temperature = 0.5) => createWorldPreset(name, { temperature, top_p: 0.9, openai_max_context: 32768, openai_max_tokens: 2048,
        prompts: [{ identifier: 'a', content: name }, { identifier: 'b', content: 'optional' }],
        prompt_order: [{ character_id: 100001, order: [{ identifier: 'a', enabled: true }, { identifier: 'b', enabled }] }] });

    function contextFixture() {
        const base = preset('Default', true);
        const current = {
            characters: [], characterId: null, chatId: '', chatMetadata: {}, chat: [], powerUserSettings: {},
            selectCharacterById() {}, updateChatMetadata() {}, saveMetadata() {},
            chatCompletionSettings: { ...base.preset, temp_openai: 0.5, preset_settings_openai: 'Default', custom_url: 'original-url',
                custom_model: 'original-model', api_key: 'test-only', extensions: { existing: true } },
            chatCompletionPresetFields: fields,
            getChatCompletionPromptManager: () => ({ sanitizeServiceSettings() {} }),
            setExtensionPrompt() {}, setUserName() {}, async updatePersonaDescription() {},
            async activateNoraWorldSnapshot(id, snapshot) {
                this.characterId = id; this.chatId = snapshot.plan.session.binding.chat_id;
                this.chatMetadata = { nora_world: { id: snapshot.plan.world_id }, nora_session: { id: snapshot.plan.session.session_id } };
            },
        };
        return { current, runtime: createStWorldAdapter(() => current) };
    }

    test('snapshot removes connections and foreign orders, preserving unapproved extensions; validates entries', () => {
        const original = preset('A', true);
        original.preset.custom_url = 'must-not-copy'; original.preset.proxy_password = 'must-not-copy';
        original.preset.extensions = { tavern_helper: { scripts: ['must-not-run'] } };
        original.preset.prompt_order.push({ character_id: 7, order: [] });
        const value = normalizeWorldPreset(original);
        assert.equal(value.preset.custom_url, undefined); assert.deepEqual(value.preset.extensions, original.preset.extensions);
        assert.equal(value.extension_permissions.scripts, false);
        assert.equal(value.preset.prompt_order.length, 1);
        value.preset.prompts[0].content = 'different'; assert.equal(original.preset.prompts[0].content, 'A');
        for (const change of [v => { v.preset.prompts.push(v.preset.prompts[0]); }, v => { v.preset.prompt_order[0].order[0].enabled = 'false'; },
            v => { v.preset.prompt_order[0].order[0].identifier = 'missing'; }, v => { v.preset.temperature = {}; }]) {
            const invalid = preset('A', true); change(invalid); assert.throws(() => normalizeWorldPreset(invalid));
        }
    });

    test('native projection restores complete A/B copies and protects model credentials and scripts', () => {
        const { current, runtime } = contextFixture();
        const before = structuredClone(current.chatCompletionSettings);
        runtime.defaultWorldPreset();
        current.chatMetadata = { nora_world: { id: 'a' } };
        runtime.applyWorldPreset(preset('A', false, 0.2));
        assert.equal(current.chatCompletionSettings.temp_openai, 0.2);
        current.chatCompletionSettings.prompts[0].content = 'external override';
        worldPresetProjection.restore('a');
        assert.equal(current.chatCompletionSettings.prompts[0].content, 'A');
        current.chatMetadata.nora_world.id = 'b';
        assert.throws(() => worldPresetProjection.restore('b'), /预设尚未就绪/);
        runtime.applyWorldPreset(preset('B', true, 0.9));
        assert.equal(current.chatCompletionSettings.prompt_order[0].order[1].enabled, true);
        current.chatMetadata.nora_world.id = 'a'; runtime.applyWorldPreset(preset('A', false, 0.2));
        assert.equal(current.chatCompletionSettings.prompt_order[0].order[1].enabled, false);
        for (const key of ['custom_url', 'custom_model', 'api_key', 'extensions']) assert.deepEqual(current.chatCompletionSettings[key], before[key]);
        worldPresetProjection.clear();
    });

    async function fixture(t) {
        const root = await fs.mkdtemp(path.join(os.tmpdir(), 'nora-world-preset-'));
        t.after(() => fs.rm(root, { recursive: true, force: true }));
        const materializer = { async materialize(_command, { worldId }) { return {
            runtimeCard: { engine: 'sillytavern', binding: { avatar: `${worldId}.png` }, ownership: 'owned' },
            defaultSession: { engine: 'sillytavern', binding: { avatar: `${worldId}.png`, chat_id: 'chat' } }, knowledge: [], declaredCapabilities: [],
        }; } };
        const core = createNoraWorldCore({ root, materializer });
        const command = { name: 'Fixture', persona: { name: 'Player', description: '' }, source: { type: 'manual', sha256: '', original_name: '', format: 'json' } };
        const a = (await core.createWorld(command, { idempotencyKey: 'a' })).world;
        const b = (await core.createWorld(command, { idempotencyKey: 'b' })).world;
        return { core, root, materializer, a, b };
    }

    test('World persistence is independent, revision checked and preserved through process recreation', async t => {
        const { core, root, materializer, a, b } = await fixture(t);
        const updatedA = await core.updateWorld(a.world_id, { preset: preset('A', false) }, { expectedRevision: a.revision });
        await core.updateWorld(b.world_id, { preset: preset('B', true) }, { expectedRevision: b.revision });
        await assert.rejects(core.updateWorld(a.world_id, { preset: preset('wrong', true) }, { expectedRevision: a.revision }), { code: 'NORA_WORLD_REVISION_CONFLICT' });
        for (const key of ['persona', 'sessions', 'runtime_card', 'knowledge', 'capabilities']) assert.deepEqual(updatedA[key], a[key]);
        const reopened = createNoraWorldCore({ root, materializer });
        assert.equal((await reopened.prepareOpen(a.world_id)).preset.name, 'A');
        assert.equal((await reopened.prepareOpen(b.world_id)).preset.name, 'B');
        const invalid = preset('bad', true); invalid.preset.prompt_order[0].order[0].enabled = 'yes';
        await assert.rejects(core.updateWorld(a.world_id, { preset: invalid }, { expectedRevision: updatedA.revision }), { code: 'NORA_WORLD_INVALID' });
    });

    test('real World activation + ST adapter: A to B to A, lazy initialization and reload do not leak', async t => {
        const { core, root, materializer, a, b } = await fixture(t);
        const client = backend => ({ list: () => backend.listWorlds(), updateWorld: (id, patch, revision) => backend.updateWorld(id, patch, { expectedRevision: revision }),
            async prepareSnapshot(id) {
                const plan = await backend.prepareOpen(id);
                return { schema: 'nora-world-snapshot/v1', revision: String(plan.world_revision), plan,
                    character: { name: 'Test', avatar: plan.runtime_card.binding.avatar }, chat: { messages: [] }, worldbooks: [] };
            } });
        const { current, runtime } = contextFixture();
        const worlds = createWorldCoreRuntime(runtime, { client: client(core) });
        await worlds.refresh(); await worlds.activate(a.world_id);
        await worlds.updateActive({ preset: preset('A', false, 0.2) });
        await worlds.activate(b.world_id);
        assert.equal(current.chatCompletionSettings.temp_openai, 0.5, 'Uninitialized B uses the initial default, not A');
        const bPreset = preset('B', true, 0.9);
        Object.assign(bPreset.preset, { top_p: 0.8, openai_max_context: 65536, openai_max_tokens: 4096 });
        await worlds.updateActive({ preset: bPreset });
        await worlds.activate(a.world_id);
        assert.equal(current.chatCompletionSettings.prompts[0].content, 'A');
        assert.equal(current.chatCompletionSettings.prompt_order[0].order[1].enabled, false);
        assert.equal(current.chatCompletionSettings.top_p_openai, 0.9);
        assert.equal(current.chatCompletionSettings.openai_max_context, 32768);
        assert.equal(current.chatCompletionSettings.openai_max_tokens, 2048);
        const afterReload = contextFixture();
        const fresh = createWorldCoreRuntime(afterReload.runtime, { client: client(createNoraWorldCore({ root, materializer })) });
        await fresh.refresh(); await fresh.activate(b.world_id);
        assert.equal(afterReload.current.chatCompletionSettings.temp_openai, 0.9);
        assert.equal(afterReload.current.chatCompletionSettings.prompts[0].content, 'B');
        assert.equal(afterReload.current.chatCompletionSettings.top_p_openai, 0.8);
        assert.equal(afterReload.current.chatCompletionSettings.openai_max_context, 65536);
        assert.equal(afterReload.current.chatCompletionSettings.openai_max_tokens, 4096);
        worldPresetProjection.clear();
    });

    test('a delayed save stays in A when runtime switches to B before the response returns', async t => {
        const { core, a, b } = await fixture(t);
        const { current, runtime } = contextFixture();
        current.chatMetadata = { nora_world: { id: a.world_id } };
        runtime.applyWorldPreset(preset('A', false));
        const worlds = createWorldCoreRuntime(runtime, { client: {
            list: () => core.listWorlds(), prepareSnapshot() {},
            async updateWorld(id, patch, revision) {
                const saved = await core.updateWorld(id, patch, { expectedRevision: revision });
                current.chatMetadata.nora_world.id = b.world_id;
                runtime.applyWorldPreset(preset('B', true));
                return saved;
            },
        } });
        await worlds.refresh();
        const result = await worlds.updateActive({ preset: preset('Saved A', false) });
        assert.equal(result.runtimeApplied, false);
        assert.equal((await core.getWorld(a.world_id)).preset.name, 'Saved A');
        assert.equal(current.chatCompletionSettings.prompts[0].content, 'B');
        worldPresetProjection.clear();
    });

    test('known model capacity rejects a World edit before persistence and blocks incompatible generation', async t => {
        const { core, a } = await fixture(t);
        const { current, runtime } = contextFixture();
        current.getChatCompletionModelLimits = () => ({ context: 8192, tokens: 2048 });
        current.chatMetadata = { nora_world: { id: a.world_id } };
        const worlds = createWorldCoreRuntime(runtime, { client: {
            list: () => core.listWorlds(), prepareSnapshot() {},
            updateWorld: (id, patch, revision) => core.updateWorld(id, patch, { expectedRevision: revision }),
        } });
        await worlds.refresh();
        const value = preset('A', true);
        value.preset.openai_max_context = 16384; value.preset.openai_max_tokens = 1024;
        await assert.rejects(worlds.updateActive({ preset: value }), /8192/);
        assert.equal((await core.getWorld(a.world_id)).revision, a.revision);
        runtime.applyWorldPreset(value);
        assert.throws(() => worldPresetProjection.restore(a.world_id), /8192/);
        value.preset.openai_max_context = 8192;
        await worlds.updateActive({ preset: value });
        assert.doesNotThrow(() => worldPresetProjection.restore(a.world_id));
        assert.equal(current.chatCompletionSettings.openai_max_context, 8192);
        worldPresetProjection.clear();
    });

    test('backend rejects malformed numeric patches without quarantining existing Worlds', async t => {
        const { core, a } = await fixture(t);
        for (const [key, value] of [['temperature', '0.8'], ['top_p', 2], ['openai_max_context', 1], ['openai_max_tokens', 1.5]]) {
            const invalid = preset('A', true); invalid.preset[key] = value;
            await assert.rejects(core.updateWorld(a.world_id, { preset: invalid }, { expectedRevision: a.revision }), { code: 'NORA_WORLD_INVALID' });
            assert.equal((await core.getWorld(a.world_id)).revision, a.revision);
        }
    });

    test('preset entry is below World settings with Edit, and generation restores before prompt assembly', async () => {
        const panel = await fs.readFile(new URL('../../../native-extensions/nora-ui/panel-controller.js', import.meta.url), 'utf8');
        assert.ok(panel.indexOf('nora-world-preset-section') > panel.indexOf('data-action="worldbook"'));
        assert.match(panel, /data-action="world-preset" type="button">\$\{tr\('编辑'\)\}/);
        assert.match(panel, /data-fold="preset"><span>\$\{tr\('预设'\)\}<\/span><span class="headRight"><button class="sectionEdit"/);
        assert.match(panel, /id="nora-preset-body"/);
        const source = await fs.readFile(new URL('../public/script.js', import.meta.url), 'utf8');
        const start = source.indexOf('worldPresetProjection.restore(chat_metadata?.nora_world?.id)');
        assert.ok(start > 0);
        assert.ok(source.indexOf('eventSource.emit(event_types.GENERATION_STARTED', start) > start);
    });

    test('role, world and preset setting controls share compact dimensions without increasing title height', async () => {
        const css = await fs.readFile(new URL('../../../native-extensions/nora-ui/style.css', import.meta.url), 'utf8');
        const property = (selector, name) => {
            const start = css.indexOf(selector + ' {');
            assert.ok(start >= 0, selector);
            const body = css.slice(start + selector.length + 2, css.indexOf('}', start));
            return body.split(';').map(value => value.trim().split(':')).find(([key]) => key === name)?.[1]?.trim();
        };
        for (const name of ['width', 'height']) {
            assert.equal(property('.nora-preset-toggle', name), property('#nora-panel .nora-lore-toggle', name));
            assert.equal(property('.nora-preset-entry-action .nora-icon-button, .nora-preset-locked', name), property('#nora-panel .itemEdit', name));
        }
        assert.equal(property('.nora-preset-edit > i', 'font-size'), property('#nora-panel .itemEdit', 'font-size'));
        assert.equal(property('.nora-preset-toggle::after', 'width'), property('#nora-panel .nora-lore-dot', 'width'));
        assert.equal(property('.nora-preset-toggle::after', 'top'), '4px');
        assert.equal(property('.nora-preset-toggle::after', 'left'), '6px');
        const compactHeight = parseFloat(property('#nora-panel .itemEdit', 'height'));
        const titleHeight = parseFloat(property('#nora-panel .loreTitle', 'font-size')) * parseFloat(property('#nora-panel .loreItem', 'line-height'));
        assert.equal(compactHeight, 18);
        assert.ok(compactHeight <= titleHeight, 'editing controls must fit within the existing lore title line');
        assert.doesNotMatch(css, /\.loreSummaryLine :is\(\.nora-lore-toggle, \.itemEdit\)/, 'use base dimensions rather than a local height override');
        assert.match(css, /\.nora-preset-toggle::after \{[^}]*width:10px; height:10px; border-radius:50%/);
        assert.match(css, /\.nora-preset-toggle:checked::after \{ background:var\(--nora-brand\)/);
        assert.doesNotMatch(css, /\.nora-preset-toggle::before/);
    });
});

// nora-world-render-readiness.test.mjs
await describe("world render readiness", async () => {
    const { default: assert } = await import("node:assert/strict");
    const { default: test } = await import("node:test");

    const { prepareWorldRender, registerWorldRenderReadiness } = await import("../public/scripts/nora-worlds/world-render-readiness.js");

    test('has one awaited owner and propagates readiness failures', async () => {
        const context = {
            worldId: 'world:one',
            sessionId: 'session:one',
            chatId: 'chat-one.jsonl',
            characterId: 0,
        };
        await assert.rejects(
            prepareWorldRender(context),
            error => error?.code === 'NORA_WORLD_RENDER_READINESS_UNAVAILABLE',
        );

        let release;
        const pending = new Promise(resolve => { release = resolve; });
        const calls = [];
        const dispose = registerWorldRenderReadiness(async preparedContext => {
            calls.push(preparedContext);
            await pending;
            return 'ready';
        });

        assert.throws(
            () => registerWorldRenderReadiness(() => {}),
            error => error?.code === 'NORA_WORLD_RENDER_READINESS_UNAVAILABLE',
        );
        let settled = false;
        const preparation = prepareWorldRender(context).then(result => {
            settled = true;
            return result;
        });
        await Promise.resolve();
        assert.equal(settled, false);
        release();
        assert.equal(await preparation, 'ready');
        assert.deepEqual(calls, [{
            worldId: 'world:one',
            sessionId: 'session:one',
            chatId: 'chat-one',
            characterId: 0,
        }]);
        dispose();

        const disposeFailure = registerWorldRenderReadiness(async () => {
            throw Object.assign(new Error('not ready'), { code: 'NORA_REGEX_NOT_AUTHORIZED' });
        });
        await assert.rejects(
            prepareWorldRender(context),
            error => error?.code === 'NORA_REGEX_NOT_AUTHORIZED',
        );
        disposeFailure();
    });

    test('shares one readiness owner across separately bundled module instances', async () => {
        const ownerModule = await import('../public/scripts/nora-worlds/world-render-readiness.js?instance=owner');
        const consumerModule = await import('../public/scripts/nora-worlds/world-render-readiness.js?instance=consumer');
        const context = {
            worldId: 'world:bundled',
            sessionId: 'session:bundled',
            chatId: 'chat-bundled.jsonl',
            characterId: 1,
        };
        const dispose = ownerModule.registerWorldRenderReadiness(async preparedContext => preparedContext);

        assert.deepEqual(await consumerModule.prepareWorldRender(context), {
            worldId: 'world:bundled',
            sessionId: 'session:bundled',
            chatId: 'chat-bundled',
            characterId: 1,
        });

        dispose();
    });
});

// nora-world-controller.test.mjs
await describe("world controller", async () => {
    const { default: assert } = await import("node:assert/strict");
    const { default: fs } = await import("node:fs");
    const { default: test } = await import("node:test");
    const { createWorldController } = await import("../../../native-extensions/nora-ui/world-controller.js");
    const { translate: tr } = await import("../public/scripts/nora-i18n/core.js");
    const { english } = await import("../public/scripts/nora-i18n/strings.js");

    const previewWorldDeletion = async () => ({ token: 'a'.repeat(64), resources: [{ kind: 'session', action: 'delete' }], backups: [{ protected: true }], retained: [] });

    function fixture(operation, overrides = {}) {
        const list = { innerHTML: '' };
        const state = { worldModels: [], worldStatus: { operation } };
        const calls = [];
        const controller = createWorldController({
            store: { read: () => state }, readState() {}, select: () => list,
            worldRuntime: { retryPendingCreation: async () => calls.push('create'), refresh: async () => {} },
            timedUiStep: (_name, action) => action(), recordBootMilestone() {}, showToast() {},
            ...overrides,
        });
        return { controller, list, state, calls };
    }

    test('permanent deletion explains protected backups and separate rollback packages before confirmation', async () => {
        let confirmation, removed = false;
        const f = fixture(null, {
            confirmAction: async value => { confirmation = value; return false; },
            worldRuntime: { previewWorldDeletion, remove: async () => { removed = true; } },
        });
        f.state.worldModels = [{ id: 'world:test', name: 'Test' }];
        await f.controller.deleteWorld('world:test');
        assert.ok(confirmation.body.includes(tr('将永久删除本世界、专属会话和资源，以及归属明确的全部聊天备份（包括受保护备份）。共享资源、库原件和归属不明文件保留。更新回退包独立管理，可能仍含历史数据。此操作无法撤销。')));
        assert.match(confirmation.body, /1/);
        assert.equal(confirmation.tone, 'danger');
        assert.equal(removed, false);
    });

    test('World options remain the deletion entry and still require confirmation', async t => {
        const previous = globalThis.Element;
        class Button {
            dataset = { worldOptions: 'world:test' };
            closest(selector) { return selector === '[data-world-options]' ? this : null; }
        }
        globalThis.Element = Button;
        t.after(() => { if (previous === undefined) delete globalThis.Element; else globalThis.Element = previous; });
        const handlers = new Map();
        let markup, confirmation, removed = false, closed = false;
        const f = fixture(null, {
            escapeHtml: value => value,
            openModal: (_title, html) => { markup = html; return {}; },
            closeModal: () => { closed = true; },
            select: selector => ({ addEventListener: (event, handler) => handlers.set(`${selector}:${event}`, handler) }),
            confirmAction: async value => { confirmation = value; return false; },
            worldRuntime: { previewWorldDeletion, remove: async () => { removed = true; } },
        });
        f.state.worldModels = [{ id: 'world:test', name: 'Test', available: true }];
        await f.controller.selectWorld({ target: new Button(), preventDefault() {}, stopPropagation() {} });
        assert.match(markup, /data-world-remove/);
        assert.match(markup, /data-world-restart/);
        handlers.get('[data-world-remove]:click')();
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(closed, true);
        assert.equal(confirmation.tone, 'danger');
        assert.equal(removed, false, 'cancelling confirmation must preserve the World');
    });

    test('retired UI hooks are absent while shared live styles and deletion busy state remain', () => {
        const ui = new URL('../../../native-extensions/nora-ui/', import.meta.url);
        const controller = fs.readFileSync(new URL('world-controller.js', ui), 'utf8');
        const css = fs.readFileSync(new URL('style.css', ui), 'utf8');
        assert.doesNotMatch(controller, /data-delete-world/);
        assert.doesNotMatch(css, /\.nora-extension-script\b|\.nora-script-managed\b|\.nora-world-delete\b/);
        assert.match(css, /\.nora-extension-action:focus-visible/);
        assert.match(css, /\.nora-script-state\s*\{/);
        assert.match(css, /body\.nora-world-deleting \.nora-world-list/);
    });

    test('partial deletion is reported as failure, never as complete removal', async () => {
        const notices = [];
        const f = fixture(null, {
            confirmAction: async () => true,
            operations: { isBusy: () => false, run: (_name, action) => action() },
            worldRuntime: { previewWorldDeletion, remove: async (_id, options) => {
                assert.equal(options.expectedPlan, 'a'.repeat(64));
                throw new Error('incomplete deletion');
            } },
            normalizeError: error => error.message,
            showToast: message => notices.push(message),
        });
        f.state.worldModels = [{ id: 'world:test', name: 'Test' }];
        await f.controller.deleteWorld('world:test');
        assert.equal(notices.length, 1);
        assert.match(notices[0], /incomplete deletion/);
        assert.notEqual(notices[0], tr('世界已删除。'));
    });

    test('unchanged World list keeps its nodes while changed operation updates once', () => {
        const f = fixture({ kind: 'IMPORT', status: 'RUNNING' });
        let html = '', writes = 0;
        Object.defineProperty(f.list, 'innerHTML', { get: () => html, set(value) { html = value; writes++; } });
        f.controller.renderRail();
        f.controller.renderRail();
        assert.equal(writes, 1);
        f.state.worldStatus.operation.status = 'COMPLETED';
        f.controller.renderRail();
        assert.equal(writes, 2);
    });

    test('World progress uses the actual operation, not a creation fallback', () => {
        for (const [kind, label] of Object.entries({
            DELETE: '正在删除世界…', REPAIR: '正在检查世界…',
            IMPORT: '正在导入角色卡…', RESTART: '正在准备新开局…',
            BLANK: '正在创建世界…', CREATE_RECOVERY: '正在恢复世界创建…',
            UNKNOWN: '正在处理世界操作…',
        })) {
            const f = fixture({ kind, status: 'RUNNING' });
            f.controller.renderRail();
            assert.ok(Object.hasOwn(english, label), `Missing translation: ${label}`);
            assert.ok(f.list.innerHTML.includes(tr(label)), kind);
        }
    });

    test('only recoverable creation operations offer the creation retry control', () => {
        for (const kind of ['DELETE', 'REPAIR', 'UNKNOWN', 'BLANK', 'IMPORT', 'RESTART', 'CREATE_RECOVERY']) {
            for (const retryable of [true, false]) {
                const f = fixture({ kind, status: 'FAILED', error: { retryable } });
                f.controller.renderRail();
                assert.ok(f.list.innerHTML.includes('role="alert"'), kind);
                assert.equal(f.list.innerHTML.includes('data-retry-world-import'),
                    retryable && ['BLANK', 'IMPORT', 'RESTART', 'CREATE_RECOVERY'].includes(kind), kind);
                if (kind === 'DELETE') assert.ok(f.list.innerHTML.includes(tr('世界删除未完成')));
                if (kind === 'REPAIR') assert.ok(f.list.innerHTML.includes(tr('世界检查未完成')));
            }
        }
    });

    test('a stale creation retry button cannot retry creation after a delete failure', async t => {
        const previous = globalThis.Element;
        class Button {
            closest(selector) { return selector === '[data-retry-world-import]' ? this : null; }
        }
        globalThis.Element = Button;
        t.after(() => { if (previous === undefined) delete globalThis.Element; else globalThis.Element = previous; });
        for (const kind of ['DELETE', 'REPAIR', 'UNKNOWN', 'BLANK']) {
            const f = fixture({ kind, status: 'FAILED', error: { retryable: true } });
            await f.controller.selectWorld({ target: new Button() });
            assert.deepEqual(f.calls, kind === 'BLANK' ? ['create'] : []);
        }
    });

    test('idle and completed operations do not leave a progress or failure banner', () => {
        for (const status of ['IDLE', 'COMPLETED']) {
            const f = fixture({ kind: 'DELETE', status });
            f.controller.renderRail();
            assert.equal(f.list.innerHTML.includes('nora-world-progress'), false);
        }
    });
});
