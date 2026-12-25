import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const mcpRoot = fileURLToPath(new URL('..', import.meta.url));

test('Stage 1.4 (1): card-guide-extractor — SSRF guard, library filter, jsDelivr 403/404 -> raw.githubusercontent.com fallback, <script> CJK FAQ/depth/tag extraction, 1-hop ./assets/*.js shell, 5m cache, silent degradation', async (t) => {
    const {
        filterExternalAppUrls,
        buildJsDelivrGitHubFallbackUrl,
        extractExternalAppDigest,
        clearExternalAppDigestCache,
        extractTavernHelperVariables,
        summarizeCharacterVariables,
    } = await import('../dist/st/card-guide-extractor.js');

    clearExternalAppDigestCache();

    // 1. Library & static asset filtering
    const filtered = filterExternalAppUrls([
        'https://fonts.googleapis.com/css2?family=Noto+Sans',
        'https://fonts.gstatic.com/s/font.woff2',
        'https://cdn.jsdelivr.net/npm/jquery@3.7.1/dist/jquery.min.js',
        'https://cdn.jsdelivr.net/gh/mvu/MagVarUpdate@main/dist/mvu_zod.js',
        'https://cdn.tailwindcss.com/3.4.0',
        'https://example.com/banner.png',
        'http://insecure.example.com/app.html',
        'https://cdn.jsdelivr.net/gh/demo-author/rent-bf@v1.2/dist/phone.html',
    ]);
    assert.deepEqual(filtered, ['https://cdn.jsdelivr.net/gh/demo-author/rent-bf@v1.2/dist/phone.html']);

    // 2. jsDelivr -> raw.githubusercontent.com fallback URL builder
    assert.equal(
        buildJsDelivrGitHubFallbackUrl('https://cdn.jsdelivr.net/gh/demo-author/rent-bf@v1.2/dist/phone.html'),
        'https://raw.githubusercontent.com/demo-author/rent-bf/v1.2/dist/phone.html',
    );
    assert.equal(buildJsDelivrGitHubFallbackUrl('https://example.com/app.html'), null);

    // 3. SSRF hard-rejects non-https, embedded creds, loopback, private & metadata IPs (and DNS->private)
    for (const badUrl of [
        'http://cdn.jsdelivr.net/gh/a/b@v1/app.html',
        'file:///etc/passwd',
        'https://user:pass@example.com/app.html',
        'https://localhost/app.html',
        'https://127.0.0.1/app.html',
        'https://169.254.169.254/latest/meta-data',
        'https://10.0.0.5/app.html',
        'https://192.168.1.10/app.html',
        'https://[::1]/app.html',
    ]) {
        const res = await extractExternalAppDigest(badUrl, {
            fetchImpl: async () => {
                throw new Error(`SSRF URL ${badUrl} MUST NOT be fetched`);
            },
        });
        assert.equal(res.status, 'blocked-ssrf', `Expected blocked-ssrf for ${badUrl}, got ${JSON.stringify(res)}`);
    }

    const dnsPrivate = await extractExternalAppDigest('https://evil-rebind.example.com/app.html', {
        dnsLookup: async () => [{ address: '169.254.169.254', family: 4 }],
        fetchImpl: async () => {
            throw new Error('DNS rebind to metadata IP MUST NOT be fetched');
        },
    });
    assert.equal(dnsPrivate.status, 'blocked-ssrf');

    // 4. jsDelivr 403 -> auto-fallback to raw.githubusercontent.com + bundled <script> CJK FAQ/depth/tag/configKey extraction + 5m cache
    const fetchedUrls = [];
    const mockReactSingleFileHtml = `<!DOCTYPE html><html><head><title>租借男友手机端</title></head><body><div id="root"><h1>好男孩派单系统</h1><p>10月9日起接单，点击下方菜单查看使用说明。</p></div><script>
const FAQ_LIST = [
  "Q1：怎么开始接单？在手机主页点击今日派单即可进入第一单。",
  "Q5：使用 DeepSeek（DS）模型游玩时，强烈建议将用户深度改为 1，避免小手机状态栏失灵或重复输出。",
  "Q6：后台小手机总结支持配置独立的副 API（subApi），可在卡片变量中填写地址、密钥和模型。"
];
const PROTOCOL_HINT = "每轮正文请包裹在 <SUOT>...</SUOT> 与 <options>...</options> 标签中。";
const CFG = { storageKey: "rent_bf_subApi", fields: ["subApi", "apiUrl", "apiKey", "model"] };
localStorage.setItem("rent_bf_subApi", "{}");
</script></body></html>`;

    const publicDns = async () => [{ address: '93.184.216.34', family: 4 }];
    const mockFetchJsDelivr = async (url) => {
        const u = String(url);
        fetchedUrls.push(u);
        if (u.startsWith('https://cdn.jsdelivr.net/')) {
            return new Response('Package size exceeded the configured limit of 50 MB.', { status: 403 });
        }
        if (u === 'https://raw.githubusercontent.com/demo-author/rent-bf/v1.2/dist/phone.html') {
            return new Response(mockReactSingleFileHtml, {
                status: 200,
                headers: { 'content-type': 'text/html; charset=utf-8' },
            });
        }
        return new Response('Not Found', { status: 404 });
    };

    const digest1 = await extractExternalAppDigest(
        'https://cdn.jsdelivr.net/gh/demo-author/rent-bf@v1.2/dist/phone.html',
        { fetchImpl: mockFetchJsDelivr, dnsLookup: publicDns },
    );
    assert.equal(digest1.status, 'ok');
    assert.equal(digest1.usedFallback, true);
    assert.equal(digest1.effectiveUrl, 'https://raw.githubusercontent.com/demo-author/rent-bf/v1.2/dist/phone.html');
    assert.ok(digest1.visibleText.includes('好男孩派单系统'));
    const joinedGuides = (digest1.scriptGuides || []).join('\n');
    assert.ok(joinedGuides.includes('Q5') && joinedGuides.includes('用户深度'), `Expected Q5 depth guidance, got: ${joinedGuides}`);
    assert.ok(digest1.tagProtocols.includes('SUOT'));
    assert.ok(digest1.tagProtocols.includes('options'));
    assert.ok(digest1.configKeys.includes('subApi'));

    // Cache hit within 5m must not re-fetch
    const callsBefore = fetchedUrls.length;
    const digestCached = await extractExternalAppDigest(
        'https://cdn.jsdelivr.net/gh/demo-author/rent-bf@v1.2/dist/phone.html',
        { fetchImpl: mockFetchJsDelivr, dnsLookup: publicDns },
    );
    assert.equal(fetchedUrls.length, callsBefore, 'Second call within 5m must hit memory cache');
    assert.equal(digestCached.status, 'ok');

    // 5. Thin shell HTML follows at most 1 same-origin relative ./assets/*.js bundle (via local loopback test server)
    const shellHits = [];
    const srv = http.createServer((req, res) => {
        shellHits.push(req.url);
        if (req.url === '/app/index.html') {
            res.setHeader('content-type', 'text/html; charset=utf-8');
            res.end(`<!doctype html><html><body><div id="app"></div><script type="module" src="./assets/main-abc123.js"></script><script src="./assets/second-ignored.js"></script><script src="https://other.example/evil.js"></script></body></html>`);
            return;
        }
        if (req.url === '/app/assets/main-abc123.js') {
            res.setHeader('content-type', 'application/javascript; charset=utf-8');
            res.end(`export const MANUAL = "使用说明：先在状态面板填写副 API（auxApi），回复格式需包含 <StatusData> 与 <content> 标签，遇到白屏请开启 JS-Slash-Runner。";`);
            return;
        }
        res.statusCode = 404;
        res.end('not found');
    });
    await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
    t.after(() => srv.close());
    const port = srv.address().port;

    const shellDigest = await extractExternalAppDigest(`http://127.0.0.1:${port}/app/index.html`, {
        allowLoopbackForTest: true,
    });
    assert.equal(shellDigest.status, 'ok');
    assert.deepEqual(shellHits, ['/app/index.html', '/app/assets/main-abc123.js'], 'Shell page must follow at most 1 same-origin relative ./assets/*.js');
    assert.ok((shellDigest.scriptGuides || []).join('\n').includes('JS-Slash-Runner'));
    assert.ok(shellDigest.tagProtocols.includes('StatusData'));
    assert.ok(shellDigest.tagProtocols.includes('content'));

    // 6. Offline / network error silently degrades without throwing
    const offlineDigest = await extractExternalAppDigest('https://offline.example.invalid/app.html', {
        dnsLookup: publicDns,
        fetchImpl: async () => {
            throw new Error('ECONNREFUSED');
        },
    });
    assert.equal(offlineDigest.status, 'fetch-failed');

    // 7. Dual-format tavern_helper variables extraction + secret redaction summary
    const tupleVars = extractTavernHelperVariables({
        tavern_helper: [
            ['scripts', [{ id: 's1', name: 'init', enabled: true, content: 'x' }]],
            ['variables', { subApi: { url: 'https://api.example/v1', key: 'sk-never-leak-tuple-99', model: 'gpt-4o' }, mode: 'normal' }],
        ],
    });
    assert.equal(tupleVars.format, 'tuple');
    assert.equal(tupleVars.variables.mode, 'normal');

    const varSummary = summarizeCharacterVariables(tupleVars.variables);
    const varSummaryStr = JSON.stringify(varSummary);
    assert.equal(varSummaryStr.includes('sk-never-leak-tuple-99'), false);
    assert.ok(varSummaryStr.includes('<REDACTED>'));
    assert.ok(varSummary.fields?.subApi);
});

