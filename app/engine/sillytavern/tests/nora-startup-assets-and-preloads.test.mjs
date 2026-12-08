import { describe } from 'node:test';

// Await each domain block so its hooks and global fixtures finish before the next.

// nora-core-preloads.test.mjs
await describe("core preloads", async () => {
    const { default: assert } = await import("node:assert/strict");
    const { default: fs } = await import("node:fs");
    const { default: os } = await import("node:os");
    const { default: path } = await import("node:path");
    const { default: test } = await import("node:test");

    const { attachExtensionCoreBridges, attachCompiledModule, attachLegacyAsset, buildInlineModuleManifest, buildLegacyBundle, collectManagedExtensionCoreBridges, collectStaticModuleGraph, writePrecompressedAsset } = await import("../build/generate-nora-runtime-assets.mjs");

    test('packs the static core graph and rewrites local static and dynamic imports', async () => {
        const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'nora-core-preloads-'));
        fs.mkdirSync(path.join(fixture, 'modules'), { recursive: true });
        fs.writeFileSync(path.join(fixture, 'script.js'), [
            "import libs from './lib.js';",
            "import './modules/a.js';",
            "import('/modules/deferred.js');",
            'export { libs };',
        ].join('\n'));
        fs.writeFileSync(path.join(fixture, 'modules', 'a.js'), [
            "import '/modules/b.mjs?v=1';",
            "export const a = true;",
        ].join('\n'));
        fs.writeFileSync(path.join(fixture, 'modules', 'b.mjs'), [
            "import '/script.js';",
            "export const b = true;",
        ].join('\n'));
        fs.writeFileSync(path.join(fixture, 'modules', 'deferred.js'), 'export default true;');

        try {
            assert.deepEqual(await collectStaticModuleGraph('/script.js', fixture), [
                'modules/a.js',
                'modules/b.mjs?v=1',
                'script.js',
            ]);
            const packed = await buildInlineModuleManifest('/script.js', fixture);
            const decodedEntry = Buffer.from(packed.modules['script.js'].split(',')[1], 'base64').toString('utf8');
            assert.match(decodedEntry, /import\s*(?:["']|\(["'])nora-module\/modules\/a\.js/);
            assert.match(decodedEntry, /nora-module\/lib-core\.js/);
            assert.match(decodedEntry, /import\("nora-module\/modules\/deferred\.js"\)/);
            assert.match(decodedEntry, /sourceURL=nora-inline:\/script\.js/);
            const decodedAlias = Buffer.from(packed.aliases['script.js'].split(',')[1], 'base64').toString('utf8');
            assert.equal(decodedAlias, 'export * from "nora-module/script.js";\n');
            assert.deepEqual(packed.network, ['lib-core.js', 'modules/deferred.js']);
        } finally {
            fs.rmSync(fixture, { recursive: true, force: true });
        }
    });

    test('writes Brotli and Gzip companions without changing source bytes', async () => {
        const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'nora-precompressed-build-'));
        const target = path.join(fixture, 'asset.js');
        const content = 'export const value = "compressible";'.repeat(50);

        try {
            await writePrecompressedAsset(target, content);
            assert.equal(fs.readFileSync(target, 'utf8'), content);
            assert.ok(fs.statSync(`${target}.br`).size < Buffer.byteLength(content));
            assert.ok(fs.statSync(`${target}.gz`).size < Buffer.byteLength(content));
        } finally {
            fs.rmSync(fixture, { recursive: true, force: true });
        }
    });

    test('discovers managed extension imports that escape back into the ST core', async () => {
        const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'nora-extension-core-bridges-'));
        const coreDirectory = path.join(fixture, 'core');
        fs.mkdirSync(path.join(coreDirectory, 'scripts'), { recursive: true });
        fs.writeFileSync(path.join(coreDirectory, 'script.js'), 'export const core = true;');
        fs.writeFileSync(path.join(coreDirectory, 'scripts', 'openai.js'), 'export const openai = true;');
        const extensionDirectory = path.join(fixture, 'Example');
        fs.mkdirSync(path.join(extensionDirectory, 'dist'), { recursive: true });
        fs.writeFileSync(path.join(extensionDirectory, 'manifest.json'), JSON.stringify({ js: 'dist/index.js' }));
        fs.writeFileSync(path.join(extensionDirectory, 'dist', 'index.js'), [
            "import './local.js';",
            "export const loadOpenAi = () => import('../../../../../scripts/openai.js');",
        ].join('\n'));
        fs.writeFileSync(path.join(extensionDirectory, 'dist', 'local.js'), [
            "export const loadCore = () => import('../../../../../script.js');",
        ].join('\n'));

        try {
            assert.deepEqual(await collectManagedExtensionCoreBridges(fixture, coreDirectory), [
                'script.js',
                'scripts/openai.js',
            ]);

            const manifest = {
                modules: { 'scripts/openai.js': 'data:text/javascript;base64,ZXhwb3J0IHt9' },
                aliases: { 'scripts/openai.js': 'data:text/javascript;base64,ZXhwb3J0IHt9' },
                network: [],
            };
            attachExtensionCoreBridges(manifest, ['script.js', 'scripts/openai.js']);
            assert.deepEqual(manifest.extensionCoreBridges, ['script.js', 'scripts/openai.js']);
            assert.deepEqual(manifest.network, ['script.js']);
        } finally {
            fs.rmSync(fixture, { recursive: true, force: true });
        }
    });

    test('the managed Tavern Helper extra-model path has every ST core bridge available', async () => {
        const bridges = await collectManagedExtensionCoreBridges();
        assert.ok(bridges.includes('scripts/openai.js'));
        assert.ok(bridges.includes('scripts/power-user.js'));
        assert.ok(bridges.includes('scripts/group-chats.js'));
    });

    test('builds the ordered legacy compatibility bundle', async () => {
        const bundle = await buildLegacyBundle();
        assert.ok(bundle.indexOf('lib/jquery-3.5.1.min.js') < bundle.indexOf('lib/jquery-ui.min.js'));
        assert.ok(bundle.indexOf('lib/jquery-ui.min.js') < bundle.indexOf('lib/toastr.min.js'));
        assert.doesNotMatch(bundle, /sourceMappingURL=/);
    });

    test('references blocking compiled and legacy runtimes as immutable assets', async () => {
        const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'nora-compiled-preload-'));
        const compiledPath = path.join(fixture, 'lib-core.js');
        fs.writeFileSync(compiledPath, 'export const compiled = true;');
        const manifest = { modules: {}, aliases: {}, network: ['lib-core.js', 'lib/lazy.js'] };

        try {
            attachCompiledModule(manifest, 'lib-core.js', 'dist/nora/lib-core.js');
            attachLegacyAsset(manifest, 'dist/nora/legacy.js');
            assert.equal(manifest.compiled['lib-core.js'], 'dist/nora/lib-core.js');
            assert.equal(manifest.legacy, 'dist/nora/legacy.js');
            assert.equal(Object.hasOwn(manifest.modules, 'lib-core.js'), false);
            assert.equal(Object.hasOwn(manifest.aliases, 'lib-core.js'), false);
            assert.deepEqual(manifest.network, ['lib/lazy.js']);
        } finally {
            fs.rmSync(fixture, { recursive: true, force: true });
        }
    });
});

