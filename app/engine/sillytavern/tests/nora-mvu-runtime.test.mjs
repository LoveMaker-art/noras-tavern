import { describe } from 'node:test';

// Await each domain block so its hooks and global fixtures finish before the next.

// nora-mvu-result.test.mjs
await describe("mvu result", async () => {
    const { default: assert } = await import("node:assert/strict");
    const { default: test } = await import("node:test");
    const { default: lodash } = await import("lodash");
    const { z } = await import("zod");
    const { registerMvuSchema } = await import("../../../native-extensions/nora-mvu/mvu-zod.js");
    const { createEmptyMvuUpdateStatus, createMvuUpdateObserver, projectMvuTransaction } = await import("../public/scripts/nora-compat/mvu-update-observer.js");

    test('backup evidence requires a matching persisted MVU result and is invalidated by changed message bytes', () => {
        const handlers = new Map();
        let chatId = 'world-a';
        let message = { mes: 'A quiet walk', stat_data: { hp: 10 } };
        const observer = createMvuUpdateObserver({
            eventSource: { on: (event, fn) => handlers.set(event, fn) },
            events: { VARIABLE_UPDATE_STARTED: 'start', COMMAND_PARSED: 'commands', VARIABLE_UPDATE_ENDED: 'end',
                TRANSACTION_STARTED: 'tx-start', TRANSACTION_COMMITTED: 'tx-commit', TRANSACTION_FAILED: 'tx-fail' },
            identity: () => chatId,
            readMessage: id => id === 1 ? message : null,
        });
        const transaction = { chat_id: 'world-a', message_id: 1 };
        const completed = { ...transaction, outcome: 'updated', persisted: true, diagnostics: { command_count: 1, accepted_count: 1, modified: true } };
        assert.equal(observer.backupState(), 'unverified');
        handlers.get('tx-start')(transaction);
        assert.equal(observer.backupState(), 'pending');
        handlers.get('end')({ stat_data: { hp: 9 } }, { stat_data: { hp: 10 } });
        assert.equal(observer.backupState(), 'pending', 'upstream end is not a persistence acknowledgement');
        handlers.get('tx-commit')({ ...completed, persisted: false });
        assert.equal(observer.backupState(), 'incomplete');
        handlers.get('tx-start')(transaction);
        handlers.get('tx-commit')(completed);
        assert.equal(observer.backupState(), 'confirmed');
        message.stat_data.hp = 8;
        assert.equal(observer.backupState(), 'unverified');
        handlers.get('tx-start')(transaction);
        handlers.get('tx-commit')({ ...completed, outcome: 'partial' });
        assert.equal(observer.backupState(), 'incomplete');
        chatId = 'world-b';
        assert.equal(observer.backupState(), 'unverified');
        handlers.get('tx-commit')(completed);
        assert.equal(observer.backupState(), 'unverified');
        chatId = 'world-a';
        handlers.get('tx-start')(transaction);
        message = null;
        handlers.get('tx-commit')(completed);
        assert.equal(observer.backupState(), 'unverified', 'a removed message is not a recovery point');
    });

    test('unobserved status matches the observer and never shares mutable validation errors', () => {
        const observer = createMvuUpdateObserver({
            eventSource: { on() {} },
            events: { VARIABLE_UPDATE_STARTED: 'start', COMMAND_PARSED: 'commands', VARIABLE_UPDATE_ENDED: 'end' },
            identity: () => 'test-chat',
        });
        const first = createEmptyMvuUpdateStatus();
        assert.deepEqual(first, observer.status());
        first.lastUpdateValidationErrors.push({ reason: 'previous failure' });
        first.updatePhase = 'failed';
        const next = createEmptyMvuUpdateStatus();
        assert.equal(next.updatePhase, 'unobserved');
        assert.deepEqual(next.lastUpdateValidationErrors, []);
        assert.deepEqual(next, observer.status());
    });

    test('UI and diagnostics share terminal projection without trusting a payload status', () => {
        const cases = [
            ['committed', 'updated', true, 'committed', 'completed', true],
            ['committed', 'unchanged', false, 'no-change', 'no-change', true],
            ['committed', 'skipped', false, 'skipped', 'no-command', null],
            ['failed', 'cancelled', false, 'cancelled', 'cancelled', null],
            ['failed', 'stale', false, 'stale', 'stale', null],
            ['failed', 'rejected', false, 'failed', 'failed', false],
            ['failed', 'unverified', false, 'failed', 'failed', false],
            ['failed', 'persistence-unknown', true, 'failed', 'failed', false],
        ];
        for (const [terminal, outcome, modified, status, phase, operational] of cases) {
            const detail = { outcome, status: 'spoofed', diagnostics: { modified, command_count: 1 }, persisted: false };
            const ui = projectMvuTransaction(detail, terminal);
            const observed = projectMvuTransaction(detail, terminal, 0);
            assert.deepEqual(ui, observed);
            assert.equal(ui.status, status);
            assert.equal(ui.updatePhase, phase);
            assert.equal(ui.updateOperational, operational);
            if (outcome === 'persistence-unknown') assert.equal(ui.stateChanged, null);
        }
        // Preserve historical defaults for incomplete third-party events.
        const legacy = { diagnostics: { command_count: 0 } };
        assert.equal(projectMvuTransaction(legacy).status, 'committed');
        assert.equal(projectMvuTransaction(legacy, 'committed', 0).updatePhase, 'no-change');
        const failed = projectMvuTransaction({ error: 'x'.repeat(2000), diagnostics: { errors: Array(20).fill({ content: 'x'.repeat(600) }) } }, 'failed');
        assert.equal(failed.lastUpdateError.length, 800);
        assert.equal(failed.lastUpdateValidationErrors.length, 12);
        assert.equal(failed.lastUpdateValidationErrors[0].reason.length, 400);
    });

    test('inline observation without execution evidence does not invent a no-change failure', () => {
        const listeners = new Map();
        const reports = [];
        const observer = createMvuUpdateObserver({
            eventSource: { on: (event, fn) => listeners.set(event, fn), off() {} },
            events: { VARIABLE_UPDATE_STARTED: 'start', COMMAND_PARSED: 'commands', VARIABLE_UPDATE_ENDED: 'end' },
            identity: () => 'test-chat', report: value => reports.push(value),
        });
        listeners.get('start')();
        listeners.get('commands')({}, [{ type: 'set', args: ['score', '50'] }]);
        listeners.get('end')({ stat_data: { score: 50 } }, { stat_data: { score: 50 } });
        assert.equal(observer.status().lastUpdateError, null);
        assert.equal(reports.length, 0);
    });

    test('transaction-owned end events do not traverse snapshots or override terminal evidence', () => {
        const listeners = new Map();
        const observer = createMvuUpdateObserver({
            eventSource: { on: (event, fn) => listeners.set(event, fn), off() {} },
            events: { VARIABLE_UPDATE_STARTED: 'start', COMMAND_PARSED: 'commands', VARIABLE_UPDATE_ENDED: 'end',
                TRANSACTION_STARTED: 'tx-start', TRANSACTION_COMMITTED: 'tx-commit', TRANSACTION_FAILED: 'tx-fail' },
            identity: () => 'test-chat',
        });
        let reads = 0;
        const snapshot = { get stat_data() { reads += 1; return { score: 50 }; } };
        listeners.get('tx-start')({ had_snapshot: true });
        listeners.get('end')(snapshot, snapshot);
        assert.equal(reads, 0, 'The transaction already owns final state comparison');
        assert.equal(observer.status().updatePhase, 'updating');
        listeners.get('tx-commit')({ outcome: 'unchanged', diagnostics: { command_count: 1, modified: false } });
        assert.equal(observer.status().updatePhase, 'no-change');
        // Legacy-only events still need their state comparison.
        listeners.get('start')();
        listeners.get('commands')({}, [{ type: 'set' }]);
        listeners.get('end')({ stat_data: { score: 51 } }, snapshot);
        assert.equal(reads, 1);
        assert.equal(observer.status().stateChanged, true);
        assert.equal(observer.status().updatePhase, 'unverified');
    });

    test('Zod reports accepted unchanged commands before consuming them', (t) => {
        const names = ['_', 'z', 'eventOn', 'registerVariableSchema'];
        const original = new Map(names.map(name => [name, globalThis[name]]));
        t.after(() => {
            for (const [name, value] of original) {
                if (value === undefined) delete globalThis[name]; else globalThis[name] = value;
            }
        });
        const listeners = new Map();
        globalThis._ = lodash;
        globalThis.z = z;
        globalThis.eventOn = (event, fn) => listeners.set(event, fn);
        globalThis.registerVariableSchema = () => {};
        registerMvuSchema(z.object({ score: z.number() }));
        const commands = [{ type: 'set', args: ['score', '50'], full_match: '_.set("score", 50);' }];
        const diagnostics = { command_count: 1, accepted_count: 0, modified: false, errors: [] };
        listeners.get('mag_command_parsed_for_zod')({ stat_data: { score: 50 } }, commands, '', diagnostics);
        assert.equal(commands.length, 0);
        assert.equal(diagnostics.accepted_count, 1);
        assert.deepEqual(diagnostics.errors, []);
    });

    test('Zod rejection remains a rejection even when notifications are off', (t) => {
        const names = ['_', 'z', 'eventOn', 'registerVariableSchema'];
        const original = new Map(names.map(name => [name, globalThis[name]]));
        t.after(() => {
            for (const [name, value] of original) {
                if (value === undefined) delete globalThis[name]; else globalThis[name] = value;
            }
        });
        const listeners = new Map();
        globalThis._ = lodash;
        globalThis.z = z;
        globalThis.eventOn = (event, fn) => listeners.set(event, fn);
        globalThis.registerVariableSchema = () => {};
        registerMvuSchema(z.object({ score: z.number() }));
        const commands = [{ type: 'set', args: ['score', '"wrong"'], full_match: '_.set("score", "wrong");' }];
        const diagnostics = { command_count: 1, accepted_count: 0, modified: false, errors: [] };
        listeners.get('mag_command_parsed_for_zod')({ stat_data: { score: 50 } }, commands, '', diagnostics);
        listeners.get('mag_command_parsed_ended_for_zod')({}, commands);
        assert.equal(diagnostics.accepted_count, 0);
        assert.equal(diagnostics.errors.length, 1);
    });

    test('legacy insert infers a missing container from schema, not argument count', (t) => {
        const names = ['_', 'z', 'eventOn', 'registerVariableSchema'];
        const original = new Map(names.map(name => [name, globalThis[name]]));
        t.after(() => original.forEach((value, name) => {
            if (value === undefined) delete globalThis[name]; else globalThis[name] = value;
        }));
        const listeners = new Map();
        Object.assign(globalThis, { _: lodash, z, eventOn: (name, fn) => listeners.set(name, fn), registerVariableSchema() {} });
        registerMvuSchema(z.object({
            records: z.record(z.string(), z.object({ score: z.number() })).nullish(),
            items: z.array(z.string()).nullish(),
        }));
        const cases = [
            [{}, ['records', { new: { score: 1 } }], { records: { new: { score: 1 } } }],
            [{}, ['records', 'new', { score: 1 }], { records: { new: { score: 1 } } }],
            [{}, ['items', 0, 'entry'], { items: ['entry'] }],
            [{ items: null }, ['items', 'entry'], { items: ['entry'] }],
            [{ items: ['a'] }, ['items', '-', 'b'], { items: ['a', 'b'] }],
            [{ records: { old: { score: 2 } } }, ['records', { new: { score: 1 } }], { records: { old: { score: 2 }, new: { score: 1 } } }],
        ];
        for (const [initial, args, expected] of cases) {
            const variables = { stat_data: structuredClone(initial) };
            const commands = [{ type: 'insert', args }];
            const diagnostics = { accepted_count: 0, errors: [] };
            listeners.get('mag_command_parsed_for_zod')(variables, commands, '', diagnostics);
            assert.deepEqual(variables.stat_data, expected);
            assert.equal(diagnostics.accepted_count, 1);
            assert.deepEqual(diagnostics.errors, [], 'failed object probe is not a rejected command');
        }
        const variables = { stat_data: {} };
        const diagnostics = { accepted_count: 0, errors: [] };
        listeners.get('mag_command_parsed_for_zod')(variables, [{ type: 'insert', args: ['items', 0, 7] }], '', diagnostics);
        assert.deepEqual(variables.stat_data, {}, 'failed probes never leak candidate state');
        assert.equal(diagnostics.accepted_count, 0);
        assert.equal(diagnostics.errors.length, 1);
    });

    test('persisted partial transactions are visible as partial, never full success or total failure', () => {
        const detail = { outcome: 'partial', persisted: true, error_code: 'MVU_COMMAND_VALIDATION_FAILED',
            diagnostics: { command_count: 3, accepted_count: 2, modified: true, errors: [{ command: 'set', content: 'enum mismatch' }] } };
        for (const terminal of ['committed', 'failed']) {
            const result = projectMvuTransaction(detail, terminal);
            assert.equal(result.status, 'partial');
            assert.equal(result.updatePhase, 'partial');
            assert.equal(result.updateOperational, false, 'partial is not all commands accepted');
            assert.equal(result.lastUpdateAcceptedCount, 2);
            assert.equal(result.lastUpdatePersisted, true);
            assert.equal(result.stateChanged, true);
            assert.equal(result.lastUpdateValidationErrors.length, 1);
        }
        assert.equal(projectMvuTransaction({ ...detail, persisted: false }, 'failed').status, 'failed');
    });
});

