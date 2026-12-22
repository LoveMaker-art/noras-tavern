import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const mcpRoot = fileURLToPath(new URL('..', import.meta.url));

test('bounded-fold core: lossless recursive folding <=12KB, linear ReDoS-safe visible text + external-webapp detection, safe jsonPath', async () => {
    const {
        foldBoundedJson,
        extractVisibleText,
        detectUiKindAndUrls,
        resolveSafeJsonPath,
        stripHtmlComments,
    } = await import('../dist/st/bounded-fold.js');

    // 1. Recursive volume folding keeps all business keys, redacts secrets, folds largest non-focus nodes first
    const giantPayload = {
        keepSmall: 'hello',
        focusArea: { uid3: '重要的条目内容，应当优先完整保留。' },
        originalData: {
            blob: 'A'.repeat(215000),
            api_key: 'sk-must-be-stripped-9999',
        },
        otherSibling: 'B'.repeat(40000),
    };
    const folded = foldBoundedJson(giantPayload, {
        maxChars: 12000,
        focusPaths: ['focusArea'],
    });
    const serialized = JSON.stringify(folded.value);
    assert.ok(serialized.length <= 12000, `Expected <=12000 chars, got ${serialized.length}`);
    assert.equal(folded.folded, true);
    assert.equal(folded.value.keepSmall, 'hello');
    assert.equal(folded.value.focusArea.uid3, '重要的条目内容，应当优先完整保留。');
    assert.equal(folded.value.originalData.folded, true);
    assert.equal(folded.value.originalData.type, 'object');
    assert.ok(folded.value.originalData.totalChars > 200000);
    assert.equal(folded.value.originalData.path, 'originalData');
    assert.equal(folded.value.otherSibling.folded, true);
    assert.equal(serialized.includes('sk-must-be-stripped-9999'), false);

    // 2. Linear-time visible text stripping over 14KB CSS + unclosed tags + hostile input
    const heavyCss = `:root { ${'--var-x: #123456; '.repeat(900)} }`;
    const htmlNav = `<!DOCTYPE html><style>${heavyCss}</style><!-- ACU_SKILL_META_HIDDEN --><div class="nav"><h1>云端备忘录导航页</h1><p>请翻页选择你想进入的分支路线（共16页）。</p><button>第1页：自习室</button></div><script>const x = "${'z'.repeat(10000)}";`;
    const t0 = Date.now();
    const extracted = extractVisibleText(htmlNav);
    const elapsed = Date.now() - t0;
    assert.ok(elapsed < 100, `Expected linear extraction <100ms, got ${elapsed}ms`);
    assert.ok(extracted.visibleText.includes('云端备忘录导航页'));
    assert.ok(extracted.visibleText.includes('请翻页选择你想进入的分支路线'));
    assert.ok(!extracted.visibleText.includes('--var-x'));
    assert.ok(!extracted.visibleText.includes('ACU_SKILL_META_HIDDEN'));
    assert.equal(extracted.uiKind, 'inline-html');

    // Hostile pathological input (ReDoS guard)
    const hostile = '<style>' + '<div '.repeat(5000) + '<!-- '.repeat(5000);
    const tHostile = Date.now();
    extractVisibleText(hostile);
    assert.ok(Date.now() - tHostile < 100, 'Hostile HTML must not trigger catastrophic backtracking');

    // 3. External webapp detection from $('body').load('https://cdn.jsdelivr.net/...')
    const externalRegex = `$('body').load('https://cdn.jsdelivr.net/gh/demo/rent-bf@v1/phone.html');`;
    const uiInfo = detectUiKindAndUrls('欢迎进入破产开局。', [externalRegex]);
    assert.equal(uiInfo.uiKind, 'external-webapp');
    assert.ok(uiInfo.externalUrls.includes('https://cdn.jsdelivr.net/gh/demo/rent-bf@v1/phone.html'));

    // Comment stripper
    assert.equal(stripHtmlComments('<!-- ACU_SKILL_META:{"v":1} --> 0号开关：隐藏支线'), '0号开关：隐藏支线');

    // 4. Safe in-memory jsonPath + prototype pollution hard reject + NORA_JSON_PATH_NOT_FOUND
    const sample = { extensions: { SPreset: { OutputPreprocessing: { enabled: true, rules: ['r1', 'r2'] } } } };
    assert.equal(resolveSafeJsonPath(sample, 'extensions.SPreset.OutputPreprocessing.enabled'), true);
    assert.equal(resolveSafeJsonPath(sample, 'extensions.SPreset.OutputPreprocessing.rules[1]'), 'r2');
    for (const bad of ['__proto__.polluted', 'extensions.constructor.prototype', 'prototype.x']) {
        assert.throws(
            () => resolveSafeJsonPath(sample, bad),
            (err) => err && err.code === 'NORA_JSON_PATH_FORBIDDEN',
            `Expected NORA_JSON_PATH_FORBIDDEN for ${bad}`,
        );
    }
    assert.throws(
        () => resolveSafeJsonPath(sample, 'extensions.SPreset.DoesNotExist'),
        (err) => err && err.code === 'NORA_JSON_PATH_NOT_FOUND' && Array.isArray(err.details?.availableKeys),
    );
});

test('st.worldbook.inspect and st.worldbook.entries fold 215KB originalData under <=12KB and support jsonPath', async () => {
    const { StInspectionPlane } = await import('../dist/st/inspection-plane.js');
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'st-wb-fold-'));
    try {
        const giantOriginalData = {
            name: '是好男孩吗我问你',
            meta: { version: '2.0-orig' },
            entries: Object.fromEntries(
                Array.from({ length: 60 }, (_, i) => [String(i), { uid: i, comment: `备份词条${i}`, content: '备份正文'.repeat(900) }]),
            ),
        };
        assert.ok(JSON.stringify(giantOriginalData).length > 215000);

        const wbData = {
            entries: {
                '0': { uid: 0, comment: '<!-- ACU_SKILL_META --> 世界观常驻规则', constant: true, disable: false, key: [], content: '10月8日注册，10月9日起接单。' },
                '3': { uid: 3, comment: '注册流程说明', constant: false, disable: false, key: ['注册', '10月8日'], content: '主角在10月8日完成账号注册，10月9日开始派单。' },
            },
            originalData: giantOriginalData,
        };

        const fakeHttp = {
            async get() { return []; },
            async download() { return Buffer.alloc(0); },
            async post(route) {
                if (route === '/api/worldinfo/get') return structuredClone(wbData);
                if (route === '/api/worldinfo/list') return [{ file_id: '是好男孩吗我问你', name: '是好男孩吗我问你' }];
                throw new Error(`Unexpected ${route}`);
            },
        };

        const plane = new StInspectionPlane(
            { baseUrl: 'http://127.0.0.1:8000', configPath: tmp, mcpRoot: tmp, projectRoot: tmp, stRoot: tmp, runtimeMode: 'vanilla-st', userDataRoot: tmp },
            fakeHttp,
        );

        // uid lookup must stay <=12KB with originalData folded
        const byUid = await plane.inspectWorldbook('是好男孩吗我问你', { uid: 3 });
        const byUidStr = JSON.stringify(byUid);
        assert.ok(byUidStr.length <= 12000, `Expected uid inspect <=12000 chars, got ${byUidStr.length}`);
        assert.equal(byUid.data.entries['3'].content, wbData.entries['3'].content);
        assert.equal(byUid.data.originalData.folded, true);
        assert.ok(byUid.data.originalData.totalChars > 215000);

        // query lookup must stay <=12KB with originalData folded
        const byQuery = await plane.inspectWorldbook('是好男孩吗我问你', { query: '注册' });
        assert.ok(JSON.stringify(byQuery).length <= 12000);
        assert.equal(byQuery.data.originalData.folded, true);

        // default inspect must stay <=12KB
        const defInsp = await plane.inspectWorldbook('是好男孩吗我问你');
        assert.ok(JSON.stringify(defInsp).length <= 12000);
        assert.equal(defInsp.data.originalData.folded, true);

        // entries lookup must stay <=12KB
        const entriesRes = await plane.listWorldbookEntries('是好男孩吗我问你', { uid: 3 });
        assert.ok(JSON.stringify(entriesRes).length <= 12000);
        assert.equal(entriesRes.entries[0].content, wbData.entries['3'].content);

        // full: true preserves full originalData
        const fullRes = await plane.inspectWorldbook('是好男孩吗我问你', { full: true });
        assert.equal(fullRes.data.originalData.folded, undefined);
        assert.equal(fullRes.data.originalData.meta.version, '2.0-orig');

        // jsonPath drill-down works & rejects prototype pollution
        const pathRes = await plane.inspectWorldbook('是好男孩吗我问你', { jsonPath: 'originalData.meta.version' });
        assert.equal(pathRes.value, '2.0-orig');
        await assert.rejects(
            plane.inspectWorldbook('是好男孩吗我问你', { jsonPath: 'originalData.__proto__.polluted' }),
            { code: 'NORA_JSON_PATH_FORBIDDEN' },
        );
        await assert.rejects(
            plane.inspectWorldbook('是好男孩吗我问你', { jsonPath: 'originalData.nope' }),
            { code: 'NORA_JSON_PATH_NOT_FOUND' },
        );
    } finally {
        await fs.rm(tmp, { recursive: true, force: true });
    }
});

