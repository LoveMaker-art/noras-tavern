import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

import { StAdvancedModulesPlane } from '../dist/st/advanced-modules-plane.js';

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

test('Tool 1: st.databank.manage (list, upload, set_disabled, delete, path & size guards, snapshot)', async t => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-w2c-databank-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const uploadRoot = path.join(root, 'imports');
    const userDataRoot = path.join(root, 'vanilla-st', 'default-user');
    await fs.mkdir(uploadRoot, { recursive: true });
    await fs.mkdir(userDataRoot, { recursive: true });

    const loreFile = path.join(uploadRoot, 'world-notes.txt');
    await fs.writeFile(loreFile, 'Ancient kingdom lore and map references.', 'utf8');
    const exeFile = path.join(uploadRoot, 'bad.sh');
    await fs.writeFile(exeFile, '#!/bin/sh\necho nope\n', 'utf8');
    const outsideFile = path.join(root, 'outside.txt');
    await fs.writeFile(outsideFile, 'outside uploadRoot', 'utf8');
    const hugeFile = path.join(uploadRoot, 'huge.txt');
    await fs.writeFile(hugeFile, Buffer.alloc(12 * 1024 * 1024 + 8, 0x41));

    let settings = {
        extension_settings: {
            attachments: [
                { url: 'user/files/existing.txt', name: 'existing.txt', size: 120, created: 1700000000000, apiKey: 'sk-should-strip-1234' },
            ],
            character_attachments: {
                'Alice.png': [
                    { url: 'user/files/alice-diary.txt', name: 'alice-diary.txt', size: 80, created: 1700000001000 },
                ],
            },
            disabled_attachments: ['user/files/existing.txt'],
        },
    };
    const uploadedFiles = new Map();
    const deletedPaths = [];

    const httpMock = {
        async get(route) { throw new Error(`Unexpected GET ${route}`); },
        async download(route) { throw new Error(`Unexpected download ${route}`); },
        async post(route, body) {
            if (route === '/api/settings/get') return { settings: JSON.stringify(settings) };
            if (route === '/api/settings/save') { settings = structuredClone(body); return { result: 'ok' }; }
            if (route === '/api/files/upload') {
                const storedPath = `user/files/${body.name}`;
                uploadedFiles.set(storedPath, body.data);
                return { path: storedPath };
            }
            if (route === '/api/files/delete') {
                deletedPaths.push(body.path);
                return { ok: true, text: 'OK' };
            }
            throw new Error(`Unexpected POST ${route}`);
        },
    };

    const plane = new StAdvancedModulesPlane({ stateRoot: root, userDataRoot, uploadRoot, configPath: path.join(root, 'config.yaml') }, httpMock);

    // Read-only list strips secrets and marks disabled
    const listed = await plane.manageDatabank({ action: 'list' });
    assert.equal(listed.ok, true);
    assert.equal(listed.readOnly, true);
    assert.equal(listed.globalCount, 1);
    assert.equal(listed.characterAttachmentCount, 1);
    assert.equal(listed.disabledCount, 1);
    assert.ok(!JSON.stringify(listed).includes('sk-should-strip-1234'));

    // Missing confirm blocked
    await assert.rejects(
        plane.manageDatabank({ action: 'upload', filePath: loreFile }),
        { code: 'CONFIRMATION_REQUIRED' },
    );

    // Path traversal, outside root, executable ext, >12 MiB rejected
    await assert.rejects(
        plane.manageDatabank({ action: 'upload', filePath: outsideFile, confirm: true }),
        { code: 'NORA_IMPORT_PATH_DENIED' },
    );
    await assert.rejects(
        plane.manageDatabank({ action: 'upload', filePath: exeFile, confirm: true }),
        { code: 'NORA_DATABANK_INVALID' },
    );
    await assert.rejects(
        plane.manageDatabank({ action: 'upload', filePath: hugeFile, confirm: true }),
        { code: 'NORA_DATABANK_INVALID' },
    );

    // Upload global attachment + snapshot + readback
    const uploadedGlobal = await plane.manageDatabank({
        action: 'upload',
        filePath: loreFile,
        scope: 'global',
        confirm: true,
    });
    assert.equal(uploadedGlobal.ok, true);
    assert.equal(uploadedGlobal.saved, true);
    assert.equal(uploadedGlobal.verified, true);
    assert.ok(uploadedGlobal.preEditSnapshot?.path);
    assert.equal(settings.extension_settings.attachments.length, 2);

    // Upload character attachment
    const uploadedChar = await plane.manageDatabank({
        action: 'upload',
        filePath: loreFile,
        scope: 'character',
        avatar: 'Alice.png',
        confirm: true,
    });
    assert.equal(uploadedChar.ok, true);
    assert.equal(settings.extension_settings.character_attachments['Alice.png'].length, 2);

    // set_disabled toggles disabled_attachments
    const targetUrl = uploadedGlobal.attachment.url;
    const disabledRes = await plane.manageDatabank({ action: 'set_disabled', url: targetUrl, disabled: true, confirm: true });
    assert.equal(disabledRes.ok, true);
    assert.equal(disabledRes.verified, true);
    assert.ok(settings.extension_settings.disabled_attachments.includes(targetUrl));

    const enabledRes = await plane.manageDatabank({ action: 'set_disabled', url: targetUrl, disabled: false, confirm: true });
    assert.equal(enabledRes.ok, true);
    assert.ok(!settings.extension_settings.disabled_attachments.includes(targetUrl));

    // delete removes from server + settings
    const deletedRes = await plane.manageDatabank({ action: 'delete', url: targetUrl, confirm: true });
    assert.equal(deletedRes.ok, true);
    assert.equal(deletedRes.deleted, true);
    assert.equal(deletedRes.verified, true);
    assert.ok(deletedPaths.includes(targetUrl));
    assert.ok(!settings.extension_settings.attachments.some(a => a.url === targetUrl));
});

