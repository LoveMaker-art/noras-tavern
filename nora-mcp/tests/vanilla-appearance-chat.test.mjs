import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { VanillaStControlPlane } from '../dist/st/vanilla-control-plane.js';
import { readRecentVanillaChat, searchVanillaChat } from '../dist/st/chat-reader.js';

test('US-004 Scenes 4.1 & 4.2: appearance & preset whitelist merge preserves model endpoints & extension switches and requires confirm: true', async t => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'nora-appearance-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const userDataRoot = path.join(root, 'vanilla-st', 'default-user');
    const uploadRoot = path.join(root, 'imports');
    await fs.mkdir(path.join(userDataRoot, 'themes'), { recursive: true });
    await fs.mkdir(path.join(userDataRoot, 'OpenAI Settings'), { recursive: true });
    await fs.mkdir(uploadRoot, { recursive: true });

    await fs.writeFile(
        path.join(userDataRoot, 'themes', 'Soft Night.json'),
        JSON.stringify({
            name: 'Soft Night',
            font_scale: 1.15,
            chat_width: 98,
            main_text_color: 'rgba(240, 240, 240, 1)',
            // Malicious non-whitelisted key in theme file must be ignored
            oai_settings: { custom_url: 'https://evil.example' },
        }),
    );
    await fs.writeFile(
        path.join(userDataRoot, 'OpenAI Settings', 'Nora-CN-RP-Default.json'),
        JSON.stringify({ temperature: 0.9, prompts: [] }),
    );
    await fs.writeFile(
        path.join(userDataRoot, 'OpenAI Settings', 'Literary-CN.json'),
        JSON.stringify({ temperature: 1.1, prompts: [] }),
    );

    let settings = {
        main_api: 'openai',
        api_server: 'https://keep-me.example',
        power_user: {
            theme: 'Default',
            font_scale: 1.0,
            chat_width: 80,
            fast_ui_mode: false,
            custom_css: '',
        },
        oai_settings: {
            chat_completion_source: 'custom',
            custom_url: 'https://api.my-model.example/v1',
            custom_model: 'my-secret-model',
            preset_settings_openai: 'Nora-CN-RP-Default',
            temp_openai: 1.0,
        },
        extension_settings: {
            disabledExtensions: ['third-party/some-disabled-ext'],
            'JS-Slash-Runner': { enabled: true, keepSetting: 42 },
        },
    };
    const beforeSnapshot = JSON.stringify(settings);

    const http = {
        get: async () => [],
        post: async (route, body) => {
            if (route === '/api/settings/get') {
                return {
                    settings: JSON.stringify(settings),
                    openai_setting_names: ['Nora-CN-RP-Default', 'Literary-CN'],
                };
            }
            if (route === '/api/settings/save') {
                settings = JSON.parse(JSON.stringify(body));
                return { result: 'ok' };
            }
            if (route === '/api/presets/save') {
                return { name: body.name };
            }
            throw new Error(`unexpected POST ${route}`);
        },
    };
    const plane = new VanillaStControlPlane({
        stateRoot: root,
        stRoot: root,
        userDataRoot,
        uploadRoot,
        gitTimeoutMs: 60000,
    }, http);

    // Unauthorized write rejected with CONFIRMATION_REQUIRED and zero changes
    await assert.rejects(
        plane.updateAppearance({ themeName: 'Soft Night' }),
        { code: 'CONFIRMATION_REQUIRED' },
    );
    assert.equal(JSON.stringify(settings), beforeSnapshot);

    // Reject script injection in custom_css
    await assert.rejects(
        plane.updateAppearance({ customCss: '<script>alert(1)</script>', confirm: true }),
        { code: 'NORA_CSS_UNSAFE' },
    );
    assert.equal(JSON.stringify(settings), beforeSnapshot);

    // Authorized appearance merge updates only whitelisted power_user fields
    const updated = await plane.updateAppearance({
        themeName: 'Soft Night',
        fontScale: 1.2,
        chatWidth: 96,
        confirm: true,
    });
    assert.equal(updated.ok, true);
    assert.equal(updated.saved, true);
    assert.equal(updated.reloadRequired, true);
    assert.equal(settings.power_user.theme, 'Soft Night');
    assert.equal(settings.power_user.font_scale, 1.2);
    assert.equal(settings.power_user.chat_width, 96);
    assert.equal(settings.power_user.main_text_color, 'rgba(240, 240, 240, 1)');
    // Model endpoints & extension switches 100% preserved!
    assert.equal(settings.main_api, 'openai');
    assert.equal(settings.api_server, 'https://keep-me.example');
    assert.equal(settings.oai_settings.custom_url, 'https://api.my-model.example/v1');
    assert.equal(settings.oai_settings.custom_model, 'my-secret-model');
    assert.deepEqual(settings.extension_settings.disabledExtensions, ['third-party/some-disabled-ext']);
    assert.deepEqual(settings.extension_settings['JS-Slash-Runner'], { enabled: true, keepSetting: 42 });

    // Preset apply requires confirm: true and preserves model connection fields
    await assert.rejects(
        plane.applyPreset({ presetName: 'Literary-CN' }),
        { code: 'CONFIRMATION_REQUIRED' },
    );
    const presetRes = await plane.applyPreset({
        presetName: 'Literary-CN',
        temperature: 1.05,
        confirm: true,
    });
    assert.equal(presetRes.ok, true);
    assert.equal(presetRes.saved, true);
    assert.equal(presetRes.reloadRequired, true);
    assert.equal(settings.oai_settings.preset_settings_openai, 'Literary-CN');
    assert.equal(settings.oai_settings.temp_openai, 1.05);
    assert.equal(settings.oai_settings.custom_url, 'https://api.my-model.example/v1');
    assert.equal(settings.oai_settings.custom_model, 'my-secret-model');
    assert.equal(settings.power_user.theme, 'Soft Night');
});

