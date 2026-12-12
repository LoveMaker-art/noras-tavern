import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

import { StCharacterWorldbookPlane } from '../dist/st/character-worldbook-plane.js';
import { parseCardForPreflight } from '../dist/st/card-preflight.js';
import { StPresetsRegexQrPlane } from '../dist/st/presets-regex-qr-plane.js';
import { VanillaStControlPlane } from '../dist/st/vanilla-control-plane.js';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const mcpRoot = fileURLToPath(new URL('..', import.meta.url));

function crc32(buffer) {
    let c = 0xffffffff;
    for (let i = 0; i < buffer.length; i += 1) {
        c ^= buffer[i];
        for (let k = 0; k < 8; k += 1) {
            c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
        }
    }
    return (c ^ 0xffffffff) >>> 0;
}

/**
 * Minimal deterministic ZIP builder for unit tests (supports stored & deflated entries,
 * arbitrary entry names for zip-slip testing, and optional SFX prefix).
 */
function buildTestZip(entries, options = {}) {
    const localParts = [];
    const centralParts = [];
    const prefix = options.prefix ? Buffer.from(options.prefix) : Buffer.alloc(0);
    let offset = prefix.length;

    for (const entry of entries) {
        const nameBuf = Buffer.from(entry.name, 'utf8');
        const rawData = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(String(entry.data), 'utf8');
        const compress = entry.compress === true;
        const payload = compress ? zlib.deflateRawSync(rawData) : rawData;
        const method = compress ? 8 : 0;
        const crc = crc32(rawData);
        const declaredUncompressedSize = entry.declaredUncompressedSize ?? rawData.length;

        const localHeader = Buffer.alloc(30);
        localHeader.writeUInt32LE(0x04034b50, 0);
        localHeader.writeUInt16LE(20, 4);
        localHeader.writeUInt16LE(0, 6);
        localHeader.writeUInt16LE(method, 8);
        localHeader.writeUInt16LE(0, 10);
        localHeader.writeUInt16LE(0, 12);
        localHeader.writeUInt32LE(crc, 14);
        localHeader.writeUInt32LE(payload.length, 18);
        localHeader.writeUInt32LE(declaredUncompressedSize, 22);
        localHeader.writeUInt16LE(nameBuf.length, 26);
        localHeader.writeUInt16LE(0, 28);

        localParts.push(localHeader, nameBuf, payload);

        const centralHeader = Buffer.alloc(46);
        centralHeader.writeUInt32LE(0x02014b50, 0);
        centralHeader.writeUInt16LE(20, 4);
        centralHeader.writeUInt16LE(20, 6);
        centralHeader.writeUInt16LE(0, 8);
        centralHeader.writeUInt16LE(method, 10);
        centralHeader.writeUInt16LE(0, 12);
        centralHeader.writeUInt16LE(0, 14);
        centralHeader.writeUInt32LE(crc, 16);
        centralHeader.writeUInt32LE(payload.length, 20);
        centralHeader.writeUInt32LE(declaredUncompressedSize, 24);
        centralHeader.writeUInt16LE(nameBuf.length, 28);
        centralHeader.writeUInt16LE(0, 30);
        centralHeader.writeUInt16LE(0, 32);
        centralHeader.writeUInt16LE(0, 34);
        centralHeader.writeUInt16LE(0, 36);
        centralHeader.writeUInt32LE(0, 38);
        centralHeader.writeUInt32LE(offset, 42);

        centralParts.push(centralHeader, nameBuf);
        offset += localHeader.length + nameBuf.length + payload.length;
    }

    const centralDir = Buffer.concat(centralParts);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(0, 4);
    eocd.writeUInt16LE(0, 6);
    eocd.writeUInt16LE(entries.length, 8);
    eocd.writeUInt16LE(entries.length, 10);
    eocd.writeUInt32LE(centralDir.length, 12);
    eocd.writeUInt32LE(offset, 16);
    eocd.writeUInt16LE(0, 20);

    return Buffer.concat([prefix, ...localParts, centralDir, eocd]);
}

function createMinimalPngBuffer() {
    // Valid 8-byte PNG signature + IHDR + IEND for avatar upload validation
    return Buffer.from([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
        0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
        0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
        0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89,
        0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
    ]);
}

