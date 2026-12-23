import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkLinks, git } from '../../.githooks/check-staged.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));

const SKIPPED_DOC_PREFIXES = ['docs/adr/', 'docs/history/', 'docs/product/history/'];
const SKIPPED_DOC_SEGMENTS = ['/fixtures/', '/resources/'];
const LOCAL_SCRIPT_EXT_RE = /\.(?:mjs|cjs|js|py|sh|ps1|ts)$/;

function isSkippedForCommandChecks(relPath) {
    if (SKIPPED_DOC_PREFIXES.some(prefix => relPath.startsWith(prefix))) return true;
    if (relPath.startsWith('fixtures/') || relPath.startsWith('resources/')) return true;
    return SKIPPED_DOC_SEGMENTS.some(seg => relPath.includes(seg));
}

function isIgnorableCommandTarget(raw) {
    if (!raw) return true;
    if (
        raw.startsWith('-')
        || raw.startsWith('$')
        || raw.startsWith('/')
        || raw.startsWith('~')
        || raw.startsWith('<')
        || raw.startsWith('%')
        || /^https?:\/\//i.test(raw)
        || /^[A-Za-z]:[\\/]/.test(raw)
        || raw.includes('$')
        || raw.includes('<')
        || raw.includes('>')
        || raw.includes('*')
        || raw.includes('{')
        || raw.includes('}')
    ) {
        return true;
    }
    return false;
}

function stripSurroundingQuotes(token) {
    if ((token.startsWith('"') && token.endsWith('"')) || (token.startsWith("'") && token.endsWith("'"))) {
        return token.slice(1, -1);
    }
    return token;
}

function tokenizeShellLine(line) {
    const tokens = [];
    let current = '';
    let quote = null;
    for (let i = 0; i < line.length; i += 1) {
        const ch = line[i];
        if (quote) {
            if (ch === quote) quote = null;
            else current += ch;
            continue;
        }
        if (ch === '"' || ch === "'") {
            quote = ch;
            continue;
        }
        if (ch === '#' && !current) break;
        if (/\s/.test(ch)) {
            if (current) { tokens.push(current); current = ''; }
            continue;
        }
        if (ch === '&' && line[i + 1] === '&') {
            if (current) { tokens.push(current); current = ''; }
            tokens.push('&&');
            i += 1;
            continue;
        }
        if (ch === ';' || ch === '|') {
            if (current) { tokens.push(current); current = ''; }
            tokens.push(ch);
            continue;
        }
        current += ch;
    }
    if (current) tokens.push(current);
    return tokens;
}

function splitShellSegments(tokens) {
    const segments = [];
    let current = [];
    for (const tok of tokens) {
        if (tok === '&&' || tok === ';' || tok === '|') {
            if (current.length) segments.push(current);
            current = [];
        } else {
            current.push(tok);
        }
    }
    if (current.length) segments.push(current);
    return segments;
}

