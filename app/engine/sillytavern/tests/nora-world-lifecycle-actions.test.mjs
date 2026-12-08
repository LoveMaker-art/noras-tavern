import { describe } from 'node:test';

// Await each domain block so its hooks and global fixtures finish before the next.

// nora-world-restart.test.mjs
await describe("world restart", async () => {
    const { default: assert } = await import("node:assert/strict");
    const { default: fs } = await import("node:fs/promises");
    const { default: os } = await import("node:os");
    const { default: path } = await import("node:path");
    const { default: test, after } = await import("node:test");
    const { default: express } = await import("express");
    const { requestStoryProjection } = await import("../src/nora-story-ledger/profile-projection.js");
    const { createNoraWorldsV2Router } = await import("../src/endpoints/nora-worlds-v2.js");
    const { createWorldCoreClient } = await import("../public/scripts/nora-worlds/world-core-client.js");
    const { createNoraWorldCore } = await import("../src/nora-world-core/index.js");
    const { createStBackendMaterializer } = await import("../src/nora-world-core/st-backend-materializer.js");
    const { stageCardBuffer } = await import("../src/nora-world-core/st-import-staging.js");
    const { createStoryContext, editStoryCharacter } = await import("../public/scripts/nora-worlds/story-context.js");
    const { createWorldPreset } = await import("../public/scripts/nora-worlds/world-preset.js");
    const { isWorldCardProfileEnabled, setWorldCharacterContext } = await import("../public/scripts/nora-worlds/character-activation.js");

    // Real deletion includes asynchronous Story Profile publication. Bind every
    // child-process target to this test file, including its retry environment.
    const profileRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'nora-restart-profile-'));
    const isolatedEnvironment = {
        HERMES_HOME: path.join(profileRoot, 'hermes'),
        TAVERN_DATA_ROOT: profileRoot,
        TAVERN_STATE_DIR: path.join(profileRoot, 'profile'),
        TAVERN_HERMES_MEMORIES_DIR: path.join(profileRoot, 'memories'),
        TAVERN_HERMES_STATE_DB: path.join(profileRoot, 'missing-state.db'),
    };
    const previousEnvironment = Object.fromEntries(Object.keys(isolatedEnvironment).map(key => [key, process.env[key]]));
    Object.assign(process.env, isolatedEnvironment);
    after(async () => {
        try { await fs.rm(profileRoot, { recursive: true, force: true }); }
        finally {
            for (const [key, value] of Object.entries(previousEnvironment)) {
                if (value === undefined) delete process.env[key]; else process.env[key] = value;
            }
        }
    });

    async function fixture(t, { fail = () => {}, authoredWorld = false } = {}) {
        const root = await fs.mkdtemp(path.join(os.tmpdir(), 'nora-restart-test-'));
        const directories = Object.fromEntries(['characters', 'chats', 'worlds', 'userImages'].map(key => [key, path.join(root, key)]));
        t.after(async () => {
            try { if (directories.root) await requestStoryProjection(directories); }
            finally { await fs.rm(root, { force: true, recursive: true }); }
        });
        const stagingRoot = path.join(root, 'nora-world-core', 'staging');
        await Promise.all([...Object.values(directories), stagingRoot].map(p => fs.mkdir(p, { recursive: true })));
        const materializer = createStBackendMaterializer({ directories, stagingRoot, checkpoint: fail });
        const core = createNoraWorldCore({ root: path.join(root, 'nora-world-core'), materializer });
        let context = editStoryCharacter(createStoryContext({ name: 'Player', description: 'Author persona' }), { id: 'actor:a', operation: 'create',
            patch: { name: 'Actor', description: 'Original profile', persistent_status: { hp: 4 }, activation: { mode: 'constant', enabled: false } } });
        context.player.persistent_status = { gold: 999 };
        context.relationships = [{ id: 'rel:a', participants: ['__user__', 'actor:a'], description: 'Progressed relationship' }];
        if (authoredWorld) context.card_format = 'nora-world-card/2';
        const card = { spec: 'chara_card_v3', spec_version: '3.0', data: {
            name: 'Restart fixture', description: 'Setting', personality: '', scenario: 'Initial scenario',
            first_mes: 'Authored opening', alternate_greetings: ['Alternate opening'], mes_example: '', creator_notes: '',
            system_prompt: '', post_history_instructions: '', tags: [], creator: 'Test', character_version: '1',
            extensions: { nora_world: { ...(authoredWorld ? { format: 'nora-world-card/2' } : {}), story_context: context } },
            character_book: { name: 'Init', extensions: {}, entries: [{ id: 0, keys: [], secondary_keys: [], comment: '[initvar]',
                content: 'hp: 100', enabled: false, insertion_order: 100, position: 'before_char', extensions: {} }] },
        } };
        const command = await stageCardBuffer({ buffer: Buffer.from(JSON.stringify(card)), originalName: 'fixture.json', sourceType: 'character-card',
            idempotencyKey: 'test:original', persona: authoredWorld ? { name: '', description: '' } : { name: 'Player', description: 'Author persona' }, worldName: 'Original', stagingRoot });
        let world = (await core.createWorld(command, { idempotencyKey: 'test:original' })).world;
        world = await core.updateWorld(world.world_id, { preset: createWorldPreset('Mine', {
            openai_max_context: 30000, openai_max_tokens: 4000, temperature: 0.8, top_p: 0.9, prompts: [], prompt_order: [{ character_id: 100001, order: [] }],
        }) }, { expectedRevision: world.revision });
        world = await core.setWorldTheme(world.world_id, { theme: { accent: '#123456' }, assets: { background: 'https://example.com/bg.png' } }, { expectedRevision: world.revision });
        const session = world.sessions.items[0];
        const chatPath = path.join(directories.chats, path.parse(session.binding.avatar).name, `${session.binding.chat_id}.jsonl`);
        const oldChat = [{ chat_metadata: { nora_world: { id: world.world_id }, scenario: 'Custom authored scenario', variables: { stat_data: { hp: 4 } }, summary: 'Old plot' } },
            { mes: 'Edited historical opening', extra: { stat_data: { hp: 4 } } }, { mes: 'Old story' }].map(v => JSON.stringify(v)).join('\n') + '\n';
        await fs.writeFile(chatPath, oldChat);
        return { core, world, directories, chatPath, oldChat };
    }

    async function complete(core, receipt) {
        let operation = receipt.operation;
        for (let i = 0; i < 200 && operation.status === 'RUNNING'; i++) {
            await new Promise(resolve => setTimeout(resolve, 10));
            operation = await core.getOperation(operation.operation_id);
        }
        assert.equal(operation.status, 'COMPLETED', JSON.stringify(operation.error));
        return core.getWorld(operation.world_id);
    }

    test('authored World import and repeated restart preserve persona, presets and summary-only semantics', async t => {
        const { core, world } = await fixture(t, { authoredWorld: true });
        t.after(() => setWorldCharacterContext(null));
        assert.deepEqual(world.persona, { name: 'Player', description: 'Author persona' });
        let current = world;
        for (let i = 0; i < 2; i++) {
            current = await complete(core, await core.restartWorld(current.world_id, {
                name: `Authored restart ${i}`, idempotencyKey: `test:authored-restart:${i}`, expectedRevision: current.revision,
            }));
            assert.deepEqual(current.persona, world.persona);
            assert.deepEqual(current.story_context.player.profile.identity, world.persona);
            assert.deepEqual(current.preset, world.preset);
            assert.deepEqual(current.ui, world.ui);
            assert.equal(current.story_context.card_format, 'nora-world-card/2');
            assert.deepEqual(current.story_context.characters[0].profile, world.story_context.characters[0].profile);
            setWorldCharacterContext(current.story_context, current.world_id);
            assert.equal(isWorldCardProfileEnabled(current.world_id, 'description'), false);
        }
    });

    test('restart copies independent settings and authored opening, not chat or progressed state', async t => {
        const { core, world, directories, chatPath, oldChat } = await fixture(t);
        const before = await core.getWorld(world.world_id);
        const libraryBefore = await core.listLibraryCards();
        const args = { name: 'Original · New', idempotencyKey: 'test:restart', expectedRevision: world.revision };
        const receipts = await Promise.all([core.restartWorld(world.world_id, args), core.restartWorld(world.world_id, args)]);
        assert.equal(receipts[0].operation.world_id, receipts[1].operation.world_id);
        const next = await complete(core, receipts[0]);
        assert.notEqual(next.world_id, world.world_id);
        assert.notEqual(next.runtime_card.binding.avatar, world.runtime_card.binding.avatar);
        assert.deepEqual(next.persona, world.persona);
        assert.deepEqual(next.preset, world.preset);
        assert.deepEqual(next.ui, world.ui);
        assert.deepEqual(next.story_context.characters[0].profile, world.story_context.characters[0].profile);
        assert.equal(next.story_context.characters[0].activation.enabled, false);
        assert.deepEqual(next.story_context.characters[0].persistent_status, {});
        assert.deepEqual(next.story_context.player.persistent_status, {});
        assert.deepEqual(next.story_context.relationships, []);
        const session = next.sessions.items[0];
        const chat = (await fs.readFile(path.join(directories.chats, path.parse(session.binding.avatar).name, `${session.binding.chat_id}.jsonl`), 'utf8')).trim().split('\n').map(JSON.parse);
        assert.equal(chat.length, 2);
        assert.equal(chat[1].mes, 'Authored opening');
        assert.deepEqual(chat[1].swipes, ['Authored opening', 'Alternate opening']);
        assert.deepEqual(chat[1].extra, {});
        assert.equal(chat[0].chat_metadata.variables, undefined);
        assert.equal(chat[0].chat_metadata.summary, undefined);
        assert.equal(chat[0].chat_metadata.scenario, 'Custom authored scenario');
        assert.equal(next.capabilities.items.mvu.attempts, 0);
        const originalBookPath = path.join(directories.worlds, world.knowledge[0].binding.name + '.json');
        const nextBookPath = path.join(directories.worlds, next.knowledge[0].binding.name + '.json');
        assert.notEqual(originalBookPath, nextBookPath);
        assert.equal(next.knowledge[0].ownership, 'owned');
        const book = JSON.parse(await fs.readFile(nextBookPath));
        assert.equal(book.entries['0'].content, 'hp: 100');
        assert.equal(book.entries['0'].disable, true);
        book.entries['0'].content = 'new edit';
        await fs.writeFile(nextBookPath, JSON.stringify(book));
        assert.equal(JSON.parse(await fs.readFile(originalBookPath)).entries['0'].content, 'hp: 100');
        assert.deepEqual(await core.getWorld(world.world_id), before);
        assert.equal(await fs.readFile(chatPath, 'utf8'), oldChat);
        assert.deepEqual(await core.listLibraryCards(), libraryBefore);
        await core.updateWorld(world.world_id, { name: 'Changed after restart' }, { expectedRevision: world.revision });
        const replay = await core.restartWorld(world.world_id, args);
        assert.equal(replay.world.world_id, next.world_id);
        assert.equal((await core.listWorlds()).length, 2);
        await assert.rejects(core.restartWorld(world.world_id, { ...args, name: 'Different intent' }), { code: 'NORA_OPERATION_CONFLICT' });
    });

    test('library HTTP replay uses a compact receipt after its library card and created World are deleted', async t => {
        const { core, directories } = await fixture(t);
        directories.root = path.dirname(directories.characters);
        const avatar = (await core.listLibraryCards()).items[0].avatar;
        const app = express();
        app.use(express.json());
        app.use((request, _response, next) => { request.user = { directories }; next(); });
        app.use('/api/nora-worlds-v2', createNoraWorldsV2Router({ resolveCore: () => core }));
        const server = app.listen(0, '127.0.0.1');
        await new Promise(resolve => server.once('listening', resolve));
        t.after(() => new Promise(resolve => server.close(resolve)));
        const request = async selected => {
            const response = await fetch(`http://127.0.0.1:${server.address().port}/api/nora-worlds-v2/library-imports`, {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ avatar: selected, idempotency_key: 'test:library-replay' }),
            });
            return { status: response.status, data: await response.json() };
        };
        const first = await request(avatar);
        assert.equal(first.status, 202);
        const world = await complete(core, first.data);
        assert.equal((await core.getOperation(first.data.operation.operation_id)).schema, 'nora-world-operation/v2');
        await core.deleteLibraryCard(avatar, { idempotencyKey: 'test:remove-library' });
        await assert.rejects(core.readLibraryCardSource(avatar));
        await core.deleteWorld(world.world_id, { idempotencyKey: 'test:remove-created-world' });
        const replay = await request(avatar);
        assert.equal(replay.status, 200);
        assert.equal(replay.data.world.world_id, world.world_id);
        assert.equal(replay.data.world.lifecycle.status, 'DELETED');
        assert.equal((await request('another.png')).status, 409);
        assert.equal((await core.listWorlds()).length, 1);
    });

    test('stale source and missing source fail before creating a new World', async t => {
        const { core, world } = await fixture(t);
        await assert.rejects(core.restartWorld(world.world_id, { name: 'New', idempotencyKey: 'test:stale', expectedRevision: -1 }), { code: 'NORA_WORLD_REVISION_CONFLICT' });
        await assert.rejects(core.restartWorld('world:missing', { name: 'New', idempotencyKey: 'test:missing', expectedRevision: 0 }), { code: 'NORA_WORLD_NOT_FOUND' });
        assert.equal((await core.listWorlds()).length, 1);
    });

    test('browser client reaches the real restart route, polls completion and replays one World', async t => {
        const { core, world } = await fixture(t);
        const app = express();
        app.use(express.json());
        app.use('/api/nora-worlds-v2', createNoraWorldsV2Router({ resolveCore: () => core }));
        const server = app.listen(0, '127.0.0.1');
        await new Promise(resolve => server.once('listening', resolve));
        t.after(() => new Promise(resolve => server.close(resolve)));
        const client = createWorldCoreClient(() => ({ 'Content-Type': 'application/json' }), {
            fetchImpl: (url, options) => fetch(`http://127.0.0.1:${server.address().port}${url}`, options),
            pollIntervalMs: 5, pendingStore: null,
        });
        const args = { worldId: world.world_id, name: 'HTTP restart', expectedRevision: world.revision, idempotencyKey: 'test:http' };
        const first = await client.restartWorld(args);
        const replay = await client.restartWorld(args);
        assert.equal(first.operation.status, 'COMPLETED');
        assert.equal(first.world.world_id, replay.world.world_id);
        assert.equal((await core.listWorlds()).length, 2);
    });

    test('retry after materialization failure uses the same identity and cleans incomplete owned files', async t => {
        let shouldFail = false;
        const { core, world, directories, chatPath, oldChat } = await fixture(t, { fail: stage => {
            if (shouldFail && stage === 'SESSION_CREATED') { shouldFail = false; throw new Error('Injected disk interruption'); }
        } });
        shouldFail = true;
        const args = { name: 'Retry', expectedRevision: world.revision, idempotencyKey: 'test:interrupted' };
        const first = await core.restartWorld(world.world_id, args);
        let operation;
        for (let i = 0; i < 200; i++) {
            operation = await core.getOperation(first.operation.operation_id);
            if (operation.status !== 'RUNNING') break;
            await new Promise(resolve => setTimeout(resolve, 10));
        }
        assert.equal(operation.status, 'FAILED');
        assert.equal((await fs.readdir(directories.worlds)).filter(name => name.startsWith('Nora_Restart')).length, 0);
        const next = await complete(core, await core.restartWorld(world.world_id, args));
        assert.equal(next.world_id, operation.world_id);
        assert.equal((await core.listWorlds()).length, 2);
        assert.equal(await fs.readFile(chatPath, 'utf8'), oldChat);
    });

    test('new playthrough owns user lore and survives deleting the original World', async t => {
        const { core, world, directories } = await fixture(t);
        const added = await core.addWorldSetting(world.world_id, { type: 'constant', title: 'Rule', content: 'Independent lore' },
            { expectedRevision: world.revision, idempotencyKey: 'test:add-rule' });
        const next = await complete(core, await core.restartWorld(world.world_id, {
            name: 'With lore', expectedRevision: added.world.revision, idempotencyKey: 'test:with-lore',
        }));
        assert.equal(next.knowledge.length, 1);
        const lore = next.knowledge[0];
        assert.notEqual(lore.binding.name, added.resource.binding.name);
        const filePath = path.join(directories.worlds, lore.binding.name + '.json');
        const book = JSON.parse(await fs.readFile(filePath));
        assert.equal(book.extensions.nora_resource.world_id, next.world_id);
        assert.equal(book.extensions.nora_resource.kind, 'world-restart');
        assert.deepEqual(book.entries, added.book.entries);
        assert.equal(book.entries[added.entry_id].content, 'Independent lore');
        await core.deleteWorld(world.world_id, { idempotencyKey: 'test:delete-original' });
        assert.deepEqual(JSON.parse(await fs.readFile(filePath)), book);
        assert.equal((await core.prepareOpen(next.world_id)).world_id, next.world_id);
        assert.equal((await core.getWorld(next.world_id)).name, 'With lore');
    });
});

