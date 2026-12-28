import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import zlib from "node:zlib";
import { NoraRequestError } from "../errors.js";
import type { NoraHttpClient } from "../http.js";
import { assertSafeRelativeSegment, resolveInsideRoot } from "./path-guard.js";
import {
  asStringArray,
  assertNoSensitiveFields,
  classifyCardProfile,
  isRecord,
  isSensitiveKeyName,
  normalizeWorldbookCharacterFilter,
} from "./st-helpers.js";

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
export const NORA_PLACEHOLDER_AVATAR_KEYWORD = "nora_placeholder_avatar";
export const NORA_PLACEHOLDER_AVATAR_VALUE = "1";
const DEFAULT_WI_DEPTH = 4;
const DEFAULT_WI_WEIGHT = 100;
const STATUS_BAR_MAX_FIELDS = 8;
const STATUS_BAR_MAX_LABEL_CHARS = 32;
const STATUS_BAR_MAX_VALUE_CHARS = 160;
const STATUS_BAR_MAX_TITLE_CHARS = 48;
const STATUS_BAR_MAX_HINT_CHARS = 120;
const STATUS_BAR_MAX_REPLACE_CHARS = 1899;

const GENERIC_STOPWORD_TRIGGERS = new Set(["的", "了", "是", "在", "有"]);

const UNSAFE_REGEX_REPLACE_PATTERN =
  /<\s*\/?\s*script\b|javascript\s*:|on(?:error|load|click|mouseover|mouseout|focus|blur|input|change|submit|animationstart|transitionend)\s*=|<\s*iframe\b|\b(?:localStorage|sessionStorage|document\.cookie)\b|\beval\s*\(|\bFunction\s*\(/i;

const UNSAFE_STATUS_BAR_HTML_PATTERN =
  /<\s*\/?\s*script\b|javascript\s*:|https?:\/\/|(?<!:)\/\/|\b(?:localStorage|sessionStorage|document\.cookie)\b/i;

export type StatusBarTheme = "warm-tavern" | "minimal-dark" | "glass-light";

export interface StatusBarFieldInput {
  label: string;
  initialValue: string;
  hint?: string;
}

export interface StatusBarConfig {
  title?: string;
  fields: StatusBarFieldInput[];
  theme?: StatusBarTheme;
  hideHistoryFromDepth?: number;
}

export interface AuthoredWorldbookEntryInput {
  id?: number;
  uid?: number;
  keys?: string[];
  key?: string[];
  secondaryKeys?: string[];
  secondary_keys?: string[];
  keysecondary?: string[];
  comment?: string;
  title?: string;
  name?: string;
  content: string;
  constant?: boolean;
  selective?: boolean;
  selectiveLogic?: number;
  insertionOrder?: number;
  insertion_order?: number;
  order?: number;
  position?: "before_char" | "after_char" | number;
  enabled?: boolean;
  disable?: boolean;
  depth?: number;
  role?: number;
  probability?: number;
  useProbability?: boolean;
  preventRecursion?: boolean;
  excludeRecursion?: boolean;
  delayUntilRecursion?: boolean;
  sticky?: number | null;
  cooldown?: number | null;
  delay?: number | null;
  group?: string;
  groupOverride?: boolean;
  groupWeight?: number;
  ignoreBudget?: boolean;
  caseSensitive?: boolean | null;
  matchWholeWords?: boolean | null;
  triggers?: string[];
  extensions?: Record<string, unknown>;
}

export interface AuthoredWorldbookInput {
  name?: string;
  entries: AuthoredWorldbookEntryInput[];
}

export interface AuthoredRegexScriptInput {
  id?: string;
  scriptName: string;
  findRegex: string;
  replaceString: string;
  trimStrings?: string[];
  placement?: number[];
  disabled?: boolean;
  markdownOnly?: boolean;
  promptOnly?: boolean;
  runOnEdit?: boolean;
  substituteRegex?: 0 | 1 | 2;
  minDepth?: number | null;
  maxDepth?: number | null;
}

export interface AuthoredUserPersonaInput {
  name: string;
  description?: string;
}

export interface CreateAuthoredCardRequest {
  name: string;
  description: string;
  firstMes: string;
  personality?: string;
  scenario?: string;
  mesExample?: string;
  alternateGreetings?: string[];
  systemPrompt?: string;
  postHistoryInstructions?: string;
  creatorNotes?: string;
  creator?: string;
  characterVersion?: string;
  tags?: string[];
  depthPrompt?: {
    prompt: string;
    depth?: number;
    role?: "system" | "user" | "assistant";
  };
  avatarFilePath?: string;
  worldbook?: AuthoredWorldbookInput;
  statusBar?: StatusBarConfig;
  regexScripts?: AuthoredRegexScriptInput[];
  userPersona?: AuthoredUserPersonaInput;
  confirm?: boolean;
}

export interface NormalizedRegexScript {
  id: string;
  scriptName: string;
  findRegex: string;
  replaceString: string;
  trimStrings: string[];
  placement: number[];
  disabled: boolean;
  markdownOnly: boolean;
  promptOnly: boolean;
  runOnEdit: boolean;
  substituteRegex: 0 | 1 | 2;
  minDepth: number | null;
  maxDepth: number | null;
}

export interface CompiledStatusBar {
  title: string;
  theme: StatusBarTheme;
  hideHistoryFromDepth: number;
  initialBlock: string;
  depthPromptContract: string;
  regexScripts: NormalizedRegexScript[];
}

export interface PreparedAuthoredCard {
  name: string;
  worldbookName: string | null;
  worldbookEntryCount: number;
  regexScripts: NormalizedRegexScript[];
  statusBarEnabled: boolean;
  userPersona: { name: string; description: string } | null;
  cardV2: Record<string, unknown>;
}

export interface ConvertedWorldInfoBook {
  entries: Record<string, Record<string, unknown>>;
  originalData: Record<string, unknown>;
}

interface ThemePalette {
  bg: string;
  border: string;
  text: string;
  title: string;
  label: string;
  divider: string;
}

const STATUS_BAR_THEMES: Record<StatusBarTheme, ThemePalette> = {
  "warm-tavern": {
    bg: "#1c1613",
    border: "#6e5034",
    text: "#f3e9dc",
    title: "#d9a05b",
    label: "#c4a882",
    divider: "#342821",
  },
  "minimal-dark": {
    bg: "#14161a",
    border: "#2d333b",
    text: "#e6edf3",
    title: "#79c0ff",
    label: "#8b949e",
    divider: "#262c34",
  },
  "glass-light": {
    bg: "#f7f5f0",
    border: "#d8d1c5",
    text: "#24201c",
    title: "#8c5319",
    label: "#6b6258",
    divider: "#e5dfd4",
  },
};

function validationError(message: string): NoraRequestError {
  return new NoraRequestError(message, "NORA_CARD_VALIDATION_FAILED");
}

function escapeHtml(raw: string): string {
  return String(raw)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
    .replace(/\$/g, "&#36;");
}

function escapeRegExpForSlash(raw: string): string {
  return String(raw).replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
}

function crc32(buffer: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) {
    c ^= buffer[i];
    for (let k = 0; k < 8; k += 1) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function encodePngChunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, "latin1");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodePngTextChunk(keyword: string, text: string): Buffer {
  const payload = Buffer.concat([
    Buffer.from(keyword, "latin1"),
    Buffer.from([0]),
    Buffer.from(text, "latin1"),
  ]);
  return encodePngChunk("tEXt", payload);
}

function decodePngChunkKeyword(type: string, data: Buffer): string | null {
  if (type !== "tEXt" && type !== "zTXt" && type !== "iTXt") return null;
  const sep = data.indexOf(0);
  if (sep < 0) return null;
  return data.subarray(0, sep).toString("latin1");
}

/**
 * Inspect image magic bytes for PNG / JPEG / GIF / WebP.
 */
export function hasValidImageMagic(buffer: Buffer): { valid: boolean; isPng: boolean } {
  if (buffer.length < 12) return { valid: false, isPng: false };
  if (buffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
    return { valid: true, isPng: true };
  }
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { valid: true, isPng: false };
  }
  if (buffer[0] === 0x47 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x38) {
    return { valid: true, isPng: false };
  }
  if (
    buffer[0] === 0x52 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x46
    && buffer[8] === 0x57 && buffer[9] === 0x45 && buffer[10] === 0x42 && buffer[11] === 0x50
  ) {
    return { valid: true, isPng: false };
  }
  return { valid: false, isPng: false };
}

/**
 * Deterministically generate a clean warm-dark portrait PNG cover using only Node stdlib (`node:zlib` + CRC32).
 */
export function generateDefaultCoverPng(seedText = "Nora"): Buffer {
  const width = 256;
  const height = 384;
  const hash = crypto.createHash("sha256").update(seedText || "Nora").digest();
  const accentR = 165 + (hash[0] % 55);
  const accentG = 115 + (hash[1] % 55);
  const accentB = 75 + (hash[2] % 50);

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // truecolor RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const rowStride = 1 + width * 3;
  const raw = Buffer.alloc(rowStride * height);
  const cx = width / 2;
  const cy = height * 0.44;

  for (let y = 0; y < height; y += 1) {
    const rowOffset = y * rowStride;
    raw[rowOffset] = 0; // filter type None
    const ny = y / (height - 1);
    for (let x = 0; x < width; x += 1) {
      const idx = rowOffset + 1 + x * 3;
      const borderDist = Math.min(x, y, width - 1 - x, height - 1 - y);
      const dx = (x - cx) / 96;
      const dy = (y - cy) / 96;
      const dist = Math.sqrt(dx * dx + dy * dy);
      const glow = Math.max(0, 1 - dist);

      let r = Math.round(28 + (1 - ny) * 18 + glow * (accentR - 46) * 0.52);
      let g = Math.round(22 + (1 - ny) * 14 + glow * (accentG - 36) * 0.52);
      let b = Math.round(20 + (1 - ny) * 12 + glow * (accentB - 32) * 0.52);

      // Subtle warm frame inlay
      if (borderDist >= 10 && borderDist <= 11) {
        r = Math.round(accentR * 0.72);
        g = Math.round(accentG * 0.72);
        b = Math.round(accentB * 0.72);
      } else if (Math.abs(dist - 0.52) < 0.025) {
        r = accentR;
        g = accentG;
        b = accentB;
      }

      raw[idx] = Math.max(0, Math.min(255, r));
      raw[idx + 1] = Math.max(0, Math.min(255, g));
      raw[idx + 2] = Math.max(0, Math.min(255, b));
    }
  }

  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    PNG_SIGNATURE,
    encodePngChunk("IHDR", ihdr),
    encodePngChunk("IDAT", idat),
    encodePngTextChunk(NORA_PLACEHOLDER_AVATAR_KEYWORD, NORA_PLACEHOLDER_AVATAR_VALUE),
    encodePngChunk("IEND", Buffer.alloc(0)),
  ]);
}

