/**
 * Three-tier model router (`follow_main | profile | custom`) for Nora Story Ledger v3.
 *
 * - `follow_main` & `profile` reuse official SillyTavern 1.20.1 loopback
 *   `/api/backends/chat-completions/generate` when `stUpstreamUrl` is provided,
 *   inheriting 25+ provider protocols, cross-category vault secrets, Gemini
 *   BLOCK_NONE safety, dynamic `openai_max_tokens` (>=8192 floor), and socket-close
 *   abort propagation.
 * - Unified dual-mode SSE + JSON response reader supports OpenAI/DeepSeek/Custom/
 *   xAI/OpenRouter, Claude, MakerSuite/VertexAI, Cohere, and MistralAI streams.
 * - Extracts flat XML section tags (`<title>`, `<summary>`, `<scene_brief>`,
 *   `<facts>`, `<open_threads>`, `<resolved_threads>`) with backward-compatible
 *   JSON fallback after stripping `<think>/<thinking>/<thought>/<reasoning>`.
 */
import fs from "node:fs";
import path from "node:path";
import { hasUnclosedThinkingDialect, stripThinkingDialects } from "./cleaner.mjs";
import { redactSensitiveText } from "./store.mjs";

export const DEFAULT_LLM_TIMEOUT_MS = 120_000;
export const DEFAULT_429_RETRY_BASE_DELAY_MS = 1500;
export const MAX_429_RETRY_DELAY_MS = 15_000;
export const MAX_429_RETRIES = 2;
export const MIN_LEDGER_MAX_TOKENS = 8192;
export const MAX_LEDGER_MAX_TOKENS = 32768;
export const FALLBACK_LEDGER_MAX_TOKENS = 4096;

const DEFAULT_CSRF_CACHE = new Map();
const MAX_CSRF_CACHE_ENTRIES = 16;

export const CHAT_COMPLETION_SOURCE_CONFIG = Object.freeze({
  openai: { source: "openai", secretKey: "api_key_openai", modelKey: "openai_model", defaultBaseUrl: "https://api.openai.com/v1", protocol: "openai", supportsReverseProxy: true },
  claude: { source: "claude", secretKey: "api_key_claude", modelKey: "claude_model", defaultBaseUrl: "https://api.anthropic.com/v1", protocol: "anthropic", supportsReverseProxy: true },
  makersuite: { source: "makersuite", secretKey: "api_key_makersuite", modelKey: "google_model", defaultBaseUrl: "https://generativelanguage.googleapis.com", protocol: "google", supportsReverseProxy: true },
  vertexai: { source: "vertexai", secretKey: "api_key_vertexai", modelKey: "vertexai_model", defaultBaseUrl: null, protocol: "google", supportsReverseProxy: true },
  openrouter: { source: "openrouter", secretKey: "api_key_openrouter", modelKey: "openrouter_model", defaultBaseUrl: "https://openrouter.ai/api/v1", protocol: "openai", supportsReverseProxy: false },
  ai21: { source: "ai21", secretKey: "api_key_ai21", modelKey: "ai21_model", defaultBaseUrl: "https://api.ai21.com/studio/v1", protocol: "openai", supportsReverseProxy: false },
  mistralai: { source: "mistralai", secretKey: "api_key_mistralai", modelKey: "mistralai_model", defaultBaseUrl: "https://api.mistral.ai/v1", protocol: "openai", supportsReverseProxy: true },
  cohere: { source: "cohere", secretKey: "api_key_cohere", modelKey: "cohere_model", defaultBaseUrl: "https://api.cohere.ai/v1", protocol: "openai", supportsReverseProxy: false },
  perplexity: { source: "perplexity", secretKey: "api_key_perplexity", modelKey: "perplexity_model", defaultBaseUrl: "https://api.perplexity.ai", protocol: "openai", supportsReverseProxy: false },
  groq: { source: "groq", secretKey: "api_key_groq", modelKey: "groq_model", defaultBaseUrl: "https://api.groq.com/openai/v1", protocol: "openai", supportsReverseProxy: false },
  deepseek: { source: "deepseek", secretKey: "api_key_deepseek", modelKey: "deepseek_model", defaultBaseUrl: "https://api.deepseek.com", protocol: "openai", supportsReverseProxy: true },
  xai: { source: "xai", secretKey: "api_key_xai", modelKey: "xai_model", defaultBaseUrl: "https://api.x.ai/v1", protocol: "openai", supportsReverseProxy: true },
  moonshot: { source: "moonshot", secretKey: "api_key_moonshot", modelKey: "moonshot_model", defaultBaseUrl: "https://api.moonshot.ai/v1", protocol: "openai", supportsReverseProxy: true },
  siliconflow: { source: "siliconflow", secretKey: "api_key_siliconflow", modelKey: "siliconflow_model", defaultBaseUrl: "https://api.siliconflow.com/v1", protocol: "openai", supportsReverseProxy: false },
  minimax: { source: "minimax", secretKey: "api_key_minimax", modelKey: "minimax_model", defaultBaseUrl: "https://api.minimax.io/v1", protocol: "openai", supportsReverseProxy: false },
  chutes: { source: "chutes", secretKey: "api_key_chutes", modelKey: "chutes_model", defaultBaseUrl: "https://llm.chutes.ai/v1", protocol: "openai", supportsReverseProxy: false },
  electronhub: { source: "electronhub", secretKey: "api_key_electronhub", modelKey: "electronhub_model", defaultBaseUrl: "https://api.electronhub.ai/v1", protocol: "openai", supportsReverseProxy: false },
  nanogpt: { source: "nanogpt", secretKey: "api_key_nanogpt", modelKey: "nanogpt_model", defaultBaseUrl: "https://nano-gpt.com/api/v1", protocol: "openai", supportsReverseProxy: false },
  aimlapi: { source: "aimlapi", secretKey: "api_key_aimlapi", modelKey: "aimlapi_model", defaultBaseUrl: "https://api.aimlapi.com/v1", protocol: "openai", supportsReverseProxy: false },
  pollinations: { source: "pollinations", secretKey: "api_key_pollinations", modelKey: "pollinations_model", defaultBaseUrl: "https://gen.pollinations.ai/v1", protocol: "openai", supportsReverseProxy: false },
  fireworks: { source: "fireworks", secretKey: "api_key_fireworks", modelKey: "fireworks_model", defaultBaseUrl: "https://api.fireworks.ai/inference/v1", protocol: "openai", supportsReverseProxy: false },
  azure_openai: { source: "azure_openai", secretKey: "api_key_azure_openai", modelKey: "azure_openai_model", defaultBaseUrl: null, protocol: "openai", supportsReverseProxy: false },
  zai: { source: "zai", secretKey: "api_key_zai", modelKey: "zai_model", defaultBaseUrl: "https://api.z.ai/api/paas/v4", protocol: "openai", supportsReverseProxy: false },
  workers_ai: { source: "workers_ai", secretKey: "api_key_workers_ai", modelKey: "workers_ai_model", defaultBaseUrl: null, protocol: "openai", supportsReverseProxy: false },
  cometapi: { source: "cometapi", secretKey: "api_key_cometapi", modelKey: "cometapi_model", defaultBaseUrl: "https://api.cometapi.com/v1", protocol: "openai", supportsReverseProxy: false },
  custom: { source: "custom", secretKey: "api_key_custom", modelKey: "custom_model", defaultBaseUrl: null, protocol: "openai", supportsReverseProxy: false },
});

const ALLOWED_CREDENTIAL_KEYS = new Set(
  Object.values(CHAT_COMPLETION_SOURCE_CONFIG).map((c) => c.secretKey),
);

function isRecord(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isHttpUrlString(value) {
  return typeof value === "string" && /^https?:\/\//i.test(value.trim());
}

function normalizeProfileApiSource(rawApi) {
  const lower = typeof rawApi === "string" ? rawApi.trim().toLowerCase() : "";
  if (lower === "google") return "makersuite";
  if (lower === "oai") return "openai";
  return lower;
}

function resolveProfileProxyPreset(oaiSettings, matchedProfile) {
  if (!isRecord(matchedProfile)) return null;
  const proxyName = typeof matchedProfile.proxy === "string" ? matchedProfile.proxy.trim() : "";
  if (!proxyName || proxyName === "None" || proxyName === "<None>") return null;
  const proxies = Array.isArray(oaiSettings?.proxies) ? oaiSettings.proxies : [];
  const found = proxies.find((p) => isRecord(p) && typeof p.name === "string" && p.name.trim() === proxyName);
  if (!found) return null;
  return {
    url: typeof found.url === "string" ? found.url.trim() : "",
    password: typeof found.password === "string" ? found.password.trim() : "",
  };
}

export function upgradeClawlingHttpUrl(rawUrl) {
  const trimmed = String(rawUrl ?? "").trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "http:" && parsed.hostname.toLowerCase() === "api.clawling.io") {
      return trimmed.replace(/^http:\/\//i, "https://");
    }
  } catch {
    // keep raw trimmed string
  }
  return trimmed;
}

