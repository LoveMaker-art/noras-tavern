import { describe } from 'node:test';

// Await each domain block so its hooks and global fixtures finish before the next.

// nora-setting-delete.test.mjs
await describe("setting delete", async () => {
    const { default: assert } = await import("node:assert/strict");
    const { default: test } = await import("node:test");
    const { createCharacterController } = await import("../../../native-extensions/nora-ui/character-controller.js");
    const { createWorldbookController } = await import("../../../native-extensions/nora-ui/worldbook-controller.js");
    const { createStoryContext, editStoryCharacter } = await import("../public/scripts/nora-worlds/story-context.js");

    for (const type of ['character', 'card-profile', 'worldbook', 'scenario']) {
        test(`${type} deletion requires confirmation and guards cancellation, generation, World changes and save failure`, async () => {
            for (const state of ['success', 'cancel', 'generating', 'busy', 'switch', 'start-generation', 'conflict']) {
                let context = editStoryCharacter(createStoryContext(), { id: 'alice', operation: 'create', patch: { name: 'Alice' } });
                context = editStoryCharacter(context, { id: 'bob', operation: 'create', patch: { name: 'Bob' } });
                context.relationships.push({ id: 'edge', participants: ['alice', 'bob'], description: 'friends' });
                let world = { id: 'world:a', revision: 3, storyContext: context };
                const before = structuredClone(world);
                let generating = state === 'generating'; let confirmations = 0; let writes = 0;
                let book = { entries: { 0: { comment: 'Rule', content: 'Rule text' }, 7: { content: 'Sibling' } } };
                const notices = [];
                const update = async (patch, options) => {
                    if (state === 'conflict') throw new Error('Revision conflict');
                    assert.equal(options.expectedRevision, 3);
                    assert.equal(world.id, 'world:a');
                    writes++;
                    if (patch.character) world.storyContext = editStoryCharacter(world.storyContext, patch.character);
                    else world.storyContext.removed_card_fields = patch.removeSetting === 'scenario' ? ['scenario'] : ['description', 'personality', 'scenario'];
                };
                const shared = { activeWorldModel: () => world, isGenerating: () => generating,
                    operations: { isBusy: () => state === 'busy', run: async (_key, fn) => fn() },
                    dialogs: { confirm: async () => {
                        confirmations++;
                        if (state === 'switch') world = { ...world, id: 'world:b' };
                        if (state === 'start-generation') generating = true;
                        return state !== 'cancel';
                    }, toast: value => notices.push(value), normalizeError: error => error.message },
                    reloadWorlds: async () => {}, refresh() {}, onChanged() {},
                };
                const character = { data: { extensions: { world: 'book' } } };
                const controller = type === 'character' || type === 'card-profile'
                    ? createCharacterController({ ...shared, updateWorld: update })
                    : createWorldbookController({ ...shared, readState: () => ({ world: { metadata: { nora_world: { id: world.id } } } }),
                        worldRuntime: { updateActive: update }, currentCharacter: () => character, characterField: () => 'Original background',
                        store: { cachedWorldbook: () => book, cacheWorldbook: (_name, value) => { book = value; } },
                        worldbook: { loadWorldbook: async () => book, saveWorldbookEntry: async (_name, source, id, patch, worldId, options) => {
                            assert.equal(worldId, 'world:a'); assert.equal(patch, null); assert.equal(options.operation, 'delete');
                            if (state === 'conflict') throw new Error('Revision conflict');
                            writes++;
                            const result = structuredClone(source); delete result.entries[id];
                            return { book: result, resource: { binding: { name: 'private-book' } } };
                        } },
                    });
                const control = { disabled: false };
                if (type === 'character' || type === 'card-profile') await controller.removeSetting(type === 'character' ? 'world-character:alice' : type, control);
                else await controller.removeEntry(type === 'scenario' ? 'scenario' : 'embedded', '0', control);
                assert.equal(writes, state === 'success' ? 1 : 0, state);
                assert.equal(confirmations, ['generating', 'busy'].includes(state) ? 0 : 1);
                assert.equal(control.disabled, false);
                if (state !== 'success') assert.deepEqual(world.storyContext, before.storyContext);
                if (state === 'success' && type === 'character') {
                    assert.deepEqual(world.storyContext.characters.map(c => c.id), ['bob']);
                    assert.deepEqual(world.storyContext.relationships, []);
                }
                if (state === 'success' && type === 'worldbook') assert.deepEqual(book.entries, { 7: { content: 'Sibling' } });
                if (state === 'success' && type === 'scenario') assert.equal(controller.scenario(character), '', 'deleted background cannot fall back to card data');
            }
        });
    }
});

