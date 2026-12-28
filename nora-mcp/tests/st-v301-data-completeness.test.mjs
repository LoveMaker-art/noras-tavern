import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

test('US-003 Scene 3.1: >60-block preset L1 keeps bounded promptDirectory previews under maxChars budget', async (t) => {
    const { StPresetsRegexQrPlane, buildPresetL1Diagnostics } = await import('../dist/st/presets-regex-qr-plane.js');
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-v301-preset75-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));

    const userDataRoot = path.join(root, 'default-user');
    const oaiDir = path.join(userDataRoot, 'OpenAI Settings');
    await fs.mkdir(oaiDir, { recursive: true });

    const prompts = Array.from({ length: 75 }, (_, i) => ({
        identifier: `blk_${String(i).padStart(2, '0')}`,
        name: `规则模块_${i}`,
        role: 'system',
        content: `这是第 ${i} 号提示词模块的核心正文预览内容，用于验证超过六十个模块时不会盲裁预览。`,
    }));
    const presetObj = {
        temperature: 0.85,
        top_p: 0.95,
        openai_max_context: 65536,
        openai_max_tokens: 4096,
        stream_openai: true,
        prompts,
        prompt_order: [{
            character_id: 100001,
            order: prompts.map((p, idx) => ({ identifier: p.identifier, enabled: idx < 50 })),
        }],
        extensions: {
            regex_scripts: [],
        },
    };
    await fs.writeFile(path.join(oaiDir, 'Community75.json'), JSON.stringify(presetObj));

    // Direct buildPresetL1Diagnostics keeps preview for >60 blocks unless omitPreview: true
    const direct = buildPresetL1Diagnostics(presetObj, { maxDirectoryItems: 75, maxPreviewChars: 44 });
    assert.equal(direct.promptDirectory.length, 75);
    assert.equal(typeof direct.promptDirectory[0], 'object');
    assert.ok(typeof direct.promptDirectory[0].preview === 'string' && direct.promptDirectory[0].preview.includes('第 0 号'));
    assert.ok(typeof direct.promptDirectory[74].preview === 'string' && direct.promptDirectory[74].preview.includes('第 74 号'));

    const explicitOmit = buildPresetL1Diagnostics(presetObj, { maxDirectoryItems: 75, omitPreview: true });
    assert.equal(explicitOmit.promptDirectory[0].preview, undefined);

    // Full L1 inspectPreset on 75-block preset retains bounded preview and enforces maxChars budget
    const fakeHttp = {
        async get() { return []; },
        async post() { return { settings: JSON.stringify({}) }; },
        async download() { return Buffer.alloc(0); },
    };
    const plane = new StPresetsRegexQrPlane({ userDataRoot, stateRoot: root }, fakeHttp);

    const l1 = await plane.inspectPreset({ name: 'Community75', apiId: 'openai' });
    const l1Json = JSON.stringify(l1);
    assert.ok(l1Json.length <= 12000, `Expected default L1 <= 12000 chars, got ${l1Json.length}`);
    assert.equal(l1.promptCount, 75);
    assert.ok(Array.isArray(l1.promptDirectory) && l1.promptDirectory.length === 75);
    const itemsWithPreview = l1.promptDirectory.filter(
        (item) => item && typeof item === 'object' && typeof item.preview === 'string' && item.preview.length > 0,
    );
    assert.equal(itemsWithPreview.length, 75, 'Expected all 75 promptDirectory items to include bounded preview');
    assert.ok(itemsWithPreview[0].preview.includes('第 0 号'));

    // Tighter maxChars budget is strictly honored
    const tight = await plane.inspectPreset({ name: 'Community75', apiId: 'openai', maxChars: 4000 });
    assert.ok(JSON.stringify(tight).length <= 4000, `Expected tight L1 <= 4000 chars, got ${JSON.stringify(tight).length}`);
});

