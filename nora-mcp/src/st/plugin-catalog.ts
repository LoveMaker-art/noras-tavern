import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import YAML from "yaml";

export type PluginRuntimeCarrier = "st_extension" | "tavern_helper_script";

export interface CatalogPluginEntry {
  id: string;
  name: string;
  aliases: string[];
  creator: string;
  recommendable: boolean;
  lifecycleStatus: string;
  pluginCategory: string;
  compat: string;
  compatLabel: string;
  repoUrl: string;
  repoSlug: string;
  repoName: string;
  runtimeCarrier: PluginRuntimeCarrier;
  gitBranch?: string;
  scriptBundleUrl?: string;
}

export interface PluginCatalogOptions {
  hermesHome?: string | null;
  projectRoot?: string | null;
}

export const MVU_BUNDLE_URL_RE = /MagicalAstrogy\/MagVarUpdate(?:@[^/'"\s]+)?\/artifact\/bundle\.js/i;
export const MVU_SCRIPT_IDENTITY_RE = /MagicalAstrogy\/MagVarUpdate|artifact\/bundle\.js|MagVarUpdate|MVU\s*变量框架/i;

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
// MODULE_DIR is nora-mcp/dist/st (or nora-mcp/src/st) -> repo root is 3 levels up
const FALLBACK_REPO_ROOT = path.resolve(MODULE_DIR, "..", "..", "..");

interface CacheBucket {
  fingerprint: string;
  entries: CatalogPluginEntry[];
}

const CATALOG_CACHE = new Map<string, CacheBucket>();
const MAX_CACHE_ENTRIES = 8;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asStr(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return "";
}

function asStrList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((v) => asStr(v)).filter(Boolean);
}

export function normalizeRepoSlug(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    const segs = parsed.pathname.split("/").filter(Boolean);
    if (segs.length >= 2) {
      const owner = segs[0].toLowerCase();
      const repo = segs[1].replace(/\.git$/i, "").toLowerCase();
      return `${owner}/${repo}`;
    }
    if (segs.length === 1) {
      return segs[0].replace(/\.git$/i, "").toLowerCase();
    }
    return "";
  } catch {
    return trimmed.replace(/\.git$/i, "").replace(/^\/+|\/+$/g, "").toLowerCase();
  }
}

export function extractRepoName(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    const segs = parsed.pathname.split("/").filter(Boolean);
    const last = segs[segs.length - 1] || "";
    return last.replace(/\.git$/i, "");
  } catch {
    return "";
  }
}

async function isSafeRegularDir(dirPath: string): Promise<boolean> {
  try {
    const st = await fs.lstat(dirPath);
    return !st.isSymbolicLink() && st.isDirectory();
  } catch {
    return false;
  }
}

async function resolvePluginCatalogDir(options: PluginCatalogOptions = {}): Promise<string | null> {
  const candidates: string[] = [];
  const envHermes = process.env.ST_MCP_HERMES_HOME || process.env.NORA_MCP_HERMES_HOME || process.env.HERMES_HOME || "";
  const hermesHome = (options.hermesHome && options.hermesHome.trim()) || envHermes.trim();
  if (hermesHome) {
    candidates.push(path.resolve(hermesHome, "st-kb", "catalog", "plugins"));
  }
  const roots: string[] = [];
  if (options.projectRoot && options.projectRoot.trim()) {
    roots.push(path.resolve(options.projectRoot));
  }
  if (!roots.includes(FALLBACK_REPO_ROOT)) {
    roots.push(FALLBACK_REPO_ROOT);
  }
  for (const root of roots) {
    candidates.push(path.join(root, "ops", "st-kb", "catalog", "plugins"));
    candidates.push(path.join(root, "nora", "st-kb", "catalog", "plugins"));
    candidates.push(path.resolve(root, "tavern-ops", "st-kb", "catalog", "plugins"));
    candidates.push(path.resolve(root, "..", "st-kb", "catalog", "plugins"));
  }
  candidates.push(path.resolve(FALLBACK_REPO_ROOT, "tavern-ops", "st-kb", "catalog", "plugins"));
  candidates.push(path.resolve(FALLBACK_REPO_ROOT, "..", "st-kb", "catalog", "plugins"));

  for (const dir of candidates) {
    if (await isSafeRegularDir(dir)) {
      return dir;
    }
  }
  return null;
}

