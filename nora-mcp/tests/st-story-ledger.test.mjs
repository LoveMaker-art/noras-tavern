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

function makeStubStServer(initialSettings, characters = []) {
  let settings = structuredClone(initialSettings);
  const requests = [];

  const readBody = (req) => new Promise((resolve) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });

  const srv = http.createServer(async (req, res) => {
    const raw = await readBody(req);
    const body = raw ? JSON.parse(raw) : {};
    requests.push({ method: req.method, url: req.url, headers: req.headers, body });
    res.setHeader('content-type', 'application/json');

    if (req.url === '/version') {
      res.end(JSON.stringify({ pkgVersion: '1.20.1', gitBranch: 'release' }));
      return;
    }
    if (req.url === '/csrf-token') {
      res.end(JSON.stringify({ token: 'csrf-ledger-test' }));
      return;
    }
    if (req.url === '/api/settings/get') {
      res.end(JSON.stringify({ settings: JSON.stringify(settings) }));
      return;
    }
    if (req.url === '/api/settings/save') {
      settings = body;
      res.end(JSON.stringify({ result: 'ok' }));
      return;
    }
    if (req.url === '/api/characters/all') {
      res.end(JSON.stringify(characters));
      return;
    }
    if (req.url === '/api/characters/get') {
      const target = characters.find((c) => c.avatar === body.avatar_url || c.name === body.avatar_url);
      if (target) {
        res.end(JSON.stringify(target));
        return;
      }
      res.statusCode = 404;
      res.end(JSON.stringify({ error: 'not found' }));
      return;
    }
    if (req.url === '/api/worldinfo/list') {
      res.end(JSON.stringify([]));
      return;
    }
    if (req.url === '/api/extensions/discover') {
      res.end(JSON.stringify([
        { name: 'third-party/JS-Slash-Runner', type: 'local' },
        { name: 'third-party/ST-Prompt-Template', type: 'local' },
        { name: 'third-party/advanced-preset', type: 'local' },
        { name: 'third-party/nora-story-ledger', type: 'local' },
      ]));
      return;
    }
    if (req.url === '/__nora_edge/ledger/rebuild') {
      res.end(JSON.stringify({ ok: true, action: 'started' }));
      return;
    }
    if (req.url === '/__nora_edge/ledger/catchup') {
      res.end(JSON.stringify({ ok: true, action: 'started' }));
      return;
    }
    if (req.url === '/__nora_edge/ledger/skip-history') {
      res.end(JSON.stringify({ ok: true, action: 'skipped_history' }));
      return;
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ error: 'not found' }));
  });

  return { server: srv, requests, getSettings: () => settings };
}

async function seedFixture(root, { settings, characters, chatLines, ledgerConfig, ledgerSecrets, chatLedger } = {}) {
  const dataRoot = path.join(root, 'vanilla-st');
  const userDataRoot = path.join(dataRoot, 'default-user');
  const stRoot = path.join(root, 'st-app');
  const logsDir = path.join(root, 'logs');
  const configPath = path.join(root, 'vanilla-st-runtime', 'config.yaml');
  const ledgerRoot = path.join(root, 'nora-ledger');

  for (const dir of [
    path.join(userDataRoot, 'chats', 'Linlang'),
    path.join(userDataRoot, 'characters'),
    path.join(userDataRoot, 'OpenAI Settings'),
    path.join(userDataRoot, 'extensions', 'nora-story-ledger'),
    stRoot,
    logsDir,
    path.dirname(configPath),
    ledgerRoot,
  ]) {
    await fs.mkdir(dir, { recursive: true });
  }

  await fs.writeFile(path.join(stRoot, 'package.json'), JSON.stringify({ name: 'sillytavern', version: '1.20.1' }));
  await fs.writeFile(path.join(userDataRoot, 'settings.json'), JSON.stringify(settings, null, 2));
  await fs.writeFile(path.join(userDataRoot, 'secrets.json'), JSON.stringify({
    api_key_custom: [
      { id: 'sec-active', value: 'sk-active-secret-9999', label: 'Active', active: true },
      { id: 'sec-fast', value: 'sk-fast-profile-8888', label: 'Fast', active: false },
    ],
    api_key_deepseek: [
      { id: 'sec-ds', value: 'sk-deepseek-secret-7777', label: 'DS', active: true },
    ],
  }, null, 2), { mode: 0o600 });

  if (chatLines) {
    await fs.writeFile(
      path.join(userDataRoot, 'chats', 'Linlang', 'main-story.jsonl'),
      chatLines.map((l) => JSON.stringify(l)).join('\n') + '\n',
    );
  }

  if (ledgerConfig) {
    await fs.writeFile(path.join(ledgerRoot, 'config.json'), JSON.stringify(ledgerConfig, null, 2), { mode: 0o600 });
  }
  if (ledgerSecrets) {
    await fs.writeFile(path.join(ledgerRoot, 'secrets.json'), JSON.stringify(ledgerSecrets, null, 2), { mode: 0o600 });
  }
  if (chatLedger) {
    const charDir = path.join(ledgerRoot, 'Linlang.png');
    await fs.mkdir(charDir, { recursive: true });
    await fs.writeFile(path.join(charDir, 'main-story.json'), JSON.stringify(chatLedger, null, 2), { mode: 0o600 });
  }

  return { dataRoot, userDataRoot, stRoot, logsDir, configPath, ledgerRoot };
}

test('US-003 st.ledger.read auto-locates active card/chat, folds bounded output, detects nativeSummarizeConflict, leaks zero secrets, and triggers zero LLM calls', async (t) => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-mcp-ledger-read-')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const characters = [
    {
      avatar: 'Linlang.png',
      name: '琳琅',
      description: '旧宗门剑修',
      first_mes: '月色洒在青石阶上，她回头望向你。',
      data: { name: '琳琅', first_mes: '月色洒在青石阶上，她回头望向你。', extensions: {} },
    },
  ];
  const settings = {
    main_api: 'openai',
    oai_settings: {
      chat_completion_source: 'custom',
      custom_url: 'http://api.clawling.io/v1',
      custom_model: 'deepseek-reasoner',
    },
    extension_settings: {
      disabledExtensions: [],
      memory: { source: 'main', memoryFrozen: false, force: 0 },
      connectionManager: {
        selectedProfile: 'p-main',
        profiles: [
          { id: 'p-main', name: 'Main-Reasoner', mode: 'cc', api: 'custom', 'api-url': 'http://api.clawling.io/v1', model: 'deepseek-reasoner', 'secret-id': 'sec-active' },
          { id: 'p-fast', name: 'Fast-Flash', mode: 'cc', api: 'custom', 'api-url': 'http://api.clawling.io/v1', model: 'gemini-2.5-flash', 'secret-id': 'sec-fast' },
        ],
      },
    },
  };
  const chatLines = [
    { user_name: '主角', character_name: '琳琅', chat_metadata: {} },
    { name: '琳琅', is_user: false, mes: '序章开场' },
    { name: '主角', is_user: true, mes: '第1轮提问' },
    { name: '琳琅', is_user: false, mes: '第1轮回应' },
  ];
  const chatLedger = {
    schema: 'nora-story-ledger-chat/1',
    characterId: 'Linlang.png',
    chatId: 'main-story',
    floorDigests: Array.from({ length: 40 }, (_, i) => `digest-${i}`),
    coveredEndFloor: 32,
    l2: [],
    l1: [
      { id: 'L1-1', chapterIndex: 1, startFloor: 1, endFloor: 16, title: '青石初遇', summary: '主角与琳琅在青石阶定下子时藏书阁之约。' },
      { id: 'L1-2', chapterIndex: 2, startFloor: 17, endFloor: 32, title: '暗格残卷', summary: '二人在藏书阁暗格发现半块刻有旧宗门徽记的青铜令牌。' },
    ],
    ledger: {
      scene_brief: '子时藏书阁二层，雨声渐急，令牌微光闪烁。',
      facts: ['琳琅袖口沾有朱砂', '藏书阁暗格藏着旧宗门残卷'],
      open_threads: ['另一半青铜令牌在谁手中', '北门守卫的真实身份'],
      resolved_threads: ['找到藏书阁暗格机关'],
    },
    modelMeta: {
      mode: 'follow_main',
      source: 'custom',
      model: 'deepseek-reasoner',
      lastLatencyMs: 28000,
      avgLatencyMs: 27500,
      totalCalls: 2,
      lastError: 'Upstream timeout sk-leak-redacted-12345',
      slowMainModelHint: true,
    },
    updatedAt: '2026-12-29T10:00:00.000Z',
  };

  const fx = await seedFixture(root, {
    settings,
    characters,
    chatLines,
    ledgerSecrets: { schema: 'nora-story-ledger-secrets/1', customApiKey: 'sk-custom-ledger-0000' },
    chatLedger,
  });

  const stub = makeStubStServer(settings, characters);
  await new Promise((r) => stub.server.listen(0, '127.0.0.1', r));
  t.after(() => stub.server.close());
  const port = stub.server.address().port;
  await fs.writeFile(fx.configPath, `port: ${port}\ndataRoot: ${JSON.stringify(fx.dataRoot)}\nlisten: false\n`);

  const client = new Client({ name: 'ledger-read-test', version: '1.0.0' });
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [path.join(mcpRoot, 'dist', 'server.js')],
    env: {
      PATH: process.env.PATH || '',
      ST_MCP_MODE: 'read-only',
      ST_MCP_STATE_ROOT: root,
      ST_MCP_ST_ROOT: fx.stRoot,
      ST_MCP_NATIVE_DATA_ROOT: fx.dataRoot,
      ST_MCP_USER_DATA_ROOT: fx.userDataRoot,
      ST_MCP_CONFIG_PATH: fx.configPath,
      ST_MCP_BASE_URL: `http://127.0.0.1:${port}`,
      ST_MCP_LOG_DIRS: fx.logsDir,
    },
    stderr: 'pipe',
  }));
  t.after(() => client.close().catch(() => {}));

  const call = async (name, args = {}) => {
    const res = await client.callTool({ name, arguments: args });
    return { isError: res.isError === true, data: JSON.parse(res.content[0].text), rawText: res.content[0].text };
  };

  // 1. st.ledger.read({}) auto-locates active character & chat in read-only mode
  const readRes = await call('st.ledger.read', {});
  assert.equal(readRes.isError, false, JSON.stringify(readRes.data));
  assert.equal(readRes.data.ok, true);
  assert.equal(readRes.data.characterAvatar, 'Linlang.png');
  assert.equal(readRes.data.chatFile, 'main-story.jsonl');
  assert.equal(readRes.data.coveredEndFloor, 32);
  assert.equal(readRes.data.totalFloors, 40);
  assert.equal(readRes.data.l1.length, 2);
  assert.equal(readRes.data.ledger.open_threads.length, 2);
  assert.equal(readRes.data.nativeSummarizeConflict, true);
  assert.equal(readRes.data.modelMeta.slowMainModelHint, true);
  assert.equal(readRes.data.modelMeta.avgLatencyMs, 27500);
  // Zero secrets leaked anywhere in output
  assert.equal(readRes.rawText.includes('sk-custom-ledger-0000'), false);
  assert.equal(readRes.rawText.includes('sk-active-secret-9999'), false);
  assert.equal(readRes.rawText.includes('sk-leak-redacted-12345'), false);
  // Zero pre-write snapshots created on read
  const snapExists = await fs.access(path.join(root, 'st-pre-edit-snapshots')).then(() => true, () => false);
  assert.equal(snapExists, false);

  // 2. st.ledger.manage(action='status') works in read-only mode, while write actions are denied
  const statusRes = await call('st.ledger.manage', { action: 'status' });
  assert.equal(statusRes.isError, false, JSON.stringify(statusRes.data));
  assert.equal(statusRes.data.config.hasCustomApiKey, true);
  assert.equal(statusRes.rawText.includes('sk-custom-ledger-0000'), false);

  const deniedWrite = await call('st.ledger.manage', { action: 'set_enabled', enabled: false });
  assert.equal(deniedWrite.isError, true);
  assert.equal(deniedWrite.data.code, 'NORA_READ_ONLY_DENIED');

  // 3. st.play.snapshot single card includes lightweight ledgerSummary within <= 12,000 char budget
  const snapRes = await call('st.play.snapshot', {});
  assert.equal(snapRes.isError, false, JSON.stringify(snapRes.data));
  assert.ok(snapRes.rawText.length <= 12000, `play.snapshot exceeded 12000 chars: ${snapRes.rawText.length}`);
  assert.ok(snapRes.data.ledgerSummary, 'single-card st.play.snapshot must include ledgerSummary');
  assert.equal(snapRes.data.ledgerSummary.coveredEndFloor, 32);
  assert.equal(snapRes.data.ledgerSummary.totalFloors, 40);
  assert.equal(snapRes.data.ledgerSummary.openThreadsCount, 2);
  assert.equal(snapRes.data.ledgerSummary.slowMainModelHint, true);
  assert.equal(snapRes.data.ledgerSummary.nativeSummarizeConflict, true);
  assert.ok(snapRes.data.ledgerSummary.sceneBrief.includes('藏书阁'));
});