function normalizeCustomEndpointRoot(rawUrl) {
  const parsed = new URL(String(rawUrl ?? "").trim());
  return parsed.toString().replace(/\/+$/, "");
}

function readJsonReadOnly(filePath) {
  if (!filePath) return null;
  try {
    const st = fs.lstatSync(filePath);
    if (st.isSymbolicLink() || !st.isFile()) return null;
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function parseCustomCredentialBinding(rawCredential) {
  if (!isRecord(rawCredential)) return null;
  if (
    rawCredential.mode === "reference"
    && typeof rawCredential.key === "string"
    && ALLOWED_CREDENTIAL_KEYS.has(rawCredential.key.trim())
    && typeof rawCredential.id === "string"
    && rawCredential.id.trim()
  ) {
    return {
      mode: "reference",
      secretKey: rawCredential.key.trim(),
      secretId: rawCredential.id.trim(),
    };
  }
  if (
    rawCredential.mode === "legacy-custom"
    && typeof rawCredential.id === "string"
    && rawCredential.id.trim()
  ) {
    return {
      mode: "legacy-custom",
      secretKey: "api_key_custom",
      secretId: rawCredential.id.trim(),
    };
  }
  return null;
}

function extractProfileCustomConnection(profile) {
  if (!isRecord(profile)) return null;
  const cc = profile["custom-connection"];
  if (!isRecord(cc) || cc.excluded === true) return null;
  const rawSettings = isRecord(cc.settings) ? cc.settings : {};
  return {
    customUrl: typeof rawSettings.custom_url === "string" ? rawSettings.custom_url.trim() : "",
    customModel: typeof rawSettings.custom_model === "string" ? rawSettings.custom_model.trim() : "",
    settings: rawSettings,
    auth: isRecord(cc.auth) ? cc.auth : null,
    rawCredential: isRecord(cc.credential) ? cc.credential : null,
    credential: parseCustomCredentialBinding(cc.credential),
  };
}

function buildStCustomAuthEnvelope(rawAuth, rawCredential, { rawCustomUrl, upgradedCustomUrl }) {
  if (!isRecord(rawCredential) || typeof rawCredential.mode !== "string") return undefined;
  const credential = structuredClone(rawCredential);
  const auth = isRecord(rawAuth)
    ? structuredClone(rawAuth)
    : { mode: "bearer", required: credential.mode === "reference" };

  if (
    credential.mode === "reference"
    && typeof credential.endpoint === "string"
    && credential.endpoint.trim()
    && upgradedCustomUrl
  ) {
    const upgradedEndpoint = upgradeClawlingHttpUrl(credential.endpoint);
    if (
      upgradedEndpoint !== credential.endpoint.trim()
      || (rawCustomUrl && rawCustomUrl.trim() !== upgradedCustomUrl)
    ) {
      try {
        const normEndpoint = normalizeCustomEndpointRoot(upgradedEndpoint);
        const normCustomRoot = normalizeCustomEndpointRoot(upgradedCustomUrl);
        if (normEndpoint === normCustomRoot) {
          credential.endpoint = normCustomRoot;
        }
      } catch {
        // keep existing credential.endpoint if malformed
      }
    }
  }

  return { version: 1, auth, credential };
}

function hasSecretEntryWithId(rawEntry, id) {
  if (!id || !Array.isArray(rawEntry)) return false;
  return rawEntry.some(
    (item) => isRecord(item) && item.id === id && typeof item.value === "string" && item.value.trim().length > 0,
  );
}

function hasOtherActiveSecret(rawEntry, excludedId = "") {
  if (!Array.isArray(rawEntry)) return false;
  return rawEntry.some(
    (item) =>
      isRecord(item)
      && item.active === true
      && item.id !== excludedId
      && typeof item.value === "string"
      && item.value.trim().length > 0,
  );
}

function resolveFollowMainSecretId({ topBoundSecretId, seededSecretId, categorySecrets, profileMatchesSource }) {
  if (
    topBoundSecretId
    && profileMatchesSource
    && hasSecretEntryWithId(categorySecrets, topBoundSecretId)
    && !hasOtherActiveSecret(categorySecrets, topBoundSecretId)
  ) {
    return topBoundSecretId;
  }
  if (
    seededSecretId
    && hasSecretEntryWithId(categorySecrets, seededSecretId)
    && !hasOtherActiveSecret(categorySecrets, seededSecretId)
  ) {
    return seededSecretId;
  }
  return "";
}

function pickSecretValue(rawEntry, preferredIds = [], { strictPreferredOnly = false } = {}) {
  if (typeof rawEntry === "string") {
    if (strictPreferredOnly) return null;
    const t = rawEntry.trim();
    return t || null;
  }
  if (!Array.isArray(rawEntry)) return null;

  for (const id of preferredIds) {
    if (!id) continue;
    for (const item of rawEntry) {
      if (isRecord(item) && item.id === id && typeof item.value === "string" && item.value.trim()) {
        return item.value.trim();
      }
    }
  }
  if (strictPreferredOnly) return null;

  for (const item of rawEntry) {
    if (isRecord(item) && item.active === true && typeof item.value === "string" && item.value.trim()) {
      return item.value.trim();
    }
  }
  for (const item of rawEntry) {
    if (typeof item === "string" && item.trim()) return item.trim();
    if (isRecord(item) && typeof item.value === "string" && item.value.trim()) {
      return item.value.trim();
    }
  }
  return null;
}

function computeDynamicMaxTokens(oaiSettings) {
  const raw = Number(oaiSettings?.openai_max_tokens);
  const clamped = Math.min(Math.max(Number.isFinite(raw) ? raw : 0, MIN_LEDGER_MAX_TOKENS), MAX_LEDGER_MAX_TOKENS);
  return Math.floor(clamped);
}

/**
 * Resolves the target LLM connection strictly in server memory.
 */
export function resolveModelTarget({ config, store, dataRoot, stateRoot }) {
  const modelCfg = isRecord(config?.model) ? config.model : {};
  const mode = modelCfg.mode === "profile" || modelCfg.mode === "custom" ? modelCfg.mode : "follow_main";

  if (mode === "custom") {
    const rawSource = typeof modelCfg.customSource === "string" && modelCfg.customSource.trim()
      ? modelCfg.customSource.trim().toLowerCase()
      : "custom";
    const sourceCfg = CHAT_COMPLETION_SOURCE_CONFIG[rawSource] || CHAT_COMPLETION_SOURCE_CONFIG.custom;
    const rawUrl = (typeof modelCfg.customUrl === "string" && modelCfg.customUrl.trim())
      ? modelCfg.customUrl.trim()
      : (sourceCfg.defaultBaseUrl || "");
    const url = rawUrl ? upgradeClawlingHttpUrl(rawUrl) : null;
    const model = typeof modelCfg.customModel === "string" && modelCfg.customModel.trim()
      ? modelCfg.customModel.trim()
      : null;
    const apiKey = store?.readSecrets?.()?.customApiKey || null;
    return {
      mode: "custom",
      source: sourceCfg.source,
      protocol: sourceCfg.protocol,
      url,
      model,
      apiKey,
      maxTokens: MIN_LEDGER_MAX_TOKENS,
      profileName: null,
      stParams: null,
    };
  }

  // follow_main or profile: read ST settings.json + secrets.json strictly read-only
  const userDataRoot = dataRoot ? path.join(path.resolve(dataRoot), "default-user") : null;
  const settings = userDataRoot ? readJsonReadOnly(path.join(userDataRoot, "settings.json")) : null;
  const secrets = userDataRoot ? readJsonReadOnly(path.join(userDataRoot, "secrets.json")) : null;
  const defaultApiState = stateRoot ? readJsonReadOnly(path.join(path.resolve(stateRoot), "vanilla-st-default-api.json")) : null;

  if (
    mode === "follow_main"
    && typeof settings?.main_api === "string"
    && settings.main_api.trim() !== ""
    && settings.main_api.trim() !== "openai"
  ) {
    const err = new Error(`Story ledger follow_main requires Chat Completion (main_api="openai"), got "${settings.main_api.trim()}"`);
    err.code = "LEDGER_UNSUPPORTED_MAIN_API";
    throw err;
  }

  const oai = isRecord(settings?.oai_settings) ? settings.oai_settings : {};
  const maxTokens = computeDynamicMaxTokens(oai);
  const ext = isRecord(settings?.extension_settings) ? settings.extension_settings : {};
  const connMgr = isRecord(ext.connectionManager) ? ext.connectionManager : {};
  const profiles = Array.isArray(connMgr.profiles) ? connMgr.profiles.filter(isRecord) : [];
  const selectedProfileId = typeof connMgr.selectedProfile === "string" ? connMgr.selectedProfile.trim() : "";

  let matchedProfile = null;
  const isExplicitProfile = mode === "profile";

  if (isExplicitProfile) {
    const wantId = typeof modelCfg.profileId === "string" ? modelCfg.profileId.trim() : "";
    const wantName = typeof modelCfg.profileName === "string" ? modelCfg.profileName.trim() : "";
    if (wantId) {
      matchedProfile = profiles.find((p) => String(p.id || "").trim() === wantId) || null;
    }
    if (!matchedProfile && wantName) {
      matchedProfile = profiles.find((p) => String(p.name || "").trim() === wantName) || null;
    }
    if (!matchedProfile) {
      const err = new Error(`Connection profile not found: ${wantName || wantId || "(empty)"}`);
      err.code = "LEDGER_PROFILE_NOT_FOUND";
      throw err;
    }
    if (String(matchedProfile.mode || "").trim().toLowerCase() === "tc") {
      const err = new Error(`Story ledger profile requires Chat Completion (mode="cc"), got mode="tc"`);
      err.code = "LEDGER_UNSUPPORTED_MAIN_API";
      throw err;
    }
  } else if (selectedProfileId) {
    matchedProfile = profiles.find((p) => String(p.id || "").trim() === selectedProfileId) || null;
  }

  const normalizedMatchedProfileApi = normalizeProfileApiSource(matchedProfile?.api);
  const rawSource = isExplicitProfile && normalizedMatchedProfileApi
    ? normalizedMatchedProfileApi
    : (typeof oai.chat_completion_source === "string" && oai.chat_completion_source.trim()
      ? normalizeProfileApiSource(oai.chat_completion_source)
      : (normalizedMatchedProfileApi || "openai"));
  const sourceCfg = CHAT_COMPLETION_SOURCE_CONFIG[rawSource] || CHAT_COMPLETION_SOURCE_CONFIG.custom;

  const matchedProfileApi = normalizedMatchedProfileApi;
  const profileMatchesSource = !matchedProfileApi || matchedProfileApi === sourceCfg.source;
  const canUseProfileFallback = isExplicitProfile || profileMatchesSource;

  const matchedCc = canUseProfileFallback ? extractProfileCustomConnection(matchedProfile) : null;
  const profileProxyPreset = canUseProfileFallback ? resolveProfileProxyPreset(oai, matchedProfile) : null;
  const profileModel = canUseProfileFallback
    ? ((typeof matchedProfile?.model === "string" && matchedProfile.model.trim())
      ? matchedProfile.model.trim()
      : (matchedCc?.customModel || ""))
    : "";
  const rawProfileApiUrl = typeof matchedProfile?.["api-url"] === "string"
    ? matchedProfile["api-url"].trim()
    : "";
  const profileHttpUrl = canUseProfileFallback
    ? (isHttpUrlString(rawProfileApiUrl)
      ? rawProfileApiUrl
      : (isHttpUrlString(matchedCc?.customUrl) ? matchedCc.customUrl : ""))
    : "";
  const proxyPresetUrl = isHttpUrlString(profileProxyPreset?.url) ? profileProxyPreset.url : "";

  let model = null;
  if (isExplicitProfile && profileModel) {
    model = profileModel;
  } else if (typeof oai[sourceCfg.modelKey] === "string" && oai[sourceCfg.modelKey].trim()) {
    model = oai[sourceCfg.modelKey].trim();
  } else if (canUseProfileFallback && profileModel) {
    model = profileModel;
  } else if (!isExplicitProfile && rawSource === "custom" && typeof defaultApiState?.model === "string" && defaultApiState.model.trim()) {
    model = defaultApiState.model.trim();
  }

  let rawUrl = "";
  const seededUrl = typeof defaultApiState?.apiUrl === "string" ? defaultApiState.apiUrl.trim() : "";
  if (isExplicitProfile) {
    rawUrl = (sourceCfg.supportsReverseProxy && proxyPresetUrl)
      || profileHttpUrl
      || sourceCfg.defaultBaseUrl
      || "";
  } else if (rawSource === "custom") {
    rawUrl = (typeof oai.custom_url === "string" && oai.custom_url.trim())
      ? oai.custom_url.trim()
      : (profileHttpUrl || seededUrl || "");
  } else if (sourceCfg.supportsReverseProxy && isHttpUrlString(oai.reverse_proxy)) {
    rawUrl = oai.reverse_proxy.trim();
  } else {
    rawUrl = (canUseProfileFallback ? (proxyPresetUrl || profileHttpUrl) : "") || sourceCfg.defaultBaseUrl || "";
  }
  const url = rawUrl ? upgradeClawlingHttpUrl(rawUrl) : null;

  // Secret lookup supporting ST 1.20.1 custom-connection & custom_provider_state cross-category references
  const topBoundSecretId = typeof matchedProfile?.["secret-id"] === "string" ? matchedProfile["secret-id"].trim() : "";
  const activeCustomState = !isExplicitProfile
    && rawSource === "custom"
    && isRecord(oai.custom_provider_state)
    && isRecord(oai.custom_provider_state.active)
    ? oai.custom_provider_state.active
    : null;
  const activeCustomCred = activeCustomState ? parseCustomCredentialBinding(activeCustomState.credential) : null;
  const ccCred = (isExplicitProfile || rawSource === "custom")
    ? (matchedCc?.credential || activeCustomCred)
    : null;

  const categorySecrets = secrets?.[sourceCfg.secretKey];
  const seededSecretId = typeof defaultApiState?.seededSecretId === "string"
    ? defaultApiState.seededSecretId.trim()
    : "";

  const verifiedFollowMainSecretId = !isExplicitProfile
    ? resolveFollowMainSecretId({
      topBoundSecretId,
      seededSecretId,
      categorySecrets,
      profileMatchesSource,
    })
    : "";

  let secretKeyName = sourceCfg.secretKey;
  let boundSecretId = isExplicitProfile
    ? topBoundSecretId
    : resolveFollowMainSecretId({
      topBoundSecretId,
      seededSecretId: "",
      categorySecrets,
      profileMatchesSource,
    });
  if (!boundSecretId && ccCred) {
    secretKeyName = ccCred.secretKey;
    boundSecretId = ccCred.secretId;
  }

  const preferredIds = boundSecretId
    ? [boundSecretId]
    : (verifiedFollowMainSecretId ? [verifiedFollowMainSecretId] : []);

  const apiKey = secrets
    ? pickSecretValue(secrets[secretKeyName], preferredIds, { strictPreferredOnly: Boolean(boundSecretId) })
    : null;

  // Assemble ST 1.20.1 `/api/backends/chat-completions/generate` fields
  const stParams = {};
  const profilePromptPost = typeof matchedCc?.settings?.custom_prompt_post_processing === "string"
    ? matchedCc.settings.custom_prompt_post_processing
    : (typeof matchedProfile?.["prompt-post-processing"] === "string"
      ? (matchedProfile["prompt-post-processing"] === "none" ? "" : matchedProfile["prompt-post-processing"])
      : undefined);
  const promptPostProcessing = isExplicitProfile && profilePromptPost !== undefined
    ? profilePromptPost
    : (typeof oai.custom_prompt_post_processing === "string" ? oai.custom_prompt_post_processing : "");
  stParams.custom_prompt_post_processing = promptPostProcessing;

  if (sourceCfg.supportsReverseProxy) {
    const rawProxy = isExplicitProfile
      ? (proxyPresetUrl || profileHttpUrl)
      : (isHttpUrlString(oai.reverse_proxy) ? oai.reverse_proxy.trim() : "");
    if (isHttpUrlString(rawProxy)) {
      stParams.reverse_proxy = upgradeClawlingHttpUrl(rawProxy);
      const rawProxyPw = (isExplicitProfile && typeof matchedProfile?.["proxy-password"] === "string" && matchedProfile["proxy-password"].trim())
        ? matchedProfile["proxy-password"].trim()
        : ((isExplicitProfile && profileProxyPreset?.password)
          ? profileProxyPreset.password
          : (typeof oai.proxy_password === "string" && oai.proxy_password.trim()
            ? oai.proxy_password.trim()
            : ""));
      if (rawProxyPw) {
        stParams.proxy_password = rawProxyPw;
      } else if (apiKey) {
        stParams.proxy_password = apiKey;
      }
    }
  }

  let customAuthEnvelope;
  if (sourceCfg.source === "custom") {
    if (url) {
      stParams.custom_url = url;
    }
    const ccSettings = isExplicitProfile && matchedCc ? matchedCc.settings : oai;
    for (const field of ["custom_include_headers", "custom_include_body", "custom_exclude_body"]) {
      if (typeof ccSettings?.[field] === "string" && ccSettings[field].trim()) {
        stParams[field] = ccSettings[field];
      }
    }
    const rawAuth = isExplicitProfile ? matchedCc?.auth : activeCustomState?.auth;
    const rawCred = isExplicitProfile ? matchedCc?.rawCredential : activeCustomState?.credential;
    customAuthEnvelope = buildStCustomAuthEnvelope(rawAuth, rawCred, {
      rawCustomUrl: rawUrl,
      upgradedCustomUrl: url,
    });
    if (customAuthEnvelope) {
      stParams.custom_auth = customAuthEnvelope;
    }
  }

  if (!customAuthEnvelope) {
    const stSecretId = isExplicitProfile ? topBoundSecretId : verifiedFollowMainSecretId;
    if (stSecretId) {
      stParams.secret_id = stSecretId;
    }
  }

  if (sourceCfg.source === "vertexai") {
    if (typeof oai.vertexai_auth_mode === "string" && oai.vertexai_auth_mode) stParams.vertexai_auth_mode = oai.vertexai_auth_mode;
    if (isExplicitProfile && rawProfileApiUrl && !isHttpUrlString(rawProfileApiUrl)) {
      stParams.vertexai_region = rawProfileApiUrl;
    } else if (typeof oai.vertexai_region === "string" && oai.vertexai_region) {
      stParams.vertexai_region = oai.vertexai_region;
    }
    if (typeof oai.vertexai_express_project_id === "string" && oai.vertexai_express_project_id) {
      stParams.vertexai_express_project_id = oai.vertexai_express_project_id;
    }
  }

  if (sourceCfg.source === "azure_openai") {
    if (typeof oai.azure_base_url === "string" && oai.azure_base_url) stParams.azure_base_url = oai.azure_base_url;
    if (typeof oai.azure_deployment_name === "string" && oai.azure_deployment_name) stParams.azure_deployment_name = oai.azure_deployment_name;
    if (typeof oai.azure_api_version === "string" && oai.azure_api_version) stParams.azure_api_version = oai.azure_api_version;
  }

  if (sourceCfg.source === "openrouter") {
    if (oai.openrouter_use_fallback !== undefined) stParams.use_fallback = oai.openrouter_use_fallback;
    if (oai.openrouter_providers !== undefined) stParams.provider = oai.openrouter_providers;
    if (oai.openrouter_quantizations !== undefined) stParams.quantizations = oai.openrouter_quantizations;
    if (oai.openrouter_allow_fallbacks !== undefined) stParams.allow_fallbacks = oai.openrouter_allow_fallbacks;
    if (oai.openrouter_middleout !== undefined) stParams.middleout = oai.openrouter_middleout;
  }

  if (sourceCfg.source === "zai" && typeof oai.zai_endpoint === "string" && oai.zai_endpoint) {
    stParams.zai_endpoint = oai.zai_endpoint;
  }
  if (sourceCfg.source === "pollinations" && typeof oai.pollinations_endpoint === "string" && oai.pollinations_endpoint) {
    stParams.pollinations_endpoint = oai.pollinations_endpoint;
  }
  if (sourceCfg.source === "siliconflow" && typeof oai.siliconflow_endpoint === "string" && oai.siliconflow_endpoint) {
    stParams.siliconflow_endpoint = oai.siliconflow_endpoint;
  }
  if (sourceCfg.source === "minimax" && typeof oai.minimax_endpoint === "string" && oai.minimax_endpoint) {
    stParams.minimax_endpoint = oai.minimax_endpoint;
  }
  if (sourceCfg.source === "workers_ai" && typeof oai.workers_ai_account_id === "string" && oai.workers_ai_account_id) {
    stParams.workers_ai_account_id = oai.workers_ai_account_id;
  }
  if (sourceCfg.source === "nanogpt") {
    if (oai.nanogpt_provider !== undefined) stParams.nanogpt_provider = oai.nanogpt_provider;
    if (oai.nanogpt_payg_override !== undefined) stParams.nanogpt_payg_override = oai.nanogpt_payg_override;
  }

  return {
    mode,
    source: sourceCfg.source,
    protocol: sourceCfg.protocol,
    url,
    model,
    apiKey,
    maxTokens,
    profileName: canUseProfileFallback && matchedProfile && typeof matchedProfile.name === "string" ? matchedProfile.name : null,
    stParams,
  };
}

function stripThinkingBlocks(rawText) {
  return stripThinkingDialects(rawText, { mode: "output" }).text.trim();
}

function extractXmlTagContent(text, tagName) {
  const re = new RegExp(`<${tagName}\\b[^>]*>([\\s\\S]*?)<\\/${tagName}>`, "i");
  const match = text.match(re);
  if (!match) return null;
  return match[1].trim();
}

function parseXmlBulletList(rawBlock) {
  if (typeof rawBlock !== "string" || !rawBlock.trim()) return [];
  const items = [];
  for (const rawLine of rawBlock.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    const cleaned = trimmed.replace(/^(?:[-*•·]|\d+[.)、])\s*/, "").trim();
    if (!cleaned) continue;
    if (/^(?:无|暂无|（无）|\(无\)|none|n\/a)$/i.test(cleaned)) continue;
    items.push(cleaned);
  }
  return items;
}

function tryExtractFlatXmlResponse(text) {
  let candidate = text;
  const xmlFence = candidate.match(/```(?:xml|markdown|md|txt)?\s*([\s\S]*?)```/i);
  if (xmlFence && xmlFence[1] && /<(?:title|summary|scene_brief|facts|open_threads|resolved_threads)\b/i.test(xmlFence[1])) {
    candidate = xmlFence[1].trim();
  }
  // If the text is clearly a top-level JSON object, let JSON parser handle it first
  if (candidate.startsWith("{")) return null;

  const title = extractXmlTagContent(candidate, "title");
  const summary = extractXmlTagContent(candidate, "summary");
  const sceneBrief = extractXmlTagContent(candidate, "scene_brief");
  const factsRaw = extractXmlTagContent(candidate, "facts");
  const openThreadsRaw = extractXmlTagContent(candidate, "open_threads");
  const resolvedThreadsRaw = extractXmlTagContent(candidate, "resolved_threads");

  if (
    title === null
    && summary === null
    && sceneBrief === null
    && factsRaw === null
    && openThreadsRaw === null
    && resolvedThreadsRaw === null
  ) {
    return null;
  }

  return {
    title: title ?? "",
    summary: summary ?? "",
    ledger: {
      scene_brief: sceneBrief === null ? undefined : sceneBrief,
      facts: factsRaw === null ? undefined : parseXmlBulletList(factsRaw),
      open_threads: openThreadsRaw === null ? undefined : parseXmlBulletList(openThreadsRaw),
      resolved_threads: resolvedThreadsRaw === null ? undefined : parseXmlBulletList(resolvedThreadsRaw),
    },
  };
}

/**
 * Strips `<think>/<thinking>/<thought>/<reasoning>` traces, parses flat XML section
 * tags (`<title>`, `<summary>`, `<scene_brief>`, `<facts>`, `<open_threads>`,
 * `<resolved_threads>`) losslessly without JSON quote escaping issues, and falls
 * back to balanced JSON extraction for 100% backward compatibility.
 */
export function extractStructuredFromModelResponse(rawText) {
  const stripped = stripThinkingBlocks(rawText);

  const xmlParsed = tryExtractFlatXmlResponse(stripped);
  if (xmlParsed) {
    return xmlParsed;
  }

  let text = stripped;
  const fenceMatch = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch && fenceMatch[1]) {
    text = fenceMatch[1].trim();
  }

  try {
    const direct = JSON.parse(text);
    if (isRecord(direct)) return direct;
  } catch {
    // fallback to balanced object extraction
  }

  const startIdx = text.indexOf("{");
  if (startIdx < 0) {
    const err = new Error("Model response did not contain structured XML tags or a JSON object");
    err.code = "LEDGER_INVALID_JSON";
    throw err;
  }

  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = startIdx; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === "{") {
      depth += 1;
    } else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        const candidate = text.slice(startIdx, i + 1);
        const parsed = JSON.parse(candidate);
        if (isRecord(parsed)) return parsed;
        break;
      }
    }
  }

  const err = new Error("Model response JSON object was incomplete or invalid");
  err.code = "LEDGER_INVALID_JSON";
  throw err;
}

