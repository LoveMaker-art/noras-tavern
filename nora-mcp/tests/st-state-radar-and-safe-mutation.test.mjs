import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

import { StAdvancedModulesPlane } from '../dist/st/advanced-modules-plane.js';
import { StInspectionPlane } from '../dist/st/inspection-plane.js';
import { StCharacterWorldbookPlane } from '../dist/st/character-worldbook-plane.js';
import { StChatGroupBgConnPlane } from '../dist/st/chat-group-bg-conn-plane.js';
import { recordToolAudit } from '../dist/st/audit-log.js';
import { buildAuthoredCardPng } from '../dist/st/card-authoring.js';

const mcpRoot = fileURLToPath(new URL('..', import.meta.url));

function makeHeavyFrontendReplaceString(marker = 'HeavyPanelWidget') {
    return `<!doctype html><html><body><div class="${marker}">${'<span>panel</span>'.repeat(180)}</div><script>console.log("${marker}")</script></body></html>`;
}

async function createRadarFixture(t) {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-radar-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));

    const userDataRoot = path.join(root, 'default-user');
    const uploadRoot = path.join(root, 'imports');
    const configPath = path.join(root, 'config.yaml');
    const outsideDir = path.join(root, 'outside-secret');

    for (const dir of [
        path.join(userDataRoot, 'characters'),
        path.join(userDataRoot, 'chats', '探店卡'),
        path.join(userDataRoot, 'OpenAI Settings'),
        path.join(userDataRoot, 'worlds'),
        path.join(userDataRoot, 'themes'),
        path.join(userDataRoot, 'QuickReplies'),
        uploadRoot,
        outsideDir,
    ]) {
        await fs.mkdir(dir, { recursive: true });
    }

    // 1. Credential files that MUST NEVER be read or matched
    await fs.writeFile(
        path.join(userDataRoot, 'secrets.json'),
        JSON.stringify({ api_key_openai: 'sk-secret-12345', custom_token: 'ST创意工坊-secret-never-hit' }),
        'utf8',
    );
    await fs.writeFile(
        path.join(userDataRoot, 'vanilla-st-default-api.json'),
        JSON.stringify({ apiKey: 'sk-cloud-default-99999', label: 'ST创意工坊-cloud-secret' }),
        'utf8',
    );

    // 2. Character 1: 2D tuple tavern_helper + heavy frontend regex + secret variable
    const bigScriptContent = `// ST创意工坊主程序\nconst label = "右上角ST创意工坊";\n${'/* pad */\n'.repeat(4000)}`;
    const tupleCardV2 = {
        spec: 'chara_card_v2',
        spec_version: '2.0',
        data: {
            name: '探店卡',
            description: '城市夜游美食探店设定。',
            personality: '热情',
            scenario: '夜市街头',
            first_mes: '今晚去哪家店？',
            mes_example: '',
            creator_notes: '自带工坊控制按钮',
            system_prompt: '',
            post_history_instructions: '',
            alternate_greetings: ['霓虹初上'],
            tags: ['探店'],
            extensions: {
                depth_prompt: { prompt: '保持第一人称探店节奏', depth: 2, role: 'system' },
                customMeta: { badgeLabel: '夜宵徽章' },
                tavern_helper: [
                    ['scripts', [
                        {
                            type: 'script',
                            value: {
                                id: 'th-workshop-01',
                                name: 'ST创意工坊',
                                enabled: true,
                                content: bigScriptContent,
                            },
                        },
                    ]],
                    ['variables', {
                        workshopTheme: '暖金灯笼',
                        subApi: { apiKey: 'sk-hidden-card-secret-777' },
                    }],
                ],
                regex_scripts: [
                    {
                        id: 'rx-heavy-01',
                        scriptName: '霓虹仪表盘前端',
                        findRegex: '/<StatusData>[\\s\\S]*?<\\/StatusData>/gi',
                        replaceString: makeHeavyFrontendReplaceString('NeonDashboardUI'),
                        disabled: false,
                    },
                    {
                        id: 'rx-light-02',
                        scriptName: '轻量清理正则',
                        findRegex: '/foo/g',
                        replaceString: 'bar',
                        disabled: false,
                    },
                ],
            },
        },
    };
    const tuplePng = buildAuthoredCardPng(tupleCardV2);
    await fs.writeFile(path.join(userDataRoot, 'characters', '探店卡.png'), tuplePng);

    // 3. Character 2: object tavern_helper
    const objCardV2 = {
        spec: 'chara_card_v2',
        spec_version: '2.0',
        data: {
            name: '星舰导航员',
            description: '深空巡航记录员',
            personality: '冷静',
            scenario: '星舰舰桥',
            first_mes: '跃迁引擎就绪。',
            mes_example: '',
            creator_notes: '',
            system_prompt: '',
            post_history_instructions: '',
            alternate_greetings: [],
            tags: ['科幻'],
            extensions: {
                tavern_helper: {
                    scripts: [
                        {
                            id: 'th-map-02',
                            name: '星图悬浮窗',
                            enabled: false,
                            content: 'const hud = "星图坐标浮窗";',
                        },
                    ],
                    variables: { sectorName: '猎户旋臂' },
                },
            },
        },
    };
    const objPng = buildAuthoredCardPng(objCardV2);
    await fs.writeFile(path.join(userDataRoot, 'characters', '星舰导航员.png'), objPng);

    // Out-of-bounds symlink inside characters/ MUST be ignored
    await fs.writeFile(path.join(outsideDir, 'escaped.png'), objPng);
    await fs.symlink(path.join(outsideDir, 'escaped.png'), path.join(userDataRoot, 'characters', 'symlink-escape.png'));

    // 4. Settings (with sensitive fields that must be stripped before matching)
    const settings = {
        main_api: 'openai',
        oai_settings: {
            preset_settings_openai: 'PetalsV7',
            openai_model: 'deepseek-chat',
            api_key_openai: 'sk-settings-secret-888',
        },
        power_user: {
            theme: 'Nora Warm',
            custom_css: '/* 悬浮球样式 */ .floating-orb-btn { opacity: 0.9; }',
        },
        extension_settings: {
            disabledExtensions: ['third-party/disabled-ext'],
            character_allowed_regex: ['探店卡.png'],
            preset_allowed_regex: { openai: ['PetalsV7'] },
            tavern_helper: {
                render: { enabled: true },
                script: {
                    enabled: {
                        global: true,
                        characters: ['探店卡.png'],
                        presets: ['PetalsV7'],
                    },
                    popuped: { characters: ['探店卡.png'] },
                    scripts: [
                        { id: 'global-th-1', name: '全局悬浮时钟', enabled: true, content: 'console.log("global clock")' },
                    ],
                },
            },
            regex: [
                { id: 'g-rx-1', scriptName: '全局清理规则', findRegex: '/abc/g', replaceString: 'xyz', disabled: false },
            ],
        },
    };
    await fs.writeFile(path.join(userDataRoot, 'settings.json'), JSON.stringify(settings, null, 2), 'utf8');

    // 5. Presets (active PetalsV7 + secondary BackupPreset)
    await fs.writeFile(
        path.join(userDataRoot, 'OpenAI Settings', 'PetalsV7.json'),
        JSON.stringify({
            prompts: [
                { identifier: 'main', name: '主系统提示', content: '使用花瓣预设文风增强叙事。' },
            ],
            extensions: {
                SPreset: { presetTag: '花瓣扩展槽' },
                regex_scripts: [
                    { id: 'p-rx-1', scriptName: '预设思绪折叠', findRegex: '/<think>/g', replaceString: '', disabled: false },
                ],
                tavern_helper: {
                    scripts: [
                        { id: 'p-th-1', name: '预设快捷键栏', enabled: true, content: 'console.log("预设栏")' },
                    ],
                },
            },
        }),
        'utf8',
    );
    await fs.writeFile(
        path.join(userDataRoot, 'OpenAI Settings', 'OtherPreset.json'),
        JSON.stringify({
            prompts: [{ identifier: 'alt', name: '备用块', content: '使用花瓣预设备用模板。' }],
        }),
        'utf8',
    );

    // 6. Worldbooks (long content to test <= 160 preview anti-spoiler cap)
    const longSpoiler = `${'前情提要铺垫。'.repeat(40)}秘密暗号黑玫瑰就在这里出现${'后续剧透细节非常长。'.repeat(40)}`;
    await fs.writeFile(
        path.join(userDataRoot, 'worlds', '夜城档案.json'),
        JSON.stringify({
            entries: {
                '0': {
                    uid: 0,
                    comment: '黑玫瑰酒馆档案',
                    key: ['黑玫瑰', '暗号'],
                    content: longSpoiler,
                    disable: false,
                },
            },
        }),
        'utf8',
    );
    await fs.writeFile(path.join(outsideDir, 'escaped-world.json'), JSON.stringify({ entries: { '0': { comment: '黑玫瑰逃逸', content: '黑玫瑰逃逸' } } }));
    await fs.symlink(path.join(outsideDir, 'escaped-world.json'), path.join(userDataRoot, 'worlds', 'escape.json'));

    // 7. Themes & QuickReplies
    await fs.writeFile(
        path.join(userDataRoot, 'themes', 'AmberNight.json'),
        JSON.stringify({ name: 'AmberNight', custom_css: '.amber-glow-header { color: #ffaa44; }' }),
        'utf8',
    );
    await fs.writeFile(
        path.join(userDataRoot, 'QuickReplies', '日常快捷.json'),
        JSON.stringify({
            name: '日常快捷',
            qrList: [
                { id: 1, label: '总结前文', title: '一键总结', message: '/echo 请帮我总结剧情' },
            ],
        }),
        'utf8',
    );

    // 8. config.yaml
    await fs.writeFile(
        configPath,
        [
            'port: 8000',
            'dataRoot: ./data',
            'basicAuthUser:',
            '  password: ConfigSecretPassword999',
            'cookieSecret: sk-cookie-secret-555',
            'performance:',
            '  memoryCacheCapacity: 256mb',
            'extensions:',
            '  enabled: true',
        ].join('\n') + '\n',
        'utf8',
    );

    const http = {
        async get(route) {
            if (route === '/api/extensions/discover') {
                return [
                    { name: 'third-party/JS-Slash-Runner', display_name: 'JS-Slash-Runner 酒馆助手' },
                    { name: 'third-party/custom-radar-plugin', display_name: '星辰雷达插件' },
                ];
            }
            throw new Error(`Unexpected GET ${route}`);
        },
        async post(route) {
            if (route === '/api/settings/get') {
                return { settings: JSON.stringify(settings) };
            }
            throw new Error(`Unexpected POST ${route}`);
        },
        async download(route) {
            throw new Error(`Unexpected download ${route}`);
        },
    };

    return { root, userDataRoot, uploadRoot, configPath, http, settings };
}