test('US-003 st.ledger.manage writes atomically with pre-write snapshots, placeholder resolution, clawling https upgrade, NORA_SENSITIVE_FIELD_DENIED guard, and reload-rev', async (t) => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-mcp-ledger-manage-')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const characters = [{ avatar: 'Linlang.png', name: '琳琅', data: { name: '琳琅', extensions: {} } }];
  const settings = {
    main_api: 'openai',
    oai_settings: {
      chat_completion_source: 'custom',
      custom_url: 'http://api.clawling.io/v1',
      custom_model: 'deepseek-reasoner',
    },
    extension_settings: {
      disabledExtensions: [],
      connectionManager: {
        selectedProfile: 'p-main',
        profiles: [
          { id: 'p-main', name: 'Main-Reasoner', mode: 'cc', api: 'custom', 'api-url': 'http://api.clawling.io/v1', model: 'deepseek-reasoner', 'secret-id': 'sec-active' },
          { id: 'p-fast', name: 'Fast-Flash', mode: 'cc', api: 'custom', 'api-url': 'http://api.clawling.io/v1', model: 'gemini-2.5-flash', 'secret-id': 'sec-fast' },
        ],
      },
    },
  };
  const chatLines = [
    { user_name: '主角', character_name: '琳琅', chat_metadata: {} },
    { name: '琳琅', is_user: false, mes: '开场' },
  ];

  const fx = await seedFixture(root, {
    settings,
    characters,
    chatLines,
    chatLedger: {
      schema: 'nora-story-ledger-chat/1',
      characterId: 'Linlang.png',
      chatId: 'main-story',
      coveredEndFloor: 16,
      l1: [{ id: 'L1-1', startFloor: 1, endFloor: 16, title: '旧章', summary: '旧摘要' }],
      l2: [],
      ledger: { scene_brief: '旧场景', facts: ['旧事实'], open_threads: [], resolved_threads: [] },
    },
  });

  const stub = makeStubStServer(settings, characters);
  await new Promise((r) => stub.server.listen(0, '127.0.0.1', r));
  t.after(() => stub.server.close());
  const port = stub.server.address().port;
  await fs.writeFile(fx.configPath, `port: ${port}\ndataRoot: ${JSON.stringify(fx.dataRoot)}\nlisten: false\n`);

  const client = new Client({ name: 'ledger-manage-test', version: '1.0.0' });
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [path.join(mcpRoot, 'dist', 'server.js')],
    env: {
      PATH: process.env.PATH || '',
      ST_MCP_MODE: 'operator',
      ST_MCP_STATE_ROOT: root,
      ST_MCP_ST_ROOT: fx.stRoot,
      ST_MCP_NATIVE_DATA_ROOT: fx.dataRoot,
      ST_MCP_USER_DATA_ROOT: fx.userDataRoot,
      ST_MCP_CONFIG_PATH: fx.configPath,
      ST_MCP_BASE_URL: `http://127.0.0.1:${port}`,
      ST_MCP_LOG_DIRS: fx.logsDir,
    },
    stderr: 'pipe',
  }));
  t.after(() => client.close().catch(() => {}));

  const call = async (name, args = {}) => {
    const res = await client.callTool({ name, arguments: args });
    return { isError: res.isError === true, data: JSON.parse(res.content[0].text), rawText: res.content[0].text };
  };

  // 1. Plaintext apiKey without allowSecretWrite: true -> NORA_SENSITIVE_FIELD_DENIED & ZERO writes
  const blockedKey = await call('st.ledger.manage', {
    action: 'configure_model',
    mode: 'custom',
    customUrl: 'https://api.example.com/v1',
    customModel: 'gpt-4o-mini',
    apiKey: 'sk-plaintext-deny-12345',
  });
  assert.equal(blockedKey.isError, true);
  assert.equal(blockedKey.data.code, 'NORA_SENSITIVE_FIELD_DENIED');
  assert.equal(blockedKey.rawText.includes('sk-plaintext-deny'), false);
  const secExistsAfterDeny = await fs.access(path.join(fx.ledgerRoot, 'secrets.json')).then(() => true, () => false);
  assert.equal(secExistsAfterDeny, false, 'Denied write must not create secrets.json');

  // 2. mode='profile' binds Fast-Flash cleanly with zero key copying & advances reload-rev
  const profileRes = await call('st.ledger.manage', {
    action: 'configure_model',
    mode: 'profile',
    profileName: 'Fast-Flash',
  });
  assert.equal(profileRes.isError, false, JSON.stringify(profileRes.data));
  assert.equal(profileRes.data.config.model.mode, 'profile');
  assert.equal(profileRes.data.config.model.profileId, 'p-fast');
  assert.equal(profileRes.data.config.model.profileName, 'Fast-Flash');
  assert.equal(profileRes.data.hasApiKey, true);
  assert.equal(profileRes.data.reloadRequired, true);
  assert.ok(profileRes.data.preEditSnapshot?.path);
  assert.equal(profileRes.rawText.includes('sk-fast-profile-8888'), false);
  const revAfterProfile = JSON.parse(await fs.readFile(path.join(fx.logsDir, 'mcp-reload-rev.json'), 'utf8'));
  assert.equal(revAfterProfile.tool, 'st.ledger.manage');

  // 3. mode='custom' with $NORA_PROFILE_API_* placeholders resolves in memory, upgrades http://api.clawling.io -> https://, writes 0o600 secrets.json
  const customPlaceholderRes = await call('st.ledger.manage', {
    action: 'configure_model',
    mode: 'custom',
    customUrl: '$NORA_PROFILE_API_URL:Fast-Flash',
    customModel: '$NORA_PROFILE_API_MODEL:Fast-Flash',
    apiKey: '$NORA_PROFILE_API_KEY:Fast-Flash',
  });
  assert.equal(customPlaceholderRes.isError, false, JSON.stringify(customPlaceholderRes.data));
  assert.equal(customPlaceholderRes.data.config.model.mode, 'custom');
  assert.equal(customPlaceholderRes.data.config.model.customUrl, 'https://api.clawling.io/v1');
  assert.equal(customPlaceholderRes.data.config.model.customModel, 'gemini-2.5-flash');
  assert.equal(customPlaceholderRes.data.hasApiKey, true);
  assert.equal(customPlaceholderRes.data.usedPlaceholders, true);
  assert.equal(customPlaceholderRes.rawText.includes('sk-fast-profile-8888'), false);

  const savedSecrets = JSON.parse(await fs.readFile(path.join(fx.ledgerRoot, 'secrets.json'), 'utf8'));
  assert.equal(savedSecrets.customApiKey, 'sk-fast-profile-8888');
  if (process.platform !== 'win32') {
    const mode = (await fs.stat(path.join(fx.ledgerRoot, 'secrets.json'))).mode & 0o777;
    assert.equal(mode, 0o600, `secrets.json must be 0o600, got ${mode.toString(8)}`);
  }

  // 4. Plaintext apiKey WITH allowSecretWrite: true writes 0o600 secrets.json and leaks zero secrets in receipt or pre-edit snapshot
  const explicitKeyRes = await call('st.ledger.manage', {
    action: 'configure_model',
    mode: 'custom',
    customUrl: 'https://api.openai.com/v1',
    customModel: 'gpt-4o-mini',
    apiKey: 'sk-explicit-allow-5555',
    allowSecretWrite: true,
  });
  assert.equal(explicitKeyRes.isError, false, JSON.stringify(explicitKeyRes.data));
  assert.equal(explicitKeyRes.data.hasApiKey, true);
  assert.equal(explicitKeyRes.rawText.includes('sk-explicit-allow-5555'), false);
  const savedSecrets2 = JSON.parse(await fs.readFile(path.join(fx.ledgerRoot, 'secrets.json'), 'utf8'));
  assert.equal(savedSecrets2.customApiKey, 'sk-explicit-allow-5555');

  // Verify pre-edit snapshots contain ZERO raw secrets
  const snapDir = path.join(root, 'st-pre-edit-snapshots', 'ledger');
  const snapFiles = await fs.readdir(snapDir);
  assert.ok(snapFiles.length >= 2);
  for (const sf of snapFiles) {
    const content = await fs.readFile(path.join(snapDir, sf), 'utf8');
    assert.equal(content.includes('sk-fast-profile-8888'), false);
    assert.equal(content.includes('sk-explicit-allow-5555'), false);
  }

  // 5. set_enabled per-character & global
  const cardOff = await call('st.ledger.manage', {
    action: 'set_enabled',
    characterAvatar: 'Linlang.png',
    enabled: false,
  });
  assert.equal(cardOff.isError, false, JSON.stringify(cardOff.data));
  assert.equal(cardOff.data.config.characterOverrides['Linlang.png'].enabled, false);
  assert.equal(cardOff.data.reloadRequired, true);

  const globalToggle = await call('st.ledger.manage', {
    action: 'set_enabled',
    enabled: false,
  });
  assert.equal(globalToggle.isError, false);
  assert.equal(globalToggle.data.config.enabled, false);

  // 6. rebuild resets persisted chat ledger & notifies edge proxy
  const rebuildRes = await call('st.ledger.manage', {
    action: 'rebuild',
    characterAvatar: 'Linlang.png',
    chatFile: 'main-story.jsonl',
  });
  assert.equal(rebuildRes.isError, false, JSON.stringify(rebuildRes.data));
  assert.equal(rebuildRes.data.edgeTriggered, true);
  assert.equal(rebuildRes.data.reloadRequired, true);
  const resetChat = JSON.parse(await fs.readFile(path.join(fx.ledgerRoot, 'Linlang.png', 'main-story.json'), 'utf8'));
  assert.equal(resetChat.coveredEndFloor, 0);
  assert.deepEqual(resetChat.l1, []);

  // 7. Reserved extension guard blocks uninstalling nora-story-ledger
  const uninstallBlocked = await call('st.extension.manage', {
    action: 'uninstall',
    extensionName: 'nora-story-ledger',
  });
  assert.equal(uninstallBlocked.isError, true);
  assert.equal(uninstallBlocked.data.code, 'NORA_EXTENSION_RESERVED_NAME');
});

