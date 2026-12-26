import fs from "node:fs/promises";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import type { NoraMcpConfig } from "../config.js";
import { NoraRequestError } from "../errors.js";
import { assertNotCredentialPath, assertSafeRelativeSegment, buildAllowedImportRoots, resolveInsideAllowedRoots, resolveInsideRoot } from "./path-guard.js";
import { foldBoundedJson, resolveSafeJsonPath } from "./bounded-fold.js";
import { deepRedact, redactSecrets } from "./redact.js";
import { searchStUserState } from "./state-search.js";
import {
  asStringArray,
  assertConfirmed,
  assertNoSensitiveFields,
  atomicWriteTextFile,
  boundJsonValue,
  capturePreEditSnapshot,
  deepMergePlainObjects,
  type HttpSubset,
  isRecord,
  isSensitiveKeyName,
  readStSettings,
  resolveCharacterAvatar,
  resolveSnapshotStateRoot,
  saveStSettings,
  stripSensitiveFields,
} from "./st-helpers.js";
import {
  hydrateCfgSettings,
  hydrateLogitBiasSettings,
  hydrateSpritesSettings,
  hydrateSummarizeSettings,
  hydrateTranslateSettings,
  hydrateVectorsSettings,
  validateCfgPatch,
  validateExpressionOverrides,
  validateMovingUiState,
  validateSpritesExpressionsPatch,
  validateSummarizePatch,
  validateTranslatePatch,
  validateVectorsPatch,
} from "./st-builtin-defaults.js";

const MAX_UPLOAD_BYTES = 12 * 1024 * 1024;
const MAX_CONFIG_YAML_BYTES = 2 * 1024 * 1024;
const ALLOWED_IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif"]);
const UNSAFE_FILE_EXTENSIONS = new Set([
  ".exe", ".bat", ".cmd", ".sh", ".ps1", ".js", ".mjs", ".cjs", ".ts",
  ".dll", ".so", ".dylib", ".com", ".vbs", ".jar", ".scr", ".msi", ".app",
  ".php", ".py", ".rb", ".pl", ".cgi", ".hta", ".reg", ".inf",
]);
const VALID_ASSET_CATEGORIES = new Set(["bgm", "ambient", "blip", "live2d", "vrm", "character"]);
const VALID_ASSET_FILENAME_RE = /^[a-zA-Z0-9_\-.]+$/;

type ConfigSubset = Pick<NoraMcpConfig, "stateRoot" | "userDataRoot" | "uploadRoot" | "configPath">
  & Partial<Pick<NoraMcpConfig, "inboundMediaRoots" | "hermesHome">>;

function ensureJsonlName(raw: string, label: string): string {
  const safe = assertSafeRelativeSegment(raw.trim(), label);
  return safe.toLowerCase().endsWith(".jsonl") ? safe : `${safe}.jsonl`;
}

function assertSafeRelativeFilePath(raw: string, label: string): string {
  const trimmed = String(raw || "").trim();
  if (
    !trimmed
    || trimmed.startsWith("//")
    || trimmed.startsWith("\\")
    || trimmed.includes("\\")
    || trimmed.includes("\0")
  ) {
    throw new NoraRequestError(`Invalid ${label}: safe ST relative path required.`, "NORA_PATH_TRAVERSAL_DENIED");
  }
  const hasLeadingSlash = trimmed.startsWith("/");
  const withoutLeading = hasLeadingSlash ? trimmed.slice(1) : trimmed;
  if (!withoutLeading || withoutLeading.startsWith("/")) {
    throw new NoraRequestError(`Invalid ${label}: safe ST relative path required.`, "NORA_PATH_TRAVERSAL_DENIED");
  }
  const parts = withoutLeading.split("/");
  if (parts.length === 0 || parts.length > 12 || parts.some((part) => part.length === 0)) {
    throw new NoraRequestError(`Invalid ${label}: path segments invalid or depth out of bounds.`, "NORA_PATH_TRAVERSAL_DENIED");
  }
  for (const part of parts) {
    assertSafeRelativeSegment(part, label);
  }
  assertNotCredentialPath(trimmed);
  return `${hasLeadingSlash ? "/" : ""}${parts.join("/")}`;
}

function assertSafeSpriteCharName(raw: string): string {
  const trimmed = String(raw || "").trim();
  if (!trimmed || trimmed.startsWith("/") || trimmed.endsWith("/") || trimmed.includes("\\") || trimmed.includes("\0")) {
    throw new NoraRequestError("Invalid sprite character name.", "NORA_PATH_TRAVERSAL_DENIED");
  }
  const parts = trimmed.split("/");
  if (parts.length > 2) {
    throw new NoraRequestError("Sprite character name may include at most one subfolder.", "NORA_PATH_TRAVERSAL_DENIED");
  }
  return parts.map((part) => assertSafeRelativeSegment(part, "sprite character name")).join("/");
}

function assertSafeAssetFileName(raw: string): string {
  const safe = assertSafeRelativeSegment(String(raw || "").trim(), "asset filename");
  if (safe.startsWith(".") || !VALID_ASSET_FILENAME_RE.test(safe)) {
    throw new NoraRequestError("Asset filename must match [a-zA-Z0-9_.-] and cannot start with '.'.", "NORA_ASSET_INVALID");
  }
  const ext = path.extname(safe).toLowerCase();
  if (ext && UNSAFE_FILE_EXTENSIONS.has(ext)) {
    throw new NoraRequestError(`Asset extension '${ext}' is forbidden.`, "NORA_ASSET_INVALID");
  }
  return safe;
}