test('US-001: st.config.inspect(query) searches all 6 planes, decodes PNG tuple/object tavern_helper scripts, caps previews, and excludes all secrets & symlinks', async (t) => {
    const fx = await createRadarFixture(t);
    const plane = new StAdvancedModulesPlane(
        { stateRoot: fx.root, userDataRoot: fx.userDataRoot, uploadRoot: fx.uploadRoot, configPath: fx.configPath },
        fx.http,
    );

    // 1. Default mode without query remains unchanged config.yaml diagnostic
    const cfgOnly = await plane.inspectStConfig({});
    assert.equal(cfgOnly.ok, true);
    assert.notEqual(cfgOnly.mode, 'state-search');
    assert.equal(cfgOnly.highlights.port, 8000);

    // 2. Plane 1: PNG 2D tuple tavern_helper script hit
    const scriptSearch = await plane.inspectStConfig({ query: '创意工坊' });
    assert.equal(scriptSearch.ok, true);
    assert.equal(scriptSearch.readOnly, true);
    assert.equal(scriptSearch.secretsExcluded, true);
    assert.equal(scriptSearch.mode, 'state-search');
    assert.equal(scriptSearch.query, '创意工坊');
    assert.deepEqual(scriptSearch.searchedPlanes, [
        'character',
        'settings',
        'preset',
        'worldbook',
        'extensions_themes_qr',
        'config',
    ]);
    const tupleHit = scriptSearch.matches.find((m) => m.plane === 'character_script' && m.scriptId === 'th-workshop-01');
    assert.ok(tupleHit, `Expected character_script match for ST创意工坊: ${JSON.stringify(scriptSearch.matches)}`);
    assert.equal(tupleHit.owner, '探店卡.png');
    assert.equal(tupleHit.characterName, '探店卡');
    assert.equal(tupleHit.scriptName, 'ST创意工坊');
    assert.equal(tupleHit.enabled, true);
    assert.equal(tupleHit.suggestedTool, 'st.character.update');
    assert.ok(typeof tupleHit.jsonPath === 'string' && tupleHit.jsonPath.includes('tavern_helper'));
    assert.ok(typeof tupleHit.preview === 'string' && tupleHit.preview.length > 0 && tupleHit.preview.length <= 160);
    // Must NEVER hit secrets.json or vanilla-st-default-api.json
    assert.equal(JSON.stringify(scriptSearch).includes('secret-never-hit'), false);
    assert.equal(JSON.stringify(scriptSearch).includes('cloud-secret'), false);

    // 3. Plane 1: PNG object tavern_helper script + character_regex (heavy frontend)
    const objScriptSearch = await plane.inspectStConfig({ query: '星图悬浮窗' });
    const objHit = objScriptSearch.matches.find((m) => m.plane === 'character_script' && m.scriptId === 'th-map-02');
    assert.ok(objHit, `Expected object tavern_helper script hit: ${JSON.stringify(objScriptSearch.matches)}`);
    assert.equal(objHit.owner, '星舰导航员.png');
    assert.equal(objHit.enabled, false);
    // Symlink card must NOT appear
    assert.equal(objScriptSearch.matches.some((m) => m.owner === 'symlink-escape.png'), false);

    const regexSearch = await plane.inspectStConfig({ query: 'NeonDashboardUI' });
    const rxHit = regexSearch.matches.find((m) => m.plane === 'character_regex' && m.regexId === 'rx-heavy-01');
    assert.ok(rxHit, `Expected character_regex hit: ${JSON.stringify(regexSearch.matches)}`);
    assert.equal(rxHit.owner, '探店卡.png');
    assert.equal(rxHit.scriptName, '霓虹仪表盘前端');
    assert.equal(rxHit.disabled, false);
    assert.equal(rxHit.isHeavyFrontend, true);
    assert.equal(rxHit.suggestedTool, 'st.character.update');

    // 4. Plane 2: settings (power_user.custom_css)
    const settingsSearch = await plane.inspectStConfig({ query: 'floating-orb-btn' });
    assert.ok(settingsSearch.matches.some((m) => m.plane === 'settings'), JSON.stringify(settingsSearch.matches));

    // 5. Plane 3: preset (active preset prioritized first)
    const presetSearch = await plane.inspectStConfig({ query: '花瓣预设' });
    const presetHits = presetSearch.matches.filter((m) => m.plane === 'preset');
    assert.ok(presetHits.length >= 2, JSON.stringify(presetHits));
    assert.equal(presetHits[0].owner, 'PetalsV7', 'Active preset must be prioritized first');
    assert.equal(presetHits[0].suggestedTool, 'st.preset.save');

    // 6. Plane 4: worldbook (bounded <= 160 preview, symlink skipped)
    const wbSearch = await plane.inspectStConfig({ query: '黑玫瑰' });
    const wbHits = wbSearch.matches.filter((m) => m.plane === 'worldbook');
    assert.ok(wbHits.length >= 1, JSON.stringify(wbHits));
    assert.equal(wbHits[0].owner, '夜城档案');
    assert.equal(wbHits[0].suggestedTool, 'st.worldbook.entry');
    assert.ok(wbHits[0].preview.length <= 160, `Worldbook preview must be <= 160 chars, got ${wbHits[0].preview.length}`);
    assert.equal(wbHits.some((m) => m.owner === 'escape'), false, 'Symlink worldbook must be skipped');

    // 7. Plane 5: extensions, themes, quick replies
    const extSearch = await plane.inspectStConfig({ query: '星辰雷达插件' });
    assert.ok(extSearch.matches.some((m) => m.plane === 'extensions_themes_qr'), JSON.stringify(extSearch.matches));
    const themeSearch = await plane.inspectStConfig({ query: 'amber-glow-header' });
    assert.ok(themeSearch.matches.some((m) => m.plane === 'extensions_themes_qr'), JSON.stringify(themeSearch.matches));
    const qrSearch = await plane.inspectStConfig({ query: '总结前文' });
    assert.ok(qrSearch.matches.some((m) => m.plane === 'extensions_themes_qr'), JSON.stringify(qrSearch.matches));

    // 8. Plane 6: config.yaml
    const cfgSearch = await plane.inspectStConfig({ query: '256mb' });
    assert.ok(cfgSearch.matches.some((m) => m.plane === 'config'), JSON.stringify(cfgSearch.matches));

    // 9. Zero secret matching across ALL planes (secrets.json, default api, settings, card variables, config.yaml)
    for (const secretNeedle of ['sk-secret', 'sk-cloud-default', 'sk-hidden-card-secret', 'sk-settings-secret', 'ConfigSecretPassword999', 'sk-cookie-secret']) {
        const res = await plane.inspectStConfig({ query: secretNeedle });
        assert.equal(res.totalMatches, 0, `Secret needle '${secretNeedle}' must return 0 matches, got ${JSON.stringify(res.matches)}`);
        assert.deepEqual(res.matches, []);
    }

    // 10. maxMatches truncation
    const capped = await plane.inspectStConfig({ query: 'a', maxMatches: 2 });
    assert.ok(capped.matches.length <= 2);
    if (capped.totalMatches > 2) {
        assert.equal(capped.truncated, true);
    }
});

