import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { StPresetsRegexQrPlane } from '../dist/st/presets-regex-qr-plane.js';

async function createPresetMock(t) {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-prq-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const userDataRoot = path.join(root, 'default-user');
    await fs.mkdir(path.join(userDataRoot, 'OpenAI Settings'), { recursive: true });
    await fs.mkdir(path.join(userDataRoot, 'instruct'), { recursive: true });
    await fs.mkdir(path.join(userDataRoot, 'QuickReplies'), { recursive: true });

    await fs.writeFile(
        path.join(userDataRoot, 'OpenAI Settings', 'Nora-CN-RP-Default.json'),
        JSON.stringify({
            temperature: 0.9,
            openai_max_tokens: 4096,
            max_tokens: 4096,
            ban_eos_token: false,
            add_bos_token: true,
            skip_special_tokens: true,
            custom_token_bans: '',
            tokenizer: 'cl100k_base',
            author: 'Nora',
            prompts: [
                { identifier: 'main', name: 'Main Prompt', role: 'system', content: 'Write vividly.' },
                { identifier: 'nsfw', name: 'Auxiliary', role: 'system', content: 'Stay consistent.' },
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
        }),
    );
    await fs.writeFile(path.join(userDataRoot, 'instruct', 'ChatML.json'), JSON.stringify({ name: 'ChatML', input_sequence: '<|im_start|>user\n' }));

    let settings = {
        main_api: 'openai',
        oai_settings: {
            preset_settings_openai: 'Nora-CN-RP-Default',
            custom_url: 'https://model.example/v1',
        },
        extension_settings: {
            disabledExtensions: ['third-party/keep-disabled'],
            regex: [],
            quickReplyV2: {
                isEnabled: false,
                config: { setList: [] },
            },
        },
    };
    const qrSets = new Map();
    const characters = new Map([
        ['Aria.png', {
            avatar: 'Aria.png',
            name: 'Aria',
            data: { name: 'Aria', extensions: { regex_scripts: [] } },
        }],
    ]);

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
        async get() { throw new Error('unexpected GET'); },
        async download() { throw new Error('unexpected download'); },
        async post(route, body) {
            if (route === '/api/settings/get') {
                return {
                    settings: JSON.stringify(settings),
                    openai_setting_names: ['Nora-CN-RP-Default'],
                    quickReplyPresets: [...qrSets.values()],
                };
            }
            if (route === '/api/settings/save') {
                settings = structuredClone(body);
                return { result: 'ok' };
            }
            if (route === '/api/presets/save') {
                const dir = path.join(userDataRoot, folderForApi[body.apiId]);
                await fs.mkdir(dir, { recursive: true });
                await fs.writeFile(path.join(dir, `${body.name}.json`), JSON.stringify(body.preset, null, 2));
                return { name: body.name };
            }
            if (route === '/api/presets/delete') {
                const file = path.join(userDataRoot, folderForApi[body.apiId], `${body.name}.json`);
                await fs.unlink(file);
                return { ok: true, text: 'OK' };
            }
            if (route === '/api/characters/get') {
                return characters.get(body.avatar_url) || null;
            }
            if (route === '/api/characters/merge-attributes') {
                const cur = characters.get(body.avatar);
                cur.data = {
                    ...cur.data,
                    ...(body.data || {}),
                    extensions: {
                        ...(cur.data.extensions || {}),
                        ...((body.data && body.data.extensions) || {}),
                    },
                };
                return { ok: true, text: 'OK' };
            }
            if (route === '/api/quick-replies/save') {
                qrSets.set(body.name, structuredClone(body));
                await fs.writeFile(path.join(userDataRoot, 'QuickReplies', `${body.name}.json`), JSON.stringify(body, null, 2));
                return { ok: true, text: 'OK' };
            }
            if (route === '/api/quick-replies/delete') {
                qrSets.delete(body.name);
                await fs.unlink(path.join(userDataRoot, 'QuickReplies', `${body.name}.json`)).catch(() => {});
                return { ok: true, text: 'OK' };
            }
            throw new Error(`unexpected POST ${route}`);
        },
    };

    return { root, userDataRoot, http, getSettings: () => settings, characters, qrSets };
}