/**
 * Inspect whether a PNG buffer carries Nora's read-only placeholder avatar marker
 * (`tEXt` chunk `nora_placeholder_avatar="1"`). Never throws on non-PNG or malformed input.
 */
export function hasPlaceholderAvatarMarker(buffer: Buffer): boolean {
  if (!Buffer.isBuffer(buffer) || buffer.length < 24) return false;
  if (!buffer.subarray(0, 8).equals(PNG_SIGNATURE)) return false;

  let offset = 8;
  while (offset + 12 <= buffer.length) {
    const len = buffer.readUInt32BE(offset);
    const type = buffer.subarray(offset + 4, offset + 8).toString("latin1");
    const dataStart = offset + 8;
    const dataEnd = dataStart + len;
    if (dataEnd + 4 > buffer.length) return false;

    if (type === "tEXt") {
      const data = buffer.subarray(dataStart, dataEnd);
      const sep = data.indexOf(0);
      if (sep > 0) {
        const keyword = data.subarray(0, sep).toString("latin1");
        const value = data.subarray(sep + 1).toString("latin1");
        if (keyword === NORA_PLACEHOLDER_AVATAR_KEYWORD && value === NORA_PLACEHOLDER_AVATAR_VALUE) {
          return true;
        }
      }
    }
    if (type === "IEND") break;
    offset = dataEnd + 4;
  }
  return false;
}

/**
 * Non-destructively append Nora's read-only `nora_placeholder_avatar="1"` `tEXt` chunk
 * right before `IEND` in a valid PNG buffer (preserving all existing pixel/chara/ccv3 chunks).
 */
export function stampPlaceholderAvatarChunk(pngBytes: Buffer): Buffer {
  if (hasPlaceholderAvatarMarker(pngBytes)) return pngBytes;
  if (!Buffer.isBuffer(pngBytes) || pngBytes.length < 24 || !pngBytes.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw validationError("Cannot stamp placeholder avatar marker onto non-PNG data.");
  }
  const keptChunks: Buffer[] = [];
  let sawIhdr = false;
  let sawIend = false;
  let offset = 8;
  while (offset < pngBytes.length) {
    if (offset + 12 > pngBytes.length) {
      throw validationError("Corrupt PNG chunk table while stamping placeholder avatar marker.");
    }
    const len = pngBytes.readUInt32BE(offset);
    const type = pngBytes.subarray(offset + 4, offset + 8).toString("latin1");
    const dataStart = offset + 8;
    const dataEnd = dataStart + len;
    if (dataEnd + 4 > pngBytes.length) {
      throw validationError(`Corrupt PNG chunk length for ${type}.`);
    }
    if (type === "IHDR") sawIhdr = true;
    if (type === "IEND") {
      sawIend = true;
      break;
    }
    keptChunks.push(pngBytes.subarray(offset, dataEnd + 4));
    offset = dataEnd + 4;
  }
  if (!sawIhdr || !sawIend) {
    throw validationError("PNG avatar is missing IHDR or IEND chunk.");
  }
  return Buffer.concat([
    PNG_SIGNATURE,
    ...keptChunks,
    encodePngTextChunk(NORA_PLACEHOLDER_AVATAR_KEYWORD, NORA_PLACEHOLDER_AVATAR_VALUE),
    encodePngChunk("IEND", Buffer.alloc(0)),
  ]);
}

/**
 * Embed dual `chara` (V2) and `ccv3` (V3) `tEXt` chunks into a valid PNG buffer (default cover or validated custom PNG).
 * Strips any prior `chara`/`ccv3` text chunks and validates chunk CRCs when reusing an existing PNG.
 */