test('US-003 Scene 3.1b: 120-block (45 enabled) & 240-block (65 enabled) megapresets keep non-empty previews for ALL enabled blocks under default L1 budget', async (t) => {
    const { StPresetsRegexQrPlane, buildPresetL1Diagnostics } = await import('../dist/st/presets-regex-qr-plane.js');
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-v301-megapreset-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));

    const userDataRoot = path.join(root, 'default-user');
    const oaiDir = path.join(userDataRoot, 'OpenAI Settings');
    await fs.mkdir(oaiDir, { recursive: true });

    const makeMegaPreset = (totalBlocks, enabledCount, { regexCount = 6, scriptCount = 0, useUuidIdentifiers = false } = {}) => {
        const prompts = Array.from({ length: totalBlocks }, (_, i) => ({
            identifier: useUuidIdentifiers
                ? `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`
                : `blk_${String(i).padStart(3, '0')}`,
            name: `社区模块_${i}`,
            role: i % 11 === 0 ? 'user' : 'system',
            content: i === 0
                ? '核心世界观|禁止输出\n保持沉浸式文风与角色一致性。' + '详细规则段落。'.repeat(20)
                : `正文标记_${i}：严格遵守叙事节奏与状态栏格式。` + '扩展设定说明。'.repeat(25),
        }));
        const regexScripts = Array.from({ length: regexCount }, (_, idx) => ({
            id: `rx-uuid-0000-0000-0000-${String(idx).padStart(12, '0')}`,
            scriptName: idx < 2 ? `重前端状态栏与交互界面美化_${idx}` : `正文排版与思考链清理正则规则_${idx}`,
            findRegex: `/<tag${idx}>/g`,
            replaceString: idx < 2
                ? `<div class="ui-panel"><style>.ui-panel{color:#fff}</style>${'x'.repeat(2200)}</div>`
                : `<div>ok_${idx}</div>`,
            disabled: false,
            placement: [2],
        }));
        const tavernHelperScripts = scriptCount > 0
            ? Array.from({ length: scriptCount }, (_, idx) => ({
                id: `th-uuid-0000-0000-0000-${String(idx).padStart(12, '0')}`,
                name: `酒馆助手扩展交互脚本_${idx}`,
                enabled: idx % 2 === 0,
                content: `// helper script ${idx}\nconsole.log(${idx});\n` + '/* pad */'.repeat(20),
            }))
            : [];
        return {
            temperature: 0.9,
            top_p: 0.95,
            openai_max_context: 65536,
            openai_max_tokens: 4096,
            stream_openai: true,
            prompts,
            prompt_order: [{
                character_id: 100001,
                order: prompts.map((p, idx) => ({ identifier: p.identifier, enabled: idx < enabledCount })),
            }],
            extensions: {
                regex_scripts: regexScripts,
                ...(tavernHelperScripts.length > 0 ? { tavern_helper: { scripts: tavernHelperScripts } } : {}),
                SPreset: { enabled: true, extraBlob: 'X'.repeat(8000) },
            },
        };
    };

    const preset120 = makeMegaPreset(120, 45);
    const preset240 = makeMegaPreset(240, 65, { regexCount: 55, scriptCount: 20, useUuidIdentifiers: true });
    await fs.writeFile(path.join(oaiDir, 'Community120.json'), JSON.stringify(preset120));
    await fs.writeFile(path.join(oaiDir, 'Community240.json'), JSON.stringify(preset240));

    // Direct buildPresetL1Diagnostics: enabledOnlyPreview + compactLines cleans '|' & newlines and only previews enabled blocks
    const objEnabledOnly = buildPresetL1Diagnostics(preset120, {
        maxDirectoryItems: 120,
        maxPreviewChars: 28,
        enabledOnlyPreview: true,
    });
    assert.ok(typeof objEnabledOnly.promptDirectory[0].preview === 'string' && objEnabledOnly.promptDirectory[0].preview.length > 0);
    assert.equal(objEnabledOnly.promptDirectory[0].preview.includes('|'), false);
    assert.equal(objEnabledOnly.promptDirectory[0].preview.includes('\n'), false);
    assert.equal(objEnabledOnly.promptDirectory[45].preview, undefined, 'disabled block must omit preview when enabledOnlyPreview=true');

    const compactEnabledOnly = buildPresetL1Diagnostics(preset120, {
        maxDirectoryItems: 120,
        maxPreviewChars: 26,
        omitPreview: false,
        enabledOnlyPreview: true,
        compactLines: true,
    });
    assert.equal(typeof compactEnabledOnly.promptDirectory[0], 'string');
    assert.ok(compactEnabledOnly.promptDirectory[0].startsWith('+ blk_000|'));
    assert.ok(compactEnabledOnly.promptDirectory[0].includes('|核心世界观 禁止输出'));
    assert.equal(typeof compactEnabledOnly.promptDirectory[45], 'string');
    assert.match(compactEnabledOnly.promptDirectory[45], /^- blk_045\|社区模块_45\|\d+c$/);

    const fakeHttp = {
        async get() { return []; },
        async post() { return { settings: JSON.stringify({}) }; },
        async download() { return Buffer.alloc(0); },
    };
    const plane = new StPresetsRegexQrPlane({ userDataRoot, stateRoot: root }, fakeHttp);

    const assertAllEnabledHavePreview = (l1, totalBlocks, enabledCount, label, maxExpectedChars = 16000) => {
        const serialized = JSON.stringify(l1);
        assert.ok(serialized.length <= maxExpectedChars, `${label}: expected <= ${maxExpectedChars} chars, got ${serialized.length}`);
        assert.equal(l1.promptCount, totalBlocks);
        assert.equal(l1.promptDirectory.length, totalBlocks, `${label}: expected all ${totalBlocks} entries`);

        let enabledWithPreview = 0;
        for (const entry of l1.promptDirectory) {
            if (typeof entry === 'string') {
                if (entry.startsWith('+ ')) {
                    const parts = entry.split('|');
                    const charsIdx = parts.findIndex((seg) => /^\d+c$/.test(seg));
                    assert.ok(charsIdx >= 2, `${label}: invalid compact line ${entry}`);
                    const preview = parts.slice(charsIdx + 1).join('|').trim();
                    assert.ok(preview.length > 0, `${label}: enabled compact line lost preview: ${entry}`);
                    enabledWithPreview += 1;
                } else {
                    assert.match(entry, /^- [^|]+\|[^|]+(?:\|(?:user|assistant))?\|\d+c$/, `${label}: disabled line should omit preview: ${entry}`);
                }
            } else {
                if (entry.enabled) {
                    assert.ok(typeof entry.preview === 'string' && entry.preview.trim().length > 0, `${label}: enabled object lost preview: ${entry.identifier}`);
                    enabledWithPreview += 1;
                }
            }
        }
        assert.equal(enabledWithPreview, enabledCount, `${label}: all ${enabledCount} enabled blocks must retain non-empty preview`);
    };

    // 120-block (45 enabled) default L1
    const l1_120 = await plane.inspectPreset({ name: 'Community120', apiId: 'openai' });
    assertAllEnabledHavePreview(l1_120, 120, 45, 'Community120');

    // 240-block (65 enabled, 36-char UUID identifiers) + 55 regex_scripts + 20 tavern_helper scripts default L1 -> compact lines WITH enabled previews
    const l1_240 = await plane.inspectPreset({ name: 'Community240', apiId: 'openai' });
    assertAllEnabledHavePreview(l1_240, 240, 65, 'Community240', 22000);
    assert.equal(l1_240.promptDirectoryFormat, '+/- identifier|name|role?(if!=system)|chars|preview?(if enabled)');
    assert.equal(l1_240.omittedPromptDirectoryCount, undefined);
    assert.ok(l1_240.promptDirectory[0].startsWith('+ 00000000-0000-4000-8000-000000000000|'));
    assert.equal(l1_240.presetRegexDirectory.length, 55);
    assert.equal(l1_240.presetScriptDirectory.length, 20);
    assert.equal(l1_240.extensionsSummary.regexScripts.count, 55);
    assert.equal(l1_240.extensionsSummary.tavernHelperScripts.count, 20);
    assert.ok(l1_240.extensionsSummary.regexScripts.scripts.length <= 8);
    assert.ok(l1_240.extensionsSummary.regexScripts.scripts.some((r) => r.id === 'rx-uuid-0000-0000-0000-000000000000' && r.isHeavyFrontendHtml === true));
    assert.ok(l1_240.extensionsSummary.regexScripts.scripts.some((r) => r.id === 'rx-uuid-0000-0000-0000-000000000001' && r.isHeavyFrontendHtml === true));
    assert.ok(l1_240.extensionsSummary.tavernHelperScripts.scripts.length <= 8);

    // Extreme small custom maxChars (2000) still honors budget via final omitPreview fallback
    const extreme = await plane.inspectPreset({ name: 'Community240', apiId: 'openai', maxChars: 2000 });
    assert.ok(JSON.stringify(extreme).length <= 2000, `Expected extreme small L1 <= 2000 chars, got ${JSON.stringify(extreme).length}`);
    assert.equal(extreme.promptDirectoryFormat, '+/- identifier|name|role?(if!=system)|chars');
});