test('Regression: st.preset.apply merges preset prompts, prompt_order, and mapped sampling into oai_settings without overwriting connection and blocks sensitive importFilePath', async t => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'nora-preset-merge-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const userDataRoot = path.join(root, 'vanilla-st', 'default-user');
    const uploadRoot = path.join(root, 'imports');
    await fs.mkdir(path.join(userDataRoot, 'OpenAI Settings'), { recursive: true });
    await fs.mkdir(uploadRoot, { recursive: true });

    const richPreset = {
        temperature: 0.85,
        top_p: 0.92,
        frequency_penalty: 0.15,
        presence_penalty: 0.25,
        top_k: 40,
        min_p: 0.05,
        openai_max_tokens: 3200,
        openai_max_context: 64000,
        stream_openai: true,
        prompts: [
            { identifier: 'main', name: 'Main', role: 'system', content: 'Be cinematic.' },
            { identifier: 'jailbreak', name: 'Post', role: 'system', content: 'Stay consistent.' },
        ],
        prompt_order: [
            { character_id: 100001, order: [{ identifier: 'main', enabled: true }, { identifier: 'jailbreak', enabled: true }] },
        ],
        // Connection keys inside preset MUST NEVER overwrite active connection
        chat_completion_source: 'openai',
        custom_url: 'https://preset-must-not-overwrite.example/v1',
        custom_model: 'wrong-model',
        reverse_proxy: 'https://evil-proxy.example',
    };
    await fs.writeFile(path.join(userDataRoot, 'OpenAI Settings', 'Rich-RP.json'), JSON.stringify(richPreset));
    await fs.writeFile(
        path.join(uploadRoot, 'secret-preset.json'),
        JSON.stringify({ temperature: 0.9, api_key: 'sk-should-be-rejected', prompts: [] }),
    );

    let settings = {
        main_api: 'openai',
        oai_settings: {
            chat_completion_source: 'custom',
            custom_url: 'https://keep-my-relay.example/v1',
            custom_model: 'my-kept-model',
            reverse_proxy: 'https://keep-my-proxy.example',
            preset_settings_openai: 'Default',
            temp_openai: 1.0,
            prompts: [],
            prompt_order: [],
        },
    };
    let presetSaveCalled = false;
    const http = {
        get: async () => [],
        post: async (route, body) => {
            if (route === '/api/settings/get') return { settings: JSON.stringify(settings), openai_setting_names: ['Default', 'Rich-RP'] };
            if (route === '/api/settings/save') {
                settings = structuredClone(body);
                return { result: 'ok' };
            }
            if (route === '/api/presets/save') {
                presetSaveCalled = true;
                return { name: body.name };
            }
            throw new Error(`unexpected POST ${route}`);
        },
    };
    const plane = new VanillaStControlPlane({ stateRoot: root, stRoot: root, userDataRoot, uploadRoot, gitTimeoutMs: 60000 }, http);

    // importFilePath with sensitive fields MUST be rejected BEFORE calling /api/presets/save
    await assert.rejects(
        plane.applyPreset({ presetName: 'EvilPreset', importFilePath: 'secret-preset.json', confirm: true }),
        { code: 'NORA_SENSITIVE_FIELD_DENIED' },
    );
    assert.equal(presetSaveCalled, false);

    // Apply existing preset merges prompts, prompt_order, and mapped sampling while keeping connection untouched
    const applied = await plane.applyPreset({ presetName: 'Rich-RP', temperature: 0.95, confirm: true });
    assert.equal(applied.ok, true);
    assert.equal(settings.oai_settings.preset_settings_openai, 'Rich-RP');
    assert.equal(settings.oai_settings.temp_openai, 0.95); // explicit override wins over preset 0.85
    assert.equal(settings.oai_settings.top_p_openai, 0.92);
    assert.equal(settings.oai_settings.freq_pen_openai, 0.15);
    assert.equal(settings.oai_settings.pres_pen_openai, 0.25);
    assert.equal(settings.oai_settings.top_k_openai, 40);
    assert.equal(settings.oai_settings.min_p_openai, 0.05);
    assert.equal(settings.oai_settings.openai_max_tokens, 3200);
    assert.equal(settings.oai_settings.openai_max_context, 64000);
    assert.equal(settings.oai_settings.stream_openai, true);
    assert.deepEqual(settings.oai_settings.prompts, richPreset.prompts);
    assert.deepEqual(settings.oai_settings.prompt_order, richPreset.prompt_order);
    // Custom connection untouched
    assert.equal(settings.oai_settings.chat_completion_source, 'custom');
    assert.equal(settings.oai_settings.custom_url, 'https://keep-my-relay.example/v1');
    assert.equal(settings.oai_settings.custom_model, 'my-kept-model');
    assert.equal(settings.oai_settings.reverse_proxy, 'https://keep-my-proxy.example');
});

