import dns from "node:dns/promises";
import net from "node:net";
import { extractVisibleText, stripHtmlComments } from "./bounded-fold.js";
import { isBlockedIp } from "./connection-config.js";
import { redactSecrets } from "./redact.js";
import { isRecord, isSensitiveKeyName, type TavernHelperScriptInfo } from "./st-helpers.js";

const EXTERNAL_APP_TIMEOUT_MS = 4000;
const EXTERNAL_APP_MAX_BYTES = 1_572_864; // 1.5 MB
const EXTERNAL_APP_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const EXTERNAL_APP_CACHE_MAX_ENTRIES = 64;
const MAX_EXTERNAL_APPS_PER_SNAPSHOT = 2;
const MAX_EXTERNAL_REDIRECTS = 2;

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "ip6-localhost",
  "ip6-loopback",
  "metadata",
  "metadata.google.internal",
  "metadata.goog",
  "metadata.azure.internal",
  "instance-data",
  "instance-data.ec2.internal",
]);

const BLOCKED_HOSTNAME_SUFFIXES = [
  ".localhost",
  ".local",
  ".internal",
  ".localdomain",
];

const STATIC_ASSET_EXT_RE = /\.(?:woff2?|ttf|otf|eot|png|jpe?g|gif|webp|svg|ico|bmp|avif|mp3|mp4|wav|ogg|webm|css|map|pdf|zip|rar|7z)$/i;

const EXCLUDED_LIB_DOMAINS = new Set([
  "fonts.googleapis.com",
  "fonts.gstatic.com",
  "cdn.tailwindcss.com",
  "www.googletagmanager.com",
  "www.google-analytics.com",
]);

const EXCLUDED_LIB_PATH_RE = /(?:^|[/@._-])(?:magvarupdate|mvu[_-]?zod|jquery|vue(?:\.global|\.esm|\.runtime)?(?:\.prod)?|react(?:-dom)?(?:\.production)?|tailwindcss|font-?awesome|lucide(?:-react)?|bootstrap|lodash|axios|marked|dompurify|highlight(?:\.min)?|prismjs?|echarts|chart(?:\.umd)?|three(?:\.min)?|gsap|animate|normalize|zod(?:\.min)?|eruda|vconsole|sweetalert2?|toastify|dayjs|moment|alpinejs|polyfill)(?:[/@._-]|$)/i;

const AUTHOR_GUIDE_POSITIVE_RE = /(?:说明|指南|必看|必读|前言|玩法|操作|手册|设定开关|开关说明|常见问题|注意事项|使用说明|游玩|作者的话|作者说明|更新日志|版本说明|配置说明|faq|q&a|readme|guide|manual|notice|tutorial|changelog)/i;

const AUTHOR_GUIDE_SPOILER_EXCLUDE_RE = /(?:真相|底牌|剧透|幕后|结局|反转|伏笔|秘密|背景设定|人物设定|角色设定|人物档案|角色档案|人物小传|剧情线|主线剧情|隐藏剧情|剧情概要|世界观设定|spoiler|backstory|lore\s*secret|plot\s*twist)/i;

const STANDARD_HTML_AND_SVG_TAGS = new Set([
  "a", "abbr", "address", "animate", "area", "article", "aside", "audio", "b", "base", "bdi", "bdo",
  "blockquote", "body", "br", "button", "canvas", "caption", "center", "circle", "cite", "clippath",
  "code", "col", "colgroup", "data", "datalist", "dd", "defs", "del", "desc", "details", "dfn", "dialog",
  "div", "dl", "dt", "ellipse", "em", "embed", "fieldset", "figcaption", "figure", "filter", "font",
  "footer", "foreignobject", "form", "g", "h1", "h2", "h3", "h4", "h5", "h6", "head", "header", "hgroup",
  "hr", "html", "i", "iframe", "image", "img", "input", "ins", "kbd", "label", "legend", "li",
  "lineargradient", "line", "link", "main", "map", "mark", "marker", "mask", "menu", "meta", "meter",
  "nav", "noscript", "object", "ol", "optgroup", "option", "output", "p", "param", "path", "pattern",
  "picture", "polygon", "polyline", "pre", "progress", "q", "radialgradient", "rect", "rp", "rt", "ruby",
  "s", "samp", "script", "search", "section", "select", "slot", "small", "source", "span", "stop",
  "strike", "strong", "style", "sub", "summary", "sup", "svg", "switch", "symbol", "table", "tbody", "td",
  "template", "text", "textarea", "tfoot", "th", "thead", "time", "title", "tr", "track", "tspan", "u",
  "ul", "use", "var", "video", "view", "wbr",
]);

const GUIDE_STRING_SIGNAL_RE = /(?:Q[1-9]\s*[：:.、）)]|常见问题|FAQ|使用说明|游玩指南|操作说明|操作指南|玩法说明|注意事项|核心应用|用户深度|深度(?:改为|设为|调为|建议|为\s*\d)|掉格式|DeepSeek|(?<![A-Za-z])DS(?![A-Za-z])|副\s*API|subApi|auxApi|secondaryApi|JS-Slash-Runner|酒馆助手|派单|接单|开局|白屏|无法显示|不显示|状态栏|小手机|正则|世界书|破限|预设|标签|<[A-Za-z][A-Za-z0-9_-]{2,20}>)/i;