// nora-setting-delete-editor.test.mjs
await describe("setting delete editor", async () => {
    const { default: assert } = await import("node:assert/strict");
    const { default: test } = await import("node:test");
    const { createCharacterController } = await import("../../../native-extensions/nora-ui/character-controller.js");
    const { createWorldbookController } = await import("../../../native-extensions/nora-ui/worldbook-controller.js");
    const { createStoryContext, editStoryCharacter } = await import("../public/scripts/nora-worlds/story-context.js");

    for (const type of ['legacy', 'character', 'scenario', 'worldbook']) {
        test(`${type}: delete is first in the persistent toolbar and calls the existing guarded mutation`, async () => {
            const nodes = new Map();
            const element = selector => {
                if (!nodes.has(selector)) nodes.set(selector, { innerHTML: '', value: 'constant', handlers: {},
                    addEventListener(name, fn) { this.handlers[name] = fn; },
                    querySelector: element, classList: { toggle() {} },
                });
                return nodes.get(selector);
            };
            if (type === 'legacy') element('#nora-character-form').querySelector = key => key === '[data-character-trigger]' ? null : element(key);
            const card = { name: 'Original', data: { description: 'Profile', scenario: 'Background', extensions: { world: 'book' } } };
            const context = editStoryCharacter(createStoryContext(), { id: 'alice', operation: 'create', patch: { name: 'Alice' } });
            const world = { id: 'world:a', revision: 4, storyContext: context };
            const book = { entries: { 0: { comment: 'Rule', content: 'Details', constant: true } } };
            let html = ''; let closed = 0; const mutations = [];
            const deps = {
                activeWorldModel: () => world, readState: () => ({ activeCharacterId: 0, characters: [card], world: { metadata: { nora_world: { id: world.id } } } }),
                currentCharacter: () => card, characterField: (c, key) => c.data?.[key] || '',
                select: element, selectAll: () => [], escapeHtml: String, icons: {},
                operations: { isBusy: () => false, run: async (_key, fn) => fn() },
                dialogs: { open: (_title, content) => { html = content; return {}; }, close: () => closed++,
                    protectForm: form => { assert.ok(form); return { release() {}, leave: action => action() }; },
                    confirm: async options => { assert.equal(options.restoreSheet, true); return true; }, toast() {}, normalizeError: e => e.message },
                reloadWorlds: async () => {}, refresh() {}, onChanged() {},
                updateWorld: async patch => mutations.push(patch), worldRuntime: { updateActive: async patch => mutations.push(patch) },
                store: { cachedWorldbook: () => book, cacheWorldbook() {} },
                worldbook: { loadWorldbook: async () => book, saveWorldbookEntry: async (...args) => {
                    mutations.push(args); return { book: { entries: {} }, resource: { binding: { name: 'book' } } };
                } },
            };
            if (type === 'legacy' || type === 'character') {
                createCharacterController(deps).openEditor(type === 'legacy' ? 0 : 'world-character:alice');
                assert.ok(html.indexOf('data-delete-character') > html.indexOf('nora-editor-toolbar'));
                assert.ok(html.indexOf('data-delete-character') < html.indexOf('data-cancel-character'));
                assert.ok(html.indexOf('data-cancel-character') < html.indexOf('type="submit"'));
                assert.match(html, /nora-editor-fields/);
                await element('[data-delete-character]').handlers.click({ currentTarget: element('[data-delete-character]') });
                assert.deepEqual(mutations, [type === 'legacy' ? { removeSetting: 'card-profile' } : { character: { id: 'alice', operation: 'delete' } }]);
            } else {
                await createWorldbookController(deps).openEntryEditor(type === 'scenario' ? 'scenario' : 'embedded', '0');
                html = element('.nora-sheet-body').innerHTML;
                assert.ok(html.indexOf('data-delete-setting') > html.indexOf('nora-editor-toolbar'));
                assert.ok(html.indexOf('data-delete-setting') < html.indexOf('data-cancel-setting'));
                assert.ok(html.indexOf('data-cancel-setting') < html.indexOf('type="submit"'));
                assert.match(html, /nora-editor-fields/);
                await element('[data-delete-setting]').handlers.click({ currentTarget: element('[data-delete-setting]') });
                if (type === 'scenario') assert.deepEqual(mutations, [{ removeSetting: 'scenario' }]);
                else assert.equal(mutations[0][5].operation, 'delete');
            }
            assert.equal(mutations.length, 1);
            assert.equal(closed, 1);
        });
    }
});

