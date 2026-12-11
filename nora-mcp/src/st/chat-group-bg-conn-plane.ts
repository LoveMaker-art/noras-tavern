import fs from "node:fs/promises";
import path from "node:path";
import type { NoraMcpConfig } from "../config.js";
import { NoraRequestError } from "../errors.js";
import { assertNotCredentialPath, assertSafeRelativeSegment, resolveInsideRoot } from "./path-guard.js";
import { redactSecrets } from "./redact.js";
import {
  assertConfirmed,
  atomicWriteExportFile,
  atomicWriteTextFile,
  type HttpSubset,
  isRecord,
  readStSettings,
  saveStSettings,
} from "./st-helpers.js";
import {
  CHAT_COMPLETION_SOURCE_CONFIG,
  type ConnectionProbeOptions,
  configureConnection as configureStConnection,
  listConnectionSecrets as listStConnectionSecrets,
  manageConnectionProfile as manageStConnectionProfile,
  validateSafeEndpointUrl,
} from "./connection-config.js";

const ALLOWED_BG_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif"]);
const MAX_BG_BYTES = 12 * 1024 * 1024;

const SOURCE_MODEL_KEY_MAP: Readonly<Record<string, string>> = Object.freeze({
  ...Object.fromEntries(
    Object.values(CHAT_COMPLETION_SOURCE_CONFIG).map((cfg) => [cfg.source, cfg.modelKey]),
  ),
  // Read-only compatibility for Vertex AI (not an API-key source in CHAT_COMPLETION_SOURCE_CONFIG)
  vertexai: "vertexai_model",
});

function buildBackgroundUrl(fileName: string): string {
  return `url("backgrounds/${encodeURIComponent(fileName)}")`;
}

function extractActiveBackgroundName(settings: Record<string, unknown>): string | null {
  if (isRecord(settings.background) && typeof settings.background.name === "string" && settings.background.name.trim()) {
    return settings.background.name.trim();
  }
  if (typeof settings.background_all === "string" && settings.background_all.trim()) {
    return settings.background_all.trim();
  }
  return null;
}

function formatJsonlAsPlainText(raw: string): string {
  const lines = raw.split(/\r?\n/);
  let buffer = "";
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const data = JSON.parse(trimmed);
      if (!isRecord(data) || data.is_system) continue;
      if (typeof data.mes === "string" && data.mes) {
        const name = typeof data.name === "string" ? data.name : "";
        const extra = isRecord(data.extra) ? data.extra : null;
        const displayText = extra && typeof extra.display_text === "string" ? extra.display_text : data.mes;
        const message = displayText.replace(/\r?\n/g, "\n");
        buffer += `${name}: ${message}\n\n`;
      }
    } catch {
      // Ignore unparseable/partial line safely
    }
  }
  return buffer;
}

type ConfigSubset = Pick<NoraMcpConfig, "stateRoot" | "userDataRoot" | "uploadRoot">;

function ensureJsonlName(raw: string, label: string): string {
  const safe = assertSafeRelativeSegment(raw.trim(), label);
  return safe.toLowerCase().endsWith(".jsonl") ? safe : `${safe}.jsonl`;
}

export class StChatGroupBgConnPlane {
  constructor(
    private readonly config: ConfigSubset,
    private readonly http: HttpSubset,
    private readonly connectionOptions?: ConnectionProbeOptions,
  ) {}

  private async resolveChatLocation(options: {
    avatar?: string;
    chatFile: string;
    isGroup?: boolean;
    mustExist?: boolean;
  }): Promise<{ folder: string; fileName: string; fullPath: string; avatarUrl: string }> {
    const fileName = ensureJsonlName(options.chatFile, "chatFile");
    if (options.isGroup) {
      const folder = path.join(this.config.userDataRoot, "group chats");
      await fs.mkdir(folder, { recursive: true });
      const fullPath = await resolveInsideRoot(folder, fileName, {
        mustExist: options.mustExist !== false,
        rejectSymlinkLeaf: true,
      });
      return { folder, fileName, fullPath, avatarUrl: "" };
    }
    if (!options.avatar || !options.avatar.trim()) {
      throw new NoraRequestError("avatar is required for non-group chats.", "NORA_AVATAR_REQUIRED");
    }
    const avatarUrl = assertSafeRelativeSegment(options.avatar.trim(), "avatar");
    const charDirName = assertSafeRelativeSegment(avatarUrl.replace(/\.png$/i, ""), "character folder");
    const chatsRoot = path.join(this.config.userDataRoot, "chats");
    const folder = await resolveInsideRoot(chatsRoot, charDirName, { rejectSymlinkLeaf: true });
    const fullPath = await resolveInsideRoot(folder, fileName, {
      mustExist: options.mustExist !== false,
      rejectSymlinkLeaf: true,
    });
    return { folder, fileName, fullPath, avatarUrl };
  }