const GUIDE_PAIR_KEY_PROPS = new Set(["key", "title", "label", "q", "question"]);
const GUIDE_PAIR_DESC_PROPS = new Set(["desc", "description", "content", "text", "a", "answer", "value"]);
const MINIFIED_CODE_FRAGMENT_RE = /(?:^(?:M\d|rgba?\(|linear-gradient|function\s*\()|^(?:['"`]?\s*[\]})]+[,;:])|['"]\}\]\},\{|['"]\);|\bconst\s+[A-Za-z_$[\]{}]|\breturn\s+[\w$([{!'"`]|\bawait\s*\(|=>|\.slice\s*\()/;
const REGEX_PRECEDING_KEYWORDS = new Set([
  "return", "case", "throw", "in", "of", "typeof", "void", "delete", "new", "else", "do", "yield", "await",
]);
const REGEX_PRECEDING_PUNCT = new Set([
  "(", "[", "{", "}", ",", ";", ":", "=", "!", "?", "&", "|", "^", "~", "+", "-", "*", "%", "<", ">",
]);
const MAX_GUIDE_CANDIDATE_POOL = 120;

const CONFIG_KEY_SIGNAL_RE = /\b(subApi|auxApi|secondaryApi|backupApi|phoneApi|extraApi|customApi|apiUrl|apiKey|baseUrl|modelName|tavern_helper)\b/g;

export interface ExternalAppFetchOptions {
  fetchImpl?: typeof fetch;
  dnsLookup?: (hostname: string) => Promise<Array<{ address: string; family: number }>>;
  allowLoopbackForTest?: boolean;
  timeoutMs?: number;
  maxBytes?: number;
}

export interface ExternalAppDigest {
  url: string;
  effectiveUrl?: string;
  usedFallback?: boolean;
  followedBundleUrl?: string;
  status: "ok" | "blocked-ssrf" | "fetch-failed" | "timeout";
  httpStatus?: number;
  visibleText?: string;
  scriptGuides?: string[];
  tagProtocols?: string[];
  configKeys?: string[];
}

export interface WorldbookAuthorGuide {
  uid: number;
  title: string;
  enabled: boolean;
  triggerMode: "constant" | "selective" | "keyword";
  preview: string;
}

export interface EmbeddedUiGuide {
  source: "regex" | "tavern_helper";
  name: string;
  enabled: boolean;
  visibleGuide: string;
}

export interface CharacterVariablesSummary {
  format: "object" | "tuple" | "none";
  keyCount: number;
  fields: Record<string, unknown>;
}

interface CacheEntry {
  expiresAt: number;
  digest: ExternalAppDigest;
}

const externalAppCache = new Map<string, CacheEntry>();

export function clearExternalAppDigestCache(): void {
  externalAppCache.clear();
}

function clipClean(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  let end = Math.max(0, maxChars - 1);
  if (end > 0) {
    const code = text.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  }
  return `${text.slice(0, end).trimEnd()}…`;
}

function normalizeHost(hostname: string): string {
  const lower = hostname.trim().toLowerCase();
  if (lower.startsWith("[") && lower.endsWith("]")) return lower.slice(1, -1);
  return lower.endsWith(".") ? lower.slice(0, -1) : lower;
}

function isUrlSafeSyntax(rawUrl: string, allowLoopbackForTest: boolean): { ok: true; parsed: URL; host: string } | { ok: false } {
  const trimmed = String(rawUrl || "").trim();
  if (!trimmed || trimmed.length > 2048) return { ok: false };
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false };
  }
  if (parsed.username || parsed.password) return { ok: false };

  const host = normalizeHost(parsed.hostname);
  if (!host) return { ok: false };

  const isLoopbackLiteral = host === "127.0.0.1" || host === "::1";
  if (parsed.protocol !== "https:") {
    if (!(allowLoopbackForTest && parsed.protocol === "http:" && isLoopbackLiteral)) {
      return { ok: false };
    }
  }

  if (!(allowLoopbackForTest && isLoopbackLiteral)) {
    if (BLOCKED_HOSTNAMES.has(host) || BLOCKED_HOSTNAME_SUFFIXES.some((s) => host.endsWith(s))) {
      return { ok: false };
    }
    if (net.isIP(host) !== 0 && isBlockedIp(host, false)) {
      return { ok: false };
    }
  }
  return { ok: true, parsed, host };
}

async function isUrlSsrfSafe(rawUrl: string, options?: ExternalAppFetchOptions): Promise<{ ok: true; parsed: URL } | { ok: false }> {
  const allowLoopback = options?.allowLoopbackForTest === true;
  const syntax = isUrlSafeSyntax(rawUrl, allowLoopback);
  if (!syntax.ok) return { ok: false };
  const { parsed, host } = syntax;

  if (net.isIP(host) === 0) {
    const lookup = options?.dnsLookup
      ? options.dnsLookup
      : (hostname: string) => dns.lookup(hostname, { all: true, verbatim: true });
    let records: Array<{ address: string; family: number }>;
    try {
      records = await lookup(host);
    } catch {
      // Let fetch fail cleanly as fetch-failed (offline degradation) instead of mislabeling DNS outage as SSRF
      return { ok: true, parsed };
    }
    for (const rec of records) {
      if (isBlockedIp(rec.address, allowLoopback)) {
        return { ok: false };
      }
    }
  }
  return { ok: true, parsed };
}

/**
 * Filter card externalUrls to genuine https:// external frontend application entries,
 * excluding fonts, images, stylesheets, and generic foundation libraries (MagVarUpdate, mvu_zod, jquery, etc.).
 */
export function filterExternalAppUrls(urls: readonly string[], allowLoopbackForTest = false): string[] {
  const candidates: Array<{ url: string; priority: number }> = [];
  const seen = new Set<string>();

  for (const raw of urls) {
    const trimmed = String(raw || "").trim();
    if (!trimmed || seen.has(trimmed)) continue;
    const syntax = isUrlSafeSyntax(trimmed, allowLoopbackForTest);
    if (!syntax.ok) continue;
    const { parsed, host } = syntax;

    if (EXCLUDED_LIB_DOMAINS.has(host)) continue;
    const pathname = parsed.pathname || "/";
    if (STATIC_ASSET_EXT_RE.test(pathname)) continue;
    if (EXCLUDED_LIB_PATH_RE.test(pathname)) continue;

    // Exclude npm CDN bare library packages unless they point to an HTML app entry
    const isHtmlEntry = /\.html?$/i.test(pathname);
    if (host === "cdn.jsdelivr.net" && pathname.startsWith("/npm/") && !isHtmlEntry) continue;
    if (host === "unpkg.com" && !isHtmlEntry) continue;
    if (host === "cdnjs.cloudflare.com" && !isHtmlEntry) continue;

    seen.add(trimmed);
    const priority = isHtmlEntry ? 0 : (/\.m?js$/i.test(pathname) ? 2 : 1);
    candidates.push({ url: trimmed, priority });
  }

  candidates.sort((a, b) => a.priority - b.priority);
  return candidates.slice(0, MAX_EXTERNAL_APPS_PER_SNAPSHOT).map((c) => c.url);
}

/**
 * Map `https://cdn.jsdelivr.net/gh/<owner>/<repo>@<ref>/<path>` to
 * `https://raw.githubusercontent.com/<owner>/<repo>/<ref>/<path>` for 403/404 fallback.
 */
export function buildJsDelivrGitHubFallbackUrl(rawUrl: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(String(rawUrl || "").trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" || normalizeHost(parsed.hostname) !== "cdn.jsdelivr.net") {
    return null;
  }
  const match = /^\/gh\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)@([^/]+)\/(.+)$/.exec(parsed.pathname);
  if (!match) return null;
  const [, owner, repo, ref, filePath] = match;
  if (filePath.split("/").some((seg) => seg === ".." || seg === ".")) return null;
  return `https://raw.githubusercontent.com/${owner}/${repo}/${ref}/${filePath}`;
}

async function readBoundedBody(response: Response, maxBytes: number): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < maxBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.length === 0) continue;
      const remaining = maxBytes - total;
      const slice = value.length > remaining ? value.subarray(0, remaining) : value;
      chunks.push(slice);
      total += slice.length;
      if (total >= maxBytes) break;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return Buffer.concat(chunks.map((c) => Buffer.from(c.buffer, c.byteOffset, c.byteLength))).toString("utf8");
}

async function fetchSafeWithDeadline(
  rawUrl: string,
  deadlineMs: number,
  maxBytes: number,
  options?: ExternalAppFetchOptions,
): Promise<{ status: "ok"; httpStatus: number; body: string; finalUrl: string } | { status: "blocked-ssrf" | "timeout" | "fetch-failed"; httpStatus?: number }> {
  const fetchImpl = options?.fetchImpl ?? fetch;
  let currentUrl = rawUrl;

  for (let hop = 0; hop <= MAX_EXTERNAL_REDIRECTS; hop += 1) {
    const safeCheck = await isUrlSsrfSafe(currentUrl, options);
    if (!safeCheck.ok) return { status: "blocked-ssrf" };

    const remainingMs = deadlineMs - Date.now();
    if (remainingMs <= 10) return { status: "timeout" };

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), remainingMs);
    try {
      const resp = await fetchImpl(currentUrl, {
        method: "GET",
        redirect: "manual",
        signal: controller.signal,
        headers: {
          Accept: "text/html,application/javascript,text/javascript,text/plain;q=0.9,*/*;q=0.5",
        },
      });

      if (resp.status >= 300 && resp.status < 400) {
        const loc = resp.headers.get("location");
        await resp.body?.cancel().catch(() => {});
        if (!loc || hop === MAX_EXTERNAL_REDIRECTS) {
          return { status: "fetch-failed", httpStatus: resp.status };
        }
        try {
          currentUrl = new URL(loc, currentUrl).toString();
        } catch {
          return { status: "blocked-ssrf" };
        }
        continue;
      }

      if (!resp.ok) {
        await resp.body?.cancel().catch(() => {});
        return { status: "ok", httpStatus: resp.status, body: "", finalUrl: currentUrl };
      }

      const body = await readBoundedBody(resp, maxBytes);
      return { status: "ok", httpStatus: resp.status, body, finalUrl: currentUrl };
    } catch (error) {
      if (controller.signal.aborted || (error instanceof Error && error.name === "AbortError")) {
        return { status: "timeout" };
      }
      return { status: "fetch-failed" };
    } finally {
      clearTimeout(timer);
    }
  }
  return { status: "fetch-failed" };
}