test('US-001: st.extension.registry returns bounded 3-layer scriptCarriers while preserving all existing fields', async (t) => {
    const fx = await createRadarFixture(t);
    const inspection = new StInspectionPlane(
        {
            baseUrl: 'http://127.0.0.1:8000',
            configPath: fx.configPath,
            mcpRoot,
            projectRoot: fx.root,
            stRoot: fx.root,
            userDataRoot: fx.userDataRoot,
        },
        fx.http,
    );

    const reg = await inspection.extensionRegistry();
    // Existing fields preserved
    assert.ok(Array.isArray(reg.extensions));
    assert.equal(reg.controlTool, 'st.extension.manage');
    assert.ok(Array.isArray(reg.disabledExtensions));

    // New scriptCarriers 3-layer overview
    assert.ok(reg.scriptCarriers && typeof reg.scriptCarriers === 'object', 'scriptCarriers must be returned');
    assert.ok(Array.isArray(reg.scriptCarriers.globalScripts));
    assert.ok(
        reg.scriptCarriers.globalScripts.some((s) => s.id === 'global-th-1' && s.name === '全局悬浮时钟' && s.enabled === true),
        JSON.stringify(reg.scriptCarriers.globalScripts),
    );
    assert.equal(reg.scriptCarriers.activePresetScripts.presetName, 'PetalsV7');
    assert.ok(
        reg.scriptCarriers.activePresetScripts.scripts.some((s) => s.id === 'p-th-1' && s.name === '预设快捷键栏'),
        JSON.stringify(reg.scriptCarriers.activePresetScripts),
    );
    assert.ok(
        reg.scriptCarriers.activePresetScripts.activeRegexNames.includes('预设思绪折叠'),
        JSON.stringify(reg.scriptCarriers.activePresetScripts),
    );
    assert.ok(Array.isArray(reg.scriptCarriers.characterCarriers));
    const tupleCarrier = reg.scriptCarriers.characterCarriers.find((c) => c.avatar === '探店卡.png');
    assert.ok(tupleCarrier, JSON.stringify(reg.scriptCarriers.characterCarriers));
    assert.equal(tupleCarrier.characterName, '探店卡');
    assert.equal(tupleCarrier.isAuthorized, true);
    assert.deepEqual(tupleCarrier.scripts, [{ id: 'th-workshop-01', name: 'ST创意工坊', enabled: true, buttonEnabled: false, buttons: [] }]);
    assert.deepEqual(tupleCarrier.activeRegexNames, ['霓虹仪表盘前端', '轻量清理正则']);

    const objCarrier = reg.scriptCarriers.characterCarriers.find((c) => c.avatar === '星舰导航员.png');
    assert.ok(objCarrier, JSON.stringify(reg.scriptCarriers.characterCarriers));
    assert.equal(objCarrier.isAuthorized, false);
    assert.deepEqual(objCarrier.scripts, [{ id: 'th-map-02', name: '星图悬浮窗', enabled: false, buttonEnabled: false, buttons: [] }]);
    assert.equal(typeof reg.scriptCarriers.mutationHint, 'string');
    assert.ok(reg.scriptCarriers.mutationHint.includes('st.character.update'));
});

