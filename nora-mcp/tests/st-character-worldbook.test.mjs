import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { StCharacterWorldbookPlane } from '../dist/st/character-worldbook-plane.js';
import { StInspectionPlane } from '../dist/st/inspection-plane.js';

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

    // Traversal avatar blocked (confirm is optional in 3.0 operator mode)
    await assert.rejects(
        plane.updateCharacter({ avatar: '../secrets.json', description: 'Hack' }),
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
    assert.ok(exported.exportPath.startsWith(path.join(uploadRoot, 'exports')));
    assert.equal(exported.bytes, 8);
    assert.match(exported.sha256, /^[a-f0-9]{64}$/);

    // Delete defaults deleteChats=false (works without confirm in 3.0 operator mode)
    const deleted = await plane.deleteCharacter({ avatar: 'Alice.png' });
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

    // Global worldbook toggle writes ST 1.20.1 world_info_settings.world_info.globalSelect and preserves all engine fields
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

test('st.worldbook.create accepts book alias, matching name+book, and rejects conflicting or missing name/book with NORA_WORLDBOOK_INVALID', async t => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-wb-alias-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const uploadRoot = path.join(root, 'imports');
    await fs.mkdir(uploadRoot, { recursive: true });

    const mock = createMockEnv(t);
    const plane = new StCharacterWorldbookPlane(
        { stateRoot: root, userDataRoot: path.join(root, 'default-user'), uploadRoot },
        mock.http,
    );

    // 1. Only `book` provided -> succeeds
    const createdByBook = await plane.createWorldbook({ book: 'BookOnlyLore', confirm: true });
    assert.equal(createdByBook.ok, true);
    assert.equal(createdByBook.saved, true);
    assert.equal(createdByBook.verified, true);
    assert.equal(createdByBook.book, 'BookOnlyLore');
    assert.equal(mock.worldbooks.has('BookOnlyLore'), true);

    // 2. Both `name` and `book` provided and match after trim -> succeeds
    const createdByBoth = await plane.createWorldbook({
        name: '  SharedLore  ',
        book: 'SharedLore',
        confirm: true,
    });
    assert.equal(createdByBoth.ok, true);
    assert.equal(createdByBoth.saved, true);
    assert.equal(createdByBoth.book, 'SharedLore');
    assert.equal(mock.worldbooks.has('SharedLore'), true);

    // 3. Conflicting `name` and `book` -> NORA_WORLDBOOK_INVALID
    await assert.rejects(
        plane.createWorldbook({ name: 'AlphaBook', book: 'BetaBook', confirm: true }),
        { code: 'NORA_WORLDBOOK_INVALID' },
    );
    await assert.rejects(
        plane.createWorldbook({ name: '   ', book: 'GammaBook', confirm: true }),
        { code: 'NORA_WORLDBOOK_INVALID' },
    );

    // 4. Missing or blank `name` and `book` -> NORA_WORLDBOOK_INVALID
    await assert.rejects(
        plane.createWorldbook({ confirm: true }),
        { code: 'NORA_WORLDBOOK_INVALID' },
    );
    await assert.rejects(
        plane.createWorldbook({ name: '   ', book: '   ', confirm: true }),
        { code: 'NORA_WORLDBOOK_INVALID' },
    );

    // 5. server.ts schema exposes optional name & book on st.worldbook.manage and documents auto-placeholder avatar on st.user_persona.manage
    const serverSrc = await fs.readFile(new URL('../src/server.ts', import.meta.url), 'utf8');
    const manageWbBlock = serverSrc.match(/server\.tool\(\s*"st\.worldbook\.manage"[\s\S]*?\n\);/);
    assert.ok(manageWbBlock, 'st.worldbook.manage registration block must exist in server.ts');
    assert.match(manageWbBlock[0], /name:\s*z\.string\(\)\.min\(1\)\.max\(200\)\.optional\(\)/);
    assert.match(manageWbBlock[0], /book:\s*z\.string\(\)\.min\(1\)\.max\(200\)\.optional\(\)/);

    const personaBlock = serverSrc.match(/server\.tool\(\s*"st\.user_persona\.manage"[\s\S]*?\n\);/);
    assert.ok(personaBlock, 'st.user_persona.manage registration block must exist in server.ts');
    assert.match(personaBlock[0], /placeholder.*PNG|PNG.*placeholder/i);
});

