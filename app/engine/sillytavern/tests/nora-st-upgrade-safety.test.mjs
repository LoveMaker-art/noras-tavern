import { describe } from 'node:test';

// Await each domain block so its hooks and global fixtures finish before the next.

// nora-st-upgrade-formatter.test.mjs
await describe("st upgrade formatter", async () => {
    const { default: test } = await import("node:test");
    const { default: assert } = await import("node:assert/strict");
    const { registerHooks } = await import("node:module");
    const { default: fs } = await import("node:fs/promises");
    const { parse } = await import("acorn");
    const { buildInlineModuleManifest } = await import("../build/generate-nora-runtime-assets.mjs");

    // The public formatter delegates its final rendering to the host. Exercise hooks
    // without mounting Nora's UI or running scripts from a real character card.
    const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
        if (specifier === '../script.js' && context.parentURL?.endsWith('/message-formatter.js')) {
            return { url: 'data:text/javascript,export function messageFormatting(...args){return args}', shortCircuit: true };
        }
        return nextResolve(specifier, context);
    } });
    const { MessageFormatter: formatter } = await import('../public/scripts/message-formatter.js');
    hooks.deregister();

    test('public formatter orders synchronous hooks, isolates failures and preserves context', t => {
        const contexts = [];
        formatter.addHook((text, context) => { contexts.push(context); return text + 'late'; }, { order: formatter.order.LATE });
        formatter.addHook(text => text + 'early:', { order: formatter.order.EARLY });
        formatter.addHook(() => { throw new Error('fixture hook'); });
        formatter.addHook(() => Promise.resolve('invalid asynchronous result'));
        t.mock.method(console, 'warn', () => {}); t.mock.method(console, 'error', () => {});
        const metadata = { characterName: 'Example', messageId: 3, isReasoning: false };
        assert.equal(formatter.runStage(formatter.stage.AFTER_MARKDOWN, 'text:', metadata), 'text:early:late');
        assert.equal(contexts[0].characterName, 'Example');
        assert.ok(Object.isFrozen(contexts[0]));
        assert.equal(contexts[0].stage, formatter.stage.AFTER_MARKDOWN);
        assert.equal(formatter.runStage(formatter.stage.BEFORE_REGEX, 'unchanged', metadata), 'unchanged');
        assert.throws(() => formatter.addHook(async text => text), /synchronous/);
        assert.throws(() => formatter.addHook(text => text, { stage: 'postSanitize' }), /unknown stage/);
        assert.deepEqual(formatter.format('text', 'Example', false, true, 3), ['text', 'Example', false, true, 3, {}, false]);
    });

    test('shipped rendering supplies documented metadata and runs every hook before sanitization', async () => {
        const source = await fs.readFile(new URL('../public/script.js', import.meta.url), 'utf8');
        const ast = parse(source, { ecmaVersion: 'latest', sourceType: 'module' });
        const fn = ast.body.find(node => node.declaration?.id?.name === 'messageFormatting').declaration;
        const body = source.slice(fn.start, fn.end);
        const calls = [...body.matchAll(/MessageFormatter\.runStage\([\s\S]*?\);/g)];
        assert.equal(calls.length, 3);
        for (const call of calls) {
            assert.match(call[0], /characterName:\s*ch_name/);
            assert.ok(call.index < body.indexOf('DOMPurify.sanitize'), 'hooks must not bypass sanitization');
        }
        const manifest = await buildInlineModuleManifest(['/script.js']);
        assert.ok(manifest.modules['scripts/message-formatter.js']);
        assert.ok(manifest.aliases['scripts/message-formatter.js']);
    });
});