// nora-worldbook-edit-isolation.test.mjs
await describe("worldbook edit isolation", async () => {
    const { default: assert } = await import("node:assert/strict");
    const { default: crypto } = await import("node:crypto");
    const { default: fs } = await import("node:fs/promises");
    const { default: os } = await import("node:os");
    const { default: path } = await import("node:path");
    const { default: test } = await import("node:test");
    const { default: express } = await import("express");
    const { createNoraWorldsV2Router } = await import("../src/endpoints/nora-worlds-v2.js");
    const { createStRuntimeAdapter } = await import("../public/scripts/nora-adapters/st-runtime-adapter.js");
    const { createStorySurface } = await import("../public/scripts/nora-story-core/index.js");
    const { readActivationSnapshot } = await import("../src/nora-world-core/activation-snapshot.js");
    const { createStBackendMaterializer } = await import("../src/nora-world-core/st-backend-materializer.js");
    const { createNoraWorldCore } = await import("../src/nora-world-core/index.js");
    const { createWorldbookController } = await import("../../../native-extensions/nora-ui/worldbook-controller.js");

    const revision = data => crypto.createHash('sha256').update(JSON.stringify(data)).digest('hex');

    test('imported Worldbook entries retain their edit buttons', () => {
        const book = { entries: { 0: { comment: 'Test rule', content: 'Original', constant: true } } };
        const character = { data: { extensions: { world: 'shared-book' }, character_book: book } };
        const controller = createWorldbookController({
            worldRuntime: { list: () => [{ active: true, worldbookName: '' }] },
            readState: () => ({ world: { metadata: {} } }), currentCharacter: () => character,
            characterField: () => '', store: { cachedWorldbook: () => book }, escapeHtml: String, icons: { edit: 'edit', plus: '+' },
        });
        assert.match(controller.summary(character, true), /data-worldbook-edit-kind="embedded"/);
    });

    test('edits isolate Worlds, preserve other fields and survive reopening', async t => {
        const root = await fs.mkdtemp(path.join(os.tmpdir(), 'nora-edit-isolation-'));
        t.after(() => fs.rm(root, { recursive: true, force: true }));
        const directories = Object.fromEntries(['characters', 'chats', 'worlds'].map(key => [key, path.join(root, key)]));
        const stagingRoot = path.join(root, 'staging');
        await Promise.all([...Object.values(directories), stagingRoot].map(dir => fs.mkdir(dir, { recursive: true })));
        const card = { spec: 'chara_card_v2', spec_version: '2.0', data: {
            name: 'Isolated test', first_mes: 'Opening', description: '', extensions: {},
            character_book: { name: 'Shared test book', entries: [
                { id: 0, keys: [], enabled: true, constant: false, content: 'Original', insertion_order: 71,
                    extensions: { position: 4, depth: 7, custom: { preserve: true } } },
                { id: 1, keys: ['rain'], enabled: true, content: 'Second entry' },
            ] },
        } };
        const library = JSON.stringify(card);
        const libraryPath = path.join(root, 'library-card.json');
        await fs.writeFile(libraryPath, library);
        const makeMaterializer = () => createStBackendMaterializer({ directories, stagingRoot, cardCodec: {
            decode: async () => ({ card: structuredClone(card), runtimeCardBuffer: Buffer.from(library) }),
            encodeRuntimeCard: async ({ card }) => Buffer.from(JSON.stringify(card)),
        } });
        const coreRoot = path.join(root, 'core');
        const core = createNoraWorldCore({ root: coreRoot, materializer: makeMaterializer() });
        async function create(key) {
            const staged = path.join(stagingRoot, `${key}.png`);
            await fs.writeFile(staged, library);
            return (await core.createWorld({ name: key, persona: { name: 'Player', description: '' },
                source: { type: 'character-card', sha256: crypto.createHash('sha256').update(library).digest('hex'), original_name: 'test.png', format: 'png' },
                payload: { staged_card: { path: staged, format: 'png' } },
            }, { idempotencyKey: key })).world;
        }
        const a = await create('world-a');
        const b = await create('world-b');
        assert.notEqual(a.knowledge[0].binding.name, b.knowledge[0].binding.name);
        const sourceName = a.knowledge[0].binding.name;
        const readBook = async name => JSON.parse(await fs.readFile(path.join(directories.worlds, `${name}.json`), 'utf8'));
        const original = await readBook(sourceName);
        const otherOriginal = await readBook(b.knowledge[0].binding.name);
        const cardsBefore = await Promise.all([a, b].map(w => fs.readFile(path.join(directories.characters, w.runtime_card.binding.avatar))));
        await assert.rejects(core.editWorldbookEntry(a.world_id, { name: sourceName, entry_id: '0', patch: { content: 'bad' }, expected_revision: 'stale' }), /changed/);
        const app = express();
        app.use(express.json());
        app.post('/api/worldinfo/get', async (request, response) => response.json(await readBook(request.body.name)));
        app.use('/api/nora-worlds-v2', createNoraWorldsV2Router({ resolveCore: () => core }));
        const server = app.listen(0, '127.0.0.1');
        await new Promise(resolve => server.once('listening', resolve));
        t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
        const nativeFetch = globalThis.fetch;
        globalThis.fetch = (url, options) => nativeFetch(new URL(url, `http://127.0.0.1:${server.address().port}`), options);
        t.after(() => { globalThis.fetch = nativeFetch; });
        const cache = new Map();
        const browserRuntime = {
            ...Object.fromEntries(['sendText', 'stopGeneration', 'regenerate', 'commitMessageEdit', 'deleteLastMessage',
                'saveChat', 'generateRaw', 'configureCustomChatCompletion', 'clearCustomChatCompletion',
                'hasCustomChatCompletionApiKey', 'activateExtensionNames', 'getActiveExtensionNames'].map(name => [name, () => {}])),
            chatMetadata: { nora_world: { id: a.world_id }, world_info: sourceName },
            characters: [{ data: { extensions: { world: sourceName } } }], characterId: 0,
            getRequestHeaders: () => ({ 'Content-Type': 'application/json' }),
            loadWorldInfo: async () => structuredClone(original),
            primeWorldInfoSnapshot: (name, book) => cache.set(name, book), updateWorldInfoList: async () => {},
        };
        const adapter = createStorySurface(createStRuntimeAdapter(() => browserRuntime), { activate() {} }).worldbook;
        const loaded = await adapter.loadWorldbook(sourceName);
        const edited = await adapter.saveWorldbookEntry(sourceName, loaded, '0', { content: 'Only A changed' }, a.world_id);
        assert.equal(edited.resource.binding.name, sourceName);
        assert.equal(edited.resource.ownership, 'owned');
        assert.equal(browserRuntime.characters[0].data.extensions.world, edited.resource.binding.name);
        assert.equal(browserRuntime.chatMetadata.world_info, edited.resource.binding.name);
        assert.equal(cache.get(edited.resource.binding.name).entries['0'].content, 'Only A changed');
        const expected = structuredClone(original);
        expected.entries['0'].content = 'Only A changed';
        assert.deepEqual(edited.book, expected, 'Only the edited content changes, including empty-key trigger semantics');
        assert.deepEqual(await readBook(b.knowledge[0].binding.name), otherOriginal, 'Other World copy unchanged');
        assert.deepEqual(await core.getWorld(b.world_id), b, 'Other World manifest unchanged');
        assert.equal(await fs.readFile(libraryPath, 'utf8'), library, 'Library source unchanged');
        for (const [index, world] of [a, b].entries()) assert.deepEqual(await fs.readFile(path.join(directories.characters, world.runtime_card.binding.avatar)), cardsBefore[index]);
        await assert.rejects(core.editWorldbookEntry(b.world_id, { name: edited.resource.binding.name, entry_id: '0', patch: { content: 'cross-world' }, expected_revision: revision(edited.book) }), /does not belong/);
        const reopenedCore = createNoraWorldCore({ root: coreRoot, materializer: makeMaterializer() });
        const reopened = await reopenedCore.getWorld(a.world_id);
        assert.equal(reopened.knowledge[0].binding.name, edited.resource.binding.name);
        assert.equal((await readBook(reopened.knowledge[0].binding.name)).entries['0'].content, 'Only A changed');
        const plan = await reopenedCore.prepareOpen(a.world_id);
        assert.equal(plan.knowledge[0].binding.name, edited.resource.binding.name, 'Activation selects the private edited Worldbook');
        const chatBefore = { header: { chat_metadata: { world_info: sourceName } }, messages: [] };
        const projected = await readActivationSnapshot(plan, directories, { revision: 'fixture', readers: {
            character: async () => JSON.parse(cardsBefore[0].toString()),
            chat: async () => chatBefore,
            worldbook: async (_directories, name) => readBook(name),
        } });
        assert.equal(projected.snapshot.chat.header.chat_metadata.world_info, edited.resource.binding.name, 'Chat also selects the edited book, preventing duplicate old rules');
        assert.equal(chatBefore.header.chat_metadata.world_info, sourceName, 'Projection does not modify persisted chat data');
        const second = await reopenedCore.editWorldbookEntry(a.world_id, { name: edited.resource.binding.name, entry_id: '1', patch: { content: 'Second edit' }, expected_revision: revision(edited.book) });
        assert.equal(second.resource.binding.name, edited.resource.binding.name, 'Reuse the current World private copy');
        assert.equal(second.book.entries['0'].content, 'Only A changed');
        assert.equal(second.book.entries['1'].content, 'Second edit');
        await assert.rejects(reopenedCore.editWorldbookEntry(a.world_id, { name: edited.resource.binding.name, entry_id: '1', patch: { content: 'stale overwrite' }, expected_revision: revision(edited.book) }), /changed/);
        assert.equal((await fs.readdir(directories.worlds)).length, 2, 'No copies created by subsequent or rejected edits');
        const toggleController = createWorldbookController({
            worldbook: adapter,
            readState: () => ({ world: { metadata: browserRuntime.chatMetadata } }),
            currentCharacter: () => browserRuntime.characters[0],
            store: { cachedWorldbook: name => cache.get(name), cacheWorldbook: (name, book) => cache.set(name, book) },
            operations: { isBusy: () => false, run: async (_key, fn) => fn() },
            reloadWorlds: async () => {}, onChanged: () => {},
            dialogs: { normalizeError: error => error.message, toast: message => assert.fail(message) },
        });
        const attributes = { 'aria-pressed': 'true' };
        const control = { getAttribute: name => attributes[name], setAttribute: (name, value) => { attributes[name] = value; }, removeAttribute: name => { delete attributes[name]; } };
        await toggleController.toggleEntry('1', control);
        assert.equal((await readBook(second.resource.binding.name)).entries['1'].disable, true, 'UI controller saves through Story surface and HTTP endpoint');
        assert.equal(control.disabled, false);
        await toggleController.toggleEntry('1', control);
        assert.equal((await readBook(second.resource.binding.name)).entries['1'].disable, false, 'Re-enabling reads the latest revision');
        assert.deepEqual(await readBook(b.knowledge[0].binding.name), otherOriginal, 'Toggle leaves the other World copy unchanged');
        assert.deepEqual(await core.getWorld(b.world_id), b, 'Toggle leaves the other World unchanged');
        const deletionNotices = [];
        const deleteController = createWorldbookController({ worldbook: adapter,
            readState: () => ({ world: { metadata: browserRuntime.chatMetadata } }),
            currentCharacter: () => browserRuntime.characters[0],
            store: { cachedWorldbook: name => cache.get(name), cacheWorldbook: (name, book) => cache.set(name, book) },
            operations: { isBusy: () => false, run: async (_key, fn) => fn() },
            reloadWorlds: async () => {}, onChanged() {},
            dialogs: { confirm: async () => true, normalizeError: error => error.message, toast: message => deletionNotices.push(message) },
        });
        const beforeDelete = await readBook(second.resource.binding.name);
        await deleteController.removeEntry('embedded', '1', {});
        const afterDelete = await readBook(second.resource.binding.name);
        assert.equal(Object.hasOwn(afterDelete.entries, '1'), false, 'Deletion reaches the real HTTP endpoint from UI controller');
        assert.deepEqual(afterDelete.entries['0'], beforeDelete.entries['0']);
        await assert.rejects(reopenedCore.editWorldbookEntry(a.world_id, { name: second.resource.binding.name, entry_id: '0', operation: 'delete', expected_revision: revision(beforeDelete) }), /changed/);
        await assert.rejects(reopenedCore.editWorldbookEntry(a.world_id, { name: second.resource.binding.name, entry_id: '1', operation: 'delete', expected_revision: revision(afterDelete) }), /no longer exists/);
        assert.deepEqual(await readBook(b.knowledge[0].binding.name), otherOriginal);
        assert.deepEqual(await core.getWorld(b.world_id), b);
        assert.equal(await fs.readFile(libraryPath, 'utf8'), library);
        const reloadedWorld = await createNoraWorldCore({ root: coreRoot, materializer: makeMaterializer() }).getWorld(a.world_id);
        assert.deepEqual(await readBook(reloadedWorld.knowledge[0].binding.name), afterDelete);
        if (reopenedCore.addWorldSetting) {
            const added = await reopenedCore.addWorldSetting(b.world_id, { type: 'constant', title: 'New', content: 'New setting', keys: [] }, { expectedRevision: b.revision, idempotencyKey: 'own-setting' });
            await fs.writeFile(path.join(root, 'settings.json'), JSON.stringify({ world_info_settings: { world_info: { globalSelect: [added.resource.binding.name] } } }));
            const ownEdit = await reopenedCore.editWorldbookEntry(b.world_id, { name: added.resource.binding.name, entry_id: added.entry_id, patch: { content: 'Edited own setting' }, expected_revision: revision(added.book) });
            assert.notEqual(ownEdit.resource.binding.name, added.resource.binding.name, 'Even owned settings get a private copy when globally referenced');
            const addedAgain = await reopenedCore.addWorldSetting(b.world_id, { type: 'constant', title: 'Another', content: 'Another setting', keys: [] }, { expectedRevision: ownEdit.world.revision, idempotencyKey: 'another-setting' });
            assert.equal(addedAgain.book.entries[added.entry_id].content, 'Edited own setting', 'Adding settings after editing preserves the edit');
        }
    });
});