function extractCommandTargetsFromLine(rawLine) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) return [];
    const targets = [];

    for (const seg of splitShellSegments(tokenizeShellLine(trimmed))) {
        let idx = 0;
        while (idx < seg.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(seg[idx])) idx += 1;
        if (idx >= seg.length) continue;

        const cmd = seg[idx];
        const args = seg.slice(idx + 1);

        if (cmd === 'npm' || cmd === 'npm.cmd') {
            const prefixIdx = args.indexOf('--prefix');
            if (prefixIdx >= 0 && args[prefixIdx + 1]) {
                const target = stripSurroundingQuotes(args[prefixIdx + 1]);
                if (!isIgnorableCommandTarget(target)) targets.push({ target, kind: 'dir' });
            }
            continue;
        }

        if (cmd === 'cd') {
            if (args[0]) {
                const target = stripSurroundingQuotes(args[0]);
                if (!isIgnorableCommandTarget(target)) targets.push({ target, kind: 'dir' });
            }
            continue;
        }

        if (cmd === 'node') {
            let sawTestFlag = false;
            let skipNext = false;
            let consumedScript = false;
            for (const arg of args) {
                if (skipNext) { skipNext = false; continue; }
                if (arg === '--test') { sawTestFlag = true; continue; }
                if (arg === '-e' || arg === '--eval' || arg === '-p' || arg === '--print' || arg === '-r' || arg === '--require' || arg === '--import') {
                    skipNext = true;
                    continue;
                }
                if (arg.startsWith('-')) continue;
                const target = stripSurroundingQuotes(arg);
                if (!isIgnorableCommandTarget(target) && (target.includes('/') || LOCAL_SCRIPT_EXT_RE.test(target))) {
                    targets.push({ target, kind: 'file' });
                }
                if (!sawTestFlag) { consumedScript = true; break; }
            }
            if (consumedScript) continue;
            continue;
        }

        if (/^python(?:3(?:\.\d+)?)?$/.test(cmd)) {
            let skipNext = false;
            for (const arg of args) {
                if (skipNext) { skipNext = false; continue; }
                if (arg === '-c' || arg === '-m') {
                    // -c runs inline code; -m runs module name (not file path)
                    break;
                }
                if (arg === '-W' || arg === '-X') { skipNext = true; continue; }
                if (arg.startsWith('-')) continue;
                const target = stripSurroundingQuotes(arg);
                if (!isIgnorableCommandTarget(target) && (target.includes('/') || LOCAL_SCRIPT_EXT_RE.test(target))) {
                    targets.push({ target, kind: 'file' });
                }
                break;
            }
            continue;
        }

        if (cmd === 'sh') {
            for (const arg of args) {
                if (arg === '-c' || arg === '-s') break;
                if (arg.startsWith('-')) continue;
                const target = stripSurroundingQuotes(arg);
                if (!isIgnorableCommandTarget(target) && (target.includes('/') || LOCAL_SCRIPT_EXT_RE.test(target))) {
                    targets.push({ target, kind: 'file' });
                }
                break;
            }
        }
    }

    return targets;
}

function candidateBaseDirs(repoRoot, docRelPath) {
    const dirs = [repoRoot];
    let current = path.resolve(repoRoot, path.dirname(docRelPath));
    const resolvedRoot = path.resolve(repoRoot);
    while (current.startsWith(resolvedRoot)) {
        if (!dirs.includes(current)) dirs.push(current);
        if (current === resolvedRoot) break;
        const parent = path.dirname(current);
        if (parent === current) break;
        current = parent;
    }
    return dirs;
}

function resolveLocalCommandTarget(repoRoot, docRelPath, target) {
    const normalized = target.replace(/\\/g, '/');
    const bases = candidateBaseDirs(repoRoot, docRelPath);
    for (const base of bases) {
        // Only check intermediate ancestors that are repoRoot, doc's own dir, or a skill/package root
        const isRootOrDocDir = base === path.resolve(repoRoot) || base === path.resolve(repoRoot, path.dirname(docRelPath));
        const isPackageOrSkillRoot = fs.existsSync(path.join(base, 'SKILL.md')) || fs.existsSync(path.join(base, 'package.json'));
        if (!isRootOrDocDir && !isPackageOrSkillRoot) continue;
        const candidate = path.resolve(base, normalized);
        if (candidate.startsWith(path.resolve(repoRoot)) && fs.existsSync(candidate)) {
            return candidate;
        }
    }
    return null;
}

