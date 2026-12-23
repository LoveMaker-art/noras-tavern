import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

import {
    assertHeavyFrontendRegexMutationAllowed,
    classifyCardProfile,
    ensureCardRuntimeAllowed,
    ensureCharacterRegexAllowed,
    extractTavernHelperScripts,
    fetchCharacterCard,
    inspectCardRuntimeReadiness,
    isHeavyFrontendRegexScript,
    resolveCharacterAvatar,
} from '../dist/st/st-helpers.js';
import { StInspectionPlane } from '../dist/st/inspection-plane.js';
import { StExtensionPersonaPlane } from '../dist/st/extension-persona-plane.js';
import { StCharacterWorldbookPlane } from '../dist/st/character-worldbook-plane.js';
import { StPresetsRegexQrPlane } from '../dist/st/presets-regex-qr-plane.js';
import { VanillaStControlPlane } from '../dist/st/vanilla-control-plane.js';
import { parseCardForPreflight } from '../dist/st/card-preflight.js';

const mcpRoot = fileURLToPath(new URL('..', import.meta.url));

function buildHeavyFrontendCard({
    avatar = '时雨不终-太阁立志.png',
    name = '时雨不终-太阁立志',
    helperFormat = 'object',
} = {}) {
    const heavyHtmlReplace = `<!DOCTYPE html><div id="taiko-app"><style>.panel{color:#fff;${'x'.repeat(25000)}}</style><script>console.log("${'y'.repeat(16000)}");</script></div>`;
    const shortReplace = '<em>$1</em>';
    const scriptBodyA = `// Heavy HUD script A\nconst payloadA = "${'A'.repeat(14000)}";\n`;
    const scriptBodyB = `// Heavy MVU script B\nconst payloadB = "${'B'.repeat(13000)}";\n`;
    const scriptBodyC = `// Nested folder script C\nconst payloadC = "${'C'.repeat(4000)}";\n`;

    const scriptNodes = [
        { type: 'script', value: { id: 'th-hud-1', name: '太阁前端主控', enabled: true, content: scriptBodyA } },
        { id: 'th-mvu-2', name: '数值状态同步', enabled: true, content: scriptBodyB },
        {
            type: 'folder',
            name: '辅助模块',
            scripts: [
                { type: 'script', id: 'th-sub-3', name: '地图面板', enabled: false, content: scriptBodyC },
            ],
        },
    ];

    const extensions = {
        world: '太阁世界书',
        regex_scripts: [
            {
                id: 'rx-frontend-main',
                scriptName: '前端',
                findRegex: '/<status>([\\s\\S]*?)<\\/status>/g',
                replaceString: heavyHtmlReplace,
                placement: [2],
                disabled: false,
                markdownOnly: true,
                promptOnly: false,
            },
            {
                id: 'rx-short-quote',
                scriptName: '对话强调',
                findRegex: '/「(.*?)」/g',
                replaceString: shortReplace,
                placement: [2],
                disabled: false,
            },
        ],
        nora_world: { hugeBlob: 'N'.repeat(15000), nested: Array.from({ length: 40 }, (_, i) => ({ id: i, text: 'Z'.repeat(300) })) },
        cfMvuState: { schema: 'v2', data: 'M'.repeat(18000) },
    };

    if (helperFormat === 'object') {
        extensions.tavern_helper = { scripts: scriptNodes, variables: { big: 'V'.repeat(6000) } };
    } else if (helperFormat === 'tuple') {
        extensions.tavern_helper = [
            ['scripts', scriptNodes],
            ['variables', { big: 'V'.repeat(6000) }],
        ];
    } else {
        extensions.TavernHelper_scripts = scriptNodes;
    }

    const entries = Array.from({ length: 422 }, (_, idx) => ({
        uid: idx,
        comment: `太阁条目_${idx}`,
        keys: [`kw_${idx}`],
        content: `LORE_${idx}_` + 'W'.repeat(1200),
        enabled: idx % 10 !== 0,
    }));

    return {
        avatar,
        name,
        description: 'DESC_' + 'D'.repeat(8000),
        personality: 'PERS_' + 'P'.repeat(4000),
        scenario: 'SCEN_' + 'S'.repeat(4000),
        first_mes: 'FIRST_MES_UNIQUE_' + 'F'.repeat(9000),
        mes_example: 'EX_' + 'E'.repeat(5000),
        creator_notes: 'NOTES_' + 'C'.repeat(4000),
        creatorcomment: 'NOTES_' + 'C'.repeat(4000),
        json_data: 'JSON_DUMP_' + 'J'.repeat(50000),
        data: {
            name,
            description: 'DESC_' + 'D'.repeat(8000),
            personality: 'PERS_' + 'P'.repeat(4000),
            scenario: 'SCEN_' + 'S'.repeat(4000),
            first_mes: 'FIRST_MES_UNIQUE_' + 'F'.repeat(9000),
            mes_example: 'EX_' + 'E'.repeat(5000),
            creator_notes: 'NOTES_' + 'C'.repeat(4000),
            alternate_greetings: Array.from({ length: 8 }, (_, i) => `ALT_${i}_` + 'G'.repeat(1200)),
            character_book: {
                name: '太阁内嵌世界书',
                entries,
            },
            extensions,
        },
    };
}

