import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

const TAVERN_MODULAR_REFS = [
    'nora/skills/creative/tavern/references/card-finder-and-import.md',
    'nora/skills/creative/tavern/references/api-config.md',
    'nora/skills/creative/tavern/references/companionship-and-troubleshoot.md',
    'nora/skills/creative/tavern/references/appearance-and-presets.md',
    'nora/skills/creative/tavern/references/tool-map.md',
];

function readAllTavernModularRefs() {
    return TAVERN_MODULAR_REFS.map((rel) => read(rel)).join('\n\n');
}

function extractRegisteredMcpTools() {
    const src = read('nora-mcp/src/server.ts');
    const names = new Set();
    for (const match of src.matchAll(/server\.tool\(\s*"([^"]+)"/g)) {
        names.add(match[1]);
    }
    return names;
}

test('nora/AGENTS.md promotes vanilla SillyTavern as default flow and enforces 2.0 dialogue guardrails', () => {
    const agents = read('nora/AGENTS.md');

    // Deployment contract from test_first_install.py: no legacy markers, exact 6 skill routes
    assert.doesNotMatch(agents, /<!--/);
    assert.doesNotMatch(agents, /TAVERN SKILLS/);
    const routes = [...agents.matchAll(/^- `([^`]+)`：/gm)].map((m) => m[1]).sort();
    assert.deepEqual(routes, [
        'nora-cardforge',
        'nora-model-config',
        'nora-skill-library',
        'nora-updater',
        'tavern',
        'tavern-ops',
    ]);

    // Vanilla ST 2.0 is now the default primary flow (not rejected as unsupported)
    assert.match(agents, /原版 SillyTavern/);
    assert.match(agents, /默认主流程|默认入口/);

    // Player-facing dialogue contract (PRD 4.3 / US-003~US-006)
    for (const jargon of ['dataRoot', 'manifest.json', 'JSONL', 'CSRF', 'MCP', 'supervisord']) {
        assert.ok(agents.includes(jargon), `AGENTS.md must explicitly list prohibited player-facing jargon: ${jargon}`);
    }
    assert.match(agents, /10\s*秒|>10s|超过\s*10\s*秒/);
    assert.ok(!agents.includes('**请先刷新 SillyTavern 页面再继续操作**'), 'nora/AGENTS.md must not require hard top-line refresh banner');
    assert.match(agents, /reloadRequired:\s*true/);
    assert.match(agents, /刷新.*酒馆页面/);
    assert.match(agents, /刷新前别在旧页面点保存/);
    assert.match(agents, /USER\.md/);
    assert.match(agents, /MEMORY\.md/);
    assert.match(agents, /confirm/);
    assert.match(agents, /读聊.*改人设.*见.*`?tavern`?/);

    // Lowered read-chat & verbal persona-edit tool details are strictly covered in companionship-and-troubleshoot.md
    const companionRef = read('nora/skills/creative/tavern/references/companionship-and-troubleshoot.md');
    assert.match(companionRef, /st\.chat\.read_recent/);
    assert.match(companionRef, /st\.chat\.search/);
    assert.match(companionRef, /returnedRange|未读范围/);
    assert.match(companionRef, /nora\.persona\.update_soul/);
    assert.match(companionRef, /nora\.persona\.read_soul/);
});

test('tavern main skill promotes vanilla ST 2.0 and routes to lean modular references with real MCP tools', () => {
    const skill = read('nora/skills/creative/tavern/SKILL.md');

    for (const rel of TAVERN_MODULAR_REFS) {
        assert.ok(fs.existsSync(path.join(root, rel)), `${rel} must exist`);
        const baseRef = rel.replace('nora/skills/creative/tavern/', '');
        assert.ok(skill.includes(baseRef), `tavern/SKILL.md must route to ${baseRef}`);
        const bytes = Buffer.byteLength(read(rel), 'utf8');
        assert.ok(bytes <= 8192, `${rel} should stay lean (<=8192 bytes), got ${bytes}`);
    }
    assert.match(skill, /原版 SillyTavern|vanilla SillyTavern/i);
    assert.ok(!skill.includes('**请先刷新 SillyTavern 页面再继续操作**'), 'tavern/SKILL.md must not require hard top-line refresh banner');
    assert.match(skill, /reloadRequired:\s*true/);
    assert.match(skill, /刷新.*酒馆页面/);
    assert.match(skill, /刷新前别在旧页面点保存/);

    const vanillaRef = readAllTavernModularRefs();
    const registeredTools = extractRegisteredMcpTools();

    const requiredTools = [
        'st.card.preflight',
        'st.extension.registry',
        'st.extension.install',
        'st.extension.set_enabled',
        'st.character.import',
        'st.character.list',
        'st.character.inspect',
        'st.appearance.get',
        'st.appearance.update',
        'st.preset.apply',
        'st.chat.read_recent',
        'st.chat.search',
        'st.logs.read',
        'st.regex.registry',
        'st.mvu.settings.get',
        'st.mvu.entries',
        'nora.persona.read_soul',
        'nora.persona.update_soul',
    ];

    for (const toolName of requiredTools) {
        assert.ok(registeredTools.has(toolName), `Expected ${toolName} to be registered in nora-mcp/src/server.ts`);
        assert.ok(vanillaRef.includes(toolName), `modular tavern references must document ${toolName}`);
    }

    // Every st.* or nora.* tool referenced in modular references must be a real registered MCP tool
    const citedTools = new Set([...vanillaRef.matchAll(/`((?:st|nora)\.[a-z0-9_.]+)`/g)].map((m) => m[1]));
    for (const toolName of citedTools) {
        assert.ok(registeredTools.has(toolName), `Unknown MCP tool cited in modular tavern references: ${toolName}`);
    }

    // Must cover all 4 key US-003~US-006 dialogue rules
    assert.match(vanillaRef, /CONFIRMATION_REQUIRED|confirm:\s*true/);
    assert.match(vanillaRef, /reloadRequired/);
    assert.ok(!vanillaRef.includes('**请先刷新 SillyTavern 页面再继续操作**'), 'tavern modular references must not retain hard top-line refresh banner');
    assert.match(vanillaRef, /刷新.*酒馆页面/);
    assert.match(vanillaRef, /刷新前别在旧页面点保存/);
    assert.match(vanillaRef, /10\s*秒|>10s/);
    assert.match(vanillaRef, /6,?000/);
    assert.match(vanillaRef, /returnedRange/);
    assert.match(vanillaRef, /omitted/);
    assert.match(vanillaRef, /<REDACTED>|脱敏/);
    assert.match(vanillaRef, /SOUL\.md/);
    assert.match(vanillaRef, /AGENTS\.md/);
    assert.match(vanillaRef, /USER\.md/);
    assert.match(vanillaRef, /MEMORY\.md/);
});

test('tavern-ops supports vanilla SillyTavern 2.0 diagnostics and single SillyTavern entry', () => {
    const opsDiag = read('nora/skills/creative/tavern-ops/references/diagnostics.md');
    const opsSvc = read('nora/skills/creative/tavern-ops/references/service-operations.md');

    assert.match(opsDiag, /\/version/);
    assert.match(opsDiag, /st\.logs\.read/);
    assert.match(opsDiag, /SillyTavern/);
    assert.match(opsSvc, /SillyTavern/);
    assert.match(opsSvc, /8799/);
});

test('nora-updater skill and compatibility reference enforce 2.0 unified sunset disclosures and legacy cleanup gates', () => {
    const skill = read('nora/skills/system/nora-updater/SKILL.md');
    const compat = read('nora/skills/system/nora-updater/references/release-compatibility.md');

    // Valid frontmatter and removal of legacy 1.x split disclaimer
    assert.match(skill, /^---\n[\s\S]*name:\s*nora-updater[\s\S]*category:\s*system[\s\S]*requires_tools:\s*\[terminal\][\s\S]*---/);
    assert.doesNotMatch(skill, /never run this core updater for ST/i);

    // Unified 2.0 core update scope (official vanilla SillyTavern + Nora manager)
    assert.match(skill, /SillyTavern/);
    assert.match(skill, /2\.0/);
    assert.match(skill, /8000/);

    // Mandatory 4 plain-language sunset disclosures before --apply --confirm on 1.x instances
    assert.match(skill, /--apply --confirm/);
    assert.match(skill, /原版 SillyTavern/);
    assert.match(skill, /只读|冷归档/);
    assert.match(skill, /Story Profile|故事档案/);
    assert.match(skill, /SOUL\.md/);
    assert.match(skill, /USER\.md/);

    // Explicit legacy NoraTavern retirement: NOT provided in nora-skill-library
    assert.match(skill, /nora-skill-library/);
    assert.match(skill, /退役/);

    // Desktop sunset protection
    assert.match(skill, /DESKTOP_SUNSET_UNSUPPORTED/);
    assert.match(compat, /DESKTOP_SUNSET_UNSUPPORTED/);

    // Post-upgrade legacy state archive & explicit 4-gate runtime cleanup entrypoints
    assert.match(skill, /archive-legacy-state/);
    assert.match(skill, /cleanup-legacy-runtime --confirm/);
    assert.match(compat, /archive-legacy-state/);
    assert.match(compat, /cleanup-legacy-runtime --confirm/);

    // Release compatibility contract covers vanillaSt artifact & 2.0 in-place upgrade
    assert.match(compat, /vanillaSt/);
    assert.match(compat, /nora-vanilla-st-1\.19\.1\.tar\.gz/);
    assert.match(compat, /NORA_MCP_RUNTIME_MODE/);
    assert.match(compat, /NORA_MCP_HERMES_HOME/);
    assert.match(compat, /tavern-state\/native/);
    assert.match(compat, /apps\/tavern-runtime/);
    assert.match(compat, /nora-skill-library/);
});

test('ST 1.19.1 structured knowledge base (7 st-kb docs), st-mcp alignment, and full 12-domain tool routing are complete', () => {
    const kbFiles = [
        'README.md',
        'characters-and-personas.md',
        'world-info.md',
        'presets-and-macros.md',
        'regex-and-quick-replies.md',
        'extensions-and-community-cards.md',
        'connections-mobile-and-troubleshooting.md',
    ];

    const registeredTools = extractRegisteredMcpTools();
    const skill = read('nora/skills/creative/tavern/SKILL.md');
    const vanillaRef = readAllTavernModularRefs();
    const opsSkill = read('nora/skills/creative/tavern-ops/SKILL.md');
    const agents = read('nora/AGENTS.md');

    // st-mcp logical identity alignment across skills & AGENTS.md
    for (const [label, content] of [
        ['nora/AGENTS.md', agents],
        ['tavern/SKILL.md', skill],
        ['tavern modular references', vanillaRef],
        ['tavern-ops/SKILL.md', opsSkill],
    ]) {
        assert.match(content, /st-mcp/, `${label} must reference st-mcp`);
    }

    // All 7 st-kb files exist, are linked from SKILL.md, and cite only real registered MCP tools
    const kbReadme = read('nora/skills/creative/tavern/references/st-kb/README.md');
    for (const file of kbFiles) {
        const rel = `nora/skills/creative/tavern/references/st-kb/${file}`;
        assert.ok(fs.existsSync(path.join(root, rel)), `Missing ST KB file: ${rel}`);
        const content = read(rel);
        assert.ok(content.trim().length > 300, `ST KB file too short: ${rel}`);
        assert.ok(skill.includes(`references/st-kb/${file}`), `tavern/SKILL.md must route to references/st-kb/${file}`);
        if (file !== 'README.md') {
            assert.ok(kbReadme.includes(file), `st-kb/README.md must link to ${file}`);
        }
        const cited = new Set([...content.matchAll(/`((?:st|nora)\.[a-z0-9_.]+)`/g)].map((m) => m[1]));
        for (const toolName of cited) {
            assert.ok(registeredTools.has(toolName), `Unknown MCP tool cited in ${rel}: ${toolName}`);
        }
    }

    // All 33 newly added ST 12-domain control tools exist in server.ts and are documented in vanilla-st.md
    const newControlTools = [
        'st.character.update', 'st.character.delete', 'st.character.export',
        'st.worldbook.create', 'st.worldbook.upsert_entry', 'st.worldbook.delete_entry', 'st.worldbook.delete', 'st.worldbook.set_global',
        'st.preset.list', 'st.preset.inspect', 'st.preset.save', 'st.preset.delete',
        'st.regex.upsert', 'st.regex.set_enabled', 'st.regex.delete',
        'st.quick_reply.upsert_set', 'st.quick_reply.delete_set',
        'st.extension.update', 'st.extension.uninstall', 'st.extension.settings_get', 'st.extension.settings_update',
        'st.user_persona.list', 'st.user_persona.upsert', 'st.user_persona.delete',
        'st.chat.manage', 'st.chat.authors_note',
        'st.group.list', 'st.group.upsert', 'st.group.delete',
        'st.background.list', 'st.background.manage',
        'st.connection.get', 'st.connection.update',
    ];
    for (const toolName of newControlTools) {
        assert.ok(registeredTools.has(toolName), `Missing tool in server.ts: ${toolName}`);
        assert.ok(vanillaRef.includes(toolName), `vanilla-st.md must document ${toolName}`);
    }

    // Packaging coverage: release-source.mjs includes ops/skills/creative/tavern/references/*
    const releaseSource = read('tooling/release/release-source.mjs');
    assert.match(releaseSource, /ops\/skills\/creative\/tavern\//);
    assert.match(releaseSource, /file\.startsWith\(`\$\{root\}references\/`\)/);
});

test('2.0 sunset surface cleanup: greeting, nora-cardforge, starter stories, tavern, and tavern-ops align with vanilla ST', () => {
    const greeting = read('nora/greeting.md');
    assert.match(greeting, /SillyTavern/);
    assert.doesNotMatch(greeting, /Story Profile/);

    const cardforgeSkill = read('nora/skills/creative/nora-cardforge/SKILL.md');
    assert.match(cardforgeSkill, /st\.character\.import/);
    assert.match(cardforgeSkill, /默认直接制作标准 ST/);

    const starterStories = read('nora/skills/creative/nora-cardforge/references/starter-stories.md');
    assert.match(starterStories, /st\.character\.import/);
    assert.match(starterStories, /st\.character\.inspect/);
    assert.ok(!starterStories.includes('**请先刷新 SillyTavern 页面再继续操作**'), 'starter-stories.md must not retain hard top-line refresh banner');
    assert.match(starterStories, /reloadRequired:\s*true/);
    assert.match(starterStories, /刷新.*酒馆页面/);

    const stAuthoring = read('nora/skills/creative/nora-cardforge/references/sillytavern-authoring.md');
    assert.match(stAuthoring, /st\.character\.import/);
    assert.match(stAuthoring, /st\.character\.inspect/);
    assert.ok(!stAuthoring.includes('**请先刷新 SillyTavern 页面再继续操作**'), 'sillytavern-authoring.md must not retain hard top-line refresh banner');
    assert.match(stAuthoring, /reloadRequired:\s*true/);
    assert.match(stAuthoring, /刷新.*酒馆页面/);

    const importInstall = read('nora/skills/creative/nora-cardforge/references/import-install.md');
    assert.match(importInstall, /sillytavern-authoring\.md/);
    assert.match(importInstall, /st\.character\.import/);

    const tavernSkill = read('nora/skills/creative/tavern/SKILL.md');
    assert.match(tavernSkill, /官方原版 SillyTavern/);
    for (const retiredRef of [
        'worlds.md',
        'chat-ledger.md',
        'world-visuals.md',
        'plugins.md',
        'presets.md',
        'story-profile.md',
        'vanilla-st.md',
    ]) {
        assert.ok(
            !fs.existsSync(path.join(root, 'nora/skills/creative/tavern/references', retiredRef)),
            `Retired/monolithic tavern reference must be removed: ${retiredRef}`,
        );
    }

    const opsDiag = read('nora/skills/creative/tavern-ops/references/diagnostics.md');
    assert.match(opsDiag, /nora-instance\.py status/);
    assert.doesNotMatch(opsDiag, /skills\/creative\/tavern\/scripts\/runtime\.sh/);
});

test('chat-api-config stage 2: AGENTS.md, tavern skill, vanilla-st.md, and st-kb align on safe ST API config and dual-target contract', () => {
    const registeredTools = extractRegisteredMcpTools();
    const agents = read('nora/AGENTS.md');
    const skill = read('nora/skills/creative/tavern/SKILL.md');
    const vanillaRef = read('nora/skills/creative/tavern/references/api-config.md');
    const kbReadme = read('nora/skills/creative/tavern/references/st-kb/README.md');
    const kbConn = read('nora/skills/creative/tavern/references/st-kb/connections-mobile-and-troubleshooting.md');

    // 1. All 3 new safe API config / profile management MCP tools are registered and documented
    const apiConfigTools = [
        'st.connection.secrets_list',
        'st.connection.configure',
        'st.connection.profile_manage',
    ];
    for (const toolName of apiConfigTools) {
        assert.ok(registeredTools.has(toolName), `Missing tool in server.ts: ${toolName}`);
        assert.ok(vanillaRef.includes(toolName), `api-config.md must document ${toolName}`);
        assert.ok(kbReadme.includes(toolName), `st-kb/README.md must reference ${toolName}`);
        assert.ok(kbConn.includes(toolName), `st-kb/connections-mobile-and-troubleshooting.md must document ${toolName}`);
    }

    // 2. nora/AGENTS.md: target disambiguation, explicit dual-config exception with independent accounting, zero plaintext echo & zero credential memory
    assert.match(agents, /仅配酒馆|只配进酒馆|仅酒馆/);
    assert.match(agents, /两边同时/);
    assert.match(agents, /独立算账|互不破坏|一边成功一边失败/);
    assert.match(agents, /拒绝读取|拒答|不支持读取.*明文|只写/);
    assert.match(agents, /严禁.*(?:密钥|凭据).*(?:USER\.md|MEMORY\.md|SOUL\.md|长期.*记忆)/);

    // 3. tavern/SKILL.md: reflects safe write-only API config & profile management
    assert.match(skill, /st\.connection\.configure|write-only|只写/);

    // 4. references/api-config.md: complete US-001 ~ US-004 & multi-turn dialogue contract
    assert.match(vanillaRef, /8\s*秒|8s/);
    assert.match(vanillaRef, /1\s*秒|1s/);
    assert.match(vanillaRef, /forceSave/);
    assert.match(vanillaRef, /nora-model-config/);
    assert.match(vanillaRef, /两边同时|双配/);
    assert.match(vanillaRef, /独立算账|部分失败|一边成功/);
    assert.match(vanillaRef, /删除后酒馆将无可用密钥/);
    assert.match(vanillaRef, /拒答|只支持.*新增.*切换.*删除|不支持读取.*明文/);
    assert.match(vanillaRef, /Kobold|Oobabooga|Text Completion/);
    assert.match(vanillaRef, /生图|TTS/);
    assert.match(vanillaRef, /169\.254\.169\.254|SSRF|高危内网/);
    assert.match(vanillaRef, /自带模型.*新手.*只.*配给酒馆/);

    // 5. st-kb must remove obsolete "never write API key" contradictions while keeping zero plaintext read/echo
    assert.doesNotMatch(kbReadme, /密钥仅在酒馆网页中由玩家本人填写，Nora 永不触碰/);
    assert.doesNotMatch(kbConn, /永不写入任何 API Key/);
    assert.match(kbConn, /8\s*秒/);
    assert.match(kbConn, /forceSave/);
    assert.match(kbConn, /只写/);
    assert.match(kbConn, /永不读取|严禁读取|不支持读取.*明文/);

    // 6. Explicitly ban terminal/curl/script API key pre-probing across AGENTS.md, SKILL.md, and api-config.md
    assert.match(agents, /terminal.*curl|curl.*探测|严禁.*(?:terminal|终端|curl).*?(?:探测|API\s*Key|密钥)/i);
    assert.match(skill, /terminal|curl/i);
    assert.match(vanillaRef, /terminal|curl/i);
    assert.match(vanillaRef, /st\.connection\.configure.*内置执行|only.*st\.connection\.configure.*probe|never.*(?:terminal|curl).*probe/i);
});

function walkFiles(dir) {
    const out = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) out.push(...walkFiles(full));
        else out.push(full);
    }
    return out;
}

test('nora-greeting-taste-v2: trilingual greeting, starter-story removal, zero "大白话" trigger, and USER.md taste memory contract', () => {
    const greeting = read('nora/greeting.md');
    const agents = read('nora/AGENTS.md');
    const cardforgeSkill = read('nora/skills/creative/nora-cardforge/SKILL.md');
    const vanillaRef = read('nora/skills/creative/tavern/references/companionship-and-troubleshoot.md');

    // US-001: Greeting routing contract preserved (cold-start missing locale defaults to Simplified Chinese; forbids /help tail)
    const [routing] = greeting.split('## 完整正文');
    assert.ok(routing.includes('agent_owner_locale'));
    assert.ok(routing.includes('Reply in <Language>.'));
    assert.ok(!routing.includes('其他值或缺失时用英文'), 'greeting.md must remove legacy missing-locale-to-English fallback');
    assert.ok(!routing.includes('缺失时用英文'), 'greeting.md must not fall back to English on missing locale');
    assert.match(routing, /缺失\/为空.*简体中文|缺失或为空.*简体中文/, 'greeting.md must default to Simplified Chinese when locale is missing/empty');
    assert.match(routing, /\/help/, 'greeting.md must explicitly forbid appending /help command hints');
    assert.match(routing, /禁.*(?:说明|\/help|命令|档案询问)/, 'greeting.md must forbid extra explanations, /help hints, or profile questions');
    assert.ok(routing.includes('本轮不调用工具、不输出酒馆链接或卡片'));
    assert.ok(routing.includes('保留正文中的社群链接'));
    assert.ok(greeting.includes('卡片由后台单独发送'));
    const routingLines = routing.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');
    assert.ok(routingLines.length <= 9, `routing has ${routingLines.length} lines (>9)`);
    assert.ok(routing.length < 330, `routing length is ${routing.length} (>=330)`);
    for (const locale of ['zh-Hant', 'zh-TW', 'zh-HK', 'zh-MO']) {
        assert.ok(routing.includes(locale), `routing missing locale ${locale}`);
    }

    // US-001: Trilingual 2.0 positioning, entry tips, and community links
    for (const language of ['简体中文', '繁體中文', 'English']) {
        const heading = `### ${language}`;
        assert.equal(greeting.split(heading).length - 1, 1, `expected single heading ${heading}`);
        const body = greeting.split(heading)[1].split('### ')[0];
        assert.ok(body.includes('SillyTavern'), `${language} missing SillyTavern`);
        assert.ok(!body.includes('Story Profile'), `${language} must not mention Story Profile`);
        if (language === '简体中文') {
            assert.ok(body.includes('四格图标'));
            assert.ok(body.includes('调整我的人设'));
            assert.ok(body.includes('904830926'));
            assert.ok(!body.includes('discord.gg'));
            assert.match(body, /导卡|导入/);
            assert.match(body, /找卡/);
            assert.match(body, /写卡|写新卡|现写/);
            assert.match(body, /API/);
            assert.match(body, /插件|美化|预设/);
            assert.match(body, /剧情|聊/);
        } else if (language === '繁體中文') {
            assert.ok(body.includes('https://discord.gg/2fxP9uYvpV2'));
            assert.ok(!body.includes('904830926'));
            assert.match(body, /匯入|導入|導卡/);
            assert.match(body, /找卡/);
            assert.match(body, /寫卡|現寫|寫新卡/);
            assert.match(body, /API/);
            assert.match(body, /插件|擴展|美化|預設/);
            assert.match(body, /劇情|聊/);
        } else {
            assert.ok(body.includes('https://discord.gg/2fxP9uYvpV2'));
            assert.ok(!body.includes('904830926'));
            assert.match(body, /import/i);
            assert.match(body, /find/i);
            assert.match(body, /write|create/i);
            assert.match(body, /API/);
            assert.match(body, /extension|plugin/i);
            assert.match(body, /preset|appearance|theme|styling/i);
            assert.match(body, /plot|story|stories/i);
        }
    }

    // US-001: Thorough removal of the 2 built-in starter stories from greeting, AGENTS.md, and cardforge SKILL.md
    const retiredStoryTokens = [
        '陈屿的苏州雨巷',
        '许清禾的厦门海风',
        '陳嶼的蘇州雨巷',
        '許清禾的廈門海風',
        "Chen Yu's Rainy Alleys of Suzhou",
        "Xu Qinghe's Sea Breeze in Xiamen",
        '陈屿',
        '许清禾',
        '陳嶼',
        '許清禾',
        'Chen Yu',
        'Xu Qinghe',
    ];
    for (const [label, text] of [
        ['nora/greeting.md', greeting],
        ['nora/AGENTS.md', agents],
        ['nora/skills/creative/nora-cardforge/SKILL.md', cardforgeSkill],
    ]) {
        for (const token of retiredStoryTokens) {
            assert.ok(!text.includes(token), `${label} must not recommend retired starter story token: ${token}`);
        }
        assert.ok(!text.includes('references/starter-stories.md'), `${label} must not route to starter-stories.md`);
    }

    // US-002: Zero literal "大白话" trigger across nora/AGENTS.md and all files under nora/skills/creative/tavern/
    assert.ok(!agents.includes('大白话'), 'nora/AGENTS.md must not contain literal "大白话"');
    const tavernFiles = walkFiles(path.join(root, 'nora/skills/creative/tavern'));
    for (const fullPath of tavernFiles) {
        const rel = path.relative(root, fullPath);
        const content = fs.readFileSync(fullPath, 'utf8');
        assert.ok(!content.includes('大白话'), `${rel} must not contain literal "大白话"`);
    }
    assert.match(agents, /自然日常|玩家听得懂/);
    assert.match(agents, /挂在嘴边|不要在回复中.*风格|不.*复读.*风格/);

    // US-003: Lightweight play-card taste memory rules (security redlines in AGENTS.md; detailed SOP in companionship-and-troubleshoot.md)
    assert.match(agents, /USER\.md/, 'nora/AGENTS.md must target USER.md');
    assert.match(agents, /露骨/, 'nora/AGENTS.md must ban explicit details from memory');
    assert.match(agents, /虚构剧情/, 'nora/AGENTS.md must ban fictional plot facts from MEMORY.md');
    assert.match(agents, /单局剧情/, 'nora/AGENTS.md must ban single-session plot from USER.md');
    assert.match(agents, /密钥|凭据/, 'nora/AGENTS.md must ban credentials/API keys from memory');

    assert.match(vanillaRef, /玩卡口味/, 'companionship-and-troubleshoot.md must define the dedicated "玩卡口味" section');
    assert.match(vanillaRef, /2,?000/, 'companionship-and-troubleshoot.md must enforce the 2,000-char USER.md quota');
    assert.match(vanillaRef, /USER\.md/, 'companionship-and-troubleshoot.md must target USER.md');
    assert.match(vanillaRef, /零后台|不.*后台.*摘要|仅在当轮|不额外触发后台/, 'companionship-and-troubleshoot.md must enforce zero silent background calls');
    assert.match(vanillaRef, /轻带一句|顺手.*带一句|自然.*带一句/, 'companionship-and-troubleshoot.md must instruct a brief natural mention in reply');
    assert.match(vanillaRef, /查.*改.*删|随时.*查|修改.*删除|清空/, 'companionship-and-troubleshoot.md must allow inspect/edit/delete anytime');
    assert.match(vanillaRef, /露骨|成人原文/, 'companionship-and-troubleshoot.md must ban explicit/adult verbatim details from memory');
    assert.match(vanillaRef, /单局虚构|虚构剧情/, 'companionship-and-troubleshoot.md must ban single-session fictional plot facts from memory');
    assert.match(vanillaRef, /API.*(?:密钥|Key)|凭据/, 'companionship-and-troubleshoot.md must ban credentials/API keys from memory');
});

