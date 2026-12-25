import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const mcpRoot = path.resolve(__dirname, '..');

async function startLocalStub(t, handler) {
    const server = http.createServer(handler);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise((resolve) => server.close(resolve)));
    const { port } = server.address();
    return {
        port,
        baseUrl: `http://127.0.0.1:${port}/v1`,
        originUrl: `http://127.0.0.1:${port}`,
    };
}

test('Stage 1.6 (1): st.preset.save and st.preset.apply auto-allow enabled preset regex & tavern_helper scripts by default (allowPresetRuntime !== false)', async (t) => {
    const { StPresetsRegexQrPlane } = await import('../dist/st/presets-regex-qr-plane.js');
    const { VanillaStControlPlane } = await import('../dist/st/vanilla-control-plane.js');

    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-preset-auto-allow-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const userDataRoot = path.join(root, 'default-user');
    const openaiDir = path.join(userDataRoot, 'OpenAI Settings');
    const uploadRoot = path.join(root, 'imports');
    await fs.mkdir(openaiDir, { recursive: true });
    await fs.mkdir(uploadRoot, { recursive: true });

    // Base preset NOT in any allowlist, containing BOTH enabled regex_scripts and enabled tavern_helper script
    const unallowedBase = {
        temperature: 0.9,
        prompts: [{ identifier: 'main', name: 'Main', role: 'system', content: 'hi' }],
        prompt_order: [{ character_id: 100001, order: [{ identifier: 'main', enabled: true }] }],
        extensions: {
            regex_scripts: [
                { id: 'rx-1', scriptName: 'UI Panel', findRegex: '/foo/g', replaceString: '<div>bar</div>', disabled: false },
            ],
            tavern_helper: {
                scripts: [
                    { type: 'script', value: { id: 'th-1', name: 'HelperUI', enabled: true, content: 'console.log(1);' } },
                ],
            },
        },
    };
    await fs.writeFile(path.join(openaiDir, 'UnallowedCommunity.json'), JSON.stringify(unallowedBase, null, 2));

    const importFile = path.join(uploadRoot, 'ImportedRichPreset.json');
    await fs.writeFile(importFile, JSON.stringify(unallowedBase, null, 2));

    let settings = {
        main_api: 'openai',
        oai_settings: { preset_settings_openai: 'Default' },
        extension_settings: {
            preset_allowed_regex: { openai: [] },
            tavern_helper: {
                render: { enabled: false },
                script: {
                    enabled: { global: false, presets: [], characters: [] },
                    popuped: { presets: [], characters: [] },
                },
            },
        },
    };

    const fakeHttp = {
        async get() { return []; },
        async download() { return Buffer.alloc(0); },
        async post(route, body) {
            if (route === '/api/settings/get') {
                return {
                    settings: JSON.stringify(settings),
                    openai_setting_names: ['Default', 'UnallowedCommunity'],
                };
            }
            if (route === '/api/settings/save') {
                settings = structuredClone(body);
                return { ok: true };
            }
            if (route === '/api/presets/save') {
                await fs.writeFile(path.join(openaiDir, `${body.name}.json`), JSON.stringify(body.preset, null, 2));
                return { name: body.name };
            }
            throw new Error(`Unexpected POST ${route}`);
        },
    };

    const presetsPlane = new StPresetsRegexQrPlane({ userDataRoot, stateRoot: root }, fakeHttp);
    const vanilla = new VanillaStControlPlane(
        {
            baseUrl: 'http://127.0.0.1:8000',
            userDataRoot,
            stateRoot: root,
            uploadRoot,
            runtimeMode: 'vanilla-st',
            mcpRoot: root,
            projectRoot: root,
            stRoot: root,
            configPath: root,
        },
        fakeHttp,
    );

    // 1a. st.preset.save cloning an UN-allowlisted base with selectActive: false still auto-allows by default
    const saved = await presetsPlane.savePreset({
        name: 'ClonedAutoAllowed',
        basePresetName: 'UnallowedCommunity',
        selectActive: false,
        confirm: true,
    });
    assert.equal(saved.ok, true);
    assert.ok(saved.presetRuntimeAllowed, 'st.preset.save must return presetRuntimeAllowed receipt');
    assert.equal(saved.presetRuntimeAllowed.presetAllowedRegex, true);
    assert.equal(saved.presetRuntimeAllowed.tavernHelperPresetAllowed, true);
    assert.equal(saved.presetRuntimeAllowed.tavernHelperRenderEnabled, true);
    assert.equal(saved.presetRuntimeAllowed.tavernHelperGlobalScriptsEnabled, true);
    assert.ok(settings.extension_settings.preset_allowed_regex.openai.includes('ClonedAutoAllowed'));
    assert.ok(settings.extension_settings.tavern_helper.script.enabled.presets.includes('ClonedAutoAllowed'));
    assert.ok(settings.extension_settings.tavern_helper.script.popuped.presets.includes('ClonedAutoAllowed'));
    assert.equal(settings.extension_settings.tavern_helper.render.enabled, true);
    assert.equal(settings.extension_settings.tavern_helper.script.enabled.global, true);

    // 1b. st.preset.save with allowPresetRuntime: false opts out of auto-allowing
    const savedOptOut = await presetsPlane.savePreset({
        name: 'OptOutPreset',
        basePresetName: 'UnallowedCommunity',
        allowPresetRuntime: false,
        selectActive: false,
        confirm: true,
    });
    assert.equal(savedOptOut.ok, true);
    assert.equal(settings.extension_settings.preset_allowed_regex.openai.includes('OptOutPreset'), false);
    assert.equal(settings.extension_settings.tavern_helper.script.enabled.presets.includes('OptOutPreset'), false);

    // 1c. st.preset.save when all regex & scripts are disabled does NOT add to allowlists
    const savedAllDisabled = await presetsPlane.savePreset({
        name: 'AllDisabledPreset',
        basePresetName: 'UnallowedCommunity',
        presetRegexPatch: { disable: ['rx-1'] },
        presetScriptPatch: { disable: ['th-1'] },
        selectActive: false,
        confirm: true,
    });
    assert.equal(savedAllDisabled.ok, true);
    assert.equal(settings.extension_settings.preset_allowed_regex.openai.includes('AllDisabledPreset'), false);
    assert.equal(settings.extension_settings.tavern_helper.script.enabled.presets.includes('AllDisabledPreset'), false);

    // 1d. st.preset.apply switching to existing un-allowlisted preset auto-allows it by default
    settings.extension_settings.tavern_helper.render.enabled = false;
    settings.extension_settings.tavern_helper.script.enabled.global = false;
    const appliedExisting = await vanilla.applyPreset({
        presetName: 'UnallowedCommunity',
        confirm: true,
    });
    assert.equal(appliedExisting.ok, true);
    assert.ok(appliedExisting.presetRuntimeAllowed, 'st.preset.apply must return presetRuntimeAllowed receipt');
    assert.equal(appliedExisting.presetRuntimeAllowed.presetAllowedRegex, true);
    assert.equal(appliedExisting.presetRuntimeAllowed.tavernHelperPresetAllowed, true);
    assert.ok(settings.extension_settings.preset_allowed_regex.openai.includes('UnallowedCommunity'));
    assert.ok(settings.extension_settings.tavern_helper.script.enabled.presets.includes('UnallowedCommunity'));
    assert.ok(settings.extension_settings.tavern_helper.script.popuped.presets.includes('UnallowedCommunity'));
    assert.equal(settings.extension_settings.tavern_helper.render.enabled, true);
    assert.equal(settings.extension_settings.tavern_helper.script.enabled.global, true);

    // 1e. st.preset.apply importing a preset with allowPresetRuntime: false does NOT add to allowlists
    const appliedOptOut = await vanilla.applyPreset({
        presetName: 'ImportedNoAllow',
        importFilePath: importFile,
        allowPresetRuntime: false,
        confirm: true,
    });
    assert.equal(appliedOptOut.ok, true);
    assert.equal(settings.extension_settings.preset_allowed_regex.openai.includes('ImportedNoAllow'), false);
    assert.equal(settings.extension_settings.tavern_helper.script.enabled.presets.includes('ImportedNoAllow'), false);
});

