import { describe } from 'node:test';

// Await each domain block so its hooks and global fixtures finish before the next.

// nora-helper-character-persistence.test.mjs
await describe("helper character persistence", async () => {
    const { default: test } = await import("node:test");
    const { default: assert } = await import("node:assert/strict");
    const { default: fs } = await import("node:fs");
    const { default: vm } = await import("node:vm");
    const { createRequire } = await import("node:module");
    const adapter = await import("../../../native-extensions/JS-Slash-Runner/nora-control-adapter.js");
    const { createRuntimeControls } = await import("../public/scripts/nora-controls/runtime.js");
    const { transformCharacterPersistence } = await import("../../../native-extensions/JS-Slash-Runner/apply-character-persistence.mjs");
    const { transformDeferredEditor } = await import("../../../native-extensions/JS-Slash-Runner/apply-deferred-json-editor.mjs");
    const { transformWorldPreset } = await import("../../../native-extensions/JS-Slash-Runner/apply-world-preset.mjs");
    const { transformManagedRuntime } = await import("../../../native-extensions/JS-Slash-Runner/apply-managed-runtime.mjs");

    const require = createRequire(import.meta.url);
    const lodash = require('lodash');
    const bundle = fs.readFileSync(new URL('../../../native-extensions/JS-Slash-Runner/dist/index.js', import.meta.url), 'utf8');
    const start = bundle.indexOf('async function Rk(');
    const end = bundle.indexOf('var zk=', start);
    assert.ok(start >= 0 && end > start);

    test('Helper transforms coexist, are repeatable and reject an unknown save function', () => {
        const transforms = [transformManagedRuntime, transformCharacterPersistence, transformDeferredEditor, transformWorldPreset];
        for (const order of [transforms, [...transforms].reverse()]) {
            assert.equal(order.reduce((source, transform) => transform(source), bundle), bundle);
        }
        assert.throws(() => transformCharacterPersistence('unknown bundle'), /anchors/);
        assert.throws(() => transformCharacterPersistence(bundle.replace('async function Rk(e,t,n,r=!0){', 'async function Rk(e,t,n,r=!0){unknown();')), /function/);
        assert.throws(() => transformCharacterPersistence(bundle.replace('persistCharacterExtension } from', 'missingDependency } from')), /import/);
        assert.throws(() => transformCharacterPersistence(bundle.replace('k.makeFirst(A.CHARACTER_LIST_CHANGED,noraSyncCharacterOwner);', '')), /owner synchronization/);
    });

    test('shipped character scope switches same-name Worlds and reloads the matching scripts', async () => {
        const vue = fs.readFileSync(new URL('../../../native-extensions/JS-Slash-Runner/vendor/iframe/vue.runtime.global.prod.min.js', import.meta.url), 'utf8');
        const context = vm.createContext({ console });
        vm.runInContext(vue, context);
        const V = context.Vue;
        const cards = [
            { name: 'Same', avatar: 'a--nora-owned.png', scripts: [{ id: 'script-a', enabled: true }] },
            { name: 'Same', avatar: 'b--nora-owned.png', scripts: [{ id: 'script-b', enabled: false }] },
        ];
        const events = new Map();
        Object.assign(context, {
            b: cards, He: 0, M: V.ref, Gi: V.readonly, I: V.watch,
            nF: (_id, setup) => () => V.proxyRefs(setup()),
            iF: id => ({ scripts: structuredClone(cards[id].scripts) }),
            k: { makeFirst: (event, callback) => events.set(event, callback), on() {} },
            A: { CHAT_CHANGED: 'chat-changed', CHARACTER_LIST_CHANGED: 'character-list-changed' }, $: () => ({ on() {} }),
            window: { fetch() { throw new Error('World switching must not write or run scripts'); } },
            _d: () => ({ ignoreUpdates: callback => callback() }),
        });
        const from = bundle.indexOf('var oF='), to = bundle.indexOf('function sF(', from);
        assert.ok(from >= 0 && to > from, 'Review character-store bindings on upstream upgrades');
        vm.runInContext(bundle.slice(from, to), context);
        const store = context.oF();
        assert.equal(store.settings.scripts[0].id, 'script-a');
        context.He = 1;
        events.get('chat-changed')();
        await V.nextTick();
        assert.equal(store.id, 1);
        assert.equal(store.avatar, 'b--nora-owned.png');
        assert.equal(store.settings.scripts[0].id, 'script-b');
        assert.equal(store.settings.scripts[0].enabled, false);
        context.He = 0;
        events.get('chat-changed')();
        await V.nextTick();
        assert.equal(store.settings.scripts[0].id, 'script-a');
        const list = [{ name: 'Imported', avatar: 'imported.png', scripts: [] }, ...structuredClone(cards)];
        Object.assign(context, {
            characters: cards, this_chid: 0,
            fetch: async () => ({ ok: true, json: async () => list }),
            getRequestHeaders: () => ({}), DOMPurify: { sanitize: value => value },
            isNoraProductMode: () => true, humanizedDateTime: () => 'fixture',
            setCharacterId: id => { context.this_chid = id; context.He = id; },
            selectCharacterById: async () => {}, event_types: context.A,
            eventSource: { emit: async event => { assert.equal(event, context.A.CHARACTER_LIST_CHANGED, 'a library refresh must not replay chat-change listeners'); events.get(event)?.(); } },
        });
        const script = fs.readFileSync(new URL('../public/script.js', import.meta.url), 'utf8');
        const getFrom = script.indexOf('export async function getCharacters()');
        const getTo = script.indexOf('async function delChat(', getFrom);
        assert.ok(getFrom >= 0 && getTo > getFrom);
        vm.runInContext(script.slice(getFrom, getTo).replace('export async', 'async'), context);
        await context.getCharacters();
        await V.nextTick();
        assert.equal(store.id, 1, 'refreshing the library must update the index even when the current avatar is unchanged');
        assert.equal(store.avatar, 'a--nora-owned.png');
        assert.equal(store.settings.scripts[0].id, 'script-a', 'an index change must keep the same character scripts');
    });

    function fixture() {
        const card = { name: 'Same name', avatar: 'world-a-owned.png', data: { extensions: {} } };
        const writes = [];
        let fail = false;
        const context = vm.createContext({
            ...adapter, b: [card], He: 0, _: lodash, Sk: structuredClone,
            Ue: async () => {}, fe: () => ({}), xk: { serialize: x => x },
            $: () => ({ val() {} }), console,
            fetch: async (route, options) => { writes.push(options.body); return { ok: !fail, status: fail ? 500 : 200, text: async () => 'failed' }; },
        });
        vm.runInContext(bundle.slice(start, end), context);
        return { card, writes, context, set fail(value) { fail = value; }, write: (...args) => context.Rk(0, ...args) };
    }

    test('shipped Helper writes the actual avatar, not the display name', async () => {
        const f = fixture();
        await f.write('tavern_helper', { scripts: [{ id: 'database' }] });
        assert.equal(f.writes[0].avatar_url, 'world-a-owned.png');
    });

    test('extension saves preserve authored card fields through the real ST formatter', async () => {
        const characters = fs.readFileSync(new URL('../src/endpoints/characters.js', import.meta.url), 'utf8');
        const util = fs.readFileSync(new URL('../src/util.js', import.meta.url), 'utf8');
        const formatStart = characters.indexOf('function charaFormatData(');
        const mergeStart = util.indexOf('function isObject(');
        assert.ok(formatStart >= 0 && mergeStart >= 0);
        const context = vm.createContext({ _: lodash, tryParse: value => { try { return JSON.parse(value); } catch { return null; } },
            humanizedDateTime: () => 'fixture', console });
        vm.runInContext(util.slice(mergeStart, util.indexOf('export const color', mergeStart)).replace('export function', 'function')
            + characters.slice(formatStart, characters.indexOf('\n/**', formatStart)), context);
        for (const serialized of [false, true]) {
            const f = fixture();
            Object.assign(f.card.data, { system_prompt: 'system-kept', post_history_instructions: 'history-kept',
                character_book: { entries: [{ content: 'book-kept' }] }, authored_field: 'data-kept' });
            f.card.authored_field = 'top-kept';
            f.card.data.extensions.depth_prompt = { prompt: 'depth-kept', depth: 8, role: 'user' };
            if (serialized) f.card.json_data = JSON.stringify(f.card);
            await f.write('tavern_helper', { scripts: [] });
            const stored = JSON.parse(JSON.stringify(context.charaFormatData(f.writes[0], {})));
            assert.equal(stored.data.system_prompt, 'system-kept');
            assert.equal(stored.data.post_history_instructions, 'history-kept');
            assert.equal(stored.data.authored_field, 'data-kept');
            assert.equal(stored.authored_field, 'top-kept');
            assert.deepEqual(stored.data.character_book, f.card.data.character_book);
            assert.deepEqual(stored.data.extensions.depth_prompt, f.card.data.extensions.depth_prompt);
            assert.deepEqual(stored.data.extensions.tavern_helper, { scripts: [] });
            assert.equal(stored.json_data, undefined);
        }
    });

    test('failed writes reject and remain retryable without marking memory saved', async () => {
        const f = fixture(); f.fail = true;
        await assert.rejects(f.write('tavern_helper', { scripts: [] }));
        assert.equal(f.card.data.extensions.tavern_helper, undefined);
        f.fail = false;
        await f.write('tavern_helper', { scripts: [] });
        assert.equal(f.writes.length, 2);
    });

    test('a changed binding during hydration cannot write another world', async () => {
        const f = fixture();
        f.context.Ue = async () => { f.context.b[0] = { ...f.card, avatar: 'world-b-owned.png' }; };
        await assert.rejects(f.write('tavern_helper', { scripts: [] }));
        assert.equal(f.writes.length, 0);
    });

    test('missing avatar is rejected instead of inventing a file', async () => {
        const f = fixture(); delete f.card.avatar;
        await assert.rejects(f.write('tavern_helper', { scripts: [] }));
        assert.equal(f.writes.length, 0);
    });

    test('export-only write preserves live extension state', async () => {
        const f = fixture();
        await f.write('tavern_helper', { scripts: [] }, false);
        assert.equal(f.card.data.extensions.tavern_helper, undefined);
        assert.equal(f.writes[0].avatar_url, f.card.avatar);
    });

    test('concurrent extension writes preserve both fields and use one world', async () => {
        const f = fixture();
        await Promise.all([f.write('tavern_helper', { scripts: [] }), f.write('other', { enabled: true })]);
        const stored = JSON.parse(f.writes.at(-1).extensions);
        assert.deepEqual(stored, { tavern_helper: { scripts: [] }, other: { enabled: true } });
        assert.ok(f.writes.every(x => x.avatar_url === f.card.avatar));
    });

    test('export then restore writes again even though live data is unchanged', async () => {
        const f = fixture();
        f.card.data.extensions.tavern_helper = { scripts: [{ id: 'original' }] };
        await f.write('tavern_helper', { scripts: [] }, false);
        await f.write('tavern_helper', { scripts: [{ id: 'original' }] }, false);
        assert.equal(f.writes.length, 2);
        assert.equal(JSON.parse(f.writes[1].extensions).tavern_helper.scripts[0].id, 'original');
    });

    test('switch during request does not update the new world in memory', async () => {
        const f = fixture();
        const other = { ...f.card, avatar: 'other.png', data: { extensions: {} } };
        f.context.fetch = async () => { f.context.b[0] = other; return { ok: true }; };
        await assert.rejects(f.write('tavern_helper', { scripts: [] }));
        assert.deepEqual(other.data.extensions, {});
    });

    test('same-name worlds use separate files and a renamed display name is harmless', async () => {
        const f = fixture();
        const other = { ...f.card, avatar: 'other.png', data: { extensions: {} } };
        f.context.b.push(other);
        await f.context.Rk(1, 'tavern_helper', { scripts: [{ id: 'other' }] });
        f.card.name = 'Renamed';
        await f.write('tavern_helper', { scripts: [] });
        assert.deepEqual(f.writes.map(x => x.avatar_url), ['other.png', 'world-a-owned.png']);
        assert.equal(other.data.extensions.tavern_helper.scripts[0].id, 'other');
    });

    for (const changeAt of [null, 'flush', 'read']) {
        test(`control save verifies its captured world (${changeAt || 'stable'})`, async () => {
            let trees = [{ type: 'script', id: 'one', name: 'One', enabled: false, content: '' }];
            let disk;
            const ctx = { characterId: 0, characters: [{ avatar: 'owned.png' }],
                chatMetadata: { nora_world: { id: 'world' }, nora_session: { id: 'session' } },
                extensionSettings: {}, getRequestHeaders: () => ({}), saveSettingsStrict: async () => {} };
            const reads = [];
            const controls = createRuntimeControls({ getContext: () => ctx, story: { messages: { isGenerating: () => false } },
                assertIdle: () => {}, dispatch: () => ({ execute: async c => ({ status: 'completed', value: await c.run() }) }),
                globalRef: { TavernHelper: { getScriptTrees: () => structuredClone(trees), replaceScriptTrees: async next => { trees = next; },
                    noraControls: { scope: () => ({ source: 'card', ownerId: 0, enabled: false }), flush: async () => {
                        disk = structuredClone(trees);
                        if (changeAt === 'flush') ctx.chatMetadata.nora_world.id = 'other';
                    } } } },
                fetcher: async (url, options) => {
                    if (url.endsWith('/open-plan')) return { ok: true, json: async () => ({ plan: { world_id: 'world', runtime_card: { binding: { avatar: 'owned.png' }, ownership: 'owned' } } }) };
                    reads.push(JSON.parse(options.body).avatar_url);
                    if (changeAt === 'read') ctx.chatMetadata.nora_world.id = 'other';
                    return { ok: true, json: async () => ({ data: { extensions: { tavern_helper: { scripts: disk } } } }) };
                } });
            const base = { worldId: 'world', sessionId: 'session', confirm: true, allowScriptExecution: true };
            const list = await controls.execute({ ...base, action: 'scripts.list', params: { scope: 'character' } });
            const work = controls.execute({ ...base, action: 'scripts.enabled', params: { scope: 'character', id: 'one', enabled: true, expectedRevision: list.revision } });
            if (changeAt) await assert.rejects(work, { code: 'NORA_CONTROL_SCOPE_CHANGED' });
            else assert.equal((await work).persistence, 'native-save-completed');
            assert.deepEqual(reads, changeAt === 'flush' ? [] : ['owned.png']);
        });
    }
});