test('US-003 Scene 3.2a: st.chat.read_recent extracts & redacts native floor message.variables (array by swipe_id and plain object)', async (t) => {
    const { readRecentVanillaChat } = await import('../dist/st/chat-reader.js');
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-v301-chatvars-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));

    const userDataRoot = path.join(root, 'default-user');
    const chatDir = path.join(userDataRoot, 'chats', 'Xuanpin');
    await fs.mkdir(chatDir, { recursive: true });

    const lines = [
        JSON.stringify({ user_name: 'Player', character_name: 'Xuanpin', chat_metadata: { variables: {} } }),
        JSON.stringify({
            name: 'Xuanpin',
            is_user: false,
            mes: '开场白，无变量楼层。',
            variables: [{}],
            swipe_id: 0,
        }),
        JSON.stringify({
            name: 'Player',
            is_user: true,
            mes: '进入学院大门。',
            variables: {
                stat_data: { gold: 999, chapter: '序章' },
                token: 'eyJhbGciOiJIUzI1NiJ9.payload.sig999',
            },
        }),
        JSON.stringify({
            name: 'Xuanpin',
            is_user: false,
            mes: '学院广场人来人往。',
            swipe_id: 1,
            swipes: ['候选0', '学院广场人来人往。'],
            variables: [
                { stat_data: { hp: 10, location: '旧分支' } },
                {
                    stat_data: { hp: 85, location: '学院', hugeLog: '记录'.repeat(1200) },
                    api_key: 'sk-secret123456',
                    note: 'Bearer live-secret-token',
                },
            ],
        }),
    ];
    await fs.writeFile(path.join(chatDir, '2026-12-28.jsonl'), lines.join('\n') + '\n');

    const res = await readRecentVanillaChat({ userDataRoot }, { avatar: 'Xuanpin.png', limit: 10, maxChars: 6000 });
    const raw = JSON.stringify(res);
    assert.equal(res.ok, true);
    assert.ok(raw.length <= 6000, `Expected response <= 6000 chars, got ${raw.length}`);
    assert.equal(raw.includes('sk-secret123456'), false, 'api_key must never leak');
    assert.equal(raw.includes('live-secret-token'), false, 'Bearer token must never leak');
    assert.equal(raw.includes('sig999'), false, 'JWT must never leak');

    // Floor 0: empty object in variables array -> hasVariables: false, no variables key
    assert.equal(res.messages[0].runtimeMeta.hasVariables, false);
    assert.equal(res.messages[0].runtimeMeta.variables, undefined);

    // Floor 1: plain object variables
    assert.equal(res.messages[1].runtimeMeta.hasVariables, true);
    assert.equal(res.messages[1].runtimeMeta.variables.stat_data.gold, 999);
    assert.equal(res.messages[1].runtimeMeta.variables.token, '<REDACTED>');

    // Floor 2: array variables indexed by swipe_id=1, redacted & bounded
    assert.equal(res.messages[2].runtimeMeta.hasVariables, true);
    assert.equal(res.messages[2].runtimeMeta.variables.stat_data.hp, 85);
    assert.equal(res.messages[2].runtimeMeta.variables.stat_data.location, '学院');
    assert.equal(res.messages[2].runtimeMeta.variables.api_key, '<REDACTED>');
    assert.ok(String(res.messages[2].runtimeMeta.variables.note).includes('<REDACTED>'));
    assert.ok(JSON.stringify(res.messages[2].runtimeMeta.variables).length <= 1300);
});

