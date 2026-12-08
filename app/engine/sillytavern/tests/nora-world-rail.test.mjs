import { describe } from 'node:test';

// Await each domain block so its hooks and global fixtures finish before the next.

// nora-world-rail.test.mjs
await describe("world rail", async () => {
    const { default: assert } = await import("node:assert/strict");
    const { default: fs } = await import("node:fs");
    const { default: vm } = await import("node:vm");
    const { default: test } = await import("node:test");

    const source = fs.readFileSync(new URL('../../../native-extensions/nora-ui/shell-controller.js', import.meta.url), 'utf8')
        .replace(/^import .*;\n/gm, '').replace(/^export /gm, '');

    function harness({ mobile = false, stored = null, storageBlocked = false } = {}) {
        const classes = new Set();
        const nodes = new Map();
        const listeners = {};
        const writes = [];
        const document = { activeElement: null, body: { classList: {
            add: (...names) => names.forEach(name => classes.add(name)),
            remove: (...names) => names.forEach(name => classes.delete(name)),
            contains: name => classes.has(name),
            toggle(name, force = !classes.has(name)) { force ? classes.add(name) : classes.delete(name); },
        } }, addEventListener: (name, callback) => { listeners[name] = callback; } };
        const select = id => {
            if (!nodes.has(id)) nodes.set(id, { attrs: {}, handlers: {},
                setAttribute(name, value) { this.attrs[name] = value; },
                getAttribute(name) { return this.attrs[name]; },
                contains: node => node?.inRail === true,
                focus() { document.activeElement = this; },
                querySelector: select,
                addEventListener(name, callback) { this.handlers[name] = callback; },
            });
            return nodes.get(id);
        };
        const media = { matches: mobile, addEventListener: (_name, callback) => { media.changed = callback; } };
        const window = { matchMedia: () => media, localStorage: {
            getItem() { if (storageBlocked) throw new Error('Denied'); return stored; },
            setItem(key, value) { if (storageBlocked) throw new Error('Denied'); writes.push([key, value]); },
        } };
        const create = vm.runInNewContext(`${source}\ncreateShellController`, { window, document,
            tr: text => text, createComposerFormatController: () => ({ mount() {} }),
            createViewportController: () => ({ mount() {} }), console,
        });
        const shell = create({ select, selectAll: () => [], icons: {}, messageView: { mountRuntime() {} }, exposeMessageApi() {} });
        shell.buildLayout();
        shell.bindLayoutEvents({ closeModal() {} });
        const toggle = () => select('#nora-rail-toggle').handlers.click();
        return { shell, select, media, classes, writes, document, listeners, toggle, window };
    }

    test('desktop toggle preserves layout and records a reversible browser preference', () => {
        const h = harness();
        const rail = h.select('#nora-rail');
        const button = h.select('#nora-rail-toggle');
        assert.equal(button.attrs['aria-expanded'], 'true');
        assert.equal(button.attrs.title, '收起世界栏');
        h.toggle();
        assert.equal(h.classes.has('nora-rail-collapsed'), true);
        assert.equal(rail.inert, true);
        assert.equal(button.attrs.title, '展开世界栏');
        assert.equal(h.classes.has('nora-rail-open'), false, 'desktop never opens a scrim');
        h.shell.closeDrawers();
        h.shell.buildLayout();
        assert.equal(h.classes.has('nora-rail-collapsed'), true, 'world navigation and shell refresh retain preference');
        h.toggle();
        assert.equal(h.select('#nora-rail'), rail, 'do not rebuild the world list');
        assert.equal(rail.inert, false);
        assert.deepEqual(h.writes, [['nora.ui.world-rail-collapsed', 'true'], ['nora.ui.world-rail-collapsed', 'false']]);
    });

    test('shell message bridge preserves toast, confirmation, errors and character capability targeting', () => {
        const h = harness();
        const calls = [];
        let messageController;
        const selected = { name: 'selected' }, requested = { name: 'requested' };
        h.shell.installMessageApi({
            showToast: (...args) => calls.push(['toast', ...args]),
            confirmAction: value => calls.push(['confirm', value]),
            getMessageController: () => messageController,
            readState: () => ({ characters: [selected, requested], activeCharacterId: 0 }),
            promptCharacterCapabilities: (character, options) => calls.push(['capability', character.name, options]),
        });
        messageController = { showSendError: error => calls.push(['error', error]) };
        h.window.__NORA_MESSAGES__.toast('hello');
        h.window.__NORA_MESSAGES__.confirm('confirm');
        h.window.__NORA_MESSAGES__.composerError('failure');
        h.window.__NORA_CONFIRM_CHARACTER_CAPABILITIES__({ characterName: 'requested', refresh: true });
        h.window.__NORA_CONFIRM_CHARACTER_REGEX__();
        assert.deepEqual(calls.slice(0, 3), [['toast', 'hello', undefined], ['confirm', 'confirm'], ['error', 'failure']]);
        assert.equal(calls[3][1], 'requested');
        assert.equal(calls[3][2].refresh, true);
        assert.equal(calls[3][2].force, true);
        assert.equal(calls[4][1], 'selected');
    });

    test('reload restores collapse and unavailable storage never blocks toggling', () => {
        const restored = harness({ stored: 'true' });
        assert.equal(restored.select('#nora-rail').attrs['aria-hidden'], 'true');
        restored.toggle();
        assert.equal(restored.select('#nora-rail').inert, false);
        const blocked = harness({ storageBlocked: true });
        blocked.toggle(); blocked.toggle();
        assert.equal(blocked.select('#nora-rail').inert, false);
    });

    test('Helper confirmation targets the requested avatar among same-name Worlds and never falls back after deletion', async () => {
        const h = harness();
        const calls = [];
        const characters = [{ name: 'Same', avatar: 'a.png' }, { name: 'Same', avatar: 'b.png' }];
        h.shell.installMessageApi({
            readState: () => ({ characters, activeCharacterId: 0 }),
            promptCharacterCapabilities: character => { calls.push(character.avatar); return true; },
        });
        assert.equal(await h.window.__NORA_CONFIRM_CHARACTER_CAPABILITIES__({ characterAvatar: 'b.png' }), true);
        assert.equal(await h.window.__NORA_CONFIRM_CHARACTER_CAPABILITIES__({ characterAvatar: 'deleted.png' }), false);
        assert.deepEqual(calls, ['b.png']);
    });

    test('mobile drawers and breakpoint changes do not overwrite desktop preference', () => {
        const h = harness({ stored: 'true', mobile: true });
        h.toggle();
        assert.equal(h.select('#nora-rail').inert, false);
        assert.equal(h.classes.has('nora-rail-open'), true);
        h.shell.openDrawer('panel');
        assert.equal(h.select('#nora-rail').inert, true);
        h.toggle();
        h.media.matches = false; h.media.changed();
        assert.equal(h.classes.has('nora-rail-open'), false);
        assert.equal(h.select('#nora-rail').inert, true);
        h.media.matches = true; h.media.changed();
        assert.equal(h.select('#nora-rail').inert, true);
        assert.deepEqual(h.writes, []);
    });

    test('closing an active mobile drawer restores focus; Escape does not reopen a desktop rail', () => {
        const h = harness({ mobile: true });
        h.toggle();
        h.document.activeElement = { inRail: true };
        h.listeners.keydown({ key: 'Escape' });
        assert.equal(h.document.activeElement, h.select('#nora-rail-toggle'));
        assert.equal(h.select('#nora-rail').attrs['aria-expanded'], undefined);
        assert.equal(h.select('#nora-rail-toggle').attrs['aria-expanded'], 'false');
        h.media.matches = false; h.media.changed();
        h.toggle();
        h.listeners.keydown({ key: 'Escape' });
        assert.equal(h.classes.has('nora-rail-collapsed'), true);
    });

    test('CSS keeps the desktop toggle reachable and collapse styles outside mobile layout', () => {
        const css = fs.readFileSync(new URL('../../../native-extensions/nora-ui/style.css', import.meta.url), 'utf8');
        assert.match(css, /#nora-topbar \{[^}]*display: flex/);
        assert.doesNotMatch(css, /#nora-rail-toggle\s*\{[^}]*display:\s*none/);
        assert.match(css, /@media \(min-width: 761px\) \{[^]*?body\.nora-rail-collapsed #nora-rail/);
        assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{ #nora-rail \{ transition: none;/);
    });

    test('early shell toggles and hands the current preference to hydrated controls', () => {
        const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
        const start = html.indexOf('function renderEarlyRail(');
        const end = html.indexOf("\n            try { document.body.classList.toggle('nora-rail-collapsed'", start);
        assert.ok(start > 0 && end > start);
        const h = harness();
        h.document.getElementById = id => h.select(`#${id}`);
        const early = vm.runInNewContext(`${html.slice(start, end)}\nrenderEarlyRail`, {
            document: h.document, matchMedia: h.window.matchMedia, localStorage: h.window.localStorage, tr: text => text,
        });
        early(true);
        assert.equal(h.classes.has('nora-rail-collapsed'), true);
        h.shell.bindLayoutEvents({ closeModal() {} });
        assert.equal(h.select('#nora-rail-toggle').attrs['aria-expanded'], 'false');
        h.toggle();
        assert.equal(h.select('#nora-rail').inert, false);
        h.media.matches = true;
        early(true);
        assert.equal(h.classes.has('nora-rail-open'), true);
        assert.equal(h.select('#nora-rail-toggle').attrs['aria-expanded'], 'true');
    });
});

// nora-world-summary-panel.test.mjs
await describe("world summary panel", async () => {
    const { default: test } = await import("node:test");
    const { default: assert } = await import("node:assert/strict");
    const { default: fs } = await import("node:fs");
    const { default: path } = await import("node:path");
    const { default: vm } = await import("node:vm");
    const { fileURLToPath } = await import("node:url");
    const { createExtensionController } = await import("../../../native-extensions/nora-ui/extension-controller.js");
    const { builtinPlugins } = await import("../public/scripts/nora-controls/plugin-catalog.js");

    const root = fileURLToPath(new URL('../../../', import.meta.url));
    const sourceDir = process.env.NORA_PANEL_FIXTURE_DIR;
    const panel = fs.readFileSync(sourceDir ? path.join(sourceDir, 'panel-controller.js') : path.join(root, 'native-extensions/nora-ui/panel-controller.js'), 'utf8');
    const story = fs.readFileSync(sourceDir ? path.join(sourceDir, 'story-context.js') : path.join(root, 'engine/sillytavern/public/scripts/nora-worlds/story-context.js'), 'utf8');
    const executable = text => text.replace(/^import .*;\n/gm, '').replace(/^export /gm, '');

    function render({ format = 'nora-world-card/2', count = 7, editing = false, disabled = false, inspect, plugins } = {}) {
        const members = Array.from({ length: count }, (_, i) => ({ id: `actor-${i}`, profile: { identity: { name: `Actor ${i}` } }, persistent_status: {}, activation: i < 5 ? { mode: 'constant' } : { mode: 'triggered', keys: [`key-${i}`] } }));
        if (disabled && members[5]) members[5].activation.enabled = false;
        const storyContext = { ...(format ? { card_format: format } : {}), characters: members, relationships: [] };
        const world = { id: 'world:fixture', name: 'World title', storyContext, preset: { name: 'Independent preset' } };
        const card = { name: 'World title', description: 'Reader summary' };
        let writes = 0;
        let bindings = 0;
        let markup = '';
        const body = { get innerHTML() { return markup; }, set innerHTML(value) { writes++; markup = value; } };
        const summary = { innerHTML: '' };
        let edit;
        const sandbox = {
            createExtensionController,
            tr: text => text,
            t: (strings, ...values) => strings.reduce((s, part, i) => s + part + (values[i] ?? ''), ''),
            projectTextModelDisplay: () => ({ label: 'Model' }),
            buildCuratorReviewLink: () => '', storyProfileHref: () => '/profile',
        };
        vm.createContext(sandbox);
        vm.runInContext(executable(story) + '\n' + executable(panel), sandbox);
        const controller = sandbox.createPanelController({
            activeWorldModel: () => world, currentCharacter: () => card,
            plugins,
            readState: () => ({ activeCharacterId: 0 }), settings: () => ({}),
            currentWorldPersona: () => ({ name: 'Player' }), characterField: (c, key) => c?.[key],
            escapeHtml: value => String(value ?? ''), icons: {}, worldbookSummary: () => '',
            select: selector => selector === '[data-plugin-summary]' ? summary : body,
            selectAll: selector => selector === '[data-edit-section="cast"]' ? [{ addEventListener: (_type, handler) => { bindings++; edit = handler; } }] : [],
            currentUrl: () => 'http://localhost/',
        });
        controller.render();
        if (editing) edit({ stopPropagation() {} });
        inspect?.({ controller, world, card, body, summary, counts: () => ({ writes, bindings }), edit: () => edit({ stopPropagation() {} }) });
        return body.innerHTML;
    }

    test('identical panel refresh preserves nodes and handlers; real changes still render', () => {
        render({ inspect: ({ controller, world, card, counts, edit }) => {
            controller.render();
            assert.deepEqual(counts(), { writes: 1, bindings: 1 });
            card.description = 'Changed summary';
            controller.render();
            assert.deepEqual(counts(), { writes: 2, bindings: 2 });
            world.id = 'world:other';
            controller.render();
            assert.deepEqual(counts(), { writes: 3, bindings: 3 });
            edit();
            assert.deepEqual(counts(), { writes: 4, bindings: 4 });
            controller.render();
            assert.deepEqual(counts(), { writes: 4, bindings: 4 });
        } });
    });

    test('world card renders seven array characters, never a synthetic eighth card profile', () => {
        const html = render();
        assert.equal((html.match(/data-cast-character=/g) || []).length, 7);
        assert.ok(!html.includes('data-cast-character="0"'));
        assert.match(html, /世界概要/);
        assert.match(html, /Reader summary/);
    });

    test('world card with no characters has no legacy edit or injection controls', () => {
        const html = render({ count: 0, editing: true });
        assert.ok(!html.includes('data-cast-edit="0"'));
        assert.ok(!html.includes('data-cast-toggle="card-profile"'));
        assert.match(html, /添加第一条设定/);
    });

    test('unmarked and v1 legacy cards keep their editable card profile', () => {
        for (const format of [null, 'nora-world-card/1']) {
            const html = render({ format, count: 0, editing: true });
            assert.match(html, /data-cast-character="0"/);
            assert.match(html, /data-cast-toggle="card-profile"/);
            assert.ok(!html.includes('世界概要'));
        }
    });

    test('all seven array edit targets remain available', () => {
        const html = render({ editing: true });
        for (let i = 0; i < 7; i++) assert.ok(html.includes(`data-cast-edit="world-character:actor-${i}"`));
        assert.doesNotMatch(html, /data-copy-character|fa-copy/);
        assert.doesNotMatch(render(), /data-copy-character|fa-copy/);
    });

    test('v2.3.5 integration keeps independent-world-preset UI', () => {
        assert.match(render(), /data-action="world-preset"/);
        assert.match(render(), /data-action="plugin-library"/);
        assert.match(render(), /Independent preset/);
    });

    test('sidebar does not invent loaded extensions before runtime observations arrive', () => {
        const html = render();
        assert.doesNotMatch(html, /nora-capability-name/);
        assert.match(html, /data-plugin-summary/);
    });

    test('sidebar only displays positively loaded extensions with compact labels', async () => {
        let f;
        render({ plugins: { inventory: async () => [
            { name: 'regex', builtin: builtinPlugins.regex, runtime: { loaded: true } },
            { name: 'third-party/nora-ledger', builtin: builtinPlugins['third-party/nora-ledger'], runtime: { loaded: true } },
            { name: 'third-party/nora-mvu', builtin: builtinPlugins['third-party/nora-mvu'], runtime: { enabled: true, loaded: false } },
            { name: 'third-party/unknown', displayName: 'Unknown', runtimeReadFailed: true },
            { name: 'third-party/custom', displayName: 'Custom', libraryEnabled: false, runtime: { loaded: true } },
        ] }, inspect: value => { f = value; } });
        await new Promise(resolve => setImmediate(resolve));
        assert.equal((f.summary.innerHTML.match(/nora-capability-name/g) || []).length, 3);
        assert.match(f.summary.innerHTML, /正则/);
        assert.match(f.summary.innerHTML, /剧情账本/);
        assert.match(f.summary.innerHTML, /Custom/);
        assert.doesNotMatch(f.summary.innerHTML, /MVU|Unknown|尚未加载|未声明|状态未读取/);
        assert.equal((f.summary.innerHTML.match(/已加载/g) || []).length, 3);
        assert.equal((f.summary.innerHTML.match(/data-plugin-loaded="true"/g) || []).length, 3);
    });

    test('loaded ledger uses a loaded display marker without inventing world capability readiness', async () => {
        let f;
        render({ plugins: { inventory: async () => [
            { name: 'third-party/nora-ledger', builtin: builtinPlugins['third-party/nora-ledger'], runtime: { loaded: true } },
        ] }, inspect: value => { f = value; } });
        await new Promise(resolve => setImmediate(resolve));
        assert.match(f.summary.innerHTML, /data-plugin-loaded="true"/);
        assert.match(f.summary.innerHTML, /data-capability-status=""/);
        assert.doesNotMatch(f.summary.innerHTML, /READY/);
        const css = fs.readFileSync(path.join(root, 'native-extensions/nora-ui/style.css'), 'utf8');
        assert.match(css, /\[data-plugin-loaded="true"\]:not\(\[data-capability-status="DEGRADED"\]\) \.nora-capability-badge\s*\{\s*color: var\(--nora-brand-ink\)/);
    });

    test('loaded but degraded world extensions keep their warning and retry marker', async () => {
        let f;
        render({ plugins: { inventory: async () => [
            { name: 'third-party/nora-mvu', builtin: builtinPlugins['third-party/nora-mvu'], runtime: { loaded: true } },
        ] }, inspect: value => { f = value; f.world.capabilities = { declared: ['mvu'], items: { mvu: { status: 'DEGRADED' } } }; } });
        await new Promise(resolve => setImmediate(resolve));
        assert.match(f.summary.innerHTML, /data-capability-status="DEGRADED"/);
        assert.match(f.summary.innerHTML, /未就绪/);
        assert.match(f.summary.innerHTML, /data-retry-capability="mvu"/);
    });

    test('runtime inspection failure leaves no fabricated builtin rows', async () => {
        let f;
        render({ plugins: { inventory: async () => { throw new Error('offline'); } }, inspect: value => { f = value; } });
        await new Promise(resolve => setImmediate(resolve));
        assert.doesNotMatch(f.summary.innerHTML, /nora-capability-name/);
    });

    test('cast uses the same constant/triggered group headings and styles as world settings', () => {
        const html = render({ disabled: true });
        const constant = html.indexOf('常驻角色');
        const triggered = html.indexOf('触发角色');
        assert.ok(constant >= 0 && triggered > constant);
        for (let i = 0; i < 5; i++) {
            const position = html.indexOf(`data-cast-character="world-character:actor-${i}"`);
            assert.ok(position > constant && position < triggered);
        }
        for (let i = 5; i < 7; i++) assert.ok(html.indexOf(`data-cast-character="world-character:actor-${i}"`) > triggered);
        assert.match(html, /loreSummaryItem is-triggered is-disabled/);
        assert.match(html, /loreGroupTitle is-triggered/);
    });

    test('empty groups have explanatory placeholders', () => {
        const html = render({ count: 0 });
        assert.match(html, /暂无常驻角色/);
        assert.match(html, /暂无触发角色/);
    });

    test('actor read-only detail displays trigger keys without entering edit mode', () => {
        const characterSource = fs.readFileSync(sourceDir ? path.join(sourceDir, 'character-controller.js') : path.join(root, 'native-extensions/nora-ui/character-controller.js'), 'utf8');
        for (const mode of ['constant', 'triggered']) {
            let markup = '';
            const member = { id: 'actor', profile: { identity: { name: 'Actor' } }, persistent_status: {}, activation: { mode, enabled: false, keys: ['<news>', '采访'] } };
            const sandbox = { tr: text => text, t: (strings, ...values) => strings.reduce((s, part, i) => s + part + (values[i] ?? ''), '') };
            vm.createContext(sandbox);
            vm.runInContext(executable(story) + '\n' + executable(characterSource), sandbox);
            sandbox.createCharacterController({
                readState: () => ({}), activeWorldModel: () => ({ storyContext: { characters: [member], relationships: [] } }),
                characterField: (card, key) => card?.data?.[key],
                characterCapabilities: () => ({ regexScripts: [], helperScripts: [] }), worldbookEntries: () => [],
                escapeHtml: value => String(value ?? '').replaceAll('<', '&lt;').replaceAll('>', '&gt;'),
                dialogs: { open: (_title, html) => { markup = html; return {}; } }, select: () => null,
            }).openSheet('world-character:actor');
            assert.match(markup, /进入方式/);
            assert.match(markup, /已关闭/);
            if (mode === 'triggered') {
                assert.match(markup, /触发词：&lt;news&gt;、采访/);
                assert.ok(!markup.includes('<news>'));
            } else assert.match(markup, /常驻：无需关键词触发/);
        }
    });
});