test('Domain 1: worldbook settings_get/settings_update (engine params, charLore, chat_metadata.world_info) & manage (rename/duplicate/export)', async t => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-w2b-wb-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const userDataRoot = path.join(root, 'vanilla-st', 'default-user');
    const uploadRoot = path.join(root, 'imports');
    const aliceChatsDir = path.join(userDataRoot, 'chats', 'Alice');
    await fs.mkdir(aliceChatsDir, { recursive: true });
    await fs.mkdir(uploadRoot, { recursive: true });

    const chatFile = path.join(aliceChatsDir, 'Session1.jsonl');
    const initialChatLines = [
        JSON.stringify({ user_name: 'You', character_name: 'Alice', chat_metadata: { note_prompt: 'Keep tone calm', world_info: '' } }),
        JSON.stringify({ name: 'Alice', is_user: false, mes: 'Welcome to the castle.' }),
    ];
    await fs.writeFile(chatFile, `${initialChatLines.join('\n')}\n`, 'utf8');

    const worldbooks = new Map([
        ['Realm', { entries: { '0': { uid: 0, key: ['castle'], content: 'Ancient citadel', disable: false } } }],
        ['Arcane', { entries: { '0': { uid: 0, key: ['mana'], content: 'Leyline magic', disable: false } } }],
    ]);

    let settings = {
        main_api: 'openai',
        oai_settings: { custom_url: 'https://keep.example/v1' },
        world_info_settings: {
            world_info: {
                globalSelect: ['Realm'],
                charLore: [{ name: 'Alice', extraBooks: ['Realm'] }],
            },
            world_info_depth: 2,
            world_info_budget: 25,
            world_info_budget_cap: 0,
            world_info_recursive: false,
            world_info_max_recursion_steps: 0,
            world_info_min_activations: 0,
            world_info_min_activations_depth_max: 0,
            world_info_case_sensitive: false,
            world_info_match_whole_words: true,
            world_info_include_names: true,
            world_info_overflow_alert: false,
            world_info_use_group_scoring: false,
            world_info_character_strategy: 1,
        },
    };

    const http = {
        async get(route) { throw new Error(`Unexpected GET ${route}`); },
        async download(route) { throw new Error(`Unexpected download ${route}`); },
        async post(route, body) {
            if (route === '/api/settings/get') return { settings: JSON.stringify(settings) };
            if (route === '/api/settings/save') { settings = structuredClone(body); return { result: 'ok' }; }
            if (route === '/api/worldinfo/list') return [...worldbooks.keys()].map(name => ({ file_id: name, name }));
            if (route === '/api/worldinfo/get') return worldbooks.get(body.name) || null;
            if (route === '/api/worldinfo/edit') { worldbooks.set(body.name, structuredClone(body.data)); return { ok: true }; }
            if (route === '/api/worldinfo/delete') { worldbooks.delete(body.name); return { ok: true, text: 'OK' }; }
            throw new Error(`Unexpected POST ${route}`);
        },
    };

    const plane = new StCharacterWorldbookPlane({ stateRoot: root, userDataRoot, uploadRoot }, http);

    // 1. settings_get reads all engine params, charLore, and chat_metadata.world_info
    const before = await plane.getWorldbookSettings({ avatar: 'Alice.png', chatFile: 'Session1.jsonl' });
    assert.equal(before.ok, true);
    assert.equal(before.readOnly, true);
    assert.equal(before.engineSettings.world_info_depth, 2);
    assert.equal(before.engineSettings.world_info_budget, 25);
    assert.deepEqual(before.characterExtraBooks, ['Realm']);
    assert.equal(before.chatWorldbook, '');

    // 2. settings_update requires confirm: true
    await assert.rejects(
        plane.updateWorldbookSettings({ world_info_depth: 5 }),
        { code: 'CONFIRMATION_REQUIRED' },
    );

    // 3. settings_update updates engine fields, charLore, and chat_metadata.world_info with pre-edit snapshot & readback
    const updated = await plane.updateWorldbookSettings({
        world_info_depth: 6,
        world_info_budget: 35,
        world_info_budget_cap: 2048,
        world_info_recursive: true,
        world_info_max_recursion_steps: 3,
        world_info_min_activations: 1,
        world_info_min_activations_depth_max: 8,
        world_info_case_sensitive: true,
        world_info_match_whole_words: false,
        world_info_include_names: false,
        world_info_overflow_alert: true,
        world_info_insertion_strategy: 2,
        world_info_use_group_scoring: true,
        charLore: { avatar: 'Alice.png', extraBooks: ['Realm', 'Arcane'] },
        chatWorldbook: { avatar: 'Alice.png', chatFile: 'Session1.jsonl', book: 'Arcane' },
        confirm: true,
    });
    assert.equal(updated.ok, true);
    assert.equal(updated.verified, true);
    assert.equal(updated.reloadRequired, true);
    assert.equal(settings.world_info_settings.world_info_depth, 6);
    assert.equal(settings.world_info_settings.world_info_budget_cap, 2048);
    assert.equal(settings.world_info_settings.world_info_recursive, true);
    assert.equal(settings.world_info_settings.world_info_max_recursion_steps, 3);
    assert.equal(settings.world_info_settings.world_info_character_strategy, 2);
    assert.deepEqual(settings.world_info_settings.world_info.charLore, [{ name: 'Alice', extraBooks: ['Realm', 'Arcane'] }]);
    assert.ok(updated.preEditSnapshot?.path);
    const snapText = await fs.readFile(updated.preEditSnapshot.path, 'utf8');
    assert.match(snapText, /"world_info_depth": 2/);

    // Verify chat header updated without altering message line 1
    const chatAfter = (await fs.readFile(chatFile, 'utf8')).trim().split('\n');
    assert.equal(chatAfter.length, 2);
    assert.equal(JSON.parse(chatAfter[0]).chat_metadata.world_info, 'Arcane');
    assert.equal(JSON.parse(chatAfter[0]).chat_metadata.note_prompt, 'Keep tone calm');
    assert.equal(JSON.parse(chatAfter[1]).mes, 'Welcome to the castle.');

    // 4. st.worldbook.manage: duplicate, export (to uploadRoot/exports/), rename (updates references)
    await assert.rejects(
        plane.manageWorldbook({ action: 'duplicate', book: 'Realm', newName: 'Realm Copy' }),
        { code: 'CONFIRMATION_REQUIRED' },
    );

    const dup = await plane.manageWorldbook({ action: 'duplicate', book: 'Realm', newName: 'Realm Copy', confirm: true });
    assert.equal(dup.ok, true);
    assert.equal(dup.book, 'Realm Copy');
    assert.equal(worldbooks.has('Realm Copy'), true);
    assert.equal(worldbooks.has('Realm'), true);

    const exported = await plane.manageWorldbook({ action: 'export', book: 'Realm', fileName: 'realm-backup', confirm: true });
    assert.equal(exported.ok, true);
    assert.equal(exported.reloadRequired, false);
    assert.ok(exported.exportPath.startsWith(path.join(uploadRoot, 'exports')));
    const exportedJson = JSON.parse(await fs.readFile(exported.exportPath, 'utf8'));
    assert.equal(exportedJson.entries['0'].content, 'Ancient citadel');

    const renamed = await plane.manageWorldbook({ action: 'rename', book: 'Realm', newName: 'Empire', confirm: true });
    assert.equal(renamed.ok, true);
    assert.equal(renamed.previousBook, 'Realm');
    assert.equal(renamed.book, 'Empire');
    assert.equal(worldbooks.has('Realm'), false);
    assert.equal(worldbooks.has('Empire'), true);
    assert.deepEqual(settings.world_info_settings.world_info.globalSelect, ['Empire']);
    assert.deepEqual(settings.world_info_settings.world_info.charLore, [{ name: 'Alice', extraBooks: ['Empire', 'Arcane'] }]);
    assert.ok(renamed.preEditSnapshot?.path);
});