  async manageChat(request: {
    action: "rename" | "export" | "delete";
    avatar?: string;
    chatFile: string;
    newName?: string;
    format?: "jsonl" | "txt";
    isGroup?: boolean;
    confirm?: boolean;
  }): Promise<Record<string, unknown>> {
    assertConfirmed(request.confirm);
    const isGroup = request.isGroup === true;
    const loc = await this.resolveChatLocation({
      avatar: request.avatar,
      chatFile: request.chatFile,
      isGroup,
      mustExist: true,
    });

    if (request.action === "rename") {
      if (!request.newName || !request.newName.trim()) {
        throw new NoraRequestError("newName is required for chat rename.", "NORA_CHAT_RENAME_INVALID");
      }
      const nextFile = ensureJsonlName(request.newName, "newName");
      const targetPath = await resolveInsideRoot(loc.folder, nextFile, { mustExist: false, rejectSymlinkLeaf: true });
      if (isGroup) {
        if (nextFile !== loc.fileName) {
          const targetExists = await fs.access(targetPath).then(() => true, () => false);
          if (targetExists) {
            throw new NoraRequestError(`Group chat '${nextFile}' already exists.`, "NORA_CHAT_RENAME_CONFLICT");
          }
          await fs.rename(loc.fullPath, targetPath);
          const oldChatId = path.parse(loc.fileName).name;
          const newChatId = path.parse(nextFile).name;
          const allGroups = await this.http.post("/api/groups/all", {}).catch(() => null);
          if (Array.isArray(allGroups)) {
            for (const item of allGroups) {
              if (!isRecord(item) || !item.id) continue;
              const matchesCurrent = item.chat_id === oldChatId;
              const hasInChats = Array.isArray(item.chats) && item.chats.includes(oldChatId);
              if (!matchesCurrent && !hasInChats) continue;
              const updatedGroup: Record<string, unknown> = {
                ...item,
                ...(matchesCurrent ? { chat_id: newChatId } : {}),
                ...(hasInChats
                  ? { chats: (item.chats as unknown[]).map((entry) => (entry === oldChatId ? newChatId : entry)) }
                  : {}),
              };
              await this.http.post("/api/groups/edit", updatedGroup);
            }
          }
        }
      } else {
        await this.http.post("/api/chats/rename", {
          is_group: false,
          avatar_url: loc.avatarUrl,
          original_file: loc.fileName,
          renamed_file: nextFile,
        });
      }
      const exists = await fs.access(targetPath).then(() => true, () => false);
      if (!exists) {
        throw new NoraRequestError("Renamed chat file could not be verified on disk.", "NORA_CHAT_VERIFY_FAILED");
      }
      return {
        ok: true,
        saved: true,
        verified: true,
        reloadRequired: true,
        action: "rename",
        ...(isGroup ? { isGroup: true } : {}),
        previousFile: loc.fileName,
        chatFile: nextFile,
      };
    }

    if (request.action === "export") {
      const format = request.format || "jsonl";
      const base = path.parse(loc.fileName).name;
      const exportFileName = `${base}-${Date.now()}.${format}`;
      let content: string;
      if (isGroup) {
        const raw = await fs.readFile(loc.fullPath, "utf8");
        content = format === "txt" ? formatJsonlAsPlainText(raw) : raw;
      } else {
        const resp = await this.http.post("/api/chats/export", {
          is_group: false,
          avatar_url: loc.avatarUrl,
          file: loc.fileName,
          exportfilename: exportFileName,
          format,
        });
        content = isRecord(resp) && typeof resp.result === "string"
          ? resp.result
          : await fs.readFile(loc.fullPath, "utf8");
      }
      const written = await atomicWriteExportFile(this.config.stateRoot, exportFileName, content);
      return {
        ok: true,
        saved: true,
        reloadRequired: false,
        action: "export",
        ...(isGroup ? { isGroup: true } : {}),
        chatFile: loc.fileName,
        format,
        exportPath: written.exportPath,
        bytes: written.bytes,
        sha256: written.sha256,
      };
    }

    // delete
    if (isGroup) {
      await this.http.post("/api/chats/group/delete", { id: path.parse(loc.fileName).name }, { acceptTextOk: true });
    } else {
      await this.http.post("/api/chats/delete", { avatar_url: loc.avatarUrl, chatfile: loc.fileName }, { acceptTextOk: true });
    }
    const stillExists = await fs.access(loc.fullPath).then(() => true, () => false);
    if (stillExists) {
      throw new NoraRequestError("Deleted chat file still exists on disk.", "NORA_CHAT_VERIFY_FAILED");
    }
    return {
      ok: true,
      saved: true,
      deleted: true,
      reloadRequired: true,
      action: "delete",
      chatFile: loc.fileName,
    };
  }

