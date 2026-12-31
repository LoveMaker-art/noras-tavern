import crypto from "node:crypto";
import dns from "node:dns/promises";
import fs from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import { NoraRequestError } from "../errors.js";
import { assertSafeRelativeSegment, resolveInsideRoot } from "./path-guard.js";
import { deepRedact, redactSecrets } from "./redact.js";
import {
  asStringArray,
  assertConfirmed,
  buildOpenAiPresetOaiPatch,
  type HttpSubset,
  isRecord,
  isSensitiveKeyName,
  readStSettings,
  saveStSettings,
  stripSensitiveFields,
} from "./st-helpers.js";

export const DEFAULT_PROBE_TIMEOUT_MS = 8000;
export const DEFAULT_GENERATE_PROBE_TIMEOUT_MS = 10000;
export const MAX_PROBE_RESPONSE_BYTES = 256 * 1024;
export const MAX_MODELS_RESPONSE_BYTES = 1024 * 1024;
export const MAX_AVAILABLE_MODELS = 200;
export const VANILLA_ST_DEFAULT_API_FILE = "vanilla-st-default-api.json";
export const VANILLA_ST_DEFAULT_API_SCHEMA = "nora-vanilla-st-default-api/1";
export const PLATFORM_DEFAULT_SEEDED_BY = "clawling-platform-default";
export const PLATFORM_DEFAULT_BILLING_SCOPE = "clawnest_csp";
export const PLATFORM_DEFAULT_BILLING_NOTICE =
  "当前使用 ClawNest 平台默认模型，酒馆对话会消耗平台点数（CSP）；随时可通过诺拉或 SillyTavern 设置切换为自备外部 API Key。";
export const LEDGER_FOLLOW_MAIN_MODEL_HINT =
  "诺拉剧情账本当前默认跟随酒馆主模型；可在交差时零压力自然顺带半句（勿逼问、勿抛英文键名）：若同渠道有便宜轻快的小模型，随时报个名字即可免密绑为后台剧情账本副模型省额度。";

export async function readLedgerFollowMainHint(
  stateRoot: string | undefined,
  profileName?: string | null,
): Promise<string | null> {
  if (typeof profileName === "string" && /^ClawNest\s*平台默认/i.test(profileName.trim())) {
    return null;
  }

  let enabled = true;
  let modelMode = "follow_main";

  if (stateRoot && stateRoot.trim()) {
    const ledgerDir = path.join(path.resolve(stateRoot), "nora-ledger");
    const configPath = path.join(ledgerDir, "config.json");
    try {
      const dirStat = await fs.lstat(ledgerDir).catch(() => null);
      if (dirStat?.isSymbolicLink()) {
        return null;
      }
      const fileStat = await fs.lstat(configPath).catch(() => null);
      if (fileStat) {
        if (fileStat.isSymbolicLink() || !fileStat.isFile()) {
          return null;
        }
        const parsed = JSON.parse(await fs.readFile(configPath, "utf8"));
        if (isRecord(parsed)) {
          if (typeof parsed.enabled === "boolean") {
            enabled = parsed.enabled;
          }
          if (isRecord(parsed.model) && typeof parsed.model.mode === "string" && parsed.model.mode.trim()) {
            modelMode = parsed.model.mode.trim().toLowerCase();
          }
        }
      }
    } catch {
      // Read-only best-effort: fall back to default follow_main when config cannot be read
    }
  }

  if (enabled !== false && modelMode === "follow_main") {
    return LEDGER_FOLLOW_MAIN_MODEL_HINT;
  }
  return null;
}

export interface PlatformDefaultStatus {
  active: boolean;
  seeded: boolean;
  userOverridden: boolean;
  provider: string | null;
  model: string | null;
  profileName: string | null;
  billingScope: "clawnest_csp" | null;
  billingNotice: string | null;
}

export interface PlatformDefaultContext {
  mainApi: string;
  chatCompletionSource: string;
  customUrl?: string | null;
  activeModel?: string | null;
  activeConnectionProfile?: string | null;
  profiles?: Array<Record<string, unknown>>;
  customSecrets?: SanitizedSecretMetadata[];
}

export type ProbeStyle = "bearer_models" | "anthropic_models" | "google_models";
export type ProbeStatus = "ok" | "auth_error" | "cloudflare_challenge" | "network_error" | "timeout" | "skipped";
export type GenerateProbeStatus =
  | "ok"
  | "quota_exhausted"
  | "rate_limited"
  | "unsupported_parameter"
  | "bad_request"
  | "auth_error"
  | "cloudflare_challenge"
  | "timeout"
  | "network_error"
  | "model_missing";

export interface ChatCompletionSourceConfig {
  source: string;
  secretKey: string;
  modelKey: string;
  defaultBaseUrl: string | null;
  probeStyle: ProbeStyle;
  supportsReverseProxy: boolean;
}

export const CHAT_COMPLETION_SOURCE_CONFIG: Readonly<Record<string, ChatCompletionSourceConfig>> = Object.freeze({
  openai: {
    source: "openai",
    secretKey: "api_key_openai",
    modelKey: "openai_model",
    defaultBaseUrl: "https://api.openai.com/v1",
    probeStyle: "bearer_models",
    supportsReverseProxy: true,
  },
  claude: {
    source: "claude",
    secretKey: "api_key_claude",
    modelKey: "claude_model",
    defaultBaseUrl: "https://api.anthropic.com/v1",
    probeStyle: "anthropic_models",
    supportsReverseProxy: true,
  },
  makersuite: {
    source: "makersuite",
    secretKey: "api_key_makersuite",
    modelKey: "google_model",
    defaultBaseUrl: "https://generativelanguage.googleapis.com",
    probeStyle: "google_models",
    supportsReverseProxy: true,
  },
  openrouter: {
    source: "openrouter",
    secretKey: "api_key_openrouter",
    modelKey: "openrouter_model",
    defaultBaseUrl: "https://openrouter.ai/api/v1",
    probeStyle: "bearer_models",
    supportsReverseProxy: false,
  },
  ai21: {
    source: "ai21",
    secretKey: "api_key_ai21",
    modelKey: "ai21_model",
    defaultBaseUrl: "https://api.ai21.com/studio/v1",
    probeStyle: "bearer_models",
    supportsReverseProxy: false,
  },
  mistralai: {
    source: "mistralai",
    secretKey: "api_key_mistralai",
    modelKey: "mistralai_model",
    defaultBaseUrl: "https://api.mistral.ai/v1",
    probeStyle: "bearer_models",
    supportsReverseProxy: true,
  },
  cohere: {
    source: "cohere",
    secretKey: "api_key_cohere",
    modelKey: "cohere_model",
    defaultBaseUrl: "https://api.cohere.ai/v1",
    probeStyle: "bearer_models",
    supportsReverseProxy: false,
  },
  perplexity: {
    source: "perplexity",
    secretKey: "api_key_perplexity",
    modelKey: "perplexity_model",
    defaultBaseUrl: "https://api.perplexity.ai",
    probeStyle: "bearer_models",
    supportsReverseProxy: false,
  },
  groq: {
    source: "groq",
    secretKey: "api_key_groq",
    modelKey: "groq_model",
    defaultBaseUrl: "https://api.groq.com/openai/v1",
    probeStyle: "bearer_models",
    supportsReverseProxy: false,
  },
  deepseek: {
    source: "deepseek",
    secretKey: "api_key_deepseek",
    modelKey: "deepseek_model",
    defaultBaseUrl: "https://api.deepseek.com",
    probeStyle: "bearer_models",
    supportsReverseProxy: true,
  },
  xai: {
    source: "xai",
    secretKey: "api_key_xai",
    modelKey: "xai_model",
    defaultBaseUrl: "https://api.x.ai/v1",
    probeStyle: "bearer_models",
    supportsReverseProxy: true,
  },
  moonshot: {
    source: "moonshot",
    secretKey: "api_key_moonshot",
    modelKey: "moonshot_model",
    defaultBaseUrl: "https://api.moonshot.ai/v1",
    probeStyle: "bearer_models",
    supportsReverseProxy: true,
  },
  siliconflow: {
    source: "siliconflow",
    secretKey: "api_key_siliconflow",
    modelKey: "siliconflow_model",
    defaultBaseUrl: "https://api.siliconflow.com/v1",
    probeStyle: "bearer_models",
    supportsReverseProxy: false,
  },
  minimax: {
    source: "minimax",
    secretKey: "api_key_minimax",
    modelKey: "minimax_model",
    defaultBaseUrl: "https://api.minimax.io/v1",
    probeStyle: "bearer_models",
    supportsReverseProxy: false,
  },
  chutes: {
    source: "chutes",
    secretKey: "api_key_chutes",
    modelKey: "chutes_model",
    defaultBaseUrl: "https://llm.chutes.ai/v1",
    probeStyle: "bearer_models",
    supportsReverseProxy: false,
  },
  electronhub: {
    source: "electronhub",
    secretKey: "api_key_electronhub",
    modelKey: "electronhub_model",
    defaultBaseUrl: "https://api.electronhub.ai/v1",
    probeStyle: "bearer_models",
    supportsReverseProxy: false,
  },
  nanogpt: {
    source: "nanogpt",
    secretKey: "api_key_nanogpt",
    modelKey: "nanogpt_model",
    defaultBaseUrl: "https://nano-gpt.com/api/v1",
    probeStyle: "bearer_models",
    supportsReverseProxy: false,
  },
  aimlapi: {
    source: "aimlapi",
    secretKey: "api_key_aimlapi",
    modelKey: "aimlapi_model",
    defaultBaseUrl: "https://api.aimlapi.com/v1",
    probeStyle: "bearer_models",
    supportsReverseProxy: false,
  },
  pollinations: {
    source: "pollinations",
    secretKey: "api_key_pollinations",
    modelKey: "pollinations_model",
    defaultBaseUrl: "https://gen.pollinations.ai/v1",
    probeStyle: "bearer_models",
    supportsReverseProxy: false,
  },
  fireworks: {
    source: "fireworks",
    secretKey: "api_key_fireworks",
    modelKey: "fireworks_model",
    defaultBaseUrl: "https://api.fireworks.ai/inference/v1",
    probeStyle: "bearer_models",
    supportsReverseProxy: false,
  },
  zai: {
    source: "zai",
    secretKey: "api_key_zai",
    modelKey: "zai_model",
    defaultBaseUrl: "https://api.z.ai/api/paas/v4",
    probeStyle: "bearer_models",
    supportsReverseProxy: false,
  },
  cometapi: {
    source: "cometapi",
    secretKey: "api_key_cometapi",
    modelKey: "cometapi_model",
    defaultBaseUrl: "https://api.cometapi.com/v1",
    probeStyle: "bearer_models",
    supportsReverseProxy: false,
  },
  custom: {
    source: "custom",
    secretKey: "api_key_custom",
    modelKey: "custom_model",
    defaultBaseUrl: null,
    probeStyle: "bearer_models",
    supportsReverseProxy: false,
  },
});

const SECRET_KEY_TO_SOURCE = new Map<string, string>(
  Object.values(CHAT_COMPLETION_SOURCE_CONFIG).map((cfg) => [cfg.secretKey, cfg.source]),
);

export const CUSTOM_CONNECTION_FIELDS = Object.freeze([
  "custom_url",
  "custom_model",
  "custom_include_headers",
  "custom_include_body",
  "custom_exclude_body",
  "custom_prompt_post_processing",
] as const);

const CUSTOM_CREDENTIAL_KEYS = new Set<string>([
  "api_key_openai",
  "api_key_claude",
  "api_key_openrouter",
  "api_key_ai21",
  "api_key_makersuite",
  "api_key_vertexai",
  "api_key_mistralai",
  "api_key_custom",
  "api_key_cohere",
  "api_key_perplexity",
  "api_key_groq",
  "api_key_chutes",
  "api_key_electronhub",
  "api_key_nanogpt",
  "api_key_deepseek",
  "api_key_aimlapi",
  "api_key_xai",
  "api_key_fireworks",
  "api_key_minimax",
  "api_key_moonshot",
  "api_key_cometapi",
  "api_key_azure_openai",
  "api_key_zai",
  "api_key_siliconflow",
  "api_key_pollinations",
  "api_key_workers_ai",
]);

export interface ExtractedCustomConnection {
  snapshot: Record<string, unknown>;
  settings: Partial<Record<(typeof CUSTOM_CONNECTION_FIELDS)[number], string>>;
  hasAllSixFields: boolean;
  customUrl: string;
  customModel: string;
  provider: Record<string, unknown> | null;
  credential:
    | { mode: "reference"; secretKey: string; secretId: string; endpoint: string }
    | { mode: "legacy-custom"; secretKey: "api_key_custom"; secretId: string }
    | null;
}

export function clearActiveCustomProviderState(oai: Record<string, unknown>): void {
  if (isRecord(oai.custom_provider_state)) {
    oai.custom_provider_state = {
      ...oai.custom_provider_state,
      active: null,
    };
  }
}

export function clearStaleProfileCustomConnection(profile: Record<string, unknown>): void {
  if (!Object.prototype.hasOwnProperty.call(profile, "custom-connection")) return;
  const cc = profile["custom-connection"];
  const isExplicitExcluded = isRecord(cc) && cc.version === 1 && cc.excluded === true;
  if (!isExplicitExcluded) {
    delete profile["custom-connection"];
  }
}

