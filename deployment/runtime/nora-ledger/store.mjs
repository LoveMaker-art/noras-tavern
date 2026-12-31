/**
 * Unique persistence store for Nora Story Ledger v3 (`<stateRoot>/nora-ledger/`).
 *
 * Hard invariants:
 * - Never writes to or mutates SillyTavern `chats/` or `chat.jsonl`.
 * - Rejects symlinks, `..`, path separators, and null bytes on every read/write.
 * - Uses `tmp + fsync + chmod(0o600) + rename` atomic replacement.
 * - Lazy `mtimeNs`/`size` cache invalidation prevents cross-process split-brain
 *   with `st-mcp` using zero background polling timers.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { StringDecoder } from "node:string_decoder";

export const LEDGER_DIR_NAME = "nora-ledger";
export const LEDGER_CONFIG_SCHEMA = "nora-story-ledger-config/1";
export const LEDGER_CHAT_SCHEMA = "nora-story-ledger-chat/1";
export const LEDGER_SECRETS_SCHEMA = "nora-story-ledger-secrets/1";

const MAX_CHAT_CACHE_ENTRIES = 64;
const MAX_CHAT_FLOOR_ROLES_CACHE_ENTRIES = 32;
const SYNC_JSONL_CHUNK_BYTES = 64 * 1024;
const MAX_CHAT_JSONL_BYTES = 256 * 1024 * 1024;
const chatFloorRolesCache = new Map();

export const DEFAULT_LEDGER_CONFIG = Object.freeze({
  schema: LEDGER_CONFIG_SCHEMA,
  enabled: true,
  keepRecentTurns: 10,
  chunkTurns: 8,
  l2MergeChunks: 6,
  autoMaxChunksPerRun: 2,
  characterOverrides: Object.freeze({}),
  model: Object.freeze({
    mode: "follow_main",
    profileId: null,
    profileName: null,
    customSource: "custom",
    customUrl: null,
    customModel: null,
  }),
  updatedAt: null,
});

const SECRET_PATTERN_RE =
  /(?:\bsk-[A-Za-z0-9_-]{4,}|\bAIza[A-Za-z0-9_-]{10,}|\bgsk_[A-Za-z0-9_-]{10,}|\bpplx-[A-Za-z0-9_-]{10,}|\bxai-[A-Za-z0-9_-]{10,}|\bhf_[A-Za-z0-9_-]{10,}|\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_.-]+|\bBearer\s+\S+)/gi;

function isRecord(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function redactSensitiveText(text, extraSecrets = []) {
  let out = String(text ?? "");
  if (!out) return "";
  for (const secret of extraSecrets) {
    if (typeof secret === "string" && secret.trim().length >= 4) {
      out = out.split(secret.trim()).join("<REDACTED>");
    }
  }
  out = out.replace(SECRET_PATTERN_RE, (match) => (match.toLowerCase().startsWith("bearer ") ? "Bearer <REDACTED>" : "<REDACTED>"));
  return out;
}

export function sanitizeSafeSegment(raw, label = "segment") {
  const value = String(raw ?? "").trim();
  if (!value || value === "." || value === ".." || value.includes("..") || /[/\\\0\r\n]/.test(value)) {
    const err = new Error(`Unsafe ledger ${label}: path traversal or separator rejected`);
    err.code = "LEDGER_UNSAFE_PATH";
    throw err;
  }
  const stripped = value.replace(/[<>:"|?*\x00-\x1f]/g, "_").replace(/^\.+/, "");
  if (!stripped || stripped === "." || stripped === "..") {
    const err = new Error(`Unsafe ledger ${label}: empty after sanitization`);
    err.code = "LEDGER_UNSAFE_PATH";
    throw err;
  }
  if (stripped.length <= 120 && stripped === value) {
    return stripped;
  }
  const hash = crypto.createHash("sha256").update(value, "utf8").digest("hex").slice(0, 10);
  return `${stripped.slice(0, 96)}__${hash}`;
}

export function normalizeChatKey(rawChatId) {
  const trimmed = String(rawChatId ?? "").trim().replace(/\.jsonl$/i, "");
  return sanitizeSafeSegment(trimmed, "chatId");
}

export function normalizeCharacterKey(rawCharacterId) {
  return sanitizeSafeSegment(rawCharacterId, "characterId");
}

function clampInt(val, fallback, min, max) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(n)));
}

function normalizeNonNegInt(val) {
  const n = Number(val);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.floor(n);
}

function hydrateChatLedgerEnvelope(data) {
  if (!isRecord(data)) return null;
  return {
    ...data,
    rev: normalizeNonNegInt(data.rev),
    historyFloorOffset: normalizeNonNegInt(data.historyFloorOffset),
  };
}

export function normalizeLedgerConfig(raw) {
  const src = isRecord(raw) ? raw : {};
  const rawModel = isRecord(src.model) ? src.model : {};
  const rawMode = typeof rawModel.mode === "string" ? rawModel.mode.trim().toLowerCase() : "follow_main";
  const mode = rawMode === "profile" || rawMode === "custom" ? rawMode : "follow_main";

  const overrides = {};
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
    enabled: typeof src.enabled === "boolean" ? src.enabled : DEFAULT_LEDGER_CONFIG.enabled,
    keepRecentTurns: clampInt(src.keepRecentTurns, DEFAULT_LEDGER_CONFIG.keepRecentTurns, 2, 50),
    chunkTurns: clampInt(src.chunkTurns, DEFAULT_LEDGER_CONFIG.chunkTurns, 2, 32),
    l2MergeChunks: clampInt(src.l2MergeChunks, DEFAULT_LEDGER_CONFIG.l2MergeChunks, 2, 24),
    autoMaxChunksPerRun: clampInt(src.autoMaxChunksPerRun, DEFAULT_LEDGER_CONFIG.autoMaxChunksPerRun, 1, 16),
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

function assertNoSymlinkChain(rootDir, targetPath) {
  const absRoot = path.resolve(rootDir);
  const absTarget = path.resolve(targetPath);
  if (absTarget !== absRoot && !absTarget.startsWith(absRoot + path.sep)) {
    const err = new Error("Unsafe ledger path outside root");
    err.code = "LEDGER_UNSAFE_PATH";
    throw err;
  }

  // Check root itself if it exists
  try {
    const rootStat = fs.lstatSync(absRoot);
    if (rootStat.isSymbolicLink()) {
      const err = new Error("Symlink directory is forbidden for nora-ledger root");
      err.code = "LEDGER_SYMLINK_FORBIDDEN";
      throw err;
    }
  } catch (err) {
    if (err?.code === "LEDGER_SYMLINK_FORBIDDEN") throw err;
    if (err?.code !== "ENOENT") throw err;
  }

  const rel = path.relative(absRoot, absTarget);
  if (!rel) return;
  const parts = rel.split(path.sep);
  let cursor = absRoot;
  for (const part of parts) {
    if (!part || part === "." || part === "..") {
      const err = new Error("Unsafe path segment in nora-ledger");
      err.code = "LEDGER_UNSAFE_PATH";
      throw err;
    }
    cursor = path.join(cursor, part);
    try {
      const st = fs.lstatSync(cursor);
      if (st.isSymbolicLink()) {
        const err = new Error(`Symlink path is forbidden in nora-ledger: ${part}`);
        err.code = "LEDGER_SYMLINK_FORBIDDEN";
        throw err;
      }
    } catch (err) {
      if (err?.code === "LEDGER_SYMLINK_FORBIDDEN") throw err;
      if (err?.code === "ENOENT") {
        // Non-existent tail segments are fine (for reads or about-to-be-created writes)
        break;
      }
      throw err;
    }
  }
}

function atomicWriteJsonFileSync(rootDir, filePath, payload, mode = 0o600) {
  assertNoSymlinkChain(rootDir, filePath);
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  assertNoSymlinkChain(rootDir, filePath);

  const tmpPath = path.join(
    dir,
    `.${path.basename(filePath)}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`,
  );
  const content = `${JSON.stringify(payload, null, 2)}\n`;
  let fd = null;
  try {
    fd = fs.openSync(tmpPath, "wx", mode);
    fs.writeFileSync(fd, content, "utf8");
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    if (process.platform !== "win32") {
      try {
        fs.chmodSync(tmpPath, mode);
      } catch {
        // ignore exotic fs chmod restrictions
      }
    }
    fs.renameSync(tmpPath, filePath);
    try {
      const dirFd = fs.openSync(dir, "r");
      try {
        fs.fsyncSync(dirFd);
      } finally {
        fs.closeSync(dirFd);
      }
    } catch {
      // Directory fsync is best-effort
    }
  } catch (err) {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore
      }
    }
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // ignore
    }
    throw err;
  }
}

export function inferStateRoot({ stateRoot = null, configPath = null, dataRoot = null } = {}) {
  if (stateRoot) return path.resolve(stateRoot);
  if (configPath) {
    const cfgDir = path.dirname(path.resolve(configPath));
    const base = path.basename(cfgDir);
    return base === "vanilla-st-runtime" || base === "native-runtime" ? path.dirname(cfgDir) : cfgDir;
  }
  if (dataRoot) {
    const resolvedData = path.resolve(dataRoot);
    const base = path.basename(resolvedData);
    return base === "vanilla-st" || base === "native" ? path.dirname(resolvedData) : resolvedData;
  }
  return null;
}

function getCachedChatFloorRoles(realFile, stat) {
  const cached = chatFloorRolesCache.get(realFile);
  if (!cached || cached.mtimeNs !== stat.mtimeNs || cached.size !== stat.size) {
    return null;
  }
  chatFloorRolesCache.delete(realFile);
  chatFloorRolesCache.set(realFile, cached);
  return cached.roles;
}

function setCachedChatFloorRoles(realFile, stat, roles) {
  if (chatFloorRolesCache.has(realFile)) {
    chatFloorRolesCache.delete(realFile);
  }
  chatFloorRolesCache.set(realFile, {
    mtimeNs: stat.mtimeNs,
    size: stat.size,
    roles,
  });
  while (chatFloorRolesCache.size > MAX_CHAT_FLOOR_ROLES_CACHE_ENTRIES) {
    const oldest = chatFloorRolesCache.keys().next().value;
    if (oldest === undefined) break;
    chatFloorRolesCache.delete(oldest);
  }
}

function forEachJsonlLineSync(realFile, onLine) {
  const fd = fs.openSync(realFile, "r");
  const buf = Buffer.allocUnsafe(SYNC_JSONL_CHUNK_BYTES);
  const decoder = new StringDecoder("utf8");
  let leftover = "";
  try {
    while (true) {
      const bytesRead = fs.readSync(fd, buf, 0, SYNC_JSONL_CHUNK_BYTES, null);
      if (bytesRead <= 0) break;
      const chunk = leftover + decoder.write(buf.subarray(0, bytesRead));
      let start = 0;
      let nlIdx = chunk.indexOf("\n", start);
      while (nlIdx >= 0) {
        onLine(chunk.slice(start, nlIdx));
        start = nlIdx + 1;
        nlIdx = chunk.indexOf("\n", start);
      }
      leftover = start < chunk.length ? chunk.slice(start) : "";
    }
    const tail = leftover + decoder.end();
    if (tail) onLine(tail);
  } finally {
    fs.closeSync(fd);
  }
}

function resolveSafeStChatJsonlFile(dataRoot, characterId, chatId) {
  if (!dataRoot || !characterId || !chatId) return null;
  const chatsRoot = path.join(path.resolve(dataRoot), "default-user", "chats");
  let realChatsRoot;
  try {
    const rootStat = fs.lstatSync(chatsRoot);
    if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) return null;
    realChatsRoot = fs.realpathSync(chatsRoot);
  } catch {
    return null;
  }

  const rawChar = String(characterId).trim();
  const rawChat = String(chatId).trim().replace(/\.jsonl$/i, "");
  if (
    !rawChar || !rawChat
    || rawChar.includes("..") || /[/\\\0]/.test(rawChar)
    || rawChat.includes("..") || /[/\\\0]/.test(rawChat)
  ) {
    return null;
  }

  const strippedChar = rawChar.replace(/\.(?:png|webp|jpe?g|gif)$/i, "");
  const charCandidates = strippedChar && strippedChar !== rawChar ? [strippedChar, rawChar] : [rawChar];

  for (const dirName of charCandidates) {
    const candidate = path.resolve(realChatsRoot, dirName, `${rawChat}.jsonl`);
    if (!candidate.startsWith(realChatsRoot + path.sep)) continue;
    try {
      const dirStat = fs.lstatSync(path.dirname(candidate));
      if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) continue;
      const fileStat = fs.lstatSync(candidate, { bigint: true });
      if (fileStat.isSymbolicLink() || !fileStat.isFile() || fileStat.size > BigInt(MAX_CHAT_JSONL_BYTES)) continue;
      const realFile = fs.realpathSync(candidate);
      if (!realFile.startsWith(realChatsRoot + path.sep)) continue;
      return { realFile, stat: fileStat };
    } catch {
      continue;
    }
  }
  return null;
}

function projectChatFloor(parsed) {
  return {
    is_user: Boolean(parsed.is_user),
    is_system: Boolean(parsed.is_system),
    name: typeof parsed.name === "string" ? parsed.name : "",
    mes: parsed.mes,
  };
}

export async function readStChatJsonlStreamReadOnly(dataRoot, characterId, chatId) {
  const resolved = resolveSafeStChatJsonlFile(dataRoot, characterId, chatId);
  if (!resolved) return null;
  const { realFile } = resolved;

  const stream = fs.createReadStream(realFile, { encoding: "utf8" });
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
  const messages = [];
  try {
    for await (const line of rl) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const parsed = JSON.parse(trimmed);
        if (isRecord(parsed) && typeof parsed.mes === "string") {
          messages.push(projectChatFloor(parsed));
        }
      } catch {
        // ignore malformed line
      }
    }
  } catch {
    return null;
  } finally {
    rl.close();
    stream.destroy();
  }

  return messages;
}

export function readStChatJsonlReadOnly(dataRoot, characterId, chatId) {
  const resolved = resolveSafeStChatJsonlFile(dataRoot, characterId, chatId);
  if (!resolved) return null;
  const { realFile } = resolved;

  try {
    const messages = [];
    forEachJsonlLineSync(realFile, (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      try {
        const parsed = JSON.parse(trimmed);
        if (isRecord(parsed) && typeof parsed.mes === "string") {
          messages.push(projectChatFloor(parsed));
        }
      } catch {
        // ignore malformed line
      }
    });
    return messages;
  } catch {
    return null;
  }
}

/**
 * Lightweight synchronous reader returning a compact role string (`"A"`, `"U"`, `"S"` per floor),
 * cached by `(mtimeNs, size)` up to 32 entries with zero `mes` prose retained in RAM.
 */