test('Stage 1.4 (1b): card-guide-extractor — full <=1.5MB linear scan past 830KB, {key/title/label/q, desc/content/text/a} pairing up to 12 items, minified code filtering, and regex \\b / [ tag boundaries', async () => {
    const {
        extractExternalAppDigest,
        extractCustomTagProtocols,
        clearExternalAppDigestCache,
    } = await import('../dist/st/card-guide-extractor.js');

    clearExternalAppDigestCache();

    // 1. Custom tag protocol extraction with JS regex \b and [ boundaries (no plain <SUOT> / <options>)
    const regexOnlyTags = extractCustomTagProtocols([
        `const re1 = /<SUOT\\b[^>]*>([\\s\\S]*?)<\\/SUOT>/i;`,
        `const re2 = /<options\\b[^>]*>([\\s\\S]*?)<\\/options>/i;`,
        `const re3 = /<CustomPanel[^>]*>([\\s\\S]*?)<\\/CustomPanel>/i;`,
        `const re4 = new RegExp("<StatusData\\\\b[^>]*>", "i");`,
        `type SafeGeneric = Array<string>; const html = "<div class='x'><span>ok</span></div>";`,
    ]);
    assert.ok(regexOnlyTags.includes('SUOT'), `Expected SUOT from /<SUOT\\b[^>]*>/i, got: ${JSON.stringify(regexOnlyTags)}`);
    assert.ok(regexOnlyTags.includes('options'), `Expected options from /<options\\b[^>]*>/i, got: ${JSON.stringify(regexOnlyTags)}`);
    assert.ok(regexOnlyTags.includes('CustomPanel'), `Expected CustomPanel from /<CustomPanel[^>]*>/i, got: ${JSON.stringify(regexOnlyTags)}`);
    assert.ok(regexOnlyTags.includes('StatusData'), `Expected StatusData from RegExp("<StatusData\\\\b[^>]*>"), got: ${JSON.stringify(regexOnlyTags)}`);
    assert.equal(regexOnlyTags.includes('string'), false, 'TS generic <string> must not be extracted');
    assert.equal(regexOnlyTags.includes('div'), false, 'Standard HTML <div> must not be extracted');

    // 2. 1MB+ React/Vite bundle: 850KB+ prefix with 80+ early noise/minified strings, manuals + FAQ Q1..Q9 at 860KB+
    const earlyNoiseLiterals = Array.from({ length: 75 }, (_, idx) =>
        `const n${idx} = "这是一段早期的状态栏占位提示文本编号${idx}，用来测试扫描器不会在第60条提前截断。";`,
    ).join('\n');
    const minifiedCodeLiterals = [
        `const m1 = "const subApi=await(loadVar());return subApi.slice(0,5)";`,
        `const m2 = "return items.map(x=>x.slice(1)) // 副API 深度";`,
        `const m3 = "const fn=async()=>{return await(fetch('/api'))}; // FAQ 说明";`,
    ].join('\n');
    const fillerPadding = '/*'.concat('x'.repeat(1_050_000), '*/');
    const lateCompiledManualAndFaq = `
const SECTIONS = [
  {key:'核心应用',desc:'点击 Roll Dispatch 开始今日派单，查看日程安排与约会事件。'},
  {key:'副API',desc:'在右上角设置中填写独立地址、密钥与模型，用于小手机后台解析。'},
  {title:'操作指南',content:'底部菜单可切换派单、聊天记录与账本页面。'},
  {label:'Q1',text:'怎么开始第一单？在主界面点 Roll Dispatch 即可接单。'},
  {key:'Q2',desc:'小手机消息怎么刷新？点击顶部刷新按钮即可同步最新对话。'},
  {key:'Q3',desc:'如何切换角色好感面板？点击状态栏头像展开详情。'},
  {key:'Q4',desc:'账单和收入怎么记录？每单结束后自动写入本地账本变量。'},
  {key:'Q5',desc:'为什么老是掉格式？\\n→ 看看自己是不是 DS，如果是，把格式和变量等修改为用户深度 1'},
  {key:'Q6',desc:'副API 支持哪些接口？兼容所有 OpenAI 格式中转与官方模型。'},
  {q:'Q7',a:'遇到白屏怎么办？请确认酒馆助手渲染器已启用并刷新页面。'},
  {key:'Q8',desc:'怎么开启隐藏约会事件？完成三单后自动解锁周末派单。'},
  {key:'Q9',desc:'存档能跨设备同步吗？建议优先使用酒馆角色变量保存进度。'}
];
const RE_SUOT = /<SUOT\\b[^>]*>([\\s\\S]*?)<\\/SUOT>/i;
const RE_OPT = /<options\\b[^>]*>/i;
`;
    const bigHtml = `<!DOCTYPE html><html><head><title>Large Bundled App</title></head><body><div id="root"></div><script>\n${earlyNoiseLiterals}\n${minifiedCodeLiterals}\n${fillerPadding}\n${lateCompiledManualAndFaq}\n</script></body></html>`;
    assert.ok(bigHtml.length > 860_000 && bigHtml.length < 1_500_000, `Expected 860KB..1.5MB bundle, got ${bigHtml.length}`);

    const digest = await extractExternalAppDigest('https://example.com/big-react-bundle.html', {
        dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }],
        fetchImpl: async () => new Response(bigHtml, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } }),
    });

    assert.equal(digest.status, 'ok');
    const guides = digest.scriptGuides || [];
    assert.ok(guides.length >= 10 && guides.length <= 12, `Expected 10..12 guide entries (max 12), got ${guides.length}: ${JSON.stringify(guides)}`);
    const joined = guides.join('\n');
    assert.ok(joined.includes('Q5: 为什么老是掉格式？') && joined.includes('用户深度 1'), `Expected paired Q5 DS depth guide from 860KB+, got:\n${joined}`);
    assert.ok(joined.includes('副API:') && joined.includes('独立地址'), `Expected paired 副API guide, got:\n${joined}`);
    assert.ok(joined.includes('核心应用:') && joined.includes('Roll Dispatch'), `Expected paired 核心应用 guide, got:\n${joined}`);
    assert.ok(joined.includes('Q1:') && joined.includes('Q7:') && joined.includes('Q9:'), `Expected Q1/Q7/Q9 guides, got:\n${joined}`);

    // Minified code fragments must be strictly filtered out
    for (const g of guides) {
        assert.doesNotMatch(g, /\bconst\s+|\breturn\s+|\bawait\s*\(|=>|\.slice\s*\(/, `Minified code fragment leaked into scriptGuides: ${g}`);
    }

    // Regex \b tags inside late script must be captured
    assert.ok((digest.tagProtocols || []).includes('SUOT'), `Expected SUOT tag protocol, got: ${JSON.stringify(digest.tagProtocols)}`);
    assert.ok((digest.tagProtocols || []).includes('options'), `Expected options tag protocol, got: ${JSON.stringify(digest.tagProtocols)}`);
});

test('Stage 1.4 (1c): card-guide-extractor — immune to JS regex /[\'"]/g and // don\'t comments quote-flipping in 900KB+ minified React bundles', async () => {
    const {
        extractExternalAppDigest,
        clearExternalAppDigestCache,
    } = await import('../dist/st/card-guide-extractor.js');

    clearExternalAppDigestCache();

    // Realistic minified JS prefix with regex literals containing unmatched quotes & single-line / block comments with apostrophes
    const trickyPrefix = [
        `function esc(s){return String(s).replace(/['"]/g,'').replace(/"/g,'&quot;').replace(/'/g,'&#39;');}`,
        `// don't flip quote state on apostrophes in comments`,
        `/* it's also a block comment with ' and " inside */`,
        `const ratio = total / count; const rx = /['\`"]/g;`,
        // Unquoted single-line minified chunk (no newlines!) so a flipped quote swallows everything across the whole chunk
        `const ui=[{title:'天气系统',desc:'晴天与雨天切换'},{title:'账单面板',desc:'每日收益统计'}];function run(x){return x.replace(/[']/g,'');}`,
    ].join('\n');
    const pad900k = `/*${'a'.repeat(900_000)}*/`;
    // Single minified line with regex /['"]/g right before the manual/FAQ array!
    const lateMinifiedLine = `function clean(v){return v.replace(/['"]/g,'');}const GUIDE=[{key:'核心应用',desc:'点击 Roll Dispatch 开始今日派单，查看日程与账单。'},{desc:'在右上角填写独立地址和密钥，用于小手机后台解析。',key:'副API'},{key:'Q5',desc:'为什么老是掉格式？\\n→ 看看自己是不是 DS，如果是，把格式和变量等修改为用户深度 1'}];const EXTRA_TIP="注意事项：遇到白屏请先确认酒馆助手渲染器已启用。";`;
    const html = `<!DOCTYPE html><html><head><title>RentBF Bundle</title></head><body><div id="root"></div><script>${trickyPrefix}\n${pad900k}\n${lateMinifiedLine}</script></body></html>`;
    assert.ok(html.length > 900_000 && html.length < 1_500_000);

    const digest = await extractExternalAppDigest('https://example.com/react-quote-flip.html', {
        dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }],
        fetchImpl: async () => new Response(html, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } }),
    });

    assert.equal(digest.status, 'ok');
    const guides = digest.scriptGuides || [];
    const joined = guides.join('\n');
    assert.ok(
        joined.includes('Q5: 为什么老是掉格式？') && joined.includes('用户深度 1'),
        `Expected Q5 DS depth guide despite /['"]/g & // don't prefix, got:\n${joined}`,
    );
    assert.ok(
        joined.includes('核心应用: 点击 Roll Dispatch'),
        `Expected 核心应用 guide, got:\n${joined}`,
    );
    assert.ok(
        joined.includes('副API:') && joined.includes('小手机后台解析'),
        `Expected reversed {desc,key} 副API guide, got:\n${joined}`,
    );
    assert.ok(
        joined.includes('注意事项：遇到白屏请先确认酒馆助手渲染器已启用'),
        `Expected standalone string after /['"]/g regex literal, got:\n${joined}`,
    );
    for (const g of guides) {
        assert.equal(g.includes("'}]},{"), false, `Must not emit quote-flipped code gap fragment: ${g}`);
        assert.equal(g.includes('"}]},{'), false, `Must not emit quote-flipped code gap fragment: ${g}`);
        assert.doesNotMatch(g, /^['"`]?\s*[\]})]+[,;:]/, `Must not start with closing code punctuation: ${g}`);
    }
});

