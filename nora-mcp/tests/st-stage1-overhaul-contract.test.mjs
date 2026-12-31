import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

import { recordToolAudit } from '../dist/st/audit-log.js';
import { buildAllowedImportRoots } from '../dist/st/path-guard.js';
import { buildPlaySnapshot } from '../dist/st/play-snapshot.js';
import { StPresetsRegexQrPlane } from '../dist/st/presets-regex-qr-plane.js';
import { StChatGroupBgConnPlane } from '../dist/st/chat-group-bg-conn-plane.js';
import { VanillaStControlPlane } from '../dist/st/vanilla-control-plane.js';
import { StInspectionPlane } from '../dist/st/inspection-plane.js';
import { StExtensionPersonaPlane } from '../dist/st/extension-persona-plane.js';
import { inspectCardRuntimeReadiness } from '../dist/st/st-helpers.js';
import { fetchPublicCardToStaging } from '../dist/st/external-cards.js';

const mcpRoot = fileURLToPath(new URL('..', import.meta.url));

const EXPECTED_55_TOOLS = [
  // 1. Instance, persona & telemetry (3)
  'nora.status',
  'nora.telemetry.manage',
  'nora.persona.soul',
  // 2. Play snapshot & diagnostics (4)
  'st.play.snapshot',
  'st.logs.read',
  'st.config.inspect',
  'st.tokenizer.count',
  // 3. Characters, public cards & atomic authoring (8)
  'st.character.list',
  'st.character.inspect',
  'st.character.import',
  'st.character.update',
  'st.character.manage',
  'st.card.preflight',
  'st.card.create',
  'st.card.public',
  // 4. Worldbooks & MVU (5)
  'st.worldbook.list',
  'st.worldbook.inspect',
  'st.worldbook.manage',
  'st.worldbook.entry',
  'st.worldbook.settings',
  // 5. Presets & sampling (4)
  'st.preset.list',
  'st.preset.inspect',
  'st.preset.save',
  'st.preset.manage',
  // 6. Connections & secrets (3)
  'st.connection.get',
  'st.connection.configure',
  'st.connection.profile_manage',
  // 7. Chats, story ledger & groups (7)
  'st.chat.read_recent',
  'st.chat.search',
  'st.chat.authors_note',
  'st.chat.manage',
  'st.ledger.read',
  'st.ledger.manage',
  'st.group.manage',
  // 8. Appearance, themes & backgrounds (4)
  'st.appearance.get',
  'st.appearance.update',
  'st.theme.manage',
  'st.background.manage',
  // 9. Extensions, regex, quick replies & variables (6)
  'st.extension.registry',
  'st.extension.manage',
  'st.regex.registry',
  'st.regex.manage',
  'st.quick_reply.manage',
  'st.variables.manage',
  // 10. User personas & tags (2)
  'st.user_persona.manage',
  'st.tag.manage',
  // 11. Advanced modules & snapshots (9)
  'st.snapshot.manage',
  'st.databank.manage',
  'st.summarize.manage',
  'st.vectors.manage',
  'st.translate.manage',
  'st.sprites.manage',
  'st.gallery.manage',
  'st.assets.manage',
  'st.advanced_ui.manage',
].sort();

function extractFirstSentence(description) {
  const text = String(description || '').trim();
  const match = text.match(/^[\s\S]*?[.!?](?=\s|$)/);
  return match ? match[0] : text;
}