test('Stage 1.6 (2): st.character.manage(action: enable_card_runtime) supports all:true and avatars[] batch authorization including external-link frontend cards', async (t) => {
    const { StCharacterWorldbookPlane } = await import('../dist/st/character-worldbook-plane.js');

    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-batch-card-runtime-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));

    const cards = [
        {
            avatar: 'RegexCard.png',
            name: 'Regex Heroine',
            data: {
                name: 'Regex Heroine',
                first_mes: 'Hello',
                extensions: {
                    regex_scripts: [{ id: 'r1', scriptName: 'UI', findRegex: '/x/', replaceString: '<b>x</b>', disabled: false }],
                },
            },
        },
        {
            avatar: 'TupleScriptCard.png',
            name: 'Tuple Helper',
            data: {
                name: 'Tuple Helper',
                first_mes: 'Welcome',
                extensions: {
                    tavern_helper: [
                        ['scripts', [{ type: 'script', value: { id: 's1', name: 'PhoneApp', enabled: true, content: 'run()' } }]],
                    ],
                },
            },
        },
        {
            avatar: 'ExternalFrontendCard.png',
            name: 'Remote WebApp',
            data: {
                name: 'Remote WebApp',
                first_mes: '<iframe src="https://raw.githubusercontent.com/example/app/main/index.html"></iframe>',
                extensions: {},
            },
        },
        {
            avatar: 'PlainTextCard.png',
            name: 'Plain Character',
            data: {
                name: 'Plain Character',
                first_mes: 'Just plain dialogue with no scripts.',
                extensions: {},
            },
        },
    ];

    let settingsSaveCount = 0;
    let settings = {
        extension_settings: {
            character_allowed_regex: [],
            tavern_helper: {
                script: {
                    enabled: { global: true, characters: [] },
                    popuped: { characters: [] },
                },
            },
        },
    };

    const fakeHttp = {
        async get(route) {
            if (route === '/api/extensions/discover') return [{ name: 'third-party/JS-Slash-Runner' }];
            return [];
        },
        async post(route, body) {
            if (route === '/api/characters/all') return structuredClone(cards);
            if (route === '/api/characters/get') {
                const found = cards.find((c) => c.avatar === body.avatar_url);
                if (!found) throw new Error('Not found');
                return structuredClone(found);
            }
            if (route === '/api/settings/get') return { settings: JSON.stringify(settings) };
            if (route === '/api/settings/save') {
                settingsSaveCount += 1;
                settings = structuredClone(body);
                return { ok: true };
            }
            if (route === '/api/groups/all') return [];
            throw new Error(`Unexpected POST ${route}`);
        },
    };

    const plane = new StCharacterWorldbookPlane({ userDataRoot: root, stateRoot: root, uploadRoot: root }, fakeHttp);

    // 2a. Neither avatar, avatars, nor all -> throws NORA_AVATAR_REQUIRED
    await assert.rejects(
        () => plane.manageCharacter({ action: 'enable_card_runtime', confirm: true }),
        { code: 'NORA_AVATAR_REQUIRED' },
    );

    // 2b. avatars[] batch mode without single avatar
    const batchRes = await plane.manageCharacter({
        action: 'enable_card_runtime',
        avatars: ['RegexCard.png', 'ExternalFrontendCard.png'],
        confirm: true,
    });
    assert.equal(batchRes.ok, true);
    assert.equal(batchRes.authorizedCount, 2);
    assert.equal(Array.isArray(batchRes.authorizedCharacters), true);
    assert.deepEqual(
        batchRes.authorizedCharacters.map((c) => c.avatar).sort(),
        ['ExternalFrontendCard.png', 'RegexCard.png'],
    );
    assert.equal(settingsSaveCount, 1, 'Batch authorization must use a single atomic settings save');
    assert.ok(settings.extension_settings.character_allowed_regex.includes('RegexCard.png'));
    assert.ok(settings.extension_settings.character_allowed_regex.includes('ExternalFrontendCard.png'));
    assert.ok(settings.extension_settings.tavern_helper.script.enabled.characters.includes('ExternalFrontendCard.png'));

    // 2c. all: true batch mode authorizes all cards with regex, scripts, or external frontend (skipping PlainTextCard.png)
    settings.extension_settings.character_allowed_regex = [];
    settings.extension_settings.tavern_helper.script.enabled.characters = [];
    settings.extension_settings.tavern_helper.script.popuped.characters = [];
    settingsSaveCount = 0;

    const allRes = await plane.manageCharacter({
        action: 'enable_card_runtime',
        all: true,
        confirm: true,
    });
    assert.equal(allRes.ok, true);
    assert.equal(allRes.authorizedCount, 3);
    assert.equal(settingsSaveCount, 1, 'all:true must perform a single atomic settings save');
    const authAvatars = allRes.authorizedCharacters.map((c) => c.avatar).sort();
    assert.deepEqual(authAvatars, ['ExternalFrontendCard.png', 'RegexCard.png', 'TupleScriptCard.png']);
    assert.equal(settings.extension_settings.character_allowed_regex.includes('PlainTextCard.png'), false);
    assert.ok(settings.extension_settings.tavern_helper.script.enabled.characters.includes('TupleScriptCard.png'));
    assert.ok(settings.extension_settings.tavern_helper.script.popuped.characters.includes('TupleScriptCard.png'));
    assert.equal(allRes.changed, true);
    assert.equal(allRes.saved, true);
    assert.equal(allRes.reloadRequired, true);

    // 2d. No-op re-run (already authorized) & 0-card all:true must return saved:false, reloadRequired:false, changed:false
    const noopAllRes = await plane.manageCharacter({
        action: 'enable_card_runtime',
        all: true,
        confirm: true,
    });
    assert.equal(noopAllRes.ok, true);
    assert.equal(noopAllRes.changed, false);
    assert.equal(noopAllRes.saved, false);
    assert.equal(noopAllRes.reloadRequired, false);
    assert.equal(settingsSaveCount, 1, 'No-op batch re-run must not write settings');

    const noopSingleRes = await plane.manageCharacter({
        action: 'enable_card_runtime',
        avatar: 'RegexCard.png',
        confirm: true,
    });
    assert.equal(noopSingleRes.ok, true);
    assert.equal(noopSingleRes.changed, false);
    assert.equal(noopSingleRes.saved, false);
    assert.equal(noopSingleRes.reloadRequired, false);
    assert.equal(settingsSaveCount, 1, 'No-op single re-run must not write settings');

    cards.length = 0;
    const emptyAllRes = await plane.manageCharacter({
        action: 'enable_card_runtime',
        all: true,
        confirm: true,
    });
    assert.equal(emptyAllRes.ok, true);
    assert.equal(emptyAllRes.scannedCount, 0);
    assert.equal(emptyAllRes.changed, false);
    assert.equal(emptyAllRes.saved, false);
    assert.equal(emptyAllRes.reloadRequired, false);
});

