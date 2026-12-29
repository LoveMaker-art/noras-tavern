import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
    extractTavernHelperScripts,
    isSensitiveKeyName,
} from '../dist/st/st-helpers.js';
import { buildPlaySnapshot } from '../dist/st/play-snapshot.js';
import { StInspectionPlane } from '../dist/st/inspection-plane.js';
import { StCharacterWorldbookPlane } from '../dist/st/character-worldbook-plane.js';
import { StPresetsRegexQrPlane } from '../dist/st/presets-regex-qr-plane.js';
import { StExtensionPersonaPlane } from '../dist/st/extension-persona-plane.js';
import { StChatGroupBgConnPlane } from '../dist/st/chat-group-bg-conn-plane.js';
import { buildAuthoredCardPng } from '../dist/st/card-authoring.js';

const MVU_7_BUTTONS = [
    { name: '重新处理变量', visible: false },
    { name: '重新读取初始变量', visible: false },
    { name: '快照楼层', visible: false },
    { name: '重演楼层', visible: false },
    { name: '重试额外模型解析', visible: false },
    { name: '增量校正额外模型解析', visible: false },
    { name: '清除旧楼层变量', visible: false },
];

function makeMvuCardWith7Buttons(avatar = '玄牝学院-v1.png', chatBookmark = '玄牝学院-主存档') {
    return {
        avatar,
        name: '玄牝学院',
        chat: chatBookmark,
        description: '玄牝学院设定。',
        first_mes: '欢迎来到玄牝学院。',
        creatorcomment: '测试 MVU 7 按钮卡片',
        data: {
            name: '玄牝学院',
            description: '玄牝学院设定。',
            first_mes: '欢迎来到玄牝学院。',
            creator_notes: '测试 MVU 7 按钮卡片',
            extensions: {
                tavern_helper: {
                    scripts: [
                        {
                            id: 'mvu-loader-1',
                            name: 'mvu-loader',
                            enabled: true,
                            content: '// original mvu loader source code\nconsole.log("keep-me-intact");',
                            button: {
                                enabled: false,
                                buttons: structuredClone(MVU_7_BUTTONS),
                            },
                        },
                    ],
                    variables: {
                        customFlag: 'keep-var',
                    },
                },
            },
        },
    };
}

function makeNoButtonCard(avatar = '归墟剑录.png') {
    return {
        avatar,
        name: '归墟剑录',
        chat: '归墟剑录-主存档',
        description: '离线 MVU 无按钮卡。',
        first_mes: '剑鸣九霄。',
        data: {
            name: '归墟剑录',
            description: '离线 MVU 无按钮卡。',
            first_mes: '剑鸣九霄。',
            extensions: {
                tavern_helper: {
                    scripts: [
                        {
                            id: 'offline-mvu',
                            name: '离线变量引擎',
                            enabled: true,
                            content: '// offline mvu script',
                            button: {
                                enabled: false,
                                buttons: [],
                            },
                        },
                    ],
                },
            },
        },
    };
}