test('Preset list, inspect, save (sampling + Prompt Manager), and delete enforce confirm and secret safety', async t => {
    const mock = await createPresetMock(t);
    const plane = new StPresetsRegexQrPlane({ userDataRoot: mock.userDataRoot }, mock.http);

    const listed = await plane.listPresets({});
    assert.equal(listed.ok, true);
    assert.equal(listed.activeChatPreset, 'Nora-CN-RP-Default');
    assert.ok(listed.presetsByApi.openai.includes('Nora-CN-RP-Default'));
    assert.ok(listed.presetsByApi.instruct.includes('ChatML'));

    const inspected = await plane.inspectPreset({ name: 'Nora-CN-RP-Default', apiId: 'openai' });
    assert.equal(inspected.ok, true);
    assert.equal(inspected.preset.temperature, 0.9);
    assert.equal(inspected.preset.openai_max_tokens, 4096);
    assert.equal(inspected.preset.max_tokens, 4096);
    assert.equal(inspected.preset.ban_eos_token, false);
    assert.equal(inspected.preset.add_bos_token, true);
    assert.equal(inspected.preset.skip_special_tokens, true);
    assert.equal(inspected.preset.custom_token_bans, '');
    assert.equal(inspected.preset.tokenizer, 'cl100k_base');
    assert.equal(inspected.preset.author, 'Nora');
    assert.deepEqual(inspected.redactedKeys, []);

    // Reject secret injection in preset save across credential key variants
    for (const secretPatch of [
        { api_key: 'sk-123456' },
        { apiKey: 'plain-key' },
        { access_token: 'abc' },
        { auth_token: 'abc' },
        { token: 'abc' },
        { secret: 'abc' },
        { password: 'abc' },
        { passwd: 'abc' },
        { credential: 'abc' },
        { cookie: 'abc' },
        { bearer: 'abc' },
        { authorization: 'abc' },
        { private_key: 'abc' },
    ]) {
        await assert.rejects(
            plane.savePreset({
                name: 'Evil',
                preset: secretPatch,
                confirm: true,
            }),
            { code: 'NORA_SENSITIVE_FIELD_DENIED' },
        );
    }

    // Save with Prompt Manager upsert, reorder, and sampling override including openai_max_tokens
    const saved = await plane.savePreset({
        name: 'Nora-CN-RP-Default',
        apiId: 'openai',
        sampling: { temperature: 1.05, top_p: 0.92, openai_max_tokens: 2048 },
        prompts: [
            { identifier: 'style_guard', name: 'Style Guard', role: 'system', content: 'Keep pacing tight.' },
        ],
        promptOrder: [
            { identifier: 'style_guard', enabled: true },
            { identifier: 'main', enabled: true },
        ],
        removePromptIdentifiers: ['nsfw'],
        selectActive: true,
        confirm: true,
    });
    assert.equal(saved.ok, true);
    assert.equal(saved.saved, true);
    assert.equal(saved.reloadRequired, true);
    assert.equal(saved.promptCount, 2);

    const after = await plane.inspectPreset({ name: 'Nora-CN-RP-Default', apiId: 'openai' });
    assert.equal(after.preset.temperature, 1.05);
    assert.equal(after.preset.top_p, 0.92);
    assert.equal(after.preset.openai_max_tokens, 2048);
    assert.equal(after.preset.ban_eos_token, false);
    assert.equal(after.preset.skip_special_tokens, true);
    assert.equal(after.preset.tokenizer, 'cl100k_base');
    assert.deepEqual(after.preset.prompts.map(p => p.identifier), ['main', 'style_guard']);
    assert.deepEqual(after.preset.prompt_order[0].order.map(o => o.identifier), ['style_guard', 'main']);

    // Verify selectActive:true actually merged prompts, prompt_order, and mapped sampling into oai_settings
    const activeOai = mock.getSettings().oai_settings;
    assert.equal(activeOai.preset_settings_openai, 'Nora-CN-RP-Default');
    assert.equal(activeOai.temp_openai, 1.05);
    assert.equal(activeOai.top_p_openai, 0.92);
    assert.equal(activeOai.openai_max_tokens, 2048);
    assert.deepEqual(activeOai.prompts.map(p => p.identifier), ['main', 'style_guard']);
    assert.deepEqual(activeOai.prompt_order[0].order.map(o => o.identifier), ['style_guard', 'main']);
    assert.equal(activeOai.custom_url, 'https://model.example/v1');

    // Non-openai preset categories also activate cleanly when selectActive: true
    const savedInstruct = await plane.savePreset({
        name: 'ChatML',
        apiId: 'instruct',
        preset: { name: 'ChatML', input_sequence: '<|im_start|>user\n', output_sequence: '<|im_start|>assistant\n' },
        selectActive: true,
        confirm: true,
    });
    assert.equal(savedInstruct.selectedActive, true);
    assert.equal(mock.getSettings().power_user.instruct.preset, 'ChatML');
    assert.equal(mock.getSettings().power_user.instruct.enabled, true);
    assert.equal(mock.getSettings().power_user.instruct.output_sequence, '<|im_start|>assistant\n');

    const savedSysprompt = await plane.savePreset({
        name: 'StrictRP',
        apiId: 'sysprompt',
        preset: { name: 'StrictRP', content: 'Stay in world.' },
        selectActive: true,
        confirm: true,
    });
    assert.equal(savedSysprompt.selectedActive, true);
    assert.equal(mock.getSettings().power_user.sysprompt.name, 'StrictRP');
    assert.equal('preset' in mock.getSettings().power_user.sysprompt, false);
    assert.equal(mock.getSettings().power_user.sysprompt.content, 'Stay in world.');

    const savedContext = await plane.savePreset({
        name: 'CompactCtx',
        apiId: 'context',
        preset: { name: 'CompactCtx', story_string: '{{description}}' },
        selectActive: true,
        confirm: true,
    });
    assert.equal(savedContext.selectedActive, true);
    assert.equal(mock.getSettings().power_user.context.preset, 'CompactCtx');

    const savedReasoning = await plane.savePreset({
        name: 'ThinkTag',
        apiId: 'reasoning',
        preset: { name: 'ThinkTag', prefix: '<think>', suffix: '</think>' },
        selectActive: true,
        confirm: true,
    });
    assert.equal(savedReasoning.selectedActive, true);
    assert.equal(mock.getSettings().power_user.reasoning.name, 'ThinkTag');
    assert.equal('preset' in mock.getSettings().power_user.reasoning, false);
    assert.equal(mock.getSettings().power_user.reasoning.prefix, '<think>');

    const savedTextgen = await plane.savePreset({
        name: 'MinP-Default',
        apiId: 'textgenerationwebui',
        preset: { temp: 0.8, min_p: 0.05 },
        selectActive: true,
        confirm: true,
    });
    assert.equal(savedTextgen.selectedActive, true);
    assert.equal(mock.getSettings().textgenerationwebui_settings.preset, 'MinP-Default');
    assert.equal(mock.getSettings().textgenerationwebui_settings.min_p, 0.05);

    const savedNovel = await plane.savePreset({
        name: 'ClioRP',
        apiId: 'novel',
        preset: { temperature: 1.2 },
        selectActive: true,
        confirm: true,
    });
    assert.equal(savedNovel.selectedActive, true);
    assert.equal(mock.getSettings().nai_settings.preset_settings_novel, 'ClioRP');

    const savedKobold = await plane.savePreset({
        name: 'KoboldRP',
        apiId: 'kobold',
        preset: { temp: 0.75 },
        selectActive: true,
        confirm: true,
    });
    assert.equal(savedKobold.selectedActive, true);
    assert.equal(mock.getSettings().kai_settings.preset_settings, 'KoboldRP');
    assert.equal(mock.getSettings().preset_settings, 'KoboldRP');

    // Delete preset
    const del = await plane.deletePreset({ name: 'ChatML', apiId: 'instruct', confirm: true });
    assert.equal(del.ok, true);
    assert.equal(del.deleted, true);
});

