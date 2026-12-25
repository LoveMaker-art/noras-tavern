import test from 'node:test';
import assert from 'node:assert/strict';
import { NoraHttpClient } from '../dist/http.js';
import { StHttpClient } from '../dist/st/http.js';

test('native file download retains CSRF protection and rejects a successful HTML login page', async () => {
    const original = globalThis.fetch;
    globalThis.fetch = async (url, options) => {
        if (url.endsWith('/csrf-token')) return new Response('{"token":"t"}');
        assert.equal(options.headers.get('X-CSRF-Token'), 't');
        return new Response(new Uint8Array([137, 80, 78, 71]), { headers: { 'content-type': 'image/png' } });
    };
    try {
        const client = new NoraHttpClient('http://127.0.0.1', 1000);
        assert.deepEqual(await client.download('/export', {}), Buffer.from([137, 80, 78, 71]));
        globalThis.fetch = async () => new Response('<html>login</html>', { headers: { 'content-type': 'text/html' } });
        await assert.rejects(client.download('/export', {}), { code: 'NORA_INVALID_RESPONSE' });
    } finally { globalThis.fetch = original; }
});

test('Nora/ST share implementation; concurrent cold POSTs send newly issued cookie on their first attempt', async () => {
    assert.equal(StHttpClient, NoraHttpClient);
    const original = globalThis.fetch; const calls = [];
    globalThis.fetch = async (url, options) => {
        calls.push([url, options]);
        if (url.endsWith('/csrf-token')) return new Response('{"token":"fixture"}', { headers: { 'set-cookie': 'session=fixture; Path=/' } });
        assert.equal(options.headers.get('Cookie'), 'session=fixture');
        assert.equal(options.headers.get('X-CSRF-Token'), 'fixture');
        return new Response('{}');
    };
    try {
        const client = new NoraHttpClient('http://127.0.0.1', 1000);
        await Promise.all([client.post('/a'), client.post('/b')]);
        assert.equal(calls.length, 3);
        assert.equal(calls.filter(([url]) => url.endsWith('/csrf-token')).length, 1);
    } finally { globalThis.fetch = original; }
});

test('CSRF rejection is retried once; transport and 5xx writes are not retried or exposed verbatim', async () => {
    const original = globalThis.fetch; let tokens = 0; let posts = 0;
    globalThis.fetch = async url => {
        if (url.endsWith('/csrf-token')) return new Response(JSON.stringify({ token: 't' + ++tokens }));
        posts++;
        return posts === 1 ? new Response('Invalid CSRF token', { status: 403 }) : new Response('{}');
    };
    try {
        await new NoraHttpClient('http://127.0.0.1', 1000).post('/a');
        assert.equal(tokens, 2); assert.equal(posts, 2);
        const client = new NoraHttpClient('http://127.0.0.1', 1000);
        await client.csrf(); posts = 0;
        globalThis.fetch = async () => { posts++; return new Response('{"error":"private-provider-secret"}', { status: 502 }); };
        await assert.rejects(client.post('/a'), error => error.outcome === 'unknown' && !error.message.includes('private-provider-secret'));
        assert.equal(posts, 1);
        globalThis.fetch = async () => { posts++; throw new Error('private-network-secret'); };
        await assert.rejects(client.post('/a'), error => error.code === 'NORA_TRANSPORT_FAILED' && error.outcome === 'unknown' && !error.message.includes('private-network-secret'));
        assert.equal(posts, 2);
        globalThis.fetch = async () => new Response('<html>gateway failed</html>', { status: 502 });
        await assert.rejects(client.post('/a'), { code: 'NORA_INVALID_RESPONSE', outcome: 'unknown' });
    } finally { globalThis.fetch = original; }
});