test('st.character.list hydrates shallow /api/characters/all from local PNG (15 alternate greetings + CSS-stripped firstMesPreview) and inspect detects external-webapp', async () => {
    const { StInspectionPlane } = await import('../dist/st/inspection-plane.js');
    const { buildAuthoredCardPng } = await import('../dist/st/card-authoring.js');

    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'st-char-hydrate-'));
    try {
        const charsDir = path.join(tmp, 'characters');
        await fs.mkdir(charsDir, { recursive: true });

        const heavyCss = `<style>${'.nav-card { background: linear-gradient(#111,#222); padding: 12px; }\n'.repeat(240)}</style>`;
        const firstMesHtml = `${heavyCss}<div class="menu"><h2>冷脸同桌的云端备忘录 V2.0</h2><p>点击右侧翻页键切换15条开场路线，0/30/31号世界书可按需开关。</p></div>`;
        assert.ok(firstMesHtml.length > 14000);

        const altGreetings = Array.from({ length: 15 }, (_, i) =>
            `<style>.p${i}{color:red;}</style><div>路线 ${i + 1}：雨后教室里的第 ${i + 1} 个秘密开局。</div>`,
        );

        const pngBuf = buildAuthoredCardPng({
            name: '冷脸同桌',
            spec: 'chara_card_v2',
            spec_version: '2.0',
            data: {
                name: '冷脸同桌',
                description: '高冷学霸同桌。',
                first_mes: firstMesHtml,
                alternate_greetings: altGreetings,
                creator_notes: '开局先在导航页翻页选线，0/30/31号开关按需启用。',
                extensions: {
                    world: '云端备忘录世界书',
                    regex_scripts: [
                        { id: 'rx-memo', scriptName: '备忘录美化面板', findRegex: '/<memo>/g', replaceString: '<div>' + 'x'.repeat(2200) + '</div>', disabled: false, placement: [2] },
                    ],
                },
            },
        });
        await fs.writeFile(path.join(charsDir, '冷脸同桌.png'), pngBuf);

        // Shallow /api/characters/all omits alternate_greetings and first_mes (mirrors real ST 1.19.1)
        const shallowAll = [
            {
                avatar: '冷脸同桌.png',
                name: '冷脸同桌',
                date_added: 1760000000000,
                data: {
                    name: '冷脸同桌',
                    extensions: { world: '云端备忘录世界书' },
                },
            },
        ];

        const externalWebappCard = {
            avatar: '租借男友.png',
            name: '租借男友',
            data: {
                name: '租借男友',
                first_mes: '<div class="shell">破产千金手机客户端启动中……</div>',
                alternate_greetings: ['开场一：手机响起第一条派单提醒。'],
                extensions: {
                    world: '是好男孩吗我问你',
                    regex_scripts: [
                        {
                            id: 'rx-phone',
                            scriptName: '全屏手机前端',
                            findRegex: '/<phone>/g',
                            replaceString: `<div id="app"></div><script>$('body').load('https://cdn.jsdelivr.net/gh/example/rent-bf/index.html');</script>${' '.repeat(2100)}`,
                            disabled: false,
                            placement: [2],
                        },
                    ],
                },
            },
        };

        const fakeHttp = {
            async get(route) {
                if (route === '/api/extensions/discover') return [{ name: 'third-party/JS-Slash-Runner' }];
                return [];
            },
            async download() { return Buffer.alloc(0); },
            async post(route, body) {
                if (route === '/api/characters/all') return structuredClone(shallowAll);
                if (route === '/api/characters/get' && body?.avatar_url === '租借男友.png') return structuredClone(externalWebappCard);
                if (route === '/api/settings/get') return { settings: JSON.stringify({ extension_settings: { character_allowed_regex: ['租借男友.png'], disabledExtensions: [] } }) };
                if (route === '/api/groups/all') return [];
                throw new Error(`Unexpected ${route}`);
            },
        };

        const plane = new StInspectionPlane(
            { baseUrl: 'http://127.0.0.1:8000', configPath: tmp, mcpRoot: tmp, projectRoot: tmp, stRoot: tmp, runtimeMode: 'vanilla-st', userDataRoot: tmp },
            fakeHttp,
        );

        const listed = await plane.listCharacters();
        assert.equal(listed.count, 1);
        assert.equal(listed.characters[0].alternateGreetingCount, 15);
        assert.ok(listed.characters[0].firstMesPreview.includes('冷脸同桌的云端备忘录'), `Got: ${listed.characters[0].firstMesPreview}`);
        assert.ok(!listed.characters[0].firstMesPreview.includes('.nav-card'));

        const inspected = await plane.inspectCharacter('租借男友.png');
        assert.equal(inspected.uiKind, 'external-webapp');
        assert.ok(inspected.externalUrls.includes('https://cdn.jsdelivr.net/gh/example/rent-bf/index.html'));
        assert.ok(inspected.visibleTextSummary.firstMesVisibleText.includes('破产千金手机客户端启动中'));

        const byPath = await plane.inspectCharacter('租借男友.png', { jsonPath: 'data.extensions.world' });
        assert.equal(byPath.value, '是好男孩吗我问你');
        await assert.rejects(
            plane.inspectCharacter('租借男友.png', { jsonPath: 'data.__proto__.evil' }),
            { code: 'NORA_JSON_PATH_FORBIDDEN' },
        );
    } finally {
        await fs.rm(tmp, { recursive: true, force: true });
    }
});

