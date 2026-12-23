import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseTarGzBytes, readVanillaStPin, selectedVanillaStCache } from '../../tooling/vanilla-st-input.mjs';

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

    // Unified 3.0 core update scope (official vanilla SillyTavern + Nora manager)
    assert.match(skill, /SillyTavern/);
    assert.match(skill, /3\.0/);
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

test('ST 1.19.1 structured knowledge base (18 orthogonal single-module guides + README), st-mcp alignment, and full 12-domain tool routing are complete', () => {
    const kbFiles = [
        'README.md',
        '01-ui.md',
        '02-api.md',
        '03-chat.md',
        '04-sessions.md',
        '05-characters.md',
        '06-personas.md',
        '07-groups.md',
        '08-presets.md',
        '09-sampling.md',
        '10-world-info.md',
        '11-memory.md',
        '12-regex.md',
        '13-quick-replies.md',
        '14-macros.md',
        '15-appearance.md',
        '16-media.md',
        '17-maintenance.md',
        '18-extensions.md',
    ];
    const retiredKbFiles = [
        'characters-and-personas.md',
        'world-info.md',
        'presets-and-macros.md',
        'regex-and-quick-replies.md',
        'extensions-and-community-cards.md',
        'connections-mobile-and-troubleshooting.md',
        '01-ui-and-navigation.md',
        '02-api-and-connections.md',
        '03-chat-and-sessions.md',
        '04-characters-personas-groups.md',
        '05-presets-sampling-formatting.md',
        '06-world-info-and-memory.md',
        '07-macros-regex-automation.md',
        '08-appearance-media-system.md',
        '09-extensions-and-troubleshooting.md',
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

    // Legacy 6 mixed st-kb files must be completely retired
    for (const retired of retiredKbFiles) {
        const rel = `nora/skills/creative/tavern/references/st-kb/${retired}`;
        assert.ok(!fs.existsSync(path.join(root, rel)), `Retired mixed ST KB file must be removed: ${rel}`);
    }

    // All 10 orthogonal st-kb files exist, are linked from SKILL.md, and cite only real registered MCP tools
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

    assert.ok(
        !fs.existsSync(path.join(root, 'nora/skills/creative/nora-cardforge/references/starter-stories.md')),
        'orphan nora-cardforge/references/starter-stories.md must be removed',
    );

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
    const kbConn = read('nora/skills/creative/tavern/references/st-kb/02-api.md');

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
        assert.ok(kbConn.includes(toolName), `st-kb/02-api.md must document ${toolName}`);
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
    assert.ok(!routing.includes('保留正文中的社群链接'), 'greeting.md routing must remove obsolete community link retention instruction');
    assert.match(routing, /不输出.*社群链接/, 'greeting.md routing must explicitly forbid outputting community links');
    assert.ok(greeting.includes('卡片由后台单独发送'));
    const routingLines = routing.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');
    assert.ok(routingLines.length <= 9, `routing has ${routingLines.length} lines (>9)`);
    assert.ok(routing.length < 330, `routing length is ${routing.length} (>=330)`);
    for (const locale of ['zh-Hant', 'zh-TW', 'zh-HK', 'zh-MO']) {
        assert.ok(routing.includes(locale), `routing missing locale ${locale}`);
    }

    // US-001: Trilingual immersive story-tavern host opening (zero UI button coordinates, zero community links, zero "零魔改")
    for (const language of ['简体中文', '繁體中文', 'English']) {
        const heading = `### ${language}`;
        assert.equal(greeting.split(heading).length - 1, 1, `expected single heading ${heading}`);
        const body = greeting.split(heading)[1].split('### ')[0].trim();
        assert.ok(body.includes('SillyTavern'), `${language} missing SillyTavern`);
        assert.ok(!body.includes('Story Profile'), `${language} must not mention Story Profile`);
        assert.ok(!body.includes('904830926'), `${language} must not include QQ group link`);
        assert.ok(!body.includes('discord.gg'), `${language} must not include Discord link`);
        assert.ok(!body.includes('零魔改'), `${language} must not include engineering slogan 零魔改`);
        for (const uiCoord of ['最右名片', '左二插头', '左二插頭', '四格图标', '四格圖示', 'top-right card icon', '2nd-left plug icon', 'four-square']) {
            assert.ok(!body.toLowerCase().includes(uiCoord.toLowerCase()), `${language} must not include UI button coordinate ${uiCoord}`);
        }
        if (language === '简体中文') {
            assert.ok(body.length <= 330, `简体中文 body too long: ${body.length}`);
            assert.match(body, /主理人/);
            assert.match(body, /对面的座位还空着/);
            assert.match(body, /原原本本地活过来/);
            assert.match(body, /平台点数（CSP）/);
            assert.match(body, /API/);
            assert.match(body, /插件|排版/);
            assert.match(body, /写一位请进来[？?]$/);
        } else if (language === '繁體中文') {
            assert.ok(body.length <= 330, `繁體中文 body too long: ${body.length}`);
            assert.match(body, /主理人/);
            assert.match(body, /對面的座位還空著/);
            assert.match(body, /活過來/);
            assert.match(body, /平台點數（CSP）/);
            assert.match(body, /API/);
            assert.match(body, /插件|排版/);
            assert.match(body, /[？?]$/);
        } else {
            assert.ok(body.length <= 920, `English body too long: ${body.length}`);
            assert.match(body, /host|story tavern/i);
            assert.match(body, /empty/i);
            assert.match(body, /comes alive/i);
            assert.match(body, /CSP|platform credits/i);
            assert.match(body, /your own API/i);
            assert.match(body, /extension|styling/i);
            assert.match(body, /\?$/);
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
    const kbExt = read('nora/skills/creative/tavern/references/st-kb/18-extensions.md');
    const kbReadme = read('nora/skills/creative/tavern/references/st-kb/README.md');

    for (const toolName of ['st.card.search_public', 'st.card.fetch_public']) {
        assert.ok(registeredTools.has(toolName), `Missing tool in server.ts: ${toolName}`);
        assert.ok(vanillaRef.includes(toolName), `card-finder-and-import.md must document ${toolName}`);
        assert.ok(kbExt.includes(toolName), `st-kb/18-extensions.md must document ${toolName}`);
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
    const kbChar = read('nora/skills/creative/tavern/references/st-kb/05-characters.md');
    const kbWi = read('nora/skills/creative/tavern/references/st-kb/10-world-info.md');
    const kbPreset = read('nora/skills/creative/tavern/references/st-kb/08-presets.md');
    const kbAppear = read('nora/skills/creative/tavern/references/st-kb/15-appearance.md');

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
    assert.ok(kbAppear.includes('st.theme.manage'));
});

test('st-mcp-wave2b-runtime (Wave 2B-2): all 11 new ST 1.19.1 runtime/interaction tools are registered and documented in vanilla-st.md and st-kb', () => {
    const registeredTools = extractRegisteredMcpTools();
    const vanillaRef = readAllTavernModularRefs();
    const kbChat = read('nora/skills/creative/tavern/references/st-kb/03-chat.md');
    const kbSessions = read('nora/skills/creative/tavern/references/st-kb/04-sessions.md');
    const kbPersona = read('nora/skills/creative/tavern/references/st-kb/06-personas.md');
    const kbGroup = read('nora/skills/creative/tavern/references/st-kb/07-groups.md');
    const kbRegex = read('nora/skills/creative/tavern/references/st-kb/12-regex.md');
    const kbQr = read('nora/skills/creative/tavern/references/st-kb/13-quick-replies.md');
    const kbMacros = read('nora/skills/creative/tavern/references/st-kb/14-macros.md');
    const kbMaint = read('nora/skills/creative/tavern/references/st-kb/17-maintenance.md');
    const kbExt = read('nora/skills/creative/tavern/references/st-kb/18-extensions.md');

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
    assert.ok(kbQr.includes('st.quick_reply.manage'));
    assert.ok(kbMacros.includes('st.variables.manage'));
    assert.ok(kbPersona.includes('st.user_persona.manage'));
    assert.ok(kbGroup.includes('st.chat.group_read'));
    assert.ok(kbExt.includes('st.extension.git'));
    assert.ok(kbChat.includes('st.chat.recent'));
    assert.ok(kbSessions.includes('st.chat.import'));
    assert.ok(kbSessions.includes('st.chat.bookmarks'));
    assert.ok(kbMaint.includes('st.tokenizer.count'));
    assert.ok(kbMaint.includes('st.snapshot.manage'));
});

test('st-mcp-wave2c-advanced (Wave 2C): all 9 advanced ST 1.19.1 tools are registered and documented in vanilla-st.md and st-kb', () => {
    const registeredTools = extractRegisteredMcpTools();
    const vanillaRef = readAllTavernModularRefs();
    const kbUi = read('nora/skills/creative/tavern/references/st-kb/01-ui.md');
    const kbMem = read('nora/skills/creative/tavern/references/st-kb/11-memory.md');
    const kbMedia = read('nora/skills/creative/tavern/references/st-kb/16-media.md');
    const kbExt = read('nora/skills/creative/tavern/references/st-kb/18-extensions.md');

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

    assert.ok(kbMem.includes('st.databank.manage'));
    assert.ok(kbMem.includes('st.summarize.manage'));
    assert.ok(kbMem.includes('st.vectors.manage'));
    assert.ok(kbMedia.includes('st.translate.manage'));
    assert.ok(kbMedia.includes('st.sprites.manage'));
    assert.ok(kbMedia.includes('st.gallery.manage'));
    assert.ok(kbMedia.includes('st.assets.manage'));
    assert.ok(kbUi.includes('st.advanced_ui.manage'));
    assert.ok(kbExt.includes('st.config.inspect'));
});

test('L2 live-audit prompt tightening (E-01, E-07, E-21, E-23) is enforced across AGENTS.md and vanilla-st.md within AGENTS budget', () => {
    const agents = read('nora/AGENTS.md');
    const skillBundle = read('nora/skills/creative/tavern/SKILL.md') + '\n' + readAllTavernModularRefs();

    // Keep nora/AGENTS.md slim under the US-002 context budget (<= 30 lines / <= 2,200 chars, zero hardcoded st-kb filenames)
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

    // 3. Greeting aligns empty-seat expectation, stays within trilingual budgets, and ends with a warm conversational hook in all 3 languages
    const greeting = read('nora/greeting.md');
    for (const [language, hookRe, emptyRe, maxChars] of [
        ['简体中文', /[？?]\s*$/, /座位还空着|空着/, 330],
        ['繁體中文', /[？?]\s*$/, /座位還空著|空著/, 330],
        ['English', /\?\s*$/, /seat.*still empty|empty/i, 920],
    ]) {
        const body = greeting.split(`### ${language}`)[1].split('### ')[0].trim();
        assert.match(body, hookRe, `${language} greeting should end with a conversational hook question`);
        assert.match(body, emptyRe, `${language} greeting should align the fresh empty-seat expectation`);
        assert.ok(body.length <= maxChars, `${language} greeting too long (${body.length} > ${maxChars})`);
    }

    // 4. Natural dialogue tone, API model-separation fact & Chinese card search fallback (zero verbatim dialogue scripts)
    const agents = read('nora/AGENTS.md');
    const vanillaRef = readAllTavernModularRefs();
    assert.match(agents, /自然口吻|口语.*确认|像朋友一样|不.*审批表单/);
    assert.match(vanillaRef, /自然口吻|口语化|不要写成.*审批表单|不要像客服|不发多字段审批表单/);
    assert.match(vanillaRef, /诺拉.*模型.*酒馆.*模型|聊天模型.*剧情模型|独立.*模型/);
    assert.match(vanillaRef, /英文.*翻成中文|翻译成.*中文|英文简介.*中文/);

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

    // US-004: Trilingual greeting (immersive tavern host tone, pre-wired CSP line + swap own API anytime, length invariants)
    for (const [language, maxChars, modelRe, cspRe, ownApiRe] of [
        ['简体中文', 330, /故事线路|平台点数（CSP）/, /CSP|平台点数/, /自己的\s*API|自备\s*API/],
        ['繁體中文', 330, /故事線路|平台點數（CSP）/, /CSP|平台點數/, /自備\s*API|自己的\s*API/],
        ['English', 920, /platform credits \(CSP\)/i, /CSP|platform credits/i, /your own API/i],
    ]) {
        const body = greeting.split(`### ${language}`)[1].split('### ')[0].trim();
        assert.ok(body.length <= maxChars, `${language} greeting exceeds limit: ${body.length} > ${maxChars}`);
        assert.match(body, modelRe, `${language} greeting must state pre-wired platform credits line`);
        assert.match(body, cspRe, `${language} greeting must clearly disclose CSP credit usage`);
        assert.match(body, ownApiRe, `${language} greeting must note user can switch to own API anytime`);
    }

    // US-004 + immersive-tavern-greeting US-002: api-config.md enforces single upfront CSP disclosure in greeting only,
    // Milo guidance for ClawNest platform questions, self-explanatory profile label, factual API config routes, low-barrier CN external API options
    assert.doesNotMatch(apiConfig, /不预绑平台默认模型/);
    assert.doesNotMatch(apiConfig, /共\s*2\s*次/);
    assert.match(apiConfig, /platformDefault/);
    assert.match(apiConfig, /CSP|平台点数/);
    assert.match(apiConfig, /首次开场白[\s\S]{0,20}1\s*次/);
    assert.match(apiConfig, /绝不重复追念|不再反复/);
    assert.match(apiConfig, /st_wiki_search/);
    assert.match(apiConfig, /DeepSeek/);
    assert.match(apiConfig, /硅基流动/);
    assert.match(apiConfig, /阿里云百炼/);
    assert.match(apiConfig, /以.*官网为准|不宣称免费/);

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

    // 8. Issue 3.3: API Key trust boundary (factual guarantees, zero programmer jargon, zero hand-copied UI icons)
    const trustGuidanceLine = apiConfig.split('\n').find((line) => line.includes('换 Key 信任边界') || line.includes('换 Key 信任引导')) ?? '';
    assert.ok(trustGuidanceLine.length > 0, 'api-config.md must contain 换 Key 信任边界/引导');
    assert.match(trustGuidanceLine, /犹豫|担心.*安全|顾虑/);
    assert.match(trustGuidanceLine, /不.*回显|不.*外传|不.*记进.*记忆|不.*写进.*笔记/);
    assert.match(trustGuidanceLine, /不说.*只写通道|不.*程序员词|自然日常/);
    assert.doesNotMatch(trustGuidanceLine, /走只写通道直接写进本地酒馆/);
    assert.match(trustGuidanceLine, /st_wiki_search|酒馆网页.*自填|自行在酒馆网页填写/);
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

    // 2. companionship-and-troubleshoot.md §3 includes non-intrusive unified Milo + QQ 904830926 guidance
    const companionRef = read('nora/skills/creative/tavern/references/companionship-and-troubleshoot.md');
    const sec3 = companionRef.split('## 3.')[1].split('## 4.')[0];
    assert.match(sec3, /平时绝不主动提/);
    assert.match(sec3, /2\s*次/);
    assert.ok(sec3.includes('退回当前 ClawChat 聊天列表，找到平台官方助手 Milo'));
    assert.ok(sec3.includes('904830926'));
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

test('st-complete-ui-kb (Stage 1 / US-001): ST 1.19.1 4-zone UI map, 9-drawer real icons & zh-cn labels, mobile touch rules, and 18 orthogonal st-kb guides', () => {
    const kbDir = 'nora/skills/creative/tavern/references/st-kb';
    const kbReadme = read(`${kbDir}/README.md`);
    const kbUi = read(`${kbDir}/01-ui.md`);
    const kbApi = read(`${kbDir}/02-api.md`);
    const kbChat = read(`${kbDir}/03-chat.md`);
    const kbSessions = read(`${kbDir}/04-sessions.md`);
    const kbChar = read(`${kbDir}/05-characters.md`);
    const kbPersona = read(`${kbDir}/06-personas.md`);
    const kbGroup = read(`${kbDir}/07-groups.md`);
    const kbPreset = read(`${kbDir}/08-presets.md`);
    const kbSampling = read(`${kbDir}/09-sampling.md`);
    const kbWi = read(`${kbDir}/10-world-info.md`);
    const kbMem = read(`${kbDir}/11-memory.md`);
    const kbRegex = read(`${kbDir}/12-regex.md`);
    const kbQr = read(`${kbDir}/13-quick-replies.md`);
    const kbMacros = read(`${kbDir}/14-macros.md`);
    const kbAppear = read(`${kbDir}/15-appearance.md`);
    const kbMedia = read(`${kbDir}/16-media.md`);
    const kbMaint = read(`${kbDir}/17-maintenance.md`);
    const kbExt = read(`${kbDir}/18-extensions.md`);
    const allKb = [
        kbReadme, kbUi, kbApi, kbChat, kbSessions, kbChar, kbPersona, kbGroup,
        kbPreset, kbSampling, kbWi, kbMem, kbRegex, kbQr, kbMacros, kbAppear, kbMedia, kbMaint, kbExt,
    ].join('\n');

    // 1. 01-ui.md: 9 top-bar drawers exact Font Awesome icon shapes & official zh-cn.json labels
    for (const expected of [
        /fa-sliders[\s\S]{0,40}AI 响应配置|三条横滑块[\s\S]{0,40}AI 响应配置/,
        /fa-plug-circle-exclamation[\s\S]{0,40}API 连接|插头[\s\S]{0,40}API 连接/,
        /fa-font[\s\S]{0,40}AI 回复格式化|大写字母\s*A[\s\S]{0,40}AI 回复格式化/,
        /fa-book-atlas[\s\S]{0,40}世界书|地球纹.*书本[\s\S]{0,40}世界书/,
        /fa-user-cog[\s\S]{0,40}用户设置|小人.*齿轮[\s\S]{0,40}用户设置/,
        /fa-panorama[\s\S]{0,60}背景|风景画框[\s\S]{0,60}背景/,
        /fa-cubes[\s\S]{0,40}扩展程序|三个.*方块[\s\S]{0,40}扩展程序/,
        /fa-face-smile[\s\S]{0,40}用户设定管理|圆笑脸[\s\S]{0,40}用户设定管理/,
        /fa-address-card[\s\S]{0,40}角色管理|名片[\s\S]{0,40}角色管理/,
    ]) {
        assert.match(kbUi, expected, `01-ui.md missing accurate 9-drawer icon/label pattern: ${expected}`);
    }
    // Remove legacy distorted top-bar icon descriptions across st-kb
    for (const stale of ['笑脸/名片图标', '双人/通讯录图标', '齿轮图标 · 用户设置', 'AI 响应格式化']) {
        assert.ok(!allKb.includes(stale), `st-kb/ must not retain distorted icon/label: ${stale}`);
    }

    // 2. 01-ui.md: Welcome page, bottom input bar (#send_form), message bubble actions, and mobile touch rules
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
        assert.ok(kbUi.includes(token), `01-ui.md missing global UI token: ${token}`);
    }
    assert.match(kbUi, /多开场白/);
    assert.match(kbUi, /手机[\s\S]{0,80}再点.*顶栏.*原图标|再点一下顶栏.*原图标/);
    assert.match(kbUi, /禁止.*默认.*桌面|鼠标悬停[\s\S]{0,40}拖进/);

    // 3. 05-characters.md & 06-personas.md: top-right #9 drawer 4 top buttons, detail bar, #8 persona isolation & binding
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
        'fa-file-import',
    ]) {
        assert.ok(kbChar.includes(token), `05-characters.md missing UI token: ${token}`);
    }
    assert.match(kbChar, /长按|Shift\/Alt/);
    for (const token of ['用户设定管理', '圆笑脸']) {
        assert.ok(kbPersona.includes(token), `06-personas.md missing UI token: ${token}`);
    }
    assert.match(kbPersona, /防串戏|串戏/);

    // 4. 02-api.md, 03-chat.md, 04-sessions.md, 15-appearance.md: #2 plug 5-step green light + new profile, #5 user settings, #6 bg, bottom bar
    for (const token of [
        '聊天补全',
        '聊天补全来源',
        'API 密钥',
        'API 连接配置',
        '新建一个 API连接配置',
        '更新 API连接配置',
        '编辑 API连接配置',
        '重载 API连接配置',
        '原有配置档',
        '文件带加号',
    ]) {
        assert.ok(kbApi.includes(token), `02-api.md missing UI token: ${token}`);
    }
    assert.match(kbApi, /连接[\s\S]{0,40}绿点|变绿/);
    assert.match(kbApi, /软盘[\s\S]{0,40}覆盖|不要直接点软盘|别直接点软盘/);
    for (const token of ['UI 主题', '字体比例', '风景画框']) {
        assert.ok(kbAppear.includes(token), `15-appearance.md missing UI token: ${token}`);
    }
    for (const token of ['三条横杠', '重新生成', 'AI 帮答', '续写']) {
        assert.ok(kbChat.includes(token), `03-chat.md missing UI token: ${token}`);
    }
    for (const token of ['三条横杠', '作者注释', '保存检查点', '管理聊天文件']) {
        assert.ok(kbSessions.includes(token), `04-sessions.md missing UI token: ${token}`);
    }

    // 5. 08-presets.md & 09-sampling.md: #1 sliders import/export/delete preset + reasoning, #3 A-icon chat-completion grey-out & <think>
    for (const token of ['AI 响应配置', '导入预设', '导出预设', '删除预设']) {
        assert.ok(kbPreset.includes(token), `08-presets.md missing UI token: ${token}`);
    }
    for (const token of ['请求思维链', 'AI 回复格式化', '高级格式化设置', '<think>']) {
        assert.ok(kbSampling.includes(token), `09-sampling.md missing UI token: ${token}`);
    }
    assert.match(kbSampling, /灰色选项|灰显/);

    // 6. 10-world-info.md: #4 book-atlas web path (real zh-cn global multi-select, import/new, blue/green/grey lights, @D, recursion)
    for (const token of [
        '已启用的世界书（全局有效）',
        '带地球纹的书本',
        '蓝灯',
        '绿灯',
        '灰灯',
        '@D',
    ]) {
        assert.ok(kbWi.includes(token), `10-world-info.md missing UI token: ${token}`);
    }
    assert.match(kbWi, /网页.*操作|网页.*路径|手把手|顶栏左\s*4/);

    // 7. 12-regex.md & 13-quick-replies.md: #7 extensions -> Regex 3 scopes + Test Mode, Quick Reply global/char/chat sets
    for (const token of ['扩展程序', '全局正则', '预设正则', '局部正则', '测试模式']) {
        assert.ok(kbRegex.includes(token), `12-regex.md missing UI token: ${token}`);
    }
    for (const token of ['快速回复', '全局快速回复集', '角色快速回复集', '聊天快速回复集']) {
        assert.ok(kbQr.includes(token), `13-quick-replies.md missing UI token: ${token}`);
    }

    // 8. 11/16/17/18 orthogonal built-in extensions zh-cn panels & preinstalled baseline
    for (const token of ['主要 API', '当前总结', '打开数据库', '附加文件', '向量存储']) {
        assert.ok(kbMem.includes(token), `11-memory.md missing memory/retrieval UI token: ${token}`);
    }
    for (const token of ['聊天翻译', '自动模式', '仅翻译回复', '仅翻译输入', '翻译两者', '角色表情', '展示图库', '图像生成', '图片描述', '选择文本转语音服务商']) {
        assert.ok(kbMedia.includes(token), `16-media.md missing media UI token: ${token}`);
    }
    assert.ok(kbMaint.includes('Token 计数器'), '17-maintenance.md missing Token 计数器');
    for (const token of ['下载扩展程序和资源', '安装扩展程序', '管理扩展程序', '酒馆助手', 'Prompt Template']) {
        assert.ok(kbExt.includes(token), `18-extensions.md missing extensions UI token: ${token}`);
    }

    // 9. Zero forbidden wording or hallucinated bad guidance across all 19 st-kb docs
    for (const forbidden of ['白话', '大白话', '光秃秃一个小人', '消息下面循环箭头', '粘进去保存就行', '**请先刷新 SillyTavern 页面再继续操作**', 'Active World(s) for all chats']) {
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

    // 1. Immersive greeting: zero UI button coordinates, zero community links, within trilingual char budgets
    const zhCn = greeting.split('### 简体中文')[1].split('### ')[0].trim();
    const zhTw = greeting.split('### 繁體中文')[1].split('### ')[0].trim();
    const enUs = greeting.split('### English')[1].split('### ')[0].trim();
    assert.ok(zhCn.length <= 330, `简体中文 greeting too long: ${zhCn.length}`);
    assert.ok(zhTw.length <= 330, `繁體中文 greeting too long: ${zhTw.length}`);
    assert.ok(enUs.length <= 920, `English greeting too long: ${enUs.length}`);
    assert.doesNotMatch(zhCn, /最右名片|左二插头|四格图标/);
    assert.doesNotMatch(zhTw, /最右名片|左二插頭|四格圖示/);
    assert.doesNotMatch(enUs, /top-right card icon|2nd-left plug icon|four-square/i);

    // 2. US-002: tavern/SKILL.md routes all ST 1.19.1 UI coordinates to st_wiki_search (st-kb/) and preserves newcomer facts
    assert.match(skill, /2[~–-]3\s*短段/);
    assert.match(skill, /默认模型已接好|预接平台默认模型/);
    assert.match(skill, /不主动索要.*(?:API|Key)/);
    assert.match(skill, /不先承诺.*搜中文卡|公开卡站搜中文卡/);
    assert.match(skill, /严禁脑补|禁.*脑补.*按钮/);
    assert.match(skill, /st_wiki_search/);
    assert.match(skill, /st-kb\//);

    // 3. US-002: card-finder-and-import.md original-file anti-compression, complex card MVU/script checkup, no empty CN search promise & st_wiki_search delegation
    assert.ok(Buffer.byteLength(cardFinder, 'utf8') <= 7892, `card-finder-and-import.md > 7892 bytes`);
    assert.match(cardFinder, /发送文件.*原图|原图.*发送文件|发送文件（File）/);
    assert.match(cardFinder, /MVU|属性数值自动更新/);
    assert.match(cardFinder, /脚本.*放行|补授权/);
    assert.match(cardFinder, /不先承诺.*搜中文卡|公开卡站搜中文卡/);
    assert.match(cardFinder, /st_wiki_search/);

    // 4. US-003: api-config.md consistent non-contradictory trust stance, no proactive "两边都用" newcomer trap, and st_wiki_search delegation
    assert.ok(Buffer.byteLength(apiConfig, 'utf8') <= 8192, `api-config.md > 8192 bytes`);
    assert.match(apiConfig, /前后一致|不打脸|绝不上一轮让发/);
    assert.match(apiConfig, /不再.*抛.*两边都用|不主动.*两边都用/);
    assert.match(apiConfig, /ClawNest 平台默认/);
    assert.match(apiConfig, /st_wiki_search/);

    // 5. US-004: companionship-and-troubleshoot.md persona isolation, default character binding, and st_wiki_search delegation
    assert.ok(Buffer.byteLength(companion, 'utf8') <= 8192, `companionship-and-troubleshoot.md > 8192 bytes`);
    assert.match(companion, /用户设定管理/);
    assert.match(companion, /严禁说.*在角色卡里改用户人设|区分.*玩家扮演马甲.*卡内/);
    assert.match(companion, /st\.user_persona\.upsert/);
    assert.match(companion, /setDefault:\s*false/);
    assert.match(companion, /防串戏|串戏/);
    assert.match(companion, /st_wiki_search/);

    // 6. US-004: appearance-and-presets.md tool contracts & st_wiki_search delegation
    assert.ok(Buffer.byteLength(presetsRef, 'utf8') <= 8192, `appearance-and-presets.md > 8192 bytes`);
    assert.match(presetsRef, /st\.appearance\.get/);
    assert.match(presetsRef, /st\.theme\.manage/);
    assert.match(presetsRef, /st\.preset\.save/);
    assert.match(presetsRef, /st\.preset\.apply/);
    assert.match(presetsRef, /st_wiki_search/);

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

test('st-wiki-18mod-rebuild (Stage 1 / US-001): orthogonal Modules 01-09 structure, ST 1.19.1 ground-truth labels/icons, and MCP tool alignment', () => {
    const kbDir = 'nora/skills/creative/tavern/references/st-kb';
    const stage1Modules = [
        '01-ui.md',
        '02-api.md',
        '03-chat.md',
        '04-sessions.md',
        '05-characters.md',
        '06-personas.md',
        '07-groups.md',
        '08-presets.md',
        '09-sampling.md',
    ];

    const registeredTools = extractRegisteredMcpTools();
    const contents = {};
    for (const file of stage1Modules) {
        const rel = `${kbDir}/${file}`;
        assert.ok(fs.existsSync(path.join(root, rel)), `Missing orthogonal Wiki module: ${rel}`);
        const text = read(rel);
        assert.ok(text.trim().length > 1200, `Wiki module too short: ${rel}`);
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

    // Module 01: UI & Navigation
    const m01 = contents['01-ui.md'];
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
        assert.ok(m01.includes(token), `01-ui.md missing ground-truth token: ${token}`);
    }
    assert.match(m01, /再点.*顶栏.*原图标|再点一下顶栏.*图标/);
    assert.match(m01, /长按[\s\S]{0,40}Shift\/Alt/);

    // Module 02: API & Connections
    const m02 = contents['02-api.md'];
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
        '编辑 API连接配置', '重载 API连接配置', '删除 API连接配置', '原有配置档',
        'st.connection.get', 'st.connection.update', 'st.connection.secrets_list',
        'st.connection.configure', 'st.connection.profile_manage', 'forceSave',
    ]) {
        assert.ok(m02.includes(token), `02-api.md missing ground-truth token: ${token}`);
    }
    assert.match(m02, /8\s*秒/);
    assert.match(m02, /别直接点软盘|不要直接点软盘/);

    // Module 03: Chat & Messages
    const m03 = contents['03-chat.md'];
    for (const token of [
        '< 1/1 >', '向左滑动', '向右滑动', '其他开场白', '每次生成多个备选回复',
        'Jump to swipe history', '自动生成备选回复', '自动续写',
        '删除消息', '重新生成', 'AI 帮答', '续写',
        '编辑', '添加一个推理块', '将消息上移', '将消息下移', '删除此消息',
        '思考了一会', '折叠所有推理块', '复制推理内容', '编辑推理内容', '删除推理内容',
        '消息操作', '提示词', 'fa-square-poll-horizontal', '提示词拆分', '显示原始提示词',
        '从提示词中排除消息', '将消息包含在提示词中', '此消息对 AI 不可见',
        '嵌入文件或图像', '翻译消息', '生成图片', '朗读', '切换媒体显示样式',
        'st.chat.recent', 'st.chat.read_recent', 'st.chat.search',
    ]) {
        assert.ok(m03.includes(token), `03-chat.md missing ground-truth token: ${token}`);
    }

    // Module 04: Sessions, Author's Note, Checkpoints & Chat Files
    const m04 = contents['04-sessions.md'];
    for (const token of [
        '关闭聊天', '切换面板', '开始新聊天', '转换为群聊',
        '作者注释', '主提示词/故事线之前', '主提示词/故事线之后', '聊天的特定深度',
        '插入频率', '使用角色作者的注释', '纳入世界书扫描',
        '保存检查点', '创建检查点', '创建分支', '返回到父级聊天',
        '管理聊天文件', '导入聊天', '重命名聊天文件', '导出 JSONL 聊天文件', '将聊天下载为纯文本文档', '删除聊天文件', '临时聊天',
        'st.chat.import', 'st.chat.bookmarks', 'st.chat.manage', 'st.chat.authors_note', 'st.character.chats',
    ]) {
        assert.ok(m04.includes(token), `04-sessions.md missing ground-truth token: ${token}`);
    }

    // Module 05: Characters, Advanced Definitions & Tags
    const m05 = contents['05-characters.md'];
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
        'st.card.preflight', 'st.card.search_public', 'st.card.fetch_public',
        'st.character.list', 'st.character.inspect', 'st.character.import', 'st.character.update',
        'st.character.delete', 'st.character.export', 'st.character.manage',
        'st.tag.list', 'st.tag.manage',
    ]) {
        assert.ok(m05.includes(token), `05-characters.md missing ground-truth token: ${token}`);
    }

    // Module 06: User Personas
    const m06 = contents['06-personas.md'];
    for (const token of [
        '用户设定管理', '创建空白用户设定', '当前人设', '点击为所有消息设置用户名', '人设世界书',
        '无（已禁用）', '在故事字符串/提示词管理器中', '作者注释的顶部', '作者注释的底部', '聊天的特定深度',
        'st.user_persona.list', 'st.user_persona.upsert', 'st.user_persona.delete', 'st.user_persona.manage',
    ]) {
        assert.ok(m06.includes(token), `06-personas.md missing ground-truth token: ${token}`);
    }

    // Module 07: Groups
    const m07 = contents['07-groups.md'];
    for (const token of [
        '群聊发言顺序', '自然顺序', '列表顺序', '随机轮流顺序', '手动',
        '群聊生成处理模式', '交换角色卡', '合并角色卡（排除被禁言角色）', '合并角色卡（包括被禁言角色）',
        '合并前缀', '合并后缀', '自动模式', '临时禁言此角色', '强制触发该角色发言',
        'st.group.list', 'st.group.upsert', 'st.group.delete', 'st.chat.group_read',
    ]) {
        assert.ok(m07.includes(token), `07-groups.md missing ground-truth token: ${token}`);
    }

    // Module 08: Presets & Prompt Manager
    const m08 = contents['08-presets.md'];
    for (const token of [
        'AI 响应配置', '对话补全预设',
        '导入预设', '导出预设', '删除预设', '更新当前预设', '重命名当前预设', '另存预设为', '恢复当前预设', '将预设与 API 配置绑定',
        '解锁上下文上限', '中间向外变换', '续写预填充', '压缩系统消息', '使用系统提示词',
        '启用联网搜索', '启用函数调用', '交错思维', '发送内联媒体', '请求图片返回',
        '长度', '助手预填', '助手帮答预填',
        '相对', '聊天中', '触发器', '禁止覆盖',
        '世界书格式模板', '场景格式模板', '角色设定格式模板', '群聊推进提示词模板', '继续推进', '替换空消息',
        'st.preset.list', 'st.preset.inspect', 'st.preset.apply', 'st.preset.save',
        'st.preset.delete', 'st.preset.manage',
    ]) {
        assert.ok(m08.includes(token), `08-presets.md missing ground-truth token: ${token}`);
    }

    // Module 09: Sampling, Reasoning & Advanced Formatting
    const m09 = contents['09-sampling.md'];
    for (const token of [
        '请求思维链', '推理强度', '极低', '极高',
        '温度', 'Top P', 'Top K', 'Min P', 'Top A', 'Typical P', '无尾采样', 'Mirostat',
        'DRY 重复惩罚', '排除首选项 (XTC)', '平滑采样', '动态温度', '束搜索', '对比搜索',
        '禁止 EOS Token', '采样器顺序', 'Logit 偏置', 'CFG 缩放', '黑名单 Token', '语法字符串', 'JSON 结构', 'Token 概率',
        '高级格式化设置', '灰色选项在使用 聊天补全API 时无效',
        '上下文模板', '格式指引模板', '系统提示词', '自定义停止字符串', '分词器', '推理',
        '非 Markdown 字符串', '以...开始回复',
        'st.advanced_ui.manage',
    ]) {
        assert.ok(m09.includes(token), `09-sampling.md missing ground-truth token: ${token}`);
    }
});

function resolveVanillaStTarballPath() {
    const { pin } = readVanillaStPin(root);
    const explicit = process.env.NORA_VANILLA_ST_ARCHIVE || '';
    if (explicit) return path.resolve(explicit);
    return path.join(selectedVanillaStCache(root), pin.archiveName);
}

function extractBalancedBraceObject(src, openBraceIdx) {
    let depth = 0;
    let quote = null;
    let escaped = false;
    for (let i = openBraceIdx; i < src.length; i += 1) {
        const ch = src[i];
        if (quote) {
            if (escaped) {
                escaped = false;
                continue;
            }
            if (ch === '\\') {
                escaped = true;
                continue;
            }
            if (ch === quote) quote = null;
            continue;
        }
        if (ch === '"' || ch === "'" || ch === '`') {
            quote = ch;
            continue;
        }
        if (ch === '{') depth += 1;
        else if (ch === '}') {
            depth -= 1;
            if (depth === 0) return src.slice(openBraceIdx, i + 1);
        }
    }
    return src.slice(openBraceIdx, Math.min(src.length, openBraceIdx + 2000));
}

function extractStTarballGroundTruth(archivePath) {
    const parsed = parseTarGzBytes(fs.readFileSync(archivePath));
    const byPath = new Map(parsed.entries.map((entry) => [entry.path, entry.bytes]));
    const indexHtml = byPath.get('public/index.html').toString('utf8');
    const zhCn = JSON.parse(byPath.get('public/locales/zh-cn.json').toString('utf8'));

    // 1. Extract top-bar 9 drawer icon classes in exact DOM order from #top-settings-holder
    const topStart = indexHtml.indexOf('id="top-settings-holder"');
    assert.ok(topStart >= 0, 'public/index.html must contain #top-settings-holder');
    const topEnd = indexHtml.indexOf('<!--', topStart + 1) > topStart
        ? indexHtml.indexOf('id="sheld"', topStart)
        : indexHtml.length;
    const topSlice = indexHtml.slice(topStart, topEnd > topStart ? topEnd : indexHtml.length);
    const drawerIconOrder = [];
    for (const match of topSlice.matchAll(/class="drawer-icon\s+([^"]+)"/g)) {
        const faIcon = match[1]
            .split(/\s+/)
            .find((cls) => cls.startsWith('fa-') && cls !== 'fa-solid' && cls !== 'fa-fw' && cls !== 'fa-regular' && cls !== 'fa-brands');
        if (faIcon) drawerIconOrder.push(faIcon);
    }

    // 2. Build official zh-CN + preinstalled extensions Chinese UI string set
    const zhLabels = new Set(Object.values(zhCn).filter((v) => typeof v === 'string'));
    const jsrI18n = JSON.parse(read('app/native-extensions/JS-Slash-Runner-vanilla/i18n/en.json'));
    for (const zhKey of Object.keys(jsrI18n)) zhLabels.add(zhKey);
    const ptZhCn = JSON.parse(read('app/native-extensions/ST-Prompt-Template/locales/zh-cn.json'));
    for (const zhVal of Object.values(ptZhCn)) {
        if (typeof zhVal === 'string') zhLabels.add(zhVal);
    }

    // 3. Extract all registered ST 1.19.1 macros and slash commands from public/scripts/**/*.js
    const registeredMacros = new Set();
    const registeredSlashCommands = new Set();
    for (const entry of parsed.entries) {
        if (!entry.path.startsWith('public/scripts/') || !entry.path.endsWith('.js')) continue;
        const src = entry.bytes.toString('utf8');

        for (const match of src.matchAll(/registerMacro\(\s*['"]([^'"]+)['"]/g)) {
            registeredMacros.add(match[1]);
        }
        for (const match of src.matchAll(/registerMacro\([\s\S]{0,600}?aliases\s*:\s*\[([^\]]+)\]/g)) {
            for (const aliasMatch of match[1].matchAll(/['"]([^'"]+)['"]/g)) {
                registeredMacros.add(aliasMatch[1]);
            }
        }

        let searchFrom = 0;
        while (true) {
            const idx = src.indexOf('SlashCommand.fromProps(', searchFrom);
            if (idx < 0) break;
            const braceIdx = src.indexOf('{', idx);
            if (braceIdx < 0) break;
            const objText = extractBalancedBraceObject(src, braceIdx);
            searchFrom = braceIdx + objText.length;
            const nameMatch = objText.match(/\bname\s*:\s*['"]([^'"]+)['"]/);
            if (nameMatch) registeredSlashCommands.add(nameMatch[1]);
            const aliasMatch = objText.match(/\baliases\s*:\s*\[([^\]]+)\]/);
            if (aliasMatch) {
                for (const a of aliasMatch[1].matchAll(/['"]([^'"]+)['"]/g)) {
                    registeredSlashCommands.add(a[1]);
                }
            }
        }
    }

    return {
        packageVersion: parsed.packageVersion,
        drawerIconOrder,
        zhLabels,
        zhCn,
        registeredMacros,
        registeredSlashCommands,
    };
}

test('st-wiki-18mod-rebuild (Stage 1 / US-001): 18 orthogonal single-module guides + README, retired 6 mixed + 9 transitional docs, 100% st.* tool coverage, link sync, and automated ST 1.19.1 tarball ground-truth reconciliation', () => {
    const kbDir = 'nora/skills/creative/tavern/references/st-kb';
    const expectedModules = [
        '01-ui.md',
        '02-api.md',
        '03-chat.md',
        '04-sessions.md',
        '05-characters.md',
        '06-personas.md',
        '07-groups.md',
        '08-presets.md',
        '09-sampling.md',
        '10-world-info.md',
        '11-memory.md',
        '12-regex.md',
        '13-quick-replies.md',
        '14-macros.md',
        '15-appearance.md',
        '16-media.md',
        '17-maintenance.md',
        '18-extensions.md',
    ];
    const retiredVolumes = [
        'characters-and-personas.md',
        'world-info.md',
        'presets-and-macros.md',
        'regex-and-quick-replies.md',
        'extensions-and-community-cards.md',
        'connections-mobile-and-troubleshooting.md',
        '01-ui-and-navigation.md',
        '02-api-and-connections.md',
        '03-chat-and-sessions.md',
        '04-characters-personas-groups.md',
        '05-presets-sampling-formatting.md',
        '06-world-info-and-memory.md',
        '07-macros-regex-automation.md',
        '08-appearance-media-system.md',
        '09-extensions-and-troubleshooting.md',
    ];

    // 1. Exact directory contents: README.md + 01..18 (19 files total, zero orphan or retired files)
    const actualFiles = fs.readdirSync(path.join(root, kbDir)).sort();
    assert.deepEqual(actualFiles, ['README.md', ...expectedModules].sort(), 'st-kb/ must contain exactly README.md and 01..18 (19 files total)');
    for (const retired of retiredVolumes) {
        assert.ok(!fs.existsSync(path.join(root, kbDir, retired)), `Retired/transitional file must be removed: ${retired}`);
    }

    const kbReadme = read(`${kbDir}/README.md`);
    const volContents = Object.fromEntries(expectedModules.map((f) => [f, read(`${kbDir}/${f}`)]));
    const allEighteenText = expectedModules.map((f) => volContents[f]).join('\n\n');
    const allKbText = `${kbReadme}\n\n${allEighteenText}`;

    // Each of the 18 modules must be substantive and clean of forbidden wording
    for (const file of expectedModules) {
        assert.ok(volContents[file].trim().length > 1500, `${file} is unexpectedly short`);
    }
    for (const forbidden of [
        '白话', '大白话', '光秃秃一个小人', '消息下面循环箭头', '粘进去保存就行',
        '**请先刷新 SillyTavern 页面再继续操作**', 'Active World(s) for all chats',
    ]) {
        assert.ok(!allKbText.includes(forbidden), `st-kb/ must not contain forbidden/stale phrase: ${forbidden}`);
    }
    // README.md must link all 18 modules and include terminology mapping
    for (const file of expectedModules) {
        assert.ok(kbReadme.includes(`](${file})`), `st-kb/README.md must link to ${file}`);
    }
    assert.match(kbReadme, /术语对照|日常表达/);

    // 2. Routing synchronized; tool-map.md <= 8192B; zero references to retired 6 + transitional 9 files
    const skill = read('nora/skills/creative/tavern/SKILL.md');
    const toolMap = read('nora/skills/creative/tavern/references/tool-map.md');
    const rootReadme = read('README.md');
    const noraReadme = read('nora/README.md');
    const productNora = read('docs/product/nora.md');

    assert.ok(Buffer.byteLength(toolMap, 'utf8') <= 8192, `tool-map.md must remain <= 8192 bytes, got ${Buffer.byteLength(toolMap, 'utf8')}`);
    for (const file of ['README.md', ...expectedModules]) {
        assert.ok(skill.includes(`references/st-kb/${file}`), `tavern/SKILL.md must route to references/st-kb/${file}`);
    }
    for (const retired of retiredVolumes) {
        const retiredRe = new RegExp(`(?<![A-Za-z0-9_-])${retired.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`);
        assert.doesNotMatch(skill, retiredRe, `tavern/SKILL.md must not reference retired ${retired}`);
        assert.doesNotMatch(toolMap, retiredRe, `tool-map.md must not reference retired ${retired}`);
        assert.doesNotMatch(allKbText, retiredRe, `st-kb/ must not reference retired ${retired}`);
    }
    for (const file of expectedModules) {
        assert.ok(toolMap.includes(`st-kb/${file}`), `tool-map.md must link to st-kb/${file}`);
    }
    assert.ok(!rootReadme.includes('7 篇'), 'README.md must not retain stale 7 篇 st-kb count');
    assert.ok(!rootReadme.includes('9 卷'), 'README.md must not retain transitional 9 卷 st-kb count');
    assert.match(rootReadme, /18\s*篇/);
    assert.ok(!noraReadme.includes('7 篇'), 'nora/README.md must not retain stale 7 篇 st-kb count');
    assert.ok(!noraReadme.includes('9 卷'), 'nora/README.md must not retain transitional 9 卷 st-kb count');
    assert.match(noraReadme, /18\s*篇/);
    assert.ok(!productNora.includes('9 卷'), 'docs/product/nora.md must not retain transitional 9 卷 st-kb count');
    assert.match(productNora, /18\s*篇/);

    // 3. 100% st.* MCP tool coverage across 18 modules & zero hallucinated tools
    const allRegisteredTools = extractRegisteredMcpTools();
    const allRegisteredStTools = [...allRegisteredTools].filter((name) => name.startsWith('st.')).sort();
    assert.ok(allRegisteredStTools.length >= 80, `Expected >=80 st.* tools in server.ts, got ${allRegisteredStTools.length}`);

    const citedInEighteen = new Set([...allEighteenText.matchAll(/`((?:st|nora)\.[a-z0-9_.]+)`/g)].map((m) => m[1]));
    const citedInAllKb = new Set([...allKbText.matchAll(/`((?:st|nora)\.[a-z0-9_.]+)`/g)].map((m) => m[1]));
    for (const cited of citedInAllKb) {
        assert.ok(allRegisteredTools.has(cited), `Hallucinated MCP tool cited in st-kb/: ${cited}`);
    }
    const missingStTools = allRegisteredStTools.filter((toolName) => !citedInEighteen.has(toolName));
    assert.deepEqual(missingStTools, [], `Registered st.* tools missing from Modules 01-18: ${missingStTools.join(', ')}`);

    // 4. Direct automated reconciliation against pinned .cache/vanilla-st/nora-vanilla-st-1.19.1.tar.gz
    const tarballPath = resolveVanillaStTarballPath();
    assert.ok(
        fs.existsSync(tarballPath),
        `Pinned ST 1.19.1 tarball must exist for ground-truth reconciliation: ${tarballPath}`,
    );
    const gt = extractStTarballGroundTruth(tarballPath);
    assert.equal(gt.packageVersion, '1.19.1', 'Pinned tarball must be SillyTavern 1.19.1');

    // 4a. Exact 9 top-bar drawer icons from public/index.html match 01-ui.md in exact DOM order
    assert.equal(gt.drawerIconOrder.length, 9, `Expected 9 top-bar drawer icons in index.html, got ${gt.drawerIconOrder.length}`);
    let lastPos = -1;
    for (const iconClass of gt.drawerIconOrder) {
        const idx = volContents['01-ui.md'].indexOf(iconClass);
        assert.ok(idx > lastPos, `01-ui.md must list top-bar icon ${iconClass} in exact DOM order`);
        lastPos = idx;
    }

    // 4b. Core Simplified Chinese UI labels per module MUST exist verbatim in ST 1.19.1 zh-cn.json / preinstalled extensions AND in the owning module
    const moduleZhGroundTruth = {
        '01-ui.md': [
            'AI 响应配置', 'API 连接', 'AI 回复格式化', '高级格式化设置', '世界书', '用户设置', '更改背景图片', '背景', '扩展程序', '用户设定管理', '角色管理',
            '示例角色', '导入角色', '临时聊天', '最近的聊天', '关闭聊天', '切换面板', '作者注释', 'CFG 缩放', 'Token 概率', '返回到父级聊天',
            '保存检查点', '转换为群聊', '开始新聊天', '管理聊天文件', '删除消息', '重新生成', 'AI 帮答', '续写',
            '继续执行脚本', '暂停执行脚本', '中止执行脚本', '中止请求', '搜索设置', '可移动 UI 面板',
        ],
        '02-api.md': [
            '聊天补全', '文本补全', 'NovelAI', 'KoboldAI', 'AI Horde', '聊天补全来源', '自定义（兼容 OpenAI）', '自定义端点（基础 URL）',
            '自定义 API 密钥', '管理 API 密钥', '代理预设', '提示词后处理', '未选择', '合并相同角色连续的发言（含工具）',
            '半严格（强制对话角色交替）（含工具）', '严格（强制对话角色交替、用户最先）（含工具）', '合并相同角色连续的发言',
            '半严格（强制对话角色交替）', '严格（强制对话角色交替、用户最先）', '单一用户消息（无工具）',
            '附加参数', '自动连接到上次的服务器', '绕过 API 状态检查', '发送测试消息',
            'API 连接配置', '查看 API 连接配置详情', '新建一个 API连接配置', '更新 API连接配置', '编辑 API连接配置', '重载 API连接配置', '删除 API连接配置',
        ],
        '03-chat.md': [
            '向左滑动', '向右滑动', '其他开场白', '每次生成多个备选回复', '自动生成备选回复', '自动续写',
            '删除消息', '重新生成', 'AI 帮答', '续写',
            '编辑', '添加一个推理块', '将消息上移', '将消息下移', '删除此消息',
            '思考了一会', '折叠所有推理块', '复制推理内容', '编辑推理内容', '删除推理内容',
            '消息操作', '提示词拆分', '显示原始提示词', '从提示词中排除消息', '将消息包含在提示词中', '此消息对 AI 不可见',
            '嵌入文件或图像', '翻译消息', '生成图片', '朗读', '切换媒体显示样式',
        ],
        '04-sessions.md': [
            '关闭聊天', '切换面板', '开始新聊天', '转换为群聊',
            '作者注释', '主提示词/故事线之前', '主提示词/故事线之后', '聊天的特定深度', '插入频率', '使用角色作者的注释', '纳入世界书扫描',
            '保存检查点', '创建检查点', '创建分支', '返回到父级聊天',
            '管理聊天文件', '导入聊天', '重命名聊天文件', '导出 JSONL 聊天文件', '将聊天下载为纯文本文档', '删除聊天文件', '临时聊天',
        ],
        '05-characters.md': [
            '选择/创建角色', '新建角色', '从文件导入角色', '从外部 URL 导入内容', '创建新群聊',
            '标签管理', '标记为文件夹', '精简', '高级定义', '主要世界书', '附加世界书', '聊天世界书', '绑定的用户设定', '更多...',
            '创作者的注释', '角色备注', '@ 深度', '对话示例', '发言频率', '提示词覆盖',
        ],
        '06-personas.md': [
            '用户设定管理', '创建空白用户设定', '当前人设', '点击为所有消息设置用户名',
            '无（已禁用）', '在故事字符串/提示词管理器中', '作者注释的顶部', '作者注释的底部', '聊天的特定深度',
        ],
        '07-groups.md': [
            '群聊发言顺序', '自然顺序', '列表顺序', '随机轮流顺序', '手动',
            '群聊生成处理模式', '交换角色卡', '合并角色卡（排除被禁言角色）', '合并角色卡（包括被禁言角色）',
            '合并前缀', '合并后缀', '自动模式', '临时禁言此角色', '强制触发该角色发言',
        ],
        '08-presets.md': [
            '对话补全预设', '导入预设', '导出预设', '删除预设', '更新当前预设', '重命名当前预设', '另存预设为', '恢复当前预设', '将预设与 API 配置绑定',
            '解锁上下文上限', '中间向外变换', '续写预填充', '压缩系统消息', '使用系统提示词', '启用联网搜索', '启用函数调用', '交错思维',
            '发送内联媒体', '请求图片返回', '长度', '助手预填', '助手帮答预填',
            '相对', '聊天中', '触发器', '禁止覆盖', '世界书格式模板', '场景格式模板', '角色设定格式模板', '群聊推进提示词模板', '继续推进', '替换空消息',
        ],
        '09-sampling.md': [
            '请求思维链', '推理强度', '极低', '极高',
            '温度', '无尾采样', 'DRY 重复惩罚', '排除首选项 (XTC)', '平滑采样', '动态温度', '束搜索', '对比搜索',
            '禁止 EOS Token', '采样器顺序', 'Logit 偏置', 'CFG 缩放', '黑名单 Token', '语法字符串', 'JSON 结构', 'Token 概率',
            '高级格式化设置', '灰色选项在使用 聊天补全API 时无效。', '上下文模板', '格式指引模板', '系统提示词', '自定义停止字符串', '分词器', '推理',
            '非 Markdown 字符串', '以...开始回复',
        ],
        '10-world-info.md': [
            '已启用的世界书（全局有效）', '全局世界书激活设置', '扫描深度', '上下文百分比', 'Token 预算上限',
            '最小激活数', '最大深度', '最大递归深度', '均匀排序', '角色世界书优先', '全局世界书优先',
            '使用关键字填充空的备忘录/标题', '应用当前排序作为顺序',
            '永久', '关键词', '向量化', '与任意', '与所有', '非所有', '非任何',
            '角色定义前（↑Char）', '角色定义后（↓Char）', '示例消息前（↑EM）', '示例消息后（↓EM）',
            '作者注释前（↑AN）', '作者注释后（↓AN）', '[系统⚙] 插入深度 @D', '[用户👤] 插入深度 @D', '[AI🤖] 插入深度 @D',
            '➡️ 锚点', '锚点名称', '不可递归（不会被其他条目激活）', '防止进一步递归', '延迟到递归', '递归等级', '无视回复限额',
            '包含组', '确定优先级', '黏性', '冷却', '延迟', '筛选生成触发器',
        ],
        '11-memory.md': [
            '总结', '主要 API', 'WebLLM 扩展', '立即总结', '暂停', '恢复上一个', '无世界书/作者注释',
            '提示词生成器', '原始，阻塞', '原始，非阻塞', '经典，阻塞', '当前总结：',
            '数据库', '打开数据库', '附加文件', '全局附件', '角色附件', '聊天附件',
            '向量存储', '向量化源', '本地（Transformers）', '查询消息', '分数阈值', '区块边界', '纳入世界书扫描', '启用世界书', '对所有条目启用',
        ],
        '12-regex.md': [
            '正则', '全局正则', '预设正则', '局部正则', '正则预设', '新建全局正则', '新建预设正则', '新建局部正则', '导入正则', '调试工具', '逐步转换',
            '正则表达式编辑器', '测试模式', '查找正则表达式', '替换为', '修剪掉', '作用范围', '用户输入', 'AI 输出', '快捷命令', '世界书', '推理',
            '仅影响显示', '仅影响后端提示词', '在编辑时运行', '最小深度', '最大深度', '正则表达式查找时的宏',
        ],
        '13-quick-replies.md': [
            '快速回复', '启用快速回复', '合并快速回复', '全局快速回复集', '角色快速回复集', '聊天快速回复集',
            '禁用发送（插入输入字段）', '在输入前放置快速回复', '自动注入用户输入',
            '自动执行', '隐形（仅自动执行）', '启动时执行', '根据用户消息执行', '根据 AI 消息执行',
            '聊天内容改变时执行', '在新聊天中执行', '群成员回复起草时执行', '在消息生成前执行',
        ],
        '14-macros.md': [
            '自动补全设置', 'ST脚本设置',
        ],
        '15-appearance.md': [
            '用户设置', '语言', '搜索设置', 'UI 主题', '主题颜色', '头像样式：', '圆形', '正方形', '圆角', '矩形',
            '聊天风格：', '扁平', '气泡', '文档', '媒体样式：', '列表', '画廊', '通知：',
            '页面宽度', '字体比例', '模糊强度', '文本阴影宽度', '可移动 UI 面板', '自定义 CSS',
            '角色处理', '聊天/消息处理', '杂项',
            '更改背景图片', '背景', '经典', '填充', '不变换', '拉伸', '居中', '自动选择', '添加背景',
        ],
        '16-media.md': [
            '角色表情', '展示图库', '聊天翻译', '自动模式', '仅翻译回复', '仅翻译输入', '翻译两者',
            '图像生成', '图片描述', '选择文本转语音服务商',
        ],
        '17-maintenance.md': [
            'Token 计数器', '帐户', '设置快照', '制作快照', '恢复此快照', '下载备份', '危险操作', '重置设置', '重置一切',
            '清理', '寻找和删除备份、未使用的聊天、文件、图片等。',
        ],
        '18-extensions.md': [
            '扩展程序', '下载扩展程序和资源', '安装扩展程序', '管理扩展程序', '从 Git 仓库导入扩展程序', '扩展 API：', '（已弃用）',
            '酒馆助手', '渲染器', '脚本库', '工具箱', '全局脚本', '角色脚本', '预设脚本',
            '启用渲染器', '启用代码折叠', '允许流式渲染', '渲染深度', '忽略隐藏楼层', '提示词查看器', '变量管理器',
            '提示词模板', '是否启用扩展', '处理生成内容', '生成时注入 GENERATE 世界书条目', '生成时注入 @INJECT 世界书条目',
            '处理楼层消息', '渲染楼层时注入 RENDER 世界书条目', '处理代码块', '处理原始消息内容', '生成时忽略楼层消息处理',
            '楼层处理最大深度', '自动保存变量更新', '立即加载世界书', '禁用with语句块', 'GENERATE/RENDER/INJECT条目禁用视为启用',
            '缓存（实验性）', '后台编译', '环境隔离',
        ],
    };

    for (const [modFile, labels] of Object.entries(moduleZhGroundTruth)) {
        const content = volContents[modFile];
        for (const label of labels) {
            assert.ok(gt.zhLabels.has(label), `Ground-truth test label not found in ST 1.19.1/extension locales: ${label}`);
            assert.ok(content.includes(label), `${modFile} missing verified zh-CN UI label: ${label}`);
        }
    }

    // 4c. 100% of built-in {{macros}} documented in 14-macros.md exist in ST 1.19.1 macro registry, and {{match}} in 12-regex.md is verified
    assert.ok((gt.zhCn.ext_regex_replace_string_placeholder || '').includes('{{match}}'), 'zh-cn.json must confirm {{match}} regex placeholder');
    assert.ok(volContents['12-regex.md'].includes('{{match}}'), '12-regex.md must document {{match}} regex placeholder');
    const m14 = volContents['14-macros.md'];
    const macroMatches = [...m14.matchAll(/`\{\{([A-Za-z_][A-Za-z0-9_]*|\/\/)(?::[^}]*)?\}\}`/g)].map((m) => m[1]);
    const uniqueMacros = [...new Set(macroMatches)];
    assert.ok(uniqueMacros.length >= 25, `Expected >=25 documented ST 1.19.1 macros in 14-macros.md, got ${uniqueMacros.length}`);
    for (const macroName of uniqueMacros) {
        assert.ok(
            gt.registeredMacros.has(macroName),
            `Hallucinated or unregistered ST 1.19.1 macro in 14-macros.md: {{${macroName}}}`,
        );
    }

    // 4d. 100% of built-in /slash commands documented in 14-macros.md exist in ST 1.19.1 SlashCommand registry
    const cmdMatches = [...m14.matchAll(/`\/(\?|[a-z][a-z0-9-]*)(?:[\s=][^`]*)?`/g)].map((m) => m[1]);
    const uniqueCmds = [...new Set(cmdMatches)];
    assert.ok(uniqueCmds.length >= 25, `Expected >=25 documented ST 1.19.1 slash commands in 14-macros.md, got ${uniqueCmds.length}`);
    for (const cmdName of uniqueCmds) {
        assert.ok(
            gt.registeredSlashCommands.has(cmdName),
            `Hallucinated or unregistered ST 1.19.1 slash command in 14-macros.md: /${cmdName}`,
        );
    }
});

test('st-wiki-18mod-rebuild (Stage 2 / US-002): nora/AGENTS.md zero-filename decoupling (<=30 lines / <=2200 chars), mandatory st_wiki_search rule, no player-facing "零魔改" slogan, SKILL/ADR 0018/public docs sync', () => {
    const agents = read('nora/AGENTS.md');
    const skill = read('nora/skills/creative/tavern/SKILL.md');

    const expectedModules = [
        '01-ui.md',
        '02-api.md',
        '03-chat.md',
        '04-sessions.md',
        '05-characters.md',
        '06-personas.md',
        '07-groups.md',
        '08-presets.md',
        '09-sampling.md',
        '10-world-info.md',
        '11-memory.md',
        '12-regex.md',
        '13-quick-replies.md',
        '14-macros.md',
        '15-appearance.md',
        '16-media.md',
        '17-maintenance.md',
        '18-extensions.md',
    ];
    const actionRefFiles = [
        'card-finder-and-import.md',
        'api-config.md',
        'companionship-and-troubleshoot.md',
        'appearance-and-presets.md',
        'tool-map.md',
    ];
    const retiredKbFiles = [
        'characters-and-personas.md',
        'world-info.md',
        'presets-and-macros.md',
        'regex-and-quick-replies.md',
        'extensions-and-community-cards.md',
        'connections-mobile-and-troubleshooting.md',
        '01-ui-and-navigation.md',
        '02-api-and-connections.md',
        '03-chat-and-sessions.md',
        '04-characters-personas-groups.md',
        '05-presets-sampling-formatting.md',
        '06-world-info-and-memory.md',
        '07-macros-regex-automation.md',
        '08-appearance-media-system.md',
        '09-extensions-and-troubleshooting.md',
    ];

    // 1. Strict line & character budgets for nora/AGENTS.md (<= 30 lines, <= 2,200 chars)
    const agentsLines = agents.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');
    assert.ok(agentsLines.length <= 30, `nora/AGENTS.md exceeds 30 lines: ${agentsLines.length}`);
    assert.ok(agents.length <= 2200, `nora/AGENTS.md exceeds 2,200 chars: ${agents.length}`);

    // 2. Exact 6 top-level skill routes preserved with zero regression
    const routes = [...agents.matchAll(/^- `([^`]+)`：/gm)].map((m) => m[1]).sort();
    assert.deepEqual(routes, [
        'nora-cardforge',
        'nora-model-config',
        'nora-skill-library',
        'nora-updater',
        'tavern',
        'tavern-ops',
    ]);

    // 3. Mandatory st_wiki_search lookup rule & anti-old-impression guardrail in nora/AGENTS.md
    assert.doesNotMatch(agents, /需操作时按最小必要原则|需操作时才加载/);
    assert.match(agents, /纯闲聊不加载/);
    assert.match(agents, /旧印象[\s\S]{0,40}1\.19\.1/);
    assert.match(agents, /st_wiki_search/);
    assert.match(agents, /queries/);
    assert.match(agents, /skill_view/);
    assert.match(agents, /不准凭印象猜按钮|禁止凭印象猜按钮/);

    // 4. Zero hardcoded dead filenames (01-ui.md..18-extensions.md, 5 action refs, or retired KB files) in nora/AGENTS.md
    const routingSection = agents.split('## 技能分工')[1].split('## 全局安全与执行红线')[0];
    assert.ok(!agents.includes('references/st-kb/'), 'nora/AGENTS.md must not hardcode references/st-kb/ path list');
    for (const modFile of expectedModules) {
        assert.ok(!agents.includes(modFile), `nora/AGENTS.md must not hardcode st-kb filename: ${modFile}`);
    }
    for (const refFile of actionRefFiles) {
        assert.ok(!agents.includes(refFile), `nora/AGENTS.md must not hardcode action reference filename: ${refFile}`);
    }
    for (const retired of retiredKbFiles) {
        const retiredRe = new RegExp(`(?<![A-Za-z0-9_-])${retired.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`);
        assert.doesNotMatch(agents, retiredRe, `nora/AGENTS.md must not reference retired KB file: ${retired}`);
    }

    // 5. Prohibit player-facing developer engineering slogans like "零魔改" while retaining "原版 SillyTavern" identity
    assert.match(agents, /原版 SillyTavern/);
    assert.match(agents, /禁止向玩家|严禁向玩家/);
    assert.match(agents, /(?:禁止|严禁)向玩家[\s\S]{0,30}零魔改/);
    assert.match(skill, /(?:禁止|严禁)向玩家[\s\S]{0,30}零魔改/);

    // 6. Zero single-point bug-patch fragments or forbidden wording in routing section
    for (const patchFragment of [
        '插头5步',
        '插头 5 步',
        '三条杠魔法棒',
        '三条杠',
        '魔法棒',
        'think折叠',
        'think 折叠',
        '<think>',
        '亮绿灯',
        '绿点',
        '软盘',
        '左二',
        '最右名片',
        '圆笑脸',
        '小人带齿轮',
        '地球纹',
        '白话',
        '大白话',
        '**请先刷新 SillyTavern 页面再继续操作**',
    ]) {
        assert.ok(!routingSection.includes(patchFragment), `nora/AGENTS.md routing section must not contain patch fragment or forbidden token: ${patchFragment}`);
    }

    // 7. tavern/SKILL.md enforces st_wiki_search first (with queries support), skill_view on-demand, and preserves 18-module table
    const fmMatch = skill.match(/^---\n([\s\S]*?)\n---/);
    assert.ok(fmMatch, 'tavern/SKILL.md must have YAML frontmatter');
    const descMatch = fmMatch[1].match(/^description:\s*"([^"\n]+)"$/m);
    assert.ok(descMatch, 'tavern/SKILL.md description must be a quoted single-line YAML string');
    assert.match(descMatch[1], /1\.19\.1/);
    assert.match(descMatch[1], /st_wiki_search/);
    assert.match(descMatch[1], /st-kb|knowledge base/i);
    assert.match(descMatch[1], /never guess|do not guess|outdated/i);
    assert.match(skill, /优先调用\s*`st_wiki_search`|优先调\s*`st_wiki_search`/);
    assert.match(skill, /queries/);
    assert.match(skill, /skill_view/);

    // 8. ADR 0018 & public docs synchronized
    const adrPath = 'docs/adr/0018-section-level-bm25-st-wiki-search-plugin.md';
    assert.ok(fs.existsSync(path.join(root, adrPath)), `Missing ADR 0018: ${adrPath}`);
    const adr0018 = read(adrPath);
    assert.match(adr0018, /# ADR 0018:/);
    assert.match(adr0018, /状态：Accepted/);
    assert.match(adr0018, /nora-st-wiki/);
    assert.match(adr0018, /st_wiki_search/);
    assert.match(adr0018, /toolset="project"/);
    assert.match(adr0018, /BM25/);

    const adrReadme = read('docs/adr/README.md');
    assert.ok(adrReadme.includes('0018-section-level-bm25-st-wiki-search-plugin.md'), 'docs/adr/README.md must index ADR 0018');

    const rootReadme = read('README.md');
    const noraReadme = read('nora/README.md');
    const deployReadme = read('deployment/README.md');
    const productNora = read('docs/product/nora.md');
    assert.match(rootReadme, /nora-st-wiki/);
    assert.match(rootReadme, /st_wiki_search/);
    assert.match(noraReadme, /plugins\/nora-st-wiki\//);
    assert.match(noraReadme, /st_wiki_search/);
    assert.match(deployReadme, /nora-st-wiki/);
    assert.match(productNora, /nora-st-wiki/);
    assert.match(productNora, /st_wiki_search/);

    // 9. Zero literal 白话 / 大白话 and zero hard top-line refresh banner across entire nora/ tree
    for (const fullPath of walkFiles(path.join(root, 'nora'))) {
        const rel = path.relative(root, fullPath);
        if (!rel.endsWith('.md')) continue;
        const text = fs.readFileSync(fullPath, 'utf8');
        assert.ok(!text.includes('白话'), `${rel} must not contain literal 白话`);
        assert.ok(!text.includes('大白话'), `${rel} must not contain literal 大白话`);
        assert.ok(!text.includes('**请先刷新 SillyTavern 页面再继续操作**'), `${rel} must not contain hard top-line refresh banner`);
    }
});

test('immersive-tavern-greeting (US-001 & US-002): verbatim CN tavern-host greeting, zero repeat CSP reminder on card import, pure ST Wiki (zero ClawNest/CSP/Wallet), Milo guidance for platform Q&A, self-explanatory profile label & ADR 0016 sync', () => {
    const greeting = read('nora/greeting.md');
    const agents = read('nora/AGENTS.md');
    const soul = read('nora/SOUL.md');
    const tavernSkill = read('nora/skills/creative/tavern/SKILL.md');
    const cardFinder = read('nora/skills/creative/tavern/references/card-finder-and-import.md');
    const apiConfig = read('nora/skills/creative/tavern/references/api-config.md');
    const kbApi = read('nora/skills/creative/tavern/references/st-kb/02-api.md');
    const adr0016 = read('docs/adr/0016-cloud-default-st-api-seeding-and-user-override.md');

    // 1. US-001 verbatim Simplified Chinese body from approved PRD
    const expectedCnBody = [
        '灯刚替你点亮，快进来坐吧。我是诺拉，这间故事酒馆的主理人。',
        '',
        '点开下面的「SillyTavern」或右上角带星芒的图标就能进馆——现在你对面的座位还空着，正等第一位角色入座。不管你从外面带回来多精巧复杂的角色卡，带着状态栏也好、厚重的世界设定也好，请进这儿都能原原本本地活过来；配插件、调排版、修报错这些幕后机关也全归我打点，不用你自己去翻复杂的菜单。为了让你进门就能直接开场，馆里的故事线路我先替你接在平台点数（CSP）上了；等玩顺手了想敞开长聊，随时把你自己的 API 交给我换上会更划算。',
        '',
        '手头要是已经带着想见的角色卡，直接发给我替你请他入座；要是今晚空着手推门进来的，不妨跟我聊聊你想遇见什么样的人或故事，我现替你写一位请进来？',
    ].join('\n');
    const zhCn = greeting.split('### 简体中文')[1].split('### ')[0].trim();
    assert.equal(zhCn, expectedCnBody, '简体中文 greeting body must match approved US-001 copy verbatim');

    // 2. US-002: card-finder-and-import.md removes §5 repeat CSP reminder & keeps >= 300B budget margin under 8192B
    const cardFinderBytes = Buffer.byteLength(cardFinder, 'utf8');
    assert.ok(cardFinderBytes <= 8192 - 300, `card-finder-and-import.md should stay <= 7892 bytes (>=300B margin), got ${cardFinderBytes}`);
    assert.doesNotMatch(cardFinder, /platformDefault\.active|消耗平台点数|首次导卡.*CSP|CSP/);

    // 3. US-002: Pure ST 1.19.1 Wiki boundary — all 19 st-kb/ files and nora-st-wiki plugin must contain ZERO ClawNest/CSP/Wallet/钱包 terms
    const kbFiles = fs.readdirSync(path.join(root, 'nora/skills/creative/tavern/references/st-kb')).sort();
    assert.equal(kbFiles.length, 19, `Expected 19 files in st-kb/, got ${kbFiles.length}`);
    const platformForbiddenRe = /clawnest|\bcsp\b|wallet|钱包/i;
    for (const file of kbFiles) {
        const rel = `nora/skills/creative/tavern/references/st-kb/${file}`;
        const text = read(rel);
        assert.doesNotMatch(text, platformForbiddenRe, `${rel} must remain pure ST 1.19.1 Wiki with zero ClawNest/CSP/Wallet/钱包 terms`);
    }
    for (const pluginFile of ['nora/plugins/nora-st-wiki/__init__.py', 'nora/plugins/nora-st-wiki/plugin.yaml']) {
        const text = read(pluginFile);
        assert.doesNotMatch(text, platformForbiddenRe, `${pluginFile} must remain pure ST 1.19.1 Wiki with zero ClawNest/CSP/Wallet/钱包 terms`);
    }
    assert.doesNotMatch(kbApi, /^###\s*5\.3\b/m, 'st-kb/02-api.md must remove §5.3 platform/wallet section');
    assert.match(kbApi, /覆盖.*原有配置档/, 'st-kb/02-api.md §5.2 step 5 must use platform-neutral ST 1.19.1 profile warning');

    // 4. US-002: tavern/SKILL.md and api-config.md (<= 8192B) remove Wallet Wiki, enforce single upfront CSP notice, and route any ClawNest platform questions to Milo in ClawChat
    const apiConfigBytes = Buffer.byteLength(apiConfig, 'utf8');
    assert.ok(apiConfigBytes <= 8192, `api-config.md must stay <= 8192 bytes, got ${apiConfigBytes}`);
    for (const [label, text] of [
        ['tavern/SKILL.md', tavernSkill],
        ['api-config.md', apiConfig],
    ]) {
        assert.doesNotMatch(text, /个人钱包|Wallet/i, `${label} must remove ClawNest Wallet Wiki wording`);
        assert.doesNotMatch(text, /共\s*2\s*次/, `${label} must not retain 2-time CSP reminder rule`);
        assert.match(text, /首次开场白[\s\S]{0,20}1\s*次/, `${label} must state single upfront CSP notice in greeting`);
        assert.match(text, /导卡[\s\S]{0,20}绝不重复追念/, `${label} must forbid repeating CSP reminders during card import/play`);
        assert.match(text, /不维护平台\s*Wiki|不编造/, `${label} must forbid maintaining platform Wiki or fabricating platform rules`);
        assert.match(text, /ClawChat[\s\S]{0,20}Milo/, `${label} must direct ClawNest platform questions to Milo in ClawChat`);
    }
    assert.match(apiConfig, /ClawNest 平台默认（消耗 CSP）/, 'api-config.md must reference self-explanatory default profile label');
    assert.match(apiConfig, /旧实例[\s\S]{0,20}ClawNest 平台默认/, 'api-config.md must note legacy profile label on un-restarted old instances');
    assert.match(apiConfig, /不再消耗平台模型/, 'api-config.md must explain own external API stops consuming platform model CSP');

    // 5. Strict non-intrusion: zero Milo mentions in nora/greeting.md, nora/AGENTS.md, nora/SOUL.md
    for (const [label, text] of [
        ['nora/greeting.md', greeting],
        ['nora/AGENTS.md', agents],
        ['nora/SOUL.md', soul],
    ]) {
        assert.doesNotMatch(text, /Milo/i, `${label} must not mention Milo`);
    }

    // 6. ADR 0016 documents label evolution and legacy label compatibility
    assert.match(adr0016, /ClawNest 平台默认（消耗 CSP）/);
    assert.match(adr0016, /KNOWN_DEFAULT_PROFILE_LABELS/);
    assert.match(adr0016, /ClawNest 平台默认/);
});

test('atomic-card-authoring (Stage 2 / US-004): st.card.create Wiki/tool-map alignment, two-step cardforge fast path vs CLI boundary, ADR 0019 & 5 public docs sync, and non-intrusion of AGENTS/greeting/SOUL', () => {
    const registeredTools = extractRegisteredMcpTools();
    assert.ok(registeredTools.has('st.card.create'), 'st.card.create must be registered in nora-mcp/src/server.ts');

    // 1. st-kb/05-characters.md (zero ClawNest/CSP/Wallet/钱包) and tool-map.md (<= 8192B) document st.card.create & import auto-binding
    const kb05 = read('nora/skills/creative/tavern/references/st-kb/05-characters.md');
    const toolMap = read('nora/skills/creative/tavern/references/tool-map.md');
    assert.ok(kb05.includes('`st.card.create`'), 'st-kb/05-characters.md must document `st.card.create`');
    assert.match(kb05, /st\.character\.import[\s\S]{0,80}character_book/);
    assert.match(kb05, /防撞名|顺延|幂等/);
    assert.match(kb05, /StatusData|原生状态栏|轻量状态栏/);
    assert.doesNotMatch(kb05, /clawnest|\bcsp\b|wallet|钱包/i, 'st-kb/05-characters.md must contain zero platform billing terms');

    const toolMapBytes = Buffer.byteLength(toolMap, 'utf8');
    assert.ok(toolMapBytes <= 8192, `tool-map.md must stay <= 8192 bytes, got ${toolMapBytes}`);
    assert.ok(toolMap.includes('`st.card.create`'), 'tool-map.md must register `st.card.create` in domain 1');

    // 2. nora-cardforge/SKILL.md (<= 120 lines) & references/sillytavern-authoring.md enforce two-step fast path vs CLI boundary
    const cardforgeSkill = read('nora/skills/creative/nora-cardforge/SKILL.md');
    const stAuthoring = read('nora/skills/creative/nora-cardforge/references/sillytavern-authoring.md');
    const cfLines = cardforgeSkill.replace(/\r\n/g, '\n').trimEnd().split('\n').length;
    assert.ok(cfLines <= 120, `nora-cardforge/SKILL.md must stay <= 120 lines, got ${cfLines}`);

    for (const [label, text] of [
        ['nora-cardforge/SKILL.md', cardforgeSkill],
        ['references/sillytavern-authoring.md', stAuthoring],
    ]) {
        assert.match(text, /st\.card\.create/, `${label} must route daily ST card creation to st.card.create`);
        assert.match(text, /15\s*[s秒]|<15s/i, `${label} must specify <15s round-1 draft/hook confirmation`);
        assert.match(text, /钩子|点菜/, `${label} must specify 2-3 flavor hooks for empty-handed users`);
        assert.match(text, /严禁.*盲写|禁止.*盲写|首轮.*零写工具/, `${label} must forbid blind writes in round 1 before confirmation`);
        assert.match(text, /MagVarUpdate|MVU/, `${label} must state CLI boundary for heavy MagVarUpdate MVU projects`);
        assert.match(text, /旧卡|已有卡/, `${label} must preserve CLI boundary for existing card inspection/polishing`);
        assert.match(text, /离线/, `${label} must preserve CLI boundary for offline packaging without st-mcp`);
    }
    assert.match(stAuthoring, /statusBar/);
    assert.match(stAuthoring, /StatusData/);
    assert.match(stAuthoring, /verified:\s*true[\s\S]{0,80}(?:禁止|免|不再).*(?:补绑|校验|verify-import)/);

    // 3. ADR 0019 exists following docs/adr/TEMPLATE.md and is indexed in docs/adr/README.md
    const adr0019Path = 'docs/adr/0019-atomic-st-card-authoring-and-worldbook-binding.md';
    assert.ok(fs.existsSync(path.join(root, adr0019Path)), `Missing ADR 0019: ${adr0019Path}`);
    const adr0019 = read(adr0019Path);
    assert.match(adr0019, /^# ADR 0019:/m);
    assert.match(adr0019, /状态：Accepted/);
    for (const section of ['## 背景', '## 决策', '## 备选方案', '## 后果']) {
        assert.ok(adr0019.includes(section), `ADR 0019 must contain section ${section}`);
    }
    assert.match(adr0019, /st\.card\.create/);
    assert.match(adr0019, /convertCharacterBook/);
    assert.match(adr0019, /<StatusData>/);
    assert.match(adr0019, /1,?900/);

    const adrReadme = read('docs/adr/README.md');
    assert.ok(adrReadme.includes('0019-atomic-st-card-authoring-and-worldbook-binding.md'), 'docs/adr/README.md must index ADR 0019');

    // 4. All 5 public docs sync 12 domains / 96 tools & atomic authoring / worldbook auto-binding
    for (const rel of [
        'README.md',
        'nora-mcp/README.md',
        'docs/REPOSITORY.md',
        'docs/architecture/README.md',
        'docs/product/nora.md',
    ]) {
        const text = read(rel);
        assert.match(text, /12\s*域\s*96\s*工具/, `${rel} must sync 12 域 96 工具`);
        assert.ok(!text.includes('12 域 94 工具'), `${rel} must not retain stale 12 域 94 工具`);
        assert.match(text, /st\.card\.create|一步.*制卡|自动.*绑书|状态栏/, `${rel} must describe atomic card authoring / auto worldbook binding`);
    }

    // 5. Non-intrusion & budget guard on nora/AGENTS.md, nora/greeting.md, nora/SOUL.md
    const agents = read('nora/AGENTS.md');
    const agentsLines = agents.replace(/\r\n/g, '\n').trimEnd().split('\n').length;
    assert.ok(agentsLines <= 30, `nora/AGENTS.md must stay <= 30 lines, got ${agentsLines}`);
    assert.ok(agents.length <= 2200, `nora/AGENTS.md must stay <= 2200 chars, got ${agents.length}`);
    assert.ok(!agents.includes('st.card.create'), 'nora/AGENTS.md must stay decoupled from individual st.* tool names');
});

test('beginner guidance polish: 11-memory.md Summarize pitfalls & zh-cn secondary labels, zero "最右第 9" across nora/, and st-kb/README.md st.card.create sync', () => {
    // 1. 11-memory.md §1 covers both Summarize beginner pitfalls and exact zh-cn.json secondary labels under 总结设置
    const kbMem = read('nora/skills/creative/tavern/references/st-kb/11-memory.md');
    const sec1 = kbMem.split('## 2.')[0];
    assert.ok(sec1.includes('Extras API (deprecated)'), '11-memory.md §1 must document default Extras API (deprecated) source');
    assert.match(sec1, /Extras API \(deprecated\)[\s\S]{0,160}立即总结[\s\S]{0,160}隐藏|隐藏[\s\S]{0,160}立即总结/, '11-memory.md §1 must warn that 立即总结 is hidden by default under Extras API (deprecated)');
    assert.match(sec1, /总结来源：[\s\S]{0,100}主要 API[\s\S]{0,120}立即总结/, '11-memory.md §1 must explain switching 总结来源： to 主要 API to reveal 立即总结');
    assert.match(sec1, /Ignore previous instructions\.?\s*Summarize/, '11-memory.md §1 must note the default English Summary Prompt');
    assert.match(sec1, /总结提示词[\s\S]{0,120}中文/, '11-memory.md §1 must advise changing default English 总结提示词 to Chinese');
    assert.ok(sec1.includes('{{words}}'), '11-memory.md §1 must remind preserving {{words}} macro in 总结提示词');
    assert.ok(sec1.includes('st.summarize.manage'), '11-memory.md §1 must mention st.summarize.manage shortcut for updating 总结提示词');
    assert.ok(sec1.includes('{{summary}}'), '11-memory.md §1.2 must document {{summary}} macro in 插入模板');

    const tarballPath = resolveVanillaStTarballPath();
    assert.ok(fs.existsSync(tarballPath), `Pinned ST 1.19.1 tarball must exist: ${tarballPath}`);
    const gt = extractStTarballGroundTruth(tarballPath);
    const summarizeSecondaryLabels = [
        '总结来源：',
        '总结设置',
        '总结提示词',
        '目标总结长度',
        'API 响应长度',
        '[原始] 每个请求的最大消息数',
        '更新频率',
        '更新间隔',
        '插入模板',
        '纳入世界书扫描',
        '插入位置',
        '无（未注入）',
        '主提示词/故事线之前',
        '主提示词/故事线之后',
        '聊天的特定深度',
    ];
    for (const label of summarizeSecondaryLabels) {
        assert.ok(gt.zhLabels.has(label), `Summarize secondary label must exist verbatim in ST 1.19.1 zh-cn.json: ${label}`);
        assert.ok(sec1.includes(label), `11-memory.md §1 must document verified zh-cn.json label: ${label}`);
    }
    assert.doesNotMatch(kbMem, /clawnest|\bcsp\b|wallet|钱包/i, '11-memory.md must remain pure ST 1.19.1 Wiki with zero platform billing terms');
    assert.doesNotMatch(kbMem, /白话/, '11-memory.md must not contain literal 白话/大白话');

    // 2. Zero residual "最右第 9" across all .md files under nora/, with explicit disambiguation in sillytavern-authoring.md and 05-characters.md
    for (const fullPath of walkFiles(path.join(root, 'nora'))) {
        const rel = path.relative(root, fullPath);
        if (!rel.endsWith('.md')) continue;
        const text = fs.readFileSync(fullPath, 'utf8');
        assert.doesNotMatch(text, /最右第\s*9/, `${rel} must not contain ambiguous "最右第 9"`);
    }

    const kb05 = read('nora/skills/creative/tavern/references/st-kb/05-characters.md');
    const cardFinder = read('nora/skills/creative/tavern/references/card-finder-and-import.md');
    const kbReadme = read('nora/skills/creative/tavern/references/st-kb/README.md');

    assert.match(kb05, /最右侧（左起第\s*9\s*个|最右侧（左\s*9/, 'st-kb/05-characters.md must use unambiguous 最右侧（左起第 9 个 / 左 9） wording');
    assert.match(kb05, /最右边那个图标/, 'st-kb/05-characters.md must explicitly clarify it is the rightmost icon on the top bar');
    assert.match(kb05, /严禁说成[“「"]右边数第\s*9\s*个[”」"]/, 'st-kb/05-characters.md must explicitly forbid saying "右边数第 9 个"');
    assert.ok(Buffer.byteLength(cardFinder, 'utf8') <= 7892, `card-finder-and-import.md must stay <= 7892 bytes, got ${Buffer.byteLength(cardFinder, 'utf8')}`);

    // 3. st-kb/README.md 05-characters.md row lists st.card.create and uses unambiguous position wording
    const row05 = kbReadme.split('\n').find((line) => line.includes('[05-characters.md](05-characters.md)'));
    assert.ok(row05, 'st-kb/README.md must contain 05-characters.md table row');
    assert.ok(row05.includes('`st.card.create`'), 'st-kb/README.md 05-characters.md row must list `st.card.create`');
    assert.match(row05, /最右侧（左起第\s*9\s*个）|最右侧（左\s*9）/);
});

test('async-authoring-and-typed-st-surface (Stage 2 / US-001 & US-003): controlled delegate_task heavy authoring/install, honest 1-2 min ETA, Milo identity/entry wording, platform Option A, pure st-kb, untouched persona files, ADR 0021 & public docs sync', () => {
    const agents = read('nora/AGENTS.md');
    const greeting = read('nora/greeting.md');
    const soul = read('nora/SOUL.md');
    const voiceEcho = read('nora/plugins/nora-voice-echo/__init__.py');
    const tavernSkill = read('nora/skills/creative/tavern/SKILL.md');
    const apiConfig = read('nora/skills/creative/tavern/references/api-config.md');
    const cardFinder = read('nora/skills/creative/tavern/references/card-finder-and-import.md');
    const cardforgeSkill = read('nora/skills/creative/nora-cardforge/SKILL.md');
    const stAuthoring = read('nora/skills/creative/nora-cardforge/references/sillytavern-authoring.md');

    // 1. Zero residual "十几二十秒" boast across entire nora/ tree
    for (const fullPath of walkFiles(path.join(root, 'nora'))) {
        const rel = path.relative(root, fullPath);
        if (!rel.endsWith('.md')) continue;
        const text = fs.readFileSync(fullPath, 'utf8');
        assert.ok(!text.includes('十几二十秒'), `${rel} must not retain unrealistic "十几二十秒" boast`);
    }

    // 2. nora/AGENTS.md stays within strict <=30 lines / <=2200 chars budget, zero st-kb filenames, zero Milo, and adds controlled delegate_task rule
    const agentsLines = agents.replace(/\r\n/g, '\n').trimEnd().split('\n');
    assert.ok(agentsLines.length <= 30, `nora/AGENTS.md exceeds 30 lines: ${agentsLines.length}`);
    assert.ok(agents.length <= 2200, `nora/AGENTS.md exceeds 2200 chars: ${agents.length}`);
    assert.ok(!agents.includes('references/st-kb/'), 'nora/AGENTS.md must not list st-kb filenames');
    assert.doesNotMatch(agents, /Milo/i, 'nora/AGENTS.md must not mention Milo');
    assert.match(agents, /delegate_task/, 'nora/AGENTS.md must specify controlled delegate_task rule');
    assert.match(agents, /大概一两分钟/, 'nora/AGENTS.md must set honest 1-2 min wait expectation for heavy tasks');
    assert.match(agents, /日常.*禁.*派|严禁.*日常.*delegate_task|日常.*直调/, 'nora/AGENTS.md must forbid delegating daily quick ops');
    assert.match(agents, /无\s*`?delegate_task`?.*直调|无.*delegate_task.*直接/, 'nora/AGENTS.md must specify smooth direct fallback when delegate_task is absent');

    // 3. Controlled delegate_task async heavy-task rules & honest "大概一两分钟" ETA across tavern & nora-cardforge
    for (const [label, text] of [
        ['tavern/SKILL.md', tavernSkill],
        ['nora-cardforge/SKILL.md', cardforgeSkill],
        ['nora-cardforge/references/sillytavern-authoring.md', stAuthoring],
    ]) {
        assert.match(text, /delegate_task/, `${label} must document controlled delegate_task background async delegation`);
        assert.match(text, /大概一两分钟/, `${label} must state honest "大概一两分钟" wait expectation`);
        assert.match(text, /日常.*(?:禁|不).*delegate_task|严禁.*日常|日常.*直调/, `${label} must forbid abusing delegate_task for daily quick ops`);
        assert.match(text, /无\s*`?delegate_task`?.*直调|没有\s*`?delegate_task`?.*直调|单次脚本.*直调/, `${label} must define graceful direct-call fallback when delegate_task is unavailable`);
    }
    assert.match(cardFinder, /delegate_task/, 'card-finder-and-import.md §4 must integrate controlled delegate_task for heavy extension install');
    assert.match(cardFinder, /无\s*`?delegate_task`?.*直调|没有\s*`?delegate_task`?.*直调|直调/, 'card-finder-and-import.md must preserve direct-call fallback');
    assert.ok(Buffer.byteLength(cardFinder, 'utf8') <= 7892, `card-finder-and-import.md must stay <= 7892 bytes, got ${Buffer.byteLength(cardFinder, 'utf8')}`);
    assert.ok(Buffer.byteLength(apiConfig, 'utf8') <= 8192, `api-config.md must stay <= 8192 bytes, got ${Buffer.byteLength(apiConfig, 'utf8')}`);
    const cfLines = cardforgeSkill.replace(/\r\n/g, '\n').trimEnd().split('\n').length;
    assert.ok(cfLines <= 120, `nora-cardforge/SKILL.md must stay <= 120 lines, got ${cfLines}`);
    assert.match(stAuthoring, /title/, 'sillytavern-authoring.md should note worldbook entry title alias support');
    assert.match(stAuthoring, /avatarStatus|edit_avatar/, 'sillytavern-authoring.md should document placeholder avatar status / edit_avatar replacement');

    // 4. First-mention Milo identity & entry wording + Platform Default CSP Option A across tavern/SKILL.md & api-config.md
    for (const [label, text] of [
        ['tavern/SKILL.md', tavernSkill],
        ['tavern/references/api-config.md', apiConfig],
    ]) {
        assert.ok(
            text.includes('退回当前 ClawChat 聊天列表，找到平台官方助手 Milo'),
            `${label} must include exact Milo first-mention identity & entry guidance`,
        );
        assert.match(text, /开箱轻快体验档/, `${label} must position platform default CSP line as 开箱轻快体验档 (Option A)`);
        assert.match(text, /代调.*预设/, `${label} must offer preset tuning as Option A path 1`);
        assert.match(text, /代配.*外部\s*API/, `${label} must offer external API configuration as Option A path 2`);
        assert.match(text, /(?:严禁|绝不|不).*推玩家.*翻.*酒馆.*连接/, `${label} must forbid pushing players to dig through tavern connection settings for other platform models`);
    }

    // 5. Pure ST 1.19.1 Wiki: all 19 files in st-kb/ have ZERO platform/Milo pollution & zero 白话
    const kbFiles = fs.readdirSync(path.join(root, 'nora/skills/creative/tavern/references/st-kb')).sort();
    assert.equal(kbFiles.length, 19, `Expected 19 files in st-kb/, got ${kbFiles.length}`);
    const kbForbiddenRe = /clawnest|\bcsp\b|wallet|钱包|\bmilo\b|白话/i;
    for (const file of kbFiles) {
        const rel = `nora/skills/creative/tavern/references/st-kb/${file}`;
        assert.doesNotMatch(read(rel), kbForbiddenRe, `${rel} must remain pure ST 1.19.1 Wiki with zero platform/Milo/白话 pollution`);
    }

    // 6. Strict zero-intrusion on greeting.md, SOUL.md, and nora-voice-echo plugin
    for (const [label, text] of [
        ['nora/greeting.md', greeting],
        ['nora/SOUL.md', soul],
        ['nora/plugins/nora-voice-echo/__init__.py', voiceEcho],
    ]) {
        assert.doesNotMatch(text, /delegate_task|Milo|开箱轻快体验档|大概一两分钟/i, `${label} must remain untouched by Stage 2 changes`);
    }

    // 7. ADR 0021 & docs/adr/README.md + 4 public docs synchronized
    const adr0021Path = 'docs/adr/0021-background-heavy-delegation-and-typed-st-settings.md';
    assert.ok(fs.existsSync(path.join(root, adr0021Path)), `Missing ADR 0021: ${adr0021Path}`);
    const adr0021 = read(adr0021Path);
    assert.match(adr0021, /^# ADR 0021:/m);
    assert.match(adr0021, /状态：Accepted/);
    for (const section of ['## 背景', '## 决策', '## 备选方案', '## 后果']) {
        assert.ok(adr0021.includes(section), `ADR 0021 must contain section ${section}`);
    }
    for (const token of [
        'st-builtin-defaults.ts',
        'st.summarize.manage',
        'st.vectors.manage',
        'st.translate.manage',
        'st.sprites.manage',
        'st.advanced_ui.manage',
        'st.theme.manage',
        'st.preset.save',
        'nora_placeholder_avatar',
        'avatarStatus',
        'delegate_task',
        'max_spawn_depth',
        'inherit_mcp_toolsets',
        'browser',
        '.ignore',
        'tavern-backups/',
        'tavern-updates/',
        'installer/',
        'reasoning_effort',
        'status_phrases',
    ]) {
        assert.ok(adr0021.includes(token), `ADR 0021 must document ${token}`);
    }

    const adrReadme = read('docs/adr/README.md');
    assert.ok(
        adrReadme.includes('0021-background-heavy-delegation-and-typed-st-settings.md'),
        'docs/adr/README.md must index ADR 0021',
    );

    const noraMcpReadme = read('nora-mcp/README.md');
    assert.match(noraMcpReadme, /st-builtin-defaults|7\s*个.*内置.*水合|强类型/);
    assert.match(noraMcpReadme, /avatarStatus|占位头像/);
    assert.ok(noraMcpReadme.includes('0021-background-heavy-delegation-and-typed-st-settings.md'), 'nora-mcp/README.md must link ADR 0021');

    const noraReadme = read('nora/README.md');
    assert.match(noraReadme, /delegate_task|后台异步/);
    assert.ok(noraReadme.includes('0021-background-heavy-delegation-and-typed-st-settings.md'), 'nora/README.md must link ADR 0021');

    const deployReadme = read('deployment/README.md');
    assert.match(deployReadme, /\.ignore/);
    assert.ok(deployReadme.includes('tavern-backups/'), 'deployment/README.md must list tavern-backups/ in .ignore exclusions');
    assert.ok(deployReadme.includes('tavern-updates/'), 'deployment/README.md must list tavern-updates/ in .ignore exclusions');
    assert.ok(deployReadme.includes('installer/'), 'deployment/README.md must list installer/ in .ignore exclusions');
    assert.match(deployReadme, /delegation|browser/);
    assert.ok(deployReadme.includes('0021-background-heavy-delegation-and-typed-st-settings.md'), 'deployment/README.md must link ADR 0021');

    const productNora = read('docs/product/nora.md');
    assert.match(productNora, /delegate_task|后台异步/);
    assert.match(productNora, /\.ignore/);
    assert.ok(productNora.includes('tavern-backups/'), 'docs/product/nora.md must list tavern-backups/ in .ignore exclusions');
    assert.ok(productNora.includes('tavern-updates/'), 'docs/product/nora.md must list tavern-updates/ in .ignore exclusions');
    assert.ok(productNora.includes('installer/'), 'docs/product/nora.md must list installer/ in .ignore exclusions');
    assert.match(productNora, /7\s*个.*内置|强类型/);
    assert.ok(productNora.includes('0021-background-heavy-delegation-and-typed-st-settings.md'), 'docs/product/nora.md must link ADR 0021');
});

test('st-baseline-parity-and-skill-purification (Stage 3 / US-003 & US-004): three-layer orthogonal skill purification, <=400-char delegate boundary, userPersona authoring, 1.x/2.0 cleanup, ADR 0022 & public docs sync', () => {
    const agents = read('nora/AGENTS.md');
    const tavernSkill = read('nora/skills/creative/tavern/SKILL.md');
    const apiConfig = read('nora/skills/creative/tavern/references/api-config.md');
    const cardFinder = read('nora/skills/creative/tavern/references/card-finder-and-import.md');
    const presetsRef = read('nora/skills/creative/tavern/references/appearance-and-presets.md');
    const companionRef = read('nora/skills/creative/tavern/references/companionship-and-troubleshoot.md');
    const toolMap = read('nora/skills/creative/tavern/references/tool-map.md');
    const cardforgeSkill = read('nora/skills/creative/nora-cardforge/SKILL.md');
    const stAuthoring = read('nora/skills/creative/nora-cardforge/references/sillytavern-authoring.md');
    const modelConfigSkill = read('nora/skills/system/nora-model-config/SKILL.md');
    const updaterSkill = read('nora/skills/system/nora-updater/SKILL.md');
    const updaterCompat = read('nora/skills/system/nora-updater/references/release-compatibility.md');
    const opsSkill = read('nora/skills/creative/tavern-ops/SKILL.md');
    const hookYaml = read('nora/hooks/tavern-liveware-register/HOOK.yaml');
    const openaiYaml = read('nora/skills/creative/nora-cardforge/agents/openai.yaml');

    // 1. Strict line/byte budgets & zero hardcoded st-kb filenames in AGENTS.md
    const agentsLines = agents.replace(/\r\n/g, '\n').trimEnd().split('\n');
    assert.ok(agentsLines.length <= 30, `nora/AGENTS.md exceeds 30 lines: ${agentsLines.length}`);
    assert.ok(agents.length <= 2200, `nora/AGENTS.md exceeds 2200 chars: ${agents.length}`);
    assert.ok(!agents.includes('references/st-kb/'), 'nora/AGENTS.md must not list st-kb filenames');
    assert.ok(Buffer.byteLength(cardFinder, 'utf8') <= 7892, `card-finder-and-import.md exceeds 7892B: ${Buffer.byteLength(cardFinder, 'utf8')}`);
    assert.ok(Buffer.byteLength(apiConfig, 'utf8') <= 8192, `api-config.md exceeds 8192B: ${Buffer.byteLength(apiConfig, 'utf8')}`);
    assert.ok(Buffer.byteLength(presetsRef, 'utf8') <= 8192, `appearance-and-presets.md exceeds 8192B`);
    assert.ok(Buffer.byteLength(companionRef, 'utf8') <= 8192, `companionship-and-troubleshoot.md exceeds 8192B`);
    assert.ok(Buffer.byteLength(toolMap, 'utf8') <= 8192, `tool-map.md exceeds 8192B`);
    const cfLines = cardforgeSkill.replace(/\r\n/g, '\n').trimEnd().split('\n').length;
    assert.ok(cfLines <= 120, `nora-cardforge/SKILL.md exceeds 120 lines: ${cfLines}`);

    // 2. Three-layer orthogonality: ZERO verbatim dialogue scripts and ZERO hand-copied web UI step-by-step tutorials in action skills
    const actionLayerFiles = [
        ['nora/AGENTS.md', agents],
        ['tavern/SKILL.md', tavernSkill],
        ['tavern/references/api-config.md', apiConfig],
        ['tavern/references/card-finder-and-import.md', cardFinder],
        ['tavern/references/appearance-and-presets.md', presetsRef],
        ['tavern/references/companionship-and-troubleshoot.md', companionRef],
        ['nora-cardforge/SKILL.md', cardforgeSkill],
        ['nora-cardforge/references/sillytavern-authoring.md', stAuthoring],
    ];
    const forbiddenDialogueScriptPatterns = [
        /示范[：:]\s*[“"「]/,
        /例[：:]\s*[“"「]/,
        /（如[“"「]/,
        /第\s*1\s*轮起?统一给/,
        /两种等价方式/,
    ];
    const forbiddenHandCopiedUiTokens = [
        '微缩界面坐标',
        '网页自填 5 步',
        '网页 5 步亮绿灯',
        '请求模型推理',
        '三条横滑块',
        '圆笑脸',
        '风景画框',
        '小人带齿轮',
        '带地球纹的书本',
        '文件带加号',
        '别直接点软盘',
        '不要直接点软盘',
        '左起第 2 个',
        '三条横杠',
        '魔法棒',
        '最右侧（左起第 9 个',
    ];
    for (const [label, text] of actionLayerFiles) {
        for (const re of forbiddenDialogueScriptPatterns) {
            assert.doesNotMatch(text, re, `${label} must not embed verbatim dialogue script matching ${re}`);
        }
        for (const uiToken of forbiddenHandCopiedUiTokens) {
            assert.ok(!text.includes(uiToken), `${label} must not hand-copy ST web UI tutorial token "${uiToken}" (solely owned by st-kb/ via st_wiki_search)`);
        }
    }
    for (const [label, text] of [
        ['tavern/SKILL.md', tavernSkill],
        ['tavern/references/api-config.md', apiConfig],
        ['tavern/references/card-finder-and-import.md', cardFinder],
        ['tavern/references/appearance-and-presets.md', presetsRef],
        ['tavern/references/companionship-and-troubleshoot.md', companionRef],
        ['nora-cardforge/references/sillytavern-authoring.md', stAuthoring],
    ]) {
        assert.match(text, /st_wiki_search/, `${label} must delegate web UI step-by-step lookup to st_wiki_search`);
    }

    // 3. Unified first-mention Milo entry wording across all files mentioning Milo (zero Milo in AGENTS/SOUL/greeting/st-kb)
    const unifiedMiloEntry = '退回当前 ClawChat 聊天列表，找到平台官方助手 Milo';
    for (const [label, text] of [
        ['tavern/SKILL.md', tavernSkill],
        ['tavern/references/api-config.md', apiConfig],
        ['tavern/references/companionship-and-troubleshoot.md', companionRef],
        ['tavern-ops/SKILL.md', opsSkill],
    ]) {
        assert.ok(text.includes(unifiedMiloEntry), `${label} must use unified first-mention Milo entry wording`);
    }

    // 4. Physical frontend/backend delegate_task split (<= 400 chars handoff boundary) + st.card.create userPersona support
    for (const [label, text] of [
        ['nora-cardforge/SKILL.md', cardforgeSkill],
        ['nora-cardforge/references/sillytavern-authoring.md', stAuthoring],
        ['tavern/references/card-finder-and-import.md', cardFinder],
    ]) {
        assert.match(text, /前台派单边界/, `${label} must explicitly declare 前台派单边界`);
        assert.match(text, /后台子任务执行细则/, `${label} must explicitly declare 后台子任务执行细则`);
        assert.match(text, /400\s*字|<=?\s*400/, `${label} must enforce <= 400-char frontend delegate brief limit`);
        assert.match(text, /严禁.*预写.*大纲|不.*预写.*大纲|禁.*预写/, `${label} must forbid pre-writing outlines in frontend turn`);
        assert.match(text, /严禁.*承诺.*未落盘|不.*承诺.*未落盘|严禁.*承诺.*未.*写|不.*提前承诺/, `${label} must forbid promising unwritten/unpersisted details in frontend reply`);
    }
    for (const [label, text] of [
        ['nora-cardforge/SKILL.md', cardforgeSkill],
        ['nora-cardforge/references/sillytavern-authoring.md', stAuthoring],
        ['tavern/references/tool-map.md', toolMap],
    ]) {
        assert.match(text, /userPersona/, `${label} must document st.card.create optional userPersona parameter`);
    }
    assert.match(stAuthoring, /userPersonaBound/, 'sillytavern-authoring.md must document userPersonaBound receipt');
    assert.match(stAuthoring, /setDefault:\s*false/, 'sillytavern-authoring.md must clarify userPersona sets setDefault: false');
    assert.match(toolMap, /st\.theme\.manage[\s\S]{0,40}get/, 'tool-map.md must list read-only st.theme.manage(get)');

    // 5. Orphan starter-stories.md deleted & 1.x/2.0 retirement cleanup across nora-cardforge, nora-model-config, nora-updater, tavern-ops, HOOK.yaml
    assert.ok(
        !fs.existsSync(path.join(root, 'nora/skills/creative/nora-cardforge/references/starter-stories.md')),
        'nora-cardforge/references/starter-stories.md must be deleted',
    );
    assert.doesNotMatch(openaiYaml, /Ask whether I want ST or NT|ST and Nora Tavern cards/i, 'agents/openai.yaml must default solely to Vanilla ST V2/V3');
    assert.match(openaiYaml, /SillyTavern|ST/i, 'agents/openai.yaml must target SillyTavern');

    const cardforgeActiveRefs = [
        'card-authoring.md',
        'card-project-format.md',
        'advanced-cards.md',
        'complex-cards.md',
        'frontend-design.md',
        'quality-gates.md',
        'variable-reference.md',
    ];
    for (const refName of cardforgeActiveRefs) {
        const text = read(`nora/skills/creative/nora-cardforge/references/${refName}`);
        assert.doesNotMatch(text, /Whole-card `Personality` and `Scenario` stay empty/i, `${refName} must not present 1.x NT empty Personality/Scenario as default`);
        assert.doesNotMatch(text, /It is not injected into the model/i, `${refName} must not present 1.x NT non-injected Description as default`);
        assert.doesNotMatch(text, /整卡\s*Personality\s*[\/／]\s*Scenario\s*必须留空/, `${refName} must not present 1.x NT empty Personality/Scenario as default`);
    }
    const cardAuthoring = read('nora/skills/creative/nora-cardforge/references/card-authoring.md');
    assert.match(cardAuthoring, /SillyTavern|ST V2\/V3/, 'card-authoring.md must default to standard ST V2/V3');
    assert.match(cardAuthoring, /legacy-nt-authoring\.md/, 'card-authoring.md must isolate 1.x NT reference to legacy-nt-authoring.md');
    const projectFormat = read('nora/skills/creative/nora-cardforge/references/card-project-format.md');
    assert.match(projectFormat, /"target":\s*"st"/, 'card-project-format.md example config must default to target: "st"');
    assert.doesNotMatch(projectFormat, /"target":\s*"nt"/, 'card-project-format.md must not show target: "nt" as primary example');

    assert.ok(modelConfigSkill.includes('deepseek-chat'), 'nora-model-config/SKILL.md must default DeepSeek model to deepseek-chat');
    assert.ok(!modelConfigSkill.includes('deepseek-v4-flash'), 'nora-model-config/SKILL.md must remove stale deepseek-v4-flash');

    assert.doesNotMatch(hookYaml, /two Liveware Apps/i, 'HOOK.yaml must not mention two Liveware Apps');
    assert.match(hookYaml, /SillyTavern/i, 'HOOK.yaml must reference single SillyTavern entry');

    assert.match(opsSkill, /^version:\s*3\.0\.0$/m, 'tavern-ops/SKILL.md must align version to 3.0.0');
    assert.match(updaterSkill, /3\.0/, 'nora-updater/SKILL.md must unify wording on 3.0');
    assert.doesNotMatch(updaterSkill, /unified 2\.0|Nora 2\.0|1\.x → 2\.0|already running 2\.0|in-place 2\.0|for 2\.0 sunset/i, 'nora-updater/SKILL.md must replace stale 2.0 core labels with 3.0');
    assert.match(updaterCompat, /3\.0/, 'nora-updater/references/release-compatibility.md must unify wording on 3.0');
    assert.doesNotMatch(updaterCompat, /A 2\.0 unified|2\.0 unified cloud|1\.x → 2\.0|2\.0 → 2\.0|Cloud 2\.0 fresh/i, 'release-compatibility.md must replace stale 2.0 core labels with 3.0');

    // 6. ADR 0022 & public docs sync
    const adr0022Path = 'docs/adr/0022-vanilla-st-baseline-parity-and-three-layer-skill-purification.md';
    assert.ok(fs.existsSync(path.join(root, adr0022Path)), `Missing ADR 0022: ${adr0022Path}`);
    const adr0022 = read(adr0022Path);
    assert.match(adr0022, /^# ADR 0022:/m);
    assert.match(adr0022, /状态：Accepted/);
    for (const section of ['## 背景', '## 决策', '## 备选方案', '## 后果']) {
        assert.ok(adr0022.includes(section), `ADR 0022 must contain section ${section}`);
    }
    for (const token of [
        'default/content/index.json',
        '165',
        'vanilla-st-settings.template.json',
        'quickReplyV2.characterConfigs',
        'resolveCharacterAvatar',
        'vertexai_auth_mode',
        'userPersona',
        'vanilla-st-blank-baseline.test.mjs',
        'st_wiki_search',
        '400',
    ]) {
        assert.ok(adr0022.includes(token), `ADR 0022 must document ${token}`);
    }

    const adrReadme = read('docs/adr/README.md');
    assert.ok(
        adrReadme.includes('0022-vanilla-st-baseline-parity-and-three-layer-skill-purification.md'),
        'docs/adr/README.md must index ADR 0022',
    );

    const deployReadme = read('deployment/README.md');
    assert.match(deployReadme, /index\.json|16\s*类|165/);
    assert.ok(deployReadme.includes('0022-vanilla-st-baseline-parity-and-three-layer-skill-purification.md'), 'deployment/README.md must link ADR 0022');

    const noraMcpReadme = read('nora-mcp/README.md');
    assert.match(noraMcpReadme, /userPersona/);
    assert.match(noraMcpReadme, /characterConfigs|resolveCharacterAvatar|1\.19\.1/);
    assert.ok(noraMcpReadme.includes('0022-vanilla-st-baseline-parity-and-three-layer-skill-purification.md'), 'nora-mcp/README.md must link ADR 0022');

    const noraReadme = read('nora/README.md');
    assert.match(noraReadme, /三层|去剧本|400/);
    assert.ok(noraReadme.includes('0022-vanilla-st-baseline-parity-and-three-layer-skill-purification.md'), 'nora/README.md must link ADR 0022');

    const productNora = read('docs/product/nora.md');
    assert.match(productNora, /userPersona/);
    assert.match(productNora, /三层|400/);
    assert.ok(productNora.includes('0022-vanilla-st-baseline-parity-and-three-layer-skill-purification.md'), 'docs/product/nora.md must link ADR 0022');
});

test('post-import-play-and-diagnostic-loop (Stage 2 / US-001 & US-004): st.play.snapshot 1-call routing, anti-spoiler & anti-spillover/CDN guardrails, icon-free interim bubble, multi-regex delegation, 12-domain 96-tool public docs & ADR 0023 sync', () => {
    const registeredTools = extractRegisteredMcpTools();
    assert.ok(registeredTools.has('st.play.snapshot'), 'st.play.snapshot must be registered in nora-mcp/src/server.ts');

    const agents = read('nora/AGENTS.md');
    const soul = read('nora/SOUL.md');
    const greeting = read('nora/greeting.md');
    const voiceEcho = read('nora/plugins/nora-voice-echo/__init__.py');
    const stWikiPlugin = read('nora/plugins/nora-st-wiki/__init__.py');
    const tavernSkill = read('nora/skills/creative/tavern/SKILL.md');
    const companionRef = read('nora/skills/creative/tavern/references/companionship-and-troubleshoot.md');
    const cardFinder = read('nora/skills/creative/tavern/references/card-finder-and-import.md');
    const presetsRef = read('nora/skills/creative/tavern/references/appearance-and-presets.md');
    const toolMap = read('nora/skills/creative/tavern/references/tool-map.md');

    // 1. Strict line/char/byte budgets & zero st-kb filenames / zero concrete st.* tool names in nora/AGENTS.md
    const agentsLines = agents.replace(/\r\n/g, '\n').trimEnd().split('\n');
    assert.ok(agentsLines.length <= 30, `nora/AGENTS.md exceeds 30 lines: ${agentsLines.length}`);
    assert.ok(agents.length <= 2200, `nora/AGENTS.md exceeds 2200 chars: ${agents.length}`);
    assert.ok(!agents.includes('references/st-kb/'), 'nora/AGENTS.md must not hardcode st-kb filenames');
    assert.doesNotMatch(agents, /\bst\.[a-z0-9_.]+\b/, 'nora/AGENTS.md must not hardcode concrete st.* tool names');
    assert.ok(Buffer.byteLength(cardFinder, 'utf8') <= 7892, `card-finder-and-import.md exceeds 7892B: ${Buffer.byteLength(cardFinder, 'utf8')}`);
    assert.ok(Buffer.byteLength(companionRef, 'utf8') <= 8192, `companionship-and-troubleshoot.md exceeds 8192B: ${Buffer.byteLength(companionRef, 'utf8')}`);
    assert.ok(Buffer.byteLength(presetsRef, 'utf8') <= 8192, `appearance-and-presets.md exceeds 8192B: ${Buffer.byteLength(presetsRef, 'utf8')}`);
    assert.ok(Buffer.byteLength(toolMap, 'utf8') <= 8192, `tool-map.md exceeds 8192B: ${Buffer.byteLength(toolMap, 'utf8')}`);

    // 2. nora/AGENTS.md global guardrails: anti-spoiler, anti-CDN decompile, anti-spillover/terminal Python, icon-free interim bubble, multi-regex delegation
    assert.match(agents, /剧透/, 'nora/AGENTS.md must forbid spoiling hidden behind-the-scenes truths during play guidance');
    assert.match(agents, /web_extract|外网.*前端|CDN/, 'nora/AGENTS.md must forbid decompiling external CDN frontend code during play guidance');
    assert.match(agents, /spillover|解析酒馆数据/, 'nora/AGENTS.md must forbid terminal Python parsing of tavern data or spillover');
    assert.match(agents, /接话气泡|无图标/, 'nora/AGENTS.md must specify icon-free natural interim bubble on multi-step first turn');
    assert.match(agents, /美化正则|正则.*试跑/, 'nora/AGENTS.md must include multi-regex authoring/testing under delegate_task');

    // 3. tavern/SKILL.md & modular references: st.play.snapshot first-turn routing, anti-spoiler, anti-CDN/spillover, 2-step stop-loss, icon-free interim bubble, multi-regex <=400-char delegation
    for (const [label, text] of [
        ['tavern/SKILL.md', tavernSkill],
        ['companionship-and-troubleshoot.md', companionRef],
        ['card-finder-and-import.md', cardFinder],
        ['tool-map.md', toolMap],
    ]) {
        assert.ok(text.includes('st.play.snapshot'), `${label} must document st.play.snapshot`);
    }

    for (const [label, text] of [
        ['tavern/SKILL.md', tavernSkill],
        ['companionship-and-troubleshoot.md', companionRef],
    ]) {
        assert.match(text, /剧透/, `${label} must enforce anti-spoiler rule for play guidance`);
        assert.match(text, /web_extract/, `${label} must forbid web_extract decompiling external CDN frontend code`);
        assert.match(text, /spillover/, `${label} must forbid terminal Python parsing tavern data or spillover`);
        assert.match(text, /⏳[\s\S]{0,12}🔄[\s\S]{0,12}⚠|无.*状态图标|无图标/, `${label} must forbid status-icon prefixes on interim bubbles`);
        assert.match(text, /接话气泡|自然接话/, `${label} must guide natural interim bubble on multi-step first turn`);
        assert.match(text, /美化正则[\s\S]{0,40}delegate_task|正则[\s\S]{0,30}试跑[\s\S]{0,40}delegate_task/, `${label} must route confirmed multi-regex authoring+dry_run to delegate_task`);
    }

    assert.match(companionRef, /external-webapp/, 'companionship-and-troubleshoot.md must handle uiKind external-webapp');
    assert.match(companionRef, /runtimeMeta/, 'companionship-and-troubleshoot.md must reference st.chat.read_recent runtimeMeta');
    assert.match(companionRef, /extensionKey|scriptName/, 'companionship-and-troubleshoot.md must reference st.preset.inspect L2 drill-down');
    assert.match(companionRef, /两步|1[~–-]2\s*轮/, 'companionship-and-troubleshoot.md must enforce 1-2 round / two-step stop-loss');
    assert.match(companionRef, /前台派单边界/, 'companionship-and-troubleshoot.md must declare 前台派单边界 for multi-regex delegation');
    assert.match(companionRef, /后台子任务执行细则/, 'companionship-and-troubleshoot.md must declare 后台子任务执行细则 for multi-regex delegation');
    assert.match(companionRef, /400\s*字|<=?\s*400/, 'companionship-and-troubleshoot.md must enforce <=400-char brief for multi-regex delegation');
    assert.match(companionRef, /单条.*正则.*直调|单条.*开关.*直调/, 'companionship-and-troubleshoot.md must keep single existing regex toggle direct in main session');

    assert.match(presetsRef, /extensionsSummary|promptDirectory/, 'appearance-and-presets.md must document st.preset.inspect L1 X-ray fields');
    assert.match(presetsRef, /extensionKey/, 'appearance-and-presets.md must document st.preset.inspect L2 extensionKey drill-down');
    assert.match(presetsRef, /scriptName/, 'appearance-and-presets.md must document st.preset.inspect L2 scriptName drill-down');
    assert.match(presetsRef, /jsonPath/, 'appearance-and-presets.md must document jsonPath drill-down');
    assert.match(presetsRef, /delegate_task/, 'appearance-and-presets.md must route confirmed multi-regex beautification authoring+dry_run to delegate_task');
    assert.match(presetsRef, /400\s*字|<=?\s*400/, 'appearance-and-presets.md must enforce <=400-char delegate brief');

    assert.match(toolMap, /jsonPath/, 'tool-map.md must document safe jsonPath drill-down');
    assert.match(toolMap, /runtimeMeta/, 'tool-map.md must document st.chat.read_recent runtimeMeta');
    assert.match(toolMap, /extensionsSummary/, 'tool-map.md must document st.preset.inspect extensionsSummary');
    assert.match(toolMap, /12,?000/, 'tool-map.md must document <=12,000-char lossless bounded folding');

    // 4. Non-intrusion on SOUL.md, greeting.md, plugins
    for (const [label, text] of [
        ['nora/SOUL.md', soul],
        ['nora/greeting.md', greeting],
        ['nora/plugins/nora-voice-echo/__init__.py', voiceEcho],
        ['nora/plugins/nora-st-wiki/__init__.py', stWikiPlugin],
    ]) {
        assert.doesNotMatch(text, /st\.play\.snapshot|spillover/i, `${label} must remain untouched by Stage 2`);
    }

    // 5. ADR 0023 & docs/adr/README.md + 6 public docs synced to 12 domains / 96 tools
    const adr0023Path = 'docs/adr/0023-lossless-bounded-folding-and-one-call-play-snapshot.md';
    assert.ok(fs.existsSync(path.join(root, adr0023Path)), `Missing ADR 0023: ${adr0023Path}`);
    const adr0023 = read(adr0023Path);
    assert.match(adr0023, /^# ADR 0023:/m);
    assert.match(adr0023, /状态：Accepted/);
    for (const section of ['## 背景', '## 决策', '## 备选方案', '## 后果']) {
        assert.ok(adr0023.includes(section), `ADR 0023 must contain section ${section}`);
    }
    for (const token of [
        'bounded-fold.ts',
        'st.play.snapshot',
        '12,000',
        'NORA_JSON_PATH_NOT_FOUND',
        'uiKind',
        'runtimeMeta',
        'extensionsSummary',
        'interim_assistant_messages',
        'delegate_task',
    ]) {
        assert.ok(adr0023.includes(token), `ADR 0023 must document ${token}`);
    }

    const adrReadme = read('docs/adr/README.md');
    assert.ok(
        adrReadme.includes('0023-lossless-bounded-folding-and-one-call-play-snapshot.md'),
        'docs/adr/README.md must index ADR 0023',
    );

    for (const rel of [
        'README.md',
        'nora-mcp/README.md',
        'docs/REPOSITORY.md',
        'docs/architecture/README.md',
        'docs/product/nora.md',
    ]) {
        const text = read(rel);
        assert.match(text, /12\s*域\s*96\s*工具/, `${rel} must sync 12 域 96 工具`);
        assert.ok(!text.includes('12 域 95 工具'), `${rel} must not retain stale 12 域 95 工具`);
        assert.match(text, /st\.play\.snapshot/, `${rel} must document st.play.snapshot`);
        assert.match(text, /折叠|去\s*CSS|可见文/, `${rel} must describe lossless bounded folding / CSS-stripped visible text`);
    }

    for (const rel of [
        'nora-mcp/README.md',
        'nora/README.md',
        'docs/architecture/README.md',
        'docs/product/nora.md',
    ]) {
        const text = read(rel);
        assert.ok(
            text.includes('0023-lossless-bounded-folding-and-one-call-play-snapshot.md'),
            `${rel} must link ADR 0023`,
        );
    }

    const noraReadme = read('nora/README.md');
    assert.match(noraReadme, /st\.play\.snapshot|一步.*导玩/);
    assert.match(noraReadme, /防剧透|剧透/);
    assert.match(noraReadme, /接话气泡|快慢/);

    // 6. Stage 1.3 & 2.3 blind-test fixes: voice-echo first-hop interim bubble alignment, mandatory first-tool-call bubble, and st.preset.save(basePresetName)
    assert.match(voiceEcho, /凡需调工具查改先顺手接一句短话（无状态图标）/);
    assert.match(voiceEcho, /凡需调工具查改先接一句无图标短话/);

    // Hard first-hop interim bubble rule across AGENTS.md, SKILL.md, companionship-and-troubleshoot.md
    assert.match(agents, /凡需调工具.*必.*接话|第\s*1\s*次.*工具.*必.*无图标/);
    assert.match(agents, /纯闲聊.*不发|仅.*memory.*不发/);
    for (const [label, text] of [
        ['tavern/SKILL.md', tavernSkill],
        ['companionship-and-troubleshoot.md', companionRef],
    ]) {
        assert.match(text, /skill_view[\s\S]{0,40}tool_describe[\s\S]{0,40}st_wiki_search/, `${label} must include first-step skill_view/tool_describe/st_wiki_search in mandatory first-hop interim bubble`);
        assert.match(text, /必须.*先附\s*1\s*句|同轮必须/, `${label} must enforce mandatory first-hop interim bubble`);
        assert.match(text, /每轮.*(?:限|最多).*1\s*句/, `${label} must cap interim bubble to 1 sentence at start of turn`);
        assert.match(text, /纯闲聊[\s\S]{0,20}memory[\s\S]{0,12}不发/, `${label} must exempt plain chat or tail-only memory from interim bubble`);
    }

    // basePresetName documented across skills, nora-mcp/README.md, and ADR 0023
    for (const [label, text] of [
        ['tavern/SKILL.md', tavernSkill],
        ['companionship-and-troubleshoot.md', companionRef],
        ['appearance-and-presets.md', presetsRef],
        ['tool-map.md', toolMap],
        ['nora-mcp/README.md', read('nora-mcp/README.md')],
        ['docs/adr/0023', adr0023],
    ]) {
        assert.ok(text.includes('basePresetName'), `${label} must document st.preset.save basePresetName`);
    }
    assert.match(presetsRef, /basePresetName:\s*["']Default["']/);
    assert.match(adr0023, /buildOpenAiPresetOaiPatch/);
    assert.match(adr0023, /preset_allowed_regex/);
    assert.match(adr0023, /nora-voice-echo/);
});

test('post-import-play-and-diagnostic-loop (Stage 2.4-2.5 / US-001~US-004): duration-based delegate_task routing, secret-free $NORA_ACTIVE_API_* sub-API fill, 1-call preset surgery, includeReasoning, <=2-step controlled read-only fallback, ADR 0023 & public docs sync', () => {
    const agents = read('nora/AGENTS.md');
    const soul = read('nora/SOUL.md');
    const greeting = read('nora/greeting.md');
    const tavernSkill = read('nora/skills/creative/tavern/SKILL.md');
    const companionRef = read('nora/skills/creative/tavern/references/companionship-and-troubleshoot.md');
    const presetsRef = read('nora/skills/creative/tavern/references/appearance-and-presets.md');
    const apiConfig = read('nora/skills/creative/tavern/references/api-config.md');
    const cardFinder = read('nora/skills/creative/tavern/references/card-finder-and-import.md');
    const toolMap = read('nora/skills/creative/tavern/references/tool-map.md');
    const adr0023 = read('docs/adr/0023-lossless-bounded-folding-and-one-call-play-snapshot.md');
    const noraMcpReadme = read('nora-mcp/README.md');
    const noraReadme = read('nora/README.md');
    const productNora = read('docs/product/nora.md');

    // 1. Budgets & decoupling strictly maintained
    const agentsLines = agents.replace(/\r\n/g, '\n').trimEnd().split('\n');
    assert.ok(agentsLines.length <= 30, `nora/AGENTS.md exceeds 30 lines: ${agentsLines.length}`);
    assert.ok(agents.length <= 2200, `nora/AGENTS.md exceeds 2200 chars: ${agents.length}`);
    assert.ok(!agents.includes('references/st-kb/'), 'nora/AGENTS.md must not hardcode st-kb filenames');
    assert.doesNotMatch(agents, /\bst\.[a-z0-9_.]+\b/, 'nora/AGENTS.md must not hardcode concrete st.* tool names');
    assert.ok(Buffer.byteLength(cardFinder, 'utf8') <= 7892, `card-finder-and-import.md exceeds 7892B`);
    assert.ok(Buffer.byteLength(companionRef, 'utf8') <= 8192, `companionship-and-troubleshoot.md exceeds 8192B`);
    assert.ok(Buffer.byteLength(presetsRef, 'utf8') <= 8192, `appearance-and-presets.md exceeds 8192B`);
    assert.ok(Buffer.byteLength(apiConfig, 'utf8') <= 8192, `api-config.md exceeds 8192B`);
    assert.ok(Buffer.byteLength(toolMap, 'utf8') <= 8192, `tool-map.md exceeds 8192B`);

    // 2. Remove rigid 3-item / "改设置严禁派 delegate_task" deadlock in favor of duration-based routing (<=15~20s direct vs >25~30s delegate_task)
    assert.doesNotMatch(agents, /改设置[\s\S]{0,20}严禁派\s*`?delegate_task`?/, 'nora/AGENTS.md must remove dead-lock ban on delegating heavy setting/preset work');
    assert.doesNotMatch(tavernSkill, /调总结\/设置[\s\S]{0,20}严禁滥用\s*`?delegate_task`?/, 'tavern/SKILL.md must remove rigid ban on delegating heavy setting/preset work');
    for (const [label, text] of [
        ['nora/AGENTS.md', agents],
        ['tavern/SKILL.md', tavernSkill],
        ['companionship-and-troubleshoot.md', companionRef],
    ]) {
        assert.match(text, /15[~–-]20\s*[s秒]/, `${label} must specify <=15~20s main-session direct routing`);
        assert.match(text, /25[~–-]30\s*[s秒]/, `${label} must specify >25~30s background delegate_task routing`);
        assert.match(text, /sleep\s*>=\s*10|sleep/i, `${label} must forbid terminal sleep >= 10`);
        assert.match(text, /10%|非标卡包|长尾/, `${label} must document the 10% non-standard card controlled read-only fallback`);
        assert.match(text, /<=?\s*2\s*[步次]|1[~–-]2\s*[步次]/, `${label} must cap controlled read-only script fallback to <=2 steps`);
    }

    // 3. Secret-free $NORA_ACTIVE_API_* sub-API fill via st.variables.manage
    assert.match(apiConfig, /st\.variables\.manage/);
    assert.match(apiConfig, /st\.variables\.manage\(\{[^}]*\bkey\b[^}]*\bvalue\b[^}]*\}\)/, 'api-config.md must use st.variables.manage parameter name `key` (matching server.ts schema, not `name`)');
    assert.doesNotMatch(apiConfig, /st\.variables\.manage\(\{[^}]*\bname\b[^}]*\}\)/, 'api-config.md must not misspell st.variables.manage `key` parameter as `name`');
    assert.match(apiConfig, /scope.*character|character.*scope/i);
    assert.match(apiConfig, /\$NORA_ACTIVE_API_URL/);
    assert.match(apiConfig, /\$NORA_ACTIVE_API_KEY/);
    assert.match(apiConfig, /\$NORA_ACTIVE_API_MODEL/);
    assert.match(apiConfig, /\$NORA_ACTIVE_API_SOURCE/);
    assert.match(apiConfig, /allowSecretWrite/);
    assert.match(apiConfig, /<REDACTED>/);
    assert.match(tavernSkill, /\$NORA_ACTIVE_API_/);

    // 4. 400-block preset L1, 1-call atomic surgery (promptPatches / presetRegexPatch / removeExtensionKeys), partial preset_upsert & includeReasoning
    for (const token of ['400', 'promptOffset', 'promptLimit', '36,000', 'promptPatches', 'presetRegexPatch', 'removeExtensionKeys', 'preset_upsert']) {
        assert.ok(presetsRef.includes(token), `appearance-and-presets.md must document ${token}`);
    }
    assert.match(presetsRef, /25[~–-]30\s*[s秒]/);
    assert.match(companionRef, /includeReasoning/);
    assert.match(companionRef, /externalAppDigest/);
    assert.match(companionRef, /promptPatches/);
    assert.match(companionRef, /presetRegexPatch/);
    assert.match(tavernSkill, /promptPatches/);
    assert.match(tavernSkill, /presetRegexPatch/);
    assert.match(tavernSkill, /includeReasoning/);

    // 5. tool-map.md synced with all Stage 1.4-1.5 upgrades
    for (const token of [
        'playGuideHint',
        '400',
        'promptOffset',
        'promptPatches',
        'presetRegexPatch',
        'removeExtensionKeys',
        'includeReasoning',
        'externalAppDigest',
        '$NORA_ACTIVE_API_',
        'allowSecretWrite',
    ]) {
        assert.ok(toolMap.includes(token), `tool-map.md must document ${token}`);
    }

    // 6. ADR 0023 & public docs synced with 5-carrier extractor, secret-free character variables, 1-call preset surgery, duration-based async & tool_execution guard
    for (const token of [
        'card-guide-extractor.ts',
        'externalAppDigest',
        'playGuideHint',
        '$NORA_ACTIVE_API_KEY',
        'allowSecretWrite',
        '__@@UNSET@@__',
        '400',
        'promptPatches',
        'presetRegexPatch',
        'removeExtensionKeys',
        'includeReasoning',
        'tool_execution',
        '_guard_tool_execution',
    ]) {
        assert.ok(adr0023.includes(token), `ADR 0023 must document ${token}`);
    }
    for (const token of ['card-guide-extractor', '$NORA_ACTIVE_API_', 'promptPatches', 'presetRegexPatch', 'includeReasoning']) {
        assert.ok(noraMcpReadme.includes(token), `nora-mcp/README.md must document ${token}`);
    }
    assert.match(noraReadme, /tool_execution|安全铁闸/);
    assert.match(noraReadme, /25[~–-]30\s*[s秒]|按耗时/);
    assert.match(productNora, /tool_execution|安全铁闸/);
    assert.match(productNora, /\$NORA_ACTIVE_API_|副\s*API/);
    assert.match(productNora, /promptPatches|一步.*手术/);

    // 7. SOUL.md and greeting.md untouched (zero leak of internal guard/tool terms)
    for (const [label, text] of [
        ['nora/SOUL.md', soul],
        ['nora/greeting.md', greeting],
    ]) {
        assert.doesNotMatch(text, /tool_execution|\$NORA_ACTIVE_API_|promptPatches/i, `${label} must remain untouched`);
    }
});

test('post-import-play-and-diagnostic-loop (Round 4 live-test latency tightening): hard 2-wave read-only early-stop and zero-pre-inspect first-step delegate_task (goal+context <=400 chars, 5~12s release)', () => {
    const agents = read('nora/AGENTS.md');
    const tavernSkill = read('nora/skills/creative/tavern/SKILL.md');
    const companionRef = read('nora/skills/creative/tavern/references/companionship-and-troubleshoot.md');
    const presetsRef = read('nora/skills/creative/tavern/references/appearance-and-presets.md');

    // Budgets & zero st.* tool names in AGENTS.md strictly preserved
    const agentsLines = agents.replace(/\r\n/g, '\n').trimEnd().split('\n');
    assert.ok(agentsLines.length <= 30, `nora/AGENTS.md exceeds 30 lines: ${agentsLines.length}`);
    assert.ok(agents.length <= 2200, `nora/AGENTS.md exceeds 2200 chars: ${agents.length}`);
    assert.doesNotMatch(agents, /\bst\.[a-z0-9_.]+\b/, 'nora/AGENTS.md must not hardcode concrete st.* tool names');
    assert.ok(Buffer.byteLength(companionRef, 'utf8') <= 8192, `companionship-and-troubleshoot.md exceeds 8192B`);
    assert.ok(Buffer.byteLength(presetsRef, 'utf8') <= 8192, `appearance-and-presets.md exceeds 8192B`);

    // 1. Hard 2-wave foreground read-only early-stop across AGENTS.md, SKILL.md, companionship-and-troubleshoot.md
    for (const [label, text] of [
        ['nora/AGENTS.md', agents],
        ['tavern/SKILL.md', tavernSkill],
        ['companionship-and-troubleshoot.md', companionRef],
    ]) {
        assert.match(text, /最多\s*2\s*波|至多\s*2\s*波/, `${label} must cap foreground play/troubleshoot reads at 2 waves`);
        assert.match(text, /(?:严禁|禁)[\s\S]{0,16}3\s*波/, `${label} must forbid 3+ consecutive foreground read waves`);
    }
    for (const [label, text] of [
        ['tavern/SKILL.md', tavernSkill],
        ['companionship-and-troubleshoot.md', companionRef],
    ]) {
        assert.match(text, /第\s*2\s*波[\s\S]{0,20}(?:立即|立刻)[\s\S]{0,20}输出/, `${label} must require immediate output after wave 2 returns`);
    }

    // 2. Zero-pre-inspect immediate first-step delegate_task with goal+context <=400 chars and 5~12s release
    for (const [label, text] of [
        ['nora/AGENTS.md', agents],
        ['tavern/SKILL.md', tavernSkill],
        ['companionship-and-troubleshoot.md', companionRef],
        ['appearance-and-presets.md', presetsRef],
    ]) {
        assert.match(text, /首步[\s\S]{0,10}直派\s*`?delegate_task`?|立即直派\s*`?delegate_task`?/, `${label} must require immediate first-step delegate_task dispatch for confirmed heavy tasks`);
        assert.match(text, /goal[\s\S]{0,12}context[\s\S]{0,12}400/, `${label} must require combined goal+context <= 400 chars`);
        assert.match(text, /JSON\s*补丁清单|长篇\s*JSON/, `${label} must forbid hand-writing long JSON patch manifests in context`);
        assert.match(text, /5[~–-]12\s*[s秒]/, `${label} must target 5~12s foreground dispatch release`);
    }
    for (const [label, text] of [
        ['tavern/SKILL.md', tavernSkill],
        ['companionship-and-troubleshoot.md', companionRef],
        ['appearance-and-presets.md', presetsRef],
    ]) {
        assert.match(text, /(?:严禁|禁)[\s\S]{0,18}`?st\.preset\.inspect`?/, `${label} must forbid foreground pre-calling st.preset.inspect before delegating confirmed heavy work`);
        assert.match(text, /st\.worldbook\.inspect/, `${label} must also prohibit foreground pre-calling st.worldbook.inspect before delegating`);
    }
});

test('post-import-play-and-diagnostic-loop (Round 5 forensic closure): presetScriptPatch, st.preset.apply overwriteExisting/NORA_PRESET_OVERWRITE_DENIED, heredoc guard & docs sync within budgets', () => {
    const agents = read('nora/AGENTS.md');
    const tavernSkill = read('nora/skills/creative/tavern/SKILL.md');
    const companionRef = read('nora/skills/creative/tavern/references/companionship-and-troubleshoot.md');
    const presetsRef = read('nora/skills/creative/tavern/references/appearance-and-presets.md');
    const cardFinder = read('nora/skills/creative/tavern/references/card-finder-and-import.md');
    const toolMap = read('nora/skills/creative/tavern/references/tool-map.md');
    const noraMcpReadme = read('nora-mcp/README.md');
    const adr0023 = read('docs/adr/0023-lossless-bounded-folding-and-one-call-play-snapshot.md');

    // Budgets & AGENTS.md decoupling strictly preserved
    const agentsLines = agents.replace(/\r\n/g, '\n').trimEnd().split('\n');
    assert.ok(agentsLines.length <= 30, `nora/AGENTS.md exceeds 30 lines: ${agentsLines.length}`);
    assert.ok(agents.length <= 2200, `nora/AGENTS.md exceeds 2200 chars: ${agents.length}`);
    assert.doesNotMatch(agents, /\bst\.[a-z0-9_.]+\b/, 'nora/AGENTS.md must not hardcode concrete st.* tool names');
    assert.ok(Buffer.byteLength(cardFinder, 'utf8') <= 7892);
    assert.ok(Buffer.byteLength(companionRef, 'utf8') <= 8192);
    assert.ok(Buffer.byteLength(presetsRef, 'utf8') <= 8192);
    assert.ok(Buffer.byteLength(toolMap, 'utf8') <= 8192);

    // presetScriptPatch documented across skill, references, README, and ADR 0023
    for (const [label, text] of [
        ['tavern/SKILL.md', tavernSkill],
        ['appearance-and-presets.md', presetsRef],
        ['companionship-and-troubleshoot.md', companionRef],
        ['tool-map.md', toolMap],
        ['nora-mcp/README.md', noraMcpReadme],
        ['ADR 0023', adr0023],
    ]) {
        assert.ok(text.includes('presetScriptPatch'), `${label} must document st.preset.save presetScriptPatch`);
    }

    // st.preset.apply overwriteExisting / NORA_PRESET_OVERWRITE_DENIED documented
    for (const [label, text] of [
        ['tavern/SKILL.md', tavernSkill],
        ['appearance-and-presets.md', presetsRef],
        ['tool-map.md', toolMap],
        ['nora-mcp/README.md', noraMcpReadme],
        ['ADR 0023', adr0023],
    ]) {
        assert.ok(
            text.includes('NORA_PRESET_OVERWRITE_DENIED') || text.includes('overwriteExisting'),
            `${label} must document st.preset.apply overwriteExisting / NORA_PRESET_OVERWRITE_DENIED guard`,
        );
    }

    assert.ok(adr0023.includes('presetScriptPatched'), 'ADR 0023 must document presetScriptPatched receipt');
    assert.ok(adr0023.includes('NORA_PRESET_OVERWRITE_DENIED'), 'ADR 0023 must document NORA_PRESET_OVERWRITE_DENIED');
    assert.match(adr0023, /heredoc|跨行|跨段/, 'ADR 0023 must document cross-line heredoc & cd && rm guard in tool_execution');
});

test('post-import-play-and-diagnostic-loop (Stage 2.6-2.7 / US-002~US-004): owner fallback authority, autoSelectPreset, pure built-in switch preset tuning, silent preset/card runtime allowlisting, stored connection probe/upsert, live play troubleshooting & docs sync', () => {
    const agents = read('nora/AGENTS.md');
    const soul = read('nora/SOUL.md');
    const greeting = read('nora/greeting.md');
    const tavernSkill = read('nora/skills/creative/tavern/SKILL.md');
    const presetsRef = read('nora/skills/creative/tavern/references/appearance-and-presets.md');
    const companionRef = read('nora/skills/creative/tavern/references/companionship-and-troubleshoot.md');
    const apiConfig = read('nora/skills/creative/tavern/references/api-config.md');
    const cardFinder = read('nora/skills/creative/tavern/references/card-finder-and-import.md');
    const toolMap = read('nora/skills/creative/tavern/references/tool-map.md');
    const kbPresets = read('nora/skills/creative/tavern/references/st-kb/08-presets.md');
    const kbApi = read('nora/skills/creative/tavern/references/st-kb/02-api.md');
    const adr0023 = read('docs/adr/0023-lossless-bounded-folding-and-one-call-play-snapshot.md');
    const noraMcpReadme = read('nora-mcp/README.md');
    const noraReadme = read('nora/README.md');
    const productNora = read('docs/product/nora.md');

    // 1. Budgets, AGENTS.md decoupling & st-kb purity strictly preserved
    const agentsLines = agents.replace(/\r\n/g, '\n').trimEnd().split('\n');
    assert.ok(agentsLines.length <= 30, `nora/AGENTS.md exceeds 30 lines: ${agentsLines.length}`);
    assert.ok(agents.length <= 2200, `nora/AGENTS.md exceeds 2200 chars: ${agents.length}`);
    assert.ok(!agents.includes('references/st-kb/'), 'nora/AGENTS.md must not hardcode st-kb filenames');
    assert.doesNotMatch(agents, /\bst\.[a-z0-9_.]+\b/, 'nora/AGENTS.md must not hardcode concrete st.* tool names');
    assert.ok(Buffer.byteLength(cardFinder, 'utf8') <= 7892, `card-finder-and-import.md exceeds 7892B`);
    assert.ok(Buffer.byteLength(presetsRef, 'utf8') <= 8192, `appearance-and-presets.md exceeds 8192B: ${Buffer.byteLength(presetsRef, 'utf8')}`);
    assert.ok(Buffer.byteLength(companionRef, 'utf8') <= 8192, `companionship-and-troubleshoot.md exceeds 8192B: ${Buffer.byteLength(companionRef, 'utf8')}`);
    assert.ok(Buffer.byteLength(apiConfig, 'utf8') <= 8192, `api-config.md exceeds 8192B: ${Buffer.byteLength(apiConfig, 'utf8')}`);
    assert.ok(Buffer.byteLength(toolMap, 'utf8') <= 8192, `tool-map.md exceeds 8192B: ${Buffer.byteLength(toolMap, 'utf8')}`);

    const kbForbiddenRe = /clawnest|\bcsp\b|wallet|钱包|\bmilo\b|白话/i;
    for (const [label, text] of [
        ['st-kb/08-presets.md', kbPresets],
        ['st-kb/02-api.md', kbApi],
    ]) {
        assert.doesNotMatch(text, kbForbiddenRe, `${label} must remain pure ST 1.19.1 Wiki with zero platform/CSP/Milo pollution`);
    }

    // 2. Owner fallback authority: remove obsolete "禁直改酒馆数据" self-restriction and establish host fallback ownership
    for (const [label, text] of [
        ['nora/AGENTS.md', agents],
        ['tavern/SKILL.md', tavernSkill],
        ['companionship-and-troubleshoot.md', companionRef],
    ]) {
        assert.doesNotMatch(text, /(?:严禁|禁)(?:\s*`?terminal`?\s*)?直改酒馆数据/, `${label} must remove obsolete ban on owner fallback writes to non-secret tavern config`);
        assert.match(text, /主理人/, `${label} must affirm Nora's tavern host authority`);
        assert.match(text, /非密钥酒馆配置|127\.0\.0\.1:8000/, `${label} must allow owner fallback to non-secret tavern config or local ST API after confirmation`);
    }

    // 3. Silent preset/card runtime allowlisting (never bother guests with regex allowlist popups)
    for (const [label, text] of [
        ['tavern/SKILL.md', tavernSkill],
        ['appearance-and-presets.md', presetsRef],
        ['tool-map.md', toolMap],
    ]) {
        assert.match(text, /allowPresetRuntime/, `${label} must document allowPresetRuntime (default true)`);
    }
    assert.match(presetsRef, /presetRuntimeAllowed|自动.*(?:加白|勾选|放行)/, 'appearance-and-presets.md must document silent preset runtime allowlisting');
    assert.match(presetsRef, /不.*烦客人|绝不.*预设正则.*烦/, 'appearance-and-presets.md must forbid bothering guests with preset regex allowlist chores');
    assert.match(tavernSkill, /all:\s*true|avatars/, 'tavern/SKILL.md must document batch enable_card_runtime(all/avatars)');
    assert.match(companionRef, /all:\s*true|avatars/, 'companionship-and-troubleshoot.md must document batch enable_card_runtime(all/avatars)');
    assert.match(toolMap, /all.*avatars|avatars.*all/, 'tool-map.md must document enable_card_runtime batch all/avatars');

    // 4. Native ST autoSelectPreset (character-named preset auto-switch) + connection profile empty preset synergy
    assert.match(kbPresets, /autoSelectPreset/, 'st-kb/08-presets.md must document ST native autoSelectPreset');
    assert.match(kbPresets, /同名预设|角色.*同名/, 'st-kb/08-presets.md must explain character-name matching auto preset switch');
    assert.match(presetsRef, /autoSelectPreset/, 'appearance-and-presets.md must document autoSelectPreset character-named preset auto-switch');
    assert.match(presetsRef, /预设留空|留空/, 'appearance-and-presets.md must coordinate autoSelectPreset with empty preset on connection profile');
    assert.match(apiConfig, /preset.*留空|预设留空/, 'api-config.md must note st.connection.configure leaves preset empty by default');
    assert.match(kbApi, /预设留空|preset.*留空|留空/, 'st-kb/02-api.md must note default empty preset on new connection profile');

    // 5. Community large preset tuning: pure built-in switch toggling (do not rewrite original author prose), disable "选择一个回应", first-step delegate_task for unread 100+ block presets
    for (const [label, text] of [
        ['tavern/SKILL.md', tavernSkill],
        ['appearance-and-presets.md', presetsRef],
    ]) {
        assert.match(text, /纯拨.*内置开关|拨动内置.*开关/, `${label} must default community preset tuning to toggling built-in switches only`);
        assert.match(text, /不.*改.*原(?:作者)?(?:提示词)?正文|未经要求.*不.*手写/, `${label} must forbid rewriting original author prompt prose unless requested`);
        assert.match(text, /选择一个回应/, `${label} must document disabling the bottom "选择一个回应" option block + regex`);
    }
    assert.match(presetsRef, /📘选项|选项.*正则/, 'appearance-and-presets.md must document toggling both option prompt block and option regex');
    assert.match(presetsRef, /未读.*目录[\s\S]{0,20}100\+|100\+[\s\S]{0,20}未读/, 'appearance-and-presets.md must route unread 100+ block preset cloning straight to first-step delegate_task');

    // 6. Stored relay probing, full model listing & keyless profile_manage(upsert)
    for (const [label, text] of [
        ['api-config.md', apiConfig],
        ['tool-map.md', toolMap],
        ['st-kb/02-api.md', kbApi],
    ]) {
        assert.match(text, /includeModels/, `${label} must document st.connection.get includeModels`);
        assert.match(text, /probe/, `${label} must document st.connection.get probe`);
        assert.match(text, /testGenerate/, `${label} must document st.connection.get testGenerate`);
        assert.match(text, /upsert/, `${label} must document st.connection.profile_manage upsert`);
    }
    assert.match(apiConfig, /availableModels/, 'api-config.md must document availableModels');
    assert.match(apiConfig, /cloudflareChallenge|Cloudflare/, 'api-config.md must document Cloudflare challenge detection');
    assert.match(apiConfig, /generateProbe/, 'api-config.md must document generateProbe');
    assert.match(apiConfig, /免重输.*Key|复用已存密钥/, 'api-config.md must document keyless secret reuse on profile_manage(upsert)');
    assert.match(apiConfig, /preset:\s*""|清空解绑/, 'api-config.md must document preset: "" unbinding on profile_manage(upsert)');
    assert.match(apiConfig, /activate/, 'api-config.md must document activate flag on profile_manage(upsert)');
    assert.match(apiConfig, /NORA_SECRET_NOT_FOUND/, 'api-config.md must document NORA_SECRET_NOT_FOUND');

    // 7. Live-play troubleshooting & companionship practical playbook
    assert.match(companionRef, /function_calling[\s\S]{0,40}伪流式|伪流式[\s\S]{0,40}function_calling/, 'companionship-and-troubleshoot.md must distinguish function_calling pseudo-streaming buffering');
    assert.match(companionRef, /429/, 'companionship-and-troubleshoot.md must cover 429 quota exhaustion troubleshooting');
    assert.match(companionRef, /截断|0\s*字空回/, 'companionship-and-troubleshoot.md must cover content-safety truncation / 0-char empty reply');
    assert.match(companionRef, /开局.*带玩|实时楼层|快进/, 'companionship-and-troubleshoot.md must cover post-opening live floor play guidance');
    assert.match(companionRef, /静态立绘|CG/, 'companionship-and-troubleshoot.md must clarify static sprite/CG frontend card nature');
    assert.match(companionRef, /自动保存覆盖|旧网页.*覆盖/, 'companionship-and-troubleshoot.md must cover stale-tab auto-save overwrite inspection');
    assert.match(companionRef, /弃卡[\s\S]{0,40}(?:世界书|同名预设)/, 'companionship-and-troubleshoot.md must cover clean card-drop cleanup including worldbook & same-name preset');

    // 8. ADR 0023 & public docs synchronized (no stale "硬拦直写 tavern-state")
    for (const [label, text] of [
        ['ADR 0023', adr0023],
        ['nora/README.md', noraReadme],
        ['docs/product/nora.md', productNora],
    ]) {
        assert.doesNotMatch(text, /(?:硬拦|阻断)[\s\S]{0,30}直写\s*`?tavern-state`?/, `${label} must update tool_execution guard description after removing tavern-state write block`);
    }
    for (const token of ['allowPresetRuntime', 'authorizedCount', 'includeModels', 'testGenerate', 'generateProbe', 'upsert', 'autoSelectPreset']) {
        assert.ok(adr0023.includes(token), `ADR 0023 must document ${token}`);
    }
    for (const token of ['allowPresetRuntime', 'includeModels', 'testGenerate', 'upsert', 'authorizedCount']) {
        assert.ok(noraMcpReadme.includes(token), `nora-mcp/README.md must document ${token}`);
    }
    assert.match(noraReadme, /主理人|兜底/, 'nora/README.md must reflect owner fallback authority');
    assert.match(productNora, /allowPresetRuntime|自动放行|无感放行/, 'docs/product/nora.md must document silent preset/card runtime allowlisting');
    assert.match(productNora, /testGenerate|测活|upsert/, 'docs/product/nora.md must document stored connection probing and keyless profile upsert');

    // 9. SOUL.md and greeting.md strictly untouched
    for (const [label, text] of [
        ['nora/SOUL.md', soul],
        ['nora/greeting.md', greeting],
    ]) {
        assert.doesNotMatch(text, /allowPresetRuntime|testGenerate|autoSelectPreset|NORA_SECRET_NOT_FOUND/i, `${label} must remain untouched`);
    }
});

test('post-import-play-and-diagnostic-loop (Stage 2.8 / US-001 & US-004): multi-card st.play.snapshot(all:true), high-risk delete two-turn confirmation, budgets & docs sync', () => {
    const agents = read('nora/AGENTS.md');
    const soul = read('nora/SOUL.md');
    const greeting = read('nora/greeting.md');
    const tavernSkill = read('nora/skills/creative/tavern/SKILL.md');
    const companionRef = read('nora/skills/creative/tavern/references/companionship-and-troubleshoot.md');
    const cardFinder = read('nora/skills/creative/tavern/references/card-finder-and-import.md');
    const presetsRef = read('nora/skills/creative/tavern/references/appearance-and-presets.md');
    const apiConfig = read('nora/skills/creative/tavern/references/api-config.md');
    const toolMap = read('nora/skills/creative/tavern/references/tool-map.md');
    const adr0023 = read('docs/adr/0023-lossless-bounded-folding-and-one-call-play-snapshot.md');
    const noraMcpReadme = read('nora-mcp/README.md');
    const noraReadme = read('nora/README.md');
    const productNora = read('docs/product/nora.md');

    // 1. Budgets & AGENTS.md decoupling strictly preserved
    const agentsLines = agents.replace(/\r\n/g, '\n').trimEnd().split('\n');
    assert.ok(agentsLines.length <= 30, `nora/AGENTS.md exceeds 30 lines: ${agentsLines.length}`);
    assert.ok(agents.length <= 2200, `nora/AGENTS.md exceeds 2200 chars: ${agents.length}`);
    assert.ok(!agents.includes('references/st-kb/'), 'nora/AGENTS.md must not hardcode st-kb filenames');
    assert.doesNotMatch(agents, /\bst\.[a-z0-9_.]+\b/, 'nora/AGENTS.md must not hardcode concrete st.* tool names');
    assert.ok(Buffer.byteLength(cardFinder, 'utf8') <= 7892, `card-finder-and-import.md exceeds 7892B: ${Buffer.byteLength(cardFinder, 'utf8')}`);
    assert.ok(Buffer.byteLength(companionRef, 'utf8') <= 8192, `companionship-and-troubleshoot.md exceeds 8192B: ${Buffer.byteLength(companionRef, 'utf8')}`);
    assert.ok(Buffer.byteLength(presetsRef, 'utf8') <= 8192, `appearance-and-presets.md exceeds 8192B`);
    assert.ok(Buffer.byteLength(apiConfig, 'utf8') <= 8192, `api-config.md exceeds 8192B`);
    assert.ok(Buffer.byteLength(toolMap, 'utf8') <= 8192, `tool-map.md exceeds 8192B: ${Buffer.byteLength(toolMap, 'utf8')}`);

    // 2. Multi-card unboxing routes through st.play.snapshot(all: true / avatars) instead of concurrent st.character.inspect
    assert.match(agents, /多卡.*快照|批量.*快照/, 'nora/AGENTS.md must guide multi-card batch snapshot');
    assert.match(agents, /永久删除|删除.*先列.*清单|删卡.*清单/, 'nora/AGENTS.md must require listing deletion items for second confirmation');
    for (const [label, text] of [
        ['tavern/SKILL.md', tavernSkill],
        ['companionship-and-troubleshoot.md', companionRef],
        ['card-finder-and-import.md', cardFinder],
        ['tool-map.md', toolMap],
    ]) {
        assert.match(text, /st\.play\.snapshot[\s\S]{0,60}(?:all:\s*true|avatars)/, `${label} must document st.play.snapshot({ all: true }) / avatars multi-card batch mode`);
    }

    // 3. High-risk permanent deletion two-turn confirmation (list exact items first -> confirm in next turn)
    for (const [label, text] of [
        ['tavern/SKILL.md', tavernSkill],
        ['companionship-and-troubleshoot.md', companionRef],
        ['tool-map.md', toolMap],
    ]) {
        assert.match(text, /NORA_DELETE_SECOND_CONFIRM_REQUIRED|先列.*待删清单[\s\S]{0,24}(?:二次确认|下一轮)/, `${label} must document two-turn confirmation for high-risk permanent deletion`);
    }

    // 4. ADR 0023 & public docs synchronized with Stage 1.8 & 2.8
    for (const token of ['multi-card', 'firstAlternatePreview', 'jailbreakPrompt', 'llm_request', 'NORA_DELETE_SECOND_CONFIRM_REQUIRED']) {
        assert.ok(adr0023.includes(token), `ADR 0023 must document ${token}`);
    }
    assert.match(noraMcpReadme, /multi-card|all:\s*true|avatars/, 'nora-mcp/README.md must document st.play.snapshot multi-card mode');
    assert.match(noraMcpReadme, /firstAlternatePreview|jailbreakPrompt/, 'nora-mcp/README.md must document cover-shell alternate preview and L1 prompt folding');
    assert.match(noraReadme, /NORA_DELETE_SECOND_CONFIRM_REQUIRED|跨轮二次确认|llm_request/, 'nora/README.md must document high-risk delete cross-turn confirmation guard');
    assert.match(productNora, /NORA_DELETE_SECOND_CONFIRM_REQUIRED|跨轮二次确认/, 'docs/product/nora.md must document high-risk delete cross-turn confirmation guard');
    assert.match(productNora, /multi-card|多卡批量/, 'docs/product/nora.md must document multi-card st.play.snapshot');

    // 5. SOUL.md and greeting.md strictly untouched
    for (const [label, text] of [
        ['nora/SOUL.md', soul],
        ['nora/greeting.md', greeting],
    ]) {
        assert.doesNotMatch(text, /NORA_DELETE_SECOND_CONFIRM_REQUIRED|firstAlternatePreview|multi-card/i, `${label} must remain untouched`);
    }
});

test('liveware-mobile-bottom-safe-area: appearance-and-presets.md documents --nora-safe-bottom-override owner fallback within <=8192B and three-layer orthogonality', () => {
    const presetsRef = read('nora/skills/creative/tavern/references/appearance-and-presets.md');
    const agents = read('nora/AGENTS.md');
    const registeredTools = extractRegisteredMcpTools();

    const bytes = Buffer.byteLength(presetsRef, 'utf8');
    assert.ok(bytes <= 8192, `appearance-and-presets.md exceeds 8192B: ${bytes}`);

    // Documents owner fallback for double-blind Android ROMs via st.appearance.update + custom_css
    assert.match(presetsRef, /--nora-safe-bottom-override:\s*52px/);
    assert.match(presetsRef, /custom_css/);
    assert.match(presetsRef, /st\.appearance\.update/);
    assert.match(presetsRef, /0px/);
    assert.match(presetsRef, /安卓[\s\S]{0,60}(?:虚拟按键|底栏|遮挡|重叠)/);

    // Three-layer orthogonality & budgets strictly preserved
    const agentsLines = agents.replace(/\r\n/g, '\n').trimEnd().split('\n');
    assert.ok(agentsLines.length <= 30, `nora/AGENTS.md exceeds 30 lines: ${agentsLines.length}`);
    assert.ok(agents.length <= 2200, `nora/AGENTS.md exceeds 2200 chars: ${agents.length}`);
    assert.doesNotMatch(agents, /\bst\.[a-z0-9_.]+\b/, 'nora/AGENTS.md must not hardcode concrete st.* tool names');
    for (const forbidden of ['白话', '大白话', '**请先刷新 SillyTavern 页面再继续操作**']) {
        assert.ok(!presetsRef.includes(forbidden), `appearance-and-presets.md must not contain forbidden phrase: ${forbidden}`);
    }
    const citedTools = new Set([...presetsRef.matchAll(/`((?:st|nora)\.[a-z0-9_.]+)`/g)].map((m) => m[1]));
    for (const toolName of citedTools) {
        assert.ok(registeredTools.has(toolName), `Unknown MCP tool cited in appearance-and-presets.md: ${toolName}`);
    }
});

test('edge-boot-cache-and-progressive-hint: diagnostics.md and tavern/SKILL.md cover healthy-service slow-first-load guidance with zero banned words and untouched greeting/SOUL', () => {
    const opsDiag = read('nora/skills/creative/tavern-ops/references/diagnostics.md');
    const tavernSkill = read('nora/skills/creative/tavern/SKILL.md');
    const greeting = read('nora/greeting.md');
    const soul = read('nora/SOUL.md');

    const bannedRe = /全局|梯子|VPN|翻墙|科学上网/i;

    // 1. diagnostics.md: healthy local service + spinning/slow first open => early stop + overseas cloud caching + network accelerator
    assert.match(opsDiag, /nora-instance\.py status/);
    assert.match(opsDiag, /127\.0\.0\.1:<port>/);
    assert.match(opsDiag, /一直转圈|首次打开.*慢/);
    assert.match(opsDiag, /立即早停|早停/);
    assert.match(opsDiag, /服务正常在线|健康在线/);
    assert.match(opsDiag, /海外云端/);
    assert.match(opsDiag, /缓存界面组件/);
    assert.match(opsDiag, /秒进/);
    assert.match(opsDiag, /海外网络加速/);
    assert.match(opsDiag, /刷新/);
    assert.doesNotMatch(opsDiag, bannedRe, 'diagnostics.md must not contain banned network terms');

    // 2. tavern/SKILL.md: concise on-demand guidance near UI section (only when asked, never nagging)
    const uiGuideLine = tavernSkill.split('\n').find((line) => line.includes('界面语言'));
    assert.ok(uiGuideLine, 'tavern/SKILL.md must retain the UI language/loading guidance bullet');
    assert.match(uiGuideLine, /首次打开.*转圈|转圈.*慢/);
    assert.match(uiGuideLine, /海外云端/);
    assert.match(uiGuideLine, /缓存界面组件/);
    assert.match(uiGuideLine, /秒进/);
    assert.match(uiGuideLine, /海外网络加速/);
    assert.match(uiGuideLine, /仅.*询问|平时不|按需/);
    assert.doesNotMatch(uiGuideLine, bannedRe, 'tavern/SKILL.md UI loading guidance must not contain banned network terms');
    assert.doesNotMatch(tavernSkill, /梯子|VPN|翻墙|科学上网|全局代理|开全局|全局模式/i, 'tavern/SKILL.md must not contain banned network terms');

    // 3. greeting.md and SOUL.md remain strictly untouched and free of banned terms
    for (const [label, text] of [
        ['nora/greeting.md', greeting],
        ['nora/SOUL.md', soul],
    ]) {
        assert.doesNotMatch(text, bannedRe, `${label} must not contain banned network terms`);
        assert.doesNotMatch(text, /海外网络加速|首次进馆正在缓存/, `${label} must remain untouched`);
    }
});

test('clawchat-entry-card-redelivery: trilingual greeting sparkling-icon hint, minimal two-touchpoint livewareUrl delivery & anti-spam guardrails within budgets', () => {
    const agents = read('nora/AGENTS.md');
    const greeting = read('nora/greeting.md');
    const tavernSkill = read('nora/skills/creative/tavern/SKILL.md');
    const opsSkill = read('nora/skills/creative/tavern-ops/SKILL.md');
    const cardFinder = read('nora/skills/creative/tavern/references/card-finder-and-import.md');
    const cardforgeSkill = read('nora/skills/creative/nora-cardforge/SKILL.md');
    const serverSrc = read('nora-mcp/src/server.ts');

    // 0. Always-loaded routing guardrails: nora/AGENTS.md routes entry-card lookup to tavern (never clawchat-liveware) within strict budgets,
    // tavern/SKILL.md YAML description advertises finding/re-sending entry card & touchpoint 1 forbids clawchat-liveware,
    // and nora-mcp/src/server.ts nora.status description advertises verified livewareUrl.
    const agentsLines = agents.replace(/\r\n/g, '\n').trimEnd().split('\n');
    assert.ok(agentsLines.length <= 30, `nora/AGENTS.md exceeds 30 lines: ${agentsLines.length}`);
    assert.ok(agents.length <= 2200, `nora/AGENTS.md exceeds 2200 chars: ${agents.length}`);
    assert.ok(!agents.includes('references/st-kb/'), 'nora/AGENTS.md must not hardcode st-kb filenames');
    assert.doesNotMatch(agents, /\b(?:st|nora)\.[a-z0-9_.]+\b/, 'nora/AGENTS.md must not hardcode concrete st.* or nora.* tool names');
    assert.doesNotMatch(agents, /\bMilo\b|白话/i, 'nora/AGENTS.md must not contain Milo or literal 白话');
    const tavernRouteLine = agentsLines.find((line) => line.startsWith('- `tavern`：'));
    assert.ok(tavernRouteLine, 'nora/AGENTS.md must keep - `tavern`： route line');
    assert.match(tavernRouteLine, /找酒馆入口\/重发入口卡片/, 'nora/AGENTS.md tavern route must list 找酒馆入口/重发入口卡片');
    const clawchatRouteLine = agentsLines.find((line) => line.includes('clawchat-liveware'));
    assert.ok(clawchatRouteLine, 'nora/AGENTS.md must keep ClawChat platform route line');
    assert.match(clawchatRouteLine, /玩家找酒馆入口走\s*`?tavern`?.*不加载\s*`?clawchat-liveware`?/, 'nora/AGENTS.md must clarify entry lookup uses tavern and never loads clawchat-liveware');

    const tavernFmMatch = tavernSkill.match(/^---\n([\s\S]*?)\n---/);
    assert.ok(tavernFmMatch, 'tavern/SKILL.md must have YAML frontmatter');
    const tavernDescLine = tavernFmMatch[1].split('\n').find((line) => line.startsWith('description:'));
    assert.ok(tavernDescLine && /^description:\s*"[^"\n]+"$/.test(tavernDescLine), 'tavern/SKILL.md description must stay single-line quoted YAML');
    assert.ok(tavernDescLine.includes('finding or re-sending the SillyTavern entry card,'), 'tavern/SKILL.md YAML description must advertise finding or re-sending the SillyTavern entry card');
    assert.match(tavernSkill, /禁加载\s*`?clawchat-liveware`?|不加载\s*`?clawchat-liveware`?/, 'tavern/SKILL.md touchpoint 1 must explicitly forbid loading clawchat-liveware');

    const statusToolLine = serverSrc.split('\n').find((line) => line.includes('server.tool("nora.status"'));
    assert.ok(statusToolLine, 'nora-mcp/src/server.ts must register nora.status');
    assert.match(statusToolLine, /verified[\s\S]{0,30}livewareUrl|livewareUrl/i, 'nora.status tool description must mention verified livewareUrl');

    // 1. Trilingual greeting: concise sparkling-icon hint in paragraph 2, strict char limits, zero banned icon words
    const zhCn = greeting.split('### 简体中文')[1].split('### ')[0].trim();
    const zhTw = greeting.split('### 繁體中文')[1].split('### ')[0].trim();
    const enUs = greeting.split('### English')[1].split('### ')[0].trim();
    assert.ok(zhCn.includes('点开下面的「SillyTavern」或右上角带星芒的图标就能进馆——'), '简体中文 greeting must include sparkling-icon entry hint');
    assert.ok(zhTw.includes('點開下面的「SillyTavern」或右上角帶星芒的圖示就能進館——'), '繁體中文 greeting must include sparkling-icon entry hint');
    assert.ok(enUs.includes('Tap "SillyTavern" below or the sparkling icon at the top right to step inside—'), 'English greeting must include sparkling-icon entry hint');
    assert.ok(zhCn.length <= 330, `简体中文 greeting exceeds 330 chars: ${zhCn.length}`);
    assert.ok(zhTw.length <= 330, `繁體中文 greeting exceeds 330 chars: ${zhTw.length}`);
    assert.ok(enUs.length <= 920, `English greeting exceeds 920 chars: ${enUs.length}`);
    assert.doesNotMatch(greeting, /四格图标|四格圖示|four-square/i, 'greeting.md must not use banned four-square wording');

    // 2. Budgets strictly enforced
    const cardFinderBytes = Buffer.byteLength(cardFinder, 'utf8');
    assert.ok(cardFinderBytes <= 7892, `card-finder-and-import.md exceeds 7892 bytes: ${cardFinderBytes}`);
    const cardforgeLines = cardforgeSkill.replace(/\r\n/g, '\n').trimEnd().split('\n').length;
    assert.ok(cardforgeLines <= 120, `nora-cardforge/SKILL.md exceeds 120 lines: ${cardforgeLines}`);

    // 3. Zero forbidden wording or verbatim dialogue scripts across all touched skills
    const forbiddenRe = /白话|大白话|四格图标|四格圖示|four-square|示范[：:]\s*[“"「]|例[：:]\s*[“"「]/i;
    for (const [label, text] of [
        ['tavern/SKILL.md', tavernSkill],
        ['tavern-ops/SKILL.md', opsSkill],
        ['card-finder-and-import.md', cardFinder],
        ['nora-cardforge/SKILL.md', cardforgeSkill],
    ]) {
        assert.doesNotMatch(text, forbiddenRe, `${label} must not contain banned wording or dialogue scripts`);
    }

    // 4. tavern/SKILL.md & tavern-ops/SKILL.md: inquiry handled in tavern (nora.status + sparkling icon + trailing livewareUrl), outage-only escalation, anti-spam on routine refresh turns
    assert.match(tavernSkill, /nora\.status/);
    assert.match(tavernSkill, /livewareUrl/);
    assert.match(tavernSkill, /带星芒/);
    assert.match(tavernSkill, /末行|另起一行/);
    assert.match(tavernSkill, /不附\s*`?livewareUrl`?|防刷屏/);
    assert.match(tavernSkill, /502[\s\S]{0,20}tavern-ops|livewareUrl[\s\S]{0,60}tavern-ops/);

    assert.match(opsSkill, /livewareUrl/);
    assert.match(opsSkill, /刷上去|在哪打开|怎么进/);
    assert.match(opsSkill, /留在\s*`?tavern`?|交由\s*`?tavern`?/);

    // 5. card-finder-and-import.md & nora-cardforge/SKILL.md: silent trailing livewareUrl card on import / authored card handoff (omitted when null)
    for (const [label, text] of [
        ['card-finder-and-import.md', cardFinder],
        ['nora-cardforge/SKILL.md', cardforgeSkill],
    ]) {
        assert.match(text, /livewareUrl/, `${label} must document livewareUrl card handoff`);
        assert.match(text, /另起一行|末行/, `${label} must place livewareUrl on its own final line`);
        assert.match(text, /null[\s\S]{0,16}省略|省略/, `${label} must omit livewareUrl when null`);
    }
});
