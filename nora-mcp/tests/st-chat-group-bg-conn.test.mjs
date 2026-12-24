import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { StChatGroupBgConnPlane } from '../dist/st/chat-group-bg-conn-plane.js';

async function createDomainMock(t) {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-cgbc-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const userDataRoot = path.join(root, 'default-user');
    const uploadRoot = path.join(root, 'imports');
    await fs.mkdir(path.join(userDataRoot, 'chats', 'Alice'), { recursive: true });
    await fs.mkdir(path.join(userDataRoot, 'backgrounds'), { recursive: true });
    await fs.mkdir(uploadRoot, { recursive: true });

    // Seed a secrets.json that MUST NEVER be read or leaked
    await fs.writeFile(path.join(userDataRoot, 'secrets.json'), JSON.stringify({ api_key_openai: 'sk-topsecret-never-leak' }));

    const chatFile = path.join(userDataRoot, 'chats', 'Alice', 'session1.jsonl');
    await fs.writeFile(chatFile, [
        JSON.stringify({ user_name: 'Player', character_name: 'Alice', chat_metadata: { note_prompt: 'Keep tone gothic', note_depth: 4, note_interval: 1 } }),
        JSON.stringify({ name: 'Alice', is_user: false, mes: 'Welcome to the manor.' }),
        JSON.stringify({ name: 'Player', is_user: true, mes: 'I step inside.' }),
    ].join('\n') + '\n');

    await fs.writeFile(path.join(uploadRoot, 'night.png'), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    await fs.writeFile(path.join(uploadRoot, 'evil.exe'), Buffer.from('MZ'));

    const backgrounds = new Set(['castle.jpg']);
    const groups = new Map([
        ['1001', { id: '1001', name: 'Knights', members: ['Alice.png'], activation_strategy: 0, generation_mode: 0 }],
    ]);
    let settings = {
        main_api: 'openai',
        proxies: [
            { name: 'None', url: '', password: '' },
            { name: 'CorpProxy', url: 'https://proxy.example/v1', password: 'proxy-secret-do-not-leak' },
        ],
        selected_proxy: { name: 'None', url: '', password: '' },
        background: {
            name: 'castle.jpg',
            url: 'url("backgrounds/castle.jpg")',
            fitting: 'cover',
            animation: false,
            sortOrder: 'az',
        },
        oai_settings: {
            chat_completion_source: 'deepseek',
            deepseek_model: 'deepseek-chat',
            openai_model: 'gpt-4o',
            custom_url: 'https://api.example.com/v1',
            reverse_proxy: 'https://stale-proxy.example/v1',
            api_key_custom: 'sk-must-not-leak',
        },
        extension_settings: {
            disabledExtensions: [],
            connectionManager: {
                selectedProfile: 'prof-1',
                profiles: [
                    { id: 'prof-1', name: 'DeepSeek Main', mode: 'cc', api: 'deepseek', model: 'deepseek-chat', preset: 'Nora-CN-RP-Default', 'secret-id': 'sec-uuid-1', apiKey: 'sk-hidden-key' },
                    { id: 'prof-2', name: 'Claude Story', mode: 'cc', api: 'claude', model: 'claude-3-7-sonnet', preset: 'Nora-CN-RP-Default', 'secret-id': 'sec-uuid-2' },
                    { id: 'prof-3', name: 'Custom Relay', mode: 'cc', api: 'custom', model: 'relay-model-x', 'api-url': 'https://relay.example.com/v1', 'secret-id': 'sec-uuid-3' },
                ],
            },
        },
    };

    const http = {
        async get() { throw new Error('unexpected GET'); },
        async download() { throw new Error('unexpected download'); },
        async post(route, body) {
            if (route === '/api/settings/get') return { settings: JSON.stringify(settings) };
            if (route === '/api/settings/save') {
                settings = structuredClone(body);
                return { result: 'ok' };
            }
            if (route === '/api/chats/rename') {
                if (!body.avatar_url) {
                    throw new Error('HTTP 400: avatar_url required on single-chat /api/chats/rename');
                }
                const dir = path.join(userDataRoot, 'chats', String(body.avatar_url).replace(/\.png$/i, ''));
                await fs.rename(path.join(dir, body.original_file), path.join(dir, body.renamed_file));
                return { ok: true, sanitizedFileName: path.parse(body.renamed_file).name };
            }
            if (route === '/api/chats/delete') {
                const dir = path.join(userDataRoot, 'chats', String(body.avatar_url).replace(/\.png$/i, ''));
                await fs.unlink(path.join(dir, body.chatfile));
                return { ok: true };
            }
            if (route === '/api/chats/export') {
                if (!body.avatar_url) {
                    throw new Error('HTTP 400: avatar_url required on single-chat /api/chats/export');
                }
                const dir = path.join(userDataRoot, 'chats', String(body.avatar_url).replace(/\.png$/i, ''));
                const raw = await fs.readFile(path.join(dir, body.file), 'utf8');
                return { message: 'ok', result: raw };
            }
            if (route === '/api/groups/all') {
                return [...groups.values()];
            }
            if (route === '/api/groups/create') {
                const created = { ...body, id: '2002' };
                groups.set('2002', created);
                return created;
            }
            if (route === '/api/groups/edit') {
                groups.set(String(body.id), structuredClone(body));
                return { ok: true };
            }
            if (route === '/api/groups/delete') {
                groups.delete(String(body.id));
                return { ok: true, text: 'OK' };
            }
            if (route === '/api/backgrounds/all') {
                return { images: [...backgrounds].map(filename => ({ filename, isAnimated: false })) };
            }
            if (route === '/api/backgrounds/upload') {
                const file = body.get('avatar');
                backgrounds.add(file.name);
                return { ok: true, text: file.name };
            }
            if (route === '/api/backgrounds/delete') {
                backgrounds.delete(body.bg);
                return { ok: true, text: 'OK' };
            }
            throw new Error(`unexpected POST ${route}`);
        },
    };

    return { root, userDataRoot, uploadRoot, http, getSettings: () => settings, backgrounds, groups };
}

test('Chat manage (rename/export/delete) and Author Note preserve every chat message untouched', async t => {
    const mock = await createDomainMock(t);
    const plane = new StChatGroupBgConnPlane(
        { stateRoot: mock.root, userDataRoot: mock.userDataRoot, uploadRoot: mock.uploadRoot },
        mock.http,
    );

    // Author's Note read (no confirm required)
    const noteBefore = await plane.authorsNote({ action: 'get', avatar: 'Alice.png', chatFile: 'session1.jsonl' });
    assert.equal(noteBefore.ok, true);
    assert.equal(noteBefore.note.prompt, 'Keep tone gothic');
    assert.equal(noteBefore.note.depth, 4);

    // Author's Note update succeeds without confirm and leaves all story messages verbatim
    const noteUpdated = await plane.authorsNote({
        action: 'update',
        avatar: 'Alice.png',
        chatFile: 'session1.jsonl',
        prompt: 'Noir rainstorm atmosphere',
        depth: 2,
        interval: 2,
    });
    assert.equal(noteUpdated.ok, true);
    assert.equal(noteUpdated.saved, true);
    assert.equal(noteUpdated.note.prompt, 'Noir rainstorm atmosphere');
    assert.equal(noteUpdated.note.depth, 2);
    assert.equal(noteUpdated.note.interval, 2);
    const rawLines = (await fs.readFile(path.join(mock.userDataRoot, 'chats', 'Alice', 'session1.jsonl'), 'utf8')).trim().split('\n');
    assert.equal(rawLines.length, 3);
    assert.equal(JSON.parse(rawLines[1]).mes, 'Welcome to the manor.');
    assert.equal(JSON.parse(rawLines[2]).mes, 'I step inside.');

    // Chat export -> rename -> delete
    const exported = await plane.manageChat({ action: 'export', avatar: 'Alice.png', chatFile: 'session1.jsonl', confirm: true });
    assert.equal(exported.ok, true);
    assert.ok(exported.exportPath.startsWith(path.join(mock.uploadRoot, 'exports')));

    const renamed = await plane.manageChat({ action: 'rename', avatar: 'Alice.png', chatFile: 'session1.jsonl', newName: 'chapter2.jsonl', confirm: true });
    assert.equal(renamed.ok, true);
    assert.equal(renamed.chatFile, 'chapter2.jsonl');

    const deleted = await plane.manageChat({ action: 'delete', avatar: 'Alice.png', chatFile: 'chapter2.jsonl', confirm: true });
    assert.equal(deleted.ok, true);
    assert.equal(deleted.deleted, true);
});

test('Groups CRUD and Backgrounds list/import/set_default/delete enforce validation and readback', async t => {
    const mock = await createDomainMock(t);
    const plane = new StChatGroupBgConnPlane(
        { stateRoot: mock.root, userDataRoot: mock.userDataRoot, uploadRoot: mock.uploadRoot },
        mock.http,
    );

    // Groups
    const listBefore = await plane.listGroups();
    assert.equal(listBefore.count, 1);

    const created = await plane.upsertGroup({ name: 'Tavern Council', members: ['Alice.png', 'Bob.png'], activationStrategy: 1, confirm: true });
    assert.equal(created.ok, true);
    assert.equal(created.created, true);
    assert.equal(created.group.id, '2002');

    const edited = await plane.upsertGroup({ id: '2002', name: 'Tavern High Council', members: ['Alice.png'], confirm: true });
    assert.equal(edited.created, false);
    assert.equal(edited.group.name, 'Tavern High Council');

    const delGroup = await plane.deleteGroup({ id: '2002', confirm: true });
    assert.equal(delGroup.deleted, true);
    assert.equal(mock.groups.has('2002'), false);

    // Backgrounds
    await assert.rejects(
        plane.manageBackground({ action: 'import', filePath: 'evil.exe', confirm: true }),
        { code: 'NORA_BACKGROUND_INVALID' },
    );
    const importedBg = await plane.manageBackground({ action: 'import', filePath: 'night.png', confirm: true });
    assert.equal(importedBg.ok, true);
    assert.equal(importedBg.name, 'night.png');

    const setDef = await plane.manageBackground({ action: 'set_default', name: 'night.png', confirm: true });
    assert.equal(setDef.ok, true);
    assert.deepEqual(mock.getSettings().background, {
        name: 'night.png',
        url: 'url("backgrounds/night.png")',
        fitting: 'cover',
        animation: false,
        sortOrder: 'az',
    });
    assert.equal('background_all' in mock.getSettings(), false);

    const bgList = await plane.listBackgrounds();
    assert.equal(bgList.activeBackground, 'night.png');
    assert.ok(bgList.backgrounds.includes('night.png'));

    const delBg = await plane.manageBackground({ action: 'delete', name: 'night.png', confirm: true });
    assert.equal(delBg.deleted, true);
});

test('Non-secret connection get/update strips all keys/secrets and switches source/model/profile cleanly', async t => {
    const mock = await createDomainMock(t);
    const plane = new StChatGroupBgConnPlane(
        { stateRoot: mock.root, userDataRoot: mock.userDataRoot, uploadRoot: mock.uploadRoot },
        mock.http,
    );

    const conn = await plane.getConnection();
    assert.equal(conn.ok, true);
    assert.equal(conn.mainApi, 'openai');
    assert.equal(conn.chatCompletionSource, 'deepseek');
    assert.equal(conn.activeModel, 'deepseek-chat');
    assert.equal(conn.activeConnectionProfile, 'prof-1');
    assert.equal(conn.connectionProfiles.length, 3);

    // Zero secret leakage anywhere in JSON output
    const serialized = JSON.stringify(conn);
    assert.equal(serialized.includes('sk-topsecret'), false);
    assert.equal(serialized.includes('sk-must-not-leak'), false);
    assert.equal(serialized.includes('sk-hidden-key'), false);
    assert.equal(serialized.includes('sec-uuid-1'), false);

    // Embedded credentials in customUrl hard-rejected
    await assert.rejects(
        plane.updateConnection({ customUrl: 'https://user:pass@proxy.example/v1', confirm: true }),
        { code: 'NORA_SENSITIVE_FIELD_DENIED' },
    );

    // Switch source + model + Connection Profile by name
    const updated = await plane.updateConnection({
        chatCompletionSource: 'claude',
        model: 'claude-3-7-sonnet',
        profileName: 'Claude Story',
        confirm: true,
    });
    assert.equal(updated.ok, true);
    assert.equal(updated.saved, true);
    assert.equal(updated.reloadRequired, true);
    assert.equal(mock.getSettings().oai_settings.chat_completion_source, 'claude');
    assert.equal(mock.getSettings().oai_settings.claude_model, 'claude-3-7-sonnet');
    assert.equal(mock.getSettings().extension_settings.connectionManager.selectedProfile, 'prof-2');
});

test('Regression: background URL encoding + legacy background_all read compat + never writes background_all', async t => {
    const mock = await createDomainMock(t);
    mock.backgrounds.add('moon light.png');
    // Simulate legacy settings with background_all only
    const cur = mock.getSettings();
    delete cur.background;
    cur.background_all = 'castle.jpg';

    const plane = new StChatGroupBgConnPlane(
        { stateRoot: mock.root, userDataRoot: mock.userDataRoot, uploadRoot: mock.uploadRoot },
        mock.http,
    );
    const legacyList = await plane.listBackgrounds();
    assert.equal(legacyList.activeBackground, 'castle.jpg');

    const setRes = await plane.manageBackground({ action: 'set_default', name: 'moon light.png', confirm: true });
    assert.equal(setRes.ok, true);
    assert.equal(mock.getSettings().background.name, 'moon light.png');
    assert.equal(mock.getSettings().background.url, 'url("backgrounds/moon%20light.png")');
    assert.equal(mock.getSettings().background.fitting, 'classic');
    // Must not overwrite background_all with new value
    assert.notEqual(mock.getSettings().background_all, 'moon light.png');
    const afterList = await plane.listBackgrounds();
    assert.equal(afterList.activeBackground, 'moon light.png');
});

test('Regression: SOURCE_MODEL_KEY_MAP supports fireworks/zai/vertexai, profile syncs oai_settings, and selectedProxy preserves ST proxy object', async t => {
    const mock = await createDomainMock(t);
    const plane = new StChatGroupBgConnPlane(
        { stateRoot: mock.root, userDataRoot: mock.userDataRoot, uploadRoot: mock.uploadRoot },
        mock.http,
    );

    // fireworks and zai map to their real ST model keys instead of falling back to custom_model/openai_model
    await plane.updateConnection({ chatCompletionSource: 'fireworks', model: 'accounts/fireworks/models/kimi-k2', confirm: true });
    assert.equal(mock.getSettings().oai_settings.fireworks_model, 'accounts/fireworks/models/kimi-k2');
    assert.equal((await plane.getConnection()).activeModel, 'accounts/fireworks/models/kimi-k2');

    await plane.updateConnection({ chatCompletionSource: 'zai', model: 'glm-4.6', confirm: true });
    assert.equal(mock.getSettings().oai_settings.zai_model, 'glm-4.6');
    assert.equal((await plane.getConnection()).activeModel, 'glm-4.6');

    // vertexai read-only compatibility
    mock.getSettings().oai_settings.chat_completion_source = 'vertexai';
    mock.getSettings().oai_settings.vertexai_model = 'gemini-2.5-pro';
    assert.equal((await plane.getConnection()).activeModel, 'gemini-2.5-pro');

    // Switching Connection Profile ONLY by profileName syncs non-secret runtime fields into oai_settings
    const switchedClaude = await plane.updateConnection({ profileName: 'Claude Story', confirm: true });
    assert.equal(switchedClaude.ok, true);
    assert.equal(mock.getSettings().extension_settings.connectionManager.selectedProfile, 'prof-2');
    assert.equal(mock.getSettings().oai_settings.chat_completion_source, 'claude');
    assert.equal(mock.getSettings().oai_settings.claude_model, 'claude-3-7-sonnet');
    assert.equal(mock.getSettings().oai_settings.reverse_proxy, '');

    const switchedCustom = await plane.updateConnection({ profileId: 'prof-3', confirm: true });
    assert.equal(switchedCustom.ok, true);
    assert.equal(mock.getSettings().oai_settings.chat_completion_source, 'custom');
    assert.equal(mock.getSettings().oai_settings.custom_model, 'relay-model-x');
    assert.equal(mock.getSettings().oai_settings.custom_url, 'https://relay.example.com/v1');

    // selectedProxy matches full object from settings.proxies and never leaks password or writes bare string
    const proxyRes = await plane.updateConnection({ selectedProxy: 'CorpProxy', confirm: true });
    assert.equal(proxyRes.ok, true);
    assert.deepEqual(mock.getSettings().selected_proxy, {
        name: 'CorpProxy',
        url: 'https://proxy.example/v1',
        password: 'proxy-secret-do-not-leak',
    });
    assert.equal(JSON.stringify(proxyRes).includes('proxy-secret-do-not-leak'), false);
    assert.equal((await plane.getConnection()).selectedProxy, 'CorpProxy');

    // Clearing selectedProxy sets canonical None object (not bare string)
    await plane.updateConnection({ selectedProxy: '', confirm: true });
    assert.deepEqual(mock.getSettings().selected_proxy, { name: 'None', url: '', password: '' });

    // Unknown proxy name or invalid non-string type rejected cleanly
    await assert.rejects(
        plane.updateConnection({ selectedProxy: 'NonExistentProxy', confirm: true }),
        { code: 'NORA_CONNECTION_PROXY_NOT_FOUND' },
    );
    await assert.rejects(
        plane.updateConnection({ selectedProxy: { name: 'Bad' }, confirm: true }),
        { code: 'NORA_CONNECTION_PROXY_INVALID' },
    );
});

test('Regression: st.chat.manage rename and export with isGroup=true use group chats path and sync group metadata without 400', async t => {
    const mock = await createDomainMock(t);
    const groupChatsDir = path.join(mock.userDataRoot, 'group chats');
    await fs.mkdir(groupChatsDir, { recursive: true });
    const groupChatPath = path.join(groupChatsDir, '1001-session.jsonl');
    await fs.writeFile(groupChatPath, [
        JSON.stringify({ chat_metadata: { note_prompt: 'Group note' } }),
        JSON.stringify({ name: 'Alice', is_user: false, mes: 'Welcome knights.' }),
        JSON.stringify({ name: 'System', is_system: true, mes: 'Hidden system note.' }),
        JSON.stringify({ name: 'Player', is_user: true, mes: 'Ready!' }),
    ].join('\n') + '\n');
    mock.groups.set('1001', {
        id: '1001',
        name: 'Knights',
        members: ['Alice.png'],
        chat_id: '1001-session',
        chats: ['1001-session', '1001-older'],
    });

    const plane = new StChatGroupBgConnPlane(
        { stateRoot: mock.root, userDataRoot: mock.userDataRoot, uploadRoot: mock.uploadRoot },
        mock.http,
    );

    const exportedJsonl = await plane.manageChat({
        action: 'export',
        isGroup: true,
        chatFile: '1001-session.jsonl',
        format: 'jsonl',
        confirm: true,
    });
    assert.equal(exportedJsonl.ok, true);
    assert.match(await fs.readFile(exportedJsonl.exportPath, 'utf8'), /Welcome knights/);

    const exportedTxt = await plane.manageChat({
        action: 'export',
        isGroup: true,
        chatFile: '1001-session.jsonl',
        format: 'txt',
        confirm: true,
    });
    assert.equal(exportedTxt.ok, true);
    const txtBody = await fs.readFile(exportedTxt.exportPath, 'utf8');
    assert.match(txtBody, /Alice: Welcome knights\./);
    assert.match(txtBody, /Player: Ready!/);
    assert.equal(txtBody.includes('Hidden system note'), false);

    const renamed = await plane.manageChat({
        action: 'rename',
        isGroup: true,
        chatFile: '1001-session.jsonl',
        newName: '1001-renamed.jsonl',
        confirm: true,
    });
    assert.equal(renamed.ok, true);
    assert.equal(renamed.chatFile, '1001-renamed.jsonl');
    assert.equal(await fs.access(path.join(groupChatsDir, '1001-renamed.jsonl')).then(() => true, () => false), true);
    assert.equal(await fs.access(groupChatPath).then(() => true, () => false), false);
    assert.equal(mock.groups.get('1001').chat_id, '1001-renamed');
    assert.deepEqual(mock.groups.get('1001').chats, ['1001-renamed', '1001-older']);
});

test('st.chat.manage delete_tail preserves character greeting, allows clearing user-first chats to 0, and returns tailMessage receipt', async t => {
    const mock = await createDomainMock(t);
    const plane = new StChatGroupBgConnPlane(
        { stateRoot: mock.root, userDataRoot: mock.userDataRoot, uploadRoot: mock.uploadRoot },
        mock.http,
    );

    // (a) Line 1 is character opening greeting (is_user: false): truncates at most down to line 1
    const greetingChat = path.join(mock.userDataRoot, 'chats', 'Alice', 'with-greeting.jsonl');
    await fs.writeFile(greetingChat, [
        JSON.stringify({ user_name: 'Player', character_name: 'Alice' }),
        JSON.stringify({ name: 'Alice', is_user: false, mes: 'Welcome to the manor.' }),
        JSON.stringify({ name: 'Player', is_user: true, mes: 'I step inside.' }),
        JSON.stringify({ name: 'Alice', is_user: false, mes: 'The candles flicker.' }),
    ].join('\n') + '\n');

    const delGreetingTail = await plane.manageChat({
        action: 'delete_tail',
        avatar: 'Alice.png',
        chatFile: 'with-greeting.jsonl',
        count: 10,
        confirm: true,
    });
    assert.equal(delGreetingTail.ok, true);
    assert.equal(delGreetingTail.saved, true);
    assert.equal(delGreetingTail.removedCount, 2);
    assert.equal(delGreetingTail.remainingMessageCount, 1);
    assert.deepEqual(delGreetingTail.tailMessage, {
        isUser: false,
        name: 'Alice',
        preview: 'Welcome to the manor.',
    });

    // Calling delete_tail again when only opening greeting remains -> removedCount: 0 with tailMessage
    const delGreetingNoop = await plane.manageChat({
        action: 'delete_tail',
        avatar: 'Alice.png',
        chatFile: 'with-greeting.jsonl',
        count: 2,
        confirm: true,
    });
    assert.equal(delGreetingNoop.ok, true);
    assert.equal(delGreetingNoop.saved, false);
    assert.equal(delGreetingNoop.removedCount, 0);
    assert.equal(delGreetingNoop.remainingMessageCount, 1);
    assert.deepEqual(delGreetingNoop.tailMessage, {
        isUser: false,
        name: 'Alice',
        preview: 'Welcome to the manor.',
    });

    // (b) Line 1 is a user message (is_user: true, no character opening greeting):
    // partial delete returns tailMessage (isUser: true); full delete clears to remainingMessageCount === 0 & tailMessage === null
    const userFirstChat = path.join(mock.userDataRoot, 'chats', 'Alice', 'user-first.jsonl');
    const longUserMsg = 'U'.repeat(100);
    await fs.writeFile(userFirstChat, [
        JSON.stringify({ user_name: 'Player', character_name: 'Alice' }),
        JSON.stringify({ name: 'Player', is_user: true, mes: longUserMsg }),
        JSON.stringify({ name: 'Alice', is_user: false, mes: 'First reply.' }),
    ].join('\n') + '\n');

    const delPartial = await plane.manageChat({
        action: 'delete_tail',
        avatar: 'Alice.png',
        chatFile: 'user-first.jsonl',
        count: 1,
        confirm: true,
    });
    assert.equal(delPartial.ok, true);
    assert.equal(delPartial.saved, true);
    assert.equal(delPartial.removedCount, 1);
    assert.equal(delPartial.remainingMessageCount, 1);
    assert.deepEqual(delPartial.tailMessage, {
        isUser: true,
        name: 'Player',
        preview: longUserMsg.slice(0, 80),
    });

    const delAllUserFirst = await plane.manageChat({
        action: 'delete_tail',
        avatar: 'Alice.png',
        chatFile: 'user-first.jsonl',
        count: 2,
        confirm: true,
    });
    assert.equal(delAllUserFirst.ok, true);
    assert.equal(delAllUserFirst.saved, true);
    assert.equal(delAllUserFirst.removedCount, 1);
    assert.equal(delAllUserFirst.remainingMessageCount, 0);
    assert.equal(delAllUserFirst.tailMessage, null);

    // Calling delete_tail again on header-only chat -> removedCount: 0 & tailMessage: null
    const delEmptyNoop = await plane.manageChat({
        action: 'delete_tail',
        avatar: 'Alice.png',
        chatFile: 'user-first.jsonl',
        count: 1,
        confirm: true,
    });
    assert.equal(delEmptyNoop.ok, true);
    assert.equal(delEmptyNoop.saved, false);
    assert.equal(delEmptyNoop.removedCount, 0);
    assert.equal(delEmptyNoop.remainingMessageCount, 0);
    assert.equal(delEmptyNoop.tailMessage, null);
});
