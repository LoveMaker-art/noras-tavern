import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

import { StPresetsRegexQrPlane } from '../dist/st/presets-regex-qr-plane.js';
import { StExtensionPersonaPlane } from '../dist/st/extension-persona-plane.js';
import { StChatGroupBgConnPlane } from '../dist/st/chat-group-bg-conn-plane.js';
import { manageSnapshots } from '../dist/st/snapshots.js';

const mcpRoot = fileURLToPath(new URL('..', import.meta.url));

function createMinimalPngBuffer() {
    return Buffer.from([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
        0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
        0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
        0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89,
        0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
    ]);
}

test('Domain 1: st.regex.manage (reorder, preset_upsert, preset_delete, read-only dry_run & ReDoS/size guard)', async t => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-w2b2-regex-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const userDataRoot = path.join(root, 'vanilla-st', 'default-user');
    const openaiDir = path.join(userDataRoot, 'OpenAI Settings');
    await fs.mkdir(openaiDir, { recursive: true });

    const presetPath = path.join(openaiDir, 'NoraRP.json');
    await fs.writeFile(presetPath, JSON.stringify({
        temperature: 0.9,
        prompts: [],
        extensions: { regex_scripts: [] },
    }, null, 2), 'utf8');

    let settings = {
        extension_settings: {
            regex: [
                { id: 'r1', scriptName: 'First', findRegex: '/foo/g', replaceString: 'bar', placement: [2], disabled: false },
                { id: 'r2', scriptName: 'Second', findRegex: '/<think>([\\s\\S]*?)<\\/think>/g', replaceString: '[thought:$1]', trimStrings: ['  '], placement: [2], disabled: false },
            ],
            preset_allowed_regex: {},
        },
    };

    const httpMock = {
        async get(route) { throw new Error(`Unexpected GET ${route}`); },
        async download(route) { throw new Error(`Unexpected download ${route}`); },
        async post(route, body) {
            if (route === '/api/settings/get') return { settings: JSON.stringify(settings) };
            if (route === '/api/settings/save') { settings = structuredClone(body); return { result: 'ok' }; }
            if (route === '/api/presets/save') {
                await fs.writeFile(path.join(openaiDir, `${body.name}.json`), JSON.stringify(body.preset, null, 2), 'utf8');
                return { ok: true };
            }
            throw new Error(`Unexpected POST ${route}`);
        },
    };

    const plane = new StPresetsRegexQrPlane({ stateRoot: root, userDataRoot }, httpMock);

    // 1. Read-only dry_run works without confirm
    const dryRes = await plane.manageRegex({
        action: 'dry_run',
        scope: 'global',
        sampleText: 'foo says <think>  secret plan  </think>',
    });
    assert.equal(dryRes.ok, true);
    assert.equal(dryRes.readOnly, true);
    assert.equal(dryRes.jsExecuted, false);
    assert.equal(dryRes.outputText, 'bar says [thought:secret plan]');
    assert.equal(dryRes.totalMatches, 2);

    // 2. dry_run enforces <= 8000 char cap and blocks ReDoS nested quantifier patterns
    await assert.rejects(
        plane.manageRegex({ action: 'dry_run', findRegex: '/a/g', sampleText: 'x'.repeat(8001) }),
        { code: 'NORA_REGEX_INPUT_TOO_LARGE' },
    );
    await assert.rejects(
        plane.manageRegex({ action: 'dry_run', findRegex: '/(a+)+$/g', sampleText: 'aaaaaaaaaa' }),
        { code: 'NORA_REGEX_UNSAFE_PATTERN' },
    );

    // 3. reorder requires confirm and persists order with snapshot
    await assert.rejects(
        plane.manageRegex({ action: 'reorder', scope: 'global', orderedIds: ['r2', 'r1'] }),
        { code: 'CONFIRMATION_REQUIRED' },
    );
    const reordered = await plane.manageRegex({
        action: 'reorder',
        scope: 'global',
        orderedIds: ['r2', 'r1'],
        confirm: true,
    });
    assert.equal(reordered.ok, true);
    assert.equal(reordered.verified, true);
    assert.deepEqual(settings.extension_settings.regex.map(s => s.id), ['r2', 'r1']);
    assert.ok(reordered.preEditSnapshot?.path);

    // 4. preset_upsert & preset_delete manage preset.extensions.regex_scripts and allowlist
    const upserted = await plane.manageRegex({
        action: 'preset_upsert',
        presetName: 'NoraRP',
        apiId: 'openai',
        id: 'pr1',
        scriptName: 'CleanTag',
        findRegex: '/\\[OOC\\]/g',
        replaceString: '',
        confirm: true,
    });
    assert.equal(upserted.ok, true);
    assert.equal(upserted.verified, true);
    assert.equal(upserted.presetRegexAllowed, true);
    const savedPreset = JSON.parse(await fs.readFile(presetPath, 'utf8'));
    assert.equal(savedPreset.extensions.regex_scripts.length, 1);
    assert.equal(savedPreset.extensions.regex_scripts[0].scriptName, 'CleanTag');
    assert.deepEqual(settings.extension_settings.preset_allowed_regex.openai, ['NoraRP']);

    const presetDry = await plane.manageRegex({
        action: 'dry_run',
        scope: 'preset',
        presetName: 'NoraRP',
        apiId: 'openai',
        sampleText: 'Hello [OOC] world',
    });
    assert.equal(presetDry.outputText, 'Hello  world');

    const deleted = await plane.manageRegex({
        action: 'preset_delete',
        presetName: 'NoraRP',
        apiId: 'openai',
        id: 'pr1',
        confirm: true,
    });
    assert.equal(deleted.ok, true);
    assert.equal(deleted.deleted, true);
    const afterDeletePreset = JSON.parse(await fs.readFile(presetPath, 'utf8'));
    assert.equal(afterDeletePreset.extensions.regex_scripts.length, 0);
});