test('US-003 detectNativeSummarizeConflictFromSettings honors ST 1.20.1 disabledExtensions, memory_frozen/memoryFrozen, source, and promptInterval/wordsInterval', async () => {
  const { detectNativeSummarizeConflictFromSettings } = await import('../dist/st/ledger-plane.js');

  assert.equal(
    detectNativeSummarizeConflictFromSettings({
      extension_settings: {
        disabledExtensions: ['memory'],
        memory: { source: 'main', memoryFrozen: false, promptInterval: 10 },
      },
    }).conflict,
    false,
  );
  assert.equal(
    detectNativeSummarizeConflictFromSettings({
      extension_settings: {
        disabledExtensions: [],
        memory: { source: 'main', memory_frozen: true, promptInterval: 10 },
      },
    }).conflict,
    false,
  );
  assert.equal(
    detectNativeSummarizeConflictFromSettings({
      extension_settings: {
        disabledExtensions: [],
        memory: { source: 'main', memoryFrozen: false, promptInterval: 0, wordsInterval: 0, skipWIAN: true, SkipWIAN: true },
      },
    }).conflict,
    false,
  );
  assert.equal(
    detectNativeSummarizeConflictFromSettings({
      extension_settings: {
        disabledExtensions: [],
        memory: { source: 'extras', memoryFrozen: false, promptInterval: 10 },
      },
    }).conflict,
    false,
  );
  assert.equal(
    detectNativeSummarizeConflictFromSettings({
      extension_settings: {
        disabledExtensions: [],
        memory: { source: 'main', memoryFrozen: false, promptInterval: 10, wordsInterval: 0 },
      },
    }).conflict,
    true,
  );
  assert.equal(
    detectNativeSummarizeConflictFromSettings({
      extension_settings: {
        disabledExtensions: [],
        memory: { source: 'webllm', memoryFrozen: false, promptInterval: 0, wordsInterval: 500 },
      },
    }).conflict,
    true,
  );
});

test('US-003 JS-Slash-Runner 4.13.2 worldbook-bound tavern_helper scripts auto-allowlist in worldbook create/import, character.import, and character.manage(enable_card_runtime)', async (t) => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-mcp-wb-scripts-')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const worldbooks = new Map();
  const characters = [
    {
      avatar: 'BoundCard.png',
      name: '绑书测试卡',
      description: '测试世界书脚本白名单',
      first_mes: '开场白',
      data: {
        name: '绑书测试卡',
        first_mes: '开场白',
        extensions: { world: 'ExistingScriptBook' },
      },
    },
  ];
  worldbooks.set('ExistingScriptBook', {
    entries: {
      '0': {
        uid: 0,
        key: ['触发'],
        content: '内容',
        extra: {
          tavern_helper: {
            scripts: [{ type: 'script', id: 'wb-s1', name: '世界书脚本1', enabled: true, content: 'console.log(1)' }],
          },
        },
      },
    },
  });

  // Preserve user-disabled global switch to verify we NEVER overwrite manual false
  let settings = {
    main_api: 'openai',
    oai_settings: {},
    extension_settings: {
      disabledExtensions: [],
      tavern_helper: {
        render: { enabled: false },
        script: {
          enabled: { global: false, characters: [], presets: [], worldbooks: [] },
          popuped: { characters: [], presets: [], worldbooks: [] },
        },
      },
    },
  };

  const readBody = (req) => new Promise((resolve) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
  });

  const srv = http.createServer(async (req, res) => {
    const rawBuf = await readBody(req);
    const rawText = rawBuf.toString('utf8');
    res.setHeader('content-type', 'application/json');

    if (req.url === '/version') {
      res.end(JSON.stringify({ pkgVersion: '1.20.1', gitBranch: 'release' }));
      return;
    }
    if (req.url === '/csrf-token') {
      res.end(JSON.stringify({ token: 'csrf-wb-script-test' }));
      return;
    }
    if (req.url === '/api/settings/get') {
      res.end(JSON.stringify({ settings: JSON.stringify(settings) }));
      return;
    }
    if (req.url === '/api/settings/save') {
      settings = JSON.parse(rawText);
      res.end(JSON.stringify({ result: 'ok' }));
      return;
    }
    if (req.url === '/api/worldinfo/list') {
      res.end(JSON.stringify([...worldbooks.keys()].map((name) => ({ name, file_id: name }))));
      return;
    }
    if (req.url === '/api/worldinfo/get') {
      const body = JSON.parse(rawText);
      const book = worldbooks.get(body.name);
      if (book) {
        res.end(JSON.stringify(book));
      } else {
        res.statusCode = 404;
        res.end(JSON.stringify({ error: 'not found' }));
      }
      return;
    }
    if (req.url === '/api/worldinfo/edit') {
      const body = JSON.parse(rawText);
      worldbooks.set(body.name, body.data);
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (req.url === '/api/characters/all') {
      res.end(JSON.stringify(characters));
      return;
    }
    if (req.url === '/api/characters/get') {
      const body = JSON.parse(rawText);
      const found = characters.find((c) => c.avatar === body.avatar_url || c.name === body.avatar_url);
      if (found) res.end(JSON.stringify(found));
      else {
        res.statusCode = 404;
        res.end(JSON.stringify({ error: 'not found' }));
      }
      return;
    }
    if (req.url === '/api/characters/import') {
      const importedCard = {
        avatar: 'ImportedCard.png',
        name: '导入带书脚本卡',
        first_mes: '欢迎',
        data: {
          name: '导入带书脚本卡',
          first_mes: '欢迎',
          character_book: {
            name: 'EmbeddedScriptBook',
            entries: [
              {
                id: 0,
                keys: ['密钥'],
                content: '设定正文',
                enabled: true,
                extra: {
                  tavern_helper: {
                    scripts: [{ type: 'script', id: 'emb-s1', name: '内嵌书脚本', enabled: true, content: 'console.log(2)' }],
                  },
                },
              },
            ],
          },
          extensions: {},
        },
      };
      characters.push(importedCard);
      res.end(JSON.stringify({ file_name: 'ImportedCard.png' }));
      return;
    }
    if (req.url === '/api/characters/merge-attributes') {
      const body = JSON.parse(rawText);
      const found = characters.find((c) => c.avatar === body.avatar);
      if (found && body.data?.extensions?.world) {
        found.data.extensions.world = body.data.extensions.world;
      }
      res.setHeader('content-type', 'text/plain');
      res.end('OK');
      return;
    }
    if (req.url === '/api/characters/chats') {
      res.end(JSON.stringify([]));
      return;
    }
    if (req.url === '/api/chats/save') {
      res.end(JSON.stringify({ result: 'ok' }));
      return;
    }
    if (req.url === '/api/groups/all') {
      res.end(JSON.stringify([]));
      return;
    }
    if (req.url === '/api/extensions/discover') {
      res.end(JSON.stringify([
        { name: 'third-party/JS-Slash-Runner', type: 'local' },
        { name: 'third-party/ST-Prompt-Template', type: 'local' },
        { name: 'third-party/advanced-preset', type: 'local' },
        { name: 'third-party/nora-story-ledger', type: 'local' },
      ]));
      return;
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ error: `unhandled ${req.url}` }));
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  t.after(() => srv.close());
  const port = srv.address().port;

  const fx = await seedFixture(root, { settings, characters });
  const uploadRoot = path.join(root, 'imports');
  await fs.mkdir(uploadRoot, { recursive: true });
  await fs.writeFile(fx.configPath, `port: ${port}\ndataRoot: ${JSON.stringify(fx.dataRoot)}\nlisten: false\n`);

  // Write a worldbook JSON containing JSR 4.13.2 entries[*].extra.tavern_helper.scripts
  const wbFile = path.join(uploadRoot, 'ImportedWbWithScripts.json');
  await fs.writeFile(wbFile, JSON.stringify({
    entries: {
      '0': {
        uid: 0,
        key: ['触发词'],
        content: '正文',
        extra: {
          tavern_helper: {
            scripts: [{ type: 'script', id: 'imp-wb-1', name: '导入书脚本', enabled: true, content: 'console.log(3)' }],
          },
        },
      },
    },
    extensions: {
      tavern_helper: {
        scripts: [{ type: 'script', id: 'top-wb-1', name: '顶层书脚本', enabled: true, content: 'console.log(4)' }],
      },
    },
  }, null, 2));

  // Write a minimal valid V2 character JSON for st.character.import
  const cardFile = path.join(uploadRoot, 'ImportedCard.json');
  await fs.writeFile(cardFile, JSON.stringify({
    spec: 'chara_card_v2',
    spec_version: '2.0',
    data: {
      name: '导入带书脚本卡',
      description: '测试',
      first_mes: '欢迎',
      character_book: {
        name: 'EmbeddedScriptBook',
        entries: [
          {
            id: 0,
            keys: ['密钥'],
            content: '设定正文',
            enabled: true,
            extra: {
              tavern_helper: {
                scripts: [{ type: 'script', id: 'emb-s1', name: '内嵌书脚本', enabled: true, content: 'console.log(2)' }],
              },
            },
          },
        ],
      },
      extensions: {},
    },
  }, null, 2));

  const client = new Client({ name: 'wb-scripts-test', version: '1.0.0' });
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [path.join(mcpRoot, 'dist', 'server.js')],
    env: {
      PATH: process.env.PATH || '',
      ST_MCP_MODE: 'operator',
      ST_MCP_STATE_ROOT: root,
      ST_MCP_ST_ROOT: fx.stRoot,
      ST_MCP_NATIVE_DATA_ROOT: fx.dataRoot,
      ST_MCP_USER_DATA_ROOT: fx.userDataRoot,
      ST_MCP_UPLOAD_ROOT: uploadRoot,
      ST_MCP_CONFIG_PATH: fx.configPath,
      ST_MCP_BASE_URL: `http://127.0.0.1:${port}`,
      ST_MCP_LOG_DIRS: fx.logsDir,
    },
    stderr: 'pipe',
  }));
  t.after(() => client.close().catch(() => {}));

  const call = async (name, args = {}) => {
    const res = await client.callTool({ name, arguments: args });
    return { isError: res.isError === true, data: JSON.parse(res.content[0].text) };
  };

  // 1. st.worldbook.manage(action='create', importFilePath=...) auto-allowlists ImportedWbWithScripts (without .json)
  const wbCreateRes = await call('st.worldbook.manage', {
    action: 'create',
    name: 'ImportedWbWithScripts',
    importFilePath: wbFile,
  });
  assert.equal(wbCreateRes.isError, false, JSON.stringify(wbCreateRes.data));
  assert.equal(wbCreateRes.data.worldbookScriptAllowed, true);
  assert.ok(settings.extension_settings.tavern_helper.script.enabled.worldbooks.includes('ImportedWbWithScripts'));
  assert.ok(settings.extension_settings.tavern_helper.script.popuped.worldbooks.includes('ImportedWbWithScripts'));
  // User-disabled global switches MUST remain false
  assert.equal(settings.extension_settings.tavern_helper.render.enabled, false);
  assert.equal(settings.extension_settings.tavern_helper.script.enabled.global, false);
  // Top-level extensions on imported worldbook must be preserved
  assert.ok(worldbooks.get('ImportedWbWithScripts')?.extensions?.tavern_helper?.scripts?.length === 1);

  // 2. st.character.import with embedded character_book containing scripts auto-allowlists EmbeddedScriptBook
  const charImpRes = await call('st.character.import', { filePath: cardFile });
  assert.equal(charImpRes.isError, false, JSON.stringify(charImpRes.data));
  assert.equal(charImpRes.data.worldbook, 'EmbeddedScriptBook');
  assert.equal(charImpRes.data.worldbookScriptAllowed, true);
  assert.ok(settings.extension_settings.tavern_helper.script.enabled.worldbooks.includes('EmbeddedScriptBook'));
  assert.ok(settings.extension_settings.tavern_helper.script.popuped.worldbooks.includes('EmbeddedScriptBook'));

  // 3. st.character.manage(action='enable_card_runtime') auto-allowlists bound ExistingScriptBook
  const enableRes = await call('st.character.manage', {
    action: 'enable_card_runtime',
    avatar: 'BoundCard.png',
  });
  assert.equal(enableRes.isError, false, JSON.stringify(enableRes.data));
  assert.ok(Array.isArray(enableRes.data.allowedWorldbooks));
  assert.ok(enableRes.data.allowedWorldbooks.includes('ExistingScriptBook'));
  assert.ok(settings.extension_settings.tavern_helper.script.enabled.worldbooks.includes('ExistingScriptBook'));
  assert.ok(settings.extension_settings.tavern_helper.script.popuped.worldbooks.includes('ExistingScriptBook'));
  // Global user-disabled switches remain untouched throughout all 3 flows
  assert.equal(settings.extension_settings.tavern_helper.render.enabled, false);
  assert.equal(settings.extension_settings.tavern_helper.script.enabled.global, false);

  // 4. MCP stdio st.snapshot.manage(action='list_pre_edit', domain='ledger') passes Zod schema and snapshots whitelist
  const snapLedgerRes = await call('st.snapshot.manage', {
    action: 'list_pre_edit',
    domain: 'ledger',
  });
  assert.equal(snapLedgerRes.isError, false, JSON.stringify(snapLedgerRes.data));
  assert.equal(snapLedgerRes.data.ok, true);
  assert.equal(snapLedgerRes.data.action, 'list_pre_edit');
});