test('Domain 2: st.tag.list & st.tag.manage (create/update/folder_type/assign/unassign/favorite/cascade delete)', async t => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-w2b-tags-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const userDataRoot = path.join(root, 'vanilla-st', 'default-user');
    const uploadRoot = path.join(root, 'imports');
    await fs.mkdir(userDataRoot, { recursive: true });
    await fs.mkdir(uploadRoot, { recursive: true });

    const characters = new Map([
        ['Alice.png', { avatar: 'Alice.png', name: 'Alice', fav: false, data: { name: 'Alice', extensions: { fav: false } } }],
    ]);
    let settings = {
        tags: [],
        tag_map: {},
        oai_settings: { custom_url: 'https://keep.example/v1' },
    };

    const http = {
        async get(route) { throw new Error(`Unexpected GET ${route}`); },
        async download(route) { throw new Error(`Unexpected download ${route}`); },
        async post(route, body) {
            if (route === '/api/settings/get') return { settings: JSON.stringify(settings) };
            if (route === '/api/settings/save') { settings = structuredClone(body); return { result: 'ok' }; }
            if (route === '/api/characters/get') return characters.get(body.avatar_url) || null;
            if (route === '/api/characters/merge-attributes') {
                const cur = characters.get(body.avatar);
                characters.set(body.avatar, {
                    ...cur,
                    ...body,
                    data: {
                        ...(cur.data || {}),
                        ...(body.data || {}),
                        extensions: { ...((cur.data && cur.data.extensions) || {}), ...((body.data && body.data.extensions) || {}) },
                    },
                });
                return { ok: true, text: 'OK' };
            }
            throw new Error(`Unexpected POST ${route}`);
        },
    };

    const plane = new StCharacterWorldbookPlane({ stateRoot: root, userDataRoot, uploadRoot }, http);

    // Requires confirm
    await assert.rejects(
        plane.manageTag({ action: 'create', name: 'Fantasy' }),
        { code: 'CONFIRMATION_REQUIRED' },
    );

    // Create tag with color & folder_type
    const created = await plane.manageTag({
        action: 'create',
        name: 'Fantasy',
        color: '#2e7d32',
        color2: '#ffffff',
        folderType: 'OPEN',
        confirm: true,
    });
    assert.equal(created.ok, true);
    assert.equal(created.tag.name, 'Fantasy');
    assert.equal(created.tag.folder_type, 'OPEN');
    assert.ok(created.preEditSnapshot?.path);
    const tagId = created.tag.id;

    // Update tag (rename, color, folderType)
    const updated = await plane.manageTag({
        action: 'update',
        id: tagId,
        newName: 'High Fantasy',
        color: '#1565c0',
        folderType: 'CLOSED',
        confirm: true,
    });
    assert.equal(updated.tag.name, 'High Fantasy');
    assert.equal(updated.tag.color, '#1565c0');
    assert.equal(updated.tag.folder_type, 'CLOSED');

    // Assign tag to character and toggle fav
    const assigned = await plane.manageTag({
        action: 'assign',
        id: tagId,
        avatar: 'Alice.png',
        fav: true,
        confirm: true,
    });
    assert.equal(assigned.ok, true);
    assert.deepEqual(settings.tag_map['Alice.png'], [tagId]);
    assert.equal(characters.get('Alice.png').fav, true);

    // List tags with avatar detail
    const listed = await plane.listTags({ avatar: 'Alice.png' });
    assert.equal(listed.ok, true);
    assert.equal(listed.readOnly, true);
    assert.equal(listed.tagCount, 1);
    assert.deepEqual(listed.assignedTagIds, [tagId]);
    assert.equal(listed.fav, true);

    // Delete tag cascades cleanup in tag_map
    const deleted = await plane.manageTag({ action: 'delete', id: tagId, confirm: true });
    assert.equal(deleted.ok, true);
    assert.equal(deleted.deleted, true);
    assert.equal(deleted.removedFromEntities, 1);
    assert.equal(settings.tags.length, 0);
    assert.deepEqual(settings.tag_map['Alice.png'], []);

    // Standalone set_favorite toggle off
    const unfav = await plane.manageTag({ action: 'set_favorite', avatar: 'Alice.png', fav: false, confirm: true });
    assert.equal(unfav.ok, true);
    assert.equal(unfav.fav, false);
    assert.equal(characters.get('Alice.png').fav, false);
});

