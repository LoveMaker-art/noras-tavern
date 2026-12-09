import path from "node:path";
import { fileURLToPath } from "node:url";
import { assertLoopbackUrl } from "./st/path-guard.js";

const moduleDir = path.dirname(fileURLToPath(import.meta.url));
const packageRoot = path.basename(moduleDir) === "src" || path.basename(moduleDir) === "dist"
  ? path.resolve(moduleDir, "..")
  : moduleDir;
const workspaceRoot = path.resolve(packageRoot, "..");
// MCP source is shipped in the same repository as app/. Installed instances
// supply explicit runtime paths; no sibling checkout is required.
const defaultProjectRoot = workspaceRoot;

export type NoraMcpRuntimeMode = "auto" | "legacy" | "vanilla-st";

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
  hermesHome: string | null;
  logDirs: string[];
}

function envNumber(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function loadConfig(): NoraMcpConfig {
  const mode = process.env.NORA_MCP_MODE || "read-only";
  if (mode !== "read-only" && mode !== "operator") throw new Error("NORA_MCP_MODE must be read-only or operator.");
  const runtimeMode = process.env.NORA_MCP_RUNTIME_MODE || "auto";
  if (runtimeMode !== "auto" && runtimeMode !== "legacy" && runtimeMode !== "vanilla-st") {
    throw new Error("NORA_MCP_RUNTIME_MODE must be auto, legacy, or vanilla-st.");
  }
  if (!process.env.NORA_MCP_STATE_ROOT) throw new Error("NORA_MCP_STATE_ROOT is required; refusing to guess a test or production directory.");
  const projectRoot = path.resolve(process.env.NORA_MCP_PROJECT_ROOT || defaultProjectRoot);
  const stRoot = path.resolve(process.env.NORA_MCP_ST_ROOT || path.join(projectRoot, "app", "engine", "sillytavern"));
  const stateRoot = path.resolve(process.env.NORA_MCP_STATE_ROOT);
  const defaultNativeDir = runtimeMode === "vanilla-st" ? path.join(stateRoot, "vanilla-st") : path.join(stateRoot, "native");
  const nativeDataRoot = path.resolve(process.env.NORA_MCP_NATIVE_DATA_ROOT || defaultNativeDir);
  const userDataRoot = path.resolve(process.env.NORA_MCP_USER_DATA_ROOT || path.join(nativeDataRoot, "default-user"));
  const defaultConfigPath = runtimeMode === "vanilla-st"
    ? path.join(stateRoot, "vanilla-st-runtime", "config.yaml")
    : path.join(stateRoot, "native-runtime", "config.yaml");
  const configPath = path.resolve(process.env.NORA_MCP_CONFIG_PATH || defaultConfigPath);
  const defaultBaseUrl = runtimeMode === "vanilla-st" ? "http://127.0.0.1:8000" : "http://127.0.0.1:8799";
  const baseUrl = String(process.env.NORA_MCP_BASE_URL || defaultBaseUrl).replace(/\/+$/, "");
  assertLoopbackUrl(baseUrl);
  const rawHermesHome = process.env.NORA_MCP_HERMES_HOME || process.env.HERMES_HOME || "";
  const hermesHome = rawHermesHome.trim() ? path.resolve(rawHermesHome.trim()) : null;
  const rawLogDirs = process.env.NORA_MCP_LOG_DIRS || "";
  const logDirs = rawLogDirs.trim()
    ? rawLogDirs.split(path.delimiter).map((item) => item.trim()).filter(Boolean).map((item) => path.resolve(item))
    : [
      path.join(stateRoot, "logs"),
      path.join(stateRoot, "vanilla-st-runtime", "logs"),
      path.join(stateRoot, "native-runtime", "logs"),
      path.join(userDataRoot, "logs"),
    ];

  return {
    mcpRoot: packageRoot,
    projectRoot,
    stRoot,
    configPath,
    stateRoot,
    nativeDataRoot,
    userDataRoot,
    baseUrl,
    timeoutMs: envNumber("NORA_MCP_TIMEOUT_MS", 30000),
    modelTimeoutMs: envNumber("NORA_MCP_MODEL_TIMEOUT_MS", 390000),
    gitTimeoutMs: envNumber("NORA_MCP_GIT_TIMEOUT_MS", 60000),
    mode,
    runtimeMode,
    uploadRoot: path.resolve(process.env.NORA_MCP_UPLOAD_ROOT || path.join(stateRoot, "imports")),
    hermesHome,
    logDirs,
  };
}