test('Stage 1.2 contract: tools/list exposes exactly 55 orthogonal 3.0 tools, 0 legacy tools, 100% <=80-char first sentence, and key parameter .describe()', async t => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-mcp-53-')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const dataRoot = path.join(root, 'vanilla-st');
  const userDataRoot = path.join(dataRoot, 'default-user');
  const stRoot = path.join(root, 'st-app');
  const configPath = path.join(root, 'vanilla-st-runtime', 'config.yaml');
  await fs.mkdir(userDataRoot, { recursive: true });
  await fs.mkdir(stRoot, { recursive: true });
  await fs.mkdir(path.dirname(configPath), { recursive: true });
  await fs.writeFile(path.join(stRoot, 'package.json'), JSON.stringify({ name: 'sillytavern', version: '1.20.1' }));
  await fs.writeFile(configPath, `port: 8000\ndataRoot: ${JSON.stringify(dataRoot)}\nlisten: false\n`);

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [path.join(mcpRoot, 'dist', 'server.js')],
    env: {
      PATH: process.env.PATH || '',
      ST_MCP_MODE: 'operator',
      ST_MCP_STATE_ROOT: root,
      ST_MCP_ST_ROOT: stRoot,
      ST_MCP_NATIVE_DATA_ROOT: dataRoot,
      ST_MCP_USER_DATA_ROOT: userDataRoot,
      ST_MCP_CONFIG_PATH: configPath,
      ST_MCP_BASE_URL: 'http://127.0.0.1:8000',
    },
    stderr: 'pipe',
  });
  const client = new Client({ name: 'stage1-contract-client', version: '0.1.0' });
  await client.connect(transport);
  t.after(() => client.close().catch(() => {}));

  const { tools } = await client.listTools();
  const names = tools.map((item) => item.name).sort();
  assert.equal(names.length, 55, `Expected exactly 55 tools, got ${names.length}`);
  assert.deepEqual(names, EXPECTED_55_TOOLS);

  // Verify zero 1.x or meta-introspection tools
  for (const name of names) {
    assert.doesNotMatch(
      name,
      /^nora\.(?:world|story|ledger|backup|library|control|mvu_model|mvu|session|operation|preset|background|export|control_map|config_locations|local_index)/,
      `Forbidden legacy tool found: ${name}`,
    );
  }

  // Verify 100% first sentence <= 80 chars
  const tooLong = [];
  for (const tool of tools) {
    const first = extractFirstSentence(tool.description);
    if (first.length === 0 || first.length > 80) {
      tooLong.push({ name: tool.name, len: first.length, first });
    }
  }
  assert.deepEqual(tooLong, [], `Tools exceeding 80-char first sentence: ${JSON.stringify(tooLong)}`);

  const byName = new Map(tools.map((item) => [item.name, item]));

  // Verify 13 high-frequency inline signatures in <=80 char first sentence
  for (const [toolName, pattern] of [
    ['nora.status', /\{\}/],
    ['st.play.snapshot', /\{avatar\?\}|\{all:true\}/],
    ['st.character.list', /\{\}/],
    ['st.character.import', /\{filePath\}/],
    ['st.card.preflight', /\{filePath\}/],
    ['st.chat.read_recent', /\{avatar\?/],
    ['st.ledger.read', /\{characterAvatar\?,chatFile\?\}/],
    ['st.connection.get', /\{\}|probe/],
    ['st.preset.list', /\{\}/],
    ['st.worldbook.list', /\{\}/],
    ['st.appearance.get', /\{\}/],
    ['st.extension.registry', /\{\}/],
    ['st.logs.read', /\{tailLines\?\}/],
  ]) {
    const first = extractFirstSentence(byName.get(toolName)?.description);
    assert.match(first, pattern, `${toolName} first sentence must include inline signature: ${first}`);
  }

  // Verify key parameter .describe() coverage
  const propDesc = (toolName, propName) => String(byName.get(toolName)?.inputSchema?.properties?.[propName]?.description || '');
  assert.match(propDesc('st.variables.manage', 'value'), /\$NORA_ACTIVE_API_URL/);
  assert.match(propDesc('st.variables.manage', 'key'), /subApi\.apiurl/);
  assert.match(propDesc('st.chat.manage', 'count'), /delete_tail/i);
  assert.ok(
    Array.isArray(byName.get('st.chat.manage')?.inputSchema?.properties?.action?.enum)
    && byName.get('st.chat.manage').inputSchema.properties.action.enum.includes('delete_tail'),
    'st.chat.manage action enum must include delete_tail',
  );
  assert.match(propDesc('st.preset.save', 'basePresetName'), /Default/);
  assert.match(propDesc('st.connection.profile_manage', 'preset'), /""/);
  assert.match(propDesc('st.character.manage', 'all'), /enable_card_runtime|all/i);
  assert.match(propDesc('st.appearance.update', 'customCss'), /--nora-safe-bottom-override/);
  assert.match(propDesc('st.card.create', 'statusBar'), /StatusData/);
  assert.equal(
    byName.get('st.card.create')?.inputSchema?.properties?.statusBar?.properties?.fields?.maxItems,
    8,
    'st.card.create statusBar.fields must cap at 8 matching STATUS_BAR_MAX_FIELDS',
  );
  assert.equal(
    byName.get('st.card.public')?.description,
    'Search login-free public Chub cards or fetch/preflight direct card links.',
  );
  assert.match(propDesc('st.card.public', 'action'), /st_kb_catalog/);
  for (const removedProp of ['source', 'kind', 'domain', 'origin', 'compatTier']) {
    assert.equal(
      Object.prototype.hasOwnProperty.call(byName.get('st.card.public')?.inputSchema?.properties || {}, removedProp),
      false,
      `st.card.public must not expose removed curated_cn param: ${removedProp}`,
    );
  }
  assert.match(propDesc('st.card.create', 'userPersona'), /setDefault/i);

  // Every tool with non-empty properties must describe at least all non-confirm core properties
  const undocumentedTools = [];
  for (const tool of tools) {
    const props = tool.inputSchema?.properties || {};
    const keys = Object.keys(props).filter((k) => k !== 'confirm');
    if (keys.length === 0) continue;
    const missing = keys.filter((k) => !props[k]?.description || String(props[k].description).trim().length === 0);
    if (missing.length > 0) {
      undocumentedTools.push({ name: tool.name, missing });
    }
  }
  assert.deepEqual(undocumentedTools, [], `Tools with undocumented parameters: ${JSON.stringify(undocumentedTools)}`);
});