test('Tool 2: st.summarize.manage (settings + single/group chat_metadata.memory without mutating messages)', async t => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-w2c-summarize-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const userDataRoot = path.join(root, 'vanilla-st', 'default-user');
    const aliceChatDir = path.join(userDataRoot, 'chats', 'Alice');
    const groupChatDir = path.join(userDataRoot, 'group chats');
    await fs.mkdir(aliceChatDir, { recursive: true });
    await fs.mkdir(groupChatDir, { recursive: true });

    const msgLine1 = JSON.stringify({ name: 'User', is_user: true, mes: 'Hello Alice!' });
    const msgLine2 = JSON.stringify({ name: 'Alice', is_user: false, mes: 'Welcome to the castle.' });
    const singleChatPath = path.join(aliceChatDir, 'Story1.jsonl');
    await fs.writeFile(singleChatPath, [
        JSON.stringify({ user_name: 'User', character_name: 'Alice', chat_metadata: { memory: 'Old single summary' } }),
        msgLine1,
        msgLine2,
    ].join('\n') + '\n', 'utf8');

    const groupChatPath = path.join(groupChatDir, 'Party1.jsonl');
    await fs.writeFile(groupChatPath, [
        JSON.stringify({ chat_metadata: { integrity: 'g1' } }),
        msgLine1,
    ].join('\n') + '\n', 'utf8');

    let settings = {
        extension_settings: {
            memory: {
                source: 'main',
                promptWords: 200,
                depth: 2,
                memoryFrozen: false,
                apiKey: 'sk-secret-memory-9999',
            },
        },
    };
    const httpMock = {
        async get(route) { throw new Error(`Unexpected GET ${route}`); },
        async download(route) { throw new Error(`Unexpected download ${route}`); },
        async post(route, body) {
            if (route === '/api/settings/get') return { settings: JSON.stringify(settings) };
            if (route === '/api/settings/save') { settings = structuredClone(body); return { result: 'ok' }; }
            throw new Error(`Unexpected POST ${route}`);
        },
    };
    const plane = new StAdvancedModulesPlane({ stateRoot: root, userDataRoot, uploadRoot: path.join(root, 'imports'), configPath: path.join(root, 'config.yaml') }, httpMock);

    // get_settings strips secrets & never calls model
    const gotSettings = await plane.manageSummarize({ action: 'get_settings' });
    assert.equal(gotSettings.ok, true);
    assert.equal(gotSettings.readOnly, true);
    assert.equal(gotSettings.modelCallTriggered, false);
    assert.equal(gotSettings.settings.promptWords, 200);
    assert.ok(!JSON.stringify(gotSettings).includes('sk-secret-memory-9999'));

    // update_settings rejects sensitive key and secret values
    await assert.rejects(
        plane.manageSummarize({ action: 'update_settings', patch: { apiKey: 'sk-123456' }, confirm: true }),
        { code: 'NORA_SENSITIVE_FIELD_DENIED' },
    );
    await assert.rejects(
        plane.manageSummarize({ action: 'update_settings', patch: { prompt: 'Use sk-live-secret999' }, confirm: true }),
        { code: 'NORA_SENSITIVE_FIELD_DENIED' },
    );

    const updated = await plane.manageSummarize({
        action: 'update_settings',
        patch: { promptWords: 300, memoryFrozen: true },
        confirm: true,
    });
    assert.equal(updated.ok, true);
    assert.equal(updated.verified, true);
    assert.equal(updated.modelCallTriggered, false);
    assert.ok(updated.preEditSnapshot?.path);
    assert.equal(settings.extension_settings.memory.promptWords, 300);
    assert.equal(settings.extension_settings.memory.memoryFrozen, true);

    // get_chat_memory & set_chat_memory on single chat: messages stay untouched!
    const gotSingle = await plane.manageSummarize({ action: 'get_chat_memory', avatar: 'Alice.png', chatFile: 'Story1.jsonl' });
    assert.equal(gotSingle.ok, true);
    assert.equal(gotSingle.memory, 'Old single summary');

    const setSingle = await plane.manageSummarize({
        action: 'set_chat_memory',
        avatar: 'Alice.png',
        chatFile: 'Story1.jsonl',
        memory: 'Updated story summary at chapter 3.',
        confirm: true,
    });
    assert.equal(setSingle.ok, true);
    assert.equal(setSingle.verified, true);
    assert.equal(setSingle.messagesModified, false);
    assert.ok(setSingle.preEditSnapshot?.path);

    const singleLines = (await fs.readFile(singleChatPath, 'utf8')).trimEnd().split('\n');
    assert.equal(JSON.parse(singleLines[0]).chat_metadata.memory, 'Updated story summary at chapter 3.');
    assert.equal(singleLines[1], msgLine1);
    assert.equal(singleLines[2], msgLine2);

    // Group chat memory write + clear
    const setGroup = await plane.manageSummarize({
        action: 'set_chat_memory',
        isGroup: true,
        chatFile: 'Party1.jsonl',
        memory: { text: 'Party arrived in town', frozen: true },
        confirm: true,
    });
    assert.equal(setGroup.ok, true);
    const gotGroup = await plane.manageSummarize({ action: 'get_chat_memory', isGroup: true, chatFile: 'Party1.jsonl' });
    assert.deepEqual(gotGroup.memory, { text: 'Party arrived in town', frozen: true });

    const groupLines = (await fs.readFile(groupChatPath, 'utf8')).trimEnd().split('\n');
    assert.equal(groupLines[1], msgLine1);
});

