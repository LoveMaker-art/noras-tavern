import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
    computeTreeDigest,
    fetchVanillaSt,
    inspectVanillaStArchive,
    packDeterministicTarGz,
    packVanillaSt,
    prepareVanillaStReleaseAsset,
    readDirectoryTree,
    readVanillaStPin,
    verifyVanillaSt,
} from '../tooling/vanilla-st-input.mjs';
import { digest, files, json, qualificationChecks, targets, verifyCoreDirectory } from '../tooling/release/core-assets.mjs';
import { deliveryAsset, pinPath } from '../tooling/release/legacy-app-delivery.mjs';
import { verifyBatch } from '../tooling/release/assemble-core.mjs';
import { prepareDistribution } from '../tooling/release/publish-release.mjs';
import { executePublication, sealPublication } from '../tooling/release/publication-state.mjs';
import { readPublicationCompatibility, releasePublicationTag } from '../tooling/release/system-release.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));

function makeTempDir(t, prefix = 'vanilla-st-test-') {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    return dir;
}

function createSyntheticVanillaStTree(dir, { version = '1.20.1', extraFiles = {} } = {}) {
    fs.mkdirSync(path.join(dir, 'src/deeply/nested/directory/structure/for/testing/long/ustar/paths'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'public/scripts'), { recursive: true });
    const pkg = JSON.stringify({ name: 'sillytavern', version, main: 'server.js' }, null, 2) + '\n';
    const pkgLock = JSON.stringify({ name: 'sillytavern', version, lockfileVersion: 3, packages: {} }, null, 2) + '\n';
    const serverJs = '#!/usr/bin/env node\nconsole.log("vanilla st");\n';
    fs.writeFileSync(path.join(dir, 'package.json'), pkg);
    fs.writeFileSync(path.join(dir, 'package-lock.json'), pkgLock);
    fs.writeFileSync(path.join(dir, 'server.js'), serverJs, { mode: 0o755 });
    fs.chmodSync(path.join(dir, 'server.js'), 0o755);
    fs.writeFileSync(path.join(dir, 'public/scripts/app.js'), 'export const ok = true;\n');
    fs.writeFileSync(
        path.join(dir, 'src/deeply/nested/directory/structure/for/testing/long/ustar/paths/very-long-filename-exceeding-one-hundred-characters.js'),
        'export const longPath = true;\n',
    );
    fs.writeFileSync(path.join(dir, 'public/scripts/中文注释-utf8.txt'), '原版 SillyTavern UTF-8 文件\n');
    for (const [rel, content] of Object.entries(extraFiles)) {
        const target = path.join(dir, rel);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, content);
    }
    const tree = readDirectoryTree(dir);
    const pin = {
        schema: 'nora-vanilla-st-upstream/1',
        repository: 'SillyTavern/SillyTavern',
        tag: version,
        commit: '591f1ebe607ef8939317be695b4c6235b98ae4fc',
        archiveName: `nora-vanilla-st-${version}.tar.gz`,
        treeDigest: tree.treeDigest,
        packageLockSha256: tree.packageLockSha256,
        fileCount: tree.entries.length,
    };
    return { dir, tree, pin };
}

