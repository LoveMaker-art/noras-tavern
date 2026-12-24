/**
 * Pure-Node synchronous ClawNest default SillyTavern API initializer.
 *
 * Responsibilities:
 * 1. Runs synchronously inside `st-edge-proxy.mjs` right before spawning unmodified
 *    SillyTavern `server.js` (zero race, < 5ms, zero external dependencies).
 * 2. Reads `providers.clawling.{api,api_key,default_model}` strictly read-only from
 *    `HERMES_HOME/config.yaml`. Non-ClawNest local installs or `NORA_SKIP_DEFAULT_ST_API=1`
 *    are strict no-ops.
 * 3. Seeds blank SillyTavern instances (new clones and upgraded blank beta instances)
 *    using official ST 1.19.1 `SecretManager` multi-secret format (`_migrated: []`,
 *    `api_key_custom` array, `0o600` atomic write) + incremental `settings.json` merge.
 * 4. Guarantees 100% protection for veteran users with any existing Chat Completion key,
 *    `custom_url`, `reverse_proxy`, or Connection Profile — zero bytes modified, permanently
 *    marked `userOverridden: true`.
 * 5. Detects manual edits/deletions made via ST Web UI on restart and permanently yields
 *    control (`userOverridden: true`).
 * 6. Clone defense-in-depth: binds state to a privacy-safe SHA-256 `boundInstanceHash`
 *    derived from `CLAWNEST_INSTANCE_ID`, isolates cross-container stale `userOverridden`
 *    markers, safely re-seeds stripped/emptied platform-default clones, and refreshes
 *    rotated `api_key` / `api` / `default_model` in-place so clones never share keys.
 * 7. Never writes plaintext API keys or plaintext `CLAWNEST_INSTANCE_ID` to
 *    `vanilla-st-default-api.json` or logs.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const DEFAULT_API_STATE_FILENAME = "vanilla-st-default-api.json";
export const DEFAULT_API_STATE_SCHEMA = "nora-vanilla-st-default-api/1";
export const SEEDED_BY_CLAWLING = "clawling-platform-default";
export const DEFAULT_PROVIDER_NAME = "clawling";
export const DEFAULT_PROFILE_LABEL = "ClawNest 平台默认（消耗 CSP）";
export const LEGACY_DEFAULT_PROFILE_LABELS = Object.freeze(["ClawNest 平台默认"]);
export const KNOWN_DEFAULT_PROFILE_LABELS = Object.freeze([
  DEFAULT_PROFILE_LABEL,
  ...LEGACY_DEFAULT_PROFILE_LABELS,
]);
export const DEFAULT_BILLING_SCOPE = "clawnest_csp";
export const DEFAULT_BILLING_NOTICE =
  "当前使用 ClawNest 平台默认模型，酒馆对话会消耗平台点数（CSP）；随时可通过诺拉或 SillyTavern 设置切换为自备外部 API Key。";

export const CHAT_COMPLETION_SECRET_KEYS = Object.freeze([
  "api_key_openai",
  "api_key_claude",
  "api_key_makersuite",
  "api_key_openrouter",
  "api_key_ai21",
  "api_key_mistralai",
  "api_key_cohere",
  "api_key_perplexity",
  "api_key_groq",
  "api_key_deepseek",
  "api_key_xai",
  "api_key_moonshot",
  "api_key_siliconflow",
  "api_key_minimax",
  "api_key_chutes",
  "api_key_electronhub",
  "api_key_nanogpt",
  "api_key_aimlapi",
  "api_key_pollinations",
  "api_key_fireworks",
  "api_key_zai",
  "api_key_cometapi",
  "api_key_custom",
  "api_key_vertexai",
  "api_key_azure_openai",
]);

const INSTANCE_HASH_PREFIX = "nora-default-api-instance/1:";
const PLACEHOLDER_VALUE_RE =
  /^(?:your[_-]?api[_-]?key|replace[_-]?me|change[_-]?me|changeme|placeholder|todo|none|null|dummy|test[_-]?key|xxx+|sk-x+|sk-\.\.\.|<[^>]+>|\$\{[^}]+\}|\{\{[^}]+\}\})$/i;

function isRecord(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isKnownDefaultProfileLabel(label) {
  return typeof label === "string" && KNOWN_DEFAULT_PROFILE_LABELS.includes(label);
}

function isLegacyDefaultProfileLabel(label) {
  return typeof label === "string" && LEGACY_DEFAULT_PROFILE_LABELS.includes(label);
}

function seededProfileHasLegacyLabel(settingsObj, seededProfileId) {
  if (!seededProfileId || !isRecord(settingsObj)) return false;
  const ext = isRecord(settingsObj.extension_settings) ? settingsObj.extension_settings : {};
  const connMgr = isRecord(ext.connectionManager) ? ext.connectionManager : {};
  const profiles = Array.isArray(connMgr.profiles) ? connMgr.profiles.filter(isRecord) : [];
  const seededProfile = profiles.find((p) => p.id === seededProfileId);
  return Boolean(seededProfile && isLegacyDefaultProfileLabel(seededProfile.name));
}

function sha256Hex(value) {
  return crypto.createHash("sha256").update(String(value), "utf8").digest("hex");
}

function computeBoundInstanceHash(env) {
  const instanceId = typeof env?.CLAWNEST_INSTANCE_ID === "string"
    ? env.CLAWNEST_INSTANCE_ID.trim()
    : "";
  if (!instanceId) return null;
  return sha256Hex(`${INSTANCE_HASH_PREFIX}${instanceId}`);
}

function stripTrailingSlashes(url) {
  return String(url ?? "").replace(/\/+$/, "");
}

function normalizeUrlForCompare(url) {
  try {
    return stripTrailingSlashes(new URL(url).toString());
  } catch {
    return stripTrailingSlashes(url);
  }
}

function isTruthySkipFlag(raw) {
  const normalized = String(raw ?? "").trim().toLowerCase();
  return normalized === "1" || normalized === "true" || normalized === "yes" || normalized === "on";
}

function isPlaceholderValue(value) {
  const trimmed = String(value ?? "").trim();
  if (!trimmed) return true;
  return PLACEHOLDER_VALUE_RE.test(trimmed);
}

function parseYamlScalar(rawValue) {
  const trimmed = String(rawValue ?? "").trim();
  if (!trimmed || trimmed.startsWith("#")) return null;

  // Double-quoted YAML scalar
  if (trimmed.startsWith('"')) {
    let out = "";
    let closed = false;
    for (let i = 1; i < trimmed.length; i += 1) {
      const ch = trimmed[i];
      if (ch === "\\" && i + 1 < trimmed.length) {
        const next = trimmed[i + 1];
        if (next === '"') out += '"';
        else if (next === "\\") out += "\\";
        else if (next === "n") out += "\n";
        else if (next === "r") out += "\r";
        else if (next === "t") out += "\t";
        else out += next;
        i += 1;
        continue;
      }
      if (ch === '"') {
        const trailing = trimmed.slice(i + 1).trim();
        if (trailing && !trailing.startsWith("#")) return null;
        closed = true;
        break;
      }
      out += ch;
    }
    return closed ? out : null;
  }

  // Single-quoted YAML scalar ('' escapes a literal ')
  if (trimmed.startsWith("'")) {
    let out = "";
    let closed = false;
    for (let i = 1; i < trimmed.length; i += 1) {
      const ch = trimmed[i];
      if (ch === "'") {
        if (trimmed[i + 1] === "'") {
          out += "'";
          i += 1;
          continue;
        }
        const trailing = trimmed.slice(i + 1).trim();
        if (trailing && !trailing.startsWith("#")) return null;
        closed = true;
        break;
      }
      out += ch;
    }
    return closed ? out : null;
  }

  // Unquoted scalar: strip trailing comment only when preceded by whitespace
  const withoutComment = trimmed.replace(/\s+#.*$/, "").trim();
  if (!withoutComment) return null;
  if (/^(?:null|~|none)$/i.test(withoutComment)) return null;
  return withoutComment;
}

function validateClawlingApiUrl(rawUrl) {
  const trimmed = String(rawUrl ?? "").trim();
  if (!trimmed || isPlaceholderValue(trimmed)) return null;
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (!parsed.hostname) return null;
  if (parsed.username || parsed.password) return null;
  if (parsed.protocol === "https:") {
    return trimmed;
  }
  if (
    parsed.protocol === "http:" &&
    parsed.hostname.toLowerCase() === "api.clawling.io" &&
    !parsed.port
  ) {
    parsed.protocol = "https:";
    return parsed.toString();
  }
  return null;
}

/**
 * Strictly parses `providers.clawling.{api, api_key, default_model}` from a
 * Hermes `config.yaml` string without external YAML libraries.
 * Returns null if missing, malformed, non-https, or placeholder.
 */
