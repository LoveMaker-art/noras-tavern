import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import type { NoraMcpConfig } from "../config.js";
import { NoraRequestError } from "../errors.js";
import { assertSafeRelativeSegment, resolveInsideRoot } from "./path-guard.js";
import { redactSecrets } from "./redact.js";
import {
  asStringArray,
  assertConfirmed,
  assertNoSensitiveFields,
  type HttpSubset,
  isRecord,
  readStSettings,
  RESERVED_EXTENSION_NAMES,
  saveStSettings,
  stripSensitiveFields,
} from "./st-helpers.js";

const execFileAsync = promisify(execFile);

const RESERVED_SETTINGS_KEYS = new Set(["disabledExtensions", "disabled_extensions"]);

export type GitPullFunction = (targetDir: string, options: { timeoutMs: number }) => Promise<string>;

export interface ExtensionPersonaPlaneOptions {
  gitPullFn?: GitPullFunction;
}

type ConfigSubset = Pick<NoraMcpConfig, "userDataRoot" | "stRoot" | "gitTimeoutMs">;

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

  async getExtensionSettings(request: { extensionKey: string }): Promise<Record<string, unknown>> {
    const safeKey = assertSafeRelativeSegment(request.extensionKey.trim(), "extensionKey");
    const { settings } = await readStSettings(this.http);
    const extSettings = isRecord(settings.extension_settings) ? settings.extension_settings : {};
    const found = Object.prototype.hasOwnProperty.call(extSettings, safeKey);
    const rawValue = found ? extSettings[safeKey] : null;
    const { sanitized, redactedKeys } = stripSensitiveFields(rawValue);

    return {
      ok: true,
      readOnly: true,
      extensionKey: safeKey,
      found,
      redactedKeys,
      settings: sanitized,
    };
  }

  async updateExtensionSettings(request: {
    extensionKey: string;
    patch: Record<string, unknown>;
    replace?: boolean;
    confirm?: boolean;
  }): Promise<Record<string, unknown>> {
    assertConfirmed(request.confirm);
    const safeKey = assertSafeRelativeSegment(request.extensionKey.trim(), "extensionKey");
    if (RESERVED_SETTINGS_KEYS.has(safeKey)) {
      throw new NoraRequestError(
        `Use st.extension.set_enabled instead of writing '${safeKey}' directly.`,
        "NORA_EXTENSION_SETTINGS_RESERVED",
      );
    }
    if (!isRecord(request.patch)) {
      throw new NoraRequestError("Extension settings patch must be a JSON object.", "NORA_EXTENSION_SETTINGS_INVALID");
    }
    assertNoSensitiveFields(request.patch, safeKey);

    const { settings } = await readStSettings(this.http);
    const extSettings = isRecord(settings.extension_settings) ? { ...settings.extension_settings } : {};
    const current = isRecord(extSettings[safeKey]) ? extSettings[safeKey] as Record<string, unknown> : {};
    const nextValue = request.replace ? structuredClone(request.patch) : { ...current, ...structuredClone(request.patch) };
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
    const { sanitized, redactedKeys } = stripSensitiveFields(afterExt[safeKey]);

    return {
      ok: true,
      saved: true,
      verified: true,
      reloadRequired: true,
      extensionKey: safeKey,
      updatedKeys: Object.keys(request.patch),
      redactedKeys,
      settings: sanitized,
    };
  }

  async listUserPersonas(): Promise<Record<string, unknown>> {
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
    const personas = allIds.map((avatarId) => {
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

    return {
      ok: true,
      readOnly: true,
      isolatedFromNoraSoul: true,
      defaultPersona,
      count: personas.length,
      personas,
      availableAvatars,
    };
  }

  async upsertUserPersona(request: UpsertUserPersonaRequest): Promise<Record<string, unknown>> {
    assertConfirmed(request.confirm);
    const avatarId = assertSafeRelativeSegment(request.avatarId.trim(), "avatarId");
    const name = request.name.trim();
    if (!name) {
      throw new NoraRequestError("Persona name must not be empty.", "NORA_PERSONA_INVALID");
    }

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

    await saveStSettings(this.http, {
      ...settings,
      power_user: powerUser,
    });

    const after = await readStSettings(this.http);
    const afterPu = isRecord(after.settings.power_user) ? after.settings.power_user : {};
    const afterPersonas = isRecord(afterPu.personas) ? afterPu.personas : {};
    if (afterPersonas[avatarId] !== name) {
      throw new NoraRequestError("User Persona update failed readback verification.", "NORA_SETTINGS_VERIFY_FAILED");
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

    await saveStSettings(this.http, {
      ...settings,
      power_user: powerUser,
    });

    const after = await readStSettings(this.http);
    const afterPu = isRecord(after.settings.power_user) ? after.settings.power_user : {};
    const afterPersonas = isRecord(afterPu.personas) ? afterPu.personas : {};
    if (Object.prototype.hasOwnProperty.call(afterPersonas, avatarId)) {
      throw new NoraRequestError("User Persona deletion failed readback verification.", "NORA_SETTINGS_VERIFY_FAILED");
    }

    return {
      ok: true,
      saved: true,
      deleted: true,
      reloadRequired: true,
      isolatedFromNoraSoul: true,
      avatarId,
    };
  }
}
