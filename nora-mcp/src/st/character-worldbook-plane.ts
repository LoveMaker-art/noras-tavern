import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { NoraMcpConfig } from "../config.js";
import { NoraRequestError } from "../errors.js";
import { assertNotCredentialPath, assertSafeRelativeSegment, buildAllowedImportRoots, resolveInsideAllowedRoots, resolveInsideRoot } from "./path-guard.js";
import { extractVisibleText, runWithConcurrency } from "./bounded-fold.js";
import { seedInitialCharacterChatIfEmpty } from "./card-authoring.js";
import {
  asStringArray,
  assertConfirmed,
  assertHeavyFrontendRegexMutationAllowed,
  assertNoSensitiveFields,
  atomicWriteExportFile,
  atomicWriteTextFile,
  type BatchCardRuntimeTarget,
  capturePreEditSnapshot,
  classifyCardProfile,
  deepMergePlainObjects,
  ensureCardRuntimeAllowed,
  ensureCardsRuntimeAllowedBatch,
  extractTavernHelperScripts,
  fetchCharacterCard,
  type HttpSubset,
  inspectCardRuntimeReadiness,
  isHeavyFrontendRegexScript,
  isRecord,
  normalizeWorldbookCharacterFilter,
  readStSettings,
  resolveCharacterAvatar,
  resolvePreservedChatBookmark,
  resolveSnapshotStateRoot,
  saveStSettings,
  stripSensitiveFields,
  type WorldbookCharacterFilterInput,
} from "./st-helpers.js";

const MAX_WORLDBOOK_IMPORT_BYTES = 10 * 1024 * 1024;
const MAX_AVATAR_BYTES = 12 * 1024 * 1024;
const ALLOWED_AVATAR_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif"]);
const VALID_TAG_FOLDER_TYPES = new Set(["NONE", "OPEN", "CLOSED"]);

const WORLD_INFO_ENGINE_DEFAULTS: Readonly<Record<string, number | boolean>> = Object.freeze({
  world_info_depth: 2,
  world_info_budget: 25,
  world_info_budget_cap: 0,
  world_info_recursive: false,
  world_info_max_recursion_steps: 0,
  world_info_min_activations: 0,
  world_info_min_activations_depth_max: 0,
  world_info_case_sensitive: false,
  world_info_match_whole_words: true,
  world_info_include_names: true,
  world_info_overflow_alert: false,
  world_info_use_group_scoring: false,
  world_info_character_strategy: 1,
});

function hasValidImageMagic(buffer: Buffer): boolean {
  if (buffer.length < 12) return false;
  // PNG
  if (
    buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47
    && buffer[4] === 0x0d && buffer[5] === 0x0a && buffer[6] === 0x1a && buffer[7] === 0x0a
  ) {
    return true;
  }
  // JPEG
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return true;
  }
  // GIF87a / GIF89a
  if (buffer[0] === 0x47 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x38) {
    return true;
  }
  // WebP: RIFF....WEBP
  if (
    buffer[0] === 0x52 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x46
    && buffer[8] === 0x57 && buffer[9] === 0x45 && buffer[10] === 0x42 && buffer[11] === 0x50
  ) {
    return true;
  }
  return false;
}

function ensureJsonlFileName(raw: string, label: string): string {
  const safe = assertSafeRelativeSegment(raw.trim(), label);
  return safe.toLowerCase().endsWith(".jsonl") ? safe : `${safe}.jsonl`;
}

function normalizeCharLoreList(raw: unknown): Array<{ name: string; extraBooks: string[] }> {
  if (!Array.isArray(raw)) return [];
  const out: Array<{ name: string; extraBooks: string[] }> = [];
  for (const item of raw) {
    if (!isRecord(item) || typeof item.name !== "string" || !item.name.trim()) continue;
    const extraBooks = [...new Set(asStringArray(item.extraBooks).map((b) => b.trim()).filter(Boolean))];
    out.push({ name: item.name.trim(), extraBooks });
  }
  return out;
}

function extractWorldInfoEngineSettings(wiSettings: Record<string, unknown>, topSettings: Record<string, unknown>): Record<string, number | boolean> {
  const out: Record<string, number | boolean> = {};
  for (const [key, fallback] of Object.entries(WORLD_INFO_ENGINE_DEFAULTS)) {
    const raw = wiSettings[key] !== undefined ? wiSettings[key] : topSettings[key];
    if (typeof fallback === "boolean") {
      out[key] = raw === undefined ? fallback : Boolean(raw);
    } else {
      const num = typeof raw === "number" && Number.isFinite(raw) ? raw : Number(raw);
      out[key] = raw !== undefined && Number.isFinite(num) ? num : fallback;
    }
  }
  const rawInsertion = wiSettings.world_info_insertion_strategy ?? topSettings.world_info_insertion_strategy;
  out.world_info_insertion_strategy = typeof rawInsertion === "number" && Number.isFinite(rawInsertion)
    ? rawInsertion
    : (out.world_info_character_strategy as number);
  return out;
}

type ConfigSubset = Pick<NoraMcpConfig, "stateRoot" | "userDataRoot" | "uploadRoot">
  & Partial<Pick<NoraMcpConfig, "inboundMediaRoots" | "hermesHome">>;

export interface CharacterUpdateRequest {
  avatar: string;
  name?: string;
  description?: string;
  personality?: string;
  scenario?: string;
  firstMes?: string;
  mesExample?: string;
  creatorNotes?: string;
  systemPrompt?: string;
  postHistoryInstructions?: string;
  alternateGreetings?: string[];
  tags?: string[];
  worldbook?: string;
  depthPrompt?: {
    prompt: string;
    depth?: number;
    role?: "system" | "user" | "assistant";
  };
  extensions?: Record<string, unknown>;
  characterScriptPatch?: Array<{
    id?: string;
    name?: string;
    enabled: boolean;
  }>;
  characterRegexPatch?: Array<{
    id?: string;
    scriptName?: string;
    disabled: boolean;
  }>;
  allowDisableHeavyFrontend?: boolean;
  confirm?: boolean;
}

export interface WorldbookEntryInput {
  uid?: number;
  key?: string[];
  keysecondary?: string[];
  content?: string;
  comment?: string;
  constant?: boolean;
  selective?: boolean;
  selectiveLogic?: number;
  order?: number;
  position?: number;
  depth?: number;
  role?: number;
  disable?: boolean;
  preventRecursion?: boolean;
  excludeRecursion?: boolean;
  sticky?: number;
  cooldown?: number;
  delay?: number;
  probability?: number;
  useProbability?: boolean;
  characterFilter?: WorldbookCharacterFilterInput;
}

function defaultWorldbookEntry(uid: number): Record<string, unknown> {
  return {
    uid,
    key: [],
    keysecondary: [],
    comment: "",
    content: "",
    constant: false,
    vectorized: false,
    selective: true,
    selectiveLogic: 0,
    addMemo: true,
    order: 100,
    position: 0,
    disable: false,
    excludeRecursion: false,
    preventRecursion: false,
    delayUntilRecursion: false,
    probability: 100,
    useProbability: true,
    depth: 4,
    group: "",
    groupOverride: false,
    groupWeight: 100,
    scanDepth: null,
    caseSensitive: null,
    matchWholeWords: null,
    useGroupScoring: null,
    automationId: "",
    role: 0,
    sticky: 0,
    cooldown: 0,
    delay: 0,
    displayIndex: uid,
  };
}

function mergeWorldbookEntryFields(
  base: Record<string, unknown>,
  input: WorldbookEntryInput,
  uid: number,
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...base, uid };
  if (input.key !== undefined) next.key = input.key;
  if (input.keysecondary !== undefined) next.keysecondary = input.keysecondary;
  if (input.content !== undefined) next.content = input.content;
  if (input.comment !== undefined) next.comment = input.comment;
  if (input.constant !== undefined) next.constant = input.constant;
  if (input.selective !== undefined) next.selective = input.selective;
  if (input.selectiveLogic !== undefined) next.selectiveLogic = input.selectiveLogic;
  if (input.order !== undefined) next.order = input.order;
  if (input.position !== undefined) next.position = input.position;
  if (input.depth !== undefined) next.depth = input.depth;
  if (input.role !== undefined) next.role = input.role;
  if (input.disable !== undefined) next.disable = input.disable;
  if (input.preventRecursion !== undefined) next.preventRecursion = input.preventRecursion;
  if (input.excludeRecursion !== undefined) next.excludeRecursion = input.excludeRecursion;
  if (input.sticky !== undefined) next.sticky = input.sticky;
  if (input.cooldown !== undefined) next.cooldown = input.cooldown;
  if (input.delay !== undefined) next.delay = input.delay;
  if (input.probability !== undefined) next.probability = input.probability;
  if (input.useProbability !== undefined) next.useProbability = input.useProbability;
  if (input.characterFilter !== undefined) {
    next.characterFilter = normalizeWorldbookCharacterFilter(input.characterFilter);
  }
  return next;
}

function normalizeEntriesObject(input: unknown): Record<string, Record<string, unknown>> {
  const result: Record<string, Record<string, unknown>> = {};
  if (Array.isArray(input)) {
    input.forEach((item, index) => {
      if (!isRecord(item)) return;
      const uid = typeof item.uid === "number" && Number.isInteger(item.uid) && item.uid >= 0 ? item.uid : index;
      const normalized: Record<string, unknown> = { ...defaultWorldbookEntry(uid), ...item, uid };
      if (item.characterFilter !== undefined) {
        normalized.characterFilter = normalizeWorldbookCharacterFilter(item.characterFilter);
      }
      result[String(uid)] = normalized;
    });
    return result;
  }
  if (isRecord(input)) {
    for (const [rawKey, item] of Object.entries(input)) {
      if (!isRecord(item)) continue;
      const numeric = Number(rawKey);
      const uid = typeof item.uid === "number" && Number.isInteger(item.uid) && item.uid >= 0
        ? item.uid
        : (Number.isInteger(numeric) && numeric >= 0 ? numeric : Object.keys(result).length);
      const normalized: Record<string, unknown> = { ...defaultWorldbookEntry(uid), ...item, uid };
      if (item.characterFilter !== undefined) {
        normalized.characterFilter = normalizeWorldbookCharacterFilter(item.characterFilter);
      }
      result[String(uid)] = normalized;
    }
  }
  return result;
}

export class StCharacterWorldbookPlane {
  constructor(
    private readonly config: ConfigSubset,
    private readonly http: HttpSubset,
  ) {}

  private async listWorldbookNames(): Promise<string[]> {
    const response = await this.http.post("/api/worldinfo/list", {});
    if (!Array.isArray(response)) {
      throw new NoraRequestError("Worldbook list endpoint returned an invalid response.", "NORA_INVALID_RESPONSE");
    }
    return response
      .filter(isRecord)
      .map((item) => String(item.file_id || item.name || "").trim())
      .filter(Boolean);
  }