  async authorsNote(request: {
    action: "get" | "update";
    avatar?: string;
    chatFile: string;
    isGroup?: boolean;
    prompt?: string;
    depth?: number;
    interval?: number;
    position?: number;
    role?: number;
    confirm?: boolean;
  }): Promise<Record<string, unknown>> {
    if (request.action === "update") {
      assertConfirmed(request.confirm);
    }
    const loc = await this.resolveChatLocation({
      avatar: request.avatar,
      chatFile: request.chatFile,
      isGroup: request.isGroup === true,
      mustExist: true,
    });

    const raw = await fs.readFile(loc.fullPath, "utf8");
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
    const extractNote = (m: Record<string, unknown>) => ({
      prompt: typeof m.note_prompt === "string" ? m.note_prompt : "",
      depth: typeof m.note_depth === "number" ? m.note_depth : 4,
      interval: typeof m.note_interval === "number" ? m.note_interval : 1,
      position: typeof m.note_position === "number" ? m.note_position : 1,
      role: typeof m.note_role === "number" ? m.note_role : 0,
    });

    if (request.action === "get") {
      return {
        ok: true,
        readOnly: true,
        chatFile: loc.fileName,
        note: extractNote(meta),
      };
    }

    if (
      request.prompt === undefined
      && request.depth === undefined
      && request.interval === undefined
      && request.position === undefined
      && request.role === undefined
    ) {
      throw new NoraRequestError("Provide at least one Author's Note field to update.", "NORA_AUTHORS_NOTE_EMPTY");
    }

    if (request.prompt !== undefined) meta.note_prompt = request.prompt;
    if (request.depth !== undefined) meta.note_depth = request.depth;
    if (request.interval !== undefined) meta.note_interval = request.interval;
    if (request.position !== undefined) meta.note_position = request.position;
    if (request.role !== undefined) meta.note_role = request.role;

    const nextHeader = { ...header, chat_metadata: meta };
    const nextLines = [JSON.stringify(nextHeader), ...lines.slice(1)];
    const nextContent = nextLines.join("\n") + (hasTrailingNewline && !nextLines.join("\n").endsWith("\n") ? "\n" : "");
    await atomicWriteTextFile(loc.fullPath, nextContent, 0o644);

    // Readback verify header line
    const reread = await fs.readFile(loc.fullPath, "utf8");
    const firstLine = reread.split(/\r?\n/, 1)[0];
    const verifiedHeader = JSON.parse(firstLine) as Record<string, unknown>;
    const verifiedMeta = isRecord(verifiedHeader.chat_metadata) ? verifiedHeader.chat_metadata : {};
    const verifiedNote = extractNote(verifiedMeta);
    if (request.prompt !== undefined && verifiedNote.prompt !== request.prompt) {
      throw new NoraRequestError("Author's Note failed readback verification.", "NORA_CHAT_VERIFY_FAILED");
    }

    return {
      ok: true,
      saved: true,
      verified: true,
      reloadRequired: true,
      chatFile: loc.fileName,
      note: verifiedNote,
    };
  }