export function findDeadCodeBlockCommands(snapshot, markdownFiles, repoRoot = root) {
    const errors = [];
    for (const md of [...markdownFiles].sort()) {
        if (isSkippedForCommandChecks(md)) continue;
        const lines = snapshot.read(md).split(/\r?\n/);
        let fence = null;
        for (let i = 0; i < lines.length; i += 1) {
            const line = lines[i];
            const fenceMatch = line.match(/^\s{0,3}(`{3,}|~{3,})/);
            if (fenceMatch) {
                if (!fence) fence = fenceMatch[1][0];
                else if (fenceMatch[1][0] === fence) fence = null;
                continue;
            }
            if (!fence) continue;
            for (const { target } of extractCommandTargetsFromLine(line)) {
                if (!resolveLocalCommandTarget(repoRoot, md, target)) {
                    errors.push(`${md}:${i + 1}: missing local command path ${target}`);
                }
            }
        }
    }
    return errors;
}

export function parseManagedDisabledSkills(pythonSource) {
    const startMatch = pythonSource.match(/MANAGED_DISABLED_SKILLS\s*=\s*\(/);
    assert.ok(startMatch, 'MANAGED_DISABLED_SKILLS tuple not found in hermes_context_hygiene.py');
    const rest = pythonSource.slice(startMatch.index + startMatch[0].length);
    const lines = rest.split(/\r?\n/);
    const items = [];
    for (const rawLine of lines) {
        const noComment = rawLine.replace(/#.*$/, '');
        const closeIdx = noComment.indexOf(')');
        const chunk = closeIdx >= 0 ? noComment.slice(0, closeIdx) : noComment;
        for (const strMatch of chunk.matchAll(/["']([^"']+)["']/g)) {
            items.push(strMatch[1]);
        }
        if (closeIdx >= 0) break;
    }
    return items;
}

export function discoverActiveSkillNames(repoRoot = root) {
    const skillsRoot = path.join(repoRoot, 'nora/skills');
    const names = new Set();
    const visit = (dir) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) {
                visit(full);
            } else if (entry.isFile() && entry.name === 'SKILL.md') {
                const text = fs.readFileSync(full, 'utf8');
                const fm = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
                if (!fm) continue;
                const nameMatch = fm[1].match(/^name:\s*["']?([^"'\r\n]+?)["']?\s*$/m);
                if (nameMatch) names.add(nameMatch[1].trim());
            }
        }
    };
    visit(skillsRoot);
    return names;
}

export function findDisabledSkillReferences(agentsText, disabledSkills) {
    const hits = [];
    for (const skill of disabledSkills) {
        const escaped = skill.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const re = new RegExp(`(?<![A-Za-z0-9_-])${escaped}(?![A-Za-z0-9_-])`);
        if (re.test(agentsText)) hits.push(skill);
    }
    return hits;
}

function buildRepoSnapshot() {
    const files = new Set(
        git(root, ['ls-files', '--cached', '--others', '--exclude-standard', '-z'])
            .toString()
            .split('\0')
            .filter(name => name && fs.existsSync(path.join(root, name))),
    );
    const cache = new Map();
    return {
        files,
        read(name) {
            if (!cache.has(name)) cache.set(name, fs.readFileSync(path.join(root, name), 'utf8'));
            return cache.get(name);
        },
    };
}

test('all tracked markdown files resolve relative links and anchors dynamically (zero hardcoded file lists)', () => {
    const snapshot = buildRepoSnapshot();
    const markdown = new Set([...snapshot.files].filter(name => name.endsWith('.md')));
    assert.ok(markdown.size > 0, 'Expected tracked markdown files in repository');
    assert.deepEqual(checkLinks(snapshot, markdown), []);

    // Negative probe: synthetic broken link and broken anchor are caught
    const brokenFiles = new Map([
        ['README.md', '# Home\n[Missing](docs/does-not-exist.md)\n[BadAnchor](docs/real.md#missing)\n'],
        ['docs/real.md', '# Real\n'],
    ]);
    const brokenSnapshot = { files: new Set(brokenFiles.keys()), read: name => brokenFiles.get(name) };
    const linkErrors = checkLinks(brokenSnapshot, new Set(['README.md'])).join('\n');
    assert.match(linkErrors, /missing staged target docs\/does-not-exist\.md/);
    assert.match(linkErrors, /missing staged anchor docs\/real\.md#missing/);
});

test('living public documentation code blocks reference only existing local repository paths', () => {
    const snapshot = buildRepoSnapshot();
    const markdown = new Set([...snapshot.files].filter(name => name.endsWith('.md')));
    assert.deepEqual(findDeadCodeBlockCommands(snapshot, markdown, root), []);

    // Positive & negative probes: dead commands caught; placeholders, env vars, absolute paths & archive dirs skipped
    const synthetic = new Map([
        ['CONTRIBUTING.md', [
            '```sh',
            'npm --prefix nora-mcp ci',
            'npm --prefix app/engine/sillytavern ci',
            'node tooling/nonexistent-script.mjs',
            'python3 scripts/missing-helper.py',
            'sh scripts/missing.sh',
            'cd deleted-dir/sub',
            'node scripts/<placeholder>.js',
            'python "$TAVERN_PYTHON" -B "$HERMES_HOME/scripts/nora-instance.py" status',
            'cd /opt/data',
            '```',
        ].join('\n')],
        ['docs/adr/9999-historical.md', '```sh\nnpm --prefix app/engine/sillytavern ci\n```\n'],
        ['docs/history/old.md', '```sh\nnode deleted/old.mjs\n```\n'],
        ['nora/skills/creative/nora-cardforge/fixtures/sample.md', '```sh\nnode nonexistent/fixture.js\n```\n'],
    ]);
    const syntheticSnap = { files: new Set(synthetic.keys()), read: name => synthetic.get(name) };
    const found = findDeadCodeBlockCommands(syntheticSnap, new Set(synthetic.keys()), root);
    assert.equal(found.length, 5, `Expected exactly 5 dead local commands, got: ${found.join('; ')}`);
    const joined = found.join('\n');
    assert.match(joined, /app\/engine\/sillytavern/);
    assert.match(joined, /tooling\/nonexistent-script\.mjs/);
    assert.match(joined, /scripts\/missing-helper\.py/);
    assert.match(joined, /scripts\/missing\.sh/);
    assert.match(joined, /deleted-dir\/sub/);
    assert.doesNotMatch(joined, /docs\/adr\/9999-historical\.md/);
    assert.doesNotMatch(joined, /docs\/history\/old\.md/);
    assert.doesNotMatch(joined, /fixtures\/sample\.md/);
});

