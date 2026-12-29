/**
 * Three-tier model router (`follow_main | profile | custom`) for Nora Story Ledger v3.
 *
 * - `follow_main` & `profile` read SillyTavern `settings.json` + `secrets.json`
 *   strictly read-only in server memory (zero key copying).
 * - Full ST 1.20.1 compatibility: all Chat Completion sources, `custom-connection`,
 *   `custom_provider_state.active.credential`, cross-category `mode: "reference"`
 *   secrets, and `http://api.clawling.io` -> `https://api.clawling.io` upgrade.
 * - Never force-disables model thinking/reasoning; strips `<think>`/`<thinking>`
 *   from responses before JSON extraction.
 */
import fs from "node:fs";
import path from "node:path";
import { redactSensitiveText } from "./store.mjs";

export const DEFAULT_LLM_TIMEOUT_MS = 120_000;

export const CHAT_COMPLETION_SOURCE_CONFIG = Object.freeze({
  openai: { source: "openai", secretKey: "api_key_openai", modelKey: "openai_model", defaultBaseUrl: "https://api.openai.com/v1", protocol: "openai", supportsReverseProxy: true },
  claude: { source: "claude", secretKey: "api_key_claude", modelKey: "claude_model", defaultBaseUrl: "https://api.anthropic.com/v1", protocol: "anthropic", supportsReverseProxy: true },
  makersuite: { source: "makersuite", secretKey: "api_key_makersuite", modelKey: "google_model", defaultBaseUrl: "https://generativelanguage.googleapis.com", protocol: "google", supportsReverseProxy: true },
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
  zai: { source: "zai", secretKey: "api_key_zai", modelKey: "zai_model", defaultBaseUrl: "https://api.z.ai/api/paas/v4", protocol: "openai", supportsReverseProxy: false },
  cometapi: { source: "cometapi", secretKey: "api_key_cometapi", modelKey: "cometapi_model", defaultBaseUrl: "https://api.cometapi.com/v1", protocol: "openai", supportsReverseProxy: false },
  custom: { source: "custom", secretKey: "api_key_custom", modelKey: "custom_model", defaultBaseUrl: null, protocol: "openai", supportsReverseProxy: false },
});

const ALLOWED_CREDENTIAL_KEYS = new Set([
  ...Object.values(CHAT_COMPLETION_SOURCE_CONFIG).map((c) => c.secretKey),
  "api_key_vertexai",
  "api_key_azure_openai",
  "api_key_workers_ai",
]);

