const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { initProject, buildProject } = require('../src/project/project-engine');
const { readCard } = require('../src/core/card-io');
const { runDiagnostics } = require('../src/diagnostics/static-checks');
const { prepareImport, verifyImport } = require('../src/install/prepare-import');
const { createBasicStatusbar } = require('../src/statusbar/basic-template');

const skill = path.resolve(__dirname, '..');
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cardforge-dual-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const project = path.join(root, 'project');
  initProject(project, { target: 'st', name: '窗边的修书人', slug: 'st-bookshop' });
  fs.writeFileSync(path.join(project, 'card.md'), `---\nname: 窗边的修书人\ncreator: Nora\n---\n\n## Description\n秦砚经营一家旧书店，修书时寡言，确认客人需要帮助后才解释做法；不替玩家决定行动。\n\n## Personality\n耐心克制，认真区分看见的事实与自己的猜测。\n\n## Scenario\n雨夜，玩家来到书店避雨，柜台上放着日期被改动的取书票。\n\n## First Message\n秦砚将一块干布放到空椅旁，等你自己决定是否坐下。“避雨的话，这里有位置。找书也可以慢慢说。”\n\n## Example Dialogue\n<START>\n{{user}}：我只想看看。\n{{char}}：好。靠窗的灯可以开，其他的等你需要再说。\n\n## Lorebook\n### 取书票 | keys: 取书票, 领取 | order: 120\n票面上的明日被蓝墨水改成今晚；没有看到更多证据前，不替玩家揭晓原因。\n`);
  return { root, project, config: path.join(project, 'card.project.json') };
}
function changeConfig(f, fn) {
  const value = JSON.parse(fs.readFileSync(f.config)); fn(value);
  fs.writeFileSync(f.config, JSON.stringify(value));
}

test('new ST project preserves standard authoring fields and exports actual JSON and PNG', t => {
  const f = fixture(t);
  assert.equal(JSON.parse(fs.readFileSync(f.config)).target, 'st');
  assert.equal(Object.hasOwn(JSON.parse(fs.readFileSync(f.config)), 'world'), false);
  fs.writeFileSync(path.join(f.project, 'assets/cover.png'), png);
  const built = buildProject(f.project);
  assert.equal(built.manifest.target, 'st');
  assert.equal(built.quality.passed, true);
  const json = readCard(path.join(f.project, built.manifest.artifacts.v2Json));
  const image = readCard(path.join(f.project, built.manifest.artifacts.v3Png));
  assert.equal(image.card.spec, 'chara_card_v3');
  assert.deepEqual(image.card.data, { ...json.card.data, source: [] }, 'V3 adds its source array while retaining all authored V2 data');
  assert.equal(json.card.data.extensions.nora_world, undefined);
  assert.match(json.card.data.personality, /耐心克制/);
  assert.match(json.card.data.scenario, /雨夜/);
  assert.match(json.card.data.mes_example, /\{\{user\}\}/);
  assert.deepEqual(json.card.data.character_book.entries[0].keys, ['取书票', '领取']);
  assert.deepEqual(image.source.availableKeywords.sort(), ['ccv3', 'chara']);
  assert.equal(runDiagnostics(image.rawCard, { target: 'st' }).passed, true, 'the generated V3 PNG is also valid ST input');
});

test('ST legal empty strings are accepted, incorrect types still fail without normalizing them away', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'st-empty-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  initProject(path.join(root, 'empty'), { name: '只填写名字', target: 'st' });
  const built = buildProject(path.join(root, 'empty'));
  const card = readCard(path.join(root, 'empty', built.manifest.artifacts.v2Json)).card;
  assert.equal(card.data.personality, '');
  assert.equal(runDiagnostics(card, { target: 'st' }).passed, true);
  assert.equal(runDiagnostics(card).passed, false, 'the existing NT/legacy diagnostics were not weakened');
  card.data.tags = 'not-an-array';
  assert.equal(runDiagnostics(card, { target: 'st' }).passed, false);
  const input = path.join(root, 'wrong-types.json'); fs.writeFileSync(input, JSON.stringify(card));
  const cli = spawnSync(process.execPath, [path.join(skill, 'scripts/nora-cardforge.js'), 'diagnose', '--target', 'st', '--input', input], { encoding: 'utf8' });
  assert.equal(cli.status, 0, cli.stderr);
  const report = JSON.parse(cli.stdout).report;
  assert.equal(report.passed, false);
  assert.ok(report.issues.some(issue => issue.location === 'data.tags'));
});