test('Regex CRUD supports both global and character scopes while preserving unrelated settings', async t => {
    const mock = await createPresetMock(t);
    const plane = new StPresetsRegexQrPlane({ userDataRoot: mock.userDataRoot }, mock.http);

    // Global regex upsert -> disable -> delete
    const createdGlobal = await plane.upsertRegex({
        scope: 'global',
        scriptName: 'Hide OOC',
        findRegex: '/\\(OOC:.*?\\)/g',
        replaceString: '',
        placement: [2],
        markdownOnly: true,
        promptOnly: false,
        runOnEdit: true,
        minDepth: 0,
        maxDepth: 10,
        confirm: true,
    });
    assert.equal(createdGlobal.ok, true);
    assert.equal(createdGlobal.created, true);
    assert.equal(createdGlobal.script.markdownOnly, true);
    assert.equal(mock.getSettings().oai_settings.custom_url, 'https://model.example/v1');
    assert.deepEqual(mock.getSettings().extension_settings.disabledExtensions, ['third-party/keep-disabled']);

    const toggled = await plane.setRegexEnabled({ scope: 'global', id: createdGlobal.id, enabled: false, confirm: true });
    assert.equal(toggled.enabled, false);
    assert.equal(mock.getSettings().extension_settings.regex[0].disabled, true);

    const deletedGlobal = await plane.deleteRegex({ scope: 'global', id: createdGlobal.id, confirm: true });
    assert.equal(deletedGlobal.deleted, true);
    assert.equal(mock.getSettings().extension_settings.regex.length, 0);

    // Character-scoped regex upsert -> toggle -> delete
    const createdChar = await plane.upsertRegex({
        scope: 'character',
        avatar: 'Aria.png',
        scriptName: 'Status Card Cleanup',
        findRegex: '/<status>[\\s\\S]*?<\\/status>/g',
        replaceString: '',
        placement: [2],
        promptOnly: true,
        confirm: true,
    });
    assert.equal(createdChar.ok, true);
    assert.equal(createdChar.scope, 'character');
    assert.equal(mock.characters.get('Aria.png').data.extensions.regex_scripts.length, 1);
    // Character-scoped regex upsert automatically allows Aria.png in extension_settings.character_allowed_regex
    assert.deepEqual(mock.getSettings().extension_settings.character_allowed_regex, ['Aria.png']);

    // Second upsert must deduplicate character_allowed_regex
    await plane.upsertRegex({
        scope: 'character',
        avatar: 'Aria.png',
        scriptName: 'Second Rule',
        findRegex: '/foo/g',
        replaceString: 'bar',
        confirm: true,
    });
    assert.deepEqual(mock.getSettings().extension_settings.character_allowed_regex, ['Aria.png']);

    await plane.setRegexEnabled({ scope: 'character', avatar: 'Aria.png', id: createdChar.id, enabled: false, confirm: true });
    assert.equal(mock.characters.get('Aria.png').data.extensions.regex_scripts[0].disabled, true);

    // Removing from allowlist then re-enabling via setRegexEnabled(scope:'character', enabled:true) re-adds Aria.png
    mock.getSettings().extension_settings.character_allowed_regex = [];
    await plane.setRegexEnabled({ scope: 'character', avatar: 'Aria.png', id: createdChar.id, enabled: true, confirm: true });
    assert.deepEqual(mock.getSettings().extension_settings.character_allowed_regex, ['Aria.png']);

    await plane.deleteRegex({ scope: 'character', avatar: 'Aria.png', id: createdChar.id, confirm: true });
    assert.equal(mock.characters.get('Aria.png').data.extensions.regex_scripts.length, 1);
});

