import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
export const VANILLA_ST_LOCK_RELPATH = 'tooling/vanilla-st-upstream.lock.json';
export const VANILLA_ST_LOCK_SCHEMA = 'nora-vanilla-st-upstream/1';
export const VANILLA_ST_ARCHIVE_SCHEMA = 'nora-vanilla-st-archive/1';
const MAX_ARCHIVE_BYTES = 256 * 1024 * 1024;

function sha256(bytes) {
    return crypto.createHash('sha256').update(bytes).digest('hex');
}

function isSafeArchiveName(name) {
    return typeof name === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]*\.tar\.gz$/.test(name);
}

export function assertSafeRelativePath(relative, { allowTrailingSlash = false } = {}) {
    if (typeof relative !== 'string' || !relative) {
        throw new Error(`Unsafe archive path: empty path`);
    }
    if (relative.startsWith('/')) {
        throw new Error(`Unsafe archive path: absolute path ${relative}`);
    }
    if (/[\\\0\r\n]/.test(relative)) {
        throw new Error(`Unsafe archive path: forbidden character in ${relative}`);
    }
    const normalized = allowTrailingSlash ? relative.replace(/\/+$/, '') : relative;
    if (!normalized) {
        throw new Error(`Unsafe archive path: empty normalized path ${relative}`);
    }
    const parts = normalized.split('/');
    for (const part of parts) {
        if (!part || part === '.' || part === '..') {
            throw new Error(`Unsafe archive path: traversal or invalid segment in ${relative}`);
        }
    }
    return normalized;
}

export function readVanillaStPin(directory = root) {
    const file = path.join(directory, VANILLA_ST_LOCK_RELPATH);
    const bytes = fs.readFileSync(file);
    const pin = JSON.parse(bytes.toString('utf8'));
    validatePinObject(pin);
    return { pin, pinSha256: sha256(bytes) };
}

function validatePinObject(pin) {
    if (!pin || typeof pin !== 'object' || Array.isArray(pin)) {
        throw new Error('Invalid vanilla SillyTavern upstream lockfile');
    }
    if (pin.schema !== VANILLA_ST_LOCK_SCHEMA) {
        throw new Error(`Unsupported vanilla SillyTavern lock schema: ${pin.schema}`);
    }
    if (typeof pin.repository !== 'string' || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(pin.repository)) {
        throw new Error(`Invalid vanilla SillyTavern repository: ${pin.repository}`);
    }
    if (typeof pin.tag !== 'string' || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(pin.tag)) {
        throw new Error(`Invalid vanilla SillyTavern tag: ${pin.tag}`);
    }
    if (typeof pin.commit !== 'string' || !/^[a-f0-9]{40}$/.test(pin.commit)) {
        throw new Error(`Invalid vanilla SillyTavern commit: ${pin.commit}`);
    }
    if (!isSafeArchiveName(pin.archiveName)) {
        throw new Error(`Invalid vanilla SillyTavern archive name: ${pin.archiveName}`);
    }
    if (typeof pin.treeDigest !== 'string' || !/^[a-f0-9]{64}$/.test(pin.treeDigest)) {
        throw new Error(`Invalid vanilla SillyTavern treeDigest: ${pin.treeDigest}`);
    }
    if (typeof pin.packageLockSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(pin.packageLockSha256)) {
        throw new Error(`Invalid vanilla SillyTavern packageLockSha256: ${pin.packageLockSha256}`);
    }
    if (pin.fileCount !== undefined && (!Number.isSafeInteger(pin.fileCount) || pin.fileCount < 1)) {
        throw new Error(`Invalid vanilla SillyTavern fileCount: ${pin.fileCount}`);
    }
}

export function computeTreeDigest(entries) {
    const normalized = [];
    const seen = new Set();
    for (const entry of entries) {
        const rel = assertSafeRelativePath(entry.path);
        if (seen.has(rel)) {
            throw new Error(`Duplicate tree entry: ${rel}`);
        }
        seen.add(rel);
        const bytes = Buffer.isBuffer(entry.bytes) ? entry.bytes : Buffer.from(entry.bytes);
        const execMode = (Number(entry.mode || 0) & 0o111) ? '755' : '644';
        normalized.push({ path: rel, bytes, execMode });
    }
    normalized.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    const hash = crypto.createHash('sha256');
    for (const item of normalized) {
        hash.update(`${item.execMode} ${item.bytes.length} ${sha256(item.bytes)} ${item.path}\n`, 'utf8');
    }
    return hash.digest('hex');
}