test('Stage 1.1 contract: operator writes succeed without confirm (with pre-write snapshot), HERMES_HOME & tmpdir imports allowed, and reload-rev advances atomically on ok&&reloadRequired', async t => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-mcp-s1-')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const hermesHome = path.join(root, 'hermes');
  const uploadRoot = path.join(root, 'imports');
  const logsDir = path.join(root, 'logs');
  await fs.mkdir(hermesHome, { recursive: true });
  await fs.mkdir(uploadRoot, { recursive: true });
  await fs.mkdir(logsDir, { recursive: true });

  // 1. buildAllowedImportRoots includes uploadRoot, inboundMediaRoots, hermesHome, and os.tmpdir()
  const roots = buildAllowedImportRoots({
    uploadRoot,
    inboundMediaRoots: ['/tmp/clawchat-media'],
    hermesHome,
  });
  assert.ok(roots.includes(path.resolve(uploadRoot)));
  assert.ok(roots.includes(path.resolve('/tmp/clawchat-media')));
  assert.ok(roots.includes(path.resolve(hermesHome)));
  assert.ok(roots.includes(path.resolve(os.tmpdir())));

  // 2. recordToolAudit: read-only does NOT create/advance mcp-reload-rev.json; ok && reloadRequired does atomically with 0o600
  const revPath = path.join(logsDir, 'mcp-reload-rev.json');
  await recordToolAudit({ stateRoot: root, logDirs: [logsDir] }, {
    ts: new Date().toISOString(),
    tool: 'st.appearance.get',
    ok: true,
    durationMs: 5,
    reloadRequired: false,
    errorCode: null,
  });
  assert.equal(await fs.access(revPath).then(() => true, () => false), false, 'read-only call must not write mcp-reload-rev.json');

  await recordToolAudit({ stateRoot: root, logDirs: [logsDir] }, {
    ts: new Date().toISOString(),
    tool: 'st.appearance.update',
    ok: false,
    durationMs: 5,
    reloadRequired: true,
    errorCode: 'ERR',
  });
  assert.equal(await fs.access(revPath).then(() => true, () => false), false, 'failed call must not write mcp-reload-rev.json');

  await recordToolAudit({ stateRoot: root, logDirs: [logsDir] }, {
    ts: new Date().toISOString(),
    tool: 'st.appearance.update',
    ok: true,
    durationMs: 12,
    reloadRequired: true,
    errorCode: null,
  });
  const stat = await fs.lstat(revPath);
  assert.equal(stat.isFile(), true);
  if (process.platform !== 'win32') {
    assert.equal(stat.mode & 0o777, 0o600, 'mcp-reload-rev.json must be 0o600');
  }
  const rev1 = JSON.parse(await fs.readFile(revPath, 'utf8'));
  assert.equal(rev1.schema, 'nora-mcp-reload-rev/1');
  assert.equal(typeof rev1.rev, 'number');
  assert.ok(rev1.rev > 0);

  // Concurrent writes must monotonically advance rev via Promise serial queue
  await Promise.all([
    recordToolAudit({ stateRoot: root, logDirs: [logsDir] }, {
      ts: new Date().toISOString(),
      tool: 'st.preset.save',
      ok: true,
      durationMs: 10,
      reloadRequired: true,
      errorCode: null,
    }),
    recordToolAudit({ stateRoot: root, logDirs: [logsDir] }, {
      ts: new Date().toISOString(),
      tool: 'st.preset.save',
      ok: true,
      durationMs: 11,
      reloadRequired: true,
      errorCode: null,
    }),
  ]);
  const rev3 = JSON.parse(await fs.readFile(revPath, 'utf8'));
  assert.ok(rev3.rev >= rev1.rev + 2, `Expected monotonic serial increment >= ${rev1.rev + 2}, got ${rev3.rev}`);

  // Symlink rev file must be rejected silently
  const targetOutside = path.join(root, 'outside.json');
  await fs.writeFile(targetOutside, '{"untouched":true}');
  await fs.rm(revPath);
  await fs.symlink(targetOutside, revPath);
  await recordToolAudit({ stateRoot: root, logDirs: [logsDir] }, {
    ts: new Date().toISOString(),
    tool: 'st.appearance.update',
    ok: true,
    durationMs: 5,
    reloadRequired: true,
    errorCode: null,
  });
  assert.equal(await fs.readFile(targetOutside, 'utf8'), '{"untouched":true}', 'symlink mcp-reload-rev.json must be rejected');
});