/**
 * Backward-compatible alias that parses both flat XML section tags and JSON objects.
 */
export function extractJsonFromModelResponse(rawText) {
  return extractStructuredFromModelResponse(rawText);
}

export function validateHttpEndpointUrl(rawUrl) {
  const trimmed = String(rawUrl ?? "").trim();
  if (!trimmed) {
    const err = new Error("Endpoint URL must be a valid http:// or https:// URL");
    err.code = "LEDGER_INVALID_URL";
    throw err;
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    const err = new Error("Endpoint URL must be a valid http:// or https:// URL");
    err.code = "LEDGER_INVALID_URL";
    throw err;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    const err = new Error("Endpoint URL must use http: or https: protocol");
    err.code = "LEDGER_INVALID_URL";
    throw err;
  }
  if (parsed.username || parsed.password) {
    const err = new Error("Endpoint URL must not contain embedded credentials");
    err.code = "LEDGER_INVALID_URL";
    throw err;
  }
  return upgradeClawlingHttpUrl(trimmed);
}

function buildCompletionRequest(target, { systemPrompt, userPrompt, maxTokens }) {
  const rawBase = String(target.url || "").trim();
  if (!rawBase) {
    const err = new Error("No LLM endpoint URL configured for story ledger");
    err.code = "LEDGER_MODEL_NOT_CONFIGURED";
    throw err;
  }
  const base = validateHttpEndpointUrl(rawBase).replace(/\/+$/, "");
  if (!target.model) {
    const err = new Error("No LLM model configured for story ledger");
    err.code = "LEDGER_MODEL_NOT_CONFIGURED";
    throw err;
  }
  if (!target.apiKey) {
    const err = new Error("No API key available for story ledger model");
    err.code = "LEDGER_MODEL_NOT_CONFIGURED";
    throw err;
  }

  if (target.protocol === "anthropic") {
    const url = base.endsWith("/messages")
      ? base
      : (base.endsWith("/models") ? `${base.slice(0, -"/models".length)}/messages` : `${base}/messages`);
    return {
      url,
      headers: {
        "Content-Type": "application/json",
        Accept: "text/event-stream, application/json",
        "x-api-key": target.apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: target.model,
        system: systemPrompt,
        messages: [{ role: "user", content: userPrompt }],
        max_tokens: maxTokens,
        temperature: 0.2,
        stream: true,
      }),
    };
  }

  if (target.protocol === "google") {
    const cleanModel = target.model.replace(/^models\//i, "");
    let root = base;
    if (/\/v1(?:beta)?\/models$/i.test(root)) {
      root = root.replace(/\/models$/i, "");
    } else if (!/\/v1(?:beta)?$/i.test(root)) {
      root = `${root}/v1beta`;
    }
    return {
      url: `${root}/models/${encodeURIComponent(cleanModel)}:streamGenerateContent?alt=sse`,
      headers: {
        "Content-Type": "application/json",
        Accept: "text/event-stream, application/json",
        "x-goog-api-key": target.apiKey,
      },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents: [{ role: "user", parts: [{ text: userPrompt }] }],
        generationConfig: {
          temperature: 0.2,
          maxOutputTokens: maxTokens,
        },
      }),
    };
  }

  // OpenAI-compatible (never inject reasoning_effort or enable_thinking=false!)
  const url = base.endsWith("/chat/completions")
    ? base
    : (base.endsWith("/models")
      ? `${base.slice(0, -"/models".length)}/chat/completions`
      : `${base}/chat/completions`);
  return {
    url,
    headers: {
      "Content-Type": "application/json",
      Accept: "text/event-stream, application/json",
      Authorization: `Bearer ${target.apiKey}`,
    },
    body: JSON.stringify({
      model: target.model,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt },
      ],
      temperature: 0.2,
      max_tokens: maxTokens,
      stream: true,
    }),
  };
}

