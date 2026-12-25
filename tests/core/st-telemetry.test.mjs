import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  DEFAULT_TELEMETRY_ENDPOINT,
  DEFAULT_UPLOAD_TIMEOUT_MS,
  MAX_CHAT_SCAN_BYTES,
  MAX_CHAT_SCAN_FILES,
  MAX_CHAT_SCAN_LINES,
  buildTelemetryPayload,
  classifyDevice,
  computeHostHash,
  createTelemetryCollector,
  deriveClawNestInstallId,
  formatShanghaiDay,
  resolveTelemetryPolicy,
  scanAssetBuckets,
} from "../../deployment/runtime/st-telemetry.mjs";
import { createEdgeProxyServer } from "../../deployment/runtime/st-edge-proxy.mjs";
import {
  NORA_SYSTEM_REQUIRED_FILES,
  assertSafeReleasePath,
} from "../../tooling/release/release-source.mjs";

const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const VERSION_RE = /^[a-zA-Z0-9v._-]{1,48}$/;
const ST_VERSION_RE = /^[a-zA-Z0-9._-]{1,32}$/;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

const EXPECTED_TOP_KEYS = [
  "schema",
  "install_id",
  "day",
  "channel",
  "version",
  "st_version",
  "platform",
  "sent_at",
  "st_boot",
  "st_api_setup",
  "st_card_import",
  "st_chat_turn",
  "st_asset_snapshot",
  "nora_mcp_assist",
].sort();

function assertValidContractPayload(payload) {
  assert.deepEqual(Object.keys(payload).sort(), EXPECTED_TOP_KEYS);
  assert.equal(payload.schema, "tavern-telemetry/1");
  assert.match(payload.install_id, UUID_V4_RE);
  assert.match(payload.day, DAY_RE);
  assert.ok(payload.channel === "beta" || payload.channel === "stable");
  assert.match(payload.version, VERSION_RE);
  assert.match(payload.st_version, ST_VERSION_RE);
  assert.ok(["clawnest", "local", "unknown"].includes(payload.platform));
  assert.ok(Number.isSafeInteger(payload.sent_at) && payload.sent_at > 0);

  assert.deepEqual(
    Object.keys(payload.st_boot).sort(),
    ["bounce_count", "device_counts", "opens", "ready_count", "ready_ms_p50", "ready_ms_p95", "sw_cached_count"],
  );
  assert.deepEqual(
    Object.keys(payload.st_boot.device_counts).sort(),
    ["android", "desktop", "ios", "unknown"],
  );
  assert.deepEqual(
    Object.keys(payload.st_api_setup).sort(),
    ["attempts", "fail_count", "ok_count"],
  );
  assert.deepEqual(
    Object.keys(payload.st_card_import).sort(),
    [
      "err_compressed_photo",
      "err_invalid_format",
      "err_other",
      "nora_mcp_fail",
      "nora_mcp_ok",
      "web_ui_fail",
      "web_ui_ok",
    ],
  );
  assert.deepEqual(
    Object.keys(payload.st_chat_turn).sort(),
    [
      "aborted_count",
      "dur_gt120s",
      "dur_lt10s",
      "dur_s10_30",
      "dur_s30_60",
      "dur_s60_120",
      "err_4xx",
      "err_5xx",
      "non_stream_count",
      "ok_count",
      "stream_count",
      "total",
      "ttfb_p50_ms",
      "ttfb_p95_ms",
    ],
  );
  if (payload.st_asset_snapshot !== null) {
    assert.deepEqual(
      Object.keys(payload.st_asset_snapshot).sort(),
      ["char_bucket", "max_turns_bucket", "preset_bucket", "worldbook_bucket"],
    );
    assert.ok(["0", "1", "2-5", "6+"].includes(payload.st_asset_snapshot.char_bucket));
    assert.ok(["0", "1+"].includes(payload.st_asset_snapshot.worldbook_bucket));
    assert.ok(["0", "1+"].includes(payload.st_asset_snapshot.preset_bucket));
    assert.ok(["0", "1-9", "10-49", "50+"].includes(payload.st_asset_snapshot.max_turns_bucket));
  }
  assert.deepEqual(
    Object.keys(payload.nora_mcp_assist).sort(),
    [
      "card_import_fail",
      "card_import_ok",
      "card_search_fail",
      "card_search_ok",
      "chat_companion_ok",
      "config_help_fail",
      "config_help_ok",
      "ext_install_fail",
      "ext_install_ok",
    ],
  );
  const serialized = JSON.stringify(payload);
  assert.ok(Buffer.byteLength(serialized, "utf8") <= 4096, "payload must remain <= 4KB");
}

function createFakeStTree(root, version = "1.19.1") {
  const pub = path.join(root, "public");
  fs.mkdirSync(path.join(pub, "css"), { recursive: true });
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "sillytavern", version }));
  fs.writeFileSync(path.join(pub, "style.css"), "body{color:#fff;}\n");
  fs.writeFileSync(path.join(pub, "script.js"), "console.log('ok');\n");
  fs.writeFileSync(path.join(pub, "index.html"), `<!DOCTYPE html><html><head><link rel="stylesheet" href="style.css"></head><body><div id="preloader"></div></body></html>`);
  return { stRoot: root, publicRoot: pub };
}

