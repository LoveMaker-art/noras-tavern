import { describe } from 'node:test';

// Await each domain block so its hooks and global fixtures finish before the next.

// nora-extension-asset-router.test.mjs
await describe("extension asset router", async () => {
    const { default: assert } = await import("node:assert/strict");
    const { default: fs } = await import("node:fs");
    const { default: os } = await import("node:os");
    const { default: path } = await import("node:path");
    const { default: test } = await import("node:test");
    const { fileURLToPath } = await import("node:url");
    const { default: express } = await import("express");

    const { computeBrowserAssetManifest, computeExtensionAssetManifest, createVersionedExtensionRouteHandler, materializeBrowserAssetManifest } = await import("../src/nora-static-assets.js");
    const { setConfigFilePath } = await import("../src/util.js");

    setConfigFilePath(path.resolve('default/config.yaml'));
    const {
        createExtensionAssetRedirectHandler,
        createVersionedExtensionsRouter,
        router: workspaceRouter,
    } = await import('../src/workspace.js');
    const { router: extensionsRouter } = await import('../src/endpoints/extensions.js');

    function responseFixture() {
        return {
            status: 0,
            sentFile: '',
            options: null,
            headers: {},
            redirectStatus: 0,
            redirectTarget: '',
            sendStatus(value) {
                this.status = value;
                return this;
            },
            sendFile(value, options) {
                this.sentFile = value;
                this.options = options;
                return this;
            },
            setHeader(name, value) {
                this.headers[name] = value;
            },
            type(value) {
                this.headers['Content-Type'] = value;
            },
            redirect(status, target) {
                this.redirectStatus = status;
                this.redirectTarget = target;
                return this;
            },
        };
    }

    test('versioned extension routes serve only the package and release recorded at startup', async () => {
        const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'nora-extension-router-'));
        const userDirectory = path.join(fixture, 'user');
        const globalDirectory = path.join(fixture, 'global');
        const cacheDirectory = path.join(fixture, 'cache');
        const extensionDirectory = path.join(userDirectory, 'nora-mvu');
        fs.mkdirSync(extensionDirectory, { recursive: true });
        fs.writeFileSync(path.join(extensionDirectory, 'index.js'), 'export default {};');
        const manifest = computeExtensionAssetManifest({ userDirectory, globalDirectory });
        const release = manifest.extensions['third-party/nora-mvu'].groups.runtime.release;
        materializeBrowserAssetManifest({
            manifest: { namespaces: {}, extensions: manifest.extensions },
            cacheDirectory,
        });
        const handler = createVersionedExtensionRouteHandler(cacheDirectory);

        try {
            const success = responseFixture();
            await handler({ params: { release, extension: 'nora-mvu', 0: 'index.js' } }, success);
            assert.equal(fs.readFileSync(success.sentFile, 'utf8'), 'export default {};');
            assert.equal(success.options.headers['Cache-Control'], 'public, max-age=31536000, immutable');

            const wrongRelease = responseFixture();
            await handler({ params: { release: '0000000000000000', extension: 'nora-mvu', 0: 'index.js' } }, wrongRelease);
            assert.equal(wrongRelease.status, 404);

            const wrongPackage = responseFixture();
            await handler({ params: { release, extension: 'other-extension', 0: 'index.js' } }, wrongPackage);
            assert.equal(wrongPackage.status, 404);

            const unrecordedFile = responseFixture();
            await handler({ params: { release, extension: 'nora-mvu', 0: '../secret.txt' } }, unrecordedFile);
            assert.equal(unrecordedFile.status, 404);
        } finally {
            fs.rmSync(fixture, { recursive: true, force: true });
        }
    });

    test('legacy extension asset paths redirect to the matching package release', () => {
        const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'nora-extension-redirect-'));
        const userDirectory = path.join(fixture, 'user');
        const globalDirectory = path.join(fixture, 'global');
        const extensionDirectory = path.join(userDirectory, 'nora-mvu');
        fs.mkdirSync(path.join(extensionDirectory, 'vendor'), { recursive: true });
        fs.writeFileSync(path.join(extensionDirectory, 'vendor', 'bundle.js'), 'export default {};');
        const manifest = computeExtensionAssetManifest({ userDirectory, globalDirectory });
        const release = manifest.extensions['third-party/nora-mvu'].groups.vendor.release;
        const handler = createExtensionAssetRedirectHandler(manifest);

        try {
            const response = responseFixture();
            let nextCalled = false;
            handler({
                params: { extension: 'nora-mvu', 0: 'vendor/bundle.js' },
                originalUrl: '/scripts/extensions/third-party/nora-mvu/vendor/bundle.js?v=10',
            }, response, () => { nextCalled = true; });
            assert.equal(nextCalled, false);
            assert.equal(response.redirectStatus, 302);
            assert.equal(
                response.redirectTarget,
                `/extension-assets/${release}/scripts/extensions/third-party/nora-mvu/vendor/bundle.js?v=10`,
            );
            assert.equal(response.headers['Cache-Control'], 'no-cache, must-revalidate');

            const missing = responseFixture();
            handler({
                params: { extension: 'nora-mvu', 0: 'vendor/missing.js' },
                originalUrl: '/scripts/extensions/third-party/nora-mvu/vendor/missing.js',
            }, missing, () => { nextCalled = true; });
            assert.equal(nextCalled, true);
            assert.equal(missing.redirectStatus, 0);
        } finally {
            fs.rmSync(fixture, { recursive: true, force: true });
        }
    });

    test('runtime uses the bundled program for managed extensions without changing old copies', async t => {
        const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'nora-bundled-extension-router-'));
        let server;
        t.after(async () => {
            if (server?.listening) {
                await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
            }
            fs.rmSync(fixture, { recursive: true, force: true });
        });
        const userDirectory = path.join(fixture, 'extensions');
        const bundledDirectory = new URL('../../../native-extensions/', import.meta.url);
        const write = (name, script) => {
            const directory = path.join(userDirectory, name);
            fs.mkdirSync(directory, { recursive: true });
            fs.writeFileSync(path.join(directory, 'manifest.json'), JSON.stringify({ display_name: name }));
            fs.writeFileSync(path.join(directory, 'index.js'), script);
        };
        write('nora-ledger', 'old managed copy');
        write('nora-shell', 'retired managed copy');
        write('LocalFixture', 'user extension');
        fs.writeFileSync(path.join(userDirectory, 'nora-ledger', 'old-only.js'), 'must not shadow the bundle');
        const publicDirectory = path.join(fixture, 'public');
        const bundledLibPath = path.join(fixture, 'lib.js');
        const noraAssets = path.join(publicDirectory, 'dist', 'nora');
        fs.mkdirSync(noraAssets, { recursive: true });
        fs.writeFileSync(path.join(noraAssets, 'inline-modules.js'), '{"modules":[]}');
        fs.writeFileSync(bundledLibPath, 'export default {};');
        const manifest = computeBrowserAssetManifest({
            publicDirectory,
            bundledLibPath,
            userExtensionDirectory: userDirectory,
            globalExtensionDirectory: path.join(fixture, 'global'),
            bundledExtensionDirectory: fileURLToPath(bundledDirectory),
        });
        const ledgerAsset = manifest.extensions['third-party/nora-ledger'];
        const cacheDirectory = path.join(fixture, 'cache');
        materializeBrowserAssetManifest({
            manifest: { namespaces: {}, extensions: { 'third-party/nora-ledger': ledgerAsset } },
            cacheDirectory,
        });

        const app = express();
        app.use((request, _response, next) => {
            request.user = { profile: { handle: 'default-user' }, directories: { extensions: userDirectory } };
            next();
        });
        app.use('/extensions', extensionsRouter);
        app.use('/extension-assets', createVersionedExtensionsRouter(cacheDirectory));
        app.use(workspaceRouter);
        server = app.listen(0, '127.0.0.1');
        await new Promise((resolve, reject) => server.once('listening', resolve).once('error', reject));
        const fetchPath = route => fetch(`http://127.0.0.1:${server.address().port}${route}`);
        const asset = name => fetchPath(`/scripts/extensions/third-party/${name}/index.js`);
        const bundledScript = fs.readFileSync(new URL('nora-ledger/index.js', bundledDirectory), 'utf8');

        assert.equal(await (await asset('nora-ledger')).text(), bundledScript);
        const immutable = await fetchPath(`/extension-assets/${ledgerAsset.release}/scripts/extensions/third-party/nora-ledger/index.js`);
        assert.equal(await immutable.text(), bundledScript);
        assert.equal(immutable.headers.get('cache-control'), 'public, max-age=31536000, immutable');
        assert.equal((await fetchPath('/scripts/extensions/third-party/nora-ledger/old-only.js')).status, 404);
        assert.equal(await (await asset('LocalFixture')).text(), 'user extension');
        assert.equal((await asset('nora-shell')).status, 404);
        const discovered = await (await fetchPath('/extensions/discover')).json();
        assert.equal(discovered.filter(item => item.name === 'third-party/nora-ledger').length, 1);
        assert.ok(discovered.some(item => item.name === 'third-party/nora-ui'), 'bundle works without a per-user copy');
        assert.ok(discovered.some(item => item.name === 'third-party/LocalFixture' && item.type === 'local'));
        assert.ok(!discovered.some(item => item.name === 'third-party/nora-shell'));
        const library = await (await fetchPath('/extensions/library')).json();
        assert.equal(library.items.find(item => item.name === 'third-party/nora-ledger').displayName, 'Story Ledger');
        assert.equal(fs.readFileSync(path.join(userDirectory, 'nora-ledger/index.js'), 'utf8'), 'old managed copy');
        assert.equal(fs.readFileSync(path.join(userDirectory, 'nora-shell/index.js'), 'utf8'), 'retired managed copy');
    });
});

