import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { StPresetsRegexQrPlane } from '../dist/st/presets-regex-qr-plane.js';
import { VanillaStControlPlane } from '../dist/st/vanilla-control-plane.js';
import { StExtensionPersonaPlane } from '../dist/st/extension-persona-plane.js';
import { StChatGroupBgConnPlane } from '../dist/st/chat-group-bg-conn-plane.js';
import { StCharacterWorldbookPlane } from '../dist/st/character-worldbook-plane.js';
import { StAdvancedModulesPlane } from '../dist/st/advanced-modules-plane.js';
import { StInspectionPlane } from '../dist/st/inspection-plane.js';
import { NoraControlPlane } from '../dist/nora-control-plane.js';
import { isSensitiveKeyName } from '../dist/st/st-helpers.js';
import {
    ST_PRESET_ALLOWED_KEYS_BY_API,
    ST_THEME_ALLOWED_KEYS,
} from '../dist/st/st-builtin-defaults.js';

const mcpRoot = fileURLToPath(new URL('..', import.meta.url));

test('US-002 (1): Read-only transparent hydration across presets, user_persona, background, theme(get), advanced_ui, and regex.registry', async (t) => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-parity-ro-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const userDataRoot = path.join(root, 'vanilla-st', 'default-user');
    const uploadRoot = path.join(root, 'imports');
    for (const dir of [
        'OpenAI Settings', 'TextGen Settings', 'NovelAI Settings', 'KoboldAI Settings',
        'instruct', 'context', 'sysprompt', 'reasoning', 'themes', 'movingUI', 'User Avatars',
    ]) {
        await fs.mkdir(path.join(userDataRoot, dir), { recursive: true });
    }
    await fs.mkdir(uploadRoot, { recursive: true });

    await fs.writeFile(
        path.join(userDataRoot, 'OpenAI Settings', 'Default.json'),
        JSON.stringify({
            temperature: 1,
            openai_max_context: 4095,
            openai_max_tokens: 300,
            prompts: [{ identifier: 'main', name: 'Main Prompt', role: 'system', content: 'Write vividly.' }],
            prompt_order: [{ character_id: 100001, order: [{ identifier: 'main', enabled: true }] }],
            extensions: {
                regex_scripts: [
                    { id: 'prx-1', scriptName: 'PresetClean', findRegex: '/foo/g', replaceString: 'bar', placement: [2], disabled: false },
                ],
            },
        }),
    );
    await fs.writeFile(
        path.join(userDataRoot, 'themes', 'Dark Lite.json'),
        JSON.stringify({
            name: 'Dark Lite',
            font_scale: 1,
            chat_width: 50,
            toastr_position: 'toast-bottom-right',
            media_display: 'gallery',
            click_to_edit: true,
        }),
    );
    await fs.writeFile(path.join(userDataRoot, 'movingUI', 'Default.json'), JSON.stringify({}));
    await fs.writeFile(path.join(userDataRoot, 'User Avatars', 'user-default.png'), Buffer.from([137, 80, 78, 71]));

    let settings = {
        username: 'User',
        user_avatar: 'user-default.png',
        main_api: 'openai',
        oai_settings: {
            preset_settings_openai: 'Default',
            openai_max_context: 32768,
            openai_max_tokens: 4096,
            temp_openai: 0.9,
            top_p_openai: 0.95,
            prompts: [
                { identifier: 'main', name: 'Main', role: 'system', content: 'Hello world' },
                { identifier: 'nsfw', name: 'Aux', role: 'system', content: '' },
            ],
            prompt_order: [
                {
                    character_id: 100001,
                    order: [
                        { identifier: 'main', enabled: true },
                        { identifier: 'nsfw', enabled: false },
                    ],
                },
            ],
        },
        textgenerationwebui_settings: { preset: 'Default' },
        nai_settings: { preset_settings_novel: 'Default' },
        kai_settings: { preset_settings: 'Default' },
        power_user: {
            theme: 'Dark Lite',
            instruct: { preset: 'ChatML', enabled: true },
            context: { preset: 'Default' },
            sysprompt: { name: 'Default', enabled: false },
            reasoning: { name: 'DeepSeek', auto_parse: true },
            personas: {},
            persona_descriptions: {},
            persona_description: '',
            persona_description_position: 0,
            persona_description_depth: 2,
            persona_description_role: 0,
        },
        extension_settings: {
            character_allowed_regex: ['Alice.png'],
            preset_allowed_regex: { openai: ['Default'] },
            regex: [
                { id: 'g1', scriptName: 'GlobalOne', findRegex: '/a/g', replaceString: 'b', placement: [2], disabled: false },
            ],
        },
    };

    const http = {
        async get() { return []; },
        async download() { return Buffer.alloc(0); },
        async post(route, body) {
            if (route === '/api/settings/get') return { settings: JSON.stringify(settings), openai_setting_names: ['Default'] };
            if (route === '/api/settings/save') { settings = structuredClone(body); return { result: 'ok' }; }
            if (route === '/api/backgrounds/all') return ['__transparent.png'];
            throw new Error(`Unexpected POST ${route}`);
        },
    };

    const prq = new StPresetsRegexQrPlane({ stateRoot: root, userDataRoot, uploadRoot }, http);
    const listedPresets = await prq.listPresets({});
    assert.equal(listedPresets.activeChatPreset, 'Default');
    assert.equal(listedPresets.activeSettings?.openai_max_context, 32768);
    assert.equal(listedPresets.activeSettings?.openai_max_tokens, 4096);
    assert.equal(listedPresets.activeSettings?.temperature, 0.9);
    assert.equal(listedPresets.activeSettings?.promptCount, 2);
    assert.equal(listedPresets.activeSettings?.enabledPromptCount, 1);
    assert.equal(listedPresets.activePresetsByApi?.openai?.name, 'Default');
    assert.equal(listedPresets.activePresetsByApi?.instruct?.name, 'ChatML');
    assert.equal(listedPresets.activePresetsByApi?.instruct?.enabled, true);
    assert.equal(listedPresets.activePresetsByApi?.sysprompt?.name, 'Default');
    assert.equal(listedPresets.activePresetsByApi?.sysprompt?.enabled, false);
    assert.equal(listedPresets.activePresetsByApi?.reasoning?.name, 'DeepSeek');
    assert.equal(listedPresets.activePresetsByApi?.context?.name, 'Default');
    assert.equal(listedPresets.activePresetsByApi?.textgenerationwebui?.name, 'Default');
    assert.equal(listedPresets.activePresetsByApi?.novel?.name, 'Default');
    assert.equal(listedPresets.activePresetsByApi?.kobold?.name, 'Default');

    const extPersona = new StExtensionPersonaPlane({ stateRoot: root, userDataRoot, stRoot: root, uploadRoot, gitTimeoutMs: 60000 }, http);
    const personaList = await extPersona.listUserPersonas({});
    assert.equal(personaList.activePersona?.name, 'User');
    assert.equal(personaList.activePersona?.avatarId, 'user-default.png');
    assert.equal(personaList.activePersona?.description, '');

    const bgPlane = new StChatGroupBgConnPlane({ stateRoot: root, userDataRoot, uploadRoot }, http);
    const bgList = await bgPlane.listBackgrounds();
    assert.equal(bgList.activeBackground, '__transparent.png');
    assert.equal(bgList.fitting, 'classic');

    const vanilla = new VanillaStControlPlane({ stateRoot: root, stRoot: root, userDataRoot, uploadRoot, gitTimeoutMs: 60000 }, http);
    const themeGot = await vanilla.manageTheme({ action: 'get', name: 'Dark Lite' });
    assert.equal(themeGot.ok, true);
    assert.equal(themeGot.readOnly, true);
    assert.equal(themeGot.theme.toastr_position, 'toast-bottom-right');
    assert.equal(themeGot.theme.media_display, 'gallery');
    assert.equal(themeGot.theme.click_to_edit, true);
    for (const key of ST_THEME_ALLOWED_KEYS) {
        assert.ok(key in themeGot.theme, `theme get must hydrate all 39 ST theme keys, missing '${key}'`);
    }

    // Applying theme must preserve ALL 39 valid theme keys into power_user (not drop toastr_position / media_display / click_to_edit)
    await vanilla.manageTheme({ action: 'apply', name: 'Dark Lite', confirm: true });
    assert.equal(settings.power_user.toastr_position, 'toast-bottom-right');
    assert.equal(settings.power_user.media_display, 'gallery');
    assert.equal(settings.power_user.click_to_edit, true);

    const adv = new StAdvancedModulesPlane({ stateRoot: root, userDataRoot, uploadRoot, configPath: path.join(root, 'config.yaml') }, http);
    const uiGet = await adv.manageAdvancedUi({ action: 'get' });
    assert.deepEqual(uiGet.availableMovingUiPresets, ['Default']);
    assert.ok(Array.isArray(uiGet.logitBias.bias_presets['Anti-bond']), 'empty logitBias must hydrate built-in Anti-bond');
    assert.ok(uiGet.logitBias.bias_presets['Anti-bond'].length >= 4);

    const insp = new StInspectionPlane(
        { baseUrl: 'http://127.0.0.1:8000', configPath: path.join(root, 'config.yaml'), mcpRoot, projectRoot: root, stRoot: root, userDataRoot, runtimeMode: 'vanilla-st' },
        http,
    );
    const globalRx = await insp.regexRegistry({});
    assert.deepEqual(globalRx.characterAllowedRegex, ['Alice.png']);
    assert.deepEqual(globalRx.presetAllowedRegex, { openai: ['Default'] });

    const presetRx = await insp.regexRegistry({ scope: 'preset', presetName: 'Default', apiId: 'openai' });
    assert.equal(presetRx.scope, 'preset');
    assert.equal(presetRx.presetName, 'Default');
    assert.equal(presetRx.count, 1);
    assert.equal(presetRx.scripts[0].name, 'PresetClean');
    assert.equal(presetRx.presetRegexAllowed, true);
});