function httpRequest({ port, method = "GET", reqPath = "/", headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: "127.0.0.1", port, method, path: reqPath, headers }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

test("US-001: clone host fingerprint change rotates install_id, resets inherited counts, and keeps bound_host_hash local", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "st-tel-clone-"));
  try {
    const stateRoot = path.join(tmp, "tavern-state");
    const logsDir = path.join(stateRoot, "vanilla-st-runtime", "logs");
    fs.mkdirSync(logsDir, { recursive: true });

    const hostA = { hostname: "source-vm", machineId: "mid-source-001", livewareAppId: "app-source-1" };
    const hostB = { hostname: "clone-vm", machineId: "mid-clone-002", livewareAppId: "app-clone-2" };

    // 1. Source instance initializes identity and records counts
    const srcCollector = createTelemetryCollector({
      stateRoot,
      version: "3.0.0-beta.15",
      stVersion: "1.19.1",
      platform: "clawnest",
      hostSignals: hostA,
      autoStart: false,
    });
    const srcId = srcCollector.getIdentity().install_id;
    assert.match(srcId, UUID_V4_RE);
    srcCollector.recordHttpEvent({
      method: "POST",
      path: "/api/backends/chat-completions/generate",
      status: 200,
      ttfbMs: 320,
      totalMs: 4200,
      aborted: false,
      contentType: "text/event-stream",
    });
    srcCollector.persistNow();
    srcCollector.stop();

    const identityPath = path.join(logsDir, "telemetry-identity.json");
    const bufferPath = path.join(logsDir, "telemetry-buffer.json");
    assert.equal(fs.existsSync(identityPath), true);
    assert.equal(fs.existsSync(bufferPath), true);
    if (process.platform !== "win32") {
      assert.equal(fs.statSync(identityPath).mode & 0o777, 0o600);
      assert.equal(fs.statSync(bufferPath).mode & 0o777, 0o600);
    }

    // 2. Same host restart preserves install_id and day bucket counts
    const sameHostCollector = createTelemetryCollector({
      stateRoot,
      version: "3.0.0-beta.15",
      stVersion: "1.19.1",
      platform: "clawnest",
      hostSignals: hostA,
      autoStart: false,
    });
    assert.equal(sameHostCollector.getIdentity().install_id, srcId);
    assert.equal(sameHostCollector.getIdentity().rotated, false);
    const samePayload = sameHostCollector.buildCurrentDayPayload();
    assert.equal(samePayload.st_chat_turn.total, 1);
    assert.equal(samePayload.st_chat_turn.ok_count, 1);
    sameHostCollector.stop();

    // 3. Cloned host with different fingerprint rotates install_id and wipes inherited counts
    const cloneCollector = createTelemetryCollector({
      stateRoot,
      version: "3.0.0-beta.15",
      stVersion: "1.19.1",
      platform: "clawnest",
      hostSignals: hostB,
      autoStart: false,
    });
    const cloneIdentity = cloneCollector.getIdentity();
    assert.match(cloneIdentity.install_id, UUID_V4_RE);
    assert.notEqual(cloneIdentity.install_id, srcId);
    assert.equal(cloneIdentity.rotated, true);
    assert.equal(cloneIdentity.bound_host_hash, computeHostHash(hostB));

    const clonePayload = cloneCollector.buildCurrentDayPayload();
    assertValidContractPayload(clonePayload);
    assert.equal(clonePayload.st_chat_turn.total, 0);
    assert.ok(!JSON.stringify(clonePayload).includes(cloneIdentity.bound_host_hash));
    assert.ok(!JSON.stringify(clonePayload).includes("clone-vm"));
    assert.ok(!JSON.stringify(clonePayload).includes("mid-clone-002"));
    cloneCollector.stop();
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
test("US-002: switch priority enforces env hard-disable > user telemetry-config.json > beta/stable channel default across upgrades", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "st-tel-policy-"));
  try {
    const stateRoot = path.join(tmp, "tavern-state");
    fs.mkdirSync(stateRoot, { recursive: true });
    const configFile = path.join(stateRoot, "telemetry-config.json");

    // 1. Beta channel defaults ON
    const betaDefault = resolveTelemetryPolicy({ stateRoot, version: "3.0.0-beta.15", env: {} });
    assert.equal(betaDefault.channel, "beta");
    assert.equal(betaDefault.enabled, true);
    assert.equal(betaDefault.source, "channel_default_beta");

    // 2. Stable channel also defaults ON (tagged as channel="stable")
    const stableDefault = resolveTelemetryPolicy({ stateRoot, version: "3.0.0", env: {} });
    assert.equal(stableDefault.channel, "stable");
    assert.equal(stableDefault.enabled, true);
    assert.equal(stableDefault.source, "channel_default_stable");

    // 3. releaseChannel: "beta" in nora-instance.json also marks beta even with non-prerelease version
    const hermesHome = path.join(tmp, "hermes");
    fs.mkdirSync(hermesHome, { recursive: true });
    fs.writeFileSync(path.join(hermesHome, "nora-instance.json"), JSON.stringify({ releaseChannel: "beta" }));
    const betaByInstance = resolveTelemetryPolicy({ stateRoot, hermesHome, version: "3.0.0", env: {} });
    assert.equal(betaByInstance.channel, "beta");
    assert.equal(betaByInstance.enabled, true);

    // 4. User explicit opt-out in telemetry-config.json overrides beta default and persists across version upgrades
    fs.writeFileSync(configFile, JSON.stringify({ schema: "nora-telemetry-config/1", enabled: false, source: "user" }));
    for (const ver of ["3.0.0-beta.15", "3.0.0-beta.16", "3.0.0"]) {
      const pol = resolveTelemetryPolicy({ stateRoot, hermesHome, version: ver, env: {} });
      assert.equal(pol.enabled, false);
      assert.equal(pol.source, "user");
    }

    // 5. User explicit opt-in enables stable, EXCEPT when NORA_TELEMETRY=0/false/off or DO_NOT_TRACK=1
    fs.writeFileSync(configFile, JSON.stringify({ schema: "nora-telemetry-config/1", enabled: true, source: "user" }));
    assert.equal(resolveTelemetryPolicy({ stateRoot, version: "3.0.0", env: {} }).enabled, true);
    for (const val of ["0", "false", "off", "FALSE", "Off"]) {
      const p = resolveTelemetryPolicy({ stateRoot, version: "3.0.0-beta.15", env: { NORA_TELEMETRY: val } });
      assert.equal(p.enabled, false);
      assert.equal(p.source, "env_disabled");
    }
    const dnt = resolveTelemetryPolicy({ stateRoot, version: "3.0.0-beta.15", env: { DO_NOT_TRACK: "1" } });
    assert.equal(dnt.enabled, false);
    assert.equal(dnt.source, "env_dnt");

    // 6. Dynamic opt-out stops next flush immediately without restarting collector
    const sent = [];
    const collector = createTelemetryCollector({
      stateRoot,
      version: "3.0.0-beta.15",
      stVersion: "1.19.1",
      platform: "local",
      env: {},
      autoStart: false,
      fetcher: async (url, init) => {
        sent.push({ url, body: JSON.parse(init.body) });
        return { ok: true, status: 202, json: async () => ({ accepted: true }) };
      },
    });
    // Start with user enabled -> flush succeeds
    collector.recordHttpEvent({ method: "POST", path: "/api/secrets/write", status: 200, ttfbMs: 5, totalMs: 10 });
    await collector.flush();
    assert.equal(sent.length, 1);

    // User flips telemetry-config.json to enabled: false
    fs.writeFileSync(configFile, JSON.stringify({ schema: "nora-telemetry-config/1", enabled: false, source: "user" }));
    collector.recordHttpEvent({ method: "POST", path: "/api/secrets/write", status: 200, ttfbMs: 5, totalMs: 10 });
    const res = await collector.flush();
    assert.equal(res.sent, 0);
    assert.equal(res.reason, "disabled");
    assert.equal(sent.length, 1);
    collector.stop();
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
test("US-001 + edge-proxy hook: zero-body-read 6-event aggregation over real HTTP proxy with zero privacy leakage", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "st-tel-proxy-"));
  const SECRET_KEY = "sk-SUPER-SECRET-API-KEY-9876543210";
  const SECRET_CHAT = "TOP_SECRET_ROLEPLAY_MESSAGE_TEXT";
  const SECRET_CARD = "MyPrivateCharacterCardName";

  let abortStreamReadyResolve;
  const abortStreamReady = new Promise((r) => { abortStreamReadyResolve = r; });
  let slowStreamRes = null;

  const upstream = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      if (req.url === "/api/secrets/write") {
        if (req.headers["x-test-fail"] === "500") {
          res.writeHead(500, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "disk full" }));
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      if (req.url === "/api/settings/save") {
        const status = req.headers["x-test-fail"] === "500" ? 500 : 200;
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(JSON.stringify(status === 200 ? { ok: true } : { error: "disk full" }));
        return;
      }
      if (req.url === "/api/characters/import") {
        const failMode = req.headers["x-test-fail"];
        if (failMode === "400") {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: `invalid card ${SECRET_CARD}` }));
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ file_name: `${SECRET_CARD}.png` }));
        return;
      }
      if (req.url === "/api/backends/chat-completions/generate") {
        const mode = req.headers["x-test-mode"];
        if (mode === "500") {
          res.writeHead(500, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "upstream 500" }));
          return;
        }
        if (mode === "429") {
          res.writeHead(429, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "rate limited" }));
          return;
        }
        if (mode === "abort") {
          res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
          res.write(`data: ${SECRET_CHAT}\n\n`);
          slowStreamRes = res;
          abortStreamReadyResolve();
          return;
        }
        if (mode === "stream") {
          res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
          res.write(`data: chunk1 ${SECRET_CHAT}\n\n`);
          setTimeout(() => {
            res.write("data: [DONE]\n\n");
            res.end();
          }, 15);
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ choices: [{ message: { content: SECRET_CHAT } }] }));
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end("{}");
    });
  });

  await new Promise((r) => upstream.listen(0, "127.0.0.1", r));
  const upstreamPort = upstream.address().port;

  let edgeServer;
  let collector;
  try {
    const stDir = path.join(tmp, "apps", "sillytavern-vanilla");
    const stateRoot = path.join(tmp, "tavern-state");
    const configPath = path.join(stateRoot, "vanilla-st-runtime", "config.yaml");
    const dataRoot = path.join(stateRoot, "vanilla-st");
    const userDataRoot = path.join(dataRoot, "default-user");
    fs.mkdirSync(path.dirname(configPath), { recursive: true });
    fs.mkdirSync(path.join(stateRoot, "logs"), { recursive: true });
    fs.mkdirSync(path.join(userDataRoot, "characters"), { recursive: true });
    fs.writeFileSync(configPath, "basicAuthMode: false\nenableUserAccounts: false\n");
    fs.writeFileSync(path.join(userDataRoot, "characters", `${SECRET_CARD}.png`), "png");
    createFakeStTree(stDir, "1.19.1");

    // Seed nora-mcp-stats.json (v2) written today
    fs.writeFileSync(
      path.join(stateRoot, "logs", "nora-mcp-stats.json"),
      JSON.stringify({
        schema: "nora-mcp-stats/2",
        cardImportSuccess: 2,
        cardImportFailure: 1,
        extensionInstallSuccess: 1,
        extensionInstallFailure: 0,
        lightChatReadCount: 3,
        lightChatSearchCount: 1,
        cardSearchSuccess: 4,
        cardSearchFailure: 1,
        configHelpSuccess: 2,
        configHelpFailure: 0,
        cardImportCompressedPhoto: 1,
        updatedAt: new Date().toISOString(),
      }),
    );

    collector = createTelemetryCollector({
      stateRoot,
      userDataRoot,
      version: "3.0.0-beta.15",
      stVersion: "1.19.1",
      platform: "clawnest",
      autoStart: false,
    });

    const edge = createEdgeProxyServer({
      stRoot: stDir,
      upstreamPort,
      configPath,
      dataRoot,
      telemetry: collector,
    });
    edgeServer = edge.server;
    await new Promise((r) => edgeServer.listen(0, "127.0.0.1", r));
    const edgePort = edgeServer.address().port;

    // 1. Boot telemetry: sid-1 fires checkpoint_10s then ready (iOS, SW controlled); sid-2 bounces on pagehide (Android)
    const iosUa = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15";
    const androidUa = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/120.0";
    await httpRequest({
      port: edgePort,
      method: "POST",
      reqPath: "/__nora_edge/telemetry",
      headers: { "Content-Type": "application/json", "User-Agent": iosUa },
      body: JSON.stringify({ sid: "sid-1", stage: "checkpoint_10s", readyMs: null }),
    });
    await httpRequest({
      port: edgePort,
      method: "POST",
      reqPath: "/__nora_edge/telemetry",
      headers: { "Content-Type": "application/json", "User-Agent": iosUa },
      body: JSON.stringify({ sid: "sid-1", stage: "ready", readyMs: 1850, sw: { controlled: true } }),
    });
    await httpRequest({
      port: edgePort,
      method: "POST",
      reqPath: "/__nora_edge/telemetry",
      headers: { "Content-Type": "application/json", "User-Agent": androidUa },
      body: JSON.stringify({ sid: "sid-2", stage: "pagehide", readyMs: null }),
    });

    // 2. API setup: 1 ok + 1 fail on /api/secrets/write (with secret key in body that must never be logged);
    // /api/settings/save (200 & 500) must NOT be counted as st_api_setup.
    await httpRequest({
      port: edgePort,
      method: "POST",
      reqPath: "/api/secrets/write",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key: "api_key_openai", value: SECRET_KEY }),
    });
    await httpRequest({
      port: edgePort,
      method: "POST",
      reqPath: "/api/secrets/write",
      headers: { "Content-Type": "application/json", "x-test-fail": "500" },
      body: JSON.stringify({ key: "api_key_openai", value: SECRET_KEY }),
    });
    await httpRequest({
      port: edgePort,
      method: "POST",
      reqPath: "/api/settings/save",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: "https://private-llm.example.com/v1" }),
    });
    await httpRequest({
      port: edgePort,
      method: "POST",
      reqPath: "/api/settings/save",
      headers: { "Content-Type": "application/json", "x-test-fail": "500" },
      body: JSON.stringify({ url: "https://private-llm.example.com/v1" }),
    });

    // 3. Card import: 1 web UI ok, 1 web UI 400 fail, 1 node/MCP call (must NOT count as web_ui)
    await httpRequest({
      port: edgePort,
      method: "POST",
      reqPath: "/api/characters/import",
      headers: { "Content-Type": "multipart/form-data", "User-Agent": iosUa, Referer: "http://127.0.0.1:8000/" },
      body: SECRET_CARD,
    });
    await httpRequest({
      port: edgePort,
      method: "POST",
      reqPath: "/api/characters/import",
      headers: { "Content-Type": "multipart/form-data", "User-Agent": iosUa, Referer: "http://127.0.0.1:8000/", "x-test-fail": "400" },
      body: SECRET_CARD,
    });
    await httpRequest({
      port: edgePort,
      method: "POST",
      reqPath: "/api/characters/import",
      headers: { "Content-Type": "multipart/form-data", "User-Agent": "node" },
      body: SECRET_CARD,
    });

    // 4. Chat turns: 2 stream ok + 1 non-stream ok + 1 500 + 1 429 + 1 client-aborted stream
    const streamRes1 = await httpRequest({
      port: edgePort,
      method: "POST",
      reqPath: "/api/backends/chat-completions/generate",
      headers: { "Content-Type": "application/json", "x-test-mode": "stream" },
      body: JSON.stringify({ messages: [{ role: "user", content: SECRET_CHAT }] }),
    });
    assert.equal(streamRes1.status, 200);
    assert.ok(streamRes1.body.toString("utf8").includes(SECRET_CHAT));

    await httpRequest({
      port: edgePort,
      method: "POST",
      reqPath: "/api/backends/chat-completions/generate",
      headers: { "Content-Type": "application/json", "x-test-mode": "stream" },
      body: "{}",
    });
    await httpRequest({
      port: edgePort,
      method: "POST",
      reqPath: "/api/backends/chat-completions/generate",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    await httpRequest({
      port: edgePort,
      method: "POST",
      reqPath: "/api/backends/chat-completions/generate",
      headers: { "Content-Type": "application/json", "x-test-mode": "500" },
      body: "{}",
    });
    await httpRequest({
      port: edgePort,
      method: "POST",
      reqPath: "/api/backends/chat-completions/generate",
      headers: { "Content-Type": "application/json", "x-test-mode": "429" },
      body: "{}",
    });

    // Aborted streaming turn
    await new Promise((resolve) => {
      const req = http.request({
        hostname: "127.0.0.1",
        port: edgePort,
        method: "POST",
        path: "/api/backends/chat-completions/generate",
        headers: { "Content-Type": "application/json", "x-test-mode": "abort" },
      });
      req.on("error", () => {});
      req.on("response", (res) => {
        res.once("data", () => {
          req.destroy();
          setTimeout(resolve, 40);
        });
      });
      req.end("{}");
    });
    await abortStreamReady;
    if (slowStreamRes && !slowStreamRes.destroyed) slowStreamRes.destroy();

    await collector.syncMcpStats();
    await collector.maybeScanAssets();
    collector.persistNow();

    const payload = collector.buildCurrentDayPayload();
    assertValidContractPayload(payload);

    // Boot assertions
    assert.equal(payload.st_boot.opens, 2);
    assert.equal(payload.st_boot.ready_count, 1);
    assert.equal(payload.st_boot.bounce_count, 1);
    assert.equal(payload.st_boot.sw_cached_count, 1);
    assert.equal(payload.st_boot.ready_ms_p50, 1850);
    assert.equal(payload.st_boot.ready_ms_p95, 1850);
    assert.deepEqual(payload.st_boot.device_counts, { ios: 1, android: 1, desktop: 0, unknown: 0 });

    // API setup assertions
    assert.deepEqual(payload.st_api_setup, { attempts: 2, ok_count: 1, fail_count: 1 });

    // Card import assertions
    assert.equal(payload.st_card_import.web_ui_ok, 1);
    assert.equal(payload.st_card_import.web_ui_fail, 1);
    assert.equal(payload.st_card_import.nora_mcp_ok, 2);
    assert.equal(payload.st_card_import.nora_mcp_fail, 1);
    assert.equal(payload.st_card_import.err_compressed_photo, 1);
    assert.equal(payload.st_card_import.err_invalid_format, 1);

    // Chat turn assertions
    assert.equal(payload.st_chat_turn.total, 6);
    assert.equal(payload.st_chat_turn.ok_count, 3);
    assert.equal(payload.st_chat_turn.err_5xx, 1);
    assert.equal(payload.st_chat_turn.err_4xx, 1);
    assert.equal(payload.st_chat_turn.aborted_count, 1);
    assert.equal(payload.st_chat_turn.stream_count, 3);
    assert.equal(payload.st_chat_turn.non_stream_count, 3);
    assert.equal(payload.st_chat_turn.dur_lt10s, 6);
    assert.ok(typeof payload.st_chat_turn.ttfb_p50_ms === "number");
    assert.ok(typeof payload.st_chat_turn.ttfb_p95_ms === "number");

    // Asset snapshot assertions
    assert.deepEqual(payload.st_asset_snapshot, {
      char_bucket: "1",
      worldbook_bucket: "0",
      preset_bucket: "0",
      max_turns_bucket: "0",
    });

    // MCP assist assertions
    assert.deepEqual(payload.nora_mcp_assist, {
      card_search_ok: 4,
      card_search_fail: 1,
      card_import_ok: 2,
      card_import_fail: 1,
      ext_install_ok: 1,
      ext_install_fail: 0,
      chat_companion_ok: 4,
      config_help_ok: 2,
      config_help_fail: 0,
    });

    // Privacy zero-leakage check on persisted telemetry-buffer.json and payload
    const rawBuffer = fs.readFileSync(path.join(stateRoot, "vanilla-st-runtime", "logs", "telemetry-buffer.json"), "utf8");
    const rawPayload = JSON.stringify(payload);
    for (const forbidden of [SECRET_KEY, SECRET_CHAT, SECRET_CARD, "private-llm.example.com", "iPhone"]) {
      assert.ok(!rawBuffer.includes(forbidden), `buffer must not contain ${forbidden}`);
      assert.ok(!rawPayload.includes(forbidden), `payload must not contain ${forbidden}`);
    }
  } finally {
    if (collector) collector.stop();
    if (edgeServer) await new Promise((r) => edgeServer.close(r));
    await new Promise((r) => upstream.close(r));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
test("US-003: dirty-only flush, 3000ms hard timeout default, silent backoff on 503/timeout/paused, and 7-day buffer retention", async () => {
  assert.equal(DEFAULT_TELEMETRY_ENDPOINT, "https://noratavern.com/api/tavern/events");
  assert.equal(DEFAULT_UPLOAD_TIMEOUT_MS, 3000);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "st-tel-flush-"));
  try {
    const stateRoot = path.join(tmp, "tavern-state");
    fs.mkdirSync(stateRoot, { recursive: true });

    let nowMs = Date.parse("2026-12-15T06:00:00Z"); // 2026-12-15 14:00 Asia/Shanghai
    const calls = [];
    let mockMode = "ok";

    const collector = createTelemetryCollector({
      stateRoot,
      version: "3.0.0-beta.15",
      stVersion: "1.19.1",
      platform: "clawnest",
      autoStart: false,
      now: () => nowMs,
      uploadTimeoutMs: 120,
      fetcher: async (url, init) => {
        calls.push({ url, headers: init.headers, body: JSON.parse(init.body) });
        if (mockMode === "timeout") {
          return await new Promise((_resolve, reject) => {
            init.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "TimeoutError" })));
          });
        }
        if (mockMode === "503") {
          return { ok: false, status: 503, headers: new Headers(), json: async () => ({ error: "unavailable" }) };
        }
        if (mockMode === "paused") {
          return { ok: true, status: 202, headers: new Headers(), json: async () => ({ accepted: false, paused: true, retry_after_seconds: 3600 }) };
        }
        return { ok: true, status: 202, headers: new Headers(), json: async () => ({ accepted: true }) };
      },
    });

    // 1. Clean (not dirty) -> zero HTTP requests
    const cleanRes = await collector.flush();
    assert.equal(cleanRes.sent, 0);
    assert.equal(calls.length, 0);

    // 2. Dirty + server returns paused -> backs off silently for retry_after_seconds (3600s)
    collector.recordHttpEvent({ method: "POST", path: "/api/secrets/write", status: 200, ttfbMs: 10, totalMs: 20 });
    mockMode = "paused";
    const pauseRes = await collector.flush();
    assert.equal(pauseRes.sent, 0);
    assert.equal(pauseRes.paused, true);
    assert.equal(calls.length, 1);

    // During backoff window (10 minutes later), flush skips silently
    nowMs += 10 * 60 * 1000;
    const skippedRes = await collector.flush();
    assert.equal(skippedRes.reason, "backoff");
    assert.equal(calls.length, 1);

    // 3. After retry_after_seconds, timeout (>120ms) aborts cleanly without throwing
    nowMs += 60 * 60 * 1000;
    mockMode = "timeout";
    const t0 = performance.now();
    const timeoutRes = await collector.flush();
    assert.ok(performance.now() - t0 < 500, "timeout must abort promptly");
    assert.equal(timeoutRes.sent, 0);
    assert.equal(calls.length, 2);

    // 4. After backoff expires, 503 fails silently and keeps bucket dirty
    nowMs += 60 * 60 * 1000;
    mockMode = "503";
    const errRes = await collector.flush();
    assert.equal(errRes.sent, 0);
    assert.equal(calls.length, 3);

    // 5. After backoff expires, 202 accepted clears dirty flag
    nowMs += 2 * 60 * 60 * 1000;
    mockMode = "ok";
    const okRes = await collector.flush();
    assert.equal(okRes.sent, 1);
    assert.equal(calls.length, 4);
    assertValidContractPayload(calls[3].body);

    // Immediate second flush does nothing because bucket is no longer dirty
    const secondRes = await collector.flush();
    assert.equal(secondRes.sent, 0);
    assert.equal(calls.length, 4);

    // 6. 7-day buffer retention prunes buckets older than 7 days
    nowMs += 9 * 24 * 60 * 60 * 1000;
    collector.recordHttpEvent({ method: "POST", path: "/api/secrets/write", status: 200, ttfbMs: 5, totalMs: 10 });
    collector.persistNow();
    const persisted = JSON.parse(
      fs.readFileSync(path.join(stateRoot, "vanilla-st-runtime", "logs", "telemetry-buffer.json"), "utf8"),
    );
    assert.equal(Object.keys(persisted.days).length, 1);
    assert.ok(persisted.days[formatShanghaiDay(nowMs)]);
    collector.stop();
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
test("US-006: scanAssetBuckets handles 50MB .jsonl + 200 cards in <50ms reading <=200KB and scans at most 3 newest chats", async () => {
  assert.equal(MAX_CHAT_SCAN_BYTES, 200 * 1024);
  assert.equal(MAX_CHAT_SCAN_FILES, 3);
  assert.equal(MAX_CHAT_SCAN_LINES, 52);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "st-tel-assets-"));
  try {
    const userRoot = path.join(tmp, "default-user");
    fs.mkdirSync(path.join(userRoot, "characters"), { recursive: true });
    fs.mkdirSync(path.join(userRoot, "worlds"), { recursive: true });
    fs.mkdirSync(path.join(userRoot, "OpenAI Settings"), { recursive: true });
    fs.mkdirSync(path.join(userRoot, "chats", "CharA"), { recursive: true });
    fs.mkdirSync(path.join(userRoot, "chats", "CharB"), { recursive: true });

    // 200 character cards
    for (let i = 0; i < 200; i += 1) {
      fs.writeFileSync(path.join(userRoot, "characters", `card-${i}.png`), "x");
    }
    fs.writeFileSync(path.join(userRoot, "worlds", "wb.json"), "{}");
    fs.writeFileSync(path.join(userRoot, "OpenAI Settings", "preset.json"), "{}");

    // 5 chat files: 4 small older files + 1 massive 50 MB newest file (with 60 short header+turn lines at start)
    const baseTime = Date.now() - 60_000;
    for (let i = 0; i < 4; i += 1) {
      const p = path.join(userRoot, "chats", "CharB", `old-${i}.jsonl`);
      fs.writeFileSync(p, '{"user_name":"u"}\n{"mes":"hi"}\n');
      const t = new Date(baseTime + i * 1000);
      fs.utimesSync(p, t, t);
    }

    const hugePath = path.join(userRoot, "chats", "CharA", "huge-50mb.jsonl");
    const fd = fs.openSync(hugePath, "w");
    try {
      const prefix = `${'{"user_name":"u"}\n'}${'{"mes":"turn"}\n'.repeat(60)}`;
      fs.writeSync(fd, prefix);
      // Sparse-extend to 50 MB (instantaneous, real 50MB file size)
      fs.ftruncateSync(fd, 50 * 1024 * 1024);
    } finally {
      fs.closeSync(fd);
    }
    assert.equal(fs.statSync(hugePath).size, 50 * 1024 * 1024);

    let metrics = null;
    const t0 = performance.now();
    const snapshot = await scanAssetBuckets(userRoot, { onMetrics: (m) => { metrics = m; } });
    const elapsedMs = performance.now() - t0;

    assert.ok(elapsedMs < 50, `scanAssetBuckets took ${elapsedMs.toFixed(1)}ms, expected < 50ms`);
    assert.ok(metrics);
    assert.ok(metrics.maxFileBytesRead <= MAX_CHAT_SCAN_BYTES, `read ${metrics.maxFileBytesRead} bytes > 200KB`);
    assert.ok(metrics.filesScanned <= MAX_CHAT_SCAN_FILES, `scanned ${metrics.filesScanned} files > 3`);
    assert.deepEqual(snapshot, {
      char_bucket: "6+",
      worldbook_bucket: "1+",
      preset_bucket: "1+",
      max_turns_bucket: "50+",
    });

    // Also test a 50MB single-giant-line file (no newlines in first 200KB) -> hard-stops at 200KB in <50ms
    const giantLinePath = path.join(userRoot, "chats", "CharA", "giant-line.jsonl");
    const gfd = fs.openSync(giantLinePath, "w");
    try {
      fs.writeSync(gfd, Buffer.alloc(300 * 1024, 0x61));
      fs.ftruncateSync(gfd, 50 * 1024 * 1024);
    } finally {
      fs.closeSync(gfd);
    }
    let giantMetrics = null;
    const t1 = performance.now();
    await scanAssetBuckets(userRoot, { onMetrics: (m) => { giantMetrics = m; } });
    const giantElapsedMs = performance.now() - t1;
    assert.ok(giantElapsedMs < 50, `giant-line scan took ${giantElapsedMs.toFixed(1)}ms`);
    assert.ok(giantMetrics.maxFileBytesRead <= MAX_CHAT_SCAN_BYTES);

    // Daily scan cap: calling maybeScanAssets twice on same Asia/Shanghai day runs scan only once
    const stateRoot = path.join(tmp, "tavern-state");
    let scanCount = 0;
    const collector = createTelemetryCollector({
      stateRoot,
      userDataRoot: userRoot,
      version: "3.0.0-beta.15",
      autoStart: false,
      assetScanner: async (dir) => {
        scanCount += 1;
        return await scanAssetBuckets(dir);
      },
    });
    await collector.maybeScanAssets();
    await collector.maybeScanAssets();
    assert.equal(scanCount, 1);
    collector.stop();
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
test("utility & packaging guards: Shanghai day, device classification, strict payload sanitizer, and release exclusion of telemetry-identity.json", () => {
  // 2026-12-15T16:30:00Z is 2026-12-16 00:30 in Asia/Shanghai
  assert.equal(formatShanghaiDay(Date.parse("2026-12-15T16:30:00Z")), "2026-12-16");
  assert.equal(formatShanghaiDay(Date.parse("2026-12-15T15:59:59Z")), "2026-12-15");

  assert.equal(classifyDevice("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)"), "ios");
  assert.equal(classifyDevice("Mozilla/5.0 (Linux; Android 14; Pixel 8)"), "android");
  assert.equal(classifyDevice("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)"), "desktop");
  assert.equal(classifyDevice("curl/8.4.0"), "unknown");

  // buildTelemetryPayload strips unknown fields and enforces contract
  const sanitized = buildTelemetryPayload({
    install_id: "11111111-2222-4333-8444-555555555555",
    day: "2026-12-15",
    channel: "beta",
    version: "3.0.0-beta.15",
    st_version: "1.19.1",
    platform: "clawnest",
    sent_at: 1797300000000,
    evil_extra_field: "must_be_dropped",
    st_boot: { opens: 3, secret_text: "drop" },
  });
  assertValidContractPayload(sanitized);
  assert.equal("evil_extra_field" in sanitized, false);
  assert.equal("secret_text" in sanitized.st_boot, false);

  // Release packaging MUST include st-telemetry.mjs and MUST reject telemetry-identity.json
  assert.ok(NORA_SYSTEM_REQUIRED_FILES.includes("ops/scripts/st-telemetry.mjs"));
  assert.throws(() => assertSafeReleasePath("ops/telemetry-identity.json"), /forbidden in a release/i);
  assert.throws(
    () => assertSafeReleasePath("tavern-state/vanilla-st-runtime/logs/telemetry-identity.json"),
    /forbidden in a release/i,
  );
  assert.throws(() => assertSafeReleasePath("ops/telemetry-buffer.json"), /forbidden in a release/i);
});

test("US-001 edge cases: text-completions duration buckets and incremental nora-mcp-stats/1 compatibility", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "st-tel-edge-"));
  try {
    const stateRoot = path.join(tmp, "tavern-state");
    fs.mkdirSync(path.join(stateRoot, "logs"), { recursive: true });
    const mcpStatsFile = path.join(stateRoot, "logs", "nora-mcp-stats.json");

    // Legacy nora-mcp-stats/1 from an earlier day should seed baseline without inflating today
    fs.writeFileSync(
      mcpStatsFile,
      JSON.stringify({
        schema: "nora-mcp-stats/1",
        cardImportSuccess: 10,
        cardImportFailure: 2,
        extensionInstallSuccess: 5,
        extensionInstallFailure: 1,
        lightChatReadCount: 20,
        lightChatSearchCount: 8,
        updatedAt: "2026-12-01T10:00:00.000Z",
      }),
    );

    const nowMs = Date.parse("2026-12-15T06:00:00Z");
    const collector = createTelemetryCollector({
      stateRoot,
      version: "3.0.0-beta.15",
      stVersion: "1.19.1",
      platform: "local",
      now: () => nowMs,
      autoStart: false,
    });

    await collector.syncMcpStats();
    let payload = collector.buildCurrentDayPayload();
    assert.equal(payload.nora_mcp_assist.card_import_ok, 0);
    assert.equal(payload.nora_mcp_assist.chat_companion_ok, 0);

    // Subsequent increment on today records only the delta
    fs.writeFileSync(
      mcpStatsFile,
      JSON.stringify({
        schema: "nora-mcp-stats/1",
        cardImportSuccess: 12,
        cardImportFailure: 3,
        extensionInstallSuccess: 5,
        extensionInstallFailure: 1,
        lightChatReadCount: 23,
        lightChatSearchCount: 9,
        updatedAt: "2026-12-15T06:05:00.000Z",
      }),
    );
    await collector.syncMcpStats();

    // All 5 duration buckets via text-completions/generate
    for (const totalMs of [3_000, 15_000, 45_000, 90_000, 150_000]) {
      collector.recordHttpEvent({
        method: "POST",
        path: "/api/backends/text-completions/generate",
        status: 200,
        ttfbMs: 250,
        totalMs,
        aborted: false,
        contentType: "application/json",
      });
    }

    payload = collector.buildCurrentDayPayload();
    assertValidContractPayload(payload);
    assert.equal(payload.nora_mcp_assist.card_import_ok, 2);
    assert.equal(payload.nora_mcp_assist.card_import_fail, 1);
    assert.equal(payload.nora_mcp_assist.chat_companion_ok, 4);
    assert.equal(payload.st_chat_turn.total, 5);
    assert.equal(payload.st_chat_turn.dur_lt10s, 1);
    assert.equal(payload.st_chat_turn.dur_s10_30, 1);
    assert.equal(payload.st_chat_turn.dur_s30_60, 1);
    assert.equal(payload.st_chat_turn.dur_s60_120, 1);
    assert.equal(payload.st_chat_turn.dur_gt120s, 1);
    collector.stop();
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("US-002 regression: v3 installed.json takes precedence over stale 2.x .tavern-release-version", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "st-tel-upgrade-"));
  try {
    const installRoot = tmp;
    const stateRoot = path.join(installRoot, "tavern-state");
    fs.mkdirSync(path.join(installRoot, "apps", "tavern-runtime"), { recursive: true });
    fs.mkdirSync(path.join(installRoot, "tavern-updates"), { recursive: true });
    fs.mkdirSync(stateRoot, { recursive: true });

    // Stale 2.x file left behind after upgrading to 3.0.0-beta.14
    fs.writeFileSync(path.join(installRoot, "apps", "tavern-runtime", ".tavern-release-version"), "2.7.3\n");
    fs.writeFileSync(path.join(installRoot, "tavern-updates", "installed.json"), JSON.stringify({ schema: 2, version: "3.0.0-beta.14" }));

    const policy = resolveTelemetryPolicy({ stateRoot, installRoot, env: {} });
    assert.equal(policy.version, "3.0.0-beta.14");
    assert.equal(policy.channel, "beta");
    assert.equal(policy.enabled, true);
    assert.equal(policy.source, "channel_default_beta");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("regression(a): st_api_setup tracks only POST /api/secrets/write and ignores /api/settings/save (200/500)", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "st-tel-apisetup-"));
  try {
    const collector = createTelemetryCollector({
      stateRoot: path.join(tmp, "tavern-state"),
      version: "3.0.0-beta.15",
      stVersion: "1.19.1",
      platform: "local",
      autoStart: false,
    });

    assert.equal(collector.isTrackedHttpPath("POST", "/api/settings/save"), false);
    assert.equal(collector.isTrackedHttpPath("POST", "/api/secrets/write"), true);

    // /api/settings/save 200 & 500 must be completely ignored
    collector.recordHttpEvent({ method: "POST", path: "/api/settings/save", status: 200, ttfbMs: 5, totalMs: 12 });
    collector.recordHttpEvent({ method: "POST", path: "/api/settings/save", status: 500, ttfbMs: 5, totalMs: 12 });
    assert.deepEqual(collector.buildCurrentDayPayload().st_api_setup, {
      attempts: 0,
      ok_count: 0,
      fail_count: 0,
    });

    // Only /api/secrets/write increments st_api_setup
    collector.recordHttpEvent({ method: "POST", path: "/api/secrets/write", status: 200, ttfbMs: 5, totalMs: 10 });
    collector.recordHttpEvent({ method: "POST", path: "/api/secrets/write", status: 500, ttfbMs: 5, totalMs: 10 });
    collector.recordHttpEvent({ method: "POST", path: "/api/secrets/write", status: 200, aborted: true, ttfbMs: 5, totalMs: 10 });

    const payload = collector.buildCurrentDayPayload();
    assertValidContractPayload(payload);
    assert.deepEqual(payload.st_api_setup, {
      attempts: 3,
      ok_count: 1,
      fail_count: 2,
    });
    collector.stop();
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("regression(b): max_turns_bucket deducts first_mes greeting line, counts user line-2, hits 50+ at 52 lines, and handles >200KB truncated line-2 within 50ms/200KB", async () => {
  const scanSingleChat = async (content, { sparseBytes = null } = {}) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "st-tel-turns-"));
    try {
      const userRoot = path.join(tmp, "default-user");
      const chatDir = path.join(userRoot, "chats", "Char");
      fs.mkdirSync(chatDir, { recursive: true });
      const chatPath = path.join(chatDir, "chat.jsonl");
      if (sparseBytes) {
        const fd = fs.openSync(chatPath, "w");
        try {
          fs.writeSync(fd, content);
          fs.ftruncateSync(fd, sparseBytes);
        } finally {
          fs.closeSync(fd);
        }
      } else {
        fs.writeFileSync(chatPath, content);
      }
      let metrics = null;
      const t0 = performance.now();
      const snapshot = await scanAssetBuckets(userRoot, { onMetrics: (m) => { metrics = m; } });
      return { snapshot, metrics, elapsedMs: performance.now() - t0 };
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  };

  const header = '{"user_name":"User","character_name":"Char"}\n';
  const greeting = '{"name":"Char","is_user":false,"mes":"Welcome traveler!"}\n';
  const userTurn = '{"name":"User","is_user":true,"mes":"Hello!"}\n';
  const botTurn = '{"name":"Char","is_user":false,"mes":"Reply"}\n';

  // 2 lines: header + greeting (is_user:false) -> turns=0 -> "0"
  const onlyGreeting = await scanSingleChat(`${header}${greeting}`);
  assert.equal(onlyGreeting.snapshot.max_turns_bucket, "0");

  // 2 lines: header + greeting without trailing newline -> turns=0 -> "0"
  const onlyGreetingNoNl = await scanSingleChat(`${header}${greeting.trimEnd()}`);
  assert.equal(onlyGreetingNoNl.snapshot.max_turns_bucket, "0");

  // 2 lines: header + line without is_user field -> deducted as greeting -> "0"
  const missingIsUser = await scanSingleChat(`${header}{"mes":"first_mes"}\n`);
  assert.equal(missingIsUser.snapshot.max_turns_bucket, "0");

  // 2 lines: header + user first message (is_user:true) -> turns=1 -> "1-9"
  const userFirst = await scanSingleChat(`${header}${userTurn}`);
  assert.equal(userFirst.snapshot.max_turns_bucket, "1-9");

  // 3 lines: header + greeting + 1 user turn -> turns=1 -> "1-9"
  const greetingPlusOne = await scanSingleChat(`${header}${greeting}${userTurn}`);
  assert.equal(greetingPlusOne.snapshot.max_turns_bucket, "1-9");

  // 51 lines: header + greeting + 49 turns -> turns=49 -> "10-49"
  const lines51WithGreeting = await scanSingleChat(`${header}${greeting}${userTurn.repeat(25)}${botTurn.repeat(24)}`);
  assert.equal(lines51WithGreeting.snapshot.max_turns_bucket, "10-49");

  // 52 lines: header + greeting + 50 turns -> turns=50 -> "50+"
  const lines52WithGreeting = await scanSingleChat(`${header}${greeting}${userTurn.repeat(25)}${botTurn.repeat(25)}`);
  assert.equal(lines52WithGreeting.snapshot.max_turns_bucket, "50+");

  // 51 lines: header + user first message + 49 more turns -> turns=50 -> "50+"
  const lines51WithUserFirst = await scanSingleChat(`${header}${userTurn}${botTurn.repeat(25)}${userTurn.repeat(24)}`);
  assert.equal(lines51WithUserFirst.snapshot.max_turns_bucket, "50+");

  // Truncated 300KB line 2 with is_user:true before "mes" -> turns=1 -> "1-9", <50ms, <=200KB
  const hugeUserL2 = `${header}{"name":"User","is_user":true,"mes":"${"a".repeat(300 * 1024)}"}\n`;
  const truncUser = await scanSingleChat(hugeUserL2);
  assert.equal(truncUser.snapshot.max_turns_bucket, "1-9");
  assert.ok(truncUser.elapsedMs < 50, `truncated user L2 scan took ${truncUser.elapsedMs.toFixed(1)}ms`);
  assert.ok(truncUser.metrics.maxFileBytesRead <= MAX_CHAT_SCAN_BYTES);

  // Truncated 300KB line 2 with is_user:false and spoofed "is_user":true inside "mes" -> turns=0 -> "0"
  const hugeGreetingL2 = `${header}{"name":"Char","is_user":false,"mes":"\\"is_user\\":true ${"b".repeat(300 * 1024)}"}\n`;
  const truncGreeting = await scanSingleChat(hugeGreetingL2);
  assert.equal(truncGreeting.snapshot.max_turns_bucket, "0");
  assert.ok(truncGreeting.elapsedMs < 50, `truncated greeting L2 scan took ${truncGreeting.elapsedMs.toFixed(1)}ms`);
  assert.ok(truncGreeting.metrics.maxFileBytesRead <= MAX_CHAT_SCAN_BYTES);

  // Truncated 300KB line 2 where "mes" appears BEFORE "is_user":true -> only metadata prefix before "mes" is matched -> "0"
  const hugeMesFirstL2 = `${header}{"mes":"\\"is_user\\":true ${"c".repeat(300 * 1024)}","is_user":true}\n`;
  const truncMesFirst = await scanSingleChat(hugeMesFirstL2);
  assert.equal(truncMesFirst.snapshot.max_turns_bucket, "0");
  assert.ok(truncMesFirst.metrics.maxFileBytesRead <= MAX_CHAT_SCAN_BYTES);

  // 50MB sparse file with header + greeting + 50 dialogue lines -> "50+", <50ms, <=200KB
  const sparse50mb = await scanSingleChat(
    `${header}${greeting}${userTurn.repeat(25)}${botTurn.repeat(25)}`,
    { sparseBytes: 50 * 1024 * 1024 },
  );
  assert.equal(sparse50mb.snapshot.max_turns_bucket, "50+");
  assert.ok(sparse50mb.elapsedMs < 50, `50MB sparse scan took ${sparse50mb.elapsedMs.toFixed(1)}ms`);
  assert.ok(sparse50mb.metrics.maxFileBytesRead <= MAX_CHAT_SCAN_BYTES);
});