function isRecord(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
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
    credential: parseCustomCredentialBinding(cc.credential),
  };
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
      profileName: null,
    };
  }

  // follow_main or profile: read ST settings.json + secrets.json strictly read-only
  const userDataRoot = dataRoot ? path.join(path.resolve(dataRoot), "default-user") : null;
  const settings = userDataRoot ? readJsonReadOnly(path.join(userDataRoot, "settings.json")) : null;
  const secrets = userDataRoot ? readJsonReadOnly(path.join(userDataRoot, "secrets.json")) : null;
  const defaultApiState = stateRoot ? readJsonReadOnly(path.join(path.resolve(stateRoot), "vanilla-st-default-api.json")) : null;

  const oai = isRecord(settings?.oai_settings) ? settings.oai_settings : {};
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
  } else if (selectedProfileId) {
    matchedProfile = profiles.find((p) => String(p.id || "").trim() === selectedProfileId) || null;
  }

  const rawSource = isExplicitProfile && typeof matchedProfile?.api === "string" && matchedProfile.api.trim()
    ? matchedProfile.api.trim().toLowerCase()
    : (typeof oai.chat_completion_source === "string" && oai.chat_completion_source.trim()
      ? oai.chat_completion_source.trim().toLowerCase()
      : (typeof matchedProfile?.api === "string" && matchedProfile.api.trim()
        ? matchedProfile.api.trim().toLowerCase()
        : "openai"));
  const sourceCfg = CHAT_COMPLETION_SOURCE_CONFIG[rawSource] || CHAT_COMPLETION_SOURCE_CONFIG.custom;

  const matchedCc = extractProfileCustomConnection(matchedProfile);
  const profileModel = (typeof matchedProfile?.model === "string" && matchedProfile.model.trim())
    ? matchedProfile.model.trim()
    : (matchedCc?.customModel || "");
  const profileUrl = (typeof matchedProfile?.["api-url"] === "string" && matchedProfile["api-url"].trim())
    ? matchedProfile["api-url"].trim()
    : (matchedCc?.customUrl || "");

  let model = null;
  if (isExplicitProfile && profileModel) {
    model = profileModel;
  } else if (typeof oai[sourceCfg.modelKey] === "string" && oai[sourceCfg.modelKey].trim()) {
    model = oai[sourceCfg.modelKey].trim();
  } else if (profileModel) {
    model = profileModel;
  } else if (!isExplicitProfile && typeof defaultApiState?.model === "string" && defaultApiState.model.trim()) {
    model = defaultApiState.model.trim();
  }

  let rawUrl = "";
  const seededUrl = typeof defaultApiState?.apiUrl === "string" ? upgradeClawlingHttpUrl(defaultApiState.apiUrl) : "";
  if (isExplicitProfile) {
    rawUrl = profileUrl || sourceCfg.defaultBaseUrl || "";
  } else if (rawSource === "custom") {
    rawUrl = (typeof oai.custom_url === "string" && oai.custom_url.trim())
      ? oai.custom_url.trim()
      : (profileUrl || seededUrl || "");
  } else if (sourceCfg.supportsReverseProxy && typeof oai.reverse_proxy === "string" && oai.reverse_proxy.trim()) {
    rawUrl = oai.reverse_proxy.trim();
  } else {
    rawUrl = profileUrl || sourceCfg.defaultBaseUrl || "";
  }
  const url = rawUrl ? upgradeClawlingHttpUrl(rawUrl) : null;

  // Secret lookup supporting ST 1.20.1 custom-connection & custom_provider_state cross-category references
  const topBoundSecretId = typeof matchedProfile?.["secret-id"] === "string" ? matchedProfile["secret-id"].trim() : "";
  const activeCustomCred = !isExplicitProfile
    && rawSource === "custom"
    && isRecord(oai.custom_provider_state)
    && isRecord(oai.custom_provider_state.active)
    ? parseCustomCredentialBinding(oai.custom_provider_state.active.credential)
    : null;
  const ccCred = matchedCc?.credential || activeCustomCred;

  let secretKeyName = sourceCfg.secretKey;
  let boundSecretId = topBoundSecretId;
  if (!boundSecretId && ccCred) {
    secretKeyName = ccCred.secretKey;
    boundSecretId = ccCred.secretId;
  }

  const preferredIds = boundSecretId
    ? [boundSecretId]
    : (!isExplicitProfile && typeof defaultApiState?.seededSecretId === "string" && defaultApiState.seededSecretId.trim()
      ? [defaultApiState.seededSecretId.trim()]
      : []);

  const apiKey = secrets
    ? pickSecretValue(secrets[secretKeyName], preferredIds, { strictPreferredOnly: Boolean(boundSecretId) })
    : null;

  return {
    mode,
    source: sourceCfg.source,
    protocol: sourceCfg.protocol,
    url,
    model,
    apiKey,
    profileName: matchedProfile && typeof matchedProfile.name === "string" ? matchedProfile.name : null,
  };
}

/**
 * Strips `<think>` / `<thinking>` traces and markdown fences, then extracts the
 * first balanced top-level JSON object.
 */