function parseCustomCredentialBinding(
  rawCredential: unknown,
): ExtractedCustomConnection["credential"] {
  if (!isRecord(rawCredential)) return null;
  if (
    rawCredential.mode === "reference"
    && typeof rawCredential.key === "string"
    && CUSTOM_CREDENTIAL_KEYS.has(rawCredential.key.trim())
    && typeof rawCredential.id === "string"
    && rawCredential.id.trim()
  ) {
    return {
      mode: "reference",
      secretKey: rawCredential.key.trim(),
      secretId: rawCredential.id.trim(),
      endpoint: typeof rawCredential.endpoint === "string" ? rawCredential.endpoint.trim() : "",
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

export function extractProfileCustomConnection(
  profile: Record<string, unknown> | null | undefined,
): ExtractedCustomConnection | null {
  if (!isRecord(profile)) return null;
  const cc = profile["custom-connection"];
  if (!isRecord(cc) || cc.excluded === true) return null;
  const rawSettings = isRecord(cc.settings) ? cc.settings : null;
  const extractedSettings: Partial<Record<(typeof CUSTOM_CONNECTION_FIELDS)[number], string>> = {};
  let hasAllSixFields = Boolean(rawSettings);
  if (rawSettings) {
    for (const field of CUSTOM_CONNECTION_FIELDS) {
      if (typeof rawSettings[field] === "string") {
        extractedSettings[field] = rawSettings[field] as string;
      } else {
        hasAllSixFields = false;
      }
    }
  }
  const customUrl = typeof extractedSettings.custom_url === "string" ? extractedSettings.custom_url.trim() : "";
  const customModel = typeof extractedSettings.custom_model === "string" ? extractedSettings.custom_model.trim() : "";
  const provider = isRecord(cc.provider) ? cc.provider : null;
  const credential = parseCustomCredentialBinding(cc.credential);
  return {
    snapshot: cc,
    settings: extractedSettings,
    hasAllSixFields,
    customUrl,
    customModel,
    provider,
    credential,
  };
}

function readSecretIdsForKey(rawState: unknown, secretKey: string): Array<{ id: string; active: boolean }> {
  if (!isRecord(rawState)) return [];
  const entries = rawState[secretKey];
  if (!Array.isArray(entries)) return [];
  const out: Array<{ id: string; active: boolean }> = [];
  for (const entry of entries) {
    if (!isRecord(entry) || typeof entry.id !== "string" || !entry.id.trim()) continue;
    out.push({ id: entry.id.trim(), active: Boolean(entry.active) });
  }
  return out;
}

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "ip6-localhost",
  "ip6-loopback",
  "metadata",
  "metadata.google.internal",
  "metadata.goog",
  "metadata.azure.internal",
  "instance-data",
  "instance-data.ec2.internal",
]);

const BLOCKED_HOSTNAME_SUFFIXES = [
  ".localhost",
  ".local",
  ".internal",
  ".localdomain",
];

export interface ConnectionProbeOptions {
  /** Test-only injection for custom fetch implementation (never exposed via MCP tool schema). */
  probeFetch?: typeof fetch;
  /** Test-only injection for DNS resolution (never exposed via MCP tool schema). */
  dnsLookup?: (hostname: string) => Promise<Array<{ address: string; family: number }>>;
  /** Test-only override for loopback stub servers (never exposed via MCP tool schema). */
  allowLoopbackForTest?: boolean;
  /** Probe hard timeout in milliseconds (clamped to <= DEFAULT_PROBE_TIMEOUT_MS). */
  probeTimeoutMs?: number;
  /** Nora state root holding vanilla-st-default-api.json for platformDefault tracking. */
  stateRoot?: string;
  /** SillyTavern userDataRoot for loading bound presets during Connection Profile switch. */
  userDataRoot?: string;
}

export async function resolveBoundOpenAiPresetPatch(
  rawPresetName: unknown,
  userDataRoot: string | undefined,
  envelope: Record<string, unknown>,
): Promise<{ presetName: string; patch: Record<string, unknown> } | null> {
  if (typeof rawPresetName !== "string") return null;
  const trimmed = rawPresetName.trim();
  if (!trimmed || trimmed === "<None>") return null;

  let safeName: string;
  try {
    safeName = assertSafeRelativeSegment(trimmed, "preset");
  } catch {
    return null;
  }

  let loadedPreset: Record<string, unknown> | null = null;
  let exists = false;

  if (userDataRoot) {
    try {
      const presetsDir = path.join(userDataRoot, "OpenAI Settings");
      const filePath = await resolveInsideRoot(presetsDir, `${safeName}.json`, { rejectSymlinkLeaf: true });
      const parsed = JSON.parse(await fs.readFile(filePath, "utf8"));
      if (isRecord(parsed)) {
        const { sanitized } = stripSensitiveFields(parsed);
        loadedPreset = isRecord(sanitized) ? sanitized : null;
        exists = true;
      }
    } catch {
      // Fallback to envelope below
    }
  }

  if (!exists) {
    const names = Array.isArray(envelope.openai_setting_names)
      ? asStringArray(envelope.openai_setting_names)
      : (isRecord(envelope.openai_setting_names) ? Object.keys(envelope.openai_setting_names) : []);
    if (names.includes(safeName)) {
      exists = true;
      if (isRecord(envelope.openai_setting_names) && Array.isArray(envelope.openai_settings)) {
        const idx = envelope.openai_setting_names[safeName];
        if (typeof idx === "number" && idx >= 0 && idx < envelope.openai_settings.length) {
          const rawEntry = envelope.openai_settings[idx];
          try {
            const parsed = typeof rawEntry === "string" ? JSON.parse(rawEntry) : rawEntry;
            if (isRecord(parsed)) {
              const { sanitized } = stripSensitiveFields(parsed);
              loadedPreset = isRecord(sanitized) ? sanitized : null;
            }
          } catch {
            // Ignore malformed envelope preset
          }
        }
      }
    }
  }

  if (!exists) return null;
  return {
    presetName: safeName,
    patch: buildOpenAiPresetOaiPatch(safeName, loadedPreset),
  };
}

function normalizeHost(rawHostname: string): string {
  let host = rawHostname.trim().toLowerCase();
  if (host.startsWith("[") && host.endsWith("]")) {
    host = host.slice(1, -1);
  }
  while (host.endsWith(".")) {
    host = host.slice(0, -1);
  }
  return host;
}

function isBlockedIpv4(ip: string): boolean {
  const parts = ip.split(".");
  if (parts.length !== 4) return true;
  const octets = parts.map((p) => Number(p));
  if (octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b, c] = octets;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8 (RFC1918)
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT & Alibaba metadata 100.100.100.200)
  if (a === 127) return true; // 127.0.0.0/8 (loopback)
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 (link-local & AWS/GCP/Azure metadata)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 (RFC1918)
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24
  if (a === 192 && b === 0 && c === 2) return true; // 192.0.2.0/24 TEST-NET-1
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 (RFC1918)
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 TEST-NET-3
  if (a >= 224) return true; // multicast & reserved (224.0.0.0/4, 240.0.0.0/4)
  return false;
}