  async updateCharacter(request: CharacterUpdateRequest): Promise<Record<string, unknown>> {
    assertConfirmed(request.confirm);
    const { avatar, card: existing } = await fetchCharacterCard(this.http, request.avatar);

    const topPatch: Record<string, unknown> = {};
    const dataPatch: Record<string, unknown> = {};
    const extPatch: Record<string, unknown> = {};
    const updatedFields: string[] = [];

    const setField = (apiKey: string, value: unknown, fieldLabel: string, topLevel = true) => {
      if (value === undefined) return;
      if (topLevel) topPatch[apiKey] = value;
      dataPatch[apiKey] = value;
      updatedFields.push(fieldLabel);
    };

    setField("name", request.name, "name", true);
    setField("description", request.description, "description", true);
    setField("personality", request.personality, "personality", true);
    setField("scenario", request.scenario, "scenario", true);
    setField("first_mes", request.firstMes, "firstMes", true);
    setField("mes_example", request.mesExample, "mesExample", true);
    if (request.creatorNotes !== undefined) {
      topPatch.creatorcomment = request.creatorNotes;
      topPatch.creator_notes = request.creatorNotes;
      dataPatch.creator_notes = request.creatorNotes;
      updatedFields.push("creatorNotes");
    }
    setField("system_prompt", request.systemPrompt, "systemPrompt", false);
    setField("post_history_instructions", request.postHistoryInstructions, "postHistoryInstructions", false);
    setField("alternate_greetings", request.alternateGreetings, "alternateGreetings", false);
    setField("tags", request.tags, "tags", true);

    if (request.worldbook !== undefined) {
      const safeBook = request.worldbook === "" ? "" : assertSafeRelativeSegment(request.worldbook.trim(), "worldbook");
      extPatch.world = safeBook;
      updatedFields.push("worldbook");
    }

    if (request.depthPrompt !== undefined) {
      extPatch.depth_prompt = {
        prompt: request.depthPrompt.prompt,
        depth: request.depthPrompt.depth ?? 4,
        role: request.depthPrompt.role ?? "system",
      };
      updatedFields.push("depthPrompt");
    }

    const existingData = isRecord(existing.data) ? existing.data : {};
    const existingExts = isRecord(existingData.extensions) ? existingData.extensions : {};

    if (request.extensions !== undefined) {
      assertNoSensitiveFields(request.extensions, "extensions");
      for (const [extKey, extVal] of Object.entries(request.extensions)) {
        const baseVal = extPatch[extKey] !== undefined ? extPatch[extKey] : existingExts[extKey];
        extPatch[extKey] = isRecord(extVal) && isRecord(baseVal)
          ? deepMergePlainObjects(baseVal, extVal)
          : extVal;
      }
      updatedFields.push("extensions");
    }

    const characterScriptChanges: Array<{
      id: string;
      name: string;
      beforeEnabled: boolean;
      afterEnabled: boolean;
    }> = [];
    if (Array.isArray(request.characterScriptPatch) && request.characterScriptPatch.length > 0) {
      for (const patch of request.characterScriptPatch) {
        if ((!patch.id || !patch.id.trim()) && (!patch.name || !patch.name.trim())) {
          throw new NoraRequestError(
            "Each characterScriptPatch entry must provide 'id' or 'name'.",
            "NORA_INVALID_ARGUMENT",
          );
        }
      }

      const workingExts: Record<string, unknown> = structuredClone({
        ...existingExts,
        ...extPatch,
      });
      const availableScripts = extractTavernHelperScripts(workingExts);

      const applyScriptPatchToNodeList = (
        nodes: unknown,
        patch: { id?: string; name?: string; enabled: boolean },
        exactOnly: boolean,
        depth = 0,
      ): number => {
        if (!Array.isArray(nodes) || depth > 16) return 0;
        let hitCount = 0;
        const wantId = patch.id ? patch.id.trim() : "";
        const wantName = patch.name ? patch.name.trim() : "";
        const wantIdLower = wantId.toLowerCase();
        const wantNameLower = wantName.toLowerCase();

        for (const item of nodes) {
          if (!isRecord(item)) continue;
          if (item.type === "folder") {
            hitCount += applyScriptPatchToNodeList(item.scripts, patch, exactOnly, depth + 1);
            hitCount += applyScriptPatchToNodeList(item.value, patch, exactOnly, depth + 1);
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

          const idMatches = !wantId || (exactOnly
            ? ids.includes(wantId)
            : ids.some((v) => v.toLowerCase() === wantIdLower));
          const nameMatches = !wantName || (exactOnly
            ? names.includes(wantName)
            : names.some((v) => v.toLowerCase() === wantNameLower));

          if (idMatches && nameMatches) {
            const beforeEnabled = scriptObj.disabled === true
              ? false
              : (scriptObj.enabled !== undefined
                ? scriptObj.enabled !== false
                : item.enabled !== false);
            scriptObj.enabled = patch.enabled;
            if (Object.prototype.hasOwnProperty.call(scriptObj, "disabled")) {
              scriptObj.disabled = !patch.enabled;
            }
            if (isWrapped) {
              if (Object.prototype.hasOwnProperty.call(item, "enabled")) {
                item.enabled = patch.enabled;
              }
              if (Object.prototype.hasOwnProperty.call(item, "disabled")) {
                item.disabled = !patch.enabled;
              }
            }
            characterScriptChanges.push({
              id: ids[0] || names[0] || "script",
              name: names[0] || ids[0] || "script",
              beforeEnabled,
              afterEnabled: patch.enabled,
            });
            hitCount += 1;
          }
        }
        return hitCount;
      };

      const applyPatchToWorkingExts = (
        patch: { id?: string; name?: string; enabled: boolean },
        exactOnly: boolean,
      ): number => {
        let hits = 0;
        if (Object.prototype.hasOwnProperty.call(workingExts, "tavern_helper")) {
          const helper = workingExts.tavern_helper;
          if (isRecord(helper) && Array.isArray(helper.scripts)) {
            hits += applyScriptPatchToNodeList(helper.scripts, patch, exactOnly);
          } else if (Array.isArray(helper)) {
            for (const entry of helper) {
              if (Array.isArray(entry) && entry.length >= 2 && entry[0] === "scripts" && Array.isArray(entry[1])) {
                hits += applyScriptPatchToNodeList(entry[1], patch, exactOnly);
              }
            }
          }
        }
        if (hits === 0 && Array.isArray(workingExts.TavernHelper_scripts)) {
          hits += applyScriptPatchToNodeList(workingExts.TavernHelper_scripts, patch, exactOnly);
        }
        return hits;
      };

      const missingPatches: Array<{ id?: string; name?: string }> = [];
      for (const patch of request.characterScriptPatch) {
        let hits = applyPatchToWorkingExts(patch, true);
        if (hits === 0) {
          hits = applyPatchToWorkingExts(patch, false);
        }
        if (hits === 0) {
          missingPatches.push({
            ...(patch.id ? { id: patch.id } : {}),
            ...(patch.name ? { name: patch.name } : {}),
          });
        }
      }

      if (missingPatches.length > 0) {
        throw new NoraRequestError(
          `Character tavern_helper script not found on '${avatar}'.`,
          "NORA_CHARACTER_SCRIPT_NOT_FOUND",
          null,
          "rejected",
          {
            avatar,
            missing: missingPatches,
            availableScripts: availableScripts.map((s) => ({
              id: s.id,
              name: s.name,
              enabled: s.enabled,
            })),
          },
        );
      }

      if (Object.prototype.hasOwnProperty.call(workingExts, "tavern_helper")) {
        extPatch.tavern_helper = workingExts.tavern_helper;
      } else if (Object.prototype.hasOwnProperty.call(workingExts, "TavernHelper_scripts")) {
        extPatch.TavernHelper_scripts = workingExts.TavernHelper_scripts;
      }
      updatedFields.push("characterScriptPatch");
    }

    const characterRegexChanges: Array<{
      id: string;
      scriptName: string;
      beforeDisabled: boolean;
      afterDisabled: boolean;
      isHeavyFrontend: boolean;
    }> = [];
    if (Array.isArray(request.characterRegexPatch) && request.characterRegexPatch.length > 0) {
      for (const patch of request.characterRegexPatch) {
        if ((!patch.id || !patch.id.trim()) && (!patch.scriptName || !patch.scriptName.trim())) {
          throw new NoraRequestError(
            "Each characterRegexPatch entry must provide 'id' or 'scriptName'.",
            "NORA_INVALID_ARGUMENT",
          );
        }
      }
      const baseRegexRaw = Object.prototype.hasOwnProperty.call(extPatch, "regex_scripts")
        ? extPatch.regex_scripts
        : existingExts.regex_scripts;
      const workingRegex = Array.isArray(baseRegexRaw)
        ? structuredClone(baseRegexRaw).filter(isRecord)
        : [];

      const missingRegex: Array<{ id?: string; scriptName?: string }> = [];
      for (const patch of request.characterRegexPatch) {
        const wantId = patch.id ? patch.id.trim() : "";
        const wantName = patch.scriptName ? patch.scriptName.trim() : "";
        const wantIdLower = wantId.toLowerCase();
        const wantNameLower = wantName.toLowerCase();

        const findMatches = (exactOnly: boolean) => workingRegex.filter((rx) => {
          const rxId = typeof rx.id === "string" ? rx.id.trim() : "";
          const rxName = typeof rx.scriptName === "string" ? rx.scriptName.trim() : "";
          const idOk = !wantId || (exactOnly ? rxId === wantId : rxId.toLowerCase() === wantIdLower);
          const nameOk = !wantName || (exactOnly ? rxName === wantName : rxName.toLowerCase() === wantNameLower);
          return idOk && nameOk;
        });

        let matched = findMatches(true);
        if (matched.length === 0) {
          matched = findMatches(false);
        }
        if (matched.length === 0) {
          missingRegex.push({
            ...(patch.id ? { id: patch.id } : {}),
            ...(patch.scriptName ? { scriptName: patch.scriptName } : {}),
          });
          continue;
        }
        for (const rx of matched) {
          const beforeDisabled = rx.disabled === true;
          rx.disabled = patch.disabled;
          characterRegexChanges.push({
            id: typeof rx.id === "string" && rx.id.trim() ? rx.id.trim() : "",
            scriptName: typeof rx.scriptName === "string" && rx.scriptName.trim() ? rx.scriptName.trim() : String(rx.id || ""),
            beforeDisabled,
            afterDisabled: patch.disabled,
            isHeavyFrontend: isHeavyFrontendRegexScript(rx),
          });
        }
      }

      if (missingRegex.length > 0) {
        throw new NoraRequestError(
          `Character regex_scripts entry not found on '${avatar}'.`,
          "NORA_CHARACTER_REGEX_NOT_FOUND",
          null,
          "rejected",
          {
            avatar,
            missing: missingRegex,
            availableRegex: workingRegex.map((r, i) => ({
              id: typeof r.id === "string" ? r.id : `regex-${i}`,
              scriptName: typeof r.scriptName === "string" ? r.scriptName : "",
              disabled: r.disabled === true,
              isHeavyFrontend: isHeavyFrontendRegexScript(r),
            })),
          },
        );
      }

      extPatch.regex_scripts = workingRegex;
      updatedFields.push("characterRegexPatch");
    }

    if (updatedFields.length === 0) {
      throw new NoraRequestError("At least one character field must be provided for update.", "NORA_CHARACTER_UPDATE_EMPTY");
    }

    if (Object.keys(extPatch).length > 0) {
      dataPatch.extensions = extPatch;
    }

    // Single-point write gate: block destructive mutations to enabled heavy-frontend regex_scripts BEFORE snapshot & write
    if (Object.prototype.hasOwnProperty.call(extPatch, "regex_scripts")) {
      const beforeScripts = Array.isArray(existingExts.regex_scripts) ? existingExts.regex_scripts.filter(isRecord) : [];
      const afterScripts = Array.isArray(extPatch.regex_scripts) ? extPatch.regex_scripts.filter(isRecord) : [];
      if (
        request.allowDisableHeavyFrontend !== true
        && beforeScripts.some((script) => isHeavyFrontendRegexScript(script) && script.disabled !== true)
      ) {
        const runtimeReadiness = await inspectCardRuntimeReadiness(this.http, avatar, existing);
        assertHeavyFrontendRegexMutationAllowed({
          beforeScripts,
          afterScripts,
          allowDisableHeavyFrontend: request.allowDisableHeavyFrontend,
          runtimeReadiness,
        });
      }
    }

    // Preserve or auto-heal active `chat` bookmark so merge-attributes never drops the player's chat pointer
    const preservedChat = await resolvePreservedChatBookmark(this.config.userDataRoot, avatar, existing.chat);
    if (preservedChat) {
      topPatch.chat = preservedChat;
    }

    const preEditSnapshot = await capturePreEditSnapshot({
      stateRoot: resolveSnapshotStateRoot(this.config),
      domain: "character",
      targetKey: avatar,
      operation: "st.character.update",
      state: existing,
    });

    await this.http.post(
      "/api/characters/merge-attributes",
      {
        avatar,
        ...topPatch,
        data: dataPatch,
      },
      { acceptTextOk: true },
    );

    const after = await this.http.post("/api/characters/get", { avatar_url: avatar });
    if (!isRecord(after)) {
      throw new NoraRequestError("Character readback failed after update.", "NORA_CHARACTER_VERIFY_FAILED");
    }
    const afterData = isRecord(after.data) ? after.data : {};
    const afterExts = isRecord(afterData.extensions) ? afterData.extensions : {};
    if (request.description !== undefined && after.description !== request.description && afterData.description !== request.description) {
      throw new NoraRequestError("Character description failed readback verification.", "NORA_CHARACTER_VERIFY_FAILED");
    }
    if (request.firstMes !== undefined && after.first_mes !== request.firstMes && afterData.first_mes !== request.firstMes) {
      throw new NoraRequestError("Character firstMes failed readback verification.", "NORA_CHARACTER_VERIFY_FAILED");
    }
    if (request.name !== undefined && after.name !== request.name && afterData.name !== request.name) {
      throw new NoraRequestError("Character name failed readback verification.", "NORA_CHARACTER_VERIFY_FAILED");
    }
    if (request.creatorNotes !== undefined && after.creatorcomment !== request.creatorNotes && afterData.creator_notes !== request.creatorNotes) {
      throw new NoraRequestError("Character creatorNotes failed readback verification.", "NORA_CHARACTER_VERIFY_FAILED");
    }
    if (request.depthPrompt !== undefined) {
      const afterDp = isRecord(afterExts.depth_prompt) ? afterExts.depth_prompt : {};
      if (afterDp.prompt !== request.depthPrompt.prompt) {
        throw new NoraRequestError("Character depthPrompt failed readback verification.", "NORA_CHARACTER_VERIFY_FAILED");
      }
    }
    if (preservedChat && after.chat !== preservedChat) {
      throw new NoraRequestError("Character chat bookmark failed readback verification.", "NORA_CHARACTER_VERIFY_FAILED");
    }
    if (characterScriptChanges.length > 0) {
      const afterScripts = extractTavernHelperScripts(afterExts);
      for (const change of characterScriptChanges) {
        const found = afterScripts.find((s) => s.id === change.id || s.name === change.name);
        if (!found || found.enabled !== change.afterEnabled) {
          throw new NoraRequestError("Character tavern_helper script patch failed readback verification.", "NORA_CHARACTER_VERIFY_FAILED");
        }
      }
    }
    if (characterRegexChanges.length > 0) {
      const afterRegex = Array.isArray(afterExts.regex_scripts) ? afterExts.regex_scripts.filter(isRecord) : [];
      for (const change of characterRegexChanges) {
        const found = afterRegex.find((r) => (
          (change.id && r.id === change.id) || (change.scriptName && r.scriptName === change.scriptName)
        ));
        if (!found || (found.disabled === true) !== change.afterDisabled) {
          throw new NoraRequestError("Character regex_scripts patch failed readback verification.", "NORA_CHARACTER_VERIFY_FAILED");
        }
      }
    }

    return {
      ok: true,
      saved: true,
      verified: true,
      reloadRequired: true,
      avatar,
      characterName: typeof after.name === "string" ? after.name : avatar,
      updatedFields,
      preservedChat,
      ...(characterScriptChanges.length > 0 ? { characterScriptChanges } : {}),
      ...(characterRegexChanges.length > 0 ? { characterRegexChanges } : {}),
      preEditSnapshot,
    };
  }

  async deleteCharacter(request: { avatar: string; deleteChats?: boolean; confirm?: boolean }): Promise<Record<string, unknown>> {
    assertConfirmed(request.confirm);
    const deleteChats = request.deleteChats === true;
    const { avatar, card: existing } = await fetchCharacterCard(this.http, request.avatar);

    const preEditSnapshot = await capturePreEditSnapshot({
      stateRoot: resolveSnapshotStateRoot(this.config),
      domain: "character",
      targetKey: avatar,
      operation: "st.character.delete",
      state: existing,
    });

    await this.http.post(
      "/api/characters/delete",
      {
        avatar_url: avatar,
        delete_chats: deleteChats,
      },
      { acceptTextOk: true },
    );

    const all = await this.http.post("/api/characters/all", {});
    if (Array.isArray(all) && all.some((item) => isRecord(item) && item.avatar === avatar)) {
      throw new NoraRequestError(`Character '${avatar}' is still present after deletion.`, "NORA_CHARACTER_VERIFY_FAILED");
    }

    return {
      ok: true,
      saved: true,
      deleted: true,
      deleteChats,
      reloadRequired: true,
      avatar,
      preEditSnapshot,
    };
  }

  async exportCharacter(request: {
    avatar: string;
    format?: "json" | "png";
    fileName?: string;
    confirm?: boolean;
  }): Promise<Record<string, unknown>> {
    assertConfirmed(request.confirm);
    const avatar = await resolveCharacterAvatar(this.http, request.avatar);
    const format = request.format || "json";

    const baseName = path.parse(avatar).name;
    const requestedName = request.fileName
      ? assertSafeRelativeSegment(request.fileName.trim(), "fileName")
      : `${baseName}-${Date.now()}.${format}`;
    const finalName = requestedName.toLowerCase().endsWith(`.${format}`) ? requestedName : `${requestedName}.${format}`;

    const bytes = await this.http.download("/api/characters/export", {
      format,
      avatar_url: avatar,
    });
    const exportBaseRoot = this.config.uploadRoot || resolveSnapshotStateRoot(this.config);
    const written = await atomicWriteExportFile(exportBaseRoot, finalName, bytes);

    return {
      ok: true,
      saved: true,
      reloadRequired: false,
      avatar,
      format,
      exportPath: written.exportPath,
      bytes: written.bytes,
      sha256: written.sha256,
    };
  }

  async createWorldbook(request: {
    name?: string;
    book?: string;
    entries?: WorldbookEntryInput[] | Record<string, WorldbookEntryInput>;
    importFilePath?: string;
    overwrite?: boolean;
    confirm?: boolean;
  }): Promise<Record<string, unknown>> {
    assertConfirmed(request.confirm);
    const trimmedName = typeof request.name === "string" ? request.name.trim() : undefined;
    const trimmedBook = typeof request.book === "string" ? request.book.trim() : undefined;
    if (trimmedName !== undefined && trimmedBook !== undefined && trimmedName !== trimmedBook) {
      throw new NoraRequestError("Worldbook 'name' and 'book' parameters must match when both are provided.", "NORA_WORLDBOOK_INVALID");
    }
    const effectiveName = (request.name ?? request.book ?? "").trim();
    if (!effectiveName) {
      throw new NoraRequestError("Worldbook 'name' or 'book' must be a non-empty string.", "NORA_WORLDBOOK_INVALID");
    }
    const safeName = assertSafeRelativeSegment(effectiveName, "worldbook name");

    const existingNames = await this.listWorldbookNames();
    if (!request.overwrite && existingNames.some((item) => item.toLowerCase() === safeName.toLowerCase())) {
      throw new NoraRequestError(`Worldbook '${safeName}' already exists.`, "NORA_WORLDBOOK_EXISTS");
    }

    let entries: Record<string, Record<string, unknown>> = {};
    if (request.importFilePath) {
      assertNotCredentialPath(request.importFilePath);
      const resolved = await resolveInsideAllowedRoots(buildAllowedImportRoots(this.config), request.importFilePath, {
        rejectSymlinkLeaf: true,
        code: "NORA_IMPORT_PATH_DENIED",
      });
      if (path.extname(resolved).toLowerCase() !== ".json") {
        throw new NoraRequestError("Worldbook import file must be a .json file.", "NORA_WORLDBOOK_INVALID");
      }
      const stat = await fs.stat(resolved);
      if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_WORLDBOOK_IMPORT_BYTES) {
        throw new NoraRequestError("Worldbook import file must be a regular file up to 10 MiB.", "NORA_WORLDBOOK_INVALID");
      }
      const parsed = JSON.parse(await fs.readFile(resolved, "utf8"));
      if (!isRecord(parsed) || !("entries" in parsed)) {
        throw new NoraRequestError("Worldbook JSON must be an object containing 'entries'.", "NORA_WORLDBOOK_INVALID");
      }
      entries = normalizeEntriesObject(parsed.entries);
    } else if (request.entries !== undefined) {
      entries = normalizeEntriesObject(request.entries);
    }

    await this.http.post("/api/worldinfo/edit", {
      name: safeName,
      data: { entries },
    });

    const after = await this.http.post("/api/worldinfo/get", { name: safeName });
    if (!isRecord(after) || !isRecord(after.entries)) {
      throw new NoraRequestError("Worldbook readback failed after creation.", "NORA_WORLDBOOK_VERIFY_FAILED");
    }

    return {
      ok: true,
      saved: true,
      verified: true,
      reloadRequired: true,
      book: safeName,
      entryCount: Object.keys(after.entries).length,
    };
  }