async function createV311Fixture(t) {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-v311-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));

    const userDataRoot = path.join(root, 'default-user');
    const stRoot = path.join(root, 'st-app');
    const uploadRoot = path.join(root, 'imports');
    const configPath = path.join(root, 'config.yaml');

    for (const dir of [
        path.join(userDataRoot, 'characters'),
        path.join(userDataRoot, 'chats', '玄牝学院-v1'),
        path.join(userDataRoot, 'chats', '归墟剑录'),
        path.join(userDataRoot, 'OpenAI Settings'),
        path.join(userDataRoot, 'extensions', 'JS-Slash-Runner'),
        uploadRoot,
        stRoot,
    ]) {
        await fs.mkdir(dir, { recursive: true });
    }

    await fs.writeFile(configPath, 'port: 8000\nlisten: false\n', 'utf8');
    await fs.writeFile(
        path.join(userDataRoot, 'chats', '玄牝学院-v1', '玄牝学院-主存档.jsonl'),
        `${JSON.stringify({ user_name: 'Player', character_name: '玄牝学院', chat_metadata: {} })}\n${JSON.stringify({ name: '玄牝学院', is_user: false, mes: '欢迎来到玄牝学院。' })}\n`,
        'utf8',
    );
    await fs.writeFile(
        path.join(userDataRoot, 'chats', '归墟剑录', '归墟剑录-主存档.jsonl'),
        `${JSON.stringify({ user_name: 'Player', character_name: '归墟剑录', chat_metadata: {} })}\n${JSON.stringify({ name: '归墟剑录', is_user: false, mes: '剑鸣九霄。' })}\n`,
        'utf8',
    );

    const card7 = makeMvuCardWith7Buttons();
    const card0 = makeNoButtonCard();

    // Write PNG files for state-search / extension.registry characterCarriers
    await fs.writeFile(path.join(userDataRoot, 'characters', '玄牝学院-v1.png'), buildAuthoredCardPng(card7));
    await fs.writeFile(path.join(userDataRoot, 'characters', '归墟剑录.png'), buildAuthoredCardPng(card0));

    const cards = new Map([
        ['玄牝学院-v1.png', structuredClone(card7)],
        ['归墟剑录.png', structuredClone(card0)],
    ]);

    // Active preset with 2D tuple + nested folder tavern_helper scripts containing buttons
    const presetObj = {
        temperature: 1,
        prompts: [{ identifier: 'main', name: 'Main', role: 'system', content: 'System prompt' }],
        prompt_order: [{ character_id: 100001, order: [{ identifier: 'main', enabled: true }] }],
        extensions: {
            tavern_helper: [
                ['scripts', [
                    {
                        type: 'folder',
                        name: '预设工具组',
                        scripts: [
                            {
                                type: 'script',
                                value: {
                                    id: 'preset-sc-1',
                                    name: '预设快捷栏',
                                    enabled: true,
                                    content: '// preset helper source intact',
                                    button: {
                                        enabled: false,
                                        buttons: [
                                            { name: '打开预设面板', visible: false },
                                            { name: '重置文风', visible: true },
                                        ],
                                    },
                                },
                            },
                        ],
                    },
                ]],
                ['variables', { presetVar: 'keep-preset-var' }],
            ],
        },
    };
    await fs.writeFile(
        path.join(userDataRoot, 'OpenAI Settings', 'TestPreset.json'),
        JSON.stringify(presetObj, null, 2),
        'utf8',
    );

    const PLATFORM_KEY = 'sk-claw-platform-secret-998877';
    const GEMINI_KEY = 'AIzaSyGeminiMainSecretKey123456';
    const SECOND_CUSTOM_KEY = 'sk-second-custom-secret-556677';

    await fs.writeFile(
        path.join(userDataRoot, 'secrets.json'),
        JSON.stringify({
            api_key_makersuite: [
                { id: 'sec-gemini-1', label: 'My Gemini', value: GEMINI_KEY, active: true },
            ],
            api_key_custom: [
                { id: 'sec-platform-1', label: 'ClawNest 平台默认', value: PLATFORM_KEY, active: false },
                { id: 'sec-custom-2', label: 'DeepSeek 副线路', value: SECOND_CUSTOM_KEY, active: false },
            ],
        }, null, 2),
        'utf8',
    );

    let settings = {
        main_api: 'openai',
        oai_settings: {
            chat_completion_source: 'makersuite',
            google_model: 'gemini-2.5-pro',
            preset_settings_openai: 'TestPreset',
        },
        extension_settings: {
            disabledExtensions: [],
            character_allowed_regex: ['玄牝学院-v1.png'],
            preset_allowed_regex: { openai: ['TestPreset'] },
            quickReplyV2: {
                isEnabled: true,
                config: {
                    setList: [
                        { set: '全局推进', isVisible: true },
                        { set: '隐藏全局集', isVisible: false },
                    ],
                },
                characterConfigs: {
                    '玄牝学院-v1.png': {
                        setList: [
                            { set: '学院快捷栏', isVisible: true },
                            { set: '隐藏卡集', isVisible: false },
                        ],
                    },
                },
            },
            tavern_helper: {
                render: { enabled: true },
                script: {
                    enabled: {
                        global: true,
                        characters: ['玄牝学院-v1.png', '归墟剑录.png'],
                        presets: ['TestPreset'],
                    },
                    popuped: {
                        characters: ['玄牝学院-v1.png', '归墟剑录.png'],
                        presets: ['TestPreset'],
                    },
                    scripts: [
                        {
                            id: 'global-sc-1',
                            name: '全局MVU助手',
                            enabled: true,
                            content: '// global script body keep intact',
                            button: {
                                enabled: false,
                                buttons: [
                                    { name: '全局重算变量', visible: false },
                                    { name: '查看变量日志', visible: true },
                                ],
                            },
                        },
                    ],
                },
            },
            connectionManager: {
                selectedProfile: 'prof-gemini-1',
                profiles: [
                    {
                        id: 'prof-gemini-1',
                        name: 'My Gemini',
                        mode: 'cc',
                        api: 'makersuite',
                        model: 'gemini-2.5-pro',
                        'secret-id': 'sec-gemini-1',
                    },
                    {
                        id: 'prof-platform-1',
                        name: 'ClawNest 平台默认（消耗 CSP）',
                        mode: 'cc',
                        api: 'custom',
                        model: 'deepseek-v4.1-flash',
                        'api-url': 'http://api.clawling.io/v1',
                        'secret-id': 'sec-platform-1',
                    },
                    {
                        id: 'prof-dup-1',
                        name: '重复配置档',
                        mode: 'cc',
                        api: 'custom',
                        model: 'model-a',
                        'api-url': 'https://a.example.com/v1',
                        'secret-id': 'sec-custom-2',
                    },
                    {
                        id: 'prof-dup-2',
                        name: '重复配置档',
                        mode: 'cc',
                        api: 'custom',
                        model: 'model-b',
                        'api-url': 'https://b.example.com/v1',
                        'secret-id': 'sec-custom-2',
                    },
                    {
                        id: 'prof-nokey-1',
                        name: '无密钥配置档',
                        mode: 'cc',
                        api: 'custom',
                        model: 'model-nokey',
                        'api-url': 'https://nokey.example.com/v1',
                        'secret-id': 'sec-missing-999',
                    },
                ],
            },
            mvu_settings: {
                '更新方式': '随AI输出',
                '额外模型解析配置': {
                    '启用自动请求': true,
                    '模型来源': '自定义',
                    'api地址': 'http://localhost:1234/v1',
                    '密钥': '',
                    'customApiKey': '',
                    '模型名称': 'gemini-2.5-flash',
                    '破限方案': '默认破限',
                    '其他预设名称': '',
                    '随机头部': false,
                    '应答格式': 'json',
                    '关闭thinking': false,
                    '兼容假流式': false,
                    '最大回复token数': 2048,
                    '当前api方案': '默认',
                    'api方案列表': [
                        {
                            name: '默认',
                            backend: 'custom',
                            'api地址': 'http://localhost:1234/v1',
                            '密钥': '',
                            '模型名称': 'gemini-2.5-flash',
                            '破限方案': '默认破限',
                            '其他预设名称': '',
                            '随机头部': false,
                            '应答格式': 'json',
                            '关闭thinking': false,
                            '兼容假流式': false,
                        },
                        {
                            name: '备用方案',
                            backend: 'custom',
                            'api地址': 'https://backup.example.com/v1',
                            '密钥': 'sk-backup-scheme-secret-111',
                            '模型名称': 'deepseek-chat',
                            '破限方案': '精简破限',
                            '其他预设名称': 'PresetB',
                            '随机头部': true,
                            '应答格式': 'yaml',
                            '关闭thinking': true,
                            '兼容假流式': true,
                        },
                    ],
                },
            },
        },
    };

    const mergeDeep = (target, patch) => {
        const out = structuredClone(target);
        for (const [k, v] of Object.entries(patch)) {
            if (v && typeof v === 'object' && !Array.isArray(v) && out[k] && typeof out[k] === 'object' && !Array.isArray(out[k])) {
                out[k] = mergeDeep(out[k], v);
            } else {
                out[k] = structuredClone(v);
            }
        }
        return out;
    };

    const http = {
        async get(route) {
            if (route === '/api/extensions/discover') {
                return [{ name: 'third-party/JS-Slash-Runner', type: 'local' }];
            }
            throw new Error(`Unexpected GET ${route}`);
        },
        async download() {
            throw new Error('Unexpected download');
        },
        async post(route, body) {
            if (route === '/api/settings/get') return { settings: JSON.stringify(settings) };
            if (route === '/api/settings/save') {
                settings = structuredClone(body);
                return { result: 'ok' };
            }
            if (route === '/api/characters/all') {
                return [...cards.values()].map((c) => structuredClone(c));
            }
            if (route === '/api/characters/get') {
                const found = cards.get(body.avatar_url);
                if (!found) return { error: true };
                return structuredClone(found);
            }
            if (route === '/api/characters/merge-attributes') {
                const existing = cards.get(body.avatar);
                if (!existing) throw new Error(`Missing card ${body.avatar}`);
                const merged = mergeDeep(existing, body);
                // Simulate ST merge-attributes keeping avatar
                merged.avatar = body.avatar;
                cards.set(body.avatar, merged);
                return { ok: true };
            }
            if (route === '/api/presets/save') {
                const filePath = path.join(userDataRoot, 'OpenAI Settings', `${body.name}.json`);
                await fs.writeFile(filePath, JSON.stringify(body.preset, null, 2), 'utf8');
                return { name: body.name };
            }
            if (route === '/api/worldinfo/list') return [];
            if (route === '/api/groups/all') return [];
            throw new Error(`Unexpected POST ${route}`);
        },
    };

    return {
        root,
        userDataRoot,
        stRoot,
        uploadRoot,
        configPath,
        http,
        cards,
        getSettings: () => settings,
        setSettings: (s) => { settings = s; },
        secrets: { PLATFORM_KEY, GEMINI_KEY, SECOND_CUSTOM_KEY },
    };
}