// nora-st-upgrade-security.test.mjs
await describe("st upgrade security", async () => {
    const { default: test } = await import("node:test");
    const { registerHooks } = await import("node:module");
    const { default: assert } = await import("node:assert/strict");
    const { default: express } = await import("express");
    const { default: dns } = await import("node:dns");
    const { default: net } = await import("node:net");
    const { default: tls } = await import("node:tls");
    const { default: http } = await import("node:http");
    const { default: https } = await import("node:https");
    const { fileURLToPath } = await import("node:url");
    const { default: initPrivateRequestFilter, getUntrustedRequestAgent } = await import("../src/private-request-filter.js");
    const { setConfigFilePath } = await import("../src/util.js");
    setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));
    const requests = [];
    globalThis[Symbol.for('nora.test.search.fetch')] = async (url, options) => {
        requests.push({ url, options });
        return { ok: true, headers: { get: () => 'text/html' }, text: async () => '<p>fixture</p>' };
    };
    const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
        if (specifier === 'node-fetch') return { url: 'data:text/javascript,export default globalThis[Symbol.for("nora.test.search.fetch")]', shortCircuit: true };
        return nextResolve(specifier, context);
    } });
    const { router } = await import('../src/endpoints/search.js');
    hooks.deregister();

    test('web visits reject private literal and localhost targets before making an outbound request', async t => {
        const app = express(); app.use(express.json()); app.use('/search', router);
        const server = app.listen(0, '127.0.0.1');
        await new Promise(resolve => server.once('listening', resolve));
        t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
        for (const url of ['http://localhost/', 'https://sub.localhost/', 'http://[::1]/', 'http://127.0.0.1/', 'file:///etc/passwd']) {
            const result = await fetch(`http://127.0.0.1:${server.address().port}/search/visit`, {
                method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url }),
            });
            assert.equal(result.status, 400, url);
        }
        assert.equal(requests.length, 0);
        const result = await fetch(`http://127.0.0.1:${server.address().port}/search/visit`, {
            method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url: 'https://example.com/', html: true }),
        });
        assert.equal(await result.text(), '<p>fixture</p>');
        assert.ok(requests[0].options.agent, 'public URLs must still guard DNS resolution and redirects');
    });

    test('untrusted requests check every connection target and preserve explicitly configured proxy routing', async t => {
        const originalHttp = http.globalAgent, originalHttps = https.globalAgent;
        t.after(() => {
            http.globalAgent = originalHttp; https.globalAgent = originalHttps;
            initPrivateRequestFilter({ enabled: false, requestProxyEnabled: false });
        });
        let address = '93.184.216.34';
        t.mock.method(dns.promises, 'lookup', async () => ({ address }));
        const sockets = [];
        t.mock.method(net, 'connect', options => { sockets.push(options); return {}; });
        t.mock.method(tls, 'connect', options => { sockets.push(options); return {}; });
        initPrivateRequestFilter({ enabled: false, requestProxyEnabled: false });
        const agent = getUntrustedRequestAgent();
        await agent.connect({}, { host: 'public.example', secureEndpoint: false });
        assert.equal(sockets[0].host, '93.184.216.34', 'connect to the checked address, do not resolve it again');
        for (address of ['127.0.0.1', '192.168.1.2', '169.254.169.254', '::1', 'fd00::1']) {
            await assert.rejects(agent.connect({}, { host: 'redirect.example', secureEndpoint: true }), /Blocked request/);
        }
        assert.equal(sockets.length, 1, 'private redirect targets never open a socket');
        initPrivateRequestFilter({ enabled: false, requestProxyEnabled: true });
        assert.equal(getUntrustedRequestAgent(), undefined, 'do not silently bypass the configured global proxy');
        assert.equal(http.globalAgent, originalHttp);
        initPrivateRequestFilter({ enabled: true, privateAddressWhitelist: ['127.0.0.0/8'], logBlocked: false, logAllowed: false });
        assert.equal(getUntrustedRequestAgent(), undefined);
        await http.globalAgent.connect({}, { host: '127.0.0.1', secureEndpoint: false });
        assert.equal(sockets.at(-1).host, '127.0.0.1', 'explicit trusted model endpoints remain usable');
        await assert.rejects(http.globalAgent.connect({}, { host: '192.168.1.2', secureEndpoint: false }), /Blocked request/);
    });
});