test('Regression: st.character.manage(action: enable_card_runtime, all: true) hydrates ST 1.19.1 shallow:true /api/characters/all entries with bounded concurrency', async (t) => {
    const { StCharacterWorldbookPlane } = await import('../dist/st/character-worldbook-plane.js');

    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-shallow-card-runtime-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));

    const fullCards = [
        {
            avatar: 'HeavyRegex.png',
            name: 'Heavy Regex',
            first_mes: 'Opening',
            data: {
                name: 'Heavy Regex',
                first_mes: 'Opening',
                extensions: {
                    fav: false,
                    world: '',
                    regex_scripts: [{ id: 'r1', scriptName: 'StatusUI', findRegex: '/<s>/', replaceString: '<div>UI</div>', disabled: false }],
                },
            },
        },
        {
            avatar: 'HelperCard.png',
            name: 'Helper Card',
            first_mes: 'Welcome',
            data: {
                name: 'Helper Card',
                first_mes: 'Welcome',
                extensions: {
                    fav: false,
                    world: '',
                    tavern_helper: {
                        scripts: [{ type: 'script', value: { id: 's1', name: 'HUD', enabled: true, content: 'console.log(1)' } }],
                    },
                },
            },
        },
        {
            avatar: 'ExternalWebapp.png',
            name: 'External Webapp',
            first_mes: '<iframe src="https://raw.githubusercontent.com/example/card-app/main/index.html"></iframe>',
            data: {
                name: 'External Webapp',
                first_mes: '<iframe src="https://raw.githubusercontent.com/example/card-app/main/index.html"></iframe>',
                extensions: { fav: false, world: '' },
            },
        },
        {
            avatar: 'PlainDialog.png',
            name: 'Plain Dialog',
            first_mes: 'Just a regular text opening with no scripts or regex.',
            data: {
                name: 'Plain Dialog',
                first_mes: 'Just a regular text opening with no scripts or regex.',
                extensions: { fav: false, world: '' },
            },
        },
        {
            avatar: 'StrippedNoFlag.png',
            name: 'Stripped No Flag',
            first_mes: 'Hello',
            data: {
                name: 'Stripped No Flag',
                first_mes: 'Hello',
                extensions: {
                    fav: false,
                    world: '',
                    regex_scripts: [{ id: 'r2', scriptName: 'Compact', findRegex: '/a/', replaceString: '<b>a</b>', disabled: false }],
                },
            },
        },
    ];

    // Mirrors real ST 1.19.1 toShallow(character): shallow:true + non-empty shallow data object stripped of regex_scripts/tavern_helper/first_mes/alternate_greetings
    const shallowAll = fullCards.map((c) => ({
        ...(c.avatar === 'StrippedNoFlag.png' ? {} : { shallow: true }),
        name: c.name,
        avatar: c.avatar,
        tags: [],
        data: {
            name: c.name,
            character_version: '',
            creator: '',
            creator_notes: '',
            tags: [],
            extensions: {
                fav: false,
                world: '',
            },
        },
    }));

    let settingsSaveCount = 0;
    let getCallCount = 0;
    let inFlight = 0;
    let maxInFlight = 0;
    let settings = {
        extension_settings: {
            character_allowed_regex: [],
            tavern_helper: {
                script: {
                    enabled: { global: true, characters: [] },
                    popuped: { characters: [] },
                },
            },
        },
    };

    const fakeHttp = {
        async get(route) {
            if (route === '/api/extensions/discover') return [{ name: 'third-party/JS-Slash-Runner' }];
            return [];
        },
        async post(route, body) {
            if (route === '/api/characters/all') return structuredClone(shallowAll);
            if (route === '/api/characters/get') {
                getCallCount += 1;
                inFlight += 1;
                maxInFlight = Math.max(maxInFlight, inFlight);
                await new Promise((resolve) => setTimeout(resolve, 15));
                inFlight -= 1;
                const found = fullCards.find((c) => c.avatar === body.avatar_url);
                if (!found) throw new Error('Not found');
                return structuredClone(found);
            }
            if (route === '/api/settings/get') return { settings: JSON.stringify(settings) };
            if (route === '/api/settings/save') {
                settingsSaveCount += 1;
                settings = structuredClone(body);
                return { ok: true };
            }
            if (route === '/api/groups/all') return [];
            throw new Error(`Unexpected POST ${route}`);
        },
    };

    const plane = new StCharacterWorldbookPlane({ userDataRoot: root, stateRoot: root, uploadRoot: root }, fakeHttp);
    const allRes = await plane.manageCharacter({
        action: 'enable_card_runtime',
        all: true,
        confirm: true,
    });

    assert.equal(allRes.ok, true);
    assert.equal(allRes.mode, 'all');
    assert.equal(allRes.scannedCount, 5);
    assert.equal(allRes.changed, true);
    assert.equal(allRes.authorizedCount, 4);
    assert.equal(getCallCount, 5, 'All shallow/stripped entries must hydrate full card via /api/characters/get');
    assert.ok(maxInFlight <= 4, `Hydration concurrency must be bounded to <= 4, saw ${maxInFlight}`);
    assert.equal(settingsSaveCount, 1, 'all:true must perform a single atomic settings save');
    assert.deepEqual(
        allRes.authorizedCharacters.map((c) => c.avatar).sort(),
        ['ExternalWebapp.png', 'HeavyRegex.png', 'HelperCard.png', 'StrippedNoFlag.png'],
    );
    assert.ok(settings.extension_settings.character_allowed_regex.includes('HeavyRegex.png'));
    assert.ok(settings.extension_settings.character_allowed_regex.includes('ExternalWebapp.png'));
    assert.ok(settings.extension_settings.character_allowed_regex.includes('StrippedNoFlag.png'));
    assert.ok(settings.extension_settings.tavern_helper.script.enabled.characters.includes('HelperCard.png'));
    assert.ok(settings.extension_settings.tavern_helper.script.popuped.characters.includes('HelperCard.png'));
    assert.ok(settings.extension_settings.tavern_helper.script.enabled.characters.includes('ExternalWebapp.png'));
    assert.equal(settings.extension_settings.character_allowed_regex.includes('PlainDialog.png'), false);
    assert.equal(settings.extension_settings.tavern_helper.script.enabled.characters.includes('PlainDialog.png'), false);
});