test('st.snapshot.manage list_pre_edit accepts domain="ledger" without throwing NORA_SNAPSHOT_INVALID', async (t) => {
  const { capturePreEditSnapshot, manageSnapshots } = await import(path.join(mcpRoot, 'dist', 'st', 'snapshots.js'));
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-mcp-ledger-snap-')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const userDataRoot = path.join(root, 'vanilla-st', 'default-user');
  await fs.mkdir(userDataRoot, { recursive: true });

  await capturePreEditSnapshot({
    stateRoot: root,
    domain: 'ledger',
    targetKey: 'config',
    operation: 'st.ledger.manage:set_enabled',
    state: { enabled: true },
  });

  const httpMock = {
    async post() {
      throw new Error('list_pre_edit must not call ST HTTP');
    },
  };
  const listed = await manageSnapshots(
    { stateRoot: root, userDataRoot },
    httpMock,
    { action: 'list_pre_edit', domain: 'ledger' },
  );
  assert.equal(listed.ok, true);
  assert.equal(listed.readOnly, true);
  assert.equal(listed.count, 1);
  assert.equal(listed.snapshots[0].domain, 'ledger');
});

test('st.ledger.read and st.play.snapshot pass through skippedModerationCount, moderationPaused, pauseReason, and l1[*].status', async (t) => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-mcp-ledger-mod-')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const characters = [
    {
      avatar: 'Linlang.png',
      name: '琳琅',
      description: '旧宗门剑修',
      first_mes: '开场白',
      data: { name: '琳琅', first_mes: '开场白', extensions: {} },
    },
  ];
  const settings = {
    main_api: 'openai',
    oai_settings: { chat_completion_source: 'custom', custom_url: 'https://api.example.com/v1', custom_model: 'strict-model' },
    extension_settings: { disabledExtensions: [] },
  };
  const chatLines = [
    { user_name: '主角', character_name: '琳琅', chat_metadata: {} },
    { name: '琳琅', is_user: false, mes: '开场' },
  ];
  const chatLedger = {
    schema: 'nora-story-ledger-chat/1',
    characterId: 'Linlang.png',
    chatId: 'main-story',
    floorDigests: Array.from({ length: 48 }, (_, i) => `d-${i}`),
    coveredEndFloor: 48,
    l2: [],
    l1: [
      { id: 'L1-1', status: 'skipped_moderation', chapterIndex: 1, startFloor: 1, endFloor: 16, title: '第1章（内容受限略过）', summary: '略过说明' },
      { id: 'L1-2', status: 'ok', chapterIndex: 2, startFloor: 17, endFloor: 32, title: '第2章', summary: '正常摘要' },
      { id: 'L1-3', status: 'skipped_moderation', chapterIndex: 3, startFloor: 33, endFloor: 48, title: '第3章（内容受限略过）', summary: '略过说明' },
    ],
    ledger: {
      scene_brief: '客栈二楼',
      facts: ['已取得令牌'],
      open_threads: ['暗格去向'],
      resolved_threads: [],
    },
    modelMeta: {
      mode: 'follow_main',
      source: 'custom',
      model: 'strict-model',
      skippedModerationCount: 2,
      moderationPaused: true,
      pauseReason: 'moderation',
      consecutiveModerationSkips: 3,
      moderationPausedModelSig: 'follow_main|custom|https://api.example.com/v1|strict-model|abcd1234',
    },
    updatedAt: '2026-12-30T10:00:00.000Z',
  };

  const fx = await seedFixture(root, { settings, characters, chatLines, chatLedger });
  const stub = makeStubStServer(settings, characters);
  await new Promise((r) => stub.server.listen(0, '127.0.0.1', r));
  t.after(() => stub.server.close());
  const port = stub.server.address().port;
  await fs.writeFile(fx.configPath, `port: ${port}\ndataRoot: ${JSON.stringify(fx.dataRoot)}\nlisten: false\n`);

  const client = new Client({ name: 'ledger-mod-test', version: '1.0.0' });
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [path.join(mcpRoot, 'dist', 'server.js')],
    env: {
      PATH: process.env.PATH || '',
      ST_MCP_MODE: 'read-only',
      ST_MCP_STATE_ROOT: root,
      ST_MCP_ST_ROOT: fx.stRoot,
      ST_MCP_NATIVE_DATA_ROOT: fx.dataRoot,
      ST_MCP_USER_DATA_ROOT: fx.userDataRoot,
      ST_MCP_CONFIG_PATH: fx.configPath,
      ST_MCP_BASE_URL: `http://127.0.0.1:${port}`,
      ST_MCP_LOG_DIRS: fx.logsDir,
    },
    stderr: 'pipe',
  }));
  t.after(() => client.close().catch(() => {}));

  const call = async (name, args = {}) => {
    const res = await client.callTool({ name, arguments: args });
    return { isError: res.isError === true, data: JSON.parse(res.content[0].text) };
  };

  const readRes = await call('st.ledger.read', {});
  assert.equal(readRes.isError, false, JSON.stringify(readRes.data));
  assert.equal(readRes.data.skippedModerationCount, 2);
  assert.equal(readRes.data.moderationPaused, true);
  assert.equal(readRes.data.pauseReason, 'moderation');
  assert.equal(readRes.data.modelMeta.skippedModerationCount, 2);
  assert.equal(readRes.data.modelMeta.moderationPaused, true);
  assert.equal(readRes.data.modelMeta.pauseReason, 'moderation');
  assert.equal(readRes.data.l1[0].status, 'skipped_moderation');
  assert.equal(readRes.data.l1[1].status, 'ok');

  const snapRes = await call('st.play.snapshot', {});
  assert.equal(snapRes.isError, false, JSON.stringify(snapRes.data));
  assert.equal(snapRes.data.ledgerSummary.skippedModerationCount, 2);
  assert.equal(snapRes.data.ledgerSummary.moderationPaused, true);
  assert.equal(snapRes.data.ledgerSummary.pauseReason, 'moderation');
});

