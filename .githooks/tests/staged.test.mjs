import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checkStaged } from '../check-staged.mjs';
import {
    validateProductSpecs,
    validateProductCodePaths,
    validateLocalGovernanceLinks,
} from '../verify-specs.mjs';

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

test('validateProductSpecs no longer hard-locks 1.65 migration-map.json when absent', () => {
    const emptySnapshot = { files: new Set(['README.md']), read: () => '# README\n' };
    assert.deepEqual(validateProductSpecs(emptySnapshot), []);

    const specOnly = new Map([
        ['specs/product/example/spec.md', '# Example\n\n## Purpose\nA behavior contract.\n\n## Requirements\n\n### Requirement: EX-01 Safe result\nThe system SHALL preserve the prior value when an operation fails.\n\n#### Scenario: Failed save\n- **WHEN** saving fails\n- **THEN** the prior saved value remains available\n'],
    ]);
    assert.deepEqual(
        validateProductSpecs({ files: new Set(specOnly.keys()), read: name => specOnly.get(name) }),
        [],
    );
});

test('validateProductCodePaths validates YAML frontmatter code: entries on disk and skips README without frontmatter', () => repository(({ root, write }) => {
    write('nora/SOUL.md', '# Soul\n');
    write('nora/plugins/nora-voice-echo/__init__.py', '# plugin\n');
    write('product/README.md', '# Product overview without YAML frontmatter\n');
    write('product/companion.md', [
        '---',
        'module: companion',
        'code:',
        '  - nora/SOUL.md',
        '  - nora/plugins/nora-voice-echo/',
        '---',
        '# Companion',
        '',
    ].join('\n'));
    const read = name => fs.readFileSync(path.join(root, name), 'utf8');
    const files = new Set(['nora/SOUL.md', 'nora/plugins/nora-voice-echo/__init__.py', 'product/README.md', 'product/companion.md']);
    assert.deepEqual(validateProductCodePaths({ files, read }, { root }), []);

    // Probe: missing exact file and missing directory prefix must be rejected
    write('product/companion.md', [
        '---',
        'module: companion',
        'code:',
        '  - nora/SOUL.md',
        '  - nora/does-not-exist.md',
        '  - nora/missing-dir/',
        '---',
        '# Companion',
        '',
    ].join('\n'));
    const errors = validateProductCodePaths({ files, read }, { root }).join('\n');
    assert.match(errors, /product\/companion\.md:.*nora\/does-not-exist\.md/);
    assert.match(errors, /product\/companion\.md:.*nora\/missing-dir\//);

    // Probe: trailing slash pointing to a regular file instead of directory must be rejected
    write('product/companion.md', [
        '---',
        'module: companion',
        'code:',
        '  - nora/SOUL.md/',
        '---',
        '# Companion',
        '',
    ].join('\n'));
    const notDirErrors = validateProductCodePaths({ files, read }, { root }).join('\n');
    assert.match(notDirErrors, /product\/companion\.md:.*nora\/SOUL\.md\//);
}));

test('validateLocalGovernanceLinks checks local governance docs against tracked and local targets without touching specs/archive', () => repository(({ root, write }) => {
    write('docs/REPOSITORY.md', '# Repo\n\n## Layout\n');
    write('AGENTS.md', '# Engineering\nSee [Context](CONTEXT.md) and [Repo](docs/REPOSITORY.md#layout).\n');
    write('CONTEXT.md', '# Context\nSee [Product](product/README.md) and [Mission](specs/mission.md).\n');
    write('product/README.md', '# Product\nSee [Companion](companion.md).\n');
    write('product/companion.md', '# Companion\n');
    write('specs/mission.md', '# Mission\nSee [Template](templates/prd.md).\n');
    write('specs/templates/prd.md', '# PRD Template\n');
    // Broken link inside specs/archive must be ignored
    write('specs/archive/old/prd.md', '[Broken](missing-archived-target.md)\n');

    const localDocs = new Set([
        'AGENTS.md',
        'CONTEXT.md',
        'product/README.md',
        'product/companion.md',
        'specs/mission.md',
        'specs/templates/prd.md',
    ]);
    const allFiles = new Set(['docs/REPOSITORY.md', ...localDocs]);
    const read = name => fs.readFileSync(path.join(root, name), 'utf8');
    assert.deepEqual(validateLocalGovernanceLinks({ files: allFiles, read }, localDocs, { root }), []);

    // Probe: broken relative link and broken anchor in local governance docs must fail
    write('CONTEXT.md', '# Context\nSee [Broken](docs/nonexistent.md) and [BadAnchor](docs/REPOSITORY.md#nope).\n');
    const errors = validateLocalGovernanceLinks({ files: allFiles, read }, localDocs, { root }).join('\n');
    assert.match(errors, /CONTEXT\.md:2:.*docs\/nonexistent\.md/);
    assert.match(errors, /CONTEXT\.md:2:.*docs\/REPOSITORY\.md#nope/);
}));

test('verify-specs.mjs CLI --if-present exits 0 on clean public clone and validates local governance when present', () => repository(({ root, git, write, stage }) => {
    const hookScript = fileURLToPath(new URL('../verify-specs.mjs', import.meta.url));
    const frozen = 'frozen 1.65 archive bytes\n';
    write('.githooks/policy.json', JSON.stringify({
        localGovernance: true,
        localOnlyPaths: ['AGENTS.md', 'CONTEXT.md', 'specs/', 'product/'],
        frozenSources: [{
            archivedPath: 'docs/product/history/frozen.txt',
            sha256: crypto.createHash('sha256').update(frozen).digest('hex'),
        }],
    }));
    write('docs/product/history/frozen.txt', frozen);
    write('docs/README.md', '# Docs\n');
    write('nora/SOUL.md', '# Soul\n');
    stage('.githooks/policy.json', 'docs', 'nora/SOUL.md');

    // 1. Clean public clone (no specs/ or product/) with --if-present returns 0
    const cleanRun = spawnSync(process.execPath, [hookScript, '--if-present'], { cwd: root, encoding: 'utf8' });
    assert.equal(cleanRun.status, 0, cleanRun.stderr);

    // 2. Clean public clone with tampered frozen source still fails even under --if-present
    write('docs/product/history/frozen.txt', 'tampered\n');
    const tamperedRun = spawnSync(process.execPath, [hookScript, '--if-present'], { cwd: root, encoding: 'utf8' });
    assert.notEqual(tamperedRun.status, 0);
    assert.match(tamperedRun.stderr, /Preserved source changed/);
    write('docs/product/history/frozen.txt', frozen);

    // 3. With local governance files excluded in .git/info/exclude (no migration-map.json!), valid links & code: paths pass
    write('.git/info/exclude', '/AGENTS.md\n/CONTEXT.md\n/specs/\n/product/\n');
    write('AGENTS.md', '# Engineering\nSee [Docs](docs/README.md) and [Product](product/README.md).\n');
    write('CONTEXT.md', '# Context\nSee [Mission](specs/mission.md).\n');
    write('product/README.md', '# Product\n');
    write('product/companion.md', '---\nmodule: companion\ncode:\n  - nora/SOUL.md\n  - nora/\n---\n# Companion\n');
    write('specs/mission.md', '# Mission\n');
    write('specs/templates/plan.md', '# Plan\n');
    write('specs/archive/legacy/broken.md', '[Ignored](missing.md)\n');
    const localPass = spawnSync(process.execPath, [hookScript, '--if-present'], { cwd: root, encoding: 'utf8' });
    assert.equal(localPass.status, 0, localPass.stderr);

    // 3b. Force-staging a local-only file must still be rejected by CLI
    assert.equal(git('add', '-f', 'AGENTS.md').status, 0);
    const forceStagedRun = spawnSync(process.execPath, [hookScript, '--if-present'], { cwd: root, encoding: 'utf8' });
    assert.notEqual(forceStagedRun.status, 0);
    assert.match(forceStagedRun.stderr, /Local governance:.*AGENTS\.md/);
    assert.equal(git('rm', '--cached', 'AGENTS.md').status, 0);

    // 4. Missing code: path in product/*.md fails CLI
    write('product/companion.md', '---\nmodule: companion\ncode:\n  - nora/missing-file.md\n---\n# Companion\n');
    const missingCode = spawnSync(process.execPath, [hookScript, '--if-present'], { cwd: root, encoding: 'utf8' });
    assert.notEqual(missingCode.status, 0);
    assert.match(missingCode.stderr, /nora\/missing-file\.md/);

    // 5. Broken link in local governance doc fails CLI
    write('product/companion.md', '---\nmodule: companion\ncode:\n  - nora/SOUL.md\n---\n# Companion\n[Broken](../docs/nope.md)\n');
    const brokenLink = spawnSync(process.execPath, [hookScript, '--if-present'], { cwd: root, encoding: 'utf8' });
    assert.notEqual(brokenLink.status, 0);
    assert.match(brokenLink.stderr, /\.\.\/docs\/nope\.md/);
}));