// nora-st-upgrade-storage.test.mjs
await describe("st upgrade storage", async () => {
    const { default: test } = await import("node:test");
    const { default: assert } = await import("node:assert/strict");
    const { default: fs } = await import("node:fs/promises");
    const { default: os } = await import("node:os");
    const { default: path } = await import("node:path");
    const { setConfigFilePath } = await import("../src/util.js");
    setConfigFilePath(path.resolve('default/config.yaml'));
    const { trySaveChat, getChatInfo } = await import('../src/endpoints/chats.js');

    test('normal saves refuse damaged nonempty headers and preserve their bytes', async t => {
        const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'nora-st-integrity-'));
        t.after(() => fs.rm(directory, { recursive: true, force: true }));
        const file = path.join(directory, 'chat.jsonl');
        for (const damaged of ['not json{', 'null', '[]', '"text"']) {
            await fs.writeFile(file, damaged);
            await assert.rejects(trySaveChat([{ chat_metadata: { integrity: 'expected' } }, { name: 'User', mes: 'new' }], file), /integrity check failed/i);
            assert.equal(await fs.readFile(file, 'utf8'), damaged);
        }
    });

    test('chat list preserves a degraded preview for a damaged final line and ignores a vanished file', async t => {
        const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'nora-st-preview-'));
        t.after(() => fs.rm(directory, { recursive: true, force: true }));
        const file = path.join(directory, 'chat.jsonl');
        await fs.writeFile(file, '{"chat_metadata":{}}\n{"name":"User","mes":"kept"}\n{"name":');
        const preview = await getChatInfo(file);
        assert.equal(preview.file_name, 'chat.jsonl');
        assert.equal(preview.chat_items, 1);
        await fs.unlink(file);
        assert.deepEqual(await getChatInfo(file), { match: false });
    });
});

// nora-st-compatibility-interface-manifest.test.mjs
await describe("st compatibility interface manifest", async () => {
    const { default: assert } = await import("node:assert/strict");
    const { default: fs } = await import("node:fs");
    const { default: path } = await import("node:path");
    const { default: test } = await import("node:test");

    const root = path.resolve(import.meta.dirname, '../../..');
    const manifestPath = path.join(root, '../docs/architecture/ST-COMPATIBILITY-INTERFACE-MANIFEST.json');

    test('ST compatibility has an explicit capability owner and support boundary', () => {
        const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
        assert.equal(manifest.schema_version, 1);

        const capabilities = new Map(manifest.capabilities.map(item => [item.id, item]));
        const expected = new Map([
            ['story.send', ['story-action-dispatcher', 'adapter']],
            ['story.stop', ['story-action-dispatcher', 'adapter']],
            ['story.regenerate', ['story-action-dispatcher', 'adapter']],
            ['story.edit', ['story-action-dispatcher', 'adapter']],
            ['story.swipe', ['story-action-dispatcher', 'adapter']],
            ['helper.generate', ['tavern-helper-action-adapter', 'adapter']],
            ['helper.generateRaw', ['tavern-helper-action-adapter', 'adapter']],
            ['helper.stop', ['tavern-helper-action-adapter', 'adapter']],
            ['helper.slash', ['tavern-helper-native', 'matrix']],
            ['helper.variables', ['tavern-helper-native', 'adapter']],
            ['helper.worldbook', ['tavern-helper-native', 'adapter']],
            ['legacy.dom-controls', ['per-extension-adapter', 'matrix']],
            ['remote.arbitrary-script', ['security-policy', 'unsupported']],
        ]);

        for (const [id, [owner, support]] of expected) {
            const capability = capabilities.get(id);
            assert.ok(capability, `missing capability: ${id}`);
            assert.equal(capability.owner, owner, `${id} owner`);
            assert.equal(capability.support, support, `${id} support`);
            assert.ok(capability.entrypoint, `${id} must name its entrypoint`);
        }

        const messageActions = new Map(manifest.post_message_actions.map(item => [item.type, item]));
        assert.equal(messageActions.get('request_chat_completion')?.command, 'story.send');
        assert.equal(messageActions.get('request_chat_stop')?.command, 'story.stop');
        assert.equal(manifest.unknown_card_action_policy, 'explicit-error');
        assert.deepEqual(manifest.removed_st_dom_controls.sort(), ['#mes_stop', '#options_button', '#send_but']);
    });

    test('all direct model APIs in the supported compatibility surface converge on StoryActionDispatcher', () => {
        const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
        for (const capability of manifest.capabilities.filter(item => item.model_output === 'direct' && item.support === 'adapter')) {
            assert.equal(capability.dispatcher, 'StoryActionDispatcher', capability.id);
        }
    });
});
