import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { recordToolAudit } from '../dist/st/audit-log.js';
import { manageTelemetry, resolveTelemetryPolicy } from '../dist/st/telemetry-control.js';

const mcpRoot = fileURLToPath(new URL('..', import.meta.url));

async function createTempEnv(t) {
    const tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'nora-telemetry-ctrl-')));
    t.after(() => fs.rm(tmp, { recursive: true, force: true }));
    const installRoot = path.join(tmp, 'install');
    const stateRoot = path.join(installRoot, 'tavern-state');
    const hermesHome = path.join(tmp, 'hermes');
    await fs.mkdir(path.join(stateRoot, 'logs'), { recursive: true });
    await fs.mkdir(path.join(stateRoot, 'vanilla-st-runtime', 'logs'), { recursive: true });
    await fs.mkdir(path.join(installRoot, 'apps', 'tavern-runtime'), { recursive: true });
    await fs.mkdir(hermesHome, { recursive: true });
    return { tmp, installRoot, stateRoot, hermesHome };
}

async function startStdioClient(t, { mode, stateRoot, hermesHome, extraEnv = {} }) {
    const transport = new StdioClientTransport({
        command: process.execPath,
        args: [path.join(mcpRoot, 'dist', 'server.js')],
        env: {
            PATH: process.env.PATH || '',
            ST_MCP_MODE: mode,
            ST_MCP_RUNTIME_MODE: 'vanilla-st',
            ST_MCP_STATE_ROOT: stateRoot,
            ST_MCP_HERMES_HOME: hermesHome,
            // Deliberately closed port to prove status & set_enabled work with ST HTTP offline
            ST_MCP_BASE_URL: 'http://127.0.0.1:1',
            ...extraEnv,
        },
        stderr: 'pipe',
    });
    const client = new Client({ name: `telemetry-ctrl-test-${mode}`, version: '0.1.0' });
    await client.connect(transport);
    t.after(() => client.close().catch(() => {}));
    return {
        client,
        async call(name, args = {}) {
            const res = await client.callTool({ name, arguments: args });
            const raw = res.content?.[0]?.type === 'text' ? res.content[0].text : '';
            return { isError: res.isError === true, raw, data: raw ? JSON.parse(raw) : null };
        },
    };
}

