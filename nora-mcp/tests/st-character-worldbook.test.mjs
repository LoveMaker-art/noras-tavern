import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { StCharacterWorldbookPlane } from '../dist/st/character-worldbook-plane.js';

function createMockEnv(t) {
    const characters = new Map([
        ['Alice.png', {
            avatar: 'Alice.png',
            name: 'Alice',
            description: 'Old desc',
            personality: 'Kind',
            scenario: 'Castle',
            first_mes: 'Hello!',
            tags: ['fantasy'],
            data: {
                name: 'Alice',
                description: 'Old desc',
                personality: 'Kind',
                scenario: 'Castle',
                first_mes: 'Hello!',
                alternate_greetings: ['Hi there'],
                tags: ['fantasy'],
                extensions: { world: '' },
            },
        }],
    ]);
    const worldbooks = new Map([
        ['Realm', { entries: { '0': { uid: 0, key: ['castle'], content: 'Stone walls', disable: false } } }],
    ]);
    let settings = {
        main_api: 'openai',
        oai_settings: { custom_url: 'https://keep.example/v1', openai_model: 'gpt-4o' },
        power_user: { theme: 'Nora Mobile Comfort' },
        world_info_settings: {
            world_info: { globalSelect: ['Realm'] },
            world_info_depth: 2,
            world_info_budget: 25,
            world_info_recursive: true,
            world_info_character_strategy: 1,
        },
        extension_settings: { disabledExtensions: ['third-party/foo'] },
    };
    const deletePayloads = [];

    const http = {
        async get(route) {
            throw new Error(`Unexpected GET ${route}`);
        },
        async post(route, body) {
            if (route === '/api/characters/get') {
                return characters.get(body.avatar_url) || null;
            }
            if (route === '/api/characters/all') {
                return [...characters.values()];
            }
            if (route === '/api/characters/merge-attributes') {
                const cur = characters.get(body.avatar);
                if (!cur) throw new Error('missing character');
                const next = {
                    ...cur,
                    ...body,
                    data: {
                        ...(cur.data || {}),
                        ...(body.data || {}),
                        extensions: {
                            ...((cur.data && cur.data.extensions) || {}),
                            ...((body.data && body.data.extensions) || {}),
                        },
                    },
                };
                characters.set(body.avatar, next);
                return { ok: true, text: 'OK' };
            }
            if (route === '/api/characters/delete') {
                deletePayloads.push(body);
                characters.delete(body.avatar_url);
                return { ok: true, text: 'OK' };
            }
            if (route === '/api/worldinfo/list') {
                return [...worldbooks.keys()].map(name => ({ file_id: name, name, extensions: {} }));
            }
            if (route === '/api/worldinfo/get') {
                return worldbooks.get(body.name) || { entries: {} };
            }
            if (route === '/api/worldinfo/edit') {
                worldbooks.set(body.name, structuredClone(body.data));
                return { ok: true };
            }
            if (route === '/api/worldinfo/delete') {
                if (!worldbooks.has(body.name)) throw new Error('not found');
                worldbooks.delete(body.name);
                return { ok: true, text: 'OK' };
            }
            if (route === '/api/settings/get') {
                return { settings: JSON.stringify(settings) };
            }
            if (route === '/api/settings/save') {
                settings = structuredClone(body);
                return { result: 'ok' };
            }
            throw new Error(`Unexpected POST ${route}`);
        },
        async download(route, body) {
            if (route === '/api/characters/export') {
                const card = characters.get(body.avatar_url);
                if (!card) throw new Error('not found');
                if (body.format === 'png') return Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
                return Buffer.from(JSON.stringify(card, null, 2), 'utf8');
            }
            throw new Error(`Unexpected download ${route}`);
        },
    };

    return { characters, worldbooks, getSettings: () => settings, deletePayloads, http };
}

