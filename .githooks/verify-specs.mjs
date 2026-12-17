import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { anchors, links, resolveLink, withoutFences } from './markdown.mjs';

export function validateRepositoryPolicy(snapshot) {
    if (!snapshot.files.has('.githooks/policy.json')) return [];
    let policy;
    try { policy = JSON.parse(snapshot.read('.githooks/policy.json')); }
    catch (error) { return [`Invalid repository policy: ${error.message}`]; }
    if (typeof policy.localGovernance !== 'boolean' || !Array.isArray(policy.localOnlyPaths) || !Array.isArray(policy.frozenSources)) return ['Repository policy requires localGovernance, localOnlyPaths and frozenSources.'];
    const errors = [];
    for (const prefix of policy.localOnlyPaths) {
        if (typeof prefix !== 'string' || !prefix || path.isAbsolute(prefix) || prefix.split('/').includes('..')) {
            errors.push('Repository policy contains an invalid local-only path.');
            continue;
        }
        if (!policy.localGovernance) continue;
        for (const name of snapshot.files) {
            if (name === prefix || (prefix.endsWith('/') && name.startsWith(prefix))) errors.push(`Local governance: ${name} must stay on this machine; use git rm --cached -- ${name} to preserve the local file, then add its root path to .git/info/exclude.`);
        }
    }
    for (const source of policy.frozenSources) {
        if (!source || typeof source.archivedPath !== 'string' || !/^[a-f0-9]{64}$/.test(source.sha256 || '')) { errors.push('Repository policy has an invalid frozen-source identity.'); continue; }
        if (!snapshot.files.has(source.archivedPath)) { errors.push(`Missing preserved source ${source.archivedPath}`); continue; }
        const actual = crypto.createHash('sha256').update(snapshot.read(source.archivedPath)).digest('hex');
        if (actual !== source.sha256) errors.push(`Preserved source changed: ${source.archivedPath}`);
    }
    return errors;
}