test('ST 1.20.1 US-002: worldbook three-state characterFilter normalization, legacy 1.19 migration, partial-edit preservation, and entriesOnly inspection', async t => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-wb-filter-1201-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const uploadRoot = path.join(root, 'imports');
    await fs.mkdir(uploadRoot, { recursive: true });

    const mock = createMockEnv(t);
    const plane = new StCharacterWorldbookPlane(
        { stateRoot: root, userDataRoot: path.join(root, 'default-user'), uploadRoot },
        mock.http,
    );
    const insp = new StInspectionPlane(
        { baseUrl: 'http://127.0.0.1:8000', configPath: path.join(root, 'config.yaml'), mcpRoot: root, projectRoot: root, stRoot: root },
        mock.http,
    );

    // 1. Create worldbook with 1.20.1 three-state array (strips .png ONLY on character, preserves *.png on persona, deduplicates (type, name))
    const created = await plane.createWorldbook({
        name: 'FilterLore',
        entries: [
            {
                key: ['secret'],
                content: 'Only for detective persona and Alice.',
                characterFilter: [
                    { type: 'character', name: 'Alice.png', state: 'oneOf' },
                    { type: 'character', name: 'Alice', state: 'required' }, // duplicate (character, Alice) deduped
                    { type: 'persona', name: 'detective.png', state: 'required' },
                    { type: 'tag', name: 'tag-noir', state: 'excluded' },
                ],
            },
            {
                key: ['legacy-exclude'],
                content: 'Legacy 1.19 excluded filter',
                characterFilter: {
                    isExclude: true,
                    names: ['Bob.png'],
                    tags: ['tag-comedy'],
                },
            },
        ],
        confirm: true,
    });
    assert.equal(created.ok, true);
    const storedBook = mock.worldbooks.get('FilterLore');
    assert.deepEqual(storedBook.entries['0'].characterFilter, [
        { type: 'character', name: 'Alice', state: 'oneOf' },
        { type: 'persona', name: 'detective.png', state: 'required' },
        { type: 'tag', name: 'tag-noir', state: 'excluded' },
    ]);
    assert.deepEqual(storedBook.entries['1'].characterFilter, [
        { type: 'character', name: 'Bob', state: 'excluded' },
        { type: 'tag', name: 'tag-comedy', state: 'excluded' },
    ]);

    // 2. Partial edit of content only MUST preserve existing three-state characterFilter verbatim
    const partialEdit = await plane.upsertWorldbookEntry({
        book: 'FilterLore',
        uid: 0,
        content: 'Updated body only.',
        confirm: true,
    });
    assert.equal(partialEdit.ok, true);
    assert.equal(partialEdit.entry.content, 'Updated body only.');
    assert.deepEqual(partialEdit.entry.characterFilter, [
        { type: 'character', name: 'Alice', state: 'oneOf' },
        { type: 'persona', name: 'detective.png', state: 'required' },
        { type: 'tag', name: 'tag-noir', state: 'excluded' },
    ]);

    // 3. Upsert with legacy 1.19 include object (names + tags -> names oneOf, tags required per upstream world-info-character-filter.js)
    const legacyInclude = await plane.upsertWorldbookEntry({
        book: 'FilterLore',
        key: ['legacy-include'],
        content: 'Legacy include names + tags',
        characterFilter: {
            isExclude: false,
            names: ['Carol.png'],
            tags: ['tag-mystery'],
        },
        confirm: true,
    });
    assert.equal(legacyInclude.ok, true);
    assert.deepEqual(legacyInclude.entry.characterFilter, [
        { type: 'character', name: 'Carol', state: 'oneOf' },
        { type: 'tag', name: 'tag-mystery', state: 'required' },
    ]);

    // 4. Add entry without characterFilter and verify entriesOnly: true surfaces non-empty characterFilter and omits empty
    const noFilter = await plane.upsertWorldbookEntry({
        book: 'FilterLore',
        key: ['general'],
        content: 'Applies everywhere.',
        confirm: true,
    });
    assert.equal(noFilter.ok, true);

    const inspected = await insp.listWorldbookEntries('FilterLore');
    const e0 = inspected.entries.find((e) => e.uid === 0);
    const eNoFilter = inspected.entries.find((e) => e.uid === noFilter.uid);
    assert.deepEqual(e0.characterFilter, [
        { type: 'character', name: 'Alice', state: 'oneOf' },
        { type: 'persona', name: 'detective.png', state: 'required' },
        { type: 'tag', name: 'tag-noir', state: 'excluded' },
    ]);
    assert.equal('characterFilter' in eNoFilter, false);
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
                // Real ST 1.20.1 returns HTTP 200 { error: true } when chats/<char> dir doesn't exist yet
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

test('listCharacters returns sanitized compact L1 previews and alternateGreetingCount for heavy-frontend, V1 fallback, and empty cards', async () => {
    const { StInspectionPlane } = await import('../dist/st/inspection-plane.js');
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'st-list-preview-'));
    try {
        const heavyCss = `.hud-panel { background-color: #121212; font-family: monospace; ${'padding: 4px; '.repeat(1200)} }`;
        const heavyJs = `window.__secret = true; const panel = document.querySelector(".hud"); console.log("${'x'.repeat(12000)}");`;
        const heavyCard = {
            avatar: 'Lyra.png',
            name: 'Lyra',
            description: 'Top-level description fallback should not override data.description',
            first_mes: 'Top-level first_mes fallback should not override data.first_mes',
            alternate_greetings: ['Only one top-level greeting'],
            data: {
                name: 'Lyra',
                creator: 'StudioA',
                character_version: '3.1',
                description: [
                    '<!DOCTYPE html>',
                    '<!-- heavy status card header -->',
                    `<style>${heavyCss}</style>`,
                    '<div class="card-bio"><h2>Archmage&nbsp;Lyra</h2>',
                    '<p>She guards the <b>Astral Tower</b> above the silver sea, recording forgotten constellations, weaving ward-matrices, and guiding lost travelers through midnight storms.</p></div>',
                    `<script type="module">${heavyJs}</script>`,
                ].join('\n'),
                first_mes: [
                    `<style type="text/css">${heavyCss}</style>`,
                    '<div class="hud"><span class="badge">Chapter 1</span></div>',
                    '<p>Lantern light flickers across the observatory floor as Lyra looks up from her star charts, sets down her brass astrolabe, and beckons you closer to the telescope before the eclipse begins.</p>',
                    `<script>${heavyJs}</script>`,
                ].join('\n\n'),
                alternate_greetings: [
                    'Rain taps against the glass dome.',
                    '',
                    '   \t\n  ',
                    'The astrolabe hums softly.',
                    'A comet streaks across the zenith.',
                ],
                extensions: { world: 'AstralLore', fav: true },
            },
        };

        const v1FallbackCard = {
            avatar: 'Bard.png',
            name: 'Bard',
            description: '<div>  Wandering\n\tminstrel   of <b>Oakvale</b>. </div>',
            first_mes: '<p>Pull up a chair&nbsp;and   listen closely!</p><script>alert("unclosed")',
            alternate_greetings: ['Evening song', '   ', 'Tavern ballad'],
            data: {},
        };

        const emptyCard = {
            avatar: 'Empty.png',
            name: 'Empty',
            data: {},
        };

        const markupOnlyCard = {
            avatar: 'MarkupOnly.png',
            name: 'MarkupOnly',
            data: {
                description: '<style>.x{color:red}</style><script>doEvil()</script><div>   </div>',
                first_mes: '<!-- comment only --><style>body{display:none}</style>',
                alternate_greetings: ['', '   ', '\n'],
            },
        };

        let allCards = [heavyCard];
        const fakeHttp = {
            async get() { return []; },
            async download() { return Buffer.alloc(0); },
            async post(route) {
                if (route === '/api/characters/all') return structuredClone(allCards);
                throw new Error(`Unexpected ${route}`);
            },
        };

        const insp = new StInspectionPlane(
            { baseUrl: 'http://127.0.0.1:8000', configPath: tmp, mcpRoot: tmp, projectRoot: tmp, stRoot: tmp },
            fakeHttp,
        );

        // Single heavy-frontend card must stay compact (< 2000 bytes) with clean bounded previews
        const singleListed = await insp.listCharacters();
        assert.equal(singleListed.count, 1);
        const singleSerialized = JSON.stringify(singleListed);
        assert.ok(singleSerialized.length < 2000, `single heavy-frontend card list must stay < 2000 bytes, got ${singleSerialized.length}`);

        const lyra = singleListed.characters[0];
        assert.equal(typeof lyra.descriptionPreview, 'string');
        assert.ok(lyra.descriptionPreview.length > 0 && lyra.descriptionPreview.length <= 100, `descriptionPreview length ${lyra.descriptionPreview.length}`);
        assert.ok(lyra.descriptionPreview.endsWith('…'), `expected ellipsis in descriptionPreview: ${lyra.descriptionPreview}`);
        assert.ok(lyra.descriptionPreview.startsWith('Archmage Lyra She guards the Astral Tower'), `unexpected descriptionPreview: ${lyra.descriptionPreview}`);
        assert.doesNotMatch(lyra.descriptionPreview, /<[^>]*>|script|style|font-family|document\.querySelector|window\.__secret/i);
        assert.doesNotMatch(lyra.descriptionPreview, /[\r\n\t]|\s{2,}/);

        assert.equal(typeof lyra.firstMesPreview, 'string');
        assert.ok(lyra.firstMesPreview.length > 0 && lyra.firstMesPreview.length <= 120, `firstMesPreview length ${lyra.firstMesPreview.length}`);
        assert.ok(lyra.firstMesPreview.endsWith('…'), `expected ellipsis in firstMesPreview: ${lyra.firstMesPreview}`);
        assert.ok(lyra.firstMesPreview.startsWith('Chapter 1 Lantern light flickers across the observatory floor'), `unexpected firstMesPreview: ${lyra.firstMesPreview}`);
        assert.doesNotMatch(lyra.firstMesPreview, /<[^>]*>|script|style|background-color|console\.log/i);
        assert.doesNotMatch(lyra.firstMesPreview, /[\r\n\t]|\s{2,}/);

        assert.equal(lyra.alternateGreetingCount, 3);

        // Multi-card batch covering V1 fallback, empty fields, and markup-only fields
        allCards = [v1FallbackCard, emptyCard, markupOnlyCard];
        const multiListed = await insp.listCharacters();
        assert.equal(multiListed.count, 3);

        const [bard, empty, markupOnly] = multiListed.characters;
        assert.equal(bard.descriptionPreview, 'Wandering minstrel of Oakvale.');
        assert.equal(bard.firstMesPreview, 'Pull up a chair and listen closely!');
        assert.equal(bard.alternateGreetingCount, 2);

        assert.equal(empty.descriptionPreview, '');
        assert.equal(empty.firstMesPreview, '');
        assert.equal(empty.alternateGreetingCount, 0);

        assert.equal(markupOnly.descriptionPreview, '');
        assert.equal(markupOnly.firstMesPreview, '');
        assert.equal(markupOnly.alternateGreetingCount, 0);
    } finally {
        await fs.rm(tmp, { recursive: true, force: true });
    }
});
