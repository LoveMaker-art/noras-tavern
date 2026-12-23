import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { StInspectionPlane } from '../dist/st/inspection-plane.js';
import { StCharacterWorldbookPlane } from '../dist/st/character-worldbook-plane.js';
import { StPresetsRegexQrPlane } from '../dist/st/presets-regex-qr-plane.js';
import { StExtensionPersonaPlane } from '../dist/st/extension-persona-plane.js';
import { VanillaStControlPlane } from '../dist/st/vanilla-control-plane.js';
import { readVanillaStLogs } from '../dist/st/logs-reader.js';

test('Wave 2A-2 (1): bounded read outputs prevent context explosion and support targeted/full expansion', async t => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-wave2a-reads-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const userDataRoot = path.join(root, 'default-user');
    const logsDir = path.join(root, 'logs');
    await fs.mkdir(path.join(userDataRoot, 'OpenAI Settings'), { recursive: true });
    await fs.mkdir(path.join(userDataRoot, 'User Avatars'), { recursive: true });
    await fs.mkdir(path.join(userDataRoot, 'themes'), { recursive: true });
    await fs.mkdir(logsDir, { recursive: true });

    const longDesc = 'DESC_'.repeat(3000); // 15,000 chars
    const longFirstMes = 'INTRO_'.repeat(3000); // 18,000 chars
    const longMesExample = 'EX_'.repeat(4000); // 12,000 chars
    const longCreatorNotes = 'NOTE_'.repeat(3000); // 15,000 chars
    const altGreetings = Array.from({ length: 12 }, (_, i) => `ALT_${i}_` + 'G'.repeat(1500));

    const hugeCard = {
        avatar: 'Epic.png',
        name: 'Epic Hero',
        description: longDesc,
        first_mes: longFirstMes,
        mes_example: longMesExample,
        creatorcomment: longCreatorNotes,
        creator_notes: longCreatorNotes,
        json_data: 'RAW_DUMP_'.repeat(10000),
        data: {
            name: 'Epic Hero',
            description: longDesc,
            first_mes: longFirstMes,
            mes_example: longMesExample,
            creator_notes: longCreatorNotes,
            alternate_greetings: altGreetings,
            extensions: { world: 'BigLore' },
        },
    };

    const manyChats = Array.from({ length: 80 }, (_, i) => ({
        file_name: `chat-${String(i).padStart(3, '0')}.jsonl`,
        mes: `Message ${i}: ` + 'M'.repeat(2000),
        chat_items: 100 + i,
        file_size: '512 KB',
    }));

    const bigWorldbookEntries = {};
    for (let i = 0; i < 80; i += 1) {
        bigWorldbookEntries[String(i)] = {
            uid: i,
            comment: i === 7 ? 'Secret Tower [InitVar]' : `Lore Entry ${i}`,
            key: i === 7 ? ['tower', 'arcane'] : [`key_${i}`],
            keysecondary: [],
            order: 100,
            position: 0,
            depth: 4,
            role: 0,
            disable: false,
            content: (i === 7 ? 'EXACT_TOWER_LORE_' : `ENTRY_${i}_`) + 'W'.repeat(2500),
        };
    }

    const hugePrompts = Array.from({ length: 50 }, (_, i) => ({
        identifier: i === 3 ? 'target_block' : `prompt_${i}`,
        name: `Prompt ${i}`,
        role: 'system',
        content: (i === 3 ? 'TARGET_FULL_PROMPT_' : `PROMPT_BODY_${i}_`) + 'P'.repeat(2000),
    }));
    await fs.writeFile(
        path.join(userDataRoot, 'OpenAI Settings', 'HugePreset.json'),
        JSON.stringify({
            temperature: 0.9,
            openai_max_tokens: 4096,
            prompts: hugePrompts,
            prompt_order: [{ character_id: 100001, order: hugePrompts.map(p => ({ identifier: p.identifier, enabled: true })) }],
            extensions: {
                SPreset: { blob: 'E'.repeat(150000) },
                regex_scripts: Array.from({ length: 40 }, (_, i) => ({ id: `rx_${i}`, replaceString: 'R'.repeat(4000) })),
            },
        }),
    );

    const longCss = '.chat { color: red; }\n'.repeat(1500); // ~33,000 chars
    const longPersonaDesc = 'PERSONA_'.repeat(1000); // 8,000 chars
    const hugeExtSettings = {
        theme: 'dark',
        hugeBlob: 'B'.repeat(20000),
        manyItems: Array.from({ length: 120 }, (_, i) => ({ id: i, payload: 'X'.repeat(300) })),
        apiKey: 'sk-must-be-stripped',
    };

    const settingsObj = {
        power_user: {
            theme: 'Custom',
            custom_css: longCss,
            personas: { 'hero.png': 'Hero Player' },
            persona_descriptions: { 'hero.png': { description: longPersonaDesc, title: 'Knight' } },
            default_persona: 'hero.png',
        },
        oai_settings: { preset_settings_openai: 'HugePreset' },
        extension_settings: {
            disabledExtensions: [],
            huge_ext: hugeExtSettings,
            regex: Array.from({ length: 60 }, (_, i) => ({
                id: `rx-${i}`,
                scriptName: `Regex ${i}`,
                disabled: false,
                findRegex: '/' + 'a'.repeat(1200) + '/g',
                replaceString: 'R'.repeat(1200),
                placement: [2],
            })),
            quickReplyV2: { isEnabled: true, config: { setList: [] } },
        },
    };
    const qrPresets = [
        {
            name: 'BigQR',
            version: 2,
            qrList: Array.from({ length: 50 }, (_, i) => ({
                id: i,
                label: `Btn ${i}`,
                title: `Title ${i}`,
                message: `/echo ${i} ` + 'Q'.repeat(1500),
            })),
        },
    ];

    const mockHttp = {
        async get(route) {
            if (route === '/api/extensions/discover') return [];
            throw new Error(`Unexpected GET ${route}`);
        },
        async download() { return Buffer.alloc(0); },
        async post(route, body) {
            if (route === '/api/characters/get') return structuredClone(hugeCard);
            if (route === '/api/characters/chats') return structuredClone(manyChats);
            if (route === '/api/worldinfo/list') return [{ file_id: 'BigLore', name: 'BigLore' }];
            if (route === '/api/worldinfo/get') return { entries: structuredClone(bigWorldbookEntries) };
            if (route === '/api/settings/get') return { settings: JSON.stringify(settingsObj), openai_setting_names: ['HugePreset'], quickReplyPresets: structuredClone(qrPresets) };
            throw new Error(`Unexpected POST ${route}`);
        },
    };

    const insp = new StInspectionPlane(
        { baseUrl: 'http://127.0.0.1:8000', configPath: path.join(root, 'config.yaml'), mcpRoot: root, projectRoot: root, stRoot: root, runtimeMode: 'vanilla-st' },
        mockHttp,
    );

    // 1) character.inspect bounded by default, supports fields/full expansion
    const charCompact = await insp.inspectCharacter('Epic.png');
    assert.equal(charCompact.truncated, true);
    assert.ok(charCompact.totalChars > 100000);
    assert.ok(JSON.stringify(charCompact).length < 16000, `character.inspect too large: ${JSON.stringify(charCompact).length}`);
    assert.ok(charCompact.card.description.length < longDesc.length);
    assert.ok(charCompact.card.first_mes.length < longFirstMes.length);
    assert.ok(charCompact.card.data.alternate_greetings.length < altGreetings.length);

    const charExpandedField = await insp.inspectCharacter('Epic.png', { fields: ['first_mes'] });
    assert.equal(charExpandedField.card.first_mes, longFirstMes);

    const charFull = await insp.inspectCharacter('Epic.png', { full: true });
    assert.equal(charFull.truncated, false);
    assert.equal(charFull.card.description, longDesc);

    // 2) character.chats(simple: false) bounded in count & chars
    const chatsRes = await insp.listCharacterChats({ avatar: 'Epic.png', simple: false });
    assert.equal(chatsRes.count, 80);
    assert.equal(chatsRes.truncated, true);
    assert.ok(chatsRes.totalChars > 100000);
    assert.ok(chatsRes.chats.length < 80);
    assert.ok(JSON.stringify(chatsRes).length <= 12000, `character.chats too large: ${JSON.stringify(chatsRes).length}`);

    // 3) worldbook.inspect & worldbook.entries bounded by default, full content on uid/query single match
    const wbInspect = await insp.inspectWorldbook('BigLore');
    assert.equal(wbInspect.entryCount, 80);
    assert.equal(wbInspect.truncated, true);
    assert.ok(wbInspect.totalChars > 150000);
    assert.ok(JSON.stringify(wbInspect).length < 22000, `worldbook.inspect too large: ${JSON.stringify(wbInspect).length}`);

    const wbEntries = await insp.listWorldbookEntries('BigLore');
    assert.equal(wbEntries.count, 80);
    assert.equal(wbEntries.truncated, true);
    assert.ok(wbEntries.totalChars > 150000);
    assert.ok(wbEntries.entries[0].content.length < 400);

    const wbSingleUid = await insp.listWorldbookEntries('BigLore', { uid: 7 });
    assert.equal(wbSingleUid.entries.length, 1);
    assert.equal(wbSingleUid.entries[0].uid, 7);
    assert.equal(wbSingleUid.entries[0].content, bigWorldbookEntries['7'].content);

    const wbSingleQuery = await insp.listWorldbookEntries('BigLore', { query: 'EXACT_TOWER_LORE_' });
    assert.equal(wbSingleQuery.entries.length, 1);
    assert.equal(wbSingleQuery.entries[0].content, bigWorldbookEntries['7'].content);

    // 4) mvu.entries bounded even when includeContent: true
    const mvuDefault = await insp.listMvuEntries({ book: 'BigLore', includeContent: true });
    assert.equal(mvuDefault.truncated, true);
    assert.ok(mvuDefault.totalChars > 2000);
    assert.ok(mvuDefault.entries[0].content.length < bigWorldbookEntries['7'].content.length);

    // 5) preset.inspect summarizes long prompts by default and expands by identifier or full
    const prqPlane = new StPresetsRegexQrPlane({ stateRoot: root, userDataRoot }, mockHttp);
    const presetCompact = await prqPlane.inspectPreset({ name: 'HugePreset', apiId: 'openai' });
    assert.equal(presetCompact.truncated, true);
    assert.ok(presetCompact.totalChars > 80000);
    assert.ok(presetCompact.preset.prompts.length < 50);
    assert.ok(presetCompact.preset.prompts[0].content.length < 400);
    assert.ok(JSON.stringify(presetCompact).length < 40000, `preset.inspect compact too large: ${JSON.stringify(presetCompact).length}`);

    const presetById = await prqPlane.inspectPreset({ name: 'HugePreset', apiId: 'openai', identifier: 'target_block' });
    assert.equal(presetById.preset.prompts.length, 1);
    assert.equal(presetById.preset.prompts[0].identifier, 'target_block');
    assert.equal(presetById.preset.prompts[0].content, hugePrompts[3].content);
    assert.ok(JSON.stringify(presetById).length < 40000, `preset.inspect identifier mode too large: ${JSON.stringify(presetById).length}`);

    // full: true enforces <= 36,000 char safe ceiling (zero >50KB spillover) while folding oversized blobs
    const presetFull = await prqPlane.inspectPreset({ name: 'HugePreset', apiId: 'openai', full: true });
    assert.equal(presetFull.truncated, true);
    assert.ok(JSON.stringify(presetFull).length <= 36000, `preset.inspect full:true must stay <=36000 chars, got ${JSON.stringify(presetFull).length}`);
    assert.ok(typeof presetFull.paginationHint === 'string' && presetFull.paginationHint.length > 0);
    assert.equal(presetFull.promptCount, 50);

    // 6) regex.registry bounded previews + targeted expansion
    const rxRes = await insp.regexRegistry();
    assert.equal(rxRes.count, 60);
    assert.equal(rxRes.truncated, true);
    assert.ok(rxRes.totalChars > 100000);
    assert.ok(rxRes.scripts[0].findRegex.length < 500);
    assert.ok(rxRes.scripts[0].replaceString.length < 500);

    const rxTargeted = await insp.regexRegistry({ id: 'rx-0' });
    assert.equal(rxTargeted.scripts.length, 1);
    assert.equal(rxTargeted.scripts[0].findRegex.length, 1203);

    // 7) quick_reply.registry bounded previews + full expansion
    const qrRes = await insp.quickReplyRegistry();
    assert.equal(qrRes.truncated, true);
    assert.ok(qrRes.totalChars > 50000);
    assert.ok(qrRes.sets[0].quickReplies[0].message.length < 400);

    const qrFull = await insp.quickReplyRegistry({ setName: 'BigQR', full: true });
    assert.equal(qrFull.truncated, false);
    assert.ok(qrFull.sets[0].quickReplies[0].message.length > 1500);

    // 8) extension.settings_get bounded total response with truncated marker
    const extPlane = new StExtensionPersonaPlane({ userDataRoot, stRoot: root, gitTimeoutMs: 60000 }, mockHttp);
    const extSettingsRes = await extPlane.getExtensionSettings({ extensionKey: 'huge_ext' });
    assert.equal(extSettingsRes.ok, true);
    assert.equal(extSettingsRes.truncated, true);
    assert.ok(extSettingsRes.totalChars > 50000);
    assert.ok(JSON.stringify(extSettingsRes).length <= 12000, `extension.settings_get too large: ${JSON.stringify(extSettingsRes).length}`);
    assert.equal(JSON.stringify(extSettingsRes).includes('sk-must-be-stripped'), false);

    // 9) user_persona.list bounded description preview + targeted expansion
    const personasRes = await extPlane.listUserPersonas();
    assert.equal(personasRes.truncated, true);
    assert.ok(personasRes.totalChars > 7000);
    assert.ok(personasRes.personas[0].description.length < 500);

    const personaTargeted = await extPlane.listUserPersonas({ avatarId: 'hero.png' });
    assert.equal(personaTargeted.personas[0].description, longPersonaDesc);

    // 10) appearance.get bounded custom_css preview with totalLength + full expansion
    const vanillaPlane = new VanillaStControlPlane({ stateRoot: root, stRoot: root, userDataRoot, uploadRoot: root, gitTimeoutMs: 60000 }, mockHttp);
    const appRes = await vanillaPlane.getAppearance();
    assert.equal(appRes.truncated, true);
    assert.equal(appRes.totalLength, longCss.length);
    assert.ok(appRes.appearance.custom_css.length < 1200);

    const appFull = await vanillaPlane.getAppearance({ full: true });
    assert.equal(appFull.truncated, false);
    assert.equal(appFull.appearance.custom_css, longCss);

    // 11) logs.read eliminates 2x lines+content duplicate dump while preserving content & handling oversized single line
    const logLines = Array.from({ length: 120 }, (_, i) => `2026-12-12 [INFO] line ${i} ${'L'.repeat(80)}`);
    await fs.writeFile(path.join(logsDir, 'st.log'), logLines.join('\n'));
    const logsRes = await readVanillaStLogs({ stateRoot: root, userDataRoot, logDirs: [logsDir] }, { file: 'st.log', maxChars: 4000 });
    assert.equal(logsRes.ok, true);
    assert.equal(typeof logsRes.content, 'string');
    assert.ok(logsRes.content.length > 0 && logsRes.content.length <= 4000);
    assert.equal(logsRes.lines, undefined, 'logs.read must not duplicate content into lines by default');
    assert.ok(typeof logsRes.totalChars === 'number' && logsRes.totalChars > 4000);
    assert.ok(JSON.stringify(logsRes).length < 5500, 'logs.read payload must not suffer 2x duplication');

    const logsWithLines = await readVanillaStLogs({ stateRoot: root, userDataRoot, logDirs: [logsDir] }, { file: 'st.log', maxChars: 1000, includeLines: true });
    assert.ok(Array.isArray(logsWithLines.lines) && logsWithLines.lines.length > 0);

    await fs.writeFile(path.join(logsDir, 'single-huge.log'), 'X'.repeat(5000));
    const singleHugeRes = await readVanillaStLogs({ stateRoot: root, userDataRoot, logDirs: [logsDir] }, { file: 'single-huge.log', maxChars: 600 });
    assert.equal(singleHugeRes.truncated, true);
    assert.ok(singleHugeRes.content.length <= 600);
});

