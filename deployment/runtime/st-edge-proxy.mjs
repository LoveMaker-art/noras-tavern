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
 *    - Injects declarative W3C <script type="importmap" id="nora-edge-importmap"> with
 *      per-file 10-hex SHA-256 ?v=<h10> URLs for all core & third-party ES modules;
 *    - Injects immediate dark loading indicator on #preloader to eliminate white screen;
 *    - Injects fingerprinted <link rel="modulepreload"> for core ES module graph;
 *    - Serves ST core static assets, /lib.js, and third-party extensions from RAM cache
 *      with 1y immutable on exact ?v=<10hex>, no-store on mismatched 10-hex, and tiered
 *      must-revalidate/7d-immutable on bare paths, plus fingerprinted SW /__nora_edge/sw.<tag>.js.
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
import { createStoryLedgerEngine, inferStateRoot } from "./nora-ledger/index.mjs";
import { createTelemetryCollector } from "./st-telemetry.mjs";
import { ensureDefaultVanillaStApi } from "./vanilla-st-default-api.mjs";

const MAX_RAM_CACHE_BYTES = 32 * 1024 * 1024;
const MAX_EXT_RAM_CACHE_BYTES = 16 * 1024 * 1024;
const MAX_SINGLE_CACHE_FILE_BYTES = 4 * 1024 * 1024;
const MAX_BOOT_PACK_FILE_BYTES = 256 * 1024;
const MAX_EXT_PRELOAD_FILE_BYTES = 250 * 1024;
const MAX_SW_SEED_CORE_SCRIPT_BYTES = 1024 * 1024;
const MAX_SW_SEED_TOTAL_BYTES = 12 * 1024 * 1024;
const MAX_EXT_MODULE_PRELOADS = 40;
const MAX_CORE_PRELOAD_FILE_BYTES = 120 * 1024;
const MAX_MODULE_PRELOADS = 16;
const MAX_IMPORT_DEPTH = 2;
const MAX_TELEMETRY_BODY_BYTES = 64 * 1024;
const MAX_LEDGER_BODY_BYTES = 64 * 1024;
const MAX_LEDGER_LARGE_BODY_BYTES = 512 * 1024;
const LEDGER_ROUTE_PREFIX = "/__nora_edge/ledger/";
const MAX_TELEMETRY_LOG_BYTES = 2 * 1024 * 1024;
const MAX_STREAM_SNIFF_BYTES = 32;
const MAX_RECENT_GENERATION_ACTIVITIES = 10;
const MAX_ACTIVE_GENERATION_ACTIVITIES = 64;
const GENERATION_ACTIVITY_PATH = "/__nora_edge/generation-activity";
const STREAM_SNIFF_PATHS = new Set([
  "/api/backends/chat-completions/generate",
  "/api/backends/text-completions/generate",
]);
const SSE_FRAME_START_RE = /^(?:data:|event:|id:|retry:|:)/;
const LEGACY_SW_PATH = "/nora-edge-sw.js";
const THIRD_PARTY_EXT_PREFIX = "/scripts/extensions/third-party/";
const VERSION_HASH10_QUERY_RE = /^\?v=([0-9a-f]{10})$/;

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

// Paint an understated dark splash + minimal CSS spinner on #preloader from 0ms so slow tunnels / WebKit cold boots
// never look like a dead black screen, and hide our pseudo-element immediately once SillyTavern mounts its own #loader
// so users never see two overlapping loading animations.
const INSTANT_PRELOADER_STYLE = `<style id="nora-edge-preloader">
@keyframes noraEdgeSpin{to{transform:rotate(360deg)}}
@keyframes noraEdgeHintIn{from{opacity:0;transform:translateY(4px)}to{opacity:1;transform:translateY(0)}}
body>#preloader{position:fixed;inset:0;z-index:999999;background-color:#242425;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px}
body>#preloader::before{content:"";width:28px;height:28px;border-radius:50%;border:2.5px solid rgba(255,255,255,0.14);border-top-color:rgba(255,255,255,0.72);animation:noraEdgeSpin .85s linear infinite}
body>#preloader::after{content:var(--nora-loading-label,"正在连接 SillyTavern…");color:rgba(255,255,255,0.68);font:400 13px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;letter-spacing:0.02em}
body:has(#loader)>#preloader::before,body>#preloader.nora-st-loader-active::before,body:has(#loader)>#preloader::after,body>#preloader.nora-st-loader-active::after{display:none!important;animation:none!important}
#nora-edge-boot-hint{position:fixed;left:50%;transform:translateX(-50%);bottom:max(16vh,calc(48px + env(safe-area-inset-bottom,0px)));width:min(340px,calc(100vw - 40px));display:flex;flex-direction:column;align-items:center;gap:6px;text-align:center;pointer-events:none;z-index:1000000;box-sizing:border-box}
#nora-edge-boot-hint .nora-edge-hint-line{color:rgba(255,255,255,0.62);font:400 12px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;letter-spacing:0.01em;animation:noraEdgeHintIn .4s ease-out both}
#nora-edge-boot-hint .nora-edge-hint-line.nora-edge-hint-l2{color:rgba(255,255,255,0.82)}
</style>`;

// Lift SillyTavern mobile bottom safe-area support beyond upstream iOS-only (-webkit-touch-callout + body.PWA) rules
// so real OS env(safe-area-inset-bottom) works across Android/iOS containers while never adding padding on gesture-nav phones.
const MOBILE_SAFE_AREA_STYLE = `<style id="nora-edge-mobile-safe-area">
:root{
  --nora-env-safe-bottom: env(safe-area-inset-bottom, 0px);
  --nora-fallback-safe-bottom: 0px;
  --nora-safe-bottom-override: 0px;
  --nora-safe-bottom: max(var(--nora-env-safe-bottom), var(--nora-fallback-safe-bottom), var(--nora-safe-bottom-override));
  --nora-safe-bottom-active: var(--nora-safe-bottom);
}
html.nora-kb-open{--nora-safe-bottom-active: 0px;}
#main-API-selector-block{display:none!important;}
@media screen and (max-width: 1000px){
  #sheld, body.PWA #sheld{padding-bottom: var(--nora-safe-bottom-active) !important;box-sizing: border-box;}
  #chat{max-height: calc(100dvh - var(--topBarBlockSize, 40px) - var(--bottomFormBlockSize, 60px) - var(--nora-safe-bottom-active)) !important;}
  #extensionsMenu, #options .options-content{max-height: calc(100dvh - (2 * var(--bottomFormBlockSize, 60px) + 10px) - var(--nora-safe-bottom-active)) !important;}
  dialog.popup{max-height: calc(100dvh - 2em - var(--nora-safe-bottom-active)) !important;}
  #left-nav-panel, #right-nav-panel, #character_popup, #world_popup, .drawer-content{padding-bottom: calc(12px + var(--nora-safe-bottom-active)) !important;}
}
</style>`;

// Probe real env(safe-area-inset-bottom) and apply a bounded fallback ONLY when Android embedded/WebView screen
// geometry objectively proves a persistent 3-button nav bar, while collapsing to 0px when the soft keyboard opens.
const MOBILE_SAFE_AREA_SCRIPT = `<script id="nora-edge-mobile-safe-area">(function(){try{
if(window.__noraEdgeMobileSafeAreaLoaded)return;window.__noraEdgeMobileSafeAreaLoaded=1;
var docEl=document.documentElement;if(!docEl||!docEl.style)return;
var probe=null,kbOpen=false,pendingOrientReset=false;
function parseOverridePx(raw){
  if(raw===null||raw===undefined)return null;
  var s=String(raw).trim();if(!s||!/^\\d+(?:\\.\\d+)?$/.test(s))return null;
  var n=Number(s);if(!isFinite(n)||n<0||n>120)return null;
  return Math.round(n);
}
function getSearchParams(){
  try{return new URLSearchParams((location&&location.search)||"");}catch(e){return null;}
}
function readExplicitOverride(sp){
  if(sp&&sp.has("safeBottom")){
    var qv=parseOverridePx(sp.get("safeBottom"));
    if(qv!==null)return qv;
  }
  try{
    if(typeof localStorage!=="undefined"&&localStorage&&typeof localStorage.getItem==="function"){
      var sv=parseOverridePx(localStorage.getItem("nora_safe_bottom_px"));
      if(sv!==null)return sv;
    }
  }catch(e){}
  return null;
}
function measureEnvBottom(){
  try{
    var host=document.body||docEl;
    if(!host||!document.createElement||typeof getComputedStyle!=="function")return 0;
    if(!probe){
      probe=document.createElement("div");
      probe.id="nora-safe-area-probe";
      if(typeof probe.setAttribute==="function")probe.setAttribute("aria-hidden","true");
      probe.style.cssText="position:fixed;left:-9999px;bottom:0;width:0;height:0;padding-bottom:env(safe-area-inset-bottom,0px);pointer-events:none;visibility:hidden;border:0;margin:0;";
      host.appendChild(probe);
    }else if(document.body&&probe.parentNode!==document.body){
      document.body.appendChild(probe);
    }else if(!probe.parentNode){
      host.appendChild(probe);
    }
    var cs=getComputedStyle(probe);
    var val=cs?(cs.paddingBottom||(typeof cs.getPropertyValue==="function"?cs.getPropertyValue("padding-bottom"):"")):"";
    var px=parseFloat(val);
    return isFinite(px)&&px>0?px:0;
  }catch(e){return 0;}
}
function isEmbeddedAndroid(sp){
  var ua=(navigator&&navigator.userAgent)||"";
  if(!/Android/i.test(ua))return false;
  var isWebView=/;\\s*wv\\b/i.test(ua)||/\\bVersion\\/[\\d.]+\\s+Chrome\\//i.test(ua);
  var inIframe=false;
  try{inIframe=window.self!==window.top;}catch(e){inIframe=true;}
  var host=(location&&location.hostname)?String(location.hostname).toLowerCase():"";
  var isLivewareHost=/(?:^|\\.)apps\\.clawling\\.[a-z0-9.-]+$/i.test(host);
  var hasLangAndTheme=Boolean(sp&&sp.has("lang")&&sp.has("theme"));
  return isWebView||inIframe||isLivewareHost||hasLangAndTheme;
}
function computeFallbackPx(sp,envBottom){
  if(envBottom>=8)return 0;
  if(!isEmbeddedAndroid(sp))return 0;
  var sc=window.screen||{};
  var sh=Number(sc.height)||0,sah=Number(sc.availHeight)||0,sat=Math.max(0,Number(sc.availTop)||0);
  if(!(sh>0&&sah>0))return 0;
  var totalDiff=sh-sah;
  var bottomRaw=totalDiff-sat;
  if(!(bottomRaw>=42&&totalDiff>=68))return 0;
  var isTop=true;
  try{isTop=window.self===window.top;}catch(e){isTop=false;}
  var ih=Number(window.innerHeight)||0;
  if(isTop&&ih>0&&ih<=sah-24)return 0;
  var navEst=sat>0?bottomRaw:(totalDiff-32);
  return Math.max(48,Math.min(56,Math.round(navEst+4)));
}
function syncSafeArea(){
  var sp=getSearchParams();
  var overridePx=readExplicitOverride(sp);
  if(overridePx!==null){
    docEl.style.setProperty("--nora-safe-bottom-override",overridePx+"px");
    docEl.style.setProperty("--nora-fallback-safe-bottom","0px");
    return;
  }
  docEl.style.removeProperty("--nora-safe-bottom-override");
  if(kbOpen)return;
  var envBottom=measureEnvBottom();
  var fbPx=computeFallbackPx(sp,envBottom);
  docEl.style.setProperty("--nora-fallback-safe-bottom",fbPx+"px");
}
function getViewportMetrics(){
  var vv=window.visualViewport;
  var ih=Number(window.innerHeight)||0;
  var iw=Number(window.innerWidth)||0;
  var vvh=(vv&&vv.height>0)?Number(vv.height):ih;
  var vvw=(vv&&vv.width>0)?Number(vv.width):iw;
  return {w:vvw||iw,h:vvh||ih,ih:ih||vvh,vvh:vvh||ih};
}
function getOrientKey(){
  try{
    if(screen&&screen.orientation&&typeof screen.orientation.type==="string"&&screen.orientation.type){
      return screen.orientation.type.indexOf("landscape")===0?"L":"P";
    }
  }catch(e){}
  if(screen&&screen.width>0&&screen.height>0){
    return screen.width>screen.height?"L":"P";
  }
  return (window.innerWidth||0)>(window.innerHeight||0)?"L":"P";
}
function isEditable(el){
  if(!el)return false;
  if(el.isContentEditable)return true;
  var tag=String(el.tagName||"").toUpperCase();
  if(tag==="TEXTAREA")return !el.readOnly&&!el.disabled;
  if(tag==="INPUT"){
    var t=String(el.type||"text").toLowerCase();
    if(t==="button"||t==="submit"||t==="reset"||t==="checkbox"||t==="radio"||t==="range"||t==="file"||t==="color"||t==="hidden"||t==="image")return false;
    return !el.readOnly&&!el.disabled;
  }
  return false;
}
var initMetrics=getViewportMetrics();
var lastOrient=getOrientKey();
var lastWidth=initMetrics.w,lastHeight=initMetrics.h;
var baseHeight=Math.max(initMetrics.ih,initMetrics.vvh);
function syncKeyboard(activeOverride){
  var m=getViewportMetrics();
  var orient=getOrientKey();
  if(orient!==lastOrient||(pendingOrientReset&&Math.abs(m.w-lastWidth)>40)){
    lastOrient=orient;lastWidth=m.w;lastHeight=m.h;
    baseHeight=Math.max(m.ih,m.vvh);
    pendingOrientReset=false;
  }else{
    var maxH=Math.max(m.ih,m.vvh);
    if(maxH>baseHeight)baseHeight=maxH;
    lastWidth=m.w;lastHeight=m.h;
  }
  var shrink=baseHeight>0?(baseHeight-m.h):0;
  var vvDiff=m.ih-m.vvh;
  var active=activeOverride!==undefined?activeOverride:document.activeElement;
  var open=(shrink>100)||(isEditable(active)&&vvDiff>80);
  kbOpen=Boolean(open);
  if(docEl.classList){
    if(kbOpen)docEl.classList.add("nora-kb-open");
    else docEl.classList.remove("nora-kb-open");
  }
}
function onViewportResize(){
  syncKeyboard();
  syncSafeArea();
}
function onOrientationChange(){
  var m=getViewportMetrics();
  var unchanged=(m.w===lastWidth&&m.h===lastHeight&&getOrientKey()===lastOrient);
  lastOrient=getOrientKey();
  lastWidth=m.w;lastHeight=m.h;
  baseHeight=Math.max(m.ih,m.vvh);
  pendingOrientReset=unchanged;
  syncKeyboard();
  syncSafeArea();
}
syncKeyboard();
syncSafeArea();
if(window.visualViewport&&typeof window.visualViewport.addEventListener==="function"){
  window.visualViewport.addEventListener("resize",onViewportResize);
}
window.addEventListener("resize",onViewportResize);
window.addEventListener("orientationchange",onOrientationChange);
document.addEventListener("focusin",function(ev){syncKeyboard(ev&&ev.target?ev.target:document.activeElement);});
document.addEventListener("focusout",function(ev){
  var next=(ev&&ev.relatedTarget!==undefined)?ev.relatedTarget:document.activeElement;
  syncKeyboard(next);
});
if(document.readyState==="loading"){
  document.addEventListener("DOMContentLoaded",function(){syncKeyboard();syncSafeArea();},{once:true});
}
}catch(e){}})();</script>`;

// Fix jQuery UI Tabs _isLocal() under <base href="/"> when the page URL has query parameters
// (e.g. ClawChat/Liveware ?lang=zh&theme=light). Without this, jQuery UI treats local <a href="#bg_global_tab">
// links as remote AJAX tabs, fetches GET /, and injects a duplicate index.html (#preloader + scripts) into #bg_tabs.
const JQUERY_UI_TABS_LOCAL_ANCHOR_FIX = `;(function(){try{if(window.jQuery&&jQuery.ui&&jQuery.ui.tabs&&jQuery.ui.tabs.prototype&&!jQuery.ui.tabs.prototype.__noraLocalFix){var orig=jQuery.ui.tabs.prototype._isLocal;if(typeof orig==="function"){jQuery.ui.tabs.prototype._isLocal=function(anchor){try{var raw=anchor&&anchor.getAttribute&&anchor.getAttribute("href");if(raw&&raw.charAt(0)==="#")return true;}catch(e){}return orig.apply(this,arguments);};jQuery.ui.tabs.prototype.__noraLocalFix=true;}}}catch(e){}})();`;

// Non-blocking passive reload pill shown below #top-bar ONLY when the user returns to an already-open tab
// after Nora completed a reloadRequired:true st-mcp write in the background.
// Hard invariants: zero polling, zero SSE, zero /api/settings/save interception, zero auto location.reload().
const RELOAD_NOTICE_STYLE = `<style id="nora-edge-reload-notice-style">
#nora-edge-reload-pill{position:fixed;left:50%;transform:translateX(-50%);top:calc(var(--topBarBlockSize,40px) + 8px);z-index:99990;display:inline-flex;align-items:center;gap:10px;max-width:calc(100vw - 24px);padding:6px 10px 6px 14px;border-radius:999px;background:rgba(30,30,34,0.92);color:#f4f4f6;border:1px solid rgba(255,255,255,0.16);box-shadow:0 6px 20px rgba(0,0,0,0.32);backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);font:400 13px/1.35 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;box-sizing:border-box}
#nora-edge-reload-pill .nora-edge-reload-text{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#nora-edge-reload-pill .nora-edge-reload-btn{flex-shrink:0;border:0;border-radius:999px;padding:4px 11px;background:#e2a856;color:#1b1610;font:600 12px/1.3 inherit;cursor:pointer}
#nora-edge-reload-pill .nora-edge-reload-btn:hover{filter:brightness(1.06)}
#nora-edge-reload-pill .nora-edge-reload-close{flex-shrink:0;border:0;background:transparent;color:rgba(255,255,255,0.72);font:400 16px/1 inherit;padding:2px 4px;cursor:pointer}
#nora-edge-reload-pill .nora-edge-reload-close:hover{color:#fff}
</style>`;