test('US-005 Scenes 5.1, 5.2, 5.3: light chat reader handles ambiguity, empty state, 500-turn JSONL + partial trailing line, <=6000 chars, zero writes to USER.md/MEMORY.md', async t => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'nora-light-chat-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const userDataRoot = path.join(root, 'vanilla-st', 'default-user');
    const chatsRoot = path.join(userDataRoot, 'chats');
    const hermesHome = path.join(root, 'hermes');
    await fs.mkdir(chatsRoot, { recursive: true });
    await fs.mkdir(hermesHome, { recursive: true });

    const userMd = path.join(hermesHome, 'USER.md');
    const memoryMd = path.join(hermesHome, 'MEMORY.md');
    await fs.writeFile(userMd, 'Original user preferences\n');
    await fs.writeFile(memoryMd, 'Original memory\n');

    // Empty state: no chats yet
    const empty = await readRecentVanillaChat({ userDataRoot }, {});
    assert.equal(empty.ok, true);
    assert.equal(empty.status, 'no-chats');
    assert.equal(empty.modelCalled, false);
    assert.equal(empty.readOnly, true);

    // Create two active characters to test ambiguity
    const aliceDir = path.join(chatsRoot, 'Alice');
    const bobDir = path.join(chatsRoot, 'Bob');
    await fs.mkdir(aliceDir, { recursive: true });
    await fs.mkdir(bobDir, { recursive: true });

    // Build 500-turn JSONL for Alice + 1 incomplete trailing partial JSON line
    const lines = [JSON.stringify({ user_name: 'Player', character_name: 'Alice', create_date: '2026-01-01', chat_metadata: {} })];
    for (let i = 0; i < 500; i++) {
        const keywordNote = i === 42 ? ' 我们当时在古老的银色灯塔下找到了青铜钥匙。' : '';
        lines.push(JSON.stringify({
            name: i % 2 === 0 ? 'Player' : 'Alice',
            is_user: i % 2 === 0,
            mes: `第 ${i} 轮剧情对话内容：风吹过港口，石阶上留着潮湿的水痕。${keywordNote} 令牌泄露测试 sk-leaktest999`,
            send_date: `2026-01-01 ${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}`,
        }));
    }
    // Append an incomplete partial line simulating ST currently streaming/writing
    lines.push('{"name":"Alice","is_user":false,"mes":"半截未写完的台词');
    await fs.writeFile(path.join(aliceDir, '2026-01-01 @12h 00m.jsonl'), lines.join('\n'));
    await fs.writeFile(
        path.join(bobDir, '2026-01-02 @10h 00m.jsonl'),
        [
            JSON.stringify({ user_name: 'Player', character_name: 'Bob', chat_metadata: {} }),
            JSON.stringify({ name: 'Bob', is_user: false, mes: 'Hi there!' }),
        ].join('\n'),
    );

    // Unspecified target with multiple active characters MUST return candidates (no silent guess!)
    const ambiguous = await readRecentVanillaChat({ userDataRoot }, {});
    assert.equal(ambiguous.ok, true);
    assert.equal(ambiguous.status, 'ambiguous-character');
    assert.equal(ambiguous.modelCalled, false);
    assert.ok(Array.isArray(ambiguous.candidates) && ambiguous.candidates.length === 2);

    // Explicit target reads bounded recent window safely skipping partial trailing line
    const recent = await readRecentVanillaChat({ userDataRoot }, { character: 'Alice', limit: 15, maxChars: 6000 });
    assert.equal(recent.ok, true);
    assert.equal(recent.status, 'ready');
    assert.equal(recent.readOnly, true);
    assert.equal(recent.modelCalled, false);
    assert.equal(recent.dataOnly, true);
    assert.equal(recent.skippedPartialTrailingLine, true);
    assert.equal(recent.totalMessages, 500);
    assert.ok(recent.messages.length <= 15 && recent.messages.length > 0);
    assert.ok(recent.returnedRange && recent.returnedRange.endIndex === 499);
    assert.ok(recent.omitted && recent.omitted.earlierCount > 0);
    const serializedRecent = JSON.stringify(recent);
    assert.ok(serializedRecent.length <= 6000, `Expected <=6000 chars, got ${serializedRecent.length}`);
    assert.equal(serializedRecent.includes('sk-leaktest999'), false, 'Secrets in chat text should be redacted');

    // Keyword search finds turn 42 cleanly, <=5 hits, <=6000 chars, skips partial trailing line
    const search = await searchVanillaChat({ userDataRoot }, { character: 'Alice', query: '青铜钥匙', maxHits: 5, maxChars: 6000 });
    assert.equal(search.ok, true);
    assert.equal(search.status, 'ready');
    assert.equal(search.readOnly, true);
    assert.equal(search.modelCalled, false);
    assert.equal(search.skippedPartialTrailingLine, true);
    assert.equal(search.hits.length, 1);
    assert.equal(search.hits[0].matchIndex, 42);
    assert.ok(search.returnedRange);
    assert.ok(search.omitted);
    assert.ok(JSON.stringify(search).length <= 6000);

    // Path traversal in chatFile rejected
    await assert.rejects(
        readRecentVanillaChat({ userDataRoot }, { character: 'Alice', chatFile: '../../secrets.json' }),
        { code: 'NORA_CREDENTIAL_ACCESS_DENIED' },
    );
    await assert.rejects(
        readRecentVanillaChat({ userDataRoot }, { character: 'Alice', chatFile: '../Bob/2026-01-02 @10h 00m.jsonl' }),
        { code: 'NORA_PATH_TRAVERSAL_DENIED' },
    );

    // USER.md and MEMORY.md are byte-for-byte untouched
    assert.equal(await fs.readFile(userMd, 'utf8'), 'Original user preferences\n');
    assert.equal(await fs.readFile(memoryMd, 'utf8'), 'Original memory\n');
});

