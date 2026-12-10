import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { NoraMcpConfig } from "../config.js";
import { NoraRequestError } from "../errors.js";
import { assertSafeRelativeSegment, resolveInsideRoot } from "./path-guard.js";
import {
  assertConfirmed,
  assertNoSensitiveFields,
  type HttpSubset,
  isRecord,
  readStSettings,
  saveStSettings,
  stripSensitiveFields,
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

type ConfigSubset = Pick<NoraMcpConfig, "userDataRoot">;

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
    frequency_penalty?: number;
    presence_penalty?: number;
    openai_max_tokens?: number;
    openai_max_context?: number;
    stream_openai?: boolean;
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

  async inspectPreset(request: { name: string; apiId?: PresetApiId }): Promise<Record<string, unknown>> {
    const apiId = request.apiId || "openai";
    const safeName = assertSafeRelativeSegment(request.name.trim(), "preset name");
    const folder = this.presetFolder(apiId);
    const filePath = await resolveInsideRoot(folder, `${safeName}.json`, { rejectSymlinkLeaf: true });
    const parsed = JSON.parse(await fs.readFile(filePath, "utf8"));
    if (!isRecord(parsed)) {
      throw new NoraRequestError("Preset file is not a valid JSON object.", "NORA_PRESET_INVALID");
    }
    const { sanitized, redactedKeys } = stripSensitiveFields(parsed);
    return {
      ok: true,
      readOnly: true,
      apiId,
      name: safeName,
      redactedKeys,
      preset: sanitized,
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
    try {
      const existingPath = await resolveInsideRoot(folder, `${safeName}.json`, { rejectSymlinkLeaf: true });
      const parsed = JSON.parse(await fs.readFile(existingPath, "utf8"));
      if (isRecord(parsed)) current = parsed;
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
    if (request.selectActive && apiId === "openai") {
      const { settings } = await readStSettings(this.http);
      const currentOai = isRecord(settings.oai_settings) ? settings.oai_settings : {};
      await saveStSettings(this.http, {
        ...settings,
        oai_settings: {
          ...currentOai,
          preset_settings_openai: safeName,
        },
      });
      const after = await readStSettings(this.http);
      const afterOai = isRecord(after.settings.oai_settings) ? after.settings.oai_settings : {};
      if (afterOai.preset_settings_openai !== safeName) {
        throw new NoraRequestError("Selecting saved preset failed readback verification.", "NORA_SETTINGS_VERIFY_FAILED");
      }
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
    };
  }

  async deletePreset(request: { name: string; apiId?: PresetApiId; confirm?: boolean }): Promise<Record<string, unknown>> {
    assertConfirmed(request.confirm);
    const apiId = request.apiId || "openai";
    const safeName = assertSafeRelativeSegment(request.name.trim(), "preset name");
    const folder = this.presetFolder(apiId);
    const filePath = await resolveInsideRoot(folder, `${safeName}.json`, { rejectSymlinkLeaf: true });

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
    if (created) scripts.push(script);
    else scripts[existingIdx] = script;

    await this.writeRegexList(scope, scripts, { avatar: request.avatar, settings });

    const verify = await this.readRegexList(scope, request.avatar);
    const verified = verify.scripts.find((s) => String(s.id || "") === id);
    if (!verified) {
      throw new NoraRequestError("Regex script failed readback verification.", "NORA_REGEX_VERIFY_FAILED");
    }

    return {
      ok: true,
      saved: true,
      verified: true,
      reloadRequired: true,
      scope,
      ...(scope === "character" ? { avatar: request.avatar } : {}),
      id,
      created,
      script: verified,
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

    return {
      ok: true,
      saved: true,
      verified: true,
      reloadRequired: true,
      scope,
      ...(scope === "character" ? { avatar: request.avatar } : {}),
      id: targetId,
      scriptName: targetName,
      enabled: !Boolean(verified.disabled),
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
    };
  }

  async upsertQuickReplySet(request: UpsertQuickReplySetRequest): Promise<Record<string, unknown>> {
    assertConfirmed(request.confirm);
    const safeName = assertSafeRelativeSegment(request.name.trim(), "quick reply set name");

    const qrList = request.qrList.map((item, idx) => ({
      id: item.id ?? idx + 1,
      icon: "",
      showLabel: false,
      label: item.label,
      title: item.title ?? "",
      message: item.message,
      contextList: [],
      preventAutoExecute: true,
      isHidden: Boolean(item.isHidden),
      executeOnStartup: Boolean(item.executeOnStartup),
      executeOnUser: Boolean(item.executeOnUser),
      executeOnAi: Boolean(item.executeOnAi),
      executeOnChatChange: Boolean(item.executeOnChatChange),
      executeOnGroupMemberDraft: Boolean(item.executeOnGroupMemberDraft),
      executeOnNewChat: Boolean(item.executeOnNewChat),
      automationId: item.automationId ?? "",
    }));

    const payload = {
      version: 2,
      name: safeName,
      disableSend: Boolean(request.disableSend),
      placeBeforeInput: Boolean(request.placeBeforeInput),
      injectInput: Boolean(request.injectInput),
      color: request.color ?? "rgba(0, 0, 0, 0)",
      onlyBorderColor: false,
      qrList,
    };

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
    };
  }

  async deleteQuickReplySet(request: { name: string; confirm?: boolean }): Promise<Record<string, unknown>> {
    assertConfirmed(request.confirm);
    const safeName = assertSafeRelativeSegment(request.name.trim(), "quick reply set name");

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
    };
  }
}
