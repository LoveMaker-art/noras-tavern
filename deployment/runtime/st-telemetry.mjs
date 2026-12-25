/**
 * Anonymous, zero-content daily retention & guardrail telemetry sidecar for unmodified SillyTavern.
 *
 * Security & privacy invariants:
 * - Strictly outputs whitelisted low-cardinality counts/buckets under schema `tavern-telemetry/1`.
 * - Never reads, stores, or transmits chat messages, character/card names, filenames, worldbooks,
 *   presets, API keys, model URLs, IP addresses, cookies, or free-text error stacks.
 * - `install_id` is a random UUID v4 bound locally to a non-PII `bound_host_hash` (never transmitted);
 *   cloning an instance to another host automatically mints a fresh UUID v4 and clears inherited counts.
 * - Switch priority: env hard-disable (NORA_TELEMETRY=0/false/off | DO_NOT_TRACK=1)
 *   > user persisted preference (`<stateRoot>/telemetry-config.json` with `source === "user"`)
 *   > channel default (`beta` and `stable` both default on; channel tag preserved for segmented reporting).
 * - Low-frequency dirty-only async upload with 3000ms hard timeout and silent backoff; never blocks ST.
 * - 2C2G-safe bounded asset scanner: dirty-gated >=5min cooldown, max 3 newest `.jsonl` files, <= 200KB & <= 52 lines.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export const TELEMETRY_SCHEMA = "tavern-telemetry/1";
export const DEFAULT_TELEMETRY_ENDPOINT = "https://noratavern.com/api/tavern/events";
export const DEFAULT_UPLOAD_TIMEOUT_MS = 3000;
export const DEFAULT_FIRST_FLUSH_DELAY_MS = 5 * 60 * 1000;
export const DEFAULT_FLUSH_INTERVAL_MS = 60 * 60 * 1000;
export const DEFAULT_PERSIST_INTERVAL_MS = 60 * 1000;
export const DEFAULT_ASSET_RESCAN_COOLDOWN_MS = 5 * 60 * 1000;
export const MAX_BUFFER_DAYS = 7;
export const MAX_PAYLOAD_BYTES = 8192;
export const MAX_CHAT_SCAN_FILES = 3;
export const MAX_CHAT_SCAN_BYTES = 200 * 1024;
export const MAX_CHAT_SCAN_LINES = 52;

const CHAT_SCAN_CHUNK_BYTES = 16 * 1024;
const MAX_PERCENTILE_SAMPLES = 256;
const MAX_SEEN_BOOT_SIDS = 500;
const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const VERSION_RE = /^[a-zA-Z0-9v._-]{1,48}$/;
const ST_VERSION_RE = /^[a-zA-Z0-9._-]{1,32}$/;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const ENV_DISABLE_VALUES = new Set(["0", "false", "off"]);

const CHAR_BUCKETS = new Set(["0", "1", "2-5", "6+"]);
const BINARY_BUCKETS = new Set(["0", "1+"]);
const TURNS_BUCKETS = new Set(["0", "1-9", "10-49", "50+"]);
const PLATFORMS = new Set(["clawnest", "local", "unknown"]);
const PRESET_DIRS = [
  "OpenAI Settings",
  "TextGen Settings",
  "NovelAI Settings",
  "KoboldAI Settings",
  "presets",
];

const UPSTREAM_PRESET_CONTENT_TYPES = new Set([
  "openai_preset",
  "textgen_preset",
  "novel_preset",
  "kobold_preset",
]);

const BUILTIN_EXCLUDED_CHARACTER_FILES = new Set(["default_assistant.png"]);
const BUILTIN_EXCLUDED_CHAT_FOLDERS = new Set(["default_assistant"]);

const BUILTIN_EXCLUDED_PRESET_FILES = new Set([
  "default.json",
  "ap · petals preset.json",
  // Official SillyTavern 1.19.1 default/content/index.json seeded presets
  "deterministic.json",
  "neutral.json",
  "recoveredruins.json",
  "universal-creative.json",
  "universal-light.json",
  "universal-super-creative.json",
  "asper-kayra.json",
  "blended-coffee-kayra.json",
  "blook-kayra.json",
  "carefree-kayra.json",
  "cosmiccube-kayra.json",
  "edgewise-clio.json",
  "fresh-coffee-clio.json",
  "fresh-coffee-kayra.json",
  "green-active-writer-kayra.json",
  "keelback-clio.json",
  "long-press-clio.json",
  "pilotfish-kayra.json",
  "pro_writer-kayra.json",
  "stelenes-kayra.json",
  "talker-chat-clio.json",
  "tea_time-kayra.json",
  "tesseract-kayra.json",
  "vingt-un-clio.json",
  "writers-daemon-kayra.json",
  "erato-dragonfruit.json",
  "erato-golden arrow.json",
  "erato-shosetsu.json",
  "erato-wilder.json",
  "erato-zany scribe.json",
]);

const seededPresetNamesCache = new Map();

function getExcludedPresetLowerNames(stRoot) {
  if (!stRoot || typeof stRoot !== "string") return BUILTIN_EXCLUDED_PRESET_FILES;
  const resolved = path.resolve(stRoot);
  if (seededPresetNamesCache.has(resolved)) {
    return seededPresetNamesCache.get(resolved);
  }
  const excluded = new Set(BUILTIN_EXCLUDED_PRESET_FILES);
  const indexPath = path.join(resolved, "default", "content", "index.json");
  try {
    const stat = fs.lstatSync(indexPath);
    if (stat.isFile() && !stat.isSymbolicLink()) {
      const items = JSON.parse(fs.readFileSync(indexPath, "utf8"));
      if (Array.isArray(items)) {
        for (const item of items) {
          if (!item || typeof item !== "object") continue;
          if (!UPSTREAM_PRESET_CONTENT_TYPES.has(item.type)) continue;
          if (typeof item.filename !== "string" || !item.filename.trim()) continue;
          const base = path.posix.basename(item.filename.replace(/\\/g, "/")).trim().toLowerCase();
          if (base.endsWith(".json")) excluded.add(base);
        }
      }
    }
  } catch {
    // fallback cleanly to BUILTIN_EXCLUDED_PRESET_FILES
  }
  if (seededPresetNamesCache.size >= 16) {
    const firstKey = seededPresetNamesCache.keys().next().value;
    if (firstKey !== undefined) seededPresetNamesCache.delete(firstKey);
  }
  seededPresetNamesCache.set(resolved, excluded);
  return excluded;
}

const TRACKED_POST_PATHS = new Set([
  "/api/secrets/write",
  "/api/characters/import",
  "/api/characters/create",
  "/api/backends/chat-completions/generate",
  "/api/backends/text-completions/generate",
]);

function nonNegInt(value, max = 1_000_000_000) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return 0;
  return Math.min(max, Math.floor(value));
}

function nullableNonNegInt(value, max = 600_000) {
  if (value === null || value === undefined) return null;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return null;
  return Math.min(max, Math.round(value));
}

function sanitizeVersion(raw) {
  const s = String(raw || "").trim().replace(/[^a-zA-Z0-9v._-]/g, "").slice(0, 48);
  return VERSION_RE.test(s) ? s : "unknown";
}

function sanitizeStVersion(raw) {
  const s = String(raw || "").trim().replace(/[^a-zA-Z0-9._-]/g, "").slice(0, 32);
  return ST_VERSION_RE.test(s) ? s : "unknown";
}

export function formatShanghaiDay(ms = Date.now()) {
  const safeMs = typeof ms === "number" && Number.isFinite(ms) ? ms : Date.now();
  return new Date(safeMs + SHANGHAI_OFFSET_MS).toISOString().slice(0, 10);
}

function parseDayIndex(day) {
  if (typeof day !== "string" || !DAY_RE.test(day)) return null;
  const parsed = Date.parse(`${day}T00:00:00Z`);
  return Number.isFinite(parsed) ? Math.floor(parsed / DAY_MS) : null;
}

export function classifyDevice(userAgent) {
  const ua = String(userAgent || "");
  if (!ua) return "unknown";
  if (/iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && /Mobile/i.test(ua))) {
    return "ios";
  }
  if (/Android/i.test(ua)) {
    return "android";
  }
  if (/Windows NT|Macintosh|Mac OS X|Linux|X11|CrOS/i.test(ua)) {
    return "desktop";
  }
  return "unknown";
}

function computePercentile(samples, p) {
  if (!Array.isArray(samples) || samples.length === 0) return null;
  const clean = [];
  for (const v of samples) {
    if (typeof v === "number" && Number.isFinite(v) && v >= 0) {
      clean.push(Math.min(600_000, Math.round(v)));
    }
  }
  if (clean.length === 0) return null;
  clean.sort((a, b) => a - b);
  const idx = Math.min(clean.length - 1, Math.max(0, Math.ceil(p * clean.length) - 1));
  return clean[idx];
}

function pushBoundedSample(arr, value, seenCount) {
  const clamped = Math.min(600_000, Math.max(0, Math.round(value)));
  if (arr.length < MAX_PERCENTILE_SAMPLES) {
    arr.push(clamped);
    return;
  }
  const slot = seenCount % MAX_PERCENTILE_SAMPLES;
  arr[slot] = clamped;
}

function readJsonFileSync(filePath) {
  if (!filePath) return null;
  try {
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function readTextTrimSync(filePath, maxBytes = 512) {
  if (!filePath) return "";
  try {
    const fd = fs.openSync(filePath, "r");
    try {
      const buf = Buffer.alloc(maxBytes);
      const n = fs.readSync(fd, buf, 0, maxBytes, 0);
      return buf.subarray(0, n).toString("utf8").trim();
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return "";
  }
}

function atomicWriteJsonSync(filePath, data, mode = 0o600) {
  try {
    const dir = path.dirname(filePath);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = path.join(dir, `.${path.basename(filePath)}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`);
    const content = `${JSON.stringify(data, null, 2)}\n`;
    fs.writeFileSync(tmp, content, { encoding: "utf8", mode });
    if (process.platform !== "win32") {
      try {
        fs.chmodSync(tmp, mode);
      } catch {
        // ignore chmod failures on exotic filesystems
      }
    }
    fs.renameSync(tmp, filePath);
    return true;
  } catch {
    return false;
  }
}

function readLivewareAppId(livewareAppsPath) {
  const candidates = [];
  if (livewareAppsPath) candidates.push(livewareAppsPath);
  if (process.platform === "linux") {
    candidates.push("/opt/liveware/apps.json", "/opt/data/liveware/apps.json");
  }
  for (const p of candidates) {
    const parsed = readJsonFileSync(p);
    if (!parsed) continue;
    if (typeof parsed.app_id === "string" && parsed.app_id.trim()) return parsed.app_id.trim();
    if (typeof parsed.appId === "string" && parsed.appId.trim()) return parsed.appId.trim();
    if (Array.isArray(parsed.apps)) {
      const stApp = parsed.apps.find((a) => a && typeof a === "object" && (a.id || a.app_id));
      if (stApp) return String(stApp.id || stApp.app_id).trim();
    }
  }
  return "";
}

export function collectLocalHostSignals({ env = process.env, livewareAppsPath = null } = {}) {
  const hostname = (() => {
    try {
      return String(os.hostname() || "").trim();
    } catch {
      return "";
    }
  })();

  let machineId = "";
  if (process.platform === "linux") {
    for (const candidate of ["/etc/machine-id", "/var/lib/dbus/machine-id", "/sys/class/dmi/id/product_uuid"]) {
      const v = readTextTrimSync(candidate, 128);
      if (v) {
        machineId = v;
        break;
      }
    }
  }

  const livewareAppId = String(
    env.LIVEWARE_APP_ID
    || env.CLAWNEST_APP_ID
    || env.CLAWNEST_INSTANCE_ID
    || env.NEST_INSTANCE_ID
    || readLivewareAppId(livewareAppsPath)
    || "",
  ).trim();

  return { hostname, machineId, livewareAppId };
}

export function computeHostHash(signals) {
  const hostname = String(signals?.hostname || "").trim();
  const machineId = String(signals?.machineId || "").trim();
  const livewareAppId = String(signals?.livewareAppId || "").trim();
  return crypto
    .createHash("sha256")
    .update(`nora-host-fp/1:${JSON.stringify([hostname, machineId, livewareAppId])}`)
    .digest("hex");
}

/**
 * Deterministically derives a valid RFC 4122 UUID v4 from `CLAWNEST_INSTANCE_ID`
 * (`SHA-256("nora-clawnest-install-id/1:" + instanceId.trim())[0..15]` with version=4 & variant=10xx).
 * Returns `null` when `instanceId` is absent or blank (non-ClawNest local installs use random UUID v4).
 */