  async listGroups(): Promise<Record<string, unknown>> {
    const groups = await this.http.post("/api/groups/all", {});
    if (!Array.isArray(groups)) {
      throw new NoraRequestError("Groups endpoint returned an invalid response.", "NORA_INVALID_RESPONSE");
    }
    const items = groups.filter(isRecord).map((g) => ({
      id: String(g.id || ""),
      name: String(g.name || ""),
      members: Array.isArray(g.members) ? g.members : [],
      disabledMembers: Array.isArray(g.disabled_members) ? g.disabled_members : [],
      activationStrategy: g.activation_strategy ?? 0,
      generationMode: g.generation_mode ?? 0,
      allowSelfResponses: Boolean(g.allow_self_responses),
      autoModeDelay: g.auto_mode_delay ?? 5,
    }));
    return {
      ok: true,
      readOnly: true,
      count: items.length,
      groups: items,
    };
  }

  async upsertGroup(request: {
    id?: string;
    name: string;
    members: string[];
    activationStrategy?: number;
    generationMode?: number;
    allowSelfResponses?: boolean;
    disabledMembers?: string[];
    autoModeDelay?: number;
    confirm?: boolean;
  }): Promise<Record<string, unknown>> {
    assertConfirmed(request.confirm);
    const safeMembers = request.members.map((m) => assertSafeRelativeSegment(m.trim(), "member avatar"));
    const safeDisabled = (request.disabledMembers || []).map((m) => assertSafeRelativeSegment(m.trim(), "disabled member"));

    let created = false;
    let targetId = "";

    if (!request.id) {
      created = true;
      const resp = await this.http.post("/api/groups/create", {
        name: request.name.trim(),
        members: safeMembers,
        activation_strategy: request.activationStrategy ?? 0,
        generation_mode: request.generationMode ?? 0,
        allow_self_responses: Boolean(request.allowSelfResponses),
        disabled_members: safeDisabled,
        auto_mode_delay: request.autoModeDelay ?? 5,
      });
      if (!isRecord(resp) || !resp.id) {
        throw new NoraRequestError("Group creation failed.", "NORA_GROUP_CREATE_FAILED");
      }
      targetId = String(resp.id);
    } else {
      targetId = assertSafeRelativeSegment(request.id.trim(), "group id");
      const all = await this.http.post("/api/groups/all", {});
      if (!Array.isArray(all)) {
        throw new NoraRequestError("Groups endpoint returned an invalid response.", "NORA_INVALID_RESPONSE");
      }
      const existing = all.find((item) => isRecord(item) && String(item.id || "") === targetId) as Record<string, unknown> | undefined;
      if (!existing) {
        throw new NoraRequestError(`Group '${targetId}' not found.`, "NORA_GROUP_NOT_FOUND");
      }
      const merged = {
        ...existing,
        id: targetId,
        name: request.name.trim(),
        members: safeMembers,
        ...(request.activationStrategy !== undefined ? { activation_strategy: request.activationStrategy } : {}),
        ...(request.generationMode !== undefined ? { generation_mode: request.generationMode } : {}),
        ...(request.allowSelfResponses !== undefined ? { allow_self_responses: request.allowSelfResponses } : {}),
        ...(request.disabledMembers !== undefined ? { disabled_members: safeDisabled } : {}),
        ...(request.autoModeDelay !== undefined ? { auto_mode_delay: request.autoModeDelay } : {}),
      };
      await this.http.post("/api/groups/edit", merged);
    }

    const after = await this.http.post("/api/groups/all", {});
    const verified = Array.isArray(after)
      ? (after.find((item) => isRecord(item) && String(item.id || "") === targetId) as Record<string, unknown> | undefined)
      : undefined;
    if (!verified) {
      throw new NoraRequestError("Group failed readback verification.", "NORA_GROUP_VERIFY_FAILED");
    }

    return {
      ok: true,
      saved: true,
      verified: true,
      reloadRequired: true,
      created,
      group: verified,
    };
  }