test('Character update, export, and delete enforce confirm, safe paths, default deleteChats=false, and readback verification', async t => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-char-wb-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const uploadRoot = path.join(root, 'imports');
    await fs.mkdir(uploadRoot, { recursive: true });

    const mock = createMockEnv(t);
    const plane = new StCharacterWorldbookPlane(
        { stateRoot: root, userDataRoot: path.join(root, 'default-user'), uploadRoot },
        mock.http,
    );

    // Missing confirm blocked
    await assert.rejects(
        plane.updateCharacter({ avatar: 'Alice.png', description: 'New desc' }),
        { code: 'CONFIRMATION_REQUIRED' },
    );

    // Traversal avatar blocked
    await assert.rejects(
        plane.updateCharacter({ avatar: '../secrets.json', description: 'Hack', confirm: true }),
        { code: 'NORA_PATH_TRAVERSAL_DENIED' },
    );

    // Update character with readback verify (including non-secret extensions like author/hotkey/token_budget)
    const updated = await plane.updateCharacter({
        avatar: 'Alice.png',
        description: 'Brave knight',
        firstMes: 'Welcome back!',
        alternateGreetings: ['Alt 1', 'Alt 2'],
        tags: ['fantasy', 'knight'],
        worldbook: 'Realm',
        extensions: { author: 'Nora', authors_note: 'Keep steady', hotkey: 'Ctrl+K', token_budget: 1024 },
        confirm: true,
    });
    assert.equal(updated.ok, true);
    assert.equal(updated.saved, true);
    assert.equal(updated.reloadRequired, true);
    const stored = mock.characters.get('Alice.png');
    assert.equal(stored.description, 'Brave knight');
    assert.equal(stored.data.first_mes, 'Welcome back!');
    assert.deepEqual(stored.data.alternate_greetings, ['Alt 1', 'Alt 2']);
    assert.equal(stored.data.extensions.world, 'Realm');
    assert.equal(stored.data.extensions.author, 'Nora');
    assert.equal(stored.data.extensions.token_budget, 1024);

    // Sensitive credential keys inside character extensions remain blocked
    await assert.rejects(
        plane.updateCharacter({ avatar: 'Alice.png', extensions: { api_key: 'sk-blocked' }, confirm: true }),
        { code: 'NORA_SENSITIVE_FIELD_DENIED' },
    );

    // Export character to controlled exports dir
    await assert.rejects(
        plane.exportCharacter({ avatar: 'Alice.png', format: 'json', fileName: '../escape.json', confirm: true }),
        { code: 'NORA_PATH_TRAVERSAL_DENIED' },
    );
    const exported = await plane.exportCharacter({ avatar: 'Alice.png', format: 'png', confirm: true });
    assert.equal(exported.ok, true);
    assert.equal(exported.saved, true);
    assert.equal(exported.reloadRequired, false);
    assert.ok(exported.exportPath.startsWith(path.join(root, 'exports')));
    assert.equal(exported.bytes, 8);
    assert.match(exported.sha256, /^[a-f0-9]{64}$/);

    // Delete defaults deleteChats=false
    await assert.rejects(plane.deleteCharacter({ avatar: 'Alice.png' }), { code: 'CONFIRMATION_REQUIRED' });
    const deleted = await plane.deleteCharacter({ avatar: 'Alice.png', confirm: true });
    assert.equal(deleted.ok, true);
    assert.equal(deleted.deleted, true);
    assert.equal(deleted.deleteChats, false);
    assert.equal(deleted.reloadRequired, true);
    assert.equal(mock.deletePayloads[0].delete_chats, false);
    assert.equal(mock.characters.has('Alice.png'), false);
});

