import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { parsePublicCardInput } from '../dist/st/external-cards.js';

const mcpRoot = fileURLToPath(new URL('..', import.meta.url));
const repoRoot = path.resolve(mcpRoot, '..');
const catalogPath = path.join(mcpRoot, 'data', 'nora-catalog.json');

async function loadReleaseSourceModule() {
    const candidates = [
        path.join(repoRoot, 'tooling', 'release', 'release-source.mjs'),
        path.join(repoRoot, 'ops', 'scripts', 'release-source.mjs'),
    ];
    const target = candidates.find(candidate => fsSync.existsSync(candidate));
    if (!target) {
        throw new Error(`release-source.mjs not found in ${candidates.join(' or ')}`);
    }
    return import(pathToFileURL(target).href);
}

const BANNED_COMMUNITY_NAME_RE = /类脑|odysseia|[oοΟ][δΔ][υΥ][σΣ][σΣ][εΕ][ιΙ][αΑ]/i;
const BANNED_DISK_RUBRIC_RE = /"score"\s*:|"archetype"\s*:|honest-v\d+|\bPR0[1-9]\b|[（(]\s*PR0[1-9]/i;

async function loadCuratedModule() {
    return import('../dist/st/curated-catalog.js');
}

test('US-001 packaging: nora-catalog.json is purified at rest (qualityRank, zero score/archetype/rubric/banned names) and packaged under nora-mcp', async t => {
    const {
        assertSafeReleasePath,
        collectRuntimeFiles,
        releaseModuleFor,
    } = await loadReleaseSourceModule();
    const raw = await fs.readFile(catalogPath, 'utf8');
    assert.equal(BANNED_COMMUNITY_NAME_RE.test(raw), false, 'nora-catalog.json must contain zero overt community names');
    assert.equal(BANNED_DISK_RUBRIC_RE.test(raw), false, 'nora-catalog.json on disk must contain zero score/archetype/honest-v*/PR0x tokens');

    const parsed = JSON.parse(raw);
    assert.equal(parsed.schemaVersion, 'nora-catalog-v2.1');
    assert.equal(parsed.cards.length, 94);
    assert.equal(parsed.presets.length, 4);
    for (const [listName, list] of [['cards', parsed.cards], ['presets', parsed.presets]]) {
        const ranks = list.map(item => item.qualityRank);
        assert.ok(
            ranks.every(r => Number.isInteger(r) && r >= 1 && r <= list.length),
            `${listName} must carry integer qualityRank 1..${list.length}`,
        );
        assert.equal(new Set(ranks).size, list.length, `${listName} qualityRank values must be unique 1..${list.length}`);
        for (const item of list) {
            assert.equal('score' in item, false, `${listName} item ${item.name} must not persist score on disk`);
            assert.equal('archetype' in item, false, `${listName} item ${item.name} must not persist archetype on disk`);
        }
    }

    const pkg = JSON.parse(await fs.readFile(path.join(mcpRoot, 'package.json'), 'utf8'));
    assert.ok(Array.isArray(pkg.files) && pkg.files.includes('data'), 'nora-mcp/package.json files must include "data"');

    // Release path guard allows nora-mcp/data/nora-catalog.json while still blocking other data/ paths
    assert.doesNotThrow(() => assertSafeReleasePath('nora-mcp/data/nora-catalog.json'));
    assert.throws(() => assertSafeReleasePath('nora-mcp/data/other.json'), /forbidden in a release/i);
    assert.throws(() => assertSafeReleasePath('data/default-user/settings.json'), /forbidden in a release/i);
    assert.equal(releaseModuleFor('nora-mcp/data/nora-catalog.json'), 'nora-mcp');

    // Verify collectRuntimeFiles selects nora-mcp/data/nora-catalog.json into runtime output
    const tmpStage = await fs.mkdtemp(path.join(os.tmpdir(), 'nora-catalog-release-'));
    t.after(() => fs.rm(tmpStage, { recursive: true, force: true }));
    await fs.mkdir(path.join(tmpStage, 'nora-mcp', 'dist'), { recursive: true });
    await fs.mkdir(path.join(tmpStage, 'nora-mcp', 'data'), { recursive: true });
    await fs.writeFile(path.join(tmpStage, 'nora-mcp', 'dist', 'server.js'), '// stub\n');
    await fs.writeFile(path.join(tmpStage, 'nora-mcp', 'data', 'nora-catalog.json'), raw);
    const collected = collectRuntimeFiles(tmpStage, ['nora-mcp/data/nora-catalog.json']);
    assert.ok(collected.includes('nora-mcp/data/nora-catalog.json'), 'collectRuntimeFiles must include nora-mcp/data/nora-catalog.json');
});

test('US-001 Scenario 1: curated_cn genre search & natural Chinese query return 大周日暮录, exclude recommendable:false cards, and strip scores/jargon/community names', async () => {
    const { searchCuratedCnCatalog } = await loadCuratedModule();

    const byDomain = await searchCuratedCnCatalog({ domain: '仙侠', limit: 6 });
    assert.equal(byDomain.ok, true);
    assert.equal(byDomain.readOnly, true);
    assert.equal(byDomain.source, 'curated_cn');
    assert.equal(byDomain.endpointHost, 'local-catalog');
    assert.ok(byDomain.items.some(item => item.name === '大周日暮录'), 'domain=仙侠 must return 大周日暮录');
    assert.equal(byDomain.items.some(item => item.name === '红尘客栈'), false, 'recommendable:false 红尘客栈 must never appear in items');
    assert.equal(byDomain.cautionMatches.length, 0, 'domain browse without pointed query must have 0 cautionMatches');

    const dazhou = byDomain.items.find(item => item.name === '大周日暮录');
    assert.match(String(dazhou.source?.discordUrl || ''), /^https:\/\/discord\.com\/channels\//);
    assert.ok(dazhou.source?.accessNote, 'must include subtle accessNote');
    assert.equal(dazhou.mvuReadyOnInstance, true, 'out_of_box card must always report mvuReadyOnInstance=true');
    assert.equal('score' in dazhou, false, 'score must be stripped from output');
    assert.equal('archetype' in dazhou, false, 'archetype must be stripped from output');
    assert.equal('qualityRank' in dazhou, false, 'qualityRank must be stripped from output');
    assert.ok(dazhou.reviewNotesForNoraTranslation, 'reviewNotesForNoraTranslation must wrap highlights/cautions');
    assert.ok(typeof byDomain.presentationHint === 'string' && byDomain.presentationHint.length > 0);

    const byNaturalQuery = await searchCuratedCnCatalog({ query: '类脑有什么古风仙侠好卡', limit: 6 });
    assert.ok(byNaturalQuery.items.some(item => item.name === '大周日暮录'), 'natural query with 类脑 prefix must recall 大周日暮录');
    assert.equal(byNaturalQuery.items.some(item => item.name === '红尘客栈'), false);
    assert.equal(byNaturalQuery.cautionMatches.length, 0);

    for (const payload of [byDomain, byNaturalQuery]) {
        const serialized = JSON.stringify(payload);
        assert.equal(BANNED_COMMUNITY_NAME_RE.test(serialized), false, 'response JSON must contain zero banned community names');
        assert.equal(/8\.61|7\.79|honest-v3|PR0[1-9]/i.test(serialized), false, 'response JSON must strip internal scores and rubric codes');
    }
});

test('US-001 Scenario 2: pointed queries hit cautionMatches for recommendable:false cards & presets without leaking them into items or exposing rubric codes', async () => {
    const { searchCuratedCnCatalog } = await loadCuratedModule();

    const innRes = await searchCuratedCnCatalog({ query: '红尘客栈好玩吗', kind: 'all' });
    assert.equal(innRes.items.some(item => item.name === '红尘客栈'), false, '红尘客栈 must never enter items');
    assert.ok(innRes.cautionMatches.some(item => item.name === '红尘客栈'), 'pointed query must hit cautionMatches for 红尘客栈');
    const inn = innRes.cautionMatches.find(item => item.name === '红尘客栈');
    assert.equal(inn.recommendationVerdict, 'caution_do_not_recommend');
    assert.equal('score' in inn, false);
    assert.equal('archetype' in inn, false);
    assert.match(JSON.stringify(inn), /CicaTavern|非标准|宿主冲突/);

    const dsRes = await searchCuratedCnCatalog({ query: 'deepseek v4 破限', kind: 'all' });
    assert.equal(dsRes.items.some(item => /deepseek v4 破限/i.test(item.name)), false);
    assert.ok(dsRes.cautionMatches.some(item => /deepseek v4 破限/i.test(item.name)));
    const ds = dsRes.cautionMatches.find(item => /deepseek v4 破限/i.test(item.name));
    assert.equal(ds.recommendationVerdict, 'caution_do_not_recommend');

    const dragonRes = await searchCuratedCnCatalog({ query: '龙族Prime', kind: 'card' });
    assert.ok(dragonRes.cautionMatches.some(item => item.name === '龙族Prime'));
    assert.equal(/honest-v3/i.test(JSON.stringify(dragonRes)), false, 'must strip honest-v3 from 龙族Prime oneLiner');

    const presetRes = await searchCuratedCnCatalog({ query: '创世回廊', kind: 'preset' });
    assert.ok(presetRes.items.some(item => item.name.includes('创世回廊')));
    assert.equal(/PR0[1-9]|honest-v3/i.test(JSON.stringify(presetRes)), false, 'must strip (PR0x) codes from 创世回廊 highlights');
});

test('US-001 Scenario 3: alias recall (pjsk / 喵赛亚), filters (nsfw / origin / compatTier / synonyms), and live MagVarUpdate instance awareness', async () => {
    const { searchCuratedCnCatalog } = await loadCuratedModule();

    const makeMockHttp = (mvuInstalled, mvuDisabled = false) => ({
        get: async (route) => {
            if (route === '/api/extensions/discover') {
                return mvuInstalled
                    ? [{ type: 'local', name: 'third-party/MagVarUpdate' }]
                    : [{ type: 'local', name: 'third-party/JS-Slash-Runner' }];
            }
            throw new Error(`unexpected GET ${route}`);
        },
        post: async (route) => {
            if (route === '/api/settings/get') {
                return {
                    settings: JSON.stringify({
                        extension_settings: {
                            disabledExtensions: mvuDisabled ? ['third-party/MagVarUpdate'] : [],
                        },
                    }),
                };
            }
            throw new Error(`unexpected POST ${route}`);
        },
    });

    const pjskReady = await searchCuratedCnCatalog(
        { query: 'pjsk' },
        { http: makeMockHttp(true, false) },
    );
    assert.ok(pjskReady.items.length > 0);
    assert.match(pjskReady.items[0].name, /pjsk|初音未来/i);
    assert.equal(pjskReady.items[0].mvuReadyOnInstance, true);
    assert.equal(pjskReady.instanceMvuStatus, 'ready');

    const pjskDisabled = await searchCuratedCnCatalog(
        { query: 'pjsk' },
        { http: makeMockHttp(true, true) },
    );
    assert.equal(pjskDisabled.items[0].mvuReadyOnInstance, false);
    assert.equal(pjskDisabled.instanceMvuStatus, 'not_ready');

    const pjskOffline = await searchCuratedCnCatalog(
        { query: 'pjsk' },
        { http: { get: async () => { throw new Error('ECONNREFUSED'); }, post: async () => { throw new Error('ECONNREFUSED'); } } },
    );
    assert.equal(pjskOffline.ok, true, 'must degrade gracefully when ST is offline');
    assert.equal(pjskOffline.items[0].mvuReadyOnInstance, false);
    assert.equal(pjskOffline.instanceMvuStatus, 'unknown');

    const meowPreset = await searchCuratedCnCatalog({ query: '喵赛亚', kind: 'preset' });
    assert.ok(meowPreset.items.length > 0);
    assert.match(meowPreset.items[0].name, /喵赛亚/);

    // NSFW filter semantics: undefined -> both SFW & NSFW; false -> SFW only; true -> NSFW only
    const allRatings = await searchCuratedCnCatalog({ limit: 10 });
    const ratingsSet = new Set(allRatings.items.map(i => i.contentRating));
    assert.ok(ratingsSet.has('SFW') && ratingsSet.has('NSFW'), 'nsfw=undefined must return both SFW and NSFW');

    const sfwOnly = await searchCuratedCnCatalog({ nsfw: false, limit: 10 });
    assert.ok(sfwOnly.items.length > 0 && sfwOnly.items.every(i => i.contentRating === 'SFW'));

    const nsfwOnly = await searchCuratedCnCatalog({ nsfw: true, limit: 10 });
    assert.ok(nsfwOnly.items.length > 0 && nsfwOnly.items.every(i => i.contentRating === 'NSFW'));

    const oobOnly = await searchCuratedCnCatalog({ compatTier: 'out_of_box', limit: 10 });
    assert.ok(oobOnly.items.length > 0 && oobOnly.items.every(i => i.runtimeGuide?.noraCompatTier === 'out_of_box'));

    const fanficOnly = await searchCuratedCnCatalog({ origin: '同人', limit: 10 });
    assert.ok(fanficOnly.items.length > 0 && fanficOnly.items.every(i => i.origin === '同人'));

    // Synonym expansion: 修仙 -> 仙侠, 末日 -> 末世, 克苏鲁 -> COC/TRPG
    const xiuxian = await searchCuratedCnCatalog({ query: '修仙', limit: 6 });
    assert.ok(xiuxian.items.some(i => (i.domains || []).includes('东方古风与仙侠')));
    const mori = await searchCuratedCnCatalog({ query: '末日生存', limit: 6 });
    assert.ok(mori.items.some(i => (i.domains || []).includes('末世科幻与生存')));
});

test('US-001 path security & mtimeMs cache: ST_MCP_CATALOG_PATH blocks traversal & symlinks and reloads on file update', async t => {
    const { searchCuratedCnCatalog } = await loadCuratedModule();
    const tmpDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'nora-cat-sec-')));
    t.after(() => fs.rm(tmpDir, { recursive: true, force: true }));

    // Traversal rejected (use raw string with '..' so path.join does not normalize it away)
    await assert.rejects(
        searchCuratedCnCatalog({ query: '仙侠' }, { catalogPath: `${tmpDir}/../nora-catalog.json` }),
        { code: 'NORA_CATALOG_PATH_DENIED' },
    );

    // Symlink leaf rejected
    const realFile = path.join(tmpDir, 'real-catalog.json');
    const linkFile = path.join(tmpDir, 'link-catalog.json');
    const miniCatalog = {
        schemaVersion: 'nora-catalog-v2.1',
        cards: [{
            id: 'test-1',
            name: '测试一剑',
            aliases: ['一剑'],
            recommendable: true,
            qualityRank: 1,
            contentRating: 'SFW',
            origin: '原创',
            primaryDomain: '东方古风与仙侠',
            domains: ['东方古风与仙侠'],
            focuses: [],
            styleTags: ['修仙'],
            oneLiner: '初版测试卡',
            highlights: ['亮点一'],
            cautions: [],
            runtimeGuide: { noraCompatTier: 'out_of_box' },
            source: { platform: 'discord-cn-community', discordUrl: 'https://discord.com/channels/1/2', verified: true, accessNote: '测试' },
        }],
        presets: [],
    };
    await fs.writeFile(realFile, JSON.stringify(miniCatalog));
    await fs.symlink(realFile, linkFile);

    await assert.rejects(
        searchCuratedCnCatalog({ query: '测试一剑' }, { catalogPath: linkFile }),
        { code: 'NORA_CATALOG_PATH_DENIED' },
    );

    // Valid override loads and reloads when mtime changes
    const first = await searchCuratedCnCatalog({ query: '测试一剑' }, { catalogPath: realFile });
    assert.equal(first.items[0].oneLiner, '初版测试卡');

    miniCatalog.cards[0].oneLiner = '二版更新卡';
    await fs.writeFile(realFile, JSON.stringify(miniCatalog));
    const futureTime = new Date(Date.now() + 5000);
    await fs.utimes(realFile, futureTime, futureTime);

    const second = await searchCuratedCnCatalog({ query: '测试一剑' }, { catalogPath: realFile });
    assert.equal(second.items[0].oneLiner, '二版更新卡');
});