test('Domain 2: st.quick_reply.manage (bind_character/unbind_character & incremental add/update/delete_item)', async t => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-w2b2-qr-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const userDataRoot = path.join(root, 'vanilla-st', 'default-user');
    const qrDir = path.join(userDataRoot, 'QuickReplies');
    await fs.mkdir(qrDir, { recursive: true });

    let qrSet = {
        version: 2,
        name: 'CombatBar',
        disableSend: false,
        placeBeforeInput: false,
        injectInput: false,
        color: 'rgba(0, 0, 0, 0)',
        qrList: [
            { id: 1, label: 'Attack', title: 'Strike', message: '/send Attack!', isHidden: false },
            { id: 2, label: 'Defend', title: 'Guard', message: '/send Defend!', isHidden: false },
        ],
    };
    await fs.writeFile(path.join(qrDir, 'CombatBar.json'), JSON.stringify(qrSet, null, 2), 'utf8');

    let settings = {
        extension_settings: {
            quickReplyV2: {
                isEnabled: true,
                config: { setList: [] },
                characterConfigs: {},
                charConfig: {},
            },
        },
    };

    const httpMock = {
        async get(route) { throw new Error(`Unexpected GET ${route}`); },
        async download(route) { throw new Error(`Unexpected download ${route}`); },
        async post(route, body) {
            if (route === '/api/settings/get') return { settings: JSON.stringify(settings), quickReplyPresets: [qrSet] };
            if (route === '/api/settings/save') { settings = structuredClone(body); return { result: 'ok' }; }
            if (route === '/api/quick-replies/save') {
                qrSet = structuredClone(body);
                await fs.writeFile(path.join(qrDir, `${body.name}.json`), JSON.stringify(qrSet, null, 2), 'utf8');
                return { ok: true, text: 'OK' };
            }
            throw new Error(`Unexpected POST ${route}`);
        },
    };

    const plane = new StPresetsRegexQrPlane({ stateRoot: root, userDataRoot }, httpMock);

    // Requires confirm
    await assert.rejects(
        plane.manageQuickReply({ action: 'bind_character', name: 'CombatBar', avatar: 'Alice.png' }),
        { code: 'CONFIRMATION_REQUIRED' },
    );

    // bind_character & unbind_character write quickReplyV2.characterConfigs and remove legacy charConfig
    const bound = await plane.manageQuickReply({
        action: 'bind_character',
        name: 'CombatBar',
        avatar: 'Alice.png',
        confirm: true,
    });
    assert.equal(bound.ok, true);
    assert.equal(bound.verified, true);
    assert.deepEqual(settings.extension_settings.quickReplyV2.characterConfigs['Alice.png'].setList, [
        { set: 'CombatBar', isVisible: true },
    ]);
    assert.equal('charConfig' in settings.extension_settings.quickReplyV2, false);

    const unbound = await plane.manageQuickReply({
        action: 'unbind_character',
        name: 'CombatBar',
        avatar: 'Alice.png',
        confirm: true,
    });
    assert.equal(unbound.ok, true);
    assert.deepEqual(settings.extension_settings.quickReplyV2.characterConfigs['Alice.png'].setList, []);

    // add_item preserves existing items
    const added = await plane.manageQuickReply({
        action: 'add_item',
        name: 'CombatBar',
        item: { label: 'Heal', message: '/send Heal!', title: 'Restore HP' },
        confirm: true,
    });
    assert.equal(added.ok, true);
    assert.equal(added.buttonCount, 3);
    assert.equal(qrSet.qrList[2].id, 3);
    assert.equal(qrSet.qrList[2].label, 'Heal');

    // update_item modifies single button incrementally
    const updated = await plane.manageQuickReply({
        action: 'update_item',
        name: 'CombatBar',
        id: 2,
        item: { message: '/send Iron Guard!' },
        confirm: true,
    });
    assert.equal(updated.ok, true);
    assert.equal(qrSet.qrList.find(q => q.id === 2).label, 'Defend');
    assert.equal(qrSet.qrList.find(q => q.id === 2).message, '/send Iron Guard!');
    assert.equal(qrSet.qrList.length, 3);

    // delete_item removes only targeted button
    const deleted = await plane.manageQuickReply({
        action: 'delete_item',
        name: 'CombatBar',
        label: 'Attack',
        confirm: true,
    });
    assert.equal(deleted.ok, true);
    assert.equal(deleted.buttonCount, 2);
    assert.deepEqual(qrSet.qrList.map(q => q.label), ['Defend', 'Heal']);
});

