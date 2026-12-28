import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

import { StAdvancedModulesPlane } from '../dist/st/advanced-modules-plane.js';
import { VanillaStControlPlane } from '../dist/st/vanilla-control-plane.js';
import { StPresetsRegexQrPlane } from '../dist/st/presets-regex-qr-plane.js';
import { StInspectionPlane } from '../dist/st/inspection-plane.js';
import { StCharacterWorldbookPlane } from '../dist/st/character-worldbook-plane.js';
import {
    generateDefaultCoverPng,
    buildAuthoredCardPng,
    validateAndPrepareAuthoredCard,
    hasPlaceholderAvatarMarker,
    NORA_PLACEHOLDER_AVATAR_KEYWORD,
} from '../dist/st/card-authoring.js';
import {
    ST_SUMMARIZE_DEFAULT_SETTINGS,
    ST_VECTORS_DEFAULT_SETTINGS,
    ST_TRANSLATE_DEFAULT_SETTINGS,
    ST_SPRITES_DEFAULT_SETTINGS,
    ST_CFG_DEFAULT_SETTINGS,
    ST_THEME_DEFAULT_SETTINGS,
    ST_PRESET_ALLOWED_KEYS_BY_API,
} from '../dist/st/st-builtin-defaults.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MCP_ROOT = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(MCP_ROOT, '..');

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

function buildMinimalPng(rgb = [80, 120, 200]) {
    const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(2, 0);
    ihdr.writeUInt32BE(2, 4);
    ihdr[8] = 8;
    ihdr[9] = 2;
    const raw = Buffer.alloc((1 + 2 * 3) * 2);
    for (let y = 0; y < 2; y++) {
        const base = y * 7;
        raw[base] = 0;
        for (let x = 0; x < 2; x++) {
            raw[base + 1 + x * 3] = rgb[0];
            raw[base + 1 + x * 3 + 1] = rgb[1];
            raw[base + 1 + x * 3 + 2] = rgb[2];
        }
    }
    return Buffer.concat([
        sig,
        pngChunk('IHDR', ihdr),
        pngChunk('IDAT', zlib.deflateSync(raw)),
        pngChunk('IEND', Buffer.alloc(0)),
    ]);
}

function extractPngTextChunks(buf) {
    const out = {};
    let offset = 8;
    while (offset + 12 <= buf.length) {
        const len = buf.readUInt32BE(offset);
        const type = buf.subarray(offset + 4, offset + 8).toString('latin1');
        const data = buf.subarray(offset + 8, offset + 8 + len);
        if (type === 'tEXt') {
            const sep = data.indexOf(0);
            if (sep >= 0) {
                out[data.subarray(0, sep).toString('latin1')] = data.subarray(sep + 1).toString('latin1');
            }
        }
        offset += 12 + len;
        if (type === 'IEND') break;
    }
    return out;
}

function parsePaxRecords(buf) {
    const records = {};
    const text = buf.toString('utf8');
    let i = 0;
    while (i < text.length) {
        const sp = text.indexOf(' ', i);
        if (sp < 0) break;
        const len = Number(text.slice(i, sp));
        if (!Number.isSafeInteger(len) || len <= 0) break;
        const entry = text.slice(sp + 1, i + len - 1);
        const eq = entry.indexOf('=');
        if (eq > 0) records[entry.slice(0, eq)] = entry.slice(eq + 1);
        i += len;
    }
    return records;
}