test('Stage 1.4 (2): st.play.snapshot 5-carrier extraction (disable:true worldbook FAQ, zero-creator_notes regex UI + tuple tavern_helper, zero spoiler) + playGuideHint on character.inspect & worldbook.entries L1', async (t) => {
    const { buildPlaySnapshot } = await import('../dist/st/play-snapshot.js');
    const { StInspectionPlane } = await import('../dist/st/inspection-plane.js');

    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-5carrier-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const userDataRoot = path.join(root, 'default-user');
    await fs.mkdir(path.join(userDataRoot, 'OpenAI Settings'), { recursive: true });
    await fs.mkdir(path.join(userDataRoot, 'characters'), { recursive: true });

    const SPOILER = '师尊其实早就知道男主是魔尊转世并布下了百年杀局';
    // Card like 《仙尊美母录》: empty creator_notes, no external URLs, all UI guide inside [界面] regex HTML + tuple tavern_helper variables
    const card = {
        avatar: '仙尊美母录.png',
        name: '仙尊美母录',
        data: {
            name: '仙尊美母录',
            creator_notes: '',
            first_mes: '<div>山门初启，灵雾缭绕。</div>',
            alternate_greetings: ['开场二：宗门大比前夜。'],
            extensions: {
                world: '仙尊世界书',
                regex_scripts: [
                    {
                        id: 'ui-panel-1',
                        scriptName: '[界面] 宗门状态与系统指南',
                        findRegex: '/<content>([\\s\\S]*?)<\\/content>/g',
                        replaceString: `<div class="panel"><h2>宗门界面游玩指南</h2><p>系统说明：每回合自动刷新灵力与好感面板，回复须输出 &lt;content&gt; 正文与 &lt;options&gt; 行动选项。</p><button>打开功法面板</button></div><script>const help="注意事项：若界面未渲染请确认正则已开启。"; localStorage.setItem("sect_ui", "1");</script>${' '.repeat(2100)}`,
                        disabled: false,
                        placement: [2],
                    },
                    {
                        id: 'ui-opt-2',
                        scriptName: '[界面] 行动选项解析',
                        findRegex: '/<options>([\\s\\S]*?)<\\/options>/g',
                        replaceString: '<div class="opts">$1</div>',
                        disabled: false,
                        placement: [2],
                    },
                ],
                tavern_helper: [
                    ['scripts', [{ type: 'script', value: { id: 'th-sect', name: '数值同步', enabled: true, content: 'const v = getVariables(); // 同步 <StatusData> 状态栏' } }]],
                    ['variables', { sectApi: { endpoint: '', apiKey: 'sk-card-secret-7788', model: '' }, realm: '筑基一层' }],
                ],
            },
        },
    };

    const worldbook = {
        entries: {
            '0': {
                uid: 0,
                comment: '【必看】作者玩法说明与常见问题 FAQ',
                constant: false,
                disable: true, // Disabled author guide MUST still be extracted!
                key: [],
                content: '游玩指南：开局先选宗门路线，支持自定义副 API 后台记录灵石账本；遇到回复重复请调低温度至 0.85。',
            },
            '1': {
                uid: 1,
                comment: '世界观常驻基础规则',
                constant: true,
                disable: false,
                key: [],
                content: '青云宗每月初一发放月俸。',
            },
            '2': {
                uid: 2,
                comment: '幕后核心真相与结局底牌',
                constant: false,
                disable: false,
                key: ['真相', '魔尊'],
                content: `隐藏剧情：${SPOILER}`,
            },
        },
    };

    const fakeHttp = {
        async get(route) {
            if (route === '/api/extensions/discover') return [{ name: 'third-party/JS-Slash-Runner' }];
            return [];
        },
        async download() { return Buffer.alloc(0); },
        async post(route, body) {
            if (route === '/api/characters/all') return [card];
            if (route === '/api/characters/get') return card;
            if (route === '/api/worldinfo/list') return [{ file_id: '仙尊世界书', name: '仙尊世界书' }];
            if (route === '/api/worldinfo/get') return worldbook;
            if (route === '/api/settings/get') return { settings: JSON.stringify({ main_api: 'openai', oai_settings: {} }) };
            if (route === '/api/groups/all') return [];
            throw new Error(`Unexpected POST ${route} ${JSON.stringify(body)}`);
        },
    };

    const snap = await buildPlaySnapshot({ userDataRoot, runtimeMode: 'vanilla-st' }, fakeHttp, { avatar: '仙尊美母录' });
    const snapStr = JSON.stringify(snap);
    assert.ok(snapStr.length <= 12000, `Snapshot must be <=12000 chars, got ${snapStr.length}`);
    assert.equal(snapStr.includes(SPOILER), false, 'Snapshot MUST NOT leak triggered plot spoiler');
    assert.equal(snapStr.includes('sk-card-secret-7788'), false, 'Snapshot MUST NOT leak character variable secret');

    // Carrier B: disabled worldbook author guide/FAQ extracted
    assert.ok(Array.isArray(snap.worldbook.authorGuides) && snap.worldbook.authorGuides.length === 1);
    assert.equal(snap.worldbook.authorGuides[0].uid, 0);
    assert.equal(snap.worldbook.authorGuides[0].enabled, false);
    assert.ok(snap.worldbook.authorGuides[0].preview.includes('开局先选宗门路线'));

    // Carrier C: embedded regex UI visible guide, tag protocols, persistence signals, tuple characterVariablesSummary
    assert.ok(Array.isArray(snap.components.embeddedUiGuides) && snap.components.embeddedUiGuides.length >= 1);
    assert.ok(snap.components.embeddedUiGuides.some((g) => g.visibleGuide.includes('宗门界面游玩指南')));
    assert.ok(snap.components.tagProtocols.includes('content'));
    assert.ok(snap.components.tagProtocols.includes('options'));
    assert.ok(snap.components.tagProtocols.includes('StatusData'));
    assert.ok(snap.components.persistenceSignals.includes('localStorage'));
    assert.ok(snap.components.persistenceSignals.includes('tavern-variables'));
    assert.equal(snap.components.characterVariablesSummary.format, 'tuple');
    assert.ok(snap.components.characterVariablesSummary.fields.sectApi);

    // Carrier E: anti-compression playGuideHint on st.character.inspect & st.worldbook.entries L1
    const insp = new StInspectionPlane(
        { baseUrl: 'http://127.0.0.1:8000', configPath: root, mcpRoot: root, projectRoot: root, stRoot: root, runtimeMode: 'vanilla-st', userDataRoot },
        fakeHttp,
    );
    const charL1 = await insp.inspectCharacter('仙尊美母录.png');
    assert.equal(typeof charL1.playGuideHint, 'string');
    assert.ok(charL1.playGuideHint.includes('st.play.snapshot'));
    assert.ok(JSON.stringify(charL1).length <= 8192);

    const wbEntriesL1 = await insp.listWorldbookEntries('仙尊世界书');
    assert.equal(typeof wbEntriesL1.playGuideHint, 'string');
    assert.ok(wbEntriesL1.playGuideHint.includes('st.play.snapshot'));
    assert.ok(JSON.stringify(wbEntriesL1).length <= 12000);
});