// nora-world-restart-ui.test.mjs
await describe("world restart ui", async () => {
    const { default: assert } = await import("node:assert/strict");
    const { default: test } = await import("node:test");
    const { load } = await import("cheerio");
    const { createWorldCreationController } = await import("../../../native-extensions/nora-ui/world-creation-controller.js");

    function fixture() {
        let dom, modal, closed = 0, busy = false, failure, openingFailure = false, generating = false;
        const nodes = new WeakMap(), calls = [], openings = [], notices = [];
        const wrap = raw => {
            if (!raw) return null;
            if (nodes.has(raw)) return nodes.get(raw);
            const node = { raw, handlers: {}, addEventListener(type, fn) { this.handlers[type] = fn; },
                fire(type) { return this.handlers[type]?.({ preventDefault() {}, currentTarget: this }); },
                focus() {}, querySelector(selector) { return select(selector, this); } };
            for (const key of ['value', 'textContent']) Object.defineProperty(node, key, {
                get: () => key === 'value' ? dom(raw).attr('value') || '' : dom(raw).text(),
                set: value => key === 'value' ? dom(raw).attr('value', value) : dom(raw).text(value),
            });
            nodes.set(raw, node); return node;
        };
        const select = (selector, root = modal) => wrap(dom(root.raw).find(selector).get(0));
        const controller = createWorldCreationController({
            worldRuntime: { restartWorld: async args => { calls.push(args); if (failure) throw failure; return { id: 'new-world' }; } },
            operations: { isBusy: () => busy, run: async (_key, fn) => { busy = true; try { return await fn(); } finally { busy = false; } } },
            select, openModal: (_title, html) => { dom = load('<div id="modal">' + html + '</div>'); modal = wrap(dom('#modal').get(0)); return modal; },
            closeModal: () => closed++, showToast: message => notices.push(message), normalizeError: error => error.message,
            loadWorlds: async () => {}, refresh() {}, isGenerating: () => generating,
            openWorldById: async id => { openings.push(id); if (openingFailure) throw new Error('Cannot open'); return { id }; },
        });
        const source = { id: 'old-world', name: '<Original>', revision: 4 };
        return { controller, source, calls, openings, notices, select,
            get closed() { return closed; }, set failure(value) { failure = value; },
            set openingFailure(value) { openingFailure = value; }, set generating(value) { generating = value; },
            submit: () => select('[data-restart-form]').fire('submit'),
        };
    }

    test('cancel and generation guard create nothing; retry keeps the name and operation identity', async () => {
        const f = fixture();
        f.controller.openRestartWorldSheet(f.source);
        assert.ok(f.select('[name="name"]').value.startsWith('<Original>'));
        await f.select('[data-restart-cancel]').fire('click');
        assert.equal(f.calls.length, 0);
        f.controller.openRestartWorldSheet(f.source);
        f.generating = true;
        await f.submit();
        assert.equal(f.calls.length, 0);
        f.generating = false;
        f.select('[name="name"]').value = 'My new story';
        f.failure = new TypeError('Connection interrupted');
        await f.submit();
        assert.equal(f.calls.length, 1);
        assert.equal(f.select('[type="submit"]').disabled, false);
        f.controller.openRestartWorldSheet(f.source);
        assert.equal(f.select('[name="name"]').value, 'My new story');
        f.failure = null;
        await f.submit();
        assert.deepEqual(f.calls[0], f.calls[1]);
        assert.deepEqual(f.openings, ['new-world']);
        assert.equal(f.source.name, '<Original>');
    });

    test('activation retry opens the already created World without submitting creation again', async () => {
        const f = fixture();
        f.controller.openRestartWorldSheet(f.source);
        f.openingFailure = true;
        await f.submit();
        assert.equal(f.calls.length, 1);
        assert.equal(f.closed, 0);
        f.openingFailure = false;
        await f.submit();
        assert.equal(f.calls.length, 1);
        assert.deepEqual(f.openings, ['new-world', 'new-world']);
        assert.equal(f.closed, 1);
    });
});