function extractInlineScriptBlocks(html: string): string[] {
  const blocks: string[] = [];
  const lower = html.toLowerCase();
  let pos = 0;
  while (pos < html.length && blocks.length < 32) {
    const start = lower.indexOf("<script", pos);
    if (start < 0) break;
    const tagEnd = html.indexOf(">", start + 7);
    if (tagEnd < 0) break;
    const openTag = html.slice(start, tagEnd + 1);
    const close = lower.indexOf("</script>", tagEnd + 1);
    if (close < 0) {
      if (!/\bsrc\s*=/i.test(openTag)) {
        blocks.push(html.slice(tagEnd + 1));
      }
      break;
    }
    if (!/\bsrc\s*=/i.test(openTag)) {
      const content = html.slice(tagEnd + 1, close).trim();
      if (content) blocks.push(content);
    }
    pos = close + 9;
  }
  return blocks;
}

function findFirstSameOriginRelativeAssetScript(html: string, baseUrl: string): string | null {
  let baseParsed: URL;
  try {
    baseParsed = new URL(baseUrl);
  } catch {
    return null;
  }
  const scriptSrcRe = /<script\b[^>]*\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)')[^>]*>/gi;
  let m: RegExpExecArray | null;
  while ((m = scriptSrcRe.exec(html)) !== null) {
    const rawSrc = (m[1] || m[2] || "").trim();
    if (!rawSrc) continue;
    // Strictly same-origin relative ./assets/*.js or assets/*.js (no .., no protocol, no leading //)
    if (!/^(?:\.\/)?assets\/[^"'?#]+\.m?js(?:[?#][^"']*)?$/i.test(rawSrc)) continue;
    if (rawSrc.includes("..")) continue;
    try {
      const resolved = new URL(rawSrc, baseParsed);
      if (resolved.origin !== baseParsed.origin) continue;
      return resolved.toString();
    } catch {
      continue;
    }
  }
  return null;
}

function decodeJsEscape(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (ch !== "\\" || i + 1 >= raw.length) {
      out += ch;
      continue;
    }
    const next = raw[i + 1];
    if (next === "n") { out += " "; i += 1; }
    else if (next === "r" || next === "t") { out += " "; i += 1; }
    else if (next === "\\" || next === "\"" || next === "'" || next === "`") { out += next; i += 1; }
    else if (next === "u" && i + 5 < raw.length) {
      const hex = raw.slice(i + 2, i + 6);
      if (/^[0-9a-fA-F]{4}$/.test(hex)) {
        out += String.fromCharCode(Number.parseInt(hex, 16));
        i += 5;
        continue;
      }
      out += next;
      i += 1;
    } else {
      out += next;
      i += 1;
    }
  }
  return out;
}