function summarizeEntries(entries) {
    const byPath = new Map();
    for (const entry of entries) {
        const rel = assertSafeRelativePath(entry.path);
        if (byPath.has(rel)) {
            throw new Error(`Duplicate archive entry: ${rel}`);
        }
        const bytes = Buffer.isBuffer(entry.bytes) ? entry.bytes : Buffer.from(entry.bytes);
        const mode = (Number(entry.mode || 0) & 0o111) ? 0o755 : 0o644;
        byPath.set(rel, { path: rel, bytes, mode });
    }
    for (const required of ['server.js', 'package.json', 'package-lock.json']) {
        if (!byPath.has(required)) {
            throw new Error(`Vanilla SillyTavern tree is missing required file: ${required}`);
        }
    }
    let pkg;
    try {
        pkg = JSON.parse(byPath.get('package.json').bytes.toString('utf8'));
    } catch (error) {
        throw new Error(`Invalid package.json in vanilla SillyTavern tree: ${error.message}`);
    }
    if (!pkg || typeof pkg.version !== 'string' || !pkg.version) {
        throw new Error('Vanilla SillyTavern package.json is missing version');
    }
    const sortedEntries = [...byPath.values()].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    return {
        entries: sortedEntries,
        treeDigest: computeTreeDigest(sortedEntries),
        packageLockSha256: sha256(byPath.get('package-lock.json').bytes),
        packageVersion: pkg.version,
        fileCount: sortedEntries.length,
    };
}

export function readDirectoryTree(directory) {
    const resolved = path.resolve(directory);
    const rootStat = fs.lstatSync(resolved);
    if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
        throw new Error(`Vanilla SillyTavern source must be a regular directory: ${resolved}`);
    }
    const entries = [];
    const visit = (currentDir, prefix) => {
        const items = fs.readdirSync(currentDir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
        for (const item of items) {
            const rel = prefix ? `${prefix}/${item.name}` : item.name;
            assertSafeRelativePath(rel);
            const fullPath = path.join(currentDir, item.name);
            const stat = fs.lstatSync(fullPath);
            if (stat.isSymbolicLink()) {
                throw new Error(`Unsafe symlink in vanilla SillyTavern source: ${rel}`);
            }
            if (stat.isDirectory()) {
                visit(fullPath, rel);
            } else if (stat.isFile()) {
                entries.push({
                    path: rel,
                    bytes: fs.readFileSync(fullPath),
                    mode: stat.mode & 0o777,
                });
            } else {
                throw new Error(`Non-regular file in vanilla SillyTavern source: ${rel}`);
            }
        }
    };
    visit(resolved, '');
    return summarizeEntries(entries);
}

function parseOctal(buf, start, length) {
    const raw = buf.subarray(start, start + length).toString('ascii').replace(/\0.*$/, '').trim();
    if (!raw) return 0;
    const value = parseInt(raw, 8);
    if (!Number.isSafeInteger(value) || value < 0) {
        throw new Error(`Invalid tar octal field: ${raw}`);
    }
    return value;
}

function parsePaxRecords(buffer) {
    const records = {};
    let offset = 0;
    while (offset < buffer.length) {
        const space = buffer.indexOf(0x20, offset);
        if (space < 0) break;
        const len = Number(buffer.subarray(offset, space).toString('ascii'));
        if (!Number.isSafeInteger(len) || len <= 0 || offset + len > buffer.length) break;
        const record = buffer.subarray(space + 1, offset + len).toString('utf8');
        const eq = record.indexOf('=');
        if (eq > 0) {
            records[record.slice(0, eq)] = record.slice(eq + 1).replace(/\n$/, '');
        }
        offset += len;
    }
    return records;
}

function isZeroBlock(buf, offset) {
    for (let i = 0; i < 512; i++) {
        if (buf[offset + i] !== 0) return false;
    }
    return true;
}

