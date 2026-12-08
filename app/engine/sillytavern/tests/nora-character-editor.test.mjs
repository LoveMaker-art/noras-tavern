import './fixtures/nora-zh-locale.mjs';
import { describe } from 'node:test';

// Await each domain block so its hooks and global fixtures finish before the next.

// nora-empty-cast.test.mjs
await describe("empty cast", async () => {
    const { default: test } = await import("node:test");
    const { default: assert } = await import("node:assert/strict");
    const { createPanelController } = await import("../../../native-extensions/nora-ui/panel-controller.js");

    function fixture(description = '') {
        const body = { innerHTML: '' };
        let edit;
        const opened = [];
        const card = { name: 'World card', description };
        const panel = createPanelController({
            select: () => body,
            selectAll: selector => selector === '[data-edit-section="cast"]'
                ? [{ addEventListener: (_event, handler) => { edit = handler; } }] : [],
            escapeHtml: String, icons: {}, settings: () => ({}),
            readState: () => ({ activeCharacterId: 0 }),
            activeWorldModel: () => ({ id: 'world', storyContext: { characters: [] } }),
            currentCharacter: () => card, characterField: (value, key) => value?.[key],
            currentWorldPersona: () => ({}), worldbookSummary: () => '', worldbookController: { open() {} },
            closeDrawers() {}, openCharacterEditor: id => opened.push(id),
        });
        panel.render();
        return { body, panel, opened, edit: () => edit({ stopPropagation() {} }) };
    }

    test('empty cast has no whole-card editor and keeps the add-character route', () => {
        const f = fixture();
        assert.doesNotMatch(f.body.innerHTML, /data-cast-edit=/);
        f.edit();
        assert.doesNotMatch(f.body.innerHTML, /data-cast-edit=|emptyEditRow/);
        assert.match(f.body.innerHTML, /data-action="add-character"/);
        f.panel.runAction('add-character');
        assert.deepEqual(f.opened, ['new-world-character']);
        f.edit();
        assert.doesNotMatch(f.body.innerHTML, /data-action="add-character"/);
    });

    test('nonempty legacy card profile retains its editor and injection switch', () => {
        const f = fixture('Existing character profile');
        f.edit();
        assert.match(f.body.innerHTML, /data-cast-edit="0"/);
        assert.match(f.body.innerHTML, /data-cast-toggle="card-profile"/);
    });
});

// nora-character-editor.test.mjs
await describe("character editor", async () => {
    const { default: assert } = await import("node:assert/strict");
    const { default: test } = await import("node:test");
    const { createCharacterController } = await import("../../../native-extensions/nora-ui/character-controller.js");

    test('new-character editor submits a real World array mutation with distinct keyword lines', async (t) => {
        const OriginalFormData = globalThis.FormData;
        globalThis.FormData = class { constructor(form) { this.values = form.values; } get(key) { return this.values[key] ?? null; } };
        t.after(() => { globalThis.FormData = OriginalFormData; });
        const controls = new Map();
        const element = (key) => {
            if (!controls.has(key)) controls.set(key, { value: 'triggered', handlers: {},
                addEventListener(event, handler) { this.handlers[event] = handler; }, querySelector: element });
            return controls.get(key);
        };
        const form = element('form');
        const modes = ['constant', 'triggered'].map(mode => Object.assign(element(`mode:${mode}`), {
            dataset: { characterMode: mode }, classList: { toggle() {} },
        }));
        form.querySelector = key => key === '[data-delete-character]' ? null : element(key);
        form.values = { name: '商人', description: '维修机械', personality: '谨慎', activationMode: 'triggered',
            activationKeys: '机械商店\r\n商人', secondaryKeys: '进入\n交谈', selectiveLogic: '0', scanDepth: '4', sticky: '2', cooldown: '0', delay: '0' };
        const commands = [];
        let html = '';
        let refreshed = 0;
        let world = { id: 'world:test', revision: 7 };
        const controller = createCharacterController({
            cards: { updateCharacter() { throw new Error('Must not overwrite a legacy card'); } },
            operations: { isBusy: () => false, run: async (_key, fn) => fn() },
            dialogs: { open: (_title, content) => { html = content; return {}; },
                protectForm: form => { assert.ok(form); return { release() {}, leave: action => action() }; },
                close() {}, toast() {}, normalizeError: error => error.message },
            readState: () => ({}), settings: () => ({}),
            characterField: (character, key) => character.data?.[key] || '',
            select: () => form, selectAll: selector => selector === '[data-character-mode]' ? modes : [], escapeHtml: value => String(value ?? ''), icons: {},
            reloadWorlds: async () => {}, refresh: () => refreshed++, activeWorldModel: () => world,
            updateWorld: async (...args) => { commands.push(args); },
        });
        controller.openEditor('new-world-character');
        assert.match(html, /activationMode/);
        assert.match(html, /triggered/);
        assert.match(html, /nora-mode-switch/);
        assert.match(html, /nora-form-actions/);
        assert.match(html, /data-cancel-character/);
        modes[0].handlers.click();
        assert.equal(element('[data-character-trigger]').hidden, true);
        modes[1].handlers.click();
        assert.equal(element('[data-character-trigger]').hidden, false);
        assert.equal(element('[name="activationMode"]').value, 'triggered');
        await form.handlers.submit({ preventDefault() {}, currentTarget: form });
        assert.equal(commands.length, 1);
        const [command, options] = commands[0];
        assert.equal(command.character.operation, 'create');
        assert.match(command.character.id, /^character:/);
        assert.deepEqual(command.character.patch.activation.keys, ['机械商店', '商人']);
        assert.deepEqual(command.character.patch.activation.secondaryKeys, ['进入', '交谈']);
        assert.equal(command.character.patch.activation.scanDepth, 4);
        assert.equal(options.expectedRevision, 7);
        assert.equal(refreshed, 1);
        controller.openEditor('new-world-character');
        world = { id: 'world:other', revision: 1 };
        await form.handlers.submit({ preventDefault() {}, currentTarget: form });
        assert.equal(commands.length, 1, 'stale editor cannot mutate another World');
        world = { id: 'world:test', revision: 7 };
        controller.openEditor('new-world-character');
        form.values.description = '{{char::missing}}';
        await form.handlers.submit({ preventDefault() {}, currentTarget: form });
        assert.equal(commands.length, 1, 'unresolved references cannot be silently saved through the editor');
    });
});

