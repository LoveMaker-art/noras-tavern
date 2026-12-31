import crypto from "node:crypto";
import { createReadStream } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import readline from "node:readline";
import zlib from "node:zlib";
import type { NoraMcpConfig } from "../config.js";
import { NoraRequestError } from "../errors.js";
import { foldBoundedJson } from "./bounded-fold.js";
import { discoverActiveCharacters } from "./chat-reader.js";
import {
  assertNoUnauthorizedSecrets,
  collectCandidateSecretStrings,
  isApiKeyPlaceholder,
  resolveConnectionPlaceholdersInMemory,
  resolveConnectionTargetInMemory,
  upgradeClawlingHttpUrl,
  validateSafeEndpointUrl,
} from "./connection-config.js";
import {
  type CatalogPluginEntry,
  loadPluginCatalog,
  normalizeRepoSlug,
} from "./plugin-catalog.js";
import { deepRedact, redactSecrets } from "./redact.js";
import { capturePreEditSnapshot, resolveSnapshotStateRoot } from "./snapshots.js";
import {
  atomicWriteTextFile,
  extractGlobalTavernHelperScripts,
  extractTavernHelperScripts,
  type HttpSubset,
  isRecord,
  readStSettings,
} from "./st-helpers.js";

export const LEDGER_DIR_NAME = "nora-ledger";
export const LEDGER_CONFIG_SCHEMA = "nora-story-ledger-config/1";
export const LEDGER_CHAT_SCHEMA = "nora-story-ledger-chat/1";
export const LEDGER_SECRETS_SCHEMA = "nora-story-ledger-secrets/1";
export const SLOW_MAIN_MODEL_THRESHOLD_MS = 25_000;
export const MAX_CHAT_JSONL_BYTES = 256 * 1024 * 1024;
export const LEDGER_FOLLOW_MAIN_MODEL_HINT =
  "诺拉剧情账本当前默认跟随酒馆主模型；可在交差时零压力自然顺带半句（勿逼问、勿抛英文键名）：若同渠道有便宜轻快的小模型，随时报个名字即可免密绑为后台剧情账本副模型省额度。";

const DEFAULT_READ_MAX_CHARS = 10_000;

export interface LedgerModelConfig {
  mode: "follow_main" | "profile" | "custom";
  profileId: string | null;
  profileName: string | null;
  customSource: string;
  customUrl: string | null;
  customModel: string | null;
}

export interface LedgerConfig {
  schema: typeof LEDGER_CONFIG_SCHEMA;
  enabled: boolean;
  keepRecentTurns: number;
  chunkTurns: number;
  l2MergeChunks: number;
  autoMaxChunksPerRun: number;
  characterOverrides: Record<string, { enabled: boolean }>;
  model: LedgerModelConfig;
  updatedAt: string | null;
}

export type LedgerPauseReason = "moderation" | "auth_or_quota" | null;

export type LedgerPhase =
  | "disabled"
  | "auto_yielded"
  | "in_flight"
  | "queued"
  | "paused"
  | "error"
  | "short_chat"
  | "pending_catchup"
  | "ready";

export interface MemoryConflictSource {
  plane: "native_summarize" | "st_extension" | "tavern_helper_global_script" | "tavern_helper_character_script";
  id: string;
  name: string;
  folder?: string;
  scriptName?: string;
}

export interface MemoryConflictInfo {
  conflict: boolean;
  autoYielded: boolean;
  sources: MemoryConflictSource[];
  detail: string | null;
}

export interface LedgerSummary {
  enabled: boolean;
  autoYielded: boolean;
  phase: LedgerPhase;
  coveredEndFloor: number;
  totalFloors: number;
  totalTurns: number;
  minTriggerTurns: number;
  pendingCatchupChunks: number;
  historyFloorOffset: number;
  l1Count: number;
  l2Count: number;
  openThreadsCount: number;
  sceneBrief: string;
  modelMode: "follow_main" | "profile" | "custom";
  avgLatencyMs: number | null;
  slowMainModelHint: boolean;
  memoryConflict: MemoryConflictInfo;
  nativeSummarizeConflict: boolean;
  skippedModerationCount: number;
  moderationPaused: boolean;
  pauseReason: LedgerPauseReason;
  companionHint: string | null;
}

export function buildLedgerCompanionHint(params: {
  enabled: boolean;
  autoYielded: boolean;
  pendingCatchupChunks: number;
  totalFloors: number;
  autoMaxChunksPerRun: number;
  slowMainModelHint: boolean;
  memoryConflictDetail?: string | null;
}): string | null {
  if (params.autoYielded === true) {
    const detail = typeof params.memoryConflictDetail === "string" ? params.memoryConflictDetail.trim() : "";
    return detail || "检测到在役记忆插件/脚本，诺拉剧情账本已自动避让暂停（0 裁剪、0 后台总结）；如需对当前角色改由诺拉接管，可勾选「对当前这张卡生效」或由诺拉单卡开启。";
  }
  if (params.enabled && params.pendingCatchupChunks > 0) {
    const totalFloors = normalizeNonNegInt(params.totalFloors);
    const pendingCatchupChunks = normalizeNonNegInt(params.pendingCatchupChunks);
    const autoMaxChunksPerRun = clampInt(params.autoMaxChunksPerRun, 2, 1, 16);
    return `当前存档共 ${totalFloors} 楼，尚有 ${pendingCatchupChunks} 章早期前文未整理（发新消息默认每轮渐进整理 ${autoMaxChunksPerRun} 章）；先答完玩家正事后，可在末尾自然顺口轻提一句（同段对话最多提 1 次，勿抛英文键名）：也可一键追平前文、零消耗跳过旧历史从当前楼记起，或绑定便宜轻快副模型。`;
  }
  if (params.enabled && params.slowMainModelHint === true) {
    return "当前剧情账本跟随酒馆主模型且单次后台整理耗时偏长；先答完玩家正事后，可在末尾自然顺口轻提一句（同段对话最多提 1 次，勿抛英文键名或毫秒数）：可切换馆内已存快模型或同渠道轻快小模型省时省额度。";
  }
  return null;
}

export interface LedgerReadRequest {
  characterAvatar?: string;
  chatFile?: string;
  maxChars?: number;
}

export interface LedgerManageRequest {
  action: "status" | "set_enabled" | "configure_model" | "rebuild" | "catchup" | "skip_history";
  enabled?: boolean;
  characterAvatar?: string;
  chatFile?: string;
  mode?: "follow_main" | "profile" | "custom";
  profileId?: string;
  profileName?: string;
  customSource?: string;
  customUrl?: string;
  customModel?: string;
  apiKey?: string;
  allowSecretWrite?: boolean;
  keepRecentTurns?: number;
  chunkTurns?: number;
  l2MergeChunks?: number;
  autoMaxChunksPerRun?: number;
  confirm?: boolean;
}

function stripImageExt(value: string): string {
  return value.replace(/\.(?:png|webp|jpe?g|gif)$/i, "");
}

function clampInt(val: unknown, fallback: number, min: number, max: number): number {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(n)));
}

function normalizeNonNegInt(val: unknown): number {
  const n = Number(val);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.floor(n);
}

interface LightChatFloor {
  is_user: boolean;
  is_system: boolean;
}

interface LightChatTurn {
  turnIndex: number;
  startFloor: number;
  endFloor: number;
}

function segmentFloorsIntoTurns(floors: LightChatFloor[]): LightChatTurn[] {
  const turns: LightChatTurn[] = [];
  let current: LightChatTurn | null = null;
  for (let i = 0; i < floors.length; i += 1) {
    const floor = floors[i];
    if (floor.is_system) {
      if (current) current.endFloor = i;
      continue;
    }
    if (floor.is_user) {
      if (current) turns.push(current);
      current = { turnIndex: turns.length, startFloor: i, endFloor: i };
    } else if (current) {
      current.endFloor = i;
    }
  }
  if (current) turns.push(current);
  return turns;
}

async function characterHasAnyChatJsonl(
  userDataRoot: string | undefined,
  characterAvatar: string,
): Promise<boolean> {
  if (!userDataRoot || !characterAvatar) return false;
  const chatsRoot = path.join(path.resolve(userDataRoot), "chats");
  const rootStat = await fs.lstat(chatsRoot).catch(() => null);
  if (!rootStat || rootStat.isSymbolicLink() || !rootStat.isDirectory()) return false;
  const realChatsRoot = await fs.realpath(chatsRoot).catch(() => null);
  if (!realChatsRoot) return false;

  const rawChar = characterAvatar.trim();
  if (!rawChar || rawChar.includes("..") || /[/\\\0]/.test(rawChar)) return false;
  const stem = stripImageExt(rawChar);
  const candidates = stem && stem !== rawChar ? [stem, rawChar] : [rawChar];

  for (const dirName of candidates) {
    const dirPath = path.resolve(realChatsRoot, dirName);
    if (!dirPath.startsWith(realChatsRoot + path.sep)) continue;
    const dirStat = await fs.lstat(dirPath).catch(() => null);
    if (!dirStat || dirStat.isSymbolicLink() || !dirStat.isDirectory()) continue;
    const entries = await fs.readdir(dirPath, { withFileTypes: true }).catch(() => []);
    for (const ent of entries) {
      if (ent.isSymbolicLink() || !ent.isFile() || !ent.name.endsWith(".jsonl") || ent.name.startsWith(".")) {
        continue;
      }
      return true;
    }
  }
  return false;
}

async function readChatFloorsForLedger(
  userDataRoot: string | undefined,
  characterAvatar: string,
  chatFile: string | null,
): Promise<LightChatFloor[] | null> {
  if (!userDataRoot || !characterAvatar || !chatFile) return null;
  const chatsRoot = path.join(path.resolve(userDataRoot), "chats");
  const rootStat = await fs.lstat(chatsRoot).catch(() => null);
  if (!rootStat || rootStat.isSymbolicLink() || !rootStat.isDirectory()) return null;
  const realChatsRoot = await fs.realpath(chatsRoot).catch(() => null);
  if (!realChatsRoot) return null;

  const rawChar = characterAvatar.trim();
  const rawChat = chatFile.trim().replace(/\.jsonl$/i, "");
  if (!rawChar || !rawChat || rawChar.includes("..") || /[/\\\0]/.test(rawChar) || rawChat.includes("..") || /[/\\\0]/.test(rawChat)) {
    return null;
  }
  const stem = stripImageExt(rawChar);
  const candidates = stem && stem !== rawChar ? [stem, rawChar] : [rawChar];

  for (const dirName of candidates) {
    const candidate = path.resolve(realChatsRoot, dirName, `${rawChat}.jsonl`);
    if (!candidate.startsWith(realChatsRoot + path.sep)) continue;
    const dirStat = await fs.lstat(path.dirname(candidate)).catch(() => null);
    if (!dirStat || dirStat.isSymbolicLink() || !dirStat.isDirectory()) continue;
    const fileStat = await fs.lstat(candidate).catch(() => null);
    if (!fileStat || fileStat.isSymbolicLink() || !fileStat.isFile() || fileStat.size > MAX_CHAT_JSONL_BYTES) continue;
    const realFile = await fs.realpath(candidate).catch(() => null);
    if (!realFile || !realFile.startsWith(realChatsRoot + path.sep)) continue;
    const stream = createReadStream(realFile, { encoding: "utf8" });
    const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
    const floors: LightChatFloor[] = [];
    try {
      for await (const line of rl) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const parsed = JSON.parse(trimmed);
          if (isRecord(parsed) && typeof parsed.mes === "string") {
            floors.push({
              is_user: Boolean(parsed.is_user),
              is_system: Boolean(parsed.is_system),
            });
          }
        } catch {
          // ignore malformed line
        }
      }
      return floors;
    } catch {
      continue;
    } finally {
      rl.close();
      stream.destroy();
    }
  }
  return null;
}