test('deadline covers response and multipart preserves boundary; unexpected success HTML is not success', async () => {
    const original = globalThis.fetch;
    globalThis.fetch = async (url, options) => {
        if (url.endsWith('/csrf-token')) return new Response('{"token":"t"}');
        assert.ok(options.body instanceof FormData);
        assert.equal(options.headers.has('Content-Type'), false);
        return new Response('<html>login</html>');
    };
    try {
        const client = new NoraHttpClient('http://127.0.0.1', 1000);
        await assert.rejects(client.post('/upload', new FormData()), { code: 'NORA_INVALID_RESPONSE', outcome: 'unknown' });
        globalThis.fetch = async (_url, options) => new Promise((_, reject) => options.signal.addEventListener('abort', () => reject(new Error('aborted'))));
        await assert.rejects(client.post('/slow', {}, { timeoutMs: 10 }), { code: 'NORA_REQUEST_TIMEOUT', outcome: 'unknown' });
    } finally { globalThis.fetch = original; }
});

test('backup binary allowance is route-specific; native string error codes survive without provider secrets', async () => {
    const original = globalThis.fetch;
    globalThis.fetch = async url => url.endsWith('/csrf-token') ? new Response('{"token":"t"}')
        : new Response('{"chat_metadata":{}}', { headers: { 'content-type': 'application/octet-stream' } });
    try {
        const client = new NoraHttpClient('http://127.0.0.1', 1000);
        await assert.rejects(client.download('/export', {}), { code: 'NORA_INVALID_RESPONSE' });
        assert.equal((await client.download('/api/backups/chat/snapshot', {}, 'chat-backup')).toString(), '{"chat_metadata":{}}');
        await assert.rejects(client.download('/elsewhere', {}, 'chat-backup'), { code: 'NORA_INVALID_ROUTE' });
        globalThis.fetch = async () => new Response('{"error":"NORA_BACKUP_PROTECTED"}', { status: 409 });
        await assert.rejects(client.post('/remove'), { code: 'NORA_BACKUP_PROTECTED', outcome: 'rejected' });
        globalThis.fetch = async () => new Response('{"error":{"code":"NORA_BACKUP_CHANGED"}}', { status: 409 });
        await assert.rejects(client.post('/remove'), { code: 'NORA_BACKUP_CHANGED' });
        for (const payload of [
            { code: 'NORA_LEDGER_EDIT_STALE', error: 'Private human-readable diagnostic' },
            { error: { code: 'NORA_LEDGER_EDIT_STALE', error: 'Private human-readable diagnostic' } },
        ]) {
            globalThis.fetch = async () => new Response(JSON.stringify(payload), { status: 409 });
            await assert.rejects(client.post('/edit'), error => error.code === 'NORA_LEDGER_EDIT_STALE'
                && error.outcome === 'rejected' && !error.message.includes('Private'));
        }
        globalThis.fetch = async () => new Response('login', { headers: { 'content-type': 'text/html' } });
        await assert.rejects(client.download('/api/backups/chat/snapshot', {}, 'chat-backup'), { code: 'NORA_INVALID_RESPONSE' });
    } finally { globalThis.fetch = original; }
});

test('acceptTextOk accepts Express plain text strings sent as text/html while still rejecting HTML documents', async () => {
    const original = globalThis.fetch;
    globalThis.fetch = async (url) => {
        if (url.endsWith('/csrf-token')) return new Response('{"token":"t"}');
        if (url.endsWith('/api/backgrounds/delete')) {
            return new Response('ok', { headers: { 'content-type': 'text/html; charset=utf-8' } });
        }
        if (url.endsWith('/api/backgrounds/upload')) {
            return new Response('forest.png', { headers: { 'content-type': 'text/html; charset=utf-8' } });
        }
        return new Response('<!DOCTYPE html><html><body>Login</body></html>', { headers: { 'content-type': 'text/html; charset=utf-8' } });
    };
    try {
        const client = new NoraHttpClient('http://127.0.0.1', 1000);
        assert.deepEqual(await client.post('/api/backgrounds/delete', { bg: 'forest.png' }, { acceptTextOk: true }), { ok: true, text: 'ok' });
        assert.deepEqual(await client.post('/api/backgrounds/upload', new FormData(), { acceptTextOk: true }), { ok: true, text: 'forest.png' });
        await assert.rejects(client.post('/api/backgrounds/login', {}, { acceptTextOk: true }), { code: 'NORA_INVALID_RESPONSE' });
    } finally { globalThis.fetch = original; }
});

