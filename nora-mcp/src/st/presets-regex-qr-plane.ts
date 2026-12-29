import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { NoraMcpConfig } from "../config.js";
import { NoraRequestError } from "../errors.js";
import { assertSafeRelativeSegment, resolveInsideRoot } from "./path-guard.js";
import { redactSecrets } from "./redact.js";
import { foldBoundedJson, MAX_BOUNDED_FOLD_CHARS, resolveSafeJsonPath } from "./bounded-fold.js";
import {
  applyPresetRuntimeAllowlists,
  assertConfirmed,
  assertHeavyFrontendRegexMutationAllowed,
  assertNoSensitiveFields,
  atomicWriteExportFile,
  buildAndVerifyPresetRuntimeReceipt,
  buildOpenAiPresetOaiPatch,
  capturePreEditSnapshot,
  detectPresetRuntimeFeatures,
  ensureCharacterRegexAllowed,
  extractOpenAiPresetFromOaiSettings,
  extractTavernHelperScripts,
  fetchCharacterCard,
  type HttpSubset,
  inspectCardRuntimeReadiness,
  isHeavyFrontendRegexScript,
  isRecord,
  measureJsonChars,
  patchTavernHelperExtensions,
  type PreEditSnapshotReceipt,
  type PresetRuntimeAllowedReceipt,
  readStSettings,
  resolveCharacterAvatar,
  resolveSnapshotStateRoot,
  saveStSettings,
  stripSensitiveFields,
  type TavernHelperScriptItemPatch,
  type TavernHelperScriptPatchChange,
  truncateText,
  verifyTavernHelperScriptChanges,
} from "./st-helpers.js";
import {
  ST_OPENAI_DEFAULT_PRESET,
  ST_PRESET_ALLOWED_KEYS_BY_API,
  validatePresetPayload,
} from "./st-builtin-defaults.js";

export type PresetApiId =
  | "openai"
  | "textgenerationwebui"
  | "novel"
  | "kobold"
  | "instruct"
  | "context"
  | "sysprompt"
  | "reasoning";

const PRESET_API_DIRS: Record<PresetApiId, string> = {
  openai: "OpenAI Settings",
  textgenerationwebui: "TextGen Settings",
  novel: "NovelAI Settings",
  kobold: "KoboldAI Settings",
  instruct: "instruct",
  context: "context",
  sysprompt: "sysprompt",
  reasoning: "reasoning",
};

const ALL_PRESET_APIS = Object.keys(PRESET_API_DIRS) as PresetApiId[];

const NON_OPENAI_PRESET_EXCLUDED_KEYS = new Set([
  "api_server",
  "server_urls",
  "streaming_url",
  "model_novel",
  "streaming_novel",
  "streaming_kobold",
  "mancer_model",
  "togetherai_model",
  "ollama_model",
  "vllm_model",
  "aphrodite_model",
  "llamacpp_model",
  "custom_model",
  "infermaticai_model",
  "dreamgen_model",
  "openrouter_model",
  "featherless_model",
  "tabby_model",
  "generic_model",
]);

function filterNonOpenAiPresetFields(presetData: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(presetData)) {
    if (NON_OPENAI_PRESET_EXCLUDED_KEYS.has(k)) continue;
    out[k] = structuredClone(v);
  }
  return out;
}

type ConfigSubset = Pick<NoraMcpConfig, "userDataRoot"> & Partial<Pick<NoraMcpConfig, "stateRoot" | "uploadRoot">>;

export interface PromptBlockInput {
  identifier: string;
  name?: string;
  role?: "system" | "user" | "assistant";
  content?: string;
  system_prompt?: boolean;
  marker?: boolean;
  injection_position?: number;
  injection_depth?: number;
  injection_order?: number;
  forbid_overrides?: boolean;
}

export interface PromptPatchInput {
  identifier: string;
  name?: string;
  role?: "system" | "user" | "assistant";
  enabled?: boolean;
  replacements?: Array<{
    find: string;
    replace: string;
    replaceAll?: boolean;
  }>;
}

export interface PresetRegexPatchInput {
  enable?: string[];
  disable?: string[];
  delete?: string[];
  clearAll?: boolean;
}

export interface PresetScriptPatchInput {
  enable?: string[];
  disable?: string[];
  delete?: string[];
  clearAll?: boolean;
  items?: TavernHelperScriptItemPatch[];
}

export interface SavePresetRequest {
  name: string;
  apiId?: PresetApiId;
  basePresetName?: string;
  preset?: Record<string, unknown>;
  sampling?: {
    temperature?: number;
    top_p?: number;
    top_k?: number;
    top_a?: number;
    min_p?: number;
    repetition_penalty?: number;
    frequency_penalty?: number;
    presence_penalty?: number;
    openai_max_tokens?: number;
    openai_max_context?: number;
    openai_token_limit_parameter?: "auto" | "max_tokens" | "max_completion_tokens";
    stream_openai?: boolean;
    reasoning_effort?: string;
    show_thoughts?: boolean;
    custom_prompt_post_processing?: string;
    seed?: number;
  };
  prompts?: PromptBlockInput[];
  promptPatches?: PromptPatchInput[];
  promptOrder?: Array<{ identifier: string; enabled: boolean }>;
  removePromptIdentifiers?: string[];
  presetRegexPatch?: PresetRegexPatchInput;
  presetScriptPatch?: PresetScriptPatchInput;
  removeExtensionKeys?: string[];
  allowPresetRuntime?: boolean;
  selectActive?: boolean;
  confirm?: boolean;
}

export interface UpsertRegexRequest {
  scope?: "global" | "character";
  avatar?: string;
  id?: string;
  scriptName: string;
  findRegex: string;
  replaceString: string;
  trimStrings?: string[];
  placement?: number[];
  disabled?: boolean;
  markdownOnly?: boolean;
  promptOnly?: boolean;
  runOnEdit?: boolean;
  substituteRegex?: 0 | 1 | 2;
  minDepth?: number | null;
  maxDepth?: number | null;
  allowDisableHeavyFrontend?: boolean;
  confirm?: boolean;
}

export interface QuickReplyItemInput {
  id?: number;
  label: string;
  title?: string;
  message: string;
  isHidden?: boolean;
  automationId?: string;
  executeOnStartup?: boolean;
  executeOnUser?: boolean;
  executeOnAi?: boolean;
  executeOnChatChange?: boolean;
  executeOnGroupMemberDraft?: boolean;
  executeOnNewChat?: boolean;
}

export interface UpsertQuickReplySetRequest {
  name: string;
  disableSend?: boolean;
  placeBeforeInput?: boolean;
  injectInput?: boolean;
  color?: string;
  qrList: QuickReplyItemInput[];
  enableGlobal?: boolean;
  confirm?: boolean;
}

export interface ManageRegexRequest {
  action: "reorder" | "preset_upsert" | "preset_delete" | "dry_run";
  scope?: "global" | "character" | "preset";
  avatar?: string;
  presetName?: string;
  apiId?: PresetApiId;
  orderedIds?: string[];
  id?: string;
  scriptName?: string;
  findRegex?: string;
  replaceString?: string;
  trimStrings?: string[];
  placement?: number[];
  disabled?: boolean;
  markdownOnly?: boolean;
  promptOnly?: boolean;
  runOnEdit?: boolean;
  substituteRegex?: 0 | 1 | 2;
  minDepth?: number | null;
  maxDepth?: number | null;
  allowPresetRegex?: boolean;
  allowDisableHeavyFrontend?: boolean;
  sampleText?: string;
  includeDisabled?: boolean;
  confirm?: boolean;
}

export interface ManageQuickReplyRequest {
  action: "bind_character" | "unbind_character" | "add_item" | "update_item" | "delete_item";
  name: string;
  avatar?: string;
  isVisible?: boolean;
  id?: number;
  label?: string;
  item?: Partial<QuickReplyItemInput>;
  confirm?: boolean;
}

const MAX_DRY_RUN_INPUT_CHARS = 8000;
const MAX_DRY_RUN_PATTERN_CHARS = 1000;
const MAX_DRY_RUN_OUTPUT_CHARS = 12000;
const MAX_DRY_RUN_MATCHES_PER_SCRIPT = 500;
const SAFE_REGEX_FLAGS = new Set(["g", "i", "m", "s", "u"]);
const PROMPT_ORDER_SUMMARY_THRESHOLD_CHARS = 2000;
const PROMPT_ORDER_SAMPLE_LIMIT = 12;

interface PromptOrderGroup {
  character_id?: unknown;
  order: Record<string, unknown>[];
}

function extractPromptOrderGroups(rawPromptOrder: unknown): PromptOrderGroup[] {
  if (!Array.isArray(rawPromptOrder)) return [];
  const groups: PromptOrderGroup[] = [];
  for (const item of rawPromptOrder) {
    if (!isRecord(item) || !Array.isArray(item.order)) continue;
    groups.push({
      character_id: item.character_id,
      order: item.order.filter(isRecord),
    });
  }
  return groups;
}

function selectActivePromptOrderGroup(groups: PromptOrderGroup[]): PromptOrderGroup | null {
  if (groups.length === 0) return null;
  return groups.find((g) => g.character_id === 100001 || g.character_id === "100001") ?? groups[0];
}

export function computePresetPromptStats(
  allPrompts: Record<string, unknown>[],
  rawPromptOrder: unknown,
): {
  promptContentChars: number;
  enabledPromptCount: number;
  enabledPromptContentChars: number;
} {
  let promptContentChars = 0;
  for (const p of allPrompts) {
    if (typeof p.content === "string") {
      promptContentChars += p.content.length;
    }
  }

  const activeGroup = selectActivePromptOrderGroup(extractPromptOrderGroups(rawPromptOrder));
  if (activeGroup) {
    const enabledIds = new Set<string>();
    let enabledPromptCount = 0;
    for (const entry of activeGroup.order) {
      if (entry.enabled === true) {
        enabledPromptCount += 1;
        if (typeof entry.identifier === "string" && entry.identifier.length > 0) {
          enabledIds.add(entry.identifier);
        }
      }
    }
    let enabledPromptContentChars = 0;
    for (const p of allPrompts) {
      if (typeof p.identifier === "string" && enabledIds.has(p.identifier) && typeof p.content === "string") {
        enabledPromptContentChars += p.content.length;
      }
    }
    return {
      promptContentChars,
      enabledPromptCount,
      enabledPromptContentChars,
    };
  }

  let enabledPromptCount = 0;
  let enabledPromptContentChars = 0;
  for (const p of allPrompts) {
    if (p.enabled !== false) {
      enabledPromptCount += 1;
      if (typeof p.content === "string") {
        enabledPromptContentChars += p.content.length;
      }
    }
  }
  return {
    promptContentChars,
    enabledPromptCount,
    enabledPromptContentChars,
  };
}

const CORE_PRESET_SETTING_KEYS = [
  "temperature",
  "top_p",
  "top_k",
  "top_a",
  "min_p",
  "repetition_penalty",
  "frequency_penalty",
  "presence_penalty",
  "openai_max_context",
  "openai_max_tokens",
  "openai_token_limit_parameter",
  "max_context_unlocked",
  "stream_openai",
  "function_calling",
  "custom_prompt_post_processing",
  "squash_system_messages",
  "use_sysprompt",
  "names_behavior",
  "show_thoughts",
  "reasoning_effort",
  "seed",
] as const;

const PLACEHOLDER_WARNING_PATTERN = /\[请填写[^\]]{0,40}\]|【请填写[^】]{0,40}】|<请填写[^>]{0,40}>|\{\{\s*TODO\b[^}]{0,40}\}\}|\b(?:YOUR_[A-Z0-9_]+_HERE|PLACEHOLDER)\b/gi;

function extractEnabledPromptSet(
  allPrompts: Record<string, unknown>[],
  rawPromptOrder: unknown,
): { enabledIds: Set<string>; orderedPrompts: Record<string, unknown>[] } {
  const byId = new Map<string, Record<string, unknown>>();
  for (const p of allPrompts) {
    if (typeof p.identifier === "string" && p.identifier.length > 0) {
      byId.set(p.identifier, p);
    }
  }
  const activeGroup = selectActivePromptOrderGroup(extractPromptOrderGroups(rawPromptOrder));
  if (activeGroup && activeGroup.order.length > 0) {
    const enabledIds = new Set<string>();
    const ordered: Record<string, unknown>[] = [];
    const seen = new Set<string>();
    for (const entry of activeGroup.order) {
      const id = typeof entry.identifier === "string" ? entry.identifier : "";
      if (!id) continue;
      if (entry.enabled === true) enabledIds.add(id);
      const found = byId.get(id);
      if (found && !seen.has(id)) {
        seen.add(id);
        ordered.push(found);
      }
    }
    for (const p of allPrompts) {
      const id = typeof p.identifier === "string" ? p.identifier : "";
      if (!id || !seen.has(id)) ordered.push(p);
    }
    return { enabledIds, orderedPrompts: ordered };
  }
  const enabledIds = new Set<string>();
  for (const p of allPrompts) {
    if (typeof p.identifier === "string" && p.enabled !== false) {
      enabledIds.add(p.identifier);
    }
  }
  return { enabledIds, orderedPrompts: allPrompts };
}

function inferModuleEnabledFlag(node: Record<string, unknown>): boolean | undefined {
  if (typeof node.enabled === "boolean") return node.enabled;
  if (typeof node.isEnabled === "boolean") return node.isEnabled;
  if (typeof node.enable === "boolean") return node.enable;
  if (typeof node.disabled === "boolean") return !node.disabled;
  return undefined;
}

export interface PresetL1Diagnostics {
  coreSettings: Record<string, unknown>;
  placeholderWarnings: Array<{ identifier: string; name: string; matches: string[] }>;
  promptDirectory: Array<Record<string, unknown> | string>;
  extensionsSummary: {
    extensionKeys: string[];
    tavernHelperScripts: {
      count: number;
      enabledCount: number;
      scripts: Array<Record<string, unknown>>;
    };
    regexScripts: {
      count: number;
      enabledCount: number;
      scripts: Array<Record<string, unknown>>;
    };
    modules: Record<string, Record<string, unknown>>;
  };
}

export function buildPresetL1Diagnostics(
  sanitizedObj: Record<string, unknown>,
  options: {
    maxDirectoryItems?: number;
    maxPreviewChars?: number;
    omitPreview?: boolean;
    enabledOnlyPreview?: boolean;
    compactLines?: boolean;
  } = {},
): PresetL1Diagnostics {
  const maxDirectoryItems = Math.max(5, Math.min(400, Math.floor(options.maxDirectoryItems ?? 400)));
  const maxPreviewChars = Math.max(12, Math.min(100, Math.floor(options.maxPreviewChars ?? 48)));

  const coreSettings: Record<string, unknown> = {};
  for (const key of CORE_PRESET_SETTING_KEYS) {
    if (sanitizedObj[key] !== undefined) {
      coreSettings[key] = sanitizedObj[key];
    }
  }
  if (!("function_calling" in coreSettings)) coreSettings.function_calling = false;
  if (!("stream_openai" in coreSettings)) coreSettings.stream_openai = null;
  if (!("custom_prompt_post_processing" in coreSettings)) coreSettings.custom_prompt_post_processing = null;

  const allPrompts = Array.isArray(sanitizedObj.prompts) ? sanitizedObj.prompts.filter(isRecord) : [];
  const { enabledIds, orderedPrompts } = extractEnabledPromptSet(allPrompts, sanitizedObj.prompt_order);
  const omitPreview = options.omitPreview === true;
  const enabledOnlyPreview = options.enabledOnlyPreview === true;
  const compactLines = options.compactLines === true;

  const placeholderWarnings: Array<{ identifier: string; name: string; matches: string[] }> = [];
  const promptDirectory: Array<Record<string, unknown> | string> = [];

  for (const p of orderedPrompts) {
    const id = typeof p.identifier === "string" ? p.identifier : "";
    const name = typeof p.name === "string" ? p.name : id;
    const role = typeof p.role === "string" ? p.role : "system";
    const content = typeof p.content === "string" ? p.content : "";
    const enabled = id ? enabledIds.has(id) : p.enabled !== false;

    if (enabled && content && placeholderWarnings.length < 10) {
      PLACEHOLDER_WARNING_PATTERN.lastIndex = 0;
      const hits: string[] = [];
      let m: RegExpExecArray | null;
      while ((m = PLACEHOLDER_WARNING_PATTERN.exec(content)) !== null && hits.length < 4) {
        if (!hits.includes(m[0])) hits.push(m[0]);
      }
      if (hits.length > 0) {
        placeholderWarnings.push({ identifier: id, name: name.slice(0, 60), matches: hits });
      }
    }

    if (promptDirectory.length < maxDirectoryItems) {
      const compactPreview = !omitPreview && content && (!enabledOnlyPreview || enabled)
        ? truncateText(content.replace(/[|\s]+/g, " ").trim(), maxPreviewChars, "…").text
        : "";
      if (compactLines) {
        const shortName = name.replace(/[|\s]+/g, " ").trim().slice(0, 28);
        const rolePart = role !== "system" ? `|${role}` : "";
        const previewPart = compactPreview ? `|${compactPreview}` : "";
        promptDirectory.push(`${enabled ? "+" : "-"} ${id}|${shortName}${rolePart}|${content.length}c${previewPart}`);
      } else {
        promptDirectory.push({
          identifier: id,
          name: name.slice(0, 60),
          role,
          enabled,
          ...(p.marker === true ? { marker: true } : {}),
          contentChars: content.length,
          ...(compactPreview ? { preview: compactPreview } : {}),
        });
      }
    }
  }

  const extensions = isRecord(sanitizedObj.extensions) ? sanitizedObj.extensions : {};
  const extensionKeys = Object.keys(extensions);

  const helperScripts = extractTavernHelperScripts(extensions);
  const omitHelperPreview = helperScripts.length > 15;
  const tavernHelperScripts = {
    count: helperScripts.length,
    enabledCount: helperScripts.filter((s) => s.enabled).length,
    scripts: helperScripts.slice(0, 40).map((s) => ({
      id: s.id,
      name: s.name.slice(0, 80),
      enabled: s.enabled,
      buttonEnabled: s.buttonEnabled,
      buttons: s.buttons,
      contentChars: s.contentChars,
      ...(s.folder ? { folder: s.folder.slice(0, 60) } : {}),
      ...(!omitHelperPreview ? { preview: truncateText(s.content.replace(/\s+/g, " ").trim(), 80, "…").text } : {}),
    })),
  };

  const rawRegexScripts = Array.isArray(extensions.regex_scripts) ? extensions.regex_scripts.filter(isRecord) : [];
  const compactRegexList = rawRegexScripts.length > 20;
  const regexScripts = {
    count: rawRegexScripts.length,
    enabledCount: rawRegexScripts.filter((r) => r.disabled !== true).length,
    scripts: rawRegexScripts.slice(0, 50).map((r, idx) => {
      const rep = typeof r.replaceString === "string" ? r.replaceString : "";
      const heavy = isHeavyFrontendRegexScript(r);
      return {
        id: typeof r.id === "string" && r.id.trim() ? r.id.trim() : `preset-rx-${idx}`,
        scriptName: String(r.scriptName ?? "").slice(0, compactRegexList ? 48 : 80),
        enabled: r.disabled !== true,
        replaceStringChars: rep.length,
        ...(!compactRegexList || heavy ? { isHeavyFrontendHtml: heavy } : {}),
      };
    }),
  };

  const modules: Record<string, Record<string, unknown>> = {};
  for (const extKey of extensionKeys.slice(0, 20)) {
    if (extKey === "tavern_helper" || extKey === "TavernHelper_scripts" || extKey === "regex_scripts") continue;
    const val = extensions[extKey];
    const totalChars = measureJsonChars(val);
    if (isRecord(val)) {
      const enabledFlag = inferModuleEnabledFlag(val);
      const subModules: Array<Record<string, unknown>> = [];
      for (const [subKey, subVal] of Object.entries(val).slice(0, 15)) {
        if (subKey === "enabled" || subKey === "isEnabled" || subKey === "enable" || subKey === "disabled") continue;
        const subEntry: Record<string, unknown> = {
          key: subKey,
          type: Array.isArray(subVal) ? "array" : (isRecord(subVal) ? "object" : typeof subVal),
          totalChars: measureJsonChars(subVal),
        };
        if (isRecord(subVal)) {
          const subEnabled = inferModuleEnabledFlag(subVal);
          if (subEnabled !== undefined) subEntry.enabled = subEnabled;
        }
        subModules.push(subEntry);
      }
      modules[extKey] = {
        type: "object",
        totalChars,
        ...(enabledFlag !== undefined ? { enabled: enabledFlag } : {}),
        keyCount: Object.keys(val).length,
        ...(subModules.length > 0 ? { subModules } : {}),
      };
    } else if (Array.isArray(val)) {
      modules[extKey] = { type: "array", length: val.length, totalChars };
    } else {
      modules[extKey] = {
        type: typeof val,
        totalChars,
        preview: truncateText(String(val ?? ""), 80, "…").text,
      };
    }
  }

  return {
    coreSettings,
    placeholderWarnings,
    promptDirectory,
    extensionsSummary: {
      extensionKeys,
      tavernHelperScripts,
      regexScripts,
      modules,
    },
  };
}

