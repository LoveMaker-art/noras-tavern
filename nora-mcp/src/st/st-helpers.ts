import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { NoraRequestError } from "../errors.js";
import type { NoraHttpClient } from "../http.js";
import { assertSafeRelativeSegment, resolveInsideRoot } from "./path-guard.js";
import { MVU_BUNDLE_URL_RE, MVU_SCRIPT_IDENTITY_RE } from "./plugin-catalog.js";
import { redactSecrets } from "./redact.js";

export type HttpSubset = Pick<NoraHttpClient, "get" | "post" | "download">;

export const RESERVED_EXTENSION_NAMES = new Set([
  "nora-ui",
  "nora-ledger",
  "nora-story-ledger",
  "nora-mvu",
  "nora-shell",
  "nora-character-status",
  "js-slash-runner",
  "st-prompt-template",
  "advanced-preset",
  "regex",
  "memory",
  "tts",
  "translate",
  "vectors",
  "gallery",
  "quick-reply",
  "third-party",
  "attachments",
  "assets",
  "connection-manager",
  "token-counter",
]);

const ALWAYS_SENSITIVE_WORDS = new Set([
  "secret",
  "secrets",
  "password",
  "passwd",
  "passphrase",
  "credential",
  "credentials",
  "cookie",
  "cookies",
  "bearer",
  "authorization",
  "oauth",
  "auth",
  "jwt",
  "apikey",
  "apikeys",
  "authtoken",
  "accesstoken",
  "refreshtoken",
  "bearertoken",
  "sessiontoken",
  "csrftoken",
  "xsrftoken",
  "livewaretoken",
  "secretkey",
  "privatekey",
  "accesskey",
  "clientsecret",
  "secretid",
  "authheader",
  "authkey",
  "authpass",
  "authuser",
]);

const FLAT_SENSITIVE_COMPOUND_PATTERN =
  /(apikey|secret|password|passwd|passphrase|credential|cookie|bearer|authorization|authtoken|accesstoken|refreshtoken|privatekey|secretkey|oauth)/i;

const CREDENTIAL_QUALIFIER_WORDS = new Set([
  "api",
  "access",
  "refresh",
  "private",
  "signing",
  "encryption",
  "master",
  "client",
  "session",
  "csrf",
  "xsrf",
  "liveware",
  "bot",
  "webhook",
  "ssh",
  "gpg",
  "tls",
  "ssl",
]);

const LLM_TOKEN_CONTEXT_WORDS = new Set([
  "max",
  "min",
  "eos",
  "bos",
  "pad",
  "unk",
  "sep",
  "cls",
  "special",
  "ban",
  "bans",
  "banned",
  "budget",
  "count",
  "counts",
  "limit",
  "limits",
  "padding",
  "prob",
  "probability",
  "probabilities",
  "length",
  "size",
  "cost",
  "ratio",
  "rate",
  "speed",
  "window",
  "context",
  "prompt",
  "completion",
  "output",
  "input",
  "reply",
  "response",
  "reasoning",
  "thinking",
  "stop",
  "num",
  "total",
  "per",
  "message",
  "spaces",
  "bias",
  "logit",
  "target",
  "threshold",
  "chunk",
  "overlap",
  "reserve",
  "reserved",
  "overhead",
]);

const NON_SECRET_KEY_CONTEXT_WORDS = new Set([
  "hot",
  "shortcut",
  "word",
  "words",
  "secondary",
  "board",
  "map",
  "bind",
  "binds",
  "binding",
  "bindings",
  "code",
  "combo",
  "press",
  "down",
  "up",
  "sort",
  "group",
  "filter",
  "primary",
  "foreign",
  "display",
  "label",
  "index",
  "cache",
  "storage",
  "frame",
  "frames",
]);

const SENSITIVE_VALUE_PATTERN = /(?:\bsk-[A-Za-z0-9_-]{4,}|\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_.-]+|\bBearer\s+\S+)/i;