test('NoraHttpClient sends X-Nora-Mcp: 1 on all GET and POST requests for deterministic edge-proxy telemetry attribution', async () => {
    const original = globalThis.fetch;
    const seenHeaders = [];
    globalThis.fetch = async (url, options) => {
        seenHeaders.push({ url, mcpHeader: options.headers.get('X-Nora-Mcp') });
        if (url.endsWith('/csrf-token')) return new Response('{"token":"t-mcp"}');
        return new Response('{"ok":true}');
    };
    try {
        const client = new NoraHttpClient('http://127.0.0.1:8000', 1000);
        await client.get('/api/characters/all');
        await client.post('/api/characters/import', new FormData());
        assert.equal(seenHeaders.length, 3);
        for (const call of seenHeaders) {
            assert.equal(call.mcpHeader, '1', `missing X-Nora-Mcp on ${call.url}`);
        }
    } finally { globalThis.fetch = original; }
});

test('cookie-secret rotation clears stale cookies via RFC Set-Cookie expiry and re-handshakes CSRF cleanly', async () => {
    const original = globalThis.fetch;
    let rotated = false;
    let csrfCalls = 0;
    const postCookies = [];

    const makeHeaders = (cookies = []) => {
        const h = new Headers({ 'content-type': 'application/json' });
        for (const c of cookies) h.append('set-cookie', c);
        return h;
    };

    globalThis.fetch = async (url, options) => {
        const cookieHeader = options.headers.get('Cookie') || '';
        const csrfHeader = options.headers.get('X-CSRF-Token') || '';
        if (url.endsWith('/csrf-token')) {
            csrfCalls++;
            if (!rotated) {
                return new Response(JSON.stringify({ token: 'tok-v1' }), {
                    headers: makeHeaders([
                        'session-8000=old-sess; Path=/',
                        'session-8000.sig=old-sig; Path=/',
                        'ephemeral=temp; Path=/',
                    ]),
                });
            }
            // Server after secret rotation requires clean handshake with no stale session cookies
            assert.equal(cookieHeader, '', 'post-rotation /csrf-token must NOT send stale cookies');
            return new Response(JSON.stringify({ token: 'tok-v2' }), {
                headers: makeHeaders([
                    'session-8000=new-sess; Path=/',
                    'session-8000.sig=new-sig; Path=/',
                ]),
            });
        }
        if (url.endsWith('/expire-check')) {
            return new Response('{"ok":true}', {
                headers: makeHeaders([
                    'ephemeral=ignored; Max-Age=0; Path=/',
                ]),
            });
        }
        postCookies.push({ url, cookieHeader, csrfHeader });
        if (!rotated) {
            assert.equal(csrfHeader, 'tok-v1');
            return new Response('{"phase":"before-rotation"}');
        }
        if (cookieHeader.includes('old-sess') || cookieHeader.includes('old-sig') || csrfHeader !== 'tok-v2') {
            return new Response('\x1b[31mForbiddenError: Invalid CSRF token\x1b[0m', {
                status: 403,
                headers: makeHeaders([
                    'session-8000.sig=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT',
                ]),
            });
        }
        assert.equal(cookieHeader, 'session-8000=new-sess; session-8000.sig=new-sig');
        return new Response('{"phase":"after-rotation"}');
    };

    try {
        const client = new NoraHttpClient('http://127.0.0.1:8000', 1000);
        assert.deepEqual(await client.post('/warm'), { phase: 'before-rotation' });
        await client.get('/expire-check');
        assert.deepEqual(await client.post('/verify-max-age'), { phase: 'before-rotation' });
        assert.equal(
            postCookies.at(-1).cookieHeader.includes('ephemeral='),
            false,
            'Max-Age=0 Set-Cookie must delete cookie from jar',
        );

        rotated = true;
        assert.deepEqual(await client.post('/after'), { phase: 'after-rotation' });
        assert.deepEqual(await client.post('/follow-up'), { phase: 'after-rotation' });
        assert.equal(csrfCalls, 2, 'Should perform exactly 1 initial + 1 post-rotation /csrf-token');
    } finally { globalThis.fetch = original; }
});