test('Worldbook create, entry CRUD (full ST 1.19 fields), globalSelect toggle, and delete work with strict isolation', async t => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-wb-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const uploadRoot = path.join(root, 'imports');
    await fs.mkdir(uploadRoot, { recursive: true });
    const importBook = path.join(uploadRoot, 'lore.json');
    await fs.writeFile(importBook, JSON.stringify({ entries: { '0': { uid: 0, key: ['dragon'], content: 'Fire', disable: false } } }));

    const mock = createMockEnv(t);
    const plane = new StCharacterWorldbookPlane(
        { stateRoot: root, userDataRoot: path.join(root, 'default-user'), uploadRoot },
        mock.http,
    );

    // Create new worldbook + reject duplicate
    const created = await plane.createWorldbook({ name: 'Arcane', confirm: true });
    assert.equal(created.ok, true);
    assert.equal(created.saved, true);
    assert.equal(created.entryCount, 0);
    await assert.rejects(
        plane.createWorldbook({ name: 'Arcane', confirm: true }),
        { code: 'NORA_WORLDBOOK_EXISTS' },
    );

    // Import worldbook from uploadRoot
    const imported = await plane.createWorldbook({ name: 'Dragons', importFilePath: 'lore.json', confirm: true });
    assert.equal(imported.entryCount, 1);

    // Upsert entry (create then update) with full ST 1.19 fields
    const inserted = await plane.upsertWorldbookEntry({
        book: 'Arcane',
        key: ['mana', 'leyline'],
        keysecondary: ['tower'],
        content: 'Mana flows beneath the spire.',
        comment: 'Mana rule',
        constant: false,
        selective: true,
        order: 120,
        position: 4,
        depth: 3,
        disable: false,
        preventRecursion: true,
        excludeRecursion: true,
        sticky: 2,
        cooldown: 3,
        delay: 1,
        confirm: true,
    });
    assert.equal(inserted.ok, true);
    assert.equal(inserted.created, true);
    assert.equal(inserted.uid, 0);
    assert.equal(inserted.entry.sticky, 2);
    assert.equal(inserted.entry.cooldown, 3);
    assert.equal(inserted.entry.delay, 1);
    assert.equal(inserted.entry.preventRecursion, true);
    assert.equal(inserted.entry.excludeRecursion, true);

    const updated = await plane.upsertWorldbookEntry({
        book: 'Arcane',
        uid: 0,
        content: 'Updated mana lore.',
        disable: true,
        confirm: true,
    });
    assert.equal(updated.created, false);
    assert.equal(updated.entry.disable, true);
    assert.equal(updated.entry.content, 'Updated mana lore.');
    assert.deepEqual(updated.entry.key, ['mana', 'leyline']);

    // Global worldbook toggle writes ST 1.19.1 world_info_settings.world_info.globalSelect and preserves all engine fields
    const globalRes = await plane.setGlobalWorldbooks({ add: ['Arcane'], confirm: true });
    assert.equal(globalRes.ok, true);
    assert.deepEqual(globalRes.globalSelect, ['Realm', 'Arcane']);
    assert.deepEqual(mock.getSettings().world_info_settings.world_info.globalSelect, ['Realm', 'Arcane']);
    assert.equal(mock.getSettings().world_info_settings.world_info_depth, 2);
    assert.equal(mock.getSettings().world_info_settings.world_info_budget, 25);
    assert.equal(mock.getSettings().world_info_settings.world_info_recursive, true);
    assert.equal(mock.getSettings().world_info_settings.world_info_character_strategy, 1);
    assert.equal('world_info' in mock.getSettings(), false);
    assert.equal(mock.getSettings().oai_settings.custom_url, 'https://keep.example/v1');
    assert.equal(mock.getSettings().power_user.theme, 'Nora Mobile Comfort');
    assert.deepEqual(mock.getSettings().extension_settings.disabledExtensions, ['third-party/foo']);

    const removedGlobal = await plane.setGlobalWorldbooks({ remove: ['Realm'], confirm: true });
    assert.deepEqual(removedGlobal.globalSelect, ['Arcane']);
    assert.deepEqual(mock.getSettings().world_info_settings.world_info.globalSelect, ['Arcane']);
    assert.equal(mock.getSettings().world_info_settings.world_info_budget, 25);

    // Delete entry
    const delEntry = await plane.deleteWorldbookEntry({ book: 'Arcane', uid: 0, confirm: true });
    assert.equal(delEntry.ok, true);
    assert.equal(delEntry.deleted, true);
    assert.equal(delEntry.remainingEntries, 0);

    // Delete book
    const delBook = await plane.deleteWorldbook({ book: 'Arcane', confirm: true });
    assert.equal(delBook.ok, true);
    assert.equal(delBook.deleted, true);
    assert.equal(mock.worldbooks.has('Arcane'), false);
});