test('Stage 1.1 & 1.2 contract: st.appearance.update and st.preset.save work without confirm and return { before, after } changes, and play.snapshot/inspect/preflight emit suggestedAction', async t => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-mcp-changes-')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const userDataRoot = path.join(root, 'vanilla-st', 'default-user');
  const uploadRoot = path.join(root, 'imports');
  const hermesHome = path.join(root, 'hermes');
  await fs.mkdir(path.join(userDataRoot, 'OpenAI Settings'), { recursive: true });
  await fs.mkdir(path.join(userDataRoot, 'themes'), { recursive: true });
  await fs.mkdir(uploadRoot, { recursive: true });
  await fs.mkdir(hermesHome, { recursive: true });

  await fs.writeFile(
    path.join(userDataRoot, 'OpenAI Settings', 'MyPreset.json'),
    JSON.stringify({ temperature: 1.0, openai_max_tokens: 65535, prompts: [], prompt_order: [] }),
  );

  let settings = {
    main_api: 'openai',
    oai_settings: { preset_settings_openai: 'MyPreset', temp_openai: 1.0, openai_max_tokens: 65535 },
    power_user: { font_scale: 1.0, chat_width: 50, custom_css: '' },
    extension_settings: { disabledExtensions: [], character_allowed_regex: [] },
  };
  const cardObj = {
    avatar: 'PhoneCard.png',
    name: 'PhoneCard',
    data: {
      name: 'PhoneCard',
      first_mes: 'Welcome!',
      extensions: {
        regex_scripts: [{ id: 'rx1', scriptName: 'UI', findRegex: '/x/', replaceString: '<div>hi</div>', disabled: false }],
        tavern_helper: {
          variables: {
            api_url: '',
            api_key: '',
            api_model: '',
          },
        },
      },
    },
  };

  const httpMock = {
    get: async (route) => {
      if (route === '/api/extensions/discover') return [];
      throw new Error(`unexpected GET ${route}`);
    },
    post: async (route, body) => {
      if (route === '/api/settings/get') return { settings: JSON.stringify(settings) };
      if (route === '/api/settings/save') {
        settings = JSON.parse(JSON.stringify(body));
        return { result: 'ok' };
      }
      if (route === '/api/presets/save') {
        await fs.writeFile(
          path.join(userDataRoot, 'OpenAI Settings', `${body.name}.json`),
          JSON.stringify(body.preset),
        );
        return { name: body.name };
      }
      if (route === '/api/characters/all') return [cardObj];
      if (route === '/api/characters/get') return cardObj;
      if (route === '/api/worldinfo/list') return [];
      throw new Error(`unexpected POST ${route}`);
    },
  };

  const vanilla = new VanillaStControlPlane({
    stateRoot: root,
    stRoot: root,
    userDataRoot,
    uploadRoot,
    hermesHome,
    gitTimeoutMs: 60000,
  }, httpMock);

  // 1. st.appearance.update works WITHOUT confirm and returns { before, after } changes
  const appRes = await vanilla.updateAppearance({ fontScale: 1.25, chatWidth: 70 });
  assert.equal(appRes.ok, true);
  assert.deepEqual(appRes.changes.font_scale, { before: 1.0, after: 1.25 });
  assert.deepEqual(appRes.changes.chat_width, { before: 50, after: 70 });
  assert.ok(appRes.preEditSnapshot, 'pre-write rolling snapshot must still be captured');

  // 2. st.preset.save works WITHOUT confirm and returns { before, after } changes
  const presetPlane = new StPresetsRegexQrPlane({ stateRoot: root, userDataRoot, uploadRoot }, httpMock);
  const presetRes = await presetPlane.savePreset({
    name: 'MyPreset',
    sampling: { openai_max_tokens: 8192, temperature: 0.8 },
  });
  assert.equal(presetRes.ok, true);
  assert.deepEqual(presetRes.changes.openai_max_tokens, { before: 65535, after: 8192 });
  assert.deepEqual(presetRes.changes.temperature, { before: 1.0, after: 0.8 });

  // 3. st.play.snapshot emits structured suggestedAction for unallowed regex & empty sub-API vars
  const snap = await buildPlaySnapshot({ userDataRoot }, httpMock, { avatar: 'PhoneCard.png' });
  assert.ok(snap.suggestedAction, 'st.play.snapshot must include suggestedAction when runtime/sub-API gaps exist');
  assert.ok(Array.isArray(snap.suggestedActions) && snap.suggestedActions.length >= 2);
  assert.ok(snap.suggestedActions.some((a) => a.tool === 'st.character.manage' && a.action === 'enable_card_runtime'));
  assert.ok(
    snap.suggestedActions.some(
      (a) => a.tool === 'st.variables.manage'
        && a.scope === 'character'
        && Array.isArray(a.placeholders)
        && a.placeholders.includes('$NORA_ACTIVE_API_URL'),
    ),
  );

  // 4. st.character.inspect emits suggestedAction when runtime regex not allowed
  const inspectPlane = new StInspectionPlane({
    baseUrl: 'http://127.0.0.1:8000',
    configPath: path.join(root, 'config.yaml'),
    mcpRoot,
    projectRoot: root,
    stRoot: root,
    userDataRoot,
  }, httpMock);
  const inspected = await inspectPlane.inspectCharacter('PhoneCard.png');
  assert.ok(inspected.suggestedAction, 'st.character.inspect must include suggestedAction when runtime is unallowed');
  assert.equal(inspected.suggestedAction.tool, 'st.character.manage');

  // 5. st.card.preflight on a card in HERMES_HOME with missing dependency emits suggestedAction -> st.extension.manage(install)
  const cardInHermes = path.join(hermesHome, 'needs-ext.json');
  await fs.writeFile(cardInHermes, JSON.stringify({
    spec: 'chara_card_v2',
    data: {
      name: 'NeedsExt',
      first_mes: 'Hi',
      extensions: {
        tavern_helper: { scripts: [{ name: 's1', content: 'console.log(1)', enabled: true }] },
      },
    },
  }));
  const preflight = await vanilla.preflightCard(cardInHermes);
  assert.equal(preflight.ok, true);
  assert.ok(preflight.missing.length > 0);
  assert.deepEqual(preflight.suggestedAction?.tool, 'st.extension.manage');
  assert.deepEqual(preflight.suggestedAction?.action, 'install');
});

