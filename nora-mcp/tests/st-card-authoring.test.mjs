import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

import {
    compileStatusBar,
    convertCharacterBookToWorldInfo,
    computeWorldbookEntriesDigest,
    buildAuthoredCardPng,
} from '../dist/st/card-authoring.js';
import { parseCardForPreflight } from '../dist/st/card-preflight.js';
import { isHeavyFrontendRegexScript } from '../dist/st/st-helpers.js';
import { VanillaStControlPlane } from '../dist/st/vanilla-control-plane.js';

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

function buildMinimalValidPng(width = 4, height = 4, rgb = [180, 90, 40]) {
    const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 8; // bit depth
    ihdr[9] = 2; // RGB
    const rowLen = 1 + width * 3;
    const raw = Buffer.alloc(rowLen * height);
    for (let y = 0; y < height; y++) {
        const base = y * rowLen;
        raw[base] = 0;
        for (let x = 0; x < width; x++) {
            raw[base + 1 + x * 3] = rgb[0];
            raw[base + 1 + x * 3 + 1] = rgb[1];
            raw[base + 1 + x * 3 + 2] = rgb[2];
        }
    }
    const idat = zlib.deflateSync(raw);
    return Buffer.concat([
        sig,
        pngChunk('IHDR', ihdr),
        pngChunk('IDAT', idat),
        pngChunk('IEND', Buffer.alloc(0)),
    ]);
}

function buildTestPngCard(cardObject) {
    const base = buildMinimalValidPng(2, 2);
    const iendStart = base.length - 12;
    const b64 = Buffer.from(JSON.stringify(cardObject), 'utf8').toString('base64');
    const textData = Buffer.concat([Buffer.from('chara', 'latin1'), Buffer.from([0]), Buffer.from(b64, 'latin1')]);
    return Buffer.concat([base.subarray(0, iendStart), pngChunk('tEXt', textData), base.subarray(iendStart)]);
}

function extractPngTextChunks(buf) {
    const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    assert.ok(buf.subarray(0, 8).equals(sig), 'PNG signature must match');
    const out = {};
    let ihdr = null;
    let offset = 8;
    while (offset < buf.length) {
        const len = buf.readUInt32BE(offset);
        const type = buf.subarray(offset + 4, offset + 8).toString('latin1');
        const data = buf.subarray(offset + 8, offset + 8 + len);
        const expectedCrc = buf.readUInt32BE(offset + 8 + len);
        const actualCrc = crc32(Buffer.concat([Buffer.from(type, 'latin1'), data]));
        assert.equal(expectedCrc, actualCrc, `CRC mismatch in chunk ${type}`);
        if (type === 'IHDR') {
            ihdr = { width: data.readUInt32BE(0), height: data.readUInt32BE(4) };
        }
        if (type === 'tEXt') {
            const sep = data.indexOf(0);
            const kw = data.subarray(0, sep).toString('latin1');
            const val = data.subarray(sep + 1).toString('latin1');
            out[kw] = val;
        }
        offset += 12 + len;
        if (type === 'IEND') break;
    }
    return { ihdr, text: out };
}

/**
 * Exact 1:1 port of SillyTavern 1.19.1 regexFromString + getRegexedString + runRegexScript
 * from public/scripts/utils.js & public/scripts/extensions/regex/engine.js.
 */
function stRegexFromString(input) {
    const m = input.match(/(\/?)(.+)\1([a-z]*)/i);
    if (!m) return null;
    if (m[3] && !/^(?!.*?(.).*?\1)[gmixXsuUAJ]+$/.test(m[3])) {
        return new RegExp(input);
    }
    return new RegExp(m[2], m[3]);
}

function stSimulateRegexEngine(scripts, rawString, placement, { isMarkdown = false, isPrompt = false, isEdit = false, depth } = {}) {
    let finalString = rawString;
    for (const script of scripts) {
        if (!script || script.disabled || !script.findRegex) continue;
        const applies =
            (script.markdownOnly && isMarkdown)
            || (script.promptOnly && isPrompt)
            || (!script.markdownOnly && !script.promptOnly && !isMarkdown && !isPrompt);
        if (!applies) continue;
        if (isEdit && !script.runOnEdit) continue;
        if (typeof depth === 'number') {
            if (!Number.isNaN(script.minDepth) && script.minDepth !== null && script.minDepth !== undefined && script.minDepth >= -1 && depth < script.minDepth) {
                continue;
            }
            if (!Number.isNaN(script.maxDepth) && script.maxDepth !== null && script.maxDepth !== undefined && script.maxDepth >= 0 && depth > script.maxDepth) {
                continue;
            }
        }
        if (!Array.isArray(script.placement) || !script.placement.includes(placement)) continue;
        const re = stRegexFromString(script.findRegex);
        assert.ok(re, `Regex failed to compile via ST regexFromString: ${script.findRegex}`);
        finalString = finalString.replace(re, function (...args) {
            const replaceStr = script.replaceString.replace(/{{match}}/gi, '$0');
            return replaceStr.replaceAll(/\$(\d+)|\$<([^>]+)>/g, (_, num, groupName) => {
                let matched;
                if (num) matched = args[Number(num)];
                else if (groupName) {
                    const groups = args[args.length - 1];
                    matched = groups && typeof groups === 'object' ? groups[groupName] : '';
                }
                return matched || '';
            });
        });
    }
    return finalString;
}