export function parseClawlingProviderFromYaml(yamlText) {
  if (typeof yamlText !== "string" || !yamlText || yamlText.includes("\0")) {
    return null;
  }
  const clean = yamlText.replace(/^\uFEFF/, "");
  const lines = clean.split(/\r?\n/);

  let inProviders = false;
  let providersIndent = -1;
  let inClawling = false;
  let clawlingIndent = -1;
  let clawlingFieldIndent = -1;
  const extracted = {};

  for (const rawLine of lines) {
    if (!rawLine.trim()) continue;
    const indentMatch = rawLine.match(/^([ \t]*)/);
    const indentStr = indentMatch ? indentMatch[1] : "";
    if (indentStr.includes("\t")) continue;
    const indent = indentStr.length;
    const trimmed = rawLine.slice(indent);
    if (trimmed.startsWith("#")) continue;

    // Exit clawling block if indentation returns to or above clawling header
    if (inClawling && indent <= clawlingIndent) {
      inClawling = false;
      clawlingIndent = -1;
      clawlingFieldIndent = -1;
    }
    // Exit providers block if indentation returns to or above providers header
    if (inProviders && indent <= providersIndent) {
      inProviders = false;
      providersIndent = -1;
    }

    if (!inProviders) {
      if (indent === 0 && /^providers\s*:\s*(?:#.*)?$/.test(trimmed)) {
        inProviders = true;
        providersIndent = indent;
      }
      continue;
    }

    if (!inClawling) {
      if (/^clawling\s*:\s*(?:#.*)?$/.test(trimmed)) {
        inClawling = true;
        clawlingIndent = indent;
        clawlingFieldIndent = -1;
      }
      continue;
    }

    // Inside providers.clawling: only read direct child scalar keys
    if (clawlingFieldIndent === -1) {
      clawlingFieldIndent = indent;
    }
    if (indent !== clawlingFieldIndent) {
      continue;
    }

    const kvMatch = trimmed.match(/^([A-Za-z0-9_-]+)\s*:(.*)$/);
    if (!kvMatch) continue;
    const key = kvMatch[1];
    const rest = kvMatch[2];
    if (key === "api" || key === "api_key" || key === "default_model") {
      const value = parseYamlScalar(rest);
      if (value !== null) {
        extracted[key] = value;
      }
    }
  }

  const api = validateClawlingApiUrl(extracted.api);
  const apiKey = typeof extracted.api_key === "string" ? extracted.api_key.trim() : "";
  const defaultModel = typeof extracted.default_model === "string" ? extracted.default_model.trim() : "";

  if (!api) return null;
  if (!apiKey || isPlaceholderValue(apiKey) || /[\r\n]/.test(apiKey)) return null;
  if (!defaultModel || isPlaceholderValue(defaultModel) || /[\r\n\s]/.test(defaultModel)) return null;

  return { api, apiKey, defaultModel };
}

function inferPaths({ stateRoot = null, configPath = null, dataRoot = null } = {}) {
  let resolvedStateRoot = stateRoot ? path.resolve(stateRoot) : null;
  let resolvedDataRoot = dataRoot ? path.resolve(dataRoot) : null;

  if (!resolvedStateRoot && configPath) {
    const cfgDir = path.dirname(path.resolve(configPath));
    const base = path.basename(cfgDir);
    resolvedStateRoot = base === "vanilla-st-runtime" || base === "native-runtime"
      ? path.dirname(cfgDir)
      : cfgDir;
  }

  if (!resolvedStateRoot && resolvedDataRoot) {
    const base = path.basename(resolvedDataRoot);
    resolvedStateRoot = base === "vanilla-st" || base === "native"
      ? path.dirname(resolvedDataRoot)
      : resolvedDataRoot;
  }

  if (!resolvedDataRoot && resolvedStateRoot) {
    resolvedDataRoot = path.join(resolvedStateRoot, "vanilla-st");
  }

  if (!resolvedStateRoot || !resolvedDataRoot) {
    return null;
  }

  const userDataRoot = path.join(resolvedDataRoot, "default-user");
  return {
    stateRoot: resolvedStateRoot,
    dataRoot: resolvedDataRoot,
    userDataRoot,
    secretsPath: path.join(userDataRoot, "secrets.json"),
    settingsPath: path.join(userDataRoot, "settings.json"),
    statePath: path.join(resolvedStateRoot, DEFAULT_API_STATE_FILENAME),
  };
}

function resolveHermesConfigPath({ hermesConfigPath = null, hermesHome = null, stateRoot = null, env = process.env } = {}) {
  if (hermesConfigPath) {
    const p = path.resolve(hermesConfigPath);
    return fs.existsSync(p) ? p : null;
  }

  const candidates = [];
  if (hermesHome) candidates.push(hermesHome);
  if (env.HERMES_HOME) candidates.push(env.HERMES_HOME);
  if (env.ST_MCP_HERMES_HOME) candidates.push(env.ST_MCP_HERMES_HOME);
  if (env.NORA_MCP_HERMES_HOME) candidates.push(env.NORA_MCP_HERMES_HOME);
  if (stateRoot && path.basename(path.resolve(stateRoot)) === "tavern-state") {
    candidates.push(path.dirname(path.resolve(stateRoot)));
  }
  if (!hermesHome && process.platform === "linux") {
    candidates.push("/opt/data");
  }

  const seen = new Set();
  for (const dir of candidates) {
    if (!dir) continue;
    const resolved = path.resolve(dir);
    if (seen.has(resolved)) continue;
    seen.add(resolved);
    const candidate = path.join(resolved, "config.yaml");
    try {
      if (fs.statSync(candidate).isFile()) {
        return candidate;
      }
    } catch {
      // ignore missing/unreadable candidate
    }
  }
  return null;
}

function readJsonFileStrict(filePath) {
  if (!filePath || !fs.existsSync(filePath)) {
    return { exists: false, valid: true, data: null, rawBytes: null };
  }
  try {
    const rawBytes = fs.readFileSync(filePath);
    const parsed = JSON.parse(rawBytes.toString("utf8"));
    if (!isRecord(parsed)) {
      return { exists: true, valid: false, data: null, rawBytes };
    }
    return { exists: true, valid: true, data: parsed, rawBytes };
  } catch {
    return { exists: true, valid: false, data: null, rawBytes: null };
  }
}

function atomicWriteJsonSync(filePath, data, mode = 0o600) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(
    dir,
    `.${path.basename(filePath)}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`,
  );
  const encoded = `${JSON.stringify(data, null, 2)}\n`;
  try {
    fs.writeFileSync(tmp, encoded, { encoding: "utf8", mode });
    if (process.platform !== "win32") {
      try {
        fs.chmodSync(tmp, mode);
      } catch {
        // ignore chmod failures on exotic filesystems
      }
    }
    fs.renameSync(tmp, filePath);
  } catch (error) {
    try {
      fs.unlinkSync(tmp);
    } catch {
      // ignore cleanup error
    }
    throw error;
  }
}

function hasSecretEntries(rawValue) {
  if (typeof rawValue === "string") {
    return rawValue.trim().length > 0;
  }
  if (Array.isArray(rawValue)) {
    return rawValue.some((entry) => {
      if (typeof entry === "string") return entry.trim().length > 0;
      if (!isRecord(entry)) return false;
      const val = typeof entry.value === "string" ? entry.value.trim() : "";
      const id = typeof entry.id === "string" ? entry.id.trim() : "";
      return val.length > 0 || id.length > 0;
    });
  }
  return false;
}

function isOfficialOrMatchingClawlingUrl(rawUrl, clawlingApi) {
  const validated = validateClawlingApiUrl(rawUrl);
  if (!validated) return false;
  const normalizedTarget = validateClawlingApiUrl(clawlingApi);
  if (normalizedTarget && normalizeUrlForCompare(validated) === normalizeUrlForCompare(normalizedTarget)) {
    return true;
  }
  try {
    const parsed = new URL(validated);
    return parsed.hostname.toLowerCase() === "api.clawling.io";
  } catch {
    return false;
  }
}

function hasOtherChatCompletionSecrets(secretsObj) {
  if (!isRecord(secretsObj)) return false;
  return CHAT_COMPLETION_SECRET_KEYS.some((key) => key !== "api_key_custom" && hasSecretEntries(secretsObj[key]));
}

function hasExistingChatCompletionSecret(secretsObj) {
  if (!isRecord(secretsObj)) return false;
  if (hasOtherChatCompletionSecrets(secretsObj)) return true;
  const rawCustom = secretsObj.api_key_custom;
  if (typeof rawCustom === "string") {
    return rawCustom.trim().length > 0;
  }
  if (Array.isArray(rawCustom)) {
    return rawCustom.some((entry) => {
      if (typeof entry === "string") return entry.trim().length > 0;
      if (!isRecord(entry)) return false;
      const val = typeof entry.value === "string" ? entry.value.trim() : "";
      if (val.length > 0) return true;
      const id = typeof entry.id === "string" ? entry.id.trim() : "";
      return id.length > 0 && !isKnownDefaultProfileLabel(entry.label);
    });
  }
  return false;
}

function hasNonEmptyCustomSecretValue(secretsObj) {
  if (!isRecord(secretsObj)) return false;
  const rawCustom = secretsObj.api_key_custom;
  if (typeof rawCustom === "string") {
    return rawCustom.trim().length > 0;
  }
  if (!Array.isArray(rawCustom)) return false;
  return rawCustom.some((entry) => {
    if (typeof entry === "string") return entry.trim().length > 0;
    if (!isRecord(entry)) return false;
    return typeof entry.value === "string" && entry.value.trim().length > 0;
  });
}

function evaluateFirstTimeSettings(settingsObj, clawlingApi) {
  if (!isRecord(settingsObj)) {
    return { isVeteranConfig: false, reusableDefaultProfile: null };
  }
  if (settingsObj.main_api && settingsObj.main_api !== "openai") {
    return { isVeteranConfig: true, reusableDefaultProfile: null };
  }

  const oai = isRecord(settingsObj.oai_settings) ? settingsObj.oai_settings : {};
  if (oai.reverse_proxy && String(oai.reverse_proxy).trim()) {
    return { isVeteranConfig: true, reusableDefaultProfile: null };
  }

  const ext = isRecord(settingsObj.extension_settings) ? settingsObj.extension_settings : {};
  const connMgr = isRecord(ext.connectionManager) ? ext.connectionManager : {};
  const rawProfiles = connMgr.profiles;
  if (rawProfiles !== undefined && rawProfiles !== null && !Array.isArray(rawProfiles)) {
    return { isVeteranConfig: true, reusableDefaultProfile: null };
  }
  const profiles = Array.isArray(rawProfiles) ? rawProfiles : [];
  const hasCustomUrl = Boolean(oai.custom_url && String(oai.custom_url).trim());
  const hasProfiles = profiles.length > 0;

  if (hasCustomUrl || hasProfiles) {
    if (oai.chat_completion_source && oai.chat_completion_source !== "custom") {
      return { isVeteranConfig: true, reusableDefaultProfile: null };
    }
  }

  if (hasCustomUrl && !isOfficialOrMatchingClawlingUrl(oai.custom_url, clawlingApi)) {
    return { isVeteranConfig: true, reusableDefaultProfile: null };
  }

  if (profiles.length === 0) {
    return { isVeteranConfig: false, reusableDefaultProfile: null };
  }
  if (profiles.length !== 1 || !isRecord(profiles[0])) {
    return { isVeteranConfig: true, reusableDefaultProfile: null };
  }

  const profile = profiles[0];
  if (!isKnownDefaultProfileLabel(profile.name)) {
    return { isVeteranConfig: true, reusableDefaultProfile: null };
  }
  if (profile.api && profile.api !== "custom") {
    return { isVeteranConfig: true, reusableDefaultProfile: null };
  }
  const profileApiUrl = profile["api-url"];
  if (
    profileApiUrl
    && String(profileApiUrl).trim()
    && !isOfficialOrMatchingClawlingUrl(profileApiUrl, clawlingApi)
  ) {
    return { isVeteranConfig: true, reusableDefaultProfile: null };
  }

  const hasValidSelectedProfile =
    connMgr.selectedProfile === undefined
    || (typeof profile.id === "string" && profile.id.length > 0 && connMgr.selectedProfile === profile.id);
  if (!hasValidSelectedProfile) {
    return { isVeteranConfig: true, reusableDefaultProfile: null };
  }

  return { isVeteranConfig: false, reusableDefaultProfile: profile };
}

function detectSettingsOrOtherSecretOverride(state, settingsObj, secretsObj) {
  if (!isRecord(settingsObj)) return "settings_missing";
  const oai = isRecord(settingsObj.oai_settings) ? settingsObj.oai_settings : {};
  if (settingsObj.main_api !== "openai") return "main_api_changed";
  if (oai.chat_completion_source !== "custom") return "source_changed";
  if (oai.custom_url !== state.apiUrl) return "custom_url_changed";
  if (oai.custom_model !== state.model) return "custom_model_changed";

  if (state.seededProfileId) {
    const ext = isRecord(settingsObj.extension_settings) ? settingsObj.extension_settings : {};
    const connMgr = isRecord(ext.connectionManager) ? ext.connectionManager : {};
    const profiles = Array.isArray(connMgr.profiles) ? connMgr.profiles.filter(isRecord) : [];
    if (
      profiles.length !== 1
      || profiles[0].id !== state.seededProfileId
      || connMgr.selectedProfile !== state.seededProfileId
    ) {
      return "profile_changed";
    }
    const seededProfile = profiles[0];
    if (
      typeof seededProfile.name === "string"
      && seededProfile.name.trim()
      && !isKnownDefaultProfileLabel(seededProfile.name)
    ) {
      return "profile_renamed";
    }
  }

  if (hasOtherChatCompletionSecrets(secretsObj)) return "other_chat_secret_added";
  return null;
}

function detectCustomSecretOverride(state, secretsObj, currentKeySha256) {
  if (!isRecord(secretsObj)) return "secrets_missing";
  const customEntries = Array.isArray(secretsObj.api_key_custom) ? secretsObj.api_key_custom.filter(isRecord) : [];
  if (customEntries.length !== 1) return "custom_secret_modified";
  const seededEntry = customEntries[0];
  if (seededEntry.id !== state.seededSecretId || seededEntry.active !== true) {
    return "custom_secret_changed";
  }
  const entryVal = typeof seededEntry.value === "string" ? seededEntry.value : "";
  if (!entryVal) return "custom_secret_empty";
  if (
    typeof seededEntry.label === "string"
    && seededEntry.label.trim()
    && !isKnownDefaultProfileLabel(seededEntry.label)
  ) {
    return "custom_secret_renamed";
  }

  // If config.yaml key did NOT rotate, yet secrets.json value changed, user edited the key directly.
  if (state.keySha256 && currentKeySha256 === state.keySha256 && sha256Hex(entryVal) !== state.keySha256) {
    return "custom_secret_value_edited";
  }

  return null;
}

function needsAutoConnectFill(settingsObj) {
  if (!isRecord(settingsObj)) return true;
  const powerUser = isRecord(settingsObj.power_user) ? settingsObj.power_user : null;
  return !powerUser || powerUser.auto_connect === undefined;
}

function ensureAutoConnectDefault(settingsObj) {
  const nextPowerUser = isRecord(settingsObj.power_user) ? { ...settingsObj.power_user } : {};
  if (nextPowerUser.auto_connect === undefined) {
    nextPowerUser.auto_connect = true;
  }
  settingsObj.power_user = nextPowerUser;
}

function updateSeededSettings(settingsObj, state, clawling, seededSecretId) {
  const nextSettings = structuredClone(settingsObj);
  ensureAutoConnectDefault(nextSettings);
  const nextOai = isRecord(nextSettings.oai_settings) ? { ...nextSettings.oai_settings } : {};
  nextOai.custom_url = clawling.api;
  nextOai.custom_model = clawling.defaultModel;
  nextSettings.oai_settings = nextOai;

  if (state.seededProfileId) {
    const nextExt = isRecord(nextSettings.extension_settings) ? { ...nextSettings.extension_settings } : {};
    const nextConnMgr = isRecord(nextExt.connectionManager) ? { ...nextExt.connectionManager } : {};
    if (Array.isArray(nextConnMgr.profiles)) {
      nextConnMgr.profiles = nextConnMgr.profiles.map((entry) => {
        if (!isRecord(entry) || entry.id !== state.seededProfileId) return entry;
        return {
          ...entry,
          ...(isLegacyDefaultProfileLabel(entry.name) ? { name: DEFAULT_PROFILE_LABEL } : {}),
          model: clawling.defaultModel,
          "api-url": clawling.api,
          ...(seededSecretId ? { "secret-id": seededSecretId } : {}),
        };
      });
    }
    nextExt.connectionManager = nextConnMgr;
    nextSettings.extension_settings = nextExt;
  }
  return nextSettings;
}

function writeSecretsAndOptionalSettings(paths, secretsFile, nextSecrets, nextSettings) {
  if (nextSecrets) {
    atomicWriteJsonSync(paths.secretsPath, nextSecrets, 0o600);
  }
  if (nextSettings) {
    try {
      atomicWriteJsonSync(paths.settingsPath, nextSettings, 0o644);
    } catch (settingsErr) {
      if (nextSecrets) {
        try {
          if (secretsFile.exists && secretsFile.rawBytes) {
            fs.writeFileSync(paths.secretsPath, secretsFile.rawBytes, { mode: 0o600 });
          } else {
            fs.unlinkSync(paths.secretsPath);
          }
        } catch {
          // best-effort rollback
        }
      }
      throw settingsErr;
    }
  }
}

/**
 * Synchronously ensures a blank ClawNest vanilla SillyTavern instance has the
 * container's `providers.clawling` default API pre-wired before ST boots.
 * Never throws; never logs plaintext API keys.
 */
export function ensureDefaultVanillaStApi(options = {}) {
  const env = options.env || process.env;
  const nowIso = typeof options.now === "function"
    ? new Date(options.now()).toISOString()
    : new Date().toISOString();
  const warn = typeof options.warn === "function"
    ? options.warn
    : (msg) => console.warn(`[vanilla-st-default-api] ${msg}`);

  try {
    if (isTruthySkipFlag(env.NORA_SKIP_DEFAULT_ST_API)) {
      return { status: "skipped", reason: "env_disabled", state: null };
    }

    const paths = inferPaths({
      stateRoot: options.stateRoot,
      configPath: options.configPath,
      dataRoot: options.dataRoot,
    });
    if (!paths) {
      return { status: "skipped", reason: "missing_paths", state: null };
    }

    const currentInstanceHash = computeBoundInstanceHash(env);

    // Fast path: permanently yielded on the same instance (or when instance fingerprint is unavailable).
    // If a stale userOverridden marker from another container leaks into a new clone, re-evaluate from disk.
    const stateFile = readJsonFileStrict(paths.statePath);
    const existingState = stateFile.exists && stateFile.valid ? stateFile.data : null;
    const existingBoundHash =
      typeof existingState?.boundInstanceHash === "string" && existingState.boundInstanceHash.trim()
        ? existingState.boundInstanceHash.trim()
        : null;
    const isCrossContainerOverride = Boolean(
      existingState?.userOverridden === true
      && existingBoundHash
      && currentInstanceHash
      && existingBoundHash !== currentInstanceHash,
    );
    if (existingState?.userOverridden === true && !isCrossContainerOverride) {
      return { status: "skipped", reason: "user_overridden", state: existingState };
    }
    const activeState = isCrossContainerOverride ? null : existingState;

    // Read Hermes config.yaml strictly read-only
    const hermesConfigPath = resolveHermesConfigPath({
      hermesConfigPath: options.hermesConfigPath,
      hermesHome: options.hermesHome,
      stateRoot: paths.stateRoot,
      env,
    });
    if (!hermesConfigPath) {
      return { status: "skipped", reason: "no_hermes_config", state: existingState };
    }

    let rawYaml = "";
    try {
      rawYaml = fs.readFileSync(hermesConfigPath, "utf8");
    } catch {
      warn("Hermes config.yaml could not be read; skipping default ST API setup.");
      return { status: "skipped", reason: "unreadable_hermes_config", state: existingState };
    }

    const clawling = parseClawlingProviderFromYaml(rawYaml);
    if (!clawling) {
      return { status: "skipped", reason: "no_valid_clawling_provider", state: existingState };
    }

    const currentKeySha256 = sha256Hex(clawling.apiKey);

    const secretsFile = readJsonFileStrict(paths.secretsPath);
    if (secretsFile.exists && !secretsFile.valid) {
      warn("Existing secrets.json is not valid JSON; leaving untouched.");
      return { status: "skipped", reason: "corrupt_secrets_json", state: existingState };
    }
    const settingsFile = readJsonFileStrict(paths.settingsPath);
    if (settingsFile.exists && !settingsFile.valid) {
      warn("Existing settings.json is not valid JSON; leaving untouched.");
      return { status: "skipped", reason: "corrupt_settings_json", state: existingState };
    }

    // Branch 1: Previously seeded by clawling-platform-default and not overridden
    if (activeState?.seededBy === SEEDED_BY_CLAWLING) {
      const nextBoundInstanceHash = currentInstanceHash ?? existingBoundHash;

      const settingsDivergence = detectSettingsOrOtherSecretOverride(
        activeState,
        settingsFile.data,
        secretsFile.data,
      );
      if (settingsDivergence) {
        const overriddenState = {
          ...activeState,
          schema: DEFAULT_API_STATE_SCHEMA,
          boundInstanceHash: nextBoundInstanceHash,
          userOverridden: true,
          overriddenReason: settingsDivergence,
          updatedAt: nowIso,
        };
        atomicWriteJsonSync(paths.statePath, overriddenState, 0o600);
        return { status: "overridden", reason: settingsDivergence, state: overriddenState };
      }

      const isClonedInstance = Boolean(
        (existingBoundHash && currentInstanceHash && existingBoundHash !== currentInstanceHash)
        || (activeState.keySha256 && currentKeySha256 !== activeState.keySha256),
      );

      // Re-seed secrets in-place if secrets.json was stripped (deleted) by packaging/cleaning,
      // or if a cloned container arrives with no valid non-empty api_key_custom value.
      if (!secretsFile.exists || (isClonedInstance && !hasNonEmptyCustomSecretValue(secretsFile.data))) {
        const seededSecretId =
          typeof activeState.seededSecretId === "string" && activeState.seededSecretId.trim()
            ? activeState.seededSecretId.trim()
            : crypto.randomUUID();
        const nextSecrets = secretsFile.data ? structuredClone(secretsFile.data) : {};
        if (!Array.isArray(nextSecrets._migrated)) {
          nextSecrets._migrated = [];
        }
        nextSecrets.api_key_custom = [
          {
            id: seededSecretId,
            value: clawling.apiKey,
            label: DEFAULT_PROFILE_LABEL,
            active: true,
          },
        ];

        const profileLabelNeedsRefresh = seededProfileHasLegacyLabel(
          settingsFile.data,
          activeState.seededProfileId,
        );
        const autoConnectNeedsFill = needsAutoConnectFill(settingsFile.data);
        const settingsChanged =
          clawling.api !== activeState.apiUrl
          || clawling.defaultModel !== activeState.model
          || seededSecretId !== activeState.seededSecretId
          || profileLabelNeedsRefresh
          || autoConnectNeedsFill;
        const nextSettings = settingsChanged
          ? updateSeededSettings(settingsFile.data, activeState, clawling, seededSecretId)
          : null;

        writeSecretsAndOptionalSettings(paths, secretsFile, nextSecrets, nextSettings);

        const nextState = {
          ...activeState,
          schema: DEFAULT_API_STATE_SCHEMA,
          apiUrl: clawling.api,
          model: clawling.defaultModel,
          seededSecretId,
          profileName: DEFAULT_PROFILE_LABEL,
          keySha256: currentKeySha256,
          boundInstanceHash: nextBoundInstanceHash,
          userOverridden: false,
          overriddenReason: null,
          updatedAt: nowIso,
        };
        atomicWriteJsonSync(paths.statePath, nextState, 0o600);
        return {
          status: "refreshed",
          reason: !secretsFile.exists ? "secrets_file_reseeded" : "clone_secrets_reseeded",
          state: nextState,
        };
      }

      const secretDivergence = detectCustomSecretOverride(
        activeState,
        secretsFile.data,
        currentKeySha256,
      );
      if (secretDivergence) {
        const overriddenState = {
          ...activeState,
          schema: DEFAULT_API_STATE_SCHEMA,
          boundInstanceHash: nextBoundInstanceHash,
          userOverridden: true,
          overriddenReason: secretDivergence,
          updatedAt: nowIso,
        };
        atomicWriteJsonSync(paths.statePath, overriddenState, 0o600);
        return { status: "overridden", reason: secretDivergence, state: overriddenState };
      }

      // Refresh only changed files (key rotation, endpoint/model update, legacy label upgrade, or instance fingerprint binding)
      const seededEntry = secretsFile.data.api_key_custom[0];
      const secretValueChanged = sha256Hex(seededEntry.value) !== currentKeySha256;
      const secretLabelNeedsRefresh = isLegacyDefaultProfileLabel(seededEntry.label);
      const keyHashChanged = activeState.keySha256 !== currentKeySha256;
      const profileLabelNeedsRefresh = seededProfileHasLegacyLabel(
        settingsFile.data,
        activeState.seededProfileId,
      );
      const stateProfileNameNeedsRefresh = isLegacyDefaultProfileLabel(activeState.profileName);
      const autoConnectNeedsFill = needsAutoConnectFill(settingsFile.data);
      const configChanged =
        clawling.api !== activeState.apiUrl || clawling.defaultModel !== activeState.model;
      const settingsChanged = configChanged || profileLabelNeedsRefresh || autoConnectNeedsFill;
      const labelNeedsRefresh =
        secretLabelNeedsRefresh || profileLabelNeedsRefresh || stateProfileNameNeedsRefresh;
      const boundInstanceChanged = nextBoundInstanceHash !== existingBoundHash;

      if (
        secretValueChanged
        || keyHashChanged
        || settingsChanged
        || labelNeedsRefresh
        || boundInstanceChanged
      ) {
        let nextSecrets = null;
        if (secretValueChanged || secretLabelNeedsRefresh) {
          nextSecrets = structuredClone(secretsFile.data);
          nextSecrets.api_key_custom[0] = {
            ...nextSecrets.api_key_custom[0],
            value: clawling.apiKey,
            ...(secretLabelNeedsRefresh ? { label: DEFAULT_PROFILE_LABEL } : {}),
          };
        }
        const nextSettings = settingsChanged
          ? updateSeededSettings(settingsFile.data, activeState, clawling, activeState.seededSecretId)
          : null;

        writeSecretsAndOptionalSettings(paths, secretsFile, nextSecrets, nextSettings);

        const nextState = {
          ...activeState,
          schema: DEFAULT_API_STATE_SCHEMA,
          apiUrl: clawling.api,
          model: clawling.defaultModel,
          ...(labelNeedsRefresh ? { profileName: DEFAULT_PROFILE_LABEL } : {}),
          keySha256: currentKeySha256,
          boundInstanceHash: nextBoundInstanceHash,
          updatedAt: nowIso,
        };
        atomicWriteJsonSync(paths.statePath, nextState, 0o600);
        return {
          status: "refreshed",
          reason: configChanged
            ? "clawling_config_refreshed"
            : (secretValueChanged || keyHashChanged
              ? "clawling_key_rotated"
              : (labelNeedsRefresh
                ? "profile_label_refreshed"
                : (autoConnectNeedsFill ? "auto_connect_refreshed" : "instance_binding_refreshed"))),
          state: nextState,
        };
      }

      // Steady state: zero disk writes
      return { status: "unchanged", reason: "already_seeded", state: activeState };
    }

    // Branch 2: First time seeing this instance (or cross-container stale override re-evaluation)
    const settingsEval = evaluateFirstTimeSettings(settingsFile.data, clawling.api);
    if (hasExistingChatCompletionSecret(secretsFile.data) || settingsEval.isVeteranConfig) {
      const overriddenState = {
        schema: DEFAULT_API_STATE_SCHEMA,
        seededBy: null,
        provider: null,
        apiUrl: null,
        model: null,
        seededSecretId: null,
        seededProfileId: null,
        profileName: null,
        keySha256: null,
        boundInstanceHash: currentInstanceHash,
        userOverridden: true,
        overriddenReason: "existing_user_config",
        billingScope: null,
        seededAt: null,
        updatedAt: nowIso,
      };
      atomicWriteJsonSync(paths.statePath, overriddenState, 0o600);
      return { status: "overridden", reason: "existing_user_config", state: overriddenState };
    }

    // Blank instance or stripped platform-default clone: seed ST 1.19.1 secrets + settings + state
    const reusableProfile = settingsEval.reusableDefaultProfile;
    const seededProfileId =
      typeof reusableProfile?.id === "string" && reusableProfile.id.trim()
        ? reusableProfile.id.trim()
        : crypto.randomUUID();
    const seededSecretId =
      typeof reusableProfile?.["secret-id"] === "string" && reusableProfile["secret-id"].trim()
        ? reusableProfile["secret-id"].trim()
        : crypto.randomUUID();

    const nextSecrets = secretsFile.data ? structuredClone(secretsFile.data) : {};
    if (!Array.isArray(nextSecrets._migrated)) {
      nextSecrets._migrated = [];
    }
    nextSecrets.api_key_custom = [
      {
        id: seededSecretId,
        value: clawling.apiKey,
        label: DEFAULT_PROFILE_LABEL,
        active: true,
      },
    ];

    const nextSettings = settingsFile.data ? structuredClone(settingsFile.data) : {};
    nextSettings.main_api = "openai";
    ensureAutoConnectDefault(nextSettings);

    const nextOai = isRecord(nextSettings.oai_settings) ? { ...nextSettings.oai_settings } : {};
    nextOai.chat_completion_source = "custom";
    nextOai.custom_url = clawling.api;
    nextOai.custom_model = clawling.defaultModel;
    nextSettings.oai_settings = nextOai;

    const nextExt = isRecord(nextSettings.extension_settings) ? { ...nextSettings.extension_settings } : {};
    const nextConnMgr = isRecord(nextExt.connectionManager) ? { ...nextExt.connectionManager } : {};
    const activePreset = typeof nextOai.preset_settings_openai === "string" && nextOai.preset_settings_openai.trim()
      ? nextOai.preset_settings_openai.trim()
      : undefined;

    nextConnMgr.profiles = [
      {
        ...(reusableProfile ? structuredClone(reusableProfile) : {}),
        id: seededProfileId,
        name: DEFAULT_PROFILE_LABEL,
        mode: "cc",
        api: "custom",
        model: clawling.defaultModel,
        "api-url": clawling.api,
        "secret-id": seededSecretId,
        exclude: Array.isArray(reusableProfile?.exclude) ? structuredClone(reusableProfile.exclude) : [],
        ...(activePreset ? { preset: activePreset } : {}),
      },
    ];
    nextConnMgr.selectedProfile = seededProfileId;
    nextExt.connectionManager = nextConnMgr;
    nextSettings.extension_settings = nextExt;

    const nextState = {
      schema: DEFAULT_API_STATE_SCHEMA,
      seededBy: SEEDED_BY_CLAWLING,
      provider: DEFAULT_PROVIDER_NAME,
      apiUrl: clawling.api,
      model: clawling.defaultModel,
      seededSecretId,
      seededProfileId,
      profileName: DEFAULT_PROFILE_LABEL,
      keySha256: currentKeySha256,
      boundInstanceHash: currentInstanceHash,
      userOverridden: false,
      overriddenReason: null,
      billingScope: DEFAULT_BILLING_SCOPE,
      seededAt: nowIso,
      updatedAt: nowIso,
    };

    // Atomic writes with rollback of secrets.json if settings.json fails
    writeSecretsAndOptionalSettings(paths, secretsFile, nextSecrets, nextSettings);
    atomicWriteJsonSync(paths.statePath, nextState, 0o600);

    return { status: "seeded", reason: "clawling_default_seeded", state: nextState };
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error ? String(error.code) : "UNKNOWN";
    warn(`default ST API initialization skipped due to unexpected error (${code}).`);
    return { status: "error", reason: code, state: null };
  }
}