test('US-003 Scene 3.2b: st.variables.manage(scope=local) auto-resolves single chatFile and falls back to latest floor messageVariables', async (t) => {
    const { StChatGroupBgConnPlane } = await import('../dist/st/chat-group-bg-conn-plane.js');
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-v301-localvars-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));

    const userDataRoot = path.join(root, 'default-user');
    const chatDir = path.join(userDataRoot, 'chats', 'Xuanpin');
    await fs.mkdir(chatDir, { recursive: true });

    const activeChatPath = path.join(chatDir, 'active-story.jsonl');
    await fs.writeFile(activeChatPath, [
        JSON.stringify({ user_name: 'Player', character_name: 'Xuanpin', chat_metadata: { variables: { mood: 'calm' } } }),
        JSON.stringify({ name: 'Xuanpin', is_user: false, mes: '欢迎入学。', variables: [{ stat_data: { hp: 100 } }], swipe_id: 0 }),
        JSON.stringify({
            name: 'Xuanpin',
            is_user: false,
            mes: '进入试炼场。',
            swipe_id: 1,
            swipes: ['分支A', '进入试炼场。'],
            variables: [
                { stat_data: { hp: 10 } },
                { stat_data: { hp: 85, location: '学院' }, api_key: 'sk-secret123456' },
            ],
        }),
    ].join('\n') + '\n');

    const emptyVarsChatPath = path.join(chatDir, 'no-floor-vars.jsonl');
    await fs.writeFile(emptyVarsChatPath, [
        JSON.stringify({ user_name: 'Player', character_name: 'Xuanpin', chat_metadata: { variables: { note: 'ok' } } }),
        JSON.stringify({ name: 'Xuanpin', is_user: false, mes: '普通对话。' }),
    ].join('\n') + '\n');

    const fakeHttp = {
        async get() { return []; },
        async download() { return Buffer.alloc(0); },
        async post(route, body) {
            if (route === '/api/characters/all') {
                return [{ avatar: 'Xuanpin.png', name: 'Xuanpin', chat: 'active-story' }];
            }
            if (route === '/api/characters/get' && body?.avatar_url === 'Xuanpin.png') {
                return { avatar: 'Xuanpin.png', name: 'Xuanpin', chat: 'active-story' };
            }
            throw new Error(`Unexpected POST ${route}`);
        },
    };

    const plane = new StChatGroupBgConnPlane({ stateRoot: root, userDataRoot, uploadRoot: root }, fakeHttp);

    // 1. Omit chatFile -> auto-resolves active-story.jsonl & returns both variables and messageVariables
    const fullLocal = await plane.manageVariables({ action: 'get', scope: 'local', avatar: 'Xuanpin' });
    const fullJson = JSON.stringify(fullLocal);
    assert.equal(fullLocal.ok, true);
    assert.equal(fullLocal.chatFile, 'active-story.jsonl');
    assert.equal(fullLocal.variables.mood, 'calm');
    assert.equal(fullLocal.messageIndex, 1);
    assert.equal(fullLocal.messageVariables.stat_data.hp, 85);
    assert.equal(fullLocal.messageVariables.stat_data.location, '学院');
    assert.equal(fullLocal.messageVariables.api_key, '<REDACTED>');
    assert.equal(fullJson.includes('sk-secret123456'), false);

    // 2. Omit chatFile + dot-path key missing in chat_metadata -> falls back to latest_message
    const fallbackKey = await plane.manageVariables({
        action: 'get',
        scope: 'local',
        avatar: 'Xuanpin.png',
        key: 'stat_data.hp',
    });
    assert.equal(fallbackKey.ok, true);
    assert.equal(fallbackKey.chatFile, 'active-story.jsonl');
    assert.equal(fallbackKey.found, true);
    assert.equal(fallbackKey.value, 85);
    assert.equal(fallbackKey.resolvedFrom, 'latest_message');
    assert.equal(fallbackKey.messageIndex, 1);

    // 3. Key present in chat_metadata takes precedence and reports resolvedFrom: 'chat_metadata'
    const metaKey = await plane.manageVariables({
        action: 'get',
        scope: 'local',
        avatar: 'Xuanpin.png',
        key: 'mood',
    });
    assert.equal(metaKey.found, true);
    assert.equal(metaKey.value, 'calm');
    assert.equal(metaKey.resolvedFrom, 'chat_metadata');

    // 4. Sensitive key fallback is masked as <REDACTED>
    const secretKey = await plane.manageVariables({
        action: 'get',
        scope: 'local',
        avatar: 'Xuanpin.png',
        key: 'api_key',
    });
    assert.equal(secretKey.found, true);
    assert.equal(secretKey.value, '<REDACTED>');
    assert.equal(secretKey.resolvedFrom, 'latest_message');

    // 5. Chat without floor variables returns messageVariables: null and messageIndex: null
    const noFloor = await plane.manageVariables({
        action: 'get',
        scope: 'local',
        avatar: 'Xuanpin.png',
        chatFile: 'no-floor-vars.jsonl',
    });
    assert.equal(noFloor.ok, true);
    assert.equal(noFloor.messageVariables, null);
    assert.equal(noFloor.messageIndex, null);

    // 6. Group chat without chatFile still rejects
    await assert.rejects(
        plane.manageVariables({ action: 'get', scope: 'local', isGroup: true }),
        { code: 'NORA_CHAT_INVALID' },
    );
});