function createFullMockStBackend({ shallowAll = false } = {}) {
    const characters = new Map();
    const worldbooks = new Map();
    let settings = {
        extension_settings: {
            disabledExtensions: [],
            character_allowed_regex: [],
            regex: [],
        },
    };
    const editAvatarCalls = [];
    const worldEditCalls = [];

    const http = {
        get: async (route) => {
            if (route === '/api/extensions/discover') {
                return [{ type: 'system', name: 'regex' }];
            }
            throw new Error(`Unexpected GET ${route}`);
        },
        post: async (route, body) => {
            if (route === '/api/characters/import') {
                assert.ok(body instanceof FormData, '/api/characters/import must use FormData');
                const file = body.get('avatar');
                const fileType = body.get('file_type');
                const buf = Buffer.from(await file.arrayBuffer());
                let parsed;
                if (fileType === 'png') {
                    const { text } = extractPngTextChunks(buf);
                    const rawB64 = text.ccv3 || text.chara;
                    parsed = JSON.parse(Buffer.from(rawB64, 'base64').toString('utf8'));
                } else {
                    parsed = JSON.parse(buf.toString('utf8'));
                }
                const data = parsed.data || parsed;
                const baseName = String(data.name || parsed.name || 'Character').trim();
                let candidate = baseName;
                let n = 1;
                while (characters.has(`${candidate}.png`)) {
                    candidate = `${baseName} ${n}`;
                    n += 1;
                }
                const avatar = `${candidate}.png`;
                const stored = {
                    avatar,
                    name: baseName,
                    description: data.description || '',
                    personality: data.personality || '',
                    scenario: data.scenario || '',
                    first_mes: data.first_mes || '',
                    mes_example: data.mes_example || '',
                    creatorcomment: data.creator_notes || '',
                    data: structuredClone(data),
                };
                characters.set(avatar, stored);
                return { file_name: candidate };
            }
            if (route === '/api/characters/all') {
                return [...characters.values()].map((c) => shallowAll
                    ? { avatar: c.avatar, name: c.name, shallow: true }
                    : structuredClone(c));
            }
            if (route === '/api/characters/get') {
                const found = characters.get(body.avatar_url);
                if (!found) return { error: true };
                return structuredClone(found);
            }
            if (route === '/api/characters/merge-attributes') {
                const found = characters.get(body.avatar);
                assert.ok(found, `merge-attributes target missing: ${body.avatar}`);
                if (body.data && typeof body.data === 'object') {
                    found.data = {
                        ...found.data,
                        ...body.data,
                        extensions: {
                            ...(found.data?.extensions || {}),
                            ...(body.data.extensions || {}),
                        },
                    };
                }
                return 'OK';
            }
            if (route === '/api/characters/edit-avatar') {
                assert.ok(body instanceof FormData, '/api/characters/edit-avatar must use FormData');
                const avatarUrl = body.get('avatar_url');
                const file = body.get('avatar');
                const bytes = Buffer.from(await file.arrayBuffer());
                assert.ok(characters.has(avatarUrl), `edit-avatar target missing: ${avatarUrl}`);
                editAvatarCalls.push({ avatarUrl, fileName: file.name, bytesLength: bytes.length, bytes });
                return 'OK';
            }
            if (route === '/api/worldinfo/list') {
                return [...worldbooks.keys()].map((name) => ({ file_id: name, name, extensions: {} }));
            }
            if (route === '/api/worldinfo/get') {
                return structuredClone(worldbooks.get(body.name) || { entries: {} });
            }
            if (route === '/api/worldinfo/edit') {
                worldEditCalls.push({ name: body.name, data: structuredClone(body.data) });
                worldbooks.set(body.name, structuredClone(body.data));
                return { ok: true };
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
    };

    return {
        http,
        characters,
        worldbooks,
        getSettings: () => settings,
        editAvatarCalls,
        worldEditCalls,
    };
}

test('US-003: convertCharacterBookToWorldInfo matches upstream ST 1.19.1 semantics 1:1 and st.character.import auto-extracts, reuses idempotently, and disambiguates collisions without overwriting', async t => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'nora-wb-import-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const uploadRoot = path.join(root, 'imports');
    await fs.mkdir(uploadRoot, { recursive: true });

    // 1. Direct unit check of convertCharacterBookToWorldInfo 1:1 fields
    const rawBook = {
        name: '雾港档案',
        entries: [
            {
                id: 7,
                keys: ['雾港', '灯塔'],
                secondary_keys: ['旧码头'],
                comment: '地标设定',
                content: '雾港北侧有一座废弃灯塔。',
                constant: false,
                selective: true,
                insertion_order: 120,
                enabled: true,
                position: 'before_char',
                extensions: {
                    depth: 3,
                    role: 1,
                    selectiveLogic: 3,
                    exclude_recursion: true,
                    prevent_recursion: true,
                    delay_until_recursion: true,
                    probability: 85,
                    useProbability: true,
                    sticky: 2,
                    cooldown: 1,
                    delay: 4,
                    group: 'loc',
                    group_override: true,
                    group_weight: 50,
                    triggers: ['normal'],
                    ignore_budget: true,
                },
            },
            {
                keys: ['禁区'],
                content: '不可踏入的港口地下室。',
                enabled: false,
                insertion_order: 200,
                position: 'after_char',
            },
            {
                keys: ['常驻规则'],
                content: '全城终年浓雾弥漫。',
                constant: true,
                enabled: true,
                insertion_order: 50,
                extensions: { position: 4, depth: 2 },
            },
        ],
    };

    const converted = convertCharacterBookToWorldInfo(rawBook);
    assert.ok(converted);
    assert.deepEqual(converted.originalData.name, '雾港档案');
    const e7 = converted.entries['7'];
    assert.equal(e7.uid, 7);
    assert.deepEqual(e7.key, ['雾港', '灯塔']);
    assert.deepEqual(e7.keysecondary, ['旧码头']);
    assert.equal(e7.comment, '地标设定');
    assert.equal(e7.content, '雾港北侧有一座废弃灯塔。');
    assert.equal(e7.constant, false);
    assert.equal(e7.selective, true);
    assert.equal(e7.order, 120);
    assert.equal(e7.position, 0); // before_char -> 0
    assert.equal(e7.disable, false); // !enabled
    assert.equal(e7.depth, 3);
    assert.equal(e7.role, 1);
    assert.equal(e7.selectiveLogic, 3);
    assert.equal(e7.excludeRecursion, true);
    assert.equal(e7.preventRecursion, true);
    assert.equal(e7.delayUntilRecursion, true);
    assert.equal(e7.probability, 85);
    assert.equal(e7.useProbability, true);
    assert.equal(e7.sticky, 2);
    assert.equal(e7.cooldown, 1);
    assert.equal(e7.delay, 4);
    assert.equal(e7.group, 'loc');
    assert.equal(e7.groupOverride, true);
    assert.equal(e7.groupWeight, 50);
    assert.deepEqual(e7.triggers, ['normal']);
    assert.equal(e7.ignoreBudget, true);

    const e1 = converted.entries['1'];
    assert.equal(e1.uid, 1);
    assert.equal(e1.position, 1); // after_char -> 1
    assert.equal(e1.disable, true); // enabled: false -> disable: true

    const e2 = converted.entries['2'];
    assert.equal(e2.position, 4); // extensions.position overrides
    assert.equal(e2.depth, 2);
    assert.equal(e2.constant, true);

    // Digest stability check
    assert.equal(
        computeWorldbookEntriesDigest(converted.entries),
        computeWorldbookEntriesDigest(structuredClone(converted.entries)),
    );

    // 2. End-to-end importCharacter with shallow:true /api/characters/all
    const backend = createFullMockStBackend({ shallowAll: true });
    const plane = new VanillaStControlPlane({
        stateRoot: root,
        stRoot: root,
        userDataRoot: root,
        uploadRoot,
        gitTimeoutMs: 60000,
    }, backend.http);

    const cardA = {
        spec: 'chara_card_v2',
        spec_version: '2.0',
        data: {
            name: '沈雾',
            description: '雾港守灯人',
            first_mes: '海风很冷，进屋吧。',
            character_book: rawBook,
            extensions: {},
        },
    };
    const pngAPath = path.join(uploadRoot, 'shenwu.png');
    await fs.writeFile(pngAPath, buildTestPngCard(cardA));

    // First import: extracts worldbook '雾港档案' and binds data.extensions.world
    const res1 = await plane.importCharacter({ filePath: pngAPath, confirm: true });
    assert.equal(res1.ok, true);
    assert.equal(res1.worldbook, '雾港档案');
    assert.equal(res1.worldbookExtracted, true);
    assert.equal(res1.worldbookBound, true);
    assert.equal(res1.worldbookEntryCount, 3);
    assert.ok(backend.worldbooks.has('雾港档案'));
    assert.equal(Object.keys(backend.worldbooks.get('雾港档案').entries).length, 3);
    assert.equal(backend.characters.get(res1.avatar).data.extensions.world, '雾港档案');

    // Second import of identical card (JSON format): idempotently reuses '雾港档案' without creating (2)
    const jsonAPath = path.join(uploadRoot, 'shenwu-dup.json');
    await fs.writeFile(jsonAPath, JSON.stringify(cardA, null, 2));
    const editsBeforeDup = backend.worldEditCalls.length;
    const res2 = await plane.importCharacter({ filePath: jsonAPath, confirm: true });
    assert.equal(res2.ok, true);
    assert.equal(res2.worldbook, '雾港档案');
    assert.equal(res2.worldbookExtracted, false);
    assert.equal(res2.worldbookBound, true);
    assert.equal(res2.worldbookEntryCount, 3);
    assert.equal(backend.worldEditCalls.length, editsBeforeDup, 'Idempotent reuse must NOT overwrite worldbook');
    assert.equal(backend.characters.get(res2.avatar).data.extensions.world, '雾港档案');

    // Third import: DIFFERENT card with SAME worldbook name '雾港档案' -> must allocate '雾港档案 (2)' and NEVER overwrite original
    const cardB = {
        spec: 'chara_card_v2',
        spec_version: '2.0',
        data: {
            name: '顾澜',
            description: '来自另一平行世界的雾港侦探',
            first_mes: '这份案卷不对劲。',
            character_book: {
                name: '雾港档案',
                entries: [
                    {
                        id: 0,
                        keys: ['案卷', '失踪案'],
                        content: '平行世界的失踪案卷内容。',
                        enabled: true,
                        insertion_order: 100,
                        position: 'before_char',
                    },
                ],
            },
            extensions: {},
        },
    };
    const pngBPath = path.join(uploadRoot, 'gulan.png');
    await fs.writeFile(pngBPath, buildTestPngCard(cardB));
    const res3 = await plane.importCharacter({ filePath: pngBPath, confirm: true });
    assert.equal(res3.ok, true);
    assert.equal(res3.worldbook, '雾港档案 (2)');
    assert.equal(res3.worldbookExtracted, true);
    assert.equal(res3.worldbookBound, true);
    assert.equal(res3.worldbookEntryCount, 1);
    assert.equal(backend.characters.get(res3.avatar).data.extensions.world, '雾港档案 (2)');
    // Original book completely untouched!
    assert.equal(Object.keys(backend.worldbooks.get('雾港档案').entries).length, 3);
    assert.equal(backend.worldbooks.get('雾港档案').entries['7'].content, '雾港北侧有一座废弃灯塔。');
});

test('US-001: st.card.create enforces confirm:true, sensitive-field blocking, and static validation with zero ST writes on failure', async t => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'nora-card-validate-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const uploadRoot = path.join(root, 'imports');
    await fs.mkdir(uploadRoot, { recursive: true });

    const backend = createFullMockStBackend();
    const plane = new VanillaStControlPlane({
        stateRoot: root,
        stRoot: root,
        userDataRoot: root,
        uploadRoot,
        gitTimeoutMs: 60000,
    }, backend.http);

    const validBase = {
        name: '林晚',
        description: '旧书店老板，嘴硬心软。',
        firstMes: '门铃响了，她头也不抬地翻过一页书。',
        confirm: true,
    };

    // 1. Missing confirm: true -> CONFIRMATION_REQUIRED
    await assert.rejects(
        plane.createAuthoredCard({ ...validBase, confirm: false }),
        { code: 'CONFIRMATION_REQUIRED' },
    );

    // 2. Sensitive value or key -> NORA_SENSITIVE_FIELD_DENIED
    await assert.rejects(
        plane.createAuthoredCard({ ...validBase, description: 'Secret token sk-live-999999999' }),
        { code: 'NORA_SENSITIVE_FIELD_DENIED' },
    );
    await assert.rejects(
        plane.createAuthoredCard({
            ...validBase,
            worldbook: {
                entries: [{ keys: ['书店'], content: '正常内容', extensions: { apiKey: 'hidden' } }],
            },
        }),
        { code: 'NORA_SENSITIVE_FIELD_DENIED' },
    );

    // 3. Empty required fields -> NORA_CARD_VALIDATION_FAILED
    await assert.rejects(
        plane.createAuthoredCard({ ...validBase, name: '   ' }),
        { code: 'NORA_CARD_VALIDATION_FAILED' },
    );
    await assert.rejects(
        plane.createAuthoredCard({ ...validBase, description: '' }),
        { code: 'NORA_CARD_VALIDATION_FAILED' },
    );
    await assert.rejects(
        plane.createAuthoredCard({ ...validBase, firstMes: '\n  ' }),
        { code: 'NORA_CARD_VALIDATION_FAILED' },
    );

    // 4. Worldbook empty content, missing keys on enabled green-light entry, generic stopword triggers
    await assert.rejects(
        plane.createAuthoredCard({
            ...validBase,
            worldbook: { entries: [{ keys: ['书店'], content: '   ' }] },
        }),
        { code: 'NORA_CARD_VALIDATION_FAILED' },
    );
    await assert.rejects(
        plane.createAuthoredCard({
            ...validBase,
            worldbook: { entries: [{ keys: [], content: '没有关键词的绿灯条目' }] },
        }),
        { code: 'NORA_CARD_VALIDATION_FAILED' },
    );
    for (const stopword of ['的', '了', '是', '在', '有']) {
        await assert.rejects(
            plane.createAuthoredCard({
                ...validBase,
                worldbook: { entries: [{ keys: ['旧书店', stopword], content: '包含泛停用词' }] },
            }),
            { code: 'NORA_CARD_VALIDATION_FAILED' },
        );
    }

    // 5. Invalid regex syntax & unsafe <script> injection
    await assert.rejects(
        plane.createAuthoredCard({
            ...validBase,
            regexScripts: [{ scriptName: 'Bad', findRegex: '/[unclosed(/g', replaceString: 'ok' }],
        }),
        { code: 'NORA_CARD_VALIDATION_FAILED' },
    );
    await assert.rejects(
        plane.createAuthoredCard({
            ...validBase,
            regexScripts: [{ scriptName: 'XSS', findRegex: '/foo/g', replaceString: '<script>alert(1)</script>' }],
        }),
        { code: 'NORA_CARD_VALIDATION_FAILED' },
    );

    // Zero ST mutations happened across all failed validations
    assert.equal(backend.characters.size, 0);
    assert.equal(backend.worldbooks.size, 0);
});