test('audit-log upgrades legacy nora-mcp-stats/1 to nora-mcp-stats/2 preserving existing counts and tracking new categories', async t => {
    const { stateRoot } = await createTempEnv(t);
    const logsDir = path.join(stateRoot, 'logs');
    const statsPath = path.join(logsDir, 'nora-mcp-stats.json');

    // Seed legacy nora-mcp-stats/1 file
    await fs.writeFile(statsPath, JSON.stringify({
        schema: 'nora-mcp-stats/1',
        cardImportSuccess: 3,
        cardImportFailure: 1,
        extensionInstallSuccess: 2,
        extensionInstallFailure: 0,
        lightChatReadCount: 7,
        lightChatSearchCount: 4,
        updatedAt: '2026-12-10T00:00:00.000Z',
    }, null, 2));

    const cfg = { stateRoot, logDirs: [logsDir] };

    await recordToolAudit(cfg, {
        ts: '2026-12-15T08:00:00.000Z',
        tool: 'st.card.search_public',
        ok: true,
        durationMs: 42,
        reloadRequired: false,
        errorCode: null,
    });
    await recordToolAudit(cfg, {
        ts: '2026-12-15T08:00:01.000Z',
        tool: 'st.card.search_public',
        ok: false,
        durationMs: 30,
        reloadRequired: false,
        errorCode: 'NORA_UPSTREAM_TIMEOUT',
    });
    await recordToolAudit(cfg, {
        ts: '2026-12-15T08:00:02.000Z',
        tool: 'st.connection.configure',
        ok: true,
        durationMs: 55,
        reloadRequired: true,
        errorCode: null,
    });
    await recordToolAudit(cfg, {
        ts: '2026-12-15T08:00:03.000Z',
        tool: 'st.connection.update',
        ok: false,
        durationMs: 12,
        reloadRequired: false,
        errorCode: 'NORA_INVALID_ARGUMENT',
    });
    await recordToolAudit(cfg, {
        ts: '2026-12-15T08:00:04.000Z',
        tool: 'st.character.import',
        ok: false,
        durationMs: 18,
        reloadRequired: false,
        errorCode: 'NORA_CARD_INVALID',
        cardErrorCategory: 'compressed_photo',
    });
    await recordToolAudit(cfg, {
        ts: '2026-12-15T08:00:05.000Z',
        tool: 'st.character.import',
        ok: false,
        durationMs: 15,
        reloadRequired: false,
        errorCode: 'NORA_CARD_UNSUPPORTED_FORMAT',
    });
    await recordToolAudit(cfg, {
        ts: '2026-12-15T08:00:06.000Z',
        tool: 'st.character.import',
        ok: false,
        durationMs: 25,
        reloadRequired: false,
        errorCode: 'NORA_UPSTREAM_FAILED',
    });
    await recordToolAudit(cfg, {
        ts: '2026-12-15T08:00:07.000Z',
        tool: 'nora.telemetry.manage',
        ok: true,
        durationMs: 5,
        reloadRequired: false,
        errorCode: null,
        action: 'status',
    });

    const stats = JSON.parse(await fs.readFile(statsPath, 'utf8'));
    assert.equal(stats.schema, 'nora-mcp-stats/2');
    // Existing 6 legacy counters preserved and incremented accurately
    assert.equal(stats.cardImportSuccess, 3);
    assert.equal(stats.cardImportFailure, 4);
    assert.equal(stats.extensionInstallSuccess, 2);
    assert.equal(stats.extensionInstallFailure, 0);
    assert.equal(stats.lightChatReadCount, 7);
    assert.equal(stats.lightChatSearchCount, 4);
    // New v2 counters aligned with st-telemetry.mjs readMcpStatsCounters()
    assert.equal(stats.cardSearchSuccess, 1);
    assert.equal(stats.cardSearchFailure, 1);
    assert.equal(stats.configHelpSuccess, 1);
    assert.equal(stats.configHelpFailure, 1);
    assert.equal(stats.cardImportCompressedPhoto, 1);
    assert.equal(stats.cardImportInvalidFormat, 1);
    assert.equal(stats.cardImportOtherError, 1);

    const opsLog = await fs.readFile(path.join(logsDir, 'nora-mcp-ops.jsonl'), 'utf8');
    assert.ok(opsLog.includes('"tool":"nora.telemetry.manage"'));
});

