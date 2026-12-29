import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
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

function createFakeStTree(root, { version = "1.20.1", configYaml = null } = {}) {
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
      version: "1.20.1",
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
    assert.match(String(rootRes.headers["set-cookie"] || ""), /nora_st_ver=1\.20\.1/);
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
    assert.match(String(upgradeRes.headers["set-cookie"] || ""), /nora_st_ver=1\.20\.1/);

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

    // 4. Core unhashed static assets (/lib/*, /locales/*, /script.js, /style.css, /scripts/*, /css/*)
    //    return must-revalidate + versioned strong ETag with strong/weak/multi-value 304 and stale-ETag 200;
    //    /webfonts/* and /img/* stay 7d immutable.
    fs.mkdirSync(path.join(stRoot, "public", "img"), { recursive: true });
    fs.writeFileSync(path.join(stRoot, "public", "img", "noise.png"), Buffer.from("PNGDATA".repeat(120)));
    fs.writeFileSync(path.join(stRoot, "public", "webfonts", "NotoSans", "NotoSans.woff2"), Buffer.from("WOFF2DATA".repeat(120)));

    for (const [assetPath, acceptEnc] of [
      ["/lib/jquery.min.js", "br"],
      ["/locales/zh-cn.json", "br"],
      ["/script.js", "identity"],
      ["/style.css", "br"],
      ["/scripts/utils.js", "br"],
      ["/css/fontawesome.min.css", "identity"],
    ]) {
      const res = await httpRequest({ port: edgePort, reqPath: assetPath, headers: { "Accept-Encoding": acceptEnc } });
      assert.equal(res.status, 200, `expected 200 for ${assetPath}`);
      assert.equal(res.headers["x-nora-edge"], "cache", `expected edge cache hit for ${assetPath}`);
      assert.equal(
        res.headers["cache-control"],
        "public, max-age=0, must-revalidate",
        `unhashed code/style/locale ${assetPath} must use must-revalidate`,
      );
      assert.ok(
        res.headers.etag && res.headers.etag.startsWith('"1.20.1-') && !res.headers.etag.startsWith("W/"),
        `${assetPath} must emit versioned strong ETag, got ${res.headers.etag}`,
      );
      const strong304 = await httpRequest({
        port: edgePort,
        reqPath: assetPath,
        headers: { "If-None-Match": res.headers.etag },
      });
      assert.equal(strong304.status, 304, `${assetPath} strong If-None-Match must return 304`);
      assert.equal(strong304.headers["cache-control"], "public, max-age=0, must-revalidate");
      const weak304 = await httpRequest({
        port: edgePort,
        reqPath: assetPath,
        headers: { "If-None-Match": `W/${res.headers.etag}` },
      });
      assert.equal(weak304.status, 304, `${assetPath} weak If-None-Match must return 304`);
      const multi304 = await httpRequest({
        port: edgePort,
        reqPath: assetPath,
        headers: { "If-None-Match": `"1.19.1-old-0", W/${res.headers.etag}` },
      });
      assert.equal(multi304.status, 304, `${assetPath} multi-value If-None-Match must return 304`);
      const stale200 = await httpRequest({
        port: edgePort,
        reqPath: assetPath,
        headers: { "If-None-Match": '"1.19.1-stale-0"', "Accept-Encoding": acceptEnc },
      });
      assert.equal(stale200.status, 200, `${assetPath} stale cross-version ETag must return 200`);
    }

    const locRes = await httpRequest({ port: edgePort, reqPath: "/locales/zh-cn.json", headers: { "Accept-Encoding": "br" } });
    assert.equal(locRes.headers["content-encoding"], "br");

    for (const immutableAsset of ["/webfonts/NotoSans/NotoSans.woff2", "/img/noise.png"]) {
      const binRes = await httpRequest({ port: edgePort, reqPath: immutableAsset });
      assert.equal(binRes.status, 200, `expected 200 for ${immutableAsset}`);
      assert.equal(binRes.headers["x-nora-edge"], "cache");
      assert.equal(
        binRes.headers["cache-control"],
        "public, max-age=604800, immutable",
        `binary font/icon ${immutableAsset} must preserve 7d immutable`,
      );
      const bin304 = await httpRequest({
        port: edgePort,
        reqPath: immutableAsset,
        headers: { "If-None-Match": binRes.headers.etag },
      });
      assert.equal(bin304.status, 304);
    }

    // 5. Dynamic / user / third-party / API requests bypass cache and proxy cleanly to upstream
    const userCss = await httpRequest({ port: edgePort, reqPath: "/css/user.css" });
    assert.equal(userCss.body.toString("utf8"), "/* live user css */");
    assert.equal(userCss.headers["x-nora-edge"], undefined);

    const extManifest = await httpRequest({ port: edgePort, reqPath: "/scripts/extensions/third-party/demo-ext/manifest.json" });
    assert.equal(extManifest.body.toString("utf8"), "/* live third-party */");
    assert.equal(extManifest.headers["x-nora-edge"], undefined);
    assert.equal(extManifest.headers["cache-control"], "private, no-cache, must-revalidate");

    const extMissing = await httpRequest({ port: edgePort, reqPath: "/scripts/extensions/third-party/demo-ext/missing.js" });
    assert.equal(extMissing.body.toString("utf8"), "/* live third-party */");
    assert.equal(extMissing.headers["x-nora-edge"], undefined);

    const extRes = await httpRequest({ port: edgePort, reqPath: "/scripts/extensions/third-party/demo-ext/index.js" });
    assert.equal(extRes.body.toString("utf8"), "export const ext = 1;\n");
    assert.equal(extRes.headers["x-nora-edge"], "ext-cache");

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
    assert.match(bundle.bootLibsPath, /^\/__nora_edge\/libs\.1\.20\.1\.[a-f0-9]{12}\.js$/);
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

    assert.match(bundle.bootPackPath, /^\/__nora_edge\/boot-pack\.1\.20\.1\.[a-f0-9]{12}\.json$/);
    const res = await httpRequest({ port, reqPath: bundle.bootPackPath, headers: { "Accept-Encoding": "gzip" } });
    assert.equal(res.status, 200);
    assert.equal(res.headers["x-nora-edge"], "boot-pack");
    assert.equal(res.headers["content-encoding"], "gzip");
    assert.equal(res.headers["cache-control"], "public, max-age=31536000, immutable");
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
    assert.equal(seedRes.headers["cache-control"], "public, max-age=31536000, immutable");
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

  // Cloud shell uniformly hides unavailable legacy main-API selector across all themes/upgrades
  assert.match(styleCss, /#main-API-selector-block\s*\{\s*display\s*:\s*none\s*!important\s*;?\s*\}/);
  const mediaIdx = styleCss.indexOf("@media");
  const apiBlockIdx = styleCss.indexOf("#main-API-selector-block");
  assert.ok(
    apiBlockIdx !== -1 && (mediaIdx === -1 || apiBlockIdx < mediaIdx),
    "#main-API-selector-block hide rule must apply globally outside @media",
  );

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

function extractBootTelemetryAssets() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "st-edge-boot-hint-"));
  try {
    const { stRoot } = createFakeStTree(tmp);
    const bundle = buildEdgeBundle(stRoot);
    const html = bundle.htmlVariants.raw.toString("utf8");
    const preStyleMatch = html.match(/<style id="nora-edge-preloader">([\s\S]*?)<\/style>/);
    const telScriptMatch = html.match(/<script id="nora-edge-telemetry">([\s\S]*?)<\/script>/);
    return {
      html,
      bundle,
      preStyleCss: preStyleMatch ? preStyleMatch[1] : null,
      telemetryJs: telScriptMatch ? telScriptMatch[1] : null,
      swJs: bundle.swVariants ? bundle.swVariants.raw.toString("utf8") : null,
    };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function runBootTelemetrySandbox(scriptJs, opts = {}) {
  const {
    search = "?lang=zh",
    navigatorLanguage = "zh-CN",
    storage = {},
    readyState = "loading",
    swSupported = true,
  } = opts;

  let nowMs = 0;
  let nextTimerId = 1;
  const timers = new Map();
  const winListeners = new Map();
  const docListeners = new Map();
  const observers = [];
  const store = new Map(Object.entries(storage));
  const swRegisterCalls = [];
  const swPostMessages = [];
  const upstreamFetchCalls = [];
  const upstreamXhrCalls = [];

  function addListener(map, type, fn, opt) {
    if (!map.has(type)) map.set(type, []);
    map.get(type).push({ fn, once: Boolean(opt && opt.once) });
  }
  function emit(map, type, ev = {}) {
    const list = (map.get(type) || []).slice();
    for (const item of list) {
      if (item.once) {
        const arr = map.get(type) || [];
        const idx = arr.indexOf(item);
        if (idx >= 0) arr.splice(idx, 1);
      }
      item.fn(ev);
    }
  }

  function makeNode(tagName, id = "") {
    const classes = new Set();
    const attrs = {};
    const node = {
      tagName: String(tagName).toUpperCase(),
      id,
      className: "",
      textContent: "",
      hidden: false,
      style: {
        display: "",
        visibility: "",
        opacity: "1",
        props: new Map(),
        setProperty(k, v) { this.props.set(String(k), String(v)); },
        getPropertyValue(k) { return this.props.get(String(k)) || ""; },
      },
      classList: {
        add(c) { classes.add(c); },
        remove(c) { classes.delete(c); },
        contains(c) { return classes.has(c); },
      },
      parentNode: null,
      children: [],
      setAttribute(k, v) { attrs[k] = String(v); },
      getAttribute(k) { return attrs[k]; },
      appendChild(child) {
        if (child.parentNode && child.parentNode !== node) {
          child.parentNode.removeChild(child);
        }
        if (!node.children.includes(child)) {
          node.children.push(child);
        }
        child.parentNode = node;
        return child;
      },
      removeChild(child) {
        const idx = node.children.indexOf(child);
        if (idx >= 0) node.children.splice(idx, 1);
        if (child.parentNode === node) child.parentNode = null;
        return child;
      },
      remove() {
        if (node.parentNode) node.parentNode.removeChild(node);
      },
    };
    return node;
  }

  const head = makeNode("head");
  const body = makeNode("body");
  const preloader = makeNode("div", "preloader");
  body.appendChild(preloader);
  const documentElement = makeNode("html");
  documentElement.appendChild(head);
  documentElement.appendChild(body);

  function findById(root, id) {
    if (!root) return null;
    if (root.id === id) return root;
    for (const child of root.children || []) {
      const hit = findById(child, id);
      if (hit) return hit;
    }
    return null;
  }

  const documentObj = {
    readyState,
    head,
    body,
    documentElement,
    getElementById(id) {
      return findById(documentElement, id);
    },
    createElement(tag) {
      return makeNode(tag);
    },
    addEventListener(type, fn, opt) {
      addListener(docListeners, type, fn, opt);
    },
  };

  class FakeMutationObserver {
    constructor(cb) {
      this.cb = cb;
      this.active = false;
      this.targets = [];
      observers.push(this);
    }
    observe(target) {
      this.active = true;
      this.targets.push(target);
    }
    disconnect() {
      this.active = false;
    }
  }

  function notifyObservers() {
    for (const o of observers) {
      if (o.active) o.cb([]);
    }
  }

  function scheduleTimer(fn, delay, interval = false) {
    const id = nextTimerId++;
    const d = Math.max(0, Number(delay) || 0);
    timers.set(id, { id, fn, delay: d, interval, due: nowMs + d });
    return id;
  }
  function cancelTimer(id) {
    timers.delete(id);
  }
  function advance(ms) {
    const target = nowMs + ms;
    while (true) {
      let earliest = null;
      for (const t of timers.values()) {
        if (t.due <= target && (!earliest || t.due < earliest.due || (t.due === earliest.due && t.id < earliest.id))) {
          earliest = t;
        }
      }
      if (!earliest) break;
      nowMs = earliest.due;
      if (earliest.interval) {
        earliest.due = nowMs + Math.max(1, earliest.delay);
      } else {
        timers.delete(earliest.id);
      }
      earliest.fn();
    }
    nowMs = target;
  }

  const swReadyPromise = Promise.resolve({
    active: {
      postMessage(msg) { swPostMessages.push(msg); },
    },
  });
  const serviceWorker = swSupported ? {
    controller: null,
    ready: swReadyPromise,
    register(swPath, regOpts) {
      swRegisterCalls.push({ swPath, regOpts });
      return Promise.resolve({ scope: regOpts?.scope || "/" });
    },
  } : undefined;

  const sandbox = {
    URL,
    URLSearchParams,
    Math,
    Number,
    String,
    Boolean,
    Object,
    Array,
    RegExp,
    Promise,
    JSON,
    Date: { now: () => 1700000000000 + nowMs },
    parseFloat,
    isFinite,
    encodeURIComponent,
    TextEncoder,
    Blob: class FakeBlob { constructor(parts, o) { this.parts = parts; this.type = o?.type; } },
    Response: class FakeResponse {
      constructor(body, o) {
        this.body = body;
        this.status = o?.status || 200;
        this.ok = this.status >= 200 && this.status < 300;
        const rawHdrs = o?.headers || {};
        const norm = new Map();
        for (const [k, v] of Object.entries(rawHdrs)) norm.set(String(k).toLowerCase(), String(v));
        this.headers = { get: (k) => (norm.has(String(k).toLowerCase()) ? norm.get(String(k).toLowerCase()) : null) };
      }
      text() { return Promise.resolve(String(this.body ?? "")); }
      json() { return Promise.resolve(JSON.parse(String(this.body ?? ""))); }
    },
    Event: class FakeEvent { constructor(type) { this.type = type; } },
    XMLHttpRequest: class FakeXhr {
      constructor() {
        this.readyState = 0;
        this.status = 0;
        this.statusText = "";
        this.responseText = "";
        this.response = "";
        this.responseType = "";
        this._listeners = new Map();
        this._method = "GET";
        this._url = "";
        this._async = true;
      }
      open(m, u, asyncFlag) {
        this._method = String(m || "GET").toUpperCase();
        this._url = String(u || "");
        this._async = asyncFlag !== false;
      }
      send(body) {
        upstreamXhrCalls.push({ method: this._method, url: this._url, async: this._async, body });
        this.readyState = 4;
        this.status = 400;
        this.statusText = "Upstream";
        this.responseText = "upstream";
        this.response = "upstream";
      }
      addEventListener(type, fn) {
        if (!this._listeners.has(type)) this._listeners.set(type, []);
        this._listeners.get(type).push(fn);
      }
      dispatchEvent(ev) {
        const type = ev && ev.type;
        for (const fn of (this._listeners.get(type) || []).slice()) fn.call(this, ev);
        const handler = this[`on${type}`];
        if (typeof handler === "function") handler.call(this, ev);
        return true;
      }
      getResponseHeader() { return null; }
      getAllResponseHeaders() { return ""; }
    },
    MutationObserver: FakeMutationObserver,
    performance: {
      now: () => nowMs,
      setResourceTimingBufferSize() {},
      getEntriesByType: () => [],
    },
    setTimeout: (fn, d) => scheduleTimer(fn, d, false),
    clearTimeout: cancelTimer,
    setInterval: (fn, d) => scheduleTimer(fn, d, true),
    clearInterval: cancelTimer,
    navigator: {
      language: navigatorLanguage,
      serviceWorker,
      sendBeacon: () => true,
    },
    location: {
      origin: "https://demo.apps.clawling.io",
      hostname: "demo.apps.clawling.io",
      pathname: "/",
      search,
      href: `https://demo.apps.clawling.io/${search}`,
    },
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => { store.set(String(k), String(v)); },
    },
    document: documentObj,
    innerWidth: 390,
    innerHeight: 844,
    devicePixelRatio: 3,
    fetch: (inp, init) => {
      const url = typeof inp === "string" ? inp : (inp && inp.url) || "";
      const method = String((init && init.method) || (inp && inp.method) || "GET").toUpperCase();
      upstreamFetchCalls.push({ url, method, body: init && init.body });
      return Promise.resolve({ ok: false, status: 404, headers: { get: () => "" }, text: () => Promise.resolve(""), json: () => Promise.resolve({}) });
    },
    getComputedStyle(el) {
      return {
        display: el?.style?.display || "flex",
        visibility: el?.style?.visibility || "visible",
        opacity: el?.style?.opacity || "1",
      };
    },
    addEventListener(type, fn, opt) {
      addListener(winListeners, type, fn, opt);
    },
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;

  vm.runInNewContext(scriptJs, sandbox, { timeout: 2000 });
  documentObj.readyState = "interactive";
  emit(docListeners, "DOMContentLoaded", {});

  return {
    sandbox,
    document: documentObj,
    body,
    preloader,
    swRegisterCalls,
    swPostMessages,
    upstreamFetchCalls,
    upstreamXhrCalls,
    advance,
    dispatchWindowLoad() {
      documentObj.readyState = "complete";
      emit(winListeners, "load", {});
    },
    mountLoader() {
      const existing = documentObj.getElementById("loader");
      if (existing) existing.remove();
      const loader = makeNode("dialog", "loader");
      loader.className = "splash-screen";
      body.appendChild(loader);
      notifyObservers();
      return loader;
    },
    hidePreloader() {
      preloader.style.display = "none";
      notifyObservers();
    },
  };
}

test("two-stage progressive boot hint: 0~3.9s silent, 4s line 1, 8s line 2 (0.82 alpha), migrates into late #loader, destroys permanently on ready, trilingual & zero banned words", () => {
  const { html, preStyleCss, telemetryJs } = extractBootTelemetryAssets();
  assert.ok(preStyleCss, "preloader style must exist");
  assert.ok(telemetryJs, "boot telemetry script must exist");
  assert.match(preStyleCss, /#nora-edge-boot-hint/);
  assert.match(preStyleCss, /pointer-events:\s*none/);
  assert.match(preStyleCss, /\.nora-edge-hint-l2\{color:rgba\(255,255,255,0\.82\)\}/);
  assert.ok(!preStyleCss.includes(".mes_text"), "preloader style must never touch .mes_text");
  assert.ok(!telemetryJs.includes(".mes_text"), "boot script must never touch .mes_text");
  assert.doesNotMatch(html, /全局|梯子|VPN|翻墙|科学上网/i, "accelerated HTML must never contain banned network wording");

  const cases = [
    {
      label: "zh-CN",
      search: "?lang=zh",
      navigatorLanguage: "zh-CN",
      line1: "首次进馆正在缓存界面组件，完成后下次打开即秒进…",
      line2: "酒馆位于海外云端，国内直连较慢时，建议开启魔法后刷新",
    },
    {
      label: "zh-TW",
      search: "?lang=zh-tw",
      navigatorLanguage: "zh-TW",
      line1: "首次進館正在快取介面組件，完成後下次打開即秒進…",
      line2: "酒館位於海外雲端，直連較慢時，建議開啟魔法或切換網路後重新整理",
    },
    {
      label: "en",
      search: "?lang=en",
      navigatorLanguage: "en-US",
      line1: "Caching tavern assets on first visit — subsequent opens will load in seconds…",
      line2: "Hosted on overseas cloud; if direct connection is slow, enable your proxy and refresh",
    },
  ];

  for (const tc of cases) {
    const env = runBootTelemetrySandbox(telemetryJs, {
      search: tc.search,
      navigatorLanguage: tc.navigatorLanguage,
    });

    // 0~3.9s: zero intrusion
    env.advance(3900);
    assert.equal(env.document.getElementById("nora-edge-boot-hint"), null, `${tc.label}: no hint before 4s`);

    // >=4s: line 1 appears inside #preloader
    env.advance(100);
    const hint4 = env.document.getElementById("nora-edge-boot-hint");
    assert.ok(hint4, `${tc.label}: #nora-edge-boot-hint must mount at 4s`);
    assert.equal(hint4.parentNode, env.preloader, `${tc.label}: hint initially mounts inside #preloader`);
    assert.equal(hint4.children.length, 1);
    assert.equal(hint4.children[0].textContent, tc.line1);

    // Late <dialog id="loader"> mount: single hint node migrates seamlessly into #loader
    env.advance(1500);
    const loader = env.mountLoader();
    const hintAfterLoader = env.document.getElementById("nora-edge-boot-hint");
    assert.equal(hintAfterLoader, hint4, `${tc.label}: must reuse single #nora-edge-boot-hint node`);
    assert.equal(hintAfterLoader.parentNode, loader, `${tc.label}: hint must migrate into late #loader`);
    assert.ok(!env.preloader.children.includes(hint4), `${tc.label}: hint must no longer stay under #preloader`);

    // 7.9s: line 2 still not mounted
    env.advance(2400);
    assert.equal(hintAfterLoader.children.length, 1, `${tc.label}: line 2 must not appear before 8s`);

    // >=8s: line 2 appends to the same hint node inside #loader
    env.advance(100);
    assert.equal(hintAfterLoader.children.length, 2);
    assert.equal(hintAfterLoader.children[0].textContent, tc.line1);
    assert.equal(hintAfterLoader.children[1].textContent, tc.line2);

    // Ready: hint completely removed from DOM and permanent flag prevents re-trigger on later #loader
    env.hidePreloader();
    assert.equal(env.document.getElementById("nora-edge-boot-hint"), null, `${tc.label}: hint must be destroyed on ready`);
    assert.equal(loader.children.length, 0);

    env.advance(20000);
    const gameplayLoader = env.mountLoader();
    env.advance(20000);
    assert.equal(env.document.getElementById("nora-edge-boot-hint"), null, `${tc.label}: later gameplay #loader must never re-show boot hint`);
    assert.equal(gameplayLoader.children.length, 0);
  }

  // Fast boot (<4s): ready cancels 4s/8s timers so hint never appears
  const fastEnv = runBootTelemetrySandbox(telemetryJs, { search: "?lang=zh" });
  fastEnv.advance(2000);
  fastEnv.hidePreloader();
  fastEnv.advance(20000);
  assert.equal(fastEnv.document.getElementById("nora-edge-boot-hint"), null, "fast boot must cancel boot hint timers permanently");

  // Early #loader (<4s): still silent at 3.9s, then mounts directly inside #loader at 4s
  const earlyLoaderEnv = runBootTelemetrySandbox(telemetryJs, { search: "?lang=zh" });
  earlyLoaderEnv.advance(2000);
  const earlyLoader = earlyLoaderEnv.mountLoader();
  earlyLoaderEnv.advance(1900);
  assert.equal(earlyLoaderEnv.document.getElementById("nora-edge-boot-hint"), null, "no hint at 3.9s even with #loader mounted");
  earlyLoaderEnv.advance(100);
  const hintDirect = earlyLoaderEnv.document.getElementById("nora-edge-boot-hint");
  assert.ok(hintDirect);
  assert.equal(hintDirect.parentNode, earlyLoader, "hint mounts directly inside existing #loader at 4s");
});

test("/lib.js edge precompressed cache: single-flight upstream gzip decode, must-revalidate strong ETag, 304, and passthrough on query/auth/error", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "st-edge-libcache-"));
  let libHits = 0;
  let libMode = "gzip200";
  const libSource = `/* webpack compiled lib.js */\nexport const libOk = true;\n${"// pad-lib\n".repeat(120)}`;
  const libGzip = zlib.gzipSync(Buffer.from(libSource, "utf8"));

  const upstream = http.createServer((req, res) => {
    if (req.url === "/lib.js" || req.url.startsWith("/lib.js?")) {
      libHits += 1;
      if (libMode === "error500") {
        res.writeHead(500, { "Content-Type": "text/plain" });
        res.end("upstream error");
        return;
      }
      if (libMode === "gzip200") {
        setTimeout(() => {
          res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8", "Content-Encoding": "gzip" });
          res.end(libGzip);
        }, 25);
        return;
      }
    }
    res.writeHead(200, { "Content-Type": "text/plain" });
    res.end(`upstream:${req.url}`);
  });
  await new Promise((r) => upstream.listen(0, "127.0.0.1", r));
  const upstreamPort = upstream.address().port;

  let edgeServer;
  let authServer;
  try {
    const { stRoot } = createFakeStTree(tmp, { version: "1.20.1" });
    const edge = createEdgeProxyServer({ stRoot, upstreamPort });
    edgeServer = edge.server;
    await new Promise((r) => edgeServer.listen(0, "127.0.0.1", r));
    const port = edgeServer.address().port;

    // 1. Non-200 passes through without poisoning cache
    libMode = "error500";
    const errRes = await httpRequest({ port, reqPath: "/lib.js" });
    assert.equal(errRes.status, 500);
    assert.equal(errRes.headers["x-nora-edge"], undefined);
    const hitsBeforeCache = libHits;

    // 2. Two concurrent GET /lib.js requests single-flight into 1 upstream fetch, decode gzip, and serve br + must-revalidate strong ETag
    libMode = "gzip200";
    const [r1, r2] = await Promise.all([
      httpRequest({ port, reqPath: "/lib.js", headers: { "Accept-Encoding": "br, gzip" } }),
      httpRequest({ port, reqPath: "/lib.js", headers: { "Accept-Encoding": "gzip" } }),
    ]);
    assert.equal(libHits, hitsBeforeCache + 1, "concurrent /lib.js misses must single-flight to 1 upstream fetch");
    assert.equal(r1.status, 200);
    assert.equal(r1.headers["x-nora-edge"], "lib-cache");
    assert.equal(r1.headers["cache-control"], "public, max-age=0, must-revalidate");
    assert.equal(r1.headers.vary, "Accept-Encoding");
    assert.equal(r1.headers["content-encoding"], "br");
    assert.ok(r1.headers.etag && !r1.headers.etag.startsWith("W/"), "must emit strong ETag");
    assert.equal(zlib.brotliDecompressSync(r1.body).toString("utf8"), libSource);

    assert.equal(r2.status, 200);
    assert.equal(r2.headers["x-nora-edge"], "lib-cache");
    assert.equal(r2.headers["content-encoding"], "gzip");
    assert.equal(r2.headers.etag, r1.headers.etag);
    assert.equal(zlib.gunzipSync(r2.body).toString("utf8"), libSource);

    // 3. HEAD & strong/weak/multi-value If-None-Match 304 + stale ETag 200 hit memory cache without calling upstream
    const headRes = await httpRequest({ port, method: "HEAD", reqPath: "/lib.js", headers: { "Accept-Encoding": "br" } });
    assert.equal(headRes.status, 200);
    assert.equal(headRes.headers["x-nora-edge"], "lib-cache");
    assert.equal(headRes.headers["cache-control"], "public, max-age=0, must-revalidate");
    assert.equal(headRes.body.length, 0);

    const res304 = await httpRequest({ port, reqPath: "/lib.js", headers: { "If-None-Match": r1.headers.etag } });
    assert.equal(res304.status, 304);
    assert.equal(res304.headers.etag, r1.headers.etag);
    assert.equal(res304.headers["cache-control"], "public, max-age=0, must-revalidate");

    const weak304 = await httpRequest({ port, reqPath: "/lib.js", headers: { "If-None-Match": `W/${r1.headers.etag}` } });
    assert.equal(weak304.status, 304);
    const multi304 = await httpRequest({
      port,
      reqPath: "/lib.js",
      headers: { "If-None-Match": `"1.19.1-lib-old", ${r1.headers.etag}` },
    });
    assert.equal(multi304.status, 304);
    const stale200 = await httpRequest({
      port,
      reqPath: "/lib.js",
      headers: { "If-None-Match": '"1.19.1-lib-old"', "Accept-Encoding": "br" },
    });
    assert.equal(stale200.status, 200);
    assert.equal(zlib.brotliDecompressSync(stale200.body).toString("utf8"), libSource);
    assert.equal(libHits, hitsBeforeCache + 1, "cached /lib.js and 304 must never re-hit upstream");

    // 4. Query string bypasses lib-cache and proxies to upstream
    const qRes = await httpRequest({ port, reqPath: "/lib.js?v=2" });
    assert.equal(qRes.status, 200);
    assert.equal(qRes.headers["x-nora-edge"], undefined);
    assert.equal(libHits, hitsBeforeCache + 2);

    // 5. Auth-enabled config bypasses lib-cache
    const authCfg = path.join(tmp, "auth.yaml");
    fs.writeFileSync(authCfg, "basicAuthMode: true\n");
    const authEdge = createEdgeProxyServer({ stRoot, upstreamPort, configPath: authCfg });
    authServer = authEdge.server;
    await new Promise((r) => authServer.listen(0, "127.0.0.1", r));
    const authRes = await httpRequest({ port: authServer.address().port, reqPath: "/lib.js" });
    assert.equal(authRes.status, 200);
    assert.equal(authRes.headers["x-nora-edge"], undefined);
    assert.equal(libHits, hitsBeforeCache + 3);
  } finally {
    if (authServer) await new Promise((r) => authServer.close(r));
    if (edgeServer) await new Promise((r) => edgeServer.close(r));
    await new Promise((r) => upstream.close(r));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("third-party extension non-manifest assets hit mtime-fingerprinted ext-cache + 304 + live refresh while manifest.json stays private, no-cache, must-revalidate", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "st-edge-extcache-"));
  const upstreamHits = [];
  const upstream = http.createServer((req, res) => {
    upstreamHits.push(req.url);
    if (req.url.endsWith("/manifest.json")) {
      res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "public, max-age=999" });
      res.end(JSON.stringify({ display_name: "Foo", js: "index.js" }));
      return;
    }
    res.writeHead(200, { "Content-Type": "text/plain" });
    res.end(`upstream:${req.url}`);
  });
  await new Promise((r) => upstream.listen(0, "127.0.0.1", r));
  const upstreamPort = upstream.address().port;

  let edgeServer;
  try {
    const { stRoot, publicRoot } = createFakeStTree(tmp, { version: "1.20.1" });
    const dataRoot = path.join(tmp, "data");
    const fooDir = path.join(dataRoot, "default-user", "extensions", "Foo");
    fs.mkdirSync(fooDir, { recursive: true });
    const fooJsPath = path.join(fooDir, "index.js");
    const v1Content = `export const version = "v1";\n${"// foo-ext-v1\n".repeat(80)}`;
    fs.writeFileSync(fooJsPath, v1Content);
    fs.writeFileSync(path.join(fooDir, "manifest.json"), JSON.stringify({ display_name: "Foo", js: "index.js" }));

    // Symlink escaping dataRoot must be rejected
    const outsideSecret = path.join(tmp, "outside-secret.js");
    fs.writeFileSync(outsideSecret, "export const secret = 'TOP-SECRET';\n");
    fs.symlinkSync(outsideSecret, path.join(fooDir, "escape.js"));

    // Guard edfef028: MAX_MODULE_PRELOADS stays 16
    const imports = [];
    for (let i = 0; i < 24; i += 1) {
      fs.writeFileSync(path.join(publicRoot, "scripts", `m${i}.js`), `export const m${i} = ${i};\n`);
      imports.push(`import './scripts/m${i}.js';`);
    }
    fs.writeFileSync(path.join(publicRoot, "script.js"), imports.join("\n"));
    assert.equal(scanModulePreloads(publicRoot, "script.js").length, 16, "MAX_MODULE_PRELOADS must remain 16");

    const edge = createEdgeProxyServer({ stRoot, upstreamPort, dataRoot });
    edgeServer = edge.server;
    await new Promise((r) => edgeServer.listen(0, "127.0.0.1", r));
    const port = edgeServer.address().port;

    // 1. First request to Foo/index.js hits ext-cache with br, strong ETag, and SWR Cache-Control
    const stat1 = fs.statSync(fooJsPath);
    const res1 = await httpRequest({
      port,
      reqPath: "/scripts/extensions/third-party/Foo/index.js",
      headers: { "Accept-Encoding": "br, gzip" },
    });
    assert.equal(res1.status, 200);
    assert.equal(res1.headers["x-nora-edge"], "ext-cache");
    assert.equal(res1.headers["cache-control"], "public, max-age=60, stale-while-revalidate=600");
    assert.equal(res1.headers.vary, "Accept-Encoding");
    assert.equal(res1.headers["content-encoding"], "br");
    assert.ok(res1.headers.etag && !res1.headers.etag.startsWith("W/"), "ext-cache must emit strong ETag");
    assert.ok(res1.headers.etag.includes("1.20.1"));
    assert.ok(res1.headers.etag.includes(String(stat1.size)));
    assert.ok(res1.headers.etag.includes(String(Math.trunc(stat1.mtimeMs))));
    assert.equal(zlib.brotliDecompressSync(res1.body).toString("utf8"), v1Content);
    assert.ok(!upstreamHits.includes("/scripts/extensions/third-party/Foo/index.js"));

    // 2. If-None-Match 304 when unchanged
    const res304 = await httpRequest({
      port,
      reqPath: "/scripts/extensions/third-party/Foo/index.js",
      headers: { "If-None-Match": res1.headers.etag },
    });
    assert.equal(res304.status, 304);
    assert.equal(res304.headers.etag, res1.headers.etag);

    // 3. Modifying file content & mtime immediately serves fresh body and new ETag
    const v2Content = `export const version = "v2-updated";\n${"// foo-ext-v2-changed\n".repeat(90)}`;
    fs.writeFileSync(fooJsPath, v2Content);
    const futureSec = Math.floor(Date.now() / 1000) + 10;
    fs.utimesSync(fooJsPath, futureSec, futureSec);

    const res2 = await httpRequest({
      port,
      reqPath: "/scripts/extensions/third-party/Foo/index.js",
      headers: { "Accept-Encoding": "gzip", "If-None-Match": res1.headers.etag },
    });
    assert.equal(res2.status, 200, "changed file must not return stale 304");
    assert.equal(res2.headers["x-nora-edge"], "ext-cache");
    assert.notEqual(res2.headers.etag, res1.headers.etag);
    assert.equal(zlib.gunzipSync(res2.body).toString("utf8"), v2Content);

    // 4. manifest.json MUST bypass ext-cache and strictly preserve private, no-cache, must-revalidate
    const mfRes = await httpRequest({ port, reqPath: "/scripts/extensions/third-party/Foo/manifest.json" });
    assert.equal(mfRes.status, 200);
    assert.equal(mfRes.headers["x-nora-edge"], undefined);
    assert.equal(mfRes.headers["cache-control"], "private, no-cache, must-revalidate");
    assert.ok(upstreamHits.includes("/scripts/extensions/third-party/Foo/manifest.json"));

    // 5. Symlink escape and path traversal must never leak outside files
    const escRes = await httpRequest({ port, reqPath: "/scripts/extensions/third-party/Foo/escape.js" });
    assert.ok(!escRes.body.toString("utf8").includes("TOP-SECRET"));
    assert.equal(escRes.headers["x-nora-edge"], undefined);

    const travRes = await httpRequest({ port, reqPath: "/scripts/extensions/third-party/Foo/../../../outside-secret.js" });
    assert.ok(!travRes.body.toString("utf8").includes("TOP-SECRET"));

    // 6. Missing file falls back cleanly to proxyHttp
    const missRes = await httpRequest({ port, reqPath: "/scripts/extensions/third-party/Foo/does-not-exist.js" });
    assert.equal(missRes.status, 200);
    assert.equal(missRes.headers["x-nora-edge"], undefined);
    assert.equal(missRes.body.toString("utf8"), "upstream:/scripts/extensions/third-party/Foo/does-not-exist.js");
  } finally {
    if (edgeServer) await new Promise((r) => edgeServer.close(r));
    await new Promise((r) => upstream.close(r));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("SW registration at load+300ms sends zero SEED_STATIC, SEED_STATIC fires strictly 2000ms after #preloader hides, and seedStaticCache skips already-cached entries", async () => {
  const { telemetryJs, swJs, bundle } = extractBootTelemetryAssets();
  assert.ok(telemetryJs && swJs);

  const flushMicrotasks = async () => {
    for (let i = 0; i < 6; i += 1) await Promise.resolve();
  };

  // Case A: window load fires while #preloader is still visible -> registers SW at +300ms WITHOUT sending SEED_STATIC;
  // SEED_STATIC fires ONLY 2000ms after #preloader hides (done === true).
  const envA = runBootTelemetrySandbox(telemetryJs, { search: "?lang=zh" });
  envA.dispatchWindowLoad();
  envA.advance(299);
  assert.equal(envA.swRegisterCalls.length, 0, "SW should wait 300ms after window load");
  envA.advance(1);
  await flushMicrotasks();
  assert.equal(envA.swRegisterCalls.length, 1, "SW must register 300ms after window load even before preloader hides");
  assert.equal(envA.swRegisterCalls[0].swPath, "/nora-edge-sw.js");
  assert.equal(envA.swPostMessages.length, 0, "window.load+300ms must NEVER send SEED_STATIC while #preloader is visible");

  // Even after waiting 6s while #preloader is still visible, ZERO SEED_STATIC messages are posted
  envA.advance(6000);
  await flushMicrotasks();
  assert.equal(envA.swPostMessages.length, 0, "SEED_STATIC must stay deferred until #preloader hides");

  // Hide preloader -> done === true: still 0 at +1999ms, fires exactly once at +2000ms
  envA.hidePreloader();
  envA.advance(1999);
  await flushMicrotasks();
  assert.equal(envA.swRegisterCalls.length, 1, "registerStaticSw must be strictly idempotent across load + ready");
  assert.equal(envA.swPostMessages.length, 0, "SEED_STATIC must wait full 2000ms after #preloader hides");

  envA.advance(1);
  await flushMicrotasks();
  assert.equal(envA.swPostMessages.length, 1, "SEED_STATIC must fire at done + 2000ms");
  assert.equal(envA.swPostMessages[0]?.type, "SEED_STATIC");

  envA.advance(5000);
  await flushMicrotasks();
  assert.equal(envA.swPostMessages.length, 1, "SEED_STATIC must be sent only once");

  // Case B: ready fires BEFORE window load -> registers once and sends SEED_STATIC at done + 2000ms; subsequent load is a no-op
  const envB = runBootTelemetrySandbox(telemetryJs, { search: "?lang=zh" });
  envB.hidePreloader();
  envB.advance(1500);
  await flushMicrotasks();
  assert.equal(envB.swRegisterCalls.length, 1, "ready path must still register SW if load has not fired");
  assert.equal(envB.swPostMessages.length, 0, "SEED_STATIC must not fire before done + 2000ms");
  envB.advance(500);
  await flushMicrotasks();
  assert.equal(envB.swPostMessages.length, 1, "SEED_STATIC must fire at done + 2000ms");
  envB.dispatchWindowLoad();
  envB.advance(3000);
  await flushMicrotasks();
  assert.equal(envB.swRegisterCalls.length, 1, "subsequent window load must not re-register SW");
  assert.equal(envB.swPostMessages.length, 1, "subsequent window load must not re-send SEED_STATIC");

  // Case C: SW seedStaticCache skips BOTH already-cached sw-seed entries AND already-cached '/lib.js'
  async function runSwSeed({ preCachedLib, preCachedScript = false }) {
    const store = new Map();
    const putKeys = [];
    if (preCachedLib) {
      store.set("/lib.js", { ok: true, status: 200, cached: true });
    }
    if (preCachedScript) {
      store.set("/script.js", { ok: true, status: 200, cached: true, original: true });
    }
    const fetchedUrls = [];
    const listeners = new Map();
    const waitPromises = [];
    const mockCache = {
      async match(key) { return store.has(key) ? store.get(key) : undefined; },
      async put(key, val) { putKeys.push(key); store.set(key, val); },
    };
    const swSandbox = {
      URL,
      Object,
      Promise,
      Response: class FakeSwResponse { constructor(body, o) { this.body = body; this.status = o?.status || 200; this.ok = this.status >= 200 && this.status < 300; } },
      caches: {
        open: async () => mockCache,
        keys: async () => [],
        delete: async () => true,
      },
      fetch: async (url) => {
        fetchedUrls.push(String(url));
        if (String(url) === bundle.swSeedPath) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              entries: {
                "/script.js": { ct: "application/javascript", body: "console.log('seeded');" },
                "/scripts/utils.js": { ct: "application/javascript", body: "export const ok = true;" },
              },
            }),
          };
        }
        return { ok: true, status: 200 };
      },
      self: {
        location: { origin: "https://demo.apps.clawling.io" },
        skipWaiting() {},
        clients: { claim: async () => {} },
        addEventListener(type, fn) { listeners.set(type, fn); },
      },
    };
    vm.runInNewContext(swJs, swSandbox, { timeout: 2000 });
    const onMessage = listeners.get("message");
    assert.equal(typeof onMessage, "function");
    onMessage({
      data: { type: "SEED_STATIC" },
      waitUntil(p) { waitPromises.push(p); },
    });
    await Promise.all(waitPromises);
    return { fetchedUrls, store, putKeys };
  }

  const preHit = await runSwSeed({ preCachedLib: true, preCachedScript: true });
  assert.ok(preHit.fetchedUrls.includes(bundle.swSeedPath));
  assert.ok(!preHit.fetchedUrls.includes("/lib.js"), "seedStaticCache must skip duplicate fetch('/lib.js') when already cached");
  assert.ok(!preHit.putKeys.includes("/script.js"), "seedStaticCache must skip putting entries already cached during initial boot");
  assert.equal(preHit.store.get("/script.js").original, true, "existing cached /script.js must be preserved");
  assert.ok(preHit.putKeys.includes("/scripts/utils.js"), "seedStaticCache must still seed uncached entries");
  assert.ok(preHit.store.has("/__nora_edge/sw-seeded"));

  const coldMiss = await runSwSeed({ preCachedLib: false, preCachedScript: false });
  assert.ok(coldMiss.fetchedUrls.includes("/lib.js"), "seedStaticCache must fetch '/lib.js' when not yet cached");
  assert.ok(coldMiss.putKeys.includes("/script.js"));
  assert.ok(coldMiss.store.has("/lib.js"));
});