// nora-worldbook-edit-regressions.test.mjs
await describe("worldbook edit regressions", async () => {
    const { default: assert } = await import("node:assert/strict");
    const { default: crypto } = await import("node:crypto");
    const { default: fs } = await import("node:fs/promises");
    const { default: os } = await import("node:os");
    const { default: path } = await import("node:path");
    const { default: vm } = await import("node:vm");
    const { default: test } = await import("node:test");
    const { prepareWorldbookEntryEdit } = await import("../src/nora-world-core/worldbook-entry-edit.js");
    const { KeyedLock } = await import("../src/nora-world-core/locks.js");
    const { router } = await import("../src/endpoints/worldinfo.js");
    const { createWorldbookController } = await import("../../../native-extensions/nora-ui/worldbook-controller.js");
    const { createStBackendMaterializer } = await import("../src/nora-world-core/st-backend-materializer.js");
    const { createStWorldbookAdapter } = await import("../public/scripts/nora-adapters/st-worldbook-adapter.js");
    const { readActivationSnapshot } = await import("../src/nora-world-core/activation-snapshot.js");
    const { resolveWorldbookOverride } = await import("../public/scripts/nora-worlds/worldbook-bindings.js");
    const { WorldStore } = await import("../src/nora-world-core/store.js");
    const { createNoraWorldCore } = await import("../src/nora-world-core/index.js");

    const revision = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
    async function fixture(t) {
        const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'nora-edit-regression-'));
        t.after(() => fs.rm(directory, { recursive: true, force: true }));
        const book = { entries: { 0: { key: ['/a{1,3}/'], content: 'Original', comment: 'Rule' } } };
        await fs.writeFile(path.join(directory, 'shared.json'), JSON.stringify(book));
        const world = { world_id: 'world-a', knowledge: [{ resource_id: 'resource-a', ownership: 'owned', binding: { name: 'shared' } }] };
        const input = { name: 'shared', entry_id: '0', patch: { content: 'Edited' }, expected_revision: revision(book) };
        return { directory, book, world, input, locks: new KeyedLock() };
    }

    test('a legacy owned label without proof of exclusivity never permits an in-place edit', async t => {
        const f = await fixture(t);
        const result = await prepareWorldbookEntryEdit(f);
        assert.notEqual(result.resource.binding.name, 'shared');
        assert.deepEqual(JSON.parse(await fs.readFile(path.join(f.directory, 'shared.json'), 'utf8')), f.book);
    });

    test('legacy saves cannot interleave after the edit revision check', async t => {
        const f = await fixture(t);
        f.exclusive = true;
        const editRoute = router.stack.find(layer => layer.route?.path === '/edit').route.stack[0].handle;
        const originalWrite = fs.writeFile;
        let legacySave;
        const response = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; }, send(body) { this.body = body; return this; } };
        fs.writeFile = async (...args) => {
            if (!legacySave && String(args[0]).endsWith('.tmp')) {
                legacySave = Promise.resolve(editRoute({ user: { directories: { worlds: f.directory } }, body: {
                    name: 'shared', expected_revision: revision(f.book), data: { entries: { 0: { ...f.book.entries[0], comment: 'Legacy edit' } } },
                } }, response));
            }
            return originalWrite(...args);
        };
        try {
            await prepareWorldbookEntryEdit(f);
            await legacySave;
            assert.equal(response.statusCode, 409, 'The stale competing writer must receive a conflict, not success');
        } finally { fs.writeFile = originalWrite; }
    });

    test('editing content preserves regex keys containing commas', async () => {
        const book = { entries: { 0: { key: ['/a{1,3}/'], content: 'Original', comment: 'Rule' } } };
        let submitHandler;
        let submitted;
        const form = { addEventListener(_name, fn) { submitHandler = fn; }, querySelector() { return {}; } };
        const inert = { addEventListener() {}, classList: { toggle() {} } };
        const originalFormData = globalThis.FormData;
        globalThis.FormData = class { get(key) { return { keys: '/a{1,3}/', comment: 'Rule', content: 'New content' }[key]; } };
        const controller = createWorldbookController({
            worldbook: { loadWorldbook: async () => book, saveWorldbookEntry: async (_name, _book, _id, patch) => {
                submitted = patch; return { resource: { binding: { name: 'private' } }, book };
            } },
            currentCharacter: () => ({ data: { extensions: { world: 'shared' } } }),
            readState: () => ({ world: { metadata: { nora_world: { id: 'world-a' } } } }),
            operations: { run: async (_key, operation) => operation(), isBusy: () => false },
            store: { cacheWorldbook() {} }, dialogs: { open: () => ({}), close() {}, toast() {}, normalizeError: String,
                protectForm: form => { assert.ok(form); return { release() {}, leave: action => action() }; } },
            select: selector => selector === '#nora-entry-form' ? form : selector === '.nora-sheet-body' ? {} : inert,
            selectAll: () => [], escapeHtml: String, reloadWorlds: async () => {}, onChanged() {},
        });
        try {
            await controller.openEntryEditor('embedded', '0');
            await submitHandler({ preventDefault() {}, currentTarget: form });
            assert.deepEqual(submitted, { content: 'New content' });
        } finally { globalThis.FormData = originalFormData; }
    });

    test('active World replacements suppress old global lore without modifying global selection', async () => {
        const source = await fs.readFile(new URL('../public/scripts/world-info.js', import.meta.url), 'utf8');
        const collectors = source.slice(source.indexOf('async function getCharacterLore()'), source.indexOf('export async function getSortedEntries()'));
        const globals = ['shared'];
        const metadata = { nora_world: { id: 'world-a', worldbook_overrides: { shared: 'private' } }, world_info: 'private' };
        const context = { selected_world_info: globals, chat_metadata: metadata, METADATA_KEY: 'world_info',
            characters: [{ data: { extensions: { world: 'private' } } }], this_chid: 0,
            getCharaFilename: () => 'card', world_info: {}, power_user: {}, console: { debug() {} },
            loadWorldInfo: async name => ({ entries: { 0: { uid: 0, content: name === 'shared' ? 'Old rule' : 'New rule' } } }),
            resolveWorldbookName: name => resolveWorldbookOverride(name, metadata),
        };
        const result = await vm.runInNewContext(`${collectors}; Promise.all([getGlobalLore(), getCharacterLore(), getChatLore(), getPersonaLore()])`, context);
        assert.deepEqual(Array.from(result.flat(), entry => entry.content), ['New rule']);
        assert.deepEqual(globals, ['shared']);
        metadata.nora_world = { id: 'world-b' }; metadata.world_info = 'shared';
        context.characters[0].data.extensions.world = 'shared';
        const other = await vm.runInNewContext('Promise.all([getGlobalLore(), getCharacterLore(), getChatLore(), getPersonaLore()])', context);
        assert.deepEqual(Array.from(other.flat(), entry => entry.content), ['Old rule']);
    });

    test('materializer checks other Worlds, library bindings and global references before overwriting', async t => {
        const f = await fixture(t);
        const characters = path.join(f.directory, 'characters');
        const books = path.join(f.directory, 'worlds');
        await fs.mkdir(characters); await fs.mkdir(books);
        await fs.writeFile(path.join(books, 'shared.json'), JSON.stringify(f.book));
        const directories = { characters, worlds: books, chats: path.join(f.directory, 'chats') };
        const materializer = createStBackendMaterializer({ directories, stagingRoot: f.directory,
            cardCodec: { decode: async () => ({ card: { data: { extensions: { world: 'shared' } } } }) } });
        const other = { world_id: 'world-b', knowledge: [{ ownership: 'external', binding: { name: 'shared' } }] };
        for (const mode of ['other-world', 'library', 'global']) {
            if (mode === 'library') await fs.writeFile(path.join(characters, 'library.png'), 'fixture');
            if (mode === 'global') {
                await fs.unlink(path.join(characters, 'library.png'));
                await fs.writeFile(path.join(f.directory, 'settings.json'), JSON.stringify({ world_info_settings: { world_info: { globalSelect: ['shared'] } } }));
            }
            const result = await materializer.editWorldbookEntry(f.world, f.input, { worlds: mode === 'other-world' ? [f.world, other] : [f.world] });
            assert.notEqual(result.resource.binding.name, 'shared', mode);
            assert.deepEqual(JSON.parse(await fs.readFile(path.join(books, 'shared.json'), 'utf8')), f.book);
            await result.abort();
        }
    });

    test('embedded-only edits create a private book and survive snapshot reopening without the original embedded copy', async t => {
        const root = await fs.mkdtemp(path.join(os.tmpdir(), 'nora-embedded-edit-'));
        t.after(() => fs.rm(root, { recursive: true, force: true }));
        const directories = Object.fromEntries(['characters', 'chats', 'worlds'].map(key => [key, path.join(root, key)]));
        await Promise.all(Object.values(directories).map(dir => fs.mkdir(dir)));
        const raw = { name: 'Embedded', entries: [{ id: 7, keys: ['/a{1,3}/'], content: 'Original', enabled: true }] };
        const card = { data: { character_book: raw, extensions: {} } };
        const cardBytes = JSON.stringify(card);
        await fs.writeFile(path.join(directories.characters, 'card.png'), cardBytes);
        const coreRoot = path.join(root, 'core');
        const store = new WorldStore({ root: coreRoot });
        let world = await store.put({
            schema_version: 2, world_id: 'world:embedded-test', revision: 0, name: 'Embedded test', persona: { name: '', description: '' },
            lifecycle: { status: 'READY', error: null }, source: { type: 'manual', sha256: '', original_name: '', format: '' },
            runtime_card: { resource_id: 'resource:embedded-card', engine: 'sillytavern', binding: { avatar: 'card.png' }, ownership: 'owned' },
            sessions: { default_session_id: 'session:embedded-test', items: [{ session_id: 'session:embedded-test', engine: 'sillytavern', binding: { chat_id: 'opening' }, opening_state: 'empty' }] },
            knowledge: [], capabilities: { declared: [], status: 'READY', items: {} },
            created_at: '2026-09-08T00:00:00.000Z', updated_at: '2026-09-08T00:00:00.000Z',
        }, { expectedRevision: 0 });
        const materializer = createStBackendMaterializer({ directories, stagingRoot: root,
            cardCodec: { decode: async () => ({ card: structuredClone(card) }) } });
        const core = createNoraWorldCore({ root: coreRoot, materializer });
        const current = { chatMetadata: { nora_world: { id: world.world_id } }, characters: [structuredClone(card)], characterId: 0,
            getRequestHeaders: () => ({}), primeWorldInfoSnapshot() {}, updateWorldInfoList: async () => {} };
        const adapter = createStWorldbookAdapter(() => current);
        const originalFetch = globalThis.fetch;
        globalThis.fetch = async (_url, options) => {
            const result = await core.editWorldbookEntry(world.world_id, JSON.parse(options.body));
            world = result.world;
            return { ok: true, json: async () => result };
        };
        try { await adapter.saveWorldbookEntry('', raw, '0', { content: 'Edited' }, world.world_id); }
        finally { globalThis.fetch = originalFetch; }
        const privateName = world.knowledge[0].binding.name;
        assert.equal(current.characters[0].data.extensions.world, privateName);
        assert.equal(current.characters[0].data.character_book, undefined);
        const book = JSON.parse(await fs.readFile(path.join(directories.worlds, `${privateName}.json`), 'utf8'));
        assert.equal(book.entries[7].content, 'Edited');
        assert.deepEqual(book.entries[7].key, ['/a{1,3}/']);
        assert.equal(await fs.readFile(path.join(directories.characters, 'card.png'), 'utf8'), cardBytes);
        const reopened = createNoraWorldCore({ root: coreRoot, materializer });
        const plan = await reopened.prepareOpen(world.world_id);
        const opened = await readActivationSnapshot(plan, directories, { revision: 'test', readers: {
            character: async () => structuredClone(card), chat: async () => ({ header: { chat_metadata: {} }, messages: [] }),
            worldbook: async () => book,
        } });
        assert.equal(opened.snapshot.character.data.extensions.world, privateName);
        assert.equal(opened.snapshot.character.data.character_book, undefined);
        assert.equal(opened.snapshot.worldbooks[0].data.entries[7].content, 'Edited');
        await assert.rejects(materializer.editWorldbookEntry(world, { name: '', entry_id: '0', expected_revision: revision(raw), patch: { content: 'Stale' } }), /already has a binding/);
    });
});