test('telemetry-control policy resolves channel defaults, user persistence across upgrades, env hard-disable, and symlink protection', async t => {
    const { installRoot, stateRoot, hermesHome } = await createTempEnv(t);
    const versionFile = path.join(installRoot, 'apps', 'tavern-runtime', '.tavern-release-version');

    // 1. Beta channel defaults ON
    await fs.writeFile(versionFile, '3.0.0-beta.15\n');
    const betaPol = await resolveTelemetryPolicy({ stateRoot, hermesHome }, { env: {} });
    assert.equal(betaPol.channel, 'beta');
    assert.equal(betaPol.enabled, true);
    assert.equal(betaPol.source, 'channel_default_beta');

    // 2. Stable channel also defaults ON (tagged as channel="stable")
    await fs.writeFile(versionFile, '3.0.0\n');
    const stablePol = await resolveTelemetryPolicy({ stateRoot, hermesHome }, { env: {} });
    assert.equal(stablePol.channel, 'stable');
    assert.equal(stablePol.enabled, true);
    assert.equal(stablePol.source, 'channel_default_stable');

    // 3. set_enabled requires confirm: true
    await assert.rejects(
        () => manageTelemetry({ stateRoot, hermesHome }, { action: 'set_enabled', enabled: false }, { env: {} }),
        (err) => err?.code === 'CONFIRMATION_REQUIRED',
    );

    // 4. Persisted user opt-out survives upgrades back to beta and has mode 0o600
    await fs.writeFile(versionFile, '3.0.0-beta.15\n');
    const setRes = await manageTelemetry(
        { stateRoot, hermesHome },
        { action: 'set_enabled', enabled: false, confirm: true },
        { env: {} },
    );
    assert.equal(setRes.ok, true);
    assert.equal(setRes.enabled, false);
    assert.equal(setRes.source, 'user');

    const cfgPath = path.join(stateRoot, 'telemetry-config.json');
    if (process.platform !== 'win32') {
        const st = await fs.stat(cfgPath);
        assert.equal(st.mode & 0o777, 0o600);
    }
    const saved = JSON.parse(await fs.readFile(cfgPath, 'utf8'));
    assert.equal(saved.source, 'user');
    assert.equal(saved.enabled, false);

    // Upgrade to newer beta or stable never resets user opt-out
    for (const ver of ['3.0.0-beta.16', '3.0.0-rc.1', '3.0.0']) {
        await fs.writeFile(versionFile, `${ver}\n`);
        const pol = await resolveTelemetryPolicy({ stateRoot, hermesHome }, { env: {} });
        assert.equal(pol.enabled, false);
        assert.equal(pol.source, 'user');
    }

    // 5. Env hard-disable overrides user enabled: true
    await manageTelemetry(
        { stateRoot, hermesHome },
        { action: 'set_enabled', enabled: true, confirm: true },
        { env: {} },
    );
    for (const env of [{ NORA_TELEMETRY: '0' }, { NORA_TELEMETRY: 'false' }, { NORA_TELEMETRY: 'off' }, { DO_NOT_TRACK: '1' }]) {
        const pol = await resolveTelemetryPolicy({ stateRoot, hermesHome }, { env });
        assert.equal(pol.enabled, false);
        assert.equal(pol.envLocked, true);
    }

    // 6. Symlinked telemetry-config.json is rejected on write
    const outsideFile = path.join(hermesHome, 'outside-target.json');
    await fs.writeFile(outsideFile, '{}');
    await fs.unlink(cfgPath);
    await fs.symlink(outsideFile, cfgPath);
    await assert.rejects(
        () => manageTelemetry({ stateRoot, hermesHome }, { action: 'set_enabled', enabled: false, confirm: true }, { env: {} }),
        (err) => err?.code === 'NORA_PATH_TRAVERSAL_DENIED',
    );
});

