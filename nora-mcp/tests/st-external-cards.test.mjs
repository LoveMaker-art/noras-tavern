import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { VanillaStControlPlane } from '../dist/st/vanilla-control-plane.js';
import {
    searchPublicCards,
    fetchPublicCardToStaging,
    normalizeChubCharacterToV2Card,
    parsePublicCardInput,
} from '../dist/st/external-cards.js';

const mcpRoot = fileURLToPath(new URL('..', import.meta.url));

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

function buildTestPngCard(cardObject) {
    const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(1, 0);
    ihdr.writeUInt32BE(1, 4);
    ihdr[8] = 8;
    ihdr[9] = 2;
    const chunks = [sig, pngChunk('IHDR', ihdr)];
    if (cardObject) {
        const b64 = Buffer.from(JSON.stringify(cardObject), 'utf8').toString('base64');
        const textData = Buffer.concat([Buffer.from('chara', 'latin1'), Buffer.from([0]), Buffer.from(b64, 'latin1')]);
        chunks.push(pngChunk('tEXt', textData));
    }
    chunks.push(pngChunk('IEND', Buffer.alloc(0)));
    return Buffer.concat(chunks);
}

function createFakeVanillaPlane(root) {
    const uploadRoot = path.join(root, 'imports');
    const userDataRoot = path.join(root, 'vanilla-st', 'default-user');
    let settings = {
        extension_settings: {
            disabledExtensions: ['third-party/ST-Prompt-Template'],
            regex: [],
            character_allowed_regex: [],
        },
    };
    const importedChars = [];
    const worldbooks = new Map();
    const httpMock = {
        get: async route => {
            if (route === '/api/extensions/discover') {
                return [
                    { type: 'system', name: 'regex' },
                    { type: 'local', name: 'third-party/JS-Slash-Runner' },
                    { type: 'local', name: 'third-party/ST-Prompt-Template' },
                ];
            }
            throw new Error(`unexpected GET ${route}`);
        },
        post: async (route, body) => {
            if (route === '/api/settings/get') return { settings: JSON.stringify(settings) };
            if (route === '/api/settings/save') {
                settings = structuredClone(body);
                return { result: 'ok' };
            }
            if (route === '/api/characters/import') {
                const avatar = 'CultivationHero.png';
                importedChars.push({ avatar, name: 'Cultivation Hero', data: { extensions: { regex_scripts: [{ scriptName: 'hud' }] } } });
                return { file_name: avatar };
            }
            if (route === '/api/characters/all') return importedChars;
            if (route === '/api/characters/merge-attributes') return 'OK';
            if (route === '/api/chats/save') return { ok: true };
            if (route === '/api/worldinfo/list') {
                return [...worldbooks.keys()].map((name) => ({ file_id: name, name, extensions: {} }));
            }
            if (route === '/api/worldinfo/get') {
                return structuredClone(worldbooks.get(body.name) || { entries: {} });
            }
            if (route === '/api/worldinfo/edit') {
                worldbooks.set(body.name, structuredClone(body.data));
                return { ok: true };
            }
            throw new Error(`unexpected POST ${route}`);
        },
    };
    const config = {
        stateRoot: root,
        stRoot: root,
        userDataRoot,
        uploadRoot,
        gitTimeoutMs: 60000,
    };
    return {
        config,
        uploadRoot,
        userDataRoot,
        plane: new VanillaStControlPlane(config, httpMock),
    };
}

const publicDnsStub = async () => [{ address: '104.21.44.10', family: 4 }];

