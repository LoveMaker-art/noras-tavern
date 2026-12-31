import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertSafeReleasePath, releaseModuleFor } from '../../tooling/release/release-source.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function readText(relPath) {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

function walkFiles(dir, { excludeDirs = new Set(['node_modules', '__pycache__', '.git']) } = {}) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  const visit = current => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      if (excludeDirs.has(entry.name)) continue;
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) visit(full);
      else if (entry.isFile()) out.push(full);
    }
  };
  visit(dir);
  return out.sort();
}

function extractFirstSentence(description) {
  // Match Hermes _SENTENCE_END_RE: sentence-ending punctuation followed by whitespace or end-of-string
  const match = description.match(/^[\s\S]*?(?:[.!?](?=\s|$)|[。！？])/);
  return match ? match[0] : description;
}

const EXPECTED_55_TOOLS = [
  'nora.persona.soul',
  'nora.status',
  'nora.telemetry.manage',
  'st.advanced_ui.manage',
  'st.appearance.get',
  'st.appearance.update',
  'st.assets.manage',
  'st.background.manage',
  'st.card.create',
  'st.card.preflight',
  'st.card.public',
  'st.character.import',
  'st.character.inspect',
  'st.character.list',
  'st.character.manage',
  'st.character.update',
  'st.chat.authors_note',
  'st.chat.manage',
  'st.chat.read_recent',
  'st.chat.search',
  'st.config.inspect',
  'st.connection.configure',
  'st.connection.get',
  'st.connection.profile_manage',
  'st.databank.manage',
  'st.extension.manage',
  'st.extension.registry',
  'st.gallery.manage',
  'st.group.manage',
  'st.ledger.manage',
  'st.ledger.read',
  'st.logs.read',
  'st.play.snapshot',
  'st.preset.inspect',
  'st.preset.list',
  'st.preset.manage',
  'st.preset.save',
  'st.quick_reply.manage',
  'st.regex.manage',
  'st.regex.registry',
  'st.snapshot.manage',
  'st.sprites.manage',
  'st.summarize.manage',
  'st.tag.manage',
  'st.theme.manage',
  'st.tokenizer.count',
  'st.translate.manage',
  'st.user_persona.manage',
  'st.variables.manage',
  'st.vectors.manage',
  'st.worldbook.entry',
  'st.worldbook.inspect',
  'st.worldbook.list',
  'st.worldbook.manage',
  'st.worldbook.settings',
];

const INLINE_SIGNATURE_TOOLS = [
  'nora.status',
  'st.play.snapshot',
  'st.character.list',
  'st.character.import',
  'st.card.preflight',
  'st.worldbook.list',
  'st.preset.list',
  'st.connection.get',
  'st.chat.read_recent',
  'st.ledger.read',
  'st.appearance.get',
  'st.extension.registry',
  'st.logs.read',
];

const ACTIVE_SKILLS = [
  'creative/tavern',
  'creative/nora-cardforge',
  'system/nora-model-config',
  'system/nora-updater',
];

// ---------------------------------------------------------------------------
// Gate 1: Resident top-layer lightness & zero scripted slogans / internal jargon
// ---------------------------------------------------------------------------
test('Gate 1: nora/AGENTS.md <= 1,500 UTF-8 bytes and zero customer-service slogans or internal JSON fields', () => {
  const agentsPath = path.join(ROOT, 'nora/AGENTS.md');
  assert.ok(fs.existsSync(agentsPath), 'nora/AGENTS.md must exist');
  const raw = fs.readFileSync(agentsPath);
  const text = raw.toString('utf8');

  assert.ok(raw.length <= 1500, `nora/AGENTS.md must be <= 1500 UTF-8 bytes, got ${raw.length}`);
  assert.equal(text.trimEnd().split(/\r?\n/).length, 15, 'nora/AGENTS.md must remain exact 15 lines');
  const cjkCount = (text.match(/[\u4e00-\u9fff]/g) || []).length;
  assert.ok(cjkCount <= 600, `nora/AGENTS.md must be <= 600 CJK chars, got ${cjkCount}`);

  for (const required of [
    '127.0.0.1:8000',
    'nora-instance.json',
    'st_wiki_search',
    'st-mcp',
    'SOUL.md',
    '英文键名',
    '内部档位 ID',
    '找卡渠道',
    '严格依已核事实作答',
    '无卡新人起手',
    '不知玩啥',
    '空馆',
    '首次调工具查改排障同条正文必先温声应一句短话（勿留空）',
    '严禁直改 `.png` 或盲扫源码',
  ]) {
    assert.ok(text.includes(required), `nora/AGENTS.md must retain top-level invariant ${required}`);
  }

  for (const forbidden of [
    '已接收（不回显）',
    '别在旧页面点保存',
    '刷新前别在旧页面点保存',
    '待下轮确认',
    '随时可查可改可删',
    'reloadRequired',
    'confirm',
    'verified',
    'allowModelCall',
    'NORA_DELETE_SECOND_CONFIRM_REQUIRED',
    'NORA_SLEEP_BLOCKED',
    'clawchat-liveware',
  ]) {
    assert.ok(!text.includes(forbidden), `nora/AGENTS.md must not contain forbidden phrase/field: ${forbidden}`);
  }

  const voiceEcho = readText('nora/plugins/nora-voice-echo/__init__.py');
  for (const forbidden of ['工具纪律', '无状态图标', 'reloadRequired', 'confirm']) {
    assert.ok(!voiceEcho.includes(forbidden), `nora-voice-echo must not contain meta-jargon: ${forbidden}`);
  }

  const voiceFiles = [
    'nora/SOUL.md',
    'nora/AGENTS.md',
    'nora/greeting.md',
    'nora/plugins/nora-voice-echo/__init__.py',
    ...ACTIVE_SKILLS.map(skill => `nora/skills/${skill}/SKILL.md`),
  ];
  for (const relPath of voiceFiles) {
    const content = readText(relPath);
    for (const banned of ['♪', '像同好', '日常话']) {
      assert.ok(!content.includes(banned), `${relPath} must not contain voice-polluting token: ${banned}`);
    }
  }

  for (const relPath of ['nora/SOUL.md', 'nora/skills/creative/tavern/SKILL.md']) {
    const content = readText(relPath);
    assert.ok(!content.includes('去吧，慢看。'), `${relPath} must not hardcode literal farewell catchphrase: 去吧，慢看。`);
  }
});