function readJsStringAt(
  src: string,
  quoteIdx: number,
  limit: number,
): { raw: string; endQuoteIdx: number } | null {
  const quote = src[quoteIdx];
  if (quote !== "\"" && quote !== "'" && quote !== "`") return null;
  let i = quoteIdx + 1;
  let escaped = false;
  while (i < limit) {
    const c = src[i];
    if (escaped) {
      escaped = false;
      i += 1;
      continue;
    }
    if (c === "\\") {
      escaped = true;
      i += 1;
      continue;
    }
    if (c === quote) {
      return { raw: src.slice(quoteIdx + 1, i), endQuoteIdx: i };
    }
    if (quote !== "`" && (c === "\n" || c === "\r")) {
      return null;
    }
    i += 1;
  }
  return null;
}

function skipJsRegexLiteral(src: string, slashIdx: number, limit: number): number | null {
  let i = slashIdx + 1;
  let escaped = false;
  let inCharClass = false;
  while (i < limit) {
    const c = src[i];
    if (escaped) {
      escaped = false;
      i += 1;
      continue;
    }
    if (c === "\\") {
      escaped = true;
      i += 1;
      continue;
    }
    if (c === "\n" || c === "\r") {
      return null;
    }
    if (inCharClass) {
      if (c === "]") inCharClass = false;
      i += 1;
      continue;
    }
    if (c === "[") {
      inCharClass = true;
      i += 1;
      continue;
    }
    if (c === "/") {
      i += 1;
      while (i < limit && /[a-zA-Z]/.test(src[i])) i += 1;
      return i;
    }
    i += 1;
  }
  return null;
}

function isQualifiedGuidePair(keyText: string, descText: string): boolean {
  if (!keyText || descText.length < 6) return false;
  if (MINIFIED_CODE_FRAGMENT_RE.test(keyText) || MINIFIED_CODE_FRAGMENT_RE.test(descText)) return false;
  const combined = `${keyText}: ${descText}`;
  return (
    GUIDE_STRING_SIGNAL_RE.test(combined)
    || /^(?:Q[1-9]\b|FAQ\b)/i.test(keyText)
    || (/[\u4e00-\u9fff]{2,}/.test(keyText) && /[\u4e00-\u9fff]{6,}/.test(descText))
  );
}

function scoreGuideText(text: string, isPaired: boolean): number {
  let score = isPaired ? 7 : 1;
  if (/(?:^|\b)Q[1-9]\s*[：:.、）)]|FAQ|常见问题/i.test(text)) score += 6;
  if (/深度|DeepSeek|(?<![A-Za-z])DS(?![A-Za-z])|掉格式/i.test(text)) score += 5;
  if (/副\s*API|subApi|auxApi|JS-Slash-Runner|酒馆助手/i.test(text)) score += 5;
  if (/核心应用|说明|指南|教程|注意事项|开局|派单|白屏|小手机|状态栏/i.test(text)) score += 3;
  if (/[\u4e00-\u9fff]{4,}/.test(text)) score += 2;
  return score;
}

/**
 * Linear-time JS string literal extractor (zero regex backtracking) targeting
 * embedded Chinese/English manuals, FAQ Q1..Q9, model depth hints, and protocol guides.
 * Pass 1: Stateless self-synchronizing local key/desc pair extractor immune to upstream
 * regex/comment quote parity issues (matches both forward and reversed object layouts).
 * Pass 2: Full <=1.5MB lexical scan skipping // comments, /*...*\/ comments, and
 * expression-position /.../flags regex literals while filtering minified code fragments.
 */