export function extractJsonFromModelResponse(rawText) {
  let text = String(rawText ?? "");
  text = text.replace(/<(?:think|thinking|thought|reasoning)\b[^>]*>[\s\S]*?<\/(?:think|thinking|thought|reasoning)>/gi, "");
  text = text.replace(/<(?:think|thinking)\b[^>]*>[\s\S]*$/gi, "");
  text = text.trim();

  // Strip ```json ... ``` wrapper if present
  const fenceMatch = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch && fenceMatch[1]) {
    text = fenceMatch[1].trim();
  }

  // Try direct parse first
  try {
    const direct = JSON.parse(text);
    if (isRecord(direct)) return direct;
  } catch {
    // fallback to balanced object extraction
  }

  const startIdx = text.indexOf("{");
  if (startIdx < 0) {
    const err = new Error("Model response did not contain a JSON object");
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

function buildCompletionRequest(target, { systemPrompt, userPrompt }) {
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
        Accept: "application/json",
        "x-api-key": target.apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: target.model,
        system: systemPrompt,
        messages: [{ role: "user", content: userPrompt }],
        max_tokens: 2048,
        temperature: 0.2,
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
      url: `${root}/models/${encodeURIComponent(cleanModel)}:generateContent`,
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        "x-goog-api-key": target.apiKey,
      },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents: [{ role: "user", parts: [{ text: userPrompt }] }],
        generationConfig: {
          temperature: 0.2,
          maxOutputTokens: 2048,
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
      Accept: "application/json",
      Authorization: `Bearer ${target.apiKey}`,
    },
    body: JSON.stringify({
      model: target.model,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt },
      ],
      temperature: 0.2,
      max_tokens: 2048,
      stream: false,
    }),
  };
}

function extractTextFromProviderJson(protocol, payload) {
  if (!isRecord(payload)) return "";
  if (protocol === "anthropic") {
    const blocks = Array.isArray(payload.content) ? payload.content : [];
    return blocks
      .filter((b) => isRecord(b) && b.type === "text" && typeof b.text === "string")
      .map((b) => b.text)
      .join("\n");
  }
  if (protocol === "google") {
    const parts = payload.candidates?.[0]?.content?.parts;
    if (!Array.isArray(parts)) return "";
    return parts
      .filter((p) => isRecord(p) && typeof p.text === "string")
      .map((p) => p.text)
      .join("\n");
  }
  // OpenAI-compatible
  const msg = payload.choices?.[0]?.message;
  if (isRecord(msg) && typeof msg.content === "string") {
    return msg.content;
  }
  if (typeof payload.choices?.[0]?.text === "string") {
    return payload.choices[0].text;
  }
  return "";
}

export async function invokeModelJson({
  target,
  systemPrompt,
  userPrompt,
  signal = null,
  fetchImpl = fetch,
  timeoutMs = DEFAULT_LLM_TIMEOUT_MS,
}) {
  const { url, headers, body } = buildCompletionRequest(target, { systemPrompt, userPrompt });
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

  const started = performance.now();
  try {
    const res = await fetchImpl(url, {
      method: "POST",
      headers,
      body,
      signal: localController.signal,
    });
    const latencyMs = Math.max(0, Math.round(performance.now() - started));
    const rawBody = await res.text();
    if (!res.ok) {
      const safeSnippet = redactSensitiveText(rawBody.slice(0, 260), [target.apiKey]);
      const err = new Error(`Upstream HTTP ${res.status}: ${safeSnippet}`);
      err.code = res.status === 429 ? "LEDGER_UPSTREAM_429" : "LEDGER_UPSTREAM_HTTP";
      err.httpStatus = res.status;
      throw err;
    }
    let payload;
    try {
      payload = JSON.parse(rawBody);
    } catch {
      const err = new Error("Upstream returned non-JSON response");
      err.code = "LEDGER_INVALID_JSON";
      throw err;
    }
    const contentText = extractTextFromProviderJson(target.protocol, payload);
    const data = extractJsonFromModelResponse(contentText);
    return { data, latencyMs };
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
    throw wrapped;
  } finally {
    clearTimeout(timer);
    if (signal) {
      signal.removeEventListener("abort", onExternalAbort);
    }
  }
}
