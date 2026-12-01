import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { anchors } from './markdown.mjs';
import { validateProductSpecs } from './verify-specs.mjs';

// One-time brownfield acceptance; this is not part of the permanent commit hook.
const root = process.cwd();
const base = '931975f24fa1cfd0afdd27262e793ae3a83d4399';
const run = args => {
    const result = spawnSync('git', args, { cwd: root, encoding: 'utf8', env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' }, maxBuffer: 64 * 1024 * 1024 });
    if (result.status !== 0) throw new Error(result.stderr);
    return result.stdout;
};
const fixed = new Set([
    'AGENTS.md', 'CONTEXT.md', 'CONTRIBUTING.md', '.gitattributes',
    'docs/README.md', 'docs/REPOSITORY.md', 'docs/architecture/README.md',
    'docs/core-maintenance.md', 'docs/release-process.md',
    'docs/install-nora-tavern.md', 'docs/install-tavern.md',
    'docs/update-nora-tavern.md', 'docs/update-standalone-tavern.md',
    'docs/product/README.md', 'docs/product/nora.md', 'docs/product/tavern.md',
    'docs/product/change-request-template.md', 'docs/adr/TEMPLATE.md',
]);
const allowed = name => fixed.has(name) || ['specs/', '.githooks/', 'docs/product/history/'].some(prefix => name.startsWith(prefix));
const changed = [...new Set([
    ...run(['diff', '--name-only', '--no-renames', '-z', base]).split('\0'),
    ...run(['ls-files', '--others', '--exclude-standard', '-z']).split('\0'),
].filter(Boolean))];
const errors = changed.filter(name => !allowed(name)).map(name => `Outside migration scope: ${name}`);
const files = new Set(run(['ls-files', '--cached', '--others', '--exclude-standard', '-z']).split('\0').filter(Boolean));
const snapshot = { files, read: name => fs.readFileSync(path.join(root, name), 'utf8') };
errors.push(...validateProductSpecs(snapshot));
const map = JSON.parse(snapshot.read('specs/product/migration-map.json'));
const expected = new Set(['docs/product/README.md', 'docs/product/nora.md', 'docs/product/tavern.md']);
if (map.sources.length !== 3 || map.sources.some(source => !expected.has(source.path))) errors.push('The three original product sources are not all preserved.');
for (const source of map.sources) {
    const current = anchors(snapshot.read(source.path));
    const required = new Set([...anchors(run(['show', `${base}:${source.path}`])), ...anchors(snapshot.read(source.archivedPath))]);
    for (const anchor of required) if (!current.has(anchor)) errors.push(`Missing compatibility anchor: ${source.path}#${anchor}`);
}
if (!snapshot.read('CONTEXT.md').startsWith(run(['show', `${base}:CONTEXT.md`]))) errors.push('The original domain glossary prefix changed.');
const oldAttributes = run(['show', `${base}:.gitattributes`]);
const expectedAttributes = oldAttributes + '.githooks/** text eol=lf\ndocs/product/history/**/*.md.txt -text\n';
if (snapshot.read('.gitattributes') !== expectedAttributes) errors.push('Git attributes changed beyond the new hook/source-snapshot entries.');
const agents = snapshot.read('AGENTS.md');
if (agents.replace(/\n$/, '').split('\n').length > 300 || [...agents.matchAll(/^## /gm)].length !== 4) errors.push('Root AGENTS must have four sections and at most 300 lines.');
const report = {
    baseCommit: base, changedFileCount: changed.length,
    businessSourceTestsLocksAndExistingHistoryUnchanged: !changed.some(name => !allowed(name)),
    preservedSourceCount: map.sources.length,
    capabilityCount: [...files].filter(name => /^specs\/product\/.+\/spec\.md$/.test(name)).length,
    originalGlossaryPreserved: snapshot.read('CONTEXT.md').startsWith(run(['show', `${base}:CONTEXT.md`])),
    errors,
};
process.stdout.write(JSON.stringify(report, null, 2) + '\n');
if (errors.length) process.exitCode = 1;
