import fs from "node:fs/promises";
import path from "node:path";
import { NoraRequestError } from "../errors.js";

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "[::1]", "::1"]);

const FORBIDDEN_CREDENTIAL_BASENAMES = new Set([
  "secrets.json",
  "cookie-secret.txt",
  ".env",
  "id_rsa",
  "id_ed25519",
  "id_ecdsa",
  "credentials.json",
]);

const FORBIDDEN_CREDENTIAL_PATTERNS = [
  /^\.env(\..+)?$/i,
  /liveware.*secret/i,
  /secret.*liveware/i,
  /\.pem$/i,
  /\.key$/i,
  /\.p12$/i,
  /\.pfx$/i,
];

/**
 * Guardrail #1: Enforce strictly local loopback HTTP origin (no remote hosts,
 * no HTTPS/Liveware public URLs, no credentials, no subpaths/query/hash).
 */
export function assertLoopbackUrl(baseUrl: string): URL {
  let url: URL;
  try {
    url = new URL(String(baseUrl || "").replace(/\/+$/, ""));
  } catch {
    throw new NoraRequestError(
      "Use a loopback HTTP origin. Launch MCP on the Tavern machine over SSH, not against Liveware.",
      "NORA_NON_LOOPBACK_DENIED",
    );
  }
  if (
    url.protocol !== "http:"
    || !LOOPBACK_HOSTS.has(url.hostname)
    || url.username
    || url.password
    || url.search
    || url.hash
    || url.pathname !== "/"
  ) {
    throw new NoraRequestError(
      "Use a loopback HTTP origin. Launch MCP on the Tavern machine over SSH, not against Liveware.",
      "NORA_NON_LOOPBACK_DENIED",
    );
  }
  return url;
}

/**
 * Guardrail #1: Validate a single path segment (folder name, filename, etc.).
 */
export function assertSafeRelativeSegment(value: string, label = "name"): string {
  const raw = String(value ?? "");
  if (
    !raw
    || raw !== raw.trim()
    || raw === "."
    || raw === ".."
    || raw.includes("/")
    || raw.includes("\\")
    || raw.includes("\0")
    || /[\r\n\t]/.test(raw)
    || ["__proto__", "constructor", "prototype"].includes(raw)
  ) {
    throw new NoraRequestError(`Invalid ${label}: path traversal or reserved segment rejected.`, "NORA_PATH_TRAVERSAL_DENIED");
  }
  return raw;
}

/**
 * Guardrail #6: Hard-block reading credential files (secrets.json, .env, Liveware keys, private keys).
 */
export function assertNotCredentialPath(filePath: string): void {
  const normalized = String(filePath || "").replace(/\\/g, "/");
  const base = path.posix.basename(normalized).toLowerCase();
  if (
    FORBIDDEN_CREDENTIAL_BASENAMES.has(base)
    || FORBIDDEN_CREDENTIAL_PATTERNS.some((pattern) => pattern.test(base))
  ) {
    throw new NoraRequestError("Reading credential or secret files is strictly forbidden.", "NORA_CREDENTIAL_ACCESS_DENIED");
  }
}

export interface ResolveInsideOptions {
  allowEqual?: boolean;
  mustExist?: boolean;
  rejectSymlinkLeaf?: boolean;
  code?: string;
}

/**
 * Guardrail #1: Resolve targetPath and prove via fs.realpath that it resides strictly
 * inside rootDir without '..' traversal or symlink escape.
 */
export async function resolveInsideRoot(
  rootDir: string,
  targetPath: string,
  options: ResolveInsideOptions = {},
): Promise<string> {
  const code = options.code || "NORA_PATH_TRAVERSAL_DENIED";
  const allowEqual = options.allowEqual === true;
  const mustExist = options.mustExist !== false;
  const rejectSymlinkLeaf = options.rejectSymlinkLeaf === true;

  if (!targetPath || typeof targetPath !== "string" || targetPath.includes("\0")) {
    throw new NoraRequestError("Path is invalid.", code);
  }

  let rootReal: string;
  try {
    rootReal = await fs.realpath(rootDir);
  } catch {
    throw new NoraRequestError("Configured root directory does not exist.", code);
  }

  const candidate = path.isAbsolute(targetPath)
    ? path.resolve(targetPath)
    : path.resolve(rootReal, targetPath);

  // Reject syntactic '..' escape before touching filesystem
  const rawRelative = path.relative(rootReal, candidate);
  if (
    path.isAbsolute(rawRelative)
    || rawRelative === ".."
    || rawRelative.startsWith(`..${path.sep}`)
    || (!allowEqual && !rawRelative)
  ) {
    throw new NoraRequestError("Path escapes allowed directory boundary.", code);
  }

  let targetReal: string;
  try {
    if (rejectSymlinkLeaf) {
      const stat = await fs.lstat(candidate);
      if (stat.isSymbolicLink()) {
        throw new NoraRequestError("Symbolic link target is not allowed.", code);
      }
    }
    targetReal = await fs.realpath(candidate);
  } catch (error) {
    if (error instanceof NoraRequestError) throw error;
    if (mustExist) {
      throw new NoraRequestError("Target path does not exist or cannot be verified.", code);
    }
    const parentReal = await fs.realpath(path.dirname(candidate)).catch(() => {
      throw new NoraRequestError("Target parent directory does not exist.", code);
    });
    const base = assertSafeRelativeSegment(path.basename(candidate), "path segment");
    targetReal = path.join(parentReal, base);
  }

  const realRelative = path.relative(rootReal, targetReal);
  if (
    path.isAbsolute(realRelative)
    || realRelative === ".."
    || realRelative.startsWith(`..${path.sep}`)
    || (!allowEqual && !realRelative)
  ) {
    throw new NoraRequestError("Resolved real path escapes allowed directory boundary.", code);
  }
  return targetReal;
}