function verifyTarChecksum(header) {
    const expected = parseOctal(header, 148, 8);
    let unsignedSum = 0;
    let signedSum = 0;
    for (let i = 0; i < 512; i++) {
        const byte = (i >= 148 && i < 156) ? 0x20 : header[i];
        unsignedSum += byte;
        signedSum += byte < 128 ? byte : byte - 256;
    }
    if (expected !== unsignedSum && expected !== signedSum) {
        throw new Error('Corrupt tar header checksum');
    }
}

export function parseTarGzBytes(gzipBytes) {
    const tarBuf = zlib.gunzipSync(gzipBytes);
    if (tarBuf.length < 512) {
        throw new Error('Truncated tar archive');
    }
    let offset = 0;
    const rawFiles = [];
    const rawDirs = [];
    const paxGlobal = {};
    let nextPax = null;
    let nextLongName = null;

    while (offset + 512 <= tarBuf.length) {
        if (isZeroBlock(tarBuf, offset)) {
            break;
        }
        const header = tarBuf.subarray(offset, offset + 512);
        verifyTarChecksum(header);
        const typeflag = String.fromCharCode(header[156]);
        let size = parseOctal(header, 124, 12);
        if (nextPax?.size !== undefined) {
            const parsedSize = Number(nextPax.size);
            if (!Number.isSafeInteger(parsedSize) || parsedSize < 0) {
                throw new Error('Invalid PAX size header');
            }
            size = parsedSize;
        }
        const mode = parseOctal(header, 100, 8);
        const rawName = header.subarray(0, 100).toString('utf8').replace(/\0.*$/, '');
        const rawPrefix = header.subarray(345, 500).toString('utf8').replace(/\0.*$/, '');
        let name = rawPrefix ? `${rawPrefix}/${rawName}` : rawName;
        if (nextLongName !== null) name = nextLongName;
        if (nextPax?.path !== undefined) name = nextPax.path;

        const dataStart = offset + 512;
        const dataEnd = dataStart + size;
        if (dataEnd > tarBuf.length) {
            throw new Error(`Truncated tar entry payload: ${name}`);
        }
        const payload = tarBuf.subarray(dataStart, dataEnd);
        const blocks = Math.ceil(size / 512);
        offset = dataStart + blocks * 512;

        if (typeflag === 'g') {
            Object.assign(paxGlobal, parsePaxRecords(payload));
            continue;
        }
        if (typeflag === 'x') {
            nextPax = parsePaxRecords(payload);
            continue;
        }
        if (typeflag === 'L') {
            nextLongName = payload.toString('utf8').replace(/\0+$/, '');
            continue;
        }
        nextPax = null;
        nextLongName = null;

        if (typeflag === '1') {
            throw new Error(`Unsafe archive member: hardlink rejected (${name})`);
        }
        if (typeflag === '2') {
            throw new Error(`Unsafe archive member: symlink rejected (${name})`);
        }
        if (typeflag === '5') {
            const safeDir = assertSafeRelativePath(name, { allowTrailingSlash: true });
            rawDirs.push(safeDir);
            continue;
        }
        if (typeflag === '0' || typeflag === '\0') {
            const safePath = assertSafeRelativePath(name);
            rawFiles.push({ path: safePath, bytes: Buffer.from(payload), mode });
            continue;
        }
        throw new Error(`Unsafe archive member: unsupported tar typeflag '${typeflag}' (${name})`);
    }

    if (!rawFiles.length) {
        throw new Error('Vanilla SillyTavern archive contains no regular files');
    }

    // Strip optional single top-level directory (e.g. SillyTavern-1.19.0/ or SillyTavern-<commit>/).
    const topSegments = new Set([
        ...rawFiles.map(item => item.path.split('/')[0]),
        ...rawDirs.map(item => item.split('/')[0]),
    ]);
    const allNested = rawFiles.every(item => item.path.includes('/'));
    let normalizedFiles = rawFiles;
    if (topSegments.size === 1 && allNested) {
        const prefix = `${[...topSegments][0]}/`;
        normalizedFiles = rawFiles.map(item => ({
            path: item.path.slice(prefix.length),
            bytes: item.bytes,
            mode: item.mode,
        }));
    }

    return {
        ...summarizeEntries(normalizedFiles),
        paxCommit: typeof paxGlobal.comment === 'string' && /^[a-f0-9]{40}$/.test(paxGlobal.comment.trim())
            ? paxGlobal.comment.trim()
            : null,
    };
}

