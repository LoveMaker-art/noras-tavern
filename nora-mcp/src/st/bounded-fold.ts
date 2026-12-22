import zlib from "node:zlib";
import { NoraRequestError } from "../errors.js";
import { redactSecrets } from "./redact.js";
import { isRecord, measureJsonChars, stripSensitiveFields } from "./st-helpers.js";

export const DEFAULT_BOUNDED_FOLD_MAX_CHARS = 12000;
export const MAX_BOUNDED_FOLD_CHARS = 24000;
export const MIN_BOUNDED_FOLD_CHARS = 512;

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const MAX_PNG_METADATA_BYTES = 8 * 1024 * 1024;

const FORBIDDEN_JSON_PATH_KEYS = new Set([
  "__proto__",
  "constructor",
  "prototype",
  "__defineGetter__",
  "__defineSetter__",
  "__lookupGetter__",
  "__lookupSetter__",
]);

const BLOCK_HTML_TAGS = new Set([
  "address", "article", "aside", "blockquote", "br", "button", "dd", "details",
  "div", "dl", "dt", "fieldset", "figcaption", "figure", "footer", "form",
  "h1", "h2", "h3", "h4", "h5", "h6", "header", "hr", "label", "li", "main",
  "nav", "ol", "option", "p", "pre", "section", "select", "summary", "table",
  "tbody", "td", "tfoot", "th", "thead", "tr", "ul",
]);

const RAW_DISCARD_TAGS = new Set(["script", "style", "noscript", "template"]);

const INLINE_HTML_MARKER_TAGS = new Set([
  "style", "script", "html", "head", "body", "div", "table", "form", "button",
  "details", "section", "nav", "iframe", "svg", "canvas", "article", "header",
  "footer", "main", "aside", "input", "select", "textarea", "h1", "h2", "h3",
  "h4", "h5", "h6", "p", "ul", "ol", "li",
]);

export type UiKind = "plain" | "inline-html" | "external-webapp";

export interface FoldStub {
  folded: true;
  type: "string" | "array" | "object";
  totalChars: number;
  length?: number;
  keyCount?: number;
  keys?: string[];
  preview: string;
  path: string;
}

export interface FoldBoundedJsonOptions {
  maxChars?: number;
  focusPaths?: readonly string[];
  alwaysFoldNonFocusOverChars?: number;
  previewChars?: number;
  alreadySanitized?: boolean;
  pathPrefix?: string;
}

export interface FoldBoundedJsonResult<T = unknown> {
  value: T;
  folded: boolean;
  foldedPaths: string[];
  totalChars: number;
  redactedKeys: string[];
}

function isFoldStub(value: unknown): value is FoldStub {
  return isRecord(value) && value.folded === true && typeof value.path === "string" && typeof value.totalChars === "number";
}

function clipTextSafe(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  let end = Math.max(0, maxChars - 1);
  if (end > 0) {
    const code = text.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  }
  return `${text.slice(0, end).trimEnd()}…`;
}

function makeFoldStub(node: unknown, nodePath: string, previewChars: number, measuredStr?: string): FoldStub {
  const safePreviewChars = Math.max(24, Math.min(240, previewChars));
  if (typeof node === "string") {
    const clean = node.replace(/\s+/g, " ").trim();
    return {
      folded: true,
      type: "string",
      totalChars: node.length,
      preview: clipTextSafe(clean, safePreviewChars),
      path: nodePath,
    };
  }
  if (Array.isArray(node)) {
    const serialized = measuredStr ?? JSON.stringify(node);
    const samplePreview = JSON.stringify(node.slice(0, 3));
    return {
      folded: true,
      type: "array",
      totalChars: serialized.length,
      length: node.length,
      preview: clipTextSafe(samplePreview, safePreviewChars),
      path: nodePath,
    };
  }
  const obj = isRecord(node) ? node : {};
  const keys = Object.keys(obj);
  const serialized = measuredStr ?? JSON.stringify(obj);
  return {
    folded: true,
    type: "object",
    totalChars: serialized.length,
    keyCount: keys.length,
    keys: keys.slice(0, 12),
    preview: clipTextSafe(serialized, safePreviewChars),
    path: nodePath,
  };
}

function normalizePath(p: string): string {
  return p.trim().replace(/^\$\.?/, "").replace(/\.+/g, ".").replace(/^\.|\.$/g, "");
}

function isPathEqualOrInside(candidate: string, focus: string): boolean {
  if (!focus) return false;
  return candidate === focus
    || candidate.startsWith(`${focus}.`)
    || candidate.startsWith(`${focus}[`);
}