// nora-mvu-runtime.test.mjs
await describe("mvu runtime", async () => {
    const { default: assert } = await import("node:assert/strict");
    const { default: test } = await import("node:test");

    const { createManagedMvuRuntimeLoader, MVU_BUNDLE_URL, resolveMvuZodUrl } = await import("../../../native-extensions/nora-mvu/runtime.js");
    const { createStCardAdapter, inspectCharacterRuntime } = await import("../public/scripts/nora-adapters/st-card-adapter.js");
    const { createWorldHelperIdentity } = await import("../public/scripts/nora-worlds/world-helper-identity.js");

    function characterWithScripts(scripts, characterBook = null) {
        return {
            name: '测试角色',
            avatar: '测试角色.png',
            data: {
                character_book: characterBook,
                extensions: {
                    tavern_helper: { scripts },
                },
            },
        };
    }

    test('managed MVU uses the local extension asset from inside the Helper iframe', () => {
        assert.match(
            MVU_BUNDLE_URL,
            /^\/scripts\/extensions\/third-party\/nora-mvu\/vendor\/bundle\.js\?v=[a-f0-9]{12}-nora[1-9]\d*$/,
        );
    });

    test('managed MVU resolves its pinned Zod runtime from local extension assets', () => {
        assert.equal(
            resolveMvuZodUrl('https://example.test/extension-assets/release-a/scripts/extensions/third-party/nora-mvu/runtime.js'),
            'https://example.test/extension-assets/release-a/scripts/extensions/third-party/nora-mvu/vendor/zod.iife.js?v=4.1.11',
        );
    });

    test('managed MVU lets the shell address its stable vendor group independently', () => {
        globalThis.__NORA_EXTENSION_ASSET_URL__ = assetPath => `/extension-assets/vendor-release${assetPath}`;
        try {
            assert.equal(
                resolveMvuZodUrl('https://example.test/extension-assets/runtime-release/scripts/extensions/third-party/nora-mvu/runtime.js'),
                'https://example.test/extension-assets/vendor-release/scripts/extensions/third-party/nora-mvu/vendor/zod.iife.js?v=4.1.11',
            );
        } finally {
            delete globalThis.__NORA_EXTENSION_ASSET_URL__;
        }
    });

    test('managed MVU waits for Helper, registers its iframe script, then waits for the public API', async () => {
        const events = [];
        const expected = { getMvuData() {} };
        const load = createManagedMvuRuntimeLoader({
            waitForHelper: async () => {
                events.push('helper-ready');
                return {};
            },
            ensureScript: async () => {
                events.push('script-registered');
                return 'unchanged';
            },
            waitForRuntime: async () => {
                events.push('runtime-ready');
                return expected;
            },
        });

        assert.equal(await load(), expected);
        assert.deepEqual(events, [
            'helper-ready',
            'script-registered',
            'runtime-ready',
        ]);
    });

    test('an embedded MVU Runtime is the sole owner for its card', () => {
        const inspection = inspectCharacterRuntime(characterWithScripts([{
            type: 'script',
            enabled: true,
            content: "await import('https://testingcf.jsdelivr.net/gh/MagicalAstrogy/MagVarUpdate/artifact/bundle.js')",
        }]));

        assert.equal(inspection.mvuRuntimeSource, 'embedded');
        assert.deepEqual(inspection.extensions, ['third-party/JS-Slash-Runner']);
    });

    test('MVU declarations without an embedded Runtime select the managed owner', () => {
        const inspection = inspectCharacterRuntime(characterWithScripts([], {
            entries: [{ comment: '[initvar]', content: '{}' }],
        }));

        assert.equal(inspection.mvuRuntimeSource, 'managed');
        assert.deepEqual(inspection.extensions, [
            'third-party/JS-Slash-Runner',
            'third-party/nora-mvu',
        ]);
    });

    test('an embedded MVU Runtime never calls the managed Runtime ensure path', async () => {
        const previousMvu = globalThis.Mvu;
        const previousEnsure = globalThis.__NORA_ENSURE_MVU_READY__;
        let managedCalls = 0;
        try {
            globalThis.Mvu = { getMvuData: () => ({ stat_data: {}, schema: {} }) };
            globalThis.__NORA_ENSURE_MVU_READY__ = async () => { managedCalls += 1; };
            const character = characterWithScripts([{
                type: 'script',
                enabled: true,
                content: "await import('https://testingcf.jsdelivr.net/gh/MagicalAstrogy/MagVarUpdate/artifact/bundle.js')",
            }]);
            const context = {
                getActiveExtensionNames: () => ['third-party/JS-Slash-Runner'],
                extensionSettings: { tavern_helper: { script: { enabled: { characters: ['nora-world:fixture'] } } } },
            };
            const identity = createWorldHelperIdentity();
            identity.configure(() => [{ world_id: 'fixture', runtime_card: { binding: { avatar: character.avatar } } }]);
            const adapter = createStCardAdapter(() => context, { saveUiSettings: () => {}, helperIdentity: identity });

            const evidence = await adapter.ensureCharacterCapability(character, 'mvu', { worldId: 'fixture' });

            assert.equal(evidence.runtime_source, 'embedded');
            assert.equal(evidence.runtime_ready, true);
            assert.equal(managedCalls, 0);
        } finally {
            if (previousMvu === undefined) delete globalThis.Mvu;
            else globalThis.Mvu = previousMvu;
            if (previousEnsure === undefined) delete globalThis.__NORA_ENSURE_MVU_READY__;
            else globalThis.__NORA_ENSURE_MVU_READY__ = previousEnsure;
        }
    });
});