test('Stage 1 (1): st-helpers shared primitives — tavern_helper formats, heavy-frontend classification, atomic runtime allowlist, and mutation guard', async () => {
    // 1. extractTavernHelperScripts across object, tuple-array, TavernHelper_scripts, and nested folders
    for (const helperFormat of ['object', 'tuple', 'legacy']) {
        const card = buildHeavyFrontendCard({ helperFormat });
        const scripts = extractTavernHelperScripts(card.data.extensions);
        assert.equal(scripts.length, 3, `Expected 3 scripts for format=${helperFormat}`);
        assert.equal(scripts[0].id, 'th-hud-1');
        assert.equal(scripts[0].name, '太阁前端主控');
        assert.equal(scripts[0].enabled, true);
        assert.ok(scripts[0].contentChars > 14000);
        assert.equal(scripts[1].id, 'th-mvu-2');
        assert.equal(scripts[2].id, 'th-sub-3');
        assert.equal(scripts[2].enabled, false);
        assert.equal(scripts[2].folder, '辅助模块');
    }

    // 2. isHeavyFrontendRegexScript & classifyCardProfile
    const heavyCard = buildHeavyFrontendCard();
    const [heavyRx, shortRx] = heavyCard.data.extensions.regex_scripts;
    assert.equal(isHeavyFrontendRegexScript(heavyRx), true);
    assert.equal(isHeavyFrontendRegexScript(shortRx), false);
    assert.equal(isHeavyFrontendRegexScript({ replaceString: '<div>short</div>' }), false);
    assert.equal(isHeavyFrontendRegexScript({ replaceString: 'P'.repeat(3000) }), false);
    assert.equal(isHeavyFrontendRegexScript({ replaceString: '<iframe src="x"></iframe>' + ' '.repeat(2100) }), true);

    const heavyProfile = classifyCardProfile(heavyCard);
    assert.equal(heavyProfile.cardProfile, 'heavy-frontend');
    assert.equal(heavyProfile.hasCharacterRegex, true);
    assert.equal(heavyProfile.hasHeavyFrontendRegex, true);
    assert.equal(heavyProfile.heavyFrontendRegexCount, 1);
    assert.equal(heavyProfile.hasTavernHelperScripts, true);
    assert.equal(heavyProfile.tavernHelperScriptCount, 3);
    assert.equal(heavyProfile.worldbookEntryCount, 422);

    const simpleRegexProfile = classifyCardProfile({
        name: 'SimpleRx',
        data: { extensions: { regex_scripts: [shortRx] } },
    });
    assert.equal(simpleRegexProfile.cardProfile, 'regex');
    assert.equal(simpleRegexProfile.hasHeavyFrontendRegex, false);
    assert.equal(simpleRegexProfile.hasTavernHelperScripts, false);

    const standardProfile = classifyCardProfile({ name: 'Plain', data: { extensions: {} } });
    assert.equal(standardProfile.cardProfile, 'standard');

    // 3. ensureCardRuntimeAllowed: single atomic write, preserves tavern_helper fields, NEVER overrides user-disabled global switches
    let saveCalls = 0;
    let settings = {
        extension_settings: {
            character_allowed_regex: ['Existing.png'],
            tavern_helper: {
                render: { enabled: false, depth: 5 },
                script: {
                    enabled: { global: false, presets: ['P1'], characters: ['Other.png'] },
                    popuped: { presets: ['P1'], characters: ['Other.png'] },
                    scripts: [{ id: 'global-1' }],
                },
                customFlag: 'keep-me',
            },
        },
    };
    const mockHttp = {
        async post(route, body) {
            if (route === '/api/settings/get') return { settings: JSON.stringify(settings) };
            if (route === '/api/settings/save') {
                saveCalls += 1;
                settings = structuredClone(body);
                return { result: 'ok' };
            }
            throw new Error(`Unexpected POST ${route}`);
        },
    };

    const allowRes = await ensureCardRuntimeAllowed(mockHttp, '时雨不终-太阁立志.png', {
        allowRegex: true,
        allowTavernHelperScripts: true,
    });
    assert.equal(saveCalls, 1, 'ensureCardRuntimeAllowed must perform a single atomic save');
    assert.equal(allowRes.regexAllowed, true);
    assert.equal(allowRes.regexAdded, true);
    assert.equal(allowRes.tavernHelperScriptAllowed, true);
    assert.equal(allowRes.tavernHelperScriptAdded, true);
    assert.equal(allowRes.tavernHelperRenderEnabled, false, 'Must preserve user render.enabled=false');
    assert.equal(allowRes.tavernHelperGlobalScriptsEnabled, false, 'Must preserve user script.enabled.global=false');
    assert.deepEqual(settings.extension_settings.character_allowed_regex, ['Existing.png', '时雨不终-太阁立志.png']);
    assert.deepEqual(settings.extension_settings.tavern_helper.script.enabled.characters, ['Other.png', '时雨不终-太阁立志.png']);
    assert.deepEqual(settings.extension_settings.tavern_helper.script.popuped.characters, ['Other.png', '时雨不终-太阁立志.png']);
    assert.equal(settings.extension_settings.tavern_helper.render.enabled, false);
    assert.equal(settings.extension_settings.tavern_helper.render.depth, 5);
    assert.equal(settings.extension_settings.tavern_helper.script.enabled.global, false);
    assert.equal(settings.extension_settings.tavern_helper.customFlag, 'keep-me');
    assert.deepEqual(settings.extension_settings.tavern_helper.script.scripts, [{ id: 'global-1' }]);

    // Idempotent second call -> zero extra saves
    const secondRes = await ensureCardRuntimeAllowed(mockHttp, '时雨不终-太阁立志.png', {
        allowRegex: true,
        allowTavernHelperScripts: true,
    });
    assert.equal(saveCalls, 1);
    assert.equal(secondRes.changed, false);

    // Backward-compatible ensureCharacterRegexAllowed delegates cleanly
    const legacyAllow = await ensureCharacterRegexAllowed(mockHttp, 'Another.png');
    assert.equal(legacyAllow.allowed, true);
    assert.equal(legacyAllow.added, true);
    assert.equal(saveCalls, 2);

    // 4. assertHeavyFrontendRegexMutationAllowed pure diff guard
    const beforeScripts = [heavyRx, shortRx];
    const fakeReadiness = { cardProfile: 'heavy-frontend', blockingIssues: [{ code: 'TAVERN_HELPER_CHARACTER_SCRIPT_NOT_ALLOWED', message: 'not allowed' }] };

    // Deleting enabled heavy-frontend script blocked
    assert.throws(
        () => assertHeavyFrontendRegexMutationAllowed({ beforeScripts, afterScripts: [shortRx], runtimeReadiness: fakeReadiness }),
        (err) => err.code === 'HEAVY_FRONTEND_REGEX_PROTECTED'
            && err.details.protectedScripts.length === 1
            && err.details.protectedScripts[0].reason === 'deleted'
            && err.details.runtimeReadiness.cardProfile === 'heavy-frontend',
    );
    // Disabling enabled heavy-frontend script blocked
    assert.throws(
        () => assertHeavyFrontendRegexMutationAllowed({
            beforeScripts,
            afterScripts: [{ ...heavyRx, disabled: true }, shortRx],
        }),
        (err) => err.code === 'HEAVY_FRONTEND_REGEX_PROTECTED' && err.details.protectedScripts[0].reason === 'disabled',
    );
    // Gutting replaceString into non-heavy-frontend text blocked
    assert.throws(
        () => assertHeavyFrontendRegexMutationAllowed({
            beforeScripts,
            afterScripts: [{ ...heavyRx, replaceString: 'simplified text' }, shortRx],
        }),
        (err) => err.code === 'HEAVY_FRONTEND_REGEX_PROTECTED' && err.details.protectedScripts[0].reason === 'replaced_with_non_heavy_frontend',
    );
    // Explicit allowDisableHeavyFrontend: true passes
    assert.doesNotThrow(() => assertHeavyFrontendRegexMutationAllowed({
        beforeScripts,
        afterScripts: [shortRx],
        allowDisableHeavyFrontend: true,
    }));
    // Modifying / deleting ordinary short regex while keeping heavy-frontend regex intact passes
    assert.doesNotThrow(() => assertHeavyFrontendRegexMutationAllowed({
        beforeScripts,
        afterScripts: [heavyRx],
    }));
});

test('Stage 1 (2): heavy-frontend st.character.inspect L1 <= 8192 chars, L2 drill-down, runtimeReadiness & extensionRegistry runtimeSummary', async t => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'heavy-inspect-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));

    const objectCard = buildHeavyFrontendCard({ avatar: '时雨不终-太阁立志.png', helperFormat: 'object' });
    const tupleCard = buildHeavyFrontendCard({ avatar: '太阁元组版.png', name: '太阁元组版', helperFormat: 'tuple' });
    const cards = new Map([
        ['时雨不终-太阁立志.png', objectCard],
        ['太阁元组版.png', tupleCard],
    ]);

    const settings = {
        extension_settings: {
            disabledExtensions: [],
            character_allowed_regex: [],
            tavern_helper: {
                // render.enabled and script.enabled.global intentionally omitted to verify Zod default(true) semantics
                script: {
                    enabled: { characters: ['AlreadyAllowed.png'] },
                    popuped: { characters: ['AlreadyAllowed.png', '时雨不终-太阁立志.png'] },
                    scripts: [{ id: 'g1', name: 'Global Helper' }],
                },
            },
        },
    };

    const mockHttp = {
        async get(route) {
            if (route === '/api/extensions/discover') {
                return [
                    { name: 'third-party/JS-Slash-Runner', display_name: 'JS-Slash-Runner' },
                    { name: 'third-party/ST-Prompt-Template', display_name: 'ST-Prompt-Template' },
                ];
            }
            throw new Error(`Unexpected GET ${route}`);
        },
        async post(route, body) {
            if (route === '/api/characters/get') return structuredClone(cards.get(body.avatar_url) || null);
            if (route === '/api/characters/all') return [...cards.values()];
            if (route === '/api/settings/get') return { settings: JSON.stringify(settings) };
            if (route === '/api/groups/all') {
                return [{ id: 'g-1', name: '太阁群聊', members: ['时雨不终-太阁立志.png', 'Other.png'] }];
            }
            throw new Error(`Unexpected POST ${route}`);
        },
    };

    const insp = new StInspectionPlane(
        { baseUrl: 'http://127.0.0.1:8000', configPath: path.join(root, 'config.yaml'), mcpRoot: root, projectRoot: root, stRoot: root, runtimeMode: 'vanilla-st' },
        mockHttp,
    );

    // Default L1 on both object-format and tuple-format heavy-frontend cards must be <= 8192 chars
    for (const avatar of ['时雨不终-太阁立志.png', '太阁元组版.png']) {
        const res = await insp.inspectCharacter(avatar);
        const serialized = JSON.stringify(res);
        assert.ok(serialized.length <= 8192, `Default L1 inspect for ${avatar} exceeded 8192 chars: ${serialized.length}`);
        assert.equal(res.truncated, true);
        assert.ok(res.totalChars > 100000);
        assert.equal(res.avatar, avatar);

        // Semantic summaries must be present and must NOT dump raw HTML or raw script bodies
        assert.equal(serialized.includes('x'.repeat(500)), false);
        assert.equal(serialized.includes('A'.repeat(500)), false);
        assert.equal(res.card.data.character_book.entryCount, 422);
        assert.equal(res.card.data.extensions.tavern_helper.scriptCount, 3);
        const rxSummary = res.card.data.extensions.regex_scripts;
        assert.ok(Array.isArray(rxSummary) || Array.isArray(rxSummary?.scripts));
        const rxList = Array.isArray(rxSummary) ? rxSummary : rxSummary.scripts;
        const mainRx = rxList.find((r) => r.id === 'rx-frontend-main');
        assert.ok(mainRx, 'Expected rx-frontend-main in L1 summary');
        assert.equal(mainRx.isHeavyFrontendHtml, true);
        assert.ok(mainRx.replaceStringChars > 40000);
    }

    // US-002 runtimeReadiness details
    const inspected = await insp.inspectCharacter('时雨不终-太阁立志.png');
    const rr = inspected.runtimeReadiness;
    assert.ok(rr, 'vanilla-st inspectCharacter must include runtimeReadiness');
    assert.equal(rr.cardProfile, 'heavy-frontend');
    assert.equal(rr.hasCharacterRegex, true);
    assert.equal(rr.hasHeavyFrontendRegex, true);
    assert.equal(rr.hasTavernHelperScripts, true);
    assert.equal(rr.regexAllowed, false);
    assert.equal(rr.tavernHelperInstalled, true);
    assert.equal(rr.tavernHelperEnabled, true);
    assert.equal(rr.tavernHelperRenderEnabled, true);
    assert.equal(rr.tavernHelperGlobalScriptsEnabled, true);
    assert.equal(rr.tavernHelperCharacterScriptAllowed, false);
    assert.equal(rr.tavernHelperPopupDismissed, true);
    assert.deepEqual(rr.inGroups, ['太阁群聊']);
    assert.ok(rr.blockingIssues.some((i) => i.code === 'TAVERN_HELPER_CHARACTER_SCRIPT_POPUP_DISMISSED'));
    assert.ok(rr.blockingIssues.some((i) => i.code === 'CHARACTER_REGEX_NOT_ALLOWED'));
    assert.ok(rr.blockingIssues.some((i) => i.code === 'CHARACTER_IN_GROUP_CHAT'));

    // L2 drill-down: regexId & scriptId (bounded) & fields (untruncated requested field)
    const rxDetail = await insp.inspectCharacter('时雨不终-太阁立志.png', { regexId: 'rx-frontend-main', maxChars: 4000 });
    assert.equal(rxDetail.script.id, 'rx-frontend-main');
    assert.equal(rxDetail.script.isHeavyFrontendHtml, true);
    assert.equal(rxDetail.truncated, true);
    assert.ok(JSON.stringify(rxDetail).length <= 6500);

    const rxByName = await insp.inspectCharacter('时雨不终-太阁立志.png', { regexId: '对话强调' });
    assert.equal(rxByName.script.id, 'rx-short-quote');
    assert.equal(rxByName.truncated, false);

    const scriptDetail = await insp.inspectCharacter('时雨不终-太阁立志.png', { scriptId: 'th-hud-1', maxChars: 4000 });
    assert.equal(scriptDetail.script.id, 'th-hud-1');
    assert.equal(scriptDetail.script.name, '太阁前端主控');
    assert.equal(scriptDetail.truncated, true);
    assert.ok(scriptDetail.script.content.includes('Heavy HUD script A'));

    const scriptByName = await insp.inspectCharacter('太阁元组版.png', { scriptId: '地图面板' });
    assert.equal(scriptByName.script.id, 'th-sub-3');
    assert.equal(scriptByName.script.folder, '辅助模块');

    const fieldExpanded = await insp.inspectCharacter('时雨不终-太阁立志.png', { fields: ['first_mes'] });
    assert.equal(fieldExpanded.card.first_mes, objectCard.first_mes);

    // extensionRegistry runtimeSummary for JS-Slash-Runner
    const extReg = await insp.extensionRegistry();
    const jsr = extReg.extensions.find((e) => e.name === 'third-party/JS-Slash-Runner');
    assert.ok(jsr.runtimeSummary, 'JS-Slash-Runner must include runtimeSummary');
    assert.equal(jsr.runtimeSummary.renderEnabled, true);
    assert.equal(jsr.runtimeSummary.globalScriptsEnabled, true);
    assert.equal(jsr.runtimeSummary.allowedCharacterCount, 1);
    assert.equal(jsr.runtimeSummary.popupedCharacterCount, 2);
    assert.equal(jsr.runtimeSummary.globalScriptCount, 1);

    // Graceful degradation when optional endpoints fail
    const minimalHttp = {
        async get() { throw new Error('discover not mocked'); },
        async post(route) {
            if (route === '/api/characters/get') return structuredClone(objectCard);
            throw new Error(`Not mocked: ${route}`);
        },
    };
    const degraded = await inspectCardRuntimeReadiness(minimalHttp, '时雨不终-太阁立志.png', objectCard);
    assert.equal(degraded.cardProfile, 'heavy-frontend');
    assert.equal(degraded.tavernHelperInstalled, null);
    assert.deepEqual(degraded.inGroups, []);
});