// nora-extension-module-routing.test.mjs
await describe("extension module routing", async () => {
    const { default: assert } = await import("node:assert/strict");
    const { default: fs } = await import("node:fs");
    const { default: path } = await import("node:path");
    const { default: test } = await import("node:test");
    const { fileURLToPath } = await import("node:url");

    const { init, parse } = await import("es-module-lexer");
    const { buildRuntimeManifest, collectManagedExtensionCoreBridges } = await import("../build/generate-nora-runtime-assets.mjs");

    const testDirectory = path.dirname(fileURLToPath(import.meta.url));
    const publicDirectory = path.resolve(testDirectory, '../public');
    const nativeExtensionsDirectory = path.resolve(testDirectory, '../../../native-extensions');
    const extensionLoader = fs.readFileSync(path.join(publicDirectory, 'scripts/extensions.js'), 'utf8');
    const indexTemplate = fs.readFileSync(path.join(publicDirectory, 'index.html'), 'utf8');
    const inlineManifest = await buildRuntimeManifest();

    await init;

    function staticImports(relativePath) {
        const source = fs.readFileSync(path.join(nativeExtensionsDirectory, relativePath), 'utf8');
        const [imports] = parse(source);
        return imports.filter(item => item.d === -1).map(item => source.slice(item.s, item.e));
    }

    test('extension JavaScript entries load from the immutable extension namespace', () => {
        assert.match(indexTemplate, /__NORA_EXTENSION_MODULE_URL__/);
        assert.match(extensionLoader, /normalized\.startsWith\('scripts\/extensions\/third-party\/'\)/);
        assert.match(extensionLoader, /return `nora-module\/\$\{normalized\}`/);
        assert.match(extensionLoader, /const importExtensionModule = url => import\(url\.startsWith\('nora-module\/'\)/);
    });

    test('only product-enabled bundled ST extensions enter the canonical module registry', () => {
        const productDisabledExtensions = new Set([
            'assets',
            'attachments',
            'connection-manager',
            'gallery',
            'memory',
            'token-counter',
        ]);
        const builtInExtensionsDirectory = path.join(publicDirectory, 'scripts/extensions');
        for (const entry of fs.readdirSync(builtInExtensionsDirectory, { withFileTypes: true })) {
            if (!entry.isDirectory()) continue;
            const manifestPath = path.join(builtInExtensionsDirectory, entry.name, 'manifest.json');
            if (!fs.existsSync(manifestPath)) continue;
            const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
            if (!manifest.js) continue;
            const modulePath = `scripts/extensions/${entry.name}/${manifest.js}`;
            if (productDisabledExtensions.has(entry.name)) {
                assert.equal(
                    inlineManifest.modules[modulePath],
                    undefined,
                    `product-disabled extension leaked into the inline manifest: ${modulePath}`,
                );
                continue;
            }
            assert.ok(inlineManifest.modules[modulePath], `bundled extension entry is absent from the inline manifest: ${modulePath}`);
        }
    });

    test('Tavern Helper shares Nora core module singletons instead of loading a second ST runtime', async () => {
        const imports = staticImports('JS-Slash-Runner/dist/index.js');
        const relativeImports = imports.filter(value => value.startsWith('.'));
        const coreImports = imports.filter(value => value.startsWith('nora-module/'));

        const bridge = '../../../../../scripts/nora-worlds/world-helper-identity.js';
        assert.deepEqual(relativeImports.sort(), [bridge, '../deferred-json-editor.js', '../nora-control-adapter.js'].sort());
        assert.ok((await collectManagedExtensionCoreBridges()).includes('scripts/nora-worlds/world-helper-identity.js'));
        assert.ok(inlineManifest.modules['scripts/nora-worlds/world-helper-identity.js']
            || inlineManifest.compiled?.['scripts/nora-worlds/world-helper-identity.js']
            || inlineManifest.network.includes('scripts/nora-worlds/world-helper-identity.js'));
        assert.equal(coreImports.length, imports.length - relativeImports.length);
        assert.ok(coreImports.includes('nora-module/script.js'));
        assert.ok(coreImports.includes('nora-module/scripts/openai.js'));
        assert.ok(coreImports.includes('nora-module/scripts/nora-compat/interaction-bridge.js'));

        for (const specifier of coreImports) {
            const modulePath = specifier.slice('nora-module/'.length);
            assert.ok(
                inlineManifest.modules[modulePath] || inlineManifest.compiled?.[modulePath],
                `managed extension core dependency is absent from the inline manifest: ${modulePath}`,
            );
        }
    });

    test('editor and faker libraries remain dynamic dependencies, not startup imports', () => {
        for (const [file, dependency] of [
            ['JS-Slash-Runner/deferred-json-editor.js', './lib/jsoneditor.js'],
            ['ST-Prompt-Template/deferred-faker.js', './libs/faker.mjs'],
        ]) {
            const source = fs.readFileSync(path.join(nativeExtensionsDirectory, file), 'utf8');
            const [imports] = parse(source);
            assert.equal(imports.filter(item => item.d === -1).length, 0);
            assert.ok(imports.some(item => item.d >= 0 && item.n === dependency));
            assert.ok(fs.existsSync(path.resolve(nativeExtensionsDirectory, path.dirname(file), dependency)));
        }
    });

    test('managed MVU entry shares the Nora compatibility module singleton', () => {
        const imports = staticImports('nora-mvu/index.js');
        assert.ok(imports.includes('nora-module/scripts/nora-compat/mvu-compatibility.js'));
        assert.ok(imports.includes('./runtime.js'));
        assert.ok(imports.includes('nora-module/scripts/nora-compat/mvu-update-observer.js'));
        assert.ok(imports.includes('nora-module/scripts/nora-compat/mvu-settings.js'));
        for (const specifier of imports.filter(value => value.startsWith('nora-module/'))) {
            const modulePath = specifier.slice('nora-module/'.length);
            assert.ok(inlineManifest.modules[modulePath] || inlineManifest.compiled?.[modulePath],
                `managed MVU core dependency is absent from the inline manifest: ${modulePath}`);
        }
    });
});