  async deleteGroup(request: { id: string; confirm?: boolean }): Promise<Record<string, unknown>> {
    assertConfirmed(request.confirm);
    const targetId = assertSafeRelativeSegment(request.id.trim(), "group id");
    await this.http.post("/api/groups/delete", { id: targetId }, { acceptTextOk: true });

    const after = await this.http.post("/api/groups/all", {});
    if (Array.isArray(after) && after.some((item) => isRecord(item) && String(item.id || "") === targetId)) {
      throw new NoraRequestError(`Group '${targetId}' still exists after deletion.`, "NORA_GROUP_VERIFY_FAILED");
    }

    return {
      ok: true,
      saved: true,
      deleted: true,
      reloadRequired: true,
      id: targetId,
    };
  }

  async listBackgrounds(): Promise<Record<string, unknown>> {
    const resp = await this.http.post("/api/backgrounds/all", {});
    let backgrounds: string[] = [];
    if (Array.isArray(resp)) {
      backgrounds = resp.filter((item): item is string => typeof item === "string");
    } else if (isRecord(resp) && Array.isArray(resp.images)) {
      backgrounds = resp.images
        .map((item) => (typeof item === "string" ? item : (isRecord(item) && typeof item.filename === "string" ? item.filename : "")))
        .filter(Boolean);
    }
    backgrounds.sort();

    const { settings } = await readStSettings(this.http);
    const activeBackground = extractActiveBackgroundName(settings);

    return {
      ok: true,
      readOnly: true,
      count: backgrounds.length,
      activeBackground,
      backgrounds,
    };
  }

  async manageBackground(request: {
    action: "import" | "set_default" | "delete";
    filePath?: string;
    name?: string;
    confirm?: boolean;
  }): Promise<Record<string, unknown>> {
    assertConfirmed(request.confirm);

    if (request.action === "import") {
      if (!request.filePath || !request.filePath.trim()) {
        throw new NoraRequestError("filePath is required for background import.", "NORA_BACKGROUND_INVALID");
      }
      assertNotCredentialPath(request.filePath);
      const resolved = await resolveInsideRoot(this.config.uploadRoot, request.filePath, {
        rejectSymlinkLeaf: true,
        code: "NORA_IMPORT_PATH_DENIED",
      });
      const ext = path.extname(resolved).toLowerCase();
      if (!ALLOWED_BG_EXTENSIONS.has(ext)) {
        throw new NoraRequestError("Background image must be PNG, JPEG, WebP, or GIF.", "NORA_BACKGROUND_INVALID");
      }
      const stat = await fs.stat(resolved);
      if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_BG_BYTES) {
        throw new NoraRequestError("Background image must be a regular file up to 12 MiB.", "NORA_BACKGROUND_INVALID");
      }
      const bytes = await fs.readFile(resolved);
      const safeFileName = assertSafeRelativeSegment(path.basename(resolved), "background filename");
      const form = new FormData();
      form.set("avatar", new Blob([new Uint8Array(bytes)]), safeFileName);
      const uploaded = await this.http.post("/api/backgrounds/upload", form, { acceptTextOk: true });
      const returnedName = isRecord(uploaded) && typeof uploaded.text === "string" && uploaded.text.trim()
        ? uploaded.text.trim()
        : safeFileName;

      const listAfter = await this.listBackgrounds();
      const bgs = Array.isArray(listAfter.backgrounds) ? listAfter.backgrounds : [];
      if (!bgs.includes(returnedName)) {
        throw new NoraRequestError("Imported background was not found on readback.", "NORA_BACKGROUND_VERIFY_FAILED");
      }
      return {
        ok: true,
        saved: true,
        verified: true,
        reloadRequired: true,
        action: "import",
        name: returnedName,
      };
    }

