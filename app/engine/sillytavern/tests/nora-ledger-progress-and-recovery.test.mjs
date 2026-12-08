import { describe } from 'node:test';

// Await each domain block so its hooks and global fixtures finish before the next.

// nora-story-ledger-integration-contract.test.mjs
await describe("story ledger integration contract", async () => {
    const { default: test } = await import("node:test");
    const { default: assert } = await import("node:assert/strict");
    const { default: fs } = await import("node:fs");
    const { default: vm } = await import("node:vm");
    const { createStMessageAdapter } = await import("../public/scripts/nora-adapters/st-message-adapter.js");

    test('Nora historical edit uses one atomic truncate operation before generation, not one remote save per deleted message', async () => {
        const calls = [];
        const chat = [{ is_user: true, mes: 'old1' }, { is_user: false, mes: 'answer1' }, { is_user: true, mes: 'old2' }, { is_user: false, mes: 'answer2' }];
        const context = { chat, chatMetadata: { nora_world: { id: 'world' }, nora_session: { id: 'session' } },
            commitNoraStoryEdit: async (id, text) => { calls.push(['atomic-edit', id]); chat.splice(id + 1); chat[id].mes = text; },
            deleteLastMessage: () => assert.fail('must not delete through repeated saves'),
            regenerate: async () => { calls.push(['generate']); chat.push({ is_user: false, mes: 'New reply' }); },
        };
        const adapter = createStMessageAdapter(() => context, { ensureBackendReady: async () => calls.push(['model-ready']) });
        await adapter.editAndRegenerate(0, 'Changed first action');
        assert.deepEqual(calls, [['model-ready'], ['atomic-edit', 0], ['generate']]);
        assert.equal(chat.length, 2);
        assert.equal(chat[0].mes, 'Changed first action');
    });

    test('missing model never destroys an existing suffix when editing and regenerating', async () => {
        const context = { chat: [{ is_user: true, mes: 'action' }, { is_user: false, mes: 'reply' }],
            chatMetadata: { nora_world: { id: 'world' }, nora_session: { id: 'session' } },
            commitNoraStoryEdit: () => assert.fail('must not write'),
        };
        const adapter = createStMessageAdapter(() => context, { ensureBackendReady: async () => { throw new Error('missing model'); } });
        await assert.rejects(adapter.editAndRegenerate(0, 'changed'), /missing model/);
        assert.equal(context.chat.length, 2);
    });

    test('actual ST hooks preserve raw worldbook scan, carry Helper lineage, validate final provider payload and activate after upstream acceptance', () => {
        const native = fs.readFileSync(new URL('../public/script.js', import.meta.url), 'utf8');
        const openai = fs.readFileSync(new URL('../public/scripts/openai.js', import.meta.url), 'utf8');
        const server = fs.readFileSync(new URL('../src/endpoints/backends/chat-completions.js', import.meta.url), 'utf8');
        const chats = fs.readFileSync(new URL('../src/endpoints/chats.js', import.meta.url), 'utf8');
        const helper = fs.readFileSync(new URL('../../../native-extensions/JS-Slash-Runner/dist/index.js', import.meta.url), 'utf8');
        assert.ok(native.indexOf('getWorldInfoPrompt(coreChat') < native.indexOf('oaiMessages = setOpenAIMessages(coreChat)'));
        assert.match(native, /tagHistory\(chat, scopeOf\(chat_metadata\)\)/);
        assert.match(openai, /messages\[i\]\[LEDGER_SOURCE\] = chat\[j\]\[LEDGER_SOURCE\]/);
        assert.match(helper, /w=kt\(await yW\(x\)\)/);
        assert.match(helper, /await wt\(s,CW\)/);
        const finalExclude = server.lastIndexOf('excludeKeysByYaml(requestBody');
        const reserve = server.indexOf('ledgerRuntime.plugin.reserve');
        const fetch = server.indexOf('await fetch(endpointUrl, config)', reserve);
        const accept = server.indexOf('await ledgerDispatch.accept()', fetch);
        assert.ok(finalExclude < reserve && reserve < fetch && fetch < accept);
        assert.match(chats, /request\.body\.force[\s\S]*?request\.user\.directories/);
        assert.match(chats, /resolveStoryLedger\(directories\)\.writeChat/);
    });

    test('shipped Helper preprocessing keeps ledger lineage attached to each message', async () => {
        const helper = fs.readFileSync(new URL('../../../native-extensions/JS-Slash-Runner/dist/index.js', import.meta.url), 'utf8');
        const start = helper.indexOf('async function yW('), end = helper.indexOf('async function bW(', start);
        assert.ok(start >= 0 && end > start);
        const context = vm.createContext({ dt: { USER_INPUT: 1, AI_OUTPUT: 2 }, ut: text => text });
        vm.runInContext(helper.slice(start, end), context);
        const lineage = Symbol('ledger-source');
        const input = [{ mes: 'raw', is_user: true, [lineage]: { source: 'fixture' } }];
        const output = await context.yW(input);
        assert.equal(output[0][lineage], input[0][lineage]);
    });
});