function expandIpv6Groups(ip: string): number[] | null {
  const withoutZone = ip.split("%")[0].toLowerCase();
  // Handle IPv4-embedded suffix (e.g. ::ffff:169.254.169.254)
  let normalized = withoutZone;
  const lastColon = normalized.lastIndexOf(":");
  if (lastColon !== -1 && normalized.slice(lastColon + 1).includes(".")) {
    const v4 = normalized.slice(lastColon + 1);
    const octets = v4.split(".").map((p) => Number(p));
    if (octets.length !== 4 || octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    normalized = `${normalized.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const halves = normalized.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(":").filter(Boolean) : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":").filter(Boolean) : [];
  const missing = 8 - (left.length + right.length);
  if (halves.length === 1 && left.length !== 8) return null;
  if (halves.length === 2 && missing < 1) return null;

  const fullStrings = halves.length === 2
    ? [...left, ...Array<string>(missing).fill("0"), ...right]
    : left;
  if (fullStrings.length !== 8) return null;

  const groups: number[] = [];
  for (const part of fullStrings) {
    if (!/^[0-9a-f]{1,4}$/i.test(part)) return null;
    groups.push(Number.parseInt(part, 16));
  }
  return groups;
}

export function isBlockedIp(rawIp: string, allowLoopbackForTest = false): boolean {
  const ip = normalizeHost(rawIp);
  const family = net.isIP(ip);
  if (family === 4) {
    if (allowLoopbackForTest && ip === "127.0.0.1") return false;
    return isBlockedIpv4(ip);
  }
  if (family === 6) {
    const groups = expandIpv6Groups(ip);
    if (!groups) return true;
    const isLoopback = groups.slice(0, 7).every((g) => g === 0) && groups[7] === 1;
    if (allowLoopbackForTest && isLoopback) return false;
    // :: (unspecified) and ::1 (loopback)
    if (groups.every((g) => g === 0) || isLoopback) return true;
    // ::ffff:0:0/96 (IPv4-mapped IPv6)
    const isV4Mapped = groups[0] === 0 && groups[1] === 0 && groups[2] === 0 && groups[3] === 0 && groups[4] === 0 && groups[5] === 0xffff;
    // 64:ff9b::/96 (NAT64)
    const isNat64 = groups[0] === 0x0064 && groups[1] === 0xff9b && groups[2] === 0 && groups[3] === 0 && groups[4] === 0 && groups[5] === 0;
    if (isV4Mapped || isNat64) {
      const embeddedV4 = `${(groups[6] >> 8) & 0xff}.${groups[6] & 0xff}.${(groups[7] >> 8) & 0xff}.${groups[7] & 0xff}`;
      if (allowLoopbackForTest && embeddedV4 === "127.0.0.1") return false;
      return isBlockedIpv4(embeddedV4);
    }
    // fc00::/7 (Unique Local Address, including AWS IPv6 metadata fd00:ec2::254)
    if ((groups[0] & 0xfe00) === 0xfc00) return true;
    // fe80::/10 (Link-local)
    if ((groups[0] & 0xffc0) === 0xfe80) return true;
    // ff00::/8 (Multicast)
    if ((groups[0] & 0xff00) === 0xff00) return true;
    // fec0::/10 (Deprecated site-local)
    if ((groups[0] & 0xffc0) === 0xfec0) return true;
    return false;
  }
  return false;
}

export function validateSafeEndpointUrl(
  rawUrl: string,
  options?: Pick<ConnectionProbeOptions, "allowLoopbackForTest">,
): string {
  const trimmed = String(rawUrl || "").trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new NoraRequestError("Invalid endpoint URL.", "NORA_CONNECTION_URL_INVALID");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new NoraRequestError("Endpoint URL must use http or https.", "NORA_CONNECTION_URL_INVALID");
  }
  if (parsed.username || parsed.password) {
    throw new NoraRequestError("Endpoint URL must not contain embedded credentials.", "NORA_SENSITIVE_FIELD_DENIED");
  }

  const host = normalizeHost(parsed.hostname);
  if (!host) {
    throw new NoraRequestError("Endpoint URL is missing a valid hostname.", "NORA_CONNECTION_URL_INVALID");
  }

  const allowLoopback = options?.allowLoopbackForTest === true;
  if (!allowLoopback || (host !== "127.0.0.1" && host !== "::1")) {
    if (BLOCKED_HOSTNAMES.has(host) || BLOCKED_HOSTNAME_SUFFIXES.some((suffix) => host.endsWith(suffix))) {
      throw new NoraRequestError(
        "Endpoint URL points to a blocked local or internal metadata hostname.",
        "NORA_CONNECTION_URL_SSRF_BLOCKED",
      );
    }
    if (net.isIP(host) !== 0 && isBlockedIp(host, allowLoopback)) {
      throw new NoraRequestError(
        "Endpoint URL points to a blocked private, loopback, link-local, or cloud metadata IP address.",
        "NORA_CONNECTION_URL_SSRF_BLOCKED",
      );
    }
  }

  return trimmed;
}

export async function assertSafeProbeTarget(
  rawUrl: string,
  options?: ConnectionProbeOptions,
): Promise<{ parsed: URL; endpointHost: string }> {
  const safe = validateSafeEndpointUrl(rawUrl, options);
  const parsed = new URL(safe);
  const host = normalizeHost(parsed.hostname);
  const allowLoopback = options?.allowLoopbackForTest === true;

  if (net.isIP(host) === 0) {
    const lookup = options?.dnsLookup
      ? options.dnsLookup
      : (hostname: string) => dns.lookup(hostname, { all: true, verbatim: true });
    let records: Array<{ address: string; family: number }>;
    try {
      records = await lookup(host);
    } catch {
      // Let probe surface DNS resolution failure cleanly as network_error without leaking secrets
      return { parsed, endpointHost: host };
    }
    for (const rec of records) {
      if (isBlockedIp(rec.address, allowLoopback)) {
        throw new NoraRequestError(
          "Endpoint hostname resolved to a blocked private, loopback, link-local, or cloud metadata IP address.",
          "NORA_CONNECTION_URL_SSRF_BLOCKED",
        );
      }
    }
  }
  return { parsed, endpointHost: host };
}

function buildProbeRequest(
  sourceCfg: ChatCompletionSourceConfig,
  baseUrl: string,
  apiKey: string,
): { url: string; headers: Record<string, string> } {
  const trimmed = baseUrl.replace(/\/+$/, "");
  if (sourceCfg.probeStyle === "anthropic_models") {
    const url = trimmed.endsWith("/models") ? trimmed : `${trimmed}/models`;
    return {
      url,
      headers: {
        Accept: "application/json",
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
      },
    };
  }
  if (sourceCfg.probeStyle === "google_models") {
    const url = /\/v1(?:beta)?\/models$/i.test(trimmed)
      ? trimmed
      : (/\/v1(?:beta)?$/i.test(trimmed) ? `${trimmed}/models` : `${trimmed}/v1beta/models`);
    return {
      url,
      headers: {
        Accept: "application/json",
        "x-goog-api-key": apiKey,
      },
    };
  }
  let url: string;
  if (trimmed.endsWith("/models")) {
    url = trimmed;
  } else if (trimmed.endsWith("/chat/completions")) {
    url = `${trimmed.slice(0, -"/chat/completions".length)}/models`;
  } else {
    url = `${trimmed}/models`;
  }
  return {
    url,
    headers: {
      Accept: "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
  };
}

async function readBoundedResponseText(response: Response, maxBytes: number): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < maxBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.length === 0) continue;
      const remaining = maxBytes - total;
      const slice = value.length > remaining ? value.subarray(0, remaining) : value;
      chunks.push(slice);
      total += slice.length;
      if (total >= maxBytes) break;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return Buffer.concat(chunks.map((c) => Buffer.from(c.buffer, c.byteOffset, c.byteLength))).toString("utf8");
}

export interface ProbeOutcome {
  ok: boolean;
  probeStatus: ProbeStatus;
  httpStatus: number | null;
  probeMs: number;
  errorCode: string | null;
  message: string;
  cloudflareChallenge: boolean;
  availableModels: string[];
  modelCount: number;
  modelsTruncated: boolean;
}

export interface GenerateProbeOutcome {
  ok: boolean;
  status: GenerateProbeStatus;
  httpStatus: number | null;
  probeMs: number;
  model: string | null;
  cloudflareChallenge: boolean;
  upstreamMessage: string | null;
  message: string;
}

const CLOUDFLARE_BODY_RE = /just a moment\.\.\.|cf-browser-verification|challenge-platform|__cf_chl_|attention required!\s*\|\s*cloudflare|enable javascript and cookies to continue/i;
const QUOTA_EXHAUSTED_RE = /quota|insufficient_quota|今日|额度|配额|daily.*limit|limit.*exceeded|balance|余额|exhausted|billing|credit/i;
const UNSUPPORTED_PARAM_RE = /reasoning|thinking|effort|budget_tokens|unsupported.*param|not support|unknown.*field|invalid.*param|思考|推理档位|不支持/i;

function detectCloudflareChallenge(response: Response, bodyText: string): boolean {
  if (response.headers.get("cf-mitigated")) return true;
  if ((response.status === 403 || response.status === 503 || response.status === 429) && CLOUDFLARE_BODY_RE.test(bodyText)) {
    return true;
  }
  return false;
}

function extractModelIdsFromModelsBody(bodyText: string, apiKey: string): string[] {
  if (!bodyText || !bodyText.trim()) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(bodyText);
  } catch {
    return [];
  }
  const rawList: unknown[] = Array.isArray(parsed)
    ? parsed
    : (isRecord(parsed) && Array.isArray(parsed.data)
      ? parsed.data
      : (isRecord(parsed) && Array.isArray(parsed.models) ? parsed.models : []));
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of rawList) {
    let rawId = "";
    if (typeof item === "string") {
      rawId = item.trim();
    } else if (isRecord(item)) {
      if (typeof item.id === "string" && item.id.trim()) {
        rawId = item.id.trim();
      } else if (typeof item.name === "string" && item.name.trim()) {
        rawId = item.name.trim().replace(/^models\//i, "");
      }
    }
    if (!rawId) continue;
    const safeId = redactSecrets(rawId, apiKey ? [apiKey] : []);
    if (!seen.has(safeId)) {
      seen.add(safeId);
      out.push(safeId);
    }
  }
  return out;
}

function extractUpstreamErrorMessage(bodyText: string, apiKey: string): string | null {
  const trimmed = String(bodyText || "").trim();
  if (!trimmed) return null;
  let candidate = "";
  try {
    const parsed = JSON.parse(trimmed);
    if (isRecord(parsed)) {
      if (isRecord(parsed.error) && typeof parsed.error.message === "string" && parsed.error.message.trim()) {
        candidate = parsed.error.message.trim();
      } else if (typeof parsed.error === "string" && parsed.error.trim()) {
        candidate = parsed.error.trim();
      } else if (typeof parsed.message === "string" && parsed.message.trim()) {
        candidate = parsed.message.trim();
      } else if (typeof parsed.detail === "string" && parsed.detail.trim()) {
        candidate = parsed.detail.trim();
      }
    }
  } catch {
    // Non-JSON upstream error body (e.g. HTML or plain text)
    candidate = trimmed.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  }
  if (!candidate) return null;
  const bounded = candidate.length > 360 ? `${candidate.slice(0, 360)}…` : candidate;
  return redactSecrets(bounded, apiKey ? [apiKey] : []);
}

export async function probeChatCompletionEndpoint(
  sourceCfg: ChatCompletionSourceConfig,
  baseUrl: string,
  apiKey: string,
  options?: ConnectionProbeOptions,
): Promise<ProbeOutcome> {
  await assertSafeProbeTarget(baseUrl, options);

  const timeoutMs = Math.min(
    DEFAULT_PROBE_TIMEOUT_MS,
    Math.max(100, options?.probeTimeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS),
  );
  const probeFetch = options?.probeFetch ?? fetch;
  const { url, headers } = buildProbeRequest(sourceCfg, baseUrl, apiKey);

  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await probeFetch(url, {
      method: "GET",
      headers,
      redirect: "manual",
      signal: controller.signal,
    });
    const probeMs = Math.max(0, Date.now() - started);

    // Always drain bounded body so sockets close cleanly and memory stays capped
    const maxBytes = response.status >= 200 && response.status < 300
      ? MAX_MODELS_RESPONSE_BYTES
      : MAX_PROBE_RESPONSE_BYTES;
    const bodyText = await readBoundedResponseText(response, maxBytes).catch(() => "");
    const cloudflareChallenge = detectCloudflareChallenge(response, bodyText);

    if (response.status >= 200 && response.status < 300) {
      const allModels = extractModelIdsFromModelsBody(bodyText, apiKey);
      return {
        ok: true,
        probeStatus: "ok",
        httpStatus: response.status,
        probeMs,
        errorCode: null,
        message: "Connectivity probe succeeded.",
        cloudflareChallenge: false,
        availableModels: allModels.slice(0, MAX_AVAILABLE_MODELS),
        modelCount: allModels.length,
        modelsTruncated: allModels.length > MAX_AVAILABLE_MODELS,
      };
    }

    if (cloudflareChallenge) {
      return {
        ok: false,
        probeStatus: "cloudflare_challenge",
        httpStatus: response.status,
        probeMs,
        errorCode: "NORA_CONNECTION_CLOUDFLARE_CHALLENGE",
        message: redactSecrets(
          `Upstream endpoint is gated by a Cloudflare challenge (HTTP ${response.status}).`,
          [apiKey],
        ),
        cloudflareChallenge: true,
        availableModels: [],
        modelCount: 0,
        modelsTruncated: false,
      };
    }

    if (response.status === 401 || response.status === 403) {
      return {
        ok: false,
        probeStatus: "auth_error",
        httpStatus: response.status,
        probeMs,
        errorCode: "NORA_CONNECTION_PROBE_AUTH_FAILED",
        message: redactSecrets(
          `Connectivity probe rejected by upstream (HTTP ${response.status}): API key is invalid or lacks permission.`,
          [apiKey],
        ),
        cloudflareChallenge: false,
        availableModels: [],
        modelCount: 0,
        modelsTruncated: false,
      };
    }

    if (response.status >= 300 && response.status < 400) {
      return {
        ok: false,
        probeStatus: "network_error",
        httpStatus: response.status,
        probeMs,
        errorCode: "NORA_CONNECTION_PROBE_FAILED",
        message: `Connectivity probe blocked an upstream HTTP redirect (HTTP ${response.status}). Check the endpoint URL.`,
        cloudflareChallenge: false,
        availableModels: [],
        modelCount: 0,
        modelsTruncated: false,
      };
    }

    return {
      ok: false,
      probeStatus: "network_error",
      httpStatus: response.status,
      probeMs,
      errorCode: "NORA_CONNECTION_PROBE_FAILED",
      message: redactSecrets(
        `Connectivity probe failed with HTTP ${response.status}. Check the endpoint URL (for example, whether /v1 is required) or provider status.`,
        [apiKey],
      ),
      cloudflareChallenge: false,
      availableModels: [],
      modelCount: 0,
      modelsTruncated: false,
    };
  } catch (error) {
    const probeMs = Math.max(0, Date.now() - started);
    if (controller.signal.aborted) {
      return {
        ok: false,
        probeStatus: "timeout",
        httpStatus: null,
        probeMs,
        errorCode: "NORA_CONNECTION_PROBE_TIMEOUT",
        message: `Connectivity probe timed out after ${timeoutMs}ms without a response.`,
        cloudflareChallenge: false,
        availableModels: [],
        modelCount: 0,
        modelsTruncated: false,
      };
    }
    const rawMsg = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      probeStatus: "network_error",
      httpStatus: null,
      probeMs,
      errorCode: "NORA_CONNECTION_PROBE_FAILED",
      message: redactSecrets(`Connectivity probe failed to reach endpoint: ${rawMsg}`, [apiKey]),
      cloudflareChallenge: false,
      availableModels: [],
      modelCount: 0,
      modelsTruncated: false,
    };
  } finally {
    clearTimeout(timer);
  }
}

function buildGenerateProbeRequest(
  sourceCfg: ChatCompletionSourceConfig,
  baseUrl: string,
  apiKey: string,
  model: string,
): { url: string; headers: Record<string, string>; body: string } {
  const trimmed = baseUrl.replace(/\/+$/, "");
  if (sourceCfg.probeStyle === "anthropic_models") {
    let url: string;
    if (trimmed.endsWith("/messages")) {
      url = trimmed;
    } else if (trimmed.endsWith("/models")) {
      url = `${trimmed.slice(0, -"/models".length)}/messages`;
    } else {
      url = `${trimmed}/messages`;
    }
    return {
      url,
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model,
        messages: [{ role: "user", content: "ping" }],
        max_tokens: 4,
        stream: false,
      }),
    };
  }
  if (sourceCfg.probeStyle === "google_models") {
    const cleanModel = model.replace(/^models\//i, "");
    let base = trimmed;
    if (/\/v1(?:beta)?\/models$/i.test(base)) {
      base = base.replace(/\/models$/i, "");
    } else if (!/\/v1(?:beta)?$/i.test(base)) {
      base = `${base}/v1beta`;
    }
    return {
      url: `${base}/models/${encodeURIComponent(cleanModel)}:generateContent`,
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        "x-goog-api-key": apiKey,
      },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: "ping" }] }],
        generationConfig: { maxOutputTokens: 4 },
      }),
    };
  }

  let url: string;
  if (trimmed.endsWith("/chat/completions")) {
    url = trimmed;
  } else if (trimmed.endsWith("/models")) {
    url = `${trimmed.slice(0, -"/models".length)}/chat/completions`;
  } else {
    url = `${trimmed}/chat/completions`;
  }
  return {
    url,
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      messages: [{ role: "user", content: "ping" }],
      max_tokens: 4,
      stream: false,
    }),
  };
}

export async function probeChatCompletionGenerate(
  sourceCfg: ChatCompletionSourceConfig,
  baseUrl: string,
  apiKey: string,
  model: string | null,
  options?: ConnectionProbeOptions,
): Promise<GenerateProbeOutcome> {
  const cleanModel = typeof model === "string" ? model.trim() : "";
  if (!cleanModel) {
    return {
      ok: false,
      status: "model_missing",
      httpStatus: null,
      probeMs: 0,
      model: null,
      cloudflareChallenge: false,
      upstreamMessage: null,
      message: "No target model is configured for generation probe.",
    };
  }

  await assertSafeProbeTarget(baseUrl, options);

  const timeoutMs = Math.min(
    DEFAULT_GENERATE_PROBE_TIMEOUT_MS,
    Math.max(100, options?.probeTimeoutMs ?? DEFAULT_GENERATE_PROBE_TIMEOUT_MS),
  );
  const probeFetch = options?.probeFetch ?? fetch;
  const { url, headers, body } = buildGenerateProbeRequest(sourceCfg, baseUrl, apiKey, cleanModel);

  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await probeFetch(url, {
      method: "POST",
      headers,
      body,
      redirect: "manual",
      signal: controller.signal,
    });
    const probeMs = Math.max(0, Date.now() - started);
    const bodyText = await readBoundedResponseText(response, 64 * 1024).catch(() => "");
    const cloudflareChallenge = detectCloudflareChallenge(response, bodyText);
    const upstreamMessage = extractUpstreamErrorMessage(bodyText, apiKey);

    if (response.status >= 200 && response.status < 300) {
      return {
        ok: true,
        status: "ok",
        httpStatus: response.status,
        probeMs,
        model: cleanModel,
        cloudflareChallenge: false,
        upstreamMessage: null,
        message: `Generation probe succeeded in ${probeMs}ms (HTTP ${response.status}).`,
      };
    }

    if (cloudflareChallenge) {
      return {
        ok: false,
        status: "cloudflare_challenge",
        httpStatus: response.status,
        probeMs,
        model: cleanModel,
        cloudflareChallenge: true,
        upstreamMessage,
        message: redactSecrets(
          `Generation probe blocked by Cloudflare challenge (HTTP ${response.status}).`,
          [apiKey],
        ),
      };
    }

    if (response.status === 401 || response.status === 403) {
      return {
        ok: false,
        status: "auth_error",
        httpStatus: response.status,
        probeMs,
        model: cleanModel,
        cloudflareChallenge: false,
        upstreamMessage,
        message: redactSecrets(
          `Generation probe rejected by upstream (HTTP ${response.status}): API key invalid or lacks model access.`,
          [apiKey],
        ),
      };
    }

    if (response.status === 429) {
      const isQuota = Boolean(upstreamMessage && QUOTA_EXHAUSTED_RE.test(upstreamMessage));
      return {
        ok: false,
        status: isQuota ? "quota_exhausted" : "rate_limited",
        httpStatus: 429,
        probeMs,
        model: cleanModel,
        cloudflareChallenge: false,
        upstreamMessage,
        message: redactSecrets(
          isQuota
            ? `Generation probe failed (HTTP 429): quota/daily balance exhausted${upstreamMessage ? ` — ${upstreamMessage}` : ""}.`
            : `Generation probe rate-limited (HTTP 429)${upstreamMessage ? ` — ${upstreamMessage}` : ""}.`,
          [apiKey],
        ),
      };
    }

    if (response.status === 400 || response.status === 422) {
      const isUnsupported = Boolean(upstreamMessage && UNSUPPORTED_PARAM_RE.test(upstreamMessage));
      return {
        ok: false,
        status: isUnsupported ? "unsupported_parameter" : "bad_request",
        httpStatus: response.status,
        probeMs,
        model: cleanModel,
        cloudflareChallenge: false,
        upstreamMessage,
        message: redactSecrets(
          isUnsupported
            ? `Generation probe rejected (HTTP ${response.status}): unsupported parameter or thinking/reasoning effort${upstreamMessage ? ` — ${upstreamMessage}` : ""}.`
            : `Generation probe bad request (HTTP ${response.status})${upstreamMessage ? ` — ${upstreamMessage}` : ""}.`,
          [apiKey],
        ),
      };
    }

    return {
      ok: false,
      status: "network_error",
      httpStatus: response.status,
      probeMs,
      model: cleanModel,
      cloudflareChallenge: false,
      upstreamMessage,
      message: redactSecrets(
        `Generation probe failed with HTTP ${response.status}${upstreamMessage ? ` — ${upstreamMessage}` : ""}.`,
        [apiKey],
      ),
    };
  } catch (error) {
    const probeMs = Math.max(0, Date.now() - started);
    if (controller.signal.aborted) {
      return {
        ok: false,
        status: "timeout",
        httpStatus: null,
        probeMs,
        model: cleanModel,
        cloudflareChallenge: false,
        upstreamMessage: null,
        message: `Generation probe timed out after ${timeoutMs}ms (upstream queueing or unreachable).`,
      };
    }
    const rawMsg = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      status: "network_error",
      httpStatus: null,
      probeMs,
      model: cleanModel,
      cloudflareChallenge: false,
      upstreamMessage: redactSecrets(rawMsg, [apiKey]),
      message: redactSecrets(`Generation probe failed to reach endpoint: ${rawMsg}`, [apiKey]),
    };
  } finally {
    clearTimeout(timer);
  }
}

export function getSourceConfig(rawSource: string): ChatCompletionSourceConfig {
  const normalized = String(rawSource || "").trim().toLowerCase();
  const cfg = CHAT_COMPLETION_SOURCE_CONFIG[normalized];
  if (!cfg) {
    throw new NoraRequestError(
      `Unsupported Chat Completion source '${redactSecrets(normalized)}'. Only Chat Completion APIs and OpenAI-compatible custom relays are supported.`,
      "NORA_CONNECTION_SOURCE_UNSUPPORTED",
    );
  }
  return cfg;
}

interface SanitizedSecretMetadata {
  source: string;
  secretKey: string;
  id: string;
  label: string;
  active: boolean;
}

function parseSanitizedSecretState(rawState: unknown, sourceFilter?: string): SanitizedSecretMetadata[] {
  if (!isRecord(rawState)) return [];
  const filterNorm = sourceFilter ? sourceFilter.trim().toLowerCase() : null;
  const items: SanitizedSecretMetadata[] = [];

  for (const [secretKey, entries] of Object.entries(rawState)) {
    const source = SECRET_KEY_TO_SOURCE.get(secretKey);
    if (!source) continue; // Strictly ignore non-text-chat secrets (TTS, image, translation, etc.)
    if (filterNorm && source !== filterNorm) continue;
    if (!Array.isArray(entries)) continue;

    for (const entry of entries) {
      if (!isRecord(entry) || typeof entry.id !== "string" || !entry.id) continue;
      // CRITICAL (OWASP LLM02): NEVER read or emit entry.value even if ST allowKeysExposure is true.
      items.push({
        source,
        secretKey,
        id: entry.id,
        label: typeof entry.label === "string" ? redactSecrets(entry.label) : "",
        active: Boolean(entry.active),
      });
    }
  }
  return items;
}

function emptyPlatformDefaultStatus(): PlatformDefaultStatus {
  return {
    active: false,
    seeded: false,
    userOverridden: false,
    provider: null,
    model: null,
    profileName: null,
    billingScope: null,
    billingNotice: null,
  };
}

export async function readPlatformDefaultStatus(
  stateRoot: string | undefined,
  context: PlatformDefaultContext,
): Promise<PlatformDefaultStatus> {
  if (!stateRoot || !stateRoot.trim()) {
    return emptyPlatformDefaultStatus();
  }
  const statePath = path.join(stateRoot, VANILLA_ST_DEFAULT_API_FILE);
  let rawState: unknown;
  try {
    rawState = JSON.parse(await fs.readFile(statePath, "utf8"));
  } catch {
    return emptyPlatformDefaultStatus();
  }
  if (!isRecord(rawState)) {
    return emptyPlatformDefaultStatus();
  }

  const seeded = rawState.seededBy === PLATFORM_DEFAULT_SEEDED_BY;
  const userOverridden = rawState.userOverridden === true;
  const provider = typeof rawState.provider === "string" && rawState.provider.trim()
    ? rawState.provider.trim()
    : null;
  const model = typeof rawState.model === "string" && rawState.model.trim()
    ? rawState.model.trim()
    : null;
  const profileName = typeof rawState.profileName === "string" && rawState.profileName.trim()
    ? redactSecrets(rawState.profileName.trim())
    : null;
  const apiUrl = typeof rawState.apiUrl === "string" && rawState.apiUrl.trim()
    ? rawState.apiUrl.trim()
    : null;
  const seededProfileId = typeof rawState.seededProfileId === "string" && rawState.seededProfileId.trim()
    ? rawState.seededProfileId.trim()
    : null;
  const seededSecretId = typeof rawState.seededSecretId === "string" && rawState.seededSecretId.trim()
    ? rawState.seededSecretId.trim()
    : null;

  let active = seeded && !userOverridden;
  if (active) {
    if (context.mainApi !== "openai" || context.chatCompletionSource !== "custom") {
      active = false;
    }
    if (active && apiUrl && context.customUrl !== apiUrl) {
      active = false;
    }
    if (active && model && context.activeModel !== model) {
      active = false;
    }
    if (active && seededProfileId) {
      if (context.activeConnectionProfile !== seededProfileId) {
        active = false;
      } else if (Array.isArray(context.profiles) && !context.profiles.some((p) => String(p.id || "") === seededProfileId)) {
        active = false;
      }
    }
    if (active && seededSecretId && Array.isArray(context.customSecrets)) {
      if (!context.customSecrets.some((s) => s.id === seededSecretId && s.active)) {
        active = false;
      }
    }
  }

  return {
    active,
    seeded,
    userOverridden,
    provider: seeded ? provider : null,
    model: seeded ? model : null,
    profileName: seeded ? profileName : null,
    billingScope: active ? PLATFORM_DEFAULT_BILLING_SCOPE : null,
    billingNotice: active ? PLATFORM_DEFAULT_BILLING_NOTICE : null,
  };
}

export async function markPlatformDefaultOverridden(
  stateRoot: string | undefined,
  reason: string,
): Promise<void> {
  if (!stateRoot || !stateRoot.trim()) return;
  try {
    const dirStat = await fs.stat(stateRoot).catch(() => null);
    if (!dirStat || !dirStat.isDirectory()) return;

    const statePath = path.join(stateRoot, VANILLA_ST_DEFAULT_API_FILE);
    let existing: Record<string, unknown> = {};
    try {
      const parsed = JSON.parse(await fs.readFile(statePath, "utf8"));
      if (isRecord(parsed)) existing = parsed;
    } catch {
      // start fresh when marker file does not exist or is invalid
    }

    const nextState: Record<string, unknown> = {
      ...existing,
      schema: VANILLA_ST_DEFAULT_API_SCHEMA,
      seededBy: existing.seededBy ?? null,
      provider: existing.provider ?? null,
      userOverridden: true,
      overriddenReason: reason,
      updatedAt: new Date().toISOString(),
    };

    const tmpPath = path.join(
      stateRoot,
      `.${VANILLA_ST_DEFAULT_API_FILE}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`,
    );
    try {
      await fs.writeFile(tmpPath, `${JSON.stringify(nextState, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
      if (process.platform !== "win32") {
        await fs.chmod(tmpPath, 0o600).catch(() => {});
      }
      await fs.rename(tmpPath, statePath);
    } catch {
      await fs.unlink(tmpPath).catch(() => {});
    }
  } catch {
    // best-effort marker persistence must never fail a verified ST connection write
  }
}

export async function listConnectionSecrets(
  http: HttpSubset,
  request?: { source?: string },
  options?: { stateRoot?: string },
): Promise<Record<string, unknown>> {
  if (request?.source !== undefined) {
    getSourceConfig(request.source);
  }
  const [rawSecretState, { settings }] = await Promise.all([
    http.post("/api/secrets/read", {}),
    readStSettings(http),
  ]);

  const allSecrets = parseSanitizedSecretState(rawSecretState);
  const secrets = request?.source ? parseSanitizedSecretState(rawSecretState, request.source) : allSecrets;
  const secretLabelById = new Map<string, string>(allSecrets.map((s) => [s.id, s.label]));

  const oai = isRecord(settings.oai_settings) ? settings.oai_settings : {};
  const extSettings = isRecord(settings.extension_settings) ? settings.extension_settings : {};
  const connMgr = isRecord(extSettings.connectionManager) ? extSettings.connectionManager : {};
  const activeConnectionProfile = typeof connMgr.selectedProfile === "string" && connMgr.selectedProfile
    ? connMgr.selectedProfile
    : null;
  const rawProfiles = Array.isArray(connMgr.profiles) ? connMgr.profiles.filter(isRecord) : [];
  const filterNorm = request?.source ? request.source.trim().toLowerCase() : null;

  const mainApi = typeof settings.main_api === "string" ? settings.main_api : "openai";
  const chatCompletionSource = typeof oai.chat_completion_source === "string" ? oai.chat_completion_source : "openai";
  const sourceCfg = CHAT_COMPLETION_SOURCE_CONFIG[chatCompletionSource];
  const activeModel = sourceCfg && typeof oai[sourceCfg.modelKey] === "string" ? String(oai[sourceCfg.modelKey]) : null;
  const rawCustomUrl = typeof oai.custom_url === "string" ? oai.custom_url : null;
  const platformDefault = await readPlatformDefaultStatus(options?.stateRoot, {
    mainApi,
    chatCompletionSource,
    customUrl: rawCustomUrl,
    activeModel,
    activeConnectionProfile,
    profiles: rawProfiles,
    customSecrets: allSecrets.filter((s) => s.source === "custom"),
  });

  const connectionProfiles = rawProfiles
    .filter((p) => !filterNorm || String(p.api || "").trim().toLowerCase() === filterNorm)
    .map((p) => {
      const id = typeof p.id === "string" ? p.id : "";
      const cc = extractProfileCustomConnection(p);
      const secretId = (typeof p["secret-id"] === "string" && p["secret-id"].trim())
        ? p["secret-id"].trim()
        : (cc?.credential?.secretId ?? null);
      const rawApiUrl = (typeof p["api-url"] === "string" && p["api-url"].trim())
        ? p["api-url"]
        : (cc?.customUrl ?? "");
      const model = (typeof p.model === "string" && p.model.trim())
        ? p.model
        : (cc?.customModel ?? "");
      return {
        id,
        name: typeof p.name === "string" ? redactSecrets(p.name) : "",
        mode: typeof p.mode === "string" ? p.mode : "",
        api: typeof p.api === "string" ? p.api : "",
        model,
        preset: typeof p.preset === "string" ? p.preset : "",
        apiUrl: rawApiUrl ? redactSecrets(rawApiUrl) : null,
        isActive: Boolean(id && activeConnectionProfile === id),
        hasSecretHandle: Boolean(secretId),
        secretLabel: secretId ? (secretLabelById.get(secretId) ?? null) : null,
      };
    });

  return {
    ok: true,
    readOnly: true,
    secretsExcluded: true,
    count: secrets.length,
    secrets,
    activeConnectionProfile,
    connectionProfiles,
    platformDefault,
  };
}

function ensurePowerUserAutoConnectDefault(nextSettings: Record<string, unknown>): void {
  const nextPowerUser: Record<string, unknown> = isRecord(nextSettings.power_user)
    ? { ...nextSettings.power_user }
    : {};
  if (nextPowerUser.auto_connect === undefined) {
    nextPowerUser.auto_connect = true;
  }
  nextSettings.power_user = nextPowerUser;
}

const PETALS_CARRIER_PRESET_NAME = "AP · Petals Preset";
const PETALS_TOOL_PROFILES = new Set([
  "deepseek-tool",
  "claude-5-5-plus",
  "gemini",
  "gemini-aistudio",
  "gemini-other",
  "other-tool",
]);
const CLAUDE_LEGACY_RE =
  /claude-3|claude-(?:opus|sonnet|haiku)-4(?:[.-][0-5](?:$|[^0-9])|-20\d{6}|$)|claude-4(?:[.-][0-5](?:$|[^0-9])|$|[-_](?![6-9](?:$|[^0-9])|[1-9]\d(?:$|[^0-9])))/;
const CLAUDE_5_5_PLUS_RE =
  /claude-(?:fable(?:$|[-_.])|(?:(?:opus|sonnet|haiku)[-_.])?(?:5[.-][5-9]|[6-9](?:$|[-_.])))/;

function classifyClaudePetalsProfile(lowerModel: string): string {
  if (CLAUDE_LEGACY_RE.test(lowerModel)) {
    return "deepseek-claude-legacy";
  }
  if (CLAUDE_5_5_PLUS_RE.test(lowerModel)) {
    return "claude-5-5-plus";
  }
  return "claude-4-6-5";
}

function resolvePetalsRecommendedProfileId(source: string, model: string): string {
  if (source === "deepseek") return "deepseek-prefill";
  if (source === "makersuite") return "gemini-aistudio";
  if (source === "vertexai") return "gemini";
  if (source === "claude") return classifyClaudePetalsProfile(model);
  if (model.includes("gemini")) return "gemini-other";
  if (model.includes("claude")) return classifyClaudePetalsProfile(model);
  if (model.includes("deepseek")) return "deepseek-tool";
  return "other-tool";
}

export interface PetalsAlignmentResult {
  aligned: boolean;
  targetId: string | null;
  prevRefId: string | null;
}

/**
 * Pure helper: aligns `extension_settings.advancedPreset.presets.petals.active`
 * to the recommended profile matching `{ source, model }` when `AP · Petals Preset`
 * is active and the user has not locked `active.ref.kind === "saved"`.
 */
export function alignPetalsPresetForConnection(
  nextSettings: Record<string, unknown>,
  target: { source?: string | null; model?: string | null },
): PetalsAlignmentResult {
  const oai = isRecord(nextSettings.oai_settings) ? nextSettings.oai_settings : null;
  if (!oai || oai.preset_settings_openai !== PETALS_CARRIER_PRESET_NAME) {
    return { aligned: false, targetId: null, prevRefId: null };
  }

  const extSettings = isRecord(nextSettings.extension_settings) ? nextSettings.extension_settings : null;
  const ap = extSettings && isRecord(extSettings.advancedPreset) ? extSettings.advancedPreset : null;
  const presets = ap && isRecord(ap.presets) ? ap.presets : null;
  const petals = presets && isRecord(presets.petals) ? presets.petals : null;
  const active = petals && isRecord(petals.active) ? petals.active : null;
  if (!extSettings || !ap || !presets || !petals || !active) {
    return { aligned: false, targetId: null, prevRefId: null };
  }

  const existingRef = isRecord(active.ref) ? active.ref : null;
  if (existingRef && existingRef.kind !== undefined && existingRef.kind !== "recommended") {
    return { aligned: false, targetId: null, prevRefId: null };
  }

  const normSource = String(target.source || "").trim().toLowerCase();
  const normModel = String(target.model || "").trim().toLowerCase();
  if (!normSource && !normModel) {
    return { aligned: false, targetId: null, prevRefId: null };
  }

  const prevRefId = existingRef && typeof existingRef.id === "string" ? existingRef.id : null;
  const targetId = resolvePetalsRecommendedProfileId(normSource, normModel);

  const nextDiff: Record<string, unknown> = isRecord(active.diff) ? { ...active.diff } : {};
  const hasExistingConn = isRecord(nextDiff.connection);
  const nextConn: Record<string, unknown> = hasExistingConn
    ? { ...(nextDiff.connection as Record<string, unknown>) }
    : {};

  if (prevRefId !== targetId && "sendThoughtSignature" in nextConn) {
    delete nextConn.sendThoughtSignature;
  }
  if (normSource === "custom" && PETALS_TOOL_PROFILES.has(targetId)) {
    nextConn.assumeToolSupport = true;
  }

  if (Object.keys(nextConn).length > 0) {
    nextDiff.connection = nextConn;
  } else if (hasExistingConn) {
    delete nextDiff.connection;
  }

  const nextActive: Record<string, unknown> = {
    ...active,
    ref: { kind: "recommended", id: targetId },
    diff: nextDiff,
  };

  nextSettings.extension_settings = {
    ...extSettings,
    advancedPreset: {
      ...ap,
      presets: {
        ...presets,
        petals: {
          ...petals,
          active: nextActive,
        },
      },
    },
  };

  return { aligned: true, targetId, prevRefId };
}

/**
 * Pure helper: when `AP · Petals Preset` is active and a card explicitly defines its own
 * declarative `<StatusData>` status bar, immutably sets Petals' `active.diff.modules["status-bar"]`
 * to `false` (preserving `active.ref` and all other diff fields) to prevent duplicate status bars.
 */
export function mutePetalsStatusBarIfActive(
  nextSettings: Record<string, unknown>,
): boolean {
  const oai = isRecord(nextSettings.oai_settings) ? nextSettings.oai_settings : null;
  if (!oai || oai.preset_settings_openai !== PETALS_CARRIER_PRESET_NAME) {
    return false;
  }

  const extSettings = isRecord(nextSettings.extension_settings) ? nextSettings.extension_settings : null;
  const ap = extSettings && isRecord(extSettings.advancedPreset) ? extSettings.advancedPreset : null;
  const presets = ap && isRecord(ap.presets) ? ap.presets : null;
  const petals = presets && isRecord(presets.petals) ? presets.petals : null;
  const active = petals && isRecord(petals.active) ? petals.active : null;
  if (!extSettings || !ap || !presets || !petals || !active) {
    return false;
  }

  const existingDiff = isRecord(active.diff) ? active.diff : null;
  const existingModules = existingDiff && isRecord(existingDiff.modules) ? existingDiff.modules : null;
  if (existingModules && existingModules["status-bar"] === false) {
    return false;
  }

  const nextModules: Record<string, unknown> = {
    ...(existingModules ?? {}),
    "status-bar": false,
  };
  const nextDiff: Record<string, unknown> = {
    ...(existingDiff ?? {}),
    modules: nextModules,
  };
  const nextActive: Record<string, unknown> = {
    ...active,
    diff: nextDiff,
  };

  nextSettings.extension_settings = {
    ...extSettings,
    advancedPreset: {
      ...ap,
      presets: {
        ...presets,
        petals: {
          ...petals,
          active: nextActive,
        },
      },
    },
  };
  return true;
}

export async function configureConnection(
  http: HttpSubset,
  request: {
    source: string;
    apiKey: string;
    model: string;
    customUrl?: string;
    profileName?: string;
    secretLabel?: string;
    preset?: string;
    forceSave?: boolean;
    confirm?: boolean;
  },
  options?: ConnectionProbeOptions,
): Promise<Record<string, unknown>> {
  assertConfirmed(request.confirm);

  const sourceCfg = getSourceConfig(request.source);
  const model = String(request.model || "").trim();
  if (!model) {
    throw new NoraRequestError("A non-empty model name is required.", "NORA_CONNECTION_MODEL_REQUIRED");
  }
  const apiKey = String(request.apiKey || "").trim();
  if (!apiKey) {
    throw new NoraRequestError("A non-empty API key is required.", "NORA_CONNECTION_KEY_REQUIRED");
  }

  const rawCustomUrl = request.customUrl !== undefined ? String(request.customUrl).trim() : "";
  if (sourceCfg.source === "custom" && !rawCustomUrl) {
    throw new NoraRequestError("customUrl is required when source is 'custom'.", "NORA_CONNECTION_URL_REQUIRED");
  }
  if (rawCustomUrl && sourceCfg.source !== "custom" && !sourceCfg.supportsReverseProxy) {
    throw new NoraRequestError(
      `Provider '${sourceCfg.source}' does not support a custom reverse proxy URL in SillyTavern. Omit customUrl to use the official endpoint, or use source='custom' for an OpenAI-compatible relay.`,
      "NORA_CONNECTION_URL_UNSUPPORTED_FOR_SOURCE",
    );
  }

  let normalizedCustomUrl: string | null = null;
  if (rawCustomUrl) {
    normalizedCustomUrl = validateSafeEndpointUrl(rawCustomUrl, options);
  }

  const probeBaseUrl = normalizedCustomUrl || sourceCfg.defaultBaseUrl;
  if (!probeBaseUrl) {
    throw new NoraRequestError("Unable to resolve endpoint URL for connectivity probe.", "NORA_CONNECTION_URL_REQUIRED");
  }
  const endpointHost = normalizeHost(new URL(probeBaseUrl).hostname);

  const profileName = (request.profileName !== undefined ? String(request.profileName).trim() : "")
    || `${sourceCfg.source} - ${model}`;
  if (!profileName || profileName === "<None>") {
    throw new NoraRequestError("Invalid Connection Profile name.", "NORA_CONNECTION_PROFILE_INVALID");
  }
  const secretLabel = (request.secretLabel !== undefined ? String(request.secretLabel).trim() : "") || profileName;

  // Step 1: 8-second read-only connectivity probe BEFORE any write (unless forceSave: true)
  let probeStatus: ProbeStatus = "skipped";
  let probeMs = 0;
  let httpStatus: number | null = null;

  if (request.forceSave !== true) {
    const probe = await probeChatCompletionEndpoint(sourceCfg, probeBaseUrl, apiKey, options);
    probeStatus = probe.probeStatus;
    probeMs = probe.probeMs;
    httpStatus = probe.httpStatus;
    if (!probe.ok) {
      return deepRedact(
        {
          ok: false,
          code: probe.errorCode || "NORA_CONNECTION_PROBE_FAILED",
          saved: false,
          verified: false,
          reloadRequired: false,
          secretsExcluded: true,
          source: sourceCfg.source,
          endpointHost,
          model,
          profileName,
          profileAction: null,
          probeStatus,
          httpStatus,
          probeMs,
          message: probe.message,
        },
        [apiKey],
      );
    }
  }

  // Step 2: Snapshot prior active secret ID so mid-write settings failure can roll back cleanly
  let priorActiveSecretId: string | null = null;
  try {
    const preSecrets = parseSanitizedSecretState(await http.post("/api/secrets/read", {}), sourceCfg.source);
    const activePrior = preSecrets.find((s) => s.active);
    priorActiveSecretId = activePrior ? activePrior.id : null;
  } catch {
    priorActiveSecretId = null;
  }

  // Step 3: Write-only secret storage via official ST /api/secrets/write
  let newSecretId = "";
  try {
    const writeResp = await http.post("/api/secrets/write", {
      key: sourceCfg.secretKey,
      value: apiKey,
      label: secretLabel,
    });
    if (!isRecord(writeResp) || typeof writeResp.id !== "string" || !writeResp.id.trim()) {
      throw new NoraRequestError("SillyTavern did not return a secret handle ID.", "NORA_SECRET_WRITE_FAILED");
    }
    newSecretId = writeResp.id.trim();
  } catch (error) {
    if (error instanceof NoraRequestError) {
      throw new NoraRequestError(redactSecrets(error.message, [apiKey]), error.code, error.status, error.outcome);
    }
    const msg = error instanceof Error ? error.message : String(error);
    throw new NoraRequestError(redactSecrets(`Failed to write API key secret: ${msg}`, [apiKey]), "NORA_SECRET_WRITE_FAILED");
  }

  // Step 4: Sync runtime connection settings + Connection Profile (create or update) via /api/settings/save
  let profileAction: "create" | "update" = "create";
  let profileId = "";
  try {
    const { settings } = await readStSettings(http);
    const nextSettings: Record<string, unknown> = { ...settings };
    const nextOai: Record<string, unknown> = isRecord(settings.oai_settings) ? { ...settings.oai_settings } : {};

    nextSettings.main_api = "openai";
    ensurePowerUserAutoConnectDefault(nextSettings);
    nextOai.chat_completion_source = sourceCfg.source;
    nextOai[sourceCfg.modelKey] = model;
    if (sourceCfg.source === "custom" && normalizedCustomUrl) {
      nextOai.custom_url = normalizedCustomUrl;
      clearActiveCustomProviderState(nextOai);
    } else if (sourceCfg.supportsReverseProxy) {
      nextOai.reverse_proxy = normalizedCustomUrl || "";
    }
    nextSettings.oai_settings = nextOai;

    const extSettings: Record<string, unknown> = isRecord(settings.extension_settings)
      ? { ...settings.extension_settings }
      : {};
    const connMgr: Record<string, unknown> = isRecord(extSettings.connectionManager)
      ? { ...extSettings.connectionManager }
      : {};
    const existingProfiles = Array.isArray(connMgr.profiles)
      ? connMgr.profiles.filter(isRecord).map((p) => ({ ...p }))
      : [];

    const existingIdx = existingProfiles.findIndex((p) => String(p.name || "") === profileName);
    const explicitPreset = typeof request.preset === "string" ? request.preset.trim() : undefined;

    if (existingIdx !== -1) {
      profileAction = "update";
      const prev = existingProfiles[existingIdx];
      profileId = typeof prev.id === "string" && prev.id ? prev.id : crypto.randomUUID();
      const updatedProfile: Record<string, unknown> = {
        ...prev,
        id: profileId,
        name: profileName,
        mode: "cc",
        api: sourceCfg.source,
        model,
        "secret-id": newSecretId,
      };
      if (normalizedCustomUrl) {
        updatedProfile["api-url"] = normalizedCustomUrl;
      } else {
        delete updatedProfile["api-url"];
      }
      if (explicitPreset !== undefined) {
        updatedProfile.preset = explicitPreset;
      }
      clearStaleProfileCustomConnection(updatedProfile);
      existingProfiles[existingIdx] = updatedProfile;
    } else {
      profileAction = "create";
      profileId = crypto.randomUUID();
      const newProfile: Record<string, unknown> = {
        id: profileId,
        name: profileName,
        mode: "cc",
        api: sourceCfg.source,
        model,
        preset: explicitPreset ?? "",
        "secret-id": newSecretId,
        exclude: [],
      };
      if (normalizedCustomUrl) {
        newProfile["api-url"] = normalizedCustomUrl;
      }
      existingProfiles.push(newProfile);
    }

    connMgr.profiles = existingProfiles;
    connMgr.selectedProfile = profileId;
    extSettings.connectionManager = connMgr;
    nextSettings.extension_settings = extSettings;
    alignPetalsPresetForConnection(nextSettings, { source: sourceCfg.source, model });

    await saveStSettings(http, nextSettings);
  } catch (error) {
    // Mid-write rollback: remove newly written secret and restore prior active secret
    await http.post("/api/secrets/delete", { key: sourceCfg.secretKey, id: newSecretId }, { acceptTextOk: true }).catch(() => {});
    if (priorActiveSecretId) {
      await http.post("/api/secrets/rotate", { key: sourceCfg.secretKey, id: priorActiveSecretId }, { acceptTextOk: true }).catch(() => {});
    }
    if (error instanceof NoraRequestError) {
      throw new NoraRequestError(redactSecrets(error.message, [apiKey]), error.code, error.status, error.outcome);
    }
    const msg = error instanceof Error ? error.message : String(error);
    throw new NoraRequestError(
      redactSecrets(`Failed to save SillyTavern connection settings (secret write rolled back): ${msg}`, [apiKey]),
      "NORA_SETTINGS_SAVE_FAILED",
    );
  }

  // Step 5: Readback verification of both settings and secret metadata
  const [{ settings: afterSettings }, afterSecretRaw] = await Promise.all([
    readStSettings(http),
    http.post("/api/secrets/read", {}),
  ]);
  const afterOai = isRecord(afterSettings.oai_settings) ? afterSettings.oai_settings : {};
  const afterExt = isRecord(afterSettings.extension_settings) ? afterSettings.extension_settings : {};
  const afterConnMgr = isRecord(afterExt.connectionManager) ? afterExt.connectionManager : {};
  const afterProfiles = Array.isArray(afterConnMgr.profiles) ? afterConnMgr.profiles.filter(isRecord) : [];
  const verifiedProfile = afterProfiles.find((p) => String(p.id || "") === profileId);

  const urlReadbackOk = sourceCfg.source === "custom"
    ? afterOai.custom_url === normalizedCustomUrl
    : (sourceCfg.supportsReverseProxy
      ? String(afterOai.reverse_proxy ?? "") === (normalizedCustomUrl || "")
      : true);

  if (
    afterSettings.main_api !== "openai"
    || afterOai.chat_completion_source !== sourceCfg.source
    || afterOai[sourceCfg.modelKey] !== model
    || !urlReadbackOk
    || afterConnMgr.selectedProfile !== profileId
    || !verifiedProfile
  ) {
    throw new NoraRequestError(
      "Connection configuration failed readback verification.",
      "NORA_SETTINGS_VERIFY_FAILED",
    );
  }

  const afterSecrets = parseSanitizedSecretState(afterSecretRaw, sourceCfg.source);
  const verifiedSecret = afterSecrets.find((s) => s.id === newSecretId && s.active);
  if (!verifiedSecret) {
    throw new NoraRequestError(
      "Written API key handle could not be verified as active on readback.",
      "NORA_SECRET_VERIFY_FAILED",
    );
  }

  await markPlatformDefaultOverridden(options?.stateRoot, "mcp_connection_configure");
  const ledgerModelHint = await readLedgerFollowMainHint(options?.stateRoot, profileName);

  return deepRedact(
    {
      ok: true,
      saved: true,
      verified: true,
      reloadRequired: true,
      secretsExcluded: true,
      source: sourceCfg.source,
      endpointHost,
      model,
      profileId,
      profileName,
      profileAction,
      secretId: newSecretId,
      secretLabel,
      probeStatus,
      httpStatus,
      probeMs,
      ...(ledgerModelHint ? { ledgerModelHint } : {}),
    },
    [apiKey],
  );
}

export async function manageConnectionProfile(
  http: HttpSubset,
  request: {
    action: "switch" | "delete" | "upsert";
    profileName?: string;
    profileId?: string;
    source?: string;
    customUrl?: string;
    model?: string;
    preset?: string;
    secretId?: string;
    secretLabel?: string;
    activate?: boolean;
    deleteSecret?: boolean;
    confirm?: boolean;
  },
  options?: ConnectionProbeOptions,
): Promise<Record<string, unknown>> {
  assertConfirmed(request.confirm);

  if (request.action === "upsert") {
    const { envelope, settings } = await readStSettings(http);
    const nextSettings: Record<string, unknown> = structuredClone(settings);
    const nextOai: Record<string, unknown> = isRecord(nextSettings.oai_settings) ? { ...nextSettings.oai_settings } : {};
    const extSettings: Record<string, unknown> = isRecord(nextSettings.extension_settings)
      ? { ...nextSettings.extension_settings }
      : {};
    const connMgr: Record<string, unknown> = isRecord(extSettings.connectionManager)
      ? { ...extSettings.connectionManager }
      : {};
    const profiles = Array.isArray(connMgr.profiles)
      ? connMgr.profiles.filter(isRecord).map((p) => ({ ...p }))
      : [];

    const wantId = request.profileId?.trim() || "";
    const wantName = request.profileName?.trim() || "";

    let existingIdx = -1;
    if (wantId) {
      existingIdx = profiles.findIndex((p) => String(p.id || "") === wantId);
      if (existingIdx === -1) {
        throw new NoraRequestError("Requested Connection Profile was not found.", "NORA_CONNECTION_PROFILE_NOT_FOUND");
      }
    } else if (wantName) {
      const nameMatches = profiles
        .map((p, idx) => ({ p, idx }))
        .filter(({ p }) => String(p.name || "") === wantName);
      if (nameMatches.length > 1) {
        throw new NoraRequestError(
          "Multiple Connection Profiles match that name; specify profileId instead.",
          "NORA_CONNECTION_PROFILE_AMBIGUOUS",
          null,
          "rejected",
          {
            candidates: nameMatches.map(({ p }) => ({
              id: typeof p.id === "string" ? p.id : "",
              name: typeof p.name === "string" ? redactSecrets(p.name) : "",
              api: typeof p.api === "string" ? p.api : "",
              model: typeof p.model === "string" ? p.model : "",
            })),
          },
        );
      }
      if (nameMatches.length === 1) {
        existingIdx = nameMatches[0].idx;
      }
    } else {
      throw new NoraRequestError(
        "profileName or profileId is required for profile_manage upsert.",
        "NORA_CONNECTION_PROFILE_INVALID",
      );
    }

    const existing = existingIdx !== -1 ? profiles[existingIdx] : null;
    const existingCc = extractProfileCustomConnection(existing);
    const profileAction: "create" | "update" = existing ? "update" : "create";
    const resolvedName = wantName || (existing && typeof existing.name === "string" ? existing.name.trim() : "");
    if (!resolvedName || resolvedName === "<None>") {
      throw new NoraRequestError("Invalid Connection Profile name.", "NORA_CONNECTION_PROFILE_INVALID");
    }

    const rawSource = (request.source !== undefined && request.source.trim())
      ? request.source.trim()
      : (existing && typeof existing.api === "string" && existing.api.trim()
        ? existing.api.trim()
        : (typeof nextOai.chat_completion_source === "string" && nextOai.chat_completion_source.trim()
          ? nextOai.chat_completion_source.trim()
          : ""));
    const sourceCfg = getSourceConfig(rawSource);

    let normalizedCustomUrl: string | null = null;
    const existingProfileUrl = (existing && typeof existing["api-url"] === "string" && existing["api-url"].trim())
      ? existing["api-url"].trim()
      : (existingCc?.customUrl || "");
    if (request.customUrl !== undefined) {
      const trimmedUrl = request.customUrl.trim();
      if (trimmedUrl) {
        if (sourceCfg.source !== "custom" && !sourceCfg.supportsReverseProxy) {
          throw new NoraRequestError(
            `Provider '${sourceCfg.source}' does not support a custom reverse proxy URL in SillyTavern.`,
            "NORA_CONNECTION_URL_UNSUPPORTED_FOR_SOURCE",
          );
        }
        normalizedCustomUrl = validateSafeEndpointUrl(trimmedUrl, options);
      } else if (sourceCfg.source === "custom") {
        throw new NoraRequestError("customUrl is required when source is 'custom'.", "NORA_CONNECTION_URL_REQUIRED");
      }
    } else if (existingProfileUrl) {
      if (sourceCfg.source === "custom" || sourceCfg.supportsReverseProxy) {
        normalizedCustomUrl = validateSafeEndpointUrl(existingProfileUrl, options);
      }
    } else if (sourceCfg.source === "custom") {
      throw new NoraRequestError("customUrl is required when source is 'custom'.", "NORA_CONNECTION_URL_REQUIRED");
    }

    const resolvedModel = request.model !== undefined
      ? request.model.trim()
      : ((existing && typeof existing.model === "string" && existing.model.trim())
        ? existing.model.trim()
        : (existingCc?.customModel || ""));
    if (!resolvedModel) {
      throw new NoraRequestError("A non-empty model name is required.", "NORA_CONNECTION_MODEL_REQUIRED");
    }

    let resolvedPreset = existing && typeof existing.preset === "string" ? existing.preset : "";
    if (request.preset !== undefined) {
      const trimmedPreset = request.preset.trim();
      resolvedPreset = trimmedPreset ? assertSafeRelativeSegment(trimmedPreset, "preset") : "";
    }

    // Resolve stored secret handle WITHOUT requiring plaintext API key
    const sourceSecrets = parseSanitizedSecretState(await http.post("/api/secrets/read", {}), sourceCfg.source);
    const wantSecretId = request.secretId?.trim() || "";
    const wantSecretLabel = request.secretLabel?.trim() || "";
    let resolvedSecret: SanitizedSecretMetadata | undefined;

    if (wantSecretId) {
      resolvedSecret = sourceSecrets.find((s) => s.id === wantSecretId);
      if (!resolvedSecret) {
        throw new NoraRequestError("Requested API key secret handle was not found.", "NORA_SECRET_NOT_FOUND");
      }
    } else if (wantSecretLabel) {
      const labelMatches = sourceSecrets.filter((s) => s.label === wantSecretLabel);
      if (labelMatches.length === 0) {
        throw new NoraRequestError("Requested API key secret handle was not found.", "NORA_SECRET_NOT_FOUND");
      }
      if (labelMatches.length > 1) {
        throw new NoraRequestError(
          "Multiple API key secret handles share that label; specify secretId instead.",
          "NORA_SECRET_AMBIGUOUS",
          null,
          "rejected",
          { candidates: labelMatches.map((s) => ({ id: s.id, label: s.label, active: s.active })) },
        );
      }
      resolvedSecret = labelMatches[0];
    } else {
      const existingSecretId = existing && typeof existing["secret-id"] === "string" ? existing["secret-id"].trim() : "";
      if (existingSecretId) {
        resolvedSecret = sourceSecrets.find((s) => s.id === existingSecretId);
      }
      if (!resolvedSecret) {
        resolvedSecret = sourceSecrets.find((s) => s.active);
      }
      if (!resolvedSecret) {
        throw new NoraRequestError(
          `No stored secret handle found for source '${sourceCfg.source}'. Save a key first with st.connection.configure or specify secretId/secretLabel.`,
          "NORA_SECRET_NOT_FOUND",
        );
      }
    }

    const targetId = existing && typeof existing.id === "string" && existing.id
      ? existing.id
      : crypto.randomUUID();

    const upsertedProfile: Record<string, unknown> = {
      ...(existing ? existing : { exclude: [] }),
      id: targetId,
      name: resolvedName,
      mode: "cc",
      api: sourceCfg.source,
      model: resolvedModel,
      preset: resolvedPreset,
      "secret-id": resolvedSecret.id,
    };
    if (normalizedCustomUrl) {
      upsertedProfile["api-url"] = normalizedCustomUrl;
    } else {
      delete upsertedProfile["api-url"];
    }
    clearStaleProfileCustomConnection(upsertedProfile);

    if (existingIdx !== -1) {
      profiles[existingIdx] = upsertedProfile;
    } else {
      profiles.push(upsertedProfile);
    }

    const activate = request.activate === true;
    let secretRotated = false;
    let priorActiveSecretId: string | null = null;
    let boundPreset: { presetName: string; patch: Record<string, unknown> } | null = null;

    if (activate) {
      nextSettings.main_api = "openai";
      ensurePowerUserAutoConnectDefault(nextSettings);
      nextOai.chat_completion_source = sourceCfg.source;
      nextOai[sourceCfg.modelKey] = resolvedModel;
      if (sourceCfg.source === "custom" && normalizedCustomUrl) {
        nextOai.custom_url = normalizedCustomUrl;
        clearActiveCustomProviderState(nextOai);
      } else if (sourceCfg.supportsReverseProxy) {
        nextOai.reverse_proxy = normalizedCustomUrl || "";
      }
      boundPreset = await resolveBoundOpenAiPresetPatch(resolvedPreset, options?.userDataRoot, envelope);
      if (boundPreset) {
        Object.assign(nextOai, boundPreset.patch);
      }
      nextSettings.oai_settings = nextOai;
      connMgr.selectedProfile = targetId;

      const activePrior = sourceSecrets.find((s) => s.active);
      priorActiveSecretId = activePrior ? activePrior.id : null;
      await http.post("/api/secrets/rotate", { key: sourceCfg.secretKey, id: resolvedSecret.id }, { acceptTextOk: true });
      secretRotated = true;
    }

    connMgr.profiles = profiles;
    extSettings.connectionManager = connMgr;
    nextSettings.extension_settings = extSettings;
    if (activate) {
      alignPetalsPresetForConnection(nextSettings, { source: sourceCfg.source, model: resolvedModel });
    }

    try {
      await saveStSettings(http, nextSettings);
    } catch (error) {
      if (secretRotated && priorActiveSecretId && priorActiveSecretId !== resolvedSecret.id) {
        await http.post("/api/secrets/rotate", { key: sourceCfg.secretKey, id: priorActiveSecretId }, { acceptTextOk: true }).catch(() => {});
      }
      throw error;
    }

    const { settings: afterSettings } = await readStSettings(http);
    const afterOai = isRecord(afterSettings.oai_settings) ? afterSettings.oai_settings : {};
    const afterExt = isRecord(afterSettings.extension_settings) ? afterSettings.extension_settings : {};
    const afterConnMgr = isRecord(afterExt.connectionManager) ? afterExt.connectionManager : {};
    const afterProfiles = Array.isArray(afterConnMgr.profiles) ? afterConnMgr.profiles.filter(isRecord) : [];
    const verifiedProfile = afterProfiles.find((p) => String(p.id || "") === targetId);
    if (
      !verifiedProfile
      || String(verifiedProfile.name || "") !== resolvedName
      || String(verifiedProfile.api || "") !== sourceCfg.source
      || String(verifiedProfile.model || "") !== resolvedModel
      || String(verifiedProfile.preset ?? "") !== resolvedPreset
      || String(verifiedProfile["secret-id"] || "") !== resolvedSecret.id
    ) {
      throw new NoraRequestError("Connection Profile upsert failed readback verification.", "NORA_SETTINGS_VERIFY_FAILED");
    }
    if (activate) {
      const urlOk = sourceCfg.source === "custom"
        ? afterOai.custom_url === normalizedCustomUrl
        : (sourceCfg.supportsReverseProxy
          ? String(afterOai.reverse_proxy ?? "") === (normalizedCustomUrl || "")
          : true);
      if (
        afterConnMgr.selectedProfile !== targetId
        || afterOai.chat_completion_source !== sourceCfg.source
        || afterOai[sourceCfg.modelKey] !== resolvedModel
        || !urlOk
        || (boundPreset && afterOai.preset_settings_openai !== boundPreset.presetName)
      ) {
        throw new NoraRequestError("Activated Connection Profile upsert failed readback verification.", "NORA_SETTINGS_VERIFY_FAILED");
      }
      await markPlatformDefaultOverridden(options?.stateRoot, "mcp_profile_upsert_activate");
    }

    const ledgerModelHint = activate
      ? await readLedgerFollowMainHint(options?.stateRoot, resolvedName)
      : null;

    return {
      ok: true,
      saved: true,
      verified: true,
      reloadRequired: true,
      secretsExcluded: true,
      action: "upsert",
      profileAction,
      activated: activate,
      secretRotated,
      ...(boundPreset ? { presetSynced: boundPreset.presetName } : {}),
      ...(ledgerModelHint ? { ledgerModelHint } : {}),
      profile: {
        id: targetId,
        name: redactSecrets(resolvedName),
        api: sourceCfg.source,
        model: resolvedModel,
        preset: resolvedPreset,
        apiUrl: normalizedCustomUrl ? redactSecrets(normalizedCustomUrl) : null,
        secretId: resolvedSecret.id,
        secretLabel: resolvedSecret.label,
      },
    };
  }

  const hasProfileTarget = Boolean((request.profileId && request.profileId.trim()) || (request.profileName && request.profileName.trim()));
  const hasSecretTarget = Boolean(request.source && ((request.secretId && request.secretId.trim()) || (request.secretLabel && request.secretLabel.trim())));

  if (!hasProfileTarget && !hasSecretTarget) {
    throw new NoraRequestError(
      "Provide profileName/profileId or source + secretId/secretLabel to manage.",
      "NORA_CONNECTION_TARGET_REQUIRED",
    );
  }

  // Case A: Manage a Connection Profile (and synchronize its runtime settings + secret handle)
  if (hasProfileTarget) {
    const { envelope, settings } = await readStSettings(http);
    const extSettings: Record<string, unknown> = isRecord(settings.extension_settings)
      ? { ...settings.extension_settings }
      : {};
    const connMgr: Record<string, unknown> = isRecord(extSettings.connectionManager)
      ? { ...extSettings.connectionManager }
      : {};
    const profiles = Array.isArray(connMgr.profiles)
      ? connMgr.profiles.filter(isRecord).map((p) => ({ ...p }))
      : [];

    const wantId = request.profileId?.trim() || "";
    const wantName = request.profileName?.trim() || "";
    const matches = profiles.filter((p) =>
      (wantId && String(p.id || "") === wantId)
      || (!wantId && wantName && String(p.name || "") === wantName),
    );

    if (matches.length === 0) {
      throw new NoraRequestError("Requested Connection Profile was not found.", "NORA_CONNECTION_PROFILE_NOT_FOUND");
    }
    if (matches.length > 1) {
      throw new NoraRequestError(
        "Multiple Connection Profiles match that name; specify profileId instead.",
        "NORA_CONNECTION_PROFILE_AMBIGUOUS",
        null,
        "rejected",
        {
          candidates: matches.map((p) => ({
            id: typeof p.id === "string" ? p.id : "",
            name: typeof p.name === "string" ? redactSecrets(p.name) : "",
            api: typeof p.api === "string" ? p.api : "",
            model: typeof p.model === "string" ? p.model : "",
          })),
        },
      );
    }

    const target = matches[0];
    const targetCc = extractProfileCustomConnection(target);
    const targetId = String(target.id || "");
    const targetName = typeof target.name === "string" ? redactSecrets(target.name) : "";
    const targetApi = typeof target.api === "string" ? target.api.trim().toLowerCase() : "";
    const targetModel = (typeof target.model === "string" && target.model.trim())
      ? target.model.trim()
      : (targetCc?.customModel || "");
    const targetApiUrl = (typeof target["api-url"] === "string" && target["api-url"].trim())
      ? target["api-url"].trim()
      : (targetCc?.customUrl || "");
    const targetSecretId = typeof target["secret-id"] === "string" ? target["secret-id"].trim() : "";
    const wasActive = String(connMgr.selectedProfile || "") === targetId;

    if (request.action === "switch") {
      const nextSettings: Record<string, unknown> = { ...settings };
      const nextOai: Record<string, unknown> = isRecord(settings.oai_settings) ? { ...settings.oai_settings } : {};

      if (target.mode === "cc" || !target.mode) {
        nextSettings.main_api = "openai";
      }
      ensurePowerUserAutoConnectDefault(nextSettings);
      const sourceCfg = CHAT_COMPLETION_SOURCE_CONFIG[targetApi];
      let expectedCustomUrl: string | null = null;
      let expectedReverseProxy: string | null = null;
      if (targetApi) {
        nextOai.chat_completion_source = targetApi;
        if (targetApi === "custom" && targetCc && targetCc.hasAllSixFields) {
          for (const field of CUSTOM_CONNECTION_FIELDS) {
            const val = targetCc.settings[field] ?? "";
            if (field === "custom_url" && val.trim()) {
              const safeUrl = validateSafeEndpointUrl(val.trim(), options);
              nextOai.custom_url = safeUrl;
              expectedCustomUrl = safeUrl;
            } else {
              nextOai[field] = val;
            }
          }
          if (targetModel) {
            nextOai.custom_model = targetModel;
          }
          if (targetCc.provider !== null) {
            const prevState = isRecord(nextOai.custom_provider_state) ? nextOai.custom_provider_state : {};
            nextOai.custom_provider_state = {
              version: 1,
              manual: prevState.manual ?? null,
              drafts: isRecord(prevState.drafts) ? structuredClone(prevState.drafts) : {},
              active: {
                provider: structuredClone(targetCc.provider),
                models: structuredClone(targetCc.snapshot.models ?? { mode: "discover", suggestions: [] }),
                auth: structuredClone(targetCc.snapshot.auth ?? { mode: "bearer", required: false }),
                credential: structuredClone(targetCc.snapshot.credential ?? { mode: "unbound" }),
              },
            };
          } else {
            clearActiveCustomProviderState(nextOai);
          }
        } else {
          if (targetModel && sourceCfg) {
            nextOai[sourceCfg.modelKey] = targetModel;
          }
          if (targetApiUrl) {
            const safeUrl = validateSafeEndpointUrl(targetApiUrl, options);
            if (targetApi === "custom") {
              nextOai.custom_url = safeUrl;
              expectedCustomUrl = safeUrl;
            } else if (sourceCfg?.supportsReverseProxy) {
              nextOai.reverse_proxy = safeUrl;
              expectedReverseProxy = safeUrl;
            }
          } else if (sourceCfg?.supportsReverseProxy) {
            nextOai.reverse_proxy = "";
            expectedReverseProxy = "";
          }
          if (targetApi === "custom") {
            clearActiveCustomProviderState(nextOai);
          }
        }
      }

      const boundPreset = await resolveBoundOpenAiPresetPatch(target.preset, options?.userDataRoot, envelope);
      if (boundPreset) {
        Object.assign(nextOai, boundPreset.patch);
      }

      nextSettings.oai_settings = nextOai;

      connMgr.selectedProfile = targetId;
      connMgr.profiles = profiles;
      extSettings.connectionManager = connMgr;
      nextSettings.extension_settings = extSettings;
      alignPetalsPresetForConnection(nextSettings, {
        source: targetApi || (typeof nextOai.chat_completion_source === "string" ? nextOai.chat_completion_source : ""),
        model: targetModel,
      });

      let secretRotated = false;
      let priorActiveSecretId: string | null = null;
      const rotateSecretKey = (targetSecretId && sourceCfg)
        ? sourceCfg.secretKey
        : (targetCc?.credential?.secretKey ?? null);
      const rotateSecretId = (targetSecretId && sourceCfg)
        ? targetSecretId
        : (targetCc?.credential?.secretId ?? null);

      if (rotateSecretKey && rotateSecretId) {
        const rawSecrets = await http.post("/api/secrets/read", {});
        const currentSecrets = readSecretIdsForKey(rawSecrets, rotateSecretKey);
        const activePrior = currentSecrets.find((s) => s.active);
        priorActiveSecretId = activePrior ? activePrior.id : null;
        if (currentSecrets.some((s) => s.id === rotateSecretId)) {
          await http.post("/api/secrets/rotate", { key: rotateSecretKey, id: rotateSecretId }, { acceptTextOk: true });
          secretRotated = true;
        }
      }

      try {
        await saveStSettings(http, nextSettings);
      } catch (error) {
        if (secretRotated && rotateSecretKey && priorActiveSecretId && priorActiveSecretId !== rotateSecretId) {
          await http.post("/api/secrets/rotate", { key: rotateSecretKey, id: priorActiveSecretId }, { acceptTextOk: true }).catch(() => {});
        }
        throw error;
      }

      const { settings: afterSettings } = await readStSettings(http);
      const afterOai = isRecord(afterSettings.oai_settings) ? afterSettings.oai_settings : {};
      const afterExt = isRecord(afterSettings.extension_settings) ? afterSettings.extension_settings : {};
      const afterConnMgr = isRecord(afterExt.connectionManager) ? afterExt.connectionManager : {};
      if (
        afterConnMgr.selectedProfile !== targetId
        || (expectedCustomUrl !== null && afterOai.custom_url !== expectedCustomUrl)
        || (expectedReverseProxy !== null && String(afterOai.reverse_proxy ?? "") !== expectedReverseProxy)
        || (boundPreset && afterOai.preset_settings_openai !== boundPreset.presetName)
      ) {
        throw new NoraRequestError("Connection Profile switch failed readback verification.", "NORA_SETTINGS_VERIFY_FAILED");
      }

      await markPlatformDefaultOverridden(options?.stateRoot, "mcp_profile_switch");
      const ledgerModelHint = await readLedgerFollowMainHint(
        options?.stateRoot,
        typeof target.name === "string" ? target.name : targetName,
      );

      return {
        ok: true,
        saved: true,
        verified: true,
        reloadRequired: true,
        secretsExcluded: true,
        action: "switch",
        wasActive,
        secretRotated,
        ...(boundPreset ? { presetSynced: boundPreset.presetName } : {}),
        ...(ledgerModelHint ? { ledgerModelHint } : {}),
        profile: {
          id: targetId,
          name: targetName,
          api: targetApi,
          model: targetModel,
          preset: boundPreset ? boundPreset.presetName : (typeof target.preset === "string" ? target.preset : ""),
          apiUrl: targetApiUrl ? redactSecrets(targetApiUrl) : null,
        },
      };
    }

    // action === "delete" for profile
    const remainingProfiles = profiles.filter((p) => String(p.id || "") !== targetId);
    connMgr.profiles = remainingProfiles;
    if (wasActive) {
      connMgr.selectedProfile = null;
    }
    extSettings.connectionManager = connMgr;
    const nextSettings: Record<string, unknown> = {
      ...settings,
      extension_settings: extSettings,
    };

    await saveStSettings(http, nextSettings);

    let secretDeleted = false;
    const sourceCfg = CHAT_COMPLETION_SOURCE_CONFIG[targetApi];
    const shouldDeleteSecret = request.deleteSecret !== false;
    if (shouldDeleteSecret && targetSecretId && sourceCfg) {
      const stillReferenced = remainingProfiles.some((p) => String(p["secret-id"] || "") === targetSecretId);
      if (!stillReferenced) {
        await http.post("/api/secrets/delete", { key: sourceCfg.secretKey, id: targetSecretId }, { acceptTextOk: true });
        const afterSecrets = parseSanitizedSecretState(await http.post("/api/secrets/read", {}), sourceCfg.source);
        if (afterSecrets.some((s) => s.id === targetSecretId)) {
          throw new NoraRequestError("Deleted secret handle still exists on readback.", "NORA_SECRET_VERIFY_FAILED");
        }
        secretDeleted = true;
      }
    }

    const { settings: afterSettings } = await readStSettings(http);
    const afterExt = isRecord(afterSettings.extension_settings) ? afterSettings.extension_settings : {};
    const afterConnMgr = isRecord(afterExt.connectionManager) ? afterExt.connectionManager : {};
    const afterProfiles = Array.isArray(afterConnMgr.profiles) ? afterConnMgr.profiles.filter(isRecord) : [];
    if (afterProfiles.some((p) => String(p.id || "") === targetId)) {
      throw new NoraRequestError("Deleted Connection Profile still exists on readback.", "NORA_SETTINGS_VERIFY_FAILED");
    }
    if (wasActive && afterConnMgr.selectedProfile !== null && afterConnMgr.selectedProfile !== undefined) {
      throw new NoraRequestError("Active Connection Profile pointer was not cleared after deletion.", "NORA_SETTINGS_VERIFY_FAILED");
    }

    await markPlatformDefaultOverridden(options?.stateRoot, "mcp_profile_delete");

    return {
      ok: true,
      saved: true,
      deleted: true,
      verified: true,
      reloadRequired: true,
      secretsExcluded: true,
      action: "delete",
      wasActive,
      secretDeleted,
      deletedProfile: {
        id: targetId,
        name: targetName,
        api: targetApi,
        model: targetModel,
      },
    };
  }

  // Case B: Standalone secret rotate / delete by source + (secretId | secretLabel)
  const sourceCfg = getSourceConfig(String(request.source || ""));
  const secrets = parseSanitizedSecretState(await http.post("/api/secrets/read", {}), sourceCfg.source);
  const wantSecretId = request.secretId?.trim() || "";
  const wantLabel = request.secretLabel?.trim() || "";
  const matchedSecrets = secrets.filter((s) =>
    (wantSecretId && s.id === wantSecretId)
    || (!wantSecretId && wantLabel && s.label === wantLabel),
  );

  if (matchedSecrets.length === 0) {
    throw new NoraRequestError("Requested API key secret handle was not found.", "NORA_SECRET_NOT_FOUND");
  }
  if (matchedSecrets.length > 1) {
    throw new NoraRequestError(
      "Multiple API key secret handles share that label; specify secretId instead.",
      "NORA_SECRET_AMBIGUOUS",
      null,
      "rejected",
      { candidates: matchedSecrets.map((s) => ({ id: s.id, label: s.label, active: s.active })) },
    );
  }

  const targetSecret = matchedSecrets[0];
  const wasActive = targetSecret.active;

  if (request.action === "switch") {
    await http.post("/api/secrets/rotate", { key: sourceCfg.secretKey, id: targetSecret.id }, { acceptTextOk: true });
    const afterSecrets = parseSanitizedSecretState(await http.post("/api/secrets/read", {}), sourceCfg.source);
    const verified = afterSecrets.find((s) => s.id === targetSecret.id && s.active);
    if (!verified) {
      throw new NoraRequestError("Secret rotation failed readback verification.", "NORA_SECRET_VERIFY_FAILED");
    }
    await markPlatformDefaultOverridden(options?.stateRoot, "mcp_secret_switch");
    return {
      ok: true,
      saved: true,
      verified: true,
      reloadRequired: true,
      secretsExcluded: true,
      action: "switch",
      wasActive,
      source: sourceCfg.source,
      secretId: targetSecret.id,
      secretLabel: targetSecret.label,
    };
  }

  await http.post("/api/secrets/delete", { key: sourceCfg.secretKey, id: targetSecret.id }, { acceptTextOk: true });
  const afterSecrets = parseSanitizedSecretState(await http.post("/api/secrets/read", {}), sourceCfg.source);
  if (afterSecrets.some((s) => s.id === targetSecret.id)) {
    throw new NoraRequestError("Deleted secret handle still exists on readback.", "NORA_SECRET_VERIFY_FAILED");
  }
  await markPlatformDefaultOverridden(options?.stateRoot, "mcp_secret_delete");
  return {
    ok: true,
    saved: true,
    deleted: true,
    verified: true,
    reloadRequired: true,
    secretsExcluded: true,
    action: "delete",
    wasActive,
    secretDeleted: true,
    source: sourceCfg.source,
    secretId: targetSecret.id,
    secretLabel: targetSecret.label,
  };
}

export interface ActiveApiConnectionInMemory {
  source: string;
  url: string | null;
  model: string | null;
  apiKey: string | null;
}

export function upgradeClawlingHttpUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "http:" && parsed.hostname.toLowerCase() === "api.clawling.io") {
      return trimmed.replace(/^http:\/\//i, "https://");
    }
  } catch {
    // keep raw trimmed string if non-URL
  }
  return trimmed;
}