// nora-static-assets.test.mjs
await describe("static assets", async () => {
    const { default: assert } = await import("node:assert/strict");
    const { default: fs } = await import("node:fs");
    const { default: os } = await import("node:os");
    const { default: path } = await import("node:path");
    const { default: test } = await import("node:test");
    const { default: zlib } = await import("node:zlib");

    const { NORA_ASSET_NAMESPACE, computeBrowserAssetManifest, computeCompositeAssetRelease, computeExtensionAssetManifest, createAssetAllowlistMiddleware, createVersionedAssetRouteHandler, materializeBrowserAssetManifest, renderNoraIndex } = await import("../src/nora-static-assets.js");

    function makeFixture() {
        const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'nora-static-assets-'));
        const publicDirectory = path.join(fixture, 'public');
        const extensionsDirectory = path.join(fixture, 'extensions');
        fs.mkdirSync(path.join(publicDirectory, 'scripts'), { recursive: true });
        fs.mkdirSync(extensionsDirectory, { recursive: true });
        fs.writeFileSync(path.join(publicDirectory, 'script.js'), 'export const version = 1;');
        fs.writeFileSync(path.join(publicDirectory, 'scripts', 'runtime.js'), 'export const ready = true;');
        fs.mkdirSync(path.join(publicDirectory, 'dist', 'nora'), { recursive: true });
        fs.writeFileSync(path.join(publicDirectory, 'dist', 'nora', 'inline-modules.js'), JSON.stringify({
            modules: ['script.js', 'scripts/runtime.js'],
            network: ['lib.js'],
            compiled: { 'lib-core.js': 'dist/nora/lib-core.js' },
            extensionCoreBridges: ['script.js'],
            legacy: 'dist/nora/legacy.js',
        }));
        fs.writeFileSync(path.join(extensionsDirectory, 'index.js'), 'export default {};');
        const bundledLibPath = path.join(fixture, 'lib.js');
        fs.writeFileSync(bundledLibPath, 'lib-fixture');
        const options = { publicDirectory, bundledLibPath, globalExtensionDirectory: extensionsDirectory,
            userExtensionDirectory: path.join(fixture, 'user-extensions') };
        return { fixture, publicDirectory, extensionsDirectory, options };
    }

    test('browser release is stable for identical content and changes with executable content', () => {
        const { fixture, publicDirectory, options } = makeFixture();
        try {
            const initial = computeBrowserAssetManifest(options).release;
            assert.equal(computeBrowserAssetManifest(options).release, initial);
            assert.match(initial, /^[a-f0-9]{32}$/);
            fs.writeFileSync(path.join(publicDirectory, 'script.js'), 'export const version = 2;');
            assert.notEqual(computeBrowserAssetManifest(options).release, initial);
        } finally { fs.rmSync(fixture, { recursive: true, force: true }); }
    });

    test('user CSS and third-party extension directories do not invalidate browser release', () => {
        const { fixture, publicDirectory, options } = makeFixture();
        const css = path.join(publicDirectory, 'css', 'user.css');
        const extension = path.join(publicDirectory, 'scripts', 'extensions', 'third-party', 'custom.js');
        fs.mkdirSync(path.dirname(css), { recursive: true });
        fs.mkdirSync(path.dirname(extension), { recursive: true });
        try {
            fs.writeFileSync(css, 'body { color: red; }');
            fs.writeFileSync(extension, 'export const version = 1;');
            const initial = computeBrowserAssetManifest(options).release;
            fs.writeFileSync(css, 'body { color: blue; }');
            assert.equal(computeBrowserAssetManifest(options).release, initial);
            fs.writeFileSync(extension, 'export const version = 2;');
            assert.equal(computeBrowserAssetManifest(options).release, initial);
        } finally { fs.rmSync(fixture, { recursive: true, force: true }); }
    });
    test('composite release changes only when one namespace changes', () => {
        const initial = computeCompositeAssetRelease(['0123456789abcdef', 'fedcba9876543210']);
        assert.equal(initial, computeCompositeAssetRelease(['0123456789abcdef', 'fedcba9876543210']));
        assert.notEqual(initial, computeCompositeAssetRelease(['1123456789abcdef', 'fedcba9876543210']));
        assert.throws(() => computeCompositeAssetRelease(['not-a-hash']), /hexadecimal content hashes/i);
    });

    test('extension releases change independently and follow the effective user-over-global files', () => {
        const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'nora-extension-assets-'));
        const userDirectory = path.join(fixture, 'user');
        const globalDirectory = path.join(fixture, 'global');
        const globalMvu = path.join(globalDirectory, 'nora-mvu');
        const globalHelper = path.join(globalDirectory, 'JS-Slash-Runner');
        const userMvu = path.join(userDirectory, 'nora-mvu');

        try {
            fs.mkdirSync(globalMvu, { recursive: true });
            fs.mkdirSync(globalHelper, { recursive: true });
            fs.mkdirSync(userMvu, { recursive: true });
            fs.writeFileSync(path.join(globalMvu, 'index.js'), 'export const source = "global";');
            fs.writeFileSync(path.join(globalMvu, 'runtime.js'), 'export const runtime = 1;');
            fs.mkdirSync(path.join(globalMvu, 'vendor'), { recursive: true });
            fs.writeFileSync(path.join(globalMvu, 'vendor', 'zod.js'), 'export const zod = 1;');
            fs.writeFileSync(path.join(userMvu, 'index.js'), 'export const source = "user";');
            fs.writeFileSync(path.join(globalHelper, 'index.js'), 'export const helper = 1;');

            const initial = computeExtensionAssetManifest({ userDirectory, globalDirectory });
            const mvuRelease = initial.extensions['third-party/nora-mvu'].release;
            const mvuVendorRelease = initial.extensions['third-party/nora-mvu'].groups.vendor.release;
            const helperRelease = initial.extensions['third-party/JS-Slash-Runner'].release;
            assert.equal(
                initial.extensions['third-party/nora-mvu'].files['index.js'].source,
                path.join(userMvu, 'index.js'),
            );
            assert.equal(
                initial.extensions['third-party/nora-mvu'].files['runtime.js'].source,
                path.join(globalMvu, 'runtime.js'),
            );

            fs.writeFileSync(path.join(globalMvu, 'index.js'), 'export const source = "shadowed-global-change";');
            const shadowedChange = computeExtensionAssetManifest({ userDirectory, globalDirectory });
            assert.equal(shadowedChange.extensions['third-party/nora-mvu'].release, mvuRelease);
            assert.equal(shadowedChange.release, initial.release);

            fs.writeFileSync(path.join(userMvu, 'index.js'), 'export const source = "user-v2";');
            const mvuChange = computeExtensionAssetManifest({ userDirectory, globalDirectory });
            assert.notEqual(mvuChange.extensions['third-party/nora-mvu'].release, mvuRelease);
            assert.equal(mvuChange.extensions['third-party/nora-mvu'].groups.vendor.release, mvuVendorRelease);
            assert.equal(mvuChange.extensions['third-party/JS-Slash-Runner'].release, helperRelease);
            assert.notEqual(mvuChange.release, initial.release);

            fs.writeFileSync(path.join(globalMvu, 'vendor', 'zod.js'), 'export const zod = 2;');
            const vendorChange = computeExtensionAssetManifest({ userDirectory, globalDirectory });
            assert.equal(vendorChange.extensions['third-party/nora-mvu'].release, mvuChange.extensions['third-party/nora-mvu'].release);
            assert.notEqual(vendorChange.extensions['third-party/nora-mvu'].groups.vendor.release, mvuVendorRelease);
        } finally {
            fs.rmSync(fixture, { recursive: true, force: true });
        }
    });

    test('managed MVU documentation and build files do not invalidate browser assets', () => {
        const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'nora-mvu-non-browser-'));
        const userDirectory = path.join(fixture, 'user');
        const globalDirectory = path.join(fixture, 'global');
        const extensionDirectory = path.join(globalDirectory, 'nora-mvu');

        try {
            fs.mkdirSync(path.join(extensionDirectory, 'vendor'), { recursive: true });
            fs.mkdirSync(path.join(extensionDirectory, 'upstream'), { recursive: true });
            fs.mkdirSync(userDirectory, { recursive: true });
            fs.writeFileSync(path.join(extensionDirectory, 'runtime.js'), 'runtime-v1');
            fs.writeFileSync(path.join(extensionDirectory, 'vendor', 'zod.iife.js'), 'zod-v1');
            fs.writeFileSync(path.join(extensionDirectory, 'UPSTREAM.md'), 'documentation-v1');
            fs.writeFileSync(path.join(extensionDirectory, 'build-vendor.sh'), 'build-v1');
            fs.writeFileSync(path.join(extensionDirectory, 'upstream', 'nora.patch'), 'patch-v1');
            fs.writeFileSync(path.join(extensionDirectory, 'vendor', 'ZOD.LICENSE'), 'license-v1');

            const initial = computeExtensionAssetManifest({ userDirectory, globalDirectory });
            const extension = initial.extensions['third-party/nora-mvu'];
            assert.deepEqual(Object.keys(extension.groups.runtime.files), ['runtime.js']);
            assert.deepEqual(Object.keys(extension.groups.vendor.files), ['vendor/zod.iife.js']);

            fs.writeFileSync(path.join(extensionDirectory, 'UPSTREAM.md'), 'documentation-v2');
            fs.writeFileSync(path.join(extensionDirectory, 'build-vendor.sh'), 'build-v2');
            fs.writeFileSync(path.join(extensionDirectory, 'upstream', 'nora.patch'), 'patch-v2');
            fs.writeFileSync(path.join(extensionDirectory, 'vendor', 'ZOD.LICENSE'), 'license-v2');
            const changed = computeExtensionAssetManifest({ userDirectory, globalDirectory });
            assert.equal(changed.extensions['third-party/nora-mvu'].release, extension.release);
            assert.equal(changed.extensions['third-party/nora-mvu'].groups.vendor.release, extension.groups.vendor.release);
        } finally {
            fs.rmSync(fixture, { recursive: true, force: true });
        }
    });

    test('browser identity follows canonical bytes and verifies compressed companions', () => {
        const { fixture, publicDirectory, options } = makeFixture();
        const sourcePath = path.join(publicDirectory, 'scripts', 'runtime.js');
        const brotliPath = sourcePath + '.br';
        try {
            const source = fs.readFileSync(sourcePath);
            fs.writeFileSync(brotliPath, zlib.brotliCompressSync(source, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 } }));
            const initial = computeBrowserAssetManifest(options).release;
            fs.writeFileSync(brotliPath, zlib.brotliCompressSync(source, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 8 } }));
            assert.equal(computeBrowserAssetManifest(options).release, initial);
            fs.writeFileSync(brotliPath, zlib.brotliCompressSync(Buffer.from('different')));
            assert.throws(() => computeBrowserAssetManifest(options), /does not match scripts\/runtime\.js/i);
        } finally { fs.rmSync(fixture, { recursive: true, force: true }); }
    });
    test('index rendering injects independently addressable asset namespaces', () => {
        const namespace = name => ({ name, release: '1'.repeat(32), fullDigest: '1'.repeat(64), files: {} });
        const namespaces = Object.fromEntries(Object.values(NORA_ASSET_NAMESPACE).map(name => [name, namespace(name)]));
        namespaces[NORA_ASSET_NAMESPACE.noraEntry] = namespace(NORA_ASSET_NAMESPACE.noraEntry);
        namespaces[NORA_ASSET_NAMESPACE.shell] = { ...namespace(NORA_ASSET_NAMESPACE.shell), release: '2'.repeat(32) };
        namespaces[NORA_ASSET_NAMESPACE.vendorCore] = { ...namespace(NORA_ASSET_NAMESPACE.vendorCore), release: '3'.repeat(32) };
        namespaces[NORA_ASSET_NAMESPACE.vendorLegacy] = { ...namespace(NORA_ASSET_NAMESPACE.vendorLegacy), release: '4'.repeat(32) };
        const manifest = {
            schemaVersion: 3,
            release: '0'.repeat(32),
            namespaces,
            extensions: {
                'third-party/nora-ui': { release: '5'.repeat(32) },
                'third-party/nora-mvu': { release: '6'.repeat(32) },
            },
            runtimeModules: {
                modules: ['script.js'],
                network: ['lib.js'],
                compiled: { 'lib-core.js': 'dist/nora/lib-core.js' },
                extensionCoreBridges: ['script.js'],
                legacy: 'dist/nora/legacy.js',
            },
        };
        const rendered = renderNoraIndex(
            '{{NORA_IMPORT_MAP}}\n{{NORA_INLINE_MANIFEST_URL}}\n{{NORA_ASSET_BASES}}\n{{NORA_SHELL_ASSET_BASE}}\n{{NORA_EXTENSION_ASSET_BASE}}\n{{NORA_EXTENSION_ASSET_RELEASES}}\n{{NORA_EXTENSION_ASSET_GROUP_RELEASES}}\n{{NORA_VENDOR_ASSET_BASE}}\n{{NORA_LEGACY_ASSET_BASE}}\n{{NORA_ASSET_RELEASE}}',
            manifest,
        );

        assert.match(rendered, /^\/asset-files\/compat-runtime\/1{32}\/dist\/nora\/inline-modules\.js/m);
        assert.match(rendered, /"nora-module\/script\.js":"\/asset-files\/st-static\/1{32}\/script\.js"/);
        assert.match(rendered, /"\/lib\.js":"\/asset-files\/vendor-core\/3{32}\/dist\/nora\/lib-core\.js"/);
        const { imports } = JSON.parse(rendered.split('\n')[0]);
        const resolvePrefix = specifier => {
            if (imports[specifier]) return imports[specifier];
            const prefix = Object.keys(imports).filter(key => key.endsWith('/') && specifier.startsWith(key)).sort((a, b) => b.length - a.length)[0];
            return prefix ? imports[prefix] + specifier.slice(prefix.length) : specifier;
        };
        assert.equal(resolvePrefix('/scripts/extensions/third-party/user-plugin/index.js'), '/scripts/extensions/third-party/user-plugin/index.js');
        assert.equal(resolvePrefix('/scripts/extensions/third-party/user-plugin/lib/helper.js'), '/scripts/extensions/third-party/user-plugin/lib/helper.js');
        assert.equal(resolvePrefix('/scripts/extensions.js'), `/asset-files/st-static/${'1'.repeat(32)}/scripts/extensions.js`);
        assert.match(rendered, /\/asset-files\/nora-shell\/2{32}/);
        assert.match(rendered, /\/extension-assets\/5{32}/);
        assert.match(rendered, /\/asset-files\/vendor-core\/3{32}/);
        assert.match(rendered, /\/asset-files\/vendor-legacy\/4{32}/);
        assert.match(rendered, new RegExp(`^${'0'.repeat(32)}$`, 'm'));
        assert.throws(() => renderNoraIndex('x', { schemaVersion: 3, release: 'manual-version' }), /valid Nora browser asset manifest/i);
    });

    function makeBrowserManifestFixture() {
        const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'nora-browser-manifest-'));
        const publicDirectory = path.join(fixture, 'public');
        const userExtensionDirectory = path.join(fixture, 'user-extensions');
        const globalExtensionDirectory = path.join(fixture, 'global-extensions');
        const bundledLibPath = path.join(fixture, 'lib.js');
        const files = {
            entry: path.join(publicDirectory, 'dist', 'nora', 'entry.js'),
            chunk: path.join(publicDirectory, 'dist', 'nora', '333.js'),
            compatibility: path.join(publicDirectory, 'dist', 'nora', 'inline-modules.js'),
            vendorCore: path.join(publicDirectory, 'dist', 'nora', 'lib-core.js'),
            vendorLegacy: path.join(publicDirectory, 'dist', 'nora', 'legacy.js'),
            shell: path.join(publicDirectory, 'css', 'nora-runtime-contract.css'),
            stStatic: path.join(publicDirectory, 'scripts', 'group-chats.js'),
        };
        for (const [name, filePath] of Object.entries(files)) {
            fs.mkdirSync(path.dirname(filePath), { recursive: true });
            fs.writeFileSync(filePath, name === 'compatibility'
                ? JSON.stringify({
                    modules: ['script.js', 'scripts/group-chats.js'],
                    network: ['lib.js'],
                    compiled: { 'lib-core.js': 'dist/nora/lib-core.js' },
                    extensionCoreBridges: ['script.js'],
                    legacy: 'dist/nora/legacy.js',
                })
                : `${name}-v1`);
        }
        fs.mkdirSync(userExtensionDirectory, { recursive: true });
        fs.mkdirSync(path.join(globalExtensionDirectory, 'nora-mvu', 'vendor'), { recursive: true });
        fs.writeFileSync(path.join(globalExtensionDirectory, 'nora-mvu', 'runtime.js'), 'mvu-v1');
        fs.writeFileSync(path.join(globalExtensionDirectory, 'nora-mvu', 'vendor', 'zod.js'), 'zod-v1');
        fs.writeFileSync(bundledLibPath, 'lib-v1');
        const options = { publicDirectory, bundledLibPath, userExtensionDirectory, globalExtensionDirectory };
        return { fixture, files, options };
    }

    test('browser manifest invalidates only the namespace whose final bytes changed', () => {
        const { fixture, files, options } = makeBrowserManifestFixture();
        try {
            const initial = computeBrowserAssetManifest(options);
            assert.match(initial.release, /^[a-f0-9]{32}$/);
            fs.writeFileSync(files.entry, 'entry-v2');
            const entryChange = computeBrowserAssetManifest(options);
            assert.notEqual(entryChange.namespaces[NORA_ASSET_NAMESPACE.noraEntry].release, initial.namespaces[NORA_ASSET_NAMESPACE.noraEntry].release);
            for (const name of Object.values(NORA_ASSET_NAMESPACE).filter(name => name !== NORA_ASSET_NAMESPACE.noraEntry)) {
                assert.equal(entryChange.namespaces[name].release, initial.namespaces[name].release, `${name} should keep its cache key`);
            }
            assert.equal(entryChange.extensions['third-party/nora-mvu'].release, initial.extensions['third-party/nora-mvu'].release);

            fs.writeFileSync(files.stStatic, 'st-static-v2');
            const stChange = computeBrowserAssetManifest(options);
            assert.notEqual(stChange.namespaces[NORA_ASSET_NAMESPACE.stStatic].release, entryChange.namespaces[NORA_ASSET_NAMESPACE.stStatic].release);
            for (const name of Object.values(NORA_ASSET_NAMESPACE).filter(name => name !== NORA_ASSET_NAMESPACE.stStatic)) {
                assert.equal(stChange.namespaces[name].release, entryChange.namespaces[name].release, `${name} should survive an ST-only update`);
            }

            fs.writeFileSync(path.join(options.globalExtensionDirectory, 'nora-mvu', 'runtime.js'), 'mvu-v2');
            const mvuChange = computeBrowserAssetManifest(options);
            assert.notEqual(mvuChange.extensions['third-party/nora-mvu'].release, entryChange.extensions['third-party/nora-mvu'].release);
            assert.equal(
                mvuChange.extensions['third-party/nora-mvu'].groups.vendor.release,
                entryChange.extensions['third-party/nora-mvu'].groups.vendor.release,
            );
            for (const name of Object.values(NORA_ASSET_NAMESPACE)) {
                assert.equal(mvuChange.namespaces[name].release, stChange.namespaces[name].release, `${name} should survive an MVU-only update`);
            }

            const ttsDirectory = path.join(options.globalExtensionDirectory, 'user-tts');
            fs.mkdirSync(ttsDirectory, { recursive: true });
            fs.writeFileSync(path.join(ttsDirectory, 'index.js'), 'tts-v1');
            const ttsAddition = computeBrowserAssetManifest(options);
            // Installable third-party plugins must not be frozen in the startup snapshot.
            assert.equal(ttsAddition.extensions['third-party/user-tts'], undefined);
            assert.equal(ttsAddition.release, mvuChange.release);
            assert.equal(ttsAddition.extensions['third-party/nora-mvu'].release, mvuChange.extensions['third-party/nora-mvu'].release);
            for (const name of Object.values(NORA_ASSET_NAMESPACE)) {
                assert.equal(ttsAddition.namespaces[name].release, mvuChange.namespaces[name].release, `${name} should survive a TTS-only addition`);
            }
        } finally {
            fs.rmSync(fixture, { recursive: true, force: true });
        }
    });

    test('materialized snapshots keep the previous generation byte-for-byte addressable', () => {
        const { fixture, files, options } = makeBrowserManifestFixture();
        const cacheDirectory = path.join(fixture, 'cache');
        try {
            const first = computeBrowserAssetManifest(options);
            materializeBrowserAssetManifest({ manifest: first, cacheDirectory });
            const oldRelease = first.namespaces[NORA_ASSET_NAMESPACE.noraEntry].release;
            fs.writeFileSync(files.entry, 'entry-v2');
            const second = computeBrowserAssetManifest(options);
            materializeBrowserAssetManifest({ manifest: second, cacheDirectory });

            const handler = createVersionedAssetRouteHandler(cacheDirectory);
            const sent = [];
            const response = {
                type() {},
                setHeader() {},
                sendStatus(status) { sent.push({ status }); },
                sendFile(filePath) { sent.push({ filePath, bytes: fs.readFileSync(filePath, 'utf8') }); },
            };
            handler({ params: { namespace: NORA_ASSET_NAMESPACE.noraEntry, release: oldRelease, 0: 'dist/nora/entry.js' } }, response);
            handler({ params: { namespace: NORA_ASSET_NAMESPACE.noraEntry, release: second.namespaces[NORA_ASSET_NAMESPACE.noraEntry].release, 0: 'dist/nora/entry.js' } }, response);
            handler({ params: { namespace: NORA_ASSET_NAMESPACE.noraEntry, release: 'f'.repeat(32), 0: 'dist/nora/entry.js' } }, response);

            assert.equal(sent[0].bytes, 'entry-v1');
            assert.equal(sent[1].bytes, 'entry-v2');
            assert.equal(sent[2].status, 404);
        } finally {
            fs.rmSync(fixture, { recursive: true, force: true });
        }
    });

    test('asset cache rebuilds missing bytes but retains unknown hash-shaped folders during generation pruning', () => {
        const { fixture, files, options } = makeBrowserManifestFixture();
        const cacheDirectory = path.join(fixture, 'cache');
        try {
            const first = computeBrowserAssetManifest(options);
            materializeBrowserAssetManifest({ manifest: first, cacheDirectory });
            const parent = path.join(cacheDirectory, 'namespaces', NORA_ASSET_NAMESPACE.noraEntry);
            const release = first.namespaces[NORA_ASSET_NAMESPACE.noraEntry].release;
            const cached = path.join(parent, release, 'dist/nora/entry.js');
            fs.unlinkSync(cached);
            materializeBrowserAssetManifest({ manifest: first, cacheDirectory });
            assert.equal(fs.readFileSync(cached, 'utf8'), 'entry-v1');
            const manual = path.join(parent, 'a'.repeat(32));
            fs.mkdirSync(manual);
            fs.writeFileSync(path.join(manual, 'notes.txt'), 'User file');
            fs.utimesSync(manual, new Date(0), new Date(0));
            for (const version of [2, 3]) {
                fs.writeFileSync(files.entry, `entry-v${version}`);
                materializeBrowserAssetManifest({ manifest: computeBrowserAssetManifest(options), cacheDirectory });
            }
            assert.equal(fs.readFileSync(path.join(manual, 'notes.txt'), 'utf8'), 'User file');
            assert.equal(fs.readdirSync(parent).length, 3, 'two owned generations plus the unowned folder');
            assert.equal(fs.readFileSync(files.entry, 'utf8'), 'entry-v3');
            const current = computeBrowserAssetManifest(options);
            const currentDirectory = path.join(parent, current.namespaces[NORA_ASSET_NAMESPACE.noraEntry].release);
            const userFile = path.join(currentDirectory, 'user-notes.txt');
            fs.writeFileSync(userFile, 'Do not erase during rebuild');
            fs.unlinkSync(path.join(currentDirectory, 'dist/nora/entry.js'));
            assert.throws(() => materializeBrowserAssetManifest({ manifest: current, cacheDirectory }), /unowned/i);
            assert.equal(fs.readFileSync(userFile, 'utf8'), 'Do not erase during rebuild');
        } finally {
            fs.rmSync(fixture, { recursive: true, force: true });
        }
    });

    test('versioned production route prefers a verified precompressed representation', () => {
        const { fixture, publicDirectory, options } = makeFixture();
        const sourcePath = path.join(publicDirectory, 'scripts', 'runtime.js');
        fs.writeFileSync(sourcePath + '.br', zlib.brotliCompressSync(fs.readFileSync(sourcePath)));
        const cacheDirectory = path.join(fixture, 'cache');
        const headers = new Map();
        let sentFile = '';
        try {
            const manifest = computeBrowserAssetManifest(options);
            materializeBrowserAssetManifest({ manifest, cacheDirectory });
            const namespace = Object.values(manifest.namespaces).find(value => value.files['scripts/runtime.js']);
            const handler = createVersionedAssetRouteHandler(cacheDirectory);
            handler({ params: { namespace: namespace.name, release: namespace.release, 0: 'scripts/runtime.js' },
                acceptsEncodings: () => 'br' }, {
                type: value => headers.set('Content-Type', value),
                setHeader: (key, value) => headers.set(key, value),
                sendFile: (value, settings) => { sentFile = value; headers.set('Cache-Control', settings.headers['Cache-Control']); },
                sendStatus: () => assert.fail('verified compressed asset must be served'),
            });
            assert.ok(sentFile.endsWith('runtime.js.br'));
            assert.deepEqual(zlib.brotliDecompressSync(fs.readFileSync(sentFile)), fs.readFileSync(sourcePath));
            assert.equal(headers.get('Content-Encoding'), 'br');
            assert.equal(headers.get('Vary'), 'Accept-Encoding');
            assert.equal(headers.get('Cache-Control'), 'public, max-age=31536000, immutable');
        } finally { fs.rmSync(fixture, { recursive: true, force: true }); }
    });
    test('an independently hashed asset namespace serves only files included in its release', () => {
        const middleware = createAssetAllowlistMiddleware([
            'dist/nora/lib-core.js',
            'dist/nora/legacy.js',
        ]);
        let continued = false;
        let status = 0;
        const response = { sendStatus: value => { status = value; } };

        middleware({ path: '/dist/nora/lib-core.js' }, response, () => { continued = true; });
        assert.equal(continued, true);
        assert.equal(status, 0);

        continued = false;
        middleware({ path: '/locales/zh-cn.json' }, response, () => { continued = true; });
        assert.equal(continued, false);
        assert.equal(status, 404);
    });
});