// nora-worldbook-snapshot.test.mjs
await describe("worldbook snapshot", async () => {
    const { default: assert } = await import("node:assert/strict");
    const { default: fs } = await import("node:fs");
    const { default: test } = await import("node:test");
    const { default: vm } = await import("node:vm");

    const source = fs.readFileSync(new URL('../public/scripts/world-info.js', import.meta.url), 'utf8');

    function runtime(names) {
        const scope = vm.createContext({
            world_names: names,
            worldInfoCache: new Map(),
            fetch() { throw new Error('Snapshot reads must not need a network refresh'); },
            getRequestHeaders: () => ({}),
        });
        for (const [start, end] of [
            ['export function primeWorldInfoSnapshot', '\n/**'],
            ['export async function loadWorldInfo', '\nexport async function updateWorldInfoList'],
        ]) {
            const offset = source.indexOf(start);
            assert.ok(offset >= 0);
            const stop = source.indexOf(end, offset);
            assert.ok(stop > offset);
            vm.runInContext(source.slice(offset, stop).replace('export ', ''), scope);
        }
        return scope;
    }

    test('a newly imported snapshot is discoverable by name and immediately readable without refresh', async () => {
        const names = ['Existing Worldbook'];
        const scope = runtime(names);
        const book = { entries: { 0: { content: 'Test variable rule' } } };
        scope.primeWorldInfoSnapshot('New Worldbook', book);
        assert.ok(scope.world_names.includes('New Worldbook'), 'TavernHelper rejects names missing from world_names');
        assert.equal(await scope.loadWorldInfo('New Worldbook'), book);
        assert.equal(scope.world_names, names, 'preserve existing list references and indices');
        assert.deepEqual(names, ['Existing Worldbook', 'New Worldbook']);
    });

    test('reopening or updating a snapshot does not duplicate names or lose other books', async () => {
        const scope = runtime(['Existing Worldbook', 'New Worldbook']);
        scope.primeWorldInfoSnapshot('New Worldbook', { entries: {} });
        const updated = { entries: { 1: { content: 'Updated rule' } } };
        scope.primeWorldInfoSnapshot('New Worldbook', updated);
        assert.deepEqual(scope.world_names, ['Existing Worldbook', 'New Worldbook']);
        assert.equal(await scope.loadWorldInfo('New Worldbook'), updated);
    });

    test('snapshot priming tolerates an uninitialized index and ignores missing payloads', () => {
        const scope = runtime(undefined);
        scope.primeWorldInfoSnapshot('', { entries: {} });
        scope.primeWorldInfoSnapshot('Missing', null);
        assert.equal(scope.world_names, undefined);
        assert.equal(scope.worldInfoCache.size, 0);
        scope.primeWorldInfoSnapshot(' First ', { entries: {} });
        assert.equal(JSON.stringify(scope.world_names), '["First"]');
        assert.ok(scope.worldInfoCache.has('First'));
    });
});