test('Quick Reply set upsert & delete preserve model config and update global setList cleanly', async t => {
    const mock = await createPresetMock(t);
    const plane = new StPresetsRegexQrPlane({ userDataRoot: mock.userDataRoot }, mock.http);

    const saved = await plane.upsertQuickReplySet({
        name: 'RP Helpers',
        qrList: [
            { label: 'Continue', message: '/continue', title: 'Continue scene' },
            { label: 'Summary', message: 'Summarize the scene so far.' },
        ],
        enableGlobal: true,
        confirm: true,
    });
    assert.equal(saved.ok, true);
    assert.equal(saved.buttonCount, 2);
    assert.equal(mock.getSettings().extension_settings.quickReplyV2.isEnabled, true);
    assert.equal(mock.getSettings().oai_settings.custom_url, 'https://model.example/v1');

    const deleted = await plane.deleteQuickReplySet({ name: 'RP Helpers', confirm: true });
    assert.equal(deleted.ok, true);
    assert.equal(deleted.deleted, true);
    assert.equal(mock.qrSets.has('RP Helpers'), false);
});

test('Regression: st.quick_reply.upsert_set preserves omitted set-level and item-level fields on update', async t => {
    const mock = await createPresetMock(t);
    const existingSet = {
        version: 2,
        name: 'RichSet',
        disableSend: true,
        placeBeforeInput: true,
        injectInput: true,
        color: 'rgba(10, 20, 30, 0.5)',
        onlyBorderColor: true,
        qrList: [
            {
                id: 7,
                icon: 'fa-wand-magic-sparkles',
                showLabel: true,
                label: 'Cast Spell',
                title: 'Original tooltip',
                message: '/echo old',
                contextList: [{ set: 'SubMenu', isChained: true }],
                preventAutoExecute: false,
                isHidden: true,
                executeOnStartup: true,
                executeOnUser: false,
                executeOnAi: true,
                executeOnChatChange: false,
                executeOnGroupMemberDraft: false,
                executeOnNewChat: true,
                automationId: 'spell-auto-1',
            },
        ],
    };
    mock.qrSets.set('RichSet', structuredClone(existingSet));
    await fs.writeFile(path.join(mock.userDataRoot, 'QuickReplies', 'RichSet.json'), JSON.stringify(existingSet, null, 2));

    const plane = new StPresetsRegexQrPlane({ userDataRoot: mock.userDataRoot }, mock.http);
    const updated = await plane.upsertQuickReplySet({
        name: 'RichSet',
        qrList: [
            { id: 7, label: 'Cast Spell', message: '/echo updated' },
        ],
        confirm: true,
    });
    assert.equal(updated.ok, true);
    const stored = mock.qrSets.get('RichSet');
    assert.equal(stored.disableSend, true);
    assert.equal(stored.placeBeforeInput, true);
    assert.equal(stored.injectInput, true);
    assert.equal(stored.color, 'rgba(10, 20, 30, 0.5)');
    assert.equal(stored.onlyBorderColor, true);
    assert.equal(stored.qrList[0].message, '/echo updated');
    assert.equal(stored.qrList[0].icon, 'fa-wand-magic-sparkles');
    assert.equal(stored.qrList[0].showLabel, true);
    assert.equal(stored.qrList[0].title, 'Original tooltip');
    assert.deepEqual(stored.qrList[0].contextList, [{ set: 'SubMenu', isChained: true }]);
    assert.equal(stored.qrList[0].preventAutoExecute, false);
    assert.equal(stored.qrList[0].isHidden, true);
    assert.equal(stored.qrList[0].executeOnStartup, true);
    assert.equal(stored.qrList[0].executeOnAi, true);
    assert.equal(stored.qrList[0].executeOnNewChat, true);
    assert.equal(stored.qrList[0].automationId, 'spell-auto-1');
});

