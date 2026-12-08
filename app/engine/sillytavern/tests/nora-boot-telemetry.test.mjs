import { describe } from 'node:test';

// Await each domain block so its hooks and global fixtures finish before the next.

// nora-performance-reporter.test.mjs
await describe("performance reporter", async () => {
    const { default: assert } = await import("node:assert/strict");
    const { default: test } = await import("node:test");

    const { createPerformanceReporter } = await import("../../../native-extensions/nora-ui/performance-reporter.js");

    test('records a timed step and reports only the first generation', async () => {
        const metrics = { startedAt: 10, milestones: [], steps: [] };
        const clock = [20, 35, 36, 50, 51];
        const phases = [];
        const reporter = createPerformanceReporter({
            getMetrics: () => metrics,
            reportPhase: phase => phases.push(phase),
            now: () => clock.shift(),
        });

        assert.equal(await reporter.step('nora.test', async () => 'done'), 'done');
        reporter.firstGeneration({ duration: 1_200.04, mode: 'send', status: 'completed' });
        reporter.firstGeneration({ duration: 900, mode: 'regenerate', status: 'completed' });

        assert.deepEqual(metrics.steps, [{
            name: 'nora.test',
            startedAt: 10,
            endedAt: 25,
            duration: 16,
            status: 'ok',
        }]);
        assert.deepEqual(metrics.milestones, [{
            name: 'first-generation-settled',
            at: 40,
            duration: 1_200,
            mode: 'send',
            status: 'completed',
        }]);
        assert.deepEqual(phases, ['first-interaction']);
    });

    test('records the first genuinely usable state with its readiness evidence', () => {
        const metrics = { startedAt: 10, milestones: [], steps: [] };
        const phases = [];
        const reporter = createPerformanceReporter({
            getMetrics: () => metrics,
            reportPhase: phase => phases.push(phase),
            now: () => 4_210,
        });

        reporter.usable({
            activeWorld: true,
            renderedMessages: 61,
            composerEnabled: true,
            criticalExtensionsReady: true,
        });
        reporter.usable({ activeWorld: false });

        assert.deepEqual(metrics.milestones, [{
            name: 'nora-usable',
            at: 4_200,
            activeWorld: true,
            renderedMessages: 61,
            composerEnabled: true,
            criticalExtensionsReady: true,
        }]);
        assert.deepEqual(phases, ['nora-usable']);
    });

    test('keeps visible-shell and hydrated-runtime milestones separate', () => {
        const metrics = { startedAt: 10, shellReadyAt: 120, milestones: [], steps: [] };
        const reporter = createPerformanceReporter({ getMetrics: () => metrics, now: () => 410 });

        assert.deepEqual(reporter.hydrateShell({ alreadyVisible: true }), { shellReadyAt: 120, hydratedAt: 400 });
        assert.equal(metrics.hydratedAt, 400);
        assert.deepEqual(metrics.milestones, [{ name: 'shell-hydrated', at: 400 }]);
    });
});