test('Domain 3a: st.character.manage (create, rename, duplicate, edit_avatar, favorite) enforces confirm, image bounds & snapshots', async t => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-w2b-char-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const userDataRoot = path.join(root, 'vanilla-st', 'default-user');
    const uploadRoot = path.join(root, 'imports');
    await fs.mkdir(userDataRoot, { recursive: true });
    await fs.mkdir(uploadRoot, { recursive: true });

    const avatarPath = path.join(uploadRoot, 'portrait.png');
    await fs.writeFile(avatarPath, createMinimalPngBuffer());
    const badTextPath = path.join(uploadRoot, 'not-an-image.png');
    await fs.writeFile(badTextPath, 'definitely not png bytes', 'utf8');

    const characters = new Map();
    let editAvatarCalls = 0;

    const http = {
        async get(route) { throw new Error(`Unexpected GET ${route}`); },
        async download(route) { throw new Error(`Unexpected download ${route}`); },
        async post(route, body) {
            if (route === '/api/characters/create') {
                const name = body instanceof FormData ? String(body.get('ch_name')) : String(body.ch_name);
                const desc = body instanceof FormData ? String(body.get('description') || '') : String(body.description || '');
                const fav = (body instanceof FormData ? body.get('fav') : body.fav) === 'true';
                const avatar = `${name}.png`;
                characters.set(avatar, {
                    avatar,
                    name,
                    description: desc,
                    fav,
                    data: { name, description: desc, extensions: { fav } },
                });
                return { ok: true, text: avatar };
            }
            if (route === '/api/characters/rename') {
                const old = characters.get(body.avatar_url);
                if (!old) throw new Error('missing');
                const newAvatar = `${body.new_name}.png`;
                characters.delete(body.avatar_url);
                characters.set(newAvatar, {
                    ...old,
                    avatar: newAvatar,
                    name: body.new_name,
                    data: { ...(old.data || {}), name: body.new_name },
                });
                return { avatar: newAvatar };
            }
            if (route === '/api/characters/duplicate') {
                const old = characters.get(body.avatar_url);
                if (!old) throw new Error('missing');
                const base = path.parse(body.avatar_url).name;
                const copyAvatar = `${base}_1.png`;
                characters.set(copyAvatar, { ...structuredClone(old), avatar: copyAvatar });
                return { path: copyAvatar };
            }
            if (route === '/api/characters/edit-avatar') {
                assert.ok(body instanceof FormData, '/api/characters/edit-avatar must receive FormData');
                assert.ok(body.get('avatar'), 'avatar file must be attached');
                const targetAvatar = String(body.get('avatar_url'));
                if (!characters.has(targetAvatar)) throw new Error('missing');
                editAvatarCalls += 1;
                return { ok: true, text: 'OK' };
            }
            if (route === '/api/characters/merge-attributes') {
                const cur = characters.get(body.avatar);
                characters.set(body.avatar, {
                    ...cur,
                    ...body,
                    data: {
                        ...(cur.data || {}),
                        ...(body.data || {}),
                        extensions: { ...((cur.data && cur.data.extensions) || {}), ...((body.data && body.data.extensions) || {}) },
                    },
                });
                return { ok: true, text: 'OK' };
            }
            if (route === '/api/characters/get') return characters.get(body.avatar_url) || null;
            if (route === '/api/characters/all') return [...characters.values()];
            throw new Error(`Unexpected POST ${route}`);
        },
    };

    const plane = new StCharacterWorldbookPlane({ stateRoot: root, userDataRoot, uploadRoot }, http);

    // Requires confirm
    await assert.rejects(
        plane.manageCharacter({ action: 'create', name: 'Lyra' }),
        { code: 'CONFIRMATION_REQUIRED' },
    );

    // Create minimal character
    const created = await plane.manageCharacter({
        action: 'create',
        name: 'Lyra',
        description: 'Star navigator',
        fav: true,
        confirm: true,
    });
    assert.equal(created.ok, true);
    assert.equal(created.avatar, 'Lyra.png');
    assert.equal(characters.get('Lyra.png').fav, true);

    // Edit avatar rejects invalid image magic bytes & path traversal
    await assert.rejects(
        plane.manageCharacter({ action: 'edit_avatar', avatar: 'Lyra.png', avatarFilePath: badTextPath, confirm: true }),
        { code: 'NORA_AVATAR_INVALID' },
    );
    await assert.rejects(
        plane.manageCharacter({ action: 'edit_avatar', avatar: 'Lyra.png', avatarFilePath: '../secrets.json', confirm: true }),
        { code: 'NORA_CREDENTIAL_ACCESS_DENIED' },
    );

    // Edit avatar succeeds with valid PNG inside uploadRoot
    const editedAvatar = await plane.manageCharacter({
        action: 'edit_avatar',
        avatar: 'Lyra.png',
        avatarFilePath: avatarPath,
        confirm: true,
    });
    assert.equal(editedAvatar.ok, true);
    assert.equal(editAvatarCalls, 1);
    assert.ok(editedAvatar.preEditSnapshot?.path);

    // Duplicate
    const dup = await plane.manageCharacter({ action: 'duplicate', avatar: 'Lyra.png', confirm: true });
    assert.equal(dup.ok, true);
    assert.equal(dup.avatar, 'Lyra_1.png');
    assert.equal(characters.has('Lyra_1.png'), true);

    // Rename
    const renamed = await plane.manageCharacter({ action: 'rename', avatar: 'Lyra_1.png', newName: 'LyraPrime', confirm: true });
    assert.equal(renamed.ok, true);
    assert.equal(renamed.previousAvatar, 'Lyra_1.png');
    assert.equal(renamed.avatar, 'LyraPrime.png');
    assert.equal(characters.has('LyraPrime.png'), true);
    assert.equal(characters.has('Lyra_1.png'), false);

    // Favorite toggle
    const favOff = await plane.manageCharacter({ action: 'favorite', avatar: 'LyraPrime.png', fav: false, confirm: true });
    assert.equal(favOff.ok, true);
    assert.equal(favOff.fav, false);
    assert.equal(characters.get('LyraPrime.png').fav, false);
});