test('US-002 (2): st.preset.save lossless base clone, internal name, 100000/100001 incremental promptOrder, activation keys, vertexai_auth_mode, extensions & kobold.seed', async (t) => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-parity-preset-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const userDataRoot = path.join(root, 'vanilla-st', 'default-user');
    for (const dir of ['OpenAI Settings', 'instruct', 'context', 'sysprompt', 'reasoning', 'KoboldAI Settings', 'TextGen Settings', 'NovelAI Settings']) {
        await fs.mkdir(path.join(userDataRoot, dir), { recursive: true });
    }

    // vertexai_auth_mode exempted; real credential keys still denied
    assert.equal(isSensitiveKeyName('vertexai_auth_mode'), false);
    assert.equal(isSensitiveKeyName('vertexai_auth_token'), true);
    assert.equal(isSensitiveKeyName('api_key'), true);

    // All 8 apiIds allow extensions; kobold allows seed
    for (const apiId of Object.keys(ST_PRESET_ALLOWED_KEYS_BY_API)) {
        assert.ok(ST_PRESET_ALLOWED_KEYS_BY_API[apiId].includes('extensions'), `${apiId} must allow extensions`);
    }
    assert.ok(ST_PRESET_ALLOWED_KEYS_BY_API.kobold.includes('seed'), 'kobold must allow seed');

    let settings = {
        oai_settings: {
            preset_settings_openai: 'Default',
            openai_max_context: 32768,
            openai_max_tokens: 4096,
            temp_openai: 1.0,
        },
        power_user: {},
    };
    const folderForApi = {
        openai: 'OpenAI Settings',
        textgenerationwebui: 'TextGen Settings',
        novel: 'NovelAI Settings',
        kobold: 'KoboldAI Settings',
        instruct: 'instruct',
        context: 'context',
        sysprompt: 'sysprompt',
        reasoning: 'reasoning',
    };
    const http = {
        async get() { return []; },
        async download() { return Buffer.alloc(0); },
        async post(route, body) {
            if (route === '/api/settings/get') return { settings: JSON.stringify(settings) };
            if (route === '/api/settings/save') { settings = structuredClone(body); return { result: 'ok' }; }
            if (route === '/api/presets/save') {
                const dir = path.join(userDataRoot, folderForApi[body.apiId]);
                await fs.mkdir(dir, { recursive: true });
                await fs.writeFile(path.join(dir, `${body.name}.json`), JSON.stringify(body.preset, null, 2));
                return { name: body.name };
            }
            throw new Error(`Unexpected POST ${route}`);
        },
    };
    const prq = new StPresetsRegexQrPlane({ stateRoot: root, userDataRoot }, http);

    // 1. Create brand-new openai preset with only sampling override -> must clone 12 default prompts + prompt_order + live 32768 context + return activeSummary
    const created = await prq.savePreset({
        name: 'WarmRP',
        apiId: 'openai',
        preset: { vertexai_auth_mode: 'express' },
        sampling: { temperature: 0.85 },
        selectActive: true,
        confirm: true,
    });
    assert.equal(created.ok, true);
    assert.ok(created.promptCount >= 12, `new openai preset must inherit >= 12 prompts, got ${created.promptCount}`);
    assert.equal(created.activeSummary?.name, 'WarmRP');
    assert.equal(created.activeSummary?.temperature, 0.85);
    assert.equal(created.activeSummary?.openai_max_context, 32768);

    // 2. Adding a new prompt block without promptOrder auto-appends it to active prompt_order
    await prq.savePreset({
        name: 'WarmRP',
        apiId: 'openai',
        prompts: [{ identifier: 'custom_tone', name: 'Tone', role: 'system', content: 'Warm tone.' }],
        confirm: true,
    });
    const warmAfterAdd = JSON.parse(await fs.readFile(path.join(userDataRoot, 'OpenAI Settings', 'WarmRP.json'), 'utf8'));
    const order100001 = warmAfterAdd.prompt_order.find((g) => g.character_id === 100001).order;
    assert.ok(order100001.some((e) => e.identifier === 'custom_tone' && e.enabled === true), 'new prompt block must be auto-appended to prompt_order');
    assert.ok(order100001.some((e) => e.identifier === 'chatHistory'), 'built-in blocks must remain');

    // 3. Partial promptOrder incremental merge preserves unmentioned built-in blocks & handles character_id 100000-only preset
    await fs.writeFile(
        path.join(userDataRoot, 'OpenAI Settings', 'Legacy100k.json'),
        JSON.stringify({
            temperature: 0.9,
            prompts: [
                { identifier: 'main', name: 'Main', role: 'system', content: 'Base' },
                { identifier: 'charDescription', name: 'Char', marker: true, system_prompt: true },
                { identifier: 'chatHistory', name: 'Chat', marker: true, system_prompt: true },
            ],
            prompt_order: [
                {
                    character_id: 100000,
                    order: [
                        { identifier: 'main', enabled: true },
                        { identifier: 'charDescription', enabled: true },
                        { identifier: 'chatHistory', enabled: true },
                    ],
                },
            ],
        }),
    );
    await prq.savePreset({
        name: 'Legacy100k',
        apiId: 'openai',
        prompts: [{ identifier: 'style_rule', name: 'Style', role: 'system', content: 'Stay vivid.' }],
        promptOrder: [{ identifier: 'style_rule', enabled: true }, { identifier: 'main', enabled: true }],
        confirm: true,
    });
    const legacyAfter = JSON.parse(await fs.readFile(path.join(userDataRoot, 'OpenAI Settings', 'Legacy100k.json'), 'utf8'));
    const mergedOrder = legacyAfter.prompt_order.find((g) => g.character_id === 100001).order;
    assert.deepEqual(
        mergedOrder.map((e) => e.identifier),
        ['style_rule', 'main', 'charDescription', 'chatHistory'],
        'partial promptOrder must preserve unmentioned built-in blocks from 100000/100001',
    );

    // 4. instruct / context / sysprompt / reasoning auto-write internal name + correct activation keys
    await prq.savePreset({ name: 'MyInstruct', apiId: 'instruct', preset: { input_sequence: 'User:' }, selectActive: true, confirm: true });
    const instFile = JSON.parse(await fs.readFile(path.join(userDataRoot, 'instruct', 'MyInstruct.json'), 'utf8'));
    assert.equal(instFile.name, 'MyInstruct');
    assert.equal(settings.power_user.instruct.preset, 'MyInstruct');
    assert.equal(settings.power_user.instruct.enabled, true);

    await prq.savePreset({ name: 'MySys', apiId: 'sysprompt', preset: { content: 'Sys rules' }, selectActive: true, confirm: true });
    const sysFile = JSON.parse(await fs.readFile(path.join(userDataRoot, 'sysprompt', 'MySys.json'), 'utf8'));
    assert.equal(sysFile.name, 'MySys');
    assert.equal(settings.power_user.sysprompt.name, 'MySys');
    assert.equal('preset' in settings.power_user.sysprompt, false, 'sysprompt must not write illegal preset key');

    await prq.savePreset({ name: 'MyReason', apiId: 'reasoning', preset: { prefix: '<think>', suffix: '</think>' }, selectActive: true, confirm: true });
    const reasonFile = JSON.parse(await fs.readFile(path.join(userDataRoot, 'reasoning', 'MyReason.json'), 'utf8'));
    assert.equal(reasonFile.name, 'MyReason');
    assert.equal(settings.power_user.reasoning.name, 'MyReason');
    assert.equal('preset' in settings.power_user.reasoning, false, 'reasoning must not write illegal preset key');

    await prq.savePreset({ name: 'MyCtx', apiId: 'context', preset: { story_string: '{{description}}' }, selectActive: true, confirm: true });
    const ctxFile = JSON.parse(await fs.readFile(path.join(userDataRoot, 'context', 'MyCtx.json'), 'utf8'));
    assert.equal(ctxFile.name, 'MyCtx');

    // 5. kobold seed + extensions accepted
    const koboldSaved = await prq.savePreset({
        name: 'MyKobold',
        apiId: 'kobold',
        preset: { temp: 0.7, seed: 42, extensions: { regex_scripts: [] } },
        confirm: true,
    });
    assert.equal(koboldSaved.ok, true);
});

