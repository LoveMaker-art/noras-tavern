import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

test('CardForge pure ST build produces valid V2 JSON and dual-metadata PNG ready for st.character.import', async t => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cardforge-st-build-')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const skill = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const cli = (...args) => {
    const result = spawnSync(process.execPath, [path.join(skill, 'scripts/nora-cardforge.js'), ...args], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  const project = path.join(root, 'authored-project');
  cli('ingest', '--input', path.join(skill, 'fixtures/empty-v2.json'), '--project', project, '--target', 'st');
  await fs.copyFile(path.join(skill, 'fixtures/mvu-vars.json'), path.join(project, 'features/mvu.json'));
  await fs.copyFile(path.join(skill, 'fixtures/statusbar.html'), path.join(project, 'features/statusbar.html'));
  await fs.writeFile(
    path.join(project, 'assets/cover.png'),
    Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'),
  );
  const built = cli('build', '--project', project);
  assert.equal(built.ok, true);
  assert.equal(built.manifest.target, 'st');
  assert.equal(built.manifest.quality.passed, true);
  assert.ok(built.manifest.artifacts.v2Json.endsWith('.v2.json'));
  assert.ok(built.manifest.artifacts.v3Png.endsWith('.png'));

  const inspected = cli('inspect', '--input', path.join(project, built.manifest.artifacts.v3Png));
  assert.deepEqual(inspected.source.availableKeywords.sort(), ['ccv3', 'chara']);
  assert.equal(inspected.card.mvu.hasVarGroups, true);
  assert.equal(inspected.card.statusbar.present, true);
});
