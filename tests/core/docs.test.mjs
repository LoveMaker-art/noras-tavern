import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkLinks, git } from '../../.githooks/check-staged.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const current = [
    'README.md', 'README.en.md', 'CONTRIBUTING.md', 'AGENTS.md', 'CONTEXT.md',
    'specs/README.md', 'specs/mission.md', 'specs/tech.md', 'specs/roadmap.md',
    'specs/product/README.md',
    'docs/README.md', 'docs/REPOSITORY.md', 'docs/core-maintenance.md',
    'docs/release-process.md', 'docs/architecture/README.md',
    'docs/architecture/world-resources.md',
    'docs/operations/install-core.md', 'docs/operations/maintain-core.md',
    'docs/operations/source-tavern.md', 'docs/operations/diagnostics.md',
    'docs/operations/chat-backups.md',
    'docs/product/README.md', 'docs/product/nora.md', 'docs/product/tavern.md',
    'docs/update-nora-tavern.md',
    'nora/README.md', 'deployment/README.md', 'nora-mcp/README.md',
    'story-profile/README.md',
];
const publicEntries = new Set([
    'README.md', 'README.en.md', 'docs/README.md', 'CONTRIBUTING.md',
]);

test('current core documentation resolves local files and anchors and offers no retired desktop entry', () => {
    const files = new Set(git(root, [
        'ls-files', '--cached', '--others', '--exclude-standard', '-z',
    ]).toString().split('\0').filter(name => name && fs.existsSync(path.join(root, name))));
    const content = new Map();
    const snapshot = {
        files,
        read(name) {
            if (!content.has(name)) content.set(name, fs.readFileSync(path.join(root, name), 'utf8'));
            return content.get(name);
        },
    };
    for (const file of current) {
        assert.ok(files.has(file), file + ' must be present in the repository documentation snapshot.');
        if (publicEntries.has(file)) {
            assert.doesNotMatch(snapshot.read(file), /下载启动器|打开启动器|launcher\/desktop|launcher\/README/);
        }
    }
    const markdown = new Set([...files].filter(name => name.endsWith('.md')));
    assert.deepEqual(checkLinks(snapshot, markdown), []);
});
