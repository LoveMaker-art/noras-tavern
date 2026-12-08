import { describe } from 'node:test';

// Await each domain block so its hooks and global fixtures finish before the next.

// nora-mvu-diagnostics.test.mjs
await describe("mvu diagnostics", async () => {
    const { default: assert } = await import("node:assert/strict");
    const { default: fs } = await import("node:fs/promises");
    const { default: os } = await import("node:os");
    const { default: path } = await import("node:path");
    const { default: test } = await import("node:test");

    const { createMvuDiagnosticStore, normalizeMvuDiagnostic } = await import("../src/nora-mvu-diagnostics.js");
    const { reportMvuDiagnostic } = await import("../../../native-extensions/nora-mvu/diagnostics-reporter.js");

    test('MVU diagnostics preserve actionable evidence while redacting credentials and bounding content', () => {
        const event = normalizeMvuDiagnostic({
            kind: 'mvu-update-failed',
            identity: 'session:test',
            chatId: 'chat:test',
            occurredAt: 1788318000000,
            code: 'MVU_COMMAND_VALIDATION_FAILED',
            stage: 'validation',
            summary: `Authorization: Bearer secret-token api_key=top-secret ${'x'.repeat(2000)}`,
            commandCount: 2,
            attempt: 2,
            durationMs: 8331.49,
            validationErrors: [
                { commandType: '_.set', reason: 'path gender expected enum token=private' },
            ],
        }, { user: 'default-user', receivedAt: '2026-09-02T00:00:00.000Z' });

        assert.equal(event.kind, 'mvu-update-failed');
        assert.equal(event.code, 'MVU_COMMAND_VALIDATION_FAILED');
        assert.equal(event.stage, 'validation');
        assert.equal(event.commandCount, 2);
        assert.equal(event.durationMs, 8331.5);
        assert.match(event.summary, /\[redacted\]/);
        assert.doesNotMatch(JSON.stringify(event), /secret-token|top-secret|private/);
        assert.ok(event.summary.length <= 800);
        assert.deepEqual(event.validationErrors, [{ commandType: '_.set', reason: 'path gender expected enum token=[redacted]' }]);
        assert.equal(normalizeMvuDiagnostic({ code: 'MVU_UPDATE_FAILED' }).attempt, null);
    });

    test('MVU diagnostic store persists bounded NDJSON and returns newest events first', async (t) => {
        const root = await fs.mkdtemp(path.join(os.tmpdir(), 'nora-mvu-diagnostics-'));
        t.after(() => fs.rm(root, { recursive: true, force: true }));
        const store = createMvuDiagnosticStore({ maxFileBytes: 1400 });
        const directories = { root };
        const base = normalizeMvuDiagnostic({
            kind: 'mvu-update-failed', identity: 'session:a', code: 'MVU_NO_UPDATE_COMMAND',
            stage: 'validation', summary: 'No command.', occurredAt: 1,
        });

        await store.append(directories, base);
        await store.append(directories, { ...base, identity: 'session:b', occurredAt: 2 });
        const recent = await store.recent(directories, 10);

        assert.equal(recent[0].identity, 'session:b');
        assert.equal(recent[1].identity, 'session:a');
        const text = await fs.readFile(path.join(root, 'nora-telemetry', 'mvu-diagnostics.ndjson'), 'utf8');
        assert.equal(text.trim().split('\n').length, 2);
    });

    test('diagnostics distinguish persisted partial changes from rejected updates', () => {
        const payload = { kind: 'mvu-update-partial', persisted: true, commandCount: 3, acceptedCount: 2,
            protocol: 'legacy', mode: 'extra-model', fallbackReason: 'token=private', code: 'MVU_COMMAND_VALIDATION_FAILED' };
        const result = normalizeMvuDiagnostic(payload);
        assert.equal(result.kind, 'mvu-update-partial');
        assert.equal(result.persisted, true);
        assert.equal(result.acceptedCount, 2);
        assert.equal(result.protocol, 'legacy');
        assert.equal(result.mode, 'extra-model');
        assert.equal(result.fallbackReason, 'token=[redacted]');
        assert.equal(normalizeMvuDiagnostic({ ...payload, persisted: false }).kind, 'mvu-update-failed');
    });

    test('legacy script-owned updates preserve unknown acceptance separately from failure', () => {
        const payload = { kind: 'mvu-update-unverified', persisted: true, protocol: 'legacy', code: 'MVU_EXECUTION_UNVERIFIED', commandCount: 1, acceptedCount: 0 };
        const event = normalizeMvuDiagnostic(payload);
        assert.equal(event.kind, 'mvu-update-unverified');
        assert.equal(event.acceptedCount, 0);
        assert.equal(normalizeMvuDiagnostic({ ...payload, protocol: 'nora-mvu/1' }).kind, 'mvu-update-failed');
        assert.equal(normalizeMvuDiagnostic({ ...payload, persisted: false }).kind, 'mvu-update-failed');
    });

    test('browser reporter posts the current chat identity without exposing unrelated settings', async () => {
        const requests = [];
        const result = await reportMvuDiagnostic({ code: 'MVU_REQUEST_FAILED', summary: 'upstream unavailable' }, {
            getContext: () => ({
                chatId: 'chat:active',
                extensionSettings: { mvu_settings: { api_key: 'must-not-leak' } },
                getRequestHeaders: () => ({ 'Content-Type': 'application/json', 'X-CSRF-Token': 'csrf' }),
            }),
            fetcher: async (url, options) => {
                requests.push({ url, options, body: JSON.parse(options.body) });
                return { ok: true, status: 204 };
            },
        });

        assert.equal(result, true);
        assert.equal(requests[0].url, '/api/nora-mvu-diagnostics/report');
        assert.equal(requests[0].body.chatId, 'chat:active');
        assert.equal(JSON.stringify(requests[0].body).includes('must-not-leak'), false);
    });
});