// nora-startup-preload.test.mjs
await describe("startup preload", async () => {
    const { default: assert } = await import("node:assert/strict");
    const { default: fs } = await import("node:fs");
    const { default: vm } = await import("node:vm");
    const { default: test } = await import('node:test');

    test('inline preload syntax, clone/import-map combinations and legacy failure isolation', async () => {
        const html=fs.readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
        let scripts=0;
        for(const [,attrs,body] of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)){
         if(/type=["'](?:importmap|application\/json)["']/.test(attrs)||!body.trim())continue;
         new vm.Script(body.replace(/\{\{[A-Z_]+\}\}/g, '{}'));scripts++;
        }
        const start=html.indexOf('        // Start fetching compatibility modules');
        const end=html.indexOf('        globalThis.__NORA_MODULE_LOADER_PROMISE__ =',start);
        const setup=html.slice(start,end);
        const preludeStart=html.indexOf('            const compatibilityPreludeModules =');
        const preludeEnd=html.indexOf('                preludeResource.complete',preludeStart);
        const ordered=html.slice(preludeStart,preludeEnd).replace('            try {','');
        for(const native of [true,false])for(const importMap of [true,false]){
         const links=[],calls=[];
         const ctx=vm.createContext({structuredClone:native?()=>{}:undefined,
         __NORA_VENDOR_ASSET_BASE__:'/asset-files/vendor/v1',
         __NORA_ASSET_BASES__:{'nora-entry':'/asset-files/entry/v1','st-static':'/asset-files/static/v1'},
         __NORA_TRACK_BOOT_RESOURCE__:()=>({complete(){},fail(){}}),
         recordAssetCacheMilestone(){},
         HTMLScriptElement:{supports:()=>importMap},
         document:{querySelector:()=>({textContent:JSON.stringify({imports:{'nora-module/core.js':'/asset-files/static/v1/core.js','nora-module/alias.js':'/asset-files/static/v1/core.js','nora-module/lib/eventemitter.js':'/asset-files/static/v1/lib/eventemitter.js','nora-module/lib/structured-clone/index.js':'/asset-files/static/v1/lib/structured-clone/index.js','nora-module/external.js':'https://example.org/x.js'}})}),querySelectorAll:()=>links,createElement:()=>({addEventListener(){},getAttribute(k){return this[k]}}),head:{append(x){links.push(x)}}},
         __NORA_LOAD_MODULE__:async s=>{calls.push('start:'+s);await Promise.resolve();calls.push('end:'+s);}
         });
         vm.runInContext(setup,ctx);
         assert.equal(links.length,0,'no fetch before runtime start');
         vm.runInContext('__NORA_START_RUNTIME_ASSETS__(); __NORA_START_RUNTIME_ASSETS__();',ctx);
         if(ctx.__NORA_PRELOAD_CORE_GRAPH__){
          assert.equal(links.length,native?5:10,'bulk graph must wait for legacy completion');
          vm.runInContext('__NORA_PRELOAD_CORE_GRAPH__(); __NORA_PRELOAD_CORE_GRAPH__();',ctx);
         }
         assert.equal(links.length,(native?5:10)+(importMap?1:0),'preload once, with dependency closure for fallback');
         assert.equal(links.filter(x=>x.href.includes('structured-clone')).length,native?0:5);
         assert.ok(links.every(x=>x.rel==='modulepreload'&&x.href.startsWith('/asset-files/')));
         await vm.runInContext('(async()=>{'+ordered+'})()',ctx);
         assert.equal(calls.length,native?6:8);
         for(let i=0;i<calls.length;i+=2)assert.equal(calls[i].slice(6),calls[i+1].slice(4),'keep ordered evaluation');
         console.log('PASS',native?'native structuredClone':'fallback structuredClone',importMap?'native import map':'shim branch');
        }
        console.log('PASS inline script syntax:',scripts);

        // Execute the real legacy loader boundary, including failure paths.
        const legacyStart = html.indexOf('        globalThis.__NORA_LEGACY_RUNTIME_PROMISE__ =');
        const legacyEnd = html.indexOf('        globalThis.__NORA_MODULE_BOOTSTRAP_PROMISE__ =', legacyStart);
        assert.ok(legacyStart >= 0 && legacyEnd > legacyStart);
        for (const outcome of ['success', 'preload-error', 'legacy-error']) {
         const events = {};
         let releaseRuntime;
         let appended = false;
         let graphCalls = 0;
         const context = vm.createContext({
          __NORA_RUNTIME_ASSET_START_PROMISE__: new Promise(resolve => { releaseRuntime = resolve; }),
          __NORA_BOOT_METRICS__: { milestones: [], startedAt: 0 },
          __NORA_LEGACY_ASSET_BASE__: '/asset-files/legacy/v1',
          performance: { now: () => 1 },
          console: { warn() {} },
          __NORA_TRACK_BOOT_RESOURCE__: () => ({ complete() {}, fail() {} }),
          __NORA_REPORT_EARLY_BOOT_METRICS__() {},
          __NORA_PRELOAD_CORE_GRAPH__() {
           graphCalls++;
           if (outcome === 'preload-error') throw new Error('preload unavailable');
          },
          document: {
           createElement: () => ({ addEventListener(name, callback) { events[name] = callback; } }),
           body: { append(script) { appended = true; assert.equal(script.fetchPriority, 'high'); } },
          },
         });
         vm.runInContext(html.slice(legacyStart, legacyEnd), context);
         assert.equal(appended, false);
         releaseRuntime();
         await Promise.resolve();
         assert.equal(appended, true);
         assert.equal(graphCalls, 0, 'core graph must not compete with legacy download');
         if (outcome === 'legacy-error') {
          events.error();
          await assert.rejects(context.__NORA_LEGACY_RUNTIME_PROMISE__, /legacy runtime failed/);
          assert.equal(graphCalls, 0);
         } else {
          events.load();
          await context.__NORA_LEGACY_RUNTIME_PROMISE__;
          assert.equal(graphCalls, 1);
         }
        }
        console.log('PASS legacy ordering and optional-preload failure isolation');
    });
});