// nora-mvu-protocol.test.mjs
await describe("mvu protocol", async () => {
    const { default: assert } = await import("node:assert/strict");
    const { default: test } = await import("node:test");
    const { requireCardForge } = await import("./nora-cardforge-fixture.mjs");
    const wire = await import("../public/scripts/nora-compat/mvu-protocol.js");
    const { adaptCardForMvuRuntime } = await import("../public/scripts/nora-compat/mvu-compatibility.js");

    const { createMvuPatch } = requireCardForge('./src/mvu/mvu-compiler.js');
    const { applyPatchSet } = requireCardForge('./src/core/patch-engine.js');
    const { createEmptyCard } = requireCardForge('./src/core/card-model.js');
    const envelope = operations => ({ protocol: wire.NORA_MVU_PROTOCOL, operations });

    test('extra-model task explains the observed story and pre-turn state instead of asking for roleplay', () => {
        const extra = wire.noraMvuInstruction();
        assert.match(extra, /<past_observe>/, 'identify the existing story container');
        assert.match(extra, /<status_current_variables>/, 'identify the existing state container');
        assert.match(extra, /剧情发生之前/, 'the supplied state precedes the turn being analyzed');
        assert.match(extra, /停止角色扮演/);
        assert.match(extra, /不再续写/);
        assert.match(extra, /最新一轮已经发生的剧情/);
        assert.match(extra, /只输出当前返回模式要求的变量更新结果/);
        assert.match(extra, /Use nora-mvu\/1\./);
    });

    test('extra-model task wraps the protocol and field rules, without changing inline instructions', () => {
        const fields = { type: 'object', properties: { score: { type: 'number', minimum: 0 } } };
        const extra = wire.noraMvuInstruction({ fields });
        assert.match(extra, /^<must>\n变量更新任务：[\s\S]*\n<\/must>$/);
        assert.equal((extra.match(/<must>/g) || []).length, 1);
        assert.ok(extra.includes(`Field types (unrepresentable script checks remain runtime-only): ${JSON.stringify(fields)}\n</must>`));
        const inline = wire.noraMvuInstruction({ inline: true, fields });
        assert.doesNotMatch(inline, /<\/?must>/);
        assert.equal(inline, 'Write the story, then append exactly one update block.\n'
            + extra.slice(extra.indexOf('Use nora-mvu/1.'), -'\n</must>'.length));
        assert.doesNotMatch(inline, /停止角色扮演|past_observe|剧情发生之前/);
    });

    test('only an active comment declaration selects Nora; ambiguity is an error', () => {
        assert.equal(wire.resolveMvuProtocol([{ comment: 'Nora', content: '[nora_mvu/1]' }]), 'legacy');
        assert.equal(wire.resolveMvuProtocol([{ comment: '[nora_mvu/1]', disable: true }]), 'legacy');
        assert.equal(wire.resolveMvuProtocol([{ comment: '[nora_mvu/1]', enabled: false }]), 'legacy');
        assert.equal(wire.resolveMvuProtocol([{ comment: '[nora_mvu/1]' }, { comment: '[nora_mvu/1]' }]), 'nora-mvu/1');
        assert.throws(() => wire.resolveMvuProtocol([{ comment: '[nora_mvu/2]' }]), { code: 'MVU_PROTOCOL_UNSUPPORTED' });
        assert.throws(() => wire.resolveMvuProtocol([{ comment: '[nora_mvu/1][nora_mvu/2]' }]), { code: 'MVU_PROTOCOL_CONFLICT' });
    });

    test('wire validation rejects malformed, unsafe and ambiguous output', () => {
        for (const value of [
            '```json\n{}\n```', { protocol: 'nora-mvu/1', operations: [], explanation: 'extra' },
            envelope([{ op: 'unknown', path: ['a'] }]), envelope([{ op: 'set', path: 'a', value: 2 }]),
            envelope([{ op: 'set', path: ['__proto__'], value: 2 }]), envelope([{ op: 'delete', path: ['_derived'] }]),
            envelope([{ op: 'increment', path: ['a'], amount: '2' }]), envelope([{ op: 'increment', path: ['a'], amount: Infinity }]),
            envelope([{ op: 'insert', path: ['a'], index: -1, value: 2 }]),
            envelope([{ op: 'move', from: ['a'], path: ['a', 'b'] }]),
        ]) assert.throws(() => wire.parseNoraEnvelope(value), { code: 'MVU_PROTOCOL_INVALID' });
        const encoded = wire.encodeNoraEnvelope(envelope([]));
        assert.throws(() => wire.readNoraMessage(encoded + encoded));
        assert.deepEqual(wire.readNoraMessage(encoded), envelope([]));
        assert.throws(() => wire.readNoraResponse({ tool_calls: [] }, '工具调用'));
    });

    test('compiler and runtime share the declaration; old cards keep their format', () => {
        const vars = { format: 'nora-mvu-fields/v1', variables: [{ group: 'player', field: 'energy', type: 'number', default: 100, description: 'Decrease after an explicit energy cost.' }] };
        const original = createEmptyCard(); original.data.name = 'Test';
        const build = options => applyPatchSet(original, createMvuPatch(original, vars, options)).card;
        const legacy = build({});
        assert.equal(wire.resolveMvuProtocol(legacy.data.character_book.entries), 'legacy');
        assert.ok(legacy.data.character_book.entries.some(entry => entry.content.includes('JSONPatch')));
        const card = build({ protocol: 'nora-mvu/1' });
        assert.equal(wire.resolveMvuProtocol(card.data.character_book.entries), 'nora-mvu/1');
        const fallback = card.data.character_book.entries.filter(wire.isMvuLegacyFallbackEntry);
        assert.equal(fallback.length, 1);
        assert.match(fallback[0].content, /JSONPatch/);
        assert.equal(wire.resolveMvuProtocol(fallback), 'legacy', 'fallback alone does not activate enhancements');
        assert.ok(card.data.extensions.tavern_helper.scripts.some(script => /MagVarUpdate@7fe9ae7/.test(script.content)));
        assert.ok(card.data.extensions.tavern_helper.scripts.some(script => /tavern_resource@b0ee9f4/.test(script.content)));
        const adapted = adaptCardForMvuRuntime(card);
        assert.equal(wire.resolveMvuProtocol(adapted.card.data.character_book.entries), 'nora-mvu/1');
        assert.ok(adapted.card.data.extensions.tavern_helper.scripts.some(script => /mvu-zod\.js\?v=4.1.11-nora5/.test(script.content)));
        assert.equal(adapted.card.data.extensions.tavern_helper.scripts.find(script => /MagVarUpdate@/.test(script.content)).enabled, false);
        assert.deepEqual(adapted.card.data.character_book, card.data.character_book, 'runtime import projection preserves baseline lore');
        assert.equal(original.data.character_book.entries.length, 0);
    });

    test('old local schema import is refreshed without changing lore or other scripts', () => {
        const card = createEmptyCard();
        card.data.extensions.tavern_helper.scripts = [{ type: 'script', enabled: true, content: "import '/scripts/extensions/third-party/nora-mvu/mvu-zod.js?v=4.1.11-nora1';" }];
        const result = adaptCardForMvuRuntime(card);
        assert.equal(result.changed, true);
        assert.match(result.card.data.extensions.tavern_helper.scripts[0].content, /nora5/);
        assert.deepEqual(result.card.data.character_book, card.data.character_book);
    });
});