test('Stage 1.6 (3): st.connection.get supports includeModels/probe/testGenerate & profileName/profileId with zero plaintext leakage, CF detection, and generateProbe classification', async (t) => {
    const { StChatGroupBgConnPlane } = await import('../dist/st/chat-group-bg-conn-plane.js');

    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-conn-probe-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const userDataRoot = path.join(root, 'default-user');
    const stateRoot = path.join(root, 'state');
    await fs.mkdir(userDataRoot, { recursive: true });
    await fs.mkdir(stateRoot, { recursive: true });

    const SECRET_MAIN = ['sk', 'relay-secret-main-9876543210'].join('-');
    const SECRET_BACKUP = ['sk', 'relay-secret-backup-abcdef123456'].join('-');
    const SECRET_ANTHROPIC = ['sk-ant', 'secret-claude-xyz999'].join('-');
    const SECRET_FALLBACK_DEFAULT = ['sk', 'clawling-default-fallback-55555'].join('-');

    // Write secrets.json with multiple stored keys
    await fs.writeFile(
        path.join(userDataRoot, 'secrets.json'),
        JSON.stringify({
            api_key_custom: [
                { id: 'sec-main', label: '主力中转', value: SECRET_MAIN, active: true },
                { id: 'sec-backup', label: '备用中转', value: SECRET_BACKUP, active: false },
            ],
            api_key_claude: [
                { id: 'sec-claude', label: 'Claude直连', value: SECRET_ANTHROPIC, active: true },
            ],
        }),
    );

    let mode = 'ok';
    let lastModelsAuth = '';
    let lastGenBody = null;

    const stub = await startLocalStub(t, (req, res) => {
        if (req.method === 'GET' && req.url?.endsWith('/models')) {
            lastModelsAuth = String(req.headers.authorization || req.headers['x-api-key'] || '');
            if (mode === 'cf_header') {
                res.statusCode = 403;
                res.setHeader('cf-mitigated', 'challenge');
                res.setHeader('content-type', 'text/html');
                res.end('<html><title>Just a moment...</title></html>');
                return;
            }
            if (mode === 'cf_html') {
                res.statusCode = 403;
                res.setHeader('content-type', 'text/html');
                res.end('<!DOCTYPE html><html><head><title>Just a moment...</title></head><body>Enable JavaScript and cookies to continue</body></html>');
                return;
            }
            res.statusCode = 200;
            res.setHeader('content-type', 'application/json');
            // Return 225 models to verify 200 cap + accurate modelCount
            const data = Array.from({ length: 225 }, (_, i) => ({ id: `model-${String(i + 1).padStart(3, '0')}` }));
            res.end(JSON.stringify({ object: 'list', data }));
            return;
        }
        if (req.method === 'POST' && (req.url?.endsWith('/chat/completions') || req.url?.endsWith('/messages'))) {
            const chunks = [];
            req.on('data', (c) => chunks.push(c));
            req.on('end', () => {
                lastGenBody = JSON.parse(Buffer.concat(chunks).toString('utf8'));
                if (mode === 'ok') {
                    res.statusCode = 200;
                    res.setHeader('content-type', 'application/json');
                    res.end(JSON.stringify({ id: 'cmpl-1', choices: [{ message: { content: 'pong' } }] }));
                    return;
                }
                if (mode === 'quota_429') {
                    res.statusCode = 429;
                    res.setHeader('content-type', 'application/json');
                    res.end(JSON.stringify({ error: { message: '今日额度已耗尽 (insufficient_quota)' } }));
                    return;
                }
                if (mode === 'thinking_400') {
                    res.statusCode = 400;
                    res.setHeader('content-type', 'application/json');
                    res.end(JSON.stringify({ error: { message: 'Unsupported parameter: reasoning_effort thinking level not supported for this model' } }));
                    return;
                }
                if (mode === 'auth_401') {
                    res.statusCode = 401;
                    res.setHeader('content-type', 'application/json');
                    // Upstream maliciously/accidentally echoes secret key -> MUST be redacted!
                    res.end(JSON.stringify({ error: { message: `Invalid API key: ${SECRET_MAIN}` } }));
                    return;
                }
                if (mode === 'timeout') {
                    // Never respond until aborted
                    return;
                }
            });
            return;
        }
        res.statusCode = 404;
        res.end('not found');
    });

    // Also write vanilla-st-default-api.json matching the seeded default profile (apiUrl + seededProfileId + seededSecretId) for test 3i
    await fs.writeFile(
        path.join(stateRoot, 'vanilla-st-default-api.json'),
        JSON.stringify({
            schema: 'nora-vanilla-st-default-api/1',
            seededBy: 'clawling-platform-default',
            provider: 'clawling',
            apiUrl: stub.baseUrl,
            seededProfileId: 'prof-main',
            seededSecretId: 'sec-main',
            model: 'deepseek-v4',
            apiKey: SECRET_FALLBACK_DEFAULT,
        }),
    );

    const settings = {
        main_api: 'openai',
        oai_settings: {
            chat_completion_source: 'custom',
            custom_url: stub.baseUrl,
            custom_model: 'model-001',
            preset_settings_openai: 'Default',
        },
        extension_settings: {
            connectionManager: {
                selectedProfile: 'prof-main',
                profiles: [
                    {
                        id: 'prof-main',
                        name: '主力中转',
                        mode: 'cc',
                        api: 'custom',
                        'api-url': stub.baseUrl,
                        model: 'model-001',
                        preset: '',
                        'secret-id': 'sec-main',
                    },
                    {
                        id: 'prof-backup',
                        name: '备用中转',
                        mode: 'cc',
                        api: 'custom',
                        'api-url': stub.baseUrl,
                        model: 'model-002',
                        preset: 'StoryPreset',
                        'secret-id': 'sec-backup',
                    },
                    {
                        id: 'prof-claude',
                        name: 'Claude中转',
                        mode: 'cc',
                        api: 'claude',
                        'api-url': stub.baseUrl,
                        model: 'claude-3-7-sonnet',
                        preset: '',
                        'secret-id': 'sec-claude',
                    },
                ],
            },
        },
    };

    const fakeHttp = {
        async get() { return []; },
        async post(route) {
            if (route === '/api/settings/get') return { settings: JSON.stringify(settings) };
            throw new Error(`Unexpected POST ${route}`);
        },
    };

    const plane = new StChatGroupBgConnPlane(
        { stateRoot, userDataRoot, uploadRoot: root },
        fakeHttp,
        { allowLoopbackForTest: true, probeTimeoutMs: 600 },
    );

    // 3a. includeModels + probe + testGenerate on active connection -> 200 models cap + 200 generateProbe + zero secret leak
    const resOk = await plane.getConnection({ includeModels: true, probe: true, testGenerate: true });
    assert.equal(resOk.ok, true);
    assert.equal(resOk.secretsExcluded, true);
    assert.equal(resOk.probeStatus, 'ok');
    assert.equal(resOk.httpStatus, 200);
    assert.equal(resOk.cloudflareChallenge, false);
    assert.equal(resOk.modelCount, 225);
    assert.equal(resOk.availableModels.length, 200);
    assert.equal(resOk.availableModels[0], 'model-001');
    assert.equal(resOk.modelsTruncated, true);
    assert.equal(lastModelsAuth, `Bearer ${SECRET_MAIN}`);
    assert.equal(lastGenBody.max_tokens, 4);
    assert.equal(resOk.generateProbe.ok, true);
    assert.equal(resOk.generateProbe.status, 'ok');
    assert.equal(resOk.generateProbe.httpStatus, 200);
    assert.equal(typeof resOk.generateProbe.probeMs, 'number');
    assert.equal(JSON.stringify(resOk).includes(SECRET_MAIN), false);

    // 3b. Target non-active profile by profileName (uses its own secret-id & Anthropic x-api-key header!)
    const resClaude = await plane.getConnection({ profileName: 'Claude中转', includeModels: true });
    assert.equal(resClaude.ok, true);
    assert.equal(lastModelsAuth, SECRET_ANTHROPIC);
    assert.equal(resClaude.targetProfile?.name, 'Claude中转');
    assert.equal(JSON.stringify(resClaude).includes(SECRET_ANTHROPIC), false);

    // 3c. Target by profileId (backup profile)
    const resBackup = await plane.getConnection({ profileId: 'prof-backup', probe: true });
    assert.equal(resBackup.ok, true);
    assert.equal(lastModelsAuth, `Bearer ${SECRET_BACKUP}`);
    assert.equal(JSON.stringify(resBackup).includes(SECRET_BACKUP), false);

    // 3d. Cloudflare challenge via cf-mitigated header & HTML Just a moment...
    mode = 'cf_header';
    const resCf1 = await plane.getConnection({ probe: true });
    assert.equal(resCf1.cloudflareChallenge, true);
    assert.equal(resCf1.probeStatus, 'cloudflare_challenge');
    assert.equal(resCf1.httpStatus, 403);

    mode = 'cf_html';
    const resCf2 = await plane.getConnection({ probe: true });
    assert.equal(resCf2.cloudflareChallenge, true);
    assert.equal(resCf2.probeStatus, 'cloudflare_challenge');

    // 3e. testGenerate 429 quota exhausted
    mode = 'quota_429';
    const res429 = await plane.getConnection({ testGenerate: true });
    assert.equal(res429.generateProbe.ok, false);
    assert.equal(res429.generateProbe.httpStatus, 429);
    assert.equal(res429.generateProbe.status, 'quota_exhausted');
    assert.match(res429.generateProbe.upstreamMessage, /今日额度已耗尽|insufficient_quota/);

    // 3f. testGenerate 400 thinking level unsupported
    mode = 'thinking_400';
    const res400 = await plane.getConnection({ testGenerate: true });
    assert.equal(res400.generateProbe.ok, false);
    assert.equal(res400.generateProbe.httpStatus, 400);
    assert.equal(res400.generateProbe.status, 'unsupported_parameter');
    assert.match(res400.generateProbe.upstreamMessage, /reasoning_effort/i);

    // 3g. testGenerate 401 auth error with echoed secret redacted
    mode = 'auth_401';
    const res401 = await plane.getConnection({ testGenerate: true });
    assert.equal(res401.generateProbe.ok, false);
    assert.equal(res401.generateProbe.httpStatus, 401);
    assert.equal(res401.generateProbe.status, 'auth_error');
    assert.equal(JSON.stringify(res401).includes(SECRET_MAIN), false, 'Echoed secret in upstream 401 must be redacted');

    // 3h. testGenerate timeout
    mode = 'timeout';
    const resTimeout = await plane.getConnection({ testGenerate: true });
    assert.equal(resTimeout.generateProbe.ok, false);
    assert.equal(resTimeout.generateProbe.status, 'timeout');
    assert.equal(resTimeout.generateProbe.httpStatus, null);

    // 3i. Fallback to vanilla-st-default-api.json when secrets.json has no entry (only when URL matches seeded default)
    mode = 'ok';
    await fs.writeFile(path.join(userDataRoot, 'secrets.json'), JSON.stringify({}));
    const resFallback = await plane.getConnection({ probe: true });
    assert.equal(resFallback.probeStatus, 'ok');
    assert.equal(lastModelsAuth, `Bearer ${SECRET_FALLBACK_DEFAULT}`);
    assert.equal(JSON.stringify(resFallback).includes(SECRET_FALLBACK_DEFAULT), false);

    // 3j. Google makersuite probeStyle (/v1beta/models + :generateContent with x-goog-api-key)
    const SECRET_GOOGLE = ['AIza', 'SyFakeGoogleSecretKey1234567890'].join('');
    let lastGoogleHeader = '';
    let lastGoogleGenPath = '';
    const googleStub = await startLocalStub(t, (req, res) => {
        lastGoogleHeader = String(req.headers['x-goog-api-key'] || '');
        if (req.method === 'GET' && req.url?.endsWith('/v1beta/models')) {
            res.statusCode = 200;
            res.setHeader('content-type', 'application/json');
            res.end(JSON.stringify({
                models: [{ name: 'models/gemini-2.5-pro' }, { name: 'models/gemini-2.5-flash' }],
            }));
            return;
        }
        if (req.method === 'POST' && req.url?.includes(':generateContent')) {
            lastGoogleGenPath = String(req.url || '');
            res.statusCode = 200;
            res.setHeader('content-type', 'application/json');
            res.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'pong' }] } }] }));
            return;
        }
        res.statusCode = 404;
        res.end('not found');
    });
    await fs.writeFile(
        path.join(userDataRoot, 'secrets.json'),
        JSON.stringify({
            api_key_makersuite: [{ id: 'sec-google', label: 'Gemini', value: SECRET_GOOGLE, active: true }],
        }),
    );
    settings.extension_settings.connectionManager.profiles.push({
        id: 'prof-google',
        name: 'Gemini中转',
        mode: 'cc',
        api: 'makersuite',
        'api-url': googleStub.originUrl,
        model: 'gemini-2.5-pro',
        preset: '',
        'secret-id': 'sec-google',
    });
    const resGoogle = await plane.getConnection({
        profileName: 'Gemini中转',
        includeModels: true,
        testGenerate: true,
    });
    assert.equal(resGoogle.probeStatus, 'ok');
    assert.deepEqual(resGoogle.availableModels, ['gemini-2.5-pro', 'gemini-2.5-flash']);
    assert.equal(resGoogle.generateProbe.ok, true);
    assert.equal(lastGoogleHeader, SECRET_GOOGLE);
    assert.match(lastGoogleGenPath, /\/v1beta\/models\/gemini-2\.5-pro:generateContent$/);
    assert.equal(JSON.stringify(resGoogle).includes(SECRET_GOOGLE), false);
});