// ============================================================================
// US-001: Three-layer tavern_helper script buttons (read + lossless patch)
// ============================================================================

test('US-001a: extractTavernHelperScripts parses buttonEnabled & bounded buttons across all formats & folders', () => {
    const tooManyButtons = Array.from({ length: 25 }, (_, i) => ({ name: `按钮-${i}`, visible: i % 2 === 0 }));
    tooManyButtons.unshift({ name: '   ', visible: true });

    const fromObj = extractTavernHelperScripts({
        tavern_helper: {
            scripts: [
                {
                    id: 's1',
                    name: 'mvu-loader',
                    enabled: true,
                    content: 'code',
                    button: { enabled: false, buttons: MVU_7_BUTTONS },
                },
                {
                    id: 's2',
                    name: 'capped-buttons',
                    enabled: true,
                    content: 'code2',
                    button: { enabled: true, buttons: tooManyButtons },
                },
                {
                    id: 's3',
                    name: 'no-button-field',
                    enabled: true,
                    content: 'code3',
                },
            ],
        },
    });

    assert.equal(fromObj.length, 3);
    assert.equal(fromObj[0].buttonEnabled, false);
    assert.equal(fromObj[0].buttons.length, 7);
    assert.deepEqual(fromObj[0].buttons[0], { name: '重新处理变量', visible: false });
    assert.equal(fromObj[1].buttonEnabled, true);
    assert.equal(fromObj[1].buttons.length, 20);
    assert.equal(fromObj[1].buttons[0].name, '按钮-0');
    assert.equal(fromObj[2].buttonEnabled, false);
    assert.deepEqual(fromObj[2].buttons, []);

    const fromTupleFolder = extractTavernHelperScripts({
        tavern_helper: [
            ['scripts', [
                {
                    type: 'folder',
                    name: '目录A',
                    scripts: [
                        {
                            type: 'script',
                            value: {
                                id: 'f1',
                                name: '折叠脚本',
                                enabled: true,
                                content: 'x',
                                button: { enabled: true, buttons: [{ name: '操作一', visible: true }] },
                            },
                        },
                    ],
                },
            ]],
        ],
    });
    assert.equal(fromTupleFolder.length, 1);
    assert.equal(fromTupleFolder[0].buttonEnabled, true);
    assert.deepEqual(fromTupleFolder[0].buttons, [{ name: '操作一', visible: true }]);
});