test('US-002 (3): st.theme.manage(save) hydrates full base, QR bind writes characterConfigs & cleans charConfig, omitted .png resolves across all tools', async (t) => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-parity-bind-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const userDataRoot = path.join(root, 'vanilla-st', 'default-user');
    const uploadRoot = path.join(root, 'imports');
    await fs.mkdir(path.join(userDataRoot, 'themes'), { recursive: true });
    await fs.mkdir(path.join(userDataRoot, 'QuickReplies'), { recursive: true });
    await fs.mkdir(path.join(userDataRoot, 'chats', 'Aria'), { recursive: true });
    await fs.mkdir(uploadRoot, { recursive: true });

    const chatFile = path.join(userDataRoot, 'chats', 'Aria', 'story.jsonl');
    await fs.writeFile(
        chatFile,
        `${JSON.stringify({ user_name: 'User', character_name: 'Aria', chat_metadata: {} })}\n${JSON.stringify({ name: 'Aria', is_user: false, mes: 'Hi!' })}\n`,
    );
    await fs.writeFile(path.join(userDataRoot, 'QuickReplies', 'Default.json'), JSON.stringify({ version: 2, name: 'Default', qrList: [] }));
    const noteFile = path.join(uploadRoot, 'lore.txt');
    await fs.writeFile(noteFile, 'Archive lore text');
    const importChatFile = path.join(uploadRoot, 'chat.jsonl');
    await fs.writeFile(importChatFile, `${JSON.stringify({ user_name: 'User', character_name: 'Aria', chat_metadata: {} })}\n${JSON.stringify({ name: 'Aria', is_user: false, mes: 'Imported!' })}\n`);

    let settings = {
        extension_settings: {
            quickReplyV2: {
                isEnabled: true,
                config: { setList: [] },
                charConfig: { 'Legacy.png': { setList: [{ set: 'Default', isVisible: true }] } },
            },
        },
    };
    const groups = new Map();
    const http = {
        async get() { return []; },
        async download() { return Buffer.alloc(0); },
        async post(route, body) {
            if (route === '/api/settings/get') return { settings: JSON.stringify(settings), quickReplyPresets: [{ name: 'Default', qrList: [] }] };
            if (route === '/api/settings/save') { settings = structuredClone(body); return { result: 'ok' }; }
            if (route === '/api/themes/save') {
                await fs.writeFile(path.join(userDataRoot, 'themes', `${body.name}.json`), JSON.stringify(body, null, 2));
                return { ok: true };
            }
            if (route === '/api/characters/all') return [{ avatar: 'Aria.png', name: 'Aria' }];
            if (route === '/api/backgrounds/all') return ['forest.png'];
            if (route === '/api/groups/create') {
                const g = { id: 'g-1', ...body };
                groups.set('g-1', g);
                return g;
            }
            if (route === '/api/groups/all') return [...groups.values()];
            if (route === '/api/files/upload') return { path: '/user/files/lore.txt' };
            if (route === '/api/chats/import') {
                const avatarUrl = body.get('avatar_url');
                assert.equal(avatarUrl, 'Aria.png', 'st.chat.import must pass canonical .png avatar');
                await fs.writeFile(path.join(userDataRoot, 'chats', 'Aria', 'imported.jsonl'), '{}\n');
                return { res: true, fileNames: ['imported.jsonl'] };
            }
            if (route === '/api/chats/save') {
                await fs.writeFile(path.join(userDataRoot, 'chats', 'Aria', `${body.file_name}.jsonl`), body.chat.map(JSON.stringify).join('\n') + '\n');
                return { ok: true };
            }
            throw new Error(`Unexpected POST ${route}`);
        },
    };

    // 1. st.theme.manage(save) hydrates full 39-key theme base
    const vanilla = new VanillaStControlPlane({ stateRoot: root, stRoot: root, userDataRoot, uploadRoot, gitTimeoutMs: 60000 }, http);
    await vanilla.manageTheme({ action: 'save', name: 'WarmNote', theme: { font_scale: 1.15 }, confirm: true });
    const savedTheme = JSON.parse(await fs.readFile(path.join(userDataRoot, 'themes', 'WarmNote.json'), 'utf8'));
    for (const key of ST_THEME_ALLOWED_KEYS) {
        assert.ok(key in savedTheme, `saved theme must hydrate full ST base, missing '${key}'`);
    }
    assert.equal(savedTheme.font_scale, 1.15);

    // 2. st.quick_reply.manage(bind_character) writes characterConfigs and deletes legacy charConfig
    const prq = new StPresetsRegexQrPlane({ stateRoot: root, userDataRoot, uploadRoot }, http);
    await prq.manageQuickReply({ action: 'bind_character', name: 'Default', avatar: 'Aria', confirm: true });
    assert.deepEqual(settings.extension_settings.quickReplyV2.characterConfigs['Aria.png'].setList, [{ set: 'Default', isVisible: true }]);
    assert.equal('charConfig' in settings.extension_settings.quickReplyV2, false, 'legacy charConfig dirty key must be cleaned');

    // 3. Omitted .png resolves cleanly across chat/bookmarks/authors_note/variables/bg-lock/group/summarize/databank
    const chatPlane = new StChatGroupBgConnPlane({ stateRoot: root, userDataRoot, uploadRoot }, http);
    await chatPlane.authorsNote({ action: 'update', scope: 'chat', avatar: 'Aria', chatFile: 'story.jsonl', prompt: 'Note A', confirm: true });
    await chatPlane.authorsNote({ action: 'update', scope: 'character', avatar: 'Aria', prompt: 'Char Note', useChara: true, confirm: true });
    await chatPlane.manageVariables({ action: 'set', scope: 'local', avatar: 'Aria', chatFile: 'story.jsonl', key: 'mood', value: 'calm', confirm: true });
    await chatPlane.manageBackground({ action: 'lock_chat', avatar: 'Aria', chatFile: 'story.jsonl', name: 'forest.png', confirm: true });
    const bm = await chatPlane.manageChatBookmarks({ action: 'create', avatar: 'Aria', chatFile: 'story.jsonl', bookmarkName: 'cp1', confirm: true });
    assert.equal(bm.avatar, 'Aria.png');
    const imp = await chatPlane.importChat({ filePath: importChatFile, avatar: 'Aria', confirm: true });
    assert.equal(imp.avatar, 'Aria.png');
    const grp = await chatPlane.upsertGroup({ name: 'Duo', members: ['Aria'], confirm: true });
    assert.deepEqual(grp.group.members, ['Aria.png']);

    const adv = new StAdvancedModulesPlane({ stateRoot: root, userDataRoot, uploadRoot, configPath: path.join(root, 'config.yaml') }, http);
    const sumMem = await adv.manageSummarize({ action: 'set_chat_memory', avatar: 'Aria', chatFile: 'story.jsonl', memory: 'Summary text', confirm: true });
    assert.equal(sumMem.avatar, 'Aria.png');
    const dbUp = await adv.manageDatabank({ action: 'upload', scope: 'character', avatar: 'Aria', filePath: noteFile, confirm: true });
    assert.equal(dbUp.avatar, 'Aria.png');
    assert.ok(Array.isArray(settings.extension_settings.character_attachments['Aria.png']));
});