test('Stage 1 (3): st.extension.settings_update bounds echoed settings to <= 8000 chars', async () => {
    let settings = {
        extension_settings: {
            huge_ext: {
                existing: 'ok',
                giantBlob: 'G'.repeat(25000),
                items: Array.from({ length: 100 }, (_, i) => ({ id: i, text: 'I'.repeat(300) })),
            },
        },
    };
    const mockHttp = {
        async get() { return []; },
        async download() { return Buffer.alloc(0); },
        async post(route, body) {
            if (route === '/api/settings/get') return { settings: JSON.stringify(settings) };
            if (route === '/api/settings/save') {
                settings = structuredClone(body);
                return { result: 'ok' };
            }
            throw new Error(`Unexpected POST ${route}`);
        },
    };
    const extPlane = new StExtensionPersonaPlane(
        { userDataRoot: '/tmp', stRoot: '/tmp', gitTimeoutMs: 60000 },
        mockHttp,
    );
    const updated = await extPlane.updateExtensionSettings({
        extensionKey: 'huge_ext',
        patch: { mode: 'safe' },
        confirm: true,
    });
    assert.equal(updated.ok, true);
    assert.equal(updated.truncated, true);
    assert.ok(updated.totalChars > 25000);
    assert.ok(JSON.stringify(updated.settings).length <= 8200);
    assert.equal(updated.settings.mode, 'safe');
});

test('Stage 1 (4): unified .png omission resolution across all character endpoints, fast path, NOT_FOUND and AMBIGUOUS', async t => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'char-resolve-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));

    let allCalls = 0;
    const cards = new Map([
        ['时雨不终-太阁立志.png', {
            avatar: '时雨不终-太阁立志.png',
            name: '太阁立志',
            description: 'orig',
            data: { name: '太阁立志', description: 'orig', extensions: { regex_scripts: [{ id: 'r1', scriptName: 'Rule', findRegex: '/a/g', replaceString: 'b', disabled: false }] } },
        }],
        ['Twin_A.png', { avatar: 'Twin_A.png', name: 'Twin', data: { name: 'Twin', extensions: {} } }],
        ['Twin_B.png', { avatar: 'Twin_B.png', name: 'Twin', data: { name: 'Twin', extensions: {} } }],
    ]);
    let settings = { extension_settings: { character_allowed_regex: [] } };

    const mockHttp = {
        async get() { return []; },
        async download(route, body) {
            if (route === '/api/characters/export') {
                assert.equal(body.avatar_url, '时雨不终-太阁立志.png');
                return Buffer.from('{"ok":true}');
            }
            throw new Error(`Unexpected download ${route}`);
        },
        async post(route, body) {
            if (route === '/api/characters/all') {
                allCalls += 1;
                return [...cards.values()];
            }
            if (route === '/api/characters/get') {
                const found = cards.get(body.avatar_url);
                if (!found) {
                    const err = new Error('Unexpected HTML error page');
                    err.code = 'NORA_INVALID_RESPONSE';
                    throw err;
                }
                return structuredClone(found);
            }
            if (route === '/api/characters/chats') {
                assert.equal(body.avatar_url, '时雨不终-太阁立志.png');
                return [{ file_name: 'chat1.jsonl', mes: 'hello' }];
            }
            if (route === '/api/characters/merge-attributes') {
                assert.equal(body.avatar, '时雨不终-太阁立志.png');
                const cur = cards.get(body.avatar);
                cards.set(body.avatar, {
                    ...cur,
                    ...body,
                    data: {
                        ...cur.data,
                        ...(body.data || {}),
                        extensions: { ...cur.data.extensions, ...(body.data?.extensions || {}) },
                    },
                });
                return { ok: true };
            }
            if (route === '/api/settings/get') return { settings: JSON.stringify(settings) };
            if (route === '/api/settings/save') {
                settings = structuredClone(body);
                return { result: 'ok' };
            }
            if (route === '/api/groups/all') return [];
            throw new Error(`Unexpected POST ${route}`);
        },
    };

    // Fast path: exact .png makes ZERO /api/characters/all calls
    const fast = await fetchCharacterCard(mockHttp, '时雨不终-太阁立志.png');
    assert.equal(fast.avatar, '时雨不终-太阁立志.png');
    assert.equal(allCalls, 0, 'Exact .png fast path must make zero /api/characters/all calls');

    // Stem match without .png
    const byStem = await resolveCharacterAvatar(mockHttp, '时雨不终-太阁立志');
    assert.equal(byStem, '时雨不终-太阁立志.png');

    // Display name match
    const byName = await resolveCharacterAvatar(mockHttp, '太阁立志');
    assert.equal(byName, '时雨不终-太阁立志.png');

    // Case-insensitive .png fallback after direct lookup fails
    const byCasePng = await fetchCharacterCard(mockHttp, 'twin_a.png');
    assert.equal(byCasePng.avatar, 'Twin_A.png');

    // 0 matches -> NORA_CHARACTER_NOT_FOUND
    await assert.rejects(
        () => fetchCharacterCard(mockHttp, 'NonExistentCard'),
        (err) => err.code === 'NORA_CHARACTER_NOT_FOUND',
    );
    // Multiple matches -> NORA_CHARACTER_AMBIGUOUS with candidates
    await assert.rejects(
        () => fetchCharacterCard(mockHttp, 'Twin'),
        (err) => err.code === 'NORA_CHARACTER_AMBIGUOUS'
            && Array.isArray(err.details?.candidates)
            && err.details.candidates.includes('Twin_A.png')
            && err.details.candidates.includes('Twin_B.png'),
    );

    // Wired into inspection-plane, character-worldbook-plane, and presets-regex-qr-plane
    const insp = new StInspectionPlane(
        { baseUrl: 'http://127.0.0.1:8000', configPath: path.join(root, 'config.yaml'), mcpRoot: root, projectRoot: root, stRoot: root, runtimeMode: 'vanilla-st' },
        mockHttp,
    );
    const inspRes = await insp.inspectCharacter('时雨不终-太阁立志');
    assert.equal(inspRes.avatar, '时雨不终-太阁立志.png');

    const chatsRes = await insp.listCharacterChats({ avatar: '时雨不终-太阁立志' });
    assert.equal(chatsRes.avatar, '时雨不终-太阁立志.png');
    assert.equal(chatsRes.count, 1);

    const cw = new StCharacterWorldbookPlane({ stateRoot: root, userDataRoot: root, uploadRoot: root }, mockHttp);
    const updRes = await cw.updateCharacter({ avatar: '时雨不终-太阁立志', description: 'updated', confirm: true });
    assert.equal(updRes.avatar, '时雨不终-太阁立志.png');

    const expRes = await cw.exportCharacter({ avatar: '时雨不终-太阁立志', format: 'json', confirm: true });
    assert.equal(expRes.avatar, '时雨不终-太阁立志.png');

    const prq = new StPresetsRegexQrPlane({ stateRoot: root, userDataRoot: root }, mockHttp);
    const dryRes = await prq.manageRegex({ action: 'dry_run', scope: 'character', avatar: '时雨不终-太阁立志', sampleText: 'aaa' });
    assert.equal(dryRes.outputText, 'bbb');
    const toggleRes = await prq.setRegexEnabled({ scope: 'character', avatar: '时雨不终-太阁立志', id: 'r1', enabled: false, confirm: true });
    assert.equal(toggleRes.avatar, '时雨不终-太阁立志.png');
    assert.equal(toggleRes.enabled, false);
});

