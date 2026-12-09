import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { validateProductSpecs, validateRepositoryPolicy } from './verify-specs.mjs';
import { anchors, links, resolveLink } from './markdown.mjs';

export function git(cwd, args, input) {
    const result = spawnSync('git', args, {
        cwd, input, encoding: null, maxBuffer: 64 * 1024 * 1024,
        env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
    });
    if (result.error || result.status !== 0) {
        throw new Error(`git ${args[0]} failed: ${result.error?.message || result.stderr?.toString().trim()}`);
    }
    return result.stdout;
}

export function readIndex(cwd) {
    const entries = git(cwd, ['ls-files', '--stage', '-z']).toString().split('\0').filter(Boolean);
    const objects = new Map();
    for (const entry of entries) {
        const match = entry.match(/^(\d+) ([a-f0-9]+) (\d)\t([\s\S]+)$/);
        if (!match || match[3] !== '0') throw new Error('Resolve unmerged index entries before committing.');
        objects.set(match[4], { mode: match[1], oid: match[2] });
    }
    const textPaths = [...objects.keys()].filter(name => /\.(?:md|json|txt|mjs)$/.test(name));
    const oids = [...new Set(textPaths.map(name => objects.get(name).oid))];
    const batch = oids.length ? git(cwd, ['cat-file', '--batch'], oids.join('\n') + '\n') : Buffer.alloc(0);
    const content = new Map();
    let offset = 0;
    for (const oid of oids) {
        const end = batch.indexOf(10, offset);
        if (end < 0) throw new Error('Incomplete Git object response.');
        const header = batch.subarray(offset, end).toString().split(' ');
        const size = Number(header[2]);
        if (header[0] !== oid || header[1] !== 'blob' || !Number.isSafeInteger(size)) throw new Error('Unexpected Git object response.');
        content.set(oid, batch.subarray(end + 1, end + 1 + size).toString());
        offset = end + 1 + size + 1;
    }
    return {
        files: new Set(objects.keys()),
        read(name) {
            const entry = objects.get(name);
            if (!entry || !content.has(entry.oid)) throw new Error(`Missing staged text: ${name}`);
            return content.get(entry.oid);
        },
    };
}

export function checkLinks(snapshot, changed) {
    const errors = [];
    const cachedAnchors = new Map();
    const markdown = [...snapshot.files].filter(name => name.endsWith('.md'));
    for (const source of markdown) {
        for (const link of links(snapshot.read(source))) {
            let resolved;
            try { resolved = resolveLink(source, link.target); }
            catch { errors.push(`${source}:${link.line}: invalid encoded link ${link.target}`); continue; }
            if (!resolved) continue;
            const { destination, fragment } = resolved;
            const prefix = destination.replace(/\/$/, '') + '/';
            const affected = changed.has(destination) || [...changed].some(name => name.startsWith(prefix));
            if (!changed.has(source) && !affected) continue;
            const exists = destination === '.' || snapshot.files.has(destination) || [...snapshot.files].some(name => name.startsWith(prefix));
            if (!exists || destination.startsWith('../')) {
                errors.push(`${source}:${link.line}: missing staged target ${link.target}`);
            } else if (fragment && destination.endsWith('.md')) {
                if (!cachedAnchors.has(destination)) cachedAnchors.set(destination, anchors(snapshot.read(destination)));
                if (!cachedAnchors.get(destination).has(fragment)) errors.push(`${source}:${link.line}: missing staged anchor ${link.target}`);
            }
        }
    }
    return errors;
}

export function checkStaged(cwd = process.cwd()) {
    const changed = new Set(git(cwd, ['diff', '--cached', '--name-only', '--no-renames', '-z']).toString().split('\0').filter(Boolean));
    if (!changed.size) return [];
    const snapshot = readIndex(cwd);
    const errors = [];
    if (snapshot.files.has('AGENTS.md') && changed.has('AGENTS.md')) {
        const count = snapshot.read('AGENTS.md').replace(/\n$/, '').split('\n').length;
        if (count > 300) errors.push(`AGENTS.md: ${count} staged lines exceeds 300.`);
    }
    for (const name of changed) {
        if (!snapshot.files.has(name)) continue;
        if ((name.startsWith('specs/') && name.endsWith('.json')) || name === '.githooks/policy.json') {
            try { JSON.parse(snapshot.read(name)); }
            catch (error) { errors.push(`${name}: invalid staged JSON: ${error.message}`); }
        }
        if (name.startsWith('.githooks/') && name.endsWith('.mjs')) {
            const result = spawnSync(process.execPath, ['--input-type=module', '--check'], { input: snapshot.read(name), encoding: 'utf8' });
            if (result.status !== 0 || result.error) errors.push(`${name}: invalid staged JavaScript: ${result.stderr || result.error?.message}`);
        }
    }
    errors.push(...checkLinks(snapshot, changed));
    errors.push(...validateRepositoryPolicy(snapshot));
    let localGovernance = false;
    if (snapshot.files.has('.githooks/policy.json')) {
        try { localGovernance = JSON.parse(snapshot.read('.githooks/policy.json')).localGovernance === true; }
        catch { /* The repository policy validator reports malformed JSON. */ }
    }
    const containsSpecs = [...snapshot.files].some(name => name.startsWith('specs/product/'));
    if (containsSpecs || (!localGovernance && [...changed].some(name => name.startsWith('specs/product/')))) errors.push(...validateProductSpecs(snapshot));
    return errors;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    try {
        const errors = checkStaged();
        if (errors.length) { process.stderr.write(errors.join('\n') + '\n'); process.exitCode = 1; }
    } catch (error) { process.stderr.write(error.message + '\n'); process.exitCode = 1; }
}
