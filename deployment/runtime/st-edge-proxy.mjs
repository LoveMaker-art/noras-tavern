#!/usr/bin/env node
/**
 * Zero-patch local edge accelerator wrapper for official unmodified SillyTavern.
 *
 * Responsibilities:
 * 1. Spawns unmodified official SillyTavern (`server.js`) on an internal loopback port
 *    and listens on the configured public loopback port (default 8000).
 * 2. Passes all dynamic APIs (/api/*, /csrf-token, /version, /thumbnail*, /characters/*,
 *    /backgrounds/*, /User Avatars/*, /css/user.css, third-party extensions, WebSockets,
 *    and non-GET/HEAD requests) transparently to upstream ST without modification.
 * 3. Accelerates static boot over remote tunnels (e.g. Liveware) without modifying a
 *    single byte of SillyTavern source:
 *    - Combines render-blocking static <head> CSS into one immutable pre-compressed bundle;
 *    - Injects immediate dark loading indicator on #preloader to eliminate white screen;
 *    - Injects <link rel="modulepreload"> for core ES module graph to flatten waterfalls;
 *    - Serves immutable ST core static assets from RAM cache with strong Cache-Control
 *      plus version-cookie Clear-Site-Data automatic invalidation across ST upgrades.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

const MAX_RAM_CACHE_BYTES = 32 * 1024 * 1024;
const MAX_SINGLE_CACHE_FILE_BYTES = 4 * 1024 * 1024;
const MAX_MODULE_PRELOADS = 64;
const MAX_IMPORT_DEPTH = 4;

const MIME_TYPES = {
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".eot": "application/vnd.ms-fontobject",
};

const COMPRESSIBLE_EXTS = new Set([".js", ".mjs", ".css", ".html", ".json", ".svg"]);

const INSTANT_PRELOADER_STYLE = `<style id="nora-edge-preloader">
#preloader{background:#242425;color:#d6d8de;display:flex;align-items:center;justify-content:center;flex-direction:column;gap:12px;font-family:system-ui,-apple-system,sans-serif;font-size:14px}
#preloader::before{content:"";width:28px;height:28px;border:3px solid rgba(255,255,255,.18);border-top-color:#9db4ff;border-radius:50%;animation:noraEdgeSpin .85s linear infinite}
#preloader::after{content:"正在加载 SillyTavern…";letter-spacing:.02em;opacity:.85}
@keyframes noraEdgeSpin{to{transform:rotate(360deg)}}
</style>`;

export function rewriteCssUrls(cssText, cssRelUrlPath) {
  const baseDir = path.posix.dirname(cssRelUrlPath.startsWith("/") ? cssRelUrlPath : `/${cssRelUrlPath}`);
  return cssText.replace(/url\(\s*(['"]?)([^)'"]+)\1\s*\)/gi, (full, quote, rawUrl) => {
    const trimmed = String(rawUrl || "").trim();
    if (
      !trimmed
      || trimmed.startsWith("data:")
      || trimmed.startsWith("http:")
      || trimmed.startsWith("https:")
      || trimmed.startsWith("//")
      || trimmed.startsWith("/")
      || trimmed.startsWith("#")
    ) {
      return full;
    }
    const splitIdx = trimmed.search(/[?#]/);
    const urlPart = splitIdx >= 0 ? trimmed.slice(0, splitIdx) : trimmed;
    const suffix = splitIdx >= 0 ? trimmed.slice(splitIdx) : "";
    const resolved = path.posix.normalize(path.posix.join(baseDir, urlPart));
    if (!resolved.startsWith("/") || resolved.startsWith("/..")) {
      return full;
    }
    const q = quote || '"';
    return `url(${q}${resolved}${suffix}${q})`;
  });
}

export function inlineCssFile(publicRoot, cssRelPath, visited = new Set()) {
  const realPublic = fs.realpathSync(publicRoot);
  const cleanRel = String(cssRelPath || "").replace(/^\/+/, "");
  if (!cleanRel || cleanRel.includes("..") || cleanRel.includes("\\") || cleanRel.includes("\0")) {
    return null;
  }
  if (visited.has(cleanRel)) {
    return { css: "", inlinedCount: 0 };
  }
  const absPath = path.resolve(realPublic, cleanRel);
  if (!absPath.startsWith(realPublic + path.sep)) return null;
  let stat;
  try {
    stat = fs.lstatSync(absPath);
    if (!stat.isFile() || stat.isSymbolicLink()) return null;
  } catch {
    return null;
  }
  visited.add(cleanRel);

  const raw = fs.readFileSync(absPath, "utf8").replace(/^\uFEFF/, "").replace(/@charset\s+[^;]+;/gi, "");
  const baseDir = path.posix.dirname(`/${cleanRel}`);
  let inlinedCount = 1;

  // Inline local @import statements so concatenated CSS never drops mid-file @import rules
  const importRegex = /@import\s+(?:url\(\s*(['"]?)([^)'"]+)\1\s*\)|(['"])([^'"]+)\3)\s*([^;]*);/gi;
  const expanded = raw.replace(importRegex, (full, _q1, u1, _q2, u2, mediaQuery) => {
    const targetRaw = String(u1 || u2 || "").trim();
    const media = String(mediaQuery || "").trim();
    if (
      !targetRaw
      || targetRaw.startsWith("http:")
      || targetRaw.startsWith("https:")
      || targetRaw.startsWith("//")
      || targetRaw.startsWith("data:")
      || targetRaw.includes("?")
    ) {
      return full;
    }
    const resolvedRel = (targetRaw.startsWith("/")
      ? path.posix.normalize(targetRaw)
      : path.posix.normalize(path.posix.join(baseDir, targetRaw))
    ).replace(/^\/+/, "");
    if (!resolvedRel || resolvedRel.startsWith("..") || resolvedRel === "css/user.css") {
      return full;
    }
    const child = inlineCssFile(realPublic, resolvedRel, visited);
    if (!child) return full;
    inlinedCount += child.inlinedCount;
    if (!child.css) return "";
    return media ? `@media ${media} {\n${child.css}\n}` : child.css;
  });

  const rewritten = rewriteCssUrls(expanded, `/${cleanRel}`);
  return {
    css: `/* ${cleanRel} */\n${rewritten}`,
    inlinedCount,
  };
}

export function scanModulePreloads(publicRoot, entryRelPath = "script.js") {
  const realPublic = fs.realpathSync(publicRoot);
  const visited = new Set();
  const preloads = [];
  const queue = [{ rel: entryRelPath.replace(/^\/+/, ""), depth: 0 }];
  const importRegex = /(?:^|[\n;])\s*import\s+(?:[^'"]+?\s+from\s+)?['"](\.[^'"]+)['"]/g;

  while (queue.length > 0 && preloads.length < MAX_MODULE_PRELOADS) {
    const { rel, depth } = queue.shift();
    if (visited.has(rel) || depth > MAX_IMPORT_DEPTH) continue;
    visited.add(rel);

    const abs = path.resolve(realPublic, rel);
    if (!abs.startsWith(realPublic + path.sep) || !fs.existsSync(abs)) continue;
    let stat;
    try {
      stat = fs.lstatSync(abs);
      if (!stat.isFile() || stat.isSymbolicLink()) continue;
    } catch {
      continue;
    }

    if (depth > 0 && !rel.startsWith("scripts/extensions/third-party/")) {
      preloads.push(`/${rel}`);
    }
    if (depth >= MAX_IMPORT_DEPTH) continue;

    let code;
    try {
      code = fs.readFileSync(abs, "utf8");
    } catch {
      continue;
    }

    const dirPosix = path.posix.dirname(`/${rel}`);
    let match;
    importRegex.lastIndex = 0;
    while ((match = importRegex.exec(code)) !== null) {
      const spec = match[1];
      if (!spec || spec.includes("?") || spec.includes("#")) continue;
      let target = path.posix.normalize(path.posix.join(dirPosix, spec)).replace(/^\/+/, "");
      if (!target.endsWith(".js") && !target.endsWith(".mjs")) {
        if (fs.existsSync(path.join(realPublic, `${target}.js`))) {
          target = `${target}.js`;
        }
      }
      if (
        (target.endsWith(".js") || target.endsWith(".mjs"))
        && !target.startsWith("..")
        && !target.startsWith("scripts/extensions/third-party/")
        && !visited.has(target)
      ) {
        queue.push({ rel: target, depth: depth + 1 });
      }
    }
  }
  return preloads;
}

function precompress(buffer, compressible = true) {
  const raw = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer, "utf8");
  if (!compressible || raw.length < 512) {
    return { raw, br: null, gzip: null };
  }
  const br = zlib.brotliCompressSync(raw, {
    params: {
      [zlib.constants.BROTLI_PARAM_QUALITY]: 5,
      [zlib.constants.BROTLI_PARAM_SIZE_HINT]: raw.length,
    },
  });
  const gzip = zlib.gzipSync(raw, { level: 6 });
  return { raw, br, gzip };
}

function selectEncoding(acceptEncodingHeader, variants) {
  const header = String(acceptEncodingHeader || "").toLowerCase();
  if (variants.br && /\bbr\b/.test(header)) {
    return { encoding: "br", body: variants.br };
  }
  if (variants.gzip && /\bgzip\b/.test(header)) {
    return { encoding: "gzip", body: variants.gzip };
  }
  return { encoding: null, body: variants.raw };
}

function parseCookies(cookieHeader) {
  const out = {};
  if (!cookieHeader) return out;
  for (const part of String(cookieHeader).split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (key) out[key] = value;
  }
  return out;
}

function detectAuthEnabled(configPath) {
  if (!configPath) return false;
  try {
    const raw = fs.readFileSync(configPath, "utf8");
    return /^\s*(basicAuthMode|enableUserAccounts)\s*:\s*true\b/m.test(raw);
  } catch {
    return false;
  }
}

export function buildEdgeBundle(stRoot, { configPath = null } = {}) {
  const realStRoot = fs.realpathSync(stRoot);
  const publicRoot = fs.realpathSync(path.join(realStRoot, "public"));

  let stVersion = "unknown";
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(realStRoot, "package.json"), "utf8"));
    if (pkg && typeof pkg.version === "string" && pkg.version.trim()) {
      stVersion = pkg.version.trim();
    }
  } catch {
    // keep unknown
  }

  const indexPath = path.join(publicRoot, "index.html");
  const rawHtml = fs.readFileSync(indexPath, "utf8");
  const headCloseIdx = rawHtml.indexOf("</head>");
  const headPart = headCloseIdx >= 0 ? rawHtml.slice(0, headCloseIdx) : rawHtml;
  const bodyPart = headCloseIdx >= 0 ? rawHtml.slice(headCloseIdx) : "";

  const cssChunks = [];
  const bundledHrefs = new Set();
  const visitedCss = new Set();
  let inlinedCssFiles = 0;
  const linkRegex = /<link\b[^>]*>/gi;

  const matchedLinks = [];
  let m;
  while ((m = linkRegex.exec(headPart)) !== null) {
    const tag = m[0];
    const relMatch = tag.match(/\brel\s*=\s*["']([^"']+)["']/i);
    const hrefMatch = tag.match(/\bhref\s*=\s*["']([^"']+)["']/i);
    if (!relMatch || !hrefMatch) continue;
    const rel = relMatch[1].toLowerCase().trim();
    const href = hrefMatch[1].trim();
    if (rel !== "stylesheet") continue;
    if (
      href.startsWith("http:")
      || href.startsWith("https:")
      || href.startsWith("//")
      || href.includes("?")
      || href === "css/user.css"
      || href === "/css/user.css"
    ) {
      continue;
    }
    const cleanRel = href.replace(/^\/+/, "");
    const inlined = inlineCssFile(publicRoot, cleanRel, visitedCss);
    if (!inlined) continue;
    if (inlined.css) cssChunks.push(inlined.css);
    inlinedCssFiles += inlined.inlinedCount;
    bundledHrefs.add(href);
    matchedLinks.push({ tag, href });
  }

  let bootCssPath = null;
  let bootCssVariants = null;
  let transformedHead = headPart;

  if (cssChunks.length > 0) {
    const combinedCss = Buffer.from(cssChunks.join("\n"), "utf8");
    const hash = crypto.createHash("sha256").update(combinedCss).digest("hex").slice(0, 12);
    bootCssPath = `/__nora_edge/boot.${stVersion}.${hash}.css`;
    bootCssVariants = precompress(combinedCss, true);

    let insertedBundleTag = false;
    transformedHead = transformedHead.replace(linkRegex, (tag) => {
      const relMatch = tag.match(/\brel\s*=\s*["']([^"']+)["']/i);
      const hrefMatch = tag.match(/\bhref\s*=\s*["']([^"']+)["']/i);
      if (!relMatch || !hrefMatch) return tag;
      const rel = relMatch[1].toLowerCase().trim();
      const href = hrefMatch[1].trim();
      if (rel === "preload" && bundledHrefs.has(href)) {
        return "";
      }
      if (rel === "stylesheet" && bundledHrefs.has(href)) {
        if (!insertedBundleTag) {
          insertedBundleTag = true;
          return `<link rel="stylesheet" type="text/css" href="${bootCssPath}">`;
        }
        return "";
      }
      return tag;
    });
  }

  const preloads = scanModulePreloads(publicRoot, "script.js");
  const preloadTags = [
    `<link rel="modulepreload" href="/script.js">`,
    ...preloads.map((href) => `<link rel="modulepreload" href="${href}">`),
  ].join("\n    ");

  transformedHead = `${transformedHead}\n    ${INSTANT_PRELOADER_STYLE}\n    ${preloadTags}\n`;
  const finalHtml = `${transformedHead}${bodyPart}`;
  const htmlVariants = precompress(finalHtml, true);

  return {
    stVersion,
    publicRoot,
    authEnabled: detectAuthEnabled(configPath),
    bootCssPath,
    bootCssVariants,
    bundledCssCount: bundledHrefs.size,
    inlinedCssFiles,
    modulePreloadCount: preloads.length + 1,
    htmlVariants,
  };
}

function isImmutableCoreStaticPath(urlPath) {
  if (!urlPath.startsWith("/") || urlPath.includes("..") || urlPath.includes("\\") || urlPath.includes("\0")) {
    return null;
  }
  if (urlPath === "/css/user.css") return null;
  if (urlPath.startsWith("/scripts/extensions/third-party/")) return null;
  if (urlPath.startsWith("/lib/") || urlPath.startsWith("/webfonts/") || urlPath.startsWith("/img/")) {
    return "public, max-age=604800, immutable";
  }
  if (urlPath === "/script.js" || urlPath === "/style.css" || urlPath.startsWith("/scripts/") || urlPath.startsWith("/css/")) {
    return "public, max-age=86400, stale-while-revalidate=604800";
  }
  return null;
}

export function createEdgeProxyServer({ stRoot, upstreamHost = "127.0.0.1", upstreamPort, configPath = null }) {
  const bundle = buildEdgeBundle(stRoot, { configPath });
  const staticCache = new Map();
  let staticCacheBytes = 0;

  async function tryServeCoreStatic(req, res, urlPath) {
    const cacheControl = isImmutableCoreStaticPath(urlPath);
    if (!cacheControl) return false;

    let decoded;
    try {
      decoded = decodeURIComponent(urlPath);
    } catch {
      return false;
    }
    if (decoded.includes("..") || decoded.includes("\\") || decoded.includes("\0")) {
      return false;
    }

    const relPath = decoded.replace(/^\/+/, "");
    const candidate = path.resolve(bundle.publicRoot, relPath);
    if (!candidate.startsWith(bundle.publicRoot + path.sep)) {
      return false;
    }

    let entry = staticCache.get(relPath);
    if (!entry) {
      let realFile;
      let stat;
      try {
        realFile = await fsp.realpath(candidate);
        if (!realFile.startsWith(bundle.publicRoot + path.sep)) return false;
        stat = await fsp.stat(realFile);
        if (!stat.isFile() || stat.size > MAX_SINGLE_CACHE_FILE_BYTES) return false;
      } catch {
        // File may be generated dynamically by ST (e.g. webpack middleware); fall through to upstream
        return false;
      }

      const ext = path.extname(realFile).toLowerCase();
      const contentType = MIME_TYPES[ext] || "application/octet-stream";
      const raw = await fsp.readFile(realFile);
      const variants = precompress(raw, COMPRESSIBLE_EXTS.has(ext));
      const etag = `"${bundle.stVersion}-${stat.size}-${Math.trunc(stat.mtimeMs)}"`;
      entry = { etag, contentType, cacheControl, variants };

      const entryCost = raw.length + (variants.br?.length || 0) + (variants.gzip?.length || 0);
      if (staticCacheBytes + entryCost <= MAX_RAM_CACHE_BYTES) {
        staticCache.set(relPath, entry);
        staticCacheBytes += entryCost;
      }
    }

    if (req.headers["if-none-match"] === entry.etag) {
      res.writeHead(304, {
        ETag: entry.etag,
        "Cache-Control": entry.cacheControl,
        Vary: "Accept-Encoding",
      });
      res.end();
      return true;
    }

    const chosen = selectEncoding(req.headers["accept-encoding"], entry.variants);
    const headers = {
      "Content-Type": entry.contentType,
      "Content-Length": String(chosen.body.length),
      "Cache-Control": entry.cacheControl,
      ETag: entry.etag,
      Vary: "Accept-Encoding",
      "X-Content-Type-Options": "nosniff",
      "X-Nora-Edge": "cache",
    };
    if (chosen.encoding) headers["Content-Encoding"] = chosen.encoding;

    res.writeHead(200, headers);
    if (req.method === "HEAD") res.end();
    else res.end(chosen.body);
    return true;
  }

  function proxyHttp(req, res) {
    const proxyHeaders = { ...req.headers };
    const upstreamReq = http.request(
      {
        hostname: upstreamHost,
        port: upstreamPort,
        method: req.method,
        path: req.url,
        headers: proxyHeaders,
      },
      (upstreamRes) => {
        res.writeHead(upstreamRes.statusCode || 502, upstreamRes.headers);
        upstreamRes.pipe(res);
      },
    );

    upstreamReq.on("error", () => {
      if (!res.headersSent) {
        res.writeHead(502, { "Content-Type": "text/plain; charset=utf-8" });
      }
      res.end("SillyTavern upstream is starting or unavailable.");
    });

    req.pipe(upstreamReq);
  }

  const server = http.createServer(async (req, res) => {
    try {
      const method = req.method || "GET";
      const parsed = new URL(req.url || "/", "http://127.0.0.1");
      const urlPath = parsed.pathname;

      if (method === "GET" || method === "HEAD") {
        // 1. Serve bundled boot CSS from memory
        if (bundle.bootCssPath && urlPath === bundle.bootCssPath && bundle.bootCssVariants) {
          const chosen = selectEncoding(req.headers["accept-encoding"], bundle.bootCssVariants);
          const headers = {
            "Content-Type": "text/css; charset=utf-8",
            "Content-Length": String(chosen.body.length),
            "Cache-Control": "public, max-age=31536000, immutable",
            Vary: "Accept-Encoding",
            "X-Content-Type-Options": "nosniff",
            "X-Nora-Edge": "boot-css",
          };
          if (chosen.encoding) headers["Content-Encoding"] = chosen.encoding;
          res.writeHead(200, headers);
          if (method === "HEAD") res.end();
          else res.end(chosen.body);
          return;
        }

        // 2. Serve accelerated root HTML (only when auth/login gate is disabled)
        if (!bundle.authEnabled && (urlPath === "/" || urlPath === "/index.html") && !parsed.search) {
          const chosen = selectEncoding(req.headers["accept-encoding"], bundle.htmlVariants);
          const cookies = parseCookies(req.headers.cookie);
          const prevVer = cookies.nora_st_ver;
          const headers = {
            "Content-Type": "text/html; charset=utf-8",
            "Content-Length": String(chosen.body.length),
            "Cache-Control": "no-cache",
            Vary: "Accept-Encoding",
            "X-Content-Type-Options": "nosniff",
            "X-Nora-Edge": `html;css=${bundle.bundledCssCount};preload=${bundle.modulePreloadCount}`,
          };
          if (chosen.encoding) headers["Content-Encoding"] = chosen.encoding;
          if (prevVer !== bundle.stVersion) {
            headers["Set-Cookie"] = `nora_st_ver=${encodeURIComponent(bundle.stVersion)}; Path=/; SameSite=Lax`;
            if (prevVer) {
              headers["Clear-Site-Data"] = '"cache"';
            }
          }
          res.writeHead(200, headers);
          if (method === "HEAD") res.end();
          else res.end(chosen.body);
          return;
        }

        // 3. Serve immutable ST core static assets from RAM cache
        if (!parsed.search && await tryServeCoreStatic(req, res, urlPath)) {
          return;
        }
      }

      // 4. Transparent pass-through for all APIs, dynamic assets, third-party extensions, and writes
      proxyHttp(req, res);
    } catch {
      if (!res.headersSent) {
        res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
      }
      res.end("Edge proxy internal error");
    }
  });

  // Transparent WebSocket / Upgrade tunnel
  server.on("upgrade", (req, clientSocket, head) => {
    const upstreamSocket = net.connect(upstreamPort, upstreamHost, () => {
      const headerLines = [`${req.method} ${req.url} HTTP/${req.httpVersion}`];
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        headerLines.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`);
      }
      upstreamSocket.write(`${headerLines.join("\r\n")}\r\n\r\n`);
      if (head && head.length > 0) upstreamSocket.write(head);
      clientSocket.pipe(upstreamSocket);
      upstreamSocket.pipe(clientSocket);
    });
    upstreamSocket.on("error", () => clientSocket.destroy());
    clientSocket.on("error", () => upstreamSocket.destroy());
  });

  return { server, bundle };
}