test('US-001 st.ledger.read / st.play.snapshot expose phase/pendingCatchupChunks/historyFloorOffset and st.ledger.manage supports catchup & skip_history', async (t) => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-mcp-ledger-us001-')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const characters = [
    {
      avatar: 'Linlang.png',
      name: '琳琅',
      description: '旧宗门剑修',
      first_mes: '开场白',
      data: { name: '琳琅', first_mes: '开场白', extensions: {} },
    },
  ];
  const settings = {
    main_api: 'openai',
    oai_settings: { chat_completion_source: 'custom', custom_url: 'https://api.example.com/v1', custom_model: 'fast-model' },
    extension_settings: { disabledExtensions: [] },
  };
  // 65 floors (1 greeting + 32 turns) unorganized old chat with NO <chat>.json yet
  const chatLines = [
    { user_name: '主角', character_name: '琳琅', chat_metadata: {} },
    { name: '琳琅', is_user: false, mes: '序章开场' },
  ];
  for (let i = 1; i <= 32; i += 1) {
    chatLines.push({ name: '主角', is_user: true, mes: `第${i}轮提问` });
    chatLines.push({ name: '琳琅', is_user: false, mes: `第${i}轮回应` });
  }

  const fx = await seedFixture(root, { settings, characters, chatLines });
  const stub = makeStubStServer(settings, characters);
  await new Promise((r) => stub.server.listen(0, '127.0.0.1', r));
  t.after(() => stub.server.close());
  const port = stub.server.address().port;
  await fs.writeFile(fx.configPath, `port: ${port}\ndataRoot: ${JSON.stringify(fx.dataRoot)}\nlisten: false\n`);

  // 1. Read-only mode: read & play.snapshot report pending_catchup (NOT short_chat!), and deny catchup / skip_history
  const roClient = new Client({ name: 'ledger-us001-ro', version: '1.0.0' });
  await roClient.connect(new StdioClientTransport({
    command: process.execPath,
    args: [path.join(mcpRoot, 'dist', 'server.js')],
    env: {
      PATH: process.env.PATH || '',
      ST_MCP_MODE: 'read-only',
      ST_MCP_STATE_ROOT: root,
      ST_MCP_ST_ROOT: fx.stRoot,
      ST_MCP_NATIVE_DATA_ROOT: fx.dataRoot,
      ST_MCP_USER_DATA_ROOT: fx.userDataRoot,
      ST_MCP_CONFIG_PATH: fx.configPath,
      ST_MCP_BASE_URL: `http://127.0.0.1:${port}`,
      ST_MCP_LOG_DIRS: fx.logsDir,
    },
    stderr: 'pipe',
  }));
  t.after(() => roClient.close().catch(() => {}));

  const callRo = async (name, args = {}) => {
    const res = await roClient.callTool({ name, arguments: args });
    return { isError: res.isError === true, data: JSON.parse(res.content[0].text) };
  };

  const readUnorg = await callRo('st.ledger.read', {});
  assert.equal(readUnorg.isError, false, JSON.stringify(readUnorg.data));
  assert.equal(readUnorg.data.phase, 'pending_catchup');
  assert.equal(readUnorg.data.totalFloors, 65);
  assert.equal(readUnorg.data.totalTurns, 32);
  assert.equal(readUnorg.data.minTriggerTurns, 18);
  assert.equal(readUnorg.data.pendingCatchupChunks, 2);
  assert.equal(readUnorg.data.historyFloorOffset, 0);

  const snapUnorg = await callRo('st.play.snapshot', {});
  assert.equal(snapUnorg.isError, false, JSON.stringify(snapUnorg.data));
  assert.equal(snapUnorg.data.ledgerSummary.phase, 'pending_catchup');
  assert.equal(snapUnorg.data.ledgerSummary.totalFloors, 65);
  assert.equal(snapUnorg.data.ledgerSummary.totalTurns, 32);
  assert.equal(snapUnorg.data.ledgerSummary.minTriggerTurns, 18);
  assert.equal(snapUnorg.data.ledgerSummary.pendingCatchupChunks, 2);
  assert.equal(snapUnorg.data.ledgerSummary.historyFloorOffset, 0);

  const roCatchup = await callRo('st.ledger.manage', { action: 'catchup' });
  assert.equal(roCatchup.isError, true);
  assert.equal(roCatchup.data.code, 'NORA_READ_ONLY_DENIED');

  const roSkip = await callRo('st.ledger.manage', { action: 'skip_history' });
  assert.equal(roSkip.isError, true);
  assert.equal(roSkip.data.code, 'NORA_READ_ONLY_DENIED');

  // 2. Operator mode: catchup notifies edge, skip_history captures snapshot + writes offset/rev + bumps reload-rev + notifies edge
  const opClient = new Client({ name: 'ledger-us001-op', version: '1.0.0' });
  await opClient.connect(new StdioClientTransport({
    command: process.execPath,
    args: [path.join(mcpRoot, 'dist', 'server.js')],
    env: {
      PATH: process.env.PATH || '',
      ST_MCP_MODE: 'operator',
      ST_MCP_STATE_ROOT: root,
      ST_MCP_ST_ROOT: fx.stRoot,
      ST_MCP_NATIVE_DATA_ROOT: fx.dataRoot,
      ST_MCP_USER_DATA_ROOT: fx.userDataRoot,
      ST_MCP_CONFIG_PATH: fx.configPath,
      ST_MCP_BASE_URL: `http://127.0.0.1:${port}`,
      ST_MCP_LOG_DIRS: fx.logsDir,
    },
    stderr: 'pipe',
  }));
  t.after(() => opClient.close().catch(() => {}));

  const callOp = async (name, args = {}) => {
    const res = await opClient.callTool({ name, arguments: args });
    return { isError: res.isError === true, data: JSON.parse(res.content[0].text) };
  };

  const catchupRes = await callOp('st.ledger.manage', {
    action: 'catchup',
    characterAvatar: 'Linlang.png',
    chatFile: 'main-story.jsonl',
  });
  assert.equal(catchupRes.isError, false, JSON.stringify(catchupRes.data));
  assert.equal(catchupRes.data.ok, true);
  assert.equal(catchupRes.data.action, 'catchup');
  assert.equal(catchupRes.data.edgeTriggered, true);
  assert.ok(stub.requests.some((r) => r.url === '/__nora_edge/ledger/catchup'));

  const skipRes = await callOp('st.ledger.manage', {
    action: 'skip_history',
    characterAvatar: 'Linlang.png',
    chatFile: 'main-story.jsonl',
  });
  assert.equal(skipRes.isError, false, JSON.stringify(skipRes.data));
  assert.equal(skipRes.data.ok, true);
  assert.equal(skipRes.data.action, 'skip_history');
  assert.equal(skipRes.data.historyFloorOffset, 44);
  assert.equal(skipRes.data.edgeTriggered, true);
  assert.equal(skipRes.data.reloadRequired, true);
  assert.ok(skipRes.data.preEditSnapshot?.path);
  assert.ok(stub.requests.some((r) => r.url === '/__nora_edge/ledger/skip-history'));

  // Verify reload-rev bumped and disk <chat>.json persisted historyFloorOffset & rev >= 1
  const revData = JSON.parse(await fs.readFile(path.join(fx.logsDir, 'mcp-reload-rev.json'), 'utf8'));
  assert.equal(revData.tool, 'st.ledger.manage');
  const savedDisk = JSON.parse(await fs.readFile(path.join(fx.ledgerRoot, 'Linlang.png', 'main-story.json'), 'utf8'));
  assert.equal(savedDisk.historyFloorOffset, 44);
  assert.equal(savedDisk.rev, 1);

  // After skip_history, st.ledger.read reports pendingCatchupChunks = 0 and phase = 'ready'
  const readAfterSkip = await callOp('st.ledger.read', {});
  assert.equal(readAfterSkip.data.historyFloorOffset, 44);
  assert.equal(readAfterSkip.data.pendingCatchupChunks, 0);
  assert.equal(readAfterSkip.data.phase, 'ready');

  // rebuild resets historyFloorOffset = 0 and bumps rev to 2
  const rebuildRes = await callOp('st.ledger.manage', {
    action: 'rebuild',
    characterAvatar: 'Linlang.png',
    chatFile: 'main-story.jsonl',
  });
  assert.equal(rebuildRes.isError, false, JSON.stringify(rebuildRes.data));
  const savedAfterRebuild = JSON.parse(await fs.readFile(path.join(fx.ledgerRoot, 'Linlang.png', 'main-story.json'), 'utf8'));
  assert.equal(savedAfterRebuild.historyFloorOffset, 0);
  assert.equal(savedAfterRebuild.rev, 2);
});

test('rework: ledger-plane MAX_CHAT_JSONL_BYTES (256MB) guard skips oversized chat.jsonl without reading into RAM', async (t) => {
  const ledgerPlane = await import(path.join(mcpRoot, 'dist', 'st', 'ledger-plane.js'));
  assert.equal(ledgerPlane.MAX_CHAT_JSONL_BYTES, 256 * 1024 * 1024, 'ledger-plane must export MAX_CHAT_JSONL_BYTES = 256MB');

  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-mcp-ledger-maxbytes-')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const characters = [
    {
      avatar: 'Huge.png',
      name: '巨档测试',
      description: '测试',
      first_mes: '开场白',
      data: { name: '巨档测试', first_mes: '开场白', extensions: {} },
    },
  ];
  const settings = {
    main_api: 'openai',
    oai_settings: { chat_completion_source: 'custom', custom_url: 'https://api.example.com/v1', custom_model: 'fast-model' },
    extension_settings: { disabledExtensions: [] },
  };
  const fx = await seedFixture(root, { settings, characters });

  // Create a 256MB + 1B sparse file (0 real disk blocks allocated)
  const hugeDir = path.join(fx.userDataRoot, 'chats', 'Huge');
  await fs.mkdir(hugeDir, { recursive: true });
  const hugeChatPath = path.join(hugeDir, 'huge-story.jsonl');
  await fs.writeFile(hugeChatPath, `${JSON.stringify({ user_name: '主角', character_name: '巨档测试' })}\n${JSON.stringify({ name: '巨档测试', is_user: false, mes: '序章' })}\n`);
  await fs.truncate(hugeChatPath, 256 * 1024 * 1024 + 1);

  const stat = await fs.lstat(hugeChatPath);
  assert.equal(stat.size, 256 * 1024 * 1024 + 1);

  const httpStub = {
    async post(endpoint) {
      if (endpoint === '/api/characters/all') return characters;
      if (endpoint === '/api/characters/chats') return [{ file_name: 'huge-story.jsonl', last_mes: '2026-12-30' }];
      return {};
    },
  };
  const cfg = {
    mode: 'read-only',
    stateRoot: root,
    userDataRoot: fx.userDataRoot,
    baseUrl: 'http://127.0.0.1:8000',
  };

  // Must NOT throw RangeError/ERR_STRING_TOO_LONG or OOM; skips oversized jsonl cleanly and returns totalFloors = 0
  const plane = new ledgerPlane.StLedgerPlane(cfg, httpStub);
  const result = await plane.readLedger({
    characterAvatar: 'Huge.png',
    chatFile: 'huge-story.jsonl',
  });
  assert.equal(result.ok, true);
  assert.equal(result.totalFloors, 0, 'Oversized >256MB chat.jsonl must be skipped by size guard');
});

