import { describe } from 'node:test';

// Await each domain block so its hooks and global fixtures finish before the next.

// nora-story-profile-progress.test.mjs
await describe("story profile progress", async () => {
    const { default: assert } = await import("node:assert/strict");
    const { default: fs } = await import("node:fs");
    const { default: os } = await import("node:os");
    const { default: path } = await import("node:path");
    const { default: test } = await import("node:test");
    const { loadStoryProfileCard, loadStoryProfileStoryProgress } = await import("../src/nora-story-profile.js");

    function fixture(t) {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nora-profile-story-progress-'));
        t.after(() => fs.rmSync(root, { recursive: true, force: true }));
        const worlds = Array.from({ length: 5 }, (_, index) => ({ world_id: `w${index}`, name: `世界${index}`,
            runtime_card: { binding: { avatar: `card${index}.png` } },
            sessions: { default_session_id: `s${index}`, items: [{ session_id: `s${index}`, name: `会话${index}` }] } }));
        worlds[0].sessions.items.push({ session_id: 's0-alternate', name: '另一分支' });
        const progress = worlds.flatMap(world => world.sessions.items.map(session => ({ world_id: world.world_id, world_name: world.name,
            session_id: session.session_id, session_name: session.name, status: 'ready', summary_status: 'prepared',
            total_turns: 25, covered_turns: 20, timeline: ['已保存的剧情'], open_threads: ['待解线索'],
            uncovered: { from_user_turn: 21, to_user_turn: 25, count: 5 }, message_count: 51, covered_message_count: 41,
            history_signature: 'sha256-fixture', summary_id: 'summary-fixture' })));
        const directories = { root, chats: path.join(root, 'chats') };
        const profile = { schema_version: 1, revision: 4, preferences: [{ text: '原有已确认口味', status: 'confirmed' }],
            stats: { event_count: 9 }, recent_timeline: [{ change: '旧学习事件，必须保留' }], shared_story_memory: progress.slice(0, 3) };
        const eras = [{ event_count: 6, summary: '旧阶段档案，必须保留' }];
        fs.writeFileSync(path.join(root, 'story_profile.json'), JSON.stringify(profile));
        fs.writeFileSync(path.join(root, 'profile_eras.json'), JSON.stringify(eras));
        fs.writeFileSync(path.join(root, 'profile_events.jsonl'), '{"id":"legacy-event"}\n');
        const collectProgressFn = async (_directories, listWorlds) => {
            const included = new Set((await listWorlds()).map(world => world.world_id));
            return progress.filter(item => included.has(item.world_id));
        };
        return { root, directories, worlds, progress, profile, eras,
            options: { directories, listWorldsFn: async () => worlds, collectProgressFn },
            cardOptions: { directories, stateDirectory: root, listWorldsFn: async () => worlds, collectProgressFn,
                getCharacterFn: async () => ({ name: '角色' }),
                statistics: { read: async world => ({ turns: 3, words: 5, reflectionTurns: 3, session_id: world.sessions.default_session_id }), prune: async () => {} } } };
    }

    test('actor card returns every story Session independently of the three-memory projection and retains legacy metrics/history', async t => {
        const f = fixture(t);
        const before = new Map(fs.readdirSync(f.root).map(name => [name, fs.readFileSync(path.join(f.root, name), 'utf8')]));
        const card = await loadStoryProfileCard(f.cardOptions);
        assert.equal(card.story_progress_state, 'ready');
        assert.equal(card.story_progress.length, 6);
        assert.equal(card.story_progress.at(-1).world_id, 'w4');
        assert.deepEqual(card.knows, ['原有已确认口味']);
        assert.equal(card.intimacy.log, 9);
        assert.equal(card.intimacy.score, 15 + 8 * 9);
        assert.deepEqual(card.timeline, [...f.profile.recent_timeline].reverse());
        assert.deepEqual(card.eras, [...f.eras].reverse());
        assert.deepEqual(new Map(fs.readdirSync(f.root).map(name => [name, fs.readFileSync(path.join(f.root, name), 'utf8')])), before);
    });

    test('exact world/session progress selection returns identity and source coverage without loading or repairing preferences', async t => {
        const f = fixture(t);
        fs.writeFileSync(path.join(f.root, 'story_profile.json'), '{corrupt but irrelevant to story progress');
        const result = await loadStoryProfileStoryProgress({ ...f.options, worldId: 'w0', sessionId: 's0-alternate' });
        assert.equal(result.length, 1);
        assert.equal(result[0].summary_status, 'prepared');
        assert.equal(result[0].session_id, 's0-alternate');
        assert.equal(result[0].history_signature, 'sha256-fixture');
        assert.equal(result[0].covered_message_count, 41);
        await assert.rejects(loadStoryProfileStoryProgress({ ...f.options, worldId: 'missing' }), { code: 'WORLD_NOT_FOUND' });
        await assert.rejects(loadStoryProfileStoryProgress({ ...f.options, worldId: 'w1', sessionId: 's0-alternate' }), { code: 'STORY_SESSION_NOT_FOUND' });
        assert.equal(fs.readFileSync(path.join(f.root, 'story_profile.json'), 'utf8'), '{corrupt but irrelevant to story progress');
    });

    test('global progress read failure remains explicit while known preferences and learning counts remain available', async t => {
        const f = fixture(t);
        const failed = async () => { throw Object.assign(new Error('fixture progress read failure'), { code: 'NORA_LEDGER_STORAGE_CONFLICT' }); };
        await assert.rejects(loadStoryProfileStoryProgress({ ...f.options, collectProgressFn: failed }), { code: 'NORA_LEDGER_STORAGE_CONFLICT' });
        const card = await loadStoryProfileCard({ ...f.cardOptions, collectProgressFn: failed });
        assert.equal(card.story_progress, null);
        assert.equal(card.story_progress_state, 'error');
        assert.deepEqual(card.story_progress_error, { code: 'NORA_LEDGER_STORAGE_CONFLICT' });
        assert.deepEqual(card.knows, ['原有已确认口味']);
        assert.equal(card.intimacy.log, 9);
        assert.deepEqual(card.timeline, [...f.profile.recent_timeline].reverse());
    });

    test('an existing unorganized Session is a successful read, distinct from an unknown scope or failed reader', async t => {
        const f = fixture(t);
        const result = await loadStoryProfileStoryProgress({ ...f.options, worldId: 'w2', sessionId: 's2',
            collectProgressFn: async () => [{ world_id: 'w2', session_id: 's2', status: 'unorganized', covered_turns: 0, total_turns: 12 }] });
        assert.equal(result[0].status, 'unorganized');
        assert.equal(result[0].total_turns, 12);
        await assert.rejects(loadStoryProfileStoryProgress({ ...f.options, collectProgressFn: async () => null }), { code: 'STORY_PROGRESS_UNAVAILABLE' });
    });
});