function collectExtensionQueryHits(
  node: unknown,
  needleLower: string,
  curPath: string,
  out: Array<{ path: string; preview: string }>,
  depth = 0,
): void {
  if (depth > 8 || out.length >= 12 || node === null || node === undefined) return;
  if (typeof node === "string") {
    const idx = node.toLowerCase().indexOf(needleLower);
    if (idx >= 0) {
      const start = Math.max(0, idx - 40);
      const snippet = node.slice(start, start + 140).replace(/\s+/g, " ").trim();
      out.push({ path: curPath, preview: snippet });
    }
    return;
  }
  if (Array.isArray(node)) {
    for (let i = 0; i < Math.min(node.length, 60) && out.length < 12; i += 1) {
      collectExtensionQueryHits(node[i], needleLower, `${curPath}[${i}]`, out, depth + 1);
    }
    return;
  }
  if (isRecord(node)) {
    for (const [k, v] of Object.entries(node)) {
      if (out.length >= 12) break;
      const nextPath = curPath ? `${curPath}.${k}` : k;
      if (k.toLowerCase().includes(needleLower)) {
        out.push({
          path: nextPath,
          preview: truncateText(JSON.stringify(v ?? null), 120, "…").text,
        });
        continue;
      }
      collectExtensionQueryHits(v, needleLower, nextPath, out, depth + 1);
    }
  }
}

function summarizePromptOrder(rawPromptOrder: unknown[], size: number): Record<string, unknown> {
  const groups = extractPromptOrderGroups(rawPromptOrder);
  const activeGroup = selectActivePromptOrderGroup(groups);
  const activeOrder = activeGroup ? activeGroup.order : [];
  let enabledEntries = 0;
  for (const entry of activeOrder) {
    if (entry.enabled === true) enabledEntries += 1;
  }
  const totalEntries = activeOrder.length;
  const disabledEntries = totalEntries - enabledEntries;
  const sampleOrder = activeOrder.slice(0, PROMPT_ORDER_SAMPLE_LIMIT).map((entry) => ({
    identifier: typeof entry.identifier === "string" ? entry.identifier : String(entry.identifier ?? ""),
    enabled: entry.enabled === true,
  }));

  return {
    truncated: true,
    totalChars: size,
    groupCount: groups.length,
    totalEntries,
    enabledEntries,
    disabledEntries,
    sampleOrder,
  };
}

