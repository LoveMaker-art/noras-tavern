import fs from "node:fs/promises";
import path from "node:path";
import zlib from "node:zlib";
import { NoraRequestError } from "../errors.js";

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const MAX_CARD_BYTES = 64 * 1024 * 1024;
const MAX_METADATA_BYTES = 8 * 1024 * 1024;

const STANDARD_EXTENSION_KEYS = new Set([
  "talkativeness",
  "fav",
  "world",
  "depth_prompt",
  "regex_scripts",
  "tavern_helper",
  "chub",
  "pygmalion",
  "risuai",
  "creator_notes_multilingual",
  "source_character",
  "prompt_template",
  "quick_replies",
]);

export interface DetectedDependency {
  id: string;
  canonicalRef: string;
  reason: string;
  builtinSystem?: boolean;
}

export interface ParsedCardSummary {
  spec: string;
  cardName: string;
  format: "png" | "json";
  hasWorldbook: boolean;
  worldbookEntryCount: number;
  regexScriptCount: number;
  dependencies: DetectedDependency[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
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

function decodeCardTextChunk(type: string, data: Buffer): { keyword: string; value: string } | null {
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
    const inflated = zlib.inflateSync(data.subarray(sep + 2), { maxOutputLength: MAX_METADATA_BYTES });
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
      const inflated = zlib.inflateSync(rawValue, { maxOutputLength: MAX_METADATA_BYTES });
      return { keyword, value: inflated.toString("utf8") };
    }
    return { keyword, value: rawValue.toString("utf8") };
  }
  return null;
}

function parsePngCard(buffer: Buffer): Record<string, unknown> {
  if (buffer.length < 8 || !buffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new NoraRequestError("File is not a valid PNG character card.", "NORA_CARD_INVALID");
  }
  const chunks: Array<{ type: string; data: Buffer }> = [];
  let offset = 8;
  while (offset < buffer.length) {
    if (offset + 12 > buffer.length) {
      throw new NoraRequestError("Invalid PNG chunk table.", "NORA_CARD_INVALID");
    }
    const length = buffer.readUInt32BE(offset);
    const type = buffer.subarray(offset + 4, offset + 8).toString("latin1");
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > buffer.length) {
      throw new NoraRequestError(`Invalid PNG chunk length for ${type}.`, "NORA_CARD_INVALID");
    }
    const data = buffer.subarray(dataStart, dataEnd);
    const expectedCrc = buffer.readUInt32BE(dataEnd);
    const actualCrc = crc32(Buffer.concat([Buffer.from(type, "latin1"), data]));
    if (expectedCrc !== actualCrc) {
      throw new NoraRequestError(`Invalid PNG CRC for ${type}.`, "NORA_CARD_INVALID");
    }
    if (type === "tEXt" || type === "zTXt" || type === "iTXt") {
      chunks.push({ type, data });
    }
    offset = dataEnd + 4;
    if (type === "IEND") break;
  }

  for (const preferred of ["ccv3", "chara"]) {
    for (const chunk of chunks) {
      const decoded = decodeCardTextChunk(chunk.type, chunk.data);
      if (!decoded || decoded.keyword.toLowerCase() !== preferred) continue;
      if (decoded.value.length > MAX_METADATA_BYTES) {
        throw new NoraRequestError("Card metadata exceeds maximum allowed size.", "NORA_CARD_TOO_LARGE");
      }
      const trimmed = decoded.value.trim();
      const jsonText = trimmed.startsWith("{")
        ? trimmed
        : Buffer.from(trimmed, "base64").toString("utf8");
      const parsed = JSON.parse(jsonText);
      if (isRecord(parsed)) return parsed;
    }
  }
  throw new NoraRequestError("PNG does not contain chara or ccv3 character card metadata.", "NORA_CARD_INVALID");
}

function collectTextCorpus(rawCard: Record<string, unknown>, data: Record<string, unknown>): string {
  const parts: string[] = [];
  const pushStr = (value: unknown) => {
    if (typeof value === "string" && value.trim()) parts.push(value);
  };
  for (const field of [
    "description",
    "personality",
    "scenario",
    "first_mes",
    "mes_example",
    "system_prompt",
    "post_history_instructions",
    "creator_notes",
  ]) {
    pushStr(data[field]);
    pushStr(rawCard[field]);
  }
  if (Array.isArray(data.alternate_greetings)) {
    for (const item of data.alternate_greetings) pushStr(item);
  }
  const book = isRecord(data.character_book) ? data.character_book : null;
  if (book) {
    const entries = Array.isArray(book.entries)
      ? book.entries
      : isRecord(book.entries)
        ? Object.values(book.entries)
        : [];
    for (const entry of entries) {
      if (!isRecord(entry)) continue;
      pushStr(entry.comment);
      pushStr(entry.content);
    }
  }
  return parts.join("\n");
}