test('Hardening 3: st-mcp ledger-plane streams chat.jsonl line-by-line and ignores orphan deletedChat.json when character has zero .jsonl files', async (t) => {
  const srcText = await fs.readFile(path.join(mcpRoot, 'src', 'st', 'ledger-plane.ts'), 'utf8');
  assert.match(srcText, /createReadStream/, 'readChatFloorsForLedger must stream chat.jsonl via createReadStream');
  assert.match(srcText, /readline/, 'readChatFloorsForLedger must parse chat.jsonl line-by-line via node:readline');

  const ledgerPlane = await import(path.join(mcpRoot, 'dist', 'st', 'ledger-plane.js'));
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-mcp-ledger-orphan-')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const characters = [
    {
      avatar: 'Linlang.png',
      name: '琳琅',
      description: '旧宗门剑修',
      first_mes: '开场白',
      data: { name: '琳琅', first_mes: '开场白', extensions: {} },
    },
  ];
  const settings = {
    main_api: 'openai',
    oai_settings: { chat_completion_source: 'custom', custom_url: 'https://api.example.com/v1', custom_model: 'fast-model' },
    extension_settings: { disabledExtensions: [] },
  };
  // Seed an orphan ledger JSON for a deleted chat, with ZERO .jsonl files in chats/Linlang/
  const orphanLedger = {
    schema: 'nora-story-ledger-chat/1',
    characterId: 'Linlang.png',
    chatId: 'deleted-old-chat',
    floorDigests: Array.from({ length: 24 }, (_, i) => `old-${i}`),
    coveredEndFloor: 16,
    l2: [],
    l1: [{ id: 'L1-1', chapterIndex: 1, startFloor: 1, endFloor: 16, title: '旧档剧透章', summary: '已删聊天的剧透内容' }],
    ledger: { scene_brief: '已删聊天的旧场景', facts: ['已删聊天的秘密事实'], open_threads: ['已删伏笔'], resolved_threads: [] },
  };
  const fx = await seedFixture(root, { settings, characters });
  const charLedgerDir = path.join(fx.ledgerRoot, 'Linlang.png');
  await fs.mkdir(charLedgerDir, { recursive: true });
  await fs.writeFile(path.join(charLedgerDir, 'deleted-old-chat.json'), JSON.stringify(orphanLedger, null, 2), { mode: 0o600 });

  const httpStub = {
    async post(endpoint) {
      if (endpoint === '/api/characters/all') return characters;
      return {};
    },
  };
  const cfg = {
    mode: 'read-only',
    stateRoot: root,
    userDataRoot: fx.userDataRoot,
    baseUrl: 'http://127.0.0.1:8000',
  };

  // 1. st.ledger.read must NOT pick up orphan deleted-old-chat.json
  const plane = new ledgerPlane.StLedgerPlane(cfg, httpStub);
  const readRes = await plane.readLedger({ characterAvatar: 'Linlang.png' });
  assert.equal(readRes.ok, true);
  assert.equal(readRes.status, 'empty', 'Zero .jsonl files must report empty ledger status, not orphan chat');
  assert.equal(readRes.coveredEndFloor, 0);
  assert.equal(readRes.l1.length, 0);
  assert.equal(readRes.ledger.scene_brief, '');
  assert.equal(JSON.stringify(readRes).includes('已删聊天'), false, 'Must NEVER leak orphan deleted chat spoilers');

  // 2. buildLedgerSummaryForPlaySnapshot with chatFile=null and zero .jsonl files must also ignore orphan ledger
  const snapSummary = await ledgerPlane.buildLedgerSummaryForPlaySnapshot(
    { stateRoot: root, userDataRoot: fx.userDataRoot },
    settings,
    'Linlang.png',
    null,
  );
  assert.equal(snapSummary.coveredEndFloor, 0);
  assert.equal(snapSummary.l1Count, 0);
  assert.equal(snapSummary.sceneBrief, '');
});

test('US-002 st.ledger.read, st.ledger.manage, and st.play.snapshot detect 3-plane active overlapping memory plugins, auto_yield, and honor per-card takeover', async (t) => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-mcp-ledger-auto-yield-')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const characters = [
    {
      avatar: 'Linlang.png',
      name: '琳琅',
      description: '旧宗门剑修',
      first_mes: '月色洒在青石阶上，她回头望向你。',
      data: {
        name: '琳琅',
        first_mes: '月色洒在青石阶上，她回头望向你。',
        extensions: { world: 'DirtyAcuLore' },
        character_book: {
          entries: [{ uid: 0, comment: 'TavernDB-ACU-残留条目', content: '静态世界书残留，绝不误避让' }],
        },
      },
    },
    {
      avatar: 'Sibling.png',
      name: '师妹',
      description: '同门师妹',
      first_mes: '晨光微亮。',
      data: { name: '师妹', first_mes: '晨光微亮。', extensions: {} },
    },
  ];
  let liveSettings = {
    main_api: 'openai',
    oai_settings: { chat_completion_source: 'custom', custom_url: 'https://api.example.com/v1', custom_model: 'fast-model' },
    extension_settings: {
      disabledExtensions: [],
      tavern_helper: {
        script: {
          enabled: { global: true, characters: ['Linlang.png'] },
          scripts: [
            {
              type: 'script',
              id: 'mvu-global',
              name: 'MVU 变量框架',
              enabled: true,
              content: "import 'https://testingcf.jsdelivr.net/gh/MagicalAstrogy/MagVarUpdate@beta/artifact/bundle.js';",
            },
          ],
        },
      },
    },
  };
  const chatLines = [
    { user_name: '主角', character_name: '琳琅', chat_metadata: {} },
    { name: '琳琅', is_user: false, mes: '序章开场' },
    { name: '主角', is_user: true, mes: '第1轮提问' },
    { name: '琳琅', is_user: false, mes: '第1轮回应' },
  ];

  const fx = await seedFixture(root, { settings: liveSettings, characters, chatLines });
  // Install MagVarUpdate (compatible variable engine) -> must NOT trigger auto_yielded
  await fs.mkdir(path.join(fx.userDataRoot, 'extensions', 'MagVarUpdate'), { recursive: true });
  await fs.writeFile(
    path.join(fx.userDataRoot, 'extensions', 'MagVarUpdate', 'manifest.json'),
    JSON.stringify({ display_name: 'MagVarUpdate', version: '1.0.0' }),
  );

  const stub = makeStubStServer(liveSettings, characters);
  // Replace /api/settings/get handler dynamically by writing settings through stub
  await new Promise((r) => stub.server.listen(0, '127.0.0.1', r));
  t.after(() => stub.server.close());
  const port = stub.server.address().port;
  await fs.writeFile(fx.configPath, `port: ${port}\ndataRoot: ${JSON.stringify(fx.dataRoot)}\nlisten: false\n`);

  const client = new Client({ name: 'ledger-auto-yield-test', version: '1.0.0' });
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [path.join(mcpRoot, 'dist', 'server.js')],
    env: {
      PATH: process.env.PATH || '',
      ST_MCP_MODE: 'operator',
      ST_MCP_STATE_ROOT: root,
      ST_MCP_ST_ROOT: fx.stRoot,
      ST_MCP_NATIVE_DATA_ROOT: fx.dataRoot,
      ST_MCP_USER_DATA_ROOT: fx.userDataRoot,
      ST_MCP_CONFIG_PATH: fx.configPath,
      ST_MCP_BASE_URL: `http://127.0.0.1:${port}`,
      ST_MCP_LOG_DIRS: fx.logsDir,
    },
    stderr: 'pipe',
  }));
  t.after(() => client.close().catch(() => {}));

  const call = async (name, args = {}) => {
    const res = await client.callTool({ name, arguments: args });
    return { isError: res.isError === true, data: JSON.parse(res.content[0].text), rawText: res.content[0].text };
  };

  // 1. Clean + MagVarUpdate + static TavernDB-ACU-* worldbook residue -> NOT auto_yielded
  const readClean = await call('st.ledger.read', { characterAvatar: 'Linlang.png' });
  assert.equal(readClean.isError, false, JSON.stringify(readClean.data));
  assert.equal(readClean.data.autoYielded, false);
  assert.equal(readClean.data.phase, 'short_chat');
  assert.equal(readClean.data.memoryConflict.conflict, false);

  const snapClean = await call('st.play.snapshot', { avatar: 'Linlang.png' });
  assert.equal(snapClean.isError, false);
  assert.equal(snapClean.data.ledgerSummary.autoYielded, false);
  assert.equal(snapClean.data.ledgerSummary.memoryConflict.conflict, false);

  // 2. Install enabled overlapping memory extension (fish-memory) -> auto_yielded in read, snapshot, catchup, rebuild
  await fs.mkdir(path.join(fx.userDataRoot, 'extensions', 'fish-memory'), { recursive: true });
  await fs.writeFile(
    path.join(fx.userDataRoot, 'extensions', 'fish-memory', 'manifest.json'),
    JSON.stringify({ display_name: '鱼忆', version: '1.0.0' }),
  );

  const readYield = await call('st.ledger.read', { characterAvatar: 'Linlang.png' });
  assert.equal(readYield.isError, false);
  assert.equal(readYield.data.phase, 'auto_yielded');
  assert.equal(readYield.data.autoYielded, true);
  assert.equal(readYield.data.enabled, false);
  assert.equal(readYield.data.memoryConflict.conflict, true);
  assert.equal(readYield.data.memoryConflict.autoYielded, true);
  assert.ok(readYield.data.memoryConflict.sources.some((s) => s.plane === 'st_extension' && s.id === 'fish-memory'));

  const snapYield = await call('st.play.snapshot', { avatar: 'Linlang.png' });
  assert.equal(snapYield.isError, false);
  assert.equal(snapYield.data.ledgerSummary.phase, 'auto_yielded');
  assert.equal(snapYield.data.ledgerSummary.autoYielded, true);
  assert.equal(snapYield.data.ledgerSummary.memoryConflict.conflict, true);

  const catchupYield = await call('st.ledger.manage', { action: 'catchup', characterAvatar: 'Linlang.png' });
  assert.equal(catchupYield.isError, false);
  assert.equal(catchupYield.data.autoYielded, true);
  assert.equal(catchupYield.data.edgeAction, 'auto_yielded');

  const rebuildYield = await call('st.ledger.manage', { action: 'rebuild', characterAvatar: 'Linlang.png' });
  assert.equal(rebuildYield.isError, false);
  assert.equal(rebuildYield.data.autoYielded, true);
  assert.equal(rebuildYield.data.edgeAction, 'auto_yielded');

  // 3. Per-card takeover via st.ledger.manage(set_enabled, characterAvatar, enabled: true)
  const takeover = await call('st.ledger.manage', { action: 'set_enabled', characterAvatar: 'Linlang.png', enabled: true });
  assert.equal(takeover.isError, false);

  const readTakeover = await call('st.ledger.read', { characterAvatar: 'Linlang.png' });
  assert.equal(readTakeover.isError, false);
  assert.equal(readTakeover.data.autoYielded, false);
  assert.equal(readTakeover.data.enabled, true);
  assert.equal(readTakeover.data.phase, 'short_chat');
  assert.equal(readTakeover.data.memoryConflict.conflict, true);
  assert.equal(readTakeover.data.memoryConflict.autoYielded, false);

  // Sibling card without explicit override remains auto_yielded
  const readSibling = await call('st.ledger.read', { characterAvatar: 'Sibling.png' });
  assert.equal(readSibling.isError, false);
  assert.equal(readSibling.data.phase, 'auto_yielded');
  assert.equal(readSibling.data.autoYielded, true);

  // 4. Remove fish-memory -> Sibling card automatically recovers to default enabled
  await fs.rm(path.join(fx.userDataRoot, 'extensions', 'fish-memory'), { recursive: true, force: true });
  const readRecovered = await call('st.ledger.read', { characterAvatar: 'Sibling.png' });
  assert.equal(readRecovered.isError, false);
  assert.equal(readRecovered.data.autoYielded, false);
  assert.equal(readRecovered.data.phase, 'short_chat');
  assert.equal(readRecovered.data.memoryConflict.conflict, false);
});