// ---------------------------------------------------------------------------
// Gate 2: 100% physical deletion of 1.x legacy code, tools, skills & stubs
// ---------------------------------------------------------------------------
test('Gate 2: nora/ and nora-mcp/src/ contain zero 1.x legacy artifacts or iron-gate codes', () => {
  const retiredPaths = [
    'nora/skills/system/tavern-updater',
    'nora/skills/creative/nora-skill-library',
    'nora/skills/creative/tavern-ops',
    'nora/skills/creative/tavern/references',
    'nora/skills/system/nora-updater/references',
    'nora/skills/creative/nora-cardforge/scripts/starter-story.py',
    'nora/skills/creative/nora-cardforge/resources/starter-stories',
    'nora/skills/creative/nora-cardforge/references/legacy-nt-authoring.md',
    'nora/skills/creative/nora-cardforge/src/install',
    'nora/skills/creative/nora-cardforge/src/project/world-authoring.js',
    'tests/deployment/verify_starter_stories.py',
  ];
  for (const rel of retiredPaths) {
    assert.ok(!fs.existsSync(path.join(ROOT, rel)), `Retired 1.x path must be physically deleted: ${rel}`);
  }

  const forbiddenPatterns = [
    /\bnora\.world\./,
    /\btavern-updater\b/,
    /\bnora-skill-library\b/,
    /\blegacy-nt-authoring\b/,
    /\bstarter-stories\b/,
    /runtimeMode\s*===\s*["']legacy["']/,
    /\/api\/nora-worlds-v2\//,
    /\bCONFIRMATION_REQUIRED\b/,
    /\bNORA_DELETE_SECOND_CONFIRM_REQUIRED\b/,
    /\bNORA_SLEEP_BLOCKED\b/,
    /\bNORA_SECRET_ACCESS_BLOCKED\b/,
    /\bNORA_HOST_CONFIG_WRITE_BLOCKED\b/,
    /nora-world-card\/2/,
    /nora-mvu\/1/,
    /世界卡2/,
  ];

  const scanDirs = [path.join(ROOT, 'nora'), path.join(ROOT, 'nora-mcp/src')];
  for (const dir of scanDirs) {
    for (const file of walkFiles(dir)) {
      if (!/\.(?:md|ts|js|mjs|cjs|py|json|ya?ml)$/.test(file)) continue;
      const rel = path.relative(ROOT, file);
      const text = fs.readFileSync(file, 'utf8');
      for (const pattern of forbiddenPatterns) {
        assert.ok(!pattern.test(text), `Forbidden 1.x/iron-gate pattern ${pattern} found in ${rel}`);
      }
    }
  }
});

// ---------------------------------------------------------------------------
// Gate 3: st-mcp exact 55 orthogonal self-describing tools & passive reload pill
// ---------------------------------------------------------------------------
test('Gate 3: st-mcp registers exact 55 orthogonal tools with <=80 char summaries, inline signatures, and passive edge pill', () => {
  const serverSrc = readText('nora-mcp/src/server.ts');
  assert.ok(
    serverSrc.includes('server.tool("nora.status"'),
    'nora.status must keep single-line server.tool("nora.status" registration',
  );

  // Extract every server.tool("<name>", "<desc>", ...) registration
  const toolRegex = /server\.tool\(\s*"([^"]+)",\s*"((?:[^"\\]|\\.)*)"/g;
  const registered = new Map();
  let match;
  while ((match = toolRegex.exec(serverSrc)) !== null) {
    const [, name, rawDesc] = match;
    const desc = JSON.parse(`"${rawDesc}"`);
    assert.ok(!registered.has(name), `Duplicate tool registration: ${name}`);
    registered.set(name, desc);
  }

  assert.equal(registered.size, 55, `st-mcp must expose exact 55 tools, got ${registered.size}`);
  assert.deepEqual(
    [...registered.keys()].sort(),
    [...EXPECTED_55_TOOLS].sort(),
    'Registered tool set must match exact 55-tool orthogonal contract',
  );

  for (const [name, desc] of registered.entries()) {
    const first = extractFirstSentence(desc);
    assert.ok(
      first.length <= 80,
      `Tool ${name} first sentence exceeds 80 chars (${first.length}): ${first}`,
    );
  }

  for (const name of INLINE_SIGNATURE_TOOLS) {
    const first = extractFirstSentence(registered.get(name) || '');
    assert.ok(
      first.includes('{'),
      `High-frequency tool ${name} must inline its call signature in first sentence: ${first}`,
    );
  }
  assert.equal(
    extractFirstSentence(registered.get('st.config.inspect') || ''),
    'Search unknown UI text/widgets/scripts across ST ({query}) or inspect config.',
    'st.config.inspect first sentence must explicitly name unknown UI text/widgets/scripts with {query}',
  );

  const policySrc = readText('nora-mcp/src/tool-policy.ts');
  assert.ok(!policySrc.includes('CONFIRMATION_REQUIRED'), 'tool-policy.ts must not enforce CONFIRMATION_REQUIRED');
  assert.ok(policySrc.includes('NORA_READ_ONLY_DENIED'), 'tool-policy.ts must preserve read-only mode protection');

  const auditSrc = readText('nora-mcp/src/st/audit-log.ts');
  assert.ok(auditSrc.includes('mcp-reload-rev.json'), 'audit-log.ts must advance mcp-reload-rev.json');
  assert.ok(auditSrc.includes('0o600'), 'audit-log.ts must write mcp-reload-rev.json with 0o600');

  const proxySrc = readText('deployment/runtime/st-edge-proxy.mjs');
  assert.ok(proxySrc.includes('/__nora_edge/rev'), 'st-edge-proxy.mjs must expose /__nora_edge/rev');
  assert.ok(proxySrc.includes('nora-edge-reload-pill'), 'st-edge-proxy.mjs must render #nora-edge-reload-pill');
  const reloadScriptMatch = proxySrc.match(/nora-edge-reload-notice[\s\S]*?<\/script>/);
  assert.ok(reloadScriptMatch, 'st-edge-proxy.mjs must contain #nora-edge-reload-notice script');
  assert.ok(!reloadScriptMatch[0].includes('setInterval'), 'reload notice script must never use setInterval polling');
  assert.ok(!reloadScriptMatch[0].includes('/api/settings/save'), 'reload notice script must never intercept /api/settings/save');
  assert.ok(!proxySrc.includes('EventSource'), 'st-edge-proxy.mjs must never open SSE');
});

// ---------------------------------------------------------------------------
// Gate 4: Standalone dynamic Frontmatter nora/st-kb, zero-middleware dual-tool wiki, 4 flat skills & hygiene
// ---------------------------------------------------------------------------
test('Gate 4: standalone dynamic Frontmatter nora/st-kb, 4 orthogonal flat skills, zero-middleware dual-tool wiki, and host hygiene disables', () => {
  const stKbDir = path.join(ROOT, 'nora/st-kb');
  assert.ok(fs.existsSync(stKbDir), 'nora/st-kb/ must exist at top level');
  const kbFiles = fs.readdirSync(stKbDir).filter(name => name.endsWith('.md')).sort();
  const coreKbBaseline = [
    'README.md',
    '01-ui.md',
    '08-presets.md',
    '11-memory.md',
    '18-extensions.md',
    '19-nora-cloud-and-play.md',
    '20-advanced-preset-and-petals.md',
  ];
  for (const requiredDoc of coreKbBaseline) {
    assert.ok(kbFiles.includes(requiredDoc), `nora/st-kb/ must include core baseline doc: ${requiredDoc}`);
  }
  const numberedKbFiles = kbFiles.filter(name => name !== 'README.md');
  assert.ok(numberedKbFiles.length >= 1, 'nora/st-kb/ must contain at least one topic doc');

  for (const name of kbFiles) {
    const content = fs.readFileSync(path.join(stKbDir, name), 'utf8');
    if (name !== 'README.md') {
      const fmMatch = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]+)$/);
      assert.ok(fmMatch, `nora/st-kb/${name} must start with YAML Frontmatter followed by Markdown body`);
      const fm = fmMatch[1];
      for (const field of ['id:', 'title:', 'summary:', 'keywords:']) {
        assert.ok(fm.includes(field), `nora/st-kb/${name} Frontmatter must declare ${field}`);
      }
    }
    for (const forbidden of [
      '已接收（不回显）',
      'confirm: true',
      '刷新前别在旧页面点保存',
      'skill_view',
      '不再硬贴顶行加粗横幅',
    ]) {
      assert.ok(!content.includes(forbidden), `nora/st-kb/${name} must not contain stale patch text: ${forbidden}`);
    }
  }

  const wikiSrc = readText('nora/plugins/nora-st-wiki/__init__.py');
  assert.ok(!wikiSrc.includes('register_middleware'), 'nora-st-wiki must register zero middleware');
  assert.ok(!wikiSrc.includes('tool_execution'), 'nora-st-wiki must not hook tool_execution');
  assert.ok(!wikiSrc.includes('llm_request'), 'nora-st-wiki must not hook llm_request');
  assert.ok(wikiSrc.includes('"doc"') && wikiSrc.includes('"section"'), 'st_wiki_search must expose L2 doc/section params');
  assert.ok(wikiSrc.includes('"st_kb_catalog"'), 'nora-st-wiki must register st_kb_catalog');

  // Verify exact 4 active skills under nora/skills/
  const discoveredSkills = [];
  for (const category of ['creative', 'system']) {
    const catDir = path.join(ROOT, 'nora/skills', category);
    if (!fs.existsSync(catDir)) continue;
    for (const entry of fs.readdirSync(catDir, { withFileTypes: true })) {
      if (entry.isDirectory()) discoveredSkills.push(`${category}/${entry.name}`);
    }
  }
  assert.deepEqual(
    discoveredSkills.sort(),
    [...ACTIVE_SKILLS].sort(),
    `nora/skills/ must contain exact 4 active skills, got ${discoveredSkills.join(', ')}`,
  );

  // Single-file flatness: tavern, nora-model-config, nora-updater have ZERO references/ dirs
  for (const flatSkill of ['creative/tavern', 'system/nora-model-config', 'system/nora-updater']) {
    assert.ok(
      !fs.existsSync(path.join(ROOT, 'nora/skills', flatSkill, 'references')),
      `${flatSkill} must stay flat with zero references/ directory`,
    );
  }

  // CardForge references/ contains ONLY mvu-and-frontend-cli.md & prose-polishing.md
  const cfRefs = fs.readdirSync(path.join(ROOT, 'nora/skills/creative/nora-cardforge/references')).sort();
  assert.deepEqual(cfRefs, ['mvu-and-frontend-cli.md', 'prose-polishing.md']);

  // Hygiene disables clawchat-liveware, clawchat-set-greeting & retired skill names while preserving active 4 + clawchat-core
  const hygieneSrc = readText('deployment/shared/hermes_context_hygiene.py');
  for (const disabled of ['clawchat-liveware', 'clawchat-set-greeting', 'tavern-ops', 'nora-skill-library', 'tavern-updater']) {
    assert.ok(hygieneSrc.includes(`"${disabled}"`), `hermes_context_hygiene.py must disable ${disabled}`);
  }

  const layout = JSON.parse(readText('tooling/source-layout.json'));
  assert.ok(
    layout.rules.some(([src, dst]) => src === 'nora/st-kb/' && dst === 'ops/st-kb/'),
    'tooling/source-layout.json must map nora/st-kb/ -> ops/st-kb/',
  );
  assert.ok(
    layout.rules.some(([src, dst]) => src === 'deployment/runtime/nora-ledger/' && dst === 'ops/scripts/nora-ledger/'),
    'tooling/source-layout.json must map deployment/runtime/nora-ledger/ -> ops/scripts/nora-ledger/',
  );

  // 4 protected baseline extensions (including nora-story-ledger)
  const stManifest = JSON.parse(readText('deployment/install/templates/vanilla-st-manifest.json'));
  assert.equal(stManifest.extensions.length, 4, 'vanilla-st-manifest.json must declare exact 4 baseline extensions');
  assert.deepEqual(
    stManifest.extensions.map(e => e.id).sort(),
    ['JS-Slash-Runner', 'ST-Prompt-Template', 'advanced-preset', 'nora-story-ledger'],
    'vanilla-st-manifest.json must include nora-story-ledger as the 4th protected baseline extension',
  );
  const ledgerExtManifest = JSON.parse(readText('app/native-extensions/nora-story-ledger/manifest.json'));
  assert.equal(ledgerExtManifest.loading_order, 50);
  assert.equal(ledgerExtManifest.auto_update, false);
  assert.equal(ledgerExtManifest.generate_interceptor, 'noraStoryLedgerInterceptor');

  // Beta.20 skill alignment: Chinese no-card/preset triggers, SOUL-first handoff, Petals coordination & CardForge status-bar restraint
  const tavernSkill = readText('nora/skills/creative/tavern/SKILL.md');
  const tavernFrontmatter = tavernSkill.match(/^---\r?\n([\s\S]*?)\r?\n---/)?.[1] || '';
  assert.ok(tavernFrontmatter.includes('还没卡'), 'tavern/SKILL.md description must include Chinese trigger 还没卡');
  assert.ok(tavernFrontmatter.includes('不知玩啥'), 'tavern/SKILL.md description must include Chinese trigger 不知玩啥');
  assert.ok(tavernFrontmatter.includes('.json'), 'tavern/SKILL.md description must include .json preset trigger');
  assert.ok(tavernFrontmatter.includes('找卡渠道'), 'tavern/SKILL.md description must include Chinese card-map trigger 找卡渠道');
  assert.ok(tavernSkill.includes('AP · Petals Preset'), 'tavern/SKILL.md must coordinate AP · Petals Preset on API switch / dual status-bar check');
  assert.ok(tavernSkill.includes('assumeToolSupport'), 'tavern/SKILL.md must guard assumeToolSupport for custom tool-single proxies');
  assert.ok(tavernSkill.includes('tavern_helper'), 'tavern/SKILL.md must distinguish tavern_helper cards without floor-0 pre-seeded chats');
  assert.ok(tavernSkill.includes('UpdateVariable'), 'tavern/SKILL.md must cover MVU <UpdateVariable> compatibility under AP · Petals Preset');
  assert.ok(tavernSkill.includes('plaintext') && tavernSkill.includes('output-structure'), 'tavern/SKILL.md must guide plaintext + output-structure for MVU UpdateVariable cards');
  assert.ok(tavernSkill.includes('中文找卡渠道问询指路'), 'tavern/SKILL.md §3 must include 中文找卡渠道问询指路');
  assert.ok(tavernSkill.includes('闲鱼'), 'tavern/SKILL.md §3 must warn against Xianyu/reseller card bundles');
  assert.ok(tavernSkill.includes('严禁编造第三方网址'), 'tavern/SKILL.md §3 must forbid fabricating third-party URLs or invite codes');

  // US-003: Universal 6-plane state radar, safe card script/regex/chat-switch loop, and 2-wave screenshot stop-loss
  assert.ok(tavernSkill.includes('## 3. 中文无卡新人起手与公开卡库止损'), 'tavern/SKILL.md must preserve §3 heading verbatim');
  assert.ok(tavernSkill.includes('st.config.inspect'), 'tavern/SKILL.md §4 must direct unknown UI elements to st.config.inspect(query)');
  assert.ok(tavernSkill.includes('st.extension.registry'), 'tavern/SKILL.md §4 must pair st.extension.registry for script carrier overview');
  assert.ok(
    tavernSkill.includes('characterScriptPatch') && tavernSkill.includes('characterRegexPatch'),
    'tavern/SKILL.md §4 must use st.character.update(characterScriptPatch/characterRegexPatch)',
  );
  assert.ok(
    tavernSkill.includes('st.character.manage') && tavernSkill.includes('st.chat.manage'),
    'tavern/SKILL.md §4 must recover lost active chats via st.character.manage(chats) + st.chat.manage(switch)',
  );
  assert.ok(
    tavernSkill.includes('search_files') && tavernSkill.includes('apps/') && tavernSkill.includes('.png'),
    'tavern/SKILL.md §4 must forbid blind search_files/grep on apps/ and raw binary .png edits',
  );
  assert.ok(
    tavernSkill.includes('delegate_task') && tavernSkill.includes('截图'),
    'tavern/SKILL.md §4 must forbid offloading blind search to delegate_task and ask for a screenshot after 2 read waves',
  );

  // v3.1.1 US-001 & US-002: 18-extensions.md pure facts, nora-st-wiki synonyms, 4-step funnel real-name button suggestions & MVU placeholder workflow
  const extKb = readText('nora/st-kb/18-extensions.md');
  for (const fact of [
    'button',
    '输入框上方',
    '文字口令',
    '修复按钮',
    '重新处理变量',
    '重试额外模型解析',
    '额外模型解析',
    'api方案列表',
    '关闭thinking',
  ]) {
    assert.ok(extKb.includes(fact), `nora/st-kb/18-extensions.md must document pure fact: ${fact}`);
  }
  for (const synonym of ['脚本按钮', '重新处理变量', '重试额外模型解析', 'api方案列表', '关闭thinking']) {
    assert.ok(extKb.includes(synonym), `nora/st-kb/18-extensions.md Frontmatter/body must include synonym term: ${synonym}`);
  }
  for (const skillRule of [
    'runtimeMeta',
    'quickReply',
    'visible: false',
    'visible: true',
    'buttons: []',
    '1~2',
    '逐字出自本轮工具回执',
    '文字指令',
    'mvu_settings',
    '$NORA_ACTIVE_API_*',
    '$NORA_PROFILE_API_*',
    'settings.json',
  ]) {
    assert.ok(tavernSkill.includes(skillRule), `tavern/SKILL.md must enforce v3.1.1 contract token: ${skillRule}`);
  }

  // nora-story-ledger v3 (US-004): 20-doc st-kb pure facts, wiki synonyms, tavern skill long-story contract, ADR 0028 & public docs
  const memKb = readText('nora/st-kb/11-memory.md');
  for (const fact of [
    '诺拉剧情账本',
    '18',
    '10',
    '8',
    '6',
    'chat.jsonl',
    '跟随当前酒馆主模型',
    '使用已存连接配置档',
    '自定义独立副模型',
    '重新整理当前聊天',
  ]) {
    assert.ok(memKb.includes(fact), `nora/st-kb/11-memory.md must document story ledger pure fact: ${fact}`);
  }
  for (const fact of ['四基线扩展', '诺拉剧情账本', 'nora-story-ledger', '对当前这张卡生效', '魔法棒']) {
    assert.ok(extKb.includes(fact), `nora/st-kb/18-extensions.md must document 4th baseline extension fact: ${fact}`);
  }
  const cloudKb = readText('nora/st-kb/19-nora-cloud-and-play.md');
  for (const fact of ['诺拉剧情账本', '让路', '回退', '分支', '零悬浮球']) {
    assert.ok(cloudKb.includes(fact), `nora/st-kb/19-nora-cloud-and-play.md must document story ledger runtime fact: ${fact}`);
  }
  for (const synonym of ['剧情账本', '诺拉剧情账本', '后台整理模型', '幽灵窗口']) {
    assert.ok(memKb.includes(synonym), `nora/st-kb/11-memory.md Frontmatter/body must include story ledger synonym: ${synonym}`);
  }
  for (const skillRule of [
    'st.ledger.read',
    'st.ledger.manage',
    'slowMainModelHint',
    'follow_main',
    '25000',
  ]) {
    assert.ok(tavernSkill.includes(skillRule), `tavern/SKILL.md must enforce story ledger companion contract: ${skillRule}`);
  }

  const adr0028Path = 'docs/adr/0028-zero-intrusion-story-ledger-v3-and-edge-ghost-window.md';
  assert.ok(fs.existsSync(path.join(ROOT, adr0028Path)), `Missing ${adr0028Path}`);
  const adr0028 = readText(adr0028Path);
  for (const token of ['nora-story-ledger', 'generate_interceptor', '55', 'st.ledger.read', 'st.ledger.manage']) {
    assert.ok(adr0028.includes(token), `${adr0028Path} must document ${token}`);
  }
  assert.ok(readText('docs/adr/README.md').includes('0028-zero-intrusion-story-ledger-v3-and-edge-ghost-window.md'));
  for (const docPath of ['README.md', 'README.en.md', 'docs/REPOSITORY.md', 'nora-mcp/README.md']) {
    const docText = readText(docPath);
    assert.ok(docText.includes('55'), `${docPath} must reflect 55 st-mcp tools`);
    assert.ok(docText.includes('nora-story-ledger'), `${docPath} must document nora-story-ledger`);
  }
  assert.ok(readText('deployment/README.md').includes('nora-ledger'), 'deployment/README.md must document deployment/runtime/nora-ledger/');

  const cardforgeSkill = readText('nora/skills/creative/nora-cardforge/SKILL.md');
  assert.ok(
    !cardforgeSkill.includes('是否加轻量状态栏或绑定玩家自报的扮演姓名/身份'),
    'nora-cardforge/SKILL.md step 1 must no longer routinely ask whether to add a lightweight status bar',
  );
  assert.ok(
    cardforgeSkill.includes('status-bar'),
    'nora-cardforge/SKILL.md must turn off Petals status-bar when authoring a custom card statusBar',
  );
  assert.ok(
    cardforgeSkill.includes('纯剧情新卡') && cardforgeSkill.includes('严禁另调工具关闭花瓣'),
    'nora-cardforge/SKILL.md must explicitly forbid turning off Petals status-bar for regular pure-story new cards',
  );

  // Hermes v5 SKILL_PROMPT_DESC_LIMIT = 60: every active skill frontmatter description must fit cleanly within 60 chars
  for (const skill of ACTIVE_SKILLS) {
    const rel = `nora/skills/${skill}/SKILL.md`;
    const skillText = readText(rel);
    const fm = skillText.match(/^---\r?\n([\s\S]*?)\r?\n---/)?.[1] || '';
    const descMatch = fm.match(/^description:\s*(.+)$/m);
    assert.ok(descMatch, `${rel} frontmatter must define description`);
    const rawVal = descMatch[1].trim();
    const desc = (rawVal.startsWith('"') && rawVal.endsWith('"'))
      ? JSON.parse(rawVal)
      : rawVal.replace(/^'(.*)'$/, '$1');
    assert.ok(
      desc.length > 0 && desc.length <= 60,
      `${rel} frontmatter description must be 1..60 chars (Hermes SKILL_PROMPT_DESC_LIMIT=60), got ${desc.length}: ${desc}`,
    );
  }
});