function extractGuideLiteralsFromScripts(scriptText: string, maxItems = 12): string[] {
  if (!scriptText) return [];
  const scored: Array<{ text: string; score: number; order: number }> = [];
  const seen = new Set<string>();
  const len = Math.min(scriptText.length, EXTERNAL_APP_MAX_BYTES);
  const boundedText = scriptText.length > len ? scriptText.slice(0, len) : scriptText;
  let orderCounter = 0;

  const pushCandidate = (rawText: string, score: number) => {
    const clipped = clipClean(rawText, 260);
    const dedupeKey = clipped.slice(0, 60);
    if (seen.has(dedupeKey)) return;
    seen.add(dedupeKey);
    const entry = { text: clipped, score, order: orderCounter++ };
    if (scored.length < MAX_GUIDE_CANDIDATE_POOL) {
      scored.push(entry);
      return;
    }
    let minIdx = 0;
    for (let k = 1; k < scored.length; k += 1) {
      if (scored[k].score < scored[minIdx].score) minIdx = k;
    }
    if (entry.score > scored[minIdx].score) {
      scored[minIdx] = entry;
    }
  };

  // Pass 1: Stateless self-synchronizing local {key/title/label/q/question, desc/description/content/text/a/answer/value} pair extractor
  const propAnchorRe = /(?:^|[{,\s])(?:["']?)(key|title|label|q|question|desc|description|content|text|a|answer|value)(?:["']?)\s*:\s*(?=["'`])/gi;
  let pendingKey: { text: string; endIdx: number } | null = null;
  let pendingDesc: { text: string; endIdx: number } | null = null;
  let anchorMatch: RegExpExecArray | null;
  while ((anchorMatch = propAnchorRe.exec(boundedText)) !== null) {
    const prop = anchorMatch[1].toLowerCase();
    const quoteIdx = anchorMatch.index + anchorMatch[0].length;
    const str = readJsStringAt(boundedText, quoteIdx, len);
    if (!str) continue;
    // Advance regex cursor past the string body so keys inside string content aren't re-anchored
    if (str.endQuoteIdx + 1 > propAnchorRe.lastIndex) {
      propAnchorRe.lastIndex = str.endQuoteIdx + 1;
    }
    const rawLen = str.raw.length;
    if (rawLen < 1 || rawLen > 2400) continue;

    if (GUIDE_PAIR_KEY_PROPS.has(prop) && rawLen <= 120) {
      const keyDecoded = redactSecrets(decodeJsEscape(str.raw).replace(/\s+/g, " ").trim());
      if (keyDecoded && !MINIFIED_CODE_FRAGMENT_RE.test(keyDecoded)) {
        if (
          pendingDesc
          && quoteIdx - pendingDesc.endIdx <= 180
          && !boundedText.slice(pendingDesc.endIdx, quoteIdx).includes("}")
        ) {
          if (isQualifiedGuidePair(keyDecoded, pendingDesc.text)) {
            const combined = `${keyDecoded}: ${pendingDesc.text}`;
            pushCandidate(combined, scoreGuideText(combined, true));
            seen.add(clipClean(pendingDesc.text, 260).slice(0, 60));
          }
          pendingKey = null;
          pendingDesc = null;
          continue;
        }
        pendingKey = { text: keyDecoded, endIdx: str.endQuoteIdx + 1 };
      }
      continue;
    }

    if (GUIDE_PAIR_DESC_PROPS.has(prop) && rawLen >= 6) {
      const descDecoded = redactSecrets(decodeJsEscape(str.raw).replace(/\s+/g, " ").trim());
      if (descDecoded.length >= 6 && !MINIFIED_CODE_FRAGMENT_RE.test(descDecoded)) {
        if (
          pendingKey
          && quoteIdx - pendingKey.endIdx <= 180
          && !boundedText.slice(pendingKey.endIdx, quoteIdx).includes("}")
        ) {
          if (isQualifiedGuidePair(pendingKey.text, descDecoded)) {
            const combined = `${pendingKey.text}: ${descDecoded}`;
            pushCandidate(combined, scoreGuideText(combined, true));
            seen.add(clipClean(descDecoded, 260).slice(0, 60));
          }
          pendingKey = null;
          pendingDesc = null;
          continue;
        }
        pendingDesc = { text: descDecoded, endIdx: str.endQuoteIdx + 1 };
      }
    }
  }

  // Pass 2: Full lexical scan for standalone guide literals (skipping // comments, /*...*/ comments, and /.../flags regex literals)
  let canStartRegex = true;
  let i = 0;
  while (i < len) {
    const ch = boundedText[i];

    // Skip whitespace without changing expression-start state
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
      i += 1;
      continue;
    }

    // Comments and regex literals
    if (ch === "/") {
      const next = i + 1 < len ? boundedText[i + 1] : "";
      if (next === "/") {
        const nl = boundedText.indexOf("\n", i + 2);
        i = nl < 0 ? len : nl + 1;
        continue;
      }
      if (next === "*") {
        const close = boundedText.indexOf("*/", i + 2);
        i = close < 0 ? len : close + 2;
        continue;
      }
      if (canStartRegex) {
        const afterRegex = skipJsRegexLiteral(boundedText, i, len);
        if (afterRegex !== null) {
          i = afterRegex;
          canStartRegex = false;
          continue;
        }
      }
      i += 1;
      canStartRegex = true;
      continue;
    }

    // String literals
    if (ch === "\"" || ch === "'" || ch === "`") {
      const str = readJsStringAt(boundedText, i, len);
      if (!str) {
        i += 1;
        continue;
      }
      i = str.endQuoteIdx + 1;
      canStartRegex = false;

      const rawLen = str.raw.length;
      if (rawLen < 12 || rawLen > 2400) continue;
      if (!GUIDE_STRING_SIGNAL_RE.test(str.raw) && !/\\u[4-9a-f][0-9a-f]{3}/i.test(str.raw)) continue;

      const decoded = redactSecrets(decodeJsEscape(str.raw).replace(/\s+/g, " ").trim());
      if (decoded.length < 10) continue;
      if (!GUIDE_STRING_SIGNAL_RE.test(decoded)) continue;
      if (MINIFIED_CODE_FRAGMENT_RE.test(decoded)) continue;

      pushCandidate(decoded, scoreGuideText(decoded, false));
      continue;
    }

    // Identifiers / numbers (distinguish keywords that can precede regex literals)
    if (/[A-Za-z0-9_$]/.test(ch)) {
      const idStart = i;
      i += 1;
      while (i < len && /[A-Za-z0-9_$]/.test(boundedText[i])) i += 1;
      const ident = boundedText.slice(idStart, i);
      canStartRegex = REGEX_PRECEDING_KEYWORDS.has(ident);
      continue;
    }

    // Punctuators
    if (REGEX_PRECEDING_PUNCT.has(ch)) {
      canStartRegex = true;
    } else if (ch === ")" || ch === "]" || ch === ".") {
      canStartRegex = false;
    }
    i += 1;
  }

  scored.sort((a, b) => (b.score - a.score) || (a.order - b.order));
  return scored.slice(0, maxItems).map((item) => item.text);
}

/**
 * Extract custom non-HTML output tag protocols (e.g., <content>, <options>, <SUOT>, <StatusData>, [scene:...])
 * from card text, regex scripts, tavern_helper scripts, and external app bundles.
 */
export function extractCustomTagProtocols(sources: readonly string[], maxTags = 20): string[] {
  const tags: string[] = [];
  const seen = new Set<string>();
  const addTag = (raw: string) => {
    const clean = raw.trim();
    if (!clean || clean.length < 2 || clean.length > 32) return;
    const lower = clean.toLowerCase();
    if (STANDARD_HTML_AND_SVG_TAGS.has(lower)) return;
    if (/^(?:doctype|xml|cdata|br|hr|td|th|tr|li|ul|ol|h[1-6])$/i.test(clean)) return;
    if (!seen.has(clean)) {
      seen.add(clean);
      tags.push(clean);
    }
  };

  for (const src of sources) {
    if (!src || tags.length >= maxTags) continue;
    const normalized = src.replace(/&lt;/gi, "<").replace(/&gt;/gi, ">");
    // Match opening/closing paired tags or JS regex custom tags like /<SUOT\b[^>]*>/i, /<options\b[^>]*>/i, /<Tag[^>]*>/
    const tagRe = /<(?:\\?\/)?([A-Za-z][A-Za-z0-9_-]{1,30})(?:\s|>|\/|\\{1,2}b|\[)/g;
    let m: RegExpExecArray | null;
    while ((m = tagRe.exec(normalized)) !== null && tags.length < maxTags) {
      const candidate = m[1];
      // Require either a closing tag </candidate> / <\/candidate> OR known protocol tag to avoid JS generics like <string>
      const hasClose = normalized.includes(`</${candidate}>`)
        || normalized.includes(`<\\/${candidate}>`)
        || normalized.includes(`</${candidate}\\s`)
        || normalized.includes(`<\\/${candidate}\\s`);
      const isKnownProtocol = /^(?:content|options|SUOT|StatusData|UpdateVariable|status|summary|thought|thinking|choices?|scene|state|panel|phone|memo|memory|ooc|hud|stat|stats|variables)$/i.test(candidate);
      if (hasClose || isKnownProtocol) {
        addTag(candidate);
      }
    }
    // Bracket protocols like [scene:...]
    const bracketRe = /\[([A-Za-z][A-Za-z0-9_-]{2,20}):[^\]]{1,40}\]/g;
    while ((m = bracketRe.exec(normalized)) !== null && tags.length < maxTags) {
      addTag(`[${m[1]}:...]`);
    }
  }
  return tags;
}

function extractConfigKeysFromText(text: string): string[] {
  const keys: string[] = [];
  const seen = new Set<string>();
  const add = (k: string) => {
    const clean = k.trim();
    if (clean && !seen.has(clean) && keys.length < 16) {
      seen.add(clean);
      keys.push(clean);
    }
  };
  CONFIG_KEY_SIGNAL_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = CONFIG_KEY_SIGNAL_RE.exec(text)) !== null) {
    add(m[1]);
  }
  const lsRe = /localStorage\.(?:getItem|setItem)\(\s*["']([^"']{2,64})["']/g;
  while ((m = lsRe.exec(text)) !== null) {
    add(`localStorage:${m[1]}`);
  }
  return keys;
}