test('US-002 (4): character & worldbook rename cascades, chatWorldbook 0o644+newline, export to uploadRoot/exports, connection profile preset sync', async (t) => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-parity-cascade-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const userDataRoot = path.join(root, 'vanilla-st', 'default-user');
    const uploadRoot = path.join(root, 'imports');
    await fs.mkdir(path.join(userDataRoot, 'chats', 'Alice'), { recursive: true });
    await fs.mkdir(path.join(userDataRoot, 'OpenAI Settings'), { recursive: true });
    await fs.mkdir(uploadRoot, { recursive: true });

    const chatFile = path.join(userDataRoot, 'chats', 'Alice', 'chat1.jsonl');
    await fs.writeFile(
        chatFile,
        `${JSON.stringify({ user_name: 'User', character_name: 'Alice', chat_metadata: {} })}\n${JSON.stringify({ name: 'Alice', is_user: false, mes: 'Hi!' })}\n`,
    );
    await fs.writeFile(
        path.join(userDataRoot, 'OpenAI Settings', 'StoryPreset.json'),
        JSON.stringify({ temperature: 0.77, openai_max_tokens: 2048 }),
    );

    const characters = new Map([
        ['Alice.png', {
            avatar: 'Alice.png',
            name: 'Alice',
            data: { name: 'Alice', extensions: { world: 'OldWorld' } },
        }],
    ]);
    const worldbooks = new Map([
        ['OldWorld', { entries: { '0': { uid: 0, key: ['k'], content: 'v' } } }],
    ]);
    const groups = new Map([
        ['g1', { id: 'g1', name: 'Party', members: ['Alice.png'], disabled_members: ['Alice.png'] }],
    ]);
    let settings = {
        main_api: 'openai',
        oai_settings: {
            preset_settings_openai: 'Default',
            chat_completion_source: 'deepseek',
            deepseek_model: 'deepseek-chat',
            temp_openai: 1.0,
        },
        tags: [{ id: 't1', name: 'Fav' }],
        tag_map: { 'Alice.png': ['t1'] },
        world_info_settings: {
            world_info: {
                globalSelect: ['OldWorld'],
                charLore: [{ name: 'Alice', extraBooks: ['OldWorld'] }],
            },
        },
        power_user: {
            personas: { 'p1.png': 'Hero' },
            persona_description_lorebook: 'OldWorld',
            persona_descriptions: {
                'p1.png': {
                    description: 'Hero desc',
                    lorebook: 'OldWorld',
                    connections: [{ type: 'character', id: 'Alice.png' }],
                },
            },
        },
        extension_settings: {
            character_allowed_regex: ['Alice.png'],
            tavern_helper: {
                script: {
                    enabled: { global: true, characters: ['Alice.png'] },
                    popuped: { characters: ['Alice.png'] },
                },
            },
            quickReplyV2: {
                isEnabled: true,
                config: { setList: [] },
                characterConfigs: { 'Alice.png': { setList: [{ set: 'Default', isVisible: true }] } },
            },
            character_attachments: { 'Alice.png': [{ url: '/user/files/a.txt', name: 'a.txt' }] },
            connectionManager: {
                selectedProfile: 'prof-1',
                profiles: [
                    { id: 'prof-1', name: 'DeepSeek', mode: 'cc', api: 'deepseek', model: 'deepseek-chat', preset: 'Default' },
                    { id: 'prof-2', name: 'Story', mode: 'cc', api: 'openai', model: 'gpt-4o', preset: 'StoryPreset', 'secret-id': 'sec-2' },
                ],
            },
        },
    };
    const secrets = {
        api_key_openai: [{ id: 'sec-2', label: 'StoryKey', active: false }],
    };

    const http = {
        async get() { return []; },
        async download(route) {
            if (route === '/api/characters/export') return Buffer.from('{"name":"Alicia"}');
            throw new Error(`Unexpected download ${route}`);
        },
        async post(route, body) {
            if (route === '/api/settings/get') return { settings: JSON.stringify(settings), openai_setting_names: ['Default', 'StoryPreset'] };
            if (route === '/api/settings/save') { settings = structuredClone(body); return { result: 'ok' }; }
            if (route === '/api/characters/all') return [...characters.values()].map((c) => structuredClone(c));
            if (route === '/api/characters/get') return structuredClone(characters.get(body.avatar_url) || null);
            if (route === '/api/characters/merge-attributes') {
                const cur = characters.get(body.avatar);
                if (typeof body.chat === 'string') cur.chat = body.chat;
                if (body.data) cur.data = { ...cur.data, ...body.data, extensions: { ...(cur.data.extensions || {}), ...(body.data?.extensions || {}) } };
                return 'OK';
            }
            if (route === '/api/chats/save') return { ok: true };
            if (route === '/api/characters/rename') {
                const cur = characters.get(body.avatar_url);
                const nextAvatar = `${body.new_name}.png`;
                characters.delete(body.avatar_url);
                characters.set(nextAvatar, { ...cur, avatar: nextAvatar, name: body.new_name, data: { ...cur.data, name: body.new_name } });
                return { avatar: nextAvatar };
            }
            if (route === '/api/worldinfo/list') return [...worldbooks.keys()].map((name) => ({ file_id: name, name }));
            if (route === '/api/worldinfo/get') return structuredClone(worldbooks.get(body.name) || null);
            if (route === '/api/worldinfo/edit') { worldbooks.set(body.name, structuredClone(body.data)); return { ok: true }; }
            if (route === '/api/worldinfo/delete') { worldbooks.delete(body.name); return 'OK'; }
            if (route === '/api/groups/all') return [...groups.values()].map((g) => structuredClone(g));
            if (route === '/api/groups/edit') { groups.set(body.id, structuredClone(body)); return body; }
            if (route === '/api/chats/export') return { result: '{"mes":"exported"}\n' };
            if (route === '/api/secrets/read') return structuredClone(secrets);
            if (route === '/api/secrets/rotate') {
                for (const item of secrets[body.key] || []) item.active = item.id === body.id;
                return 'OK';
            }
            throw new Error(`Unexpected POST ${route}`);
        },
    };

    const cw = new StCharacterWorldbookPlane({ stateRoot: root, userDataRoot, uploadRoot }, http);

    // 1. chatWorldbook update preserves trailing newline & 0o644
    await cw.updateWorldbookSettings({
        chatWorldbook: { avatar: 'Alice', chatFile: 'chat1.jsonl', book: 'OldWorld' },
        confirm: true,
    });
    const chatRaw = await fs.readFile(chatFile, 'utf8');
    assert.equal(chatRaw.endsWith('\n'), true, 'chatWorldbook update must preserve trailing newline');
    if (process.platform !== 'win32') {
        const st = await fs.stat(chatFile);
        assert.equal(st.mode & 0o777, 0o644, 'chatWorldbook update must write mode 0o644');
    }

    // 2. Character rename cascades all 8 reference sites
    await cw.manageCharacter({ action: 'rename', avatar: 'Alice.png', newName: 'Alicia', confirm: true });
    assert.deepEqual(settings.extension_settings.character_allowed_regex, ['Alicia.png']);
    assert.deepEqual(settings.extension_settings.tavern_helper.script.enabled.characters, ['Alicia.png']);
    assert.deepEqual(settings.extension_settings.tavern_helper.script.popuped.characters, ['Alicia.png']);
    assert.deepEqual(settings.tag_map['Alicia.png'], ['t1']);
    assert.equal('Alice.png' in settings.tag_map, false);
    assert.deepEqual(settings.world_info_settings.world_info.charLore, [{ name: 'Alicia', extraBooks: ['OldWorld'] }]);
    assert.ok(settings.extension_settings.quickReplyV2.characterConfigs['Alicia.png']);
    assert.equal('Alice.png' in settings.extension_settings.quickReplyV2.characterConfigs, false);
    assert.ok(settings.extension_settings.character_attachments['Alicia.png']);
    assert.equal('Alice.png' in settings.extension_settings.character_attachments, false);
    assert.deepEqual(settings.power_user.persona_descriptions['p1.png'].connections, [{ type: 'character', id: 'Alicia.png' }]);
    assert.deepEqual(groups.get('g1').members, ['Alicia.png']);
    assert.deepEqual(groups.get('g1').disabled_members, ['Alicia.png']);

    // 3. Worldbook rename cascades character data.extensions.world and persona lorebook
    await cw.manageWorldbook({ action: 'rename', book: 'OldWorld', newName: 'NewWorld', confirm: true });
    assert.equal(characters.get('Alicia.png').data.extensions.world, 'NewWorld');
    assert.equal(settings.power_user.persona_descriptions['p1.png'].lorebook, 'NewWorld');
    assert.equal(settings.power_user.persona_description_lorebook, 'NewWorld');

    // 4. Character export and chat export prefer uploadRoot/exports/
    const charExp = await cw.exportCharacter({ avatar: 'Alicia', format: 'json', confirm: true });
    assert.ok(charExp.exportPath.startsWith(path.join(uploadRoot, 'exports') + path.sep), `Expected uploadRoot/exports, got ${charExp.exportPath}`);

    const chatPlane = new StChatGroupBgConnPlane({ stateRoot: root, userDataRoot, uploadRoot }, http);
    const chatExp = await chatPlane.manageChat({ action: 'export', avatar: 'Alice.png', chatFile: 'chat1.jsonl', confirm: true });
    assert.ok(chatExp.exportPath.startsWith(path.join(uploadRoot, 'exports') + path.sep), `Expected uploadRoot/exports, got ${chatExp.exportPath}`);

    // 5. Connection switch syncs bound preset via both st.connection.update and st.connection.profile_manage(switch)
    await chatPlane.updateConnection({ profileName: 'Story', confirm: true });
    assert.equal(settings.oai_settings.preset_settings_openai, 'StoryPreset');
    assert.equal(settings.oai_settings.temp_openai, 0.77);

    settings.oai_settings.preset_settings_openai = 'Default';
    settings.oai_settings.temp_openai = 1.0;
    await chatPlane.manageConnectionProfile({ action: 'switch', profileName: 'Story', confirm: true });
    assert.equal(settings.oai_settings.preset_settings_openai, 'StoryPreset');
    assert.equal(settings.oai_settings.temp_openai, 0.77);
});