export function buildAuthoredCardPng(
  cardV2: Record<string, unknown>,
  basePngBytes?: Buffer,
): Buffer {
  const sourcePng = basePngBytes ?? generateDefaultCoverPng(String(cardV2.name || "Nora"));
  if (sourcePng.length < 8 || !sourcePng.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw validationError("Base avatar image is not a valid PNG.");
  }

  const keptChunks: Buffer[] = [];
  let sawIhdr = false;
  let sawIend = false;
  let offset = 8;

  while (offset < sourcePng.length) {
    if (offset + 12 > sourcePng.length) {
      throw validationError("Corrupt PNG chunk table in avatar image.");
    }
    const len = sourcePng.readUInt32BE(offset);
    const type = sourcePng.subarray(offset + 4, offset + 8).toString("latin1");
    const dataStart = offset + 8;
    const dataEnd = dataStart + len;
    if (dataEnd + 4 > sourcePng.length) {
      throw validationError(`Corrupt PNG chunk length for ${type}.`);
    }
    const data = sourcePng.subarray(dataStart, dataEnd);
    const expectedCrc = sourcePng.readUInt32BE(dataEnd);
    const actualCrc = crc32(Buffer.concat([Buffer.from(type, "latin1"), data]));
    if (expectedCrc !== actualCrc) {
      throw validationError(`Invalid PNG CRC in chunk ${type}.`);
    }

    if (type === "IHDR") sawIhdr = true;
    if (type === "IEND") {
      sawIend = true;
      break;
    }

    const keyword = decodePngChunkKeyword(type, data);
    if (!keyword || (keyword.toLowerCase() !== "chara" && keyword.toLowerCase() !== "ccv3")) {
      keptChunks.push(sourcePng.subarray(offset, dataEnd + 4));
    }
    offset = dataEnd + 4;
  }

  if (!sawIhdr || !sawIend) {
    throw validationError("PNG avatar is missing IHDR or IEND chunk.");
  }

  const v2Payload: Record<string, unknown> = {
    ...structuredClone(cardV2),
    spec: "chara_card_v2",
    spec_version: "2.0",
  };
  const v3Payload: Record<string, unknown> = {
    ...structuredClone(cardV2),
    spec: "chara_card_v3",
    spec_version: "3.0",
  };

  const charaB64 = Buffer.from(JSON.stringify(v2Payload), "utf8").toString("base64");
  const ccv3B64 = Buffer.from(JSON.stringify(v3Payload), "utf8").toString("base64");

  return Buffer.concat([
    PNG_SIGNATURE,
    ...keptChunks,
    encodePngTextChunk("chara", charaB64),
    encodePngTextChunk("ccv3", ccv3B64),
    encodePngChunk("IEND", Buffer.alloc(0)),
  ]);
}

/**
 * Sanitize a candidate worldbook name into a safe single filename segment.
 */
export function sanitizeWorldbookName(raw: unknown, fallback = "Character Lorebook"): string {
  const clean = (value: unknown): string => String(value ?? "")
    .replace(/[\0\r\n\t/\\]+/g, " ")
    .replace(/\.\.+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);

  let candidate = clean(raw);
  if (!candidate || candidate === "." || candidate === ".." || ["__proto__", "constructor", "prototype"].includes(candidate)) {
    candidate = clean(fallback) || "Character Lorebook";
  }
  return assertSafeRelativeSegment(candidate, "worldbook name");
}

/**
 * Build a safe filename slug for `<uploadRoot>/authored/<slug>.png`.
 */
export function buildAuthoredSlug(name: string): string {
  const cleaned = String(name || "")
    .trim()
    .replace(/[\0\r\n\t/\\:*?"<>|]+/g, "-")
    .replace(/\.\.+/g, "-")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[.-]+|[.-]+$/g, "")
    .slice(0, 80);
  const candidate = cleaned || "authored-card";
  return assertSafeRelativeSegment(candidate, "authored card slug");
}

/**
 * Upstream SillyTavern 1.20.1 `public/scripts/world-info.js` `convertCharacterBook` 1:1 port.
 */
export function convertCharacterBookToWorldInfo(characterBook: unknown): ConvertedWorldInfoBook | null {
  if (!isRecord(characterBook)) return null;
  const rawEntries = Array.isArray(characterBook.entries)
    ? characterBook.entries
    : isRecord(characterBook.entries)
      ? Object.values(characterBook.entries)
      : [];
  const validEntries = rawEntries.filter(isRecord);
  if (validEntries.length === 0) return null;

  const originalData = structuredClone(characterBook);
  const entries: Record<string, Record<string, unknown>> = {};

  validEntries.forEach((entry, index) => {
    const ext = isRecord(entry.extensions) ? entry.extensions : {};
    const rawId = entry.id !== undefined ? entry.id : (entry.uid !== undefined ? entry.uid : index);
    const idKey = String(rawId);
    const uid = typeof rawId === "number" && Number.isFinite(rawId)
      ? rawId
      : (Number.isInteger(Number(rawId)) ? Number(rawId) : index);

    const keys = Array.isArray(entry.keys)
      ? asStringArray(entry.keys)
      : (Array.isArray(entry.key) ? asStringArray(entry.key) : []);
    const secondaryKeys = Array.isArray(entry.secondary_keys)
      ? asStringArray(entry.secondary_keys)
      : (Array.isArray(entry.keysecondary) ? asStringArray(entry.keysecondary) : []);
    const comment = typeof entry.comment === "string"
      ? entry.comment
      : (typeof entry.title === "string"
        ? entry.title
        : (typeof entry.name === "string" ? entry.name : ""));
    const content = typeof entry.content === "string" ? entry.content : "";

    const order = typeof entry.insertion_order === "number" && Number.isFinite(entry.insertion_order)
      ? entry.insertion_order
      : (typeof entry.order === "number" && Number.isFinite(entry.order) ? entry.order : 100);

    // Match ST 1.20.1: entry.extensions?.position ?? (entry.position === 'before_char' ? 0 : 1)
    let position: number;
    if (typeof ext.position === "number" && Number.isFinite(ext.position)) {
      position = ext.position;
    } else if (typeof entry.position === "number" && Number.isFinite(entry.position)) {
      position = entry.position;
    } else {
      position = entry.position === "before_char" ? 0 : 1;
    }

    const disable = entry.enabled !== undefined
      ? !Boolean(entry.enabled)
      : Boolean(entry.disable);

    const rawCharacterFilter = entry.character_filter ?? ext.character_filter ?? entry.characterFilter ?? ext.characterFilter;
    const normalizedCharacterFilter = rawCharacterFilter !== undefined
      ? normalizeWorldbookCharacterFilter(rawCharacterFilter)
      : undefined;

    entries[idKey] = {
      uid,
      key: keys,
      keysecondary: secondaryKeys,
      comment,
      content,
      constant: Boolean(entry.constant),
      selective: Boolean(entry.selective),
      order,
      position,
      excludeRecursion: Boolean(ext.exclude_recursion ?? false),
      preventRecursion: Boolean(ext.prevent_recursion ?? false),
      delayUntilRecursion: Boolean(ext.delay_until_recursion ?? false),
      disable,
      addMemo: Boolean(comment),
      displayIndex: typeof ext.display_index === "number" ? ext.display_index : index,
      probability: typeof ext.probability === "number" ? ext.probability : 100,
      useProbability: ext.useProbability !== undefined ? Boolean(ext.useProbability) : true,
      depth: typeof ext.depth === "number" ? ext.depth : DEFAULT_WI_DEPTH,
      selectiveLogic: typeof ext.selectiveLogic === "number" ? ext.selectiveLogic : 0,
      outletName: typeof ext.outlet_name === "string" ? ext.outlet_name : "",
      group: typeof ext.group === "string" ? ext.group : "",
      groupOverride: Boolean(ext.group_override ?? false),
      groupWeight: typeof ext.group_weight === "number" ? ext.group_weight : DEFAULT_WI_WEIGHT,
      scanDepth: typeof ext.scan_depth === "number" ? ext.scan_depth : null,
      caseSensitive: typeof ext.case_sensitive === "boolean" ? ext.case_sensitive : null,
      matchWholeWords: typeof ext.match_whole_words === "boolean" ? ext.match_whole_words : null,
      useGroupScoring: typeof ext.use_group_scoring === "boolean" ? ext.use_group_scoring : null,
      automationId: typeof ext.automation_id === "string" ? ext.automation_id : "",
      role: typeof ext.role === "number" ? ext.role : 0,
      vectorized: Boolean(ext.vectorized ?? false),
      sticky: typeof ext.sticky === "number" ? ext.sticky : null,
      cooldown: typeof ext.cooldown === "number" ? ext.cooldown : null,
      delay: typeof ext.delay === "number" ? ext.delay : null,
      matchPersonaDescription: Boolean(ext.match_persona_description ?? false),
      matchCharacterDescription: Boolean(ext.match_character_description ?? false),
      matchCharacterPersonality: Boolean(ext.match_character_personality ?? false),
      matchCharacterDepthPrompt: Boolean(ext.match_character_depth_prompt ?? false),
      matchScenario: Boolean(ext.match_scenario ?? false),
      matchCreatorNotes: Boolean(ext.match_creator_notes ?? false),
      extensions: structuredClone(ext),
      triggers: Array.isArray(ext.triggers) ? asStringArray(ext.triggers) : [],
      ignoreBudget: Boolean(ext.ignore_budget ?? false),
      ...(normalizedCharacterFilter !== undefined ? { characterFilter: normalizedCharacterFilter } : {}),
    };
  });

  return { entries, originalData };
}

function normalizeOptionalTiming(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value === 0) return null;
  return value;
}