/**
 * SSRF-safe server-side external frontend app digest extractor.
 * Enforces https:// (except internal test loopback), blocks private/loopback/metadata IPs,
 * caps timeout <= 4s and body <= 1.5MB, caches 5m, auto-falls back jsDelivr 403/404 to
 * raw.githubusercontent.com, follows at most 1 same-origin relative ./assets/*.js for shell pages,
 * and silently degrades on network/offline errors.
 */
export async function extractExternalAppDigest(
  rawUrl: string,
  options?: ExternalAppFetchOptions,
): Promise<ExternalAppDigest> {
  const url = String(rawUrl || "").trim();
  const safePre = await isUrlSsrfSafe(url, options);
  if (!safePre.ok) {
    return { url, status: "blocked-ssrf" };
  }

  const now = Date.now();
  const cached = externalAppCache.get(url);
  if (cached && cached.expiresAt > now) {
    return structuredClone(cached.digest);
  }

  const timeoutMs = Math.max(200, Math.min(EXTERNAL_APP_TIMEOUT_MS, Math.floor(options?.timeoutMs ?? EXTERNAL_APP_TIMEOUT_MS)));
  const maxBytes = Math.max(4096, Math.min(EXTERNAL_APP_MAX_BYTES, Math.floor(options?.maxBytes ?? EXTERNAL_APP_MAX_BYTES)));
  const deadlineMs = now + timeoutMs;

  let effectiveUrl = url;
  let usedFallback = false;
  let fetched = await fetchSafeWithDeadline(url, deadlineMs, maxBytes, options);

  if (fetched.status === "ok" && (fetched.httpStatus === 403 || fetched.httpStatus === 404 || fetched.httpStatus === 451)) {
    const fallbackUrl = buildJsDelivrGitHubFallbackUrl(url);
    if (fallbackUrl) {
      const fallbackRes = await fetchSafeWithDeadline(fallbackUrl, deadlineMs, maxBytes, options);
      if (fallbackRes.status === "ok" && fallbackRes.httpStatus >= 200 && fallbackRes.httpStatus < 300) {
        fetched = fallbackRes;
        effectiveUrl = fallbackRes.finalUrl;
        usedFallback = true;
      } else if (fallbackRes.status !== "ok") {
        fetched = fallbackRes;
      }
    }
  } else if (fetched.status === "ok") {
    effectiveUrl = fetched.finalUrl;
  }

  if (fetched.status !== "ok") {
    return { url, status: fetched.status, ...(fetched.httpStatus ? { httpStatus: fetched.httpStatus } : {}) };
  }
  if (fetched.httpStatus < 200 || fetched.httpStatus >= 300) {
    return { url, effectiveUrl, usedFallback, status: "fetch-failed", httpStatus: fetched.httpStatus };
  }

  const htmlOrJs = fetched.body;
  const looksLikeHtml = /<(?:!doctype|html|head|body|div|script)\b/i.test(htmlOrJs.slice(0, 4096));
  let visibleText = "";
  let combinedScripts = "";
  let followedBundleUrl: string | undefined;

  if (looksLikeHtml) {
    const vis = extractVisibleText(htmlOrJs, { maxChars: 900, preserveNewlines: true });
    visibleText = vis.visibleText;
    const inlineBlocks = extractInlineScriptBlocks(htmlOrJs);
    combinedScripts = inlineBlocks.join("\n");

    // Thin shell page: follow at most 1 same-origin relative ./assets/*.js bundle
    if (visibleText.length < 240 && combinedScripts.length < 2000) {
      const assetUrl = findFirstSameOriginRelativeAssetScript(htmlOrJs, effectiveUrl);
      if (assetUrl && Date.now() < deadlineMs - 50) {
        const assetRes = await fetchSafeWithDeadline(assetUrl, deadlineMs, maxBytes, options);
        if (assetRes.status === "ok" && assetRes.httpStatus >= 200 && assetRes.httpStatus < 300 && assetRes.body) {
          followedBundleUrl = assetRes.finalUrl;
          combinedScripts = `${combinedScripts}\n${assetRes.body}`;
        }
      }
    }
  } else {
    combinedScripts = htmlOrJs;
  }

  const scriptGuides = extractGuideLiteralsFromScripts(combinedScripts, 12);
  const tagProtocols = extractCustomTagProtocols([visibleText, combinedScripts], 16);
  const configKeys = extractConfigKeysFromText(combinedScripts);

  const digest: ExternalAppDigest = {
    url,
    effectiveUrl,
    ...(usedFallback ? { usedFallback: true } : {}),
    ...(followedBundleUrl ? { followedBundleUrl } : {}),
    status: "ok",
    httpStatus: fetched.httpStatus,
    ...(visibleText ? { visibleText } : {}),
    ...(scriptGuides.length > 0 ? { scriptGuides } : {}),
    ...(tagProtocols.length > 0 ? { tagProtocols } : {}),
    ...(configKeys.length > 0 ? { configKeys } : {}),
  };

  if (externalAppCache.size >= EXTERNAL_APP_CACHE_MAX_ENTRIES) {
    const oldestKey = externalAppCache.keys().next().value;
    if (oldestKey !== undefined) externalAppCache.delete(oldestKey);
  }
  externalAppCache.set(url, { expiresAt: Date.now() + EXTERNAL_APP_CACHE_TTL_MS, digest: structuredClone(digest) });
  return digest;
}