test('Regression: official ST preset with existing proxy_password allows savePreset & preset regex edits while rejecting caller-supplied secrets', async t => {
    const mock = await createPresetMock(t);
    const defaultPresetPath = path.join(mock.userDataRoot, 'OpenAI Settings', 'Default.json');
    await fs.writeFile(
        defaultPresetPath,
        JSON.stringify({
            temperature: 1,
            openai_max_tokens: 300,
            proxy_password: '',
            prompts: [
                { identifier: 'main', name: 'Main Prompt', role: 'system', content: 'Default prompt.' },
            ],
            prompt_order: [
                { character_id: 100001, order: [{ identifier: 'main', enabled: true }] },
            ],
            extensions: {
                regex_scripts: [],
            },
        }, null, 2),
    );

    const plane = new StPresetsRegexQrPlane({ userDataRoot: mock.userDataRoot }, mock.http);

    // 1. savePreset with sampling (openai_max_tokens) and prompts succeeds and preserves existing proxy_password
    const savedSamplingAndPrompts = await plane.savePreset({
        name: 'Default',
        apiId: 'openai',
        sampling: { openai_max_tokens: 1024 },
        prompts: [
            { identifier: 'l2_guard', name: 'L2 Guard', role: 'system', content: 'Keep formatting clean.' },
        ],
        confirm: true,
    });
    assert.equal(savedSamplingAndPrompts.ok, true);
    assert.equal(savedSamplingAndPrompts.saved, true);
    assert.equal(savedSamplingAndPrompts.promptCount, 2);

    const rawAfterSave = JSON.parse(await fs.readFile(defaultPresetPath, 'utf8'));
    assert.equal(rawAfterSave.openai_max_tokens, 1024);
    assert.equal(rawAfterSave.proxy_password, '');
    assert.deepEqual(rawAfterSave.prompts.map(p => p.identifier), ['main', 'l2_guard']);

    // 2. savePreset with preset patch (max_tokens) succeeds and preserves existing proxy_password
    const savedPresetPatch = await plane.savePreset({
        name: 'Default',
        apiId: 'openai',
        preset: { max_tokens: 2048 },
        confirm: true,
    });
    assert.equal(savedPresetPatch.ok, true);
    const rawAfterPatch = JSON.parse(await fs.readFile(defaultPresetPath, 'utf8'));
    assert.equal(rawAfterPatch.max_tokens, 2048);
    assert.equal(rawAfterPatch.proxy_password, '');

    // 3. Preset regex scripts (writePresetRegexScripts via preset_upsert / reorder / preset_delete) succeed and preserve proxy_password
    const upserted1 = await plane.manageRegex({
        action: 'preset_upsert',
        apiId: 'openai',
        presetName: 'Default',
        scriptName: 'Trim OOC',
        findRegex: '/\\(OOC:.*?\\)/g',
        replaceString: '',
        confirm: true,
    });
    assert.equal(upserted1.ok, true);
    assert.equal(upserted1.saved, true);

    const upserted2 = await plane.manageRegex({
        action: 'preset_upsert',
        apiId: 'openai',
        presetName: 'Default',
        scriptName: 'Normalize Quotes',
        findRegex: '/“|”/g',
        replaceString: '"',
        confirm: true,
    });
    assert.equal(upserted2.ok, true);

    const reordered = await plane.manageRegex({
        action: 'reorder',
        scope: 'preset',
        apiId: 'openai',
        presetName: 'Default',
        orderedIds: [upserted2.id, upserted1.id],
        confirm: true,
    });
    assert.equal(reordered.ok, true);
    assert.deepEqual(reordered.order, [upserted2.id, upserted1.id]);

    const rawAfterRegex = JSON.parse(await fs.readFile(defaultPresetPath, 'utf8'));
    assert.equal(rawAfterRegex.proxy_password, '');
    assert.equal(rawAfterRegex.extensions.regex_scripts.length, 2);

    const deletedRegex = await plane.manageRegex({
        action: 'preset_delete',
        apiId: 'openai',
        presetName: 'Default',
        id: upserted1.id,
        confirm: true,
    });
    assert.equal(deletedRegex.ok, true);
    assert.equal(deletedRegex.deleted, true);

    const rawAfterDelete = JSON.parse(await fs.readFile(defaultPresetPath, 'utf8'));
    assert.equal(rawAfterDelete.proxy_password, '');
    assert.equal(rawAfterDelete.extensions.regex_scripts.length, 1);

    // 4. Caller-supplied sensitive keys or secret values are still hard-rejected
    for (const badReq of [
        { name: 'Default', apiId: 'openai', preset: { proxy_password: '' }, confirm: true },
        { name: 'Default', apiId: 'openai', preset: { proxy_password: 'leaked' }, confirm: true },
        { name: 'Default', apiId: 'openai', preset: { api_key: 'sk-12345678' }, confirm: true },
        {
            name: 'Default',
            apiId: 'openai',
            prompts: [{ identifier: 'bad_prompt', name: 'Bad', role: 'system', content: 'Use sk-1234567890abcdef' }],
            confirm: true,
        },
    ]) {
        await assert.rejects(plane.savePreset(badReq), { code: 'NORA_SENSITIVE_FIELD_DENIED' });
    }

    await assert.rejects(
        plane.manageRegex({
            action: 'preset_upsert',
            apiId: 'openai',
            presetName: 'Default',
            scriptName: 'Leak Key',
            findRegex: '/foo/g',
            replaceString: 'sk-1234567890abcdef',
            confirm: true,
        }),
        { code: 'NORA_SENSITIVE_FIELD_DENIED' },
    );
});