function normalizeUrlForComparison(rawUrl: string): string {
  return upgradeClawlingHttpUrl(rawUrl).replace(/\/+$/, "");
}

function pickSecretValueFromStore(
  rawEntry: unknown,
  preferredSecretIds: readonly (string | null | undefined)[],
  options: {
    strictPreferredOnly?: boolean;
    excludeSecretIds?: readonly (string | null | undefined)[];
  } = {},
): string | null {
  const strictPreferredOnly = options.strictPreferredOnly === true;
  if (typeof rawEntry === "string") {
    if (strictPreferredOnly) return null;
    const t = rawEntry.trim();
    return t || null;
  }
  if (!Array.isArray(rawEntry)) return null;

  const excluded = new Set(
    (options.excludeSecretIds ?? [])
      .filter((id): id is string => typeof id === "string" && Boolean(id.trim()))
      .map((id) => id.trim()),
  );

  for (const preferredId of preferredSecretIds) {
    if (!preferredId || !preferredId.trim()) continue;
    const wanted = preferredId.trim();
    if (excluded.has(wanted)) continue;
    for (const item of rawEntry) {
      if (isRecord(item) && item.id === wanted && typeof item.value === "string" && item.value.trim()) {
        return item.value.trim();
      }
    }
  }
  if (strictPreferredOnly) {
    return null;
  }
  for (const item of rawEntry) {
    if (
      isRecord(item)
      && item.active === true
      && !(typeof item.id === "string" && excluded.has(item.id.trim()))
      && typeof item.value === "string"
      && item.value.trim()
    ) {
      return item.value.trim();
    }
  }
  for (const item of rawEntry) {
    if (typeof item === "string" && item.trim()) return item.trim();
    if (
      isRecord(item)
      && !(typeof item.id === "string" && excluded.has(item.id.trim()))
      && typeof item.value === "string"
      && item.value.trim()
    ) {
      return item.value.trim();
    }
  }
  return null;
}