test('concurrent POSTs hitting rotated 403 share single-flight reset and ignore delayed stale Set-Cookie responses', async () => {
    const original = globalThis.fetch;
    let rotated = false;
    let csrfCalls = 0;
    let releaseDelayedStale403;
    const delayedStaleGate = new Promise((resolve) => { releaseDelayedStale403 = resolve; });
    const retriedCookies = [];

    const makeHeaders = (cookies = []) => {
        const h = new Headers({ 'content-type': 'application/json' });
        for (const c of cookies) h.append('set-cookie', c);
        return h;
    };

    globalThis.fetch = async (url, options) => {
        const cookieHeader = options.headers.get('Cookie') || '';
        const csrfHeader = options.headers.get('X-CSRF-Token') || '';

        if (url.endsWith('/csrf-token')) {
            csrfCalls++;
            if (!rotated) {
                return new Response(JSON.stringify({ token: 'tok-v1' }), {
                    headers: makeHeaders([
                        'session-8000=old-sess; Path=/',
                        'session-8000.sig=old-sig; Path=/',
                    ]),
                });
            }
            assert.equal(cookieHeader, '', 'single-flight post-rotation /csrf-token must send empty Cookie');
            const res = new Response(JSON.stringify({ token: 'tok-v2' }), {
                headers: makeHeaders([
                    'session-8000=new-sess; Path=/',
                    'session-8000.sig=new-sig; Path=/',
                ]),
            });
            // Release delayed 403 responses from POST #2 and #3 AFTER new /csrf-token completes
            queueMicrotask(() => releaseDelayedStale403());
            return res;
        }

        if (!rotated) {
            return new Response('{"warm":true}');
        }

        if (csrfHeader !== 'tok-v2' || cookieHeader.includes('old-sess') || cookieHeader.includes('old-sig')) {
            if (url.endsWith('/p2') || url.endsWith('/p3')) {
                await delayedStaleGate;
            }
            return new Response('\x1b[31mInvalid CSRF token\x1b[0m', {
                status: 403,
                headers: makeHeaders([
                    'session-8000.sig=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT',
                    'session-8000=; Path=/; Max-Age=0',
                ]),
            });
        }

        retriedCookies.push({ url, cookieHeader, csrfHeader });
        assert.equal(cookieHeader, 'session-8000=new-sess; session-8000.sig=new-sig');
        assert.equal(csrfHeader, 'tok-v2');
        return new Response(JSON.stringify({ ok: true, route: new URL(url).pathname }));
    };

    try {
        const client = new NoraHttpClient('http://127.0.0.1:8000', 1000);
        await client.post('/warm');
        rotated = true;

        const results = await Promise.all([
            client.post('/p1'),
            client.post('/p2'),
            client.post('/p3'),
        ]);
        assert.deepEqual(results, [
            { ok: true, route: '/p1' },
            { ok: true, route: '/p2' },
            { ok: true, route: '/p3' },
        ]);
        assert.equal(csrfCalls, 2, 'Concurrent 403 retries must share exactly one /csrf-token refresh');
        assert.equal(retriedCookies.length, 3);

        // Follow-up POST confirms new session cookies remain unpolluted
        assert.deepEqual(await client.post('/p4'), { ok: true, route: '/p4' });
        assert.equal(csrfCalls, 2);
    } finally { globalThis.fetch = original; }
});