test('US-002: st.character.update supports lossless tuple/object characterScriptPatch, guarded characterRegexPatch, safe extensions merge, and chat bookmark preservation/auto-heal', async (t) => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-char-patch-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const userDataRoot = path.join(root, 'default-user');
    const uploadRoot = path.join(root, 'imports');
    const chatDirTuple = path.join(userDataRoot, 'chats', '探店卡');
    const chatDirObj = path.join(userDataRoot, 'chats', '星舰导航员');
    await fs.mkdir(chatDirTuple, { recursive: true });
    await fs.mkdir(chatDirObj, { recursive: true });
    await fs.mkdir(uploadRoot, { recursive: true });

    // Seed chats for 探店卡: existing valid 300-turn chat
    const bigChatLines = [
        JSON.stringify({ user_name: 'Player', character_name: '探店卡' }),
        ...Array.from({ length: 300 }, (_, i) => JSON.stringify({ name: i % 2 === 0 ? '探店卡' : 'Player', is_user: i % 2 === 1, mes: `第${i + 1}楼` })),
    ].join('\n') + '\n';
    await fs.writeFile(path.join(chatDirTuple, '2026-12-24@10h.jsonl'), bigChatLines, 'utf8');

    // Seed chats for 星舰导航员: two chats (10 lines vs 1 line), while card.chat is broken/empty
    const richChatLines = [
        JSON.stringify({ user_name: 'Player', character_name: '星舰导航员' }),
        ...Array.from({ length: 10 }, (_, i) => JSON.stringify({ name: '星舰导航员', is_user: false, mes: `日志${i}` })),
    ].join('\n') + '\n';
    const emptyGreetingLines = [
        JSON.stringify({ user_name: 'Player', character_name: '星舰导航员' }),
        JSON.stringify({ name: '星舰导航员', is_user: false, mes: '新开场' }),
    ].join('\n') + '\n';
    await fs.writeFile(path.join(chatDirObj, '2026-12-20@09h.jsonl'), richChatLines, 'utf8');
    await fs.writeFile(path.join(chatDirObj, '2026-12-25@18h.jsonl'), emptyGreetingLines, 'utf8');

    const longScriptBody = `// 49KB script\n${'const x = 1;\n'.repeat(3800)}`;
    const mergeBodies = [];
    const characters = new Map([
        ['探店卡.png', {
            avatar: '探店卡.png',
            name: '探店卡',
            chat: '2026-12-24@10h',
            data: {
                name: '探店卡',
                extensions: {
                    customBag: { keepSibling: 'preserved-val', toggleMe: false },
                    tavern_helper: [
                        ['scripts', [
                            {
                                type: 'script',
                                value: {
                                    id: 'th-workshop-01',
                                    name: 'ST创意工坊',
                                    enabled: true,
                                    content: longScriptBody,
                                },
                            },
                        ]],
                        ['variables', { affection: 88, note: '必须无损保留' }],
                    ],
                    regex_scripts: [
                        {
                            id: 'rx-heavy-01',
                            scriptName: '霓虹仪表盘前端',
                            findRegex: '/<StatusData>/g',
                            replaceString: makeHeavyFrontendReplaceString('Neon'),
                            disabled: false,
                        },
                        {
                            id: 'rx-light-02',
                            scriptName: '轻量清理正则',
                            findRegex: '/foo/g',
                            replaceString: 'bar',
                            disabled: false,
                        },
                    ],
                },
            },
        }],
        ['星舰导航员.png', {
            avatar: '星舰导航员.png',
            name: '星舰导航员',
            chat: '', // missing chat bookmark -> must auto-heal to richest chat
            data: {
                name: '星舰导航员',
                extensions: {
                    tavern_helper: {
                        scripts: [
                            { id: 'th-map-02', name: '星图悬浮窗', enabled: false, content: 'const starMap = true;' },
                        ],
                        variables: { fuel: 95 },
                    },
                },
            },
        }],
    ]);

    const settings = {
        extension_settings: {
            character_allowed_regex: ['探店卡.png'],
            tavern_helper: { render: { enabled: true }, script: { enabled: { global: true, characters: ['探店卡.png'] } } },
        },
    };

    const http = {
        async get(route) {
            if (route === '/api/extensions/discover') return [{ name: 'third-party/JS-Slash-Runner' }];
            throw new Error(`Unexpected GET ${route}`);
        },
        async post(route, body) {
            if (route === '/api/characters/get') return structuredClone(characters.get(body.avatar_url) || null);
            if (route === '/api/characters/all') return [...characters.values()].map((c) => structuredClone(c));
            if (route === '/api/settings/get') return { settings: JSON.stringify(settings) };
            if (route === '/api/groups/all') return [];
            if (route === '/api/characters/merge-attributes') {
                mergeBodies.push(structuredClone(body));
                const cur = structuredClone(characters.get(body.avatar));
                const next = {
                    ...cur,
                    ...body,
                    data: {
                        ...(cur.data || {}),
                        ...(body.data || {}),
                        extensions: {
                            ...((cur.data && cur.data.extensions) || {}),
                            ...((body.data && body.data.extensions) || {}),
                        },
                    },
                };
                characters.set(body.avatar, next);
                return { ok: true, text: 'OK' };
            }
            throw new Error(`Unexpected POST ${route}`);
        },
        async download() { throw new Error('Unexpected download'); },
    };

    const plane = new StCharacterWorldbookPlane({ stateRoot: root, userDataRoot, uploadRoot }, http);

    // 1. Missing script throws NORA_CHARACTER_SCRIPT_NOT_FOUND before write
    await assert.rejects(
        plane.updateCharacter({
            avatar: '探店卡.png',
            characterScriptPatch: [{ name: '不存在的脚本', enabled: false }],
        }),
        (err) => {
            assert.equal(err.code, 'NORA_CHARACTER_SCRIPT_NOT_FOUND');
            assert.ok(Array.isArray(err.details?.availableScripts));
            assert.equal(err.details.availableScripts[0].name, 'ST创意工坊');
            return true;
        },
    );
    assert.equal(mergeBodies.length, 0, 'Failed patch must not write');

    // 2. Toggle 2D tuple script disabled + safe extensions merge -> preserves tuple, 49KB content, variables, sibling extension key, and chat bookmark
    const tupleUpdate = await plane.updateCharacter({
        avatar: '探店卡.png',
        characterScriptPatch: [{ name: 'ST创意工坊', enabled: false }],
        extensions: { customBag: { toggleMe: true } },
    });
    assert.equal(tupleUpdate.ok, true);
    assert.equal(tupleUpdate.reloadRequired, true);
    assert.equal(tupleUpdate.preservedChat, '2026-12-24@10h');
    assert.deepEqual(tupleUpdate.characterScriptChanges, [
        { id: 'th-workshop-01', name: 'ST创意工坊', beforeEnabled: true, afterEnabled: false },
    ]);
    assert.equal(mergeBodies[0].chat, '2026-12-24@10h', 'merge-attributes must explicitly carry preserved chat bookmark');

    const storedTupleCard = characters.get('探店卡.png');
    assert.equal(storedTupleCard.chat, '2026-12-24@10h');
    assert.ok(Array.isArray(storedTupleCard.data.extensions.tavern_helper), 'Must preserve 2D tuple array structure');
    assert.equal(storedTupleCard.data.extensions.tavern_helper[0][1][0].value.enabled, false);
    assert.equal(storedTupleCard.data.extensions.tavern_helper[0][1][0].value.content, longScriptBody);
    assert.deepEqual(storedTupleCard.data.extensions.tavern_helper[1][1], { affection: 88, note: '必须无损保留' });
    assert.deepEqual(storedTupleCard.data.extensions.customBag, { keepSibling: 'preserved-val', toggleMe: true });

    // 3. Toggle object tavern_helper script + auto-heal missing chat bookmark to richest chat (10 msgs > 1 msg)
    const objUpdate = await plane.updateCharacter({
        avatar: '星舰导航员.png',
        characterScriptPatch: [{ id: 'th-map-02', enabled: true }],
    });
    assert.equal(objUpdate.ok, true);
    assert.equal(objUpdate.preservedChat, '2026-12-20@09h');
    const storedObjCard = characters.get('星舰导航员.png');
    assert.equal(storedObjCard.chat, '2026-12-20@09h');
    assert.equal(Array.isArray(storedObjCard.data.extensions.tavern_helper), false);
    assert.equal(storedObjCard.data.extensions.tavern_helper.scripts[0].enabled, true);
    assert.equal(storedObjCard.data.extensions.tavern_helper.scripts[0].content, 'const starMap = true;');
    assert.deepEqual(storedObjCard.data.extensions.tavern_helper.variables, { fuel: 95 });

    // 4. characterRegexPatch: miss throws NORA_CHARACTER_REGEX_NOT_FOUND
    await assert.rejects(
        plane.updateCharacter({
            avatar: '探店卡.png',
            characterRegexPatch: [{ scriptName: '不存在的正则', disabled: true }],
        }),
        (err) => {
            assert.equal(err.code, 'NORA_CHARACTER_REGEX_NOT_FOUND');
            assert.ok(Array.isArray(err.details?.availableRegex));
            return true;
        },
    );

    // 5. characterRegexPatch: disabling heavy frontend regex without allowDisableHeavyFrontend throws HEAVY_FRONTEND_REGEX_PROTECTED
    await assert.rejects(
        plane.updateCharacter({
            avatar: '探店卡.png',
            characterRegexPatch: [{ scriptName: '霓虹仪表盘前端', disabled: true }],
        }),
        { code: 'HEAVY_FRONTEND_REGEX_PROTECTED' },
    );

    // 6. characterRegexPatch: disabling light regex works without override; heavy works with allowDisableHeavyFrontend: true
    const lightRxUpdate = await plane.updateCharacter({
        avatar: '探店卡.png',
        characterRegexPatch: [{ id: 'rx-light-02', disabled: true }],
    });
    assert.equal(lightRxUpdate.ok, true);
    assert.equal(lightRxUpdate.characterRegexChanges[0].afterDisabled, true);

    const heavyRxUpdate = await plane.updateCharacter({
        avatar: '探店卡.png',
        characterRegexPatch: [{ id: 'rx-heavy-01', disabled: true }],
        allowDisableHeavyFrontend: true,
    });
    assert.equal(heavyRxUpdate.ok, true);
    assert.equal(heavyRxUpdate.characterRegexChanges[0].afterDisabled, true);
    assert.equal(characters.get('探店卡.png').data.extensions.regex_scripts[0].disabled, true);
});