test('Stage 1 (5): MCP server.ts passes through L2 parameters for all 11 read-only tools', async t => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'mcp-11-l2-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const dataRoot = path.join(root, 'vanilla-st');
    const userDataRoot = path.join(dataRoot, 'default-user');
    const stRoot = path.join(root, 'st-app');
    const logsDir = path.join(root, 'logs');
    const configPath = path.join(root, 'vanilla-st-runtime', 'config.yaml');

    for (const dir of [
        path.join(userDataRoot, 'OpenAI Settings'),
        path.join(userDataRoot, 'User Avatars'),
        path.join(userDataRoot, 'themes'),
        stRoot,
        logsDir,
        path.dirname(configPath),
    ]) {
        await fs.mkdir(dir, { recursive: true });
    }
    await fs.writeFile(path.join(stRoot, 'package.json'), JSON.stringify({ name: 'sillytavern', version: '1.19.1' }));

    const heavyCard = buildHeavyFrontendCard();
    const longCss = '.box { color: red; }\n'.repeat(200);
    const longPersona = 'HERO_DESC_' + 'H'.repeat(1200);
    const wbEntries = {
        '0': { uid: 0, comment: 'Entry Zero', key: ['zero'], content: 'ZERO_' + 'Z'.repeat(800), disable: false },
        '7': { uid: 7, comment: 'Secret [InitVar]', key: ['tower'], content: 'EXACT_SEVEN_' + 'S'.repeat(900), disable: false },
    };
    const prompts = [
        { identifier: 'p0', name: 'P0', role: 'system', content: 'P0_' + 'A'.repeat(900) },
        { identifier: 'target_p', name: 'Target', role: 'system', content: 'TARGET_EXACT_' + 'T'.repeat(900) },
    ];
    await fs.writeFile(
        path.join(userDataRoot, 'OpenAI Settings', 'TestPreset.json'),
        JSON.stringify({ temperature: 0.8, prompts, prompt_order: [] }),
    );

    const settings = {
        power_user: {
            theme: 'Default',
            custom_css: longCss,
            personas: { 'p1.png': 'Hero', 'p2.png': 'Mage' },
            persona_descriptions: {
                'p1.png': { description: longPersona },
                'p2.png': { description: 'Short' },
            },
            default_persona: 'p1.png',
        },
        oai_settings: { preset_settings_openai: 'TestPreset' },
        extension_settings: {
            disabledExtensions: [],
            big_ext: { a: 'X'.repeat(3000), b: 'Y'.repeat(3000) },
            regex: [
                { id: 'rx-1', scriptName: 'First', findRegex: '/' + 'a'.repeat(500) + '/g', replaceString: 'R'.repeat(500), disabled: false, placement: [2] },
                { id: 'rx-2', scriptName: 'Second', findRegex: '/b/g', replaceString: 'c', disabled: false, placement: [2] },
            ],
            quickReplyV2: { isEnabled: true, config: { setList: [] } },
        },
    };
    const qrPresets = [
        { name: 'QR1', version: 2, qrList: [{ id: 1, label: 'Run', message: 'MSG1_' + 'Q'.repeat(800) }] },
        { name: 'QR2', version: 2, qrList: [{ id: 1, label: 'Two', message: 'MSG2' }] },
    ];
    const chats = Array.from({ length: 10 }, (_, i) => ({ file_name: `c${i}.jsonl`, mes: `m${i}` }));

    const readBody = (req) => new Promise((resolve) => {
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    });

    const srv = http.createServer(async (req, res) => {
        res.setHeader('content-type', 'application/json');
        if (req.url === '/version') { res.end(JSON.stringify({ pkgVersion: '1.19.1', gitBranch: 'release' })); return; }
        if (req.url === '/csrf-token') { res.end(JSON.stringify({ token: 'csrf-11' })); return; }
        if (req.url === '/api/extensions/discover') { res.end(JSON.stringify([{ name: 'third-party/JS-Slash-Runner' }])); return; }
        const raw = await readBody(req);
        const body = raw ? JSON.parse(raw) : {};
        if (req.url === '/api/settings/get') { res.end(JSON.stringify({ settings: JSON.stringify(settings), openai_setting_names: ['TestPreset'], quickReplyPresets: qrPresets })); return; }
        if (req.url === '/api/characters/get') { res.end(JSON.stringify(heavyCard)); return; }
        if (req.url === '/api/characters/all') { res.end(JSON.stringify([heavyCard])); return; }
        if (req.url === '/api/characters/chats') { res.end(JSON.stringify(chats)); return; }
        if (req.url === '/api/worldinfo/list') { res.end(JSON.stringify([{ file_id: 'Lore', name: 'Lore' }])); return; }
        if (req.url === '/api/worldinfo/get') { res.end(JSON.stringify({ entries: wbEntries })); return; }
        if (req.url === '/api/groups/all') { res.end(JSON.stringify([])); return; }
        res.statusCode = 404;
        res.end(JSON.stringify({ error: 'not found' }));
    });
    await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
    t.after(() => srv.close());
    const port = srv.address().port;
    await fs.writeFile(configPath, `port: ${port}\ndataRoot: ${JSON.stringify(dataRoot)}\nlisten: false\n`);

    const transport = new StdioClientTransport({
        command: process.execPath,
        args: [path.join(mcpRoot, 'dist', 'server.js')],
        env: {
            PATH: process.env.PATH || '',
            ST_MCP_MODE: 'operator',
            ST_MCP_RUNTIME_MODE: 'vanilla-st',
            ST_MCP_STATE_ROOT: root,
            ST_MCP_ST_ROOT: stRoot,
            ST_MCP_NATIVE_DATA_ROOT: dataRoot,
            ST_MCP_USER_DATA_ROOT: userDataRoot,
            ST_MCP_CONFIG_PATH: configPath,
            ST_MCP_BASE_URL: `http://127.0.0.1:${port}`,
            ST_MCP_LOG_DIRS: logsDir,
        },
        stderr: 'pipe',
    });
    const client = new Client({ name: 'l2-11-client', version: '0.1.0' });
    await client.connect(transport);
    t.after(() => client.close().catch(() => {}));

    const callJson = async (name, args) => {
        const res = await client.callTool({ name, arguments: args });
        assert.equal(res.isError === true, false, `Tool ${name} failed: ${res.content?.[0]?.text}`);
        return JSON.parse(res.content[0].text);
    };

    // 1. st.character.inspect (regexId + scriptId + fields)
    const cRx = await callJson('st.character.inspect', { avatar: '时雨不终-太阁立志', regexId: 'rx-short-quote' });
    assert.equal(cRx.script.id, 'rx-short-quote');
    const cSc = await callJson('st.character.inspect', { avatar: '时雨不终-太阁立志.png', scriptId: 'th-hud-1', maxChars: 2000 });
    assert.equal(cSc.script.id, 'th-hud-1');
    const cField = await callJson('st.character.inspect', { avatar: '时雨不终-太阁立志.png', fields: ['first_mes'] });
    assert.equal(cField.card.first_mes, heavyCard.first_mes);

    // 2. st.character.manage (action: chats, limit)
    const cChats = await callJson('st.character.manage', { action: 'chats', avatar: '时雨不终-太阁立志', limit: 3 });
    assert.equal(cChats.returnedCount, 3);
    assert.equal(cChats.truncated, true);

    // 3. st.worldbook.inspect (uid)
    const wbInsp = await callJson('st.worldbook.inspect', { book: 'Lore', uid: 7 });
    assert.equal(wbInsp.returnedEntryCount, 1);
    assert.equal(wbInsp.data.entries['7'].content, wbEntries['7'].content);

    // 4. st.worldbook.inspect (entriesOnly + uid)
    const wbEnt = await callJson('st.worldbook.inspect', { book: 'Lore', entriesOnly: true, uid: 7 });
    assert.equal(wbEnt.entries.length, 1);
    assert.equal(wbEnt.entries[0].content, wbEntries['7'].content);

    // 5. st.worldbook.settings (mvu_entries + maxContentChars)
    const mvuEnt = await callJson('st.worldbook.settings', { action: 'mvu_entries', book: 'Lore', includeContent: true, maxContentChars: 120 });
    assert.equal(mvuEnt.entries.length, 1);
    assert.ok(mvuEnt.entries[0].content.length <= 140);

    // 6. st.regex.registry (id)
    const rxReg = await callJson('st.regex.registry', { id: 'rx-1' });
    assert.equal(rxReg.scripts.length, 1);
    assert.equal(rxReg.scripts[0].findRegex.length, 503);

    // 7. st.quick_reply.manage (action: list, setName + full)
    const qrReg = await callJson('st.quick_reply.manage', { action: 'list', setName: 'QR1', full: true });
    assert.equal(qrReg.sets.length, 1);
    assert.equal(qrReg.sets[0].quickReplies[0].message, qrPresets[0].qrList[0].message);

    // 8. st.appearance.get (full)
    const appFull = await callJson('st.appearance.get', { full: true });
    assert.equal(appFull.truncated, false);
    assert.equal(appFull.appearance.custom_css, longCss);

    // 9. st.preset.inspect (identifier)
    const preInsp = await callJson('st.preset.inspect', { name: 'TestPreset', identifier: 'target_p' });
    assert.equal(preInsp.preset.prompts.length, 1);
    assert.equal(preInsp.preset.prompts[0].content, prompts[1].content);

    // 10. st.extension.manage (action: settings_get, maxChars + full)
    const extSmall = await callJson('st.extension.manage', { action: 'settings_get', extensionKey: 'big_ext', maxChars: 600 });
    assert.equal(extSmall.truncated, true);
    const extFull = await callJson('st.extension.manage', { action: 'settings_get', extensionKey: 'big_ext', full: true });
    assert.equal(extFull.truncated, false);

    // 11. st.user_persona.manage (action: list, avatarId)
    const pers = await callJson('st.user_persona.manage', { action: 'list', avatarId: 'p1.png' });
    assert.equal(pers.personas.length, 1);
    assert.equal(pers.personas[0].description, longPersona);
});

