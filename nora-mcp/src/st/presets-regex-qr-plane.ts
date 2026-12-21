import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { NoraMcpConfig } from "../config.js";
import { NoraRequestError } from "../errors.js";
import { assertSafeRelativeSegment, resolveInsideRoot } from "./path-guard.js";
import { redactSecrets } from "./redact.js";
import {
  assertConfirmed,
  assertHeavyFrontendRegexMutationAllowed,
  assertNoSensitiveFields,
  atomicWriteExportFile,
  buildOpenAiPresetOaiPatch,
  capturePreEditSnapshot,
  ensureCharacterRegexAllowed,
  fetchCharacterCard,
  type HttpSubset,
  inspectCardRuntimeReadiness,
  isHeavyFrontendRegexScript,
  isRecord,
  measureJsonChars,
  type PreEditSnapshotReceipt,
  readStSettings,
  resolveCharacterAvatar,
  resolveSnapshotStateRoot,
  saveStSettings,
  stripSensitiveFields,
  truncateText,
} from "./st-helpers.js";
import { validatePresetPayload } from "./st-builtin-defaults.js";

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

export interface SavePresetRequest {
  name: string;
  apiId?: PresetApiId;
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
    stream_openai?: boolean;
    reasoning_effort?: string;
    show_thoughts?: boolean;
    custom_prompt_post_processing?: string;
    seed?: number;
  };
  prompts?: PromptBlockInput[];
  promptOrder?: Array<{ identifier: string; enabled: boolean }>;
  removePromptIdentifiers?: string[];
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

