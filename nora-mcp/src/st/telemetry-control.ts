import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { NoraMcpConfig } from "../config.js";
import { NoraRequestError } from "../errors.js";

const ENV_DISABLE_VALUES = new Set(["0", "false", "off"]);
const VERSION_RE = /^[a-zA-Z0-9v._-]{1,48}$/;
const CHAR_BUCKETS = new Set(["0", "1", "2-5", "6+"]);
const BINARY_BUCKETS = new Set(["0", "1+"]);
const TURNS_BUCKETS = new Set(["0", "1-9", "10-49", "50+"]);
const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000;

export type TelemetryChannel = "beta" | "stable";
export type TelemetryPolicySource =
  | "env_disabled"
  | "env_dnt"
  | "user"
  | "channel_default_beta"
  | "channel_default_stable";

export interface TelemetryPolicyResult {
  enabled: boolean;
  source: TelemetryPolicySource;
  channel: TelemetryChannel;
  version: string;
  envLocked: boolean;
  userPreference: {
    enabled: boolean;
    source: "user";
    updatedAt: string | null;
  } | null;
}

export interface TelemetryManageRequest {
  action: "status" | "set_enabled";
  enabled?: boolean;
  confirm?: boolean;
}

export interface TelemetryControlOptions {
  env?: NodeJS.ProcessEnv;
  now?: () => number;
}

type TelemetryConfigInput = Pick<NoraMcpConfig, "stateRoot"> & Partial<Pick<NoraMcpConfig, "hermesHome" | "logDirs">>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonNegInt(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;
}

function sanitizeVersion(raw: unknown): string {
  const s = String(raw || "").trim().replace(/[^a-zA-Z0-9v._-]/g, "").slice(0, 48);
  return VERSION_RE.test(s) ? s : "unknown";
}

function formatShanghaiDay(ms: number): string {
  return new Date(ms + SHANGHAI_OFFSET_MS).toISOString().slice(0, 10);
}