test('US-003 Scene 3.3: st.logs.read attaches loopback edge generationActivity and degrades silently to null when offline/404', async (t) => {
    const { readVanillaStLogs } = await import('../dist/st/logs-reader.js');
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-v301-logs-activity-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));

    const logsDir = path.join(root, 'logs');
    const userDataRoot = path.join(root, 'default-user');
    await fs.mkdir(logsDir, { recursive: true });
    await fs.mkdir(userDataRoot, { recursive: true });
    await fs.writeFile(path.join(logsDir, 'st.log'), '2026-12-28 [INFO] Ready\n');

    let mode = 'ok';
    const mockEdge = http.createServer((req, res) => {
        if (req.url === '/__nora_edge/generation-activity') {
            if (mode === 'ok') {
                res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
                res.end(JSON.stringify({
                    activeCount: 1,
                    active: [{
                        id: 'gen-1',
                        method: 'POST',
                        path: '/api/backends/chat-completions/generate',
                        state: 'streaming',
                        startedAt: '2026-12-28T00:00:00.000Z',
                        elapsedMs: 1200,
                        status: 200,
                        ttfbMs: 320,
                        isStream: true,
                        bytesReceived: 1024,
                        lastChunkAgoMs: 40,
                    }],
                    recent: [],
                }));
                return;
            }
            res.writeHead(404);
            res.end('Not found');
            return;
        }
        res.writeHead(404);
        res.end();
    });
    await new Promise((r) => mockEdge.listen(0, '127.0.0.1', r));
    t.after(() => new Promise((r) => mockEdge.close(r)));
    const port = mockEdge.address().port;

    // 1. Live edge proxy -> attaches generationActivity
    const withEdge = await readVanillaStLogs({
        stateRoot: root,
        userDataRoot,
        logDirs: [logsDir],
        baseUrl: `http://127.0.0.1:${port}`,
    }, { file: 'st.log' });
    assert.equal(withEdge.ok, true);
    assert.ok(withEdge.generationActivity);
    assert.equal(withEdge.generationActivity.activeCount, 1);
    assert.equal(withEdge.generationActivity.active[0].state, 'streaming');
    assert.equal(withEdge.generationActivity.active[0].bytesReceived, 1024);

    // 2. Non-200 (bare ST without edge) -> silently null
    mode = '404';
    const bareSt = await readVanillaStLogs({
        stateRoot: root,
        userDataRoot,
        logDirs: [logsDir],
        baseUrl: `http://127.0.0.1:${port}`,
    }, { file: 'st.log' });
    assert.equal(bareSt.ok, true);
    assert.equal(bareSt.generationActivity, null);

    // 3. Omitted baseUrl or non-loopback host -> silently null without failing
    const noBase = await readVanillaStLogs({ stateRoot: root, userDataRoot, logDirs: [logsDir] }, { file: 'st.log' });
    assert.equal(noBase.ok, true);
    assert.equal(noBase.generationActivity, null);

    const remoteBase = await readVanillaStLogs({
        stateRoot: root,
        userDataRoot,
        logDirs: [logsDir],
        baseUrl: 'http://example.com:8000',
    }, { file: 'st.log' });
    assert.equal(remoteBase.ok, true);
    assert.equal(remoteBase.generationActivity, null);
});