// nora-character-settings.test.mjs
await describe("character settings", async () => {
    const { default: assert } = await import("node:assert/strict");
    const { default: test } = await import("node:test");
    const { default: fs } = await import("node:fs");
    const { default: vm } = await import("node:vm");
    const { createStoryContext, editStoryCharacter, normalizeStoryContext, renderStoryContext } = await import("../public/scripts/nora-worlds/story-context.js");
    const { getWorldCharacterEntries, setWorldCharacterContext } = await import("../public/scripts/nora-worlds/character-activation.js");

    function add(context, id, name, activation) {
        return editStoryCharacter(context, { operation: 'create', id, patch: {
            name, description: '{{char}} repairs machines for {{user}}.', personality: 'cautious', activation,
        } });
    }

    test('multiple profiles: create/edit/delete preserve other profiles and do not mutate input', () => {
        const initial = createStoryContext({ name: 'Player', description: 'commander' });
        let context = add(initial, 'actor:a', 'Alice', { mode: 'constant' });
        context = add(context, 'actor:b', 'Bob', { mode: 'triggered', keys: ['shop'] });
        const saved = structuredClone(context);
        context = editStoryCharacter(context, { id: 'actor:a', patch: { personality: 'cheerful' } });
        assert.equal(initial.characters.length, 0);
        assert.equal(saved.characters[0].profile.personality.summary, 'cautious');
        assert.deepEqual(context.characters[1], saved.characters[1]);
        context.relationships.push({ id: 'edge:ab', participants: ['actor:a', 'actor:b'], description: 'friends' });
        context = editStoryCharacter(context, { id: 'actor:a', operation: 'delete' });
        assert.deepEqual(context.characters.map(x => x.id), ['actor:b']);
        assert.equal(context.relationships.length, 0);
        assert.equal(context.player.profile.identity.name, 'Player');
    });

    test('triggered profiles never leak into constant context; own char macro binds per actor', () => {
        let context = add(createStoryContext(), 'actor:a', 'Alice', { mode: 'constant' });
        context = add(context, 'actor:b', 'Bob', { mode: 'triggered', keys: ['shop'], sticky: 2 });
        context.relationships.push({ id: 'edge:ab', participants: ['actor:a', 'actor:b'], description: 'secret-friendship' });
        const prompt = renderStoryContext(context);
        assert.match(prompt, /Alice repairs machines for \{\{user\}\}/);
        assert.match(prompt, /secret-friendship/);
        assert.doesNotMatch(prompt, /Bob repairs machines/);
        setWorldCharacterContext(context, 'world:one');
        const entries = getWorldCharacterEntries();
        assert.equal(entries.length, 1);
        assert.equal(entries[0].uid, 'actor:b');
        assert.equal(entries[0].world, 'nora-characters:world:one');
        assert.equal(entries[0].sticky, 2);
        assert.match(entries[0].content, /Bob repairs machines/);
        assert.match(entries[0].content, /secret-friendship/);
        assert.doesNotMatch(entries[0].content, /Alice repairs machines/);
        assert.equal(entries[0].preventRecursion, true);
        assert.equal(entries[0].useProbability, false);
        // A consumer must not mutate the live projection through returned scan entries.
        entries[0].key.push('mutated');
        assert.deepEqual(getWorldCharacterEntries()[0].key, ['shop']);
        setWorldCharacterContext(null);
        assert.deepEqual(getWorldCharacterEntries(), []);
    });

    test('relationships follow the selected actor, not the other actor activation or presence', () => {
        let context = add(createStoryContext({ name: 'Player' }), 'actor:a', 'Alice', { mode: 'constant' });
        context = add(context, 'actor:b', 'Bob', { mode: 'triggered', keys: ['shop'] });
        context = add(context, 'actor:c', 'Carol', { mode: 'triggered', keys: ['gate'] });
        context = add(context, 'actor:d', 'Dan', { mode: 'triggered', keys: ['harbor'] });
        context.relationships = [
            { id: 'edge:ab', participants: ['actor:a', 'actor:b'], description: 'friends' },
            { id: 'edge:bc', participants: ['actor:b', 'actor:c'], description: 'owes money' },
            { id: 'edge:cd', participants: ['actor:c', 'actor:d'], description: 'siblings' },
            { id: 'edge:uc', participants: ['__user__', 'actor:c'], description: 'neighbors' },
        ];
        const saved = structuredClone(context);
        const payload = prompt => JSON.parse(prompt.slice(prompt.indexOf('\n') + 1));
        const constant = payload(renderStoryContext(context));
        assert.deepEqual(constant.characters.map(x => x.id), ['actor:a']);
        assert.deepEqual(constant.relationships.map(x => x.id), ['edge:ab', 'edge:uc']);
        assert.deepEqual(constant.referenced_characters, [{ id: 'actor:b', name: 'Bob' }, { id: 'actor:c', name: 'Carol' }]);
        setWorldCharacterContext(context, 'world:relations');
        try {
            const entries = getWorldCharacterEntries();
            const bob = payload(entries.find(x => x.uid === 'actor:b').content);
            assert.deepEqual(bob.characters.map(x => x.id), ['actor:b']);
            assert.deepEqual(bob.relationships.map(x => x.id), ['edge:ab', 'edge:bc']);
            assert.deepEqual(bob.referenced_characters, [{ id: 'actor:a', name: 'Alice' }, { id: 'actor:c', name: 'Carol' }]);
            assert.ok(!('player' in bob));
            const both = payload(renderStoryContext(context, { characterIds: ['actor:b', 'actor:c'], includePlayer: false }));
            assert.equal(both.relationships.filter(x => x.id === 'edge:bc').length, 1);
            assert.deepEqual(payload(renderStoryContext(context, { characterIds: [], includePlayer: false })).relationships, []);
            assert.deepEqual(context, saved, 'projection must not change profiles, activation or state');
        } finally { setWorldCharacterContext(null); }
    });

    test('old contexts remain constant; invalid modes, empty trigger keys and duplicate IDs are rejected', () => {
        const context = add(createStoryContext(), 'actor:a', 'Alice', { mode: 'constant' });
        delete context.characters[0].activation;
        assert.match(renderStoryContext(context), /Alice/);
        assert.deepEqual(normalizeStoryContext(context), context);
        assert.throws(() => add(context, 'actor:b', 'Bob', { mode: 'triggered', keys: [] }));
        assert.throws(() => add(context, 'actor:a', 'Duplicate', { mode: 'constant' }));
        assert.throws(() => add(context, '__user__', 'Impersonate', { mode: 'constant' }));
        assert.throws(() => add(context, 'actor:b', 'Bob', { mode: 'unknown' }));
        assert.throws(() => add(context, 'actor:b', 'Bob', { mode: 'triggered', keys: ['x'], scanDepth: -1 }));
    });

    test('projected characters use the actual ST scanner for match, non-match, secondary keys and budget', async () => {
        const source = fs.readFileSync(new URL('../public/scripts/world-info.js', import.meta.url), 'utf8');
        function declaration(marker) {
            const start = source.indexOf(marker);
            assert.ok(start >= 0);
            return source.slice(start, source.indexOf('\n}', start) + 2).replace(/^export /, '');
        }
        let context = add(createStoryContext(), 'actor:b', 'Bob', {
            mode: 'triggered', keys: ['shop'], secondaryKeys: ['enter'], selectiveLogic: 0, scanDepth: 1,
        });
        context = add(context, 'actor:c', 'Carol', { mode: 'triggered', keys: ['Carol'] });
        context.relationships.push({ id: 'edge:bc', participants: ['actor:b', 'actor:c'], description: 'owes money' });
        setWorldCharacterContext(context, 'world:scan');
        const sandbox = {
            console: { debug() {}, log() {}, warn() {}, error() {} },
            scan_state: { NONE: 0, INITIAL: 1, RECURSION: 2, MIN_ACTIVATIONS: 3 },
            world_info_logic: { AND_ANY: 0, NOT_ALL: 1, NOT_ANY: 2, AND_ALL: 3 },
            world_info_position: { before: 0, after: 1 }, MAX_SCAN_DEPTH: 1000, DEFAULT_DEPTH: 4,
            world_info_depth: 2, world_info_case_sensitive: false, world_info_match_whole_words: false,
            world_info_budget: 25, world_info_budget_cap: 0, world_info_max_recursion_steps: 0,
            world_info_recursive: true, world_info_min_activations: 0, world_info_min_activations_depth_max: 0,
            world_info_overflow_alert: false, extension_settings: {}, chat_metadata: {}, shouldWIAddPrompt: false,
            defaultGlobalScanData: {}, getContext: () => ({ extensionPrompts: {} }),
            getSortedEntries: async () => getWorldCharacterEntries().map(entry => ({ decorators: [], hash: 123, ...entry })),
            parseRegexFromString: () => null, substituteParams: value => value,
            getTokenCountAsync: async value => Math.ceil(value.length / 4),
            shouldSuppressNoraMvuUpdateEntryForMainPrompt: () => false,
            filterByInclusionGroups() {}, eventSource: { emit: async () => {} }, event_types: {},
            sortFn: (a, b) => b.order - a.order, getRegexedString: value => value, regex_placement: { WORLD_INFO: 0 },
            saveMetadata() {}, getCurrentChatId: () => 'scan-test',
        };
        vm.createContext(sandbox);
        vm.runInContext([
            declaration('class WorldInfoBuffer'), declaration('class WorldInfoTimedEffects'),
            declaration('export async function checkWorldInfo'),
            'globalThis.scan = checkWorldInfo;',
        ].join('\n'), sandbox);
        const scan = (messages, budget = 32000) => sandbox.scan(messages, budget, true, {});
        assert.equal((await scan(['hello'])).allActivatedEntries.size, 0);
        assert.equal((await scan(['shop'])).allActivatedEntries.size, 0);
        assert.equal((await scan(['hello', 'enter shop'])).allActivatedEntries.size, 0);
        const matched = await scan(['enter shop']);
        assert.equal(matched.allActivatedEntries.size, 1);
        assert.match(matched.worldInfoBefore, /Bob repairs machines/);
        assert.match(matched.worldInfoBefore, /owes money/);
        assert.match(matched.worldInfoBefore, /Carol/);
        assert.doesNotMatch(matched.worldInfoBefore, /Carol repairs machines/);
        const both = await scan(['enter shop Carol']);
        assert.equal(both.allActivatedEntries.size, 2);
        assert.match(both.worldInfoBefore, /Carol repairs machines/);
        assert.equal((await scan(['enter shop'], 4)).allActivatedEntries.size, 0);
        assert.equal((await scan(['enter shop'])).allActivatedEntries.size, 1);
        context = editStoryCharacter(context, { id: 'actor:b', patch: { activation: { ...context.characters[0].activation, enabled: false } } });
        setWorldCharacterContext(context, 'world:scan');
        assert.equal((await scan(['enter shop'])).allActivatedEntries.size, 0, 'disabled roles cannot activate even on matching keywords');
        context = editStoryCharacter(context, { id: 'actor:b', patch: { activation: { ...context.characters[0].activation, enabled: true } } });
        setWorldCharacterContext(context, 'world:scan');
        assert.equal((await scan(['enter shop'])).allActivatedEntries.size, 1, 'reenabled roles retain their original rules');
        setWorldCharacterContext(null);
        assert.equal((await scan(['enter shop'])).allActivatedEntries.size, 0);
    });
});