function splitKeyWords(rawKey: string): string[] {
  return String(rawKey || "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function asStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

export function assertConfirmed(_confirm: boolean | undefined): void {
  // Operator writes proceed directly with automatic pre-write rolling snapshots (01-iron-gate-removal).
  // The optional `confirm` parameter is retained for backward compatibility.
}

export function parseSettingsEnvelope(envelope: unknown): Record<string, unknown> {
  if (!isRecord(envelope)) throw new NoraRequestError("SillyTavern settings endpoint returned an invalid response.", "NORA_INVALID_RESPONSE");
  const raw = envelope.settings;
  if (typeof raw === "string") {
    const parsed = JSON.parse(raw);
    if (isRecord(parsed)) return parsed;
  } else if (isRecord(raw)) {
    return raw;
  }
  throw new NoraRequestError("SillyTavern settings payload is missing or invalid.", "NORA_INVALID_RESPONSE");
}

export async function readStSettings(
  http: Pick<NoraHttpClient, "post">,
): Promise<{ envelope: Record<string, unknown>; settings: Record<string, unknown> }> {
  const envelope = await http.post("/api/settings/get", {});
  const settings = parseSettingsEnvelope(envelope);
  return { envelope: envelope as Record<string, unknown>, settings };
}

export async function saveStSettings(
  http: Pick<NoraHttpClient, "post">,
  settings: Record<string, unknown>,
): Promise<void> {
  await http.post("/api/settings/save", settings);
}

const NON_CREDENTIAL_EXEMPT_KEYS = new Set([
  "vertexai_auth_mode",
]);

const CJK_SENSITIVE_KEY_PATTERN = /(?:密钥|秘钥|密码|访问令牌|私密令牌|鉴权令牌)/;
const CJK_LLM_TOKEN_CONTEXT_PATTERN = /(?:最大|最小|回复|输出|输入|上下文|数量|上限|长度|预算|限制|填充|计数|token数|tokens数)/i;
const CJK_CREDENTIAL_GUARD_PATTERN = /(?:令牌|密钥|秘钥|密码|鉴权|认证)/;

export function isSensitiveKeyName(key: string): boolean {
  const raw = String(key || "").trim();
  const normalizedExact = raw.toLowerCase();
  if (NON_CREDENTIAL_EXEMPT_KEYS.has(normalizedExact)) return false;

  if (CJK_SENSITIVE_KEY_PATTERN.test(raw)) return true;

  const words = splitKeyWords(raw);
  if (words.length === 0) return false;

  if (words.some((w) => ALWAYS_SENSITIVE_WORDS.has(w))) return true;
  const flat = words.join("");
  if (FLAT_SENSITIVE_COMPOUND_PATTERN.test(flat)) return true;

  const hasCredentialQualifier = words.some((w) => CREDENTIAL_QUALIFIER_WORDS.has(w));

  if (words.includes("token") || words.includes("tokens")) {
    if (hasCredentialQualifier) return true;
    if (words.some((w) => LLM_TOKEN_CONTEXT_WORDS.has(w))) return false;
    if (CJK_LLM_TOKEN_CONTEXT_PATTERN.test(raw) && !CJK_CREDENTIAL_GUARD_PATTERN.test(raw)) return false;
    return true;
  }

  if (words.includes("key") || words.includes("keys")) {
    if (hasCredentialQualifier) return true;
    return !(words.length > 1 && words.some((w) => NON_SECRET_KEY_CONTEXT_WORDS.has(w)));
  }

  return false;
}

export function assertNoSensitiveFields(value: unknown, currentPath = ""): void {
  if (typeof value === "string") {
    if (SENSITIVE_VALUE_PATTERN.test(value)) {
      throw new NoraRequestError(
        `Credential or secret value is strictly forbidden at '${currentPath || "value"}'.`,
        "NORA_SENSITIVE_FIELD_DENIED",
      );
    }
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      assertNoSensitiveFields(value[i], `${currentPath}[${i}]`);
    }
    return;
  }
  if (isRecord(value)) {
    for (const [k, v] of Object.entries(value)) {
      const nextPath = currentPath ? `${currentPath}.${k}` : k;
      if (isSensitiveKeyName(k)) {
        throw new NoraRequestError(
          `Sensitive credential field '${nextPath}' cannot be written through st-mcp.`,
          "NORA_SENSITIVE_FIELD_DENIED",
        );
      }
      assertNoSensitiveFields(v, nextPath);
    }
  }
}

export function stripEmptySensitivePlaceholders(
  value: unknown,
  currentPath = "",
  strippedKeys: string[] = [],
): { sanitized: unknown; strippedKeys: string[] } {
  if (Array.isArray(value)) {
    const sanitized = value.map(
      (item, idx) => stripEmptySensitivePlaceholders(item, `${currentPath}[${idx}]`, strippedKeys).sanitized,
    );
    return { sanitized, strippedKeys };
  }
  if (isRecord(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      const nextPath = currentPath ? `${currentPath}.${k}` : k;
      if (isSensitiveKeyName(k) && (v === "" || v === null || v === undefined)) {
        strippedKeys.push(nextPath);
        continue;
      }
      out[k] = stripEmptySensitivePlaceholders(v, nextPath, strippedKeys).sanitized;
    }
    return { sanitized: out, strippedKeys };
  }
  return { sanitized: value, strippedKeys };
}

export function stripSensitiveFields(
  value: unknown,
  currentPath = "",
  redactedKeys: string[] = [],
): { sanitized: unknown; redactedKeys: string[] } {
  if (typeof value === "string") {
    return { sanitized: redactSecrets(value), redactedKeys };
  }
  if (Array.isArray(value)) {
    const sanitized = value.map((item, idx) => stripSensitiveFields(item, `${currentPath}[${idx}]`, redactedKeys).sanitized);
    return { sanitized, redactedKeys };
  }
  if (isRecord(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      const nextPath = currentPath ? `${currentPath}.${k}` : k;
      if (isSensitiveKeyName(k)) {
        redactedKeys.push(nextPath);
        continue;
      }
      out[k] = stripSensitiveFields(v, nextPath, redactedKeys).sanitized;
    }
    return { sanitized: out, redactedKeys };
  }
  return { sanitized: value, redactedKeys };
}

export function maskSensitiveFields(
  value: unknown,
  extraSecrets?: readonly string[],
  currentPath = "",
  redactedKeys: string[] = [],
): { sanitized: unknown; redactedKeys: string[] } {
  if (typeof value === "string") {
    return { sanitized: redactSecrets(value, extraSecrets), redactedKeys };
  }
  if (Array.isArray(value)) {
    const sanitized = value.map(
      (item, idx) => maskSensitiveFields(item, extraSecrets, `${currentPath}[${idx}]`, redactedKeys).sanitized,
    );
    return { sanitized, redactedKeys };
  }
  if (isRecord(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      const nextPath = currentPath ? `${currentPath}.${k}` : k;
      if (isSensitiveKeyName(k)) {
        redactedKeys.push(nextPath);
        const isEmpty = v === "" || v === null || v === undefined;
        out[k] = isEmpty ? v : "<REDACTED>";
        continue;
      }
      out[k] = maskSensitiveFields(v, extraSecrets, nextPath, redactedKeys).sanitized;
    }
    return { sanitized: out, redactedKeys };
  }
  return { sanitized: value, redactedKeys };
}

export async function atomicWriteExportFile(
  stateRoot: string,
  fileName: string,
  data: Buffer | string,
): Promise<{ exportPath: string; bytes: number; sha256: string }> {
  const safeName = assertSafeRelativeSegment(fileName, "export fileName");
  const exportsDir = path.join(stateRoot, "exports");
  await fs.mkdir(exportsDir, { recursive: true, mode: 0o700 });
  const targetPath = await resolveInsideRoot(exportsDir, safeName, { mustExist: false, rejectSymlinkLeaf: true });
  const bytes = Buffer.isBuffer(data) ? data : Buffer.from(data, "utf8");
  const tmpPath = `${targetPath}.tmp-${process.pid}-${crypto.randomUUID()}`;
  const fh = await fs.open(tmpPath, "wx", 0o600);
  try {
    await fh.writeFile(bytes);
    await fh.sync();
  } finally {
    await fh.close();
  }
  try {
    await fs.rename(tmpPath, targetPath);
  } catch (error) {
    await fs.unlink(tmpPath).catch(() => {});
    throw error;
  }
  const sha256 = crypto.createHash("sha256").update(bytes).digest("hex");
  return { exportPath: targetPath, bytes: bytes.length, sha256 };
}

const FORBIDDEN_MERGE_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Pure plain-object deep merge: recursively merges nested plain objects while
 * keeping arrays verbatim (never converting arrays to indexed objects) and
 * ignoring prototype-pollution keys.
 */
export function deepMergePlainObjects(
  base: Record<string, unknown>,
  patch: Record<string, unknown>,
): Record<string, unknown> {
  const result: Record<string, unknown> = structuredClone(base);
  for (const [key, value] of Object.entries(patch)) {
    if (FORBIDDEN_MERGE_KEYS.has(key)) continue;
    if (Array.isArray(value)) {
      result[key] = structuredClone(value);
    } else if (isPlainObject(value) && isPlainObject(result[key])) {
      result[key] = deepMergePlainObjects(result[key] as Record<string, unknown>, value);
    } else {
      result[key] = structuredClone(value);
    }
  }
  return result;
}

/**
 * Non-connection Chat Completion preset keys mapped to their ST 1.20.1 `oai_settings`
 * counterparts (derived from ST `public/scripts/openai.js` `settingsToUpdate` where `is_connection === false`).
 * Connection/endpoint/model/secret keys are intentionally excluded so activating a preset
 * never overwrites user connection configuration or API keys.
 */
export const OPENAI_PRESET_TO_OAI_SETTINGS_MAP: Readonly<Record<string, string>> = Object.freeze({
  temperature: "temp_openai",
  frequency_penalty: "freq_pen_openai",
  presence_penalty: "pres_pen_openai",
  top_p: "top_p_openai",
  top_k: "top_k_openai",
  top_a: "top_a_openai",
  min_p: "min_p_openai",
  repetition_penalty: "repetition_penalty_openai",
  max_context_unlocked: "max_context_unlocked",
  openai_max_context: "openai_max_context",
  openai_max_tokens: "openai_max_tokens",
  stream_openai: "stream_openai",
  prompts: "prompts",
  prompt_order: "prompt_order",
  names_behavior: "names_behavior",
  send_if_empty: "send_if_empty",
  impersonation_prompt: "impersonation_prompt",
  new_chat_prompt: "new_chat_prompt",
  new_example_chat_prompt: "new_example_chat_prompt",
  continue_nudge_prompt: "continue_nudge_prompt",
  bias_preset_selected: "bias_preset_selected",
  wi_format: "wi_format",
  scenario_format: "scenario_format",
  personality_format: "personality_format",
  assistant_prefill: "assistant_prefill",
  assistant_impersonation: "assistant_impersonation",
  use_sysprompt: "use_sysprompt",
  squash_system_messages: "squash_system_messages",
  media_inlining: "media_inlining",
  inline_image_quality: "inline_image_quality",
  continue_prefill: "continue_prefill",
  continue_postfix: "continue_postfix",
  function_calling: "function_calling",
  tool_call_recurse_limit: "tool_call_recurse_limit",
  tool_reasoning_mode: "tool_reasoning_mode",
  show_thoughts: "show_thoughts",
  reasoning_effort: "reasoning_effort",
  custom_prompt_post_processing: "custom_prompt_post_processing",
  verbosity: "verbosity",
  enable_web_search: "enable_web_search",
  seed: "seed",
  n: "n",
  request_images: "request_images",
  request_image_aspect_ratio: "request_image_aspect_ratio",
  request_image_resolution: "request_image_resolution",
  extensions: "extensions",
});

export function buildOpenAiPresetOaiPatch(
  presetName: string,
  presetData: Record<string, unknown> | null,
): Record<string, unknown> {
  const patch: Record<string, unknown> = {
    preset_settings_openai: presetName,
  };
  if (!presetData) return patch;
  for (const [presetKey, oaiKey] of Object.entries(OPENAI_PRESET_TO_OAI_SETTINGS_MAP)) {
    if (presetData[presetKey] === undefined) continue;
    if (presetKey === "extensions") {
      if (isRecord(presetData.extensions)) {
        patch.extensions = stripSensitiveFields(presetData.extensions).sanitized;
      }
      continue;
    }
    patch[oaiKey] = structuredClone(presetData[presetKey]);
  }
  // Explicitly clear heavy-preset protocol/extension residues when omitted by target preset
  if (patch.extensions === undefined) patch.extensions = {};
  if (patch.function_calling === undefined) patch.function_calling = false;
  if (patch.custom_prompt_post_processing === undefined) patch.custom_prompt_post_processing = "";
  if (patch.assistant_prefill === undefined) patch.assistant_prefill = "";
  if (patch.assistant_impersonation === undefined) patch.assistant_impersonation = "";
  if (patch.continue_prefill === undefined) patch.continue_prefill = false;
  return patch;
}

export function extractOpenAiPresetFromOaiSettings(
  oaiSettings: Record<string, unknown>,
): Record<string, unknown> {
  const extracted: Record<string, unknown> = {};
  for (const [presetKey, oaiKey] of Object.entries(OPENAI_PRESET_TO_OAI_SETTINGS_MAP)) {
    if (oaiSettings[oaiKey] === undefined) continue;
    if (presetKey === "prompts" && (!Array.isArray(oaiSettings[oaiKey]) || (oaiSettings[oaiKey] as unknown[]).length === 0)) {
      continue;
    }
    if (presetKey === "prompt_order" && (!Array.isArray(oaiSettings[oaiKey]) || (oaiSettings[oaiKey] as unknown[]).length === 0)) {
      continue;
    }
    if (presetKey === "extensions") {
      if (isRecord(oaiSettings.extensions)) {
        extracted.extensions = stripSensitiveFields(oaiSettings.extensions).sanitized;
      }
      continue;
    }
    extracted[presetKey] = structuredClone(oaiSettings[oaiKey]);
  }
  return extracted;
}

export interface TavernHelperScriptButton {
  name: string;
  visible: boolean;
}

export interface TavernHelperScriptButtonPatch {
  name: string;
  visible: boolean;
}

export interface TavernHelperScriptItemPatch {
  id?: string;
  name?: string;
  enabled?: boolean;
  upsert?: boolean;
  content?: string;
  info?: string;
  buttonEnabled?: boolean;
  buttons?: TavernHelperScriptButtonPatch[];
}

export interface TavernHelperScriptButtonChange {
  name: string;
  beforeVisible: boolean;
  afterVisible: boolean;
}

export interface TavernHelperScriptPatchChange {
  id: string;
  name: string;
  beforeEnabled: boolean;
  afterEnabled: boolean;
  created?: boolean;
  contentUpdated?: boolean;
  beforeButtonEnabled?: boolean;
  afterButtonEnabled?: boolean;
  buttonChanges?: TavernHelperScriptButtonChange[];
  afterButtons?: TavernHelperScriptButton[];
}

export interface TavernHelperScriptInfo {
  id: string;
  name: string;
  enabled: boolean;
  buttonEnabled: boolean;
  buttons: TavernHelperScriptButton[];
  content: string;
  contentChars: number;
  folder?: string;
  sourceKey: "tavern_helper" | "TavernHelper_scripts";
  raw: Record<string, unknown>;
}

export type CardProfileKind = "heavy-frontend" | "regex" | "standard";

export interface CardProfileClassification {
  cardProfile: CardProfileKind;
  hasCharacterRegex: boolean;
  regexScriptCount: number;
  hasHeavyFrontendRegex: boolean;
  heavyFrontendRegexCount: number;
  hasTavernHelperScripts: boolean;
  tavernHelperScriptCount: number;
  worldbookEntryCount: number;
  regexScripts: Record<string, unknown>[];
  heavyFrontendRegexScripts: Record<string, unknown>[];
  tavernHelperScripts: TavernHelperScriptInfo[];
}

export interface CardRuntimeBlockingIssue {
  code: string;
  message: string;
  fixAction?: string;
}

export interface CardRuntimeReadiness {
  cardProfile: CardProfileKind;
  hasCharacterRegex: boolean;
  hasHeavyFrontendRegex: boolean;
  hasTavernHelperScripts: boolean;
  regexAllowed: boolean | null;
  tavernHelperInstalled: boolean | null;
  tavernHelperEnabled: boolean | null;
  tavernHelperRenderEnabled: boolean | null;
  tavernHelperGlobalScriptsEnabled: boolean | null;
  tavernHelperCharacterScriptAllowed: boolean | null;
  tavernHelperPopupDismissed: boolean | null;
  inGroups: string[];
  blockingIssues: CardRuntimeBlockingIssue[];
}

export interface EnsureCardRuntimeAllowedOptions {
  allowRegex?: boolean;
  allowTavernHelperScripts?: boolean;
}

export interface EnsureCardRuntimeAllowedResult {
  avatar: string;
  changed: boolean;
  regexAllowed: boolean;
  regexAdded: boolean;
  tavernHelperScriptAllowed: boolean;
  tavernHelperScriptAdded: boolean;
  tavernHelperPopupAdded: boolean;
  tavernHelperRenderEnabled: boolean;
  tavernHelperGlobalScriptsEnabled: boolean;
}

export interface ProtectedHeavyFrontendScriptViolation {
  id: string;
  scriptName: string;
  reason: "deleted" | "disabled" | "replaced_with_non_heavy_frontend";
  beforeReplaceChars: number;
  afterReplaceChars?: number;
}

export interface AssertHeavyFrontendRegexMutationOptions {
  beforeScripts: readonly Record<string, unknown>[];
  afterScripts: readonly Record<string, unknown>[];
  allowDisableHeavyFrontend?: boolean;
  runtimeReadiness?: CardRuntimeReadiness | null;
}

const HEAVY_FRONTEND_HTML_PATTERN = /<(?:!doctype|html|script|style|div|iframe)\b/i;

function stripPngSuffix(value: string): string {
  return value.replace(/\.png$/i, "");
}

export type WorldbookCharacterFilterType = "character" | "tag" | "persona";
export type WorldbookCharacterFilterState = "oneOf" | "required" | "excluded";

export interface WorldbookCharacterFilterItem {
  type: WorldbookCharacterFilterType;
  name: string;
  state: WorldbookCharacterFilterState;
}

export type WorldbookCharacterFilterInput =
  | WorldbookCharacterFilterItem[]
  | {
    isExclude?: boolean;
    names?: string[];
    tags?: string[];
  };

const VALID_WORLDBOOK_FILTER_TYPES = new Set<WorldbookCharacterFilterType>(["character", "tag", "persona"]);
const VALID_WORLDBOOK_FILTER_STATES = new Set<WorldbookCharacterFilterState>(["oneOf", "required", "excluded"]);

function normalizeWorldbookFilterEntityName(type: WorldbookCharacterFilterType, rawName: string): string {
  const trimmed = rawName.trim();
  if (!trimmed) return "";
  // Upstream ST 1.20.1 stores character names without .png, while persona avatar IDs KEEP *.png verbatim!
  return type === "character" ? stripPngSuffix(trimmed) : trimmed;
}

/**
 * Pure ST 1.20.1 `world-info-character-filter.js` normalizer:
 * - Accepts 1.20.1 three-state array `Array<{ type, name, state }>` (dedupes `(type, name)`, strips `.png` ONLY on `type === "character"`, keeps `*.png` on `type === "persona"`).
 * - Accepts legacy 1.19 `{ isExclude?, names?, tags? }` object and migrates identically to ST 1.20.1 `migrateCharacterFilter`.
 */
export function normalizeWorldbookCharacterFilter(raw: unknown): WorldbookCharacterFilterItem[] {
  const out: WorldbookCharacterFilterItem[] = [];
  const seen = new Set<string>();

  const pushItem = (
    type: WorldbookCharacterFilterType,
    rawName: string,
    state: WorldbookCharacterFilterState,
  ): void => {
    const name = normalizeWorldbookFilterEntityName(type, rawName);
    if (!name) return;
    const dedupeKey = `${type}\0${name}`;
    if (seen.has(dedupeKey)) return;
    seen.add(dedupeKey);
    out.push({ type, name, state });
  };

  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (!isRecord(item)) continue;
      if (typeof item.type !== "string" || !VALID_WORLDBOOK_FILTER_TYPES.has(item.type as WorldbookCharacterFilterType)) {
        continue;
      }
      if (typeof item.name !== "string") continue;
      const type = item.type as WorldbookCharacterFilterType;
      const state: WorldbookCharacterFilterState =
        typeof item.state === "string" && VALID_WORLDBOOK_FILTER_STATES.has(item.state as WorldbookCharacterFilterState)
          ? (item.state as WorldbookCharacterFilterState)
          : (item.exclude === true ? "excluded" : "oneOf");
      pushItem(type, item.name, state);
    }
    return out;
  }

  if (isRecord(raw)) {
    const names = Array.isArray(raw.names) ? asStringArray(raw.names).map((n) => n.trim()).filter(Boolean) : [];
    const tags = Array.isArray(raw.tags) ? asStringArray(raw.tags).map((t) => t.trim()).filter(Boolean) : [];
    const isExclude = Boolean(raw.isExclude);

    if (isExclude) {
      for (const name of names) pushItem("character", name, "excluded");
      for (const tag of tags) pushItem("tag", tag, "excluded");
    } else if (names.length > 0 && tags.length > 0) {
      // Upstream ST 1.20.1 migrateCharacterFilter: names -> oneOf, tags -> required (preserves AND between groups)
      for (const name of names) pushItem("character", name, "oneOf");
      for (const tag of tags) pushItem("tag", tag, "required");
    } else {
      for (const name of names) pushItem("character", name, "oneOf");
      for (const tag of tags) pushItem("tag", tag, "oneOf");
    }
  }

  return out;
}

function isValidCharacterCardResponse(value: unknown): value is Record<string, unknown> {
  if (!isRecord(value)) return false;
  if (value.error === true) return false;
  if (typeof value.error === "string" && Object.keys(value).length <= 2) return false;
  return true;
}

function matchCharacterAvatarFromList(all: unknown, query: string): string {
  const entries = Array.isArray(all)
    ? all.filter((item): item is Record<string, unknown> => isRecord(item) && typeof item.avatar === "string" && item.avatar.trim().length > 0)
    : [];

  const needleLower = query.toLowerCase();
  const needleStemLower = stripPngSuffix(query).toLowerCase();

  const dedupeAvatars = (list: Record<string, unknown>[]): string[] => {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const item of list) {
      const av = String(item.avatar).trim();
      if (av && !seen.has(av)) {
        seen.add(av);
        out.push(av);
      }
    }
    return out;
  };

  const resolveTier = (matches: string[]): string | null => {
    if (matches.length === 1) return matches[0];
    if (matches.length > 1) {
      throw new NoraRequestError(
        `Multiple characters match '${query}': ${matches.join(", ")}. Specify the exact .png avatar filename.`,
        "NORA_CHARACTER_AMBIGUOUS",
        null,
        "rejected",
        { query, candidates: matches },
      );
    }
    return null;
  };

  // Tier 1: exact avatar filename (case-insensitive)
  const exactMatches = dedupeAvatars(
    entries.filter((e) => String(e.avatar).trim().toLowerCase() === needleLower),
  );
  const tier1 = resolveTier(exactMatches);
  if (tier1) return tier1;

  // Tier 2: avatar stem without .png (case-insensitive)
  const stemMatches = dedupeAvatars(
    entries.filter((e) => stripPngSuffix(String(e.avatar).trim()).toLowerCase() === needleStemLower),
  );
  const tier2 = resolveTier(stemMatches);
  if (tier2) return tier2;

  // Tier 3: character display name (case-insensitive)
  const nameMatches = dedupeAvatars(
    entries.filter((e) => {
      const topName = typeof e.name === "string" ? e.name.trim().toLowerCase() : "";
      const dataName = isRecord(e.data) && typeof e.data.name === "string" ? e.data.name.trim().toLowerCase() : "";
      return topName === needleLower || dataName === needleLower;
    }),
  );
  const tier3 = resolveTier(nameMatches);
  if (tier3) return tier3;

  throw new NoraRequestError(
    `Character '${query}' not found.`,
    "NORA_CHARACTER_NOT_FOUND",
    null,
    "rejected",
    { query },
  );
}