// nora-ledger-progress.test.mjs
await describe("ledger progress", async () => {
    const { default: test } = await import("node:test");
    const { default: assert } = await import("node:assert/strict");
    const { default: crypto } = await import("node:crypto");
    const { default: fs } = await import("node:fs");
    const { default: os } = await import("node:os");
    const { default: path } = await import("node:path");
    const { collectStoryProgress, collectStoryProductions } = await import("../src/nora-story-ledger/profile-projection.js");
    const { ledgerStatePath } = await import("../src/nora-story-ledger/state-file.js");
    const { prefixText } = await import("../public/scripts/nora-story-ledger/history.js");

    function fixture(t) {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-progress-'));
        t.after(() => fs.rmSync(root, { recursive: true, force: true }));
        const directories = { root, chats: path.join(root, 'chats') };
        const worlds = [];
        function session(id, { prepared = true, enabled = true } = {}) {
            let world = worlds[0];
            if (!world) worlds.push(world = { world_id: 'world-a', name: 'Same World', lifecycle: { status: 'READY' },
                runtime_card: { binding: { avatar: 'world-a.png' } }, sessions: { items: [] } });
            world.sessions.items.push({ session_id: id, name: id, binding: { chat_id: id } });
            const scope = { worldId: world.world_id, sessionId: id };
            const messages = Array.from({ length: 32 }, (_, i) => ({ is_user: i % 2 === 0, mes: `raw story ${i}` }));
            const ledger = { timeline: [`event in ${id}`], facts: [], open_threads: ['find the key'], objects: [],
                secrets: [{ id: 'hidden', content: 'do not project this', known_by: [] }],
                scene: { time: 'night', place: id, participants: [] }, style_notes: [] };
            const record = { id: `record-${id}`, coveredTurns: 15, messageCount: 30, createdAt: 2000,
                signature: crypto.createHash('sha256').update(prefixText(messages, 30)).digest('hex'), ledger };
            const header = { chat_metadata: { nora_world: { id: world.world_id }, nora_session: { id } } };
            const chatPath = path.join(directories.chats, 'world-a', `${id}.jsonl`);
            const statePath = ledgerStatePath(root, scope);
            fs.mkdirSync(path.dirname(chatPath), { recursive: true }); fs.mkdirSync(path.dirname(statePath), { recursive: true });
            const writeChat = () => fs.writeFileSync(chatPath, [header, ...messages].map(item => JSON.stringify(item)).join('\n'));
            const state = { enabled, active: prepared ? null : { ...record, activatedAt: 3000 }, pending: prepared ? record : null };
            writeChat(); fs.writeFileSync(statePath, JSON.stringify(state));
            return { state, record, statePath, chatPath, messages, header, writeChat };
        }
        return { root, directories, worlds, session,
            progress: () => collectStoryProgress(directories, async () => worlds, () => {}),
            productions: () => collectStoryProductions(directories, async () => worlds, () => {}) };
    }

    test('saved prepared and active ledgers are readable separately for every branch without activation or writes', async t => {
        const f = fixture(t), prepared = f.session('branch-a'), active = f.session('branch-b', { prepared: false });
        f.session('branch-c'); f.session('branch-d');
        const before = fs.readFileSync(prepared.statePath, 'utf8');
        const progress = await f.progress();
        assert.equal(progress.length, 4, 'the MEMORY selection limit does not truncate the progress source');
        assert.equal(progress[0].summary_status, 'prepared'); assert.equal(progress[1].summary_status, 'active');
        assert.deepEqual(progress[0].timeline, ['event in branch-a']); assert.deepEqual(progress[1].timeline, ['event in branch-b']);
        assert.equal(progress[0].covered_turns, 15); assert.equal(progress[0].total_turns, 16);
        assert.equal(progress[0].message_count, 32); assert.equal(progress[0].covered_message_count, 30);
        assert.deepEqual(progress[0].uncovered, { from_user_turn: 16, to_user_turn: 16, count: 1 });
        assert.equal(fs.readFileSync(prepared.statePath, 'utf8'), before); assert.equal(prepared.state.active, null);
        const productions = await f.productions();
        assert.equal(productions.length, 4); assert.equal(productions[0].session_id, 'branch-a');
        assert.equal(productions[0].story_state.status, 'prepared');
        assert.doesNotMatch(JSON.stringify(progress) + JSON.stringify(productions), /do not project|raw story|secrets|known_by/);
        assert.ok(active.record);
    });

    test('progress reads the source ledger without display prose; real play time is separate from summary creation time', async t => {
        const f = fixture(t), first = f.session('a'), second = f.session('b'), unknownDate = f.session('c');
        first.record.recap = { current:'At the library.', milestones:['Found a map.'], threads:['Find the key.'] };
        first.messages.at(-1).send_date = '2026-10-20T09:00:00Z'; first.writeChat();
        second.messages.at(-1).send_date = '2026-10-21T09:00:00Z'; second.writeChat();
        unknownDate.messages.at(-1).send_date = 'assistant-12'; unknownDate.writeChat();
        second.record.recap = { current:'x'.repeat(71), milestones:[], threads:[] };
        fs.writeFileSync(first.statePath,JSON.stringify(first.state));fs.writeFileSync(second.statePath,JSON.stringify(second.state));
        const before = fs.readFileSync(first.statePath);
        const rows = await f.progress();
        assert.equal(Object.hasOwn(rows[0],'recap'),false);
        assert.equal(Object.hasOwn(rows[1],'recap'),false);assert.equal(rows[1].status,'ready');
        assert.ok(rows[1].last_played_at>rows[0].last_played_at);
        assert.equal(rows[0].updated_at,rows[1].updated_at);
        assert.equal(rows[2].last_played_at,0,'unparseable source dates must not become invented play times');
        assert.deepEqual(fs.readFileSync(first.statePath),before);
        assert.equal(Object.hasOwn((await f.productions())[0].story_state,'recap'),false,'display text does not consume MEMORY budget');
    });

    test('disabled valid summaries retain coverage; missing, invalid, corrupt and foreign sources remain distinct from zero', async t => {
        const f = fixture(t), disabled = f.session('a-disabled', { enabled: false }), missing = f.session('b-missing');
        const stale = f.session('c-stale'), broken = f.session('d-broken'), foreign = f.session('e-foreign');
        fs.unlinkSync(missing.statePath);
        stale.messages[0].mes = 'edited source'; stale.writeChat();
        fs.writeFileSync(broken.statePath, '{broken');
        foreign.header.chat_metadata.nora_session.id = 'elsewhere'; foreign.writeChat();
        const results = await f.progress();
        assert.equal(results[0].enabled, false); assert.equal(results[0].covered_turns, 15);
        assert.equal(results[1].status, 'unorganized'); assert.equal(results[1].covered_turns, 0);
        assert.equal(results[2].status, 'stale'); assert.equal(results[2].covered_turns, 0);
        assert.equal(results[3].status, 'error'); assert.equal(results[3].covered_turns, 0);
        assert.equal(results[4].status, 'unavailable'); assert.equal(results[4].total_turns, null);
        assert.equal(JSON.parse(fs.readFileSync(disabled.statePath)).pending.id, disabled.record.id);
    });

    test('restore receipts and malformed pending schema cannot expose old or arbitrary summaries', async t => {
        const f = fixture(t), restored = f.session('a-restored'), invalid = f.session('b-invalid'), fallback = f.session('c-fallback', { prepared: false });
        restored.header.chat_metadata.nora_restore = { id: 'new-receipt' }; restored.writeChat();
        invalid.state.pending.ledger = { timeline: ['unvalidated'] }; fs.writeFileSync(invalid.statePath, JSON.stringify(invalid.state));
        fallback.state.pending = { ...fallback.record, signature: 'wrong', ledger: { timeline: ['foreign pending'] } };
        fs.writeFileSync(fallback.statePath, JSON.stringify(fallback.state));
        const progress = await f.progress();
        assert.equal(progress[0].status, 'stale'); assert.deepEqual(progress[0].timeline, []);
        assert.equal(progress[1].status, 'stale'); assert.deepEqual(progress[1].timeline, []);
        assert.equal(progress[2].summary_status, 'active'); assert.equal(progress[2].stale_candidate, true);
        assert.deepEqual(progress[2].timeline, ['event in c-fallback']);
    });
});