test('Domain 3: st.user_persona.manage (list_avatars, upload_avatar, switch_active) & st.extension.git (version, branches, switch_branch)', async t => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-w2b2-ext-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const userDataRoot = path.join(root, 'vanilla-st', 'default-user');
    const stRoot = path.join(root, 'st-core');
    const uploadRoot = path.join(root, 'uploads');
    await fs.mkdir(path.join(userDataRoot, 'User Avatars'), { recursive: true });
    await fs.mkdir(uploadRoot, { recursive: true });

    const avatarFile = path.join(uploadRoot, 'hero.png');
    await fs.writeFile(avatarFile, createMinimalPngBuffer());

    const avatars = ['user-default.png'];
    let settings = {
        user_avatar: 'user-default.png',
        username: 'Player',
        power_user: {
            default_persona: 'user-default.png',
            personas: {
                'user-default.png': 'Player',
                'detective.png': 'Sherlock',
            },
            persona_descriptions: {
                'user-default.png': { description: 'Default user', position: 0, depth: 2, role: 0 },
                'detective.png': { description: 'Sharp-eyed detective', position: 1, depth: 3, role: 1, lorebook: 'LondonLore' },
            },
        },
    };

    let currentExtBranch = 'main';
    const httpMock = {
        async get(route) { throw new Error(`Unexpected GET ${route}`); },
        async download(route) { throw new Error(`Unexpected download ${route}`); },
        async post(route, body) {
            if (route === '/api/settings/get') return { settings: JSON.stringify(settings) };
            if (route === '/api/settings/save') { settings = structuredClone(body); return { result: 'ok' }; }
            if (route === '/api/avatars/get') return [...avatars];
            if (route === '/api/avatars/upload') {
                assert.ok(body instanceof FormData);
                const overwrite = body.get('overwrite_name');
                const savedName = typeof overwrite === 'string' && overwrite ? overwrite : 'hero-uploaded.png';
                if (!avatars.includes(savedName)) avatars.push(savedName);
                return { path: savedName };
            }
            if (route === '/api/extensions/version') {
                return {
                    currentBranchName: currentExtBranch,
                    currentCommitHash: 'abc1234567890',
                    isUpToDate: true,
                    remoteUrl: 'https://user:secret_pass@github.com/example/my-ext.git',
                };
            }
            if (route === '/api/extensions/branches') {
                return [
                    { current: currentExtBranch === 'main', commit: 'abc1234', name: 'main', label: 'Main' },
                    { current: currentExtBranch === 'dev', commit: 'def5678', name: 'origin/dev', label: 'Dev' },
                ];
            }
            if (route === '/api/extensions/switch') {
                currentExtBranch = String(body.branch).replace(/^origin\//, '');
                return { ok: true, text: '' };
            }
            throw new Error(`Unexpected POST ${route}`);
        },
    };

    const plane = new StExtensionPersonaPlane({
        stateRoot: root,
        userDataRoot,
        stRoot,
        uploadRoot,
        gitTimeoutMs: 60000,
    }, httpMock);

    // 1. list_avatars is read-only
    const listRes = await plane.manageUserPersona({ action: 'list_avatars' });
    assert.equal(listRes.ok, true);
    assert.equal(listRes.readOnly, true);
    assert.deepEqual(listRes.avatars, ['user-default.png']);

    // 2. upload_avatar requires confirm and enforces uploadRoot containment
    await assert.rejects(
        plane.manageUserPersona({ action: 'upload_avatar', filePath: avatarFile }),
        { code: 'CONFIRMATION_REQUIRED' },
    );
    await assert.rejects(
        plane.manageUserPersona({ action: 'upload_avatar', filePath: '/etc/passwd', confirm: true }),
        { code: 'NORA_IMPORT_PATH_DENIED' },
    );
    const uploaded = await plane.manageUserPersona({
        action: 'upload_avatar',
        filePath: avatarFile,
        overwriteName: 'hero.png',
        confirm: true,
    });
    assert.equal(uploaded.ok, true);
    assert.equal(uploaded.avatarId, 'hero.png');
    assert.equal(uploaded.verified, true);

    // 3. switch_active syncs settings.user_avatar, settings.username, and power_user.persona_description*
    const switched = await plane.manageUserPersona({
        action: 'switch_active',
        avatarId: 'detective.png',
        setDefault: true,
        confirm: true,
    });
    assert.equal(switched.ok, true);
    assert.equal(switched.verified, true);
    assert.equal(settings.user_avatar, 'detective.png');
    assert.equal(settings.username, 'Sherlock');
    assert.equal(settings.power_user.persona_description, 'Sharp-eyed detective');
    assert.equal(settings.power_user.persona_description_position, 1);
    assert.equal(settings.power_user.persona_description_depth, 3);
    assert.equal(settings.power_user.persona_description_role, 1);
    assert.equal(settings.power_user.persona_description_lorebook, 'LondonLore');
    assert.equal(settings.power_user.default_persona, 'detective.png');

    // 4. st.extension.git: version (redacts embedded creds), branches, switch_branch
    const ver = await plane.manageExtensionGit({ action: 'version', extensionName: 'third-party/my-ext' });
    assert.equal(ver.ok, true);
    assert.equal(ver.readOnly, true);
    assert.equal(ver.currentBranchName, 'main');
    assert.ok(!String(ver.remoteUrl).includes('secret_pass'), 'remoteUrl credentials must be stripped');

    const br = await plane.manageExtensionGit({ action: 'branches', extensionName: 'my-ext' });
    assert.equal(br.ok, true);
    assert.equal(br.readOnly, true);
    assert.equal(br.count, 2);

    await assert.rejects(
        plane.manageExtensionGit({ action: 'switch_branch', extensionName: 'my-ext', branch: 'origin/dev' }),
        { code: 'CONFIRMATION_REQUIRED' },
    );
    await assert.rejects(
        plane.manageExtensionGit({ action: 'switch_branch', extensionName: 'JS-Slash-Runner', branch: 'dev', confirm: true }),
        { code: 'NORA_EXTENSION_RESERVED_NAME' },
    );
    const sw = await plane.manageExtensionGit({
        action: 'switch_branch',
        extensionName: 'my-ext',
        branch: 'origin/dev',
        confirm: true,
    });
    assert.equal(sw.ok, true);
    assert.equal(sw.verified, true);
    assert.equal(sw.branch, 'dev');
    assert.equal(currentExtBranch, 'dev');
});