test('Domain 3b: card-preflight supports .charx, .yaml/.yml, .byaf read-only and hard-blocks zip-slip and zip-bomb', async t => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-w2b-preflight-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));

    // 1. Valid .charx (deflated card.json inside ZIP with SFX prefix)
    const charxCard = {
        spec: 'chara_card_v3',
        spec_version: '3.0',
        data: {
            name: 'CharX Hero',
            description: 'Uses <% if (true) { %>EJS<% } %> and [InitVar]',
            character_book: { entries: [{ keys: ['lore'], content: 'entry 1' }] },
            extensions: { regex_scripts: [{ id: '1', scriptName: 'r1', findRegex: '/a/', replaceString: 'b' }] },
        },
    };
    const charxPath = path.join(root, 'hero.charx');
    await fs.writeFile(
        charxPath,
        buildTestZip(
            [
                { name: 'card.json', data: JSON.stringify(charxCard), compress: true },
                { name: 'assets/icon/main.png', data: createMinimalPngBuffer(), compress: false },
            ],
            { prefix: Buffer.from('SFX-HEADER') },
        ),
    );
    const charxSummary = await parseCardForPreflight(charxPath);
    assert.equal(charxSummary.format, 'charx');
    assert.equal(charxSummary.cardName, 'CharX Hero');
    assert.equal(charxSummary.hasWorldbook, true);
    assert.equal(charxSummary.worldbookEntryCount, 1);
    assert.equal(charxSummary.regexScriptCount, 1);
    assert.ok(charxSummary.dependencies.some(d => d.id === 'ST-Prompt-Template'));
    assert.ok(charxSummary.dependencies.some(d => d.id === 'JS-Slash-Runner'));

    // 2. Zip-slip inside .charx must be hard-rejected
    const zipSlipPath = path.join(root, 'evil-slip.charx');
    await fs.writeFile(
        zipSlipPath,
        buildTestZip([
            { name: 'card.json', data: JSON.stringify(charxCard) },
            { name: '../../etc/passwd', data: 'hack' },
        ]),
    );
    await assert.rejects(
        parseCardForPreflight(zipSlipPath),
        { code: 'NORA_CARD_ZIP_SLIP_DENIED' },
    );

    // 3. Zip-bomb (declared or actual oversized decompression) must be hard-rejected
    const zipBombPath = path.join(root, 'evil-bomb.charx');
    await fs.writeFile(
        zipBombPath,
        buildTestZip([
            { name: 'card.json', data: '{"spec":"chara_card_v3","data":{"name":"Bomb"}}', declaredUncompressedSize: 200 * 1024 * 1024 },
        ]),
    );
    await assert.rejects(
        parseCardForPreflight(zipBombPath),
        { code: 'NORA_CARD_ZIP_BOMB_DENIED' },
    );

    // 4. Valid .yaml / .yml card
    const yamlPath = path.join(root, 'sage.yaml');
    await fs.writeFile(
        yamlPath,
        [
            'name: Sage',
            'context: Ancient scholar using stat_data.hp',
            'greeting: Greetings, traveler.',
        ].join('\n'),
        'utf8',
    );
    const yamlSummary = await parseCardForPreflight(yamlPath);
    assert.equal(yamlSummary.format, 'yaml');
    assert.equal(yamlSummary.cardName, 'Sage');
    assert.ok(yamlSummary.dependencies.some(d => d.id === 'JS-Slash-Runner'));

    // 5. Valid .byaf archive
    const byafPath = path.join(root, 'companion.byaf');
    await fs.writeFile(
        byafPath,
        buildTestZip([
            {
                name: 'manifest.json',
                data: JSON.stringify({
                    characters: ['characters/main.json'],
                    scenarios: ['scenarios/intro.json'],
                    author: { name: 'Author' },
                }),
                compress: true,
            },
            {
                name: 'characters/main.json',
                data: JSON.stringify({
                    name: 'Byaf Companion',
                    persona: 'Gentle guide',
                    loreItems: [{ key: 'star', value: 'Star lore' }, { key: 'moon', value: 'Moon lore' }],
                }),
                compress: true,
            },
            {
                name: 'scenarios/intro.json',
                data: JSON.stringify({
                    narrative: 'Under a starry sky',
                    firstMessages: [{ text: 'Hello {user}!' }],
                }),
                compress: true,
            },
        ]),
    );
    const byafSummary = await parseCardForPreflight(byafPath);
    assert.equal(byafSummary.format, 'byaf');
    assert.equal(byafSummary.cardName, 'Byaf Companion');
    assert.equal(byafSummary.hasWorldbook, true);
    assert.equal(byafSummary.worldbookEntryCount, 2);

    // Zero extra files written inside root during preflight
    const filesAfter = (await fs.readdir(root)).sort();
    assert.deepEqual(filesAfter, ['companion.byaf', 'evil-bomb.charx', 'evil-slip.charx', 'hero.charx', 'sage.yaml']);
});