function parseMarkdownFrontmatter(raw: string): Record<string, unknown> | null {
  const normalized = raw.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) return null;
  const endIdx = normalized.indexOf("\n---\n", 4);
  const fmBlock = endIdx >= 0
    ? normalized.slice(4, endIdx)
    : (normalized.endsWith("\n---") ? normalized.slice(4, -4) : null);
  if (fmBlock === null) return null;
  try {
    const parsed = YAML.parse(fmBlock);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function parsePluginCatalogEntry(filePath: string, raw: string): CatalogPluginEntry | null {
  const fm = parseMarkdownFrontmatter(raw);
  if (!fm) return null;
  const kind = asStr(fm.kind);
  if (kind && kind !== "plugin") return null;

  const id = asStr(fm.id) || path.basename(filePath, ".md");
  const repoUrl = asStr(fm.repoUrl);
  const rawCarrier = asStr(fm.runtimeCarrier);
  const runtimeCarrier: PluginRuntimeCarrier = rawCarrier === "tavern_helper_script"
    ? "tavern_helper_script"
    : "st_extension";
  const gitBranch = asStr(fm.gitBranch);
  const scriptBundleUrl = asStr(fm.scriptBundleUrl);

  return {
    id,
    name: asStr(fm.name) || id,
    aliases: asStrList(fm.aliases),
    creator: asStr(fm.creator),
    recommendable: fm.recommendable === true,
    lifecycleStatus: asStr(fm.lifecycleStatus) || "active",
    pluginCategory: asStr(fm.pluginCategory),
    compat: asStr(fm.compat),
    compatLabel: asStr(fm.compatLabel),
    repoUrl,
    repoSlug: normalizeRepoSlug(repoUrl),
    repoName: extractRepoName(repoUrl) || id,
    runtimeCarrier,
    ...(gitBranch ? { gitBranch } : {}),
    ...(scriptBundleUrl ? { scriptBundleUrl } : {}),
  };
}

/**
 * Load all plugin metadata entries from disk SSOT (`st-kb/catalog/plugins/*.md`).
 * Search order: `$HERMES_HOME/st-kb/catalog/plugins` -> `<root>/ops/st-kb/catalog/plugins`
 * -> `<root>/nora/st-kb/catalog/plugins`. Rejects symlinks and caches by `(mtimeMs, size)`.
 */
export async function loadPluginCatalog(options: PluginCatalogOptions = {}): Promise<CatalogPluginEntry[]> {
  const dir = await resolvePluginCatalogDir(options);
  if (!dir) return [];

  let dirStat;
  try {
    dirStat = await fs.lstat(dir);
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) return [];
  } catch {
    return [];
  }

  let dirNames: string[];
  try {
    dirNames = (await fs.readdir(dir)).filter((name) => name.endsWith(".md")).sort();
  } catch {
    return [];
  }

  const regularFiles: Array<{ name: string; fullPath: string; mtimeMs: number; size: number }> = [];
  const fpParts: string[] = [`dir:${dirStat.mtimeMs}:${dirStat.size}`];

  for (const name of dirNames) {
    const fullPath = path.join(dir, name);
    try {
      const st = await fs.lstat(fullPath);
      if (st.isSymbolicLink() || !st.isFile()) continue;
      regularFiles.push({ name, fullPath, mtimeMs: st.mtimeMs, size: st.size });
      fpParts.push(`${name}:${st.mtimeMs}:${st.size}`);
    } catch {
      continue;
    }
  }

  const fingerprint = fpParts.join("|");
  const cached = CATALOG_CACHE.get(dir);
  if (cached && cached.fingerprint === fingerprint) {
    return cached.entries;
  }

  const entries: CatalogPluginEntry[] = [];
  for (const file of regularFiles) {
    try {
      const raw = await fs.readFile(file.fullPath, "utf8");
      const entry = parsePluginCatalogEntry(file.fullPath, raw);
      if (entry) entries.push(entry);
    } catch {
      continue;
    }
  }

  if (CATALOG_CACHE.size >= MAX_CACHE_ENTRIES && !CATALOG_CACHE.has(dir)) {
    const firstKey = CATALOG_CACHE.keys().next().value;
    if (firstKey !== undefined) CATALOG_CACHE.delete(firstKey);
  }
  CATALOG_CACHE.set(dir, { fingerprint, entries });
  return entries;
}

export function findCatalogPluginByUrl(
  entries: readonly CatalogPluginEntry[],
  rawUrl: string,
): CatalogPluginEntry | null {
  const wantSlug = normalizeRepoSlug(rawUrl);
  if (!wantSlug) return null;
  for (const entry of entries) {
    if (entry.repoSlug && entry.repoSlug === wantSlug) {
      return entry;
    }
  }
  const wantName = extractRepoName(rawUrl).toLowerCase();
  if (!wantName) return null;
  for (const entry of entries) {
    if (entry.repoName.toLowerCase() === wantName || entry.id.toLowerCase() === wantName) {
      return entry;
    }
  }
  return null;
}

export function findCatalogPluginByRef(
  entries: readonly CatalogPluginEntry[],
  rawRef: string,
): CatalogPluginEntry | null {
  const trimmed = String(rawRef || "").trim();
  if (!trimmed) return null;
  const stripped = trimmed.replace(/^(?:third-party|tavern_helper)\//i, "").trim().toLowerCase();
  if (!stripped) return null;

  for (const entry of entries) {
    if (
      entry.id.toLowerCase() === stripped
      || entry.repoName.toLowerCase() === stripped
      || entry.name.toLowerCase() === stripped
      || entry.aliases.some((alias) => alias.toLowerCase() === stripped)
    ) {
      return entry;
    }
  }
  return null;
}

export function getCatalogScriptDisplayName(entry: CatalogPluginEntry): string {
  if (entry.id.toLowerCase() === "magvarupdate") {
    return "MVU 变量框架";
  }
  return entry.name || entry.repoName || entry.id;
}

export function getCatalogScriptImportContent(entry: CatalogPluginEntry): string {
  if (!entry.scriptBundleUrl) return "";
  return `import '${entry.scriptBundleUrl}';`;
}

export function matchesCatalogGlobalScript(
  entry: CatalogPluginEntry,
  script: { name: string; content: string },
): boolean {
  const content = script.content || "";
  const name = script.name || "";
  const contentLower = content.toLowerCase();
  const nameLower = name.toLowerCase();

  if (entry.scriptBundleUrl && contentLower.includes(entry.scriptBundleUrl.toLowerCase())) {
    return true;
  }
  if (entry.repoSlug && contentLower.includes(entry.repoSlug)) {
    return true;
  }
  if (entry.id.toLowerCase() === "magvarupdate") {
    if (MVU_SCRIPT_IDENTITY_RE.test(content) || MVU_SCRIPT_IDENTITY_RE.test(name)) {
      return true;
    }
  }
  const displayName = getCatalogScriptDisplayName(entry).toLowerCase();
  if (nameLower === displayName || nameLower === entry.id.toLowerCase() || nameLower === entry.repoName.toLowerCase()) {
    return true;
  }
  return false;
}
