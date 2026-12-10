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
        selected_proxy: '',
        background_all: 'castle.jpg',
        oai_settings: {
            chat_completion_source: 'deepseek',
            deepseek_model: 'deepseek-chat',
            openai_model: 'gpt-4o',
            custom_url: 'https://api.example.com/v1',
            api_key_custom: 'sk-must-not-leak',
        },
        extension_settings: {
            disabledExtensions: [],
            connectionManager: {
                selectedProfile: 'prof-1',
                profiles: [
                    { id: 'prof-1', name: 'DeepSeek Main', mode: 'cc', api: 'deepseek', model: 'deepseek-chat', preset: 'Nora-CN-RP-Default', 'secret-id': 'sec-uuid-1', apiKey: 'sk-hidden-key' },
                    { id: 'prof-2', name: 'Claude Story', mode: 'cc', api: 'claude', model: 'claude-3-7-sonnet', preset: 'Nora-CN-RP-Default', 'secret-id': 'sec-uuid-2' },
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

    // Author's Note update requires confirm and leaves all story messages verbatim
    await assert.rejects(
        plane.authorsNote({ action: 'update', avatar: 'Alice.png', chatFile: 'session1.jsonl', prompt: 'Noir tone' }),
        { code: 'CONFIRMATION_REQUIRED' },
    );
    const noteUpdated = await plane.authorsNote({
        action: 'update',
        avatar: 'Alice.png',
        chatFile: 'session1.jsonl',
        prompt: 'Noir rainstorm atmosphere',
        depth: 2,
        interval: 2,
        confirm: true,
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
    assert.ok(exported.exportPath.startsWith(path.join(mock.root, 'exports')));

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
    assert.equal(mock.getSettings().background_all, 'night.png');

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
    assert.equal(conn.connectionProfiles.length, 2);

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