/**
 * Deterministic semantic digest of a World Info book's entries for idempotent reuse vs collision detection.
 */
export function computeWorldbookEntriesDigest(entries: unknown): string {
  const list = Array.isArray(entries)
    ? entries.filter(isRecord)
    : isRecord(entries)
      ? Object.values(entries).filter(isRecord)
      : [];

  const canonical = list.map((e) => ({
    key: asStringArray(e.key).map((s) => s.trim()).sort(),
    keysecondary: asStringArray(e.keysecondary).map((s) => s.trim()).sort(),
    comment: typeof e.comment === "string" ? e.comment : "",
    content: typeof e.content === "string" ? e.content : "",
    constant: Boolean(e.constant),
    selective: Boolean(e.selective),
    selectiveLogic: typeof e.selectiveLogic === "number" ? e.selectiveLogic : 0,
    order: typeof e.order === "number" ? e.order : 100,
    position: typeof e.position === "number" ? e.position : 0,
    depth: typeof e.depth === "number" ? e.depth : DEFAULT_WI_DEPTH,
    role: typeof e.role === "number" ? e.role : 0,
    disable: Boolean(e.disable),
    excludeRecursion: Boolean(e.excludeRecursion),
    preventRecursion: Boolean(e.preventRecursion),
    delayUntilRecursion: Boolean(e.delayUntilRecursion),
    probability: typeof e.probability === "number" ? e.probability : 100,
    useProbability: e.useProbability !== undefined ? Boolean(e.useProbability) : true,
    group: typeof e.group === "string" ? e.group : "",
    groupOverride: Boolean(e.groupOverride),
    groupWeight: typeof e.groupWeight === "number" ? e.groupWeight : DEFAULT_WI_WEIGHT,
    sticky: normalizeOptionalTiming(e.sticky),
    cooldown: normalizeOptionalTiming(e.cooldown),
    delay: normalizeOptionalTiming(e.delay),
    triggers: asStringArray(e.triggers).sort(),
    ignoreBudget: Boolean(e.ignoreBudget),
    characterFilter: normalizeWorldbookCharacterFilter(e.characterFilter)
      .map((item) => `${item.type}:${item.state}:${item.name}`)
      .sort(),
  }));

  const serialized = canonical.map((item) => JSON.stringify(item)).sort();
  return crypto.createHash("sha256").update(JSON.stringify(serialized)).digest("hex");
}

function compileAndValidateRegexString(findRegex: string, label: string): void {
  if (!findRegex || !findRegex.trim()) {
    throw validationError(`${label}: findRegex must be a non-empty string.`);
  }
  if (/[\r\n]/.test(findRegex)) {
    throw validationError(`${label}: findRegex must be a single line (no literal newlines).`);
  }
  const slashMatch = findRegex.match(/^\/(.+)\/([a-z]*)$/i);
  try {
    if (slashMatch) {
      const [, pattern, flags] = slashMatch;
      if (flags && !/^(?!.*?(.).*?\1)[gimsuyd]+$/.test(flags)) {
        throw new Error(`Invalid regex flags '${flags}'`);
      }
      new RegExp(pattern, flags);
    } else {
      new RegExp(findRegex);
    }
  } catch (error) {
    throw validationError(`${label}: invalid regex syntax (${error instanceof Error ? error.message : String(error)}).`);
  }
}

function assertSafeRegexReplaceString(replaceString: string, label: string, strictStatusBar = false): void {
  if (UNSAFE_REGEX_REPLACE_PATTERN.test(replaceString)) {
    throw validationError(`${label}: replaceString contains disallowed script or unsafe event/storage patterns.`);
  }
  if (strictStatusBar && UNSAFE_STATUS_BAR_HTML_PATTERN.test(replaceString)) {
    throw validationError(`${label}: statusBar HTML must not contain scripts, external URLs, or storage APIs.`);
  }
}

function normalizeAndValidateRegexScript(
  input: AuthoredRegexScriptInput,
  index: number,
): NormalizedRegexScript {
  const scriptName = typeof input.scriptName === "string" ? input.scriptName.trim() : "";
  if (!scriptName) {
    throw validationError(`regexScripts[${index}]: scriptName must be non-empty.`);
  }
  const findRegex = typeof input.findRegex === "string" ? input.findRegex : "";
  compileAndValidateRegexString(findRegex, `regexScripts[${index}] (${scriptName})`);
  const replaceString = typeof input.replaceString === "string" ? input.replaceString : "";
  assertSafeRegexReplaceString(replaceString, `regexScripts[${index}] (${scriptName})`);

  const placement = Array.isArray(input.placement) && input.placement.length > 0
    ? input.placement.filter((n) => typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= 6)
    : [2];
  if (placement.length === 0) {
    throw validationError(`regexScripts[${index}] (${scriptName}): placement must contain integers in 1..6.`);
  }

  return {
    id: typeof input.id === "string" && input.id.trim() ? input.id.trim() : crypto.randomUUID(),
    scriptName,
    findRegex,
    replaceString,
    trimStrings: Array.isArray(input.trimStrings) ? asStringArray(input.trimStrings) : [],
    placement,
    disabled: Boolean(input.disabled),
    markdownOnly: input.markdownOnly !== undefined ? Boolean(input.markdownOnly) : true,
    promptOnly: Boolean(input.promptOnly),
    runOnEdit: input.runOnEdit !== undefined ? Boolean(input.runOnEdit) : true,
    substituteRegex: input.substituteRegex === 1 || input.substituteRegex === 2 ? input.substituteRegex : 0,
    minDepth: typeof input.minDepth === "number" && Number.isInteger(input.minDepth) ? input.minDepth : null,
    maxDepth: typeof input.maxDepth === "number" && Number.isInteger(input.maxDepth) ? input.maxDepth : null,
  };
}

/**
 * Compile zero-plugin native `<StatusData>` status bar:
 * 1. Floor-0 `<StatusData>` initial block
 * 2. `@D 0` `depth_prompt` update contract
 * 3. Three-stage character-scoped regex scripts (Render + Fallback + History Prune), each `< 1,900` chars pure inline HTML/CSS.
 */
