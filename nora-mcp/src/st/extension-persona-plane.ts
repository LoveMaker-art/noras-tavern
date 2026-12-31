import crypto from "node:crypto";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import type { NoraMcpConfig } from "../config.js";
import { NoraRequestError } from "../errors.js";
import { assertNotCredentialPath, assertSafeRelativeSegment, buildAllowedImportRoots, resolveInsideAllowedRoots, resolveInsideRoot } from "./path-guard.js";
import { findCatalogPluginByRef, loadPluginCatalog, matchesCatalogGlobalScript } from "./plugin-catalog.js";
import { deepRedact, redactSecrets } from "./redact.js";
import {
  assertNoUnauthorizedSecrets,
  collectCandidateSecretStrings,
  resolveConnectionPlaceholdersInMemory,
  upgradeClawlingHttpUrl,
} from "./connection-config.js";
import {
  asStringArray,
  assertConfirmed,
  boundJsonValue,
  capturePreEditSnapshot,
  deepMergePlainObjects,
  extractGlobalTavernHelperScripts,
  type HttpSubset,
  isRecord,
  maskSensitiveFields,
  measureJsonChars,
  patchTavernHelperGlobalScripts,
  readStSettings,
  removeTavernHelperGlobalScripts,
  RESERVED_EXTENSION_NAMES,
  resolveSnapshotStateRoot,
  saveStSettings,
  stripSensitiveFields,
  type TavernHelperScriptItemPatch,
  type TavernHelperScriptPatchChange,
  truncateText,
  verifyTavernHelperScriptChanges,
} from "./st-helpers.js";

const execFileAsync = promisify(execFile);

const RESERVED_SETTINGS_KEYS = new Set(["disabledExtensions", "disabled_extensions"]);

const MVU_SHARED_SCHEME_FIELDS = [
  "api地址",
  "密钥",
  "模型名称",
  "破限方案",
  "其他预设名称",
  "随机头部",
  "应答格式",
  "关闭thinking",
  "兼容假流式",
] as const;

function isUnconfiguredOrLocalPlaceholderUrl(rawUrl: unknown): boolean {
  if (typeof rawUrl !== "string") return true;
  const trimmed = rawUrl.trim();
  if (!trimmed) return true;
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    return host === "localhost"
      || host === "127.0.0.1"
      || host === "::1"
      || host === "0.0.0.0"
      || host.endsWith(".local")
      || host.endsWith(".localhost");
  } catch {
    return true;
  }
}

function getMvuSchemeName(entry: Record<string, unknown>): string {
  for (const k of ["name", "方案名称", "名称"]) {
    if (typeof entry[k] === "string" && (entry[k] as string).trim()) {
      return (entry[k] as string).trim();
    }
  }
  return "";
}

function syncMvuExtraModelSettings(
  prevMvu: Record<string, unknown>,
  resolvedPatch: Record<string, unknown>,
  nextMvu: Record<string, unknown>,
): void {
  const patchCfg = isRecord(resolvedPatch["额外模型解析配置"]) ? resolvedPatch["额外模型解析配置"] : null;
  const cfg = isRecord(nextMvu["额外模型解析配置"]) ? nextMvu["额外模型解析配置"] : null;
  if (!patchCfg || !cfg) return;

  const prevCfg = isRecord(prevMvu["额外模型解析配置"]) ? prevMvu["额外模型解析配置"] : {};

  // 1. Bidirectional sync between `密钥` and `customApiKey`, and upgrade http://api.clawling.io
  const hasPatchCnKey = Object.prototype.hasOwnProperty.call(patchCfg, "密钥");
  const hasPatchEnKey = Object.prototype.hasOwnProperty.call(patchCfg, "customApiKey");
  if (hasPatchCnKey && !hasPatchEnKey) {
    cfg.customApiKey = cfg["密钥"];
  } else if (hasPatchEnKey && !hasPatchCnKey) {
    cfg["密钥"] = cfg.customApiKey;
  }

  if (typeof cfg["api地址"] === "string" && cfg["api地址"].trim()) {
    cfg["api地址"] = upgradeClawlingHttpUrl(cfg["api地址"]);
  }

  // Upgrade clawling URL inside patched api方案列表 entries if any
  if (Array.isArray(cfg["api方案列表"])) {
    for (const item of cfg["api方案列表"]) {
      if (isRecord(item) && typeof item["api地址"] === "string" && item["api地址"].trim()) {
        item["api地址"] = upgradeClawlingHttpUrl(item["api地址"]);
      }
    }
  }

  // 2. Default `关闭thinking: true` when initializing extra model from empty/localhost URL without explicit override
  const configuredModelOrUrl = Boolean(
    (typeof patchCfg["api地址"] === "string" && patchCfg["api地址"].trim())
    || (typeof patchCfg["模型名称"] === "string" && patchCfg["模型名称"].trim()),
  );
  const explicitCloseThinking = Object.prototype.hasOwnProperty.call(patchCfg, "关闭thinking");
  if (
    isUnconfiguredOrLocalPlaceholderUrl(prevCfg["api地址"])
    && configuredModelOrUrl
    && !explicitCloseThinking
  ) {
    cfg["关闭thinking"] = true;
  }

  // 3. Bidirectional sync between top-level shared fields and active entry in `api方案列表`
  const activeSchemeName = typeof cfg["当前api方案"] === "string" && cfg["当前api方案"].trim()
    ? cfg["当前api方案"].trim()
    : "默认";
  if (!Array.isArray(cfg["api方案列表"])) return;

  const schemeList = cfg["api方案列表"] as unknown[];
  const activeIdx = schemeList.findIndex(
    (item) => isRecord(item) && getMvuSchemeName(item) === activeSchemeName,
  );
  if (activeIdx < 0) return;

  const activeScheme = schemeList[activeIdx] as Record<string, unknown>;
  const patchedTopShared = MVU_SHARED_SCHEME_FIELDS.some((k) => Object.prototype.hasOwnProperty.call(patchCfg, k))
    || hasPatchEnKey
    || Object.prototype.hasOwnProperty.call(patchCfg, "模型来源");
  const patchedSchemeList = Array.isArray(patchCfg["api方案列表"]);
  const patchedActiveSchemeName = typeof patchCfg["当前api方案"] === "string" && patchCfg["当前api方案"].trim().length > 0;

  if (!patchedTopShared && (patchedActiveSchemeName || patchedSchemeList)) {
    // Scheme -> Top-level sync
    for (const field of MVU_SHARED_SCHEME_FIELDS) {
      if (activeScheme[field] !== undefined) {
        cfg[field] = field === "api地址" && typeof activeScheme[field] === "string"
          ? upgradeClawlingHttpUrl(activeScheme[field])
          : structuredClone(activeScheme[field]);
      }
    }
    if (activeScheme["密钥"] !== undefined) {
      cfg.customApiKey = activeScheme["密钥"];
    } else if (activeScheme.customApiKey !== undefined) {
      cfg["密钥"] = activeScheme.customApiKey;
      cfg.customApiKey = activeScheme.customApiKey;
    }
    if (activeScheme.backend === "custom") {
      cfg["模型来源"] = "自定义";
    }
  } else if (patchedTopShared) {
    // Top-level -> Active scheme sync
    for (const field of MVU_SHARED_SCHEME_FIELDS) {
      if (cfg[field] !== undefined) {
        activeScheme[field] = structuredClone(cfg[field]);
      }
    }
    if (Object.prototype.hasOwnProperty.call(activeScheme, "customApiKey") && cfg["密钥"] !== undefined) {
      activeScheme.customApiKey = cfg["密钥"];
    }
    if (cfg["模型来源"] === "自定义") {
      activeScheme.backend = "custom";
    }
  }
}