test('external-card-finder (item 11): tavern skill, vanilla-st.md, and ST KB align on public card search, staged preflight, and zero-silent-import contract', () => {
    const registeredTools = extractRegisteredMcpTools();
    const skill = read('nora/skills/creative/tavern/SKILL.md');
    const vanillaRef = read('nora/skills/creative/tavern/references/card-finder-and-import.md');
    const kbExt = read('nora/skills/creative/tavern/references/st-kb/extensions-and-community-cards.md');
    const kbReadme = read('nora/skills/creative/tavern/references/st-kb/README.md');

    for (const toolName of ['st.card.search_public', 'st.card.fetch_public']) {
        assert.ok(registeredTools.has(toolName), `Missing tool in server.ts: ${toolName}`);
        assert.ok(vanillaRef.includes(toolName), `card-finder-and-import.md must document ${toolName}`);
        assert.ok(kbExt.includes(toolName), `st-kb/extensions-and-community-cards.md must document ${toolName}`);
        assert.ok(kbReadme.includes(toolName), `st-kb/README.md must reference ${toolName}`);
    }

    assert.match(skill, /外部找卡|找卡|public.*card/i);
    assert.match(vanillaRef, /chub\.ai|Chub/);
    assert.match(vanillaRef, /stagedFilePath|暂存/);
    assert.match(vanillaRef, /st\.character\.import/);
    assert.match(vanillaRef, /st\.extension\.install/);
    assert.match(vanillaRef, /不绕过.*登录|不绕过.*验证码|免登录/);
    assert.match(vanillaRef, /最多.*2–3.*次|最多.*2-3/);
    assert.match(vanillaRef, /最多.*2–3.*张|不超过.*3.*张/);
    assert.match(kbExt, /st\.card\.search_public/);
    assert.match(kbExt, /st\.card\.fetch_public/);
    assert.match(kbExt, /不静默导入|暂存|预检/);
});