// nora-performance-telemetry.test.mjs
await describe("performance telemetry", async () => {
    const { default: assert } = await import("node:assert/strict");
    const { default: fs } = await import("node:fs/promises");
    const { default: os } = await import("node:os");
    const { default: path } = await import("node:path");
    const { default: test } = await import("node:test");

    const { createNoraTelemetryWriter, normalizeClientMetricPayload, normalizeTraceId, shouldPersistServerSpan } = await import("../src/nora-performance-telemetry.js");

    test('normalizes client telemetry into a bounded privacy-safe event', () => {
        const payload = {
            phase: 'nora-usable',
            metrics: {
                sessionId: 'trace-123',
                capturedAt: 6_200,
                resources: Array.from({ length: 180 }, (_, index) => ({
                    name: index === 0
                        ? 'data:text/javascript;base64,secret-payload'
                        : `https://example.test/api/chats/get?token=secret-${index}`,
                    duration: index,
                    transferSize: 100,
                    decodedBodySize: 200,
                    source: 'network',
                })),
                milestones: Array.from({ length: 200 }, (_, index) => ({ name: `step-${index}`, at: index })),
                accidentalSecret: 'must-not-be-persisted',
            },
        };

        const event = normalizeClientMetricPayload(payload, {
            user: 'default-user',
            receivedAt: '2026-08-30T00:00:00.000Z',
        });

        assert.equal(event.kind, 'client-summary');
        assert.equal(event.traceId, 'trace-123');
        assert.equal(event.metrics.resources.length, 100);
        assert.equal(event.metrics.resources[0].name, '[inline-resource]');
        assert.equal(event.metrics.resources[1].name, '/api/chats/get');
        assert.equal(event.metrics.milestones.length, 120);
        assert.equal('accidentalSecret' in event.metrics, false);
        assert.ok(Buffer.byteLength(JSON.stringify(event), 'utf8') < 96 * 1024);
    });

    test('accepts only bounded trace identifiers', () => {
        assert.equal(normalizeTraceId(' boot:abc-123 '), 'boot:abc-123');
        assert.equal(normalizeTraceId('has spaces'), '');
        assert.equal(normalizeTraceId('x'.repeat(101)), '');
    });

    test('persists only actionable server spans instead of routine polling traffic', () => {
        assert.equal(shouldPersistServerSpan({ path: '/api/nora-boot/shell', status: 200, durationMs: 25 }), true);
        assert.equal(shouldPersistServerSpan({ path: '/api/nora-boot/bootstrap', status: 200, durationMs: 30 }), true);
        assert.equal(shouldPersistServerSpan({ path: '/api/nora-controls/hello', status: 200, durationMs: 12 }), false);
        assert.equal(shouldPersistServerSpan({ path: '/api/nora-worlds-v2/status', status: 200, durationMs: 18 }), false);
        assert.equal(shouldPersistServerSpan({ path: '/api/nora-worlds-v2/status', status: 200, durationMs: 900 }), true);
        assert.equal(shouldPersistServerSpan({ path: '/api/nora-controls/hello', status: 503, durationMs: 20 }), true);
        assert.equal(shouldPersistServerSpan({ path: '/api/nora-boot/metrics', status: 500, durationMs: 900 }), false);
    });

    test('writes structured NDJSON and rotates before exceeding the configured file budget', async (t) => {
        const root = await fs.mkdtemp(path.join(os.tmpdir(), 'nora-telemetry-'));
        t.after(() => fs.rm(root, { recursive: true, force: true }));
        const writer = createNoraTelemetryWriter({ maxFileBytes: 220 });
        const directories = { root };
        const event = {
            schemaVersion: 1,
            kind: 'server-span',
            receivedAt: '2026-08-30T00:00:00.000Z',
            traceId: 'trace-123',
            method: 'GET',
            path: '/api/nora-worlds-v2',
            status: 200,
            durationMs: 12.4,
        };

        await writer.append(directories, event);
        await writer.append(directories, { ...event, traceId: 'trace-456' });

        const telemetryDirectory = path.join(root, 'nora-telemetry');
        const active = await fs.readFile(path.join(telemetryDirectory, 'performance.ndjson'), 'utf8');
        const rotated = await fs.readFile(path.join(telemetryDirectory, 'performance.1.ndjson'), 'utf8');
        assert.equal(JSON.parse(active.trim()).traceId, 'trace-456');
        assert.equal(JSON.parse(rotated.trim()).traceId, 'trace-123');
    });
});