test('US-001b: st.play.snapshot, st.character.inspect, st.preset.inspect, st.extension.registry expose 3-layer script buttons & quickReply', async (t) => {
    const fx = await createV311Fixture(t);

    // 1. st.play.snapshot (7-button card)
    const snap = await buildPlaySnapshot({ userDataRoot: fx.userDataRoot }, fx.http, { avatar: '玄牝学院-v1.png' });
    assert.equal(snap.ok, true);
    assert.equal(snap.components.tavernHelperScripts.length, 1);
    assert.equal(snap.components.tavernHelperScripts[0].buttonEnabled, false);
    assert.equal(snap.components.tavernHelperScripts[0].buttons.length, 7);
    assert.deepEqual(snap.components.tavernHelperScripts[0].buttons[4], { name: '重试额外模型解析', visible: false });

    // Active preset scripts carry buttons
    const presetScripts = snap.sessionAndPreset.activePreset.extensionsSummary.tavernHelperScripts.scripts;
    assert.equal(presetScripts.length, 1);
    assert.equal(presetScripts[0].buttonEnabled, false);
    assert.deepEqual(presetScripts[0].buttons, [
        { name: '打开预设面板', visible: false },
        { name: '重置文风', visible: true },
    ]);

    // Global tavern_helper scripts in sessionAndPreset
    assert.ok(snap.sessionAndPreset.globalTavernHelperScripts);
    const globalList = Array.isArray(snap.sessionAndPreset.globalTavernHelperScripts)
        ? snap.sessionAndPreset.globalTavernHelperScripts
        : snap.sessionAndPreset.globalTavernHelperScripts.scripts;
    assert.equal(globalList.length, 1);
    assert.equal(globalList[0].name, '全局MVU助手');
    assert.equal(globalList[0].buttonEnabled, false);
    assert.deepEqual(globalList[0].buttons, [
        { name: '全局重算变量', visible: false },
        { name: '查看变量日志', visible: true },
    ]);

    // quickReply truth in sessionAndPreset
    assert.deepEqual(snap.sessionAndPreset.quickReply, {
        globalEnabled: true,
        globalSets: ['全局推进'],
        characterSets: ['学院快捷栏'],
    });

    // No actionableHints or optional UI button suggestions in suggestedActions
    assert.equal('actionableHints' in snap, false);
    assert.equal(snap.suggestedActions, undefined);

    // No-button card returns buttons: []
    const snapEmpty = await buildPlaySnapshot({ userDataRoot: fx.userDataRoot }, fx.http, { avatar: '归墟剑录.png' });
    assert.equal(snapEmpty.components.tavernHelperScripts[0].buttonEnabled, false);
    assert.deepEqual(snapEmpty.components.tavernHelperScripts[0].buttons, []);
    assert.deepEqual(snapEmpty.sessionAndPreset.quickReply.characterSets, []);

    // Tight budget preserves button arrays while staying strictly <= maxChars
    const tightSnap = await buildPlaySnapshot({ userDataRoot: fx.userDataRoot }, fx.http, { avatar: '玄牝学院-v1.png', maxChars: 2400 });
    assert.ok(JSON.stringify(tightSnap).length <= 2400, `tightSnap exceeded maxChars: ${JSON.stringify(tightSnap).length}`);
    assert.ok(Array.isArray(tightSnap.components.tavernHelperScripts[0].buttons));

    // 2. st.character.inspect (L1 + L2 scriptId)
    const insp = new StInspectionPlane(
        { baseUrl: 'http://127.0.0.1:8000', configPath: fx.configPath, mcpRoot: fx.root, projectRoot: fx.root, stRoot: fx.stRoot, userDataRoot: fx.userDataRoot },
        fx.http,
    );
    const charL1 = await insp.inspectCharacter('玄牝学院-v1.png');
    assert.equal(charL1.card.data.extensions.tavern_helper.scripts[0].buttonEnabled, false);
    assert.equal(charL1.card.data.extensions.tavern_helper.scripts[0].buttons.length, 7);

    const charL2 = await insp.inspectCharacter('玄牝学院-v1.png', { scriptId: 'mvu-loader' });
    assert.equal(charL2.script.buttonEnabled, false);
    assert.equal(charL2.script.buttons.length, 7);

    // 3. st.preset.inspect (L1 + L2 scriptName)
    const presetPlane = new StPresetsRegexQrPlane({ userDataRoot: fx.userDataRoot, stateRoot: fx.root }, fx.http);
    const presetL1 = await presetPlane.inspectPreset({ name: 'TestPreset' });
    assert.equal(presetL1.extensionsSummary.tavernHelperScripts.scripts[0].buttonEnabled, false);
    assert.equal(presetL1.extensionsSummary.tavernHelperScripts.scripts[0].buttons.length, 2);

    const presetL2 = await presetPlane.inspectPreset({ name: 'TestPreset', scriptName: '预设快捷栏' });
    assert.equal(presetL2.matches[0].buttonEnabled, false);
    assert.equal(presetL2.matches[0].buttons.length, 2);

    // 4. st.extension.registry scriptCarriers (all 3 layers)
    const reg = await insp.extensionRegistry();
    assert.equal(reg.scriptCarriers.globalScripts[0].buttonEnabled, false);
    assert.equal(reg.scriptCarriers.globalScripts[0].buttons.length, 2);
    assert.equal(reg.scriptCarriers.activePresetScripts.scripts[0].buttonEnabled, false);
    assert.equal(reg.scriptCarriers.activePresetScripts.scripts[0].buttons.length, 2);
    const carrier7 = reg.scriptCarriers.characterCarriers.find((c) => c.avatar === '玄牝学院-v1.png');
    assert.ok(carrier7);
    assert.equal(carrier7.scripts[0].buttonEnabled, false);
    assert.equal(carrier7.scripts[0].buttons.length, 7);
});

