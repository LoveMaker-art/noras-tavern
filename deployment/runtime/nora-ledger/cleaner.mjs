/**
 * Universal structured-noise cleaner for Nora Story Ledger v3.
 *
 * Zero-blacklist 5-stage denoising pipeline:
 * - Stage 0: Base64 inline image/media explosion stop + BOM/zero-width cleanup.
 * - Stage 1: Read-only static SillyTavern `promptOnly: true` regex pre-clean
 *            (skipping depth-windowed & dynamic-macro scripts, ReDoS-guarded,
 *            with >95% non-code prose wipe rollback gate).
 * - Stage 2: 7+ dialect thinking-chain cleanup (XML + Gemma `<|channel>thought`)
 *            with leading orphan close-tag stripping and asymmetric input-side
 *            unclosed-tag prose preservation.
 * - Built-in structural noise: MVU/status tags, fenced code/JSON, heavy HTML
 *   containers, styles/scripts/SVGs, and inline formatting tags.
 * - Stage 3: Cross-floor repeated custom key-value status panel incremental
 *            deduplication (`cleanChapterFloorsForSummary`), preserving single-
 *            occurrence story blocks (e.g. letters, rankings) 100%.
 * - Stage 4: AI-only trailing 35% unselected action menu trimming (never touches
 *            player messages), including no-divider explicit lead-in prompts.
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const DEFAULT_MAX_CLEANED_CHARS = 2400;
const MAX_REGEX_INPUT_CHARS = 65_536;
const MAX_REGEX_PATTERN_CHARS = 2000;
const MAX_PNG_METADATA_BYTES = 4 * 1024 * 1024;
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

export const THINKING_XML_TAG_NAMES = Object.freeze([
  "think",
  "thinking",
  "thought",
  "reasoning",
  "analysis",
  "analyze",
  "reflect",
  "reflection",
  "inner_monologue",
]);

const THINKING_TOKEN_RE =
  /(<(\/?)(think|thinking|thought|reasoning|analysis|analyze|reflect|reflection|inner_monologue)\b[^>]*>|<\|channel>\s*thought\b|<channel\|>)/gi;

const STANDARD_HTML_TAGS = new Set([
  "div", "table", "details", "section", "article", "header", "footer", "nav", "aside", "form", "button",
  "style", "script", "svg", "iframe", "head", "template", "noscript", "canvas",
  "p", "span", "b", "strong", "i", "em", "u", "s", "font", "small", "big", "mark", "sub", "sup",
  "hr", "img", "a", "ul", "ol", "li", "tr", "td", "th", "thead", "tbody", "h1", "h2", "h3", "h4", "h5", "h6",
  "center", "blockquote", "pre", "code", "br", "summary", "input", "progress", "meter", "video", "audio", "source",
]);

const CUSTOM_CLOSED_TAG_RE = /<([\p{L}\p{N}_][\p{L}\p{N}_-]{0,48})(?:\s[^>]*)?>([\s\S]*?)<\/\1\s*>/giu;
const MAX_CUSTOM_TAG_RECURSION = 16;

const DIALOGUE_QUOTE_RE = /[“”"「」『』]/;
const NARRATIVE_SENTENCE_PUNCT_RE = /[。！？!?…]/;
const NARRATIVE_CONTAINER_PUNCT_RE = /[。！？!?…“”"「」『』]|[^\d\s]\.(?:\s|$)/;

const STATUS_DELTA_START = "\u2062";
const STATUS_DELTA_END = "\u2063";
const STATUS_DELTA_BLOCK_RE = /\u2062[\s\S]*?\u2063/g;
const STATUS_DELTA_SENTINEL_RE = /[\u2062\u2063]/g;

const OPTION_LINE_RE =
  /^(?:>\s*)?(?:\*{0,2})(?:\[\s*(?:\d+|[A-Fa-f])\s*\]|[(（]\s*(?:\d+|[A-Fa-f])\s*[)）]|(?:\d+|[A-Fa-f])[.)、]|[①②③④⑤⑥]|[-*•·]\s*(?:\*\*[^*]+\*\*\s*[:：]|\[[^\]]+\]))\s*\S+/;

const OPTION_HEADER_RE =
  /^(?:>\s*)?(?:#{1,4}\s*)?(?:\*{0,2})(?:【?\s*(?:行动选项|可选行动|下一步行动|后续选项|剧情选项|行动建议|你可以选择|选择行动|你的选择(?:是)?|请做出你的选择|接下来(?:你)?(?:打算|准备|想(?:做|怎么))[^：:？?\n]{0,12}|你接下来(?:打算|想)[^：:？?\n]{0,12}|你可以|Options?|Choices?|Next\s+Actions?|Possible\s+Actions?|Your\s+Choices?|What\s+(?:do|will|would)\s+you(?:\s+like\s+to)?\s+do)\s*】?)(?:\*{0,2})\s*[:：?？]?\s*$/i;

const DIVIDER_LINE_RE = /^(?:---+|___+|\*\*\*+|===+|━━━+|───+)\s*$/;
const PURE_DECOR_LINE_RE = /^[-=_━─—*~·•✦◆■□★☆\s]+$/;

function isRecord(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

// ---------------------------------------------------------------------------
// Stage 0: Base64 media stop + BOM & zero-width control cleanup
// ---------------------------------------------------------------------------
function stripStage0MediaAndControls(rawText) {
  let text = rawText.replace(/\r\n?/g, "\n");
  // Strip UTF-8 BOM and zero-width / directional control characters
  text = text.replace(/[\uFEFF\u200B-\u200F\u202A-\u202E\u2060-\u206F]/g, "");
  // Inline HTML <img ... src="data:..."> -> [图片]
  text = text.replace(
    /<img\b[^>]*\bsrc\s*=\s*(?:"data:[^"]*"|'data:[^']*'|data:[^\s>]+)[^>]*>/gi,
    "[图片]",
  );
  // Markdown inline data-URI images/media
  text = text.replace(/!\[[^\]]*\]\(\s*data:image\/[^)]+\)/gi, "[图片]");
  text = text.replace(/!\[[^\]]*\]\(\s*data:(?:audio|video)\/[^)]+\)/gi, "[媒体]");
  // Any remaining data:(image|audio|video)/...;base64,... with payload > 128 bytes
  text = text.replace(
    /data:(image|audio|video)\/[a-zA-Z0-9.+-]+(?:;[^;,\s"'`<>()]{1,64}){0,4};base64,[A-Za-z0-9+/=_-]{129,}/gi,
    (_m, kind) => (String(kind).toLowerCase() === "image" ? "[图片]" : "[媒体]"),
  );
  return text;
}

// ---------------------------------------------------------------------------
// Stage 1: Safe read-only SillyTavern static `promptOnly: true` regex pre-clean
// ---------------------------------------------------------------------------
function isSafePathSegment(raw) {
  const s = String(raw ?? "").trim();
  return Boolean(s && s !== "." && s !== ".." && !s.includes("..") && !/[/\\\0\r\n]/.test(s));
}

function readJsonReadOnlyNoSymlink(rootDir, filePath) {
  try {
    const absRoot = path.resolve(rootDir);
    const absTarget = path.resolve(filePath);
    if (absTarget !== absRoot && !absTarget.startsWith(absRoot + path.sep)) return null;
    const rel = path.relative(absRoot, absTarget);
    let cursor = absRoot;
    if (fs.lstatSync(absRoot).isSymbolicLink()) return null;
    for (const part of rel.split(path.sep)) {
      if (!part) continue;
      cursor = path.join(cursor, part);
      const st = fs.lstatSync(cursor);
      if (st.isSymbolicLink()) return null;
    }
    const finalStat = fs.lstatSync(absTarget);
    if (!finalStat.isFile()) return null;
    const parsed = JSON.parse(fs.readFileSync(absTarget, "utf8"));
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function decodePngTextChunkFast(type, data) {
  if (!Buffer.isBuffer(data) || data.length === 0) return null;
  const nullIdx = data.indexOf(0);
  if (nullIdx <= 0) return null;
  const keyword = data.subarray(0, nullIdx).toString("latin1");
  if (type === "tEXt") {
    return { keyword, value: data.subarray(nullIdx + 1).toString("latin1") };
  }
  if (type === "zTXt") {
    if (nullIdx + 2 > data.length || data[nullIdx + 1] !== 0) return null;
    const inflated = zlib.inflateSync(data.subarray(nullIdx + 2), { maxOutputLength: MAX_PNG_METADATA_BYTES });
    return { keyword, value: inflated.toString("latin1") };
  }
  if (type === "iTXt") {
    if (nullIdx + 3 > data.length) return null;
    const compressionFlag = data[nullIdx + 1];
    const compressionMethod = data[nullIdx + 2];
    const langEnd = data.indexOf(0, nullIdx + 3);
    if (langEnd < 0) return null;
    const translatedEnd = data.indexOf(0, langEnd + 1);
    if (translatedEnd < 0) return null;
    const textSlice = data.subarray(translatedEnd + 1);
    if (compressionFlag === 1) {
      if (compressionMethod !== 0) return null;
      const inflated = zlib.inflateSync(textSlice, { maxOutputLength: MAX_PNG_METADATA_BYTES });
      return { keyword, value: inflated.toString("utf8") };
    }
    return { keyword, value: textSlice.toString("utf8") };
  }
  return null;
}

function readCharacterCardJsonNoSymlink(charactersDir, characterId) {
  if (!isSafePathSegment(characterId)) return null;
  let realCharsDir;
  try {
    const dirStat = fs.lstatSync(charactersDir);
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) return null;
    realCharsDir = fs.realpathSync(charactersDir);
  } catch {
    return null;
  }

  const raw = String(characterId).trim();
  const base = raw.replace(/\.(?:png|webp|jpe?g|gif|json)$/i, "");
  const candidates = Array.from(new Set([raw, `${base}.png`, `${base}.json`].filter(isSafePathSegment)));

  for (const name of candidates) {
    const candidate = path.resolve(realCharsDir, name);
    if (!candidate.startsWith(realCharsDir + path.sep)) continue;
    try {
      const st = fs.lstatSync(candidate);
      if (st.isSymbolicLink() || !st.isFile() || st.size > 32 * 1024 * 1024) continue;
      if (name.toLowerCase().endsWith(".json")) {
        const parsed = JSON.parse(fs.readFileSync(candidate, "utf8"));
        return isRecord(parsed) ? parsed : null;
      }
      const buf = fs.readFileSync(candidate);
      if (buf.length < 24 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) continue;
      let ccv3Raw = null;
      let charaRaw = null;
      let offset = 8;
      while (offset + 12 <= buf.length) {
        const length = buf.readUInt32BE(offset);
        const type = buf.subarray(offset + 4, offset + 8).toString("latin1");
        const dataStart = offset + 8;
        const dataEnd = dataStart + length;
        if (dataEnd + 4 > buf.length) break;
        if (type === "tEXt" || type === "zTXt" || type === "iTXt") {
          try {
            const decoded = decodePngTextChunkFast(type, buf.subarray(dataStart, dataEnd));
            if (decoded && decoded.value.length <= MAX_PNG_METADATA_BYTES) {
              const kw = decoded.keyword.toLowerCase();
              if (kw === "ccv3") ccv3Raw = decoded.value;
              else if (kw === "chara" && !charaRaw) charaRaw = decoded.value;
            }
          } catch {
            // ignore malformed chunk
          }
        }
        offset = dataEnd + 4;
        if (type === "IEND") break;
      }
      for (const rawChunk of [ccv3Raw, charaRaw]) {
        if (!rawChunk) continue;
        try {
          const trimmed = rawChunk.trim();
          const jsonText = trimmed.startsWith("{")
            ? trimmed
            : Buffer.from(trimmed, "base64").toString("utf8");
          const parsed = JSON.parse(jsonText);
          if (isRecord(parsed)) return parsed;
        } catch {
          // try next chunk
        }
      }
    } catch {
      continue;
    }
  }
  return null;
}

/**
 * Static ReDoS safety check rejecting nested quantifiers, quantified
 * alternations, backreferences inside quantified groups, and huge repetition bounds.
 */
