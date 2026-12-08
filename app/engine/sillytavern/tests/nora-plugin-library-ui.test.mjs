import { describe } from 'node:test';

// Await each domain block so its hooks and global fixtures finish before the next.

// nora-plugin-catalog.test.mjs
await describe("plugin catalog", async () => {
    const { default: assert } = await import("node:assert/strict");
    const { default: test } = await import("node:test");
    const { builtinPlugins, pluginCatalog, pluginLibraryStatus, ledgerPhase } = await import("../public/scripts/nora-controls/plugin-catalog.js");

    test('one ordered catalog keeps missing and disabled builtins visible and excludes infrastructure', () => {
        const items = pluginCatalog([{ name: 'third-party/z', type: 'local' }, { name: 'memory', type: 'system' },
            { name: 'third-party/nora-ui', managed: true }, { name: 'third-party/a', type: 'global' },
            { name: 'third-party/nora-ledger', libraryEnabled: false }]);
        assert.deepEqual(items.slice(0, 5).map(item => item.name), Object.keys(builtinPlugins));
        assert.deepEqual(items.slice(5).map(item => item.name), ['third-party/a', 'third-party/z']);
        assert.equal(items[3].builtin.title, '剧情账本');
        assert.equal(pluginLibraryStatus(items[0]), '组件缺失');
        assert.equal(pluginLibraryStatus(items[3]), '已停用');
    });

    test('missing observations never imply loaded, healthy, or enabled session tasks', () => {
        assert.equal(pluginLibraryStatus({}), '加载状态未读取');
        assert.equal(pluginLibraryStatus({ runtimeReadFailed: true }), '加载状态读取失败');
        assert.equal(pluginLibraryStatus({}, { enabled: true, loaded: true }), '本页已加载');
        assert.equal(ledgerPhase({ enabled: true, taskPhase: 'paused' }), '失败暂停');
        assert.equal(ledgerPhase({ enabled: false }), '已关闭');
    });
});