export async function extractExternalAppDigests(
  urls: readonly string[],
  options?: ExternalAppFetchOptions,
): Promise<ExternalAppDigest[]> {
  const targets = filterExternalAppUrls(urls, options?.allowLoopbackForTest === true);
  if (targets.length === 0) return [];
  const results = await Promise.all(
    targets.map((targetUrl) =>
      extractExternalAppDigest(targetUrl, options).catch((): ExternalAppDigest => ({
        url: targetUrl,
        status: "fetch-failed",
      })),
    ),
  );
  return results;
}

/**
 * Carrier B: Extract up to 6 author meta-guide / FAQ entries from worldbook
 * regardless of `disable: true/false`, strictly excluding plot/spoiler entries.
 */
export function extractWorldbookAuthorGuides(
  records: ReadonlyArray<[string, Record<string, unknown>]>,
  maxGuides = 6,
): WorldbookAuthorGuide[] {
  const out: WorldbookAuthorGuide[] = [];
  for (const [uidStr, entry] of records) {
    if (out.length >= maxGuides) break;
    const rawComment = typeof entry.comment === "string" ? entry.comment : "";
    const title = clipClean(redactSecrets(stripHtmlComments(rawComment)).trim(), 72);
    if (!title) continue;
    if (!AUTHOR_GUIDE_POSITIVE_RE.test(title)) continue;
    if (AUTHOR_GUIDE_SPOILER_EXCLUDE_RE.test(title)) continue;

    const rawContent = typeof entry.content === "string" ? entry.content : "";
    const preview = extractVisibleText(stripHtmlComments(rawContent), {
      maxChars: 280,
      preserveNewlines: false,
    }).visibleText;
    if (!preview) continue;

    const uid = Number.isFinite(Number(uidStr)) ? Number(uidStr) : (typeof entry.uid === "number" ? entry.uid : out.length);
    const enabled = entry.disable !== true;
    const isConstant = entry.constant === true;
    const hasSecondaryKeys = Array.isArray(entry.keysecondary)
      && entry.keysecondary.some((k) => typeof k === "string" && k.trim().length > 0);
    const triggerMode: "constant" | "selective" | "keyword" = isConstant
      ? "constant"
      : (entry.selective === true && hasSecondaryKeys ? "selective" : "keyword");

    out.push({ uid, title, enabled, triggerMode, preview });
  }
  return out;
}

/**
 * Extract `tavern_helper.variables` supporting both object `{ scripts, variables }`
 * and 2D tuple array `[["scripts", ...], ["variables", {...}]]` formats.
 */
export function extractTavernHelperVariables(extensions: unknown): {
  format: "object" | "tuple" | "none";
  variables: Record<string, unknown>;
} {
  if (!isRecord(extensions) || !Object.prototype.hasOwnProperty.call(extensions, "tavern_helper")) {
    return { format: "none", variables: {} };
  }
  const helper = extensions.tavern_helper;
  if (Array.isArray(helper)) {
    for (const entry of helper) {
      if (Array.isArray(entry) && entry.length >= 2 && entry[0] === "variables") {
        return {
          format: "tuple",
          variables: isRecord(entry[1]) ? structuredClone(entry[1]) : {},
        };
      }
    }
    return { format: "tuple", variables: {} };
  }
  if (isRecord(helper)) {
    return {
      format: "object",
      variables: isRecord(helper.variables) ? structuredClone(helper.variables) : {},
    };
  }
  return { format: "none", variables: {} };
}

const PROMPT_OVERRIDE_VAR_KEY_RE = /(?:jailbreak|prompt|system_?prompt|post_?history|instruction|prefill|bypass)/i;

function isPromptOverrideVarKey(key: string): boolean {
  return PROMPT_OVERRIDE_VAR_KEY_RE.test(key);
}