async function readJsonSafe(filePath: string): Promise<Record<string, unknown> | null> {
  try {
    const stat = await fs.lstat(filePath);
    if (stat.isSymbolicLink() || !stat.isFile() || stat.size > 1024 * 1024) return null;
    const parsed = JSON.parse(await fs.readFile(filePath, "utf8")) as unknown;
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

async function readTextTrimSafe(filePath: string): Promise<string> {
  try {
    const stat = await fs.lstat(filePath);
    if (stat.isSymbolicLink() || !stat.isFile() || stat.size > 4096) return "";
    return (await fs.readFile(filePath, "utf8")).trim();
  } catch {
    return "";
  }
}

async function detectInstanceMeta(
  config: TelemetryConfigInput,
  env: NodeJS.ProcessEnv,
): Promise<{ releaseChannel: TelemetryChannel | null; version: string }> {
  const resolvedStateRoot = path.resolve(config.stateRoot);
  const installRoot = path.basename(resolvedStateRoot) === "tavern-state"
    ? path.dirname(resolvedStateRoot)
    : null;

  const hermesCandidates: string[] = [];
  if (config.hermesHome) hermesCandidates.push(path.resolve(config.hermesHome));
  if (env.HERMES_HOME) hermesCandidates.push(path.resolve(env.HERMES_HOME));
  if (env.ST_MCP_HERMES_HOME) hermesCandidates.push(path.resolve(env.ST_MCP_HERMES_HOME));
  if (env.NORA_MCP_HERMES_HOME) hermesCandidates.push(path.resolve(env.NORA_MCP_HERMES_HOME));
  if (installRoot) hermesCandidates.push(installRoot);
  if (process.platform === "linux") hermesCandidates.push("/opt/data");

  let releaseChannel: TelemetryChannel | null = null;
  let instanceVersion = "";
  for (const dir of hermesCandidates) {
    const inst = await readJsonSafe(path.join(dir, "nora-instance.json"));
    if (!inst) continue;
    if (inst.releaseChannel === "beta" || inst.releaseChannel === "stable") {
      releaseChannel = inst.releaseChannel;
    }
    if (typeof inst.version === "string" && inst.version.trim()) {
      instanceVersion = inst.version.trim();
    }
    if (releaseChannel || instanceVersion) break;
  }

  let versionText = "";
  if (installRoot) {
    // Authoritative v3+ install/update receipt takes precedence over legacy 2.x .tavern-release-version
    const receipt = await readJsonSafe(path.join(installRoot, "tavern-updates", "installed.json"));
    if (receipt && typeof receipt.version === "string" && receipt.version.trim()) {
      versionText = receipt.version.trim();
    }
    if (!versionText) {
      const manifest = await readJsonSafe(path.join(installRoot, "tavern-updates", "installed-manifest.json"));
      const versions = manifest?.versions && typeof manifest.versions === "object"
        ? manifest.versions as Record<string, unknown>
        : null;
      const compat = manifest?.updateCompatibility && typeof manifest.updateCompatibility === "object"
        ? manifest.updateCompatibility as Record<string, unknown>
        : null;
      const manifestVer = versions?.tavern || compat?.coreVersion;
      if (typeof manifestVer === "string" && manifestVer.trim()) {
        versionText = manifestVer.trim();
      }
    }
    if (!versionText) {
      for (const rel of [
        path.join("apps", "tavern-runtime", ".tavern-release-version"),
        path.join("app", ".tavern-release-version"),
        ".tavern-release-version",
      ]) {
        const txt = await readTextTrimSafe(path.join(installRoot, rel));
        if (txt) {
          versionText = txt;
          break;
        }
      }
    }
  }

  return { releaseChannel, version: versionText || instanceVersion };
}

/**
 * Resolves effective anonymous telemetry policy with strict priority matching st-telemetry.mjs:
 * 1. Env hard-disable: NORA_TELEMETRY in {"0","false","off"} or DO_NOT_TRACK in {"1","true"}
 * 2. Persisted user preference: <stateRoot>/telemetry-config.json with source === "user"
 * 3. Channel default: both beta and stable default enabled (tagged by channel)
 */
export async function resolveTelemetryPolicy(
  config: TelemetryConfigInput,
  options: TelemetryControlOptions = {},
): Promise<TelemetryPolicyResult> {
  const env = options.env || process.env;
  const meta = await detectInstanceMeta(config, env);
  const resolvedVersion = sanitizeVersion(meta.version);
  const channel: TelemetryChannel = (
    meta.releaseChannel === "beta"
    || /-(?:beta|rc|alpha)(?:[.\-_0-9a-z]*)?$/i.test(meta.version || "")
  )
    ? "beta"
    : "stable";

  const cfgPath = path.join(path.resolve(config.stateRoot), "telemetry-config.json");
  const storedCfg = await readJsonSafe(cfgPath);
  const userPreference = (
    storedCfg
    && storedCfg.source === "user"
    && typeof storedCfg.enabled === "boolean"
  )
    ? {
      enabled: storedCfg.enabled,
      source: "user" as const,
      updatedAt: typeof storedCfg.updatedAt === "string" ? storedCfg.updatedAt : null,
    }
    : null;

  const envRaw = String(env.NORA_TELEMETRY ?? "").trim().toLowerCase();
  if (ENV_DISABLE_VALUES.has(envRaw)) {
    return {
      enabled: false,
      source: "env_disabled",
      channel,
      version: resolvedVersion,
      envLocked: true,
      userPreference,
    };
  }
  const dntRaw = String(env.DO_NOT_TRACK ?? "").trim().toLowerCase();
  if (dntRaw === "1" || dntRaw === "true") {
    return {
      enabled: false,
      source: "env_dnt",
      channel,
      version: resolvedVersion,
      envLocked: true,
      userPreference,
    };
  }

  if (userPreference) {
    return {
      enabled: userPreference.enabled,
      source: "user",
      channel,
      version: resolvedVersion,
      envLocked: false,
      userPreference,
    };
  }

  if (channel === "beta") {
    return {
      enabled: true,
      source: "channel_default_beta",
      channel: "beta",
      version: resolvedVersion,
      envLocked: false,
      userPreference: null,
    };
  }
  return {
    enabled: true,
    source: "channel_default_stable",
    channel: "stable",
    version: resolvedVersion,
    envLocked: false,
    userPreference: null,
  };
}

function sanitizeAssetSnapshot(raw: unknown): Record<string, string> | null {
  if (!isRecord(raw)) return null;
  if (
    typeof raw.char_bucket !== "string" || !CHAR_BUCKETS.has(raw.char_bucket)
    || typeof raw.worldbook_bucket !== "string" || !BINARY_BUCKETS.has(raw.worldbook_bucket)
    || typeof raw.preset_bucket !== "string" || !BINARY_BUCKETS.has(raw.preset_bucket)
    || typeof raw.max_turns_bucket !== "string" || !TURNS_BUCKETS.has(raw.max_turns_bucket)
  ) {
    return null;
  }
  return {
    char_bucket: raw.char_bucket,
    worldbook_bucket: raw.worldbook_bucket,
    preset_bucket: raw.preset_bucket,
    max_turns_bucket: raw.max_turns_bucket,
  };
}

function buildSanitizedDaySummary(dayRaw: unknown) {
  const bucket = isRecord(dayRaw) ? dayRaw : {};
  const boot = isRecord(bucket.st_boot) ? bucket.st_boot : {};
  const dc = isRecord(boot.device_counts) ? boot.device_counts : {};
  const api = isRecord(bucket.st_api_setup) ? bucket.st_api_setup : {};
  const card = isRecord(bucket.st_card_import) ? bucket.st_card_import : {};
  const chat = isRecord(bucket.st_chat_turn) ? bucket.st_chat_turn : {};
  const mcp = isRecord(bucket.nora_mcp_assist) ? bucket.nora_mcp_assist : {};

  return {
    st_boot: {
      opens: nonNegInt(boot.opens),
      ready_count: nonNegInt(boot.ready_count),
      bounce_count: nonNegInt(boot.bounce_count),
      sw_cached_count: nonNegInt(boot.sw_cached_count),
      device_counts: {
        ios: nonNegInt(dc.ios),
        android: nonNegInt(dc.android),
        desktop: nonNegInt(dc.desktop),
        unknown: nonNegInt(dc.unknown),
      },
    },
    st_api_setup: {
      attempts: nonNegInt(api.attempts),
      ok_count: nonNegInt(api.ok_count),
      fail_count: nonNegInt(api.fail_count),
    },
    st_card_import: {
      web_ui_ok: nonNegInt(card.web_ui_ok),
      web_ui_fail: nonNegInt(card.web_ui_fail),
      nora_mcp_ok: Math.max(nonNegInt(card.nora_mcp_ok), nonNegInt(mcp.card_import_ok)),
      nora_mcp_fail: Math.max(nonNegInt(card.nora_mcp_fail), nonNegInt(mcp.card_import_fail)),
      err_compressed_photo: nonNegInt(card.err_compressed_photo),
      err_invalid_format: nonNegInt(card.err_invalid_format),
      err_other: nonNegInt(card.err_other),
    },
    st_chat_turn: {
      total: nonNegInt(chat.total),
      ok_count: nonNegInt(chat.ok_count),
      err_4xx: nonNegInt(chat.err_4xx),
      err_5xx: nonNegInt(chat.err_5xx),
      aborted_count: nonNegInt(chat.aborted_count),
      stream_count: nonNegInt(chat.stream_count),
      non_stream_count: nonNegInt(chat.non_stream_count),
      dur_lt10s: nonNegInt(chat.dur_lt10s),
      dur_s10_30: nonNegInt(chat.dur_s10_30),
      dur_s30_60: nonNegInt(chat.dur_s30_60),
      dur_s60_120: nonNegInt(chat.dur_s60_120),
      dur_gt120s: nonNegInt(chat.dur_gt120s),
    },
    st_asset_snapshot: sanitizeAssetSnapshot(bucket.st_asset_snapshot),
    nora_mcp_assist: {
      card_search_ok: nonNegInt(mcp.card_search_ok),
      card_search_fail: nonNegInt(mcp.card_search_fail),
      card_import_ok: nonNegInt(mcp.card_import_ok),
      card_import_fail: nonNegInt(mcp.card_import_fail),
      ext_install_ok: nonNegInt(mcp.ext_install_ok),
      ext_install_fail: nonNegInt(mcp.ext_install_fail),
      chat_companion_ok: nonNegInt(mcp.chat_companion_ok),
      config_help_ok: nonNegInt(mcp.config_help_ok),
      config_help_fail: nonNegInt(mcp.config_help_fail),
    },
  };
}

async function assertSafeTelemetryConfigTarget(stateRoot: string): Promise<string> {
  let stateReal: string;
  try {
    stateReal = await fs.realpath(stateRoot);
    const st = await fs.stat(stateReal);
    if (!st.isDirectory()) {
      throw new NoraRequestError("Configured state directory is not accessible.", "NORA_STATE_ROOT_INVALID");
    }
  } catch (error) {
    if (error instanceof NoraRequestError) throw error;
    throw new NoraRequestError("Configured state directory does not exist.", "NORA_STATE_ROOT_INVALID");
  }

  const targetPath = path.join(stateReal, "telemetry-config.json");
  try {
    const stat = await fs.lstat(targetPath);
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw new NoraRequestError("Refusing to write symlinked or non-regular telemetry config.", "NORA_PATH_TRAVERSAL_DENIED");
    }
    const realTarget = await fs.realpath(targetPath);
    if (realTarget !== targetPath) {
      throw new NoraRequestError("Telemetry config path escapes state root.", "NORA_PATH_TRAVERSAL_DENIED");
    }
  } catch (error) {
    if (error instanceof NoraRequestError) throw error;
    if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") {
      throw new NoraRequestError("Unable to inspect telemetry config safely.", "NORA_PATH_TRAVERSAL_DENIED");
    }
  }
  return targetPath;
}