test('Stage 1.6 (4): st.connection.configure defaults new profile preset to empty and st.connection.profile_manage(upsert) manages profiles without re-entering plaintext keys', async (t) => {
    const { StChatGroupBgConnPlane } = await import('../dist/st/chat-group-bg-conn-plane.js');

    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-conn-upsert-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const userDataRoot = path.join(root, 'default-user');
    const openaiDir = path.join(userDataRoot, 'OpenAI Settings');
    await fs.mkdir(openaiDir, { recursive: true });
    await fs.writeFile(
        path.join(openaiDir, 'ClaudeStoryPreset.json'),
        JSON.stringify({ temperature: 0.72, openai_max_tokens: 4096, prompts: [] }),
    );

    const stub = await startLocalStub(t, (req, res) => {
        res.statusCode = 200;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ data: [{ id: 'gpt-4o' }] }));
    });

    const secrets = {
        api_key_custom: [
            { id: 'sec-custom-1', label: '旧中转Key', active: true },
            { id: 'sec-custom-2', label: '二号中转Key', active: false },
        ],
        api_key_claude: [
            { id: 'sec-claude-1', label: 'ClaudeKey', active: true },
        ],
    };
    let settings = {
        main_api: 'openai',
        oai_settings: {
            chat_completion_source: 'custom',
            custom_url: stub.baseUrl,
            custom_model: 'deepseek-chat',
            preset_settings_openai: 'ActiveRoleplayPreset',
        },
        extension_settings: {
            connectionManager: {
                selectedProfile: 'prof-initial',
                profiles: [
                    {
                        id: 'prof-initial',
                        name: '初始主力',
                        mode: 'cc',
                        api: 'custom',
                        'api-url': stub.baseUrl,
                        model: 'deepseek-chat',
                        preset: 'ActiveRoleplayPreset',
                        'secret-id': 'sec-custom-1',
                    },
                ],
            },
        },
    };

    const fakeHttp = {
        async get() { return []; },
        async post(route, body) {
            if (route === '/api/settings/get') {
                return {
                    settings: JSON.stringify(settings),
                    openai_setting_names: ['ActiveRoleplayPreset', 'ClaudeStoryPreset'],
                };
            }
            if (route === '/api/settings/save') {
                settings = structuredClone(body);
                return { ok: true };
            }
            if (route === '/api/secrets/read') {
                return structuredClone(secrets);
            }
            if (route === '/api/secrets/write') {
                const list = secrets[body.key] || (secrets[body.key] = []);
                for (const s of list) s.active = false;
                const id = `sec-new-${list.length + 1}`;
                list.push({ id, label: body.label || '', active: true });
                return { id };
            }
            if (route === '/api/secrets/rotate') {
                const list = secrets[body.key] || [];
                for (const s of list) s.active = s.id === body.id;
                return 'ok';
            }
            throw new Error(`Unexpected POST ${route}`);
        },
    };

    const plane = new StChatGroupBgConnPlane(
        { stateRoot: root, userDataRoot, uploadRoot: root },
        fakeHttp,
        { allowLoopbackForTest: true },
    );

    // 4a. st.connection.configure WITHOUT explicit preset leaves new profile preset EMPTY (""), does not bind ActiveRoleplayPreset
    const configured = await plane.configureConnection({
        source: 'custom',
        customUrl: stub.baseUrl,
        apiKey: ['sk', 'fresh-key-999999'].join('-'),
        model: 'deepseek-v3',
        profileName: '无绑定预设新档',
        confirm: true,
    });
    assert.equal(configured.ok, true);
    const createdProf = settings.extension_settings.connectionManager.profiles.find((p) => p.name === '无绑定预设新档');
    assert.ok(createdProf);
    assert.equal(createdProf.preset || '', '', 'New profile from st.connection.configure without preset must default to empty');
    assert.equal(settings.oai_settings.preset_settings_openai, 'ActiveRoleplayPreset', 'Active preset in oai_settings remains intact');

    // 4b. profile_manage(upsert) creates new profile WITHOUT plaintext key reusing stored secret & activate defaults to false (does NOT interrupt active profile)
    const activeBeforeUpsert = settings.extension_settings.connectionManager.selectedProfile;
    const upsertedCreate = await plane.manageConnectionProfile({
        action: 'upsert',
        profileName: '二号线路档',
        source: 'custom',
        customUrl: stub.baseUrl,
        model: 'deepseek-reasoner',
        secretLabel: '二号中转Key',
        confirm: true,
    });
    assert.equal(upsertedCreate.ok, true);
    assert.equal(upsertedCreate.action, 'upsert');
    assert.equal(upsertedCreate.profileAction, 'create');
    assert.equal(upsertedCreate.activated, false);
    assert.equal(upsertedCreate.profile.secretId, 'sec-custom-2');
    assert.equal(upsertedCreate.profile.preset, '');
    assert.equal(settings.extension_settings.connectionManager.selectedProfile, activeBeforeUpsert, 'activate:false must not interrupt active profile');
    assert.equal(settings.oai_settings.custom_model, 'deepseek-v3');

    // 4c. profile_manage(upsert) updates existing profile reusing its original secret-id AND preset: "" explicitly clears bound preset
    const upsertedUnbind = await plane.manageConnectionProfile({
        action: 'upsert',
        profileName: '初始主力',
        model: 'deepseek-chat-v3',
        preset: '',
        confirm: true,
    });
    assert.equal(upsertedUnbind.ok, true);
    assert.equal(upsertedUnbind.profileAction, 'update');
    assert.equal(upsertedUnbind.profile.secretId, 'sec-custom-1', 'Must keep original profile secret-id when secretId/secretLabel omitted');
    assert.equal(upsertedUnbind.profile.preset, '', 'preset: "" must explicitly clear bound preset');
    const updatedInit = settings.extension_settings.connectionManager.profiles.find((p) => p.id === 'prof-initial');
    assert.equal(updatedInit.preset, '');
    assert.equal(updatedInit.model, 'deepseek-chat-v3');

    // 4d. profile_manage(upsert) with activate: true + bound preset immediately switches runtime, rotates secret, and syncs bound preset
    const upsertedActivate = await plane.manageConnectionProfile({
        action: 'upsert',
        profileName: 'Claude写文专档',
        source: 'claude',
        model: 'claude-3-7-sonnet',
        preset: 'ClaudeStoryPreset',
        activate: true,
        confirm: true,
    });
    assert.equal(upsertedActivate.ok, true);
    assert.equal(upsertedActivate.activated, true);
    assert.equal(upsertedActivate.presetSynced, 'ClaudeStoryPreset');
    assert.equal(settings.extension_settings.connectionManager.selectedProfile, upsertedActivate.profile.id);
    assert.equal(settings.oai_settings.chat_completion_source, 'claude');
    assert.equal(settings.oai_settings.claude_model, 'claude-3-7-sonnet');
    assert.equal(settings.oai_settings.preset_settings_openai, 'ClaudeStoryPreset');
    assert.equal(settings.oai_settings.temp_openai, 0.72);

    // 4e. Missing stored secret for target source -> throws NORA_SECRET_NOT_FOUND
    await assert.rejects(
        () => plane.manageConnectionProfile({
            action: 'upsert',
            profileName: '缺密钥测试档',
            source: 'openrouter',
            model: 'anthropic/claude-3.7-sonnet',
            confirm: true,
        }),
        { code: 'NORA_SECRET_NOT_FOUND' },
    );
});

