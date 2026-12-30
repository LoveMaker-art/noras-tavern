import fs from "node:fs/promises";
import path from "node:path";
import type { NoraMcpConfig } from "../config.js";
import { NoraRequestError } from "../errors.js";
import { assertSafeRelativeSegment, resolveInsideRoot } from "./path-guard.js";
import { deepRedact } from "./redact.js";
import {
  assertConfirmed,
  atomicWriteTextFile,
  type HttpSubset,
  isRecord,
  readStSettings,
  stripSensitiveFields,
} from "./st-helpers.js";

export type PreEditSnapshotDomain =
  | "preset"
  | "worldbook"
  | "regex"
  | "quick-reply"
  | "character"
  | "appearance"
  | "tag"
  | "theme"
  | "persona"
  | "variables"
  | "snapshot"
  | "ledger"
  | "advanced";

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

export interface ManageSnapshotsRequest {
  action: "list_st" | "list_pre_edit" | "make_st" | "restore_st";
  name?: string;
  domain?: PreEditSnapshotDomain;
  limit?: number;
  confirm?: boolean;
}

const VALID_PRE_EDIT_DOMAINS = new Set<string>([
  "preset",
  "worldbook",
  "regex",
  "quick-reply",
  "character",
  "appearance",
  "tag",
  "theme",
  "persona",
  "variables",
  "snapshot",
  "ledger",
  "advanced",
]);

/**
 * Manage official SillyTavern native settings snapshots (/api/settings/*-snapshot*)
 * and local st-pre-edit-snapshots rolling backups. Zero plaintext secrets.
 */