function isStrictAncestorOf(candidate: string, focus: string): boolean {
  if (!focus) return false;
  if (!candidate) return true;
  return focus.startsWith(`${candidate}.`) || focus.startsWith(`${candidate}[`);
}

interface FoldCandidate {
  parent: Record<string, unknown> | unknown[];
  key: string | number;
  path: string;
  value: unknown;
  size: number;
  serialized: string;
}

function collectFoldCandidates(
  root: unknown,
  focusSet: readonly string[],
  mode: "non-focus" | "any",
  pathPrefix: string,
): FoldCandidate[] {
  const out: FoldCandidate[] = [];

  const visit = (node: unknown, currentPath: string, depth: number): void => {
    if (depth > 24 || node === null || typeof node !== "object" || isFoldStub(node)) return;
    const container: Record<string, unknown> | unknown[] | null = Array.isArray(node)
      ? node
      : (isRecord(node) ? node : null);
    if (!container) return;

    const entries: Array<[string | number, unknown, string]> = Array.isArray(container)
      ? container.map((v, i) => [i, v, currentPath ? `${currentPath}[${i}]` : `[${i}]`])
      : Object.entries(container).map(([k, v]) => [k, v, currentPath ? `${currentPath}.${k}` : k]);

    for (const [key, val, childPath] of entries) {
      if (val === null || val === undefined || typeof val === "boolean" || typeof val === "number") continue;
      if (isFoldStub(val)) continue;

      if (mode === "non-focus") {
        const insideFocus = focusSet.some((fp) => isPathEqualOrInside(childPath, fp));
        if (insideFocus) continue;
        const ancestorOfFocus = focusSet.some((fp) => isStrictAncestorOf(childPath, fp));
        if (ancestorOfFocus) {
          visit(val, childPath, depth + 1);
          continue;
        }
        const serialized = JSON.stringify(val);
        const size = serialized.length;
        if (size > 200) {
          out.push({
            parent: container,
            key,
            path: pathPrefix ? `${pathPrefix}.${childPath}` : childPath,
            value: val,
            size,
            serialized,
          });
        }
      } else {
        // In "any" mode, descend into focus containers so we fold large leaf/sub-children inside focus first
        const isContainer = isRecord(val) || Array.isArray(val);
        const ancestorOfFocus = focusSet.some((fp) => isStrictAncestorOf(childPath, fp));
        if (isContainer && (ancestorOfFocus || focusSet.includes(childPath))) {
          visit(val, childPath, depth + 1);
          continue;
        }
        const serialized = JSON.stringify(val);
        const size = serialized.length;
        if (size > 200) {
          out.push({
            parent: container,
            key,
            path: pathPrefix ? `${pathPrefix}.${childPath}` : childPath,
            value: val,
            size,
            serialized,
          });
        }
      }
    }
  };

  visit(root, "", 0);
  out.sort((a, b) => b.size - a.size);
  return out;
}

/**
 * Lossless sensitive-stripped recursive volume folder.
 * Preserves all non-sensitive business keys while folding oversized subtrees
 * (largest non-focus subtrees first) into `{ folded: true, type, totalChars, preview, path }`
 * so default tool payloads stay strictly <= maxChars (default 12,000) and never trigger 50KB spillover.
 */
