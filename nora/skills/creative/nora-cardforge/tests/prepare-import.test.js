const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { prepareImport } = require('../src/install/prepare-import');
const { ingestProject, buildProject } = require('../src/project/project-engine');
const { exportCardV2, exportCardV3 } = require('../src/core/card-model');

test('V2/V3 export removes six legacy narrative aliases, preserves data and vendor metadata', () => {
  const raw = JSON.parse(fs.readFileSync(path.join(__dirname, '../fixtures/empty-v2.json')));
  const fields = ['name', 'description', 'personality', 'scenario', 'first_mes', 'mes_example'];
  for (const field of fields) raw[field] = 'stale V1 value';
  raw.vendor_root = { keep: true };
  for (const exported of [exportCardV2(raw), exportCardV3(raw)]) {
    for (const field of fields) {
      assert.equal(Object.hasOwn(exported, field), false);
      assert.equal(exported.data[field], raw.data[field]);
    }
    assert.deepEqual(exported.vendor_root, raw.vendor_root);
  }
});

function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cardforge-import-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const project = path.join(root, 'project');
  const uploads = path.join(root, 'uploads');
  fs.mkdirSync(uploads);
  ingestProject(path.join(__dirname, '../fixtures/empty-v2.json'), project);
  const built = buildProject(project);
  return { root, project, uploads, built, options: { uploadRoot: uploads, idempotencyKey: 'test:world:one' } };
}

test('source edits invalidate a previously successful build and staging', t => {
  const f = fixture(t);
  fs.appendFileSync(path.join(f.project, 'card.md'), '\nChanged draft.\n');
  assert.throws(() => prepareImport(f.project, f.options), { code: 'IMPORT_SOURCES_CHANGED' });
  assert.deepEqual(fs.readdirSync(f.uploads), []);
  buildProject(f.project);
  assert.equal(prepareImport(f.project, f.options).stage, 'prepared');
});

test('interactive MVU template survives full build and staging without claiming runtime success', t => {
  const f = fixture(t);
  const configPath = path.join(f.project, 'card.project.json');
  const config = JSON.parse(fs.readFileSync(configPath));
  config.mvu = { protocol: 'nora-mvu/1' };
  config.features.mvu = 'features/mvu.json';
  config.features.statusbar = 'features/statusbar.html';
  fs.writeFileSync(configPath, JSON.stringify(config));
  fs.mkdirSync(path.join(f.project, 'features'), { recursive: true });
  fs.writeFileSync(path.join(f.project, 'features/mvu.json'), JSON.stringify({ format: 'nora-mvu-fields/v1', variables: [
    { group: '玩家', field: '背包', type: 'array', items: { type: 'string' }, default: ['地图'], description: '获取物品时新增，消耗时移除。' },
  ] }));
  const html = '<html><body><button id="bag">查看背包</button><script>document.getElementById("bag").addEventListener("click", () => { const stat_data = Mvu.getMvuData({type:"message",message_id:getCurrentMessageId()}).stat_data; document.getElementById("bag").textContent = stat_data.玩家.背包.map(item => item).join(","); });</script></body></html>';
  fs.writeFileSync(path.join(f.project, 'features/statusbar.html'), html);
  const built = buildProject(f.project);
  assert.equal(built.quality.passed, true);
  assert.equal(built.quality.statusbar.verification.runtime, 'not-verified');
  const handoff = prepareImport(f.project, f.options);
  const card = JSON.parse(fs.readFileSync(handoff.stagedPath));
  assert.ok(card.data.extensions.regex_scripts.find(s => s.scriptName === '状态栏美化').replaceString.includes(html));
  assert.equal(handoff.runtimeVerified, false);
});

test('a failed build cannot leave the previous artifact approved for import', t => {
  const f = fixture(t);
  const configPath = path.join(f.project, 'card.project.json');
  const config = JSON.parse(fs.readFileSync(configPath));
  config.features.mvu = 'features/missing.json';
  fs.writeFileSync(configPath, JSON.stringify(config));
  assert.throws(() => buildProject(f.project), { code: 'FEATURE_FILE_MISSING' });
  assert.throws(() => prepareImport(f.project, f.options), { code: 'IMPORT_BUILD_INVALID' });
  assert.ok(fs.existsSync(path.join(f.project, f.built.manifest.artifacts.v2Json)));
  assert.deepEqual(fs.readdirSync(f.uploads), []);
});

