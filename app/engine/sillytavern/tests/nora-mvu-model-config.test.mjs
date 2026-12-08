import { describe } from 'node:test';

// Await each domain block so its hooks and global fixtures finish before the next.

// nora-mvu-model-config.test.mjs
await describe("mvu model config", async () => {
    const { default: assert } = await import("node:assert/strict");
    const { default: fs } = await import("node:fs");
    const { default: os } = await import("node:os");
    const { default: path } = await import("node:path");
    const { default: test } = await import("node:test");

    const { isNoraMvuModelProxyUrl, NoraMvuModelConfig, NoraMvuModelConfigError, NORA_MVU_MODEL_FILE, NORA_MVU_MODEL_PROXY_URL, normalizeMvuModelBaseUrl, resolveNoraMvuModelRequest } = await import("../src/nora-mvu-model-config.js");

    function createStore(t) {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nora-mvu-model-'));
        t.after(() => fs.rmSync(root, { recursive: true, force: true }));
        return { root, store: new NoraMvuModelConfig(root) };
    }

    test('partial configuration retains limits and endpoint, invalid patches never overwrite', t => {
        const { store } = createStore(t);
        assert.throws(() => store.patch({ model: 'missing-endpoint' }));
        store.patch({ base_url: 'https://example.com/v1', model: 'old', context: 90000, max_tokens: 9000 });
        store.patch({ model: 'new' });
        assert.equal(store.read().context, 90000);
        assert.equal(store.read().max_tokens, 9000);
        assert.equal(store.read().base_url, 'https://example.com/v1');
        const before = store.read();
        for (const value of [null, 0, -1, 1.5, '90000', NaN, 1000001]) assert.throws(() => store.patch({ context: value }));
        assert.deepEqual(store.read(), before);
        store.patch({ api_key: 'never-written' });
        assert.deepEqual(store.read(), before);
    });

    test('MVU model config persists only non-secret endpoint, model and generation limits', (t) => {
        const { root, store } = createStore(t);
        const saved = store.save({
            base_url: 'https://api.example.com/v1/chat/completions?ignored=true',
            model: 'mvu-fast',
            api_key: 'must-not-be-written',
        });

        assert.deepEqual(saved, {
            schema: 'nora-mvu-model/v3',
            base_url: 'https://api.example.com/v1',
            model: 'mvu-fast',
            context: 30000,
            max_tokens: 4000,
        });
        assert.doesNotMatch(fs.readFileSync(path.join(root, NORA_MVU_MODEL_FILE), 'utf8'), /must-not-be-written|api_key/);
        assert.deepEqual(store.read(), saved);
    });

    test('MVU model config normalizes explicit context and output limits', (t) => {
        const { store } = createStore(t);
        const saved = store.save({
            base_url: 'https://api.example.com/v1',
            model: 'mvu-fast',
            context: 64000,
            max_tokens: 12000,
        });

        assert.equal(saved.context, 64000);
        assert.equal(saved.max_tokens, 12000);
    });

    test('MVU model config migrates only the old 128k default and preserves an explicit v3 choice', (t) => {
        const { root, store } = createStore(t);
        const file = path.join(root, NORA_MVU_MODEL_FILE);
        fs.writeFileSync(file, JSON.stringify({
            schema: 'nora-mvu-model/v2',
            base_url: 'https://api.example.com/v1',
            model: 'mvu-fast',
            context: 128000,
            max_tokens: 20000,
        }));
        assert.equal(store.read().context, 64000);

        fs.writeFileSync(file, JSON.stringify({
            schema: 'nora-mvu-model/v3',
            base_url: 'https://api.example.com/v1',
            model: 'mvu-fast',
            context: 128000,
            max_tokens: 20000,
        }));
        assert.equal(store.read().context, 128000);
    });

    test('MVU model config rejects unsupported URL schemes', () => {
        assert.throws(() => normalizeMvuModelBaseUrl('file:///tmp/model'), NoraMvuModelConfigError);
    });

    test('the internal routing marker cannot be saved as a real model endpoint', (t) => {
        const { root, store } = createStore(t);
        assert.throws(() => store.save({ base_url: NORA_MVU_MODEL_PROXY_URL, model: 'fixture' }), NoraMvuModelConfigError);
        assert.equal(fs.existsSync(path.join(root, NORA_MVU_MODEL_FILE)), false);
    });

    test('reserved MVU model address resolves the independent backend configuration only', (t) => {
        const { root, store } = createStore(t);
        store.save({ base_url: 'https://api.example.com/v1', model: 'mvu-fast' });

        assert.equal(isNoraMvuModelProxyUrl(NORA_MVU_MODEL_PROXY_URL), true);
        assert.deepEqual(resolveNoraMvuModelRequest({ root }, NORA_MVU_MODEL_PROXY_URL), store.read());
        assert.equal(resolveNoraMvuModelRequest({ root }, 'https://api.example.com/v1'), null);
    });
});