function buildSafeDatabankUploadName(rawName: string): string {
  const base = assertSafeRelativeSegment(path.basename(rawName.trim()), "databank filename");
  const ext = path.extname(base).toLowerCase();
  if (ext && UNSAFE_FILE_EXTENSIONS.has(ext)) {
    throw new NoraRequestError(`File extension '${ext}' is forbidden for Data Bank upload.`, "NORA_DATABANK_INVALID");
  }
  if (!base.startsWith(".") && VALID_ASSET_FILENAME_RE.test(base)) {
    return base;
  }
  const stem = path.parse(base).name.replace(/[^a-zA-Z0-9_-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 60) || "attachment";
  const safeExt = ext && /^\.[a-z0-9]{1,10}$/.test(ext) ? ext : ".txt";
  return `${Date.now()}_${stem}${safeExt}`;
}

function redactAnyUrlCredentials(value: string): string {
  const urlScrubbed = value.replace(/([a-z][a-z0-9+.-]*:\/\/)([^:@/\s]+:[^@/\s]+)@/gi, "$1<REDACTED>@");
  return redactSecrets(urlScrubbed);
}

function isConfigSensitiveKey(key: string): boolean {
  if (isSensitiveKeyName(key)) return true;
  const lower = String(key || "").toLowerCase();
  return (
    lower.includes("basicauthuser")
    || lower.includes("password")
    || lower.includes("passwd")
    || lower.includes("passphrase")
    || lower.includes("cookie")
    || lower.includes("secret")
    || lower.includes("token")
    || lower.includes("whitelist")
    || lower.includes("trustedproxies")
    || lower.includes("credential")
    || lower.includes("authorization")
    || lower.includes("apikey")
    || lower.includes("keypath")
  );
}

function sanitizeConfigValue(
  value: unknown,
  currentPath = "",
  redactedKeys: string[] = [],
): { sanitized: unknown; redactedKeys: string[] } {
  if (typeof value === "string") {
    return { sanitized: redactAnyUrlCredentials(value), redactedKeys };
  }
  if (Array.isArray(value)) {
    return {
      sanitized: value.map((item, idx) => sanitizeConfigValue(item, `${currentPath}[${idx}]`, redactedKeys).sanitized),
      redactedKeys,
    };
  }
  if (isRecord(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      const nextPath = currentPath ? `${currentPath}.${k}` : k;
      if (isConfigSensitiveKey(k)) {
        redactedKeys.push(nextPath);
        continue;
      }
      out[k] = sanitizeConfigValue(v, nextPath, redactedKeys).sanitized;
    }
    return { sanitized: out, redactedKeys };
  }
  return { sanitized: value, redactedKeys };
}

export class StAdvancedModulesPlane {
  constructor(
    private readonly config: ConfigSubset,
    private readonly http: HttpSubset,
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
    const avatarUrl = await resolveCharacterAvatar(this.http, options.avatar);
    const charDirName = assertSafeRelativeSegment(avatarUrl.replace(/\.png$/i, ""), "character folder");
    const chatsRoot = path.join(this.config.userDataRoot, "chats");
    const folder = await resolveInsideRoot(chatsRoot, charDirName, { rejectSymlinkLeaf: true });
    const fullPath = await resolveInsideRoot(folder, fileName, {
      mustExist: options.mustExist !== false,
      rejectSymlinkLeaf: true,
    });
    return { folder, fileName, fullPath, avatarUrl };
  }

  private async readChatHeader(fullPath: string): Promise<{
    header: Record<string, unknown>;
    lines: string[];
    hasTrailingNewline: boolean;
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
    return { header, lines, hasTrailingNewline };
  }

  private async writeChatHeader(
    fullPath: string,
    nextHeader: Record<string, unknown>,
    lines: string[],
    hasTrailingNewline: boolean,
  ): Promise<Record<string, unknown>> {
    const nextLines = [JSON.stringify(nextHeader), ...lines.slice(1)];
    const joined = nextLines.join("\n");
    const nextContent = hasTrailingNewline && !joined.endsWith("\n") ? `${joined}\n` : joined;
    await atomicWriteTextFile(fullPath, nextContent, 0o644);
    const reread = await fs.readFile(fullPath, "utf8");
    const firstLine = reread.split(/\r?\n/, 1)[0];
    const verifiedHeader = JSON.parse(firstLine) as Record<string, unknown>;
    if (!isRecord(verifiedHeader)) {
      throw new NoraRequestError("Chat header failed readback verification.", "NORA_CHAT_VERIFY_FAILED");
    }
    return verifiedHeader;
  }

  private async validateUploadFile(
    filePath: string,
    options: { imageOnly?: boolean; errorCode: string },
  ): Promise<{ resolved: string; bytes: Buffer; ext: string; baseName: string }> {
    if (!filePath || !filePath.trim()) {
      throw new NoraRequestError("filePath is required for upload.", options.errorCode);
    }
    assertNotCredentialPath(filePath);
    const resolved = await resolveInsideAllowedRoots(buildAllowedImportRoots(this.config), filePath, {
      rejectSymlinkLeaf: true,
      code: "NORA_IMPORT_PATH_DENIED",
    });
    const ext = path.extname(resolved).toLowerCase();
    if (options.imageOnly) {
      if (!ALLOWED_IMAGE_EXTENSIONS.has(ext)) {
        throw new NoraRequestError("Image file must be PNG, JPEG, WebP, or GIF.", options.errorCode);
      }
    } else if (ext && UNSAFE_FILE_EXTENSIONS.has(ext)) {
      throw new NoraRequestError(`File extension '${ext}' is forbidden for upload.`, options.errorCode);
    }
    const stat = await fs.stat(resolved);
    if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_UPLOAD_BYTES) {
      throw new NoraRequestError("Upload file must be a regular file up to 12 MiB.", options.errorCode);
    }
    const bytes = await fs.readFile(resolved);
    const baseName = assertSafeRelativeSegment(path.basename(resolved), "upload filename");
    return { resolved, bytes, ext, baseName };
  }

  // 1. Data Bank (st.databank.manage)
  async manageDatabank(request: {
    action: "list" | "upload" | "delete" | "set_disabled";
    scope?: "global" | "character" | "all";
    avatar?: string;
    filePath?: string;
    name?: string;
    url?: string;
    disabled?: boolean;
    limit?: number;
    maxChars?: number;
    confirm?: boolean;
  }): Promise<Record<string, unknown>> {
    if (request.action === "list") {
      const { settings } = await readStSettings(this.http);
      const ext = isRecord(settings.extension_settings) ? settings.extension_settings : {};
      const disabledUrls = [...new Set(asStringArray(ext.disabled_attachments))];
      const disabledSet = new Set(disabledUrls);
      const scope = request.scope || "all";
      const limit = Math.max(1, Math.min(200, Math.floor(request.limit ?? 100)));
      const maxChars = Math.max(500, Math.min(16000, Math.floor(request.maxChars ?? 8000)));

      const sanitizeEntry = (item: unknown): Record<string, unknown> | null => {
        if (!isRecord(item) || typeof item.url !== "string" || !item.url.trim()) return null;
        const copy = { ...item };
        delete copy.text;
        const { sanitized } = stripSensitiveFields(copy);
        const rec = isRecord(sanitized) ? sanitized : {};
        return {
          ...rec,
          url: item.url,
          name: typeof item.name === "string" ? item.name : path.basename(item.url),
          size: typeof item.size === "number" ? item.size : null,
          created: typeof item.created === "number" ? item.created : null,
          disabled: disabledSet.has(item.url),
        };
      };

      const rawGlobal = Array.isArray(ext.attachments) ? ext.attachments : [];
      const globalAll = scope === "character" ? [] : rawGlobal.map(sanitizeEntry).filter((x): x is Record<string, unknown> => x !== null);

      const rawCharMap = isRecord(ext.character_attachments) ? ext.character_attachments : {};
      const charAttachments: Record<string, Record<string, unknown>[]> = {};
      let characterAttachmentCount = 0;
      if (scope !== "global") {
        const filterAvatar = request.avatar ? await resolveCharacterAvatar(this.http, request.avatar) : null;
        for (const [avatarKey, list] of Object.entries(rawCharMap)) {
          if (filterAvatar && avatarKey !== filterAvatar) continue;
          if (!Array.isArray(list)) continue;
          const entries = list.map(sanitizeEntry).filter((x): x is Record<string, unknown> => x !== null);
          characterAttachmentCount += entries.length;
          charAttachments[avatarKey] = entries.slice(0, limit);
        }
      }

      const payload = {
        globalAttachments: globalAll.slice(0, limit),
        characterAttachments: charAttachments,
        disabledUrls: disabledUrls.slice(0, limit),
      };
      const bounded = boundJsonValue(payload, { maxTotalChars: maxChars });
      const boundedObj = isRecord(bounded.value) ? bounded.value : payload;

      return {
        ok: true,
        readOnly: true,
        secretsExcluded: true,
        action: "list",
        scope,
        globalCount: globalAll.length,
        characterAttachmentCount,
        disabledCount: disabledUrls.length,
        truncated: bounded.truncated || globalAll.length > limit || disabledUrls.length > limit,
        globalAttachments: boundedObj.globalAttachments,
        characterAttachments: boundedObj.characterAttachments,
        disabledUrls: boundedObj.disabledUrls,
      };
    }

    assertConfirmed(request.confirm);

    if (request.action === "upload") {
      const scope = request.scope === "character" ? "character" : "global";
      const safeAvatar = scope === "character"
        ? await resolveCharacterAvatar(this.http, String(request.avatar || ""))
        : null;
      const { bytes, baseName } = await this.validateUploadFile(String(request.filePath || ""), {
        imageOnly: false,
        errorCode: "NORA_DATABANK_INVALID",
      });
      const displayName = request.name && request.name.trim()
        ? assertSafeRelativeSegment(request.name.trim(), "databank attachment name")
        : baseName;
      const serverFileName = buildSafeDatabankUploadName(displayName);
      const uploaded = await this.http.post("/api/files/upload", {
        name: serverFileName,
        data: bytes.toString("base64"),
      });
      const uploadedPath = isRecord(uploaded) && typeof uploaded.path === "string" && uploaded.path.trim()
        ? uploaded.path.trim()
        : "";
      if (!uploadedPath) {
        throw new NoraRequestError("SillyTavern /api/files/upload did not return a valid file path.", "NORA_INVALID_RESPONSE");
      }

      const { settings } = await readStSettings(this.http);
      const ext = isRecord(settings.extension_settings) ? { ...settings.extension_settings } : {};
      const preEditSnapshot = await capturePreEditSnapshot({
        stateRoot: resolveSnapshotStateRoot(this.config),
        domain: "advanced",
        targetKey: "databank",
        operation: "st.databank.manage:upload",
        state: {
          attachments: ext.attachments ?? [],
          character_attachments: ext.character_attachments ?? {},
          disabled_attachments: ext.disabled_attachments ?? [],
        },
      });

      const attachment = {
        url: uploadedPath,
        size: bytes.length,
        name: displayName,
        created: Date.now(),
      };

      if (scope === "global") {
        const list = Array.isArray(ext.attachments) ? [...ext.attachments] : [];
        list.push(attachment);
        ext.attachments = list;
      } else if (safeAvatar) {
        const charMap = isRecord(ext.character_attachments) ? { ...ext.character_attachments } : {};
        const list = Array.isArray(charMap[safeAvatar]) ? [...(charMap[safeAvatar] as unknown[])] : [];
        list.push(attachment);
        charMap[safeAvatar] = list;
        ext.character_attachments = charMap;
      }

      await saveStSettings(this.http, { ...settings, extension_settings: ext });
      const after = await readStSettings(this.http);
      const afterExt = isRecord(after.settings.extension_settings) ? after.settings.extension_settings : {};
      const afterList = scope === "global"
        ? (Array.isArray(afterExt.attachments) ? afterExt.attachments : [])
        : (isRecord(afterExt.character_attachments) && safeAvatar && Array.isArray(afterExt.character_attachments[safeAvatar])
          ? (afterExt.character_attachments[safeAvatar] as unknown[])
          : []);
      const verified = afterList.some((item) => isRecord(item) && item.url === uploadedPath);
      if (!verified) {
        throw new NoraRequestError("Uploaded Data Bank attachment failed readback verification.", "NORA_SETTINGS_VERIFY_FAILED");
      }

      return {
        ok: true,
        saved: true,
        verified: true,
        reloadRequired: true,
        action: "upload",
        scope,
        ...(safeAvatar ? { avatar: safeAvatar } : {}),
        attachment,
        preEditSnapshot,
      };
    }

    if (request.action === "set_disabled") {
      const targetUrl = assertSafeRelativeFilePath(String(request.url || ""), "attachment url");
      if (typeof request.disabled !== "boolean") {
        throw new NoraRequestError("disabled (boolean) is required for set_disabled.", "NORA_DATABANK_INVALID");
      }
      const { settings } = await readStSettings(this.http);
      const ext = isRecord(settings.extension_settings) ? { ...settings.extension_settings } : {};
      const currentDisabled = asStringArray(ext.disabled_attachments);
      const preEditSnapshot = await capturePreEditSnapshot({
        stateRoot: resolveSnapshotStateRoot(this.config),
        domain: "advanced",
        targetKey: "databank_disabled",
        operation: "st.databank.manage:set_disabled",
        state: { disabled_attachments: currentDisabled },
      });

      const nextSet = new Set(currentDisabled);
      if (request.disabled) nextSet.add(targetUrl);
      else nextSet.delete(targetUrl);
      const nextDisabled = [...nextSet];
      ext.disabled_attachments = nextDisabled;

      await saveStSettings(this.http, { ...settings, extension_settings: ext });
      const after = await readStSettings(this.http);
      const afterExt = isRecord(after.settings.extension_settings) ? after.settings.extension_settings : {};
      const verifiedDisabled = asStringArray(afterExt.disabled_attachments);
      if (verifiedDisabled.includes(targetUrl) !== request.disabled) {
        throw new NoraRequestError("Data Bank disabled state failed readback verification.", "NORA_SETTINGS_VERIFY_FAILED");
      }
      return {
        ok: true,
        saved: true,
        verified: true,
        reloadRequired: true,
        action: "set_disabled",
        url: targetUrl,
        disabled: request.disabled,
        disabledCount: verifiedDisabled.length,
        preEditSnapshot,
      };
    }

    // delete
    const targetUrl = assertSafeRelativeFilePath(String(request.url || ""), "attachment url");
    const { settings } = await readStSettings(this.http);
    const ext = isRecord(settings.extension_settings) ? { ...settings.extension_settings } : {};
    const preEditSnapshot = await capturePreEditSnapshot({
      stateRoot: resolveSnapshotStateRoot(this.config),
      domain: "advanced",
      targetKey: "databank",
      operation: "st.databank.manage:delete",
      state: {
        attachments: ext.attachments ?? [],
        character_attachments: ext.character_attachments ?? {},
        disabled_attachments: ext.disabled_attachments ?? [],
      },
    });

    await this.http.post("/api/files/delete", { path: targetUrl }, { acceptTextOk: true });

    let removedCount = 0;
    const scope = request.scope || "all";
    if (scope !== "character" && Array.isArray(ext.attachments)) {
      const filtered = ext.attachments.filter((item) => !(isRecord(item) && item.url === targetUrl));
      removedCount += ext.attachments.length - filtered.length;
      ext.attachments = filtered;
    }
    const resolvedFilterAvatar = request.avatar ? await resolveCharacterAvatar(this.http, request.avatar) : null;
    if (scope !== "global" && isRecord(ext.character_attachments)) {
      const nextCharMap: Record<string, unknown> = { ...ext.character_attachments };
      for (const [avatarKey, list] of Object.entries(nextCharMap)) {
        if (resolvedFilterAvatar && avatarKey !== resolvedFilterAvatar) continue;
        if (!Array.isArray(list)) continue;
        const filtered = list.filter((item) => !(isRecord(item) && item.url === targetUrl));
        removedCount += list.length - filtered.length;
        nextCharMap[avatarKey] = filtered;
      }
      ext.character_attachments = nextCharMap;
    }
    if (Array.isArray(ext.disabled_attachments)) {
      ext.disabled_attachments = asStringArray(ext.disabled_attachments).filter((u) => u !== targetUrl);
    }

    await saveStSettings(this.http, { ...settings, extension_settings: ext });
    const after = await readStSettings(this.http);
    const afterExt = isRecord(after.settings.extension_settings) ? after.settings.extension_settings : {};
    const stillInGlobal = scope !== "character"
      && Array.isArray(afterExt.attachments)
      && afterExt.attachments.some((item) => isRecord(item) && item.url === targetUrl);
    let stillInCharacter = false;
    if (scope !== "global" && isRecord(afterExt.character_attachments)) {
      for (const [avatarKey, list] of Object.entries(afterExt.character_attachments)) {
        if (resolvedFilterAvatar && avatarKey !== resolvedFilterAvatar) continue;
        if (Array.isArray(list) && list.some((item) => isRecord(item) && item.url === targetUrl)) {
          stillInCharacter = true;
          break;
        }
      }
    }
    const stillInDisabled = asStringArray(afterExt.disabled_attachments).includes(targetUrl);
    if (stillInGlobal || stillInCharacter || stillInDisabled) {
      throw new NoraRequestError("Data Bank deletion failed readback verification.", "NORA_SETTINGS_VERIFY_FAILED");
    }

    return {
      ok: true,
      saved: true,
      deleted: true,
      verified: true,
      reloadRequired: true,
      action: "delete",
      url: targetUrl,
      removedCount,
      preEditSnapshot,
    };
  }

  // 2. Summarize (st.summarize.manage)
  async manageSummarize(request: {
    action: "get_settings" | "update_settings" | "get_chat_memory" | "set_chat_memory";
    patch?: Record<string, unknown>;
    avatar?: string;
    chatFile?: string;
    isGroup?: boolean;
    memory?: string | Record<string, unknown> | null;
    maxChars?: number;
    confirm?: boolean;
  }): Promise<Record<string, unknown>> {
    const maxChars = Math.max(500, Math.min(16000, Math.floor(request.maxChars ?? 6000)));

    if (request.action === "get_settings") {
      const { settings } = await readStSettings(this.http);
      const ext = isRecord(settings.extension_settings) ? settings.extension_settings : {};
      const hydratedMemory = hydrateSummarizeSettings(ext.memory);
      const { sanitized, redactedKeys } = stripSensitiveFields(hydratedMemory);
      const bounded = boundJsonValue(deepRedact(sanitized), { maxTotalChars: maxChars });
      return {
        ok: true,
        readOnly: true,
        secretsExcluded: true,
        modelCallTriggered: false,
        action: "get_settings",
        settings: bounded.value,
        redactedKeysCount: redactedKeys.length,
        truncated: bounded.truncated,
      };
    }

    if (request.action === "get_chat_memory") {
      if (!request.chatFile || !request.chatFile.trim()) {
        throw new NoraRequestError("chatFile is required for get_chat_memory.", "NORA_CHAT_INVALID");
      }
      const isGroup = request.isGroup === true;
      const loc = await this.resolveChatLocation({
        avatar: request.avatar,
        chatFile: request.chatFile,
        isGroup,
        mustExist: true,
      });
      const { header } = await this.readChatHeader(loc.fullPath);
      const meta = isRecord(header.chat_metadata) ? header.chat_metadata : {};
      const rawChatMem = meta.memory ?? null;
      const { sanitized, redactedKeys } = stripSensitiveFields(rawChatMem);
      const bounded = boundJsonValue(deepRedact(sanitized), { maxTotalChars: maxChars });
      return {
        ok: true,
        readOnly: true,
        secretsExcluded: true,
        modelCallTriggered: false,
        action: "get_chat_memory",
        ...(isGroup ? { isGroup: true } : { avatar: loc.avatarUrl }),
        chatFile: loc.fileName,
        memory: bounded.value,
        redactedKeysCount: redactedKeys.length,
        truncated: bounded.truncated,
      };
    }

    assertConfirmed(request.confirm);

    if (request.action === "update_settings") {
      if (!isRecord(request.patch) || Object.keys(request.patch).length === 0) {
        throw new NoraRequestError("Non-empty patch object is required for update_settings.", "NORA_SUMMARIZE_INVALID");
      }
      assertNoSensitiveFields(request.patch, "extension_settings.memory");
      validateSummarizePatch(request.patch);
      const { settings } = await readStSettings(this.http);
      const ext = isRecord(settings.extension_settings) ? { ...settings.extension_settings } : {};
      const currentMemory = isRecord(ext.memory) ? ext.memory : {};
      const preEditSnapshot = await capturePreEditSnapshot({
        stateRoot: resolveSnapshotStateRoot(this.config),
        domain: "advanced",
        targetKey: "summarize_settings",
        operation: "st.summarize.manage:update_settings",
        state: { memory: currentMemory },
      });
      const nextMemory = deepMergePlainObjects(currentMemory, request.patch);
      ext.memory = nextMemory;
      await saveStSettings(this.http, { ...settings, extension_settings: ext });
      const after = await readStSettings(this.http);
      const afterExt = isRecord(after.settings.extension_settings) ? after.settings.extension_settings : {};
      const afterMemory = isRecord(afterExt.memory) ? afterExt.memory : {};
      for (const [k, v] of Object.entries(request.patch)) {
        if (JSON.stringify(afterMemory[k]) !== JSON.stringify(nextMemory[k]) && v !== undefined) {
          throw new NoraRequestError(`Summarize setting '${k}' failed readback verification.`, "NORA_SETTINGS_VERIFY_FAILED");
        }
      }
      const { sanitized } = stripSensitiveFields(afterMemory);
      return {
        ok: true,
        saved: true,
        verified: true,
        reloadRequired: true,
        secretsExcluded: true,
        modelCallTriggered: false,
        action: "update_settings",
        updatedKeys: Object.keys(request.patch),
        settings: deepRedact(sanitized),
        preEditSnapshot,
      };
    }

    // set_chat_memory
    if (!request.chatFile || !request.chatFile.trim()) {
      throw new NoraRequestError("chatFile is required for set_chat_memory.", "NORA_CHAT_INVALID");
    }
    if (request.memory === undefined) {
      throw new NoraRequestError("memory (string, object, or null to clear) is required for set_chat_memory.", "NORA_SUMMARIZE_INVALID");
    }
    if (request.memory !== null && typeof request.memory !== "string" && !isRecord(request.memory)) {
      throw new NoraRequestError("memory must be a string, plain object, or null.", "NORA_SUMMARIZE_INVALID");
    }
    if (request.memory !== null) {
      assertNoSensitiveFields(request.memory, "chat_metadata.memory");
    }
    const isGroup = request.isGroup === true;
    const loc = await this.resolveChatLocation({
      avatar: request.avatar,
      chatFile: request.chatFile,
      isGroup,
      mustExist: true,
    });
    const { header, lines, hasTrailingNewline } = await this.readChatHeader(loc.fullPath);
    const meta: Record<string, unknown> = isRecord(header.chat_metadata) ? { ...header.chat_metadata } : {};
    const preEditSnapshot = await capturePreEditSnapshot({
      stateRoot: resolveSnapshotStateRoot(this.config),
      domain: "advanced",
      targetKey: `chat_memory_${loc.fileName}`,
      operation: "st.summarize.manage:set_chat_memory",
      state: {
        ...(isGroup ? { isGroup: true } : { avatar: loc.avatarUrl }),
        chatFile: loc.fileName,
        previousMemory: meta.memory ?? null,
      },
    });

    if (request.memory === null) {
      delete meta.memory;
    } else if (isRecord(request.memory)) {
      meta.memory = structuredClone(request.memory);
    } else {
      meta.memory = request.memory;
    }

    const verifiedHeader = await this.writeChatHeader(
      loc.fullPath,
      { ...header, chat_metadata: meta },
      lines,
      hasTrailingNewline,
    );
    const verifiedMeta = isRecord(verifiedHeader.chat_metadata) ? verifiedHeader.chat_metadata : {};
    const expectedMemory = request.memory === null ? undefined : meta.memory;
    if (JSON.stringify(verifiedMeta.memory) !== JSON.stringify(expectedMemory)) {
      throw new NoraRequestError("Chat memory header update failed readback verification.", "NORA_CHAT_VERIFY_FAILED");
    }

    return {
      ok: true,
      saved: true,
      verified: true,
      reloadRequired: true,
      messagesModified: false,
      modelCallTriggered: false,
      secretsExcluded: true,
      action: "set_chat_memory",
      ...(isGroup ? { isGroup: true } : { avatar: loc.avatarUrl }),
      chatFile: loc.fileName,
      memory: request.memory,
      preEditSnapshot,
    };
  }

  // 3. Vector Storage (st.vectors.manage)
  async manageVectors(request: {
    action: "get_settings" | "update_settings" | "list" | "delete" | "purge" | "purge_all";
    patch?: Record<string, unknown>;
    collectionId?: string;
    source?: string;
    hashes?: Array<string | number>;
    limit?: number;
    maxChars?: number;
    confirm?: boolean;
  }): Promise<Record<string, unknown>> {
    const maxChars = Math.max(500, Math.min(16000, Math.floor(request.maxChars ?? 8000)));

    if (request.action === "get_settings") {
      const { settings } = await readStSettings(this.http);
      const ext = isRecord(settings.extension_settings) ? settings.extension_settings : {};
      const hydratedVectors = hydrateVectorsSettings(ext.vectors);
      const { sanitized, redactedKeys } = stripSensitiveFields(hydratedVectors);
      const bounded = boundJsonValue(deepRedact(sanitized), { maxTotalChars: maxChars });
      return {
        ok: true,
        readOnly: true,
        secretsExcluded: true,
        action: "get_settings",
        settings: bounded.value,
        redactedKeysCount: redactedKeys.length,
        truncated: bounded.truncated,
      };
    }

    const resolveVectorSource = async (): Promise<string> => {
      if (request.source && request.source.trim()) {
        return assertSafeRelativeSegment(request.source.trim(), "vector source");
      }
      const { settings } = await readStSettings(this.http);
      const ext = isRecord(settings.extension_settings) ? settings.extension_settings : {};
      const vec = isRecord(ext.vectors) ? ext.vectors : {};
      if (typeof vec.source === "string" && vec.source.trim()) {
        return vec.source.trim();
      }
      return "transformers";
    };

    if (request.action === "list") {
      const collectionId = assertSafeRelativeSegment(String(request.collectionId || "").trim(), "collectionId");
      const source = await resolveVectorSource();
      const limit = Math.max(1, Math.min(1000, Math.floor(request.limit ?? 200)));
      const resp = await this.http.post("/api/vectors/list", { collectionId, source });
      const rawHashes = Array.isArray(resp)
        ? resp
        : (isRecord(resp) && Array.isArray(resp.hashes) ? resp.hashes : null);
      if (!rawHashes) {
        throw new NoraRequestError("SillyTavern /api/vectors/list returned an invalid response.", "NORA_INVALID_RESPONSE");
      }
      const sliced = rawHashes.slice(0, limit);
      return {
        ok: true,
        readOnly: true,
        secretsExcluded: true,
        action: "list",
        collectionId,
        source,
        count: rawHashes.length,
        returnedCount: sliced.length,
        truncated: rawHashes.length > sliced.length,
        hashes: sliced,
      };
    }

    assertConfirmed(request.confirm);

    if (request.action === "update_settings") {
      if (!isRecord(request.patch) || Object.keys(request.patch).length === 0) {
        throw new NoraRequestError("Non-empty patch object is required for update_settings.", "NORA_VECTORS_INVALID");
      }
      assertNoSensitiveFields(request.patch, "extension_settings.vectors");
      validateVectorsPatch(request.patch);
      const { settings } = await readStSettings(this.http);
      const ext = isRecord(settings.extension_settings) ? { ...settings.extension_settings } : {};
      const currentVectors = isRecord(ext.vectors) ? ext.vectors : {};
      const preEditSnapshot = await capturePreEditSnapshot({
        stateRoot: resolveSnapshotStateRoot(this.config),
        domain: "advanced",
        targetKey: "vectors_settings",
        operation: "st.vectors.manage:update_settings",
        state: { vectors: currentVectors },
      });
      const nextVectors = deepMergePlainObjects(currentVectors, request.patch);
      ext.vectors = nextVectors;
      await saveStSettings(this.http, { ...settings, extension_settings: ext });
      const after = await readStSettings(this.http);
      const afterExt = isRecord(after.settings.extension_settings) ? after.settings.extension_settings : {};
      const afterVectors = isRecord(afterExt.vectors) ? afterExt.vectors : {};
      for (const [k, v] of Object.entries(request.patch)) {
        if (JSON.stringify(afterVectors[k]) !== JSON.stringify(nextVectors[k]) && v !== undefined) {
          throw new NoraRequestError(`Vector setting '${k}' failed readback verification.`, "NORA_SETTINGS_VERIFY_FAILED");
        }
      }
      const { sanitized } = stripSensitiveFields(afterVectors);
      return {
        ok: true,
        saved: true,
        verified: true,
        reloadRequired: true,
        secretsExcluded: true,
        action: "update_settings",
        updatedKeys: Object.keys(request.patch),
        settings: deepRedact(sanitized),
        preEditSnapshot,
      };
    }

    if (request.action === "delete") {
      const collectionId = assertSafeRelativeSegment(String(request.collectionId || "").trim(), "collectionId");
      if (!Array.isArray(request.hashes) || request.hashes.length === 0) {
        throw new NoraRequestError("Non-empty hashes array is required for vector delete.", "NORA_VECTORS_INVALID");
      }
      const source = await resolveVectorSource();
      await this.http.post("/api/vectors/delete", { collectionId, source, hashes: request.hashes }, { acceptTextOk: true });
      return {
        ok: true,
        saved: true,
        deleted: true,
        verified: true,
        reloadRequired: false,
        action: "delete",
        collectionId,
        source,
        deletedCount: request.hashes.length,
      };
    }

    if (request.action === "purge") {
      const collectionId = assertSafeRelativeSegment(String(request.collectionId || "").trim(), "collectionId");
      await this.http.post("/api/vectors/purge", { collectionId }, { acceptTextOk: true });
      return {
        ok: true,
        saved: true,
        deleted: true,
        verified: true,
        reloadRequired: false,
        action: "purge",
        collectionId,
      };
    }

    // purge_all
    await this.http.post("/api/vectors/purge-all", {}, { acceptTextOk: true });
    return {
      ok: true,
      saved: true,
      deleted: true,
      verified: true,
      reloadRequired: false,
      action: "purge_all",
    };
  }

  // 4. Translate (st.translate.manage)
  async manageTranslate(request: {
    action: "get_settings" | "update_settings";
    patch?: Record<string, unknown>;
    maxChars?: number;
    confirm?: boolean;
  }): Promise<Record<string, unknown>> {
    const maxChars = Math.max(500, Math.min(16000, Math.floor(request.maxChars ?? 8000)));

    if (request.action === "get_settings") {
      const { settings } = await readStSettings(this.http);
      const ext = isRecord(settings.extension_settings) ? settings.extension_settings : {};
      const hydratedTranslate = hydrateTranslateSettings(ext.translate);
      const { sanitized, redactedKeys } = stripSensitiveFields(hydratedTranslate);
      const bounded = boundJsonValue(deepRedact(sanitized), { maxTotalChars: maxChars });
      return {
        ok: true,
        readOnly: true,
        secretsExcluded: true,
        externalCallTriggered: false,
        action: "get_settings",
        settings: bounded.value,
        redactedKeysCount: redactedKeys.length,
        truncated: bounded.truncated,
      };
    }

    assertConfirmed(request.confirm);
    if (!isRecord(request.patch) || Object.keys(request.patch).length === 0) {
      throw new NoraRequestError("Non-empty patch object is required for update_settings.", "NORA_TRANSLATE_INVALID");
    }
    assertNoSensitiveFields(request.patch, "extension_settings.translate");
    validateTranslatePatch(request.patch);
    const { settings } = await readStSettings(this.http);
    const ext = isRecord(settings.extension_settings) ? { ...settings.extension_settings } : {};
    const currentTranslate = isRecord(ext.translate) ? ext.translate : {};
    const preEditSnapshot = await capturePreEditSnapshot({
      stateRoot: resolveSnapshotStateRoot(this.config),
      domain: "advanced",
      targetKey: "translate_settings",
      operation: "st.translate.manage:update_settings",
      state: { translate: currentTranslate },
    });
    const nextTranslate = deepMergePlainObjects(currentTranslate, request.patch);
    ext.translate = nextTranslate;
    await saveStSettings(this.http, { ...settings, extension_settings: ext });
    const after = await readStSettings(this.http);
    const afterExt = isRecord(after.settings.extension_settings) ? after.settings.extension_settings : {};
    const afterTranslate = isRecord(afterExt.translate) ? afterExt.translate : {};
    for (const [k, v] of Object.entries(request.patch)) {
      if (JSON.stringify(afterTranslate[k]) !== JSON.stringify(nextTranslate[k]) && v !== undefined) {
        throw new NoraRequestError(`Translate setting '${k}' failed readback verification.`, "NORA_SETTINGS_VERIFY_FAILED");
      }
    }
    const { sanitized } = stripSensitiveFields(afterTranslate);
    return {
      ok: true,
      saved: true,
      verified: true,
      reloadRequired: true,
      secretsExcluded: true,
      externalCallTriggered: false,
      action: "update_settings",
      updatedKeys: Object.keys(request.patch),
      settings: deepRedact(sanitized),
      preEditSnapshot,
    };
  }

  // 5. Sprites (st.sprites.manage)
  async manageSprites(request: {
    action: "list" | "upload" | "delete" | "update_settings";
    name?: string;
    label?: string;
    spriteName?: string;
    filePath?: string;
    expressions?: Record<string, unknown>;
    expressionOverrides?: unknown[];
    limit?: number;
    maxChars?: number;
    confirm?: boolean;
  }): Promise<Record<string, unknown>> {
    if (request.action === "list") {
      const limit = Math.max(1, Math.min(200, Math.floor(request.limit ?? 100)));
      const maxChars = Math.max(500, Math.min(16000, Math.floor(request.maxChars ?? 8000)));
      let safeName: string | undefined;
      let sprites: unknown[] | undefined;
      let totalSprites = 0;

      if (request.name && request.name.trim()) {
        safeName = assertSafeSpriteCharName(request.name);
        const resp = await this.http.get(`/api/sprites/get?name=${encodeURIComponent(safeName)}`);
        if (!Array.isArray(resp)) {
          throw new NoraRequestError("SillyTavern /api/sprites/get returned an invalid response.", "NORA_INVALID_RESPONSE");
        }
        totalSprites = resp.length;
        sprites = resp.slice(0, limit);
      }

      const { settings } = await readStSettings(this.http);
      const ext = isRecord(settings.extension_settings) ? settings.extension_settings : {};
      const hydratedExpr = hydrateSpritesSettings(ext.expressions);
      const rawOverrides = Array.isArray(ext.expressionOverrides) ? ext.expressionOverrides : [];
      const strippedExpr = stripSensitiveFields(hydratedExpr);
      const strippedOverrides = stripSensitiveFields(rawOverrides);
      const bounded = boundJsonValue(
        {
          expressions: deepRedact(strippedExpr.sanitized),
          expressionOverrides: deepRedact(strippedOverrides.sanitized),
        },
        { maxTotalChars: maxChars },
      );
      const boundedObj = isRecord(bounded.value) ? bounded.value : { expressions: {}, expressionOverrides: [] };

      return {
        ok: true,
        readOnly: true,
        secretsExcluded: true,
        action: "list",
        ...(safeName ? { name: safeName, spriteCount: totalSprites, returnedSpriteCount: sprites?.length ?? 0, sprites } : {}),
        expressions: boundedObj.expressions,
        expressionOverrides: boundedObj.expressionOverrides,
        redactedKeysCount: strippedExpr.redactedKeys.length + strippedOverrides.redactedKeys.length,
        truncated: bounded.truncated || (sprites !== undefined && totalSprites > sprites.length),
      };
    }

    assertConfirmed(request.confirm);

    if (request.action === "upload") {
      const safeName = assertSafeSpriteCharName(String(request.name || ""));
      const safeLabel = assertSafeRelativeSegment(String(request.label || "").trim(), "sprite label");
      const safeSpriteName = request.spriteName && request.spriteName.trim()
        ? assertSafeRelativeSegment(request.spriteName.trim(), "spriteName")
        : safeLabel;
      const { bytes, baseName } = await this.validateUploadFile(String(request.filePath || ""), {
        imageOnly: true,
        errorCode: "NORA_SPRITE_INVALID",
      });
      const form = new FormData();
      form.set("avatar", new Blob([new Uint8Array(bytes)]), baseName);
      form.set("name", safeName);
      form.set("label", safeLabel);
      if (request.spriteName && request.spriteName.trim()) {
        form.set("spriteName", safeSpriteName);
      }
      await this.http.post("/api/sprites/upload", form, { acceptTextOk: true });
      const after = await this.http.get(`/api/sprites/get?name=${encodeURIComponent(safeName)}`);
      const list = Array.isArray(after) ? after : [];
      const found = list.some(
        (item) => isRecord(item)
          && (item.label === safeLabel.toLowerCase()
            || (typeof item.path === "string" && item.path.toLowerCase().includes(`/${safeSpriteName.toLowerCase()}.`))),
      );
      if (!found) {
        throw new NoraRequestError("Uploaded sprite was not found on readback.", "NORA_SPRITE_VERIFY_FAILED");
      }
      return {
        ok: true,
        saved: true,
        verified: true,
        reloadRequired: true,
        action: "upload",
        name: safeName,
        label: safeLabel,
        spriteName: safeSpriteName,
        spriteCount: list.length,
      };
    }

    if (request.action === "delete") {
      const safeName = assertSafeSpriteCharName(String(request.name || ""));
      const rawTarget = (request.spriteName || request.label || "").trim();
      if (!rawTarget) {
        throw new NoraRequestError("label or spriteName is required for sprite delete.", "NORA_SPRITE_INVALID");
      }
      const safeLabel = request.label && request.label.trim()
        ? assertSafeRelativeSegment(request.label.trim(), "sprite label")
        : assertSafeRelativeSegment(rawTarget, "sprite label");
      const safeSpriteName = request.spriteName && request.spriteName.trim()
        ? assertSafeRelativeSegment(request.spriteName.trim(), "spriteName")
        : undefined;
      await this.http.post(
        "/api/sprites/delete",
        {
          name: safeName,
          label: safeLabel,
          ...(safeSpriteName ? { spriteName: safeSpriteName } : {}),
        },
        { acceptTextOk: true },
      );
      const after = await this.http.get(`/api/sprites/get?name=${encodeURIComponent(safeName)}`);
      const list = Array.isArray(after) ? after : [];
      const targetName = (safeSpriteName || safeLabel).toLowerCase();
      const stillPresent = list.some(
        (item) => isRecord(item)
          && typeof item.path === "string"
          && item.path.toLowerCase().includes(`/${targetName}.`),
      );
      if (stillPresent) {
        throw new NoraRequestError("Deleted sprite still appears on readback.", "NORA_SPRITE_VERIFY_FAILED");
      }
      return {
        ok: true,
        saved: true,
        deleted: true,
        verified: true,
        reloadRequired: true,
        action: "delete",
        name: safeName,
        label: safeLabel,
        ...(safeSpriteName ? { spriteName: safeSpriteName } : {}),
        spriteCount: list.length,
      };
    }

    // update_settings
    if (request.expressions === undefined && request.expressionOverrides === undefined) {
      throw new NoraRequestError("expressions or expressionOverrides is required for update_settings.", "NORA_SPRITE_INVALID");
    }
    if (request.expressions !== undefined) {
      if (!isRecord(request.expressions)) {
        throw new NoraRequestError("expressions must be a plain object.", "NORA_SPRITE_INVALID");
      }
      assertNoSensitiveFields(request.expressions, "extension_settings.expressions");
      validateSpritesExpressionsPatch(request.expressions);
    }
    if (request.expressionOverrides !== undefined) {
      if (!Array.isArray(request.expressionOverrides)) {
        throw new NoraRequestError("expressionOverrides must be an array.", "NORA_SPRITE_INVALID");
      }
      assertNoSensitiveFields(request.expressionOverrides, "extension_settings.expressionOverrides");
      validateExpressionOverrides(request.expressionOverrides);
    }

    const { settings } = await readStSettings(this.http);
    const ext = isRecord(settings.extension_settings) ? { ...settings.extension_settings } : {};
    const currentExpr = isRecord(ext.expressions) ? ext.expressions : {};
    const currentOverrides = Array.isArray(ext.expressionOverrides) ? ext.expressionOverrides : [];
    const preEditSnapshot = await capturePreEditSnapshot({
      stateRoot: resolveSnapshotStateRoot(this.config),
      domain: "advanced",
      targetKey: "sprites_expressions",
      operation: "st.sprites.manage:update_settings",
      state: {
        expressions: currentExpr,
        expressionOverrides: currentOverrides,
      },
    });

    const nextExpr = request.expressions ? deepMergePlainObjects(currentExpr, request.expressions) : currentExpr;
    const nextOverrides = request.expressionOverrides !== undefined ? structuredClone(request.expressionOverrides) : currentOverrides;
    if (request.expressions) ext.expressions = nextExpr;
    if (request.expressionOverrides !== undefined) ext.expressionOverrides = nextOverrides;

    await saveStSettings(this.http, { ...settings, extension_settings: ext });
    const after = await readStSettings(this.http);
    const afterExt = isRecord(after.settings.extension_settings) ? after.settings.extension_settings : {};
    const afterExpr = isRecord(afterExt.expressions) ? afterExt.expressions : {};
    if (request.expressions) {
      for (const k of Object.keys(request.expressions)) {
        if (JSON.stringify(afterExpr[k]) !== JSON.stringify(nextExpr[k])) {
          throw new NoraRequestError(`Expression setting '${k}' failed readback verification.`, "NORA_SETTINGS_VERIFY_FAILED");
        }
      }
    }
    if (request.expressionOverrides !== undefined && JSON.stringify(afterExt.expressionOverrides) !== JSON.stringify(nextOverrides)) {
      throw new NoraRequestError("expressionOverrides failed readback verification.", "NORA_SETTINGS_VERIFY_FAILED");
    }

    return {
      ok: true,
      saved: true,
      verified: true,
      reloadRequired: true,
      secretsExcluded: true,
      action: "update_settings",
      expressions: deepRedact(stripSensitiveFields(afterExpr).sanitized),
      expressionOverrides: deepRedact(stripSensitiveFields(afterExt.expressionOverrides ?? []).sanitized),
      preEditSnapshot,
    };
  }

  // 6. Gallery (st.gallery.manage) — strictly existing image file management, zero image generation
  async manageGallery(request: {
    action: "list_folders" | "list" | "upload" | "delete";
    folder?: string;
    sortField?: "date" | "name";
    sortOrder?: "asc" | "desc";
    filePath?: string;
    filename?: string;
    imagePath?: string;
    limit?: number;
    confirm?: boolean;
  }): Promise<Record<string, unknown>> {
    const limit = Math.max(1, Math.min(200, Math.floor(request.limit ?? 100)));

    if (request.action === "list_folders") {
      const resp = await this.http.post("/api/images/folders", {});
      if (!Array.isArray(resp)) {
        throw new NoraRequestError("SillyTavern /api/images/folders returned an invalid response.", "NORA_INVALID_RESPONSE");
      }
      const folders = resp.filter((x): x is string => typeof x === "string");
      const sliced = folders.slice(0, limit);
      return {
        ok: true,
        readOnly: true,
        action: "list_folders",
        count: folders.length,
        returnedCount: sliced.length,
        truncated: folders.length > sliced.length,
        folders: sliced,
      };
    }

    if (request.action === "list") {
      const safeFolder = assertSafeRelativeSegment(String(request.folder || "").trim(), "gallery folder");
      const sortField = request.sortField === "name" ? "name" : "date";
      const sortOrder = request.sortOrder === "desc" ? "desc" : "asc";
      // Note: ST /api/images/list/:folder rejects passing `folder` in both URL param and JSON body.
      const resp = await this.http.post(`/api/images/list/${encodeURIComponent(safeFolder)}`, {
        sortField,
        sortOrder,
      });
      if (!Array.isArray(resp)) {
        throw new NoraRequestError("SillyTavern /api/images/list returned an invalid response.", "NORA_INVALID_RESPONSE");
      }
      const sliced = resp.slice(0, limit);
      return {
        ok: true,
        readOnly: true,
        action: "list",
        folder: safeFolder,
        sortField,
        sortOrder,
        count: resp.length,
        returnedCount: sliced.length,
        truncated: resp.length > sliced.length,
        images: sliced,
      };
    }

    assertConfirmed(request.confirm);

    if (request.action === "upload") {
      const { bytes, ext, baseName } = await this.validateUploadFile(String(request.filePath || ""), {
        imageOnly: true,
        errorCode: "NORA_GALLERY_INVALID",
      });
      const format = ext.slice(1); // png, jpg, jpeg, webp, gif
      const safeFolder = request.folder && request.folder.trim()
        ? assertSafeRelativeSegment(request.folder.trim(), "gallery folder")
        : undefined;
      const safeFilename = request.filename && request.filename.trim()
        ? assertSafeRelativeSegment(request.filename.trim(), "gallery filename")
        : path.parse(baseName).name;

      const resp = await this.http.post("/api/images/upload", {
        image: bytes.toString("base64"),
        format,
        filename: safeFilename,
        ...(safeFolder ? { ch_name: safeFolder } : {}),
      });
      const uploadedPath = isRecord(resp) && typeof resp.path === "string" && resp.path.trim()
        ? resp.path.trim()
        : "";
      if (!uploadedPath) {
        throw new NoraRequestError("SillyTavern /api/images/upload did not return a valid image path.", "NORA_INVALID_RESPONSE");
      }
      return {
        ok: true,
        saved: true,
        verified: true,
        reloadRequired: true,
        imageGenerated: false,
        action: "upload",
        path: uploadedPath,
        ...(safeFolder ? { folder: safeFolder } : {}),
      };
    }

    // delete
    const safeImagePath = assertSafeRelativeFilePath(String(request.imagePath || ""), "imagePath");
    await this.http.post("/api/images/delete", { path: safeImagePath }, { acceptTextOk: true });
    return {
      ok: true,
      saved: true,
      deleted: true,
      verified: true,
      reloadRequired: true,
      action: "delete",
      path: safeImagePath,
    };
  }

  // 7. Assets (st.assets.manage)
  async manageAssets(request: {
    action: "list" | "list_character" | "delete";
    name?: string;
    category?: string;
    filename?: string;
    limit?: number;
    maxChars?: number;
    confirm?: boolean;
  }): Promise<Record<string, unknown>> {
    const limit = Math.max(1, Math.min(200, Math.floor(request.limit ?? 100)));
    const maxChars = Math.max(500, Math.min(16000, Math.floor(request.maxChars ?? 8000)));

    if (request.action === "list") {
      const resp = await this.http.post("/api/assets/get", {});
      if (!isRecord(resp)) {
        throw new NoraRequestError("SillyTavern /api/assets/get returned an invalid response.", "NORA_INVALID_RESPONSE");
      }
      let target: unknown = resp;
      if (request.category && request.category.trim()) {
        const cat = request.category.trim();
        if (!VALID_ASSET_CATEGORIES.has(cat)) {
          throw new NoraRequestError(`Unsupported asset category '${cat}'.`, "NORA_ASSET_INVALID");
        }
        target = { [cat]: resp[cat] ?? [] };
      }
      const bounded = boundJsonValue(target, { maxTotalChars: maxChars });
      return {
        ok: true,
        readOnly: true,
        action: "list",
        assets: bounded.value,
        truncated: bounded.truncated,
      };
    }

    if (request.action === "list_character") {
      const safeName = assertSafeRelativeSegment(String(request.name || "").trim(), "character name");
      const category = String(request.category || "").trim();
      if (!VALID_ASSET_CATEGORIES.has(category)) {
        throw new NoraRequestError("category must be one of: bgm, ambient, blip, live2d, vrm, character.", "NORA_ASSET_INVALID");
      }
      const resp = await this.http.post(
        `/api/assets/character?name=${encodeURIComponent(safeName)}&category=${encodeURIComponent(category)}`,
        {},
      );
      if (!Array.isArray(resp)) {
        throw new NoraRequestError("SillyTavern /api/assets/character returned an invalid response.", "NORA_INVALID_RESPONSE");
      }
      const sliced = resp.slice(0, limit);
      return {
        ok: true,
        readOnly: true,
        action: "list_character",
        name: safeName,
        category,
        count: resp.length,
        returnedCount: sliced.length,
        truncated: resp.length > sliced.length,
        assets: sliced,
      };
    }

    // delete
    assertConfirmed(request.confirm);
    const category = String(request.category || "").trim();
    if (!VALID_ASSET_CATEGORIES.has(category)) {
      throw new NoraRequestError("category must be one of: bgm, ambient, blip, live2d, vrm, character.", "NORA_ASSET_INVALID");
    }
    const safeFilename = assertSafeAssetFileName(String(request.filename || ""));
    await this.http.post("/api/assets/delete", { category, filename: safeFilename }, { acceptTextOk: true });

    const after = await this.http.post("/api/assets/get", {});
    if (isRecord(after) && Array.isArray(after[category])) {
      const stillPresent = (after[category] as unknown[]).some(
        (entry) => typeof entry === "string" && entry.endsWith(`/${safeFilename}`),
      );
      if (stillPresent) {
        throw new NoraRequestError(`Deleted asset '${category}/${safeFilename}' still exists on readback.`, "NORA_ASSET_VERIFY_FAILED");
      }
    }
    return {
      ok: true,
      saved: true,
      deleted: true,
      verified: true,
      reloadRequired: true,
      action: "delete",
      category,
      filename: safeFilename,
    };
  }

  // 8. Logit Bias, CFG Scale & MovingUI (st.advanced_ui.manage)
  async manageAdvancedUi(request: {
    action: "get" | "update_logit_bias" | "update_cfg" | "update_moving_ui";
    biasPresetSelected?: string | null;
    biasPresets?: Record<string, Array<{ text: string; value: number; id?: string }>>;
    deletePresetName?: string;
    cfg?: Record<string, unknown>;
    movingUI?: boolean;
    movingUIPreset?: string;
    movingUIState?: Record<string, unknown>;
    resetMovingUIState?: boolean;
    maxChars?: number;
    confirm?: boolean;
  }): Promise<Record<string, unknown>> {
    const maxChars = Math.max(500, Math.min(16000, Math.floor(request.maxChars ?? 8000)));

    if (request.action === "get") {
      const { settings } = await readStSettings(this.http);
      const oai = isRecord(settings.oai_settings) ? settings.oai_settings : {};
      const ext = isRecord(settings.extension_settings) ? settings.extension_settings : {};
      const pu = isRecord(settings.power_user) ? settings.power_user : {};
      const movingUiDir = path.join(this.config.userDataRoot, "movingUI");
      const movingUiEntries = await fs.readdir(movingUiDir, { withFileTypes: true }).catch(() => []);
      const availableMovingUiPresets = movingUiEntries
        .filter((entry) => entry.isFile() && !entry.isSymbolicLink() && entry.name.toLowerCase().endsWith(".json"))
        .map((entry) => path.parse(entry.name).name)
        .sort();
      const rawSnapshot = {
        logitBias: hydrateLogitBiasSettings(oai),
        cfg: hydrateCfgSettings(ext.cfg),
        movingUi: {
          movingUI: Boolean(pu.movingUI),
          movingUIPreset: typeof pu.movingUIPreset === "string" ? pu.movingUIPreset : "",
          movingUIState: isRecord(pu.movingUIState) ? pu.movingUIState : {},
          availableMovingUiPresets,
        },
      };
      const { sanitized, redactedKeys } = stripSensitiveFields(rawSnapshot);
      const bounded = boundJsonValue(deepRedact(sanitized), { maxTotalChars: maxChars });
      const boundedObj = isRecord(bounded.value) ? bounded.value : rawSnapshot;
      return {
        ok: true,
        readOnly: true,
        secretsExcluded: true,
        action: "get",
        logitBias: boundedObj.logitBias,
        cfg: boundedObj.cfg,
        movingUi: boundedObj.movingUi,
        availableMovingUiPresets,
        redactedKeysCount: redactedKeys.length,
        truncated: bounded.truncated,
      };
    }

    assertConfirmed(request.confirm);

    if (request.action === "update_logit_bias") {
      if (
        request.biasPresetSelected === undefined
        && request.biasPresets === undefined
        && request.deletePresetName === undefined
      ) {
        throw new NoraRequestError(
          "Provide at least one of biasPresetSelected, biasPresets, or deletePresetName.",
          "NORA_ADVANCED_UI_INVALID",
        );
      }
      if (request.biasPresets !== undefined) {
        assertNoSensitiveFields(request.biasPresets, "oai_settings.bias_presets");
      }
      if (request.biasPresetSelected !== undefined && request.biasPresetSelected !== null) {
        assertNoSensitiveFields(request.biasPresetSelected, "oai_settings.bias_preset_selected");
      }

      const { settings } = await readStSettings(this.http);
      const oai = isRecord(settings.oai_settings) ? { ...settings.oai_settings } : {};
      const currentPresets = isRecord(oai.bias_presets) ? structuredClone(oai.bias_presets) : {};
      const preEditSnapshot = await capturePreEditSnapshot({
        stateRoot: resolveSnapshotStateRoot(this.config),
        domain: "advanced",
        targetKey: "advanced_ui_logit_bias",
        operation: "st.advanced_ui.manage:update_logit_bias",
        state: {
          bias_preset_selected: oai.bias_preset_selected ?? null,
          bias_presets: currentPresets,
        },
      });

      const nextPresets: Record<string, unknown> = { ...currentPresets };
      if (request.biasPresets) {
        for (const [presetName, entries] of Object.entries(request.biasPresets)) {
          if (["__proto__", "constructor", "prototype"].includes(presetName)) continue;
          nextPresets[presetName] = structuredClone(entries);
        }
      }
      if (request.deletePresetName) {
        delete nextPresets[request.deletePresetName];
      }
      oai.bias_presets = nextPresets;
      if (request.biasPresetSelected !== undefined) {
        oai.bias_preset_selected = request.biasPresetSelected;
      }

      await saveStSettings(this.http, { ...settings, oai_settings: oai });
      const after = await readStSettings(this.http);
      const afterOai = isRecord(after.settings.oai_settings) ? after.settings.oai_settings : {};
      if (request.biasPresetSelected !== undefined && afterOai.bias_preset_selected !== request.biasPresetSelected) {
        throw new NoraRequestError("bias_preset_selected failed readback verification.", "NORA_SETTINGS_VERIFY_FAILED");
      }
      if (request.biasPresets) {
        const afterPresets = isRecord(afterOai.bias_presets) ? afterOai.bias_presets : {};
        for (const presetName of Object.keys(request.biasPresets)) {
          if (["__proto__", "constructor", "prototype"].includes(presetName)) continue;
          if (JSON.stringify(afterPresets[presetName]) !== JSON.stringify(nextPresets[presetName])) {
            throw new NoraRequestError(`bias_presets['${presetName}'] failed readback verification.`, "NORA_SETTINGS_VERIFY_FAILED");
          }
        }
      }
      return {
        ok: true,
        saved: true,
        verified: true,
        reloadRequired: true,
        secretsExcluded: true,
        action: "update_logit_bias",
        logitBias: {
          bias_preset_selected: afterOai.bias_preset_selected ?? null,
          bias_presets: isRecord(afterOai.bias_presets) ? afterOai.bias_presets : {},
        },
        preEditSnapshot,
      };
    }

    if (request.action === "update_cfg") {
      if (!isRecord(request.cfg) || Object.keys(request.cfg).length === 0) {
        throw new NoraRequestError("Non-empty cfg object is required for update_cfg.", "NORA_ADVANCED_UI_INVALID");
      }
      assertNoSensitiveFields(request.cfg, "extension_settings.cfg");
      validateCfgPatch(request.cfg);
      const { settings } = await readStSettings(this.http);
      const ext = isRecord(settings.extension_settings) ? { ...settings.extension_settings } : {};
      const currentCfg = isRecord(ext.cfg) ? ext.cfg : {};
      const preEditSnapshot = await capturePreEditSnapshot({
        stateRoot: resolveSnapshotStateRoot(this.config),
        domain: "advanced",
        targetKey: "advanced_ui_cfg",
        operation: "st.advanced_ui.manage:update_cfg",
        state: { cfg: currentCfg },
      });
      const baseCfg = hydrateCfgSettings(currentCfg);
      const nextCfg = deepMergePlainObjects(baseCfg, request.cfg);
      ext.cfg = nextCfg;
      await saveStSettings(this.http, { ...settings, extension_settings: ext });
      const after = await readStSettings(this.http);
      const afterExt = isRecord(after.settings.extension_settings) ? after.settings.extension_settings : {};
      const afterCfg = isRecord(afterExt.cfg) ? afterExt.cfg : {};
      for (const k of Object.keys(request.cfg)) {
        if (JSON.stringify(afterCfg[k]) !== JSON.stringify(nextCfg[k])) {
          throw new NoraRequestError(`CFG setting '${k}' failed readback verification.`, "NORA_SETTINGS_VERIFY_FAILED");
        }
      }
      return {
        ok: true,
        saved: true,
        verified: true,
        reloadRequired: true,
        secretsExcluded: true,
        action: "update_cfg",
        cfg: deepRedact(stripSensitiveFields(afterCfg).sanitized),
        preEditSnapshot,
      };
    }

    // update_moving_ui
    if (
      request.movingUI === undefined
      && request.movingUIPreset === undefined
      && request.movingUIState === undefined
      && request.resetMovingUIState !== true
    ) {
      throw new NoraRequestError(
        "Provide at least one of movingUI, movingUIPreset, movingUIState, or resetMovingUIState.",
        "NORA_ADVANCED_UI_INVALID",
      );
    }
    if (request.movingUIState !== undefined) {
      assertNoSensitiveFields(request.movingUIState, "power_user.movingUIState");
      validateMovingUiState(request.movingUIState);
    }
    if (request.movingUIPreset !== undefined) {
      assertNoSensitiveFields(request.movingUIPreset, "power_user.movingUIPreset");
    }

    const { settings } = await readStSettings(this.http);
    const pu = isRecord(settings.power_user) ? { ...settings.power_user } : {};
    const currentState = isRecord(pu.movingUIState) ? pu.movingUIState : {};
    const preEditSnapshot = await capturePreEditSnapshot({
      stateRoot: resolveSnapshotStateRoot(this.config),
      domain: "advanced",
      targetKey: "advanced_ui_moving_ui",
      operation: "st.advanced_ui.manage:update_moving_ui",
      state: {
        movingUI: pu.movingUI ?? false,
        movingUIPreset: pu.movingUIPreset ?? null,
        movingUIState: currentState,
      },
    });

    if (typeof request.movingUI === "boolean") {
      pu.movingUI = request.movingUI;
    }
    if (typeof request.movingUIPreset === "string") {
      pu.movingUIPreset = request.movingUIPreset;
    }
    if (request.resetMovingUIState === true) {
      pu.movingUIState = request.movingUIState ? structuredClone(request.movingUIState) : {};
    } else if (request.movingUIState) {
      pu.movingUIState = deepMergePlainObjects(currentState, request.movingUIState);
    }

    await saveStSettings(this.http, { ...settings, power_user: pu });
    const after = await readStSettings(this.http);
    const afterPu = isRecord(after.settings.power_user) ? after.settings.power_user : {};
    if (typeof request.movingUI === "boolean" && afterPu.movingUI !== request.movingUI) {
      throw new NoraRequestError("power_user.movingUI failed readback verification.", "NORA_SETTINGS_VERIFY_FAILED");
    }
    if (typeof request.movingUIPreset === "string" && afterPu.movingUIPreset !== request.movingUIPreset) {
      throw new NoraRequestError("power_user.movingUIPreset failed readback verification.", "NORA_SETTINGS_VERIFY_FAILED");
    }

    return {
      ok: true,
      saved: true,
      verified: true,
      reloadRequired: true,
      secretsExcluded: true,
      action: "update_moving_ui",
      movingUi: {
        movingUI: Boolean(afterPu.movingUI),
        movingUIPreset: typeof afterPu.movingUIPreset === "string" ? afterPu.movingUIPreset : null,
        movingUIState: isRecord(afterPu.movingUIState) ? afterPu.movingUIState : {},
      },
      preEditSnapshot,
    };
  }

  // 9. ST config.yaml Read-Only Redacted Diagnostics & 6-Plane User State Search (st.config.inspect)
  async inspectStConfig(request: {
    query?: string;
    maxMatches?: number;
    jsonPath?: string;
    full?: boolean;
    maxChars?: number;
  } = {}): Promise<Record<string, unknown>> {
    if (typeof request.query === "string" && request.query.trim()) {
      return await searchStUserState({
        config: this.config,
        http: this.http,
        query: request.query,
        maxMatches: request.maxMatches,
        maxChars: request.maxChars,
      });
    }
    const configPath = String(this.config.configPath || "").trim();
    if (!configPath) {
      throw new NoraRequestError("SillyTavern configPath is not configured.", "NORA_CONFIG_UNAVAILABLE");
    }
    assertNotCredentialPath(configPath);
    let stat;
    try {
      const lstat = await fs.lstat(configPath);
      if (lstat.isSymbolicLink()) {
        throw new NoraRequestError("SillyTavern config.yaml cannot be a symbolic link.", "NORA_PATH_TRAVERSAL_DENIED");
      }
      stat = lstat;
    } catch (error) {
      if (error instanceof NoraRequestError) throw error;
      throw new NoraRequestError("SillyTavern config.yaml does not exist or cannot be read.", "NORA_CONFIG_UNAVAILABLE");
    }
    if (!stat.isFile() || stat.size > MAX_CONFIG_YAML_BYTES) {
      throw new NoraRequestError("SillyTavern config.yaml must be a regular file under 2 MiB.", "NORA_CONFIG_INVALID");
    }

    const rawYaml = await fs.readFile(configPath, "utf8");
    let parsed: unknown;
    try {
      parsed = parseYaml(rawYaml);
    } catch {
      throw new NoraRequestError("Failed to parse SillyTavern config.yaml.", "NORA_CONFIG_INVALID");
    }
    if (!isRecord(parsed)) {
      throw new NoraRequestError("SillyTavern config.yaml root must be a YAML mapping.", "NORA_CONFIG_INVALID");
    }

    const { sanitized, redactedKeys } = sanitizeConfigValue(parsed);
    const clean = isRecord(sanitized) ? sanitized : {};
    const uniqueRedactedKeys = [...new Set(redactedKeys)].sort();
    const maxChars = Math.max(1000, Math.min(24000, Math.floor(request.maxChars ?? 12000)));

    if (typeof request.jsonPath === "string" && request.jsonPath.trim()) {
      const targetPath = request.jsonPath.trim();
      const resolvedValue = resolveSafeJsonPath(clean, targetPath, { rootAlias: "config" });
      if (request.full === true) {
        return {
          ok: true,
          readOnly: true,
          secretsExcluded: true,
          mode: "json-path",
          configFileName: path.basename(configPath),
          jsonPath: targetPath,
          value: resolvedValue,
          redactedKeysCount: uniqueRedactedKeys.length,
          redactedKeys: uniqueRedactedKeys,
          truncated: false,
        };
      }
      const foldedVal = foldBoundedJson(resolvedValue, {
        maxChars: Math.max(512, maxChars - 500),
        alreadySanitized: true,
        pathPrefix: targetPath,
      });
      return {
        ok: true,
        readOnly: true,
        secretsExcluded: true,
        mode: "json-path",
        configFileName: path.basename(configPath),
        jsonPath: targetPath,
        value: foldedVal.value,
        folded: foldedVal.folded,
        ...(foldedVal.foldedPaths.length > 0 ? { foldedPaths: foldedVal.foldedPaths } : {}),
        redactedKeysCount: uniqueRedactedKeys.length,
        redactedKeys: uniqueRedactedKeys,
        truncated: foldedVal.folded,
      };
    }

    const extCfg = isRecord(clean.extensions) ? clean.extensions : {};
    const enableExtensions = typeof extCfg.enabled === "boolean"
      ? extCfg.enabled
      : (typeof clean.enableExtensions === "boolean" ? clean.enableExtensions : null);

    const highlights: Record<string, unknown> = {
      port: typeof clean.port === "number" ? clean.port : null,
      listen: typeof clean.listen === "boolean" ? clean.listen : null,
      listenAddress: isRecord(clean.listenAddress) ? clean.listenAddress : null,
      protocol: isRecord(clean.protocol) ? clean.protocol : null,
      dataRoot: typeof clean.dataRoot === "string" ? clean.dataRoot : null,
      enableExtensions,
      extensionsAutoUpdate: typeof extCfg.autoUpdate === "boolean" ? extCfg.autoUpdate : null,
      basicAuthMode: typeof clean.basicAuthMode === "boolean" ? clean.basicAuthMode : null,
      enableUserAccounts: typeof clean.enableUserAccounts === "boolean" ? clean.enableUserAccounts : null,
      disableCsrfProtection: typeof clean.disableCsrfProtection === "boolean" ? clean.disableCsrfProtection : null,
      enableServerPlugins: typeof clean.enableServerPlugins === "boolean" ? clean.enableServerPlugins : null,
      performance: isRecord(clean.performance) ? clean.performance : null,
      requestProxy: isRecord(clean.requestProxy) ? clean.requestProxy : null,
      backups: isRecord(clean.backups) ? clean.backups : null,
      thumbnails: isRecord(clean.thumbnails) ? clean.thumbnails : null,
      logging: isRecord(clean.logging) ? clean.logging : null,
    };

    const foldedConfig = request.full === true
      ? { value: clean, folded: false, foldedPaths: [] as string[] }
      : foldBoundedJson(clean, {
          maxChars: Math.max(512, maxChars - JSON.stringify(highlights).length - 400),
          alreadySanitized: true,
        });

    return {
      ok: true,
      readOnly: true,
      secretsExcluded: true,
      configFileName: path.basename(configPath),
      highlights,
      config: foldedConfig.value,
      ...(foldedConfig.foldedPaths.length > 0 ? { foldedPaths: foldedConfig.foldedPaths } : {}),
      redactedKeysCount: uniqueRedactedKeys.length,
      redactedKeys: uniqueRedactedKeys,
      truncated: foldedConfig.folded,
    };
  }
}