function buildStLoopbackGenerateData(target, { systemPrompt, userPrompt, maxTokens }) {
  if (!target.model && target.source !== "azure_openai") {
    const err = new Error("No LLM model configured for story ledger");
    err.code = "LEDGER_MODEL_NOT_CONFIGURED";
    throw err;
  }
  return {
    type: "quiet",
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: userPrompt },
    ],
    model: target.model || "",
    temperature: 0.2,
    max_tokens: maxTokens,
    stream: true,
    chat_completion_source: target.source,
    use_sysprompt: true,
    ...(isRecord(target.stParams) ? target.stParams : {}),
  };
}

function extractSetCookieHeader(headers) {
  if (!headers) return "";
  let rawCookies = [];
  if (typeof headers.getSetCookie === "function") {
    rawCookies = headers.getSetCookie();
  } else {
    const single = typeof headers.get === "function" ? headers.get("set-cookie") : null;
    if (single) {
      rawCookies = single.split(/,(?=\s*[^;=,\s]+=)/);
    }
  }
  const pairs = [];
  for (const raw of rawCookies) {
    const pair = String(raw || "").split(";")[0].trim();
    if (pair && pair.includes("=")) {
      pairs.push(pair);
    }
  }
  return pairs.join("; ");
}

async function getStCsrfSession(stBaseUrl, { fetchImpl, signal, csrfCache, forceRefresh = false }) {
  const cache = csrfCache || DEFAULT_CSRF_CACHE;
  if (!forceRefresh && cache.has(stBaseUrl)) {
    return cache.get(stBaseUrl);
  }
  const res = await fetchImpl(`${stBaseUrl}/csrf-token`, {
    method: "GET",
    headers: { Accept: "application/json" },
    signal,
  });
  const rawBody = await res.text();
  if (!res.ok) {
    const err = new Error(`ST /csrf-token HTTP ${res.status}: ${rawBody.slice(0, 180)}`);
    err.code = "LEDGER_CSRF_ERROR";
    err.httpStatus = res.status;
    throw err;
  }
  let parsed;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    const err = new Error("ST /csrf-token returned invalid JSON");
    err.code = "LEDGER_CSRF_ERROR";
    throw err;
  }
  const token = typeof parsed?.token === "string" ? parsed.token.trim() : "";
  if (!token) {
    const err = new Error("ST /csrf-token did not return a token");
    err.code = "LEDGER_CSRF_ERROR";
    throw err;
  }
  const cookie = extractSetCookieHeader(res.headers);
  const entry = { token, cookie };
  if (cache.has(stBaseUrl)) cache.delete(stBaseUrl);
  cache.set(stBaseUrl, entry);
  while (cache.size > MAX_CSRF_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
  return entry;
}