export function isSafeRegexPattern(pattern) {
  if (typeof pattern !== "string" || !pattern || pattern.length > MAX_REGEX_PATTERN_CHARS) {
    return false;
  }
  let inCharClass = false;
  let charClassStart = -1;
  let prevWasQuantifier = false;
  let pendingWildcardAtom = false;
  let prevWildcardQuantified = false;
  const groupStack = [];

  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i];
    if (ch === "\\") {
      const next = pattern[i + 1];
      if (!inCharClass && next >= "1" && next <= "9") {
        for (const frame of groupStack) frame.hasBackref = true;
      }
      i += 1;
      if (!inCharClass) {
        prevWasQuantifier = false;
        pendingWildcardAtom = false;
        prevWildcardQuantified = false;
      }
      continue;
    }
    if (inCharClass) {
      if (ch === "]") {
        inCharClass = false;
        const innerClass = pattern.slice(charClassStart + 1, i);
        const isWildcardClass =
          innerClass === "\\s\\S"
          || innerClass === "\\S\\s"
          || innerClass === "\\d\\D"
          || innerClass === "\\D\\d"
          || innerClass === "\\w\\W"
          || innerClass === "\\W\\w";
        if (isWildcardClass) {
          if (pendingWildcardAtom) prevWildcardQuantified = false;
          pendingWildcardAtom = true;
        } else {
          pendingWildcardAtom = false;
          prevWildcardQuantified = false;
        }
      }
      continue;
    }
    if (ch === "[") {
      inCharClass = true;
      charClassStart = i;
      prevWasQuantifier = false;
      continue;
    }
    if (ch === ".") {
      if (pendingWildcardAtom) {
        prevWildcardQuantified = false;
      }
      pendingWildcardAtom = true;
      prevWasQuantifier = false;
      continue;
    }
    if (ch === "(") {
      groupStack.push({ hasQuantifier: false, hasAlternation: false, hasBackref: false });
      prevWasQuantifier = false;
      pendingWildcardAtom = false;
      prevWildcardQuantified = false;
      continue;
    }
    if (ch === "|") {
      if (groupStack.length > 0) {
        groupStack[groupStack.length - 1].hasAlternation = true;
      }
      prevWasQuantifier = false;
      pendingWildcardAtom = false;
      prevWildcardQuantified = false;
      continue;
    }
    if (ch === ")") {
      const frame = groupStack.pop();
      if (!frame) return false;
      const next = pattern[i + 1];
      let groupQuantified = false;
      if (next === "+" || next === "*") {
        groupQuantified = true;
      } else if (next === "{") {
        const braceMatch = pattern.slice(i + 1).match(/^\{(\d+)(?:,(\d*))?\}/);
        if (braceMatch) {
          const min = Number(braceMatch[1]);
          const hasComma = braceMatch[2] !== undefined;
          const max = braceMatch[2] ? Number(braceMatch[2]) : Infinity;
          if (min > 100 || (Number.isFinite(max) && max > 200)) return false;
          if (hasComma || min > 1) groupQuantified = true;
        }
      }
      if (groupQuantified && (frame.hasQuantifier || frame.hasAlternation || frame.hasBackref)) {
        return false;
      }
      if (groupStack.length > 0) {
        const parent = groupStack[groupStack.length - 1];
        if (frame.hasQuantifier || groupQuantified) parent.hasQuantifier = true;
        if (frame.hasAlternation) parent.hasAlternation = true;
        if (frame.hasBackref) parent.hasBackref = true;
      }
      prevWasQuantifier = false;
      pendingWildcardAtom = false;
      prevWildcardQuantified = false;
      continue;
    }
    if (ch === "+" || ch === "*") {
      if (prevWasQuantifier) return false;
      if (pendingWildcardAtom && prevWildcardQuantified) return false;
      if (groupStack.length > 0) {
        groupStack[groupStack.length - 1].hasQuantifier = true;
      }
      prevWildcardQuantified = pendingWildcardAtom;
      pendingWildcardAtom = false;
      prevWasQuantifier = true;
      continue;
    }
    if (ch === "?") {
      // Lazy modifier after quantifier (`*?`, `+?`, `??`, `{1,3}?`) is safe
      if (!prevWasQuantifier) {
        prevWildcardQuantified = false;
      }
      pendingWildcardAtom = false;
      prevWasQuantifier = false;
      continue;
    }
    if (ch === "{") {
      const braceMatch = pattern.slice(i).match(/^\{(\d+)(?:,(\d*))?\}/);
      if (braceMatch) {
        if (prevWasQuantifier) return false;
        const min = Number(braceMatch[1]);
        const hasComma = braceMatch[2] !== undefined;
        const max = braceMatch[2] ? Number(braceMatch[2]) : Infinity;
        if (min > 100 || (Number.isFinite(max) && max > 200)) return false;
        if (hasComma && pendingWildcardAtom && prevWildcardQuantified) return false;
        if ((hasComma || min > 1) && groupStack.length > 0) {
          groupStack[groupStack.length - 1].hasQuantifier = true;
        }
        prevWildcardQuantified = hasComma && pendingWildcardAtom;
        pendingWildcardAtom = false;
        i += braceMatch[0].length - 1;
        prevWasQuantifier = true;
        continue;
      }
    }
    prevWasQuantifier = false;
    pendingWildcardAtom = false;
    prevWildcardQuantified = false;
  }

  return !inCharClass && groupStack.length === 0;
}