test('unknown authoring target fails before project creation and CLI can initialize ST', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'st-target-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const project = path.join(root, 'unknown');
  assert.throws(() => initProject(project, { target: 'other' }), /must be nt or st/);
  assert.equal(fs.existsSync(project), false);
  const cli = spawnSync(process.execPath, [path.join(skill, 'scripts/nora-cardforge.js'), 'init', '--target', 'st', '--name', 'ST CLI', '--project', path.join(root, 'st')], { encoding: 'utf8' });
  assert.equal(cli.status, 0, cli.stderr);
  assert.equal(JSON.parse(cli.stdout).config.target, 'st');
});

test('ST rejects Nora world structures and protocols and invalidates old successful builds', t => {
  const f = fixture(t); buildProject(f.project);
  changeConfig(f, c => { c.world = { persona: { name: '', description: '' }, characters: [] }; });
  assert.throws(() => buildProject(f.project), /ST projects do not compile a Nora world/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.project, 'reports/build-manifest.json'))).quality.passed, false);
  changeConfig(f, c => { delete c.world; c.mvu.protocol = 'nora-mvu/1'; });
  fs.writeFileSync(path.join(f.project, 'features/mvu.json'), JSON.stringify({ format: 'nora-mvu-fields/v1', variables: [{ group: '玩家', field: '精力', type: 'number', default: 80, min: 0, max: 100, description: '仅按已发生的休息和消耗变化。' }] }));
  assert.throws(() => buildProject(f.project), /ST MVU cards require legacy/);
});

test('ST variable and status sources compile with the upstream baseline rather than the NT update protocol', t => {
  const f = fixture(t);
  const spec = { format: 'nora-mvu-fields/v1', variables: [{ group: '玩家', field: '精力', type: 'number', default: 80, min: 0, max: 100, description: '仅按实际休息和消耗变化，不按消息数扣减。' }] };
  fs.writeFileSync(path.join(f.project, 'features/mvu.json'), JSON.stringify(spec));
  fs.writeFileSync(path.join(f.project, 'features/statusbar.html'), createBasicStatusbar(spec).html);
  const built = buildProject(f.project);
  const card = readCard(path.join(f.project, built.manifest.artifacts.v2Json)).card;
  assert.equal(built.quality.mvu.passed, true);
  assert.equal(built.quality.statusbar.passed, true);
  assert.ok(card.data.character_book.entries.some(entry => entry.comment === '[mvu_update]变量输出格式' && entry.content.includes('JSONPatch')));
  assert.equal(card.data.character_book.entries.some(entry => entry.comment.includes('[nora_mvu/1]')), false);
  assert.ok(built.manifest.dependencies.some(dep => dep.id === 'mvu' && dep.protocol === 'legacy' && dep.runtimeVerified === false));
  assert.equal(card.data.extensions.nora_world, undefined);
});

test('ST delivery is staged without a Nora MCP action and validates actual character content readback', t => {
  const f = fixture(t); const built = buildProject(f.project);
  const uploadRoot = path.join(f.root, 'uploads'); fs.mkdirSync(uploadRoot);
  const prepared = prepareImport(f.project, { uploadRoot });
  assert.equal(prepared.target, 'st');
  assert.equal(prepared.mcpCall, undefined);
  assert.equal(prepared.delivery.product, 'sillytavern');
  assert.equal(prepared.delivery.backendIdempotency, 'not-provided');
  assert.deepEqual(fs.readFileSync(prepared.stagedPath), fs.readFileSync(path.join(f.project, built.manifest.artifacts.v2Json)));
  const readback = readCard(prepared.stagedPath).card;
  assert.equal(verifyImport(prepared, readback).ok, true);
  readback.data.description += '发生了变化';
  assert.equal(verifyImport(prepared, readback).ok, false);
  fs.appendFileSync(path.join(f.project, 'card.md'), '\nchanged');
  assert.throws(() => prepareImport(f.project, { uploadRoot }), error => error.code === 'IMPORT_SOURCES_CHANGED');
});