test('Regression contract: zero isVanillaSt/1.x dead branches in nora-mcp/src and 100% active 53-tool runtime metadata & hints without confirm:true', async t => {
  // 1. Static scan of all TypeScript files in nora-mcp/src/
  const srcRoot = path.join(mcpRoot, 'src');
  async function walkTs(dir) {
    const out = [];
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) out.push(...(await walkTs(full)));
      else if (entry.name.endsWith('.ts')) out.push(full);
    }
    return out;
  }
  const tsFiles = await walkTs(srcRoot);
  assert.ok(tsFiles.length > 0);
  for (const file of tsFiles) {
    const text = await fs.readFile(file, 'utf8');
    const rel = path.relative(mcpRoot, file);
    assert.doesNotMatch(text, /\bisVanillaSt\b/, `${rel} must not contain dead isVanillaSt()`);
    assert.doesNotMatch(text, /\bnora\.control\.execute\b/, `${rel} must not contain retired nora.control.execute`);
    assert.doesNotMatch(text, /\bnora\.mvu_model\.configure\b/, `${rel} must not contain retired nora.mvu_model.configure`);
  }

  // Helper to assert every st.*/nora.* tool name in a serialized payload is in the active 53 tools and zero confirm:true / confirm=true
  const activeSet = new Set(EXPECTED_55_TOOLS);
  function assertOnlyActive53ToolHints(label, payload) {
    const text = typeof payload === 'string' ? payload : JSON.stringify(payload);
    assert.doesNotMatch(text, /confirm\s*[:=]\s*true/i, `${label} must not emit stale confirm: true / confirm=true`);
    const found = [...text.matchAll(/\b(?:st|nora)\.[a-z0-9_]+(?:\.[a-z0-9_]+)?\b/g)].map((m) => m[0]);
    const invalid = [...new Set(found.filter((name) => !activeSet.has(name)))];
    assert.deepEqual(invalid, [], `${label} referenced non-53/deleted tool names: ${JSON.stringify(invalid)}`);
  }

  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-mcp-meta-53-')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const userDataRoot = path.join(root, 'default-user');
  const uploadRoot = path.join(root, 'imports');
  const configPath = path.join(root, 'config.yaml');
  await fs.mkdir(path.join(userDataRoot, 'characters'), { recursive: true });
  await fs.mkdir(uploadRoot, { recursive: true });
  await fs.writeFile(configPath, 'port: 8000\nenableServerPlugins: false\n');

  const cardWithScripts = {
    avatar: 'Hero.png',
    name: 'Hero',
    data: {
      name: 'Hero',
      first_mes: 'Hello!',
      extensions: {
        regex_scripts: [{ id: 'r1', scriptName: 'UI', findRegex: '/a/', replaceString: '<b>a</b>', disabled: false }],
        tavern_helper: { scripts: [{ name: 's1', content: 'console.log(1)', enabled: true }] },
      },
    },
  };
  let settingsState = {
    extension_settings: {
      disabledExtensions: ['third-party/JS-Slash-Runner'],
      character_allowed_regex: [],
      tavern_helper: { script: { enabled: { global: true, characters: [] }, popuped: { characters: ['Hero.png'] } } },
      mvu_settings: { 更新方式: '随AI输出' },
      regex: [],
      quickReplyV2: { isEnabled: true, config: {} },
    },
  };
  const mockHttp = {
    get: async (route) => {
      if (route === '/api/extensions/discover') return [{ name: 'third-party/JS-Slash-Runner' }];
      return {};
    },
    post: async (route) => {
      if (route === '/api/settings/get') return { settings: JSON.stringify(settingsState), quickReplyPresets: [] };
      if (route === '/api/characters/all') return [cardWithScripts];
      if (route === '/api/characters/get') return cardWithScripts;
      if (route === '/api/groups/all') return [];
      if (route === '/api/worldinfo/list') return ['Book1'];
      if (route === '/api/worldinfo/get') {
        return { entries: { '0': { uid: 0, comment: '[initvar] state', key: [], content: 'x: 1', disable: false } } };
      }
      return {};
    },
  };

  // 2. InspectionPlane outputs (listCharacters, inspectCharacter, worldbook, mvu, plugin, regex, quickReply)
  const insp = new StInspectionPlane(
    { baseUrl: 'http://127.0.0.1:8000', configPath, mcpRoot, projectRoot: root, stRoot: root, userDataRoot },
    mockHttp,
  );
  const inspOutputs = {
    listCharacters: await insp.listCharacters(),
    inspectCharacter: await insp.inspectCharacter('Hero.png'),
    listWorldbooks: await insp.listWorldbooks(),
    inspectWorldbook: await insp.inspectWorldbook('Book1'),
    listWorldbookEntries: await insp.listWorldbookEntries('Book1'),
    getMvuSettings: await insp.getMvuSettings(),
    listMvuEntries: await insp.listMvuEntries({ book: 'Book1' }),
    pluginRegistry: await insp.pluginRegistry(),
    regexRegistry: await insp.regexRegistry(),
    quickReplyRegistry: await insp.quickReplyRegistry(),
  };
  assertOnlyActive53ToolHints('StInspectionPlane', inspOutputs);
  assert.equal(inspOutputs.listCharacters.chatListTool, 'st.character.manage');
  assert.equal(inspOutputs.listCharacters.characters[0].avatarStatus.replaceVia, "st.character.manage(action='edit_avatar', avatar, avatarFilePath)");
  assert.equal(inspOutputs.inspectCharacter.avatarStatus.replaceVia, "st.character.manage(action='edit_avatar', avatar, avatarFilePath)");
  assert.equal(inspOutputs.listWorldbooks.mutationTool, 'st.worldbook.manage');
  assert.equal(inspOutputs.inspectWorldbook.mutationTool, 'st.worldbook.entry');
  assert.equal(inspOutputs.listWorldbookEntries.mutationTool, 'st.worldbook.entry');
  assert.equal(inspOutputs.listMvuEntries.mutationTool, 'st.worldbook.entry');
  assert.equal(inspOutputs.getMvuSettings.connectionTool, 'st.extension.manage');
  assert.equal(inspOutputs.getMvuSettings.runtimeControlTool, 'st.extension.manage');
  assert.deepEqual(inspOutputs.getMvuSettings.runtimeActions, ['settings_get', 'settings_update', 'set_enabled']);
  assert.deepEqual(inspOutputs.pluginRegistry.frontendExtensionTools, ['st.extension.registry', 'st.extension.manage']);
  assert.equal(inspOutputs.regexRegistry.controlTool, 'st.regex.manage');
  assert.deepEqual(inspOutputs.regexRegistry.controlTools, ['st.regex.manage']);
  assert.equal(inspOutputs.quickReplyRegistry.mutationTool, 'st.quick_reply.manage');
  assert.deepEqual(inspOutputs.quickReplyRegistry.mutationTools, ['st.quick_reply.manage']);

  // 3. st-helpers inspectCardRuntimeReadiness blockingIssues[].fixAction (both popup-dismissed & not-allowed)
  const readiness1 = await inspectCardRuntimeReadiness(mockHttp, 'Hero.png', cardWithScripts);
  assertOnlyActive53ToolHints('inspectCardRuntimeReadiness(dismissed)', readiness1.blockingIssues);
  assert.ok(readiness1.blockingIssues.some((i) => i.code === 'TAVERN_HELPER_DISABLED' && i.fixAction === "st.extension.manage(action: 'set_enabled')"));
  assert.ok(readiness1.blockingIssues.some((i) => i.code === 'CHARACTER_REGEX_NOT_ALLOWED' && i.fixAction === "st.character.manage(action: 'enable_card_runtime')"));
  assert.ok(readiness1.blockingIssues.some((i) => i.code === 'TAVERN_HELPER_CHARACTER_SCRIPT_POPUP_DISMISSED' && i.fixAction === "st.character.manage(action: 'enable_card_runtime')"));

  settingsState.extension_settings.tavern_helper.script.popuped.characters = [];
  const readiness2 = await inspectCardRuntimeReadiness(mockHttp, 'Hero.png', cardWithScripts);
  assertOnlyActive53ToolHints('inspectCardRuntimeReadiness(not-allowed)', readiness2.blockingIssues);
  assert.ok(readiness2.blockingIssues.some((i) => i.code === 'TAVERN_HELPER_CHARACTER_SCRIPT_NOT_ALLOWED' && i.fixAction === "st.character.manage(action: 'enable_card_runtime')"));

  // 4. StExtensionPersonaPlane reserved key error guidance
  const extPlane = new StExtensionPersonaPlane({ stateRoot: root, userDataRoot, uploadRoot }, mockHttp);
  await assert.rejects(
    () => extPlane.updateExtensionSettings({ extensionKey: 'disabledExtensions', patch: {} }),
    (err) => {
      assert.equal(err.code, 'NORA_EXTENSION_SETTINGS_RESERVED');
      assertOnlyActive53ToolHints('NORA_EXTENSION_SETTINGS_RESERVED', err.message);
      assert.match(err.message, /st\.extension\.manage \(action: 'set_enabled'\)/);
      return true;
    },
  );

  // 5. external-cards fetchPublicCardToStaging nextStep guidance (using local mock fetchImpl)
  const sampleCardJson = JSON.stringify({ spec: 'chara_card_v2', data: { name: 'PublicCard', first_mes: 'Hi' } });
  const fakeFetch = async () => new Response(sampleCardJson, {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
  const fetched = await fetchPublicCardToStaging(
    { uploadRoot },
    { urlOrPath: 'https://files.catbox.moe/sample-card.json' },
    {
      fetchImpl: fakeFetch,
      dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }],
      preflightFn: async () => ({ ok: true, missing: [], disabled: [] }),
    },
  );
  assertOnlyActive53ToolHints('fetchPublicCardToStaging.nextStep', fetched.nextStep);
  assert.match(fetched.nextStep, /st\.extension\.manage/);
  assert.match(fetched.nextStep, /st\.character\.import\(\{ filePath: stagedFilePath \}\)/);
});

