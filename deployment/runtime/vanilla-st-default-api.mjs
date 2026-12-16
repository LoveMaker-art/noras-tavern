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
 * 6. Clone defense-in-depth: if an un-overridden cloned container gets a new
 *    `providers.clawling.api_key` (`keySha256` changes), refreshes only `seededSecretId`
 *    in-place so clones never share keys.
 * 7. Never writes plaintext API keys to `vanilla-st-default-api.json` or logs.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const DEFAULT_API_STATE_FILENAME = "vanilla-st-default-api.json";
export const DEFAULT_API_STATE_SCHEMA = "nora-vanilla-st-default-api/1";
export const SEEDED_BY_CLAWLING = "clawling-platform-default";
export const DEFAULT_PROVIDER_NAME = "clawling";
export const DEFAULT_PROFILE_LABEL = "ClawNest 平台默认";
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

const PLACEHOLDER_VALUE_RE =
  /^(?:your[_-]?api[_-]?key|replace[_-]?me|change[_-]?me|changeme|placeholder|todo|none|null|dummy|test[_-]?key|xxx+|sk-x+|sk-\.\.\.|<[^>]+>|\$\{[^}]+\}|\{\{[^}]+\}\})$/i;

function isRecord(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function sha256Hex(value) {
  return crypto.createHash("sha256").update(String(value), "utf8").digest("hex");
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

function hasAnyChatCompletionSecret(secretsObj) {
  if (!isRecord(secretsObj)) return false;
  return CHAT_COMPLETION_SECRET_KEYS.some((key) => hasSecretEntries(secretsObj[key]));
}

function hasOtherChatCompletionSecrets(secretsObj) {
  if (!isRecord(secretsObj)) return false;
  return CHAT_COMPLETION_SECRET_KEYS.some((key) => key !== "api_key_custom" && hasSecretEntries(secretsObj[key]));
}

function hasExistingUserSettingsConfig(settingsObj) {
  if (!isRecord(settingsObj)) return false;
  const oai = isRecord(settingsObj.oai_settings) ? settingsObj.oai_settings : {};
  if (typeof oai.custom_url === "string" && oai.custom_url.trim().length > 0) return true;
  if (typeof oai.reverse_proxy === "string" && oai.reverse_proxy.trim().length > 0) return true;
  const ext = isRecord(settingsObj.extension_settings) ? settingsObj.extension_settings : {};
  const connMgr = isRecord(ext.connectionManager) ? ext.connectionManager : {};
  if (Array.isArray(connMgr.profiles) && connMgr.profiles.length > 0) return true;
  return false;
}

function detectWebUiOverride(state, settingsObj, secretsObj, currentKeySha256) {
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
    const hasSeededProfile = profiles.some((p) => p.id === state.seededProfileId);
    if (!hasSeededProfile || connMgr.selectedProfile !== state.seededProfileId) {
      return "profile_changed";
    }
  }

  if (!isRecord(secretsObj)) return "secrets_missing";
  if (hasOtherChatCompletionSecrets(secretsObj)) return "other_chat_secret_added";
  const customEntries = Array.isArray(secretsObj.api_key_custom) ? secretsObj.api_key_custom.filter(isRecord) : [];
  if (customEntries.length !== 1) return "custom_secret_modified";
  const seededEntry = customEntries[0];
  if (seededEntry.id !== state.seededSecretId || seededEntry.active !== true) {
    return "custom_secret_changed";
  }
  const entryVal = typeof seededEntry.value === "string" ? seededEntry.value : "";
  if (!entryVal) return "custom_secret_empty";

  // If config.yaml key did NOT rotate, yet secrets.json value changed, user edited the key directly.
  if (state.keySha256 && currentKeySha256 === state.keySha256 && sha256Hex(entryVal) !== state.keySha256) {
    return "custom_secret_value_edited";
  }

  return null;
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

    // Fast path: already permanently yielded to user
    const stateFile = readJsonFileStrict(paths.statePath);
    const existingState = stateFile.exists && stateFile.valid ? stateFile.data : null;
    if (existingState?.userOverridden === true) {
      return { status: "skipped", reason: "user_overridden", state: existingState };
    }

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
    if (existingState?.seededBy === SEEDED_BY_CLAWLING) {
      const divergence = detectWebUiOverride(
        existingState,
        settingsFile.data,
        secretsFile.data,
        currentKeySha256,
      );
      if (divergence) {
        const overriddenState = {
          ...existingState,
          schema: DEFAULT_API_STATE_SCHEMA,
          userOverridden: true,
          overriddenReason: divergence,
          updatedAt: nowIso,
        };
        atomicWriteJsonSync(paths.statePath, overriddenState, 0o600);
        return { status: "overridden", reason: divergence, state: overriddenState };
      }

      // Clone key rotation defense-in-depth
      const seededEntry = secretsFile.data.api_key_custom[0];
      if (existingState.keySha256 !== currentKeySha256 || sha256Hex(seededEntry.value) !== currentKeySha256) {
        const nextSecrets = structuredClone(secretsFile.data);
        nextSecrets.api_key_custom[0] = {
          ...nextSecrets.api_key_custom[0],
          value: clawling.apiKey,
        };
        const nextState = {
          ...existingState,
          schema: DEFAULT_API_STATE_SCHEMA,
          keySha256: currentKeySha256,
          updatedAt: nowIso,
        };
        atomicWriteJsonSync(paths.secretsPath, nextSecrets, 0o600);
        atomicWriteJsonSync(paths.statePath, nextState, 0o600);
        return { status: "refreshed", reason: "clawling_key_rotated", state: nextState };
      }

      // Steady state: zero disk writes
      return { status: "unchanged", reason: "already_seeded", state: existingState };
    }

    // Branch 2: First time seeing this instance — check veteran user configuration first
    if (hasAnyChatCompletionSecret(secretsFile.data) || hasExistingUserSettingsConfig(settingsFile.data)) {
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
        userOverridden: true,
        overriddenReason: "existing_user_config",
        billingScope: null,
        seededAt: null,
        updatedAt: nowIso,
      };
      atomicWriteJsonSync(paths.statePath, overriddenState, 0o600);
      return { status: "overridden", reason: "existing_user_config", state: overriddenState };
    }

    // Blank instance (new clone or upgraded blank beta): seed ST 1.19.1 secrets + settings + state
    const seededSecretId = crypto.randomUUID();
    const seededProfileId = crypto.randomUUID();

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
        id: seededProfileId,
        name: DEFAULT_PROFILE_LABEL,
        mode: "cc",
        api: "custom",
        model: clawling.defaultModel,
        "api-url": clawling.api,
        "secret-id": seededSecretId,
        exclude: [],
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
      userOverridden: false,
      overriddenReason: null,
      billingScope: DEFAULT_BILLING_SCOPE,
      seededAt: nowIso,
      updatedAt: nowIso,
    };

    // Atomic writes with rollback of secrets.json if settings.json fails
    atomicWriteJsonSync(paths.secretsPath, nextSecrets, 0o600);
    try {
      atomicWriteJsonSync(paths.settingsPath, nextSettings, 0o644);
    } catch (settingsErr) {
      try {
        if (secretsFile.exists && secretsFile.rawBytes) {
          fs.writeFileSync(paths.secretsPath, secretsFile.rawBytes, { mode: 0o600 });
        } else {
          fs.unlinkSync(paths.secretsPath);
        }
      } catch {
        // best-effort rollback
      }
      throw settingsErr;
    }
    atomicWriteJsonSync(paths.statePath, nextState, 0o600);

    return { status: "seeded", reason: "clawling_default_seeded", state: nextState };
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error ? String(error.code) : "UNKNOWN";
    warn(`default ST API initialization skipped due to unexpected error (${code}).`);
    return { status: "error", reason: code, state: null };
  }
}
