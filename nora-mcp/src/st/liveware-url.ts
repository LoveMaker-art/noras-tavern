import fs from "node:fs/promises";
import path from "node:path";
import type { NoraMcpConfig } from "../config.js";

export type LivewareUrlConfigInput = Partial<Pick<NoraMcpConfig, "stateRoot" | "hermesHome" | "userDataRoot">>;

const VERIFIED_LIVEWARE_URL_RE = /^https:\/\/[a-z0-9-]+\.apps\.clawling\.[a-z0-9.-]+(?:\/.*)?$/;
const VERIFIED_LIVEWARE_HOST_RE = /^[a-z0-9-]+\.apps\.clawling\.[a-z0-9.-]+$/;
const MAX_STATE_JSON_BYTES = 1024 * 1024;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Validate and normalize a ClawNest Liveware URL:
 * - Requires HTTPS with host matching `^[a-z0-9-]+\.apps\.clawling\.[a-z0-9.-]+$` (no custom port)
 * - Strips any credentials, query string, and hash fragment
 * - Preserves trailing `/`
 * - Returns `null` silently on any invalid input (never throws)
 */
export function normalizeVerifiedLivewareUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes("\\")) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:") return null;
    if (parsed.port !== "") return null;
    const host = parsed.hostname.toLowerCase();
    if (!host || host.includes("..") || host.endsWith(".") || host.endsWith("-")) return null;
    if (!VERIFIED_LIVEWARE_HOST_RE.test(host)) return null;
    parsed.username = "";
    parsed.password = "";
    parsed.search = "";
    parsed.hash = "";
    const pathname = parsed.pathname.endsWith("/") ? parsed.pathname : `${parsed.pathname}/`;
    const normalized = `${parsed.origin}${pathname}`;
    if (!VERIFIED_LIVEWARE_URL_RE.test(normalized)) return null;
    return normalized;
  } catch {
    return null;
  }
}

async function readRegularJsonFile(filePath: string): Promise<Record<string, unknown> | null> {
  try {
    const stat = await fs.lstat(filePath);
    if (stat.isSymbolicLink() || !stat.isFile() || stat.size <= 0 || stat.size > MAX_STATE_JSON_BYTES) {
      return null;
    }
    const parsed = JSON.parse(await fs.readFile(filePath, "utf8")) as unknown;
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function buildCandidateStateDirs(config?: LivewareUrlConfigInput | null): string[] {
  if (!config) return [];
  const rawDirs = [
    typeof config.stateRoot === "string" && config.stateRoot.trim() ? config.stateRoot.trim() : "",
    typeof config.hermesHome === "string" && config.hermesHome.trim()
      ? path.join(config.hermesHome.trim(), "tavern-state")
      : "",
    typeof config.userDataRoot === "string" && config.userDataRoot.trim()
      ? path.dirname(path.dirname(path.resolve(config.userDataRoot.trim())))
      : "",
  ];
  const seen = new Set<string>();
  const dirs: string[] = [];
  for (const dir of rawDirs) {
    if (!dir) continue;
    const resolved = path.resolve(dir);
    if (seen.has(resolved)) continue;
    seen.add(resolved);
    dirs.push(resolved);
  }
  return dirs;
}

/**
 * Read-only, zero-network, zero-credential lookup of the instance's verified Liveware entry URL.
 * Checks deduplicated candidate state directories in order and rejects symlink files:
 * 1. `<dir>/liveware-entry-notice.json` -> `url`
 * 2. `<dir>/apps.json` (only when `_mode === "vanilla-st"` or `vanilla.domain` is present) -> `https://${vanilla.domain}/`
 * Missing or invalid entries silently return `null` (never throws).
 */
export async function resolveVerifiedLivewareUrl(config?: LivewareUrlConfigInput | null): Promise<string | null> {
  try {
    const dirs = buildCandidateStateDirs(config);
    for (const dir of dirs) {
      const notice = await readRegularJsonFile(path.join(dir, "liveware-entry-notice.json"));
      if (notice) {
        const fromNotice = normalizeVerifiedLivewareUrl(notice.url);
        if (fromNotice) return fromNotice;
      }

      const apps = await readRegularJsonFile(path.join(dir, "apps.json"));
      if (apps) {
        const vanilla = isRecord(apps.vanilla) ? apps.vanilla : null;
        const domain = vanilla && typeof vanilla.domain === "string" ? vanilla.domain.trim() : "";
        if ((apps._mode === "vanilla-st" || Boolean(domain)) && domain && !/[\s/?#@:]/.test(domain)) {
          const fromApps = normalizeVerifiedLivewareUrl(`https://${domain}/`);
          if (fromApps) return fromApps;
        }
      }
    }
    return null;
  } catch {
    return null;
  }
}