// nora-boot-metrics-report.test.mjs
await describe("boot metrics report", async () => {
    const { default: assert } = await import("node:assert/strict");
    const { default: test } = await import("node:test");

    const { diagnoseBootSession, parseBootMetrics, selectRecentBootSessions, summarizeBootMetrics } = await import("../../../../ops/scripts/analyze-boot-metrics.mjs");

    function event(sessionId, capturedAt, milestones, steps = []) {
        return `[NORA_BOOT_METRICS] ${JSON.stringify({
            phase: 'nora-runtime-ready',
            metrics: { sessionId, capturedAt, readyAt: 300, milestones, steps },
        })}`;
    }

    test('summarizes each page session once and ignores later manual world timing', () => {
        const log = [
            'unrelated output',
            event('one', 500, [
                { name: 'shell-rendered', at: 20 },
                { name: 'world-selected', interactionId: 'initial-world', at: 420 },
                { name: 'nora-runtime-ready', at: 500 },
            ], [{ name: 'extensions-critical', duration: 80 }]),
            event('one', 60_000, [
                { name: 'shell-rendered', at: 20 },
                { name: 'world-selected', interactionId: 'initial-world', at: 420 },
                { name: 'nora-runtime-ready', at: 500 },
                { name: 'nora-usable', at: 4_800 },
                { name: 'world-selected', interactionId: 'world-later', at: 60_000 },
                { name: 'first-generation-settled', duration: 1_200, status: 'completed' },
            ], [
                { name: 'extensions-critical', duration: 80 },
                { name: 'nora.world-select.world-later.character-chat', duration: 20_000 },
            ]),
        ].join('\n');

        const summary = summarizeBootMetrics(parseBootMetrics(log));

        assert.equal(summary.sessions, 1);
        assert.equal(summary.timings.initialWorldReady.p50, 420);
        assert.equal(summary.timings.runtimeReady.p50, 500);
        assert.equal(summary.timings.usable.p50, 4_800);
        assert.equal(summary.usableBudget.targetMs, 5_000);
        assert.equal(summary.usableBudget.passed, 1);
        assert.equal(summary.usableBudget.failed, 0);
        assert.equal(summary.usableBudget.passRate, 1);
        assert.equal(summary.timings.firstGeneration.p50, 1_200);
        assert.equal(summary.slowSteps.some(step => step.name.includes('world-later')), false);
    });

    test('reports sessions that never became usable or exceeded the five second budget', () => {
        const log = [
            event('fast', 4_500, [{ name: 'nora-usable', at: 4_500 }]),
            event('slow', 7_000, [{ name: 'nora-usable', at: 7_000 }]),
            event('missing', 9_000, [{ name: 'nora-runtime-ready', at: 9_000 }]),
        ].join('\n');

        const summary = summarizeBootMetrics(parseBootMetrics(log));

        assert.equal(summary.timings.usable.samples, 2);
        assert.deepEqual(summary.usableBudget, {
            targetMs: 5_000,
            passed: 1,
            failed: 1,
            missing: 1,
            passRate: 0.5,
        });
    });

    test('reports sessions that activated the initial world more than once', () => {
        const milestones = [
            { name: 'world-selected', interactionId: 'initial-world', at: 400 },
            { name: 'world-selected', interactionId: 'initial-world', at: 470 },
        ];

        const summary = summarizeBootMetrics(parseBootMetrics(event('duplicate', 500, milestones)));

        assert.equal(summary.duplicateInitialWorldSessions, 1);
    });

    test('derives initial world readiness from timed steps in older logs', () => {
        const summary = summarizeBootMetrics(parseBootMetrics(event('legacy', 500, [], [
            { name: 'nora.world-select.initial-world.character-chat', endedAt: 410, duration: 90 },
            { name: 'nora.world-select.initial-world.worldbook', endedAt: 425, duration: 15 },
        ])));

        assert.equal(summary.timings.initialWorldReady.p50, 425);
    });

    test('parses dedicated telemetry NDJSON without relying on console log markers', () => {
        const line = JSON.stringify({
            schemaVersion: 1,
            kind: 'client-summary',
            phase: 'nora-usable',
            traceId: 'structured',
            metrics: { sessionId: 'structured', capturedAt: 4_200, milestones: [{ name: 'nora-usable', at: 4_200 }] },
        });

        const events = parseBootMetrics(line);
        assert.equal(events.length, 1);
        assert.equal(events[0].metrics.sessionId, 'structured');
    });

    test('attributes slow sessions to measured backend, compatibility, main-thread, or transfer evidence', () => {
        const base = {
            sessionId: 'slow',
            capturedAt: 9_000,
            milestones: [{ name: 'nora-usable', at: 9_000 }],
            resources: [],
            steps: [],
            longTasks: [],
        };

        const apiResource = { name: '/api/nora-worlds-v2/worlds', start: 100, responseEnd: 2_500, duration: 2_400, downloadDuration: 10, decodedBodySize: 100, source: 'network' };
        assert.equal(diagnoseBootSession({ metrics: { ...base, resources: [apiResource] } }, [{ path: apiResource.name, durationMs: 2_100 }]).primaryCause, 'backend');
        assert.equal(diagnoseBootSession({ metrics: { ...base, steps: [{ name: 'nora.world-select.initial-world.mvu-runtime', startedAt: 1_000, endedAt: 3_200, duration: 2_200 }] } }, []).primaryCause, 'compatibility-runtime');
        assert.equal(diagnoseBootSession({ metrics: { ...base, longTasks: [{ duration: 1_700 }] } }, []).primaryCause, 'main-thread');
        assert.equal(diagnoseBootSession({ metrics: {
            ...base,
            resources: [{ name: '/assets/app.js', start: 100, responseEnd: 2_500, duration: 2_400, downloadDuration: 2_000, decodedBodySize: 2_000_000, source: 'network' }],
        } }, []).primaryCause, 'payload-transfer');
    });

    test('does not blame compatibility work that starts after the product is already usable', () => {
        const metrics = {
            sessionId: 'background', capturedAt: 20_000,
            milestones: [{ name: 'nora-usable', at: 5_000 }],
            resources: [], longTasks: [],
            steps: [{ name: 'nora.world-select.initial-world.capabilities', startedAt: 5_100, endedAt: 20_000, duration: 14_900 }],
        };
        const result = diagnoseBootSession({ metrics }, []);
        assert.equal(result.primaryCause, 'within-budget');
        assert.equal(result.signals.blockingStepCount, 0);
        assert.equal(result.signals.backgroundStepCount, 1);
        assert.equal(result.signals.backgroundMaxMs, 14_900);
    });

    test('keeps explicitly background lifecycle spans out of the blocking diagnosis even when they start before usable', () => {
        const metrics = {
            sessionId: 'overlap', capturedAt: 15_000,
            milestones: [{ name: 'nora-usable', at: 5_000 }], resources: [], longTasks: [],
            steps: [{ name: 'world.snapshot.runtime.background.event.chat-loaded', startedAt: 4_800, endedAt: 14_800, duration: 10_000 }],
        };
        const result = diagnoseBootSession({ metrics }, []);
        assert.equal(result.primaryCause, 'within-budget');
        assert.equal(result.signals.blockingStepCount, 0);
        assert.equal(result.signals.backgroundStepCount, 1);
    });

    test('selects recent client sessions together with their server spans', () => {
        const events = [
            { kind: 'client-summary', receivedAt: '2026-08-29T00:00:00Z', traceId: 'old', metrics: { sessionId: 'old' } },
            { kind: 'server-span', traceId: 'old', durationMs: 10 },
            { kind: 'client-summary', receivedAt: '2026-08-30T00:00:00Z', traceId: 'new', metrics: { sessionId: 'new' } },
            { kind: 'server-span', traceId: 'new', durationMs: 20 },
        ];

        assert.deepEqual(selectRecentBootSessions(events, 1).map(event => event.traceId), ['new', 'new']);
    });
});

