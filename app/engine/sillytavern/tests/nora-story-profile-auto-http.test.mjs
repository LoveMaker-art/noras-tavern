import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import crypto from 'node:crypto';
import { createStCardCodec } from '../src/nora-world-core/st-card-codec.js';
import express from 'express';
import { createNoraWorldCore } from '../src/nora-world-core/index.js';
import { setConfigFilePath } from '../src/util.js';

setConfigFilePath(fileURLToPath(new URL('../default/config.yaml', import.meta.url)));
const { router } = await import('../src/endpoints/nora-story-profile.js');
const { diskCache } = await import('../src/endpoints/characters.js');

async function fixture(t) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nora-auto-settings-http-'));
    const userRoot = path.join(root, 'default-user'), stateDirectory = path.join(userRoot, 'profile');
    fs.mkdirSync(userRoot);
    const savedEnvironment = Object.fromEntries(['TAVERN_APP_DIR', 'TAVERN_STATE_DIR', 'TAVERN_PYTHON', 'HERMES_HOME', 'TAVERN_HERMES_MEMORIES_DIR',
        'TAVERN_HERMES_STATE_DB', 'PYTHONPATH', 'PYTHONDONTWRITEBYTECODE'].map(key => [key, process.env[key]]));
    Object.assign(process.env, { TAVERN_APP_DIR: path.resolve('../..'), TAVERN_STATE_DIR: stateDirectory,
        TAVERN_HERMES_MEMORIES_DIR: path.join(root, 'memories'), TAVERN_HERMES_STATE_DB: path.join(root, 'missing.db'), PYTHONDONTWRITEBYTECODE: '1' });
    const directories = { root: userRoot };
    for (const name of ['chats', 'characters', 'worlds', 'backups', 'openAI_Settings', 'instruct', 'context', 'sysprompt', 'reasoning']) {
        directories[name] = path.join(userRoot, name); fs.mkdirSync(directories[name]);
    }
    const app = express(); app.use(express.json());
    app.use((request, _response, next) => { request.user = { directories }; next(); });
    app.use('/profile', router);
    const server = http.createServer(app);
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    const base = `http://127.0.0.1:${server.address().port}/profile`;
    t.after(async () => {
        server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
        for (const [key, value] of Object.entries(savedEnvironment)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
        fs.rmSync(root, { recursive: true, force: true });
    });
    const request = (route, value) => fetch(base + route, value === undefined ? {} : {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value),
    });
    return { root, stateDirectory, userRoot, directories, base, preferenceFile: path.join(userRoot, 'story_profile_preferences.json'), request };
}

test('current and main compatibility APIs read and change the same choice without rewriting legacy data', async t => {
    const f = await fixture(t), legacy = JSON.stringify({ automatic_reflection: { noticeVersion: 1, enabled: false }, retained: ['original'] });
    fs.writeFileSync(f.preferenceFile, legacy);
    let response = await f.request('/settings');
    assert.equal(response.status, 200); assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal((await response.json()).auto_enabled, false);
    response = await f.request('/automatic-preferences');
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { enabled: false, consentRequired: false, model: null });
    response = await f.request('/automatic-preferences', { enabled: true });
    assert.equal(response.status, 200); assert.equal((await response.json()).enabled, true);
    assert.equal((await (await f.request('/settings')).json()).auto_enabled, true);
    response = await f.request('/settings', { auto_enabled: false });
    assert.equal(response.status, 200); assert.equal((await response.json()).auto_enabled, false);
    assert.equal((await (await f.request('/automatic-preferences')).json()).enabled, false);
    assert.equal(fs.readFileSync(f.preferenceFile, 'utf8'), legacy);
    assert.equal((await f.request('/automatic-preferences', { enabled: 'false' })).status, 400);
    fs.writeFileSync(f.preferenceFile, '{changed and corrupt');
    for (const route of ['/settings', '/automatic-preferences']) {
        response = await f.request(route);
        assert.equal(response.status, 503); assert.equal(response.headers.get('cache-control'), 'no-store');
        assert.equal((await response.json()).code, 'STORY_PROFILE_SETTINGS_UNREADABLE');
    }
    assert.equal(fs.readFileSync(f.preferenceFile, 'utf8'), '{changed and corrupt');
});

async function listen(t, app) {
    const server = http.createServer(app);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
    return `http://127.0.0.1:${server.address().port}`;
}
const hash = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

