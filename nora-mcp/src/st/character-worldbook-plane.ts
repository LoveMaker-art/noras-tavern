import fs from "node:fs/promises";
import path from "node:path";
import type { NoraMcpConfig } from "../config.js";
import { NoraRequestError } from "../errors.js";
import { assertNotCredentialPath, assertSafeRelativeSegment, resolveInsideRoot } from "./path-guard.js";
import {
  asStringArray,
  assertConfirmed,
  assertNoSensitiveFields,
  atomicWriteExportFile,
  capturePreEditSnapshot,
  type HttpSubset,
  isRecord,
  readStSettings,
  resolveSnapshotStateRoot,
  saveStSettings,
} from "./st-helpers.js";

const MAX_WORLDBOOK_IMPORT_BYTES = 10 * 1024 * 1024;

type ConfigSubset = Pick<NoraMcpConfig, "stateRoot" | "userDataRoot" | "uploadRoot">;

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
  return next;
}

function normalizeEntriesObject(input: unknown): Record<string, Record<string, unknown>> {
  const result: Record<string, Record<string, unknown>> = {};
  if (Array.isArray(input)) {
    input.forEach((item, index) => {
      if (!isRecord(item)) return;
      const uid = typeof item.uid === "number" && Number.isInteger(item.uid) && item.uid >= 0 ? item.uid : index;
      result[String(uid)] = { ...defaultWorldbookEntry(uid), ...item, uid };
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
      result[String(uid)] = { ...defaultWorldbookEntry(uid), ...item, uid };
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
    const avatar = assertSafeRelativeSegment(request.avatar, "avatar");

    const existing = await this.http.post("/api/characters/get", { avatar_url: avatar });
    if (!isRecord(existing)) {
      throw new NoraRequestError(`Character '${avatar}' not found.`, "NORA_CHARACTER_NOT_FOUND");
    }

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

    if (request.extensions !== undefined) {
      assertNoSensitiveFields(request.extensions, "extensions");
      Object.assign(extPatch, request.extensions);
      updatedFields.push("extensions");
    }

    if (updatedFields.length === 0) {
      throw new NoraRequestError("At least one character field must be provided for update.", "NORA_CHARACTER_UPDATE_EMPTY");
    }

    if (Object.keys(extPatch).length > 0) {
      dataPatch.extensions = extPatch;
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
      const afterExts = isRecord(afterData.extensions) ? afterData.extensions : {};
      const afterDp = isRecord(afterExts.depth_prompt) ? afterExts.depth_prompt : {};
      if (afterDp.prompt !== request.depthPrompt.prompt) {
        throw new NoraRequestError("Character depthPrompt failed readback verification.", "NORA_CHARACTER_VERIFY_FAILED");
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
      preEditSnapshot,
    };
  }

  async deleteCharacter(request: { avatar: string; deleteChats?: boolean; confirm?: boolean }): Promise<Record<string, unknown>> {
    assertConfirmed(request.confirm);
    const avatar = assertSafeRelativeSegment(request.avatar, "avatar");
    const deleteChats = request.deleteChats === true;

    const existing = await this.http.post("/api/characters/get", { avatar_url: avatar });
    if (!isRecord(existing)) {
      throw new NoraRequestError(`Character '${avatar}' not found.`, "NORA_CHARACTER_NOT_FOUND");
    }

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
    const avatar = assertSafeRelativeSegment(request.avatar, "avatar");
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
    const written = await atomicWriteExportFile(this.config.stateRoot, finalName, bytes);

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
    name: string;
    entries?: WorldbookEntryInput[] | Record<string, WorldbookEntryInput>;
    importFilePath?: string;
    overwrite?: boolean;
    confirm?: boolean;
  }): Promise<Record<string, unknown>> {
    assertConfirmed(request.confirm);
    const safeName = assertSafeRelativeSegment(request.name.trim(), "worldbook name");

    const existingNames = await this.listWorldbookNames();
    if (!request.overwrite && existingNames.some((item) => item.toLowerCase() === safeName.toLowerCase())) {
      throw new NoraRequestError(`Worldbook '${safeName}' already exists.`, "NORA_WORLDBOOK_EXISTS");
    }

    let entries: Record<string, Record<string, unknown>> = {};
    if (request.importFilePath) {
      assertNotCredentialPath(request.importFilePath);
      const resolved = await resolveInsideRoot(this.config.uploadRoot, request.importFilePath, {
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
}