test('Tool 3 & 4: st.vectors.manage & st.translate.manage (settings redaction + /api/vectors/*)', async t => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-w2c-vec-trans-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const userDataRoot = path.join(root, 'vanilla-st', 'default-user');
    await fs.mkdir(userDataRoot, { recursive: true });

    let settings = {
        extension_settings: {
            vectors: {
                source: 'transformers',
                chunk_size: 400,
                score_threshold: 0.25,
                api_key: 'sk-vec-secret-8888',
            },
            translate: {
                provider: 'google',
                target_language: 'zh-CN',
                auto_mode: 'none',
                deepl_key: 'deepl-secret-token-7777',
                auth_token: 'Bearer eyJabc.def.ghi',
            },
        },
    };
    let vectorHashes = [101, 202, 303];
    const vectorCalls = [];

    const httpMock = {
        async get(route) { throw new Error(`Unexpected GET ${route}`); },
        async download(route) { throw new Error(`Unexpected download ${route}`); },
        async post(route, body) {
            if (route === '/api/settings/get') return { settings: JSON.stringify(settings) };
            if (route === '/api/settings/save') { settings = structuredClone(body); return { result: 'ok' }; }
            if (route === '/api/vectors/list') {
                vectorCalls.push({ route, body });
                return [...vectorHashes];
            }
            if (route === '/api/vectors/delete') {
                vectorCalls.push({ route, body });
                vectorHashes = vectorHashes.filter(h => !body.hashes.includes(h));
                return { ok: true, text: 'OK' };
            }
            if (route === '/api/vectors/purge') {
                vectorCalls.push({ route, body });
                vectorHashes = [];
                return { ok: true, text: 'OK' };
            }
            if (route === '/api/vectors/purge-all') {
                vectorCalls.push({ route, body });
                vectorHashes = [];
                return { ok: true, text: 'OK' };
            }
            throw new Error(`Unexpected POST ${route}`);
        },
    };
    const plane = new StAdvancedModulesPlane({ stateRoot: root, userDataRoot, uploadRoot: path.join(root, 'imports'), configPath: path.join(root, 'config.yaml') }, httpMock);

    // Vectors get/update settings
    const vecGet = await plane.manageVectors({ action: 'get_settings' });
    assert.equal(vecGet.ok, true);
    assert.equal(vecGet.settings.chunk_size, 400);
    assert.ok(!JSON.stringify(vecGet).includes('sk-vec-secret-8888'));

    await assert.rejects(
        plane.manageVectors({ action: 'update_settings', patch: { api_key: 'sk-nope-111' }, confirm: true }),
        { code: 'NORA_SENSITIVE_FIELD_DENIED' },
    );

    const vecUpd = await plane.manageVectors({ action: 'update_settings', patch: { chunk_size: 512 }, confirm: true });
    assert.equal(vecUpd.ok, true);
    assert.equal(vecUpd.verified, true);
    assert.ok(vecUpd.preEditSnapshot?.path);
    assert.equal(settings.extension_settings.vectors.chunk_size, 512);

    // Vectors list / delete / purge / purge_all
    const vecList = await plane.manageVectors({ action: 'list', collectionId: 'chat_alice_1' });
    assert.equal(vecList.ok, true);
    assert.deepEqual(vecList.hashes, [101, 202, 303]);

    await assert.rejects(
        plane.manageVectors({ action: 'delete', collectionId: 'chat_alice_1', hashes: [101] }),
        { code: 'CONFIRMATION_REQUIRED' },
    );
    const vecDel = await plane.manageVectors({ action: 'delete', collectionId: 'chat_alice_1', hashes: [101], confirm: true });
    assert.equal(vecDel.ok, true);
    assert.deepEqual(vectorHashes, [202, 303]);

    const vecPurge = await plane.manageVectors({ action: 'purge', collectionId: 'chat_alice_1', confirm: true });
    assert.equal(vecPurge.ok, true);
    assert.equal(vectorHashes.length, 0);

    const vecPurgeAll = await plane.manageVectors({ action: 'purge_all', confirm: true });
    assert.equal(vecPurgeAll.ok, true);
    assert.ok(vectorCalls.some(c => c.route === '/api/vectors/purge-all'));

    // Translate get/update settings (strict secret strip & deny)
    const trGet = await plane.manageTranslate({ action: 'get_settings' });
    assert.equal(trGet.ok, true);
    assert.equal(trGet.settings.target_language, 'zh-CN');
    assert.ok(!JSON.stringify(trGet).includes('deepl-secret-token-7777'));
    assert.ok(!JSON.stringify(trGet).includes('eyJabc'));

    await assert.rejects(
        plane.manageTranslate({ action: 'update_settings', patch: { deepl_key: 'secret' }, confirm: true }),
        { code: 'NORA_SENSITIVE_FIELD_DENIED' },
    );
    const trUpd = await plane.manageTranslate({ action: 'update_settings', patch: { target_language: 'ja', auto_mode: 'responses' }, confirm: true });
    assert.equal(trUpd.ok, true);
    assert.equal(trUpd.verified, true);
    assert.ok(trUpd.preEditSnapshot?.path);
    assert.equal(settings.extension_settings.translate.target_language, 'ja');
});