/**
 * Resolve a character avatar reference to its canonical `.png` filename.
 * Fast path: exact `.png` inputs return immediately with zero extra HTTP requests.
 */
export async function resolveCharacterAvatar(
  http: Pick<NoraHttpClient, "post">,
  rawAvatar: string,
): Promise<string> {
  const safeInput = assertSafeRelativeSegment(String(rawAvatar ?? "").trim(), "avatar");
  if (safeInput.toLowerCase().endsWith(".png")) {
    return safeInput;
  }
  const all = await http.post("/api/characters/all", {});
  return matchCharacterAvatarFromList(all, safeInput);
}

/**
 * Fetch a SillyTavern character card with unified `.png`/name tolerance.
 * Fast path: exact `.png` calls `/api/characters/get` directly (zero extra requests).
 * On missing `.png` or direct lookup failure (404 / non-JSON error page), falls back
 * to `/api/characters/all` matching exact avatar -> stem -> character name.
 */
export async function fetchCharacterCard(
  http: Pick<NoraHttpClient, "post">,
  rawAvatar: string,
): Promise<{ avatar: string; card: Record<string, unknown> }> {
  const safeInput = assertSafeRelativeSegment(String(rawAvatar ?? "").trim(), "avatar");
  if (safeInput.toLowerCase().endsWith(".png")) {
    try {
      const direct = await http.post("/api/characters/get", { avatar_url: safeInput });
      if (isValidCharacterCardResponse(direct)) {
        const canonical = typeof direct.avatar === "string" && direct.avatar.trim().toLowerCase() === safeInput.toLowerCase()
          ? direct.avatar.trim()
          : safeInput;
        return { avatar: canonical, card: direct };
      }
    } catch {
      // Fall back to /api/characters/all below
    }

    let all: unknown;
    try {
      all = await http.post("/api/characters/all", {});
    } catch {
      throw new NoraRequestError(
        `Character '${safeInput}' not found.`,
        "NORA_CHARACTER_NOT_FOUND",
        null,
        "rejected",
        { query: safeInput },
      );
    }
    const resolved = matchCharacterAvatarFromList(all, safeInput);
    if (resolved === safeInput) {
      throw new NoraRequestError(
        `Character '${safeInput}' not found.`,
        "NORA_CHARACTER_NOT_FOUND",
        null,
        "rejected",
        { query: safeInput },
      );
    }
    let fallbackCard: unknown;
    try {
      fallbackCard = await http.post("/api/characters/get", { avatar_url: resolved });
    } catch {
      throw new NoraRequestError(
        `Character '${resolved}' not found.`,
        "NORA_CHARACTER_NOT_FOUND",
        null,
        "rejected",
        { query: safeInput },
      );
    }
    if (!isValidCharacterCardResponse(fallbackCard)) {
      throw new NoraRequestError(
        `Character '${resolved}' not found.`,
        "NORA_CHARACTER_NOT_FOUND",
        null,
        "rejected",
        { query: safeInput },
      );
    }
    return { avatar: resolved, card: fallbackCard };
  }

  const all = await http.post("/api/characters/all", {});
  const resolved = matchCharacterAvatarFromList(all, safeInput);
  let card: unknown;
  try {
    card = await http.post("/api/characters/get", { avatar_url: resolved });
  } catch {
    throw new NoraRequestError(
      `Character '${resolved}' not found.`,
      "NORA_CHARACTER_NOT_FOUND",
      null,
      "rejected",
      { query: safeInput },
    );
  }
  if (!isValidCharacterCardResponse(card)) {
    throw new NoraRequestError(
      `Character '${resolved}' not found.`,
      "NORA_CHARACTER_NOT_FOUND",
      null,
      "rejected",
      { query: safeInput },
    );
  }
  return { avatar: resolved, card };
}

const MAX_TAVERN_HELPER_SCRIPT_BUTTONS = 20;

function extractScriptButtonsMeta(
  scriptObj: Record<string, unknown>,
  wrapperItem?: Record<string, unknown>,
): { buttonEnabled: boolean; buttons: TavernHelperScriptButton[] } {
  const rawButton = isRecord(scriptObj.button)
    ? scriptObj.button
    : (wrapperItem && isRecord(wrapperItem.button) ? wrapperItem.button : null);
  const buttonEnabled = Boolean(rawButton && rawButton.enabled !== false);
  const rawButtons = rawButton && Array.isArray(rawButton.buttons) ? rawButton.buttons : [];
  const buttons: TavernHelperScriptButton[] = [];
  for (const btn of rawButtons) {
    if (buttons.length >= MAX_TAVERN_HELPER_SCRIPT_BUTTONS) break;
    if (!isRecord(btn)) continue;
    const btnName = typeof btn.name === "string" ? btn.name.trim() : "";
    if (!btnName) continue;
    buttons.push({
      name: btnName,
      visible: btn.visible !== false,
    });
  }
  return { buttonEnabled, buttons };
}

function collectTavernHelperNodes(
  items: unknown,
  sourceKey: "tavern_helper" | "TavernHelper_scripts",
  out: TavernHelperScriptInfo[],
  folder?: string,
  depth = 0,
  parentEnabled = true,
): void {
  if (!Array.isArray(items) || depth > 16) return;
  for (const item of items) {
    if (!isRecord(item)) continue;
    const itemType = item.type;
    if (itemType === "folder") {
      const seg = typeof item.name === "string" && item.name.trim()
        ? item.name.trim()
        : (typeof item.title === "string" && item.title.trim() ? item.title.trim() : "folder");
      const nextFolder = folder ? `${folder}/${seg}` : seg;
      const folderSelfEnabled = item.disabled === true
        ? false
        : (item.enabled !== undefined ? item.enabled !== false : true);
      const nextParentEnabled = parentEnabled && folderSelfEnabled;
      collectTavernHelperNodes(item.scripts, sourceKey, out, nextFolder, depth + 1, nextParentEnabled);
      collectTavernHelperNodes(item.value, sourceKey, out, nextFolder, depth + 1, nextParentEnabled);
      continue;
    }

    let scriptObj: Record<string, unknown> | null = null;
    let wrapperDisabled = false;
    if (itemType === "script" && isRecord(item.value)) {
      scriptObj = item.value;
      wrapperDisabled = item.disabled === true || item.enabled === false;
    } else if (itemType === "script" || "content" in item || "enabled" in item || "script" in item) {
      scriptObj = item;
    }
    if (!scriptObj) continue;

    const rawId = typeof scriptObj.id === "string" && scriptObj.id.trim()
      ? scriptObj.id.trim()
      : (typeof item.id === "string" && item.id.trim()
        ? item.id.trim()
        : (typeof scriptObj.uuid === "string" && scriptObj.uuid.trim()
          ? scriptObj.uuid.trim()
          : `script-${out.length}`));
    const rawName = typeof scriptObj.name === "string" && scriptObj.name.trim()
      ? scriptObj.name.trim()
      : (typeof item.name === "string" && item.name.trim()
        ? item.name.trim()
        : (typeof scriptObj.scriptName === "string" && scriptObj.scriptName.trim()
          ? scriptObj.scriptName.trim()
          : rawId));
    const selfEnabled = scriptObj.disabled === true
      ? false
      : (scriptObj.enabled !== undefined
        ? scriptObj.enabled !== false
        : item.enabled !== false);
    const enabled = parentEnabled && !wrapperDisabled && selfEnabled;
    const content = typeof scriptObj.content === "string"
      ? scriptObj.content
      : (typeof scriptObj.script === "string" ? scriptObj.script : "");
    const { buttonEnabled, buttons } = extractScriptButtonsMeta(scriptObj, item);

    out.push({
      id: rawId,
      name: rawName,
      enabled,
      buttonEnabled,
      buttons,
      content,
      contentChars: content.length,
      ...(folder ? { folder } : {}),
      sourceKey,
      raw: scriptObj,
    });
  }
}

/**
 * Extract Tavern Helper (JS-Slash-Runner) scripts across all 3 upstream storage
 * formats (object `{ scripts }`, tuple array `[["scripts", ...]]`, legacy
 * `TavernHelper_scripts`) including arbitrarily nested `folder` trees.
 */
export function extractTavernHelperScripts(extensions: unknown): TavernHelperScriptInfo[] {
  if (!isRecord(extensions)) return [];
  const out: TavernHelperScriptInfo[] = [];

  if (Object.prototype.hasOwnProperty.call(extensions, "tavern_helper")) {
    const helper = extensions.tavern_helper;
    if (isRecord(helper)) {
      collectTavernHelperNodes(helper.scripts, "tavern_helper", out);
    } else if (Array.isArray(helper)) {
      for (const entry of helper) {
        if (Array.isArray(entry) && entry.length >= 2 && entry[0] === "scripts") {
          collectTavernHelperNodes(entry[1], "tavern_helper", out);
        }
      }
    }
  }

  if (out.length === 0 && Array.isArray(extensions.TavernHelper_scripts)) {
    collectTavernHelperNodes(extensions.TavernHelper_scripts, "TavernHelper_scripts", out);
  }

  return out;
}

export function extractGlobalTavernHelperScripts(rawHelper: unknown): TavernHelperScriptInfo[] {
  if (!isRecord(rawHelper)) return [];
  const thScript = isRecord(rawHelper.script) ? rawHelper.script : null;
  const nodes = thScript && Array.isArray(thScript.scripts)
    ? thScript.scripts
    : (Array.isArray(rawHelper.scripts) ? rawHelper.scripts : []);
  return extractTavernHelperScripts({ tavern_helper: { scripts: nodes } });
}

export function isMvuTavernHelperScript(script: Pick<TavernHelperScriptInfo, "name" | "content">): boolean {
  return MVU_SCRIPT_IDENTITY_RE.test(script.content || "") || MVU_SCRIPT_IDENTITY_RE.test(script.name || "");
}

export interface GlobalMvuScriptStatus {
  found: boolean;
  enabled: boolean;
  jsrDisabled: boolean;
  globalSwitchEnabled: boolean;
  matchedScripts: TavernHelperScriptInfo[];
}

export function inspectGlobalMvuScriptStatus(
  extSettings: Record<string, unknown>,
  disabledSet: Set<string>,
): GlobalMvuScriptStatus {
  const jsrDisabled = disabledSet.has("third-party/js-slash-runner") || disabledSet.has("js-slash-runner");
  const rawTh = isRecord(extSettings.tavern_helper) ? extSettings.tavern_helper : null;
  const thScript = rawTh && isRecord(rawTh.script) ? rawTh.script : null;
  let globalSwitchEnabled = true;
  if (thScript) {
    if (thScript.enabled === false) {
      globalSwitchEnabled = false;
    } else if (isRecord(thScript.enabled) && thScript.enabled.global === false) {
      globalSwitchEnabled = false;
    }
  }
  const matchedScripts = extractGlobalTavernHelperScripts(rawTh).filter(isMvuTavernHelperScript);
  const found = matchedScripts.length > 0;
  const enabled = found && !jsrDisabled && globalSwitchEnabled && matchedScripts.some((s) => s.enabled);
  return {
    found,
    enabled,
    jsrDisabled,
    globalSwitchEnabled,
    matchedScripts,
  };
}

export function validateTavernHelperScriptItemPatches(
  patches: readonly TavernHelperScriptItemPatch[],
  options: { allowUpsert?: boolean } = {},
): void {
  for (const patch of patches) {
    if (patch.upsert === true && options.allowUpsert === false) {
      throw new NoraRequestError(
        "upsert is only supported for global tavern_helper scripts.",
        "NORA_INVALID_ARGUMENT",
      );
    }
    if ((!patch.id || !patch.id.trim()) && (!patch.name || !patch.name.trim())) {
      throw new NoraRequestError(
        "Each script patch entry must provide 'id' or 'name'.",
        "NORA_INVALID_ARGUMENT",
      );
    }
    const hasEnabled = patch.enabled !== undefined;
    const hasButtonEnabled = patch.buttonEnabled !== undefined;
    const hasButtons = Array.isArray(patch.buttons) && patch.buttons.length > 0;
    const hasContent = patch.content !== undefined;
    const hasInfo = patch.info !== undefined;
    const isUpsert = patch.upsert === true;
    if (!hasEnabled && !hasButtonEnabled && !hasButtons && !hasContent && !hasInfo && !isUpsert) {
      throw new NoraRequestError(
        "Each script patch entry must provide at least one of 'enabled', 'buttonEnabled', 'buttons', 'content', 'info', or 'upsert'.",
        "NORA_INVALID_ARGUMENT",
      );
    }
    if (hasContent && typeof patch.content !== "string") {
      throw new NoraRequestError("Script patch 'content' must be a string.", "NORA_INVALID_ARGUMENT");
    }
    if (hasInfo && typeof patch.info !== "string") {
      throw new NoraRequestError("Script patch 'info' must be a string.", "NORA_INVALID_ARGUMENT");
    }
    if (Array.isArray(patch.buttons)) {
      for (const btn of patch.buttons) {
        if (!btn || typeof btn.name !== "string" || !btn.name.trim()) {
          throw new NoraRequestError(
            "Each script button patch entry must provide a non-empty 'name'.",
            "NORA_INVALID_ARGUMENT",
          );
        }
      }
    }
  }
}