export function compileStatusBar(config: StatusBarConfig, cardName = ""): CompiledStatusBar {
  if (!isRecord(config) || !Array.isArray(config.fields)) {
    throw validationError("statusBar.fields must be an array of 1..8 fields.");
  }
  if (config.fields.length < 1 || config.fields.length > STATUS_BAR_MAX_FIELDS) {
    throw validationError(`statusBar.fields must contain between 1 and ${STATUS_BAR_MAX_FIELDS} items.`);
  }

  const theme: StatusBarTheme = config.theme ?? "warm-tavern";
  if (!(theme in STATUS_BAR_THEMES)) {
    throw validationError(`Unsupported statusBar.theme '${String(config.theme)}'.`);
  }
  const palette = STATUS_BAR_THEMES[theme];

  const hideHistoryFromDepth = config.hideHistoryFromDepth ?? 6;
  if (!Number.isInteger(hideHistoryFromDepth) || hideHistoryFromDepth < 1 || hideHistoryFromDepth > 50) {
    throw validationError("statusBar.hideHistoryFromDepth must be an integer between 1 and 50.");
  }

  const rawTitle = typeof config.title === "string" && config.title.trim()
    ? config.title.trim()
    : (cardName.trim() ? `${cardName.trim()} · 状态` : "状态栏");
  if (/[\r\n]/.test(rawTitle) || /<\/?StatusData\b/i.test(rawTitle)) {
    throw validationError("statusBar.title must be a single line without <StatusData> tags.");
  }
  const title = rawTitle.slice(0, STATUS_BAR_MAX_TITLE_CHARS);

  const normalizedFields: Array<{ label: string; initialValue: string; hint?: string }> = [];
  const seenLabels = new Set<string>();
  for (let i = 0; i < config.fields.length; i += 1) {
    const f = config.fields[i];
    if (!isRecord(f)) {
      throw validationError(`statusBar.fields[${i}] must be an object.`);
    }
    const label = typeof f.label === "string" ? f.label.trim() : "";
    const initialValue = typeof f.initialValue === "string" ? f.initialValue.trim() : "";
    const hint = typeof f.hint === "string" && f.hint.trim() ? f.hint.trim() : undefined;

    if (!label || label.length > STATUS_BAR_MAX_LABEL_CHARS || /[\r\n]/.test(label) || /<\/?StatusData\b/i.test(label)) {
      throw validationError(`statusBar.fields[${i}].label must be a single non-empty line <= ${STATUS_BAR_MAX_LABEL_CHARS} chars.`);
    }
    if (!initialValue || initialValue.length > STATUS_BAR_MAX_VALUE_CHARS || /[\r\n]/.test(initialValue) || /<\/?StatusData\b/i.test(initialValue)) {
      throw validationError(`statusBar.fields[${i}].initialValue must be a single non-empty line <= ${STATUS_BAR_MAX_VALUE_CHARS} chars.`);
    }
    if (hint && (hint.length > STATUS_BAR_MAX_HINT_CHARS || /[\r\n]/.test(hint))) {
      throw validationError(`statusBar.fields[${i}].hint must be a single line <= ${STATUS_BAR_MAX_HINT_CHARS} chars.`);
    }
    const lowerLabel = label.toLowerCase();
    if (seenLabels.has(lowerLabel)) {
      throw validationError(`Duplicate statusBar field label '${label}'.`);
    }
    seenLabels.add(lowerLabel);
    normalizedFields.push({ label, initialValue, ...(hint ? { hint } : {}) });
  }

  // 1. Floor-0 standard <StatusData> block
  const initialLines = normalizedFields.map((f) => `${f.label}: ${f.initialValue}`);
  const initialBlock = `<StatusData>\n${initialLines.join("\n")}\n</StatusData>`;

  // 2. @D 0 depth_prompt contract
  const fieldContractLines = normalizedFields.map(
    (f) => `- ${f.label}: <当前值>${f.hint ? `（${f.hint}）` : ""}`,
  );
  const depthPromptContract = [
    "[状态栏输出契约]",
    "每次回复末尾必须附加一个 <StatusData>...</StatusData> 状态块，按以下固定顺序逐行输出最新状态（使用“字段名: 当前值”格式，不得省略字段或输出多余解释）：",
    "<StatusData>",
    ...fieldContractLines,
    "</StatusData>",
  ].join("\n");

  // 3. Three-stage character-scoped regex scripts
  const escTitle = escapeHtml(title);
  const fieldPatterns = normalizedFields.map(
    (f) => `(?:[-*•·]\\s*|\\d+[.)、]\\s*)?(?:\\*{1,2})?${escapeRegExpForSlash(f.label)}(?:\\*{1,2})?\\s*[:：]\\s*([^\\r\\n]+?)`,
  );
  const renderFindRegex = `/<StatusData>\\s*${fieldPatterns.join("[ \\t]*[\\r\\n]+\\s*")}[ \\t]*\\s*<\\/StatusData>/gi`;

  const buildRenderHtml = (compact: boolean): string => {
    const rows = normalizedFields.map((f, idx) => {
      const escLabel = escapeHtml(f.label);
      return compact
        ? `<b style="color:${palette.label}">${escLabel}</b><span style="text-align:right">$${idx + 1}</span>`
        : `<b style="color:${palette.label};font-weight:500">${escLabel}</b><span style="text-align:right">$${idx + 1}</span>`;
    }).join("");
    const outerStyle = compact
      ? `margin:8px 0;padding:8px 10px;border-radius:8px;border:1px solid ${palette.border};background:${palette.bg};color:${palette.text};font-size:13px;line-height:1.45;max-width:100%;box-sizing:border-box;word-break:break-word`
      : `margin:8px 0;padding:10px 12px;border-radius:10px;border:1px solid ${palette.border};background:${palette.bg};color:${palette.text};font-size:13px;line-height:1.5;max-width:100%;box-sizing:border-box;word-break:break-word`;
    const headStyle = `font-weight:700;color:${palette.title};margin-bottom:6px;padding-bottom:5px;border-bottom:1px solid ${palette.divider}`;
    const gridStyle = "display:grid;grid-template-columns:minmax(56px,auto) 1fr;gap:5px 10px;align-items:baseline";
    return `<div style="${outerStyle}"><div style="${headStyle}">${escTitle}</div><div style="${gridStyle}">${rows}</div></div>`;
  };

  let renderReplaceString = buildRenderHtml(false);
  if (renderReplaceString.length > STATUS_BAR_MAX_REPLACE_CHARS) {
    renderReplaceString = buildRenderHtml(true);
  }
  if (renderReplaceString.length > STATUS_BAR_MAX_REPLACE_CHARS) {
    throw validationError(
      `Compiled statusBar render template exceeds ${STATUS_BAR_MAX_REPLACE_CHARS} chars (${renderReplaceString.length}); shorten labels or title.`,
    );
  }

  const fallbackReplaceString = `<div style="margin:8px 0;padding:10px 12px;border-radius:10px;border:1px solid ${palette.border};background:${palette.bg};color:${palette.text};font-size:13px;line-height:1.5;max-width:100%;box-sizing:border-box"><div style="font-weight:700;color:${palette.title};margin-bottom:6px;padding-bottom:5px;border-bottom:1px solid ${palette.divider}">${escTitle}</div><div style="white-space:pre-wrap;word-break:break-word">$1</div></div>`;

  const renderScript: NormalizedRegexScript = {
    id: crypto.randomUUID(),
    scriptName: "Nora StatusBar Render",
    findRegex: renderFindRegex,
    replaceString: renderReplaceString,
    trimStrings: [],
    placement: [2],
    disabled: false,
    markdownOnly: true,
    promptOnly: false,
    runOnEdit: true,
    substituteRegex: 0,
    minDepth: null,
    maxDepth: null,
  };

  const fallbackScript: NormalizedRegexScript = {
    id: crypto.randomUUID(),
    scriptName: "Nora StatusBar Fallback",
    findRegex: "/<StatusData>\\s*([\\s\\S]*?)\\s*<\\/StatusData>/gi",
    replaceString: fallbackReplaceString,
    trimStrings: [],
    placement: [2],
    disabled: false,
    markdownOnly: true,
    promptOnly: false,
    runOnEdit: true,
    substituteRegex: 0,
    minDepth: null,
    maxDepth: null,
  };

  const pruneScript: NormalizedRegexScript = {
    id: crypto.randomUUID(),
    scriptName: "Nora StatusBar Prune History",
    findRegex: "/\\s*<StatusData>[\\s\\S]*?<\\/StatusData>/gi",
    replaceString: "",
    trimStrings: [],
    placement: [2],
    disabled: false,
    markdownOnly: false,
    promptOnly: true,
    runOnEdit: false,
    substituteRegex: 0,
    minDepth: hideHistoryFromDepth,
    maxDepth: null,
  };

  for (const script of [renderScript, fallbackScript, pruneScript]) {
    compileAndValidateRegexString(script.findRegex, script.scriptName);
    assertSafeRegexReplaceString(script.replaceString, script.scriptName, true);
    if (script.replaceString.length >= 1900) {
      throw validationError(`${script.scriptName} exceeded 1900-char limit.`);
    }
  }

  return {
    title,
    theme,
    hideHistoryFromDepth,
    initialBlock,
    depthPromptContract,
    regexScripts: [renderScript, fallbackScript, pruneScript],
  };
}