export function validateProductSpecs(snapshot) {
    const errors = [];
    const files = [...snapshot.files].filter(name => /^specs\/product\/.+\/spec\.md$/.test(name));
    const identifiers = new Map();
    for (const file of files) {
        const text = snapshot.read(file);
        if (!/^## Purpose\s*$/m.test(text) || !/^## Requirements\s*$/m.test(text)) errors.push(`${file}: expected Purpose and Requirements sections.`);
        const requirements = [...text.matchAll(/^### Requirement: (.+)\s*$/gm)];
        if (!requirements.length) errors.push(`${file}: no structured requirements.`);
        const names = new Set();
        for (const [index, match] of requirements.entries()) {
            const identifier = match[1].match(/^([A-Z]+-[A-Z0-9-]+)\b/)?.[1];
            if (identifier && identifiers.has(identifier)) errors.push(`${file}: duplicate global requirement ID ${identifier}, already in ${identifiers.get(identifier)}`);
            if (identifier) identifiers.set(identifier, file);
            if (names.has(match[1].trim())) errors.push(`${file}: duplicate requirement ${match[1].trim()}`);
            names.add(match[1].trim());
            const body = text.slice(match.index + match[0].length, requirements[index + 1]?.index ?? text.length);
            const scenario = body.search(/^#### Scenario: /m);
            const description = (scenario < 0 ? body : body.slice(0, scenario)).trim();
            if (!/\b(?:SHALL|MUST|SHOULD|MAY)\b/.test(description)) errors.push(`${file}: ${match[1]} lacks a normative keyword.`);
            if (description.length > 500) errors.push(`${file}: ${match[1]} description exceeds 500 characters; split the behavior without dropping its constraints.`);
            if (scenario < 0) errors.push(`${file}: ${match[1]} has no Scenario.`);
            else {
                for (const part of body.slice(scenario).split(/^#### Scenario: /m).slice(1)) {
                    if (!/\bWHEN\b/.test(part) || !/\bTHEN\b/.test(part)) errors.push(`${file}: ${match[1]} scenario needs WHEN and THEN.`);
                }
            }
        }
    }
    if (!snapshot.files.has('specs/product/migration-map.json')) return errors;
    let map;
    try { map = JSON.parse(snapshot.read('specs/product/migration-map.json')); }
    catch (error) { return [...errors, `Invalid product migration map: ${error.message}`]; }
    if (!Array.isArray(map.sources) || !map.sources.length) return [...errors, 'Product migration map requires nonempty sources.'];
    const sourceNames = new Set();
    const targetErrors = target => {
        const [destination, fragment] = String(target || '').split('#');
        if (!destination || !snapshot.files.has(destination)) return [`Missing migration destination: ${target}`];
        if (fragment && destination.endsWith('.md') && !anchors(snapshot.read(destination)).has(decodeURIComponent(fragment))) return [`Missing migration anchor: ${target}`];
        return [];
    };
    for (const source of map.sources) {
        if (!source || typeof source.path !== 'string' || typeof source.archivedPath !== 'string' || !/^[a-f0-9]{64}$/.test(source.sha256 || '') || !Array.isArray(source.sections) || !source.sections.length) {
            errors.push('Product migration source lacks path, preserved identity or section mapping.');
            continue;
        }
        if (sourceNames.has(source.path)) errors.push(`Duplicate migration source: ${source.path}`);
        sourceNames.add(source.path);
        if (!snapshot.files.has(source.archivedPath)) { errors.push(`Missing preserved source ${source.archivedPath}`); continue; }
        const actual = crypto.createHash('sha256').update(snapshot.read(source.archivedPath)).digest('hex');
        if (actual !== source.sha256) errors.push(`Preserved source changed: ${source.archivedPath}`);
        const visibleSource = withoutFences(snapshot.read(source.archivedPath));
        const sourceHeadings = [...visibleSource.matchAll(/^## (.+)$/gm)].map(match => ({
            title: match[1].trim(), line: visibleSource.slice(0, match.index).split('\n').length,
        }));
        for (const heading of sourceHeadings) {
            if (!source.sections.some(section => section.sourceHeading === heading.title && section.sourceStartLine === heading.line)) errors.push(`Unmapped source chapter: ${source.path}:${heading.line} ${heading.title}`);
        }
        for (const section of source.sections || []) {
            errors.push(...targetErrors(section.target));
        }
        for (const target of Object.values(source.anchorTargets || {})) errors.push(...targetErrors(target));
    }
    return errors;
}

function unquoteYamlScalar(raw) {
    const trimmed = String(raw || '').trim();
    if (!trimmed) return '';
    if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
        return trimmed.slice(1, -1).trim();
    }
    return trimmed.replace(/\s+#.*$/, '').trim();
}

export function parseFrontmatterCodePaths(text) {
    const clean = String(text || '').replace(/^\uFEFF/, '');
    const match = clean.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
    if (!match) return null;
    const lines = match[1].split(/\r?\n/);
    const paths = [];
    let inCode = false;
    let codeIndent = -1;
    for (const rawLine of lines) {
        if (!rawLine.trim() || /^\s*#/.test(rawLine)) continue;
        const indent = rawLine.match(/^ */)[0].length;
        const trimmed = rawLine.slice(indent);
        if (inCode && indent <= codeIndent && !trimmed.startsWith('-')) {
            inCode = false;
            codeIndent = -1;
        }
        if (!inCode) {
            const keyMatch = trimmed.match(/^code\s*:(.*)$/);
            if (!keyMatch) continue;
            const inline = keyMatch[1].trim();
            if (inline.startsWith('[') && inline.endsWith(']')) {
                const body = inline.slice(1, -1).trim();
                if (body) {
                    for (const part of body.split(',')) {
                        const val = unquoteYamlScalar(part);
                        if (val) paths.push(val);
                    }
                }
                continue;
            }
            if (inline && !inline.startsWith('#')) {
                const val = unquoteYamlScalar(inline);
                if (val) paths.push(val);
                continue;
            }
            inCode = true;
            codeIndent = indent;
            continue;
        }
        const itemMatch = trimmed.match(/^-\s+(.+)$/);
        if (itemMatch) {
            const val = unquoteYamlScalar(itemMatch[1]);
            if (val) paths.push(val);
        }
    }
    return paths;
}

export function validateProductCodePaths(snapshot, { root } = {}) {
    const errors = [];
    const productDocs = [...snapshot.files].filter(name => /^product\/[^/]+\.md$/.test(name)).sort();
    for (const file of productDocs) {
        const codePaths = parseFrontmatterCodePaths(snapshot.read(file));
        if (codePaths === null) continue;
        for (const entry of codePaths) {
            const normalized = entry.replace(/\\/g, '/');
            if (!normalized || path.posix.isAbsolute(normalized) || normalized.split('/').includes('..')) {
                errors.push(`${file}: invalid code path ${entry}`);
                continue;
            }
            const isDirPrefix = normalized.endsWith('/');
            if (root) {
                const target = path.join(root, normalized);
                if (!fs.existsSync(target)) {
                    errors.push(`${file}: missing code path ${entry}`);
                    continue;
                }
                const stat = fs.statSync(target);
                if (isDirPrefix && !stat.isDirectory()) {
                    errors.push(`${file}: code path ${entry} is not a directory`);
                }
            } else if (isDirPrefix) {
                if (![...snapshot.files].some(name => name.startsWith(normalized))) {
                    errors.push(`${file}: missing code path ${entry}`);
                }
            } else {
                const prefix = normalized + '/';
                const exists = snapshot.files.has(normalized) || [...snapshot.files].some(name => name.startsWith(prefix));
                if (!exists) errors.push(`${file}: missing code path ${entry}`);
            }
        }
    }
    return errors;
}

export function validateLocalGovernanceLinks(snapshot, localMarkdownFiles, { root } = {}) {
    const errors = [];
    const cachedAnchors = new Map();
    const sources = [...localMarkdownFiles].filter(name => name.endsWith('.md')).sort();
    for (const source of sources) {
        for (const link of links(snapshot.read(source))) {
            let resolved;
            try { resolved = resolveLink(source, link.target); }
            catch { errors.push(`${source}:${link.line}: invalid encoded link ${link.target}`); continue; }
            if (!resolved) continue;
            const { destination, fragment } = resolved;
            if (destination.startsWith('../')) {
                errors.push(`${source}:${link.line}: link escapes repository root ${link.target}`);
                continue;
            }
            const prefix = destination.replace(/\/$/, '') + '/';
            const existsInSnapshot = destination === '.' || snapshot.files.has(destination) || [...snapshot.files].some(name => name.startsWith(prefix));
            const existsOnDisk = Boolean(root && fs.existsSync(path.join(root, destination)));
            if (!existsInSnapshot && !existsOnDisk) {
                errors.push(`${source}:${link.line}: missing target ${link.target}`);
                continue;
            }
            if (fragment && destination.endsWith('.md')) {
                if (!cachedAnchors.has(destination)) {
                    const targetText = snapshot.files.has(destination)
                        ? snapshot.read(destination)
                        : fs.readFileSync(path.join(root, destination), 'utf8');
                    cachedAnchors.set(destination, anchors(targetText));
                }
                if (!cachedAnchors.get(destination).has(fragment)) {
                    errors.push(`${source}:${link.line}: missing anchor ${link.target}`);
                }
            }
        }
    }
    return errors;
}

export function discoverLocalGovernanceFiles(root) {
    const found = new Set();
    for (const topFile of ['AGENTS.md', 'CONTEXT.md']) {
        const full = path.join(root, topFile);
        if (fs.existsSync(full) && fs.statSync(full).isFile()) found.add(topFile);
    }
    for (const dir of ['product', 'specs', 'specs/templates']) {
        const fullDir = path.join(root, dir);
        if (!fs.existsSync(fullDir) || !fs.statSync(fullDir).isDirectory()) continue;
        for (const entry of fs.readdirSync(fullDir, { withFileTypes: true })) {
            if (entry.isFile() && entry.name.endsWith('.md')) {
                found.add(`${dir}/${entry.name}`);
            }
        }
    }
    return found;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const argv = process.argv.slice(2);
    const ifPresent = argv.includes('--if-present');
    const rootFlagIndex = argv.indexOf('--root');
    const root = rootFlagIndex >= 0 && argv[rootFlagIndex + 1] ? path.resolve(argv[rootFlagIndex + 1]) : process.cwd();

    const result = spawnSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], {
        cwd: root,
        encoding: 'utf8',
        env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
    });
    if (result.status !== 0) throw new Error(result.stderr);
    const trackedFiles = new Set(
        result.stdout.split('\0').filter(name => name && fs.existsSync(path.join(root, name))),
    );
    const read = name => fs.readFileSync(path.join(root, name), 'utf8');

    const errors = validateRepositoryPolicy({ files: trackedFiles, read });
    const localDocs = discoverLocalGovernanceFiles(root);

    const legacySpecsProduct = new Set();
    const specsProductDir = path.join(root, 'specs/product');
    if (fs.existsSync(specsProductDir) && fs.statSync(specsProductDir).isDirectory()) {
        for (const name of fs.readdirSync(specsProductDir, { recursive: true })) {
            const relative = path.posix.join('specs/product', name.split(path.sep).join('/'));
            if (fs.statSync(path.join(root, relative)).isFile()) legacySpecsProduct.add(relative);
        }
    }

    const hasLocalGovernance = localDocs.size > 0 || legacySpecsProduct.size > 0;
    if (!hasLocalGovernance) {
        if (errors.length) {
            process.stderr.write(errors.join('\n') + '\n');
            process.exitCode = 1;
        } else if (ifPresent) {
            process.stdout.write('Public source identities valid; local governance is not installed.\n');
        } else {
            process.stderr.write('Local governance files not found (pass --if-present in a public clone).\n');
            process.exitCode = 1;
        }
    } else {
        const allFiles = new Set([...trackedFiles, ...localDocs, ...legacySpecsProduct]);
        const combined = { files: allFiles, read };
        errors.push(...validateLocalGovernanceLinks(combined, localDocs, { root }));
        errors.push(...validateProductCodePaths(combined, { root }));
        if (legacySpecsProduct.size > 0) {
            errors.push(...validateProductSpecs(combined));
        }
        if (errors.length) {
            process.stderr.write(errors.join('\n') + '\n');
            process.exitCode = 1;
        } else {
            const productCount = [...localDocs].filter(name => /^product\/[^/]+\.md$/.test(name)).length;
            process.stdout.write(`Local governance and specifications valid: ${localDocs.size} local docs (${productCount} product docs).\n`);
        }
    }
}