// ---------------------------------------------------------------------------
// Gate 5: Dynamic st-kb/catalog Frontmatter & packaging, st_kb_catalog synergy, zero leakage, and ADR 0030
// ---------------------------------------------------------------------------
test('Gate 5: dynamic st-kb/catalog Frontmatter & packaging, st_kb_catalog synergy, zero community/score leakage, and ADR 0030 docs', () => {
  const explicitCommunityRe = /类脑|odysseia|[oοΟ][δΔ][υΥ][σΣ][σΣ][εΕ][ιΙ][αΑ]/i;

  // Retired monolithic JSON catalog and st-mcp data/ whitelist exception must be physically removed
  for (const deletedPath of [
    'nora-mcp/src/st/curated-catalog.ts',
    'nora-mcp/data/nora-catalog.json',
    'nora-mcp/data',
    'nora-mcp/tests/st-curated-cn-catalog.test.mjs',
  ]) {
    assert.ok(!fs.existsSync(path.join(ROOT, deletedPath)), `Retired curated-catalog path must be deleted: ${deletedPath}`);
  }
  assert.throws(
    () => assertSafeReleasePath('nora-mcp/data/nora-catalog.json'),
    /Private\/runtime file is forbidden/,
    'release-source.mjs must enforce strict parts.includes("data") ban without nora-catalog.json exception',
  );
  const releaseSourceSrc = readText('tooling/release/release-source.mjs');
  assert.ok(
    !releaseSourceSrc.includes('nora-catalog.json'),
    'tooling/release/release-source.mjs must not keep any nora-catalog.json whitelist exception',
  );

  // Catalog taxonomy.yaml & dynamic per-kind Markdown Frontmatter validation (zero hardcoded counts)
  const taxonomyRel = 'nora/st-kb/catalog/taxonomy.yaml';
  assert.ok(fs.existsSync(path.join(ROOT, taxonomyRel)), `Missing ${taxonomyRel}`);
  const taxonomyRaw = readText(taxonomyRel);
  for (const key of ['schemaVersion:', 'kinds:', 'compatTiers:', 'runtimeCarriers:', 'domains:']) {
    assert.ok(taxonomyRaw.includes(key), `${taxonomyRel} must declare ${key}`);
  }

  const catalogRoot = path.join(ROOT, 'nora/st-kb/catalog');
  const expectedKindDirs = [
    ['card', 'cards'],
    ['preset', 'presets'],
    ['plugin', 'plugins'],
  ];
  const allCatalogMdFiles = [];
  for (const [expectedKind, subDir] of expectedKindDirs) {
    const dirPath = path.join(catalogRoot, subDir);
    assert.ok(fs.existsSync(dirPath), `nora/st-kb/catalog/${subDir}/ must exist`);
    const mdFiles = fs.readdirSync(dirPath).filter(name => name.endsWith('.md')).sort();
    assert.ok(mdFiles.length >= 1, `nora/st-kb/catalog/${subDir}/ must contain at least one .md entry`);
    for (const fileName of mdFiles) {
      const rel = `nora/st-kb/catalog/${subDir}/${fileName}`;
      allCatalogMdFiles.push(rel);
      const raw = readText(rel);
      const fmMatch = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]+)$/);
      assert.ok(fmMatch, `${rel} must start with YAML Frontmatter followed by non-empty Markdown body`);
      const fm = fmMatch[1];
      const body = fmMatch[2].trim();
      assert.ok(body.length > 0, `${rel} must have non-empty Markdown review body`);
      for (const field of ['id:', 'kind:', 'name:', 'recommendable:', 'lifecycleStatus:', 'compat:', 'l1Tagline:']) {
        assert.ok(fm.includes(field), `${rel} Frontmatter must declare ${field}`);
      }
      assert.match(fm, new RegExp(`^kind:\\s*["']?${expectedKind}["']?\\s*$`, 'm'), `${rel} kind must be ${expectedKind}`);
      if (expectedKind === 'card') {
        assert.ok(fm.includes('primaryDomainId:') && fm.includes('domains:'), `${rel} card Frontmatter must declare primaryDomainId and domains`);
      }
      if (expectedKind === 'plugin') {
        assert.match(fm, /^runtimeCarrier:\s*["']?(?:st_extension|tavern_helper_script)["']?\s*$/m, `${rel} plugin Frontmatter must declare valid runtimeCarrier`);
      }
    }
  }

  // Zero decimal score / internal grading jargon across all catalog files
  const forbiddenScorePatterns = [
    /^\s*(?:score|qualityRank|archetype)\s*:/m,
    /"score"\s*:/,
    /"qualityRank"\s*:/,
    /"archetype"\s*:/,
    /honest-v\d+/i,
    /\bPR0[1-5]\b/i,
    /[（(]\s*PR0[1-5]/i,
    /[（(]\s*=\s*\d/,
    /[（(][ \t]+|[ \t]+[）)]/,
    /:\s*[）)]/,
    /\bP[012]\b/,
    /单卡关(?:闭)?(?:诺拉)?剧情账本|单卡关账本|MVU）?变量扩展|MagVarUpdate[^。\n]{0,12}变量扩展/,
    /[）)]\s+服内/,
  ];
  for (const rel of [taxonomyRel, ...allCatalogMdFiles]) {
    const raw = readText(rel);
    for (const forbidden of forbiddenScorePatterns) {
      assert.equal(
        raw.match(forbidden),
        null,
        `${rel} must not contain internal score/tier/legacy code matching ${forbidden}`,
      );
    }
  }

  // Class-wide Markdown AST & Frontmatter l1Tagline structural invariants across all 113 catalog entries
  const DELIMITER_PAIRS = [
    ['（', '）'],
    ['(', ')'],
    ['「', '」'],
    ['『', '』'],
    ['《', '》'],
    ['【', '】'],
  ];
  const countChar = (str, ch) => {
    let n = 0;
    for (let i = 0; i < str.length; i += 1) {
      if (str[i] === ch) n += 1;
    }
    return n;
  };
  for (const rel of allCatalogMdFiles) {
    const raw = readText(rel);
    const lines = raw.split(/\r?\n/);
    let inCodeFence = false;
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (/^\s*```/.test(line)) {
        inCodeFence = !inCodeFence;
        continue;
      }
      if (!inCodeFence) {
        const backticks = countChar(line, '`');
        assert.equal(
          backticks % 2,
          0,
          `${rel}:${i + 1} has unclosed inline backtick span (${backticks} backticks): ${line}`,
        );
      }
    }

    const fmMatch = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/);
    assert.ok(fmMatch, `${rel} must have YAML Frontmatter`);
    const taglineMatch = fmMatch[1].match(/^l1Tagline:\s*(.+)$/m);
    assert.ok(taglineMatch, `${rel} Frontmatter must declare l1Tagline`);
    const rawTaglineVal = taglineMatch[1].trim();
    const l1Tagline = (rawTaglineVal.startsWith('"') && rawTaglineVal.endsWith('"'))
      ? JSON.parse(rawTaglineVal)
      : rawTaglineVal.replace(/^'(.*)'$/, '$1');
    assert.equal(typeof l1Tagline, 'string', `${rel} l1Tagline must parse to string`);
    assert.ok(!l1Tagline.includes('  '), `${rel} l1Tagline must not contain consecutive double spaces: ${l1Tagline}`);
    assert.equal(
      countChar(l1Tagline, '`') % 2,
      0,
      `${rel} l1Tagline must have even backtick count: ${l1Tagline}`,
    );
    for (const [openCh, closeCh] of DELIMITER_PAIRS) {
      assert.equal(
        countChar(l1Tagline, openCh),
        countChar(l1Tagline, closeCh),
        `${rel} l1Tagline has unbalanced ${openCh}${closeCh}: ${l1Tagline}`,
      );
    }
  }

  // Full-tree customer-facing zero explicit community name audit
  const allStKbFiles = walkFiles(path.join(ROOT, 'nora/st-kb'))
    .filter(f => /\.(?:md|ya?ml)$/.test(f))
    .map(f => path.relative(ROOT, f));
  const customerFacingFiles = [
    ...allStKbFiles,
    ...ACTIVE_SKILLS.map(skill => `nora/skills/${skill}/SKILL.md`),
    'docs/adr/0029-curated-chinese-card-radar-and-deep-card-preflight.md',
    'docs/adr/0030-dynamic-frontmatter-kb-and-progressive-catalog.md',
    'docs/adr/0031-mvu-global-script-carrier-and-ledger-auto-yield.md',
  ];
  for (const rel of customerFacingFiles) {
    const text = readText(rel);
    const match = text.match(explicitCommunityRe);
    assert.equal(
      match,
      null,
      `Customer-facing file ${rel} must not contain explicit low-profile community name (matched: ${match?.[0]})`,
    );
  }

  // Packaging contract: ops/st-kb/catalog/** passes safety checks and ships in the same module as ops/st-kb/
  assert.doesNotThrow(() => assertSafeReleasePath('ops/st-kb/catalog/taxonomy.yaml'));
  assert.doesNotThrow(() => assertSafeReleasePath(`ops/st-kb/catalog/cards/${path.basename(allCatalogMdFiles[0])}`));
  assert.equal(
    releaseModuleFor('ops/st-kb/catalog/taxonomy.yaml'),
    releaseModuleFor('ops/st-kb/README.md'),
    'ops/st-kb/catalog/taxonomy.yaml must ship in the same release module as ops/st-kb/',
  );
  assert.equal(releaseModuleFor('ops/st-kb/catalog/taxonomy.yaml'), 'operations');
  assert.ok(
    releaseSourceSrc.includes("file.startsWith('ops/st-kb/')"),
    'tooling/release/release-source.mjs must include full ops/st-kb/ tree (including catalog/)',
  );

  // tavern/SKILL.md synergy for st_kb_catalog progressive curation & st.card.preflight 5-dimension checks
  const tavernSkill = readText('nora/skills/creative/tavern/SKILL.md');
  assert.ok(!tavernSkill.includes('curated_cn'), 'nora/skills/creative/tavern/SKILL.md must not reference retired curated_cn');
  for (const token of [
    'st_kb_catalog',
    'overview',
    'browse',
    'lookup',
    'detail',
    'nameOrIp',
    'caution_match',
    'not_in_curated_catalog',
    'discordUrl',
    'repoUrl',
    'mvuReadyOnInstance',
    'MagVarUpdate',
    'contextLoad',
    'petalsSyncHints',
    'largeCardMemoryRisk',
    'packageHealthWarnings',
    'dirty_acu_test_save',
    'empty_cloud_shell',
    'non_standard_client_bundle',
    '绝不镜像复读社区名',
  ]) {
    assert.ok(tavernSkill.includes(token), `nora/skills/creative/tavern/SKILL.md must document ADR 0030/0029 contract token: ${token}`);
  }

  // ADR 0029 preserved + ADR 0030 & public documentation sync
  const adr0029Path = 'docs/adr/0029-curated-chinese-card-radar-and-deep-card-preflight.md';
  assert.ok(fs.existsSync(path.join(ROOT, adr0029Path)), `Missing ${adr0029Path}`);
  const adr0030Path = 'docs/adr/0030-dynamic-frontmatter-kb-and-progressive-catalog.md';
  assert.ok(fs.existsSync(path.join(ROOT, adr0030Path)), `Missing ${adr0030Path}`);
  const adr0030 = readText(adr0030Path);
  for (const token of ['st_kb_catalog', 'nora/st-kb/catalog/', 'taxonomy.yaml', 'st.card.public', 'st.card.preflight', '0029']) {
    assert.ok(adr0030.includes(token), `${adr0030Path} must document ${token}`);
  }
  const adr0031Path = 'docs/adr/0031-mvu-global-script-carrier-and-ledger-auto-yield.md';
  assert.ok(fs.existsSync(path.join(ROOT, adr0031Path)), `Missing ${adr0031Path}`);
  const adr0031 = readText(adr0031Path);
  for (const token of ['runtimeCarrier', 'tavern_helper_script', 'auto_yielded', 'memoryConflict', '1.0.6', '0028', '0029', '0030']) {
    assert.ok(adr0031.includes(token), `${adr0031Path} must document ${token}`);
  }
  const adrReadme = readText('docs/adr/README.md');
  assert.ok(adrReadme.includes('0029-curated-chinese-card-radar-and-deep-card-preflight.md'));
  assert.ok(adrReadme.includes('0030-dynamic-frontmatter-kb-and-progressive-catalog.md'));
  assert.ok(adrReadme.includes('0031-mvu-global-script-carrier-and-ledger-auto-yield.md'));
  for (const docPath of ['README.md', 'README.en.md', 'nora-mcp/README.md']) {
    const docText = readText(docPath);
    assert.ok(
      docText.includes('0031-mvu-global-script-carrier-and-ledger-auto-yield.md'),
      `${docPath} must link ADR 0031`,
    );
  }
  for (const docPath of ['README.md', 'README.en.md', 'nora-mcp/README.md', 'docs/REPOSITORY.md', 'deployment/README.md']) {
    const docText = readText(docPath);
    assert.ok(
      docText.includes('0030-dynamic-frontmatter-kb-and-progressive-catalog.md'),
      `${docPath} must link ADR 0030`,
    );
    assert.ok(
      !docText.includes('source="curated_cn"') && !docText.includes('nora-catalog.json'),
      `${docPath} must not reference retired st.card.public(source="curated_cn") or nora-catalog.json`,
    );
  }
});