// nora-worldbook-toggle.test.mjs
await describe("worldbook toggle", async () => {
    const { default: assert } = await import("node:assert/strict");
    const { default: crypto } = await import("node:crypto");
    const { default: fs } = await import("node:fs/promises");
    const { default: os } = await import("node:os");
    const { default: path } = await import("node:path");
    const { default: test } = await import("node:test");
    const { createWorldbookController } = await import("../../../native-extensions/nora-ui/worldbook-controller.js");
    const { prepareWorldbookEntryEdit } = await import("../src/nora-world-core/worldbook-entry-edit.js");

    function fixture({ saveError = null, switchWorld = false, generating = false, startDuringLoad = false, busy = false } = {}) {
        let worldId = 'world-a';
        let book = { entries: { 0: { comment: 'Enabled', constant: true }, 1: { comment: 'Disabled', disable: true, key: ['rain'] } } };
        const character = { data: { extensions: { world: 'book' } } };
        const saves = [];
        const notices = [];
        const controller = createWorldbookController({
            isGenerating: () => generating,
            readState: () => ({ world: { metadata: { nora_world: { id: worldId } } } }),
            currentCharacter: () => character, characterField: () => '', escapeHtml: String, icons: { edit: 'edit', plus: '+' },
            store: { cachedWorldbook: () => book, cacheWorldbook: (_name, value) => { book = value; } },
            operations: { isBusy: () => busy, run: async (_key, fn) => fn() },
            worldbook: {
                loadWorldbook: async () => { if (switchWorld) worldId = 'world-b'; if (startDuringLoad) generating = true; return book; },
                saveWorldbookEntry: async (name, source, id, patch, world) => {
                    saves.push({ name, id, patch, world });
                    if (saveError) throw saveError;
                    const result = structuredClone(source);
                    Object.assign(result.entries[id], patch);
                    return { book: result, resource: { binding: { name: 'private-book' } } };
                },
            },
            reloadWorlds: async () => {}, onChanged: () => {},
            dialogs: { toast: message => notices.push(message), normalizeError: error => error.message },
        });
        return { controller, character, saves, notices };
    }

    function button(pressed = false) {
        const attributes = { 'aria-pressed': String(pressed) };
        return { getAttribute: name => attributes[name], setAttribute: (name, value) => { attributes[name] = value; }, removeAttribute: name => { delete attributes[name]; } };
    }

    test('disabled entries remain visible; switches exist only in editing mode', () => {
        const { controller, character } = fixture();
        const browsing = controller.summary(character, false);
        assert.match(browsing, /Disabled/);
        assert.match(browsing, /is-disabled/);
        assert.doesNotMatch(browsing, /data-worldbook-toggle/);
        assert.doesNotMatch(browsing, /data-worldbook-delete-kind/);
        assert.doesNotMatch(browsing, /data-add-world-setting/);
        const editing = controller.summary(character, true);
        assert.equal((editing.match(/data-worldbook-toggle=/g) || []).length, 2);
        assert.match(editing, /data-worldbook-toggle="0" aria-pressed="true"/);
        assert.match(editing, /data-worldbook-toggle="1" aria-pressed="false"/);
        assert.doesNotMatch(editing, /type="checkbox"|role="switch"/);
        assert.match(editing, /data-worldbook-edit-kind/);
        assert.doesNotMatch(editing, /data-worldbook-delete-kind|data-delete-setting/);
        assert.match(editing, /data-add-world-setting/);
    });

    test('toggle saves only the disable field and restores control after failure', async () => {
        for (const saveError of [null, new Error('Rejected')]) {
            const { controller, saves } = fixture({ saveError });
            const control = button();
            await controller.toggleEntry('1', control);
            assert.deepEqual(saves, [{ name: 'book', id: '1', patch: { disable: false }, world: 'world-a' }]);
            assert.equal(control.getAttribute('aria-pressed'), String(!saveError));
            assert.equal(control.disabled, false);
        }
    });

    test('changing world while loading does not save to another world', async () => {
        const { controller, saves } = fixture({ switchWorld: true });
        const control = button();
        await controller.toggleEntry('1', control);
        assert.equal(saves.length, 0);
        assert.equal(control.getAttribute('aria-pressed'), 'false');
    });

    test('generating, generation starting during read, and busy saves block toggling', async () => {
        for (const options of [{ generating: true }, { startDuringLoad: true }, { busy: true }]) {
            const { controller, saves, notices } = fixture(options);
            const control = button();
            await controller.toggleEntry('1', control);
            assert.equal(saves.length, 0);
            assert.equal(control.getAttribute('aria-pressed'), 'false');
            assert.equal(notices.length, 1);
        }
    });

    test('toggle creates an isolated copy, preserves rules, rejects malformed state and stale revision', async t => {
        const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'nora-toggle-'));
        t.after(() => fs.rm(directory, { recursive: true, force: true }));
        const source = { entries: { 1: { disable: true, constant: false, key: ['rain'], content: 'Rule', depth: 7 } } };
        const text = JSON.stringify(source);
        await fs.writeFile(path.join(directory, 'shared.json'), text);
        const world = { world_id: 'a', knowledge: [{ resource_id: 'shared', ownership: 'external', binding: { name: 'shared' } }] };
        const input = { name: 'shared', entry_id: '1', patch: { disable: false }, expected_revision: crypto.createHash('sha256').update(text).digest('hex') };
        for (const value of ['false', null, 0]) {
            await assert.rejects(prepareWorldbookEntryEdit({ world, directory, input: { ...input, patch: { disable: value } } }), /Invalid Worldbook entry changes/);
        }
        await assert.rejects(prepareWorldbookEntryEdit({ world, directory, input: { ...input, expected_revision: 'stale' } }), /changed/);
        const result = await prepareWorldbookEntryEdit({ world, directory, input });
        assert.notEqual(result.resource.binding.name, 'shared');
        assert.deepEqual(result.book.entries[1], { ...source.entries[1], disable: false });
        assert.equal(await fs.readFile(path.join(directory, 'shared.json'), 'utf8'), text);
        assert.equal(result.resource.ownership, 'owned');
    });
});