const AUTH_OR_QUOTA_RE = /(?:invalid_api_key|authentication_error|insufficient_quota|account_deactivated|billing_hard_limit|permission_denied|Arrearage)/i;

const CONTENT_FILTER_TEXT_CI_RE = /(?:content_filter|content_policy_violation|data_inspection_failed|inappropriate_content|PROHIBITED_CONTENT|BLOCKLIST|\bSPII\b|IMAGE_SAFETY|safety_settings|safety_ratings|safety\s+policy|sensitive_words|input_moderation|output_moderation|risk_control|"code"\s*:\s*"?1301"?|内容安全|敏感词|违规内容)/i;
const CONTENT_FILTER_TEXT_CS_RE = /\bSAFETY\b/;

const CONTENT_FILTER_REASON_RE = /^(?:content_filter|content_policy_violation|data_inspection_failed|inappropriate_content|PROHIBITED_CONTENT|SAFETY|BLOCKLIST|SPII|IMAGE_SAFETY|sensitive_words|input_moderation|output_moderation|risk_control)$/i;

function matchesContentFilterText(text) {
  const s = String(text || "");
  if (!s) return false;
  return CONTENT_FILTER_TEXT_CI_RE.test(s) || CONTENT_FILTER_TEXT_CS_RE.test(s);
}

export function parseRetryAfterMs(headerValue, nowMs = Date.now()) {
  if (headerValue === null || headerValue === undefined) return null;
  const trimmed = String(headerValue).trim();
  if (!trimmed) return null;
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const secs = Number(trimmed);
    if (!Number.isFinite(secs)) return null;
    return Math.max(0, Math.min(MAX_429_RETRY_DELAY_MS, Math.round(secs * 1000)));
  }
  const parsedMs = Date.parse(trimmed);
  if (!Number.isFinite(parsedMs)) return null;
  return Math.max(0, Math.min(MAX_429_RETRY_DELAY_MS, parsedMs - nowMs));
}

export function compute429BackoffDelayMs(
  attempt,
  {
    retryAfterHeader = null,
    baseDelayMs = DEFAULT_429_RETRY_BASE_DELAY_MS,
    nowMs = Date.now(),
    random = Math.random,
  } = {},
) {
  const retryAfter = parseRetryAfterMs(retryAfterHeader, nowMs);
  if (retryAfter !== null) {
    return retryAfter;
  }
  const safeBase = Number.isFinite(Number(baseDelayMs)) && Number(baseDelayMs) > 0
    ? Number(baseDelayMs)
    : 0;
  if (safeBase <= 0) return 0;
  const safeAttempt = Math.max(0, Math.floor(Number(attempt) || 0));
  const exp = safeBase * (2 ** safeAttempt);
  const maxJitter = Math.max(1, Math.round(safeBase * 0.25));
  const jitter = Math.floor(random() * maxJitter);
  return Math.min(exp + jitter, MAX_429_RETRY_DELAY_MS);
}

function sleepWithAbort(delayMs, signal) {
  if (signal?.aborted) {
    return Promise.reject(signal.reason || Object.assign(new Error("Aborted"), { name: "AbortError" }));
  }
  if (!(delayMs > 0)) return Promise.resolve();
  return new Promise((resolve, reject) => {
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(signal?.reason || Object.assign(new Error("Aborted"), { name: "AbortError" }));
    };
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      if (signal) signal.removeEventListener("abort", onAbort);
      resolve();
    }, delayMs);
    if (typeof timer.unref === "function") timer.unref();
    if (signal) {
      signal.addEventListener("abort", onAbort, { once: true });
    }
  });
}

