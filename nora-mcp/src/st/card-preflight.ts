import fs from "node:fs/promises";
import path from "node:path";
import zlib from "node:zlib";
import YAML from "yaml";
import { NoraRequestError } from "../errors.js";
import { type CardProfileKind, classifyCardProfile } from "./st-helpers.js";

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const MAX_CARD_BYTES = 64 * 1024 * 1024;
const MAX_METADATA_BYTES = 8 * 1024 * 1024;
const MAX_ZIP_ENTRIES = 2000;
const MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES = 64 * 1024 * 1024;
const ZIP_EOCD_SIGNATURE = 0x06054b50;
const ZIP_CENTRAL_SIGNATURE = 0x02014b50;
const ZIP_LOCAL_SIGNATURE = 0x04034b50;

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
  format: "png" | "json" | "charx" | "yaml" | "byaf";
  cardProfile: CardProfileKind;
  hasWorldbook: boolean;
  worldbookEntryCount: number;
  regexScriptCount: number;
  heavyFrontendRegexCount: number;
  tavernHelperScriptCount: number;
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
    throw new NoraRequestError(
      "File is not a valid PNG character card (its bytes are not PNG — if sent from a phone photo picker, chat compression may have converted it; resend the original file via 'Send File').",
      "NORA_CARD_INVALID",
    );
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
  throw new NoraRequestError(
    "PNG does not contain chara or ccv3 character card metadata (it may be a normal image or was compressed/stripped by mobile photo upload; resend the original file via 'Send File').",
    "NORA_CARD_INVALID",
  );
}