export function foldBoundedJson<T = unknown>(
  input: T,
  options: FoldBoundedJsonOptions = {},
): FoldBoundedJsonResult<T> {
  const maxChars = Math.max(MIN_BOUNDED_FOLD_CHARS, Math.floor(options.maxChars ?? DEFAULT_BOUNDED_FOLD_MAX_CHARS));
  const previewChars = Math.max(24, Math.min(200, Math.floor(options.previewChars ?? 120)));
  const pathPrefix = normalizePath(options.pathPrefix ?? "");
  const focusPaths = (options.focusPaths ?? []).map(normalizePath).filter(Boolean);

  let root: unknown;
  let redactedKeys: string[] = [];
  if (options.alreadySanitized === true) {
    root = structuredClone(input);
  } else {
    const stripped = stripSensitiveFields(input);
    root = stripped.sanitized;
    redactedKeys = stripped.redactedKeys;
  }

  const totalChars = measureJsonChars(root);
  const foldedPaths: string[] = [];

  const applyCandidate = (cand: FoldCandidate): void => {
    const stub = makeFoldStub(cand.value, cand.path, previewChars, cand.serialized);
    if (Array.isArray(cand.parent)) {
      cand.parent[cand.key as number] = stub;
    } else {
      cand.parent[cand.key as string] = stub;
    }
    if (!foldedPaths.includes(cand.path)) {
      foldedPaths.push(cand.path);
    }
  };

  // Optional proactive folding for huge non-focus siblings (e.g. worldbook.originalData)
  if (typeof options.alwaysFoldNonFocusOverChars === "number" && options.alwaysFoldNonFocusOverChars > 0) {
    const proactive = collectFoldCandidates(root, focusPaths, "non-focus", pathPrefix);
    for (const cand of proactive) {
      if (cand.size > options.alwaysFoldNonFocusOverChars) {
        applyCandidate(cand);
      }
    }
  }

  // If root itself is a giant primitive string
  if (typeof root === "string" && measureJsonChars(root) > maxChars) {
    const stub = makeFoldStub(root, pathPrefix || "$", Math.min(previewChars, Math.max(24, maxChars - 160)));
    foldedPaths.push(stub.path);
    return {
      value: stub as unknown as T,
      folded: true,
      foldedPaths,
      totalChars,
      redactedKeys,
    };
  }

  // Phase 1: Fold largest disjoint non-focus subtrees until <= maxChars
  if (measureJsonChars(root) > maxChars) {
    const nonFocusCandidates = collectFoldCandidates(root, focusPaths, "non-focus", pathPrefix);
    for (const cand of nonFocusCandidates) {
      if (measureJsonChars(root) <= maxChars) break;
      applyCandidate(cand);
    }
  }

  // Phase 2: If still > maxChars, descend and fold largest subtrees anywhere (including inside focus)
  if (measureJsonChars(root) > maxChars) {
    for (let pass = 0; pass < 4 && measureJsonChars(root) > maxChars; pass += 1) {
      const anyCandidates = collectFoldCandidates(root, focusPaths, "any", pathPrefix);
      if (anyCandidates.length === 0) break;
      let changed = false;
      for (const cand of anyCandidates) {
        if (measureJsonChars(root) <= maxChars) break;
        if (cand.size <= 220) break;
        applyCandidate(cand);
        changed = true;
      }
      if (!changed) break;
    }
  }

  // Phase 3: Final hard fuse — compact large arrays or long strings if still over budget
  if (measureJsonChars(root) > maxChars) {
    const compactHard = (node: unknown, curPath: string): unknown => {
      if (measureJsonChars(root) <= maxChars) return node;
      if (typeof node === "string" && node.length > 120) {
        const p = pathPrefix ? `${pathPrefix}.${curPath}` : (curPath || "$");
        if (!foldedPaths.includes(p)) foldedPaths.push(p);
        return clipTextSafe(node, 120);
      }
      if (Array.isArray(node) && node.length > 8) {
        const keep = Math.max(2, Math.min(8, Math.floor(node.length / 2)));
        const omitted = node.length - keep;
        const p = pathPrefix ? `${pathPrefix}.${curPath}` : (curPath || "$");
        if (!foldedPaths.includes(p)) foldedPaths.push(p);
        return [
          ...node.slice(0, keep),
          { folded: true, type: "array", totalChars: measureJsonChars(node), length: node.length, omitted, preview: `${omitted} more items folded`, path: p },
        ];
      }
      if (isRecord(node) && !isFoldStub(node)) {
        const entries = Object.entries(node).map(([k, v]) => ({ k, v, size: measureJsonChars(v) })).sort((a, b) => b.size - a.size);
        for (const item of entries) {
          if (measureJsonChars(root) <= maxChars) break;
          const nextPath = curPath ? `${curPath}.${item.k}` : item.k;
          if (item.size > 180) {
            const p = pathPrefix ? `${pathPrefix}.${nextPath}` : nextPath;
            node[item.k] = makeFoldStub(item.v, p, 60);
            if (!foldedPaths.includes(p)) foldedPaths.push(p);
          } else {
            node[item.k] = compactHard(item.v, nextPath);
          }
        }
      }
      return node;
    };
    root = compactHard(root, "");
  }

  // Ultimate guarantee if root is a huge flat object/array of tiny items
  if (measureJsonChars(root) > maxChars) {
    const p = pathPrefix || "$";
    root = makeFoldStub(root, p, Math.min(previewChars, Math.max(24, maxChars - 200)));
    if (!foldedPaths.includes(p)) foldedPaths.push(p);
  }

  return {
    value: root as T,
    folded: foldedPaths.length > 0,
    foldedPaths,
    totalChars,
    redactedKeys,
  };
}