test('US-001: st.card.create atomically builds dual-metadata PNG backup, imports, binds worldbook, supports PNG & non-PNG custom avatars, and verifies readback', async t => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'nora-card-create-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const uploadRoot = path.join(root, 'imports');
    await fs.mkdir(uploadRoot, { recursive: true });

    const backend = createFullMockStBackend({ shallowAll: true });
    const plane = new VanillaStControlPlane({
        stateRoot: root,
        stRoot: root,
        userDataRoot: root,
        uploadRoot,
        gitTimeoutMs: 60000,
    }, backend.http);

    // 1. Default generated PNG cover + worldbook with alias fields
    const res = await plane.createAuthoredCard({
        name: '苏瓷',
        description: '江南古镇修瓷师，指尖常沾釉料。',
        personality: '安静、细致、偶尔冷幽默',
        scenario: '梅雨季的青石巷老作坊',
        firstMes: '雨点敲着瓦檐，她把半截残瓷推到灯下。',
        alternateGreetings: ['傍晚收摊前，她递给你一杯温热的桂花茶。'],
        tags: ['古风', '慢热'],
        worldbook: {
            name: '青瓷坊设定',
            entries: [
                {
                    key: ['青瓷坊', '作坊'],
                    keysecondary: ['窑炉'],
                    content: '作坊后院保留着一座百年柴窑。',
                    comment: '作坊背景',
                    order: 110,
                    enabled: true,
                },
                {
                    keys: ['常驻氛围'],
                    content: '江南梅雨季空气湿润，带着松烟与青苔气味。',
                    constant: true,
                    insertionOrder: 50,
                },
                {
                    keys: ['停用草稿'],
                    content: '暂时关闭的设定草稿。',
                    disable: true,
                },
            ],
        },
        confirm: true,
    });

    assert.equal(res.ok, true);
    assert.equal(res.verified, true);
    assert.equal(res.reloadRequired, true);
    assert.equal(res.avatar, '苏瓷.png');
    assert.equal(res.characterName, '苏瓷');
    assert.equal(res.worldbook, '青瓷坊设定');
    assert.equal(res.worldbookEntryCount, 3);
    assert.equal(res.regexScriptCount, 0);
    assert.equal(res.statusBarEnabled, false);
    assert.ok(res.artifactPath.startsWith(path.join(uploadRoot, 'authored') + path.sep));
    assert.ok(res.artifactPath.endsWith('.png'));

    // Verify backup PNG permissions (0o600), dual tEXt metadata (chara V2 + ccv3 V3), and preflight compatibility
    const stat = await fs.stat(res.artifactPath);
    assert.equal(stat.mode & 0o777, 0o600);
    const pngBytes = await fs.readFile(res.artifactPath);
    const { text } = extractPngTextChunks(pngBytes);
    assert.ok(text.chara, 'Generated PNG must include chara (V2) chunk');
    assert.ok(text.ccv3, 'Generated PNG must include ccv3 (V3) chunk');
    const v2 = JSON.parse(Buffer.from(text.chara, 'base64').toString('utf8'));
    const v3 = JSON.parse(Buffer.from(text.ccv3, 'base64').toString('utf8'));
    assert.equal(v2.spec, 'chara_card_v2');
    assert.equal(v3.spec, 'chara_card_v3');
    assert.equal(v2.data.creator, 'Nora');
    assert.equal(v2.data.character_version, '1.0');
    assert.equal(v2.data.character_book.entries.length, 3);

    const preflight = await parseCardForPreflight(res.artifactPath);
    assert.equal(preflight.cardName, '苏瓷');
    assert.equal(preflight.hasWorldbook, true);
    assert.equal(preflight.worldbookEntryCount, 3);

    // Verify ST backend state & pre-edit snapshot
    assert.equal(backend.characters.get('苏瓷.png').data.extensions.world, '青瓷坊设定');
    assert.equal(Object.keys(backend.worldbooks.get('青瓷坊设定').entries).length, 3);
    assert.equal(backend.worldbooks.get('青瓷坊设定').entries['2'].disable, true);
    assert.ok(res.preEditSnapshot?.path);
    await fs.access(res.preEditSnapshot.path);

    // 2. Custom PNG avatarFilePath -> reused directly (zero /api/characters/edit-avatar call)
    const customPngPath = path.join(uploadRoot, 'custom-cover.png');
    await fs.writeFile(customPngPath, buildMinimalValidPng(17, 23, [10, 200, 120]));
    const resPng = await plane.createAuthoredCard({
        name: '青岚',
        description: '山间茶寮掌柜',
        firstMes: '刚沏好的明前龙井，坐下喝一杯？',
        avatarFilePath: customPngPath,
        confirm: true,
    });
    assert.equal(resPng.ok, true);
    assert.equal(backend.editAvatarCalls.length, 0, 'Custom PNG should be embedded directly without edit-avatar');
    const customArtifact = extractPngTextChunks(await fs.readFile(resPng.artifactPath));
    assert.equal(customArtifact.ihdr.width, 17);
    assert.equal(customArtifact.ihdr.height, 23);
    assert.ok(customArtifact.text.chara && customArtifact.text.ccv3);

    // 3. Custom JPEG avatarFilePath -> default PNG import + follow-up /api/characters/edit-avatar
    const customJpgPath = path.join(uploadRoot, 'custom-cover.jpg');
    const fakeJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9]);
    await fs.writeFile(customJpgPath, fakeJpeg);
    const resJpg = await plane.createAuthoredCard({
        name: '云栖',
        description: '夜航船长',
        firstMes: '甲板风大，抓紧栏杆。',
        avatarFilePath: customJpgPath,
        confirm: true,
    });
    assert.equal(resJpg.ok, true);
    assert.equal(backend.editAvatarCalls.length, 1, 'Non-PNG custom avatar must invoke /api/characters/edit-avatar after import');
    assert.equal(backend.editAvatarCalls[0].avatarUrl, resJpg.avatar);
    assert.equal(backend.editAvatarCalls[0].bytesLength, fakeJpeg.length);
});

