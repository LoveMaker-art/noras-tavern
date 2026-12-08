import { describe } from 'node:test';

// Await each domain block so its hooks and global fixtures finish before the next.

// nora-builtin-welcome.test.mjs
await describe("builtin welcome", async () => {
    const { default: assert } = await import("node:assert/strict");
    const { default: fs } = await import("node:fs/promises");
    const { default: os } = await import("node:os");
    const { default: path } = await import("node:path");
    const { default: test } = await import("node:test");

    const { ensureBuiltinWelcome } = await import("../src/nora-world-core/builtin-welcome.js");
    const { clearNoraWorldCoreCache, resolveNoraWorldCore, worldCorePaths } = await import("../src/nora-world-core/runtime.js");
    const { stageWelcomeWorld } = await import("../src/nora-world-core/st-import-staging.js");
    const { selectBootstrapLastWorldId } = await import("../src/nora-bootstrap.js");
    const { resolveNoraLocale } = await import("../public/scripts/nora-i18n/locale.js");

    async function fixture(t) {
        const root = await fs.mkdtemp(path.join(os.tmpdir(), 'nora-builtin-welcome-'));
        const directories = { root, characters: path.join(root, 'characters'), chats: path.join(root, 'chats'), worlds: path.join(root, 'worlds') };
        for (const directory of Object.values(directories)) await fs.mkdir(directory, { recursive: true });
        const settingsPath = path.join(root, 'settings.json');
        await fs.writeFile(settingsPath, JSON.stringify({ extension_settings: { untouched: true }, main_api: 'openai' }));
        t.after(async () => { clearNoraWorldCoreCache(); await fs.rm(root, { recursive: true, force: true }); });
        return { directories, settingsPath, markerPath: path.join(worldCorePaths(directories).root, 'builtin-welcome.json') };
    }

    async function openingFile(directories, worldId) {
        const world = await resolveNoraWorldCore(directories).getWorld(worldId);
        const session = world.sessions.items.find(item => item.session_id === world.sessions.default_session_id);
        return path.join(directories.chats, path.parse(session.binding.avatar).name, `${session.binding.chat_id}.jsonl`);
    }

    test('clean Tavern creates a real Chinese opening and selects it through the existing bootstrap contract', async t => {
        const { directories, settingsPath } = await fixture(t);
        const result = await ensureBuiltinWelcome(directories, { locale: 'zh-cn' });
        assert.equal(result.status, 'complete');
        const core = resolveNoraWorldCore(directories);
        const worlds = await core.listWorlds();
        assert.equal(worlds.length, 1);
        assert.equal(worlds[0].name, '新手引导');
        assert.equal(worlds[0].lifecycle.status, 'READY');
        const lines = (await fs.readFile(await openingFile(directories, result.worldId), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
        const expected = (await fs.readFile(new URL('../src/nora-world-core/builtin/welcome-zh.md', import.meta.url), 'utf8')).trim();
        assert.equal(lines.length, 2);
        assert.equal(lines[1].mes, expected);
        assert.equal(lines[1].is_user, false);
        assert.equal(lines[1].is_system, false);
        assert.equal(lines[1].swipes, undefined, 'a single Chinese opening has no alternate swipe');
        const settings = await fs.readFile(settingsPath, 'utf8');
        assert.equal(selectBootstrapLastWorldId({ settings }), result.worldId);
        assert.equal(JSON.parse(settings).extension_settings.untouched, true);
        assert.equal((await core.prepareOpen(result.worldId)).world_id, result.worldId);
    });

    test('the first opening follows the same URL/browser language decision as the UI', async t => {
        for (const [search, browserLanguage, expectedLocale] of [
            ['?lang=en', 'zh-CN', 'en'],
            ['?lang=zh-TW', 'en-US', 'zh-cn'],
            ['', 'zh-CN', 'zh-cn'],
            ['', 'en-US', 'en'],
            ['', '', 'en'],
            ['?lang=fr', 'zh-CN', 'en'],
        ]) {
            const { directories } = await fixture(t);
            const locale = resolveNoraLocale(search, browserLanguage);
            assert.equal(locale, expectedLocale);
            const first = await ensureBuiltinWelcome(directories, { locale });
            const world = await resolveNoraWorldCore(directories).getWorld(first.worldId);
            assert.equal(world.name, locale === 'zh-cn' ? '新手引导' : 'Getting started');
            const chatPath = await openingFile(directories, first.worldId);
            const chat = await fs.readFile(chatPath, 'utf8');
            const message = JSON.parse(chat.trim().split('\n')[1]);
            assert.match(message.mes, locale === 'zh-cn' ? /欢迎来到酒馆/ : /Welcome to Tavern/);
            await ensureBuiltinWelcome(directories, { locale: locale === 'en' ? 'zh-cn' : 'en' });
            assert.equal(await fs.readFile(chatPath, 'utf8'), chat, 'a later language change must not rewrite saved chat');
        }
    });

    test('concurrent initialization and later restarts neither duplicate nor reset the story or selection', async t => {
        const { directories, settingsPath } = await fixture(t);
        const [first, second] = await Promise.all([ensureBuiltinWelcome(directories), ensureBuiltinWelcome(directories)]);
        assert.deepEqual(second, first);
        const chatPath = await openingFile(directories, first.worldId);
        await fs.appendFile(chatPath, JSON.stringify({ is_user: true, mes: '我的新故事' }) + '\n');
        const savedChat = await fs.readFile(chatPath, 'utf8');
        const changed = { extension_settings: { nora_ui: { lastWorldId: 'world:user-chosen' } } };
        await fs.writeFile(settingsPath, JSON.stringify(changed));
        clearNoraWorldCoreCache();
        await ensureBuiltinWelcome(directories);
        assert.equal((await resolveNoraWorldCore(directories).listWorlds()).length, 1);
        assert.equal(await fs.readFile(chatPath, 'utf8'), savedChat);
        assert.deepEqual(JSON.parse(await fs.readFile(settingsPath, 'utf8')), changed);
    });

    test('deleting the welcome World is respected after restart', async t => {
        const { directories } = await fixture(t);
        const first = await ensureBuiltinWelcome(directories);
        await resolveNoraWorldCore(directories).deleteWorld(first.worldId, { idempotencyKey: 'test:delete-welcome' });
        clearNoraWorldCoreCache();
        await ensureBuiltinWelcome(directories);
        assert.equal((await resolveNoraWorldCore(directories).listWorlds()).length, 0);
    });

    test('existing cards, chats, worldbooks or a saved selection are not replaced by onboarding', async t => {
        for (const kind of ['characters', 'chats', 'worlds', 'selection']) {
            const { directories, settingsPath } = await fixture(t);
            if (kind === 'selection') await fs.writeFile(settingsPath, '{"extension_settings":{"nora_ui":{"lastWorldId":"existing"}}}');
            else await fs.writeFile(path.join(directories[kind], 'existing.json'), '{}');
            const before = await fs.readFile(settingsPath, 'utf8');
            assert.equal((await ensureBuiltinWelcome(directories)).status, 'skipped');
            assert.equal((await resolveNoraWorldCore(directories).listWorlds()).length, 0);
            assert.equal(await fs.readFile(settingsPath, 'utf8'), before);
        }
    });

    test('interruption after committing the World resumes initialization without another message or World', async t => {
        const { directories, settingsPath, markerPath } = await fixture(t);
        const command = await stageWelcomeWorld({ idempotencyKey: 'nora:builtin-welcome:v1', stagingRoot: worldCorePaths(directories).stagingRoot });
        await fs.writeFile(markerPath, JSON.stringify({ status: 'pending', command }));
        const created = await resolveNoraWorldCore(directories).createWorld(command, { idempotencyKey: 'nora:builtin-welcome:v1' });
        clearNoraWorldCoreCache();
        const result = await ensureBuiltinWelcome(directories);
        assert.equal(result.worldId, created.world.world_id);
        assert.equal((await resolveNoraWorldCore(directories).listWorlds()).length, 1);
        assert.equal(selectBootstrapLastWorldId({ settings: await fs.readFile(settingsPath, 'utf8') }), result.worldId);
        assert.equal((await fs.readFile(await openingFile(directories, result.worldId), 'utf8')).trim().split('\n').length, 2);
    });

    test('invalid existing settings fail without overwriting user data or creating a World', async t => {
        const { directories, settingsPath } = await fixture(t);
        await fs.writeFile(settingsPath, '{broken');
        await assert.rejects(ensureBuiltinWelcome(directories), SyntaxError);
        assert.equal(await fs.readFile(settingsPath, 'utf8'), '{broken');
        assert.equal((await resolveNoraWorldCore(directories).listWorlds()).length, 0);
    });
});

// nora-welcome-boot.test.mjs
await describe("welcome boot", async () => {
    const { default: assert } = await import("node:assert/strict");
    const { once } = await import("node:events");
    const { default: fs } = await import("node:fs/promises");
    const { default: os } = await import("node:os");
    const { default: path } = await import("node:path");
    const { default: test } = await import("node:test");
    const { default: vm } = await import("node:vm");
    const { default: express } = await import("express");

    const { renderLocaleBootstrap } = await import("../src/nora-locale-bootstrap.js");
    const { clearNoraWorldCoreCache, resolveNoraWorldCore, worldCorePaths } = await import("../src/nora-world-core/runtime.js");
    const { setConfigFilePath } = await import("../src/util.js");

    setConfigFilePath(path.resolve('default/config.yaml'));
    const { router } = await import('../src/endpoints/nora-boot.js');
    const index = await fs.readFile(new URL('../public/index.html', import.meta.url), 'utf8');
    const bootRequests = index.slice(
        index.indexOf('const bootLocaleQuery ='),
        index.indexOf('globalThis.__NORA_RUNTIME_BOOTSTRAP_NETWORK_PROMISE__ ='),
    );

    async function fixture(t) {
        const root = await fs.mkdtemp(path.join(os.tmpdir(), 'nora-welcome-boot-'));
        const directories = { root };
        for (const name of ['characters', 'chats', 'worlds', 'openAI_Settings', 'instruct', 'context', 'sysprompt', 'reasoning']) {
            directories[name] = path.join(root, name);
            await fs.mkdir(directories[name]);
        }
        await fs.writeFile(path.join(root, 'settings.json'), JSON.stringify({ main_api: 'openai' }));
        const previousAgentId = process.env.TAVERN_AGENT_USER_ID;
        process.env.TAVERN_AGENT_USER_ID = 'usr_welcome_test';
        const app = express();
        app.set('noraAssetRelease', '123456abcdef');
        app.use((req, _res, next) => { req.user = { directories }; next(); });
        app.use('/api/nora-boot', router);
        const server = app.listen(0, '127.0.0.1');
        await once(server, 'listening');
        t.after(async () => {
            await new Promise(resolve => server.close(resolve));
            clearNoraWorldCoreCache();
            await fs.rm(root, { recursive: true, force: true });
            if (previousAgentId === undefined) delete process.env.TAVERN_AGENT_USER_ID;
            else process.env.TAVERN_AGENT_USER_ID = previousAgentId;
        });
        const base = `http://127.0.0.1:${server.address().port}`;
        return { directories, base };
    }

    async function openPage(base, search, browserLanguage) {
        const requested = [];
        const context = vm.createContext({
            URLSearchParams,
            location: { search },
            navigator: { language: browserLanguage },
            document: { documentElement: {} },
            recordAssetCacheMilestone() {},
            __NORA_BOOT_METRICS__: { sessionId: 'test-welcome' },
            __NORA_TRACK_BOOT_RESOURCE__: () => ({ complete() {}, fail() {} }),
            __NORA_REPORT_EARLY_BOOT_METRICS__() {},
            fetch(url, options) {
                requested.push(url);
                return fetch(base + url, options);
            },
        });
        vm.runInContext(renderLocaleBootstrap(index), context);
        const [shell, bootstrap] = await vm.runInContext(
            bootRequests + '\nPromise.all([shellNetworkPromise, runtimeBootstrapNetworkPromise]);', context,
        );
        return { shell, bootstrap, requested };
    }

    test('the actual page passes its locale to both boot reads before the first chat is created', async t => {
        for (const [search, browserLanguage, locale] of [
            ['?lang=en', 'zh-CN', 'en'],
            ['?lang=zh', 'en-US', 'zh-cn'],
            ['', 'zh-CN', 'zh-cn'],
            ['', 'en-US', 'en'],
            ['', undefined, 'en'],
        ]) {
            const { directories, base } = await fixture(t);
            const { shell, bootstrap, requested } = await openPage(base, search, browserLanguage);
            assert.deepEqual(requested, ['/api/nora-boot/shell', '/api/nora-boot/bootstrap'].map(url => `${url}?lang=${locale}`));
            assert.equal(shell.worlds.length, 1);
            assert.equal(shell.worlds[0].name, locale === 'zh-cn' ? '新手引导' : 'Getting started');
            assert.equal(bootstrap.lastWorldId, shell.worlds[0].id);
            const world = await resolveNoraWorldCore(directories).getWorld(bootstrap.lastWorldId);
            const binding = world.sessions.items[0].binding;
            const file = path.join(directories.chats, path.parse(binding.avatar).name, `${binding.chat_id}.jsonl`);
            const original = await fs.readFile(file, 'utf8');
            const messages = original.trim().split('\n').map(line => JSON.parse(line));
            const expected = await fs.readFile(new URL(`../src/nora-world-core/builtin/welcome-${locale === 'zh-cn' ? 'zh' : 'en'}.md`, import.meta.url), 'utf8');
            assert.equal(messages.length, 2);
            assert.equal(messages[1].mes, expected.trim());
            const reopened = await openPage(base, locale === 'en' ? '?lang=zh' : '?lang=en', browserLanguage);
            assert.equal(reopened.bootstrap.lastWorldId, bootstrap.lastWorldId);
            assert.equal(reopened.shell.worlds.length, 1);
            assert.equal(await fs.readFile(file, 'utf8'), original);
        }
    });

    test('language-free health probes leave initialization for the first browser', async t => {
        const { directories, base } = await fixture(t);
        for (const endpoint of ['shell', 'bootstrap']) {
            const response = await fetch(`${base}/api/nora-boot/${endpoint}`);
            assert.equal(response.status, 200);
            assert.equal(response.headers.get('cache-control'), 'no-store');
            await response.json();
        }
        assert.equal((await resolveNoraWorldCore(directories).listWorlds()).length, 0);
        await assert.rejects(fs.access(path.join(worldCorePaths(directories).root, 'builtin-welcome.json')), { code: 'ENOENT' });
        const { shell } = await openPage(base, '', 'zh-CN');
        assert.equal(shell.worlds[0].name, '新手引导');
    });

    test('server startup must not create a welcome before a browser supplies its locale', async () => {
        const server = await fs.readFile(new URL('../src/server-main.js', import.meta.url), 'utf8');
        assert.doesNotMatch(server, /ensureBuiltinWelcome/);
    });
});