    const safeName = assertSafeRelativeSegment(String(request.name || "").trim(), "background name");
    if (request.action === "set_default") {
      const list = await this.listBackgrounds();
      const bgs = Array.isArray(list.backgrounds) ? list.backgrounds : [];
      if (!bgs.includes(safeName)) {
        throw new NoraRequestError(`Background '${safeName}' does not exist.`, "NORA_BACKGROUND_NOT_FOUND");
      }
      const { settings } = await readStSettings(this.http);
      const currentBg = isRecord(settings.background) ? settings.background : {};
      const expectedUrl = buildBackgroundUrl(safeName);
      const nextBackground: Record<string, unknown> = {
        fitting: "classic",
        ...currentBg,
        name: safeName,
        url: expectedUrl,
      };
      await saveStSettings(this.http, {
        ...settings,
        background: nextBackground,
      });
      const after = await readStSettings(this.http);
      const afterBg = isRecord(after.settings.background) ? after.settings.background : {};
      if (afterBg.name !== safeName || afterBg.url !== expectedUrl) {
        throw new NoraRequestError("Default background update failed readback verification.", "NORA_SETTINGS_VERIFY_FAILED");
      }
      return {
        ok: true,
        saved: true,
        verified: true,
        reloadRequired: true,
        action: "set_default",
        name: safeName,
        url: expectedUrl,
        background: afterBg,
      };
    }