// ---------------------------------------------------------------------------
// Gate 6: v3.2.2 veteran upgrade 3-touchpoint zero-intrusion ledger awareness
// ---------------------------------------------------------------------------
test('Gate 6: v3.2.2 veteran ledger touchpoints in nora-updater §2.3, tavern §5/§6, and st-kb wand suffix facts', () => {
  // 1. nora-updater/SKILL.md §2.3 post-upgrade 1-sentence ledger status anchor & zero questionnaire
  const updaterSkill = readText('nora/skills/system/nora-updater/SKILL.md');
  const updaterSection2 = updaterSkill.split('## 3.')[0];
  for (const token of [
    'st.ledger.manage',
    'action="status"',
    'autoYielded',
    '配置问卷',
    '已自动避让暂停',
    '已默认就绪',
  ]) {
    assert.ok(
      updaterSection2.includes(token),
      `nora-updater/SKILL.md §2.3 must include post-upgrade ledger touchpoint token: ${token}`,
    );
  }

  // 2. tavern/SKILL.md §3 (auto-yield & single-card takeover), §5 (API switch ledgerModelHint 1-hop anchor) & §6 (companionHint / nativeSummarizeConflict + autoYielded: false)
  const tavernSkill = readText('nora/skills/creative/tavern/SKILL.md');
  const section3 = tavernSkill.split('## 3.')[1]?.split('## 4.')[0] || '';
  const section5 = tavernSkill.split('## 5.')[1]?.split('## 6.')[0] || '';
  const section6 = tavernSkill.split('## 6.')[1]?.split('## 7.')[0] || '';

  assert.ok(
    section3.includes('默认自动避让与按需单卡接管'),
    'tavern/SKILL.md §3 must describe plugin boundary as 默认自动避让与按需单卡接管',
  );
  assert.ok(
    !section3.includes('单卡让路'),
    'tavern/SKILL.md §3 must not retain legacy 单卡让路 phrasing',
  );

  for (const token of ['st.connection.configure', 'st.connection.profile_manage', 'ledgerModelHint', 'follow_main', '后台剧情账本']) {
    assert.ok(section5.includes(token), `tavern/SKILL.md §5 must include API-switch ledger hint token: ${token}`);
  }
  for (const token of [
    'companionHint',
    'pendingCatchupChunks',
    'autoYielded',
    'slowMainModelHint',
    'nativeSummarizeConflict',
    'autoYielded: false',
    '最多温和轻提 1 次',
    'skip_history',
    'catchup',
  ]) {
    assert.ok(section6.includes(token), `tavern/SKILL.md §6 must include on-demand ledger touchpoint token: ${token}`);
  }
  assert.match(
    section6,
    /nativeSummarizeConflict:\s*true[\s\S]{0,40}autoYielded:\s*false/,
    'tavern/SKILL.md §6 must qualify nativeSummarizeConflict: true with autoYielded: false',
  );

  // 3. CardForge MVU CLI reference & 18-extensions.md align on JS-Slash-Runner global script carrier
  const cardforgeMvuRef = readText('nora/skills/creative/nora-cardforge/references/mvu-and-frontend-cli.md');
  assert.ok(
    !cardforgeMvuRef.includes('异步安装并启用'),
    'mvu-and-frontend-cli.md must not instruct async installing MVU as a standalone extension',
  );
  assert.ok(
    !cardforgeMvuRef.includes('`MagVarUpdate` 扩展已安装'),
    'mvu-and-frontend-cli.md must not describe MagVarUpdate as an installed standalone extension',
  );
  for (const token of ['JS-Slash-Runner', '全局脚本', 'st.extension.manage', 'scriptPatch', 'upsert', '无需后台异步安装扩展']) {
    assert.ok(cardforgeMvuRef.includes(token), `mvu-and-frontend-cli.md must include MVU global script token: ${token}`);
  }

  // 4. st-kb pure facts for wand menu static status suffix & MVU global script troubleshooting
  for (const rel of ['nora/st-kb/11-memory.md', 'nora/st-kb/18-extensions.md']) {
    const kb = readText(rel);
    assert.ok(kb.includes('（已避让）') && kb.includes('（已关闭）'), `${rel} must document wand menu static status suffixes`);
  }
  const extKb = readText('nora/st-kb/18-extensions.md');
  assert.ok(!extKb.includes('依次核对三者扩展启停状态'), '18-extensions.md must not call MVU a 3rd extension in troubleshooting');
  assert.ok(
    extKb.includes('依次核对两项预装基线扩展与酒馆助手全局脚本中 MVU 的启停状态'),
    '18-extensions.md must distinguish the two preinstalled baseline extensions and JS-Slash-Runner global script MVU',
  );
});