test('RP-17 blind-test fixes: st.variables.manage dot-path & no-allowSecretWrite delete, st.preset.inspect L1 regex/script directories, and st.chat.manage delete_tail', async t => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-mcp-rp17-')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const userDataRoot = path.join(root, 'default-user');
  const uploadRoot = path.join(root, 'imports');
  await fs.mkdir(path.join(userDataRoot, 'OpenAI Settings'), { recursive: true });
  await fs.mkdir(path.join(userDataRoot, 'chats', 'Alice'), { recursive: true });
  await fs.mkdir(uploadRoot, { recursive: true });
  await fs.writeFile(
    path.join(userDataRoot, 'secrets.json'),
    JSON.stringify({ api_key_custom: 'sk-active-live-key-9999' }),
  );

  // Helper simulating ST 1.20.1 recursive merge-attributes with '__@@UNSET@@__' sentinel
  function applyStMerge(target, patch) {
    for (const [k, v] of Object.entries(patch)) {
      if (v === '__@@UNSET@@__') {
        delete target[k];
      } else if (v && typeof v === 'object' && !Array.isArray(v) && target[k] && typeof target[k] === 'object' && !Array.isArray(target[k])) {
        applyStMerge(target[k], v);
      } else if (v && typeof v === 'object' && !Array.isArray(v)) {
        target[k] = structuredClone(v);
      } else {
        target[k] = v;
      }
    }
  }

  const charCard = {
    avatar: 'Alice.png',
    name: 'Alice',
    chat: 'ActiveChat.jsonl',
    data: {
      name: 'Alice',
      first_mes: 'Hello!',
      extensions: {
        tavern_helper: {
          scripts: [{ id: 'keep-s1', name: 'Phone', content: 'console.log(1)', enabled: true }],
          variables: {
            subApi: { apiurl: '', key: '', model: '' },
            'subApi.key': 'accidental-flat-value',
            secretToken: 'old-secret',
          },
        },
      },
    },
  };

  let settingsState = {
    main_api: 'openai',
    oai_settings: {
      chat_completion_source: 'custom',
      custom_url: 'https://api.example.com/v1',
      custom_model: 'gpt-4.1',
    },
    extension_settings: {
      variables: {
        global: {
          nestedCfg: { host: 'old.host', api_key: 'old-k' },
          topApiKey: 'top-secret',
        },
      },
    },
  };

  const mergePayloads = [];
  const httpMock = {
    get: async () => ({}),
    post: async (route, body) => {
      if (route === '/api/settings/get') return { settings: JSON.stringify(settingsState) };
      if (route === '/api/settings/save') {
        settingsState = JSON.parse(JSON.stringify(body));
        return { result: 'ok' };
      }
      if (route === '/api/characters/all') return [charCard];
      if (route === '/api/characters/get') return structuredClone(charCard);
      if (route === '/api/characters/merge-attributes') {
        mergePayloads.push(structuredClone(body));
        applyStMerge(charCard.data, body.data);
        return 'OK';
      }
      throw new Error(`unexpected POST ${route}`);
    },
  };

  const chatPlane = new StChatGroupBgConnPlane({ stateRoot: root, userDataRoot, uploadRoot }, httpMock);

  // 1a. Prototype pollution segments must be rejected
  for (const badKey of ['__proto__.polluted', 'subApi.__proto__', 'constructor.x', 'subApi.prototype', 'subApi..key']) {
    await assert.rejects(
      () => chatPlane.manageVariables({ action: 'set', scope: 'character', avatar: 'Alice.png', key: badKey, value: 'x' }),
      { code: 'NORA_VARIABLE_INVALID' },
      `Must reject forbidden path segment: ${badKey}`,
    );
  }

  // 1b. Flat top-level key 'subApi.key' takes priority on get & delete without allowSecretWrite
  const flatGet = await chatPlane.manageVariables({ action: 'get', scope: 'character', avatar: 'Alice.png', key: 'subApi.key' });
  assert.equal(flatGet.found, true);
  assert.equal(flatGet.value, '<REDACTED>');

  const flatDel = await chatPlane.manageVariables({ action: 'delete', scope: 'character', avatar: 'Alice.png', key: 'subApi.key' });
  assert.equal(flatDel.ok, true);
  assert.equal(flatDel.deleted, true);
  assert.equal(Object.prototype.hasOwnProperty.call(charCard.data.extensions.tavern_helper.variables, 'subApi.key'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(charCard.data.extensions.tavern_helper.variables.subApi, 'key'), true);

  // 1c. Now flat 'subApi.key' is gone -> dot-path set/get/delete targets nested charVars.subApi.*
  const setUrl = await chatPlane.manageVariables({
    action: 'set', scope: 'character', avatar: 'Alice.png', key: 'subApi.apiurl', value: '$NORA_ACTIVE_API_URL',
  });
  assert.equal(setUrl.ok, true);
  assert.equal(setUrl.value, 'https://api.example.com/v1');
  assert.equal(charCard.data.extensions.tavern_helper.variables.subApi.apiurl, 'https://api.example.com/v1');
  assert.equal(Object.prototype.hasOwnProperty.call(charCard.data.extensions.tavern_helper.variables, 'subApi.apiurl'), false);

  // Plaintext secret into nested leaf 'key' still blocked without allowSecretWrite
  await assert.rejects(
    () => chatPlane.manageVariables({
      action: 'set', scope: 'character', avatar: 'Alice.png', key: 'subApi.key', value: 'sk-raw-secret-1234',
    }),
    { code: 'NORA_SENSITIVE_FIELD_DENIED' },
  );

  // Placeholder '$NORA_ACTIVE_API_KEY' allowed into nested 'subApi.key'
  const setKey = await chatPlane.manageVariables({
    action: 'set', scope: 'character', avatar: 'Alice.png', key: 'subApi.key', value: '$NORA_ACTIVE_API_KEY',
  });
  assert.equal(setKey.ok, true);
  assert.equal(setKey.value, '<REDACTED>');
  assert.equal(charCard.data.extensions.tavern_helper.variables.subApi.key, 'sk-active-live-key-9999');

  const getNestedUrl = await chatPlane.manageVariables({ action: 'get', scope: 'character', avatar: 'Alice.png', key: 'subApi.apiurl' });
  assert.equal(getNestedUrl.found, true);
  assert.equal(getNestedUrl.value, 'https://api.example.com/v1');

  const getNestedKey = await chatPlane.manageVariables({ action: 'get', scope: 'character', avatar: 'Alice.png', key: 'subApi.key' });
  assert.equal(getNestedKey.found, true);
  assert.equal(getNestedKey.value, '<REDACTED>');

  // Delete nested 'subApi.key' without allowSecretWrite uses UNSET_SENTINEL and preserves sibling subApi.apiurl
  mergePayloads.length = 0;
  const delNestedKey = await chatPlane.manageVariables({ action: 'delete', scope: 'character', avatar: 'Alice.png', key: 'subApi.key' });
  assert.equal(delNestedKey.ok, true);
  assert.equal(delNestedKey.deleted, true);
  assert.equal(mergePayloads[0].data.extensions.tavern_helper.variables.subApi.key, '__@@UNSET@@__');
  assert.equal('key' in charCard.data.extensions.tavern_helper.variables.subApi, false);
  assert.equal(charCard.data.extensions.tavern_helper.variables.subApi.apiurl, 'https://api.example.com/v1');

  // 1d. Global & local scopes also support dot-path & sensitive key deletion without allowSecretWrite
  const setGlobalNested = await chatPlane.manageVariables({ action: 'set', scope: 'global', key: 'nestedCfg.host', value: 'new.host' });
  assert.equal(setGlobalNested.value, 'new.host');
  assert.equal(settingsState.extension_settings.variables.global.nestedCfg.host, 'new.host');
  const delGlobalNestedKey = await chatPlane.manageVariables({ action: 'delete', scope: 'global', key: 'nestedCfg.api_key' });
  assert.equal(delGlobalNestedKey.deleted, true);
  assert.equal('api_key' in settingsState.extension_settings.variables.global.nestedCfg, false);
  const delGlobalTopSecret = await chatPlane.manageVariables({ action: 'delete', scope: 'global', key: 'topApiKey' });
  assert.equal(delGlobalTopSecret.deleted, true);

  // 2. st.preset.inspect L1 top-level presetRegexDirectory & presetScriptDirectory on a 120-block megapreset
  const megaPrompts = Array.from({ length: 120 }, (_, i) => ({
    identifier: `blk_${i}`,
    name: `Block ${i}`,
    role: 'system',
    content: `Prompt body ${i} `.repeat(20),
    enabled: i % 2 === 0,
  }));
  const megaPreset = {
    temperature: 1.0,
    prompts: megaPrompts,
    prompt_order: [{ character_id: 100001, order: megaPrompts.map((p, i) => ({ identifier: p.identifier, enabled: i % 2 === 0 })) }],
    extensions: {
      hugeBlob: 'x'.repeat(8000),
      regex_scripts: [
        { id: 'rx-opt', scriptName: '底部选项框渲染', findRegex: '/<opt>/g', replaceString: '<div>opt</div>', disabled: false },
        { id: 'rx-off', scriptName: '隐藏思考标签', findRegex: '/<think>/g', replaceString: '', disabled: true },
      ],
      tavern_helper: {
        scripts: [
          { id: 'sc-ui', name: '状态栏交互', content: 'console.log("ui")', enabled: true },
          { id: 'sc-dbg', name: '调试面板', content: 'console.log("dbg")', enabled: false },
        ],
      },
    },
  };
  await fs.writeFile(path.join(userDataRoot, 'OpenAI Settings', 'MegaRP.json'), JSON.stringify(megaPreset));
  const presetPlane = new StPresetsRegexQrPlane({ stateRoot: root, userDataRoot, uploadRoot }, httpMock);
  const inspL1 = await presetPlane.inspectPreset({ name: 'MegaRP' });
  assert.equal(inspL1.ok, true);
  assert.deepEqual(inspL1.presetRegexDirectory, ['+ rx-opt|底部选项框渲染', '- rx-off|隐藏思考标签']);
  assert.deepEqual(inspL1.presetScriptDirectory, ['+ sc-ui|状态栏交互', '- sc-dbg|调试面板']);

  // 3. st.chat.manage action: 'delete_tail' (auto-locate active chat, preserve header + greeting, pre-edit snapshot)
  const chatPath = path.join(userDataRoot, 'chats', 'Alice', 'ActiveChat.jsonl');
  const initialChatLines = [
    JSON.stringify({ user_name: 'User', character_name: 'Alice', chat_metadata: { variables: { localNest: { token: 'abc', flag: 1 } } } }),
    JSON.stringify({ name: 'Alice', is_user: false, mes: 'Welcome greeting line 1!' }),
    JSON.stringify({ name: 'User', is_user: true, mes: 'User msg 1' }),
    JSON.stringify({ name: 'Alice', is_user: false, mes: 'AI reply 1' }),
    JSON.stringify({ name: 'User', is_user: true, mes: 'User bad msg 2' }),
    JSON.stringify({ name: 'Alice', is_user: false, mes: 'AI broken reply 2' }),
  ];
  await fs.writeFile(chatPath, `${initialChatLines.join('\n')}\n`, 'utf8');

  // Also test local variable dot-path & sensitive delete on this chat file
  const delLocalNestedSecret = await chatPlane.manageVariables({
    action: 'delete', scope: 'local', avatar: 'Alice.png', chatFile: 'ActiveChat.jsonl', key: 'localNest.token',
  });
  assert.equal(delLocalNestedSecret.deleted, true);
  const getLocalNestedFlag = await chatPlane.manageVariables({
    action: 'get', scope: 'local', avatar: 'Alice.png', chatFile: 'ActiveChat.jsonl', key: 'localNest.flag',
  });
  assert.equal(getLocalNestedFlag.found, true);
  assert.equal(getLocalNestedFlag.value, 1);

  // delete_tail with omitted chatFile and default count=2
  const trim1 = await chatPlane.manageChat({ action: 'delete_tail', avatar: 'Alice.png' });
  assert.equal(trim1.ok, true);
  assert.equal(trim1.saved, true);
  assert.equal(trim1.verified, true);
  assert.equal(trim1.reloadRequired, true);
  assert.equal(trim1.action, 'delete_tail');
  assert.equal(trim1.chatFile, 'ActiveChat.jsonl');
  assert.equal(trim1.removedCount, 2);
  assert.equal(trim1.remainingMessageCount, 3);
  assert.ok(trim1.preEditSnapshot, 'delete_tail must capture preEditSnapshot');

  // delete_tail with count=10 must stop at line 1 (preserve header line 0 and greeting line 1)
  const trim2 = await chatPlane.manageChat({ action: 'delete_tail', avatar: 'Alice.png', count: 10 });
  assert.equal(trim2.removedCount, 2);
  assert.equal(trim2.remainingMessageCount, 1);
  const afterTrim2 = (await fs.readFile(chatPath, 'utf8')).trim().split('\n');
  assert.equal(afterTrim2.length, 2);
  assert.equal(JSON.parse(afterTrim2[1]).mes, 'Welcome greeting line 1!');

  // delete_tail when only header + greeting remain safely returns removedCount: 0
  const trim3 = await chatPlane.manageChat({ action: 'delete_tail', avatar: 'Alice.png', count: 2 });
  assert.equal(trim3.ok, true);
  assert.equal(trim3.removedCount, 0);
  assert.equal(trim3.remainingMessageCount, 1);
});