const RELOAD_NOTICE_SCRIPT = `<script id="nora-edge-reload-notice">(function(){try{
if(window.__noraEdgeReloadNoticeLoaded)return;window.__noraEdgeReloadNoticeLoaded=1;
var THROTTLE_MS=1500;
function readRevCookie(){
  try{
    var raw=String((document&&document.cookie)||"");
    if(!raw)return null;
    var parts=raw.split(";");
    for(var i=0;i<parts.length;i++){
      var idx=parts[i].indexOf("=");
      if(idx<=0)continue;
      if(parts[i].slice(0,idx).trim()==="nora_mcp_rev"){
        var val=parts[i].slice(idx+1).trim();
        if(/^\\d+$/.test(val)){
          var n=Number(val);
          if(isFinite(n)&&n>=0)return Math.floor(n);
        }
      }
    }
  }catch(e){}
  return null;
}
function getLocaleCopy(){
  var qLang="",savedLang="";
  try{qLang=String(new URLSearchParams((location&&location.search)||"").get("lang")||"");}catch(e){}
  try{savedLang=String((typeof localStorage!=="undefined"&&localStorage&&localStorage.getItem("language"))||"");}catch(e){}
  var eff=(savedLang||qLang||(navigator&&navigator.language)||"").toLowerCase().replace("_","-");
  if(eff.indexOf("zh-tw")===0||eff.indexOf("zh-hk")===0||eff.indexOf("zh-mo")===0||eff.indexOf("zh-hant")===0){
    return {text:"諾拉已更新酒館設定",btn:"立即重新整理",close:"關閉"};
  }
  if(eff.indexOf("zh")===0){
    return {text:"诺拉已更新酒馆配置",btn:"立即刷新",close:"关闭"};
  }
  return {text:"Nora updated tavern settings",btn:"Reload now",close:"Dismiss"};
}
var baselineRev=readRevCookie();
var dismissedRev=0;
var latestRev=baselineRev!==null?baselineRev:0;
var lastCheckAt=0;
var inFlight=false;
function removePill(){
  try{
    var el=document.getElementById("nora-edge-reload-pill");
    if(el){
      if(typeof el.remove==="function")el.remove();
      else if(el.parentNode&&typeof el.parentNode.removeChild==="function")el.parentNode.removeChild(el);
    }
  }catch(e){}
}
function showPill(rev){
  try{
    var host=document.body||document.documentElement;
    if(!host||!document.createElement)return;
    var existing=document.getElementById("nora-edge-reload-pill");
    if(existing)return;
    var copy=getLocaleCopy();
    var pill=document.createElement("div");
    pill.id="nora-edge-reload-pill";
    if(typeof pill.setAttribute==="function"){
      pill.setAttribute("id","nora-edge-reload-pill");
      pill.setAttribute("role","status");
      pill.setAttribute("aria-live","polite");
    }
    try{
      var topBar=document.getElementById("top-bar");
      if(topBar&&typeof topBar.getBoundingClientRect==="function"){
        var rect=topBar.getBoundingClientRect();
        if(rect&&isFinite(rect.bottom)&&rect.bottom>0){
          pill.style.top=Math.round(rect.bottom+8)+"px";
        }
      }
    }catch(e){}
    var span=document.createElement("span");
    span.className="nora-edge-reload-text";
    span.textContent=copy.text;
    var btn=document.createElement("button");
    btn.className="nora-edge-reload-btn";
    if(typeof btn.setAttribute==="function")btn.setAttribute("type","button");
    btn.textContent=copy.btn;
    btn.addEventListener("click",function(){
      try{if(window.location&&typeof window.location.reload==="function")window.location.reload();else if(location&&typeof location.reload==="function")location.reload();}catch(e){}
    });
    var closeBtn=document.createElement("button");
    closeBtn.className="nora-edge-reload-close";
    if(typeof closeBtn.setAttribute==="function"){
      closeBtn.setAttribute("type","button");
      closeBtn.setAttribute("aria-label",copy.close);
    }
    closeBtn.textContent="\\u00d7";
    closeBtn.addEventListener("click",function(){
      dismissedRev=Math.max(dismissedRev,latestRev,rev);
      removePill();
    });
    pill.appendChild(span);
    pill.appendChild(btn);
    pill.appendChild(closeBtn);
    host.appendChild(pill);
  }catch(e){}
}
function checkRev(silent){
  try{
    if(inFlight)return;
    var now=Date.now();
    if(!silent&&lastCheckAt>0&&(now-lastCheckAt)<THROTTLE_MS)return;
    var fn=(typeof window.fetch==="function"?window.fetch:(typeof fetch==="function"?fetch:null));
    if(!fn)return;
    lastCheckAt=now;
    inFlight=true;
    Promise.resolve(fn("/__nora_edge/rev",{cache:"no-store",credentials:"same-origin"})).then(function(res){
      if(!res||!res.ok)return null;
      return res.json();
    }).then(function(data){
      inFlight=false;
      if(!data||typeof data!=="object")return;
      var rev=Number(data.rev);
      if(!isFinite(rev)||rev<0)return;
      rev=Math.floor(rev);
      if(rev>latestRev)latestRev=rev;
      if(baselineRev===null){
        baselineRev=rev;
        return;
      }
      if(!silent&&rev>Math.max(baselineRev,dismissedRev)){
        showPill(rev);
      }
    },function(){inFlight=false;});
  }catch(e){inFlight=false;}
}
document.addEventListener("visibilitychange",function(){
  if(document.visibilityState==="visible")checkRev(false);
});
window.addEventListener("focus",function(){checkRev(false);});
window.addEventListener("pageshow",function(){checkRev(false);});
if(document.documentElement&&typeof document.documentElement.addEventListener==="function"){
  document.documentElement.addEventListener("pointerenter",function(ev){
    if(!ev||ev.pointerType!=="touch")checkRev(false);
  });
}
var lastPointerAt=Date.now();
document.addEventListener("pointerdown",function(){
  var now=Date.now(),gap=now-lastPointerAt;
  lastPointerAt=now;
  if(gap>=8000)checkRev(false);
},{passive:true});
if(baselineRev===null){
  checkRev(true);
}
}catch(e){}})();</script>`;