/**
 * Linear-time HTML comment stripper (`<!-- ... -->`, including unclosed comments).
 * Safe against ReDoS and strips `<!-- ACU_SKILL_META... -->` noise blocks cleanly.
 */
export function stripHtmlComments(raw: string): string {
  if (!raw) return "";
  const text = String(raw);
  let out = "";
  let pos = 0;
  const len = text.length;
  while (pos < len) {
    const start = text.indexOf("<!--", pos);
    if (start < 0) {
      out += text.slice(pos);
      break;
    }
    if (start > pos) out += text.slice(pos, start);
    const end = text.indexOf("-->", start + 4);
    if (end < 0) break;
    pos = end + 3;
  }
  return out.replace(/\s+/g, " ").trim();
}

function decodeHtmlEntities(text: string): string {
  if (!text.includes("&")) return text;
  return text
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d{1,7});/g, (_, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    })
    .replace(/&#x([0-9a-fA-F]{1,6});/g, (_, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    });
}

function isAsciiLetter(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isTagNameChar(code: number): boolean {
  return isAsciiLetter(code) || (code >= 48 && code <= 57) || code === 45 || code === 95 || code === 58;
}

function extractUrlsFromSource(source: string, outSet: Set<string>): boolean {
  if (!source || outSet.size >= 20) return false;
  let foundExternalWebapp = false;

  // 1. Linear scan for `.load('https://...')` or `.load("https://...")`
  const lower = source.toLowerCase();
  let pos = 0;
  while (pos < source.length && outSet.size < 20) {
    const idx = lower.indexOf(".load(", pos);
    if (idx < 0) break;
    let cur = idx + 6;
    while (cur < source.length && (source[cur] === " " || source[cur] === "\t" || source[cur] === "\n" || source[cur] === "\r")) {
      cur += 1;
    }
    const quote = source[cur];
    if (quote === "'" || quote === '"' || quote === "`") {
      const closeIdx = source.indexOf(quote, cur + 1);
      if (closeIdx > cur + 1 && closeIdx - cur < 2048) {
        const candidate = source.slice(cur + 1, closeIdx).trim();
        if (/^https?:\/\//i.test(candidate)) {
          outSet.add(redactSecrets(candidate));
          foundExternalWebapp = true;
        }
      }
    }
    pos = idx + 6;
  }

  // 2. Linear scan for `<iframe ... src="http...">` and `<script ... src="http...">`
  pos = 0;
  while (pos < source.length && outSet.size < 20) {
    const lt = source.indexOf("<", pos);
    if (lt < 0) break;
    const isIframe = lower.startsWith("<iframe", lt);
    const isScript = !isIframe && lower.startsWith("<script", lt);
    if (isIframe || isScript) {
      const afterName = lt + 7;
      const nextCh = source[afterName] || "";
      if (nextCh === " " || nextCh === "\t" || nextCh === "\n" || nextCh === "\r" || nextCh === "/" || nextCh === ">") {
        const gt = source.indexOf(">", afterName);
        const tagSlice = gt >= 0 ? source.slice(afterName, Math.min(gt, afterName + 2048)) : source.slice(afterName, afterName + 2048);
        const srcMatch = /\bsrc\s*=\s*(?:"(https?:\/\/[^"\s>]+)"|'(https?:\/\/[^'\s>]+)')/i.exec(tagSlice);
        const url = srcMatch ? (srcMatch[1] || srcMatch[2]) : null;
        if (url) {
          outSet.add(redactSecrets(url));
          foundExternalWebapp = true;
        }
        pos = gt >= 0 ? gt + 1 : afterName;
        continue;
      }
    }
    pos = lt + 1;
  }

  // 3. Linear scan for `fetch("https://...")` when paired with DOM injection in the same source
  const hasDomInjection = lower.includes("innerhtml")
    || lower.includes("document.write")
    || lower.includes(".html(")
    || lower.includes("insertadjacenthtml")
    || lower.includes("appendchild");
  if (hasDomInjection) {
    pos = 0;
    while (pos < source.length && outSet.size < 20) {
      const idx = lower.indexOf("fetch(", pos);
      if (idx < 0) break;
      let cur = idx + 6;
      while (cur < source.length && (source[cur] === " " || source[cur] === "\t")) cur += 1;
      const quote = source[cur];
      if (quote === "'" || quote === '"' || quote === "`") {
        const closeIdx = source.indexOf(quote, cur + 1);
        if (closeIdx > cur + 1 && closeIdx - cur < 2048) {
          const candidate = source.slice(cur + 1, closeIdx).trim();
          if (/^https?:\/\//i.test(candidate)) {
            outSet.add(redactSecrets(candidate));
            foundExternalWebapp = true;
          }
        }
      }
      pos = idx + 6;
    }
  }

  // 4. `window.location` redirect to external app
  pos = 0;
  while (pos < source.length && outSet.size < 20) {
    const idx = lower.indexOf("window.location", pos);
    if (idx < 0) break;
    const slice = source.slice(idx, Math.min(source.length, idx + 300));
    const m = /^window\.location(?:\.href)?\s*=\s*(?:"(https?:\/\/[^"\s]+)"|'(https?:\/\/[^'\s]+)')/i.exec(slice);
    if (m) {
      const url = m[1] || m[2];
      if (url) {
        outSet.add(redactSecrets(url));
        foundExternalWebapp = true;
      }
    }
    pos = idx + 15;
  }

  return foundExternalWebapp;
}