test('Stage 2 (6): US-003 st.card.preflight classifies cardProfile and st.character.import atomically allows regex + tavern_helper while preserving user-disabled global switches', async t => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'us003-import-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const uploadRoot = path.join(root, 'imports');
    await fs.mkdir(uploadRoot, { recursive: true });

    const heavyCard = buildHeavyFrontendCard({ avatar: '时雨不终-太阁立志.png', helperFormat: 'tuple' });
    const heavyPath = path.join(uploadRoot, 'taiko.json');
    await fs.writeFile(heavyPath, JSON.stringify(heavyCard), 'utf8');

    const parsedPreflight = await parseCardForPreflight(heavyPath);
    assert.equal(parsedPreflight.cardProfile, 'heavy-frontend');
    assert.equal(parsedPreflight.tavernHelperScriptCount, 3);
    assert.equal(parsedPreflight.heavyFrontendRegexCount, 1);

    let saveCalls = 0;
    let settings = {
        extension_settings: {
            disabledExtensions: [],
            character_allowed_regex: ['Existing.png'],
            tavern_helper: {
                render: { enabled: false, depth: 3 },
                script: {
                    enabled: { global: false, characters: ['Other.png'] },
                    popuped: { characters: ['Other.png'] },
                    scripts: [{ id: 'g-keep' }],
                },
            },
        },
    };
    const characters = [];
    const worldbooks = new Map();
    const mockHttp = {
        async get(route) {
            if (route === '/api/extensions/discover') return [{ name: 'third-party/JS-Slash-Runner' }];
            throw new Error(`Unexpected GET ${route}`);
        },
        async post(route, body) {
            if (route === '/api/characters/import') {
                characters.push(structuredClone(heavyCard));
                return { file_name: '时雨不终-太阁立志' };
            }
            if (route === '/api/characters/all') return structuredClone(characters);
            if (route === '/api/characters/get') return structuredClone(characters[0] || null);
            if (route === '/api/characters/merge-attributes') {
                if (characters[0] && body.data) {
                    characters[0].data = {
                        ...characters[0].data,
                        ...body.data,
                        extensions: {
                            ...(characters[0].data?.extensions || {}),
                            ...(body.data.extensions || {}),
                        },
                    };
                }
                return 'OK';
            }
            if (route === '/api/worldinfo/list') {
                return [...worldbooks.keys()].map((name) => ({ file_id: name, name, extensions: {} }));
            }
            if (route === '/api/worldinfo/get') {
                return structuredClone(worldbooks.get(body.name) || { entries: {} });
            }
            if (route === '/api/worldinfo/edit') {
                worldbooks.set(body.name, structuredClone(body.data));
                return { ok: true };
            }
            if (route === '/api/settings/get') return { settings: JSON.stringify(settings) };
            if (route === '/api/settings/save') {
                saveCalls += 1;
                settings = structuredClone(body);
                return { result: 'ok' };
            }
            throw new Error(`Unexpected POST ${route}`);
        },
    };

    const vanilla = new VanillaStControlPlane(
        { stateRoot: root, stRoot: root, userDataRoot: root, uploadRoot, gitTimeoutMs: 60000 },
        mockHttp,
    );

    const preflightRes = await vanilla.preflightCard(heavyPath);
    assert.equal(preflightRes.cardProfile, 'heavy-frontend');
    assert.equal(preflightRes.tavernHelperScriptCount, 3);
    assert.equal(preflightRes.heavyFrontendRegexCount, 1);

    const importRes = await vanilla.importCharacter({ filePath: heavyPath, confirm: true });
    assert.equal(importRes.ok, true);
    assert.equal(importRes.cardProfile, 'heavy-frontend');
    assert.equal(importRes.regexAllowed, true);
    assert.equal(importRes.tavernHelperScriptAllowed, true);
    assert.equal(importRes.tavernHelperRenderEnabled, false, 'Must NOT overwrite user-disabled render.enabled');
    assert.equal(importRes.tavernHelperGlobalScriptsEnabled, false, 'Must NOT overwrite user-disabled script.enabled.global');
    assert.equal(saveCalls, 1, 'st.character.import must perform a single atomic settings save');
    assert.deepEqual(settings.extension_settings.character_allowed_regex, ['Existing.png', '时雨不终-太阁立志.png']);
    assert.deepEqual(settings.extension_settings.tavern_helper.script.enabled.characters, ['Other.png', '时雨不终-太阁立志.png']);
    assert.deepEqual(settings.extension_settings.tavern_helper.script.popuped.characters, ['Other.png', '时雨不终-太阁立志.png']);
    assert.equal(settings.extension_settings.tavern_helper.render.enabled, false);
    assert.equal(settings.extension_settings.tavern_helper.script.enabled.global, false);
});

