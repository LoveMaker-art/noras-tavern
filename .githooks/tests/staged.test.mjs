import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checkStaged } from '../check-staged.mjs';
import { validateProductSpecs } from '../verify-specs.mjs';

function repository(action) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nora-sdd-hook-'));
    const environment = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_OPTIONAL_LOCKS: '0' };
    for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR']) delete environment[key];
    const git = (...args) => spawnSync('git', args, { cwd: root, env: environment, encoding: 'utf8' });
    const write = (name, content) => {
        const target = path.join(root, name);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, content);
    };
    const stage = (...names) => { const result = git('add', '--', ...names); assert.equal(result.status, 0, result.stderr); };
    try {
        assert.equal(git('init', '--quiet').status, 0);
        assert.equal(git('config', 'user.name', 'SDD engineering test').status, 0);
        assert.equal(git('config', 'user.email', 'sdd-test@example.invalid').status, 0);
        return action({ root, git, write, stage });
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
}

test('the staged AGENTS limit ignores an unstaged repair and an unstaged violation', () => repository(({ root, write, stage }) => {
    write('AGENTS.md', '# Engineering\n' + 'rule\n'.repeat(300));
    stage('AGENTS.md');
    write('AGENTS.md', '# Repaired only in the working tree\n');
    assert.match(checkStaged(root).join('\n'), /301 staged lines exceeds 300/);
    stage('AGENTS.md');
    write('AGENTS.md', 'unstaged\n'.repeat(301));
    assert.deepEqual(checkStaged(root), []);
}));

test('links use staged targets, support spaces and catch incoming anchor changes', () => repository(({ root, git, write, stage }) => {
    write('docs/start.md', '[Details](<folder with spaces/target.md#original>)\n');
    write('docs/folder with spaces/target.md', '# Original\n');
    stage('docs/start.md');
    assert.match(checkStaged(root).join('\n'), /missing staged target/);
    stage('docs/folder with spaces/target.md');
    assert.deepEqual(checkStaged(root), []);
    assert.equal(git('commit', '--quiet', '-m', 'fixture baseline').status, 0);
    write('docs/folder with spaces/target.md', '# Renamed\n');
    stage('docs/folder with spaces/target.md');
    assert.match(checkStaged(root).join('\n'), /docs\/start.md.*missing staged anchor/);
    write('docs/start.md', '[Details](<folder with spaces/target.md#renamed>)\n');
    assert.match(checkStaged(root).join('\n'), /missing staged anchor/);
    stage('docs/start.md');
    assert.deepEqual(checkStaged(root), []);
}));

test('deleting a staged target catches an unchanged incoming link', () => repository(({ root, git, write, stage }) => {
    write('docs/source.md', '[Target](target.md)\n');
    write('docs/target.md', '# Target\n');
    stage('docs');
    assert.equal(git('commit', '--quiet', '-m', 'fixture baseline').status, 0);
    assert.equal(git('rm', 'docs/target.md').status, 0);
    assert.match(checkStaged(root).join('\n'), /missing staged target/);
}));