function parseDepthBound(val) {
  if (val === null || val === undefined || val === "") return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

function compileSafePromptOnlyRegexScript(script) {
  if (!isRecord(script)) return null;
  if (script.regex instanceof RegExp && script._compiledSafe === true) {
    return script;
  }
  if (script.disabled === true) return null;
  if (script.promptOnly !== true) return null;

  // Skip any script with a depth window (minDepth > 0 or maxDepth >= 0)
  const minDepth = parseDepthBound(script.minDepth);
  const maxDepth = parseDepthBound(script.maxDepth);
  if (minDepth !== null && minDepth > 0) return null;
  if (maxDepth !== null && maxDepth >= 0) return null;

  // Skip dynamic macro substitution scripts
  if (
    script.substituteRegex !== undefined
    && script.substituteRegex !== null
    && script.substituteRegex !== ""
    && Number(script.substituteRegex) !== 0
  ) {
    return null;
  }

  // Filter placement: only keep chat message placements (1=user_input, 2=ai_output) or unrestricted
  let placements = null;
  if (Array.isArray(script.placement) && script.placement.length > 0) {
    placements = script.placement.map((v) => Number(v)).filter(Number.isFinite);
    if (!placements.includes(1) && !placements.includes(2)) return null;
  }

  const rawFind = typeof script.findRegex === "string" ? script.findRegex : "";
  if (!rawFind.trim()) return null;

  let pattern = rawFind;
  let flags = "g";
  const slashMatch = rawFind.match(/^\/([\s\S]+)\/([a-zA-Z]*)$/);
  if (slashMatch) {
    pattern = slashMatch[1];
    const allowed = new Set();
    for (const f of slashMatch[2]) {
      if (f === "g" || f === "i" || f === "m" || f === "s" || f === "u") {
        allowed.add(f);
      }
    }
    flags = Array.from(allowed).join("");
  }

  if (!isSafeRegexPattern(pattern)) return null;

  let regex;
  try {
    regex = new RegExp(pattern, flags);
  } catch {
    return null;
  }

  const replaceString = typeof script.replaceString === "string" ? script.replaceString : "";
  const trimStrings = Array.isArray(script.trimStrings)
    ? script.trimStrings.filter((s) => typeof s === "string" && s.length > 0)
    : [];

  return {
    _compiledSafe: true,
    id: typeof script.id === "string" ? script.id : "",
    scriptName: typeof script.scriptName === "string" ? script.scriptName : "",
    regex,
    replaceString,
    trimStrings,
    placements,
  };
}

/**
 * Loads enabled, static (no depth window, no dynamic macro substitution),
 * ReDoS-safe `promptOnly: true` regex scripts from ST global settings, active
 * allowed preset, and allowed character card. Strictly read-only, called once
 * per compression run.
 */
export function loadSafePromptOnlyRegexScripts(dataRoot, characterId = null) {
  if (!dataRoot) return [];
  const userDataRoot = path.join(path.resolve(dataRoot), "default-user");
  const settings = readJsonReadOnlyNoSymlink(userDataRoot, path.join(userDataRoot, "settings.json"));
  if (!settings) return [];

  const ext = isRecord(settings.extension_settings) ? settings.extension_settings : {};
  const rawScripts = [];

  // 1. Global regex scripts
  if (Array.isArray(ext.regex)) {
    for (const s of ext.regex) rawScripts.push(s);
  }

  // 2. Active OpenAI preset regex scripts (only if preset_allowed_regex.openai allows it)
  const oai = isRecord(settings.oai_settings) ? settings.oai_settings : {};
  const presetName = typeof oai.preset_settings_openai === "string" ? oai.preset_settings_openai.trim() : "";
  const presetAllowedMap = isRecord(ext.preset_allowed_regex) ? ext.preset_allowed_regex : {};
  const openaiAllowedPresets = Array.isArray(presetAllowedMap.openai)
    ? presetAllowedMap.openai.filter((v) => typeof v === "string")
    : [];
  if (presetName && isSafePathSegment(presetName) && openaiAllowedPresets.includes(presetName)) {
    const presetObj = readJsonReadOnlyNoSymlink(
      path.join(userDataRoot, "OpenAI Settings"),
      path.join(userDataRoot, "OpenAI Settings", `${presetName}.json`),
    );
    const presetScripts = presetObj?.extensions?.regex_scripts;
    if (Array.isArray(presetScripts)) {
      for (const s of presetScripts) rawScripts.push(s);
    }
  }

  // 3. Character-scoped regex scripts (only if character_allowed_regex allows this character)
  if (characterId && isSafePathSegment(characterId)) {
    const allowedChars = Array.isArray(ext.character_allowed_regex)
      ? ext.character_allowed_regex.filter((v) => typeof v === "string").map((v) => v.trim())
      : [];
    const rawChar = String(characterId).trim();
    const baseChar = rawChar.replace(/\.(?:png|webp|jpe?g|gif|json)$/i, "");
    const charAllowed = allowedChars.includes(rawChar)
      || allowedChars.includes(baseChar)
      || allowedChars.includes(`${baseChar}.png`);
    if (charAllowed) {
      const card = readCharacterCardJsonNoSymlink(path.join(userDataRoot, "characters"), rawChar);
      const cardScripts = card?.data?.extensions?.regex_scripts ?? card?.extensions?.regex_scripts;
      if (Array.isArray(cardScripts)) {
        for (const s of cardScripts) rawScripts.push(s);
      }
    }
  }

  const compiled = [];
  for (const raw of rawScripts) {
    const item = compileSafePromptOnlyRegexScript(raw);
    if (item) compiled.push(item);
  }
  return compiled;
}

function measureNonCodeProseLength(rawText) {
  let s = String(rawText ?? "");
  s = s.replace(/```[\s\S]*?```/g, "");
  s = s.replace(/<(style|script|svg|iframe|head|template|noscript|canvas)\b[^>]*>[\s\S]*?<\/\1>/gi, "");
  s = s.replace(/<!--[\s\S]*?-->/g, "");
  s = s.replace(/<\/?[a-zA-Z][^>]*>/g, "");
  return s.replace(/\s+/g, "").length;
}

export function applySafePromptOnlyRegexes(text, scripts, { isUser = undefined } = {}) {
  if (typeof text !== "string" || !text) return "";
  if (!Array.isArray(scripts) || scripts.length === 0) return text;
  if (text.length > MAX_REGEX_INPUT_CHARS) return text;

  const originalProseLen = measureNonCodeProseLength(text);
  let current = text;

  for (const rawScript of scripts) {
    const script = compileSafePromptOnlyRegexScript(rawScript);
    if (!script) continue;
    if (Array.isArray(script.placements) && script.placements.length > 0) {
      if (isUser === true && !script.placements.includes(1)) continue;
      if (isUser === false && !script.placements.includes(2)) continue;
    }

    script.regex.lastIndex = 0;
    let candidate;
    try {
      if (script.replaceString.includes("{{match}}") || script.trimStrings.length > 0) {
        candidate = current.replace(script.regex, (matched, ...args) => {
          let trimmedMatch = matched;
          for (const t of script.trimStrings) {
            trimmedMatch = trimmedMatch.split(t).join("");
          }
          // Support $1..$N & $<name> capture references accurately even when regex has named groups
          const hasNamedGroups = args.length >= 3
            && typeof args[args.length - 1] === "object"
            && args[args.length - 1] !== null
            && typeof args[args.length - 2] === "string"
            && typeof args[args.length - 3] === "number";
          const namedGroups = hasNamedGroups ? args[args.length - 1] : null;
          const groups = hasNamedGroups ? args.slice(0, -3) : args.slice(0, -2);
          let out = script.replaceString.replace(/\$(\$|&|(\d+)|<([^>]+)>)/g, (_m, tok, idxStr, groupName) => {
            if (tok === "$") return "$";
            if (tok === "&") return trimmedMatch;
            if (idxStr !== undefined) {
              const idx = Number(idxStr) - 1;
              return idx >= 0 && idx < groups.length && typeof groups[idx] === "string" ? groups[idx] : "";
            }
            if (groupName !== undefined && namedGroups && Object.prototype.hasOwnProperty.call(namedGroups, groupName)) {
              return typeof namedGroups[groupName] === "string" ? namedGroups[groupName] : "";
            }
            return "";
          });
          out = out.replace(/\{\{match\}\}/gi, () => trimmedMatch);
          return out;
        });
      } else {
        candidate = current.replace(script.regex, script.replaceString);
      }
    } catch {
      continue;
    }

    if (originalProseLen > 100) {
      const afterLen = measureNonCodeProseLength(candidate);
      if (afterLen < originalProseLen * 0.05) {
        // Prose protection gate: rollback destructive script
        continue;
      }
    }
    current = candidate;
  }

  if (originalProseLen > 100 && measureNonCodeProseLength(current) < originalProseLen * 0.05) {
    return text;
  }
  return current;
}

// ---------------------------------------------------------------------------
// Stage 2: 7+ dialect thinking-chain cleanup (asymmetric input vs output)
// ---------------------------------------------------------------------------
function parseThinkingTokens(rawText) {
  const text = String(rawText ?? "");
  const tokens = [];
  const tokenRe = new RegExp(THINKING_TOKEN_RE.source, THINKING_TOKEN_RE.flags);
  let match;
  while ((match = tokenRe.exec(text)) !== null) {
    const raw = match[0];
    const start = match.index;
    const end = tokenRe.lastIndex;
    if (/^<\|channel>/i.test(raw)) {
      tokens.push({ kind: "open", dialect: "gemma_thought", isGemma: true, start, end });
    } else if (/^<channel\|>$/i.test(raw)) {
      tokens.push({ kind: "close", dialect: "gemma_thought", isGemma: true, start, end });
    } else {
      const isClose = match[2] === "/";
      const dialect = String(match[3] || "").toLowerCase();
      tokens.push({ kind: isClose ? "close" : "open", dialect, isGemma: false, start, end });
    }
  }
  return tokens;
}

/**
 * Strips 7+ thinking-chain dialects (XML tags + Gemma `<|channel>thought...<channel|>`).
 * - Paired blocks & leading orphan closing tags (from assistant prefill) are stripped in both modes.
 * - Unclosed opening tags:
 *   - `mode: "input"` (history floors): strips ONLY the unclosed opening tag token, preserving prose.
 *   - `mode: "output"` (model responses): strips from unclosed opening tag to EOF & sets `hasUnclosed: true`.
 */
export function stripThinkingDialects(rawText, { mode = "input" } = {}) {
  const text = String(rawText ?? "");
  if (!text) return { text: "", hasUnclosed: false };

  const tokens = parseThinkingTokens(text);
  if (tokens.length === 0) {
    return { text, hasUnclosed: false };
  }

  const stack = [];
  const cuts = [];
  let hasClosedTopLevelPair = false;

  for (const tok of tokens) {
    if (tok.kind === "open") {
      stack.push(tok);
    } else {
      // Find matching open token from top of stack
      let matchIdx = -1;
      for (let i = stack.length - 1; i >= 0; i -= 1) {
        if (stack[i].dialect === tok.dialect) {
          matchIdx = i;
          break;
        }
      }
      // Tolerate mismatched XML thinking tag names (e.g. `<think>...</thinking>`)
      if (matchIdx === -1 && !tok.isGemma && stack.length > 0 && !stack[stack.length - 1].isGemma) {
        matchIdx = stack.length - 1;
      }

      if (matchIdx >= 0) {
        const opened = stack[matchIdx];
        stack.length = matchIdx;
        if (stack.length === 0) {
          cuts.push([opened.start, tok.end]);
          hasClosedTopLevelPair = true;
        }
      } else {
        // Orphan closing tag with empty stack (assistant prefill draft `...draft</think>prose`).
        // In input mode, only strip [0, tok.end] if non-whitespace prose follows; if it sits at
        // the end of a floor with no trailing prose, strip ONLY the stray closing tag itself.
        const hasTrailingNonWs = text.slice(tok.end).trim().length > 0;
        if (!hasClosedTopLevelPair && (mode !== "input" || hasTrailingNonWs)) {
          cuts.push([0, tok.end]);
        } else {
          cuts.push([tok.start, tok.end]);
        }
      }
    }
  }

  const hasUnclosed = stack.length > 0;
  if (hasUnclosed) {
    if (mode === "output") {
      cuts.push([stack[0].start, text.length]);
    } else {
      // Input mode: strip ONLY the unclosed opening tag token(s) so story prose is never swallowed
      for (const unclosedTok of stack) {
        cuts.push([unclosedTok.start, unclosedTok.end]);
      }
    }
  }

  if (cuts.length === 0) {
    return { text, hasUnclosed };
  }

  // Merge overlapping/adjacent cut intervals
  cuts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged = [];
  for (const [s, e] of cuts) {
    if (merged.length === 0 || s > merged[merged.length - 1][1]) {
      merged.push([s, e]);
    } else if (e > merged[merged.length - 1][1]) {
      merged[merged.length - 1][1] = e;
    }
  }

  let out = "";
  let pos = 0;
  const separator = mode === "input" ? "\n" : "";
  for (const [s, e] of merged) {
    if (s > pos) out += text.slice(pos, s);
    if (separator && out.length > 0 && !out.endsWith("\n")) out += separator;
    pos = e;
  }
  if (pos < text.length) out += text.slice(pos);

  return { text: out, hasUnclosed };
}

export function hasUnclosedThinkingDialect(rawText) {
  return stripThinkingDialects(rawText, { mode: "output" }).hasUnclosed;
}

// ---------------------------------------------------------------------------
// Built-in heavy HTML / MVU / fenced block cleaning
// ---------------------------------------------------------------------------
const ALWAYS_STRIP_HTML_WIDGET_TAGS = new Set(["table", "details", "form", "button", "nav", "aside"]);
const MAX_HTML_BLOCK_RECURSION = 32;

function stripBalancedHeavyHtmlBlocks(input, depth = 0) {
  let text = input;
  const openTagRe = /<(div|table|details|section|article|header|footer|nav|aside|form|button)\b([^>]*)>/gi;
  let result = "";
  let pos = 0;

  while (pos < text.length) {
    openTagRe.lastIndex = pos;
    const match = openTagRe.exec(text);
    if (!match) {
      result += text.slice(pos);
      break;
    }
    const tag = match[1].toLowerCase();
    const attrs = match[2] || "";
    const startIdx = match.index;

    const tokenRe = new RegExp(`<(\\/?)${tag}\\b[^>]*>`, "gi");
    tokenRe.lastIndex = openTagRe.lastIndex;
    let tagDepth = 1;
    let endIdx = -1;
    let tok;
    while ((tok = tokenRe.exec(text)) !== null) {
      if (tok[1] === "/") {
        tagDepth -= 1;
        if (tagDepth === 0) {
          endIdx = tokenRe.lastIndex;
          break;
        }
      } else if (!tok[0].endsWith("/>")) {
        tagDepth += 1;
      }
    }

    if (endIdx === -1) {
      result += text.slice(pos, startIdx);
      pos = openTagRe.lastIndex;
      continue;
    }

    result += text.slice(pos, startIdx);
    if (ALWAYS_STRIP_HTML_WIDGET_TAGS.has(tag)) {
      result += "\n";
      pos = endIdx;
      continue;
    }

    const fullBlock = text.slice(startIdx, endIdx);
    const inner = fullBlock.slice(match[0].length, fullBlock.length - (`</${tag}>`).length);
    // Inner-first recursive stripping: remove embedded tables/HUD widgets before evaluating prose
    const cleanedInner = depth < MAX_HTML_BLOCK_RECURSION
      ? stripBalancedHeavyHtmlBlocks(inner, depth + 1)
      : inner;
    const plainText = cleanedInner.replace(/<[^>]+>/g, "");
    const nonWsLen = plainText.replace(/\s+/g, "").length;
    const hasNarrativeProse =
      /[。！？!?…]/.test(plainText)
      || /[“”「」『』]/.test(plainText)
      || /<p\b/i.test(cleanedInner)
      || nonWsLen >= 48;

    if (hasNarrativeProse) {
      result += `${cleanedInner}\n`;
      pos = endIdx;
      continue;
    }

    const hasWidgetAttrsOrChildren =
      /\b(?:class|style|id|data-[a-z0-9_-]+|onclick|role|aria-)\s*=/i.test(attrs)
      || /<[a-zA-Z][^>]*>/.test(inner);

    if (hasWidgetAttrsOrChildren) {
      result += "\n";
    } else {
      result += `${cleanedInner}\n`;
    }
    pos = endIdx;
  }
  return result;
}

function stripBuiltInNoise(input) {
  let text = input;

  // MVU, status, variable, and injected memory blocks
  text = text.replace(/<UpdateVariable\b[^>]*>[\s\S]*?<\/UpdateVariable>/gi, "\n");
  text = text.replace(/<UpdateVariable\b[^>]*>[\s\S]*$/gi, "\n");
  text = text.replace(/<StatusPlaceHolderImpl\b[^>]*>[\s\S]*?<\/StatusPlaceHolderImpl>/gi, "\n");
  text = text.replace(/<StatusPlaceHolderImpl\b[^>]*\/?>/gi, "\n");
  text = text.replace(/\[mvu_update\][\s\S]*?\[\/mvu_update\]/gi, "\n");
  text = text.replace(/<StatusData\b[^>]*>[\s\S]*?<\/StatusData>/gi, "\n");
  text = text.replace(/<(?:nora_story_memory|memory_summary)\b[^>]*>[\s\S]*?<\/(?:nora_story_memory|memory_summary)>/gi, "\n");

  // Petals v7 / XML unselected action option boxes
  text = text.replace(/<(?:options|choices|actions|next_actions|plot_options)\b[^>]*>[\s\S]*?<\/(?:options|choices|actions|next_actions|plot_options)>/gi, "\n");
  text = text.replace(/<option\b[^>]*>[\s\S]*?<\/option>/gi, "\n");

  // Fenced code / JSON / HTML / CSS / MVU status blocks
  text = text.replace(/```[a-zA-Z0-9_-]*\n[\s\S]*?```/g, "\n");

  // Heavy non-prose HTML elements
  text = text.replace(/<!DOCTYPE[^>]*>/gi, "\n");
  text = text.replace(/<!--[\s\S]*?-->/g, "\n");
  text = text.replace(/<(style|script|svg|iframe|head|template|noscript|canvas)\b[^>]*>[\s\S]*?<\/\1>/gi, "\n");

  // Heavy HTML container blocks
  text = stripBalancedHeavyHtmlBlocks(text);

  // Standalone MVU _.set(...) / JSON stat_data lines
  text = text.replace(/^\s*_\.(?:set|add|assign|unset)\([^)]*\)\s*;?\s*$/gm, "");
  text = text.replace(/^\s*\{\s*"stat_data"\s*:.*\}\s*$/gm, "");

  // Remaining inline HTML tags while keeping prose inside simple formatting tags
  text = text.replace(/<br\s*\/?>/gi, "\n");
  text = text.replace(/<\/(?:p|li|tr|h[1-6])>/gi, "\n");
  text = text.replace(/<\/?(?:p|span|b|strong|i|em|u|s|font|small|big|mark|sub|sup|hr|img|a|ul|ol|li|tr|td|th|thead|tbody|h[1-6]|center|blockquote|pre|code)\b[^>]*>/gi, "");

  return text;
}