test('inspectPreset reports accurate promptContentChars/enabled stats and summarizes oversized prompt_order without bloat', async t => {
    const mock = await createPresetMock(t);
    const plane = new StPresetsRegexQrPlane({ userDataRoot: mock.userDataRoot }, mock.http);

    // 1) Giant preset: 238 prompts + huge extensions (>1M totalChars) + large prompt_order (>15k chars, 2 groups)
    const prompts238 = Array.from({ length: 238 }, (_, i) => ({
        identifier: `block_${String(i).padStart(3, '0')}_uuid_segment_123456`,
        name: `Prompt Block ${i}`,
        role: 'system',
        content: i % 10 === 0 ? '' : `Body_${i}_` + '中'.repeat(120),
    }));
    const activeOrder100001 = prompts238.map((p, i) => ({
        identifier: p.identifier,
        enabled: i % 3 !== 0,
    }));
    const fallbackOrder100000 = prompts238.slice(0, 20).map((p) => ({
        identifier: p.identifier,
        enabled: true,
    }));
    const rawPromptOrder = [
        { character_id: 100000, order: fallbackOrder100000 },
        { character_id: 100001, order: activeOrder100001 },
    ];
    const expectedPromptOrderChars = JSON.stringify(rawPromptOrder).length;
    assert.ok(expectedPromptOrderChars > 15000, `Expected large prompt_order > 15000 chars, got ${expectedPromptOrderChars}`);

    const expectedPromptContentChars = prompts238.reduce((sum, p) => sum + p.content.length, 0);
    const expectedEnabledCount = activeOrder100001.filter((e) => e.enabled === true).length;
    const enabledSet = new Set(activeOrder100001.filter((e) => e.enabled === true).map((e) => e.identifier));
    const expectedEnabledContentChars = prompts238
        .filter((p) => enabledSet.has(p.identifier))
        .reduce((sum, p) => sum + p.content.length, 0);

    await fs.writeFile(
        path.join(mock.userDataRoot, 'OpenAI Settings', 'GiantBloatPreset.json'),
        JSON.stringify({
            temperature: 0.95,
            openai_max_tokens: 4096,
            prompts: prompts238,
            prompt_order: rawPromptOrder,
            extensions: {
                SPreset: { megaPayload: 'X'.repeat(1_050_000) },
            },
        }),
    );

    // L1 overview with bounded prompts
    const l1 = await plane.inspectPreset({
        name: 'GiantBloatPreset',
        apiId: 'openai',
        maxPrompts: 4,
        maxPromptChars: 220,
    });
    assert.equal(l1.ok, true);
    assert.equal(l1.truncated, true);
    assert.ok(l1.totalChars > 1_000_000);
    assert.equal(l1.promptCount, 238);
    assert.equal(l1.promptContentChars, expectedPromptContentChars);
    assert.ok(l1.promptContentChars < 50_000, 'promptContentChars must reflect real prompt content, not 1M+ JSON bloat');
    assert.equal(l1.enabledPromptCount, expectedEnabledCount);
    assert.equal(l1.enabledPromptContentChars, expectedEnabledContentChars);
    assert.equal(l1.preset.prompts.length, 4);
    assert.deepEqual(l1.preset.prompt_order, {
        truncated: true,
        totalChars: expectedPromptOrderChars,
        groupCount: 2,
        totalEntries: 238,
        enabledEntries: expectedEnabledCount,
        disabledEntries: 238 - expectedEnabledCount,
        sampleOrder: activeOrder100001.slice(0, 12),
    });
    assert.ok(
        JSON.stringify(l1).length < 10000,
        `Expected L1 serialized inspectPreset payload < 10000 chars, got ${JSON.stringify(l1).length}`,
    );

    // identifier focused mode
    const focused = await plane.inspectPreset({
        name: 'GiantBloatPreset',
        apiId: 'openai',
        identifier: prompts238[5].identifier,
    });
    assert.equal(focused.ok, true);
    assert.equal(focused.truncated, true);
    assert.ok(focused.totalChars > 1_000_000);
    assert.equal(focused.promptCount, 238);
    assert.equal(focused.promptContentChars, expectedPromptContentChars);
    assert.equal(focused.enabledPromptCount, expectedEnabledCount);
    assert.equal(focused.enabledPromptContentChars, expectedEnabledContentChars);
    assert.equal(focused.preset.prompts.length, 1);
    assert.equal(focused.preset.prompts[0].content, prompts238[5].content);
    assert.equal(focused.preset.prompt_order.truncated, true);
    assert.equal(focused.preset.prompt_order.sampleOrder.length, 12);
    assert.ok(
        JSON.stringify(focused).length < 10000,
        `Expected identifier-focused serialized payload < 10000 chars, got ${JSON.stringify(focused).length}`,
    );

    // full: true enforces <= 36,000 char safe ceiling on >1MB presets (zero >50KB spillover) while keeping accurate top-level stats
    const fullRes = await plane.inspectPreset({
        name: 'GiantBloatPreset',
        apiId: 'openai',
        full: true,
    });
    assert.equal(fullRes.ok, true);
    assert.equal(fullRes.truncated, true);
    assert.ok(JSON.stringify(fullRes).length <= 36000, `Expected full:true <=36000 chars, got ${JSON.stringify(fullRes).length}`);
    assert.ok(typeof fullRes.paginationHint === 'string' && fullRes.paginationHint.length > 0);
    assert.ok(fullRes.totalChars > 1_000_000);
    assert.equal(fullRes.promptCount, 238);
    assert.equal(fullRes.promptContentChars, expectedPromptContentChars);
    assert.equal(fullRes.enabledPromptCount, expectedEnabledCount);
    assert.equal(fullRes.enabledPromptContentChars, expectedEnabledContentChars);

    // 2) Small prompt_order (<= 2000 chars) without character_id=100001 falls back to first group and is NOT truncated
    const smallOrder = [
        {
            character_id: 100000,
            order: [
                { identifier: 'p1', enabled: true },
                { identifier: 'p2', enabled: false },
                { identifier: 'p3', enabled: true },
            ],
        },
    ];
    assert.ok(JSON.stringify(smallOrder).length <= 2000);
    await fs.writeFile(
        path.join(mock.userDataRoot, 'OpenAI Settings', 'SmallOrderPreset.json'),
        JSON.stringify({
            temperature: 0.7,
            prompts: [
                { identifier: 'p1', content: 'Alpha' },
                { identifier: 'p2', content: 'BetaDisabled' },
                { identifier: 'p3', content: 'Gamma!' },
            ],
            prompt_order: smallOrder,
        }),
    );

    const smallL1 = await plane.inspectPreset({ name: 'SmallOrderPreset', apiId: 'openai' });
    assert.equal(smallL1.truncated, false);
    assert.equal(smallL1.promptCount, 3);
    assert.equal(smallL1.promptContentChars, 'Alpha'.length + 'BetaDisabled'.length + 'Gamma!'.length);
    assert.equal(smallL1.enabledPromptCount, 2);
    assert.equal(smallL1.enabledPromptContentChars, 'Alpha'.length + 'Gamma!'.length);
    assert.deepEqual(smallL1.preset.prompt_order, smallOrder);

    const smallFocused = await plane.inspectPreset({ name: 'SmallOrderPreset', apiId: 'openai', identifier: 'p2' });
    assert.equal(smallFocused.truncated, false);
    assert.equal(smallFocused.enabledPromptCount, 2);
    assert.equal(smallFocused.enabledPromptContentChars, 'Alpha'.length + 'Gamma!'.length);
    assert.deepEqual(smallFocused.preset.prompt_order, smallOrder);

    // 3) Preset without prompt_order (and empty prompt_order: []) falls back to prompts where enabled !== false
    await fs.writeFile(
        path.join(mock.userDataRoot, 'OpenAI Settings', 'NoOrderPreset.json'),
        JSON.stringify({
            temperature: 0.8,
            prompts: [
                { identifier: 'implicit_on', content: 'ImplicitOn' },
                { identifier: 'explicit_on', content: 'ExplicitOn!', enabled: true },
                { identifier: 'marker_no_content', marker: true },
                { identifier: 'explicit_off', content: 'ExplicitOffXXXX', enabled: false },
            ],
        }),
    );
    await fs.writeFile(
        path.join(mock.userDataRoot, 'OpenAI Settings', 'EmptyOrderPreset.json'),
        JSON.stringify({
            temperature: 0.8,
            prompts: [
                { identifier: 'implicit_on', content: 'ImplicitOn' },
                { identifier: 'explicit_off', content: 'ExplicitOffXXXX', enabled: false },
            ],
            prompt_order: [],
        }),
    );

    for (const req of [
        { name: 'NoOrderPreset', apiId: 'openai' },
        { name: 'NoOrderPreset', apiId: 'openai', identifier: 'explicit_off' },
        { name: 'NoOrderPreset', apiId: 'openai', full: true },
    ]) {
        const res = await plane.inspectPreset(req);
        assert.equal(res.promptCount, 4);
        assert.equal(res.promptContentChars, 'ImplicitOn'.length + 'ExplicitOn!'.length + 'ExplicitOffXXXX'.length);
        assert.equal(res.enabledPromptCount, 3);
        assert.equal(res.enabledPromptContentChars, 'ImplicitOn'.length + 'ExplicitOn!'.length);
    }

    const emptyOrderRes = await plane.inspectPreset({ name: 'EmptyOrderPreset', apiId: 'openai' });
    assert.equal(emptyOrderRes.truncated, false);
    assert.equal(emptyOrderRes.promptCount, 2);
    assert.equal(emptyOrderRes.promptContentChars, 'ImplicitOn'.length + 'ExplicitOffXXXX'.length);
    assert.equal(emptyOrderRes.enabledPromptCount, 1);
    assert.equal(emptyOrderRes.enabledPromptContentChars, 'ImplicitOn'.length);
    assert.deepEqual(emptyOrderRes.preset.prompt_order, []);
});