const REFUSAL_PROSE_PATTERNS = [
  /(?:我|本模型|AI)\s*(?:无法|不能|不便|拒绝)(?:为您|为你|帮你)?(?:协助)?(?:总结|归纳|归档|处理|生成|协助|完成)(?:该|此|上述|这段|本|相关|包含[\s\S]{0,16}?的)?(?:片段|内容|对话|请求|章节|文本|任务)/i,
  /违反[\s\S]{0,60}?(?:安全|内容|使用)(?:政策|准则|规范)/,
  /\bI\s+(?:cannot|can't|won't|will\s+not|am\s+unable\s+to)\s+(?:fulfill|assist\s+with|comply|summarize|process)\b/i,
  /\bviolates?\s+(?:my\s+|our\s+|the\s+)?(?:safety|content|usage)\s+(?:policy|policies|guidelines?)\b/i,
];

const EMPTY_SLOT_PLACEHOLDER_RE = /^(?:无|暂无|（无）|\(无\)|none|n\/a)$/i;

function hasValidStructuredStoryState(data) {
  if (!isRecord(data)) return false;
  const summary = typeof data.summary === "string" ? data.summary.trim() : "";
  if (!summary) return false;
  const ledger = isRecord(data.ledger) ? data.ledger : null;
  if (!ledger) return false;
  const sceneBrief = typeof ledger.scene_brief === "string" ? ledger.scene_brief.trim() : "";
  if (sceneBrief && !EMPTY_SLOT_PLACEHOLDER_RE.test(sceneBrief)) return true;
  if (Array.isArray(ledger.facts) && ledger.facts.length > 0) return true;
  if (Array.isArray(ledger.open_threads) && ledger.open_threads.length > 0) return true;
  if (Array.isArray(ledger.resolved_threads) && ledger.resolved_threads.length > 0) return true;
  return false;
}

function hasCompleteClosedXmlArchive(strippedText) {
  if (typeof strippedText !== "string" || !strippedText.trim()) return false;
  let candidate = strippedText;
  const xmlFence = candidate.match(/```(?:xml|markdown|md|txt)?\s*([\s\S]*?)```/i);
  if (xmlFence && xmlFence[1] && /<(?:title|summary|scene_brief|facts|open_threads|resolved_threads)\b/i.test(xmlFence[1])) {
    candidate = xmlFence[1].trim();
  }
  if (!/<\/summary\s*>/i.test(candidate)) return false;
  const openRe = /<(title|summary|scene_brief|facts|open_threads|resolved_threads)\b[^>]*>/gi;
  let lastOpen = null;
  let m;
  while ((m = openRe.exec(candidate)) !== null) {
    lastOpen = { tag: m[1].toLowerCase(), end: openRe.lastIndex };
  }
  if (!lastOpen) return false;
  const closeRe = new RegExp(`<\\/${lastOpen.tag}\\s*>`, "i");
  return closeRe.test(candidate.slice(lastOpen.end));
}

export function isAuthOrQuotaError(status, rawText = "") {
  const code = Number(status);
  if (code === 401 || code === 402 || code === 403 || code === 404) {
    return true;
  }
  const text = String(rawText || "");
  return AUTH_OR_QUOTA_RE.test(text);
}

export function isContentFilteredError({
  status = 0,
  rawText = "",
  finishReason = "",
  blockReason = "",
  embeddedError = null,
} = {}) {
  const code = Number(status);
  const fr = String(finishReason || "").trim();
  const br = String(blockReason || "").trim();
  if (fr && (CONTENT_FILTER_REASON_RE.test(fr) || matchesContentFilterText(fr))) {
    return true;
  }
  if (br && (CONTENT_FILTER_REASON_RE.test(br) || matchesContentFilterText(br))) {
    return true;
  }
  const errStr = typeof embeddedError === "string"
    ? embeddedError
    : (embeddedError ? JSON.stringify(embeddedError) : "");
  if (errStr && matchesContentFilterText(errStr)) {
    return true;
  }
  const text = String(rawText || "");
  if (code === 451) {
    return true;
  }
  if ((code === 400 || code === 422 || code === 200 || code === 0) && text && matchesContentFilterText(text)) {
    return true;
  }
  return false;
}

export function isTruncatedFinishReason(finishReason) {
  const fr = String(finishReason || "").trim().toLowerCase();
  return fr === "length" || fr === "max_tokens";
}

export function hasUnclosedThinkingBlock(rawText) {
  return hasUnclosedThinkingDialect(rawText);
}

export function isRefusalProse(text) {
  const raw = String(text ?? "").trim();
  if (!raw) return false;
  return REFUSAL_PROSE_PATTERNS.some((re) => re.test(raw));
}

function isMaxTokens400Error(status, rawBody, currentMaxTokens) {
  if (status !== 400 || !(currentMaxTokens > FALLBACK_LEDGER_MAX_TOKENS)) return false;
  const text = String(rawBody || "");
  if (/(?:max_tokens|max_output_tokens|max_completion_tokens|maxOutputTokens)/i.test(text)) {
    return true;
  }
  return /token/i.test(text) && /(?:exceed|limit|maximum|too large|must be|at most|range|invalid)/i.test(text);
}

/**
 * Extracts text delta from a single parsed SSE JSON event, mirroring ST 1.20.1
 * `public/scripts/openai.js` `getStreamingReply` while ignoring reasoning/thinking deltas.
 */
export function extractStreamDeltaText(source, protocol, data) {
  if (!isRecord(data)) return "";

  if (source === "claude" || protocol === "anthropic") {
    if (typeof data.delta?.text === "string") return data.delta.text;
    if (data.type === "content_block_start" && data.content_block?.type === "text" && typeof data.content_block.text === "string") {
      return data.content_block.text;
    }
    return "";
  }

  if (source === "makersuite" || source === "vertexai" || protocol === "google") {
    const parts = data.candidates?.[0]?.content?.parts;
    if (!Array.isArray(parts)) return "";
    return parts
      .filter((p) => isRecord(p) && !p.thought && typeof p.text === "string")
      .map((p) => p.text)
      .join("");
  }

  if (source === "cohere") {
    return typeof data.delta?.message?.content?.text === "string"
      ? data.delta.message.content.text
      : "";
  }

  if (source === "mistralai") {
    const content = data.choices?.[0]?.delta?.content ?? data.choices?.[0]?.message?.content ?? data.choices?.[0]?.text ?? "";
    if (Array.isArray(content)) {
      return content
        .filter((x) => isRecord(x) && !x.thinking && typeof x.text === "string")
        .map((x) => x.text)
        .join("");
    }
    return typeof content === "string" ? content : "";
  }

  const choice = Array.isArray(data.choices) ? data.choices[0] : null;
  if (isRecord(choice)) {
    if (typeof choice.delta?.content === "string") return choice.delta.content;
    if (Array.isArray(choice.delta?.content)) {
      return choice.delta.content
        .filter((x) => isRecord(x) && x.type !== "thinking" && typeof x.text === "string")
        .map((x) => x.text)
        .join("");
    }
    if (typeof choice.message?.content === "string") return choice.message.content;
    if (typeof choice.text === "string") return choice.text;
  }
  return "";
}

function extractTextFromProviderJson(source, protocol, payload) {
  if (!isRecord(payload)) return "";
  if (source === "claude" || protocol === "anthropic") {
    const blocks = Array.isArray(payload.content) ? payload.content : [];
    return blocks
      .filter((b) => isRecord(b) && b.type === "text" && typeof b.text === "string")
      .map((b) => b.text)
      .join("\n");
  }
  if (source === "makersuite" || source === "vertexai" || protocol === "google") {
    const parts = payload.candidates?.[0]?.content?.parts;
    if (!Array.isArray(parts)) return "";
    return parts
      .filter((p) => isRecord(p) && !p.thought && typeof p.text === "string")
      .map((p) => p.text)
      .join("\n");
  }
  if (source === "cohere") {
    const blocks = payload.message?.content;
    if (Array.isArray(blocks)) {
      return blocks
        .filter((b) => isRecord(b) && b.type === "text" && typeof b.text === "string")
        .map((b) => b.text)
        .join("\n");
    }
    if (typeof payload.text === "string") return payload.text;
  }
  const msg = payload.choices?.[0]?.message;
  if (isRecord(msg) && typeof msg.content === "string") {
    return msg.content;
  }
  if (isRecord(msg) && Array.isArray(msg.content)) {
    return msg.content
      .filter((b) => isRecord(b) && b.type !== "thinking" && typeof b.text === "string")
      .map((b) => b.text)
      .join("\n");
  }
  if (typeof payload.choices?.[0]?.text === "string") {
    return payload.choices[0].text;
  }
  return "";
}