// nora-plugin-library.test.mjs
await describe("plugin library", async () => {
    const { default: assert } = await import("node:assert/strict");
    const { default: fs } = await import("node:fs");
    const { default: os } = await import("node:os");
    const { default: path } = await import("node:path");
    const { default: vm } = await import("node:vm");
    const { execFileSync } = await import("node:child_process");
    const { default: test } = await import("node:test");
    const { discoverInstalledExtensions, installDisabledExtension, readExtensionLibraryState, setExtensionLibraryState } = await import("../src/nora-extension-library.js");
    const { computeExtensionAssetManifest } = await import("../src/nora-static-assets.js");
    const { pluginLibraryStatus, validatePluginRepository } = await import("../../../native-extensions/nora-ui/plugin-library-controller.js");

    function fixture(t) {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nora-plugin-test-'));
        t.after(() => fs.rmSync(root, { recursive: true, force: true }));
        const user = path.join(root, 'user', 'extensions'), system = path.join(root, 'system'), global = path.join(root, 'global');
        for (const dir of [user, system, global]) fs.mkdirSync(dir, { recursive: true });
        const discover = () => discoverInstalledExtensions(user, system, global);
        const write = (directory, name, manifest = { display_name: name, version: '1' }) => {
            const target = path.join(directory, name); fs.mkdirSync(target, { recursive: true });
            fs.writeFileSync(path.join(target, 'manifest.json'), JSON.stringify(manifest));
            fs.writeFileSync(path.join(target, 'index.js'), 'throw new Error("must not execute during install");');
        };
        const clone = async (_url, directory) => write(path.dirname(directory), path.basename(directory));
        return { root, user, system, global, discover, write, clone };
    }

    test('staged install never exposes an enabled plugin, preserves metadata and needs explicit enable', async t => {
        const f = fixture(t);
        await installDisabledExtension({ directory: f.user, name: 'Example', url: 'https://example.org/Example', clone: async (...args) => {
            assert.deepEqual(f.discover(), []);
            await f.clone(...args);
            assert.deepEqual(f.discover(), []);
        } });
        assert.deepEqual(f.discover(), [{ type: 'local', name: 'third-party/Example', libraryEnabled: false }]);
        assert.equal(readExtensionLibraryState(f.user).Example.source, 'https://example.org/Example');
        setExtensionLibraryState(f.user, 'Example', { enabled: true });
        assert.equal(f.discover()[0].libraryEnabled, true);
        assert.equal(readExtensionLibraryState(f.user).Example.source, 'https://example.org/Example');
        const secondUser = path.join(f.root, 'other', 'extensions'); fs.mkdirSync(secondUser, { recursive: true });
        assert.deepEqual(readExtensionLibraryState(secondUser), {});
    });

    test('malformed/failed installs clean staging; collisions and managed names never overwrite', async t => {
        const f = fixture(t);
        for (const clone of [async () => { throw new Error('network'); }, async (_url, dir) => f.write(path.dirname(dir), path.basename(dir), [])]) {
            await assert.rejects(installDisabledExtension({ directory: f.user, name: 'Bad', url: 'https://example.org/Bad', clone }));
            assert.deepEqual(f.discover(), []);
            assert.deepEqual(fs.readdirSync(path.dirname(f.user)), ['extensions']);
        }
        f.write(f.user, 'Existing');
        for (const name of ['Existing', 'nora-ui', 'NORA-MVU', 'js-slash-runner', 'nora-shell', 'NORA-CHARACTER-STATUS', '../outside']) {
            await assert.rejects(installDisabledExtension({ directory: f.user, name, url: 'https://example.org/x', clone: f.clone }));
        }
        assert.equal(JSON.parse(fs.readFileSync(path.join(f.user, 'Existing/manifest.json'))).version, '1');
    });

    test('native discovery preserves legacy entries, local overrides shared, corrupted policy fails closed', t => {
        const f = fixture(t); f.write(f.system, 'regex'); f.write(f.global, 'Shared'); f.write(f.user, 'Shared');
        assert.deepEqual(f.discover(), [{ type: 'system', name: 'regex' }, { type: 'local', name: 'third-party/Shared' }]);
        fs.writeFileSync(path.join(path.dirname(f.user), 'nora-extension-library.json'), '{');
        assert.throws(f.discover);
    });

    test('discovery ignores removed-extension folders and dangling links without hiding valid disabled plugins', t => {
        const f = fixture(t);
        f.write(f.user, 'Disabled');
        setExtensionLibraryState(f.user, 'Disabled', { enabled: false });
        for (const directory of [f.user, f.system, f.global]) {
            fs.mkdirSync(path.join(directory, 'Leftover'));
            fs.symlinkSync(path.join(f.root, 'missing'), path.join(directory, 'Dangling'));
        }
        assert.deepEqual(f.discover(), [{ type: 'local', name: 'third-party/Disabled', libraryEnabled: false }]);
    });

    test('only managed extensions enter startup immutable assets; mutable plugins use revalidated routes', t => {
        const f = fixture(t); f.write(f.user, 'UserPlugin'); f.write(f.user, 'nora-mvu');
        const manifest = computeExtensionAssetManifest({ userDirectory: f.user, globalDirectory: f.global, managedOnly: true });
        assert.deepEqual(Object.keys(manifest.extensions), ['third-party/nora-mvu']);
        assert.ok(computeExtensionAssetManifest({ userDirectory: f.user, globalDirectory: f.global }).extensions['third-party/UserPlugin']);
    });

    test('the native loader applies library consent before manifest loading, preserving legacy settings', async () => {
        const source = fs.readFileSync(new URL('../public/scripts/extensions.js', import.meta.url), 'utf8');
        const begin = source.indexOf('export async function loadExtensionSettings(');
        const end = source.indexOf('\n/**', begin);
        const isDisabled = source.slice(source.indexOf('function isExtensionDisabled('), source.indexOf('\nexport function getExtensionLibraryRuntime'));
        const batches = [];
        const context = vm.createContext({ extension_settings: { disabledExtensions: ['legacy-off', 'third-party/approved'] },
            applyNoraProductExtensionPolicy() {}, eventSource: { emit: async () => {} }, event_types: {},
            discoverExtensions: async () => [{ name: 'third-party/new', libraryEnabled: false }, { name: 'third-party/approved', libraryEnabled: true }, { name: 'legacy-off' }, { name: 'legacy-on' }],
            getManifests: async names => { batches.push([...names]); return Object.fromEntries(names.map(name => [name, {}])); },
            activateExtensions: async () => {}, activeExtensions: new Set(), NORA_PRODUCT_DEFERRED_EXTENSIONS: [],
            document: { body: { classList: { contains: () => false } }, querySelector: () => null },
        });
        vm.runInContext(`let extensionNames, extensionTypes, libraryExtensionStates, manifests, prepareExtensionsForActivation; ${isDisabled}\n${source.slice(begin, end).replace('export ', '')}`, context);
        await vm.runInContext('loadExtensionSettings({})', context);
        assert.deepEqual(batches, [['third-party/approved', 'legacy-on']]);
    });

    test('status and repository validation never equate installation/loading with compatibility', () => {
        assert.equal(pluginLibraryStatus({ libraryEnabled: false }), '已停用');
        assert.equal(pluginLibraryStatus({ libraryEnabled: false }, { loaded: true }), '已停用，待刷新');
        assert.equal(pluginLibraryStatus({}, { enabled: true, loaded: true }), '本页已加载');
        assert.equal(pluginLibraryStatus({}, { enabled: true, error: 'missing dependency' }), '加载失败');
        assert.equal(pluginLibraryStatus({}, {}, true), '已更改，待刷新');
        assert.equal(validatePluginRepository(' https://github.com/a/b.git '), 'https://github.com/a/b.git');
        for (const url of ['javascript:alert(1)', 'file:///tmp/a', 'https://key@github.com/a/b', 'https://github.com/', 'https://github.com/a/b?token=x']) assert.throws(() => validatePluginRepository(url));
    });

    test('real HTTP routes protect bundles and shared installs; state persists and uninstall keeps unrelated data', async t => {
        const f = fixture(t); f.write(f.user, 'Example');
        const bundled = ['nora-ui', 'nora-ledger', 'nora-mvu', 'JS-Slash-Runner', 'ST-Prompt-Template'];
        for (const name of bundled) f.write(f.user, name);
        const { setConfigFilePath } = await import('../src/util.js');
        const config = path.join(f.root, 'config.yaml'); fs.writeFileSync(config, '{}'); setConfigFilePath(config);
        const { router } = await import('../src/endpoints/extensions.js');
        const { default: express } = await import('express');
        const app = express(); app.use(express.json());
        app.use((req, _res, next) => { req.user = { directories: { extensions: f.user }, profile: { admin: false, handle: 'test' } }; next(); });
        app.use('/api/extensions', router);
        const server = app.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve));
        t.after(() => new Promise(resolve => server.close(resolve)));
        const post = (route, body) => fetch(`http://127.0.0.1:${server.address().port}/api/extensions/${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        for (const route of ['update', 'delete', 'switch', 'move', 'library/state']) {
            assert.equal((await post(route, { extensionName: 'nora-ui', enabled: true })).status, 403);
            assert.equal((await post(route, { extensionName: '../Example', enabled: true })).status, 400);
        }
        assert.equal((await post('install', { url: 'https://example.org/NORA-UI', disabled: true })).status, 403);
        assert.equal((await post('delete', { extensionName: 'Example', global: true })).status, 403);
        assert.equal((await post('library/state', { extensionName: 'Example', enabled: false })).status, 200);
        assert.equal(readExtensionLibraryState(f.user).Example.enabled, false);
        assert.equal((await post('library/state', { extensionName: 'Example', enabled: 'false' })).status, 400);
        const library = await (await fetch(`http://127.0.0.1:${server.address().port}/api/extensions/library`)).json();
        assert.equal(library.items.some(item => item.name === 'third-party/nora-ui'), false);
        assert.equal(library.items.some(item => item.name === 'memory'), false);
        assert.equal(library.items.filter(item => item.builtin).length, 5);
        for (const item of library.items.filter(item => item.builtin)) {
            assert.equal(item.managed, true);
            assert.equal(item.editable, false);
            assert.equal(item.repository, false);
        }
        assert.equal(library.items.find(item => item.name === 'third-party/Example').libraryEnabled, false);
        const discovery = await (await fetch(`http://127.0.0.1:${server.address().port}/api/extensions/discover`)).json();
        for (const name of bundled) {
            assert.ok(discovery.some(item => item.name === `third-party/${name}`), 'Runtime discovery must retain bundled modules');
            assert.ok(fs.existsSync(path.join(f.user, name, 'manifest.json')));
        }
        // Exercise the actual native update route against local Git repositories only.
        const upstream = path.join(f.root, 'upstream'); fs.mkdirSync(upstream);
        const git = (cwd, ...args) => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString().trim();
        git(upstream, 'init', '-b', 'main');
        git(upstream, 'config', 'user.email', 'fixture@example.invalid'); git(upstream, 'config', 'user.name', 'Test');
        fs.writeFileSync(path.join(upstream, 'manifest.json'), '{"display_name":"GitFixture","version":"1"}');
        git(upstream, 'add', '.'); git(upstream, 'commit', '-m', 'initial');
        git(f.user, 'clone', upstream, 'GitFixture');
        setExtensionLibraryState(f.user, 'GitFixture', { enabled: false });
        fs.writeFileSync(path.join(upstream, 'manifest.json'), '{"display_name":"GitFixture","version":"2"}');
        git(upstream, 'add', '.'); git(upstream, 'commit', '-m', 'update');
        assert.equal((await post('update', { extensionName: 'GitFixture' })).status, 200);
        assert.equal(JSON.parse(fs.readFileSync(path.join(f.user, 'GitFixture/manifest.json'))).version, '2');
        assert.equal(readExtensionLibraryState(f.user).GitFixture.enabled, false);
        assert.equal((await (await post('update', { extensionName: 'GitFixture' })).json()).isUpToDate, true);
        assert.equal((await post('delete', { extensionName: 'Example' })).status, 200);
        assert.ok(fs.existsSync(path.join(f.user, 'nora-ui/manifest.json')));
        assert.equal(fs.existsSync(path.join(f.user, 'Example')), false);
    });
});