test('Stage 1.4 (3): st.variables.manage — scope:character (object + tuple preserving scripts, __@@UNSET@@__ delete), $NORA_ACTIVE_API_* (http->https clawling upgrade), allowSecretWrite, <REDACTED> everywhere', async (t) => {
    const { StChatGroupBgConnPlane } = await import('../dist/st/chat-group-bg-conn-plane.js');

    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-vars-char-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const userDataRoot = path.join(root, 'default-user');
    await fs.mkdir(userDataRoot, { recursive: true });

    const REAL_ACTIVE_KEY = 'sk-clawling-active-secret-998877';
    const REAL_CUSTOM_SUB_KEY = 'sk-user-own-subapi-secret-554433';

    await fs.writeFile(
        path.join(userDataRoot, 'secrets.json'),
        JSON.stringify({
            api_key_custom: [
                { id: 'sec-default-1', label: 'Clawling Default', value: REAL_ACTIVE_KEY, active: true },
            ],
        }),
    );
    await fs.writeFile(
        path.join(root, 'vanilla-st-default-api.json'),
        JSON.stringify({
            schema: 'nora-vanilla-st-default-api/1',
            seededBy: 'clawling-platform-default',
            provider: 'clawling',
            apiUrl: 'http://api.clawling.io/v1',
            model: 'deepseek-chat',
            seededSecretId: 'sec-default-1',
        }),
    );

    const settings = {
        main_api: 'openai',
        oai_settings: {
            chat_completion_source: 'custom',
            custom_url: 'http://api.clawling.io/v1',
            custom_model: 'deepseek-chat',
        },
        extension_settings: {
            variables: { global: {} },
            connectionManager: {
                selectedProfile: 'prof-1',
                profiles: [
                    { id: 'prof-1', name: 'Default', api: 'custom', model: 'deepseek-chat', 'api-url': 'http://api.clawling.io/v1', 'secret-id': 'sec-default-1' },
                ],
            },
        },
    };

    // Card A: tuple tavern_helper
    const tupleCard = {
        avatar: 'TupleCard.png',
        name: 'TupleCard',
        data: {
            name: 'TupleCard',
            extensions: {
                tavern_helper: [
                    ['scripts', [{ id: 's-keep', name: 'PhoneScript', enabled: true, content: 'console.log(1)' }]],
                    ['variables', { existingFlag: true }],
                ],
            },
        },
    };

    // Card B: object tavern_helper
    const objCard = {
        avatar: 'ObjectCard.png',
        name: 'ObjectCard',
        data: {
            name: 'ObjectCard',
            extensions: {
                tavern_helper: {
                    scripts: [{ id: 'obj-keep', name: 'ObjScript', enabled: true, content: 'console.log(2)' }],
                    variables: { tempFlag: 'remove-me', keepFlag: 'stay', secretToken: 'sk-old-999' },
                },
            },
        },
    };

    const mergePayloads = [];
    function applyStMergeWithUnset(target, patch) {
        for (const [k, v] of Object.entries(patch)) {
            if (v === '__@@UNSET@@__') {
                delete target[k];
            } else if (Array.isArray(v)) {
                target[k] = structuredClone(v);
            } else if (v && typeof v === 'object' && target[k] && typeof target[k] === 'object' && !Array.isArray(target[k])) {
                applyStMergeWithUnset(target[k], v);
            } else {
                target[k] = structuredClone(v);
            }
        }
    }

    const cards = new Map([
        ['TupleCard.png', tupleCard],
        ['ObjectCard.png', objCard],
    ]);

    const fakeHttp = {
        async get() { return []; },
        async download() { return Buffer.alloc(0); },
        async post(route, body) {
            if (route === '/api/settings/get') return { settings: JSON.stringify(settings) };
            if (route === '/api/settings/save') { Object.assign(settings, body); return { ok: true }; }
            if (route === '/api/characters/all') return [...cards.values()];
            if (route === '/api/characters/get') return structuredClone(cards.get(body.avatar_url) || { error: true });
            if (route === '/api/characters/merge-attributes') {
                mergePayloads.push(structuredClone(body));
                const c = cards.get(body.avatar);
                if (!c) throw new Error('missing card');
                applyStMergeWithUnset(c, body);
                return 'OK';
            }
            throw new Error(`Unexpected POST ${route}`);
        },
    };

    const plane = new StChatGroupBgConnPlane({ userDataRoot, stateRoot: root }, fakeHttp);

    // 1. Tuple character card: write arbitrary nested variable with $NORA_ACTIVE_API_* placeholders
    const setRes = await plane.manageVariables({
        action: 'set',
        scope: 'character',
        avatar: 'TupleCard',
        key: 'auxPhoneConfig',
        value: {
            endpoint: '$NORA_ACTIVE_API_URL',
            apiKey: '$NORA_ACTIVE_API_KEY',
            modelName: '$NORA_ACTIVE_API_MODEL',
            provider: '$NORA_ACTIVE_API_SOURCE',
        },
        confirm: true,
    });
    assert.equal(setRes.ok, true);
    assert.equal(setRes.saved, true);
    assert.equal(setRes.verified, true);
    // Receipt MUST redact key to <REDACTED> and NEVER leak plaintext
    assert.equal(JSON.stringify(setRes).includes(REAL_ACTIVE_KEY), false);
    assert.equal(setRes.value.endpoint, 'https://api.clawling.io/v1', 'http://api.clawling.io must auto-upgrade to https://');
    assert.equal(setRes.value.apiKey, '<REDACTED>');
    assert.equal(setRes.value.modelName, 'deepseek-chat');
    assert.equal(setRes.value.provider, 'custom');

    // On-disk / card state MUST hold real resolved values & preserve sibling scripts tuple!
    const storedTuple = tupleCard.data.extensions.tavern_helper;
    assert.ok(Array.isArray(storedTuple));
    const scriptsTuple = storedTuple.find((e) => e[0] === 'scripts');
    const varsTuple = storedTuple.find((e) => e[0] === 'variables');
    assert.equal(scriptsTuple[1][0].id, 's-keep', 'Sibling scripts tuple MUST be preserved');
    assert.equal(varsTuple[1].auxPhoneConfig.endpoint, 'https://api.clawling.io/v1');
    assert.equal(varsTuple[1].auxPhoneConfig.apiKey, REAL_ACTIVE_KEY);
    assert.equal(varsTuple[1].existingFlag, true);

    // Snapshot file on disk MUST be zero-secret
    const snapText = await fs.readFile(setRes.preEditSnapshot.path, 'utf8');
    assert.equal(snapText.includes(REAL_ACTIVE_KEY), false);

    // action: "get" MUST return <REDACTED> for apiKey and NEVER leak plaintext
    const getRes = await plane.manageVariables({ action: 'get', scope: 'character', avatar: 'TupleCard', key: 'auxPhoneConfig' });
    assert.equal(getRes.ok, true);
    assert.equal(getRes.found, true);
    assert.equal(getRes.value.apiKey, '<REDACTED>');
    assert.equal(JSON.stringify(getRes).includes(REAL_ACTIVE_KEY), false);

    // 2. Reject plaintext secret write without allowSecretWrite: true
    await assert.rejects(
        plane.manageVariables({
            action: 'set',
            scope: 'character',
            avatar: 'TupleCard',
            key: 'customSub',
            value: { url: 'https://sub.example/v1', apiKey: REAL_CUSTOM_SUB_KEY },
            confirm: true,
        }),
        { code: 'NORA_SENSITIVE_FIELD_DENIED' },
    );

    // 3. allowSecretWrite: true permits user-provided sub-API key and masks receipt/snapshot/get to <REDACTED>
    const subSet = await plane.manageVariables({
        action: 'set',
        scope: 'character',
        avatar: 'TupleCard',
        key: 'customSub',
        value: { url: 'https://sub.example/v1', apiKey: REAL_CUSTOM_SUB_KEY },
        allowSecretWrite: true,
        confirm: true,
    });
    assert.equal(subSet.ok, true);
    assert.equal(subSet.value.apiKey, '<REDACTED>');
    assert.equal(JSON.stringify(subSet).includes(REAL_CUSTOM_SUB_KEY), false);
    assert.equal(tupleCard.data.extensions.tavern_helper.find((e) => e[0] === 'variables')[1].customSub.apiKey, REAL_CUSTOM_SUB_KEY);

    // Delete on tuple character card preserves scripts
    const delTuple = await plane.manageVariables({
        action: 'delete',
        scope: 'character',
        avatar: 'TupleCard',
        key: 'customSub',
        confirm: true,
    });
    assert.equal(delTuple.ok, true);
    assert.equal(delTuple.deleted, true);
    assert.equal(tupleCard.data.extensions.tavern_helper.find((e) => e[0] === 'scripts')[1][0].id, 's-keep');
    assert.equal('customSub' in tupleCard.data.extensions.tavern_helper.find((e) => e[0] === 'variables')[1], false);

    // 4. Object tavern_helper delete MUST send ST 1.19.1 '__@@UNSET@@__' sentinel & preserve scripts + sibling keys
    mergePayloads.length = 0;
    const delObj = await plane.manageVariables({
        action: 'delete',
        scope: 'character',
        avatar: 'ObjectCard',
        key: 'tempFlag',
        confirm: true,
    });
    assert.equal(delObj.ok, true);
    assert.equal(delObj.deleted, true);
    assert.equal(mergePayloads.length, 1);
    assert.equal(mergePayloads[0].data.extensions.tavern_helper.variables.tempFlag, '__@@UNSET@@__');
    assert.equal('tempFlag' in objCard.data.extensions.tavern_helper.variables, false);
    assert.equal(objCard.data.extensions.tavern_helper.variables.keepFlag, 'stay');
    assert.equal(objCard.data.extensions.tavern_helper.scripts[0].id, 'obj-keep');

    // Sensitive key deletion succeeds directly without allowSecretWrite (cleanup must never be blocked)
    const delSecret = await plane.manageVariables({
        action: 'delete',
        scope: 'character',
        avatar: 'ObjectCard',
        key: 'secretToken',
    });
    assert.equal(delSecret.ok, true);
    assert.equal(delSecret.deleted, true);
    assert.equal('secretToken' in objCard.data.extensions.tavern_helper.variables, false);

    // 5. Missing active API key throws NORA_ACTIVE_API_KEY_UNAVAILABLE
    await fs.unlink(path.join(userDataRoot, 'secrets.json'));
    await fs.unlink(path.join(root, 'vanilla-st-default-api.json'));
    await assert.rejects(
        plane.manageVariables({
            action: 'set',
            scope: 'character',
            avatar: 'ObjectCard',
            key: 'missingApi',
            value: { key: '$NORA_ACTIVE_API_KEY' },
            confirm: true,
        }),
        { code: 'NORA_ACTIVE_API_KEY_UNAVAILABLE' },
    );
});