export interface ResolvedTargetConnectionInMemory {
  source: string;
  sourceCfg: ChatCompletionSourceConfig | null;
  url: string | null;
  model: string | null;
  apiKey: string | null;
  targetProfile: {
    id: string;
    name: string;
    api: string;
    model: string;
    preset: string;
    apiUrl: string | null;
  } | null;
}

/**
 * Server-memory-only resolver for a specific Connection Profile (by profileId/profileName)
 * or the active connection. Reads `secrets.json` / `vanilla-st-default-api.json` strictly in
 * server memory; callers MUST NEVER echo `apiKey` and MUST pass outputs through `deepRedact`.
 */
export async function resolveConnectionTargetInMemory(
  settings: Record<string, unknown>,
  options: {
    userDataRoot: string;
    stateRoot?: string;
    profileName?: string;
    profileId?: string;
    profileIdOrName?: string;
    modelOverride?: string;
  },
): Promise<ResolvedTargetConnectionInMemory> {
  const oai = isRecord(settings.oai_settings) ? settings.oai_settings : {};
  const extSettings = isRecord(settings.extension_settings) ? settings.extension_settings : {};
  const connMgr = isRecord(extSettings.connectionManager) ? extSettings.connectionManager : {};
  const selectedProfileId = typeof connMgr.selectedProfile === "string" ? connMgr.selectedProfile : "";
  const profiles = Array.isArray(connMgr.profiles) ? connMgr.profiles.filter(isRecord) : [];

  const wantId = options.profileId?.trim() || "";
  const wantName = options.profileName?.trim() || "";
  const wantIdOrName = options.profileIdOrName?.trim() || "";
  let matchedProfile: Record<string, unknown> | null = null;

  if (wantId || wantName || wantIdOrName) {
    let matches: Record<string, unknown>[];
    if (wantIdOrName && !wantId && !wantName) {
      const byId = profiles.filter((p) => String(p.id || "").trim() === wantIdOrName);
      matches = byId.length > 0
        ? byId
        : profiles.filter((p) => String(p.name || "").trim() === wantIdOrName);
    } else {
      matches = profiles.filter((p) =>
        (wantId && String(p.id || "") === wantId)
        || (!wantId && wantName && String(p.name || "") === wantName),
      );
    }
    if (matches.length === 0) {
      throw new NoraRequestError("Requested Connection Profile was not found.", "NORA_CONNECTION_PROFILE_NOT_FOUND");
    }
    if (matches.length > 1) {
      throw new NoraRequestError(
        "Multiple Connection Profiles match that name; specify profileId instead.",
        "NORA_CONNECTION_PROFILE_AMBIGUOUS",
      );
    }
    matchedProfile = matches[0];
  } else if (selectedProfileId) {
    matchedProfile = profiles.find((p) => String(p.id || "") === selectedProfileId) ?? null;
  }

  let defaultApiState: Record<string, unknown> | null = null;
  if (options.stateRoot && options.stateRoot.trim()) {
    try {
      const parsedDefault = JSON.parse(await fs.readFile(path.join(options.stateRoot, VANILLA_ST_DEFAULT_API_FILE), "utf8"));
      if (isRecord(parsedDefault)) defaultApiState = parsedDefault;
    } catch {
      defaultApiState = null;
    }
  }

  const isExplicitProfile = Boolean(wantId || wantName || wantIdOrName);
  const rawSource = isExplicitProfile && matchedProfile && typeof matchedProfile.api === "string" && matchedProfile.api.trim()
    ? matchedProfile.api.trim().toLowerCase()
    : (typeof oai.chat_completion_source === "string" && oai.chat_completion_source.trim()
      ? oai.chat_completion_source.trim().toLowerCase()
      : (matchedProfile && typeof matchedProfile.api === "string" && matchedProfile.api.trim()
        ? matchedProfile.api.trim().toLowerCase()
        : "openai"));
  const sourceCfg = CHAT_COMPLETION_SOURCE_CONFIG[rawSource] ?? null;

  const seededUrl = defaultApiState && typeof defaultApiState.apiUrl === "string" && defaultApiState.apiUrl.trim()
    ? upgradeClawlingHttpUrl(defaultApiState.apiUrl)
    : "";
  const seededProfileId = defaultApiState && typeof defaultApiState.seededProfileId === "string"
    ? defaultApiState.seededProfileId.trim()
    : "";
  const seededSecretId = defaultApiState && typeof defaultApiState.seededSecretId === "string"
    ? defaultApiState.seededSecretId.trim()
    : "";
  const matchedProfileId = matchedProfile && typeof matchedProfile.id === "string"
    ? matchedProfile.id.trim()
    : "";

  const matchedCc = extractProfileCustomConnection(matchedProfile);
  const profileModel = (matchedProfile && typeof matchedProfile.model === "string" && matchedProfile.model.trim())
    ? matchedProfile.model.trim()
    : (matchedCc?.customModel || "");

  // Resolve model
  let model: string | null = options.modelOverride?.trim() || null;
  if (!model) {
    if (isExplicitProfile && profileModel) {
      model = profileModel;
    } else if (sourceCfg && typeof oai[sourceCfg.modelKey] === "string" && (oai[sourceCfg.modelKey] as string).trim()) {
      model = (oai[sourceCfg.modelKey] as string).trim();
    } else if (profileModel) {
      model = profileModel;
    } else if (defaultApiState && typeof defaultApiState.model === "string" && defaultApiState.model.trim()) {
      model = defaultApiState.model.trim();
    }
  }

  // Resolve URL
  let rawUrl = "";
  const profileUrl = (matchedProfile && typeof matchedProfile["api-url"] === "string" && matchedProfile["api-url"].trim())
    ? matchedProfile["api-url"].trim()
    : (matchedCc?.customUrl || "");
  if (isExplicitProfile) {
    if (profileUrl) {
      rawUrl = profileUrl;
    } else if (rawSource === "custom" && seededUrl && seededProfileId && matchedProfileId === seededProfileId) {
      rawUrl = seededUrl;
    } else if (sourceCfg?.defaultBaseUrl) {
      rawUrl = sourceCfg.defaultBaseUrl;
    }
  } else if (rawSource === "custom") {
    if (typeof oai.custom_url === "string" && oai.custom_url.trim()) {
      rawUrl = oai.custom_url.trim();
    } else if (profileUrl) {
      rawUrl = profileUrl;
    } else if (seededUrl) {
      rawUrl = seededUrl;
    }
  } else if (sourceCfg?.supportsReverseProxy && typeof oai.reverse_proxy === "string" && oai.reverse_proxy.trim()) {
    rawUrl = oai.reverse_proxy.trim();
  } else if (profileUrl) {
    rawUrl = profileUrl;
  } else if (sourceCfg?.defaultBaseUrl) {
    rawUrl = sourceCfg.defaultBaseUrl;
  }
  const url = rawUrl ? upgradeClawlingHttpUrl(rawUrl) : null;

  // Strict cross-profile & cross-endpoint credential isolation:
  // only treat a connection as the seeded default when URL and profile identity match.
  const urlMatchesSeeded = Boolean(
    seededUrl
    && url
    && normalizeUrlForComparison(seededUrl) === normalizeUrlForComparison(url),
  );
  const profileMatchesSeeded = seededProfileId
    ? (matchedProfile !== null ? matchedProfileId === seededProfileId : !isExplicitProfile)
    : !isExplicitProfile;
  const matchesSeeded = Boolean(
    defaultApiState
    && defaultApiState.userOverridden !== true
    && rawSource === "custom"
    && urlMatchesSeeded
    && profileMatchesSeeded,
  );

  // Resolve API key strictly in server memory (supporting ST 1.20.1 custom-connection cross-category references)
  const topBoundSecretId = matchedProfile && typeof matchedProfile["secret-id"] === "string"
    ? matchedProfile["secret-id"].trim()
    : "";
  const activeCustomCredential = !isExplicitProfile
    && rawSource === "custom"
    && isRecord(oai.custom_provider_state)
    && isRecord(oai.custom_provider_state.active)
    ? parseCustomCredentialBinding(oai.custom_provider_state.active.credential)
    : null;
  const ccCredential = matchedCc?.credential ?? activeCustomCredential;

  let secretKeyName = sourceCfg?.secretKey ?? "api_key_custom";
  let boundSecretId = topBoundSecretId;
  if (!boundSecretId && ccCredential) {
    secretKeyName = ccCredential.secretKey;
    boundSecretId = ccCredential.secretId;
  }
  const preferredSecretIds = boundSecretId
    ? [boundSecretId]
    : (matchesSeeded && seededSecretId ? [seededSecretId] : []);
  const excludeSecretIds = !boundSecretId && !matchesSeeded && seededSecretId
    ? [seededSecretId]
    : [];

  let apiKey: string | null = null;
  try {
    const secretsPath = path.join(options.userDataRoot, "secrets.json");
    const parsedSecrets = JSON.parse(await fs.readFile(secretsPath, "utf8"));
    if (isRecord(parsedSecrets)) {
      apiKey = pickSecretValueFromStore(parsedSecrets[secretKeyName], preferredSecretIds, {
        strictPreferredOnly: Boolean(boundSecretId),
        excludeSecretIds,
      });
    }
  } catch {
    apiKey = null;
  }

  const allowSeededFallbackKey = boundSecretId
    ? (matchesSeeded && Boolean(seededSecretId) && boundSecretId === seededSecretId)
    : matchesSeeded;
  if (!apiKey && allowSeededFallbackKey && defaultApiState) {
    const fallbackKey = typeof defaultApiState.apiKey === "string"
      ? defaultApiState.apiKey.trim()
      : (typeof defaultApiState.api_key === "string" ? defaultApiState.api_key.trim() : "");
    if (fallbackKey) apiKey = fallbackKey;
  }

  return {
    source: rawSource,
    sourceCfg,
    url,
    model,
    apiKey,
    targetProfile: matchedProfile
      ? {
        id: typeof matchedProfile.id === "string" ? matchedProfile.id : "",
        name: typeof matchedProfile.name === "string" ? redactSecrets(matchedProfile.name) : "",
        api: typeof matchedProfile.api === "string" ? matchedProfile.api : "",
        model: profileModel,
        preset: typeof matchedProfile.preset === "string" ? matchedProfile.preset : "",
        apiUrl: profileUrl ? redactSecrets(profileUrl) : null,
      }
      : null,
  };
}

