import './helpers/nora-locale-fixture.mjs';
import { describe } from 'node:test';

// Await each domain block so its hooks and global fixtures finish before the next.

// nora-model-use-consent.test.mjs
await describe("model use consent", async () => {
    const { default: assert } = await import("node:assert/strict");
    const { default: fs } = await import("node:fs");
    const { default: os } = await import("node:os");
    const { default: path } = await import("node:path");
    const { default: test } = await import("node:test");
    const { createStoryLedger } = await import("../src/nora-story-ledger/core.js");
    const mvu = await import("../public/scripts/nora-compat/mvu-settings.js");
    const { createPreferenceCheckpointCoordinator } = await import("../../../../story-profile/adapters/nora/preference-checkpoint.js");

    const choice = { noticeVersion: 1, enabled: true };
    const chat = () => Array.from({ length: 16 }, (_, i) => [
        { is_user: true, mes: `Action ${i}` }, { is_user: false, mes: `Reply ${i}` },
    ]).flat();
    const scope = { worldId: 'world', sessionId: 'session' };
    const reflected = context => ({ ok: true, status: 'completed', stage: 'complete', extraction_complete: true, summary_status: 'current',
        processed: { world_id: context.world_id, session_id: context.session_id, revision: context.revision,
            from_user_turn: 1, to_user_turn: context.story.filter(message => message.role === 'user').length } });

    test('legacy MVU configuration is preserved but extra requests need a disclosed choice', () => {
        const raw = { 更新方式: '额外模型解析', 额外模型解析配置: { 启用自动请求: true, 模型名称: 'saved-model' } };
        const before = structuredClone(raw);
        assert.equal(mvu.isMvuVariableModelEnabled(mvu.mvuSettingsForExecution(raw)), false);
        assert.deepEqual(raw, before);
        assert.equal(mvu.isMvuVariableModelEnabled(mvu.mvuSettingsForExecution(raw, choice)), true);
        assert.equal(mvu.isMvuVariableModelEnabled(mvu.mvuSettingsForExecution(raw, { ...choice, enabled: false })), false);
    });

    test('legacy ledger reads and scheduling do not start a model; explicit enable does', async () => {
        let state = { enabled: true, config: { outputTokenLimit: 2048 }, sentinel: 'keep' };
        let calls = 0;
        const messages = chat();
        const plugin = createStoryLedger({
            readChat: () => ({ messages, entities: ['__user__'] }),
            readState: () => structuredClone(state), writeState: (_, next) => { state = next; },
            merge: async () => { calls++; throw new Error('fixture provider unavailable'); },
        });
        const before = structuredClone(state);
        assert.equal((await plugin.inspect(scope)).enabled, false);
        await plugin.status(scope);
        await plugin.schedule(scope, { retry: true });
        assert.equal(calls, 0);
        assert.deepEqual(state, before);
        await plugin.configure(scope, { enabled: true });
        await plugin.waitForIdle(scope);
        assert.equal(calls, 1);
        assert.equal(state.sentinel, 'keep');
        await plugin.configure(scope, { enabled: false });
        await plugin.schedule(scope, { retry: true });
        assert.equal(calls, 1);
        assert.equal(messages.length, 32);
    });

    test('automatic preference reflection defaults on, preserves cursors and remembers an explicit off across restart', async t => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nora-consent-'));
        t.after(() => fs.rmSync(root, { recursive: true, force: true }));
        fs.writeFileSync(path.join(root, 'story_profile_preference_checkpoints.json'), JSON.stringify({
            schema: 'nora-story-profile-preference-checkpoints/v1', worlds: { world: { reflected_at_turns: 15 } },
        }));
        let calls = 0, reflectedContext;
        const options = { stateDirectory: root,
            loadProgress: async worldId => ({ world_id: worldId, session_id: 'session', revision: 'r30', user_turns: 30 }),
            loadContext: async worldId => ({ world_id: worldId, session_id: 'session', revision: 'r30', story: Array.from({ length: 30 }, () => ({ role: 'user', text: 'story' })) }),
            runReflection: async context => { calls++; reflectedContext = context; return reflected(context); },
        };
        const coordinator = createPreferenceCheckpointCoordinator(options);
        assert.deepEqual(coordinator.automaticSettings(), { enabled: true, consentRequired: false });
        assert.equal(fs.existsSync(path.join(root, 'story_profile_preferences.json')), false, 'reading a default must not write a user choice');
        assert.equal(coordinator.status('world').reflected_at_turns, 15);
        assert.equal((await coordinator.checkpoint('world')).scheduled, true);
        await coordinator.waitForIdle('world');
        assert.equal(calls, 1);
        assert.equal(reflectedContext.after_user_turns, 0, 'a legacy cursor without a Session cannot claim coverage for a newly identified Session');
        const restarted = createPreferenceCheckpointCoordinator(options);
        assert.equal(restarted.automaticSettings().enabled, true);
        assert.equal((await restarted.checkpoint('world')).scheduled, false);
        restarted.configureAutomatic(false);
        const disabledRestart = createPreferenceCheckpointCoordinator(options);
        assert.equal(disabledRestart.automaticSettings().enabled, false);
        assert.equal((await disabledRestart.checkpoint('another')).scheduled, false);
        assert.equal(calls, 1);
    });

    test('preference defaults preserve noticeVersion zero boolean choices byte for byte', t => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nora-preference-default-'));
        t.after(() => fs.rmSync(root, { recursive: true, force: true }));
        const preferenceFile = path.join(root, 'story_profile_preferences.json');
        const coordinator = createPreferenceCheckpointCoordinator({ stateDirectory: root,
            loadProgress: async () => { throw new Error('settings read must not schedule'); },
            loadContext: async () => { throw new Error('settings read must not load a story'); },
            runReflection: async () => { throw new Error('settings read must not call a model'); } });
        for (const [value, enabled] of [
            [{ automatic_reflection: { enabled: true, noticeVersion: 0 } }, true],
            [{ automatic_reflection: { enabled: false, noticeVersion: 0 } }, false],
        ]) {
            const raw = JSON.stringify(value); fs.writeFileSync(preferenceFile, raw);
            assert.equal(coordinator.automaticSettings().enabled, enabled);
            assert.equal(fs.readFileSync(preferenceFile, 'utf8'), raw);
        }

    });


    test('turning off while preference context is loading prevents dispatch and preserves the cursor', async t => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nora-consent-context-'));
        t.after(() => fs.rmSync(root, { recursive: true, force: true }));
        let entered, release, calls = 0;
        const reached = new Promise(resolve => { entered = resolve; });
        const hold = new Promise(resolve => { release = resolve; });
        const coordinator = createPreferenceCheckpointCoordinator({ stateDirectory: root,
            loadProgress: async worldId => ({ world_id: worldId, user_turns: 15 }),
            loadContext: async worldId => { entered(); await hold; return { world_id: worldId,
                story: Array.from({ length: 15 }, () => ({ role: 'user', text: 'synthetic' })) }; },
            runReflection: async () => { calls++; },
        });
        coordinator.configureAutomatic(true);
        const waiting = coordinator.checkpoint('world'); await reached;
        coordinator.configureAutomatic(false); release();
        // Admission may already have queued the local job; the execution guard
        // must stop the provider dispatch and leave its cursor unchanged.
        await waiting;
        await coordinator.waitForIdle('world');
        assert.equal(coordinator.status('world').status, 'disabled');
        assert.equal(calls, 0); assert.equal(coordinator.status('world').reflected_at_turns, 0);
    });
});