interface ZipEntryMeta {
  normalizedName: string;
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

function assertSafeZipEntryPath(rawPath: string): string {
  if (!rawPath || rawPath.includes("\0")) {
    throw new NoraRequestError("Archive contains an invalid or null-byte entry path.", "NORA_CARD_ZIP_SLIP_DENIED");
  }
  if (/^[A-Za-z]:/.test(rawPath) || rawPath.startsWith("/") || rawPath.startsWith("\\")) {
    throw new NoraRequestError("Archive contains an absolute path entry (zip-slip blocked).", "NORA_CARD_ZIP_SLIP_DENIED");
  }
  const normalized = rawPath.replace(/\\/g, "/");
  const segments = normalized.split("/");
  const cleanSegments: string[] = [];
  for (const seg of segments) {
    if (seg === "..") {
      throw new NoraRequestError("Archive contains a parent-directory traversal entry (zip-slip blocked).", "NORA_CARD_ZIP_SLIP_DENIED");
    }
    if (seg === "" || seg === ".") continue;
    cleanSegments.push(seg);
  }
  return cleanSegments.join("/");
}

function parseZipEntries(buffer: Buffer): Map<string, ZipEntryMeta> {
  if (buffer.length < 22) {
    throw new NoraRequestError("File is not a valid ZIP archive.", "NORA_CARD_INVALID");
  }
  const minEocd = Math.max(0, buffer.length - 65557);
  let eocdPos = -1;
  for (let pos = buffer.length - 22; pos >= minEocd; pos -= 1) {
    if (buffer.readUInt32LE(pos) !== ZIP_EOCD_SIGNATURE) continue;
    const commentLen = buffer.readUInt16LE(pos + 20);
    if (pos + 22 + commentLen === buffer.length) {
      eocdPos = pos;
      break;
    }
  }
  if (eocdPos < 0) {
    throw new NoraRequestError("Archive is missing ZIP end-of-central-directory record.", "NORA_CARD_INVALID");
  }

  const totalEntries = buffer.readUInt16LE(eocdPos + 10);
  if (totalEntries > MAX_ZIP_ENTRIES) {
    throw new NoraRequestError("Archive exceeds maximum allowed ZIP entry count.", "NORA_CARD_ZIP_BOMB_DENIED");
  }
  const cdSize = buffer.readUInt32LE(eocdPos + 12);
  const cdOffsetHeader = buffer.readUInt32LE(eocdPos + 16);

  let cdOffset = cdOffsetHeader;
  let offsetShift = 0;
  if (cdOffset + 4 > buffer.length || buffer.readUInt32LE(cdOffset) !== ZIP_CENTRAL_SIGNATURE) {
    const inferredCdOffset = eocdPos - cdSize;
    if (inferredCdOffset >= 0 && inferredCdOffset + 4 <= buffer.length && buffer.readUInt32LE(inferredCdOffset) === ZIP_CENTRAL_SIGNATURE) {
      cdOffset = inferredCdOffset;
      offsetShift = inferredCdOffset - cdOffsetHeader;
    } else {
      throw new NoraRequestError("ZIP central directory offset is invalid.", "NORA_CARD_INVALID");
    }
  }

  const entries = new Map<string, ZipEntryMeta>();
  let cursor = cdOffset;
  let totalUncompressed = 0;

  for (let i = 0; i < totalEntries; i += 1) {
    if (cursor + 46 > buffer.length || buffer.readUInt32LE(cursor) !== ZIP_CENTRAL_SIGNATURE) {
      throw new NoraRequestError("Corrupt ZIP central directory entry.", "NORA_CARD_INVALID");
    }
    const method = buffer.readUInt16LE(cursor + 10);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const uncompressedSize = buffer.readUInt32LE(cursor + 24);
    const nameLen = buffer.readUInt16LE(cursor + 28);
    const extraLen = buffer.readUInt16LE(cursor + 30);
    const commentLen = buffer.readUInt16LE(cursor + 32);
    const localHeaderOffset = buffer.readUInt32LE(cursor + 42) + offsetShift;

    const nameEnd = cursor + 46 + nameLen;
    if (nameEnd + extraLen + commentLen > buffer.length) {
      throw new NoraRequestError("ZIP central directory entry exceeds archive bounds.", "NORA_CARD_INVALID");
    }
    const rawName = buffer.subarray(cursor + 46, nameEnd).toString("utf8");
    const isDir = rawName.endsWith("/") || rawName.endsWith("\\");
    const normalizedName = assertSafeZipEntryPath(rawName);

    if (
      uncompressedSize === 0xffffffff
      || uncompressedSize > MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES
      || totalUncompressed + uncompressedSize > MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES
    ) {
      throw new NoraRequestError("Archive uncompressed size exceeds safety limits (zip-bomb blocked).", "NORA_CARD_ZIP_BOMB_DENIED");
    }
    totalUncompressed += uncompressedSize;

    if (!isDir && normalizedName) {
      entries.set(normalizedName.toLowerCase(), {
        normalizedName,
        method,
        compressedSize,
        uncompressedSize,
        localHeaderOffset,
      });
    }
    cursor = nameEnd + extraLen + commentLen;
  }

  return entries;
}

function extractZipEntryBuffer(buffer: Buffer, entry: ZipEntryMeta, maxBytes = MAX_METADATA_BYTES): Buffer {
  if (entry.uncompressedSize > maxBytes) {
    throw new NoraRequestError("Archive entry exceeds maximum allowed metadata size (zip-bomb blocked).", "NORA_CARD_ZIP_BOMB_DENIED");
  }
  const offset = entry.localHeaderOffset;
  if (offset < 0 || offset + 30 > buffer.length || buffer.readUInt32LE(offset) !== ZIP_LOCAL_SIGNATURE) {
    throw new NoraRequestError("Corrupt ZIP local file header.", "NORA_CARD_INVALID");
  }
  const localNameLen = buffer.readUInt16LE(offset + 26);
  const localExtraLen = buffer.readUInt16LE(offset + 28);
  const dataStart = offset + 30 + localNameLen + localExtraLen;
  const dataEnd = dataStart + entry.compressedSize;
  if (dataEnd > buffer.length) {
    throw new NoraRequestError("ZIP entry data exceeds archive bounds.", "NORA_CARD_INVALID");
  }
  const payload = buffer.subarray(dataStart, dataEnd);
  if (entry.method === 0) {
    if (payload.length > maxBytes) {
      throw new NoraRequestError("Stored ZIP entry exceeds metadata size limit.", "NORA_CARD_ZIP_BOMB_DENIED");
    }
    return payload;
  }
  if (entry.method === 8) {
    try {
      const inflated = zlib.inflateRawSync(payload, { maxOutputLength: maxBytes });
      if (inflated.length > maxBytes) {
        throw new NoraRequestError("Inflated ZIP entry exceeds metadata size limit.", "NORA_CARD_ZIP_BOMB_DENIED");
      }
      return inflated;
    } catch (error) {
      if (error instanceof NoraRequestError) throw error;
      const errCode = (error as { code?: string })?.code;
      if (errCode === "ERR_BUFFER_TOO_LARGE" || error instanceof RangeError) {
        throw new NoraRequestError("Inflated ZIP entry exceeds metadata size limit (zip-bomb blocked).", "NORA_CARD_ZIP_BOMB_DENIED");
      }
      throw new NoraRequestError("Failed to decompress ZIP entry.", "NORA_CARD_INVALID");
    }
  }
  throw new NoraRequestError(`Unsupported ZIP compression method (${entry.method}).`, "NORA_CARD_INVALID");
}

function parseCharxCard(buffer: Buffer): Record<string, unknown> {
  const entries = parseZipEntries(buffer);
  const cardEntry = entries.get("card.json");
  if (!cardEntry) {
    throw new NoraRequestError("CharX archive does not contain card.json.", "NORA_CARD_INVALID");
  }
  const cardBuffer = extractZipEntryBuffer(buffer, cardEntry, MAX_METADATA_BYTES);
  const parsed = JSON.parse(cardBuffer.toString("utf8"));
  if (!isRecord(parsed)) {
    throw new NoraRequestError("CharX card.json is not a valid JSON object.", "NORA_CARD_INVALID");
  }
  return parsed;
}

function parseYamlCard(buffer: Buffer): Record<string, unknown> {
  if (buffer.length > MAX_METADATA_BYTES) {
    throw new NoraRequestError("YAML character card exceeds maximum allowed metadata size.", "NORA_CARD_TOO_LARGE");
  }
  const parsed = YAML.parse(buffer.toString("utf8"));
  if (!isRecord(parsed)) {
    throw new NoraRequestError("YAML character card is not a valid object.", "NORA_CARD_INVALID");
  }
  if (isRecord(parsed.data)) {
    return parsed;
  }
  return {
    spec: typeof parsed.spec === "string" ? parsed.spec : "chara_card_v2",
    name: typeof parsed.name === "string" ? parsed.name : "",
    description: typeof parsed.description === "string" ? parsed.description : (typeof parsed.context === "string" ? parsed.context : ""),
    personality: typeof parsed.personality === "string" ? parsed.personality : "",
    scenario: typeof parsed.scenario === "string" ? parsed.scenario : "",
    first_mes: typeof parsed.first_mes === "string" ? parsed.first_mes : (typeof parsed.greeting === "string" ? parsed.greeting : ""),
    mes_example: typeof parsed.mes_example === "string" ? parsed.mes_example : "",
    data: {
      name: typeof parsed.name === "string" ? parsed.name : "",
      description: typeof parsed.description === "string" ? parsed.description : (typeof parsed.context === "string" ? parsed.context : ""),
      personality: typeof parsed.personality === "string" ? parsed.personality : "",
      scenario: typeof parsed.scenario === "string" ? parsed.scenario : "",
      first_mes: typeof parsed.first_mes === "string" ? parsed.first_mes : (typeof parsed.greeting === "string" ? parsed.greeting : ""),
      mes_example: typeof parsed.mes_example === "string" ? parsed.mes_example : "",
      system_prompt: typeof parsed.system_prompt === "string" ? parsed.system_prompt : "",
      post_history_instructions: typeof parsed.post_history_instructions === "string" ? parsed.post_history_instructions : "",
      creator_notes: typeof parsed.creator_notes === "string" ? parsed.creator_notes : "",
      alternate_greetings: Array.isArray(parsed.alternate_greetings) ? parsed.alternate_greetings : [],
      ...(isRecord(parsed.character_book) ? { character_book: parsed.character_book } : {}),
      extensions: isRecord(parsed.extensions) ? parsed.extensions : {},
    },
  };
}

function parseByafCard(buffer: Buffer): Record<string, unknown> {
  const entries = parseZipEntries(buffer);
  const manifestEntry = entries.get("manifest.json");
  if (!manifestEntry) {
    throw new NoraRequestError("BYAF archive does not contain manifest.json.", "NORA_CARD_INVALID");
  }
  const manifest = JSON.parse(extractZipEntryBuffer(buffer, manifestEntry, MAX_METADATA_BYTES).toString("utf8"));
  if (!isRecord(manifest) || !Array.isArray(manifest.characters) || manifest.characters.length === 0 || typeof manifest.characters[0] !== "string") {
    throw new NoraRequestError("BYAF manifest.json is missing a valid characters array.", "NORA_CARD_INVALID");
  }
  const safeCharPath = assertSafeZipEntryPath(manifest.characters[0]).toLowerCase();
  const charEntry = entries.get(safeCharPath);
  if (!charEntry) {
    throw new NoraRequestError("BYAF archive is missing the referenced character JSON.", "NORA_CARD_INVALID");
  }
  const character = JSON.parse(extractZipEntryBuffer(buffer, charEntry, MAX_METADATA_BYTES).toString("utf8"));
  if (!isRecord(character)) {
    throw new NoraRequestError("BYAF character JSON is not an object.", "NORA_CARD_INVALID");
  }

  const scenarios: Record<string, unknown>[] = [];
  if (Array.isArray(manifest.scenarios)) {
    for (const rawScenarioPath of manifest.scenarios.slice(0, 50)) {
      if (typeof rawScenarioPath !== "string" || !rawScenarioPath.trim()) continue;
      const safeScenarioPath = assertSafeZipEntryPath(rawScenarioPath).toLowerCase();
      const scenarioEntry = entries.get(safeScenarioPath);
      if (!scenarioEntry) continue;
      try {
        const parsedScenario = JSON.parse(extractZipEntryBuffer(buffer, scenarioEntry, MAX_METADATA_BYTES).toString("utf8"));
        if (isRecord(parsedScenario)) scenarios.push(parsedScenario);
      } catch {
        // Skip malformed optional scenario entry
      }
    }
  }

  const firstScenario = scenarios[0] || {};
  const firstMessages = Array.isArray(firstScenario.firstMessages) ? firstScenario.firstMessages : [];
  const firstMesText = isRecord(firstMessages[0]) && typeof firstMessages[0].text === "string" ? firstMessages[0].text : "";
  const altGreetings: string[] = [];
  for (const sc of scenarios.slice(1)) {
    const msgs = Array.isArray(sc.firstMessages) ? sc.firstMessages : [];
    const text = isRecord(msgs[0]) && typeof msgs[0].text === "string" ? msgs[0].text : "";
    if (text && text !== firstMesText && !altGreetings.includes(text)) {
      altGreetings.push(text);
    }
  }

  const loreItems = Array.isArray(character.loreItems) ? character.loreItems.filter(isRecord) : [];
  const bookEntries = loreItems.map((item, idx) => ({
    uid: idx,
    keys: typeof item.key === "string" ? item.key.split(",").map((k) => k.trim()).filter(Boolean) : [],
    content: typeof item.value === "string" ? item.value : "",
    enabled: true,
    insertion_order: idx,
  }));

  return {
    spec: "chara_card_v2",
    spec_version: "2.0",
    data: {
      name: String(character.name || character.displayName || ""),
      description: typeof character.persona === "string" ? character.persona : "",
      personality: "",
      scenario: typeof firstScenario.narrative === "string" ? firstScenario.narrative : "",
      first_mes: firstMesText,
      mes_example: "",
      system_prompt: typeof firstScenario.formattingInstructions === "string" ? firstScenario.formattingInstructions : "",
      post_history_instructions: "",
      alternate_greetings: altGreetings,
      ...(bookEntries.length > 0 ? { character_book: { entries: bookEntries, extensions: {} } } : {}),
      extensions: {},
    },
  };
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

export async function readCardPayload(resolvedFilePath: string): Promise<{
  ext: string;
  rawCard: Record<string, unknown>;
}> {
  const ext = path.extname(resolvedFilePath).toLowerCase();
  if (![".png", ".json", ".charx", ".yaml", ".yml", ".byaf"].includes(ext)) {
    const compressedHint = [".jpg", ".jpeg", ".webp", ".heic", ".heif"].includes(ext)
      ? " Mobile photo uploads often convert PNG cards to JPG/WebP and strip embedded card data — resend the original file via 'Send File'."
      : "";
    throw new NoraRequestError(
      `Card preflight only supports .png, .json, .charx, .yaml/.yml, or .byaf character cards.${compressedHint}`,
      "NORA_CARD_UNSUPPORTED_FORMAT",
    );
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
    } else if (ext === ".charx") {
      rawCard = parseCharxCard(buffer);
    } else if (ext === ".yaml" || ext === ".yml") {
      rawCard = parseYamlCard(buffer);
    } else if (ext === ".byaf") {
      rawCard = parseByafCard(buffer);
    } else {
      const parsed = JSON.parse(buffer.toString("utf8"));
      if (!isRecord(parsed)) throw new Error("JSON card is not an object");
      rawCard = parsed;
    }
  } catch (error) {
    if (error instanceof NoraRequestError) throw error;
    throw new NoraRequestError("Failed to parse character card metadata.", "NORA_CARD_INVALID");
  }
  return { ext, rawCard };
}

export async function parseCardForPreflight(resolvedFilePath: string): Promise<ParsedCardSummary> {
  const { ext, rawCard } = await readCardPayload(resolvedFilePath);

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

  const format: ParsedCardSummary["format"] = ext === ".png"
    ? "png"
    : ext === ".charx"
      ? "charx"
      : (ext === ".yaml" || ext === ".yml")
        ? "yaml"
        : ext === ".byaf"
          ? "byaf"
          : "json";

  const profile = classifyCardProfile(rawCard);

  return {
    spec,
    cardName,
    format,
    cardProfile: profile.cardProfile,
    hasWorldbook: bookEntries.length > 0,
    worldbookEntryCount: bookEntries.length,
    regexScriptCount: regexScripts.length,
    heavyFrontendRegexCount: profile.heavyFrontendRegexCount,
    tavernHelperScriptCount: profile.tavernHelperScriptCount,
    dependencies: [...deps.values()],
  };
}