test('US-003 & metadata: st.card.create(userPersona) binds exclusive character persona without altering defaultPersona, and control_map/config_locations are fresh', async (t) => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-parity-persona-card-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const userDataRoot = path.join(root, 'vanilla-st', 'default-user');
    const uploadRoot = path.join(root, 'imports');
    await fs.mkdir(path.join(userDataRoot, 'characters'), { recursive: true });
    await fs.mkdir(path.join(userDataRoot, 'User Avatars'), { recursive: true });
    await fs.mkdir(uploadRoot, { recursive: true });

    const characters = new Map();
    const worldbooks = new Map();
    let settings = {
        username: 'GlobalPlayer',
        user_avatar: 'user-default.png',
        power_user: {
            default_persona: 'user-default.png',
            personas: { 'user-default.png': 'GlobalPlayer' },
            persona_descriptions: { 'user-default.png': { description: 'Global default' } },
        },
        extension_settings: { disabledExtensions: [], character_allowed_regex: [], regex: [] },
    };

    const http = {
        async get(route) {
            if (route === '/api/extensions/discover') return [{ type: 'system', name: 'regex' }];
            return [];
        },
        async post(route, body) {
            if (route === '/api/characters/import') {
                const avatar = '雾港馆长.png';
                characters.set(avatar, {
                    avatar,
                    name: '雾港馆长',
                    description: '档案馆馆长',
                    first_mes: '雨夜灯亮着。',
                    data: { name: '雾港馆长', extensions: {} },
                });
                return { file_name: '雾港馆长' };
            }
            if (route === '/api/characters/all') return [...characters.values()];
            if (route === '/api/characters/get') return characters.get(body.avatar_url) || null;
            if (route === '/api/characters/merge-attributes') {
                const cur = characters.get(body.avatar);
                if (typeof body.chat === 'string') cur.chat = body.chat;
                if (body.data) cur.data = { ...cur.data, ...body.data, extensions: { ...(cur.data.extensions || {}), ...(body.data?.extensions || {}) } };
                return 'OK';
            }
            if (route === '/api/chats/save') return { ok: true };
            if (route === '/api/worldinfo/list') return [...worldbooks.keys()].map((name) => ({ file_id: name, name }));
            if (route === '/api/worldinfo/get') return worldbooks.get(body.name) || { entries: {} };
            if (route === '/api/worldinfo/edit') { worldbooks.set(body.name, body.data); return { ok: true }; }
            if (route === '/api/settings/get') return { settings: JSON.stringify(settings) };
            if (route === '/api/settings/save') { settings = structuredClone(body); return { result: 'ok' }; }
            throw new Error(`Unexpected POST ${route}`);
        },
    };

    const vanilla = new VanillaStControlPlane({ stateRoot: root, stRoot: root, userDataRoot, uploadRoot, gitTimeoutMs: 60000 }, http);
    const created = await vanilla.createAuthoredCard({
        name: '雾港馆长',
        description: '雾港档案馆馆长。',
        firstMes: '雨夜的档案馆亮着一盏琥珀色台灯。',
        userPersona: {
            name: '周叙白',
            description: '新调入雾港档案馆的档案员',
        },
        confirm: true,
    });
    assert.equal(created.ok, true);
    assert.ok(created.userPersonaBound, 'st.card.create must return userPersonaBound');
    assert.equal(created.userPersonaBound.name, '周叙白');
    assert.equal(created.userPersonaBound.boundCharacter, '雾港馆长.png');
    const boundAvatarId = created.userPersonaBound.avatarId;
    assert.ok(boundAvatarId && boundAvatarId !== 'user-default.png');
    assert.equal(settings.power_user.default_persona, 'user-default.png', 'defaultPersona must remain untouched');
    assert.equal(settings.username, 'GlobalPlayer', 'global runtime username must remain untouched');
    assert.deepEqual(
        settings.power_user.persona_descriptions[boundAvatarId].connections,
        [{ type: 'character', id: '雾港馆长.png' }],
    );

    // Metadata freshness check: nora.control_map & nora.config_locations advertise st.card.create & uploadRoot/exports
    const nora = new NoraControlPlane({
        runtimeMode: 'vanilla-st',
        projectRoot: root,
        stRoot: root,
        stateRoot: root,
        nativeDataRoot: root,
        userDataRoot,
        configPath: path.join(root, 'config.yaml'),
        uploadRoot,
        mcpRoot,
        baseUrl: 'http://127.0.0.1:8000',
        mode: 'operator',
        timeoutMs: 5000,
        modelTimeoutMs: 5000,
        gitTimeoutMs: 60000,
        logDirs: [],
        inboundMediaRoots: [],
    }, http);
    const status = await nora.status(undefined, async () => ({ pkgVersion: '1.19.1' }));
    assert.equal(status.runtimeMode, 'vanilla-st');
    assert.equal(status.vanillaStVerified, true);
    assert.equal(typeof nora.controlMap, 'undefined', '1.x controlMap meta tool must be deleted');
    assert.equal(typeof nora.configLocations, 'undefined', '1.x configLocations meta tool must be deleted');
});