test('Stage 2 (7): US-003 st.character.manage(action: enable_card_runtime, confirm: true) authorizes manually imported / popup-dismissed cards', async t => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'us003-enable-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));

    const heavyCard = buildHeavyFrontendCard({ avatar: '时雨不终-太阁立志.png', helperFormat: 'object' });
    let settings = {
        extension_settings: {
            disabledExtensions: [],
            character_allowed_regex: [],
            tavern_helper: {
                script: {
                    enabled: { characters: [] },
                    popuped: { characters: ['时雨不终-太阁立志.png'] },
                },
            },
        },
    };
    const mockHttp = {
        async get(route) {
            if (route === '/api/extensions/discover') return [{ name: 'third-party/JS-Slash-Runner' }];
            throw new Error(`Unexpected GET ${route}`);
        },
        async download() { return Buffer.alloc(0); },
        async post(route, body) {
            if (route === '/api/characters/all') return [structuredClone(heavyCard)];
            if (route === '/api/characters/get') return structuredClone(heavyCard);
            if (route === '/api/settings/get') return { settings: JSON.stringify(settings) };
            if (route === '/api/settings/save') {
                settings = structuredClone(body);
                return { result: 'ok' };
            }
            if (route === '/api/groups/all') return [];
            throw new Error(`Unexpected POST ${route}`);
        },
    };

    const cw = new StCharacterWorldbookPlane({ stateRoot: root, userDataRoot: root, uploadRoot: root }, mockHttp);

    // Works without confirm in 3.0 operator mode, with omitted .png, and returns updated runtimeReadiness + reloadRequired: true
    const enabled = await cw.manageCharacter({ action: 'enable_card_runtime', avatar: '时雨不终-太阁立志' });
    assert.equal(enabled.ok, true);
    assert.equal(enabled.action, 'enable_card_runtime');
    assert.equal(enabled.avatar, '时雨不终-太阁立志.png');
    assert.equal(enabled.reloadRequired, true);
    assert.equal(enabled.regexAllowed, true);
    assert.equal(enabled.tavernHelperScriptAllowed, true);
    assert.equal(enabled.runtimeReadiness.regexAllowed, true);
    assert.equal(enabled.runtimeReadiness.tavernHelperCharacterScriptAllowed, true);
    assert.equal(enabled.runtimeReadiness.tavernHelperPopupDismissed, false);
    assert.equal(enabled.runtimeReadiness.blockingIssues.length, 0);
});

test('Stage 2 (8): US-004 zero-bypass heavy-frontend regex write gate blocks destructive edits across all 4 paths with zero snapshots/writes', async t => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'us004-gate-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));

    const initialCard = buildHeavyFrontendCard({ avatar: '时雨不终-太阁立志.png', helperFormat: 'object' });
    const cards = new Map([['时雨不终-太阁立志.png', structuredClone(initialCard)]]);
    let settings = {
        extension_settings: {
            disabledExtensions: [],
            character_allowed_regex: ['时雨不终-太阁立志.png'],
            tavern_helper: {
                script: { enabled: { characters: [] }, popuped: { characters: ['时雨不终-太阁立志.png'] } },
            },
        },
    };
    let mergeCalls = 0;

    const mockHttp = {
        async get(route) {
            if (route === '/api/extensions/discover') return [{ name: 'third-party/JS-Slash-Runner' }];
            throw new Error(`Unexpected GET ${route}`);
        },
        async download() { return Buffer.alloc(0); },
        async post(route, body) {
            if (route === '/api/characters/all') return [...cards.values()];
            if (route === '/api/characters/get') return structuredClone(cards.get(body.avatar_url) || null);
            if (route === '/api/characters/merge-attributes') {
                mergeCalls += 1;
                const cur = cards.get(body.avatar);
                cards.set(body.avatar, {
                    ...cur,
                    ...body,
                    data: {
                        ...cur.data,
                        ...(body.data || {}),
                        extensions: { ...cur.data.extensions, ...(body.data?.extensions || {}) },
                    },
                });
                return { ok: true };
            }
            if (route === '/api/settings/get') return { settings: JSON.stringify(settings) };
            if (route === '/api/settings/save') {
                settings = structuredClone(body);
                return { result: 'ok' };
            }
            if (route === '/api/groups/all') return [];
            throw new Error(`Unexpected POST ${route}`);
        },
    };

    const prq = new StPresetsRegexQrPlane({ stateRoot: root, userDataRoot: root }, mockHttp);
    const cw = new StCharacterWorldbookPlane({ stateRoot: root, userDataRoot: root, uploadRoot: root }, mockHttp);

    // 1) st.regex.set_enabled(enabled: false) blocked
    await assert.rejects(
        () => prq.setRegexEnabled({ scope: 'character', avatar: '时雨不终-太阁立志.png', id: 'rx-frontend-main', enabled: false, confirm: true }),
        (err) => err.code === 'HEAVY_FRONTEND_REGEX_PROTECTED'
            && err.details.protectedScripts[0].reason === 'disabled'
            && err.details.runtimeReadiness?.cardProfile === 'heavy-frontend',
    );
    // 2) st.regex.delete blocked
    await assert.rejects(
        () => prq.deleteRegex({ scope: 'character', avatar: '时雨不终-太阁立志.png', id: 'rx-frontend-main', confirm: true }),
        (err) => err.code === 'HEAVY_FRONTEND_REGEX_PROTECTED' && err.details.protectedScripts[0].reason === 'deleted',
    );
    // 3a) st.regex.upsert disabling heavy-frontend script blocked
    await assert.rejects(
        () => prq.upsertRegex({
            scope: 'character',
            avatar: '时雨不终-太阁立志.png',
            id: 'rx-frontend-main',
            scriptName: '前端',
            findRegex: '/<status>([\\s\\S]*?)<\\/status>/g',
            replaceString: initialCard.data.extensions.regex_scripts[0].replaceString,
            disabled: true,
            confirm: true,
        }),
        (err) => err.code === 'HEAVY_FRONTEND_REGEX_PROTECTED' && err.details.protectedScripts[0].reason === 'disabled',
    );
    // 3b) st.regex.upsert gutting replaceString to simple text blocked
    await assert.rejects(
        () => prq.upsertRegex({
            scope: 'character',
            avatar: '时雨不终-太阁立志.png',
            id: 'rx-frontend-main',
            scriptName: '前端',
            findRegex: '/<status>([\\s\\S]*?)<\\/status>/g',
            replaceString: '<div>simplified</div>',
            disabled: false,
            confirm: true,
        }),
        (err) => err.code === 'HEAVY_FRONTEND_REGEX_PROTECTED'
            && err.details.protectedScripts[0].reason === 'replaced_with_non_heavy_frontend',
    );
    // 4) st.character.update({ extensions: { regex_scripts: [...] } }) bypass attempt blocked
    await assert.rejects(
        () => cw.updateCharacter({
            avatar: '时雨不终-太阁立志.png',
            extensions: { regex_scripts: [{ id: 'rx-short-quote', scriptName: '对话强调', findRegex: '/a/g', replaceString: 'b', disabled: false }] },
            confirm: true,
        }),
        (err) => err.code === 'HEAVY_FRONTEND_REGEX_PROTECTED'
            && err.details.protectedScripts[0].reason === 'deleted'
            && err.details.runtimeReadiness?.cardProfile === 'heavy-frontend',
    );

    // Zero writes and ZERO pre-edit snapshots must exist after all 5 rejected attempts!
    assert.equal(mergeCalls, 0, 'Rejected destructive regex attempts must execute zero writes');
    const snapExists = await fs.access(path.join(root, 'st-pre-edit-snapshots')).then(() => true, () => false);
    assert.equal(snapExists, false, 'Rejected destructive regex attempts must create zero pre-edit snapshots');

    // Ordinary short regex toggle/delete works without allowDisableHeavyFrontend
    const shortToggle = await prq.setRegexEnabled({
        scope: 'character',
        avatar: '时雨不终-太阁立志.png',
        id: 'rx-short-quote',
        enabled: false,
        confirm: true,
    });
    assert.equal(shortToggle.ok, true);
    assert.equal(shortToggle.enabled, false);

    // Explicit allowDisableHeavyFrontend: true + confirm: true succeeds and creates preEditSnapshot
    const explicitDisable = await prq.setRegexEnabled({
        scope: 'character',
        avatar: '时雨不终-太阁立志.png',
        id: 'rx-frontend-main',
        enabled: false,
        allowDisableHeavyFrontend: true,
        confirm: true,
    });
    assert.equal(explicitDisable.ok, true);
    assert.equal(explicitDisable.enabled, false);
    assert.ok(explicitDisable.preEditSnapshot?.path);
});