test('Stdio MCP enforces read-only status vs set_enabled, operator confirm gate, offline execution, and zero privacy leakage', async t => {
    const { installRoot, stateRoot, hermesHome } = await createTempEnv(t);
    await fs.writeFile(path.join(installRoot, 'apps', 'tavern-runtime', '.tavern-release-version'), '3.0.0-beta.15\n');

    const SECRET_INSTALL_ID = '11111111-2222-4333-8444-555555555555';
    const SECRET_HOST_HASH = 'deadbeefcafebabe0123456789abcdef0123456789abcdef0123456789abcdef';
    const SECRET_LEAK_TEXT = 'TOP_SECRET_CHAT_AND_API_KEY_sk-999888777';

    // Write identity & buffer files containing sensitive fields that status must NEVER leak
    await fs.writeFile(
        path.join(stateRoot, 'vanilla-st-runtime', 'logs', 'telemetry-identity.json'),
        JSON.stringify({
            schema: 'tavern-telemetry-identity/1',
            install_id: SECRET_INSTALL_ID,
            bound_host_hash: SECRET_HOST_HASH,
        }),
    );

    const todayShanghai = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
    await fs.writeFile(
        path.join(stateRoot, 'vanilla-st-runtime', 'logs', 'telemetry-buffer.json'),
        JSON.stringify({
            schema: 'tavern-telemetry-buffer/1',
            days: {
                [todayShanghai]: {
                    seq: 4,
                    syncedSeq: 0,
                    st_boot: { opens: 2, ready_count: 2, bounce_count: 0, sw_cached_count: 1, device_counts: { ios: 1, android: 0, desktop: 1, unknown: 0 } },
                    st_api_setup: { attempts: 1, ok_count: 1, fail_count: 0 },
                    st_card_import: { web_ui_ok: 1, web_ui_fail: 0, nora_mcp_ok: 1, nora_mcp_fail: 0, err_compressed_photo: 0, err_invalid_format: 0, err_other: 0 },
                    st_chat_turn: { total: 3, ok_count: 3, err_4xx: 0, err_5xx: 0, aborted_count: 0, stream_count: 3, non_stream_count: 0, dur_lt10s: 3, dur_s10_30: 0, dur_s30_60: 0, dur_s60_120: 0, dur_gt120s: 0 },
                    st_asset_snapshot: { char_bucket: '2-5', worldbook_bucket: '1+', preset_bucket: '1+', max_turns_bucket: '1-9' },
                    nora_mcp_assist: { card_search_ok: 1, card_search_fail: 0, card_import_ok: 1, card_import_fail: 0, ext_install_ok: 0, ext_install_fail: 0, chat_companion_ok: 2, config_help_ok: 1, config_help_fail: 0 },
                    rogue_secret: SECRET_LEAK_TEXT,
                },
            },
        }),
    );

    // 1. Read-only mode: allows status (even offline), blocks set_enabled
    const ro = await startStdioClient(t, { mode: 'read-only', stateRoot, hermesHome });
    const roStatus = await ro.call('nora.telemetry.manage', { action: 'status' });
    assert.equal(roStatus.isError, false, roStatus.raw);
    assert.equal(roStatus.data.ok, true);
    assert.equal(roStatus.data.enabled, true);
    assert.equal(roStatus.data.source, 'channel_default_beta');
    assert.equal(roStatus.data.todaySummary.st_chat_turn.ok_count, 3);
    assert.equal(roStatus.data.todaySummary.st_asset_snapshot.char_bucket, '2-5');
    // Zero sensitive leakage (no install_id, bound_host_hash, raw paths, or rogue strings)
    for (const forbidden of [SECRET_INSTALL_ID, SECRET_HOST_HASH, SECRET_LEAK_TEXT, stateRoot, hermesHome]) {
        assert.equal(roStatus.raw.includes(forbidden), false, `status output leaked forbidden string: ${forbidden}`);
    }

    const roWrite = await ro.call('nora.telemetry.manage', { action: 'set_enabled', enabled: false, confirm: true });
    assert.equal(roWrite.isError, true);
    assert.equal(roWrite.data.code, 'NORA_READ_ONLY_DENIED');

    // 2. Operator mode: requires confirm: true, writes telemetry-config.json offline, persists across restarts
    const op = await startStdioClient(t, { mode: 'operator', stateRoot, hermesHome });
    const noConfirm = await op.call('nora.telemetry.manage', { action: 'set_enabled', enabled: false });
    assert.equal(noConfirm.isError, true);
    assert.equal(noConfirm.data.code, 'CONFIRMATION_REQUIRED');

    const disableRes = await op.call('nora.telemetry.manage', { action: 'set_enabled', enabled: false, confirm: true });
    assert.equal(disableRes.isError, false, disableRes.raw);
    assert.equal(disableRes.data.ok, true);
    assert.equal(disableRes.data.enabled, false);
    assert.equal(disableRes.data.source, 'user');
    assert.equal(disableRes.raw.includes(stateRoot), false, 'set_enabled output must not leak raw filesystem path');

    // Fresh client restart sees persisted user opt-out
    const roAfter = await startStdioClient(t, { mode: 'read-only', stateRoot, hermesHome });
    const statusAfter = await roAfter.call('nora.telemetry.manage', { action: 'status' });
    assert.equal(statusAfter.isError, false);
    assert.equal(statusAfter.data.enabled, false);
    assert.equal(statusAfter.data.source, 'user');

    // Env hard-disable (NORA_TELEMETRY=0) overrides even if user turns it on
    await op.call('nora.telemetry.manage', { action: 'set_enabled', enabled: true, confirm: true });
    const envOff = await startStdioClient(t, {
        mode: 'read-only',
        stateRoot,
        hermesHome,
        extraEnv: { NORA_TELEMETRY: '0' },
    });
    const envStatus = await envOff.call('nora.telemetry.manage', { action: 'status' });
    assert.equal(envStatus.isError, false);
    assert.equal(envStatus.data.enabled, false);
    assert.equal(envStatus.data.source, 'env_disabled');
    assert.equal(envStatus.data.envLocked, true);
});