test("US-001 startup background /lib.js prewarm populates RAM cache and silently degrades on failure", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "st-edge-prewarm-lib-"));
  let libHits = 0;
  let shouldFail = true;
  const libBody = `/* compiled lib.js */\nexport const ready = true;\n${"// lib-prewarm\n".repeat(120)}`;
  const upstream = http.createServer((req, res) => {
    if (req.url === "/lib.js") {
      libHits += 1;
      if (shouldFail) {
        res.writeHead(503, { "Content-Type": "text/plain" });
        res.end("warming");
        return;
      }
      res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8" });
      res.end(libBody);
      return;
    }
    res.writeHead(200, { "Content-Type": "text/plain" });
    res.end("ok");
  });
  await new Promise((r) => upstream.listen(0, "127.0.0.1", r));
  const upstreamPort = upstream.address().port;

  let edgeServer;
  try {
    const { stRoot } = createFakeStTree(tmp, { version: "1.20.1" });
    const edge = createEdgeProxyServer({ stRoot, upstreamPort, telemetry: false });
    assert.equal(typeof edge.prewarmLibJs, "function", "createEdgeProxyServer must expose prewarmLibJs()");
    edgeServer = edge.server;
    await new Promise((r) => edgeServer.listen(0, "127.0.0.1", r));
    const edgePort = edgeServer.address().port;

    // 1. Failed prewarm degrades silently (returns null) without throwing or poisoning cache
    const failedRes = await edge.prewarmLibJs();
    assert.equal(failedRes, null);
    assert.equal(libHits, 1);

    // 2. Successful prewarm caches /lib.js in memory BEFORE any browser hits GET /lib.js
    shouldFail = false;
    const warmEntry = await edge.prewarmLibJs();
    assert.ok(warmEntry && warmEntry.etag, "prewarmLibJs must return cached lib entry on 200");
    assert.equal(libHits, 2);

    // 3. First client GET /lib.js hits RAM cache directly with zero extra upstream requests
    const clientRes = await httpRequest({ port: edgePort, reqPath: "/lib.js", headers: { "Accept-Encoding": "br" } });
    assert.equal(clientRes.status, 200);
    assert.equal(clientRes.headers["x-nora-edge"], "lib-cache");
    assert.equal(clientRes.headers["content-encoding"], "br");
    assert.equal(zlib.brotliDecompressSync(clientRes.body).toString("utf8"), libBody);
    assert.equal(libHits, 2, "client request after prewarm must not hit upstream again");

    // 4. End-to-end CLI startup: after waitForUpstreamReady(), proxy prewarms /lib.js automatically before any client connects
    const cliRoot = path.join(tmp, "cli-st");
    const { stRoot: cliStRoot } = createFakeStTree(cliRoot, { version: "1.20.1" });
    const hitsFile = path.join(tmp, "cli-lib-hits.txt");
    fs.writeFileSync(
      path.join(cliStRoot, "server.js"),
      [
        "const fs = require('node:fs');",
        "const http = require('node:http');",
        "const args = process.argv.slice(2);",
        "const port = Number(args[args.indexOf('--port') + 1]);",
        `const hitsFile = ${JSON.stringify(hitsFile)};`,
        "const body = '/* cli-lib */\\n' + 'x'.repeat(2048);",
        "const srv = http.createServer((req, res) => {",
        "  if (req.url === '/version') { res.writeHead(200); res.end('1.20.1'); return; }",
        "  if (req.url === '/lib.js') { fs.appendFileSync(hitsFile, '1\\n'); res.writeHead(200, { 'Content-Type': 'application/javascript' }); res.end(body); return; }",
        "  res.writeHead(200); res.end('ok');",
        "});",
        "srv.listen(port, '127.0.0.1');",
        "process.on('SIGTERM', () => srv.close(() => process.exit(0)));",
      ].join("\n"),
    );
    const pickFreePort = () => new Promise((resolve, reject) => {
      const s = net.createServer();
      s.listen(0, "127.0.0.1", () => {
        const p = s.address().port;
        s.close(() => resolve(p));
      });
      s.on("error", reject);
    });
    const proxyScript = fileURLToPath(new URL("../../deployment/runtime/st-edge-proxy.mjs", import.meta.url));
    const stopProc = async (child) => {
      if (!child || child.exitCode !== null || child.signalCode !== null) return;
      const exitPromise = new Promise((resolve) => child.once("exit", resolve));
      try { child.kill("SIGTERM"); } catch {}
      const killTimer = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) {
          try { child.kill("SIGKILL"); } catch {}
        }
      }, 2000);
      killTimer.unref();
      await exitPromise;
      clearTimeout(killTimer);
    };

    let lastStderr = "";
    let cliSucceeded = false;
    for (let attempt = 0; attempt < 2 && !cliSucceeded; attempt += 1) {
      if (fs.existsSync(hitsFile)) fs.rmSync(hitsFile, { force: true });
      const cliPort = await pickFreePort();
      let stderrBuf = "";
      const proc = spawn(
        process.execPath,
        [proxyScript, "--st-entry", path.join(cliStRoot, "server.js"), "--port", String(cliPort)],
        { env: { ...process.env, NORA_TELEMETRY: "0", NORA_SKIP_DEFAULT_ST_API: "1" }, stdio: ["ignore", "pipe", "pipe"] },
      );
      proc.stderr?.on("data", (chunk) => { stderrBuf += chunk.toString("utf8"); });
      try {
        const deadline = Date.now() + 8000;
        while (Date.now() < deadline && !fs.existsSync(hitsFile)) {
          if (proc.exitCode !== null || proc.signalCode !== null) break;
          await new Promise((r) => setTimeout(r, 40));
        }
        if (!fs.existsSync(hitsFile) && proc.exitCode !== null && /EADDRINUSE/.test(stderrBuf) && attempt === 0) {
          lastStderr = stderrBuf;
          continue;
        }
        lastStderr = stderrBuf;
        assert.equal(
          fs.existsSync(hitsFile),
          true,
          `CLI startup must prewarm /lib.js in background after waitForUpstreamReady() (exitCode=${proc.exitCode}, stderr=${stderrBuf.trim()})`,
        );
        const firstHit = await httpRequest({ port: cliPort, reqPath: "/lib.js", headers: { "Accept-Encoding": "br" } });
        assert.equal(firstHit.status, 200);
        assert.equal(firstHit.headers["x-nora-edge"], "lib-cache");
        const totalUpstreamLibHits = fs.readFileSync(hitsFile, "utf8").trim().split("\n").filter(Boolean).length;
        assert.equal(totalUpstreamLibHits, 1, "first browser /lib.js request should be served from startup prewarm cache");
        cliSucceeded = true;
      } finally {
        await stopProc(proc);
      }
    }
    assert.equal(cliSucceeded, true, `CLI startup prewarm failed after retry: ${lastStderr}`);
  } finally {
    edgeServer?.closeAllConnections?.();
    if (edgeServer) await new Promise((r) => edgeServer.close(r));
    upstream.closeAllConnections?.();
    await new Promise((r) => upstream.close(r));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Stage 1.1 passive reload pill: /__nora_edge/rev endpoint, Set-Cookie nora_mcp_rev, zero-polling cookieless iframe anchor, visibilitychange/focus pill & authEnabled passthrough", async () => {
  const { assertSafeReleasePath } = await import("../../tooling/release/release-source.mjs");
  assert.throws(() => assertSafeReleasePath("tavern-state/logs/mcp-reload-rev.json"), /forbidden in a release/i);
  assert.throws(() => assertSafeReleasePath("ops/mcp-reload-rev.json"), /forbidden in a release/i);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "st-edge-reload-pill-"));
  const upstreamHits = [];
  const upstream = http.createServer((req, res) => {
    upstreamHits.push(req.url);
    res.writeHead(200, { "Content-Type": "text/plain" });
    res.end(`upstream:${req.url}`);
  });
  await new Promise((r) => upstream.listen(0, "127.0.0.1", r));
  const upstreamPort = upstream.address().port;

  let edgeServer;
  let authEdgeServer;
  try {
    const stateRoot = path.join(tmp, "state");
    const runtimeDir = path.join(stateRoot, "vanilla-st-runtime");
    const logsDir = path.join(stateRoot, "logs");
    const stDir = path.join(tmp, "st");
    fs.mkdirSync(runtimeDir, { recursive: true });
    fs.mkdirSync(logsDir, { recursive: true });
    fs.mkdirSync(stDir, { recursive: true });
    const { stRoot } = createFakeStTree(stDir, { version: "1.20.1" });
    const configPath = path.join(runtimeDir, "config.yaml");
    fs.writeFileSync(configPath, "basicAuthMode: false\nenableUserAccounts: false\n");
    const revFile = path.join(logsDir, "mcp-reload-rev.json");

    const edge = createEdgeProxyServer({ stRoot, upstreamPort, configPath, telemetry: false });
    edgeServer = edge.server;
    await new Promise((r) => edgeServer.listen(0, "127.0.0.1", r));
    const port = edgeServer.address().port;

    // 1. Missing rev file -> { rev: 0 } with Cache-Control: no-store
    const r0 = await httpRequest({ port, reqPath: "/__nora_edge/rev" });
    assert.equal(r0.status, 200);
    assert.equal(r0.headers["cache-control"], "no-store");
    assert.deepEqual(JSON.parse(r0.body.toString("utf8")), { rev: 0 });

    const r0Head = await httpRequest({ port, method: "HEAD", reqPath: "/__nora_edge/rev" });
    assert.equal(r0Head.status, 200);
    assert.equal(r0Head.headers["cache-control"], "no-store");
    assert.equal(r0Head.body.length, 0);

    // 2. Valid rev file -> exact rev and root HTML Set-Cookie carries both nora_st_ver & nora_mcp_rev
    fs.writeFileSync(revFile, JSON.stringify({ schema: "nora-mcp-reload-rev/1", rev: 1700000123, updatedAt: "2026-01-01T00:00:00Z", tool: "st.preset.save" }));
    const r1 = await httpRequest({ port, reqPath: "/__nora_edge/rev" });
    assert.equal(r1.status, 200);
    assert.deepEqual(JSON.parse(r1.body.toString("utf8")), { rev: 1700000123 });

    const rootRes = await httpRequest({ port, reqPath: "/" });
    assert.equal(rootRes.status, 200);
    const setCookies = Array.isArray(rootRes.headers["set-cookie"])
      ? rootRes.headers["set-cookie"]
      : [String(rootRes.headers["set-cookie"] || "")];
    assert.ok(setCookies.some((c) => /nora_st_ver=1\.20\.1/.test(c)), `expected nora_st_ver cookie, got ${JSON.stringify(setCookies)}`);
    assert.ok(setCookies.some((c) => /nora_mcp_rev=1700000123/.test(c)), `expected nora_mcp_rev cookie, got ${JSON.stringify(setCookies)}`);

    const html = rootRes.body.toString("utf8");
    const noticeMatch = html.match(/<script id="nora-edge-reload-notice">([\s\S]*?)<\/script>/);
    assert.ok(noticeMatch, "root HTML must inject <script id=\"nora-edge-reload-notice\">");
    const noticeJs = noticeMatch[1];

    // Hard redlines: zero polling, zero SSE, zero /api/settings/save interception
    assert.doesNotMatch(noticeJs, /\bsetInterval\b/, "reload notice must not use setInterval polling");
    assert.doesNotMatch(noticeJs, /\bEventSource\b/, "reload notice must not open SSE");
    assert.doesNotMatch(noticeJs, /\/api\/settings\/save/, "reload notice must not intercept /api/settings/save");

    // SW must never cache /__nora_edge/rev
    const swRes = await httpRequest({ port, reqPath: "/nora-edge-sw.js" });
    const swText = swRes.body.toString("utf8");
    assert.ok(swText.includes("/__nora_edge/rev") && swText.includes("return false"), "SW must explicitly exclude /__nora_edge/rev");

    // 3. Corrupt or symlink rev file safely returns { rev: 0 }
    fs.writeFileSync(revFile, "{corrupt json");
    const rCorrupt = await httpRequest({ port, reqPath: "/__nora_edge/rev" });
    assert.deepEqual(JSON.parse(rCorrupt.body.toString("utf8")), { rev: 0 });

    const outside = path.join(tmp, "outside-rev.json");
    fs.writeFileSync(outside, JSON.stringify({ rev: 99999999 }));
    fs.rmSync(revFile);
    fs.symlinkSync(outside, revFile);
    const rSymlink = await httpRequest({ port, reqPath: "/__nora_edge/rev" });
    assert.deepEqual(JSON.parse(rSymlink.body.toString("utf8")), { rev: 0 });

    // 4. Sandbox verification of cookieless cross-site iframe, throttling, dismiss, re-show, and manual reload
    function createReloadSandbox({ cookie = "", initialServerRev = 100 }) {
      let nowMs = 10_000;
      let serverRev = initialServerRev;
      let reloadCalls = 0;
      let fetchCalls = 0;
      const winListeners = new Map();
      const docListeners = new Map();
      const elementsById = new Map();
      const makeEl = (tag) => {
        const el = {
          tagName: tag.toUpperCase(),
          id: "",
          className: "",
          textContent: "",
          style: {},
          children: [],
          parentNode: null,
          listeners: new Map(),
          setAttribute(k, v) { if (k === "id") { this.id = v; elementsById.set(v, this); } this[k] = v; },
          addEventListener(type, fn) {
            if (!this.listeners.has(type)) this.listeners.set(type, []);
            this.listeners.get(type).push(fn);
          },
          appendChild(child) {
            child.parentNode = this;
            this.children.push(child);
            if (child.id) elementsById.set(child.id, child);
            return child;
          },
          removeChild(child) {
            this.children = this.children.filter((c) => c !== child);
            child.parentNode = null;
            if (child.id) elementsById.delete(child.id);
          },
          remove() { if (this.parentNode) this.parentNode.removeChild(this); },
          querySelector(sel) {
            const match = (node) => {
              if (sel.startsWith(".") && String(node.className || "").split(/\s+/).includes(sel.slice(1))) return node;
              if (sel.startsWith("#") && node.id === sel.slice(1)) return node;
              for (const c of node.children || []) {
                const found = match(c);
                if (found) return found;
              }
              return null;
            };
            return match(this);
          },
          click() { for (const fn of this.listeners.get("click") || []) fn({ preventDefault() {}, stopPropagation() {} }); },
        };
        return el;
      };
      const docEl = makeEl("html");
      const body = makeEl("body");
      docEl.appendChild(body);
      const topBar = makeEl("div");
      topBar.id = "top-bar";
      topBar.getBoundingClientRect = () => ({ bottom: 42, height: 42 });
      body.appendChild(topBar);

      const sandbox = {
        Date: { now: () => nowMs },
        Math,
        Number,
        String,
        Boolean,
        Object,
        Promise,
        URLSearchParams,
        navigator: { language: "zh-CN" },
        localStorage: { getItem: () => null },
        location: { search: "", reload: () => { reloadCalls += 1; } },
        fetch: async (url) => {
          fetchCalls += 1;
          assert.equal(url, "/__nora_edge/rev");
          return { ok: true, status: 200, json: async () => ({ rev: serverRev }) };
        },
        document: {
          cookie,
          visibilityState: "visible",
          readyState: "complete",
          body,
          documentElement: docEl,
          createElement: (tag) => makeEl(tag),
          getElementById: (id) => elementsById.get(id) || null,
          addEventListener(type, fn) {
            if (!docListeners.has(type)) docListeners.set(type, []);
            docListeners.get(type).push(fn);
          },
        },
        window: null,
      };
      sandbox.window = {
        addEventListener(type, fn) {
          if (!winListeners.has(type)) winListeners.set(type, []);
          winListeners.get(type).push(fn);
        },
        location: sandbox.location,
        fetch: sandbox.fetch,
      };
      vm.runInNewContext(noticeJs, sandbox, { timeout: 2000 });
      const flush = async () => {
        for (let i = 0; i < 6; i += 1) await Promise.resolve();
      };
      return {
        setServerRev(v) { serverRev = v; },
        advance(ms) { nowMs += ms; },
        getReloadCalls: () => reloadCalls,
        getFetchCalls: () => fetchCalls,
        getPill: () => elementsById.get("nora-edge-reload-pill") || null,
        async triggerFocus() {
          for (const fn of winListeners.get("focus") || []) fn();
          await flush();
        },
        async triggerVisible() {
          sandbox.document.visibilityState = "visible";
          for (const fn of docListeners.get("visibilitychange") || []) fn();
          await flush();
        },
        async triggerPointerEnter(ev = { pointerType: "mouse" }) {
          for (const fn of docEl.listeners.get("pointerenter") || []) fn(ev);
          await flush();
        },
        async triggerPointerDown(ev = { pointerType: "touch" }) {
          for (const fn of docListeners.get("pointerdown") || []) fn(ev);
          await flush();
        },
        flush,
      };
    }

    // 4a. Cookieless cross-site iframe: initial silent check anchors baselineRev=500 with ZERO pill
    const iframeEnv = createReloadSandbox({ cookie: "", initialServerRev: 500 });
    await iframeEnv.flush();
    assert.equal(iframeEnv.getPill(), null, "cookieless iframe fresh open must anchor baselineRev silently without showing pill");
    assert.equal(iframeEnv.getReloadCalls(), 0);

    // Same rev on focus -> still no pill
    iframeEnv.advance(2000);
    await iframeEnv.triggerFocus();
    assert.equal(iframeEnv.getPill(), null, "read-only / unchanged rev must not show pill");

    // Write advances rev to 501 -> throttled within 1500ms, triggers after 1500ms
    iframeEnv.setServerRev(501);
    const beforeThrottleFetches = iframeEnv.getFetchCalls();
    iframeEnv.advance(500);
    await iframeEnv.triggerFocus();
    assert.equal(iframeEnv.getFetchCalls(), beforeThrottleFetches, "checks within 1500ms must be throttled");

    iframeEnv.advance(1500);
    await iframeEnv.triggerVisible();
    const pill = iframeEnv.getPill();
    assert.ok(pill, "visibilitychange after rev advance must render #nora-edge-reload-pill");
    assert.equal(iframeEnv.getReloadCalls(), 0, "must never auto-reload");

    // Clicking dismiss (×) hides pill and suppresses same rev=501
    const closeBtn = pill.querySelector(".nora-edge-reload-close");
    assert.ok(closeBtn, "pill must contain dismiss close button");
    closeBtn.click();
    assert.equal(iframeEnv.getPill(), null, "dismissing pill must remove it");

    iframeEnv.advance(2000);
    await iframeEnv.triggerFocus();
    assert.equal(iframeEnv.getPill(), null, "dismissed rev=501 must not re-appear");

    // New write advances rev to 502 -> pill re-appears, clicking reload triggers location.reload()
    iframeEnv.setServerRev(502);
    iframeEnv.advance(2000);
    await iframeEnv.triggerFocus();
    const pill2 = iframeEnv.getPill();
    assert.ok(pill2, "newer rev=502 after dismiss must re-show pill");
    const reloadBtn = pill2.querySelector(".nora-edge-reload-btn");
    assert.ok(reloadBtn, "pill must contain reload action button");
    reloadBtn.click();
    assert.equal(iframeEnv.getReloadCalls(), 1, "clicking reload button must invoke location.reload()");

    // 4b. US-005: Desktop dual-screen pointerenter (non-touch) & split-screen >=8s idle pointerdown (zero polling)
    assert.doesNotMatch(noticeJs, /\bsetTimeout\b/, "reload notice must not use setTimeout polling");
    const splitEnv = createReloadSandbox({ cookie: "nora_mcp_rev=600", initialServerRev: 600 });
    await splitEnv.flush();
    assert.equal(splitEnv.getFetchCalls(), 0, "cookie-anchored fresh tab starts with 0 rev fetches");

    // Touch pointerenter is ignored
    splitEnv.setServerRev(601);
    splitEnv.advance(2000);
    await splitEnv.triggerPointerEnter({ pointerType: "touch" });
    assert.equal(splitEnv.getFetchCalls(), 0, "pointerenter with pointerType=touch must not trigger checkRev");
    assert.equal(splitEnv.getPill(), null);

    // Desktop mouse pointerenter immediately checks rev and shows pill
    await splitEnv.triggerPointerEnter({ pointerType: "mouse" });
    assert.equal(splitEnv.getFetchCalls(), 1, "desktop mouse pointerenter must trigger checkRev");
    const desktopPill = splitEnv.getPill();
    assert.ok(desktopPill, "desktop mouse pointerenter after rev advance must show #nora-edge-reload-pill");
    desktopPill.querySelector(".nora-edge-reload-close").click();
    assert.equal(splitEnv.getPill(), null);

    // Continuous mobile/tablet taps every 2s (<8000ms) trigger 0 extra rev fetches
    splitEnv.setServerRev(602);
    const fetchesBeforeTaps = splitEnv.getFetchCalls();
    for (let i = 0; i < 10; i += 1) {
      splitEnv.advance(2000);
      await splitEnv.triggerPointerDown({ pointerType: "touch" });
    }
    assert.equal(splitEnv.getFetchCalls(), fetchesBeforeTaps, "continuous <8s pointerdown taps must trigger 0 fetches");
    assert.equal(splitEnv.getPill(), null);

    // Idle for 8000ms -> still 0 fetches while idle; first pointerdown after >=8s triggers 1 fetch and shows pill
    splitEnv.advance(8000);
    assert.equal(splitEnv.getFetchCalls(), fetchesBeforeTaps, "idle period must trigger 0 fetches (zero polling)");
    await splitEnv.triggerPointerDown({ pointerType: "touch" });
    assert.equal(splitEnv.getFetchCalls(), fetchesBeforeTaps + 1, "first pointerdown after >=8s idle must trigger checkRev");
    assert.ok(splitEnv.getPill(), "split-screen >=8s idle pointerdown after rev advance must render #nora-edge-reload-pill");

    // 5. authEnabled: true must passthrough root HTML and /__nora_edge/rev unmodified
    const authConfigPath = path.join(runtimeDir, "auth-config.yaml");
    fs.writeFileSync(authConfigPath, "basicAuthMode: true\n");
    const authEdge = createEdgeProxyServer({ stRoot, upstreamPort, configPath: authConfigPath, telemetry: false });
    authEdgeServer = authEdge.server;
    await new Promise((r) => authEdgeServer.listen(0, "127.0.0.1", r));
    const authPort = authEdgeServer.address().port;
    const authRevRes = await httpRequest({ port: authPort, reqPath: "/__nora_edge/rev" });
    assert.equal(authRevRes.body.toString("utf8"), "upstream:/__nora_edge/rev");
    const authRootRes = await httpRequest({ port: authPort, reqPath: "/" });
    assert.equal(authRootRes.body.toString("utf8"), "upstream:/");
  } finally {
    if (edgeServer) await new Promise((r) => edgeServer.close(r));
    if (authEdgeServer) await new Promise((r) => authEdgeServer.close(r));
    await new Promise((r) => upstream.close(r));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("US-003 Scene 3.3: /__nora_edge/generation-activity tracks live/recent streams with zero content and blocks forwarded headers (404)", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "st-edge-gen-activity-"));
  let releaseStream = null;
  let chunkWritten = null;
  let onUpstreamStreamClose = null;
  let onUpstreamHeadersHoldArrived = null;
  let onUpstreamHeadersHoldClose = null;
  const upstreamPaths = [];

  const upstream = http.createServer((req, res) => {
    upstreamPaths.push(req.url);
    if (req.url === "/api/backends/chat-completions/generate" && req.headers["x-test-mode"] === "stream-hold") {
      res.on("close", () => {
        if (onUpstreamStreamClose) {
          const cb = onUpstreamStreamClose;
          onUpstreamStreamClose = null;
          cb();
        }
      });
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write("data: {\"secret_story\":\"MUST_NOT_APPEAR\"}\n\n");
      if (chunkWritten) chunkWritten();
      releaseStream = () => {
        res.write("data: [DONE]\n\n");
        res.end();
      };
      return;
    }
    if (req.url === "/api/backends/chat-completions/generate" && req.headers["x-test-mode"] === "headers-hold") {
      res.on("close", () => {
        if (onUpstreamHeadersHoldClose) {
          const cb = onUpstreamHeadersHoldClose;
          onUpstreamHeadersHoldClose = null;
          cb();
        }
      });
      if (onUpstreamHeadersHoldArrived) {
        const cb = onUpstreamHeadersHoldArrived;
        onUpstreamHeadersHoldArrived = null;
        cb();
      }
      return;
    }
    if (req.url === "/api/backends/chat-completions/generate" && req.headers["x-test-mode"] === "error-500") {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "upstream fail" }));
      return;
    }
    if (req.url === "/api/backends/text-completions/generate") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    res.writeHead(200, { "Content-Type": "text/plain" });
    res.end(`upstream:${req.url}`);
  });

  let edgeServer;
  try {
    const { stRoot } = createFakeStTree(tmp);
    await new Promise((r) => upstream.listen(0, "127.0.0.1", r));
    const upstreamPort = upstream.address().port;

    const edge = createEdgeProxyServer({ stRoot, upstreamPort, telemetry: false });
    edgeServer = edge.server;
    await new Promise((r) => edgeServer.listen(0, "127.0.0.1", r));
    const edgePort = edgeServer.address().port;

    // 1. Initial direct loopback GET & HEAD return 200 no-store with empty active/recent
    const initRes = await httpRequest({ port: edgePort, reqPath: "/__nora_edge/generation-activity" });
    assert.equal(initRes.status, 200);
    assert.equal(initRes.headers["cache-control"], "no-store");
    const initData = JSON.parse(initRes.body.toString("utf8"));
    assert.equal(initData.activeCount, 0);
    assert.deepEqual(initData.active, []);
    assert.deepEqual(initData.recent, []);

    const headRes = await httpRequest({ port: edgePort, method: "HEAD", reqPath: "/__nora_edge/generation-activity" });
    assert.equal(headRes.status, 200);
    assert.equal(headRes.headers["cache-control"], "no-store");
    assert.equal(headRes.body.length, 0);

    // 2. Forwarding headers (tunnel simulation) & non-GET/HEAD MUST return 404 without hitting upstream
    for (const badHeaders of [
      { "X-Forwarded-For": "203.0.113.10" },
      { "X-Real-IP": "203.0.113.10" },
      { Forwarded: "for=203.0.113.10" },
    ]) {
      const blocked = await httpRequest({
        port: edgePort,
        reqPath: "/__nora_edge/generation-activity",
        headers: badHeaders,
      });
      assert.equal(blocked.status, 404, `Expected 404 for headers ${JSON.stringify(badHeaders)}`);
    }
    const postBlocked = await httpRequest({
      port: edgePort,
      method: "POST",
      reqPath: "/__nora_edge/generation-activity",
      body: "{}",
    });
    assert.equal(postBlocked.status, 404);
    assert.equal(upstreamPaths.includes("/__nora_edge/generation-activity"), false);

    // 3. In-flight streaming request reports state="streaming", ttfbMs, bytesReceived, lastChunkAgoMs, zero body leakage
    const firstChunkSeen = new Promise((resolve) => { chunkWritten = resolve; });
    const streamReqPromise = new Promise((resolve, reject) => {
      const req = http.request(
        {
          hostname: "127.0.0.1",
          port: edgePort,
          method: "POST",
          path: "/api/backends/chat-completions/generate",
          headers: {
            "Content-Type": "application/json",
            "x-test-mode": "stream-hold",
          },
        },
        (res) => {
          const chunks = [];
          res.on("data", (c) => chunks.push(c));
          res.on("end", () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString("utf8") }));
        },
      );
      req.on("error", reject);
      req.end(JSON.stringify({ messages: [{ role: "user", content: "PROMPT_SECRET_NEVER_LOG" }] }));
    });

    await firstChunkSeen;
    await new Promise((r) => setTimeout(r, 25));

    const liveRes = await httpRequest({ port: edgePort, reqPath: "/__nora_edge/generation-activity" });
    assert.equal(liveRes.status, 200);
    const liveRaw = liveRes.body.toString("utf8");
    assert.equal(liveRaw.includes("MUST_NOT_APPEAR"), false);
    assert.equal(liveRaw.includes("PROMPT_SECRET_NEVER_LOG"), false);
    const liveData = JSON.parse(liveRaw);
    assert.equal(liveData.activeCount, 1);
    assert.equal(liveData.active.length, 1);
    const item = liveData.active[0];
    assert.equal(item.method, "POST");
    assert.equal(item.path, "/api/backends/chat-completions/generate");
    assert.equal(item.state, "streaming");
    assert.equal(item.status, 200);
    assert.equal(item.isStream, true);
    assert.ok(typeof item.ttfbMs === "number" && item.ttfbMs >= 0);
    assert.ok(typeof item.elapsedMs === "number" && item.elapsedMs >= 0);
    assert.ok(typeof item.bytesReceived === "number" && item.bytesReceived > 0);
    assert.ok(typeof item.lastChunkAgoMs === "number" && item.lastChunkAgoMs >= 0);

    // Finish stream -> moves to recent with state="completed"
    releaseStream();
    const finished = await streamReqPromise;
    assert.equal(finished.status, 200);

    const afterStream = JSON.parse((await httpRequest({ port: edgePort, reqPath: "/__nora_edge/generation-activity" })).body.toString("utf8"));
    assert.equal(afterStream.activeCount, 0);
    assert.equal(afterStream.recent.length, 1);
    assert.equal(afterStream.recent[0].state, "completed");
    assert.equal(afterStream.recent[0].isStream, true);

    // 4. Upstream 500 -> state="upstream_error", client abort -> state="aborted", & recent ring buffer stays capped at 10
    await httpRequest({
      port: edgePort,
      method: "POST",
      reqPath: "/api/backends/chat-completions/generate",
      headers: { "x-test-mode": "error-500" },
      body: "{}",
    });
    const afterErr = JSON.parse((await httpRequest({ port: edgePort, reqPath: "/__nora_edge/generation-activity" })).body.toString("utf8"));
    assert.equal(afterErr.recent[0].state, "upstream_error");
    assert.equal(afterErr.recent[0].status, 500);

    // Client abort mid-stream -> cascades upstream destroy & moves out of active into recent with state="aborted"
    const upstreamClosedOnAbort = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("upstream stream was not closed after client abort")), 1000);
      timer.unref();
      onUpstreamStreamClose = () => {
        clearTimeout(timer);
        resolve(true);
      };
    });
    let clientChunkSeenResolve = null;
    const clientChunkSeen = new Promise((resolve) => { clientChunkSeenResolve = resolve; });
    const abortReq = http.request(
      {
        hostname: "127.0.0.1",
        port: edgePort,
        method: "POST",
        path: "/api/backends/chat-completions/generate",
        headers: { "Content-Type": "application/json", "x-test-mode": "stream-hold" },
      },
      (res) => {
        res.on("error", () => {});
        res.once("data", () => {
          if (clientChunkSeenResolve) {
            const cb = clientChunkSeenResolve;
            clientChunkSeenResolve = null;
            cb();
          }
        });
      },
    );
    abortReq.on("error", () => {});
    abortReq.end("{}");
    await clientChunkSeen;
    abortReq.destroy();
    await upstreamClosedOnAbort;
    releaseStream = null;
    const afterAbort = JSON.parse((await httpRequest({ port: edgePort, reqPath: "/__nora_edge/generation-activity" })).body.toString("utf8"));
    assert.equal(afterAbort.activeCount, 0);
    assert.equal(afterAbort.recent[0].state, "aborted");

    // Client abort while waiting for upstream headers -> cascades upstream destroy & keeps state="aborted" (never 502/upstream_error)
    const headersHoldArrived = new Promise((resolve) => { onUpstreamHeadersHoldArrived = resolve; });
    const upstreamClosedOnHeaderAbort = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("upstream request was not closed after pre-header client abort")), 1000);
      timer.unref();
      onUpstreamHeadersHoldClose = () => {
        clearTimeout(timer);
        resolve(true);
      };
    });
    const preHeaderAbortReq = http.request({
      hostname: "127.0.0.1",
      port: edgePort,
      method: "POST",
      path: "/api/backends/chat-completions/generate",
      headers: { "Content-Type": "application/json", "x-test-mode": "headers-hold" },
    });
    preHeaderAbortReq.on("error", () => {});
    preHeaderAbortReq.end("{}");
    await headersHoldArrived;
    preHeaderAbortReq.destroy();
    await upstreamClosedOnHeaderAbort;
    const afterPreHeaderAbort = JSON.parse((await httpRequest({ port: edgePort, reqPath: "/__nora_edge/generation-activity" })).body.toString("utf8"));
    assert.equal(afterPreHeaderAbort.activeCount, 0);
    assert.equal(afterPreHeaderAbort.recent[0].state, "aborted");

    for (let i = 0; i < 12; i += 1) {
      await httpRequest({
        port: edgePort,
        method: "POST",
        reqPath: "/api/backends/text-completions/generate",
        body: "{}",
      });
    }
    const capped = JSON.parse((await httpRequest({ port: edgePort, reqPath: "/__nora_edge/generation-activity" })).body.toString("utf8"));
    assert.equal(capped.activeCount, 0);
    assert.equal(capped.recent.length, 10);
  } finally {
    edgeServer?.closeAllConnections?.();
    if (edgeServer) await new Promise((r) => edgeServer.close(r));
    upstream.closeAllConnections?.();
    await new Promise((r) => upstream.close(r));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("US-004: browser-local POST /api/tokenizers/openai/count estimation across fetch, async XHR & sync XHR with exactTokenizer escape hatch", async () => {
  const { telemetryJs } = extractBootTelemetryAssets();
  assert.ok(telemetryJs, "boot telemetry script must exist");

  const env = runBootTelemetrySandbox(telemetryJs, { search: "?lang=zh" });
  const initialFetchCount = env.upstreamFetchCalls.length;
  const initialXhrCount = env.upstreamXhrCalls.length;

  // 1. fetch: empty array -> { token_count: 0 }, zero upstream hit
  const resEmpty = await env.sandbox.fetch("/api/tokenizers/openai/count?model=deepseek", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "[]",
  });
  assert.equal(resEmpty.status, 200);
  assert.deepEqual(await resEmpty.json(), { token_count: 0 });
  assert.equal(env.upstreamFetchCalls.length, initialFetchCount, "empty array count must not hit upstream");

  // 2. fetch: single empty content message -> 3 (so after ST frontend -= 2 it stays 1 >= 0)
  const resEmptyObj = await env.sandbox.fetch("/api/tokenizers/openai/count?model=deepseek", {
    method: "POST",
    body: JSON.stringify([{ content: "" }]),
  });
  assert.equal(resEmptyObj.status, 200);
  assert.deepEqual(await resEmptyObj.json(), { token_count: 3 });

  // 3. fetch: { role: "system", content: "" } non-claude (>=2, exact ceil(6/3.35)+3=5) vs claude (ceil(6/3.35)+1=3)
  const resSys = await env.sandbox.fetch("/api/tokenizers/openai/count?model=deepseek", {
    method: "POST",
    body: JSON.stringify([{ role: "system", content: "" }]),
  });
  const sysJson = await resSys.json();
  assert.ok(sysJson.token_count >= 2, `non-claude empty message must be >= 2, got ${sysJson.token_count}`);
  assert.equal(sysJson.token_count, Math.ceil(Buffer.byteLength("system", "utf8") / 3.35) + 3);

  const resClaude = await env.sandbox.fetch("/api/tokenizers/openai/count?model=Claude-3-5-Sonnet", {
    method: "POST",
    body: JSON.stringify([{ content: "" }]),
  });
  assert.deepEqual(await resClaude.json(), { token_count: 1 });

  // 4. fetch: single plain object auto-wrapped + long Chinese worldbook entry + multimodal array content
  const longZh = "玄牝学院世界观核心设定条文".repeat(120);
  const resLong = await env.sandbox.fetch("/api/tokenizers/openai/count?model=gpt-4o", {
    method: "POST",
    body: JSON.stringify({ role: "system", content: longZh }),
  });
  const expectedLong = Math.ceil((Buffer.byteLength("system", "utf8") + Buffer.byteLength(longZh, "utf8")) / 3.35) + 3;
  assert.deepEqual(await resLong.json(), { token_count: expectedLong });

  const resMulti = await env.sandbox.fetch("/api/tokenizers/openai/count?model=gpt-4o", {
    method: "POST",
    body: JSON.stringify([{ role: "user", content: [{ type: "text", text: "你好世界" }] }]),
  });
  const expectedMulti = Math.ceil(
    (Buffer.byteLength("user", "utf8") + Buffer.byteLength("text", "utf8") + Buffer.byteLength("你好世界", "utf8")) / 3.35,
  ) + 3;
  assert.deepEqual(await resMulti.json(), { token_count: expectedMulti });
  assert.equal(env.upstreamFetchCalls.length, initialFetchCount, "all valid fetch count calls must stay 100% local");

  // 5. Still works after preloader hides (done === true)
  env.hidePreloader();
  env.advance(500);
  const resAfterReady = await env.sandbox.fetch("/api/tokenizers/openai/count?model=deepseek", {
    method: "POST",
    body: JSON.stringify([{ role: "user", content: "ready后继续本地估算" }]),
  });
  assert.equal(resAfterReady.status, 200);
  assert.equal(env.upstreamFetchCalls.length, initialFetchCount, "local estimation must remain active after boot done");

  // 6. Sync XMLHttpRequest (async: false)
  const syncXhr = new env.sandbox.XMLHttpRequest();
  let syncLoaded = false;
  syncXhr.onload = () => { syncLoaded = true; };
  syncXhr.open("POST", "/api/tokenizers/openai/count?model=deepseek", false);
  const syncPayload = [{ role: "user", content: "同步分词测试内容" }];
  syncXhr.send(JSON.stringify(syncPayload));
  assert.equal(syncXhr.readyState, 4);
  assert.equal(syncXhr.status, 200);
  assert.equal(syncLoaded, true);
  assert.deepEqual(JSON.parse(syncXhr.responseText), {
    token_count: Math.ceil((Buffer.byteLength("user", "utf8") + Buffer.byteLength("同步分词测试内容", "utf8")) / 3.35) + 3,
  });
  assert.equal(env.upstreamXhrCalls.length, initialXhrCount, "sync XHR count must not hit upstream");

  // 7. Async XMLHttpRequest (async: true, responseType: "json")
  const asyncXhr = new env.sandbox.XMLHttpRequest();
  asyncXhr.responseType = "json";
  let asyncDone = false;
  asyncXhr.addEventListener("load", () => { asyncDone = true; });
  asyncXhr.open("POST", "/api/tokenizers/openai/count?model=claude", true);
  asyncXhr.send(JSON.stringify([{ role: "assistant", content: "异步测试" }]));
  await Promise.resolve();
  assert.equal(asyncDone, true);
  assert.equal(asyncXhr.status, 200);
  assert.deepEqual(asyncXhr.response, {
    token_count: Math.ceil((Buffer.byteLength("assistant", "utf8") + Buffer.byteLength("异步测试", "utf8")) / 3.35) + 1,
  });
  assert.equal(env.upstreamXhrCalls.length, initialXhrCount, "async XHR count must not hit upstream");

  // 8. Invalid JSON / missing body / non-object arrays & non-count paths MUST passthrough to upstream
  for (const badBody of [undefined, "", "{not-json", "123", "null", "[123]", "[null]", '["str"]']) {
    const before = env.upstreamFetchCalls.length;
    await env.sandbox.fetch("/api/tokenizers/openai/count?model=deepseek", { method: "POST", body: badBody });
    assert.equal(env.upstreamFetchCalls.length, before + 1, `bad body ${String(badBody)} must passthrough to upstream`);
  }
  const badXhr = new env.sandbox.XMLHttpRequest();
  badXhr.open("POST", "/api/tokenizers/openai/count?model=deepseek", false);
  badXhr.send("{broken");
  assert.equal(env.upstreamXhrCalls.length, initialXhrCount + 1, "invalid JSON XHR must passthrough to upstream");

  for (const [m, p] of [
    ["POST", "/api/tokenizers/openai/encode"],
    ["POST", "/api/tokenizers/openai/decode"],
    ["POST", "/api/settings/save"],
    ["GET", "/api/tokenizers/openai/count"],
  ]) {
    const before = env.upstreamFetchCalls.length;
    await env.sandbox.fetch(p, { method: m, body: m === "POST" ? JSON.stringify([{ content: "hi" }]) : undefined });
    assert.equal(env.upstreamFetchCalls.length, before + 1, `${m} ${p} must never be intercepted`);
  }

  // 9. Escape hatch: ?exactTokenizer=1 or localStorage.nora_exact_remote_tokenizer="1" passes through to upstream
  const exactQueryEnv = runBootTelemetrySandbox(telemetryJs, { search: "?exactTokenizer=1" });
  const eqBefore = exactQueryEnv.upstreamFetchCalls.length;
  await exactQueryEnv.sandbox.fetch("/api/tokenizers/openai/count?model=deepseek", {
    method: "POST",
    body: JSON.stringify([{ role: "user", content: "exact" }]),
  });
  assert.equal(exactQueryEnv.upstreamFetchCalls.length, eqBefore + 1, "?exactTokenizer=1 must bypass local estimator on fetch");
  const eqXhr = new exactQueryEnv.sandbox.XMLHttpRequest();
  eqXhr.open("POST", "/api/tokenizers/openai/count?model=deepseek", false);
  eqXhr.send(JSON.stringify([{ role: "user", content: "exact" }]));
  assert.equal(exactQueryEnv.upstreamXhrCalls.length, 1, "?exactTokenizer=1 must bypass local estimator on XHR");

  const exactStorageEnv = runBootTelemetrySandbox(telemetryJs, {
    search: "?lang=zh",
    storage: { nora_exact_remote_tokenizer: "1" },
  });
  const esBefore = exactStorageEnv.upstreamFetchCalls.length;
  await exactStorageEnv.sandbox.fetch("/api/tokenizers/openai/count?model=deepseek", {
    method: "POST",
    body: JSON.stringify([{ role: "user", content: "exact" }]),
  });
  assert.equal(exactStorageEnv.upstreamFetchCalls.length, esBefore + 1, "localStorage nora_exact_remote_tokenizer=1 must bypass local estimator");
});

