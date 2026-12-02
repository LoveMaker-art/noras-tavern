const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { buildProject } = require('../src/project/project-engine');
const { parseCardMarkdown } = require('../src/card-md/card-md');

const skill = path.resolve(__dirname, '..');
const cli = path.join(skill, 'scripts/frontend-style.js');
const example = path.join(skill, 'resources/frontend-examples/window-reader');

test('style reader returns each pinned upstream reference and rejects unknown IDs', () => {
  const run = args => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', timeout: 10000 });
  const listed = run(['--list']);
  assert.equal(listed.status, 0, listed.stderr);
  const { source, styles } = JSON.parse(listed.stdout);
  const bytes = fs.readFileSync(path.join(skill, 'resources/frontend-styles/cicatavern-styles.mjs'));
  assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'), source.sha256, 'vendored source must match the reviewed bytes');
  assert.equal(source.commit, 'be80749ad013163653bd063577a61227e2f80a68');
  assert.equal(styles.length, 8);
  for (const { id, name } of styles) {
    const result = run([id]);
    assert.equal(result.status, 0, result.stderr);
    const reference = JSON.parse(result.stdout);
    assert.equal(reference.id, id);
    assert.equal(reference.name, name);
    assert.ok(reference.guidance.length > 500, id);
    assert.ok(reference.cssExamples.includes('data:image/svg+xml'), id);
    assert.deepEqual(reference.source, source);
  }
  for (const args of [[], ['../fresh'], ['unknown'], ['fresh', 'extra']]) {
    const invalid = run(args);
    assert.equal(invalid.status, 2);
    assert.equal(JSON.parse(invalid.stdout).ok, false);
  }
});

test('reader example builds from authored sources with unchanged prose and display-only replacement', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nora-reader-source-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const project = path.join(root, 'project');
  fs.cpSync(example, project, { recursive: true });
  const raw = parseCardMarkdown(fs.readFileSync(path.join(project, 'card.md'), 'utf8')).card;
  const variableSource = fs.readFileSync(path.join(project, 'features/mvu.json'), 'utf8');
  const result = buildProject(project, { profile: 'release' });
  assert.equal(result.ok, true);
  assert.equal(result.quality.passed, true);
  const card = JSON.parse(fs.readFileSync(path.join(project, 'build/rain-bookshop-window-reader.v2.json')));
  assert.ok(card.data.first_mes.includes(raw.data.first_mes), 'actual prose remains in stored message');
  assert.equal(card.data.first_mes.split('<StatusPlaceHolderImpl/>').length, 2, 'one authored display placeholder');
  assert.equal(card.data.first_mes.includes('<article'), false, 'UI does not replace the raw message');
  assert.equal(fs.readFileSync(path.join(project, 'features/mvu.json'), 'utf8'), variableSource);
  const world = card.data.extensions.nora_world.story_context;
  assert.deepEqual(world.characters.map(actor => actor.id), ['qin-yan', 'lin-yu']);
  const display = card.data.extensions.regex_scripts.find(rule => rule.id === 'rain-bookshop-story-reader');
  assert.equal(display.markdownOnly, true);
  assert.equal(display.promptOnly, false);
  assert.deepEqual(display.placement, [2]);
  assert.equal(display.replaceString, '<StatusPlaceHolderImpl/>');
  const frame = card.data.extensions.regex_scripts.find(rule => rule.scriptName === '状态栏美化').replaceString;
  assert.ok(frame.includes('getChatMessages(id'));
  assert.ok(frame.includes('TRANSACTION_COMMITTED'), 'common reader retains committed-state path');
  assert.ok(frame.includes('data-mvu-path'));
});
