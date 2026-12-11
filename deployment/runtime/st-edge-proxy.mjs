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
const MAX_MODULE_PRELOADS = 24;
const MAX_IMPORT_DEPTH = 2;
const MAX_TELEMETRY_BODY_BYTES = 64 * 1024;
const MAX_TELEMETRY_LOG_BYTES = 2 * 1024 * 1024;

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

// Paint an immediate dark splash + CSS spinner on #preloader from 0ms so slow tunnels / WebKit cold boots never look like a dead black screen.
// SillyTavern's action-loader.js removes #preloader completely once boot finishes.
const INSTANT_PRELOADER_STYLE = `<style id="nora-edge-preloader">
@keyframes noraEdgeSpin{to{transform:rotate(360deg)}}
#preloader{position:fixed;inset:0;z-index:999999;background-color:#242425;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px}
#preloader::before{content:"";width:32px;height:32px;border-radius:50%;border:3px solid rgba(255,255,255,0.16);border-top-color:rgba(255,255,255,0.82);animation:noraEdgeSpin .85s linear infinite}
#preloader::after{content:"Loading SillyTavern...";color:rgba(255,255,255,0.68);font:500 13px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;letter-spacing:.02em}
</style>`;

const BOOT_TELEMETRY_SCRIPT = `<script id="nora-edge-telemetry">(function(){try{
var sid=Math.random().toString(36).slice(2,10),t0=Date.now(),sent={},done=false,longTasks=[],apis=[],inflight={},errs=[];
var bootCache={},bootExp=Date.now()+20000,bootActive=true;
var READ_ONLY_POSTS={"/api/settings/get":1,"/api/secrets/read":1,"/api/characters/all":1,"/api/groups/all":1,"/api/backgrounds/all":1,"/api/backgrounds/folders":1,"/api/image-metadata/all":1,"/api/avatars/get":1,"/api/sd/comfy/workflows":1,"/api/speech/elevenlabs/voices":1,"/api/characters/get":1,"/api/chats/get":1,"/api/worldinfo/get":1,"/_liveware/usage":1,"/cdn-cgi/rum":1};
function r(n){return typeof n==="number"&&isFinite(n)?Math.round(n):null;}
function recErr(kind,msg,src){if(errs.length>=10)return;errs.push({k:kind,m:String(msg||"").slice(0,220),s:String(src||"").slice(0,120),t:r(performance.now())});}
try{window.addEventListener("error",function(ev){recErr("err",ev&&(ev.message||(ev.error&&ev.error.message)),ev&&ev.filename);});window.addEventListener("unhandledrejection",function(ev){var reason=ev&&ev.reason;recErr("rej",(reason&&reason.message)||String(reason||""),"");});}catch(e){}
function cleanPath(u){try{var p=new URL(u,location.href);if(p.pathname==="/thumbnail"){var ty=p.searchParams.get("type")||"";return ty?"/thumbnail?type="+ty:"/thumbnail";}return p.pathname;}catch(e){return String(u||"").split("?")[0].slice(0,120);}}
function normBody(b){if(b===undefined||b===null||b==="")return "";if(typeof b!=="string")return null;var t=b.trim();if(!t||t==="{}"||t==="null")return "";return t;}
function cacheKey(m,cp,b){return m+" "+cp+"|"+b;}
function clearBootCache(){bootActive=false;bootCache={};}
function bucket(p,it){if(p.indexOf("/__nora_edge/")===0)return"bootCss";if(p.indexOf("/scripts/extensions/third-party/")===0)return"extensions";if(p==="/script.js"||p.indexOf("/scripts/")===0)return"jsModules";if(p.indexOf("/lib/")===0)return"libs";if(p.indexOf("/locales/")===0)return"locales";if(p.indexOf("/webfonts/")===0)return"fonts";if(p.indexOf("/api/")===0||p==="/csrf-token"||p==="/version"||it==="fetch"||it==="xmlhttprequest")return"api";if(p.indexOf("/img/")===0||p.indexOf("/backgrounds/")===0||p.indexOf("/User")===0||p.indexOf("/thumbnail")===0)return"images";if(p.indexOf("/css/")===0||p==="/style.css")return"css";return"other";}
function isApiTrackable(cp,m){return cp.indexOf("/api/")===0||cp==="/csrf-token"||cp==="/version"||cp.indexOf("/locales/")===0||m!=="GET";}
try{if(typeof PerformanceObserver==="function"){var po=new PerformanceObserver(function(l){var es=l.getEntries();for(var i=0;i<es.length&&longTasks.length<40;i++){longTasks.push({s:r(es[i].startTime),d:r(es[i].duration)});}});po.observe({type:"longtask",buffered:true});}}catch(e){}
var ofetch=window.fetch;
function prefetchEntry(m,cp,bodyStr,hdrs,reusable){
  var nb=normBody(bodyStr||"");if(nb===null)return null;
  var key=cacheKey(m,cp,nb);if(bootCache[key])return bootCache[key].p;
  var opts={method:m,credentials:"same-origin",headers:hdrs||{}};
  if(m==="POST"&&bodyStr!==null)opts.body=bodyStr;
  var p=ofetch.call(window,cp,opts).then(function(res){
    if(!res||!res.ok)return null;
    var ct=res.headers.get("content-type")||"application/json; charset=utf-8";
    return res.text().then(function(txt){return {txt:txt,ct:ct,status:res.status};},function(){return null;});
  },function(){return null;});
  bootCache[key]={p:p,reusable:!!reusable};
  return p;
}
try{
  if(typeof ofetch==="function"&&(location.pathname==="/"||location.pathname==="/index.html")){
    // Kick off independent read-only boot APIs in parallel over HTTP/2 while JS parses
    prefetchEntry("GET","/version",null,{},false);
    prefetchEntry("GET","/api/extensions/discover",null,{},false);
    var csrfP=prefetchEntry("GET","/csrf-token",null,{},false);
    if(csrfP){
      csrfP.then(function(info){
        if(!bootActive||!info||!info.txt)return;
        var tok="";try{tok=(JSON.parse(info.txt)||{}).token||"";}catch(e){}
        if(!tok)return;
        var jh={"Content-Type":"application/json","X-CSRF-Token":tok};
        // Only prefetch critical boot APIs so slow 4-stream tunnels aren't starved by secondary background scans
        prefetchEntry("POST","/api/settings/get","{}",jh,true);
        prefetchEntry("POST","/api/characters/all","{}",jh,false);
      });
    }
  }
}catch(e){}
try{if(typeof ofetch==="function"){window.fetch=function(inp,init){
  var u=typeof inp==="string"?inp:(inp&&inp.url)||"";var cp=cleanPath(u);
  if(cp==="/__nora_edge/telemetry")return ofetch.apply(this,arguments);
  var m=String((init&&init.method)||(inp&&inp.method)||"GET").toUpperCase();
  if(bootActive&&m!=="GET"&&cp.indexOf("/api/")===0&&!READ_ONLY_POSTS[cp]){if(cp==="/api/settings/save"){delete bootCache[cacheKey("POST","/api/settings/get","")];}else{clearBootCache();}}
  if(bootActive&&!done&&Date.now()<bootExp){
    var nb=normBody(init&&init.body);
    if(nb!==null){
      var key=cacheKey(m,cp,nb);
      var hit=bootCache[key];
      if(hit){
        if(!hit.reusable)delete bootCache[key];
        var stHit=performance.now();
        return hit.p.then(function(info){
          if(info&&info.txt!==undefined){
            if(apis.length<120)apis.push({p:cp,m:m,st:info.status,s:r(stHit),d:r(performance.now()-stHit),sz:info.txt.length,dedup:1});
            return new Response(info.txt,{status:info.status,headers:{"Content-Type":info.ct,"X-Nora-Edge-Prefetch":"1"}});
          }
          return ofetch.apply(window,[inp,init]);
        });
      }
    }
  }
  if(done)return ofetch.apply(this,arguments);
  if(!isApiTrackable(cp,m))return ofetch.apply(this,arguments);
  var st=performance.now(),id=cp+"#"+apis.length;inflight[id]={p:cp,m:m,s:r(st)};
  return ofetch.apply(this,arguments).then(function(res){delete inflight[id];if(apis.length<120)apis.push({p:cp,m:m,st:res.status,s:r(st),d:r(performance.now()-st),sz:Number(res.headers&&res.headers.get("content-length"))||null});return res;},function(err){delete inflight[id];if(apis.length<120)apis.push({p:cp,m:m,st:0,s:r(st),d:r(performance.now()-st),err:1});throw err;});
};}}catch(e){}
try{var xo=XMLHttpRequest.prototype.open,xs=XMLHttpRequest.prototype.send;XMLHttpRequest.prototype.open=function(m,u){this.__ne={m:String(m||"GET").toUpperCase(),p:cleanPath(u)};return xo.apply(this,arguments);};XMLHttpRequest.prototype.send=function(){if(!done&&this.__ne&&this.__ne.p!=="/__nora_edge/telemetry"&&isApiTrackable(this.__ne.p,this.__ne.m)){var meta=this.__ne,st=performance.now(),id=meta.p+"#x"+apis.length;inflight[id]={p:meta.p,m:meta.m,s:r(st)};this.addEventListener("loadend",function(){delete inflight[id];if(apis.length<120)apis.push({p:meta.p,m:meta.m,st:this.status,s:r(st),d:r(performance.now()-st),sz:Number(this.getResponseHeader&&this.getResponseHeader("content-length"))||null});});}return xs.apply(this,arguments);};}catch(e){}
function collect(stage,readyMs){
  var nav=(performance.getEntriesByType&&performance.getEntriesByType("navigation")||[])[0]||{};
  var paints={};try{var pe=performance.getEntriesByType("paint")||[];for(var i=0;i<pe.length;i++)paints[pe[i].name]=r(pe[i].startTime);}catch(e){}
  var resList=[];try{resList=performance.getEntriesByType("resource")||[];}catch(e){}
  var buckets={},slow=[],totalXfer=0,totalDec=0,cachedCount=0;
  for(var i=0;i<resList.length;i++){
    var e=resList[i],cp=cleanPath(e.name);if(cp==="/__nora_edge/telemetry")continue;
    var b=bucket(cp,e.initiatorType),xfer=e.transferSize||0,dec=e.decodedBodySize||0,isC=(e.transferSize===0&&dec>0);
    if(isC)cachedCount++;totalXfer+=xfer;totalDec+=dec;
    var bk=buckets[b]||(buckets[b]={n:0,c:0,xfer:0,dec:0,s0:null,e1:0,sumD:0});
    bk.n++;if(isC)bk.c++;bk.xfer+=xfer;bk.dec+=dec;bk.sumD+=e.duration||0;
    if(bk.s0===null||e.startTime<bk.s0)bk.s0=r(e.startTime);
    if(e.responseEnd>bk.e1)bk.e1=r(e.responseEnd);
    slow.push({p:cp,t:e.initiatorType,s:r(e.startTime),w:r(e.responseStart-e.requestStart),dl:r(e.responseEnd-e.responseStart),d:r(e.duration),xfer:xfer,dec:dec,c:isC?1:0});
  }
  for(var k in buckets)buckets[k].sumD=r(buckets[k].sumD);
  slow.sort(function(a,b){return (b.d||0)-(a.d||0);});
  var ltSum=0,ltMax=0;for(var j=0;j<longTasks.length;j++){ltSum+=longTasks[j].d||0;if((longTasks[j].d||0)>ltMax)ltMax=longTasks[j].d||0;}
  var conn=navigator.connection||{};
  return {
    sid:sid,stage:stage,t0:t0,nowMs:r(performance.now()),readyMs:readyMs,
    vw:window.innerWidth,vh:window.innerHeight,dpr:window.devicePixelRatio||1,
    net:{type:conn.effectiveType||null,rtt:conn.rtt||null,dl:conn.downlink||null},
    nav:{proto:nav.nextHopProtocol||null,dns:r(nav.domainLookupEnd-nav.domainLookupStart),tcp:r(nav.connectEnd-nav.connectStart),tls:nav.secureConnectionStart>0?r(nav.connectEnd-nav.secureConnectionStart):0,ttfb:r(nav.responseStart-nav.requestStart),htmlDl:r(nav.responseEnd-nav.responseStart),domInteractive:r(nav.domInteractive),dcl:r(nav.domContentLoadedEventEnd),load:r(nav.loadEventEnd),xfer:nav.transferSize||0},
    paints:paints,
    res:{total:resList.length,cached:cachedCount,xfer:totalXfer,dec:totalDec,buckets:buckets},
    slowTop25:slow.slice(0,25),
    apis:apis.slice(0,80),
    inflight:Object.keys(inflight).map(function(k){return inflight[k];}).slice(0,15),
    errs:errs.slice(0,10),
    longTasks:{n:longTasks.length,sum:ltSum,max:ltMax,top:longTasks.slice().sort(function(a,b){return (b.d||0)-(a.d||0);}).slice(0,10)}
  };
}
function send(stage,readyMs){
  if(sent[stage])return;sent[stage]=1;
  var body=JSON.stringify(collect(stage,readyMs));
  try{if(navigator.sendBeacon&&navigator.sendBeacon("/__nora_edge/telemetry",new Blob([body],{type:"application/json"})))return;}catch(e){}
  try{if(typeof ofetch==="function")ofetch("/__nora_edge/telemetry",{method:"POST",headers:{"Content-Type":"application/json"},body:body,keepalive:true});}catch(e){}
}
function isHidden(){var el=document.getElementById("preloader");if(!el)return true;if(el.style.display==="none"||el.hidden)return true;try{var cs=getComputedStyle(el);return cs.display==="none"||cs.visibility==="hidden"||parseFloat(cs.opacity)===0;}catch(e){return false;}}
var seenPre=false,timer=null,obs=null;
function check(){if(done)return;var el=document.getElementById("preloader");if(el)seenPre=true;if(seenPre&&isHidden()){done=true;clearBootCache();var ms=r(performance.now());if(timer)clearInterval(timer);if(obs)try{obs.disconnect();}catch(e){}setTimeout(function(){send("ready",ms);},200);}}
document.addEventListener("DOMContentLoaded",function(){check();try{var el=document.getElementById("preloader");if(el&&typeof MutationObserver==="function"){obs=new MutationObserver(check);obs.observe(el,{attributes:true,attributeFilter:["style","class","hidden"]});if(el.parentNode)obs.observe(el.parentNode,{childList:true});}}catch(e){}});
timer=setInterval(check,150);
setTimeout(function(){if(!done)send("checkpoint_10s",null);},10000);
setTimeout(function(){if(!done)send("checkpoint_25s",null);},25000);
setTimeout(function(){if(timer)clearInterval(timer);clearBootCache();},120000);
window.addEventListener("pagehide",function(){if(!done)send("pagehide",null);});
}catch(e){}})();</script>`;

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

  // Bundle classic synchronous <script src="lib/..."> tags in body into one immutable pre-compressed JS bundle
  // so WKWebView / remote tunnels don't issue 14-26 serial/duplicate blocking requests before DOMContentLoaded.
  let bootLibsPath = null;
  let bootLibsVariants = null;
  let bundledLibsCount = 0;
  let transformedBody = bodyPart;
  const classicLibScriptRegex = /<script\b([^>]*)>\s*<\/script>/gi;
  const libChunks = [];
  const bundledLibSrcs = new Set();
  let sm;
  while ((sm = classicLibScriptRegex.exec(bodyPart)) !== null) {
    const attrs = sm[1] || "";
    if (/\b(?:type|async|defer|nomodule)\s*(?:=|\b)/i.test(attrs)) continue;
    const srcMatch = attrs.match(/\bsrc\s*=\s*["']([^"']+)["']/i);
    if (!srcMatch) continue;
    const src = srcMatch[1].trim();
    if (!src || src.startsWith("http:") || src.startsWith("https:") || src.startsWith("//") || src.includes("?")) continue;
    const cleanRel = src.replace(/^\/+/, "");
    if (!cleanRel.startsWith("lib/") || !cleanRel.endsWith(".js") || cleanRel.includes("..") || cleanRel.includes("\\")) continue;
    const absPath = path.resolve(publicRoot, cleanRel);
    if (!absPath.startsWith(publicRoot + path.sep)) continue;
    let stat;
    try {
      stat = fs.lstatSync(absPath);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_SINGLE_CACHE_FILE_BYTES) continue;
    } catch {
      continue;
    }
    const rawJs = fs.readFileSync(absPath, "utf8")
      .replace(/^\uFEFF/, "")
      .replace(/^\/\/[#@]\s*sourceMappingURL=.*$/gm, "");
    libChunks.push(`/* ${cleanRel} */\n${rawJs}`);
    bundledLibSrcs.add(src);
    bundledLibsCount += 1;
  }

  if (libChunks.length > 0) {
    const combinedLibs = Buffer.from(`${libChunks.join("\n;\n")}\n`, "utf8");
    const libsHash = crypto.createHash("sha256").update(combinedLibs).digest("hex").slice(0, 12);
    bootLibsPath = `/__nora_edge/libs.${stVersion}.${libsHash}.js`;
    bootLibsVariants = precompress(combinedLibs, true);

    let insertedLibsTag = false;
    transformedBody = transformedBody.replace(classicLibScriptRegex, (tag, attrs) => {
      if (/\b(?:type|async|defer|nomodule)\s*(?:=|\b)/i.test(attrs || "")) return tag;
      const srcMatch = (attrs || "").match(/\bsrc\s*=\s*["']([^"']+)["']/i);
      if (!srcMatch || !bundledLibSrcs.has(srcMatch[1].trim())) return tag;
      if (!insertedLibsTag) {
        insertedLibsTag = true;
        return `<script src="${bootLibsPath}"></script>`;
      }
      return "";
    });
  }

  transformedHead = `${transformedHead}\n    ${INSTANT_PRELOADER_STYLE}\n    ${BOOT_TELEMETRY_SCRIPT}\n    ${preloadTags}\n`;
  const finalHtml = `${transformedHead}${transformedBody}`;
  const htmlVariants = precompress(finalHtml, true);

  return {
    stVersion,
    publicRoot,
    authEnabled: detectAuthEnabled(configPath),
    bootCssPath,
    bootCssVariants,
    bootLibsPath,
    bootLibsVariants,
    bundledCssCount: bundledHrefs.size,
    bundledLibsCount,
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
  if (urlPath.startsWith("/lib/") || urlPath.startsWith("/webfonts/") || urlPath.startsWith("/img/") || urlPath.startsWith("/locales/")) {
    return "public, max-age=604800, immutable";
  }
  if (urlPath === "/script.js" || urlPath === "/style.css" || urlPath.startsWith("/scripts/") || urlPath.startsWith("/css/")) {
    return "public, max-age=86400, stale-while-revalidate=604800";
  }
  return null;
}

function appendTelemetryRecord(logPath, record) {
  if (!logPath) return;
  try {
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
    try {
      const stat = fs.statSync(logPath);
      if (stat.size >= MAX_TELEMETRY_LOG_BYTES) {
        fs.renameSync(logPath, `${logPath}.1`);
      }
    } catch {
      // file does not exist yet
    }
    fs.appendFileSync(logPath, `${JSON.stringify(record)}\n`, { encoding: "utf8", mode: 0o644 });
  } catch {
    // never disrupt proxy serving due to telemetry I/O
  }
}

function shouldLogServerReq(urlPath, totalMs) {
  if (totalMs >= 150) return true;
  return (
    urlPath === "/"
    || urlPath.startsWith("/__nora_edge/boot.")
    || urlPath === "/csrf-token"
    || urlPath === "/api/settings/get"
    || urlPath === "/api/characters/all"
    || urlPath.startsWith("/api/extensions/")
  );
}

export function createEdgeProxyServer({
  stRoot,
  upstreamHost = "127.0.0.1",
  upstreamPort,
  configPath = null,
  telemetryLogPath = null,
}) {
  const bundle = buildEdgeBundle(stRoot, { configPath });
  const resolvedTelemetryPath = telemetryLogPath
    || (configPath ? path.join(path.dirname(path.resolve(configPath)), "logs", "edge-telemetry.jsonl") : null);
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

  function proxyHttp(req, res, urlPath) {
    const started = performance.now();
    let ttfbMs = null;
    let resBytes = 0;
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
        ttfbMs = Math.round(performance.now() - started);
        res.writeHead(upstreamRes.statusCode || 502, upstreamRes.headers);
        upstreamRes.on("data", (chunk) => { resBytes += chunk.length; });
        upstreamRes.on("end", () => {
          const totalMs = Math.round(performance.now() - started);
          if (shouldLogServerReq(urlPath, totalMs)) {
            appendTelemetryRecord(resolvedTelemetryPath, {
              ts: new Date().toISOString(),
              type: "server_req",
              edge: "upstream",
              method: req.method || "GET",
              path: urlPath,
              status: upstreamRes.statusCode || 502,
              ttfbMs,
              totalMs,
              bytes: resBytes,
            });
          }
        });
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

  function handleTelemetryPost(req, res) {
    let size = 0;
    const chunks = [];
    let aborted = false;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_TELEMETRY_BODY_BYTES) {
        aborted = true;
        if (!res.headersSent) {
          res.writeHead(413, { "Content-Type": "text/plain; charset=utf-8" });
          res.end("Payload too large");
        }
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (aborted) return;
      try {
        const raw = Buffer.concat(chunks).toString("utf8");
        const payload = JSON.parse(raw);
        if (payload && typeof payload === "object" && !Array.isArray(payload)) {
          appendTelemetryRecord(resolvedTelemetryPath, {
            ts: new Date().toISOString(),
            type: "client_boot",
            stVersion: bundle.stVersion,
            ua: String(req.headers["user-agent"] || "").slice(0, 200),
            ...payload,
          });
        }
      } catch {
        // ignore malformed telemetry
      }
      res.writeHead(204, { "Cache-Control": "no-store" });
      res.end();
    });
    req.on("error", () => {
      if (!res.headersSent) {
        res.writeHead(400);
        res.end();
      }
    });
  }

  const server = http.createServer(async (req, res) => {
    try {
      const method = req.method || "GET";
      const parsed = new URL(req.url || "/", "http://127.0.0.1");
      const urlPath = parsed.pathname;

      if (method === "POST" && urlPath === "/__nora_edge/telemetry") {
        handleTelemetryPost(req, res);
        return;
      }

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

        // 1b. Serve bundled classic lib JS from memory
        if (bundle.bootLibsPath && urlPath === bundle.bootLibsPath && bundle.bootLibsVariants) {
          const chosen = selectEncoding(req.headers["accept-encoding"], bundle.bootLibsVariants);
          const headers = {
            "Content-Type": "application/javascript; charset=utf-8",
            "Content-Length": String(chosen.body.length),
            "Cache-Control": "public, max-age=31536000, immutable",
            Vary: "Accept-Encoding",
            "X-Content-Type-Options": "nosniff",
            "X-Nora-Edge": "boot-libs",
          };
          if (chosen.encoding) headers["Content-Encoding"] = chosen.encoding;
          res.writeHead(200, headers);
          if (method === "HEAD") res.end();
          else res.end(chosen.body);
          return;
        }

        // 2. Serve accelerated root HTML (only when auth/login gate is disabled).
        // Ignore query strings on `/` because ST always sends public/index.html
        // while mobile / Liveware wrappers often append query params.
        if (!bundle.authEnabled && (urlPath === "/" || urlPath === "/index.html")) {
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
          appendTelemetryRecord(resolvedTelemetryPath, {
            ts: new Date().toISOString(),
            type: "server_req",
            edge: "html",
            method,
            path: urlPath,
            hasQuery: Boolean(parsed.search),
            status: 200,
            ttfbMs: 0,
            totalMs: 0,
            bytes: chosen.body.length,
          });
          return;
        }

        // 3. Serve immutable ST core static assets from RAM cache
        if (await tryServeCoreStatic(req, res, urlPath)) {
          return;
        }
      }

      // 4. Transparent pass-through for all APIs, dynamic assets, third-party extensions, and writes
      proxyHttp(req, res, urlPath);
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
      + `(st=${bundle.stVersion}, bundledCss=${bundle.bundledCssCount}, bundledLibs=${bundle.bundledLibsCount}, preloads=${bundle.modulePreloadCount})`,
    );
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error("[st-edge-proxy] fatal:", error);
    process.exit(1);
  });
}