test('US-001c: st.character.update lossless button patch (auto button.enabled, preserves content/vars/chat, dual-key fix, NORA_SCRIPT_BUTTON_NOT_FOUND)', async (t) => {
    const fx = await createV311Fixture(t);
    const charPlane = new StCharacterWorldbookPlane(
        { stateRoot: fx.root, userDataRoot: fx.userDataRoot, uploadRoot: fx.uploadRoot },
        fx.http,
    );

    // 1. Enable 2 of 7 MVU buttons -> auto-enables button.enabled, keeps other 5 false, preserves content, variables, and chat bookmark
    const updated = await charPlane.updateCharacter({
        avatar: '玄牝学院-v1.png',
        characterScriptPatch: [
            {
                name: 'mvu-loader',
                buttons: [
                    { name: '重试额外模型解析', visible: true },
                    { name: '重新处理变量', visible: true },
                ],
            },
        ],
    });
    assert.equal(updated.ok, true);
    assert.equal(updated.verified, true);
    assert.equal(updated.reloadRequired, true);
    assert.equal(updated.preservedChat, '玄牝学院-主存档');

    const afterCard = fx.cards.get('玄牝学院-v1.png');
    const afterScript = afterCard.data.extensions.tavern_helper.scripts[0];
    assert.equal(afterScript.content, '// original mvu loader source code\nconsole.log("keep-me-intact");');
    assert.equal(afterCard.data.extensions.tavern_helper.variables.customFlag, 'keep-var');
    assert.equal(afterCard.chat, '玄牝学院-主存档');
    assert.equal(afterScript.button.enabled, true);
    assert.equal(afterScript.button.buttons.find((b) => b.name === '重试额外模型解析').visible, true);
    assert.equal(afterScript.button.buttons.find((b) => b.name === '重新处理变量').visible, true);
    assert.equal(afterScript.button.buttons.filter((b) => b.visible === false).length, 5);

    // 2. Explicit buttonEnabled: false is NOT overridden even when setting a button visible: true
    await charPlane.updateCharacter({
        avatar: '玄牝学院-v1.png',
        characterScriptPatch: [
            {
                name: 'mvu-loader',
                buttonEnabled: false,
                buttons: [{ name: '快照楼层', visible: true }],
            },
        ],
    });
    assert.equal(fx.cards.get('玄牝学院-v1.png').data.extensions.tavern_helper.scripts[0].button.enabled, false);
    assert.equal(fx.cards.get('玄牝学院-v1.png').data.extensions.tavern_helper.scripts[0].button.buttons.find((b) => b.name === '快照楼层').visible, true);

    // 3. Unknown button name on no-button card rejects BEFORE write with NORA_SCRIPT_BUTTON_NOT_FOUND + availableButtons: []
    await assert.rejects(
        charPlane.updateCharacter({
            avatar: '归墟剑录.png',
            characterScriptPatch: [
                {
                    name: '离线变量引擎',
                    buttons: [{ name: '重新处理变量', visible: true }],
                },
            ],
        }),
        (err) => err.code === 'NORA_SCRIPT_BUTTON_NOT_FOUND' && Array.isArray(err.details?.availableButtons) && err.details.availableButtons.length === 0,
    );

    // 4. Empty patch item (no enabled / buttonEnabled / buttons) rejects with NORA_INVALID_ARGUMENT
    await assert.rejects(
        charPlane.updateCharacter({
            avatar: '玄牝学院-v1.png',
            characterScriptPatch: [{ name: 'mvu-loader' }],
        }),
        { code: 'NORA_INVALID_ARGUMENT' },
    );

    // 5. Dual-key coexistence bug fix: card has tavern_helper: { variables } AND TavernHelper_scripts: [...]
    fx.cards.set('双键并存卡.png', {
        avatar: '双键并存卡.png',
        name: '双键并存卡',
        chat: '双键-chat',
        data: {
            name: '双键并存卡',
            extensions: {
                tavern_helper: { variables: { keep: 1 } },
                TavernHelper_scripts: [
                    {
                        id: 'legacy-1',
                        name: '旧键脚本',
                        enabled: true,
                        content: '// legacy content intact',
                        button: { enabled: false, buttons: [{ name: '旧按钮', visible: false }] },
                    },
                ],
            },
        },
    });
    const dualRes = await charPlane.updateCharacter({
        avatar: '双键并存卡.png',
        characterScriptPatch: [
            { name: '旧键脚本', buttons: [{ name: '旧按钮', visible: true }] },
        ],
    });
    assert.equal(dualRes.ok, true);
    const dualAfter = fx.cards.get('双键并存卡.png');
    assert.equal(dualAfter.data.extensions.tavern_helper.variables.keep, 1);
    assert.equal(dualAfter.data.extensions.TavernHelper_scripts[0].button.enabled, true);
    assert.equal(dualAfter.data.extensions.TavernHelper_scripts[0].button.buttons[0].visible, true);
    assert.equal(dualAfter.data.extensions.TavernHelper_scripts[0].content, '// legacy content intact');
});

test('US-001d: st.preset.save(presetScriptPatch.items) & st.extension.manage(scriptPatch) losslessly toggle buttons on preset tuple/folder & global scripts', async (t) => {
    const fx = await createV311Fixture(t);
    const presetPlane = new StPresetsRegexQrPlane({ userDataRoot: fx.userDataRoot, stateRoot: fx.root }, fx.http);
    const extPlane = new StExtensionPersonaPlane(
        { userDataRoot: fx.userDataRoot, stRoot: fx.stRoot, stateRoot: fx.root, gitTimeoutMs: 60000 },
        fx.http,
    );

    // 1. Preset 2D tuple + nested folder lossless button patch
    const pRes = await presetPlane.savePreset({
        name: 'TestPreset',
        presetScriptPatch: {
            items: [
                {
                    name: '预设快捷栏',
                    buttons: [{ name: '打开预设面板', visible: true }],
                },
            ],
        },
    });
    assert.equal(pRes.ok, true);
    assert.equal(pRes.verified, true);
    const savedPreset = JSON.parse(await fs.readFile(path.join(fx.userDataRoot, 'OpenAI Settings', 'TestPreset.json'), 'utf8'));
    assert.equal(Array.isArray(savedPreset.extensions.tavern_helper), true, 'must preserve 2D tuple format');
    const folderNode = savedPreset.extensions.tavern_helper[0][1][0];
    assert.equal(folderNode.type, 'folder');
    const scriptVal = folderNode.scripts[0].value;
    assert.equal(scriptVal.content, '// preset helper source intact');
    assert.equal(scriptVal.button.enabled, true);
    assert.equal(scriptVal.button.buttons[0].visible, true);
    assert.equal(scriptVal.button.buttons[1].visible, true);
    assert.equal(savedPreset.extensions.tavern_helper[1][1].presetVar, 'keep-preset-var');

    // Preset unknown button -> NORA_SCRIPT_BUTTON_NOT_FOUND
    await assert.rejects(
        presetPlane.savePreset({
            name: 'TestPreset',
            presetScriptPatch: {
                items: [{ name: '预设快捷栏', buttons: [{ name: '不存在按钮', visible: true }] }],
            },
        }),
        { code: 'NORA_SCRIPT_BUTTON_NOT_FOUND' },
    );

    // 2. Global tavern_helper scriptPatch (patch omitted)
    const gRes = await extPlane.updateExtensionSettings({
        extensionKey: 'tavern_helper',
        scriptPatch: [
            {
                name: '全局MVU助手',
                buttons: [{ name: '全局重算变量', visible: true }],
            },
        ],
    });
    assert.equal(gRes.ok, true);
    assert.equal(gRes.verified, true);
    assert.equal(gRes.reloadRequired, true);
    assert.ok(gRes.preEditSnapshot?.path);
    const globalScriptAfter = fx.getSettings().extension_settings.tavern_helper.script.scripts[0];
    assert.equal(globalScriptAfter.content, '// global script body keep intact');
    assert.equal(globalScriptAfter.button.enabled, true);
    assert.equal(globalScriptAfter.button.buttons[0].visible, true);
    assert.equal(globalScriptAfter.button.buttons[1].visible, true);
    assert.equal(fx.getSettings().extension_settings.tavern_helper.render.enabled, true);

    // scriptPatch on non-tavern_helper extensionKey rejected
    await assert.rejects(
        extPlane.updateExtensionSettings({
            extensionKey: 'mvu_settings',
            scriptPatch: [{ name: '全局MVU助手', enabled: false }],
        }),
        { code: 'NORA_INVALID_ARGUMENT' },
    );
});