// nora-plugin-library-ui.test.mjs
await describe("plugin library ui", async () => {
    const { default: assert } = await import("node:assert/strict");
    const { default: test } = await import("node:test");
    const { load } = await import("cheerio");
    const { createRuntimePluginLibrary } = await import("../../../native-extensions/nora-ui/plugin-library-controller.js");
    const { translate: tr } = await import("../public/scripts/nora-i18n/core.js");
    const { builtinPlugins } = await import("../src/nora-extension-library.js");

    const tick = () => new Promise(resolve => setImmediate(resolve));
    function fixture({ onlyBuiltins = false, shared = false } = {}) {
        let dom, modal, back, version = 0, guard, accepted = true, generating = false, error = false, reloads = 0, hold, runtimeReads = 0, runtimeError = false, managementOpens = 0;
        const requests = [], confirmations = [], toasts = [], nodes = new WeakMap();
        const builtinChanges = [], activations = [];
        const runtime = { 'third-party/nora-mvu': { loaded: true, enabled: true }, 'third-party/JS-Slash-Runner': { loaded: true, enabled: true } };
        const builtins = [
            ...['memory', 'gallery', 'regex', 'token-counter', 'connection-manager', 'attachments', 'assets'].map(name => ({ name, type: 'system' })),
            ...['JS-Slash-Runner', 'nora-mvu', 'nora-ui', 'nora-ledger', 'ST-Prompt-Template'].map(name => ({ name: `third-party/${name}`, type: 'local', managed: true })),
        ].map(item => ({ ...item, builtin: builtinPlugins[item.name], displayName: item.name, editable: false }));
        const items = [
            ...onlyBuiltins ? [] : [{ name: 'third-party/test', displayName: '<img src=x onerror=bad()>', source: 'https://example.org/test', type: shared ? 'global' : 'local', editable: !shared, libraryEnabled: false, repository: true }],
            ...builtins,
        ];
        const wrap = raw => {
            if (!raw) return null;
            if (nodes.has(raw)) return nodes.get(raw);
            const node = { raw, listeners: {}, dataset: Object.fromEntries(Object.entries(raw.attribs || {}).filter(([key]) => key.startsWith('data-')).map(([key, value]) => [key.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase()), value])),
                get isConnected() { return dom.root().find('*').toArray().includes(raw); },
                addEventListener(type, fn) { this.listeners[type] = fn; },
                fire(type = 'click') { return this.listeners[type]?.({ preventDefault() {} }); },
            };
            for (const attr of ['hidden', 'disabled']) Object.defineProperty(node, attr, { get: () => dom(raw).attr(attr) !== undefined, set: value => { if (value) dom(raw).attr(attr, ''); else dom(raw).removeAttr(attr); } });
            Object.defineProperty(node, 'innerHTML', { get: () => dom(raw).html(), set: value => { dom(raw).html(value); } });
            Object.defineProperty(node, 'textContent', { get: () => dom(raw).text(), set: value => { dom(raw).text(value); } });
            Object.defineProperty(node, 'value', { get: () => dom(raw).val(), set: value => { dom(raw).val(value); } });
            nodes.set(raw, node); return node;
        };
        const select = (selector, root = modal) => wrap(dom(root.raw).find(selector).get(0));
        const selectAll = (selector, root = modal) => dom(root.raw).find(selector).toArray().map(wrap);
        const dialogs = {
            get version() { return version; },
            open(_title, html, _style, options) { version++; back = options.back; dom = load(`<div id="modal">${html}</div>`); modal = wrap(dom('#modal').get(0)); return modal; },
            setCloseGuard(fn) { guard = fn; },
            async confirm(options) { confirmations.push(options); version += 2; return accepted; },
            toast(message) { toasts.push(message); },
        };
        const controller = createRuntimePluginLibrary({ dialogs, select, selectAll,
            escapeHtml: value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;'),
            headers: () => ({ 'Content-Type': 'application/json', 'X-CSRF-Token': 'test' }),
            isGenerating: () => generating, reload: () => { reloads++; },
            openExtensions: () => { managementOpens++; },
            state: { whenReady: async () => { if (runtimeError) throw new Error('runtime unavailable'); } },
            loadModule: async path => {
                assert.equal(path, '/scripts/extensions.js');
                return {
                    enableExtension: async name => { builtinChanges.push({ name, enabled: true }); runtime[name].enabled = true; },
                    disableExtension: async name => { builtinChanges.push({ name, enabled: false }); runtime[name].enabled = false; },
                    activateExtensionNames: async names => { activations.push(...names); for (const name of names) runtime[name].loaded = true; return names; },
                    getExtensionLibraryRuntime: () => { runtimeReads++; return runtime; },
                };
            },
            fetchImpl: async (url, options) => {
                const body = options?.body ? JSON.parse(options.body) : null;
                requests.push({ url, body, headers: options?.headers });
                if (hold) await hold;
                if (error) return { ok: false, status: 500, text: async () => 'simulated failure' };
                if (url.endsWith('/library/state')) items[0].libraryEnabled = body.enabled;
                if (url.endsWith('/delete')) items.shift();
                return { ok: true, text: async () => JSON.stringify(url.endsWith('/library') ? { items } : { folderName: 'test' }) };
            },
        });
        return { controller, select, selectAll, requests, confirmations, toasts, items, builtinChanges, runtime, activations, runtimeReads: () => runtimeReads, runtimeError: value => { runtimeError = value; }, managementOpens: () => managementOpens,
            back: () => back(), accepted: value => { accepted = value; },
            generating: value => { generating = value; }, error: value => { error = value; }, hold: promise => { hold = promise; },
            reloads: () => reloads, guard: () => guard(), close: () => { version++; }, text: () => dom.text() };
    }

    test('library lists five feature plugins, hides infrastructure, and provides install management only', async () => {
        const f = fixture(); await f.controller.open();
        assert.equal(f.selectAll('img').length, 0);
        assert.ok(f.text().includes(tr('本页已加载')));
        assert.equal(f.selectAll('[data-plugin]').length, 6);
        assert.equal(f.selectAll('.nora-plugin-builtins').length, 0);
        assert.equal(f.select('[data-plugin="third-party/nora-ui"]'), null);
        assert.ok(f.select('[data-plugin="third-party/nora-mvu"]'));
        await f.select('[data-plugin="third-party/test"]').fire();
        assert.equal(f.selectAll('[data-plugin-action]').length, 2);
        assert.equal(f.select('[data-plugin-action="state"]'), null);
        assert.ok(f.text().includes(tr('页面加载状态')));
        await f.select('[data-plugin-management]').fire();
        assert.equal(f.managementOpens(), 1);
        await f.back(); await tick();
        assert.ok(f.select('[data-plugin-install]'));
        assert.equal(f.requests.filter(item => item.body).length, 0);
        assert.equal(f.runtimeReads(), 2);
    });

    test('builtins remain visible without user installs, have no uninstall or toggle actions', async () => {
        const f = fixture({ onlyBuiltins: true }); await f.controller.open();
        assert.equal(f.selectAll('[data-plugin]').length, 5);
        assert.ok(f.text().includes(tr('尚未安装第三方插件')));
        assert.ok(f.select('[data-plugin-install]'));
        await f.select('[data-plugin="third-party/nora-ledger"]').fire();
        assert.equal(f.selectAll('[data-plugin-action]').length, 0);
        assert.ok(f.text().includes(tr('内置插件随诺拉更新，不能单独卸载。')));
        assert.equal(f.requests.filter(item => item.body).length, 0);
    });

    test('inventory readers publish the same runtime snapshot to summaries without additional activation or writes', async () => {
        const f = fixture(), snapshots = [];
        const unsubscribe = f.controller.subscribeInventory(items => snapshots.push(items));
        const first = await f.controller.inventory();
        assert.equal(snapshots[0], first);
        assert.equal(first.find(item => item.builtin?.key === 'mvu').status, '本页已加载');
        f.runtime['third-party/nora-mvu'].loaded = false;
        await f.controller.inventory();
        assert.equal(snapshots[1].find(item => item.builtin?.key === 'mvu').runtime.loaded, false);
        unsubscribe();
        await f.controller.inventory();
        assert.equal(snapshots.length, 2);
        assert.equal(f.requests.filter(item => item.body).length, 0);
        assert.deepEqual(f.activations, []);
    });

    test('shared third-party extensions remain visible without local mutation controls', async () => {
        const f = fixture({ shared: true }); await f.controller.open();
        await f.select('[data-plugin="third-party/test"]').fire();
        assert.ok(f.text().includes(tr('管理员共享安装，请联系管理员管理。')));
        assert.equal(f.selectAll('[data-plugin-action]').length, 0);
    });

    test('install validates URL, requires confirmation, sends disabled=true, never auto-enables or reloads', async () => {
        const f = fixture(); await f.controller.open(); await f.select('[data-plugin-install]').fire();
        f.select('[name="url"]').value = 'https://secret@example.org/test';
        await f.select('[data-plugin-form]').fire('submit');
        assert.equal(f.confirmations.length, 0);
        assert.equal(f.select('[data-plugin-error]').hidden, false);
        f.select('[name="url"]').value = 'https://example.org/test'; f.accepted(false);
        await f.select('[data-plugin-form]').fire('submit');
        assert.equal(f.requests.filter(item => item.body).length, 0);
        f.accepted(true); await f.select('[data-plugin-form]').fire('submit'); await tick();
        const writes = f.requests.filter(item => item.body);
        assert.deepEqual(writes.map(item => item.body), [{ url: 'https://example.org/test', global: false, disabled: true }]);
        assert.equal(writes[0].headers['X-CSRF-Token'], 'test');
        assert.equal(f.reloads(), 0);
    });

    test('failed install retains the form and explains failure; retry is possible', async () => {
        const f = fixture(); await f.controller.open(); await f.select('[data-plugin-install]').fire();
        f.select('[name="url"]').value = 'https://example.org/test'; f.error(true);
        await f.select('[data-plugin-form]').fire('submit');
        assert.equal(f.select('[type="submit"]').disabled, false);
        assert.match(f.select('[data-plugin-error]').textContent, /simulated failure/);
        assert.equal(f.select('[name="url"]').value, 'https://example.org/test');
    });

    test('enable needs separate consent; in-flight actions are guarded and reload is explicit', async () => {
        const f = fixture(); await f.controller.manage(f.items[0], { back: f.controller.open });
        assert.equal(f.selectAll('[data-plugin-action]').length, 1);
        assert.equal(f.select('[data-plugin-action="update"]'), null);
        f.accepted(false); await f.select('[data-plugin-action="state"]').fire();
        assert.equal(f.requests.filter(item => item.body).length, 0);
        f.accepted(true);
        let release; f.hold(new Promise(resolve => { release = resolve; }));
        const action = f.select('[data-plugin-action="state"]'); const pending = action.fire(); await tick();
        assert.equal(f.guard(), false);
        await action.fire(); assert.equal(f.requests.filter(item => item.body).length, 1);
        f.hold(null); release(); await pending; await tick();
        assert.ok(f.text().includes(tr('已更改，待刷新')));
        assert.equal(f.reloads(), 0);
        f.generating(true); await f.select('[data-plugin-reload]').fire(); assert.equal(f.reloads(), 0);
        f.generating(false); await f.select('[data-plugin-reload]').fire(); assert.equal(f.reloads(), 1);
    });

    test('read failure offers retry and stale requests cannot overwrite a closed/replaced dialog', async () => {
        const f = fixture(); f.error(true); await f.controller.open();
        assert.match(f.text(), /simulated failure/);
        f.error(false); await f.select('[data-plugin-retry]').fire();
        assert.ok(f.select('[data-plugin-install]'));
        let release; f.hold(new Promise(resolve => { release = resolve; }));
        const reading = f.controller.open(); f.close(); release(); await reading;
        assert.equal(f.select('[data-plugin-install]'), null);
    });

    test('built-in loading is controlled only in extension management, separately from feature settings', async () => {
        const f = fixture();
        const helper = f.items.find(item => item.builtin?.key === 'tavern_helper');
        let settings = 0;
        await f.controller.manage(helper, { openSettings: () => { settings++; } });
        assert.equal(f.selectAll('[data-plugin-action]').length, 1);
        assert.equal(f.select('[data-plugin-action="delete"]'), null);
        await f.select('[data-plugin-settings]').fire();
        assert.equal(settings, 1);
        assert.deepEqual(f.builtinChanges, []);
        await f.select('[data-plugin-action="state"]').fire(); await tick();
        assert.deepEqual(f.builtinChanges, [{ name: helper.name, enabled: false }]);
        assert.ok(f.text().includes(tr('已更改，待刷新')));
        assert.equal(f.select('[data-plugin-settings]').disabled, true);
        assert.equal(f.requests.filter(item => item.body).length, 0, 'Must not use third-party storage for bundled plugin controls');
    });

    test('unloaded Helper asks before activation; reading either list never activates it', async () => {
        const f = fixture();
        const helper = f.items.find(item => item.builtin?.key === 'tavern_helper');
        f.runtime[helper.name].loaded = false;
        let settings = 0;
        await f.controller.open();
        await f.controller.manage(helper, { openSettings: () => { settings++; } });
        assert.deepEqual(f.activations, []);
        f.accepted(false); await f.select('[data-plugin-settings]').fire();
        assert.deepEqual(f.activations, []);
        f.accepted(true); await f.select('[data-plugin-settings]').fire();
        assert.deepEqual(f.activations, [helper.name]);
        assert.equal(settings, 1);
        assert.deepEqual(f.builtinChanges, [], 'Opening settings must not change stored consent');
    });

    test('specialised builtin settings never get a generic module switch', async () => {
        const f = fixture();
        for (const key of ['ledger', 'mvu', 'regex']) {
            await f.controller.manage(f.items.find(item => item.builtin?.key === key), { openSettings() {} });
            assert.equal(f.select('[data-plugin-action="state"]'), null);
            assert.ok(f.select('[data-plugin-settings]'));
        }
    });

    test('runtime read failure is retryable; library inventory never depends on it', async () => {
        const f = fixture(); f.runtimeError(true);
        await f.controller.open();
        assert.ok(f.select('[data-plugin-install]'));
        await f.controller.manage(f.items[0]);
        assert.match(f.text(), /runtime unavailable/);
        assert.equal(f.select('[data-plugin-action="state"]'), null);
        f.runtimeError(false); await f.select('[data-plugin-retry]').fire();
        await tick();
        assert.ok(f.select('[data-plugin-action="state"]'));
    });

    test('replaced sheets and changed world cannot apply a stale loading switch', async () => {
        const f = fixture();
        let current = true;
        await f.controller.manage(f.items[0], { isCurrent: () => current });
        const old = f.select('[data-plugin-action="state"]');
        current = false; await old.fire();
        assert.equal(f.confirmations.length, 0);
        current = true; await f.controller.open(); await old.fire();
        assert.equal(f.requests.filter(item => item.body).length, 0);
    });
});