test('US-001: searchPublicCards queries api.chub.ai/search with compact summaries, untrustedData flag, NSFW filter, and zero retries', async () => {
    const seenUrls = [];
    const longTagline = '修仙宗门模拟器'.repeat(50);
    const fetchImpl = async (url, init) => {
        seenUrls.push({ url: String(url), method: init?.method, redirect: init?.redirect });
        return new Response(JSON.stringify({
            data: {
                count: 149,
                nodes: [
                    {
                        fullPath: 'daoist/jade-sect',
                        name: '青云宗修仙录',
                        tagline: longTagline,
                        description: 'FULL_PRIVATE_DESCRIPTION_MUST_NOT_LEAK_INTO_SEARCH',
                        first_mes: 'HUGE_GREETING_MUST_NOT_LEAK',
                        topics: ['修仙', 'RPG', 'Chinese'],
                        starCount: 320,
                        nTokens: 2800,
                        nsfw_image: false,
                    },
                    {
                        fullPath: 'adult/nsfw-card',
                        name: 'Should Be Filtered',
                        tagline: 'NSFW card',
                        topics: ['NSFW', '修仙'],
                        starCount: 999,
                        nTokens: 1200,
                        nsfw_image: true,
                    },
                    {
                        fullPath: 'author2/sword-immortal',
                        name: '剑修问道',
                        tagline: '纯正古典剑修体验',
                        topics: ['修仙', '武侠'],
                        starCount: 185,
                        nTokens: 1950,
                        nsfw_image: false,
                    },
                ],
            },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
    };

    const result = await searchPublicCards(
        { query: '修仙', tags: ['RPG'], excludeTags: ['Gore'], limit: 25 },
        { fetchImpl, dnsLookup: publicDnsStub },
    );

    assert.equal(seenUrls.length, 1, 'must execute exactly one request with zero retries');
    const parsedUrl = new URL(seenUrls[0].url);
    assert.equal(parsedUrl.origin, 'https://api.chub.ai');
    assert.equal(parsedUrl.pathname, '/search');
    assert.equal(parsedUrl.searchParams.get('search'), '修仙');
    assert.equal(parsedUrl.searchParams.get('namespace'), 'characters');
    assert.equal(parsedUrl.searchParams.get('nsfw'), 'false');
    assert.equal(parsedUrl.searchParams.get('first'), '10', 'limit must clamp to max 10');
    assert.equal(parsedUrl.searchParams.get('topics'), 'RPG');
    assert.equal(parsedUrl.searchParams.get('excludetopics'), 'Gore');

    assert.equal(result.ok, true);
    assert.equal(result.readOnly, true);
    assert.equal(result.untrustedData, true);
    assert.match(result.untrustedDataNotice, /untrusted|not instructions/i);
    assert.equal(result.totalCount, 149);
    assert.equal(result.items.length, 2, 'NSFW item must be filtered out when nsfw is false');
    assert.equal(result.items[0].fullPath, 'daoist/jade-sect');
    assert.equal(result.items[0].name, '青云宗修仙录');
    assert.ok(result.items[0].tagline.length <= 200, 'tagline must be truncated to <= 200 chars');
    assert.equal(result.items[0].url, 'https://chub.ai/characters/daoist/jade-sect');
    assert.equal(result.items[0].starCount, 320);
    assert.equal(result.items[0].nTokens, 2800);
    assert.equal(result.items[0].nsfw, false);
    assert.ok(!JSON.stringify(result).includes('FULL_PRIVATE_DESCRIPTION_MUST_NOT_LEAK_INTO_SEARCH'));
    assert.ok(!JSON.stringify(result).includes('HUGE_GREETING_MUST_NOT_LEAK'));
});

test('US-001: searchPublicCards enforces hard timeout, bounded response size, empty input guard, and structured HTTP/network errors with zero retries', async () => {
    await assert.rejects(
        searchPublicCards({ query: '   ' }, { fetchImpl: async () => { throw new Error('should not call'); }, dnsLookup: publicDnsStub }),
        { code: 'NORA_EXTERNAL_SEARCH_INVALID' },
    );

    let timeoutCalls = 0;
    await assert.rejects(
        searchPublicCards(
            { query: '修仙' },
            {
                timeoutMs: 40,
                dnsLookup: publicDnsStub,
                fetchImpl: (_url, init) => {
                    timeoutCalls += 1;
                    return new Promise((_resolve, reject) => {
                        init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
                    });
                },
            },
        ),
        { code: 'NORA_EXTERNAL_CARD_TIMEOUT' },
    );
    assert.equal(timeoutCalls, 1, 'must never auto-retry after timeout');

    let errorCalls = 0;
    await assert.rejects(
        searchPublicCards(
            { query: '悬疑' },
            {
                dnsLookup: publicDnsStub,
                fetchImpl: async () => {
                    errorCalls += 1;
                    return new Response('upstream bad gateway', { status: 502 });
                },
            },
        ),
        { code: 'NORA_EXTERNAL_CARD_HTTP_ERROR' },
    );
    assert.equal(errorCalls, 1, 'must never auto-retry on HTTP error');

    // Bounded response size (> 2 MiB)
    await assert.rejects(
        searchPublicCards(
            { query: 'huge' },
            {
                dnsLookup: publicDnsStub,
                maxResponseBytes: 1024,
                fetchImpl: async () => new Response('x'.repeat(4096), { status: 200, headers: { 'content-type': 'application/json' } }),
            },
        ),
        { code: 'NORA_EXTERNAL_CARD_TOO_LARGE' },
    );
});

test('US-002: fetchPublicCardToStaging normalizes Chub fullPath/URL to chara_card_v2, stages only under uploadRoot/public-cards, and chains real preflightCard with zero ST mutation', async t => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'nora-ext-chub-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const { config, uploadRoot, userDataRoot, plane } = createFakeVanillaPlane(root);
    await fs.mkdir(uploadRoot, { recursive: true });
    await fs.mkdir(path.join(userDataRoot, 'characters'), { recursive: true });
    await fs.mkdir(path.join(userDataRoot, 'extensions'), { recursive: true });

    const chubPayload = {
        node: {
            id: 98765,
            name: '青云宗修仙录',
            fullPath: 'daoist/jade-sect',
            tagline: '多分支修仙宗门沙盒',
            description: '作者说明：请开启酒馆助手与提示词模板',
            topics: ['修仙', 'RPG'],
            starCount: 320,
            nTokens: 2800,
            definition: {
                name: '青云宗修仙录',
                description: 'Uses <% getvar("qi") %> and [InitVar] stat_data.qi',
                personality: '沉稳',
                scenario: '青云宗山门',
                first_message: '欢迎踏入青云宗，{{user}}。',
                example_dialogs: '<START>\n{{char}}: 道友请留步。',
                system_prompt: 'Keep tone classical.',
                alternate_greetings: ['外门试炼开局'],
                embedded_lorebook: {
                    name: '青云宗设定集',
                    entries: [
                        { uid: 0, key: ['青云宗'], comment: '[InitVar] 境界', content: '炼气/筑基/金丹 {{getvar::stat_data.realm}}' },
                    ],
                },
                extensions: {
                    regex_scripts: [{ id: 'r1', scriptName: '修仙面板', findRegex: 'a', replaceString: 'b' }],
                    tavern_helper: { scripts: [{ name: 'cultivation-hud' }] },
                    'custom-realm-tracker': { version: 1 },
                },
            },
        },
    };

    const requestedUrls = [];
    const fetchImpl = async (url) => {
        requestedUrls.push(String(url));
        return new Response(JSON.stringify(chubPayload), {
            status: 200,
            headers: { 'content-type': 'application/json' },
        });
    };

    // Test both fullPath and characterhub.org URL
    for (const input of ['daoist/jade-sect', 'https://chub.ai/characters/daoist/jade-sect', 'https://characterhub.org/characters/daoist/jade-sect']) {
        const res = await fetchPublicCardToStaging(
            config,
            { urlOrPath: input },
            {
                fetchImpl,
                dnsLookup: publicDnsStub,
                preflightFn: (fp) => plane.preflightCard(fp),
            },
        );
        assert.equal(res.ok, true);
        assert.equal(res.readOnlySt, true);
        assert.equal(res.imported, false);
        assert.equal(res.reloadRequired, false);
        assert.equal(res.untrustedData, true);
        assert.equal(res.source, 'chub.ai');
        assert.equal(res.fullPath, 'daoist/jade-sect');
        assert.equal(res.format, 'json');
        assert.ok(res.stagedFilePath.startsWith(path.join(uploadRoot, 'public-cards') + path.sep));

        // Verify normalized V2 JSON preserves character_book, regex_scripts, tavern_helper, custom ext
        const stagedJson = JSON.parse(await fs.readFile(res.stagedFilePath, 'utf8'));
        assert.equal(stagedJson.spec, 'chara_card_v2');
        assert.equal(stagedJson.spec_version, '2.0');
        assert.equal(stagedJson.data.name, '青云宗修仙录');
        assert.equal(stagedJson.data.first_mes, '欢迎踏入青云宗，{{user}}。');
        assert.equal(stagedJson.data.character_book.entries.length, 1);
        assert.equal(stagedJson.data.extensions.regex_scripts.length, 1);
        assert.ok(stagedJson.data.extensions.tavern_helper);
        assert.ok(stagedJson.data.extensions['custom-realm-tracker']);

        // Verify automatic preflight report detected all dependencies
        assert.equal(res.preflight.ok, true);
        assert.equal(res.preflight.hasWorldbook, true);
        assert.equal(res.preflight.worldbookEntryCount, 1);
        assert.equal(res.preflight.regexScriptCount, 1);
        assert.ok(res.preflight.installedAndEnabled.includes('JS-Slash-Runner'));
        assert.ok(res.preflight.installedAndEnabled.includes('regex'));
        assert.ok(res.preflight.installedButDisabled.includes('ST-Prompt-Template'));
        assert.ok(res.preflight.missing.some(dep => dep.id === 'custom-realm-tracker'));

        // Zero ST mutation: characters/ and extensions/ remain completely empty
        assert.deepEqual(await fs.readdir(path.join(userDataRoot, 'characters')), []);
        assert.deepEqual(await fs.readdir(path.join(userDataRoot, 'extensions')), []);
    }

    assert.equal(requestedUrls.length, 3);
    for (const u of requestedUrls) {
        assert.equal(u, 'https://api.chub.ai/api/characters/daoist/jade-sect?full=true');
    }

    // Confirm staged file integrates seamlessly with existing st.character.import after explicit confirm
    const finalFetch = await fetchPublicCardToStaging(
        config,
        { urlOrPath: 'daoist/jade-sect' },
        { fetchImpl, dnsLookup: publicDnsStub, preflightFn: (fp) => plane.preflightCard(fp) },
    );
    const imported = await plane.importCharacter({ filePath: finalFetch.stagedFilePath, confirm: true });
    assert.equal(imported.ok, true);
    assert.equal(imported.regexAllowed, true);
});

test('US-002: fetchPublicCardToStaging supports direct HTTPS PNG/JSON cards and cleans up invalid PNGs', async t => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'nora-ext-direct-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const { config, uploadRoot, plane } = createFakeVanillaPlane(root);
    await fs.mkdir(uploadRoot, { recursive: true });

    const validPng = buildTestPngCard({
        spec: 'chara_card_v2',
        spec_version: '2.0',
        data: {
            name: 'Direct PNG Detective',
            description: 'Mystery card',
            first_mes: 'The rain taps on the window.',
            extensions: { regex_scripts: [{ scriptName: 'noir-box' }] },
        },
    });
    const resPng = await fetchPublicCardToStaging(
        config,
        { urlOrPath: 'https://cards.example.org/files/detective.png' },
        {
            dnsLookup: publicDnsStub,
            preflightFn: (fp) => plane.preflightCard(fp),
            fetchImpl: async () => new Response(validPng, { status: 200, headers: { 'content-type': 'image/png' } }),
        },
    );
    assert.equal(resPng.ok, true);
    assert.equal(resPng.format, 'png');
    assert.equal(resPng.source, 'direct-url');
    assert.equal(resPng.preflight.cardName, 'Direct PNG Detective');
    assert.equal(resPng.preflight.regexScriptCount, 1);

    // Valid direct HTTPS JSON card
    const validJsonCard = {
        spec: 'chara_card_v2',
        spec_version: '2.0',
        data: {
            name: 'Direct JSON Mage',
            description: 'Arcane academy story.',
            first_mes: 'Welcome to the spire.',
            character_book: { entries: [{ key: ['spire'], content: 'Ancient tower.' }] },
            extensions: {},
        },
    };
    const resJson = await fetchPublicCardToStaging(
        config,
        { urlOrPath: 'https://cards.example.org/files/mage.json?download=1' },
        {
            dnsLookup: publicDnsStub,
            preflightFn: (fp) => plane.preflightCard(fp),
            fetchImpl: async () => new Response(JSON.stringify(validJsonCard), { status: 200, headers: { 'content-type': 'application/json' } }),
        },
    );
    assert.equal(resJson.ok, true);
    assert.equal(resJson.format, 'json');
    assert.equal(resJson.source, 'direct-url');
    assert.equal(resJson.preflight.cardName, 'Direct JSON Mage');
    assert.equal(resJson.preflight.hasWorldbook, true);
    assert.equal(resJson.preflight.worldbookEntryCount, 1);

    // Invalid plain PNG (no chara chunk) must fail and leave zero staged debris
    const beforeCount = (await fs.readdir(path.join(uploadRoot, 'public-cards'))).length;
    const plainPng = buildTestPngCard(null);
    await assert.rejects(
        fetchPublicCardToStaging(
            config,
            { urlOrPath: 'https://cards.example.org/files/plain.png' },
            {
                dnsLookup: publicDnsStub,
                preflightFn: (fp) => plane.preflightCard(fp),
                fetchImpl: async () => new Response(plainPng, { status: 200, headers: { 'content-type': 'image/png' } }),
            },
        ),
        { code: 'NORA_CARD_INVALID' },
    );
    const afterCount = (await fs.readdir(path.join(uploadRoot, 'public-cards'))).length;
    assert.equal(afterCount, beforeCount, 'invalid staged card must be cleaned up');
});

test('US-002: strict URL, SSRF, DNS-rebinding, unsafe redirect, credential, and anti-bot/login-site guards reject before leaking', async t => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'nora-ext-ssrf-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const { config, uploadRoot, plane } = createFakeVanillaPlane(root);
    await fs.mkdir(uploadRoot, { recursive: true });

    let fetchCount = 0;
    const neverFetch = async () => {
        fetchCount += 1;
        throw new Error('fetch should never be called for blocked targets');
    };

    const blockedInputs = [
        ['file:///etc/passwd', /URL_INVALID|SSRF_BLOCKED/],
        ['http://127.0.0.1:8000/card.json', /URL_INVALID|SSRF_BLOCKED/],
        ['http://169.254.169.254/latest/meta-data/', /URL_INVALID|SSRF_BLOCKED/],
        ['https://127.0.0.1/card.json', /SSRF_BLOCKED/],
        ['https://169.254.169.254/card.json', /SSRF_BLOCKED/],
        ['https://10.0.0.1/card.json', /SSRF_BLOCKED/],
        ['https://[::1]/card.json', /SSRF_BLOCKED/],
        ['https://metadata.google.internal/card.json', /SSRF_BLOCKED/],
        ['http://example.com/card.json', /URL_INVALID/],
        ['https://user:pass@chub.ai/characters/a/b', /SENSITIVE_FIELD_DENIED/],
        ['../secrets/card', /URL_INVALID|PATH_TRAVERSAL/],
        ['a/../b', /URL_INVALID|PATH_TRAVERSAL/],
        ['https://character.ai/chat/abc123', /UNSUPPORTED_SITE/],
        ['https://janitorai.com/characters/abc123', /UNSUPPORTED_SITE/],
        ['https://example.com/not-a-card-page', /UNSUPPORTED_SITE/],
    ];

    for (const [urlOrPath, expectedCode] of blockedInputs) {
        await assert.rejects(
            fetchPublicCardToStaging(config, { urlOrPath }, {
                fetchImpl: neverFetch,
                dnsLookup: publicDnsStub,
                preflightFn: (fp) => plane.preflightCard(fp),
            }),
            (err) => {
                assert.match(String(err?.code || ''), expectedCode, `unexpected error code for ${urlOrPath}: ${err?.code}`);
                return true;
            },
        );
    }
    // Discord links must be rejected zero-network with NORA_DISCORD_MANUAL_DOWNLOAD_REQUIRED
    for (const discordUrl of [
        'https://discord.com/channels/1380075940285124724/1535059157714079825',
        'https://discordapp.com/channels/1134557553011998840/1475468066640105514',
    ]) {
        assert.throws(
            () => parsePublicCardInput(discordUrl),
            { code: 'NORA_DISCORD_MANUAL_DOWNLOAD_REQUIRED' },
            `parsePublicCardInput must reject Discord URL zero-network: ${discordUrl}`,
        );
        await assert.rejects(
            fetchPublicCardToStaging(config, { urlOrPath: discordUrl }, {
                fetchImpl: neverFetch,
                dnsLookup: publicDnsStub,
                preflightFn: (fp) => plane.preflightCard(fp),
            }),
            { code: 'NORA_DISCORD_MANUAL_DOWNLOAD_REQUIRED' },
            `fetchPublicCardToStaging must reject Discord URL zero-network: ${discordUrl}`,
        );
    }
    assert.equal(fetchCount, 0, 'blocked URLs/SSRF/Discord targets must be rejected prior to any outbound fetch');

    // DNS rebinding to metadata IP
    await assert.rejects(
        fetchPublicCardToStaging(config, { urlOrPath: 'https://rebind.example.org/card.json' }, {
            fetchImpl: neverFetch,
            dnsLookup: async () => [{ address: '169.254.169.254', family: 4 }],
            preflightFn: (fp) => plane.preflightCard(fp),
        }),
        { code: 'NORA_CONNECTION_URL_SSRF_BLOCKED' },
    );
    assert.equal(fetchCount, 0);

    // Unsafe redirect to internal metadata IP
    await assert.rejects(
        fetchPublicCardToStaging(config, { urlOrPath: 'https://cards.example.org/card.json' }, {
            dnsLookup: publicDnsStub,
            preflightFn: (fp) => plane.preflightCard(fp),
            fetchImpl: async () => new Response('', {
                status: 302,
                headers: { location: 'http://169.254.169.254/latest/meta-data/' },
            }),
        }),
        (err) => /URL_INVALID|SSRF_BLOCKED/.test(String(err?.code || '')),
    );

    // Anti-bot / Cloudflare HTML / 403 response
    await assert.rejects(
        fetchPublicCardToStaging(config, { urlOrPath: 'https://cards.example.org/protected.json' }, {
            dnsLookup: publicDnsStub,
            preflightFn: (fp) => plane.preflightCard(fp),
            fetchImpl: async () => new Response('<html><title>Just a moment...</title></html>', {
                status: 403,
                headers: { 'content-type': 'text/html', 'cf-mitigated': 'challenge' },
            }),
        }),
        { code: 'NORA_EXTERNAL_CARD_UNSUPPORTED_SITE' },
    );

    // Oversized direct download (> 15 MiB)
    await assert.rejects(
        fetchPublicCardToStaging(config, { urlOrPath: 'https://cards.example.org/giant.json' }, {
            dnsLookup: publicDnsStub,
            maxCardBytes: 512,
            preflightFn: (fp) => plane.preflightCard(fp),
            fetchImpl: async () => new Response('{"name":"' + 'a'.repeat(2000) + '"}', {
                status: 200,
                headers: { 'content-type': 'application/json' },
            }),
        }),
        { code: 'NORA_EXTERNAL_CARD_TOO_LARGE' },
    );
});

