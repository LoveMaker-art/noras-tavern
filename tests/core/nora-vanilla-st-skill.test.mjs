import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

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
        'model-provider-config',
        'nora-cardforge',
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

test('tavern main skill promotes vanilla ST 2.0 and links references/vanilla-st.md with real MCP tools', () => {
    const skill = read('nora/skills/creative/tavern/SKILL.md');
    const refPath = 'nora/skills/creative/tavern/references/vanilla-st.md';

    assert.match(skill, /references\/vanilla-st\.md/);
    assert.match(skill, /原版 SillyTavern|vanilla SillyTavern/i);
    assert.match(skill, /\*\*请先刷新 SillyTavern 页面再继续操作\*\*/);
    assert.ok(fs.existsSync(path.join(root, refPath)), 'references/vanilla-st.md must exist');

    const vanillaRef = read(refPath);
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
        assert.ok(vanillaRef.includes(toolName), `references/vanilla-st.md must document ${toolName}`);
    }

    // Every st.* or nora.* tool referenced in vanilla-st.md must be a real registered MCP tool
    const citedTools = new Set([...vanillaRef.matchAll(/`((?:st|nora)\.[a-z0-9_.]+)`/g)].map((m) => m[1]));
    for (const toolName of citedTools) {
        assert.ok(registeredTools.has(toolName), `Unknown MCP tool cited in references/vanilla-st.md: ${toolName}`);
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
    assert.match(compat, /nora-vanilla-st-1\.19\.0\.tar\.gz/);
    assert.match(compat, /NORA_MCP_RUNTIME_MODE/);
    assert.match(compat, /NORA_MCP_HERMES_HOME/);
    assert.match(compat, /tavern-state\/native/);
    assert.match(compat, /apps\/tavern-runtime/);
    assert.match(compat, /nora-skill-library/);
});