export function readStChatFloorRolesSync(dataRoot, characterId, chatId) {
  const resolved = resolveSafeStChatJsonlFile(dataRoot, characterId, chatId);
  if (!resolved) return null;
  const { realFile, stat } = resolved;

  const cached = getCachedChatFloorRoles(realFile, stat);
  if (cached !== null) return cached;

  try {
    let roles = "";
    forEachJsonlLineSync(realFile, (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      try {
        const parsed = JSON.parse(trimmed);
        if (isRecord(parsed) && typeof parsed.mes === "string") {
          roles += parsed.is_system ? "S" : (parsed.is_user ? "U" : "A");
        }
      } catch {
        // ignore malformed line
      }
    });
    setCachedChatFloorRoles(realFile, stat, roles);
    return roles;
  } catch {
    return null;
  }
}

export function getCharacterOverride(config, characterId) {
  if (!config || !characterId) return null;
  const raw = String(characterId).trim();
  if (!raw) return null;
  const overrides = isRecord(config.characterOverrides) ? config.characterOverrides : {};
  const readVal = (val) => {
    if (isRecord(val) && typeof val.enabled === "boolean") return val.enabled;
    if (typeof val === "boolean") return val;
    return null;
  };
  let safe = "";
  try {
    safe = normalizeCharacterKey(raw);
  } catch {
    safe = "";
  }
  const stem = raw.replace(/\.(?:png|webp|jpe?g|gif)$/i, "");
  const stemPng = stem ? `${stem}.png` : "";

  for (const candidate of [raw, safe, stem, stemPng]) {
    if (!candidate) continue;
    if (Object.prototype.hasOwnProperty.call(overrides, candidate)) {
      const resolved = readVal(overrides[candidate]);
      if (resolved !== null) return resolved;
    }
  }

  const lowerTargets = new Set();
  for (const candidate of [raw, safe, stem, stemPng]) {
    if (candidate) lowerTargets.add(candidate.toLowerCase());
  }
  for (const [k, v] of Object.entries(overrides)) {
    const kl = k.trim().toLowerCase();
    if (lowerTargets.has(kl)) {
      const resolved = readVal(v);
      if (resolved !== null) return resolved;
    }
  }
  return null;
}