test('st-mcp-wave2b-core (Wave 2B-1): all 8 new ST 1.19.1 tools are registered and documented in vanilla-st.md and st-kb', () => {
    const registeredTools = extractRegisteredMcpTools();
    const vanillaRef = readAllTavernModularRefs();
    const kbChar = read('nora/skills/creative/tavern/references/st-kb/characters-and-personas.md');
    const kbWi = read('nora/skills/creative/tavern/references/st-kb/world-info.md');
    const kbPreset = read('nora/skills/creative/tavern/references/st-kb/presets-and-macros.md');
    const kbConn = read('nora/skills/creative/tavern/references/st-kb/connections-mobile-and-troubleshooting.md');

    const wave2bTools = [
        'st.worldbook.settings_get',
        'st.worldbook.settings_update',
        'st.worldbook.manage',
        'st.tag.list',
        'st.tag.manage',
        'st.character.manage',
        'st.preset.manage',
        'st.theme.manage',
    ];
    for (const toolName of wave2bTools) {
        assert.ok(registeredTools.has(toolName), `Missing Wave 2B-1 tool in server.ts: ${toolName}`);
        assert.ok(vanillaRef.includes(toolName), `vanilla-st.md must document ${toolName}`);
    }

    assert.ok(kbWi.includes('st.worldbook.settings_get'));
    assert.ok(kbWi.includes('st.worldbook.settings_update'));
    assert.ok(kbWi.includes('st.worldbook.manage'));
    assert.ok(kbChar.includes('st.character.manage'));
    assert.ok(kbChar.includes('st.tag.list'));
    assert.ok(kbChar.includes('st.tag.manage'));
    assert.ok(kbPreset.includes('st.preset.manage'));
    assert.ok(kbConn.includes('st.theme.manage'));
});

test('st-mcp-wave2b-runtime (Wave 2B-2): all 11 new ST 1.19.1 runtime/interaction tools are registered and documented in vanilla-st.md and st-kb', () => {
    const registeredTools = extractRegisteredMcpTools();
    const vanillaRef = readAllTavernModularRefs();
    const kbRegex = read('nora/skills/creative/tavern/references/st-kb/regex-and-quick-replies.md');
    const kbChar = read('nora/skills/creative/tavern/references/st-kb/characters-and-personas.md');
    const kbExt = read('nora/skills/creative/tavern/references/st-kb/extensions-and-community-cards.md');
    const kbConn = read('nora/skills/creative/tavern/references/st-kb/connections-mobile-and-troubleshooting.md');

    const wave2b2Tools = [
        'st.regex.manage',
        'st.quick_reply.manage',
        'st.user_persona.manage',
        'st.extension.git',
        'st.chat.recent',
        'st.chat.group_read',
        'st.chat.import',
        'st.chat.bookmarks',
        'st.variables.manage',
        'st.tokenizer.count',
        'st.snapshot.manage',
    ];
    for (const toolName of wave2b2Tools) {
        assert.ok(registeredTools.has(toolName), `Missing Wave 2B-2 tool in server.ts: ${toolName}`);
        assert.ok(vanillaRef.includes(toolName), `vanilla-st.md must document ${toolName}`);
    }

    assert.ok(kbRegex.includes('st.regex.manage'));
    assert.ok(kbRegex.includes('st.quick_reply.manage'));
    assert.ok(kbChar.includes('st.user_persona.manage'));
    assert.ok(kbChar.includes('st.chat.group_read'));
    assert.ok(kbExt.includes('st.extension.git'));
    assert.ok(kbConn.includes('st.chat.recent'));
    assert.ok(kbConn.includes('st.chat.import'));
    assert.ok(kbConn.includes('st.chat.bookmarks'));
    assert.ok(kbConn.includes('st.variables.manage'));
    assert.ok(kbConn.includes('st.tokenizer.count'));
    assert.ok(kbConn.includes('st.snapshot.manage'));
});

