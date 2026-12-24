import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../dist/config.js';
import { resolveInsideRoot, resolveInsideAllowedRoots } from '../dist/st/path-guard.js';
import { VanillaStControlPlane } from '../dist/st/vanilla-control-plane.js';
import { StCharacterWorldbookPlane } from '../dist/st/character-worldbook-plane.js';
import { StChatGroupBgConnPlane } from '../dist/st/chat-group-bg-conn-plane.js';
import { StExtensionPersonaPlane } from '../dist/st/extension-persona-plane.js';
import { StAdvancedModulesPlane } from '../dist/st/advanced-modules-plane.js';

function crc32(buf) {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) {
        c ^= buf[i];
        for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
    return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
    const typeBuf = Buffer.from(type, 'latin1');
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32BE(data.length, 0);
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
    return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function buildMinimalPng(extraChunks = []) {
    const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(1, 0);
    ihdr.writeUInt32BE(1, 4);
    ihdr[8] = 8;
    ihdr[9] = 2;
    return Buffer.concat([
        sig,
        pngChunk('IHDR', ihdr),
        ...extraChunks,
        pngChunk('IEND', Buffer.alloc(0)),
    ]);
}

function buildTestPngCard(cardObject) {
    const b64 = Buffer.from(JSON.stringify(cardObject), 'utf8').toString('base64');
    const textData = Buffer.concat([Buffer.from('chara', 'latin1'), Buffer.from([0]), Buffer.from(b64, 'latin1')]);
    return buildMinimalPng([pngChunk('tEXt', textData)]);
}

test('loadConfig defaults inboundMediaRoots to /tmp/clawchat-media and supports env overrides and disable', () => {
    const before = { ...process.env };
    try {
        delete process.env.ST_MCP_MEDIA_ROOTS;
        delete process.env.NORA_MCP_MEDIA_ROOTS;
        process.env.ST_MCP_STATE_ROOT = '/tmp/fixture-media-state';
        process.env.ST_MCP_BASE_URL = 'http://127.0.0.1:8000';
        process.env.ST_MCP_RUNTIME_MODE = 'vanilla-st';

        const defaultCfg = loadConfig();
        if (process.platform === 'win32') {
            assert.deepEqual(defaultCfg.inboundMediaRoots, []);
        } else {
            assert.deepEqual(defaultCfg.inboundMediaRoots, ['/tmp/clawchat-media']);
        }

        process.env.ST_MCP_MEDIA_ROOTS = `/tmp/custom-media-a${path.delimiter}/tmp/custom-media-b`;
        const overrideCfg = loadConfig();
        assert.deepEqual(overrideCfg.inboundMediaRoots, [
            path.resolve('/tmp/custom-media-a'),
            path.resolve('/tmp/custom-media-b'),
        ]);

        process.env.ST_MCP_MEDIA_ROOTS = 'none';
        const disabledCfg = loadConfig();
        assert.deepEqual(disabledCfg.inboundMediaRoots, []);
    } finally {
        process.env = before;
    }
});

test('resolveInsideAllowedRoots allows uploadRoot and inboundMediaRoots while blocking traversal, symlinks, and credentials', async t => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'nora-media-guard-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));

    const uploadRoot = path.join(root, 'imports');
    const mediaRoot = path.join(root, 'clawchat-media');
    const outsideFile = path.join(root, 'secret-outside.txt');
    await fs.mkdir(uploadRoot, { recursive: true });
    await fs.mkdir(mediaRoot, { recursive: true });
    await fs.writeFile(path.join(uploadRoot, 'in-imports.png'), 'ok');
    await fs.writeFile(path.join(mediaRoot, 'in-media.png'), 'ok');
    await fs.writeFile(path.join(mediaRoot, '.env'), 'API_KEY=secret');
    await fs.writeFile(path.join(mediaRoot, 'secrets.json'), '{}');
    await fs.writeFile(outsideFile, 'outside');
    await fs.symlink(outsideFile, path.join(mediaRoot, 'escape.png'));
    await fs.symlink(path.join(mediaRoot, 'in-media.png'), path.join(mediaRoot, 'leaf-link.png'));

    const missingRoot = path.join(root, 'does-not-exist');
    const roots = [uploadRoot, missingRoot, mediaRoot];

    assert.equal(
        await resolveInsideAllowedRoots(roots, path.join(uploadRoot, 'in-imports.png'), { rejectSymlinkLeaf: true }),
        path.join(uploadRoot, 'in-imports.png'),
    );
    assert.equal(
        await resolveInsideAllowedRoots(roots, path.join(mediaRoot, 'in-media.png'), { rejectSymlinkLeaf: true }),
        path.join(mediaRoot, 'in-media.png'),
    );

    // Symlinked ancestor of root (e.g. /tmp -> /private/tmp on macOS) must still resolve safely
    const aliasParent = path.join(root, 'alias-parent');
    await fs.symlink(mediaRoot, aliasParent);
    assert.equal(
        await resolveInsideRoot(aliasParent, path.join(aliasParent, 'in-media.png'), { rejectSymlinkLeaf: true }),
        path.join(mediaRoot, 'in-media.png'),
    );

    // Traversal, symlink escape, leaf symlink, and credentials must all be hard-blocked
    await assert.rejects(
        resolveInsideAllowedRoots(roots, path.join(mediaRoot, '..', 'secret-outside.txt'), {
            rejectSymlinkLeaf: true,
            code: 'NORA_IMPORT_PATH_DENIED',
        }),
        { code: 'NORA_IMPORT_PATH_DENIED' },
    );
    await assert.rejects(
        resolveInsideAllowedRoots(roots, path.join(mediaRoot, 'escape.png'), {
            rejectSymlinkLeaf: true,
            code: 'NORA_IMPORT_PATH_DENIED',
        }),
        { code: 'NORA_IMPORT_PATH_DENIED' },
    );
    await assert.rejects(
        resolveInsideAllowedRoots(roots, path.join(mediaRoot, 'leaf-link.png'), {
            rejectSymlinkLeaf: true,
            code: 'NORA_IMPORT_PATH_DENIED',
        }),
        { code: 'NORA_IMPORT_PATH_DENIED' },
    );
    await assert.rejects(
        resolveInsideAllowedRoots(roots, path.join(mediaRoot, '.env'), {
            rejectSymlinkLeaf: true,
            code: 'NORA_IMPORT_PATH_DENIED',
        }),
        { code: 'NORA_CREDENTIAL_ACCESS_DENIED' },
    );
    await assert.rejects(
        resolveInsideAllowedRoots(roots, path.join(mediaRoot, 'secrets.json'), {
            rejectSymlinkLeaf: true,
            code: 'NORA_IMPORT_PATH_DENIED',
        }),
        { code: 'NORA_CREDENTIAL_ACCESS_DENIED' },
    );
});

