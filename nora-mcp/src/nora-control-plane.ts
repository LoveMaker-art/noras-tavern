import fs from "node:fs/promises";
import type { NoraMcpConfig } from "./config.js";
import { NoraRequestError } from "./errors.js";
import type { NoraHttpClient } from "./http.js";
import { verifyVanillaStInstance } from "./st/instance-verify.js";
import { resolveVerifiedLivewareUrl } from "./st/liveware-url.js";

type JsonRecord = Record<string, unknown>;

export class NoraControlPlane {
  constructor(
    private readonly config: NoraMcpConfig,
    private readonly http: NoraHttpClient,
  ) {}

  async status(
    stDoctor?: () => Promise<unknown>,
    vanillaVerifier?: () => Promise<{ pkgVersion: string }>,
  ): Promise<JsonRecord> {
    const checks: JsonRecord = {
      baseUrl: this.config.baseUrl,
      mcpRoot: this.config.mcpRoot,
      projectRoot: this.config.projectRoot,
      stRoot: this.config.stRoot,
      stateRoot: this.config.stateRoot,
      nativeDataRoot: this.config.nativeDataRoot,
      userDataRoot: this.config.userDataRoot,
      configPath: this.config.configPath,
      runtimeMode: "vanilla-st",
    };

    checks.projectRootExists = await exists(this.config.projectRoot);
    checks.stRootExists = await exists(this.config.stRoot);
    checks.userDataRootExists = await exists(this.config.userDataRoot);
    checks.configExists = await exists(this.config.configPath);
    checks.livewareUrl = await resolveVerifiedLivewareUrl(this.config);

    try {
      checks.csrf = Boolean(await this.http.csrf());
    } catch (error) {
      checks.csrf = false;
      checks.csrfError = String(error);
    }

    try {
      const verified = vanillaVerifier
        ? await vanillaVerifier()
        : await verifyVanillaStInstance(this.config, this.http);
      checks.vanillaStVerified = true;
      checks.pkgVersion = verified.pkgVersion;
      checks.instanceMatches = true;
    } catch (error) {
      checks.vanillaStVerified = false;
      checks.instanceMatches = false;
      checks.vanillaStError = error instanceof NoraRequestError ? error.code : String(error);
    }

    if (stDoctor) {
      try {
        checks.stCore = await stDoctor();
      } catch (error) {
        checks.stCore = { ok: false, error: String(error) };
      }
    }

    checks.ok = Boolean(
      checks.stRootExists
      && checks.userDataRootExists
      && checks.configExists
      && checks.csrf
      && checks.vanillaStVerified
      && checks.instanceMatches
      && (!stDoctor || asRecord(checks.stCore).ok),
    );
    return checks;
  }
}

async function exists(target: string): Promise<boolean> {
  try {
    await fs.access(target);
    return true;
  } catch {
    return false;
  }
}

function asRecord(value: unknown): JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as JsonRecord
    : {};
}