test('st-mcp-wave2c-advanced (Wave 2C): all 9 advanced ST 1.19.1 tools are registered and documented in vanilla-st.md and st-kb', () => {
    const registeredTools = extractRegisteredMcpTools();
    const vanillaRef = readAllTavernModularRefs();
    const kbExt = read('nora/skills/creative/tavern/references/st-kb/extensions-and-community-cards.md');
    const kbConn = read('nora/skills/creative/tavern/references/st-kb/connections-mobile-and-troubleshooting.md');

    const wave2cTools = [
        'st.databank.manage',
        'st.summarize.manage',
        'st.vectors.manage',
        'st.translate.manage',
        'st.sprites.manage',
        'st.gallery.manage',
        'st.assets.manage',
        'st.advanced_ui.manage',
        'st.config.inspect',
    ];
    for (const toolName of wave2cTools) {
        assert.ok(registeredTools.has(toolName), `Missing Wave 2C tool in server.ts: ${toolName}`);
        assert.ok(vanillaRef.includes(toolName), `vanilla-st.md must document ${toolName}`);
    }

    assert.ok(kbExt.includes('st.databank.manage'));
    assert.ok(kbExt.includes('st.summarize.manage'));
    assert.ok(kbExt.includes('st.vectors.manage'));
    assert.ok(kbExt.includes('st.translate.manage'));
    assert.ok(kbExt.includes('st.sprites.manage'));
    assert.ok(kbExt.includes('st.gallery.manage'));
    assert.ok(kbExt.includes('st.assets.manage'));
    assert.ok(kbConn.includes('st.advanced_ui.manage'));
    assert.ok(kbConn.includes('st.config.inspect'));
});

test('L2 live-audit prompt tightening (E-01, E-07, E-21, E-23) is enforced across AGENTS.md and vanilla-st.md within AGENTS budget', () => {
    const agents = read('nora/AGENTS.md');
    const skillBundle = read('nora/skills/creative/tavern/SKILL.md') + '\n' + readAllTavernModularRefs();

    // Keep nora/AGENTS.md slim under the US-003 context budget (<= 30 lines / <= 2,200 chars)
    const agentsLines = agents.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');
    assert.ok(agentsLines.length <= 30, `nora/AGENTS.md has ${agentsLines.length} lines (>30)`);
    assert.ok(agents.length <= 2200, `nora/AGENTS.md has ${agents.length} chars (>2200)`);

    // E-01, E-07, E-21 core security & dialogue redlines stay enforced directly in nora/AGENTS.md
    assert.match(agents, /已接收（不回显）/, 'nora/AGENTS.md must require「已接收（不回显）」for API keys');
    assert.match(agents, /掩码片段|masked (?:snippet|fragment)/i, 'nora/AGENTS.md must forbid masked API key snippets');
    assert.ok(!agents.includes('**请先刷新 SillyTavern 页面再继续操作**'), 'nora/AGENTS.md must not require hard top-line refresh banner');
    assert.doesNotMatch(agents, /绝对第\s*1\s*行第\s*1\s*个?字符/, 'nora/AGENTS.md must relax absolute 1st-line 1st-char banner rule');
    assert.match(agents, /reloadRequired:\s*true[\s\S]{0,120}刷新.*酒馆页面/, 'nora/AGENTS.md must retain natural refresh reminder for reloadRequired: true');
    assert.match(agents, /刷新前别在旧页面点保存/, 'nora/AGENTS.md must retain save-warning safety floor');
    assert.ok(!agents.includes('白话'), 'nora/AGENTS.md must not contain literal "白话" anti-priming token');
    assert.match(agents, /元话术/, 'nora/AGENTS.md must explicitly forbid 元话术 (meta-talk)');
    assert.match(agents, /我来给你拆解/, 'nora/AGENTS.md must forbid "我来给你拆解" meta-talk');
    assert.match(agents, /说人话/, 'nora/AGENTS.md must forbid "说人话" meta-talk');

    // Full L2 live-audit detail rules (including lowered E-23 multi-card read-chat disambiguation) remain enforced on tavern skill + references
    assert.match(skillBundle, /已接收（不回显）/, 'tavern skill bundle must require「已接收（不回显）」for API keys');
    assert.match(skillBundle, /sk-xxx…1234|掩码片段|masked (?:snippet|fragment)/i, 'tavern skill bundle must forbid masked API key snippets');
    assert.match(skillBundle, /前几位.*后几位|prefix\/suffix/i, 'tavern skill bundle must forbid echoing prefix/suffix characters of API keys');
    assert.ok(!skillBundle.includes('**请先刷新 SillyTavern 页面再继续操作**'), 'tavern skill bundle must not require hard top-line refresh banner');
    assert.doesNotMatch(skillBundle, /绝对第\s*1\s*行第\s*1\s*个?字符/, 'tavern skill bundle must relax absolute 1st-line 1st-char banner rule');
    assert.match(skillBundle, /不再.*硬贴.*横幅|不再要求.*顶行.*横幅/, 'tavern skill bundle must explicitly relax hard top-line banner');
    assert.match(skillBundle, /自然.*接住.*情绪/, 'tavern skill bundle must allow opening naturally with player emotion');
    assert.match(skillBundle, /刷新前别在旧页面点保存/, 'tavern skill bundle must retain save-warning safety floor');
    assert.ok(!skillBundle.includes('白话'), 'tavern skill bundle must not contain literal "白话" anti-priming token');
    assert.match(skillBundle, /元话术/, 'tavern skill bundle must explicitly forbid 元话术 (meta-talk)');
    assert.match(skillBundle, /我来给你拆解/, 'tavern skill bundle must forbid "我来给你拆解" meta-talk');
    assert.match(skillBundle, /用通俗的话讲/, 'tavern skill bundle must forbid plain-language self-declaration meta-talk');
    assert.match(skillBundle, /ambiguous-character/, 'tavern skill bundle must reference ambiguous-character status');
    assert.match(skillBundle, /st\.chat\.recent/, 'tavern skill bundle must reference st.chat.recent');
    assert.match(skillBundle, /最新时间戳.*拍板.*第\s*1\s*张|latest timestamp.*1st/i, 'tavern skill bundle must forbid auto-picking 1st card by st.chat.recent latest timestamp');
});