/**
 * Server-memory-only active API connection resolver for `$NORA_ACTIVE_API_*` placeholders.
 * Reads ST settings + local `secrets.json` / `vanilla-st-default-api.json` strictly in server memory
 * (never invokes ST plaintext secret HTTP endpoints and never echoes keys to callers).
 * Automatically upgrades historical `http://api.clawling.io` URLs to `https://api.clawling.io`.
 */
export async function resolveActiveApiConnectionInMemory(
  http: HttpSubset,
  options: { userDataRoot: string; stateRoot?: string },
): Promise<ActiveApiConnectionInMemory> {
  const { settings } = await readStSettings(http);
  const resolved = await resolveConnectionTargetInMemory(settings, options);
  return {
    source: resolved.source,
    url: resolved.url,
    model: resolved.model,
    apiKey: resolved.apiKey,
  };
}

export type ConnectionPlaceholderField = "URL" | "KEY" | "MODEL" | "SOURCE";

export interface ParsedConnectionPlaceholder {
  kind: "active" | "profile";
  field: ConnectionPlaceholderField;
  profileSelector?: string;
}

const ACTIVE_API_PLACEHOLDER_MAP: Readonly<Record<string, ConnectionPlaceholderField>> = Object.freeze({
  $NORA_ACTIVE_API_URL: "URL",
  $NORA_ACTIVE_API_KEY: "KEY",
  $NORA_ACTIVE_API_MODEL: "MODEL",
  $NORA_ACTIVE_API_SOURCE: "SOURCE",
});