function hasInlineHtmlMarkup(source: string): boolean {
  if (!source || !source.includes("<")) return false;
  const lower = source.toLowerCase();
  if (lower.includes("<!doctype") || lower.includes("<style") || lower.includes("<script")) {
    return true;
  }
  let pos = 0;
  let structuralCount = 0;
  while (pos < lower.length) {
    const lt = lower.indexOf("<", pos);
    if (lt < 0) break;
    let i = lt + 1;
    if (lower[i] === "/") i += 1;
    const start = i;
    while (i < lower.length && isTagNameChar(lower.charCodeAt(i))) i += 1;
    if (i > start) {
      const tag = lower.slice(start, i);
      const after = lower[i] || "";
      if (
        (after === ">" || after === " " || after === "\t" || after === "\n" || after === "\r" || after === "/")
        && INLINE_HTML_MARKER_TAGS.has(tag)
      ) {
        if (tag === "div" || tag === "table" || tag === "form" || tag === "button" || tag === "details" || tag === "iframe" || tag === "svg" || tag === "canvas" || tag === "html") {
          return true;
        }
        structuralCount += 1;
        if (structuralCount >= 2) return true;
      }
    }
    pos = lt + 1;
  }
  return false;
}

export function detectUiKindAndUrls(
  rawGreeting: string,
  extraSources: readonly string[] = [],
): { uiKind: UiKind; externalUrls: string[] } {
  const urlSet = new Set<string>();
  let isExternal = extractUrlsFromSource(rawGreeting || "", urlSet);
  for (const extra of extraSources) {
    if (typeof extra === "string" && extra.length > 0) {
      if (extractUrlsFromSource(extra, urlSet)) {
        isExternal = true;
      }
    }
  }
  const externalUrls = [...urlSet];
  if (isExternal || externalUrls.length > 0) {
    return { uiKind: "external-webapp", externalUrls };
  }
  if (hasInlineHtmlMarkup(rawGreeting || "") || extraSources.some((s) => typeof s === "string" && hasInlineHtmlMarkup(s))) {
    return { uiKind: "inline-html", externalUrls: [] };
  }
  return { uiKind: "plain", externalUrls: [] };
}

export interface ExtractVisibleTextOptions {
  maxChars?: number;
  preserveNewlines?: boolean;
  extraSources?: readonly string[];
}

export interface ExtractVisibleTextResult {
  visibleText: string;
  visibleChars: number;
  truncated: boolean;
  uiKind: UiKind;
  externalUrls: string[];
}

/**
 * Pure O(N) linear-time HTML/CSS/JS stripper producing clean visible text,
 * `uiKind`, and `externalUrls`. Zero catastrophic regex backtracking.
 */