// nora-helper-world-identity.test.mjs
await describe("helper world identity", async () => {
    const { default: test } = await import("node:test");
    const { default: assert } = await import("node:assert/strict");
    const { default: fs } = await import("node:fs/promises");
    const { default: vm } = await import("node:vm");
    const { createWorldHelperIdentity } = await import("../public/scripts/nora-worlds/world-helper-identity.js");
    const { collectManagedExtensionCoreBridges } = await import("../build/generate-nora-runtime-assets.mjs");

    const helperUrl = new URL('../../../native-extensions/JS-Slash-Runner/dist/index.js', import.meta.url);
    const world = (id, avatar = 'same.png') => ({ world_id: id, name: '同名世界', runtime_card: { binding: { avatar } } });

    test('the shipped Helper identity import is included in the versioned extension bridge', async () => {
        const bridges = await collectManagedExtensionCoreBridges();
        assert.ok(bridges.includes('scripts/nora-worlds/world-helper-identity.js'));
    });

    test('World consent resolves authoritative bindings, not names, filenames or imported consent', () => {
        const identity = createWorldHelperIdentity();
        let worlds = [world('a'), world('b')];
        identity.configure(() => worlds);
        assert.equal(identity.resolve('same.png'), null, 'ambiguous bindings must not guess');
        assert.equal(identity.key('same.png', 'a'), 'nora-world:a');
        assert.equal(identity.key('same.png', 'b'), 'nora-world:b');
        assert.equal(identity.key('same.png', 'missing'), null);
        worlds = [world('a', 'renamed.png')];
        assert.equal(identity.key('renamed.png'), 'nora-world:a');
        assert.equal(identity.key('same.png', 'a'), null);
        for (const status of ['DELETING', 'DELETED']) {
            worlds[0].lifecycle = { status };
            assert.equal(identity.key('renamed.png', 'a'), null);
        }
        worlds[0].lifecycle = { status: 'FAILED', error: { deletion_pending: true } };
        assert.equal(identity.key('renamed.png', 'a'), null, 'a failed pending deletion cannot restore execution consent');
        worlds[0].lifecycle = { status: 'FAILED', error: { code: 'NORA_WORLD_RESOURCE_MISSING' } };
        assert.equal(identity.key('renamed.png', 'a'), 'nora-world:a', 'unrelated repair failures do not silently reset consent');
    });

    async function fixture() {
        const helper = await fs.readFile(helperUrl, 'utf8');
        const vue = await fs.readFile(new URL('../../../native-extensions/JS-Slash-Runner/vendor/iframe/vue.runtime.global.prod.min.js', import.meta.url), 'utf8');
        const identity = createWorldHelperIdentity(), worlds = [world('a'), world('b')];
        identity.configure(() => worlds);
        const handlers = new Map(), metadata = { nora_world: { id: 'a' } };
        const context = { console, noraHelperIdentity: identity, S: metadata, A: { CHAT_CHANGED: 'chat_changed' }, k: { on: (name, callback) => handlers.set(name, callback) } };
        vm.createContext(context); vm.runInContext(vue, context);
        const V = context.Vue;
        const settings = V.reactive({ script: { enabled: { characters: ['same.png', '同名世界'] }, popuped: { characters: [] } } });
        const store = V.reactive({ avatar: 'same.png', settings: { scripts: [{ id: 's', enabled: true, type: 'script' }] } });
        const lodash = items => ({ filter(fn) { items = items.filter(fn); return this; }, flatMap(fn) { items = items.flatMap(fn); return this; }, value: () => items });
        lodash.pull = (items, value) => { let index; while ((index = items.indexOf(value)) !== -1) items.splice(index, 1); };
        Object.assign(context, { uF: () => ({ settings }), oF: () => store, G: V.computed, M: V.ref,
            nF: (_id, create) => () => V.proxyRefs(create()), JO: item => item.type !== 'folder', _: lodash });
        const prefixStart = helper.indexOf('let noraHelperIdentityRevision;');
        assert.ok(prefixStart >= 0, 'managed Helper must use the World identity resolver');
        vm.runInContext(helper.slice(prefixStart, helper.indexOf('function publishTavernHelper(', prefixStart)), context);
        const start = helper.indexOf('function TI('), end = helper.indexOf('var EI=', start);
        vm.runInContext(helper.slice(start, end), context);
        const scope = context.TI('character')();
        const open = id => { metadata.nora_world.id = id; handlers.get('chat_changed')(); };
        return { context, identity, worlds, settings, store, scope, open };
    }

    test('shipped Helper isolates same-avatar Worlds, preserves consent across binding changes and keeps file sources intact', async () => {
        const f = await fixture();
        assert.equal(f.scope.enabled, false, 'legacy grants cannot silently grant World consent');
        f.scope.enabled = true;
        assert.ok(f.settings.script.enabled.characters.includes('nora-world:a'));
        assert.equal(f.scope.enabled_scripts.length, 1);
        assert.equal(f.scope.source, 'same.png', 'file and script APIs still use the ST binding');
        f.open('b'); assert.equal(f.scope.enabled_scripts.length, 0);
        f.open('a'); assert.equal(f.scope.enabled_scripts.length, 1);
        f.worlds[0].runtime_card.binding.avatar = 'changed.png';
        f.store.avatar = 'changed.png'; f.identity.changed();
        assert.equal(f.scope.enabled_scripts.length, 1);
        assert.equal(f.scope.source, 'changed.png');
        f.open('missing'); assert.equal(f.scope.enabled, false);
        f.scope.enabled = true;
        assert.equal(f.settings.script.enabled.characters.length, 3, 'unresolved World cannot grant permission');
        const helper = await fs.readFile(helperUrl, 'utf8');
        assert.ok(!helper.includes('t.value.script.enabled.characters.map(e=>e.endsWith(`.png`)'));
    });

    test('native Helper prompt captures the original World and does not enable another World after a switch', async () => {
        const f = await fixture(), calls = [];
        let finish;
        f.context.__NORA_CONFIRM_CHARACTER_CAPABILITIES__ = options => {
            calls.push(options);
            return new Promise(resolve => { finish = resolve; });
        };
        f.context.noraPromptCharacterScripts(f.settings, f.scope);
        f.open('b');
        await Promise.resolve();
        assert.equal(calls[0].worldId, 'a');
        assert.equal(calls[0].characterAvatar, 'same.png');
        finish(true); await Promise.resolve(); await Promise.resolve();
        assert.equal(f.scope.enabled, false, 'the Nora controller, not a late enabled=true, grants the captured World');
        assert.deepEqual([...f.settings.script.popuped.characters], ['nora-world:a']);
    });

    test('shipped Helper revokes effective consent until a failed deletion is resolved', async () => {
        const f = await fixture();
        f.scope.enabled = true;
        f.worlds[0].lifecycle = { status: 'FAILED', error: { deletion_pending: true } };
        f.identity.changed();
        assert.equal(f.scope.enabled, false);
        assert.equal(f.scope.enabled_scripts.length, 0);
        assert.ok(f.settings.script.enabled.characters.includes('nora-world:a'), 'do not destroy stored consent during a retryable deletion');
    });
});
