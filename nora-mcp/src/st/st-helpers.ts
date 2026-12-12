import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { NoraRequestError } from "../errors.js";
import type { NoraHttpClient } from "../http.js";
import { assertSafeRelativeSegment, resolveInsideRoot } from "./path-guard.js";
import { redactSecrets } from "./redact.js";

export type HttpSubset = Pick<NoraHttpClient, "get" | "post" | "download">;

export const RESERVED_EXTENSION_NAMES = new Set([
  "nora-ui",
  "nora-ledger",
  "nora-mvu",
  "nora-shell",
  "nora-character-status",
  "js-slash-runner",
  "st-prompt-template",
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

export function assertConfirmed(confirm: boolean | undefined): void {
  if (confirm !== true) {
    throw new NoraRequestError("Explicit user confirmation (confirm: true) is required before writing.", "CONFIRMATION_REQUIRED");
  }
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

export function isSensitiveKeyName(key: string): boolean {
  const words = splitKeyWords(key);
  if (words.length === 0) return false;

  if (words.some((w) => ALWAYS_SENSITIVE_WORDS.has(w))) return true;
  const flat = words.join("");
  if (FLAT_SENSITIVE_COMPOUND_PATTERN.test(flat)) return true;

  const hasCredentialQualifier = words.some((w) => CREDENTIAL_QUALIFIER_WORDS.has(w));

  if (words.includes("token") || words.includes("tokens")) {
    if (hasCredentialQualifier) return true;
    return !words.some((w) => LLM_TOKEN_CONTEXT_WORDS.has(w));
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
 * Non-connection Chat Completion preset keys mapped to their ST 1.19.1 `oai_settings`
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
  return patch;
}

export async function ensureCharacterRegexAllowed(
  http: Pick<NoraHttpClient, "post">,
  avatar: string,
): Promise<{ allowed: boolean; added: boolean }> {
  const safeAvatar = assertSafeRelativeSegment(avatar.trim(), "avatar");
  const { settings } = await readStSettings(http);
  const extSettings = isRecord(settings.extension_settings) ? { ...settings.extension_settings } : {};
  const current = asStringArray(extSettings.character_allowed_regex);
  if (current.includes(safeAvatar)) {
    return { allowed: true, added: false };
  }
  const nextAllowed = [...current, safeAvatar];
  extSettings.character_allowed_regex = nextAllowed;
  await saveStSettings(http, {
    ...settings,
    extension_settings: extSettings,
  });
  const after = await readStSettings(http);
  const afterExt = isRecord(after.settings.extension_settings) ? after.settings.extension_settings : {};
  const verified = asStringArray(afterExt.character_allowed_regex);
  if (!verified.includes(safeAvatar)) {
    throw new NoraRequestError("Failed to verify character_allowed_regex update.", "NORA_SETTINGS_VERIFY_FAILED");
  }
  return { allowed: true, added: true };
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

export {
  capturePreEditSnapshot,
  DEFAULT_MAX_PRE_EDIT_SNAPSHOTS,
  PRE_EDIT_SNAPSHOTS_DIR,
  resolveSnapshotStateRoot,
  sanitizeSnapshotKey,
  type PreEditSnapshotDomain,
  type PreEditSnapshotReceipt,
} from "./snapshots.js";