// nora-character-toggle.test.mjs
await describe("character toggle", async () => {
    const { default: assert } = await import("node:assert/strict");
    const { default: test } = await import("node:test");
    const { default: fs } = await import("node:fs");
    const { default: vm } = await import("node:vm");
    const { createStoryContext, editStoryCharacter, normalizeCharacterActivation, renderStoryContext } = await import("../public/scripts/nora-worlds/story-context.js");
    const { setWorldCharacterContext, getWorldCharacterEntries, isWorldCardProfileEnabled } = await import("../public/scripts/nora-worlds/character-activation.js");
    const { createCharacterController } = await import("../../../native-extensions/nora-ui/character-controller.js");

    function fixture() {
        let context = createStoryContext();
        for (const [id, activation] of [['alice', { mode: 'constant' }], ['bob', {
            mode: 'triggered', keys: ['shop'], secondaryKeys: ['enter'], sticky: 2, cooldown: 3,
        }]]) context = editStoryCharacter(context, { id, operation: 'create', patch: { name: id, description: `${id}-private-profile`, activation } });
        context.relationships.push({ id: 'friends', participants: ['alice', 'bob'], description: 'private-relation' });
        return context;
    }

    test('disable suppresses constant, explicit, relationship and triggered injections without deleting data', () => {
        const original = fixture();
        let context = original;
        for (const character of original.characters) {
            context = editStoryCharacter(context, { id: character.id, patch: { activation: { ...character.activation, enabled: false } } });
        }
        assert.doesNotMatch(renderStoryContext(context), /private-profile|private-relation/);
        assert.doesNotMatch(renderStoryContext(context, { characterIds: ['alice', 'bob'], includePlayer: false }), /private-profile|private-relation/);
        setWorldCharacterContext(context, 'world:test');
        try {
            assert.deepEqual(getWorldCharacterEntries(), []);
            for (const character of context.characters) {
                context = editStoryCharacter(context, { id: character.id, patch: { activation: { ...character.activation, enabled: true } } });
            }
            assert.match(renderStoryContext(context), /alice-private-profile/);
            assert.doesNotMatch(renderStoryContext(context), /bob-private-profile/);
            setWorldCharacterContext(context, 'world:test');
            assert.equal(getWorldCharacterEntries()[0].sticky, 2);
            assert.equal(getWorldCharacterEntries()[0].cooldown, 3);
            assert.deepEqual(getWorldCharacterEntries()[0].key, ['shop']);
            assert.match(getWorldCharacterEntries()[0].content, /bob-private-profile/);
            assert.deepEqual(context.relationships, original.relationships);
            assert.deepEqual(context.characters.map(x => x.profile), original.characters.map(x => x.profile));
        } finally { setWorldCharacterContext(null); }
        for (const enabled of [null, 0, 'false', undefined]) {
            assert.throws(() => normalizeCharacterActivation({ mode: 'constant', enabled }));
        }
        assert.equal(normalizeCharacterActivation().mode, 'constant');
        assert.match(renderStoryContext(original), /alice-private-profile/);
    });

    test('toggle saves revision-guarded World mutation and preserves other characters and trigger rules', async () => {
        let world = { id: 'world:test', revision: 3, storyContext: fixture() };
        const original = structuredClone(world);
        let generating = false; let busy = false; let fail = false; let duringRun = () => {};
        let writes = 0; const notices = [];
        const attrs = new Map();
        const control = { disabled: false, setAttribute: (k, v) => attrs.set(k, v), removeAttribute: k => attrs.delete(k) };
        const controller = createCharacterController({
            activeWorldModel: () => world, isGenerating: () => generating,
            operations: { isBusy: () => busy, run: async (_key, fn) => { duringRun(); return fn(); } },
            dialogs: { toast: text => notices.push(text), normalizeError: error => error.message },
            reloadWorlds: async () => {}, refresh() {},
            updateWorld: async (command, options) => {
                if (fail) throw new Error('revision conflict');
                assert.equal(options.expectedRevision, world.revision);
                world = { ...world, revision: world.revision + 1, storyContext: editStoryCharacter(world.storyContext, command.character) };
                writes++;
            },
        });
        await controller.toggleInjection('world-character:bob', control);
        assert.equal(writes, 1);
        assert.equal(world.storyContext.characters[1].activation.enabled, false);
        assert.deepEqual(world.storyContext.characters[0], original.storyContext.characters[0]);
        await controller.toggleInjection('world-character:bob', control);
        assert.equal(world.storyContext.characters[1].activation.enabled, true);
        assert.deepEqual(world.storyContext.characters[1].activation.keys, ['shop']);
        assert.equal(world.storyContext.characters[1].activation.sticky, 2);
        const saved = structuredClone(world);
        fail = true;
        await controller.toggleInjection('world-character:bob', control);
        assert.deepEqual(world, saved);
        assert.match(notices.at(-1), /revision conflict/);
        fail = false; generating = true;
        await controller.toggleInjection('world-character:bob', control);
        generating = false; busy = true;
        await controller.toggleInjection('world-character:bob', control);
        busy = false; duringRun = () => { generating = true; };
        await controller.toggleInjection('world-character:bob', control);
        generating = false; duringRun = () => { world = { ...world, id: 'world:other' }; };
        await controller.toggleInjection('world-character:bob', control);
        await controller.toggleInjection(0, control);
        assert.equal(writes, 2, 'busy, generation races, changed World and legacy rows cannot write');
        assert.equal(control.disabled, false);
        assert.equal(attrs.has('aria-busy'), false);
        assert.deepEqual(original.storyContext, fixture(), 'source data stays intact');
    });

    test('original card toggle reaches the actual prompt field getters without changing card data or greetings', () => {
        const source = fs.readFileSync(new URL('../public/script.js', import.meta.url), 'utf8');
        assert.match(source, /import \{ isWorldCardProfileEnabled \} from '.\/scripts\/nora-worlds\/character-activation.js'/);
        const start = source.indexOf('export function getCharacterCardFieldsLazy(');
        const code = source.slice(start, source.indexOf('\n}', start) + 2).replace('export ', '');
        const card = { description: 'DESC', personality: 'PERSONALITY', scenario: 'SCENE', first_mes: 'OPENING', mes_example: 'EXAMPLE',
            data: { system_prompt: 'SYSTEM', extensions: { depth_prompt: { prompt: 'DEPTH' } } } };
        const snapshot = structuredClone(card);
        const sandbox = { characters: [card, card], this_chid: 0, chat_metadata: { nora_world: { id: 'world:a' } },
            power_user: { persona_description: 'PLAYER', prefer_character_prompt: true }, baseChatReplace: value => value,
            isWorldCardProfileEnabled, createLazyFields: resolvers => Object.fromEntries(Object.entries(resolvers).map(([key, get]) => [key, get()])),
        };
        vm.createContext(sandbox);
        vm.runInContext(code, sandbox);
        const fields = () => sandbox.getCharacterCardFieldsLazy();
        setWorldCharacterContext({ ...fixture(), card_profile_enabled: false }, 'world:a');
        try {
            for (const key of ['description', 'personality', 'scenario']) assert.equal(fields()[key], '');
            assert.equal(fields().firstMessage, 'OPENING');
            assert.equal(fields().mesExamples, 'EXAMPLE');
            assert.equal(fields().system, 'SYSTEM');
            assert.equal(fields().charDepthPrompt, 'DEPTH');
            assert.equal(fields().persona, 'PLAYER');
            assert.equal(sandbox.getCharacterCardFieldsLazy({ chid: 1 }).description, 'DESC');
            sandbox.chat_metadata.nora_world.id = 'world:b';
            assert.equal(fields().description, 'DESC', 'shared card in another World is unaffected');
            sandbox.chat_metadata.nora_world.id = 'world:a';
            setWorldCharacterContext({ ...fixture(), card_profile_enabled: true }, 'world:a');
            assert.equal(fields().description, 'DESC');
            setWorldCharacterContext({ ...fixture(), card_format: 'nora-world-card/2', card_profile_enabled: true }, 'world:a');
            assert.equal(fields().description, '', 'World summary never becomes a model character description');
            assert.equal(fields().firstMessage, 'OPENING');
            assert.equal(fields().mesExamples, 'EXAMPLE');
            assert.equal(fields().scenario, 'SCENE', 'explicit live world background keeps its own injection path');
            assert.match(renderStoryContext({ ...fixture(), card_format: 'nora-world-card/2' }), /alice-private-profile/);
            assert.doesNotMatch(renderStoryContext({ ...fixture(), card_format: 'nora-world-card/2' }), /DESC/);
            assert.equal(sandbox.getCharacterCardFieldsLazy({ chid: 1 }).description, 'DESC', 'other cards retain legacy access');
            setWorldCharacterContext(fixture(), 'world:a');
            assert.equal(fields().personality, 'PERSONALITY', 'old worlds default to enabled');
            setWorldCharacterContext({ ...fixture(), removed_card_fields: ['scenario'] }, 'world:a');
            assert.equal(fields().scenario, '', 'removed background must not fall back to the original card');
            assert.equal(fields().description, 'DESC');
            setWorldCharacterContext({ ...fixture(), card_profile_enabled: true, removed_card_fields: ['description', 'personality', 'scenario'] }, 'world:a');
            assert.equal(fields().description, '', 'reenabling injection does not resurrect a removed setting');
            assert.equal(fields().firstMessage, 'OPENING');
            setWorldCharacterContext(null);
            assert.equal(fields().scenario, 'SCENE', 'leaving a World resets the projection');
            assert.deepEqual(card, snapshot);
        } finally { setWorldCharacterContext(null); }
    });

    test('original card UI toggle saves a world-level boolean even when no independent cast exists', async () => {
        let world = { id: 'world:legacy', revision: 7 };
        const writes = [];
        const controller = createCharacterController({ activeWorldModel: () => world,
            operations: { isBusy: () => false, run: async (_key, fn) => fn() },
            dialogs: { toast() {}, normalizeError: error => error.message }, refresh() {}, reloadWorlds: async () => {},
            updateWorld: async (patch, options) => {
                assert.equal(options.expectedRevision, world.revision);
                writes.push(patch);
                world = { ...world, revision: world.revision + 1, storyContext: { ...createStoryContext(), card_profile_enabled: patch.cardProfileEnabled } };
            },
        });
        const control = { disabled: false, setAttribute() {}, removeAttribute() {} };
        await controller.toggleInjection('card-profile', control);
        await controller.toggleInjection('card-profile', control);
        assert.deepEqual(writes, [{ cardProfileEnabled: false }, { cardProfileEnabled: true }]);
    });
});