test('Stage 1.4 (4): 265-block megapreset L1 full promptDirectory <=16KB, promptOffset/promptLimit pagination, full:true <=36KB cap; st.preset.save atomic promptPatches/presetRegexPatch/removeExtensionKeys; st.regex.manage preset_upsert partial update', async (t) => {
    const { StPresetsRegexQrPlane } = await import('../dist/st/presets-regex-qr-plane.js');

    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-mega-preset-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const userDataRoot = path.join(root, 'default-user');
    const oaiDir = path.join(userDataRoot, 'OpenAI Settings');
    await fs.mkdir(oaiDir, { recursive: true });

    const prompts = Array.from({ length: 265 }, (_, i) => ({
        identifier: `blk_${i}`,
        name: i === 10 ? '文风与字数控制块' : `规则积木_${i}`,
        role: 'system',
        content: i === 10
            ? '请保持自然对话，每次回复字数控制在 2000 字以上，禁止省略描写。'
            : `积木_${i}_正文内容：` + '详细指令段落。'.repeat(50),
    }));
    const promptOrder = [{
        character_id: 100001,
        order: prompts.map((p, i) => ({ identifier: p.identifier, enabled: i % 2 === 0 })),
    }];
    const presetRegexes = Array.from({ length: 36 }, (_, i) => ({
        id: `prx-${i}`,
        scriptName: i < 2 ? `预设选项美化_${i}` : `预设正则_${i}`,
        findRegex: `/<opt${i}>([\\s\\S]*?)<\\/opt${i}>/g`,
        replaceString: i < 2 ? `<div class="opt-box"><style>.opt{color:red}</style>${'x'.repeat(2400)}</div>` : '<span>$1</span>',
        disabled: false,
        placement: [2],
    }));

    const megaPreset = {
        temperature: 0.9,
        top_p: 0.95,
        openai_max_context: 65536,
        openai_max_tokens: 4096,
        stream_openai: true,
        prompts,
        prompt_order: promptOrder,
        extensions: {
            regex_scripts: presetRegexes,
            SPreset: { enabled: true, blob: 'S'.repeat(60000) },
            tool_output_bridge: { enabled: true },
        },
    };
    const origJson = JSON.stringify(megaPreset);
    await fs.writeFile(path.join(oaiDir, '双人成行V13.json'), origJson);

    const settings = {
        oai_settings: { preset_settings_openai: '双人成行V13' },
        extension_settings: {
            preset_allowed_regex: { openai: ['双人成行V13'] },
            tavern_helper: { script: { enabled: { presets: ['双人成行V13'] }, popuped: { presets: ['双人成行V13'] } } },
        },
    };

    const fakeHttp = {
        async get() { return []; },
        async download() { return Buffer.alloc(0); },
        async post(route, body) {
            if (route === '/api/settings/get') return { settings: JSON.stringify(settings) };
            if (route === '/api/settings/save') { Object.assign(settings, body); return { ok: true }; }
            if (route === '/api/presets/save') {
                await fs.writeFile(path.join(oaiDir, `${body.name}.json`), JSON.stringify(body.preset, null, 2));
                return { ok: true };
            }
            throw new Error(`Unexpected POST ${route}`);
        },
    };

    const plane = new StPresetsRegexQrPlane({ userDataRoot, stateRoot: root }, fakeHttp);

    // 1. L1 inspect of 265-block preset lists ALL 265 promptDirectory items and stays <= 16,000 chars
    const l1 = await plane.inspectPreset({ name: '双人成行V13', apiId: 'openai' });
    const l1Str = JSON.stringify(l1);
    assert.equal(l1.promptCount, 265);
    assert.equal(l1.promptDirectory.length, 265, `Expected all 265 promptDirectory items, got ${l1.promptDirectory.length}`);
    assert.ok(l1Str.length <= 16000, `Expected 265-block L1 <= 16000 chars, got ${l1Str.length}`);
    assert.equal(l1.extensionsSummary.regexScripts.count, 36);

    // 2. promptOffset + promptLimit pagination
    const page = await plane.inspectPreset({ name: '双人成行V13', apiId: 'openai', promptOffset: 10, promptLimit: 5 });
    assert.equal(page.mode, 'prompt-page');
    assert.equal(page.prompts.length, 5);
    assert.equal(page.prompts[0].identifier, 'blk_10');
    assert.ok(page.prompts[0].content.includes('2000 字以上'));
    assert.equal(page.hasMore, true);
    assert.equal(page.nextOffset, 15);

    // 3. full: true caps at <= 36,000 chars with truncated: true (zero >50KB spillover)
    const fullCapped = await plane.inspectPreset({ name: '双人成行V13', apiId: 'openai', full: true });
    const fullStr = JSON.stringify(fullCapped);
    assert.ok(fullStr.length <= 36000, `Expected full:true <= 36000 chars, got ${fullStr.length}`);
    assert.equal(fullCapped.truncated, true);
    assert.ok(typeof fullCapped.paginationHint === 'string' && fullCapped.paginationHint.length > 0);

    // 4. st.preset.save atomic surgery: basePresetName + promptPatches + presetRegexPatch + removeExtensionKeys
    const saved = await plane.savePreset({
        name: '双人成行V13-精调版',
        apiId: 'openai',
        basePresetName: '双人成行V13',
        promptPatches: [
            {
                identifier: 'blk_10',
                name: '文风与精简控制块',
                role: 'system',
                enabled: false,
                replacements: [{ find: '2000 字以上', replace: '400~800 字自然推进' }],
            },
        ],
        presetRegexPatch: {
            disable: ['prx-0', '预设选项美化_1'], // Heavy HTML preset regexes MUST NOT trigger HEAVY_FRONTEND_REGEX_PROTECTED
            delete: ['prx-35'],
        },
        removeExtensionKeys: ['SPreset', 'tool_output_bridge'],
        selectActive: true,
        confirm: true,
    });
    assert.equal(saved.ok, true);
    assert.equal(saved.saved, true);
    assert.equal(saved.selectedActive, true);

    // Original preset on disk MUST be 100% untouched
    assert.equal(await fs.readFile(path.join(oaiDir, '双人成行V13.json'), 'utf8'), origJson);

    // Cloned preset has all atomic edits applied cleanly
    const cloned = JSON.parse(await fs.readFile(path.join(oaiDir, '双人成行V13-精调版.json'), 'utf8'));
    const patchedBlock = cloned.prompts.find((p) => p.identifier === 'blk_10');
    assert.equal(patchedBlock.name, '文风与精简控制块');
    assert.ok(patchedBlock.content.includes('400~800 字自然推进'));
    const orderEntry = cloned.prompt_order[0].order.find((o) => o.identifier === 'blk_10');
    assert.equal(orderEntry.enabled, false);
    assert.equal(cloned.extensions.regex_scripts.length, 35);
    assert.equal(cloned.extensions.regex_scripts.find((r) => r.id === 'prx-0').disabled, true);
    assert.equal(cloned.extensions.regex_scripts.find((r) => r.scriptName === '预设选项美化_1').disabled, true);
    assert.equal('SPreset' in cloned.extensions, false);
    assert.equal('tool_output_bridge' in cloned.extensions, false);

    // Missing promptPatches target throws NORA_PROMPT_PATCH_TARGET_NOT_FOUND
    await assert.rejects(
        plane.savePreset({
            name: '双人成行V13-精调版',
            promptPatches: [{ identifier: 'does_not_exist', replacements: [{ find: 'a', replace: 'b' }] }],
            confirm: true,
        }),
        { code: 'NORA_PROMPT_PATCH_TARGET_NOT_FOUND' },
    );
    await assert.rejects(
        plane.savePreset({
            name: '双人成行V13-精调版',
            promptPatches: [{ identifier: 'blk_10', replacements: [{ find: '不存在的目标词句', replace: 'x' }] }],
            confirm: true,
        }),
        { code: 'NORA_PROMPT_PATCH_TARGET_NOT_FOUND' },
    );

    // 5. st.regex.manage(preset_upsert) partial field update (only disabled: true, no findRegex/replaceString)
    const partialUpsert = await plane.manageRegex({
        action: 'preset_upsert',
        presetName: '双人成行V13-精调版',
        id: 'prx-2',
        disabled: true,
        confirm: true,
    });
    assert.equal(partialUpsert.ok, true);
    assert.equal(partialUpsert.created, false);
    assert.equal(partialUpsert.script.disabled, true);
    assert.equal(partialUpsert.script.findRegex, '/<opt2>([\\s\\S]*?)<\\/opt2>/g');
    assert.equal(partialUpsert.script.replaceString, '<span>$1</span>');

    // clearAll presetRegexPatch
    const cleared = await plane.savePreset({
        name: '双人成行V13-精调版',
        presetRegexPatch: { clearAll: true },
        confirm: true,
    });
    assert.equal(cleared.ok, true);
    const afterClear = JSON.parse(await fs.readFile(path.join(oaiDir, '双人成行V13-精调版.json'), 'utf8'));
    assert.deepEqual(afterClear.extensions.regex_scripts, []);
});

