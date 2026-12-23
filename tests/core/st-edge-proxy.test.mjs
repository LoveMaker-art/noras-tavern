import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import zlib from "node:zlib";

import {
  buildBootPack,
  buildEdgeBundle,
  buildSwSeedPayload,
  createEdgeProxyServer,
  inlineCssFile,
  rewriteCssUrls,
  scanModulePreloads,
} from "../../deployment/runtime/st-edge-proxy.mjs";

function createFakeStTree(root, { version = "1.19.1", configYaml = null } = {}) {
  const pub = path.join(root, "public");
  fs.mkdirSync(path.join(pub, "css"), { recursive: true });
  fs.mkdirSync(path.join(pub, "lib"), { recursive: true });
  fs.mkdirSync(path.join(pub, "locales"), { recursive: true });
  fs.mkdirSync(path.join(pub, "webfonts", "NotoSans"), { recursive: true });
  fs.mkdirSync(path.join(pub, "scripts", "extensions", "third-party", "demo-ext"), { recursive: true });

  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "sillytavern", version }));
  fs.writeFileSync(path.join(pub, "webfonts", "NotoSans", "stylesheet.css"), `@font-face{src:url('NotoSans.woff2');}\n`);
  fs.writeFileSync(path.join(pub, "css", "fontawesome.min.css"), `@charset "UTF-8";\n.fa{src:url(../webfonts/fa.woff2?v=1);}\n`);
  fs.writeFileSync(path.join(pub, "css", "popup.css"), `.popup{background:url(../img/bg.png);}\n`);
  fs.writeFileSync(path.join(pub, "style.css"), `@import url(css/popup.css);\nbody{color:#fff;background:url(img/noise.png);}\n${"/* pad */\n".repeat(60)}`);
  fs.writeFileSync(path.join(pub, "css", "user.css"), `/* user override */\n`);
  fs.writeFileSync(path.join(pub, "lib", "jquery.min.js"), `/* jquery */\n${"a".repeat(2048)}\n`);
  fs.writeFileSync(path.join(pub, "locales", "zh-cn.json"), JSON.stringify({ hello: "你好".repeat(200) }));
  fs.writeFileSync(path.join(pub, "scripts", "utils.js"), `export const ok = true;\n${"// pad\n".repeat(120)}`);
  fs.writeFileSync(path.join(pub, "scripts", "extensions", "third-party", "demo-ext", "index.js"), `export const ext = 1;\n`);
  fs.writeFileSync(
    path.join(pub, "script.js"),
    `import { ok } from './scripts/utils.js';\nimport './scripts/extensions/third-party/demo-ext/index.js';\nconsole.log(ok);\n`,
  );
  fs.writeFileSync(
    path.join(pub, "index.html"),
    `<!DOCTYPE html>
<html>
<head>
  <link rel="preload" as="style" href="style.css">
  <link href="webfonts/NotoSans/stylesheet.css" rel="stylesheet">
  <link href="css/fontawesome.min.css" rel="stylesheet">
  <link rel="stylesheet" type="text/css" href="style.css">
  <link rel="stylesheet" type="text/css" href="css/user.css">
</head>
<body><div id="preloader"></div></body>
</html>`,
  );

  let configPath = null;
  if (configYaml !== null) {
    configPath = path.join(root, "config.yaml");
    fs.writeFileSync(configPath, configYaml);
  }
  return { stRoot: root, publicRoot: pub, configPath };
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

test("rewriteCssUrls resolves relative urls while leaving absolute and data urls untouched", () => {
  const input = [
    `background: url(../webfonts/fa.woff2?v=1#iefix);`,
    `list-style-image: url("images/a.png");`,
    `src: url(data:image/png;base64,AAAA);`,
    `src: url(https://cdn.example/x.woff2);`,
    `src: url(/already/abs.png);`,
  ].join("\n");
  const out = rewriteCssUrls(input, "/css/fontawesome.min.css");
  assert.match(out, /url\("\/webfonts\/fa\.woff2\?v=1#iefix"\)/);
  assert.match(out, /url\("\/css\/images\/a\.png"\)/);
  assert.match(out, /url\(data:image\/png;base64,AAAA\)/);
  assert.match(out, /url\(https:\/\/cdn\.example\/x\.woff2\)/);
  assert.match(out, /url\(\/already\/abs\.png\)/);
});

