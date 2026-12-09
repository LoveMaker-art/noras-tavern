import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { anchors, withoutFences } from './markdown.mjs';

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
    if (!files.length) return ['No capability specifications found under specs/product/.'];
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
    if (!snapshot.files.has('specs/product/migration-map.json')) return [...errors, 'Missing product migration map.'];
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

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const root = process.cwd();
    const result = spawnSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { cwd: root, encoding: 'utf8', env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } });
    if (result.status !== 0) throw new Error(result.stderr);
    const files = new Set(result.stdout.split('\0').filter(Boolean));
    const read = name => fs.readFileSync(path.join(root, name), 'utf8');
    const errors = validateRepositoryPolicy({ files, read });
    const localSpecs = path.join(root, 'specs');
    if (fs.existsSync(localSpecs)) {
        for (const name of fs.readdirSync(localSpecs, { recursive: true })) {
            const relative = path.posix.join('specs', name.split(path.sep).join('/'));
            if (fs.statSync(path.join(root, relative)).isFile()) files.add(relative);
        }
    } else if (process.argv.includes('--if-present') && !errors.length) {
        process.stdout.write('Public source identities valid; local governance is not installed.\n');
        process.exit(0);
    }
    errors.push(...validateProductSpecs({ files, read }));
    if (errors.length) { process.stderr.write(errors.join('\n') + '\n'); process.exitCode = 1; }
    else process.stdout.write(`Product specifications valid: ${[...files].filter(name => /^specs\/product\/.+\/spec\.md$/.test(name)).length} capabilities.\n`);
}