function computePresetPromptStats(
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
    const targetApis = request.apiId ? [request.apiId] : ALL_PRESET_APIS;
    const presetsByApi: Record<string, string[]> = {};
    for (const apiId of targetApis) {
      presetsByApi[apiId] = await this.listJsonNames(this.presetFolder(apiId));
    }

    return {
      ok: true,
      readOnly: true,
      activeChatPreset: typeof oai.preset_settings_openai === "string" ? oai.preset_settings_openai : null,
      presetsByApi,
    };
  }

  async inspectPreset(request: {
    name: string;
    apiId?: PresetApiId;
    identifier?: string;
    full?: boolean;
    maxPromptChars?: number;
    maxPrompts?: number;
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
    const promptStatsFields = allPrompts
      ? {
          promptCount: allPrompts.length,
          ...computePresetPromptStats(allPrompts, sanitizedObj.prompt_order),
        }
      : {};

    if (request.full === true) {
      return {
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
    }

    const summarizeLargeNonPromptField = (key: string, value: unknown): { value: unknown; didTruncate: boolean } => {
      if (typeof value === "string" && value.length > 1000) {
        return { value: truncateText(value, 1000).text, didTruncate: true };
      }
      if (value && typeof value === "object") {
        const limit = key === "prompt_order" ? PROMPT_ORDER_SUMMARY_THRESHOLD_CHARS : 8000;
        const size = measureJsonChars(value);
        if (size > limit) {
          if (key === "prompt_order" && Array.isArray(value)) {
            return {
              value: summarizePromptOrder(value, size),
              didTruncate: true,
            };
          }
          if (Array.isArray(value)) {
            return {
              value: {
                truncated: true,
                totalChars: size,
                length: value.length,
              },
              didTruncate: true,
            };
          }
          const keys = Object.keys(value);
          return {
            value: {
              truncated: true,
              totalChars: size,
              keyCount: keys.length,
              keys: keys.slice(0, 30),
            },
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
      return {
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
    }

    const maxPromptChars = Math.max(80, Math.floor(request.maxPromptChars ?? 240));
    const maxPrompts = Math.max(1, Math.min(200, Math.floor(request.maxPrompts ?? 30)));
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

    return {
      ok: true,
      readOnly: true,
      apiId,
      name: safeName,
      redactedKeys,
      truncated,
      totalChars,
      ...promptStatsFields,
      preset: boundedPreset,
    };
  }

  async savePreset(request: SavePresetRequest): Promise<Record<string, unknown>> {
    assertConfirmed(request.confirm);
    const apiId = request.apiId || "openai";
    const safeName = assertSafeRelativeSegment(request.name.trim(), "preset name");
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
    if (request.promptOrder !== undefined) {
      assertNoSensitiveFields(request.promptOrder, "promptOrder");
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
      // New preset
    }

    const merged: Record<string, unknown> = {
      ...current,
      ...(request.preset ? structuredClone(request.preset) : {}),
    };

    if (request.sampling) {
      for (const [k, v] of Object.entries(request.sampling)) {
        if (v !== undefined) merged[k] = v;
      }
    }

    if (request.prompts || request.removePromptIdentifiers) {
      const existingPrompts = Array.isArray(merged.prompts) ? merged.prompts.filter(isRecord).map((p) => ({ ...p })) : [];
      const removeSet = new Set(request.removePromptIdentifiers || []);
      const filtered = existingPrompts.filter((p) => !removeSet.has(String(p.identifier || "")));

      for (const block of request.prompts || []) {
        const idx = filtered.findIndex((p) => String(p.identifier || "") === block.identifier);
        const nextBlock: Record<string, unknown> = {
          ...(idx >= 0 ? filtered[idx] : { system_prompt: false, marker: false }),
          ...block,
        };
        if (idx >= 0) filtered[idx] = nextBlock;
        else filtered.push(nextBlock);
      }
      merged.prompts = filtered;
    }

    if (request.promptOrder) {
      const existingOrders = Array.isArray(merged.prompt_order) ? merged.prompt_order.filter(isRecord).map((entry) => ({ ...entry })) : [];
      const targetOrder = request.promptOrder.map((item) => ({ identifier: item.identifier, enabled: Boolean(item.enabled) }));
      const defaultIdx = existingOrders.findIndex((entry) => entry.character_id === 100001);
      if (defaultIdx >= 0) {
        existingOrders[defaultIdx] = { ...existingOrders[defaultIdx], order: targetOrder };
      } else {
        existingOrders.push({ character_id: 100001, order: targetOrder });
      }
      merged.prompt_order = existingOrders;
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

    let selectedActive = false;
    if (request.selectActive) {
      await this.activatePresetInSettings(apiId, safeName, verifyParsed);
      selectedActive = true;
    }

    return {
      ok: true,
      saved: true,
      verified: true,
      reloadRequired: true,
      apiId,
      name: safeName,
      promptCount: Array.isArray(verifyParsed.prompts) ? verifyParsed.prompts.length : 0,
      selectedActive,
      preEditSnapshot,
    };
  }

  private async activatePresetInSettings(
    apiId: PresetApiId,
    safeName: string,
    verifyParsed: Record<string, unknown>,
  ): Promise<void> {
    const { settings } = await readStSettings(this.http);
    const nextSettings: Record<string, unknown> = { ...settings };

    if (apiId === "openai") {
      const currentOai = isRecord(settings.oai_settings) ? settings.oai_settings : {};
      const oaiPatch = buildOpenAiPresetOaiPatch(safeName, verifyParsed);
      nextSettings.oai_settings = {
        ...currentOai,
        ...oaiPatch,
      };
      await saveStSettings(this.http, nextSettings);
      const after = await readStSettings(this.http);
      const afterOai = isRecord(after.settings.oai_settings) ? after.settings.oai_settings : {};
      if (afterOai.preset_settings_openai !== safeName) {
        throw new NoraRequestError("Selecting saved preset failed readback verification.", "NORA_SETTINGS_VERIFY_FAILED");
      }
    } else if (apiId === "textgenerationwebui") {
      const currentTg = isRecord(settings.textgenerationwebui_settings) ? settings.textgenerationwebui_settings : {};
      nextSettings.textgenerationwebui_settings = {
        ...currentTg,
        ...filterNonOpenAiPresetFields(verifyParsed),
        preset: safeName,
      };
      await saveStSettings(this.http, nextSettings);
      const after = await readStSettings(this.http);
      const afterTg = isRecord(after.settings.textgenerationwebui_settings) ? after.settings.textgenerationwebui_settings : {};
      if (afterTg.preset !== safeName) {
        throw new NoraRequestError("Selecting saved TextGen preset failed readback verification.", "NORA_SETTINGS_VERIFY_FAILED");
      }
    } else if (apiId === "novel") {
      const currentNai = isRecord(settings.nai_settings) ? settings.nai_settings : {};
      nextSettings.nai_settings = {
        ...currentNai,
        ...filterNonOpenAiPresetFields(verifyParsed),
        preset_settings_novel: safeName,
      };
      await saveStSettings(this.http, nextSettings);
      const after = await readStSettings(this.http);
      const afterNai = isRecord(after.settings.nai_settings) ? after.settings.nai_settings : {};
      if (afterNai.preset_settings_novel !== safeName) {
        throw new NoraRequestError("Selecting saved NovelAI preset failed readback verification.", "NORA_SETTINGS_VERIFY_FAILED");
      }
    } else if (apiId === "kobold") {
      const currentKai = isRecord(settings.kai_settings) ? settings.kai_settings : {};
      nextSettings.kai_settings = {
        ...currentKai,
        ...filterNonOpenAiPresetFields(verifyParsed),
        preset_settings: safeName,
      };
      nextSettings.preset_settings = safeName;
      await saveStSettings(this.http, nextSettings);
      const after = await readStSettings(this.http);
      const afterKai = isRecord(after.settings.kai_settings) ? after.settings.kai_settings : {};
      if (afterKai.preset_settings !== safeName) {
        throw new NoraRequestError("Selecting saved KoboldAI preset failed readback verification.", "NORA_SETTINGS_VERIFY_FAILED");
      }
    } else {
      const currentPu = isRecord(settings.power_user) ? { ...settings.power_user } : {};
      const currentSection = isRecord(currentPu[apiId]) ? currentPu[apiId] as Record<string, unknown> : {};
      const mergedSection: Record<string, unknown> = {
        ...currentSection,
        ...filterNonOpenAiPresetFields(verifyParsed),
        preset: safeName,
        ...(apiId === "sysprompt" || apiId === "reasoning" ? { name: safeName } : {}),
      };
      currentPu[apiId] = mergedSection;
      nextSettings.power_user = currentPu;
      await saveStSettings(this.http, nextSettings);
      const after = await readStSettings(this.http);
      const afterPu = isRecord(after.settings.power_user) ? after.settings.power_user : {};
      const afterSection = isRecord(afterPu[apiId]) ? afterPu[apiId] as Record<string, unknown> : {};
      if (afterSection.preset !== safeName) {
        throw new NoraRequestError(`Selecting saved ${apiId} preset failed readback verification.`, "NORA_SETTINGS_VERIFY_FAILED");
      }
    }
  }

  async managePreset(request: {
    action: "restore" | "export";
    name: string;
    apiId?: PresetApiId;
    selectActive?: boolean;
    fileName?: string;
    confirm?: boolean;
  }): Promise<Record<string, unknown>> {
    assertConfirmed(request.confirm);
    const apiId = request.apiId || "openai";
    const safeName = assertSafeRelativeSegment(request.name.trim(), "preset name");
    const folder = this.presetFolder(apiId);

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
      if (!request.scriptName || !request.scriptName.trim() || !request.findRegex || request.replaceString === undefined) {
        throw new NoraRequestError("scriptName, findRegex, and replaceString are required for preset_upsert.", "NORA_REGEX_INVALID");
      }
      const existingIdx = request.id
        ? scripts.findIndex((s) => String(s.id || "") === request.id)
        : scripts.findIndex((s) => String(s.scriptName || "") === request.scriptName);
      const id = existingIdx >= 0
        ? String(scripts[existingIdx].id || request.id || crypto.randomUUID())
        : (request.id || crypto.randomUUID());
      const base = existingIdx >= 0 ? scripts[existingIdx] : {};
      const nextScript: Record<string, unknown> = {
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
        : { isEnabled: true, config: { setList: [] }, charConfig: {} };
      const charConfig: Record<string, unknown> = isRecord(qrV2.charConfig) ? { ...qrV2.charConfig } : {};
      const existingCharEntry = isRecord(charConfig[safeAvatar]) ? structuredClone(charConfig[safeAvatar] as Record<string, unknown>) : { setList: [] };
      const rawSetList = Array.isArray(existingCharEntry.setList) ? existingCharEntry.setList.filter(isRecord) : [];

      const preEditSnapshot = await capturePreEditSnapshot({
        stateRoot: resolveSnapshotStateRoot(this.config),
        domain: "quick-reply",
        targetKey: `charConfig__${safeAvatar}`,
        operation: `st.quick_reply.manage:${request.action}`,
        state: { avatar: safeAvatar, charConfig: existingCharEntry },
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

      charConfig[safeAvatar] = { ...existingCharEntry, setList: nextSetList };
      qrV2.charConfig = charConfig;
      extSettings.quickReplyV2 = qrV2;

      await saveStSettings(this.http, {
        ...settings,
        extension_settings: extSettings,
      });

      const after = await readStSettings(this.http);
      const afterExt = isRecord(after.settings.extension_settings) ? after.settings.extension_settings : {};
      const afterQrV2 = isRecord(afterExt.quickReplyV2) ? afterExt.quickReplyV2 : {};
      const afterCharConfig = isRecord(afterQrV2.charConfig) ? afterQrV2.charConfig : {};
      const afterEntry = isRecord(afterCharConfig[safeAvatar]) ? afterCharConfig[safeAvatar] as Record<string, unknown> : {};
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
