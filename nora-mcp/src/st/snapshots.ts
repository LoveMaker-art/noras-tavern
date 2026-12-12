import fs from "node:fs/promises";
import path from "node:path";
import { assertSafeRelativeSegment, resolveInsideRoot } from "./path-guard.js";
import { deepRedact } from "./redact.js";
import { atomicWriteTextFile, stripSensitiveFields } from "./st-helpers.js";

export type PreEditSnapshotDomain =
  | "preset"
  | "worldbook"
  | "regex"
  | "quick-reply"
  | "character"
  | "appearance"
  | "tag"
  | "theme";

export const DEFAULT_MAX_PRE_EDIT_SNAPSHOTS = 5;
export const PRE_EDIT_SNAPSHOTS_DIR = "st-pre-edit-snapshots";

export interface PreEditSnapshotReceipt {
  path: string;
  domain: PreEditSnapshotDomain;
  targetKey: string;
  safeKey: string;
  operation: string;
  capturedAt: string;
  retainedCount: number;
  prunedCount: number;
  maxRetained: number;
  redactedKeysCount: number;
}

let lastTimestampMs = 0;
let timestampSeq = 0;

function nextSnapshotTimestamp(): { stamp: string; iso: string } {
  const nowMs = Date.now();
  if (nowMs <= lastTimestampMs) {
    timestampSeq += 1;
  } else {
    lastTimestampMs = nowMs;
    timestampSeq = 0;
  }
  const dt = new Date(lastTimestampMs);
  const pad = (n: number, width = 2) => String(n).padStart(width, "0");
  const stamp = [
    dt.getUTCFullYear(),
    pad(dt.getUTCMonth() + 1),
    pad(dt.getUTCDate()),
    "T",
    pad(dt.getUTCHours()),
    pad(dt.getUTCMinutes()),
    pad(dt.getUTCSeconds()),
    pad(dt.getUTCMilliseconds(), 3),
    "Z-",
    pad(timestampSeq, 4),
  ].join("");
  return { stamp, iso: dt.toISOString() };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function sanitizeSnapshotKey(rawKey: string): string {
  const cleaned = String(rawKey || "")
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^[._-]+|[._-]+$/g, "")
    .slice(0, 80);
  const candidate = cleaned || "target";
  return assertSafeRelativeSegment(candidate, "snapshot key");
}

export function resolveSnapshotStateRoot(config: { stateRoot?: string; userDataRoot?: string }): string {
  if (typeof config.stateRoot === "string" && config.stateRoot.trim()) {
    return path.resolve(config.stateRoot);
  }
  if (typeof config.userDataRoot === "string" && config.userDataRoot.trim()) {
    return path.dirname(path.resolve(config.userDataRoot));
  }
  throw new Error("stateRoot or userDataRoot is required to write pre-edit snapshots.");
}

/**
 * Capture a sanitized, secret-free JSON snapshot immediately before a mutating ST write.
 * Stores snapshots under `<stateRoot>/st-pre-edit-snapshots/<domain>/<safeKey>-<timestamp>.json`
 * and automatically rolls per-target history to retain only the newest `maxRetained` (default 5) files.
 */
export async function capturePreEditSnapshot(params: {
  stateRoot: string;
  domain: PreEditSnapshotDomain;
  targetKey: string;
  operation: string;
  state: unknown;
  maxRetained?: number;
}): Promise<PreEditSnapshotReceipt> {
  const safeDomain = assertSafeRelativeSegment(params.domain, "snapshot domain") as PreEditSnapshotDomain;
  const safeKey = sanitizeSnapshotKey(params.targetKey);
  const maxRetained = Math.max(1, Math.min(20, Math.floor(params.maxRetained ?? DEFAULT_MAX_PRE_EDIT_SNAPSHOTS)));

  const domainDir = path.join(path.resolve(params.stateRoot), PRE_EDIT_SNAPSHOTS_DIR, safeDomain);
  await fs.mkdir(domainDir, { recursive: true, mode: 0o700 });

  const { stamp, iso } = nextSnapshotTimestamp();
  const fileName = `${safeKey}-${stamp}.json`;
  const targetPath = await resolveInsideRoot(domainDir, fileName, {
    mustExist: false,
    rejectSymlinkLeaf: true,
  });

  // Never persist secrets: recursively strip sensitive keys and redact secret-shaped strings.
  const { sanitized, redactedKeys } = stripSensitiveFields(params.state);
  const envelope = deepRedact({
    schema: "st-pre-edit-snapshot/v1",
    capturedAt: iso,
    domain: safeDomain,
    targetKey: params.targetKey,
    safeKey,
    operation: params.operation,
    redactedKeys,
    state: sanitized,
  });

  await atomicWriteTextFile(targetPath, `${JSON.stringify(envelope, null, 2)}\n`, 0o600);

  // Rolling retention: keep only the latest `maxRetained` snapshots for this exact safeKey.
  const targetPattern = new RegExp(`^${escapeRegExp(safeKey)}-\\d{8}T\\d{9}Z-\\d{4}\\.json$`);
  const entries = await fs.readdir(domainDir, { withFileTypes: true }).catch(() => []);
  const matching = entries
    .filter((entry) => entry.isFile() && !entry.isSymbolicLink() && targetPattern.test(entry.name))
    .map((entry) => entry.name)
    .sort();

  let prunedCount = 0;
  while (matching.length > maxRetained) {
    const oldest = matching.shift();
    if (!oldest) break;
    try {
      const oldestPath = await resolveInsideRoot(domainDir, oldest, { rejectSymlinkLeaf: true });
      await fs.unlink(oldestPath);
      prunedCount += 1;
    } catch {
      // Ignore already-deleted files during concurrent pruning
    }
  }

  return {
    path: targetPath,
    domain: safeDomain,
    targetKey: params.targetKey,
    safeKey,
    operation: params.operation,
    capturedAt: iso,
    retainedCount: matching.length,
    prunedCount,
    maxRetained,
    redactedKeysCount: redactedKeys.length,
  };
}
