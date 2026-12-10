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

    await plane.setRegexEnabled({ scope: 'character', avatar: 'Aria.png', id: createdChar.id, enabled: false, confirm: true });
    assert.equal(mock.characters.get('Aria.png').data.extensions.regex_scripts[0].disabled, true);

    await plane.deleteRegex({ scope: 'character', avatar: 'Aria.png', id: createdChar.id, confirm: true });
    assert.equal(mock.characters.get('Aria.png').data.extensions.regex_scripts.length, 0);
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
