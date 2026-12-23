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
import { VanillaStControlPlane } from '../dist/st/vanilla-control-plane.js';
import { StInspectionPlane } from '../dist/st/inspection-plane.js';

const mcpRoot = fileURLToPath(new URL('..', import.meta.url));

const EXPECTED_53_TOOLS = [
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
  // 7. Chats & groups (5)
  'st.chat.read_recent',
  'st.chat.search',
  'st.chat.authors_note',
  'st.chat.manage',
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

test('Stage 1.2 contract: tools/list exposes exactly 53 orthogonal 3.0 tools, 0 legacy tools, 100% <=80-char first sentence, and key parameter .describe()', async t => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-mcp-53-')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const dataRoot = path.join(root, 'vanilla-st');
  const userDataRoot = path.join(dataRoot, 'default-user');
  const stRoot = path.join(root, 'st-app');
  const configPath = path.join(root, 'vanilla-st-runtime', 'config.yaml');
  await fs.mkdir(userDataRoot, { recursive: true });
  await fs.mkdir(stRoot, { recursive: true });
  await fs.mkdir(path.dirname(configPath), { recursive: true });
  await fs.writeFile(path.join(stRoot, 'package.json'), JSON.stringify({ name: 'sillytavern', version: '1.19.1' }));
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
  assert.equal(names.length, 53, `Expected exactly 53 tools, got ${names.length}`);
  assert.deepEqual(names, EXPECTED_53_TOOLS);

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

  // Verify 12 high-frequency inline signatures in <=80 char first sentence
  for (const [toolName, pattern] of [
    ['nora.status', /\{\}/],
    ['st.play.snapshot', /\{avatar\?\}|\{all:true\}/],
    ['st.character.list', /\{\}/],
    ['st.character.import', /\{filePath\}/],
    ['st.card.preflight', /\{filePath\}/],
    ['st.chat.read_recent', /\{avatar\?/],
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
  assert.match(propDesc('st.preset.save', 'basePresetName'), /Default/);
  assert.match(propDesc('st.connection.profile_manage', 'preset'), /""/);
  assert.match(propDesc('st.character.manage', 'all'), /enable_card_runtime|all/i);
  assert.match(propDesc('st.appearance.update', 'customCss'), /--nora-safe-bottom-override/);
  assert.match(propDesc('st.card.create', 'statusBar'), /StatusData/);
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