// ============================================================================
// US-002: Sensitive key calibration, connection placeholders, MVU SSOT sync
// ============================================================================

test('US-002a: isSensitiveKeyName calibrates Chinese credential keys vs Chinese LLM token budget keys', () => {
    // True positives (Chinese credential words)
    for (const k of ['密钥', '秘钥', '密码', '访问令牌', '私密令牌', '鉴权令牌', 'api密钥', '自定义秘钥', '鉴权token最大长度']) {
        assert.equal(isSensitiveKeyName(k), true, `expected sensitive: ${k}`);
    }
    // True negatives (Chinese LLM token limits)
    for (const k of ['最大回复token数', '最大token', '最小token数', '上下文token上限', 'token长度', '输出tokens数', '回复token预算']) {
        assert.equal(isSensitiveKeyName(k), false, `expected non-sensitive: ${k}`);
    }
    // Existing English behavior preserved
    assert.equal(isSensitiveKeyName('apiKey'), true);
    assert.equal(isSensitiveKeyName('customApiKey'), true);
    assert.equal(isSensitiveKeyName('access_token'), true);
    assert.equal(isSensitiveKeyName('max_tokens'), false);
    assert.equal(isSensitiveKeyName('token_budget'), false);
});

test('US-002b: st.extension.manage(settings_update) injects $NORA_PROFILE_API_* & $NORA_ACTIVE_API_*, syncs mvu_settings schemes & closeThinking, redacts return & snapshot', async (t) => {
    const fx = await createV311Fixture(t);
    const extPlane = new StExtensionPersonaPlane(
        { userDataRoot: fx.userDataRoot, stRoot: fx.stRoot, stateRoot: fx.root, gitTimeoutMs: 60000 },
        fx.http,
    );
    const insp = new StInspectionPlane(
        { baseUrl: 'http://127.0.0.1:8000', configPath: fx.configPath, mcpRoot: fx.root, projectRoot: fx.root, stRoot: fx.stRoot, userDataRoot: fx.userDataRoot },
        fx.http,
    );

    // 1. Plaintext Chinese "密钥" without placeholder or allowSecretWrite is hard-denied BEFORE write
    await assert.rejects(
        extPlane.updateExtensionSettings({
            extensionKey: 'mvu_settings',
            patch: { '额外模型解析配置': { '密钥': 'sk-live-secret123' } },
        }),
        { code: 'NORA_SENSITIVE_FIELD_DENIED' },
    );
    assert.equal(fx.getSettings().extension_settings.mvu_settings['额外模型解析配置']['密钥'], '');

    // 2. Missing / ambiguous / keyless profile placeholders throw exact error codes
    await assert.rejects(
        extPlane.updateExtensionSettings({
            extensionKey: 'mvu_settings',
            patch: { '额外模型解析配置': { 'api地址': '$NORA_PROFILE_API_URL:不存在的配置档' } },
        }),
        { code: 'NORA_CONNECTION_PROFILE_NOT_FOUND' },
    );
    await assert.rejects(
        extPlane.updateExtensionSettings({
            extensionKey: 'mvu_settings',
            patch: { '额外模型解析配置': { 'api地址': '$NORA_PROFILE_API_URL:重复配置档' } },
        }),
        { code: 'NORA_CONNECTION_PROFILE_AMBIGUOUS' },
    );
    await assert.rejects(
        extPlane.updateExtensionSettings({
            extensionKey: 'mvu_settings',
            patch: { '额外模型解析配置': { '密钥': '$NORA_PROFILE_API_KEY:无密钥配置档' } },
        }),
        { code: 'NORA_ACTIVE_API_KEY_UNAVAILABLE' },
    );

    // 3. Configure MVU extra model from stored platform profile while main connection is Gemini
    const mvuRes = await extPlane.updateExtensionSettings({
        extensionKey: 'mvu_settings',
        patch: {
            '更新方式': '额外模型解析',
            '额外模型解析配置': {
                '模型来源': '自定义',
                'api地址': '$NORA_PROFILE_API_URL:ClawNest 平台默认（消耗 CSP）',
                '密钥': '$NORA_PROFILE_API_KEY:ClawNest 平台默认（消耗 CSP）',
                '模型名称': 'deepseek-v4.1-flash',
                '最大回复token数': 4096,
            },
        },
    });
    assert.equal(mvuRes.ok, true);
    assert.equal(mvuRes.verified, true);
    assert.equal(mvuRes.reloadRequired, true);
    assert.ok(mvuRes.preEditSnapshot?.path);

    // Verify stored settings in ST: real HTTPS upgraded URL, real key synced to both 密钥 & customApiKey,
    // api方案列表[0] synced, 关闭thinking auto-enabled on initial config, 最大回复token数 preserved
    const storedMvu = fx.getSettings().extension_settings.mvu_settings['额外模型解析配置'];
    assert.equal(storedMvu['api地址'], 'https://api.clawling.io/v1');
    assert.equal(storedMvu['密钥'], fx.secrets.PLATFORM_KEY);
    assert.equal(storedMvu.customApiKey, fx.secrets.PLATFORM_KEY);
    assert.equal(storedMvu['模型名称'], 'deepseek-v4.1-flash');
    assert.equal(storedMvu['关闭thinking'], true);
    assert.equal(storedMvu['最大回复token数'], 4096);
    assert.equal(storedMvu['api方案列表'][0]['api地址'], 'https://api.clawling.io/v1');
    assert.equal(storedMvu['api方案列表'][0]['密钥'], fx.secrets.PLATFORM_KEY);
    assert.equal(storedMvu['api方案列表'][0]['模型名称'], 'deepseek-v4.1-flash');
    assert.equal(storedMvu['api方案列表'][0]['关闭thinking'], true);
    assert.equal(storedMvu['api方案列表'][0].backend, 'custom');

    // Return body & pre-edit snapshot contain ZERO plaintext secrets and mask secrets as <REDACTED>
    const resJson = JSON.stringify(mvuRes);
    assert.equal(resJson.includes(fx.secrets.PLATFORM_KEY), false);
    assert.equal(resJson.includes('sk-backup-scheme-secret-111'), false);
    assert.equal(mvuRes.settings['额外模型解析配置']['密钥'], '<REDACTED>');
    assert.equal(mvuRes.settings['额外模型解析配置'].customApiKey, '<REDACTED>');
    assert.equal(mvuRes.settings['额外模型解析配置']['最大回复token数'], 4096);

    const snapRaw = await fs.readFile(mvuRes.preEditSnapshot.path, 'utf8');
    assert.equal(snapRaw.includes(fx.secrets.PLATFORM_KEY), false);
    assert.equal(snapRaw.includes('sk-backup-scheme-secret-111'), false);

    // 4. Subsequent update on already-configured remote URL preserves explicit 关闭thinking: false
    await extPlane.updateExtensionSettings({
        extensionKey: 'mvu_settings',
        patch: {
            '额外模型解析配置': {
                '关闭thinking': false,
            },
        },
    });
    assert.equal(fx.getSettings().extension_settings.mvu_settings['额外模型解析配置']['关闭thinking'], false);
    assert.equal(fx.getSettings().extension_settings.mvu_settings['额外模型解析配置']['api方案列表'][0]['关闭thinking'], false);

    // Updating model name when remote URL is already configured keeps previous 关闭thinking: false
    await extPlane.updateExtensionSettings({
        extensionKey: 'mvu_settings',
        patch: {
            '额外模型解析配置': {
                '模型名称': 'deepseek-v4.2',
            },
        },
    });
    assert.equal(fx.getSettings().extension_settings.mvu_settings['额外模型解析配置']['关闭thinking'], false);
    assert.equal(fx.getSettings().extension_settings.mvu_settings['额外模型解析配置']['api方案列表'][0]['模型名称'], 'deepseek-v4.2');

    // 5. Switching 当前api方案 syncs active scheme back to top-level
    await extPlane.updateExtensionSettings({
        extensionKey: 'mvu_settings',
        patch: {
            '额外模型解析配置': {
                '当前api方案': '备用方案',
            },
        },
    });
    const afterSwitch = fx.getSettings().extension_settings.mvu_settings['额外模型解析配置'];
    assert.equal(afterSwitch['api地址'], 'https://backup.example.com/v1');
    assert.equal(afterSwitch['密钥'], 'sk-backup-scheme-secret-111');
    assert.equal(afterSwitch.customApiKey, 'sk-backup-scheme-secret-111');
    assert.equal(afterSwitch['模型名称'], 'deepseek-chat');
    assert.equal(afterSwitch['关闭thinking'], true);

    // 6. getMvuSettings (st.worldbook.settings action="mvu_settings") exposes non-secret diagnostic summary
    const mvuDiag = await insp.getMvuSettings();
    assert.equal(JSON.stringify(mvuDiag).includes('sk-backup-scheme-secret-111'), false);
    assert.equal(JSON.stringify(mvuDiag).includes(fx.secrets.PLATFORM_KEY), false);
    assert.equal(mvuDiag.model.closeThinking, true);
    assert.equal(mvuDiag.model.activeSchemeName, '备用方案');
    assert.equal(mvuDiag.model.hasApiKey, true);
    assert.equal(Array.isArray(mvuDiag.schemes), true);
    assert.equal(mvuDiag.schemes.length, 2);
    const activeSchemeDiag = mvuDiag.schemes.find((s) => s.name === '备用方案');
    const otherSchemeDiag = mvuDiag.schemes.find((s) => s.name === '默认');
    assert.equal(activeSchemeDiag.isActive, true);
    assert.equal(activeSchemeDiag.inSyncWithTopLevel, true);
    assert.equal(activeSchemeDiag.hasApiKey, true);
    assert.equal(otherSchemeDiag.isActive, false);
    assert.equal(otherSchemeDiag.inSyncWithTopLevel, false);

    // 7. allowSecretWrite: true writes raw key while keeping return redacted
    const rawKeyRes = await extPlane.updateExtensionSettings({
        extensionKey: 'custom_ext',
        patch: { apiUrl: 'https://third.example.com/v1', '密钥': 'sk-user-explicit-副key-1234' },
        allowSecretWrite: true,
    });
    assert.equal(rawKeyRes.ok, true);
    assert.equal(fx.getSettings().extension_settings.custom_ext['密钥'], 'sk-user-explicit-副key-1234');
    assert.equal(JSON.stringify(rawKeyRes).includes('sk-user-explicit-副key-1234'), false);
    assert.equal(rawKeyRes.settings['密钥'], '<REDACTED>');
});