test('US-002: st.chat.manage(action="switch") auto-picks richest chat or switches to explicit chatFile, takes preEditSnapshot, and is blocked in read-only mode', async (t) => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-chat-switch-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const userDataRoot = path.join(root, 'default-user');
    const uploadRoot = path.join(root, 'imports');
    const charChatsDir = path.join(userDataRoot, 'chats', 'Alice');
    await fs.mkdir(charChatsDir, { recursive: true });
    await fs.mkdir(uploadRoot, { recursive: true });

    const makeChat = (msgCount) => [
        JSON.stringify({ user_name: 'Player', character_name: 'Alice' }),
        ...Array.from({ length: msgCount }, (_, i) => JSON.stringify({ name: 'Alice', is_user: false, mes: `msg ${i}` })),
    ].join('\n') + '\n';

    await fs.writeFile(path.join(charChatsDir, 'old-rich.jsonl'), makeChat(120), 'utf8');
    await fs.writeFile(path.join(charChatsDir, 'new-blank.jsonl'), makeChat(1), 'utf8');
    await fs.writeFile(path.join(charChatsDir, 'alt-branch.jsonl'), makeChat(40), 'utf8');

    const card = { avatar: 'Alice.png', name: 'Alice', chat: 'new-blank', data: { name: 'Alice' } };
    const http = {
        async get() { throw new Error('Unexpected GET'); },
        async post(route, body) {
            if (route === '/api/characters/get') return structuredClone(card);
            if (route === '/api/characters/all') return [structuredClone(card)];
            if (route === '/api/characters/merge-attributes') {
                card.chat = body.chat;
                return { ok: true, text: 'OK' };
            }
            throw new Error(`Unexpected POST ${route}`);
        },
        async download() { throw new Error('Unexpected download'); },
    };

    const plane = new StChatGroupBgConnPlane({ stateRoot: root, userDataRoot, uploadRoot }, http);

    // 1. Auto-select richest chat when chatFile omitted
    const autoSwitched = await plane.manageChat({ action: 'switch', avatar: 'Alice.png' });
    assert.equal(autoSwitched.ok, true);
    assert.equal(autoSwitched.saved, true);
    assert.equal(autoSwitched.verified, true);
    assert.equal(autoSwitched.reloadRequired, true);
    assert.equal(autoSwitched.action, 'switch');
    assert.equal(autoSwitched.avatar, 'Alice.png');
    assert.equal(autoSwitched.previousChat, 'new-blank');
    assert.equal(autoSwitched.activeChat, 'old-rich');
    assert.equal(autoSwitched.chatFile, 'old-rich.jsonl');
    assert.equal(autoSwitched.messageCount, 120);
    assert.ok(autoSwitched.preEditSnapshot && autoSwitched.preEditSnapshot.path);
    assert.equal(autoSwitched.preEditSnapshot.operation, 'st.chat.manage:switch');
    assert.equal(card.chat, 'old-rich');

    // 1b. Tie-break on equal message counts picks newest mtimeMs
    const tieOlderPath = path.join(charChatsDir, 'tie-a.jsonl');
    const tieNewerPath = path.join(charChatsDir, 'tie-b.jsonl');
    await fs.writeFile(tieOlderPath, makeChat(150), 'utf8');
    await fs.writeFile(tieNewerPath, makeChat(150), 'utf8');
    const nowSec = Math.floor(Date.now() / 1000);
    await fs.utimes(tieOlderPath, nowSec - 120, nowSec - 120);
    await fs.utimes(tieNewerPath, nowSec + 60, nowSec + 60);
    const tieSwitched = await plane.manageChat({ action: 'switch', avatar: 'Alice.png' });
    assert.equal(tieSwitched.activeChat, 'tie-b');
    assert.equal(tieSwitched.messageCount, 150);

    // 2. Explicit chatFile without .jsonl suffix
    const explicitSwitched = await plane.manageChat({ action: 'switch', avatar: 'Alice', chatFile: 'alt-branch' });
    assert.equal(explicitSwitched.ok, true);
    assert.equal(explicitSwitched.previousChat, 'tie-b');
    assert.equal(explicitSwitched.activeChat, 'alt-branch');
    assert.equal(explicitSwitched.chatFile, 'alt-branch.jsonl');
    assert.equal(explicitSwitched.messageCount, 40);
    assert.equal(card.chat, 'alt-branch');

    // 3. Missing chat throws NORA_CHAT_NOT_FOUND
    await assert.rejects(
        plane.manageChat({ action: 'switch', avatar: 'Alice.png', chatFile: 'does-not-exist' }),
        { code: 'NORA_CHAT_NOT_FOUND' },
    );

    // 4. Read-only stdio policy hard-rejects switch
    const stRoot = path.join(root, 'st-app');
    const configPath = path.join(root, 'config.yaml');
    await fs.mkdir(stRoot, { recursive: true });
    await fs.writeFile(path.join(stRoot, 'package.json'), JSON.stringify({ name: 'sillytavern', version: '1.20.1' }));
    await fs.writeFile(configPath, `port: 8000\ndataRoot: ${JSON.stringify(root)}\n`);

    const transport = new StdioClientTransport({
        command: process.execPath,
        args: [path.join(mcpRoot, 'dist', 'server.js')],
        env: {
            PATH: process.env.PATH || '',
            ST_MCP_MODE: 'read-only',
            ST_MCP_STATE_ROOT: root,
            ST_MCP_ST_ROOT: stRoot,
            ST_MCP_USER_DATA_ROOT: userDataRoot,
            ST_MCP_CONFIG_PATH: configPath,
            ST_MCP_BASE_URL: 'http://127.0.0.1:8000',
        },
        stderr: 'pipe',
    });
    const client = new Client({ name: 'ro-switch-test', version: '0.1.0' });
    await client.connect(transport);
    t.after(() => client.close().catch(() => {}));

    const roRes = await client.callTool({
        name: 'st.chat.manage',
        arguments: { action: 'switch', avatar: 'Alice.png' },
    });
    assert.equal(roRes.isError, true);
    const parsedRo = JSON.parse(roRes.content[0].text);
    assert.equal(parsedRo.code, 'NORA_READ_ONLY_DENIED');
});