// ---------------------------------------------------------------------------
// Stage 4: AI-only trailing unselected action menu trimming
// ---------------------------------------------------------------------------
function stripTrailingMarkdownOptions(text) {
  const trimmedFull = text.trimEnd();
  const lines = trimmedFull.split("\n");
  while (lines.length > 0 && !lines[lines.length - 1].trim()) {
    lines.pop();
  }
  if (lines.length < 2) return text;

  let idx = lines.length - 1;
  let optionCount = 0;
  let maxOptionLen = 0;
  while (idx >= 0) {
    const line = lines[idx].trim();
    if (!line) {
      if (optionCount > 0) {
        idx -= 1;
        continue;
      }
      break;
    }
    if (OPTION_LINE_RE.test(line)) {
      if (line.length > 120) break;
      optionCount += 1;
      if (line.length > maxOptionLen) maxOptionLen = line.length;
      idx -= 1;
      continue;
    }
    break;
  }

  if (optionCount < 2) return text;

  let cutIdx = idx + 1;
  let probe = idx;
  while (probe >= 0 && !lines[probe].trim()) probe -= 1;
  let hasHeader = false;
  let hasDivider = false;
  if (probe >= 0) {
    const probeLine = lines[probe].trim();
    if (probeLine.length <= 48 && OPTION_HEADER_RE.test(probeLine)) {
      hasHeader = true;
      cutIdx = probe;
      probe -= 1;
      while (probe >= 0 && !lines[probe].trim()) probe -= 1;
    }
  }
  if (probe >= 0 && DIVIDER_LINE_RE.test(lines[probe].trim())) {
    hasDivider = true;
    cutIdx = probe;
  }

  if (!hasHeader && !hasDivider) {
    return text;
  }

  const kept = lines.slice(0, cutIdx).join("\n").trim();
  if (hasDivider) {
    // Explicit horizontal divider + option block (e.g. Petals v7)
    if (optionCount > 8) return text;
    return kept.length >= 8 ? kept : text;
  }

  // No horizontal divider: require explicit lead-in header + 2..6 options <= 120 chars
  // strictly inside the trailing 35% of the AI message
  if (optionCount < 2 || optionCount > 6 || maxOptionLen > 120) {
    return text;
  }
  const totalNonWs = trimmedFull.replace(/\s+/g, "").length;
  const keptNonWs = kept.replace(/\s+/g, "").length;
  const removedNonWs = Math.max(0, totalNonWs - keptNonWs);
  if (kept.length < 16 || totalNonWs === 0 || removedNonWs > totalNonWs * 0.35) {
    return text;
  }
  return kept;
}