// nora-world-creation-opening.test.mjs
await describe("world creation opening", async () => {
    const { default: assert } = await import("node:assert/strict");
    const { default: test } = await import("node:test");
    const { load } = await import("cheerio");
    const { createWorldCreationController } = await import("../../../native-extensions/nora-ui/world-creation-controller.js");
    const { createWorldController } = await import("../../../native-extensions/nora-ui/world-controller.js");
    const { createUiOperationRegistry } = await import("../../../native-extensions/nora-ui/ui-operation-registry.js");
    const { translate: tr } = await import("../public/scripts/nora-i18n/core.js");

    function fixture(kind) {
        let dom, modal, closed = 0, openingFailure = false, listFailure = false, creating;
        const nodes = new WeakMap(), notices = [], created = [], activated = [];
        const worlds = [{ id: 'existing', name: 'Existing story', available: true,
            persona: { name: 'Player' }, messages: ['Keep existing story'], preset: { name: 'Saved preset' } }];
        const original = structuredClone(worlds[0]);
        const operations = createUiOperationRegistry();
        const wrap = raw => {
            if (!raw) return null;
            if (nodes.has(raw)) return nodes.get(raw);
            const node = { raw, handlers: {}, disabled: false,
                addEventListener(type, fn) { this.handlers[type] = fn; }, focus() {},
                fire(type) { if (!this.disabled) return this.handlers[type]?.({ preventDefault() {}, currentTarget: this }); },
                querySelector(selector) { return select(selector, this); },
                get fields() { return dom(raw).find('[name]').toArray().map(el => [el.attribs.name, dom(el).attr('value') || '']); } };
            for (const key of ['value', 'textContent']) Object.defineProperty(node, key, {
                get: () => key === 'value' ? dom(raw).attr('value') || '' : dom(raw).text(),
                set: value => { if (key === 'value') dom(raw).attr('value', value); else dom(raw).text(value); },
            });
            nodes.set(raw, node);
            return node;
        };
        const select = (selector, parent = modal) => wrap(dom(parent.raw).find(selector).get(0));
        const create = async input => {
            created.push(input);
            if (creating) await creating;
            const world = { id: `created:${created.length}`, name: 'New story', available: true };
            worlds.push(world);
            return world;
        };
        const elements = new Map();
        const worldController = createWorldController({
            settingsDomain: { uiSettings: () => ({}), saveUiSettings: async () => {} },
            worldRuntime: { activate: async id => {
                if (openingFailure) throw new Error('Injected activation failure');
                activated.push(id);
            } },
            operations, store: { read: () => ({ worldModels: worlds }) },
            storyScroller: { followLatest: () => () => {}, toLatest: async () => {} },
            select: selector => {
                if (!elements.has(selector)) elements.set(selector, { setAttribute() {}, removeAttribute() {} });
                return elements.get(selector);
            },
            selectAll: () => [], escapeHtml: value => value, icons: {}, readState: () => ({ messages: [] }),
            activeWorldModel: () => worlds[0], showToast: message => notices.push(message),
            confirmAction: async () => false, normalizeError: error => error.message,
            timedUiStep: async (_name, fn) => fn(), recordBootMilestone() {},
            performanceReporter: { timedMilestone() {} }, primeActiveWorldbook: async () => {},
            closeDrawers() {}, refresh() {},
        });
        const controller = createWorldCreationController({
            worldRuntime: { createBlank: create, importCard: create }, operations, select,
            openModal: (_title, html) => { dom = load('<div id="modal">' + html + '</div>'); modal = wrap(dom('#modal').get(0)); return modal; },
            closeModal: () => closed++, showToast: message => notices.push(message), normalizeError: error => error.message,
            loadWorlds: async () => { if (listFailure) throw new Error('Injected list failure'); }, refresh() {},
            openWorldById: (id, options) => worldController.openById(id, options),
        });
        const file = new File(['{"name":"Synthetic card"}'], 'synthetic.json', { type: 'application/json' });
        if (kind === 'blank') {
            controller.openBlankWorldSheet();
            select('[name="name"]').value = 'New story';
        }
        return { created, activated, worlds, original, notices, operations, worldController,
            set openingFailure(value) { openingFailure = value; }, set listFailure(value) { listFailure = value; },
            set creating(value) { creating = value; }, get closed() { return closed; },
            submit: () => kind === 'blank' ? select('#nora-blank-world-form').fire('submit')
                : controller.handleCharacterImport({ currentTarget: { files: [file], value: 'selected' } }),
        };
    }

    test('creation and opening share the real world controller and operation registry', async t => {
        const nativeFormData = globalThis.FormData, originalDocument = globalThis.document, originalWindow = globalThis.window;
        globalThis.FormData = class extends nativeFormData {
            constructor(form) { super(); for (const [key, value] of form.fields) this.append(key, value); }
        };
        globalThis.document = { body: { classList: { toggle() {}, remove() {} } } };
        globalThis.window = {};
        t.mock.method(console, 'error', () => {});
        t.after(() => { globalThis.FormData = nativeFormData; globalThis.document = originalDocument; globalThis.window = originalWindow; });
        for (const kind of ['blank', 'import']) {
            await t.test(`${kind}: create then open automatically without self-blocking`, async () => {
                const f = fixture(kind);
                await f.submit();
                assert.equal(f.created.length, 1);
                assert.deepEqual(f.activated, [f.worlds[1].id]);
                assert.equal(f.operations.isBusy('world'), false);
                assert.deepEqual(f.worlds[0], f.original);
                assert.ok(!f.notices.some(message => /另一个世界操作|创建失败|导入失败/.test(message)));
                if (kind === 'blank') assert.equal(f.closed, 1);
            });
            await t.test(`${kind}: activation retry only opens the committed world`, async () => {
                const f = fixture(kind);
                f.openingFailure = true;
                await f.submit();
                assert.equal(f.worlds.length, 2);
                assert.deepEqual(f.activated, []);
                assert.equal(f.operations.isBusy('world'), false);
                assert.ok(f.notices.some(message => message.startsWith(tr('世界已创建，但打开失败：'))
                    && message.includes('Injected activation failure')));
                f.openingFailure = false;
                await f.submit();
                assert.equal(f.created.length, 1);
                assert.deepEqual(f.activated, [f.worlds[1].id]);
                assert.deepEqual(f.worlds[0], f.original);
                await f.worldController.openById('existing');
                assert.equal(f.activated.at(-1), 'existing');
                assert.equal(f.operations.isBusy('world'), false);
            });
            await t.test(`${kind}: list refresh retry preserves the committed world`, async () => {
                const f = fixture(kind);
                f.listFailure = true;
                await f.submit();
                f.listFailure = false;
                await f.submit();
                assert.equal(f.created.length, 1);
                assert.deepEqual(f.activated, [f.worlds[1].id]);
                assert.deepEqual(f.worlds[0], f.original);
            });
            await t.test(`${kind}: duplicate submission cannot create another world`, async () => {
                const f = fixture(kind);
                let release;
                f.creating = new Promise(resolve => { release = resolve; });
                const first = f.submit();
                await Promise.resolve();
                assert.equal(f.operations.isBusy('world'), true);
                const duplicate = f.submit();
                release();
                await Promise.all([first, duplicate]);
                assert.equal(f.created.length, 1);
                assert.deepEqual(f.activated, [f.worlds[1].id]);
            });
        }
        await t.test('unrelated active world operation still blocks opening', async () => {
            const f = fixture('blank');
            let release;
            const running = f.operations.run('world', () => new Promise(resolve => { release = resolve; }));
            await Promise.resolve();
            await assert.rejects(f.worldController.openById('existing'), { message: tr('另一个世界操作尚未完成。') });
            assert.deepEqual(f.activated, []);
            release();
            await running;
            await f.worldController.openById('existing');
            assert.deepEqual(f.activated, ['existing']);
        });
    });
});