test('st.chat.read_recent returns redacted chatMetadata and per-message runtimeMeta (empty, dummy, unrendered tags, extra/customExtra)', async () => {
    const { readRecentVanillaChat } = await import('../dist/st/chat-reader.js');
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'st-chat-runtime-'));
    try {
        const chatDir = path.join(tmp, 'chats', 'CatGod');
        await fs.mkdir(chatDir, { recursive: true });
        const chatFile = path.join(chatDir, 'latest.jsonl');
        await fs.writeFile(
            chatFile,
            [
                JSON.stringify({
                    user_name: 'Player',
                    character_name: 'CatGod',
                    chat_metadata: {
                        world_info: 'ManorLore',
                        catgod_mode: 'theatre',
                        api_key: 'sk-header-secret-leak',
                    },
                }),
                JSON.stringify({
                    name: 'Player',
                    is_user: true,
                    mes: '进入大厅。',
                }),
                JSON.stringify({
                    name: 'CatGod',
                    is_user: false,
                    mes: '<UpdateVariable><StatusPlaceHolderImpl/>正文被吞了</UpdateVariable>',
                    swipe_id: 1,
                    swipes: ['第一页', '<UpdateVariable><StatusPlaceHolderImpl/>正文被吞了</UpdateVariable>'],
                    extra: {
                        api: 'openai',
                        model: 'deepseek-v4-flash',
                        reasoning: '我先检查一下当前是不是场外聊天模式，然后决定输出什么。',
                        catgod_oracle: { mode: 'chat', secret_token: 'sk-extra-secret-999' },
                    },
                }),
                JSON.stringify({
                    name: 'CatGod',
                    is_user: false,
                    mes: 'dummy',
                    extra: {
                        api: 'openai',
                        model: 'deepseek-v4-flash',
                        reasoning: 'R'.repeat(300),
                        catgod_oracle: { mode: 'chat' },
                    },
                }),
                JSON.stringify({
                    name: 'CatGod',
                    is_user: false,
                    mes: '   ',
                    extra: {
                        api: 'openai',
                        model: 'deepseek-v4-flash',
                    },
                }),
            ].join('\n') + '\n',
        );

        const res = await readRecentVanillaChat({ userDataRoot: tmp }, { character: 'CatGod', limit: 10, maxChars: 6000 });
        assert.equal(res.status, 'ready');
        const rawStr = JSON.stringify(res);
        assert.ok(rawStr.length <= 6000);
        assert.equal(rawStr.includes('sk-header-secret-leak'), false);
        assert.equal(rawStr.includes('sk-extra-secret-999'), false);
        assert.equal(res.chatMetadata.world_info, 'ManorLore');
        assert.equal(res.chatMetadata.catgod_mode, 'theatre');

        const msgTags = res.messages[1];
        assert.equal(msgTags.runtimeMeta.isEmptyText, false);
        assert.equal(msgTags.runtimeMeta.isPlaceholderLike, false);
        assert.ok(msgTags.runtimeMeta.unrenderedTags.includes('UpdateVariable'));
        assert.ok(msgTags.runtimeMeta.unrenderedTags.includes('StatusPlaceHolderImpl'));
        assert.equal(msgTags.runtimeMeta.swipeId, 1);
        assert.equal(msgTags.runtimeMeta.swipeCount, 2);
        assert.equal(msgTags.runtimeMeta.model, 'deepseek-v4-flash');
        assert.equal(msgTags.runtimeMeta.hasReasoning, true);
        assert.ok(msgTags.runtimeMeta.reasoningChars > 10);
        assert.equal(msgTags.runtimeMeta.customExtra.catgod_oracle.mode, 'chat');

        const msgDummy = res.messages[2];
        assert.equal(msgDummy.runtimeMeta.isEmptyText, false);
        assert.equal(msgDummy.runtimeMeta.isPlaceholderLike, true);
        assert.equal(msgDummy.runtimeMeta.customExtra.catgod_oracle.mode, 'chat');

        const msgEmpty = res.messages[3];
        assert.equal(msgEmpty.runtimeMeta.isEmptyText, true);
        assert.equal(msgEmpty.runtimeMeta.isPlaceholderLike, true);
    } finally {
        await fs.rm(tmp, { recursive: true, force: true });
    }
});

test('st.preset.inspect (700KB+ preset) L1 <=12KB with promptDirectory/extensionsSummary + L2 extensionKey/scriptName/query/jsonPath + st.config.inspect jsonPath', async () => {
    const { StPresetsRegexQrPlane } = await import('../dist/st/presets-regex-qr-plane.js');
    const { StAdvancedModulesPlane } = await import('../dist/st/advanced-modules-plane.js');
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'st-preset-xray-'));
    try {
        const oaiDir = path.join(tmp, 'OpenAI Settings');
        await fs.mkdir(oaiDir, { recursive: true });

        const prompts = Array.from({ length: 65 }, (_, i) => ({
            identifier: `p_${i}`,
            name: i === 2 ? '剧场模式控制块' : `系统规则块_${i}`,
            role: 'system',
            content: i === 1
                ? '此处需要填写：[请填写你的专属世界观设定] 才能生效。'
                : (i === 2 ? '开启剧场模式后禁止输出场外聊天内容。' + '规则说明'.repeat(400) : `规则正文_${i}_` + '长文本段落'.repeat(300)),
        }));
        const promptOrder = [{
            character_id: 100001,
            order: prompts.map((p, i) => ({ identifier: p.identifier, enabled: i < 40 })),
        }];

        const heavyPreset = {
            temperature: 0.9,
            top_p: 0.95,
            openai_max_context: 65536,
            openai_max_tokens: 4096,
            stream_openai: true,
            function_calling: true,
            custom_prompt_post_processing: 'merge',
            prompts,
            prompt_order: promptOrder,
            extensions: {
                SPreset: {
                    enabled: true,
                    OutputPreprocessing: {
                        enabled: true,
                        mode: 'theatre',
                        rules: [{ name: 'strip-ooc', pattern: '.*' }],
                        megaArchive: 'Z'.repeat(650000),
                    },
                    PromptControl: {
                        enabled: false,
                        notes: 'Disabled control block',
                    },
                },
                tavern_helper: {
                    scripts: [
                        {
                            type: 'script',
                            value: {
                                id: 'th-menu-1',
                                name: '小猫之神菜单',
                                enabled: true,
                                content: '// 小猫之神菜单脚本\nconsole.log("剧场模式切换");\n' + 'a'.repeat(5000),
                            },
                        },
                    ],
                },
                regex_scripts: [
                    {
                        id: 'prx-1',
                        scriptName: '预设正文过滤',
                        findRegex: '/<ooc>.*?<\\/ooc>/gs',
                        replaceString: '',
                        disabled: false,
                        placement: [2],
                    },
                ],
            },
        };
        const rawBytes = JSON.stringify(heavyPreset).length;
        assert.ok(rawBytes > 700000, `Expected >700KB preset, got ${rawBytes}`);
        await fs.writeFile(path.join(oaiDir, '小猫之神.json'), JSON.stringify(heavyPreset));

        const fakeHttp = {
            async get() { return []; },
            async post() { return { settings: JSON.stringify({}) }; },
            async download() { return Buffer.alloc(0); },
        };
        const plane = new StPresetsRegexQrPlane({ userDataRoot: tmp, stateRoot: tmp }, fakeHttp);

        // L1 overview <= 12000 chars
        const l1 = await plane.inspectPreset({ name: '小猫之神', apiId: 'openai' });
        const l1Str = JSON.stringify(l1);
        assert.ok(l1Str.length <= 12000, `Expected L1 <=12000 chars, got ${l1Str.length}`);
        assert.equal(l1.coreSettings.function_calling, true);
        assert.equal(l1.coreSettings.stream_openai, true);
        assert.equal(l1.coreSettings.custom_prompt_post_processing, 'merge');
        assert.ok(Array.isArray(l1.placeholderWarnings) && l1.placeholderWarnings.length >= 1);
        assert.ok(Array.isArray(l1.promptDirectory) && l1.promptDirectory.length >= 20);
        assert.ok(l1.extensionsSummary.extensionKeys.includes('SPreset'));
        assert.ok(l1.extensionsSummary.extensionKeys.includes('tavern_helper'));
        assert.equal(l1.extensionsSummary.tavernHelperScripts.count, 1);
        assert.equal(l1.extensionsSummary.tavernHelperScripts.scripts[0].name, '小猫之神菜单');
        assert.equal(l1.extensionsSummary.regexScripts.count, 1);
        assert.equal(l1.extensionsSummary.modules.SPreset.enabled, true);

        // L2 extensionKey drill-down
        const extL2 = await plane.inspectPreset({ name: '小猫之神', extensionKey: 'SPreset.OutputPreprocessing' });
        assert.ok(JSON.stringify(extL2).length <= 12000);
        assert.equal(extL2.value.enabled, true);
        assert.equal(extL2.value.mode, 'theatre');
        assert.equal(extL2.value.megaArchive.folded, true);

        // L2 scriptName drill-down
        const scriptL2 = await plane.inspectPreset({ name: '小猫之神', scriptName: '菜单' });
        assert.ok(JSON.stringify(scriptL2).length <= 12000);
        assert.equal(scriptL2.matches.length, 1);
        assert.equal(scriptL2.matches[0].name, '小猫之神菜单');
        assert.ok(scriptL2.matches[0].content.includes('剧场模式切换'));

        // L2 query search across prompts + scripts
        const queryL2 = await plane.inspectPreset({ name: '小猫之神', query: '剧场模式' });
        assert.ok(JSON.stringify(queryL2).length <= 12000);
        assert.ok(queryL2.promptMatches.some((m) => m.identifier === 'p_2'));
        assert.ok(queryL2.scriptMatches.some((m) => m.name === '小猫之神菜单'));

        // L2 jsonPath + prototype pollution hard reject
        const pathL2 = await plane.inspectPreset({ name: '小猫之神', jsonPath: 'extensions.SPreset.OutputPreprocessing.mode' });
        assert.equal(pathL2.value, 'theatre');
        await assert.rejects(
            plane.inspectPreset({ name: '小猫之神', jsonPath: 'extensions.__proto__.polluted' }),
            { code: 'NORA_JSON_PATH_FORBIDDEN' },
        );
        await assert.rejects(
            plane.inspectPreset({ name: '小猫之神', extensionKey: 'SPreset.constructor.prototype' }),
            { code: 'NORA_JSON_PATH_FORBIDDEN' },
        );
        await assert.rejects(
            plane.inspectPreset({ name: '小猫之神', jsonPath: 'extensions.missingKey' }),
            { code: 'NORA_JSON_PATH_NOT_FOUND' },
        );

        // st.config.inspect jsonPath + prototype pollution guard
        const cfgPath = path.join(tmp, 'config.yaml');
        await fs.writeFile(cfgPath, 'port: 8000\nperformance:\n  memoryCacheCapacity: 100mb\nbasicAuthUser:\n  password: super-secret-pw\n');
        const adv = new StAdvancedModulesPlane({ userDataRoot: tmp, stateRoot: tmp, configPath: cfgPath }, fakeHttp);
        const cfgPathRes = await adv.inspectStConfig({ jsonPath: 'performance.memoryCacheCapacity' });
        assert.equal(cfgPathRes.value, '100mb');
        await assert.rejects(
            adv.inspectStConfig({ jsonPath: '__proto__.polluted' }),
            { code: 'NORA_JSON_PATH_FORBIDDEN' },
        );
        await assert.rejects(
            adv.inspectStConfig({ jsonPath: 'basicAuthUser.password' }),
            { code: 'NORA_JSON_PATH_NOT_FOUND' },
        );
    } finally {
        await fs.rm(tmp, { recursive: true, force: true });
    }
});