function summarizeVarNode(value: unknown, depth: number, keyHint = ""): unknown {
  if (value === null || value === undefined) return { type: "null", empty: true };
  if (typeof value === "boolean") return { type: "boolean", value };
  if (typeof value === "number") return { type: "number", value };
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (isPromptOverrideVarKey(keyHint) && trimmed.length > 80) {
      return {
        type: "string",
        folded: true,
        totalChars: value.length,
      };
    }
    return {
      type: "string",
      empty: trimmed.length === 0,
      ...(trimmed.length > 0 ? { preview: clipClean(redactSecrets(trimmed), 60) } : {}),
    };
  }
  if (Array.isArray(value)) {
    return { type: "array", length: value.length };
  }
  if (isRecord(value)) {
    if (depth >= 3) {
      return { type: "object", keyCount: Object.keys(value).length };
    }
    const fields: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value).slice(0, 20)) {
      if (isSensitiveKeyName(k)) {
        const configured = typeof v === "string" ? v.trim().length > 0 : Boolean(v);
        fields[k] = {
          type: typeof v,
          sensitive: true,
          configured,
          value: "<REDACTED>",
        };
      } else {
        fields[k] = summarizeVarNode(v, depth + 1, k);
      }
    }
    return { type: "object", fields };
  }
  return { type: typeof value };
}

export function summarizeCharacterVariables(
  variables: Record<string, unknown>,
  format: "object" | "tuple" | "none" = "object",
): CharacterVariablesSummary {
  const keys = Object.keys(variables);
  const fields: Record<string, unknown> = {};
  for (const k of keys.slice(0, 20)) {
    const v = variables[k];
    if (isSensitiveKeyName(k)) {
      const configured = typeof v === "string" ? v.trim().length > 0 : Boolean(v);
      fields[k] = {
        type: typeof v,
        sensitive: true,
        configured,
        value: "<REDACTED>",
      };
    } else {
      fields[k] = summarizeVarNode(v, 1, k);
    }
  }
  return {
    format,
    keyCount: keys.length,
    fields,
  };
}

/**
 * Carrier C: Extract embedded UI visible guides from regex_scripts & tavern_helper.scripts,
 * custom output tag protocols, persistence signals, and redacted characterVariablesSummary.
 */
export function extractEmbeddedCardGuideSignals(params: {
  rawFirstMes: string;
  rawCreatorNotes: string;
  cardExts: Record<string, unknown>;
  rawRegexScripts: readonly Record<string, unknown>[];
  helperScripts: readonly TavernHelperScriptInfo[];
}): {
  embeddedUiGuides: EmbeddedUiGuide[];
  tagProtocols: string[];
  persistenceSignals: string[];
  characterVariablesSummary: CharacterVariablesSummary;
} {
  const embeddedUiGuides: EmbeddedUiGuide[] = [];
  const allProtocolSources: string[] = [params.rawFirstMes, params.rawCreatorNotes];
  const allPersistenceSources: string[] = [params.rawFirstMes];

  for (const rx of params.rawRegexScripts) {
    const name = clipClean(String(rx.scriptName ?? rx.id ?? ""), 64);
    const findRegex = typeof rx.findRegex === "string" ? rx.findRegex : "";
    const replaceString = typeof rx.replaceString === "string" ? rx.replaceString : "";
    if (findRegex) allProtocolSources.push(findRegex);
    if (replaceString) {
      allProtocolSources.push(replaceString);
      allPersistenceSources.push(replaceString);
    }

    if (embeddedUiGuides.length < 6 && replaceString.length >= 20) {
      const vis = extractVisibleText(replaceString, { maxChars: 360, preserveNewlines: true }).visibleText;
      const inlineScripts = extractInlineScriptBlocks(replaceString).join("\n");
      const scriptHints = inlineScripts ? extractGuideLiteralsFromScripts(inlineScripts, 3) : [];
      const combined = [vis, ...scriptHints].filter(Boolean).join(" | ").trim();
      // Keep meaningful UI/guide text (ignore bare "$1" or trivial markup)
      const cleanedNoVars = combined.replace(/\$\d+|\{\{match\}\}/gi, "").trim();
      if (cleanedNoVars.length >= 12) {
        embeddedUiGuides.push({
          source: "regex",
          name,
          enabled: rx.disabled !== true,
          visibleGuide: clipClean(redactSecrets(combined), 380),
        });
      }
    }
  }

  for (const sc of params.helperScripts) {
    if (sc.content) {
      allProtocolSources.push(sc.content);
      allPersistenceSources.push(sc.content);
    }
    if (embeddedUiGuides.length < 6 && sc.content.length >= 20) {
      const hints = extractGuideLiteralsFromScripts(sc.content, 3);
      if (hints.length > 0) {
        embeddedUiGuides.push({
          source: "tavern_helper",
          name: clipClean(sc.name, 64),
          enabled: sc.enabled,
          visibleGuide: clipClean(hints.join(" | "), 380),
        });
      }
    }
  }

  const thVars = extractTavernHelperVariables(params.cardExts);
  const characterVariablesSummary = summarizeCharacterVariables(thVars.variables, thVars.format);

  const persistenceSignals: string[] = [];
  const joinedCode = allPersistenceSources.join("\n");
  if (/\b(?:localStorage|sessionStorage|indexedDB)\b/.test(joinedCode)) {
    persistenceSignals.push("localStorage");
  }
  if (/\b(?:getVariables|setVariables|replaceVariables|insertOrAssignVariables|getvar|setvar)\b/i.test(joinedCode)) {
    persistenceSignals.push("tavern-variables");
  }
  if (/\b(?:MagVarUpdate|UpdateVariable|mvu_zod|mvu_settings)\b/i.test(joinedCode)) {
    persistenceSignals.push("mvu");
  }
  if (characterVariablesSummary.keyCount > 0) {
    persistenceSignals.push("character-variables");
  }

  const tagProtocols = extractCustomTagProtocols(allProtocolSources, 20);

  return {
    embeddedUiGuides,
    tagProtocols,
    persistenceSignals,
    characterVariablesSummary,
  };
}