test('JSON handoff preserves exact bytes, reuses asset but not intentional operation identity', t => {
  const f = fixture(t);
  const preview = prepareImport(f.project, { ...f.options, dryRun: true });
  assert.equal(preview.mcpCall.ready, false);
  assert.deepEqual(fs.readdirSync(f.uploads), []);
  const first = prepareImport(f.project, f.options);
  assert.equal(first.stage, 'prepared');
  assert.equal(first.runtimeVerified, false);
  assert.equal(first.worldChanged, false);
  assert.equal(first.mcpCall.arguments.confirm, undefined);
  assert.deepEqual(fs.readFileSync(first.stagedPath), fs.readFileSync(first.artifact));
  const retry = prepareImport(f.project, f.options);
  assert.equal(retry.reused, true);
  assert.deepEqual(retry.mcpCall, first.mcpCall);
  const second = prepareImport(f.project, { ...f.options, idempotencyKey: 'test:world:two' });
  assert.equal(second.stagedPath, first.stagedPath);
  assert.notEqual(second.recovery.operationId, first.recovery.operationId);
  assert.equal(fs.readdirSync(f.uploads).length, 1);
});

test('rejects invalid authorization keys, roots and failed build before staging', t => {
  const f = fixture(t);
  for (const key of [undefined, '', ' key ', true, 'x'.repeat(201)]) {
    assert.throws(() => prepareImport(f.project, { ...f.options, idempotencyKey: key }), { code: 'IMPORT_KEY_REQUIRED' });
  }
  assert.throws(() => prepareImport(f.project, { ...f.options, uploadRoot: 'relative' }), { code: 'IMPORT_ROOT_REQUIRED' });
  const manifestFile = path.join(f.project, 'reports/build-manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestFile));
  manifest.quality.passed = false;
  fs.writeFileSync(manifestFile, JSON.stringify(manifest));
  assert.throws(() => prepareImport(f.project, f.options), { code: 'IMPORT_BUILD_INVALID' });
  assert.deepEqual(fs.readdirSync(f.uploads), []);
});

test('rejects artifact hash drift instead of importing modified generated files', t => {
  const f = fixture(t);
  fs.appendFileSync(path.join(f.project, f.built.manifest.artifacts.v2Json), '\n');
  assert.throws(() => prepareImport(f.project, f.options), { code: 'IMPORT_ARTIFACT_CHANGED' });
  assert.deepEqual(fs.readdirSync(f.uploads), []);
});

test('rejects path traversal and project symlinks', t => {
  const f = fixture(t);
  const manifestFile = path.join(f.project, 'reports/build-manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestFile));
  const artifact = path.join(f.project, manifest.artifacts.v2Json);
  const outside = path.join(f.root, 'outside.json');
  fs.copyFileSync(artifact, outside);
  fs.unlinkSync(artifact);
  fs.symlinkSync(outside, artifact);
  assert.throws(() => prepareImport(f.project, f.options), { code: 'IMPORT_PATH_INVALID' });
  for (const relative of ['../outside.json', outside]) {
    manifest.artifacts.v2Json = relative;
    fs.writeFileSync(manifestFile, JSON.stringify(manifest));
    assert.throws(() => prepareImport(f.project, f.options), { code: 'IMPORT_PATH_INVALID' });
  }
});

test('never overwrites conflicting staged files or symlink targets', t => {
  const f = fixture(t);
  const preview = prepareImport(f.project, { ...f.options, dryRun: true });
  fs.writeFileSync(preview.stagedPath, 'user content');
  assert.throws(() => prepareImport(f.project, f.options), { code: 'IMPORT_STAGING_CONFLICT' });
  assert.equal(fs.readFileSync(preview.stagedPath, 'utf8'), 'user content');
  fs.unlinkSync(preview.stagedPath);
  fs.symlinkSync(preview.artifact, preview.stagedPath);
  assert.throws(() => prepareImport(f.project, f.options), { code: 'IMPORT_STAGING_CONFLICT' });
  assert.equal(fs.lstatSync(preview.stagedPath).isSymbolicLink(), true);
});

test('valid hash alone cannot hide a manifest/card name mismatch', t => {
  const f = fixture(t);
  const manifestFile = path.join(f.project, 'reports/build-manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestFile));
  manifest.card.name = 'another card';
  fs.writeFileSync(manifestFile, JSON.stringify(manifest));
  assert.throws(() => prepareImport(f.project, f.options), { code: 'IMPORT_CARD_MISMATCH' });
  assert.deepEqual(fs.readdirSync(f.uploads), []);
});

test('opaque extensions and scripts survive a build and prepared handoff', t => {
  const f = fixture(t);
  const source = path.join(f.project, 'source/passthrough.json');
  const raw = JSON.parse(fs.readFileSync(source));
  raw.data.extensions.vendor_extension = { arbitrary: [1, { value: 'keep' }] };
  raw.data.extensions.tavern_helper.scripts.push({ type: 'script', id: 'preserved-script', name: 'test', enabled: false, content: '/* never execute during build */' });
  fs.writeFileSync(source, JSON.stringify(raw));
  buildProject(f.project);
  const prepared = prepareImport(f.project, f.options);
  const output = JSON.parse(fs.readFileSync(prepared.stagedPath));
  assert.deepEqual(output.data.extensions.vendor_extension, raw.data.extensions.vendor_extension);
  assert.equal(output.data.extensions.tavern_helper.scripts[0].content, raw.data.extensions.tavern_helper.scripts[0].content);
  assert.equal(crypto.createHash('sha256').update(fs.readFileSync(prepared.stagedPath)).digest('hex'), prepared.artifactSha256);
});

test('US-002 CLI prepare-import resolves default uploadRoot from standard env vars with explicit --upload-root precedence, and docs align', t => {
  const { execFileSync } = require('child_process');
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cardforge-cli-env-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const cliPath = path.join(__dirname, '../src/cli/main.js');
  const project = path.join(root, 'st-project');
  ingestProject(path.join(__dirname, '../fixtures/empty-v2.json'), project, { target: 'st' });
  buildProject(project);

  const runCli = (extraArgs, envOverrides) => {
    const cleanEnv = { PATH: process.env.PATH };
    for (const [k, v] of Object.entries(envOverrides || {})) {
      if (v !== undefined) cleanEnv[k] = v;
    }
    const out = execFileSync(process.execPath, [cliPath, 'prepare-import', '--project', project, ...extraArgs], {
      env: cleanEnv,
      encoding: 'utf8',
    });
    return JSON.parse(out);
  };

  // 1. ST_MCP_UPLOAD_ROOT fallback
  const stUpload = path.join(root, 'st-upload');
  fs.mkdirSync(stUpload, { recursive: true });
  const r1 = runCli([], { ST_MCP_UPLOAD_ROOT: stUpload });
  assert.equal(r1.ok, true);
  assert.equal(path.dirname(r1.stagedPath), stUpload);

  // 2. NORA_MCP_UPLOAD_ROOT fallback
  const noraUpload = path.join(root, 'nora-upload');
  fs.mkdirSync(noraUpload, { recursive: true });
  const r2 = runCli([], { NORA_MCP_UPLOAD_ROOT: noraUpload });
  assert.equal(r2.ok, true);
  assert.equal(path.dirname(r2.stagedPath), noraUpload);

  // 3. ST_MCP_STATE_ROOT -> <STATE_ROOT>/imports fallback (auto-created if missing)
  const stateDir = path.join(root, 'custom-state');
  fs.mkdirSync(stateDir, { recursive: true });
  const r3 = runCli([], { ST_MCP_STATE_ROOT: stateDir });
  assert.equal(r3.ok, true);
  assert.equal(path.dirname(r3.stagedPath), path.join(stateDir, 'imports'));

  // 4. HERMES_HOME -> <HERMES_HOME>/tavern-state/imports fallback
  const hermesDir = path.join(root, 'hermes-home');
  fs.mkdirSync(path.join(hermesDir, 'tavern-state'), { recursive: true });
  const r4 = runCli([], { HERMES_HOME: hermesDir });
  assert.equal(r4.ok, true);
  assert.equal(path.dirname(r4.stagedPath), path.join(hermesDir, 'tavern-state', 'imports'));

  // 5. Explicit --upload-root ALWAYS overrides env vars
  const explicitUpload = path.join(root, 'explicit-upload');
  fs.mkdirSync(explicitUpload, { recursive: true });
  const r5 = runCli(['--upload-root', explicitUpload], { ST_MCP_UPLOAD_ROOT: stUpload, HERMES_HOME: hermesDir });
  assert.equal(r5.ok, true);
  assert.equal(path.dirname(r5.stagedPath), explicitUpload);

  // 6. sillytavern-authoring.md removes placeholder and documents uploadRoot rules
  const doc = fs.readFileSync(path.join(__dirname, '../references/sillytavern-authoring.md'), 'utf8');
  assert.equal(doc.includes('/实际ST上传目录'), false, 'sillytavern-authoring.md must not contain /实际ST上传目录 placeholder');
  assert.match(doc, /nora\.config\.locations/);
  assert.match(doc, /tavern-state\/imports/);
  assert.match(doc, /vanilla-st\/_uploads/);
});
