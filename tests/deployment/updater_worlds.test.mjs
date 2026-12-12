import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { verifyWorlds } from '../updater/verify-worlds.mjs';

const FIXTURE_WORLD_STORE = `import path from 'node:path';
export class WorldStore {
    constructor({ root, fileSystem }) {
        this.root = root;
        this.fs = fileSystem;
        this.worlds = [];
    }
    async load() {
        const worldsDir = path.join(this.root, 'worlds');
        const entries = (await this.fs.readdir(worldsDir)).filter(name => name.endsWith('.json')).sort();
        this.worlds = [];
        for (const name of entries) {
            const file = path.join(worldsDir, name);
            try {
                const parsed = JSON.parse(await this.fs.readFile(file, 'utf8'));
                if (!parsed || typeof parsed.world_id !== 'string' || !Array.isArray(parsed.sessions?.items)) {
                    throw new Error('Invalid world manifest');
                }
                this.worlds.push(parsed);
            } catch {
                await this.fs.rename(file, path.join(this.root, 'quarantine/worlds', name));
            }
        }
    }
    async list() {
        return this.worlds;
    }
}
`;

async function fixture(t) {
    const base = await fs.mkdtemp(path.join(os.tmpdir(), 'update-worlds-'));
    t.after(() => fs.rm(base, { recursive: true, force: true }));
    const app = path.join(base, 'app');
    const storeFile = path.join(app, 'engine/sillytavern/src/nora-world-core/store.js');
    await fs.mkdir(path.dirname(storeFile), { recursive: true });
    await fs.writeFile(storeFile, FIXTURE_WORLD_STORE);
    const native = path.join(base, 'native');
    const root = path.join(native, 'default-user/nora-world-core');
    await fs.mkdir(path.join(root, 'worlds'), { recursive: true });
    await fs.mkdir(path.join(root, 'quarantine/worlds'), { recursive: true });
    await fs.writeFile(path.join(root, 'worlds/world-fixture.json'), JSON.stringify({
        world_id: 'world:fixture',
        name: 'Fixture',
        sessions: {
            default_session_id: 'session:fixture',
            items: [{ session_id: 'session:fixture' }],
        },
    }, null, 2) + '\n');
    return { app, native, root };
}

test('verification reads existing worlds and sessions using the product loader', async t => {
    const { app, native, root } = await fixture(t);
    const files = await fs.readdir(path.join(root, 'worlds'));
    const bytes = await fs.readFile(path.join(root, 'worlds', files[0]));
    const result = await verifyWorlds(app, native);
    assert.equal(result['default-user'].length, 1);
    assert.equal(result['default-user'][0].sessions.length, 1);
    assert.deepEqual(await fs.readFile(path.join(root, 'worlds', files[0])), bytes);
});

test('incompatible worlds fail verification without moving or rewriting the file', async t => {
    const { app, native, root } = await fixture(t);
    const file = path.join(root, 'worlds/broken.json');
    await fs.writeFile(file, '{broken');
    const quarantine = await fs.readdir(path.join(root, 'quarantine/worlds'));
    await assert.rejects(verifyWorlds(app, native), /World validation failed/);
    assert.equal(await fs.readFile(file, 'utf8'), '{broken');
    assert.deepEqual(await fs.readdir(path.join(root, 'quarantine/worlds')), quarantine);
});

test('every account is verified, not only default-user', async t => {
    const { app, native, root } = await fixture(t);
    await fs.cp(path.dirname(root), path.join(native, 'second-user'), { recursive: true });
    assert.deepEqual(Object.keys(await verifyWorlds(app, native)).sort(), ['default-user', 'second-user']);
});