test('renaming a target or removing its directory catches unchanged incoming links', () => repository(({ root, git, write, stage }) => {
    write('docs/source.md', '[Target](folder/target.md)\n[Folder](folder/)\n');
    write('docs/folder/target.md', '# Target\n');
    stage('docs');
    assert.equal(git('commit', '--quiet', '-m', 'fixture baseline').status, 0);
    assert.equal(git('mv', 'docs/folder/target.md', 'docs/renamed.md').status, 0);
    const errors = checkStaged(root).join('\n');
    assert.match(errors, /missing staged target folder\/target.md/);
    assert.match(errors, /missing staged target folder\//);
}));

test('engineering JSON and script checks use the index and preserve malformed business fixtures', () => repository(({ root, write, stage }) => {
    write('specs/active/example/evidence.json', '{broken');
    write('tests/fixtures/invalid.json', '{deliberately broken');
    write('.githooks/example.mjs', 'export const = ;');
    stage('specs/active/example/evidence.json', 'tests/fixtures/invalid.json', '.githooks/example.mjs');
    write('specs/active/example/evidence.json', '{}\n');
    write('.githooks/example.mjs', 'export const fixed = true;\n');
    const errors = checkStaged(root).join('\n');
    assert.match(errors, /invalid staged JSON/);
    assert.match(errors, /invalid staged JavaScript/);
    assert.doesNotMatch(errors, /tests\/fixtures\/invalid.json/);
    stage('specs/active/example/evidence.json', '.githooks/example.mjs');
    assert.deepEqual(checkStaged(root), []);
}));

test('specifications require observable scenario structure and preserve source identity', () => {
    const source = 'frozen source\n';
    const values = new Map([
        ['specs/product/example/spec.md', '# Example\n\n## Purpose\nA behavior contract.\n\n## Requirements\n\n### Requirement: EX-01 Safe result\nThe system SHALL preserve the prior value when an operation fails.\n\n#### Scenario: Failed save\n- **WHEN** saving fails\n- **THEN** the prior saved value remains available\n'],
        ['specs/product/migration-map.json', JSON.stringify({ sources: [{ path: 'legacy.md', archivedPath: 'docs/history/legacy.txt', sha256: crypto.createHash('sha256').update(source).digest('hex'), sections: [{ sourceHeading: 'Legacy', target: 'specs/product/example/spec.md' }] }] })],
        ['docs/history/legacy.txt', source],
    ]);
    const snapshot = { files: new Set(values.keys()), read: name => values.get(name) };
    assert.deepEqual(validateProductSpecs(snapshot), []);
    const mapText = values.get('specs/product/migration-map.json');
    values.set('specs/product/migration-map.json', '{}');
    assert.match(validateProductSpecs(snapshot).join('\n'), /requires nonempty sources/);
    const map = JSON.parse(mapText);
    map.sources[0].sections[0].target += '#missing-anchor';
    values.set('specs/product/migration-map.json', JSON.stringify(map));
    assert.match(validateProductSpecs(snapshot).join('\n'), /Missing migration anchor/);
    values.set('specs/product/migration-map.json', mapText);
    values.set('docs/history/legacy.txt', 'changed history\n');
    assert.match(validateProductSpecs(snapshot).join('\n'), /Preserved source changed/);
    values.set('specs/product/example/spec.md', values.get('specs/product/example/spec.md').replace('#### Scenario: Failed save', '#### Example: Failed save'));
    assert.match(validateProductSpecs(snapshot).join('\n'), /has no Scenario/);
});

test('the installed pre-commit rejects a bad commit and permits the repaired staged snapshot', () => repository(({ root, git, write, stage }) => {
    const hookRoot = fileURLToPath(new URL('../', import.meta.url));
    for (const name of ['pre-commit', 'check-staged.mjs', 'verify-specs.mjs', 'markdown.mjs']) {
        write('.githooks/' + name, fs.readFileSync(path.join(hookRoot, name), 'utf8'));
    }
    fs.chmodSync(path.join(root, '.githooks/pre-commit'), 0o755);
    assert.equal(git('config', 'core.hooksPath', '.githooks').status, 0);
    write('AGENTS.md', 'rule\n'.repeat(301));
    stage('.githooks', 'AGENTS.md');
    const rejected = git('commit', '-m', 'must be rejected');
    assert.notEqual(rejected.status, 0);
    assert.match(rejected.stderr, /exceeds 300/);
    write('AGENTS.md', '# Engineering\n');
    stage('AGENTS.md');
    const accepted = git('commit', '-m', 'valid staged snapshot');
    assert.equal(accepted.status, 0, accepted.stderr);
}));

test('changing only a frozen history source still invokes the digest guard', () => repository(({ root, git, write, stage }) => {
    const frozen = 'original source\n';
    write('specs/product/example/spec.md', '# Example\n## Purpose\nA contract.\n## Requirements\n### Requirement: Preserve content\nThe system SHALL preserve saved content.\n#### Scenario: Read\n- WHEN reading saved content\n- THEN the same content is returned\n');
    write('docs/history/source.txt', frozen);
    write('specs/product/migration-map.json', JSON.stringify({ sources: [{ path: 'source.md', archivedPath: 'docs/history/source.txt', sha256: crypto.createHash('sha256').update(frozen).digest('hex'), sections: [{ sourceHeading: 'Source', target: 'specs/product/example/spec.md' }] }] }));
    stage('specs', 'docs');
    assert.deepEqual(checkStaged(root), []);
    assert.equal(git('commit', '--quiet', '-m', 'fixture baseline').status, 0);
    write('docs/history/source.txt', 'changed source\n');
    stage('docs/history/source.txt');
    assert.match(checkStaged(root).join('\n'), /Preserved source changed/);
}));

test('stable requirement IDs distinguish capability contracts across files', () => {
    const contract = '# Example\n## Purpose\nA contract.\n## Requirements\n### Requirement: EX-01 Preserve content\nThe system SHALL preserve saved content.\n#### Scenario: Read\n- WHEN reading saved content\n- THEN the same content is returned\n';
    const frozen = 'original\n';
    const values = new Map([
        ['specs/product/first/spec.md', contract],
        ['specs/product/second/spec.md', contract],
        ['docs/history/source.txt', frozen],
        ['specs/product/migration-map.json', JSON.stringify({ sources: [{ path: 'legacy.md', archivedPath: 'docs/history/source.txt', sha256: crypto.createHash('sha256').update(frozen).digest('hex'), sections: [{ sourceHeading: 'Legacy', target: 'specs/product/first/spec.md' }] }] })],
    ]);
    const snapshot = { files: new Set(values.keys()), read: name => values.get(name) };
    assert.match(validateProductSpecs(snapshot).join('\n'), /duplicate global requirement ID EX-01/);
    values.set('specs/product/second/spec.md', contract.replace('EX-01', 'EX-02'));
    assert.deepEqual(validateProductSpecs(snapshot), []);
});

test('local governance rejects force-staged private files while preserving runtime AGENTS', () => repository(({ root, git, write, stage }) => {
    write('specs/product/README.md', '# Previously tracked capability index\n');
    stage('specs/product/README.md');
    assert.equal(git('commit', '--quiet', '-m', 'previous governance baseline').status, 0);
    assert.equal(git('rm', '--cached', '-r', 'specs').status, 0);
    write('.githooks/policy.json', JSON.stringify({ localGovernance: true, localOnlyPaths: ['AGENTS.md', 'CONTEXT.md', '.sdd.json', 'specs/', 'product/'], frozenSources: [] }));
    write('.git/info/exclude', '/AGENTS.md\n/CONTEXT.md\n/.sdd.json\n/specs/\n/product/\n');
    write('nora/AGENTS.md', '# Product runtime instructions\n');
    write('AGENTS.md', '# Private engineering instructions\n');
    stage('.githooks/policy.json', 'nora/AGENTS.md');
    assert.deepEqual(checkStaged(root), []);
    assert.equal(git('add', '-f', 'AGENTS.md').status, 0);
    assert.match(checkStaged(root).join('\n'), /local governance.*AGENTS\.md.*git rm --cached/i);
    assert.equal(git('rm', '--cached', 'AGENTS.md').status, 0);
    assert.deepEqual(checkStaged(root), []);
    assert.equal(fs.existsSync(path.join(root, 'AGENTS.md')), true);
}));

test('public frozen-source checks remain effective without private specifications', () => repository(({ root, git, write, stage }) => {
    const frozen = 'original contract bytes\n';
    write('.githooks/policy.json', JSON.stringify({ localGovernance: true, localOnlyPaths: ['specs/'], frozenSources: [{ archivedPath: 'docs/history/source.txt', sha256: crypto.createHash('sha256').update(frozen).digest('hex') }] }));
    write('docs/history/source.txt', frozen);
    stage('.githooks/policy.json', 'docs');
    assert.deepEqual(checkStaged(root), []);
    assert.equal(git('commit', '--quiet', '-m', 'public source baseline').status, 0);
    write('docs/history/source.txt', 'changed contract bytes\n');
    stage('docs/history/source.txt');
    assert.match(checkStaged(root).join('\n'), /Preserved source changed/);
    fs.rmSync(path.join(root, 'docs/history/source.txt'));
    assert.equal(git('add', '-u').status, 0);
    assert.match(checkStaged(root).join('\n'), /Missing preserved source/);
}));