  async upsertWorldbookEntry(request: WorldbookEntryInput & { book: string; confirm?: boolean }): Promise<Record<string, unknown>> {
    assertConfirmed(request.confirm);
    const safeBook = assertSafeRelativeSegment(request.book.trim(), "book");

    const existingNames = await this.listWorldbookNames();
    if (!existingNames.some((item) => item === safeBook)) {
      throw new NoraRequestError(`Worldbook '${safeBook}' not found.`, "NORA_WORLDBOOK_NOT_FOUND");
    }

    const current = await this.http.post("/api/worldinfo/get", { name: safeBook });
    if (!isRecord(current)) {
      throw new NoraRequestError(`Worldbook '${safeBook}' could not be read.`, "NORA_WORLDBOOK_NOT_FOUND");
    }
    const entries = isRecord(current.entries) ? { ...current.entries } : {};

    let uid: number;
    let created = false;
    if (request.uid !== undefined) {
      uid = request.uid;
      created = !Object.prototype.hasOwnProperty.call(entries, String(uid));
    } else {
      const existingUids = Object.keys(entries)
        .map((k) => Number(k))
        .filter((n) => Number.isInteger(n) && n >= 0);
      uid = existingUids.length > 0 ? Math.max(...existingUids) + 1 : 0;
      created = true;
    }

    const existingEntry = isRecord(entries[String(uid)]) ? entries[String(uid)] as Record<string, unknown> : defaultWorldbookEntry(uid);
    const mergedEntry = mergeWorldbookEntryFields(existingEntry, request, uid);

    const preEditSnapshot = await capturePreEditSnapshot({
      stateRoot: resolveSnapshotStateRoot(this.config),
      domain: "worldbook",
      targetKey: safeBook,
      operation: "st.worldbook.upsert_entry",
      state: current,
    });

    entries[String(uid)] = mergedEntry;

    await this.http.post("/api/worldinfo/edit", {
      name: safeBook,
      data: { ...current, entries },
    });

    const after = await this.http.post("/api/worldinfo/get", { name: safeBook });
    if (!isRecord(after) || !isRecord(after.entries) || !isRecord(after.entries[String(uid)])) {
      throw new NoraRequestError("Worldbook entry failed readback verification.", "NORA_WORLDBOOK_VERIFY_FAILED");
    }

    return {
      ok: true,
      saved: true,
      verified: true,
      reloadRequired: true,
      book: safeBook,
      uid,
      created,
      entry: after.entries[String(uid)],
      preEditSnapshot,
    };
  }

  async deleteWorldbookEntry(request: { book: string; uid: number; confirm?: boolean }): Promise<Record<string, unknown>> {
    assertConfirmed(request.confirm);
    const safeBook = assertSafeRelativeSegment(request.book.trim(), "book");

    const current = await this.http.post("/api/worldinfo/get", { name: safeBook });
    if (!isRecord(current) || !isRecord(current.entries)) {
      throw new NoraRequestError(`Worldbook '${safeBook}' not found.`, "NORA_WORLDBOOK_NOT_FOUND");
    }
    const key = String(request.uid);
    if (!Object.prototype.hasOwnProperty.call(current.entries, key)) {
      throw new NoraRequestError(`Worldbook entry uid=${request.uid} not found in '${safeBook}'.`, "NORA_WORLDBOOK_ENTRY_NOT_FOUND");
    }

    const preEditSnapshot = await capturePreEditSnapshot({
      stateRoot: resolveSnapshotStateRoot(this.config),
      domain: "worldbook",
      targetKey: safeBook,
      operation: "st.worldbook.delete_entry",
      state: current,
    });

    const nextEntries = { ...current.entries };
    delete nextEntries[key];

    await this.http.post("/api/worldinfo/edit", {
      name: safeBook,
      data: { ...current, entries: nextEntries },
    });

    const after = await this.http.post("/api/worldinfo/get", { name: safeBook });
    if (!isRecord(after) || !isRecord(after.entries) || Object.prototype.hasOwnProperty.call(after.entries, key)) {
      throw new NoraRequestError("Worldbook entry deletion failed readback verification.", "NORA_WORLDBOOK_VERIFY_FAILED");
    }

    return {
      ok: true,
      saved: true,
      deleted: true,
      reloadRequired: true,
      book: safeBook,
      uid: request.uid,
      remainingEntries: Object.keys(after.entries).length,
      preEditSnapshot,
    };
  }

  async deleteWorldbook(request: { book: string; confirm?: boolean }): Promise<Record<string, unknown>> {
    assertConfirmed(request.confirm);
    const safeBook = assertSafeRelativeSegment(request.book.trim(), "book");

    const existingNames = await this.listWorldbookNames();
    if (!existingNames.includes(safeBook)) {
      throw new NoraRequestError(`Worldbook '${safeBook}' not found.`, "NORA_WORLDBOOK_NOT_FOUND");
    }

    const existingBook = await this.http.post("/api/worldinfo/get", { name: safeBook }).catch(() => null);
    const preEditSnapshot = await capturePreEditSnapshot({
      stateRoot: resolveSnapshotStateRoot(this.config),
      domain: "worldbook",
      targetKey: safeBook,
      operation: "st.worldbook.delete",
      state: existingBook,
    });

    await this.http.post("/api/worldinfo/delete", { name: safeBook }, { acceptTextOk: true });

    const afterNames = await this.listWorldbookNames();
    if (afterNames.includes(safeBook)) {
      throw new NoraRequestError(`Worldbook '${safeBook}' still exists after deletion.`, "NORA_WORLDBOOK_VERIFY_FAILED");
    }

    return {
      ok: true,
      saved: true,
      deleted: true,
      reloadRequired: true,
      book: safeBook,
      preEditSnapshot,
    };
  }