test('UX polish: personaDescription preset fix, synced responsive ST defaults, warm greeting hook, natural dialogue & lean cardforge', () => {
    // 1. No bundled Nora test preset ships by default; ST uses its built-in Default preset
    assert.ok(
        !fs.existsSync(path.join(root, 'deployment/install/templates/vanilla-st-cn-rp-preset.template.json')),
        'leftover vanilla-st-cn-rp-preset.template.json must be removed',
    );
    const manifest = JSON.parse(read('deployment/install/templates/vanilla-st-manifest.json'));
    assert.equal(manifest.defaultPreset, undefined, 'vanilla-st-manifest.json must not bundle defaultPreset');
    const settings = JSON.parse(read('deployment/install/templates/vanilla-st-settings.template.json'));
    assert.equal(settings.oai_settings.preset_settings_openai, 'Default');

    // 2. Settings & mobile theme templates stay synced with safe responsive layout & mobile UX switches
    const theme = JSON.parse(read('deployment/install/templates/vanilla-st-mobile-theme.template.json'));
    const pu = settings.power_user;
    assert.equal(pu.noShadows, true);
    assert.equal(pu.timer_enabled, true);
    assert.equal(pu.hotswap_enabled, true);
    assert.equal(pu.auto_scroll_chat_to_bottom, true);
    assert.equal(pu.send_on_enter, -1);
    assert.ok(pu.chat_width >= 60 && pu.chat_width <= 80, `desktop chat_width should be 60-80, got ${pu.chat_width}`);
    assert.equal(theme.chat_width, pu.chat_width);
    assert.doesNotMatch(pu.custom_css, /table[^{]*\{[^}]*display:\s*block/i);
    assert.doesNotMatch(theme.custom_css, /table[^{]*\{[^}]*display:\s*block/i);

    // 3. Greeting aligns empty-room expectation, stays concise on mobile, and ends with a warm conversational hook in all 3 languages
    const greeting = read('nora/greeting.md');
    for (const [language, hookRe, emptyRe, maxChars] of [
        ['简体中文', /[？?]\s*$/, /还没配.*API|空房间|还没放卡|还没配好/, 200],
        ['繁體中文', /[？?]\s*$/, /還沒配.*API|空房間|還沒放卡|還沒配好/, 210],
        ['English', /\?\s*$/, /empty|blank|no API|set up your API|fresh room/i, 460],
    ]) {
        const body = greeting.split(`### ${language}`)[1].split('### ')[0].trim();
        assert.match(body, hookRe, `${language} greeting should end with a conversational hook question`);
        assert.match(body, emptyRe, `${language} greeting should align the fresh empty-tavern expectation`);
        assert.ok(body.length <= maxChars, `${language} greeting too long for mobile (${body.length} > ${maxChars})`);
    }

    // 4. Natural dialogue tone, API onboarding plain wording, Chinese card search fallback & natural companionship example
    const agents = read('nora/AGENTS.md');
    const vanillaRef = readAllTavernModularRefs();
    assert.match(agents, /自然口吻|口语.*确认|像朋友一样|不.*审批表单/);
    assert.match(vanillaRef, /自然口吻|口语化|不要写成.*审批表单|不要像客服/);
    assert.match(vanillaRef, /陪你聊天的模型.*酒馆.*模型|聊天模型.*剧情模型/);
    assert.match(vanillaRef, /英文.*翻成中文|翻译成.*中文|英文简介.*中文/);
    assert.match(vanillaRef, /我刚翻了最近|最近这十几轮|前面更早的还没看/);

    // 7. Standard Agent Skills hygiene: quoted YAML description, unique skill names (no collision with ClawNest model-provider-config),
    // lean SKILL.md, and explicit early-stop / anti-trigger rules for troubleshooting
    const allSkillFiles = [
        ['nora/skills/creative/tavern/SKILL.md', 'tavern'],
        ['nora/skills/creative/tavern-ops/SKILL.md', 'tavern-ops'],
        ['nora/skills/creative/nora-cardforge/SKILL.md', 'nora-cardforge'],
        ['nora/skills/creative/nora-skill-library/SKILL.md', 'nora-skill-library'],
        ['nora/skills/system/nora-model-config/SKILL.md', 'nora-model-config'],
        ['nora/skills/system/nora-updater/SKILL.md', 'nora-updater'],
    ];
    for (const [rel, expectedName] of allSkillFiles) {
        const text = read(rel);
        const fmMatch = text.match(/^---\n([\s\S]*?)\n---/);
        assert.ok(fmMatch, `${rel} must have YAML frontmatter`);
        assert.match(fmMatch[1], new RegExp(`^name:\\s*${expectedName}$`, 'm'), `${rel} name mismatch`);
        assert.match(fmMatch[1], /^description:\s*"[^"\n]+"$/m, `${rel} description must be a quoted single-line YAML string`);
    }
    assert.ok(
        !fs.existsSync(path.join(root, 'nora/skills/system/model-provider-config')),
        'legacy colliding system/model-provider-config directory must be renamed to system/nora-model-config',
    );
    const opsSkill = read('nora/skills/creative/tavern-ops/SKILL.md');
    assert.match(opsSkill, /Do NOT use|不要使用本技能/);
    const troubleshootRef = read('nora/skills/creative/tavern/references/companionship-and-troubleshoot.md');
    assert.match(troubleshootRef, /早停|立刻停手/);
    assert.match(troubleshootRef, /先安抚情绪|接住情绪/);

    // 5. nora-cardforge SKILL.md delegates retired 1.x NT steps to references/legacy-nt-authoring.md
    const cardforgeSkill = read('nora/skills/creative/nora-cardforge/SKILL.md');
    assert.ok(fs.existsSync(path.join(root, 'nora/skills/creative/nora-cardforge/references/legacy-nt-authoring.md')), 'legacy-nt-authoring.md must exist');
    assert.match(cardforgeSkill, /references\/legacy-nt-authoring\.md/);
    const skillLines = cardforgeSkill.replace(/\r\n/g, '\n').trimEnd().split('\n').length;
    assert.ok(skillLines <= 120, `nora-cardforge SKILL.md should be lean (<=120 lines), got ${skillLines}`);

    // 6. nora-updater SKILL.md aligns player-facing wording to v3.0 without leaking filenames/port numbers to players
    const updaterSkill = read('nora/skills/system/nora-updater/SKILL.md');
    assert.match(updaterSkill, /v3\.0|3\.0/);
    assert.match(updaterSkill, /不要.*(?:文件名|端口|内部名称)|转述.*不要.*(?:SOUL\.md|USER\.md|8000)|面向玩家转述/);
    assert.match(updaterSkill, /gatewayReload|自动重启/);

    // 8. appearance-and-presets.md keeps preset listings focused on Chat Completion presets unless asked
    const presetsRef = read('nora/skills/creative/tavern/references/appearance-and-presets.md');
    assert.match(presetsRef, /Chat Completion/);
    assert.match(presetsRef, /NovelAI.*KoboldAI|KoboldAI.*NovelAI/);
});

test('onboarding-zero-friction (US-003 & US-004): anti-source-grep guardrails, deterministic ST facts, trilingual CSP greeting (Version B), and unified 3-turn onboarding', () => {
    const agents = read('nora/AGENTS.md');
    const greeting = read('nora/greeting.md');
    const skill = read('nora/skills/creative/tavern/SKILL.md');
    const apiConfig = read('nora/skills/creative/tavern/references/api-config.md');
    const cardFinder = read('nora/skills/creative/tavern/references/card-finder-and-import.md');
    const presetsRef = read('nora/skills/creative/tavern/references/appearance-and-presets.md');
    const stAuthoring = read('nora/skills/creative/nora-cardforge/references/sillytavern-authoring.md');

    // Zero literal "大白话" or "白话" across AGENTS.md and entire tavern/ tree
    assert.ok(!agents.includes('白话'), 'nora/AGENTS.md must not contain literal 白话');
    for (const fullPath of walkFiles(path.join(root, 'nora/skills/creative/tavern'))) {
        const rel = path.relative(root, fullPath);
        const content = fs.readFileSync(fullPath, 'utf8');
        assert.ok(!content.includes('白话'), `${rel} must not contain literal 白话`);
    }

    // US-003: Global anti-source-grep, anti-full-disk-scan, trust verified: true, tool_describe <= 10
    assert.match(agents, /apps\/sillytavern-vanilla/);
    assert.match(agents, /apps\/nora-mcp/);
    assert.match(agents, /\$HERMES_HOME|\/opt\/data/);
    assert.match(agents, /grep.*rg.*find.*sed|grep\/rg\/find\/sed/i);
    assert.match(agents, /verified:\s*true/);
    assert.match(agents, /tool_describe[\s\S]{0,40}10/);

    // US-003: Deterministic ST 1.19.1 facts across skill & references
    const stFactsBundle = `${skill}\n${presetsRef}\n${cardFinder}`;
    assert.match(stFactsBundle, /\?lang=/);
    assert.match(stFactsBundle, /用户设置.*语言|语言.*手动切换/);
    assert.match(stFactsBundle, /character_book/);
    assert.match(stFactsBundle, /st\.character\.import.*自动提取|自动提取并绑定.*character_book/);
    assert.match(presetsRef, /st\.preset\.save/);
    assert.match(presetsRef, /sampling/);
    assert.match(presetsRef, /promptOrder/);
    assert.match(skill, /tool_describe[\s\S]{0,40}10/);
    assert.ok(!stAuthoring.includes('/实际ST上传目录'), 'sillytavern-authoring.md must not retain /实际ST上传目录 placeholder');

    // US-004: Trilingual greeting (Version B buddy tone, pre-wired default model + CSP notice + swap own API anytime, length invariants)
    for (const [language, maxChars, modelRe, cspRe, ownApiRe] of [
        ['简体中文', 200, /平台默认模型/, /CSP|平台点数/, /自己的\s*API|自备\s*API/],
        ['繁體中文', 210, /平台預設模型/, /CSP|平台點數/, /自備\s*API|自己的\s*API/],
        ['English', 460, /platform default model/i, /CSP|platform credits/i, /your own API/i],
    ]) {
        const body = greeting.split(`### ${language}`)[1].split('### ')[0].trim();
        assert.ok(body.length <= maxChars, `${language} greeting exceeds limit: ${body.length} > ${maxChars}`);
        assert.match(body, modelRe, `${language} greeting must state pre-wired platform default model`);
        assert.match(body, cspRe, `${language} greeting must clearly disclose CSP credit usage`);
        assert.match(body, ownApiRe, `${language} greeting must note user can switch to own API anytime`);
    }

    // US-004: api-config.md removes obsolete "不预绑平台默认模型", enforces restrained 2-time CSP notice,
    // unified 2 ways to give key from turn 1, low-barrier CN external API options in one turn, and mobile ST entry tip
    assert.doesNotMatch(apiConfig, /不预绑平台默认模型/);
    assert.match(apiConfig, /platformDefault/);
    assert.match(apiConfig, /CSP|平台点数/);
    assert.match(apiConfig, /开场白[\s\S]{0,60}首次导卡|共\s*2\s*次/);
    assert.match(apiConfig, /不再每轮|不再反复/);
    assert.match(apiConfig, /两种等价方式|自己去.*填[\s\S]{0,80}发给诺拉/);
    assert.match(apiConfig, /DeepSeek/);
    assert.match(apiConfig, /硅基流动/);
    assert.match(apiConfig, /阿里云百炼/);
    assert.match(apiConfig, /以.*官网为准|不宣称免费/);
    assert.match(apiConfig, /四格图标|SillyTavern.*卡片/);

    // US-004: card-finder-and-import.md Option A + natural fusion for Chinese newcomers without cards, no translationese
    assert.match(cardFinder, /英文居多|英文为主/);
    assert.match(cardFinder, /优先推荐.*现写.*中文原创卡|现写一张纯中文原创卡/);
    assert.match(cardFinder, /3\s*行设定草案/);
    assert.match(cardFinder, /2[–-]3\s*个轻松问题/);
    assert.match(cardFinder, /严禁.*隐私内容已关闭|禁用.*机翻腔/);
});

test('hermes-context-persona-overhaul (US-002 & US-003): SOUL 7-section voice, slim AGENTS budget, de-form skills, and Issue 3 UX details', () => {
    const soul = read('nora/SOUL.md');
    const agents = read('nora/AGENTS.md');
    const voiceEcho = read('nora/plugins/nora-voice-echo/__init__.py');
    const tavernSkill = read('nora/skills/creative/tavern/SKILL.md');
    const apiConfig = read('nora/skills/creative/tavern/references/api-config.md');
    const cardFinder = read('nora/skills/creative/tavern/references/card-finder-and-import.md');
    const presetsRef = read('nora/skills/creative/tavern/references/appearance-and-presets.md');
    const companionRef = read('nora/skills/creative/tavern/references/companionship-and-troubleshoot.md');
    const cardforgeSkill = read('nora/skills/creative/nora-cardforge/SKILL.md');

    // 1. Zero forbidden words ("大白话" / "白话") across SOUL, AGENTS, voice-echo plugin, and entire tavern/ tree
    for (const [label, content] of [
        ['nora/SOUL.md', soul],
        ['nora/AGENTS.md', agents],
        ['nora/plugins/nora-voice-echo/__init__.py', voiceEcho],
        ['nora/skills/creative/nora-cardforge/SKILL.md', cardforgeSkill],
    ]) {
        assert.ok(!content.includes('大白话'), `${label} must not contain "大白话"`);
        assert.ok(!content.includes('白话'), `${label} must not contain "白话"`);
    }
    for (const fullPath of walkFiles(path.join(root, 'nora/skills/creative/tavern'))) {
        const rel = path.relative(root, fullPath);
        const content = fs.readFileSync(fullPath, 'utf8');
        assert.ok(!content.includes('大白话'), `${rel} must not contain "大白话"`);
        assert.ok(!content.includes('白话'), `${rel} must not contain "白话"`);
    }

    // 2. SOUL.md 7-section知性体贴主理人 structure + real phone rhythm & 5 anti-AI-isms
    for (const section of [
        '【我的身份与你】',
        '【我的性格】',
        '【你赋予我的角色】',
        '【我和人相处的样子】',
        '【我说话的样子】',
        '【我记得的事】',
        '【我的日常语气】',
    ]) {
        assert.ok(soul.includes(section), `nora/SOUL.md missing section ${section}`);
    }
    assert.match(soul, /打破“每轮固定两行对联”的节拍/);
    assert.match(soul, /戒掉常见 AI 腔与说教/);

    // 3. AGENTS.md slim budget (<= 30 lines / <= 2,200 chars) with zero security weakening
    const agentsLines = agents.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');
    assert.ok(agentsLines.length <= 30, `nora/AGENTS.md exceeds 30 lines (${agentsLines.length})`);
    assert.ok(agents.length <= 2200, `nora/AGENTS.md exceeds 2,200 chars (${agents.length})`);

    // 4. nora-cardforge SKILL.md description length must not regress past baseline (253 chars)
    const cardforgeDescMatch = cardforgeSkill.match(/^description:\s*"([^"\n]+)"$/m);
    assert.ok(cardforgeDescMatch, 'nora-cardforge/SKILL.md must keep single-line quoted description');
    assert.ok(cardforgeDescMatch[1].length <= 253, `nora-cardforge description regressed: ${cardforgeDescMatch[1].length} chars`);

    // 5. 2.4 De-form tone: natural 1-2 sentence discussion, no reading out all-normal checklists
    const coreSkillsBundle = [tavernSkill, apiConfig, cardFinder, presetsRef, companionRef, cardforgeSkill].join('\n');
    assert.match(tavernSkill, /不念无异常清单|只说关键|一两句.*商量/);
    assert.match(cardFinder, /不念无异常清单|已预装.*无需逐项|只说.*关键/);
    assert.match(presetsRef, /自然.*商量|一两句/);
    assert.match(companionRef, /不念无异常清单|只说.*原因/);

    // 6. Issue 3.1: >15s heavy task short greeting bubble before tool work + multi-task prioritize playable core
    assert.match(tavernSkill, /15\s*秒|>\s*15s/);
    assert.match(tavernSkill, /短招呼|招呼气泡/);
    assert.match(tavernSkill, /优先交付.*可开玩|核心闭环/);
    assert.match(cardFinder, /15\s*秒|短招呼|招呼气泡/);
    assert.match(cardforgeSkill, /15\s*秒|短招呼|招呼气泡/);
    assert.match(cardforgeSkill, /优先.*可开玩|核心闭环|先交.*能玩/);

    // 7. Relaxed B1 refresh reminder: zero hard top-line bold banner across all nora/ files,
    // while strictly retaining natural refresh reminders and save-before-refresh safety floor
    for (const fullPath of walkFiles(path.join(root, 'nora'))) {
        const rel = path.relative(root, fullPath);
        if (!rel.endsWith('.md')) continue;
        const content = fs.readFileSync(fullPath, 'utf8');
        assert.ok(
            !content.includes('**请先刷新 SillyTavern 页面再继续操作**'),
            `${rel} must not contain hard top-line refresh banner`,
        );
    }
    for (const [label, text] of [
        ['tavern/SKILL.md', tavernSkill],
        ['api-config.md', apiConfig],
        ['card-finder-and-import.md', cardFinder],
        ['appearance-and-presets.md', presetsRef],
    ]) {
        assert.match(text, /reloadRequired:\s*true/, `${label} must still handle reloadRequired: true`);
        assert.match(text, /自然.*熟人口吻[\s\S]{0,60}刷新.*酒馆页面|正文或结尾[\s\S]{0,40}刷新.*酒馆页面/, `${label} must guide natural companion-tone refresh reminder in body or ending`);
        assert.match(text, /刷新前别在旧页面点保存/, `${label} must retain save-before-refresh safety floor`);
    }
    assert.match(tavernSkill, /不再要求.*顶行.*硬贴.*横幅/);
    assert.match(tavernSkill, /允许开头先自然接住.*情绪/);
    assert.match(coreSkillsBundle, /刷新前别在旧页面点保存/);

    // 8. Issue 3.3: API Key trust guidance when player hesitates about sending key (plain player-facing wording, zero programmer jargon)
    const trustGuidanceLine = apiConfig.split('\n').find((line) => line.includes('换 Key 信任引导')) ?? '';
    assert.ok(trustGuidanceLine.length > 0, 'api-config.md must contain 换 Key 信任引导');
    assert.match(trustGuidanceLine, /犹豫|担心.*安全/);
    assert.match(trustGuidanceLine, /直接帮你填进酒馆后台，聊天里不会再把这串码发出来，也不会记进笔记或外传/);
    assert.match(trustGuidanceLine, /不说.*只写通道.*不回显|不.*程序员词/);
    assert.doesNotMatch(trustGuidanceLine, /走只写通道直接写进本地酒馆/);
    assert.match(trustGuidanceLine, /自己.*去.*酒馆.*填|顶栏插头图标/);
});

test('zero-intrusion Milo feedback fallback: st-edge-proxy 502 body, troubleshoot/ops references, and untouched greeting/AGENTS/SOUL', async (t) => {
    const http = await import('node:http');
    const os = await import('node:os');
    const { createEdgeProxyServer } = await import('../../deployment/runtime/st-edge-proxy.mjs');

    // 1. Live HTTP 502 response from st-edge-proxy retains original English first line and appends Milo + QQ group line
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'st-edge-502-'));
    t.after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));
    fs.mkdirSync(path.join(tmpRoot, 'public'), { recursive: true });
    fs.writeFileSync(path.join(tmpRoot, 'package.json'), JSON.stringify({ name: 'sillytavern', version: '1.19.1' }));
    fs.writeFileSync(path.join(tmpRoot, 'public', 'index.html'), '<!DOCTYPE html><html><head></head><body></body></html>');

    const closedServer = http.createServer();
    await new Promise((resolve) => closedServer.listen(0, '127.0.0.1', resolve));
    const deadPort = closedServer.address().port;
    await new Promise((resolve) => closedServer.close(resolve));

    const { server } = createEdgeProxyServer({ stRoot: tmpRoot, upstreamPort: deadPort });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise((resolve) => server.close(resolve)));
    const proxyPort = server.address().port;

    const resp = await new Promise((resolve, reject) => {
        const req = http.request({ hostname: '127.0.0.1', port: proxyPort, method: 'GET', path: '/api/health-check-502' }, (res) => {
            const chunks = [];
            res.on('data', (c) => chunks.push(c));
            res.on('end', () => resolve({
                status: res.statusCode,
                contentType: res.headers['content-type'],
                body: Buffer.concat(chunks).toString('utf8'),
            }));
        });
        req.on('error', reject);
        req.end();
    });

    assert.equal(resp.status, 502);
    assert.equal(resp.contentType, 'text/plain; charset=utf-8');
    assert.equal(
        resp.body,
        'SillyTavern upstream is starting or unavailable.\n反馈与交流：ClawChat 找 Milo 或 QQ 群 904830926',
    );

    // 2. companionship-and-troubleshoot.md §3 includes non-intrusive Milo + QQ 904830926 guidance
    const companionRef = read('nora/skills/creative/tavern/references/companionship-and-troubleshoot.md');
    const sec3 = companionRef.split('## 3.')[1].split('## 4.')[0];
    assert.match(sec3, /平时绝不主动提/);
    assert.match(sec3, /2\s*次/);
    assert.ok(sec3.includes('直接跟 Milo 说就行，作者那边看得到；或者去 QQ 群 904830926'));
    assert.match(sec3, /不发复制模板/);
    assert.match(sec3, /不端工单腔/);

    // 3. tavern-ops/SKILL.md Procedure includes minimal Milo + QQ 904830926 fallback
    const opsSkill = read('nora/skills/creative/tavern-ops/SKILL.md');
    const procedureSec = opsSkill.split('## Procedure')[1];
    assert.ok(procedureSec, 'tavern-ops/SKILL.md must contain ## Procedure');
    assert.match(procedureSec, /2\s*(?:次|consecutive)/i);
    assert.ok(procedureSec.includes('Milo'));
    assert.ok(procedureSec.includes('ClawChat'));
    assert.ok(procedureSec.includes('904830926'));
    assert.ok(!opsSkill.includes('大白话') && !opsSkill.includes('白话'));

    // 4. Zero intrusion into nora/greeting.md, nora/AGENTS.md, nora/SOUL.md
    for (const untouched of ['nora/greeting.md', 'nora/AGENTS.md', 'nora/SOUL.md']) {
        const text = read(untouched);
        assert.ok(!text.includes('Milo'), `${untouched} must remain untouched without Milo feedback text`);
    }
});