test('Wave 2A-2 (2): inspection-plane cleans all 1.x metadata hints in vanilla-st 2.0 mode', async t => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-wave2a-meta-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const configPath = path.join(root, 'config.yaml');
    await fs.writeFile(configPath, 'enableServerPlugins: false\nenableServerPluginsAutoUpdate: false\n');

    const mockHttp = {
        async get(route) {
            if (route === '/api/extensions/discover') return [{ name: 'third-party/demo' }];
            throw new Error(`Unexpected GET ${route}`);
        },
        async post(route) {
            if (route === '/api/characters/get') return { avatar: 'A.png', name: 'A', data: { name: 'A' } };
            if (route === '/api/worldinfo/list') return [{ file_id: 'Book1', name: 'Book1' }];
            if (route === '/api/worldinfo/get') return { entries: { '0': { uid: 0, comment: '[InitVar]', key: ['a'], content: 'x', disable: false } } };
            if (route === '/api/settings/get') {
                return {
                    settings: JSON.stringify({
                        extension_settings: {
                            disabledExtensions: [],
                            mvu_settings: { '更新方式': '额外模型解析', '额外模型解析配置': { '模型名称': 'm1' } },
                            regex: [],
                            quickReplyV2: { isEnabled: true, config: { setList: [] } },
                        },
                    }),
                    quickReplyPresets: [],
                };
            }
            throw new Error(`Unexpected POST ${route}`);
        },
    };

    const insp = new StInspectionPlane(
        { baseUrl: 'http://127.0.0.1:8000', configPath, mcpRoot: root, projectRoot: root, stRoot: root, runtimeMode: 'vanilla-st' },
        mockHttp,
    );

    const results = {
        character: await insp.inspectCharacter('A.png'),
        wbEntries: await insp.listWorldbookEntries('Book1'),
        wbList: await insp.listWorldbooks(),
        wbInspect: await insp.inspectWorldbook('Book1'),
        mvuSettings: await insp.getMvuSettings(),
        mvuEntries: await insp.listMvuEntries({ book: 'Book1' }),
        extRegistry: await insp.extensionRegistry(),
        pluginRegistry: await insp.pluginRegistry(),
        regexRegistry: await insp.regexRegistry(),
        qrRegistry: await insp.quickReplyRegistry(),
    };

    const serialized = JSON.stringify(results);
    assert.equal(serialized.includes('nora.control.execute'), false, 'vanilla-st 2.0 metadata must never reference retired nora.control.execute');
    assert.equal(serialized.includes('nora.mvu_model.configure'), false, 'vanilla-st 2.0 metadata must never reference retired nora.mvu_model.configure');
    assert.equal(serialized.includes('"requiresLiveClient":true'), false, 'vanilla-st 2.0 metadata must never report requiresLiveClient: true');
    assert.equal(serialized.includes('"configurationAvailable":false'), false, 'vanilla-st 2.0 metadata must not report stale configurationAvailable: false');

    assert.equal(results.character.configurationAvailable, true);
    assert.equal(results.character.mutationTool, 'st.character.update');
    assert.equal(results.wbEntries.mutationTool, 'st.worldbook.upsert_entry');
    assert.equal(results.wbList.mutationTool, 'st.worldbook.create');
    assert.equal(results.wbInspect.mutationTool, 'st.worldbook.upsert_entry');
    assert.equal(results.mvuSettings.runtimeControlTool, 'st.extension.settings_update');
    assert.equal(results.mvuEntries.mutationTool, 'st.worldbook.upsert_entry');
    assert.equal(results.extRegistry.controlTool, 'st.extension.manage');
    assert.equal(results.extRegistry.requiresLiveClient, false);
    assert.equal(results.regexRegistry.controlTool, 'st.regex.upsert');
    assert.equal(results.regexRegistry.requiresLiveClient, false);
    assert.equal(results.qrRegistry.configurationAvailable, true);
    assert.equal(results.qrRegistry.mutationTool, 'st.quick_reply.upsert_set');
});