// nora-model-use-ui.test.mjs
await describe("model use ui", async () => {
    const { default: assert } = await import("node:assert/strict");
    const { default: fs } = await import("node:fs");
    const { default: vm } = await import("node:vm");
    const { default: test } = await import("node:test");
    const { load } = await import("cheerio");
    const { createStoryPreferenceSettings } = await import("../../../native-extensions/nora-ui/story-profile-controller.js");
    const { createModelController } = await import("../../../native-extensions/nora-ui/model-controller.js");
    const { createMvuModelAdapter } = await import("../../../native-extensions/nora-ui/mvu-model-adapter.js");
    const { createStMvuSettingsAdapter } = await import("../public/scripts/nora-adapters/st-mvu-settings-adapter.js");

    const tick = () => new Promise(resolve => setImmediate(resolve));
    function domFixture() {
        let dom, modal; const wrappers = new WeakMap();
        const wrap = raw => {
            if (!raw) return null;
            if (wrappers.has(raw)) return wrappers.get(raw);
            const node = { raw, listeners: {}, dataset: {},
                get isConnected() { return dom.root().find('*').toArray().includes(raw); },
                addEventListener(type, fn) { this.listeners[type] = fn; },
                fire(type) { return this.listeners[type]?.({ preventDefault() {} }); }, focus() {},
                insertAdjacentHTML(_position, html) { dom(raw).append(html); } };
            for (const attr of ['hidden', 'disabled', 'checked']) Object.defineProperty(node, attr, {
                get: () => dom(raw).attr(attr) !== undefined,
                set: value => { if (value) dom(raw).attr(attr, ''); else dom(raw).removeAttr(attr); },
            });
            Object.defineProperty(node, 'textContent', { get: () => dom(raw).text(), set: value => { dom(raw).text(value); } });
            Object.defineProperty(node, 'innerHTML', { get: () => dom(raw).html(), set: value => { dom(raw).html(value); } });
            wrappers.set(raw, node); return node;
        };
        return {
            open(_title, html) { dom = load(`<div id="modal">${html}</div>`); modal = wrap(dom('#modal').get(0)); return modal; },
            select: (selector, root = modal) => wrap(dom(root.raw).find(selector).get(0)),
            selectAll: (selector, root = modal) => dom(root.raw).find(selector).toArray().map(wrap),
            text: () => dom.text(),
        };
    }

    test('MVU model settings retain the original presentation and preserve saved configuration across off/on choices', async () => {
        const ui = domFixture(), confirmations = [], notices = [];
        let approved = false, saves = 0;
        const raw = { 更新方式: '额外模型解析', 额外模型解析配置: { 启用自动请求: true, 模型来源: '自定义', 模型名称: 'saved-variable-model', 请求次数: 5 }, sentinel: 'keep' };
        const context = { extensionSettings: { mvu_settings: structuredClone(raw) }, saveSettingsDebounced: () => saves++ };
        const live = { getMvuData: () => ({ stat_data: { coins: 8 } }), reloadSettings() {} };
        const embedded = createStMvuSettingsAdapter(() => context, { readMvuRuntime: () => live });
        const api = { ...embedded, status: () => ({ ...embedded.status(), supported: true }) };
        const mvu = createMvuModelAdapter({ readApi: () => api, fetcher: async () => new Response(JSON.stringify({ model: 'saved-variable-model', has_api_key: true, base_url: 'https://provider.invalid' }), { status: 200 }) });
        const dialogs = { open: ui.open, confirm: async value => { confirmations.push(value); return approved; },
            toast: value => notices.push(value), normalizeError: error => error.message, close() {} };
        const controller = createModelController({ model: {}, settingsDomain: {}, operations: { isBusy: () => false, run: async (_key, fn) => fn() },
            readState: () => ({ model: {} }), activeWorldModel: () => null, settings: () => ({ modelProfiles: [] }),
            dialogs, select: ui.select, selectAll: ui.selectAll, escapeHtml: String, icons: {}, mvu, onChanged() {} });
        controller.open(); await tick();
        assert.match(ui.text(), /额外模型更新变量/);
        assert.doesNotMatch(ui.text(), /必要正文、变量和世界书|可能多次调用并计费|额外模型尚未启用/);
        assert.equal(ui.select('[data-mvu-enabled]').checked, false);
        assert.deepEqual(context.extensionSettings.mvu_settings, raw);
        assert.equal(confirmations.length, 0);
        ui.select('[data-mvu-enabled]').checked = true;
        await ui.select('[data-mvu-enabled]').fire('change');
        assert.equal(mvu.status().enabled, true); assert.equal(saves, 1);
        controller.open(); await tick(); assert.equal(ui.select('[data-mvu-enabled]').checked, true);
        ui.select('[data-mvu-enabled]').checked = false;
        await ui.select('[data-mvu-enabled]').fire('change');
        assert.equal(mvu.status().enabled, false); assert.equal(mvu.status().consentRequired, false);
        assert.equal(context.extensionSettings.mvu_settings.额外模型解析配置.模型名称, 'saved-variable-model');
        assert.equal(context.extensionSettings.mvu_settings.额外模型解析配置.请求次数, 5);
        assert.deepEqual(live.getMvuData(), { stat_data: { coins: 8 } });
        assert.deepEqual(notices, []);
    });

    test('Story Profile reader stays read-only while the Tavern settings choice survives reopen and failed save', async () => {
        const nodes = new Map(), requests = [];
        const node = id => {
            if (nodes.has(id)) return nodes.get(id);
            const value = { id, innerHTML: '', textContent: '', value: '', listeners: {},
                classList: { add() {}, remove() {} }, setAttribute() {}, addEventListener(type, fn) { this.listeners[type] = fn; } };
            nodes.set(id, value); return value;
        };
        const readerFetch = async url => {
            requests.push({ url, method: 'GET' });
            if (url === '/api/identity') return new Response('{}');
            if (url.startsWith('/api/actor_card')) return new Response(JSON.stringify({ name: 'Keep profile', knows: ['Keep old preference'], career: {}, intimacy: {}, story_progress: [] }));
            assert.equal(url, '/api/personality');
            return new Response('{}', { status: 404 });
        };
        const context = vm.createContext({ URLSearchParams, URL, location: { search: '', href: 'https://isolated.test/actor' },
            I18N: { t: key => key, setIdentity() {}, applyStatic() {}, lang: 'zh', isChinese: true },
            TavernUI: { escapeHtml: String, safeSameOriginTarget: () => '' }, fetch: readerFetch,
            document: { getElementById: node } });
        vm.runInContext(fs.readFileSync(new URL('../../../../story-profile/public/actor.js', import.meta.url), 'utf8'), context);
        await tick(); await tick();
        assert.match(node('acRoot').innerHTML, /Keep old preference/);
        assert.doesNotMatch(node('acRoot').innerHTML, /automaticReflection|reflectionPanel/);
        assert.equal(requests.some(item => item.url.includes('nora-story-profile')), false);

        const ui = domFixture(); let enabled = true, failSave = false;
        const dialogs = { version: 0, open(title, html) { this.version++; return ui.open(title, html); }, setCloseGuard() {} };
        const settings = createStoryPreferenceSettings({ dialogs, select: ui.select, escapeHtml: String,
            requestHeaders: () => ({ 'Content-Type': 'application/json', 'X-CSRF-Token': 'test-csrf' }),
            fetchImpl: async (url, options) => {
                requests.push({ url, method: options.method });
                assert.equal(url, '/api/nora-story-profile/settings');
                if (options.method === 'POST') {
                    assert.equal(options.headers['X-CSRF-Token'], 'test-csrf');
                    if (failSave) return new Response('{}', { status: 503 });
                    enabled = JSON.parse(options.body).auto_enabled;
                }
                return new Response(JSON.stringify({ auto_enabled: enabled }));
            } });
        await settings.open();
        assert.equal(ui.select('[data-auto-preferences]').checked, true);
        assert.equal(requests.filter(item => item.method === 'POST').length, 0, 'reading the default does not fabricate a choice');
        ui.select('[data-auto-preferences]').checked = false;
        await ui.select('[data-auto-preferences]').fire('change');
        assert.equal(enabled, false);
        await settings.open(); assert.equal(ui.select('[data-auto-preferences]').checked, false);
        ui.select('[data-auto-preferences]').checked = true;
        await ui.select('[data-auto-preferences]').fire('change'); assert.equal(enabled, true);
        await settings.open(); assert.equal(ui.select('[data-auto-preferences]').checked, true);
        ui.select('[data-auto-preferences]').checked = false;
        await ui.select('[data-auto-preferences]').fire('change'); assert.equal(enabled, false);
        failSave = true; ui.select('[data-auto-preferences]').checked = true;
        await ui.select('[data-auto-preferences]').fire('change');
        assert.equal(enabled, false);
        assert.equal(ui.select('[data-auto-preferences]').disabled, true, 'unconfirmed writes require reread rather than a guessed result');
        assert.match(ui.select('[data-preference-result]').textContent, /unconfirmed|未能确认/);
        await settings.open(); assert.equal(ui.select('[data-auto-preferences]').checked, false);
        assert.match(node('acRoot').innerHTML, /Keep old preference/);
    });
});