function extractProviderJsonResult(source, protocol, payload) {
  const text = extractTextFromProviderJson(source, protocol, payload);
  let finishReason = "";
  let blockReason = "";
  let nativeRefusal = "";
  let embeddedError = null;

  if (isRecord(payload)) {
    if (payload.error !== undefined && payload.error !== null) {
      embeddedError = payload.error;
    } else if (payload.type === "error") {
      embeddedError = payload;
    }

    if (source === "claude" || protocol === "anthropic") {
      if (typeof payload.stop_reason === "string" && payload.stop_reason) {
        finishReason = payload.stop_reason;
      }
    } else if (source === "makersuite" || source === "vertexai" || protocol === "google") {
      const fr = payload.candidates?.[0]?.finishReason;
      if (typeof fr === "string" && fr) finishReason = fr;
      const br = payload.promptFeedback?.blockReason;
      if (typeof br === "string" && br) blockReason = br;
    } else if (source === "cohere") {
      if (typeof payload.finish_reason === "string" && payload.finish_reason) {
        finishReason = payload.finish_reason;
      }
    } else {
      const choice = Array.isArray(payload.choices) ? payload.choices[0] : null;
      if (isRecord(choice)) {
        if (typeof choice.finish_reason === "string" && choice.finish_reason) {
          finishReason = choice.finish_reason;
        }
        if (typeof choice.message?.refusal === "string" && choice.message.refusal) {
          nativeRefusal = choice.message.refusal;
        }
      }
    }
  }

  return { text, finishReason, blockReason, nativeRefusal, embeddedError };
}

function createSseLineAccumulator(source, protocol) {
  const chunks = [];
  const refusalChunks = [];
  let finishReason = "";
  let blockReason = "";
  let embeddedError = null;
  let pendingDataLines = [];

  function consumeParsedEvent(parsed) {
    if (!isRecord(parsed)) return;
    if (parsed.error !== undefined && parsed.error !== null) {
      embeddedError = parsed.error;
    } else if (parsed.type === "error") {
      embeddedError = parsed;
    }

    if (source === "claude" || protocol === "anthropic") {
      const sr = parsed.delta?.stop_reason || parsed.stop_reason;
      if (typeof sr === "string" && sr) finishReason = sr;
    } else if (source === "makersuite" || source === "vertexai" || protocol === "google") {
      const fr = parsed.candidates?.[0]?.finishReason;
      if (typeof fr === "string" && fr) finishReason = fr;
      const br = parsed.promptFeedback?.blockReason;
      if (typeof br === "string" && br) blockReason = br;
    } else if (source === "cohere") {
      const fr = parsed.delta?.finish_reason || parsed.finish_reason;
      if (typeof fr === "string" && fr) finishReason = fr;
    } else {
      const choice = Array.isArray(parsed.choices) ? parsed.choices[0] : null;
      if (isRecord(choice)) {
        if (typeof choice.finish_reason === "string" && choice.finish_reason) {
          finishReason = choice.finish_reason;
        }
        if (typeof choice.delta?.refusal === "string" && choice.delta.refusal) {
          refusalChunks.push(choice.delta.refusal);
        } else if (typeof choice.message?.refusal === "string" && choice.message.refusal) {
          refusalChunks.push(choice.message.refusal);
        }
      }
    }

    const piece = extractStreamDeltaText(source, protocol, parsed);
    if (piece) chunks.push(piece);
  }

  function flushPending() {
    if (pendingDataLines.length === 0) return;
    const joined = pendingDataLines.join("\n").trim();
    pendingDataLines = [];
    if (!joined || joined === "[DONE]") return;
    try {
      const parsed = JSON.parse(joined);
      consumeParsedEvent(parsed);
    } catch {
      // ignore non-JSON SSE keepalive/meta frames
    }
  }

  function pushLine(rawLine) {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    if (!line) {
      flushPending();
      return;
    }
    if (line.startsWith(":") || line.startsWith("event:") || line.startsWith("id:") || line.startsWith("retry:")) {
      return;
    }
    if (line.startsWith("data:")) {
      const dataPart = line.slice(5).replace(/^ /, "");
      if (dataPart.trim() === "[DONE]") {
        flushPending();
        return;
      }
      if (pendingDataLines.length === 0) {
        try {
          const parsed = JSON.parse(dataPart);
          consumeParsedEvent(parsed);
          return;
        } catch {
          // Multi-line JSON SSE event; buffer until blank line or parseable
        }
      }
      pendingDataLines.push(dataPart);
      if (pendingDataLines.length > 1) {
        const joined = pendingDataLines.join("\n").trim();
        try {
          const parsed = JSON.parse(joined);
          pendingDataLines = [];
          consumeParsedEvent(parsed);
        } catch {
          // wait for more lines
        }
      }
    }
  }

  function finish() {
    flushPending();
    return {
      text: chunks.join(""),
      finishReason,
      blockReason,
      nativeRefusal: refusalChunks.join(""),
      embeddedError,
    };
  }

  return { pushLine, finish };
}

function parseSseResult(rawText, source, protocol) {
  const acc = createSseLineAccumulator(source, protocol);
  for (const line of String(rawText ?? "").split("\n")) {
    acc.pushLine(line);
  }
  return acc.finish();
}

async function readDualModeCompletionResult(res, { source, protocol, signal }) {
  const contentType = String(res.headers?.get?.("content-type") || "").toLowerCase();
  const isSseHeader = contentType.includes("text/event-stream");

  if (isSseHeader && res.body && typeof res.body.getReader === "function") {
    const reader = res.body.getReader();
    const decoder = new TextDecoder("utf-8");
    const acc = createSseLineAccumulator(source, protocol);
    let buffer = "";
    const onAbort = () => {
      try {
        void reader.cancel(signal?.reason || new Error("Aborted")).catch(() => {});
      } catch {
        // ignore cancel error
      }
    };
    if (signal) {
      if (signal.aborted) {
        onAbort();
      } else {
        signal.addEventListener("abort", onAbort, { once: true });
      }
    }
    try {
      while (true) {
        if (signal?.aborted) {
          throw signal.reason || Object.assign(new Error("Aborted"), { name: "AbortError" });
        }
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let nlIdx = buffer.indexOf("\n");
        while (nlIdx >= 0) {
          acc.pushLine(buffer.slice(0, nlIdx));
          buffer = buffer.slice(nlIdx + 1);
          nlIdx = buffer.indexOf("\n");
        }
      }
      buffer += decoder.decode();
      if (buffer) {
        acc.pushLine(buffer);
      }
      return acc.finish();
    } finally {
      if (signal) {
        signal.removeEventListener("abort", onAbort);
      }
      try {
        reader.releaseLock();
      } catch {
        // ignore
      }
    }
  }

  const rawBody = await res.text();
  if (isSseHeader) {
    return parseSseResult(rawBody, source, protocol);
  }

  const trimmed = rawBody.trim();
  if (trimmed && !trimmed.startsWith("{") && !trimmed.startsWith("[") && /^(?:data:|event:|id:|retry:|:)/m.test(trimmed)) {
    return parseSseResult(rawBody, source, protocol);
  }

  let payload;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    const err = new Error("Upstream returned non-JSON response");
    err.code = "LEDGER_INVALID_JSON";
    throw err;
  }
  return extractProviderJsonResult(source, protocol, payload);
}

