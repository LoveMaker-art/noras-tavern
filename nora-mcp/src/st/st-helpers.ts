import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { NoraRequestError } from "../errors.js";
import type { NoraHttpClient } from "../http.js";
import { assertSafeRelativeSegment, resolveInsideRoot } from "./path-guard.js";
import { redactSecrets } from "./redact.js";

export type HttpSubset = Pick<NoraHttpClient, "get" | "post" | "download">;

export const RESERVED_EXTENSION_NAMES = new Set([
  "nora-ui",
  "nora-ledger",
  "nora-mvu",
  "nora-shell",
  "nora-character-status",
  "js-slash-runner",
  "st-prompt-template",
  "regex",
  "memory",
  "tts",
  "translate",
  "vectors",
  "gallery",
  "quick-reply",
  "third-party",
  "attachments",
  "assets",
  "connection-manager",
  "token-counter",
]);

const SENSITIVE_KEY_PATTERN = /(key|token|secret|password|passwd|auth|credential|cookie|bearer)/i;
const SENSITIVE_VALUE_PATTERN = /(?:\bsk-[A-Za-z0-9_-]{4,}|\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_.-]+|\bBearer\s+\S+)/i;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function asStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

export function assertConfirmed(confirm: boolean | undefined): void {
  if (confirm !== true) {
    throw new NoraRequestError("Explicit user confirmation (confirm: true) is required before writing.", "CONFIRMATION_REQUIRED");
  }
}

export function parseSettingsEnvelope(envelope: unknown): Record<string, unknown> {
  if (!isRecord(envelope)) throw new NoraRequestError("SillyTavern settings endpoint returned an invalid response.", "NORA_INVALID_RESPONSE");
  const raw = envelope.settings;
  if (typeof raw === "string") {
    const parsed = JSON.parse(raw);
    if (isRecord(parsed)) return parsed;
  } else if (isRecord(raw)) {
    return raw;
  }
  throw new NoraRequestError("SillyTavern settings payload is missing or invalid.", "NORA_INVALID_RESPONSE");
}

export async function readStSettings(
  http: Pick<NoraHttpClient, "post">,
): Promise<{ envelope: Record<string, unknown>; settings: Record<string, unknown> }> {
  const envelope = await http.post("/api/settings/get", {});
  const settings = parseSettingsEnvelope(envelope);
  return { envelope: envelope as Record<string, unknown>, settings };
}

export async function saveStSettings(
  http: Pick<NoraHttpClient, "post">,
  settings: Record<string, unknown>,
): Promise<void> {
  await http.post("/api/settings/save", settings);
}

export function isSensitiveKeyName(key: string): boolean {
  return SENSITIVE_KEY_PATTERN.test(key);
}

export function assertNoSensitiveFields(value: unknown, currentPath = ""): void {
  if (typeof value === "string") {
    if (SENSITIVE_VALUE_PATTERN.test(value)) {
      throw new NoraRequestError(
        `Credential or secret value is strictly forbidden at '${currentPath || "value"}'.`,
        "NORA_SENSITIVE_FIELD_DENIED",
      );
    }
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      assertNoSensitiveFields(value[i], `${currentPath}[${i}]`);
    }
    return;
  }
  if (isRecord(value)) {
    for (const [k, v] of Object.entries(value)) {
      const nextPath = currentPath ? `${currentPath}.${k}` : k;
      if (isSensitiveKeyName(k)) {
        throw new NoraRequestError(
          `Sensitive credential field '${nextPath}' cannot be written through st-mcp.`,
          "NORA_SENSITIVE_FIELD_DENIED",
        );
      }
      assertNoSensitiveFields(v, nextPath);
    }
  }
}

export function stripSensitiveFields(
  value: unknown,
  currentPath = "",
  redactedKeys: string[] = [],
): { sanitized: unknown; redactedKeys: string[] } {
  if (typeof value === "string") {
    return { sanitized: redactSecrets(value), redactedKeys };
  }
  if (Array.isArray(value)) {
    const sanitized = value.map((item, idx) => stripSensitiveFields(item, `${currentPath}[${idx}]`, redactedKeys).sanitized);
    return { sanitized, redactedKeys };
  }
  if (isRecord(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      const nextPath = currentPath ? `${currentPath}.${k}` : k;
      if (isSensitiveKeyName(k)) {
        redactedKeys.push(nextPath);
        continue;
      }
      out[k] = stripSensitiveFields(v, nextPath, redactedKeys).sanitized;
    }
    return { sanitized: out, redactedKeys };
  }
  return { sanitized: value, redactedKeys };
}

export async function atomicWriteExportFile(
  stateRoot: string,
  fileName: string,
  data: Buffer | string,
): Promise<{ exportPath: string; bytes: number; sha256: string }> {
  const safeName = assertSafeRelativeSegment(fileName, "export fileName");
  const exportsDir = path.join(stateRoot, "exports");
  await fs.mkdir(exportsDir, { recursive: true, mode: 0o700 });
  const targetPath = await resolveInsideRoot(exportsDir, safeName, { mustExist: false, rejectSymlinkLeaf: true });
  const bytes = Buffer.isBuffer(data) ? data : Buffer.from(data, "utf8");
  const tmpPath = `${targetPath}.tmp-${process.pid}-${crypto.randomUUID()}`;
  const fh = await fs.open(tmpPath, "wx", 0o600);
  try {
    await fh.writeFile(bytes);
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
  const sha256 = crypto.createHash("sha256").update(bytes).digest("hex");
  return { exportPath: targetPath, bytes: bytes.length, sha256 };
}

export async function atomicWriteTextFile(targetPath: string, content: string, mode = 0o600): Promise<void> {
  const bytes = Buffer.from(content, "utf8");
  const tmpPath = `${targetPath}.tmp-${process.pid}-${crypto.randomUUID()}`;
  const fh = await fs.open(tmpPath, "wx", mode);
  try {
    await fh.writeFile(bytes);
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
}