test('Stage 1.4 (5): st.chat.read_recent(includeReasoning: true) exposes bounded redacted runtimeMeta.reasoning for latest 1-2 reasoning turns within <=12KB', async (t) => {
    const { readRecentVanillaChat } = await import('../dist/st/chat-reader.js');

    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-chat-reason-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const chatDir = path.join(root, 'chats', '测试角色');
    await fs.mkdir(chatDir, { recursive: true });

    const longReasoning1 = '【旧思考】不要暴露在最新两条之外。' + '旧推理'.repeat(200);
    const longReasoning2 = '【倒数第二思考】检测到字数规则要求2000字，准备凑字数，带密钥 sk-leak-reason-111。' + '细节分析。'.repeat(1000);
    const longReasoning3 = '【最新思考】误触场外剧场模式，准备跳过正文。' + '推理过程。'.repeat(1000);

    await fs.writeFile(
        path.join(chatDir, 'main.jsonl'),
        [
            JSON.stringify({ user_name: 'Player', character_name: '测试角色', chat_metadata: {} }),
            JSON.stringify({ name: '测试角色', is_user: false, mes: '回复1', extra: { reasoning: longReasoning1 } }),
            JSON.stringify({ name: 'Player', is_user: true, mes: '继续' }),
            JSON.stringify({ name: '测试角色', is_user: false, mes: '回复2', extra: { reasoning: longReasoning2 } }),
            JSON.stringify({ name: 'Player', is_user: true, mes: '为什么回复这么端着？' }),
            JSON.stringify({ name: '测试角色', is_user: false, mes: '回复3', extra: { reasoning: longReasoning3 } }),
        ].join('\n') + '\n',
    );

    // Default (includeReasoning omitted) does NOT expose full reasoning
    const defRes = await readRecentVanillaChat({ userDataRoot: root }, { character: '测试角色' });
    assert.equal(defRes.messages[4].runtimeMeta.hasReasoning, true);
    assert.equal(defRes.messages[4].runtimeMeta.reasoning, undefined);

    // includeReasoning: true exposes bounded (<=3200 chars), redacted reasoning for latest 2 reasoning messages within <=12000 chars
    const withReason = await readRecentVanillaChat({ userDataRoot: root }, { character: '测试角色', includeReasoning: true });
    const serialized = JSON.stringify(withReason);
    assert.ok(serialized.length <= 12000, `Expected <=12000 chars, got ${serialized.length}`);
    assert.equal(serialized.includes('sk-leak-reason-111'), false, 'Reasoning MUST be secret-redacted');

    const msg1 = withReason.messages.find((m) => m.text === '回复1');
    const msg2 = withReason.messages.find((m) => m.text === '回复2');
    const msg3 = withReason.messages.find((m) => m.text === '回复3');
    assert.equal(msg1.runtimeMeta.reasoning, undefined, 'Only latest 1-2 reasoning turns should include full reasoning');
    assert.ok(typeof msg2.runtimeMeta.reasoning === 'string' && msg2.runtimeMeta.reasoning.includes('检测到字数规则'));
    assert.ok(msg2.runtimeMeta.reasoning.length <= 3200);
    assert.ok(msg2.runtimeMeta.reasoning.includes('<REDACTED>'));
    assert.ok(typeof msg3.runtimeMeta.reasoning === 'string' && msg3.runtimeMeta.reasoning.includes('误触场外剧场模式'));
    assert.ok(msg3.runtimeMeta.reasoning.length <= 3200);
});

test('Beta.20 audit: st.chat.read_recent(includeReasoning: true) falls back to redacted extra.advanced_preset planning & reasoning when top-level extra.reasoning is empty', async (t) => {
    const { readRecentVanillaChat } = await import('../dist/st/chat-reader.js');

    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-chat-petals-reason-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const chatDir = path.join(root, 'chats', '花瓣测试角色');
    await fs.mkdir(chatDir, { recursive: true });

    await fs.writeFile(
        path.join(chatDir, 'main.jsonl'),
        [
            JSON.stringify({ user_name: 'Player', character_name: '花瓣测试角色', chat_metadata: {} }),
            // Turn 0: top-level extra.reasoning non-empty must keep priority over extra.advanced_preset
            JSON.stringify({
                name: '花瓣测试角色',
                is_user: false,
                mes: '顶层优先回复',
                extra: {
                    reasoning: '顶层原生思考链优先保留',
                    advanced_preset: {
                        v: 1,
                        reasoning: '不应该覆盖顶层思考',
                        stages: [{ id: 'planning', actor: 'editor', kind: 'planning', text: '不应该覆盖顶层规划' }],
                    },
                },
            }),
            JSON.stringify({ name: 'Player', is_user: true, mes: '继续推进剧情' }),
            // Turn 2: top-level extra.reasoning is "" -> falls back to planning stage + advanced_preset.reasoning (both redacted)
            JSON.stringify({
                name: '花瓣测试角色',
                is_user: false,
                mes: '花瓣旁路双段回复',
                extra: {
                    reasoning: '',
                    advanced_preset: {
                        v: 1,
                        reasoning: '花瓣底层推理过程，含密钥 sk-petals-secret-8899',
                        stages: [
                            { id: 'questions', actor: 'editor', kind: 'questions', text: '忽略的问题阶段' },
                            { id: 'planning', actor: 'editor', kind: 'planning', text: 'Petals 审稿规划：先稳住雨夜节奏，避免泄露 sk-plan-secret-7766' },
                            { id: 'final', actor: 'narrator', kind: 'content', text: '最终正文' },
                        ],
                    },
                },
            }),
            JSON.stringify({ name: 'Player', is_user: true, mes: '再来一轮' }),
            // Turn 4: top-level extra.reasoning is "" and only planning stage exists
            JSON.stringify({
                name: '花瓣测试角色',
                is_user: false,
                mes: '仅规划阶段回复',
                extra: {
                    reasoning: '',
                    advanced_preset: {
                        v: 1,
                        stages: [
                            { id: 'planning', actor: 'editor', kind: 'planning', text: '只存在 Petals 规划阶段文本' },
                        ],
                    },
                },
            }),
        ].join('\n') + '\n',
    );

    const res = await readRecentVanillaChat({ userDataRoot: root }, { character: '花瓣测试角色', includeReasoning: true });
    const serialized = JSON.stringify(res);
    assert.equal(serialized.includes('sk-petals-secret-8899'), false, 'advanced_preset.reasoning MUST be redacted');
    assert.equal(serialized.includes('sk-plan-secret-7766'), false, 'advanced_preset.stages planning MUST be redacted');

    const topMsg = res.messages.find((m) => m.text === '顶层优先回复');
    assert.equal(topMsg.runtimeMeta.hasReasoning, true);
    assert.ok(topMsg.runtimeMeta.reasoningPreview.includes('顶层原生思考链优先保留'));
    assert.equal(topMsg.runtimeMeta.reasoningPreview.includes('不应该覆盖'), false);

    const bothMsg = res.messages.find((m) => m.text === '花瓣旁路双段回复');
    assert.equal(bothMsg.runtimeMeta.hasReasoning, true);
    assert.ok(bothMsg.runtimeMeta.reasoningChars > 0);
    assert.ok(typeof bothMsg.runtimeMeta.reasoningPreview === 'string' && bothMsg.runtimeMeta.reasoningPreview.includes('Petals 审稿规划'));
    assert.ok(typeof bothMsg.runtimeMeta.reasoning === 'string');
    assert.ok(bothMsg.runtimeMeta.reasoning.includes('[Petals Planning]'));
    assert.ok(bothMsg.runtimeMeta.reasoning.includes('Petals 审稿规划'));
    assert.ok(bothMsg.runtimeMeta.reasoning.includes('[Reasoning]'));
    assert.ok(bothMsg.runtimeMeta.reasoning.includes('花瓣底层推理过程'));
    assert.ok(bothMsg.runtimeMeta.reasoning.includes('<REDACTED>'));

    const planOnlyMsg = res.messages.find((m) => m.text === '仅规划阶段回复');
    assert.equal(planOnlyMsg.runtimeMeta.hasReasoning, true);
    assert.ok(planOnlyMsg.runtimeMeta.reasoningChars > 0);
    assert.ok(typeof planOnlyMsg.runtimeMeta.reasoning === 'string');
    assert.ok(planOnlyMsg.runtimeMeta.reasoning.includes('[Petals Planning]'));
    assert.ok(planOnlyMsg.runtimeMeta.reasoning.includes('只存在 Petals 规划阶段文本'));
    assert.equal(planOnlyMsg.runtimeMeta.reasoning.includes('[Reasoning]'), false);
});