const PROFILE_API_PLACEHOLDER_RE = /^\$NORA_PROFILE_API_(URL|KEY|MODEL|SOURCE):(.*)$/;

const SHARED_SECRET_VALUE_RE = /(?:\bsk-[A-Za-z0-9_-]{4,}|\bAIza[A-Za-z0-9_-]{10,}|\bgsk_[A-Za-z0-9_-]{10,}|\bpplx-[A-Za-z0-9_-]{10,}|\bxai-[A-Za-z0-9_-]{10,}|\bhf_[A-Za-z0-9_-]{10,}|\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_.-]+|\bBearer\s+\S+)/i;

export function parseConnectionPlaceholder(value: unknown): ParsedConnectionPlaceholder | null {
  if (typeof value !== "string") return null;
  const activeField = ACTIVE_API_PLACEHOLDER_MAP[value];
  if (activeField) {
    return { kind: "active", field: activeField };
  }
  const match = PROFILE_API_PLACEHOLDER_RE.exec(value);
  if (match) {
    const field = match[1] as ConnectionPlaceholderField;
    const selector = match[2].trim();
    if (!selector) {
      throw new NoraRequestError(
        "Connection profile placeholder must include a non-empty profile ID or name after ':'.",
        "NORA_CONNECTION_PROFILE_NOT_FOUND",
      );
    }
    return { kind: "profile", field, profileSelector: selector };
  }
  return null;
}

