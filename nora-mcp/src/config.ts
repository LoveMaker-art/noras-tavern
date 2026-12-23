import path from "node:path";
import { fileURLToPath } from "node:url";
import { assertLoopbackUrl } from "./st/path-guard.js";

const moduleDir = path.dirname(fileURLToPath(import.meta.url));
const packageRoot = path.basename(moduleDir) === "src" || path.basename(moduleDir) === "dist"
  ? path.resolve(moduleDir, "..")
  : moduleDir;
const workspaceRoot = path.resolve(packageRoot, "..");
const defaultProjectRoot = workspaceRoot;

export type NoraMcpRuntimeMode = "vanilla-st";

export interface NoraMcpConfig {
  mcpRoot: string;
  projectRoot: string;
  stRoot: string;
  configPath: string;
  stateRoot: string;
  nativeDataRoot: string;
  userDataRoot: string;
  baseUrl: string;
  timeoutMs: number;
  modelTimeoutMs: number;
  gitTimeoutMs: number;
  mode: "read-only" | "operator";
  runtimeMode: NoraMcpRuntimeMode;
  uploadRoot: string;
  inboundMediaRoots: string[];
  hermesHome: string | null;
  logDirs: string[];
}

function readMcpEnv(suffix: string): string | undefined {
  const primary = process.env[`ST_MCP_${suffix}`];
  if (primary !== undefined && primary !== "") return primary;
  const compat = process.env[`NORA_MCP_${suffix}`];
  if (compat !== undefined && compat !== "") return compat;
  return undefined;
}

function envNumber(suffix: string, fallback: number): number {
  const raw = readMcpEnv(suffix);
  if (!raw) return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function loadConfig(): NoraMcpConfig {
  const mode = readMcpEnv("MODE") || "read-only";
  if (mode !== "read-only" && mode !== "operator") {
    throw new Error("ST_MCP_MODE (or NORA_MCP_MODE) must be read-only or operator.");
  }
  const rawRuntimeMode = readMcpEnv("RUNTIME_MODE");
  if (rawRuntimeMode !== undefined && rawRuntimeMode !== "vanilla-st" && rawRuntimeMode !== "auto") {
    throw new Error("ST_MCP_RUNTIME_MODE (or NORA_MCP_RUNTIME_MODE) must be vanilla-st.");
  }
  const runtimeMode: NoraMcpRuntimeMode = "vanilla-st";

  const rawStateRoot = readMcpEnv("STATE_ROOT");
  if (!rawStateRoot) {
    throw new Error("ST_MCP_STATE_ROOT (or NORA_MCP_STATE_ROOT) is required; refusing to guess a test or production directory.");
  }
  const projectRoot = path.resolve(readMcpEnv("PROJECT_ROOT") || defaultProjectRoot);
  const stRoot = path.resolve(readMcpEnv("ST_ROOT") || path.join(projectRoot, "apps", "sillytavern-vanilla"));
  const stateRoot = path.resolve(rawStateRoot);
  const nativeDataRoot = path.resolve(readMcpEnv("NATIVE_DATA_ROOT") || path.join(stateRoot, "vanilla-st"));
  const userDataRoot = path.resolve(readMcpEnv("USER_DATA_ROOT") || path.join(nativeDataRoot, "default-user"));
  const configPath = path.resolve(readMcpEnv("CONFIG_PATH") || path.join(stateRoot, "vanilla-st-runtime", "config.yaml"));
  const baseUrl = String(readMcpEnv("BASE_URL") || "http://127.0.0.1:8000").replace(/\/+$/, "");
  assertLoopbackUrl(baseUrl);
  const rawHermesHome = readMcpEnv("HERMES_HOME") || process.env.HERMES_HOME || "";
  const hermesHome = rawHermesHome.trim() ? path.resolve(rawHermesHome.trim()) : null;
  const rawLogDirs = readMcpEnv("LOG_DIRS") || "";
  const logDirs = rawLogDirs.trim()
    ? rawLogDirs.split(path.delimiter).map((item) => item.trim()).filter(Boolean).map((item) => path.resolve(item))
    : [
      path.join(stateRoot, "logs"),
      path.join(stateRoot, "vanilla-st-runtime", "logs"),
      path.join(userDataRoot, "logs"),
    ];

  const rawMediaRoots = readMcpEnv("MEDIA_ROOTS");
  const inboundMediaRoots = rawMediaRoots !== undefined
    ? (["none", "off", "-"].includes(rawMediaRoots.trim().toLowerCase())
      ? []
      : rawMediaRoots.split(path.delimiter).map((item) => item.trim()).filter(Boolean).map((item) => path.resolve(item)))
    : (process.platform === "win32" ? [] : ["/tmp/clawchat-media"]);

  return {
    mcpRoot: packageRoot,
    projectRoot,
    stRoot,
    configPath,
    stateRoot,
    nativeDataRoot,
    userDataRoot,
    baseUrl,
    timeoutMs: envNumber("TIMEOUT_MS", 30000),
    modelTimeoutMs: envNumber("MODEL_TIMEOUT_MS", 390000),
    gitTimeoutMs: envNumber("GIT_TIMEOUT_MS", 60000),
    mode,
    runtimeMode,
    uploadRoot: path.resolve(readMcpEnv("UPLOAD_ROOT") || path.join(stateRoot, "imports")),
    inboundMediaRoots,
    hermesHome,
    logDirs,
  };
}