test('st.preset.save returns appliedPromptOrder receipt for explicit promptOrder and promptPatches.enabled toggles (including already-false no-op blocks)', async t => {
    const mock = await createPresetMock(t);
    const plane = new StPresetsRegexQrPlane({ userDataRoot: mock.userDataRoot }, mock.http);

    // 1. promptOrder containing one already-false block (nsfw) and one flipped block (main: true -> false)
    const savedOrder = await plane.savePreset({
        name: 'Nora-CN-RP-Default',
        apiId: 'openai',
        promptOrder: [
            { identifier: 'nsfw', enabled: false },
            { identifier: 'main', enabled: false },
            { identifier: 'nsfw', enabled: false },
        ],
        confirm: true,
    });
    assert.equal(savedOrder.ok, true);
    assert.deepEqual(savedOrder.appliedPromptOrder, [
        { identifier: 'nsfw', name: 'Auxiliary', beforeEnabled: false, enabled: false },
        { identifier: 'main', name: 'Main Prompt', beforeEnabled: true, enabled: false },
    ]);

    // 2. promptPatches with enabled override also populates appliedPromptOrder
    const savedPatch = await plane.savePreset({
        name: 'Nora-CN-RP-Default',
        apiId: 'openai',
        promptPatches: [
            { identifier: 'nsfw', enabled: true },
        ],
        confirm: true,
    });
    assert.equal(savedPatch.ok, true);
    assert.deepEqual(savedPatch.appliedPromptOrder, [
        { identifier: 'nsfw', name: 'Auxiliary', beforeEnabled: false, enabled: true },
    ]);

    // 3. Sampling-only save without promptOrder or promptPatches.enabled omits appliedPromptOrder
    const savedSampling = await plane.savePreset({
        name: 'Nora-CN-RP-Default',
        apiId: 'openai',
        sampling: { temperature: 0.85 },
        confirm: true,
    });
    assert.equal(savedSampling.ok, true);
    assert.equal('appliedPromptOrder' in savedSampling, false);
});