test('Stage 1.4 (6): stdio MCP server.ts wires all new Stage 1 schemas (variables character/allowSecretWrite, preset promptOffset/promptLimit/promptPatches/presetRegexPatch/removeExtensionKeys, regex preset_upsert partial, chat includeReasoning)', async (t) => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-stage1-stdio-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const dataRoot = path.join(root, 'vanilla-st');
    const userDataRoot = path.join(dataRoot, 'default-user');
    const stRoot = path.join(root, 'st-app');
    const logsDir = path.join(root, 'logs');
    const configPath = path.join(root, 'runtime', 'config.yaml');
    for (const dir of [
        path.join(userDataRoot, 'OpenAI Settings'),
        path.join(userDataRoot, 'chats', 'Demo'),
        stRoot,
        logsDir,
        path.dirname(configPath),
    ]) {
        await fs.mkdir(dir, { recursive: true });
    }
    await fs.writeFile(path.join(stRoot, 'package.json'), JSON.stringify({ name: 'sillytavern', version: '1.19.1' }));
    await fs.writeFile(
        path.join(userDataRoot, 'OpenAI Settings', 'Base.json'),
        JSON.stringify({
            temperature: 0.8,
            prompts: [
                { identifier: 'b0', name: 'Block 0', role: 'system', content: 'Hello OLD_RULE' },
                { identifier: 'b1', name: 'Block 1', role: 'system', content: 'World' },
            ],
            prompt_order: [{ character_id: 100001, order: [{ identifier: 'b0', enabled: true }, { identifier: 'b1', enabled: true }] }],
            extensions: {
                regex_scripts: [{ id: 'r1', scriptName: 'OptBox', findRegex: '/x/g', replaceString: '<div>y</div>', disabled: false, placement: [2] }],
                SPreset: { enabled: true },
            },
        }),
    );
    await fs.writeFile(
        path.join(userDataRoot, 'chats', 'Demo', 'c1.jsonl'),
        [
            JSON.stringify({ user_name: 'U', character_name: 'Demo', chat_metadata: {} }),
            JSON.stringify({ name: 'Demo', is_user: false, mes: 'Hi', extra: { reasoning: 'Think through prompt rules.' } }),
        ].join('\n') + '\n',
    );
    await fs.writeFile(
        path.join(userDataRoot, 'secrets.json'),
        JSON.stringify({ api_key_custom: [{ id: 'k1', value: 'sk-stdio-secret-42', active: true }] }),
    );

    const card = {
        avatar: 'Demo.png',
        name: 'Demo',
        data: { name: 'Demo', extensions: { tavern_helper: { scripts: [], variables: {} } } },
    };
    const settings = {
        main_api: 'openai',
        oai_settings: { chat_completion_source: 'custom', custom_url: 'http://api.clawling.io/v1', custom_model: 'm1' },
        extension_settings: {},
    };

    const readBody = (req) => new Promise((resolve) => {
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    });
    const srv = http.createServer(async (req, res) => {
        res.setHeader('content-type', 'application/json');
        if (req.url === '/version') { res.end(JSON.stringify({ pkgVersion: '1.19.1' })); return; }
        if (req.url === '/csrf-token') { res.end(JSON.stringify({ token: 't1' })); return; }
        const raw = await readBody(req);
        const body = raw ? JSON.parse(raw) : {};
        if (req.url === '/api/settings/get') { res.end(JSON.stringify({ settings: JSON.stringify(settings) })); return; }
        if (req.url === '/api/settings/save') { Object.assign(settings, body); res.end(JSON.stringify({ ok: true })); return; }
        if (req.url === '/api/characters/all') { res.end(JSON.stringify([card])); return; }
        if (req.url === '/api/characters/get') { res.end(JSON.stringify(card)); return; }
        if (req.url === '/api/characters/merge-attributes') {
            Object.assign(card.data.extensions.tavern_helper.variables, body.data?.extensions?.tavern_helper?.variables || {});
            res.end('OK');
            return;
        }
        if (req.url === '/api/presets/save') {
            await fs.writeFile(path.join(userDataRoot, 'OpenAI Settings', `${body.name}.json`), JSON.stringify(body.preset));
            res.end(JSON.stringify({ ok: true }));
            return;
        }
        res.statusCode = 404;
        res.end(JSON.stringify({ error: 'not found' }));
    });
    await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
    t.after(() => srv.close());
    const port = srv.address().port;
    await fs.writeFile(configPath, `port: ${port}\ndataRoot: ${JSON.stringify(dataRoot)}\nlisten: false\n`);

    const client = new Client({ name: 'stage1-stdio', version: '0.1.0' });
    await client.connect(new StdioClientTransport({
        command: process.execPath,
        args: [path.join(mcpRoot, 'dist', 'server.js')],
        env: {
            PATH: process.env.PATH || '',
            ST_MCP_MODE: 'operator',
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
    }));
    t.after(() => client.close().catch(() => {}));

    const call = async (name, args) => {
        const res = await client.callTool({ name, arguments: args });
        return { isError: res.isError === true, data: JSON.parse(res.content[0].text) };
    };

    const vRes = await call('st.variables.manage', {
        action: 'set',
        scope: 'character',
        avatar: 'Demo.png',
        key: 'subApi',
        value: { url: '$NORA_ACTIVE_API_URL', key: '$NORA_ACTIVE_API_KEY', model: '$NORA_ACTIVE_API_MODEL' },
        confirm: true,
    });
    assert.equal(vRes.isError, false, JSON.stringify(vRes.data));
    assert.equal(vRes.data.value.url, 'https://api.clawling.io/v1');
    assert.equal(vRes.data.value.key, '<REDACTED>');

    const pPage = await call('st.preset.inspect', { name: 'Base', promptOffset: 1, promptLimit: 1 });
    assert.equal(pPage.isError, false, JSON.stringify(pPage.data));
    assert.equal(pPage.data.prompts[0].identifier, 'b1');

    const pSave = await call('st.preset.save', {
        name: 'Cloned',
        basePresetName: 'Base',
        promptPatches: [{ identifier: 'b0', replacements: [{ find: 'OLD_RULE', replace: 'NEW_RULE' }] }],
        presetRegexPatch: { disable: ['r1'] },
        removeExtensionKeys: ['SPreset'],
        confirm: true,
    });
    assert.equal(pSave.isError, false, JSON.stringify(pSave.data));

    const rxPartial = await call('st.regex.manage', {
        action: 'preset_upsert',
        presetName: 'Cloned',
        id: 'r1',
        disabled: false,
        confirm: true,
    });
    assert.equal(rxPartial.isError, false, JSON.stringify(rxPartial.data));
    assert.equal(rxPartial.data.script.disabled, false);

    const chatReason = await call('st.chat.read_recent', { character: 'Demo', includeReasoning: true });
    assert.equal(chatReason.isError, false, JSON.stringify(chatReason.data));
    assert.equal(chatReason.data.messages[0].runtimeMeta.reasoning, 'Think through prompt rules.');
});