test('Domain 4: st.preset.manage (restore/export) & reasoning_effort / show_thoughts / custom_prompt_post_processing in preset.save & preset.apply', async t => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-w2b-preset-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const userDataRoot = path.join(root, 'vanilla-st', 'default-user');
    const uploadRoot = path.join(root, 'imports');
    const oaiDir = path.join(userDataRoot, 'OpenAI Settings');
    await fs.mkdir(oaiDir, { recursive: true });
    await fs.mkdir(uploadRoot, { recursive: true });

    await fs.writeFile(
        path.join(oaiDir, 'Default.json'),
        JSON.stringify({
            temperature: 1.5,
            reasoning_effort: 'low',
            show_thoughts: false,
            custom_prompt_post_processing: 'merge',
            stream_openai: false,
            secret_token_leak: 'sk-should-be-stripped-on-export',
        }),
        'utf8',
    );

    let settings = {
        oai_settings: {
            preset_settings_openai: 'Default',
            custom_url: 'https://keep.example/v1',
            temp_openai: 1.5,
            reasoning_effort: 'low',
            show_thoughts: false,
            custom_prompt_post_processing: 'merge',
            stream_openai: false,
        },
    };

    const http = {
        async get(route) { throw new Error(`Unexpected GET ${route}`); },
        async download(route) { throw new Error(`Unexpected download ${route}`); },
        async post(route, body) {
            if (route === '/api/settings/get') {
                return { settings: JSON.stringify(settings), openai_setting_names: ['Default'] };
            }
            if (route === '/api/settings/save') {
                settings = structuredClone(body);
                return { result: 'ok' };
            }
            if (route === '/api/presets/restore') {
                if (body.name === 'Default' && body.apiId === 'openai') {
                    return {
                        isDefault: true,
                        preset: {
                            temperature: 1.0,
                            reasoning_effort: 'auto',
                            show_thoughts: true,
                            custom_prompt_post_processing: '',
                            stream_openai: true,
                        },
                    };
                }
                return { isDefault: false, preset: {} };
            }
            if (route === '/api/presets/save') {
                await fs.writeFile(path.join(oaiDir, `${body.name}.json`), JSON.stringify(body.preset, null, 2), 'utf8');
                return { name: body.name };
            }
            throw new Error(`Unexpected POST ${route}`);
        },
    };

    const presetsPlane = new StPresetsRegexQrPlane({ stateRoot: root, userDataRoot, uploadRoot }, http);
    const vanillaPlane = new VanillaStControlPlane({ stateRoot: root, stRoot: root, userDataRoot, uploadRoot, gitTimeoutMs: 60000 }, http);

    // 1. Export strips sensitive fields and writes into uploadRoot/exports/
    const exported = await presetsPlane.managePreset({
        action: 'export',
        apiId: 'openai',
        name: 'Default',
        fileName: 'default-export',
        confirm: true,
    });
    assert.equal(exported.ok, true);
    assert.equal(exported.reloadRequired, false);
    assert.ok(exported.exportPath.startsWith(path.join(uploadRoot, 'exports')));
    const exportText = await fs.readFile(exported.exportPath, 'utf8');
    assert.ok(!exportText.includes('sk-should-be-stripped-on-export'));

    // 2. Restore via /api/presets/restore -> snapshot -> /api/presets/save + optional selectActive
    await assert.rejects(
        presetsPlane.managePreset({ action: 'restore', apiId: 'openai', name: 'Default' }),
        { code: 'CONFIRMATION_REQUIRED' },
    );
    const restored = await presetsPlane.managePreset({
        action: 'restore',
        apiId: 'openai',
        name: 'Default',
        selectActive: true,
        confirm: true,
    });
    assert.equal(restored.ok, true);
    assert.equal(restored.restored, true);
    assert.equal(restored.selectedActive, true);
    assert.ok(restored.preEditSnapshot?.path);
    assert.equal(settings.oai_settings.temp_openai, 1.0);
    assert.equal(settings.oai_settings.reasoning_effort, 'auto');
    assert.equal(settings.oai_settings.show_thoughts, true);
    assert.equal(settings.oai_settings.custom_prompt_post_processing, '');
    assert.equal(settings.oai_settings.stream_openai, true);

    // 3. st.preset.save supports reasoning_effort, show_thoughts, custom_prompt_post_processing, stream_openai
    const saved = await presetsPlane.savePreset({
        name: 'Default',
        apiId: 'openai',
        sampling: {
            reasoning_effort: 'high',
            show_thoughts: true,
            custom_prompt_post_processing: 'semi',
            stream_openai: true,
        },
        selectActive: true,
        confirm: true,
    });
    assert.equal(saved.ok, true);
    assert.equal(settings.oai_settings.reasoning_effort, 'high');
    assert.equal(settings.oai_settings.show_thoughts, true);
    assert.equal(settings.oai_settings.custom_prompt_post_processing, 'semi');
    assert.equal(settings.oai_settings.stream_openai, true);

    // 4. st.preset.apply supports reasoningEffort, showThoughts, customPromptPostProcessing, stream
    const applied = await vanillaPlane.applyPreset({
        presetName: 'Default',
        reasoningEffort: 'medium',
        showThoughts: false,
        customPromptPostProcessing: 'strict',
        stream: false,
        confirm: true,
    });
    assert.equal(applied.ok, true);
    assert.equal(settings.oai_settings.reasoning_effort, 'medium');
    assert.equal(settings.oai_settings.show_thoughts, false);
    assert.equal(settings.oai_settings.custom_prompt_post_processing, 'strict');
    assert.equal(settings.oai_settings.stream_openai, false);
    assert.equal(settings.oai_settings.custom_url, 'https://keep.example/v1');
});