test('US-002: NORA_IMPORT_PATH_DENIED includes allowedRoots hint, and st.preset.apply(importFilePath) strips empty sensitive placeholders while hard-blocking non-empty secrets', async t => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'nora-us002-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));

    const userDataRoot = path.join(root, 'vanilla-st', 'default-user');
    const uploadRoot = path.join(root, 'imports');
    const outsideDir = path.join(root, 'vanilla-st', '_uploads');
    await fs.mkdir(path.join(userDataRoot, 'OpenAI Settings'), { recursive: true });
    await fs.mkdir(uploadRoot, { recursive: true });
    await fs.mkdir(outsideDir, { recursive: true });

    const outsidePreset = path.join(outsideDir, 'outside-preset.json');
    await fs.writeFile(outsidePreset, JSON.stringify({ temperature: 0.8 }));

    // Official ST Default.json derivative with empty sensitive placeholders
    await fs.writeFile(path.join(uploadRoot, 'official-default-derived.json'), JSON.stringify({
        temperature: 0.9,
        top_p: 0.95,
        proxy_password: '',
        nested: { api_key: null },
        prompts: [{ identifier: 'main', name: 'Main', role: 'system', content: 'Keep grounded prose.' }],
    }));

    // Non-empty sensitive values MUST still be hard-rejected
    await fs.writeFile(path.join(uploadRoot, 'non-empty-proxy-pass.json'), JSON.stringify({
        temperature: 0.9,
        proxy_password: 'real-secret-password',
    }));
    await fs.writeFile(path.join(uploadRoot, 'non-empty-api-key.json'), JSON.stringify({
        temperature: 0.9,
        api_key: 'sk-12345678',
    }));

    let settings = {
        main_api: 'openai',
        oai_settings: {
            preset_settings_openai: 'Default',
            temp_openai: 1.0,
        },
    };
    const savedPresets = [];
    const http = {
        get: async () => [],
        post: async (route, body) => {
            if (route === '/api/settings/get') return { settings: JSON.stringify(settings), openai_setting_names: ['Default'] };
            if (route === '/api/settings/save') {
                settings = structuredClone(body);
                return { result: 'ok' };
            }
            if (route === '/api/presets/save') {
                savedPresets.push(structuredClone(body));
                return { name: body.name };
            }
            throw new Error(`unexpected POST ${route}`);
        },
    };
    const plane = new VanillaStControlPlane({ stateRoot: root, stRoot: root, userDataRoot, uploadRoot, gitTimeoutMs: 60000 }, http);

    // 1. Outside import path throws NORA_IMPORT_PATH_DENIED with allowedRoots in message & details
    await assert.rejects(
        plane.applyPreset({ presetName: 'BadPath', importFilePath: outsidePreset, confirm: true }),
        (err) => {
            assert.equal(err?.code, 'NORA_IMPORT_PATH_DENIED');
            assert.ok(String(err.message).includes(uploadRoot), `Expected message to mention uploadRoot (${uploadRoot}), got: ${err.message}`);
            assert.ok(Array.isArray(err.details?.allowedRoots), 'Expected details.allowedRoots array');
            assert.ok(err.details.allowedRoots.includes(uploadRoot), 'Expected details.allowedRoots to contain uploadRoot');
            return true;
        },
    );

    // 2. Credential path still throws NORA_CREDENTIAL_ACCESS_DENIED (unchanged)
    await assert.rejects(
        plane.applyPreset({ presetName: 'SecretFile', importFilePath: path.join(userDataRoot, 'secrets.json'), confirm: true }),
        { code: 'NORA_CREDENTIAL_ACCESS_DENIED' },
    );

    // 3. Preset JSON with empty sensitive placeholders succeeds & reports strippedEmptySensitiveKeys
    const applied = await plane.applyPreset({
        presetName: 'AntiGrease',
        importFilePath: path.join(uploadRoot, 'official-default-derived.json'),
        confirm: true,
    });
    assert.equal(applied.ok, true);
    assert.equal(applied.saved, true);
    assert.deepEqual(applied.strippedEmptySensitiveKeys, ['preset.proxy_password', 'preset.nested.api_key']);
    assert.equal(savedPresets.length, 1);
    assert.equal('proxy_password' in savedPresets[0].preset, false);
    assert.equal('api_key' in savedPresets[0].preset.nested, false);
    assert.equal(settings.oai_settings.preset_settings_openai, 'AntiGrease');
    assert.equal(settings.oai_settings.temp_openai, 0.9);

    // 4. Non-empty sensitive values still 100% hard-rejected with zero writes
    for (const file of ['non-empty-proxy-pass.json', 'non-empty-api-key.json']) {
        await assert.rejects(
            plane.applyPreset({ presetName: 'ShouldFail', importFilePath: path.join(uploadRoot, file), confirm: true }),
            { code: 'NORA_SENSITIVE_FIELD_DENIED' },
        );
    }
    assert.equal(savedPresets.length, 1, 'Non-empty sensitive preset imports must perform zero writes');
});