test("US-002: buildSwSeedPayload applies directory-tiered caps (1MiB core scripts, 250KB builtin extensions) and enforces 12MiB total raw byte budget", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "st-edge-seed-tiers-"));
  try {
    const { stRoot, publicRoot } = createFakeStTree(tmp, { version: "1.20.1" });
    fs.mkdirSync(path.join(publicRoot, "scripts", "extensions", "tts", "lib"), { recursive: true });
    fs.mkdirSync(path.join(publicRoot, "scripts", "extensions", "memory"), { recursive: true });

    // Core non-extension scripts between 250KB and 1MiB (mirroring ST 1.20.1 openai/slash-commands/world-info)
    fs.writeFileSync(path.join(publicRoot, "scripts", "openai.js"), `export const isCustomConnectionTransition = 1;\n${"a".repeat(350 * 1024)}`);
    fs.writeFileSync(path.join(publicRoot, "scripts", "slash-commands.js"), `export const sc = 1;\n${"b".repeat(310 * 1024)}`);
    fs.writeFileSync(path.join(publicRoot, "scripts", "world-info.js"), `export const wi = 1;\n${"c".repeat(280 * 1024)}`);
    // Oversized core script (>1MiB) must be skipped
    fs.writeFileSync(path.join(publicRoot, "scripts", "oversized-core.js"), "x".repeat(1024 * 1024 + 64));

    // Built-in extension scripts: <=250KB included, >250KB (400KB vendor & 2.11MB kokoro) excluded
    fs.writeFileSync(path.join(publicRoot, "scripts", "extensions", "memory", "manifest.json"), JSON.stringify({ js: "index.js" }));
    fs.writeFileSync(path.join(publicRoot, "scripts", "extensions", "memory", "index.js"), `export const mem = 1;\n${"m".repeat(180 * 1024)}`);
    fs.writeFileSync(path.join(publicRoot, "scripts", "extensions", "tts", "manifest.json"), JSON.stringify({ js: "index.js" }));
    fs.writeFileSync(path.join(publicRoot, "scripts", "extensions", "tts", "index.js"), `import './lib/vendor-400k.js';\nexport const tts = 1;\n`);
    fs.writeFileSync(path.join(publicRoot, "scripts", "extensions", "tts", "lib", "vendor-400k.js"), "v".repeat(400 * 1024));
    fs.writeFileSync(path.join(publicRoot, "scripts", "extensions", "tts", "lib", "kokoro.web.js"), "k".repeat(2113 * 1024));
    // Disk public/lib.js must never be seeded from disk
    fs.writeFileSync(path.join(publicRoot, "lib.js"), "export const rawSource = true;\n");

    const bundle = buildEdgeBundle(stRoot);
    const seed = buildSwSeedPayload(bundle);

    assert.ok(seed.entries["/scripts/openai.js"], "350KB core scripts/openai.js must be seeded");
    assert.ok(seed.entries["/scripts/slash-commands.js"], "310KB core scripts/slash-commands.js must be seeded");
    assert.ok(seed.entries["/scripts/world-info.js"], "280KB core scripts/world-info.js must be seeded");
    assert.equal(seed.entries["/scripts/oversized-core.js"], undefined, ">1MiB core script must be excluded from sw-seed");
    assert.ok(seed.entries["/scripts/extensions/memory/index.js"], "<=250KB builtin extension script must be seeded");
    assert.ok(seed.entries["/scripts/extensions/tts/index.js"], "<=250KB builtin extension entry must be seeded");
    assert.equal(seed.entries["/scripts/extensions/tts/lib/vendor-400k.js"], undefined, "400KB builtin extension lib must be excluded");
    assert.equal(seed.entries["/scripts/extensions/tts/lib/kokoro.web.js"], undefined, "2.11MB kokoro.web.js must be excluded");
    assert.equal(seed.entries["/lib.js"], undefined, "disk public/lib.js must never be seeded");
    assert.equal(seed.entries["/scripts/extensions/third-party/demo-ext/index.js"], undefined, "third-party scripts must be excluded");

    // buildBootPack extModules behavior stays strictly unchanged (250KB cap)
    const pack = buildBootPack(publicRoot, []);
    assert.ok(pack.extModules.includes("/scripts/extensions/memory/index.js"));
    assert.ok(!pack.extModules.includes("/scripts/extensions/tts/lib/vendor-400k.js"));

    // 12 MiB total raw bytes circuit-breaker
    const capDir = fs.mkdtempSync(path.join(os.tmpdir(), "st-edge-seed-cap-"));
    try {
      const { stRoot: capStRoot, publicRoot: capPub } = createFakeStTree(capDir, { version: "1.20.1" });
      for (let i = 0; i < 15; i += 1) {
        const name = `big-${String(i).padStart(2, "0")}.js`;
        fs.writeFileSync(path.join(capPub, "scripts", name), "z".repeat(950 * 1024));
      }
      const capBundle = buildEdgeBundle(capStRoot);
      const capSeed = buildSwSeedPayload(capBundle);
      let totalRawBytes = 0;
      for (const item of Object.values(capSeed.entries)) {
        totalRawBytes += Buffer.byteLength(item.body, "utf8");
      }
      assert.ok(totalRawBytes <= 12 * 1024 * 1024, `sw-seed total raw bytes (${totalRawBytes}) must not exceed 12MiB`);
      assert.ok(capSeed.entries["/scripts/big-00.js"], "leading core scripts within 12MiB budget must be included");
      assert.equal(capSeed.entries["/scripts/big-14.js"], undefined, "tail entries beyond 12MiB budget must be skipped");
    } finally {
      fs.rmSync(capDir, { recursive: true, force: true });
    }

    // Real vanilla ST 1.20.1 tarball check when local cache fixture is available
    const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
    const archiveCandidates = [path.join(repoRoot, ".cache", "vanilla-st", "nora-vanilla-st-1.20.1.tar.gz")];
    try {
      const commonDir = execFileSync("git", ["rev-parse", "--git-common-dir"], { cwd: repoRoot, encoding: "utf8" }).trim();
      if (commonDir) {
        archiveCandidates.push(path.resolve(repoRoot, commonDir, "..", ".cache", "vanilla-st", "nora-vanilla-st-1.20.1.tar.gz"));
      }
    } catch {
      // ignore if outside git repo
    }
    const realArchive = archiveCandidates.find((p) => fs.existsSync(p));
    if (realArchive) {
      const realDir = fs.mkdtempSync(path.join(os.tmpdir(), "st-edge-real-1201-"));
      try {
        execFileSync("tar", [
          "-xzf",
          realArchive,
          "-C",
          realDir,
          "--strip-components=1",
          "SillyTavern-1.20.1/package.json",
          "SillyTavern-1.20.1/public",
        ]);
        const realBundle = buildEdgeBundle(realDir);
        assert.match(realBundle.swCacheTag, /^1\.20\.1-[a-f0-9]{12}$/);
        const realSeed = buildSwSeedPayload(realBundle);
        assert.ok(realSeed.entries["/scripts/openai.js"], "real 1.20.1 /scripts/openai.js must be seeded");
        assert.ok(realSeed.entries["/scripts/slash-commands.js"], "real 1.20.1 /scripts/slash-commands.js must be seeded");
        assert.ok(realSeed.entries["/scripts/world-info.js"], "real 1.20.1 /scripts/world-info.js must be seeded");
        assert.equal(realSeed.entries["/scripts/extensions/tts/lib/kokoro.web.js"], undefined, "real 1.20.1 kokoro.web.js must be excluded");
        assert.equal(realSeed.entries["/lib.js"], undefined, "real 1.20.1 /lib.js must never be seeded from disk");
        let realTotalRaw = 0;
        for (const item of Object.values(realSeed.entries)) {
          realTotalRaw += Buffer.byteLength(item.body, "utf8");
        }
        assert.ok(realTotalRaw <= 12 * 1024 * 1024, `real 1.20.1 seed total raw bytes (${realTotalRaw}) must stay <= 12MiB`);
      } finally {
        fs.rmSync(realDir, { recursive: true, force: true });
      }
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("US-003: SW joint SHA-256 fingerprint rotates deterministically without -v2/-v3, activate cleans old caches, SEED_STATIC single-flights, all origin fetches pass cache:'no-cache', and engine guards bypass navigate/only-if-cached/Range", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "st-edge-sw-v3-"));
  try {
    const { stRoot, publicRoot } = createFakeStTree(tmp, { version: "1.20.1" });
    fs.writeFileSync(path.join(publicRoot, "scripts", "openai.js"), "export const isCustomConnectionTransition = true;\n");

    const bundle1 = buildEdgeBundle(stRoot);
    const bundle1Repeat = buildEdgeBundle(stRoot);
    assert.match(bundle1.swCacheTag, /^1\.20\.1-[a-f0-9]{12}$/, "swCacheTag must be <stVersion>-<12hex> without hardcoded -v2/-v3");
    assert.equal(bundle1.swSeedPath, `/__nora_edge/sw-seed.${bundle1.swCacheTag}.json`);
    assert.ok(!bundle1.swSeedPath.includes("-v2") && !bundle1.swSeedPath.includes("-v3"));
    assert.equal(bundle1.swSeedPath, bundle1Repeat.swSeedPath, "identical assets must produce deterministic swSeedPath");

    const swCode1 = bundle1.swVariants.raw.toString("utf8");
    new Function(swCode1);
    const expectedCacheName1 = `nora-st-static-${bundle1.swCacheTag}`;
    assert.ok(swCode1.includes(`CACHE_NAME="${expectedCacheName1}"`), "SW CACHE_NAME must match swCacheTag");
    assert.ok(swCode1.includes(`SEED_URL="${bundle1.swSeedPath}"`), "SW SEED_URL must match swSeedPath");

    // Mutating ANY seeded asset must deterministically rotate both swSeedPath and SW CACHE_NAME
    fs.writeFileSync(path.join(publicRoot, "scripts", "openai.js"), "export const isCustomConnectionTransition = false;\n");
    const bundle2 = buildEdgeBundle(stRoot);
    assert.notEqual(bundle2.swSeedPath, bundle1.swSeedPath, "modifying seeded script must rotate swSeedPath");
    assert.notEqual(bundle2.swCacheTag, bundle1.swCacheTag, "modifying seeded script must rotate swCacheTag");
    const swCode2 = bundle2.swVariants.raw.toString("utf8");
    const expectedCacheName2 = `nora-st-static-${bundle2.swCacheTag}`;
    assert.ok(swCode2.includes(`CACHE_NAME="${expectedCacheName2}"`));

    // Mutating CSS (which changes bootCssPath) also deterministically rotates swSeedPath & swCacheTag
    fs.appendFileSync(path.join(publicRoot, "style.css"), "\n/* css-bump */\n");
    const bundle3 = buildEdgeBundle(stRoot);
    assert.notEqual(bundle3.swSeedPath, bundle2.swSeedPath, "modifying bundled CSS must rotate swSeedPath");
    assert.notEqual(bundle3.swCacheTag, bundle2.swCacheTag, "modifying bundled CSS must rotate swCacheTag");

    // VM sandbox verification of activate, concurrent SEED_STATIC single-flight, cache:'no-cache', and engine guards
    function createSwSandbox(swCode, { failCachesOpen = false, deferSeed = false, failFirstSeed = false } = {}) {
      const listeners = new Map();
      const cacheStores = new Map([
        ["nora-st-static-1.20.1-deadbe-v2", new Map([["/scripts/openai.js", "stale-v2"]])],
        ["nora-st-static-1.19.1-000000-v2", new Map([["/script.js", "stale-1.19"]])],
        ["unrelated-cache", new Map([["/keep", "1"]])],
      ]);
      const deletedCaches = [];
      let claimed = false;
      const fetchCalls = [];
      let releaseSeedFetch = null;
      let seedAttempts = 0;

      const makeCacheObj = (name) => {
        if (!cacheStores.has(name)) cacheStores.set(name, new Map());
        const store = cacheStores.get(name);
        return {
          async match(key) { return store.has(key) ? store.get(key) : undefined; },
          async put(key, val) { store.set(key, val); },
        };
      };

      class FakeSwResponse {
        constructor(body, o = {}) {
          this.body = body;
          this.status = o.status || 200;
          this.ok = this.status >= 200 && this.status < 300;
          this.headers = o.headers || {};
        }
        clone() {
          return new FakeSwResponse(this.body, { status: this.status, headers: { ...this.headers } });
        }
        async text() { return String(this.body ?? ""); }
        async json() { return JSON.parse(String(this.body ?? "")); }
      }

      const sandbox = {
        URL,
        Object,
        Promise,
        Response: FakeSwResponse,
        caches: {
          async keys() { return Array.from(cacheStores.keys()); },
          async delete(k) { deletedCaches.push(k); return cacheStores.delete(k); },
          async open(name) {
            if (failCachesOpen) throw new Error("CacheStorage unavailable");
            return makeCacheObj(name);
          },
        },
        fetch: async (input, init) => {
          const url = typeof input === "string" ? input : input.url;
          fetchCalls.push({ url, init: init ? { ...init } : undefined });
          if (url === bundle2.swSeedPath) {
            seedAttempts += 1;
            if (failFirstSeed && seedAttempts === 1) {
              throw new Error("transient network error");
            }
            if (deferSeed) {
              await new Promise((resolve) => { releaseSeedFetch = resolve; });
            }
            return new FakeSwResponse(
              JSON.stringify({
                entries: {
                  "/script.js": { ct: "application/javascript; charset=utf-8", body: "console.log('fresh-1.20.1');" },
                },
              }),
              { status: 200 },
            );
          }
          // Simulate browser HTTP disk cache poisoning: omitting cache:'no-cache' returns stale 1.19.1 body!
          const fresh = init && init.cache === "no-cache";
          return new FakeSwResponse(fresh ? "fresh-1.20.1" : "stale-disk-cache-1.19.1", { status: 200 });
        },
        self: {
          location: { origin: "https://demo.apps.clawling.io" },
          skipWaiting() {},
          clients: {
            async claim() { claimed = true; },
          },
          addEventListener(type, fn) { listeners.set(type, fn); },
        },
      };

      vm.runInNewContext(swCode, sandbox, { timeout: 2000 });
      return {
        listeners,
        cacheStores,
        deletedCaches,
        fetchCalls,
        isClaimed: () => claimed,
        releaseSeed: () => { if (releaseSeedFetch) releaseSeedFetch(); },
      };
    }

    // 1. activate deletes old nora-st-static-*-v2 caches while preserving unrelated caches and calling clients.claim()
    const env = createSwSandbox(swCode2, { deferSeed: true });
    const actWaits = [];
    env.listeners.get("activate")({ waitUntil: (p) => actWaits.push(p) });
    await Promise.all(actWaits);
    assert.ok(env.deletedCaches.includes("nora-st-static-1.20.1-deadbe-v2"), "activate must delete poisoned -v2 cache");
    assert.ok(env.deletedCaches.includes("nora-st-static-1.19.1-000000-v2"), "activate must delete old 1.19.1 cache");
    assert.ok(env.cacheStores.has("unrelated-cache"), "activate must not touch non-nora caches");
    assert.equal(env.isClaimed(), true, "activate must claim clients");

    // 2. Concurrent SEED_STATIC messages single-flight to 1 SEED_URL fetch with { credentials: 'same-origin', cache: 'no-cache' }
    const msgWaits = [];
    const onMessage = env.listeners.get("message");
    onMessage({ data: { type: "SEED_STATIC" }, waitUntil: (p) => msgWaits.push(p) });
    onMessage({ data: { type: "SEED_STATIC" }, waitUntil: (p) => msgWaits.push(p) });
    // Flush microtasks so first seed enters deferred fetch
    for (let i = 0; i < 6; i += 1) await Promise.resolve();
    const seedFetchesDuringFlight = env.fetchCalls.filter((c) => c.url === bundle2.swSeedPath);
    assert.equal(seedFetchesDuringFlight.length, 1, "concurrent SEED_STATIC must single-flight to 1 SEED_URL fetch");
    assert.equal(seedFetchesDuringFlight[0].init?.credentials, "same-origin");
    assert.equal(seedFetchesDuringFlight[0].init?.cache, "no-cache");
    env.releaseSeed();
    await Promise.all(msgWaits);
    const libSeedCall = env.fetchCalls.find((c) => c.url === "/lib.js");
    assert.ok(libSeedCall, "seedStaticCache must fetch /lib.js when uncached");
    assert.equal(libSeedCall.init?.credentials, "same-origin");
    assert.equal(libSeedCall.init?.cache, "no-cache");

    // 2b. Failed seed clears seedInFlight lock so later SEED_STATIC retries cleanly
    const retryEnv = createSwSandbox(swCode2, { failFirstSeed: true });
    const retryWaits1 = [];
    retryEnv.listeners.get("message")({ data: { type: "SEED_STATIC" }, waitUntil: (p) => retryWaits1.push(p) });
    await Promise.all(retryWaits1);
    const retryWaits2 = [];
    retryEnv.listeners.get("message")({ data: { type: "SEED_STATIC" }, waitUntil: (p) => retryWaits2.push(p) });
    await Promise.all(retryWaits2);
    assert.equal(
      retryEnv.fetchCalls.filter((c) => c.url === bundle2.swSeedPath).length,
      2,
      "failed SEED_STATIC must release seedInFlight lock for retry",
    );

    // 3. fetch miss passes { cache: 'no-cache' } so stale HTTP disk cache never poisons CacheStorage
    const onFetch = env.listeners.get("fetch");
    let missRespPromise = null;
    onFetch({
      request: {
        method: "GET",
        url: "https://demo.apps.clawling.io/scripts/openai.js",
        mode: "cors",
        cache: "default",
        headers: new Headers(),
      },
      respondWith(p) { missRespPromise = p; },
    });
    assert.ok(missRespPromise, "cacheable static GET must call ev.respondWith");
    const missResp = await missRespPromise;
    assert.equal(await missResp.text(), "fresh-1.20.1", "SW miss fetch must bypass stale HTTP disk cache via cache:'no-cache'");
    const missCall = env.fetchCalls.find((c) => c.url === "https://demo.apps.clawling.io/scripts/openai.js");
    assert.equal(missCall?.init?.cache, "no-cache");
    const cachedOpenai = env.cacheStores.get(expectedCacheName2)?.get("/scripts/openai.js");
    assert.equal(await cachedOpenai.text(), "fresh-1.20.1", "CacheStorage must store fresh response, never stale disk cache");

    // 4. .catch fallback (when CacheStorage throws) ALSO passes { cache: 'no-cache' }
    const brokenCacheEnv = createSwSandbox(swCode2, { failCachesOpen: true });
    let fallbackPromise = null;
    brokenCacheEnv.listeners.get("fetch")({
      request: {
        method: "GET",
        url: "https://demo.apps.clawling.io/scripts/openai.js",
        mode: "cors",
        cache: "default",
        headers: new Headers(),
      },
      respondWith(p) { fallbackPromise = p; },
    });
    assert.ok(fallbackPromise);
    const fallbackResp = await fallbackPromise;
    assert.equal(await fallbackResp.text(), "fresh-1.20.1", "SW .catch fallback must also pass cache:'no-cache'");
    assert.equal(brokenCacheEnv.fetchCalls[0]?.init?.cache, "no-cache");

    // 5. Engine safety guards: navigate, only-if-cached (non-same-origin), and Range header MUST skip ev.respondWith
    for (const [label, req] of [
      [
        "mode=navigate",
        { method: "GET", url: "https://demo.apps.clawling.io/script.js", mode: "navigate", cache: "default", headers: new Headers() },
      ],
      [
        "only-if-cached + non-same-origin",
        { method: "GET", url: "https://demo.apps.clawling.io/script.js", mode: "cors", cache: "only-if-cached", headers: new Headers() },
      ],
      [
        "Range header",
        {
          method: "GET",
          url: "https://demo.apps.clawling.io/img/noise.png",
          mode: "no-cors",
          cache: "default",
          headers: new Headers({ Range: "bytes=0-127" }),
        },
      ],
    ]) {
      let intercepted = false;
      onFetch({
        request: req,
        respondWith() { intercepted = true; },
      });
      assert.equal(intercepted, false, `SW fetch guard must bypass ${label} without calling ev.respondWith`);
    }

    // 5b. only-if-cached + same-origin IS still allowed to be handled by SW
    let sameOriginOnlyIfCached = null;
    onFetch({
      request: {
        method: "GET",
        url: "https://demo.apps.clawling.io/script.js",
        mode: "same-origin",
        cache: "only-if-cached",
        headers: new Headers(),
      },
      respondWith(p) { sameOriginOnlyIfCached = p; },
    });
    assert.ok(sameOriginOnlyIfCached, "same-origin only-if-cached request should remain eligible for SW CacheStorage");
    await sameOriginOnlyIfCached;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