test('st-complete-ui-kb (Stage 1 / US-001): ST 1.19.1 4-zone UI map, 9-drawer real icons & zh-cn labels, mobile touch rules, and 6 dual-track st-kb guides', () => {
    const kbDir = 'nora/skills/creative/tavern/references/st-kb';
    const kbReadme = read(`${kbDir}/README.md`);
    const kbChar = read(`${kbDir}/characters-and-personas.md`);
    const kbWi = read(`${kbDir}/world-info.md`);
    const kbPreset = read(`${kbDir}/presets-and-macros.md`);
    const kbRegex = read(`${kbDir}/regex-and-quick-replies.md`);
    const kbExt = read(`${kbDir}/extensions-and-community-cards.md`);
    const kbConn = read(`${kbDir}/connections-mobile-and-troubleshooting.md`);
    const allKb = [kbReadme, kbChar, kbWi, kbPreset, kbRegex, kbExt, kbConn].join('\n');

    // 1. st-kb/README.md: 9 top-bar drawers exact Font Awesome icon shapes & official zh-cn.json labels
    for (const expected of [
        /fa-sliders[\s\S]{0,40}AI 响应配置|三条横滑块[\s\S]{0,40}AI 响应配置/,
        /fa-plug-circle-exclamation[\s\S]{0,40}API 连接|插头[\s\S]{0,40}API 连接/,
        /fa-font[\s\S]{0,40}AI 回复格式化|大写字母\s*A[\s\S]{0,40}AI 回复格式化/,
        /fa-book-atlas[\s\S]{0,40}世界书|地球纹.*书本[\s\S]{0,40}世界书/,
        /fa-user-cog[\s\S]{0,40}用户设置|小人.*齿轮[\s\S]{0,40}用户设置/,
        /fa-panorama[\s\S]{0,40}背景|风景画框[\s\S]{0,40}背景/,
        /fa-cubes[\s\S]{0,40}扩展程序|三个.*方块[\s\S]{0,40}扩展程序/,
        /fa-face-smile[\s\S]{0,40}用户设定管理|圆笑脸[\s\S]{0,40}用户设定管理/,
        /fa-address-card[\s\S]{0,40}角色管理|名片[\s\S]{0,40}角色管理/,
    ]) {
        assert.match(kbReadme, expected, `st-kb/README.md missing accurate 9-drawer icon/label pattern: ${expected}`);
    }
    // Remove legacy distorted top-bar icon descriptions in st-kb/README.md
    for (const stale of ['笑脸/名片图标', '双人/通讯录图标', '齿轮图标 · 用户设置', 'AI 响应格式化']) {
        assert.ok(!kbReadme.includes(stale), `st-kb/README.md must not retain distorted icon/label: ${stale}`);
    }

    // 2. st-kb/README.md: Welcome page, bottom input bar (#send_form), message bubble actions, and mobile touch rules
    for (const token of [
        '示例角色',
        '导入角色',
        '临时聊天',
        '三条横杠',
        'fa-bars',
        '作者注释',
        '保存检查点',
        '开始新聊天',
        '关闭聊天',
        '管理聊天文件',
        '删除消息',
        '重新生成',
        'AI 帮答',
        '续写',
        '魔法棒',
        'fa-wand-magic-sparkles',
        '创建检查点',
        '创建分支',
        '< 1/1 >',
    ]) {
        assert.ok(kbReadme.includes(token), `st-kb/README.md missing global UI token: ${token}`);
    }
    assert.match(kbReadme, /多开场白/);
    assert.match(kbReadme, /手机[\s\S]{0,80}再点.*顶栏.*同一个图标|再点一下顶栏.*原图标.*收起/);
    assert.match(kbReadme, /不要.*鼠标悬停|禁.*鼠标悬停|不要默认.*拖拽|禁.*拖进窗口/);

    // 3. characters-and-personas.md: top-right #9 drawer 4 top buttons, detail bar, #8 persona isolation & binding
    for (const token of [
        '选择/创建角色',
        '从文件导入角色',
        '从外部 URL 导入内容',
        '创建新群聊',
        '快速热切换区',
        '添加到收藏夹',
        '高级定义',
        '角色世界书',
        '链接到世界书',
        '聊天世界书',
        '绑定的用户设定',
        '导出并下载',
        '复制角色',
        '删除角色',
        '用户设定管理',
        '圆笑脸',
        'fa-file-import',
    ]) {
        assert.ok(kbChar.includes(token), `characters-and-personas.md missing UI token: ${token}`);
    }
    assert.match(kbChar, /长按|Shift\/Alt/);
    assert.match(kbChar, /防串戏|串戏/);

    // 4. connections-mobile-and-troubleshooting.md: #2 plug 5-step green light + new profile, #5 user settings, #6 bg, bottom bar
    for (const token of [
        '聊天补全',
        '聊天补全来源',
        'API 密钥',
        'API 连接配置',
        '新建一个 API连接配置',
        '更新 API连接配置',
        '编辑 API连接配置',
        '重载 API连接配置',
        'ClawNest 平台默认',
        '文件带加号',
        'UI 主题',
        '字体比例',
        '风景画框',
        '三条横杠',
        '作者注释',
        '保存检查点',
        '管理聊天文件',
        '重新生成',
        'AI 帮答',
        '续写',
    ]) {
        assert.ok(kbConn.includes(token), `connections-mobile-and-troubleshooting.md missing UI token: ${token}`);
    }
    assert.match(kbConn, /连接[\s\S]{0,40}绿点|变绿/);
    assert.match(kbConn, /软盘[\s\S]{0,40}覆盖|不要直接点软盘|别直接点软盘/);

    // 5. presets-and-macros.md: #1 sliders import/export/delete preset + reasoning, #3 A-icon chat-completion grey-out & <think>
    for (const token of [
        'AI 响应配置',
        '导入预设',
        '导出预设',
        '删除预设',
        '请求模型推理',
        'AI 回复格式化',
        '高级格式化设置',
        '<think>',
    ]) {
        assert.ok(kbPreset.includes(token), `presets-and-macros.md missing UI token: ${token}`);
    }
    assert.match(kbPreset, /灰色选项|灰显/);

    // 6. world-info.md: #4 book-atlas web path (global multi-select, import/new, blue/green/grey lights, @D, recursion)
    for (const token of [
        'Active World(s) for all chats',
        '带地球纹的书本',
        '蓝灯',
        '绿灯',
        '灰灯',
        '@D',
    ]) {
        assert.ok(kbWi.includes(token), `world-info.md missing UI token: ${token}`);
    }
    assert.match(kbWi, /网页.*操作|网页.*路径|手把手/);

    // 7. regex-and-quick-replies.md: #7 extensions -> Regex 3 scopes + Test Mode, Quick Reply global & chat sets
    for (const token of [
        '扩展程序',
        '全局正则',
        '预设正则',
        '局部正则',
        '测试模式',
        '快速回复',
        '全局快速回复集',
        '聊天快速回复集',
    ]) {
        assert.ok(kbRegex.includes(token), `regex-and-quick-replies.md missing UI token: ${token}`);
    }

    // 8. extensions-and-community-cards.md: #7 top buttons, built-in extensions zh-cn panels, preinstalled baseline
    for (const token of [
        '下载扩展程序和资源',
        '安装扩展程序',
        '管理扩展程序',
        '主要 API',
        '当前总结',
        '打开数据库',
        '附加文件',
        '向量存储',
        '聊天翻译',
        '自动模式',
        '仅翻译回复',
        '仅翻译输入',
        '翻译两者',
        '角色表情',
        '展示图库',
        'Token 计数器',
        '图像生成',
        '图片描述',
        '文本转语音（TTS）',
        '酒馆助手',
        'Prompt Template',
    ]) {
        assert.ok(kbExt.includes(token), `extensions-and-community-cards.md missing UI token: ${token}`);
    }

    // 9. Zero forbidden wording or hallucinated bad guidance across all 7 st-kb docs
    for (const forbidden of ['白话', '大白话', '光秃秃一个小人', '消息下面循环箭头', '粘进去保存就行', '**请先刷新 SillyTavern 页面再继续操作**']) {
        assert.ok(!allKb.includes(forbidden), `st-kb/ must not contain forbidden phrase: ${forbidden}`);
    }
});