function resolveSafeSnapshotRoot(config: ConfigSubset): string {
  const candidate = resolveSnapshotStateRoot(config);
  if (candidate === path.parse(candidate).root && config.userDataRoot) {
    return path.resolve(config.userDataRoot);
  }
  return candidate;
}
const PROTECTED_USER_AVATARS = new Set(["user-default.png"]);
const ALLOWED_AVATAR_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif"]);
const MAX_AVATAR_BYTES = 12 * 1024 * 1024;
const SAFE_GIT_BRANCH_RE = /^[A-Za-z0-9._/-]{1,120}$/;
const MINIMAL_AVATAR_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

export type GitPullFunction = (targetDir: string, options: { timeoutMs: number }) => Promise<string>;

export interface ExtensionPersonaPlaneOptions {
  gitPullFn?: GitPullFunction;
}

type ConfigSubset = Pick<NoraMcpConfig, "userDataRoot" | "stRoot" | "gitTimeoutMs">
  & Partial<Pick<NoraMcpConfig, "stateRoot" | "uploadRoot" | "inboundMediaRoots" | "hermesHome" | "projectRoot">>;

function sanitizeRemoteUrl(raw: unknown): string {
  if (typeof raw !== "string" || !raw.trim()) return "";
  const strippedCreds = raw.trim().replace(/(\/\/)[^/@\s]+@/, "$1");
  return redactSecrets(strippedCreds).slice(0, 300);
}

async function defaultGitPull(targetDir: string, options: { timeoutMs: number }): Promise<string> {
  const { stdout } = await execFileAsync(
    "git",
    [
      "-C",
      targetDir,
      "-c",
      "core.hooksPath=/dev/null",
      "-c",
      "core.symlinks=false",
      "pull",
      "--ff-only",
    ],
    {
      timeout: options.timeoutMs,
      maxBuffer: 2 * 1024 * 1024,
      env: {
        PATH: process.env.PATH || "/usr/local/bin:/usr/bin:/bin",
        HOME: process.env.HOME || "/tmp",
        GIT_TERMINAL_PROMPT: "0",
        GIT_CONFIG_NOSYSTEM: "1",
      },
    },
  );
  return stdout.trim();
}

