import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { NoraMcpConfig } from "../config.js";
import { NoraRequestError } from "../errors.js";
import { assertSafeRelativeSegment, resolveInsideRoot } from "./path-guard.js";
import {
  assertConfirmed,
  assertNoSensitiveFields,
  atomicWriteExportFile,
  buildOpenAiPresetOaiPatch,
  capturePreEditSnapshot,
  ensureCharacterRegexAllowed,
  type HttpSubset,
  isRecord,
  measureJsonChars,
  readStSettings,
  resolveSnapshotStateRoot,
  saveStSettings,
  stripSensitiveFields,
  truncateText,
} from "./st-helpers.js";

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

    if (request.full === true) {
      return {
        ok: true,
        readOnly: true,
        apiId,
        name: safeName,
        redactedKeys,
        truncated: false,
        totalChars,
        ...(allPrompts ? { promptCount: allPrompts.length } : {}),
        preset: sanitizedObj,
      };
    }

    const summarizeLargeNonPromptField = (key: string, value: unknown): { value: unknown; didTruncate: boolean } => {
      if (typeof value === "string" && value.length > 1000) {
        return { value: truncateText(value, 1000).text, didTruncate: true };
      }
      if (value && typeof value === "object") {
        const limit = key === "prompt_order" ? 20000 : 8000;
        const size = measureJsonChars(value);
        if (size > limit) {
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
        ...(allPrompts ? { promptCount: allPrompts.length } : {}),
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
      ...(allPrompts ? { promptCount: allPrompts.length } : {}),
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

    assertNoSensitiveFields(merged, "preset");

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
  }> {
    if (scope === "character") {
      if (!avatar) {
        throw new NoraRequestError("avatar is required when scope is 'character'.", "NORA_AVATAR_REQUIRED");
      }
      const safeAvatar = assertSafeRelativeSegment(avatar, "avatar");
      const character = await this.http.post("/api/characters/get", { avatar_url: safeAvatar });
      if (!isRecord(character)) {
        throw new NoraRequestError(`Character '${safeAvatar}' not found.`, "NORA_CHARACTER_NOT_FOUND");
      }
      const data = isRecord(character.data) ? character.data : {};
      const exts = isRecord(data.extensions) ? data.extensions : {};
      const scripts = Array.isArray(exts.regex_scripts) ? exts.regex_scripts.filter(isRecord).map((s) => ({ ...s })) : [];
      return { scripts, character };
    }

    const { settings } = await readStSettings(this.http);
    const extSettings = isRecord(settings.extension_settings) ? settings.extension_settings : {};
    const scripts = Array.isArray(extSettings.regex) ? extSettings.regex.filter(isRecord).map((s) => ({ ...s })) : [];
    return { scripts, settings };
  }

  private async writeRegexList(
    scope: "global" | "character",
    scripts: Record<string, unknown>[],
    context: { avatar?: string; settings?: Record<string, unknown> },
  ): Promise<void> {
    if (scope === "character") {
      const safeAvatar = assertSafeRelativeSegment(context.avatar || "", "avatar");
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
      return;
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
  }

  async upsertRegex(request: UpsertRegexRequest): Promise<Record<string, unknown>> {
    assertConfirmed(request.confirm);
    const scope = request.scope || "global";
    const { scripts, settings } = await this.readRegexList(scope, request.avatar);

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
    const preEditScripts = structuredClone(scripts);
    const preEditSnapshot = await capturePreEditSnapshot({
      stateRoot: resolveSnapshotStateRoot(this.config),
      domain: "regex",
      targetKey: scope === "character" ? `character__${request.avatar}` : "global",
      operation: "st.regex.upsert",
      state: { scope, ...(scope === "character" ? { avatar: request.avatar } : {}), scripts: preEditScripts },
    });

    if (created) scripts.push(script);
    else scripts[existingIdx] = script;

    await this.writeRegexList(scope, scripts, { avatar: request.avatar, settings });

    const verify = await this.readRegexList(scope, request.avatar);
    const verified = verify.scripts.find((s) => String(s.id || "") === id);
    if (!verified) {
      throw new NoraRequestError("Regex script failed readback verification.", "NORA_REGEX_VERIFY_FAILED");
    }

    let regexAllowed: boolean | undefined;
    if (scope === "character" && request.avatar) {
      const allowRes = await ensureCharacterRegexAllowed(this.http, request.avatar);
      regexAllowed = allowRes.allowed;
    }

    return {
      ok: true,
      saved: true,
      verified: true,
      reloadRequired: true,
      scope,
      ...(scope === "character" ? { avatar: request.avatar, regexAllowed } : {}),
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
    confirm?: boolean;
  }): Promise<Record<string, unknown>> {
    assertConfirmed(request.confirm);
    if (!request.id && !request.scriptName) {
      throw new NoraRequestError("Provide either id or scriptName to identify the regex script.", "NORA_REGEX_NOT_FOUND");
    }
    const scope = request.scope || "global";
    const { scripts, settings } = await this.readRegexList(scope, request.avatar);
    const idx = scripts.findIndex((s) =>
      (request.id && String(s.id || "") === request.id)
      || (request.scriptName && String(s.scriptName || "") === request.scriptName),
    );
    if (idx < 0) {
      throw new NoraRequestError("Target regex script was not found.", "NORA_REGEX_NOT_FOUND");
    }

    const preEditSnapshot = await capturePreEditSnapshot({
      stateRoot: resolveSnapshotStateRoot(this.config),
      domain: "regex",
      targetKey: scope === "character" ? `character__${request.avatar}` : "global",
      operation: "st.regex.set_enabled",
      state: { scope, ...(scope === "character" ? { avatar: request.avatar } : {}), scripts: structuredClone(scripts) },
    });

    const targetId = String(scripts[idx].id || "");
    const targetName = String(scripts[idx].scriptName || "");
    scripts[idx] = { ...scripts[idx], disabled: !request.enabled };
    await this.writeRegexList(scope, scripts, { avatar: request.avatar, settings });

    const verify = await this.readRegexList(scope, request.avatar);
    const verified = verify.scripts.find((s) =>
      (targetId && String(s.id || "") === targetId) || String(s.scriptName || "") === targetName,
    );
    if (!verified || Boolean(verified.disabled) !== !request.enabled) {
      throw new NoraRequestError("Regex toggle failed readback verification.", "NORA_REGEX_VERIFY_FAILED");
    }

    let regexAllowed: boolean | undefined;
    if (scope === "character" && request.avatar && request.enabled) {
      const allowRes = await ensureCharacterRegexAllowed(this.http, request.avatar);
      regexAllowed = allowRes.allowed;
    }

    return {
      ok: true,
      saved: true,
      verified: true,
      reloadRequired: true,
      scope,
      ...(scope === "character" ? { avatar: request.avatar, ...(regexAllowed !== undefined ? { regexAllowed } : {}) } : {}),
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
    confirm?: boolean;
  }): Promise<Record<string, unknown>> {
    assertConfirmed(request.confirm);
    if (!request.id && !request.scriptName) {
      throw new NoraRequestError("Provide either id or scriptName to delete the regex script.", "NORA_REGEX_NOT_FOUND");
    }
    const scope = request.scope || "global";
    const { scripts, settings } = await this.readRegexList(scope, request.avatar);
    const idx = scripts.findIndex((s) =>
      (request.id && String(s.id || "") === request.id)
      || (request.scriptName && String(s.scriptName || "") === request.scriptName),
    );
    if (idx < 0) {
      throw new NoraRequestError("Target regex script was not found.", "NORA_REGEX_NOT_FOUND");
    }

    const preEditSnapshot = await capturePreEditSnapshot({
      stateRoot: resolveSnapshotStateRoot(this.config),
      domain: "regex",
      targetKey: scope === "character" ? `character__${request.avatar}` : "global",
      operation: "st.regex.delete",
      state: { scope, ...(scope === "character" ? { avatar: request.avatar } : {}), scripts: structuredClone(scripts) },
    });

    const removed = scripts[idx];
    const nextScripts = scripts.filter((_, i) => i !== idx);
    await this.writeRegexList(scope, nextScripts, { avatar: request.avatar, settings });

    const verify = await this.readRegexList(scope, request.avatar);
    if (verify.scripts.length !== nextScripts.length) {
      throw new NoraRequestError("Regex deletion failed readback verification.", "NORA_REGEX_VERIFY_FAILED");
    }

    return {
      ok: true,
      saved: true,
      deleted: true,
      reloadRequired: true,
      scope,
      ...(scope === "character" ? { avatar: request.avatar } : {}),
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
}