export async function parseCardForPreflight(resolvedFilePath: string): Promise<ParsedCardSummary> {
  const ext = path.extname(resolvedFilePath).toLowerCase();
  if (ext !== ".png" && ext !== ".json") {
    throw new NoraRequestError("Card preflight only supports .png or .json character cards.", "NORA_CARD_UNSUPPORTED_FORMAT");
  }
  const stat = await fs.stat(resolvedFilePath);
  if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_CARD_BYTES) {
    throw new NoraRequestError("Character card file must be a non-empty regular file up to 64 MiB.", "NORA_CARD_INVALID");
  }
  const buffer = await fs.readFile(resolvedFilePath);
  let rawCard: Record<string, unknown>;
  try {
    if (ext === ".png") {
      rawCard = parsePngCard(buffer);
    } else {
      const parsed = JSON.parse(buffer.toString("utf8"));
      if (!isRecord(parsed)) throw new Error("JSON card is not an object");
      rawCard = parsed;
    }
  } catch (error) {
    if (error instanceof NoraRequestError) throw error;
    throw new NoraRequestError("Failed to parse character card metadata.", "NORA_CARD_INVALID");
  }

  const data = isRecord(rawCard.data) ? rawCard.data : rawCard;
  const spec = typeof rawCard.spec === "string" ? rawCard.spec : "chara_card_v1";
  const cardName = String(data.name || rawCard.name || path.basename(resolvedFilePath, ext)).slice(0, 200);
  const extensions = isRecord(data.extensions) ? data.extensions : {};
  const book = isRecord(data.character_book) ? data.character_book : null;
  const bookEntries = book
    ? (Array.isArray(book.entries) ? book.entries : isRecord(book.entries) ? Object.values(book.entries) : [])
    : [];
  const regexScripts = Array.isArray(extensions.regex_scripts) ? extensions.regex_scripts : [];
  const corpus = collectTextCorpus(rawCard, data);

  const deps = new Map<string, DetectedDependency>();
  const addDep = (dep: DetectedDependency) => {
    if (!deps.has(dep.id)) deps.set(dep.id, dep);
  };

  if (regexScripts.length > 0) {
    addDep({
      id: "regex",
      canonicalRef: "regex",
      reason: `Card embeds ${regexScripts.length} regex script(s).`,
      builtinSystem: true,
    });
  }

  if (
    isRecord(extensions.tavern_helper)
    || Array.isArray(extensions.tavern_helper)
    || /tavern_helper|triggerSlash|eventOn\s*\(|getChatMessages|STScript/i.test(corpus)
  ) {
    addDep({
      id: "JS-Slash-Runner",
      canonicalRef: "third-party/JS-Slash-Runner",
      reason: "Card uses Tavern Helper / JS-Slash-Runner scripts or runtime APIs.",
    });
  }

  if (
    isRecord(extensions.prompt_template)
    || /<%[-_=]?[\s\S]*?%>/.test(corpus)
  ) {
    addDep({
      id: "ST-Prompt-Template",
      canonicalRef: "third-party/ST-Prompt-Template",
      reason: "Card uses EJS / ST-Prompt-Template expressions (<% ... %>).",
    });
  }

  if (/\[InitVar\]|\[mvu_update\]|\[mvu_plot\]|stat_data\./i.test(corpus)) {
    addDep({
      id: "JS-Slash-Runner",
      canonicalRef: "third-party/JS-Slash-Runner",
      reason: "Card uses MVU / stat_data variable updates (commonly executed via JS-Slash-Runner).",
    });
  }

  if (Array.isArray(extensions.quick_replies) && extensions.quick_replies.length > 0) {
    addDep({
      id: "quick-reply",
      canonicalRef: "quick-reply",
      reason: "Card references Quick Reply actions.",
      builtinSystem: true,
    });
  }

  for (const [key, value] of Object.entries(extensions)) {
    if (STANDARD_EXTENSION_KEYS.has(key)) continue;
    if (value === null || value === undefined) continue;
    if (isRecord(value) && Object.keys(value).length === 0) continue;
    if (Array.isArray(value) && value.length === 0) continue;
    addDep({
      id: key,
      canonicalRef: `third-party/${key}`,
      reason: `Card declares extension metadata under data.extensions.${key}.`,
    });
  }

  return {
    spec,
    cardName,
    format: ext === ".png" ? "png" : "json",
    hasWorldbook: bookEntries.length > 0,
    worldbookEntryCount: bookEntries.length,
    regexScriptCount: regexScripts.length,
    dependencies: [...deps.values()],
  };
}
