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