test('Domain 5: st.theme.manage (list/save/delete/apply with sensitive-key & CSS guards) & high-frequency power_user UX toggles', async t => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-w2b-theme-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const userDataRoot = path.join(root, 'vanilla-st', 'default-user');
    const uploadRoot = path.join(root, 'imports');
    const themesDir = path.join(userDataRoot, 'themes');
    await fs.mkdir(themesDir, { recursive: true });
    await fs.mkdir(uploadRoot, { recursive: true });

    await fs.writeFile(
        path.join(themesDir, 'Nora Mobile Comfort.json'),
        JSON.stringify({ name: 'Nora Mobile Comfort', font_scale: 1.1, chat_width: 96 }),
        'utf8',
    );

    let settings = {
        oai_settings: { custom_url: 'https://keep.example/v1' },
        power_user: {
            theme: 'Nora Mobile Comfort',
            font_scale: 1.1,
            waifuMode: false,
            auto_scroll_chat_to_bottom: true,
            timestamps_enabled: true,
            timer_enabled: true,
            message_token_count_enabled: false,
            noShadows: false,
            reduced_motion: false,
            compact_input_area: true,
            hotswap_enabled: true,
            send_on_enter: 0,
            custom_css: '',
        },
    };

    const http = {
        async get(route) { throw new Error(`Unexpected GET ${route}`); },
        async post(route, body) {
            if (route === '/api/settings/get') return { settings: JSON.stringify(settings) };
            if (route === '/api/settings/save') { settings = structuredClone(body); return { result: 'ok' }; }
            if (route === '/api/themes/save') {
                await fs.writeFile(path.join(themesDir, `${body.name}.json`), JSON.stringify(body, null, 2), 'utf8');
                return { ok: true, text: 'Theme saved' };
            }
            if (route === '/api/themes/delete') {
                await fs.unlink(path.join(themesDir, `${body.name}.json`));
                return { ok: true, text: 'Theme deleted' };
            }
            throw new Error(`Unexpected POST ${route}`);
        },
    };

    const plane = new VanillaStControlPlane({ stateRoot: root, stRoot: root, userDataRoot, uploadRoot, gitTimeoutMs: 60000 }, http);

    // 1. list themes is read-only (no confirm needed)
    const listed = await plane.manageTheme({ action: 'list' });
    assert.equal(listed.ok, true);
    assert.equal(listed.readOnly, true);
    assert.equal(listed.activeTheme, 'Nora Mobile Comfort');
    assert.deepEqual(listed.themes, ['Nora Mobile Comfort']);

    // 2. save theme rejects missing confirm, sensitive keys, and unsafe CSS
    await assert.rejects(
        plane.manageTheme({ action: 'save', name: 'Midnight', theme: { font_scale: 1.2 } }),
        { code: 'CONFIRMATION_REQUIRED' },
    );
    await assert.rejects(
        plane.manageTheme({ action: 'save', name: 'LeakTheme', theme: { api_key: 'sk-123456' }, confirm: true }),
        { code: 'NORA_SENSITIVE_FIELD_DENIED' },
    );
    await assert.rejects(
        plane.manageTheme({ action: 'save', name: 'EvilCss', theme: { custom_css: '@import "https://evil.example/x.css";' }, confirm: true }),
        { code: 'NORA_CSS_UNSAFE' },
    );

    // 3. save valid theme with safe font CSS & apply it
    const savedTheme = await plane.manageTheme({
        action: 'save',
        name: 'Warm Paper',
        theme: {
            font_scale: 1.2,
            chat_width: 94,
            main_text_color: 'rgba(235, 230, 220, 1)',
            custom_css: 'body, #chat { font-family: "Noto Serif SC", Georgia, serif; }',
        },
        apply: true,
        confirm: true,
    });
    assert.equal(savedTheme.ok, true);
    assert.equal(savedTheme.applied, true);
    assert.equal(settings.power_user.theme, 'Warm Paper');
    assert.ok(savedTheme.preEditSnapshot?.path);

    // 4. apply switches back to Nora Mobile Comfort
    const applied = await plane.manageTheme({ action: 'apply', name: 'Nora Mobile Comfort', confirm: true });
    assert.equal(applied.ok, true);
    assert.equal(settings.power_user.theme, 'Nora Mobile Comfort');

    // 5. delete removes Warm Paper with pre-edit snapshot & readback
    const deleted = await plane.manageTheme({ action: 'delete', name: 'Warm Paper', confirm: true });
    assert.equal(deleted.ok, true);
    assert.equal(deleted.deleted, true);
    assert.ok(deleted.preEditSnapshot?.path);
    const existsAfter = await fs.access(path.join(themesDir, 'Warm Paper.json')).then(() => true, () => false);
    assert.equal(existsAfter, false);

    // 6. st.appearance.update & st.appearance.get support all 10 high-frequency power_user UX switches + safe font CSS
    const uxUpdated = await plane.updateAppearance({
        waifuMode: true,
        autoScrollChatToBottom: false,
        timestampsEnabled: false,
        timerEnabled: false,
        messageTokenCountEnabled: true,
        noShadows: true,
        reducedMotion: true,
        compactInputArea: false,
        hotswapEnabled: false,
        sendOnEnter: -1,
        customCss: '@font-face { font-family: "LocalSans"; src: local("PingFang SC"); } body { font-family: "LocalSans", sans-serif; }',
        confirm: true,
    });
    assert.equal(uxUpdated.ok, true);
    assert.equal(settings.power_user.waifuMode, true);
    assert.equal(settings.power_user.auto_scroll_chat_to_bottom, false);
    assert.equal(settings.power_user.timestamps_enabled, false);
    assert.equal(settings.power_user.timer_enabled, false);
    assert.equal(settings.power_user.message_token_count_enabled, true);
    assert.equal(settings.power_user.noShadows, true);
    assert.equal(settings.power_user.reduced_motion, true);
    assert.equal(settings.power_user.compact_input_area, false);
    assert.equal(settings.power_user.hotswap_enabled, false);
    assert.equal(settings.power_user.send_on_enter, -1);

    const got = await plane.getAppearance({ full: true });
    assert.equal(got.appearance.waifuMode, true);
    assert.equal(got.appearance.auto_scroll_chat_to_bottom, false);
    assert.equal(got.appearance.timestamps_enabled, false);
    assert.equal(got.appearance.timer_enabled, false);
    assert.equal(got.appearance.message_token_count_enabled, true);
    assert.equal(got.appearance.reduced_motion, true);
    assert.equal(got.appearance.compact_input_area, false);
    assert.equal(got.appearance.hotswap_enabled, false);
    assert.equal(got.appearance.send_on_enter, -1);
    assert.equal(settings.oai_settings.custom_url, 'https://keep.example/v1');
});