test('Stage 2 (9): MCP stdio server.ts wires enable_card_runtime and allowDisableHeavyFrontend across write tools', async t => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'mcp-stage2-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const dataRoot = path.join(root, 'vanilla-st');
    const userDataRoot = path.join(dataRoot, 'default-user');
    const stRoot = path.join(root, 'st-app');
    const logsDir = path.join(root, 'logs');
    const configPath = path.join(root, 'vanilla-st-runtime', 'config.yaml');
    for (const dir of [userDataRoot, stRoot, logsDir, path.dirname(configPath)]) {
        await fs.mkdir(dir, { recursive: true });
    }
    await fs.writeFile(path.join(stRoot, 'package.json'), JSON.stringify({ name: 'sillytavern', version: '1.19.1' }));

    const heavyCard = buildHeavyFrontendCard({ avatar: '时雨不终-太阁立志.png', helperFormat: 'object' });
    const cards = new Map([['时雨不终-太阁立志.png', structuredClone(heavyCard)]]);
    let settings = {
        extension_settings: {
            disabledExtensions: [],
            character_allowed_regex: [],
            tavern_helper: { script: { enabled: { characters: [] }, popuped: { characters: [] } } },
        },
    };
    const readBody = (req) => new Promise((resolve) => {
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    });

    const srv = http.createServer(async (req, res) => {
        res.setHeader('content-type', 'application/json');
        if (req.url === '/version') { res.end(JSON.stringify({ pkgVersion: '1.19.1', gitBranch: 'release' })); return; }
        if (req.url === '/csrf-token') { res.end(JSON.stringify({ token: 'csrf-s2' })); return; }
        if (req.url === '/api/extensions/discover') { res.end(JSON.stringify([{ name: 'third-party/JS-Slash-Runner' }])); return; }
        const raw = await readBody(req);
        const body = raw ? JSON.parse(raw) : {};
        if (req.url === '/api/settings/get') { res.end(JSON.stringify({ settings: JSON.stringify(settings) })); return; }
        if (req.url === '/api/settings/save') { settings = body; res.end(JSON.stringify({ result: 'ok' })); return; }
        if (req.url === '/api/characters/all') { res.end(JSON.stringify([...cards.values()])); return; }
        if (req.url === '/api/characters/get') { res.end(JSON.stringify(cards.get(body.avatar_url) || null)); return; }
        if (req.url === '/api/characters/merge-attributes') {
            const cur = cards.get(body.avatar);
            cards.set(body.avatar, {
                ...cur,
                ...body,
                data: { ...cur.data, ...(body.data || {}), extensions: { ...cur.data.extensions, ...(body.data?.extensions || {}) } },
            });
            res.end(JSON.stringify({ ok: true }));
            return;
        }
        if (req.url === '/api/groups/all') { res.end(JSON.stringify([])); return; }
        res.statusCode = 404;
        res.end(JSON.stringify({ error: 'not found' }));
    });
    await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
    t.after(() => srv.close());
    const port = srv.address().port;
    await fs.writeFile(configPath, `port: ${port}\ndataRoot: ${JSON.stringify(dataRoot)}\nlisten: false\n`);

    const transport = new StdioClientTransport({
        command: process.execPath,
        args: [path.join(mcpRoot, 'dist', 'server.js')],
        env: {
            PATH: process.env.PATH || '',
            ST_MCP_MODE: 'operator',
            ST_MCP_RUNTIME_MODE: 'vanilla-st',
            ST_MCP_STATE_ROOT: root,
            ST_MCP_ST_ROOT: stRoot,
            ST_MCP_NATIVE_DATA_ROOT: dataRoot,
            ST_MCP_USER_DATA_ROOT: userDataRoot,
            ST_MCP_CONFIG_PATH: configPath,
            ST_MCP_BASE_URL: `http://127.0.0.1:${port}`,
            ST_MCP_LOG_DIRS: logsDir,
        },
        stderr: 'pipe',
    });
    const client = new Client({ name: 'stage2-client', version: '0.1.0' });
    await client.connect(transport);
    t.after(() => client.close().catch(() => {}));

    const callTool = async (name, args) => {
        const res = await client.callTool({ name, arguments: args });
        return { isError: res.isError === true, data: JSON.parse(res.content[0].text) };
    };

    // 1. st.character.manage enable_card_runtime
    const enableRes = await callTool('st.character.manage', {
        action: 'enable_card_runtime',
        avatar: '时雨不终-太阁立志',
        confirm: true,
    });
    assert.equal(enableRes.isError, false, JSON.stringify(enableRes.data));
    assert.equal(enableRes.data.reloadRequired, true);
    assert.equal(enableRes.data.runtimeReadiness.tavernHelperCharacterScriptAllowed, true);

    // 2. st.regex.manage(set_enabled) blocked without allowDisableHeavyFrontend, allowed with it
    const blocked = await callTool('st.regex.manage', {
        action: 'set_enabled',
        scope: 'character',
        avatar: '时雨不终-太阁立志.png',
        id: 'rx-frontend-main',
        enabled: false,
    });
    assert.equal(blocked.isError, true);
    assert.equal(blocked.data.code, 'HEAVY_FRONTEND_REGEX_PROTECTED');

    const allowed = await callTool('st.regex.manage', {
        action: 'set_enabled',
        scope: 'character',
        avatar: '时雨不终-太阁立志.png',
        id: 'rx-frontend-main',
        enabled: false,
        allowDisableHeavyFrontend: true,
    });
    assert.equal(allowed.isError, false, JSON.stringify(allowed.data));
    assert.equal(allowed.data.enabled, false);
});