function buildBootTelemetryScript(bootPackPath, cacheTag, swPath) {
  const packLiteral = JSON.stringify(bootPackPath || "");
  const tagLiteral = JSON.stringify(cacheTag || "");
  const swPathLiteral = JSON.stringify(swPath || LEGACY_SW_PATH);
  return `<script id="nora-edge-telemetry">(function(){try{
if(window.__noraEdgeTelemetryLoaded)return;window.__noraEdgeTelemetryLoaded=1;
try{if(performance&&typeof performance.setResourceTimingBufferSize==="function")performance.setResourceTimingBufferSize(1000);}catch(e){}
var sid=Math.random().toString(36).slice(2,10),t0=Date.now(),sent={},done=false,longTasks=[],apis=[],inflight={},errs=[];
var bootCache={},bootExp=Date.now()+120000,bootActive=true;
var bootHints=["首次进馆正在缓存界面组件，完成后下次打开即秒进…","酒馆位于海外云端，国内直连较慢时，建议开启魔法后刷新"];
var packPath=${packLiteral},cacheTag=${tagLiteral},swUrl=${swPathLiteral},packFiles=null,packMeta=null,packP=null,packHits=0,extPreloadsAdded=false,dclFired=false,preloadedSet={},importMapCache=null,extCssMapCache=null;
var swInfo={supported:Boolean(navigator&&navigator.serviceWorker),controlled:Boolean(navigator&&navigator.serviceWorker&&navigator.serviceWorker.controller),registered:false,err:null};
var READ_ONLY_POSTS={"/api/settings/get":1,"/api/secrets/read":1,"/api/characters/all":1,"/api/groups/all":1,"/api/backgrounds/all":1,"/api/backgrounds/folders":1,"/api/image-metadata/all":1,"/api/avatars/get":1,"/api/sd/comfy/workflows":1,"/api/speech/elevenlabs/voices":1,"/api/characters/get":1,"/api/chats/get":1,"/api/worldinfo/get":1,"/api/quick-replies/save":1,"/api/tokenizers/openai/count":1,"/_liveware/usage":1,"/cdn-cgi/rum":1};
var utf8Enc=typeof TextEncoder==="function"?new TextEncoder():null;
function utf8ByteLen(s){
  if(!s)return 0;
  if(utf8Enc)return utf8Enc.encode(s).length;
  var b=0;
  for(var i=0;i<s.length;i++){
    var c=s.charCodeAt(i);
    if(c<0x80)b+=1;
    else if(c<0x800)b+=2;
    else if(c>=0xd800&&c<=0xdbff&&i+1<s.length){var n=s.charCodeAt(i+1);if(n>=0xdc00&&n<=0xdfff){b+=4;i++;continue;}b+=3;}
    else b+=3;
  }
  return b;
}
function msgUtf8Bytes(val,depth){
  if(val===null||val===undefined||depth>8)return 0;
  if(typeof val==="string")return utf8ByteLen(val);
  if(Array.isArray(val)){var as=0;for(var i=0;i<val.length;i++)as+=msgUtf8Bytes(val[i],depth+1);return as;}
  if(typeof val==="object"){var os=0;for(var k in val){if(Object.prototype.hasOwnProperty.call(val,k))os+=msgUtf8Bytes(val[k],depth+1);}return os;}
  return 0;
}
function isExactRemoteTokenizer(){
  try{if(new URLSearchParams((location&&location.search)||"").get("exactTokenizer")==="1")return true;}catch(e){}
  try{if(typeof localStorage!=="undefined"&&localStorage&&typeof localStorage.getItem==="function"&&localStorage.getItem("nora_exact_remote_tokenizer")==="1")return true;}catch(e){}
  return false;
}
function estimateOpenAiTokenCount(urlStr,rawBody){
  if(typeof rawBody!=="string"||!rawBody.trim())return null;
  var parsed;try{parsed=JSON.parse(rawBody);}catch(e){return null;}
  var list=null;
  if(Array.isArray(parsed))list=parsed;
  else if(parsed&&typeof parsed==="object")list=[parsed];
  else return null;
  for(var i=0;i<list.length;i++){if(!list[i]||typeof list[i]!=="object"||Array.isArray(list[i]))return null;}
  if(list.length===0)return 0;
  var modelStr="";
  try{modelStr=String(new URL(urlStr,location.href).searchParams.get("model")||"").toLowerCase();}catch(e){}
  var overhead=modelStr.indexOf("claude")>=0?1:3;
  var total=0;
  for(var j=0;j<list.length;j++)total+=Math.ceil(msgUtf8Bytes(list[j],0)/3.35)+overhead;
  return total;
}
function r(n){return typeof n==="number"&&isFinite(n)?Math.round(n):null;}
function recErr(kind,msg,src){if(errs.length>=10)return;errs.push({k:kind,m:String(msg||"").slice(0,220),s:String(src||"").slice(0,120),t:r(performance.now())});}
try{window.addEventListener("error",function(ev){recErr("err",ev&&(ev.message||(ev.error&&ev.error.message)),ev&&ev.filename);});window.addEventListener("unhandledrejection",function(ev){var reason=ev&&ev.reason;recErr("rej",(reason&&reason.message)||String(reason||""),"");});}catch(e){}
function cleanPath(u){try{var p=new URL(u,location.href);if(p.pathname==="/thumbnail"){var ty=p.searchParams.get("type")||"";return ty?"/thumbnail?type="+ty:"/thumbnail";}return p.pathname;}catch(e){return String(u||"").split("?")[0].slice(0,120);}}
function hasQueryStr(u){try{return Boolean(new URL(u,location.href).search);}catch(e){return String(u||"").indexOf("?")>=0;}}
function normBody(b){if(b===undefined||b===null||b==="")return "";if(typeof b!=="string")return null;var t=b.trim();if(!t||t==="{}"||t==="null")return "";return t;}
function cacheKey(m,cp,b){return m+" "+cp+"|"+b;}
function clearBootCache(){bootActive=false;bootCache={};}
function isPackEligible(cp){if(!packPath)return false;if(cp==="/locales/lang.json")return true;if(cp.indexOf("/scripts/templates/")===0&&cp.slice(-5)===".html")return true;if(cp.indexOf("/scripts/extensions/")===0&&cp.indexOf("/scripts/extensions/third-party/")!==0){return cp.slice(-14)==="/manifest.json"||cp.slice(-5)===".html"||(cp.indexOf("/locales/")>=0&&cp.slice(-5)===".json");}return false;}
function contentTypeFor(cp){if(cp.slice(-5)===".json")return "application/json; charset=utf-8";if(cp.slice(-5)===".html")return "text/html; charset=utf-8";return "text/plain; charset=utf-8";}
function bucket(p,it){if(p.indexOf("/__nora_edge/boot-pack.")===0)return"bootPack";if(p.indexOf("/__nora_edge/libs.")===0)return"bootLibs";if(p.indexOf("/__nora_edge/")===0)return"bootCss";if(p.indexOf("/scripts/extensions/third-party/")===0)return"extensions";if(p==="/script.js"||p.indexOf("/scripts/")===0)return"jsModules";if(p.indexOf("/lib/")===0)return"libs";if(p.indexOf("/locales/")===0)return"locales";if(p.indexOf("/webfonts/")===0)return"fonts";if(p.indexOf("/api/")===0||p==="/csrf-token"||p==="/version"||it==="fetch"||it==="xmlhttprequest")return"api";if(p.indexOf("/img/")===0||p.indexOf("/backgrounds/")===0||p.indexOf("/User")===0||p.indexOf("/thumbnail")===0)return"images";if(p.indexOf("/css/")===0||p==="/style.css")return"css";return"other";}
function isApiTrackable(cp,m){if(cp.indexOf("/__nora_edge/ledger")===0)return false;return cp.indexOf("/api/")===0||cp==="/csrf-token"||cp==="/version"||cp.indexOf("/locales/")===0||m!=="GET";}
function getImportMap(){if(importMapCache!==null)return importMapCache;try{var el=document.getElementById("nora-edge-importmap");if(el&&el.textContent){var parsed=JSON.parse(el.textContent);if(parsed&&parsed.imports&&typeof parsed.imports==="object"){importMapCache=parsed.imports;return importMapCache;}}}catch(e){}return null;}
function resolveModuleUrl(href){if(!href)return href;var norm=href;try{var u=new URL(href,location.origin);if(u.origin!==location.origin||u.search||u.hash)return href;norm=u.pathname;}catch(e){if(href.indexOf("?")>=0||href.indexOf("#")>=0)return href;}var map=getImportMap();if(map&&Object.prototype.hasOwnProperty.call(map,norm))return map[norm];return href;}
function getExtCssMap(){if(extCssMapCache!==null)return extCssMapCache;try{var el=document.getElementById("nora-edge-ext-cssmap");if(el&&el.textContent){var parsed=JSON.parse(el.textContent);if(parsed&&parsed.styles&&typeof parsed.styles==="object"){extCssMapCache=parsed.styles;return extCssMapCache;}}}catch(e){}return null;}
function resolveExtCssUrl(href){if(!href)return href;var s=String(href);if(s.indexOf("?")>=0||s.indexOf("#")>=0)return href;var norm=s;try{var u=new URL(s,location.origin);if(u.origin!==location.origin||u.search||u.hash)return href;norm=u.pathname;}catch(e){return href;}if(norm.indexOf("/scripts/extensions/third-party/")!==0||norm.slice(-4).toLowerCase()!==".css")return href;var map=getExtCssMap();if(map&&Object.prototype.hasOwnProperty.call(map,norm))return map[norm];return href;}
function isModuleScriptType(t){return typeof t==="string"&&t.trim().toLowerCase()==="module";}
function isExtStyleLinkRel(rel,asAttr){if(typeof rel!=="string"||!rel)return false;var tokens=rel.trim().toLowerCase().split(/\\s+/);for(var i=0;i<tokens.length;i++){if(tokens[i]==="stylesheet")return true;if(tokens[i]==="preload"&&typeof asAttr==="string"&&asAttr.trim().toLowerCase()==="style")return true;}return false;}
(function installModuleScriptNormalizer(){
  try{
    var scriptProto=typeof HTMLScriptElement!=="undefined"&&HTMLScriptElement.prototype?HTMLScriptElement.prototype:null;
    var origSrcDesc=scriptProto?Object.getOwnPropertyDescriptor(scriptProto,"src"):null;
    var origTypeDesc=scriptProto?Object.getOwnPropertyDescriptor(scriptProto,"type"):null;
    var origScriptSetAttr=scriptProto&&(typeof scriptProto.setAttribute==="function"?scriptProto.setAttribute:(typeof Element!=="undefined"&&Element.prototype&&typeof Element.prototype.setAttribute==="function"?Element.prototype.setAttribute:null));
    var origScriptGetAttr=scriptProto&&(typeof scriptProto.getAttribute==="function"?scriptProto.getAttribute:(typeof Element!=="undefined"&&Element.prototype&&typeof Element.prototype.getAttribute==="function"?Element.prototype.getAttribute:null));
    var linkProto=typeof HTMLLinkElement!=="undefined"&&HTMLLinkElement.prototype?HTMLLinkElement.prototype:null;
    var origLinkHrefDesc=linkProto?Object.getOwnPropertyDescriptor(linkProto,"href"):null;
    var origLinkRelDesc=linkProto?Object.getOwnPropertyDescriptor(linkProto,"rel"):null;
    var origLinkAsDesc=linkProto?Object.getOwnPropertyDescriptor(linkProto,"as"):null;
    var origLinkSetAttr=linkProto&&(typeof linkProto.setAttribute==="function"?linkProto.setAttribute:(typeof Element!=="undefined"&&Element.prototype&&typeof Element.prototype.setAttribute==="function"?Element.prototype.setAttribute:null));
    var origLinkGetAttr=linkProto&&(typeof linkProto.getAttribute==="function"?linkProto.getAttribute:(typeof Element!=="undefined"&&Element.prototype&&typeof Element.prototype.getAttribute==="function"?Element.prototype.getAttribute:null));
    function getScriptType(el){
      var t=origScriptGetAttr?origScriptGetAttr.call(el,"type"):null;
      if(!t&&origTypeDesc&&origTypeDesc.get)t=origTypeDesc.get.call(el);
      return t||"";
    }
    function normalizeModuleScriptEl(el){
      if(!el||typeof el.tagName!=="string"||el.tagName.toUpperCase()!=="SCRIPT")return;
      if(!isModuleScriptType(getScriptType(el)))return;
      var raw=origScriptGetAttr?origScriptGetAttr.call(el,"src"):null;
      if(!raw&&origSrcDesc&&origSrcDesc.get)raw=origSrcDesc.get.call(el);
      if(!raw||typeof raw!=="string")return;
      var mapped=resolveModuleUrl(raw);
      if(mapped&&mapped!==raw){
        if(origScriptSetAttr)origScriptSetAttr.call(el,"src",mapped);
        else if(origSrcDesc&&origSrcDesc.set)origSrcDesc.set.call(el,mapped);
        else el.src=mapped;
      }
    }
    function getLinkRel(el){
      var rVal=origLinkGetAttr?origLinkGetAttr.call(el,"rel"):null;
      if(!rVal&&origLinkRelDesc&&origLinkRelDesc.get)rVal=origLinkRelDesc.get.call(el);
      return rVal||"";
    }
    function getLinkAs(el){
      var aVal=origLinkGetAttr?origLinkGetAttr.call(el,"as"):null;
      if(!aVal&&origLinkAsDesc&&origLinkAsDesc.get)aVal=origLinkAsDesc.get.call(el);
      return aVal||"";
    }
    function normalizeExtStyleLinkEl(el){
      if(!el||typeof el.tagName!=="string"||el.tagName.toUpperCase()!=="LINK")return;
      if(!isExtStyleLinkRel(getLinkRel(el),getLinkAs(el)))return;
      var raw=origLinkGetAttr?origLinkGetAttr.call(el,"href"):null;
      if(!raw&&origLinkHrefDesc&&origLinkHrefDesc.get)raw=origLinkHrefDesc.get.call(el);
      if(!raw||typeof raw!=="string")return;
      var mapped=resolveExtCssUrl(raw);
      if(mapped&&mapped!==raw){
        if(origLinkSetAttr)origLinkSetAttr.call(el,"href",mapped);
        else if(origLinkHrefDesc&&origLinkHrefDesc.set)origLinkHrefDesc.set.call(el,mapped);
        else el.href=mapped;
      }
    }
    function normalizeAssetNode(node){
      if(!node||typeof node!=="object")return;
      try{
        var tag=typeof node.tagName==="string"?node.tagName.toUpperCase():"";
        if(tag==="SCRIPT"){normalizeModuleScriptEl(node);return;}
        if(tag==="LINK"){normalizeExtStyleLinkEl(node);return;}
        if(typeof node.querySelectorAll==="function"){
          var scripts=node.querySelectorAll('script[type][src]');
          for(var i=0;i<scripts.length;i++)normalizeModuleScriptEl(scripts[i]);
          var links=node.querySelectorAll('link[rel][href]');
          for(var j=0;j<links.length;j++)normalizeExtStyleLinkEl(links[j]);
        }
      }catch(e){}
    }
    if(scriptProto){
      if(origSrcDesc&&origSrcDesc.set&&origSrcDesc.configurable!==false){
        Object.defineProperty(scriptProto,"src",{
          configurable:true,
          enumerable:origSrcDesc.enumerable!==false,
          get:origSrcDesc.get,
          set:function(val){
            var next=val;
            if(next!==null&&next!==undefined&&isModuleScriptType(getScriptType(this))){next=resolveModuleUrl(String(next));}
            return origSrcDesc.set.call(this,next);
          }
        });
      }
      if(origTypeDesc&&origTypeDesc.set&&origTypeDesc.configurable!==false){
        Object.defineProperty(scriptProto,"type",{
          configurable:true,
          enumerable:origTypeDesc.enumerable!==false,
          get:origTypeDesc.get,
          set:function(val){
            var ret=origTypeDesc.set.call(this,val);
            if(isModuleScriptType(String(val||"")))normalizeModuleScriptEl(this);
            return ret;
          }
        });
      }
      if(typeof origScriptSetAttr==="function"){
        scriptProto.setAttribute=function(name,value){
          var lname=typeof name==="string"?name.toLowerCase():"";
          var nextVal=value;
          if(lname==="src"&&nextVal!==null&&nextVal!==undefined&&isModuleScriptType(getScriptType(this))){
            nextVal=resolveModuleUrl(String(nextVal));
          }
          var ret=origScriptSetAttr.call(this,name,nextVal);
          if(lname==="type"&&isModuleScriptType(String(nextVal||"")))normalizeModuleScriptEl(this);
          return ret;
        };
      }
    }
    if(linkProto){
      if(origLinkHrefDesc&&origLinkHrefDesc.set&&origLinkHrefDesc.configurable!==false){
        Object.defineProperty(linkProto,"href",{
          configurable:true,
          enumerable:origLinkHrefDesc.enumerable!==false,
          get:origLinkHrefDesc.get,
          set:function(val){
            var next=val;
            if(next!==null&&next!==undefined&&isExtStyleLinkRel(getLinkRel(this),getLinkAs(this))){next=resolveExtCssUrl(String(next));}
            return origLinkHrefDesc.set.call(this,next);
          }
        });
      }
      if(origLinkRelDesc&&origLinkRelDesc.set&&origLinkRelDesc.configurable!==false){
        Object.defineProperty(linkProto,"rel",{
          configurable:true,
          enumerable:origLinkRelDesc.enumerable!==false,
          get:origLinkRelDesc.get,
          set:function(val){
            var ret=origLinkRelDesc.set.call(this,val);
            if(isExtStyleLinkRel(String(val||""),getLinkAs(this)))normalizeExtStyleLinkEl(this);
            return ret;
          }
        });
      }
      if(origLinkAsDesc&&origLinkAsDesc.set&&origLinkAsDesc.configurable!==false){
        Object.defineProperty(linkProto,"as",{
          configurable:true,
          enumerable:origLinkAsDesc.enumerable!==false,
          get:origLinkAsDesc.get,
          set:function(val){
            var ret=origLinkAsDesc.set.call(this,val);
            if(isExtStyleLinkRel(getLinkRel(this),String(val||"")))normalizeExtStyleLinkEl(this);
            return ret;
          }
        });
      }
      if(typeof origLinkSetAttr==="function"){
        linkProto.setAttribute=function(name,value){
          var lname=typeof name==="string"?name.toLowerCase():"";
          var nextVal=value;
          if(lname==="href"&&nextVal!==null&&nextVal!==undefined&&isExtStyleLinkRel(getLinkRel(this),getLinkAs(this))){
            nextVal=resolveExtCssUrl(String(nextVal));
          }
          var ret=origLinkSetAttr.call(this,name,nextVal);
          if((lname==="rel"||lname==="as")&&isExtStyleLinkRel(getLinkRel(this),getLinkAs(this)))normalizeExtStyleLinkEl(this);
          return ret;
        };
      }
    }
    if(typeof Node!=="undefined"&&Node.prototype){
      var origAppendChild=Node.prototype.appendChild;
      if(typeof origAppendChild==="function"){
        Node.prototype.appendChild=function(child){normalizeAssetNode(child);return origAppendChild.call(this,child);};
      }
      var origInsertBefore=Node.prototype.insertBefore;
      if(typeof origInsertBefore==="function"){
        Node.prototype.insertBefore=function(newNode,refNode){normalizeAssetNode(newNode);return origInsertBefore.call(this,newNode,refNode);};
      }
    }
  }catch(e){}
})();
function addHeadLink(rel,href,asAttr){if(rel==="modulepreload")href=resolveModuleUrl(href);else if(isExtStyleLinkRel(rel,asAttr))href=resolveExtCssUrl(href);if(!href||preloadedSet[rel+":"+href])return;preloadedSet[rel+":"+href]=1;try{var head=document.head||document.documentElement;if(!head)return;var l=document.createElement("link");l.rel=rel;l.href=href;if(asAttr)l.as=asAttr;head.appendChild(l);}catch(e){}}
function injectExtPreloads(){if(extPreloadsAdded||!packMeta)return;extPreloadsAdded=true;var mods=packMeta.extModules||[],styles=packMeta.extStyles||[];for(var i=0;i<mods.length;i++)addHeadLink("modulepreload",mods[i],null);for(var j=0;j<styles.length;j++)addHeadLink("preload",styles[j],"style");}
try{if(typeof PerformanceObserver==="function"){var po=new PerformanceObserver(function(l){var es=l.getEntries();for(var i=0;i<es.length&&longTasks.length<40;i++){longTasks.push({s:r(es[i].startTime),d:r(es[i].duration)});}});po.observe({type:"longtask",buffered:true});}}catch(e){}
var ofetch=window.fetch;
function prefetchEntry(m,cp,bodyStr,hdrs,reusable,fetchUrl){
  var nb=normBody(bodyStr||"");if(nb===null)return null;
  var key=cacheKey(m,cp,nb);if(bootCache[key])return bootCache[key].p;
  var opts={method:m,credentials:"same-origin",headers:hdrs||{}};
  if(m==="POST"&&bodyStr!==null)opts.body=bodyStr;
  var target=fetchUrl||cp;
  var p=ofetch.call(window,target,opts).then(function(res){
    if(!res||!res.ok)return null;
    var ct=res.headers.get("content-type")||"application/json; charset=utf-8";
    return res.text().then(function(txt){return {txt:txt,ct:ct,status:res.status};},function(){return null;});
  },function(){return null;});
  bootCache[key]={p:p,reusable:!!reusable};
  return p;
}
function prewarmThirdPartyExtensions(discoverInfo){
  if(!discoverInfo||!discoverInfo.txt)return;
  var list=null;try{list=JSON.parse(discoverInfo.txt);}catch(e){return;}
  if(!Array.isArray(list))return;
  for(var i=0;i<list.length;i++){
    var item=list[i];
    if(!item||typeof item.name!=="string"||item.name.indexOf("third-party/")!==0)continue;
    (function(extName){
      var mp="/scripts/extensions/"+extName+"/manifest.json";
      var busted=cacheTag?(mp+"?_ne="+encodeURIComponent(cacheTag)):mp;
      var p=prefetchEntry("GET",mp,null,{},true,busted);
      if(!p)return;
      p.then(function(mfInfo){
        if(!mfInfo||!mfInfo.txt)return;
        var mf=null;try{mf=JSON.parse(mfInfo.txt);}catch(e){return;}
        if(!mf||typeof mf!=="object")return;
        var base="/scripts/extensions/"+extName+"/";
        if(typeof mf.js==="string"&&mf.js)addHeadLink("modulepreload",base+mf.js.replace(/^\\/+/,""),null);
        if(typeof mf.css==="string"&&mf.css)addHeadLink("preload",base+mf.css.replace(/^\\/+/,""),"style");
      });
    })(item.name);
  }
}
try{
  if(typeof ofetch==="function"&&(location.pathname==="/"||location.pathname==="/index.html")){
    if(packPath){
      packP=ofetch.call(window,packPath,{credentials:"same-origin"}).then(function(res){
        if(!res||!res.ok)return null;
        return res.json().then(function(data){
          if(data&&typeof data==="object"){
            packFiles=(data.files&&typeof data.files==="object")?data.files:{};
            packMeta={extModules:Array.isArray(data.extModules)?data.extModules:[],extStyles:Array.isArray(data.extStyles)?data.extStyles:[]};
            if(document.readyState==="complete")injectExtPreloads();
          }
          return packFiles;
        },function(){packFiles={};return null;});
      },function(){packFiles={};return null;});
    }
    prefetchEntry("GET","/version",null,{},false);
    var discP=prefetchEntry("GET","/api/extensions/discover",null,{},false);
    if(discP){discP.then(function(info){if(dclFired||document.readyState==="complete")prewarmThirdPartyExtensions(info);else document.addEventListener("DOMContentLoaded",function(){prewarmThirdPartyExtensions(info);},{once:true});});}
    try{
      var sp=new URLSearchParams(location.search);
      var qLang=(sp.get("lang")||"").trim().toLowerCase().replace("_","-");
      var savedLang=localStorage.getItem("language");
      if(!savedLang&&qLang){
        var mappedLang=qLang==="zh"||qLang==="zh-cn"||qLang==="zh-hans"||qLang==="zh-sg"?"zh-cn":(qLang==="zh-tw"||qLang==="zh-hk"||qLang==="zh-mo"||qLang==="zh-hant"?"zh-tw":(qLang==="en"||qLang.indexOf("en-")===0?"en":""));
        if(mappedLang){localStorage.setItem("language",mappedLang);}
      }
      var effLang=(localStorage.getItem("language")||qLang||navigator.language||"").toLowerCase().replace("_","-");
      var isZhHant=effLang.indexOf("zh-tw")===0||effLang.indexOf("zh-hk")===0||effLang.indexOf("zh-mo")===0||effLang.indexOf("zh-hant")===0;
      var isZhHans=!isZhHant&&effLang.indexOf("zh")===0;
      var loadLbl=isZhHant?'"正在連接 SillyTavern…"':(isZhHans?'"正在连接 SillyTavern…"':'"Connecting to SillyTavern…"');
      bootHints=isZhHant?["首次進館正在快取介面組件，完成後下次打開即秒進…","酒館位於海外雲端，直連較慢時，建議開啟魔法或切換網路後重新整理"]:(isZhHans?["首次进馆正在缓存界面组件，完成后下次打开即秒进…","酒馆位于海外云端，国内直连较慢时，建议开启魔法后刷新"]:["Caching tavern assets on first visit — subsequent opens will load in seconds…","Hosted on overseas cloud; if direct connection is slow, enable your proxy and refresh"]);
      document.documentElement.style.setProperty("--nora-loading-label",loadLbl);
      var rawLang=(localStorage.getItem("language")||navigator.language||"").toLowerCase().replace("_","-");
      if(rawLang&&rawLang!=="en"&&/^[a-z]{2}(?:-[a-z]{2,4})?$/.test(rawLang)){prefetchEntry("GET","/locales/"+rawLang+".json",null,{},true);}
    }catch(e){}
    var csrfP=prefetchEntry("GET","/csrf-token",null,{},false);
    if(csrfP){
      csrfP.then(function(info){
        if(!bootActive||!info||!info.txt)return;
        var tok="";try{tok=(JSON.parse(info.txt)||{}).token||"";}catch(e){}
        if(!tok)return;
        var jh={"Content-Type":"application/json","X-CSRF-Token":tok};
        prefetchEntry("POST","/api/secrets/read","{}",jh,false);
        var setP=prefetchEntry("POST","/api/settings/get","{}",jh,true);
        prefetchEntry("POST","/api/characters/all","{}",jh,false);
        if(setP){
          setP.then(function(){
            if(!bootActive||done)return;
            prefetchEntry("POST","/api/avatars/get","{}",jh,false);
            prefetchEntry("POST","/api/groups/all","{}",jh,false);
            prefetchEntry("POST","/api/backgrounds/all","{}",jh,false);
            prefetchEntry("POST","/api/backgrounds/folders","{}",jh,false);
          });
        }
      });
    }
  }
}catch(e){}
try{if(typeof ofetch==="function"){window.fetch=function(inp,init){
  var u=typeof inp==="string"?inp:(inp&&inp.url)||"";var cp=cleanPath(u);
  if(cp==="/__nora_edge/telemetry"||cp==="/__nora_edge/rev"||cp.indexOf("/__nora_edge/ledger")===0)return ofetch.apply(this,arguments);
  var m=String((init&&init.method)||(inp&&inp.method)||"GET").toUpperCase();
  if(m==="POST"&&cp==="/api/tokenizers/openai/count"&&!isExactRemoteTokenizer()){
    var est=estimateOpenAiTokenCount(u,init&&init.body);
    if(est!==null){
      return Promise.resolve(new Response(JSON.stringify({token_count:est}),{status:200,headers:{"Content-Type":"application/json; charset=utf-8","X-Nora-Edge-Local-Tokenizer":"1"}}));
    }
  }
  if(bootActive&&m!=="GET"&&cp.indexOf("/api/")===0&&!READ_ONLY_POSTS[cp]){if(cp==="/api/settings/save"){delete bootCache[cacheKey("POST","/api/settings/get","")];}else{clearBootCache();}}
  if(m==="GET"&&!hasQueryStr(u)&&isPackEligible(cp)){
    if(packFiles!==null){
      if(Object.prototype.hasOwnProperty.call(packFiles,cp)){
        packHits++;
        return Promise.resolve(new Response(packFiles[cp],{status:200,headers:{"Content-Type":contentTypeFor(cp),"X-Nora-Edge-Pack":"1"}}));
      }
    }else if(packP){
      var origArgs=arguments;
      return packP.then(function(){
        if(packFiles&&Object.prototype.hasOwnProperty.call(packFiles,cp)){
          packHits++;
          return new Response(packFiles[cp],{status:200,headers:{"Content-Type":contentTypeFor(cp),"X-Nora-Edge-Pack":"1"}});
        }
        return ofetch.apply(window,origArgs);
      });
    }
  }
  if(m==="GET"&&!hasQueryStr(u)&&cacheTag&&cp.indexOf("/scripts/extensions/third-party/")===0&&cp.slice(-14)==="/manifest.json"){
    var hitMf=bootActive&&!done&&Date.now()<bootExp?bootCache[cacheKey(m,cp,"")]:null;
    if(!hitMf){
      var bustedUrl=cp+"?_ne="+encodeURIComponent(cacheTag);
      return ofetch.call(window,bustedUrl,init);
    }
  }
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
function applyXhrProps(xhr,text,ct,urlPath,markerHdr){
  var hdr=markerHdr||"x-nora-edge-pack";
  var respVal=text;if(xhr.responseType==="json"){try{respVal=JSON.parse(text);}catch(e){}}
  var props={readyState:4,status:200,statusText:"OK",responseText:text,response:respVal,responseURL:location.origin+urlPath};
  for(var k in props){try{Object.defineProperty(xhr,k,{configurable:true,value:props[k]});}catch(e){}}
  xhr.getResponseHeader=function(name){var n=String(name||"").toLowerCase();if(n==="content-type")return ct;if(n===hdr)return "1";return null;};
  xhr.getAllResponseHeaders=function(){return "content-type: "+ct+"\\r\\n"+hdr+": 1\\r\\n";};
}
function fireXhrEvents(xhr){
  try{xhr.dispatchEvent(new Event("readystatechange"));}catch(e){try{if(typeof xhr.onreadystatechange==="function")xhr.onreadystatechange();}catch(e2){}}
  try{xhr.dispatchEvent(new Event("load"));}catch(e){try{if(typeof xhr.onload==="function")xhr.onload();}catch(e2){}}
  try{xhr.dispatchEvent(new Event("loadend"));}catch(e){try{if(typeof xhr.onloadend==="function")xhr.onloadend();}catch(e2){}}
}
try{var xo=XMLHttpRequest.prototype.open,xs=XMLHttpRequest.prototype.send;XMLHttpRequest.prototype.open=function(m,u,asyncFlag){this.__ne={m:String(m||"GET").toUpperCase(),u:String(u||""),p:cleanPath(u),async:asyncFlag!==false,hasQ:hasQueryStr(u)};return xo.apply(this,arguments);};XMLHttpRequest.prototype.send=function(body){
  var meta=this.__ne;
  if(meta&&meta.m==="POST"&&meta.p==="/api/tokenizers/openai/count"&&!isExactRemoteTokenizer()){
    var estX=estimateOpenAiTokenCount(meta.u,body);
    if(estX!==null){
      var xhrT=this,txtT=JSON.stringify({token_count:estX}),ctT="application/json; charset=utf-8";
      if(!meta.async){applyXhrProps(xhrT,txtT,ctT,meta.p,"x-nora-edge-local-tokenizer");fireXhrEvents(xhrT);return;}
      Promise.resolve().then(function(){applyXhrProps(xhrT,txtT,ctT,meta.p,"x-nora-edge-local-tokenizer");fireXhrEvents(xhrT);});
      return;
    }
  }
  if(meta&&meta.m==="GET"&&!meta.hasQ&&isPackEligible(meta.p)){
    var xhr=this;
    if(packFiles!==null){
      if(Object.prototype.hasOwnProperty.call(packFiles,meta.p)){
        packHits++;
        var text=packFiles[meta.p],ct=contentTypeFor(meta.p);
        if(!meta.async){applyXhrProps(xhr,text,ct,meta.p);fireXhrEvents(xhr);return;}
        Promise.resolve().then(function(){applyXhrProps(xhr,text,ct,meta.p);fireXhrEvents(xhr);});
        return;
      }
    }else if(packP&&meta.async){
      var sendArgs=arguments;
      packP.then(function(){
        if(packFiles&&Object.prototype.hasOwnProperty.call(packFiles,meta.p)){
          packHits++;
          applyXhrProps(xhr,packFiles[meta.p],contentTypeFor(meta.p),meta.p);
          fireXhrEvents(xhr);
        }else{
          xs.apply(xhr,sendArgs);
        }
      });
      return;
    }
  }
  if(!done&&meta&&meta.p!=="/__nora_edge/telemetry"&&meta.p.indexOf("/__nora_edge/ledger")!==0&&isApiTrackable(meta.p,meta.m)){var st=performance.now(),id=meta.p+"#x"+apis.length;inflight[id]={p:meta.p,m:meta.m,s:r(st)};this.addEventListener("loadend",function(){delete inflight[id];if(apis.length<120)apis.push({p:meta.p,m:meta.m,st:this.status,s:r(st),d:r(performance.now()-st),sz:Number(this.getResponseHeader&&this.getResponseHeader("content-length"))||null});});}
  return xs.apply(this,arguments);
};}catch(e){}
function collect(stage,readyMs){
  var nav=(performance.getEntriesByType&&performance.getEntriesByType("navigation")||[])[0]||{};
  var paints={};try{var pe=performance.getEntriesByType("paint")||[];for(var i=0;i<pe.length;i++)paints[pe[i].name]=r(pe[i].startTime);}catch(e){}
  var resList=[];try{resList=performance.getEntriesByType("resource")||[];}catch(e){}
  var buckets={},slow=[],totalXfer=0,totalDec=0,cachedCount=0;
  for(var i=0;i<resList.length;i++){
    var e=resList[i],cp=cleanPath(e.name);if(cp==="/__nora_edge/telemetry"||cp.indexOf("/__nora_edge/ledger")===0)continue;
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
    sid:sid,stage:stage,t0:t0,nowMs:r(performance.now()),readyMs:readyMs,packHits:packHits,sw:swInfo,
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
var seenPre=false,timer=null,obs=null,swRegisterStarted=false,swSeedScheduled=false,swSeedSent=false;
var hintStage=0,hintDone=Boolean(window.__noraEdgeBootHintDone),hintEl=null,hintT1=null,hintT2=null;
function getBootHintHost(){
  var ldr=document.getElementById("loader");
  if(ldr)return ldr;
  var pre=document.getElementById("preloader");
  if(pre&&!isHidden())return pre;
  return null;
}
function syncBootHintHost(){
  if(done||hintDone||window.__noraEdgeBootHintDone||hintStage<=0)return;
  var host=getBootHintHost();
  if(!host)return;
  if(!hintEl){
    hintEl=document.getElementById("nora-edge-boot-hint");
    if(!hintEl){
      hintEl=document.createElement("div");
      hintEl.id="nora-edge-boot-hint";
      if(typeof hintEl.setAttribute==="function"){
        hintEl.setAttribute("role","status");
        hintEl.setAttribute("aria-live","polite");
      }
    }
  }
  if(hintStage>=1&&!hintEl.__l1){
    var l1=document.createElement("div");
    l1.className="nora-edge-hint-line nora-edge-hint-l1";
    l1.textContent=bootHints[0];
    hintEl.appendChild(l1);
    hintEl.__l1=l1;
  }
  if(hintStage>=2&&!hintEl.__l2){
    var l2=document.createElement("div");
    l2.className="nora-edge-hint-line nora-edge-hint-l2";
    l2.textContent=bootHints[1];
    hintEl.appendChild(l2);
    hintEl.__l2=l2;
  }
  if(hintEl.parentNode!==host){
    if(hintEl.parentNode&&typeof hintEl.parentNode.removeChild==="function"){
      hintEl.parentNode.removeChild(hintEl);
    }
    host.appendChild(hintEl);
  }
}
function destroyBootHint(){
  hintDone=true;
  try{window.__noraEdgeBootHintDone=true;}catch(e){}
  if(hintT1){clearTimeout(hintT1);hintT1=null;}
  if(hintT2){clearTimeout(hintT2);hintT2=null;}
  var node=hintEl||document.getElementById("nora-edge-boot-hint");
  hintEl=null;
  if(node){
    if(typeof node.remove==="function")node.remove();
    else if(node.parentNode&&typeof node.parentNode.removeChild==="function")node.parentNode.removeChild(node);
  }
}
function registerStaticSw(){
  if(swRegisterStarted)return;
  swRegisterStarted=true;
  try{
    if(!navigator||!navigator.serviceWorker||typeof navigator.serviceWorker.register!=="function")return;
    navigator.serviceWorker.register(swUrl,{scope:"/"}).then(function(){
      swInfo.registered=true;
    },function(err){swInfo.err=String((err&&err.message)||err||"").slice(0,120);});
  }catch(e){swInfo.err=String((e&&e.message)||e||"").slice(0,120);}
}
function triggerStaticSeed(){
  if(swSeedSent||!done)return;
  swSeedSent=true;
  try{
    if(!navigator||!navigator.serviceWorker||!navigator.serviceWorker.ready)return;
    navigator.serviceWorker.ready.then(function(readyReg){
      try{if(readyReg&&readyReg.active)readyReg.active.postMessage({type:"SEED_STATIC"});}catch(e){}
    }).catch(function(){});
  }catch(e){}
}
function scheduleStaticSeed(){
  if(swSeedScheduled)return;
  swSeedScheduled=true;
  setTimeout(triggerStaticSeed,2000);
}
function scheduleEarlySw(){setTimeout(registerStaticSw,300);}
function syncLoaderClass(){var pre=document.getElementById("preloader");if(pre&&document.getElementById("loader")&&!pre.classList.contains("nora-st-loader-active"))pre.classList.add("nora-st-loader-active");}
function check(){if(done)return;syncLoaderClass();var el=document.getElementById("preloader");if(el)seenPre=true;if(seenPre&&isHidden()){done=true;destroyBootHint();clearBootCache();var ms=r(performance.now());if(timer)clearInterval(timer);if(obs)try{obs.disconnect();}catch(e){}setTimeout(function(){send("ready",ms);},200);setTimeout(registerStaticSw,300);scheduleStaticSeed();return;}if(hintStage>0&&!hintDone)syncBootHintHost();}
document.addEventListener("DOMContentLoaded",function(){dclFired=true;injectExtPreloads();check();try{var el=document.getElementById("preloader");if(el&&typeof MutationObserver==="function"){obs=new MutationObserver(check);obs.observe(el,{attributes:true,attributeFilter:["style","hidden"]});if(el.parentNode)obs.observe(el.parentNode,{childList:true});}}catch(e){}});
if(document.readyState==="complete"){scheduleEarlySw();}else{window.addEventListener("load",scheduleEarlySw,{once:true});}
if(!hintDone){
  hintT1=setTimeout(function(){hintT1=null;check();if(done||hintDone||window.__noraEdgeBootHintDone)return;hintStage=1;syncBootHintHost();},4000);
  hintT2=setTimeout(function(){hintT2=null;check();if(done||hintDone||window.__noraEdgeBootHintDone)return;hintStage=2;syncBootHintHost();},8000);
}
timer=setInterval(check,150);
setTimeout(function(){if(!done)send("checkpoint_10s",null);},10000);
setTimeout(function(){if(!done)send("checkpoint_25s",null);},25000);
setTimeout(function(){if(timer)clearInterval(timer);clearBootCache();},180000);
window.addEventListener("pagehide",function(){if(!done)send("pagehide",null);});
}catch(e){}})();</script>`;
}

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

    if (depth > 0 && !rel.startsWith("scripts/extensions/third-party/") && stat.size <= MAX_CORE_PRELOAD_FILE_BYTES) {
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

export function buildBootPack(publicRoot, corePreloads = []) {
  const realPublic = fs.realpathSync(publicRoot);
  const coreSet = new Set(["/script.js", ...corePreloads]);
  const files = {};
  const extStyles = [];
  const extStyleSet = new Set();
  const extEntryRels = [];

  function readSmallPublicFile(absPath) {
    if (!absPath.startsWith(realPublic + path.sep)) return null;
    try {
      const stat = fs.lstatSync(absPath);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_BOOT_PACK_FILE_BYTES) return null;
      return fs.readFileSync(absPath, "utf8");
    } catch {
      return null;
    }
  }

  // 1. /locales/lang.json
  const langTxt = readSmallPublicFile(path.join(realPublic, "locales", "lang.json"));
  if (langTxt !== null) {
    files["/locales/lang.json"] = langTxt;
  }

  // 2. /scripts/templates/*.html
  const templatesDir = path.join(realPublic, "scripts", "templates");
  try {
    if (fs.lstatSync(templatesDir).isDirectory()) {
      for (const name of fs.readdirSync(templatesDir).sort()) {
        if (!name.endsWith(".html")) continue;
        const txt = readSmallPublicFile(path.join(templatesDir, name));
        if (txt !== null) files[`/scripts/templates/${name}`] = txt;
      }
    }
  } catch {
    // optional directory
  }

  // 3. Built-in system extensions under public/scripts/extensions/* (excluding third-party)
  const extRoot = path.join(realPublic, "scripts", "extensions");
  function walkSystemExt(dirAbs, relPrefix) {
    let entries;
    try {
      entries = fs.readdirSync(dirAbs, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      return;
    }
    for (const ent of entries) {
      if (ent.isSymbolicLink()) continue;
      const childAbs = path.join(dirAbs, ent.name);
      const childRel = `${relPrefix}/${ent.name}`;
      if (ent.isDirectory()) {
        walkSystemExt(childAbs, childRel);
        continue;
      }
      if (!ent.isFile()) continue;
      const urlPath = `/${childRel}`;
      const isManifest = ent.name === "manifest.json";
      const isHtml = ent.name.endsWith(".html");
      const isLocaleJson = ent.name.endsWith(".json") && childRel.includes("/locales/");
      if (isManifest || isHtml || isLocaleJson) {
        const txt = readSmallPublicFile(childAbs);
        if (txt !== null) {
          files[urlPath] = txt;
          if (isManifest) {
            try {
              const mf = JSON.parse(txt);
              const extDirRel = path.posix.dirname(childRel);
              if (mf && typeof mf.js === "string" && mf.js.trim()) {
                const jsRel = path.posix.normalize(path.posix.join(extDirRel, mf.js.trim())).replace(/^\/+/, "");
                if (!jsRel.startsWith("..") && !jsRel.startsWith("scripts/extensions/third-party/")) {
                  extEntryRels.push(jsRel);
                }
              }
              if (mf && typeof mf.css === "string" && mf.css.trim()) {
                const cssRel = path.posix.normalize(path.posix.join(extDirRel, mf.css.trim())).replace(/^\/+/, "");
                const cssAbs = path.resolve(realPublic, cssRel);
                if (
                  !cssRel.startsWith("..")
                  && !cssRel.startsWith("scripts/extensions/third-party/")
                  && cssAbs.startsWith(realPublic + path.sep)
                  && fs.existsSync(cssAbs)
                ) {
                  const cssUrl = `/${cssRel}`;
                  if (!extStyleSet.has(cssUrl)) {
                    extStyleSet.add(cssUrl);
                    extStyles.push(cssUrl);
                  }
                }
              }
            } catch {
              // ignore malformed manifest
            }
          }
        }
      }
    }
  }

  try {
    if (fs.lstatSync(extRoot).isDirectory()) {
      for (const ent of fs.readdirSync(extRoot, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        if (!ent.isDirectory() || ent.isSymbolicLink() || ent.name === "third-party") continue;
        walkSystemExt(path.join(extRoot, ent.name), `scripts/extensions/${ent.name}`);
      }
    }
  } catch {
    // optional directory
  }

  // 4. Static ES module graph for built-in system extensions (excluding huge lazy libs > 300 KB)
  const extModules = [];
  const visitedMods = new Set();
  const queue = extEntryRels.map((rel) => ({ rel, depth: 0 }));
  const importRegex = /(?:^|[\n;])\s*(?:import|export)\s+(?:[^'"]+?\s+from\s+)?['"](\.[^'"]+)['"]/g;

  while (queue.length > 0 && extModules.length < MAX_EXT_MODULE_PRELOADS) {
    const { rel, depth } = queue.shift();
    if (visitedMods.has(rel) || depth > 1) continue;
    visitedMods.add(rel);
    if (rel.startsWith("..") || rel.startsWith("scripts/extensions/third-party/")) continue;

    const abs = path.resolve(realPublic, rel);
    if (!abs.startsWith(realPublic + path.sep) || !fs.existsSync(abs)) continue;
    let stat;
    try {
      stat = fs.lstatSync(abs);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_EXT_PRELOAD_FILE_BYTES) continue;
    } catch {
      continue;
    }

    const url = `/${rel}`;
    if (!coreSet.has(url)) {
      extModules.push(url);
    }
    if (depth >= 1) continue;

    let code;
    try {
      code = fs.readFileSync(abs, "utf8");
    } catch {
      continue;
    }
    const dirPosix = path.posix.dirname(url);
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
        && !visitedMods.has(target)
      ) {
        queue.push({ rel: target, depth: depth + 1 });
      }
    }
  }

  return { files, extModules, extStyles };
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

function buildServiceWorkerScript(cacheTag, swSeedPath, libUrl) {
  const cacheNameLiteral = JSON.stringify(`nora-st-static-${cacheTag}`);
  const seedUrlLiteral = JSON.stringify(swSeedPath || "");
  const libUrlLiteral = JSON.stringify(libUrl || "/lib.js");
  return `const CACHE_NAME=${cacheNameLiteral};
const SEED_URL=${seedUrlLiteral};
const LIB_URL=${libUrlLiteral};
const SEED_MARKER="/__nora_edge/sw-seeded";
let seedInFlight=null;
function isCacheable(p){
  if(p==="/css/user.css")return false;
  if(p==="/__nora_edge/rev")return false;
  if(p.startsWith("/__nora_edge/ledger"))return false;
  if(p.startsWith("/scripts/extensions/third-party/"))return false;
  if(p.startsWith("/__nora_edge/boot.")||p.startsWith("/__nora_edge/libs.")||p.startsWith("/__nora_edge/boot-pack."))return true;
  if(p==="/script.js"||p==="/lib.js"||p==="/style.css")return true;
  if(p.startsWith("/scripts/")||p.startsWith("/lib/")||p.startsWith("/webfonts/")||p.startsWith("/locales/")||p.startsWith("/img/")||p.startsWith("/css/"))return true;
  return false;
}
function isNoStoreResponse(res){
  try{
    if(!res||!res.headers||typeof res.headers.get!=="function")return false;
    return /\\bno-store\\b/i.test(String(res.headers.get("cache-control")||""));
  }catch(e){return false;}
}
self.addEventListener("install",function(){self.skipWaiting();});
self.addEventListener("activate",function(ev){
  ev.waitUntil(
    caches.keys().then(function(keys){
      return Promise.all(keys.filter(function(k){return k.startsWith("nora-st-static-")&&k!==CACHE_NAME;}).map(function(k){return caches.delete(k);}));
    }).then(function(){return self.clients.claim();})
  );
});
function seedStaticCache(){
  if(!SEED_URL)return Promise.resolve();
  if(seedInFlight)return seedInFlight;
  seedInFlight=(async function(){
    const cache=await caches.open(CACHE_NAME);
    if(await cache.match(SEED_MARKER))return;
    const res=await fetch(SEED_URL,{credentials:"same-origin",cache:"no-cache"});
    if(!res||!res.ok)return;
    const data=await res.json();
    const entries=(data&&data.entries&&typeof data.entries==="object")?data.entries:{};
    const keys=Object.keys(entries);
    for(let i=0;i<keys.length;i+=25){
      await Promise.all(keys.slice(i,i+25).map(async function(urlPath){
        const item=entries[urlPath];
        if(!item||typeof item.body!=="string")return;
        if(await cache.match(urlPath))return;
        await cache.put(urlPath,new Response(item.body,{
          status:200,
          headers:{"Content-Type":item.ct||"application/javascript; charset=utf-8","X-Nora-Edge-SW":"seed"}
        })).catch(function(){});
      }));
    }
    // Cache webpack-compiled /lib.js?v=<libVersionTag> from upstream HTTP (never read raw source from disk)
    try{
      if(!(await cache.match(LIB_URL))){
        const libRes=await fetch(LIB_URL,{credentials:"same-origin",cache:"no-cache"});
        if(libRes&&libRes.ok&&libRes.status===200&&!isNoStoreResponse(libRes))await cache.put(LIB_URL,libRes);
      }
    }catch(e){}
    await cache.put(SEED_MARKER,new Response("1",{status:200}));
  })().finally(function(){seedInFlight=null;});
  return seedInFlight;
}
self.addEventListener("message",function(ev){
  if(ev&&ev.data&&ev.data.type==="SEED_STATIC"){
    ev.waitUntil(seedStaticCache().catch(function(){}));
  }
});
self.addEventListener("fetch",function(ev){
  const req=ev.request;
  if(!req||req.method!=="GET")return;
  if(req.mode==="navigate")return;
  if(req.cache==="only-if-cached"&&req.mode!=="same-origin")return;
  if(req.headers&&((typeof req.headers.has==="function"&&req.headers.has("range"))||(typeof req.headers.get==="function"&&req.headers.get("range"))))return;
  let url;
  try{url=new URL(req.url);}catch(e){return;}
  if(url.origin!==self.location.origin)return;
  if(url.search&&!/^\\?v=[0-9a-f]{10}$/.test(url.search))return;
  if(!isCacheable(url.pathname))return;
  const cacheKey=url.pathname+url.search;
  ev.respondWith(
    caches.open(CACHE_NAME).then(function(cache){
      return cache.match(cacheKey).then(function(hit){
        if(hit)return hit;
        return fetch(req,{cache:"no-cache"}).then(function(netRes){
          if(netRes&&netRes.ok&&netRes.status===200&&!isNoStoreResponse(netRes)){
            cache.put(cacheKey,netRes.clone()).catch(function(){});
          }
          return netRes;
        });
      });
    }).catch(function(){return fetch(req,{cache:"no-cache"});})
  );
});
`;
}

function compareAscii(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function hash10Sha256(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex").slice(0, 10);
}

function parseVersionQuery(search) {
  const raw = String(search || "");
  if (!raw) return { kind: "none", hash: null };
  const match = VERSION_HASH10_QUERY_RE.exec(raw);
  if (match) return { kind: "hash10", hash: match[1] };
  return { kind: "other", hash: null };
}

function toEncodedUrlPath(relPosixPath) {
  const clean = String(relPosixPath || "").replace(/^\/+/, "");
  return `/${clean.split("/").map((seg) => encodeURIComponent(seg)).join("/")}`;
}

function computeLibVersionTag(realStRoot, stVersion) {
  const hash = crypto.createHash("sha256");
  hash.update("lib-version-tag\0");
  hash.update(`stVersion:${stVersion}\0`);
  for (const rel of ["public/lib.js", "webpack.config.js", "package.json", "package-lock.json"]) {
    const abs = path.resolve(realStRoot, rel);
    if (!abs.startsWith(realStRoot + path.sep)) {
      hash.update(`${rel}\0MISSING\0`);
      continue;
    }
    try {
      const stat = fs.lstatSync(abs);
      if (!stat.isFile() || stat.isSymbolicLink()) {
        hash.update(`${rel}\0MISSING\0`);
        continue;
      }
      hash.update(`${rel}\0`);
      hash.update(fs.readFileSync(abs));
      hash.update("\0");
    } catch {
      hash.update(`${rel}\0MISSING\0`);
    }
  }
  return hash.digest("hex").slice(0, 10);
}

function scanCoreModuleFingerprints(realPublic, libVersionTag) {
  const hashEntries = [["/lib.js", libVersionTag]];
  const seen = new Set(["/lib.js"]);

  function addFile(relPosix) {
    const cleanRel = String(relPosix || "").replace(/^\/+/, "");
    if (!cleanRel || cleanRel.includes("..") || cleanRel.includes("\\")) return;
    const abs = path.resolve(realPublic, cleanRel);
    if (!abs.startsWith(realPublic + path.sep)) return;
    let stat;
    try {
      stat = fs.lstatSync(abs);
      if (!stat.isFile() || stat.isSymbolicLink()) return;
    } catch {
      return;
    }
    const urlPath = toEncodedUrlPath(cleanRel);
    if (seen.has(urlPath)) return;
    let raw;
    try {
      raw = fs.readFileSync(abs);
    } catch {
      return;
    }
    seen.add(urlPath);
    hashEntries.push([urlPath, hash10Sha256(raw)]);
  }

  function walkModules(dirAbs, relPrefix, skipRel = null) {
    let entries;
    try {
      entries = fs.readdirSync(dirAbs, { withFileTypes: true }).sort((a, b) => compareAscii(a.name, b.name));
    } catch {
      return;
    }
    for (const ent of entries) {
      if (ent.isSymbolicLink()) continue;
      const childRel = `${relPrefix}/${ent.name}`;
      if (skipRel && childRel === skipRel) continue;
      const childAbs = path.join(dirAbs, ent.name);
      if (ent.isDirectory()) {
        walkModules(childAbs, childRel, skipRel);
      } else if (ent.isFile() && (ent.name.endsWith(".js") || ent.name.endsWith(".mjs"))) {
        addFile(childRel);
      }
    }
  }

  addFile("script.js");
  walkModules(path.join(realPublic, "lib"), "lib");
  walkModules(path.join(realPublic, "scripts"), "scripts", "scripts/extensions/third-party");

  hashEntries.sort((a, b) => compareAscii(a[0], b[0]));
  const coreModuleHashMap = {};
  const coreModuleUrlMap = {};
  for (const [urlPath, hash10] of hashEntries) {
    coreModuleHashMap[urlPath] = hash10;
    coreModuleUrlMap[urlPath] = `${urlPath}?v=${hash10}`;
  }
  return { coreModuleHashMap, coreModuleUrlMap };
}

function scanThirdPartyExtModuleMap({ dataRoot = null, publicRoot, memo = null }) {
  const roots = [];
  if (dataRoot) {
    roots.push(path.join(path.resolve(dataRoot), "default-user", "extensions"));
  }
  if (publicRoot) {
    roots.push(path.join(publicRoot, "scripts", "extensions", "third-party"));
  }

  const hashByUrl = new Map();
  const cssHashByUrl = new Map();
  const seenRealFiles = memo ? new Set() : null;

  for (const rootDir of roots) {
    let realRoot;
    try {
      realRoot = fs.realpathSync(rootDir);
      if (!fs.statSync(realRoot).isDirectory()) continue;
    } catch {
      continue;
    }

    const walk = (dirAbs, relParts) => {
      let entries;
      try {
        entries = fs.readdirSync(dirAbs, { withFileTypes: true }).sort((a, b) => compareAscii(a.name, b.name));
      } catch {
        return;
      }
      for (const ent of entries) {
        if (ent.isSymbolicLink()) continue;
        const childAbs = path.join(dirAbs, ent.name);
        const childParts = [...relParts, ent.name];
        if (ent.isDirectory()) {
          if (ent.name === ".git") continue;
          walk(childAbs, childParts);
          continue;
        }
        if (!ent.isFile() || childParts.length < 2) continue;
        const isJs = ent.name.endsWith(".js") || ent.name.endsWith(".mjs");
        const isCss = ent.name.endsWith(".css");
        if (!isJs && !isCss) continue;

        const urlPath = `${THIRD_PARTY_EXT_PREFIX}${childParts.map((seg) => encodeURIComponent(seg)).join("/")}`;
        const targetMap = isCss ? cssHashByUrl : hashByUrl;
        if (targetMap.has(urlPath)) continue;

        let realFile;
        let stat;
        try {
          realFile = fs.realpathSync(childAbs);
          if (!realFile.startsWith(realRoot + path.sep)) continue;
          stat = fs.statSync(realFile);
          if (!stat.isFile() || stat.size > MAX_SINGLE_CACHE_FILE_BYTES) continue;
        } catch {
          continue;
        }

        if (seenRealFiles) seenRealFiles.add(realFile);
        const cached = memo?.get(realFile);
        let hash10;
        if (cached && cached.size === stat.size && cached.mtimeMs === stat.mtimeMs) {
          hash10 = cached.hash10;
        } else {
          try {
            hash10 = hash10Sha256(fs.readFileSync(realFile));
          } catch {
            continue;
          }
          if (memo) {
            memo.set(realFile, { size: stat.size, mtimeMs: stat.mtimeMs, hash10 });
          }
        }
        targetMap.set(urlPath, hash10);
      }
    };

    walk(realRoot, []);
  }

  if (memo && seenRealFiles) {
    for (const key of memo.keys()) {
      if (!seenRealFiles.has(key)) memo.delete(key);
    }
  }

  const sortedJsKeys = Array.from(hashByUrl.keys()).sort(compareAscii);
  const urlMap = {};
  const sigParts = [];
  for (const urlPath of sortedJsKeys) {
    const hash10 = hashByUrl.get(urlPath);
    urlMap[urlPath] = `${urlPath}?v=${hash10}`;
    sigParts.push(`js:${urlPath}=${hash10}`);
  }
  const sortedCssKeys = Array.from(cssHashByUrl.keys()).sort(compareAscii);
  const cssUrlMap = {};
  for (const urlPath of sortedCssKeys) {
    const hash10 = cssHashByUrl.get(urlPath);
    cssUrlMap[urlPath] = `${urlPath}?v=${hash10}`;
    sigParts.push(`css:${urlPath}=${hash10}`);
  }
  return { urlMap, cssUrlMap, signature: sigParts.join("\n") };
}

function escapeInlineJsonScript(obj) {
  return JSON.stringify(obj)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function buildImportMapTag(coreModuleUrlMap, extModuleUrlMap = null) {
  const merged = { ...coreModuleUrlMap, ...(extModuleUrlMap || {}) };
  const sortedImports = {};
  for (const key of Object.keys(merged).sort(compareAscii)) {
    sortedImports[key] = merged[key];
  }
  const safeJson = escapeInlineJsonScript({ imports: sortedImports });
  return `<script type="importmap" id="nora-edge-importmap">${safeJson}</script>`;
}

function buildExtCssMapTag(cssUrlMap = null) {
  const sortedStyles = {};
  if (cssUrlMap && typeof cssUrlMap === "object") {
    for (const key of Object.keys(cssUrlMap).sort(compareAscii)) {
      sortedStyles[key] = cssUrlMap[key];
    }
  }
  const safeJson = escapeInlineJsonScript({ styles: sortedStyles });
  return `<script type="application/json" id="nora-edge-ext-cssmap">${safeJson}</script>`;
}

function resolveHtmlModuleHref(rawHref, moduleUrlMap) {
  const trimmed = String(rawHref || "").trim();
  if (
    !trimmed
    || trimmed.startsWith("http:")
    || trimmed.startsWith("https:")
    || trimmed.startsWith("//")
    || trimmed.includes("?")
    || trimmed.includes("#")
  ) {
    return null;
  }
  const normalized = path.posix.normalize(trimmed.startsWith("/") ? trimmed : `/${trimmed}`);
  if (!normalized.startsWith("/") || normalized.startsWith("/..")) return null;
  const encoded = toEncodedUrlPath(normalized);
  if (Object.prototype.hasOwnProperty.call(moduleUrlMap, encoded)) return moduleUrlMap[encoded];
  if (Object.prototype.hasOwnProperty.call(moduleUrlMap, normalized)) return moduleUrlMap[normalized];
  return null;
}

function collectSwSeedFileDescriptors(realPublic, { initialBytes = 0, maxTotalBytes = MAX_SW_SEED_TOTAL_BYTES } = {}) {
  const files = [];
  const seen = new Set();
  let totalBytes = initialBytes;

  function tryAdd(relPath, maxBytes) {
    const cleanRel = String(relPath || "").replace(/^\/+/, "");
    if (!cleanRel || cleanRel.includes("..") || cleanRel.includes("\\") || seen.has(cleanRel)) return;
    const absPath = path.resolve(realPublic, cleanRel);
    if (!absPath.startsWith(realPublic + path.sep)) return;
    let stat;
    try {
      stat = fs.lstatSync(absPath);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > maxBytes) return;
    } catch {
      return;
    }
    const ext = path.extname(absPath).toLowerCase();
    const ct = MIME_TYPES[ext];
    if (!ct || !COMPRESSIBLE_EXTS.has(ext)) return;
    if (totalBytes + stat.size > maxTotalBytes) return;
    seen.add(cleanRel);
    totalBytes += stat.size;
    files.push({ relPath: cleanRel, urlPath: `/${cleanRel}`, absPath, ct, size: stat.size });
  }

  // Core entrypoints (never seed public/lib.js from disk because ST compiles /lib.js via webpack middleware!)
  tryAdd("script.js", MAX_SINGLE_CACHE_FILE_BYTES);
  tryAdd("locales/zh-cn.json", 512 * 1024);

  // Small ES-module libs referenced directly in index.html
  for (const rel of ["lib/swiped-events.js", "lib/eventemitter.js"]) {
    tryAdd(rel, MAX_EXT_PRELOAD_FILE_BYTES);
  }
  const scDir = path.join(realPublic, "lib", "structured-clone");
  try {
    if (fs.lstatSync(scDir).isDirectory()) {
      for (const f of fs.readdirSync(scDir).sort(compareAscii)) {
        if (f.endsWith(".js") || f.endsWith(".mjs")) {
          tryAdd(`lib/structured-clone/${f}`, MAX_EXT_PRELOAD_FILE_BYTES);
        }
      }
    }
  } catch {
    // optional
  }

  // Walk public/scripts/* with directory-tiered caps and core-first priority:
  // 1) Core non-extension scripts/*: up to MAX_SW_SEED_CORE_SCRIPT_BYTES (1 MiB)
  // 2) Built-in scripts/extensions/* (excluding third-party): up to MAX_EXT_PRELOAD_FILE_BYTES (250 KB)
  function walkScriptDir(dirAbs, relPrefix, { maxFileBytes, skipRel }) {
    let items;
    try {
      items = fs.readdirSync(dirAbs, { withFileTypes: true }).sort((a, b) => compareAscii(a.name, b.name));
    } catch {
      return;
    }
    for (const ent of items) {
      if (ent.isSymbolicLink()) continue;
      const childRel = `${relPrefix}/${ent.name}`;
      if (skipRel && childRel === skipRel) continue;
      const childAbs = path.join(dirAbs, ent.name);
      if (ent.isDirectory()) {
        walkScriptDir(childAbs, childRel, { maxFileBytes, skipRel });
      } else if (ent.isFile() && (ent.name.endsWith(".js") || ent.name.endsWith(".mjs") || ent.name.endsWith(".css"))) {
        tryAdd(childRel, maxFileBytes);
      }
    }
  }

  const scriptsRoot = path.join(realPublic, "scripts");
  walkScriptDir(scriptsRoot, "scripts", {
    maxFileBytes: MAX_SW_SEED_CORE_SCRIPT_BYTES,
    skipRel: "scripts/extensions",
  });
  walkScriptDir(path.join(scriptsRoot, "extensions"), "scripts/extensions", {
    maxFileBytes: MAX_EXT_PRELOAD_FILE_BYTES,
    skipRel: "scripts/extensions/third-party",
  });

  return { files, totalBytes };
}

function computeSwCacheTag({
  stVersion,
  libVersionTag,
  bootCssPath,
  bootCssVariants,
  bootLibsPath,
  bootLibsVariants,
  bootPackPath,
  bootPackVariants,
  publicRoot,
}) {
  const hash = crypto.createHash("sha256");
  hash.update("sw-template\0");
  hash.update(buildServiceWorkerScript("__SW_TEMPLATE__", "__SW_SEED_URL__", "__LIB_URL__"));
  hash.update("\0");
  hash.update(`stVersion:${stVersion}\0`);
  hash.update(`libVersionTag:${libVersionTag || ""}\0`);
  hash.update(`bootCss:${bootCssPath || ""}\0`);
  hash.update(`bootLibs:${bootLibsPath || ""}\0`);
  hash.update(`bootPack:${bootPackPath || ""}\0`);

  const initialBytes =
    (bootCssVariants?.raw?.length || 0)
    + (bootLibsVariants?.raw?.length || 0)
    + (bootPackVariants?.raw?.length || 0);
  const { files } = collectSwSeedFileDescriptors(publicRoot, { initialBytes });
  for (const item of files) {
    hash.update(item.relPath);
    hash.update("\0");
    hash.update(fs.readFileSync(item.absPath));
    hash.update("\0");
  }
  const digest = hash.digest("hex").slice(0, 12);
  return `${stVersion}-${digest}`;
}

export function buildSwSeedPayload(bundle) {
  const realPublic = bundle.publicRoot;
  const entries = {};
  let totalRawBytes = 0;

  function addBundledEntry(urlPath, ct, variants) {
    if (!urlPath || !variants?.raw) return;
    const rawBuf = variants.raw;
    if (totalRawBytes + rawBuf.length > MAX_SW_SEED_TOTAL_BYTES) return;
    entries[urlPath] = { ct, body: rawBuf.toString("utf8") };
    totalRawBytes += rawBuf.length;
  }

  addBundledEntry(bundle.bootCssPath, "text/css; charset=utf-8", bundle.bootCssVariants);
  addBundledEntry(bundle.bootLibsPath, "application/javascript; charset=utf-8", bundle.bootLibsVariants);
  addBundledEntry(bundle.bootPackPath, "application/json; charset=utf-8", bundle.bootPackVariants);

  const { files } = collectSwSeedFileDescriptors(realPublic, { initialBytes: totalRawBytes });
  const moduleUrlMap = bundle.coreModuleUrlMap || {};
  for (const item of files) {
    let rawBuf;
    try {
      rawBuf = fs.readFileSync(item.absPath);
    } catch {
      continue;
    }
    if (totalRawBytes + rawBuf.length > MAX_SW_SEED_TOTAL_BYTES) continue;
    const encodedPath = toEncodedUrlPath(item.relPath);
    const seedKey = Object.prototype.hasOwnProperty.call(moduleUrlMap, encodedPath)
      ? moduleUrlMap[encodedPath]
      : (Object.prototype.hasOwnProperty.call(moduleUrlMap, item.urlPath) ? moduleUrlMap[item.urlPath] : item.urlPath);
    entries[seedKey] = { ct: item.ct, body: rawBuf.toString("utf8") };
    totalRawBytes += rawBuf.length;
  }

  return { cacheTag: bundle.swCacheTag || bundle.cacheTag, count: Object.keys(entries).length, entries };
}

export function buildEdgeBundle(stRoot, { configPath = null, dataRoot = null, extModuleHashMemo = null } = {}) {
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

  const libVersionTag = computeLibVersionTag(realStRoot, stVersion);
  const { coreModuleHashMap, coreModuleUrlMap } = scanCoreModuleFingerprints(publicRoot, libVersionTag);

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

  // Align any upstream static <link rel="modulepreload"> or <script type="module"> in <head> with fingerprinted URLs
  transformedHead = transformedHead.replace(/<link\b([^>]*)>/gi, (full, attrs) => {
    if (!/\brel\s*=\s*["']modulepreload["']/i.test(attrs || "")) return full;
    const rewrittenAttrs = (attrs || "").replace(
      /(\bhref\s*=\s*)(["'])([^"']+)\2/i,
      (m, prefix, quote, rawHref) => {
        const mapped = resolveHtmlModuleHref(rawHref, coreModuleUrlMap);
        return mapped ? `${prefix}${quote}${mapped}${quote}` : m;
      },
    );
    return `<link${rewrittenAttrs}>`;
  });
  transformedHead = transformedHead.replace(/<script\b([^>]*)>/gi, (full, attrs) => {
    if (!/\btype\s*=\s*["']module["']/i.test(attrs || "")) return full;
    const rewrittenAttrs = (attrs || "").replace(
      /(\bsrc\s*=\s*)(["'])([^"']+)\2/i,
      (m, prefix, quote, rawSrc) => {
        const mapped = resolveHtmlModuleHref(rawSrc, coreModuleUrlMap);
        return mapped ? `${prefix}${quote}${mapped}${quote}` : m;
      },
    );
    return `<script${rewrittenAttrs}>`;
  });

  const preloads = scanModulePreloads(publicRoot, "script.js");
  const preloadTags = [
    `<link rel="modulepreload" href="${coreModuleUrlMap["/script.js"] || "/script.js"}">`,
    ...preloads.map((href) => `<link rel="modulepreload" href="${coreModuleUrlMap[href] || href}">`),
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
    const combinedLibs = Buffer.from(`${libChunks.join("\n;\n")}\n${JQUERY_UI_TABS_LOCAL_ANCHOR_FIX}\n`, "utf8");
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

  // Align <body> <script type="module" src="..."> tags with coreModuleUrlMap so entry modules share one singleton instance
  transformedBody = transformedBody.replace(/<script\b([^>]*)>/gi, (full, attrs) => {
    if (!/\btype\s*=\s*["']module["']/i.test(attrs || "")) return full;
    const rewrittenAttrs = (attrs || "").replace(
      /(\bsrc\s*=\s*)(["'])([^"']+)\2/i,
      (m, prefix, quote, rawSrc) => {
        const mapped = resolveHtmlModuleHref(rawSrc, coreModuleUrlMap);
        return mapped ? `${prefix}${quote}${mapped}${quote}` : m;
      },
    );
    return `<script${rewrittenAttrs}>`;
  });

  const bootPack = buildBootPack(publicRoot, preloads);
  let bootPackPath = null;
  let bootPackVariants = null;
  let cacheTag = stVersion;
  const bootPackFileCount = Object.keys(bootPack.files).length;
  if (bootPackFileCount > 0 || bootPack.extModules.length > 0 || bootPack.extStyles.length > 0) {
    const packBuf = Buffer.from(JSON.stringify(bootPack), "utf8");
    const packHash = crypto.createHash("sha256").update(packBuf).digest("hex").slice(0, 12);
    bootPackPath = `/__nora_edge/boot-pack.${stVersion}.${packHash}.json`;
    bootPackVariants = precompress(packBuf, true);
    cacheTag = `${stVersion}-${packHash.slice(0, 6)}`;
  }

  const swCacheTag = computeSwCacheTag({
    stVersion,
    libVersionTag,
    bootCssPath,
    bootCssVariants,
    bootLibsPath,
    bootLibsVariants,
    bootPackPath,
    bootPackVariants,
    publicRoot,
  });
  const swPath = `/__nora_edge/sw.${swCacheTag}.js`;
  const swSeedPath = `/__nora_edge/sw-seed.${swCacheTag}.json`;
  const swScript = buildServiceWorkerScript(swCacheTag, swSeedPath, coreModuleUrlMap["/lib.js"]);
  const swVariants = precompress(swScript, true);

  const telemetryScript = buildBootTelemetryScript(bootPackPath, cacheTag, swPath);
  const headInjectedBlock = `${INSTANT_PRELOADER_STYLE}\n    ${MOBILE_SAFE_AREA_STYLE}\n    ${MOBILE_SAFE_AREA_SCRIPT}\n    ${RELOAD_NOTICE_STYLE}\n    ${RELOAD_NOTICE_SCRIPT}\n    ${telemetryScript}\n    ${preloadTags}\n`;
  const earlyModuleTagRegex = /<(?:link\b[^>]*\brel\s*=\s*["']modulepreload["']|script\b[^>]*\btype\s*=\s*["']module["'])/i;
  const earlyModuleMatch = earlyModuleTagRegex.exec(transformedHead);
  let htmlBeforeImportMap;
  let htmlAfterImportMap;
  if (earlyModuleMatch) {
    htmlBeforeImportMap = transformedHead.slice(0, earlyModuleMatch.index);
    htmlAfterImportMap = `\n    ${transformedHead.slice(earlyModuleMatch.index)}\n    ${headInjectedBlock}${transformedBody}`;
  } else {
    htmlBeforeImportMap = `${transformedHead}\n    `;
    htmlAfterImportMap = `\n    ${headInjectedBlock}${transformedBody}`;
  }

  const initialExtScan = scanThirdPartyExtModuleMap({ dataRoot, publicRoot, memo: extModuleHashMemo });
  const initialImportMapTag = buildImportMapTag(coreModuleUrlMap, initialExtScan.urlMap);
  const initialExtCssMapTag = buildExtCssMapTag(initialExtScan.cssUrlMap);
  const finalHtml = `${htmlBeforeImportMap}${initialImportMapTag}\n    ${initialExtCssMapTag}${htmlAfterImportMap}`;
  const htmlVariants = precompress(finalHtml, true);

  return {
    stVersion,
    cacheTag,
    swCacheTag,
    libVersionTag,
    coreModuleHashMap,
    coreModuleUrlMap,
    publicRoot,
    authEnabled: detectAuthEnabled(configPath),
    bootCssPath,
    bootCssVariants,
    bootLibsPath,
    bootLibsVariants,
    bootPackPath,
    bootPackVariants,
    swPath,
    swSeedPath,
    swVariants,
    bootPackFileCount,
    bootPackExtModuleCount: bootPack.extModules.length,
    bootPackExtStyleCount: bootPack.extStyles.length,
    bundledCssCount: bundledHrefs.size,
    bundledLibsCount,
    inlinedCssFiles,
    modulePreloadCount: preloads.length + 1,
    htmlBeforeImportMap,
    htmlAfterImportMap,
    initialExtSignature: initialExtScan.signature,
    htmlVariants,
  };
}

function getCoreStaticCacheControl(urlPath) {
  if (!urlPath.startsWith("/") || urlPath.includes("..") || urlPath.includes("\\") || urlPath.includes("\0")) {
    return null;
  }
  if (urlPath === "/css/user.css") return null;
  if (urlPath.startsWith("/scripts/extensions/third-party/")) return null;
  if (urlPath.startsWith("/webfonts/") || urlPath.startsWith("/img/")) {
    return "public, max-age=604800, immutable";
  }
  if (
    urlPath === "/script.js"
    || urlPath === "/style.css"
    || urlPath.startsWith("/scripts/")
    || urlPath.startsWith("/css/")
    || urlPath.startsWith("/lib/")
    || urlPath.startsWith("/locales/")
  ) {
    return "public, max-age=0, must-revalidate";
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

function matchesIfNoneMatch(headerVal, etag) {
  if (!headerVal || !etag) return false;
  return String(headerVal)
    .split(",")
    .some((part) => {
      const trimmed = part.trim();
      return trimmed === etag || trimmed === `W/${etag}` || trimmed === "*";
    });
}

function decodeUpstreamBuffer(wireBuf, contentEncoding, maxBytes) {
  const ce = String(contentEncoding || "").toLowerCase().trim();
  if (!ce || ce === "identity") {
    return wireBuf.length <= maxBytes ? wireBuf : null;
  }
  try {
    let out;
    if (ce === "br") {
      out = zlib.brotliDecompressSync(wireBuf, { maxOutputLength: maxBytes + 1 });
    } else if (ce === "gzip" || ce === "x-gzip") {
      out = zlib.gunzipSync(wireBuf, { maxOutputLength: maxBytes + 1 });
    } else if (ce === "deflate") {
      try {
        out = zlib.inflateSync(wireBuf, { maxOutputLength: maxBytes + 1 });
      } catch {
        out = zlib.inflateRawSync(wireBuf, { maxOutputLength: maxBytes + 1 });
      }
    } else {
      return null;
    }
    return out.length <= maxBytes ? out : null;
  } catch {
    return null;
  }
}

function inferReloadRevPath({ reloadRevPath, configPath, dataRoot }) {
  if (reloadRevPath) return path.resolve(reloadRevPath);
  if (configPath) {
    const cfgDir = path.dirname(path.resolve(configPath));
    const stateRoot = (path.basename(cfgDir) === "vanilla-st-runtime" || path.basename(cfgDir) === "native-runtime")
      ? path.dirname(cfgDir)
      : cfgDir;
    return path.join(stateRoot, "logs", "mcp-reload-rev.json");
  }
  if (dataRoot) {
    const resolvedData = path.resolve(dataRoot);
    const stateRoot = (path.basename(resolvedData) === "vanilla-st" || path.basename(resolvedData) === "native")
      ? path.dirname(resolvedData)
      : resolvedData;
    return path.join(stateRoot, "logs", "mcp-reload-rev.json");
  }
  return null;
}

function readMcpReloadRev(revFilePath) {
  if (!revFilePath) return 0;
  try {
    const stat = fs.lstatSync(revFilePath);
    if (!stat.isFile() || stat.isSymbolicLink()) return 0;
    const parsed = JSON.parse(fs.readFileSync(revFilePath, "utf8"));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const rev = Number(parsed.rev);
      if (Number.isFinite(rev) && rev > 0) return Math.floor(rev);
    }
    return 0;
  } catch {
    return 0;
  }
}

export function createEdgeProxyServer({
  stRoot,
  upstreamHost = "127.0.0.1",
  upstreamPort,
  configPath = null,
  dataRoot = null,
  stateRoot = null,
  telemetryLogPath = null,
  reloadRevPath = null,
  telemetry = null,
  telemetryOptions = null,
  ledgerEngine = null,
  ledgerOptions = null,
}) {
  const extModuleHashMemo = new Map();
  const bundle = buildEdgeBundle(stRoot, { configPath, dataRoot, extModuleHashMemo });
  let cachedRootHtmlSignature = bundle.initialExtSignature;
  let cachedRootHtmlVariants = bundle.htmlVariants;

  function getRootHtmlVariants() {
    const extScan = scanThirdPartyExtModuleMap({
      dataRoot,
      publicRoot: bundle.publicRoot,
      memo: extModuleHashMemo,
    });
    if (extScan.signature !== cachedRootHtmlSignature) {
      const importMapTag = buildImportMapTag(bundle.coreModuleUrlMap, extScan.urlMap);
      const extCssMapTag = buildExtCssMapTag(extScan.cssUrlMap);
      const html = `${bundle.htmlBeforeImportMap}${importMapTag}\n    ${extCssMapTag}${bundle.htmlAfterImportMap}`;
      cachedRootHtmlVariants = precompress(html, true);
      cachedRootHtmlSignature = extScan.signature;
    }
    return cachedRootHtmlVariants;
  }
  const resolvedReloadRevPath = inferReloadRevPath({ reloadRevPath, configPath, dataRoot });
  const resolvedTelemetryPath = telemetryLogPath
    || (configPath ? path.join(path.dirname(path.resolve(configPath)), "logs", "edge-telemetry.jsonl") : null);
  const resolvedInstallRoot = stRoot && path.basename(path.dirname(path.resolve(stRoot))) === "apps"
    ? path.resolve(stRoot, "..", "..")
    : null;
  let ownsTelemetry = false;
  let telemetryCollector = null;
  if (telemetry && typeof telemetry === "object") {
    telemetryCollector = telemetry;
  } else if (telemetry !== false && (configPath || dataRoot || telemetryOptions)) {
    try {
      telemetryCollector = createTelemetryCollector({
        configPath,
        dataRoot,
        installRoot: resolvedInstallRoot,
        stRoot,
        stVersion: bundle.stVersion,
        ...(telemetryOptions && typeof telemetryOptions === "object" ? telemetryOptions : {}),
      });
      ownsTelemetry = true;
    } catch {
      telemetryCollector = null;
    }
  }
  const staticCache = new Map();
  let staticCacheBytes = 0;
  let libCacheEntry = null;
  let libCacheInflight = null;
  const extStaticCache = new Map();
  let extStaticCacheBytes = 0;
  let nextGenActivitySeq = 1;
  const activeGenerations = new Map();
  const recentGenerations = [];

  const resolvedStateRoot = inferStateRoot({ stateRoot, configPath, dataRoot });
  let ownsLedger = false;
  let resolvedLedgerEngine = null;
  if (ledgerEngine && typeof ledgerEngine === "object") {
    resolvedLedgerEngine = ledgerEngine;
  } else if (ledgerEngine !== false && resolvedStateRoot) {
    try {
      resolvedLedgerEngine = createStoryLedgerEngine({
        stateRoot: resolvedStateRoot,
        dataRoot,
        stUpstreamUrl: `http://${upstreamHost}:${upstreamPort}`,
        getActiveGenerationCount: () => activeGenerations.size,
        ...(ledgerOptions && typeof ledgerOptions === "object" ? ledgerOptions : {}),
      });
      ownsLedger = true;
    } catch {
      resolvedLedgerEngine = null;
    }
  }

  function isDirectLoopbackRequest(req) {
    const remote = String(req.socket?.remoteAddress || "").trim().toLowerCase();
    const isLoopbackAddr = remote === "127.0.0.1" || remote === "::1" || remote === "::ffff:127.0.0.1";
    if (!isLoopbackAddr) return false;
    const headers = req.headers || {};
    if (
      headers["x-forwarded-for"] !== undefined
      || headers["x-real-ip"] !== undefined
      || headers["forwarded"] !== undefined
    ) {
      return false;
    }
    return true;
  }

  function formatGenerationActivity(entry, nowPerf) {
    const refPerf = entry.finishedPerfMs !== null ? entry.finishedPerfMs : nowPerf;
    return {
      id: entry.id,
      method: entry.method,
      path: entry.path,
      state: entry.state,
      startedAt: entry.startedAt,
      elapsedMs: Math.max(0, Math.round(refPerf - entry.startedPerfMs)),
      status: entry.status,
      ttfbMs: entry.ttfbMs,
      isStream: entry.isStream,
      bytesReceived: entry.bytesReceived,
      lastChunkAgoMs: entry.lastChunkPerfMs !== null ? Math.max(0, Math.round(refPerf - entry.lastChunkPerfMs)) : null,
    };
  }

  function snapshotGenerationActivity() {
    const nowPerf = performance.now();
    const active = [];
    for (const entry of activeGenerations.values()) {
      active.push(formatGenerationActivity(entry, nowPerf));
    }
    return {
      activeCount: active.length,
      active,
      recent: recentGenerations.slice(),
    };
  }
  let swSeedCompressed = null;

  function getSwSeedVariants() {
    if (!swSeedCompressed) {
      const payloadBuf = Buffer.from(JSON.stringify(buildSwSeedPayload(bundle)), "utf8");
      const br = zlib.brotliCompressSync(payloadBuf, {
        params: {
          [zlib.constants.BROTLI_PARAM_QUALITY]: 5,
          [zlib.constants.BROTLI_PARAM_SIZE_HINT]: payloadBuf.length,
        },
      });
      const gzip = zlib.gzipSync(payloadBuf, { level: 6 });
      // Drop uncompressed payload buffer so RAM stays ~1.5-2MB; reconstruct on-the-fly only if a client sends no Accept-Encoding
      swSeedCompressed = { br, gzip };
    }
    return swSeedCompressed;
  }

  async function tryServeCoreStatic(req, res, urlPath, versionQuery) {
    const baseCacheControl = getCoreStaticCacheControl(urlPath);
    if (!baseCacheControl) return false;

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
      const hash10 = hash10Sha256(raw);
      const variants = precompress(raw, COMPRESSIBLE_EXTS.has(ext));
      const etag = `"${bundle.stVersion}-${stat.size}-${Math.trunc(stat.mtimeMs)}"`;
      entry = { etag, hash10, contentType, cacheControl: baseCacheControl, variants };

      const entryCost = raw.length + (variants.br?.length || 0) + (variants.gzip?.length || 0);
      if (staticCacheBytes + entryCost <= MAX_RAM_CACHE_BYTES) {
        staticCache.set(relPath, entry);
        staticCacheBytes += entryCost;
      }
    }

    let effectiveCacheControl = entry.cacheControl;
    if (versionQuery && versionQuery.kind === "hash10") {
      effectiveCacheControl = versionQuery.hash === entry.hash10
        ? "public, max-age=31536000, immutable"
        : "no-store";
    }

    if (effectiveCacheControl !== "no-store" && matchesIfNoneMatch(req.headers["if-none-match"], entry.etag)) {
      res.writeHead(304, {
        ETag: entry.etag,
        "Cache-Control": effectiveCacheControl,
        Vary: "Accept-Encoding",
        "X-Nora-Edge": "cache",
      });
      res.end();
      return true;
    }

    const chosen = selectEncoding(req.headers["accept-encoding"], entry.variants);
    const headers = {
      "Content-Type": entry.contentType,
      "Content-Length": String(chosen.body.length),
      "Cache-Control": effectiveCacheControl,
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

  function fetchUpstreamLibJs() {
    return new Promise((resolve) => {
      let settled = false;
      const finish = (val) => {
        if (settled) return;
        settled = true;
        resolve(val);
      };
      const upstreamReq = http.request(
        {
          hostname: upstreamHost,
          port: upstreamPort,
          method: "GET",
          path: "/lib.js",
          headers: { "accept-encoding": "gzip, deflate, br" },
          timeout: 30000,
        },
        (upstreamRes) => {
          if (upstreamRes.statusCode !== 200) {
            upstreamRes.resume();
            finish(null);
            return;
          }
          const ce = upstreamRes.headers["content-encoding"];
          const maxWireBytes = MAX_SINGLE_CACHE_FILE_BYTES * 2;
          const chunks = [];
          let wireSize = 0;
          let exceeded = false;
          upstreamRes.on("data", (chunk) => {
            wireSize += chunk.length;
            if (wireSize > maxWireBytes) {
              exceeded = true;
              upstreamRes.destroy();
              finish(null);
              return;
            }
            chunks.push(chunk);
          });
          upstreamRes.on("end", () => {
            if (exceeded) return;
            const wireBuf = Buffer.concat(chunks);
            const rawBuf = decodeUpstreamBuffer(wireBuf, ce, MAX_SINGLE_CACHE_FILE_BYTES);
            if (!rawBuf || rawBuf.length === 0 || rawBuf.length > MAX_SINGLE_CACHE_FILE_BYTES) {
              finish(null);
              return;
            }
            const hash = crypto.createHash("sha256").update(rawBuf).digest("hex").slice(0, 16);
            const etag = `"${bundle.stVersion}-lib-${rawBuf.length}-${hash}"`;
            const variants = precompress(rawBuf, true);
            const entry = {
              etag,
              contentType: "application/javascript; charset=utf-8",
              cacheControl: "public, max-age=0, must-revalidate",
              variants,
            };
            libCacheEntry = entry;
            finish(entry);
          });
          upstreamRes.on("error", () => finish(null));
        },
      );
      upstreamReq.on("timeout", () => {
        upstreamReq.destroy();
        finish(null);
      });
      upstreamReq.on("error", () => finish(null));
      upstreamReq.end();
    });
  }

  function prewarmLibJs() {
    if (bundle.authEnabled || libCacheEntry) {
      return Promise.resolve(libCacheEntry);
    }
    if (!libCacheInflight) {
      libCacheInflight = fetchUpstreamLibJs().finally(() => {
        libCacheInflight = null;
      });
    }
    return libCacheInflight.catch(() => null);
  }

  async function tryServeLibJs(req, res, urlPath, versionQuery) {
    if (bundle.authEnabled || urlPath !== "/lib.js") return false;
    if (versionQuery && versionQuery.kind === "other") return false;
    const entry = libCacheEntry || await prewarmLibJs();
    if (!entry) return false;

    let effectiveCacheControl = entry.cacheControl;
    if (versionQuery && versionQuery.kind === "hash10") {
      effectiveCacheControl = versionQuery.hash === bundle.libVersionTag
        ? "public, max-age=31536000, immutable"
        : "no-store";
    }

    if (effectiveCacheControl !== "no-store" && matchesIfNoneMatch(req.headers["if-none-match"], entry.etag)) {
      res.writeHead(304, {
        ETag: entry.etag,
        "Cache-Control": effectiveCacheControl,
        Vary: "Accept-Encoding",
        "X-Nora-Edge": "lib-cache",
      });
      res.end();
      return true;
    }

    const chosen = selectEncoding(req.headers["accept-encoding"], entry.variants);
    const headers = {
      "Content-Type": entry.contentType,
      "Content-Length": String(chosen.body.length),
      "Cache-Control": effectiveCacheControl,
      ETag: entry.etag,
      Vary: "Accept-Encoding",
      "X-Content-Type-Options": "nosniff",
      "X-Nora-Edge": "lib-cache",
    };
    if (chosen.encoding) headers["Content-Encoding"] = chosen.encoding;

    res.writeHead(200, headers);
    if (req.method === "HEAD") res.end();
    else res.end(chosen.body);
    return true;
  }

  async function resolveThirdPartyExtFile(extRel) {
    const roots = [];
    if (dataRoot) {
      roots.push(path.join(path.resolve(dataRoot), "default-user", "extensions"));
    }
    roots.push(path.join(bundle.publicRoot, "scripts", "extensions", "third-party"));

    for (const rootDir of roots) {
      let realRoot;
      try {
        realRoot = await fsp.realpath(rootDir);
      } catch {
        continue;
      }
      const candidate = path.resolve(realRoot, extRel);
      if (!candidate.startsWith(realRoot + path.sep)) {
        return null;
      }
      try {
        await fsp.lstat(candidate);
      } catch {
        continue;
      }
      let realFile;
      try {
        realFile = await fsp.realpath(candidate);
      } catch {
        return null;
      }
      if (!realFile.startsWith(realRoot + path.sep)) {
        return null;
      }
      let stat;
      try {
        stat = await fsp.stat(realFile);
      } catch {
        return null;
      }
      if (!stat.isFile() || stat.size > MAX_SINGLE_CACHE_FILE_BYTES) {
        return null;
      }
      return { realFile, stat };
    }
    return null;
  }

  async function tryServeThirdPartyExtStatic(req, res, urlPath, versionQuery) {
    if (bundle.authEnabled || !urlPath.startsWith(THIRD_PARTY_EXT_PREFIX)) return false;
    if (urlPath.toLowerCase().endsWith("/manifest.json")) return false;

    let decoded;
    try {
      decoded = decodeURIComponent(urlPath);
    } catch {
      return false;
    }
    if (
      !decoded.startsWith(THIRD_PARTY_EXT_PREFIX)
      || decoded.includes("..")
      || decoded.includes("\\")
      || decoded.includes("\0")
      || decoded.toLowerCase().endsWith("/manifest.json")
    ) {
      return false;
    }

    const extRel = decoded.slice(THIRD_PARTY_EXT_PREFIX.length);
    const slashIdx = extRel.indexOf("/");
    if (slashIdx <= 0 || slashIdx === extRel.length - 1) return false;
    const segments = extRel.split("/");
    if (segments.some((seg) => !seg || seg === "." || seg === "..")) return false;

    const ext = path.extname(extRel).toLowerCase();
    const contentType = MIME_TYPES[ext];
    if (!contentType) return false;

    const resolved = await resolveThirdPartyExtFile(extRel);
    if (!resolved) return false;
    const { realFile, stat } = resolved;

    const baseCacheControl = "public, max-age=60, stale-while-revalidate=600";
    let entry = extStaticCache.get(realFile);
    if (!entry || entry.size !== stat.size || entry.mtimeMs !== stat.mtimeMs) {
      let raw;
      try {
        raw = await fsp.readFile(realFile);
      } catch {
        return false;
      }
      if (raw.length > MAX_SINGLE_CACHE_FILE_BYTES) return false;
      const hash10 = hash10Sha256(raw);
      const variants = precompress(raw, COMPRESSIBLE_EXTS.has(ext));
      const etag = `"${bundle.stVersion}-ext-${stat.size}-${Math.trunc(stat.mtimeMs)}"`;
      const entryCost = raw.length + (variants.br?.length || 0) + (variants.gzip?.length || 0);
      const nextEntry = {
        etag,
        hash10,
        contentType,
        cacheControl: baseCacheControl,
        size: stat.size,
        mtimeMs: stat.mtimeMs,
        variants,
        cost: entryCost,
      };

      if (entry) {
        extStaticCacheBytes = Math.max(0, extStaticCacheBytes - entry.cost);
        extStaticCache.delete(realFile);
      }
      while (extStaticCache.size > 0 && extStaticCacheBytes + entryCost > MAX_EXT_RAM_CACHE_BYTES) {
        const oldestKey = extStaticCache.keys().next().value;
        const oldestVal = extStaticCache.get(oldestKey);
        extStaticCache.delete(oldestKey);
        if (oldestVal) extStaticCacheBytes = Math.max(0, extStaticCacheBytes - oldestVal.cost);
      }
      if (extStaticCacheBytes + entryCost <= MAX_EXT_RAM_CACHE_BYTES) {
        extStaticCache.set(realFile, nextEntry);
        extStaticCacheBytes += entryCost;
      }
      entry = nextEntry;
    }

    let effectiveCacheControl = entry.cacheControl;
    if (versionQuery && versionQuery.kind === "hash10") {
      effectiveCacheControl = versionQuery.hash === entry.hash10
        ? "public, max-age=31536000, immutable"
        : "no-store";
    }

    if (effectiveCacheControl !== "no-store" && matchesIfNoneMatch(req.headers["if-none-match"], entry.etag)) {
      res.writeHead(304, {
        ETag: entry.etag,
        "Cache-Control": effectiveCacheControl,
        Vary: "Accept-Encoding",
        "X-Nora-Edge": "ext-cache",
      });
      res.end();
      return true;
    }

    const chosen = selectEncoding(req.headers["accept-encoding"], entry.variants);
    const headers = {
      "Content-Type": entry.contentType,
      "Content-Length": String(chosen.body.length),
      "Cache-Control": effectiveCacheControl,
      ETag: entry.etag,
      Vary: "Accept-Encoding",
      "X-Content-Type-Options": "nosniff",
      "X-Nora-Edge": "ext-cache",
    };
    if (chosen.encoding) headers["Content-Encoding"] = chosen.encoding;

    res.writeHead(200, headers);
    if (req.method === "HEAD") res.end();
    else res.end(chosen.body);
    return true;
  }

  function proxyHttp(req, res, urlPath) {
    const started = performance.now();
    const reqMethod = req.method || "GET";
    const isTrackedTelemetry = telemetryCollector?.isTrackedHttpPath?.(reqMethod, urlPath) ?? false;
    const isGenerationPath = STREAM_SNIFF_PATHS.has(urlPath);
    const shouldSniffStream = isGenerationPath;
    let ttfbMs = null;
    let resBytes = 0;
    let upstreamStatus = 0;
    let upstreamContentType = "";
    let isStream = false;
    let sniffBuf = null;
    let sniffDone = true;
    let upstreamEnded = false;
    let upstreamResRef = null;
    let clientAborted = false;
    let telemetryRecorded = false;
    let genActivity = null;
    let genActivityFinalized = false;
    if (isGenerationPath) {
      const genId = `gen-${nextGenActivitySeq}`;
      nextGenActivitySeq += 1;
      genActivity = {
        id: genId,
        method: reqMethod,
        path: urlPath,
        state: "waiting_headers",
        startedAt: new Date().toISOString(),
        startedPerfMs: started,
        status: null,
        ttfbMs: null,
        isStream: false,
        bytesReceived: 0,
        lastChunkPerfMs: null,
        finishedPerfMs: null,
      };
      if (activeGenerations.size >= MAX_ACTIVE_GENERATION_ACTIVITIES) {
        const oldestKey = activeGenerations.keys().next().value;
        if (oldestKey !== undefined) activeGenerations.delete(oldestKey);
      }
      activeGenerations.set(genId, genActivity);
      try {
        resolvedLedgerEngine?.preemptForForegroundGeneration?.();
      } catch {
        // never disrupt foreground generation
      }
    }
    const finalizeGenerationActivity = (finalState) => {
      if (!genActivity || genActivityFinalized) return;
      genActivityFinalized = true;
      activeGenerations.delete(genActivity.id);
      const finishedPerf = performance.now();
      genActivity.finishedPerfMs = finishedPerf;
      genActivity.state = finalState;
      genActivity.status = upstreamStatus || null;
      genActivity.ttfbMs = ttfbMs;
      genActivity.isStream = isStream;
      genActivity.bytesReceived = resBytes;
      recentGenerations.unshift(formatGenerationActivity(genActivity, finishedPerf));
      if (recentGenerations.length > MAX_RECENT_GENERATION_ACTIVITIES) {
        recentGenerations.length = MAX_RECENT_GENERATION_ACTIVITIES;
      }
      try {
        resolvedLedgerEngine?.markForegroundGenerationEnd?.();
      } catch {
        // never disrupt proxy serving
      }
    };
    const recordProxyTelemetry = (aborted) => {
      sniffDone = true;
      sniffBuf = null;
      if (!isTrackedTelemetry || telemetryRecorded) return;
      telemetryRecorded = true;
      try {
        telemetryCollector.recordHttpEvent({
          method: reqMethod,
          path: urlPath,
          status: upstreamStatus,
          ttfbMs,
          totalMs: Math.max(0, Math.round(performance.now() - started)),
          aborted,
          contentType: upstreamContentType,
          isStream,
          headers: req.headers,
        });
      } catch {
        // never disrupt proxy serving due to telemetry
      }
    };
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
        upstreamResRef = upstreamRes;
        if (clientAborted || res.destroyed || res.writableEnded) {
          upstreamRes.on("error", () => {});
          upstreamRes.destroy();
          return;
        }
        ttfbMs = Math.round(performance.now() - started);
        upstreamStatus = upstreamRes.statusCode || 502;
        upstreamContentType = String(upstreamRes.headers["content-type"] || "");
        const ctLower = upstreamContentType.toLowerCase();
        isStream = ctLower.includes("text/event-stream");
        if (genActivity) {
          genActivity.ttfbMs = ttfbMs;
          genActivity.status = upstreamStatus;
          genActivity.isStream = isStream;
          genActivity.state = upstreamStatus >= 400 ? "upstream_error" : "streaming";
        }
        const canSniffBody = shouldSniffStream
          && !isStream
          && upstreamStatus >= 200
          && upstreamStatus < 300
          && !ctLower.includes("application/json");
        sniffDone = !canSniffBody;
        sniffBuf = canSniffBody ? Buffer.alloc(0) : null;
        const outHeaders = { ...upstreamRes.headers };
        if (urlPath.startsWith("/scripts/extensions/third-party/")) {
          outHeaders["cache-control"] = "private, no-cache, must-revalidate";
        }
        res.writeHead(upstreamStatus, outHeaders);
        upstreamRes.on("data", (chunk) => {
          resBytes += chunk.length;
          if (genActivity) {
            genActivity.bytesReceived = resBytes;
            genActivity.lastChunkPerfMs = performance.now();
          }
          if (!sniffDone && chunk.length > 0) {
            const needed = MAX_STREAM_SNIFF_BYTES - sniffBuf.length;
            if (needed > 0) {
              const slice = chunk.length > needed ? chunk.subarray(0, needed) : chunk;
              sniffBuf = sniffBuf.length === 0 ? Buffer.from(slice) : Buffer.concat([sniffBuf, slice]);
            }
            const trimmed = sniffBuf.toString("utf8").trimStart();
            if (SSE_FRAME_START_RE.test(trimmed)) {
              isStream = true;
              if (genActivity) genActivity.isStream = true;
              sniffDone = true;
              sniffBuf = null;
            } else if (
              sniffBuf.length >= MAX_STREAM_SNIFF_BYTES
              || (trimmed.length > 0 && !"data:".startsWith(trimmed) && !"event:".startsWith(trimmed))
            ) {
              sniffDone = true;
              sniffBuf = null;
            }
          }
        });
        upstreamRes.on("end", () => {
          upstreamEnded = true;
          finalizeGenerationActivity(upstreamStatus >= 400 ? "upstream_error" : "completed");
          recordProxyTelemetry(false);
          const totalMs = Math.round(performance.now() - started);
          if (shouldLogServerReq(urlPath, totalMs)) {
            appendTelemetryRecord(resolvedTelemetryPath, {
              ts: new Date().toISOString(),
              type: "server_req",
              edge: "upstream",
              method: reqMethod,
              path: urlPath,
              status: upstreamStatus,
              ttfbMs,
              totalMs,
              bytes: resBytes,
            });
          }
        });
        upstreamRes.on("aborted", () => {
          finalizeGenerationActivity("aborted");
          recordProxyTelemetry(true);
        });
        upstreamRes.on("error", () => {
          finalizeGenerationActivity("aborted");
          recordProxyTelemetry(true);
        });
        upstreamRes.pipe(res);
      },
    );

    res.on("close", () => {
      if (!upstreamEnded && !res.writableFinished) {
        clientAborted = true;
        finalizeGenerationActivity("aborted");
        recordProxyTelemetry(true);
        if (!upstreamReq.destroyed) {
          upstreamReq.destroy();
        }
        if (upstreamResRef && !upstreamResRef.destroyed) {
          upstreamResRef.destroy();
        }
      }
    });

    upstreamReq.on("error", () => {
      if (clientAborted || res.destroyed || res.writableEnded) return;
      if (!upstreamStatus) upstreamStatus = 502;
      finalizeGenerationActivity("upstream_error");
      recordProxyTelemetry(false);
      if (!res.headersSent) {
        res.writeHead(502, { "Content-Type": "text/plain; charset=utf-8" });
      }
      res.end("SillyTavern upstream is starting or unavailable.\n反馈与交流：ClawChat 找 Milo 或 QQ 群 904830926");
    });

    req.pipe(upstreamReq);
  }

  function sendLedgerJson(res, statusCode, payload, isHead = false, extraHeaders = null) {
    const body = Buffer.from(JSON.stringify(payload), "utf8");
    const headers = {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Length": String(body.length),
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "X-Nora-Edge": "ledger",
      ...(extraHeaders || {}),
    };
    res.writeHead(statusCode, headers);
    if (isHead) res.end();
    else res.end(body);
  }

  function isSameOriginLedgerPost(req) {
    const secFetchSite = String(req.headers["sec-fetch-site"] || "").trim().toLowerCase();
    if (secFetchSite === "cross-site") return false;
    const originHeader = req.headers.origin;
    if (originHeader !== undefined) {
      const rawOrigin = String(originHeader || "").trim();
      const hostHeader = String(req.headers.host || "").trim().toLowerCase();
      if (!rawOrigin || !hostHeader) return false;
      try {
        const parsedOrigin = new URL(rawOrigin);
        if (parsedOrigin.host.toLowerCase() !== hostHeader) return false;
      } catch {
        return false;
      }
    }
    return true;
  }

  function readLedgerJsonBody(req, maxBytes = MAX_LEDGER_BODY_BYTES) {
    return new Promise((resolve, reject) => {
      let size = 0;
      const chunks = [];
      let done = false;
      req.on("data", (chunk) => {
        if (done) return;
        size += chunk.length;
        if (size > maxBytes) {
          done = true;
          chunks.length = 0;
          const err = new Error("Payload too large");
          err.statusCode = 413;
          reject(err);
          return;
        }
        chunks.push(chunk);
      });
      req.on("end", () => {
        if (done) return;
        done = true;
        try {
          const raw = Buffer.concat(chunks).toString("utf8");
          const parsed = raw.trim() ? JSON.parse(raw) : {};
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
            const err = new Error("Request body must be a JSON object");
            err.statusCode = 400;
            reject(err);
            return;
          }
          resolve(parsed);
        } catch {
          const err = new Error("Malformed JSON body");
          err.statusCode = 400;
          reject(err);
        }
      });
      req.on("error", () => {
        if (done) return;
        done = true;
        const err = new Error("Request stream error");
        err.statusCode = 400;
        reject(err);
      });
    });
  }

  async function handleLedgerRoute(req, res, urlPath, parsed) {
    const method = req.method || "GET";
    const isHead = method === "HEAD";
    if (bundle.authEnabled) {
      sendLedgerJson(res, 403, { ok: false, error: "LEDGER_AUTH_DISABLED" }, isHead);
      return;
    }
    if (!resolvedLedgerEngine) {
      sendLedgerJson(res, 503, { ok: false, error: "LEDGER_UNAVAILABLE" }, isHead);
      return;
    }

    const action = urlPath.slice(LEDGER_ROUTE_PREFIX.length);
    if (method === "GET" || method === "HEAD") {
      if (action === "config") {
        sendLedgerJson(res, 200, resolvedLedgerEngine.getConfig(), isHead);
        return;
      }
      if (action === "state") {
        const characterId = parsed.searchParams.get("characterId") || null;
        const chatId = parsed.searchParams.get("chatId") || null;
        try {
          sendLedgerJson(res, 200, await resolvedLedgerEngine.getState({ characterId, chatId }), isHead);
        } catch (err) {
          const status = err?.code === "LEDGER_UNSAFE_PATH" || err?.code === "LEDGER_SYMLINK_FORBIDDEN" ? 400 : 500;
          sendLedgerJson(res, status, { ok: false, error: err?.code || "LEDGER_ERROR" }, isHead);
        }
        return;
      }
      sendLedgerJson(res, 404, { ok: false, error: "NOT_FOUND" }, isHead);
      return;
    }

    if (method !== "POST") {
      sendLedgerJson(res, 405, { ok: false, error: "METHOD_NOT_ALLOWED" });
      return;
    }

    if (String(req.headers["x-nora-ledger"] || "").trim() !== "1") {
      sendLedgerJson(res, 403, { ok: false, error: "LEDGER_CSRF_HEADER_REQUIRED" });
      return;
    }
    if (!isSameOriginLedgerPost(req)) {
      sendLedgerJson(res, 403, { ok: false, error: "LEDGER_CROSS_ORIGIN_FORBIDDEN" });
      return;
    }
    const contentType = String(req.headers["content-type"] || "").toLowerCase();
    if (!contentType.includes("application/json")) {
      sendLedgerJson(res, 415, { ok: false, error: "LEDGER_JSON_REQUIRED" });
      return;
    }

    let body;
    const maxBodyBytes = action === "context" || action === "notify"
      ? MAX_LEDGER_LARGE_BODY_BYTES
      : MAX_LEDGER_BODY_BYTES;
    try {
      body = await readLedgerJsonBody(req, maxBodyBytes);
    } catch (err) {
      if (!res.headersSent) {
        const status = err?.statusCode || 400;
        sendLedgerJson(
          res,
          status,
          { ok: false, error: err?.message || "BAD_REQUEST" },
          false,
          status === 413 ? { Connection: "close" } : null,
        );
      }
      return;
    }

    try {
      if (action === "context") {
        const result = await resolvedLedgerEngine.getContext({
          characterId: body.characterId,
          chatId: body.chatId,
          chat: Array.isArray(body.chat) ? body.chat : null,
          floorDigests: Array.isArray(body.floorDigests) ? body.floorDigests : null,
          floorRoles: typeof body.floorRoles === "string" ? body.floorRoles : null,
          readOnly: body.readOnly === true,
        });
        sendLedgerJson(res, 200, { ok: true, ...result });
        return;
      }
      if (action === "notify") {
        const result = await resolvedLedgerEngine.notify({
          characterId: body.characterId,
          chatId: body.chatId,
          chat: Array.isArray(body.chat) ? body.chat : null,
          floorDigests: Array.isArray(body.floorDigests) ? body.floorDigests : null,
          reconcileOnly: body.reconcileOnly === true,
        });
        sendLedgerJson(res, 200, result);
        return;
      }
      if (action === "catchup") {
        const result = await resolvedLedgerEngine.catchup({
          characterId: body.characterId,
          chatId: body.chatId,
          chat: Array.isArray(body.chat) ? body.chat : null,
        });
        sendLedgerJson(res, 200, result);
        return;
      }
      if (action === "skip-history") {
        const result = await resolvedLedgerEngine.skipHistory({
          characterId: body.characterId,
          chatId: body.chatId,
          chat: Array.isArray(body.chat) ? body.chat : null,
        });
        sendLedgerJson(res, 200, result);
        return;
      }
      if (action === "config") {
        const result = resolvedLedgerEngine.updateConfig(body);
        sendLedgerJson(res, 200, result);
        return;
      }
      if (action === "rebuild") {
        const result = await resolvedLedgerEngine.rebuild({
          characterId: body.characterId,
          chatId: body.chatId,
          chat: Array.isArray(body.chat) ? body.chat : null,
        });
        sendLedgerJson(res, 200, result);
        return;
      }
      sendLedgerJson(res, 404, { ok: false, error: "NOT_FOUND" });
    } catch (err) {
      const badInput =
        err?.code === "LEDGER_UNSAFE_PATH"
        || err?.code === "LEDGER_SYMLINK_FORBIDDEN"
        || err?.code === "LEDGER_BAD_REQUEST"
        || err?.code === "LEDGER_INVALID_URL";
      sendLedgerJson(res, badInput ? 400 : 500, { ok: false, error: err?.code || "LEDGER_ERROR" });
    }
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
          try {
            telemetryCollector?.recordBootEvent?.(payload, req.headers["user-agent"]);
          } catch {
            // never disrupt proxy serving due to telemetry
          }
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

      if (urlPath === GENERATION_ACTIVITY_PATH) {
        if ((method === "GET" || method === "HEAD") && isDirectLoopbackRequest(req)) {
          const body = Buffer.from(JSON.stringify(snapshotGenerationActivity()), "utf8");
          res.writeHead(200, {
            "Content-Type": "application/json; charset=utf-8",
            "Content-Length": String(body.length),
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
            "X-Nora-Edge": "generation-activity",
          });
          if (method === "HEAD") res.end();
          else res.end(body);
          return;
        }
        res.writeHead(404, {
          "Content-Type": "text/plain; charset=utf-8",
          "Cache-Control": "no-store",
        });
        if (method === "HEAD") res.end();
        else res.end("Not Found");
        return;
      }

      if (urlPath.startsWith(LEDGER_ROUTE_PREFIX)) {
        await handleLedgerRoute(req, res, urlPath, parsed);
        return;
      }

      if (method === "POST" && urlPath === "/__nora_edge/telemetry") {
        handleTelemetryPost(req, res);
        return;
      }

      if (method === "GET" || method === "HEAD") {
        // 0. Passive reload revision endpoint (only when auth is disabled; strictly no-store)
        if (!bundle.authEnabled && urlPath === "/__nora_edge/rev") {
          const rev = readMcpReloadRev(resolvedReloadRevPath);
          const body = Buffer.from(JSON.stringify({ rev }), "utf8");
          res.writeHead(200, {
            "Content-Type": "application/json; charset=utf-8",
            "Content-Length": String(body.length),
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
            "X-Nora-Edge": "reload-rev",
          });
          if (method === "HEAD") res.end();
          else res.end(body);
          return;
        }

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

        // 1c. Serve pre-warmed static template/manifest/extension-graph pack from memory
        if (bundle.bootPackPath && urlPath === bundle.bootPackPath && bundle.bootPackVariants) {
          const chosen = selectEncoding(req.headers["accept-encoding"], bundle.bootPackVariants);
          const headers = {
            "Content-Type": "application/json; charset=utf-8",
            "Content-Length": String(chosen.body.length),
            "Cache-Control": "public, max-age=31536000, immutable",
            Vary: "Accept-Encoding",
            "X-Content-Type-Options": "nosniff",
            "X-Nora-Edge": "boot-pack",
          };
          if (chosen.encoding) headers["Content-Encoding"] = chosen.encoding;
          res.writeHead(200, headers);
          if (method === "HEAD") res.end();
          else res.end(chosen.body);
          return;
        }

        // 1d. Serve fingerprinted static-asset Service Worker at root scope (with legacy /nora-edge-sw.js alias)
        if (!bundle.authEnabled && (urlPath === bundle.swPath || urlPath === LEGACY_SW_PATH) && bundle.swVariants) {
          const chosen = selectEncoding(req.headers["accept-encoding"], bundle.swVariants);
          const headers = {
            "Content-Type": "application/javascript; charset=utf-8",
            "Content-Length": String(chosen.body.length),
            "Cache-Control": "no-cache",
            "Service-Worker-Allowed": "/",
            Vary: "Accept-Encoding",
            "X-Content-Type-Options": "nosniff",
            "X-Nora-Edge": "sw",
          };
          if (chosen.encoding) headers["Content-Encoding"] = chosen.encoding;
          res.writeHead(200, headers);
          if (method === "HEAD") res.end();
          else res.end(chosen.body);
          return;
        }

        // 1e. Serve lazily-built static-asset seed bundle for one-shot Service Worker CacheStorage population
        if (!bundle.authEnabled && bundle.swSeedPath && urlPath === bundle.swSeedPath) {
          const variants = getSwSeedVariants();
          const ae = String(req.headers["accept-encoding"] || "").toLowerCase();
          let encoding = null;
          let body;
          if (/\bbr\b/.test(ae)) {
            encoding = "br";
            body = variants.br;
          } else if (/\bgzip\b/.test(ae)) {
            encoding = "gzip";
            body = variants.gzip;
          } else {
            body = zlib.gunzipSync(variants.gzip);
          }
          const headers = {
            "Content-Type": "application/json; charset=utf-8",
            "Content-Length": String(body.length),
            "Cache-Control": "public, max-age=31536000, immutable",
            Vary: "Accept-Encoding",
            "X-Content-Type-Options": "nosniff",
            "X-Nora-Edge": "sw-seed",
          };
          if (encoding) headers["Content-Encoding"] = encoding;
          res.writeHead(200, headers);
          if (method === "HEAD") res.end();
          else res.end(body);
          return;
        }

        // 2. Serve accelerated root HTML (only when auth/login gate is disabled).
        // Ignore query strings on `/` because ST always sends public/index.html
        // while mobile / Liveware wrappers often append query params.
        if (!bundle.authEnabled && (urlPath === "/" || urlPath === "/index.html")) {
          const chosen = selectEncoding(req.headers["accept-encoding"], getRootHtmlVariants());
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
          const setCookies = [];
          if (prevVer !== bundle.stVersion) {
            setCookies.push(`nora_st_ver=${encodeURIComponent(bundle.stVersion)}; Path=/; SameSite=Lax`);
            if (prevVer) {
              headers["Clear-Site-Data"] = '"cache"';
            }
          }
          const currentRev = readMcpReloadRev(resolvedReloadRevPath);
          setCookies.push(`nora_mcp_rev=${currentRev}; Path=/; SameSite=Lax`);
          headers["Set-Cookie"] = setCookies;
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
            ua: String(req.headers["user-agent"] || "").slice(0, 120),
            status: 200,
            ttfbMs: 0,
            totalMs: 0,
            bytes: chosen.body.length,
          });
          return;
        }

        const versionQuery = parseVersionQuery(parsed.search);

        // 3. Serve tiered ST core static assets from RAM cache
        if (await tryServeCoreStatic(req, res, urlPath, versionQuery)) {
          return;
        }

        // 3b. Serve webpack-compiled /lib.js from single-flight precompressed RAM cache
        if (await tryServeLibJs(req, res, urlPath, versionQuery)) {
          return;
        }

        // 3c. Serve third-party extension non-manifest static assets with mtime-fingerprinted RAM cache
        if (await tryServeThirdPartyExtStatic(req, res, urlPath, versionQuery)) {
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

  server.on("close", () => {
    if (ownsLedger && resolvedLedgerEngine) {
      try {
        resolvedLedgerEngine.shutdown();
      } catch {
        // ignore
      }
    }
    if (ownsTelemetry && telemetryCollector) {
      try {
        telemetryCollector.stop();
      } catch {
        // ignore
      }
    }
  });

  return { server, bundle, telemetry: telemetryCollector, ledger: resolvedLedgerEngine, prewarmLibJs };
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
  let telemetryRef = null;
  let ledgerRef = null;
  let shuttingDown = false;

  const shutdown = (sig) => {
    if (shuttingDown) return;
    shuttingDown = true;
    const hardExit = setTimeout(() => process.exit(0), 5000);
    hardExit.unref();
    try {
      ledgerRef?.shutdown?.();
    } catch {
      // ignore
    }
    const flushPromise = telemetryRef
      ? Promise.resolve(telemetryRef.shutdown()).catch(() => {})
      : Promise.resolve();
    const childExitPromise = new Promise((resolve) => {
      if (child && !child.killed) {
        child.once("exit", () => resolve());
        child.kill(sig);
      } else {
        resolve();
      }
    });
    Promise.all([flushPromise, childExitPromise]).finally(() => process.exit(0));
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));

  if (!args.noSpawn) {
    try {
      const defaultApiResult = ensureDefaultVanillaStApi({
        configPath,
        dataRoot,
        env: process.env,
      });
      if (
        defaultApiResult?.status === "seeded"
        || defaultApiResult?.status === "refreshed"
        || defaultApiResult?.status === "overridden"
      ) {
        console.log(
          `[st-edge-proxy] default ST API: status=${defaultApiResult.status} reason=${defaultApiResult.reason}`
          + (defaultApiResult.state?.model ? ` model=${defaultApiResult.state.model}` : ""),
        );
      }
    } catch {
      console.warn("[st-edge-proxy] default ST API pre-init skipped unexpectedly.");
    }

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

    child.once("exit", (code, signal) => {
      if (!shuttingDown) {
        console.error(`[st-edge-proxy] upstream SillyTavern exited unexpectedly (code=${code}, signal=${signal})`);
        process.exit(code ?? 1);
      }
    });

    const ready = await waitForUpstreamReady(upstreamPort, 60000);
    if (!ready) {
      console.error(`[st-edge-proxy] upstream SillyTavern on 127.0.0.1:${upstreamPort} did not become healthy within 60s`);
      shutdown("SIGTERM");
      return;
    }
  }

  const { server, bundle, telemetry, ledger, prewarmLibJs } = createEdgeProxyServer({
    stRoot,
    upstreamHost: "127.0.0.1",
    upstreamPort,
    configPath,
    dataRoot,
  });
  telemetryRef = telemetry;
  ledgerRef = ledger;

  server.listen(port, "127.0.0.1", () => {
    console.log(
      `[st-edge-proxy] listening on http://127.0.0.1:${port} -> upstream 127.0.0.1:${upstreamPort} `
      + `(st=${bundle.stVersion}, bundledCss=${bundle.bundledCssCount}, bundledLibs=${bundle.bundledLibsCount}, `
      + `bootPackFiles=${bundle.bootPackFileCount}, extMods=${bundle.bootPackExtModuleCount}, preloads=${bundle.modulePreloadCount})`,
    );
    // Warm webpack-compiled /lib.js asynchronously right after upstream is ready so first visit skips cold compression.
    if (!args.noSpawn) {
      void prewarmLibJs();
    }
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error("[st-edge-proxy] fatal:", error);
    process.exit(1);
  });
}
