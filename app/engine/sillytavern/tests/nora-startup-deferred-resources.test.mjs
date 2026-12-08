import { describe } from 'node:test';

// Await each domain block so its hooks and global fixtures finish before the next.

// nora-deferred-faker.test.mjs
await describe("deferred faker", async () => {
    const { default: test } = await import("node:test");
    const { default: assert } = await import("node:assert/strict");
    const { default: fs } = await import("node:fs");
    const { createFakerLoader } = await import("../../../native-extensions/ST-Prompt-Template/deferred-faker.js");
    const { transformDeferredFaker } = await import("../../../native-extensions/ST-Prompt-Template/apply-deferred-faker.mjs");

    test('faker is lazy, shares concurrent loads and returns the original synchronous namespace', async () => {
        let calls = 0;
        const namespace = { en: { person: { firstName: () => 'Example' } } };
        const load = createFakerLoader(async () => { calls++; return namespace; });
        assert.equal(calls, 0);
        const [first, second] = await Promise.all([load(), load()]);
        assert.equal(calls, 1);
        assert.equal(first, namespace);
        assert.equal(second.en.person.firstName(), 'Example');
    });

    test('a failed faker dependency is not converted to an undefined template variable', async () => {
        let calls = 0;
        const load = createFakerLoader(async () => { if (++calls === 1) throw new Error('offline'); return {}; });
        await assert.rejects(load(), /offline/);
        assert.deepEqual(await load(), {});
    });

    test('pinned template transform awaits faker before constructing any public context', () => {
        const source = fs.readFileSync(new URL('../../../native-extensions/ST-Prompt-Template/dist/index.js', import.meta.url), 'utf8');
        const transformed = transformDeferredFaker(source);
        assert.equal(transformDeferredFaker(transformed), transformed);
        assert.ok(!transformed.includes('from"../libs/faker.mjs"'));
        assert.ok(!transformed.includes('2395:e=>'));
        assert.match(transformed, /async function Hf\(e\)\{Gm.faker=await noraLoadFaker\(\);/);
        assert.match(transformed, /faker:Gm.faker/);
        assert.throws(() => transformDeferredFaker('unknown bundle'), /anchors/);
    });
});

// nora-deferred-json-editor.test.mjs
await describe("deferred json editor", async () => {
    const { default: test } = await import("node:test");
    const { default: assert } = await import("node:assert/strict");
    const { default: fs } = await import("node:fs");
    const { default: vm } = await import("node:vm");
    const { createRequire } = await import("node:module");
    const { mountJSONEditor } = await import("../../../native-extensions/JS-Slash-Runner/deferred-json-editor.js");
    const { transformDeferredEditor } = await import("../../../native-extensions/JS-Slash-Runner/apply-deferred-json-editor.mjs");

    function target() {
        const attributes = new Map();
        return { textContent: '', attributes, setAttribute: (k, v) => attributes.set(k, v), removeAttribute: k => attributes.delete(k) };
    }

    test('editor waits for its dependency and uses latest state at initialization', async () => {
        let release;
        let content = 'old';
        let actual;
        const element = target();
        const pending = mountJSONEditor({ target: element, disposed: () => false,
            load: () => new Promise(resolve => { release = resolve; }), initialize: () => { actual = content; } });
        assert.equal(actual, undefined);
        assert.equal(element.attributes.get('aria-busy'), 'true');
        content = 'new';
        release({});
        await pending;
        assert.equal(actual, 'new');
        assert.equal(element.attributes.size, 0);
    });

    test('closing during download never creates an editor on the detached target', async () => {
        let release;
        let closed = false;
        let initialized = false;
        const pending = mountJSONEditor({ target: target(), disposed: () => closed,
            load: () => new Promise(resolve => { release = resolve; }), initialize: () => { initialized = true; } });
        closed = true;
        release({});
        await pending;
        assert.equal(initialized, false);
    });

    test('failed editor loading clears busy state without initializing or changing variables', async context => {
        context.mock.method(console, 'error', () => {});
        const element = target();
        let initialized = false;
        await mountJSONEditor({ target: element, disposed: () => false,
            load: async () => { throw new Error('offline'); }, initialize: () => { initialized = true; } });
        assert.equal(initialized, false);
        assert.equal(element.attributes.size, 0);
        assert.match(element.textContent, /could not be loaded/);
    });

    test('managed transform is guarded, idempotent and removes the eager dependency', () => {
        const source = fs.readFileSync(new URL('../../../native-extensions/JS-Slash-Runner/dist/index.js', import.meta.url), 'utf8');
        const transformed = transformDeferredEditor(source);
        assert.equal(transformDeferredEditor(transformed), transformed);
        assert.ok(!transformed.includes('from"../lib/jsoneditor.js"'));
        assert.match(transformed, /noraStopEditorWatch\?\.\(\)/);
        assert.throws(() => transformDeferredEditor('unknown bundle'), /anchors/);
    });

    test('shipped component initializes current variables and disposes its asynchronous watcher', async () => {
        const source = fs.readFileSync(new URL('../../../native-extensions/JS-Slash-Runner/dist/index.js', import.meta.url), 'utf8');
        const { parse } = createRequire(import.meta.url)('acorn');
        const components = [];
        const visit = node => {
            if (!node || typeof node !== 'object') return;
            if (node.type === 'VariableDeclarator' && node.init?.type === 'CallExpression'
                && node.init.arguments[0]?.properties?.some(property => property.key?.name === '__name'
                    && property.value?.quasis?.[0]?.value?.cooked === 'JsonEditor')) components.push(node.init);
            for (const value of Object.values(node)) {
                if (Array.isArray(value)) value.forEach(visit);
                else if (value && typeof value === 'object') visit(value);
            }
        };
        visit(parse(source, { ecmaVersion: 'latest', sourceType: 'module' }));
        assert.equal(components.length, 1, 'the pinned Helper must contain one JsonEditor component');
        let mounted, unmount, release;
        let watched = 0, stopped = 0, destroyed = 0, cancelled = 0;
        let options;
        const content = { value: { value: 'old' } };
        const element = target();
        const component = vm.runInNewContext(source.slice(components[0].start, components[0].end), {
            L: value => value, Cs: Object.assign, Os: () => content, Go: () => ({ value: element }),
            _: { debounce: fn => Object.assign(fn, { cancel: () => cancelled++ }) },
            is: fn => { mounted = fn; }, as: fn => { unmount = fn; },
            I: () => { watched++; return () => stopped++; },
            noraMountJSONEditor: args => mountJSONEditor({ ...args, load: () => new Promise(resolve => { release = resolve; }) }),
            document: { documentElement: { style: { setProperty() {} } } },
            p4: 1000, f4: JSON.parse, f: () => 'en', setTimeout,
        });
        component.setup({}, { expose() {} });
        const pending = mounted();
        content.value = { value: 'latest' };
        release({ Mode: { tree: 'tree', text: 'text' }, ValidationSeverity: { error: 'error' },
            createJSONEditor: value => { options = value; return { destroy: () => destroyed++ }; } });
        await pending;
        assert.equal(options.props.content.json, content.value);
        assert.equal(watched, 1);
        unmount();
        assert.equal(stopped, 1);
        assert.equal(destroyed, 1);
        assert.equal(cancelled, 1);
    });
});

// nora-tokenizer-initialization.test.mjs
await describe("tokenizer initialization", async () => {
    const { default: assert } = await import("node:assert/strict");
    const { readFileSync } = await import("node:fs");
    const { default: test } = await import("node:test");

    // Execute the shipped classes with only their filesystem/library dependencies
    // replaced. This catches concurrent callers and partially initialized instances.
    function classes({ resolveModel, web, sentence, exists = () => true }) {
        const source = readFileSync(new URL('../src/endpoints/tokenizers.js', import.meta.url), 'utf8');
        const start = source.indexOf('class SentencePieceTokenizer {');
        const implementation = source.slice(start, source.indexOf('const spp_llama', start));
        return new Function('getPathToTokenizer', 'fs', 'Tokenizer', 'SentencePieceProcessor', 'path', 'console',
            `${implementation};return { WebTokenizer, SentencePieceTokenizer, createOptionalWebTokenizer, createOptionalSentencePieceTokenizer };`)(resolveModel,
            { existsSync: exists, promises: { readFile: async () => Buffer.from('{}') } }, { fromJSON: web }, sentence,
            { parse: () => ({ name: 'fixture' }) }, { info() {}, error() {} });
    }

    test('missing packaged tokenizer resources select the approximate-counting adapter', () => {
        const implementations = classes({ exists: () => false });
        assert.equal(implementations.createOptionalWebTokenizer('missing.json'), null);
        assert.equal(implementations.createOptionalSentencePieceTokenizer('missing.model'), null);
    });

    test('concurrent cold WebTokenizer callers initialize once, warm callers reuse it', async () => {
        let paths = 0;
        let created = 0;
        const instance = {};
        const { WebTokenizer } = classes({ resolveModel: async () => { paths++; return 'fixture'; }, web: async () => { created++; return instance; } });
        const tokenizer = new WebTokenizer('fixture');
        const values = await Promise.all(Array.from({ length: 8 }, () => tokenizer.get()));
        assert.equal(paths, 1);
        assert.equal(created, 1);
        assert.ok(values.every(value => value === instance));
        assert.equal(await tokenizer.get(), instance);
        assert.equal(created, 1);
    });

    test('SentencePiece failure never publishes a partial instance and can retry', async () => {
        let fail = true;
        let created = 0;
        class Processor {
            constructor() { created++; }
            async load() { if (fail) throw new Error('invalid model'); this.ready = true; }
        }
        const { SentencePieceTokenizer } = classes({ resolveModel: async () => 'fixture', sentence: Processor });
        const tokenizer = new SentencePieceTokenizer('fixture');
        assert.deepEqual(await Promise.all([tokenizer.get(), tokenizer.get()]), [null, null]);
        assert.equal(created, 1);
        fail = false;
        assert.equal((await tokenizer.get()).ready, true);
        assert.equal(created, 2);
    });
});

// nora-webpack-serve.test.mjs
await describe("webpack serve", async () => {
    const { default: assert } = await import("node:assert/strict");
    const { default: test } = await import("node:test");
    const { default: path } = await import("node:path");

    const { default: getWebpackServeMiddleware } = await import("../src/middleware/webpack-serve.js");

    function makeConfig(root) {
        return { output: { path: root, filename: 'lib.js' } };
    }

    test('bundled public libraries are served without invoking the runtime compiler', async () => {
        const calls = [];
        const middleware = getWebpackServeMiddleware('/assets/release', {
            getPublicLibConfig: options => {
                calls.push(options);
                return options.bundled ? makeConfig('/release') : makeConfig('/runtime');
            },
            fileExists: file => file === path.join('/release', 'lib.js'),
            webpack: () => assert.fail('runtime compiler must not run for a bundled release'),
        });
        let sent;

        middleware({ method: 'GET', path: '/assets/release/lib.js' }, {
            sendFile: (file, options) => {
                sent = { file, options };
            },
        }, () => assert.fail('bundled library request should be handled'));
        await middleware.runWebpackCompiler({ pruneCache: true });

        assert.deepEqual(sent, {
            file: 'lib.js',
            options: {
                root: '/release',
                etag: true,
                lastModified: true,
                headers: { 'Cache-Control': 'public, max-age=31536000, immutable' },
            },
        });
        assert.deepEqual(calls, [{ bundled: true }]);
    });

    test('missing bundled libraries fall back to the data-root cache', async () => {
        const calls = [];
        const middleware = getWebpackServeMiddleware('', {
            getPublicLibConfig: options => {
                calls.push(options);
                return options.bundled ? makeConfig('/release') : makeConfig('/runtime');
            },
            fileExists: file => file === path.join('/runtime', 'lib.js'),
            webpack: () => assert.fail('existing runtime cache must not be recompiled'),
        });

        await middleware.runWebpackCompiler({ pruneCache: true });

        assert.deepEqual(calls, [
            { bundled: true },
            { forceDist: false, pruneCache: true },
        ]);
    });
});