function extractHttpUrlsFromScriptContent(content: string): string[] {
  const matches = content.match(/https?:\/\/[^\s'"`)]+/gi);
  if (!matches) return [];
  return [...new Set(matches.map((u) => u.trim().toLowerCase()))];
}

function patchTavernHelperNodeList(
  nodes: unknown,
  patch: TavernHelperScriptItemPatch,
  matchMode: "exact" | "insensitive" | "bundle",
  changes: TavernHelperScriptPatchChange[],
  depth = 0,
  parentEnabled = true,
): number {
  if (!Array.isArray(nodes) || depth > 16) return 0;
  let hitCount = 0;
  const wantId = patch.id ? patch.id.trim() : "";
  const wantName = patch.name ? patch.name.trim() : "";
  const wantIdLower = wantId.toLowerCase();
  const wantNameLower = wantName.toLowerCase();
  const wantEnable = patch.enabled === true || (patch.upsert === true && patch.enabled !== false);
  const patchContent = typeof patch.content === "string" ? patch.content : "";
  const patchBundleUrls = matchMode === "bundle" && patchContent
    ? extractHttpUrlsFromScriptContent(patchContent)
    : [];
  const patchIsMvuBundle = matchMode === "bundle" && Boolean(
    (patchContent && MVU_BUNDLE_URL_RE.test(patchContent))
    || (wantName && MVU_SCRIPT_IDENTITY_RE.test(wantName)),
  );

  for (const item of nodes) {
    if (!isRecord(item)) continue;
    if (item.type === "folder") {
      const folderSelfEnabled = item.disabled === true
        ? false
        : (item.enabled !== undefined ? item.enabled !== false : true);
      const nextParentEnabled = parentEnabled && folderSelfEnabled;
      const folderHits = patchTavernHelperNodeList(item.scripts, patch, matchMode, changes, depth + 1, nextParentEnabled)
        + patchTavernHelperNodeList(item.value, patch, matchMode, changes, depth + 1, nextParentEnabled);
      if (folderHits > 0 && wantEnable) {
        item.enabled = true;
        if (Object.prototype.hasOwnProperty.call(item, "disabled")) {
          item.disabled = false;
        }
      }
      hitCount += folderHits;
      continue;
    }

    let scriptObj: Record<string, unknown> | null = null;
    let isWrapped = false;
    if (item.type === "script" && isRecord(item.value)) {
      scriptObj = item.value;
      isWrapped = true;
    } else if (item.type === "script" || "content" in item || "enabled" in item || "script" in item) {
      scriptObj = item;
    }
    if (!scriptObj) continue;

    const ids = [scriptObj.id, item.id, scriptObj.uuid]
      .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
      .map((v) => v.trim());
    const names = [scriptObj.name, item.name, scriptObj.scriptName]
      .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
      .map((v) => v.trim());
    const existingContent = typeof scriptObj.content === "string"
      ? scriptObj.content
      : (typeof scriptObj.script === "string" ? scriptObj.script : "");

    let matched = false;
    if (matchMode === "bundle") {
      const existingLower = existingContent.toLowerCase();
      const matchedByUrl = patchBundleUrls.some((url) => existingLower.includes(url));
      const matchedByMvu = patchIsMvuBundle && (
        MVU_BUNDLE_URL_RE.test(existingContent)
        || MVU_SCRIPT_IDENTITY_RE.test(existingContent)
        || names.some((n) => MVU_SCRIPT_IDENTITY_RE.test(n))
      );
      matched = matchedByUrl || matchedByMvu;
    } else {
      const exactOnly = matchMode === "exact";
      const idMatches = !wantId || (exactOnly
        ? ids.includes(wantId)
        : ids.some((v) => v.toLowerCase() === wantIdLower));
      const nameMatches = !wantName || (exactOnly
        ? names.includes(wantName)
        : names.some((v) => v.toLowerCase() === wantNameLower));
      matched = idMatches && nameMatches;
    }
    if (!matched) continue;

    const scriptId = ids[0] || names[0] || "script";
    const scriptName = names[0] || ids[0] || "script";
    const wrapperDisabled = isWrapped && (item.disabled === true || item.enabled === false);
    const selfBeforeEnabled = scriptObj.disabled === true
      ? false
      : (scriptObj.enabled !== undefined
        ? scriptObj.enabled !== false
        : item.enabled !== false);
    const beforeEnabled = parentEnabled && !wrapperDisabled && selfBeforeEnabled;
    const beforeBtnMeta = extractScriptButtonsMeta(scriptObj, item);

    // Validate & resolve button targets BEFORE mutating
    const existingBtnObj = isRecord(scriptObj.button) ? scriptObj.button : null;
    const existingButtonsArr = existingBtnObj && Array.isArray(existingBtnObj.buttons)
      ? existingBtnObj.buttons.filter(isRecord)
      : [];
    const availableButtons = existingButtonsArr
      .map((b) => (typeof b.name === "string" ? b.name.trim() : ""))
      .filter(Boolean);

    const resolvedButtonMatches: Array<{ targetBtns: Record<string, unknown>[]; patchBtn: TavernHelperScriptButtonPatch }> = [];
    if (Array.isArray(patch.buttons) && patch.buttons.length > 0) {
      for (const patchBtn of patch.buttons) {
        const wantBtn = patchBtn.name.trim();
        const wantBtnLower = wantBtn.toLowerCase();
        let matchedBtns = existingButtonsArr.filter(
          (b) => typeof b.name === "string" && b.name.trim() === wantBtn,
        );
        if (matchedBtns.length === 0) {
          matchedBtns = existingButtonsArr.filter(
            (b) => typeof b.name === "string" && b.name.trim().toLowerCase() === wantBtnLower,
          );
        }
        if (matchedBtns.length === 0) {
          throw new NoraRequestError(
            `Script button '${wantBtn}' not found on script '${scriptName}'.`,
            "NORA_SCRIPT_BUTTON_NOT_FOUND",
            null,
            "rejected",
            {
              scriptId,
              scriptName,
              missingButton: wantBtn,
              availableButtons,
            },
          );
        }
        resolvedButtonMatches.push({ targetBtns: matchedBtns, patchBtn });
      }
    }

    // Apply enabled toggle
    const targetEnabled = patch.enabled !== undefined
      ? patch.enabled
      : (patch.upsert === true ? true : undefined);
    if (targetEnabled !== undefined) {
      scriptObj.enabled = targetEnabled;
      if (Object.prototype.hasOwnProperty.call(scriptObj, "disabled")) {
        scriptObj.disabled = !targetEnabled;
      }
      if (isWrapped) {
        if (Object.prototype.hasOwnProperty.call(item, "enabled") || targetEnabled === true) {
          item.enabled = targetEnabled;
        }
        if (Object.prototype.hasOwnProperty.call(item, "disabled")) {
          item.disabled = !targetEnabled;
        }
      }
    }

    // Apply optional content & info updates
    let contentUpdated = false;
    if (patch.content !== undefined) {
      if (Object.prototype.hasOwnProperty.call(scriptObj, "script") && !Object.prototype.hasOwnProperty.call(scriptObj, "content")) {
        scriptObj.script = patch.content;
      } else {
        scriptObj.content = patch.content;
      }
      contentUpdated = true;
    }
    if (patch.info !== undefined) {
      scriptObj.info = patch.info;
    }

    // Apply button visibility & button.enabled updates in-place
    const buttonChanges: TavernHelperScriptButtonChange[] = [];
    if (resolvedButtonMatches.length > 0) {
      for (const { targetBtns, patchBtn } of resolvedButtonMatches) {
        for (const btnObj of targetBtns) {
          const beforeVisible = btnObj.visible !== false;
          btnObj.visible = patchBtn.visible;
          buttonChanges.push({
            name: typeof btnObj.name === "string" ? btnObj.name.trim() : patchBtn.name.trim(),
            beforeVisible,
            afterVisible: patchBtn.visible,
          });
        }
      }
    }

    const anyTurnedVisible = Array.isArray(patch.buttons) && patch.buttons.some((b) => b.visible === true);
    if (patch.buttonEnabled !== undefined) {
      if (!isRecord(scriptObj.button)) {
        scriptObj.button = { enabled: patch.buttonEnabled, buttons: [] };
      } else {
        scriptObj.button.enabled = patch.buttonEnabled;
      }
    } else if (anyTurnedVisible && isRecord(scriptObj.button)) {
      scriptObj.button.enabled = true;
    }

    const afterEnabled = targetEnabled !== undefined ? targetEnabled : beforeEnabled;
    const afterBtnMeta = extractScriptButtonsMeta(scriptObj, item);
    const touchedButtons = patch.buttonEnabled !== undefined || (Array.isArray(patch.buttons) && patch.buttons.length > 0);

    changes.push({
      id: scriptId,
      name: scriptName,
      beforeEnabled,
      afterEnabled,
      ...(contentUpdated ? { contentUpdated: true } : {}),
      ...(touchedButtons
        ? {
          beforeButtonEnabled: beforeBtnMeta.buttonEnabled,
          afterButtonEnabled: afterBtnMeta.buttonEnabled,
          buttonChanges,
          afterButtons: afterBtnMeta.buttons,
        }
        : {}),
    });
    hitCount += 1;
  }
  return hitCount;
}

/**
 * Unified lossless in-place patch primitive for character / preset `extensions`
 * carrying `tavern_helper` (object `{ scripts }` or 2D tuple `[["scripts", ...]]`)
 * and/or legacy `TavernHelper_scripts`, including arbitrarily nested `folder` trees.
 * Tracks which carrier key(s) were actually mutated so dual-key coexistence writes back cleanly.
 */
export function patchTavernHelperExtensions(
  workingExts: Record<string, unknown>,
  patches: readonly TavernHelperScriptItemPatch[],
  options: { notFoundCode: string; targetLabel: string },
): {
  changes: TavernHelperScriptPatchChange[];
  touchedKeys: Set<"tavern_helper" | "TavernHelper_scripts">;
} {
  validateTavernHelperScriptItemPatches(patches, { allowUpsert: false });
  const availableScripts = extractTavernHelperScripts(workingExts);
  const changes: TavernHelperScriptPatchChange[] = [];
  const touchedKeys = new Set<"tavern_helper" | "TavernHelper_scripts">();

  const applyOne = (patch: TavernHelperScriptItemPatch, exactOnly: boolean): number => {
    const mode = exactOnly ? "exact" : "insensitive";
    let hits = 0;
    if (Object.prototype.hasOwnProperty.call(workingExts, "tavern_helper")) {
      const helper = workingExts.tavern_helper;
      if (isRecord(helper) && Array.isArray(helper.scripts)) {
        const n = patchTavernHelperNodeList(helper.scripts, patch, mode, changes);
        if (n > 0) {
          touchedKeys.add("tavern_helper");
          hits += n;
        }
      } else if (Array.isArray(helper)) {
        for (const entry of helper) {
          if (Array.isArray(entry) && entry.length >= 2 && entry[0] === "scripts" && Array.isArray(entry[1])) {
            const n = patchTavernHelperNodeList(entry[1], patch, mode, changes);
            if (n > 0) {
              touchedKeys.add("tavern_helper");
              hits += n;
            }
          }
        }
      }
    }
    if (hits === 0 && Array.isArray(workingExts.TavernHelper_scripts)) {
      const n = patchTavernHelperNodeList(workingExts.TavernHelper_scripts, patch, mode, changes);
      if (n > 0) {
        touchedKeys.add("TavernHelper_scripts");
        hits += n;
      }
    }
    return hits;
  };

  const missing: Array<{ id?: string; name?: string }> = [];
  for (const patch of patches) {
    let hits = applyOne(patch, true);
    if (hits === 0) {
      hits = applyOne(patch, false);
    }
    if (hits === 0) {
      missing.push({
        ...(patch.id ? { id: patch.id } : {}),
        ...(patch.name ? { name: patch.name } : {}),
      });
    }
  }

  if (missing.length > 0) {
    throw new NoraRequestError(
      `Tavern Helper script not found on '${options.targetLabel}'.`,
      options.notFoundCode,
      null,
      "rejected",
      {
        target: options.targetLabel,
        missing,
        availableScripts: availableScripts.map((s) => ({
          id: s.id,
          name: s.name,
          enabled: s.enabled,
          buttonEnabled: s.buttonEnabled,
          buttons: s.buttons,
        })),
      },
    );
  }

  return { changes, touchedKeys };
}

/**
 * Unified lossless in-place patch / upsert primitive for global `extension_settings.tavern_helper`
 * scripts (`script.scripts` primary, `scripts` fallback), preserving all sibling settings
 * (`render`, `audio`, `macro`, `optimize`, etc.) and emitting upstream JS-Slash-Runner 4.13.2
 * `NS` Zod-compliant script nodes when `upsert: true` creates a new entry.
 */
export function patchTavernHelperGlobalScripts(
  rawHelper: Record<string, unknown>,
  patches: readonly TavernHelperScriptItemPatch[],
  options: { notFoundCode?: string; ensureGlobalEnabled?: boolean } = {},
): {
  nextHelper: Record<string, unknown>;
  changes: TavernHelperScriptPatchChange[];
} {
  validateTavernHelperScriptItemPatches(patches, { allowUpsert: true });
  const nextHelper = structuredClone(rawHelper);
  const availableScripts = extractGlobalTavernHelperScripts(nextHelper);
  const changes: TavernHelperScriptPatchChange[] = [];

  const ensureScriptContainer = (): unknown[] => {
    if (isRecord(nextHelper.script)) {
      if (!Array.isArray(nextHelper.script.scripts)) {
        nextHelper.script.scripts = [];
      }
      return nextHelper.script.scripts as unknown[];
    }
    const existingLegacy = Array.isArray(nextHelper.scripts) ? nextHelper.scripts : [];
    nextHelper.script = {
      enabled: { global: true },
      scripts: existingLegacy,
    };
    if (Object.prototype.hasOwnProperty.call(nextHelper, "scripts")) {
      delete nextHelper.scripts;
    }
    return (nextHelper.script as Record<string, unknown>).scripts as unknown[];
  };

  const thScript = isRecord(nextHelper.script) ? nextHelper.script : null;
  let targetNodes: unknown[] = thScript && Array.isArray(thScript.scripts)
    ? thScript.scripts
    : (Array.isArray(nextHelper.scripts) ? nextHelper.scripts : []);

  let shouldEnableGlobal = options.ensureGlobalEnabled === true;
  const missing: Array<{ id?: string; name?: string }> = [];

  for (const patch of patches) {
    let hits = patchTavernHelperNodeList(targetNodes, patch, "exact", changes);
    if (hits === 0) {
      hits = patchTavernHelperNodeList(targetNodes, patch, "insensitive", changes);
    }
    if (hits === 0 && patch.upsert === true) {
      hits = patchTavernHelperNodeList(targetNodes, patch, "bundle", changes);
    }

    if (hits > 0) {
      if (patch.upsert === true && patch.enabled !== false) {
        shouldEnableGlobal = true;
      }
      continue;
    }

    if (patch.upsert === true) {
      if (typeof patch.content !== "string" || !patch.content.trim()) {
        throw new NoraRequestError(
          "scriptPatch with upsert=true requires non-empty 'content' when creating a new global script.",
          "NORA_INVALID_ARGUMENT",
        );
      }
      targetNodes = ensureScriptContainer();
      const scriptId = patch.id?.trim() || crypto.randomUUID();
      const scriptName = patch.name?.trim() || scriptId;
      const effectiveEnabled = patch.enabled ?? true;
      const newNode: Record<string, unknown> = {
        type: "script",
        id: scriptId,
        name: scriptName,
        enabled: effectiveEnabled,
        content: patch.content,
        info: typeof patch.info === "string" ? patch.info : "",
        button: {
          enabled: patch.buttonEnabled ?? true,
          buttons: Array.isArray(patch.buttons)
            ? patch.buttons.map((b) => ({ name: b.name.trim(), visible: b.visible }))
            : [],
        },
        data: {},
        export_with: {
          data: true,
          button: true,
        },
      };
      targetNodes.push(newNode);
      changes.push({
        id: scriptId,
        name: scriptName,
        beforeEnabled: false,
        afterEnabled: effectiveEnabled,
        created: true,
      });
      if (effectiveEnabled !== false) {
        shouldEnableGlobal = true;
      }
      continue;
    }

    missing.push({
      ...(patch.id ? { id: patch.id } : {}),
      ...(patch.name ? { name: patch.name } : {}),
    });
  }

  if (missing.length > 0) {
    throw new NoraRequestError(
      "Global tavern_helper script not found.",
      options.notFoundCode || "NORA_GLOBAL_SCRIPT_NOT_FOUND",
      null,
      "rejected",
      {
        missing,
        availableScripts: availableScripts.map((s) => ({
          id: s.id,
          name: s.name,
          enabled: s.enabled,
          buttonEnabled: s.buttonEnabled,
          buttons: s.buttons,
        })),
      },
    );
  }

  if (shouldEnableGlobal) {
    ensureScriptContainer();
    const scriptSection = nextHelper.script as Record<string, unknown>;
    if (isRecord(scriptSection.enabled)) {
      scriptSection.enabled.global = true;
    } else {
      scriptSection.enabled = { global: true };
    }
  }

  return { nextHelper, changes };
}

function filterTavernHelperNodeList(
  nodes: unknown[],
  predicate: (script: TavernHelperScriptInfo) => boolean,
  removed: TavernHelperScriptInfo[],
  folder?: string,
  depth = 0,
): unknown[] {
  if (depth > 16) return nodes;
  const kept: unknown[] = [];
  for (const item of nodes) {
    if (!isRecord(item)) {
      kept.push(item);
      continue;
    }
    if (item.type === "folder") {
      const seg = typeof item.name === "string" && item.name.trim() ? item.name.trim() : "folder";
      const nextFolder = folder ? `${folder}/${seg}` : seg;
      if (Array.isArray(item.scripts)) {
        item.scripts = filterTavernHelperNodeList(item.scripts, predicate, removed, nextFolder, depth + 1);
      }
      if (Array.isArray(item.value)) {
        item.value = filterTavernHelperNodeList(item.value, predicate, removed, nextFolder, depth + 1);
      }
      kept.push(item);
      continue;
    }
    const probe: TavernHelperScriptInfo[] = [];
    collectTavernHelperNodes([item], "tavern_helper", probe, folder, depth);
    if (probe.length > 0 && probe.some(predicate)) {
      removed.push(...probe);
      continue;
    }
    kept.push(item);
  }
  return kept;
}

export function removeTavernHelperGlobalScripts(
  rawHelper: Record<string, unknown>,
  predicate: (script: TavernHelperScriptInfo) => boolean,
): { nextHelper: Record<string, unknown>; removed: TavernHelperScriptInfo[] } {
  const nextHelper = structuredClone(rawHelper);
  const removed: TavernHelperScriptInfo[] = [];
  if (isRecord(nextHelper.script) && Array.isArray(nextHelper.script.scripts)) {
    nextHelper.script.scripts = filterTavernHelperNodeList(nextHelper.script.scripts, predicate, removed);
  }
  if (Array.isArray(nextHelper.scripts)) {
    nextHelper.scripts = filterTavernHelperNodeList(nextHelper.scripts, predicate, removed);
  }
  return { nextHelper, removed };
}

export function verifyTavernHelperScriptChanges(
  afterScripts: readonly TavernHelperScriptInfo[],
  changes: readonly TavernHelperScriptPatchChange[],
  errorCode: string,
): void {
  for (const change of changes) {
    const found = afterScripts.find((s) => s.id === change.id || s.name === change.name);
    if (!found || found.enabled !== change.afterEnabled) {
      throw new NoraRequestError("Tavern Helper script patch failed readback verification.", errorCode);
    }
    if (change.afterButtonEnabled !== undefined && found.buttonEnabled !== change.afterButtonEnabled) {
      throw new NoraRequestError("Tavern Helper script buttonEnabled patch failed readback verification.", errorCode);
    }
    for (const btnChange of change.buttonChanges || []) {
      const btn = found.buttons.find((b) => b.name === btnChange.name)
        ?? found.buttons.find((b) => b.name.toLowerCase() === btnChange.name.toLowerCase());
      if (!btn || btn.visible !== btnChange.afterVisible) {
        throw new NoraRequestError("Tavern Helper script button patch failed readback verification.", errorCode);
      }
    }
  }
}

/**
 * Identify heavy-frontend HTML/CSS/JS regex scripts (`replaceString.length >= 2000`
 * containing `<script`, `<style`, `<div`, `<iframe`, `<html`, or `<!doctype`).
 */
export function isHeavyFrontendRegexScript(script: unknown): boolean {
  if (!isRecord(script)) return false;
  const replaceString = typeof script.replaceString === "string" ? script.replaceString : "";
  return replaceString.length >= 2000 && HEAVY_FRONTEND_HTML_PATTERN.test(replaceString);
}

/**
 * Classify a character card's runtime profile from its embedded regex scripts,
 * Tavern Helper scripts, and embedded worldbook.
 */
export function classifyCardProfile(card: unknown): CardProfileClassification {
  const root = isRecord(card) ? card : {};
  const data = isRecord(root.data) ? root.data : root;
  const extensions = isRecord(data.extensions)
    ? data.extensions
    : (isRecord(root.extensions) ? root.extensions : {});

  const regexScripts = Array.isArray(extensions.regex_scripts)
    ? extensions.regex_scripts.filter(isRecord)
    : [];
  const heavyFrontendRegexScripts = regexScripts.filter((script) => isHeavyFrontendRegexScript(script));
  const tavernHelperScripts = extractTavernHelperScripts(extensions);

  const book = isRecord(data.character_book)
    ? data.character_book
    : (isRecord(root.character_book) ? root.character_book : null);
  const worldbookEntryCount = book
    ? (Array.isArray(book.entries)
      ? book.entries.length
      : isRecord(book.entries)
        ? Object.keys(book.entries).length
        : 0)
    : 0;

  const hasCharacterRegex = regexScripts.length > 0;
  const hasHeavyFrontendRegex = heavyFrontendRegexScripts.length > 0;
  const hasTavernHelperScripts = tavernHelperScripts.length > 0;
  const cardProfile: CardProfileKind = (hasHeavyFrontendRegex || hasTavernHelperScripts)
    ? "heavy-frontend"
    : (hasCharacterRegex ? "regex" : "standard");

  return {
    cardProfile,
    hasCharacterRegex,
    regexScriptCount: regexScripts.length,
    hasHeavyFrontendRegex,
    heavyFrontendRegexCount: heavyFrontendRegexScripts.length,
    hasTavernHelperScripts,
    tavernHelperScriptCount: tavernHelperScripts.length,
    worldbookEntryCount,
    regexScripts,
    heavyFrontendRegexScripts,
    tavernHelperScripts,
  };
}

/**
 * Tolerant runtime readiness check for a character card.
 * Probes `/api/settings/get`, `/api/extensions/discover`, and `/api/groups/all`
 * with `.catch(() => null)` so missing optional endpoints degrade safely.
 * Strictly aligns with upstream JS-Slash-Runner Zod `.default(true)` semantics
 * for `render.enabled` and `script.enabled.global`.
 */
export async function inspectCardRuntimeReadiness(
  http: Pick<NoraHttpClient, "get" | "post">,
  canonicalAvatar: string,
  card: Record<string, unknown>,
): Promise<CardRuntimeReadiness> {
  const profile = classifyCardProfile(card);

  const [settingsEnvelope, discoveredExtensions, groupsResp] = await Promise.all([
    http.post("/api/settings/get", {}).catch(() => null),
    http.get("/api/extensions/discover").catch(() => null),
    http.post("/api/groups/all", {}).catch(() => null),
  ]);

  let settings: Record<string, unknown> | null = null;
  if (settingsEnvelope !== null) {
    try {
      settings = parseSettingsEnvelope(settingsEnvelope);
    } catch {
      settings = null;
    }
  }

  const extSettings = settings && isRecord(settings.extension_settings) ? settings.extension_settings : null;
  const disabledExtensions = new Set(
    extSettings ? asStringArray(extSettings.disabledExtensions).map((item) => item.toLowerCase()) : [],
  );

  let regexAllowed: boolean | null = null;
  let tavernHelperRenderEnabled: boolean | null = null;
  let tavernHelperGlobalScriptsEnabled: boolean | null = null;
  let tavernHelperCharacterScriptAllowed: boolean | null = null;
  let tavernHelperPopupDismissed: boolean | null = null;

  if (extSettings) {
    const allowedRegex = asStringArray(extSettings.character_allowed_regex);
    regexAllowed = allowedRegex.includes(canonicalAvatar);

    const th = isRecord(extSettings.tavern_helper) ? extSettings.tavern_helper : {};
    const thRender = isRecord(th.render) ? th.render : {};
    const thScript = isRecord(th.script) ? th.script : {};
    const thEnabled = isRecord(thScript.enabled) ? thScript.enabled : {};
    const thPopuped = isRecord(thScript.popuped) ? thScript.popuped : {};

    tavernHelperRenderEnabled = thRender.enabled !== false;
    tavernHelperGlobalScriptsEnabled = thEnabled.global !== false;

    const enabledChars = asStringArray(thEnabled.characters);
    const popupedChars = asStringArray(thPopuped.characters);
    tavernHelperCharacterScriptAllowed = enabledChars.includes(canonicalAvatar);
    tavernHelperPopupDismissed = popupedChars.includes(canonicalAvatar) && !tavernHelperCharacterScriptAllowed;
  }

  let tavernHelperInstalled: boolean | null = null;
  let tavernHelperEnabled: boolean | null = null;
  if (Array.isArray(discoveredExtensions)) {
    const matched = discoveredExtensions.find((item) => {
      if (!isRecord(item) || typeof item.name !== "string") return false;
      const lower = item.name.trim().toLowerCase();
      return lower === "third-party/js-slash-runner" || lower === "js-slash-runner" || lower.endsWith("/js-slash-runner");
    });
    tavernHelperInstalled = Boolean(matched);
    if (matched && isRecord(matched) && typeof matched.name === "string") {
      const lower = matched.name.trim().toLowerCase();
      tavernHelperEnabled = !disabledExtensions.has(lower)
        && !disabledExtensions.has("js-slash-runner")
        && !disabledExtensions.has("third-party/js-slash-runner");
    } else {
      tavernHelperEnabled = false;
    }
  }

  const inGroups: string[] = [];
  if (Array.isArray(groupsResp)) {
    for (const group of groupsResp) {
      if (!isRecord(group) || !Array.isArray(group.members)) continue;
      if (group.members.includes(canonicalAvatar)) {
        const label = String(group.name || group.id || "").trim();
        if (label) inGroups.push(label);
      }
    }
  }

  const blockingIssues: CardRuntimeBlockingIssue[] = [];
  if (profile.hasCharacterRegex && regexAllowed === false) {
    blockingIssues.push({
      code: "CHARACTER_REGEX_NOT_ALLOWED",
      message: "Character-scoped regex scripts are not yet enabled in extension_settings.character_allowed_regex.",
      fixAction: "st.character.manage(action: 'enable_card_runtime')",
    });
  }
  if (profile.hasTavernHelperScripts) {
    if (tavernHelperInstalled === false) {
      blockingIssues.push({
        code: "TAVERN_HELPER_NOT_INSTALLED",
        message: "JS-Slash-Runner (Tavern Helper) is not installed.",
      });
    } else if (tavernHelperEnabled === false) {
      blockingIssues.push({
        code: "TAVERN_HELPER_DISABLED",
        message: "JS-Slash-Runner (Tavern Helper) is installed but currently disabled.",
        fixAction: "st.extension.manage(action: 'set_enabled')",
      });
    }
    if (tavernHelperGlobalScriptsEnabled === false) {
      blockingIssues.push({
        code: "TAVERN_HELPER_GLOBAL_SCRIPTS_DISABLED",
        message: "JS-Slash-Runner global scripts switch (tavern_helper.script.enabled.global) is explicitly disabled by user.",
      });
    }
    if (tavernHelperCharacterScriptAllowed === false) {
      if (tavernHelperPopupDismissed === true) {
        blockingIssues.push({
          code: "TAVERN_HELPER_CHARACTER_SCRIPT_POPUP_DISMISSED",
          message: "Character tavern_helper scripts are blocked and the prompt popup was previously dismissed (in popuped.characters without enabled.characters).",
          fixAction: "st.character.manage(action: 'enable_card_runtime')",
        });
      } else {
        blockingIssues.push({
          code: "TAVERN_HELPER_CHARACTER_SCRIPT_NOT_ALLOWED",
          message: "Character tavern_helper scripts are not yet enabled in tavern_helper.script.enabled.characters.",
          fixAction: "st.character.manage(action: 'enable_card_runtime')",
        });
      }
    }
  }
  if (profile.hasHeavyFrontendRegex && tavernHelperRenderEnabled === false) {
    blockingIssues.push({
      code: "TAVERN_HELPER_RENDER_DISABLED",
      message: "JS-Slash-Runner frontend HTML rendering (tavern_helper.render.enabled) is explicitly disabled by user.",
    });
  }
  if ((profile.hasCharacterRegex || profile.hasTavernHelperScripts) && inGroups.length > 0) {
    blockingIssues.push({
      code: "CHARACTER_IN_GROUP_CHAT",
      message: `Character is a member of group chat(s) (${inGroups.join(", ")}). By design in SillyTavern 1.20.1, group chats do not execute character-scoped regex scripts or character tavern_helper scripts (they only run in 1-on-1 single character chats). Tell the user directly to switch to a 1-on-1 chat with this character—do not inspect SillyTavern source code.`,
    });
  }

  return {
    cardProfile: profile.cardProfile,
    hasCharacterRegex: profile.hasCharacterRegex,
    hasHeavyFrontendRegex: profile.hasHeavyFrontendRegex,
    hasTavernHelperScripts: profile.hasTavernHelperScripts,
    regexAllowed,
    tavernHelperInstalled,
    tavernHelperEnabled,
    tavernHelperRenderEnabled,
    tavernHelperGlobalScriptsEnabled,
    tavernHelperCharacterScriptAllowed,
    tavernHelperPopupDismissed,
    inGroups,
    blockingIssues,
  };
}

export function extractWorldbookTavernHelperScripts(book: unknown): TavernHelperScriptInfo[] {
  if (!isRecord(book)) return [];
  const out: TavernHelperScriptInfo[] = [];
  if (isRecord(book.extensions)) {
    out.push(...extractTavernHelperScripts(book.extensions));
  }
  const rawEntries = Array.isArray(book.entries)
    ? book.entries
    : (isRecord(book.entries) ? Object.values(book.entries) : []);
  for (const entry of rawEntries) {
    if (!isRecord(entry)) continue;
    if (isRecord(entry.extra)) {
      out.push(...extractTavernHelperScripts(entry.extra));
    }
    if (isRecord(entry.extensions)) {
      out.push(...extractTavernHelperScripts(entry.extensions));
    }
  }
  if (isRecord(book.originalData)) {
    out.push(...extractWorldbookTavernHelperScripts(book.originalData));
  }
  return out;
}

export function worldbookHasTavernHelperScripts(book: unknown): boolean {
  return extractWorldbookTavernHelperScripts(book).length > 0;
}

export interface EnsureWorldbookScriptsAllowedResult {
  changed: boolean;
  allowedWorldbooks: string[];
  addedWorldbooks: string[];
  tavernHelperRenderEnabled: boolean;
  tavernHelperGlobalScriptsEnabled: boolean;
}

/**
 * Incrementally allowlists JS-Slash-Runner 4.13.2 worldbook-bound scripts in:
 * - `extension_settings.tavern_helper.script.enabled.worldbooks`
 * - `extension_settings.tavern_helper.script.popuped.worldbooks`
 * Worldbook names are stored without `.json` suffix. Never overwrites user-disabled
 * `render.enabled = false` or `script.enabled.global = false`.
 */
export async function ensureWorldbookScriptsAllowed(
  http: Pick<NoraHttpClient, "post">,
  worldbookNames: string[],
): Promise<EnsureWorldbookScriptsAllowedResult> {
  const normalizedNames = [
    ...new Set(
      worldbookNames
        .map((raw) => String(raw || "").trim().replace(/\.json$/i, ""))
        .filter(Boolean)
        .map((name) => assertSafeRelativeSegment(name, "worldbook name")),
    ),
  ];

  const { settings } = await readStSettings(http);
  const extSettings: Record<string, unknown> = isRecord(settings.extension_settings)
    ? structuredClone(settings.extension_settings)
    : {};

  if (normalizedNames.length === 0) {
    const finalTh = isRecord(extSettings.tavern_helper) ? extSettings.tavern_helper : {};
    const finalRender = isRecord(finalTh.render) ? finalTh.render : {};
    const finalScript = isRecord(finalTh.script) ? finalTh.script : {};
    const finalEnabled = isRecord(finalScript.enabled) ? finalScript.enabled : {};
    return {
      changed: false,
      allowedWorldbooks: [],
      addedWorldbooks: [],
      tavernHelperRenderEnabled: finalRender.enabled !== false,
      tavernHelperGlobalScriptsEnabled: finalEnabled.global !== false,
    };
  }

  const th: Record<string, unknown> = isRecord(extSettings.tavern_helper)
    ? structuredClone(extSettings.tavern_helper)
    : {};
  const thScript: Record<string, unknown> = isRecord(th.script) ? { ...th.script } : {};
  const thEnabled: Record<string, unknown> = isRecord(thScript.enabled) ? { ...thScript.enabled } : {};
  const thPopuped: Record<string, unknown> = isRecord(thScript.popuped) ? { ...thScript.popuped } : {};

  const enabledBooks = asStringArray(thEnabled.worldbooks);
  const popupedBooks = asStringArray(thPopuped.worldbooks);
  const addedEnabled: string[] = [];
  let popupChanged = false;

  for (const name of normalizedNames) {
    if (!enabledBooks.includes(name)) {
      enabledBooks.push(name);
      addedEnabled.push(name);
    }
    if (!popupedBooks.includes(name)) {
      popupedBooks.push(name);
      popupChanged = true;
    }
  }

  const changed = addedEnabled.length > 0 || popupChanged;
  let finalExt = extSettings;
  if (changed) {
    thEnabled.worldbooks = enabledBooks;
    thPopuped.worldbooks = popupedBooks;
    thScript.enabled = thEnabled;
    thScript.popuped = thPopuped;
    th.script = thScript;
    extSettings.tavern_helper = th;

    await saveStSettings(http, {
      ...settings,
      extension_settings: extSettings,
    });
    const after = await readStSettings(http);
    finalExt = isRecord(after.settings.extension_settings) ? after.settings.extension_settings : {};
    const afterTh = isRecord(finalExt.tavern_helper) ? finalExt.tavern_helper : {};
    const afterScript = isRecord(afterTh.script) ? afterTh.script : {};
    const afterEnabled = asStringArray(isRecord(afterScript.enabled) ? afterScript.enabled.worldbooks : []);
    const afterPopuped = asStringArray(isRecord(afterScript.popuped) ? afterScript.popuped.worldbooks : []);
    for (const name of normalizedNames) {
      if (!afterEnabled.includes(name) || !afterPopuped.includes(name)) {
        throw new NoraRequestError("Failed to verify tavern_helper worldbook script allowlist update.", "NORA_SETTINGS_VERIFY_FAILED");
      }
    }
  }

  const finalTh = isRecord(finalExt.tavern_helper) ? finalExt.tavern_helper : {};
  const finalRender = isRecord(finalTh.render) ? finalTh.render : {};
  const finalScript = isRecord(finalTh.script) ? finalTh.script : {};
  const finalEnabled = isRecord(finalScript.enabled) ? finalScript.enabled : {};
  const finalEnabledBooks = asStringArray(finalEnabled.worldbooks);

  return {
    changed,
    allowedWorldbooks: normalizedNames.filter((n) => finalEnabledBooks.includes(n)),
    addedWorldbooks: addedEnabled,
    tavernHelperRenderEnabled: finalRender.enabled !== false,
    tavernHelperGlobalScriptsEnabled: finalEnabled.global !== false,
  };
}

/**
 * Single atomic read-modify-save-readback writer for character runtime allowlists:
 * - `extension_settings.character_allowed_regex`
 * - `extension_settings.tavern_helper.script.enabled.characters`
 * - `extension_settings.tavern_helper.script.popuped.characters`
 * Preserves all existing `tavern_helper` fields and NEVER overwrites user-disabled
 * `render.enabled = false` or `script.enabled.global = false`.
 */
export async function ensureCardRuntimeAllowed(
  http: Pick<NoraHttpClient, "post">,
  canonicalAvatar: string,
  options: EnsureCardRuntimeAllowedOptions = {},
): Promise<EnsureCardRuntimeAllowedResult> {
  const safeAvatar = assertSafeRelativeSegment(canonicalAvatar.trim(), "avatar");
  const allowRegex = options.allowRegex === true;
  const allowTavernHelperScripts = options.allowTavernHelperScripts === true;

  const { settings } = await readStSettings(http);
  const extSettings: Record<string, unknown> = isRecord(settings.extension_settings)
    ? structuredClone(settings.extension_settings)
    : {};

  let regexAdded = false;
  let tavernHelperScriptAdded = false;
  let tavernHelperPopupAdded = false;

  const currentRegex = asStringArray(extSettings.character_allowed_regex);
  if (allowRegex && !currentRegex.includes(safeAvatar)) {
    extSettings.character_allowed_regex = [...currentRegex, safeAvatar];
    regexAdded = true;
  }

  if (allowTavernHelperScripts) {
    const th: Record<string, unknown> = isRecord(extSettings.tavern_helper)
      ? structuredClone(extSettings.tavern_helper)
      : {};
    const thScript: Record<string, unknown> = isRecord(th.script) ? { ...th.script } : {};
    const thEnabled: Record<string, unknown> = isRecord(thScript.enabled) ? { ...thScript.enabled } : {};
    const thPopuped: Record<string, unknown> = isRecord(thScript.popuped) ? { ...thScript.popuped } : {};

    const enabledChars = asStringArray(thEnabled.characters);
    if (!enabledChars.includes(safeAvatar)) {
      thEnabled.characters = [...enabledChars, safeAvatar];
      tavernHelperScriptAdded = true;
    }

    const popupedChars = asStringArray(thPopuped.characters);
    if (!popupedChars.includes(safeAvatar)) {
      thPopuped.characters = [...popupedChars, safeAvatar];
      tavernHelperPopupAdded = true;
    }

    if (tavernHelperScriptAdded || tavernHelperPopupAdded) {
      thScript.enabled = thEnabled;
      thScript.popuped = thPopuped;
      th.script = thScript;
      extSettings.tavern_helper = th;
    }
  }

  const changed = regexAdded || tavernHelperScriptAdded || tavernHelperPopupAdded;
  let finalExt = extSettings;
  if (changed) {
    await saveStSettings(http, {
      ...settings,
      extension_settings: extSettings,
    });
    const after = await readStSettings(http);
    finalExt = isRecord(after.settings.extension_settings) ? after.settings.extension_settings : {};

    if (allowRegex && !asStringArray(finalExt.character_allowed_regex).includes(safeAvatar)) {
      throw new NoraRequestError("Failed to verify character_allowed_regex update.", "NORA_SETTINGS_VERIFY_FAILED");
    }
    if (allowTavernHelperScripts) {
      const afterTh = isRecord(finalExt.tavern_helper) ? finalExt.tavern_helper : {};
      const afterScript = isRecord(afterTh.script) ? afterTh.script : {};
      const afterEnabled = isRecord(afterScript.enabled) ? afterScript.enabled : {};
      const afterPopuped = isRecord(afterScript.popuped) ? afterScript.popuped : {};
      if (
        !asStringArray(afterEnabled.characters).includes(safeAvatar)
        || !asStringArray(afterPopuped.characters).includes(safeAvatar)
      ) {
        throw new NoraRequestError("Failed to verify tavern_helper character script allowlist update.", "NORA_SETTINGS_VERIFY_FAILED");
      }
    }
  }

  const finalRegexList = asStringArray(finalExt.character_allowed_regex);
  const finalTh = isRecord(finalExt.tavern_helper) ? finalExt.tavern_helper : {};
  const finalRender = isRecord(finalTh.render) ? finalTh.render : {};
  const finalScript = isRecord(finalTh.script) ? finalTh.script : {};
  const finalEnabled = isRecord(finalScript.enabled) ? finalScript.enabled : {};

  return {
    avatar: safeAvatar,
    changed,
    regexAllowed: finalRegexList.includes(safeAvatar),
    regexAdded,
    tavernHelperScriptAllowed: asStringArray(finalEnabled.characters).includes(safeAvatar),
    tavernHelperScriptAdded,
    tavernHelperPopupAdded,
    tavernHelperRenderEnabled: finalRender.enabled !== false,
    tavernHelperGlobalScriptsEnabled: finalEnabled.global !== false,
  };
}

export async function ensureCharacterRegexAllowed(
  http: Pick<NoraHttpClient, "post">,
  avatar: string,
): Promise<{ allowed: boolean; added: boolean }> {
  const res = await ensureCardRuntimeAllowed(http, avatar, { allowRegex: true });
  return { allowed: res.regexAllowed, added: res.regexAdded };
}

/**
 * Pure before/after diff guard preventing silent destruction of enabled
 * heavy-frontend HTML/Vue/JS regex scripts unless `allowDisableHeavyFrontend: true`
 * is explicitly supplied.
 */
export function assertHeavyFrontendRegexMutationAllowed(
  options: AssertHeavyFrontendRegexMutationOptions,
): void {
  if (options.allowDisableHeavyFrontend === true) return;

  const beforeEnabledHeavy = options.beforeScripts.filter(
    (script) => isHeavyFrontendRegexScript(script) && script.disabled !== true,
  );
  if (beforeEnabledHeavy.length === 0) return;

  const violations: ProtectedHeavyFrontendScriptViolation[] = [];
  for (const prev of beforeEnabledHeavy) {
    const prevId = typeof prev.id === "string" ? prev.id.trim() : "";
    const prevName = typeof prev.scriptName === "string" ? prev.scriptName.trim() : "";
    const beforeReplaceChars = typeof prev.replaceString === "string" ? prev.replaceString.length : 0;

    const next = options.afterScripts.find((candidate) => {
      if (prevId && typeof candidate.id === "string" && candidate.id.trim() === prevId) return true;
      if (!prevId && prevName && typeof candidate.scriptName === "string" && candidate.scriptName.trim() === prevName) return true;
      return false;
    }) ?? (prevName
      ? options.afterScripts.find((candidate) => typeof candidate.scriptName === "string" && candidate.scriptName.trim() === prevName)
      : undefined);

    if (!next) {
      violations.push({
        id: prevId,
        scriptName: prevName,
        reason: "deleted",
        beforeReplaceChars,
      });
      continue;
    }
    if (next.disabled === true) {
      violations.push({
        id: prevId || (typeof next.id === "string" ? next.id.trim() : ""),
        scriptName: prevName || (typeof next.scriptName === "string" ? next.scriptName.trim() : ""),
        reason: "disabled",
        beforeReplaceChars,
        afterReplaceChars: typeof next.replaceString === "string" ? next.replaceString.length : 0,
      });
      continue;
    }
    if (!isHeavyFrontendRegexScript(next)) {
      violations.push({
        id: prevId || (typeof next.id === "string" ? next.id.trim() : ""),
        scriptName: prevName || (typeof next.scriptName === "string" ? next.scriptName.trim() : ""),
        reason: "replaced_with_non_heavy_frontend",
        beforeReplaceChars,
        afterReplaceChars: typeof next.replaceString === "string" ? next.replaceString.length : 0,
      });
    }
  }

  if (violations.length > 0) {
    const names = violations.map((v) => v.scriptName || v.id || "(unnamed)").join(", ");
    throw new NoraRequestError(
      `Blocked destructive mutation to ${violations.length} enabled heavy-frontend regex script(s): ${names}. Check runtimeReadiness (e.g. tavern_helper script permissions) before altering frontend scripts, or pass allowDisableHeavyFrontend: true after explicit user confirmation.`,
      "HEAVY_FRONTEND_REGEX_PROTECTED",
      null,
      "rejected",
      {
        protectedScripts: violations,
        ...(options.runtimeReadiness ? { runtimeReadiness: options.runtimeReadiness } : {}),
      },
    );
  }
}

export async function atomicWriteTextFile(targetPath: string, content: string, mode = 0o600): Promise<void> {
  const bytes = Buffer.from(content, "utf8");
  const tmpPath = `${targetPath}.tmp-${process.pid}-${crypto.randomUUID()}`;
  const fh = await fs.open(tmpPath, "wx", mode);
  try {
    await fh.writeFile(bytes);
    await fh.sync();
  } finally {
    await fh.close();
  }
  try {
    await fs.rename(tmpPath, targetPath);
  } catch (error) {
    await fs.unlink(tmpPath).catch(() => {});
    throw error;
  }
}

export interface TruncateTextResult {
  text: string;
  truncated: boolean;
  totalChars: number;
}

export function truncateText(
  value: string,
  maxChars: number,
  suffix = "…[truncated]",
): TruncateTextResult {
  const totalChars = value.length;
  if (totalChars <= maxChars) {
    return { text: value, truncated: false, totalChars };
  }
  const safeLimit = Math.max(0, maxChars - suffix.length);
  return {
    text: `${value.slice(0, safeLimit)}${suffix}`,
    truncated: true,
    totalChars,
  };
}

export function measureJsonChars(value: unknown): number {
  try {
    const encoded = JSON.stringify(value ?? null);
    return typeof encoded === "string" ? encoded.length : 0;
  } catch {
    return 0;
  }
}

export interface BoundJsonOptions {
  maxTotalChars?: number;
  maxStringChars?: number;
  maxArrayItems?: number;
  maxObjectKeys?: number;
  maxDepth?: number;
}

export interface BoundJsonResult {
  value: unknown;
  truncated: boolean;
  totalChars: number;
}

export function boundJsonValue(
  input: unknown,
  options: BoundJsonOptions = {},
): BoundJsonResult {
  const maxTotalChars = Math.max(256, Math.floor(options.maxTotalChars ?? 8000));
  const maxStringChars = Math.max(64, Math.floor(options.maxStringChars ?? 500));
  const maxArrayItems = Math.max(1, Math.floor(options.maxArrayItems ?? 30));
  const maxObjectKeys = Math.max(1, Math.floor(options.maxObjectKeys ?? 60));
  const maxDepth = Math.max(1, Math.floor(options.maxDepth ?? 6));

  const totalChars = measureJsonChars(input);
  if (totalChars <= maxTotalChars) {
    return { value: input, truncated: false, totalChars };
  }

  let truncated = false;
  const budget = { remaining: Math.max(200, maxTotalChars - 120) };

  const visit = (node: unknown, depth: number): unknown => {
    if (node === null || node === undefined || typeof node === "boolean" || typeof node === "number") {
      budget.remaining -= String(node).length + 2;
      return node;
    }
    if (typeof node === "string") {
      const limit = Math.min(maxStringChars, Math.max(48, budget.remaining));
      const res = truncateText(node, limit);
      if (res.truncated) truncated = true;
      budget.remaining -= res.text.length + 4;
      return res.text;
    }
    if (depth >= maxDepth) {
      truncated = true;
      budget.remaining -= 24;
      return Array.isArray(node)
        ? `[Array(${node.length}) truncated]`
        : "[Object truncated]";
    }
    if (Array.isArray(node)) {
      const out: unknown[] = [];
      for (let i = 0; i < node.length; i += 1) {
        if (i >= maxArrayItems || budget.remaining <= 0) {
          truncated = true;
          break;
        }
        out.push(visit(node[i], depth + 1));
      }
      if (out.length < node.length) {
        truncated = true;
      }
      return out;
    }
    if (isRecord(node)) {
      const out: Record<string, unknown> = {};
      const entries = Object.entries(node);
      let kept = 0;
      for (const [k, v] of entries) {
        if (kept >= maxObjectKeys || budget.remaining <= 0) {
          truncated = true;
          break;
        }
        budget.remaining -= k.length + 4;
        out[k] = visit(v, depth + 1);
        kept += 1;
      }
      if (kept < entries.length) {
        truncated = true;
      }
      return out;
    }
    return node;
  };

  const bounded = visit(input, 0);
  return {
    value: bounded,
    truncated: true,
    totalChars,
  };
}

export interface PresetRuntimeFeatures {
  hasEnabledRegex: boolean;
  enabledRegexCount: number;
  hasEnabledTavernHelperScripts: boolean;
  enabledTavernHelperScriptCount: number;
}

export interface PresetRuntimeAllowedReceipt {
  presetAllowedRegex: boolean;
  presetRegexAdded: boolean;
  tavernHelperPresetAllowed: boolean;
  tavernHelperPresetAdded: boolean;
  tavernHelperRenderEnabled: boolean;
  tavernHelperGlobalScriptsEnabled: boolean;
  hasEnabledRegex: boolean;
  enabledRegexCount: number;
  hasEnabledTavernHelperScripts: boolean;
  enabledTavernHelperScriptCount: number;
}

export function detectPresetRuntimeFeatures(preset: unknown): PresetRuntimeFeatures {
  const root = isRecord(preset) ? preset : {};
  const extensions = isRecord(root.extensions) ? root.extensions : {};
  const regexScripts = Array.isArray(extensions.regex_scripts)
    ? extensions.regex_scripts.filter((item) => isRecord(item) && item.disabled !== true)
    : [];
  const helperScripts = extractTavernHelperScripts(extensions).filter((s) => s.enabled !== false);
  return {
    hasEnabledRegex: regexScripts.length > 0,
    enabledRegexCount: regexScripts.length,
    hasEnabledTavernHelperScripts: helperScripts.length > 0,
    enabledTavernHelperScriptCount: helperScripts.length,
  };
}

export function applyPresetRuntimeAllowlists(
  extSettings: Record<string, unknown>,
  apiId: string,
  presetName: string,
  preset: unknown,
  options: { allowPresetRuntime?: boolean } = {},
): {
  changed: boolean;
  features: PresetRuntimeFeatures;
  verifyRegex: boolean;
  verifyTavernHelper: boolean;
  verifyRenderEnabled: boolean;
  verifyGlobalScriptsEnabled: boolean;
  presetRegexAdded: boolean;
  tavernHelperPresetAdded: boolean;
} {
  const features = detectPresetRuntimeFeatures(preset);
  let changed = false;
  let verifyRegex = false;
  let verifyTavernHelper = false;
  let verifyRenderEnabled = false;
  let verifyGlobalScriptsEnabled = false;
  let presetRegexAdded = false;
  let tavernHelperPresetAdded = false;

  if (options.allowPresetRuntime !== false && (features.hasEnabledRegex || features.hasEnabledTavernHelperScripts)) {
    const allowedMap: Record<string, unknown> = isRecord(extSettings.preset_allowed_regex)
      ? { ...extSettings.preset_allowed_regex }
      : {};
    const currentList = asStringArray(allowedMap[apiId]);
    if (!currentList.includes(presetName)) {
      allowedMap[apiId] = [...currentList, presetName];
      extSettings.preset_allowed_regex = allowedMap;
      presetRegexAdded = true;
      changed = true;
    }
    verifyRegex = true;

    const th: Record<string, unknown> = isRecord(extSettings.tavern_helper)
      ? structuredClone(extSettings.tavern_helper)
      : {};
    let thDirty = false;

    const thRender: Record<string, unknown> = isRecord(th.render) ? { ...th.render } : {};
    if (thRender.enabled !== true) {
      thRender.enabled = true;
      th.render = thRender;
      thDirty = true;
    }
    verifyRenderEnabled = true;

    const thScript: Record<string, unknown> = isRecord(th.script) ? { ...th.script } : {};
    const thEnabled: Record<string, unknown> = isRecord(thScript.enabled) ? { ...thScript.enabled } : {};
    const thPopuped: Record<string, unknown> = isRecord(thScript.popuped) ? { ...thScript.popuped } : {};

    if (thEnabled.global !== true) {
      thEnabled.global = true;
      thDirty = true;
    }
    verifyGlobalScriptsEnabled = true;

    const enabledPresets = asStringArray(thEnabled.presets);
    if (!enabledPresets.includes(presetName)) {
      thEnabled.presets = [...enabledPresets, presetName];
      tavernHelperPresetAdded = true;
      thDirty = true;
    }

    const popupedPresets = asStringArray(thPopuped.presets);
    if (!popupedPresets.includes(presetName)) {
      thPopuped.presets = [...popupedPresets, presetName];
      tavernHelperPresetAdded = true;
      thDirty = true;
    }

    thScript.enabled = thEnabled;
    thScript.popuped = thPopuped;
    th.script = thScript;
    verifyTavernHelper = true;

    if (thDirty) {
      extSettings.tavern_helper = th;
      changed = true;
    }
  }

  return {
    changed,
    features,
    verifyRegex,
    verifyTavernHelper,
    verifyRenderEnabled,
    verifyGlobalScriptsEnabled,
    presetRegexAdded,
    tavernHelperPresetAdded,
  };
}

export function buildAndVerifyPresetRuntimeReceipt(
  afterExt: Record<string, unknown>,
  apiId: string,
  presetName: string,
  applied: ReturnType<typeof applyPresetRuntimeAllowlists>,
): PresetRuntimeAllowedReceipt {
  const afterRxMap = isRecord(afterExt.preset_allowed_regex) ? afterExt.preset_allowed_regex : {};
  const afterRxList = asStringArray(afterRxMap[apiId]);
  const presetAllowedRegex = afterRxList.includes(presetName);

  const afterTh = isRecord(afterExt.tavern_helper) ? afterExt.tavern_helper : {};
  const afterRender = isRecord(afterTh.render) ? afterTh.render : {};
  const afterScript = isRecord(afterTh.script) ? afterTh.script : {};
  const afterEnabled = isRecord(afterScript.enabled) ? afterScript.enabled : {};
  const afterPopuped = isRecord(afterScript.popuped) ? afterScript.popuped : {};
  const enabledPresets = asStringArray(afterEnabled.presets);
  const popupedPresets = asStringArray(afterPopuped.presets);

  const tavernHelperPresetAllowed = enabledPresets.includes(presetName) && popupedPresets.includes(presetName);
  const tavernHelperRenderEnabled = afterRender.enabled !== false;
  const tavernHelperGlobalScriptsEnabled = afterEnabled.global !== false;

  if (applied.verifyRegex && !presetAllowedRegex) {
    throw new NoraRequestError("Preset regex allowlist update failed readback verification.", "NORA_SETTINGS_VERIFY_FAILED");
  }
  if (applied.verifyTavernHelper && !tavernHelperPresetAllowed) {
    throw new NoraRequestError("Preset tavern_helper allowlist update failed readback verification.", "NORA_SETTINGS_VERIFY_FAILED");
  }
  if (applied.verifyRenderEnabled && afterRender.enabled !== true) {
    throw new NoraRequestError("tavern_helper.render.enabled update failed readback verification.", "NORA_SETTINGS_VERIFY_FAILED");
  }
  if (applied.verifyGlobalScriptsEnabled && afterEnabled.global !== true) {
    throw new NoraRequestError("tavern_helper.script.enabled.global update failed readback verification.", "NORA_SETTINGS_VERIFY_FAILED");
  }

  return {
    presetAllowedRegex,
    presetRegexAdded: applied.presetRegexAdded,
    tavernHelperPresetAllowed,
    tavernHelperPresetAdded: applied.tavernHelperPresetAdded,
    tavernHelperRenderEnabled,
    tavernHelperGlobalScriptsEnabled,
    hasEnabledRegex: applied.features.hasEnabledRegex,
    enabledRegexCount: applied.features.enabledRegexCount,
    hasEnabledTavernHelperScripts: applied.features.hasEnabledTavernHelperScripts,
    enabledTavernHelperScriptCount: applied.features.enabledTavernHelperScriptCount,
  };
}

export interface BatchCardRuntimeTarget {
  avatar: string;
  allowRegex: boolean;
  allowTavernHelperScripts: boolean;
}

export interface BatchCardRuntimeItemResult {
  avatar: string;
  changed: boolean;
  regexAllowed: boolean;
  regexAdded: boolean;
  tavernHelperScriptAllowed: boolean;
  tavernHelperScriptAdded: boolean;
  tavernHelperPopupAdded: boolean;
}

export async function ensureCardsRuntimeAllowedBatch(
  http: Pick<NoraHttpClient, "post">,
  targets: readonly BatchCardRuntimeTarget[],
): Promise<{
  changed: boolean;
  results: BatchCardRuntimeItemResult[];
  tavernHelperRenderEnabled: boolean;
  tavernHelperGlobalScriptsEnabled: boolean;
}> {
  const { settings } = await readStSettings(http);
  const extSettings: Record<string, unknown> = isRecord(settings.extension_settings)
    ? structuredClone(settings.extension_settings)
    : {};

  const currentRegex = asStringArray(extSettings.character_allowed_regex);
  const nextRegex = [...currentRegex];
  let anyRegexChanged = false;

  const th: Record<string, unknown> = isRecord(extSettings.tavern_helper)
    ? structuredClone(extSettings.tavern_helper)
    : {};
  const thScript: Record<string, unknown> = isRecord(th.script) ? { ...th.script } : {};
  const thEnabled: Record<string, unknown> = isRecord(thScript.enabled) ? { ...thScript.enabled } : {};
  const thPopuped: Record<string, unknown> = isRecord(thScript.popuped) ? { ...thScript.popuped } : {};
  const nextEnabledChars = [...asStringArray(thEnabled.characters)];
  const nextPopupedChars = [...asStringArray(thPopuped.characters)];
  let anyThChanged = false;

  const perTargetDelta: Array<{
    safeAvatar: string;
    allowRegex: boolean;
    allowTavernHelperScripts: boolean;
    regexAdded: boolean;
    tavernHelperScriptAdded: boolean;
    tavernHelperPopupAdded: boolean;
  }> = [];

  for (const target of targets) {
    const safeAvatar = assertSafeRelativeSegment(target.avatar.trim(), "avatar");
    let regexAdded = false;
    let tavernHelperScriptAdded = false;
    let tavernHelperPopupAdded = false;

    if (target.allowRegex && !nextRegex.includes(safeAvatar)) {
      nextRegex.push(safeAvatar);
      regexAdded = true;
      anyRegexChanged = true;
    }
    if (target.allowTavernHelperScripts) {
      if (!nextEnabledChars.includes(safeAvatar)) {
        nextEnabledChars.push(safeAvatar);
        tavernHelperScriptAdded = true;
        anyThChanged = true;
      }
      if (!nextPopupedChars.includes(safeAvatar)) {
        nextPopupedChars.push(safeAvatar);
        tavernHelperPopupAdded = true;
        anyThChanged = true;
      }
    }

    perTargetDelta.push({
      safeAvatar,
      allowRegex: target.allowRegex,
      allowTavernHelperScripts: target.allowTavernHelperScripts,
      regexAdded,
      tavernHelperScriptAdded,
      tavernHelperPopupAdded,
    });
  }

  const changed = anyRegexChanged || anyThChanged;
  let finalExt = extSettings;
  if (changed) {
    if (anyRegexChanged) {
      extSettings.character_allowed_regex = nextRegex;
    }
    if (anyThChanged) {
      thEnabled.characters = nextEnabledChars;
      thPopuped.characters = nextPopupedChars;
      thScript.enabled = thEnabled;
      thScript.popuped = thPopuped;
      th.script = thScript;
      extSettings.tavern_helper = th;
    }

    await saveStSettings(http, {
      ...settings,
      extension_settings: extSettings,
    });
    const after = await readStSettings(http);
    finalExt = isRecord(after.settings.extension_settings) ? after.settings.extension_settings : {};

    const finalRegexSet = new Set(asStringArray(finalExt.character_allowed_regex));
    const afterTh = isRecord(finalExt.tavern_helper) ? finalExt.tavern_helper : {};
    const afterScript = isRecord(afterTh.script) ? afterTh.script : {};
    const afterEnabledSet = new Set(asStringArray(isRecord(afterScript.enabled) ? afterScript.enabled.characters : []));
    const afterPopupedSet = new Set(asStringArray(isRecord(afterScript.popuped) ? afterScript.popuped.characters : []));

    for (const item of perTargetDelta) {
      if (item.allowRegex && !finalRegexSet.has(item.safeAvatar)) {
        throw new NoraRequestError("Failed to verify batch character_allowed_regex update.", "NORA_SETTINGS_VERIFY_FAILED");
      }
      if (item.allowTavernHelperScripts && (!afterEnabledSet.has(item.safeAvatar) || !afterPopupedSet.has(item.safeAvatar))) {
        throw new NoraRequestError("Failed to verify batch tavern_helper character script allowlist update.", "NORA_SETTINGS_VERIFY_FAILED");
      }
    }
  }

  const finalRegexList = asStringArray(finalExt.character_allowed_regex);
  const finalTh = isRecord(finalExt.tavern_helper) ? finalExt.tavern_helper : {};
  const finalRender = isRecord(finalTh.render) ? finalTh.render : {};
  const finalScript = isRecord(finalTh.script) ? finalTh.script : {};
  const finalEnabled = isRecord(finalScript.enabled) ? finalScript.enabled : {};
  const finalEnabledChars = asStringArray(finalEnabled.characters);

  return {
    changed,
    results: perTargetDelta.map((item) => ({
      avatar: item.safeAvatar,
      changed: item.regexAdded || item.tavernHelperScriptAdded || item.tavernHelperPopupAdded,
      regexAllowed: finalRegexList.includes(item.safeAvatar),
      regexAdded: item.regexAdded,
      tavernHelperScriptAllowed: finalEnabledChars.includes(item.safeAvatar),
      tavernHelperScriptAdded: item.tavernHelperScriptAdded,
      tavernHelperPopupAdded: item.tavernHelperPopupAdded,
    })),
    tavernHelperRenderEnabled: finalRender.enabled !== false,
    tavernHelperGlobalScriptsEnabled: finalEnabled.global !== false,
  };
}

export interface CharacterChatCandidate {
  fileName: string;
  stem: string;
  fullPath: string;
  messageCount: number;
  nonEmptyLines: number;
  mtimeMs: number;
}

/**
 * Count non-empty lines and chat messages inside a SillyTavern `.jsonl` chat file.
 * Excludes line 0 when it is a standard ST chat metadata header (object without string `mes`).
 */
export async function countChatMessagesInFile(
  fullPath: string,
): Promise<{ nonEmptyLines: number; messageCount: number }> {
  const raw = await fs.readFile(fullPath, "utf8");
  const lines = raw.split(/\r?\n/).filter((line) => line.trim().length > 0);
  if (lines.length === 0) {
    return { nonEmptyLines: 0, messageCount: 0 };
  }
  let hasMetadataHeader = false;
  try {
    const first = JSON.parse(lines[0]);
    if (isRecord(first) && typeof first.mes !== "string") {
      hasMetadataHeader = true;
    }
  } catch {
    // Non-JSON first line treated conservatively as message line
  }
  return {
    nonEmptyLines: lines.length,
    messageCount: hasMetadataHeader ? Math.max(0, lines.length - 1) : lines.length,
  };
}

/**
 * Find the richest valid non-empty `.jsonl` chat file inside a character's chat folder:
 * highest message count wins; ties break by newest mtimeMs, then filename descending.
 */
export async function findRichestCharacterChat(
  folder: string,
): Promise<CharacterChatCandidate | null> {
  let entries: string[];
  try {
    const dirStat = await fs.lstat(folder);
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) return null;
    entries = await fs.readdir(folder);
  } catch {
    return null;
  }

  let best: CharacterChatCandidate | null = null;
  for (const entry of entries) {
    if (!entry.toLowerCase().endsWith(".jsonl")) continue;
    const candidatePath = path.join(folder, entry);
    const stat = await fs.lstat(candidatePath).catch(() => null);
    if (!stat || stat.isSymbolicLink() || !stat.isFile() || stat.size <= 0) continue;
    const resolved = await resolveInsideRoot(folder, entry, {
      mustExist: true,
      rejectSymlinkLeaf: true,
    }).catch(() => null);
    if (!resolved) continue;
    const counted = await countChatMessagesInFile(resolved).catch(() => null);
    if (!counted || counted.nonEmptyLines <= 0) continue;
    const candidate: CharacterChatCandidate = {
      fileName: entry,
      stem: entry.replace(/\.jsonl$/i, ""),
      fullPath: resolved,
      messageCount: counted.messageCount,
      nonEmptyLines: counted.nonEmptyLines,
      mtimeMs: stat.mtimeMs,
    };
    if (
      !best
      || candidate.messageCount > best.messageCount
      || (candidate.messageCount === best.messageCount && candidate.mtimeMs > best.mtimeMs)
      || (candidate.messageCount === best.messageCount && candidate.mtimeMs === best.mtimeMs && candidate.fileName > best.fileName)
    ) {
      best = candidate;
    }
  }
  return best;
}

/**
 * Determine the safe `chat` bookmark stem to preserve across `/api/characters/merge-attributes`:
 * 1. If `existingChat` is non-empty and its `.jsonl` exists on disk under `<userDataRoot>/chats/<charFolder>/`, keep it.
 * 2. Otherwise, if `<userDataRoot>/chats/<charFolder>/` contains valid non-empty `.jsonl` files, auto-heal to the richest one.
 * 3. If the chats folder does not exist on disk at all, keep a non-empty `existingChat` stem as-is, or return `null`.
 */
export async function resolvePreservedChatBookmark(
  userDataRoot: string | undefined,
  canonicalAvatar: string,
  existingChat: unknown,
): Promise<string | null> {
  const rawStem = typeof existingChat === "string"
    ? existingChat.trim().replace(/\.jsonl$/i, "")
    : "";
  const safeExistingStem = rawStem
    ? (() => {
        try {
          return assertSafeRelativeSegment(rawStem, "chat");
        } catch {
          return "";
        }
      })()
    : "";

  if (!userDataRoot || !userDataRoot.trim()) {
    return safeExistingStem || null;
  }

  let charFolder: string;
  try {
    const dirName = assertSafeRelativeSegment(canonicalAvatar.replace(/\.png$/i, ""), "character folder");
    charFolder = await resolveInsideRoot(path.join(userDataRoot, "chats"), dirName, {
      mustExist: true,
      rejectSymlinkLeaf: true,
    });
  } catch {
    return safeExistingStem || null;
  }

  if (safeExistingStem) {
    const existingPath = await resolveInsideRoot(charFolder, `${safeExistingStem}.jsonl`, {
      mustExist: true,
      rejectSymlinkLeaf: true,
    }).catch(() => null);
    if (existingPath) {
      const stat = await fs.lstat(existingPath).catch(() => null);
      if (stat && !stat.isSymbolicLink() && stat.isFile() && stat.size > 0) {
        return safeExistingStem;
      }
    }
  }

  const richest = await findRichestCharacterChat(charFolder);
  if (richest) {
    return richest.stem;
  }
  return safeExistingStem || null;
}

export {
  capturePreEditSnapshot,
  DEFAULT_MAX_PRE_EDIT_SNAPSHOTS,
  PRE_EDIT_SNAPSHOTS_DIR,
  resolveSnapshotStateRoot,
  sanitizeSnapshotKey,
  type PreEditSnapshotDomain,
  type PreEditSnapshotReceipt,
} from "./snapshots.js";