test('US-002c: st.variables.manage(set) supports $NORA_PROFILE_API_*:<profileIdOrName> alongside $NORA_ACTIVE_API_*', async (t) => {
    const fx = await createV311Fixture(t);
    const varPlane = new StChatGroupBgConnPlane(
        { stateRoot: fx.root, userDataRoot: fx.userDataRoot, uploadRoot: fx.uploadRoot },
        fx.http,
    );

    const setRes = await varPlane.manageVariables({
        action: 'set',
        scope: 'character',
        avatar: '玄牝学院-v1.png',
        key: 'subApi',
        value: {
            apiUrl: '$NORA_PROFILE_API_URL:prof-platform-1',
            apiKey: '$NORA_PROFILE_API_KEY:ClawNest 平台默认（消耗 CSP）',
            model: '$NORA_PROFILE_API_MODEL:prof-platform-1',
            source: '$NORA_PROFILE_API_SOURCE:prof-platform-1',
        },
    });
    assert.equal(setRes.ok, true);
    assert.equal(setRes.verified, true);
    assert.equal(JSON.stringify(setRes).includes(fx.secrets.PLATFORM_KEY), false);
    assert.equal(setRes.value.apiKey, '<REDACTED>');
    assert.equal(setRes.value.apiUrl, 'https://api.clawling.io/v1');
    assert.equal(setRes.value.model, 'deepseek-v4.1-flash');
    assert.equal(setRes.value.source, 'custom');

    const storedSubApi = fx.cards.get('玄牝学院-v1.png').data.extensions.tavern_helper.variables.subApi;
    assert.equal(storedSubApi.apiUrl, 'https://api.clawling.io/v1');
    assert.equal(storedSubApi.apiKey, fx.secrets.PLATFORM_KEY);

    // Direct sensitive leaf key with $NORA_PROFILE_API_KEY:<name>
    const keyRes = await varPlane.manageVariables({
        action: 'set',
        scope: 'global',
        key: '密钥',
        value: '$NORA_PROFILE_API_KEY:ClawNest 平台默认（消耗 CSP）',
    });
    assert.equal(keyRes.ok, true);
    assert.equal(keyRes.value, '<REDACTED>');
    assert.equal(fx.getSettings().extension_settings.variables.global['密钥'], fx.secrets.PLATFORM_KEY);
});