test('Domain 4: background extensions, chat recent/group_read/import/bookmarks, authors_note scopes, variables, tokenizer', async t => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-w2b2-chat-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const userDataRoot = path.join(root, 'vanilla-st', 'default-user');
    const uploadRoot = path.join(root, 'uploads');
    const aliceChatDir = path.join(userDataRoot, 'chats', 'Alice');
    const groupChatsDir = path.join(userDataRoot, 'group chats');
    await fs.mkdir(aliceChatDir, { recursive: true });
    await fs.mkdir(groupChatsDir, { recursive: true });
    await fs.mkdir(uploadRoot, { recursive: true });

    const chatFile = path.join(aliceChatDir, 'Main.jsonl');
    const originalChatLines = [
        JSON.stringify({ user_name: 'You', character_name: 'Alice', chat_metadata: { note_prompt: 'Old note', variables: { mood: 'calm' } } }),
        JSON.stringify({ name: 'You', is_user: true, mes: 'Hello Alice!' }),
        JSON.stringify({ name: 'Alice', is_user: false, mes: 'Welcome back to the tavern.' }),
    ];
    await fs.writeFile(chatFile, `${originalChatLines.join('\n')}\n`, 'utf8');

    const importFile = path.join(uploadRoot, 'story-import.jsonl');
    await fs.writeFile(importFile, `${originalChatLines.join('\n')}\n`, 'utf8');

    let backgrounds = ['tavern.jpg', 'forest.png'];
    let settings = {
        background: { name: 'tavern.jpg', url: 'url("backgrounds/tavern.jpg")', fitting: 'classic' },
        extension_settings: {
            note: { default: 'Base default', defaultDepth: 4, defaultInterval: 1, defaultPosition: 1, defaultRole: 0, chara: [] },
            variables: { global: { world_day: '1', api_token: 'sk-should-be-redacted-12345' } },
        },
    };
    const groups = [
        { id: 'grp-1', name: 'Tavern Party', members: ['Alice.png', 'Bob.png'], chat_id: 'grp-chat-1', chats: ['grp-chat-1'] },
    ];
    const groupMessages = [
        { chat_metadata: { integrity: 'g1' } },
        { name: 'You', is_user: true, mes: 'Who took the golden compass?' },
        { name: 'Alice', is_user: false, mes: 'Bob hid the golden compass under the floorboards.' },
        { name: 'Bob', is_user: false, mes: 'Hey, I was keeping it safe!' },
    ];

    const httpMock = {
        async get(route) { throw new Error(`Unexpected GET ${route}`); },
        async download(route) { throw new Error(`Unexpected download ${route}`); },
        async post(route, body) {
            if (route === '/api/settings/get') return { settings: JSON.stringify(settings) };
            if (route === '/api/settings/save') { settings = structuredClone(body); return { result: 'ok' }; }
            if (route === '/api/backgrounds/all') return { images: backgrounds.map(filename => ({ filename })) };
            if (route === '/api/backgrounds/folders') return { folders: [{ id: 'f1', name: 'Indoor' }], imageFolderMap: { 'tavern.jpg': ['f1'] } };
            if (route === '/api/backgrounds/rename') {
                backgrounds = backgrounds.map(b => (b === body.old_bg ? body.new_bg : b));
                return { ok: true, text: 'ok' };
            }
            if (route === '/api/chats/recent') {
                return [{ file_name: 'Main.jsonl', file_size: '1 KB', chat_items: 2, mes: 'Welcome back sk-secret123456', last_mes: 1700000000, avatar: 'Alice.png' }];
            }
            if (route === '/api/groups/all') return groups;
            if (route === '/api/chats/group/get') {
                assert.equal(body.id, 'grp-chat-1');
                return groupMessages;
            }
            if (route === '/api/chats/import') {
                assert.ok(body instanceof FormData);
                const importedName = 'Alice - imported.jsonl';
                await fs.writeFile(path.join(aliceChatDir, importedName), `${originalChatLines.join('\n')}\n`, 'utf8');
                return { res: true, fileNames: [importedName] };
            }
            if (route === '/api/chats/save') {
                const target = path.join(aliceChatDir, `${body.file_name}.jsonl`);
                const content = body.chat.map(item => JSON.stringify(item)).join('\n') + '\n';
                await fs.writeFile(target, content, 'utf8');
                return { ok: true };
            }
            if (route.startsWith('/api/tokenizers/openai/count')) {
                return { token_count: 42 };
            }
            throw new Error(`Unexpected POST ${route}`);
        },
    };

    const plane = new StChatGroupBgConnPlane({ stateRoot: root, userDataRoot, uploadRoot }, httpMock);

    // 1. Background list_folders (read-only), rename, set_fitting, lock_chat, unlock_chat
    const folders = await plane.manageBackground({ action: 'list_folders' });
    assert.equal(folders.ok, true);
    assert.equal(folders.readOnly, true);
    assert.equal(folders.folderCount, 1);

    const renamedBg = await plane.manageBackground({ action: 'rename', name: 'tavern.jpg', newName: 'inn.jpg', confirm: true });
    assert.equal(renamedBg.ok, true);
    assert.equal(renamedBg.name, 'inn.jpg');
    assert.ok(backgrounds.includes('inn.jpg') && !backgrounds.includes('tavern.jpg'));

    const fitting = await plane.manageBackground({ action: 'set_fitting', fitting: 'cover', confirm: true });
    assert.equal(fitting.ok, true);
    assert.equal(settings.background.fitting, 'cover');

    const locked = await plane.manageBackground({ action: 'lock_chat', avatar: 'Alice.png', chatFile: 'Main.jsonl', name: 'inn.jpg', confirm: true });
    assert.equal(locked.ok, true);
    assert.equal(JSON.parse((await fs.readFile(chatFile, 'utf8')).split('\n')[0]).chat_metadata.custom_background, 'url("backgrounds/inn.jpg")');

    const unlocked = await plane.manageBackground({ action: 'unlock_chat', avatar: 'Alice.png', chatFile: 'Main.jsonl', confirm: true });
    assert.equal(unlocked.ok, true);
    assert.equal(JSON.parse((await fs.readFile(chatFile, 'utf8')).split('\n')[0]).chat_metadata.custom_background, undefined);

    // 2. st.chat.recent (redacts secrets & bounds output)
    const recent = await plane.listRecentChats({ limit: 5 });
    assert.equal(recent.ok, true);
    assert.equal(recent.readOnly, true);
    assert.equal(recent.count, 1);
    assert.ok(!JSON.stringify(recent).includes('sk-secret123456'));

    // 3. st.chat.group_read (recent + keyword search, <= 6000 chars)
    const grpRecent = await plane.readGroupChat({ groupId: 'grp-1', limit: 10 });
    assert.equal(grpRecent.ok, true);
    assert.equal(grpRecent.readOnly, true);
    assert.equal(grpRecent.messages.length, 3);
    assert.ok(JSON.stringify(grpRecent).length <= 6000);

    const grpSearch = await plane.readGroupChat({ groupId: 'grp-1', query: 'compass' });
    assert.equal(grpSearch.ok, true);
    assert.equal(grpSearch.totalMatches, 2);
    assert.ok(JSON.stringify(grpSearch).length <= 6000);

    // 4. st.chat.import (safe uploadRoot path)
    await assert.rejects(
        plane.importChat({ filePath: importFile, avatar: 'Alice.png' }),
        { code: 'CONFIRMATION_REQUIRED' },
    );
    const imported = await plane.importChat({ filePath: importFile, avatar: 'Alice.png', confirm: true });
    assert.equal(imported.ok, true);
    assert.equal(imported.verified, true);
    assert.deepEqual(imported.importedFiles, ['Alice - imported.jsonl']);

    // 5. st.chat.bookmarks (create & list without modifying original chat)
    const originalContentBefore = await fs.readFile(chatFile, 'utf8');
    const createdBm = await plane.manageChatBookmarks({
        action: 'create',
        avatar: 'Alice.png',
        chatFile: 'Main.jsonl',
        bookmarkName: 'Main - Checkpoint #1',
        messageIndex: 0,
        confirm: true,
    });
    assert.equal(createdBm.ok, true);
    assert.equal(createdBm.sourceUnchanged, true);
    assert.equal(await fs.readFile(chatFile, 'utf8'), originalContentBefore);

    const listedBm = await plane.manageChatBookmarks({ action: 'list', avatar: 'Alice.png', chatFile: 'Main.jsonl' });
    assert.equal(listedBm.ok, true);
    assert.equal(listedBm.readOnly, true);
    assert.equal(listedBm.count, 1);
    assert.equal(listedBm.bookmarks[0].chatFile, 'Main - Checkpoint #1.jsonl');

    // 6. st.chat.authors_note default & character scopes
    const defNoteGet = await plane.authorsNote({ action: 'get', scope: 'default' });
    assert.equal(defNoteGet.ok, true);
    assert.equal(defNoteGet.note.prompt, 'Base default');

    const defNoteUpd = await plane.authorsNote({ action: 'update', scope: 'default', prompt: 'New global default', depth: 6, allowWIScan: true, confirm: true });
    assert.equal(defNoteUpd.ok, true);
    assert.equal(settings.extension_settings.note.default, 'New global default');
    assert.equal(settings.extension_settings.note.defaultDepth, 6);
    assert.equal(settings.extension_settings.note.allowWIScan, true);

    const charNoteUpd = await plane.authorsNote({ action: 'update', scope: 'character', avatar: 'Alice.png', prompt: 'Alice speaks softly', useChara: true, position: 2, confirm: true });
    assert.equal(charNoteUpd.ok, true);
    const charNoteGet = await plane.authorsNote({ action: 'get', scope: 'character', avatar: 'Alice.png' });
    assert.equal(charNoteGet.characterNote.prompt, 'Alice speaks softly');
    assert.equal(charNoteGet.characterNote.useChara, true);

    // 7. st.variables.manage (global & local get/set/delete + secret redaction/rejection)
    const varGlobalGet = await plane.manageVariables({ action: 'get', scope: 'global' });
    assert.equal(varGlobalGet.ok, true);
    assert.equal(varGlobalGet.variables.world_day, '1');
    assert.equal(varGlobalGet.variables.api_token, undefined);
    assert.ok(!JSON.stringify(varGlobalGet).includes('sk-should-be-redacted'));

    await assert.rejects(
        plane.manageVariables({ action: 'set', scope: 'global', key: 'api_key', value: 'sk-123456', confirm: true }),
        { code: 'NORA_SENSITIVE_FIELD_DENIED' },
    );
    const varGlobalSet = await plane.manageVariables({ action: 'set', scope: 'global', key: 'weather', value: 'rainy', confirm: true });
    assert.equal(varGlobalSet.ok, true);
    assert.equal(settings.extension_settings.variables.global.weather, 'rainy');

    const varLocalSet = await plane.manageVariables({ action: 'set', scope: 'local', avatar: 'Alice.png', chatFile: 'Main.jsonl', key: 'affinity', value: '85', confirm: true });
    assert.equal(varLocalSet.ok, true);
    const varLocalGet = await plane.manageVariables({ action: 'get', scope: 'local', avatar: 'Alice.png', chatFile: 'Main.jsonl', key: 'affinity' });
    assert.equal(varLocalGet.value, '85');
    const varLocalDel = await plane.manageVariables({ action: 'delete', scope: 'local', avatar: 'Alice.png', chatFile: 'Main.jsonl', key: 'affinity', confirm: true });
    assert.equal(varLocalDel.ok, true);
    assert.equal(varLocalDel.deleted, true);

    // 8. st.tokenizer.count (official endpoint + >100,000 char guard)
    const tokRes = await plane.countTokens({ text: 'Hello SillyTavern!', model: 'gpt-4o' });
    assert.equal(tokRes.ok, true);
    assert.equal(tokRes.readOnly, true);
    assert.equal(tokRes.tokenCount, 42);
    assert.equal(tokRes.estimated, false);

    await assert.rejects(
        plane.countTokens({ text: 'a'.repeat(100001) }),
        { code: 'NORA_TOKENIZER_INPUT_TOO_LARGE' },
    );
});