// nora-character-references.test.mjs
await describe("character references", async () => {
    const { default: assert } = await import("node:assert/strict");
    const { default: test } = await import("node:test");
    const { default: fs } = await import("node:fs");
    const { default: vm } = await import("node:vm");
    const { characterReference, resolveCharacterReferences } = await import("../public/scripts/nora-worlds/character-references.js");
    const { createStoryContext, editStoryCharacter, renderStoryContext } = await import("../public/scripts/nora-worlds/story-context.js");
    const { setWorldCharacterContext, resolveWorldCharacterReference, validateWorldCharacterReferences, getWorldCharacterEntries } = await import("../public/scripts/nora-worlds/character-activation.js");
    const { createPanelController } = await import("../../../native-extensions/nora-ui/panel-controller.js");

    function context() {
        let value = createStoryContext({ name: 'Player' });
        value = editStoryCharacter(value, { operation: 'create', id: 'character:a', patch: { name: '莉娜', description: '{{char}}信任{{char::character:b}}。' } });
        return editStoryCharacter(value, { operation: 'create', id: 'character:b', patch: {
            name: '白羽', description: '保密背景', activation: { mode: 'triggered', keys: ['医务室'] },
        } });
    }

    test('stable references survive reorder, rename and serialization without rewriting source', () => {
        let value = context();
        const reference = characterReference('character:b');
        assert.equal(reference, '{{char::character:b}}');
        assert.equal(resolveCharacterReferences(reference, value.characters), '白羽');
        value.characters.reverse();
        value = editStoryCharacter(value, { id: 'character:b', patch: { name: '新名字' } });
        value = JSON.parse(JSON.stringify(value));
        assert.equal(resolveCharacterReferences(reference, value.characters), '新名字');
        assert.equal(resolveCharacterReferences('{{char}}/{{user}}', value.characters), '{{char}}/{{user}}');
        assert.match(value.characters[1].profile.identity.description, /\{\{char::character:b\}\}/);
        assert.throws(() => characterReference('a}}bad'), /Invalid/);
    });

    test('deleted, missing and out-of-world references are explicit; never array lookup or auto-activation', () => {
        const value = context();
        const saved = structuredClone(value);
        setWorldCharacterContext(value, 'world:a');
        const prompt = renderStoryContext(value);
        assert.match(prompt, /莉娜信任白羽/);
        assert.doesNotMatch(prompt, /保密背景/);
        assert.deepEqual(value, saved);
        assert.equal(getWorldCharacterEntries()[0].constant, false);
        assert.match(getWorldCharacterEntries()[0].content, /保密背景/);
        assert.throws(() => validateWorldCharacterReferences('{{char::0}}'), /无效人物引用/);
        setWorldCharacterContext(editStoryCharacter(value, { operation: 'delete', id: 'character:b' }), 'world:a');
        assert.match(resolveWorldCharacterReference('character:b'), /无效人物引用/);
        setWorldCharacterContext(createStoryContext(), 'world:b');
        assert.match(resolveWorldCharacterReference('character:a'), /无效人物引用/);
        setWorldCharacterContext(null);
        assert.match(resolveWorldCharacterReference('character:a'), /无效人物引用/);
    });

    test('legacy ST macro evaluator resolves ID references and preserves ordinary char/user', () => {
        setWorldCharacterContext(context());
        const source = fs.readFileSync(new URL('../public/scripts/macros.js', import.meta.url), 'utf8');
        const start = source.indexOf('export function evaluateMacros(');
        const fn = source.slice(start, source.indexOf('\n}', start) + 2).replace('export ', '');
        const noMacro = () => ({ regex: /NEVER_MATCH_THIS_TEST/g, replace: () => '' });
        const sandbox = { resolveWorldCharacterReference, console,
            MacrosParser: { populateEnv() {}, sanitizeMacroValue: String }, uuidv4: () => 'nonce',
            escapeRegex: value => value, getDiceRollMacro: noMacro, getInstructMacros: () => [], getVariableMacros: () => [],
            getTimeDiffMacro: noMacro, getBannedWordsMacro: noMacro, getRandomReplaceMacro: noMacro, getPickReplaceMacro: noMacro,
        };
        vm.createContext(sandbox);
        vm.runInContext(fn, sandbox);
        assert.equal(sandbox.evaluateMacros('{{char}}/{{user}}/{{char::character:b}}', { char: 'World Card', user: 'Player' }), 'World Card/Player/白羽');
        assert.equal(sandbox.evaluateMacros('{{char::character:b}}', {}, value => `<${value}>`), '<白羽>');
        assert.match(sandbox.evaluateMacros('{{char::missing}}', {}), /无效人物引用/);
        setWorldCharacterContext(null);
    });

    test('new ST macro registry accepts an optional stable ID, keeping zero-argument char unchanged', () => {
        setWorldCharacterContext(context());
        const source = fs.readFileSync(new URL('../public/scripts/macros/engine/MacroRegistry.js', import.meta.url), 'utf8');
        const registrySource = source.replace(/^import .*;\n/gm, '').replace(/^export \{.*\};\n/gm, '').replace(/^export /gm, '');
        const sandbox = { console, resolveWorldCharacterReference,
            MACRO_IDENTIFIER_PATTERN: /^[a-zA-Z][a-zA-Z0-9_]*$/,
            isFalseBoolean: value => value === 'false', isTrueBoolean: value => value === 'true',
            MacroEngine: { normalizeMacroResult: value => String(value ?? ''), trimScopedContent: value => value },
            createMacroRuntimeError: ({ message }) => new Error(message),
            logMacroRegisterError: error => { throw new Error(JSON.stringify(error)); }, logMacroRegisterWarning() {}, logMacroRuntimeWarning() {},
        };
        vm.createContext(sandbox);
        vm.runInContext(registrySource + '\nglobalThis.registry = instance;', sandbox);
        const definitions = fs.readFileSync(new URL('../public/scripts/macros/definitions/env-macros.js', import.meta.url), 'utf8');
        const start = definitions.indexOf("    MacroRegistry.registerMacro('char',");
        const registration = definitions.slice(start, definitions.indexOf('\n    });', start) + 8).replace('MacroRegistry.registerMacro', 'registry.registerMacro');
        vm.runInContext(registration, sandbox);
        const call = args => sandbox.registry.executeMacro({ name: 'char', args, env: { names: { char: 'World Card' } } });
        assert.equal(call([]), 'World Card');
        assert.equal(call(['character:b']), '白羽');
        assert.match(call(['missing']), /无效人物引用/);
        assert.match(call(['']), /空 ID/);
        setWorldCharacterContext(null);
    });

    test('panel has no copy action and preserves details and editing controls', () => {
        let opened = 0;
        const body = { innerHTML: '' };
        const edit = { addEventListener(_type, handler) { this.click = handler; } };
        const button = {};
        const card = { dataset: { castCharacter: 'world-character:character:b' }, handlers: {}, addEventListener(type, handler) { this.handlers[type] = handler; } };
        let world = { id: 'world:a', storyContext: context() };
        const controller = createPanelController({
            dialogs: {},
            select: () => body, selectAll: query => {
                assert.notEqual(query, '[data-copy-character]', 'No clipboard event binding remains');
                return query === '[data-edit-section="cast"]' ? [edit] : query === '[data-cast-character]' ? [card] : [];
            },
            escapeHtml: value => String(value ?? '').replaceAll('"', '&quot;'), icons: {},
            readState: () => ({ activeCharacterId: 0, model: {} }), settings: () => ({}),
            characterField: (character, key) => character.data?.[key] || '', currentCharacter: () => ({ name: 'Legacy', data: { description: 'Original' } }),
            activeWorldModel: () => world, currentWorldPersona: () => null,
            worldbookSummary: () => '', closeDrawers() {}, openCharacterSheet: () => opened++,
        });
        controller.render();
        assert.doesNotMatch(body.innerHTML, /data-cast-toggle/);
        assert.doesNotMatch(body.innerHTML, /data-cast-delete/);
        assert.doesNotMatch(body.innerHTML, /data-action="add-character"/);
        edit.click({ stopPropagation() {} });
        assert.equal((body.innerHTML.match(/data-cast-toggle=/g) || []).length, 3);
        assert.match(body.innerHTML, /nora-lore-dot/);
        assert.match(body.innerHTML, /data-cast-toggle="card-profile"/);
        assert.doesNotMatch(body.innerHTML, /data-cast-delete/);
        assert.match(body.innerHTML, /data-action="add-character"/);
        edit.click({ stopPropagation() {} });
        assert.doesNotMatch(body.innerHTML, /data-cast-toggle/);
        assert.doesNotMatch(body.innerHTML, /data-action="add-character"/);
        assert.match(body.innerHTML, /castProfileCard loreItem loreSummaryItem/);
        assert.doesNotMatch(body.innerHTML, /class="cdesc"|class="ctags"|原卡基础字段/);
        assert.match(body.innerHTML, /class="loreTitle">Legacy/);
        assert.doesNotMatch(body.innerHTML, /fa-copy|data-copy-character/);
        card.handlers.keydown({ target: button, key: 'Enter' });
        assert.equal(opened, 0);
        card.handlers.click();
        assert.equal(opened, 1, 'Compact rows still open character details');
        world = { id: 'world:a' };
        edit.click({ stopPropagation() {} });
        assert.equal((body.innerHTML.match(/data-cast-toggle=/g) || []).length, 1, 'an imported card with no independent cast still has a toggle');
        assert.match(body.innerHTML, /data-cast-toggle="card-profile"[^>]*aria-pressed="true"/);
        world.storyContext = { ...createStoryContext(), card_profile_enabled: false };
        controller.render();
        assert.match(body.innerHTML, /data-cast-toggle="card-profile"[^>]*aria-pressed="false"/);
        assert.match(body.innerHTML, /loreSummaryItem is-always is-disabled/);
        assert.match(body.innerHTML, /class="nora-lore-status">[^<]+/);
        world.storyContext.removed_card_fields = ['description', 'personality', 'scenario'];
        controller.render();
        assert.doesNotMatch(body.innerHTML, /data-cast-character="0"|data-cast-edit="0"|data-cast-delete="card-profile"/);
        world.storyContext = { ...context(), card_format: 'nora-world-card/2' };
        controller.render();
        assert.doesNotMatch(body.innerHTML, /data-cast-character="0"|data-cast-edit="0"|data-cast-toggle="card-profile"/);
        assert.equal((body.innerHTML.match(/data-cast-character="world-character:/g) || []).length, 2);
        assert.match(body.innerHTML, /世界概要/);
        assert.match(body.innerHTML, /Original/, 'reader summary stays visible outside cast');
        world.storyContext = { ...createStoryContext(), card_format: 'nora-world-card/2' };
        controller.render();
        assert.doesNotMatch(body.innerHTML, /data-cast-character="0"|data-cast-edit="0"/);
        assert.match(body.innerHTML, /data-action="add-character"/);
    });
});
