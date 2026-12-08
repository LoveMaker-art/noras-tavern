import { describe } from 'node:test';

// Await each domain block so its hooks and global fixtures finish before the next.

// nora-world-phase0-diagnostics.test.mjs
await describe("world phase0 diagnostics", async () => {
    const { default: assert } = await import("node:assert/strict");
    const { default: fs } = await import("node:fs");
    const { default: test } = await import("node:test");
    const { fileURLToPath } = await import("node:url");

    const { auditWorldArchitecture } = await import("../../../../ops/scripts/audit-world-architecture.mjs");

    const fixture = JSON.parse(fs.readFileSync(
        new URL('./fixtures/nora-world-phase0/known-failures.json', import.meta.url),
        'utf8',
    ));

    test('the architecture audit proves every Phase 0 failure has a current resolution seam', () => {
        const audit = auditWorldArchitecture(fileURLToPath(new URL('../../../..', import.meta.url)));
        const expectedIds = fixture.scenarios.map(scenario => scenario.id).sort();
        const auditedIds = audit.findings.map(finding => finding.id).sort();

        assert.deepEqual(auditedIds, expectedIds);
        assert.equal(audit.resolved, audit.total);
        for (const finding of audit.findings) {
            assert.equal(finding.resolved, true, `${finding.id} has no complete resolution evidence`);
            assert.ok(finding.evidence.length > 0, `${finding.id} must cite current source evidence`);
        }
    });

    test('every known failure defines an observable target outcome', () => {
        assert.equal(fixture.schema, 'nora-world-phase0-known-failures/v1');
        assert.equal(fixture.scenarios.length, 4);
        for (const scenario of fixture.scenarios) {
            assert.ok(scenario.runtime_observation.length > 20);
            assert.ok(scenario.target_outcome.length > 20);
        }
    });
});