test('VanillaStControlPlane directly preflights and imports cards, presets, and themes from inboundMediaRoots without copying to uploadRoot', async t => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'nora-media-vanilla-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));

    const uploadRoot = path.join(root, 'imports');
    const mediaRoot = path.join(root, 'clawchat-media');
    const userDataRoot = path.join(root, 'vanilla-st', 'default-user');
    await fs.mkdir(uploadRoot, { recursive: true });
    await fs.mkdir(mediaRoot, { recursive: true });
    await fs.mkdir(path.join(userDataRoot, 'themes'), { recursive: true });
    await fs.mkdir(path.join(userDataRoot, 'OpenAI Settings'), { recursive: true });

    const card = {
        spec: 'chara_card_v2',
        spec_version: '2.0',
        data: { name: 'Mobile Chat Card', description: 'Sent via chat file', first_mes: 'Hi!', extensions: {} },
    };
    const cardPath = path.join(mediaRoot, 'mobile-card.png');
    await fs.writeFile(cardPath, buildTestPngCard(card));

    const strippedPngPath = path.join(mediaRoot, 'compressed-photo.png');
    await fs.writeFile(strippedPngPath, buildMinimalPng());

    const jpgPath = path.join(mediaRoot, 'compressed-photo.jpg');
    await fs.writeFile(jpgPath, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]));

    const fakePngPath = path.join(mediaRoot, 'jpeg-as-png.png');
    await fs.writeFile(fakePngPath, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]));

    const presetPath = path.join(mediaRoot, 'mobile-preset.json');
    await fs.writeFile(presetPath, JSON.stringify({ temperature: 0.85, top_p: 0.92 }));

    const themePath = path.join(mediaRoot, 'mobile-theme.json');
    await fs.writeFile(themePath, JSON.stringify({ name: 'Midnight Tavern', main_text_color: '#f5efe6' }));

    const characters = [];
    let settings = {
        oai_settings: { preset_settings_openai: 'Default', temp_openai: 1 },
        power_user: { theme: 'Default' },
        extension_settings: { disabledExtensions: [] },
    };

    const http = {
        get: async route => {
            if (route === '/api/extensions/discover') return [];
            throw new Error(`unexpected GET ${route}`);
        },
        post: async (route, body) => {
            if (route === '/api/settings/get') return { settings: JSON.stringify(settings) };
            if (route === '/api/settings/save') {
                settings = JSON.parse(JSON.stringify(body));
                return { result: 'ok' };
            }
            if (route === '/api/characters/all') return characters;
            if (route === '/api/characters/import') {
                characters.push({ avatar: 'mobile-card.png', name: 'Mobile Chat Card' });
                return { file_name: 'mobile-card' };
            }
            if (route === '/api/characters/merge-attributes') {
                const target = characters.find((c) => c.avatar === body.avatar);
                if (target && typeof body.chat === 'string') target.chat = body.chat;
                return 'OK';
            }
            if (route === '/api/chats/save') {
                return { ok: true };
            }
            if (route === '/api/presets/save') {
                await fs.writeFile(
                    path.join(userDataRoot, 'OpenAI Settings', `${body.name}.json`),
                    JSON.stringify(body.preset),
                );
                return { name: body.name };
            }
            if (route === '/api/themes/save') {
                await fs.writeFile(
                    path.join(userDataRoot, 'themes', `${body.name}.json`),
                    JSON.stringify(body),
                );
                return 'ok';
            }
            throw new Error(`unexpected POST ${route}`);
        },
    };

    const plane = new VanillaStControlPlane({
        stateRoot: root,
        stRoot: root,
        userDataRoot,
        uploadRoot,
        inboundMediaRoots: [mediaRoot],
        gitTimeoutMs: 60000,
    }, http);

    // 1. Direct preflight & import from inboundMediaRoots without touching uploadRoot
    const preflight = await plane.preflightCard(cardPath);
    assert.equal(preflight.ok, true);
    assert.equal(preflight.cardName, 'Mobile Chat Card');

    const imported = await plane.importCharacter({ filePath: cardPath, confirm: true });
    assert.equal(imported.ok, true);
    assert.equal(imported.verified, true);
    assert.deepEqual(await fs.readdir(uploadRoot), [], 'direct import must not copy files into uploadRoot');

    // 2. Direct preset & theme import from inboundMediaRoots
    const appliedPreset = await plane.applyPreset({
        presetName: 'Mobile Preset',
        importFilePath: presetPath,
        confirm: true,
    });
    assert.equal(appliedPreset.ok, true);

    const savedTheme = await plane.manageTheme({
        action: 'save',
        importFilePath: themePath,
        confirm: true,
    });
    assert.equal(savedTheme.ok, true);

    // 3. Compressed/stripped mobile images produce clear actionable Send-File hints
    await assert.rejects(
        plane.preflightCard(strippedPngPath),
        err => err?.code === 'NORA_CARD_INVALID' && /Send File/i.test(err.message),
    );
    await assert.rejects(
        plane.preflightCard(jpgPath),
        err => err?.code === 'NORA_CARD_UNSUPPORTED_FORMAT' && /Send File/i.test(err.message),
    );
    await assert.rejects(
        plane.preflightCard(fakePngPath),
        err => err?.code === 'NORA_CARD_INVALID' && /Send File/i.test(err.message),
    );
});