function encodePaxRecord(key, value) {
    const rest = ` ${key}=${value}\n`;
    let len = Buffer.byteLength(rest, 'utf8') + 1;
    while (true) {
        const candidate = `${len}${rest}`;
        const actual = Buffer.byteLength(candidate, 'utf8');
        if (actual === len) return Buffer.from(candidate, 'utf8');
        len = actual;
    }
}

function writeTarHeader({ name, size = 0, mode = 0o644, typeflag = '0', prefix = '' }) {
    const header = Buffer.alloc(512, 0);
    header.write(name, 0, 100, 'utf8');
    header.write(mode.toString(8).padStart(7, '0') + '\0', 100, 8, 'ascii');
    header.write('0000000\0', 108, 8, 'ascii');
    header.write('0000000\0', 116, 8, 'ascii');
    header.write(size.toString(8).padStart(11, '0') + '\0', 124, 12, 'ascii');
    header.write('00000000000\0', 136, 12, 'ascii');
    header.fill(0x20, 148, 156);
    header.write(typeflag, 156, 1, 'ascii');
    header.write('ustar\0', 257, 6, 'ascii');
    header.write('00', 263, 2, 'ascii');
    if (prefix) header.write(prefix, 345, 155, 'utf8');
    let checksum = 0;
    for (let i = 0; i < 512; i++) checksum += header[i];
    header.write(checksum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii');
    return header;
}

function splitUstarName(fullPath) {
    const isAscii = /^[\x20-\x7e]+$/.test(fullPath);
    if (!isAscii) return null;
    if (fullPath.length <= 100) return { prefix: '', name: fullPath };
    if (fullPath.length > 255) return null;
    let splitAt = fullPath.lastIndexOf('/');
    while (splitAt > 0) {
        const prefix = fullPath.slice(0, splitAt);
        const name = fullPath.slice(splitAt + 1);
        if (prefix.length <= 155 && name.length > 0 && name.length <= 100) {
            return { prefix, name };
        }
        splitAt = fullPath.lastIndexOf('/', splitAt - 1);
    }
    return null;
}

function pushTarEntry(chunks, { fullPath, bytes = Buffer.alloc(0), mode = 0o644, typeflag = '0' }) {
    const split = splitUstarName(fullPath);
    if (!split) {
        const paxBody = encodePaxRecord('path', fullPath);
        const paxHeader = writeTarHeader({
            name: 'PaxHeader',
            size: paxBody.length,
            mode: 0o644,
            typeflag: 'x',
        });
        chunks.push(paxHeader, paxBody);
        const paxPad = paxBody.length % 512;
        if (paxPad) chunks.push(Buffer.alloc(512 - paxPad, 0));
    }
    const header = writeTarHeader({
        name: split ? split.name : fullPath.replace(/[^\x20-\x7e]/g, '_').slice(0, 100),
        prefix: split ? split.prefix : '',
        size: bytes.length,
        mode,
        typeflag,
    });
    chunks.push(header);
    if (bytes.length) {
        chunks.push(bytes);
        const pad = bytes.length % 512;
        if (pad) chunks.push(Buffer.alloc(512 - pad, 0));
    }
}

export function packDeterministicTarGz(entries, { topDir = '', paxComment = null } = {}) {
    if (topDir) assertSafeRelativePath(topDir);
    const normalized = [];
    const seen = new Set();
    const dirs = new Set();
    if (topDir) dirs.add(topDir);

    for (const entry of entries) {
        const rel = assertSafeRelativePath(entry.path);
        if (seen.has(rel)) throw new Error(`Duplicate archive entry: ${rel}`);
        seen.add(rel);
        const fullPath = topDir ? `${topDir}/${rel}` : rel;
        const parts = fullPath.split('/');
        for (let i = 1; i < parts.length; i++) {
            dirs.add(parts.slice(0, i).join('/'));
        }
        normalized.push({
            fullPath,
            bytes: Buffer.isBuffer(entry.bytes) ? entry.bytes : Buffer.from(entry.bytes),
            mode: (Number(entry.mode || 0) & 0o111) ? 0o755 : 0o644,
        });
    }
    const sortedDirs = [...dirs].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    normalized.sort((a, b) => (a.fullPath < b.fullPath ? -1 : a.fullPath > b.fullPath ? 1 : 0));

    const chunks = [];
    if (paxComment) {
        const paxBody = encodePaxRecord('comment', paxComment);
        chunks.push(writeTarHeader({
            name: 'pax_global_header',
            size: paxBody.length,
            mode: 0o644,
            typeflag: 'g',
        }), paxBody);
        const pad = paxBody.length % 512;
        if (pad) chunks.push(Buffer.alloc(512 - pad, 0));
    }
    for (const dir of sortedDirs) {
        pushTarEntry(chunks, { fullPath: `${dir}/`, mode: 0o755, typeflag: '5' });
    }
    for (const item of normalized) {
        pushTarEntry(chunks, { fullPath: item.fullPath, bytes: item.bytes, mode: item.mode, typeflag: '0' });
    }
    chunks.push(Buffer.alloc(1024, 0));

    const gzipped = zlib.gzipSync(Buffer.concat(chunks), { level: 9 });
    // Normalize gzip mtime (bytes 4..7) and OS byte (byte 9 = Unix) for cross-platform determinism.
    gzipped[4] = 0;
    gzipped[5] = 0;
    gzipped[6] = 0;
    gzipped[7] = 0;
    gzipped[9] = 0x03;
    return gzipped;
}

function buildDescriptor({ pin, archiveName, archiveBytes, packageLockSha256, version, upstreamCommit }) {
    return {
        schema: VANILLA_ST_ARCHIVE_SCHEMA,
        version: version || pin.tag,
        upstreamCommit: upstreamCommit || pin.commit,
        archive: archiveName || pin.archiveName,
        sha256: sha256(archiveBytes),
        size: archiveBytes.length,
        packageLockSha256,
    };
}

function assertMatchesPin(parsed, pin, { requirePaxCommit = false } = {}) {
    validatePinObject(pin);
    if (requirePaxCommit && parsed.paxCommit !== pin.commit) {
        throw new Error(`Vanilla SillyTavern upstream commit mismatch: expected ${pin.commit}, got ${parsed.paxCommit || 'none'}`);
    }
    if (parsed.paxCommit && parsed.paxCommit !== pin.commit) {
        throw new Error(`Vanilla SillyTavern archive commit mismatch: expected ${pin.commit}, got ${parsed.paxCommit}`);
    }
    if (parsed.packageVersion !== pin.tag) {
        throw new Error(`Vanilla SillyTavern package.json version mismatch: expected ${pin.tag}, got ${parsed.packageVersion}`);
    }
    if (parsed.packageLockSha256 !== pin.packageLockSha256) {
        throw new Error(`Vanilla SillyTavern package-lock.json checksum mismatch: expected ${pin.packageLockSha256}, got ${parsed.packageLockSha256}`);
    }
    if (parsed.treeDigest !== pin.treeDigest) {
        throw new Error(`Vanilla SillyTavern treeDigest mismatch: expected ${pin.treeDigest}, got ${parsed.treeDigest}`);
    }
    if (pin.fileCount !== undefined && parsed.fileCount !== pin.fileCount) {
        throw new Error(`Vanilla SillyTavern fileCount mismatch: expected ${pin.fileCount}, got ${parsed.fileCount}`);
    }
}

export function inspectVanillaStArchive(archivePath, { directory = root, pin, verifyPin = true, requirePaxCommit = false } = {}) {
    const resolved = path.resolve(archivePath);
    const stat = fs.lstatSync(resolved);
    if (!stat.isFile() || stat.isSymbolicLink()) {
        throw new Error(`Vanilla SillyTavern archive must be a regular file: ${resolved}`);
    }
    if (stat.size < 1 || stat.size > MAX_ARCHIVE_BYTES) {
        throw new Error(`Vanilla SillyTavern archive size is out of bounds: ${stat.size}`);
    }
    const bytes = fs.readFileSync(resolved);
    const parsed = parseTarGzBytes(bytes);
    const activePin = pin || (verifyPin ? readVanillaStPin(directory).pin : null);
    if (verifyPin && activePin) {
        assertMatchesPin(parsed, activePin, { requirePaxCommit });
    }
    const archiveName = activePin ? activePin.archiveName : path.basename(resolved);
    const descriptor = activePin
        ? buildDescriptor({
            pin: activePin,
            archiveName,
            archiveBytes: bytes,
            packageLockSha256: parsed.packageLockSha256,
        })
        : {
            schema: VANILLA_ST_ARCHIVE_SCHEMA,
            version: parsed.packageVersion,
            upstreamCommit: parsed.paxCommit || '0'.repeat(40),
            archive: path.basename(resolved),
            sha256: sha256(bytes),
            size: bytes.length,
            packageLockSha256: parsed.packageLockSha256,
        };
    return {
        archivePath: resolved,
        descriptor,
        treeDigest: parsed.treeDigest,
        fileCount: parsed.fileCount,
        paxCommit: parsed.paxCommit,
        entries: parsed.entries,
    };
}

function writeFileAtomically(targetPath, bytes) {
    const resolved = path.resolve(targetPath);
    fs.mkdirSync(path.dirname(resolved), { recursive: true });
    const tmp = `${resolved}.partial-${crypto.randomUUID()}`;
    const fd = fs.openSync(tmp, 'wx', 0o644);
    let open = true;
    try {
        let offset = 0;
        while (offset < bytes.length) {
            offset += fs.writeSync(fd, bytes, offset, bytes.length - offset);
        }
        fs.fsyncSync(fd);
        fs.closeSync(fd);
        open = false;
        fs.renameSync(tmp, resolved);
    } catch (error) {
        if (open) fs.closeSync(fd);
        fs.rmSync(tmp, { force: true });
        throw error;
    }
    return resolved;
}

export function selectedVanillaStCache(directory = root, cache) {
    return path.resolve(cache || process.env.NORA_VANILLA_ST_CACHE || path.join(directory, '.cache/vanilla-st'));
}

export function packVanillaSt({ source, output, directory = root, pin, verifyPin = true } = {}) {
    if (!source) throw new Error('packVanillaSt requires a source directory or archive path');
    const activePin = pin || readVanillaStPin(directory).pin;
    validatePinObject(activePin);
    const resolvedSource = path.resolve(source);
    const stat = fs.lstatSync(resolvedSource);
    if (stat.isSymbolicLink()) {
        throw new Error(`Vanilla SillyTavern source must not be a symlink: ${resolvedSource}`);
    }
    let parsed;
    if (stat.isDirectory()) {
        parsed = readDirectoryTree(resolvedSource);
    } else if (stat.isFile()) {
        parsed = parseTarGzBytes(fs.readFileSync(resolvedSource));
    } else {
        throw new Error(`Unsupported vanilla SillyTavern source: ${resolvedSource}`);
    }
    if (verifyPin) {
        assertMatchesPin(parsed, activePin);
    }
    const target = output
        ? path.resolve(output)
        : path.join(selectedVanillaStCache(directory), activePin.archiveName);
    const archiveBytes = packDeterministicTarGz(parsed.entries, {
        topDir: `SillyTavern-${parsed.packageVersion}`,
    });
    writeFileAtomically(target, archiveBytes);
    return buildDescriptor({
        pin: activePin,
        archiveName: activePin.archiveName,
        archiveBytes,
        packageLockSha256: parsed.packageLockSha256,
        version: parsed.packageVersion,
        upstreamCommit: activePin.commit,
    });
}

function resolveRemoteTagCommit(pin) {
    const repoUrl = `https://github.com/${pin.repository}.git`;
    const stdout = execFileSync(
        'git',
        ['ls-remote', '--tags', repoUrl, `refs/tags/${pin.tag}`, `refs/tags/${pin.tag}^{}`],
        { encoding: 'utf8', timeout: 60000 },
    );
    const refs = new Map();
    for (const line of stdout.trim().split(/\r?\n/).filter(Boolean)) {
        const [sha, ref] = line.split(/\s+/);
        if (sha && ref) refs.set(ref, sha);
    }
    const commit = refs.get(`refs/tags/${pin.tag}^{}`) || refs.get(`refs/tags/${pin.tag}`);
    if (!commit || !/^[a-f0-9]{40}$/.test(commit)) {
        throw new Error(`Unable to resolve upstream tag ${pin.tag} on ${pin.repository}`);
    }
    return commit;
}

export async function fetchVanillaSt({
    directory = root,
    cache,
    output,
    archivePath,
    pin,
    fetcher = fetch,
    verifyTagCommit,
} = {}) {
    const activePin = pin || readVanillaStPin(directory).pin;
    validatePinObject(activePin);
    const cacheDir = selectedVanillaStCache(directory, cache);
    const target = output ? path.resolve(output) : path.join(cacheDir, activePin.archiveName);
    const offlineArchive = archivePath || process.env.NORA_VANILLA_ST_ARCHIVE || '';

    if (offlineArchive) {
        const inspected = inspectVanillaStArchive(offlineArchive, { pin: activePin, verifyPin: true });
        if (path.resolve(offlineArchive) !== target) {
            const packedBytes = packDeterministicTarGz(inspected.entries, {
                topDir: `SillyTavern-${activePin.tag}`,
            });
            writeFileAtomically(target, packedBytes);
            return {
                cache: cacheDir,
                archivePath: target,
                pin: activePin,
                descriptor: buildDescriptor({
                    pin: activePin,
                    archiveName: activePin.archiveName,
                    archiveBytes: packedBytes,
                    packageLockSha256: inspected.descriptor.packageLockSha256,
                }),
            };
        }
        return { cache: cacheDir, archivePath: target, pin: activePin, descriptor: inspected.descriptor };
    }

    if (fs.existsSync(target)) {
        const inspected = inspectVanillaStArchive(target, { pin: activePin, verifyPin: true });
        return { cache: cacheDir, archivePath: target, pin: activePin, descriptor: inspected.descriptor };
    }

    const resolveTag = verifyTagCommit || (async () => resolveRemoteTagCommit(activePin));
    const resolvedCommit = await resolveTag(activePin);
    if (resolvedCommit !== activePin.commit) {
        throw new Error(`Upstream tag ${activePin.tag} resolved to commit ${resolvedCommit}, expected ${activePin.commit}`);
    }

    const url = `https://codeload.github.com/${activePin.repository}/tar.gz/${activePin.commit}`;
    const response = await fetcher(url, { signal: AbortSignal.timeout(180000) });
    if (!response.ok) {
        throw new Error(`Failed to download official SillyTavern ${activePin.tag}: HTTP ${response.status}`);
    }
    const downloaded = Buffer.from(await response.arrayBuffer());
    if (downloaded.length < 1 || downloaded.length > MAX_ARCHIVE_BYTES) {
        throw new Error(`Downloaded SillyTavern archive size is out of bounds: ${downloaded.length}`);
    }
    const parsed = parseTarGzBytes(downloaded);
    assertMatchesPin(parsed, activePin, { requirePaxCommit: true });

    const deterministicBytes = packDeterministicTarGz(parsed.entries, {
        topDir: `SillyTavern-${activePin.tag}`,
    });
    writeFileAtomically(target, deterministicBytes);
    const verified = inspectVanillaStArchive(target, { pin: activePin, verifyPin: true });
    return {
        cache: cacheDir,
        archivePath: target,
        pin: activePin,
        descriptor: verified.descriptor,
    };
}

export function verifyVanillaSt({ directory = root, cache, archivePath, pin } = {}) {
    const activePin = pin || readVanillaStPin(directory).pin;
    validatePinObject(activePin);
    const explicit = archivePath || process.env.NORA_VANILLA_ST_ARCHIVE || '';
    const candidate = explicit
        ? path.resolve(explicit)
        : path.join(selectedVanillaStCache(directory, cache), activePin.archiveName);
    if (!fs.existsSync(candidate)) {
        throw new Error(`Vanilla SillyTavern archive is missing at ${candidate}; run node tooling/vanilla-st-input.mjs fetch`);
    }
    return inspectVanillaStArchive(candidate, { pin: activePin, verifyPin: true }).descriptor;
}

export function resolveVanillaStReleaseAsset({
    directory = root,
    pin,
    cache,
    archivePath,
    envArchive = process.env.NORA_VANILLA_ST_ARCHIVE,
    requireVanillaSt = false,
} = {}) {
    const activePin = pin || readVanillaStPin(directory).pin;
    validatePinObject(activePin);
    const explicit = archivePath || envArchive || '';
    const defaultCached = path.join(selectedVanillaStCache(directory, cache), activePin.archiveName);
    let selectedPath = '';
    if (explicit) {
        selectedPath = path.resolve(explicit);
        if (!fs.existsSync(selectedPath)) {
            throw new Error(`Specified Vanilla SillyTavern archive is missing: ${selectedPath}`);
        }
    } else if (fs.existsSync(defaultCached)) {
        selectedPath = defaultCached;
    } else if (requireVanillaSt) {
        throw new Error(`Vanilla SillyTavern archive is required; run node tooling/vanilla-st-input.mjs fetch or pass --vanilla-st-archive`);
    } else {
        return null;
    }

    const inspected = inspectVanillaStArchive(selectedPath, { pin: activePin, verifyPin: true });
    const bytes = fs.readFileSync(selectedPath);
    if (bytes.length !== inspected.descriptor.size || sha256(bytes) !== inspected.descriptor.sha256) {
        throw new Error('Vanilla SillyTavern archive changed while verifying');
    }
    return {
        sourceArchive: selectedPath,
        bytes,
        descriptor: inspected.descriptor,
        checksumLine: `${inspected.descriptor.sha256}  ${inspected.descriptor.archive}`,
    };
}

export function writeVanillaStReleaseAsset(resolved, releaseDir) {
    if (!resolved) return null;
    const target = path.join(path.resolve(releaseDir), resolved.descriptor.archive);
    fs.writeFileSync(target, resolved.bytes, { flag: 'wx' });
    const written = fs.readFileSync(target);
    if (written.length !== resolved.descriptor.size || sha256(written) !== resolved.descriptor.sha256) {
        throw new Error('Written Vanilla SillyTavern release archive failed integrity verification');
    }
    return {
        archivePath: target,
        descriptor: resolved.descriptor,
        checksumLine: resolved.checksumLine,
    };
}

export function prepareVanillaStReleaseAsset(options = {}) {
    const resolved = resolveVanillaStReleaseAsset(options);
    if (!resolved) return null;
    if (!options.releaseDir) return resolved;
    return writeVanillaStReleaseAsset(resolved, options.releaseDir);
}

function parseCliArgs(argv) {
    const command = argv[0];
    if (!['fetch', 'verify', 'pack'].includes(command)) {
        throw new Error('Use vanilla-st-input.mjs fetch|verify|pack [--vanilla-st-archive PATH] [--source PATH] [--output PATH] [--cache DIR]');
    }
    const options = {};
    for (let i = 1; i < argv.length; i += 2) {
        const key = argv[i];
        const value = argv[i + 1];
        if (!['--vanilla-st-archive', '--source', '--output', '--cache'].includes(key) || !value || value.startsWith('--') || options[key]) {
            throw new Error(`Unknown, duplicate, or incomplete option: ${key}`);
        }
        options[key] = value;
    }
    return { command, options };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const { command, options } = parseCliArgs(process.argv.slice(2));
    if (command === 'fetch') {
        const result = await fetchVanillaSt({
            cache: options['--cache'],
            output: options['--output'],
            archivePath: options['--vanilla-st-archive'],
        });
        console.log(JSON.stringify({ verified: true, archivePath: result.archivePath, vanillaSt: result.descriptor }));
    } else if (command === 'verify') {
        const descriptor = verifyVanillaSt({
            cache: options['--cache'],
            archivePath: options['--vanilla-st-archive'],
        });
        console.log(JSON.stringify({ verified: true, vanillaSt: descriptor }));
    } else if (command === 'pack') {
        const descriptor = packVanillaSt({
            source: options['--source'],
            output: options['--output'],
        });
        console.log(JSON.stringify({ verified: true, packed: true, vanillaSt: descriptor }));
    }
}