function appendStatusBlockIfMissing(text: string, initialBlock: string): string {
  if (/<StatusData>[\s\S]*?<\/StatusData>/i.test(text)) {
    return text;
  }
  const trimmed = text.trimEnd();
  return trimmed ? `${trimmed}\n\n${initialBlock}` : initialBlock;
}

/**
 * Check entire card-authoring request for sensitive keys/secret values while permitting
 * SillyTavern's standard worldbook trigger field names `key` / `keys` inside `worldbook.entries[]`.
 */
function assertCardRequestNoSensitiveFields(value: unknown, currentPath = "", allowWorldbookKeyField = false): void {
  if (typeof value === "string") {
    assertNoSensitiveFields(value, currentPath);
    return;
  }
  if (Array.isArray(value)) {
    const insideWorldbookEntries = currentPath === "worldbook.entries";
    for (let i = 0; i < value.length; i += 1) {
      assertCardRequestNoSensitiveFields(value[i], `${currentPath}[${i}]`, insideWorldbookEntries);
    }
    return;
  }
  if (isRecord(value)) {
    for (const [k, v] of Object.entries(value)) {
      const nextPath = currentPath ? `${currentPath}.${k}` : k;
      const isAllowedTriggerKey = allowWorldbookKeyField && (k === "key" || k === "keys");
      if (!isAllowedTriggerKey && isSensitiveKeyName(k)) {
        throw new NoraRequestError(
          `Sensitive credential field '${nextPath}' cannot be written through st-mcp.`,
          "NORA_SENSITIVE_FIELD_DENIED",
        );
      }
      if (isAllowedTriggerKey) {
        assertNoSensitiveFields(v, nextPath);
      } else {
        assertCardRequestNoSensitiveFields(v, nextPath, false);
      }
    }
  }
}

function normalizeAuthoredWorldbook(
  input: AuthoredWorldbookInput,
  cardName: string,
): { bookName: string; characterBook: Record<string, unknown>; entryCount: number } | null {
  if (!isRecord(input) || !Array.isArray(input.entries)) {
    throw validationError("worldbook.entries must be an array.");
  }
  if (input.entries.length === 0) return null;

  if (input.name !== undefined && typeof input.name === "string" && input.name.trim()) {
    // Explicitly reject traversal in caller-provided worldbook name
    assertSafeRelativeSegment(input.name.trim(), "worldbook name");
  }
  const bookName = sanitizeWorldbookName(input.name, cardName);

  const normalizedEntries: Record<string, unknown>[] = [];
  for (let i = 0; i < input.entries.length; i += 1) {
    const raw = input.entries[i];
    if (!isRecord(raw)) {
      throw validationError(`worldbook.entries[${i}] must be an object.`);
    }

    const content = typeof raw.content === "string" ? raw.content.trim() : "";
    if (!content) {
      throw validationError(`worldbook.entries[${i}]: content must be non-empty.`);
    }

    if (raw.enabled !== undefined && raw.disable !== undefined && Boolean(raw.enabled) === Boolean(raw.disable)) {
      throw validationError(`worldbook.entries[${i}]: conflicting enabled and disable flags.`);
    }
    const enabled = raw.enabled !== undefined
      ? Boolean(raw.enabled)
      : (raw.disable !== undefined ? !Boolean(raw.disable) : true);
    const constant = Boolean(raw.constant);

    const rawKeys = raw.keys ?? raw.key ?? [];
    if (!Array.isArray(rawKeys)) {
      throw validationError(`worldbook.entries[${i}]: keys must be an array of strings.`);
    }
    const keys = asStringArray(rawKeys).map((s) => s.trim()).filter(Boolean);

    if (enabled && !constant) {
      if (keys.length === 0) {
        throw validationError(`worldbook.entries[${i}]: enabled non-constant worldbook entry must specify at least one trigger keyword.`);
      }
      for (const kw of keys) {
        if (GENERIC_STOPWORD_TRIGGERS.has(kw)) {
          throw validationError(`worldbook.entries[${i}]: generic single-character stopword '${kw}' is forbidden as a worldbook trigger key.`);
        }
      }
    }

    const rawSecondary = raw.secondaryKeys ?? raw.secondary_keys ?? raw.keysecondary ?? [];
    const secondaryKeys = Array.isArray(rawSecondary)
      ? asStringArray(rawSecondary).map((s) => s.trim()).filter(Boolean)
      : [];

    const selective = raw.selective !== undefined ? Boolean(raw.selective) : secondaryKeys.length > 0;
    const insertionOrder = typeof raw.insertionOrder === "number"
      ? raw.insertionOrder
      : (typeof raw.insertion_order === "number"
        ? raw.insertion_order
        : (typeof raw.order === "number" ? raw.order : 100));

    const comment = typeof raw.comment === "string"
      ? raw.comment
      : (typeof raw.title === "string"
        ? raw.title
        : (typeof raw.name === "string" ? raw.name : ""));

    const rawExtensions = isRecord(raw.extensions) ? structuredClone(raw.extensions) : {};
    if (typeof raw.position === "number" && Number.isInteger(raw.position)) {
      rawExtensions.position = raw.position;
    }
    if (raw.depth !== undefined) rawExtensions.depth = raw.depth;
    if (raw.role !== undefined) rawExtensions.role = raw.role;
    if (raw.selectiveLogic !== undefined) rawExtensions.selectiveLogic = raw.selectiveLogic;
    if (raw.probability !== undefined) rawExtensions.probability = raw.probability;
    if (raw.useProbability !== undefined) rawExtensions.useProbability = raw.useProbability;
    if (raw.preventRecursion !== undefined) rawExtensions.prevent_recursion = raw.preventRecursion;
    if (raw.excludeRecursion !== undefined) rawExtensions.exclude_recursion = raw.excludeRecursion;
    if (raw.delayUntilRecursion !== undefined) rawExtensions.delay_until_recursion = raw.delayUntilRecursion;
    if (raw.sticky !== undefined) rawExtensions.sticky = raw.sticky;
    if (raw.cooldown !== undefined) rawExtensions.cooldown = raw.cooldown;
    if (raw.delay !== undefined) rawExtensions.delay = raw.delay;
    if (raw.group !== undefined) rawExtensions.group = raw.group;
    if (raw.groupOverride !== undefined) rawExtensions.group_override = raw.groupOverride;
    if (raw.groupWeight !== undefined) rawExtensions.group_weight = raw.groupWeight;
    if (raw.ignoreBudget !== undefined) rawExtensions.ignore_budget = raw.ignoreBudget;
    if (raw.caseSensitive !== undefined) rawExtensions.case_sensitive = raw.caseSensitive;
    if (raw.matchWholeWords !== undefined) rawExtensions.match_whole_words = raw.matchWholeWords;
    if (raw.triggers !== undefined) rawExtensions.triggers = raw.triggers;

    const positionStr = raw.position === "after_char" ? "after_char" : "before_char";
    const id = typeof raw.id === "number" && Number.isInteger(raw.id) && raw.id >= 0
      ? raw.id
      : (typeof raw.uid === "number" && Number.isInteger(raw.uid) && raw.uid >= 0 ? raw.uid : i);

    normalizedEntries.push({
      id,
      keys,
      secondary_keys: secondaryKeys,
      comment,
      content: raw.content,
      constant,
      selective,
      insertion_order: insertionOrder,
      enabled,
      position: positionStr,
      extensions: rawExtensions,
    });
  }

  return {
    bookName,
    entryCount: normalizedEntries.length,
    characterBook: {
      name: bookName,
      description: "",
      scan_depth: 2,
      token_budget: 500,
      recursive_scanning: false,
      extensions: {},
      entries: normalizedEntries,
    },
  };
}