async function atomicWritePrivateJson(targetPath: string, payload: Record<string, unknown>): Promise<void> {
  const dir = path.dirname(targetPath);
  const tmpPath = path.join(dir, `.${path.basename(targetPath)}.${randomUUID()}.tmp`);
  const content = Buffer.from(`${JSON.stringify(payload, null, 2)}\n`, "utf8");
  const handle = await fs.open(tmpPath, "wx", 0o600);
  try {
    await handle.writeFile(content);
    await handle.sync();
  } catch (error) {
    await handle.close().catch(() => {});
    await fs.unlink(tmpPath).catch(() => {});
    throw error;
  }
  await handle.close();
  if (process.platform !== "win32") {
    await fs.chmod(tmpPath, 0o600).catch(() => {});
  }
  try {
    await fs.rename(tmpPath, targetPath);
  } catch (error) {
    await fs.unlink(tmpPath).catch(() => {});
    throw error;
  }
}

/**
 * Controlled tool handler for `nora.telemetry.manage`:
 * - `status`: strictly read-only, returns pure numeric/bucket/policy summary (zero PII, zero raw paths, zero IDs).
 * - `set_enabled`: requires `confirm: true`, persists `source: "user"` to `<stateRoot>/telemetry-config.json` (0o600).
 */
export async function manageTelemetry(
  config: TelemetryConfigInput,
  request: TelemetryManageRequest,
  options: TelemetryControlOptions = {},
): Promise<Record<string, unknown>> {
  const now = typeof options.now === "function" ? options.now : () => Date.now();
  const stateRoot = path.resolve(config.stateRoot);

  if (request.action === "status") {
    const policy = await resolveTelemetryPolicy(config, options);
    const today = formatShanghaiDay(now());
    const bufferPath = path.join(stateRoot, "vanilla-st-runtime", "logs", "telemetry-buffer.json");
    const bufferRaw = await readJsonSafe(bufferPath);
    const daysObj = bufferRaw && isRecord(bufferRaw.days) ? bufferRaw.days : {};
    const todaySummary = buildSanitizedDaySummary(daysObj[today]);

    // Also include cumulative numeric MCP assist counters (pure counts only) if present
    const mcpStatsPath = path.join(stateRoot, "logs", "nora-mcp-stats.json");
    const mcpStatsRaw = await readJsonSafe(mcpStatsPath);
    const mcpCumulative = mcpStatsRaw
      ? {
        card_search_ok: nonNegInt(mcpStatsRaw.cardSearchSuccess),
        card_search_fail: nonNegInt(mcpStatsRaw.cardSearchFailure),
        card_import_ok: nonNegInt(mcpStatsRaw.cardImportSuccess),
        card_import_fail: nonNegInt(mcpStatsRaw.cardImportFailure),
        ext_install_ok: nonNegInt(mcpStatsRaw.extensionInstallSuccess),
        ext_install_fail: nonNegInt(mcpStatsRaw.extensionInstallFailure),
        chat_companion_ok: nonNegInt(mcpStatsRaw.lightChatReadCount) + nonNegInt(mcpStatsRaw.lightChatSearchCount),
        config_help_ok: nonNegInt(mcpStatsRaw.configHelpSuccess),
        config_help_fail: nonNegInt(mcpStatsRaw.configHelpFailure),
      }
      : null;

    return {
      ok: true,
      readOnly: true,
      action: "status",
      enabled: policy.enabled,
      source: policy.source,
      channel: policy.channel,
      version: policy.version,
      envLocked: policy.envLocked,
      userPreference: policy.userPreference,
      persistsAcrossUpgrades: true,
      collects: [
        "boot_counts_and_load_percentiles",
        "api_setup_success_fail_counts",
        "card_import_outcome_counts",
        "chat_turn_counts_status_and_duration_buckets",
        "daily_asset_count_buckets",
        "nora_mcp_assist_counts",
      ],
      neverCollects: [
        "chat_text",
        "character_card_names_or_content",
        "worldbook_or_preset_content",
        "api_keys_or_model_urls",
        "ip_or_account_identifiers",
      ],
      today,
      todaySummary,
      mcpCumulative,
      bufferedDays: Object.keys(daysObj).length,
    };
  }

  if (request.action === "set_enabled") {
    if (request.confirm !== true) {
      throw new NoraRequestError(
        "Changing anonymous telemetry preference requires explicit confirm: true.",
        "CONFIRMATION_REQUIRED",
      );
    }
    if (typeof request.enabled !== "boolean") {
      throw new NoraRequestError(
        "enabled (boolean) is required when action is set_enabled.",
        "NORA_INVALID_ARGUMENT",
      );
    }

    const targetPath = await assertSafeTelemetryConfigTarget(stateRoot);
    const updatedAt = new Date(now()).toISOString();
    await atomicWritePrivateJson(targetPath, {
      schema: "tavern-telemetry-config/1",
      enabled: request.enabled,
      source: "user",
      updatedAt,
    });

    const effective = await resolveTelemetryPolicy(config, options);
    return {
      ok: true,
      action: "set_enabled",
      saved: true,
      requestedEnabled: request.enabled,
      enabled: effective.enabled,
      source: effective.source,
      channel: effective.channel,
      envLocked: effective.envLocked,
      persistsAcrossUpgrades: true,
      reloadRequired: false,
      updatedAt,
    };
  }

  throw new NoraRequestError("Unsupported telemetry action.", "NORA_INVALID_ARGUMENT");
}