// nora-yearbook-display-contract.test.mjs
await describe("yearbook display contract", async () => {
    const { default: assert } = await import("node:assert/strict");
    const { default: test } = await import("node:test");
    const { mergeLedgerModel, ledgerPrompt } = await import("../src/nora-story-ledger/model.js");
    const { createStoryLedger } = await import("../src/nora-story-ledger/core.js");

    const ledger = () => ({ timeline: ['The missing book was recovered.'], facts: [], open_threads: ['Find its missing page.'],
        objects: [], secrets: [{ id: 'hidden', content: 'NPC-only hidden location', known_by: [] }],
        scene: { time: 'Morning', place: 'Cafe', participants: [] }, style_notes: [] });

    test('normal compression keeps its original seven-field output without a yearbook generation protocol', async () => {
        const scope = { worldId: 'w', sessionId: 's' };
        const messages = Array.from({ length: 32 }, (_, i) => ({ mes: `Message ${i}`, is_user: i % 2 === 0 }));
        let state = { enabled: true, modelUseConsent: { noticeVersion: 1, enabled: true } }, calls = 0;
        const plugin = createStoryLedger({ readChat: () => ({ messages, entities: ['__user__'] }), readState: () => state,
            writeState: (_scope, next) => { state = structuredClone(next); }, merge: async input => {
                calls++; assert.equal(Object.hasOwn(input, 'includeRecap'), false); return ledger();
            } });
        await plugin.schedule(scope);
        assert.equal(calls, 1); assert.equal(Object.hasOwn(state.pending, 'recap'), false);
        assert.deepEqual(state.pending.ledger, ledger());
    });

    test('actual model adapter requests only the ledger and returns it without an additional display call', async () => {
        let calls = 0;
        const input = { config: {}, previous: {}, entities: ['__user__'], language: 'en', segment: { startTurn: 1, endTurn: 15, text: 'A complete story batch' } };
        assert.doesNotMatch(ledgerPrompt(input)[0].content, /recap|milestones|reader-facing/);
        const result = await mergeLedgerModel({ model: { custom_url: 'https://fixture.invalid/v1', custom_model: 'offline', openai_max_tokens: 4000, openai_max_context: 32000 },
            apiKey: 'offline', input, report: () => {}, fetchImpl: async (_url, options) => {
                calls++; assert.doesNotMatch(JSON.parse(options.body).messages[0].content, /recap|milestones/);
                return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: JSON.stringify(ledger()) } }] }) };
            } });
        assert.equal(calls, 1); assert.deepEqual(result, ledger());
    });
});