    // delete
    await this.http.post("/api/backgrounds/delete", { bg: safeName }, { acceptTextOk: true });
    const listAfter = await this.listBackgrounds();
    const bgsAfter = Array.isArray(listAfter.backgrounds) ? listAfter.backgrounds : [];
    if (bgsAfter.includes(safeName)) {
      throw new NoraRequestError(`Background '${safeName}' still exists after deletion.`, "NORA_BACKGROUND_VERIFY_FAILED");
    }
    return {
      ok: true,
      saved: true,
      deleted: true,
      reloadRequired: true,
      action: "delete",
      name: safeName,
    };
  }

  async getConnection(): Promise<Record<string, unknown>> {
    const { settings } = await readStSettings(this.http);
    const oai = isRecord(settings.oai_settings) ? settings.oai_settings : {};
    const extSettings = isRecord(settings.extension_settings) ? settings.extension_settings : {};
    const connMgr = isRecord(extSettings.connectionManager) ? extSettings.connectionManager : {};

    const mainApi = typeof settings.main_api === "string" ? settings.main_api : "openai";
    const chatCompletionSource = typeof oai.chat_completion_source === "string" ? oai.chat_completion_source : "openai";
    const modelField = SOURCE_MODEL_KEY_MAP[chatCompletionSource] || "openai_model";
    const activeModel = typeof oai[modelField] === "string" ? oai[modelField] : null;
    const rawCustomUrl = typeof oai.custom_url === "string" ? oai.custom_url : "";
    const customUrl = rawCustomUrl ? redactSecrets(rawCustomUrl) : null;
    const selectedProxy = isRecord(settings.selected_proxy) && typeof settings.selected_proxy.name === "string"
      ? settings.selected_proxy.name
      : (typeof settings.selected_proxy === "string" ? settings.selected_proxy : "");
    const activeConnectionProfile = typeof connMgr.selectedProfile === "string" && connMgr.selectedProfile
      ? connMgr.selectedProfile
      : null;

    const rawProfiles = Array.isArray(connMgr.profiles) ? connMgr.profiles.filter(isRecord) : [];
    const connectionProfiles = rawProfiles.map((p) => ({
      id: typeof p.id === "string" ? p.id : "",
      name: typeof p.name === "string" ? p.name : "",
      mode: typeof p.mode === "string" ? p.mode : "",
      api: typeof p.api === "string" ? p.api : "",
      model: typeof p.model === "string" ? p.model : "",
      preset: typeof p.preset === "string" ? p.preset : "",
      apiUrl: typeof p["api-url"] === "string" ? redactSecrets(p["api-url"]) : null,
    }));

    return {
      ok: true,
      readOnly: true,
      secretsExcluded: true,
      mainApi,
      chatCompletionSource,
      activeModel,
      customUrl,
      selectedProxy,
      activeConnectionProfile,
      connectionProfiles,
    };
  }

  async updateConnection(request: {
    mainApi?: string;
    chatCompletionSource?: string;
    model?: string;
    customUrl?: string;
    selectedProxy?: string;
    profileName?: string;
    profileId?: string;
    confirm?: boolean;
  }): Promise<Record<string, unknown>> {
    assertConfirmed(request.confirm);

    const { settings } = await readStSettings(this.http);
    const nextSettings: Record<string, unknown> = { ...settings };
    const nextOai: Record<string, unknown> = isRecord(settings.oai_settings) ? { ...settings.oai_settings } : {};
    const updatedFields: string[] = [];
    const pushUpdated = (field: string) => {
      if (!updatedFields.includes(field)) updatedFields.push(field);
    };

    let matchedProfile: Record<string, unknown> | null = null;
    if (request.profileName !== undefined || request.profileId !== undefined) {
      const extSettings = isRecord(settings.extension_settings) ? { ...settings.extension_settings } : {};
      const connMgr = isRecord(extSettings.connectionManager) ? { ...extSettings.connectionManager } : {};
      const profiles = Array.isArray(connMgr.profiles) ? connMgr.profiles.filter(isRecord) : [];
      const wantId = request.profileId?.trim() || "";
      const wantName = request.profileName?.trim() || "";
      const matches = profiles.filter((p) =>
        (wantId && String(p.id || "") === wantId)
        || (!wantId && wantName && String(p.name || "") === wantName),
      );
      if (matches.length === 0 || typeof matches[0].id !== "string") {
        throw new NoraRequestError("Requested Connection Profile was not found.", "NORA_CONNECTION_PROFILE_NOT_FOUND");
      }
      if (matches.length > 1) {
        throw new NoraRequestError(
          "Multiple Connection Profiles match that name; specify profileId instead.",
          "NORA_CONNECTION_PROFILE_AMBIGUOUS",
        );
      }
      matchedProfile = matches[0];
      connMgr.selectedProfile = matchedProfile.id;
      extSettings.connectionManager = connMgr;
      nextSettings.extension_settings = extSettings;
      pushUpdated("activeConnectionProfile");

      // Sync non-secret runtime fields from the selected profile before applying explicit overrides
      const profileMode = typeof matchedProfile.mode === "string" ? matchedProfile.mode.trim().toLowerCase() : "";
      const profileApi = typeof matchedProfile.api === "string" ? matchedProfile.api.trim().toLowerCase() : "";
      const profileModel = typeof matchedProfile.model === "string" ? matchedProfile.model.trim() : "";
      const profileApiUrl = typeof matchedProfile["api-url"] === "string" ? matchedProfile["api-url"].trim() : "";

      if (profileMode === "cc" || !profileMode) {
        nextSettings.main_api = "openai";
        pushUpdated("mainApi");
      }
      if (profileApi) {
        nextOai.chat_completion_source = profileApi;
        pushUpdated("chatCompletionSource");
        const profileSourceCfg = CHAT_COMPLETION_SOURCE_CONFIG[profileApi];
        if (profileModel) {
          const modelKey = SOURCE_MODEL_KEY_MAP[profileApi] || "custom_model";
          nextOai[modelKey] = profileModel;
          pushUpdated(`model(${modelKey})`);
        }
        if (profileApiUrl) {
          const safeUrl = validateSafeEndpointUrl(profileApiUrl, this.connectionOptions);
          if (profileApi === "custom") {
            nextOai.custom_url = safeUrl;
            pushUpdated("customUrl");
          } else if (profileSourceCfg?.supportsReverseProxy) {
            nextOai.reverse_proxy = safeUrl;
            pushUpdated("reverseProxy");
          }
        } else if (profileSourceCfg?.supportsReverseProxy) {
          nextOai.reverse_proxy = "";
          pushUpdated("reverseProxy");
        }
      }
    }

    if (request.mainApi !== undefined) {
      nextSettings.main_api = request.mainApi.trim();
      pushUpdated("mainApi");
    }

    const effectiveSource = request.chatCompletionSource !== undefined
      ? request.chatCompletionSource.trim()
      : (typeof nextOai.chat_completion_source === "string" ? nextOai.chat_completion_source : "openai");

    if (request.chatCompletionSource !== undefined) {
      nextOai.chat_completion_source = effectiveSource;
      pushUpdated("chatCompletionSource");
    }

    if (request.model !== undefined) {
      const modelKey = SOURCE_MODEL_KEY_MAP[effectiveSource] || "custom_model";
      nextOai[modelKey] = request.model.trim();
      pushUpdated(`model(${modelKey})`);
    }

    if (request.customUrl !== undefined) {
      nextOai.custom_url = request.customUrl === "" ? "" : validateSafeEndpointUrl(request.customUrl, this.connectionOptions);
      pushUpdated("customUrl");
    }

    let expectedProxyName: string | null = null;
    if (request.selectedProxy !== undefined) {
      if (typeof request.selectedProxy !== "string") {
        throw new NoraRequestError("selectedProxy must be a proxy preset name string.", "NORA_CONNECTION_PROXY_INVALID");
      }
      const wantedProxy = request.selectedProxy.trim();
      const rawProxies = Array.isArray(settings.proxies) ? settings.proxies.filter(isRecord) : [];
      if (!wantedProxy || wantedProxy.toLowerCase() === "none") {
        const noneEntry = rawProxies.find((p) => typeof p.name === "string" && p.name.toLowerCase() === "none");
        nextSettings.selected_proxy = noneEntry
          ? {
            ...noneEntry,
            name: String(noneEntry.name),
            url: typeof noneEntry.url === "string" ? noneEntry.url : "",
            password: typeof noneEntry.password === "string" ? noneEntry.password : "",
          }
          : { name: "None", url: "", password: "" };
        expectedProxyName = String((nextSettings.selected_proxy as Record<string, unknown>).name);
      } else {
        const matchedProxy = rawProxies.find((p) => typeof p.name === "string" && p.name === wantedProxy);
        if (!matchedProxy) {
          throw new NoraRequestError(
            `Proxy preset '${wantedProxy}' was not found in settings.proxies.`,
            "NORA_CONNECTION_PROXY_NOT_FOUND",
          );
        }
        nextSettings.selected_proxy = {
          ...matchedProxy,
          name: String(matchedProxy.name),
          url: typeof matchedProxy.url === "string" ? matchedProxy.url : "",
          password: typeof matchedProxy.password === "string" ? matchedProxy.password : "",
        };
        expectedProxyName = String(matchedProxy.name);
      }
      pushUpdated("selectedProxy");
    }

    if (updatedFields.length === 0) {
      throw new NoraRequestError("Provide at least one non-secret connection field to update.", "NORA_CONNECTION_UPDATE_EMPTY");
    }

    nextSettings.oai_settings = nextOai;
    await saveStSettings(this.http, nextSettings);

    const after = await this.getConnection();
    if (request.chatCompletionSource !== undefined && after.chatCompletionSource !== effectiveSource) {
      throw new NoraRequestError("Connection source update failed readback verification.", "NORA_SETTINGS_VERIFY_FAILED");
    }
    if (matchedProfile && after.activeConnectionProfile !== matchedProfile.id) {
      throw new NoraRequestError("Connection Profile selection failed readback verification.", "NORA_SETTINGS_VERIFY_FAILED");
    }
    if (expectedProxyName !== null && after.selectedProxy !== expectedProxyName) {
      throw new NoraRequestError("Selected proxy update failed readback verification.", "NORA_SETTINGS_VERIFY_FAILED");
    }

    return {
      ok: true,
      saved: true,
      verified: true,
      reloadRequired: true,
      secretsExcluded: true,
      updatedFields,
      connection: after,
    };
  }

  async listConnectionSecrets(request?: { source?: string }): Promise<Record<string, unknown>> {
    return listStConnectionSecrets(this.http, request);
  }

  async configureConnection(request: {
    source: string;
    apiKey: string;
    model: string;
    customUrl?: string;
    profileName?: string;
    secretLabel?: string;
    preset?: string;
    forceSave?: boolean;
    confirm?: boolean;
  }): Promise<Record<string, unknown>> {
    return configureStConnection(this.http, request, this.connectionOptions);
  }

  async manageConnectionProfile(request: {
    action: "switch" | "delete";
    profileName?: string;
    profileId?: string;
    source?: string;
    secretId?: string;
    secretLabel?: string;
    deleteSecret?: boolean;
    confirm?: boolean;
  }): Promise<Record<string, unknown>> {
    return manageStConnectionProfile(this.http, request, this.connectionOptions);
  }
}