export function createLedgerStore({ stateRoot }) {
  if (!stateRoot) {
    throw new Error("createLedgerStore requires stateRoot");
  }
  const absStateRoot = path.resolve(stateRoot);
  const ledgerRoot = path.join(absStateRoot, LEDGER_DIR_NAME);
  const configPath = path.join(ledgerRoot, "config.json");
  const secretsPath = path.join(ledgerRoot, "secrets.json");

  let configCache = null;
  let secretsCache = null;
  const chatCache = new Map();

  function setChatCache(key, entry) {
    if (chatCache.has(key)) chatCache.delete(key);
    chatCache.set(key, entry);
    while (chatCache.size > MAX_CHAT_CACHE_ENTRIES) {
      const oldest = chatCache.keys().next().value;
      if (oldest === undefined) break;
      chatCache.delete(oldest);
    }
  }

  function readCachedJson(filePath, currentCache) {
    assertNoSymlinkChain(ledgerRoot, filePath);
    let stat;
    try {
      stat = fs.lstatSync(filePath, { bigint: true });
    } catch (err) {
      if (err?.code === "ENOENT") return { exists: false, cache: null, data: null };
      throw err;
    }
    if (stat.isSymbolicLink()) {
      const err = new Error("Symlink file is forbidden in nora-ledger");
      err.code = "LEDGER_SYMLINK_FORBIDDEN";
      throw err;
    }
    if (!stat.isFile()) {
      return { exists: false, cache: null, data: null };
    }
    if (currentCache && currentCache.mtimeNs === stat.mtimeNs && currentCache.size === stat.size) {
      return { exists: true, cache: currentCache, data: structuredClone(currentCache.data) };
    }
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
    const nextCache = {
      mtimeNs: stat.mtimeNs,
      mtimeMs: Number(stat.mtimeMs),
      size: stat.size,
      data: parsed,
    };
    return { exists: true, cache: nextCache, data: structuredClone(parsed) };
  }

  function readConfig() {
    try {
      const res = readCachedJson(configPath, configCache);
      configCache = res.cache;
      if (!res.exists) return normalizeLedgerConfig(null);
      return normalizeLedgerConfig(res.data);
    } catch (err) {
      if (err?.code === "LEDGER_SYMLINK_FORBIDDEN" || err?.code === "LEDGER_UNSAFE_PATH") throw err;
      configCache = null;
      return normalizeLedgerConfig(null);
    }
  }

  function writeConfig(patch) {
    const current = readConfig();
    const mergedModel = isRecord(patch?.model)
      ? { ...current.model, ...patch.model }
      : current.model;
    const mergedOverrides = isRecord(patch?.characterOverrides)
      ? { ...current.characterOverrides, ...patch.characterOverrides }
      : current.characterOverrides;
    const next = normalizeLedgerConfig({
      ...current,
      ...(isRecord(patch) ? patch : {}),
      model: mergedModel,
      characterOverrides: mergedOverrides,
      updatedAt: new Date().toISOString(),
    });
    atomicWriteJsonFileSync(ledgerRoot, configPath, next, 0o600);
    try {
      const stat = fs.lstatSync(configPath, { bigint: true });
      configCache = { mtimeNs: stat.mtimeNs, mtimeMs: Number(stat.mtimeMs), size: stat.size, data: structuredClone(next) };
    } catch {
      configCache = null;
    }
    return next;
  }

  function readSecrets() {
    try {
      const res = readCachedJson(secretsPath, secretsCache);
      secretsCache = res.cache;
      if (!res.exists || !isRecord(res.data)) {
        return { schema: LEDGER_SECRETS_SCHEMA, customApiKey: null, updatedAt: null };
      }
      const key = typeof res.data.customApiKey === "string" && res.data.customApiKey.trim()
        ? res.data.customApiKey.trim()
        : null;
      return {
        schema: LEDGER_SECRETS_SCHEMA,
        customApiKey: key,
        updatedAt: typeof res.data.updatedAt === "string" ? res.data.updatedAt : null,
      };
    } catch (err) {
      if (err?.code === "LEDGER_SYMLINK_FORBIDDEN" || err?.code === "LEDGER_UNSAFE_PATH") throw err;
      secretsCache = null;
      return { schema: LEDGER_SECRETS_SCHEMA, customApiKey: null, updatedAt: null };
    }
  }

  function writeSecrets({ customApiKey }) {
    const clean = typeof customApiKey === "string" && customApiKey.trim() ? customApiKey.trim() : null;
    const next = {
      schema: LEDGER_SECRETS_SCHEMA,
      customApiKey: clean,
      updatedAt: new Date().toISOString(),
    };
    atomicWriteJsonFileSync(ledgerRoot, secretsPath, next, 0o600);
    try {
      const stat = fs.lstatSync(secretsPath, { bigint: true });
      secretsCache = { mtimeNs: stat.mtimeNs, mtimeMs: Number(stat.mtimeMs), size: stat.size, data: structuredClone(next) };
    } catch {
      secretsCache = null;
    }
    return { hasCustomApiKey: Boolean(clean), updatedAt: next.updatedAt };
  }

  function getPublicConfig() {
    const cfg = readConfig();
    let hasCustomApiKey = false;
    try {
      hasCustomApiKey = Boolean(readSecrets().customApiKey);
    } catch {
      hasCustomApiKey = false;
    }
    return {
      ...cfg,
      hasCustomApiKey,
    };
  }

  function chatFilePath(characterId, chatId) {
    const charKey = normalizeCharacterKey(characterId);
    const chatKey = normalizeChatKey(chatId);
    return {
      charKey,
      chatKey,
      cacheKey: `${charKey}::${chatKey}`,
      filePath: path.join(ledgerRoot, charKey, `${chatKey}.json`),
    };
  }

  function readDiskChatRev(filePath) {
    assertNoSymlinkChain(ledgerRoot, filePath);
    let stat;
    try {
      stat = fs.lstatSync(filePath);
    } catch (err) {
      if (err?.code === "ENOENT") return { exists: false, rev: 0 };
      throw err;
    }
    if (stat.isSymbolicLink()) {
      const err = new Error("Symlink file is forbidden in nora-ledger");
      err.code = "LEDGER_SYMLINK_FORBIDDEN";
      throw err;
    }
    if (!stat.isFile()) return { exists: false, rev: 0 };
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
      return { exists: true, rev: isRecord(parsed) ? normalizeNonNegInt(parsed.rev) : 0 };
    } catch {
      return { exists: true, rev: 0 };
    }
  }

  function readChatLedger(characterId, chatId) {
    const { cacheKey, filePath } = chatFilePath(characterId, chatId);
    const res = readCachedJson(filePath, chatCache.get(cacheKey) || null);
    if (!res.exists) {
      chatCache.delete(cacheKey);
      return null;
    }
    setChatCache(cacheKey, res.cache);
    return hydrateChatLedgerEnvelope(res.data);
  }

  function writeChatLedger(characterId, chatId, state, { expectedRev = null } = {}) {
    const { cacheKey, filePath } = chatFilePath(characterId, chatId);
    const diskInfo = readDiskChatRev(filePath);
    if (expectedRev !== null && expectedRev !== undefined) {
      const wantRev = normalizeNonNegInt(expectedRev);
      if (diskInfo.rev !== wantRev) {
        chatCache.delete(cacheKey);
        const err = new Error(`Ledger rev conflict on disk (expected ${wantRev}, actual ${diskInfo.rev})`);
        err.code = "LEDGER_REV_CONFLICT";
        err.expectedRev = wantRev;
        err.actualRev = diskInfo.rev;
        throw err;
      }
    }
    const nextRev = Math.max(diskInfo.rev, normalizeNonNegInt(state?.rev)) + 1;
    const historyFloorOffset = normalizeNonNegInt(state?.historyFloorOffset);
    const payload = {
      ...state,
      schema: LEDGER_CHAT_SCHEMA,
      rev: nextRev,
      historyFloorOffset,
      updatedAt: new Date().toISOString(),
    };
    atomicWriteJsonFileSync(ledgerRoot, filePath, payload, 0o600);
    if (isRecord(state)) {
      state.rev = nextRev;
      state.historyFloorOffset = historyFloorOffset;
    }
    try {
      const stat = fs.lstatSync(filePath, { bigint: true });
      setChatCache(cacheKey, { mtimeNs: stat.mtimeNs, mtimeMs: Number(stat.mtimeMs), size: stat.size, data: structuredClone(payload) });
    } catch {
      chatCache.delete(cacheKey);
    }
    return payload;
  }

  function listCharLedgers(characterId, { excludeChatId = null } = {}) {
    const charKey = normalizeCharacterKey(characterId);
    const excludeKey = excludeChatId ? normalizeChatKey(excludeChatId) : null;
    const charDir = path.join(ledgerRoot, charKey);
    assertNoSymlinkChain(ledgerRoot, charDir);

    let entries;
    try {
      const st = fs.lstatSync(charDir);
      if (st.isSymbolicLink() || !st.isDirectory()) return [];
      entries = fs.readdirSync(charDir, { withFileTypes: true });
    } catch {
      return [];
    }

    const out = [];
    for (const ent of entries) {
      if (ent.isSymbolicLink() || !ent.isFile()) continue;
      if (!ent.name.endsWith(".json") || ent.name.startsWith(".")) continue;
      const chatKey = ent.name.slice(0, -".json".length);
      if (excludeKey && chatKey === excludeKey) continue;
      const filePath = path.join(charDir, ent.name);
      try {
        const cacheKey = `${charKey}::${chatKey}`;
        const res = readCachedJson(filePath, chatCache.get(cacheKey) || null);
        if (res.exists && isRecord(res.data)) {
          setChatCache(cacheKey, res.cache);
          out.push(hydrateChatLedgerEnvelope(res.data));
        }
      } catch {
        // skip unreadable or invalid sibling files
      }
    }
    return out;
  }

  function isCharacterEnabled(config, characterId) {
    if (!config.enabled) return false;
    if (!characterId) return true;
    const override = getCharacterOverride(config, characterId);
    if (override !== null) return override;
    return true;
  }

  return {
    stateRoot: absStateRoot,
    ledgerRoot,
    configPath,
    secretsPath,
    readConfig,
    writeConfig,
    readSecrets,
    writeSecrets,
    getPublicConfig,
    readChatLedger,
    writeChatLedger,
    listCharLedgers,
    getCharacterOverride,
    isCharacterEnabled,
  };
}