test('US-001 Scenario 4: Discord fetch guard rejects zero-network with NORA_DISCORD_MANUAL_DOWNLOAD_REQUIRED, and stdio st.card.public routes curated_cn vs Chub with accurate audit meta', async t => {
    const { resolvePublicSearchSource } = await loadCuratedModule();
    assert.equal(resolvePublicSearchSource({ query: 'detective' }), 'chub');
    assert.equal(resolvePublicSearchSource({ query: '类脑有什么古风仙侠好卡' }), 'curated_cn');
    assert.equal(resolvePublicSearchSource({ domain: '仙侠' }), 'curated_cn');
    assert.equal(resolvePublicSearchSource({ source: 'chub', query: '修仙' }), 'chub');
    assert.equal(resolvePublicSearchSource({ source: 'curated_cn', query: 'pjsk' }), 'curated_cn');

    // Discord URL zero-network rejection
    assert.throws(
        () => parsePublicCardInput('https://discord.com/channels/1134557553011998840/1475468066640105514'),
        { code: 'NORA_DISCORD_MANUAL_DOWNLOAD_REQUIRED' },
    );
    assert.throws(
        () => parsePublicCardInput('https://discordapp.com/channels/1134557553011998840/1475468066640105514'),
        { code: 'NORA_DISCORD_MANUAL_DOWNLOAD_REQUIRED' },
    );

    // Real stdio MCP test
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-mcp-curated-')));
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
        if (req.url === '/csrf-token') return res.end(JSON.stringify({ token: 'csrf-curated' }));
        if (req.url === '/api/extensions/discover') {
            return res.end(JSON.stringify([
                { type: 'local', name: 'third-party/JS-Slash-Runner' },
                { type: 'local', name: 'third-party/MagVarUpdate' },
            ]));
        }
        if (req.url === '/api/settings/get') {
            return res.end(JSON.stringify({ settings: JSON.stringify({ extension_settings: { disabledExtensions: [] } }) }));
        }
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
    const client = new Client({ name: 'st-curated-test', version: '0.1.0' });
    await client.connect(transport);
    t.after(() => client.close().catch(() => {}));

    // Auto-route CJK query to curated_cn
    const searchRes = await client.callTool({
        name: 'st.card.public',
        arguments: { action: 'search', query: '类脑有什么古风仙侠好卡' },
    });
    assert.notEqual(searchRes.isError, true);
    const searchBody = JSON.parse(searchRes.content[0].text);
    assert.equal(searchBody.ok, true);
    assert.equal(searchBody.source, 'curated_cn');
    assert.equal(searchBody.endpointHost, 'local-catalog');
    assert.ok(searchBody.items.some(i => i.name === '大周日暮录'));
    assert.equal(BANNED_COMMUNITY_NAME_RE.test(searchRes.content[0].text), false);

    // Live MagVarUpdate awareness over stdio
    const pjskRes = await client.callTool({
        name: 'st.card.public',
        arguments: { action: 'search', source: 'curated_cn', query: 'pjsk' },
    });
    const pjskBody = JSON.parse(pjskRes.content[0].text);
    assert.equal(pjskBody.items[0].mvuReadyOnInstance, true);

    // Discord URL fetch blocked zero-network
    const discordFetchRes = await client.callTool({
        name: 'st.card.public',
        arguments: { action: 'fetch', urlOrPath: 'https://discord.com/channels/1134557553011998840/1475468066640105514' },
    });
    assert.equal(discordFetchRes.isError, true);
    const discordBody = JSON.parse(discordFetchRes.content[0].text);
    assert.equal(discordBody.code, 'NORA_DISCORD_MANUAL_DOWNLOAD_REQUIRED');

    // Audit log records source=curated_cn and endpointHost=local-catalog
    const auditLog = await fs.readFile(path.join(logsDir, 'nora-mcp-ops.jsonl'), 'utf8');
    const entries = auditLog.trim().split('\n').map(line => JSON.parse(line));
    const curatedAudit = entries.find(e => e.tool === 'st.card.public' && e.action === 'search' && e.source === 'curated_cn');
    assert.ok(curatedAudit, 'audit log must record curated_cn search');
    assert.equal(curatedAudit.endpointHost, 'local-catalog');
});