// nora-runtime-phases.test.mjs
await describe("runtime phases", async () => {
    const { default: assert } = await import("node:assert/strict");
    const { default: test } = await import("node:test");

    const { parseRuntimePhases, summarizeRuntimePhases } = await import("../../../../ops/scripts/analyze-runtime-phases.mjs");

    function event(runId, mode, phase, durationMs, status = 'ok') {
        return `[NORA_RUNTIME_PHASE] ${JSON.stringify({ runId, mode, phase, durationMs, status })}`;
    }

    test('keeps delivery, native, World, capability, and import timings separate', () => {
        const log = [
            event('cold-1', 'cold', 'delivery.download', 2_100),
            event('cold-1', 'cold', 'native.spawn-to-health', 1_400),
            event('cold-1', 'cold', 'world.base-open', 3_200),
            event('cold-1', 'cold', 'world.capabilities', 5_000, 'degraded'),
            event('cold-1', 'cold', 'import.parse', 800),
            event('warm-1', 'warm', 'world.base-open', 900),
            'noise',
            '[NORA_RUNTIME_PHASE] {partial',
        ].join('\n');

        const summary = summarizeRuntimePhases(parseRuntimePhases(log));

        assert.equal(summary.runs, 2);
        assert.deepEqual(summary.modes, ['cold', 'warm']);
        assert.equal(summary.phases.length, 6);
        assert.deepEqual(summary.phases.find(item => item.phase === 'world.capabilities').statuses, { degraded: 1 });
        assert.equal(summary.phases.find(item => item.mode === 'cold' && item.phase === 'world.base-open').p95, 3_200);
        assert.equal(summary.phases.find(item => item.mode === 'warm' && item.phase === 'world.base-open').p50, 900);
    });

    test('does not treat malformed or incomplete events as timing samples', () => {
        const events = parseRuntimePhases([
            '[NORA_RUNTIME_PHASE] {"runId":"x","phase":"world.base-open"}',
            '[NORA_RUNTIME_PHASE] {"phase":"world.base-open","durationMs":10}',
            '[NORA_RUNTIME_PHASE] not-json',
        ].join('\n'));

        assert.deepEqual(events, []);
    });
});