function hasUnsafeRegexPattern(pattern: string): boolean {
  // Block nested quantifiers such as (a+)+, (a*)*, ([a-z]+){2,}, (.*)+ that cause catastrophic backtracking
  if (/\((?:[^()\\]|\\.)*[+*](?:[^()\\]|\\.)*\)\s*[+*?{]/.test(pattern)) return true;
  if (/\((?:[^()\\]|\\.)*\{[0-9,]+\}(?:[^()\\]|\\.)*\)\s*[+*?{]/.test(pattern)) return true;
  // Block huge repetition quantifiers like {1000,} or {0,9999}
  if (/\{\s*\d{4,}\s*(?:,\s*\d*\s*)?\}/.test(pattern)) return true;
  if (/\{\s*\d*\s*,\s*\d{4,}\s*\}/.test(pattern)) return true;
  // Block backreferences followed by unbounded quantifiers
  if (/\\[1-9]\s*[+*]/.test(pattern)) return true;
  return false;
}

function compileSafeDryRunRegex(rawFindRegex: string): RegExp {
  const raw = String(rawFindRegex || "");
  if (!raw || raw.length > MAX_DRY_RUN_PATTERN_CHARS) {
    throw new NoraRequestError(
      `findRegex must be between 1 and ${MAX_DRY_RUN_PATTERN_CHARS} characters.`,
      "NORA_REGEX_INVALID",
    );
  }
  let pattern = raw;
  let flags = "g";
  const slashMatch = /^\/([\s\S]*)\/([a-zA-Z]*)$/.exec(raw);
  if (slashMatch) {
    pattern = slashMatch[1];
    flags = slashMatch[2] || "";
  }
  if (!pattern) {
    throw new NoraRequestError("findRegex pattern must not be empty.", "NORA_REGEX_INVALID");
  }
  for (const ch of flags) {
    if (!SAFE_REGEX_FLAGS.has(ch)) {
      throw new NoraRequestError(`Unsupported regex flag '${ch}' in dry_run.`, "NORA_REGEX_INVALID");
    }
  }
  if (hasUnsafeRegexPattern(pattern)) {
    throw new NoraRequestError(
      "Regex pattern contains nested or unbounded quantifiers blocked by ReDoS safety guard.",
      "NORA_REGEX_UNSAFE_PATTERN",
    );
  }
  try {
    return new RegExp(pattern, flags);
  } catch (error) {
    throw new NoraRequestError(
      `Invalid regex syntax: ${error instanceof Error ? error.message : String(error)}`,
      "NORA_REGEX_INVALID",
    );
  }
}

function applySafeRegexScript(
  script: { findRegex: string; replaceString: string; trimStrings?: string[] },
  input: string,
): { output: string; matchCount: number; matchLimitHit: boolean } {
  const regex = compileSafeDryRunRegex(script.findRegex);
  const trimStrings = Array.isArray(script.trimStrings)
    ? script.trimStrings.filter((t): t is string => typeof t === "string" && t.length > 0)
    : [];
  const rawReplace = typeof script.replaceString === "string" ? script.replaceString : "";
  const template = rawReplace.replace(/\{\{match\}\}/gi, "$0");

  const renderReplacement = (match: RegExpExecArray): string => {
    return template.replace(/\$(\d+)|\$<([^>]+)>/g, (_, num: string | undefined, groupName: string | undefined) => {
      let captured: string | undefined;
      if (num !== undefined) {
        captured = match[Number(num)];
      } else if (groupName !== undefined) {
        captured = match.groups ? match.groups[groupName] : undefined;
      }
      if (!captured) return "";
      let cleaned = captured;
      for (const trim of trimStrings) {
        cleaned = cleaned.replaceAll(trim, "");
      }
      return cleaned;
    });
  };

  if (!regex.global) {
    const match = regex.exec(input);
    if (!match) return { output: input, matchCount: 0, matchLimitHit: false };
    const replaced = renderReplacement(match);
    const out = input.slice(0, match.index) + replaced + input.slice(match.index + match[0].length);
    return { output: out, matchCount: 1, matchLimitHit: false };
  }

  let output = "";
  let lastIndex = 0;
  let matchCount = 0;
  let matchLimitHit = false;
  regex.lastIndex = 0;

  while (true) {
    const match = regex.exec(input);
    if (!match) break;
    if (matchCount >= MAX_DRY_RUN_MATCHES_PER_SCRIPT) {
      matchLimitHit = true;
      break;
    }
    output += input.slice(lastIndex, match.index);
    output += renderReplacement(match);
    lastIndex = match.index + match[0].length;
    matchCount += 1;
    if (output.length > MAX_DRY_RUN_OUTPUT_CHARS * 2) {
      matchLimitHit = true;
      break;
    }
    if (match[0].length === 0) {
      regex.lastIndex += 1;
      if (regex.lastIndex > input.length) break;
    }
  }
  output += input.slice(lastIndex);
  return { output, matchCount, matchLimitHit };
}

export class StPresetsRegexQrPlane {
  constructor(
    private readonly config: ConfigSubset,
    private readonly http: HttpSubset,
  ) {}

  private presetFolder(apiId: PresetApiId): string {
    const folder = PRESET_API_DIRS[apiId];
    if (!folder) {
      throw new NoraRequestError(`Unsupported preset apiId '${String(apiId)}'.`, "NORA_PRESET_INVALID");
    }
    return path.join(this.config.userDataRoot, folder);
  }

  private async listJsonNames(dir: string): Promise<string[]> {
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
    return entries
      .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith(".json"))
      .map((entry) => path.parse(entry.name).name)
      .sort();
  }

  async listPresets(request: { apiId?: PresetApiId } = {}): Promise<Record<string, unknown>> {
    const { settings } = await readStSettings(this.http);
    const oai = isRecord(settings.oai_settings) ? settings.oai_settings : {};
    const tg = isRecord(settings.textgenerationwebui_settings) ? settings.textgenerationwebui_settings : {};
    const nai = isRecord(settings.nai_settings) ? settings.nai_settings : {};
    const kai = isRecord(settings.kai_settings) ? settings.kai_settings : {};
    const pu = isRecord(settings.power_user) ? settings.power_user : {};
    const puInstruct = isRecord(pu.instruct) ? pu.instruct : {};
    const puContext = isRecord(pu.context) ? pu.context : {};
    const puSysprompt = isRecord(pu.sysprompt) ? pu.sysprompt : {};
    const puReasoning = isRecord(pu.reasoning) ? pu.reasoning : {};

    const targetApis = request.apiId ? [request.apiId] : ALL_PRESET_APIS;
    const presetsByApi: Record<string, string[]> = {};
    for (const apiId of targetApis) {
      presetsByApi[apiId] = await this.listJsonNames(this.presetFolder(apiId));
    }

    const activePrompts = Array.isArray(oai.prompts) ? oai.prompts.filter(isRecord) : [];
    const promptStats = computePresetPromptStats(activePrompts, oai.prompt_order);
    const activeSettings: Record<string, unknown> = {
      presetName: typeof oai.preset_settings_openai === "string" ? oai.preset_settings_openai : null,
      openai_max_context: typeof oai.openai_max_context === "number" ? oai.openai_max_context : null,
      openai_max_tokens: typeof oai.openai_max_tokens === "number" ? oai.openai_max_tokens : null,
      temperature: typeof oai.temp_openai === "number" ? oai.temp_openai : null,
      top_p: typeof oai.top_p_openai === "number" ? oai.top_p_openai : null,
      top_k: typeof oai.top_k_openai === "number" ? oai.top_k_openai : null,
      top_a: typeof oai.top_a_openai === "number" ? oai.top_a_openai : null,
      min_p: typeof oai.min_p_openai === "number" ? oai.min_p_openai : null,
      repetition_penalty: typeof oai.repetition_penalty_openai === "number" ? oai.repetition_penalty_openai : null,
      frequency_penalty: typeof oai.freq_pen_openai === "number" ? oai.freq_pen_openai : null,
      presence_penalty: typeof oai.pres_pen_openai === "number" ? oai.pres_pen_openai : null,
      stream_openai: typeof oai.stream_openai === "boolean" ? oai.stream_openai : null,
      reasoning_effort: typeof oai.reasoning_effort === "string" ? oai.reasoning_effort : null,
      show_thoughts: typeof oai.show_thoughts === "boolean" ? oai.show_thoughts : null,
      custom_prompt_post_processing: typeof oai.custom_prompt_post_processing === "string" ? oai.custom_prompt_post_processing : null,
      bias_preset_selected: typeof oai.bias_preset_selected === "string" ? oai.bias_preset_selected : null,
      promptCount: activePrompts.length,
      ...promptStats,
    };

    const pickStr = (val: unknown): string | null => (typeof val === "string" && val.trim() ? val.trim() : null);
    const activePresetsByApi: Record<PresetApiId, Record<string, unknown>> = {
      openai: { name: pickStr(oai.preset_settings_openai) },
      textgenerationwebui: { name: pickStr(tg.preset) },
      novel: { name: pickStr(nai.preset_settings_novel) },
      kobold: { name: pickStr(kai.preset_settings) ?? pickStr(settings.preset_settings) },
      instruct: { name: pickStr(puInstruct.preset), enabled: Boolean(puInstruct.enabled) },
      context: { name: pickStr(puContext.preset) },
      sysprompt: { name: pickStr(puSysprompt.name) ?? pickStr(puSysprompt.preset), enabled: Boolean(puSysprompt.enabled) },
      reasoning: {
        name: pickStr(puReasoning.name) ?? pickStr(puReasoning.preset),
        autoParse: Boolean(puReasoning.auto_parse),
        addToPrompts: Boolean(puReasoning.add_to_prompts),
      },
    };

    return {
      ok: true,
      readOnly: true,
      activeChatPreset: typeof oai.preset_settings_openai === "string" ? oai.preset_settings_openai : null,
      activeSettings,
      activePresetsByApi,
      presetsByApi,
    };
  }

  async inspectPreset(request: {
    name: string;
    apiId?: PresetApiId;
    identifier?: string;
    extensionKey?: string;
    scriptName?: string;
    query?: string;
    jsonPath?: string;
    promptOffset?: number;
    promptLimit?: number;
    full?: boolean;
    maxPromptChars?: number;
    maxPrompts?: number;
    maxChars?: number;
  }): Promise<Record<string, unknown>> {
    const apiId = request.apiId || "openai";
    const safeName = assertSafeRelativeSegment(request.name.trim(), "preset name");
    const folder = this.presetFolder(apiId);
    const filePath = await resolveInsideRoot(folder, `${safeName}.json`, { rejectSymlinkLeaf: true });
    const parsed = JSON.parse(await fs.readFile(filePath, "utf8"));
    if (!isRecord(parsed)) {
      throw new NoraRequestError("Preset file is not a valid JSON object.", "NORA_PRESET_INVALID");
    }
    const { sanitized, redactedKeys } = stripSensitiveFields(parsed);
    const sanitizedObj = isRecord(sanitized) ? sanitized : {};
    const totalChars = measureJsonChars(sanitizedObj);
    const allPrompts = Array.isArray(sanitizedObj.prompts) ? sanitizedObj.prompts.filter(isRecord) : null;
    const promptCount = allPrompts ? allPrompts.length : 0;
    const promptStatsFields = allPrompts
      ? {
          promptCount: allPrompts.length,
          ...computePresetPromptStats(allPrompts, sanitizedObj.prompt_order),
        }
      : {};
    const FULL_PRESET_SAFE_CEILING = 36000;
    const defaultL1Budget = promptCount > 180 ? 22000 : (promptCount > 100 ? 16000 : 12000);
    const maxBudget = request.full === true
      ? Math.max(1000, Math.min(FULL_PRESET_SAFE_CEILING, Math.floor(request.maxChars ?? FULL_PRESET_SAFE_CEILING)))
      : Math.max(1000, Math.min(MAX_BOUNDED_FOLD_CHARS, Math.floor(request.maxChars ?? defaultL1Budget)));

    const enforceFinalBudget = (
      payload: Record<string, unknown>,
      focusPaths: readonly string[],
    ): Record<string, unknown> => {
      if (request.full === true || measureJsonChars(payload) <= maxBudget) return payload;
      const marked: Record<string, unknown> = { ...payload, truncated: true };
      const folded = foldBoundedJson(marked, {
        maxChars: maxBudget,
        focusPaths,
        alreadySanitized: true,
        previewChars: 80,
      });
      if (!isRecord(folded.value)) return marked;
      const out: Record<string, unknown> = {
        ...folded.value,
        ok: true,
        readOnly: true,
        apiId,
        name: safeName,
        truncated: true,
      };
      if (measureJsonChars(out) > maxBudget) {
        const refold = foldBoundedJson(out, {
          maxChars: Math.max(512, maxBudget - 32),
          focusPaths,
          alreadySanitized: true,
          previewChars: 60,
        });
        if (isRecord(refold.value)) {
          return {
            ...refold.value,
            ok: true,
            readOnly: true,
            apiId,
            name: safeName,
            truncated: true,
          };
        }
      }
      return out;
    };

    // L2: safe jsonPath drill-down
    if (typeof request.jsonPath === "string" && request.jsonPath.trim()) {
      const targetPath = request.jsonPath.trim();
      const resolvedValue = resolveSafeJsonPath(sanitizedObj, targetPath, { rootAlias: "preset" });
      const folded = request.full === true
        ? { value: resolvedValue, folded: false, foldedPaths: [] as string[] }
        : foldBoundedJson(resolvedValue, {
            maxChars: Math.max(512, maxBudget - 800),
            alreadySanitized: true,
            pathPrefix: targetPath,
          });
      return {
        ok: true,
        readOnly: true,
        apiId,
        name: safeName,
        mode: "json-path",
        jsonPath: targetPath,
        value: folded.value,
        folded: folded.folded,
        ...(folded.foldedPaths.length > 0 ? { foldedPaths: folded.foldedPaths } : {}),
        redactedKeys,
        truncated: folded.folded,
        totalChars,
        ...promptStatsFields,
      };
    }

    // L2: extensionKey drill-down (e.g. "SPreset.OutputPreprocessing")
    if (typeof request.extensionKey === "string" && request.extensionKey.trim()) {
      const targetExtKey = request.extensionKey.trim();
      const extensions = isRecord(sanitizedObj.extensions) ? sanitizedObj.extensions : {};
      const resolvedValue = resolveSafeJsonPath(extensions, targetExtKey, { rootAlias: "extensions" });
      const folded = request.full === true
        ? { value: resolvedValue, folded: false, foldedPaths: [] as string[] }
        : foldBoundedJson(resolvedValue, {
            maxChars: Math.max(512, maxBudget - 800),
            alreadySanitized: true,
            pathPrefix: `extensions.${targetExtKey}`,
          });
      return {
        ok: true,
        readOnly: true,
        apiId,
        name: safeName,
        mode: "extension-detail",
        extensionKey: targetExtKey,
        value: folded.value,
        folded: folded.folded,
        ...(folded.foldedPaths.length > 0 ? { foldedPaths: folded.foldedPaths } : {}),
        redactedKeys,
        truncated: folded.folded,
        totalChars,
        ...promptStatsFields,
      };
    }

    // L2: scriptName drill-down across tavern_helper.scripts & regex_scripts
    if (typeof request.scriptName === "string" && request.scriptName.trim()) {
      const needle = request.scriptName.trim();
      const needleLower = needle.toLowerCase();
      const extensions = isRecord(sanitizedObj.extensions) ? sanitizedObj.extensions : {};
      const helperScripts = extractTavernHelperScripts(extensions);
      const rawRegexScripts = Array.isArray(extensions.regex_scripts) ? extensions.regex_scripts.filter(isRecord) : [];

      const candidates: Array<Record<string, unknown>> = [
        ...helperScripts.map((s) => ({
          source: "tavern_helper",
          id: s.id,
          name: s.name,
          enabled: s.enabled,
          buttonEnabled: s.buttonEnabled,
          buttons: s.buttons,
          ...(s.folder ? { folder: s.folder } : {}),
          contentChars: s.contentChars,
          content: s.content,
        })),
        ...rawRegexScripts.map((r, idx) => ({
          source: "regex_scripts",
          id: typeof r.id === "string" && r.id.trim() ? r.id.trim() : `preset-rx-${idx}`,
          name: String(r.scriptName ?? ""),
          enabled: r.disabled !== true,
          findRegex: typeof r.findRegex === "string" ? r.findRegex : "",
          contentChars: typeof r.replaceString === "string" ? r.replaceString.length : 0,
          content: typeof r.replaceString === "string" ? r.replaceString : "",
        })),
      ];

      let matched = candidates.filter((c) => String(c.id) === needle || String(c.name) === needle);
      if (matched.length === 0) {
        matched = candidates.filter((c) => String(c.id).toLowerCase() === needleLower || String(c.name).toLowerCase() === needleLower);
      }
      if (matched.length === 0) {
        matched = candidates.filter((c) => String(c.name).toLowerCase().includes(needleLower) || String(c.id).toLowerCase().includes(needleLower));
      }
      if (matched.length === 0) {
        throw new NoraRequestError(`Script '${needle}' not found in preset '${safeName}'.`, "NORA_SCRIPT_NOT_FOUND");
      }

      let truncated = false;
      const perScriptBudget = Math.max(400, Math.floor((maxBudget - 900) / Math.min(matched.length, 4)));
      const boundedMatches = matched.slice(0, 6).map((item) => {
        if (request.full === true) return item;
        const content = typeof item.content === "string" ? item.content : "";
        if (content.length > perScriptBudget) {
          truncated = true;
          return {
            ...item,
            content: truncateText(content, perScriptBudget).text,
            contentTruncated: true,
          };
        }
        return item;
      });
      if (matched.length > boundedMatches.length) truncated = true;

      const scriptResult: Record<string, unknown> = {
        ok: true,
        readOnly: true,
        apiId,
        name: safeName,
        mode: "script-detail",
        scriptName: needle,
        matchCount: matched.length,
        matches: boundedMatches,
        redactedKeys,
        truncated,
        totalChars,
        ...promptStatsFields,
      };
      return enforceFinalBudget(scriptResult, [
        "ok",
        "readOnly",
        "apiId",
        "name",
        "mode",
        "scriptName",
        "matchCount",
        "redactedKeys",
        "truncated",
        "totalChars",
      ]);
    }

    // L2: query search across prompts, scripts, and extensions
    if (typeof request.query === "string" && request.query.trim()) {
      const needle = request.query.trim();
      const needleLower = needle.toLowerCase();
      const extensions = isRecord(sanitizedObj.extensions) ? sanitizedObj.extensions : {};

      const promptMatches: Array<Record<string, unknown>> = [];
      for (const p of allPrompts ?? []) {
        const id = String(p.identifier ?? "");
        const name = String(p.name ?? "");
        const content = typeof p.content === "string" ? p.content : "";
        const hitIdx = content.toLowerCase().indexOf(needleLower);
        if (id.toLowerCase().includes(needleLower) || name.toLowerCase().includes(needleLower) || hitIdx >= 0) {
          const start = hitIdx >= 0 ? Math.max(0, hitIdx - 60) : 0;
          const snippet = content ? truncateText(content.slice(start, start + 240).replace(/\s+/g, " ").trim(), 220, "…").text : "";
          promptMatches.push({
            identifier: id,
            name: name.slice(0, 80),
            role: typeof p.role === "string" ? p.role : "system",
            contentChars: content.length,
            snippet,
          });
          if (promptMatches.length >= 12) break;
        }
      }

      const scriptMatches: Array<Record<string, unknown>> = [];
      for (const s of extractTavernHelperScripts(extensions)) {
        const hitIdx = s.content.toLowerCase().indexOf(needleLower);
        if (s.name.toLowerCase().includes(needleLower) || s.id.toLowerCase().includes(needleLower) || hitIdx >= 0) {
          const start = hitIdx >= 0 ? Math.max(0, hitIdx - 60) : 0;
          scriptMatches.push({
            source: "tavern_helper",
            id: s.id,
            name: s.name.slice(0, 80),
            enabled: s.enabled,
            contentChars: s.contentChars,
            snippet: truncateText(s.content.slice(start, start + 220).replace(/\s+/g, " ").trim(), 200, "…").text,
          });
          if (scriptMatches.length >= 8) break;
        }
      }
      const rawRegexScripts = Array.isArray(extensions.regex_scripts) ? extensions.regex_scripts.filter(isRecord) : [];
      for (const r of rawRegexScripts) {
        const name = String(r.scriptName ?? "");
        const rep = typeof r.replaceString === "string" ? r.replaceString : "";
        const find = typeof r.findRegex === "string" ? r.findRegex : "";
        if (name.toLowerCase().includes(needleLower) || find.toLowerCase().includes(needleLower) || rep.toLowerCase().includes(needleLower)) {
          scriptMatches.push({
            source: "regex_scripts",
            id: typeof r.id === "string" ? r.id : "",
            name: name.slice(0, 80),
            enabled: r.disabled !== true,
            snippet: truncateText(`${find} => ${rep}`.replace(/\s+/g, " ").trim(), 180, "…").text,
          });
          if (scriptMatches.length >= 12) break;
        }
      }

      const extensionMatches: Array<{ path: string; preview: string }> = [];
      for (const [k, v] of Object.entries(extensions)) {
        if (k === "tavern_helper" || k === "TavernHelper_scripts" || k === "regex_scripts") continue;
        collectExtensionQueryHits(v, needleLower, `extensions.${k}`, extensionMatches, 0);
      }

      const queryResult: Record<string, unknown> = {
        ok: true,
        readOnly: true,
        apiId,
        name: safeName,
        mode: "query",
        query: needle,
        promptMatches,
        scriptMatches,
        extensionMatches,
        redactedKeys,
        truncated: false,
        totalChars,
        ...promptStatsFields,
      };
      if (measureJsonChars(queryResult) > maxBudget) {
        const folded = foldBoundedJson(queryResult, { maxChars: maxBudget, alreadySanitized: true });
        if (isRecord(folded.value)) {
          folded.value.truncated = true;
          return folded.value;
        }
      }
      return queryResult;
    }

    // L2: paginated prompt blocks reading via promptOffset + promptLimit (1..50)
    if (request.promptOffset !== undefined || request.promptLimit !== undefined) {
      const offset = Math.max(0, Math.floor(request.promptOffset ?? 0));
      const limit = Math.max(1, Math.min(50, Math.floor(request.promptLimit ?? 10)));
      const { enabledIds, orderedPrompts } = extractEnabledPromptSet(allPrompts ?? [], sanitizedObj.prompt_order);
      const pageBudget = Math.max(2000, Math.min(MAX_BOUNDED_FOLD_CHARS, Math.floor(request.maxChars ?? 16000)));
      const slice = orderedPrompts.slice(offset, offset + limit);
      let truncated = false;
      const pagePrompts: Array<Record<string, unknown>> = slice.map((p) => {
        const id = typeof p.identifier === "string" ? p.identifier : "";
        const enabled = id ? enabledIds.has(id) : p.enabled !== false;
        const copy: Record<string, unknown> = { ...p, enabled };
        if (request.maxPromptChars !== undefined && typeof copy.content === "string" && copy.content.length > request.maxPromptChars) {
          const res = truncateText(copy.content, Math.max(80, Math.floor(request.maxPromptChars)));
          copy.content = res.text;
          copy.contentLength = res.totalChars;
          copy.contentTruncated = true;
          truncated = true;
        }
        return copy;
      });

      const buildPagePayload = (items: Array<Record<string, unknown>>, isTruncated: boolean): Record<string, unknown> => ({
        ok: true,
        readOnly: true,
        apiId,
        name: safeName,
        mode: "prompt-page",
        promptOffset: offset,
        promptLimit: limit,
        totalPrompts: orderedPrompts.length,
        returnedCount: items.length,
        hasMore: offset + items.length < orderedPrompts.length,
        ...(offset + items.length < orderedPrompts.length ? { nextOffset: offset + items.length } : {}),
        prompts: items,
        redactedKeys,
        truncated: isTruncated,
        totalChars,
        ...promptStatsFields,
      });

      let payload = buildPagePayload(pagePrompts, truncated);
      if (measureJsonChars(payload) > pageBudget) {
        truncated = true;
        const perBlockCap = Math.max(200, Math.floor((pageBudget - 1200) / Math.max(1, pagePrompts.length)));
        const trimmedPrompts = pagePrompts.map((p) => {
          if (typeof p.content === "string" && p.content.length > perBlockCap) {
            const res = truncateText(p.content, perBlockCap);
            return { ...p, content: res.text, contentLength: res.totalChars, contentTruncated: true };
          }
          return p;
        });
        payload = buildPagePayload(trimmedPrompts, true);
      }
      return enforceFinalBudget(payload, [
        "ok",
        "readOnly",
        "apiId",
        "name",
        "mode",
        "promptOffset",
        "promptLimit",
        "totalPrompts",
        "returnedCount",
        "hasMore",
        "nextOffset",
        "truncated",
        "totalChars",
      ]);
    }

    if (request.full === true) {
      const fullPayload: Record<string, unknown> = {
        ok: true,
        readOnly: true,
        apiId,
        name: safeName,
        redactedKeys,
        truncated: false,
        totalChars,
        ...promptStatsFields,
        preset: sanitizedObj,
      };
      if (measureJsonChars(fullPayload) <= maxBudget) {
        return fullPayload;
      }

      const paginationHint = `Preset exceeds ${maxBudget}-char safe ceiling (zero >50KB spillover); use promptOffset/promptLimit (1..50), identifier, extensionKey, scriptName, query, or jsonPath to read targeted sections.`;
      const presetBudget = Math.max(1000, maxBudget - 1400);
      const folded = foldBoundedJson(sanitizedObj, {
        maxChars: presetBudget,
        focusPaths: ["prompts", "prompt_order"],
        alwaysFoldNonFocusOverChars: 2000,
        alreadySanitized: true,
        pathPrefix: "preset",
        previewChars: 100,
      });
      const cappedPayload: Record<string, unknown> = {
        ok: true,
        readOnly: true,
        apiId,
        name: safeName,
        redactedKeys,
        truncated: true,
        paginationHint,
        ...(folded.foldedPaths.length > 0 ? { foldedPaths: folded.foldedPaths } : {}),
        totalChars,
        ...promptStatsFields,
        preset: folded.value,
      };
      if (measureJsonChars(cappedPayload) > maxBudget) {
        const refold = foldBoundedJson(cappedPayload, {
          maxChars: Math.max(1000, maxBudget - 32),
          focusPaths: [
            "ok",
            "readOnly",
            "apiId",
            "name",
            "redactedKeys",
            "truncated",
            "paginationHint",
            "totalChars",
            "promptCount",
            "enabledPromptCount",
            "promptContentChars",
            "enabledPromptContentChars",
          ],
          alreadySanitized: true,
          previewChars: 80,
        });
        if (isRecord(refold.value)) {
          return {
            ...refold.value,
            ok: true,
            readOnly: true,
            apiId,
            name: safeName,
            truncated: true,
            paginationHint,
          };
        }
      }
      return cappedPayload;
    }

    const summarizeLargeNonPromptField = (key: string, value: unknown): { value: unknown; didTruncate: boolean } => {
      if (typeof value === "string" && value.length > 1000) {
        return { value: truncateText(value, 1000).text, didTruncate: true };
      }
      if (value && typeof value === "object") {
        const limit = key === "prompt_order" ? PROMPT_ORDER_SUMMARY_THRESHOLD_CHARS : 1600;
        const size = measureJsonChars(value);
        if (size > limit) {
          if (key === "prompt_order" && Array.isArray(value)) {
            return {
              value: summarizePromptOrder(value, size),
              didTruncate: true,
            };
          }
          const folded = foldBoundedJson(value, {
            maxChars: 1200,
            alwaysFoldNonFocusOverChars: 400,
            alreadySanitized: true,
            pathPrefix: key,
          });
          return {
            value: folded.value,
            didTruncate: true,
          };
        }
      }
      return { value, didTruncate: false };
    };

    if (request.identifier) {
      const targetId = request.identifier.trim();
      const matchedPrompts = allPrompts
        ? allPrompts.filter((p) => String(p.identifier || "") === targetId)
        : [];
      const focusedPreset: Record<string, unknown> = {};
      let focusedTruncated = false;
      for (const [k, v] of Object.entries(sanitizedObj)) {
        if (k === "prompts") continue;
        const bounded = summarizeLargeNonPromptField(k, v);
        if (bounded.didTruncate) focusedTruncated = true;
        focusedPreset[k] = bounded.value;
      }
      if (allPrompts) {
        focusedPreset.prompts = matchedPrompts;
      }
      const focusedResult: Record<string, unknown> = {
        ok: true,
        readOnly: true,
        apiId,
        name: safeName,
        redactedKeys,
        filteredByIdentifier: targetId,
        truncated: focusedTruncated,
        totalChars,
        ...promptStatsFields,
        preset: focusedPreset,
      };
      return enforceFinalBudget(focusedResult, [
        "ok",
        "readOnly",
        "apiId",
        "name",
        "redactedKeys",
        "filteredByIdentifier",
        "truncated",
        "totalChars",
      ]);
    }

    const isLargePreset = promptCount > 60;
    const directoryLimit = request.maxPrompts !== undefined
      ? Math.min(20, Math.max(8, request.maxPrompts * 3))
      : 400;
    const diagnostics = buildPresetL1Diagnostics(sanitizedObj, {
      maxDirectoryItems: directoryLimit,
      maxPreviewChars: 44,
      omitPreview: false,
      compactLines: false,
    });
    const maxPromptChars = Math.max(80, Math.floor(request.maxPromptChars ?? (isLargePreset ? 80 : 160)));
    const maxPrompts = Math.max(1, Math.min(200, Math.floor(request.maxPrompts ?? (isLargePreset ? 3 : 10))));
    let truncated = false;
    const boundedPreset: Record<string, unknown> = {};

    for (const [k, v] of Object.entries(sanitizedObj)) {
      if (k === "prompts" && allPrompts) {
        if (allPrompts.length > maxPrompts) truncated = true;
        boundedPreset.prompts = allPrompts.slice(0, maxPrompts).map((p) => {
          if (typeof p.content === "string" && p.content.length > maxPromptChars) {
            truncated = true;
            const res = truncateText(p.content, maxPromptChars);
            return {
              ...p,
              content: res.text,
              contentLength: res.totalChars,
              contentTruncated: true,
            };
          }
          return p;
        });
        continue;
      }
      const bounded = summarizeLargeNonPromptField(k, v);
      if (bounded.didTruncate) truncated = true;
      boundedPreset[k] = bounded.value;
    }

    const rawExtensions = isRecord(sanitizedObj.extensions) ? sanitizedObj.extensions : {};
    const rawRegexScripts = Array.isArray(rawExtensions.regex_scripts) ? rawExtensions.regex_scripts.filter(isRecord) : [];
    const presetRegexDirectory: string[] = rawRegexScripts.map((r, idx) => {
      const id = typeof r.id === "string" && r.id.trim() ? r.id.trim() : `preset-rx-${idx}`;
      const scriptName = String(r.scriptName ?? "").trim().slice(0, 80);
      return `${r.disabled !== true ? "+" : "-"} ${id}|${scriptName}`;
    });
    const presetScriptDirectory: string[] = extractTavernHelperScripts(rawExtensions).map((s) => (
      `${s.enabled ? "+" : "-"} ${s.id}|${String(s.name ?? "").trim().slice(0, 80)}`
    ));

    const l1Result: Record<string, unknown> = {
      ok: true,
      readOnly: true,
      apiId,
      name: safeName,
      redactedKeys,
      truncated,
      totalChars,
      ...promptStatsFields,
      coreSettings: diagnostics.coreSettings,
      placeholderWarnings: diagnostics.placeholderWarnings,
      promptDirectory: diagnostics.promptDirectory,
      presetRegexDirectory,
      presetScriptDirectory,
      extensionsSummary: diagnostics.extensionsSummary,
      preset: boundedPreset,
    };

    // Enforce strict L1 payload budget <= maxBudget (12,000 default; 16,000 for >100-block; 22,000 for >180-block megapresets)
    // Prefer folding redundant preset fields first, then preserve enabled-block previews across object and
    // compact-line modes, and only omit previews under extreme small custom budgets (e.g. maxChars=2000).
    if (measureJsonChars(l1Result) > maxBudget) {
      truncated = true;
      l1Result.truncated = true;

      const foldPresetToRemainingBudget = () => {
        const overhead = measureJsonChars(l1Result) - measureJsonChars(l1Result.preset);
        const presetBudget = Math.max(512, maxBudget - overhead - 120);
        const foldedPreset = foldBoundedJson(boundedPreset, {
          maxChars: presetBudget,
          focusPaths: ["prompts", "prompt_order"],
          alreadySanitized: true,
          pathPrefix: "preset",
          previewChars: 60,
        });
        if (
          isRecord(foldedPreset.value)
          && (!Array.isArray(boundedPreset.prompts) || Array.isArray(foldedPreset.value.prompts))
        ) {
          l1Result.preset = foldedPreset.value;
          return;
        }
        const samplePrompts = Array.isArray(boundedPreset.prompts)
          ? (boundedPreset.prompts as Array<Record<string, unknown>>).slice(0, 1).map((p) => (
              typeof p.content === "string" && p.content.length > 60
                ? { ...p, content: truncateText(p.content, 60).text, contentTruncated: true }
                : p
            ))
          : undefined;
        l1Result.preset = {
          ...(samplePrompts !== undefined ? { prompts: samplePrompts } : {}),
          _folded: true,
          _note: "Other preset fields summarized in coreSettings/promptDirectory/extensionsSummary",
        };
      };

      // Pass 1: Tighten preset.prompts sample and fold redundant l1Result.preset before trimming promptDirectory previews
      if (Array.isArray(boundedPreset.prompts)) {
        boundedPreset.prompts = (boundedPreset.prompts as Array<Record<string, unknown>>).slice(0, 2).map((p) => (
          typeof p.content === "string" && p.content.length > 60
            ? { ...p, content: truncateText(p.content, 60).text, contentTruncated: true }
            : p
        ));
      }
      if (measureJsonChars(l1Result) > maxBudget) {
        foldPresetToRemainingBudget();
      }

      // Pass 2: Shrink promptDirectory preview chars (still keeping bounded preview on all entries)
      if (measureJsonChars(l1Result) > maxBudget) {
        const tighterPreviewDiag = buildPresetL1Diagnostics(sanitizedObj, {
          maxDirectoryItems: directoryLimit,
          maxPreviewChars: 24,
          omitPreview: false,
          compactLines: false,
        });
        l1Result.promptDirectory = tighterPreviewDiag.promptDirectory;
      }

      // Pass 3: Object mode keeping preview on ALL enabled blocks (28 chars) and omitting disabled previews
      if (measureJsonChars(l1Result) > maxBudget) {
        const enabledOnlyObjDiag = buildPresetL1Diagnostics(sanitizedObj, {
          maxDirectoryItems: directoryLimit,
          maxPreviewChars: 28,
          omitPreview: false,
          enabledOnlyPreview: true,
          compactLines: false,
        });
        l1Result.promptDirectory = enabledOnlyObjDiag.promptDirectory;
      }

      const compactExtensionsSummary = () => {
        if (!isRecord(l1Result.extensionsSummary)) return;
        const extSum = l1Result.extensionsSummary;
        if (isRecord(extSum.tavernHelperScripts) && Array.isArray(extSum.tavernHelperScripts.scripts)) {
          extSum.tavernHelperScripts.scripts = (extSum.tavernHelperScripts.scripts as Array<Record<string, unknown>>)
            .slice(0, 8)
            .map(({ preview: _p, ...rest }) => rest);
        }
        if (isRecord(extSum.regexScripts) && Array.isArray(extSum.regexScripts.scripts)) {
          const allRegexSummaries = extSum.regexScripts.scripts as Array<Record<string, unknown>>;
          const heavy = allRegexSummaries.filter((item) => item.isHeavyFrontendHtml === true);
          const others = allRegexSummaries.filter((item) => item.isHeavyFrontendHtml !== true);
          extSum.regexScripts.scripts = [...heavy, ...others].slice(0, 8);
        }
      };

      // Pass 4: Compact single-line format keeping ALL items (up to 400) WITH enabled-block previews (26 chars)
      if (measureJsonChars(l1Result) > maxBudget) {
        const compactWithPreviewDiag = buildPresetL1Diagnostics(sanitizedObj, {
          maxDirectoryItems: 400,
          maxPreviewChars: 26,
          omitPreview: false,
          enabledOnlyPreview: true,
          compactLines: true,
        });
        l1Result.promptDirectory = compactWithPreviewDiag.promptDirectory;
        l1Result.promptDirectoryFormat = "+/- identifier|name|role?(if!=system)|chars|preview?(if enabled)";
        if (measureJsonChars(l1Result) > maxBudget) {
          foldPresetToRemainingBudget();
        }
        // Deduplicate verbose extensionsSummary script/regex objects (already listed in presetScriptDirectory/presetRegexDirectory)
        // before ever dropping enabled-block previews in Pass 5
        if (measureJsonChars(l1Result) > maxBudget) {
          compactExtensionsSummary();
        }
        // Pass 4b: Tighten enabled-block compact preview to 16 chars before dropping previews entirely in Pass 5
        if (measureJsonChars(l1Result) > maxBudget) {
          const tighterCompactDiag = buildPresetL1Diagnostics(sanitizedObj, {
            maxDirectoryItems: 400,
            maxPreviewChars: 16,
            omitPreview: false,
            enabledOnlyPreview: true,
            compactLines: true,
          });
          l1Result.promptDirectory = tighterCompactDiag.promptDirectory;
        }
      }

      // Pass 5: Only if even compact-line + enabled previews still exceeds maxBudget (e.g. tiny custom maxChars=2000),
      // fall back to ultra-compact single-line without preview
      if (measureJsonChars(l1Result) > maxBudget) {
        const compactDiag = buildPresetL1Diagnostics(sanitizedObj, {
          maxDirectoryItems: 400,
          omitPreview: true,
          compactLines: true,
        });
        l1Result.promptDirectory = compactDiag.promptDirectory;
        l1Result.promptDirectoryFormat = "+/- identifier|name|role?(if!=system)|chars";
        if (measureJsonChars(l1Result) > maxBudget) {
          foldPresetToRemainingBudget();
        }
      }
      // Pass 6: Only if even compact-line + folded preset still exceeds maxBudget (e.g. tiny custom maxChars), slice directory
      if (measureJsonChars(l1Result) > maxBudget && Array.isArray(l1Result.promptDirectory)) {
        const dir = l1Result.promptDirectory as unknown[];
        let keep = dir.length;
        while (keep > 15 && measureJsonChars(l1Result) > maxBudget) {
          keep = Math.max(15, Math.floor(keep * 0.75));
          l1Result.promptDirectory = dir.slice(0, keep);
          l1Result.omittedPromptDirectoryCount = dir.length - keep;
        }
      }
    }

    return enforceFinalBudget(l1Result, [
      "ok",
      "readOnly",
      "apiId",
      "name",
      "redactedKeys",
      "truncated",
      "totalChars",
      "coreSettings",
      "placeholderWarnings",
      "promptDirectory",
      "promptDirectoryFormat",
      "presetRegexDirectory",
      "presetScriptDirectory",
    ]);
  }

  private async readPresetFileSafe(apiId: PresetApiId, rawName: string): Promise<Record<string, unknown> | null> {
    const trimmed = String(rawName || "").trim();
    if (!trimmed) return null;
    try {
      const safe = assertSafeRelativeSegment(trimmed, "preset name");
      const filePath = await resolveInsideRoot(this.presetFolder(apiId), `${safe}.json`, { rejectSymlinkLeaf: true });
      const parsed = JSON.parse(await fs.readFile(filePath, "utf8"));
      if (!isRecord(parsed)) return null;
      const { sanitized } = stripSensitiveFields(parsed);
      return isRecord(sanitized) ? sanitized : null;
    } catch {
      return null;
    }
  }

  private async buildNewPresetBase(apiId: PresetApiId): Promise<Record<string, unknown>> {
    let settings: Record<string, unknown> = {};
    try {
      settings = (await readStSettings(this.http)).settings;
    } catch {
      settings = {};
    }

    if (apiId === "openai") {
      const oai = isRecord(settings.oai_settings) ? settings.oai_settings : {};
      const activeName = typeof oai.preset_settings_openai === "string" ? oai.preset_settings_openai.trim() : "";
      const diskBase = (activeName ? await this.readPresetFileSafe("openai", activeName) : null)
        ?? await this.readPresetFileSafe("openai", "Default");
      const liveOaiPatch = extractOpenAiPresetFromOaiSettings(oai);
      const base: Record<string, unknown> = {
        ...structuredClone(ST_OPENAI_DEFAULT_PRESET),
        ...(diskBase ? structuredClone(diskBase) : {}),
        ...liveOaiPatch,
      };
      if (!Array.isArray(base.prompts) || base.prompts.length === 0) {
        base.prompts = structuredClone(ST_OPENAI_DEFAULT_PRESET.prompts);
      }
      if (!Array.isArray(base.prompt_order) || base.prompt_order.length === 0) {
        base.prompt_order = structuredClone(ST_OPENAI_DEFAULT_PRESET.prompt_order);
      }
      return base;
    }

    const allowedSet = new Set(ST_PRESET_ALLOWED_KEYS_BY_API[apiId]);
    const pickAllowed = (src: Record<string, unknown>): Record<string, unknown> => {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(src)) {
        if (!allowedSet.has(k) || v === undefined) continue;
        out[k] = structuredClone(v);
      }
      return out;
    };

    let activeName = "";
    let settingsSection: Record<string, unknown> = {};
    const pu = isRecord(settings.power_user) ? settings.power_user : {};
    if (apiId === "textgenerationwebui") {
      settingsSection = isRecord(settings.textgenerationwebui_settings) ? settings.textgenerationwebui_settings : {};
      activeName = typeof settingsSection.preset === "string" ? settingsSection.preset : "";
    } else if (apiId === "novel") {
      settingsSection = isRecord(settings.nai_settings) ? settings.nai_settings : {};
      activeName = typeof settingsSection.preset_settings_novel === "string" ? settingsSection.preset_settings_novel : "";
    } else if (apiId === "kobold") {
      settingsSection = isRecord(settings.kai_settings) ? settings.kai_settings : {};
      activeName = typeof settingsSection.preset_settings === "string"
        ? settingsSection.preset_settings
        : (typeof settings.preset_settings === "string" ? settings.preset_settings : "");
    } else {
      settingsSection = isRecord(pu[apiId]) ? pu[apiId] as Record<string, unknown> : {};
      activeName = (apiId === "sysprompt" || apiId === "reasoning")
        ? (typeof settingsSection.name === "string" ? settingsSection.name : "")
        : (typeof settingsSection.preset === "string" ? settingsSection.preset : "");
    }

    const diskBase = (activeName ? await this.readPresetFileSafe(apiId, activeName) : null)
      ?? await this.readPresetFileSafe(apiId, "Default");
    return {
      ...(diskBase ? pickAllowed(diskBase) : {}),
      ...pickAllowed(settingsSection),
    };
  }

  private async buildPresetBaseFromName(
    apiId: PresetApiId,
    safeBaseName: string,
  ): Promise<Record<string, unknown>> {
    if (apiId === "openai" && safeBaseName.toLowerCase() === "default") {
      const diskDefault = (await this.readPresetFileSafe("openai", safeBaseName))
        ?? (safeBaseName !== "Default" ? await this.readPresetFileSafe("openai", "Default") : null);
      const base: Record<string, unknown> = {
        ...structuredClone(ST_OPENAI_DEFAULT_PRESET),
        ...(diskDefault ? structuredClone(diskDefault) : {}),
      };
      if (!Array.isArray(base.prompts) || base.prompts.length === 0) {
        base.prompts = structuredClone(ST_OPENAI_DEFAULT_PRESET.prompts);
      }
      if (!Array.isArray(base.prompt_order) || base.prompt_order.length === 0) {
        base.prompt_order = structuredClone(ST_OPENAI_DEFAULT_PRESET.prompt_order);
      }
      // Guarantee 100% clean base with zero third-party extensions or tool-calling/prefill residue
      base.extensions = {};
      base.function_calling = false;
      base.custom_prompt_post_processing = "";
      base.assistant_prefill = "";
      base.assistant_impersonation = "";
      base.continue_prefill = false;

      // Preserve larger valid context/max_tokens from current oai_settings if Default.json has small defaults (e.g. 4095/300)
      let currentSettings: Record<string, unknown> = {};
      try {
        currentSettings = (await readStSettings(this.http)).settings;
      } catch {
        currentSettings = {};
      }
      const curOai = isRecord(currentSettings.oai_settings) ? currentSettings.oai_settings : {};
      const curMaxCtx = typeof curOai.openai_max_context === "number" && Number.isFinite(curOai.openai_max_context)
        ? curOai.openai_max_context
        : 0;
      const curMaxTok = typeof curOai.openai_max_tokens === "number" && Number.isFinite(curOai.openai_max_tokens)
        ? curOai.openai_max_tokens
        : 0;
      const baseMaxCtx = typeof base.openai_max_context === "number" && Number.isFinite(base.openai_max_context)
        ? base.openai_max_context
        : 0;
      const baseMaxTok = typeof base.openai_max_tokens === "number" && Number.isFinite(base.openai_max_tokens)
        ? base.openai_max_tokens
        : 0;
      if (baseMaxCtx <= 4096 && curMaxCtx > baseMaxCtx && curMaxCtx <= 2000000) {
        base.openai_max_context = curMaxCtx;
      }
      if (baseMaxTok <= 512 && curMaxTok > baseMaxTok && curMaxTok <= 128000) {
        base.openai_max_tokens = curMaxTok;
      }
      return base;
    }

    const folder = this.presetFolder(apiId);
    let parsed: unknown;
    try {
      const basePath = await resolveInsideRoot(folder, `${safeBaseName}.json`, { rejectSymlinkLeaf: true });
      parsed = JSON.parse(await fs.readFile(basePath, "utf8"));
    } catch {
      throw new NoraRequestError(
        `Base preset '${safeBaseName}' not found for apiId '${apiId}'.`,
        "NORA_PRESET_NOT_FOUND",
      );
    }
    if (!isRecord(parsed)) {
      throw new NoraRequestError(
        `Base preset '${safeBaseName}' is not a valid JSON object.`,
        "NORA_PRESET_INVALID",
      );
    }
    const { sanitized } = stripSensitiveFields(parsed);
    return isRecord(sanitized) ? structuredClone(sanitized) : {};
  }

  async savePreset(request: SavePresetRequest): Promise<Record<string, unknown>> {
    assertConfirmed(request.confirm);
    const apiId = request.apiId || "openai";
    const safeName = assertSafeRelativeSegment(request.name.trim(), "preset name");
    const safeBaseName = typeof request.basePresetName === "string" && request.basePresetName.trim().length > 0
      ? assertSafeRelativeSegment(request.basePresetName.trim(), "base preset name")
      : null;
    const folder = this.presetFolder(apiId);

    if (request.preset !== undefined) {
      assertNoSensitiveFields(request.preset, "preset");
      validatePresetPayload(apiId, request.preset);
    }
    if (request.sampling !== undefined) {
      assertNoSensitiveFields(request.sampling, "sampling");
    }
    if (request.prompts !== undefined) {
      assertNoSensitiveFields(request.prompts, "prompts");
    }
    if (request.promptPatches !== undefined) {
      assertNoSensitiveFields(request.promptPatches, "promptPatches");
    }
    if (request.promptOrder !== undefined) {
      assertNoSensitiveFields(request.promptOrder, "promptOrder");
    }
    if (request.presetRegexPatch !== undefined) {
      assertNoSensitiveFields(request.presetRegexPatch, "presetRegexPatch");
    }
    if (request.presetScriptPatch !== undefined) {
      assertNoSensitiveFields(request.presetScriptPatch, "presetScriptPatch");
    }

    let current: Record<string, unknown> = {};
    let existingFound = false;
    try {
      const existingPath = await resolveInsideRoot(folder, `${safeName}.json`, { rejectSymlinkLeaf: true });
      const parsed = JSON.parse(await fs.readFile(existingPath, "utf8"));
      if (isRecord(parsed)) {
        current = parsed;
        existingFound = true;
      }
    } catch {
      // New preset — hydrate lossless base from active/default template
    }

    const basePreset = safeBaseName
      ? await this.buildPresetBaseFromName(apiId, safeBaseName)
      : (existingFound ? current : await this.buildNewPresetBase(apiId));
    const merged: Record<string, unknown> = {
      ...structuredClone(basePreset),
      ...(request.preset ? structuredClone(request.preset) : {}),
    };

    if (apiId === "instruct" || apiId === "context" || apiId === "sysprompt" || apiId === "reasoning") {
      merged.name = safeName;
    }

    if (request.sampling) {
      for (const [k, v] of Object.entries(request.sampling)) {
        if (v !== undefined) merged[k] = v;
      }
    }

    const removeSet = new Set(request.removePromptIdentifiers || []);
    const addedIdentifiers: string[] = [];

    if (request.prompts || request.removePromptIdentifiers) {
      const existingPrompts = Array.isArray(merged.prompts) ? merged.prompts.filter(isRecord).map((p) => ({ ...p })) : [];
      const filtered = existingPrompts.filter((p) => !removeSet.has(String(p.identifier || "")));

      for (const block of request.prompts || []) {
        const idx = filtered.findIndex((p) => String(p.identifier || "") === block.identifier);
        const nextBlock: Record<string, unknown> = {
          ...(idx >= 0 ? filtered[idx] : { system_prompt: false, marker: false }),
          ...block,
        };
        if (idx >= 0) filtered[idx] = nextBlock;
        else {
          filtered.push(nextBlock);
          addedIdentifiers.push(block.identifier);
        }
      }
      merged.prompts = filtered;
    }

    // Apply targeted promptPatches (exact find/replace + optional name/role/enabled sync)
    const patchedPromptIds: string[] = [];
    const patchEnabledOverrides = new Map<string, boolean>();
    if (Array.isArray(request.promptPatches) && request.promptPatches.length > 0) {
      const existingPrompts = Array.isArray(merged.prompts) ? merged.prompts.filter(isRecord).map((p) => ({ ...p })) : [];
      for (const patch of request.promptPatches) {
        const targetId = String(patch.identifier || "").trim();
        const idx = existingPrompts.findIndex((p) => String(p.identifier || "") === targetId);
        if (idx < 0) {
          throw new NoraRequestError(
            `Prompt block '${targetId}' not found in preset '${safeName}'.`,
            "NORA_PROMPT_PATCH_TARGET_NOT_FOUND",
          );
        }
        const nextBlock: Record<string, unknown> = { ...existingPrompts[idx] };
        if (patch.name !== undefined) nextBlock.name = patch.name;
        if (patch.role !== undefined) nextBlock.role = patch.role;
        if (patch.enabled !== undefined) {
          nextBlock.enabled = patch.enabled;
          patchEnabledOverrides.set(targetId, patch.enabled);
        }
        if (Array.isArray(patch.replacements) && patch.replacements.length > 0) {
          let content = typeof nextBlock.content === "string" ? nextBlock.content : "";
          for (const rep of patch.replacements) {
            if (!rep.find) {
              throw new NoraRequestError(
                `Replacement 'find' text must not be empty for prompt block '${targetId}'.`,
                "NORA_PRESET_INVALID",
              );
            }
            if (!content.includes(rep.find)) {
              throw new NoraRequestError(
                `Replacement target text was not found in prompt block '${targetId}'.`,
                "NORA_PROMPT_PATCH_TARGET_NOT_FOUND",
              );
            }
            if (rep.replaceAll === true) {
              content = content.split(rep.find).join(rep.replace);
            } else {
              const pos = content.indexOf(rep.find);
              content = `${content.slice(0, pos)}${rep.replace}${content.slice(pos + rep.find.length)}`;
            }
          }
          nextBlock.content = content;
        }
        existingPrompts[idx] = nextBlock;
        patchedPromptIds.push(targetId);
      }
      merged.prompts = existingPrompts;
    }

    // Apply removeExtensionKeys (strip conflicting extension residues like SPreset / tool_output_bridge)
    const removedExtensionKeys: string[] = [];
    if (Array.isArray(request.removeExtensionKeys) && request.removeExtensionKeys.length > 0 && isRecord(merged.extensions)) {
      const nextExts = structuredClone(merged.extensions);
      for (const rawKey of request.removeExtensionKeys) {
        const k = String(rawKey || "").trim();
        if (k && Object.prototype.hasOwnProperty.call(nextExts, k)) {
          delete nextExts[k];
          removedExtensionKeys.push(k);
        }
      }
      merged.extensions = nextExts;
    }

    // Apply presetRegexPatch (batch enable/disable/delete/clearAll preset regex_scripts — never triggers character heavy-frontend guard)
    let presetRegexPatched: { enabled: number; disabled: number; deleted: number; cleared: boolean; remainingCount: number } | undefined;
    if (request.presetRegexPatch) {
      const nextExts = isRecord(merged.extensions) ? structuredClone(merged.extensions) : {};
      const currentRx = Array.isArray(nextExts.regex_scripts)
        ? nextExts.regex_scripts.filter(isRecord).map((s) => ({ ...s }))
        : [];
      let enabledCount = 0;
      let disabledCount = 0;
      let deletedCount = 0;
      let cleared = false;
      let nextRx: Record<string, unknown>[];

      if (request.presetRegexPatch.clearAll === true) {
        deletedCount = currentRx.length;
        cleared = true;
        nextRx = [];
      } else {
        const matchesToken = (script: Record<string, unknown>, tokens: ReadonlySet<string>): boolean => {
          const sid = typeof script.id === "string" ? script.id.trim() : "";
          const sname = typeof script.scriptName === "string" ? script.scriptName.trim() : "";
          return (Boolean(sid) && tokens.has(sid)) || (Boolean(sname) && tokens.has(sname));
        };
        const delSet = new Set((request.presetRegexPatch.delete || []).map((t) => String(t).trim()).filter(Boolean));
        const enSet = new Set((request.presetRegexPatch.enable || []).map((t) => String(t).trim()).filter(Boolean));
        const disSet = new Set((request.presetRegexPatch.disable || []).map((t) => String(t).trim()).filter(Boolean));

        nextRx = [];
        for (const script of currentRx) {
          if (delSet.size > 0 && matchesToken(script, delSet)) {
            deletedCount += 1;
            continue;
          }
          const copy = { ...script };
          if (enSet.size > 0 && matchesToken(copy, enSet)) {
            copy.disabled = false;
            enabledCount += 1;
          }
          if (disSet.size > 0 && matchesToken(copy, disSet)) {
            copy.disabled = true;
            disabledCount += 1;
          }
          nextRx.push(copy);
        }
      }

      nextExts.regex_scripts = nextRx;
      merged.extensions = nextExts;
      presetRegexPatched = {
        enabled: enabledCount,
        disabled: disabledCount,
        deleted: deletedCount,
        cleared,
        remainingCount: nextRx.length,
      };
    }

    // Apply presetScriptPatch (batch enable/disable/delete/clearAll + item-level button patch across object/tuple/TavernHelper_scripts & recursive folder trees)
    let presetScriptPatched: {
      enabled: number;
      disabled: number;
      deleted: number;
      cleared: boolean;
      remainingCount: number;
      itemChanges?: TavernHelperScriptPatchChange[];
    } | undefined;
    let presetScriptItemChanges: TavernHelperScriptPatchChange[] = [];
    if (request.presetScriptPatch) {
      const nextExts = isRecord(merged.extensions) ? structuredClone(merged.extensions) : {};
      const patch = request.presetScriptPatch;
      const delSet = new Set((patch.delete || []).map((t) => String(t).trim()).filter(Boolean));
      const enSet = new Set((patch.enable || []).map((t) => String(t).trim()).filter(Boolean));
      const disSet = new Set((patch.disable || []).map((t) => String(t).trim()).filter(Boolean));
      const clearAll = patch.clearAll === true;

      const stats = { enabled: 0, disabled: 0, deleted: 0, cleared: clearAll, remainingCount: 0 };
      const counter = { value: 0 };

      const countLeafScripts = (nodes: unknown, depth = 0): number => {
        if (!Array.isArray(nodes) || depth > 16) return 0;
        let total = 0;
        for (const item of nodes) {
          if (!isRecord(item)) continue;
          if (item.type === "folder") {
            total += countLeafScripts(item.scripts, depth + 1);
            total += countLeafScripts(item.value, depth + 1);
            continue;
          }
          if (
            (item.type === "script" && isRecord(item.value))
            || item.type === "script"
            || "content" in item
            || "enabled" in item
            || "script" in item
          ) {
            total += 1;
          }
        }
        return total;
      };

      const collectScriptTokens = (item: Record<string, unknown>, scriptObj: Record<string, unknown>, idx: number): string[] => {
        const tokens: string[] = [];
        for (const candidate of [
          scriptObj.id,
          item.id,
          scriptObj.uuid,
          item.uuid,
          scriptObj.name,
          item.name,
          scriptObj.scriptName,
          item.scriptName,
          `script-${idx}`,
        ]) {
          if (typeof candidate === "string" && candidate.trim()) {
            tokens.push(candidate.trim());
          }
        }
        return tokens;
      };

      const patchNodeList = (nodes: unknown, depth = 0): unknown[] => {
        if (!Array.isArray(nodes)) return [];
        if (clearAll) {
          stats.deleted += countLeafScripts(nodes, depth);
          return [];
        }
        if (depth > 16) return nodes;
        const out: unknown[] = [];
        for (const item of nodes) {
          if (!isRecord(item)) {
            out.push(item);
            continue;
          }
          if (item.type === "folder") {
            const folderCopy: Record<string, unknown> = { ...item };
            if (Array.isArray(folderCopy.scripts)) {
              folderCopy.scripts = patchNodeList(folderCopy.scripts, depth + 1);
            }
            if (Array.isArray(folderCopy.value)) {
              folderCopy.value = patchNodeList(folderCopy.value, depth + 1);
            }
            out.push(folderCopy);
            continue;
          }

          const isWrapped = item.type === "script" && isRecord(item.value);
          const isFlat = !isWrapped && (item.type === "script" || "content" in item || "enabled" in item || "script" in item);
          if (!isWrapped && !isFlat) {
            out.push(item);
            continue;
          }

          const idx = counter.value;
          counter.value += 1;
          const itemCopy: Record<string, unknown> = { ...item };
          const scriptObj: Record<string, unknown> = isWrapped
            ? { ...(item.value as Record<string, unknown>) }
            : itemCopy;
          if (isWrapped) {
            itemCopy.value = scriptObj;
          }

          const tokens = collectScriptTokens(itemCopy, scriptObj, idx);
          if (delSet.size > 0 && tokens.some((t) => delSet.has(t))) {
            stats.deleted += 1;
            continue;
          }
          if (enSet.size > 0 && tokens.some((t) => enSet.has(t))) {
            scriptObj.enabled = true;
            if ("disabled" in scriptObj) scriptObj.disabled = false;
            if (isWrapped) {
              if ("enabled" in itemCopy) itemCopy.enabled = true;
              if ("disabled" in itemCopy) itemCopy.disabled = false;
            }
            stats.enabled += 1;
          }
          if (disSet.size > 0 && tokens.some((t) => disSet.has(t))) {
            scriptObj.enabled = false;
            if ("disabled" in scriptObj) scriptObj.disabled = true;
            if (isWrapped) {
              if ("enabled" in itemCopy) itemCopy.enabled = false;
              if ("disabled" in itemCopy) itemCopy.disabled = true;
            }
            stats.disabled += 1;
          }
          stats.remainingCount += 1;
          out.push(itemCopy);
        }
        return out;
      };

      const hasLegacyBatchOps = clearAll || delSet.size > 0 || enSet.size > 0 || disSet.size > 0;
      if (hasLegacyBatchOps) {
        let handledTavernHelper = false;
        if (Object.prototype.hasOwnProperty.call(nextExts, "tavern_helper")) {
          const helper = nextExts.tavern_helper;
          if (isRecord(helper) && Array.isArray(helper.scripts)) {
            helper.scripts = patchNodeList(helper.scripts);
            handledTavernHelper = true;
          } else if (Array.isArray(helper)) {
            for (const entry of helper) {
              if (Array.isArray(entry) && entry.length >= 2 && entry[0] === "scripts" && Array.isArray(entry[1])) {
                entry[1] = patchNodeList(entry[1]);
                handledTavernHelper = true;
              }
            }
          }
        }
        if (!handledTavernHelper && Array.isArray(nextExts.TavernHelper_scripts)) {
          nextExts.TavernHelper_scripts = patchNodeList(nextExts.TavernHelper_scripts);
        }
      }

      if (Array.isArray(patch.items) && patch.items.length > 0) {
        const { changes } = patchTavernHelperExtensions(nextExts, patch.items, {
          notFoundCode: "NORA_PRESET_SCRIPT_NOT_FOUND",
          targetLabel: safeName,
        });
        presetScriptItemChanges = changes;
        if (!hasLegacyBatchOps) {
          stats.remainingCount = extractTavernHelperScripts(nextExts).length;
        }
      }

      merged.extensions = nextExts;
      presetScriptPatched = {
        ...stats,
        ...(presetScriptItemChanges.length > 0 ? { itemChanges: presetScriptItemChanges } : {}),
      };
    }

    const normalizeOrderEntries = (rawOrder: unknown): Array<{ identifier: string; enabled: boolean }> => {
      if (!Array.isArray(rawOrder)) return [];
      return rawOrder
        .filter(isRecord)
        .filter((item) => typeof item.identifier === "string" && item.identifier.length > 0 && !removeSet.has(item.identifier))
        .map((item) => ({ identifier: String(item.identifier), enabled: item.enabled === true }));
    };

    if (request.promptOrder || addedIdentifiers.length > 0 || removeSet.size > 0 || patchEnabledOverrides.size > 0) {
      const existingOrders: Array<Record<string, unknown> & { order: Array<{ identifier: string; enabled: boolean }> }> = Array.isArray(merged.prompt_order)
        ? merged.prompt_order.filter(isRecord).map((entry) => ({
          ...entry,
          order: normalizeOrderEntries(entry.order),
        }))
        : [];
      const idx100001 = existingOrders.findIndex((entry) => entry.character_id === 100001 || entry.character_id === "100001");
      const idx100000 = existingOrders.findIndex((entry) => entry.character_id === 100000 || entry.character_id === "100000");
      const baseGroup = idx100001 >= 0
        ? existingOrders[idx100001]
        : (idx100000 >= 0 ? existingOrders[idx100000] : existingOrders[0]);
      const baseOrder: Array<{ identifier: string; enabled: boolean }> = baseGroup
        ? baseGroup.order.map((item) => ({ ...item }))
        : [];

      let nextActiveOrder: Array<{ identifier: string; enabled: boolean }>;
      if (request.promptOrder) {
        const incoming = request.promptOrder
          .filter((item) => !removeSet.has(item.identifier))
          .map((item) => ({ identifier: item.identifier, enabled: Boolean(item.enabled) }));
        const incomingIds = new Set(incoming.map((item) => item.identifier));

        // If all incoming identifiers already exist in baseOrder in strictly increasing positions,
        // update their enabled flags in place without shifting them ahead of earlier built-in blocks.
        const baseIndices = incoming.map((item) => baseOrder.findIndex((b) => b.identifier === item.identifier));
        const allExistInBase = baseIndices.length > 0 && baseIndices.every((i) => i >= 0);
        const strictlyIncreasing = allExistInBase && baseIndices.every((val, i) => i === 0 || val > baseIndices[i - 1]);

        if (strictlyIncreasing) {
          const overrideMap = new Map(incoming.map((item) => [item.identifier, item.enabled]));
          nextActiveOrder = baseOrder.map((item) => (
            overrideMap.has(item.identifier)
              ? { identifier: item.identifier, enabled: overrideMap.get(item.identifier)! }
              : item
          ));
        } else {
          const preservedUnmentioned = baseOrder.filter((item) => !incomingIds.has(item.identifier));
          nextActiveOrder = [...incoming, ...preservedUnmentioned];
        }
      } else {
        nextActiveOrder = [...baseOrder];
        const present = new Set(nextActiveOrder.map((item) => item.identifier));
        for (const newId of addedIdentifiers) {
          if (!present.has(newId)) {
            nextActiveOrder.push({ identifier: newId, enabled: true });
            present.add(newId);
          }
        }
      }

      if (patchEnabledOverrides.size > 0) {
        const present = new Set(nextActiveOrder.map((item) => item.identifier));
        nextActiveOrder = nextActiveOrder.map((item) => (
          patchEnabledOverrides.has(item.identifier)
            ? { identifier: item.identifier, enabled: patchEnabledOverrides.get(item.identifier)! }
            : item
        ));
        for (const [id, enabled] of patchEnabledOverrides.entries()) {
          if (!present.has(id)) {
            nextActiveOrder.push({ identifier: id, enabled });
          }
        }
      }

      if (idx100001 >= 0) {
        existingOrders[idx100001] = { ...existingOrders[idx100001], character_id: 100001, order: nextActiveOrder };
      } else if (request.promptOrder || addedIdentifiers.length > 0 || patchEnabledOverrides.size > 0) {
        existingOrders.push({ character_id: 100001, order: nextActiveOrder });
      }
      if (idx100000 >= 0 && idx100001 < 0 && (request.promptOrder || addedIdentifiers.length > 0 || patchEnabledOverrides.size > 0)) {
        // Keep legacy 100000 group clean and synchronized when preset originally only carried 100000
        existingOrders[idx100000] = { ...existingOrders[idx100000], order: nextActiveOrder.map((item) => ({ ...item })) };
      }
      if (existingOrders.length > 0) {
        merged.prompt_order = existingOrders;
      }
    }

    const preEditSnapshot = await capturePreEditSnapshot({
      stateRoot: resolveSnapshotStateRoot(this.config),
      domain: "preset",
      targetKey: `${apiId}__${safeName}`,
      operation: "st.preset.save",
      state: { apiId, name: safeName, existed: existingFound, preset: existingFound ? current : null },
    });

    await this.http.post("/api/presets/save", {
      apiId,
      name: safeName,
      preset: merged,
    });

    // Verify saved preset readable
    const savedFile = await resolveInsideRoot(folder, `${safeName}.json`, { rejectSymlinkLeaf: true });
    const verifyParsed = JSON.parse(await fs.readFile(savedFile, "utf8"));
    if (!isRecord(verifyParsed)) {
      throw new NoraRequestError("Saved preset failed readback verification.", "NORA_PRESET_VERIFY_FAILED");
    }
    if (presetScriptItemChanges.length > 0) {
      const verifyExts = isRecord(verifyParsed.extensions) ? verifyParsed.extensions : {};
      verifyTavernHelperScriptChanges(
        extractTavernHelperScripts(verifyExts),
        presetScriptItemChanges,
        "NORA_PRESET_VERIFY_FAILED",
      );
    }

    const allowPresetRuntime = request.allowPresetRuntime !== false;
    const inheritWhitelistFrom = (
      allowPresetRuntime
      && apiId === "openai"
      && safeBaseName !== null
      && safeBaseName.toLowerCase() !== "default"
      && safeBaseName !== safeName
    )
      ? safeBaseName
      : null;

    const runtimeFeatures = detectPresetRuntimeFeatures(verifyParsed);
    const shouldSyncRuntimeAllow = allowPresetRuntime && (runtimeFeatures.hasEnabledRegex || runtimeFeatures.hasEnabledTavernHelperScripts);

    let selectedActive = false;
    let inheritedAllowlists: Record<string, boolean> | undefined;
    let presetRuntimeAllowed: PresetRuntimeAllowedReceipt | undefined;
    if (request.selectActive || inheritWhitelistFrom || shouldSyncRuntimeAllow) {
      const syncResult = await this.syncSavedPresetSettings(apiId, safeName, verifyParsed, {
        selectActive: Boolean(request.selectActive),
        inheritWhitelistFrom,
        allowPresetRuntime,
      });
      selectedActive = syncResult.selectedActive;
      if (syncResult.inheritedAllowlists) {
        inheritedAllowlists = syncResult.inheritedAllowlists;
      }
      if (syncResult.presetRuntimeAllowed) {
        presetRuntimeAllowed = syncResult.presetRuntimeAllowed;
      }
    }

    const verifiedPrompts = Array.isArray(verifyParsed.prompts) ? verifyParsed.prompts.filter(isRecord) : [];
    const verifiedPromptStats = apiId === "openai"
      ? computePresetPromptStats(verifiedPrompts, verifyParsed.prompt_order)
      : null;
    const activeSummary: Record<string, unknown> = {
      apiId,
      name: safeName,
      selectedActive,
      ...(apiId === "openai" ? {
        temperature: typeof verifyParsed.temperature === "number" ? verifyParsed.temperature : null,
        openai_max_context: typeof verifyParsed.openai_max_context === "number" ? verifyParsed.openai_max_context : null,
        openai_max_tokens: typeof verifyParsed.openai_max_tokens === "number" ? verifyParsed.openai_max_tokens : null,
        top_p: typeof verifyParsed.top_p === "number" ? verifyParsed.top_p : null,
        promptCount: verifiedPrompts.length,
        ...(verifiedPromptStats || {}),
      } : {}),
    };

    const changes: Record<string, { before: unknown; after: unknown }> = {};
    const beforeBaseline = existingFound ? current : basePreset;
    const trackedKeys = new Set<string>([
      ...CORE_PRESET_SETTING_KEYS,
      ...Object.keys(request.sampling || {}),
      ...Object.keys(request.preset || {}),
    ]);
    for (const key of trackedKeys) {
      if (key === "prompts" || key === "prompt_order" || key === "extensions") continue;
      const beforeVal = key in beforeBaseline ? beforeBaseline[key] : null;
      const afterVal = key in verifyParsed ? verifyParsed[key] : null;
      if (JSON.stringify(beforeVal) !== JSON.stringify(afterVal)) {
        changes[key] = { before: beforeVal, after: afterVal };
      }
    }

    let appliedPromptOrder: Array<{
      identifier: string;
      name: string | null;
      beforeEnabled: boolean | null;
      enabled: boolean | null;
    }> | undefined;
    const hasExplicitPromptOrder = (Array.isArray(request.promptOrder) && request.promptOrder.length > 0)
      || patchEnabledOverrides.size > 0;
    if (hasExplicitPromptOrder) {
      const explicitOrderIds: string[] = [];
      const seenExplicitOrderIds = new Set<string>();
      if (Array.isArray(request.promptOrder)) {
        for (const entry of request.promptOrder) {
          const id = typeof entry.identifier === "string" ? entry.identifier : "";
          if (id && !seenExplicitOrderIds.has(id)) {
            seenExplicitOrderIds.add(id);
            explicitOrderIds.push(id);
          }
        }
      }
      for (const id of patchEnabledOverrides.keys()) {
        if (id && !seenExplicitOrderIds.has(id)) {
          seenExplicitOrderIds.add(id);
          explicitOrderIds.push(id);
        }
      }
      if (explicitOrderIds.length > 0) {
        const beforeActiveGroup = selectActivePromptOrderGroup(extractPromptOrderGroups(beforeBaseline.prompt_order));
        const afterActiveGroup = selectActivePromptOrderGroup(extractPromptOrderGroups(verifyParsed.prompt_order));
        const beforeEnabledMap = new Map<string, boolean>();
        if (beforeActiveGroup) {
          for (const entry of beforeActiveGroup.order) {
            if (typeof entry.identifier === "string" && entry.identifier.length > 0) {
              beforeEnabledMap.set(entry.identifier, entry.enabled === true);
            }
          }
        }
        const afterEnabledMap = new Map<string, boolean>();
        if (afterActiveGroup) {
          for (const entry of afterActiveGroup.order) {
            if (typeof entry.identifier === "string" && entry.identifier.length > 0) {
              afterEnabledMap.set(entry.identifier, entry.enabled === true);
            }
          }
        }
        const verifiedPromptNameMap = new Map<string, string>();
        for (const p of verifiedPrompts) {
          if (typeof p.identifier === "string" && p.identifier.length > 0 && typeof p.name === "string" && p.name.length > 0) {
            verifiedPromptNameMap.set(p.identifier, p.name);
          }
        }
        appliedPromptOrder = explicitOrderIds.map((identifier) => ({
          identifier,
          name: verifiedPromptNameMap.get(identifier) ?? null,
          beforeEnabled: beforeEnabledMap.has(identifier) ? beforeEnabledMap.get(identifier)! : null,
          enabled: afterEnabledMap.has(identifier) ? afterEnabledMap.get(identifier)! : null,
        }));
      }
    }

    return {
      ok: true,
      saved: true,
      verified: true,
      reloadRequired: true,
      apiId,
      name: safeName,
      ...(safeBaseName ? { basePresetName: safeBaseName } : {}),
      ...(inheritedAllowlists ? { inheritedAllowlists } : {}),
      ...(presetRuntimeAllowed ? { presetRuntimeAllowed } : {}),
      ...(patchedPromptIds.length > 0 ? { promptPatchesApplied: patchedPromptIds } : {}),
      ...(appliedPromptOrder ? { appliedPromptOrder } : {}),
      ...(presetRegexPatched ? { presetRegexPatched } : {}),
      ...(presetScriptPatched ? { presetScriptPatched } : {}),
      ...(removedExtensionKeys.length > 0 ? { removedExtensionKeys } : {}),
      promptCount: verifiedPrompts.length,
      selectedActive,
      changes,
      activeSummary,
      preEditSnapshot,
    };
  }

  private async syncSavedPresetSettings(
    apiId: PresetApiId,
    safeName: string,
    verifyParsed: Record<string, unknown>,
    options: { selectActive: boolean; inheritWhitelistFrom: string | null; allowPresetRuntime: boolean },
  ): Promise<{
    selectedActive: boolean;
    inheritedAllowlists?: Record<string, boolean>;
    presetRuntimeAllowed?: PresetRuntimeAllowedReceipt;
  }> {
    const { settings } = await readStSettings(this.http);
    const nextSettings: Record<string, unknown> = structuredClone(settings);
    let settingsDirty = false;
    let inheritedPresetRegex = false;
    let inheritedThEnabled = false;
    let inheritedThPopuped = false;

    const appendIfPresent = (arr: unknown, sourceName: string, targetName: string): { next: string[]; added: boolean } => {
      if (!Array.isArray(arr)) return { next: [], added: false };
      const list = arr.filter((item): item is string => typeof item === "string");
      if (!list.includes(sourceName)) return { next: list, added: false };
      if (list.includes(targetName)) return { next: list, added: false };
      return { next: [...list, targetName], added: true };
    };

    if (apiId === "openai" && options.inheritWhitelistFrom) {
      const srcName = options.inheritWhitelistFrom;
      const extSettings = isRecord(nextSettings.extension_settings)
        ? nextSettings.extension_settings
        : {};
      nextSettings.extension_settings = extSettings;

      // 1. extension_settings.preset_allowed_regex.openai
      if (isRecord(extSettings.preset_allowed_regex)) {
        const regexRes = appendIfPresent(extSettings.preset_allowed_regex.openai, srcName, safeName);
        if (regexRes.added) {
          extSettings.preset_allowed_regex.openai = regexRes.next;
          inheritedPresetRegex = true;
          settingsDirty = true;
        }
      }

      // 2. extension_settings.tavern_helper.script.{enabled,popuped}.presets
      if (isRecord(extSettings.tavern_helper) && isRecord(extSettings.tavern_helper.script)) {
        const thScript = extSettings.tavern_helper.script;
        if (isRecord(thScript.enabled)) {
          const enRes = appendIfPresent(thScript.enabled.presets, srcName, safeName);
          if (enRes.added) {
            thScript.enabled.presets = enRes.next;
            inheritedThEnabled = true;
            settingsDirty = true;
          }
        }
        if (isRecord(thScript.popuped)) {
          const popRes = appendIfPresent(thScript.popuped.presets, srcName, safeName);
          if (popRes.added) {
            thScript.popuped.presets = popRes.next;
            inheritedThPopuped = true;
            settingsDirty = true;
          }
        }
      }
    }

    const extSettingsForRuntime: Record<string, unknown> = isRecord(nextSettings.extension_settings)
      ? nextSettings.extension_settings
      : {};
    const autoAllowApplied = applyPresetRuntimeAllowlists(
      extSettingsForRuntime,
      apiId,
      safeName,
      verifyParsed,
      { allowPresetRuntime: options.allowPresetRuntime },
    );
    if (autoAllowApplied.changed) {
      nextSettings.extension_settings = extSettingsForRuntime;
      settingsDirty = true;
    }

    if (options.selectActive) {
      settingsDirty = true;
      if (apiId === "openai") {
        const currentOai = isRecord(nextSettings.oai_settings) ? nextSettings.oai_settings : {};
        const oaiPatch = buildOpenAiPresetOaiPatch(safeName, verifyParsed);
        nextSettings.oai_settings = {
          ...currentOai,
          ...oaiPatch,
        };
      } else if (apiId === "textgenerationwebui") {
        const currentTg = isRecord(nextSettings.textgenerationwebui_settings) ? nextSettings.textgenerationwebui_settings : {};
        nextSettings.textgenerationwebui_settings = {
          ...currentTg,
          ...filterNonOpenAiPresetFields(verifyParsed),
          preset: safeName,
        };
      } else if (apiId === "novel") {
        const currentNai = isRecord(nextSettings.nai_settings) ? nextSettings.nai_settings : {};
        nextSettings.nai_settings = {
          ...currentNai,
          ...filterNonOpenAiPresetFields(verifyParsed),
          preset_settings_novel: safeName,
        };
      } else if (apiId === "kobold") {
        const currentKai = isRecord(nextSettings.kai_settings) ? nextSettings.kai_settings : {};
        nextSettings.kai_settings = {
          ...currentKai,
          ...filterNonOpenAiPresetFields(verifyParsed),
          preset_settings: safeName,
        };
        nextSettings.preset_settings = safeName;
      } else {
        const currentPu = isRecord(nextSettings.power_user) ? nextSettings.power_user : {};
        const sectionKey = apiId;
        const currentSection = isRecord(currentPu[sectionKey]) ? currentPu[sectionKey] as Record<string, unknown> : {};
        const nextSection: Record<string, unknown> = {
          ...currentSection,
          ...filterNonOpenAiPresetFields(verifyParsed),
        };
        if (apiId === "sysprompt" || apiId === "reasoning") {
          nextSection.name = safeName;
          delete nextSection.preset;
        } else {
          nextSection.preset = safeName;
          if (apiId === "instruct") {
            nextSection.enabled = true;
          }
        }
        nextSettings.power_user = {
          ...currentPu,
          [sectionKey]: nextSection,
        };
      }
    }

    let finalExt: Record<string, unknown> = isRecord(nextSettings.extension_settings)
      ? nextSettings.extension_settings
      : {};
    if (settingsDirty) {
      await saveStSettings(this.http, nextSettings);
      const after = await readStSettings(this.http);
      finalExt = isRecord(after.settings.extension_settings) ? after.settings.extension_settings : {};
      if (options.selectActive) {
        if (apiId === "openai") {
          const afterOai = isRecord(after.settings.oai_settings) ? after.settings.oai_settings : {};
          if (afterOai.preset_settings_openai !== safeName) {
            throw new NoraRequestError("Selecting saved preset failed readback verification.", "NORA_SETTINGS_VERIFY_FAILED");
          }
        } else if (apiId === "textgenerationwebui") {
          const afterTg = isRecord(after.settings.textgenerationwebui_settings) ? after.settings.textgenerationwebui_settings : {};
          if (afterTg.preset !== safeName) {
            throw new NoraRequestError("Selecting saved TextGen preset failed readback verification.", "NORA_SETTINGS_VERIFY_FAILED");
          }
        } else if (apiId === "novel") {
          const afterNai = isRecord(after.settings.nai_settings) ? after.settings.nai_settings : {};
          if (afterNai.preset_settings_novel !== safeName) {
            throw new NoraRequestError("Selecting saved NovelAI preset failed readback verification.", "NORA_SETTINGS_VERIFY_FAILED");
          }
        } else if (apiId === "kobold") {
          const afterKai = isRecord(after.settings.kai_settings) ? after.settings.kai_settings : {};
          if (afterKai.preset_settings !== safeName) {
            throw new NoraRequestError("Selecting saved KoboldAI preset failed readback verification.", "NORA_SETTINGS_VERIFY_FAILED");
          }
        } else {
          const afterPu = isRecord(after.settings.power_user) ? after.settings.power_user : {};
          const afterSection = isRecord(afterPu[apiId]) ? afterPu[apiId] as Record<string, unknown> : {};
          const expectedKey = (apiId === "sysprompt" || apiId === "reasoning") ? "name" : "preset";
          if (afterSection[expectedKey] !== safeName || (apiId === "instruct" && afterSection.enabled !== true)) {
            throw new NoraRequestError(`Selecting saved ${apiId} preset failed readback verification.`, "NORA_SETTINGS_VERIFY_FAILED");
          }
        }
      }
      if (inheritedPresetRegex || inheritedThEnabled || inheritedThPopuped) {
        if (inheritedPresetRegex) {
          const afterRx = isRecord(finalExt.preset_allowed_regex) && Array.isArray(finalExt.preset_allowed_regex.openai)
            ? finalExt.preset_allowed_regex.openai
            : [];
          if (!afterRx.includes(safeName)) {
            throw new NoraRequestError("Preset regex allowlist inheritance failed readback verification.", "NORA_SETTINGS_VERIFY_FAILED");
          }
        }
        if (inheritedThEnabled || inheritedThPopuped) {
          const afterTh = isRecord(finalExt.tavern_helper) && isRecord(finalExt.tavern_helper.script)
            ? finalExt.tavern_helper.script
            : {};
          if (inheritedThEnabled) {
            const afterEn = isRecord(afterTh.enabled) && Array.isArray(afterTh.enabled.presets)
              ? afterTh.enabled.presets
              : [];
            if (!afterEn.includes(safeName)) {
              throw new NoraRequestError("Preset tavern_helper enabled allowlist inheritance failed readback verification.", "NORA_SETTINGS_VERIFY_FAILED");
            }
          }
          if (inheritedThPopuped) {
            const afterPop = isRecord(afterTh.popuped) && Array.isArray(afterTh.popuped.presets)
              ? afterTh.popuped.presets
              : [];
            if (!afterPop.includes(safeName)) {
              throw new NoraRequestError("Preset tavern_helper popuped allowlist inheritance failed readback verification.", "NORA_SETTINGS_VERIFY_FAILED");
            }
          }
        }
      }
    }

    const presetRuntimeAllowed = (
      options.allowPresetRuntime
      && (autoAllowApplied.features.hasEnabledRegex || autoAllowApplied.features.hasEnabledTavernHelperScripts)
    )
      ? buildAndVerifyPresetRuntimeReceipt(finalExt, apiId, safeName, autoAllowApplied)
      : undefined;

    return {
      selectedActive: options.selectActive,
      ...(options.inheritWhitelistFrom ? {
        inheritedAllowlists: {
          presetAllowedRegex: inheritedPresetRegex,
          tavernHelperEnabled: inheritedThEnabled,
          tavernHelperPopuped: inheritedThPopuped,
        },
      } : {}),
      ...(presetRuntimeAllowed ? { presetRuntimeAllowed } : {}),
    };
  }

  private async activatePresetInSettings(
    apiId: PresetApiId,
    safeName: string,
    verifyParsed: Record<string, unknown>,
  ): Promise<void> {
    await this.syncSavedPresetSettings(apiId, safeName, verifyParsed, {
      selectActive: true,
      inheritWhitelistFrom: null,
      allowPresetRuntime: true,
    });
  }

  async managePreset(request: {
    action: "restore" | "export" | "rename";
    name: string;
    newName?: string;
    apiId?: PresetApiId;
    selectActive?: boolean;
    fileName?: string;
    confirm?: boolean;
  }): Promise<Record<string, unknown>> {
    assertConfirmed(request.confirm);
    const apiId = request.apiId || "openai";
    const safeName = assertSafeRelativeSegment(request.name.trim(), "preset name");
    const folder = this.presetFolder(apiId);

    if (request.action === "rename") {
      if (!request.newName || !request.newName.trim()) {
        throw new NoraRequestError("newName is required to rename a preset.", "NORA_PRESET_INVALID");
      }
      const safeNewName = assertSafeRelativeSegment(request.newName.trim(), "newName");
      if (safeNewName === safeName) {
        throw new NoraRequestError("newName must differ from name.", "NORA_PRESET_INVALID");
      }
      const sourcePath = await resolveInsideRoot(folder, `${safeName}.json`, { rejectSymlinkLeaf: true });
      const targetPath = path.join(folder, `${safeNewName}.json`);
      if (await fs.access(targetPath).then(() => true, () => false)) {
        throw new NoraRequestError(`Target preset '${safeNewName}' already exists.`, "NORA_PRESET_ALREADY_EXISTS");
      }
      const parsed = JSON.parse(await fs.readFile(sourcePath, "utf8"));
      if (!isRecord(parsed)) {
        throw new NoraRequestError("Preset file is not a valid JSON object.", "NORA_PRESET_INVALID");
      }
      const { sanitized } = stripSensitiveFields(parsed);
      const nextPreset = isRecord(sanitized) ? structuredClone(sanitized) : {};
      if (apiId === "instruct" || apiId === "context" || apiId === "sysprompt" || apiId === "reasoning") {
        nextPreset.name = safeNewName;
      }
      const preEditSnapshot = await capturePreEditSnapshot({
        stateRoot: resolveSnapshotStateRoot(this.config),
        domain: "preset",
        targetKey: `${apiId}__${safeName}`,
        operation: "st.preset.manage:rename",
        state: { apiId, name: safeName, newName: safeNewName, preset: nextPreset },
      });

      await this.http.post("/api/presets/save", {
        apiId,
        name: safeNewName,
        preset: nextPreset,
      });
      const savedFile = await resolveInsideRoot(folder, `${safeNewName}.json`, { rejectSymlinkLeaf: true });
      const verifyParsed = JSON.parse(await fs.readFile(savedFile, "utf8"));
      if (!isRecord(verifyParsed)) {
        throw new NoraRequestError("Renamed preset failed readback verification.", "NORA_PRESET_VERIFY_FAILED");
      }

      const { settings } = await readStSettings(this.http);
      const curOai = isRecord(settings.oai_settings) ? settings.oai_settings : {};
      const wasActiveOpenAi = apiId === "openai" && curOai.preset_settings_openai === safeName;
      const shouldSelect = request.selectActive === true || wasActiveOpenAi;
      await this.syncSavedPresetSettings(apiId, safeNewName, verifyParsed, {
        selectActive: shouldSelect,
        inheritWhitelistFrom: apiId === "openai" ? safeName : null,
        allowPresetRuntime: true,
      });

      await this.http.post("/api/presets/delete", { apiId, name: safeName }, { acceptTextOk: true });
      return {
        ok: true,
        saved: true,
        verified: true,
        reloadRequired: true,
        action: "rename",
        apiId,
        oldName: safeName,
        newName: safeNewName,
        selectedActive: shouldSelect,
        preEditSnapshot,
      };
    }

    if (request.action === "export") {
      const filePath = await resolveInsideRoot(folder, `${safeName}.json`, { rejectSymlinkLeaf: true });
      const parsed = JSON.parse(await fs.readFile(filePath, "utf8"));
      if (!isRecord(parsed)) {
        throw new NoraRequestError("Preset file is not a valid JSON object.", "NORA_PRESET_INVALID");
      }
      const { sanitized, redactedKeys } = stripSensitiveFields(parsed);
      const requestedName = request.fileName
        ? assertSafeRelativeSegment(request.fileName.trim(), "fileName")
        : `${apiId}-${safeName}-${Date.now()}.json`;
      const finalName = requestedName.toLowerCase().endsWith(".json") ? requestedName : `${requestedName}.json`;
      const exportBaseRoot = this.config.uploadRoot || resolveSnapshotStateRoot(this.config);
      const written = await atomicWriteExportFile(exportBaseRoot, finalName, `${JSON.stringify(sanitized, null, 2)}\n`);
      return {
        ok: true,
        saved: true,
        reloadRequired: false,
        action: "export",
        apiId,
        name: safeName,
        exportPath: written.exportPath,
        bytes: written.bytes,
        sha256: written.sha256,
        redactedKeysCount: redactedKeys.length,
      };
    }

    // restore built-in default preset via /api/presets/restore
    let previousPreset: unknown = null;
    try {
      const existingPath = await resolveInsideRoot(folder, `${safeName}.json`, { rejectSymlinkLeaf: true });
      previousPreset = JSON.parse(await fs.readFile(existingPath, "utf8"));
    } catch {
      previousPreset = null;
    }

    const restored = await this.http.post("/api/presets/restore", {
      apiId,
      name: safeName,
    });
    if (!isRecord(restored) || restored.isDefault !== true || !isRecord(restored.preset) || Object.keys(restored.preset).length === 0) {
      throw new NoraRequestError(`No built-in default preset is available to restore '${safeName}' (${apiId}).`, "NORA_PRESET_RESTORE_UNAVAILABLE");
    }

    const { sanitized } = stripSensitiveFields(restored.preset);
    const sanitizedPreset = isRecord(sanitized) ? sanitized : {};

    const preEditSnapshot = await capturePreEditSnapshot({
      stateRoot: resolveSnapshotStateRoot(this.config),
      domain: "preset",
      targetKey: `${apiId}__${safeName}`,
      operation: "st.preset.manage:restore",
      state: { apiId, name: safeName, previousPreset },
    });

    await this.http.post("/api/presets/save", {
      apiId,
      name: safeName,
      preset: sanitizedPreset,
    });

    const savedFile = await resolveInsideRoot(folder, `${safeName}.json`, { rejectSymlinkLeaf: true });
    const verifyParsed = JSON.parse(await fs.readFile(savedFile, "utf8"));
    if (!isRecord(verifyParsed)) {
      throw new NoraRequestError("Restored preset failed readback verification.", "NORA_PRESET_VERIFY_FAILED");
    }

    let selectedActive = false;
    if (request.selectActive === true) {
      await this.activatePresetInSettings(apiId, safeName, verifyParsed);
      selectedActive = true;
    }

    return {
      ok: true,
      saved: true,
      verified: true,
      restored: true,
      reloadRequired: true,
      action: "restore",
      apiId,
      name: safeName,
      selectedActive,
      preEditSnapshot,
    };
  }

  async deletePreset(request: { name: string; apiId?: PresetApiId; confirm?: boolean }): Promise<Record<string, unknown>> {
    assertConfirmed(request.confirm);
    const apiId = request.apiId || "openai";
    const safeName = assertSafeRelativeSegment(request.name.trim(), "preset name");
    const folder = this.presetFolder(apiId);
    const filePath = await resolveInsideRoot(folder, `${safeName}.json`, { rejectSymlinkLeaf: true });

    let existingPreset: unknown = null;
    try {
      existingPreset = JSON.parse(await fs.readFile(filePath, "utf8"));
    } catch {
      existingPreset = null;
    }
    const preEditSnapshot = await capturePreEditSnapshot({
      stateRoot: resolveSnapshotStateRoot(this.config),
      domain: "preset",
      targetKey: `${apiId}__${safeName}`,
      operation: "st.preset.delete",
      state: { apiId, name: safeName, preset: existingPreset },
    });

    await this.http.post("/api/presets/delete", { apiId, name: safeName }, { acceptTextOk: true });

    const stillExists = await fs.access(filePath).then(() => true, () => false);
    if (stillExists) {
      throw new NoraRequestError(`Preset '${safeName}' still exists after deletion.`, "NORA_PRESET_VERIFY_FAILED");
    }

    return {
      ok: true,
      saved: true,
      deleted: true,
      reloadRequired: true,
      apiId,
      name: safeName,
      preEditSnapshot,
    };
  }

  private async readRegexList(scope: "global" | "character", avatar?: string): Promise<{
    scripts: Record<string, unknown>[];
    settings?: Record<string, unknown>;
    character?: Record<string, unknown>;
    avatar?: string;
  }> {
    if (scope === "character") {
      if (!avatar) {
        throw new NoraRequestError("avatar is required when scope is 'character'.", "NORA_AVATAR_REQUIRED");
      }
      const { avatar: safeAvatar, card: character } = await fetchCharacterCard(this.http, avatar);
      const data = isRecord(character.data) ? character.data : {};
      const exts = isRecord(data.extensions) ? data.extensions : {};
      const scripts = Array.isArray(exts.regex_scripts) ? exts.regex_scripts.filter(isRecord).map((s) => ({ ...s })) : [];
      return { scripts, character, avatar: safeAvatar };
    }

    const { settings } = await readStSettings(this.http);
    const extSettings = isRecord(settings.extension_settings) ? settings.extension_settings : {};
    const scripts = Array.isArray(extSettings.regex) ? extSettings.regex.filter(isRecord).map((s) => ({ ...s })) : [];
    return { scripts, settings };
  }

  private async writeRegexList(
    scope: "global" | "character",
    scripts: Record<string, unknown>[],
    context: {
      avatar?: string;
      settings?: Record<string, unknown>;
      character?: Record<string, unknown>;
      beforeScripts: Record<string, unknown>[];
      operation: string;
      allowDisableHeavyFrontend?: boolean;
    },
  ): Promise<PreEditSnapshotReceipt> {
    // US-004 single-point write gate: guard BEFORE pre-edit snapshot and BEFORE any write (zero side effects on rejection)
    if (
      context.allowDisableHeavyFrontend !== true
      && context.beforeScripts.some((script) => isHeavyFrontendRegexScript(script) && script.disabled !== true)
    ) {
      const runtimeReadiness = (scope === "character" && context.avatar && context.character)
        ? await inspectCardRuntimeReadiness(this.http, context.avatar, context.character)
        : undefined;
      assertHeavyFrontendRegexMutationAllowed({
        beforeScripts: context.beforeScripts,
        afterScripts: scripts,
        allowDisableHeavyFrontend: context.allowDisableHeavyFrontend,
        runtimeReadiness,
      });
    }

    const safeAvatar = scope === "character" ? assertSafeRelativeSegment(context.avatar || "", "avatar") : undefined;
    const preEditSnapshot = await capturePreEditSnapshot({
      stateRoot: resolveSnapshotStateRoot(this.config),
      domain: "regex",
      targetKey: scope === "character" ? `character__${safeAvatar}` : "global",
      operation: context.operation,
      state: {
        scope,
        ...(scope === "character" ? { avatar: safeAvatar } : {}),
        scripts: structuredClone(context.beforeScripts),
      },
    });

    if (scope === "character") {
      await this.http.post(
        "/api/characters/merge-attributes",
        {
          avatar: safeAvatar,
          data: {
            extensions: {
              regex_scripts: scripts,
            },
          },
        },
        { acceptTextOk: true },
      );
      return preEditSnapshot;
    }

    const settings = context.settings || (await readStSettings(this.http)).settings;
    const extSettings = isRecord(settings.extension_settings) ? settings.extension_settings : {};
    await saveStSettings(this.http, {
      ...settings,
      extension_settings: {
        ...extSettings,
        regex: scripts,
      },
    });
    return preEditSnapshot;
  }

  async upsertRegex(request: UpsertRegexRequest): Promise<Record<string, unknown>> {
    assertConfirmed(request.confirm);
    const scope = request.scope || "global";
    const { scripts, settings, character, avatar: resolvedAvatar } = await this.readRegexList(scope, request.avatar);
    const canonicalAvatar = resolvedAvatar ?? request.avatar;

    const existingIdx = request.id
      ? scripts.findIndex((s) => String(s.id || "") === request.id)
      : scripts.findIndex((s) => String(s.scriptName || "") === request.scriptName);

    const id = existingIdx >= 0
      ? String(scripts[existingIdx].id || request.id || crypto.randomUUID())
      : (request.id || crypto.randomUUID());

    const base = existingIdx >= 0 ? scripts[existingIdx] : {};
    const script: Record<string, unknown> = {
      ...base,
      id,
      scriptName: request.scriptName,
      findRegex: request.findRegex,
      replaceString: request.replaceString,
      trimStrings: request.trimStrings ?? (Array.isArray(base.trimStrings) ? base.trimStrings : []),
      placement: request.placement ?? (Array.isArray(base.placement) ? base.placement : [2]),
      disabled: request.disabled ?? (typeof base.disabled === "boolean" ? base.disabled : false),
      markdownOnly: request.markdownOnly ?? (typeof base.markdownOnly === "boolean" ? base.markdownOnly : false),
      promptOnly: request.promptOnly ?? (typeof base.promptOnly === "boolean" ? base.promptOnly : false),
      runOnEdit: request.runOnEdit ?? (typeof base.runOnEdit === "boolean" ? base.runOnEdit : false),
      substituteRegex: request.substituteRegex ?? (typeof base.substituteRegex === "number" ? base.substituteRegex : 0),
      minDepth: request.minDepth !== undefined ? request.minDepth : (base.minDepth ?? null),
      maxDepth: request.maxDepth !== undefined ? request.maxDepth : (base.maxDepth ?? null),
    };

    const created = existingIdx < 0;
    const nextScripts = created
      ? [...scripts, script]
      : scripts.map((s, idx) => (idx === existingIdx ? script : s));

    const preEditSnapshot = await this.writeRegexList(scope, nextScripts, {
      avatar: canonicalAvatar,
      settings,
      character,
      beforeScripts: scripts,
      operation: "st.regex.upsert",
      allowDisableHeavyFrontend: request.allowDisableHeavyFrontend,
    });

    const verify = await this.readRegexList(scope, canonicalAvatar);
    const verified = verify.scripts.find((s) => String(s.id || "") === id);
    if (!verified) {
      throw new NoraRequestError("Regex script failed readback verification.", "NORA_REGEX_VERIFY_FAILED");
    }

    let regexAllowed: boolean | undefined;
    if (scope === "character" && canonicalAvatar) {
      const allowRes = await ensureCharacterRegexAllowed(this.http, canonicalAvatar);
      regexAllowed = allowRes.allowed;
    }

    return {
      ok: true,
      saved: true,
      verified: true,
      reloadRequired: true,
      scope,
      ...(scope === "character" ? { avatar: canonicalAvatar, regexAllowed } : {}),
      id,
      created,
      script: verified,
      preEditSnapshot,
    };
  }

  async setRegexEnabled(request: {
    scope?: "global" | "character";
    avatar?: string;
    id?: string;
    scriptName?: string;
    enabled: boolean;
    allowDisableHeavyFrontend?: boolean;
    confirm?: boolean;
  }): Promise<Record<string, unknown>> {
    assertConfirmed(request.confirm);
    if (!request.id && !request.scriptName) {
      throw new NoraRequestError("Provide either id or scriptName to identify the regex script.", "NORA_REGEX_NOT_FOUND");
    }
    const scope = request.scope || "global";
    const { scripts, settings, character, avatar: resolvedAvatar } = await this.readRegexList(scope, request.avatar);
    const canonicalAvatar = resolvedAvatar ?? request.avatar;
    const idx = scripts.findIndex((s) =>
      (request.id && String(s.id || "") === request.id)
      || (request.scriptName && String(s.scriptName || "") === request.scriptName),
    );
    if (idx < 0) {
      throw new NoraRequestError("Target regex script was not found.", "NORA_REGEX_NOT_FOUND");
    }

    const targetId = String(scripts[idx].id || "");
    const targetName = String(scripts[idx].scriptName || "");
    const nextScripts = scripts.map((s, i) => (i === idx ? { ...s, disabled: !request.enabled } : s));

    const preEditSnapshot = await this.writeRegexList(scope, nextScripts, {
      avatar: canonicalAvatar,
      settings,
      character,
      beforeScripts: scripts,
      operation: "st.regex.set_enabled",
      allowDisableHeavyFrontend: request.allowDisableHeavyFrontend,
    });

    const verify = await this.readRegexList(scope, canonicalAvatar);
    const verified = verify.scripts.find((s) =>
      (targetId && String(s.id || "") === targetId) || String(s.scriptName || "") === targetName,
    );
    if (!verified || Boolean(verified.disabled) !== !request.enabled) {
      throw new NoraRequestError("Regex toggle failed readback verification.", "NORA_REGEX_VERIFY_FAILED");
    }

    let regexAllowed: boolean | undefined;
    if (scope === "character" && canonicalAvatar && request.enabled) {
      const allowRes = await ensureCharacterRegexAllowed(this.http, canonicalAvatar);
      regexAllowed = allowRes.allowed;
    }

    return {
      ok: true,
      saved: true,
      verified: true,
      reloadRequired: true,
      scope,
      ...(scope === "character" ? { avatar: canonicalAvatar, ...(regexAllowed !== undefined ? { regexAllowed } : {}) } : {}),
      id: targetId,
      scriptName: targetName,
      enabled: !Boolean(verified.disabled),
      preEditSnapshot,
    };
  }

  async deleteRegex(request: {
    scope?: "global" | "character";
    avatar?: string;
    id?: string;
    scriptName?: string;
    allowDisableHeavyFrontend?: boolean;
    confirm?: boolean;
  }): Promise<Record<string, unknown>> {
    assertConfirmed(request.confirm);
    if (!request.id && !request.scriptName) {
      throw new NoraRequestError("Provide either id or scriptName to delete the regex script.", "NORA_REGEX_NOT_FOUND");
    }
    const scope = request.scope || "global";
    const { scripts, settings, character, avatar: resolvedAvatar } = await this.readRegexList(scope, request.avatar);
    const canonicalAvatar = resolvedAvatar ?? request.avatar;
    const idx = scripts.findIndex((s) =>
      (request.id && String(s.id || "") === request.id)
      || (request.scriptName && String(s.scriptName || "") === request.scriptName),
    );
    if (idx < 0) {
      throw new NoraRequestError("Target regex script was not found.", "NORA_REGEX_NOT_FOUND");
    }

    const removed = scripts[idx];
    const nextScripts = scripts.filter((_, i) => i !== idx);
    const preEditSnapshot = await this.writeRegexList(scope, nextScripts, {
      avatar: canonicalAvatar,
      settings,
      character,
      beforeScripts: scripts,
      operation: "st.regex.delete",
      allowDisableHeavyFrontend: request.allowDisableHeavyFrontend,
    });

    const verify = await this.readRegexList(scope, canonicalAvatar);
    if (verify.scripts.length !== nextScripts.length) {
      throw new NoraRequestError("Regex deletion failed readback verification.", "NORA_REGEX_VERIFY_FAILED");
    }

    return {
      ok: true,
      saved: true,
      deleted: true,
      reloadRequired: true,
      scope,
      ...(scope === "character" ? { avatar: canonicalAvatar } : {}),
      id: String(removed.id || ""),
      scriptName: String(removed.scriptName || ""),
      preEditSnapshot,
    };
  }

  async upsertQuickReplySet(request: UpsertQuickReplySetRequest): Promise<Record<string, unknown>> {
    assertConfirmed(request.confirm);
    const safeName = assertSafeRelativeSegment(request.name.trim(), "quick reply set name");

    // Load existing Quick Reply set (disk first, fallback to settings envelope) so omitted fields are preserved
    let existingSet: Record<string, unknown> = {};
    const qrDir = path.join(this.config.userDataRoot, "QuickReplies");
    try {
      const existingPath = await resolveInsideRoot(qrDir, `${safeName}.json`, { rejectSymlinkLeaf: true });
      const parsed = JSON.parse(await fs.readFile(existingPath, "utf8"));
      if (isRecord(parsed)) existingSet = parsed;
    } catch {
      const { envelope: preEnvelope } = await readStSettings(this.http);
      const existingPresets = Array.isArray(preEnvelope.quickReplyPresets) ? preEnvelope.quickReplyPresets.filter(isRecord) : [];
      const foundExisting = existingPresets.find((p) => p.name === safeName);
      if (foundExisting) existingSet = foundExisting;
    }

    const existingItems = Array.isArray(existingSet.qrList) ? existingSet.qrList.filter(isRecord) : [];
    const usedExisting = new Set<number>();

    const qrList = request.qrList.map((item, idx) => {
      let matchIdx = -1;
      if (item.id !== undefined) {
        matchIdx = existingItems.findIndex((entry, i) => !usedExisting.has(i) && entry.id === item.id);
      }
      if (matchIdx < 0) {
        matchIdx = existingItems.findIndex((entry, i) => !usedExisting.has(i) && String(entry.label || "") === item.label);
      }
      const prev = matchIdx >= 0 ? existingItems[matchIdx] : {};
      if (matchIdx >= 0) usedExisting.add(matchIdx);

      return {
        icon: "",
        showLabel: false,
        title: "",
        contextList: [],
        preventAutoExecute: true,
        isHidden: false,
        executeOnStartup: false,
        executeOnUser: false,
        executeOnAi: false,
        executeOnChatChange: false,
        executeOnGroupMemberDraft: false,
        executeOnNewChat: false,
        automationId: "",
        ...structuredClone(prev),
        id: item.id ?? (typeof prev.id === "number" ? prev.id : idx + 1),
        label: item.label,
        message: item.message,
        ...(item.title !== undefined ? { title: item.title } : {}),
        ...(item.isHidden !== undefined ? { isHidden: item.isHidden } : {}),
        ...(item.automationId !== undefined ? { automationId: item.automationId } : {}),
        ...(item.executeOnStartup !== undefined ? { executeOnStartup: item.executeOnStartup } : {}),
        ...(item.executeOnUser !== undefined ? { executeOnUser: item.executeOnUser } : {}),
        ...(item.executeOnAi !== undefined ? { executeOnAi: item.executeOnAi } : {}),
        ...(item.executeOnChatChange !== undefined ? { executeOnChatChange: item.executeOnChatChange } : {}),
        ...(item.executeOnGroupMemberDraft !== undefined ? { executeOnGroupMemberDraft: item.executeOnGroupMemberDraft } : {}),
        ...(item.executeOnNewChat !== undefined ? { executeOnNewChat: item.executeOnNewChat } : {}),
      };
    });

    const payload: Record<string, unknown> = {
      version: 2,
      disableSend: false,
      placeBeforeInput: false,
      injectInput: false,
      color: "rgba(0, 0, 0, 0)",
      onlyBorderColor: false,
      ...structuredClone(existingSet),
      name: safeName,
      ...(request.disableSend !== undefined ? { disableSend: request.disableSend } : {}),
      ...(request.placeBeforeInput !== undefined ? { placeBeforeInput: request.placeBeforeInput } : {}),
      ...(request.injectInput !== undefined ? { injectInput: request.injectInput } : {}),
      ...(request.color !== undefined ? { color: request.color } : {}),
      qrList,
    };

    const preEditSnapshot = await capturePreEditSnapshot({
      stateRoot: resolveSnapshotStateRoot(this.config),
      domain: "quick-reply",
      targetKey: safeName,
      operation: "st.quick_reply.upsert_set",
      state: { name: safeName, existed: Object.keys(existingSet).length > 0, set: Object.keys(existingSet).length > 0 ? existingSet : null },
    });

    await this.http.post("/api/quick-replies/save", payload, { acceptTextOk: true });

    if (request.enableGlobal !== undefined) {
      const { settings } = await readStSettings(this.http);
      const extSettings = isRecord(settings.extension_settings) ? settings.extension_settings : {};
      const qrV2: Record<string, unknown> = isRecord(extSettings.quickReplyV2) ? { ...extSettings.quickReplyV2 } : { isEnabled: false, config: { setList: [] } };
      const qrConfig: Record<string, unknown> = isRecord(qrV2.config) ? { ...qrV2.config } : { setList: [] };
      const rawSetList = Array.isArray(qrConfig.setList) ? qrConfig.setList : [];
      const setList: Record<string, unknown>[] = rawSetList.filter(isRecord).map((s) => ({ ...s }));
      if (request.enableGlobal) {
        if (!setList.some((entry) => entry.set === safeName)) {
          setList.push({ set: safeName, isVisible: true });
        }
        qrV2.isEnabled = true;
      } else {
        qrConfig.setList = setList.filter((entry) => entry.set !== safeName);
      }
      if (request.enableGlobal) {
        qrConfig.setList = setList;
      }
      qrV2.config = qrConfig;
      await saveStSettings(this.http, {
        ...settings,
        extension_settings: {
          ...extSettings,
          quickReplyV2: qrV2,
        },
      });
    }

    const { envelope } = await readStSettings(this.http);
    const presets = Array.isArray(envelope.quickReplyPresets) ? envelope.quickReplyPresets.filter(isRecord) : [];
    const foundInEnvelope = presets.some((p) => p.name === safeName);
    const diskPath = path.join(this.config.userDataRoot, "QuickReplies", `${safeName}.json`);
    const foundOnDisk = await fs.access(diskPath).then(() => true, () => false);
    if (!foundInEnvelope && !foundOnDisk) {
      throw new NoraRequestError("Quick Reply set failed readback verification.", "NORA_QUICK_REPLY_VERIFY_FAILED");
    }

    return {
      ok: true,
      saved: true,
      verified: true,
      reloadRequired: true,
      name: safeName,
      buttonCount: qrList.length,
      ...(request.enableGlobal !== undefined ? { enableGlobal: request.enableGlobal } : {}),
      preEditSnapshot,
    };
  }

  async deleteQuickReplySet(request: { name: string; confirm?: boolean }): Promise<Record<string, unknown>> {
    assertConfirmed(request.confirm);
    const safeName = assertSafeRelativeSegment(request.name.trim(), "quick reply set name");

    let existingSet: Record<string, unknown> | null = null;
    const qrDir = path.join(this.config.userDataRoot, "QuickReplies");
    try {
      const existingPath = await resolveInsideRoot(qrDir, `${safeName}.json`, { rejectSymlinkLeaf: true });
      const parsed = JSON.parse(await fs.readFile(existingPath, "utf8"));
      if (isRecord(parsed)) existingSet = parsed;
    } catch {
      const { envelope: preEnvelope } = await readStSettings(this.http);
      const existingPresets = Array.isArray(preEnvelope.quickReplyPresets) ? preEnvelope.quickReplyPresets.filter(isRecord) : [];
      const foundExisting = existingPresets.find((p) => p.name === safeName);
      if (foundExisting) existingSet = foundExisting;
    }

    const preEditSnapshot = await capturePreEditSnapshot({
      stateRoot: resolveSnapshotStateRoot(this.config),
      domain: "quick-reply",
      targetKey: safeName,
      operation: "st.quick_reply.delete_set",
      state: { name: safeName, existed: existingSet !== null, set: existingSet },
    });

    await this.http.post("/api/quick-replies/delete", { name: safeName }, { acceptTextOk: true });

    // Clean set reference from quickReplyV2.config.setList if present
    const { settings } = await readStSettings(this.http);
    const extSettings = isRecord(settings.extension_settings) ? settings.extension_settings : {};
    if (isRecord(extSettings.quickReplyV2) && isRecord(extSettings.quickReplyV2.config) && Array.isArray(extSettings.quickReplyV2.config.setList)) {
      const before = extSettings.quickReplyV2.config.setList;
      const filtered = before.filter((item) => !(isRecord(item) && item.set === safeName));
      if (filtered.length !== before.length) {
        await saveStSettings(this.http, {
          ...settings,
          extension_settings: {
            ...extSettings,
            quickReplyV2: {
              ...extSettings.quickReplyV2,
              config: {
                ...extSettings.quickReplyV2.config,
                setList: filtered,
              },
            },
          },
        });
      }
    }

    const { envelope } = await readStSettings(this.http);
    const presets = Array.isArray(envelope.quickReplyPresets) ? envelope.quickReplyPresets.filter(isRecord) : [];
    if (presets.some((p) => p.name === safeName)) {
      throw new NoraRequestError(`Quick Reply set '${safeName}' still exists after deletion.`, "NORA_QUICK_REPLY_VERIFY_FAILED");
    }

    return {
      ok: true,
      saved: true,
      deleted: true,
      reloadRequired: true,
      name: safeName,
      preEditSnapshot,
    };
  }

  private async readPresetRegexScripts(apiId: PresetApiId, presetName: string): Promise<{
    safePresetName: string;
    preset: Record<string, unknown>;
    scripts: Record<string, unknown>[];
  }> {
    const safePresetName = assertSafeRelativeSegment(presetName.trim(), "presetName");
    const folder = this.presetFolder(apiId);
    const filePath = await resolveInsideRoot(folder, `${safePresetName}.json`, { rejectSymlinkLeaf: true });
    const parsed = JSON.parse(await fs.readFile(filePath, "utf8"));
    if (!isRecord(parsed)) {
      throw new NoraRequestError("Preset file is not a valid JSON object.", "NORA_PRESET_INVALID");
    }
    const extensions = isRecord(parsed.extensions) ? parsed.extensions : {};
    const scripts = Array.isArray(extensions.regex_scripts)
      ? extensions.regex_scripts.filter(isRecord).map((s) => ({ ...s }))
      : [];
    return { safePresetName, preset: parsed, scripts };
  }

  private async writePresetRegexScripts(
    apiId: PresetApiId,
    safePresetName: string,
    preset: Record<string, unknown>,
    scripts: Record<string, unknown>[],
  ): Promise<Record<string, unknown>[]> {
    assertNoSensitiveFields(scripts, "extensions.regex_scripts");
    const existingExt = isRecord(preset.extensions) ? { ...preset.extensions } : {};
    const nextPreset: Record<string, unknown> = {
      ...preset,
      extensions: {
        ...existingExt,
        regex_scripts: scripts,
      },
    };
    await this.http.post("/api/presets/save", {
      apiId,
      name: safePresetName,
      preset: nextPreset,
    });
    const verified = await this.readPresetRegexScripts(apiId, safePresetName);
    return verified.scripts;
  }

  private async ensurePresetRegexAllowed(apiId: PresetApiId, safePresetName: string): Promise<boolean> {
    const { settings } = await readStSettings(this.http);
    const extSettings = isRecord(settings.extension_settings) ? { ...settings.extension_settings } : {};
    const allowedMap = isRecord(extSettings.preset_allowed_regex) ? { ...extSettings.preset_allowed_regex } : {};
    const currentList = Array.isArray(allowedMap[apiId])
      ? (allowedMap[apiId] as unknown[]).filter((item): item is string => typeof item === "string")
      : [];
    if (currentList.includes(safePresetName)) {
      return true;
    }
    allowedMap[apiId] = [...currentList, safePresetName];
    extSettings.preset_allowed_regex = allowedMap;
    await saveStSettings(this.http, {
      ...settings,
      extension_settings: extSettings,
    });
    const after = await readStSettings(this.http);
    const afterExt = isRecord(after.settings.extension_settings) ? after.settings.extension_settings : {};
    const afterMap = isRecord(afterExt.preset_allowed_regex) ? afterExt.preset_allowed_regex : {};
    const afterList = Array.isArray(afterMap[apiId]) ? afterMap[apiId] : [];
    if (!afterList.includes(safePresetName)) {
      throw new NoraRequestError("Failed to verify preset_allowed_regex update.", "NORA_SETTINGS_VERIFY_FAILED");
    }
    return true;
  }

  async manageRegex(request: ManageRegexRequest): Promise<Record<string, unknown>> {
    if (request.action === "dry_run") {
      if (typeof request.sampleText !== "string") {
        throw new NoraRequestError("sampleText is required for regex dry_run.", "NORA_REGEX_INVALID");
      }
      if (request.sampleText.length > MAX_DRY_RUN_INPUT_CHARS) {
        throw new NoraRequestError(
          `sampleText exceeds maximum length of ${MAX_DRY_RUN_INPUT_CHARS} characters.`,
          "NORA_REGEX_INPUT_TOO_LARGE",
        );
      }

      let candidateScripts: Array<{ id: string; scriptName: string; findRegex: string; replaceString: string; trimStrings: string[]; disabled: boolean }> = [];
      if (request.findRegex !== undefined) {
        candidateScripts = [{
          id: request.id || "inline-dry-run",
          scriptName: request.scriptName || "inline-dry-run",
          findRegex: request.findRegex,
          replaceString: request.replaceString ?? "",
          trimStrings: Array.isArray(request.trimStrings) ? request.trimStrings : [],
          disabled: false,
        }];
      } else {
        const scope = request.scope || "global";
        let rawScripts: Record<string, unknown>[] = [];
        if (scope === "preset") {
          if (!request.presetName) {
            throw new NoraRequestError("presetName is required when scope is 'preset'.", "NORA_PRESET_INVALID");
          }
          const loaded = await this.readPresetRegexScripts(request.apiId || "openai", request.presetName);
          rawScripts = loaded.scripts;
        } else {
          const loaded = await this.readRegexList(scope, request.avatar);
          rawScripts = loaded.scripts;
        }
        candidateScripts = rawScripts
          .filter((s) => {
            if (request.id && String(s.id || "") !== request.id) return false;
            if (request.scriptName && String(s.scriptName || "") !== request.scriptName) return false;
            if (request.includeDisabled !== true && s.disabled === true) return false;
            return typeof s.findRegex === "string" && s.findRegex.length > 0;
          })
          .map((s) => ({
            id: String(s.id || ""),
            scriptName: String(s.scriptName || ""),
            findRegex: String(s.findRegex || ""),
            replaceString: typeof s.replaceString === "string" ? s.replaceString : "",
            trimStrings: Array.isArray(s.trimStrings) ? s.trimStrings.filter((t): t is string => typeof t === "string") : [],
            disabled: Boolean(s.disabled),
          }));
      }

      let currentText = request.sampleText;
      let totalMatches = 0;
      const scriptsEvaluated: Array<{ id: string; scriptName: string; matched: boolean; matchCount: number; matchLimitHit: boolean }> = [];

      for (const script of candidateScripts) {
        const step = applySafeRegexScript(script, currentText);
        currentText = step.output;
        totalMatches += step.matchCount;
        scriptsEvaluated.push({
          id: script.id,
          scriptName: script.scriptName,
          matched: step.matchCount > 0,
          matchCount: step.matchCount,
          matchLimitHit: step.matchLimitHit,
        });
      }

      const redactedOutput = redactSecrets(currentText);
      const boundedOutput = truncateText(redactedOutput, MAX_DRY_RUN_OUTPUT_CHARS);

      return {
        ok: true,
        readOnly: true,
        jsExecuted: false,
        action: "dry_run",
        inputLength: request.sampleText.length,
        outputLength: boundedOutput.totalChars,
        outputTruncated: boundedOutput.truncated,
        outputText: boundedOutput.text,
        totalMatches,
        scriptsEvaluated,
      };
    }

    assertConfirmed(request.confirm);

    if (request.action === "reorder") {
      if (!Array.isArray(request.orderedIds) || request.orderedIds.length === 0) {
        throw new NoraRequestError("orderedIds must be a non-empty array of regex ids or scriptNames.", "NORA_REGEX_INVALID");
      }
      const scope = request.scope || "global";
      let scripts: Record<string, unknown>[];
      let settings: Record<string, unknown> | undefined;
      let character: Record<string, unknown> | undefined;
      let canonicalAvatar: string | undefined = request.avatar;
      let presetMeta: { apiId: PresetApiId; safePresetName: string; preset: Record<string, unknown> } | null = null;

      if (scope === "preset") {
        if (!request.presetName) {
          throw new NoraRequestError("presetName is required when scope is 'preset'.", "NORA_PRESET_INVALID");
        }
        const apiId = request.apiId || "openai";
        const loaded = await this.readPresetRegexScripts(apiId, request.presetName);
        scripts = loaded.scripts;
        presetMeta = { apiId, safePresetName: loaded.safePresetName, preset: loaded.preset };
      } else {
        const loaded = await this.readRegexList(scope, request.avatar);
        scripts = loaded.scripts;
        settings = loaded.settings;
        character = loaded.character;
        canonicalAvatar = loaded.avatar ?? request.avatar;
      }

      const used = new Set<number>();
      const reordered: Record<string, unknown>[] = [];
      for (const token of request.orderedIds) {
        const clean = String(token || "").trim();
        let idx = scripts.findIndex((s, i) => !used.has(i) && String(s.id || "") === clean);
        if (idx < 0) {
          idx = scripts.findIndex((s, i) => !used.has(i) && String(s.scriptName || "") === clean);
        }
        if (idx < 0) {
          throw new NoraRequestError(`Regex script '${clean}' was not found in scope '${scope}'.`, "NORA_REGEX_NOT_FOUND");
        }
        used.add(idx);
        reordered.push(scripts[idx]);
      }
      for (let i = 0; i < scripts.length; i += 1) {
        if (!used.has(i)) reordered.push(scripts[i]);
      }

      let preEditSnapshot: PreEditSnapshotReceipt;
      let verifiedScripts: Record<string, unknown>[];
      if (scope === "preset" && presetMeta) {
        preEditSnapshot = await capturePreEditSnapshot({
          stateRoot: resolveSnapshotStateRoot(this.config),
          domain: "regex",
          targetKey: `preset__${presetMeta.apiId}__${presetMeta.safePresetName}`,
          operation: "st.regex.manage:reorder",
          state: { scope, scripts: structuredClone(scripts) },
        });
        verifiedScripts = await this.writePresetRegexScripts(presetMeta.apiId, presetMeta.safePresetName, presetMeta.preset, reordered);
      } else {
        preEditSnapshot = await this.writeRegexList(scope as "global" | "character", reordered, {
          avatar: canonicalAvatar,
          settings,
          character,
          beforeScripts: scripts,
          operation: "st.regex.manage:reorder",
          allowDisableHeavyFrontend: request.allowDisableHeavyFrontend,
        });
        verifiedScripts = (await this.readRegexList(scope as "global" | "character", canonicalAvatar)).scripts;
      }

      const expectedIds = reordered.map((s) => String(s.id || s.scriptName || ""));
      const actualIds = verifiedScripts.map((s) => String(s.id || s.scriptName || ""));
      if (expectedIds.length !== actualIds.length || expectedIds.some((val, i) => actualIds[i] !== val)) {
        throw new NoraRequestError("Regex reorder failed readback verification.", "NORA_REGEX_VERIFY_FAILED");
      }

      return {
        ok: true,
        saved: true,
        verified: true,
        reloadRequired: true,
        action: "reorder",
        scope,
        ...(scope === "character" ? { avatar: canonicalAvatar } : {}),
        ...(presetMeta ? { apiId: presetMeta.apiId, presetName: presetMeta.safePresetName } : {}),
        order: actualIds,
        count: verifiedScripts.length,
        preEditSnapshot,
      };
    }

    // preset_upsert & preset_delete
    if (!request.presetName || !request.presetName.trim()) {
      throw new NoraRequestError("presetName is required for preset regex operations.", "NORA_PRESET_INVALID");
    }
    const apiId = request.apiId || "openai";
    const { safePresetName, preset, scripts } = await this.readPresetRegexScripts(apiId, request.presetName);

    if (request.action === "preset_upsert") {
      if (!request.id && (!request.scriptName || !request.scriptName.trim())) {
        throw new NoraRequestError("id or scriptName is required for preset_upsert.", "NORA_REGEX_INVALID");
      }
      let existingIdx = -1;
      if (request.id) {
        existingIdx = scripts.findIndex((s) => String(s.id || "") === request.id);
      }
      if (existingIdx < 0 && request.scriptName) {
        existingIdx = scripts.findIndex((s) => String(s.scriptName || "") === request.scriptName);
      }
      if (existingIdx < 0 && (!request.scriptName || !request.scriptName.trim() || !request.findRegex || request.replaceString === undefined)) {
        throw new NoraRequestError("scriptName, findRegex, and replaceString are required when creating a new preset regex script.", "NORA_REGEX_INVALID");
      }
      const id = existingIdx >= 0
        ? String(scripts[existingIdx].id || request.id || crypto.randomUUID())
        : (request.id || crypto.randomUUID());
      const base = existingIdx >= 0 ? scripts[existingIdx] : {};
      const nextScript: Record<string, unknown> = {
        ...base,
        id,
        scriptName: request.scriptName ?? (typeof base.scriptName === "string" ? base.scriptName : id),
        findRegex: request.findRegex ?? (typeof base.findRegex === "string" ? base.findRegex : ""),
        replaceString: request.replaceString !== undefined ? request.replaceString : (typeof base.replaceString === "string" ? base.replaceString : ""),
        trimStrings: request.trimStrings ?? (Array.isArray(base.trimStrings) ? base.trimStrings : []),
        placement: request.placement ?? (Array.isArray(base.placement) ? base.placement : [2]),
        disabled: request.disabled ?? (typeof base.disabled === "boolean" ? base.disabled : false),
        markdownOnly: request.markdownOnly ?? (typeof base.markdownOnly === "boolean" ? base.markdownOnly : false),
        promptOnly: request.promptOnly ?? (typeof base.promptOnly === "boolean" ? base.promptOnly : false),
        runOnEdit: request.runOnEdit ?? (typeof base.runOnEdit === "boolean" ? base.runOnEdit : false),
        substituteRegex: request.substituteRegex ?? (typeof base.substituteRegex === "number" ? base.substituteRegex : 0),
        minDepth: request.minDepth !== undefined ? request.minDepth : (base.minDepth ?? null),
        maxDepth: request.maxDepth !== undefined ? request.maxDepth : (base.maxDepth ?? null),
      };

      const preEditSnapshot = await capturePreEditSnapshot({
        stateRoot: resolveSnapshotStateRoot(this.config),
        domain: "regex",
        targetKey: `preset__${apiId}__${safePresetName}`,
        operation: "st.regex.manage:preset_upsert",
        state: { apiId, presetName: safePresetName, scripts: structuredClone(scripts) },
      });

      const created = existingIdx < 0;
      const nextScripts = [...scripts];
      if (created) nextScripts.push(nextScript);
      else nextScripts[existingIdx] = nextScript;

      const verifiedScripts = await this.writePresetRegexScripts(apiId, safePresetName, preset, nextScripts);
      const verified = verifiedScripts.find((s) => String(s.id || "") === id);
      if (!verified) {
        throw new NoraRequestError("Preset regex script failed readback verification.", "NORA_REGEX_VERIFY_FAILED");
      }

      let presetRegexAllowed: boolean | undefined;
      if (request.allowPresetRegex !== false) {
        presetRegexAllowed = await this.ensurePresetRegexAllowed(apiId, safePresetName);
      }

      return {
        ok: true,
        saved: true,
        verified: true,
        reloadRequired: true,
        action: "preset_upsert",
        apiId,
        presetName: safePresetName,
        id,
        created,
        ...(presetRegexAllowed !== undefined ? { presetRegexAllowed } : {}),
        script: verified,
        preEditSnapshot,
      };
    }

    // preset_delete
    if (!request.id && !request.scriptName) {
      throw new NoraRequestError("Provide either id or scriptName for preset_delete.", "NORA_REGEX_NOT_FOUND");
    }
    const delIdx = scripts.findIndex((s) =>
      (request.id && String(s.id || "") === request.id)
      || (request.scriptName && String(s.scriptName || "") === request.scriptName),
    );
    if (delIdx < 0) {
      throw new NoraRequestError("Target preset regex script was not found.", "NORA_REGEX_NOT_FOUND");
    }

    const preEditSnapshot = await capturePreEditSnapshot({
      stateRoot: resolveSnapshotStateRoot(this.config),
      domain: "regex",
      targetKey: `preset__${apiId}__${safePresetName}`,
      operation: "st.regex.manage:preset_delete",
      state: { apiId, presetName: safePresetName, scripts: structuredClone(scripts) },
    });

    const removed = scripts[delIdx];
    const remaining = scripts.filter((_, i) => i !== delIdx);
    const verifiedScripts = await this.writePresetRegexScripts(apiId, safePresetName, preset, remaining);
    if (verifiedScripts.length !== remaining.length) {
      throw new NoraRequestError("Preset regex deletion failed readback verification.", "NORA_REGEX_VERIFY_FAILED");
    }

    return {
      ok: true,
      saved: true,
      deleted: true,
      verified: true,
      reloadRequired: true,
      action: "preset_delete",
      apiId,
      presetName: safePresetName,
      id: String(removed.id || ""),
      scriptName: String(removed.scriptName || ""),
      preEditSnapshot,
    };
  }

  private async loadExistingQuickReplySet(safeName: string): Promise<Record<string, unknown> | null> {
    const qrDir = path.join(this.config.userDataRoot, "QuickReplies");
    try {
      const existingPath = await resolveInsideRoot(qrDir, `${safeName}.json`, { rejectSymlinkLeaf: true });
      const parsed = JSON.parse(await fs.readFile(existingPath, "utf8"));
      if (isRecord(parsed)) return parsed;
    } catch {
      // Fallback to settings envelope
    }
    const { envelope } = await readStSettings(this.http);
    const presets = Array.isArray(envelope.quickReplyPresets) ? envelope.quickReplyPresets.filter(isRecord) : [];
    const found = presets.find((p) => p.name === safeName);
    return found ? structuredClone(found) : null;
  }

  async manageQuickReply(request: ManageQuickReplyRequest): Promise<Record<string, unknown>> {
    assertConfirmed(request.confirm);
    const safeName = assertSafeRelativeSegment(request.name.trim(), "quick reply set name");

    if (request.action === "bind_character" || request.action === "unbind_character") {
      if (!request.avatar || !request.avatar.trim()) {
        throw new NoraRequestError("avatar is required for character Quick Reply binding.", "NORA_AVATAR_REQUIRED");
      }
      const safeAvatar = await resolveCharacterAvatar(this.http, request.avatar);

      if (request.action === "bind_character") {
        const existsSet = await this.loadExistingQuickReplySet(safeName);
        if (!existsSet) {
          throw new NoraRequestError(`Quick Reply set '${safeName}' was not found.`, "NORA_QUICK_REPLY_NOT_FOUND");
        }
      }

      const { settings } = await readStSettings(this.http);
      const extSettings = isRecord(settings.extension_settings) ? { ...settings.extension_settings } : {};
      const qrV2: Record<string, unknown> = isRecord(extSettings.quickReplyV2)
        ? structuredClone(extSettings.quickReplyV2)
        : { isEnabled: true, config: { setList: [] }, characterConfigs: {} };
      const characterConfigs: Record<string, unknown> = isRecord(qrV2.characterConfigs)
        ? { ...qrV2.characterConfigs }
        : {};
      // Migrate any legacy dirty charConfig key cleanly into characterConfigs and remove charConfig
      if (isRecord(qrV2.charConfig)) {
        for (const [legacyKey, legacyVal] of Object.entries(qrV2.charConfig)) {
          if (!Object.prototype.hasOwnProperty.call(characterConfigs, legacyKey) && isRecord(legacyVal)) {
            characterConfigs[legacyKey] = structuredClone(legacyVal);
          }
        }
        delete qrV2.charConfig;
      }
      const existingCharEntry = isRecord(characterConfigs[safeAvatar])
        ? structuredClone(characterConfigs[safeAvatar] as Record<string, unknown>)
        : { setList: [] };
      const rawSetList = Array.isArray(existingCharEntry.setList) ? existingCharEntry.setList.filter(isRecord) : [];

      const preEditSnapshot = await capturePreEditSnapshot({
        stateRoot: resolveSnapshotStateRoot(this.config),
        domain: "quick-reply",
        targetKey: `characterConfigs__${safeAvatar}`,
        operation: `st.quick_reply.manage:${request.action}`,
        state: { avatar: safeAvatar, characterConfigs: existingCharEntry },
      });

      let nextSetList: Record<string, unknown>[];
      if (request.action === "bind_character") {
        const isVisible = request.isVisible !== false;
        const idx = rawSetList.findIndex((entry) => entry.set === safeName);
        if (idx >= 0) {
          nextSetList = rawSetList.map((entry, i) => (i === idx ? { ...entry, set: safeName, isVisible } : entry));
        } else {
          nextSetList = [...rawSetList, { set: safeName, isVisible }];
        }
      } else {
        nextSetList = rawSetList.filter((entry) => entry.set !== safeName);
      }

      characterConfigs[safeAvatar] = { ...existingCharEntry, setList: nextSetList };
      qrV2.characterConfigs = characterConfigs;
      extSettings.quickReplyV2 = qrV2;

      await saveStSettings(this.http, {
        ...settings,
        extension_settings: extSettings,
      });

      const after = await readStSettings(this.http);
      const afterExt = isRecord(after.settings.extension_settings) ? after.settings.extension_settings : {};
      const afterQrV2 = isRecord(afterExt.quickReplyV2) ? afterExt.quickReplyV2 : {};
      const afterCharConfigs = isRecord(afterQrV2.characterConfigs) ? afterQrV2.characterConfigs : {};
      const afterEntry = isRecord(afterCharConfigs[safeAvatar]) ? afterCharConfigs[safeAvatar] as Record<string, unknown> : {};
      const afterList = Array.isArray(afterEntry.setList) ? afterEntry.setList.filter(isRecord) : [];
      const hasBinding = afterList.some((entry) => entry.set === safeName);
      if ((request.action === "bind_character" && !hasBinding) || (request.action === "unbind_character" && hasBinding)) {
        throw new NoraRequestError("Quick Reply character binding failed readback verification.", "NORA_QUICK_REPLY_VERIFY_FAILED");
      }

      return {
        ok: true,
        saved: true,
        verified: true,
        reloadRequired: true,
        action: request.action,
        name: safeName,
        avatar: safeAvatar,
        setList: afterList,
        preEditSnapshot,
      };
    }

    // Incremental item actions: add_item, update_item, delete_item
    const existingSet = await this.loadExistingQuickReplySet(safeName);
    if (!existingSet) {
      throw new NoraRequestError(`Quick Reply set '${safeName}' was not found.`, "NORA_QUICK_REPLY_NOT_FOUND");
    }
    const existingItems = Array.isArray(existingSet.qrList) ? existingSet.qrList.filter(isRecord).map((entry) => structuredClone(entry)) : [];
    const preEditSnapshot = await capturePreEditSnapshot({
      stateRoot: resolveSnapshotStateRoot(this.config),
      domain: "quick-reply",
      targetKey: safeName,
      operation: `st.quick_reply.manage:${request.action}`,
      state: { name: safeName, set: existingSet },
    });

    let nextItems: Record<string, unknown>[];
    let affectedItem: Record<string, unknown>;

    if (request.action === "add_item") {
      const input = request.item;
      if (!input || !input.label || !input.label.trim() || typeof input.message !== "string") {
        throw new NoraRequestError("item.label and item.message are required for add_item.", "NORA_QUICK_REPLY_INVALID");
      }
      const maxId = existingItems.reduce((acc, entry) => (typeof entry.id === "number" && entry.id > acc ? entry.id : acc), 0);
      const nextId = input.id !== undefined ? input.id : maxId + 1;
      if (existingItems.some((entry) => entry.id === nextId)) {
        throw new NoraRequestError(`Quick Reply item id ${nextId} already exists in '${safeName}'.`, "NORA_QUICK_REPLY_CONFLICT");
      }
      affectedItem = {
        icon: "",
        showLabel: false,
        title: input.title ?? "",
        contextList: [],
        preventAutoExecute: true,
        isHidden: input.isHidden ?? false,
        executeOnStartup: input.executeOnStartup ?? false,
        executeOnUser: input.executeOnUser ?? false,
        executeOnAi: input.executeOnAi ?? false,
        executeOnChatChange: input.executeOnChatChange ?? false,
        executeOnGroupMemberDraft: input.executeOnGroupMemberDraft ?? false,
        executeOnNewChat: input.executeOnNewChat ?? false,
        automationId: input.automationId ?? "",
        id: nextId,
        label: input.label,
        message: input.message,
      };
      nextItems = [...existingItems, affectedItem];
    } else if (request.action === "update_item") {
      const targetId = request.id ?? request.item?.id;
      const targetLabel = request.label ?? request.item?.label;
      if (targetId === undefined && !targetLabel) {
        throw new NoraRequestError("Provide id or label to identify the Quick Reply button to update.", "NORA_QUICK_REPLY_ITEM_NOT_FOUND");
      }
      const idx = targetId !== undefined
        ? existingItems.findIndex((entry) => entry.id === targetId)
        : existingItems.findIndex((entry) => String(entry.label || "") === targetLabel);
      if (idx < 0) {
        throw new NoraRequestError("Target Quick Reply button was not found.", "NORA_QUICK_REPLY_ITEM_NOT_FOUND");
      }
      const patch = request.item || {};
      affectedItem = {
        ...existingItems[idx],
        ...(patch.label !== undefined ? { label: patch.label } : {}),
        ...(patch.message !== undefined ? { message: patch.message } : {}),
        ...(patch.title !== undefined ? { title: patch.title } : {}),
        ...(patch.isHidden !== undefined ? { isHidden: patch.isHidden } : {}),
        ...(patch.automationId !== undefined ? { automationId: patch.automationId } : {}),
        ...(patch.executeOnStartup !== undefined ? { executeOnStartup: patch.executeOnStartup } : {}),
        ...(patch.executeOnUser !== undefined ? { executeOnUser: patch.executeOnUser } : {}),
        ...(patch.executeOnAi !== undefined ? { executeOnAi: patch.executeOnAi } : {}),
        ...(patch.executeOnChatChange !== undefined ? { executeOnChatChange: patch.executeOnChatChange } : {}),
        ...(patch.executeOnGroupMemberDraft !== undefined ? { executeOnGroupMemberDraft: patch.executeOnGroupMemberDraft } : {}),
        ...(patch.executeOnNewChat !== undefined ? { executeOnNewChat: patch.executeOnNewChat } : {}),
      };
      nextItems = existingItems.map((entry, i) => (i === idx ? affectedItem : entry));
    } else {
      // delete_item
      if (request.id === undefined && !request.label) {
        throw new NoraRequestError("Provide id or label to delete a Quick Reply button.", "NORA_QUICK_REPLY_ITEM_NOT_FOUND");
      }
      const idx = request.id !== undefined
        ? existingItems.findIndex((entry) => entry.id === request.id)
        : existingItems.findIndex((entry) => String(entry.label || "") === request.label);
      if (idx < 0) {
        throw new NoraRequestError("Target Quick Reply button was not found.", "NORA_QUICK_REPLY_ITEM_NOT_FOUND");
      }
      affectedItem = existingItems[idx];
      nextItems = existingItems.filter((_, i) => i !== idx);
    }

    const nextPayload: Record<string, unknown> = {
      version: 2,
      disableSend: false,
      placeBeforeInput: false,
      injectInput: false,
      color: "rgba(0, 0, 0, 0)",
      onlyBorderColor: false,
      ...existingSet,
      name: safeName,
      qrList: nextItems,
    };
    await this.http.post("/api/quick-replies/save", nextPayload, { acceptTextOk: true });

    const verifySet = await this.loadExistingQuickReplySet(safeName);
    const verifiedList = verifySet && Array.isArray(verifySet.qrList) ? verifySet.qrList.filter(isRecord) : [];
    if (verifiedList.length !== nextItems.length) {
      throw new NoraRequestError("Quick Reply item update failed readback verification.", "NORA_QUICK_REPLY_VERIFY_FAILED");
    }

    return {
      ok: true,
      saved: true,
      verified: true,
      reloadRequired: true,
      action: request.action,
      name: safeName,
      buttonCount: verifiedList.length,
      item: affectedItem,
      preEditSnapshot,
    };
  }
}