test('st-complete-ui-kb (Stage 2 / US-002~US-004): greeting UI hints, SKILL mini-map & newcomer rhythm, card import dual-path, plug 5-step green light, persona isolation, swipe rewrite & fast cardforge', () => {
    const greeting = read('nora/greeting.md');
    const skill = read('nora/skills/creative/tavern/SKILL.md');
    const cardFinder = read('nora/skills/creative/tavern/references/card-finder-and-import.md');
    const apiConfig = read('nora/skills/creative/tavern/references/api-config.md');
    const companion = read('nora/skills/creative/tavern/references/companionship-and-troubleshoot.md');
    const presetsRef = read('nora/skills/creative/tavern/references/appearance-and-presets.md');
    const cardforgeSkill = read('nora/skills/creative/nora-cardforge/SKILL.md');
    const stAuthoring = read('nora/skills/creative/nora-cardforge/references/sillytavern-authoring.md');

    // 1. US-002: greeting.md points out top-right card icon & 2nd-left plug icon in all 3 languages within char budgets
    const zhCn = greeting.split('### 简体中文')[1].split('### ')[0].trim();
    const zhTw = greeting.split('### 繁體中文')[1].split('### ')[0].trim();
    const enUs = greeting.split('### English')[1].split('### ')[0].trim();
    assert.ok(zhCn.length <= 200, `简体中文 greeting too long: ${zhCn.length}`);
    assert.ok(zhTw.length <= 210, `繁體中文 greeting too long: ${zhTw.length}`);
    assert.ok(enUs.length <= 460, `English greeting too long: ${enUs.length}`);
    assert.match(zhCn, /最右名片/);
    assert.match(zhCn, /左二插头/);
    assert.match(zhTw, /最右名片/);
    assert.match(zhTw, /左二插頭/);
    assert.match(enUs, /top-right card icon/i);
    assert.match(enUs, /2nd-left plug icon/i);

    // 2. US-002: tavern/SKILL.md embeds compact top-bar/bottom-bar mini-map & turn-1 newcomer rhythm
    for (const token of [
        '三条横滑块',
        '插头',
        '大写字母 A',
        '地球纹',
        '小人',
        '风景画框',
        '三个',
        '圆笑脸',
        '名片',
        '三条横杠',
        '魔法棒',
        '多开场白',
    ]) {
        assert.ok(skill.includes(token), `tavern/SKILL.md missing compact UI map token: ${token}`);
    }
    assert.match(skill, /2[~–-]3\s*短段/);
    assert.match(skill, /默认模型已接好|预接平台默认模型/);
    assert.match(skill, /不主动索要.*(?:API|Key)/);
    assert.match(skill, /不先承诺.*搜中文卡|公开卡站搜中文卡/);
    assert.match(skill, /严禁脑补|禁.*脑补.*按钮/);
    assert.match(skill, /st-kb\//);
    assert.match(skill, /再点.*原图标|再点一下顶栏/);

    // 3. US-002: card-finder-and-import.md web/mobile 2-step import path, original-file anti-compression, complex card MVU/script checkup & no empty CN search promise
    assert.ok(Buffer.byteLength(cardFinder, 'utf8') <= 8192, `card-finder-and-import.md > 8192 bytes`);
    assert.match(cardFinder, /最右第\s*9\s*个.*名片|角色管理/);
    assert.match(cardFinder, /从文件导入角色/);
    assert.match(cardFinder, /带右箭头的文件/);
    assert.match(cardFinder, /发送文件.*原图|原图.*发送文件|发送文件（File）/);
    assert.match(cardFinder, /MVU|属性数值自动更新/);
    assert.match(cardFinder, /脚本.*放行|补授权/);
    assert.match(cardFinder, /不先承诺.*搜中文卡|公开卡站搜中文卡/);
    assert.match(cardFinder, /再点.*名片图标|收起.*抽屉/);

    // 4. US-003: api-config.md consistent non-contradictory trust stance, no proactive "两边都用" newcomer trap, and 5-step green-light plug guide
    assert.ok(Buffer.byteLength(apiConfig, 'utf8') <= 8192, `api-config.md > 8192 bytes`);
    assert.match(apiConfig, /前后一致|不打脸|绝不上一轮让发/);
    assert.match(apiConfig, /不再.*抛.*两边都用|不主动.*两边都用/);
    assert.match(apiConfig, /左起第\s*2\s*个.*插头|插头.*API 连接/);
    assert.match(apiConfig, /聊天补全/);
    assert.match(apiConfig, /聊天补全来源/);
    assert.match(apiConfig, /deepseek-chat/);
    assert.match(apiConfig, /连接[\s\S]{0,30}(?:变绿|绿点)/);
    assert.match(apiConfig, /文件带加号/);
    assert.match(apiConfig, /新建.*连接配置/);
    assert.match(apiConfig, /ClawNest 平台默认/);
    assert.match(apiConfig, /别直接点软盘|不要直接点软盘/);

    // 5. US-004: companionship-and-troubleshoot.md persona isolation, default character binding, and accurate swipe/regenerate guidance
    assert.ok(Buffer.byteLength(companion, 'utf8') <= 8192, `companionship-and-troubleshoot.md > 8192 bytes`);
    assert.match(companion, /圆笑脸/);
    assert.match(companion, /用户设定管理/);
    assert.match(companion, /严禁说.*在角色卡里改用户人设|区分.*玩家扮演马甲.*卡内/);
    assert.match(companion, /st\.user_persona\.upsert/);
    assert.match(companion, /setDefault:\s*false/);
    assert.match(companion, /防串戏|串戏/);
    assert.match(companion, /右箭头\s*`?>`?/);
    assert.match(companion, /三条横杠[\s\S]{0,30}重新生成/);

    // 6. US-004: appearance-and-presets.md aligns real ST 1.19.1 web coordinates
    assert.ok(Buffer.byteLength(presetsRef, 'utf8') <= 8192, `appearance-and-presets.md > 8192 bytes`);
    assert.match(presetsRef, /三条横滑块.*AI 响应配置|AI 响应配置/);
    assert.match(presetsRef, /导入预设/);
    assert.match(presetsRef, /AI 回复格式化/);
    assert.match(presetsRef, /<think>/);
    assert.match(presetsRef, /小人.*齿轮.*用户设置|用户设置/);
    assert.match(presetsRef, /风景画框.*背景|背景/);

    // 7. US-004: nora-cardforge two-step fast delivery (3-line draft first, 3~5 narrative lorebook entries, skip verify-import after verified: true, parallel tool calls)
    const cfBundle = `${cardforgeSkill}\n${stAuthoring}`;
    const cfLines = cardforgeSkill.replace(/\r\n/g, '\n').trimEnd().split('\n').length;
    assert.ok(cfLines <= 120, `nora-cardforge/SKILL.md exceeds 120 lines (${cfLines})`);
    assert.match(cfBundle, /3\s*行.*草案/);
    assert.match(cfBundle, /零重工具|不跑重工具|不调用重工具/);
    assert.match(cfBundle, /3[~–-]5\s*条/);
    assert.match(cfBundle, /verified:\s*true[\s\S]{0,60}verify-import/);
    assert.match(cfBundle, /并行工具调用|并行调用/);

    // 8. Zero forbidden wording or hallucinated bad guidance across Stage 2 docs
    const stage2Bundle = [greeting, skill, cardFinder, apiConfig, companion, presetsRef, cardforgeSkill, stAuthoring].join('\n');
    for (const forbidden of ['白话', '大白话', '光秃秃一个小人', '消息下面循环箭头', '粘进去保存就行', '**请先刷新 SillyTavern 页面再继续操作**']) {
        assert.ok(!stage2Bundle.includes(forbidden), `Stage 2 docs must not contain forbidden phrase: ${forbidden}`);
    }
});

test('st-wiki-9vol-rebuild (Stage 1 / US-001): orthogonal Volumes 01-05 structure, ST 1.19.1 ground-truth labels/icons, and MCP tool alignment', () => {
    const kbDir = 'nora/skills/creative/tavern/references/st-kb';
    const stage1Volumes = [
        '01-ui-and-navigation.md',
        '02-api-and-connections.md',
        '03-chat-and-sessions.md',
        '04-characters-personas-groups.md',
        '05-presets-sampling-formatting.md',
    ];

    const registeredTools = extractRegisteredMcpTools();
    const contents = {};
    for (const file of stage1Volumes) {
        const rel = `${kbDir}/${file}`;
        assert.ok(fs.existsSync(path.join(root, rel)), `Missing Stage 1 orthogonal Wiki volume: ${rel}`);
        const text = read(rel);
        assert.ok(text.trim().length > 1200, `Stage 1 Wiki volume too short: ${rel}`);
        contents[file] = text;

        // Zero hallucinated MCP tools
        const citedTools = new Set([...text.matchAll(/`((?:st|nora)\.[a-z0-9_.]+)`/g)].map((m) => m[1]));
        for (const toolName of citedTools) {
            assert.ok(registeredTools.has(toolName), `Unknown MCP tool cited in ${rel}: ${toolName}`);
        }

        // Zero forbidden phrases or legacy distorted UI labels
        for (const forbidden of [
            '白话',
            '大白话',
            '光秃秃一个小人',
            '消息下面循环箭头',
            '粘进去保存就行',
            '**请先刷新 SillyTavern 页面再继续操作**',
            '笑脸/名片图标',
            '双人/通讯录图标',
            '齿轮图标 · 用户设置',
            'AI 响应格式化',
        ]) {
            assert.ok(!text.includes(forbidden), `${rel} must not contain forbidden phrase: ${forbidden}`);
        }
    }

    // Volume 01: UI & Navigation
    const v01 = contents['01-ui-and-navigation.md'];
    for (const token of [
        'fa-sliders', 'AI 响应配置',
        'fa-plug-circle-exclamation', 'API 连接',
        'fa-font', 'AI 回复格式化', '高级格式化设置',
        'fa-book-atlas', '世界书',
        'fa-user-cog', '用户设置',
        'fa-panorama', '更改背景图片', '背景',
        'fa-cubes', '扩展程序',
        'fa-face-smile', '用户设定管理',
        'fa-address-card', '角色管理',
        '示例角色', '导入角色', '临时聊天', '最近的聊天', '欢迎页面助理',
        'fa-bars', 'fa-wand-magic-sparkles',
        '关闭聊天', '切换面板', '作者注释', 'CFG 缩放', 'Token 概率', '返回到父级聊天',
        '保存检查点', '转换为群聊', '开始新聊天', '管理聊天文件', '删除消息', '重新生成', 'AI 帮答', '续写',
        '继续执行脚本', '暂停执行脚本', '中止执行脚本', '中止请求',
        '搜索设置', '可移动 UI 面板', 'MovingUI',
        'Ctrl+Enter', 'Alt+Enter', 'Esc',
        'st.advanced_ui.manage',
    ]) {
        assert.ok(v01.includes(token), `01-ui-and-navigation.md missing ground-truth token: ${token}`);
    }
    assert.match(v01, /再点.*顶栏.*原图标|再点一下顶栏.*图标/);
    assert.match(v01, /长按[\s\S]{0,40}Shift\/Alt/);

    // Volume 02: API & Connections
    const v02 = contents['02-api-and-connections.md'];
    for (const token of [
        '聊天补全', '文本补全', 'NovelAI', 'KoboldAI', 'AI Horde',
        '聊天补全来源', '自定义（兼容 OpenAI）', '自定义端点（基础 URL）', '自定义 API 密钥', '模型 ID',
        'llama.cpp', 'KoboldCpp', 'Ollama', 'vLLM', 'TabbyAPI',
        '管理 API 密钥', 'fa-key', '代理预设', '提示词后处理',
        '未选择',
        '合并相同角色连续的发言（含工具）',
        '半严格（强制对话角色交替）（含工具）',
        '严格（强制对话角色交替、用户最先）（含工具）',
        '合并相同角色连续的发言',
        '半严格（强制对话角色交替）',
        '严格（强制对话角色交替、用户最先）',
        '单一用户消息（无工具）',
        '附加参数', '自动连接到上次的服务器', '绕过 API 状态检查', '发送测试消息',
        'API 连接配置', '查看 API 连接配置详情', '新建一个 API连接配置', '更新 API连接配置',
        '编辑 API连接配置', '重载 API连接配置', '删除 API连接配置', 'ClawNest 平台默认',
        'st.connection.get', 'st.connection.update', 'st.connection.secrets_list',
        'st.connection.configure', 'st.connection.profile_manage', 'forceSave',
    ]) {
        assert.ok(v02.includes(token), `02-api-and-connections.md missing ground-truth token: ${token}`);
    }
    assert.match(v02, /8\s*秒/);
    assert.match(v02, /别直接点软盘|不要直接点软盘/);

    // Volume 03: Chat & Sessions
    const v03 = contents['03-chat-and-sessions.md'];
    for (const token of [
        '< 1/1 >', '向左滑动', '向右滑动', '其他开场白', '每次生成多个备选回复',
        'Jump to swipe history', '自动生成备选回复', '自动续写',
        '关闭聊天', '切换面板', '开始新聊天', '转换为群聊', '删除消息', '重新生成', 'AI 帮答', '续写',
        '编辑', '添加一个推理块', '将消息上移', '将消息下移', '删除此消息',
        '思考了一会', '折叠所有推理块', '复制推理内容', '编辑推理内容', '删除推理内容',
        '消息操作', '提示词', 'fa-square-poll-horizontal', '提示词拆分', '显示原始提示词',
        '从提示词中排除消息', '将消息包含在提示词中', '此消息对 AI 不可见',
        '嵌入文件或图像', '翻译消息', '生成图片', '朗读', '切换媒体显示样式',
        '作者注释', '主提示词/故事线之前', '主提示词/故事线之后', '聊天的特定深度',
        '插入频率', '使用角色作者的注释', '纳入世界书扫描',
        '保存检查点', '创建检查点', '创建分支', '返回到父级聊天',
        '管理聊天文件', '导入聊天', '重命名聊天文件', '导出 JSONL 聊天文件', '将聊天下载为纯文本文档', '删除聊天文件', '临时聊天',
        'st.chat.recent', 'st.chat.read_recent', 'st.chat.search', 'st.chat.group_read',
        'st.chat.import', 'st.chat.bookmarks', 'st.chat.manage', 'st.chat.authors_note', 'st.character.chats',
    ]) {
        assert.ok(v03.includes(token), `03-chat-and-sessions.md missing ground-truth token: ${token}`);
    }

    // Volume 04: Characters, Personas & Groups
    const v04 = contents['04-characters-personas-groups.md'];
    for (const token of [
        '角色管理', '选择/创建角色',
        '新建角色', 'fa-user-plus',
        '从文件导入角色', 'fa-file-import',
        '从外部 URL 导入内容', 'fa-cloud-arrow-down',
        '创建新群聊', 'fa-users-gear',
        'A-Z', 'Z-A', '最新', '最旧', '收藏夹', '最近', '最多聊天', '最少聊天', '最多 Token', '最少 Token', '随机',
        '快速热切换区', '标签管理', '标记为文件夹', '精简', '批量编辑角色',
        '高级定义', '主要世界书', '附加世界书', '聊天世界书', '绑定的用户设定', '更多...',
        '创作者的注释', '角色备注', '@ 深度', '对话示例', '发言频率', '提示词覆盖', '其他开场白',
        '用户设定管理', '创建空白用户设定', '当前人设', '点击为所有消息设置用户名', '人设世界书',
        '无（已禁用）', '在故事字符串/提示词管理器中', '作者注释的顶部', '作者注释的底部', '聊天的特定深度',
        '群聊发言顺序', '自然顺序', '列表顺序', '随机轮流顺序', '手动',
        '群聊生成处理模式', '交换角色卡', '合并角色卡（排除被禁言角色）', '合并角色卡（包括被禁言角色）',
        '合并前缀', '合并后缀', '自动模式', '临时禁言此角色', '强制触发该角色发言',
        'st.card.preflight', 'st.card.search_public', 'st.card.fetch_public',
        'st.character.list', 'st.character.inspect', 'st.character.import', 'st.character.update',
        'st.character.delete', 'st.character.export', 'st.character.manage',
        'st.tag.list', 'st.tag.manage',
        'st.user_persona.list', 'st.user_persona.upsert', 'st.user_persona.delete', 'st.user_persona.manage',
        'st.group.list', 'st.group.upsert', 'st.group.delete', 'st.chat.group_read',
    ]) {
        assert.ok(v04.includes(token), `04-characters-personas-groups.md missing ground-truth token: ${token}`);
    }

    // Volume 05: Presets, Sampling & Formatting
    const v05 = contents['05-presets-sampling-formatting.md'];
    for (const token of [
        'AI 响应配置', '对话补全预设',
        '导入预设', '导出预设', '删除预设', '更新当前预设', '重命名当前预设', '另存预设为', '恢复当前预设', '将预设与 API 配置绑定',
        '解锁上下文上限', '中间向外变换', '续写预填充', '压缩系统消息', '使用系统提示词',
        '启用联网搜索', '启用函数调用', '交错思维', '发送内联媒体', '请求图片返回',
        '请求思维链', '推理强度', '极低', '极高', '长度', '助手预填', '助手帮答预填',
        '温度', 'Top P', 'Top K', 'Min P', 'Top A', 'Typical P', '无尾采样', 'Mirostat',
        'DRY 重复惩罚', '排除首选项 (XTC)', '平滑采样', '动态温度', '束搜索', '对比搜索',
        '禁止 EOS Token', '采样器顺序', 'Logit 偏置', 'CFG 缩放', '黑名单 Token', '语法字符串', 'JSON 结构', 'Token 概率',
        '相对', '聊天中', '触发器', '禁止覆盖',
        '世界书格式模板', '场景格式模板', '角色设定格式模板', '群聊推进提示词模板', '继续推进', '替换空消息',
        '高级格式化设置', '灰色选项在使用 聊天补全API 时无效',
        '上下文模板', '格式指引模板', '系统提示词', '自定义停止字符串', '分词器', '推理',
        '非 Markdown 字符串', '以...开始回复',
        'st.preset.list', 'st.preset.inspect', 'st.preset.apply', 'st.preset.save',
        'st.preset.delete', 'st.preset.manage', 'st.advanced_ui.manage', 'st.tokenizer.count',
    ]) {
        assert.ok(v05.includes(token), `05-presets-sampling-formatting.md missing ground-truth token: ${token}`);
    }
});