test('Domain 5: st.snapshot.manage (list_st, list_pre_edit, make_st, restore_st) & zero plaintext secrets', async t => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-w2b2-snap-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const userDataRoot = path.join(root, 'vanilla-st', 'default-user');
    await fs.mkdir(userDataRoot, { recursive: true });

    // Seed a pre-edit rolling snapshot on disk
    const preDir = path.join(root, 'st-pre-edit-snapshots', 'preset');
    await fs.mkdir(preDir, { recursive: true });
    await fs.writeFile(path.join(preDir, 'openai__Test-20261212T000000000Z-0000.json'), JSON.stringify({ schema: 'st-pre-edit-snapshot/v1' }), 'utf8');

    let stSnapshots = [
        { date: 1700000001000, name: 'settings_default-user_20261212.json', size: 1234 },
    ];
    let currentSettings = { main_api: 'openai', api_key: 'sk-never-leak-me-99999' };

    const httpMock = {
        async get(route) { throw new Error(`Unexpected GET ${route}`); },
        async download(route) { throw new Error(`Unexpected download ${route}`); },
        async post(route, body) {
            if (route === '/api/settings/get-snapshots') return [...stSnapshots];
            if (route === '/api/settings/make-snapshot') {
                stSnapshots.push({ date: 1700000009000, name: 'settings_default-user_20261212_new.json', size: 1250 });
                return { ok: true, text: '' };
            }
            if (route === '/api/settings/restore-snapshot') {
                assert.equal(body.name, 'settings_default-user_20261212.json');
                return { ok: true, text: '' };
            }
            if (route === '/api/settings/get') return { settings: JSON.stringify(currentSettings) };
            throw new Error(`Unexpected POST ${route}`);
        },
    };

    const listSt = await manageSnapshots({ stateRoot: root, userDataRoot }, httpMock, { action: 'list_st' });
    assert.equal(listSt.ok, true);
    assert.equal(listSt.readOnly, true);
    assert.equal(listSt.count, 1);

    const listPre = await manageSnapshots({ stateRoot: root, userDataRoot }, httpMock, { action: 'list_pre_edit' });
    assert.equal(listPre.ok, true);
    assert.equal(listPre.readOnly, true);
    assert.equal(listPre.count, 1);
    assert.equal(listPre.snapshots[0].domain, 'preset');

    await assert.rejects(
        manageSnapshots({ stateRoot: root, userDataRoot }, httpMock, { action: 'make_st' }),
        { code: 'CONFIRMATION_REQUIRED' },
    );

    const made = await manageSnapshots({ stateRoot: root, userDataRoot }, httpMock, { action: 'make_st', confirm: true });
    assert.equal(made.ok, true);
    assert.equal(made.count, 2);

    const restored = await manageSnapshots({ stateRoot: root, userDataRoot }, httpMock, {
        action: 'restore_st',
        name: 'settings_default-user_20261212.json',
        confirm: true,
    });
    assert.equal(restored.ok, true);
    assert.equal(restored.restored, true);
    assert.equal(restored.reloadRequired, true);
    assert.ok(!JSON.stringify(restored).includes('sk-never-leak-me-99999'));
    const preSnapText = await fs.readFile(restored.preEditSnapshot.path, 'utf8');
    assert.ok(!preSnapText.includes('sk-never-leak-me-99999'));
});