test('Tool 5, 6 & 7: st.sprites.manage, st.gallery.manage, st.assets.manage', async t => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-w2c-media-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const uploadRoot = path.join(root, 'imports');
    const userDataRoot = path.join(root, 'vanilla-st', 'default-user');
    await fs.mkdir(uploadRoot, { recursive: true });
    await fs.mkdir(userDataRoot, { recursive: true });

    const pngPath = path.join(uploadRoot, 'smile.png');
    await fs.writeFile(pngPath, createMinimalPngBuffer());
    const txtPath = path.join(uploadRoot, 'not-image.txt');
    await fs.writeFile(txtPath, 'hello', 'utf8');

    let settings = {
        extension_settings: {
            expressions: { api: 0, showDefault: true },
            expressionOverrides: [],
        },
    };
    let sprites = [{ label: 'neutral', path: '/characters/Alice/neutral.png' }];
    const galleryImages = { Alice: ['user/images/Alice/pic1.png'] };
    const assetsStore = {
        bgm: ['assets/bgm/tavern.mp3'],
        ambient: ['assets/ambient/rain.mp3'],
        blip: [],
        live2d: [],
        vrm: { model: [], animation: [] },
    };

    const httpMock = {
        async download(route) { throw new Error(`Unexpected download ${route}`); },
        async get(route) {
            if (route.startsWith('/api/sprites/get?name=')) {
                return [...sprites];
            }
            throw new Error(`Unexpected GET ${route}`);
        },
        async post(route, body) {
            if (route === '/api/settings/get') return { settings: JSON.stringify(settings) };
            if (route === '/api/settings/save') { settings = structuredClone(body); return { result: 'ok' }; }
            if (route === '/api/sprites/upload') {
                assert.ok(body instanceof FormData);
                const label = String(body.get('label'));
                const name = String(body.get('name'));
                assert.ok(body.get('avatar'), 'ST multer expects field name "avatar"');
                sprites = sprites.filter(s => s.label !== label);
                sprites.push({ label, path: `/characters/${name}/${label}.png` });
                return { ok: true };
            }
            if (route === '/api/sprites/delete') {
                sprites = sprites.filter(s => s.label !== body.label && s.label !== body.spriteName);
                return { ok: true, text: 'OK' };
            }
            if (route === '/api/images/folders') {
                return Object.keys(galleryImages);
            }
            if (route.startsWith('/api/images/list/')) {
                const folder = decodeURIComponent(route.slice('/api/images/list/'.length));
                assert.equal(body.folder, undefined, 'ST rejects folder in both URL and body');
                return galleryImages[folder] || [];
            }
            if (route === '/api/images/upload') {
                assert.equal(body.format, 'png');
                assert.ok(typeof body.image === 'string' && body.image.length > 0);
                const folder = body.ch_name || 'default';
                const storedPath = `user/images/${folder}/${body.filename || 'img'}.png`;
                galleryImages[folder] = [...(galleryImages[folder] || []), storedPath];
                return { path: storedPath };
            }
            if (route === '/api/images/delete') {
                for (const key of Object.keys(galleryImages)) {
                    galleryImages[key] = galleryImages[key].filter(p => p !== body.path);
                }
                return { ok: true, text: 'OK' };
            }
            if (route === '/api/assets/get') {
                return structuredClone(assetsStore);
            }
            if (route.startsWith('/api/assets/character?')) {
                return ['/characters/Alice/bgm/theme.mp3'];
            }
            if (route === '/api/assets/delete') {
                assetsStore[body.category] = (assetsStore[body.category] || []).filter(p => !p.endsWith(`/${body.filename}`));
                return { ok: true, text: 'OK' };
            }
            throw new Error(`Unexpected POST ${route}`);
        },
    };
    const plane = new StAdvancedModulesPlane({ stateRoot: root, userDataRoot, uploadRoot, configPath: path.join(root, 'config.yaml') }, httpMock);

    // Sprites: list, upload, delete, update_settings
    const spList = await plane.manageSprites({ action: 'list', name: 'Alice' });
    assert.equal(spList.ok, true);
    assert.equal(spList.spriteCount, 1);

    await assert.rejects(
        plane.manageSprites({ action: 'upload', name: 'Alice', label: 'joy', filePath: txtPath, confirm: true }),
        { code: 'NORA_SPRITE_INVALID' },
    );
    const spUp = await plane.manageSprites({ action: 'upload', name: 'Alice', label: 'joy', filePath: pngPath, confirm: true });
    assert.equal(spUp.ok, true);
    assert.equal(spUp.verified, true);
    assert.equal(spUp.spriteCount, 2);

    const spDel = await plane.manageSprites({ action: 'delete', name: 'Alice', label: 'joy', confirm: true });
    assert.equal(spDel.ok, true);
    assert.equal(spDel.deleted, true);
    assert.equal(spDel.verified, true);

    const spSet = await plane.manageSprites({
        action: 'update_settings',
        expressions: { showDefault: false, fallback_expression: 'neutral' },
        expressionOverrides: [{ name: 'Alice', path: 'Alice/custom' }],
        confirm: true,
    });
    assert.equal(spSet.ok, true);
    assert.equal(spSet.verified, true);
    assert.ok(spSet.preEditSnapshot?.path);
    assert.equal(settings.extension_settings.expressions.showDefault, false);

    // Gallery: list_folders, list, upload (no image generation), delete
    const gFolders = await plane.manageGallery({ action: 'list_folders' });
    assert.equal(gFolders.ok, true);
    assert.deepEqual(gFolders.folders, ['Alice']);

    const gList = await plane.manageGallery({ action: 'list', folder: 'Alice' });
    assert.equal(gList.ok, true);
    assert.equal(gList.count, 1);

    const gUp = await plane.manageGallery({ action: 'upload', filePath: pngPath, folder: 'Alice', filename: 'smile', confirm: true });
    assert.equal(gUp.ok, true);
    assert.equal(gUp.imageGenerated, false);
    assert.equal(gUp.path, 'user/images/Alice/smile.png');

    const gDel = await plane.manageGallery({ action: 'delete', imagePath: 'user/images/Alice/smile.png', confirm: true });
    assert.equal(gDel.ok, true);
    assert.equal(gDel.deleted, true);

    // ST clientRelativePath leading-slash paths are accepted while traversal/double-slash/secrets are rejected
    const gDelLeading = await plane.manageGallery({ action: 'delete', imagePath: '/user/images/Alice/pic1.png', confirm: true });
    assert.equal(gDelLeading.ok, true);
    assert.equal(gDelLeading.path, '/user/images/Alice/pic1.png');
    await assert.rejects(
        plane.manageGallery({ action: 'delete', imagePath: '/user/../secrets.json', confirm: true }),
        { code: 'NORA_PATH_TRAVERSAL_DENIED' },
    );
    await assert.rejects(
        plane.manageGallery({ action: 'delete', imagePath: '//etc/passwd', confirm: true }),
        { code: 'NORA_PATH_TRAVERSAL_DENIED' },
    );

    // Assets: list, list_character, delete
    const aList = await plane.manageAssets({ action: 'list' });
    assert.equal(aList.ok, true);
    assert.deepEqual(aList.assets.bgm, ['assets/bgm/tavern.mp3']);

    const aChar = await plane.manageAssets({ action: 'list_character', name: 'Alice', category: 'bgm' });
    assert.equal(aChar.ok, true);
    assert.deepEqual(aChar.assets, ['/characters/Alice/bgm/theme.mp3']);

    const aDel = await plane.manageAssets({ action: 'delete', category: 'bgm', filename: 'tavern.mp3', confirm: true });
    assert.equal(aDel.ok, true);
    assert.equal(aDel.deleted, true);
    assert.equal(aDel.verified, true);
    assert.equal(assetsStore.bgm.length, 0);
});