// nora-mvu-model-routing.test.mjs
await describe("mvu model routing", async () => {
    const { default: assert } = await import("node:assert/strict");
    const { default: dns } = await import("node:dns");
    const { default: fs } = await import("node:fs");
    const { default: http } = await import("node:http");
    const { default: os } = await import("node:os");
    const { default: path } = await import("node:path");
    const { fileURLToPath } = await import("node:url");
    const { default: test } = await import("node:test");
    const { default: vm } = await import("node:vm");
    const { default: express } = await import("express");
    const { default: ts } = await import("typescript");
    const { setConfigFilePath } = await import("../src/util.js");
    const { NoraMvuModelConfig, NORA_MVU_MODEL_PROXY_URL } = await import("../src/nora-mvu-model-config.js");
    const { createMvuSettingsControls } = await import("../public/scripts/nora-compat/mvu-settings.js");

    setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));
    const { SECRET_KEYS, writeSecret } = await import('../src/endpoints/secrets.js');
    const { router } = await import('../src/endpoints/backends/chat-completions.js');

    // Use the shipped Helper's actual source selection and request overrides, not
    // an assumed `custom` request. Recheck these bindings on a Helper upgrade.
    const helper = fs.readFileSync(new URL('../../../native-extensions/JS-Slash-Runner/dist/index.js', import.meta.url), 'utf8');
    const ast = ts.createSourceFile('helper.js', helper, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    const names = ['qW', 'uG', 'dW'];
    const declarations = ast.statements.filter(ts.isFunctionDeclaration).filter(node => names.includes(node.name?.text));
    assert.equal(declarations.length, names.length);
    const bridge = vm.createContext({});
    vm.runInContext(declarations.map(node => node.getText(ast)).join('\n'), bridge);

    function helperRequest({ source, apiurl, key = '', model = 'stale-browser-model', ...options }) {
        const body = {
            chat_completion_source: bridge.qW({ customSource: source, hasCustomApiUrl: Boolean(apiurl), defaultSource: 'openai' }),
            messages: [{ role: 'system', content: 'Update variables only.' }, { role: 'user', content: 'The lamp was switched on.' }],
            stream: false, max_tokens: 1000, ...options,
        };
        bridge.uG(body, { source, apiurl, key, model });
        return body;
    }

    async function listen(t, server) {
        await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
        t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
        return `http://127.0.0.1:${server.address().port}`;
    }

    test('independent MVU settings → shipped Helper → real backend routing', async t => {
        // No real provider can be reached, including on the failing baseline.
        const lookups = [];
        const lookup = dns.lookup;
        t.mock.method(dns, 'lookup', (hostname, options, callback) => {
            if (hostname === '127.0.0.1') return lookup(hostname, options, callback);
            lookups.push(hostname);
            const done = typeof options === 'function' ? options : callback;
            queueMicrotask(() => done(Object.assign(new Error(`Blocked test DNS: ${hostname}`), { code: 'ENOTFOUND' })));
        });
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nora-mvu-routing-'));
        t.after(() => fs.rmSync(root, { recursive: true, force: true }));
        let directories;
        const received = [];
        const provider = await listen(t, http.createServer(async (req, res) => {
            let raw = '';
            for await (const chunk of req) raw += chunk;
            const body = raw ? JSON.parse(raw) : null;
            received.push({ url: req.url, authorization: req.headers.authorization, body });
            if (body?.stream) {
                res.setHeader('Content-Type', 'text/event-stream');
                return res.end('data: {"choices":[{"delta":{"content":"fixture reply"}}]}\n\ndata: [DONE]\n\n');
            }
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify(req.method === 'GET' ? { data: [{ id: 'fixture-mvu' }] } : {
                choices: [{ message: { role: 'assistant', content: 'fixture reply' } }],
            }));
        }));
        const app = express();
        app.use(express.json());
        app.use((req, _res, next) => { req.user = { directories, profile: { handle: 'routing-fixture' } }; next(); });
        app.use(router);
        const base = await listen(t, http.createServer(app));
        const post = (route, body) => fetch(base + route, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
        });
        function configure(name, { config = true, key = true } = {}) {
            directories = { root: path.join(root, name) };
            fs.mkdirSync(directories.root);
            if (config) new NoraMvuModelConfig(directories.root).save({ base_url: `${provider}/v1`, model: 'fixture-mvu' });
            if (key) writeSecret(directories, SECRET_KEYS.NORA_MVU, 'fixture-mvu-key');
            writeSecret(directories, SECRET_KEYS.CUSTOM, 'fixture-story-key');
        }
        let settings;
        createMvuSettingsControls(value => { settings = value; }).useIndependentModel({ model: 'browser-model' });
        const apiurl = settings.额外模型解析配置.api地址;
        assert.equal(apiurl, NORA_MVU_MODEL_PROXY_URL);
        assert.equal(settings.额外模型解析配置.密钥, '');

        const formats = [
            { name: 'chat message' },
            { name: 'tool call', tools: [{ type: 'function', function: { name: 'UpdateVariable', parameters: { type: 'object' } } }], tool_choice: 'required' },
            { name: 'structured output', json_schema: { name: 'update', value: { type: 'object', properties: {} } } },
            { name: 'v4 compatible', source: 'custom', json_schema: { name: 'update', value: { type: 'object', properties: {} } } },
        ];
        for (const [index, { name, source, ...options }] of formats.entries()) {
            for (const stream of [false, true]) {
                await t.test(`${name}, stream=${stream}: use saved endpoint, model and independent key`, async () => {
                    configure(`format-${index}-${stream}`);
                    const body = helperRequest({ apiurl, source, stream, ...options });
                    const before = received.length;
                    const res = await post('/generate', body);
                    const text = await res.text();
                    assert.equal(res.status, 200, text);
                    assert.match(text, /fixture reply/);
                    assert.equal(received.length, before + 1);
                    const request = received.at(-1);
                    assert.equal(request.url, '/v1/chat/completions');
                    assert.equal(request.authorization, 'Bearer fixture-mvu-key');
                    assert.equal(request.body.model, 'fixture-mvu');
                    assert.deepEqual(request.body.messages, body.messages);
                    assert.equal(request.body.max_tokens, body.max_tokens);
                    if (options.tools) assert.deepEqual(request.body.tools, options.tools);
                    if (options.json_schema) assert.equal(request.body.response_format.type, 'json_schema');
                });
            }
        }
        for (const source of ['openai', 'custom']) {
            await t.test(`${source}: model listing resolves the same configuration as generation`, async () => {
                configure(`status-${source}`);
                const res = await post('/status', helperRequest({ source, apiurl }));
                assert.deepEqual((await res.json()).data, [{ id: 'fixture-mvu' }]);
                assert.equal(received.at(-1).url, '/v1/models');
                assert.equal(received.at(-1).authorization, 'Bearer fixture-mvu-key');
            });
            for (const missing of ['config', 'key']) {
                await t.test(`${source}: missing ${missing} fails before contacting any provider`, async () => {
                    configure(`missing-${source}-${missing}`, { [missing]: false });
                    for (const route of ['/generate', '/status']) {
                        const before = received.length;
                        const res = await post(route, helperRequest({ source, apiurl }));
                        assert.equal(res.status, 400);
                        const reply = await res.json();
                        assert.equal(reply.error.code, missing === 'config' ? 'mvu_model_not_configured' : 'mvu_model_key_required');
                        assert.doesNotMatch(JSON.stringify(reply), /fixture-story-key|fixture-mvu-key/);
                        assert.equal(received.length, before);
                    }
                });
            }
            await t.test(`${source}: ordinary real-URL requests do not use independent credentials`, async () => {
                configure(`ordinary-${source}`);
                const body = helperRequest({ source, apiurl: `${provider}/ordinary`, model: 'ordinary-model' });
                body.proxy_password = 'fixture-proxy-key';
                const res = await post('/generate', body);
                assert.equal(res.status, 200, await res.text());
                assert.equal(received.at(-1).url, '/ordinary/chat/completions');
                assert.equal(received.at(-1).body.model, 'ordinary-model');
                assert.equal(received.at(-1).authorization, source === 'custom' ? 'Bearer fixture-story-key' : 'Bearer fixture-proxy-key');
            });
        }
        await t.test('a protocol mismatch cannot send the reserved marker to a native provider', async () => {
            configure('wrong-protocol');
            const before = received.length;
            for (const source of ['claude', 'makersuite', 'deepseek', 'openrouter']) {
                for (const route of ['/generate', '/status']) {
                    const res = await post(route, helperRequest({ source, apiurl }));
                    assert.equal(res.status, 400);
                    assert.equal((await res.json()).error.code, 'mvu_model_route_invalid');
                }
            }
            assert.equal(received.length, before);
        });
        await t.test('changed and per-user configurations resolve afresh, without cross-user fallback', async () => {
            configure('user-a');
            const a = directories;
            const request = helperRequest({ apiurl });
            const first = await post('/generate', request);
            assert.equal(first.status, 200, await first.text());
            configure('user-b');
            new NoraMvuModelConfig(directories.root).save({ base_url: `${provider}/b`, model: 'model-b' });
            writeSecret(directories, SECRET_KEYS.NORA_MVU, 'fixture-key-b');
            const second = await post('/generate', request);
            assert.equal(second.status, 200, await second.text());
            assert.equal(received.at(-1).url, '/b/chat/completions');
            assert.equal(received.at(-1).body.model, 'model-b');
            assert.equal(received.at(-1).authorization, 'Bearer fixture-key-b');
            directories = a;
            new NoraMvuModelConfig(a.root).save({ base_url: `${provider}/a-new`, model: 'model-a-new' });
            const third = await post('/generate', request);
            assert.equal(third.status, 200, await third.text());
            assert.equal(received.at(-1).url, '/a-new/chat/completions');
            assert.equal(received.at(-1).body.model, 'model-a-new');
            assert.equal(received.at(-1).authorization, 'Bearer fixture-mvu-key');
        });
        await t.test('corrupt or self-referencing stored configuration fails before network access', async () => {
            configure('invalid-store');
            const file = new NoraMvuModelConfig(directories.root).filePath;
            for (const content of ['{broken', JSON.stringify({ base_url: apiurl, model: 'fixture' })]) {
                fs.writeFileSync(file, content);
                const before = received.length;
                const res = await post('/generate', helperRequest({ apiurl }));
                assert.equal(res.status, 400);
                assert.equal((await res.json()).error.code, 'invalid_mvu_model_config');
                assert.equal(received.length, before);
            }
        });
        assert.deepEqual(lookups, [], 'No unresolved marker or external host may reach DNS');
    });
});