test('character update syncs V1 creatorcomment + V2 creator_notes; listCharacters is compact; listCharacterChats handles missing chat dir', async () => {
    const { StInspectionPlane } = await import('../dist/st/inspection-plane.js');
    const { NoraRequestError } = await import('../dist/errors.js');
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'st-compat-real-'));
    const charObj = {
        avatar: 'Hero.png',
        name: 'Hero',
        description: 'X'.repeat(50000),
        first_mes: 'Y'.repeat(30000),
        creatorcomment: 'Old ST comment',
        creator_notes: 'Old ST comment',
        json_data: 'Z'.repeat(80000),
        tags: ['fantasy'],
        chat_size: 1234,
        date_last_chat: 1700000000000,
        data: {
            name: 'Hero',
            creator: 'AuthorA',
            character_version: '2.0',
            creator_notes: 'Old ST comment',
            extensions: { world: 'HeroLore', fav: true },
        },
    };
    const fakeHttp = {
        async get() { return []; },
        async download() { return Buffer.alloc(0); },
        async post(route, body) {
            if (route === '/api/characters/all') return [structuredClone(charObj)];
            if (route === '/api/characters/get') {
                if (body.avatar_url !== 'Hero.png') return null;
                return structuredClone(charObj);
            }
            if (route === '/api/characters/merge-attributes') {
                if (body.creatorcomment !== undefined) charObj.creatorcomment = body.creatorcomment;
                if (body.creator_notes !== undefined) charObj.creator_notes = body.creator_notes;
                if (body.data?.creator_notes !== undefined) charObj.data.creator_notes = body.data.creator_notes;
                if (body.data?.extensions?.depth_prompt !== undefined) {
                    charObj.data.extensions.depth_prompt = body.data.extensions.depth_prompt;
                }
                return { ok: true };
            }
            if (route === '/api/characters/chats') {
                // Real ST 1.19.1 returns HTTP 200 { error: true } when chats/<char> dir doesn't exist yet
                throw new NoraRequestError('POST /api/characters/chats failed (HTTP 200)', 'NORA_HTTP_FAILED', 200, 'rejected');
            }
            throw new Error(`Unexpected ${route}`);
        },
    };

    const cwPlane = new StCharacterWorldbookPlane({ stateRoot: tmp, userDataRoot: tmp, uploadRoot: tmp }, fakeHttp);
    const upd = await cwPlane.updateCharacter({
        avatar: 'Hero.png',
        creatorNotes: 'Updated notes v3',
        depthPrompt: { prompt: 'Stay in character', depth: 3, role: 'system' },
        confirm: true,
    });
    assert.equal(upd.ok, true);
    assert.equal(charObj.creatorcomment, 'Updated notes v3');
    assert.equal(charObj.creator_notes, 'Updated notes v3');
    assert.equal(charObj.data.creator_notes, 'Updated notes v3');
    assert.equal(charObj.data.extensions.depth_prompt.prompt, 'Stay in character');

    const insp = new StInspectionPlane({ baseUrl: 'http://127.0.0.1:8000', configPath: tmp, mcpRoot: tmp, projectRoot: tmp, stRoot: tmp }, fakeHttp);
    const listed = await insp.listCharacters();
    assert.equal(listed.count, 1);
    const serialized = JSON.stringify(listed);
    assert.ok(serialized.length < 2000, `listCharacters must stay compact, got ${serialized.length} bytes`);
    assert.equal(listed.characters[0].avatar, 'Hero.png');
    assert.equal(listed.characters[0].name, 'Hero');
    assert.equal(listed.characters[0].worldbook, 'HeroLore');
    assert.equal(listed.characters[0].description, undefined);
    assert.equal(listed.characters[0].json_data, undefined);

    const chats = await insp.listCharacterChats({ avatar: 'Hero.png' });
    assert.equal(chats.count, 0);
    assert.deepEqual(chats.chats, []);
});