test('US-002: zero-plugin native <StatusData> compiler auto-appends floor-0 block, merges @D 0 depth_prompt, compiles <1900-char 3-stage regex, and renders/falls back/prunes under ST engine semantics', async t => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'nora-statusbar-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const uploadRoot = path.join(root, 'imports');
    await fs.mkdir(uploadRoot, { recursive: true });

    const backend = createFullMockStBackend({ shallowAll: true });
    const plane = new VanillaStControlPlane({
        stateRoot: root,
        stRoot: root,
        userDataRoot: root,
        uploadRoot,
        gitTimeoutMs: 60000,
    }, backend.http);

    const statusBar = {
        title: '林晚 · 心绪面板',
        theme: 'warm-tavern',
        fields: [
            { label: '好感度', initialValue: '45/100（克制礼貌）', hint: '0-100，随互动缓慢变化' },
            { label: '怀疑值', initialValue: '20%', hint: '对玩家来意的戒心' },
            { label: '心口不一', initialValue: '嘴上嫌你吵，心里记得你不喝冰水' },
        ],
    };

    const res = await plane.createAuthoredCard({
        name: '林晚',
        description: '古书店老板，外表冷淡。',
        firstMes: '她把雨伞放到门口，抬眼看了你一下。',
        alternateGreetings: [
            '她正擦着玻璃柜，回头挑眉看你。',
            '已经自带状态块的开场白。\n\n<StatusData>\n好感度: 60/100\n怀疑值: 5%\n心口不一: 早就等你了\n</StatusData>',
        ],
        depthPrompt: {
            prompt: '文风保持克制细腻，多用动作与神态描写。',
        },
        statusBar,
        confirm: true,
    });

    assert.equal(res.ok, true);
    assert.equal(res.verified, true);
    assert.equal(res.statusBarEnabled, true);
    assert.equal(res.regexScriptCount, 3);
    assert.equal(res.regexAllowed, true);
    assert.ok(backend.getSettings().extension_settings.character_allowed_regex.includes(res.avatar));

    const stored = backend.characters.get(res.avatar);
    const data = stored.data;

    // 1. Floor 0 first_mes & alternate_greetings auto-populated without duplicating existing block
    assert.match(data.first_mes, /<StatusData>[\s\S]*好感度: 45\/100（克制礼貌）[\s\S]*<\/StatusData>/);
    assert.match(data.alternate_greetings[0], /<StatusData>[\s\S]*心口不一: 嘴上嫌你吵，心里记得你不喝冰水[\s\S]*<\/StatusData>/);
    assert.equal((data.alternate_greetings[1].match(/<StatusData>/g) || []).length, 1, 'Existing <StatusData> block must not be duplicated');

    // 2. depth_prompt @D 0 system safely preserves author depthPrompt AND appends StatusData contract
    assert.equal(data.extensions.depth_prompt.depth, 0);
    assert.equal(data.extensions.depth_prompt.role, 'system');
    assert.match(data.extensions.depth_prompt.prompt, /文风保持克制细腻/);
    assert.match(data.extensions.depth_prompt.prompt, /<StatusData>/);
    assert.match(data.extensions.depth_prompt.prompt, /好感度/);
    assert.match(data.extensions.depth_prompt.prompt, /怀疑值/);

    // 3. Three-stage regex scripts constraints (<1900 chars, non-heavy-frontend, zero script/external URLs)
    const scripts = data.extensions.regex_scripts;
    assert.equal(scripts.length, 3);
    for (const script of scripts) {
        assert.ok(script.replaceString.length < 1900, `replaceString must stay < 1900 chars, got ${script.replaceString.length}`);
        assert.equal(isHeavyFrontendRegexScript(script), false, 'Must NEVER trigger HEAVY_FRONTEND_REGEX_PROTECTED');
        assert.doesNotMatch(script.replaceString, /<script|javascript:|https?:\/\/|localStorage|sessionStorage|document\.cookie/i);
        assert.deepEqual(script.placement, [2]);
    }
    assert.equal(scripts[0].markdownOnly, true);
    assert.equal(scripts[0].promptOnly, false);
    assert.equal(scripts[0].runOnEdit, true);
    assert.equal(scripts[1].markdownOnly, true);
    assert.equal(scripts[1].promptOnly, false);
    assert.equal(scripts[2].markdownOnly, false);
    assert.equal(scripts[2].promptOnly, true);
    assert.equal(scripts[2].minDepth, 6);

    // 4. Simulate ST 1.19.1 regex engine on Floor 0 first_mes
    const renderedFloor0 = stSimulateRegexEngine(scripts, data.first_mes, 2, { isMarkdown: true, depth: 0 });
    assert.ok(!renderedFloor0.includes('<StatusData>'), 'Floor 0 must NOT leak raw <StatusData> tag');
    assert.ok(!renderedFloor0.includes('</StatusData>'), 'Floor 0 must NOT leak raw </StatusData> tag');
    assert.match(renderedFloor0, /林晚 · 心绪面板/);
    assert.match(renderedFloor0, /好感度/);
    assert.match(renderedFloor0, /45\/100（克制礼貌）/);
    assert.match(renderedFloor0, /嘴上嫌你吵，心里记得你不喝冰水/);

    // 5. Simulate model output with full-width colons, bullet prefixes, bold labels, blank lines
    const variantOutput = '她轻轻叹了口气。\n\n<StatusData>\n- **好感度**：52/100\n\n• 怀疑值：15%\n* 心口不一: 其实有点开心\n</StatusData>';
    const renderedVariant = stSimulateRegexEngine(scripts, variantOutput, 2, { isMarkdown: true, depth: 0 });
    assert.ok(!renderedVariant.includes('<StatusData>'));
    assert.match(renderedVariant, /52\/100/);
    assert.match(renderedVariant, /15%/);
    assert.match(renderedVariant, /其实有点开心/);

    // 6. Simulate weak model drifted / reordered output -> fallback regex renders cleanly with ZERO raw tags
    const driftedOutput = '她转过身。\n\n<StatusData>\n心口不一: 顺序写乱了\n好感度: 48\n额外备注: 下雨了\n</StatusData>';
    const renderedDrifted = stSimulateRegexEngine(scripts, driftedOutput, 2, { isMarkdown: true, depth: 0 });
    assert.ok(!renderedDrifted.includes('<StatusData>'), 'Fallback regex must eliminate raw <StatusData>');
    assert.ok(!renderedDrifted.includes('</StatusData>'), 'Fallback regex must eliminate raw </StatusData>');
    assert.match(renderedDrifted, /顺序写乱了/);
    assert.match(renderedDrifted, /额外备注/);

    // 7. Prompt history pruning: preserved at depth 5, stripped at depth 6
    const promptAt5 = stSimulateRegexEngine(scripts, data.first_mes, 2, { isPrompt: true, depth: 5 });
    assert.match(promptAt5, /<StatusData>/, 'Depth 5 (< minDepth 6) must retain <StatusData> for recent continuity');
    const promptAt6 = stSimulateRegexEngine(scripts, data.first_mes, 2, { isPrompt: true, depth: 6 });
    assert.ok(!promptAt6.includes('<StatusData>'), 'Depth 6 (>= minDepth 6) must strip <StatusData> from prompt');
    assert.match(promptAt6, /她把雨伞放到门口/);

    // 8. Worst-case 8 fields with max-length labels & HTML/regex special characters ($1, (), /) stays < 1900 chars and escapes HTML
    const maxCompiled = compileStatusBar({
        title: 'A<script>&"$1Title"',
        theme: 'glass-light',
        hideHistoryFromDepth: 3,
        fields: Array.from({ length: 8 }, (_, idx) => ({
            label: `字段(${idx + 1})/$1_<>&"长标签测试二十八字`,
            initialValue: `初值_${idx + 1}`,
        })),
    }, 'TestCard');
    assert.equal(maxCompiled.regexScripts.length, 3);
    assert.equal(maxCompiled.regexScripts[2].minDepth, 3);
    for (const s of maxCompiled.regexScripts) {
        assert.ok(s.replaceString.length < 1900, `Max 8-field replaceString must stay < 1900 chars, got ${s.replaceString.length}`);
        assert.equal(isHeavyFrontendRegexScript(s), false);
        assert.ok(!s.replaceString.includes('<script>'), 'HTML special characters in title/labels must be escaped');
        assert.ok(!s.replaceString.includes('$1Title'), 'Literal $1 in title must be escaped as &#36;1 so runRegexScript does not interpolate it');
    }
    const maxRendered = stSimulateRegexEngine(maxCompiled.regexScripts, maxCompiled.initialBlock, 2, { isMarkdown: true, depth: 0 });
    assert.ok(!maxRendered.includes('<StatusData>'));
    assert.match(maxRendered, /&#36;1Title/);
    assert.match(maxRendered, /初值_8/);

    // Also verify buildAuthoredCardPng helper generates clean dual metadata even standalone
    const standalonePng = buildAuthoredCardPng({
        spec: 'chara_card_v2',
        spec_version: '2.0',
        name: 'Test',
        data: { name: 'Test', description: 'Desc', first_mes: 'Hi' },
    });
    const standaloneParsed = extractPngTextChunks(standalonePng);
    assert.ok(standaloneParsed.text.chara && standaloneParsed.text.ccv3);
});