export async function manageSnapshots(
  config: Partial<Pick<NoraMcpConfig, "stateRoot" | "userDataRoot">>,
  http: Pick<HttpSubset, "post">,
  request: ManageSnapshotsRequest,
): Promise<Record<string, unknown>> {
  const limit = Math.max(1, Math.min(200, Math.floor(request.limit ?? 50)));

  if (request.action === "list_st") {
    const raw = await http.post("/api/settings/get-snapshots", {});
    if (!Array.isArray(raw)) {
      throw new NoraRequestError("SillyTavern snapshots endpoint returned an invalid response.", "NORA_INVALID_RESPONSE");
    }
    const normalized = raw
      .filter(isRecord)
      .filter((item) => typeof item.name === "string" && item.name.trim().length > 0)
      .map((item) => {
        const dateMs = typeof item.date === "number" && Number.isFinite(item.date) ? item.date : 0;
        return {
          name: String(item.name),
          date: dateMs,
          isoDate: dateMs > 0 ? new Date(dateMs).toISOString() : null,
          size: typeof item.size === "number" && Number.isFinite(item.size) ? item.size : 0,
        };
      })
      .sort((a, b) => b.date - a.date);
    const sliced = normalized.slice(0, limit);
    return {
      ok: true,
      readOnly: true,
      secretsExcluded: true,
      action: "list_st",
      count: normalized.length,
      returnedCount: sliced.length,
      truncated: normalized.length > sliced.length,
      snapshots: sliced,
    };
  }

  if (request.action === "list_pre_edit") {
    const stateRoot = resolveSnapshotStateRoot(config);
    const snapshotsRoot = path.join(stateRoot, PRE_EDIT_SNAPSHOTS_DIR);
    let domainsToScan: string[] = [];
    if (request.domain) {
      const safeDomain = assertSafeRelativeSegment(request.domain, "snapshot domain");
      if (!VALID_PRE_EDIT_DOMAINS.has(safeDomain)) {
        throw new NoraRequestError(`Unsupported snapshot domain '${safeDomain}'.`, "NORA_SNAPSHOT_INVALID");
      }
      domainsToScan = [safeDomain];
    } else {
      const entries = await fs.readdir(snapshotsRoot, { withFileTypes: true }).catch(() => []);
      domainsToScan = entries
        .filter((entry) => entry.isDirectory() && !entry.isSymbolicLink() && VALID_PRE_EDIT_DOMAINS.has(entry.name))
        .map((entry) => entry.name)
        .sort();
    }

    const items: Array<{ domain: string; name: string; size: number; modifiedAt: string; mtimeMs: number }> = [];
    for (const domain of domainsToScan) {
      let domainDir: string;
      try {
        domainDir = await resolveInsideRoot(snapshotsRoot, domain, { rejectSymlinkLeaf: true });
      } catch {
        continue;
      }
      const files = await fs.readdir(domainDir, { withFileTypes: true }).catch(() => []);
      for (const file of files) {
        if (!file.isFile() || file.isSymbolicLink() || !file.name.toLowerCase().endsWith(".json")) continue;
        try {
          const fullPath = await resolveInsideRoot(domainDir, file.name, { rejectSymlinkLeaf: true });
          const stat = await fs.stat(fullPath);
          items.push({
            domain,
            name: file.name,
            size: stat.size,
            modifiedAt: new Date(stat.mtimeMs).toISOString(),
            mtimeMs: stat.mtimeMs,
          });
        } catch {
          // Ignore unreadable or symlinked entries
        }
      }
    }
    items.sort((a, b) => b.mtimeMs - a.mtimeMs);
    const sliced = items.slice(0, limit).map(({ mtimeMs: _ms, ...rest }) => rest);
    return {
      ok: true,
      readOnly: true,
      secretsExcluded: true,
      action: "list_pre_edit",
      snapshotRoot: snapshotsRoot,
      count: items.length,
      returnedCount: sliced.length,
      truncated: items.length > sliced.length,
      snapshots: sliced,
    };
  }

  assertConfirmed(request.confirm);

  if (request.action === "make_st") {
    await http.post("/api/settings/make-snapshot", {}, { acceptTextOk: true });
    const afterList = await manageSnapshots(config, http, { action: "list_st", limit: 20 });
    const list = Array.isArray(afterList.snapshots) ? afterList.snapshots : [];
    return {
      ok: true,
      saved: true,
      verified: true,
      reloadRequired: false,
      secretsExcluded: true,
      action: "make_st",
      count: typeof afterList.count === "number" ? afterList.count : list.length,
      latestSnapshot: list[0] ?? null,
    };
  }

  // restore_st
  if (!request.name || !request.name.trim()) {
    throw new NoraRequestError("name is required for restore_st.", "NORA_SNAPSHOT_INVALID");
  }
  const safeName = assertSafeRelativeSegment(request.name.trim(), "snapshot name");
  const existingList = await manageSnapshots(config, http, { action: "list_st", limit: 200 });
  const existingSnapshots = Array.isArray(existingList.snapshots) ? existingList.snapshots.filter(isRecord) : [];
  if (!existingSnapshots.some((snap) => snap.name === safeName)) {
    throw new NoraRequestError(`Settings snapshot '${safeName}' was not found.`, "NORA_SNAPSHOT_NOT_FOUND");
  }

  // Capture a sanitized pre-restore rolling snapshot before overwriting settings.json
  const current = await readStSettings(http);
  const preEditSnapshot = await capturePreEditSnapshot({
    stateRoot: resolveSnapshotStateRoot(config),
    domain: "snapshot",
    targetKey: "settings_restore",
    operation: "st.snapshot.manage:restore_st",
    state: { targetSnapshot: safeName, previousSettings: current.settings },
  });

  await http.post("/api/settings/restore-snapshot", { name: safeName }, { acceptTextOk: true });
  // Verify restored settings are valid JSON and readable (zero plaintext echoed)
  await readStSettings(http);

  return {
    ok: true,
    saved: true,
    verified: true,
    restored: true,
    reloadRequired: true,
    secretsExcluded: true,
    action: "restore_st",
    name: safeName,
    preEditSnapshot,
  };
}
