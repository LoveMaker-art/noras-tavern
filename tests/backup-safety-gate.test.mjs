import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { verifyBackupSafety } from '../tooling/checks/verify-backup-safety.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const requireMcp = createRequire(path.join(root, 'nora-mcp/package.json'));
const { parse } = requireMcp('yaml');
const packageScript = 'tooling/release/package-release.mjs';
const backupScript = 'tooling/checks/verify-backup-safety.mjs';
function invokesAuthoredNodeScript(run, script) {
    const escaped = script.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // Both forms execute the same authored entry. Anchor the command so a
    // comment, echo or similarly named file cannot stand in for the gate.
    return new RegExp(`^[ \\t]*node[ \\t]+(?:${escaped}|"\\$PWD/${escaped}")(?=[ \\t\\r]|$)`, 'm').test(run || '');
}

test('backup workflow admission recognizes relative and quoted absolute authored commands only', () => {
    for (const script of [packageScript, backupScript]) {
        for (const run of [`node ${script}`, `  node ${script} --candidate`, `node "$PWD/${script}"`, `  node "$PWD/${script}" --candidate`]) {
            assert.equal(invokesAuthoredNodeScript(run, script), true, run);
        }
        for (const run of [`# node ${script}`, `echo node ${script}`, `node ${script}.bak`, `node "$PWD/${script}".bak`, `node /other/${script}`]) {
            assert.equal(invokesAuthoredNodeScript(run, script), false, run);
        }
    }
});

test('the backup gate blocks failing tests, killed workers and timeouts', () => {
    for (const result of [{ status: 1 }, { status: null, signal: 'SIGKILL' },
        { error: Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' }) }]) {
        assert.throws(() => verifyBackupSafety({ run: () => result }));
    }
    const commands = [];
    verifyBackupSafety({ run: (...args) => { commands.push(args); return { status: 0 }; } });
    assert.equal(commands.length, 2);
    assert.equal(commands[0][0], process.execPath);
    assert.equal(commands[0][2].cwd, path.join(root, 'nora-mcp'));
    assert.ok(commands[0][1].includes('node_modules/typescript/bin/tsc'));
    assert.equal(commands[1][0], process.execPath);
    assert.equal(commands[1][2].cwd, path.join(root, 'nora-mcp'));
    assert.deepEqual(commands[1][1], ['--test', 'tests/backups.test.mjs', 'tests/integration/backups.test.mjs']);
    assert.equal(commands[0][2].timeout, 240000);
    assert.equal(commands[1][2].timeout, 240000);
    assert.ok(commands.every(command => command[2].killSignal === 'SIGKILL'));
    let called = 0;
    assert.throws(() => verifyBackupSafety({ run: () => ({ status: ++called === 1 ? 1 : 0 }) }));
    assert.equal(called, 1, 'MCP build failure stops before tool acceptance tests');
});

test('core construction cannot run before unconditional qualified backup safety', () => {
    const workflow=parse(fs.readFileSync(path.join(root,'.github/workflows/core-build.yml'),'utf8'));
    assert.deepEqual(Object.keys(workflow.jobs),['components']);
    assert.equal(workflow.jobs.components['runs-on'],'ubuntu-24.04');
    const steps=workflow.jobs.components.steps;
    const gate=steps.findIndex(step=>invokesAuthoredNodeScript(step.run,'tooling/checks/core-source-gate.mjs'));
    const build=steps.findIndex(step=>invokesAuthoredNodeScript(step.run,'tooling/release/build-core-components.mjs'));
    assert.ok(gate>=0&&build>gate);
    assert.equal(steps[gate].if,undefined);assert.notEqual(steps[gate]['continue-on-error'],true);
    assert.ok(workflow.jobs.components['timeout-minutes']>0);
    const ci=parse(fs.readFileSync(path.join(root,'.github/workflows/core-ci.yml'),'utf8'));
    assert.equal(ci.jobs.core['runs-on'],'ubuntu-24.04');assert.equal(ci.jobs.core.strategy,undefined);
    const source=fs.readFileSync(path.join(root,'tooling/checks/core-source-gate.mjs'),'utf8');
    assert.ok(source.includes("['backup-safety',['tooling/checks/verify-backup-safety.mjs']]"));
    assert.ok(source.includes('result.status!==0||result.error||result.signal'));
    for(const file of ['tooling/release/build-core.mjs','tooling/release/build-core-components.mjs']) {
        const delivery=fs.readFileSync(path.join(root,file),'utf8');
        assert.ok(delivery.indexOf("proof.passed,true")<delivery.indexOf("tooling/release/package-release.mjs"));
        assert.ok(delivery.includes('qualification.checks.map(c=>c.name),qualificationChecks'));
    }
    const criteria=fs.readFileSync(path.join(root,'tooling/release/core-assets.mjs'),'utf8');
    assert.ok(criteria.includes("['backup-safety','repository-and-delivery','core-consumers','mcp-unit','mcp-integration','story-profile','specs-and-local-docs']"));
    const publisher=parse(fs.readFileSync(path.join(root,'.github/workflows/core-publish.yml'),'utf8'));
    assert.ok(!Object.values(publisher.jobs).flatMap(job=>job.steps||[]).some(step=>invokesAuthoredNodeScript(step.run,packageScript)));
});