test('st.play.snapshot aggregates 4 layers in one call <=12KB, <150ms, auto-resolves target, and shields constant:false spoiler text', async (t) => {
    const { buildAuthoredCardPng } = await import('../dist/st/card-authoring.js');

    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-play-snap-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const dataRoot = path.join(root, 'vanilla-st');
    const userDataRoot = path.join(dataRoot, 'default-user');
    const stRoot = path.join(root, 'st-app');
    const logsDir = path.join(root, 'logs');
    const configPath = path.join(root, 'runtime', 'config.yaml');

    for (const dir of [
        path.join(userDataRoot, 'characters'),
        path.join(userDataRoot, 'chats', '冷脸同桌'),
        path.join(userDataRoot, 'OpenAI Settings'),
        stRoot,
        logsDir,
        path.dirname(configPath),
    ]) {
        await fs.mkdir(dir, { recursive: true });
    }
    await fs.writeFile(path.join(stRoot, 'package.json'), JSON.stringify({ name: 'sillytavern', version: '1.19.1' }));

    const heavyCss = `<style>${'.panel { border: 1px solid #333; margin: 2px; }\n'.repeat(260)}</style>`;
    const firstMes = `${heavyCss}<div class="nav"><h1>云端备忘录导航页</h1><p>开局请翻页选路线，0/30/31号世界书为可选开关。</p></div>`;
    const altGreetings = Array.from({ length: 15 }, (_, i) =>
        `<style>.x{color:#000}</style><p>分支${i + 1}：雨天教室第${i + 1}页开局。</p>`,
    );

    const card1 = {
        avatar: '冷脸同桌.png',
        name: '冷脸同桌',
        date_added: 1760000001000,
        data: {
            name: '冷脸同桌',
            creator: 'AuthorA',
            creator_notes: '完整作者说明：0号/30号/31号开关可自由启停；状态栏正则可切纯文字。',
            first_mes: firstMes,
            alternate_greetings: altGreetings,
            extensions: {
                world: '云端备忘录世界书',
                regex_scripts: [
                    { id: 'rx-1', scriptName: '备忘录面板', findRegex: '/<memo>/g', replaceString: '<div>' + 'M'.repeat(2100) + '</div>', disabled: false, placement: [2] },
                ],
                tavern_helper: {
                    scripts: [{ type: 'script', value: { id: 'th-1', name: '备忘录同步', enabled: true, content: 'console.log(1);' } }],
                },
            },
        },
    };
    const card2 = {
        avatar: '租借男友.png',
        name: '租借男友',
        date_added: 1760000002000,
        data: {
            name: '租借男友',
            creator_notes: '',
            first_mes: '<div>破产开局</div>',
            alternate_greetings: [],
            extensions: {
                world: '是好男孩吗我问你',
                regex_scripts: [
                    { id: 'rx-phone', scriptName: '外部手机界面', findRegex: '/.*/g', replaceString: `$('body').load('https://cdn.jsdelivr.net/gh/demo/phone/app.html');${' '.repeat(2100)}`, disabled: false, placement: [2] },
                ],
            },
        },
    };

    await fs.writeFile(path.join(userDataRoot, 'characters', '冷脸同桌.png'), buildAuthoredCardPng({ name: '冷脸同桌', data: card1.data }));
    await fs.writeFile(path.join(userDataRoot, 'characters', '租借男友.png'), buildAuthoredCardPng({ name: '租借男友', data: card2.data }));

    // Seed active chat for 冷脸同桌
    await fs.writeFile(
        path.join(userDataRoot, 'chats', '冷脸同桌', 'session1.jsonl'),
        [
            JSON.stringify({ user_name: 'Player', character_name: '冷脸同桌', chat_metadata: { note_depth: 4 } }),
            JSON.stringify({ name: 'Player', is_user: true, mes: '开始新游戏' }),
            JSON.stringify({
                name: '冷脸同桌',
                is_user: false,
                mes: '<UpdateVariable>正文</UpdateVariable>',
                extra: { api: 'openai', model: 'deepseek-v4-flash', reasoning: '思考内容', catgod_oracle: { mode: 'story' } },
            }),
        ].join('\n') + '\n',
    );

    // Seed active preset
    await fs.writeFile(
        path.join(userDataRoot, 'OpenAI Settings', 'CatGodPreset.json'),
        JSON.stringify({
            temperature: 0.85,
            openai_max_context: 32768,
            openai_max_tokens: 4096,
            stream_openai: true,
            function_calling: true,
            custom_prompt_post_processing: 'merge',
            prompts: [{ identifier: 'main', name: 'Main', role: 'system', content: 'Be creative.' }],
            prompt_order: [{ character_id: 100001, order: [{ identifier: 'main', enabled: true }] }],
            extensions: {
                SPreset: { enabled: true, OutputPreprocessing: { enabled: true } },
            },
        }),
    );

    const SPOILER_TWIST = '三亿债务其实是假的，裴今歌早就替你还清了';
    const worldbooks = {
        '云端备忘录世界书': {
            entries: {
                '0': { uid: 0, comment: '<!-- ACU_SKILL_META:{"k":1} --> 0号基础规则', constant: true, disable: false, key: [], content: '基础规则：每天课间可写一条云端备忘录。' },
                '30': { uid: 30, comment: '30号隐藏真相开关', constant: false, disable: false, key: ['三亿', '债务'], content: `绝对剧透内容：${SPOILER_TWIST}` },
                '31': { uid: 31, comment: '31号纯糖模式', constant: false, disable: true, key: ['纯糖'], content: '未开启的可选剧情正文。' },
            },
            originalData: { giant: 'X'.repeat(180000) },
        },
        '是好男孩吗我问你': {
            entries: {
                '1': { uid: 1, comment: '开局时间线', constant: true, disable: false, key: [], content: '10月8日注册，10月9日起接单。' },
                '2': { uid: 2, comment: '幕后核心反转', constant: false, disable: false, key: ['债务', '真相'], content: SPOILER_TWIST },
            },
            originalData: { giant: 'Y'.repeat(220000) },
        },
    };

    const settings = {
        main_api: 'openai',
        world_info: { globalSelect: [] },
        oai_settings: {
            chat_completion_source: 'openai',
            openai_model: 'deepseek-v4-flash',
            preset_settings_openai: 'CatGodPreset',
        },
        extension_settings: {
            disabledExtensions: [],
            character_allowed_regex: ['冷脸同桌.png'],
            tavern_helper: {
                render: { enabled: true },
                script: { enabled: { global: true, characters: ['冷脸同桌.png'] }, popuped: { characters: [] } },
            },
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
        if (req.url === '/csrf-token') { res.end(JSON.stringify({ token: 'csrf-snap' })); return; }
        if (req.url === '/api/extensions/discover') { res.end(JSON.stringify([{ name: 'third-party/JS-Slash-Runner' }])); return; }
        const raw = await readBody(req);
        const body = raw ? JSON.parse(raw) : {};
        if (req.url === '/api/settings/get') { res.end(JSON.stringify({ settings: JSON.stringify(settings) })); return; }
        if (req.url === '/api/characters/all') { res.end(JSON.stringify([card1, card2])); return; }
        if (req.url === '/api/characters/get') {
            const found = [card1, card2].find((c) => c.avatar === body.avatar_url);
            res.end(JSON.stringify(found || { error: true }));
            return;
        }
        if (req.url === '/api/worldinfo/list') { res.end(JSON.stringify(Object.keys(worldbooks).map((name) => ({ file_id: name, name })))); return; }
        if (req.url === '/api/worldinfo/get') { res.end(JSON.stringify(worldbooks[body.name] || { entries: {} })); return; }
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
            ST_MCP_MODE: 'read-only',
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
    const client = new Client({ name: 'play-snap-client', version: '0.1.0' });
    await client.connect(transport);
    t.after(() => client.close().catch(() => {}));

    // 1. Auto-resolve target (picks latest active chat character 冷脸同桌)
    const t0 = Date.now();
    const res1 = await client.callTool({ name: 'st.play.snapshot', arguments: {} });
    const elapsed1 = Date.now() - t0;
    assert.equal(res1.isError === true, false, res1.content?.[0]?.text);
    const snap1Text = res1.content[0].text;
    assert.ok(snap1Text.length <= 12000, `Snapshot must be <=12000 chars, got ${snap1Text.length}`);
    assert.ok(elapsed1 < 1500, `Snapshot stdio call took too long: ${elapsed1}ms`);
    assert.equal(snap1Text.includes(SPOILER_TWIST), false, 'Snapshot MUST NOT leak constant:false triggered plot twist content!');

    const snap1 = JSON.parse(snap1Text);
    assert.equal(snap1.schema, 'st-play-snapshot/v1');
    assert.equal(snap1.target.avatar, '冷脸同桌.png');
    assert.equal(snap1.target.resolvedBy, 'latest-active-chat');
    assert.ok(Array.isArray(snap1.recentCandidates) && snap1.recentCandidates.length === 2);

    // Layer 1: cardOpening
    assert.ok(snap1.cardOpening.creatorNotes.includes('0号/30号/31号开关'));
    assert.equal(snap1.cardOpening.firstGreeting.uiKind, 'inline-html');
    assert.ok(snap1.cardOpening.firstGreeting.visibleText.includes('云端备忘录导航页'));
    assert.ok(!snap1.cardOpening.firstGreeting.visibleText.includes('.panel'));
    assert.equal(snap1.cardOpening.alternateGreetings.count, 15);
    assert.equal(snap1.cardOpening.alternateGreetings.items.length, 15);
    assert.ok(snap1.cardOpening.alternateGreetings.items[14].visiblePreview.includes('分支15'));

    // Layer 2: components
    assert.equal(snap1.components.runtimeReadiness.cardProfile, 'heavy-frontend');
    assert.equal(snap1.components.regexScripts.length, 1);
    assert.equal(snap1.components.tavernHelperScripts.length, 1);

    // Layer 3: worldbook anti-spoiler catalog
    assert.equal(snap1.worldbook.primaryBook, '云端备忘录世界书');
    assert.equal(snap1.worldbook.exists, true);
    assert.equal(snap1.worldbook.directory.length, 3);
    assert.equal(snap1.worldbook.directory[0].title, '0号基础规则');
    assert.equal(snap1.worldbook.directory[0].triggerMode, 'constant');
    assert.equal(snap1.worldbook.directory[1].triggerMode, 'keyword');
    assert.equal(snap1.worldbook.constantRulesPreview.length, 1);
    assert.ok(snap1.worldbook.constantRulesPreview[0].preview.includes('每天课间可写一条云端备忘录'));

    // Layer 4: sessionAndPreset
    assert.equal(snap1.sessionAndPreset.latestChat.recentMessages.length, 2);
    assert.ok(snap1.sessionAndPreset.latestChat.recentMessages[1].runtimeMeta.unrenderedTags.includes('UpdateVariable'));
    assert.equal(snap1.sessionAndPreset.latestChat.recentMessages[1].runtimeMeta.customExtra.catgod_oracle.mode, 'story');
    assert.equal(snap1.sessionAndPreset.connection.model, 'deepseek-v4-flash');
    assert.equal(snap1.sessionAndPreset.activePreset.name, 'CatGodPreset');
    assert.equal(snap1.sessionAndPreset.activePreset.coreSettings.function_calling, true);
    assert.ok(snap1.sessionAndPreset.activePreset.extensionsSummary.extensionKeys.includes('SPreset'));

    // 2. Explicit avatar lookup for external-webapp card 租借男友
    const res2 = await client.callTool({ name: 'st.play.snapshot', arguments: { avatar: '租借男友' } });
    assert.equal(res2.isError === true, false, res2.content?.[0]?.text);
    const snap2Text = res2.content[0].text;
    assert.ok(snap2Text.length <= 12000);
    assert.equal(snap2Text.includes(SPOILER_TWIST), false, 'Snapshot MUST shield constant:false spoiler on 租借男友');
    const snap2 = JSON.parse(snap2Text);
    assert.equal(snap2.target.avatar, '租借男友.png');
    assert.equal(snap2.target.resolvedBy, 'explicit-avatar');
    assert.equal(snap2.cardOpening.firstGreeting.uiKind, 'external-webapp');
    assert.ok(snap2.components.externalUrls.includes('https://cdn.jsdelivr.net/gh/demo/phone/app.html'));
    assert.equal(snap2.worldbook.constantRulesPreview.length, 1);
    assert.ok(snap2.worldbook.constantRulesPreview[0].preview.includes('10月8日注册'));
});

test('Stage 1 deep-review edge guards: preset identifier/L1/scriptName/maxChars<=24KB, worldbook.entries giant single entry/maxChars<=24KB, play.snapshot orphan chat + enabledPromptCount + fallbackFromOai redaction + array entries + legacy block', async (t) => {
    const { StPresetsRegexQrPlane } = await import('../dist/st/presets-regex-qr-plane.js');
    const { StInspectionPlane } = await import('../dist/st/inspection-plane.js');
    const { buildPlaySnapshot } = await import('../dist/st/play-snapshot.js');

    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-deep-edge-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const userDataRoot = path.join(root, 'default-user');
    await fs.mkdir(path.join(userDataRoot, 'OpenAI Settings'), { recursive: true });
    await fs.mkdir(path.join(userDataRoot, 'chats', '已删幽灵角色'), { recursive: true });
    await fs.mkdir(path.join(userDataRoot, 'chats', '次新活跃角色'), { recursive: true });

    // 1. st.preset.inspect: 30KB identifier prompt, 20 huge custom extensions in L1, giant scriptName, and maxChars: 60000 clamp <= 24000
    const hugeExtensions = {};
    for (let i = 0; i < 20; i += 1) {
        const subObj = {};
        for (let j = 0; j < 15; j += 1) {
            subObj[`VeryLongCustomSubModuleConfigurationKeyName_${i}_${j}_ExtraPaddingText`] = {
                enabled: true,
                rules: 'R'.repeat(600),
            };
        }
        hugeExtensions[`CustomExtensionNamespace_${i}_WithLongIdentifierName`] = subObj;
    }
    hugeExtensions.tavern_helper = {
        scripts: Array.from({ length: 6 }, (_, i) => ({
            type: 'script',
            value: {
                id: `huge-script-${i}`,
                name: `超级脚本_${i}_${'长名'.repeat(120)}`,
                enabled: true,
                folder: '目录'.repeat(100),
                content: 'S'.repeat(10000),
            },
        })),
    };

    const giantPreset = {
        temperature: 0.8,
        openai_max_context: 32768,
        openai_max_tokens: 4096,
        stream_openai: true,
        function_calling: false,
        prompts: [
            { identifier: 'giant_block', name: 'Giant 30KB Block', role: 'system', content: 'P'.repeat(30000) },
            ...Array.from({ length: 11 }, (_, i) => ({
                identifier: `blk_${i}`,
                name: `Block ${i}`,
                role: 'system',
                content: `Prompt body ${i}`,
            })),
        ],
        prompt_order: [{
            character_id: 100001,
            order: [
                { identifier: 'giant_block', enabled: true },
                ...Array.from({ length: 11 }, (_, i) => ({ identifier: `blk_${i}`, enabled: i < 6 })),
            ],
        }],
        extensions: hugeExtensions,
    };
    await fs.writeFile(
        path.join(userDataRoot, 'OpenAI Settings', 'HugePreset.json'),
        JSON.stringify(giantPreset),
    );

    const presetPlane = new StPresetsRegexQrPlane({ userDataRoot, stateRoot: root }, { post: async () => ({}) });

    const idRes = await presetPlane.inspectPreset({ name: 'HugePreset', identifier: 'giant_block' });
    const idJson = JSON.stringify(idRes);
    assert.ok(idJson.length <= 12000, `preset inspect identifier must be <=12000 chars, got ${idJson.length}`);
    assert.equal(idRes.ok, true);
    assert.equal(idRes.filteredByIdentifier, 'giant_block');
    assert.equal(idRes.truncated, true);

    const l1Res = await presetPlane.inspectPreset({ name: 'HugePreset' });
    const l1Json = JSON.stringify(l1Res);
    assert.ok(l1Json.length <= 12000, `preset inspect L1 with 20 huge extensions must be <=12000 chars, got ${l1Json.length}`);
    assert.equal(l1Res.ok, true);
    assert.equal(l1Res.truncated, true);

    const scriptRes = await presetPlane.inspectPreset({ name: 'HugePreset', scriptName: '超级脚本' });
    const scriptJson = JSON.stringify(scriptRes);
    assert.ok(scriptJson.length <= 12000, `preset inspect scriptName must be <=12000 chars, got ${scriptJson.length}`);
    assert.equal(scriptRes.ok, true);

    const clampPresetRes = await presetPlane.inspectPreset({ name: 'HugePreset', identifier: 'giant_block', maxChars: 60000 });
    const clampPresetJson = JSON.stringify(clampPresetRes);
    assert.ok(clampPresetJson.length <= 24000, `non-full preset inspect maxChars:60000 must clamp <=24000, got ${clampPresetJson.length}`);

    // 2. st.worldbook.entries & inspect: single entry with giant comment + hundreds of keys (>15KB), and maxChars:60000 clamp <=24000
    const giantWb = {
        entries: {
            '7': {
                uid: 7,
                comment: '超长备注_'.repeat(3000),
                key: Array.from({ length: 400 }, (_, i) => `keyword_item_${i}_${'k'.repeat(20)}`),
                keysecondary: Array.from({ length: 100 }, (_, i) => `sec_${i}_${'s'.repeat(15)}`),
                constant: false,
                disable: false,
                content: 'C'.repeat(35000),
            },
        },
        originalData: { raw: 'O'.repeat(80000) },
    };
    const wbInspector = new StInspectionPlane(
        { runtimeMode: 'vanilla-st', userDataRoot },
        { post: async () => giantWb },
    );

    const wbEntriesRes = await wbInspector.listWorldbookEntries('GiantBook', { uid: 7 });
    const wbEntriesJson = JSON.stringify(wbEntriesRes);
    assert.ok(wbEntriesJson.length <= 12000, `worldbook.entries uid with giant comment/keys must be <=12000 chars, got ${wbEntriesJson.length}`);
    assert.equal(wbEntriesRes.truncated, true);

    const wbEntriesClamp = await wbInspector.listWorldbookEntries('GiantBook', { uid: 7, maxChars: 60000 });
    assert.ok(JSON.stringify(wbEntriesClamp).length <= 24000, `worldbook.entries non-full maxChars:60000 must clamp <=24000, got ${JSON.stringify(wbEntriesClamp).length}`);

    const wbInspectClamp = await wbInspector.inspectWorldbook('GiantBook', { uid: 7, maxChars: 60000 });
    assert.ok(JSON.stringify(wbInspectClamp).length <= 24000, `worldbook.inspect non-full maxChars:60000 must clamp <=24000, got ${JSON.stringify(wbInspectClamp).length}`);

    // 3. st.play.snapshot: (e) legacy mode hard block
    await assert.rejects(
        buildPlaySnapshot({ userDataRoot, runtimeMode: 'legacy' }, { post: async () => ({}) }, {}),
        { code: 'NORA_VANILLA_ST_REQUIRED' },
    );

    // Seed chats: orphan deleted character has NEWER mtime than existing character 次新活跃角色
    const validChatPath = path.join(userDataRoot, 'chats', '次新活跃角色', 'chat1.jsonl');
    const orphanChatPath = path.join(userDataRoot, 'chats', '已删幽灵角色', 'chat_newer.jsonl');
    await fs.writeFile(
        validChatPath,
        `${JSON.stringify({ user_name: 'Player', character_name: '次新活跃角色', chat_metadata: {} })}\n${JSON.stringify({ name: '次新活跃角色', is_user: false, mes: '欢迎回来。' })}\n`,
    );
    await fs.writeFile(
        orphanChatPath,
        `${JSON.stringify({ user_name: 'Player', character_name: '已删幽灵角色', chat_metadata: {} })}\n${JSON.stringify({ name: '已删幽灵角色', is_user: false, mes: '幽灵对话' })}\n`,
    );
    const oldTime = new Date(Date.now() - 60000);
    const newTime = new Date(Date.now());
    await fs.utimes(validChatPath, oldTime, oldTime);
    await fs.utimes(orphanChatPath, newTime, newTime);

    const activeCard = {
        avatar: '次新活跃角色.png',
        name: '次新活跃角色',
        date_added: 1760000001000,
        data: {
            name: '次新活跃角色',
            first_mes: '开场白正文',
            extensions: { world: '数组世界书' },
        },
    };
    const newerImportedCard = {
        avatar: '未聊新导入卡.png',
        name: '未聊新导入卡',
        date_added: 1760000009000,
        data: { name: '未聊新导入卡', first_mes: '新卡开场' },
    };
    const ARRAY_SPOILER = 'ARRAY_SPOILER_SECRET_TWIST_DO_NOT_LEAK';
    const arrayWorldbook = {
        entries: [
            { uid: 0, comment: '<!-- META --> 常驻规则', constant: true, disable: false, key: [], content: '数组世界书常驻规则内容' },
            { uid: 1, comment: '隐藏剧情反转', constant: false, disable: false, key: ['秘密'], content: ARRAY_SPOILER },
        ],
    };

    const makeFakeHttp = (presetSettingName, extraOaiPrompts = []) => ({
        get: async (endpoint) => {
            if (endpoint === '/api/extensions/discover') return [];
            return {};
        },
        post: async (endpoint, body) => {
            if (endpoint === '/api/characters/all') return [activeCard, newerImportedCard];
            if (endpoint === '/api/characters/get') {
                return [activeCard, newerImportedCard].find((c) => c.avatar === body.avatar_url) || { error: true };
            }
            if (endpoint === '/api/worldinfo/list') return [{ file_id: '数组世界书', name: '数组世界书' }];
            if (endpoint === '/api/worldinfo/get') return arrayWorldbook;
            if (endpoint === '/api/groups/all') return [];
            if (endpoint === '/api/extensions/discover') return [];
            if (endpoint === '/api/settings/get') {
                return {
                    settings: JSON.stringify({
                        main_api: 'openai',
                        oai_settings: {
                            chat_completion_source: 'openai',
                            openai_model: 'gpt-4o-mini',
                            preset_settings_openai: presetSettingName,
                            prompts: extraOaiPrompts,
                        },
                        extension_settings: { disabledExtensions: [] },
                        world_info: { globalSelect: [] },
                    }),
                };
            }
            return {};
        },
    });

    // (a) orphan chat skipped -> picks 次新活跃角色, (b) enabledPromptCount === 7 on >5-prompt preset, (d) array worldbook entries supported & spoiler shielded
    const snapA = await buildPlaySnapshot({ userDataRoot, runtimeMode: 'vanilla-st' }, makeFakeHttp('HugePreset'), {});
    const snapAText = JSON.stringify(snapA);
    assert.equal(snapA.target.avatar, '次新活跃角色.png');
    assert.equal(snapA.target.resolvedBy, 'latest-active-chat');
    assert.equal(snapA.sessionAndPreset.activePreset.promptCount, 12);
    assert.equal(snapA.sessionAndPreset.activePreset.enabledPromptCount, 7);
    assert.equal(snapA.worldbook.entryCount, 2);
    assert.equal(snapA.worldbook.directory.length, 2);
    assert.equal(snapA.worldbook.directory[0].title, '常驻规则');
    assert.equal(snapA.worldbook.constantRulesPreview.length, 1);
    assert.ok(snapA.worldbook.constantRulesPreview[0].preview.includes('数组世界书常驻规则内容'));
    assert.equal(snapAText.includes(ARRAY_SPOILER), false, 'Array worldbook must not leak constant:false plot twist');

    // (c) fallbackFromOai strips sensitive fields inside prompts
    const fakeFieldKey = ['sk', 'oai', 'fallback', '9999'].join('-');
    const fakeInlineToken = ['sk', 'fallback', 'prompt', '1234567890abcdef'].join('-');
    const snapFallback = await buildPlaySnapshot(
        { userDataRoot, runtimeMode: 'vanilla-st' },
        makeFakeHttp('NonExistentPresetFile', [
            {
                identifier: 'secret_prompt',
                name: 'Prompt With Secret',
                role: 'system',
                api_key: fakeFieldKey,
                content: `Use bearer ${fakeInlineToken} and [请填写角色名]`,
            },
        ]),
        {},
    );
    const snapFallbackText = JSON.stringify(snapFallback);
    assert.equal(snapFallback.sessionAndPreset.activePreset.source, 'oai-settings');
    assert.equal(snapFallbackText.includes(fakeFieldKey), false, 'fallbackFromOai must strip api_key field in prompts');
    assert.equal(snapFallbackText.includes(fakeInlineToken), false, 'fallbackFromOai must redact inline secret tokens in prompts');
});

test('Stage 1.3: buildOpenAiPresetOaiPatch clears residual heavy-preset extensions/flags and st.preset.save(basePresetName) supports clean Default & community clone with dual whitelist inheritance', async (t) => {
    const { buildOpenAiPresetOaiPatch } = await import('../dist/st/st-helpers.js');
    const { StPresetsRegexQrPlane } = await import('../dist/st/presets-regex-qr-plane.js');

    // 1. buildOpenAiPresetOaiPatch resets omitted extensions/function_calling/post_processing/prefill fields cleanly without touching connection
    assert.deepEqual(buildOpenAiPresetOaiPatch('Any', null), { preset_settings_openai: 'Any' });
    const cleanPatch = buildOpenAiPresetOaiPatch('Default', {
        temperature: 0.9,
        prompts: [{ identifier: 'main', name: 'Main', role: 'system', content: 'hi' }],
    });
    assert.equal(cleanPatch.preset_settings_openai, 'Default');
    assert.deepEqual(cleanPatch.extensions, {});
    assert.equal(cleanPatch.function_calling, false);
    assert.equal(cleanPatch.custom_prompt_post_processing, '');
    assert.equal(cleanPatch.assistant_prefill, '');
    assert.equal(cleanPatch.assistant_impersonation, '');
    assert.equal(cleanPatch.continue_prefill, false);
    assert.equal('custom_url' in cleanPatch, false);
    assert.equal('openai_model' in cleanPatch, false);

    // Explicitly declared preset values are preserved
    const richPatch = buildOpenAiPresetOaiPatch('CatGod', {
        function_calling: true,
        custom_prompt_post_processing: 'merge',
        assistant_prefill: '<start>',
        assistant_impersonation: '<imp>',
        continue_prefill: true,
        extensions: { SPreset: { enabled: true } },
    });
    assert.equal(richPatch.function_calling, true);
    assert.equal(richPatch.custom_prompt_post_processing, 'merge');
    assert.equal(richPatch.assistant_prefill, '<start>');
    assert.equal(richPatch.assistant_impersonation, '<imp>');
    assert.equal(richPatch.continue_prefill, true);
    assert.deepEqual(richPatch.extensions, { SPreset: { enabled: true } });

    // 2. st.preset.save with basePresetName: "Default" (case-insensitive) & community clone + whitelist inheritance
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-preset-base-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const userDataRoot = path.join(root, 'default-user');
    const oaiDir = path.join(userDataRoot, 'OpenAI Settings');
    await fs.mkdir(oaiDir, { recursive: true });

    // Seed Default.json with small upstream context/tokens (4095/300) and NO extensions
    await fs.writeFile(
        path.join(oaiDir, 'Default.json'),
        JSON.stringify({
            temperature: 1,
            openai_max_context: 4095,
            openai_max_tokens: 300,
            prompts: [
                { identifier: 'main', name: 'Main Prompt', role: 'system', system_prompt: true, content: 'Default main' },
            ],
            prompt_order: [{ character_id: 100001, order: [{ identifier: 'main', enabled: true }] }],
        }),
    );

    // Seed an already-polluted target preset to verify basePresetName overrides even when target exists
    await fs.writeFile(
        path.join(oaiDir, 'AlreadyDirty.json'),
        JSON.stringify({
            temperature: 0.5,
            function_calling: true,
            extensions: { SPreset: { enabled: true, stale: 'dirty' } },
            prompts: Array.from({ length: 40 }, (_, i) => ({ identifier: `dirty_${i}`, name: `Dirty ${i}`, role: 'system', content: 'dirty' })),
        }),
    );

    // Seed a heavy community preset CatGod.json on disk
    await fs.writeFile(
        path.join(oaiDir, 'CatGod.json'),
        JSON.stringify({
            temperature: 0.95,
            openai_max_context: 65536,
            openai_max_tokens: 4096,
            function_calling: true,
            custom_prompt_post_processing: 'merge',
            prompts: [
                { identifier: 'cat_main', name: 'CatGod Main', role: 'system', content: 'CatGod core' },
                { identifier: 'cat_style', name: 'CatGod Style', role: 'system', content: 'Style guide' },
            ],
            prompt_order: [{ character_id: 100001, order: [{ identifier: 'cat_main', enabled: true }, { identifier: 'cat_style', enabled: true }] }],
            extensions: {
                SPreset: { enabled: true, mode: 'story' },
                regex_scripts: [{ id: 'rx-cat', scriptName: 'CatRegex', findRegex: '/a/g', replaceString: 'b', disabled: false }],
                tavern_helper: { scripts: [{ type: 'script', value: { id: 'th-cat', name: 'CatHelper', enabled: true, content: 'console.log(1);' } }] },
            },
        }),
    );

    // Active settings are polluted by a heavy preset (SPreset + function_calling + prefill) with 32768/4096 context
    let liveSettings = {
        main_api: 'openai',
        oai_settings: {
            preset_settings_openai: 'DirtyHeavyActive',
            custom_url: 'https://api.example.com/v1',
            openai_model: 'deepseek-chat',
            openai_max_context: 32768,
            openai_max_tokens: 4096,
            function_calling: true,
            custom_prompt_post_processing: 'strict',
            assistant_prefill: '<dirty_prefill>',
            assistant_impersonation: '<dirty_imp>',
            continue_prefill: true,
            prompts: Array.from({ length: 50 }, (_, i) => ({ identifier: `ghost_${i}`, name: `Ghost ${i}`, role: 'system', content: 'ghost' })),
            extensions: { SPreset: { enabled: true, ghost: true } },
        },
        extension_settings: {
            preset_allowed_regex: { openai: ['CatGod'] },
            tavern_helper: {
                script: {
                    enabled: { global: true, characters: [], presets: ['CatGod'] },
                    popuped: { characters: [], presets: ['CatGod'] },
                },
            },
        },
    };

    const fakeHttp = {
        post: async (endpoint, body) => {
            if (endpoint === '/api/settings/get') return { settings: JSON.stringify(liveSettings) };
            if (endpoint === '/api/settings/save') {
                liveSettings = structuredClone(body);
                return { ok: true };
            }
            if (endpoint === '/api/presets/save') {
                await fs.writeFile(path.join(oaiDir, `${body.name}.json`), JSON.stringify(body.preset, null, 2));
                return { name: body.name };
            }
            return {};
        },
    };

    const plane = new StPresetsRegexQrPlane({ userDataRoot, stateRoot: root }, fakeHttp);

    // 2a. basePresetName: "default" (case-insensitive) produces clean 12-block/Default base, zero SPreset, preserves 32768/4096, and clears oai_settings on selectActive
    const cleanRes = await plane.savePreset({
        name: 'CleanNovelPreset',
        basePresetName: 'default',
        sampling: { temperature: 0.75 },
        selectActive: true,
        confirm: true,
    });
    assert.equal(cleanRes.ok, true);
    assert.equal(cleanRes.selectedActive, true);
    const savedClean = JSON.parse(await fs.readFile(path.join(oaiDir, 'CleanNovelPreset.json'), 'utf8'));
    assert.deepEqual(savedClean.extensions, {});
    assert.equal(savedClean.function_calling, false);
    assert.equal(savedClean.custom_prompt_post_processing, '');
    assert.equal(savedClean.assistant_prefill, '');
    assert.equal(savedClean.temperature, 0.75);
    assert.equal(savedClean.openai_max_context, 32768, 'Must preserve larger valid oai_settings context instead of dropping to 4095');
    assert.equal(savedClean.openai_max_tokens, 4096, 'Must preserve larger valid oai_settings max_tokens instead of dropping to 300');
    assert.equal(savedClean.prompts.some((p) => String(p.identifier).startsWith('ghost_')), false, 'Must not inherit ghost prompts from active dirty oai_settings');

    // Verify liveSettings.oai_settings was completely scrubbed of SPreset/function_calling/prefill while keeping connection intact
    assert.equal(liveSettings.oai_settings.preset_settings_openai, 'CleanNovelPreset');
    assert.deepEqual(liveSettings.oai_settings.extensions, {});
    assert.equal(liveSettings.oai_settings.function_calling, false);
    assert.equal(liveSettings.oai_settings.custom_prompt_post_processing, '');
    assert.equal(liveSettings.oai_settings.assistant_prefill, '');
    assert.equal(liveSettings.oai_settings.assistant_impersonation, '');
    assert.equal(liveSettings.oai_settings.continue_prefill, false);
    assert.equal(liveSettings.oai_settings.custom_url, 'https://api.example.com/v1');
    assert.equal(liveSettings.oai_settings.openai_model, 'deepseek-chat');

    // 2b. Overwriting an ALREADY EXISTING dirty preset with basePresetName: "Default" replaces it with clean base
    await plane.savePreset({
        name: 'AlreadyDirty',
        basePresetName: 'Default',
        confirm: true,
    });
    const rebuiltDirty = JSON.parse(await fs.readFile(path.join(oaiDir, 'AlreadyDirty.json'), 'utf8'));
    assert.deepEqual(rebuiltDirty.extensions, {});
    assert.equal(rebuiltDirty.function_calling, false);
    assert.equal(rebuiltDirty.prompts.some((p) => String(p.identifier).startsWith('dirty_')), false);

    // 2c. Cloning a community preset by basePresetName clones strictly from disk + inherits preset_allowed_regex & tavern_helper.script.{enabled,popuped}.presets atomically with selectActive: true
    const clonedRes = await plane.savePreset({
        name: 'CatGod_ForCardA',
        basePresetName: 'CatGod',
        sampling: { temperature: 0.7 },
        selectActive: true,
        confirm: true,
    });
    assert.equal(clonedRes.ok, true);
    assert.equal(clonedRes.selectedActive, true);
    const savedClone = JSON.parse(await fs.readFile(path.join(oaiDir, 'CatGod_ForCardA.json'), 'utf8'));
    assert.equal(savedClone.temperature, 0.7);
    assert.equal(savedClone.extensions.SPreset.mode, 'story');
    assert.equal(savedClone.prompts.length, 2);
    assert.equal(savedClone.prompts[0].identifier, 'cat_main');
    // Both selectActive AND all 3 whitelist arrays must be present without clobbering each other
    assert.equal(liveSettings.oai_settings.preset_settings_openai, 'CatGod_ForCardA');
    assert.deepEqual(liveSettings.extension_settings.preset_allowed_regex.openai, ['CatGod', 'CatGod_ForCardA']);
    assert.deepEqual(liveSettings.extension_settings.tavern_helper.script.enabled.presets, ['CatGod', 'CatGod_ForCardA']);
    assert.deepEqual(liveSettings.extension_settings.tavern_helper.script.popuped.presets, ['CatGod', 'CatGod_ForCardA']);

    // 2d. Missing basePresetName throws NORA_PRESET_NOT_FOUND
    await assert.rejects(
        plane.savePreset({ name: 'MissingClone', basePresetName: 'NoSuchPreset', confirm: true }),
        { code: 'NORA_PRESET_NOT_FOUND' },
    );

    // 2e. server.ts registers basePresetName on st.preset.save schema
    const serverSrc = await fs.readFile(path.join(mcpRoot, 'src', 'server.ts'), 'utf8');
    const saveIdx = serverSrc.indexOf('"st.preset.save"');
    assert.ok(saveIdx > 0);
    assert.match(serverSrc.slice(saveIdx, saveIdx + 1200), /\bbasePresetName\b/);
});