test("inlineCssFile recursively expands local @import, strips @charset, and prevents cycles", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "st-edge-css-"));
  try {
    const { publicRoot } = createFakeStTree(tmp);
    fs.writeFileSync(path.join(publicRoot, "css", "loop-a.css"), `@import url(loop-b.css);\n.a{color:red;}\n`);
    fs.writeFileSync(path.join(publicRoot, "css", "loop-b.css"), `@import url(loop-a.css);\n.b{color:blue;}\n`);

    const styleRes = inlineCssFile(publicRoot, "style.css");
    assert.ok(styleRes);
    assert.equal(styleRes.inlinedCount, 2);
    assert.doesNotMatch(styleRes.css, /@import\s+url\(css\/popup\.css\)/);
    assert.match(styleRes.css, /\.popup\{background:url\("\/img\/bg\.png"\);\}/);
    assert.match(styleRes.css, /body\{color:#fff;background:url\("\/img\/noise\.png"\);\}/);

    const faRes = inlineCssFile(publicRoot, "css/fontawesome.min.css");
    assert.doesNotMatch(faRes.css, /@charset/i);
    assert.match(faRes.css, /url\("\/webfonts\/fa\.woff2\?v=1"\)/);

    const loopRes = inlineCssFile(publicRoot, "css/loop-a.css");
    assert.ok(loopRes);
    assert.match(loopRes.css, /\.a\{color:red;\}/);
    assert.match(loopRes.css, /\.b\{color:blue;\}/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("scanModulePreloads discovers core ES modules and excludes third-party extensions", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "st-edge-mod-"));
  try {
    const { publicRoot } = createFakeStTree(tmp);
    const preloads = scanModulePreloads(publicRoot, "script.js");
    assert.deepEqual(preloads, ["/scripts/utils.js"]);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("createEdgeProxyServer bundles CSS, accelerates core static assets, invalidates on upgrade, and proxies APIs & dynamic files", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "st-edge-live-"));
  const upstreamCalls = [];
  const upstream = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      upstreamCalls.push({ method: req.method, url: req.url, body: Buffer.concat(chunks).toString("utf8") });
      if (req.url === "/csrf-token") {
        res.writeHead(200, { "Content-Type": "application/json", "Set-Cookie": "XSRF-TOKEN=abc; Path=/" });
        res.end(JSON.stringify({ token: "csrf-123" }));
        return;
      }
      if (req.url === "/api/characters/all" && req.method === "POST") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify([{ name: "Nora" }]));
        return;
      }
      if (req.url === "/css/user.css") {
        res.writeHead(200, { "Content-Type": "text/css", "Cache-Control": "no-store" });
        res.end("/* live user css */");
        return;
      }
      if (req.url.startsWith("/scripts/extensions/third-party/")) {
        res.writeHead(200, { "Content-Type": "application/javascript" });
        res.end("/* live third-party */");
        return;
      }
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end(`upstream:${req.url}`);
    });
  });

  await new Promise((r) => upstream.listen(0, "127.0.0.1", r));
  const upstreamPort = upstream.address().port;

  let edgeServer;
  try {
    const { stRoot, configPath } = createFakeStTree(tmp, {
      version: "1.19.1",
      configYaml: "basicAuthMode: false\nenableUserAccounts: false\n",
    });
    const telemetryLogPath = path.join(tmp, "logs", "edge-telemetry.jsonl");
    const edge = createEdgeProxyServer({ stRoot, upstreamPort, configPath, telemetryLogPath });
    edgeServer = edge.server;
    await new Promise((r) => edgeServer.listen(0, "127.0.0.1", r));
    const edgePort = edgeServer.address().port;

    // 1. Root HTML: bundled CSS (with @import inlined), preloader, telemetry beacon, modulepreload, version cookie
    // Also verify query strings (e.g. Liveware mobile entry `/?_lw=1`) still receive accelerated HTML
    const rootRes = await httpRequest({ port: edgePort, reqPath: "/?_lw=1", headers: { "Accept-Encoding": "br, gzip" } });
    assert.equal(rootRes.status, 200);
    assert.equal(rootRes.headers["content-encoding"], "br");
    assert.match(String(rootRes.headers["set-cookie"] || ""), /nora_st_ver=1\.19\.1/);
    assert.equal(rootRes.headers["clear-site-data"], undefined);
    const html = zlib.brotliDecompressSync(rootRes.body).toString("utf8");
    assert.ok(edge.bundle.bootCssPath);
    assert.ok(html.includes(edge.bundle.bootCssPath));
    assert.ok(html.includes('href="css/user.css"'));
    assert.ok(!html.includes('href="css/fontawesome.min.css"'));
    assert.ok(!html.includes('rel="preload" as="style" href="style.css"'));
    assert.ok(html.includes('id="nora-edge-preloader"'));
    assert.ok(html.includes('id="nora-edge-telemetry"'));
    assert.ok(html.includes('<link rel="modulepreload" href="/scripts/utils.js">'));

    // 2. Version upgrade cookie triggers Clear-Site-Data: "cache"
    const upgradeRes = await httpRequest({
      port: edgePort,
      reqPath: "/",
      headers: { Cookie: "nora_st_ver=1.19.0", "Accept-Encoding": "identity" },
    });
    assert.equal(upgradeRes.status, 200);
    assert.equal(upgradeRes.headers["clear-site-data"], '"cache"');
    assert.match(String(upgradeRes.headers["set-cookie"] || ""), /nora_st_ver=1\.19\.1/);

    // 3. Boot CSS served immutable + Brotli with inlined @import and rewritten urls
    const cssRes = await httpRequest({
      port: edgePort,
      reqPath: edge.bundle.bootCssPath,
      headers: { "Accept-Encoding": "br" },
    });
    assert.equal(cssRes.status, 200);
    assert.equal(cssRes.headers["cache-control"], "public, max-age=31536000, immutable");
    assert.equal(cssRes.headers["content-encoding"], "br");
    const cssText = zlib.brotliDecompressSync(cssRes.body).toString("utf8");
    assert.match(cssText, /\/webfonts\/NotoSans\/NotoSans\.woff2/);
    assert.match(cssText, /\.popup\{background:url\("\/img\/bg\.png"\);\}/);

    // 4. Core static asset (/lib/jquery.min.js) served from RAM cache with strong Cache-Control + 304 ETag
    const libRes = await httpRequest({ port: edgePort, reqPath: "/lib/jquery.min.js", headers: { "Accept-Encoding": "br" } });
    assert.equal(libRes.status, 200);
    assert.equal(libRes.headers["x-nora-edge"], "cache");
    assert.equal(libRes.headers["cache-control"], "public, max-age=604800, immutable");
    assert.ok(libRes.headers.etag);
    const lib304 = await httpRequest({
      port: edgePort,
      reqPath: "/lib/jquery.min.js",
      headers: { "If-None-Match": libRes.headers.etag },
    });
    assert.equal(lib304.status, 304);

    // 4b. Static locales (/locales/zh-cn.json) served from RAM cache with strong Cache-Control
    const locRes = await httpRequest({ port: edgePort, reqPath: "/locales/zh-cn.json", headers: { "Accept-Encoding": "br" } });
    assert.equal(locRes.status, 200);
    assert.equal(locRes.headers["x-nora-edge"], "cache");
    assert.equal(locRes.headers["cache-control"], "public, max-age=604800, immutable");
    assert.equal(locRes.headers["content-encoding"], "br");

    // 5. Dynamic / user / third-party / API requests bypass cache and proxy cleanly to upstream
    const userCss = await httpRequest({ port: edgePort, reqPath: "/css/user.css" });
    assert.equal(userCss.body.toString("utf8"), "/* live user css */");
    assert.equal(userCss.headers["x-nora-edge"], undefined);

    const extRes = await httpRequest({ port: edgePort, reqPath: "/scripts/extensions/third-party/demo-ext/index.js" });
    assert.equal(extRes.body.toString("utf8"), "/* live third-party */");
    assert.equal(extRes.headers["x-nora-edge"], undefined);

    const csrfRes = await httpRequest({ port: edgePort, reqPath: "/csrf-token" });
    assert.equal(csrfRes.status, 200);
    assert.match(String(csrfRes.headers["set-cookie"] || ""), /XSRF-TOKEN=abc/);
    assert.equal(JSON.parse(csrfRes.body.toString("utf8")).token, "csrf-123");

    const apiRes = await httpRequest({
      port: edgePort,
      method: "POST",
      reqPath: "/api/characters/all",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(apiRes.status, 200);
    assert.deepEqual(JSON.parse(apiRes.body.toString("utf8")), [{ name: "Nora" }]);

    // 6. Path traversal must never read outside publicRoot
    fs.writeFileSync(path.join(tmp, "secret.txt"), "TOP-SECRET");
    const travRes = await httpRequest({ port: edgePort, reqPath: "/lib/../../secret.txt" });
    assert.ok(!travRes.body.toString("utf8").includes("TOP-SECRET"));

    // 7. Auth-enabled config bypasses root HTML transform and proxies `/` directly to upstream
    const authCfg = path.join(tmp, "auth-config.yaml");
    fs.writeFileSync(authCfg, "enableUserAccounts: true\n");
    const authEdge = createEdgeProxyServer({ stRoot, upstreamPort, configPath: authCfg });
    assert.equal(authEdge.bundle.authEnabled, true);
    await new Promise((r) => authEdge.server.listen(0, "127.0.0.1", r));
    try {
      const authRoot = await httpRequest({ port: authEdge.server.address().port, reqPath: "/" });
      assert.equal(authRoot.body.toString("utf8"), "upstream:/");
    } finally {
      await new Promise((r) => authEdge.server.close(r));
    }

    // 8. Telemetry beacon writes client_boot JSONL and enforces 64KB size cap
    const telRes = await httpRequest({
      port: edgePort,
      method: "POST",
      reqPath: "/__nora_edge/telemetry",
      headers: { "Content-Type": "application/json", "User-Agent": "MobileSafariTest/1.0" },
      body: JSON.stringify({ sid: "abc123", stage: "ready", readyMs: 4210 }),
    });
    assert.equal(telRes.status, 204);

    const bigRes = await httpRequest({
      port: edgePort,
      method: "POST",
      reqPath: "/__nora_edge/telemetry",
      headers: { "Content-Type": "application/json" },
      body: "x".repeat(70 * 1024),
    });
    assert.equal(bigRes.status, 413);

    const logLines = fs.readFileSync(telemetryLogPath, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.ok(logLines.some((r) => r.type === "client_boot" && r.sid === "abc123" && r.readyMs === 4210 && r.ua.includes("MobileSafariTest")));
    assert.ok(logLines.some((r) => r.type === "server_req" && r.path === "/api/characters/all"));

    assert.ok(upstreamCalls.some((c) => c.url === "/api/characters/all" && c.method === "POST"));
    assert.ok(!upstreamCalls.some((c) => c.url === "/lib/jquery.min.js"));
  } finally {
    if (edgeServer) await new Promise((r) => edgeServer.close(r));
    await new Promise((r) => upstream.close(r));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("buildEdgeBundle skips symlinked CSS files safely", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "st-edge-sym-"));
  try {
    const { stRoot, publicRoot } = createFakeStTree(tmp);
    fs.writeFileSync(path.join(tmp, "outside.css"), ".secret{content:'nope';}");
    fs.unlinkSync(path.join(publicRoot, "css", "fontawesome.min.css"));
    fs.symlinkSync(path.join(tmp, "outside.css"), path.join(publicRoot, "css", "fontawesome.min.css"));
    const bundle = buildEdgeBundle(stRoot);
    const css = bundle.bootCssVariants.raw.toString("utf8");
    assert.ok(!css.includes(".secret"));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("buildEdgeBundle bundles classic lib/*.js into one immutable script, preserves module scripts, and paints a visible preloader spinner", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "st-edge-libs-"));
  let edgeServer;
  try {
    const { stRoot, publicRoot } = createFakeStTree(tmp);
    fs.writeFileSync(path.join(publicRoot, "lib", "a.js"), "window.__A = 1;\n//# sourceMappingURL=a.js.map\n");
    fs.writeFileSync(path.join(publicRoot, "lib", "b.js"), `window.__B = 2;\n${"// pad\n".repeat(120)}`);
    fs.writeFileSync(path.join(publicRoot, "lib", "mod.js"), "export const m = 3;\n");
    fs.writeFileSync(
      path.join(publicRoot, "index.html"),
      `<!DOCTYPE html><html><head><link rel="stylesheet" href="style.css"></head><body>
      <div id="preloader"></div>
      <script src="lib/a.js"></script>
      <script src="lib/b.js"></script>
      <script type="module" src="lib/mod.js"></script>
      <script type="module" src="script.js"></script>
      </body></html>`,
    );

    const { server, bundle } = createEdgeProxyServer({ stRoot, upstreamPort: 1 });
    edgeServer = server;
    await new Promise((r) => edgeServer.listen(0, "127.0.0.1", r));
    const port = edgeServer.address().port;

    assert.equal(bundle.bundledLibsCount, 2);
    assert.match(bundle.bootLibsPath, /^\/__nora_edge\/libs\.1\.19\.1\.[a-f0-9]{12}\.js$/);
    const html = bundle.htmlVariants.raw.toString("utf8");
    assert.ok(html.includes(`<script src="${bundle.bootLibsPath}"></script>`));
    assert.ok(!html.includes(`<script src="lib/a.js"></script>`));
    assert.ok(!html.includes(`<script src="lib/b.js"></script>`));
    assert.ok(html.includes(`<script type="module" src="lib/mod.js"></script>`));
    assert.ok(html.includes("body:has(#loader)>#preloader::before"));
    assert.ok(html.includes("body>#preloader"));
    assert.ok(html.includes("nora-st-loader-active"));
    assert.ok(html.includes("__noraEdgeTelemetryLoaded"));
    assert.ok(html.includes("dclFired"));
    assert.ok(html.includes('cp.slice(-14)==="/manifest.json"'));
    assert.ok(html.includes('!pre.classList.contains("nora-st-loader-active")'));
    assert.ok(!html.includes('attributeFilter:["style","class","hidden"]'));
    assert.ok(html.includes("@keyframes noraEdgeSpin"));
    assert.ok(!html.includes("Loading SillyTavern..."));

    // Verify inline telemetry/prewarm script has valid JS syntax
    const scriptMatch = html.match(/<script id="nora-edge-telemetry">([\s\S]*?)<\/script>/);
    assert.ok(scriptMatch && scriptMatch[1]);
    new Function(scriptMatch[1]);

    const res = await httpRequest({ port, reqPath: bundle.bootLibsPath, headers: { "Accept-Encoding": "gzip" } });
    assert.equal(res.status, 200);
    assert.equal(res.headers["x-nora-edge"], "boot-libs");
    assert.equal(res.headers["content-encoding"], "gzip");
    const js = zlib.gunzipSync(res.body).toString("utf8");
    assert.ok(js.includes("window.__A = 1;"));
    assert.ok(js.includes("window.__B = 2;"));
    assert.ok(js.includes("__noraLocalFix"));
    new Function(js);
    assert.ok(!js.includes("sourceMappingURL"));
  } finally {
    if (edgeServer) await new Promise((r) => edgeServer.close(r));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("buildBootPack bundles templates, system extension manifests/html, and static extension module graphs while skipping third-party and huge lazy libs", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "st-edge-pack-"));
  let edgeServer;
  try {
    const { stRoot, publicRoot } = createFakeStTree(tmp);
    fs.mkdirSync(path.join(publicRoot, "scripts", "templates"), { recursive: true });
    fs.mkdirSync(path.join(publicRoot, "scripts", "extensions", "memory", "sub"), { recursive: true });
    fs.mkdirSync(path.join(publicRoot, "scripts", "extensions", "tts", "lib"), { recursive: true });
    fs.writeFileSync(path.join(publicRoot, "locales", "lang.json"), JSON.stringify({ "zh-cn": "简体中文" }));
    fs.writeFileSync(path.join(publicRoot, "scripts", "templates", "wandButton.html"), `<div id="wand"></div>${"<!-- pad -->".repeat(60)}`);
    fs.writeFileSync(
      path.join(publicRoot, "scripts", "extensions", "memory", "manifest.json"),
      JSON.stringify({ display_name: "Memory", js: "index.js", css: "style.css" }),
    );
    fs.writeFileSync(path.join(publicRoot, "scripts", "extensions", "memory", "settings.html"), `<div class="mem-settings"></div>`);
    fs.writeFileSync(path.join(publicRoot, "scripts", "extensions", "memory", "style.css"), `.mem{color:red;}`);
    fs.writeFileSync(path.join(publicRoot, "scripts", "extensions", "memory", "index.js"), `import './sub/helper.js';\nexport function init(){}\n`);
    fs.writeFileSync(path.join(publicRoot, "scripts", "extensions", "memory", "sub", "helper.js"), `export const h = 1;\n`);
    fs.writeFileSync(path.join(publicRoot, "scripts", "extensions", "tts", "manifest.json"), JSON.stringify({ display_name: "TTS", js: "index.js" }));
    fs.writeFileSync(path.join(publicRoot, "scripts", "extensions", "tts", "index.js"), `import './lib/huge.js';\n`);
    fs.writeFileSync(path.join(publicRoot, "scripts", "extensions", "tts", "lib", "huge.js"), "a".repeat(350 * 1024));
    fs.writeFileSync(path.join(publicRoot, "scripts", "extensions", "third-party", "demo-ext", "manifest.json"), JSON.stringify({ display_name: "Demo", js: "index.js" }));

    const pack = buildBootPack(publicRoot, ["/scripts/utils.js"]);
    assert.ok(pack.files["/locales/lang.json"]);
    assert.ok(pack.files["/scripts/templates/wandButton.html"]);
    assert.ok(pack.files["/scripts/extensions/memory/manifest.json"]);
    assert.ok(pack.files["/scripts/extensions/memory/settings.html"]);
    assert.equal(pack.files["/scripts/extensions/third-party/demo-ext/manifest.json"], undefined);
    assert.ok(pack.extModules.includes("/scripts/extensions/memory/index.js"));
    assert.ok(pack.extModules.includes("/scripts/extensions/memory/sub/helper.js"));
    assert.ok(!pack.extModules.includes("/scripts/extensions/tts/lib/huge.js"));
    assert.ok(pack.extStyles.includes("/scripts/extensions/memory/style.css"));

    const { server, bundle } = createEdgeProxyServer({ stRoot, upstreamPort: 1 });
    edgeServer = server;
    await new Promise((r) => edgeServer.listen(0, "127.0.0.1", r));
    const port = edgeServer.address().port;

    assert.match(bundle.bootPackPath, /^\/__nora_edge\/boot-pack\.1\.19\.1\.[a-f0-9]{12}\.json$/);
    const res = await httpRequest({ port, reqPath: bundle.bootPackPath, headers: { "Accept-Encoding": "gzip" } });
    assert.equal(res.status, 200);
    assert.equal(res.headers["x-nora-edge"], "boot-pack");
    assert.equal(res.headers["content-encoding"], "gzip");
    assert.match(res.headers["cache-control"], /immutable/);
    const decoded = JSON.parse(zlib.gunzipSync(res.body).toString("utf8"));
    assert.ok(decoded.files["/scripts/templates/wandButton.html"]);
    assert.ok(decoded.extModules.includes("/scripts/extensions/memory/index.js"));
  } finally {
    if (edgeServer) await new Promise((r) => edgeServer.close(r));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("scanModulePreloads skips oversized files (>120KB) to avoid WebKit duplicate downloads, and SW + sw-seed serve valid cacheable static packs", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "st-edge-sw-"));
  let edgeServer;
  try {
    const { stRoot, publicRoot } = createFakeStTree(tmp);
    fs.writeFileSync(path.join(publicRoot, "lib.js"), `export const big = 1;\n${"// pad\n".repeat(30000)}`);
    fs.writeFileSync(
      path.join(publicRoot, "script.js"),
      `import { big } from './lib.js';\nimport { ok } from './scripts/utils.js';\nconsole.log(big, ok);\n`,
    );

    const preloads = scanModulePreloads(publicRoot, "script.js");
    assert.ok(preloads.includes("/scripts/utils.js"));
    assert.ok(!preloads.includes("/lib.js"), "oversized /lib.js should not be modulepreloaded");

    const { server, bundle } = createEdgeProxyServer({ stRoot, upstreamPort: 1 });
    edgeServer = server;
    await new Promise((r) => edgeServer.listen(0, "127.0.0.1", r));
    const port = edgeServer.address().port;

    const swRes = await httpRequest({ port, reqPath: "/nora-edge-sw.js", headers: { "Accept-Encoding": "gzip" } });
    assert.equal(swRes.status, 200);
    assert.equal(swRes.headers["x-nora-edge"], "sw");
    assert.equal(swRes.headers["cache-control"], "no-cache");
    assert.equal(swRes.headers["service-worker-allowed"], "/");
    const swCode = zlib.gunzipSync(swRes.body).toString("utf8");
    new Function(swCode);
    assert.ok(swCode.includes('"/scripts/extensions/third-party/"'));
    assert.ok(swCode.includes('"/css/user.css"'));

    const seedRes = await httpRequest({ port, reqPath: bundle.swSeedPath, headers: { "Accept-Encoding": "br" } });
    assert.equal(seedRes.status, 200);
    assert.equal(seedRes.headers["x-nora-edge"], "sw-seed");
    assert.equal(seedRes.headers["content-encoding"], "br");
    assert.match(seedRes.headers["cache-control"], /immutable/);
    const seed = JSON.parse(zlib.brotliDecompressSync(seedRes.body).toString("utf8"));
    assert.ok(seed.entries["/script.js"]);
    assert.equal(seed.entries["/lib.js"], undefined, "webpack-compiled /lib.js must never be seeded from disk");
    assert.ok(seed.entries["/scripts/utils.js"]);
    assert.ok(seed.entries[bundle.bootCssPath]);
    assert.equal(seed.entries["/scripts/extensions/third-party/demo-ext/index.js"], undefined);
  } finally {
    if (edgeServer) await new Promise((r) => edgeServer.close(r));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("buildEdgeBundle paints localized loading caption and seeds ST language from ?lang= query only when unset", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "st-edge-ux-"));
  try {
    const { stRoot } = createFakeStTree(tmp);
    const bundle = buildEdgeBundle(stRoot);
    const html = bundle.htmlVariants.raw.toString("utf8");

    // Preloader shows subtle loading caption and hides both ::before and ::after once ST #loader mounts
    assert.match(html, /body>#preloader::after/);
    assert.match(html, /--nora-loading-label/);
    assert.match(html, /正在连接 SillyTavern/);
    assert.match(html, /Connecting to SillyTavern/);
    assert.match(html, /body:has\(#loader\)>#preloader::after/);

    // First-visit ?lang= query sync respects existing user choice (!savedLang) and maps zh -> zh-cn / zh-tw
    assert.match(html, /new URLSearchParams\(location\.search\)/);
    assert.match(html, /!savedLang&&qLang/);
    assert.match(html, /localStorage\.setItem\("language",mappedLang\)/);
    assert.match(html, /"zh-cn"/);
    assert.match(html, /"zh-tw"/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

function extractMobileSafeAreaAssets() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "st-edge-safe-"));
  try {
    const { stRoot } = createFakeStTree(tmp);
    const bundle = buildEdgeBundle(stRoot);
    const html = bundle.htmlVariants.raw.toString("utf8");
    const styleMatch = html.match(/<style id="nora-edge-mobile-safe-area">([\s\S]*?)<\/style>/);
    const scriptMatch = html.match(/<script id="nora-edge-mobile-safe-area">([\s\S]*?)<\/script>/);
    return {
      html,
      styleCss: styleMatch ? styleMatch[1] : null,
      scriptJs: scriptMatch ? scriptMatch[1] : null,
    };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function runSafeAreaSandbox(scriptJs, opts = {}) {
  const {
    userAgent = "Mozilla/5.0 (Linux; Android 14; Pixel 8; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/126.0.0.0 Mobile Safari/537.36",
    hostname = "demo.apps.clawling.io",
    search = "?lang=zh&theme=dark",
    inIframe = false,
    envBottomPx = 0,
    screenWidth = 412,
    screenHeight = 915,
    availHeight = 835,
    availTop = 0,
    orientationType = null,
    innerWidth = 412,
    innerHeight = 915,
    vvWidth = innerWidth,
    vvHeight = innerHeight,
    storage = {},
    hasBody = true,
  } = opts;

  const props = new Map();
  const classes = new Set();
  const createdElements = [];
  const winListeners = new Map();
  const docListeners = new Map();
  const vvListeners = new Map();
  const store = new Map(Object.entries(storage));

  function addListener(map, type, fn) {
    if (!map.has(type)) map.set(type, []);
    map.get(type).push(fn);
  }
  function emit(map, type, ev = {}) {
    for (const fn of map.get(type) || []) {
      fn(ev);
    }
  }

  const documentElement = {
    style: {
      setProperty(k, v) {
        props.set(String(k), String(v));
      },
      getPropertyValue(k) {
        return props.get(String(k)) || "";
      },
      removeProperty(k) {
        props.delete(String(k));
      },
    },
    classList: {
      add(c) {
        classes.add(c);
      },
      remove(c) {
        classes.delete(c);
      },
      toggle(c, force) {
        if (force === undefined) {
          if (classes.has(c)) classes.delete(c);
          else classes.add(c);
          return classes.has(c);
        }
        if (force) classes.add(c);
        else classes.delete(c);
        return Boolean(force);
      },
      contains(c) {
        return classes.has(c);
      },
    },
    children: [],
    appendChild(el) {
      el.parentNode = documentElement;
      this.children.push(el);
      return el;
    },
  };

  const body = {
    children: [],
    appendChild(el) {
      el.parentNode = body;
      this.children.push(el);
      return el;
    },
  };

  const documentObj = {
    readyState: hasBody ? "complete" : "loading",
    documentElement,
    body: hasBody ? body : null,
    activeElement: null,
    createElement(tag) {
      const attrs = {};
      const el = {
        tagName: String(tag).toUpperCase(),
        id: "",
        style: { cssText: "" },
        parentNode: null,
        setAttribute(k, v) {
          attrs[k] = String(v);
        },
        getAttribute(k) {
          return attrs[k];
        },
      };
      createdElements.push(el);
      return el;
    },
    addEventListener(type, fn) {
      addListener(docListeners, type, fn);
    },
  };

  const screenObj = {
    width: screenWidth,
    height: screenHeight,
    availHeight,
    availTop,
    orientation: orientationType ? { type: orientationType } : undefined,
  };

  const visualViewport = {
    width: vvWidth,
    height: vvHeight,
    addEventListener(type, fn) {
      addListener(vvListeners, type, fn);
    },
  };

  const localStorageObj = {
    getItem(k) {
      return store.has(k) ? store.get(k) : null;
    },
    setItem(k, v) {
      store.set(String(k), String(v));
    },
    removeItem(k) {
      store.delete(String(k));
    },
  };

  let currentEnvBottomPx = envBottomPx;
  const topObj = inIframe ? {} : null;

  const sandbox = {
    URLSearchParams,
    Math,
    Number,
    String,
    Boolean,
    Object,
    Array,
    RegExp,
    Promise,
    parseFloat,
    isFinite,
    setTimeout: (fn) => {
      fn();
      return 0;
    },
    clearTimeout: () => {},
    navigator: { userAgent },
    location: { hostname, search, pathname: "/", href: `https://${hostname}/${search}` },
    screen: screenObj,
    localStorage: localStorageObj,
    document: documentObj,
    visualViewport,
    innerWidth,
    innerHeight,
    getComputedStyle(el) {
      const isProbe = Boolean(el && /safe-area-inset-bottom/.test(el.style?.cssText || ""));
      const pad = isProbe ? `${currentEnvBottomPx}px` : "0px";
      return {
        paddingBottom: pad,
        getPropertyValue(prop) {
          return prop === "padding-bottom" ? pad : "";
        },
      };
    },
    addEventListener(type, fn) {
      addListener(winListeners, type, fn);
    },
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.top = inIframe ? topObj : sandbox;
  sandbox.globalThis = sandbox;

  vm.runInNewContext(scriptJs, sandbox, { timeout: 2000 });

  return {
    sandbox,
    document: documentObj,
    documentElement,
    screen: screenObj,
    visualViewport,
    createdElements,
    getProp: (k) => documentElement.style.getPropertyValue(k),
    hasClass: (c) => documentElement.classList.contains(c),
    setEnvBottom: (px) => {
      currentEnvBottomPx = px;
    },
    dispatchWindow: (type, ev) => emit(winListeners, type, ev),
    dispatchDocument: (type, ev) => emit(docListeners, type, ev),
    dispatchViewport: (type, ev) => emit(vvListeners, type, ev),
  };
}

test("buildEdgeBundle injects mobile safe-area style and script into head without touching .mes_text", () => {
  const { html, styleCss, scriptJs } = extractMobileSafeAreaAssets();
  assert.ok(styleCss, "accelerated HTML must include <style id=\"nora-edge-mobile-safe-area\">");
  assert.ok(scriptJs, "accelerated HTML must include <script id=\"nora-edge-mobile-safe-area\">");

  const headPart = html.slice(0, html.indexOf("</head>"));
  assert.ok(headPart.includes('id="nora-edge-mobile-safe-area"'), "safe-area tags must be injected in <head>");

  // CSS variable layer & keyboard collapse
  assert.match(styleCss, /--nora-env-safe-bottom:\s*env\(safe-area-inset-bottom,\s*0px\)/);
  assert.match(styleCss, /--nora-fallback-safe-bottom:\s*0px/);
  assert.match(styleCss, /--nora-safe-bottom-override:\s*0px/);
  assert.match(
    styleCss,
    /--nora-safe-bottom:\s*max\(var\(--nora-env-safe-bottom\),\s*var\(--nora-fallback-safe-bottom\),\s*var\(--nora-safe-bottom-override\)\)/,
  );
  assert.match(styleCss, /--nora-safe-bottom-active:\s*var\(--nora-safe-bottom\)/);
  assert.match(styleCss, /html\.nora-kb-open\s*\{\s*--nora-safe-bottom-active:\s*0px/);

  // Responsive mobile rules (max-width: 1000px) lifting upstream iOS/PWA-only gate
  assert.match(styleCss, /@media\s+screen\s+and\s*\(max-width:\s*1000px\)/);
  assert.match(styleCss, /#sheld,\s*body\.PWA\s+#sheld\s*\{[^}]*padding-bottom:\s*var\(--nora-safe-bottom-active\)\s*!important/);
  assert.match(styleCss, /#chat[\s\S]*?max-height:\s*calc\([^)]*-\s*var\(--nora-safe-bottom-active\)/);
  assert.match(styleCss, /#extensionsMenu[\s\S]*?max-height:\s*calc\([^)]*-\s*var\(--nora-safe-bottom-active\)/);
  assert.match(styleCss, /#options\s+\.options-content[\s\S]*?max-height:\s*calc\([^)]*-\s*var\(--nora-safe-bottom-active\)/);
  assert.match(styleCss, /dialog\.popup[\s\S]*?max-height:\s*calc\([^)]*-\s*var\(--nora-safe-bottom-active\)/);
  for (const sel of ["#left-nav-panel", "#right-nav-panel", "#character_popup", "#world_popup", ".drawer-content"]) {
    assert.ok(styleCss.includes(sel), `safe-area CSS must include drawer/panel selector ${sel}`);
  }
  assert.match(styleCss, /padding-bottom:\s*calc\(12px\s*\+\s*var\(--nora-safe-bottom-active\)\)/);

  // Strict boundary: never touch #chat .mes_text character card render region
  assert.ok(!styleCss.includes(".mes_text"), "safe-area CSS must never touch .mes_text");
  assert.ok(!scriptJs.includes(".mes_text"), "safe-area script must never touch .mes_text");

  // Valid JS syntax
  new Function(scriptJs);
});

test("mobile safe-area script discriminates Android 3-button nav vs full-screen gesture nav vs native env() reporting", () => {
  const { scriptJs } = extractMobileSafeAreaAssets();
  assert.ok(scriptJs, "safe-area script must exist");

  // 1. Android Liveware WebView with 3-button nav (env=0, screen.height=915, availHeight=835 -> diff 80>=68) => 52px
  const threeBtn = runSafeAreaSandbox(scriptJs, {
    envBottomPx: 0,
    screenHeight: 915,
    availHeight: 835,
    availTop: 0,
    innerHeight: 915,
  });
  assert.equal(threeBtn.getProp("--nora-fallback-safe-bottom"), "52px");
  assert.ok(
    threeBtn.createdElements.some((el) => /position:\s*fixed/.test(el.style.cssText) && /width:\s*0/.test(el.style.cssText) && /height:\s*0/.test(el.style.cssText)),
    "script must measure env(safe-area-inset-bottom) using an off-screen 0x0 fixed probe",
  );

  // 1b. Same with explicit availTop=32 => bottomDiff=48 >= 42 -> 48+4 = 52px
  const threeBtnWithTop = runSafeAreaSandbox(scriptJs, {
    envBottomPx: 0,
    screenHeight: 915,
    availHeight: 835,
    availTop: 32,
    innerHeight: 915,
  });
  assert.equal(threeBtnWithTop.getProp("--nora-fallback-safe-bottom"), "52px");

  // 1c. Clamp bounds: 44px nav -> 48px min; 68px nav -> 56px max; large top cutout leaving bottom <42px -> 0px
  const clampedMin = runSafeAreaSandbox(scriptJs, {
    envBottomPx: 0,
    screenHeight: 915,
    availHeight: 847,
    availTop: 24,
    innerHeight: 915,
  });
  assert.equal(clampedMin.getProp("--nora-fallback-safe-bottom"), "48px");

  const clampedMax = runSafeAreaSandbox(scriptJs, {
    envBottomPx: 0,
    screenHeight: 915,
    availHeight: 815,
    availTop: 32,
    innerHeight: 915,
  });
  assert.equal(clampedMax.getProp("--nora-fallback-safe-bottom"), "56px");

  const largeCutoutNoThreeBtn = runSafeAreaSandbox(scriptJs, {
    envBottomPx: 0,
    screenHeight: 915,
    availHeight: 843,
    availTop: 36,
    innerHeight: 915,
  });
  assert.equal(largeCutoutNoThreeBtn.getProp("--nora-fallback-safe-bottom"), "0px");

  // 2. Android Liveware WebView WITHOUT bottom 3-button nav (gesture nav: status bar 32px only -> diff 32 < 68) => STRICTLY 0px
  const gestureStatusOnly = runSafeAreaSandbox(scriptJs, {
    envBottomPx: 0,
    screenHeight: 915,
    availHeight: 883,
    availTop: 32,
    innerHeight: 915,
  });
  assert.equal(gestureStatusOnly.getProp("--nora-fallback-safe-bottom"), "0px");

  // 2b. Android Liveware WebView full-screen gesture nav (availHeight == screen.height -> diff 0) => STRICTLY 0px
  const gestureFull = runSafeAreaSandbox(scriptJs, {
    envBottomPx: 0,
    screenHeight: 915,
    availHeight: 915,
    availTop: 0,
    innerHeight: 915,
  });
  assert.equal(gestureFull.getProp("--nora-fallback-safe-bottom"), "0px");

  // 2c. Top-level WebView where host already cropped innerHeight inside availHeight - 24 => 0px
  const preCroppedHost = runSafeAreaSandbox(scriptJs, {
    envBottomPx: 0,
    inIframe: false,
    screenHeight: 915,
    availHeight: 835,
    innerHeight: 800,
  });
  assert.equal(preCroppedHost.getProp("--nora-fallback-safe-bottom"), "0px");

  // 2d. Embedded iframe on Android with 3-button screen geometry still applies 52px
  const embeddedIframe = runSafeAreaSandbox(scriptJs, {
    userAgent: "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/126.0.0.0 Mobile Safari/537.36",
    hostname: "tavern.example.com",
    search: "",
    inIframe: true,
    envBottomPx: 0,
    screenHeight: 915,
    availHeight: 835,
    innerHeight: 780,
  });
  assert.equal(embeddedIframe.getProp("--nora-fallback-safe-bottom"), "52px");

  // 2d-ii. Android Version/x.x Chrome/ WebView UA and ?lang=&theme= query params also qualify
  const versionChromeWebView = runSafeAreaSandbox(scriptJs, {
    userAgent: "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Version/4.0 Chrome/126.0.0.0 Mobile Safari/537.36",
    hostname: "tavern.example.com",
    search: "",
    inIframe: false,
    envBottomPx: 0,
    screenHeight: 915,
    availHeight: 835,
    innerHeight: 915,
  });
  assert.equal(versionChromeWebView.getProp("--nora-fallback-safe-bottom"), "52px");

  const langThemeContainer = runSafeAreaSandbox(scriptJs, {
    userAgent: "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/126.0.0.0 Mobile Safari/537.36",
    hostname: "tavern.example.com",
    search: "?lang=zh&theme=light",
    inIframe: false,
    envBottomPx: 0,
    screenHeight: 915,
    availHeight: 835,
    innerHeight: 915,
  });
  assert.equal(langThemeContainer.getProp("--nora-fallback-safe-bottom"), "52px");

  // 2d-iii. Runs cleanly in <head> before document.body exists, then re-syncs on DOMContentLoaded
  const headEarly = runSafeAreaSandbox(scriptJs, {
    hasBody: false,
    envBottomPx: 0,
    screenHeight: 915,
    availHeight: 835,
    innerHeight: 915,
  });
  assert.equal(headEarly.getProp("--nora-fallback-safe-bottom"), "52px");
  const lateBody = { children: [], appendChild(el) { el.parentNode = lateBody; this.children.push(el); return el; } };
  headEarly.document.body = lateBody;
  headEarly.document.readyState = "interactive";
  headEarly.setEnvBottom(48);
  headEarly.dispatchDocument("DOMContentLoaded");
  assert.equal(headEarly.getProp("--nora-fallback-safe-bottom"), "0px");
  assert.equal(lateBody.children.length, 1);

  // 2e. Plain Android Chrome (not WebView, not iframe, not *.apps.clawling.*, no lang+theme) => 0px
  const plainAndroidChrome = runSafeAreaSandbox(scriptJs, {
    userAgent: "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36",
    hostname: "127.0.0.1",
    search: "",
    inIframe: false,
    envBottomPx: 0,
    screenHeight: 915,
    availHeight: 835,
    innerHeight: 915,
  });
  assert.equal(plainAndroidChrome.getProp("--nora-fallback-safe-bottom"), "0px");

  // 3. Native OS env(safe-area-inset-bottom) reporting (48px / 24px / 0px) passes through without stacking
  const native48 = runSafeAreaSandbox(scriptJs, {
    envBottomPx: 48,
    screenHeight: 915,
    availHeight: 835,
    innerHeight: 915,
  });
  assert.equal(native48.getProp("--nora-fallback-safe-bottom"), "0px");

  const native24 = runSafeAreaSandbox(scriptJs, {
    envBottomPx: 24,
    screenHeight: 915,
    availHeight: 835,
    innerHeight: 915,
  });
  assert.equal(native24.getProp("--nora-fallback-safe-bottom"), "0px");

  const iosEnv0 = runSafeAreaSandbox(scriptJs, {
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148",
    envBottomPx: 0,
    screenHeight: 844,
    availHeight: 760,
    innerHeight: 844,
  });
  assert.equal(iosEnv0.getProp("--nora-fallback-safe-bottom"), "0px");
});

test("mobile safe-area script toggles html.nora-kb-open on soft keyboard open/close and resets baseline on orientationchange", () => {
  const { scriptJs } = extractMobileSafeAreaAssets();
  assert.ok(scriptJs, "safe-area script must exist");

  const env = runSafeAreaSandbox(scriptJs, {
    envBottomPx: 0,
    screenWidth: 412,
    screenHeight: 915,
    availHeight: 835,
    innerWidth: 412,
    innerHeight: 915,
    vvWidth: 412,
    vvHeight: 915,
  });
  assert.equal(env.hasClass("nora-kb-open"), false);

  // 1. Soft keyboard shrinks viewport >100px -> adds html.nora-kb-open
  env.sandbox.innerHeight = 560;
  env.visualViewport.height = 560;
  env.dispatchViewport("resize");
  assert.equal(env.hasClass("nora-kb-open"), true);

  // 2. Soft keyboard closes -> immediately removes html.nora-kb-open
  env.sandbox.innerHeight = 915;
  env.visualViewport.height = 915;
  env.dispatchViewport("resize");
  assert.equal(env.hasClass("nora-kb-open"), false);

  // 3. Editable element focused with innerHeight - visualViewport.height > 80 (even if baseline shrink <= 100)
  const textarea = { tagName: "TEXTAREA", readOnly: false, disabled: false };
  env.document.activeElement = textarea;
  env.sandbox.innerHeight = 915;
  env.visualViewport.height = 820;
  env.dispatchDocument("focusin", { target: textarea });
  env.dispatchViewport("resize");
  assert.equal(env.hasClass("nora-kb-open"), true);

  // Blur + viewport restore removes html.nora-kb-open
  env.document.activeElement = null;
  env.visualViewport.height = 915;
  env.dispatchDocument("focusout", { target: textarea, relatedTarget: null });
  env.dispatchViewport("resize");
  assert.equal(env.hasClass("nora-kb-open"), false);

  // 4. Orientation change to landscape resets baseline so 412px height is NOT misclassified as keyboard open
  env.screen.width = 915;
  env.screen.height = 412;
  env.screen.availHeight = 388;
  env.sandbox.innerWidth = 915;
  env.sandbox.innerHeight = 412;
  env.visualViewport.width = 915;
  env.visualViewport.height = 412;
  env.dispatchWindow("orientationchange");
  assert.equal(env.hasClass("nora-kb-open"), false);
  assert.equal(env.getProp("--nora-fallback-safe-bottom"), "0px");

  // 5. Opening keyboard in landscape (412 -> 240, shrink 172 > 100) still toggles nora-kb-open
  env.sandbox.innerHeight = 240;
  env.visualViewport.height = 240;
  env.dispatchWindow("resize");
  assert.equal(env.hasClass("nora-kb-open"), true);

  env.sandbox.innerHeight = 412;
  env.visualViewport.height = 412;
  env.dispatchWindow("resize");
  assert.equal(env.hasClass("nora-kb-open"), false);
});

test("mobile safe-area script supports ?safeBottom=<0..120>, localStorage.nora_safe_bottom_px, and keeps --nora-safe-bottom-override unshadowed when unset", () => {
  const { scriptJs } = extractMobileSafeAreaAssets();
  assert.ok(scriptJs, "safe-area script must exist");

  // 1. ?safeBottom=52 explicitly sets --nora-safe-bottom-override even on gesture-nav devices
  const queryOverride = runSafeAreaSandbox(scriptJs, {
    search: "?lang=zh&theme=dark&safeBottom=52",
    envBottomPx: 0,
    screenHeight: 915,
    availHeight: 915,
    innerHeight: 915,
  });
  assert.equal(queryOverride.getProp("--nora-safe-bottom-override"), "52px");

  // 2. ?safeBottom=0 explicitly disables fallback even on 3-button Android
  const queryZero = runSafeAreaSandbox(scriptJs, {
    search: "?safeBottom=0",
    envBottomPx: 0,
    screenHeight: 915,
    availHeight: 835,
    innerHeight: 915,
  });
  assert.equal(queryZero.getProp("--nora-safe-bottom-override"), "0px");
  assert.equal(queryZero.getProp("--nora-fallback-safe-bottom"), "0px");

  // 3. localStorage.nora_safe_bottom_px sets --nora-safe-bottom-override
  const storageOverride = runSafeAreaSandbox(scriptJs, {
    search: "?lang=zh&theme=dark",
    storage: { nora_safe_bottom_px: "44" },
    envBottomPx: 0,
    screenHeight: 915,
    availHeight: 915,
    innerHeight: 915,
  });
  assert.equal(storageOverride.getProp("--nora-safe-bottom-override"), "44px");

  // 4. Query parameter takes precedence over localStorage
  const queryWins = runSafeAreaSandbox(scriptJs, {
    search: "?safeBottom=60",
    storage: { nora_safe_bottom_px: "44" },
    envBottomPx: 0,
    screenHeight: 915,
    availHeight: 915,
    innerHeight: 915,
  });
  assert.equal(queryWins.getProp("--nora-safe-bottom-override"), "60px");

  // 5. Out-of-range / invalid values are safely ignored and leave inline --nora-safe-bottom-override empty for custom_css
  const invalidQuery = runSafeAreaSandbox(scriptJs, {
    search: "?safeBottom=999",
    envBottomPx: 0,
    screenHeight: 915,
    availHeight: 915,
    innerHeight: 915,
  });
  assert.equal(invalidQuery.getProp("--nora-safe-bottom-override"), "");

  // 6. Default (unset) leaves inline --nora-safe-bottom-override empty so ST custom_css :root override works
  const defaultUnset = runSafeAreaSandbox(scriptJs, {
    search: "?lang=zh&theme=dark",
    envBottomPx: 0,
    screenHeight: 915,
    availHeight: 915,
    innerHeight: 915,
  });
  assert.equal(defaultUnset.getProp("--nora-safe-bottom-override"), "");
});
