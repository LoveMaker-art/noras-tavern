import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const sourceRoot = fileURLToPath(new URL('../../', import.meta.url));

export const BACKUP_SAFETY_TEST_ARGS = [
    '--test',
    'tests/st-wave2a-hardening.test.mjs',
    'tests/st-wave2b-runtime.test.mjs',
    'tests/st-stage1-overhaul-contract.test.mjs',
];

export function verifyBackupSafety({ root = sourceRoot, run = spawnSync } = {}) {
    const mcp = path.join(root, 'nora-mcp');
    for (const invocation of [
        { cwd: mcp, args: ['node_modules/typescript/bin/tsc', '-p', 'tsconfig.json'] },
        { cwd: mcp, args: BACKUP_SAFETY_TEST_ARGS },
    ]) {
        const result = run(process.execPath, invocation.args, { cwd: invocation.cwd, stdio: 'inherit', timeout: invocation.timeout ?? 240000,
            killSignal: 'SIGKILL',
            env: { ...process.env } });
        if (result.error) throw result.error;
        if (result.status !== 0) throw new Error(`Backup safety gate failed: ${result.signal || result.status}`);
    }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    try { verifyBackupSafety(); } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    }
}