function writeRawTarHeader({ name, size = 0, mode = 0o644, typeflag = '0', linkname = '' }) {
    const header = Buffer.alloc(512, 0);
    header.write(name, 0, 100, 'utf8');
    header.write(mode.toString(8).padStart(7, '0') + '\0', 100, 8, 'ascii');
    header.write('0000000\0', 108, 8, 'ascii');
    header.write('0000000\0', 116, 8, 'ascii');
    header.write(size.toString(8).padStart(11, '0') + '\0', 124, 12, 'ascii');
    header.write('00000000000\0', 136, 12, 'ascii');
    header.fill(0x20, 148, 156);
    header.write(typeflag, 156, 1, 'ascii');
    if (linkname) header.write(linkname, 157, 100, 'utf8');
    header.write('ustar\0', 257, 6, 'ascii');
    header.write('00', 263, 2, 'ascii');
    let checksum = 0;
    for (let i = 0; i < 512; i++) checksum += header[i];
    header.write(checksum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii');
    return header;
}

function buildRawTarGz(records) {
    const chunks = [];
    for (const record of records) {
        const body = record.body ? Buffer.from(record.body) : Buffer.alloc(0);
        chunks.push(writeRawTarHeader({ ...record, size: body.length }));
        if (body.length) {
            chunks.push(body);
            const rem = body.length % 512;
            if (rem) chunks.push(Buffer.alloc(512 - rem, 0));
        }
    }
    chunks.push(Buffer.alloc(1024, 0));
    return zlib.gzipSync(Buffer.concat(chunks));
}

function createComponentReleaseFixture(t, { vanillaStArchive = null, vanillaStDescriptor = null, includeChecksums = true } = {}) {
    const base = makeTempDir(t, 'vanilla-st-release-fixture-');
    const releaseDir = path.join(base, 'release');
    fs.mkdirSync(releaseDir, { recursive: true });
    const commit = 'a'.repeat(40);
    const original = Buffer.from(JSON.stringify({ commit: 'b'.repeat(40), launcherVersion: '0.1.1', candidate: false, dirty: false }));
    const legacyContents = { 'release-manifest.json': original };
    for (const target of targets) {
        const name = `Nora-Tavern-Launcher-0.1.1-${target}-update.zip`;
        const bytes = Buffer.from('synthetic unchanged APP ' + target);
        const [platform, arch] = target.split('-');
        legacyContents[name] = bytes;
        legacyContents[`nora-launcher-${target}.json`] = Buffer.from(JSON.stringify({
            schema: 'nora-launcher/v1',
            version: '0.1.1',
            commit: 'b'.repeat(40),
            candidate: false,
            platform,
            arch,
            asset: name,
            size: bytes.length,
            sha256: digest(bytes),
        }));
    }
    const pin = {
        schema: 'nora-legacy-app-delivery/1',
        origin: { repository: 'LoveMaker-art/noras-tavern', tag: 'v2.6.5', commit: 'b'.repeat(40) },
        version: '0.1.1',
        assets: Object.fromEntries(Object.entries(legacyContents).map(([name, bytes]) => [
            name,
            { size: bytes.length, sha256: digest(bytes), url: `https://github.com/LoveMaker-art/noras-tavern/releases/download/v2.6.5/${name}` },
        ])),
    };
    const pinBytes = Buffer.from(JSON.stringify(pin) + '\n');
    fs.writeFileSync(path.join(releaseDir, deliveryAsset), pinBytes);
    for (const [name, bytes] of Object.entries(legacyContents)) {
        if (name !== 'release-manifest.json') fs.writeFileSync(path.join(releaseDir, name), bytes);
    }
    const checksums = [];
    const archives = {};
    for (const part of ['app', 'ops', 'nora-mcp']) {
        const name = `nora-tavern-${part}.tar.gz`;
        const bytes = Buffer.from('synthetic ' + part);
        fs.writeFileSync(path.join(releaseDir, name), bytes);
        archives[part] = { name, size: bytes.length, sha256: digest(bytes) };
        checksums.push(`${archives[part].sha256}  ${name}`);
    }
    const product = {
        schema: 'tavern-release/v2',
        commit,
        candidate: false,
        dirty: false,
        versions: { tavern: '2.7.4' },
        launcherVersion: pin.version,
        legacyAppDelivery: {
            asset: deliveryAsset,
            size: pinBytes.length,
            sha256: digest(pinBytes),
            version: pin.version,
            origin: pin.origin,
        },
        updateCompatibility: { launcherVersions: [pin.version] },
        sourceFiles: { 'core.js': 'f'.repeat(64), [pinPath]: digest(pinBytes) },
        externalInputs: { maintenance: { sha256: 'b'.repeat(64) } },
        artifacts: {},
        archives,
        modules: {},
    };
    if (vanillaStArchive && vanillaStDescriptor) {
        fs.copyFileSync(vanillaStArchive, path.join(releaseDir, vanillaStDescriptor.archive));
        product.vanillaSt = vanillaStDescriptor;
        checksums.push(`${vanillaStDescriptor.sha256}  ${vanillaStDescriptor.archive}`);
    }
    const manifestBytes = Buffer.from(JSON.stringify(product, null, 2) + '\n');
    fs.writeFileSync(path.join(releaseDir, 'release-manifest.json'), manifestBytes);
    checksums.push(`${digest(manifestBytes)}  release-manifest.json`);
    if (includeChecksums) {
        fs.writeFileSync(path.join(releaseDir, 'SHA256SUMS'), checksums.join('\n') + '\n');
    }
    return { base, releaseDir, commit, product };
}

test('upstream lockfile pins official zero-patch SillyTavern 1.20.1 commit and canonical treeDigest', () => {
    const { pin, pinSha256 } = readVanillaStPin(root);
    assert.equal(pin.schema, 'nora-vanilla-st-upstream/1');
    assert.equal(pin.repository, 'SillyTavern/SillyTavern');
    assert.equal(pin.tag, '1.20.1');
    assert.equal(pin.commit, '591f1ebe607ef8939317be695b4c6235b98ae4fc');
    assert.equal(pin.archiveName, 'nora-vanilla-st-1.20.1.tar.gz');
    assert.equal(pin.treeDigest, '277fa9ab6794b40992b8e3669fcdceac05ca4152e1d0554d0cd8fd070baf89bf');
    assert.equal(pin.packageLockSha256, '70479616deb1e00c889fc7cdb32c00b61de5da03957ae0dcc4f42b5c7746e6b2');
    assert.equal(pin.fileCount, 1110);
    assert.match(pinSha256, /^[a-f0-9]{64}$/);
});

test('deterministic packing produces identical SHA-256 across repeated runs and extracts cleanly with tar', t => {
    const work = makeTempDir(t);
    const srcA = path.join(work, 'src-a');
    const srcB = path.join(work, 'src-b');
    const { pin } = createSyntheticVanillaStTree(srcA);
    createSyntheticVanillaStTree(srcB);
    // Deliberately skew mtimes between the two identical trees.
    const past = new Date('2022-01-01T00:00:00Z');
    const future = new Date('2026-06-15T12:34:56Z');
    fs.utimesSync(path.join(srcA, 'server.js'), past, past);
    fs.utimesSync(path.join(srcB, 'server.js'), future, future);

    const outA = path.join(work, 'a.tar.gz');
    const outB = path.join(work, 'b.tar.gz');
    const descA = packVanillaSt({ source: srcA, output: outA, pin });
    const descB = packVanillaSt({ source: srcB, output: outB, pin });

    assert.equal(descA.sha256, descB.sha256);
    assert.equal(descA.size, descB.size);
    assert.deepEqual(fs.readFileSync(outA), fs.readFileSync(outB));
    assert.equal(descA.schema, 'nora-vanilla-st-archive/1');
    assert.equal(descA.version, '1.20.1');
    assert.equal(descA.upstreamCommit, pin.commit);
    assert.equal(descA.packageLockSha256, pin.packageLockSha256);

    const unpacked = path.join(work, 'unpacked');
    fs.mkdirSync(unpacked);
    execFileSync('tar', ['-xzf', outA, '-C', unpacked]);
    const extractedRoot = path.join(unpacked, 'SillyTavern-1.20.1');
    assert.equal(fs.existsSync(path.join(extractedRoot, 'server.js')), true);
    assert.equal(fs.existsSync(path.join(extractedRoot, 'package.json')), true);
    assert.equal(fs.statSync(path.join(extractedRoot, 'server.js')).mode & 0o111, 0o111);
    assert.equal(readDirectoryTree(extractedRoot).treeDigest, pin.treeDigest);
});

test('single-byte tampering or executable-bit drift fails treeDigest verification', t => {
    const work = makeTempDir(t);
    const src = path.join(work, 'src');
    const { pin } = createSyntheticVanillaStTree(src);
    const archive = path.join(work, pin.archiveName);
    packVanillaSt({ source: src, output: archive, pin });
    assert.equal(verifyVanillaSt({ archivePath: archive, pin }).sha256, digest(fs.readFileSync(archive)));

    // Single-byte content tamper in a nested file.
    const tamperedContent = path.join(work, 'tampered-content');
    fs.cpSync(src, tamperedContent, { recursive: true });
    fs.writeFileSync(path.join(tamperedContent, 'public/scripts/app.js'), 'export const ok = false;\n');
    assert.throws(() => packVanillaSt({ source: tamperedContent, output: path.join(work, 'bad1.tar.gz'), pin }), /treeDigest/i);

    // Pack without pin check, then verify against pin -> must fail on treeDigest.
    const unverifiedBad = path.join(work, 'bad-archive.tar.gz');
    packVanillaSt({ source: tamperedContent, output: unverifiedBad, pin, verifyPin: false });
    assert.throws(() => verifyVanillaSt({ archivePath: unverifiedBad, pin }), /treeDigest/i);

    // Flip executable bit on server.js -> treeDigest must differ.
    const flippedMode = path.join(work, 'flipped-mode');
    fs.cpSync(src, flippedMode, { recursive: true });
    fs.chmodSync(path.join(flippedMode, 'server.js'), 0o644);
    assert.notEqual(readDirectoryTree(flippedMode).treeDigest, pin.treeDigest);
    assert.throws(() => packVanillaSt({ source: flippedMode, output: path.join(work, 'bad2.tar.gz'), pin }), /treeDigest/i);
});

test('symlinks, hardlinks, absolute paths and traversal segments are rejected in trees and archives', t => {
    const work = makeTempDir(t);
    const src = path.join(work, 'src');
    const { pin } = createSyntheticVanillaStTree(src);

    // Symlink in source directory.
    const withSymlink = path.join(work, 'with-symlink');
    fs.cpSync(src, withSymlink, { recursive: true });
    fs.symlinkSync('server.js', path.join(withSymlink, 'evil-link'));
    assert.throws(() => readDirectoryTree(withSymlink), /symlink|regular file/i);

    const maliciousCases = [
        ['symlink member', [{ name: 'SillyTavern-1.20.1/link', typeflag: '2', linkname: '/etc/passwd' }]],
        ['hardlink member', [{ name: 'SillyTavern-1.20.1/hlink', typeflag: '1', linkname: 'SillyTavern-1.20.1/server.js' }]],
        ['parent traversal', [{ name: 'SillyTavern-1.20.1/../../escape.txt', typeflag: '0', body: 'boom' }]],
        ['absolute path', [{ name: '/etc/shadow', typeflag: '0', body: 'boom' }]],
        ['device node', [{ name: 'SillyTavern-1.20.1/devnull', typeflag: '3' }]],
        ['duplicate entry', [
            { name: 'SillyTavern-1.20.1/server.js', typeflag: '0', body: 'a' },
            { name: 'SillyTavern-1.20.1/server.js', typeflag: '0', body: 'b' },
        ]],
    ];

    for (const [label, records] of maliciousCases) {
        const archive = path.join(work, `${label.replace(/\s+/g, '-')}.tar.gz`);
        fs.writeFileSync(archive, buildRawTarGz(records));
        assert.throws(() => inspectVanillaStArchive(archive, { pin, verifyPin: false }), /unsafe|symlink|hardlink|duplicate|unsupported|traversal|absolute/i, label);
    }
});

test('fetchVanillaSt verifies upstream pax commit & treeDigest, caches deterministically, and rejects commit mismatch', async t => {
    const work = makeTempDir(t);
    const src = path.join(work, 'src');
    const { tree, pin } = createSyntheticVanillaStTree(src);
    const cache = path.join(work, 'cache');

    // Offline verify before fetch must fail with no network fallback.
    assert.throws(() => verifyVanillaSt({ cache, pin }), /missing|ENOENT/i);

    // Build synthetic upstream tarball with matching pax global header comment=<commit>.
    const goodUpstream = packDeterministicTarGz(tree.entries, {
        topDir: `SillyTavern-${pin.commit}`,
        paxComment: pin.commit,
    });
    const badCommitUpstream = packDeterministicTarGz(tree.entries, {
        topDir: `SillyTavern-${'1'.repeat(40)}`,
        paxComment: '1'.repeat(40),
    });

    // Reject mismatched upstream commit SHA.
    await assert.rejects(
        fetchVanillaSt({
            cache,
            pin,
            fetcher: async () => new Response(badCommitUpstream, { status: 200 }),
            verifyTagCommit: async () => pin.commit,
        }),
        /commit/i,
    );
    assert.equal(fs.existsSync(path.join(cache, pin.archiveName)), false);

    // Reject mismatched remote tag -> commit resolution.
    await assert.rejects(
        fetchVanillaSt({
            cache,
            pin,
            fetcher: async () => assert.fail('must not download if tag commit mismatches'),
            verifyTagCommit: async () => '2'.repeat(40),
        }),
        /commit/i,
    );

    // Succeed with matching commit + treeDigest and cache deterministically.
    const calls = [];
    const fetched = await fetchVanillaSt({
        cache,
        pin,
        fetcher: async url => {
            calls.push(url);
            return new Response(goodUpstream, { status: 200 });
        },
        verifyTagCommit: async () => pin.commit,
    });
    assert.equal(calls.length, 1);
    assert.ok(calls[0].includes(pin.commit));
    assert.equal(fetched.descriptor.version, '1.20.1');
    assert.equal(fetched.descriptor.upstreamCommit, pin.commit);
    assert.equal(fs.existsSync(path.join(cache, pin.archiveName)), true);

    // Second fetch hits verified cache with zero network.
    const cachedAgain = await fetchVanillaSt({
        cache,
        pin,
        fetcher: async () => assert.fail('should reuse verified cache'),
        verifyTagCommit: async () => assert.fail('should reuse verified cache'),
    });
    assert.equal(cachedAgain.descriptor.sha256, fetched.descriptor.sha256);

    // Offline verify passes and matches descriptor.
    const verified = verifyVanillaSt({ cache, pin });
    assert.deepEqual(verified, fetched.descriptor);
});

test('prepareVanillaStReleaseAsset preserves 1.x compatibility without flag, fails when required, and attaches verified archive', t => {
    const work = makeTempDir(t);
    const src = path.join(work, 'src');
    const { pin } = createSyntheticVanillaStTree(src);
    const archive = path.join(work, pin.archiveName);
    const descriptor = packVanillaSt({ source: src, output: archive, pin });
    const emptyCache = path.join(work, 'empty-cache');
    const releaseDir = path.join(work, 'release');
    fs.mkdirSync(releaseDir, { recursive: true });

    // Without --require-vanilla-st and without archive/cache -> returns null (1.x compatible).
    assert.equal(
        prepareVanillaStReleaseAsset({
            pin,
            cache: emptyCache,
            releaseDir,
            requireVanillaSt: false,
            envArchive: '',
        }),
        null,
    );

    // With --require-vanilla-st and missing archive -> throws.
    assert.throws(
        () => prepareVanillaStReleaseAsset({
            pin,
            cache: emptyCache,
            releaseDir,
            requireVanillaSt: true,
            envArchive: '',
        }),
        /required|missing/i,
    );

    // With explicit archive -> copies verified bytes into releaseDir and returns descriptor.
    const attached = prepareVanillaStReleaseAsset({
        pin,
        cache: emptyCache,
        archivePath: archive,
        releaseDir,
        requireVanillaSt: true,
    });
    assert.deepEqual(attached.descriptor, descriptor);
    assert.equal(attached.checksumLine, `${descriptor.sha256}  ${descriptor.archive}`);
    assert.equal(digest(fs.readFileSync(path.join(releaseDir, descriptor.archive))), descriptor.sha256);
});

test('verifyCoreDirectory supports release directories with and without vanillaSt and rejects tampering', t => {
    const work = makeTempDir(t);
    const src = path.join(work, 'src');
    const { pin } = createSyntheticVanillaStTree(src);
    const archive = path.join(work, pin.archiveName);
    const descriptor = packVanillaSt({ source: src, output: archive, pin });

    // 1. Legacy 1.x release without vanillaSt passes default verifyCoreDirectory.
    const legacy = createComponentReleaseFixture(t);
    verifyCoreDirectory(legacy.releaseDir, { commit: legacy.commit, componentsOnly: true });
    assert.throws(
        () => verifyCoreDirectory(legacy.releaseDir, { commit: legacy.commit, componentsOnly: true, requireVanillaSt: true }),
        /vanillaSt|Vanilla SillyTavern/i,
    );

    // 2. 2.0 release with valid vanillaSt passes verifyCoreDirectory & verifyBatch.
    const withVanilla = createComponentReleaseFixture(t, {
        vanillaStArchive: archive,
        vanillaStDescriptor: descriptor,
    });
    const checked = verifyCoreDirectory(withVanilla.releaseDir, {
        commit: withVanilla.commit,
        componentsOnly: true,
        requireVanillaSt: true,
    });
    assert.deepEqual(checked.product.vanillaSt, descriptor);

    // Also verify verifyBatch accepts a component acceptance receipt containing vanillaSt.
    const receipt = {
        schema: 'nora-core-components-acceptance/1',
        commit: withVanilla.commit,
        qualified: true,
        sourceGate: {
            checks: qualificationChecks.map(name => ({ name, status: 0, signal: null, error: null })),
            sourceDigest: 'c'.repeat(64),
        },
        inputs: { maintenance: 'd'.repeat(64) },
        files: files(withVanilla.releaseDir),
    };
    fs.writeFileSync(path.join(withVanilla.releaseDir, 'core-batch-acceptance.json'), JSON.stringify(receipt));
    verifyBatch(withVanilla.releaseDir, { commit: withVanilla.commit });

    // 3. Tampering archive bytes causes verifyCoreDirectory to fail.
    const tamperedBytes = createComponentReleaseFixture(t, {
        vanillaStArchive: archive,
        vanillaStDescriptor: descriptor,
    });
    fs.appendFileSync(path.join(tamperedBytes.releaseDir, descriptor.archive), 'corrupt');
    assert.throws(
        () => verifyCoreDirectory(tamperedBytes.releaseDir, { commit: tamperedBytes.commit, componentsOnly: true }),
        /size|checksum/i,
    );

    // 4. Missing archive file causes verifyCoreDirectory to fail.
    const missingFile = createComponentReleaseFixture(t, {
        vanillaStArchive: archive,
        vanillaStDescriptor: descriptor,
    });
    fs.rmSync(path.join(missingFile.releaseDir, descriptor.archive));
    assert.throws(
        () => verifyCoreDirectory(missingFile.releaseDir, { commit: missingFile.commit, componentsOnly: true }),
        /ENOENT/i,
    );

    // 5. Malformed descriptor (bad schema / bad packageLockSha256 / bad archive name) fails.
    for (const [label, mutate] of [
        ['schema', v => { v.schema = 'wrong/1'; }],
        ['packageLockSha256', v => { v.packageLockSha256 = 'not-a-hash'; }],
        ['archive traversal', v => { v.archive = '../evil.tar.gz'; }],
        ['commit', v => { v.upstreamCommit = 'short'; }],
    ]) {
        const malformed = createComponentReleaseFixture(t, {
            vanillaStArchive: archive,
            vanillaStDescriptor: descriptor,
        });
        const manifestFile = path.join(malformed.releaseDir, 'release-manifest.json');
        const m = json(manifestFile);
        mutate(m.vanillaSt);
        fs.writeFileSync(manifestFile, JSON.stringify(m, null, 2) + '\n');
        assert.throws(
            () => verifyCoreDirectory(malformed.releaseDir, { commit: malformed.commit, componentsOnly: true }),
            /vanillaSt|Vanilla|schema|descriptor|archive|commit|sha256/i,
            label,
        );
    }

    // 6. Missing vanillaSt entry in SHA256SUMS fails.
    const missingSum = createComponentReleaseFixture(t, {
        vanillaStArchive: archive,
        vanillaStDescriptor: descriptor,
    });
    const sumsFile = path.join(missingSum.releaseDir, 'SHA256SUMS');
    fs.writeFileSync(
        sumsFile,
        fs.readFileSync(sumsFile, 'utf8')
            .split('\n')
            .filter(line => !line.includes(descriptor.archive))
            .join('\n'),
    );
    assert.throws(
        () => verifyCoreDirectory(missingSum.releaseDir, { commit: missingSum.commit, componentsOnly: true }),
        /SHA256SUMS/i,
    );
});

test('core-build.yml and core-ci.yml fetch official SillyTavern 1.20.1 before core-source-gate and component builds', () => {
    const workflow = fs.readFileSync(path.join(root, '.github/workflows/core-build.yml'), 'utf8');
    const fetchIdx = workflow.indexOf('node tooling/vanilla-st-input.mjs fetch');
    const gateIdx = workflow.indexOf('node tooling/checks/core-source-gate.mjs');
    const buildIdx = workflow.indexOf('node tooling/release/build-core-components.mjs');
    assert.ok(workflow.includes('Fetch and verify official SillyTavern 1.20.1 input'), 'core-build.yml step name must reference 1.20.1');
    assert.ok(fetchIdx >= 0, 'core-build.yml must run node tooling/vanilla-st-input.mjs fetch');
    assert.ok(gateIdx > fetchIdx, 'vanilla-st fetch must run before core-source-gate.mjs in core-build.yml');
    assert.ok(buildIdx > fetchIdx, 'vanilla-st fetch must run before build-core-components.mjs');
    const buildLine = workflow.slice(buildIdx).split('\n')[0];
    assert.ok(buildLine.includes('--require-vanilla-st'), 'core-build.yml must pass --require-vanilla-st to build-core-components.mjs');

    const ciWorkflow = fs.readFileSync(path.join(root, '.github/workflows/core-ci.yml'), 'utf8');
    const ciFetchIdx = ciWorkflow.indexOf('node tooling/vanilla-st-input.mjs fetch');
    const ciGateIdx = ciWorkflow.indexOf('node tooling/checks/core-source-gate.mjs');
    assert.ok(ciWorkflow.includes('Fetch and verify official SillyTavern 1.20.1 input'), 'core-ci.yml step name must reference 1.20.1');
    assert.ok(ciFetchIdx >= 0, 'core-ci.yml must run node tooling/vanilla-st-input.mjs fetch');
    assert.ok(ciGateIdx > ciFetchIdx, 'vanilla-st fetch must run before core-source-gate.mjs in core-ci.yml');
});

test('package-release.mjs fails fast when --require-vanilla-st is set and archive is absent', t => {
    const emptyCache = makeTempDir(t, 'empty-vst-cache-');
    const result = spawnSync(
        process.execPath,
        [path.join(root, 'tooling/release/package-release.mjs'), '--candidate', '--require-vanilla-st'],
        {
            cwd: root,
            encoding: 'utf8',
            env: { ...process.env, NORA_VANILLA_ST_CACHE: emptyCache, NORA_VANILLA_ST_ARCHIVE: '' },
            timeout: 30000,
        },
    );
    assert.notEqual(result.status, 0);
    assert.match(`${result.stdout}\n${result.stderr}`, /Vanilla SillyTavern|vanilla-st-input/i);
});

test('vanilla-st-input.mjs and build-core-components.mjs CLI validate arguments and reject missing/tampered inputs', t => {
    const emptyCache = makeTempDir(t, 'cli-vst-cache-');
    const verifyMissing = spawnSync(
        process.execPath,
        [path.join(root, 'tooling/vanilla-st-input.mjs'), 'verify', '--cache', emptyCache],
        { cwd: root, encoding: 'utf8', env: { ...process.env, NORA_VANILLA_ST_ARCHIVE: '' }, timeout: 15000 },
    );
    assert.notEqual(verifyMissing.status, 0);
    assert.match(`${verifyMissing.stdout}\n${verifyMissing.stderr}`, /missing/i);

    const badComponentArgs = spawnSync(
        process.execPath,
        [path.join(root, 'tooling/release/build-core-components.mjs'), '--output', path.join(emptyCache, 'out'), '--unknown-flag'],
        { cwd: root, encoding: 'utf8', timeout: 15000 },
    );
    assert.notEqual(badComponentArgs.status, 0);
    assert.match(`${badComponentArgs.stdout}\n${badComponentArgs.stderr}`, /build-core-components\.mjs/i);
});

test('v3.x version, compatibility declaration, and offline component-only packaging/sealing pipeline succeed with zero launcher zips', async t => {
    const versionText = fs.readFileSync(path.join(root, 'app/.tavern-release-version'), 'utf8').trim();
    assert.match(versionText, /^3\.\d+\.\d+(?:-beta\.\d+)?$/);
    const expectedTag = `v${versionText}`;
    const expectedChannel = versionText.includes('-beta.') ? 'beta' : 'stable';
    const otherChannel = expectedChannel === 'beta' ? 'stable' : 'beta';

    const compat = readPublicationCompatibility(root, { versions: { tavern: versionText }, launcherVersion: '2.2.9' }, { candidate: true });
    assert.equal(compat.compatibilityFile, `tooling/release/compatibility/${expectedTag}.json`);
    assert.equal(compat.updateCompatibility.schema, 'nora-core-launcher-compatibility/1');
    assert.equal(compat.updateCompatibility.coreVersion, versionText);
    assert.deepEqual(compat.updateCompatibility.launcherVersions, ['2.2.9']);
    assert.deepEqual(compat.updateCompatibility.previousCoreVersions, ['2.7.3', '2.6.5']);
    assert.deepEqual(compat.updateCompatibility.capabilities, {
        operationSchema: 'nora-operation/1',
        executorProtocol: 'nora-operation-executor/1',
        telemetrySchema: 3,
        faultSchema: 2,
    });
    assert.equal(releasePublicationTag({ versions: { tavern: versionText } }), expectedTag);

    const work = makeTempDir(t, 'v3-beta-pipeline-');
    const cachedArchive = path.join(root, '.cache/vanilla-st', readVanillaStPin(root).pin.archiveName);
    const hasCachedVanillaSt = fs.existsSync(cachedArchive);

    const releaseRoot = path.join(root, 'release');
    fs.mkdirSync(releaseRoot, { recursive: true });
    const beforeReleases = new Set(fs.readdirSync(releaseRoot));
    const packagerArgs = [
        path.join(root, 'tooling/release/package-release.mjs'),
        '--candidate',
        '--components-only',
        '--offline',
        ...(hasCachedVanillaSt ? ['--require-vanilla-st', '--vanilla-st-archive', cachedArchive] : []),
    ];
    const result = spawnSync(
        process.execPath,
        packagerArgs,
        { cwd: root, encoding: 'utf8', timeout: 120000 },
    );
    const createdDirs = fs.readdirSync(releaseRoot).filter(name => !beforeReleases.has(name));
    t.after(() => {
        for (const name of createdDirs) fs.rmSync(path.join(releaseRoot, name), { recursive: true, force: true });
    });
    assert.equal(result.status, 0, `package-release failed:\n${result.stdout}\n${result.stderr}`);
    assert.equal(createdDirs.length, 1);

    const builtDir = path.join(releaseRoot, createdDirs[0]);
    const builtNames = fs.readdirSync(builtDir);
    assert.equal(builtNames.some(name => /Nora-Tavern-Launcher.*\.zip$/i.test(name)), false, 'component build must contain 0 launcher zips');
    assert.equal(builtNames.some(name => /^nora-launcher-.*\.json$/i.test(name)), false, 'component build must contain 0 launcher manifests');
    assert.equal(builtNames.includes('legacy-app-delivery.json'), false, 'component build must not attach legacy-app-delivery.json');

    const builtManifest = json(path.join(builtDir, 'release-manifest.json'));
    assert.equal(builtManifest.schema, 'tavern-release/v2');
    assert.equal(builtManifest.versions.tavern, versionText);
    assert.equal(builtManifest.legacyAppDelivery, undefined);
    assert.equal(builtManifest.bootstrap?.minimumLauncherVersion, '2.2.9');
    assert.ok(builtManifest.archives.app && builtManifest.archives.ops && builtManifest.archives['nora-mcp']);
    if (hasCachedVanillaSt) {
        assert.equal(builtManifest.vanillaSt?.version, '1.20.1');
    }
    verifyCoreDirectory(builtDir, {
        commit: builtManifest.commit,
        allowCandidate: true,
        componentsOnly: true,
        requireVanillaSt: hasCachedVanillaSt,
    });

    // Mirror build-core-components.mjs -> verifyBatch -> prepareDistribution -> sealPublication -> executePublication(seal)
    // in an isolated temp batch directory (normalizing candidate/dirty flags for offline publication verification).
    const batchDir = path.join(work, 'core-batch');
    fs.mkdirSync(batchDir, { recursive: true });
    for (const entry of fs.readdirSync(builtDir, { withFileTypes: true })) {
        assert.ok(entry.isFile());
        fs.copyFileSync(path.join(builtDir, entry.name), path.join(batchDir, entry.name));
    }
    const sealedManifest = { ...builtManifest, candidate: false, dirty: false };
    const extraChecksums = [];
    if (!hasCachedVanillaSt) {
        const syntheticSrc = path.join(work, 'synthetic-vst-src');
        const { pin: syntheticPin } = createSyntheticVanillaStTree(syntheticSrc);
        const syntheticArchive = path.join(batchDir, syntheticPin.archiveName);
        const syntheticDesc = packVanillaSt({ source: syntheticSrc, output: syntheticArchive, pin: syntheticPin });
        sealedManifest.vanillaSt = syntheticDesc;
        extraChecksums.push(`${syntheticDesc.sha256}  ${syntheticDesc.archive}`);
    }
    const sealedManifestBytes = Buffer.from(JSON.stringify(sealedManifest, null, 2) + '\n');
    fs.writeFileSync(path.join(batchDir, 'release-manifest.json'), sealedManifestBytes);
    const sumsPath = path.join(batchDir, 'SHA256SUMS');
    const updatedSums = [
        ...fs.readFileSync(sumsPath, 'utf8')
            .split(/\r?\n/)
            .filter(Boolean)
            .map(line => line.endsWith('  release-manifest.json') ? `${digest(sealedManifestBytes)}  release-manifest.json` : line),
        ...extraChecksums,
    ];
    fs.writeFileSync(sumsPath, updatedSums.join('\n') + '\n');

    const acceptanceReceipt = {
        schema: 'nora-core-components-acceptance/1',
        commit: sealedManifest.commit,
        qualified: true,
        sourceGate: {
            checks: qualificationChecks.map(name => ({ name, status: 0, signal: null, error: null })),
            sourceDigest: sealedManifest.sourceDigest,
        },
        inputs: { maintenance: sealedManifest.externalInputs.maintenance.pinSha256 },
        files: files(batchDir),
    };
    fs.writeFileSync(path.join(batchDir, 'core-batch-acceptance.json'), JSON.stringify(acceptanceReceipt, null, 2) + '\n');

    verifyBatch(batchDir, { commit: sealedManifest.commit });
    const stateDir = path.join(work, 'state');
    const discoveryDir = path.join(stateDir, 'discovery');
    const distribution = await prepareDistribution({
        root: batchDir,
        output: discoveryDir,
        tag: expectedTag,
        commit: sealedManifest.commit,
        body: `Nora Tavern ${versionText} cloud core preview`,
    });
    assert.equal(distribution.plan.channel, expectedChannel);
    assert.equal(distribution.plan.mode, 'components');
    assert.equal(distribution.release.prerelease, expectedChannel === 'beta');
    assert.equal(fs.existsSync(path.join(discoveryDir, `channels/${expectedChannel}.json`)), true);
    assert.equal(fs.existsSync(path.join(discoveryDir, `channels/${otherChannel}.json`)), false);
    assert.equal(distribution.release.assets.filter(a => /Nora-Tavern-Launcher.*\.zip$/i.test(a.name)).length, 0);

    const sealed = await sealPublication(distribution, {
        root: batchDir,
        stateDir,
        repository: 'LoveMaker-art/noras-tavern',
        sourceRun: 'local',
        destinations: ['github', 'jihulab'],
    });
    const finalState = await executePublication(sealed, { stage: 'seal', log: () => {} });
    assert.equal(finalState.status, 'sealed');
    assert.deepEqual(sealed.plan.objects.filter(o => o.phase === 'channel').map(o => o.key), [`channels/${expectedChannel}.json`]);
});