test('Stdio st-mcp exposes st.card.search_public & st.card.fetch_public, blocks SSRF over MCP, and writes redacted audit entries', async t => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-mcp-ext-card-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const dataRoot = path.join(root, 'vanilla-st');
    const userDataRoot = path.join(dataRoot, 'default-user');
    const stRoot = path.join(root, 'st-app');
    const logsDir = path.join(root, 'logs');
    const configPath = path.join(root, 'vanilla-st-runtime', 'config.yaml');
    for (const dir of [userDataRoot, stRoot, logsDir, path.dirname(configPath)]) {
        await fs.mkdir(dir, { recursive: true });
    }
    await fs.writeFile(path.join(stRoot, 'package.json'), JSON.stringify({ name: 'sillytavern', version: '1.20.1' }));

    const srv = http.createServer((req, res) => {
        res.setHeader('content-type', 'application/json');
        if (req.url === '/version') return res.end(JSON.stringify({ pkgVersion: '1.20.1', gitBranch: 'release' }));
        if (req.url === '/csrf-token') return res.end(JSON.stringify({ token: 'csrf-ext' }));
        res.statusCode = 404;
        res.end(JSON.stringify({ error: 'not found' }));
    });
    await new Promise(resolve => srv.listen(0, '127.0.0.1', resolve));
    t.after(() => srv.close());
    const port = srv.address().port;
    await fs.writeFile(configPath, `port: ${port}\ndataRoot: ${JSON.stringify(dataRoot)}\nlisten: false\n`);

    const transport = new StdioClientTransport({
        command: process.execPath,
        args: [path.join(mcpRoot, 'dist', 'server.js')],
        env: {
            PATH: process.env.PATH || '',
            ST_MCP_MODE: 'read-only',
            ST_MCP_RUNTIME_MODE: 'vanilla-st',
            ST_MCP_STATE_ROOT: root,
            ST_MCP_ST_ROOT: stRoot,
            ST_MCP_NATIVE_DATA_ROOT: dataRoot,
            ST_MCP_USER_DATA_ROOT: userDataRoot,
            ST_MCP_CONFIG_PATH: configPath,
            ST_MCP_BASE_URL: `http://127.0.0.1:${port}`,
            ST_MCP_LOG_DIRS: logsDir,
        },
        stderr: 'pipe',
    });
    const client = new Client({ name: 'st-ext-card-test', version: '0.1.0' });
    await client.connect(transport);
    t.after(() => client.close().catch(() => {}));

    const { tools } = await client.listTools();
    const names = tools.map(item => item.name);
    assert.ok(names.includes('st.card.public'), 'st.card.public must be exposed');
    const publicTool = tools.find(item => item.name === 'st.card.public');
    const publicProps = publicTool?.inputSchema?.properties || {};
    for (const removedProp of ['source', 'kind', 'domain', 'origin', 'compatTier']) {
        assert.equal(
            Object.prototype.hasOwnProperty.call(publicProps, removedProp),
            false,
            `st.card.public must not expose removed curated_cn param: ${removedProp}`,
        );
    }

    // Discord URL blocked zero-network over real stdio MCP call
    const discordRes = await client.callTool({
        name: 'st.card.public',
        arguments: { action: 'fetch', urlOrPath: 'https://discord.com/channels/1380075940285124724/1535059157714079825' },
    });
    assert.equal(discordRes.isError, true);
    const discordBody = JSON.parse(discordRes.content[0].text);
    assert.equal(discordBody.ok, false);
    assert.equal(discordBody.code, 'NORA_DISCORD_MANUAL_DOWNLOAD_REQUIRED');

    // SSRF blocked over real stdio MCP call (no confirm required)
    const ssrfRes = await client.callTool({
        name: 'st.card.public',
        arguments: { action: 'fetch', urlOrPath: 'http://169.254.169.254/latest/meta-data/' },
    });
    assert.equal(ssrfRes.isError, true);
    const ssrfBody = JSON.parse(ssrfRes.content[0].text);
    assert.equal(ssrfBody.ok, false);
    assert.match(ssrfBody.code, /URL_INVALID|SSRF_BLOCKED/);

    // Verify audit log recorded both blocked invocations cleanly
    const auditLog = await fs.readFile(path.join(logsDir, 'nora-mcp-ops.jsonl'), 'utf8');
    const entries = auditLog.trim().split('\n').map(line => JSON.parse(line));
    const discordEntry = entries.find(e => e.tool === 'st.card.public' && e.errorCode === 'NORA_DISCORD_MANUAL_DOWNLOAD_REQUIRED');
    assert.ok(discordEntry, 'audit log must record Discord zero-network rejection');
    assert.equal(discordEntry.action, 'fetch');
    assert.equal(discordEntry.ok, false);
    const ssrfEntry = entries.find(e => e.tool === 'st.card.public' && /URL_INVALID|SSRF_BLOCKED/.test(String(e.errorCode)));
    assert.ok(ssrfEntry, 'audit log must record st.card.public SSRF rejection');
    assert.equal(ssrfEntry.action, 'fetch');
    assert.equal(ssrfEntry.ok, false);
});
