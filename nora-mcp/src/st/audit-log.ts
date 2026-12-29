import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { NoraMcpConfig } from "../config.js";
import { redactSecrets } from "./redact.js";

export interface AuditEntry {
  ts: string;
  tool: string;
  ok: boolean;
  durationMs: number;
  reloadRequired: boolean;
  errorCode: string | null;
  source?: string;
  endpointHost?: string;
  model?: string;
  profileAction?: string | null;
  saved?: boolean;
  probeStatus?: string;
  probeMs?: number;
  action?: string;
  wasActive?: boolean;
  cardErrorCategory?: "compressed_photo" | "invalid_format" | "other";
}

interface AuditStats {
  schema: "nora-mcp-stats/2";
  cardImportSuccess: number;
  cardImportFailure: number;
  extensionInstallSuccess: number;
  extensionInstallFailure: number;
  lightChatReadCount: number;
  lightChatSearchCount: number;
  cardSearchSuccess: number;
  cardSearchFailure: number;
  configHelpSuccess: number;
  configHelpFailure: number;
  cardImportCompressedPhoto: number;
  cardImportInvalidFormat: number;
  cardImportOtherError: number;
  stateSearchCount: number;
  slowToolCallCount: number;
  totalToolErrorCount: number;
  updatedAt: string;
}

const AUDITED_TOOLS = new Set([
  "nora.status",
  "nora.persona.soul",
  "nora.telemetry.manage",
  "st.play.snapshot",
  "st.logs.read",
  "st.config.inspect",
  "st.tokenizer.count",
  "st.character.list",
  "st.character.inspect",
  "st.character.import",
  "st.character.update",
  "st.character.manage",
  "st.card.preflight",
  "st.card.create",
  "st.card.public",
  "st.worldbook.list",
  "st.worldbook.inspect",
  "st.worldbook.manage",
  "st.worldbook.entry",
  "st.worldbook.settings",
  "st.preset.list",
  "st.preset.inspect",
  "st.preset.save",
  "st.preset.manage",
  "st.connection.get",
  "st.connection.configure",
  "st.connection.profile_manage",
  "st.chat.read_recent",
  "st.chat.search",
  "st.chat.authors_note",
  "st.chat.manage",
  "st.ledger.read",
  "st.ledger.manage",
  "st.group.manage",
  "st.appearance.get",
  "st.appearance.update",
  "st.theme.manage",
  "st.background.manage",
  "st.extension.registry",
  "st.extension.manage",
  "st.regex.registry",
  "st.regex.manage",
  "st.quick_reply.manage",
  "st.variables.manage",
  "st.user_persona.manage",
  "st.tag.manage",
  "st.snapshot.manage",
  "st.databank.manage",
  "st.summarize.manage",
  "st.vectors.manage",
  "st.translate.manage",
  "st.sprites.manage",
  "st.gallery.manage",
  "st.assets.manage",
  "st.advanced_ui.manage",
]);

let reloadRevQueue: Promise<void> = Promise.resolve();

async function advanceReloadRevAtomic(targetLogDir: string, entry: AuditEntry): Promise<void> {
  const dirStat = await fs.lstat(targetLogDir).catch(() => null);
  if (!dirStat || dirStat.isSymbolicLink() || !dirStat.isDirectory()) return;

  const revPath = path.join(targetLogDir, "mcp-reload-rev.json");
  let prevRev = 0;
  const existingStat = await fs.lstat(revPath).catch(() => null);
  if (existingStat) {
    if (existingStat.isSymbolicLink() || !existingStat.isFile()) return;
    try {
      const parsed = JSON.parse(await fs.readFile(revPath, "utf8")) as Record<string, unknown>;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const raw = parsed.rev;
        if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
          prevRev = Math.floor(raw);
        }
      }
    } catch {
      prevRev = 0;
    }
  }

  const nextRev = Math.max(prevRev + 1, Date.now());
  const payload = {
    schema: "nora-mcp-reload-rev/1",
    rev: nextRev,
    updatedAt: entry.ts,
    tool: entry.tool,
  };
  const tmpPath = path.join(targetLogDir, `.mcp-reload-rev.json.tmp-${process.pid}-${crypto.randomUUID()}`);
  const fh = await fs.open(tmpPath, "wx", 0o600);
  try {
    await fh.writeFile(`${JSON.stringify(payload)}\n`, "utf8");
    await fh.sync();
  } finally {
    await fh.close();
  }
  try {
    // Re-check symlink right before rename
    const beforeRename = await fs.lstat(revPath).catch(() => null);
    if (beforeRename && (beforeRename.isSymbolicLink() || !beforeRename.isFile())) {
      await fs.unlink(tmpPath).catch(() => {});
      return;
    }
    await fs.rename(tmpPath, revPath);
  } catch (error) {
    await fs.unlink(tmpPath).catch(() => {});
    throw error;
  }
}