/**
 * Validate and compile a full `st.card.create` authoring payload into a ready-to-encode V2/V3 card object.
 */
export function validateAndPrepareAuthoredCard(request: CreateAuthoredCardRequest): PreparedAuthoredCard {
  assertCardRequestNoSensitiveFields(request);

  const name = typeof request.name === "string" ? request.name.trim() : "";
  const description = typeof request.description === "string" ? request.description.trim() : "";
  const rawFirstMes = typeof request.firstMes === "string" ? request.firstMes.trim() : "";
  if (!name) throw validationError("Character 'name' must be a non-empty string.");
  if (!description) throw validationError("Character 'description' must be a non-empty string.");
  if (!rawFirstMes) throw validationError("Character 'firstMes' must be a non-empty string.");

  const personality = typeof request.personality === "string" ? request.personality : "";
  const scenario = typeof request.scenario === "string" ? request.scenario : "";
  const mesExample = typeof request.mesExample === "string" ? request.mesExample : "";
  const systemPrompt = typeof request.systemPrompt === "string" ? request.systemPrompt : "";
  const postHistoryInstructions = typeof request.postHistoryInstructions === "string" ? request.postHistoryInstructions : "";
  const creatorNotes = typeof request.creatorNotes === "string" ? request.creatorNotes : "";
  const creator = typeof request.creator === "string" && request.creator.trim() ? request.creator.trim() : "Nora";
  const characterVersion = typeof request.characterVersion === "string" && request.characterVersion.trim()
    ? request.characterVersion.trim()
    : "1.0";
  const tags = Array.isArray(request.tags) ? asStringArray(request.tags).map((t) => t.trim()).filter(Boolean) : [];
  let firstMes = request.firstMes;
  let alternateGreetings = Array.isArray(request.alternateGreetings)
    ? asStringArray(request.alternateGreetings).filter((g) => g.trim().length > 0)
    : [];

  const wb = request.worldbook ? normalizeAuthoredWorldbook(request.worldbook, name) : null;

  const customRegexScripts = Array.isArray(request.regexScripts)
    ? request.regexScripts.map((script, idx) => normalizeAndValidateRegexScript(script, idx))
    : [];

  let compiledStatus: CompiledStatusBar | null = null;
  if (request.statusBar !== undefined) {
    compiledStatus = compileStatusBar(request.statusBar, name);
    firstMes = appendStatusBlockIfMissing(firstMes, compiledStatus.initialBlock);
    alternateGreetings = alternateGreetings.map((g) => appendStatusBlockIfMissing(g, compiledStatus!.initialBlock));
  }

  const combinedRegexScripts: NormalizedRegexScript[] = [
    ...(compiledStatus ? compiledStatus.regexScripts : []),
    ...customRegexScripts,
  ];

  // Merge depth_prompt safely (preserve author depthPrompt while injecting @D 0 StatusData contract)
  let depthPromptExt: { prompt: string; depth: number; role: "system" | "user" | "assistant" } | undefined;
  if (compiledStatus || request.depthPrompt) {
    const authorPrompt = typeof request.depthPrompt?.prompt === "string" ? request.depthPrompt.prompt.trim() : "";
    const mergedPrompt = compiledStatus
      ? (authorPrompt ? `${authorPrompt}\n\n${compiledStatus.depthPromptContract}` : compiledStatus.depthPromptContract)
      : authorPrompt;
    depthPromptExt = {
      prompt: mergedPrompt,
      depth: request.depthPrompt?.depth ?? (compiledStatus ? 0 : 4),
      role: request.depthPrompt?.role ?? "system",
    };
  }

  const extensions: Record<string, unknown> = {
    talkativeness: "0.5",
    fav: false,
    world: wb ? wb.bookName : "",
    ...(depthPromptExt ? { depth_prompt: depthPromptExt } : {}),
    ...(combinedRegexScripts.length > 0 ? { regex_scripts: combinedRegexScripts } : {}),
  };

  const data: Record<string, unknown> = {
    name,
    description: request.description,
    personality,
    scenario,
    first_mes: firstMes,
    mes_example: mesExample,
    creator_notes: creatorNotes,
    system_prompt: systemPrompt,
    post_history_instructions: postHistoryInstructions,
    alternate_greetings: alternateGreetings,
    tags,
    creator,
    character_version: characterVersion,
    extensions,
    ...(wb ? { character_book: wb.characterBook } : {}),
  };

  const cardV2: Record<string, unknown> = {
    spec: "chara_card_v2",
    spec_version: "2.0",
    name,
    description: request.description,
    personality,
    scenario,
    first_mes: firstMes,
    mes_example: mesExample,
    creatorcomment: creatorNotes,
    tags,
    fav: false,
    data,
  };

  let userPersona: { name: string; description: string } | null = null;
  if (request.userPersona !== undefined) {
    if (!isRecord(request.userPersona)) {
      throw validationError("userPersona must be an object with a non-empty name.");
    }
    const personaName = typeof request.userPersona.name === "string" ? request.userPersona.name.trim() : "";
    if (!personaName || personaName.length > 160) {
      throw validationError("userPersona.name must be a non-empty string up to 160 characters.");
    }
    const personaDescription = typeof request.userPersona.description === "string" ? request.userPersona.description : "";
    if (personaDescription.length > 100000) {
      throw validationError("userPersona.description exceeds 100,000 characters.");
    }
    userPersona = { name: personaName, description: personaDescription };
  }

  return {
    name,
    worldbookName: wb ? wb.bookName : null,
    worldbookEntryCount: wb ? wb.entryCount : 0,
    regexScripts: combinedRegexScripts,
    statusBarEnabled: Boolean(compiledStatus),
    userPersona,
    cardV2,
  };
}

export interface InitialFloor0ChatPayload {
  chatId: string;
  chatFile: string;
  timestamp: number;
  swipeCount: number;
  chatLines: [Record<string, unknown>, Record<string, unknown>];
}

export type InitialChatSkippedReason =
  | "has_tavern_helper_scripts"
  | "existing_chats"
  | "empty_greeting";

export interface SeedInitialChatOptions {
  http: Pick<NoraHttpClient, "post">;
  userDataRoot: string;
  avatar: string;
  characterName: string;
  card: Record<string, unknown>;
  fallbackCard?: Record<string, unknown> | null;
  hasTavernHelperScripts: boolean;
  userName?: string;
  timestamp?: number;
}

export interface SeedInitialChatResult {
  seeded: boolean;
  skippedReason?: InitialChatSkippedReason;
  chatId: string | null;
  chatFile: string | null;
  swipeCount: number;
}

/**
 * 1:1 port of SillyTavern 1.20.1 `humanizedDateTime(timestamp)` used for default chat IDs and create_date.
 */