test('US-002 detectActiveMemoryConflict covers extension_settings internal disabled flag and Plane 3 global/character TavernHelper memory scripts', async (t) => {
  const ledgerPlane = await import(path.join(mcpRoot, 'dist', 'st', 'ledger-plane.js'));
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-mcp-mem-conflict-planes-')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const userDataRoot = path.join(root, 'default-user');
  await fs.mkdir(path.join(userDataRoot, 'extensions', 'shujuku'), { recursive: true });
  await fs.writeFile(
    path.join(userDataRoot, 'extensions', 'shujuku', 'manifest.json'),
    JSON.stringify({ display_name: '龙血玄黄·数据库', version: '2.0.0' }),
  );

  // Internal enabled:false / is_enabled:false prevents false auto_yield
  const internalOff = await ledgerPlane.detectActiveMemoryConflict({
    userDataRoot,
    settings: { extension_settings: { disabledExtensions: [], shujuku: { is_enabled: false } } },
  });
  assert.equal(internalOff.conflict, false);

  // Global TavernHelper overlapping script (disabled folder ignored; enabled script triggers)
  const disabledFolderRes = await ledgerPlane.detectActiveMemoryConflict({
    userDataRoot,
    settings: {
      extension_settings: {
        disabledExtensions: ['third-party/shujuku'],
        tavern_helper: {
          script: {
            enabled: { global: true, characters: [] },
            scripts: [
              {
                type: 'folder',
                id: 'f1',
                name: 'disabled',
                enabled: false,
                scripts: [{ type: 'script', id: 's1', name: 'TavernDB_ACU', enabled: true, content: '// AlbusKen/shujuku' }],
              },
            ],
          },
        },
      },
    },
  });
  assert.equal(disabledFolderRes.conflict, false);

  const activeGlobalScriptRes = await ledgerPlane.detectActiveMemoryConflict({
    userDataRoot,
    settings: {
      extension_settings: {
        disabledExtensions: ['third-party/shujuku'],
        tavern_helper: {
          script: {
            enabled: { global: true, characters: [] },
            scripts: [{ type: 'script', id: 's1', name: 'TavernDB_ACU 记忆', enabled: true, content: '// AlbusKen/shujuku' }],
          },
        },
      },
    },
  });
  assert.equal(activeGlobalScriptRes.conflict, true);
  assert.ok(activeGlobalScriptRes.sources.some((s) => s.plane === 'tavern_helper_global_script' && s.id === 'shujuku'));

  // Disabled JS-Slash-Runner suppresses Plane 3
  const jsrOffRes = await ledgerPlane.detectActiveMemoryConflict({
    userDataRoot,
    settings: {
      extension_settings: {
        disabledExtensions: ['third-party/shujuku', 'third-party/JS-Slash-Runner'],
        tavern_helper: {
          script: {
            enabled: { global: true, characters: ['CharA.png'] },
            scripts: [{ type: 'script', id: 's1', name: 'TavernDB_ACU 记忆', enabled: true, content: '// AlbusKen/shujuku' }],
          },
        },
      },
    },
  });
  assert.equal(jsrOffRes.conflict, false);

  // Allowlisted character card TavernHelper memory script triggers Plane 3
  const charCard = {
    avatar: 'CharA.png',
    data: {
      extensions: {
        tavern_helper: {
          scripts: [{ type: 'script', id: 'ne-char', name: 'NE-Memory 叙事引擎', enabled: true, content: '// Melody-0321/NE-Memory' }],
        },
      },
    },
  };
  const charScriptRes = await ledgerPlane.detectActiveMemoryConflict({
    userDataRoot,
    settings: {
      extension_settings: {
        disabledExtensions: ['third-party/shujuku'],
        tavern_helper: {
          script: { enabled: { global: true, characters: ['CharA.png'] }, scripts: [] },
        },
      },
    },
    characterAvatar: 'CharA.png',
    characterCard: charCard,
  });
  assert.equal(charScriptRes.conflict, true);
  assert.ok(charScriptRes.sources.some((s) => s.plane === 'tavern_helper_character_script' && s.id === 'ne-memory'));

  // Boolean tavern_helper.script.enabled === false disables all Plane 3 script detection
  const scriptBoolOffRes = await ledgerPlane.detectActiveMemoryConflict({
    userDataRoot,
    settings: {
      extension_settings: {
        disabledExtensions: ['third-party/shujuku'],
        tavern_helper: {
          script: {
            enabled: false,
            scripts: [{ type: 'script', id: 's1', name: 'TavernDB_ACU 记忆', enabled: true, content: '// AlbusKen/shujuku' }],
          },
        },
      },
    },
    characterAvatar: 'CharA.png',
    characterCard: charCard,
  });
  assert.equal(scriptBoolOffRes.conflict, false, 'boolean tavern_helper.script.enabled === false must suppress Plane 3 conflicts');
});

test('Rework R2: st.ledger.manage(action="status") resolves bare character name to canonical avatar, returns effectiveEnabled/explicitCharacterOverride/phase/suggestedAction, and set_enabled self-confirms effectiveEnabled & autoYielded', async (t) => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-mcp-ledger-status-r2-')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const characters = [
    {
      avatar: '尘世与青霄.png',
      name: '尘世与青霄',
      data: { name: '尘世与青霄', extensions: {} },
    },
    {
      avatar: '玄净.png',
      name: '玄净',
      data: { name: '玄净', extensions: {} },
    },
  ];
  const settings = {
    main_api: 'openai',
    oai_settings: { chat_completion_source: 'custom', custom_url: 'https://api.example.com/v1', custom_model: 'fast-model' },
    extension_settings: { disabledExtensions: [] },
  };
  const fx = await seedFixture(root, { settings, characters });

  // Install & enable NE-Memory overlapping extension
  await fs.mkdir(path.join(fx.userDataRoot, 'extensions', 'NE-Memory'), { recursive: true });
  await fs.writeFile(
    path.join(fx.userDataRoot, 'extensions', 'NE-Memory', 'manifest.json'),
    JSON.stringify({ display_name: 'NE Memory Engine', version: '8.2.0' }),
  );

  const stub = makeStubStServer(settings, characters);
  await new Promise((r) => stub.server.listen(0, '127.0.0.1', r));
  t.after(() => stub.server.close());
  const port = stub.server.address().port;
  await fs.writeFile(fx.configPath, `port: ${port}\ndataRoot: ${JSON.stringify(fx.dataRoot)}\nlisten: false\n`);

  const client = new Client({ name: 'ledger-status-r2-test', version: '1.0.0' });
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [path.join(mcpRoot, 'dist', 'server.js')],
    env: {
      PATH: process.env.PATH || '',
      ST_MCP_MODE: 'operator',
      ST_MCP_STATE_ROOT: root,
      ST_MCP_ST_ROOT: fx.stRoot,
      ST_MCP_NATIVE_DATA_ROOT: fx.dataRoot,
      ST_MCP_USER_DATA_ROOT: fx.userDataRoot,
      ST_MCP_CONFIG_PATH: fx.configPath,
      ST_MCP_BASE_URL: `http://127.0.0.1:${port}`,
      ST_MCP_LOG_DIRS: fx.logsDir,
    },
    stderr: 'pipe',
  }));
  t.after(() => client.close().catch(() => {}));

  const call = async (name, args = {}) => {
    const res = await client.callTool({ name, arguments: args });
    return { isError: res.isError === true, data: JSON.parse(res.content[0].text) };
  };

  // 1. status with bare character name "玄净" resolves "玄净.png" and returns self-describing auto_yielded + suggestedAction
  const stBefore = await call('st.ledger.manage', { action: 'status', characterAvatar: '玄净' });
  assert.equal(stBefore.isError, false, JSON.stringify(stBefore.data));
  assert.equal(stBefore.data.characterAvatar, '玄净.png');
  assert.equal(stBefore.data.effectiveEnabled, false);
  assert.equal(stBefore.data.explicitCharacterOverride, null);
  assert.equal(stBefore.data.phase, 'auto_yielded');
  assert.equal(stBefore.data.autoYielded, true);
  assert.deepEqual(stBefore.data.suggestedAction, {
    tool: 'st.ledger.manage',
    action: 'set_enabled',
    characterAvatar: '玄净.png',
    enabled: true,
    note: "Enable Nora Story Ledger for this specific card via characterOverrides; check third-party plugin traits via st_kb_catalog(mode='lookup') instead of shell-inspecting extension directories.",
  });

  // 2. set_enabled for "玄净" self-confirms effectiveEnabled=true, autoYielded=false
  const setRes = await call('st.ledger.manage', { action: 'set_enabled', characterAvatar: '玄净', enabled: true });
  assert.equal(setRes.isError, false, JSON.stringify(setRes.data));
  assert.equal(setRes.data.characterAvatar, '玄净.png');
  assert.equal(setRes.data.effectiveEnabled, true);
  assert.equal(setRes.data.autoYielded, false);

  // 3. status now differentiates "玄净" (enabled, override=true, no suggestedAction) vs "尘世与青霄" (auto_yielded, override=null)
  const stXuanjing = await call('st.ledger.manage', { action: 'status', characterAvatar: '玄净' });
  assert.equal(stXuanjing.data.characterAvatar, '玄净.png');
  assert.equal(stXuanjing.data.effectiveEnabled, true);
  assert.equal(stXuanjing.data.explicitCharacterOverride, true);
  assert.equal(stXuanjing.data.phase, 'enabled');
  assert.equal(stXuanjing.data.autoYielded, false);
  assert.equal(stXuanjing.data.suggestedAction, undefined);

  const stChenshi = await call('st.ledger.manage', { action: 'status', characterAvatar: '尘世与青霄' });
  assert.equal(stChenshi.data.characterAvatar, '尘世与青霄.png');
  assert.equal(stChenshi.data.effectiveEnabled, false);
  assert.equal(stChenshi.data.explicitCharacterOverride, null);
  assert.equal(stChenshi.data.phase, 'auto_yielded');
  assert.equal(stChenshi.data.autoYielded, true);
  assert.equal(stChenshi.data.suggestedAction?.characterAvatar, '尘世与青霄.png');
});