// nora-mvu-trace.test.mjs
await describe("mvu trace", async () => {
    const { default: test } = await import("node:test");
    const { default: assert } = await import("node:assert/strict");
    const { default: fs } = await import("node:fs/promises");
    const { default: os } = await import("node:os");
    const { default: path } = await import("node:path");
    const { EventEmitter } = await import("node:events");
    const { traceConfig, normalizeTrace, traceGeneration, traceProviderRequest } = await import("../src/nora-mvu-trace.js");
    const { createMvuTraceClient } = await import("../../../native-extensions/nora-mvu/trace-client.js");
    const { default: express } = await import("express");
    const { default: vm } = await import("node:vm");

    test('trace defaults off, expires, and never records credentials or reasoning', async t => {
        const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mvu-trace-test-'));
        t.after(() => fs.rm(root, { recursive: true, force: true }));
        assert.equal((await traceConfig({ root })).enabled, false);
        await fs.writeFile(path.join(root, '.nora-mvu-trace.json'), JSON.stringify({ expiresAt: Date.now() + 60000, chatId: 'test-chat' }));
        assert.equal((await traceConfig({ root })).enabled, true);
        const e = normalizeTrace({ stage: 'model-request', chatId: 'test-chat', detail: {
            api_key: 'private-key', reasoning_content: 'private-thinking',
            messages: [{ content: 'Authorization: Bearer abc-secret sk-1234567890abcdefgh' }],
        } });
        assert.doesNotMatch(JSON.stringify(e), /private-key|private-thinking|abc-secret|sk-1234567890abcdefgh/);
        const bounded = normalizeTrace({ detail: { content: 'x'.repeat(200000) } });
        assert.equal(bounded.truncated, true);
        assert.ok(bounded.detail.length < 140000);
    });

    test('wire trace preserves streaming bytes and correlates request/response; strips trace marker', async () => {
        const saved = [], bytes = [];
        const response = new EventEmitter();
        response.statusCode = 200;
        response.write = chunk => { bytes.push(chunk); return false; };
        response.end = chunk => { if (chunk) bytes.push(chunk); response.emit('finish'); return response; };
        const request = { user: { directories: { root: '/unused' }, profile: { handle: 'test' } }, body: {
            nora_mvu_trace: { chatId: 'chat', requestId: 'request-1' }, model: 'test', stream: true,
            messages: [{ role: 'system', content: 'Use nora-mvu/1. Update state only.' }], custom_key: 'secret',
        } };
        await traceGeneration(request, response, () => {}, {
            config: async () => ({ enabled: true, chatId: 'chat' }), append: async (_, event) => saved.push(event),
        });
        assert.equal('nora_mvu_trace' in request.body, false);
        const part = 'data: {"choices":[{"delta":{"reasoning_content":"hidden","content":"<NoraMvu>"}}]}\n\n';
        assert.equal(response.write(part), false);
        response.end('data: {"choices":[{"delta":{"content":"</NoraMvu>"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(bytes[0], part);
        assert.equal(saved.length, 2);
        assert.equal(saved[0].requestId, 'request-1');
        assert.equal(saved[1].requestId, 'request-1');
        assert.match(JSON.stringify(saved[1].detail), /NoraMvu/);
        assert.doesNotMatch(JSON.stringify(saved), /hidden|custom_key/);
    });

    test('disabled tracing does not wrap transport, but still removes internal marker', async () => {
        const response = { write() {}, end() {} }; const original = response.write;
        const req = { body: { nora_mvu_trace: { chatId: 'chat' } } };
        await traceGeneration(req, response, () => {}, { config: async () => ({ enabled: false }) });
        assert.equal(response.write, original);
        assert.equal('nora_mvu_trace' in req.body, false);
    });

    test('client captures parser input and failure without changing errors; respects chat and expiry', async () => {
        const posts = []; let listener, clock = 1000, chat = 'target';
        const trace = createMvuTraceClient({ now: () => clock, uuid: () => 'page-id',
            getContext: () => ({ chatId: chat, getRequestHeaders: () => ({}), eventTypes: { CHAT_COMPLETION_SETTINGS_READY: 'ready' }, eventSource: { on: (_, fn) => listener = fn } }),
            fetcher: async (url, opts) => {
                if (url.endsWith('/trace-config')) return { ok: true, json: async () => ({ enabled: true, chatId: 'target', expiresAt: 2000 }) };
                posts.push(JSON.parse(opts.body)); return { ok: true };
            },
        });
        await trace.start();
        const unrelated = {}; listener(unrelated); assert.deepEqual(unrelated, {});
        const close = trace.beginRequest('legacy');
        const data = {}; listener(data); assert.equal(data.nora_mvu_trace.chatId, 'target');
        assert.equal(data.nora_mvu_trace.protocol, 'legacy');
        const error = new Error('missing update block');
        const protocol = trace.wrapProtocol({ readNoraResponse: () => { throw error; } });
        assert.throws(() => protocol.readNoraResponse({ content: 'wrong', reasoning_content: 'hidden' }, '聊天消息'), e => e === error);
        assert.ok(posts.some(p => p.stage === 'parser-input'));
        assert.ok(posts.some(p => p.stage === 'parser-rejected'));
        assert.doesNotMatch(JSON.stringify(posts), /hidden/);
        close();
        const after = {}; listener(after); assert.deepEqual(after, {});
        trace.beginRequest('legacy', 'timed-out');
        trace.endRequest('timed-out');
        const timedOut = {}; listener(timedOut); assert.deepEqual(timedOut, {});
        const count = posts.length;
        chat = 'other'; trace.record('test'); assert.equal(posts.length, count);
        chat = 'target'; clock = 3000; trace.record('test'); assert.equal(posts.length, count);
        const expired = {}; listener(expired); assert.deepEqual(expired, {});
    });

    test('legacy wire trace retains empty-output evidence and numeric budgets without exposing reasoning', async () => {
        const saved = [], bytes = [];
        const res = new EventEmitter(); res.statusCode = 200;
        res.write = chunk => { bytes.push(chunk); return true; };
        res.end = chunk => { bytes.push(chunk); res.emit('finish'); };
        const req = { body: {
            nora_mvu_trace: { chatId: 'chat', requestId: 'legacy-1', kind: 'mvu-variable', protocol: 'legacy' },
            messages: [{ role: 'system', content: 'Update variables only.' }], max_tokens: 4000,
        } };
        await traceGeneration(req, res, () => {}, { config: async () => ({ enabled: true }), append: async (_, e) => saved.push(e) });
        const outgoing = { messages: [{ role: 'system', content: 'Final payload after transforms.' }], max_tokens: 3000 };
        const frozen = structuredClone(outgoing);
        traceProviderRequest(req, outgoing);
        const raw = JSON.stringify({ choices: [{ message: { content: '', reasoning_content: 'private-details' }, finish_reason: 'length' }], usage: { prompt_tokens: 20, completion_tokens: 4000 } });
        res.end(raw); await new Promise(resolve => setImmediate(resolve));
        assert.equal(bytes[0], raw);
        assert.equal(saved.length, 3);
        const request = JSON.parse(normalizeTrace(saved[0]).detail);
        assert.equal(saved[1].stage, 'provider-request');
        assert.deepEqual(saved[1].detail, frozen);
        assert.deepEqual(outgoing, frozen);
        const response = JSON.parse(normalizeTrace(saved[2]).detail);
        assert.equal(request.max_tokens, 4000);
        assert.equal(response.choices[0].contentLength, 0);
        assert.equal(response.choices[0].hasReasoning, true);
        assert.equal(response.choices[0].finish_reason, 'length');
        assert.equal(response.usage.completion_tokens, 4000);
        assert.doesNotMatch(JSON.stringify(saved), /private-details/);
    });

    test('streaming diagnostics retain closing tags after hundreds of small chunks', async () => {
        const saved = [];
        const response = new EventEmitter(); response.write = () => true; response.end = () => response.emit('finish');
        const request = { body: { nora_mvu_trace: { chatId: 'c' }, messages: [{ content: 'Use nora-mvu/1.' }] } };
        await traceGeneration(request, response, () => {}, { config: async () => ({ enabled: true }), append: async (_, e) => saved.push(e) });
        for (let i = 0; i < 400; i++) response.write('data: {"choices":[{"delta":{"content":"x"}}]}\n\n');
        response.write('data: {"choices":[{"delta":{"content":"</NoraMvu>"},"finish_reason":"stop"}]}\n\n');
        response.end(); await new Promise(resolve => setImmediate(resolve));
        assert.equal(saved[1].detail.choices[0].content, 'x'.repeat(400) + '</NoraMvu>');
        assert.equal(saved[1].truncated, false);
    });

    test('real HTTP boundary persists paired evidence privately without changing JSON reply', async t => {
        const writes = [], appendFile = fs.appendFile;
        t.mock.method(fs, 'appendFile', (file, data, options) => { writes.push({ file, options }); return appendFile(file, data, options); });
        const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mvu-http-trace-'));
        await fs.writeFile(path.join(root, '.nora-mvu-trace.json'), JSON.stringify({ expiresAt: Date.now() + 60000, chatId: 'fixture' }));
        const app = express(); app.use(express.json());
        app.use((req, _res, next) => { req.user = { directories: { root }, profile: { handle: 'fixture' } }; next(); });
        const reply = { choices: [{ message: { content: '<NoraMvu>{"protocol":"nora-mvu/1","operations":[]}</NoraMvu>', reasoning_content: 'private-reasoning' }, finish_reason: 'stop' }] };
        app.post('/generate', traceGeneration, (req, res) => {
            assert.equal(req.body.nora_mvu_trace, undefined);
            res.json(reply);
        });
        const server = app.listen(0, '127.0.0.1');
        await new Promise(resolve => server.once('listening', resolve));
        t.after(async () => { await new Promise(resolve => server.close(resolve)); await fs.rm(root, { recursive: true, force: true }); });
        const response = await fetch(`http://127.0.0.1:${server.address().port}/generate`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
            messages: [{ role: 'system', content: 'Use nora-mvu/1.' }], custom_key: 'private-key', nora_mvu_trace: { chatId: 'fixture', requestId: 'pair-1' },
        }) });
        assert.deepEqual(await response.json(), reply);
        const file = path.join(root, 'nora-telemetry/mvu-diagnostics.ndjson');
        let text = '';
        for (let i = 0; i < 50; i++) {
            try { text = await fs.readFile(file, 'utf8'); } catch {}
            if (text.trim().split('\n').length === 2) break;
            await new Promise(resolve => setTimeout(resolve, 10));
        }
        const events = text.trim().split('\n').map(JSON.parse);
        assert.deepEqual(events.map(e => e.requestId), ['pair-1', 'pair-1']);
        assert.equal(events[1].stage, 'model-response');
        assert.doesNotMatch(text, /private-key|private-reasoning/);
        assert.equal(writes.filter(item => item.file === file).length, 2);
        assert.ok(writes.every(item => item.options.mode === 0o600), 'the real writer must request owner-only creation');
        // Windows uses inherited ACLs; stat mode does not describe those rights.
        if (process.platform !== 'win32') assert.equal((await fs.stat(file)).mode & 0o777, 0o600);
    });

    test('Helper prelude reports a schema import failure before any Zod registration', async () => {
        const events = [], handlers = {}, original = [];
        const code = await fs.readFile(new URL('../../../native-extensions/JS-Slash-Runner/vendor/iframe/log.js', import.meta.url), 'utf8');
        const context = {
            getIframeName: () => 'TH-script--Zod Schema--schema-1',
            _th_impl: { _init() {}, _log() {}, _clearLog() {} },
            parent: { NoraMvu: { trace: { recordScript: (...args) => events.push(args) } } },
            window: { addEventListener: (event, listener) => { handlers[event] = listener; } },
            $: () => ({ on() {} }),
            console: Object.fromEntries(['log', 'info', 'debug', 'warn', 'error'].map(level => [level, (...args) => original.push([level, ...args])])),
        };
        vm.runInNewContext(code, context);
        handlers.error({ message: 'Failed to fetch dynamically imported module', filename: 'schema.js', lineno: 1 });
        context.console.error('script failed');
        assert.equal(events[0][0], 'schema-script-start');
        assert.equal(events[1][0], 'schema-script-error');
        assert.match(events[1][2].message, /Failed to fetch/);
        assert.equal(original[0][1], 'script failed');
    });
});