test('nora/AGENTS.md references only active skills and zero MANAGED_DISABLED_SKILLS from hermes_context_hygiene.py', () => {
    const hygieneSource = fs.readFileSync(path.join(root, 'deployment/shared/hermes_context_hygiene.py'), 'utf8');
    const disabledSkills = parseManagedDisabledSkills(hygieneSource);
    const activeSkills = discoverActiveSkillNames(root);
    const agentsText = fs.readFileSync(path.join(root, 'nora/AGENTS.md'), 'utf8');

    assert.ok(disabledSkills.length >= 40, `Expected MANAGED_DISABLED_SKILLS to parse cleanly, got ${disabledSkills.length}`);
    assert.ok(activeSkills.size > 0, 'Expected active skills under nora/skills/');

    // Active skills must never collide with MANAGED_DISABLED_SKILLS
    const collisions = [...activeSkills].filter(skill => disabledSkills.includes(skill));
    assert.deepEqual(collisions, [], `Active skills collide with MANAGED_DISABLED_SKILLS: ${collisions.join(', ')}`);

    // nora/AGENTS.md must never reference any disabled skill
    assert.deepEqual(findDisabledSkillReferences(agentsText, disabledSkills), []);

    // nora/AGENTS.md relies on Hermes <available_skills> rather than duplicating the roster;
    // any explicitly routed skill bullet (if present) must exist in active nora/skills/.
    const routedSkills = [...agentsText.matchAll(/^- `([^`]+)`：/gm)].map(m => m[1]);
    for (const routed of routedSkills) {
        assert.ok(activeSkills.has(routed), `nora/AGENTS.md routes to missing active skill: ${routed}`);
    }

    // Negative & positive probes
    const sampleDisabled = disabledSkills[0];
    assert.deepEqual(
        findDisabledSkillReferences(`严禁默认调 \`${sampleDisabled}\` 或 model-provider-config`, disabledSkills).sort(),
        [...new Set([sampleDisabled, 'model-provider-config'])].sort(),
    );
    assert.deepEqual(
        findDisabledSkillReferences('请使用 `nora-model-config` 和 `tavern` 处理。', disabledSkills),
        [],
    );
});