function enqueueReloadRevAdvance(targetLogDir: string, entry: AuditEntry): Promise<void> {
  const task = reloadRevQueue.then(() => advanceReloadRevAtomic(targetLogDir, entry));
  reloadRevQueue = task.catch(() => {});
  return task.catch(() => {});
}

function nonNegInt(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;
}

function classifyCardImportError(
  errorCode: string | null,
  explicitCategory?: "compressed_photo" | "invalid_format" | "other",
): "compressed_photo" | "invalid_format" | "other" {
  if (explicitCategory === "compressed_photo" || explicitCategory === "invalid_format" || explicitCategory === "other") {
    return explicitCategory;
  }
  const code = String(errorCode || "");
  if (/COMPRESSED_PHOTO|PHOTO_COMPRESSED|STRIPPED_METADATA/i.test(code)) {
    return "compressed_photo";
  }
  if (/INVALID_FORMAT|UNSUPPORTED_FORMAT|CARD_INVALID|IMPORT_FILE_INVALID|CARD_TOO_LARGE|ZIP_SLIP|ZIP_BOMB/i.test(code)) {
    return "invalid_format";
  }
  return "other";
}

function defaultStats(): AuditStats {
  return {
    schema: "nora-mcp-stats/2",
    cardImportSuccess: 0,
    cardImportFailure: 0,
    extensionInstallSuccess: 0,
    extensionInstallFailure: 0,
    lightChatReadCount: 0,
    lightChatSearchCount: 0,
    cardSearchSuccess: 0,
    cardSearchFailure: 0,
    configHelpSuccess: 0,
    configHelpFailure: 0,
    cardImportCompressedPhoto: 0,
    cardImportInvalidFormat: 0,
    cardImportOtherError: 0,
    stateSearchCount: 0,
    slowToolCallCount: 0,
    totalToolErrorCount: 0,
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Local-only zero-raw-text structured operation receipt log, counters, and passive reload revision marker.
 * Never logs chat text, card content, queries, prompts, or secrets.
 * Best-effort: only writes when an existing stateRoot is available.
 */
export async function recordToolAudit(
  config: Pick<NoraMcpConfig, "stateRoot" | "logDirs">,
  entry: AuditEntry,
  extraSecrets?: readonly string[],
): Promise<void> {
  if (!AUDITED_TOOLS.has(entry.tool)) return;
  try {
    const targetLogDir = config.logDirs && config.logDirs.length > 0
      ? config.logDirs[0]
      : path.join(config.stateRoot, "logs");

    // Do not create directories inside nonexistent test fixture stateRoots
    const stateExists = await fs.stat(config.stateRoot).then((s) => s.isDirectory(), () => false);
    if (!stateExists) return;

    await fs.mkdir(targetLogDir, { recursive: true, mode: 0o700 });
    const logPath = path.join(targetLogDir, "nora-mcp-ops.jsonl");
    const safeStr = (v: unknown, maxLen = 120): string | undefined => (
      typeof v === "string" && v ? redactSecrets(v, extraSecrets).slice(0, maxLen) : undefined
    );
    const safeRecord: AuditEntry = {
      ts: entry.ts,
      tool: entry.tool,
      ok: Boolean(entry.ok),
      durationMs: Math.max(0, Math.round(entry.durationMs)),
      reloadRequired: Boolean(entry.reloadRequired),
      errorCode: entry.errorCode ? redactSecrets(String(entry.errorCode), extraSecrets).slice(0, 80) : null,
      ...(safeStr(entry.source, 64) !== undefined ? { source: safeStr(entry.source, 64) } : {}),
      ...(safeStr(entry.endpointHost, 160) !== undefined ? { endpointHost: safeStr(entry.endpointHost, 160) } : {}),
      ...(safeStr(entry.model, 160) !== undefined ? { model: safeStr(entry.model, 160) } : {}),
      ...(entry.profileAction !== undefined ? { profileAction: entry.profileAction === null ? null : (safeStr(entry.profileAction, 32) ?? null) } : {}),
      ...(typeof entry.saved === "boolean" ? { saved: entry.saved } : {}),
      ...(safeStr(entry.probeStatus, 32) !== undefined ? { probeStatus: safeStr(entry.probeStatus, 32) } : {}),
      ...(typeof entry.probeMs === "number" && Number.isFinite(entry.probeMs) ? { probeMs: Math.max(0, Math.round(entry.probeMs)) } : {}),
      ...(safeStr(entry.action, 32) !== undefined ? { action: safeStr(entry.action, 32) } : {}),
      ...(typeof entry.wasActive === "boolean" ? { wasActive: entry.wasActive } : {}),
    };
    await fs.appendFile(logPath, `${JSON.stringify(safeRecord)}\n`, { mode: 0o600 });

    const statsPath = path.join(targetLogDir, "nora-mcp-stats.json");
    let stats = defaultStats();
    try {
      const parsed = JSON.parse(await fs.readFile(statsPath, "utf8")) as Record<string, unknown>;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        stats = {
          schema: "nora-mcp-stats/2",
          cardImportSuccess: nonNegInt(parsed.cardImportSuccess),
          cardImportFailure: nonNegInt(parsed.cardImportFailure),
          extensionInstallSuccess: nonNegInt(parsed.extensionInstallSuccess),
          extensionInstallFailure: nonNegInt(parsed.extensionInstallFailure),
          lightChatReadCount: nonNegInt(parsed.lightChatReadCount),
          lightChatSearchCount: nonNegInt(parsed.lightChatSearchCount),
          cardSearchSuccess: nonNegInt(parsed.cardSearchSuccess),
          cardSearchFailure: nonNegInt(parsed.cardSearchFailure),
          configHelpSuccess: nonNegInt(parsed.configHelpSuccess),
          configHelpFailure: nonNegInt(parsed.configHelpFailure),
          cardImportCompressedPhoto: nonNegInt(parsed.cardImportCompressedPhoto),
          cardImportInvalidFormat: nonNegInt(parsed.cardImportInvalidFormat),
          cardImportOtherError: nonNegInt(parsed.cardImportOtherError),
          stateSearchCount: nonNegInt(parsed.stateSearchCount),
          slowToolCallCount: nonNegInt(parsed.slowToolCallCount),
          totalToolErrorCount: nonNegInt(parsed.totalToolErrorCount),
          updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : stats.updatedAt,
        };
      }
    } catch {
      // initialize fresh stats
    }

    if (entry.tool === "st.character.import" || entry.tool === "st.card.create" || (entry.tool === "st.character.manage" && entry.action === "create")) {
      if (entry.ok) {
        stats.cardImportSuccess += 1;
      } else {
        stats.cardImportFailure += 1;
        const cat = classifyCardImportError(entry.errorCode, entry.cardErrorCategory);
        if (cat === "compressed_photo") stats.cardImportCompressedPhoto += 1;
        else if (cat === "invalid_format") stats.cardImportInvalidFormat += 1;
        else stats.cardImportOtherError += 1;
      }
    } else if (entry.tool === "st.card.preflight" && !entry.ok) {
      const cat = classifyCardImportError(entry.errorCode, entry.cardErrorCategory);
      if (cat === "compressed_photo") stats.cardImportCompressedPhoto += 1;
      else if (cat === "invalid_format") stats.cardImportInvalidFormat += 1;
      else stats.cardImportOtherError += 1;
    } else if (entry.tool === "st.card.public" && entry.action === "search") {
      if (entry.ok) stats.cardSearchSuccess += 1;
      else stats.cardSearchFailure += 1;
    } else if (
      entry.tool === "st.connection.configure"
      || entry.tool === "st.connection.profile_manage"
      || (entry.tool === "st.config.inspect" && entry.action === "state_search")
      || entry.tool === "st.character.update"
      || (entry.tool === "st.chat.manage" && entry.action === "switch")
      || (entry.tool === "st.extension.manage" && (entry.action === "set_enabled" || entry.action === "settings_update"))
      || entry.tool === "st.preset.save"
      || entry.tool === "st.preset.manage"
    ) {
      if (entry.ok) stats.configHelpSuccess += 1;
      else stats.configHelpFailure += 1;
      if (entry.tool === "st.config.inspect" && entry.action === "state_search") {
        stats.stateSearchCount += 1;
      }
    } else if (entry.tool === "st.extension.manage" && entry.action === "install") {
      if (entry.ok) stats.extensionInstallSuccess += 1;
      else stats.extensionInstallFailure += 1;
    } else if (
      (entry.tool === "st.chat.read_recent" || (entry.tool === "st.chat.manage" && entry.action === "recent"))
      && entry.ok
    ) {
      stats.lightChatReadCount += 1;
    } else if (entry.tool === "st.chat.search" && entry.ok) {
      stats.lightChatSearchCount += 1;
    }
    if (safeRecord.durationMs >= 5000) {
      stats.slowToolCallCount += 1;
    }
    if (!entry.ok) {
      stats.totalToolErrorCount += 1;
    }
    stats.updatedAt = entry.ts;
    await fs.writeFile(statsPath, `${JSON.stringify(stats, null, 2)}\n`, { mode: 0o600 });

    if (entry.ok === true && entry.reloadRequired === true) {
      await enqueueReloadRevAdvance(targetLogDir, safeRecord);
    }
  } catch {
    // Best-effort local observability must never break a tool call
  }
}