// nora-mvu-transaction-view.test.mjs
await describe("mvu transaction view", async () => {
    await import("./helpers/nora-locale-fixture.mjs");
    const { default: assert } = await import("node:assert/strict");
    const { default: test } = await import("node:test");

    const { createMvuTransactionView } = await import("../../../native-extensions/nora-ui/mvu-transaction-view.js");

    function node() {
        return {
            children: [],
            className: '',
            attributes: {},
            parentElement: null,
            textContent: '',
            append(...children) {
                children.forEach(child => {
                    child.parentElement = this;
                    this.children.push(child);
                });
            },
            setAttribute(name, value) { this.attributes[name] = String(value); },
            remove() {
                if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(child => child !== this);
                this.parentElement = null;
            },
        };
    }

    test('MVU transaction view presents live state and schedules terminal states for dismissal', () => {
        const host = node();
        host.scrollHeight = 120;
        host.scrollTop = 0;
        const timers = [];
        const view = createMvuTransactionView({
            host: () => host,
            createElement: node,
            setTimer: (callback, duration) => { timers.push({ callback, duration }); return timers.length; },
            clearTimer: () => {},
        });

        assert.equal(view.show('syncing'), true);
        assert.equal(host.children[0].attributes['data-status'], 'syncing');
        assert.equal(host.children[0].children[1].textContent, '正在同步MVU变量');
        assert.equal(timers.length, 0);

        view.show('committed');
        assert.equal(host.children.length, 1);
        assert.equal(host.children[0].children[1].textContent, 'MVU变量已更新');
        assert.equal(timers[0].duration, 1000);
        timers[0].callback();
        assert.equal(view.isVisible(), false);
        assert.equal(host.children.length, 0);

        view.show('no-change');
        assert.equal(host.children[0].children[1].textContent, 'MVU变量无变化');
        assert.equal(timers[1].duration, 1000);
        timers[1].callback();

        view.show('failed');
        assert.equal(host.children[0].children[1].textContent, 'MVU变量更新失败');
        assert.equal(timers[2].duration, 3000);

        view.clear();
        assert.equal(view.show('partial'), false);
        assert.equal(host.children.length, 0);
    });
});