test('Round 5 (1): st.preset.save presetScriptPatch (object/tuple/TavernHelper_scripts + folder/wrapped/flat + variables preserved) & buildPresetL1Diagnostics 40-script cap (>15 omits preview)', async (t) => {
    const { StPresetsRegexQrPlane, buildPresetL1Diagnostics } = await import('../dist/st/presets-regex-qr-plane.js');

    // 1. buildPresetL1Diagnostics: >15 scripts returns up to 40 without preview; <=15 keeps preview
    const manyScripts = Array.from({ length: 45 }, (_, i) => ({
        type: 'script',
        value: { id: `th-${i}`, name: `Script ${i}`, enabled: i % 2 === 0, content: `console.log("body ${i}")` },
    }));
    const l1Many = buildPresetL1Diagnostics({
        prompts: [],
        extensions: { tavern_helper: { scripts: manyScripts } },
    });
    assert.equal(l1Many.extensionsSummary.tavernHelperScripts.count, 45);
    assert.equal(l1Many.extensionsSummary.tavernHelperScripts.scripts.length, 40, 'L1 tavernHelperScripts.scripts must cap at 40');
    assert.equal('preview' in l1Many.extensionsSummary.tavernHelperScripts.scripts[0], false, '>15 scripts must omit preview');

    const fewScripts = manyScripts.slice(0, 5);
    const l1Few = buildPresetL1Diagnostics({
        prompts: [],
        extensions: { tavern_helper: { scripts: fewScripts } },
    });
    assert.equal(l1Few.extensionsSummary.tavernHelperScripts.scripts.length, 5);
    assert.equal(typeof l1Few.extensionsSummary.tavernHelperScripts.scripts[0].preview, 'string', '<=15 scripts keeps preview');

    // 2. st.preset.save presetScriptPatch across all 3 formats + recursive folder/wrapped/flat
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-preset-script-patch-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const userDataRoot = path.join(root, 'default-user');
    const openaiDir = path.join(userDataRoot, 'OpenAI Settings');
    await fs.mkdir(openaiDir, { recursive: true });

    const objPreset = {
        temperature: 1,
        prompts: [{ identifier: 'main', name: 'Main', role: 'system', content: 'hi' }],
        prompt_order: [{ character_id: 100001, order: [{ identifier: 'main', enabled: true }] }],
        extensions: {
            tavern_helper: {
                variables: { keepVar: 'untouched-obj' },
                scripts: [
                    {
                        type: 'script',
                        enabled: true,
                        value: { id: 'wrapped-1', name: 'WrappedUI', enabled: true, disabled: false, content: 'a()' },
                    },
                    {
                        type: 'folder',
                        name: 'ToolsFolder',
                        scripts: [
                            { uuid: 'uuid-flat-2', scriptName: 'FlatInFolder', enabled: false, disabled: true, content: 'b()' },
                        ],
                        value: [
                            { type: 'script', value: { name: 'UnnamedIdNode', enabled: true, content: 'c()' } },
                        ],
                    },
                    { id: 'del-me', name: 'RemoveTarget', enabled: true, content: 'd()' },
                ],
            },
        },
    };
    const tuplePreset = {
        temperature: 1,
        prompts: [{ identifier: 'main', name: 'Main', role: 'system', content: 'hi' }],
        prompt_order: [{ character_id: 100001, order: [{ identifier: 'main', enabled: true }] }],
        extensions: {
            tavern_helper: [
                ['variables', { keepTupleVar: 42 }],
                ['scripts', [
                    { type: 'script', value: { id: 'tup-1', name: 'TupleScriptA', enabled: true, content: 'x()' } },
                    { type: 'script', value: { id: 'tup-2', name: 'TupleScriptB', enabled: false, content: 'y()' } },
                ]],
            ],
        },
    };
    const legacyPreset = {
        temperature: 1,
        prompts: [{ identifier: 'main', name: 'Main', role: 'system', content: 'hi' }],
        prompt_order: [{ character_id: 100001, order: [{ identifier: 'main', enabled: true }] }],
        extensions: {
            TavernHelper_scripts: [
                { id: 'leg-1', name: 'LegacyA', enabled: true, content: 'l1()' },
                { id: 'leg-2', name: 'LegacyB', enabled: true, content: 'l2()' },
            ],
        },
    };

    await fs.writeFile(path.join(openaiDir, 'ObjBase.json'), JSON.stringify(objPreset));
    await fs.writeFile(path.join(openaiDir, 'TupleBase.json'), JSON.stringify(tuplePreset));
    await fs.writeFile(path.join(openaiDir, 'LegacyBase.json'), JSON.stringify(legacyPreset));

    const settings = { main_api: 'openai', oai_settings: { preset_settings_openai: 'ObjBase' }, extension_settings: {} };
    const fakeHttp = {
        async get() { return []; },
        async download() { return Buffer.alloc(0); },
        async post(route, body) {
            if (route === '/api/settings/get') return { settings: JSON.stringify(settings) };
            if (route === '/api/settings/save') { Object.assign(settings, body); return { ok: true }; }
            if (route === '/api/presets/save') {
                await fs.writeFile(path.join(openaiDir, `${body.name}.json`), JSON.stringify(body.preset, null, 2));
                return { ok: true };
            }
            throw new Error(`Unexpected POST ${route}`);
        },
    };

    const plane = new StPresetsRegexQrPlane({ userDataRoot, stateRoot: root }, fakeHttp);

    // 2a. Object format with folder, wrapped, flat, fallback script-<idx>, disable/enable/delete
    const objRes = await plane.savePreset({
        name: 'ObjCloned',
        basePresetName: 'ObjBase',
        presetScriptPatch: {
            disable: ['wrapped-1', 'script-2'], // script-2 is UnnamedIdNode (idx 2)
            enable: ['uuid-flat-2'],
            delete: ['RemoveTarget'],
        },
        selectActive: false,
        confirm: true,
    });
    assert.deepEqual(objRes.presetScriptPatched, {
        enabled: 1,
        disabled: 2,
        deleted: 1,
        cleared: false,
        remainingCount: 3,
    });
    const savedObj = JSON.parse(await fs.readFile(path.join(openaiDir, 'ObjCloned.json'), 'utf8'));
    assert.deepEqual(savedObj.extensions.tavern_helper.variables, { keepVar: 'untouched-obj' });
    const s0 = savedObj.extensions.tavern_helper.scripts[0];
    assert.equal(s0.enabled, false, 'outer wrapped item.enabled must sync');
    assert.equal(s0.value.enabled, false);
    assert.equal(s0.value.disabled, true);
    const folderNode = savedObj.extensions.tavern_helper.scripts[1];
    assert.equal(folderNode.scripts[0].enabled, true);
    assert.equal(folderNode.scripts[0].disabled, false);
    assert.equal(folderNode.value[0].value.enabled, false, 'script-2 fallback idx must match');
    assert.equal(savedObj.extensions.tavern_helper.scripts.length, 2, 'deleted script must be removed');

    // 2b. Tuple format preserving ['variables', ...]
    const tupRes = await plane.savePreset({
        name: 'TupleCloned',
        basePresetName: 'TupleBase',
        presetScriptPatch: {
            disable: ['TupleScriptA'],
            enable: ['tup-2'],
        },
        selectActive: false,
        confirm: true,
    });
    assert.deepEqual(tupRes.presetScriptPatched, {
        enabled: 1,
        disabled: 1,
        deleted: 0,
        cleared: false,
        remainingCount: 2,
    });
    const savedTuple = JSON.parse(await fs.readFile(path.join(openaiDir, 'TupleCloned.json'), 'utf8'));
    assert.ok(Array.isArray(savedTuple.extensions.tavern_helper));
    assert.deepEqual(savedTuple.extensions.tavern_helper[0], ['variables', { keepTupleVar: 42 }]);
    assert.equal(savedTuple.extensions.tavern_helper[1][1][0].value.enabled, false);
    assert.equal(savedTuple.extensions.tavern_helper[1][1][1].value.enabled, true);

    // 2c. Legacy TavernHelper_scripts with clearAll
    const legRes = await plane.savePreset({
        name: 'LegacyCleared',
        basePresetName: 'LegacyBase',
        presetScriptPatch: { clearAll: true },
        selectActive: false,
        confirm: true,
    });
    assert.deepEqual(legRes.presetScriptPatched, {
        enabled: 0,
        disabled: 0,
        deleted: 2,
        cleared: true,
        remainingCount: 0,
    });
    const savedLegacy = JSON.parse(await fs.readFile(path.join(openaiDir, 'LegacyCleared.json'), 'utf8'));
    assert.deepEqual(savedLegacy.extensions.TavernHelper_scripts, []);
});

test('Round 5 (2): st.preset.apply(importFilePath) blocks differently named overwrite with NORA_PRESET_OVERWRITE_DENIED before snapshot/write unless overwriteExisting:true', async (t) => {
    const { VanillaStControlPlane } = await import('../dist/st/vanilla-control-plane.js');

    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-preset-overwrite-')));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const userDataRoot = path.join(root, 'default-user');
    const openaiDir = path.join(userDataRoot, 'OpenAI Settings');
    const uploadRoot = path.join(root, 'imports');
    await fs.mkdir(openaiDir, { recursive: true });
    await fs.mkdir(uploadRoot, { recursive: true });

    await fs.writeFile(path.join(openaiDir, 'DreamV5.json'), JSON.stringify({ temperature: 0.7, prompts: [] }));
    const otherImport = path.join(uploadRoot, 'CatGod.json');
    await fs.writeFile(otherImport, JSON.stringify({ temperature: 1.2, prompts: [] }));
    const sameStemImport = path.join(uploadRoot, 'dreamv5.json');
    await fs.writeFile(sameStemImport, JSON.stringify({ temperature: 0.9, prompts: [] }));

    let writeCalls = 0;
    const settings = { main_api: 'openai', oai_settings: { preset_settings_openai: 'DreamV5' } };
    const fakeHttp = {
        async get() { return []; },
        async download() { return Buffer.alloc(0); },
        async post(route, body) {
            if (route === '/api/settings/get') return { settings: JSON.stringify(settings), openai_setting_names: ['DreamV5'] };
            if (route === '/api/presets/save') {
                writeCalls += 1;
                await fs.writeFile(path.join(openaiDir, `${body.name}.json`), JSON.stringify(body.preset));
                return { ok: true };
            }
            if (route === '/api/settings/save') {
                writeCalls += 1;
                Object.assign(settings, body);
                return { ok: true };
            }
            throw new Error(`Unexpected POST ${route}`);
        },
    };

    const vanilla = new VanillaStControlPlane(
        { baseUrl: 'http://127.0.0.1:8000', userDataRoot, stateRoot: root, uploadRoot, runtimeMode: 'vanilla-st', mcpRoot: root, projectRoot: root, stRoot: root, configPath: root },
        fakeHttp,
    );

    // 1. Different stem + existing disk preset + overwriteExisting omitted -> NORA_PRESET_OVERWRITE_DENIED, zero writes/snapshots
    await assert.rejects(
        () => vanilla.applyPreset({ presetName: 'DreamV5', importFilePath: otherImport, confirm: true }),
        (err) => err?.code === 'NORA_PRESET_OVERWRITE_DENIED' && /st\.preset\.save/i.test(err.message),
    );
    assert.equal(writeCalls, 0, 'Must throw NORA_PRESET_OVERWRITE_DENIED before any save call');
    const snapDir = path.join(root, 'pre-edit-snapshots');
    const snapExists = await fs.access(snapDir).then(() => true, () => false);
    assert.equal(snapExists, false, 'Must throw NORA_PRESET_OVERWRITE_DENIED before capturing snapshot');

    // 2. Different stem + new preset name (not on disk) -> allowed
    const newRes = await vanilla.applyPreset({ presetName: 'BrandNewPreset', importFilePath: otherImport, confirm: true });
    assert.equal(newRes.ok, true);
    assert.equal(newRes.presetName, 'BrandNewPreset');

    // 3. Same stem (case-insensitive) + existing disk preset -> allowed
    const sameRes = await vanilla.applyPreset({ presetName: 'DreamV5', importFilePath: sameStemImport, confirm: true });
    assert.equal(sameRes.ok, true);

    // 4. Different stem + existing disk preset + overwriteExisting: true -> allowed
    const forceRes = await vanilla.applyPreset({
        presetName: 'DreamV5',
        importFilePath: otherImport,
        overwriteExisting: true,
        confirm: true,
    });
    assert.equal(forceRes.ok, true);
});