test('US-001 Round 4 IR coverage gate: unlisted titles/IPs return zero false positives with no_match, same-IP derivatives return related_only, and genuine genre/IP combos recall 100%', async () => {
    const { searchCuratedCnCatalog } = await loadCuratedModule();

    // 1. Unlisted proper names & unlisted IP + generic words -> 0 false positives + no_match + notInCatalogHint
    const unlistedQueries = [
        '雾港白噪音',
        '有人玩过雾港白噪音这张卡吗',
        '看到一张叫深渊夜行录的卡怎么样',
        '赛博重庆2099',
        '原神提瓦特日常卡',
        '极乐迪斯科同人',
        '星铁列车团宠卡',
    ];
    for (const q of unlistedQueries) {
        const res = await searchCuratedCnCatalog({ query: q, kind: 'all' });
        assert.equal(res.items.length, 0, `Unlisted query ${q} must return 0 items, got: ${JSON.stringify(res.items.map(i => i.name))}`);
        assert.equal(res.cautionMatches.length, 0, `Unlisted query ${q} must return 0 cautionMatches`);
        assert.equal(res.exactTitleOrAliasMatch, false, `Unlisted query ${q} must have exactTitleOrAliasMatch=false`);
        assert.equal(res.catalogMatchStatus, 'no_match', `Unlisted query ${q} must have catalogMatchStatus='no_match'`);
        assert.ok(
            typeof res.notInCatalogHint === 'string' && res.notInCatalogHint.includes('st.card.preflight'),
            `Unlisted query ${q} must emit notInCatalogHint guiding to st.card.preflight`,
        );
    }

    // 2. Same-IP unlisted derivative subtitle -> related_only + exactTitleOrAliasMatch=false
    for (const q of ['霍格沃茨黑魔法学院', '霍格沃茨魔法觉醒']) {
        const res = await searchCuratedCnCatalog({ query: q, kind: 'card' });
        assert.ok(res.items.length > 0, `Same-IP derivative query ${q} should surface related IP card`);
        assert.ok(res.items.some(i => i.name.includes('霍格沃茨')), `Expected Hogwarts card for ${q}`);
        assert.equal(res.exactTitleOrAliasMatch, false, `Unlisted derivative ${q} must have exactTitleOrAliasMatch=false`);
        assert.equal(res.catalogMatchStatus, 'related_only', `Unlisted derivative ${q} must have catalogMatchStatus='related_only'`);
    }

    // 3. Explicit status on exact_match & caution_match
    const exactCard = await searchCuratedCnCatalog({ query: '大周日暮录' });
    assert.equal(exactCard.exactTitleOrAliasMatch, true);
    assert.equal(exactCard.catalogMatchStatus, 'exact_match');

    const exactAlias = await searchCuratedCnCatalog({ query: 'pjsk' });
    assert.equal(exactAlias.exactTitleOrAliasMatch, true);
    assert.equal(exactAlias.catalogMatchStatus, 'exact_match');

    const cautionCard = await searchCuratedCnCatalog({ query: '听说红尘客栈这张卡很火怎么样', kind: 'all' });
    assert.equal(cautionCard.exactTitleOrAliasMatch, true);
    assert.equal(cautionCard.catalogMatchStatus, 'caution_match');
    assert.ok(cautionCard.cautionMatches.some(i => i.name === '红尘客栈'));

    // 4. Genuine Chinese genre / listed-IP queries retain 100% recall
    const positiveCases = [
        ['古风仙侠', item => (item.domains || []).includes('东方古风与仙侠')],
        ['现代都市多女主经营', item => (item.domains || []).includes('现代都市')],
        ['想玩克苏鲁跑团', item => JSON.stringify(item).includes('克苏鲁') || JSON.stringify(item).includes('跑团')],
        ['火影同人卡', item => item.name.includes('火影')],
        ['修仙养成', item => (item.domains || []).includes('东方古风与仙侠')],
        ['校园纯爱', item => (item.domains || []).includes('校园与青春')],
        ['末世丧尸求生', item => (item.domains || []).includes('末世科幻与生存')],
        ['直播管人', item => JSON.stringify(item).includes('直播') || JSON.stringify(item).includes('管人')],
    ];
    for (const [q, predicate] of positiveCases) {
        const res = await searchCuratedCnCatalog({ query: q, limit: 6 });
        assert.ok(res.items.length > 0, `Genuine query ${q} must recall >=1 item`);
        assert.ok(res.items.some(predicate), `Genuine query ${q} must recall a relevant item, got: ${res.items.map(i => i.name).join(', ')}`);
    }
});
