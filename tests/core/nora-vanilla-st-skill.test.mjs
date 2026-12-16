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
    assert.match(agents, /\*\*请先刷新 SillyTavern 页面再继续操作\*\*/);
    assert.match(agents, /st\.chat\.read_recent/);
    assert.match(agents, /st\.chat\.search/);
    assert.match(agents, /returnedRange|未读范围/);
    assert.match(agents, /USER\.md/);
    assert.match(agents, /MEMORY\.md/);
    assert.match(agents, /nora\.persona\.update_soul/);
    assert.match(agents, /nora\.persona\.read_soul/);
    assert.match(agents, /confirm/);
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
    assert.match(skill, /\*\*请先刷新 SillyTavern 页面再继续操作\*\*/);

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
    assert.match(vanillaRef, /\*\*请先刷新 SillyTavern 页面再继续操作\*\*/);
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
    assert.match(starterStories, /\*\*请先刷新 SillyTavern 页面再继续操作\*\*/);

    const stAuthoring = read('nora/skills/creative/nora-cardforge/references/sillytavern-authoring.md');
    assert.match(stAuthoring, /st\.character\.import/);
    assert.match(stAuthoring, /st\.character\.inspect/);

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

    // US-001: Greeting routing contract preserved
    const [routing] = greeting.split('## 完整正文');
    assert.ok(routing.includes('agent_owner_locale'));
    assert.ok(routing.includes('其他值或缺失时用英文'));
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

    // US-003: Lightweight play-card taste memory rules (Hermes USER.md 2000-char dedicated section)
    for (const [label, text] of [
        ['nora/AGENTS.md', agents],
        ['nora/skills/creative/tavern/references/companionship-and-troubleshoot.md', vanillaRef],
    ]) {
        assert.match(text, /玩卡口味/, `${label} must define the dedicated "玩卡口味" section`);
        assert.match(text, /2,?000/, `${label} must enforce the 2,000-char USER.md quota`);
        assert.match(text, /USER\.md/, `${label} must target USER.md`);
        assert.match(text, /零后台|不.*后台.*摘要|仅在当轮|不额外触发后台/, `${label} must enforce zero silent background calls`);
        assert.match(text, /轻带一句|顺手.*带一句|自然.*带一句/, `${label} must instruct a brief natural mention in reply`);
        assert.match(text, /查.*改.*删|随时.*查|修改.*删除|清空/, `${label} must allow inspect/edit/delete anytime`);
        assert.match(text, /露骨|成人原文/, `${label} must ban explicit/adult verbatim details from memory`);
        assert.match(text, /单局虚构|虚构剧情/, `${label} must ban single-session fictional plot facts from memory`);
        assert.match(text, /API.*(?:密钥|Key)|凭据/, `${label} must ban credentials/API keys from memory`);
    }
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

    // Keep nora/AGENTS.md compact so it stays safely under Hermes context & staged line limits
    const agentsLines = agents.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');
    assert.ok(agentsLines.length <= 60, `nora/AGENTS.md has ${agentsLines.length} lines (>60)`);
    assert.ok(agents.length <= 6000, `nora/AGENTS.md has ${agents.length} chars (>6000)`);

    for (const [label, text] of [
        ['nora/AGENTS.md', agents],
        ['tavern skill + modular references', skillBundle],
    ]) {
        // E-01: Zero-character API key (no prefix/suffix/masked snippets like sk-xxx…1234; only 「已接收（不回显）」)
        assert.match(text, /已接收（不回显）/, `${label} must require「已接收（不回显）」for API keys`);
        assert.match(text, /sk-xxx…1234|掩码片段|masked (?:snippet|fragment)/i, `${label} must forbid masked API key snippets`);
        assert.match(text, /前几位.*后几位|prefix\/suffix/i, `${label} must forbid echoing prefix/suffix characters of API keys`);

        // E-07: Strict 1st-line, 1st-character bold refresh reminder with no leading opener
        assert.match(text, /绝对第\s*1\s*行第\s*1\s*个字符/, `${label} must require refresh notice at absolute 1st line, 1st character`);
        assert.match(text, /已完成两件事/, `${label} must forbid prepending openers like "已完成两件事"`);
        assert.match(text, /办好了/, `${label} must forbid prepending openers like "办好了"`);

        // E-21: Explicit ban on meta-talk (preserves US-002's zero-literal "大白话"/"白话" anti-priming contract)
        assert.ok(!text.includes('白话'), `${label} must not contain literal "白话" anti-priming token`);
        assert.match(text, /元话术/, `${label} must explicitly forbid 元话术 (meta-talk)`);
        assert.match(text, /我来给你拆解/, `${label} must forbid "我来给你拆解" meta-talk`);
        assert.match(text, /用通俗的话讲/, `${label} must forbid plain-language self-declaration meta-talk`);

        // E-23: Strict multi-card disambiguation — never auto-pick 1st card from st.chat.recent timestamp
        assert.match(text, /ambiguous-character/, `${label} must reference ambiguous-character status`);
        assert.match(text, /st\.chat\.recent/, `${label} must reference st.chat.recent`);
        assert.match(text, /最新时间戳.*拍板.*第\s*1\s*张|latest timestamp.*1st/i, `${label} must forbid auto-picking 1st card by st.chat.recent latest timestamp`);
    }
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