function findFreePort(startPort) {
  return new Promise((resolve, reject) => {
    let candidate = startPort;
    const tryNext = () => {
      if (candidate > 65500) {
        reject(new Error("No free loopback port available for SillyTavern upstream"));
        return;
      }
      const probe = net.createServer();
      probe.unref();
      probe.once("error", () => {
        candidate += 1;
        tryNext();
      });
      probe.listen(candidate, "127.0.0.1", () => {
        const chosen = candidate;
        probe.close(() => resolve(chosen));
      });
    };
    tryNext();
  });
}

async function waitForUpstreamReady(port, timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ok = await new Promise((resolve) => {
      const req = http.get({ hostname: "127.0.0.1", port, path: "/version", timeout: 1500 }, (res) => {
        res.resume();
        resolve(res.statusCode === 200);
      });
      req.on("error", () => resolve(false));
      req.on("timeout", () => { req.destroy(); resolve(false); });
    });
    if (ok) return true;
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

function parseCliArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--no-spawn") {
      out.noSpawn = true;
      continue;
    }
    if (arg.startsWith("--") && i + 1 < argv.length) {
      out[arg.slice(2)] = argv[++i];
    }
  }
  return out;
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2));
  const stEntry = args["st-entry"] ? path.resolve(args["st-entry"]) : null;
  const stRoot = args["st-root"] ? path.resolve(args["st-root"]) : (stEntry ? path.dirname(stEntry) : null);
  const configPath = args["config-path"] ? path.resolve(args["config-path"]) : null;
  const dataRoot = args["data-root"] ? path.resolve(args["data-root"]) : null;
  const port = Number(args.port || 8000);

  if (!stRoot || !Number.isInteger(port) || port < 1024 || port > 65535) {
    console.error("Usage: st-edge-proxy.mjs --st-entry <server.js> --config-path <config.yaml> --data-root <dir> --port <8000>");
    process.exit(2);
  }

  let upstreamPort = args["upstream-port"] ? Number(args["upstream-port"]) : await findFreePort(port + 1);
  let child = null;

  if (!args.noSpawn) {
    const entry = stEntry || path.join(stRoot, "server.js");
    const childArgs = [entry];
    if (configPath) childArgs.push("--configPath", configPath);
    if (dataRoot) childArgs.push("--dataRoot", dataRoot);
    childArgs.push("--port", String(upstreamPort));

    child = spawn(process.execPath, childArgs, {
      cwd: stRoot,
      stdio: "inherit",
      env: process.env,
    });

    let shuttingDown = false;
    child.once("exit", (code, signal) => {
      if (!shuttingDown) {
        console.error(`[st-edge-proxy] upstream SillyTavern exited unexpectedly (code=${code}, signal=${signal})`);
        process.exit(code ?? 1);
      }
    });

    const shutdown = (sig) => {
      if (shuttingDown) return;
      shuttingDown = true;
      if (child && !child.killed) {
        child.kill(sig);
      }
      setTimeout(() => process.exit(0), 5000).unref();
      if (child) {
        child.once("exit", () => process.exit(0));
      } else {
        process.exit(0);
      }
    };
    process.on("SIGTERM", () => shutdown("SIGTERM"));
    process.on("SIGINT", () => shutdown("SIGINT"));

    const ready = await waitForUpstreamReady(upstreamPort, 60000);
    if (!ready) {
      console.error(`[st-edge-proxy] upstream SillyTavern on 127.0.0.1:${upstreamPort} did not become healthy within 60s`);
      shutdown("SIGTERM");
      return;
    }
  }

  const { server, bundle } = createEdgeProxyServer({
    stRoot,
    upstreamHost: "127.0.0.1",
    upstreamPort,
    configPath,
  });

  server.listen(port, "127.0.0.1", () => {
    console.log(
      `[st-edge-proxy] listening on http://127.0.0.1:${port} -> upstream 127.0.0.1:${upstreamPort} `
      + `(st=${bundle.stVersion}, bundledCss=${bundle.bundledCssCount}, preloads=${bundle.modulePreloadCount})`,
    );
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error("[st-edge-proxy] fatal:", error);
    process.exit(1);
  });
}