  async setGlobalWorldbooks(request: {
    books?: string[];
    add?: string[];
    remove?: string[];
    confirm?: boolean;
  }): Promise<Record<string, unknown>> {
    assertConfirmed(request.confirm);
    if (request.books === undefined && request.add === undefined && request.remove === undefined) {
      throw new NoraRequestError("Provide at least one of books, add, or remove.", "NORA_WORLDBOOK_GLOBAL_EMPTY");
    }

    const available = new Set(await this.listWorldbookNames());
    const { settings } = await readStSettings(this.http);
    const currentWiSettings = isRecord(settings.world_info_settings) ? settings.world_info_settings : {};
    const currentWi = isRecord(currentWiSettings.world_info) ? currentWiSettings.world_info : {};
    let nextList: string[];

    if (request.books !== undefined) {
      nextList = [];
      for (const raw of request.books) {
        const safe = assertSafeRelativeSegment(raw.trim(), "worldbook");
        if (!available.has(safe)) {
          throw new NoraRequestError(`Worldbook '${safe}' does not exist.`, "NORA_WORLDBOOK_NOT_FOUND");
        }
        if (!nextList.includes(safe)) nextList.push(safe);
      }
    } else {
      nextList = [...asStringArray(currentWi.globalSelect)];
      for (const raw of request.add || []) {
        const safe = assertSafeRelativeSegment(raw.trim(), "worldbook");
        if (!available.has(safe)) {
          throw new NoraRequestError(`Worldbook '${safe}' does not exist.`, "NORA_WORLDBOOK_NOT_FOUND");
        }
        if (!nextList.includes(safe)) nextList.push(safe);
      }
      const removeSet = new Set((request.remove || []).map((item) => item.trim()));
      if (removeSet.size > 0) {
        nextList = nextList.filter((item) => !removeSet.has(item));
      }
    }

    const nextSettings: Record<string, unknown> = {
      ...settings,
      world_info_settings: {
        ...currentWiSettings,
        world_info: {
          ...currentWi,
          globalSelect: nextList,
        },
      },
    };
    await saveStSettings(this.http, nextSettings);

    const after = await readStSettings(this.http);
    const afterWiSettings = isRecord(after.settings.world_info_settings) ? after.settings.world_info_settings : {};
    const afterWi = isRecord(afterWiSettings.world_info) ? afterWiSettings.world_info : {};
    const verified = asStringArray(afterWi.globalSelect);
    if (verified.length !== nextList.length || verified.some((v, idx) => v !== nextList[idx])) {
      throw new NoraRequestError("Global worldbook selection failed readback verification.", "NORA_SETTINGS_VERIFY_FAILED");
    }

    return {
      ok: true,
      saved: true,
      verified: true,
      reloadRequired: true,
      globalSelect: verified,
    };
  }

  private async resolveChatFilePath(options: {
    avatar?: string;
    chatFile: string;
    isGroup?: boolean;
  }): Promise<{ fileName: string; fullPath: string }> {
    const fileName = ensureJsonlFileName(options.chatFile, "chatFile");
    if (options.isGroup) {
      const folder = path.join(this.config.userDataRoot, "group chats");
      const fullPath = await resolveInsideRoot(folder, fileName, {
        mustExist: true,
        rejectSymlinkLeaf: true,
      });
      return { fileName, fullPath };
    }
    if (!options.avatar || !options.avatar.trim()) {
      throw new NoraRequestError("avatar is required for non-group chat worldbook binding.", "NORA_AVATAR_REQUIRED");
    }
    const avatarUrl = await resolveCharacterAvatar(this.http, options.avatar);
    const charDirName = assertSafeRelativeSegment(avatarUrl.replace(/\.png$/i, ""), "character folder");
    const chatsRoot = path.join(this.config.userDataRoot, "chats");
    const folder = await resolveInsideRoot(chatsRoot, charDirName, { rejectSymlinkLeaf: true });
    const fullPath = await resolveInsideRoot(folder, fileName, {
      mustExist: true,
      rejectSymlinkLeaf: true,
    });
    return { fileName, fullPath };
  }

  private async readChatHeader(fullPath: string): Promise<{
    lines: string[];
    hasTrailingNewline: boolean;
    header: Record<string, unknown>;
    meta: Record<string, unknown>;
  }> {
    const raw = await fs.readFile(fullPath, "utf8");
    const lines = raw.split(/\r?\n/);
    const hasTrailingNewline = raw.endsWith("\n");
    if (lines.length === 0 || !lines[0].trim()) {
      throw new NoraRequestError("Chat file is missing a valid metadata header line.", "NORA_CHAT_INVALID");
    }
    let header: Record<string, unknown>;
    try {
      const parsed = JSON.parse(lines[0]);
      if (!isRecord(parsed) || typeof parsed.mes === "string") {
        throw new Error("not a metadata header");
      }
      header = parsed;
    } catch {
      throw new NoraRequestError("Chat file does not contain a valid ST metadata header on line 0.", "NORA_CHAT_INVALID");
    }
    const meta: Record<string, unknown> = isRecord(header.chat_metadata) ? { ...header.chat_metadata } : {};
    return { lines, hasTrailingNewline, header, meta };
  }

