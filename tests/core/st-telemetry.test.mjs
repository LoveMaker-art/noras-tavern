import assert from "node:assert/strict";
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
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      if (req.url === "/api/settings/save") {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "disk full" }));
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

    // 2. API setup: 1 ok + 1 fail (with secret key in body that must never be logged)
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
      reqPath: "/api/settings/save",
      headers: { "Content-Type": "application/json" },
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
  assert.equal(MAX_CHAT_SCAN_LINES, 51);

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