function computeLedgerProgressAndPhase(params: {
  config: LedgerConfig;
  enabled: boolean;
  autoYielded?: boolean;
  chatState: Record<string, unknown> | null;
  jsonlFloors: LightChatFloor[] | null;
  moderationPaused: boolean;
  lastError: string | null;
}): {
  phase: LedgerPhase;
  totalFloors: number;
  totalTurns: number;
  minTriggerTurns: number;
  pendingCatchupChunks: number;
  historyFloorOffset: number;
} {
  const { config, enabled, autoYielded = false, chatState, jsonlFloors, moderationPaused, lastError } = params;
  const minTriggerTurns = config.keepRecentTurns + config.chunkTurns;
  const coveredEndFloor = normalizeNonNegInt(chatState?.coveredEndFloor);
  const historyFloorOffset = normalizeNonNegInt(chatState?.historyFloorOffset);
  const floorCutoff = Math.max(coveredEndFloor, historyFloorOffset);
  const digestFloors = Array.isArray(chatState?.floorDigests) ? chatState.floorDigests.length : 0;
  const hasSummaries = Boolean(
    chatState
    && ((Array.isArray(chatState.l1) && chatState.l1.length > 0)
      || (Array.isArray(chatState.l2) && chatState.l2.length > 0)),
  );

  let totalFloors: number;
  let totalTurns: number;
  let pendingCatchupChunks: number;

  if (jsonlFloors && jsonlFloors.length > 0 && (digestFloors === 0 || jsonlFloors.length >= coveredEndFloor)) {
    const turns = segmentFloorsIntoTurns(jsonlFloors);
    totalFloors = Math.max(jsonlFloors.length, digestFloors);
    totalTurns = turns.length;
    const protectedTurnStartIndex = turns.length - config.keepRecentTurns;
    if (protectedTurnStartIndex <= 0) {
      pendingCatchupChunks = 0;
    } else {
      let eligible = 0;
      for (let i = 0; i < protectedTurnStartIndex; i += 1) {
        if (turns[i].startFloor > floorCutoff) eligible += 1;
      }
      pendingCatchupChunks = Math.floor(eligible / config.chunkTurns);
    }
  } else {
    totalFloors = digestFloors;
    totalTurns = Math.floor(Math.max(0, totalFloors - 1) / 2);
    const coveredTurnsApprox = Math.floor(floorCutoff / 2);
    const eligibleApprox = Math.max(0, totalTurns - config.keepRecentTurns - coveredTurnsApprox);
    pendingCatchupChunks = Math.floor(eligibleApprox / config.chunkTurns);
  }

  let phase: LedgerPhase;
  if (autoYielded) {
    phase = "auto_yielded";
  } else if (!enabled) {
    phase = "disabled";
  } else if (moderationPaused) {
    phase = "paused";
  } else if (lastError) {
    phase = "error";
  } else if (pendingCatchupChunks > 0) {
    phase = "pending_catchup";
  } else if (totalTurns < minTriggerTurns && !hasSummaries && historyFloorOffset === 0) {
    phase = "short_chat";
  } else {
    phase = "ready";
  }

  return {
    phase,
    totalFloors,
    totalTurns,
    minTriggerTurns,
    pendingCatchupChunks,
    historyFloorOffset,
  };
}