test('Tool 8: st.advanced_ui.manage (logit bias, CFG scale, MovingUI with whitelist merge & preEditSnapshot)', async t => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-w2c-advui-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const userDataRoot = path.join(root, 'vanilla-st', 'default-user');
    await fs.mkdir(userDataRoot, { recursive: true });

    let settings = {
        oai_settings: {
            chat_completion_source: 'deepseek',
            deepseek_model: 'deepseek-chat',
            temp_openai: 0.9,
            bias_preset_selected: 'Default (none)',
            bias_presets: {
                'Default (none)': [],
            },
        },
        extension_settings: {
            cfg: {
                global: {
                    guidance_scale: 1,
                    negative_prompt: '',
                    positive_prompt: '',
                },
            },
        },
        power_user: {
            theme: 'Nora Mobile Comfort',
            font_scale: 1.1,
            movingUI: false,
            movingUIPreset: 'Default',
            movingUIState: {},
        },
    };

    const httpMock = {
        async get(route) { throw new Error(`Unexpected GET ${route}`); },
        async download(route) { throw new Error(`Unexpected download ${route}`); },
        async post(route, body) {
            if (route === '/api/settings/get') return { settings: JSON.stringify(settings) };
            if (route === '/api/settings/save') { settings = structuredClone(body); return { result: 'ok' }; }
            throw new Error(`Unexpected POST ${route}`);
        },
    };
    const plane = new StAdvancedModulesPlane({ stateRoot: root, userDataRoot, uploadRoot: path.join(root, 'imports'), configPath: path.join(root, 'config.yaml') }, httpMock);

    // Read-only get
    const got = await plane.manageAdvancedUi({ action: 'get' });
    assert.equal(got.ok, true);
    assert.equal(got.readOnly, true);
    assert.equal(got.logitBias.bias_preset_selected, 'Default (none)');
    assert.equal(got.cfg.global.guidance_scale, 1);
    assert.equal(got.movingUi.movingUI, false);

    // update_logit_bias preserves unrelated oai_settings
    const lb = await plane.manageAdvancedUi({
        action: 'update_logit_bias',
        biasPresetSelected: 'AntiCliché',
        biasPresets: {
            AntiCliché: [{ text: 'shiver down', value: -5 }],
        },
        confirm: true,
    });
    assert.equal(lb.ok, true);
    assert.equal(lb.verified, true);
    assert.ok(lb.preEditSnapshot?.path);
    assert.equal(settings.oai_settings.chat_completion_source, 'deepseek');
    assert.equal(settings.oai_settings.temp_openai, 0.9);
    assert.equal(settings.oai_settings.bias_preset_selected, 'AntiCliché');
    assert.equal(settings.oai_settings.bias_presets.AntiCliché[0].value, -5);

    // update_cfg deep merges extension_settings.cfg
    const cfgRes = await plane.manageAdvancedUi({
        action: 'update_cfg',
        cfg: { global: { guidance_scale: 1.5, negative_prompt: 'slop' } },
        confirm: true,
    });
    assert.equal(cfgRes.ok, true);
    assert.equal(cfgRes.verified, true);
    assert.ok(cfgRes.preEditSnapshot?.path);
    assert.equal(settings.extension_settings.cfg.global.guidance_scale, 1.5);
    assert.equal(settings.extension_settings.cfg.global.negative_prompt, 'slop');
    assert.equal(settings.extension_settings.cfg.global.positive_prompt, '');

    // update_moving_ui preserves unrelated power_user fields
    const mui = await plane.manageAdvancedUi({
        action: 'update_moving_ui',
        movingUI: true,
        movingUIPreset: 'Compact',
        movingUIState: { leftNavPanel: { width: 320, left: 0 } },
        confirm: true,
    });
    assert.equal(mui.ok, true);
    assert.equal(mui.verified, true);
    assert.ok(mui.preEditSnapshot?.path);
    assert.equal(settings.power_user.theme, 'Nora Mobile Comfort');
    assert.equal(settings.power_user.movingUI, true);
    assert.equal(settings.power_user.movingUIPreset, 'Compact');
    assert.equal(settings.power_user.movingUIState.leftNavPanel.width, 320);
});