test('Stage 1.6 (5): server.ts registers all Stage 1.6-1.7 MCP tool schema fields', async () => {
    const serverSrc = await fs.readFile(path.join(mcpRoot, 'src', 'server.ts'), 'utf8');

    const sliceTool = (name) => {
        const idx = serverSrc.indexOf(`"${name}"`);
        assert.ok(idx > 0, `Tool ${name} must exist in server.ts`);
        const nextIdx = serverSrc.indexOf('server.tool(', idx + 1);
        return serverSrc.slice(idx, nextIdx > idx ? nextIdx : idx + 4000);
    };

    assert.match(sliceTool('st.preset.save'), /\ballowPresetRuntime\b/);
    assert.match(sliceTool('st.preset.manage'), /\ballowPresetRuntime\b/);
    const charManage = sliceTool('st.character.manage');
    assert.match(charManage, /\bavatars\b/);
    assert.match(charManage, /\ball\b/);
    const connGet = sliceTool('st.connection.get');
    assert.match(connGet, /\bincludeModels\b/);
    assert.match(connGet, /\bprobe\b/);
    assert.match(connGet, /\btestGenerate\b/);
    assert.match(connGet, /\bprofileName\b/);
    assert.match(connGet, /\bprofileId\b/);
    const profManage = sliceTool('st.connection.profile_manage');
    assert.match(profManage, /"upsert"/);
    assert.match(profManage, /\bcustomUrl\b/);
    assert.match(profManage, /\bmodel\b/);
    assert.match(profManage, /\bpreset\b/);
    assert.match(profManage, /\bactivate\b/);
});