test('Stdio MCP policy gate: read-only allows st.theme.manage(list) & blocks mutating actions; operator enforces confirm: true', async t => {
    const tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-w2b-stdio-')));
    t.after(() => fs.rm(tmp, { recursive: true, force: true }));

    const stRoot = path.join(tmp, 'st-app');
    const dataRoot = path.join(tmp, 'vanilla-st');
    const userDataRoot = path.join(dataRoot, 'default-user');
    const themesDir = path.join(userDataRoot, 'themes');
    await fs.mkdir(stRoot, { recursive: true });
    await fs.mkdir(themesDir, { recursive: true });
    await fs.writeFile(path.join(stRoot, 'package.json'), JSON.stringify({ name: 'sillytavern', version: '1.19.1' }), 'utf8');
    await fs.writeFile(path.join(tmp, 'config.yaml'), `dataRoot: ${dataRoot}\n`, 'utf8');
    await fs.writeFile(path.join(themesDir, 'Default.json'), JSON.stringify({ name: 'Default' }), 'utf8');

    const srv = http.createServer((req, res) => {
        if (req.url === '/version') {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ pkgVersion: '1.19.1' }));
            return;
        }
        if (req.url === '/csrf-token') {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ token: 'csrf-ok' }));
            return;
        }
        if (req.url === '/api/settings/get') {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ settings: JSON.stringify({ power_user: { theme: 'Default' } }) }));
            return;
        }
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'not found' }));
    });
    await new Promise(resolve => srv.listen(0, '127.0.0.1', resolve));
    t.after(() => srv.close());
    const { port } = srv.address();

    const startClient = async (mode) => {
        const transport = new StdioClientTransport({
            command: process.execPath,
            args: [path.join(mcpRoot, 'dist', 'server.js')],
            env: {
                PATH: process.env.PATH || '',
                ST_MCP_MODE: mode,
                ST_MCP_RUNTIME_MODE: 'vanilla-st',
                ST_MCP_STATE_ROOT: tmp,
                ST_MCP_ST_ROOT: stRoot,
                ST_MCP_NATIVE_DATA_ROOT: dataRoot,
                ST_MCP_USER_DATA_ROOT: userDataRoot,
                ST_MCP_CONFIG_PATH: path.join(tmp, 'config.yaml'),
                ST_MCP_BASE_URL: `http://127.0.0.1:${port}`,
            },
            stderr: 'pipe',
        });
        const client = new Client({ name: `st-w2b-${mode}`, version: '0.1.0' });
        await client.connect(transport);
        t.after(() => client.close().catch(() => {}));
        return client;
    };

    const roClient = await startClient('read-only');
    const listRes = await roClient.callTool({ name: 'st.theme.manage', arguments: { action: 'list' } });
    const listBody = JSON.parse(listRes.content[0].text);
    assert.equal(listBody.ok, true);
    assert.equal(listBody.readOnly, true);
    assert.deepEqual(listBody.themes, ['Default']);

    const roSaveRes = await roClient.callTool({
        name: 'st.theme.manage',
        arguments: { action: 'save', name: 'Blocked', theme: { font_scale: 1.1 }, confirm: true },
    });
    const roSaveBody = JSON.parse(roSaveRes.content[0].text);
    assert.equal(roSaveBody.ok, false);
    assert.equal(roSaveBody.code, 'NORA_READ_ONLY_DENIED');

    const opClient = await startClient('operator');
    for (const [toolName, args] of [
        ['st.worldbook.settings_update', { world_info_depth: 4 }],
        ['st.worldbook.manage', { action: 'duplicate', book: 'Realm', newName: 'Copy' }],
        ['st.tag.manage', { action: 'create', name: 'Test' }],
        ['st.character.manage', { action: 'create', name: 'Hero' }],
        ['st.preset.manage', { action: 'export', name: 'Default' }],
        ['st.theme.manage', { action: 'save', name: 'Theme1', theme: { font_scale: 1.1 } }],
    ]) {
        const res = await opClient.callTool({ name: toolName, arguments: args });
        const body = JSON.parse(res.content[0].text);
        assert.equal(body.ok, false, `${toolName} must fail without confirm: true`);
        assert.equal(body.code, 'CONFIRMATION_REQUIRED', `${toolName} must return CONFIRMATION_REQUIRED`);
    }
});