export function isAnyConnectionPlaceholder(value: unknown): boolean {
  return parseConnectionPlaceholder(value) !== null;
}

export function isApiKeyPlaceholder(value: unknown): boolean {
  const parsed = parseConnectionPlaceholder(value);
  return parsed !== null && parsed.field === "KEY";
}

export function containsConnectionPlaceholder(value: unknown): boolean {
  if (typeof value === "string") return parseConnectionPlaceholder(value) !== null;
  if (Array.isArray(value)) return value.some(containsConnectionPlaceholder);
  if (isRecord(value)) return Object.values(value).some(containsConnectionPlaceholder);
  return false;
}

export function assertNoUnauthorizedSecrets(
  value: unknown,
  currentPath = "",
  options: { allowSecretWrite?: boolean } = {},
): void {
  if (options.allowSecretWrite === true) return;
  if (typeof value === "string") {
    if (!isAnyConnectionPlaceholder(value) && SHARED_SECRET_VALUE_RE.test(value)) {
      throw new NoraRequestError(
        `Credential or secret value is strictly forbidden at '${currentPath || "value"}' unless allowSecretWrite: true or a $NORA_ACTIVE_API_KEY / $NORA_PROFILE_API_KEY:<profile> placeholder is used.`,
        "NORA_SENSITIVE_FIELD_DENIED",
      );
    }
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      assertNoUnauthorizedSecrets(value[i], `${currentPath}[${i}]`, options);
    }
    return;
  }
  if (isRecord(value)) {
    for (const [k, v] of Object.entries(value)) {
      const nextPath = currentPath ? `${currentPath}.${k}` : k;
      if (isSensitiveKeyName(k)) {
        if (!isApiKeyPlaceholder(v)) {
          throw new NoraRequestError(
            `Sensitive credential field '${nextPath}' cannot be written through st-mcp without allowSecretWrite: true or '$NORA_ACTIVE_API_KEY' / '$NORA_PROFILE_API_KEY:<profile>'.`,
            "NORA_SENSITIVE_FIELD_DENIED",
          );
        }
        continue;
      }
      assertNoUnauthorizedSecrets(v, nextPath, options);
    }
  }
}

export function collectCandidateSecretStrings(
  value: unknown,
  out: string[],
  keyHint?: string,
): void {
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.length >= 4 && ((keyHint && isSensitiveKeyName(keyHint)) || SHARED_SECRET_VALUE_RE.test(trimmed))) {
      if (!out.includes(trimmed)) out.push(trimmed);
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectCandidateSecretStrings(item, out);
    return;
  }
  if (isRecord(value)) {
    for (const [k, v] of Object.entries(value)) {
      collectCandidateSecretStrings(v, out, k);
    }
  }
}

/**
 * Shared server-memory-only connection placeholder resolver for both
 * `st.extension.manage(action="settings_update")` and `st.variables.manage(action="set")`.
 * Supports `$NORA_ACTIVE_API_{URL,KEY,MODEL,SOURCE}` and
 * `$NORA_PROFILE_API_{URL,KEY,MODEL,SOURCE}:<profileIdOrName>`.
 */
export async function resolveConnectionPlaceholdersInMemory(
  value: unknown,
  settings: Record<string, unknown>,
  options: { userDataRoot: string; stateRoot?: string },
): Promise<{
  resolved: unknown;
  resolvedSecrets: string[];
  usedPlaceholders: boolean;
}> {
  if (!containsConnectionPlaceholder(value)) {
    return { resolved: value, resolvedSecrets: [], usedPlaceholders: false };
  }

  const cache = new Map<string, ResolvedTargetConnectionInMemory>();
  const resolvedSecrets: string[] = [];

  const getTarget = async (parsed: ParsedConnectionPlaceholder): Promise<ResolvedTargetConnectionInMemory> => {
    const cacheKey = parsed.kind === "active" ? "__active__" : `profile:${parsed.profileSelector}`;
    const cached = cache.get(cacheKey);
    if (cached) return cached;
    const conn = await resolveConnectionTargetInMemory(settings, {
      userDataRoot: options.userDataRoot,
      stateRoot: options.stateRoot,
      ...(parsed.kind === "profile" ? { profileIdOrName: parsed.profileSelector } : {}),
    });
    cache.set(cacheKey, conn);
    if (conn.apiKey && !resolvedSecrets.includes(conn.apiKey)) {
      resolvedSecrets.push(conn.apiKey);
    }
    return conn;
  };

  const visit = async (node: unknown): Promise<unknown> => {
    if (typeof node === "string") {
      const parsed = parseConnectionPlaceholder(node);
      if (!parsed) return node;
      const conn = await getTarget(parsed);
      if (parsed.field === "KEY") {
        if (!conn.apiKey) {
          throw new NoraRequestError(
            "Requested connection API key is unavailable in secrets.json or vanilla-st-default-api.json.",
            "NORA_ACTIVE_API_KEY_UNAVAILABLE",
          );
        }
        return conn.apiKey;
      }
      if (parsed.field === "URL") {
        if (!conn.url) {
          throw new NoraRequestError(
            "Requested connection API base URL is unavailable.",
            "NORA_ACTIVE_API_URL_UNAVAILABLE",
          );
        }
        return conn.url;
      }
      if (parsed.field === "MODEL") {
        return conn.model ?? "";
      }
      return conn.source;
    }
    if (Array.isArray(node)) {
      const out: unknown[] = [];
      for (const item of node) {
        out.push(await visit(item));
      }
      return out;
    }
    if (isRecord(node)) {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(node)) {
        out[k] = await visit(v);
      }
      return out;
    }
    return node;
  };

  const resolved = await visit(value);
  return { resolved, resolvedSecrets, usedPlaceholders: true };
}