export function deriveClawNestInstallId(instanceId) {
  const trimmed = typeof instanceId === "string" ? instanceId.trim() : "";
  if (!trimmed) return null;
  const digest = crypto
    .createHash("sha256")
    .update(`nora-clawnest-install-id/1:${trimmed}`, "utf8")
    .digest();
  const b = Buffer.from(digest.subarray(0, 16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const hex = b.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

function detectPlatform({ platform = null, env = process.env } = {}) {
  if (typeof platform === "string" && PLATFORMS.has(platform)) return platform;
  if (
    env.CLAWNEST_APP_ID
    || env.CLAWNEST_INSTANCE_ID
    || env.LIVEWARE_APP_ID
    || env.NEST_INSTANCE_ID
  ) {
    return "clawnest";
  }
  if (process.platform === "linux") {
    try {
      if (fs.existsSync("/opt/clawnest") || fs.existsSync("/opt/liveware") || fs.existsSync("/opt/data/skills")) {
        return "clawnest";
      }
    } catch {
      // ignore
    }
  }
  if (process.platform === "darwin" || process.platform === "win32" || process.platform === "linux") {
    return "local";
  }
  return "unknown";
}

function readInstanceMeta({ stateRoot = null, installRoot = null, hermesHome = null, env = process.env } = {}) {
  const resolvedInstallRoot = installRoot
    || (stateRoot && path.basename(path.resolve(stateRoot)) === "tavern-state"
      ? path.dirname(path.resolve(stateRoot))
      : null);

  const hermesCandidates = [];
  if (hermesHome) hermesCandidates.push(hermesHome);
  if (env.HERMES_HOME) hermesCandidates.push(env.HERMES_HOME);
  if (env.ST_MCP_HERMES_HOME) hermesCandidates.push(env.ST_MCP_HERMES_HOME);
  if (env.NORA_MCP_HERMES_HOME) hermesCandidates.push(env.NORA_MCP_HERMES_HOME);
  if (resolvedInstallRoot) hermesCandidates.push(resolvedInstallRoot);
  if (process.platform === "linux") hermesCandidates.push("/opt/data");

  let releaseChannel = null;
  let instanceVersion = null;
  for (const dir of hermesCandidates) {
    const inst = readJsonFileSync(path.join(dir, "nora-instance.json"));
    if (!inst) continue;
    if (inst.releaseChannel === "beta" || inst.releaseChannel === "stable") {
      releaseChannel = inst.releaseChannel;
    }
    if (typeof inst.version === "string" && inst.version.trim()) {
      instanceVersion = inst.version.trim();
    }
    if (releaseChannel || instanceVersion) break;
  }

  let versionFileText = "";
  if (resolvedInstallRoot) {
    // Authoritative v3+ install/update receipt takes precedence over legacy 2.x .tavern-release-version
    const receipt = readJsonFileSync(path.join(resolvedInstallRoot, "tavern-updates", "installed.json"));
    if (receipt && typeof receipt.version === "string" && receipt.version.trim()) {
      versionFileText = receipt.version.trim();
    }
    if (!versionFileText) {
      const manifest = readJsonFileSync(path.join(resolvedInstallRoot, "tavern-updates", "installed-manifest.json"));
      const manifestVer = manifest?.versions?.tavern || manifest?.updateCompatibility?.coreVersion;
      if (typeof manifestVer === "string" && manifestVer.trim()) {
        versionFileText = manifestVer.trim();
      }
    }
    if (!versionFileText) {
      for (const rel of [
        path.join("apps", "tavern-runtime", ".tavern-release-version"),
        path.join("app", ".tavern-release-version"),
        ".tavern-release-version",
      ]) {
        const text = readTextTrimSync(path.join(resolvedInstallRoot, rel), 64);
        if (text) {
          versionFileText = text;
          break;
        }
      }
    }
  }

  return { releaseChannel, detectedVersion: versionFileText || instanceVersion || "" };
}

export function resolveTelemetryPolicy({
  stateRoot = null,
  installRoot = null,
  hermesHome = null,
  version = null,
  channel = null,
  env = process.env,
} = {}) {
  const meta = readInstanceMeta({ stateRoot, installRoot, hermesHome, env });
  const rawVersion = typeof version === "string" && version.trim() ? version.trim() : meta.detectedVersion;
  const resolvedVersion = sanitizeVersion(rawVersion);

  let resolvedChannel;
  if (channel === "beta" || channel === "stable") {
    resolvedChannel = channel;
  } else if (meta.releaseChannel === "beta" || /-(?:beta|rc|alpha)(?:[.\-_0-9a-z]*)?$/i.test(rawVersion || "")) {
    resolvedChannel = "beta";
  } else {
    resolvedChannel = "stable";
  }

  // Priority 1: Env hard-disable
  const envRaw = String(env.NORA_TELEMETRY ?? "").trim().toLowerCase();
  if (ENV_DISABLE_VALUES.has(envRaw)) {
    return { enabled: false, source: "env_disabled", channel: resolvedChannel, version: resolvedVersion };
  }
  const dntRaw = String(env.DO_NOT_TRACK ?? "").trim().toLowerCase();
  if (dntRaw === "1" || dntRaw === "true") {
    return { enabled: false, source: "env_dnt", channel: resolvedChannel, version: resolvedVersion };
  }

  // Priority 2: User persisted explicit preference (<stateRoot>/telemetry-config.json)
  if (stateRoot) {
    const cfg = readJsonFileSync(path.join(stateRoot, "telemetry-config.json"));
    if (cfg && cfg.source === "user" && typeof cfg.enabled === "boolean") {
      return { enabled: cfg.enabled, source: "user", channel: resolvedChannel, version: resolvedVersion };
    }
  }

  // Priority 3: Channel default (both beta and stable default on; tagged by channel)
  if (resolvedChannel === "beta") {
    return { enabled: true, source: "channel_default_beta", channel: "beta", version: resolvedVersion };
  }
  return { enabled: true, source: "channel_default_stable", channel: "stable", version: resolvedVersion };
}

function createEmptyDayBucket() {
  return {
    seq: 0,
    syncedSeq: 0,
    st_boot: {
      opens: 0,
      ready_count: 0,
      bounce_count: 0,
      sw_cached_count: 0,
      device_counts: { ios: 0, android: 0, desktop: 0, unknown: 0 },
      readyMsSamples: [],
      readyMsSeen: 0,
    },
    st_api_setup: {
      attempts: 0,
      ok_count: 0,
      fail_count: 0,
    },
    st_card_import: {
      web_ui_ok: 0,
      web_ui_fail: 0,
      nora_mcp_ok: 0,
      nora_mcp_fail: 0,
      proxy_mcp_ok: 0,
      proxy_mcp_fail: 0,
      err_compressed_photo: 0,
      err_invalid_format: 0,
      err_other: 0,
    },
    st_chat_turn: {
      total: 0,
      ok_count: 0,
      err_4xx: 0,
      err_5xx: 0,
      aborted_count: 0,
      stream_count: 0,
      non_stream_count: 0,
      dur_lt10s: 0,
      dur_s10_30: 0,
      dur_s30_60: 0,
      dur_s60_120: 0,
      dur_gt120s: 0,
      ttfbSamples: [],
      ttfbSeen: 0,
    },
    st_asset_snapshot: null,
    nora_mcp_assist: {
      card_search_ok: 0,
      card_search_fail: 0,
      card_import_ok: 0,
      card_import_fail: 0,
      ext_install_ok: 0,
      ext_install_fail: 0,
      chat_companion_ok: 0,
      config_help_ok: 0,
      config_help_fail: 0,
    },
  };
}

function sanitizeAssetSnapshot(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  if (
    !CHAR_BUCKETS.has(raw.char_bucket)
    || !BINARY_BUCKETS.has(raw.worldbook_bucket)
    || !BINARY_BUCKETS.has(raw.preset_bucket)
    || !TURNS_BUCKETS.has(raw.max_turns_bucket)
  ) {
    return null;
  }
  return {
    char_bucket: raw.char_bucket,
    worldbook_bucket: raw.worldbook_bucket,
    preset_bucket: raw.preset_bucket,
    max_turns_bucket: raw.max_turns_bucket,
  };
}

function sanitizeDayBucket(raw) {
  const clean = createEmptyDayBucket();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return clean;

  clean.seq = nonNegInt(raw.seq);
  clean.syncedSeq = Math.min(clean.seq, nonNegInt(raw.syncedSeq));

  const boot = raw.st_boot && typeof raw.st_boot === "object" ? raw.st_boot : {};
  clean.st_boot.opens = nonNegInt(boot.opens);
  clean.st_boot.ready_count = nonNegInt(boot.ready_count);
  clean.st_boot.bounce_count = nonNegInt(boot.bounce_count);
  clean.st_boot.sw_cached_count = nonNegInt(boot.sw_cached_count);
  const dc = boot.device_counts && typeof boot.device_counts === "object" ? boot.device_counts : {};
  clean.st_boot.device_counts = {
    ios: nonNegInt(dc.ios),
    android: nonNegInt(dc.android),
    desktop: nonNegInt(dc.desktop),
    unknown: nonNegInt(dc.unknown),
  };
  if (Array.isArray(boot.readyMsSamples)) {
    clean.st_boot.readyMsSamples = boot.readyMsSamples
      .filter((n) => typeof n === "number" && Number.isFinite(n) && n >= 0)
      .slice(0, MAX_PERCENTILE_SAMPLES)
      .map((n) => Math.min(600_000, Math.round(n)));
  }
  clean.st_boot.readyMsSeen = Math.max(clean.st_boot.readyMsSamples.length, nonNegInt(boot.readyMsSeen));

  const api = raw.st_api_setup && typeof raw.st_api_setup === "object" ? raw.st_api_setup : {};
  clean.st_api_setup = {
    attempts: nonNegInt(api.attempts),
    ok_count: nonNegInt(api.ok_count),
    fail_count: nonNegInt(api.fail_count),
  };

  const card = raw.st_card_import && typeof raw.st_card_import === "object" ? raw.st_card_import : {};
  clean.st_card_import = {
    web_ui_ok: nonNegInt(card.web_ui_ok),
    web_ui_fail: nonNegInt(card.web_ui_fail),
    nora_mcp_ok: nonNegInt(card.nora_mcp_ok),
    nora_mcp_fail: nonNegInt(card.nora_mcp_fail),
    proxy_mcp_ok: nonNegInt(card.proxy_mcp_ok),
    proxy_mcp_fail: nonNegInt(card.proxy_mcp_fail),
    err_compressed_photo: nonNegInt(card.err_compressed_photo),
    err_invalid_format: nonNegInt(card.err_invalid_format),
    err_other: nonNegInt(card.err_other),
  };

  const chat = raw.st_chat_turn && typeof raw.st_chat_turn === "object" ? raw.st_chat_turn : {};
  clean.st_chat_turn = {
    total: nonNegInt(chat.total),
    ok_count: nonNegInt(chat.ok_count),
    err_4xx: nonNegInt(chat.err_4xx),
    err_5xx: nonNegInt(chat.err_5xx),
    aborted_count: nonNegInt(chat.aborted_count),
    stream_count: nonNegInt(chat.stream_count),
    non_stream_count: nonNegInt(chat.non_stream_count),
    dur_lt10s: nonNegInt(chat.dur_lt10s),
    dur_s10_30: nonNegInt(chat.dur_s10_30),
    dur_s30_60: nonNegInt(chat.dur_s30_60),
    dur_s60_120: nonNegInt(chat.dur_s60_120),
    dur_gt120s: nonNegInt(chat.dur_gt120s),
    ttfbSamples: Array.isArray(chat.ttfbSamples)
      ? chat.ttfbSamples
        .filter((n) => typeof n === "number" && Number.isFinite(n) && n >= 0)
        .slice(0, MAX_PERCENTILE_SAMPLES)
        .map((n) => Math.min(600_000, Math.round(n)))
      : [],
    ttfbSeen: 0,
  };
  clean.st_chat_turn.ttfbSeen = Math.max(clean.st_chat_turn.ttfbSamples.length, nonNegInt(chat.ttfbSeen));

  clean.st_asset_snapshot = sanitizeAssetSnapshot(raw.st_asset_snapshot);

  const mcp = raw.nora_mcp_assist && typeof raw.nora_mcp_assist === "object" ? raw.nora_mcp_assist : {};
  clean.nora_mcp_assist = {
    card_search_ok: nonNegInt(mcp.card_search_ok),
    card_search_fail: nonNegInt(mcp.card_search_fail),
    card_import_ok: nonNegInt(mcp.card_import_ok),
    card_import_fail: nonNegInt(mcp.card_import_fail),
    ext_install_ok: nonNegInt(mcp.ext_install_ok),
    ext_install_fail: nonNegInt(mcp.ext_install_fail),
    chat_companion_ok: nonNegInt(mcp.chat_companion_ok),
    config_help_ok: nonNegInt(mcp.config_help_ok),
    config_help_fail: nonNegInt(mcp.config_help_fail),
  };

  return clean;
}

/**
 * Strictly constructs a `tavern-telemetry/1` payload with zero unknown keys.
 */
export function buildTelemetryPayload(input) {
  const src = input && typeof input === "object" ? input : {};
  const installId = typeof src.install_id === "string" && UUID_V4_RE.test(src.install_id)
    ? src.install_id.toLowerCase()
    : crypto.randomUUID();
  const day = typeof src.day === "string" && DAY_RE.test(src.day) ? src.day : formatShanghaiDay();
  const channel = src.channel === "beta" ? "beta" : "stable";
  const version = sanitizeVersion(src.version);
  const stVersion = sanitizeStVersion(src.st_version);
  const platform = PLATFORMS.has(src.platform) ? src.platform : "unknown";
  const sentAt = typeof src.sent_at === "number" && Number.isSafeInteger(src.sent_at) && src.sent_at > 0
    ? src.sent_at
    : Date.now();

  const boot = src.st_boot && typeof src.st_boot === "object" ? src.st_boot : {};
  const dc = boot.device_counts && typeof boot.device_counts === "object" ? boot.device_counts : {};
  const readyP50 = Array.isArray(boot.readyMsSamples) && boot.readyMsSamples.length > 0
    ? computePercentile(boot.readyMsSamples, 0.5)
    : nullableNonNegInt(boot.ready_ms_p50);
  const readyP95 = Array.isArray(boot.readyMsSamples) && boot.readyMsSamples.length > 0
    ? computePercentile(boot.readyMsSamples, 0.95)
    : nullableNonNegInt(boot.ready_ms_p95);

  const api = src.st_api_setup && typeof src.st_api_setup === "object" ? src.st_api_setup : {};
  const card = src.st_card_import && typeof src.st_card_import === "object" ? src.st_card_import : {};
  const chat = src.st_chat_turn && typeof src.st_chat_turn === "object" ? src.st_chat_turn : {};
  const ttfbP50 = Array.isArray(chat.ttfbSamples) && chat.ttfbSamples.length > 0
    ? computePercentile(chat.ttfbSamples, 0.5)
    : nullableNonNegInt(chat.ttfb_p50_ms);
  const ttfbP95 = Array.isArray(chat.ttfbSamples) && chat.ttfbSamples.length > 0
    ? computePercentile(chat.ttfbSamples, 0.95)
    : nullableNonNegInt(chat.ttfb_p95_ms);

  const mcp = src.nora_mcp_assist && typeof src.nora_mcp_assist === "object" ? src.nora_mcp_assist : {};
  const noraMcpOk = Math.max(nonNegInt(card.nora_mcp_ok), nonNegInt(card.proxy_mcp_ok), nonNegInt(mcp.card_import_ok));
  const noraMcpFail = Math.max(nonNegInt(card.nora_mcp_fail), nonNegInt(card.proxy_mcp_fail), nonNegInt(mcp.card_import_fail));

  return {
    schema: TELEMETRY_SCHEMA,
    install_id: installId,
    day,
    channel,
    version,
    st_version: stVersion,
    platform,
    sent_at: sentAt,
    st_boot: {
      opens: nonNegInt(boot.opens),
      ready_count: nonNegInt(boot.ready_count),
      bounce_count: nonNegInt(boot.bounce_count),
      sw_cached_count: nonNegInt(boot.sw_cached_count),
      ready_ms_p50: readyP50,
      ready_ms_p95: readyP95,
      device_counts: {
        ios: nonNegInt(dc.ios),
        android: nonNegInt(dc.android),
        desktop: nonNegInt(dc.desktop),
        unknown: nonNegInt(dc.unknown),
      },
    },
    st_api_setup: {
      attempts: nonNegInt(api.attempts),
      ok_count: nonNegInt(api.ok_count),
      fail_count: nonNegInt(api.fail_count),
    },
    st_card_import: {
      web_ui_ok: nonNegInt(card.web_ui_ok),
      web_ui_fail: nonNegInt(card.web_ui_fail),
      nora_mcp_ok: noraMcpOk,
      nora_mcp_fail: noraMcpFail,
      err_compressed_photo: nonNegInt(card.err_compressed_photo),
      err_invalid_format: nonNegInt(card.err_invalid_format),
      err_other: nonNegInt(card.err_other),
    },
    st_chat_turn: {
      total: nonNegInt(chat.total),
      ok_count: nonNegInt(chat.ok_count),
      err_4xx: nonNegInt(chat.err_4xx),
      err_5xx: nonNegInt(chat.err_5xx),
      aborted_count: nonNegInt(chat.aborted_count),
      stream_count: nonNegInt(chat.stream_count),
      non_stream_count: nonNegInt(chat.non_stream_count),
      dur_lt10s: nonNegInt(chat.dur_lt10s),
      dur_s10_30: nonNegInt(chat.dur_s10_30),
      dur_s30_60: nonNegInt(chat.dur_s30_60),
      dur_s60_120: nonNegInt(chat.dur_s60_120),
      dur_gt120s: nonNegInt(chat.dur_gt120s),
      ttfb_p50_ms: ttfbP50,
      ttfb_p95_ms: ttfbP95,
    },
    st_asset_snapshot: sanitizeAssetSnapshot(src.st_asset_snapshot),
    nora_mcp_assist: {
      card_search_ok: nonNegInt(mcp.card_search_ok),
      card_search_fail: nonNegInt(mcp.card_search_fail),
      card_import_ok: nonNegInt(mcp.card_import_ok),
      card_import_fail: nonNegInt(mcp.card_import_fail),
      ext_install_ok: nonNegInt(mcp.ext_install_ok),
      ext_install_fail: nonNegInt(mcp.ext_install_fail),
      chat_companion_ok: nonNegInt(mcp.chat_companion_ok),
      config_help_ok: nonNegInt(mcp.config_help_ok),
      config_help_fail: nonNegInt(mcp.config_help_fail),
    },
  };
}

function bucketChars(count) {
  if (count <= 0) return "0";
  if (count === 1) return "1";
  if (count <= 5) return "2-5";
  return "6+";
}

function bucketBinary(count) {
  return count > 0 ? "1+" : "0";
}

function bucketTurns(turns) {
  if (turns <= 0) return "0";
  if (turns <= 9) return "1-9";
  if (turns <= 49) return "10-49";
  return "50+";
}

async function countRegularFiles(dirPath, { ext = null, stopAt = Infinity, excludeLowerNames = null } = {}) {
  let entries;
  try {
    entries = await fsp.readdir(dirPath, { withFileTypes: true });
  } catch {
    return 0;
  }
  let count = 0;
  for (const ent of entries) {
    if (ent.name.startsWith(".") || ent.isSymbolicLink() || !ent.isFile()) continue;
    const lowerName = ent.name.toLowerCase();
    if (ext && !lowerName.endsWith(ext)) continue;
    if (excludeLowerNames && excludeLowerNames.has(lowerName)) continue;
    count += 1;
    if (count >= stopAt) break;
  }
  return count;
}

function hasTopLevelIsUserTrueBeforeMes(text) {
  const trimmed = text.trimStart();
  if (!trimmed.startsWith("{")) return false;
  let i = 1;
  const len = trimmed.length;
  const skipWs = () => {
    while (i < len) {
      const c = trimmed.charCodeAt(i);
      if (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d) i += 1;
      else break;
    }
  };
  const skipString = () => {
    if (trimmed.charCodeAt(i) !== 0x22) return false;
    i += 1;
    while (i < len) {
      const c = trimmed.charCodeAt(i);
      if (c === 0x5c) {
        if (i + 1 >= len) return false;
        i += 2;
        continue;
      }
      if (c === 0x22) {
        i += 1;
        return true;
      }
      i += 1;
    }
    return false;
  };
  const readKey = () => {
    const start = i;
    if (!skipString()) return null;
    try {
      return JSON.parse(trimmed.slice(start, i));
    } catch {
      return null;
    }
  };
  const skipValue = () => {
    skipWs();
    if (i >= len) return false;
    const ch = trimmed[i];
    if (ch === '"') return skipString();
    if (ch === "{" || ch === "[") {
      let depth = 0;
      while (i < len) {
        const c = trimmed[i];
        if (c === '"') {
          if (!skipString()) return false;
          continue;
        }
        if (c === "{" || c === "[") depth += 1;
        else if (c === "}" || c === "]") {
          depth -= 1;
          if (depth === 0) {
            i += 1;
            return true;
          }
        }
        i += 1;
      }
      return false;
    }
    const valStart = i;
    while (i < len && trimmed[i] !== "," && trimmed[i] !== "}") i += 1;
    return i > valStart;
  };

  while (i < len) {
    skipWs();
    if (i >= len || trimmed[i] === "}") return false;
    const key = readKey();
    if (typeof key !== "string") return false;
    skipWs();
    if (trimmed[i] !== ":") return false;
    i += 1;
    skipWs();
    if (key === "mes") return false;
    if (key === "is_user") {
      if (trimmed.startsWith("true", i)) {
        const after = trimmed[i + 4];
        if (
          after === undefined
          || after === ","
          || after === "}"
          || after === " "
          || after === "\t"
          || after === "\r"
          || after === "\n"
        ) {
          return true;
        }
      }
      return false;
    }
    if (!skipValue()) return false;
    skipWs();
    if (trimmed[i] === ",") {
      i += 1;
      continue;
    }
    return false;
  }
  return false;
}

function isLine2UserMessage(line2Chunks, isTruncated) {
  if (line2Chunks.length === 0) return false;
  const text = Buffer.concat(line2Chunks).toString("utf8").trim();
  if (!text || !text.startsWith("{")) return false;
  if (text.endsWith("}")) {
    try {
      const parsed = JSON.parse(text);
      return Boolean(parsed && typeof parsed === "object" && !Array.isArray(parsed) && parsed.is_user === true);
    } catch {
      if (!isTruncated) return false;
    }
  } else if (!isTruncated) {
    return false;
  }
  return hasTopLevelIsUserTrueBeforeMes(text);
}

async function countBoundedJsonlTurns(filePath) {
  let fh = null;
  let bytesReadTotal = 0;
  let newlineCount = 0;
  let hasTrailingBytes = false;
  let reachedEof = false;
  let line2Complete = false;
  const line2Chunks = [];
  try {
    fh = await fsp.open(filePath, "r");
    const buf = Buffer.allocUnsafe(CHAT_SCAN_CHUNK_BYTES);
    while (bytesReadTotal < MAX_CHAT_SCAN_BYTES && newlineCount < MAX_CHAT_SCAN_LINES) {
      const remaining = MAX_CHAT_SCAN_BYTES - bytesReadTotal;
      const toRead = Math.min(CHAT_SCAN_CHUNK_BYTES, remaining);
      const { bytesRead } = await fh.read(buf, 0, toRead, bytesReadTotal);
      if (bytesRead <= 0) {
        reachedEof = true;
        break;
      }
      bytesReadTotal += bytesRead;
      let offset = 0;
      while (offset < bytesRead && newlineCount < MAX_CHAT_SCAN_LINES) {
        const nlIdx = buf.indexOf(0x0a, offset);
        const hasNl = nlIdx !== -1 && nlIdx < bytesRead;
        if (newlineCount === 1) {
          const sliceEnd = hasNl ? nlIdx : bytesRead;
          if (sliceEnd > offset) {
            line2Chunks.push(Buffer.from(buf.subarray(offset, sliceEnd)));
          }
          if (hasNl) {
            line2Complete = true;
          }
        }
        if (!hasNl) {
          hasTrailingBytes = true;
          break;
        }
        newlineCount += 1;
        hasTrailingBytes = false;
        offset = nlIdx + 1;
      }
    }
  } catch {
    line2Chunks.length = 0;
    return { turns: 0, bytesRead: bytesReadTotal };
  } finally {
    if (fh) {
      await fh.close().catch(() => {});
    }
  }

  let totalLines = newlineCount;
  if (newlineCount < MAX_CHAT_SCAN_LINES && hasTrailingBytes) {
    totalLines += 1;
  }
  // ST chat .jsonl line 1 is chat metadata header; line 2 is usually the character's first_mes
  // greeting (is_user !== true), which is deducted unless explicitly marked is_user === true.
  let turns = 0;
  if (totalLines > 1) {
    const line2IsUser = isLine2UserMessage(line2Chunks, !line2Complete && !reachedEof);
    turns = line2IsUser ? totalLines - 1 : Math.max(0, totalLines - 2);
  }
  line2Chunks.length = 0;
  return { turns, bytesRead: bytesReadTotal };
}

/**
 * 2C2G-safe bounded asynchronous asset bucket scanner.
 * Never returns filenames or text content; reads at most 3 newest `.jsonl` files,
 * capping each file at 200KB and 52 lines.
 */
export async function scanAssetBuckets(userDataRoot, options = {}) {
  const started = performance.now();
  const empty = {
    char_bucket: "0",
    worldbook_bucket: "0",
    preset_bucket: "0",
    max_turns_bucket: "0",
  };
  if (!userDataRoot) {
    options?.onMetrics?.({ bytesRead: 0, maxFileBytesRead: 0, filesScanned: 0, durationMs: 0 });
    return empty;
  }

  const charCount = await countRegularFiles(path.join(userDataRoot, "characters"), {
    stopAt: 6,
    excludeLowerNames: BUILTIN_EXCLUDED_CHARACTER_FILES,
  });
  const worldCount = await countRegularFiles(path.join(userDataRoot, "worlds"), { ext: ".json", stopAt: 1 });

  const excludedPresets = getExcludedPresetLowerNames(options?.stRoot);
  let presetCount = 0;
  for (const dirName of PRESET_DIRS) {
    presetCount += await countRegularFiles(path.join(userDataRoot, dirName), {
      ext: ".json",
      stopAt: 1,
      excludeLowerNames: excludedPresets,
    });
    if (presetCount >= 1) break;
  }

  // Collect candidate .jsonl files from chats/ (top level + 1 level of character subdirectories)
  const MAX_CHAT_CANDIDATES = 500;
  const chatFiles = [];
  const chatsRoot = path.join(userDataRoot, "chats");
  try {
    const topEntries = await fsp.readdir(chatsRoot, { withFileTypes: true });
    for (const ent of topEntries) {
      if (chatFiles.length >= MAX_CHAT_CANDIDATES) break;
      if (ent.name.startsWith(".") || ent.isSymbolicLink()) continue;
      const full = path.join(chatsRoot, ent.name);
      if (ent.isFile() && ent.name.toLowerCase().endsWith(".jsonl")) {
        try {
          const st = await fsp.lstat(full);
          if (st.isFile() && !st.isSymbolicLink()) chatFiles.push({ path: full, mtimeMs: st.mtimeMs });
        } catch {
          // skip disappearing file
        }
      } else if (ent.isDirectory()) {
        if (BUILTIN_EXCLUDED_CHAT_FOLDERS.has(ent.name.toLowerCase())) continue;
        try {
          const subEntries = await fsp.readdir(full, { withFileTypes: true });
          for (const sub of subEntries) {
            if (chatFiles.length >= MAX_CHAT_CANDIDATES) break;
            if (sub.name.startsWith(".") || sub.isSymbolicLink() || !sub.isFile()) continue;
            if (!sub.name.toLowerCase().endsWith(".jsonl")) continue;
            const subFull = path.join(full, sub.name);
            try {
              const st = await fsp.lstat(subFull);
              if (st.isFile() && !st.isSymbolicLink()) chatFiles.push({ path: subFull, mtimeMs: st.mtimeMs });
            } catch {
              // skip
            }
          }
        } catch {
          // skip unreadable subdir
        }
      }
    }
  } catch {
    // chats directory optional
  }

  chatFiles.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const newest = chatFiles.slice(0, MAX_CHAT_SCAN_FILES);

  let maxTurns = 0;
  let totalBytesRead = 0;
  let maxFileBytesRead = 0;
  for (const item of newest) {
    const { turns, bytesRead } = await countBoundedJsonlTurns(item.path);
    totalBytesRead += bytesRead;
    if (bytesRead > maxFileBytesRead) maxFileBytesRead = bytesRead;
    if (turns > maxTurns) maxTurns = turns;
  }

  const durationMs = performance.now() - started;
  options?.onMetrics?.({
    bytesRead: totalBytesRead,
    maxFileBytesRead,
    filesScanned: newest.length,
    durationMs,
  });

  return {
    char_bucket: bucketChars(charCount),
    worldbook_bucket: bucketBinary(worldCount),
    preset_bucket: bucketBinary(presetCount),
    max_turns_bucket: bucketTurns(maxTurns),
  };
}

function isMcpHttpRequest(headers) {
  if (!headers || typeof headers !== "object") return false;
  if (headers["x-nora-mcp"] || headers["x-nora-source"] === "mcp") return true;
  const ua = String(headers["user-agent"] || "").trim();
  const hasBrowserOrigin = Boolean(headers.referer || headers.origin || headers["sec-ch-ua"]);
  return !hasBrowserOrigin && /^(?:node|undici|nora-st-mcp)\b/i.test(ua);
}

function defaultMcpBaseline() {
  return {
    initialized: false,
    cardImportSuccess: 0,
    cardImportFailure: 0,
    extensionInstallSuccess: 0,
    extensionInstallFailure: 0,
    lightChatReadCount: 0,
    lightChatSearchCount: 0,
    cardSearchSuccess: 0,
    cardSearchFailure: 0,
    configHelpSuccess: 0,
    configHelpFailure: 0,
    cardImportCompressedPhoto: 0,
    cardImportInvalidFormat: 0,
    cardImportOtherError: 0,
  };
}

function readMcpStatsCounters(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  return {
    cardImportSuccess: nonNegInt(raw.cardImportSuccess ?? raw.card_import_ok),
    cardImportFailure: nonNegInt(raw.cardImportFailure ?? raw.card_import_fail),
    extensionInstallSuccess: nonNegInt(raw.extensionInstallSuccess ?? raw.ext_install_ok),
    extensionInstallFailure: nonNegInt(raw.extensionInstallFailure ?? raw.ext_install_fail),
    lightChatReadCount: nonNegInt(raw.lightChatReadCount),
    lightChatSearchCount: nonNegInt(raw.lightChatSearchCount),
    cardSearchSuccess: nonNegInt(raw.cardSearchSuccess ?? raw.card_search_ok),
    cardSearchFailure: nonNegInt(raw.cardSearchFailure ?? raw.card_search_fail),
    configHelpSuccess: nonNegInt(raw.configHelpSuccess ?? raw.config_help_ok),
    configHelpFailure: nonNegInt(raw.configHelpFailure ?? raw.config_help_fail),
    cardImportCompressedPhoto: nonNegInt(raw.cardImportCompressedPhoto ?? raw.err_compressed_photo),
    cardImportInvalidFormat: nonNegInt(raw.cardImportInvalidFormat ?? raw.err_invalid_format),
    cardImportOtherError: nonNegInt(raw.cardImportOtherError ?? raw.err_other),
    updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : "",
  };
}

function inferStateRoot({ stateRoot, configPath, dataRoot }) {
  if (stateRoot) return path.resolve(stateRoot);
  if (configPath) {
    const cfgDir = path.dirname(path.resolve(configPath));
    if (path.basename(cfgDir) === "vanilla-st-runtime" || path.basename(cfgDir) === "native-runtime") {
      return path.dirname(cfgDir);
    }
    return cfgDir;
  }
  if (dataRoot) {
    const resolvedData = path.resolve(dataRoot);
    if (path.basename(resolvedData) === "vanilla-st" || path.basename(resolvedData) === "native") {
      return path.dirname(resolvedData);
    }
    return resolvedData;
  }
  return null;
}

export function createTelemetryCollector(options = {}) {
  const env = options.env || process.env;
  const now = typeof options.now === "function" ? options.now : () => Date.now();
  const fetcher = typeof options.fetcher === "function" ? options.fetcher : globalThis.fetch;
  const assetScanner = typeof options.assetScanner === "function" ? options.assetScanner : scanAssetBuckets;

  const stateRoot = inferStateRoot({
    stateRoot: options.stateRoot,
    configPath: options.configPath,
    dataRoot: options.dataRoot,
  });
  const installRoot = options.installRoot
    ? path.resolve(options.installRoot)
    : (stateRoot && path.basename(stateRoot) === "tavern-state" ? path.dirname(stateRoot) : null);
  const stRoot = options.stRoot
    ? path.resolve(options.stRoot)
    : (installRoot ? path.join(installRoot, "apps", "sillytavern-vanilla") : null);
  const hermesHome = options.hermesHome ? path.resolve(options.hermesHome) : null;

  const runtimeLogsDir = options.logsDir
    ? path.resolve(options.logsDir)
    : (stateRoot ? path.join(stateRoot, "vanilla-st-runtime", "logs") : null);
  const identityPath = options.identityPath
    || (runtimeLogsDir ? path.join(runtimeLogsDir, "telemetry-identity.json") : null);
  const bufferPath = options.bufferPath
    || (runtimeLogsDir ? path.join(runtimeLogsDir, "telemetry-buffer.json") : null);
  const mcpStatsPath = options.mcpStatsPath
    || (stateRoot ? path.join(stateRoot, "logs", "nora-mcp-stats.json") : null);
  const userDataRoot = options.userDataRoot
    || (options.dataRoot ? path.join(path.resolve(options.dataRoot), "default-user")
      : (stateRoot ? path.join(stateRoot, "vanilla-st", "default-user") : null));

  const endpoint = String(options.endpoint || env.NORA_TELEMETRY_ENDPOINT || DEFAULT_TELEMETRY_ENDPOINT);
  const uploadTimeoutMs = Number.isFinite(options.uploadTimeoutMs) && options.uploadTimeoutMs > 0
    ? options.uploadTimeoutMs
    : DEFAULT_UPLOAD_TIMEOUT_MS;
  const firstFlushDelayMs = Number.isFinite(options.firstFlushDelayMs) && options.firstFlushDelayMs >= 0
    ? options.firstFlushDelayMs
    : DEFAULT_FIRST_FLUSH_DELAY_MS;
  const flushIntervalMs = Number.isFinite(options.flushIntervalMs) && options.flushIntervalMs > 0
    ? options.flushIntervalMs
    : DEFAULT_FLUSH_INTERVAL_MS;
  const persistIntervalMs = Number.isFinite(options.persistIntervalMs) && options.persistIntervalMs > 0
    ? options.persistIntervalMs
    : DEFAULT_PERSIST_INTERVAL_MS;
  const assetRescanCooldownMs = Number.isFinite(options.assetRescanCooldownMs) && options.assetRescanCooldownMs >= 0
    ? options.assetRescanCooldownMs
    : DEFAULT_ASSET_RESCAN_COOLDOWN_MS;

  const stVersion = sanitizeStVersion(options.stVersion || "unknown");
  const platform = detectPlatform({ platform: options.platform, env });

  // 1. Initialize or rotate host-bound UUID v4 identity
  const hostSignals = options.hostSignals || collectLocalHostSignals({
    env,
    livewareAppsPath: options.livewareAppsPath || null,
  });
  const currentHostHash = computeHostHash(hostSignals);

  let identity = {
    install_id: "",
    bound_host_hash: currentHostHash,
    rotated: false,
  };

  const existingIdentity = readJsonFileSync(identityPath);
  if (
    existingIdentity
    && typeof existingIdentity.install_id === "string"
    && UUID_V4_RE.test(existingIdentity.install_id)
    && existingIdentity.bound_host_hash === currentHostHash
  ) {
    identity.install_id = existingIdentity.install_id.toLowerCase();
    identity.rotated = false;
  } else {
    const rawInstanceId = options.hostSignals && !options.env
      ? (options.hostSignals.clawnestInstanceId ?? "")
      : env.CLAWNEST_INSTANCE_ID;
    identity.install_id = deriveClawNestInstallId(rawInstanceId) || crypto.randomUUID();
    identity.rotated = Boolean(existingIdentity);
    if (identityPath) {
      atomicWriteJsonSync(identityPath, {
        schema: "tavern-telemetry-identity/1",
        install_id: identity.install_id,
        bound_host_hash: currentHostHash,
        created_at: new Date(now()).toISOString(),
      }, 0o600);
    }
  }

  // 2. Load or reset local 7-day buffer
  let state = {
    schema: "tavern-telemetry-buffer/1",
    lastAssetScanDay: null,
    lastAssetScanAt: 0,
    lastAssetScanSeq: 0,
    mcpStatsBaseline: defaultMcpBaseline(),
    days: {},
  };

  if (!identity.rotated && bufferPath) {
    const stored = readJsonFileSync(bufferPath);
    if (stored && stored.days && typeof stored.days === "object" && !Array.isArray(stored.days)) {
      if (typeof stored.lastAssetScanDay === "string" && DAY_RE.test(stored.lastAssetScanDay)) {
        state.lastAssetScanDay = stored.lastAssetScanDay;
      }
      if (typeof stored.lastAssetScanAt === "number" && Number.isFinite(stored.lastAssetScanAt) && stored.lastAssetScanAt >= 0) {
        state.lastAssetScanAt = Math.trunc(stored.lastAssetScanAt);
      }
      if (typeof stored.lastAssetScanSeq === "number" && Number.isFinite(stored.lastAssetScanSeq) && stored.lastAssetScanSeq >= 0) {
        state.lastAssetScanSeq = Math.trunc(stored.lastAssetScanSeq);
      }
      if (stored.mcpStatsBaseline && typeof stored.mcpStatsBaseline === "object") {
        state.mcpStatsBaseline = { ...defaultMcpBaseline(), ...stored.mcpStatsBaseline };
      }
      for (const [dayKey, bucketRaw] of Object.entries(stored.days)) {
        if (DAY_RE.test(dayKey)) {
          state.days[dayKey] = sanitizeDayBucket(bucketRaw);
        }
      }
    }
  } else if (identity.rotated && bufferPath) {
    // Cloned host: overwrite inherited buffer immediately so zero source counts survive
    atomicWriteJsonSync(bufferPath, state, 0o600);
  }

  // Track recent boot session IDs in memory only (never persisted) to deduplicate multi-stage beacons
  const seenBootSids = new Map();
  let persistTimer = null;
  let firstFlushTimer = null;
  let periodicFlushTimer = null;
  let bufferNeedsDiskSync = false;
  let flushInFlight = null;
  let backoffUntilMs = 0;
  let consecutiveFailures = 0;
  let stopped = false;

  function pruneOldDays(todayDay) {
    const todayIdx = parseDayIndex(todayDay);
    if (todayIdx === null) return;
    for (const dayKey of Object.keys(state.days)) {
      const idx = parseDayIndex(dayKey);
      if (idx === null || (todayIdx - idx) >= MAX_BUFFER_DAYS || (todayIdx - idx) < -1) {
        delete state.days[dayKey];
      }
    }
  }

  pruneOldDays(formatShanghaiDay(now()));

  function getOrCreateDayBucket(dayKey) {
    pruneOldDays(dayKey);
    if (!state.days[dayKey]) {
      state.days[dayKey] = createEmptyDayBucket();
    }
    return state.days[dayKey];
  }

  function schedulePersist() {
    bufferNeedsDiskSync = true;
    if (!bufferPath || persistTimer || stopped) return;
    persistTimer = setTimeout(() => {
      persistTimer = null;
      persistNow();
    }, persistIntervalMs);
    persistTimer.unref?.();
  }

  function scheduleFirstFlushIfNeeded() {
    if (stopped || options.autoStart === false || firstFlushTimer || periodicFlushTimer) return;
    firstFlushTimer = setTimeout(() => {
      firstFlushTimer = null;
      flush({ includeAssetScan: true }).catch(() => {});
      if (!stopped && !periodicFlushTimer) {
        periodicFlushTimer = setInterval(() => {
          flush({ includeAssetScan: true }).catch(() => {});
        }, flushIntervalMs);
        periodicFlushTimer.unref?.();
      }
    }, firstFlushDelayMs);
    firstFlushTimer.unref?.();
  }

  function markBucketDirty(bucket) {
    bucket.seq += 1;
    schedulePersist();
    scheduleFirstFlushIfNeeded();
  }

  function persistNow() {
    if (persistTimer) {
      clearTimeout(persistTimer);
      persistTimer = null;
    }
    pruneOldDays(formatShanghaiDay(now()));
    bufferNeedsDiskSync = false;
    if (!bufferPath) return false;
    return atomicWriteJsonSync(bufferPath, state, 0o600);
  }

  function getPolicy() {
    return resolveTelemetryPolicy({
      stateRoot,
      installRoot,
      hermesHome,
      version: options.version || null,
      channel: options.channel || null,
      env,
    });
  }

  function recordBootEvent(payload, userAgent = "") {
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) return;
    const stage = typeof payload.stage === "string" ? payload.stage : "";
    if (!stage) return;

    const today = formatShanghaiDay(now());
    const bucket = getOrCreateDayBucket(today);
    const sid = typeof payload.sid === "string" && payload.sid.trim()
      ? `${today}:${payload.sid.trim().slice(0, 32)}`
      : null;

    let sidState = sid ? seenBootSids.get(sid) : null;
    if (!sidState) {
      sidState = { opened: false, ready: false, bounced: false, swCached: false };
      if (sid) {
        if (seenBootSids.size >= MAX_SEEN_BOOT_SIDS) {
          const oldestKey = seenBootSids.keys().next().value;
          if (oldestKey !== undefined) seenBootSids.delete(oldestKey);
        }
        seenBootSids.set(sid, sidState);
      }
    }

    let changed = false;
    if (!sidState.opened) {
      sidState.opened = true;
      bucket.st_boot.opens += 1;
      const dev = classifyDevice(userAgent);
      bucket.st_boot.device_counts[dev] += 1;
      changed = true;
    }

    if (stage === "ready" && !sidState.ready) {
      sidState.ready = true;
      bucket.st_boot.ready_count += 1;
      if (typeof payload.readyMs === "number" && Number.isFinite(payload.readyMs) && payload.readyMs >= 0) {
        pushBoundedSample(bucket.st_boot.readyMsSamples, payload.readyMs, bucket.st_boot.readyMsSeen);
        bucket.st_boot.readyMsSeen += 1;
      }
      if (!sidState.swCached && payload.sw && typeof payload.sw === "object" && payload.sw.controlled === true) {
        sidState.swCached = true;
        bucket.st_boot.sw_cached_count += 1;
      }
      changed = true;
    } else if (stage === "pagehide" && !sidState.ready && !sidState.bounced) {
      sidState.bounced = true;
      bucket.st_boot.bounce_count += 1;
      changed = true;
    }

    if (changed) markBucketDirty(bucket);
  }

  function isTrackedHttpPath(method, urlPath) {
    return String(method || "").toUpperCase() === "POST" && TRACKED_POST_PATHS.has(urlPath);
  }

  function recordHttpEvent({
    method,
    path: urlPath,
    status = 0,
    ttfbMs = null,
    totalMs = 0,
    aborted = false,
    contentType = "",
    isStream = false,
    headers = null,
  } = {}) {
    if (!isTrackedHttpPath(method, urlPath)) return;
    const today = formatShanghaiDay(now());
    const bucket = getOrCreateDayBucket(today);
    const code = Number.isFinite(status) ? Math.trunc(status) : 0;

    if (urlPath === "/api/secrets/write") {
      bucket.st_api_setup.attempts += 1;
      if (!aborted && code >= 200 && code < 400) {
        bucket.st_api_setup.ok_count += 1;
      } else {
        bucket.st_api_setup.fail_count += 1;
      }
      markBucketDirty(bucket);
      return;
    }

    if (urlPath === "/api/characters/import" || urlPath === "/api/characters/create") {
      const ok = !aborted && code >= 200 && code < 400;
      if (isMcpHttpRequest(headers)) {
        if (ok) {
          bucket.st_card_import.proxy_mcp_ok += 1;
          bucket.st_card_import.nora_mcp_ok = Math.max(
            bucket.st_card_import.nora_mcp_ok,
            bucket.st_card_import.proxy_mcp_ok,
          );
        } else {
          bucket.st_card_import.proxy_mcp_fail += 1;
          bucket.st_card_import.nora_mcp_fail = Math.max(
            bucket.st_card_import.nora_mcp_fail,
            bucket.st_card_import.proxy_mcp_fail,
          );
        }
      } else if (ok) {
        bucket.st_card_import.web_ui_ok += 1;
      } else {
        bucket.st_card_import.web_ui_fail += 1;
        if (code === 400 || code === 415 || code === 422) {
          bucket.st_card_import.err_invalid_format += 1;
        } else {
          bucket.st_card_import.err_other += 1;
        }
      }
      markBucketDirty(bucket);
      return;
    }

    if (
      urlPath === "/api/backends/chat-completions/generate"
      || urlPath === "/api/backends/text-completions/generate"
    ) {
      const ct = bucket.st_chat_turn;
      ct.total += 1;
      if (aborted) {
        ct.aborted_count += 1;
      } else if (code >= 200 && code < 300) {
        ct.ok_count += 1;
      } else if (code >= 400 && code < 500) {
        ct.err_4xx += 1;
      } else if (code >= 500 || code === 0) {
        ct.err_5xx += 1;
      }

      const ctHeader = String(contentType || "").toLowerCase();
      if (Boolean(isStream) || ctHeader.includes("text/event-stream")) {
        ct.stream_count += 1;
      } else {
        ct.non_stream_count += 1;
      }

      const dur = Number.isFinite(totalMs) && totalMs >= 0 ? totalMs : 0;
      if (dur < 10_000) ct.dur_lt10s += 1;
      else if (dur < 30_000) ct.dur_s10_30 += 1;
      else if (dur < 60_000) ct.dur_s30_60 += 1;
      else if (dur < 120_000) ct.dur_s60_120 += 1;
      else ct.dur_gt120s += 1;

      if (typeof ttfbMs === "number" && Number.isFinite(ttfbMs) && ttfbMs >= 0) {
        pushBoundedSample(ct.ttfbSamples, ttfbMs, ct.ttfbSeen);
        ct.ttfbSeen += 1;
      }
      markBucketDirty(bucket);
    }
  }

  async function syncMcpStats() {
    if (!mcpStatsPath) return false;
    let raw;
    try {
      const txt = await fsp.readFile(mcpStatsPath, "utf8");
      raw = JSON.parse(txt);
    } catch {
      return false;
    }
    const curr = readMcpStatsCounters(raw);
    if (!curr) return false;

    const today = formatShanghaiDay(now());
    const base = state.mcpStatsBaseline;
    const wasInitialized = Boolean(base.initialized);
    const parsedUpdatedAt = curr.updatedAt ? Date.parse(curr.updatedAt) : Number.NaN;
    const updatedDay = Number.isFinite(parsedUpdatedAt) ? formatShanghaiDay(parsedUpdatedAt) : "";
    const countInitialAsToday = !base.initialized && updatedDay === today;

    const deltaOf = (key) => {
      const c = curr[key];
      const p = nonNegInt(base[key]);
      if (!base.initialized) return countInitialAsToday ? c : 0;
      if (c >= p) return c - p;
      return c; // stats file reset
    };

    const deltas = {
      card_search_ok: deltaOf("cardSearchSuccess"),
      card_search_fail: deltaOf("cardSearchFailure"),
      card_import_ok: deltaOf("cardImportSuccess"),
      card_import_fail: deltaOf("cardImportFailure"),
      ext_install_ok: deltaOf("extensionInstallSuccess"),
      ext_install_fail: deltaOf("extensionInstallFailure"),
      chat_companion_ok: deltaOf("lightChatReadCount") + deltaOf("lightChatSearchCount"),
      config_help_ok: deltaOf("configHelpSuccess"),
      config_help_fail: deltaOf("configHelpFailure"),
      err_compressed_photo: deltaOf("cardImportCompressedPhoto"),
      err_invalid_format: deltaOf("cardImportInvalidFormat"),
      err_other: deltaOf("cardImportOtherError"),
    };

    const nextBaseline = {
      initialized: true,
      cardImportSuccess: curr.cardImportSuccess,
      cardImportFailure: curr.cardImportFailure,
      extensionInstallSuccess: curr.extensionInstallSuccess,
      extensionInstallFailure: curr.extensionInstallFailure,
      lightChatReadCount: curr.lightChatReadCount,
      lightChatSearchCount: curr.lightChatSearchCount,
      cardSearchSuccess: curr.cardSearchSuccess,
      cardSearchFailure: curr.cardSearchFailure,
      configHelpSuccess: curr.configHelpSuccess,
      configHelpFailure: curr.configHelpFailure,
      cardImportCompressedPhoto: curr.cardImportCompressedPhoto,
      cardImportInvalidFormat: curr.cardImportInvalidFormat,
      cardImportOtherError: curr.cardImportOtherError,
    };
    const baselineChanged = !wasInitialized || Object.keys(nextBaseline).some((k) => base[k] !== nextBaseline[k]);
    state.mcpStatsBaseline = nextBaseline;

    const anyDelta = Object.values(deltas).some((v) => v > 0);
    if (!anyDelta) {
      if (baselineChanged) schedulePersist();
      return false;
    }

    const bucket = getOrCreateDayBucket(today);
    bucket.nora_mcp_assist.card_search_ok += deltas.card_search_ok;
    bucket.nora_mcp_assist.card_search_fail += deltas.card_search_fail;
    bucket.nora_mcp_assist.card_import_ok += deltas.card_import_ok;
    bucket.nora_mcp_assist.card_import_fail += deltas.card_import_fail;
    bucket.nora_mcp_assist.ext_install_ok += deltas.ext_install_ok;
    bucket.nora_mcp_assist.ext_install_fail += deltas.ext_install_fail;
    bucket.nora_mcp_assist.chat_companion_ok += deltas.chat_companion_ok;
    bucket.nora_mcp_assist.config_help_ok += deltas.config_help_ok;
    bucket.nora_mcp_assist.config_help_fail += deltas.config_help_fail;

    bucket.st_card_import.nora_mcp_ok = Math.max(
      bucket.st_card_import.nora_mcp_ok,
      bucket.nora_mcp_assist.card_import_ok,
    );
    bucket.st_card_import.nora_mcp_fail = Math.max(
      bucket.st_card_import.nora_mcp_fail,
      bucket.nora_mcp_assist.card_import_fail,
    );
    bucket.st_card_import.err_compressed_photo += deltas.err_compressed_photo;
    bucket.st_card_import.err_invalid_format += deltas.err_invalid_format;
    bucket.st_card_import.err_other += deltas.err_other;

    markBucketDirty(bucket);
    return true;
  }

  async function maybeScanAssets({ forceIfDirty = false } = {}) {
    if (!userDataRoot) return null;
    const currentMs = now();
    const today = formatShanghaiDay(currentMs);
    const currentSeq = state.days[today]?.seq ?? 0;
    if (state.lastAssetScanDay === today) {
      const hasNewActivity = currentSeq > (state.lastAssetScanSeq ?? 0);
      const cooldownElapsed = forceIfDirty || (currentMs - (state.lastAssetScanAt ?? 0)) >= assetRescanCooldownMs;
      if (!hasNewActivity || !cooldownElapsed) {
        return state.days[today]?.st_asset_snapshot ?? null;
      }
    }
    const seqBeforeScan = currentSeq;
    try {
      const scanResult = assetScanner === scanAssetBuckets
        ? await assetScanner(userDataRoot, { stRoot })
        : await assetScanner(userDataRoot);
      const snapshot = sanitizeAssetSnapshot(scanResult);
      state.lastAssetScanDay = today;
      state.lastAssetScanAt = currentMs;
      if (snapshot) {
        const bucket = getOrCreateDayBucket(today);
        const hadConcurrentMutation = bucket.seq !== seqBeforeScan;
        const prev = bucket.st_asset_snapshot;
        const changed = !prev
          || prev.char_bucket !== snapshot.char_bucket
          || prev.worldbook_bucket !== snapshot.worldbook_bucket
          || prev.preset_bucket !== snapshot.preset_bucket
          || prev.max_turns_bucket !== snapshot.max_turns_bucket;
        bucket.st_asset_snapshot = snapshot;
        if (changed) {
          markBucketDirty(bucket);
        } else {
          schedulePersist();
        }
        state.lastAssetScanSeq = hadConcurrentMutation ? seqBeforeScan : bucket.seq;
      } else {
        state.lastAssetScanSeq = seqBeforeScan;
        schedulePersist();
      }
      return snapshot;
    } catch {
      return null;
    }
  }

  function buildDayPayload(dayKey) {
    const policy = getPolicy();
    const bucket = state.days[dayKey] || createEmptyDayBucket();
    return buildTelemetryPayload({
      install_id: identity.install_id,
      day: dayKey,
      channel: policy.channel,
      version: policy.version,
      st_version: stVersion,
      platform,
      sent_at: Math.trunc(now()),
      st_boot: bucket.st_boot,
      st_api_setup: bucket.st_api_setup,
      st_card_import: bucket.st_card_import,
      st_chat_turn: bucket.st_chat_turn,
      st_asset_snapshot: bucket.st_asset_snapshot,
      nora_mcp_assist: bucket.nora_mcp_assist,
    });
  }

  function buildCurrentDayPayload() {
    return buildDayPayload(formatShanghaiDay(now()));
  }

  function applyFailureBackoff(retryAfterSeconds = null) {
    consecutiveFailures += 1;
    let delaySec;
    if (typeof retryAfterSeconds === "number" && Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0) {
      delaySec = Math.min(86400, Math.max(60, Math.round(retryAfterSeconds)));
    } else {
      delaySec = Math.min(6 * 3600, 300 * (2 ** Math.min(6, consecutiveFailures - 1)));
    }
    backoffUntilMs = now() + delaySec * 1000;
  }

  async function flush({ ignoreBackoff = false, includeAssetScan = false, forceAssetRescan = false } = {}) {
    if (flushInFlight) return flushInFlight;
    flushInFlight = (async () => {
      try {
        const policy = getPolicy();
        await syncMcpStats().catch(() => {});
        const todayKey = formatShanghaiDay(now());
        if (includeAssetScan && state.days[todayKey]) {
          await maybeScanAssets({ forceIfDirty: forceAssetRescan }).catch(() => {});
        }
        pruneOldDays(todayKey);

        if (!policy.enabled) {
          if (bufferNeedsDiskSync) persistNow();
          return { sent: 0, reason: "disabled", policy };
        }
        if (!ignoreBackoff && now() < backoffUntilMs) {
          if (bufferNeedsDiskSync) persistNow();
          return { sent: 0, reason: "backoff", policy };
        }
        if (typeof fetcher !== "function") {
          return { sent: 0, reason: "no_fetcher", policy };
        }

        const dirtyDays = Object.keys(state.days)
          .filter((d) => state.days[d] && state.days[d].seq > state.days[d].syncedSeq)
          .sort();
        if (dirtyDays.length === 0) {
          if (bufferNeedsDiskSync) persistNow();
          return { sent: 0, reason: "clean", policy };
        }

        let sent = 0;
        for (const dayKey of dirtyDays) {
          const bucket = state.days[dayKey];
          if (!bucket) continue;
          const seqSnapshot = bucket.seq;
          const payload = buildDayPayload(dayKey);
          const bodyStr = JSON.stringify(payload);
          if (Buffer.byteLength(bodyStr, "utf8") > MAX_PAYLOAD_BYTES) {
            continue;
          }

          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), uploadTimeoutMs);
          timer.unref?.();

          let res;
          try {
            res = await fetcher(endpoint, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: bodyStr,
              signal: controller.signal,
            });
          } catch {
            applyFailureBackoff();
            persistNow();
            return { sent, reason: "network_error", policy };
          } finally {
            clearTimeout(timer);
          }

          if (res && res.status >= 200 && res.status < 300) {
            let bodyJson = null;
            try {
              if (typeof res.json === "function") bodyJson = await res.json();
            } catch {
              bodyJson = null;
            }
            if (bodyJson && bodyJson.paused === true) {
              const retrySec = Number(bodyJson.retry_after_seconds);
              applyFailureBackoff(Number.isFinite(retrySec) && retrySec > 0 ? retrySec : 3600);
              persistNow();
              return { sent, paused: true, reason: "paused", policy };
            }
            bucket.syncedSeq = Math.max(bucket.syncedSeq, seqSnapshot);
            consecutiveFailures = 0;
            backoffUntilMs = 0;
            sent += 1;
            continue;
          }

          if (res && res.status === 429) {
            const retryHeader = res.headers?.get?.("retry-after");
            const retrySec = retryHeader ? Number(retryHeader) : null;
            applyFailureBackoff(Number.isFinite(retrySec) ? retrySec : null);
            persistNow();
            return { sent, reason: "rate_limited", status: 429, policy };
          }

          applyFailureBackoff();
          persistNow();
          return { sent, reason: "http_error", status: res?.status || 0, policy };
        }

        persistNow();
        return { sent, reason: "ok", policy };
      } catch {
        return { sent: 0, reason: "internal_error" };
      }
    })().finally(() => {
      flushInFlight = null;
    });
    return flushInFlight;
  }

  function stop() {
    stopped = true;
    if (persistTimer) {
      clearTimeout(persistTimer);
      persistTimer = null;
    }
    if (firstFlushTimer) {
      clearTimeout(firstFlushTimer);
      firstFlushTimer = null;
    }
    if (periodicFlushTimer) {
      clearInterval(periodicFlushTimer);
      periodicFlushTimer = null;
    }
    if (bufferNeedsDiskSync) {
      persistNow();
    }
  }

  async function shutdown() {
    if (firstFlushTimer) {
      clearTimeout(firstFlushTimer);
      firstFlushTimer = null;
    }
    if (periodicFlushTimer) {
      clearInterval(periodicFlushTimer);
      periodicFlushTimer = null;
    }
    try {
      await flush({ includeAssetScan: true, forceAssetRescan: true });
    } catch {
      // silent on shutdown
    } finally {
      stop();
    }
  }

  scheduleFirstFlushIfNeeded();

  return {
    getIdentity: () => ({ ...identity }),
    getPolicy,
    isTrackedHttpPath,
    recordBootEvent,
    recordHttpEvent,
    syncMcpStats,
    maybeScanAssets,
    buildDayPayload,
    buildCurrentDayPayload,
    persistNow,
    flush,
    stop,
    shutdown,
  };
}