// nora-mvu-shipped-budget.test.mjs
await describe("mvu shipped budget", async () => {
    const { default: test } = await import("node:test");
    const { default: assert } = await import("node:assert/strict");
    const { default: fs } = await import("node:fs/promises");
    const { default: vm } = await import("node:vm");
    const { default: ts } = await import("typescript");

    const source = await fs.readFile(new URL('../../../native-extensions/JS-Slash-Runner/dist/index.js', import.meta.url), 'utf8');
    const ast = ts.createSourceFile('runner.js', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    // Execute the shipped dispatcher, prompt collector and HTTP override function together.
    const names = ['ZG', 'PW', 'uG'];
    const declarations = ast.statements.filter(ts.isFunctionDeclaration).filter(node => names.includes(node.name?.text));
    assert.equal(declarations.length, names.length, 'Recheck the managed runner bindings on vendor upgrades');

    function runtime() {
        const budgets = [];
        const requests = [];
        const settings = { openai_max_context: 32768, openai_max_tokens: 2048, temp_openai: 0.4, top_p_openai: 0.8 };
        const context = vm.createContext({
            Ct: settings, RG: new Map(), zG: new Set(), AbortController,
            k: { emit: async () => {} }, A: {}, WG() {}, sW() {},
            IW: async input => ({ processedUserInput: input, processedImageArray: [] }),
            mW: async () => ({}),
            _t: class {
                setTokenBudget(context, output) { budgets.push({ context, output }); }
                reserveBudget() {} freeBudget() {} getChat() { return []; }
            },
            AW: async () => ({ systemPrompts: new Map(), dialogue_examples: [] }),
            vt: { createAsync: async () => ({}) }, jW: async () => {},
            gG: async (_prompt, _stream, _id, _image, _abort, custom) => {
                const request = { max_tokens: settings.openai_max_tokens, temperature: settings.temp_openai, top_p: settings.top_p_openai };
                if (custom) context.uG(request, custom);
                requests.push(request);
                return 'ok';
            },
        });
        vm.runInContext(declarations.map(node => node.getText(ast)).join('\n'), context);
        return { budgets, requests, settings, generate: custom => context.ZG({
            generation_id: 'budget-test', user_input: 'update variables', use_preset: false,
            bindToStopButton: false, order: [], custom_api: custom,
        }) };
    }

    test('independent MVU uses its own budgets in both prompt collection and outgoing overrides', async () => {
        const run = runtime();
        const before = structuredClone(run.settings);
        await run.generate({ max_context: 64000, max_tokens: 8000, temperature: 0.2, top_p: 0.6 });
        assert.deepEqual(run.budgets, [{ context: 64000, output: 8000 }]);
        assert.deepEqual(run.requests, [{ max_tokens: 8000, temperature: 0.2, top_p: 0.6 }]);
        assert.deepEqual(run.settings, before, 'Independent requests must not rewrite World settings');
    });

    test('following mode follows the current World; independent mode stays unchanged between Worlds', async () => {
        const run = runtime();
        const independent = { max_context: 16000, max_tokens: 1000 };
        await run.generate();
        await run.generate(independent);
        Object.assign(run.settings, { openai_max_context: 65536, openai_max_tokens: 4096 });
        await run.generate();
        await run.generate(independent);
        assert.deepEqual(run.budgets, [
            { context: 32768, output: 2048 }, { context: 16000, output: 1000 },
            { context: 65536, output: 4096 }, { context: 16000, output: 1000 },
        ]);
        assert.deepEqual(run.requests.map(request => request.max_tokens), [2048, 1000, 4096, 1000]);
    });

    test('legacy custom connections without budget overrides keep the preset fallback', async () => {
        const run = runtime();
        await run.generate({ model: 'independent', max_tokens: 'same_as_preset' });
        assert.deepEqual(run.budgets, [{ context: 32768, output: 2048 }]);
        assert.equal(run.requests[0].max_tokens, 2048);
    });
});