test('worldbook, avatar, background, chat, persona avatar, and databank imports accept inboundMediaRoots while exports stay strictly in uploadRoot', async t => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'nora-media-planes-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));

    const uploadRoot = path.join(root, 'imports');
    const mediaRoot = path.join(root, 'clawchat-media');
    const userDataRoot = path.join(root, 'vanilla-st', 'default-user');
    await fs.mkdir(uploadRoot, { recursive: true });
    await fs.mkdir(mediaRoot, { recursive: true });
    await fs.mkdir(path.join(userDataRoot, 'worlds'), { recursive: true });
    await fs.mkdir(path.join(userDataRoot, 'chats', 'Alice'), { recursive: true });

    const pngBytes = buildMinimalPng();
    const worldJson = path.join(mediaRoot, 'lore.json');
    const avatarPng = path.join(mediaRoot, 'avatar.png');
    const bgPng = path.join(mediaRoot, 'bg.png');
    const chatJsonl = path.join(mediaRoot, 'chat.jsonl');
    const noteTxt = path.join(mediaRoot, 'note.txt');
    await fs.writeFile(worldJson, JSON.stringify({ entries: { 0: { uid: 0, key: ['tavern'], content: 'Warm fire.' } } }));
    await fs.writeFile(avatarPng, pngBytes);
    await fs.writeFile(bgPng, pngBytes);
    await fs.writeFile(chatJsonl, `${JSON.stringify({ user_name: 'User', character_name: 'Alice', chat_metadata: {} })}\n${JSON.stringify({ name: 'Alice', mes: 'Hello' })}\n`);
    await fs.writeFile(noteTxt, 'hello databank');

    const worlds = new Map();
    const backgrounds = [];
    const userAvatars = [];
    let settings = { attachments: [], power_user: {}, extension_settings: {} };

    const http = {
        get: async route => {
            if (route === '/api/avatars/get') return userAvatars;
            throw new Error(`unexpected GET ${route}`);
        },
        post: async (route, body) => {
            if (route === '/api/settings/get') return { settings: JSON.stringify(settings) };
            if (route === '/api/settings/save') {
                settings = JSON.parse(JSON.stringify(body));
                return { result: 'ok' };
            }
            if (route === '/api/worldinfo/list') return [...worlds.keys()].map(name => ({ file_id: name, name }));
            if (route === '/api/worldinfo/edit') {
                worlds.set(body.name, body.data);
                await fs.writeFile(path.join(userDataRoot, 'worlds', `${body.name}.json`), JSON.stringify(body.data));
                return { ok: true };
            }
            if (route === '/api/worldinfo/get') return worlds.get(body.name) || { entries: {} };
            if (route === '/api/characters/all') return [{ avatar: 'Alice.png', name: 'Alice' }];
            if (route === '/api/characters/get') return { avatar: 'Alice.png', name: 'Alice', data: { name: 'Alice', extensions: {} } };
            if (route === '/api/characters/edit-avatar') return 'ok';
            if (route === '/api/backgrounds/all') return { images: backgrounds, config: {} };
            if (route === '/api/backgrounds/upload') {
                backgrounds.push('bg.png');
                return 'bg.png';
            }
            if (route === '/api/chats/import') {
                await fs.writeFile(path.join(userDataRoot, 'chats', 'Alice', 'imported-chat.jsonl'), await fs.readFile(chatJsonl));
                return { res: true, fileNames: ['imported-chat'] };
            }
            if (route === '/api/avatars/get') return userAvatars;
            if (route === '/api/avatars/upload') {
                userAvatars.push('avatar.png');
                return { path: 'avatar.png' };
            }
            if (route === '/api/files/upload') {
                return { path: '/user/files/note.txt' };
            }
            throw new Error(`unexpected POST ${route}`);
        },
    };

    const sharedCfg = {
        stateRoot: root,
        userDataRoot,
        uploadRoot,
        inboundMediaRoots: [mediaRoot],
        configPath: path.join(root, 'config.yaml'),
    };

    const cwPlane = new StCharacterWorldbookPlane(sharedCfg, http);
    const createdBook = await cwPlane.createWorldbook({ name: 'MobileLore', importFilePath: worldJson, confirm: true });
    assert.equal(createdBook.ok, true);

    const editedAvatar = await cwPlane.manageCharacter({
        action: 'edit_avatar',
        avatar: 'Alice.png',
        avatarFilePath: avatarPng,
        confirm: true,
    });
    assert.equal(editedAvatar.ok, true);

    // Export must still land strictly inside uploadRoot/exports, NEVER in mediaRoot
    const exportedBook = await cwPlane.manageWorldbook({
        action: 'export',
        book: 'MobileLore',
        confirm: true,
    });
    assert.equal(exportedBook.ok, true);
    assert.ok(exportedBook.exportPath.startsWith(path.join(uploadRoot, 'exports') + path.sep));
    assert.ok(!exportedBook.exportPath.startsWith(mediaRoot));

    const bgChatPlane = new StChatGroupBgConnPlane(sharedCfg, http);
    const importedBg = await bgChatPlane.manageBackground({ action: 'import', filePath: bgPng, confirm: true });
    assert.equal(importedBg.ok, true);

    const importedChat = await bgChatPlane.importChat({
        avatar: 'Alice.png',
        filePath: chatJsonl,
        confirm: true,
    });
    assert.equal(importedChat.ok, true);

    const personaPlane = new StExtensionPersonaPlane(sharedCfg, http);
    const uploadedAvatar = await personaPlane.manageUserPersona({
        action: 'upload_avatar',
        filePath: avatarPng,
        confirm: true,
    });
    assert.equal(uploadedAvatar.ok, true);

    const advPlane = new StAdvancedModulesPlane(sharedCfg, http);
    const uploadedDatabank = await advPlane.manageDatabank({
        action: 'upload',
        scope: 'global',
        filePath: noteTxt,
        confirm: true,
    });
    assert.equal(uploadedDatabank.ok, true);
});