  private async readValidatedAvatarImage(filePath: string): Promise<{ resolved: string; bytes: Buffer; fileName: string }> {
    assertNotCredentialPath(filePath);
    const resolved = await resolveInsideAllowedRoots(buildAllowedImportRoots(this.config), filePath, {
      rejectSymlinkLeaf: true,
      code: "NORA_IMPORT_PATH_DENIED",
    });
    const ext = path.extname(resolved).toLowerCase();
    if (!ALLOWED_AVATAR_EXTENSIONS.has(ext)) {
      throw new NoraRequestError("Avatar image must be PNG, JPEG, WebP, or GIF.", "NORA_AVATAR_INVALID");
    }
    const stat = await fs.stat(resolved);
    if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_AVATAR_BYTES) {
      throw new NoraRequestError("Avatar image must be a regular file up to 12 MiB.", "NORA_AVATAR_INVALID");
    }
    const bytes = await fs.readFile(resolved);
    if (!hasValidImageMagic(bytes)) {
      throw new NoraRequestError("Avatar file content does not match a valid PNG/JPEG/WebP/GIF image.", "NORA_AVATAR_INVALID");
    }
    return { resolved, bytes, fileName: path.basename(resolved) };
  }

  async getWorldbookSettings(request: {
    avatar?: string;
    chatFile?: string;
    isGroup?: boolean;
  } = {}): Promise<Record<string, unknown>> {
    const { settings } = await readStSettings(this.http);
    const wiSettings = isRecord(settings.world_info_settings) ? settings.world_info_settings : {};
    const wi = isRecord(wiSettings.world_info) ? wiSettings.world_info : {};
    const engineSettings = extractWorldInfoEngineSettings(wiSettings, settings);
    const globalSelect = asStringArray(wi.globalSelect);
    const charLore = normalizeCharLoreList(wi.charLore);

    let characterExtraBooks: string[] | undefined;
    let safeAvatar: string | undefined;
    if (request.avatar) {
      safeAvatar = await resolveCharacterAvatar(this.http, request.avatar);
      const charKey = path.parse(safeAvatar).name;
      const entry = charLore.find((item) => item.name === charKey || item.name === safeAvatar);
      characterExtraBooks = entry ? entry.extraBooks : [];
    }

    let chatWorldbook: string | undefined;
    let chatFileName: string | undefined;
    if (request.chatFile) {
      const loc = await this.resolveChatFilePath({
        avatar: request.avatar,
        chatFile: request.chatFile,
        isGroup: request.isGroup === true,
      });
      const { meta } = await this.readChatHeader(loc.fullPath);
      chatWorldbook = typeof meta.world_info === "string" ? meta.world_info : "";
      chatFileName = loc.fileName;
    }

    return {
      ok: true,
      readOnly: true,
      engineSettings,
      globalSelect,
      charLore,
      ...(safeAvatar !== undefined ? { avatar: safeAvatar, characterExtraBooks } : {}),
      ...(chatFileName !== undefined ? { chatFile: chatFileName, chatWorldbook } : {}),
    };
  }

  async updateWorldbookSettings(request: {
    world_info_depth?: number;
    world_info_budget?: number;
    world_info_budget_cap?: number;
    world_info_recursive?: boolean;
    world_info_max_recursion_steps?: number;
    world_info_min_activations?: number;
    world_info_min_activations_depth_max?: number;
    world_info_case_sensitive?: boolean;
    world_info_match_whole_words?: boolean;
    world_info_include_names?: boolean;
    world_info_overflow_alert?: boolean;
    world_info_insertion_strategy?: number;
    world_info_use_group_scoring?: boolean;
    world_info_character_strategy?: number;
    charLore?: { avatar: string; extraBooks: string[] };
    chatWorldbook?: { avatar?: string; chatFile: string; isGroup?: boolean; book: string };
    confirm?: boolean;
  }): Promise<Record<string, unknown>> {
    assertConfirmed(request.confirm);

    const enginePatch: Record<string, number | boolean> = {};
    const engineKeys: Array<keyof typeof request> = [
      "world_info_depth",
      "world_info_budget",
      "world_info_budget_cap",
      "world_info_recursive",
      "world_info_max_recursion_steps",
      "world_info_min_activations",
      "world_info_min_activations_depth_max",
      "world_info_case_sensitive",
      "world_info_match_whole_words",
      "world_info_include_names",
      "world_info_overflow_alert",
      "world_info_use_group_scoring",
      "world_info_character_strategy",
      "world_info_insertion_strategy",
    ];
    for (const key of engineKeys) {
      const value = request[key];
      if (value !== undefined && (typeof value === "number" || typeof value === "boolean")) {
        enginePatch[key] = value;
      }
    }
    if (
      request.world_info_insertion_strategy !== undefined
      && request.world_info_character_strategy === undefined
    ) {
      enginePatch.world_info_character_strategy = request.world_info_insertion_strategy;
    }

    const hasSettingsPatch = Object.keys(enginePatch).length > 0 || request.charLore !== undefined;
    const hasChatPatch = request.chatWorldbook !== undefined;
    if (!hasSettingsPatch && !hasChatPatch) {
      throw new NoraRequestError("At least one worldbook engine parameter, charLore, or chatWorldbook binding must be provided.", "NORA_WORLDBOOK_SETTINGS_EMPTY");
    }

    let availableBooks: Set<string> | null = null;
    const ensureBooksAvailable = async (books: string[]) => {
      if (!availableBooks) {
        availableBooks = new Set(await this.listWorldbookNames());
      }
      for (const book of books) {
        if (!availableBooks.has(book)) {
          throw new NoraRequestError(`Worldbook '${book}' does not exist.`, "NORA_WORLDBOOK_NOT_FOUND");
        }
      }
    };

    let charLoreTarget: { charKey: string; extraBooks: string[] } | null = null;
    if (request.charLore !== undefined) {
      const safeAvatar = await resolveCharacterAvatar(this.http, request.charLore.avatar);
      const charKey = path.parse(safeAvatar).name;
      const cleanedBooks: string[] = [];
      for (const rawBook of request.charLore.extraBooks) {
        const safeBook = assertSafeRelativeSegment(rawBook.trim(), "worldbook");
        if (!cleanedBooks.includes(safeBook)) cleanedBooks.push(safeBook);
      }
      if (cleanedBooks.length > 0) {
        await ensureBooksAvailable(cleanedBooks);
      }
      charLoreTarget = { charKey, extraBooks: cleanedBooks };
    }

    let chatTarget: {
      loc: { fileName: string; fullPath: string };
      book: string;
      headerState: Awaited<ReturnType<StCharacterWorldbookPlane["readChatHeader"]>>;
    } | null = null;
    if (request.chatWorldbook !== undefined) {
      const safeBook = request.chatWorldbook.book.trim() === ""
        ? ""
        : assertSafeRelativeSegment(request.chatWorldbook.book.trim(), "worldbook");
      if (safeBook) {
        await ensureBooksAvailable([safeBook]);
      }
      const loc = await this.resolveChatFilePath({
        avatar: request.chatWorldbook.avatar,
        chatFile: request.chatWorldbook.chatFile,
        isGroup: request.chatWorldbook.isGroup === true,
      });
      const headerState = await this.readChatHeader(loc.fullPath);
      chatTarget = { loc, book: safeBook, headerState };
    }

    const { settings } = await readStSettings(this.http);
    const currentWiSettings = isRecord(settings.world_info_settings) ? settings.world_info_settings : {};
    const currentWi = isRecord(currentWiSettings.world_info) ? currentWiSettings.world_info : {};

    const preEditSnapshot = await capturePreEditSnapshot({
      stateRoot: resolveSnapshotStateRoot(this.config),
      domain: "worldbook",
      targetKey: "world_info_settings",
      operation: "st.worldbook.settings_update",
      state: {
        world_info_settings: currentWiSettings,
        ...(chatTarget ? { chatWorldbook: { chatFile: chatTarget.loc.fileName, chat_metadata: chatTarget.headerState.meta } } : {}),
      },
    });

    const updatedFields: string[] = [...Object.keys(enginePatch)];
    let verifiedEngine = extractWorldInfoEngineSettings(currentWiSettings, settings);
    let verifiedCharLore = normalizeCharLoreList(currentWi.charLore);

    if (hasSettingsPatch) {
      const nextWi: Record<string, unknown> = { ...currentWi };
      if (charLoreTarget) {
        const nextCharLore = normalizeCharLoreList(currentWi.charLore).filter(
          (entry) => entry.name !== charLoreTarget.charKey,
        );
        if (charLoreTarget.extraBooks.length > 0) {
          nextCharLore.push({ name: charLoreTarget.charKey, extraBooks: charLoreTarget.extraBooks });
        }
        nextWi.charLore = nextCharLore;
        updatedFields.push("charLore");
      }

      const nextWiSettings: Record<string, unknown> = {
        ...currentWiSettings,
        ...enginePatch,
        world_info: nextWi,
      };
      await saveStSettings(this.http, {
        ...settings,
        world_info_settings: nextWiSettings,
      });

      const after = await readStSettings(this.http);
      const afterWiSettings = isRecord(after.settings.world_info_settings) ? after.settings.world_info_settings : {};
      const afterWi = isRecord(afterWiSettings.world_info) ? afterWiSettings.world_info : {};
      for (const [k, expected] of Object.entries(enginePatch)) {
        if (afterWiSettings[k] !== expected) {
          throw new NoraRequestError(`Worldbook engine setting '${k}' failed readback verification.`, "NORA_SETTINGS_VERIFY_FAILED");
        }
      }
      verifiedEngine = extractWorldInfoEngineSettings(afterWiSettings, after.settings);
      verifiedCharLore = normalizeCharLoreList(afterWi.charLore);
      if (charLoreTarget) {
        const found = verifiedCharLore.find((item) => item.name === charLoreTarget.charKey);
        const actualBooks = found ? found.extraBooks : [];
        if (
          actualBooks.length !== charLoreTarget.extraBooks.length
          || actualBooks.some((b, idx) => b !== charLoreTarget.extraBooks[idx])
        ) {
          throw new NoraRequestError("Worldbook charLore binding failed readback verification.", "NORA_SETTINGS_VERIFY_FAILED");
        }
      }
    }

    let chatWorldbookResult: { chatFile: string; book: string } | undefined;
    if (chatTarget) {
      const nextMeta: Record<string, unknown> = { ...chatTarget.headerState.meta };
      if (chatTarget.book) {
        nextMeta.world_info = chatTarget.book;
      } else {
        delete nextMeta.world_info;
      }
      const nextHeader: Record<string, unknown> = {
        ...chatTarget.headerState.header,
        chat_metadata: nextMeta,
      };
      const nextLines = [...chatTarget.headerState.lines];
      nextLines[0] = JSON.stringify(nextHeader);
      const joined = nextLines.join("\n");
      const nextContent = chatTarget.headerState.hasTrailingNewline && !joined.endsWith("\n") ? `${joined}\n` : joined;
      await atomicWriteTextFile(chatTarget.loc.fullPath, nextContent, 0o644);

      const afterChat = await this.readChatHeader(chatTarget.loc.fullPath);
      const actualBook = typeof afterChat.meta.world_info === "string" ? afterChat.meta.world_info : "";
      if (actualBook !== chatTarget.book) {
        throw new NoraRequestError("Chat worldbook binding failed readback verification.", "NORA_CHAT_VERIFY_FAILED");
      }
      chatWorldbookResult = { chatFile: chatTarget.loc.fileName, book: actualBook };
      updatedFields.push("chatWorldbook");
    }

    return {
      ok: true,
      saved: true,
      verified: true,
      reloadRequired: true,
      updatedFields,
      engineSettings: verifiedEngine,
      charLore: verifiedCharLore,
      ...(chatWorldbookResult ? { chatWorldbook: chatWorldbookResult } : {}),
      preEditSnapshot,
    };
  }

  async manageWorldbook(request: {
    action: "rename" | "duplicate" | "export";
    book: string;
    newName?: string;
    fileName?: string;
    overwrite?: boolean;
    confirm?: boolean;
  }): Promise<Record<string, unknown>> {
    assertConfirmed(request.confirm);
    const safeBook = assertSafeRelativeSegment(request.book.trim(), "book");
    const existingNames = await this.listWorldbookNames();
    if (!existingNames.includes(safeBook)) {
      throw new NoraRequestError(`Worldbook '${safeBook}' not found.`, "NORA_WORLDBOOK_NOT_FOUND");
    }

    const sourceBook = await this.http.post("/api/worldinfo/get", { name: safeBook });
    if (!isRecord(sourceBook)) {
      throw new NoraRequestError(`Worldbook '${safeBook}' could not be read.`, "NORA_WORLDBOOK_NOT_FOUND");
    }

    if (request.action === "export") {
      const requestedName = request.fileName
        ? assertSafeRelativeSegment(request.fileName.trim(), "fileName")
        : `${safeBook}-${Date.now()}.json`;
      const finalName = requestedName.toLowerCase().endsWith(".json") ? requestedName : `${requestedName}.json`;
      const { sanitized, redactedKeys } = stripSensitiveFields(sourceBook);
      const exportBaseRoot = this.config.uploadRoot || resolveSnapshotStateRoot(this.config);
      const written = await atomicWriteExportFile(exportBaseRoot, finalName, `${JSON.stringify(sanitized, null, 2)}\n`);
      return {
        ok: true,
        saved: true,
        reloadRequired: false,
        action: "export",
        book: safeBook,
        exportPath: written.exportPath,
        bytes: written.bytes,
        sha256: written.sha256,
        redactedKeysCount: redactedKeys.length,
      };
    }

    if (!request.newName || !request.newName.trim()) {
      throw new NoraRequestError(`newName is required for worldbook ${request.action}.`, "NORA_WORLDBOOK_INVALID");
    }
    const safeNewName = assertSafeRelativeSegment(request.newName.trim(), "newName");
    if (safeNewName === safeBook) {
      throw new NoraRequestError("newName must differ from the existing worldbook name.", "NORA_WORLDBOOK_INVALID");
    }
    if (!request.overwrite && existingNames.some((item) => item.toLowerCase() === safeNewName.toLowerCase())) {
      throw new NoraRequestError(`Worldbook '${safeNewName}' already exists.`, "NORA_WORLDBOOK_EXISTS");
    }

    const preEditSnapshot = await capturePreEditSnapshot({
      stateRoot: resolveSnapshotStateRoot(this.config),
      domain: "worldbook",
      targetKey: safeBook,
      operation: `st.worldbook.manage:${request.action}`,
      state: { action: request.action, book: safeBook, newName: safeNewName, data: sourceBook },
    });

    await this.http.post("/api/worldinfo/edit", {
      name: safeNewName,
      data: structuredClone(sourceBook),
    });

    const created = await this.http.post("/api/worldinfo/get", { name: safeNewName });
    if (!isRecord(created) || !isRecord(created.entries)) {
      throw new NoraRequestError(`Worldbook '${safeNewName}' failed readback verification.`, "NORA_WORLDBOOK_VERIFY_FAILED");
    }

    if (request.action === "duplicate") {
      return {
        ok: true,
        saved: true,
        verified: true,
        reloadRequired: true,
        action: "duplicate",
        sourceBook: safeBook,
        book: safeNewName,
        entryCount: Object.keys(created.entries).length,
        preEditSnapshot,
      };
    }

    // rename: remove old book and cascade references in globalSelect, charLore, persona lorebooks, and character data.extensions.world
    await this.http.post("/api/worldinfo/delete", { name: safeBook }, { acceptTextOk: true });
    const afterNames = await this.listWorldbookNames();
    if (afterNames.includes(safeBook) || !afterNames.includes(safeNewName)) {
      throw new NoraRequestError("Worldbook rename failed readback verification.", "NORA_WORLDBOOK_VERIFY_FAILED");
    }

    let referencesUpdated = false;
    let charactersUpdated = 0;
    const { settings } = await readStSettings(this.http);
    const currentWiSettings = isRecord(settings.world_info_settings) ? settings.world_info_settings : {};
    const currentWi = isRecord(currentWiSettings.world_info) ? currentWiSettings.world_info : {};
    const currentGlobal = asStringArray(currentWi.globalSelect);
    const nextGlobal = currentGlobal.map((item) => (item === safeBook ? safeNewName : item));
    const globalChanged = currentGlobal.some((item) => item === safeBook);

    const currentCharLore = normalizeCharLoreList(currentWi.charLore);
    let charLoreChanged = false;
    const nextCharLore = currentCharLore.map((entry) => {
      if (!entry.extraBooks.includes(safeBook)) return entry;
      charLoreChanged = true;
      return {
        name: entry.name,
        extraBooks: [...new Set(entry.extraBooks.map((item) => (item === safeBook ? safeNewName : item)))],
      };
    });

    const currentPu = isRecord(settings.power_user) ? structuredClone(settings.power_user) : {};
    let personaLoreChanged = false;
    if (currentPu.persona_description_lorebook === safeBook) {
      currentPu.persona_description_lorebook = safeNewName;
      personaLoreChanged = true;
    }
    if (isRecord(currentPu.persona_descriptions)) {
      const nextDescs: Record<string, unknown> = { ...currentPu.persona_descriptions };
      for (const [avatarId, rawDesc] of Object.entries(nextDescs)) {
        if (isRecord(rawDesc) && rawDesc.lorebook === safeBook) {
          nextDescs[avatarId] = { ...rawDesc, lorebook: safeNewName };
          personaLoreChanged = true;
        }
      }
      if (personaLoreChanged) {
        currentPu.persona_descriptions = nextDescs;
      }
    }

    if (globalChanged || charLoreChanged || personaLoreChanged) {
      await saveStSettings(this.http, {
        ...settings,
        ...(globalChanged || charLoreChanged ? {
          world_info_settings: {
            ...currentWiSettings,
            world_info: {
              ...currentWi,
              ...(globalChanged ? { globalSelect: [...new Set(nextGlobal)] } : {}),
              ...(charLoreChanged ? { charLore: nextCharLore } : {}),
            },
          },
        } : {}),
        ...(personaLoreChanged ? { power_user: currentPu } : {}),
      });
      referencesUpdated = true;
    }

    // Cascade update character primary worldbook bindings (data.extensions.world)
    const allChars = await this.http.post("/api/characters/all", {}).catch(() => null);
    if (Array.isArray(allChars)) {
      for (const item of allChars) {
        if (!isRecord(item) || typeof item.avatar !== "string" || !item.avatar.trim()) continue;
        let cardObj = item;
        if (item.shallow === true || !isRecord(item.data)) {
          const fetched = await this.http.post("/api/characters/get", { avatar_url: item.avatar }).catch(() => null);
          if (isRecord(fetched)) cardObj = fetched;
        }
        const cData = isRecord(cardObj.data) ? cardObj.data : {};
        const cExt = isRecord(cData.extensions) ? cData.extensions : {};
        if (cExt.world === safeBook) {
          await this.http.post(
            "/api/characters/merge-attributes",
            {
              avatar: item.avatar,
              data: {
                extensions: {
                  world: safeNewName,
                },
              },
            },
            { acceptTextOk: true },
          );
          charactersUpdated += 1;
          referencesUpdated = true;
        }
      }
    }

    return {
      ok: true,
      saved: true,
      verified: true,
      reloadRequired: true,
      action: "rename",
      previousBook: safeBook,
      book: safeNewName,
      entryCount: Object.keys(created.entries).length,
      referencesUpdated,
      charactersUpdated,
      preEditSnapshot,
    };
  }

  async listTags(request: { avatar?: string } = {}): Promise<Record<string, unknown>> {
    const { settings } = await readStSettings(this.http);
    const rawTags = Array.isArray(settings.tags) ? settings.tags.filter(isRecord) : [];
    const rawTagMap = isRecord(settings.tag_map) ? settings.tag_map : {};

    const tagMap: Record<string, string[]> = {};
    const counts = new Map<string, number>();
    for (const [entityKey, ids] of Object.entries(rawTagMap)) {
      const list = asStringArray(ids);
      tagMap[entityKey] = list;
      for (const id of list) {
        counts.set(id, (counts.get(id) ?? 0) + 1);
      }
    }

    const tags = rawTags.map((tag) => ({
      id: String(tag.id ?? ""),
      name: String(tag.name ?? ""),
      color: typeof tag.color === "string" ? tag.color : "",
      color2: typeof tag.color2 === "string" ? tag.color2 : "",
      folder_type: typeof tag.folder_type === "string" ? tag.folder_type : "NONE",
      characterCount: counts.get(String(tag.id ?? "")) ?? 0,
    }));

    let avatarDetail: Record<string, unknown> = {};
    if (request.avatar) {
      const safeAvatar = await resolveCharacterAvatar(this.http, request.avatar);
      const assignedTagIds = tagMap[safeAvatar] ?? [];
      const tagById = new Map(tags.map((item) => [item.id, item]));
      const assignedTags = assignedTagIds.map((id) => tagById.get(id)).filter(Boolean);
      const fetched = await fetchCharacterCard(this.http, safeAvatar).catch(() => null);
      const charObj = fetched ? fetched.card : null;
      const charData = charObj && isRecord(charObj.data) ? charObj.data : {};
      const charExts = isRecord(charData.extensions) ? charData.extensions : {};
      const fav = Boolean(charObj?.fav === true || charObj?.fav === "true" || charExts.fav === true);
      avatarDetail = {
        avatar: safeAvatar,
        assignedTagIds,
        assignedTags,
        fav,
      };
    }

    return {
      ok: true,
      readOnly: true,
      tagCount: tags.length,
      tags,
      tagMap,
      ...avatarDetail,
    };
  }

  private async setCharacterFavoriteInternal(
    rawAvatar: string,
    fav: boolean,
    operation: string,
  ): Promise<{ avatar: string; fav: boolean; preEditSnapshot: Awaited<ReturnType<typeof capturePreEditSnapshot>> }> {
    const { avatar: safeAvatar, card: existing } = await fetchCharacterCard(this.http, rawAvatar);
    const preEditSnapshot = await capturePreEditSnapshot({
      stateRoot: resolveSnapshotStateRoot(this.config),
      domain: "character",
      targetKey: safeAvatar,
      operation,
      state: existing,
    });
    await this.http.post(
      "/api/characters/merge-attributes",
      {
        avatar: safeAvatar,
        fav,
        data: {
          extensions: { fav },
        },
      },
      { acceptTextOk: true },
    );
    const after = await this.http.post("/api/characters/get", { avatar_url: safeAvatar });
    if (!isRecord(after)) {
      throw new NoraRequestError("Character readback failed after favorite toggle.", "NORA_CHARACTER_VERIFY_FAILED");
    }
    const afterData = isRecord(after.data) ? after.data : {};
    const afterExts = isRecord(afterData.extensions) ? afterData.extensions : {};
    const verifiedFav = Boolean(after.fav === true || after.fav === "true" || afterExts.fav === true);
    if (verifiedFav !== fav) {
      throw new NoraRequestError("Character favorite state failed readback verification.", "NORA_CHARACTER_VERIFY_FAILED");
    }
    return { avatar: safeAvatar, fav: verifiedFav, preEditSnapshot };
  }

  async manageTag(request: {
    action: "create" | "update" | "delete" | "assign" | "unassign" | "set_favorite";
    id?: string;
    name?: string;
    newName?: string;
    color?: string;
    color2?: string;
    folderType?: "NONE" | "OPEN" | "CLOSED";
    avatar?: string;
    entityKey?: string;
    tagIds?: string[];
    tagNames?: string[];
    fav?: boolean;
    confirm?: boolean;
  }): Promise<Record<string, unknown>> {
    assertConfirmed(request.confirm);

    if (request.action === "set_favorite") {
      if (!request.avatar || !request.avatar.trim()) {
        throw new NoraRequestError("avatar is required for set_favorite.", "NORA_AVATAR_REQUIRED");
      }
      if (typeof request.fav !== "boolean") {
        throw new NoraRequestError("fav (boolean) is required for set_favorite.", "NORA_TAG_INVALID");
      }
      const res = await this.setCharacterFavoriteInternal(request.avatar, request.fav, "st.tag.manage:set_favorite");
      return {
        ok: true,
        saved: true,
        verified: true,
        reloadRequired: true,
        action: "set_favorite",
        avatar: res.avatar,
        fav: res.fav,
        preEditSnapshot: res.preEditSnapshot,
      };
    }

    if (request.folderType !== undefined && !VALID_TAG_FOLDER_TYPES.has(request.folderType)) {
      throw new NoraRequestError("folderType must be NONE, OPEN, or CLOSED.", "NORA_TAG_INVALID");
    }

    const { settings } = await readStSettings(this.http);
    const currentTags: Record<string, unknown>[] = Array.isArray(settings.tags)
      ? settings.tags.filter(isRecord).map((t) => ({ ...t }))
      : [];
    const currentTagMap: Record<string, string[]> = {};
    if (isRecord(settings.tag_map)) {
      for (const [k, v] of Object.entries(settings.tag_map)) {
        currentTagMap[k] = asStringArray(v);
      }
    }

    const findTagIndex = (id?: string, name?: string): number => {
      if (id) {
        const idx = currentTags.findIndex((t) => String(t.id ?? "") === id);
        if (idx >= 0) return idx;
      }
      if (name) {
        const needle = name.trim().toLowerCase();
        return currentTags.findIndex((t) => String(t.name ?? "").trim().toLowerCase() === needle);
      }
      return -1;
    };

    if (request.action === "create") {
      const name = String(request.name ?? "").trim();
      if (!name) {
        throw new NoraRequestError("name is required to create a tag.", "NORA_TAG_INVALID");
      }
      if (findTagIndex(undefined, name) >= 0) {
        throw new NoraRequestError(`Tag '${name}' already exists.`, "NORA_TAG_EXISTS");
      }
      const preEditSnapshot = await capturePreEditSnapshot({
        stateRoot: resolveSnapshotStateRoot(this.config),
        domain: "tag",
        targetKey: "tags",
        operation: "st.tag.manage:create",
        state: { tags: currentTags, tag_map: currentTagMap },
      });
      const newTag: Record<string, unknown> = {
        id: `${Date.now()}-${crypto.randomBytes(4).toString("hex")}`,
        name,
        folder_type: request.folderType ?? "NONE",
        filter_state: "UNDEFINED",
        color: request.color ?? "",
        color2: request.color2 ?? "",
        create_date: Date.now(),
      };
      const nextTags = [...currentTags, newTag];
      await saveStSettings(this.http, { ...settings, tags: nextTags, tag_map: currentTagMap });
      const after = await readStSettings(this.http);
      const afterTags = Array.isArray(after.settings.tags) ? after.settings.tags.filter(isRecord) : [];
      const verified = afterTags.find((t) => String(t.id ?? "") === String(newTag.id));
      if (!verified) {
        throw new NoraRequestError("Created tag failed readback verification.", "NORA_SETTINGS_VERIFY_FAILED");
      }
      return {
        ok: true,
        saved: true,
        verified: true,
        reloadRequired: true,
        action: "create",
        tag: verified,
        preEditSnapshot,
      };
    }

    if (request.action === "update") {
      const idx = findTagIndex(request.id, request.name);
      if (idx < 0) {
        throw new NoraRequestError("Target tag was not found.", "NORA_TAG_NOT_FOUND");
      }
      const target = { ...currentTags[idx] };
      const targetId = String(target.id ?? "");
      const desiredName = request.newName !== undefined
        ? request.newName.trim()
        : (request.id && request.name !== undefined ? request.name.trim() : undefined);
      let changed = false;
      if (desiredName !== undefined) {
        if (!desiredName) throw new NoraRequestError("Tag name cannot be empty.", "NORA_TAG_INVALID");
        const dupIdx = currentTags.findIndex(
          (t, i) => i !== idx && String(t.name ?? "").trim().toLowerCase() === desiredName.toLowerCase(),
        );
        if (dupIdx >= 0) {
          throw new NoraRequestError(`Tag '${desiredName}' already exists.`, "NORA_TAG_EXISTS");
        }
        target.name = desiredName;
        changed = true;
      }
      if (request.color !== undefined) {
        target.color = request.color;
        changed = true;
      }
      if (request.color2 !== undefined) {
        target.color2 = request.color2;
        changed = true;
      }
      if (request.folderType !== undefined) {
        target.folder_type = request.folderType;
        changed = true;
      }
      if (!changed) {
        throw new NoraRequestError("Provide at least one field (newName, color, color2, folderType) to update.", "NORA_TAG_UPDATE_EMPTY");
      }

      const preEditSnapshot = await capturePreEditSnapshot({
        stateRoot: resolveSnapshotStateRoot(this.config),
        domain: "tag",
        targetKey: targetId || "tags",
        operation: "st.tag.manage:update",
        state: { tags: currentTags, tag_map: currentTagMap },
      });
      const nextTags = [...currentTags];
      nextTags[idx] = target;
      await saveStSettings(this.http, { ...settings, tags: nextTags, tag_map: currentTagMap });
      const after = await readStSettings(this.http);
      const afterTags = Array.isArray(after.settings.tags) ? after.settings.tags.filter(isRecord) : [];
      const verified = afterTags.find((t) => String(t.id ?? "") === targetId);
      if (!verified || verified.name !== target.name || verified.folder_type !== target.folder_type) {
        throw new NoraRequestError("Updated tag failed readback verification.", "NORA_SETTINGS_VERIFY_FAILED");
      }
      return {
        ok: true,
        saved: true,
        verified: true,
        reloadRequired: true,
        action: "update",
        tag: verified,
        preEditSnapshot,
      };
    }

    if (request.action === "delete") {
      const idx = findTagIndex(request.id, request.name);
      if (idx < 0) {
        throw new NoraRequestError("Target tag was not found.", "NORA_TAG_NOT_FOUND");
      }
      const removedTag = currentTags[idx];
      const targetId = String(removedTag.id ?? "");
      const preEditSnapshot = await capturePreEditSnapshot({
        stateRoot: resolveSnapshotStateRoot(this.config),
        domain: "tag",
        targetKey: targetId || "tags",
        operation: "st.tag.manage:delete",
        state: { tags: currentTags, tag_map: currentTagMap },
      });

      const nextTags = currentTags.filter((_, i) => i !== idx);
      const nextTagMap: Record<string, string[]> = {};
      let removedFromEntities = 0;
      for (const [entityKey, ids] of Object.entries(currentTagMap)) {
        const filtered = ids.filter((id) => id !== targetId);
        if (filtered.length !== ids.length) removedFromEntities += 1;
        nextTagMap[entityKey] = filtered;
      }

      await saveStSettings(this.http, { ...settings, tags: nextTags, tag_map: nextTagMap });
      const after = await readStSettings(this.http);
      const afterTags = Array.isArray(after.settings.tags) ? after.settings.tags.filter(isRecord) : [];
      const afterMap = isRecord(after.settings.tag_map) ? after.settings.tag_map : {};
      const stillInTags = afterTags.some((t) => String(t.id ?? "") === targetId);
      const stillInMap = Object.values(afterMap).some((arr) => asStringArray(arr).includes(targetId));
      if (stillInTags || stillInMap) {
        throw new NoraRequestError("Tag deletion and tag_map cascade cleanup failed readback verification.", "NORA_SETTINGS_VERIFY_FAILED");
      }
      return {
        ok: true,
        saved: true,
        deleted: true,
        verified: true,
        reloadRequired: true,
        action: "delete",
        id: targetId,
        name: String(removedTag.name ?? ""),
        removedFromEntities,
        preEditSnapshot,
      };
    }

    // assign / unassign
    const rawEntity = request.avatar || request.entityKey;
    if (!rawEntity || !rawEntity.trim()) {
      throw new NoraRequestError("avatar or entityKey is required for tag assign/unassign.", "NORA_AVATAR_REQUIRED");
    }
    const targetEntity = request.avatar
      ? await resolveCharacterAvatar(this.http, request.avatar)
      : assertSafeRelativeSegment(rawEntity.trim(), "entityKey");

    const resolvedTagIds: string[] = [];
    const addResolvedId = (id: string) => {
      if (!resolvedTagIds.includes(id)) resolvedTagIds.push(id);
    };
    const lookupIds = [...(request.tagIds ?? []), ...(request.id ? [request.id] : [])];
    const lookupNames = [...(request.tagNames ?? []), ...(request.name ? [request.name] : [])];
    for (const id of lookupIds) {
      const idx = findTagIndex(id, undefined);
      if (idx < 0) throw new NoraRequestError(`Tag id '${id}' not found.`, "NORA_TAG_NOT_FOUND");
      addResolvedId(String(currentTags[idx].id));
    }
    for (const name of lookupNames) {
      const idx = findTagIndex(undefined, name);
      if (idx < 0) throw new NoraRequestError(`Tag '${name}' not found.`, "NORA_TAG_NOT_FOUND");
      addResolvedId(String(currentTags[idx].id));
    }
    if (resolvedTagIds.length === 0) {
      throw new NoraRequestError("Provide at least one tag id or name for assign/unassign.", "NORA_TAG_INVALID");
    }

    const preEditSnapshot = await capturePreEditSnapshot({
      stateRoot: resolveSnapshotStateRoot(this.config),
      domain: "tag",
      targetKey: targetEntity,
      operation: `st.tag.manage:${request.action}`,
      state: { tags: currentTags, tag_map: currentTagMap },
    });

    const existingList = currentTagMap[targetEntity] ?? [];
    const nextList = request.action === "assign"
      ? [...new Set([...existingList, ...resolvedTagIds])]
      : existingList.filter((id) => !resolvedTagIds.includes(id));

    const nextTagMap = { ...currentTagMap, [targetEntity]: nextList };
    await saveStSettings(this.http, { ...settings, tags: currentTags, tag_map: nextTagMap });

    const after = await readStSettings(this.http);
    const afterMap = isRecord(after.settings.tag_map) ? after.settings.tag_map : {};
    const verifiedList = asStringArray(afterMap[targetEntity]);
    if (verifiedList.length !== nextList.length || verifiedList.some((id, i) => id !== nextList[i])) {
      throw new NoraRequestError("Tag assignment failed readback verification.", "NORA_SETTINGS_VERIFY_FAILED");
    }

    let favResult: boolean | undefined;
    if (request.fav !== undefined && request.avatar) {
      const favRes = await this.setCharacterFavoriteInternal(targetEntity, request.fav, `st.tag.manage:${request.action}:fav`);
      favResult = favRes.fav;
    }

    return {
      ok: true,
      saved: true,
      verified: true,
      reloadRequired: true,
      action: request.action,
      entityKey: targetEntity,
      assignedTagIds: verifiedList,
      ...(favResult !== undefined ? { fav: favResult } : {}),
      preEditSnapshot,
    };
  }

  async manageCharacter(request: {
    action: "create" | "rename" | "duplicate" | "edit_avatar" | "favorite" | "enable_card_runtime";
    avatar?: string;
    avatars?: string[];
    all?: boolean;
    name?: string;
    newName?: string;
    description?: string;
    personality?: string;
    scenario?: string;
    firstMes?: string;
    mesExample?: string;
    creatorNotes?: string;
    systemPrompt?: string;
    postHistoryInstructions?: string;
    alternateGreetings?: string[];
    tags?: string[];
    worldbook?: string;
    creator?: string;
    characterVersion?: string;
    avatarFilePath?: string;
    fav?: boolean;
    enableRegex?: boolean;
    enableTavernHelperScripts?: boolean;
    confirm?: boolean;
  }): Promise<Record<string, unknown>> {
    assertConfirmed(request.confirm);

    if (request.action === "create") {
      const safeName = String(request.name ?? "").trim();
      if (!safeName) {
        throw new NoraRequestError("name is required to create a character.", "NORA_CHARACTER_INVALID");
      }
      const safeWorld = request.worldbook !== undefined && request.worldbook.trim() !== ""
        ? assertSafeRelativeSegment(request.worldbook.trim(), "worldbook")
        : "";
      const avatarImage = request.avatarFilePath
        ? await this.readValidatedAvatarImage(request.avatarFilePath)
        : null;

      const fields: Record<string, unknown> = {
        ch_name: safeName,
        description: request.description ?? "",
        personality: request.personality ?? "",
        scenario: request.scenario ?? "",
        first_mes: request.firstMes ?? "",
        mes_example: request.mesExample ?? "",
        creator_notes: request.creatorNotes ?? "",
        system_prompt: request.systemPrompt ?? "",
        post_history_instructions: request.postHistoryInstructions ?? "",
        tags: request.tags ?? [],
        world: safeWorld,
        creator: request.creator ?? "",
        character_version: request.characterVersion ?? "",
        fav: request.fav === true ? "true" : "false",
        ...(request.alternateGreetings ? { alternate_greetings: request.alternateGreetings } : {}),
      };
      assertNoSensitiveFields(fields, "character");

      const preEditSnapshot = await capturePreEditSnapshot({
        stateRoot: resolveSnapshotStateRoot(this.config),
        domain: "character",
        targetKey: safeName,
        operation: "st.character.manage:create",
        state: { action: "create", name: safeName },
      });

      let payload: FormData | Record<string, unknown>;
      if (avatarImage) {
        const form = new FormData();
        form.set("avatar", new Blob([new Uint8Array(avatarImage.bytes)]), avatarImage.fileName);
        for (const [k, v] of Object.entries(fields)) {
          if (k === "tags" && Array.isArray(v)) {
            form.set("tags", v.join(", "));
          } else if (k === "alternate_greetings" && Array.isArray(v)) {
            for (const greeting of v) form.append("alternate_greetings", String(greeting));
          } else if (v !== undefined) {
            form.set(k, String(v));
          }
        }
        payload = form;
      } else {
        payload = fields;
      }

      const createdResp = await this.http.post("/api/characters/create", payload, { acceptTextOk: true });
      const rawAvatar = typeof createdResp === "string"
        ? createdResp.trim()
        : isRecord(createdResp)
          ? String(createdResp.text || createdResp.avatar || createdResp.file_name || "").trim()
          : "";
      if (!rawAvatar) {
        throw new NoraRequestError("SillyTavern character creation did not return an avatar filename.", "NORA_CHARACTER_CREATE_FAILED");
      }
      const createdAvatar = rawAvatar.endsWith(".png") ? rawAvatar : `${rawAvatar}.png`;

      const verify = await this.http.post("/api/characters/get", { avatar_url: createdAvatar }).catch(() => null);
      if (!isRecord(verify)) {
        throw new NoraRequestError(`Created character '${createdAvatar}' failed readback verification.`, "NORA_CHARACTER_VERIFY_FAILED");
      }

      const resolvedCharName = typeof verify.name === "string" && verify.name.trim() ? verify.name.trim() : safeName;
      const seedRes = await seedInitialCharacterChatIfEmpty({
        http: this.http,
        userDataRoot: this.config.userDataRoot,
        avatar: createdAvatar,
        characterName: resolvedCharName,
        card: verify,
        hasTavernHelperScripts: false,
      });

      return {
        ok: true,
        saved: true,
        verified: true,
        reloadRequired: true,
        action: "create",
        avatar: createdAvatar,
        characterName: resolvedCharName,
        chat: seedRes.chatId,
        initialChatSeeded: seedRes.seeded,
        initialChatFile: seedRes.chatFile,
        ...(seedRes.skippedReason ? { initialChatSkippedReason: seedRes.skippedReason } : {}),
        preEditSnapshot,
      };
    }

    if (request.action === "enable_card_runtime") {
      const hasExternalFrontend = (card: Record<string, unknown>): boolean => {
        const data = isRecord(card.data) ? card.data : card;
        const texts: string[] = [];
        if (typeof data.first_mes === "string" && data.first_mes) texts.push(data.first_mes);
        if (typeof card.first_mes === "string" && card.first_mes && card.first_mes !== data.first_mes) texts.push(card.first_mes);
        if (Array.isArray(data.alternate_greetings)) {
          for (const g of data.alternate_greetings.slice(0, 20)) {
            if (typeof g === "string" && g) texts.push(g);
          }
        }
        for (const text of texts) {
          const parsed = extractVisibleText(text, { maxChars: 200 });
          if (parsed.uiKind === "external-webapp" || parsed.externalUrls.length > 0) {
            return true;
          }
        }
        return false;
      };

      const needsFullCardHydration = (entry: Record<string, unknown>): boolean => {
        if (entry.shallow === true || !isRecord(entry.data)) return true;
        const data = entry.data;
        const hasGreetingField =
          typeof data.first_mes === "string"
          || typeof entry.first_mes === "string"
          || Array.isArray(data.alternate_greetings);
        return !hasGreetingField;
      };

      const isBatchAll = request.all === true;
      const batchAvatars = Array.isArray(request.avatars)
        ? [...new Set(request.avatars.map((a) => String(a || "").trim()).filter(Boolean))]
        : [];

      if (isBatchAll || batchAvatars.length > 0) {
        const resolvedCards: Array<{ avatar: string; card: Record<string, unknown> }> = [];
        let scannedCount = 0;

        if (isBatchAll) {
          const rawAll = await this.http.post("/api/characters/all", {});
          const allList = Array.isArray(rawAll) ? rawAll.filter(isRecord) : [];
          scannedCount = allList.length;
          const seen = new Set<string>();
          const uniqueEntries: Array<{ avatar: string; entry: Record<string, unknown> }> = [];
          for (const entry of allList) {
            const rawAv = typeof entry.avatar === "string" ? entry.avatar.trim() : "";
            if (!rawAv || seen.has(rawAv)) continue;
            seen.add(rawAv);
            uniqueEntries.push({ avatar: rawAv, entry });
          }
          const hydratedCards = await runWithConcurrency(uniqueEntries, 4, async ({ avatar: rawAv, entry }) => {
            let cardObj = entry;
            if (needsFullCardHydration(entry)) {
              const fetched = await fetchCharacterCard(this.http, rawAv).catch(() => null);
              if (fetched) cardObj = fetched.card;
            }
            return { avatar: rawAv, card: cardObj };
          });
          resolvedCards.push(...hydratedCards);
        } else {
          scannedCount = batchAvatars.length;
          const seen = new Set<string>();
          for (const rawAv of batchAvatars) {
            const fetched = await fetchCharacterCard(this.http, rawAv);
            if (seen.has(fetched.avatar)) continue;
            seen.add(fetched.avatar);
            resolvedCards.push(fetched);
          }
        }

        const targets: BatchCardRuntimeTarget[] = [];
        const metaByAvatar = new Map<string, {
          characterName: string;
          cardProfile: string;
          hasExternalFrontend: boolean;
        }>();

        for (const { avatar: cardAvatar, card } of resolvedCards) {
          const profile = classifyCardProfile(card);
          const externalFrontend = hasExternalFrontend(card);
          const allowRegex = request.enableRegex ?? (profile.hasCharacterRegex || externalFrontend);
          const allowTavernHelperScripts = request.enableTavernHelperScripts ?? (profile.hasTavernHelperScripts || externalFrontend);

          if (isBatchAll && !allowRegex && !allowTavernHelperScripts) {
            continue;
          }
          if (!allowRegex && !allowTavernHelperScripts) {
            continue;
          }
          targets.push({ avatar: cardAvatar, allowRegex, allowTavernHelperScripts });
          metaByAvatar.set(cardAvatar, {
            characterName: typeof card.name === "string" ? card.name : cardAvatar,
            cardProfile: profile.cardProfile,
            hasExternalFrontend: externalFrontend,
          });
        }

        const batchRes = await ensureCardsRuntimeAllowedBatch(this.http, targets);
        const authorizedCharacters = batchRes.results.map((item) => {
          const meta = metaByAvatar.get(item.avatar);
          return {
            avatar: item.avatar,
            characterName: meta?.characterName ?? item.avatar,
            cardProfile: meta?.cardProfile ?? "standard",
            hasExternalFrontend: meta?.hasExternalFrontend ?? false,
            changed: item.changed,
            regexAllowed: item.regexAllowed,
            tavernHelperScriptAllowed: item.tavernHelperScriptAllowed,
          };
        });

        return {
          ok: true,
          saved: batchRes.changed,
          verified: true,
          reloadRequired: batchRes.changed,
          action: "enable_card_runtime",
          mode: isBatchAll ? "all" : "batch",
          scannedCount,
          changed: batchRes.changed,
          authorizedCount: authorizedCharacters.length,
          authorizedCharacters,
          tavernHelperRenderEnabled: batchRes.tavernHelperRenderEnabled,
          tavernHelperGlobalScriptsEnabled: batchRes.tavernHelperGlobalScriptsEnabled,
        };
      }

      if (!request.avatar || !request.avatar.trim()) {
        throw new NoraRequestError(`avatar is required for character ${request.action}.`, "NORA_AVATAR_REQUIRED");
      }
      const { avatar: safeAvatar, card: existing } = await fetchCharacterCard(this.http, request.avatar);
      const profile = classifyCardProfile(existing);
      const externalFrontend = hasExternalFrontend(existing);
      const allowRegex = request.enableRegex ?? (profile.hasCharacterRegex || externalFrontend);
      const allowTavernHelperScripts = request.enableTavernHelperScripts ?? (profile.hasTavernHelperScripts || externalFrontend);
      const allowRes = await ensureCardRuntimeAllowed(this.http, safeAvatar, {
        allowRegex,
        allowTavernHelperScripts,
      });
      const runtimeReadiness = await inspectCardRuntimeReadiness(this.http, safeAvatar, existing);
      const characterName = typeof existing.name === "string" ? existing.name : safeAvatar;
      return {
        ok: true,
        saved: allowRes.changed,
        verified: true,
        reloadRequired: allowRes.changed,
        action: "enable_card_runtime",
        avatar: safeAvatar,
        characterName,
        cardProfile: profile.cardProfile,
        changed: allowRes.changed,
        regexAllowed: allowRes.regexAllowed,
        tavernHelperScriptAllowed: allowRes.tavernHelperScriptAllowed,
        tavernHelperRenderEnabled: allowRes.tavernHelperRenderEnabled,
        tavernHelperGlobalScriptsEnabled: allowRes.tavernHelperGlobalScriptsEnabled,
        authorizedCount: (allowRegex || allowTavernHelperScripts) ? 1 : 0,
        authorizedCharacters: (allowRegex || allowTavernHelperScripts)
          ? [{
            avatar: safeAvatar,
            characterName,
            cardProfile: profile.cardProfile,
            hasExternalFrontend: externalFrontend,
            changed: allowRes.changed,
            regexAllowed: allowRes.regexAllowed,
            tavernHelperScriptAllowed: allowRes.tavernHelperScriptAllowed,
          }]
          : [],
        runtimeReadiness,
      };
    }

    if (!request.avatar || !request.avatar.trim()) {
      throw new NoraRequestError(`avatar is required for character ${request.action}.`, "NORA_AVATAR_REQUIRED");
    }

    if (request.action === "favorite") {
      if (typeof request.fav !== "boolean") {
        throw new NoraRequestError("fav (boolean) is required for character favorite toggle.", "NORA_CHARACTER_INVALID");
      }
      const res = await this.setCharacterFavoriteInternal(request.avatar, request.fav, "st.character.manage:favorite");
      return {
        ok: true,
        saved: true,
        verified: true,
        reloadRequired: true,
        action: "favorite",
        avatar: res.avatar,
        fav: res.fav,
        preEditSnapshot: res.preEditSnapshot,
      };
    }

    const { avatar: safeAvatar, card: existing } = await fetchCharacterCard(this.http, request.avatar);

    if (request.action === "rename") {
      const newName = String(request.newName ?? "").trim();
      if (!newName) {
        throw new NoraRequestError("newName is required to rename a character.", "NORA_CHARACTER_INVALID");
      }
      const preEditSnapshot = await capturePreEditSnapshot({
        stateRoot: resolveSnapshotStateRoot(this.config),
        domain: "character",
        targetKey: safeAvatar,
        operation: "st.character.manage:rename",
        state: existing,
      });
      const resp = await this.http.post("/api/characters/rename", {
        avatar_url: safeAvatar,
        new_name: newName,
      });
      const newAvatar = isRecord(resp) && typeof resp.avatar === "string" && resp.avatar.trim()
        ? resp.avatar.trim()
        : "";
      if (!newAvatar) {
        throw new NoraRequestError("Character rename did not return the new avatar filename.", "NORA_CHARACTER_VERIFY_FAILED");
      }
      const verify = await this.http.post("/api/characters/get", { avatar_url: newAvatar }).catch(() => null);
      if (!isRecord(verify)) {
        throw new NoraRequestError(`Renamed character '${newAvatar}' failed readback verification.`, "NORA_CHARACTER_VERIFY_FAILED");
      }

      const migratedDomains: string[] = [];
      let groupsUpdated = 0;

      if (newAvatar !== safeAvatar) {
        const oldCharKey = path.parse(safeAvatar).name;
        const newCharKey = path.parse(newAvatar).name;
        const settingsEnvelope = await readStSettings(this.http).catch(() => null);
        if (settingsEnvelope) {
          const settings = structuredClone(settingsEnvelope.settings);
          let settingsChanged = false;

          const ext = isRecord(settings.extension_settings) ? settings.extension_settings : {};
          const replaceInList = (rawList: unknown): { next: string[]; changed: boolean } => {
            const arr = asStringArray(rawList);
            if (!arr.includes(safeAvatar)) return { next: arr, changed: false };
            return {
              next: [...new Set(arr.map((entry) => (entry === safeAvatar ? newAvatar : entry)))],
              changed: true,
            };
          };

          // 1. character_allowed_regex
          const rxRes = replaceInList(ext.character_allowed_regex);
          if (rxRes.changed) {
            ext.character_allowed_regex = rxRes.next;
            settingsChanged = true;
            migratedDomains.push("character_allowed_regex");
          }

          // 2. tavern_helper.script.{enabled,popuped}.characters
          if (isRecord(ext.tavern_helper) && isRecord(ext.tavern_helper.script)) {
            const thScript = ext.tavern_helper.script as Record<string, unknown>;
            let thChanged = false;
            if (isRecord(thScript.enabled)) {
              const enRes = replaceInList(thScript.enabled.characters);
              if (enRes.changed) {
                thScript.enabled.characters = enRes.next;
                thChanged = true;
              }
            }
            if (isRecord(thScript.popuped)) {
              const popRes = replaceInList(thScript.popuped.characters);
              if (popRes.changed) {
                thScript.popuped.characters = popRes.next;
                thChanged = true;
              }
            }
            if (thChanged) {
              settingsChanged = true;
              migratedDomains.push("tavern_helper");
            }
          }

          // 3. tag_map
          if (isRecord(settings.tag_map) && Object.prototype.hasOwnProperty.call(settings.tag_map, safeAvatar)) {
            const oldTags = asStringArray(settings.tag_map[safeAvatar]);
            const existingNewTags = asStringArray(settings.tag_map[newAvatar]);
            settings.tag_map[newAvatar] = [...new Set([...existingNewTags, ...oldTags])];
            delete settings.tag_map[safeAvatar];
            settingsChanged = true;
            migratedDomains.push("tag_map");
          }

          // 4. world_info_settings.world_info.charLore
          if (isRecord(settings.world_info_settings) && isRecord(settings.world_info_settings.world_info)) {
            const wi = settings.world_info_settings.world_info as Record<string, unknown>;
            const currentCharLore = normalizeCharLoreList(wi.charLore);
            let charLoreChanged = false;
            const byName = new Map<string, string[]>();
            for (const entry of currentCharLore) {
              const targetName = (entry.name === oldCharKey || entry.name === safeAvatar) ? newCharKey : entry.name;
              if (targetName !== entry.name) charLoreChanged = true;
              const prev = byName.get(targetName) || [];
              byName.set(targetName, [...new Set([...prev, ...entry.extraBooks])]);
            }
            if (charLoreChanged) {
              wi.charLore = [...byName.entries()].map(([name, extraBooks]) => ({ name, extraBooks }));
              settingsChanged = true;
              migratedDomains.push("charLore");
            }
          }

          // 5. quickReplyV2.characterConfigs (plus legacy charConfig cleanup)
          if (isRecord(ext.quickReplyV2)) {
            const qrV2 = ext.quickReplyV2 as Record<string, unknown>;
            const charConfigs = isRecord(qrV2.characterConfigs) ? { ...qrV2.characterConfigs } : {};
            let qrChanged = false;
            if (isRecord(qrV2.charConfig)) {
              for (const [k, v] of Object.entries(qrV2.charConfig)) {
                const targetKey = k === safeAvatar ? newAvatar : k;
                if (!Object.prototype.hasOwnProperty.call(charConfigs, targetKey) && isRecord(v)) {
                  charConfigs[targetKey] = structuredClone(v);
                }
              }
              delete qrV2.charConfig;
              qrChanged = true;
            }
            if (Object.prototype.hasOwnProperty.call(charConfigs, safeAvatar)) {
              const oldEntry = charConfigs[safeAvatar];
              if (!Object.prototype.hasOwnProperty.call(charConfigs, newAvatar)) {
                charConfigs[newAvatar] = oldEntry;
              }
              delete charConfigs[safeAvatar];
              qrChanged = true;
            }
            if (qrChanged) {
              qrV2.characterConfigs = charConfigs;
              settingsChanged = true;
              migratedDomains.push("quickReplyV2.characterConfigs");
            }
          }

          // 6. character_attachments
          if (isRecord(ext.character_attachments) && Object.prototype.hasOwnProperty.call(ext.character_attachments, safeAvatar)) {
            const oldList = Array.isArray(ext.character_attachments[safeAvatar]) ? ext.character_attachments[safeAvatar] as unknown[] : [];
            const newList = Array.isArray(ext.character_attachments[newAvatar]) ? ext.character_attachments[newAvatar] as unknown[] : [];
            ext.character_attachments[newAvatar] = [...newList, ...oldList];
            delete ext.character_attachments[safeAvatar];
            settingsChanged = true;
            migratedDomains.push("character_attachments");
          }

          // 7. power_user.persona_descriptions[*].connections
          if (isRecord(settings.power_user) && isRecord(settings.power_user.persona_descriptions)) {
            const descs = settings.power_user.persona_descriptions as Record<string, unknown>;
            let connChanged = false;
            for (const descObj of Object.values(descs)) {
              if (!isRecord(descObj) || !Array.isArray(descObj.connections)) continue;
              for (const conn of descObj.connections) {
                if (isRecord(conn) && conn.type === "character" && conn.id === safeAvatar) {
                  conn.id = newAvatar;
                  connChanged = true;
                }
              }
            }
            if (connChanged) {
              settingsChanged = true;
              migratedDomains.push("persona_descriptions.connections");
            }
          }

          if (settingsChanged) {
            settings.extension_settings = ext;
            await saveStSettings(this.http, settings);
          }
        }

        // 8. groups/*.json members & disabled_members via /api/groups/all + /api/groups/edit
        const allGroups = await this.http.post("/api/groups/all", {}).catch(() => null);
        if (Array.isArray(allGroups)) {
          for (const group of allGroups) {
            if (!isRecord(group) || !group.id) continue;
            const members = asStringArray(group.members);
            const disabledMembers = asStringArray(group.disabled_members);
            const hasInMembers = members.includes(safeAvatar);
            const hasInDisabled = disabledMembers.includes(safeAvatar);
            if (!hasInMembers && !hasInDisabled) continue;
            const nextGroup: Record<string, unknown> = {
              ...group,
              ...(hasInMembers ? { members: [...new Set(members.map((m) => (m === safeAvatar ? newAvatar : m)))] } : {}),
              ...(hasInDisabled ? { disabled_members: [...new Set(disabledMembers.map((m) => (m === safeAvatar ? newAvatar : m)))] } : {}),
            };
            await this.http.post("/api/groups/edit", nextGroup);
            groupsUpdated += 1;
          }
          if (groupsUpdated > 0) {
            migratedDomains.push("groups");
          }
        }
      }

      return {
        ok: true,
        saved: true,
        verified: true,
        reloadRequired: true,
        action: "rename",
        previousAvatar: safeAvatar,
        avatar: newAvatar,
        characterName: typeof verify.name === "string" ? verify.name : newName,
        cascadedReferences: {
          migratedDomains,
          groupsUpdated,
        },
        preEditSnapshot,
      };
    }

    if (request.action === "duplicate") {
      const preEditSnapshot = await capturePreEditSnapshot({
        stateRoot: resolveSnapshotStateRoot(this.config),
        domain: "character",
        targetKey: safeAvatar,
        operation: "st.character.manage:duplicate",
        state: existing,
      });
      const resp = await this.http.post("/api/characters/duplicate", {
        avatar_url: safeAvatar,
      });
      const dupAvatar = isRecord(resp) && typeof resp.path === "string" && resp.path.trim()
        ? resp.path.trim()
        : (isRecord(resp) && typeof resp.avatar === "string" ? resp.avatar.trim() : "");
      if (!dupAvatar) {
        throw new NoraRequestError("Character duplicate did not return a new avatar path.", "NORA_CHARACTER_VERIFY_FAILED");
      }
      const verify = await this.http.post("/api/characters/get", { avatar_url: dupAvatar }).catch(() => null);
      if (!isRecord(verify)) {
        throw new NoraRequestError(`Duplicated character '${dupAvatar}' failed readback verification.`, "NORA_CHARACTER_VERIFY_FAILED");
      }
      return {
        ok: true,
        saved: true,
        verified: true,
        reloadRequired: true,
        action: "duplicate",
        sourceAvatar: safeAvatar,
        avatar: dupAvatar,
        characterName: typeof verify.name === "string" ? verify.name : path.parse(dupAvatar).name,
        preEditSnapshot,
      };
    }

    // edit_avatar
    if (!request.avatarFilePath || !request.avatarFilePath.trim()) {
      throw new NoraRequestError("avatarFilePath is required for edit_avatar.", "NORA_AVATAR_INVALID");
    }
    const avatarImage = await this.readValidatedAvatarImage(request.avatarFilePath);
    const preEditSnapshot = await capturePreEditSnapshot({
      stateRoot: resolveSnapshotStateRoot(this.config),
      domain: "character",
      targetKey: safeAvatar,
      operation: "st.character.manage:edit_avatar",
      state: existing,
    });

    const form = new FormData();
    form.set("avatar", new Blob([new Uint8Array(avatarImage.bytes)]), avatarImage.fileName);
    form.set("avatar_url", safeAvatar);
    await this.http.post("/api/characters/edit-avatar", form, { acceptTextOk: true });

    const verify = await this.http.post("/api/characters/get", { avatar_url: safeAvatar }).catch(() => null);
    if (!isRecord(verify)) {
      throw new NoraRequestError(`Character '${safeAvatar}' failed readback verification after avatar update.`, "NORA_CHARACTER_VERIFY_FAILED");
    }

    return {
      ok: true,
      saved: true,
      verified: true,
      reloadRequired: true,
      action: "edit_avatar",
      avatar: safeAvatar,
      characterName: typeof verify.name === "string" ? verify.name : safeAvatar,
      imageBytes: avatarImage.bytes.length,
      preEditSnapshot,
    };
  }
}