test('US-002: audit-log tracks stateSearchCount, slowToolCallCount, totalToolErrorCount, expanded configHelp counters, and advances mcp-reload-rev on update/switch', async (t) => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-audit-radar-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const logsDir = path.join(root, 'logs');
    await fs.mkdir(logsDir, { recursive: true });
    const cfg = { stateRoot: root, logDirs: [logsDir] };

    await recordToolAudit(cfg, {
        ts: '2026-12-25T18:00:00.000Z',
        tool: 'st.config.inspect',
        action: 'state_search',
        ok: true,
        durationMs: 120,
        reloadRequired: false,
        errorCode: null,
    });
    await recordToolAudit(cfg, {
        ts: '2026-12-25T18:00:01.000Z',
        tool: 'st.character.update',
        ok: true,
        durationMs: 5200,
        reloadRequired: true,
        errorCode: null,
    });
    await recordToolAudit(cfg, {
        ts: '2026-12-25T18:00:02.000Z',
        tool: 'st.chat.manage',
        action: 'switch',
        ok: true,
        durationMs: 80,
        reloadRequired: true,
        errorCode: null,
    });
    await recordToolAudit(cfg, {
        ts: '2026-12-25T18:00:03.000Z',
        tool: 'st.extension.manage',
        action: 'set_enabled',
        ok: false,
        durationMs: 6000,
        reloadRequired: false,
        errorCode: 'NORA_EXTENSION_FAILED',
    });
    await recordToolAudit(cfg, {
        ts: '2026-12-25T18:00:04.000Z',
        tool: 'st.preset.save',
        ok: true,
        durationMs: 40,
        reloadRequired: true,
        errorCode: null,
    });
    await recordToolAudit(cfg, {
        ts: '2026-12-25T18:00:05.000Z',
        tool: 'st.preset.manage',
        action: 'apply',
        ok: false,
        durationMs: 30,
        reloadRequired: false,
        errorCode: 'NORA_PRESET_NOT_FOUND',
    });

    const stats = JSON.parse(await fs.readFile(path.join(logsDir, 'nora-mcp-stats.json'), 'utf8'));
    assert.equal(stats.schema, 'nora-mcp-stats/2');
    assert.equal(stats.stateSearchCount, 1);
    assert.equal(stats.configHelpSuccess, 4);
    assert.equal(stats.configHelpFailure, 2);
    assert.equal(stats.slowToolCallCount, 2);
    assert.equal(stats.totalToolErrorCount, 2);

    const rev = JSON.parse(await fs.readFile(path.join(logsDir, 'mcp-reload-rev.json'), 'utf8'));
    assert.equal(rev.schema, 'nora-mcp-reload-rev/1');
    assert.ok(rev.rev > 0);
});

test('US-001: state-search disk fallback skips oversized (>4 MiB) settings.json', async (t) => {
    const fixture = await createRadarFixture(t);
    const oversizedPayload = JSON.stringify({
        extension_settings: {
            oversized_marker: 'OVERSIZED_SETTINGS_SHOULD_BE_SKIPPED',
            pad: 'x'.repeat(4 * 1024 * 1024 + 1024),
        },
    });
    await fs.writeFile(path.join(fixture.userDataRoot, 'settings.json'), oversizedPayload, 'utf8');

    const failingHttp = {
        get: async () => { throw new Error('ST offline'); },
        post: async () => { throw new Error('ST offline'); },
        request: async () => { throw new Error('ST offline'); },
    };
    const plane = new StAdvancedModulesPlane(
        { stateRoot: fixture.root, userDataRoot: fixture.userDataRoot, uploadRoot: fixture.uploadRoot, configPath: fixture.configPath },
        failingHttp,
    );
    const result = await plane.inspectStConfig({
        query: 'OVERSIZED_SETTINGS_SHOULD_BE_SKIPPED',
    });

    assert.equal(result.ok, true);
    assert.equal(result.totalMatches, 0);
    assert.equal(result.matches.length, 0);
});