export function formatStHumanizedDateTime(timestamp = Date.now()): string {
  const date = new Date(timestamp);
  const pad2 = (n: number) => String(n).padStart(2, "0");
  const pad3 = (n: number) => String(n).padStart(3, "0");
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}@${pad2(date.getHours())}h${pad2(date.getMinutes())}m${pad2(date.getSeconds())}s${pad3(date.getMilliseconds())}ms`;
}

/**
 * Build a sanitized ST-compatible initial chat base filename (`<characterName> - <humanizedDateTime>`).
 */
export function buildInitialChatFileBaseName(characterName: string, timestamp = Date.now()): string {
  const safeLabel = String(characterName || "")
    .replace(/[\x00-\x1f<>:"/\\|?*]+/g, "_")
    .replace(/\.\.+/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80) || "Character";
  const base = `${safeLabel} - ${formatStHumanizedDateTime(timestamp)}`;
  return assertSafeRelativeSegment(base, "initial chat file name");
}

/**
 * Construct official SillyTavern 1.20.1 floor-0 `.jsonl` lines:
 * - Line 1: standard `chat_metadata` header with integrity UUID
 * - Line 2: floor-0 character greeting with complete `swipes` & `swipe_info` covering `first_mes` + `alternate_greetings`
 */
export function buildInitialFloor0ChatLines(options: {
  characterName: string;
  firstMes: string;
  alternateGreetings?: string[];
  userName?: string;
  timestamp?: number;
}): InitialFloor0ChatPayload | null {
  const rawFirstMes = typeof options.firstMes === "string" ? options.firstMes : "";
  const altGreetings = Array.isArray(options.alternateGreetings)
    ? options.alternateGreetings.filter((item): item is string => typeof item === "string" && item.length > 0)
    : [];

  const swipes: string[] = [];
  if (rawFirstMes.length > 0) {
    swipes.push(rawFirstMes);
  }
  for (const alt of altGreetings) {
    swipes.push(alt);
  }
  if (swipes.length === 0) {
    return null;
  }

  const timestamp = options.timestamp ?? Date.now();
  const createDate = formatStHumanizedDateTime(timestamp);
  const sendDate = new Date(timestamp).toISOString();
  const chatId = buildInitialChatFileBaseName(options.characterName, timestamp);

  const header: Record<string, unknown> = {
    user_name: options.userName?.trim() || "User",
    character_name: options.characterName,
    create_date: createDate,
    chat_metadata: {
      integrity: crypto.randomUUID(),
    },
  };

  const floor0Message: Record<string, unknown> = {
    name: options.characterName,
    is_user: false,
    is_system: false,
    send_date: sendDate,
    mes: swipes[0],
    extra: {},
    swipe_id: 0,
    swipes,
    swipe_info: swipes.map(() => ({
      send_date: sendDate,
      extra: {},
    })),
  };

  return {
    chatId,
    chatFile: `${chatId}.jsonl`,
    timestamp,
    swipeCount: swipes.length,
    chatLines: [header, floor0Message],
  };
}

function extractGreetingsFromCard(card: Record<string, unknown> | null | undefined): {
  firstMes: string;
  alternateGreetings: string[];
} {
  if (!card || !isRecord(card)) return { firstMes: "", alternateGreetings: [] };
  const data = isRecord(card.data) ? card.data : card;
  const firstMes = typeof data.first_mes === "string" && data.first_mes.length > 0
    ? data.first_mes
    : (typeof card.first_mes === "string" ? card.first_mes : "");
  const alternateGreetings = Array.isArray(data.alternate_greetings) && data.alternate_greetings.length > 0
    ? asStringArray(data.alternate_greetings)
    : (Array.isArray(card.alternate_greetings) ? asStringArray(card.alternate_greetings) : []);
  return { firstMes, alternateGreetings };
}

/**
 * Shared floor-0 initial `.jsonl` chat seeder for `st.card.create`, `st.character.import`,
 * and `st.character.manage(action="create")`:
 * - Strictly skips cards with `tavern_helper` scripts so browser `CHAT_CREATED` runs natively on first open
 * - Strictly skips characters that already have any `.jsonl` chat under `chats/<character>/`
 * - Persists via official ST `/api/chats/save`, binds character `chat` pointer via `/api/characters/merge-attributes`,
 *   and verifies `.jsonl` readback on disk.
 */
export async function seedInitialCharacterChatIfEmpty(
  options: SeedInitialChatOptions,
): Promise<SeedInitialChatResult> {
  const cardProfile = classifyCardProfile(options.card);
  const fallbackProfile = options.fallbackCard ? classifyCardProfile(options.fallbackCard) : null;
  if (
    options.hasTavernHelperScripts
    || cardProfile.hasTavernHelperScripts
    || Boolean(fallbackProfile?.hasTavernHelperScripts)
  ) {
    return {
      seeded: false,
      skippedReason: "has_tavern_helper_scripts",
      chatId: null,
      chatFile: null,
      swipeCount: 0,
    };
  }

  const primaryGreetings = extractGreetingsFromCard(options.card);
  const fallbackGreetings = extractGreetingsFromCard(options.fallbackCard);
  const firstMes = primaryGreetings.firstMes || fallbackGreetings.firstMes;
  const alternateGreetings = primaryGreetings.alternateGreetings.length > 0
    ? primaryGreetings.alternateGreetings
    : fallbackGreetings.alternateGreetings;

  const built = buildInitialFloor0ChatLines({
    characterName: options.characterName,
    firstMes,
    alternateGreetings,
    userName: options.userName,
    timestamp: options.timestamp,
  });
  if (!built) {
    return {
      seeded: false,
      skippedReason: "empty_greeting",
      chatId: null,
      chatFile: null,
      swipeCount: 0,
    };
  }

  const safeAvatar = assertSafeRelativeSegment(options.avatar.trim(), "avatar");
  const charDirName = assertSafeRelativeSegment(safeAvatar.replace(/\.png$/i, ""), "character folder");
  const chatsRoot = path.join(options.userDataRoot, "chats");
  const charChatsDir = path.join(chatsRoot, charDirName);

  const existingEntries = await fs.readdir(charChatsDir, { withFileTypes: true }).catch(() => []);
  if (existingEntries.some((entry) => entry.isFile() && entry.name.toLowerCase().endsWith(".jsonl"))) {
    return {
      seeded: false,
      skippedReason: "existing_chats",
      chatId: null,
      chatFile: null,
      swipeCount: 0,
    };
  }

  const saveResp = await options.http.post("/api/chats/save", {
    ch_name: options.characterName,
    file_name: built.chatId,
    chat: built.chatLines,
    avatar_url: safeAvatar,
  });
  if (isRecord(saveResp) && saveResp.error) {
    throw new NoraRequestError(
      `Failed to seed initial floor-0 chat for '${safeAvatar}'.`,
      "NORA_CHAT_SEED_FAILED",
    );
  }

  await options.http.post(
    "/api/characters/merge-attributes",
    {
      avatar: safeAvatar,
      chat: built.chatId,
      date_last_chat: built.timestamp,
    },
    { acceptTextOk: true },
  );

  // Verify persisted .jsonl structure on disk when ST wrote the chat directory
  const charDirExists = await fs.access(charChatsDir).then(() => true, () => false);
  if (charDirExists) {
    const seededFilePath = await resolveInsideRoot(charChatsDir, built.chatFile, {
      mustExist: true,
      rejectSymlinkLeaf: true,
    });
    const persistedRaw = await fs.readFile(seededFilePath, "utf8");
    const lines = persistedRaw.split(/\r?\n/).filter((line) => line.trim().length > 0);
    if (lines.length < 2) {
      throw new NoraRequestError(
        `Seeded initial chat '${built.chatFile}' failed readback verification (incomplete JSONL).`,
        "NORA_CHAT_SEED_VERIFY_FAILED",
      );
    }
    const header = JSON.parse(lines[0]);
    const floor0 = JSON.parse(lines[1]);
    if (!isRecord(header) || !isRecord(header.chat_metadata) || !isRecord(floor0) || typeof floor0.mes !== "string") {
      throw new NoraRequestError(
        `Seeded initial chat '${built.chatFile}' failed readback verification (invalid schema).`,
        "NORA_CHAT_SEED_VERIFY_FAILED",
      );
    }
  }

  return {
    seeded: true,
    chatId: built.chatId,
    chatFile: built.chatFile,
    swipeCount: built.swipeCount,
  };
}