test('Tool 9: st.config.inspect (strictly read-only, zero password/secret/token/key/whitelist leakage)', async t => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-w2c-config-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const configPath = path.join(root, 'config.yaml');
    const yamlContent = [
        'dataRoot: ./data',
        'listen: true',
        'port: 8000',
        'basicAuthMode: true',
        'basicAuthUser:',
        '  username: admin-super-secret',
        '  password: SuperSecretPassword123!',
        'cookieSecret: top-secret-cookie-val',
        'whitelistMode: true',
        'whitelist:',
        '  - 10.20.30.40',
        '  - 127.0.0.1',
        'hostWhitelist:',
        '  enabled: true',
        '  hosts:',
        '    - secret-internal.example.com',
        'ssl:',
        '  enabled: false',
        '  keyPath: ./certs/privkey.pem',
        '  keyPassphrase: ssl-passphrase-xyz',
        'allowKeysExposure: false',
        'extensions:',
        '  enabled: true',
        '  autoUpdate: false',
        'performance:',
        '  lazyLoadCharacters: true',
        '  memoryCacheCapacity: 100mb',
        'requestProxy:',
        '  enabled: true',
        '  url: "socks5://proxyUser:ProxyPass999@proxy.example.com:1080"',
        '  bypass:',
        '    - localhost',
        'requestOverrides:',
        '  - hosts:',
        '      - api.example.com',
        '    headers:',
        '      Authorization: "Bearer super-secret-jwt-token"',
        '      X-Api-Key: "sk-override-secret-1234"',
        '      X-Custom-Safe: "ok"',
    ].join('\n') + '\n';
    await fs.writeFile(configPath, yamlContent, 'utf8');

    const httpMock = {
        async get(route) { throw new Error(`Unexpected GET ${route}`); },
        async post(route) { throw new Error(`Unexpected POST ${route}`); },
        async download(route) { throw new Error(`Unexpected download ${route}`); },
    };
    const plane = new StAdvancedModulesPlane({ stateRoot: root, userDataRoot: path.join(root, 'data'), uploadRoot: path.join(root, 'imports'), configPath }, httpMock);

    const inspected = await plane.inspectStConfig();
    assert.equal(inspected.ok, true);
    assert.equal(inspected.readOnly, true);
    assert.equal(inspected.secretsExcluded, true);
    assert.equal(inspected.highlights.port, 8000);
    assert.equal(inspected.highlights.listen, true);
    assert.equal(inspected.highlights.dataRoot, './data');
    assert.equal(inspected.highlights.enableExtensions, true);
    assert.equal(inspected.highlights.performance.lazyLoadCharacters, true);
    assert.equal(inspected.highlights.requestProxy.enabled, true);
    assert.equal(inspected.highlights.requestProxy.url, 'socks5://<REDACTED>@proxy.example.com:1080');

    const serialized = JSON.stringify(inspected);
    for (const secret of [
        'admin-super-secret',
        'SuperSecretPassword123!',
        'top-secret-cookie-val',
        '10.20.30.40',
        'secret-internal.example.com',
        'ssl-passphrase-xyz',
        'privkey.pem',
        'proxyUser',
        'ProxyPass999',
        'super-secret-jwt-token',
        'sk-override-secret-1234',
    ]) {
        assert.ok(!serialized.includes(secret), `st.config.inspect leaked sensitive value: ${secret}`);
    }
    assert.ok(inspected.redactedKeysCount >= 6);

    // File must remain untouched
    assert.equal(await fs.readFile(configPath, 'utf8'), yamlContent);
});