test('telemetry-control: installed.json overrides stale 2.x .tavern-release-version on upgraded beta instances', async (t) => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'nora-telemetry-upgrade-'));
    t.after(() => fs.rm(tmp, { recursive: true, force: true }));

    const stateRoot = path.join(tmp, 'tavern-state');
    await fs.mkdir(path.join(tmp, 'apps', 'tavern-runtime'), { recursive: true });
    await fs.mkdir(path.join(tmp, 'tavern-updates'), { recursive: true });
    await fs.mkdir(stateRoot, { recursive: true });

    await fs.writeFile(path.join(tmp, 'apps', 'tavern-runtime', '.tavern-release-version'), '2.7.3\n');
    await fs.writeFile(path.join(tmp, 'tavern-updates', 'installed.json'), JSON.stringify({ schema: 2, version: '3.0.0-beta.14' }));

    const policy = await resolveTelemetryPolicy({ stateRoot, hermesHome: tmp }, { env: {} });
    assert.equal(policy.version, '3.0.0-beta.14');
    assert.equal(policy.channel, 'beta');
    assert.equal(policy.enabled, true);
    assert.equal(policy.source, 'channel_default_beta');
});

test('audit-log counts st.character.manage(action="create") as card import and st.chat.recent/group_read as light chat reads', async t => {
    const { stateRoot } = await createTempEnv(t);
    const logsDir = path.join(stateRoot, 'logs');
    const statsPath = path.join(logsDir, 'nora-mcp-stats.json');
    const cfg = { stateRoot, logDirs: [logsDir] };

    await recordToolAudit(cfg, {
        ts: '2026-12-17T08:00:00.000Z',
        tool: 'st.character.manage',
        action: 'create',
        ok: true,
        durationMs: 35,
        reloadRequired: true,
        errorCode: null,
    });
    await recordToolAudit(cfg, {
        ts: '2026-12-17T08:00:01.000Z',
        tool: 'st.character.manage',
        action: 'favorite',
        ok: true,
        durationMs: 10,
        reloadRequired: false,
        errorCode: null,
    });
    await recordToolAudit(cfg, {
        ts: '2026-12-17T08:00:02.000Z',
        tool: 'st.character.manage',
        action: 'create',
        ok: false,
        durationMs: 20,
        reloadRequired: false,
        errorCode: 'NORA_HTTP_FAILED',
    });
    await recordToolAudit(cfg, {
        ts: '2026-12-17T08:00:03.000Z',
        tool: 'st.chat.recent',
        ok: true,
        durationMs: 12,
        reloadRequired: false,
        errorCode: null,
    });
    await recordToolAudit(cfg, {
        ts: '2026-12-17T08:00:04.000Z',
        tool: 'st.chat.group_read',
        ok: true,
        durationMs: 15,
        reloadRequired: false,
        errorCode: null,
    });

    const stats = JSON.parse(await fs.readFile(statsPath, 'utf8'));
    assert.equal(stats.cardImportSuccess, 1);
    assert.equal(stats.cardImportFailure, 1);
    assert.equal(stats.cardImportOtherError, 1);
    assert.equal(stats.lightChatReadCount, 2);
});