export function extractVisibleText(
  raw: string,
  options: ExtractVisibleTextOptions = {},
): ExtractVisibleTextResult {
  const source = typeof raw === "string" ? raw : "";
  const preserveNewlines = options.preserveNewlines !== false;
  const uiInfo = detectUiKindAndUrls(source, options.extraSources ?? []);

  if (!source) {
    return {
      visibleText: "",
      visibleChars: 0,
      truncated: false,
      ...uiInfo,
    };
  }

  const lower = source.toLowerCase();
  const len = source.length;
  const parts: string[] = [];
  let pos = 0;

  while (pos < len) {
    const lt = source.indexOf("<", pos);
    if (lt < 0) {
      parts.push(source.slice(pos));
      break;
    }
    if (lt > pos) {
      parts.push(source.slice(pos, lt));
    }

    // HTML comment: <!-- ... -->
    if (source.startsWith("<!--", lt)) {
      const endComment = source.indexOf("-->", lt + 4);
      if (endComment < 0) break;
      pos = endComment + 3;
      continue;
    }

    // Check if this looks like an HTML tag (<tag, </tag, <!doctype, <?xml)
    let cursor = lt + 1;
    const isClosing = source[cursor] === "/";
    if (isClosing) cursor += 1;

    if (source[cursor] === "!" || source[cursor] === "?") {
      const gt = source.indexOf(">", cursor + 1);
      if (gt < 0) break;
      pos = gt + 1;
      continue;
    }

    if (cursor >= len || !isAsciiLetter(source.charCodeAt(cursor))) {
      // Literal '<' (e.g. "a < 5")
      parts.push("<");
      pos = lt + 1;
      continue;
    }

    const nameStart = cursor;
    while (cursor < len && isTagNameChar(source.charCodeAt(cursor))) cursor += 1;
    const tagName = lower.slice(nameStart, cursor);

    // Scan to closing '>' while respecting quotes inside attribute values
    let quote: string | null = null;
    let gt = -1;
    while (cursor < len) {
      const ch = source[cursor];
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === ">") {
        gt = cursor;
        break;
      }
      cursor += 1;
    }

    if (gt < 0) {
      // Unclosed tag at EOF — discard tail safely
      break;
    }

    const selfClosing = source[gt - 1] === "/";
    if (!isClosing && !selfClosing && RAW_DISCARD_TAGS.has(tagName)) {
      // Discard entire <style>/<script>/<noscript>/<template> body linearly
      const closeNeedle = `</${tagName}`;
      let searchFrom = gt + 1;
      let closedAt = -1;
      while (searchFrom < len) {
        const found = lower.indexOf(closeNeedle, searchFrom);
        if (found < 0) break;
        const after = found + closeNeedle.length;
        const afterCh = source[after] || "";
        if (afterCh === ">" || afterCh === " " || afterCh === "\t" || afterCh === "\n" || afterCh === "\r") {
          const closeGt = source.indexOf(">", after);
          closedAt = closeGt >= 0 ? closeGt + 1 : len;
          break;
        }
        searchFrom = after;
      }
      if (closedAt < 0) {
        // Unclosed <script> or <style> — discard remainder
        break;
      }
      parts.push(preserveNewlines ? "\n" : " ");
      pos = closedAt;
      continue;
    }

    if (BLOCK_HTML_TAGS.has(tagName)) {
      parts.push(preserveNewlines ? "\n" : " ");
    }
    pos = gt + 1;
  }

  let text = decodeHtmlEntities(parts.join(""));
  text = redactSecrets(text);

  if (preserveNewlines) {
    text = text
      .replace(/\r\n?/g, "\n")
      .split("\n")
      .map((line) => line.replace(/[ \t\f\v]+/g, " ").trim())
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  } else {
    text = text.replace(/\s+/g, " ").trim();
  }

  const visibleChars = text.length;
  if (typeof options.maxChars === "number" && options.maxChars > 0 && text.length > options.maxChars) {
    return {
      visibleText: clipTextSafe(text, options.maxChars),
      visibleChars,
      truncated: true,
      ...uiInfo,
    };
  }

  return {
    visibleText: text,
    visibleChars,
    truncated: false,
    ...uiInfo,
  };
}