test('Wave 2A-2 (3): pre-edit rolling 5 snapshots protect all write domains, prune oldest on 6th write, and never persist secrets', async t => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-wave2a-snap-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const userDataRoot = path.join(root, 'default-user');
    const uploadRoot = path.join(root, 'imports');
    await fs.mkdir(path.join(userDataRoot, 'OpenAI Settings'), { recursive: true });
    await fs.mkdir(path.join(userDataRoot, 'QuickReplies'), { recursive: true });
    await fs.mkdir(path.join(userDataRoot, 'themes'), { recursive: true });
    await fs.mkdir(uploadRoot, { recursive: true });

    // Plant secrets.json that must NEVER be read or copied into snapshots
    await fs.writeFile(path.join(userDataRoot, 'secrets.json'), JSON.stringify({ api_key_openai: 'sk-top-secret-file-9999' }));
    await fs.writeFile(path.join(userDataRoot, 'OpenAI Settings', 'MyPreset.json'), JSON.stringify({ temperature: 0.7, prompts: [] }));

    let settings = {
        main_api: 'openai',
        power_user: { theme: 'Default', font_scale: 1.0, custom_css: 'body { color: white; }' },
        oai_settings: {
            preset_settings_openai: 'MyPreset',
            temp_openai: 0.7,
            api_key_custom: 'sk-inline-oai-secret-1234',
            reverse_proxy: 'https://user:pass999@proxy.example/v1',
        },
        extension_settings: {
            regex: [{ id: 'r1', scriptName: 'Rule 1', findRegex: '/old/g', replaceString: 'new', disabled: false }],
            quickReplyV2: { isEnabled: true, config: { setList: [{ set: 'OpsQR', isVisible: true }] } },
        },
    };
    const characters = new Map([
        ['Luna.png', {
            avatar: 'Luna.png',
            name: 'Luna',
            description: 'v0',
            data: { name: 'Luna', description: 'v0', extensions: { authToken: 'eyJhbGciOiJIUzI1NiJ9.payload.sig', safe: 'ok' } },
        }],
    ]);
    const worldbooks = new Map([
        ['Chronicle', { entries: { '0': { uid: 0, key: ['moon'], content: 'Initial lore', disable: false } } }],
    ]);
    const qrSets = new Map([
        ['OpsQR', { name: 'OpsQR', version: 2, qrList: [{ id: 1, label: 'Go', message: '/echo go' }] }],
    ]);
    await fs.writeFile(path.join(userDataRoot, 'QuickReplies', 'OpsQR.json'), JSON.stringify(qrSets.get('OpsQR')));

    const mockHttp = {
        async get() { return []; },
        async download() { return Buffer.alloc(0); },
        async post(route, body) {
            if (route === '/api/settings/get') {
                return { settings: JSON.stringify(settings), openai_setting_names: ['MyPreset'], quickReplyPresets: [...qrSets.values()] };
            }
            if (route === '/api/settings/save') {
                settings = structuredClone(body);
                return { result: 'ok' };
            }
            if (route === '/api/presets/save') {
                await fs.writeFile(path.join(userDataRoot, 'OpenAI Settings', `${body.name}.json`), JSON.stringify(body.preset));
                return { name: body.name };
            }
            if (route === '/api/presets/delete') {
                await fs.unlink(path.join(userDataRoot, 'OpenAI Settings', `${body.name}.json`));
                return { ok: true };
            }
            if (route === '/api/characters/get') return characters.get(body.avatar_url) || null;
            if (route === '/api/characters/all') return [...characters.values()];
            if (route === '/api/characters/merge-attributes') {
                const cur = characters.get(body.avatar);
                characters.set(body.avatar, {
                    ...cur,
                    ...body,
                    data: { ...cur.data, ...(body.data || {}), extensions: { ...cur.data.extensions, ...(body.data?.extensions || {}) } },
                });
                return { ok: true };
            }
            if (route === '/api/characters/delete') {
                characters.delete(body.avatar_url);
                return { ok: true };
            }
            if (route === '/api/worldinfo/list') return [...worldbooks.keys()].map(name => ({ file_id: name, name }));
            if (route === '/api/worldinfo/get') return worldbooks.get(body.name) || { entries: {} };
            if (route === '/api/worldinfo/edit') {
                worldbooks.set(body.name, structuredClone(body.data));
                return { ok: true };
            }
            if (route === '/api/worldinfo/delete') {
                worldbooks.delete(body.name);
                return { ok: true };
            }
            if (route === '/api/quick-replies/save') {
                qrSets.set(body.name, structuredClone(body));
                await fs.writeFile(path.join(userDataRoot, 'QuickReplies', `${body.name}.json`), JSON.stringify(body));
                return { ok: true };
            }
            if (route === '/api/quick-replies/delete') {
                qrSets.delete(body.name);
                await fs.unlink(path.join(userDataRoot, 'QuickReplies', `${body.name}.json`)).catch(() => {});
                return { ok: true };
            }
            throw new Error(`Unexpected POST ${route}`);
        },
    };

    const cwPlane = new StCharacterWorldbookPlane({ stateRoot: root, userDataRoot, uploadRoot }, mockHttp);
    const prqPlane = new StPresetsRegexQrPlane({ stateRoot: root, userDataRoot }, mockHttp);
    const vanillaPlane = new VanillaStControlPlane({ stateRoot: root, stRoot: root, userDataRoot, uploadRoot, gitTimeoutMs: 60000 }, mockHttp);

    // Rejected (invalid traversal) write must NOT create any snapshot directory or file
    await assert.rejects(
        () => cwPlane.updateCharacter({ avatar: '../escape.png', description: 'blocked' }),
        { code: 'NORA_PATH_TRAVERSAL_DENIED' },
    );
    const snapRootExistsBefore = await fs.access(path.join(root, 'st-pre-edit-snapshots')).then(() => true, () => false);
    assert.equal(snapRootExistsBefore, false, 'Rejected writes must not create pre-edit snapshots');

    // Perform 6 updates to Luna.png -> must roll & retain ONLY latest 5 snapshots (oldest 1 pruned)
    const snapPaths = [];
    for (let i = 1; i <= 6; i += 1) {
        const res = await cwPlane.updateCharacter({ avatar: 'Luna.png', description: `v${i}`, confirm: true });
        assert.ok(res.preEditSnapshot, `character.update #${i} must return preEditSnapshot`);
        assert.equal(res.preEditSnapshot.domain, 'character');
        assert.ok(res.preEditSnapshot.path.startsWith(path.join(root, 'st-pre-edit-snapshots', 'character')));
        snapPaths.push(res.preEditSnapshot.path);
    }
    const charSnapDir = path.join(root, 'st-pre-edit-snapshots', 'character');
    const charSnaps = (await fs.readdir(charSnapDir)).sort();
    assert.equal(charSnaps.length, 5, `Expected exactly 5 rolling snapshots, got ${charSnaps.length}`);
    assert.equal(await fs.access(snapPaths[0]).then(() => true, () => false), false, 'Oldest snapshot #1 must be pruned on 6th write');
    assert.equal(await fs.access(snapPaths[5]).then(() => true, () => false), true, 'Newest snapshot #6 must exist');
    if (process.platform !== 'win32') {
        const snapStat = await fs.stat(snapPaths[5]);
        assert.equal(snapStat.mode & 0o777, 0o600, 'Snapshot files must be owner-only (0600)');
    }

    // Verify all other write operations emit preEditSnapshot in <stateRoot>/st-pre-edit-snapshots/<domain>/
    const wbUpsert = await cwPlane.upsertWorldbookEntry({ book: 'Chronicle', uid: 0, content: 'Updated lore', confirm: true });
    assert.equal(wbUpsert.preEditSnapshot.domain, 'worldbook');

    const wbDelEntry = await cwPlane.deleteWorldbookEntry({ book: 'Chronicle', uid: 0, confirm: true });
    assert.equal(wbDelEntry.preEditSnapshot.domain, 'worldbook');

    const wbDel = await cwPlane.deleteWorldbook({ book: 'Chronicle', confirm: true });
    assert.equal(wbDel.preEditSnapshot.domain, 'worldbook');

    const presetApply = await vanillaPlane.applyPreset({ presetName: 'MyPreset', temperature: 0.9, confirm: true });
    assert.equal(presetApply.preEditSnapshot.domain, 'preset');

    const presetSave = await prqPlane.savePreset({ name: 'MyPreset', apiId: 'openai', sampling: { temperature: 1.0 }, confirm: true });
    assert.equal(presetSave.preEditSnapshot.domain, 'preset');

    const presetDel = await prqPlane.deletePreset({ name: 'MyPreset', apiId: 'openai', confirm: true });
    assert.equal(presetDel.preEditSnapshot.domain, 'preset');

    const rxUpsert = await prqPlane.upsertRegex({ scope: 'global', scriptName: 'Rule 2', findRegex: '/x/g', replaceString: 'y', confirm: true });
    assert.equal(rxUpsert.preEditSnapshot.domain, 'regex');

    const rxDel = await prqPlane.deleteRegex({ scope: 'global', id: 'r1', confirm: true });
    assert.equal(rxDel.preEditSnapshot.domain, 'regex');

    const qrUpsert = await prqPlane.upsertQuickReplySet({ name: 'OpsQR', qrList: [{ id: 1, label: 'Go', message: '/echo v2' }], confirm: true });
    assert.equal(qrUpsert.preEditSnapshot.domain, 'quick-reply');

    const qrDel = await prqPlane.deleteQuickReplySet({ name: 'OpsQR', confirm: true });
    assert.equal(qrDel.preEditSnapshot.domain, 'quick-reply');

    const appUpd = await vanillaPlane.updateAppearance({ fontScale: 1.15, confirm: true });
    assert.equal(appUpd.preEditSnapshot.domain, 'appearance');

    const charDel = await cwPlane.deleteCharacter({ avatar: 'Luna.png', confirm: true });
    assert.equal(charDel.preEditSnapshot.domain, 'character');

    // Scan EVERY snapshot file on disk: ZERO secrets allowed!
    const snapRoot = path.join(root, 'st-pre-edit-snapshots');
    const domains = await fs.readdir(snapRoot);
    let totalFiles = 0;
    for (const d of domains) {
        const files = await fs.readdir(path.join(snapRoot, d));
        for (const f of files) {
            totalFiles += 1;
            const raw = await fs.readFile(path.join(snapRoot, d, f), 'utf8');
            assert.equal(raw.includes('sk-top-secret-file-9999'), false, `secrets.json leaked into ${d}/${f}`);
            assert.equal(raw.includes('sk-inline-oai-secret-1234'), false, `inline api key leaked into ${d}/${f}`);
            assert.equal(raw.includes('pass999'), false, `URL password leaked into ${d}/${f}`);
            assert.equal(raw.includes('eyJhbGciOiJIUzI1NiJ9'), false, `JWT leaked into ${d}/${f}`);
        }
    }
    assert.ok(totalFiles >= 10, `Expected snapshots written across domains, got ${totalFiles}`);
});