export function sanitizeLedgerSegment(raw: string, label = "segment"): string {
  const value = String(raw ?? "").trim();
  if (!value || value === "." || value === ".." || value.includes("..") || /[/\\\0\r\n]/.test(value)) {
    throw new NoraRequestError(`Unsafe ledger ${label}: path traversal or separator rejected.`, "NORA_PATH_TRAVERSAL_DENIED");
  }
  const stripped = value.replace(/[<>:"|?*\x00-\x1f]/g, "_").replace(/^\.+/, "");
  if (!stripped || stripped === "." || stripped === "..") {
    throw new NoraRequestError(`Unsafe ledger ${label}: empty after sanitization.`, "NORA_PATH_TRAVERSAL_DENIED");
  }
  if (stripped.length <= 120 && stripped === value) {
    return stripped;
  }
  const hash = crypto.createHash("sha256").update(value, "utf8").digest("hex").slice(0, 10);
  return `${stripped.slice(0, 96)}__${hash}`;
}

export function normalizeLedgerCharacterKey(rawCharacterId: string): string {
  return sanitizeLedgerSegment(rawCharacterId, "characterId");
}

export function normalizeLedgerChatKey(rawChatId: string): string {
  return sanitizeLedgerSegment(String(rawChatId ?? "").trim().replace(/\.jsonl$/i, ""), "chatId");
}

export function normalizeLedgerConfig(raw: unknown): LedgerConfig {
  const src = isRecord(raw) ? raw : {};
  const rawModel = isRecord(src.model) ? src.model : {};
  const rawMode = typeof rawModel.mode === "string" ? rawModel.mode.trim().toLowerCase() : "follow_main";
  const mode: "follow_main" | "profile" | "custom" =
    rawMode === "profile" || rawMode === "custom" ? rawMode : "follow_main";

  const overrides: Record<string, { enabled: boolean }> = {};
  if (isRecord(src.characterOverrides)) {
    for (const [k, v] of Object.entries(src.characterOverrides)) {
      if (!k || k.includes("..") || /[/\\\0]/.test(k)) continue;
      if (isRecord(v) && typeof v.enabled === "boolean") {
        overrides[k] = { enabled: v.enabled };
      } else if (typeof v === "boolean") {
        overrides[k] = { enabled: v };
      }
    }
  }

  return {
    schema: LEDGER_CONFIG_SCHEMA,
    enabled: typeof src.enabled === "boolean" ? src.enabled : true,
    keepRecentTurns: clampInt(src.keepRecentTurns, 10, 2, 50),
    chunkTurns: clampInt(src.chunkTurns, 8, 2, 32),
    l2MergeChunks: clampInt(src.l2MergeChunks, 6, 2, 24),
    autoMaxChunksPerRun: clampInt(src.autoMaxChunksPerRun, 2, 1, 16),
    characterOverrides: overrides,
    model: {
      mode,
      profileId: typeof rawModel.profileId === "string" && rawModel.profileId.trim() ? rawModel.profileId.trim() : null,
      profileName: typeof rawModel.profileName === "string" && rawModel.profileName.trim() ? rawModel.profileName.trim() : null,
      customSource: typeof rawModel.customSource === "string" && rawModel.customSource.trim()
        ? rawModel.customSource.trim().toLowerCase()
        : "custom",
      customUrl: typeof rawModel.customUrl === "string" && rawModel.customUrl.trim() ? rawModel.customUrl.trim() : null,
      customModel: typeof rawModel.customModel === "string" && rawModel.customModel.trim() ? rawModel.customModel.trim() : null,
    },
    updatedAt: typeof src.updatedAt === "string" ? src.updatedAt : null,
  };
}

const DEFAULT_LEDGER_CONFIG: LedgerConfig = normalizeLedgerConfig(null);

export function getCharacterLedgerOverride(cfg: LedgerConfig, characterId: string | null): boolean | null {
  if (!characterId) return null;
  const raw = characterId.trim();
  if (!raw) return null;
  const overrides = cfg.characterOverrides || {};
  const readEntry = (val: unknown): boolean | null => {
    if (typeof val === "boolean") return val;
    if (isRecord(val) && typeof val.enabled === "boolean") return val.enabled;
    return null;
  };
  let safe = "";
  try {
    safe = normalizeLedgerCharacterKey(raw);
  } catch {
    safe = "";
  }
  const stem = stripImageExt(raw);
  const stemPng = stem ? `${stem}.png` : "";

  for (const candidate of [raw, safe, stem, stemPng]) {
    if (!candidate) continue;
    if (Object.prototype.hasOwnProperty.call(overrides, candidate)) {
      const resolved = readEntry(overrides[candidate]);
      if (resolved !== null) return resolved;
    }
  }

  const lowerTargets = new Set<string>();
  for (const candidate of [raw, safe, stem, stemPng]) {
    if (candidate) lowerTargets.add(candidate.toLowerCase());
  }
  for (const [k, v] of Object.entries(overrides)) {
    const kl = k.trim().toLowerCase();
    if (lowerTargets.has(kl)) {
      const resolved = readEntry(v);
      if (resolved !== null) return resolved;
    }
  }
  return null;
}

const OVERLAPPING_MEMORY_COMPAT_SET = new Set([
  "ledger_overlap_choose_one",
  "redundant_or_conflict",
  "needs_server_plugin_unsupported",
]);

const BASELINE_EXTENSION_FOLDER_SET = new Set([
  "js-slash-runner",
  "st-prompt-template",
  "advanced-preset",
  "nora-story-ledger",
]);

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const MAX_PNG_CARD_BYTES = 32 * 1024 * 1024;
const MAX_PNG_METADATA_BYTES = 8 * 1024 * 1024;

function escapeRegExpStr(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function hasCjk(text: string): boolean {
  return /[\u4e00-\u9fff]/.test(text);
}

function normalizeIdKey(value: string): string {
  return value.trim().toLowerCase().replace(/[-\s]+/g, "_");
}

function matchesAsciiBoundaryToken(haystackLower: string, tokenRaw: string): boolean {
  const token = tokenRaw.trim().toLowerCase();
  if (!token) return false;
  return new RegExp(`(?:^|[^a-z0-9])${escapeRegExpStr(token)}(?:$|[^a-z0-9])`, "i").test(haystackLower);
}

function isDisabledExt(disabledSetLower: Set<string>, folderName: string): boolean {
  const lower = folderName.trim().toLowerCase();
  if (!lower) return false;
  return disabledSetLower.has(lower) || disabledSetLower.has(`third-party/${lower}`);
}

function matchInstalledExtensionToCatalog(
  folderName: string,
  manifestObj: Record<string, unknown>,
  overlappingEntries: readonly CatalogPluginEntry[],
): CatalogPluginEntry | null {
  const folderLower = folderName.trim().toLowerCase();
  const folderNorm = normalizeIdKey(folderName);
  const displayName = typeof manifestObj.display_name === "string" ? manifestObj.display_name.trim() : "";
  const displayLower = displayName.toLowerCase();
  const manifestUrl = typeof manifestObj.homePage === "string"
    ? manifestObj.homePage
    : (typeof manifestObj.repository === "string" ? manifestObj.repository : "");
  const manifestUrlSlug = normalizeRepoSlug(manifestUrl);

  for (const entry of overlappingEntries) {
    if (manifestUrlSlug && entry.repoSlug && manifestUrlSlug === entry.repoSlug) {
      return entry;
    }
    const idLower = entry.id.toLowerCase();
    const repoLower = entry.repoName.toLowerCase();
    if (
      folderLower === idLower
      || folderLower === repoLower
      || folderNorm === normalizeIdKey(entry.id)
      || folderNorm === normalizeIdKey(entry.repoName)
    ) {
      return entry;
    }
    for (const alias of entry.aliases) {
      if (folderLower === alias.toLowerCase()) return entry;
    }
    if (displayLower) {
      if (displayLower === idLower || displayLower === repoLower || displayLower === entry.name.toLowerCase()) {
        return entry;
      }
      if (repoLower.length >= 4 && matchesAsciiBoundaryToken(displayLower, repoLower)) {
        return entry;
      }
      for (const alias of entry.aliases) {
        const aliasTrim = alias.trim();
        if (!aliasTrim) continue;
        if (hasCjk(aliasTrim)) {
          if (aliasTrim.length >= 2 && displayName.includes(aliasTrim)) return entry;
        } else if (aliasTrim.length >= 4 && matchesAsciiBoundaryToken(displayLower, aliasTrim)) {
          return entry;
        }
      }
    }
  }
  return null;
}

function isExtensionInternallyDisabled(
  extSettings: Record<string, unknown>,
  folderName: string,
  entry: CatalogPluginEntry,
): boolean {
  const candidateKeys = new Set<string>([
    normalizeIdKey(folderName),
    normalizeIdKey(entry.id),
    normalizeIdKey(entry.repoName),
  ]);
  for (const alias of entry.aliases) {
    if (!hasCjk(alias) && alias.trim().length >= 3) {
      candidateKeys.add(normalizeIdKey(alias));
    }
  }
  for (const [k, v] of Object.entries(extSettings)) {
    if (!isRecord(v)) continue;
    if (!candidateKeys.has(normalizeIdKey(k))) continue;
    if (v.enabled === false || v.is_enabled === false) return true;
  }
  return false;
}

function matchScriptToOverlappingCatalog(
  script: { name: string; content: string },
  overlappingEntries: readonly CatalogPluginEntry[],
): CatalogPluginEntry | null {
  const name = (script.name || "").trim();
  const nameLower = name.toLowerCase();
  const content = script.content || "";
  const contentLower = content.toLowerCase();

  for (const entry of overlappingEntries) {
    if (entry.scriptBundleUrl && contentLower.includes(entry.scriptBundleUrl.toLowerCase())) {
      return entry;
    }
    if (entry.repoSlug && (contentLower.includes(entry.repoSlug) || nameLower.includes(entry.repoSlug))) {
      return entry;
    }
    if (nameLower) {
      if (
        matchesAsciiBoundaryToken(nameLower, entry.id)
        || matchesAsciiBoundaryToken(nameLower, entry.repoName)
        || nameLower.includes(entry.name.toLowerCase())
      ) {
        return entry;
      }
      for (const alias of entry.aliases) {
        const aliasTrim = alias.trim();
        if (!aliasTrim) continue;
        if (hasCjk(aliasTrim)) {
          if (aliasTrim.length >= 2 && name.includes(aliasTrim)) return entry;
        } else if (aliasTrim.length >= 3 && matchesAsciiBoundaryToken(nameLower, aliasTrim)) {
          return entry;
        }
      }
    }
    if (contentLower) {
      if (
        (entry.repoName.length >= 7 || entry.repoName.includes("-"))
        && matchesAsciiBoundaryToken(contentLower, entry.repoName)
      ) {
        return entry;
      }
      for (const alias of entry.aliases) {
        const aliasTrim = alias.trim();
        if (!aliasTrim) continue;
        if (hasCjk(aliasTrim)) {
          if (aliasTrim.length >= 4 && content.includes(aliasTrim)) return entry;
        } else if ((aliasTrim.length >= 7 || aliasTrim.includes("-")) && matchesAsciiBoundaryToken(contentLower, aliasTrim)) {
          return entry;
        }
      }
    }
  }
  return null;
}

function decodePngTextChunk(type: string, data: Buffer): { keyword: string; value: string } | null {
  const nullIdx = data.indexOf(0);
  if (nullIdx <= 0 || nullIdx > 80) return null;
  const keyword = data.subarray(0, nullIdx).toString("latin1");
  if (type === "tEXt") {
    return { keyword, value: data.subarray(nullIdx + 1).toString("latin1") };
  }
  if (type === "zTXt") {
    if (nullIdx + 2 >= data.length || data[nullIdx + 1] !== 0) return null;
    const inflated = zlib.inflateSync(data.subarray(nullIdx + 2), { maxOutputLength: MAX_PNG_METADATA_BYTES });
    return { keyword, value: inflated.toString("utf8") };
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

async function readLocalCharacterCardFallback(
  userDataRoot: string | undefined,
  characterAvatar: string,
): Promise<Record<string, unknown> | null> {
  if (!userDataRoot || !characterAvatar) return null;
  const raw = characterAvatar.trim();
  if (!raw || raw === "." || raw === ".." || raw.includes("..") || /[/\\\0\r\n]/.test(raw)) return null;
  const charsDir = path.join(path.resolve(userDataRoot), "characters");
  const dirStat = await fs.lstat(charsDir).catch(() => null);
  if (!dirStat || dirStat.isSymbolicLink() || !dirStat.isDirectory()) return null;
  const realCharsDir = await fs.realpath(charsDir).catch(() => null);
  if (!realCharsDir) return null;

  const stem = stripImageExt(raw);
  const candidates = Array.from(new Set([raw, `${stem}.png`, `${stem}.json`]));
  for (const name of candidates) {
    if (!name || name.includes("..") || /[/\\\0]/.test(name)) continue;
    const candidate = path.resolve(realCharsDir, name);
    if (!candidate.startsWith(realCharsDir + path.sep)) continue;
    const st = await fs.lstat(candidate).catch(() => null);
    if (!st || st.isSymbolicLink() || !st.isFile() || st.size > MAX_PNG_CARD_BYTES) continue;
    try {
      if (name.toLowerCase().endsWith(".json")) {
        const parsed = JSON.parse(await fs.readFile(candidate, "utf8"));
        if (isRecord(parsed)) return parsed;
        continue;
      }
      const buf = await fs.readFile(candidate);
      if (buf.length < 24 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) continue;
      let ccv3Raw: string | null = null;
      let charaRaw: string | null = null;
      let offset = 8;
      while (offset + 12 <= buf.length) {
        const length = buf.readUInt32BE(offset);
        const type = buf.subarray(offset + 4, offset + 8).toString("latin1");
        const dataStart = offset + 8;
        const dataEnd = dataStart + length;
        if (dataEnd + 4 > buf.length) break;
        if (type === "tEXt" || type === "zTXt" || type === "iTXt") {
          try {
            const decoded = decodePngTextChunk(type, buf.subarray(dataStart, dataEnd));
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

function buildMemoryConflictDetail(
  sources: readonly MemoryConflictSource[],
  options: { autoYielded?: boolean; explicitTakeover?: boolean } = {},
): string | null {
  if (sources.length === 0) return null;
  const names = Array.from(new Set(sources.map((s) => s.name).filter(Boolean)));
  const label = names.join("、");
  if (options.autoYielded) {
    return `检测到在役记忆插件/脚本「${label}」，诺拉剧情账本已自动避让暂停（0 裁剪、0 后台总结）；如需对当前角色使用诺拉账本，可勾选「对当前这张卡生效」手动接管。`;
  }
  if (options.explicitTakeover) {
    return `检测到在役记忆插件/脚本「${label}」同时开启，当前角色已手动开启诺拉剧情账本接管；双开可能导致重复总结与额外 token 消耗，请注意按需取舍。`;
  }
  return `检测到在役记忆插件/脚本「${label}」处于开启状态。`;
}

export async function detectActiveMemoryConflict(params: {
  userDataRoot?: string;
  settings: Record<string, unknown> | null;
  characterAvatar?: string | null;
  characterCard?: Record<string, unknown> | null;
  http?: HttpSubset;
  hermesHome?: string | null;
}): Promise<{
  conflict: boolean;
  sources: MemoryConflictSource[];
  detail: string | null;
  nativeSummarizeConflict: boolean;
  nativeSummarizeConflictDetail: string | null;
}> {
  const nativeSummarize = detectNativeSummarizeConflictFromSettings(params.settings);
  const sources: MemoryConflictSource[] = [];
  const seen = new Set<string>();
  const addSource = (src: MemoryConflictSource): void => {
    const key = `${src.plane}::${src.id}`;
    if (seen.has(key)) return;
    seen.add(key);
    sources.push(src);
  };

  // Plane 1: Built-in ST Summarize
  if (nativeSummarize.conflict) {
    addSource({
      plane: "native_summarize",
      id: "native_summarize",
      name: "原版内置总结（Summarize）",
    });
  }

  const extSettings = params.settings && isRecord(params.settings.extension_settings)
    ? params.settings.extension_settings
    : {};
  const disabledRaw = Array.isArray(extSettings.disabledExtensions) ? extSettings.disabledExtensions : [];
  const disabledSetLower = new Set<string>(
    disabledRaw.filter((x): x is string => typeof x === "string" && x.trim().length > 0).map((x) => x.trim().toLowerCase()),
  );

  const catalogEntries = await loadPluginCatalog({ hermesHome: params.hermesHome });
  const overlappingEntries = catalogEntries.filter((entry) => OVERLAPPING_MEMORY_COMPAT_SET.has(entry.compat));

  if (overlappingEntries.length > 0) {
    // Plane 2: Installed & enabled ST extensions under default-user/extensions/ (and fallback third-party/)
    if (params.userDataRoot) {
      const extensionsRoot = path.join(path.resolve(params.userDataRoot), "extensions");
      const scanExtDir = async (baseDir: string): Promise<void> => {
        const st = await fs.lstat(baseDir).catch(() => null);
        if (!st || st.isSymbolicLink() || !st.isDirectory()) return;
        const dirEntries = await fs.readdir(baseDir, { withFileTypes: true }).catch(() => []);
        for (const ent of dirEntries) {
          if (!ent.name || ent.name.startsWith(".") || ent.isSymbolicLink()) continue;
          const folderPath = path.join(baseDir, ent.name);
          const fst = await fs.lstat(folderPath).catch(() => null);
          if (!fst || fst.isSymbolicLink() || !fst.isDirectory()) continue;
          if (ent.name === "third-party" && baseDir === extensionsRoot) {
            await scanExtDir(folderPath);
            continue;
          }
          if (BASELINE_EXTENSION_FOLDER_SET.has(ent.name.toLowerCase())) continue;
          if (isDisabledExt(disabledSetLower, ent.name)) continue;

          const manifestPath = path.join(folderPath, "manifest.json");
          const mst = await fs.lstat(manifestPath).catch(() => null);
          if (!mst || mst.isSymbolicLink() || !mst.isFile()) continue;
          let manifestObj: Record<string, unknown> | null = null;
          try {
            const parsed = JSON.parse(await fs.readFile(manifestPath, "utf8"));
            if (isRecord(parsed)) manifestObj = parsed;
          } catch {
            continue;
          }
          if (!manifestObj) continue;

          const matched = matchInstalledExtensionToCatalog(ent.name, manifestObj, overlappingEntries);
          if (!matched) continue;
          if (isExtensionInternallyDisabled(extSettings, ent.name, matched)) continue;

          addSource({
            plane: "st_extension",
            id: matched.id,
            name: matched.name,
            folder: ent.name,
          });
        }
      };
      await scanExtDir(extensionsRoot);
    }

    // Plane 3: Active TavernHelper global scripts & allowlisted character scripts (when JS-Slash-Runner is enabled)
    if (!isDisabledExt(disabledSetLower, "JS-Slash-Runner")) {
      const th = isRecord(extSettings.tavern_helper) ? extSettings.tavern_helper : null;
      const thScript = th && isRecord(th.script) ? th.script : null;
      if (thScript?.enabled !== false) {
        const thEnabled = thScript && isRecord(thScript.enabled) ? thScript.enabled : {};

        if (thEnabled.global !== false && th) {
          const globalScripts = extractGlobalTavernHelperScripts(th).filter((s) => s.enabled);
          for (const script of globalScripts) {
            const matched = matchScriptToOverlappingCatalog(script, overlappingEntries);
            if (matched) {
              addSource({
                plane: "tavern_helper_global_script",
                id: matched.id,
                name: matched.name,
                ...(script.name ? { scriptName: script.name } : {}),
              });
            }
          }
        }

        if (params.characterAvatar && Array.isArray(thEnabled.characters) && thEnabled.characters.length > 0) {
          const rawChar = params.characterAvatar.trim();
          const stem = stripImageExt(rawChar);
          const allowSet = new Set(
            thEnabled.characters.filter((c): c is string => typeof c === "string" && c.trim().length > 0).map((c) => c.trim()),
          );
          const isCharAllowlisted = allowSet.has(rawChar) || (stem.length > 0 && (allowSet.has(stem) || allowSet.has(`${stem}.png`)));
          if (isCharAllowlisted) {
            let cardObj: Record<string, unknown> | null = params.characterCard ?? null;
            if (!cardObj && params.http) {
              const fetched = await params.http.post("/api/characters/get", { avatar_url: rawChar }).catch(() => null);
              if (isRecord(fetched)) cardObj = fetched;
            }
            if (!cardObj) {
              cardObj = await readLocalCharacterCardFallback(params.userDataRoot, rawChar);
            }
            if (cardObj) {
              const cardData = isRecord(cardObj.data) ? cardObj.data : cardObj;
              const cardExts = isRecord(cardData.extensions)
                ? cardData.extensions
                : (isRecord(cardObj.extensions) ? cardObj.extensions : null);
              if (cardExts) {
                const charScripts = extractTavernHelperScripts(cardExts).filter((s) => s.enabled);
                for (const script of charScripts) {
                  const matched = matchScriptToOverlappingCatalog(script, overlappingEntries);
                  if (matched) {
                    addSource({
                      plane: "tavern_helper_character_script",
                      id: matched.id,
                      name: matched.name,
                      ...(script.name ? { scriptName: script.name } : {}),
                    });
                  }
                }
              }
            }
          }
        }
      }
    }
  }

  return {
    conflict: sources.length > 0,
    sources,
    detail: buildMemoryConflictDetail(sources),
    nativeSummarizeConflict: nativeSummarize.conflict,
    nativeSummarizeConflictDetail: nativeSummarize.detail,
  };
}

function evaluateEffectiveLedgerState(
  cfg: LedgerConfig,
  characterAvatar: string | null,
  detected: Awaited<ReturnType<typeof detectActiveMemoryConflict>>,
): {
  enabled: boolean;
  autoYielded: boolean;
  explicitOverride: boolean | null;
  memoryConflict: MemoryConflictInfo;
  nativeSummarizeConflict: boolean;
  nativeSummarizeConflictDetail: string | null;
} {
  const explicitOverride = getCharacterLedgerOverride(cfg, characterAvatar);
  const disabledByConfig = !cfg.enabled || explicitOverride === false;
  const autoYielded = !disabledByConfig && explicitOverride === null && detected.conflict;
  const enabled = !disabledByConfig && !autoYielded;
  const explicitTakeover = !disabledByConfig && explicitOverride === true && detected.conflict;
  return {
    enabled,
    autoYielded,
    explicitOverride,
    memoryConflict: {
      conflict: detected.conflict,
      autoYielded,
      sources: detected.sources,
      detail: buildMemoryConflictDetail(detected.sources, { autoYielded, explicitTakeover }),
    },
    nativeSummarizeConflict: detected.nativeSummarizeConflict,
    nativeSummarizeConflictDetail: detected.nativeSummarizeConflictDetail,
  };
}

async function assertNoSymlinkChain(rootDir: string, targetPath: string): Promise<void> {
  const absRoot = path.resolve(rootDir);
  const absTarget = path.resolve(targetPath);
  if (absTarget !== absRoot && !absTarget.startsWith(absRoot + path.sep)) {
    throw new NoraRequestError("Unsafe ledger path outside root.", "NORA_PATH_TRAVERSAL_DENIED");
  }
  const rootStat = await fs.lstat(absRoot).catch((e: NodeJS.ErrnoException) => (e.code === "ENOENT" ? null : Promise.reject(e)));
  if (rootStat?.isSymbolicLink()) {
    throw new NoraRequestError("Symlink directory is forbidden for nora-ledger.", "NORA_PATH_TRAVERSAL_DENIED");
  }
  const rel = path.relative(absRoot, absTarget);
  if (!rel) return;
  let cursor = absRoot;
  for (const part of rel.split(path.sep)) {
    if (!part || part === "." || part === "..") {
      throw new NoraRequestError("Unsafe path segment in nora-ledger.", "NORA_PATH_TRAVERSAL_DENIED");
    }
    cursor = path.join(cursor, part);
    const st = await fs.lstat(cursor).catch((e: NodeJS.ErrnoException) => (e.code === "ENOENT" ? null : Promise.reject(e)));
    if (!st) break;
    if (st.isSymbolicLink()) {
      throw new NoraRequestError(`Symlink path is forbidden in nora-ledger: ${part}`, "NORA_PATH_TRAVERSAL_DENIED");
    }
  }
}

async function readLedgerJsonFile(
  ledgerRoot: string,
  filePath: string,
  options: { strict?: boolean } = {},
): Promise<Record<string, unknown> | null> {
  await assertNoSymlinkChain(ledgerRoot, filePath);
  const st = await fs.lstat(filePath).catch((e: NodeJS.ErrnoException) => (e.code === "ENOENT" ? null : Promise.reject(e)));
  if (!st) return null;
  if (st.isSymbolicLink() || !st.isFile()) {
    throw new NoraRequestError("Symlink or non-file rejected in nora-ledger.", "NORA_PATH_TRAVERSAL_DENIED");
  }
  try {
    const parsed = JSON.parse(await fs.readFile(filePath, "utf8"));
    if (isRecord(parsed)) return parsed;
    if (options.strict) {
      throw new NoraRequestError("Ledger JSON file must be an object.", "NORA_INVALID_STATE");
    }
    return null;
  } catch (err) {
    if (options.strict) throw err;
    return null;
  }
}

async function writeLedgerJsonFile(ledgerRoot: string, filePath: string, payload: unknown): Promise<void> {
  await assertNoSymlinkChain(ledgerRoot, filePath);
  await fs.mkdir(path.dirname(filePath), { recursive: true, mode: 0o700 });
  await assertNoSymlinkChain(ledgerRoot, filePath);
  await atomicWriteTextFile(filePath, `${JSON.stringify(payload, null, 2)}\n`, 0o600);
}

function getLedgerRoot(config: { stateRoot?: string; userDataRoot?: string }): string {
  if (typeof config.stateRoot === "string" && config.stateRoot.trim()) {
    return path.join(path.resolve(config.stateRoot), LEDGER_DIR_NAME);
  }
  if (typeof config.userDataRoot === "string" && config.userDataRoot.trim()) {
    const resolvedUser = path.resolve(config.userDataRoot);
    const parent = path.basename(resolvedUser) === "default-user" ? path.dirname(resolvedUser) : resolvedUser;
    const base = path.basename(parent);
    const inferredRoot = base === "vanilla-st" || base === "native" ? path.dirname(parent) : parent;
    return path.join(inferredRoot, LEDGER_DIR_NAME);
  }
  return path.join(resolveSnapshotStateRoot(config), LEDGER_DIR_NAME);
}

export function detectNativeSummarizeConflictFromSettings(
  settings: Record<string, unknown> | null,
): { conflict: boolean; detail: string | null } {
  const ext = settings && isRecord(settings.extension_settings) ? settings.extension_settings : null;
  const disabledExts = Array.isArray(ext?.disabledExtensions) ? ext.disabledExtensions : [];
  if (disabledExts.includes("memory")) return { conflict: false, detail: null };
  const mem = ext && isRecord(ext.memory) ? ext.memory : null;
  if (!mem) return { conflict: false, detail: null };
  const frozen = mem.memoryFrozen === true || mem.memory_frozen === true;
  if (frozen) return { conflict: false, detail: null };
  const source = typeof mem.source === "string" ? mem.source.trim().toLowerCase() : "";
  if (source !== "main" && source !== "webllm") return { conflict: false, detail: null };
  const hasExplicitInterval =
    mem.promptInterval !== undefined
    || mem.wordsInterval !== undefined
    || mem.promptForceWords !== undefined;
  const promptInterval = mem.promptInterval !== undefined
    ? Number(mem.promptInterval)
    : (hasExplicitInterval ? 0 : 10);
  const wordsInterval = Number(mem.wordsInterval ?? mem.promptForceWords ?? 0);
  const active = (Number.isFinite(promptInterval) && promptInterval > 0)
    || (Number.isFinite(wordsInterval) && wordsInterval > 0);
  if (active) {
    return {
      conflict: true,
      detail: "检测到原版 SillyTavern 内置「总结（Summarize）」也处于开启状态，双开可能导致重复总结与额外 token 消耗。",
    };
  }
  return { conflict: false, detail: null };
}

async function readLocalSettingsFallback(userDataRoot: string): Promise<Record<string, unknown> | null> {
  try {
    const filePath = path.join(userDataRoot, "settings.json");
    const st = await fs.lstat(filePath);
    if (st.isSymbolicLink() || !st.isFile()) return null;
    const parsed = JSON.parse(await fs.readFile(filePath, "utf8"));
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

async function readStSettingsObject(
  http: HttpSubset | undefined,
  userDataRoot: string | undefined,
): Promise<Record<string, unknown> | null> {
  if (http) {
    try {
      const res = await readStSettings(http);
      if (res && isRecord(res.settings)) return res.settings;
    } catch {
      // fallback to disk
    }
  }
  return userDataRoot ? readLocalSettingsFallback(userDataRoot) : null;
}

async function readLedgerConfigAndSecretStatus(
  ledgerRoot: string,
  options: { strictConfig?: boolean } = {},
): Promise<{
  config: LedgerConfig;
  hasCustomApiKey: boolean;
}> {
  const rawCfg = options.strictConfig
    ? await readLedgerJsonFile(ledgerRoot, path.join(ledgerRoot, "config.json"), { strict: true })
    : await readLedgerJsonFile(ledgerRoot, path.join(ledgerRoot, "config.json")).catch(() => null);
  const config = normalizeLedgerConfig(rawCfg);
  let hasCustomApiKey = false;
  try {
    const rawSec = await readLedgerJsonFile(ledgerRoot, path.join(ledgerRoot, "secrets.json"));
    hasCustomApiKey = Boolean(rawSec && typeof rawSec.customApiKey === "string" && rawSec.customApiKey.trim().length > 0);
  } catch {
    hasCustomApiKey = false;
  }
  return { config, hasCustomApiKey };
}

export async function evaluateLedgerFollowMainModelHint(params: {
  stateRoot?: string;
  userDataRoot?: string;
  hermesHome?: string | null;
  settings?: Record<string, unknown> | null;
  http?: HttpSubset;
  profileName?: string | null;
}): Promise<string | null> {
  if (typeof params.profileName === "string" && /^ClawNest\s*平台默认/i.test(params.profileName.trim())) {
    return null;
  }

  let cfg: LedgerConfig;
  if ((params.stateRoot && params.stateRoot.trim()) || (params.userDataRoot && params.userDataRoot.trim())) {
    try {
      const ledgerRoot = getLedgerRoot({ stateRoot: params.stateRoot, userDataRoot: params.userDataRoot });
      const loaded = await readLedgerConfigAndSecretStatus(ledgerRoot, { strictConfig: true });
      cfg = loaded.config;
    } catch {
      return null;
    }
  } else {
    cfg = DEFAULT_LEDGER_CONFIG;
  }

  const resolvedSettings = params.settings !== undefined
    ? params.settings
    : ((params.http || params.userDataRoot)
      ? await readStSettingsObject(params.http, params.userDataRoot)
      : null);

  const detectedConflict = await detectActiveMemoryConflict({
    userDataRoot: params.userDataRoot,
    settings: resolvedSettings,
    http: params.http,
    hermesHome: params.hermesHome,
  });
  const effective = evaluateEffectiveLedgerState(cfg, null, detectedConflict);
  if (effective.enabled === true && !effective.autoYielded && cfg.model.mode === "follow_main") {
    return LEDGER_FOLLOW_MAIN_MODEL_HINT;
  }
  return null;
}

async function findChatLedgerState(
  ledgerRoot: string,
  characterAvatar: string,
  chatFile: string | null,
): Promise<{ chatState: Record<string, unknown> | null; resolvedChatId: string | null; storageCharKey: string }> {
  const primaryCharKey = normalizeLedgerCharacterKey(characterAvatar);
  const stem = stripImageExt(characterAvatar);
  const fallbackCharKey = stem && stem !== characterAvatar ? normalizeLedgerCharacterKey(stem) : null;
  const charKeys = fallbackCharKey ? [primaryCharKey, fallbackCharKey] : [primaryCharKey];

  if (chatFile) {
    const chatKey = normalizeLedgerChatKey(chatFile);
    for (const cKey of charKeys) {
      const filePath = path.join(ledgerRoot, cKey, `${chatKey}.json`);
      const data = await readLedgerJsonFile(ledgerRoot, filePath).catch(() => null);
      if (data) {
        return { chatState: data, resolvedChatId: chatKey, storageCharKey: cKey };
      }
    }
    return { chatState: null, resolvedChatId: chatKey, storageCharKey: primaryCharKey };
  }

  // No explicit chatFile: pick newest ledger JSON under character directory
  let best: { data: Record<string, unknown>; chatId: string; cKey: string; mtimeMs: number } | null = null;
  for (const cKey of charKeys) {
    const dir = path.join(ledgerRoot, cKey);
    const st = await fs.lstat(dir).catch(() => null);
    if (!st || st.isSymbolicLink() || !st.isDirectory()) continue;
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const ent of entries) {
      if (ent.isSymbolicLink() || !ent.isFile() || !ent.name.endsWith(".json") || ent.name.startsWith(".")) continue;
      const fp = path.join(dir, ent.name);
      const fst = await fs.lstat(fp).catch(() => null);
      if (!fst || fst.isSymbolicLink() || !fst.isFile()) continue;
      const data = await readLedgerJsonFile(ledgerRoot, fp).catch(() => null);
      if (!data) continue;
      if (!best || fst.mtimeMs > best.mtimeMs) {
        best = { data, chatId: ent.name.slice(0, -".json".length), cKey, mtimeMs: fst.mtimeMs };
      }
    }
  }
  if (best) {
    return { chatState: best.data, resolvedChatId: best.chatId, storageCharKey: best.cKey };
  }
  return { chatState: null, resolvedChatId: null, storageCharKey: primaryCharKey };
}

function countSkippedModerationNodes(chatState: Record<string, unknown> | null): number {
  if (!chatState) return 0;
  let count = 0;
  for (const list of [chatState.l1, chatState.archivedL1]) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (isRecord(item) && item.status === "skipped_moderation") {
        count += 1;
      }
    }
  }
  return count;
}

function normalizePauseReason(value: unknown): LedgerPauseReason {
  return value === "moderation" || value === "auth_or_quota" ? value : null;
}

function buildSanitizedModelMeta(
  rawMeta: unknown,
  effectiveMode: "follow_main" | "profile" | "custom",
  chatState: Record<string, unknown> | null = null,
): Record<string, unknown> {
  const src = isRecord(rawMeta) ? rawMeta : {};
  const avgLatencyMs = typeof src.avgLatencyMs === "number" && Number.isFinite(src.avgLatencyMs) ? Math.round(src.avgLatencyMs) : null;
  const lastLatencyMs = typeof src.lastLatencyMs === "number" && Number.isFinite(src.lastLatencyMs) ? Math.round(src.lastLatencyMs) : null;
  const totalCalls = typeof src.totalCalls === "number" && Number.isFinite(src.totalCalls) ? Math.max(0, Math.floor(src.totalCalls)) : 0;
  const lastError = typeof src.lastError === "string" && src.lastError.trim()
    ? redactSecrets(src.lastError).slice(0, 260)
    : null;
  const slowMainModelHint = effectiveMode === "follow_main"
    && avgLatencyMs !== null
    && avgLatencyMs >= SLOW_MAIN_MODEL_THRESHOLD_MS;
  const countedSkips = countSkippedModerationNodes(chatState);
  const metaSkips = typeof src.skippedModerationCount === "number" && Number.isFinite(src.skippedModerationCount)
    ? Math.max(0, Math.floor(src.skippedModerationCount))
    : 0;
  const skippedModerationCount = countedSkips > 0 ? countedSkips : metaSkips;
  const moderationPaused = src.moderationPaused === true;
  const pauseReason = normalizePauseReason(src.pauseReason);

  return {
    mode: typeof src.mode === "string" ? src.mode : effectiveMode,
    source: typeof src.source === "string" ? src.source : null,
    model: typeof src.model === "string" ? src.model : null,
    lastLatencyMs,
    avgLatencyMs,
    totalCalls,
    lastError,
    lastCompressedAt: typeof src.lastCompressedAt === "string" ? src.lastCompressedAt : null,
    slowMainModelHint,
    skippedModerationCount,
    moderationPaused,
    pauseReason,
  };
}

/**
 * Lightweight zero-LLM summary attached to single-card `st.play.snapshot`.
 */
export async function buildLedgerSummaryForPlaySnapshot(
  config: { stateRoot?: string; userDataRoot?: string; hermesHome?: string | null },
  settings: Record<string, unknown> | null,
  characterAvatar: string,
  chatFile: string | null,
  characterCard: Record<string, unknown> | null = null,
): Promise<LedgerSummary> {
  const ledgerRoot = getLedgerRoot(config);
  const [{ config: ledgerCfg }, detectedConflict] = await Promise.all([
    readLedgerConfigAndSecretStatus(ledgerRoot),
    detectActiveMemoryConflict({
      userDataRoot: config.userDataRoot,
      settings,
      characterAvatar,
      characterCard,
      hermesHome: config.hermesHome,
    }),
  ]);
  const effective = evaluateEffectiveLedgerState(ledgerCfg, characterAvatar, detectedConflict);
  const hasAnyChatOnDisk = chatFile !== null
    || await characterHasAnyChatJsonl(config.userDataRoot, characterAvatar);
  const { chatState, resolvedChatId } = hasAnyChatOnDisk
    ? await findChatLedgerState(ledgerRoot, characterAvatar, chatFile)
    : { chatState: null, resolvedChatId: null };
  const effectiveChatFile = chatFile || (resolvedChatId ? `${resolvedChatId}.jsonl` : null);
  const jsonlFloors = await readChatFloorsForLedger(config.userDataRoot, characterAvatar, effectiveChatFile);

  const rawLedger = chatState && isRecord(chatState.ledger) ? chatState.ledger : {};
  const meta = buildSanitizedModelMeta(chatState?.modelMeta, ledgerCfg.model.mode, chatState);
  const rawScene = typeof rawLedger.scene_brief === "string" ? redactSecrets(rawLedger.scene_brief).trim() : "";
  const progress = computeLedgerProgressAndPhase({
    config: ledgerCfg,
    enabled: effective.enabled,
    autoYielded: effective.autoYielded,
    chatState,
    jsonlFloors,
    moderationPaused: meta.moderationPaused === true,
    lastError: typeof meta.lastError === "string" ? meta.lastError : null,
  });

  return {
    enabled: effective.enabled,
    autoYielded: effective.autoYielded,
    phase: progress.phase,
    coveredEndFloor: normalizeNonNegInt(chatState?.coveredEndFloor),
    totalFloors: progress.totalFloors,
    totalTurns: progress.totalTurns,
    minTriggerTurns: progress.minTriggerTurns,
    pendingCatchupChunks: progress.pendingCatchupChunks,
    historyFloorOffset: progress.historyFloorOffset,
    l1Count: Array.isArray(chatState?.l1) ? chatState.l1.length : 0,
    l2Count: Array.isArray(chatState?.l2) ? chatState.l2.length : 0,
    openThreadsCount: Array.isArray(rawLedger.open_threads) ? rawLedger.open_threads.length : 0,
    sceneBrief: rawScene.length <= 120 ? rawScene : `${rawScene.slice(0, 119)}…`,
    modelMode: ledgerCfg.model.mode,
    avgLatencyMs: typeof meta.avgLatencyMs === "number" ? meta.avgLatencyMs : null,
    slowMainModelHint: meta.slowMainModelHint === true,
    memoryConflict: effective.memoryConflict,
    nativeSummarizeConflict: effective.nativeSummarizeConflict,
    skippedModerationCount: typeof meta.skippedModerationCount === "number" ? meta.skippedModerationCount : 0,
    moderationPaused: meta.moderationPaused === true,
    pauseReason: normalizePauseReason(meta.pauseReason),
    companionHint: buildLedgerCompanionHint({
      enabled: effective.enabled,
      autoYielded: effective.autoYielded,
      pendingCatchupChunks: progress.pendingCatchupChunks,
      totalFloors: progress.totalFloors,
      autoMaxChunksPerRun: ledgerCfg.autoMaxChunksPerRun,
      slowMainModelHint: meta.slowMainModelHint === true,
      memoryConflictDetail: effective.memoryConflict.detail,
    }),
  };
}

async function resolveTargetCharacterAndChat(
  config: NoraMcpConfig,
  http: HttpSubset,
  requestedAvatar?: string,
  requestedChatFile?: string,
): Promise<{
  characterAvatar: string | null;
  characterName: string | null;
  chatFile: string | null;
  resolvedBy: "explicit" | "latest-active-chat" | "latest-character" | "none";
}> {
  const [activeChats, rawChars] = await Promise.all([
    discoverActiveCharacters(config.userDataRoot).catch(() => []),
    http.post("/api/characters/all", {}).catch(() => []),
  ]);
  const characters = Array.isArray(rawChars) ? rawChars.filter(isRecord) : [];

  const matchChar = (query: string): Record<string, unknown> | null => {
    const lower = query.trim().toLowerCase();
    const stem = stripImageExt(lower);
    return characters.find((c) => {
      const av = typeof c.avatar === "string" ? c.avatar.trim().toLowerCase() : "";
      const avStem = stripImageExt(av);
      const name = typeof c.name === "string" ? c.name.trim().toLowerCase() : "";
      const dataName = isRecord(c.data) && typeof c.data.name === "string" ? c.data.name.trim().toLowerCase() : "";
      return av === lower || avStem === stem || name === lower || dataName === lower;
    }) ?? null;
  };

  let characterAvatar: string | null = null;
  let characterName: string | null = null;
  let resolvedBy: "explicit" | "latest-active-chat" | "latest-character" | "none" = "none";

  if (requestedAvatar && requestedAvatar.trim()) {
    const q = requestedAvatar.trim();
    const matched = matchChar(q);
    characterAvatar = (matched && typeof matched.avatar === "string" && matched.avatar.trim()) || q;
    characterName = (matched && typeof matched.name === "string" && matched.name.trim()) || stripImageExt(characterAvatar);
    resolvedBy = "explicit";
  } else if (activeChats.length > 0) {
    const first = activeChats[0];
    const matched = matchChar(first.characterFolder) || matchChar(first.characterName);
    characterAvatar = (matched && typeof matched.avatar === "string" && matched.avatar.trim())
      || `${first.characterFolder}.png`;
    characterName = (matched && typeof matched.name === "string" && matched.name.trim()) || first.characterName;
    resolvedBy = "latest-active-chat";
  } else if (characters.length > 0 && typeof characters[0].avatar === "string" && characters[0].avatar.trim()) {
    characterAvatar = characters[0].avatar.trim();
    characterName = (typeof characters[0].name === "string" && characters[0].name.trim()) || stripImageExt(characterAvatar);
    resolvedBy = "latest-character";
  }

  let chatFile: string | null = null;
  if (requestedChatFile && requestedChatFile.trim()) {
    const safeChatKey = normalizeLedgerChatKey(requestedChatFile.trim());
    chatFile = `${safeChatKey}.jsonl`;
  } else if (characterAvatar) {
    const stem = stripImageExt(characterAvatar).toLowerCase();
    const matchedActive = activeChats.find(
      (c) => c.characterFolder.toLowerCase() === stem
        || (characterName && c.characterFolder.toLowerCase() === characterName.toLowerCase()),
    );
    if (matchedActive?.latestChatFile) {
      chatFile = matchedActive.latestChatFile;
    }
  }

  return { characterAvatar, characterName, chatFile, resolvedBy };
}

export class StLedgerPlane {
  constructor(
    private readonly config: NoraMcpConfig,
    private readonly http: HttpSubset,
  ) {}

  async readLedger(request: LedgerReadRequest = {}): Promise<Record<string, unknown>> {
    const maxChars = clampInt(request.maxChars, DEFAULT_READ_MAX_CHARS, 1000, 24_000);
    const ledgerRoot = getLedgerRoot(this.config);

    const [settings, cfgState, target] = await Promise.all([
      readStSettingsObject(this.http, this.config.userDataRoot),
      readLedgerConfigAndSecretStatus(ledgerRoot),
      resolveTargetCharacterAndChat(this.config, this.http, request.characterAvatar, request.chatFile),
    ]);

    const detectedConflict = await detectActiveMemoryConflict({
      userDataRoot: this.config.userDataRoot,
      settings,
      characterAvatar: target.characterAvatar,
      http: this.http,
      hermesHome: this.config.hermesHome,
    });
    const effective = evaluateEffectiveLedgerState(cfgState.config, target.characterAvatar, detectedConflict);
    const publicConfig = { ...cfgState.config, hasCustomApiKey: cfgState.hasCustomApiKey };

    if (!target.characterAvatar) {
      const minTriggerTurns = cfgState.config.keepRecentTurns + cfgState.config.chunkTurns;
      const phase: LedgerPhase = effective.autoYielded
        ? "auto_yielded"
        : (effective.enabled ? "short_chat" : "disabled");
      return {
        ok: true,
        readOnly: true,
        status: "no-character",
        phase,
        characterAvatar: null,
        characterName: null,
        chatFile: null,
        enabled: effective.enabled,
        autoYielded: effective.autoYielded,
        config: publicConfig,
        memoryConflict: effective.memoryConflict,
        nativeSummarizeConflict: effective.nativeSummarizeConflict,
        nativeSummarizeConflictDetail: effective.nativeSummarizeConflictDetail,
        coveredEndFloor: 0,
        totalFloors: 0,
        totalTurns: 0,
        minTriggerTurns,
        pendingCatchupChunks: 0,
        historyFloorOffset: 0,
        skippedModerationCount: 0,
        moderationPaused: false,
        pauseReason: null,
        l2: [],
        l1: [],
        ledger: { scene_brief: "", facts: [], open_threads: [], resolved_threads: [] },
        modelMeta: buildSanitizedModelMeta(null, cfgState.config.model.mode),
        companionHint: buildLedgerCompanionHint({
          enabled: effective.enabled,
          autoYielded: effective.autoYielded,
          pendingCatchupChunks: 0,
          totalFloors: 0,
          autoMaxChunksPerRun: cfgState.config.autoMaxChunksPerRun,
          slowMainModelHint: false,
          memoryConflictDetail: effective.memoryConflict.detail,
        }),
      };
    }

    const hasAnyChatOnDisk = target.chatFile !== null
      || await characterHasAnyChatJsonl(this.config.userDataRoot, target.characterAvatar);
    const { chatState, resolvedChatId } = hasAnyChatOnDisk
      ? await findChatLedgerState(ledgerRoot, target.characterAvatar, target.chatFile)
      : { chatState: null, resolvedChatId: null };
    const effectiveChatFile = target.chatFile || (resolvedChatId ? `${resolvedChatId}.jsonl` : null);
    const jsonlFloors = await readChatFloorsForLedger(this.config.userDataRoot, target.characterAvatar, effectiveChatFile);

    const rawLedger = chatState && isRecord(chatState.ledger) ? chatState.ledger : {};
    const sanitizedMeta = buildSanitizedModelMeta(chatState?.modelMeta, cfgState.config.model.mode, chatState);
    const progress = computeLedgerProgressAndPhase({
      config: cfgState.config,
      enabled: effective.enabled,
      autoYielded: effective.autoYielded,
      chatState,
      jsonlFloors,
      moderationPaused: sanitizedMeta.moderationPaused === true,
      lastError: typeof sanitizedMeta.lastError === "string" ? sanitizedMeta.lastError : null,
    });
    const l2 = Array.isArray(chatState?.l2)
      ? chatState.l2.filter(isRecord).map((v) => ({
        id: v.id ?? null,
        ...(typeof v.status === "string" ? { status: v.status } : {}),
        volumeIndex: v.volumeIndex ?? null,
        startFloor: v.startFloor ?? 0,
        endFloor: v.endFloor ?? 0,
        title: typeof v.title === "string" ? v.title : "",
        summary: typeof v.summary === "string" ? v.summary : "",
      }))
      : [];
    const l1 = Array.isArray(chatState?.l1)
      ? chatState.l1.filter(isRecord).map((c) => ({
        id: c.id ?? null,
        status: typeof c.status === "string" ? c.status : "ok",
        chapterIndex: c.chapterIndex ?? null,
        startFloor: c.startFloor ?? 0,
        endFloor: c.endFloor ?? 0,
        title: typeof c.title === "string" ? c.title : "",
        summary: typeof c.summary === "string" ? c.summary : "",
      }))
      : [];

    const rawResult = deepRedact({
      ok: true,
      readOnly: true,
      status: chatState ? "ready" : "empty",
      phase: progress.phase,
      characterAvatar: target.characterAvatar,
      characterName: target.characterName,
      chatFile: effectiveChatFile,
      resolvedBy: target.resolvedBy,
      enabled: effective.enabled,
      autoYielded: effective.autoYielded,
      config: publicConfig,
      memoryConflict: effective.memoryConflict,
      nativeSummarizeConflict: effective.nativeSummarizeConflict,
      nativeSummarizeConflictDetail: effective.nativeSummarizeConflictDetail,
      coveredEndFloor: normalizeNonNegInt(chatState?.coveredEndFloor),
      totalFloors: progress.totalFloors,
      totalTurns: progress.totalTurns,
      minTriggerTurns: progress.minTriggerTurns,
      pendingCatchupChunks: progress.pendingCatchupChunks,
      historyFloorOffset: progress.historyFloorOffset,
      inheritedFromChatId: typeof chatState?.inheritedFromChatId === "string" ? chatState.inheritedFromChatId : null,
      skippedModerationCount: sanitizedMeta.skippedModerationCount,
      moderationPaused: sanitizedMeta.moderationPaused,
      pauseReason: sanitizedMeta.pauseReason,
      l2,
      l1,
      ledger: {
        scene_brief: typeof rawLedger.scene_brief === "string" ? rawLedger.scene_brief : "",
        facts: Array.isArray(rawLedger.facts) ? rawLedger.facts.filter((x): x is string => typeof x === "string") : [],
        open_threads: Array.isArray(rawLedger.open_threads) ? rawLedger.open_threads.filter((x): x is string => typeof x === "string") : [],
        resolved_threads: Array.isArray(rawLedger.resolved_threads) ? rawLedger.resolved_threads.filter((x): x is string => typeof x === "string") : [],
      },
      modelMeta: sanitizedMeta,
      companionHint: buildLedgerCompanionHint({
        enabled: effective.enabled,
        autoYielded: effective.autoYielded,
        pendingCatchupChunks: progress.pendingCatchupChunks,
        totalFloors: progress.totalFloors,
        autoMaxChunksPerRun: cfgState.config.autoMaxChunksPerRun,
        slowMainModelHint: sanitizedMeta.slowMainModelHint === true,
        memoryConflictDetail: effective.memoryConflict.detail,
      }),
      updatedAt: typeof chatState?.updatedAt === "string" ? chatState.updatedAt : null,
    });

    const folded = foldBoundedJson(rawResult, {
      maxChars,
      focusPaths: ["ledger", "modelMeta", "l1", "l2"],
      alreadySanitized: false,
    });

    return {
      ...(folded.value as Record<string, unknown>),
      ...(folded.folded ? { truncated: true, foldedPaths: folded.foldedPaths } : {}),
    };
  }

  async manageLedger(request: LedgerManageRequest): Promise<Record<string, unknown>> {
    const ledgerRoot = getLedgerRoot(this.config);
    const stateRoot = resolveSnapshotStateRoot(this.config);

    if (request.action === "status") {
      const requestedRawAvatar = typeof request.characterAvatar === "string" && request.characterAvatar.trim()
        ? request.characterAvatar.trim()
        : null;
      const [settings, cfgState, resolvedTarget] = await Promise.all([
        readStSettingsObject(this.http, this.config.userDataRoot),
        readLedgerConfigAndSecretStatus(ledgerRoot),
        requestedRawAvatar
          ? resolveTargetCharacterAndChat(this.config, this.http, requestedRawAvatar).catch(() => null)
          : Promise.resolve(null),
      ]);
      const resolvedAvatar = resolvedTarget?.characterAvatar || requestedRawAvatar;
      const detectedConflict = await detectActiveMemoryConflict({
        userDataRoot: this.config.userDataRoot,
        settings,
        characterAvatar: resolvedAvatar,
        http: this.http,
        hermesHome: this.config.hermesHome,
      });
      const effective = evaluateEffectiveLedgerState(cfgState.config, resolvedAvatar, detectedConflict);
      const statusPhase = effective.autoYielded
        ? "auto_yielded"
        : (effective.enabled ? "enabled" : "disabled");
      const ext = settings && isRecord(settings.extension_settings) ? settings.extension_settings : {};
      const connMgr = isRecord(ext.connectionManager) ? ext.connectionManager : {};
      const profiles = Array.isArray(connMgr.profiles)
        ? connMgr.profiles.filter(isRecord).map((p) => ({
          id: typeof p.id === "string" ? p.id : null,
          name: typeof p.name === "string" ? p.name : null,
          api: typeof p.api === "string" ? p.api : null,
          model: typeof p.model === "string" ? p.model : null,
        }))
        : [];
      return deepRedact({
        ok: true,
        action: "status",
        ...(resolvedAvatar ? { characterAvatar: resolvedAvatar } : {}),
        effectiveEnabled: effective.enabled,
        explicitCharacterOverride: effective.explicitOverride,
        phase: statusPhase,
        autoYielded: effective.autoYielded,
        ...(effective.autoYielded
          ? {
            suggestedAction: {
              tool: "st.ledger.manage",
              action: "set_enabled",
              ...(resolvedAvatar ? { characterAvatar: resolvedAvatar } : {}),
              enabled: true,
              note: "Enable Nora Story Ledger for this specific card via characterOverrides; check third-party plugin traits via st_kb_catalog(mode='lookup') instead of shell-inspecting extension directories.",
            },
          }
          : {}),
        config: { ...cfgState.config, hasCustomApiKey: cfgState.hasCustomApiKey },
        memoryConflict: effective.memoryConflict,
        nativeSummarizeConflict: effective.nativeSummarizeConflict,
        nativeSummarizeConflictDetail: effective.nativeSummarizeConflictDetail,
        availableProfiles: profiles,
        reloadRequired: false,
      });
    }

    if (request.action === "set_enabled") {
      if (typeof request.enabled !== "boolean") {
        throw new NoraRequestError("'enabled' boolean is required for action='set_enabled'.", "NORA_INVALID_ARGUMENT");
      }
      const [cfgState, settings] = await Promise.all([
        readLedgerConfigAndSecretStatus(ledgerRoot),
        readStSettingsObject(this.http, this.config.userDataRoot),
      ]);
      const preEditSnapshot = await capturePreEditSnapshot({
        stateRoot,
        domain: "ledger",
        targetKey: "config",
        operation: "st.ledger.manage.set_enabled",
        state: cfgState.config,
      });

      const next: LedgerConfig = structuredClone(cfgState.config);
      let scope: "global" | "character" = "global";
      let targetCharKey: string | null = null;

      if (request.characterAvatar && request.characterAvatar.trim()) {
        scope = "character";
        const resolved = await resolveTargetCharacterAndChat(this.config, this.http, request.characterAvatar);
        targetCharKey = resolved.characterAvatar || request.characterAvatar.trim();
        normalizeLedgerCharacterKey(targetCharKey);
        next.characterOverrides[targetCharKey] = { enabled: request.enabled };
      } else {
        next.enabled = request.enabled;
        if (request.keepRecentTurns !== undefined) {
          next.keepRecentTurns = clampInt(request.keepRecentTurns, next.keepRecentTurns, 2, 50);
        }
        if (request.chunkTurns !== undefined) {
          next.chunkTurns = clampInt(request.chunkTurns, next.chunkTurns, 2, 32);
        }
        if (request.l2MergeChunks !== undefined) {
          next.l2MergeChunks = clampInt(request.l2MergeChunks, next.l2MergeChunks, 2, 24);
        }
        if (request.autoMaxChunksPerRun !== undefined) {
          next.autoMaxChunksPerRun = clampInt(request.autoMaxChunksPerRun, next.autoMaxChunksPerRun, 1, 16);
        }
      }
      next.updatedAt = new Date().toISOString();
      await writeLedgerJsonFile(ledgerRoot, path.join(ledgerRoot, "config.json"), next);

      const detectedConflict = await detectActiveMemoryConflict({
        userDataRoot: this.config.userDataRoot,
        settings,
        characterAvatar: targetCharKey,
        http: this.http,
        hermesHome: this.config.hermesHome,
      });
      const effective = evaluateEffectiveLedgerState(next, targetCharKey, detectedConflict);

      return deepRedact({
        ok: true,
        action: "set_enabled",
        scope,
        ...(targetCharKey ? { characterAvatar: targetCharKey } : {}),
        enabled: request.enabled,
        effectiveEnabled: effective.enabled,
        autoYielded: effective.autoYielded,
        config: { ...next, hasCustomApiKey: cfgState.hasCustomApiKey },
        preEditSnapshot,
        reloadRequired: true,
      });
    }

    if (request.action === "configure_model") {
      const mode = request.mode;
      if (mode !== "follow_main" && mode !== "profile" && mode !== "custom") {
        throw new NoraRequestError("'mode' must be one of 'follow_main', 'profile', or 'custom'.", "NORA_INVALID_ARGUMENT");
      }

      // Enforce unauthorized secret guard BEFORE any disk I/O
      if (request.apiKey !== undefined) {
        const trimmedKey = String(request.apiKey).trim();
        if (trimmedKey && !isApiKeyPlaceholder(trimmedKey) && request.allowSecretWrite !== true) {
          throw new NoraRequestError(
            "Plaintext 'apiKey' is forbidden unless allowSecretWrite: true or a $NORA_ACTIVE_API_KEY / $NORA_PROFILE_API_KEY:<profile> placeholder is used.",
            "NORA_SENSITIVE_FIELD_DENIED",
          );
        }
      }
      assertNoUnauthorizedSecrets(
        {
          customSource: request.customSource,
          customUrl: request.customUrl,
          customModel: request.customModel,
        },
        "configure_model",
        { allowSecretWrite: request.allowSecretWrite === true },
      );

      const [settings, cfgState] = await Promise.all([
        readStSettingsObject(this.http, this.config.userDataRoot),
        readLedgerConfigAndSecretStatus(ledgerRoot),
      ]);
      const safeSettings = settings || {};
      const next: LedgerConfig = structuredClone(cfgState.config);
      let hasApiKey = cfgState.hasCustomApiKey;
      let usedPlaceholders = false;
      let secretToPersist: string | null = null;
      const candidateSecrets: string[] = [];

      if (mode === "follow_main") {
        next.model = {
          ...next.model,
          mode: "follow_main",
          profileId: null,
          profileName: null,
        };
        hasApiKey = true;
      } else if (mode === "profile") {
        const ext = isRecord(safeSettings.extension_settings) ? safeSettings.extension_settings : {};
        const connMgr = isRecord(ext.connectionManager) ? ext.connectionManager : {};
        const profiles = Array.isArray(connMgr.profiles) ? connMgr.profiles.filter(isRecord) : [];
        const wantId = request.profileId?.trim() || "";
        const wantName = request.profileName?.trim() || "";
        if (!wantId && !wantName) {
          throw new NoraRequestError("'profileId' or 'profileName' is required for mode='profile'.", "NORA_INVALID_ARGUMENT");
        }
        const matched = (wantId ? profiles.find((p) => String(p.id || "").trim() === wantId) : null)
          || (wantName ? profiles.find((p) => String(p.name || "").trim() === wantName) : null);
        if (!matched) {
          throw new NoraRequestError(`Saved ST connection profile not found: ${wantName || wantId}`, "NORA_NOT_FOUND");
        }
        const resolvedId = typeof matched.id === "string" && matched.id.trim() ? matched.id.trim() : null;
        const resolvedName = typeof matched.name === "string" && matched.name.trim() ? matched.name.trim() : null;

        // Verify in memory whether this profile has a resolvable key (zero key copying!)
        try {
          const targetConn = await resolveConnectionTargetInMemory(safeSettings, {
            userDataRoot: this.config.userDataRoot,
            stateRoot,
            profileIdOrName: resolvedId || resolvedName || undefined,
          });
          hasApiKey = Boolean(targetConn.apiKey);
          if (targetConn.apiKey) candidateSecrets.push(targetConn.apiKey);
        } catch {
          hasApiKey = false;
        }

        next.model = {
          ...next.model,
          mode: "profile",
          profileId: resolvedId,
          profileName: resolvedName,
        };
      } else {
        // mode === "custom"
        const rawInput: Record<string, unknown> = {};
        if (request.customSource !== undefined) rawInput.customSource = request.customSource;
        if (request.customUrl !== undefined) rawInput.customUrl = request.customUrl;
        if (request.customModel !== undefined) rawInput.customModel = request.customModel;
        if (request.apiKey !== undefined) rawInput.apiKey = request.apiKey;

        const placeholderRes = await resolveConnectionPlaceholdersInMemory(rawInput, safeSettings, {
          userDataRoot: this.config.userDataRoot,
          stateRoot,
        });
        usedPlaceholders = placeholderRes.usedPlaceholders;
        for (const s of placeholderRes.resolvedSecrets) candidateSecrets.push(s);

        const resolvedObj = isRecord(placeholderRes.resolved) ? placeholderRes.resolved : {};
        collectCandidateSecretStrings(resolvedObj, candidateSecrets);

        const rawUrl = typeof resolvedObj.customUrl === "string" && resolvedObj.customUrl.trim()
          ? upgradeClawlingHttpUrl(resolvedObj.customUrl.trim())
          : (next.model.customUrl ? upgradeClawlingHttpUrl(next.model.customUrl) : null);

        if (rawUrl) {
          validateSafeEndpointUrl(rawUrl, { allowLoopbackForTest: true });
        }

        const customSource = typeof resolvedObj.customSource === "string" && resolvedObj.customSource.trim()
          ? resolvedObj.customSource.trim().toLowerCase()
          : (next.model.customSource || "custom");
        const customModel = typeof resolvedObj.customModel === "string" && resolvedObj.customModel.trim()
          ? resolvedObj.customModel.trim()
          : next.model.customModel;

        if (typeof resolvedObj.apiKey === "string" && resolvedObj.apiKey.trim()) {
          secretToPersist = resolvedObj.apiKey.trim();
          candidateSecrets.push(secretToPersist);
          hasApiKey = true;
        }

        next.model = {
          mode: "custom",
          profileId: null,
          profileName: null,
          customSource,
          customUrl: rawUrl,
          customModel,
        };
      }

      const preEditSnapshot = await capturePreEditSnapshot({
        stateRoot,
        domain: "ledger",
        targetKey: "config",
        operation: "st.ledger.manage.configure_model",
        state: cfgState.config,
      });

      if (secretToPersist !== null) {
        await writeLedgerJsonFile(ledgerRoot, path.join(ledgerRoot, "secrets.json"), {
          schema: LEDGER_SECRETS_SCHEMA,
          customApiKey: secretToPersist,
          updatedAt: new Date().toISOString(),
        });
      }

      next.updatedAt = new Date().toISOString();
      await writeLedgerJsonFile(ledgerRoot, path.join(ledgerRoot, "config.json"), next);

      return deepRedact({
        ok: true,
        action: "configure_model",
        mode,
        hasApiKey,
        usedPlaceholders,
        config: { ...next, hasCustomApiKey: secretToPersist !== null ? true : cfgState.hasCustomApiKey },
        preEditSnapshot,
        reloadRequired: true,
      }, candidateSecrets);
    }

    if (request.action === "catchup") {
      const target = await resolveTargetCharacterAndChat(this.config, this.http, request.characterAvatar, request.chatFile);
      if (!target.characterAvatar) {
        throw new NoraRequestError("No active or specified character found to catch up story ledger.", "NORA_NOT_FOUND");
      }
      const hasAnyChatOnDisk = target.chatFile !== null
        || await characterHasAnyChatJsonl(this.config.userDataRoot, target.characterAvatar);
      const [{ resolvedChatId }, settings, cfgState] = await Promise.all([
        hasAnyChatOnDisk
          ? findChatLedgerState(ledgerRoot, target.characterAvatar, target.chatFile)
          : Promise.resolve({ resolvedChatId: null }),
        readStSettingsObject(this.http, this.config.userDataRoot),
        readLedgerConfigAndSecretStatus(ledgerRoot),
      ]);
      const effectiveChatId = resolvedChatId || (target.chatFile ? normalizeLedgerChatKey(target.chatFile) : null);
      if (!effectiveChatId) {
        throw new NoraRequestError("No chat file found for character to catch up story ledger.", "NORA_NOT_FOUND");
      }
      const detectedConflict = await detectActiveMemoryConflict({
        userDataRoot: this.config.userDataRoot,
        settings,
        characterAvatar: target.characterAvatar,
        http: this.http,
        hermesHome: this.config.hermesHome,
      });
      const effective = evaluateEffectiveLedgerState(cfgState.config, target.characterAvatar, detectedConflict);
      if (effective.autoYielded) {
        return deepRedact({
          ok: true,
          action: "catchup",
          characterAvatar: target.characterAvatar,
          chatFile: `${effectiveChatId}.jsonl`,
          autoYielded: true,
          edgeTriggered: false,
          edgeAction: "auto_yielded",
          memoryConflict: effective.memoryConflict,
          message: effective.memoryConflict.detail,
          reloadRequired: false,
        });
      }

      let edgeTriggered = false;
      let edgeAction: string | null = null;
      try {
        const base = this.config.baseUrl.replace(/\/+$/, "");
        const res = await fetch(`${base}/__nora_edge/ledger/catchup`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Nora-Ledger": "1",
          },
          body: JSON.stringify({
            characterId: target.characterAvatar,
            chatId: effectiveChatId,
          }),
          signal: AbortSignal.timeout(2500),
        });
        edgeTriggered = res.ok;
        if (res.ok) {
          const parsed = await res.json().catch(() => null);
          if (isRecord(parsed) && typeof parsed.action === "string") {
            edgeAction = parsed.action;
          }
        }
      } catch {
        edgeTriggered = false;
      }

      return deepRedact({
        ok: true,
        action: "catchup",
        characterAvatar: target.characterAvatar,
        chatFile: `${effectiveChatId}.jsonl`,
        edgeTriggered,
        ...(edgeAction ? { edgeAction } : {}),
        reloadRequired: false,
      });
    }

    if (request.action === "skip_history") {
      const target = await resolveTargetCharacterAndChat(this.config, this.http, request.characterAvatar, request.chatFile);
      if (!target.characterAvatar) {
        throw new NoraRequestError("No active or specified character found to skip old ledger history.", "NORA_NOT_FOUND");
      }
      const hasAnyChatOnDisk = target.chatFile !== null
        || await characterHasAnyChatJsonl(this.config.userDataRoot, target.characterAvatar);
      const [cfgState, found] = await Promise.all([
        readLedgerConfigAndSecretStatus(ledgerRoot),
        hasAnyChatOnDisk
          ? findChatLedgerState(ledgerRoot, target.characterAvatar, target.chatFile)
          : Promise.resolve({
            chatState: null,
            resolvedChatId: null,
            storageCharKey: normalizeLedgerCharacterKey(target.characterAvatar),
          }),
      ]);
      const { chatState, resolvedChatId, storageCharKey } = found;
      const effectiveChatId = resolvedChatId || (target.chatFile ? normalizeLedgerChatKey(target.chatFile) : null);
      if (!effectiveChatId) {
        throw new NoraRequestError("No chat file found for character to skip old ledger history.", "NORA_NOT_FOUND");
      }

      const effectiveChatFile = `${effectiveChatId}.jsonl`;
      const jsonlFloors = await readChatFloorsForLedger(this.config.userDataRoot, target.characterAvatar, effectiveChatFile);
      const turns = segmentFloorsIntoTurns(jsonlFloors || []);
      const protectedTurnStartIndex = turns.length - cfgState.config.keepRecentTurns;
      const existingOffset = normalizeNonNegInt(chatState?.historyFloorOffset);
      const nextOffset = protectedTurnStartIndex > 0
        ? Math.max(existingOffset, Math.max(0, turns[protectedTurnStartIndex].startFloor - 1))
        : existingOffset;

      const preEditSnapshot = await capturePreEditSnapshot({
        stateRoot,
        domain: "ledger",
        targetKey: `${storageCharKey}-${effectiveChatId}`,
        operation: "st.ledger.manage.skip_history",
        state: chatState || { empty: true },
      });

      const nextRev = normalizeNonNegInt(chatState?.rev) + 1;
      const prevMeta = chatState && isRecord(chatState.modelMeta) ? chatState.modelMeta : {
        mode: "follow_main",
        source: null,
        model: null,
        lastLatencyMs: null,
        avgLatencyMs: null,
        totalCalls: 0,
        lastError: null,
        lastCompressedAt: null,
        consecutiveModerationSkips: 0,
        skippedModerationCount: 0,
        moderationPaused: false,
        pauseReason: null,
        moderationPausedModelSig: null,
      };
      const nextState = {
        schema: LEDGER_CHAT_SCHEMA,
        rev: nextRev,
        historyFloorOffset: nextOffset,
        characterId: target.characterAvatar,
        chatId: effectiveChatId,
        floorDigests: Array.isArray(chatState?.floorDigests) ? chatState.floorDigests : [],
        coveredEndFloor: normalizeNonNegInt(chatState?.coveredEndFloor),
        nextL1Seq: normalizeNonNegInt(chatState?.nextL1Seq) || 1,
        nextL2Seq: normalizeNonNegInt(chatState?.nextL2Seq) || 1,
        l2: Array.isArray(chatState?.l2) ? chatState.l2 : [],
        l1: Array.isArray(chatState?.l1) ? chatState.l1 : [],
        archivedL1: Array.isArray(chatState?.archivedL1) ? chatState.archivedL1 : [],
        ledger: chatState && isRecord(chatState.ledger)
          ? chatState.ledger
          : { scene_brief: "", facts: [], open_threads: [], resolved_threads: [] },
        inheritedFromChatId: typeof chatState?.inheritedFromChatId === "string" ? chatState.inheritedFromChatId : null,
        modelMeta: { ...prevMeta, lastError: null },
        updatedAt: new Date().toISOString(),
      };
      const chatPath = path.join(ledgerRoot, storageCharKey, `${effectiveChatId}.json`);
      await writeLedgerJsonFile(ledgerRoot, chatPath, nextState);

      let edgeTriggered = false;
      try {
        const base = this.config.baseUrl.replace(/\/+$/, "");
        const res = await fetch(`${base}/__nora_edge/ledger/skip-history`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Nora-Ledger": "1",
          },
          body: JSON.stringify({
            characterId: target.characterAvatar,
            chatId: effectiveChatId,
          }),
          signal: AbortSignal.timeout(2500),
        });
        edgeTriggered = res.ok;
      } catch {
        edgeTriggered = false;
      }

      return deepRedact({
        ok: true,
        action: "skip_history",
        characterAvatar: target.characterAvatar,
        chatFile: effectiveChatFile,
        historyFloorOffset: nextState.historyFloorOffset,
        coveredEndFloor: nextState.coveredEndFloor,
        rev: nextState.rev,
        edgeTriggered,
        preEditSnapshot,
        reloadRequired: true,
      });
    }

    // action === "rebuild"
    const target = await resolveTargetCharacterAndChat(this.config, this.http, request.characterAvatar, request.chatFile);
    if (!target.characterAvatar) {
      throw new NoraRequestError("No active or specified character found to rebuild story ledger.", "NORA_NOT_FOUND");
    }
    const hasAnyChatOnDisk = target.chatFile !== null
      || await characterHasAnyChatJsonl(this.config.userDataRoot, target.characterAvatar);
    const [{ chatState, resolvedChatId, storageCharKey }, settings, cfgState] = await Promise.all([
      hasAnyChatOnDisk
        ? findChatLedgerState(ledgerRoot, target.characterAvatar, target.chatFile)
        : Promise.resolve({
          chatState: null,
          resolvedChatId: null,
          storageCharKey: normalizeLedgerCharacterKey(target.characterAvatar),
        }),
      readStSettingsObject(this.http, this.config.userDataRoot),
      readLedgerConfigAndSecretStatus(ledgerRoot),
    ]);
    const effectiveChatId = resolvedChatId || (target.chatFile ? normalizeLedgerChatKey(target.chatFile) : null);
    if (!effectiveChatId) {
      throw new NoraRequestError("No chat file found for character to rebuild story ledger.", "NORA_NOT_FOUND");
    }
    const detectedConflict = await detectActiveMemoryConflict({
      userDataRoot: this.config.userDataRoot,
      settings,
      characterAvatar: target.characterAvatar,
      http: this.http,
      hermesHome: this.config.hermesHome,
    });
    const effective = evaluateEffectiveLedgerState(cfgState.config, target.characterAvatar, detectedConflict);
    if (effective.autoYielded) {
      return deepRedact({
        ok: true,
        action: "rebuild",
        characterAvatar: target.characterAvatar,
        chatFile: `${effectiveChatId}.jsonl`,
        autoYielded: true,
        edgeTriggered: false,
        edgeAction: "auto_yielded",
        memoryConflict: effective.memoryConflict,
        message: effective.memoryConflict.detail,
        reloadRequired: false,
      });
    }

    const preEditSnapshot = await capturePreEditSnapshot({
      stateRoot,
      domain: "ledger",
      targetKey: `${storageCharKey}-${effectiveChatId}`,
      operation: "st.ledger.manage.rebuild",
      state: chatState || { empty: true },
    });

    const resetState = {
      schema: LEDGER_CHAT_SCHEMA,
      rev: normalizeNonNegInt(chatState?.rev) + 1,
      historyFloorOffset: 0,
      characterId: target.characterAvatar,
      chatId: effectiveChatId,
      floorDigests: [],
      coveredEndFloor: 0,
      nextL1Seq: 1,
      nextL2Seq: 1,
      l2: [],
      l1: [],
      archivedL1: [],
      ledger: { scene_brief: "", facts: [], open_threads: [], resolved_threads: [] },
      inheritedFromChatId: null,
      modelMeta: {
        mode: "follow_main",
        source: null,
        model: null,
        lastLatencyMs: null,
        avgLatencyMs: null,
        totalCalls: 0,
        lastError: null,
        lastCompressedAt: null,
        consecutiveModerationSkips: 0,
        skippedModerationCount: 0,
        moderationPaused: false,
        pauseReason: null,
        moderationPausedModelSig: null,
      },
      updatedAt: new Date().toISOString(),
    };
    const chatPath = path.join(ledgerRoot, storageCharKey, `${effectiveChatId}.json`);
    await writeLedgerJsonFile(ledgerRoot, chatPath, resetState);

    let edgeTriggered = false;
    try {
      const base = this.config.baseUrl.replace(/\/+$/, "");
      const res = await fetch(`${base}/__nora_edge/ledger/rebuild`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Nora-Ledger": "1",
        },
        body: JSON.stringify({
          characterId: target.characterAvatar,
          chatId: effectiveChatId,
        }),
        signal: AbortSignal.timeout(2500),
      });
      edgeTriggered = res.ok;
    } catch {
      edgeTriggered = false;
    }

    return deepRedact({
      ok: true,
      action: "rebuild",
      characterAvatar: target.characterAvatar,
      chatFile: `${effectiveChatId}.jsonl`,
      edgeTriggered,
      preEditSnapshot,
      reloadRequired: true,
    });
  }
}