// nora-ledger-save-recovery.test.mjs
await describe("ledger save recovery", async () => {
    const { default: test } = await import("node:test");
    const { default: assert } = await import("node:assert/strict");
    const { default: fs } = await import("node:fs");

    test('a rejected locked-history save restores the authoritative chat once', async () => {
        const { createLedgerSaveRecovery } = await import('../public/scripts/nora-story-ledger/save-recovery.js');
        let target = 'world-1/session-1';
        let chat = ['mutated locked history'];
        let reloads = 0;
        const recover = createLedgerSaveRecovery({
            currentTarget: () => target,
            reload: async () => {
                reloads += 1;
                chat = ['authoritative history'];
            },
        });
        const error = Object.assign(new Error('locked'), { code: 'NORA_LEDGER_HISTORY_LOCKED' });

        const [left, right] = await Promise.all([
            recover(error, target),
            recover(error, target),
        ]);

        assert.equal(left, true);
        assert.equal(right, true);
        assert.equal(reloads, 1);
        assert.deepEqual(chat, ['authoritative history']);
    });

    test('save recovery ignores unrelated errors and a World that changed during save', async () => {
        const { createLedgerSaveRecovery } = await import('../public/scripts/nora-story-ledger/save-recovery.js');
        let target = 'world-2/session-2';
        let reloads = 0;
        const recover = createLedgerSaveRecovery({
            currentTarget: () => target,
            reload: async () => { reloads += 1; },
        });

        assert.equal(await recover(Object.assign(new Error('network'), { code: 'ECONNRESET' }), target), false);
        const staleTarget = target;
        target = 'world-3/session-3';
        assert.equal(await recover(Object.assign(new Error('locked'), { code: 'NORA_LEDGER_STORAGE_CONFLICT' }), staleTarget), false);
        assert.equal(reloads, 0);
    });

    test('save recovery rechecks navigation before reload and runs only once per session', async () => {
        const { createLedgerSaveRecovery } = await import('../public/scripts/nora-story-ledger/save-recovery.js');
        let target = 'world-1/session-1';
        let targetReads = 0;
        let reloads = 0;
        const recover = createLedgerSaveRecovery({
            currentTarget: () => {
                targetReads += 1;
                if (targetReads === 2) target = 'world-2/session-2';
                return target;
            },
            reload: async () => { reloads += 1; },
        });
        const error = Object.assign(new Error('locked'), { code: 'NORA_LEDGER_HISTORY_LOCKED' });

        assert.equal(await recover(error, 'world-1/session-1'), false);
        assert.equal(reloads, 0);

        target = 'world-1/session-1';
        targetReads = 2;
        assert.equal(await recover(error, target), true);
        assert.equal(await recover(error, target), false);
        assert.equal(reloads, 1);
    });

    test('save recovery does not mark a session restored when navigation changes during reload', async () => {
        const { createLedgerSaveRecovery } = await import('../public/scripts/nora-story-ledger/save-recovery.js');
        let target = 'world-1/session-1';
        let reloads = 0;
        const recover = createLedgerSaveRecovery({
            currentTarget: () => target,
            reload: async () => {
                reloads += 1;
                target = 'world-2/session-2';
            },
        });
        const error = Object.assign(new Error('locked'), { code: 'NORA_LEDGER_HISTORY_LOCKED' });

        assert.equal(await recover(error, 'world-1/session-1'), false);
        target = 'world-1/session-1';
        assert.equal(await recover(error, 'world-1/session-1'), false);
        assert.equal(reloads, 2);
    });

    test('the canonical ST save path keeps legacy recovery but preserves unsaved Nora conflict data', () => {
        const source = fs.readFileSync(new URL('../public/script.js', import.meta.url), 'utf8');
        const start = source.indexOf('export async function saveChatConditional(');
        const end = source.indexOf('/**\n * Saves the chat to the server.', start);
        const implementation = source.slice(start, end);

        assert.match(implementation, /createChatSaveTarget|chatSaveTarget/);
        assert.match(implementation, /!isNoraProductMode\(\) && failure/);
        assert.doesNotMatch(implementation, /isChatSaving = false|waitUntilCondition/);
        assert.match(implementation, /noraLedgerRecoveryTarget = chatSaveTarget/);
        assert.match(source, /doNewChat[\s\S]*?waitUntilCondition\(\(\) => !isChatPersistenceBusy\(\)/);
        assert.match(source, /closeCurrentChat[\s\S]*?waitUntilCondition\(\(\) => !isChatPersistenceBusy\(\)/);
    });
});