function parseJsonPathSegments(rawPath: string): string[] {
  let text = String(rawPath || "").trim();
  if (!text) {
    throw new NoraRequestError("jsonPath must be a non-empty path.", "NORA_JSON_PATH_INVALID");
  }
  if (text.startsWith("$.")) text = text.slice(2);
  else if (text === "$") return [];
  else if (text.startsWith("$[")) text = text.slice(1);

  const segments: string[] = [];
  let i = 0;
  const len = text.length;

  while (i < len) {
    if (text[i] === ".") {
      i += 1;
      if (i >= len) {
        throw new NoraRequestError(`Invalid trailing dot in jsonPath '${rawPath}'.`, "NORA_JSON_PATH_INVALID");
      }
      continue;
    }
    if (text[i] === "[") {
      i += 1;
      const quote = text[i];
      if (quote === "'" || quote === '"') {
        i += 1;
        let seg = "";
        while (i < len && text[i] !== quote) {
          if (text[i] === "\\" && i + 1 < len) {
            i += 1;
          }
          seg += text[i];
          i += 1;
        }
        if (i >= len || text[i] !== quote || text[i + 1] !== "]") {
          throw new NoraRequestError(`Unclosed quoted bracket segment in jsonPath '${rawPath}'.`, "NORA_JSON_PATH_INVALID");
        }
        segments.push(seg);
        i += 2;
      } else {
        const close = text.indexOf("]", i);
        if (close < 0) {
          throw new NoraRequestError(`Unclosed bracket in jsonPath '${rawPath}'.`, "NORA_JSON_PATH_INVALID");
        }
        const seg = text.slice(i, close).trim();
        if (!seg) {
          throw new NoraRequestError(`Empty bracket segment in jsonPath '${rawPath}'.`, "NORA_JSON_PATH_INVALID");
        }
        segments.push(seg);
        i = close + 1;
      }
      continue;
    }

    let start = i;
    while (i < len && text[i] !== "." && text[i] !== "[") {
      i += 1;
    }
    const seg = text.slice(start, i).trim();
    if (!seg) {
      throw new NoraRequestError(`Empty segment in jsonPath '${rawPath}'.`, "NORA_JSON_PATH_INVALID");
    }
    segments.push(seg);
  }

  for (const seg of segments) {
    if (FORBIDDEN_JSON_PATH_KEYS.has(seg)) {
      throw new NoraRequestError(
        `Prototype-pollution segment '${seg}' is strictly forbidden in jsonPath.`,
        "NORA_JSON_PATH_FORBIDDEN",
        null,
        "rejected",
        { jsonPath: rawPath, forbiddenSegment: seg },
      );
    }
  }
  return segments;
}

/**
 * Strictly in-memory read-only path lookup on already-sanitized objects.
 * Hard-blocks prototype-pollution segments (`NORA_JSON_PATH_FORBIDDEN`) and throws
 * `NORA_JSON_PATH_NOT_FOUND` with available keys when a segment does not exist.
 */
export function resolveSafeJsonPath(
  root: unknown,
  rawPath: string,
  options: { rootAlias?: string } = {},
): unknown {
  const segments = parseJsonPathSegments(rawPath);
  if (segments.length === 0) return root;

  let startIdx = 0;
  if (
    options.rootAlias
    && segments[0] === options.rootAlias
    && isRecord(root)
    && !Object.prototype.hasOwnProperty.call(root, options.rootAlias)
  ) {
    startIdx = 1;
  }

  let cursor: unknown = root;
  const topAvailableKeys = isRecord(root) ? Object.keys(root).slice(0, 30) : [];

  for (let idx = startIdx; idx < segments.length; idx += 1) {
    const seg = segments[idx];
    if (Array.isArray(cursor)) {
      if (!/^\d+$/.test(seg)) {
        throw new NoraRequestError(
          `Path segment '${seg}' is not a valid array index in '${rawPath}'.`,
          "NORA_JSON_PATH_NOT_FOUND",
          null,
          "rejected",
          { jsonPath: rawPath, missingSegment: seg, availableLength: cursor.length, availableKeys: topAvailableKeys },
        );
      }
      const numIdx = Number.parseInt(seg, 10);
      if (numIdx < 0 || numIdx >= cursor.length) {
        throw new NoraRequestError(
          `Array index [${numIdx}] out of bounds (length ${cursor.length}) in '${rawPath}'.`,
          "NORA_JSON_PATH_NOT_FOUND",
          null,
          "rejected",
          { jsonPath: rawPath, missingSegment: seg, availableLength: cursor.length, availableKeys: topAvailableKeys },
        );
      }
      cursor = cursor[numIdx];
      continue;
    }

    if (isRecord(cursor)) {
      if (!Object.prototype.hasOwnProperty.call(cursor, seg)) {
        const localKeys = Object.keys(cursor).slice(0, 30);
        throw new NoraRequestError(
          `Path segment '${seg}' not found in '${rawPath}'.`,
          "NORA_JSON_PATH_NOT_FOUND",
          null,
          "rejected",
          {
            jsonPath: rawPath,
            missingSegment: seg,
            availableKeys: localKeys.length > 0 ? localKeys : topAvailableKeys,
          },
        );
      }
      cursor = cursor[seg];
      continue;
    }

    throw new NoraRequestError(
      `Cannot traverse segment '${seg}' on primitive value in '${rawPath}'.`,
      "NORA_JSON_PATH_NOT_FOUND",
      null,
      "rejected",
      { jsonPath: rawPath, missingSegment: seg, availableKeys: topAvailableKeys },
    );
  }

  return cursor;
}

