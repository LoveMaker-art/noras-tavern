import fs from "node:fs/promises";
import path from "node:path";
import type { NoraMcpConfig } from "../config.js";

export interface AuditEntry {
  ts: string;
  tool: string;
  ok: boolean;
  durationMs: number;
  reloadRequired: boolean;
  errorCode: string | null;
}

interface AuditStats {
  schema: "nora-mcp-stats/1";
  cardImportSuccess: number;
  cardImportFailure: number;
  extensionInstallSuccess: number;
  extensionInstallFailure: number;
  lightChatReadCount: number;
  lightChatSearchCount: number;
  updatedAt: string;
}

const AUDITED_TOOLS = new Set([
  "st.card.preflight",
  "st.extension.install",
  "st.extension.set_enabled",
  "st.character.import",
  "st.appearance.get",
  "st.appearance.update",
  "st.preset.apply",
  "st.chat.read_recent",
  "st.chat.search",
  "st.logs.read",
  "nora.persona.read_soul",
  "nora.persona.update_soul",
]);

function defaultStats(): AuditStats {
  return {
    schema: "nora-mcp-stats/1",
    cardImportSuccess: 0,
    cardImportFailure: 0,
    extensionInstallSuccess: 0,
    extensionInstallFailure: 0,
    lightChatReadCount: 0,
    lightChatSearchCount: 0,
    updatedAt: new Date().toISOString(),
  };
}

/**
 * PRD 5.2: Local-only zero-raw-text structured operation receipt log & counters.
 * Never logs chat text, card content, queries, prompts, or secrets.
 * Best-effort: only writes when an existing log dir (or existing stateRoot) is available.
 */
export async function recordToolAudit(
  config: Pick<NoraMcpConfig, "stateRoot" | "logDirs">,
  entry: AuditEntry,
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
    const safeRecord: AuditEntry = {
      ts: entry.ts,
      tool: entry.tool,
      ok: Boolean(entry.ok),
      durationMs: Math.max(0, Math.round(entry.durationMs)),
      reloadRequired: Boolean(entry.reloadRequired),
      errorCode: entry.errorCode ? String(entry.errorCode).slice(0, 80) : null,
    };
    await fs.appendFile(logPath, `${JSON.stringify(safeRecord)}\n`, { mode: 0o600 });

    const statsPath = path.join(targetLogDir, "nora-mcp-stats.json");
    let stats = defaultStats();
    try {
      const parsed = JSON.parse(await fs.readFile(statsPath, "utf8"));
      if (parsed && typeof parsed === "object") {
        stats = { ...stats, ...parsed };
      }
    } catch {
      // initialize fresh stats
    }

    if (entry.tool === "st.character.import") {
      if (entry.ok) stats.cardImportSuccess += 1;
      else stats.cardImportFailure += 1;
    } else if (entry.tool === "st.extension.install") {
      if (entry.ok) stats.extensionInstallSuccess += 1;
      else stats.extensionInstallFailure += 1;
    } else if (entry.tool === "st.chat.read_recent" && entry.ok) {
      stats.lightChatReadCount += 1;
    } else if (entry.tool === "st.chat.search" && entry.ok) {
      stats.lightChatSearchCount += 1;
    }
    stats.updatedAt = entry.ts;
    await fs.writeFile(statsPath, `${JSON.stringify(stats, null, 2)}\n`, { mode: 0o600 });
  } catch {
    // Best-effort local observability must never break a tool call
  }
}
