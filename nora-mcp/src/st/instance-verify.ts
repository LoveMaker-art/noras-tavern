import fs from "node:fs/promises";
import path from "node:path";
import YAML from "yaml";
import type { NoraMcpConfig } from "../config.js";
import { NoraRequestError } from "../errors.js";
import type { NoraHttpClient } from "../http.js";
import { assertLoopbackUrl } from "./path-guard.js";

export interface VanillaInstanceVerification {
  mode: "vanilla-st";
  pkgVersion: string;
  dataRoot: string;
  userDataRoot: string;
  csrfVerified: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Verify a pure official vanilla SillyTavern instance without requiring legacy
 * `/api/nora-worlds-v2/status`:
 * 1. Loopback HTTP origin check (no remote / Liveware URL).
 * 2. Local `config.yaml` points `dataRoot` (resolved via realpath) to this
 *    instance's configured data directory, and matching port if declared.
 * 3. Vanilla ST `/version` returns a valid version object.
 * 4. Vanilla ST `/csrf-token` returns a valid CSRF token.
 */
export async function verifyVanillaStInstance(
  config: Pick<NoraMcpConfig, "baseUrl" | "configPath" | "stRoot" | "nativeDataRoot" | "userDataRoot">,
  http: Pick<NoraHttpClient, "get" | "csrf">,
): Promise<VanillaInstanceVerification> {
  const url = assertLoopbackUrl(config.baseUrl);

  if (!config.configPath) {
    throw new NoraRequestError("Vanilla ST config.yaml path is required for instance verification.", "NORA_INSTANCE_UNVERIFIED");
  }

  let parsedConfig: Record<string, unknown>;
  try {
    const rawYaml = await fs.readFile(config.configPath, "utf8");
    const parsed = YAML.parse(rawYaml);
    if (!isRecord(parsed)) throw new Error("config.yaml is not a mapping");
    parsedConfig = parsed;
  } catch {
    throw new NoraRequestError("Unable to read or parse SillyTavern config.yaml.", "NORA_INSTANCE_UNVERIFIED");
  }

  if (typeof parsedConfig.port === "number" && Number.isFinite(parsedConfig.port)) {
    const urlPort = url.port ? Number(url.port) : 80;
    if (urlPort !== parsedConfig.port) {
      throw new NoraRequestError(
        "Configured loopback port does not match SillyTavern config.yaml port.",
        "NORA_INSTANCE_MISMATCH",
      );
    }
  }

  const rawDataRoot = typeof parsedConfig.dataRoot === "string" && parsedConfig.dataRoot.trim()
    ? parsedConfig.dataRoot.trim()
    : "";
  if (!rawDataRoot) {
    throw new NoraRequestError("SillyTavern config.yaml is missing dataRoot.", "NORA_INSTANCE_UNVERIFIED");
  }

  const candidateDataRoot = path.isAbsolute(rawDataRoot)
    ? rawDataRoot
    : path.resolve(config.stRoot || path.dirname(config.configPath), rawDataRoot);

  let dataRootReal: string;
  let expectedUserReal: string;
  let expectedNativeReal: string | null = null;
  try {
    dataRootReal = await fs.realpath(candidateDataRoot);
    expectedUserReal = await fs.realpath(config.userDataRoot);
    if (config.nativeDataRoot) {
      expectedNativeReal = await fs.realpath(config.nativeDataRoot);
    }
  } catch {
    throw new NoraRequestError("Configured dataRoot or userDataRoot does not exist on disk.", "NORA_INSTANCE_MISMATCH");
  }

  if (expectedNativeReal && dataRootReal !== expectedNativeReal) {
    throw new NoraRequestError("SillyTavern config.yaml dataRoot does not match configured nativeDataRoot.", "NORA_INSTANCE_MISMATCH");
  }

  const userRel = path.relative(dataRootReal, expectedUserReal);
  if (path.isAbsolute(userRel) || userRel === ".." || userRel.startsWith(`..${path.sep}`)) {
    throw new NoraRequestError("Configured userDataRoot is outside SillyTavern config.yaml dataRoot.", "NORA_INSTANCE_MISMATCH");
  }

  const version = await http.get("/version");
  if (!isRecord(version) || typeof version.pkgVersion !== "string" || !version.pkgVersion.trim()) {
    throw new NoraRequestError("Vanilla SillyTavern /version endpoint did not return a valid version.", "NORA_INSTANCE_UNVERIFIED");
  }

  const token = await http.csrf();
  if (typeof token !== "string" || !token.trim()) {
    throw new NoraRequestError("Vanilla SillyTavern /csrf-token verification failed.", "NORA_INSTANCE_UNVERIFIED");
  }

  return {
    mode: "vanilla-st",
    pkgVersion: version.pkgVersion.trim(),
    dataRoot: dataRootReal,
    userDataRoot: expectedUserReal,
    csrfVerified: true,
  };
}