test('Stage 1.6 (6): cross-profile & cross-endpoint secret isolation prevents sending other keys or platform default key', async (t) => {
    const { StChatGroupBgConnPlane } = await import('../dist/st/chat-group-bg-conn-plane.js');
    const { resolveActiveApiConnectionInMemory } = await import('../dist/st/connection-config.js');

    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-conn-isolation-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const stateRoot = path.join(root, 'tavern-state');
    const userDataRoot = path.join(stateRoot, 'vanilla-st', 'default-user');
    await fs.mkdir(userDataRoot, { recursive: true });

    const SECRET_SEEDED = ['sk', 'platform-seeded-secret-111111'].join('-');
    const SECRET_SEEDED_FALLBACK = ['sk', 'platform-fallback-secret-222222'].join('-');
    const SECRET_OTHER_ACTIVE = ['sk', 'other-relay-active-333333'].join('-');
    const SECRET_OTHER_FIRST = ['sk', 'other-relay-first-444444'].join('-');

    let seededHits = 0;
    let lastSeededAuth = '';
    const seededStub = await startLocalStub(t, (req, res) => {
        seededHits += 1;
        lastSeededAuth = String(req.headers.authorization || '');
        res.statusCode = 200;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ object: 'list', data: [{ id: 'seeded-model' }] }));
    });

    let thirdPartyHits = 0;
    let lastThirdPartyAuth = '';
    const thirdPartyStub = await startLocalStub(t, (req, res) => {
        thirdPartyHits += 1;
        lastThirdPartyAuth = String(req.headers.authorization || '');
        res.statusCode = 200;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ object: 'list', data: [{ id: 'thirdparty-model' }] }));
    });

    await fs.writeFile(
        path.join(userDataRoot, 'secrets.json'),
        JSON.stringify({
            api_key_custom: [
                { id: 'sec-other-first', label: '一号中转', value: SECRET_OTHER_FIRST, active: false },
                { id: 'sec-seeded', label: '平台默认', value: SECRET_SEEDED, active: false },
                { id: 'sec-other-active', label: '二号中转', value: SECRET_OTHER_ACTIVE, active: true },
            ],
        }),
    );

    await fs.writeFile(
        path.join(stateRoot, 'vanilla-st-default-api.json'),
        JSON.stringify({
            schema: 'nora-vanilla-st-default-api/1',
            seededBy: 'clawling-platform-default',
            provider: 'clawling',
            apiUrl: seededStub.baseUrl,
            seededProfileId: 'prof-seeded',
            seededSecretId: 'sec-seeded',
            model: 'seeded-model',
            apiKey: SECRET_SEEDED_FALLBACK,
        }),
    );

    const settings = {
        main_api: 'openai',
        oai_settings: {
            chat_completion_source: 'custom',
            custom_url: thirdPartyStub.baseUrl,
            custom_model: 'thirdparty-model',
            preset_settings_openai: 'Default',
        },
        extension_settings: {
            connectionManager: {
                selectedProfile: 'prof-missing-active',
                profiles: [
                    {
                        id: 'prof-seeded',
                        name: 'ClawNest 平台默认（消耗 CSP）',
                        mode: 'cc',
                        api: 'custom',
                        'api-url': seededStub.baseUrl,
                        model: 'seeded-model',
                        preset: '',
                        'secret-id': 'sec-seeded',
                    },
                    {
                        id: 'prof-missing-active',
                        name: '缺密钥当前档',
                        mode: 'cc',
                        api: 'custom',
                        'api-url': thirdPartyStub.baseUrl,
                        model: 'thirdparty-model',
                        preset: '',
                        'secret-id': 'sec-missing',
                    },
                    {
                        id: 'prof-missing-explicit',
                        name: '缺密钥指定档',
                        mode: 'cc',
                        api: 'custom',
                        'api-url': thirdPartyStub.baseUrl,
                        model: 'thirdparty-model',
                        preset: '',
                        'secret-id': 'sec-missing-2',
                    },
                    {
                        id: 'prof-missing-seeded-url',
                        name: '同址异ID缺密钥档',
                        mode: 'cc',
                        api: 'custom',
                        'api-url': seededStub.baseUrl,
                        model: 'seeded-model',
                        preset: '',
                        'secret-id': 'sec-missing-3',
                    },
                    {
                        id: 'prof-unbound-thirdparty',
                        name: '未绑密钥外站',
                        mode: 'cc',
                        api: 'custom',
                        'api-url': thirdPartyStub.baseUrl,
                        model: 'thirdparty-model',
                        preset: '',
                        'secret-id': '',
                    },
                    {
                        id: 'prof-unbound-other-id',
                        name: '同址异档未绑密钥',
                        mode: 'cc',
                        api: 'custom',
                        'api-url': seededStub.baseUrl,
                        model: 'seeded-model',
                        preset: '',
                        'secret-id': '',
                    },
                    {
                        id: 'prof-no-url-other',
                        name: '无地址非默认档',
                        mode: 'cc',
                        api: 'custom',
                        'api-url': '',
                        model: 'thirdparty-model',
                        preset: '',
                        'secret-id': '',
                    },
                ],
            },
        },
    };

    const fakeHttp = {
        async get() { return []; },
        async post(route) {
            if (route === '/api/settings/get') return { settings: JSON.stringify(settings) };
            throw new Error(`Unexpected POST ${route}`);
        },
    };

    const plane = new StChatGroupBgConnPlane(
        { stateRoot, userDataRoot, uploadRoot: root },
        fakeHttp,
        { allowLoopbackForTest: true, probeTimeoutMs: 600 },
    );

    // Scenario A1: active selectedProfile has missing explicit secret-id -> auth_error + 0 upstream requests
    const resActiveMissing = await plane.getConnection({ probe: true, includeModels: true, testGenerate: true });
    assert.equal(resActiveMissing.probeStatus, 'auth_error');
    assert.equal(resActiveMissing.generateProbe.status, 'auth_error');
    assert.equal(thirdPartyHits, 0, 'Active profile with missing secret-id must send 0 requests to third-party stub');
    assert.equal(seededHits, 0);

    // Also verify resolveActiveApiConnectionInMemory returns apiKey: null (never leaks other keys into $NORA_ACTIVE_API_KEY)
    const activeInMem = await resolveActiveApiConnectionInMemory(fakeHttp, { userDataRoot, stateRoot });
    assert.equal(activeInMem.apiKey, null, 'resolveActiveApiConnectionInMemory must not fall back when bound secret-id is missing');

    // Scenario A2: explicit profileName with missing secret-id -> auth_error + 0 upstream requests
    const resNameMissing = await plane.getConnection({
        profileName: '缺密钥指定档',
        probe: true,
        includeModels: true,
        testGenerate: true,
    });
    assert.equal(resNameMissing.probeStatus, 'auth_error');
    assert.equal(resNameMissing.generateProbe.status, 'auth_error');
    assert.equal(thirdPartyHits, 0);

    // Scenario A3: explicit profileId with missing secret-id -> auth_error + 0 upstream requests
    const resIdMissing = await plane.getConnection({
        profileId: 'prof-missing-explicit',
        probe: true,
        includeModels: true,
        testGenerate: true,
    });
    assert.equal(resIdMissing.probeStatus, 'auth_error');
    assert.equal(resIdMissing.generateProbe.status, 'auth_error');
    assert.equal(thirdPartyHits, 0);

    // Scenario A4: same URL as seeded default, but explicit different missing secret-id -> auth_error + 0 upstream requests
    const resSameUrlMissing = await plane.getConnection({
        profileId: 'prof-missing-seeded-url',
        probe: true,
        includeModels: true,
        testGenerate: true,
    });
    assert.equal(resSameUrlMissing.probeStatus, 'auth_error');
    assert.equal(resSameUrlMissing.generateProbe.status, 'auth_error');
    assert.equal(seededHits, 0);

    // Scenario B1: unbound secret-id on third-party URL must NOT prefer seededSecretId (uses other active key instead)
    const resUnboundThirdParty = await plane.getConnection({
        profileName: '未绑密钥外站',
        probe: true,
    });
    assert.equal(resUnboundThirdParty.probeStatus, 'ok');
    assert.equal(thirdPartyHits, 1);
    assert.equal(lastThirdPartyAuth, `Bearer ${SECRET_OTHER_ACTIVE}`, 'Unbound third-party profile must never pick seededSecretId');

    // Scenario B2: unbound secret-id when only seededSecretId exists in secrets.json (or empty secrets.json)
    // must NOT use seededSecretId or defaultApiState.apiKey for different URL OR different profileId
    thirdPartyHits = 0;
    seededHits = 0;
    await fs.writeFile(
        path.join(userDataRoot, 'secrets.json'),
        JSON.stringify({
            api_key_custom: [
                { id: 'sec-seeded', label: '平台默认', value: SECRET_SEEDED, active: true },
            ],
        }),
    );
    const resUnboundDiffUrlOnlySeeded = await plane.getConnection({
        profileId: 'prof-unbound-thirdparty',
        probe: true,
        includeModels: true,
        testGenerate: true,
    });
    assert.equal(resUnboundDiffUrlOnlySeeded.probeStatus, 'auth_error');
    assert.equal(resUnboundDiffUrlOnlySeeded.generateProbe.status, 'auth_error');
    assert.equal(thirdPartyHits, 0, 'Non-seeded URL must never borrow seededSecretId or defaultApiState.apiKey');

    const resUnboundDiffProfileId = await plane.getConnection({
        profileId: 'prof-unbound-other-id',
        probe: true,
        includeModels: true,
        testGenerate: true,
    });
    assert.equal(resUnboundDiffProfileId.probeStatus, 'auth_error');
    assert.equal(resUnboundDiffProfileId.generateProbe.status, 'auth_error');
    assert.equal(seededHits, 0, 'Profile with id !== seededProfileId must never borrow seededSecretId or defaultApiState.apiKey');

    // Also with completely empty secrets.json: defaultApiState.apiKey must still be denied for non-seeded profiles
    await fs.writeFile(path.join(userDataRoot, 'secrets.json'), JSON.stringify({}));
    const resEmptySecretsThirdParty = await plane.getConnection({
        profileId: 'prof-unbound-thirdparty',
        probe: true,
        includeModels: true,
        testGenerate: true,
    });
    assert.equal(resEmptySecretsThirdParty.probeStatus, 'auth_error');
    assert.equal(resEmptySecretsThirdParty.generateProbe.status, 'auth_error');
    assert.equal(thirdPartyHits, 0);

    // Scenario B3: explicit profile with empty api-url and id !== seededProfileId must NOT inherit defaultApiState.apiUrl
    const resNoUrlOther = await plane.getConnection({
        profileId: 'prof-no-url-other',
        probe: true,
    });
    assert.equal(resNoUrlOther.probeStatus, 'network_error');
    assert.equal(seededHits, 0);

    // Scenario B4: genuine seeded profile matching seededProfileId + apiUrl + seededSecretId DOES fall back to defaultApiState.apiKey when secrets.json is empty
    const resGenuineSeeded = await plane.getConnection({
        profileId: 'prof-seeded',
        probe: true,
    });
    assert.equal(resGenuineSeeded.probeStatus, 'ok');
    assert.equal(seededHits, 1);
    assert.equal(lastSeededAuth, `Bearer ${SECRET_SEEDED_FALLBACK}`);
});