test("regression(c): proxy sniffs headerless SSE streams (fragmented, event:/: frames, text-completions, mid-stream abort) with zero privacy leakage", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "st-tel-stream-"));
  const SECRET_STREAM_TEXT = "SUPER_SECRET_STREAM_CONTENT_XYZ987";

  let abortStreamReadyResolve;
  const abortStreamReady = new Promise((r) => { abortStreamReadyResolve = r; });
  let openAbortRes = null;

  const upstream = http.createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      const mode = req.headers["x-stream-mode"] || "";
      if (
        req.url === "/api/backends/chat-completions/generate"
        || req.url === "/api/backends/text-completions/generate"
      ) {
        if (mode === "headerless-fragmented-data") {
          // Vanilla ST 1.19.1 forwardFetchResponse() omits Content-Type on SSE streams
          res.writeHead(200, { "Transfer-Encoding": "chunked" });
          const parts = ["d", "a", "t", "a", ":", ` {"delta":"${SECRET_STREAM_TEXT}"}\n\n`, "data: [DONE]\n\n"];
          let idx = 0;
          const sendNext = () => {
            if (idx >= parts.length) {
              res.end();
              return;
            }
            res.write(parts[idx]);
            idx += 1;
            setTimeout(sendNext, 2);
          };
          sendNext();
          return;
        }
        if (mode === "headerless-event-ws") {
          res.writeHead(200, { "Transfer-Encoding": "chunked" });
          res.write("  \n");
          setTimeout(() => {
            res.write("eve");
            setTimeout(() => {
              res.write(`nt: content_block_delta\ndata: ${SECRET_STREAM_TEXT}\n\n`);
              res.end();
            }, 2);
          }, 2);
          return;
        }
        if (mode === "headerless-comment") {
          res.writeHead(200, { "Transfer-Encoding": "chunked" });
          res.write(": OPENROUTER PROCESSING\n\n");
          setTimeout(() => {
            res.write(`data: ${SECRET_STREAM_TEXT}\n\n`);
            res.end();
          }, 5);
          return;
        }
        if (mode === "headerless-abort") {
          res.writeHead(200, { "Transfer-Encoding": "chunked" });
          res.write(`data: ${SECRET_STREAM_TEXT}\n\n`);
          openAbortRes = res;
          abortStreamReadyResolve();
          return;
        }
        if (mode === "headerless-json") {
          res.writeHead(200, {});
          res.end(JSON.stringify({ choices: [{ message: { content: SECRET_STREAM_TEXT } }] }));
          return;
        }
        if (mode === "json-ct-colon-body") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(": not-a-stream-because-application-json");
          return;
        }
        if (mode === "429-headerless-data") {
          res.writeHead(429, {});
          res.end("data: rate limit error");
          return;
        }
        if (mode === "500-headerless-data") {
          res.writeHead(500, {});
          res.end("data: upstream failure");
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end("{}");
    });
  });

  await new Promise((r) => upstream.listen(0, "127.0.0.1", r));
  const upstreamPort = upstream.address().port;

  let edgeServer;
  let collector;
  try {
    const stDir = path.join(tmp, "apps", "sillytavern-vanilla");
    const stateRoot = path.join(tmp, "tavern-state");
    const configPath = path.join(stateRoot, "vanilla-st-runtime", "config.yaml");
    fs.mkdirSync(path.dirname(configPath), { recursive: true });
    fs.writeFileSync(configPath, "basicAuthMode: false\nenableUserAccounts: false\n");
    createFakeStTree(stDir, "1.19.1");

    collector = createTelemetryCollector({
      stateRoot,
      version: "3.0.0-beta.15",
      stVersion: "1.19.1",
      platform: "local",
      autoStart: false,
    });

    const edge = createEdgeProxyServer({
      stRoot: stDir,
      upstreamPort,
      configPath,
      telemetry: collector,
    });
    edgeServer = edge.server;
    await new Promise((r) => edgeServer.listen(0, "127.0.0.1", r));
    const edgePort = edgeServer.address().port;

    // 1. Fragmented headerless SSE data: on chat-completions -> stream_count +1, full body forwarded intact
    const r1 = await httpRequest({
      port: edgePort,
      method: "POST",
      reqPath: "/api/backends/chat-completions/generate",
      headers: { "Content-Type": "application/json", "x-stream-mode": "headerless-fragmented-data" },
      body: "{}",
    });
    assert.equal(r1.status, 200);
    assert.equal(r1.headers["content-type"], undefined);
    assert.ok(r1.body.toString("utf8").includes(SECRET_STREAM_TEXT));

    // 2. Leading whitespace + fragmented event: on chat-completions -> stream_count +1
    const r2 = await httpRequest({
      port: edgePort,
      method: "POST",
      reqPath: "/api/backends/chat-completions/generate",
      headers: { "Content-Type": "application/json", "x-stream-mode": "headerless-event-ws" },
      body: "{}",
    });
    assert.equal(r2.status, 200);
    assert.ok(r2.body.toString("utf8").includes("event: content_block_delta"));

    // 3. SSE comment heartbeat ':' on chat-completions -> stream_count +1
    await httpRequest({
      port: edgePort,
      method: "POST",
      reqPath: "/api/backends/chat-completions/generate",
      headers: { "Content-Type": "application/json", "x-stream-mode": "headerless-comment" },
      body: "{}",
    });

    // 4. Headerless SSE on text-completions/generate -> stream_count +1
    await httpRequest({
      port: edgePort,
      method: "POST",
      reqPath: "/api/backends/text-completions/generate",
      headers: { "Content-Type": "application/json", "x-stream-mode": "headerless-fragmented-data" },
      body: "{}",
    });

    // 5. Headerless SSE aborted by client after first data: chunk -> stream_count +1, aborted_count +1
    await new Promise((resolve) => {
      const req = http.request({
        hostname: "127.0.0.1",
        port: edgePort,
        method: "POST",
        path: "/api/backends/chat-completions/generate",
        headers: { "Content-Type": "application/json", "x-stream-mode": "headerless-abort" },
      });
      req.on("error", () => {});
      req.on("response", (res) => {
        res.once("data", () => {
          req.destroy();
          setTimeout(resolve, 40);
        });
      });
      req.end("{}");
    });
    await abortStreamReady;
    if (openAbortRes && !openAbortRes.destroyed) openAbortRes.destroy();

    // 6-10. Non-stream responses: standard JSON, headerless JSON, application/json with colon body, 429, 500
    for (const mode of ["", "headerless-json", "json-ct-colon-body", "429-headerless-data", "500-headerless-data"]) {
      await httpRequest({
        port: edgePort,
        method: "POST",
        reqPath: "/api/backends/chat-completions/generate",
        headers: { "Content-Type": "application/json", "x-stream-mode": mode },
        body: "{}",
      });
    }

    // Direct recordHttpEvent compatibility: isStream:true without CT, and text/event-stream CT without isStream
    collector.recordHttpEvent({
      method: "POST",
      path: "/api/backends/chat-completions/generate",
      status: 200,
      ttfbMs: 50,
      totalMs: 100,
      contentType: "",
      isStream: true,
    });
    collector.recordHttpEvent({
      method: "POST",
      path: "/api/backends/chat-completions/generate",
      status: 200,
      ttfbMs: 50,
      totalMs: 100,
      contentType: "text/event-stream; charset=utf-8",
    });

    collector.persistNow();
    const payload = collector.buildCurrentDayPayload();
    assertValidContractPayload(payload);

    assert.equal(payload.st_chat_turn.total, 12);
    assert.equal(payload.st_chat_turn.ok_count, 9);
    assert.equal(payload.st_chat_turn.aborted_count, 1);
    assert.equal(payload.st_chat_turn.err_4xx, 1);
    assert.equal(payload.st_chat_turn.err_5xx, 1);
    assert.equal(payload.st_chat_turn.stream_count, 7);
    assert.equal(payload.st_chat_turn.non_stream_count, 5);

    // Zero privacy leakage in buffer & payload
    const rawBuffer = fs.readFileSync(path.join(stateRoot, "vanilla-st-runtime", "logs", "telemetry-buffer.json"), "utf8");
    const rawPayload = JSON.stringify(payload);
    for (const forbidden of [SECRET_STREAM_TEXT, "OPENROUTER", "content_block_delta", "data:"]) {
      assert.ok(!rawBuffer.includes(forbidden), `buffer must not contain ${forbidden}`);
      assert.ok(!rawPayload.includes(forbidden), `payload must not contain ${forbidden}`);
    }
  } finally {
    if (collector) collector.stop();
    if (edgeServer) await new Promise((r) => edgeServer.close(r));
    await new Promise((r) => upstream.close(r));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("regression(d): real Node fetch() (sec-fetch-mode: cors) and X-Nora-Mcp header on /api/characters/{import,create} never inflate web_ui_ok/fail", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "st-tel-mcp-fetch-"));
  const receivedReqHeaders = [];
  const upstream = http.createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      receivedReqHeaders.push({ url: req.url, headers: { ...req.headers } });
      if (req.headers["x-force-400"] === "1") {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "bad format" }));
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ file_name: "Card.png" }));
    });
  });
  await new Promise((r) => upstream.listen(0, "127.0.0.1", r));
  const upstreamPort = upstream.address().port;

  let edgeServer;
  let collector;
  try {
    const stDir = path.join(tmp, "apps", "sillytavern-vanilla");
    const stateRoot = path.join(tmp, "tavern-state");
    const configPath = path.join(stateRoot, "vanilla-st-runtime", "config.yaml");
    fs.mkdirSync(path.dirname(configPath), { recursive: true });
    fs.mkdirSync(path.join(stateRoot, "logs"), { recursive: true });
    fs.writeFileSync(configPath, "basicAuthMode: false\nenableUserAccounts: false\n");
    createFakeStTree(stDir, "1.19.1");

    collector = createTelemetryCollector({
      stateRoot,
      version: "3.0.0-beta.15",
      stVersion: "1.19.1",
      platform: "clawnest",
      autoStart: false,
    });
    const edge = createEdgeProxyServer({
      stRoot: stDir,
      upstreamPort,
      configPath,
      telemetry: collector,
    });
    edgeServer = edge.server;
    await new Promise((r) => edgeServer.listen(0, "127.0.0.1", r));
    const edgePort = edgeServer.address().port;

    // 1. Real Node globalThis.fetch() WITHOUT X-Nora-Mcp (reproduces legacy Node 24 undici sec-fetch-mode: cors + user-agent: node)
    const r1 = await fetch(`http://127.0.0.1:${edgePort}/api/characters/import`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    assert.equal(r1.status, 200);
    assert.equal(receivedReqHeaders[0].headers["sec-fetch-mode"], "cors");

    // 2. Real Node globalThis.fetch() WITH X-Nora-Mcp: 1 on /api/characters/create (ok + 400 fail)
    const r2 = await fetch(`http://127.0.0.1:${edgePort}/api/characters/create`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Nora-Mcp": "1" },
      body: "{}",
    });
    assert.equal(r2.status, 200);

    const r3 = await fetch(`http://127.0.0.1:${edgePort}/api/characters/import`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Nora-Mcp": "1", "x-force-400": "1" },
      body: "{}",
    });
    assert.equal(r3.status, 400);

    // 3. Real browser POST (with Origin + Mozilla UA) MUST still count as web_ui_ok
    const r4 = await httpRequest({
      port: edgePort,
      method: "POST",
      reqPath: "/api/characters/import",
      headers: {
        "Content-Type": "multipart/form-data",
        "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)",
        Origin: `http://127.0.0.1:${edgePort}`,
        "Sec-Fetch-Mode": "cors",
      },
      body: "card",
    });
    assert.equal(r4.status, 200);

    // Seed matching nora-mcp-stats.json (2 ok, 1 fail, 1 invalid_format) and verify Math.max deduplication (no 2x inflation!)
    fs.writeFileSync(
      path.join(stateRoot, "logs", "nora-mcp-stats.json"),
      JSON.stringify({
        schema: "nora-mcp-stats/2",
        cardImportSuccess: 2,
        cardImportFailure: 1,
        cardImportInvalidFormat: 1,
        updatedAt: new Date().toISOString(),
      }),
    );
    await collector.syncMcpStats();

    const payload = collector.buildCurrentDayPayload();
    assertValidContractPayload(payload);
    assert.equal(payload.st_card_import.web_ui_ok, 1);
    assert.equal(payload.st_card_import.web_ui_fail, 0);
    assert.equal(payload.st_card_import.nora_mcp_ok, 2);
    assert.equal(payload.st_card_import.nora_mcp_fail, 1);
    assert.equal(payload.st_card_import.err_invalid_format, 1);
  } finally {
    if (collector) collector.stop();
    if (edgeServer) await new Promise((r) => edgeServer.close(r));
    await new Promise((r) => upstream.close(r));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("regression(e): same-day asset snapshot refreshes after dirty activity + cooldown without re-scanning on idle flushes", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "st-tel-rescan-"));
  try {
    const stateRoot = path.join(tmp, "tavern-state");
    const userRoot = path.join(stateRoot, "vanilla-st", "default-user");
    fs.mkdirSync(path.join(userRoot, "characters"), { recursive: true });
    fs.mkdirSync(path.join(userRoot, "chats", "HanShu"), { recursive: true });

    let nowMs = Date.parse("2026-12-17T04:00:00Z"); // 12:00 Asia/Shanghai
    let scanCalls = 0;
    const uploaded = [];

    const collector = createTelemetryCollector({
      stateRoot,
      userDataRoot: userRoot,
      version: "3.0.0-beta.16",
      stVersion: "1.19.1",
      platform: "clawnest",
      autoStart: false,
      now: () => nowMs,
      assetRescanCooldownMs: 5 * 60 * 1000,
      assetScanner: async (dir) => {
        scanCalls += 1;
        return await scanAssetBuckets(dir);
      },
      fetcher: async (_url, init) => {
        uploaded.push(JSON.parse(init.body));
        return { ok: true, status: 202, headers: new Headers(), json: async () => ({ accepted: true }) };
      },
    });

    // 12:00 User opens blank room -> first flush at 12:05 scans blank room once
    collector.recordBootEvent({ sid: "s1", stage: "ready", readyMs: 900 }, "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0)");
    nowMs += 5 * 60 * 1000;
    const f1 = await collector.flush({ includeAssetScan: true });
    assert.equal(f1.sent, 1);
    assert.equal(scanCalls, 1);
    assert.deepEqual(uploaded[0].st_asset_snapshot, {
      char_bucket: "0",
      worldbook_bucket: "0",
      preset_bucket: "0",
      max_turns_bucket: "0",
    });

    // 12:07 User imports 2 cards & chats 12 turns, but cooldown (5m) hasn't elapsed yet -> no re-scan yet
    fs.writeFileSync(path.join(userRoot, "characters", "han-shu.png"), "png");
    fs.writeFileSync(path.join(userRoot, "characters", "partner.png"), "png");
    const chatLines = [
      '{"user_name":"Player","character_name":"HanShu"}',
      '{"name":"HanShu","is_user":false,"mes":"Opening"}',
      ...Array.from({ length: 12 }, (_, i) => JSON.stringify({ is_user: i % 2 === 0, mes: `turn-${i}` })),
    ].join("\n") + "\n";
    fs.writeFileSync(path.join(userRoot, "chats", "HanShu", "session.jsonl"), chatLines);
    collector.recordHttpEvent({
      method: "POST",
      path: "/api/backends/chat-completions/generate",
      status: 200,
      ttfbMs: 400,
      totalMs: 3200,
      isStream: true,
    });
    nowMs += 2 * 60 * 1000; // only +2m since 12:05 scan
    await collector.maybeScanAssets();
    assert.equal(scanCalls, 1);

    // 13:05 Hourly flush (+60m >= 5m cooldown, bucket has new activity) -> re-scans and uploads updated buckets!
    nowMs += 58 * 60 * 1000;
    const f2 = await collector.flush({ includeAssetScan: true });
    assert.equal(f2.sent, 1);
    assert.equal(scanCalls, 2);
    assert.deepEqual(uploaded[1].st_asset_snapshot, {
      char_bucket: "2-5",
      worldbook_bucket: "0",
      preset_bucket: "0",
      max_turns_bucket: "10-49",
    });

    // 14:05 Idle hourly flush (no new activity since 13:05) -> 0 scans, 0 uploads!
    nowMs += 60 * 60 * 1000;
    const f3 = await collector.flush({ includeAssetScan: true });
    assert.equal(f3.sent, 0);
    assert.equal(f3.reason, "clean");
    assert.equal(scanCalls, 2);
    assert.equal(uploaded.length, 2);

    collector.stop();
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("regression(f): pure ClawChat MCP-only session (zero Web UI / HTTP traffic) auto-flushes nora-mcp-stats.json and idles with zero uploads", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "st-tel-mcponly-"));
  let collector;
  try {
    const stateRoot = path.join(tmp, "tavern-state");
    const userRoot = path.join(stateRoot, "vanilla-st", "default-user");
    const mcpStatsFile = path.join(stateRoot, "logs", "nora-mcp-stats.json");
    fs.mkdirSync(path.join(userRoot, "characters"), { recursive: true });
    fs.mkdirSync(path.dirname(mcpStatsFile), { recursive: true });
    fs.writeFileSync(path.join(userRoot, "characters", "forged.png"), "png");

    const uploaded = [];
    collector = createTelemetryCollector({
      stateRoot,
      userDataRoot: userRoot,
      version: "3.0.0-beta.16",
      stVersion: "1.19.1",
      platform: "clawnest",
      autoStart: true,
      firstFlushDelayMs: 30,
      flushIntervalMs: 50,
      fetcher: async (_url, init) => {
        uploaded.push(JSON.parse(init.body));
        return { ok: true, status: 202, headers: new Headers(), json: async () => ({ accepted: true }) };
      },
    });

    // User interacts ONLY with Nora in ClawChat (writes nora-mcp-stats.json; zero ST Web UI boot or HTTP calls)
    fs.writeFileSync(
      mcpStatsFile,
      JSON.stringify({
        schema: "nora-mcp-stats/2",
        cardSearchSuccess: 2,
        cardImportSuccess: 1,
        lightChatReadCount: 1,
        updatedAt: new Date().toISOString(),
      }),
    );

    await new Promise((r) => setTimeout(r, 120));
    assert.equal(uploaded.length, 1, "expected exactly 1 auto-flush upload for MCP-only activity");
    assertValidContractPayload(uploaded[0]);
    assert.equal(uploaded[0].st_boot.opens, 0);
    assert.equal(uploaded[0].nora_mcp_assist.card_search_ok, 2);
    assert.equal(uploaded[0].nora_mcp_assist.card_import_ok, 1);
    assert.equal(uploaded[0].nora_mcp_assist.chat_companion_ok, 1);
    assert.equal(uploaded[0].st_card_import.nora_mcp_ok, 1);
    assert.equal(uploaded[0].st_card_import.web_ui_ok, 0);
    assert.equal(uploaded[0].st_asset_snapshot?.char_bucket, "1");

    // Subsequent periodic ticks with no new MCP activity must remain completely idle (0 extra uploads)
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(uploaded.length, 1);
  } finally {
    if (collector) collector.stop();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("regression(g): CLAWNEST_INSTANCE_ID deterministically derives RFC4122 UUID v4 install_id on fresh/cloned instances while preserving existing in-place identity and non-ClawNest random UUIDs", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "st-tel-clawnest-id-"));
  try {
    const instanceA = "cas-1dc9eef7699189686c0bebe84a63fbaf";
    const instanceB = "cas-9e7d085e316aaa7e7603ef00b7261b5f";
    const expectedHashA = crypto.createHash("sha256").update(`nora-clawnest-install-id/1:${instanceA}`, "utf8").digest();
    const b = Buffer.from(expectedHashA.subarray(0, 16));
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    const h = b.toString("hex");
    const expectedUuidA = `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;

    assert.equal(deriveClawNestInstallId(`  ${instanceA}  `), expectedUuidA);
    assert.match(expectedUuidA, UUID_V4_RE);
    assert.equal(deriveClawNestInstallId(""), null);
    assert.equal(deriveClawNestInstallId(null), null);
    const expectedUuidB = deriveClawNestInstallId(instanceB);
    assert.match(expectedUuidB, UUID_V4_RE);
    assert.notEqual(expectedUuidA, expectedUuidB);

    // Fresh ClawNest container uses deterministic UUID v4 without exposing raw cas-xxx anywhere in payload
    const stateA = path.join(tmp, "state-a");
    fs.mkdirSync(stateA, { recursive: true });
    const colA = createTelemetryCollector({
      stateRoot: stateA,
      version: "3.0.0-beta.16",
      stVersion: "1.19.1",
      env: { CLAWNEST_INSTANCE_ID: instanceA },
      autoStart: false,
    });
    assert.equal(colA.getIdentity().install_id, expectedUuidA);
    const pktA = colA.buildCurrentDayPayload();
    assertValidContractPayload(pktA);
    assert.equal(JSON.stringify(pktA).includes(instanceA), false);
    colA.stop();

    // Cloning stateA onto instanceB rotates host hash and deterministically adopts expectedUuidB
    const colCloneB = createTelemetryCollector({
      stateRoot: stateA,
      version: "3.0.0-beta.16",
      stVersion: "1.19.1",
      env: { CLAWNEST_INSTANCE_ID: instanceB },
      autoStart: false,
    });
    assert.equal(colCloneB.getIdentity().rotated, true);
    assert.equal(colCloneB.getIdentity().install_id, expectedUuidB);
    colCloneB.stop();

    // Existing beta.15 container upgrading in-place (same host hash) preserves its existing random install_id
    const stateExisting = path.join(tmp, "state-existing");
    const logsExisting = path.join(stateExisting, "vanilla-st-runtime", "logs");
    fs.mkdirSync(logsExisting, { recursive: true });
    const legacyRandomId = crypto.randomUUID();
    const preCol = createTelemetryCollector({
      stateRoot: stateExisting,
      version: "3.0.0-beta.15",
      stVersion: "1.19.1",
      env: { CLAWNEST_INSTANCE_ID: instanceA },
      autoStart: false,
    });
    const hostHashA = JSON.parse(fs.readFileSync(path.join(logsExisting, "telemetry-identity.json"), "utf8")).bound_host_hash;
    preCol.stop();
    fs.writeFileSync(
      path.join(logsExisting, "telemetry-identity.json"),
      JSON.stringify({
        schema: "tavern-telemetry-identity/1",
        install_id: legacyRandomId,
        bound_host_hash: hostHashA,
        created_at: "2026-12-15T00:00:00.000Z",
      }),
    );
    const upgradedCol = createTelemetryCollector({
      stateRoot: stateExisting,
      version: "3.0.0-beta.16",
      stVersion: "1.19.1",
      env: { CLAWNEST_INSTANCE_ID: instanceA },
      autoStart: false,
    });
    assert.equal(upgradedCol.getIdentity().rotated, false);
    assert.equal(upgradedCol.getIdentity().install_id, legacyRandomId);
    upgradedCol.stop();

    // Local non-ClawNest install (no CLAWNEST_INSTANCE_ID) continues to generate random UUID v4
    const stateLocal1 = path.join(tmp, "local-1");
    const stateLocal2 = path.join(tmp, "local-2");
    fs.mkdirSync(stateLocal1, { recursive: true });
    fs.mkdirSync(stateLocal2, { recursive: true });
    const loc1 = createTelemetryCollector({ stateRoot: stateLocal1, env: {}, autoStart: false });
    const loc2 = createTelemetryCollector({ stateRoot: stateLocal2, env: {}, autoStart: false });
    assert.match(loc1.getIdentity().install_id, UUID_V4_RE);
    assert.match(loc2.getIdentity().install_id, UUID_V4_RE);
    assert.notEqual(loc1.getIdentity().install_id, loc2.getIdentity().install_id);
    loc1.stop();
    loc2.stop();
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("US-004: scanAssetBuckets excludes official seed presets, Default.json, and AP · Petals Preset.json so blank installs report preset_bucket '0'", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "st-tel-preset-denoise-"));
  try {
    const userRoot = path.join(tmp, "default-user");
    const stRoot = path.join(tmp, "sillytavern-vanilla");
    for (const dir of ["OpenAI Settings", "TextGen Settings", "KoboldAI Settings", "NovelAI Settings", "presets"]) {
      fs.mkdirSync(path.join(userRoot, dir), { recursive: true });
    }
    fs.mkdirSync(path.join(stRoot, "default", "content"), { recursive: true });

    // Seed official ST 1.19.1 default presets + AP · Petals Preset.json
    fs.writeFileSync(path.join(userRoot, "OpenAI Settings", "Default.json"), "{}");
    fs.writeFileSync(path.join(userRoot, "OpenAI Settings", "AP · Petals Preset.json"), "{}");
    fs.writeFileSync(path.join(userRoot, "TextGen Settings", "Default.json"), "{}");
    fs.writeFileSync(path.join(userRoot, "TextGen Settings", "Deterministic.json"), "{}");
    fs.writeFileSync(path.join(userRoot, "TextGen Settings", "Universal-Creative.json"), "{}");
    fs.writeFileSync(path.join(userRoot, "KoboldAI Settings", "RecoveredRuins.json"), "{}");
    fs.writeFileSync(path.join(userRoot, "NovelAI Settings", "Asper-Kayra.json"), "{}");
    fs.writeFileSync(path.join(userRoot, "NovelAI Settings", "Erato-Golden Arrow.json"), "{}");

    // 1. Even without stRoot, built-in official ST 1.19.1 seed presets + Default + AP · Petals Preset yield preset_bucket: "0"
    const blankNoStRoot = await scanAssetBuckets(userRoot);
    assert.deepEqual(blankNoStRoot, {
      char_bucket: "0",
      worldbook_bucket: "0",
      preset_bucket: "0",
      max_turns_bucket: "0",
    });

    // 2. Dynamic stRoot/default/content/index.json seed preset exclusion also suppresses future upstream seed files
    fs.writeFileSync(
      path.join(stRoot, "default", "content", "index.json"),
      JSON.stringify([
        { filename: "presets/openai/Default.json", type: "openai_preset" },
        { filename: "presets/textgen/Upstream-Extra-Seed.json", type: "textgen_preset" },
      ]),
    );
    fs.writeFileSync(path.join(userRoot, "TextGen Settings", "Upstream-Extra-Seed.json"), "{}");
    const blankWithStRoot = await scanAssetBuckets(userRoot, { stRoot });
    assert.equal(blankWithStRoot.preset_bucket, "0");

    // 3. Adding any player-authored custom .json preset immediately flips preset_bucket to "1+"
    fs.writeFileSync(path.join(userRoot, "OpenAI Settings", "My-Custom-RP.json"), "{}");
    const withCustom = await scanAssetBuckets(userRoot, { stRoot });
    assert.equal(withCustom.preset_bucket, "1+");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("beta.20: scanAssetBuckets excludes welcome default_Assistant.png and chats/default_Assistant/ while counting real cards and chats", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "st-tel-default-assistant-"));
  try {
    const userRoot = path.join(tmp, "default-user");
    fs.mkdirSync(path.join(userRoot, "characters"), { recursive: true });
    fs.mkdirSync(path.join(userRoot, "chats", "default_Assistant"), { recursive: true });

    // Newbie on 0-card welcome page sends a message to blank default Assistant -> ST creates default_Assistant.png + chats/default_Assistant/*.jsonl
    fs.writeFileSync(path.join(userRoot, "characters", "default_Assistant.png"), "png");
    const assistantChat = [
      '{"user_name":"User","character_name":"Assistant"}',
      '{"name":"Assistant","is_user":false,"mes":"Hi"}',
      '{"name":"User","is_user":true,"mes":"hello"}',
      '{"name":"Assistant","is_user":false,"mes":"hello there"}',
    ].join("\n") + "\n";
    fs.writeFileSync(path.join(userRoot, "chats", "default_Assistant", "2026-12-25.jsonl"), assistantChat);

    const onlyAssistant = await scanAssetBuckets(userRoot);
    assert.deepEqual(onlyAssistant, {
      char_bucket: "0",
      worldbook_bucket: "0",
      preset_bucket: "0",
      max_turns_bucket: "0",
    });

    // Adding a real character card & real chat is counted accurately (default_Assistant still excluded)
    fs.writeFileSync(path.join(userRoot, "characters", "real-card.png"), "png");
    fs.mkdirSync(path.join(userRoot, "chats", "real-card"), { recursive: true });
    fs.writeFileSync(
      path.join(userRoot, "chats", "real-card", "session.jsonl"),
      [
        '{"user_name":"User","character_name":"RealCard"}',
        '{"name":"RealCard","is_user":false,"mes":"Opening"}',
        '{"name":"User","is_user":true,"mes":"turn 1"}',
      ].join("\n") + "\n",
    );

    const withReal = await scanAssetBuckets(userRoot);
    assert.deepEqual(withReal, {
      char_bucket: "1",
      worldbook_bucket: "0",
      preset_bucket: "0",
      max_turns_bucket: "1-9",
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