function finalizeCleanedText(text, maxChars) {
  let out = text
    .replace(STATUS_DELTA_SENTINEL_RE, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (maxChars > 0 && out.length > maxChars) {
    out = `${out.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Stage 3: Zero-blacklist cross-floor repeated custom KV status panel dedup
// ---------------------------------------------------------------------------
function normalizeKvKey(rawKey) {
  return String(rawKey ?? "")
    .replace(/^[-*•·▸▪‣◦\s]+/, "")
    .replace(/^\*{1,2}|\*{1,2}$/g, "")
    .replace(/^[【\[（(]+|[】\]）)]+$/g, "")
    .trim();
}

function parseSingleKv(rawSegment) {
  const cleaned = String(rawSegment ?? "")
    .trim()
    .replace(/^[-*•·▸▪‣◦]\s*/, "");
  if (!cleaned) return null;

  // Pattern A: Key : Value / Key：Value / Key = Value
  const colonMatch = cleaned.match(/^(?:\*{0,2})([^:：=，。！？、\n]{1,20})(?:\*{0,2})\s*[:：=]\s*(.+)$/);
  if (colonMatch) {
    const key = normalizeKvKey(colonMatch[1]);
    const value = colonMatch[2].trim();
    if (!key || !value) return null;
    if (DIALOGUE_QUOTE_RE.test(key) || DIALOGUE_QUOTE_RE.test(value)) return null;
    if (NARRATIVE_SENTENCE_PUNCT_RE.test(value)) return null;
    return { key, value, sep: cleaned.includes("：") ? "：" : ": " };
  }

  // Pattern B: 【Key】Value or [Key] Value
  const bracketMatch = cleaned.match(/^[【\[]([^】\]\n]{1,18})[】\]]\s*(.+)$/);
  if (bracketMatch) {
    const key = normalizeKvKey(bracketMatch[1]);
    const value = bracketMatch[2].trim();
    if (!key || !value) return null;
    if (DIALOGUE_QUOTE_RE.test(key) || DIALOGUE_QUOTE_RE.test(value)) return null;
    if (value.length > 40 && NARRATIVE_SENTENCE_PUNCT_RE.test(value)) return null;
    return { key, value, sep: "：" };
  }

  // Pattern C: Compact metric/bar line e.g. `HP 100/100`, `灵力 ▓▓▓░░ 60%`, `好感度 +5`
  const metricMatch = cleaned.match(/^([^\s:：=，。！？、]{1,16})\s+([+-]?\d+(?:\.\d+)?(?:\s*[/／]\s*\d+(?:\.\d+)?|%|点|级|层)?|[▓█■▪●○░▒]{3,}.*)$/);
  if (metricMatch) {
    const key = normalizeKvKey(metricMatch[1]);
    const value = metricMatch[2].trim();
    if (!key || !value) return null;
    if (DIALOGUE_QUOTE_RE.test(key) || DIALOGUE_QUOTE_RE.test(value)) return null;
    return { key, value, sep: "：" };
  }

  return null;
}

function parseLineAsKvOrMultiKv(rawLine) {
  const line = rawLine.trim();
  if (!line) return null;
  if (/[|｜]/.test(line)) {
    const parts = line.split(/[|｜]/).map((s) => s.trim()).filter(Boolean);
    if (parts.length >= 2) {
      const parsed = parts.map((p) => parseSingleKv(p));
      const kvCount = parsed.filter(Boolean).length;
      if (kvCount >= 2 && kvCount / parts.length >= 0.6) {
        return { kind: "multi_kv", pairs: parsed.filter(Boolean) };
      }
    }
  }
  const single = parseSingleKv(line);
  if (single) return { kind: "kv", pair: single };
  return null;
}

function isStatusSectionHeader(line) {
  const t = line.trim();
  if (!t || t.length > 28) return false;
  return /^(?:#{1,4}\s*)?(?:【[^】]{1,20}】|\[[^\]]{1,20}\]|\*\*[^*]{1,20}\*\*)\s*[:：]?$/.test(t);
}

function classifyStatusBlockLines(innerText) {
  const rawLines = String(innerText ?? "").split("\n");
  const items = [];
  for (const raw of rawLines) {
    const trimmed = raw.trim();
    if (!trimmed || PURE_DECOR_LINE_RE.test(trimmed) || DIVIDER_LINE_RE.test(trimmed)) continue;
    if (trimmed.length <= 48 && OPTION_HEADER_RE.test(trimmed)) {
      items.push({ kind: "option_header", raw: trimmed });
      continue;
    }
    if (trimmed.length <= 120 && OPTION_LINE_RE.test(trimmed)) {
      items.push({ kind: "option_line", raw: trimmed });
      continue;
    }
    const kv = parseLineAsKvOrMultiKv(trimmed);
    if (kv) {
      items.push({ ...kv, raw: trimmed });
      continue;
    }
    if (isStatusSectionHeader(trimmed)) {
      items.push({ kind: "section_header", raw: trimmed });
      continue;
    }
    items.push({ kind: "other", raw: trimmed });
  }
  return items;
}

function computeStatusBlockDensity(innerText) {
  const items = classifyStatusBlockLines(innerText);
  if (items.length === 0) return 0;
  let kvLike = 0;
  let statusLike = 0;
  for (const item of items) {
    if (item.kind === "kv" || item.kind === "multi_kv") {
      kvLike += 1;
      statusLike += 1;
    } else if (
      item.kind === "option_header"
      || item.kind === "option_line"
      || item.kind === "section_header"
    ) {
      statusLike += 1;
    }
  }
  if (kvLike === 0) return 0;
  return statusLike / items.length;
}

function stripNestedCustomClosedTags(text) {
  const tagRe = new RegExp(CUSTOM_CLOSED_TAG_RE.source, CUSTOM_CLOSED_TAG_RE.flags);
  return String(text ?? "")
    .replace(STATUS_DELTA_BLOCK_RE, "\n")
    .replace(tagRe, (fullMatch, rawTag) => {
      const tagKey = String(rawTag).toLowerCase();
      if (STANDARD_HTML_TAGS.has(tagKey)) return fullMatch;
      return "\n";
    });
}

function collectCustomTagBlocksRecursive(text, out, depth = 0) {
  if (depth > MAX_CUSTOM_TAG_RECURSION) return;
  const tagRe = new RegExp(CUSTOM_CLOSED_TAG_RE.source, CUSTOM_CLOSED_TAG_RE.flags);
  let match;
  while ((match = tagRe.exec(text)) !== null) {
    const rawTag = match[1];
    const tagKey = rawTag.toLowerCase();
    const inner = match[2];
    if (STANDARD_HTML_TAGS.has(tagKey)) {
      collectCustomTagBlocksRecursive(inner, out, depth + 1);
      continue;
    }
    collectCustomTagBlocksRecursive(inner, out, depth + 1);
    const directText = stripNestedCustomClosedTags(inner);
    if (directText.trim()) {
      out.push({ tagKey, rawTag, inner: directText });
    }
  }
}

function deduplicateStatusBlockContent(innerText, tracker) {
  const items = classifyStatusBlockLines(innerText);
  if (items.length === 0) return "";

  // Determine which lines belong to candidate action option groups (strip them)
  const optionCount = items.filter((it) => it.kind === "option_line").length;
  const stripOptions = optionCount >= 2 || items.some((it) => it.kind === "option_header");

  const keptLines = [];
  let pendingHeader = null;

  for (const item of items) {
    if (stripOptions && (item.kind === "option_header" || item.kind === "option_line")) {
      pendingHeader = null;
      continue;
    }
    if (item.kind === "section_header") {
      pendingHeader = item.raw;
      continue;
    }
    if (item.kind === "kv") {
      const { key, value, sep } = item.pair;
      if (tracker.kv.has(key) && tracker.kv.get(key) === value) {
        continue;
      }
      tracker.kv.set(key, value);
      if (pendingHeader && !tracker.headers.has(pendingHeader)) {
        tracker.headers.add(pendingHeader);
        keptLines.push(pendingHeader);
      }
      pendingHeader = null;
      keptLines.push(`${key}${sep}${value}`);
      continue;
    }
    if (item.kind === "multi_kv") {
      const changedParts = [];
      for (const { key, value, sep } of item.pairs) {
        if (tracker.kv.has(key) && tracker.kv.get(key) === value) continue;
        tracker.kv.set(key, value);
        changedParts.push(`${key}${sep}${value}`);
      }
      if (changedParts.length > 0) {
        if (pendingHeader && !tracker.headers.has(pendingHeader)) {
          tracker.headers.add(pendingHeader);
          keptLines.push(pendingHeader);
        }
        pendingHeader = null;
        keptLines.push(changedParts.join(" | "));
      }
      continue;
    }
    // Non-KV prose line inside status panel: deduplicate exact repeated static lines
    if (tracker.otherLines.has(item.raw)) {
      continue;
    }
    tracker.otherLines.add(item.raw);
    if (pendingHeader && !tracker.headers.has(pendingHeader)) {
      tracker.headers.add(pendingHeader);
      keptLines.push(pendingHeader);
    }
    pendingHeader = null;
    keptLines.push(item.raw);
  }

  return keptLines.join("\n");
}

function replaceConfirmedStatusBlocksRecursive(text, confirmedTags, trackers, depth = 0) {
  if (depth > MAX_CUSTOM_TAG_RECURSION) return text;
  const tagRe = new RegExp(CUSTOM_CLOSED_TAG_RE.source, CUSTOM_CLOSED_TAG_RE.flags);
  return text.replace(tagRe, (fullMatch, rawTag, inner) => {
    const tagKey = String(rawTag).toLowerCase();
    const nextInner = replaceConfirmedStatusBlocksRecursive(inner, confirmedTags, trackers, depth + 1);
    if (STANDARD_HTML_TAGS.has(tagKey) || !confirmedTags.has(tagKey)) {
      return nextInner === inner ? fullMatch : `<${rawTag}>${nextInner}</${rawTag}>`;
    }
    // Guard against an unexpected prose-heavy occurrence of the same tag
    if (computeStatusBlockDensity(nextInner) < 0.4) {
      return nextInner === inner ? fullMatch : `<${rawTag}>${nextInner}</${rawTag}>`;
    }
    let tracker = trackers.get(tagKey);
    if (!tracker) {
      tracker = { kv: new Map(), headers: new Set(), otherLines: new Set() };
      trackers.set(tagKey, tracker);
    }
    const delta = deduplicateStatusBlockContent(nextInner, tracker);
    return delta ? `\n${STATUS_DELTA_START}${delta}${STATUS_DELTA_END}\n` : "\n";
  });
}

function stripTrailingOptionsPreservingStatusDeltas(text) {
  const raw = String(text ?? "");
  const trailingDeltaMatch = raw.match(/((?:\s*\u2062[\s\S]*?\u2063\s*)+)$/);
  if (!trailingDeltaMatch) {
    return stripTrailingMarkdownOptions(raw);
  }
  const suffix = trailingDeltaMatch[1];
  const head = raw.slice(0, raw.length - suffix.length);
  const cleanedHead = stripTrailingMarkdownOptions(head);
  return cleanedHead === head ? raw : `${cleanedHead}${suffix}`;
}

function unwrapNarrativeCustomContainers(text, { isUser = false } = {}, meta = null) {
  const src = String(text ?? "");
  if (!src) return "";
  const totalNonWs = meta?.totalNonWs ?? src.replace(/[\u2062\u2063\s]+/g, "").length;
  const allowStart = meta?.allowStart ?? true;
  const depth = meta?.depth ?? 0;
  if (depth > MAX_CUSTOM_TAG_RECURSION || totalNonWs === 0) return src;

  const tagRe = new RegExp(CUSTOM_CLOSED_TAG_RE.source, CUSTOM_CLOSED_TAG_RE.flags);
  return src.replace(tagRe, (fullMatch, rawTag, inner, offset) => {
    const tagKey = String(rawTag).toLowerCase();
    if (STANDARD_HTML_TAGS.has(tagKey)) {
      return fullMatch;
    }

    let processedInner = inner;
    if (!isUser) {
      processedInner = stripTrailingOptionsPreservingStatusDeltas(processedInner);
    }

    const directText = stripNestedCustomClosedTags(processedInner);
    const isZeroStatusDensity = computeStatusBlockDensity(directText) === 0;
    const hasNarrativePunct = NARRATIVE_CONTAINER_PUNCT_RE.test(directText);
    const fullMatchNonWs = fullMatch.replace(/[\u2062\u2063\s]+/g, "").length;
    const atMessageStart = allowStart && src.slice(0, offset).trim().length === 0;
    const coversHalf = fullMatchNonWs >= totalNonWs * 0.5;

    if (isZeroStatusDensity && hasNarrativePunct && (coversHalf || atMessageStart)) {
      const nextInner = unwrapNarrativeCustomContainers(
        processedInner,
        { isUser },
        { totalNonWs, allowStart: false, depth: depth + 1 },
      );
      return `\n${nextInner}\n`;
    }

    if (processedInner !== inner) {
      return `<${rawTag}>${processedInner}</${rawTag}>`;
    }
    return fullMatch;
  });
}

function preCleanFloorBeforeChapterStage(rawText, { promptOnlyRegexScripts = null, isUser = false } = {}) {
  if (typeof rawText !== "string" || !rawText.trim()) return "";
  let text = stripStage0MediaAndControls(rawText);
  if (text.length > MAX_REGEX_INPUT_CHARS) {
    text = text.slice(0, MAX_REGEX_INPUT_CHARS);
  }
  if (Array.isArray(promptOnlyRegexScripts) && promptOnlyRegexScripts.length > 0) {
    text = applySafePromptOnlyRegexes(text, promptOnlyRegexScripts, { isUser });
  }
  text = stripThinkingDialects(text, { mode: "input" }).text;
  text = stripBuiltInNoise(text);
  return text;
}

/**
 * Cleans a single message (Stages 0, 1, 2, built-in noise, and Stage 4 for AI).
 */
export function cleanMessageText(
  rawText,
  {
    maxChars = DEFAULT_MAX_CLEANED_CHARS,
    promptOnlyRegexScripts = null,
    isUser = false,
  } = {},
) {
  if (typeof rawText !== "string" || !rawText.trim()) return "";
  let text = preCleanFloorBeforeChapterStage(rawText, { promptOnlyRegexScripts, isUser });
  // Pure-structure narrative container unwrapping while keeping 100% of inner prose
  text = unwrapNarrativeCustomContainers(text, { isUser });
  if (!isUser) {
    text = stripTrailingMarkdownOptions(text);
  }
  return finalizeCleanedText(text, maxChars);
}

/**
 * Cleans a single floor object and prefixes with speaker name.
 */
export function cleanFloorForSummary(floor, options = {}) {
  if (!floor || typeof floor !== "object") return "";
  if (floor.is_system) return "";
  const isUser = Boolean(floor.is_user ?? floor.isUser);
  const cleaned = cleanMessageText(typeof floor.mes === "string" ? floor.mes : "", {
    ...options,
    isUser,
  });
  if (!cleaned) return "";
  const speaker = typeof floor.name === "string" && floor.name.trim()
    ? floor.name.trim()
    : (isUser ? "玩家" : "角色");
  return `${speaker}：${cleaned}`;
}

/**
 * Chapter-level zero-blacklist denoising pipeline (Stages 0 -> 1 -> 2 -> 3 -> 4).
 * Accepts an array of floor objects (`{ floor?, is_user?, is_system?, name?, mes? }`)
 * and returns cleaned `Array<{ floor, isUser, speaker, text }>`.
 */
export function cleanChapterFloorsForSummary(
  floors,
  {
    maxChars = DEFAULT_MAX_CLEANED_CHARS,
    promptOnlyRegexScripts = null,
  } = {},
) {
  if (!Array.isArray(floors) || floors.length === 0) return [];

  // Pass 1: Stages 0, 1, 2 + built-in noise stripping on each non-system floor
  const prepared = [];
  for (let idx = 0; idx < floors.length; idx += 1) {
    const f = floors[idx];
    if (!f || typeof f !== "object" || f.is_system || f.isSystem) continue;
    const isUser = Boolean(f.is_user ?? f.isUser);
    const rawMes = typeof f.mes === "string" ? f.mes : (typeof f.text === "string" ? f.text : "");
    const preText = preCleanFloorBeforeChapterStage(rawMes, { promptOnlyRegexScripts, isUser });
    const floorNum = Number.isInteger(f.floor) ? f.floor : idx;
    const speaker = typeof f.name === "string" && f.name.trim()
      ? f.name.trim()
      : (typeof f.speaker === "string" && f.speaker.trim()
        ? f.speaker.trim()
        : (isUser ? "玩家" : "角色"));
    prepared.push({ floor: floorNum, isUser, speaker, text: preText });
  }

  // Pass 2 (Stage 3): Scan custom closed tags across AI floors only (zero tag blacklist)
  const aiItems = prepared.filter((item) => !item.isUser);
  const aiFloorCount = aiItems.length;
  const tagStats = new Map(); // tagKey -> { floors: Set<number>, densities: number[] }

  for (let i = 0; i < aiItems.length; i += 1) {
    const blocks = [];
    collectCustomTagBlocksRecursive(aiItems[i].text, blocks);
    for (const blk of blocks) {
      let stat = tagStats.get(blk.tagKey);
      if (!stat) {
        stat = { floors: new Set(), densities: [] };
        tagStats.set(blk.tagKey, stat);
      }
      stat.floors.add(i);
      stat.densities.push(computeStatusBlockDensity(blk.inner));
    }
  }

  const confirmedStatusTags = new Set();
  if (aiFloorCount >= 2) {
    for (const [tagKey, stat] of tagStats.entries()) {
      const floorCount = stat.floors.size;
      if (floorCount < 2) continue;
      if (floorCount < 3 && floorCount / aiFloorCount < 0.5) continue;
      const meanDensity = stat.densities.reduce((sum, d) => sum + d, 0) / stat.densities.length;
      if (meanDensity >= 0.55) {
        confirmedStatusTags.add(tagKey);
      }
    }
  }

  // Pass 3: Apply Stage 3 incremental KV dedup, pure-structure narrative unwrapping, Stage 4 (AI only), and finalize
  const trackers = new Map();
  const results = [];
  for (const item of prepared) {
    let text = item.text;
    if (!item.isUser && confirmedStatusTags.size > 0) {
      text = replaceConfirmedStatusBlocksRecursive(text, confirmedStatusTags, trackers);
    }
    text = unwrapNarrativeCustomContainers(text, { isUser: item.isUser });
    if (!item.isUser) {
      text = stripTrailingOptionsPreservingStatusDeltas(text);
    }
    text = text.replace(STATUS_DELTA_SENTINEL_RE, "");
    const finalText = finalizeCleanedText(text, maxChars);
    if (!finalText) continue;
    results.push({
      floor: item.floor,
      isUser: item.isUser,
      speaker: item.speaker,
      text: finalText,
    });
  }

  return results;
}