test('Domain 6: MCP stdio read-only policy allows read-only sub-actions and blocks mutating actions for Wave 2B-2 tools', async t => {
    const tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-w2b2-stdio-')));
    t.after(() => fs.rm(tmp, { recursive: true, force: true }));
    const stRoot = path.join(tmp, 'st-core');
    const nativeDataRoot = path.join(tmp, 'native');
    const userDataRoot = path.join(nativeDataRoot, 'default-user');
    await fs.mkdir(userDataRoot, { recursive: true });
    await fs.mkdir(stRoot, { recursive: true });
    await fs.writeFile(path.join(stRoot, 'package.json'), JSON.stringify({ name: 'sillytavern', version: '1.19.1' }), 'utf8');
    const configPath = path.join(tmp, 'config.yaml');
    await fs.writeFile(configPath, `dataRoot: ${nativeDataRoot}\n`, 'utf8');

    const settingsObj = {
        extension_settings: {
            regex: [{ id: 'r1', scriptName: 'Hi', findRegex: '/hi/g', replaceString: 'hello', placement: [2], disabled: false }],
            variables: { global: { phase: 'dawn' } },
        },
    };

    const server = http.createServer((req, res) => {
        if (req.url === '/csrf-token') {
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ token: 'csrf-test-token' }));
            return;
        }
        if (req.url === '/version') {
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ pkgVersion: '1.19.1' }));
            return;
        }
        let raw = '';
        req.on('data', chunk => { raw += chunk; });
        req.on('end', () => {
            res.writeHead(200, { 'content-type': 'application/json' });
            if (req.url === '/api/settings/get') return res.end(JSON.stringify({ settings: JSON.stringify(settingsObj) }));
            if (req.url === '/api/avatars/get') return res.end(JSON.stringify(['user-default.png']));
            if (req.url === '/api/backgrounds/folders') return res.end(JSON.stringify({ folders: [], imageFolderMap: {} }));
            if (req.url === '/api/extensions/version') return res.end(JSON.stringify({ currentBranchName: 'main', currentCommitHash: 'abc123', isUpToDate: true, remoteUrl: '' }));
            if (req.url === '/api/settings/get-snapshots') return res.end(JSON.stringify([]));
            if (req.url?.startsWith('/api/tokenizers/openai/count')) return res.end(JSON.stringify({ token_count: 5 }));
            return res.end(JSON.stringify({ ok: true }));
        });
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => server.close());
    const port = server.address().port;

    const transport = new StdioClientTransport({
        command: process.execPath,
        args: [path.join(mcpRoot, 'dist', 'server.js')],
        env: {
            PATH: process.env.PATH || '',
            ST_MCP_MODE: 'read-only',
            ST_MCP_RUNTIME_MODE: 'vanilla-st',
            ST_MCP_STATE_ROOT: tmp,
            ST_MCP_ST_ROOT: stRoot,
            ST_MCP_NATIVE_DATA_ROOT: nativeDataRoot,
            ST_MCP_USER_DATA_ROOT: userDataRoot,
            ST_MCP_CONFIG_PATH: configPath,
            ST_MCP_BASE_URL: `http://127.0.0.1:${port}`,
        },
        stderr: 'pipe',
    });
    const client = new Client({ name: 'st-w2b2-ro-test', version: '0.1.0' });
    await client.connect(transport);
    t.after(() => client.close().catch(() => {}));

    // Read-only sub-actions succeed in read-only mode
    const dryRun = JSON.parse((await client.callTool({ name: 'st.regex.manage', arguments: { action: 'dry_run', scope: 'global', sampleText: 'hi there' } })).content[0].text);
    assert.equal(dryRun.ok, true);
    assert.equal(dryRun.outputText, 'hello there');

    const avatars = JSON.parse((await client.callTool({ name: 'st.user_persona.manage', arguments: { action: 'list_avatars' } })).content[0].text);
    assert.equal(avatars.ok, true);

    const bgFolders = JSON.parse((await client.callTool({ name: 'st.background.manage', arguments: { action: 'list_folders' } })).content[0].text);
    assert.equal(bgFolders.ok, true);

    const extVer = JSON.parse((await client.callTool({ name: 'st.extension.git', arguments: { action: 'version', extensionName: 'demo' } })).content[0].text);
    assert.equal(extVer.ok, true);

    const vars = JSON.parse((await client.callTool({ name: 'st.variables.manage', arguments: { action: 'get', scope: 'global' } })).content[0].text);
    assert.equal(vars.ok, true);
    assert.equal(vars.variables.phase, 'dawn');

    const snaps = JSON.parse((await client.callTool({ name: 'st.snapshot.manage', arguments: { action: 'list_st' } })).content[0].text);
    assert.equal(snaps.ok, true);

    const tokens = JSON.parse((await client.callTool({ name: 'st.tokenizer.count', arguments: { text: 'hello' } })).content[0].text);
    assert.equal(tokens.ok, true);
    assert.equal(tokens.tokenCount, 5);

    // Mutating sub-actions are denied in read-only mode even with confirm: true
    for (const [name, args] of [
        ['st.regex.manage', { action: 'reorder', scope: 'global', orderedIds: ['r1'], confirm: true }],
        ['st.user_persona.manage', { action: 'switch_active', avatarId: 'user-default.png', confirm: true }],
        ['st.background.manage', { action: 'set_fitting', fitting: 'cover', confirm: true }],
        ['st.extension.git', { action: 'switch_branch', extensionName: 'demo', branch: 'dev', confirm: true }],
        ['st.variables.manage', { action: 'set', scope: 'global', key: 'x', value: '1', confirm: true }],
        ['st.snapshot.manage', { action: 'make_st', confirm: true }],
    ]) {
        const res = await client.callTool({ name, arguments: args });
        assert.equal(res.isError, true, `${name}(${args.action}) must be denied in read-only mode`);
        assert.equal(JSON.parse(res.content[0].text).code, 'NORA_READ_ONLY_DENIED');
    }
});
