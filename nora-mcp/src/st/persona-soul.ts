import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { NoraMcpConfig } from "../config.js";
import { NoraRequestError } from "../errors.js";

const MAX_SOUL_BYTES = 65536;

function sha256(content: string | Buffer): string {
  return createHash("sha256").update(content).digest("hex");
}

async function resolveHermesHome(config: Pick<NoraMcpConfig, "hermesHome">): Promise<string> {
  if (!config.hermesHome) {
    throw new NoraRequestError("HERMES_HOME is not configured for Nora persona operations.", "NORA_HERMES_HOME_MISSING");
  }
  try {
    const real = await fs.realpath(config.hermesHome);
    const stat = await fs.stat(real);
    if (!stat.isDirectory()) throw new Error("not a directory");
    return real;
  } catch {
    throw new NoraRequestError("Configured HERMES_HOME directory does not exist.", "NORA_HERMES_HOME_MISSING");
  }
}

async function assertSafeSoulPath(hermesHomeReal: string): Promise<{ soulPath: string; exists: boolean }> {
  const soulPath = path.join(hermesHomeReal, "SOUL.md");
  try {
    const stat = await fs.lstat(soulPath);
    if (stat.isSymbolicLink()) {
      throw new NoraRequestError("Refusing to read or modify symlinked SOUL.md.", "NORA_PATH_TRAVERSAL_DENIED");
    }
    if (!stat.isFile()) {
      throw new NoraRequestError("SOUL.md is not a regular file.", "NORA_PATH_TRAVERSAL_DENIED");
    }
    const resolved = await fs.realpath(soulPath);
    if (resolved !== soulPath) {
      throw new NoraRequestError("SOUL.md real path escapes HERMES_HOME.", "NORA_PATH_TRAVERSAL_DENIED");
    }
    return { soulPath, exists: true };
  } catch (error) {
    if (error instanceof NoraRequestError) throw error;
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
      return { soulPath, exists: false };
    }
    throw new NoraRequestError("Unable to inspect SOUL.md safely.", "NORA_PATH_TRAVERSAL_DENIED");
  }
}

async function atomicWritePrivateFile(targetPath: string, content: Buffer): Promise<void> {
  const dir = path.dirname(targetPath);
  const tmpPath = path.join(dir, `.${path.basename(targetPath)}.${randomUUID()}.tmp`);
  const handle = await fs.open(tmpPath, "wx", 0o600);
  try {
    await handle.writeFile(content);
    await handle.sync();
  } catch (error) {
    await handle.close().catch(() => {});
    await fs.unlink(tmpPath).catch(() => {});
    throw error;
  }
  await handle.close();
  try {
    await fs.rename(tmpPath, targetPath);
  } catch (error) {
    await fs.unlink(tmpPath).catch(() => {});
    throw error;
  }
}

/**
 * US-006 Scene 6.2: Read-only inspection of HERMES_HOME/SOUL.md before proposing persona updates.
 */
export async function readSoulFile(config: Pick<NoraMcpConfig, "hermesHome">): Promise<Record<string, unknown>> {
  const hermesHomeReal = await resolveHermesHome(config);
  const { soulPath, exists } = await assertSafeSoulPath(hermesHomeReal);
  if (!exists) {
    return {
      ok: true,
      readOnly: true,
      target: "SOUL.md",
      exists: false,
      content: "",
      sha256: null,
    };
  }
  const content = await fs.readFile(soulPath, "utf8");
  return {
    ok: true,
    readOnly: true,
    target: "SOUL.md",
    exists: true,
    bytes: Buffer.byteLength(content, "utf8"),
    sha256: sha256(content),
    content,
  };
}

export interface UpdateSoulRequest {
  content: string;
  targetFile?: string;
  reason?: string;
  confirm?: boolean;
}

/**
 * US-006 Scene 6.2: Dedicated controlled SOUL.md atomic update tool.
 * - Requires confirm: true (returns CONFIRMATION_REQUIRED otherwise)
 * - Code-layer hard-blocks any targetFile other than "SOUL.md" (never touches AGENTS.md or USER.md)
 * - Rejects empty/whitespace content or symlinked SOUL.md
 * - Automatically creates an immutable private backup in HERMES_HOME/backups/soul/ before atomic replace
 */
export async function updateSoulFile(
  config: Pick<NoraMcpConfig, "hermesHome">,
  request: UpdateSoulRequest,
): Promise<Record<string, unknown>> {
  if (request.confirm !== true) {
    throw new NoraRequestError("Updating Nora's persona (SOUL.md) requires explicit confirm: true.", "CONFIRMATION_REQUIRED");
  }

  if (request.targetFile !== undefined && request.targetFile !== "SOUL.md") {
    throw new NoraRequestError(
      "Only SOUL.md may be updated by this tool. AGENTS.md, USER.md, greeting.md, and other files are protected.",
      "NORA_PROTECTED_FILE_DENIED",
    );
  }

  const nextContent = typeof request.content === "string" ? request.content : "";
  if (!nextContent.trim()) {
    throw new NoraRequestError("SOUL.md content must not be empty.", "NORA_SOUL_CONTENT_EMPTY");
  }
  const nextBytes = Buffer.from(nextContent, "utf8");
  if (nextBytes.length > MAX_SOUL_BYTES) {
    throw new NoraRequestError("SOUL.md content exceeds the 64 KiB safety limit.", "NORA_SOUL_TOO_LARGE");
  }

  const hermesHomeReal = await resolveHermesHome(config);
  const { soulPath, exists } = await assertSafeSoulPath(hermesHomeReal);

  let backupPath: string | null = null;
  let previousSha256: string | null = null;

  if (exists) {
    const previousBytes = await fs.readFile(soulPath);
    previousSha256 = sha256(previousBytes);

    const backupDir = path.join(hermesHomeReal, "backups", "soul");
    await fs.mkdir(backupDir, { recursive: true, mode: 0o700 });
    const backupDirStat = await fs.lstat(backupDir);
    if (backupDirStat.isSymbolicLink()) {
      throw new NoraRequestError("Unsafe symlink backup directory.", "NORA_PATH_TRAVERSAL_DENIED");
    }
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    backupPath = path.join(backupDir, `SOUL.${stamp}.${previousSha256.slice(0, 12)}.md.bak`);
    await atomicWritePrivateFile(backupPath, previousBytes);
  }

  await atomicWritePrivateFile(soulPath, nextBytes);
  const newSha256 = sha256(nextBytes);

  return {
    ok: true,
    saved: true,
    target: "SOUL.md",
    backupPath,
    previousSha256,
    newSha256,
    bytes: nextBytes.length,
    protectedFilesUntouched: ["AGENTS.md", "USER.md", "greeting.md"],
  };
}