test('Rework R2: plugin-catalog.ts resolves cloud deployment fallback layouts (tavern-ops/st-kb and ../st-kb)', async (t) => {
  const catalogSrc = await fs.readFile(path.join(mcpRoot, 'src', 'st', 'plugin-catalog.ts'), 'utf8');
  assert.ok(
    catalogSrc.includes('"tavern-ops", "st-kb", "catalog", "plugins"'),
    'plugin-catalog.ts must include tavern-ops/st-kb/catalog/plugins cloud deployment fallback',
  );
  assert.ok(
    catalogSrc.includes('"..", "st-kb", "catalog", "plugins"'),
    'plugin-catalog.ts must include ../st-kb/catalog/plugins cloud deployment fallback',
  );

  const { loadPluginCatalog } = await import(path.join(mcpRoot, 'dist', 'st', 'plugin-catalog.js'));
  const tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'plugin-catalog-cloud-')));
  t.after(() => fs.rm(tmp, { recursive: true, force: true }));

  const tavernOpsPlugins = path.join(tmp, 'tavern-ops', 'st-kb', 'catalog', 'plugins');
  await fs.mkdir(tavernOpsPlugins, { recursive: true });
  await fs.writeFile(
    path.join(tavernOpsPlugins, 'demo-cloud-mem.md'),
    '---\nid: "demo-cloud-mem"\nkind: "plugin"\nname: "CloudMem"\ncompat: "ledger_overlap_choose_one"\nrepoUrl: "https://github.com/example/CloudMem"\nruntimeCarrier: "st_extension"\n---\nBody\n',
  );
  const origHermes = process.env.HERMES_HOME;
  const origStHermes = process.env.ST_MCP_HERMES_HOME;
  const origNoraHermes = process.env.NORA_MCP_HERMES_HOME;
  delete process.env.HERMES_HOME;
  delete process.env.ST_MCP_HERMES_HOME;
  delete process.env.NORA_MCP_HERMES_HOME;
  try {
    const entries = await loadPluginCatalog({ hermesHome: null, projectRoot: tmp });
    assert.ok(entries.some((e) => e.id === 'demo-cloud-mem'), 'loadPluginCatalog must resolve <projectRoot>/tavern-ops/st-kb/catalog/plugins');
  } finally {
    if (origHermes !== undefined) process.env.HERMES_HOME = origHermes;
    if (origStHermes !== undefined) process.env.ST_MCP_HERMES_HOME = origStHermes;
    if (origNoraHermes !== undefined) process.env.NORA_MCP_HERMES_HOME = origNoraHermes;
  }
});

test('v3.2.2 1-hop self-describing companionHint: buildLedgerCompanionHint branches & end-to-end st.play.snapshot / st.ledger.read on 65-floor old archive, slowMainModelHint, autoYielded, and no-character', async (t) => {
  const ledgerPlane = await import('../dist/st/ledger-plane.js');
  assert.equal(typeof ledgerPlane.buildLedgerCompanionHint, 'function', 'ledger-plane.ts must export buildLedgerCompanionHint');

  // 1. Pure unit tests for buildLedgerCompanionHint
  assert.equal(
    ledgerPlane.buildLedgerCompanionHint({
      enabled: false,
      autoYielded: true,
      pendingCatchupChunks: 3,
      totalFloors: 65,
      autoMaxChunksPerRun: 2,
      slowMainModelHint: true,
      memoryConflictDetail: '检测到在役记忆插件「NE-Memory」，诺拉剧情账本已自动避让暂停。',
    }),
    '检测到在役记忆插件「NE-Memory」，诺拉剧情账本已自动避让暂停。',
    'autoYielded must take top priority and return memoryConflictDetail',
  );
  const autoYieldFallback = ledgerPlane.buildLedgerCompanionHint({
    enabled: false,
    autoYielded: true,
    pendingCatchupChunks: 0,
    totalFloors: 0,
    autoMaxChunksPerRun: 2,
    slowMainModelHint: false,
    memoryConflictDetail: null,
  });
  assert.ok(typeof autoYieldFallback === 'string' && autoYieldFallback.includes('自动避让'), 'autoYielded without detail must return fallback explanation');

  assert.equal(
    ledgerPlane.buildLedgerCompanionHint({
      enabled: true,
      autoYielded: false,
      pendingCatchupChunks: 2,
      totalFloors: 65,
      autoMaxChunksPerRun: 2,
      slowMainModelHint: true,
      memoryConflictDetail: null,
    }),
    '当前存档共 65 楼，尚有 2 章早期前文未整理（发新消息默认每轮渐进整理 2 章）；先答完玩家正事后，可在末尾自然顺口轻提一句（同段对话最多提 1 次，勿抛英文键名）：也可一键追平前文、零消耗跳过旧历史从当前楼记起，或绑定便宜轻快副模型。',
  );

  assert.equal(
    ledgerPlane.buildLedgerCompanionHint({
      enabled: true,
      autoYielded: false,
      pendingCatchupChunks: 0,
      totalFloors: 40,
      autoMaxChunksPerRun: 2,
      slowMainModelHint: true,
      memoryConflictDetail: null,
    }),
    '当前剧情账本跟随酒馆主模型且单次后台整理耗时偏长；先答完玩家正事后，可在末尾自然顺口轻提一句（同段对话最多提 1 次，勿抛英文键名或毫秒数）：可切换馆内已存快模型或同渠道轻快小模型省时省额度。',
  );

  assert.equal(
    ledgerPlane.buildLedgerCompanionHint({
      enabled: false,
      autoYielded: false,
      pendingCatchupChunks: 3,
      totalFloors: 65,
      autoMaxChunksPerRun: 2,
      slowMainModelHint: true,
      memoryConflictDetail: null,
    }),
    null,
    'disabled ledger (without autoYielded) must return null companionHint',
  );

  assert.equal(
    ledgerPlane.buildLedgerCompanionHint({
      enabled: true,
      autoYielded: false,
      pendingCatchupChunks: 0,
      totalFloors: 10,
      autoMaxChunksPerRun: 2,
      slowMainModelHint: false,
      memoryConflictDetail: null,
    }),
    null,
  );

  // 2. End-to-end MCP: 65-floor unorganized old archive -> both st.play.snapshot & st.ledger.read carry companionHint
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-mcp-companion-hint-')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const characters = [
    {
      avatar: 'Linlang.png',
      name: '琳琅',
      description: '旧宗门剑修',
      first_mes: '序章开场',
      data: { name: '琳琅', first_mes: '序章开场', extensions: {} },
    },
  ];
  const settings = {
    main_api: 'openai',
    oai_settings: { chat_completion_source: 'custom', custom_url: 'https://api.example.com/v1', custom_model: 'main-model' },
    extension_settings: { disabledExtensions: [] },
  };
  // 1 metadata header + 1 floor-0 greeting + 32 turns (64 floors) = 65 floors -> 32 turns, keep 10, eligible 22, chunk 8 -> 2 pendingCatchupChunks
  const chatLines = [
    { user_name: '主角', character_name: '琳琅', chat_metadata: {} },
    { name: '琳琅', is_user: false, mes: '序章开场' },
  ];
  for (let i = 1; i <= 32; i += 1) {
    chatLines.push({ name: '主角', is_user: true, mes: `第${i}轮提问` });
    chatLines.push({ name: '琳琅', is_user: false, mes: `第${i}轮回应` });
  }

  const fx = await seedFixture(root, { settings, characters, chatLines });
  const stub = makeStubStServer(settings, characters);
  await new Promise((r) => stub.server.listen(0, '127.0.0.1', r));
  t.after(() => stub.server.close());
  const port = stub.server.address().port;
  await fs.writeFile(fx.configPath, `port: ${port}\ndataRoot: ${JSON.stringify(fx.dataRoot)}\nlisten: false\n`);

  const client = new Client({ name: 'ledger-companion-hint-test', version: '1.0.0' });
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [path.join(mcpRoot, 'dist', 'server.js')],
    env: {
      PATH: process.env.PATH || '',
      ST_MCP_MODE: 'read-only',
      ST_MCP_STATE_ROOT: root,
      ST_MCP_ST_ROOT: fx.stRoot,
      ST_MCP_NATIVE_DATA_ROOT: fx.dataRoot,
      ST_MCP_USER_DATA_ROOT: fx.userDataRoot,
      ST_MCP_CONFIG_PATH: fx.configPath,
      ST_MCP_BASE_URL: `http://127.0.0.1:${port}`,
      ST_MCP_LOG_DIRS: fx.logsDir,
    },
    stderr: 'pipe',
  }));
  t.after(() => client.close().catch(() => {}));

  const call = async (name, args = {}) => {
    const res = await client.callTool({ name, arguments: args });
    return { isError: res.isError === true, data: JSON.parse(res.content[0].text), rawText: res.content[0].text };
  };

  const snapRes = await call('st.play.snapshot', {});
  assert.equal(snapRes.isError, false, JSON.stringify(snapRes.data));
  assert.equal(snapRes.data.ledgerSummary.totalFloors, 65);
  assert.equal(snapRes.data.ledgerSummary.pendingCatchupChunks, 2);
  assert.equal(
    snapRes.data.ledgerSummary.companionHint,
    '当前存档共 65 楼，尚有 2 章早期前文未整理（发新消息默认每轮渐进整理 2 章）；先答完玩家正事后，可在末尾自然顺口轻提一句（同段对话最多提 1 次，勿抛英文键名）：也可一键追平前文、零消耗跳过旧历史从当前楼记起，或绑定便宜轻快副模型。',
  );

  const readRes = await call('st.ledger.read', {});
  assert.equal(readRes.isError, false, JSON.stringify(readRes.data));
  assert.equal(readRes.data.companionHint, snapRes.data.ledgerSummary.companionHint);

  // 3. No-character readLedger returns companionHint: null (or autoYielded hint when memory conflict exists)
  const emptyRoot = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'st-mcp-nochar-hint-')));
  t.after(() => fs.rm(emptyRoot, { recursive: true, force: true }));
  const emptyFx = await seedFixture(emptyRoot, { settings, characters: [] });
  const emptyStub = makeStubStServer(settings, []);
  await new Promise((r) => emptyStub.server.listen(0, '127.0.0.1', r));
  t.after(() => emptyStub.server.close());
  const emptyPort = emptyStub.server.address().port;
  await fs.writeFile(emptyFx.configPath, `port: ${emptyPort}\ndataRoot: ${JSON.stringify(emptyFx.dataRoot)}\nlisten: false\n`);

  const emptyClient = new Client({ name: 'ledger-nochar-hint-test', version: '1.0.0' });
  await emptyClient.connect(new StdioClientTransport({
    command: process.execPath,
    args: [path.join(mcpRoot, 'dist', 'server.js')],
    env: {
      PATH: process.env.PATH || '',
      ST_MCP_MODE: 'read-only',
      ST_MCP_STATE_ROOT: emptyRoot,
      ST_MCP_ST_ROOT: emptyFx.stRoot,
      ST_MCP_NATIVE_DATA_ROOT: emptyFx.dataRoot,
      ST_MCP_USER_DATA_ROOT: emptyFx.userDataRoot,
      ST_MCP_CONFIG_PATH: emptyFx.configPath,
      ST_MCP_BASE_URL: `http://127.0.0.1:${emptyPort}`,
      ST_MCP_LOG_DIRS: emptyFx.logsDir,
    },
    stderr: 'pipe',
  }));
  t.after(() => emptyClient.close().catch(() => {}));

  const noCharRes = JSON.parse((await emptyClient.callTool({ name: 'st.ledger.read', arguments: {} })).content[0].text);
  assert.equal(noCharRes.status, 'no-character');
  assert.equal(noCharRes.companionHint, null);
});