test('US-002d: edge cases — $NORA_ACTIVE_API_* in settings_update, customApiKey->密钥 sync, explicit initial 关闭thinking:false, 方案名称 key & direct clawling HTTPS upgrade', async (t) => {
    const fx = await createV311Fixture(t);
    const extPlane = new StExtensionPersonaPlane(
        { userDataRoot: fx.userDataRoot, stRoot: fx.stRoot, stateRoot: fx.root, gitTimeoutMs: 60000 },
        fx.http,
    );

    // 1. $NORA_ACTIVE_API_* resolves current main connection (Gemini) in settings_update
    const activeRes = await extPlane.updateExtensionSettings({
        extensionKey: 'other_ext',
        patch: {
            endpoint: '$NORA_ACTIVE_API_URL',
            apiKey: '$NORA_ACTIVE_API_KEY',
            model: '$NORA_ACTIVE_API_MODEL',
            source: '$NORA_ACTIVE_API_SOURCE',
        },
    });
    assert.equal(activeRes.ok, true);
    assert.equal(JSON.stringify(activeRes).includes(fx.secrets.GEMINI_KEY), false);
    assert.equal(activeRes.settings.apiKey, '<REDACTED>');
    assert.equal(fx.getSettings().extension_settings.other_ext.apiKey, fx.secrets.GEMINI_KEY);
    assert.equal(fx.getSettings().extension_settings.other_ext.model, 'gemini-2.5-pro');
    assert.equal(fx.getSettings().extension_settings.other_ext.source, 'makersuite');

    // 2. Explicit 关闭thinking: false on initial localhost->remote setup is respected, customApiKey syncs to 密钥, direct http://api.clawling.io upgrades to https://
    const s = fx.getSettings();
    s.extension_settings.mvu_settings['额外模型解析配置']['api方案列表'] = [
        {
            '方案名称': '默认',
            backend: 'custom',
            'api地址': 'http://localhost:1234/v1',
            '密钥': '',
            '模型名称': '',
            '关闭thinking': false,
        },
    ];
    await extPlane.updateExtensionSettings({
        extensionKey: 'mvu_settings',
        patch: {
            '额外模型解析配置': {
                'api地址': 'http://api.clawling.io/v1',
                customApiKey: '$NORA_PROFILE_API_KEY:prof-platform-1',
                '模型名称': 'deepseek-v4.1-flash',
                '关闭thinking': false,
            },
        },
    });
    const mvu = fx.getSettings().extension_settings.mvu_settings['额外模型解析配置'];
    assert.equal(mvu['api地址'], 'https://api.clawling.io/v1');
    assert.equal(mvu['密钥'], fx.secrets.PLATFORM_KEY);
    assert.equal(mvu.customApiKey, fx.secrets.PLATFORM_KEY);
    assert.equal(mvu['关闭thinking'], false);
    assert.equal(mvu['api方案列表'][0]['api地址'], 'https://api.clawling.io/v1');
    assert.equal(mvu['api方案列表'][0]['密钥'], fx.secrets.PLATFORM_KEY);
    assert.equal(mvu['api方案列表'][0]['关闭thinking'], false);
});