// nora-world-phase6-boundary.test.mjs
await describe("world phase6 boundary", async () => {
    const { default: assert } = await import("node:assert/strict");
    const { default: fs } = await import("node:fs");
    const { default: path } = await import("node:path");
    const { default: test } = await import("node:test");

    const engineRoot = path.resolve(import.meta.dirname, '..');
    const appRoot = path.resolve(engineRoot, '../..');
    const projectRoot = path.resolve(appRoot, '..');
    const read = filePath => fs.readFileSync(filePath, 'utf8');

    test('only World Core v2 owns World writes after legacy migration', () => {
        for (const relativePath of [
            'src/nora-world-registry.js',
            'src/nora-import-registry.js',
            'src/endpoints/nora-imports.js',
            'src/migrate-nora-world-registry.js',
            'public/scripts/nora-worlds/world-registry-client.js',
        ]) {
            assert.equal(fs.existsSync(path.join(engineRoot, relativePath)), false, `${relativePath} must be retired`);
        }

        const startup = read(path.join(engineRoot, 'src/server-startup.js'));
        for (const retiredPath of [
            'src/endpoints/nora-worlds.js',
            'src/nora-world-core/legacy-world-reader.js',
            'public/scripts/nora-worlds/world-runtime.js',
            'public/scripts/nora-worlds/legacy-world-reader-client.js',
        ]) assert.equal(fs.existsSync(path.join(engineRoot, retiredPath)), false, `${retiredPath} must stay offline`);
        const migrationPath = path.join(engineRoot, 'src/nora-world-core/legacy-migration.js');
        assert.equal(fs.existsSync(migrationPath), true, 'offline migration must remain available');
        const migration = read(migrationPath);
        assert.match(migration, /export async function migrateLegacyWorlds/);
        assert.doesNotMatch(migration, /express\.Router|app\.use\(/, 'migration must not register an online request path');
        const creationController = read(path.join(appRoot, 'native-extensions/nora-ui/world-creation-controller.js'));
        const worldClient = read(path.join(engineRoot, 'public/scripts/nora-worlds/world-core-client.js'));

        assert.doesNotMatch(startup, /noraImports|\/api\/nora-imports/);
        assert.doesNotMatch(creationController, /runtime\.importCharacter|worldRuntime\.create\(|openWorldLibrarySheet/);
        assert.match(creationController, /worldRuntime\.importCard/);
        assert.match(creationController, /worldRuntime\.createBlank/);
        assert.match(worldClient, /\/api\/nora-worlds-v2/);
        assert.match(worldClient, /\/imports/);
        assert.doesNotMatch(worldClient, /\/api\/nora-imports/);
    });

    test('World lists never reconstruct product identity from recent chats', () => {
        const uiStore = read(path.join(appRoot, 'native-extensions/nora-ui/ui-store.js'));
        const worldController = read(path.join(appRoot, 'native-extensions/nora-ui/world-controller.js'));
        const v2Runtime = read(path.join(engineRoot, 'public/scripts/nora-worlds/world-core-runtime.js'));

        assert.doesNotMatch(uiStore, /recentWorlds|replaceRecentWorlds/);
        assert.doesNotMatch(worldController, /recentWorlds|listRecentWorlds|__NORA_CHATS_PROMISE__/);
        assert.match(v2Runtime, /manifests = await client\.list\(\)/);
    });

    test('Story Profile and migration tooling consume authoritative v2 Worlds with an auditable read-only fallback', () => {
        const storyProfile = read(path.join(engineRoot, 'src/nora-story-profile.js'));
        const migration = read(path.join(engineRoot, 'src/nora-world-core/legacy-migration.js'));
        const migrationCli = read(path.join(projectRoot, 'ops/scripts/migrate-nora-worlds-v2.mjs'));

        assert.match(storyProfile, /resolveNoraWorldCore/);
        assert.doesNotMatch(storyProfile, /NoraWorldRegistry|nora-world-registry/);
        for (const category of [
            'duplicate_binding',
            'same_source_multiple_worlds',
            'orphan_card',
            'orphan_chat',
            'missing_runtime_card',
            'missing_chat',
            'missing_worldbook',
            'empty_chat',
            'corrupt_record',
        ]) assert.match(migration, new RegExp(category));
        assert.match(migration, /NORA_WORLD_NEEDS_REPAIR/);
        assert.match(migrationCli, /--apply requires --backup-root/);
        assert.match(migrationCli, /never deletes legacy data/i);
    });
});

// nora-world-legacy-migration.test.mjs
await describe("world legacy migration", async () => {
    const { default: assert } = await import("node:assert/strict");
    const { default: crypto } = await import("node:crypto");
    const { default: fs } = await import("node:fs/promises");
    const { default: os } = await import("node:os");
    const { default: path } = await import("node:path");
    const { default: test } = await import("node:test");

    const { migrateLegacyWorlds } = await import("../src/nora-world-core/legacy-migration.js");
    const { WorldStore } = await import("../src/nora-world-core/store.js");

    function sha256(value) {
        return crypto.createHash('sha256').update(value).digest('hex');
    }

    async function fixture(t) {
        const root = await fs.mkdtemp(path.join(os.tmpdir(), 'nora-world-migration-'));
        t.after(() => fs.rm(root, { recursive: true, force: true }));
        const directories = Object.fromEntries(['characters', 'chats', 'worlds', 'nora-worlds', 'nora-world-core']
            .map(name => [name === 'nora-worlds' ? 'noraWorlds' : name === 'nora-world-core' ? 'worldCore' : name, path.join(root, name)]));
        directories.root = root;
        await Promise.all(Object.values(directories).filter(value => value !== root).map(directory => fs.mkdir(directory, { recursive: true })));
        return directories;
    }

    async function writeCard(directories, avatar, content = avatar) {
        const buffer = Buffer.from(content);
        await fs.writeFile(path.join(directories.characters, avatar), buffer);
        return sha256(buffer);
    }

    async function writeChat(directories, avatar, chatId, worldId, { messages = ['hello'], worldbook = '' } = {}) {
        const directory = path.join(directories.chats, avatar.replace(/\.png$/i, ''));
        await fs.mkdir(directory, { recursive: true });
        const header = {
            user_name: 'User',
            character_name: avatar.replace(/\.png$/i, ''),
            create_date: '2026-08-01T00:00:00.000Z',
            chat_metadata: {
                nora_world: { id: worldId, version: 1, name: worldId, persona: { name: 'User', description: '' } },
                ...(worldbook ? { world_info: worldbook } : {}),
            },
        };
        const lines = [header, ...messages.map((mes, index) => ({
            name: index % 2 ? 'User' : 'Character',
            is_user: index % 2 === 1,
            is_system: false,
            mes,
        }))];
        await fs.writeFile(path.join(directory, `${chatId}.jsonl`), `${lines.map(value => JSON.stringify(value)).join('\n')}\n`);
    }

    async function writeRegistry(directories, fileName, {
        id,
        avatar,
        chatId,
        sourceSha,
        worldbooks = [],
    } = {}) {
        const document = {
            schema: 'nora-world/v1',
            id,
            name: id,
            persona: { name: 'User', description: '' },
            runtime: { character_avatar: avatar, chat_id: chatId, worldbook_names: worldbooks },
            ownership: { character_card: false, worldbooks: [] },
            source: { sha256: sourceSha, file_name: avatar, format: 'png' },
            created_at: '2026-08-01T00:00:00.000Z',
            updated_at: '2026-08-02T00:00:00.000Z',
        };
        await fs.writeFile(path.join(directories.noraWorlds, fileName), JSON.stringify(document));
    }

    const inspectCard = async (filePath) => ({
        sha256: sha256(await fs.readFile(filePath)),
        declaredCapabilities: path.basename(filePath).startsWith('normal') ? ['mvu', 'regex'] : [],
    });

    test('classifies legacy registry and chat evidence without merging conflicts or treating same-source Worlds as duplicates', async (t) => {
        const directories = await fixture(t);
        const sharedSource = await writeCard(directories, 'normal-a.png', 'same-card-source');
        await writeCard(directories, 'normal-b.png', 'same-card-source');
        await writeCard(directories, 'duplicate.png', 'duplicate-card');
        await writeCard(directories, 'chat-only.png', 'chat-only-card');
        await writeCard(directories, 'unused.png', 'not-a-world');
        await fs.writeFile(path.join(directories.worlds, 'Known Book.json'), '{}');

        await writeChat(directories, 'normal-a.png', 'chat-a', 'world:normal-a', { worldbook: 'Known Book' });
        await writeChat(directories, 'normal-b.png', 'chat-b', 'world:normal-b');
        await writeChat(directories, 'duplicate.png', 'same-chat', 'world:duplicate-a');
        await writeChat(directories, 'chat-only.png', 'empty-chat', 'world:chat-only', { messages: [] });

        await writeRegistry(directories, 'normal-a.json', {
            id: 'world:normal-a', avatar: 'normal-a.png', chatId: 'chat-a', sourceSha: sharedSource, worldbooks: ['Known Book'],
        });
        await writeRegistry(directories, 'normal-b.json', {
            id: 'world:normal-b', avatar: 'normal-b.png', chatId: 'chat-b', sourceSha: sharedSource,
        });
        await writeRegistry(directories, 'duplicate-a.json', {
            id: 'world:duplicate-a', avatar: 'duplicate.png', chatId: 'same-chat', sourceSha: sha256('duplicate-card'),
        });
        await writeRegistry(directories, 'duplicate-b.json', {
            id: 'world:duplicate-b', avatar: 'duplicate.png', chatId: 'same-chat', sourceSha: sha256('duplicate-card'),
        });
        await writeRegistry(directories, 'missing.json', {
            id: 'world:missing', avatar: 'missing.png', chatId: 'missing-chat', sourceSha: '', worldbooks: ['Missing Book'],
        });
        await fs.writeFile(path.join(directories.noraWorlds, 'corrupt.json'), '{not-json');

        const report = await migrateLegacyWorlds({
            directories,
            worldCoreRoot: directories.worldCore,
            inspectCard,
            now: () => '2026-08-29T00:00:00.000Z',
        });

        assert.equal(report.mode, 'analyze');
        assert.equal(report.summary.candidate_worlds, 6);
        assert.deepEqual(report.categories.same_source_multiple_worlds.find(group => group.includes('world:normal-a')), [
            'world:normal-a',
            'world:normal-b',
        ]);
        assert.deepEqual(report.categories.duplicate_binding.find(group => group.includes('world:duplicate-a')), [
            'world:duplicate-a',
            'world:duplicate-b',
        ]);
        assert.ok(report.categories.orphan_chat.includes('world:chat-only'));
        assert.ok(report.categories.empty_chat.includes('world:chat-only'));
        assert.ok(report.categories.orphan_card.includes('unused.png'));
        assert.ok(report.categories.missing_runtime_card.includes('world:missing'));
        assert.ok(report.categories.missing_chat.includes('world:missing'));
        assert.ok(report.categories.missing_worldbook.includes('world:missing'));
        assert.equal(report.categories.corrupt_record.some(item => item.file.endsWith('corrupt.json')), true);
        assert.equal(report.worlds.find(world => world.world_id === 'world:normal-a').disposition, 'normal');
        assert.equal(report.worlds.find(world => world.world_id === 'world:normal-b').disposition, 'normal');
        assert.equal(report.worlds.find(world => world.world_id === 'world:duplicate-a').disposition, 'needs_repair');
        assert.equal(report.worlds.find(world => world.world_id === 'world:missing').disposition, 'needs_repair');
        assert.deepEqual(report.reconciliation.unexplained, []);
    });

    test('applies additive v2 manifests idempotently and produces a complete v1/v2 reconciliation', async (t) => {
        const directories = await fixture(t);
        const sourceSha = await writeCard(directories, 'legacy.png', 'legacy-card');
        await writeChat(directories, 'legacy.png', 'legacy-chat', 'world:legacy');
        await writeRegistry(directories, 'legacy.json', {
            id: 'world:legacy', avatar: 'legacy.png', chatId: 'legacy-chat', sourceSha,
        });
        const reportPath = path.join(directories.worldCore, 'migrations', 'report.json');

        const first = await migrateLegacyWorlds({
            directories,
            worldCoreRoot: directories.worldCore,
            apply: true,
            reportPath,
            inspectCard,
            now: () => '2026-08-29T00:00:00.000Z',
        });
        assert.deepEqual(first.migration.applied, ['world:legacy']);
        assert.deepEqual(first.migration.session_projections_applied, ['world:legacy']);
        assert.deepEqual(first.migration.session_projections_already_present, []);
        assert.deepEqual(first.reconciliation.missing_in_v2, []);
        assert.deepEqual(first.reconciliation.binding_mismatch, []);
        assert.deepEqual(first.reconciliation.unexplained, []);

        const store = new WorldStore({ root: directories.worldCore });
        const [manifest] = await store.list();
        assert.equal(manifest.world_id, 'world:legacy');
        assert.equal(manifest.lifecycle.status, 'READY');
        assert.deepEqual(manifest.capabilities.declared, []);
        assert.deepEqual(manifest.runtime_card.binding, { avatar: 'legacy.png' });
        assert.deepEqual(manifest.sessions.items[0].binding, { avatar: 'legacy.png', chat_id: 'legacy-chat' });
        const migratedChatPath = path.join(directories.chats, 'legacy', 'legacy-chat.jsonl');
        const migratedHeader = JSON.parse((await fs.readFile(migratedChatPath, 'utf8')).split('\n', 1)[0]);
        assert.equal(
            migratedHeader.chat_metadata.nora_session.id,
            manifest.sessions.default_session_id,
            'migration must project the authoritative Story Session identity into the bound chat',
        );

        const second = await migrateLegacyWorlds({
            directories,
            worldCoreRoot: directories.worldCore,
            apply: true,
            inspectCard,
            now: () => '2026-08-29T00:01:00.000Z',
        });
        assert.deepEqual(second.migration.applied, []);
        assert.deepEqual(second.migration.already_present, ['world:legacy']);
        assert.deepEqual(second.migration.session_projections_applied, []);
        assert.deepEqual(second.migration.session_projections_already_present, ['world:legacy']);
        assert.equal(second.summary.v2_after, 1);
        assert.deepEqual(second.reconciliation.unexplained, []);
        assert.equal(JSON.parse(await fs.readFile(reportPath, 'utf8')).schema, 'nora-world-migration/v1');
    });

    test('never overwrites an existing v2 World when its legacy binding disagrees', async (t) => {
        const directories = await fixture(t);
        const sourceSha = await writeCard(directories, 'legacy.png', 'legacy-card');
        await writeChat(directories, 'legacy.png', 'legacy-chat', 'world:legacy');
        await writeRegistry(directories, 'legacy.json', {
            id: 'world:legacy', avatar: 'legacy.png', chatId: 'legacy-chat', sourceSha,
        });
        const store = new WorldStore({ root: directories.worldCore });
        await store.put({
            schema_version: 2,
            world_id: 'world:legacy',
            revision: 0,
            name: 'Existing v2',
            persona: { name: '', description: '' },
            lifecycle: { status: 'READY', error: null },
            source: { type: 'manual', sha256: '', original_name: '', format: '' },
            runtime_card: { resource_id: 'resource:existing', engine: 'sillytavern', binding: { avatar: 'other.png' }, ownership: 'external' },
            sessions: {
                default_session_id: 'session:existing',
                items: [{ session_id: 'session:existing', engine: 'sillytavern', binding: { avatar: 'other.png', chat_id: 'other-chat' }, opening_state: 'empty' }],
            },
            knowledge: [],
            capabilities: { declared: [], status: 'READY', items: {} },
            created_at: '2026-08-01T00:00:00.000Z',
            updated_at: '2026-08-01T00:00:00.000Z',
        }, { expectedRevision: 0 });

        const report = await migrateLegacyWorlds({
            directories,
            worldCoreRoot: directories.worldCore,
            apply: true,
            store,
            inspectCard,
            now: () => '2026-08-29T00:00:00.000Z',
        });
        assert.deepEqual(report.migration.applied, []);
        assert.deepEqual(report.reconciliation.binding_mismatch, ['world:legacy']);
        assert.deepEqual(report.reconciliation.unexplained, [{ world_id: 'world:legacy', reason: 'v1_v2_binding_mismatch' }]);
        assert.equal((await store.get('world:legacy')).runtime_card.binding.avatar, 'other.png');
    });
});