test('real HTTP and Python reflection: choice, manual independence, partial learning, disable between requests and data protection', async t => {
    t.after(() => diskCache.dispose());
    const f = await fixture(t), root = f.userRoot, { directories, base } = f;
    const post = (route, value) => f.request(route, value);
    const oldDataRoot = globalThis.DATA_ROOT; globalThis.DATA_ROOT = root;
    t.after(() => { globalThis.DATA_ROOT = oldDataRoot; });
    let calls = 0, learningCalls = 0, failDerived = false, stopDuringReply = false;
    const dispatches = [];
    const provider = await listen(t, async (request, response) => {
        let raw = ''; for await (const chunk of request) raw += chunk;
        const input = JSON.parse(raw); calls++;
        assert.equal(input.model, 'isolated-text-model');
        const derived = input.messages[0].content.includes('story_tastes=');
        const saved = path.join(f.stateDirectory, 'story_profile_preference_settings.json');
        dispatches.push({ phase: derived ? 'summary' : 'extract',
            enabled_at_dispatch: fs.existsSync(saved) ? JSON.parse(fs.readFileSync(saved, 'utf8')).auto_enabled : true });
        if (derived && failDerived) { response.statusCode = 503; return response.end('{"error":"isolated derived failure"}'); }
        if (!derived && stopDuringReply) {
            stopDuringReply = false;
            assert.equal((await post('/automatic-preferences', { enabled: false })).status, 200);
        }
        // Baseline 1.31 preserves the request-choice scenarios while using the
        // evidence-bound extraction and four-category summary contracts.
        const content = derived ? JSON.stringify({ story_tastes: ['喜欢慢热人物关系'], narrative_habits: [], co_creation: [], boundaries: [] })
            : JSON.stringify({ preferences: [{
                text: ['喜欢慢热克制的人物关系。', '偏爱星际背景下的探险故事。', '不希望出现身体伤害描写。', '希望用第一人称作出关键选择。'][learningCalls++],
                evidence_ids: [JSON.parse(input.messages[1].content).find(message => message.role === 'user' && !message.context_only).id],
            }] });
        response.setHeader('Content-Type', 'application/json');
        response.end(JSON.stringify({ choices: [{ message: { content } }] }));
    });
    const settings = path.join(root, 'settings.json');
    fs.writeFileSync(settings, JSON.stringify({ sentinel: 'preserve config', main_api: 'openai', oai_settings: {
        chat_completion_source: 'custom', custom_url: provider, custom_model: 'isolated-text-model', openai_max_tokens: 1000,
    } }));
    const codec = createStCardCodec({ serverRoot: process.cwd() });
    const card = await codec.decode({ format: 'json', buffer: Buffer.from(JSON.stringify({ name: 'Synthetic character', description: 'Keep this role' })) });
    const avatar = path.join(directories.characters, 'fixture.png'); fs.writeFileSync(avatar, card.runtimeCardBuffer);
    const core = createNoraWorldCore({ root: path.join(root, 'nora-world-core'), materializer: { materialize: async () => ({
        runtimeCard: { engine: 'sillytavern', binding: { avatar: 'fixture.png' }, ownership: 'owned' },
        defaultSession: { engine: 'sillytavern', binding: { chat_id: 'story' }, openingState: 'empty' }, knowledge: [], declaredCapabilities: [],
    }) } });
    const { world } = await core.createWorld({ name: 'Synthetic world', persona: { name: 'Player', description: 'Keep persona' },
        source: { type: 'character-card', sha256: 'a'.repeat(64), original_name: 'fixture.png', format: 'v3-png' } }, { idempotencyKey: 'consent-world' });
    fs.mkdirSync(path.join(directories.chats, 'fixture'));
    const chatFile = path.join(directories.chats, 'fixture/story.jsonl');
    function writeTurns(turns) {
        const header = { chat_metadata: { nora_world: { id: world.world_id }, nora_session: { id: world.sessions.default_session_id } } };
        const messages = Array.from({ length: turns * 2 }, (_, i) => ({ name: i % 2 ? 'Narrator' : 'Player', is_user: i % 2 === 0, mes: `Synthetic story ${i}`, send_date: `${i}` }));
        fs.writeFileSync(chatFile, [header, ...messages].map(value => JSON.stringify(value)).join('\n'));
    }
    writeTurns(15);
    const protectedHash = () => ({ settings: hash(settings), card: hash(avatar), world: JSON.stringify(world) });
    const protectedBefore = protectedHash();
    const settingsResponse = await (await fetch(base + '/automatic-preferences')).json();
    assert.equal(settingsResponse.enabled, true);
    assert.equal(settingsResponse.model.name, 'isolated-text-model');
    assert.doesNotMatch(JSON.stringify(settingsResponse), /api_key|base_url|Bearer/);
    const initialChat = hash(chatFile);
    await fetch(base + '/card'); await fetch(base + `/checkpoint/${world.world_id}`);
    assert.equal(calls, 0, 'reading a default or existing profile does not generate');
    const checkpoint = async () => (await post('/checkpoint', { world_id: world.world_id })).json();
    const idle = async () => {
        for (let n = 0; n < 500; n++) {
            const state = await (await fetch(base + `/checkpoint/${world.world_id}`)).json();
            if (!state.running) return state;
            await new Promise(resolve => setTimeout(resolve, 10));
        }
        throw new Error('isolated reflection did not settle');
    };
    const admission = await post('/checkpoint', { world_id: world.world_id });
    assert.equal(admission.status, 202);
    assert.equal((await admission.json()).scheduled, true);
    assert.equal((await idle()).reflected_at_turns, 15);
    assert.equal(JSON.parse(fs.readFileSync(path.join(f.stateDirectory, 'story_profile.json'), 'utf8')).stats.event_count, 1);
    assert.equal(calls, 2, 'Node and Python both allow a default-on checkpoint without a saved choice');
    assert.equal(fs.existsSync(path.join(root, 'story_profile_preferences.json')), false);
    assert.equal((await post('/automatic-preferences', { enabled: false })).status, 200);
    assert.equal((await checkpoint()).scheduled, false);
    const sameSourceManual = await post('/reflect', { world_id: world.world_id });
    assert.equal(sameSourceManual.status, 200, await sameSourceManual.text());
    assert.equal(calls, 2, 'same-source manual review reuses the confirmed job instead of repeating paid requests');
    assert.equal(hash(chatFile), initialChat);
    writeTurns(16);
    const manualChat = hash(chatFile);
    const manual = await post('/reflect', { world_id: world.world_id });
    assert.equal(manual.status, 200, await manual.text());
    assert.equal(calls, 4, 'manual reflection may learn and refresh, without enabling automatic use');
    assert.equal((await (await fetch(base + '/automatic-preferences')).json()).enabled, false);
    assert.equal((await post('/automatic-preferences', { enabled: 'true' })).status, 400);
    assert.equal((await post('/automatic-preferences', { enabled: true })).status, 200);
    const afterFirst = calls;
    assert.equal((await checkpoint()).scheduled, false); assert.equal(calls, afterFirst);
    assert.equal(hash(chatFile), manualChat);
    writeTurns(31); failDerived = true;
    assert.equal((await checkpoint()).scheduled, true);
    const partial = await idle();
    assert.equal(partial.reflected_at_turns, 31);
    assert.equal(partial.status, 'partial');
    assert.equal(partial.stage, 'summary');
    assert.equal(partial.summary_status, 'failed');
    assert.equal(partial.extraction_complete, true);
    const profileFile = path.join(root, 'profile/story_profile.json');
    const profileBeforeRetry = hash(profileFile), partialCalls = calls;
    assert.equal((await checkpoint()).scheduled, false);
    assert.equal(calls, partialCalls); assert.equal(hash(profileFile), profileBeforeRetry, 'partial learning must not be repeated');
    const preferencesBeforeRecovery = JSON.parse(fs.readFileSync(profileFile, 'utf8')).preferences;
    failDerived = false;
    const recovery = await post('/reflect', { world_id: world.world_id });
    assert.equal(recovery.status, 200, await recovery.text());
    assert.equal(calls, partialCalls + 1, 'partial recovery only retries the saved summary, without extracting or learning again');
    assert.deepEqual(JSON.parse(fs.readFileSync(profileFile, 'utf8')).preferences, preferencesBeforeRecovery);
    const beforeStoppedCall = calls;
    writeTurns(46); stopDuringReply = true;
    assert.equal((await checkpoint()).scheduled, true);
    const stopped = await idle();
    assert.equal(calls, beforeStoppedCall + 1, 'turning off during the first reply prevents the second derived request');
    assert.equal(stopped.reflected_at_turns, 46);
    assert.equal(stopped.status, 'partial');
    assert.equal(stopped.extraction_complete, true);
    assert.equal(stopped.last_code, 'STORY_PROFILE_AUTO_REFLECTION_DISABLED');
    const stoppedProfile = hash(profileFile), stoppedChat = hash(chatFile);
    assert.equal((await checkpoint()).scheduled, false);
    await fetch(base + '/card');
    assert.equal(calls, beforeStoppedCall + 1); assert.equal(hash(profileFile), stoppedProfile); assert.equal(hash(chatFile), stoppedChat);
    assert.equal((await (await f.request('/settings')).json()).auto_enabled, false);
    assert.deepEqual(dispatches.slice(-1), [{ phase: 'extract', enabled_at_dispatch: true }]);
    const stoppedEvents = JSON.parse(fs.readFileSync(profileFile, 'utf8')).stats.event_count;
    const manualContinuation = await post('/reflect', { world_id: world.world_id });
    assert.equal(manualContinuation.status, 200);
    assert.equal((await manualContinuation.json()).status, 'completed');
    assert.equal(calls, beforeStoppedCall + 2, 'manual continuation retries only the saved summary while automatic use stays off');
    assert.deepEqual(dispatches.slice(-2), [
        { phase: 'extract', enabled_at_dispatch: true }, { phase: 'summary', enabled_at_dispatch: false },
    ]);
    assert.equal(JSON.parse(fs.readFileSync(profileFile, 'utf8')).stats.event_count, stoppedEvents);
    assert.equal((await checkpoint()).reason, 'auto_disabled');
    assert.equal(hash(chatFile), stoppedChat);
    assert.deepEqual(protectedHash(), protectedBefore);
    assert.deepEqual(await core.getWorld(world.world_id), world);
});