function normalizeExtensionFolder(extensionName: string): string {
  const raw = String(extensionName || "").trim();
  const stripped = raw.replace(/^third-party\//i, "");
  return assertSafeRelativeSegment(stripped, "extensionName");
}

async function readValidManifest(dir: string): Promise<Record<string, unknown>> {
  const manifestPath = path.join(dir, "manifest.json");
  const stat = await fs.lstat(manifestPath);
  if (!stat.isFile() || stat.isSymbolicLink()) {
    throw new NoraRequestError("Extension manifest.json must be a regular file.", "NORA_EXTENSION_INVALID_MANIFEST");
  }
  const parsed = JSON.parse(await fs.readFile(manifestPath, "utf8"));
  if (!isRecord(parsed) || typeof parsed.display_name !== "string" || !parsed.display_name.trim()) {
    throw new NoraRequestError("Extension manifest.json is invalid.", "NORA_EXTENSION_INVALID_MANIFEST");
  }
  return parsed;
}

export interface UpsertUserPersonaRequest {
  avatarId: string;
  name: string;
  description?: string;
  title?: string;
  position?: number;
  depth?: number;
  role?: number;
  lorebook?: string;
  connections?: Array<{ type: "character" | "group"; id: string }>;
  setDefault?: boolean;
  confirm?: boolean;
}

export class StExtensionPersonaPlane {
  private readonly gitPullFn: GitPullFunction;

  constructor(
    private readonly config: ConfigSubset,
    private readonly http: HttpSubset,
    options: ExtensionPersonaPlaneOptions = {},
  ) {
    this.gitPullFn = options.gitPullFn || defaultGitPull;
  }

  async updateExtension(request: { extensionName: string; confirm?: boolean }): Promise<Record<string, unknown>> {
    assertConfirmed(request.confirm);
    const folderName = normalizeExtensionFolder(request.extensionName);
    const extensionsRoot = path.join(this.config.userDataRoot, "extensions");
    const targetDir = await resolveInsideRoot(extensionsRoot, folderName, { rejectSymlinkLeaf: true });

    const timeoutMs = this.config.gitTimeoutMs || 60000;
    let output = "";
    try {
      output = await this.gitPullFn(targetDir, { timeoutMs });
    } catch (error) {
      const errObj = error as { killed?: boolean; signal?: string; code?: string | number; message?: string };
      const timedOut = Boolean(errObj?.killed || errObj?.signal === "SIGTERM" || errObj?.code === "ETIMEDOUT");
      throw new NoraRequestError(
        timedOut
          ? `Extension update timed out after ${Math.round(timeoutMs / 1000)}s.`
          : `Extension update failed: ${redactSecrets(String(errObj?.message || "unknown error")).slice(0, 240)}`,
        timedOut ? "NORA_EXTENSION_UPDATE_TIMEOUT" : "NORA_EXTENSION_UPDATE_FAILED",
      );
    }

    const manifest = await readValidManifest(targetDir);
    return {
      ok: true,
      saved: true,
      updated: true,
      reloadRequired: true,
      extensionName: `third-party/${folderName}`,
      folderName,
      displayName: String(manifest.display_name),
      version: typeof manifest.version === "string" ? manifest.version : "",
      output: redactSecrets(output).slice(0, 400),
    };
  }

  async uninstallExtension(request: { extensionName: string; confirm?: boolean }): Promise<Record<string, unknown>> {
    assertConfirmed(request.confirm);
    const rawName = String(request.extensionName || "").trim();
    const isExplicitGlobalScriptRef = /^tavern_helper\//i.test(rawName);
    const catalogEntries = await loadPluginCatalog({
      hermesHome: this.config.hermesHome,
      projectRoot: this.config.projectRoot,
    });
    const catalogEntry = findCatalogPluginByRef(catalogEntries, rawName);

    if (catalogEntry?.runtimeCarrier === "tavern_helper_script") {
      const { settings } = await readStSettings(this.http);
      const extSettings = isRecord(settings.extension_settings) ? { ...settings.extension_settings } : {};
      const currentTh = isRecord(extSettings.tavern_helper) ? extSettings.tavern_helper as Record<string, unknown> : {};
      const { nextHelper, removed } = removeTavernHelperGlobalScripts(
        currentTh,
        (script) => matchesCatalogGlobalScript(catalogEntry, script),
      );
      if (removed.length > 0) {
        const snapshotRoot = resolveSafeSnapshotRoot(this.config);
        const preEditSnapshot = await capturePreEditSnapshot({
          stateRoot: snapshotRoot,
          domain: "advanced",
          targetKey: "extension__tavern_helper",
          operation: "st.extension.manage:uninstall",
          state: { extensionKey: "tavern_helper", settings: currentTh },
        });
        extSettings.tavern_helper = nextHelper;
        await saveStSettings(this.http, {
          ...settings,
          extension_settings: extSettings,
        });
        const after = await readStSettings(this.http);
        const afterExt = isRecord(after.settings.extension_settings) ? after.settings.extension_settings : {};
        const remaining = extractGlobalTavernHelperScripts(afterExt.tavern_helper).filter(
          (script) => matchesCatalogGlobalScript(catalogEntry, script),
        );
        if (remaining.length > 0) {
          throw new NoraRequestError(
            `Global script '${catalogEntry.repoName}' still exists after uninstall.`,
            "NORA_EXTENSION_UNINSTALL_FAILED",
          );
        }
        return {
          ok: true,
          saved: true,
          uninstalled: true,
          reloadRequired: true,
          carrier: "tavern_helper_script",
          extensionName: `tavern_helper/${catalogEntry.repoName}`,
          removedScriptIds: removed.map((s) => s.id),
          removedScriptNames: removed.map((s) => s.name),
          preEditSnapshot,
        };
      }
      if (isExplicitGlobalScriptRef) {
        throw new NoraRequestError(
          `Global script '${rawName}' is not installed.`,
          "NORA_EXTENSION_NOT_FOUND",
        );
      }
    }

    const folderName = normalizeExtensionFolder(request.extensionName);

    if (RESERVED_EXTENSION_NAMES.has(folderName.toLowerCase())) {
      throw new NoraRequestError(
        `Built-in or reserved extension '${folderName}' cannot be uninstalled.`,
        "NORA_EXTENSION_RESERVED_NAME",
      );
    }

    const systemExtDir = path.join(this.config.stRoot, "public", "scripts", "extensions", folderName);
    const systemExists = await fs.access(systemExtDir).then(() => true, () => false);
    if (systemExists) {
      throw new NoraRequestError(
        `System extension '${folderName}' cannot be uninstalled.`,
        "NORA_EXTENSION_RESERVED_NAME",
      );
    }

    const extensionsRoot = path.join(this.config.userDataRoot, "extensions");
    const targetDir = await resolveInsideRoot(extensionsRoot, folderName, { rejectSymlinkLeaf: true });
    await fs.rm(targetDir, { recursive: true, force: false });

    const canonicalRef = `third-party/${folderName}`;
    const { settings } = await readStSettings(this.http);
    const extSettings = isRecord(settings.extension_settings) ? { ...settings.extension_settings } : {};
    const currentDisabled = asStringArray(extSettings.disabledExtensions);
    const nextDisabled = currentDisabled.filter(
      (item) => item.toLowerCase() !== canonicalRef.toLowerCase() && item.toLowerCase() !== folderName.toLowerCase(),
    );
    if (nextDisabled.length !== currentDisabled.length) {
      extSettings.disabledExtensions = nextDisabled;
      await saveStSettings(this.http, {
        ...settings,
        extension_settings: extSettings,
      });
    }

    const stillExists = await fs.access(targetDir).then(() => true, () => false);
    if (stillExists) {
      throw new NoraRequestError(`Extension '${folderName}' still exists after uninstall.`, "NORA_EXTENSION_UNINSTALL_FAILED");
    }

    return {
      ok: true,
      saved: true,
      uninstalled: true,
      reloadRequired: true,
      extensionName: canonicalRef,
      folderName,
    };
  }

  async getExtensionSettings(request: {
    extensionKey: string;
    maxChars?: number;
    full?: boolean;
  }): Promise<Record<string, unknown>> {
    const safeKey = assertSafeRelativeSegment(request.extensionKey.trim(), "extensionKey");
    const { settings } = await readStSettings(this.http);
    const extSettings = isRecord(settings.extension_settings) ? settings.extension_settings : {};
    const found = Object.prototype.hasOwnProperty.call(extSettings, safeKey);
    const rawValue = found ? extSettings[safeKey] : null;
    const { sanitized, redactedKeys } = stripSensitiveFields(rawValue);
    const maxChars = Math.max(500, Math.min(32000, Math.floor(request.maxChars ?? 8000)));
    const totalChars = measureJsonChars(sanitized);

    const bounded = request.full === true
      ? { value: sanitized, truncated: false, totalChars }
      : boundJsonValue(sanitized, {
        maxTotalChars: maxChars,
        maxStringChars: 500,
        maxArrayItems: 30,
        maxObjectKeys: 60,
      });

    return {
      ok: true,
      readOnly: true,
      extensionKey: safeKey,
      found,
      redactedKeys,
      truncated: bounded.truncated,
      totalChars: bounded.totalChars,
      settings: bounded.value,
    };
  }

  async updateExtensionSettings(request: {
    extensionKey: string;
    patch?: Record<string, unknown>;
    scriptPatch?: TavernHelperScriptItemPatch[];
    allowSecretWrite?: boolean;
    replace?: boolean;
    confirm?: boolean;
  }): Promise<Record<string, unknown>> {
    assertConfirmed(request.confirm);
    const safeKey = assertSafeRelativeSegment(request.extensionKey.trim(), "extensionKey");
    if (RESERVED_SETTINGS_KEYS.has(safeKey)) {
      throw new NoraRequestError(
        `Use st.extension.manage (action: 'set_enabled') instead of writing '${safeKey}' directly.`,
        "NORA_EXTENSION_SETTINGS_RESERVED",
      );
    }
    const hasScriptPatch = Array.isArray(request.scriptPatch) && request.scriptPatch.length > 0;
    const hasPatch = request.patch !== undefined;
    if (!hasPatch && !hasScriptPatch) {
      throw new NoraRequestError(
        "Provide 'patch' object or 'scriptPatch' array for settings_update.",
        "NORA_INVALID_ARGUMENT",
      );
    }
    if (hasPatch && !isRecord(request.patch)) {
      throw new NoraRequestError("Extension settings patch must be a JSON object.", "NORA_EXTENSION_SETTINGS_INVALID");
    }
    if (hasScriptPatch && safeKey !== "tavern_helper") {
      throw new NoraRequestError(
        "scriptPatch is only supported when extensionKey is 'tavern_helper'.",
        "NORA_INVALID_ARGUMENT",
      );
    }
    const allowSecretWrite = request.allowSecretWrite === true;
    assertNoUnauthorizedSecrets(
      {
        ...(hasPatch ? { patch: request.patch } : {}),
        ...(hasScriptPatch ? { scriptPatch: request.scriptPatch } : {}),
      },
      safeKey,
      { allowSecretWrite },
    );

    const { settings } = await readStSettings(this.http);
    const extSettings = isRecord(settings.extension_settings) ? { ...settings.extension_settings } : {};
    const current = isRecord(extSettings[safeKey]) ? extSettings[safeKey] as Record<string, unknown> : {};
    const snapshotRoot = resolveSafeSnapshotRoot(this.config);

    const extraSecrets: string[] = [];
    let resolvedPatch: Record<string, unknown> | undefined;
    if (hasPatch) {
      const placeholderRes = await resolveConnectionPlaceholdersInMemory(request.patch, settings, {
        userDataRoot: this.config.userDataRoot,
        stateRoot: snapshotRoot,
      });
      resolvedPatch = isRecord(placeholderRes.resolved) ? placeholderRes.resolved : request.patch;
      for (const sec of placeholderRes.resolvedSecrets) {
        if (!extraSecrets.includes(sec)) extraSecrets.push(sec);
      }
      collectCandidateSecretStrings(resolvedPatch, extraSecrets);
    }
    let resolvedScriptPatch: TavernHelperScriptItemPatch[] | undefined;
    if (hasScriptPatch) {
      const scriptPlaceholderRes = await resolveConnectionPlaceholdersInMemory(request.scriptPatch, settings, {
        userDataRoot: this.config.userDataRoot,
        stateRoot: snapshotRoot,
      });
      resolvedScriptPatch = Array.isArray(scriptPlaceholderRes.resolved)
        ? (scriptPlaceholderRes.resolved as TavernHelperScriptItemPatch[])
        : request.scriptPatch;
      for (const sec of scriptPlaceholderRes.resolvedSecrets) {
        if (!extraSecrets.includes(sec)) extraSecrets.push(sec);
      }
      if (allowSecretWrite || scriptPlaceholderRes.usedPlaceholders) {
        collectCandidateSecretStrings(resolvedScriptPatch, extraSecrets);
      }
    }

    let nextValue: Record<string, unknown> = resolvedPatch
      ? (request.replace ? structuredClone(resolvedPatch) : deepMergePlainObjects(current, resolvedPatch))
      : structuredClone(current);

    if (safeKey === "mvu_settings" && resolvedPatch) {
      syncMvuExtraModelSettings(current, resolvedPatch, nextValue);
    }

    let scriptChanges: TavernHelperScriptPatchChange[] = [];
    if (hasScriptPatch && resolvedScriptPatch) {
      const patchedGlobal = patchTavernHelperGlobalScripts(nextValue, resolvedScriptPatch, {
        notFoundCode: "NORA_GLOBAL_SCRIPT_NOT_FOUND",
      });
      nextValue = patchedGlobal.nextHelper;
      scriptChanges = patchedGlobal.changes;
    }

    const preEditSnapshot = await capturePreEditSnapshot({
      stateRoot: snapshotRoot,
      domain: "advanced",
      targetKey: `extension__${safeKey}`,
      operation: "st.extension.manage:settings_update",
      state: { extensionKey: safeKey, settings: current },
    });

    extSettings[safeKey] = nextValue;

    await saveStSettings(this.http, {
      ...settings,
      extension_settings: extSettings,
    });

    const after = await readStSettings(this.http);
    const afterExt = isRecord(after.settings.extension_settings) ? after.settings.extension_settings : {};
    if (!isRecord(afterExt[safeKey])) {
      throw new NoraRequestError("Extension settings update failed readback verification.", "NORA_SETTINGS_VERIFY_FAILED");
    }
    if (scriptChanges.length > 0) {
      verifyTavernHelperScriptChanges(
        extractGlobalTavernHelperScripts(afterExt[safeKey]),
        scriptChanges,
        "NORA_SETTINGS_VERIFY_FAILED",
      );
    }

    collectCandidateSecretStrings(afterExt[safeKey], extraSecrets);
    const { sanitized, redactedKeys } = maskSensitiveFields(afterExt[safeKey], extraSecrets);
    const updatedKeys = [
      ...(resolvedPatch ? Object.keys(resolvedPatch) : []),
      ...(scriptChanges.length > 0 ? ["scriptPatch"] : []),
    ];
    let prioritizedEcho: unknown = sanitized;
    if (isRecord(sanitized) && updatedKeys.length > 0) {
      const ordered: Record<string, unknown> = {};
      for (const k of updatedKeys) {
        if (Object.prototype.hasOwnProperty.call(sanitized, k)) {
          ordered[k] = sanitized[k];
        }
      }
      for (const [k, v] of Object.entries(sanitized)) {
        if (!Object.prototype.hasOwnProperty.call(ordered, k)) {
          ordered[k] = v;
        }
      }
      prioritizedEcho = ordered;
    }
    const bounded = boundJsonValue(prioritizedEcho, {
      maxTotalChars: 8000,
      maxStringChars: 500,
      maxArrayItems: 30,
      maxObjectKeys: 60,
    });

    return deepRedact({
      ok: true,
      saved: true,
      verified: true,
      reloadRequired: true,
      extensionKey: safeKey,
      updatedKeys,
      redactedKeys,
      truncated: bounded.truncated,
      totalChars: bounded.totalChars,
      settings: bounded.value,
      ...(scriptChanges.length > 0 ? { scriptChanges } : {}),
      preEditSnapshot,
    }, extraSecrets);
  }

  async listUserPersonas(options: {
    avatarId?: string;
    full?: boolean;
    maxDescriptionChars?: number;
  } = {}): Promise<Record<string, unknown>> {
    const { settings } = await readStSettings(this.http);
    const powerUser = isRecord(settings.power_user) ? settings.power_user : {};
    const personasMap = isRecord(powerUser.personas) ? powerUser.personas : {};
    const descriptionsMap = isRecord(powerUser.persona_descriptions) ? powerUser.persona_descriptions : {};
    const defaultPersona = typeof powerUser.default_persona === "string" && powerUser.default_persona
      ? powerUser.default_persona
      : null;

    const avatarsDir = path.join(this.config.userDataRoot, "User Avatars");
    const avatarEntries = await fs.readdir(avatarsDir, { withFileTypes: true }).catch(() => []);
    const availableAvatars = avatarEntries
      .filter((entry) => entry.isFile() && /\.(png|jpg|jpeg|webp|gif)$/i.test(entry.name))
      .map((entry) => entry.name)
      .sort();

    const allIds = [...new Set([...Object.keys(personasMap), ...Object.keys(descriptionsMap)])].sort();
    const targetIds = options.avatarId ? allIds.filter((id) => id === options.avatarId) : allIds;
    const rawPersonas = targetIds.map((avatarId) => {
      const descObj = isRecord(descriptionsMap[avatarId]) ? descriptionsMap[avatarId] as Record<string, unknown> : {};
      return {
        avatarId,
        name: typeof personasMap[avatarId] === "string" ? personasMap[avatarId] : path.parse(avatarId).name,
        isDefault: defaultPersona === avatarId,
        description: typeof descObj.description === "string" ? descObj.description : "",
        title: typeof descObj.title === "string" ? descObj.title : "",
        position: typeof descObj.position === "number" ? descObj.position : 0,
        depth: typeof descObj.depth === "number" ? descObj.depth : 2,
        role: typeof descObj.role === "number" ? descObj.role : 0,
        lorebook: typeof descObj.lorebook === "string" ? descObj.lorebook : "",
        connections: Array.isArray(descObj.connections) ? descObj.connections : [],
      };
    });

    const totalChars = measureJsonChars(rawPersonas);
    const wantFull = options.full === true || (Boolean(options.avatarId) && rawPersonas.length === 1);
    const maxDescriptionChars = Math.max(80, Math.floor(options.maxDescriptionChars ?? 300));
    let truncated = false;

    const personas = rawPersonas.map((persona) => {
      if (wantFull) return persona;
      const descRes = truncateText(persona.description, maxDescriptionChars);
      if (!descRes.truncated) return persona;
      truncated = true;
      return {
        ...persona,
        description: descRes.text,
        descriptionLength: descRes.totalChars,
        descriptionTruncated: true,
      };
    });

    const activeAvatarId = typeof settings.user_avatar === "string" && settings.user_avatar.trim()
      ? settings.user_avatar.trim()
      : "user-default.png";
    const activeUsername = typeof settings.username === "string" && settings.username.trim()
      ? settings.username.trim()
      : (typeof personasMap[activeAvatarId] === "string" && String(personasMap[activeAvatarId]).trim()
        ? String(personasMap[activeAvatarId]).trim()
        : "User");
    const activeDescFallback = isRecord(descriptionsMap[activeAvatarId])
      ? descriptionsMap[activeAvatarId] as Record<string, unknown>
      : {};
    const activePersona = {
      avatarId: activeAvatarId,
      name: activeUsername,
      description: typeof powerUser.persona_description === "string"
        ? powerUser.persona_description
        : (typeof activeDescFallback.description === "string" ? activeDescFallback.description : ""),
      position: typeof powerUser.persona_description_position === "number"
        ? powerUser.persona_description_position
        : (typeof activeDescFallback.position === "number" ? activeDescFallback.position : 0),
      depth: typeof powerUser.persona_description_depth === "number"
        ? powerUser.persona_description_depth
        : (typeof activeDescFallback.depth === "number" ? activeDescFallback.depth : 2),
      role: typeof powerUser.persona_description_role === "number"
        ? powerUser.persona_description_role
        : (typeof activeDescFallback.role === "number" ? activeDescFallback.role : 0),
      lorebook: typeof powerUser.persona_description_lorebook === "string"
        ? powerUser.persona_description_lorebook
        : (typeof activeDescFallback.lorebook === "string" ? activeDescFallback.lorebook : ""),
    };

    return {
      ok: true,
      readOnly: true,
      isolatedFromNoraSoul: true,
      defaultPersona,
      activePersona,
      count: personas.length,
      truncated,
      totalChars,
      personas,
      availableAvatars,
    };
  }

  private async ensureUserAvatarFileReady(avatarId: string): Promise<{ created: boolean }> {
    const avatarsDir = path.join(this.config.userDataRoot, "User Avatars");
    await fs.mkdir(avatarsDir, { recursive: true });
    const targetPath = await resolveInsideRoot(avatarsDir, avatarId, {
      mustExist: false,
      rejectSymlinkLeaf: true,
    });
    const existingStat = await fs.lstat(targetPath).catch(() => null);
    if (existingStat) {
      if (!existingStat.isFile() || existingStat.isSymbolicLink()) {
        throw new NoraRequestError(`User avatar path '${avatarId}' is not a regular file.`, "NORA_PERSONA_INVALID");
      }
      if (existingStat.size > 0) {
        return { created: false };
      }
    }

    let seedBytes: Buffer = MINIMAL_AVATAR_PNG;
    const candidateSeeds = [
      path.join(avatarsDir, "user-default.png"),
      path.join(this.config.stRoot, "default", "content", "user-default.png"),
    ];
    for (const candidate of candidateSeeds) {
      const stat = await fs.lstat(candidate).catch(() => null);
      if (stat && stat.isFile() && !stat.isSymbolicLink() && stat.size > 0) {
        seedBytes = await fs.readFile(candidate);
        break;
      }
    }

    const tmpPath = `${targetPath}.tmp-${process.pid}-${crypto.randomUUID()}`;
    const fh = await fs.open(tmpPath, "wx", 0o644);
    try {
      await fh.writeFile(seedBytes);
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
    return { created: true };
  }

  private async cleanupExclusiveUserAvatarFile(avatarId: string): Promise<boolean> {
    if (PROTECTED_USER_AVATARS.has(avatarId.toLowerCase())) {
      return false;
    }
    const avatarsDir = path.join(this.config.userDataRoot, "User Avatars");
    let targetPath: string;
    try {
      targetPath = await resolveInsideRoot(avatarsDir, avatarId, {
        mustExist: false,
        rejectSymlinkLeaf: true,
      });
    } catch {
      return false;
    }
    const stat = await fs.lstat(targetPath).catch(() => null);
    if (!stat || !stat.isFile() || stat.isSymbolicLink()) {
      return false;
    }
    await fs.unlink(targetPath);
    return true;
  }

  async upsertUserPersona(request: UpsertUserPersonaRequest): Promise<Record<string, unknown>> {
    assertConfirmed(request.confirm);
    const avatarId = assertSafeRelativeSegment(request.avatarId.trim(), "avatarId");
    const name = request.name.trim();
    if (!name) {
      throw new NoraRequestError("Persona name must not be empty.", "NORA_PERSONA_INVALID");
    }

    const avatarReady = await this.ensureUserAvatarFileReady(avatarId);

    const { settings } = await readStSettings(this.http);
    const powerUser = isRecord(settings.power_user) ? { ...settings.power_user } : {};
    const personas = isRecord(powerUser.personas) ? { ...powerUser.personas } : {};
    const descriptions = isRecord(powerUser.persona_descriptions) ? { ...powerUser.persona_descriptions } : {};

    const existingDesc = isRecord(descriptions[avatarId]) ? descriptions[avatarId] as Record<string, unknown> : {};
    const nextDesc: Record<string, unknown> = {
      description: request.description ?? (typeof existingDesc.description === "string" ? existingDesc.description : ""),
      position: request.position ?? (typeof existingDesc.position === "number" ? existingDesc.position : 0),
      depth: request.depth ?? (typeof existingDesc.depth === "number" ? existingDesc.depth : 2),
      role: request.role ?? (typeof existingDesc.role === "number" ? existingDesc.role : 0),
      title: request.title ?? (typeof existingDesc.title === "string" ? existingDesc.title : ""),
      ...(request.lorebook !== undefined ? { lorebook: request.lorebook } : (existingDesc.lorebook !== undefined ? { lorebook: existingDesc.lorebook } : {})),
      ...(request.connections !== undefined ? { connections: request.connections } : (existingDesc.connections !== undefined ? { connections: existingDesc.connections } : {})),
    };

    personas[avatarId] = name;
    descriptions[avatarId] = nextDesc;
    powerUser.personas = personas;
    powerUser.persona_descriptions = descriptions;
    if (request.setDefault === true) {
      powerUser.default_persona = avatarId;
    }

    const nextSettings: Record<string, unknown> = { ...settings };
    const shouldSyncRuntime =
      request.setDefault === true
      || settings.user_avatar === avatarId
      || powerUser.default_persona === avatarId;

    if (shouldSyncRuntime) {
      nextSettings.user_avatar = avatarId;
      nextSettings.username = name;
      powerUser.persona_description = typeof nextDesc.description === "string" ? nextDesc.description : "";
      powerUser.persona_description_position = typeof nextDesc.position === "number" ? nextDesc.position : 0;
      powerUser.persona_description_depth = typeof nextDesc.depth === "number" ? nextDesc.depth : 2;
      powerUser.persona_description_role = typeof nextDesc.role === "number" ? nextDesc.role : 0;
      powerUser.persona_description_lorebook = typeof nextDesc.lorebook === "string" ? nextDesc.lorebook : "";
    }

    nextSettings.power_user = powerUser;
    await saveStSettings(this.http, nextSettings);

    const after = await readStSettings(this.http);
    const afterPu = isRecord(after.settings.power_user) ? after.settings.power_user : {};
    const afterPersonas = isRecord(afterPu.personas) ? afterPu.personas : {};
    if (afterPersonas[avatarId] !== name) {
      throw new NoraRequestError("User Persona update failed readback verification.", "NORA_SETTINGS_VERIFY_FAILED");
    }
    if (shouldSyncRuntime && (after.settings.user_avatar !== avatarId || after.settings.username !== name)) {
      throw new NoraRequestError("Active User Persona runtime sync failed readback verification.", "NORA_SETTINGS_VERIFY_FAILED");
    }

    return {
      ok: true,
      saved: true,
      verified: true,
      reloadRequired: true,
      isolatedFromNoraSoul: true,
      avatarId,
      name,
      isDefault: afterPu.default_persona === avatarId,
      runtimeSynced: shouldSyncRuntime,
      avatarFileCreated: avatarReady.created,
      persona: nextDesc,
    };
  }

  async deleteUserPersona(request: { avatarId: string; confirm?: boolean }): Promise<Record<string, unknown>> {
    assertConfirmed(request.confirm);
    const avatarId = assertSafeRelativeSegment(request.avatarId.trim(), "avatarId");

    const { settings } = await readStSettings(this.http);
    const powerUser = isRecord(settings.power_user) ? { ...settings.power_user } : {};
    const personas = isRecord(powerUser.personas) ? { ...powerUser.personas } : {};
    const descriptions = isRecord(powerUser.persona_descriptions) ? { ...powerUser.persona_descriptions } : {};

    if (!Object.prototype.hasOwnProperty.call(personas, avatarId) && !Object.prototype.hasOwnProperty.call(descriptions, avatarId)) {
      throw new NoraRequestError(`User Persona '${avatarId}' not found.`, "NORA_PERSONA_NOT_FOUND");
    }

    delete personas[avatarId];
    delete descriptions[avatarId];
    powerUser.personas = personas;
    powerUser.persona_descriptions = descriptions;
    if (powerUser.default_persona === avatarId) {
      powerUser.default_persona = null;
    }

    const nextSettings: Record<string, unknown> = { ...settings };
    if (settings.user_avatar === avatarId) {
      const fallbackAvatar = (typeof powerUser.default_persona === "string" && powerUser.default_persona && Object.prototype.hasOwnProperty.call(personas, powerUser.default_persona))
        ? powerUser.default_persona
        : (Object.keys(personas).sort()[0] || null);
      if (fallbackAvatar) {
        const fbDesc = isRecord(descriptions[fallbackAvatar]) ? descriptions[fallbackAvatar] as Record<string, unknown> : {};
        nextSettings.user_avatar = fallbackAvatar;
        nextSettings.username = typeof personas[fallbackAvatar] === "string" ? personas[fallbackAvatar] : path.parse(fallbackAvatar).name;
        powerUser.persona_description = typeof fbDesc.description === "string" ? fbDesc.description : "";
        powerUser.persona_description_position = typeof fbDesc.position === "number" ? fbDesc.position : 0;
        powerUser.persona_description_depth = typeof fbDesc.depth === "number" ? fbDesc.depth : 2;
        powerUser.persona_description_role = typeof fbDesc.role === "number" ? fbDesc.role : 0;
        powerUser.persona_description_lorebook = typeof fbDesc.lorebook === "string" ? fbDesc.lorebook : "";
      } else {
        nextSettings.user_avatar = "user-default.png";
        powerUser.persona_description = "";
        powerUser.persona_description_position = 0;
        powerUser.persona_description_depth = 2;
        powerUser.persona_description_role = 0;
        powerUser.persona_description_lorebook = "";
      }
    }

    nextSettings.power_user = powerUser;
    await saveStSettings(this.http, nextSettings);

    const after = await readStSettings(this.http);
    const afterPu = isRecord(after.settings.power_user) ? after.settings.power_user : {};
    const afterPersonas = isRecord(afterPu.personas) ? afterPu.personas : {};
    if (Object.prototype.hasOwnProperty.call(afterPersonas, avatarId)) {
      throw new NoraRequestError("User Persona deletion failed readback verification.", "NORA_SETTINGS_VERIFY_FAILED");
    }

    const avatarFileDeleted = await this.cleanupExclusiveUserAvatarFile(avatarId);

    return {
      ok: true,
      saved: true,
      deleted: true,
      reloadRequired: true,
      isolatedFromNoraSoul: true,
      avatarId,
      avatarFileDeleted,
    };
  }

  async manageUserPersona(request: {
    action: "list_avatars" | "upload_avatar" | "switch_active";
    filePath?: string;
    overwriteName?: string;
    avatarId?: string;
    setDefault?: boolean;
    confirm?: boolean;
  }): Promise<Record<string, unknown>> {
    if (request.action === "list_avatars") {
      const raw = await this.http.post("/api/avatars/get", {});
      let avatars: string[] = [];
      if (Array.isArray(raw)) {
        avatars = raw.filter((item): item is string => typeof item === "string").sort();
      } else if (isRecord(raw) && Array.isArray(raw.avatars)) {
        avatars = raw.avatars.filter((item): item is string => typeof item === "string").sort();
      } else {
        throw new NoraRequestError("Avatars endpoint returned an invalid response.", "NORA_INVALID_RESPONSE");
      }
      return {
        ok: true,
        readOnly: true,
        isolatedFromNoraSoul: true,
        action: "list_avatars",
        count: avatars.length,
        avatars,
      };
    }

    assertConfirmed(request.confirm);

    if (request.action === "upload_avatar") {
      if (!request.filePath || !request.filePath.trim()) {
        throw new NoraRequestError("filePath is required for upload_avatar.", "NORA_PERSONA_INVALID");
      }
      const allowedRoots = buildAllowedImportRoots(this.config);
      if (allowedRoots.length === 0) {
        throw new NoraRequestError("uploadRoot is not configured for avatar upload.", "NORA_IMPORT_PATH_DENIED");
      }
      assertNotCredentialPath(request.filePath);
      const resolved = await resolveInsideAllowedRoots(allowedRoots, request.filePath, {
        rejectSymlinkLeaf: true,
        code: "NORA_IMPORT_PATH_DENIED",
      });
      const ext = path.extname(resolved).toLowerCase();
      if (!ALLOWED_AVATAR_EXTENSIONS.has(ext)) {
        throw new NoraRequestError("User avatar image must be PNG, JPEG, WebP, or GIF.", "NORA_PERSONA_INVALID");
      }
      const stat = await fs.stat(resolved);
      if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_AVATAR_BYTES) {
        throw new NoraRequestError("User avatar image must be a regular file up to 12 MiB.", "NORA_PERSONA_INVALID");
      }
      const bytes = await fs.readFile(resolved);
      const safeFileName = assertSafeRelativeSegment(path.basename(resolved), "avatar filename");
      const safeOverwrite = request.overwriteName
        ? assertSafeRelativeSegment(request.overwriteName.trim(), "overwriteName")
        : undefined;

      const form = new FormData();
      form.set("avatar", new Blob([new Uint8Array(bytes)]), safeFileName);
      if (safeOverwrite) {
        form.set("overwrite_name", safeOverwrite);
      }

      const uploaded = await this.http.post("/api/avatars/upload", form);
      const returnedAvatar = isRecord(uploaded) && typeof uploaded.path === "string" && uploaded.path.trim()
        ? assertSafeRelativeSegment(uploaded.path.trim(), "uploaded avatar path")
        : (safeOverwrite || safeFileName);

      const listAfter = await this.manageUserPersona({ action: "list_avatars" });
      const avatarsAfter = Array.isArray(listAfter.avatars) ? listAfter.avatars : [];
      if (!avatarsAfter.includes(returnedAvatar)) {
        throw new NoraRequestError("Uploaded user avatar was not found on readback.", "NORA_PERSONA_VERIFY_FAILED");
      }

      return {
        ok: true,
        saved: true,
        verified: true,
        reloadRequired: true,
        isolatedFromNoraSoul: true,
        action: "upload_avatar",
        avatarId: returnedAvatar,
        bytes: bytes.length,
      };
    }

    // switch_active
    if (!request.avatarId || !request.avatarId.trim()) {
      throw new NoraRequestError("avatarId is required for switch_active.", "NORA_PERSONA_INVALID");
    }
    const avatarId = assertSafeRelativeSegment(request.avatarId.trim(), "avatarId");
    const { settings } = await readStSettings(this.http);
    const powerUser = isRecord(settings.power_user) ? { ...settings.power_user } : {};
    const personas = isRecord(powerUser.personas) ? powerUser.personas : {};
    const descriptions = isRecord(powerUser.persona_descriptions) ? powerUser.persona_descriptions : {};

    if (!Object.prototype.hasOwnProperty.call(personas, avatarId) && !Object.prototype.hasOwnProperty.call(descriptions, avatarId)) {
      throw new NoraRequestError(`User Persona '${avatarId}' not found.`, "NORA_PERSONA_NOT_FOUND");
    }

    const personaName = typeof personas[avatarId] === "string" && personas[avatarId].trim()
      ? personas[avatarId].trim()
      : path.parse(avatarId).name;
    const descObj = isRecord(descriptions[avatarId]) ? descriptions[avatarId] as Record<string, unknown> : {};
    const nextDescription = typeof descObj.description === "string" ? descObj.description : "";
    const nextPosition = typeof descObj.position === "number" ? descObj.position : 0;
    const nextDepth = typeof descObj.depth === "number" ? descObj.depth : 2;
    const nextRole = typeof descObj.role === "number" ? descObj.role : 0;
    const nextLorebook = typeof descObj.lorebook === "string" ? descObj.lorebook : "";

    const preEditSnapshot = await capturePreEditSnapshot({
      stateRoot: resolveSnapshotStateRoot(this.config),
      domain: "persona",
      targetKey: "active_user_persona",
      operation: "st.user_persona.manage:switch_active",
      state: {
        user_avatar: settings.user_avatar,
        username: settings.username,
        default_persona: powerUser.default_persona,
        persona_description: powerUser.persona_description,
      },
    });

    powerUser.persona_description = nextDescription;
    powerUser.persona_description_position = nextPosition;
    powerUser.persona_description_depth = nextDepth;
    powerUser.persona_description_role = nextRole;
    powerUser.persona_description_lorebook = nextLorebook;
    if (request.setDefault === true) {
      powerUser.default_persona = avatarId;
    }

    await saveStSettings(this.http, {
      ...settings,
      user_avatar: avatarId,
      username: personaName,
      power_user: powerUser,
    });

    const after = await readStSettings(this.http);
    const afterPu = isRecord(after.settings.power_user) ? after.settings.power_user : {};
    if (after.settings.user_avatar !== avatarId || after.settings.username !== personaName) {
      throw new NoraRequestError("Active User Persona switch failed readback verification.", "NORA_SETTINGS_VERIFY_FAILED");
    }

    return {
      ok: true,
      saved: true,
      verified: true,
      reloadRequired: true,
      isolatedFromNoraSoul: true,
      action: "switch_active",
      avatarId,
      name: personaName,
      isDefault: afterPu.default_persona === avatarId,
      preEditSnapshot,
    };
  }

  async manageExtensionGit(request: {
    action: "version" | "branches" | "switch_branch";
    extensionName: string;
    branch?: string;
    global?: boolean;
    confirm?: boolean;
  }): Promise<Record<string, unknown>> {
    const folderName = normalizeExtensionFolder(request.extensionName);
    const canonicalRef = `third-party/${folderName}`;
    const baseBody = {
      extensionName: folderName,
      ...(request.global === true ? { global: true } : {}),
    };

    if (request.action === "version") {
      const resp = await this.http.post("/api/extensions/version", baseBody);
      if (!isRecord(resp)) {
        throw new NoraRequestError("Extension version endpoint returned an invalid response.", "NORA_INVALID_RESPONSE");
      }
      return {
        ok: true,
        readOnly: true,
        action: "version",
        extensionName: canonicalRef,
        folderName,
        currentBranchName: typeof resp.currentBranchName === "string" ? resp.currentBranchName : "",
        currentCommitHash: typeof resp.currentCommitHash === "string" ? resp.currentCommitHash : "",
        isUpToDate: Boolean(resp.isUpToDate),
        remoteUrl: sanitizeRemoteUrl(resp.remoteUrl),
      };
    }

    if (request.action === "branches") {
      const resp = await this.http.post("/api/extensions/branches", baseBody);
      if (!Array.isArray(resp)) {
        throw new NoraRequestError("Extension branches endpoint returned an invalid response.", "NORA_INVALID_RESPONSE");
      }
      const branches = resp.filter(isRecord).map((b) => ({
        current: Boolean(b.current),
        commit: typeof b.commit === "string" ? b.commit : "",
        name: typeof b.name === "string" ? b.name : "",
        label: typeof b.label === "string" ? b.label : "",
      }));
      return {
        ok: true,
        readOnly: true,
        action: "branches",
        extensionName: canonicalRef,
        folderName,
        count: branches.length,
        branches,
      };
    }

    // switch_branch
    assertConfirmed(request.confirm);
    if (RESERVED_EXTENSION_NAMES.has(folderName.toLowerCase())) {
      throw new NoraRequestError(
        `Built-in or reserved extension '${folderName}' branch cannot be switched.`,
        "NORA_EXTENSION_RESERVED_NAME",
      );
    }
    const rawBranch = typeof request.branch === "string" ? request.branch.trim() : "";
    if (!rawBranch || rawBranch.startsWith("-") || rawBranch.includes("..") || !SAFE_GIT_BRANCH_RE.test(rawBranch)) {
      throw new NoraRequestError("Invalid git branch name.", "NORA_EXTENSION_BRANCH_INVALID");
    }

    await this.http.post("/api/extensions/switch", { ...baseBody, branch: rawBranch }, { acceptTextOk: true });

    const expectedLocalBranch = rawBranch.replace(/^origin\//, "");
    const verify = await this.manageExtensionGit({
      action: "version",
      extensionName: folderName,
      global: request.global,
    });
    if (verify.currentBranchName !== expectedLocalBranch) {
      throw new NoraRequestError(
        `Extension branch switch failed readback verification (expected '${expectedLocalBranch}', got '${String(verify.currentBranchName)}').`,
        "NORA_EXTENSION_VERIFY_FAILED",
      );
    }

    return {
      ok: true,
      saved: true,
      verified: true,
      reloadRequired: true,
      action: "switch_branch",
      extensionName: canonicalRef,
      folderName,
      branch: expectedLocalBranch,
      currentCommitHash: verify.currentCommitHash,
      isUpToDate: verify.isUpToDate,
    };
  }
}