test('Bugfix (1): st.character.import handles ST 1.19.1 lazyLoadCharacters shallow:true cards and preserves user-disabled global switches', async t => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'lazy-shallow-import-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const uploadRoot = path.join(root, 'imports');
    await fs.mkdir(uploadRoot, { recursive: true });

    const heavyCard = buildHeavyFrontendCard({ avatar: 'Heavy.png', name: 'Heavy', helperFormat: 'object' });
    const heavyPath = path.join(uploadRoot, 'Heavy.json');
    await fs.writeFile(heavyPath, JSON.stringify(heavyCard), 'utf8');

    const shallowEntry = {
        shallow: true,
        avatar: 'Heavy.png',
        name: 'Heavy',
        data: {
            name: 'Heavy',
            extensions: { fav: false, world: 'HeavyBook' },
        },
    };

    // Subcase A: shallow:true with /api/characters/get returning full card
    {
        let saveCalls = 0;
        let getCardCalls = 0;
        let settings = {
            extension_settings: {
                disabledExtensions: [],
                character_allowed_regex: ['Existing.png'],
                tavern_helper: {
                    render: { enabled: false, depth: 4 },
                    script: {
                        enabled: { global: false, characters: ['Other.png'] },
                        popuped: { characters: ['Other.png'] },
                        scripts: [{ id: 'g-preserve' }],
                    },
                },
            },
        };
        const worldbooks = new Map();
        const mockHttp = {
            async get(route) {
                if (route === '/api/extensions/discover') return [{ name: 'third-party/JS-Slash-Runner' }];
                throw new Error(`Unexpected GET ${route}`);
            },
            async post(route, body) {
                if (route === '/api/characters/import') return { file_name: 'Heavy' };
                if (route === '/api/characters/all') return [structuredClone(shallowEntry)];
                if (route === '/api/characters/get') {
                    getCardCalls += 1;
                    assert.equal(body.avatar_url, 'Heavy.png');
                    return structuredClone(heavyCard);
                }
                if (route === '/api/characters/merge-attributes') return 'OK';
                if (route === '/api/worldinfo/list') {
                    return [...worldbooks.keys()].map((name) => ({ file_id: name, name, extensions: {} }));
                }
                if (route === '/api/worldinfo/get') {
                    return structuredClone(worldbooks.get(body.name) || { entries: {} });
                }
                if (route === '/api/worldinfo/edit') {
                    worldbooks.set(body.name, structuredClone(body.data));
                    return { ok: true };
                }
                if (route === '/api/settings/get') return { settings: JSON.stringify(settings) };
                if (route === '/api/settings/save') {
                    saveCalls += 1;
                    settings = structuredClone(body);
                    return { result: 'ok' };
                }
                throw new Error(`Unexpected POST ${route}`);
            },
        };

        const vanilla = new VanillaStControlPlane(
            { stateRoot: root, stRoot: root, userDataRoot: root, uploadRoot, gitTimeoutMs: 60000 },
            mockHttp,
        );
        const res = await vanilla.importCharacter({ filePath: heavyPath, confirm: true });
        assert.equal(res.ok, true);
        assert.equal(res.avatar, 'Heavy.png');
        assert.equal(res.cardProfile, 'heavy-frontend');
        assert.equal(res.regexAllowed, true);
        assert.equal(res.tavernHelperScriptAllowed, true);
        assert.equal(res.tavernHelperRenderEnabled, false, 'Must preserve user-disabled render.enabled');
        assert.equal(res.tavernHelperGlobalScriptsEnabled, false, 'Must preserve user-disabled script.enabled.global');
        assert.equal(saveCalls, 1, 'Must perform single atomic settings save');
        assert.equal(getCardCalls, 1, 'Must fetch full character card when shallow:true');
        assert.deepEqual(settings.extension_settings.character_allowed_regex, ['Existing.png', 'Heavy.png']);
        assert.deepEqual(settings.extension_settings.tavern_helper.script.enabled.characters, ['Other.png', 'Heavy.png']);
        assert.deepEqual(settings.extension_settings.tavern_helper.script.popuped.characters, ['Other.png', 'Heavy.png']);
        assert.equal(settings.extension_settings.tavern_helper.render.enabled, false);
        assert.equal(settings.extension_settings.tavern_helper.script.enabled.global, false);
    }

    // Subcase B: shallow:true when /api/characters/get endpoint is missing (graceful fallback to local parseCardForPreflight)
    {
        let saveCalls = 0;
        let settings = {
            extension_settings: {
                character_allowed_regex: [],
                tavern_helper: {
                    script: { enabled: { characters: [] }, popuped: { characters: [] } },
                },
            },
        };
        const worldbooks = new Map();
        const mockHttp = {
            async get() { return []; },
            async post(route, body) {
                if (route === '/api/characters/import') return { file_name: 'Heavy' };
                if (route === '/api/characters/all') return [structuredClone(shallowEntry)];
                if (route === '/api/characters/merge-attributes') return 'OK';
                if (route === '/api/worldinfo/list') {
                    return [...worldbooks.keys()].map((name) => ({ file_id: name, name, extensions: {} }));
                }
                if (route === '/api/worldinfo/get') {
                    return structuredClone(worldbooks.get(body.name) || { entries: {} });
                }
                if (route === '/api/worldinfo/edit') {
                    worldbooks.set(body.name, structuredClone(body.data));
                    return { ok: true };
                }
                if (route === '/api/settings/get') return { settings: JSON.stringify(settings) };
                if (route === '/api/settings/save') {
                    saveCalls += 1;
                    settings = structuredClone(body);
                    return { result: 'ok' };
                }
                throw new Error(`Endpoint unavailable: ${route}`);
            },
        };

        const vanilla = new VanillaStControlPlane(
            { stateRoot: root, stRoot: root, userDataRoot: root, uploadRoot, gitTimeoutMs: 60000 },
            mockHttp,
        );
        const res = await vanilla.importCharacter({ filePath: heavyPath, confirm: true });
        assert.equal(res.cardProfile, 'heavy-frontend');
        assert.equal(res.regexAllowed, true);
        assert.equal(res.tavernHelperScriptAllowed, true);
        assert.equal(saveCalls, 1);
    }

    // Subcase C: stripped card without shallow:true flag (no /api/characters/get call, resolved via local preflight)
    {
        let getCardCalls = 0;
        let settings = {
            extension_settings: {
                character_allowed_regex: [],
                tavern_helper: {
                    script: { enabled: { characters: [] }, popuped: { characters: [] } },
                },
            },
        };
        const worldbooks = new Map();
        const mockHttp = {
            async get() { return []; },
            async post(route, body) {
                if (route === '/api/characters/import') return { file_name: 'Heavy' };
                if (route === '/api/characters/all') {
                    return [{
                        avatar: 'Heavy.png',
                        name: 'Heavy',
                        data: { name: 'Heavy', extensions: { fav: false, world: 'HeavyBook' } },
                    }];
                }
                if (route === '/api/characters/get') {
                    getCardCalls += 1;
                    return structuredClone(heavyCard);
                }
                if (route === '/api/characters/merge-attributes') return 'OK';
                if (route === '/api/worldinfo/list') {
                    return [...worldbooks.keys()].map((name) => ({ file_id: name, name, extensions: {} }));
                }
                if (route === '/api/worldinfo/get') {
                    return structuredClone(worldbooks.get(body.name) || { entries: {} });
                }
                if (route === '/api/worldinfo/edit') {
                    worldbooks.set(body.name, structuredClone(body.data));
                    return { ok: true };
                }
                if (route === '/api/settings/get') return { settings: JSON.stringify(settings) };
                if (route === '/api/settings/save') {
                    settings = structuredClone(body);
                    return { result: 'ok' };
                }
                throw new Error(`Unexpected POST ${route}`);
            },
        };
        const vanilla = new VanillaStControlPlane(
            { stateRoot: root, stRoot: root, userDataRoot: root, uploadRoot, gitTimeoutMs: 60000 },
            mockHttp,
        );
        const res = await vanilla.importCharacter({ filePath: heavyPath, confirm: true });
        assert.equal(res.cardProfile, 'heavy-frontend');
        assert.equal(res.regexAllowed, true);
        assert.equal(res.tavernHelperScriptAllowed, true);
        assert.equal(getCardCalls, 0, 'Non-shallow card with valid local preflight should make zero extra /api/characters/get calls');
    }
});

test('Bugfix (2): inspectCardRuntimeReadiness emits deterministic CHARACTER_IN_GROUP_CHAT for both heavy-frontend and plain character-regex cards', async () => {
    const heavyCard = buildHeavyFrontendCard({ avatar: 'HeavyGroup.png', name: 'HeavyGroup' });
    const simpleRegexCard = {
        avatar: 'SimpleRegex.png',
        name: 'SimpleRegex',
        data: {
            name: 'SimpleRegex',
            extensions: {
                regex_scripts: [
                    {
                        id: 'rx-simple',
                        scriptName: 'Dialogue Quote',
                        findRegex: '/「(.*?)」/g',
                        replaceString: '<em>$1</em>',
                        placement: [2],
                        disabled: false,
                    },
                ],
            },
        },
    };
    const standardCard = {
        avatar: 'PlainCard.png',
        name: 'PlainCard',
        data: { name: 'PlainCard', extensions: {} },
    };

    const settings = {
        extension_settings: {
            disabledExtensions: [],
            character_allowed_regex: ['HeavyGroup.png', 'SimpleRegex.png'],
            tavern_helper: {
                script: {
                    enabled: { characters: ['HeavyGroup.png'] },
                    popuped: { characters: ['HeavyGroup.png'] },
                },
            },
        },
    };

    const mockHttp = {
        async get(route) {
            if (route === '/api/extensions/discover') return [{ name: 'third-party/JS-Slash-Runner' }];
            throw new Error(`Unexpected GET ${route}`);
        },
        async post(route) {
            if (route === '/api/settings/get') return { settings: JSON.stringify(settings) };
            if (route === '/api/groups/all') {
                return [
                    {
                        id: 'grp-1',
                        name: '冒险小队',
                        members: ['HeavyGroup.png', 'SimpleRegex.png', 'PlainCard.png'],
                    },
                ];
            }
            throw new Error(`Unexpected POST ${route}`);
        },
    };

    // Heavy-frontend card in group chat
    const heavyReadiness = await inspectCardRuntimeReadiness(mockHttp, 'HeavyGroup.png', heavyCard);
    const heavyGroupIssue = heavyReadiness.blockingIssues.find((i) => i.code === 'CHARACTER_IN_GROUP_CHAT');
    assert.ok(heavyGroupIssue, 'Heavy-frontend card in group chat must emit CHARACTER_IN_GROUP_CHAT');
    assert.equal(heavyGroupIssue.message.includes('can interfere'), false, 'Must replace vague "can interfere" wording');
    assert.match(heavyGroupIssue.message, /do not execute/i);
    assert.match(heavyGroupIssue.message, /1-on-1|single/i);
    assert.match(heavyGroupIssue.message, /do not inspect .*source code|source code/i);

    // Plain character-regex card (non-heavy-frontend) in group chat
    const simpleReadiness = await inspectCardRuntimeReadiness(mockHttp, 'SimpleRegex.png', simpleRegexCard);
    assert.equal(simpleReadiness.cardProfile, 'regex');
    assert.equal(simpleReadiness.hasCharacterRegex, true);
    assert.equal(simpleReadiness.hasHeavyFrontendRegex, false);
    assert.equal(simpleReadiness.hasTavernHelperScripts, false);
    const simpleGroupIssue = simpleReadiness.blockingIssues.find((i) => i.code === 'CHARACTER_IN_GROUP_CHAT');
    assert.ok(simpleGroupIssue, 'Plain character-regex card in group chat must also emit CHARACTER_IN_GROUP_CHAT');
    assert.match(simpleGroupIssue.message, /冒险小队/);
    assert.match(simpleGroupIssue.message, /do not execute/i);
    assert.match(simpleGroupIssue.message, /1-on-1|single/i);

    // Standard card (no character regex or tavern_helper) in group chat should NOT emit CHARACTER_IN_GROUP_CHAT
    const plainReadiness = await inspectCardRuntimeReadiness(mockHttp, 'PlainCard.png', standardCard);
    assert.equal(plainReadiness.cardProfile, 'standard');
    assert.equal(plainReadiness.blockingIssues.some((i) => i.code === 'CHARACTER_IN_GROUP_CHAT'), false);
});