function readTarGzFiles(archivePath) {
    const tarBuf = zlib.gunzipSync(fsSync.readFileSync(archivePath));
    const files = new Map();
    let offset = 0;
    let nextPax = null;
    let nextLongName = null;
    while (offset + 512 <= tarBuf.length) {
        const header = tarBuf.subarray(offset, offset + 512);
        let allZero = true;
        for (let i = 0; i < 512; i++) {
            if (header[i] !== 0) { allZero = false; break; }
        }
        if (allZero) break;
        const typeflag = String.fromCharCode(header[156]);
        const sizeField = header.subarray(124, 136).toString('latin1').replace(/\0.*$/, '').trim();
        let size = sizeField ? parseInt(sizeField, 8) : 0;
        if (nextPax?.size !== undefined) size = Number(nextPax.size);
        const rawName = header.subarray(0, 100).toString('utf8').replace(/\0.*$/, '');
        const rawPrefix = header.subarray(345, 500).toString('utf8').replace(/\0.*$/, '');
        let name = rawPrefix ? `${rawPrefix}/${rawName}` : rawName;
        if (nextLongName !== null) name = nextLongName;
        if (nextPax?.path !== undefined) name = nextPax.path;

        const dataStart = offset + 512;
        const dataEnd = dataStart + size;
        const payload = tarBuf.subarray(dataStart, dataEnd);
        offset = dataStart + Math.ceil(size / 512) * 512;

        if (typeflag === 'g') continue;
        if (typeflag === 'x') {
            nextPax = parsePaxRecords(payload);
            continue;
        }
        if (typeflag === 'L') {
            nextLongName = payload.toString('utf8').replace(/\0+$/, '');
            continue;
        }
        nextPax = null;
        nextLongName = null;
        if (typeflag === '0' || typeflag === '\0') {
            const normalized = name.replace(/^\.\//, '');
            const slash = normalized.indexOf('/');
            const rel = slash >= 0 ? normalized.slice(slash + 1) : normalized;
            if (rel) files.set(rel, payload.toString('utf8'));
        }
    }
    return files;
}

test('ST 1.20.1 Tarball truth reconciliation: built-in defaults match locked upstream ST 1.20.1 source', async () => {
    const explicitArchive = process.env.NORA_VANILLA_ST_ARCHIVE || '';
    const cacheDir = process.env.NORA_VANILLA_ST_CACHE || path.join(REPO_ROOT, '.cache/vanilla-st');
    const archivePath = explicitArchive
        ? path.resolve(explicitArchive)
        : path.join(cacheDir, 'nora-vanilla-st-1.20.1.tar.gz');
    if (!fsSync.existsSync(archivePath)) {
        assert.fail(`Locked ST 1.20.1 tarball missing at ${archivePath}`);
    }
    const files = readTarGzFiles(archivePath);

    const extractObjectLiteralKeys = (source, declPattern) => {
        const match = source.match(declPattern);
        assert.ok(match, `Failed to locate object declaration matching ${declPattern}`);
        const body = match[1];
        const keys = [];
        for (const line of body.split('\n')) {
            const m = line.match(/^\s*(?:['"]([A-Za-z0-9_]+)['"]|([A-Za-z0-9_]+))\s*:/);
            if (m) keys.push(m[1] || m[2]);
        }
        return keys;
    };

    // 1. Summarize (memory/index.js defaultSettings)
    const memSrc = files.get('public/scripts/extensions/memory/index.js');
    const memKeys = extractObjectLiteralKeys(memSrc, /const defaultSettings\s*=\s*\{([\s\S]*?)\n\};/);
    for (const key of memKeys) {
        assert.ok(
            Object.prototype.hasOwnProperty.call(ST_SUMMARIZE_DEFAULT_SETTINGS, key),
            `ST_SUMMARIZE_DEFAULT_SETTINGS missing upstream ST 1.20.1 key '${key}'`,
        );
    }

    // 2. Vectors (vectors/index.js const settings)
    const vecSrc = files.get('public/scripts/extensions/vectors/index.js');
    const vecKeys = extractObjectLiteralKeys(vecSrc, /const settings\s*=\s*\{([\s\S]*?)\n\};/);
    for (const key of vecKeys) {
        assert.ok(
            Object.prototype.hasOwnProperty.call(ST_VECTORS_DEFAULT_SETTINGS, key),
            `ST_VECTORS_DEFAULT_SETTINGS missing upstream ST 1.20.1 key '${key}'`,
        );
    }

    // 3. Translate (translate/index.js defaultSettings)
    const trSrc = files.get('public/scripts/extensions/translate/index.js');
    const trKeys = extractObjectLiteralKeys(trSrc, /const defaultSettings\s*=\s*\{([\s\S]*?)\n\};/);
    for (const key of trKeys) {
        assert.ok(
            Object.prototype.hasOwnProperty.call(ST_TRANSLATE_DEFAULT_SETTINGS, key),
            `ST_TRANSLATE_DEFAULT_SETTINGS missing upstream ST 1.20.1 key '${key}'`,
        );
    }

    // 4. Sprites / Expressions (expressions/index.js active keys)
    const exprSrc = files.get('public/scripts/extensions/expressions/index.js');
    const exprRefs = [...new Set([...exprSrc.matchAll(/extension_settings\.expressions\.([A-Za-z0-9_]+)/g)].map((m) => m[1]))]
        .filter((k) => k !== 'local'); // 'local' is legacy key deleted in migrateSettings()
    for (const key of exprRefs) {
        assert.ok(
            Object.prototype.hasOwnProperty.call(ST_SPRITES_DEFAULT_SETTINGS, key),
            `ST_SPRITES_DEFAULT_SETTINGS missing upstream ST 1.20.1 key '${key}'`,
        );
    }

    // 5. CFG Scale (cfg-scale.js)
    const cfgSrc = files.get('public/scripts/cfg-scale.js');
    const cfgRefs = [...new Set([...cfgSrc.matchAll(/extension_settings\.cfg\.([A-Za-z0-9_]+)/g)].map((m) => m[1]))];
    for (const key of cfgRefs) {
        assert.ok(
            Object.prototype.hasOwnProperty.call(ST_CFG_DEFAULT_SETTINGS, key),
            `ST_CFG_DEFAULT_SETTINGS missing upstream ST 1.20.1 key '${key}'`,
        );
    }

    // 6. Theme (power-user.js getThemeObject)
    const puSrc = files.get('public/scripts/power-user.js');
    const themeMatch = puSrc.match(/export function getThemeObject\(name\)\s*\{\s*return\s*\{([\s\S]*?)\n\s*\};\s*\n\}/);
    assert.ok(themeMatch, 'Failed to locate getThemeObject in power-user.js');
    const themeKeys = ['name'];
    for (const line of themeMatch[1].split('\n')) {
        const m = line.match(/^\s*([A-Za-z0-9_]+)\s*:/);
        if (m) themeKeys.push(m[1]);
    }
    for (const key of themeKeys) {
        assert.ok(
            Object.prototype.hasOwnProperty.call(ST_THEME_DEFAULT_SETTINGS, key),
            `ST_THEME_DEFAULT_SETTINGS missing upstream ST 1.20.1 theme key '${key}'`,
        );
    }

    // 7. Presets (default/content/presets/* + openai.js settingsToUpdate)
    const oaiSrc = files.get('public/scripts/openai.js');
    const oaiPresetKeys = extractObjectLiteralKeys(oaiSrc, /const settingsToUpdate\s*=\s*\{([\s\S]*?)\n\};/)
        .filter((k) => k !== 'proxy_password');
    for (const key of oaiPresetKeys) {
        assert.ok(
            ST_PRESET_ALLOWED_KEYS_BY_API.openai.includes(key),
            `ST_PRESET_ALLOWED_KEYS_BY_API.openai missing upstream key '${key}'`,
        );
    }
    const presetDirToApi = [
        ['default/content/presets/context/', 'context'],
        ['default/content/presets/instruct/', 'instruct'],
        ['default/content/presets/kobold/', 'kobold'],
        ['default/content/presets/novel/', 'novel'],
        ['default/content/presets/reasoning/', 'reasoning'],
        ['default/content/presets/sysprompt/', 'sysprompt'],
        ['default/content/presets/textgen/', 'textgenerationwebui'],
    ];
    for (const [prefix, apiId] of presetDirToApi) {
        for (const [p, txt] of files.entries()) {
            if (!p.startsWith(prefix) || !p.endsWith('.json')) continue;
            const obj = JSON.parse(txt);
            for (const key of Object.keys(obj)) {
                assert.ok(
                    ST_PRESET_ALLOWED_KEYS_BY_API[apiId].includes(key),
                    `ST_PRESET_ALLOWED_KEYS_BY_API.${apiId} missing upstream key '${key}' from ${p}`,
                );
            }
        }
    }

    // Explicit ST 1.20.1 key probes (vectors.llamacpp_model, openai_token_limit_parameter, textgen adaptive_*)
    assert.equal(ST_VECTORS_DEFAULT_SETTINGS.llamacpp_model, '');
    assert.ok(ST_PRESET_ALLOWED_KEYS_BY_API.openai.includes('openai_token_limit_parameter'));
    assert.ok(ST_PRESET_ALLOWED_KEYS_BY_API.textgenerationwebui.includes('adaptive_target'));
    assert.ok(ST_PRESET_ALLOWED_KEYS_BY_API.textgenerationwebui.includes('adaptive_decay'));
});

test('server.ts static gate: no bare z.record(z.unknown()) on built-in st.* settings tools', async () => {
    const serverSrc = await fs.readFile(path.join(MCP_ROOT, 'src/server.ts'), 'utf8');
    // Split server.ts by server.tool( registrations
    const blocks = serverSrc.split(/server\.tool\(\s*\n?\s*"/);
    const ALLOWED_ST_UNKNOWN_RECORD_TOOLS = new Set([
        'st.extension.manage',          // third-party unknown extensions (action: settings_update)
        'st.character.update',          // third-party character extension bag
    ]);
    const violations = [];
    for (let i = 1; i < blocks.length; i++) {
        const block = blocks[i];
        const nameMatch = block.match(/^([^"]+)"/);
        if (!nameMatch) continue;
        const toolName = nameMatch[1];
        if (!toolName.startsWith('st.')) continue;
        if (ALLOWED_ST_UNKNOWN_RECORD_TOOLS.has(toolName)) continue;
        if (/z\.record\(\s*z\.unknown\(\)\s*\)/.test(block)) {
            violations.push(toolName);
        }
    }
    assert.deepEqual(
        violations,
        [],
        `Built-in st.* tools must not use bare z.record(z.unknown()): ${violations.join(', ')}`,
    );
});

test('All 7 built-in ST settings tools: blank-instance in-memory hydration (zero disk write) and strict unknown-key rejection', async (t) => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-typed-7-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const userDataRoot = path.join(root, 'vanilla-st', 'default-user');
    await fs.mkdir(path.join(userDataRoot, 'themes'), { recursive: true });
    await fs.mkdir(path.join(userDataRoot, 'OpenAI Settings'), { recursive: true });
    await fs.mkdir(path.join(userDataRoot, 'instruct'), { recursive: true });

    let settings = {}; // Completely blank uninitialized ST settings.json!
    let saveCalls = 0;

    const http = {
        async get(route) {
            if (route.startsWith('/api/sprites/get?name=')) return [];
            throw new Error(`Unexpected GET ${route}`);
        },
        async download() { throw new Error('Unexpected download'); },
        async post(route, body) {
            if (route === '/api/settings/get') return { settings: JSON.stringify(settings) };
            if (route === '/api/settings/save') {
                saveCalls += 1;
                settings = structuredClone(body);
                return { result: 'ok' };
            }
            if (route === '/api/themes/save') {
                saveCalls += 1;
                await fs.writeFile(path.join(userDataRoot, 'themes', `${body.name}.json`), JSON.stringify(body));
                return { ok: true };
            }
            if (route === '/api/presets/save') {
                saveCalls += 1;
                const dir = body.apiId === 'instruct'
                    ? 'instruct'
                    : (body.apiId === 'textgenerationwebui' ? 'TextGen Settings' : 'OpenAI Settings');
                await fs.writeFile(path.join(userDataRoot, dir, `${body.name}.json`), JSON.stringify(body.preset));
                return { name: body.name };
            }
            throw new Error(`Unexpected POST ${route}`);
        },
    };

    const adv = new StAdvancedModulesPlane(
        { stateRoot: root, userDataRoot, uploadRoot: path.join(root, 'imports'), configPath: path.join(root, 'config.yaml') },
        http,
    );
    const vanilla = new VanillaStControlPlane(
        { stateRoot: root, stRoot: root, userDataRoot, uploadRoot: path.join(root, 'imports'), gitTimeoutMs: 60000 },
        http,
    );
    const prq = new StPresetsRegexQrPlane({ stateRoot: root, userDataRoot }, http);

    // --- Blank-instance read hydration (MUST NOT write settings.json!) ---
    const sumGet = await adv.manageSummarize({ action: 'get_settings' });
    assert.equal(sumGet.ok, true);
    assert.equal(sumGet.settings.source, 'extras');
    assert.equal(sumGet.settings.promptInterval, 10);
    assert.equal(sumGet.settings.promptWords, 200);
    assert.equal(sumGet.settings.memoryFrozen, false);

    const vecGet = await adv.manageVectors({ action: 'get_settings' });
    assert.equal(vecGet.ok, true);
    assert.equal(vecGet.settings.source, 'transformers');
    assert.equal(vecGet.settings.chunk_size, 5000);
    assert.equal(vecGet.settings.score_threshold, 0.25);

    const trGet = await adv.manageTranslate({ action: 'get_settings' });
    assert.equal(trGet.ok, true);
    assert.equal(trGet.settings.provider, 'google');
    assert.equal(trGet.settings.target_language, 'en');
    assert.equal(trGet.settings.auto_mode, 'none');

    const spGet = await adv.manageSprites({ action: 'list' });
    assert.equal(spGet.ok, true);
    assert.equal(spGet.expressions.api, 99);
    assert.equal(spGet.expressions.allowMultiple, true);
    assert.equal(spGet.expressions.promptType, 'raw');

    const uiGet = await adv.manageAdvancedUi({ action: 'get' });
    assert.equal(uiGet.ok, true);
    assert.equal(uiGet.cfg.global.guidance_scale, 1);
    assert.equal(uiGet.cfg.global.negative_prompt, '');
    assert.deepEqual(uiGet.cfg.chara, []);

    const themeList = await vanilla.manageTheme({ action: 'list' });
    assert.equal(themeList.ok, true);
    assert.equal(themeList.defaultTheme.font_scale, 1);
    assert.equal(themeList.defaultTheme.chat_width, 50);

    assert.equal(saveCalls, 0, 'Read-only hydration must NEVER write to settings.json');
    assert.deepEqual(settings, {}, 'In-memory settings object must remain unmodified by read-only calls');

    // --- Unknown key structured interception across ALL 7 tools (zero dirty writes!) ---
    const assertUnknownKeysRejected = async (promise, expectedCode, expectedBadKey, expectedGoodKey) => {
        await assert.rejects(promise, (err) => {
            assert.equal(err.code, expectedCode, `Expected error code ${expectedCode}, got ${err.code}`);
            assert.ok(Array.isArray(err.details?.unknownKeys), 'Error details must include unknownKeys array');
            assert.ok(err.details.unknownKeys.includes(expectedBadKey), `unknownKeys must include '${expectedBadKey}'`);
            assert.ok(Array.isArray(err.details?.allowedKeys), 'Error details must include allowedKeys array');
            assert.ok(err.details.allowedKeys.includes(expectedGoodKey), `allowedKeys must include '${expectedGoodKey}'`);
            return true;
        });
    };

    await assertUnknownKeysRejected(
        adv.manageSummarize({ action: 'update_settings', patch: { memorySource: 'main', messageInterval: 5 }, confirm: true }),
        'NORA_SUMMARIZE_UNKNOWN_KEYS',
        'memorySource',
        'source',
    );
    await assertUnknownKeysRejected(
        adv.manageVectors({ action: 'update_settings', patch: { vectorProvider: 'openai' }, confirm: true }),
        'NORA_VECTORS_UNKNOWN_KEYS',
        'vectorProvider',
        'source',
    );
    await assertUnknownKeysRejected(
        adv.manageTranslate({ action: 'update_settings', patch: { targetLang: 'zh-CN' }, confirm: true }),
        'NORA_TRANSLATE_UNKNOWN_KEYS',
        'targetLang',
        'target_language',
    );
    await assertUnknownKeysRejected(
        adv.manageSprites({ action: 'update_settings', expressions: { emotionApi: 2 }, confirm: true }),
        'NORA_SPRITES_UNKNOWN_KEYS',
        'emotionApi',
        'api',
    );
    await assertUnknownKeysRejected(
        adv.manageAdvancedUi({ action: 'update_cfg', cfg: { guidanceScale: 1.5 }, confirm: true }),
        'NORA_ADVANCED_UI_UNKNOWN_KEYS',
        'guidanceScale',
        'global',
    );
    await assertUnknownKeysRejected(
        adv.manageAdvancedUi({ action: 'update_cfg', cfg: { global: { cfgScale: 1.5 } }, confirm: true }),
        'NORA_ADVANCED_UI_UNKNOWN_KEYS',
        'global.cfgScale',
        'guidance_scale',
    );
    await assertUnknownKeysRejected(
        adv.manageAdvancedUi({ action: 'update_moving_ui', movingUIState: { leftNavPanel: { bogusPos: 12 } }, confirm: true }),
        'NORA_ADVANCED_UI_UNKNOWN_KEYS',
        'leftNavPanel.bogusPos',
        'top',
    );
    await assertUnknownKeysRejected(
        vanilla.manageTheme({ action: 'save', name: 'BadTheme', theme: { fontScale: 1.2 }, confirm: true }),
        'NORA_THEME_UNKNOWN_KEYS',
        'fontScale',
        'font_scale',
    );
    await assertUnknownKeysRejected(
        prq.savePreset({ name: 'BadPreset', apiId: 'openai', preset: { temp_bad_field: 0.9 }, confirm: true }),
        'NORA_PRESET_UNKNOWN_KEYS',
        'temp_bad_field',
        'temperature',
    );
    await assertUnknownKeysRejected(
        prq.savePreset({ name: 'BadInstruct', apiId: 'instruct', preset: { temperature: 0.9 }, confirm: true }),
        'NORA_PRESET_UNKNOWN_KEYS',
        'temperature',
        'input_sequence',
    );

    await assert.rejects(
        vanilla.manageTheme({ action: 'save', name: 'SmuggleTheme', theme: { oai_settings: {} }, confirm: true }),
        (err) => err.code === 'NORA_WHITELIST_FIELD_DENIED',
    );

    assert.equal(saveCalls, 0, 'Unknown-key rejections must NEVER write dirty keys to settings.json / themes / presets');

    // Partial update_cfg on blank instance must still preserve ST 1.20.1 cfg.global.guidance_scale so cfg-scale.js never crashes
    const cfgPartial = await adv.manageAdvancedUi({
        action: 'update_cfg',
        cfg: { global: { negative_prompt: 'cliche' } },
        confirm: true,
    });
    assert.equal(cfgPartial.ok, true);
    assert.equal(settings.extension_settings.cfg.global.guidance_scale, 1);
    assert.equal(settings.extension_settings.cfg.global.negative_prompt, 'cliche');
    assert.deepEqual(settings.extension_settings.cfg.chara, []);

    // ST 1.20.1 new typed fields: vectors.llamacpp_model, preset openai_token_limit_parameter, textgen adaptive_target/adaptive_decay, appearance customCssEnabled
    const vecUpdate = await adv.manageVectors({
        action: 'update_settings',
        patch: { source: 'llamacpp', llamacpp_model: 'bge-m3-q8' },
        confirm: true,
    });
    assert.equal(vecUpdate.ok, true);
    assert.equal(settings.extension_settings.vectors.llamacpp_model, 'bge-m3-q8');

    const presetTokenLimit = await prq.savePreset({
        name: 'TokenLimit1201',
        apiId: 'openai',
        sampling: { openai_token_limit_parameter: 'max_completion_tokens' },
        confirm: true,
    });
    assert.equal(presetTokenLimit.ok, true);
    assert.equal(presetTokenLimit.changes.openai_token_limit_parameter?.after, 'max_completion_tokens');
    const savedOpenAiPreset = JSON.parse(await fs.readFile(path.join(userDataRoot, 'OpenAI Settings', 'TokenLimit1201.json'), 'utf8'));
    assert.equal(savedOpenAiPreset.openai_token_limit_parameter, 'max_completion_tokens');

    await fs.mkdir(path.join(userDataRoot, 'TextGen Settings'), { recursive: true });
    const textgenAdaptive = await prq.savePreset({
        name: 'Adaptive1201',
        apiId: 'textgenerationwebui',
        preset: { adaptive_target: 0.5, adaptive_decay: 0.85 },
        confirm: true,
    });
    assert.equal(textgenAdaptive.ok, true);

    settings.power_user = { custom_css: 'body { color: #fff; }', custom_css_enabled: true };
    const cssDisabled = await vanilla.updateAppearance({ customCssEnabled: false, confirm: true });
    assert.equal(cssDisabled.ok, true);
    assert.equal(cssDisabled.reloadRequired, true);
    assert.equal(settings.power_user.custom_css_enabled, false);
    assert.equal(settings.power_user.custom_css, 'body { color: #fff; }');
    assert.deepEqual(cssDisabled.changes.custom_css_enabled, { before: true, after: false });
    const appearanceReadback = await vanilla.getAppearance();
    assert.equal(appearanceReadback.appearance.custom_css_enabled, false);
});

test('st.card.create: worldbook.entries[].title maps to comment, default cover carries nora_placeholder_avatar, inspect flips false after edit_avatar', async (t) => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-avatar-status-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const userDataRoot = path.join(root, 'vanilla-st', 'default-user');
    const charactersDir = path.join(userDataRoot, 'characters');
    const uploadRoot = path.join(root, 'imports');
    await fs.mkdir(charactersDir, { recursive: true });
    await fs.mkdir(uploadRoot, { recursive: true });

    // 1. Default cover PNG carries nora_placeholder_avatar='1' tEXt marker
    const defaultPng = generateDefaultCoverPng('谢无咎');
    const defaultChunks = extractPngTextChunks(defaultPng);
    assert.equal(defaultChunks[NORA_PLACEHOLDER_AVATAR_KEYWORD], '1');
    assert.equal(hasPlaceholderAvatarMarker(defaultPng), true);

    const customPng = buildMinimalPng([10, 200, 90]);
    assert.equal(hasPlaceholderAvatarMarker(customPng), false);

    // 2. worldbook.entries[].title maps to comment in prepared card
    const prepared = validateAndPrepareAuthoredCard({
        name: '谢无咎',
        description: '古玩修复师',
        firstMes: '他抬头看了你一眼。',
        worldbook: {
            entries: [
                { title: '老城古玩街', keys: ['古玩街', '南巷'], content: '青石板路尽头的老铺。' },
            ],
        },
    });
    assert.equal(prepared.cardV2.data.character_book.entries[0].comment, '老城古玩街');

    // Verify authored PNG with default cover retains marker, while custom PNG does not
    const authoredDefaultPng = buildAuthoredCardPng(prepared.cardV2);
    assert.equal(hasPlaceholderAvatarMarker(authoredDefaultPng), true);
    const authoredCustomPng = buildAuthoredCardPng(prepared.cardV2, customPng);
    assert.equal(hasPlaceholderAvatarMarker(authoredCustomPng), false);

    // 3. Full flow simulating REAL SillyTavern Jimp behavior (which strips ancillary tEXt chunks on /import and /edit-avatar!)
    const characters = new Map();
    const worldbooks = new Map();
    let settings = { extension_settings: { disabledExtensions: [], character_allowed_regex: [], regex: [] } };
    const stripAncillaryLikeJimp = (pngBuf, cardJson) => {
        // Real ST re-encodes pixels with Jimp (stripping custom tEXt) then writes only chara + ccv3
        return buildAuthoredCardPng(cardJson, buildMinimalPng([40, 30, 25]));
    };

    const http = {
        async get(route) {
            if (route === '/api/extensions/discover') return [{ type: 'system', name: 'regex' }];
            throw new Error(`Unexpected GET ${route}`);
        },
        async post(route, body) {
            if (route === '/api/characters/import') {
                const buf = Buffer.from(await body.get('avatar').arrayBuffer());
                const chunks = extractPngTextChunks(buf);
                const parsed = JSON.parse(Buffer.from(chunks.ccv3 || chunks.chara, 'base64').toString('utf8'));
                const data = parsed.data || parsed;
                const avatar = `${data.name}.png`;
                characters.set(avatar, { avatar, name: data.name, description: data.description, first_mes: data.first_mes, data: structuredClone(data) });
                await fs.writeFile(path.join(charactersDir, avatar), stripAncillaryLikeJimp(buf, parsed));
                return { file_name: data.name };
            }
            if (route === '/api/characters/all') return [...characters.values()].map((c) => structuredClone(c));
            if (route === '/api/characters/get') return structuredClone(characters.get(body.avatar_url));
            if (route === '/api/characters/merge-attributes') {
                const cur = characters.get(body.avatar);
                if (typeof body.chat === 'string') cur.chat = body.chat;
                if (body.data) cur.data = { ...cur.data, ...body.data, extensions: { ...(cur.data.extensions || {}), ...(body.data?.extensions || {}) } };
                return 'OK';
            }
            if (route === '/api/chats/save') return { ok: true };
            if (route === '/api/characters/edit-avatar') {
                const avatarUrl = String(body.get('avatar_url'));
                const newImgBytes = Buffer.from(await body.get('avatar').arrayBuffer());
                const cur = characters.get(avatarUrl);
                await fs.writeFile(path.join(charactersDir, avatarUrl), stripAncillaryLikeJimp(newImgBytes, cur));
                return 'OK';
            }
            if (route === '/api/worldinfo/list') return [...worldbooks.keys()].map((name) => ({ file_id: name, name }));
            if (route === '/api/worldinfo/get') return structuredClone(worldbooks.get(body.name) || { entries: {} });
            if (route === '/api/worldinfo/edit') { worldbooks.set(body.name, structuredClone(body.data)); return { ok: true }; }
            if (route === '/api/settings/get') return { settings: JSON.stringify(settings) };
            if (route === '/api/settings/save') { settings = structuredClone(body); return { result: 'ok' }; }
            throw new Error(`Unexpected POST ${route}`);
        },
    };

    const vanilla = new VanillaStControlPlane(
        { stateRoot: root, stRoot: root, userDataRoot, uploadRoot, gitTimeoutMs: 60000 },
        http,
    );
    const charPlane = new StCharacterWorldbookPlane({ stateRoot: root, userDataRoot, uploadRoot }, http);
    const insp = new StInspectionPlane(
        { baseUrl: 'http://127.0.0.1:8000', configPath: path.join(root, 'config.yaml'), mcpRoot: MCP_ROOT, projectRoot: root, stRoot: root, userDataRoot, runtimeMode: 'vanilla-st' },
        http,
    );

    const created = await vanilla.createAuthoredCard({
        name: '谢无咎',
        description: '古玩修复师',
        firstMes: '雨打在窗纸上，他放下放大镜。',
        worldbook: {
            entries: [{ title: '青铜镜', keys: ['青铜镜'], content: '镜背刻着模糊篆文。' }],
        },
        confirm: true,
    });
    assert.equal(created.avatar, '谢无咎.png');

    // Inspect immediately after create -> avatarStatus.isPlaceholder === true & mutationTools includes st.character.manage
    const inspectedBefore = await insp.inspectCharacter('谢无咎.png');
    assert.equal(inspectedBefore.avatarStatus?.isPlaceholder, true);
    assert.match(String(inspectedBefore.avatarStatus?.replaceVia || ''), /edit_avatar/);
    assert.ok(inspectedBefore.mutationTools.includes('st.character.manage'));

    // Replace avatar via st.character.manage(action='edit_avatar')
    const customAvatarFile = path.join(uploadRoot, 'portrait.png');
    await fs.writeFile(customAvatarFile, customPng);
    const edited = await charPlane.manageCharacter({
        action: 'edit_avatar',
        avatar: '谢无咎.png',
        avatarFilePath: customAvatarFile,
        confirm: true,
    });
    assert.equal(edited.ok, true);

    // Inspect after edit_avatar -> avatarStatus.isPlaceholder flips to false!
    const inspectedAfter = await insp.inspectCharacter('谢无咎.png');
    assert.equal(inspectedAfter.avatarStatus?.isPlaceholder, false);

    // Graceful null when userDataRoot is unavailable (remote/mock fixture)
    const inspRemote = new StInspectionPlane(
        { baseUrl: 'http://127.0.0.1:8000', configPath: path.join(root, 'config.yaml'), mcpRoot: MCP_ROOT, projectRoot: root, stRoot: root, runtimeMode: 'vanilla-st' },
        http,
    );
    const inspectedRemote = await inspRemote.inspectCharacter('谢无咎.png');
    assert.equal(inspectedRemote.avatarStatus?.isPlaceholder, null);
});

test('Stdio MCP tool schemas: st.card.create is slim creator contract and st.summarize.manage returns NORA_SUMMARIZE_UNKNOWN_KEYS over stdio', async (t) => {
    const httpMod = await import('node:http');
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-stdio-typed-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const stRoot = path.join(root, 'st');
    const stateRoot = path.join(root, 'state');
    const userDataRoot = path.join(stateRoot, 'vanilla-st', 'default-user');
    const uploadRoot = path.join(stateRoot, 'imports');
    const configPath = path.join(stateRoot, 'config.yaml');
    await fs.mkdir(stRoot, { recursive: true });
    await fs.mkdir(userDataRoot, { recursive: true });
    await fs.mkdir(uploadRoot, { recursive: true });
    await fs.writeFile(path.join(stRoot, 'package.json'), JSON.stringify({ name: 'sillytavern', version: '1.20.1' }));

    let settings = {};
    const server = httpMod.createServer(async (req, res) => {
        const chunks = [];
        for await (const c of req) chunks.push(c);
        const bodyText = Buffer.concat(chunks).toString('utf8');
        if (req.url === '/version') {
            res.writeHead(200, { 'content-type': 'application/json' });
            return res.end(JSON.stringify({ pkgVersion: '1.20.1', gitBranch: 'release' }));
        }
        if (req.url === '/csrf-token') {
            res.writeHead(200, { 'content-type': 'application/json' });
            return res.end(JSON.stringify({ token: 'csrf-ok' }));
        }
        if (req.url === '/api/settings/get') {
            res.writeHead(200, { 'content-type': 'application/json' });
            return res.end(JSON.stringify({ settings: JSON.stringify(settings) }));
        }
        if (req.url === '/api/settings/save') {
            settings = JSON.parse(bodyText);
            res.writeHead(200, { 'content-type': 'application/json' });
            return res.end(JSON.stringify({ result: 'ok' }));
        }
        res.writeHead(404);
        res.end('not found');
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(() => server.close());
    const port = server.address().port;
    await fs.writeFile(configPath, `port: ${port}\ndataRoot: ${path.join(stateRoot, 'vanilla-st')}\n`);

    const transport = new StdioClientTransport({
        command: process.execPath,
        args: [path.join(MCP_ROOT, 'dist/server.js')],
        env: {
            ...process.env,
            NORA_MCP_RUNTIME_MODE: 'vanilla-st',
            NORA_MCP_MODE: 'operator',
            NORA_MCP_BASE_URL: `http://127.0.0.1:${port}`,
            NORA_MCP_ST_ROOT: stRoot,
            NORA_MCP_PROJECT_ROOT: stRoot,
            NORA_MCP_STATE_ROOT: stateRoot,
            NORA_MCP_USER_DATA_ROOT: userDataRoot,
            NORA_MCP_UPLOAD_ROOT: uploadRoot,
            NORA_MCP_CONFIG_PATH: configPath,
        },
    });
    const client = new Client({ name: 'typed-test-client', version: '1.0.0' });
    await client.connect(transport);
    t.after(() => client.close().catch(() => {}));

    const { tools } = await client.listTools();
    const cardCreate = tools.find((tool) => tool.name === 'st.card.create');
    assert.ok(cardCreate, 'st.card.create must be listed');
    const createProps = cardCreate.inputSchema.properties;
    assert.ok('name' in createProps && 'description' in createProps && 'firstMes' in createProps);
    assert.equal('regexScripts' in createProps, false, 'st.card.create MCP schema must omit low-level regexScripts');
    assert.equal('systemPrompt' in createProps, false, 'st.card.create MCP schema must omit low-level systemPrompt');
    assert.equal('postHistoryInstructions' in createProps, false, 'st.card.create MCP schema must omit low-level postHistoryInstructions');
    const wbEntryProps = createProps.worldbook.properties.entries.items.properties;
    assert.ok('title' in wbEntryProps, 'st.card.create worldbook entry must expose title alias');
    assert.equal('preventRecursion' in wbEntryProps, false, 'st.card.create worldbook entry must omit obscure recursion flags');
    assert.equal('groupWeight' in wbEntryProps, false, 'st.card.create worldbook entry must omit obscure groupWeight');

    // Over stdio: st.summarize.manage(get_settings) returns hydrated defaults
    const sumRes = await client.callTool({ name: 'st.summarize.manage', arguments: { action: 'get_settings' } });
    const sumData = JSON.parse(sumRes.content[0].text);
    assert.equal(sumData.ok, true);
    assert.equal(sumData.settings.source, 'extras');
    assert.equal(sumData.settings.promptInterval, 10);

    // Over stdio: st.summarize.manage(update_settings) with wrong key returns NORA_SUMMARIZE_UNKNOWN_KEYS + unknownKeys + allowedKeys
    const badRes = await client.callTool({
        name: 'st.summarize.manage',
        arguments: { action: 'update_settings', patch: { memorySource: 'main' }, confirm: true },
    });
    assert.equal(badRes.isError, true);
    const badData = JSON.parse(badRes.content[0].text);
    assert.equal(badData.code, 'NORA_SUMMARIZE_UNKNOWN_KEYS');
    assert.deepEqual(badData.unknownKeys, ['memorySource']);
    assert.ok(Array.isArray(badData.allowedKeys) && badData.allowedKeys.includes('source'));
});