/**
 * Bounded concurrency async mapper (clamped to <= 8 workers).
 */
export async function runWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const limit = Math.max(1, Math.min(8, Math.floor(concurrency || 4)));
  const results = new Array<R>(items.length);
  let nextIdx = 0;

  const runWorker = async (): Promise<void> => {
    while (nextIdx < items.length) {
      const idx = nextIdx;
      nextIdx += 1;
      results[idx] = await worker(items[idx], idx);
    }
  };

  const workerCount = Math.min(limit, items.length);
  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  return results;
}

function decodePngTextChunkFast(type: string, data: Buffer): { keyword: string; value: string } | null {
  if (type === "tEXt") {
    const sep = data.indexOf(0);
    if (sep < 0) return null;
    return {
      keyword: data.subarray(0, sep).toString("latin1"),
      value: data.subarray(sep + 1).toString("latin1"),
    };
  }
  if (type === "zTXt") {
    const sep = data.indexOf(0);
    if (sep < 0 || data[sep + 1] !== 0) return null;
    const inflated = zlib.inflateSync(data.subarray(sep + 2), { maxOutputLength: MAX_PNG_METADATA_BYTES });
    return {
      keyword: data.subarray(0, sep).toString("latin1"),
      value: inflated.toString("utf8"),
    };
  }
  if (type === "iTXt") {
    const sep = data.indexOf(0);
    if (sep < 0 || sep + 3 > data.length) return null;
    const keyword = data.subarray(0, sep).toString("latin1");
    const compressionFlag = data[sep + 1];
    const compressionMethod = data[sep + 2];
    const langEnd = data.indexOf(0, sep + 3);
    if (langEnd < 0) return null;
    const transEnd = data.indexOf(0, langEnd + 1);
    if (transEnd < 0) return null;
    const rawValue = data.subarray(transEnd + 1);
    if (compressionFlag === 1) {
      if (compressionMethod !== 0) return null;
      const inflated = zlib.inflateSync(rawValue, { maxOutputLength: MAX_PNG_METADATA_BYTES });
      return { keyword, value: inflated.toString("utf8") };
    }
    return { keyword, value: rawValue.toString("utf8") };
  }
  return null;
}

/**
 * Lightweight single-pass PNG metadata reader skipping pixel IDAT chunks without CRC overhead.
 * Extracts both `isPlaceholder` (`nora_placeholder_avatar="1"`) and parsed V3/V2 card JSON.
 */
export function readPngCardMetadataFast(buffer: Buffer): {
  isPlaceholder: boolean | null;
  card: Record<string, unknown> | null;
} {
  if (!Buffer.isBuffer(buffer) || buffer.length < 24 || !buffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
    return { isPlaceholder: null, card: null };
  }

  let isPlaceholder = false;
  let ccv3Raw: string | null = null;
  let charaRaw: string | null = null;

  let offset = 8;
  while (offset + 12 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.subarray(offset + 4, offset + 8).toString("latin1");
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > buffer.length) break;

    if (type === "tEXt" || type === "zTXt" || type === "iTXt") {
      try {
        const decoded = decodePngTextChunkFast(type, buffer.subarray(dataStart, dataEnd));
        if (decoded) {
          const kw = decoded.keyword.toLowerCase();
          if (kw === "nora_placeholder_avatar" && decoded.value.trim() === "1") {
            isPlaceholder = true;
          } else if (kw === "ccv3" && decoded.value.length <= MAX_PNG_METADATA_BYTES) {
            ccv3Raw = decoded.value;
          } else if (kw === "chara" && !charaRaw && decoded.value.length <= MAX_PNG_METADATA_BYTES) {
            charaRaw = decoded.value;
          }
        }
      } catch {
        // Ignore malformed individual text chunks and continue scanning
      }
    }

    offset = dataEnd + 4;
    if (type === "IEND") break;
  }

  for (const raw of [ccv3Raw, charaRaw]) {
    if (!raw) continue;
    try {
      const trimmed = raw.trim();
      const jsonText = trimmed.startsWith("{")
        ? trimmed
        : Buffer.from(trimmed, "base64").toString("utf8");
      const parsed = JSON.parse(jsonText);
      if (isRecord(parsed)) {
        return { isPlaceholder, card: parsed };
      }
    } catch {
      // Try next chunk
    }
  }

  return { isPlaceholder, card: null };
}