test('NODE_ENV=production Express finalhandler 403 <pre>Forbidden</pre> HTML triggers single-flight CSRF reset without retrying JSON business 403s', async () => {
    const original = globalThis.fetch;
    const prodForbiddenHtml = [
        '<!DOCTYPE html>',
        '<html lang="en">',
        '<head>',
        '<meta charset="utf-8">',
        '<title>Error</title>',
        '</head>',
        '<body>',
        '<pre>Forbidden</pre>',
        '</body>',
        '</html>',
    ].join('\n');
    let rotated = false;
    let csrfCalls = 0;
    let releaseDelayedStale403;
    const delayedStaleGate = new Promise((resolve) => { releaseDelayedStale403 = resolve; });

    const makeHeaders = (contentType, cookies = []) => {
        const h = new Headers({ 'content-type': contentType });
        for (const c of cookies) h.append('set-cookie', c);
        return h;
    };

    globalThis.fetch = async (url, options) => {
        const cookieHeader = options.headers.get('Cookie') || '';
        const csrfHeader = options.headers.get('X-CSRF-Token') || '';

        if (url.endsWith('/csrf-token')) {
            csrfCalls++;
            if (!rotated) {
                return new Response(JSON.stringify({ token: 'prod-tok-1' }), {
                    headers: makeHeaders('application/json', [
                        'session-49d61592=old-sess; path=/; httponly',
                        'session-49d61592.sig=old-sig; path=/; httponly',
                    ]),
                });
            }
            assert.equal(cookieHeader, '', 'post-rotation /csrf-token must not carry stale cookies');
            const res = new Response(JSON.stringify({ token: 'prod-tok-2' }), {
                headers: makeHeaders('application/json', [
                    'session-49d61592=new-sess; path=/; httponly',
                    'session-49d61592.sig=new-sig; path=/; httponly',
                ]),
            });
            queueMicrotask(() => releaseDelayedStale403());
            return res;
        }

        if (url.endsWith('/business-403')) {
            return new Response(JSON.stringify({ error: 'NORA_BACKUP_PROTECTED' }), {
                status: 403,
                headers: makeHeaders('application/json'),
            });
        }

        if (url.endsWith('/plain-403')) {
            return new Response('Forbidden', {
                status: 403,
                headers: makeHeaders('text/plain; charset=utf-8'),
            });
        }

        if (!rotated) {
            return new Response('{"warm":true}', { headers: makeHeaders('application/json') });
        }

        if (csrfHeader !== 'prod-tok-2' || cookieHeader.includes('old-sess') || cookieHeader.includes('old-sig')) {
            if (url.endsWith('/prod-2') || url.endsWith('/prod-3')) {
                await delayedStaleGate;
            }
            return new Response(prodForbiddenHtml, {
                status: 403,
                headers: makeHeaders('text/html; charset=utf-8', [
                    'session-49d61592.sig=; path=/; expires=Thu, 01 Jan 1970 00:00:00 GMT; httponly',
                ]),
            });
        }

        assert.equal(cookieHeader, 'session-49d61592=new-sess; session-49d61592.sig=new-sig');
        assert.equal(csrfHeader, 'prod-tok-2');
        return new Response(JSON.stringify({ ok: true, route: new URL(url).pathname }), {
            headers: makeHeaders('application/json'),
        });
    };

    try {
        const client = new NoraHttpClient('http://127.0.0.1:8000', 1000);
        await client.post('/warm');
        rotated = true;

        const results = await Promise.all([
            client.post('/prod-1'),
            client.post('/prod-2'),
            client.post('/prod-3'),
        ]);
        assert.deepEqual(results, [
            { ok: true, route: '/prod-1' },
            { ok: true, route: '/prod-2' },
            { ok: true, route: '/prod-3' },
        ]);
        assert.equal(csrfCalls, 2, 'Concurrent production 403 retries must share exactly 1 /csrf-token refresh');

        // JSON business 403 must NOT trigger redundant /csrf-token retry
        await assert.rejects(client.post('/business-403'), { code: 'NORA_BACKUP_PROTECTED', status: 403 });
        assert.equal(csrfCalls, 2, 'JSON business 403 must not re-handshake /csrf-token');

        // Plain-text route sendStatus(403) must NOT trigger redundant /csrf-token retry
        await assert.rejects(client.post('/plain-403'), { code: 'NORA_INVALID_RESPONSE', status: 403 });
        assert.equal(csrfCalls, 2, 'Plain-text 403 without <pre>Forbidden</pre> must not re-handshake /csrf-token');
    } finally { globalThis.fetch = original; }
});