test('Stdio MCP Wave 2C policy: read-only mode allows read actions & st.config.inspect, blocks writes; operator mode enforces confirm & logs audits', async t => {
    const tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-w2c-stdio-')));
    t.after(() => fs.rm(tmp, { recursive: true, force: true }));
    const stRoot = path.join(tmp, 'st-app');
    const userDataRoot = path.join(tmp, 'vanilla-st', 'default-user');
    const configPath = path.join(tmp, 'vanilla-st-runtime', 'config.yaml');
    await fs.mkdir(stRoot, { recursive: true });
    await fs.mkdir(userDataRoot, { recursive: true });
    await fs.mkdir(path.dirname(configPath), { recursive: true });

    await fs.writeFile(path.join(stRoot, 'package.json'), JSON.stringify({ name: 'sillytavern', version: '1.19.1' }), 'utf8');

    let settings = {
        oai_settings: { bias_preset_selected: 'Default (none)', bias_presets: { 'Default (none)': [] } },
        extension_settings: {
            attachments: [],
            character_attachments: {},
            disabled_attachments: [],
            memory: { source: 'main', promptWords: 200 },
            vectors: { source: 'transformers', chunk_size: 400 },
            translate: { provider: 'google', target_language: 'zh-CN' },
            expressions: { api: 0 },
            expressionOverrides: [],
            cfg: { global: { guidance_scale: 1 } },
        },
        power_user: { movingUI: false, movingUIPreset: 'Default', movingUIState: {} },
    };

    const serverHttp = http.createServer((req, res) => {
        const chunks = [];
        req.on('data', c => chunks.push(c));
        req.on('end', () => {
            const url = req.url || '/';
            if (url === '/version') {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ pkgVersion: '1.19.1', gitBranch: 'release' }));
                return;
            }
            if (url === '/csrf-token') {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ token: 'csrf-w2c' }));
                return;
            }
            if (url === '/api/settings/get') {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ settings: JSON.stringify(settings) }));
                return;
            }
            if (url === '/api/settings/save') {
                settings = JSON.parse(Buffer.concat(chunks).toString('utf8'));
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ result: 'ok' }));
                return;
            }
            if (url === '/api/images/folders') {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify(['Alice']));
                return;
            }
            if (url === '/api/assets/get') {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ bgm: [], ambient: [], blip: [], live2d: [], vrm: { model: [], animation: [] } }));
                return;
            }
            res.writeHead(404);
            res.end();
        });
    });
    await new Promise(resolve => serverHttp.listen(0, '127.0.0.1', resolve));
    t.after(() => serverHttp.close());
    const port = serverHttp.address().port;
    const baseUrl = `http://127.0.0.1:${port}`;
    await fs.writeFile(configPath, [
        `port: ${port}`,
        `dataRoot: "${path.dirname(userDataRoot)}"`,
        'listen: false',
        'basicAuthUser:',
        '  username: admin',
        '  password: TopSecretStdioPassword!',
        'extensions:',
        '  enabled: true',
    ].join('\n') + '\n', 'utf8');

    const connectClient = async (mode) => {
        const transport = new StdioClientTransport({
            command: process.execPath,
            args: [path.join(mcpRoot, 'dist', 'server.js')],
            env: {
                PATH: process.env.PATH || '',
                ST_MCP_MODE: mode,
                ST_MCP_RUNTIME_MODE: 'vanilla-st',
                ST_MCP_STATE_ROOT: tmp,
                ST_MCP_ST_ROOT: stRoot,
                ST_MCP_USER_DATA_ROOT: userDataRoot,
                ST_MCP_CONFIG_PATH: configPath,
                ST_MCP_BASE_URL: baseUrl,
            },
            stderr: 'pipe',
        });
        const client = new Client({ name: `st-w2c-stdio-${mode}`, version: '0.1.0' });
        await client.connect(transport);
        t.after(() => client.close().catch(() => {}));
        return client;
    };

    // 1. Read-only mode
    const ro = await connectClient('read-only');
    const cfgInspect = JSON.parse((await ro.callTool({ name: 'st.config.inspect', arguments: {} })).content[0].text);
    assert.equal(cfgInspect.ok, true);
    assert.equal(cfgInspect.highlights.port, port);
    assert.ok(!JSON.stringify(cfgInspect).includes('TopSecretStdioPassword!'));

    const dbList = JSON.parse((await ro.callTool({ name: 'st.databank.manage', arguments: { action: 'list' } })).content[0].text);
    assert.equal(dbList.ok, true);

    const uiGet = JSON.parse((await ro.callTool({ name: 'st.advanced_ui.manage', arguments: { action: 'get' } })).content[0].text);
    assert.equal(uiGet.ok, true);

    const roWriteBlocked = JSON.parse((await ro.callTool({
        name: 'st.advanced_ui.manage',
        arguments: { action: 'update_cfg', cfg: { global: { guidance_scale: 2 } }, confirm: true },
    })).content[0].text);
    assert.equal(roWriteBlocked.ok, false);
    assert.equal(roWriteBlocked.code, 'NORA_READ_ONLY_DENIED');

    // 2. Operator mode
    const op = await connectClient('operator');
    const missingConfirm = JSON.parse((await op.callTool({
        name: 'st.advanced_ui.manage',
        arguments: { action: 'update_cfg', cfg: { global: { guidance_scale: 2 } } },
    })).content[0].text);
    assert.equal(missingConfirm.ok, false);
    assert.equal(missingConfirm.code, 'CONFIRMATION_REQUIRED');

    const opWrite = JSON.parse((await op.callTool({
        name: 'st.advanced_ui.manage',
        arguments: { action: 'update_cfg', cfg: { global: { guidance_scale: 2 } }, confirm: true },
    })).content[0].text);
    assert.equal(opWrite.ok, true);
    assert.equal(opWrite.verified, true);
    assert.ok(opWrite.preEditSnapshot?.path);

    // Audit log recorded st.config.inspect and st.advanced_ui.manage with zero secrets
    const auditRaw = await fs.readFile(path.join(tmp, 'logs', 'nora-mcp-ops.jsonl'), 'utf8');
    assert.ok(auditRaw.includes('"tool":"st.config.inspect"'));
    assert.ok(auditRaw.includes('"tool":"st.advanced_ui.manage"'));
    assert.ok(!auditRaw.includes('TopSecretStdioPassword!'));
});