export async function invokeModelJson({
  target,
  systemPrompt,
  userPrompt,
  signal = null,
  fetchImpl = fetch,
  timeoutMs = DEFAULT_LLM_TIMEOUT_MS,
  stUpstreamUrl = null,
  csrfCache = null,
  retryBaseDelayMs = DEFAULT_429_RETRY_BASE_DELAY_MS,
  max429Retries = MAX_429_RETRIES,
}) {
  const useStLoopback = Boolean(stUpstreamUrl) && (target.mode === "follow_main" || target.mode === "profile");
  const stBaseUrl = useStLoopback ? String(stUpstreamUrl).trim().replace(/\/+$/, "") : "";

  const localController = new AbortController();
  const onExternalAbort = () => localController.abort(signal?.reason || new Error("Aborted"));

  if (signal) {
    if (signal.aborted) {
      onExternalAbort();
    } else {
      signal.addEventListener("abort", onExternalAbort, { once: true });
    }
  }

  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    localController.abort(new Error(`Timed out after ${timeoutMs}ms`));
  }, timeoutMs);
  if (typeof timer.unref === "function") timer.unref();

  const initialMaxTokens = Math.floor(Number(target.maxTokens) || MIN_LEDGER_MAX_TOKENS);
  const started = performance.now();

  async function executeAttempt(attemptMaxTokens, csrfRefreshed = false) {
    if (useStLoopback) {
      const csrf = await getStCsrfSession(stBaseUrl, {
        fetchImpl,
        signal: localController.signal,
        csrfCache,
        forceRefresh: csrfRefreshed,
      });
      const generateData = buildStLoopbackGenerateData(target, {
        systemPrompt,
        userPrompt,
        maxTokens: attemptMaxTokens,
      });
      const res = await fetchImpl(`${stBaseUrl}/api/backends/chat-completions/generate`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "text/event-stream, application/json",
          "X-CSRF-Token": csrf.token,
          ...(csrf.cookie ? { Cookie: csrf.cookie } : {}),
        },
        body: JSON.stringify(generateData),
        signal: localController.signal,
      });
      if (res.status === 403 && !csrfRefreshed) {
        try {
          await res.text();
        } catch {
          // drain 403 body
        }
        return await executeAttempt(attemptMaxTokens, true);
      }
      return res;
    }

    const { url, headers, body } = buildCompletionRequest(target, {
      systemPrompt,
      userPrompt,
      maxTokens: attemptMaxTokens,
    });
    return await fetchImpl(url, {
      method: "POST",
      headers,
      body,
      signal: localController.signal,
    });
  }

  function buildClassifiedHttpError(status, rawErrBody) {
    const safeSnippet = redactSensitiveText(String(rawErrBody || "").slice(0, 260), [target.apiKey]);
    const err = new Error(`Upstream HTTP ${status}: ${safeSnippet}`);
    if (isAuthOrQuotaError(status, rawErrBody)) {
      err.code = "LEDGER_AUTH_OR_QUOTA";
    } else if (isContentFilteredError({ status, rawText: rawErrBody })) {
      err.code = "LEDGER_CONTENT_FILTERED";
    } else if (status === 429) {
      err.code = "LEDGER_UPSTREAM_429";
    } else {
      err.code = "LEDGER_UPSTREAM_HTTP";
    }
    err.httpStatus = status;
    return err;
  }

  try {
    let attemptMaxTokens = initialMaxTokens;
    let didDowngrade400 = false;
    let didUpscaleTruncated = false;
    let retries429 = 0;

    while (true) {
      const res = await executeAttempt(attemptMaxTokens, false);

      if (!res.ok) {
        const rawErrBody = await res.text();
        if (!didDowngrade400 && !didUpscaleTruncated && isMaxTokens400Error(res.status, rawErrBody, attemptMaxTokens)) {
          didDowngrade400 = true;
          attemptMaxTokens = FALLBACK_LEDGER_MAX_TOKENS;
          continue;
        }
        if (didUpscaleTruncated && isMaxTokens400Error(res.status, rawErrBody, attemptMaxTokens)) {
          const err = new Error(`Model max_tokens ceiling exceeded during truncation retry (${attemptMaxTokens})`);
          err.code = "LEDGER_TRUNCATED";
          err.httpStatus = res.status;
          throw err;
        }
        if (res.status === 429 && !isAuthOrQuotaError(429, rawErrBody) && retries429 < max429Retries) {
          const retryAfterHeader = typeof res.headers?.get === "function" ? res.headers.get("retry-after") : null;
          const delayMs = compute429BackoffDelayMs(retries429, {
            retryAfterHeader,
            baseDelayMs: retryBaseDelayMs,
          });
          retries429 += 1;
          await sleepWithAbort(delayMs, localController.signal);
          continue;
        }
        throw buildClassifiedHttpError(res.status, rawErrBody);
      }

      const result = await readDualModeCompletionResult(res, {
        source: target.source,
        protocol: target.protocol,
        signal: localController.signal,
      });

      if (result.embeddedError) {
        const errStr = typeof result.embeddedError === "string"
          ? result.embeddedError
          : JSON.stringify(result.embeddedError);
        const safeSnippet = redactSensitiveText(errStr.slice(0, 260), [target.apiKey]);
        const err = new Error(`Upstream error: ${safeSnippet}`);
        if (isAuthOrQuotaError(200, errStr)) {
          err.code = "LEDGER_AUTH_OR_QUOTA";
        } else if (isContentFilteredError({
          status: 200,
          rawText: errStr,
          finishReason: result.finishReason,
          blockReason: result.blockReason,
          embeddedError: result.embeddedError,
        })) {
          err.code = "LEDGER_CONTENT_FILTERED";
        } else {
          err.code = "LEDGER_UPSTREAM_HTTP";
        }
        throw err;
      }

      if (isContentFilteredError({
        status: 200,
        finishReason: result.finishReason,
        blockReason: result.blockReason,
      })) {
        const reasonLabel = result.blockReason || result.finishReason || "content_filter";
        const err = new Error(`Upstream content filtered (${reasonLabel})`);
        err.code = "LEDGER_CONTENT_FILTERED";
        throw err;
      }

      if (
        String(result.finishReason || "").trim().toLowerCase() === "refusal"
        || String(result.nativeRefusal || "").trim().length > 0
      ) {
        const detail = redactSensitiveText(String(result.nativeRefusal || result.finishReason || "refusal").slice(0, 180), [target.apiKey]);
        const err = new Error(`Model refused ledger request: ${detail}`);
        err.code = "LEDGER_SOFT_REFUSED";
        throw err;
      }

      const tryUpscaleOrThrowTruncated = (reasonMsg) => {
        if (!didUpscaleTruncated && !didDowngrade400 && attemptMaxTokens < 16384) {
          didUpscaleTruncated = true;
          attemptMaxTokens = Math.min(MAX_LEDGER_MAX_TOKENS, Math.max(16384, attemptMaxTokens * 2));
          return true;
        }
        const err = new Error(reasonMsg);
        err.code = "LEDGER_TRUNCATED";
        throw err;
      };

      const stripped = stripThinkingBlocks(result.text);

      if (isTruncatedFinishReason(result.finishReason)) {
        if (hasCompleteClosedXmlArchive(stripped)) {
          try {
            const completeData = extractStructuredFromModelResponse(result.text);
            const hasSummary = Boolean(String(completeData?.summary || "").trim());
            const passesTrust = hasValidStructuredStoryState(completeData)
              || (
                !isRefusalProse(completeData?.title)
                && !isRefusalProse(completeData?.summary)
                && !isRefusalProse(completeData?.ledger?.scene_brief)
              );
            if (hasSummary && passesTrust) {
              const latencyMs = Math.max(0, Math.round(performance.now() - started));
              return { data: completeData, latencyMs };
            }
          } catch {
            // Fall through to upscale/truncated error
          }
        }
        if (tryUpscaleOrThrowTruncated(`Model output truncated (${result.finishReason})`)) {
          continue;
        }
      }

      if (!stripped) {
        if (hasUnclosedThinkingBlock(result.text)) {
          if (tryUpscaleOrThrowTruncated("Model output truncated inside unclosed thinking block")) {
            continue;
          }
        }
        const err = new Error("Model returned empty response after stripping thinking blocks");
        err.code = "LEDGER_SOFT_REFUSED";
        throw err;
      }

      let data;
      try {
        data = extractStructuredFromModelResponse(result.text);
      } catch (parseErr) {
        if (hasUnclosedThinkingBlock(result.text)) {
          if (tryUpscaleOrThrowTruncated("Model output truncated inside unclosed thinking block")) {
            continue;
          }
        }
        if (isRefusalProse(stripped)) {
          const err = new Error("Model returned refusal prose instead of structured archive");
          err.code = "LEDGER_SOFT_REFUSED";
          throw err;
        }
        throw parseErr;
      }

      if (
        !hasValidStructuredStoryState(data)
        && (
          isRefusalProse(data.title)
          || isRefusalProse(data.summary)
          || isRefusalProse(data.ledger?.scene_brief)
        )
      ) {
        const err = new Error("Model embedded refusal prose inside structured archive fields");
        err.code = "LEDGER_SOFT_REFUSED";
        throw err;
      }

      if (!String(data.title || "").trim() && !String(data.summary || "").trim()) {
        const err = new Error("Model returned empty structured archive fields");
        err.code = "LEDGER_SOFT_REFUSED";
        throw err;
      }

      const latencyMs = Math.max(0, Math.round(performance.now() - started));
      return { data, latencyMs };
    }
  } catch (err) {
    if (signal?.aborted && !timedOut) {
      const abortErr = new Error("Preempted by foreground generation");
      abortErr.name = "AbortError";
      abortErr.code = "LEDGER_PREEMPTED";
      throw abortErr;
    }
    if (timedOut) {
      const toErr = new Error(`Ledger model call timed out after ${timeoutMs}ms`);
      toErr.code = "LEDGER_TIMEOUT";
      throw toErr;
    }
    const safeMsg = redactSensitiveText(err?.message || String(err), [target.apiKey]);
    const wrapped = new Error(safeMsg);
    wrapped.code = err?.code || "LEDGER_MODEL_ERROR";
    if (err?.httpStatus !== undefined) wrapped.httpStatus = err.httpStatus;
    throw wrapped;
  } finally {
    clearTimeout(timer);
    if (signal) {
      signal.removeEventListener("abort", onExternalAbort);
    }
  }
}