test('target substitution in a successful manifest cannot turn a project into another product', t => {
  const f = fixture(t); buildProject(f.project);
  const file = path.join(f.project, 'reports/build-manifest.json');
  const manifest = JSON.parse(fs.readFileSync(file)); manifest.target = 'nt'; fs.writeFileSync(file, JSON.stringify(manifest));
  const uploadRoot = path.join(f.root, 'uploads'); fs.mkdirSync(uploadRoot);
  assert.throws(() => prepareImport(f.project, { uploadRoot }), error => error.code === 'IMPORT_TARGET_CHANGED');
  changeConfig(f, c => { c.target = 'unknown'; });
  assert.throws(() => buildProject(f.project), /must be nt or st/);
});

test('complete ST reading-page source keeps its cast in standard fields and binds all declared state', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'st-reader-example-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const project = path.join(root, 'project');
  fs.cpSync(path.join(skill, 'resources/frontend-examples/st-window-reader'), project, { recursive: true });
  const built = buildProject(project);
  const card = readCard(path.join(project, built.manifest.artifacts.v2Json)).card;
  assert.equal(built.manifest.target, 'st');
  assert.equal(card.data.extensions.nora_world, undefined);
  assert.ok(card.data.description.includes('秦砚') && card.data.description.includes('林榆'));
  assert.ok(card.data.personality.length > 0 && card.data.scenario.length > 0);
  assert.equal(/\{\{char::/.test(JSON.stringify(card.data)), false);
  assert.equal(built.quality.mvu.passed, true);
  assert.equal(built.quality.statusbar.passed, true);
  assert.equal(card.data.extensions.cfMvuVarGroups.flatMap(group => group.fields).length, 5);
  assert.equal(card.data.first_mes.split('<StatusPlaceHolderImpl/>').length, 2);
});

test('NT free player identity verifies the actual normalized form without accepting another player', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nt-free-persona-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const project = path.join(root, 'project'); initProject(project, { target: 'nt', name: '自由玩家验证' });
  const config = JSON.parse(fs.readFileSync(path.join(project, 'card.project.json')));
  config.world.persona = { name: '   ', description: ' 自由身份 ' };
  fs.writeFileSync(path.join(project, 'card.project.json'), JSON.stringify(config));
  fs.writeFileSync(path.join(project, 'card.md'), '---\nname: 自由玩家验证\n---\n## Description\n一处安静的驿站。\n## First Message\n掌柜将一盏灯留在窗边，等你自行说明来意，没有替你决定任何行动或身份。\n');
  buildProject(project); const uploadRoot = path.join(root, 'uploads'); fs.mkdirSync(uploadRoot);
  const prepared = prepareImport(project, { uploadRoot, idempotencyKey: 'free-player-case' });
  assert.equal(prepared.mcpCall.arguments.personaName, '   ', 'the source and requested value are not silently rewritten');
  const identity = { name: '玩家', description: '自由身份' };
  const world = { world_id: 'controlled-world', name: '自由玩家验证', lifecycle: { status: 'READY' },
    persona: identity, story_context: { card_format: 'nora-world-card/2', player: { profile: { identity } }, characters: [] },
    source: { sha256: prepared.artifactSha256, import_operation_id: prepared.recovery.operationId } };
  assert.equal(verifyImport(prepared, { world }).ok, true);
  world.persona = { ...identity, name: '另一个玩家' };
  assert.equal(verifyImport(prepared, { world }).ok, false);
});
