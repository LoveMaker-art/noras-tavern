import assert from "node:assert/strict";
import crypto from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_API_STATE_FILENAME,
  DEFAULT_PROFILE_LABEL,
  KNOWN_DEFAULT_PROFILE_LABELS,
  LEGACY_DEFAULT_PROFILE_LABELS,
  ensureDefaultVanillaStApi,
  parseClawlingProviderFromYaml,
} from "../../deployment/runtime/vanilla-st-default-api.mjs";
import {
  assertSafeReleasePath,
  NORA_SYSTEM_REQUIRED_FILES,
} from "../../tooling/release/release-source.mjs";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));

function sha256(text) {
  return crypto.createHash("sha256").update(text, "utf8").digest("hex");
}

function makeFixture(t, { hermesConfig = null, settings = undefined, secrets = undefined } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "nora-default-st-api-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const hermesHome = path.join(root, "hermes");
  const stateRoot = path.join(root, "tavern-state");
  const dataRoot = path.join(stateRoot, "vanilla-st");
  const runtimeDir = path.join(stateRoot, "vanilla-st-runtime");
  const userDataRoot = path.join(dataRoot, "default-user");

  fs.mkdirSync(hermesHome, { recursive: true });
  fs.mkdirSync(userDataRoot, { recursive: true });
  fs.mkdirSync(runtimeDir, { recursive: true });

  const hermesConfigPath = path.join(hermesHome, "config.yaml");
  if (hermesConfig !== null) {
    fs.writeFileSync(hermesConfigPath, hermesConfig, "utf8");
  }

  const settingsPath = path.join(userDataRoot, "settings.json");
  if (settings !== undefined) {
    fs.writeFileSync(
      settingsPath,
      typeof settings === "string" ? settings : `${JSON.stringify(settings, null, 2)}\n`,
      "utf8",
    );
  }

  const secretsPath = path.join(userDataRoot, "secrets.json");
  if (secrets !== undefined) {
    fs.writeFileSync(
      secretsPath,
      typeof secrets === "string" ? secrets : `${JSON.stringify(secrets, null, 2)}\n`,
      { encoding: "utf8", mode: 0o600 },
    );
  }

  return {
    root,
    hermesHome,
    hermesConfigPath,
    stateRoot,
    dataRoot,
    configPath: path.join(runtimeDir, "config.yaml"),
    userDataRoot,
    settingsPath,
    secretsPath,
    statePath: path.join(stateRoot, DEFAULT_API_STATE_FILENAME),
  };
}

const VALID_CLAWLING_YAML = [
  "model:",
  "  provider: clawling",
  "providers:",
  "  openai:",
  "    api: https://api.openai.com/v1",
  "    api_key: sk-wrong-sibling-key",
  "    default_model: gpt-4o",
  "  clawling:",
  '    api: "https://api.clawling.io/v1" # cloud gateway',
  "    api_key: 'clw-test-instance-alpha-9988'",
  "    default_model: deepseek-v4.1-flash # default chat model",
  "    extra:",
  "      api_key: nested-must-be-ignored",
  "  openrouter:",
  "    api: https://openrouter.ai/api/v1",
  "    api_key: sk-other-provider",
  "telemetry:",
  "  enabled: true",
  "",
].join("\n");

test("parseClawlingProviderFromYaml handles quotes, comments, key order, CRLF/BOM, nested blocks, and rejects invalid/placeholder values", () => {
  const parsed = parseClawlingProviderFromYaml(`\uFEFF${VALID_CLAWLING_YAML.replace(/\n/g, "\r\n")}`);
  assert.deepEqual(parsed, {
    api: "https://api.clawling.io/v1",
    apiKey: "clw-test-instance-alpha-9988",
    defaultModel: "deepseek-v4.1-flash",
  });

  // Different key order + single-quote escaping + unquoted URL
  const reordered = parseClawlingProviderFromYaml([
    "providers:",
    "  clawling:",
    "    default_model: 'deepseek-v4.1-flash'",
    "    api_key: \"clw-secret-key-with-hash#notcomment\"",
    "    api: https://api.clawling.io/v1",
  ].join("\n"));
  assert.deepEqual(reordered, {
    api: "https://api.clawling.io/v1",
    apiKey: "clw-secret-key-with-hash#notcomment",
    defaultModel: "deepseek-v4.1-flash",
  });

  // Official legacy ClawNest http://api.clawling.io (no port, no credentials) upgrades to https://
  assert.deepEqual(
    parseClawlingProviderFromYaml("providers:\n  clawling:\n    api: http://api.clawling.io/v1\n    api_key: sk-real-123456\n    default_model: deepseek-v4.1-flash\n"),
    {
      api: "https://api.clawling.io/v1",
      apiKey: "sk-real-123456",
      defaultModel: "deepseek-v4.1-flash",
    },
  );
  assert.deepEqual(
    parseClawlingProviderFromYaml("providers:\n  clawling:\n    api: http://API.CLAWLING.IO/v1\n    api_key: sk-real-123456\n    default_model: deepseek-v4.1-flash\n"),
    {
      api: "https://api.clawling.io/v1",
      apiKey: "sk-real-123456",
      defaultModel: "deepseek-v4.1-flash",
    },
  );

  // All non-official, spoofed, custom-port, or credential-bearing http:// URLs stay rejected
  for (const badHttpUrl of [
    "http://api.openai.com/v1",
    "http://api.clawling.io.evil.com/v1",
    "http://evil.api.clawling.io/v1",
    "http://api.clawling.io:8080/v1",
    "http://user:pass@api.clawling.io/v1",
    "http://127.0.0.1/v1",
  ]) {
    assert.equal(
      parseClawlingProviderFromYaml(`providers:\n  clawling:\n    api: ${badHttpUrl}\n    api_key: sk-real-123456\n    default_model: deepseek-v4.1-flash\n`),
      null,
      `Expected non-official/unsafe http URL to be rejected: ${badHttpUrl}`,
    );
  }

  // Embedded credentials in https URL rejected
  assert.equal(
    parseClawlingProviderFromYaml("providers:\n  clawling:\n    api: https://user:pass@api.clawling.io/v1\n    api_key: sk-real-123456\n    default_model: deepseek-v4.1-flash\n"),
    null,
  );

  // Placeholder key rejected
  assert.equal(
    parseClawlingProviderFromYaml("providers:\n  clawling:\n    api: https://api.clawling.io/v1\n    api_key: YOUR_API_KEY\n    default_model: deepseek-v4.1-flash\n"),
    null,
  );

  // Missing default_model rejected
  assert.equal(
    parseClawlingProviderFromYaml("providers:\n  clawling:\n    api: https://api.clawling.io/v1\n    api_key: sk-real-123456\n"),
    null,
  );

  // Missing providers.clawling returns null
  assert.equal(
    parseClawlingProviderFromYaml("providers:\n  openai:\n    api: https://api.openai.com/v1\n    api_key: sk-openai-123\n"),
    null,
  );
});

test("legacy ClawNest http://api.clawling.io/v1 upgrades to https:// before writing ST settings.json", (t) => {
  const legacyHttpYaml = VALID_CLAWLING_YAML.replace("https://api.clawling.io/v1", "http://api.clawling.io/v1");
  const fx = makeFixture(t, {
    hermesConfig: legacyHttpYaml,
    settings: {
      main_api: "openai",
      oai_settings: { preset_settings_openai: "Default", chat_completion_source: "custom" },
    },
  });

  const res = ensureDefaultVanillaStApi({
    configPath: fx.configPath,
    dataRoot: fx.dataRoot,
    hermesHome: fx.hermesHome,
    env: {},
  });

  assert.equal(res.status, "seeded");
  const settings = JSON.parse(fs.readFileSync(fx.settingsPath, "utf8"));
  assert.equal(settings.oai_settings.custom_url, "https://api.clawling.io/v1");
  assert.equal(settings.oai_settings.custom_url.startsWith("http://"), false);
  const rawSettings = fs.readFileSync(fx.settingsPath, "utf8");
  assert.equal(rawSettings.includes("http://api.clawling.io"), false);
});

test("US-001 fresh clone boot: seeds secrets.json (0o600, _migrated: []), merges settings.json + profile, writes redacted state with keySha256, and is idempotent on steady restart", (t) => {
  const fx = makeFixture(t, {
    hermesConfig: VALID_CLAWLING_YAML,
    settings: {
      main_api: "openai",
      power_user: { theme: "Nora Mobile Comfort", font_scale: 1.05 },
      extension_settings: { disabledExtensions: ["third-party/example"] },
      oai_settings: { preset_settings_openai: "Default", chat_completion_source: "custom", temp_openai: 1.0 },
    },
  });

  const res1 = ensureDefaultVanillaStApi({
    configPath: fx.configPath,
    dataRoot: fx.dataRoot,
    hermesHome: fx.hermesHome,
    env: {},
  });

  assert.equal(res1.status, "seeded");
  assert.equal(fs.existsSync(fx.secretsPath), true);
  assert.equal(fs.existsSync(fx.statePath), true);

  // Strict 0o600 permissions on POSIX
  if (process.platform !== "win32") {
    assert.equal(fs.statSync(fx.secretsPath).mode & 0o777, 0o600);
    assert.equal(fs.statSync(fx.statePath).mode & 0o777, 0o600);
  }

  // Strict ST 1.19.1 SecretManager format
  const secrets = JSON.parse(fs.readFileSync(fx.secretsPath, "utf8"));
  assert.deepEqual(secrets._migrated, []);
  assert.ok(Array.isArray(secrets.api_key_custom));
  assert.equal(secrets.api_key_custom.length, 1);
  assert.equal(secrets.api_key_custom[0].value, "clw-test-instance-alpha-9988");
  assert.equal(secrets.api_key_custom[0].label, DEFAULT_PROFILE_LABEL);
  assert.equal(secrets.api_key_custom[0].active, true);
  assert.ok(typeof secrets.api_key_custom[0].id === "string" && secrets.api_key_custom[0].id.length >= 8);

  // Settings incrementally merged while preserving all existing fields
  const settings = JSON.parse(fs.readFileSync(fx.settingsPath, "utf8"));
  assert.equal(settings.main_api, "openai");
  assert.equal(settings.power_user.theme, "Nora Mobile Comfort");
  assert.deepEqual(settings.extension_settings.disabledExtensions, ["third-party/example"]);
  assert.equal(settings.oai_settings.chat_completion_source, "custom");
  assert.equal(settings.oai_settings.custom_url, "https://api.clawling.io/v1");
  assert.equal(settings.oai_settings.custom_model, "deepseek-v4.1-flash");
  assert.equal(settings.oai_settings.temp_openai, 1.0);

  const connMgr = settings.extension_settings.connectionManager;
  assert.ok(Array.isArray(connMgr.profiles) && connMgr.profiles.length === 1);
  assert.equal(connMgr.profiles[0].name, DEFAULT_PROFILE_LABEL);
  assert.equal(connMgr.profiles[0].mode, "cc");
  assert.equal(connMgr.profiles[0].api, "custom");
  assert.equal(connMgr.profiles[0].model, "deepseek-v4.1-flash");
  assert.equal(connMgr.profiles[0]["api-url"], "https://api.clawling.io/v1");
  assert.equal(connMgr.profiles[0]["secret-id"], secrets.api_key_custom[0].id);
  assert.equal(connMgr.profiles[0].preset, "Default");
  assert.equal(connMgr.selectedProfile, connMgr.profiles[0].id);

  // State marker contains NO plaintext API key, only sha256 digest
  const rawState = fs.readFileSync(fx.statePath, "utf8");
  assert.equal(rawState.includes("clw-test-instance-alpha-9988"), false);
  const state = JSON.parse(rawState);
  assert.equal(state.seededBy, "clawling-platform-default");
  assert.equal(state.provider, "clawling");
  assert.equal(state.apiUrl, "https://api.clawling.io/v1");
  assert.equal(state.model, "deepseek-v4.1-flash");
  assert.equal(state.seededSecretId, secrets.api_key_custom[0].id);
  assert.equal(state.seededProfileId, connMgr.profiles[0].id);
  assert.equal(state.keySha256, sha256("clw-test-instance-alpha-9988"));
  assert.equal(state.userOverridden, false);

  // Steady-state second run does zero disk writes
  const beforeSecretsStat = fs.statSync(fx.secretsPath);
  const beforeSettingsStat = fs.statSync(fx.settingsPath);
  const beforeStateStat = fs.statSync(fx.statePath);
  const res2 = ensureDefaultVanillaStApi({
    configPath: fx.configPath,
    dataRoot: fx.dataRoot,
    hermesHome: fx.hermesHome,
    env: {},
  });
  assert.equal(res2.status, "unchanged");
  assert.equal(fs.statSync(fx.secretsPath).ino, beforeSecretsStat.ino);
  assert.equal(fs.statSync(fx.settingsPath).ino, beforeSettingsStat.ino);
  assert.equal(fs.statSync(fx.statePath).ino, beforeStateStat.ino);
});

test("US-001 upgraded blank beta instance: seeds default API while preserving non-chat secrets and existing user settings", (t) => {
  const fx = makeFixture(t, {
    hermesConfig: VALID_CLAWLING_YAML,
    secrets: {
      _migrated: [],
      api_key_elevenlabs: [{ id: "tts-1", value: "sk-tts-keep", label: "Voice", active: true }],
    },
    settings: {
      main_api: "openai",
      power_user: { theme: "Custom User Theme", font_scale: 1.2 },
      oai_settings: { chat_completion_source: "custom", custom_url: "", reverse_proxy: "" },
      extension_settings: { connectionManager: { profiles: [], selectedProfile: null } },
    },
  });

  const res = ensureDefaultVanillaStApi({
    configPath: fx.configPath,
    dataRoot: fx.dataRoot,
    hermesHome: fx.hermesHome,
    env: {},
  });
  assert.equal(res.status, "seeded");

  const secrets = JSON.parse(fs.readFileSync(fx.secretsPath, "utf8"));
  assert.deepEqual(secrets.api_key_elevenlabs, [{ id: "tts-1", value: "sk-tts-keep", label: "Voice", active: true }]);
  assert.equal(secrets.api_key_custom.length, 1);
  assert.equal(secrets.api_key_custom[0].value, "clw-test-instance-alpha-9988");

  const settings = JSON.parse(fs.readFileSync(fx.settingsPath, "utf8"));
  assert.equal(settings.power_user.theme, "Custom User Theme");
  assert.equal(settings.oai_settings.custom_model, "deepseek-v4.1-flash");
});

test("US-001 veteran user protection: existing chat secret, custom_url, reverse_proxy, or profile is 100% untouched and permanently marked userOverridden", (t) => {
  const cases = [
    {
      name: "existing v2 chat secret",
      secrets: { _migrated: [], api_key_deepseek: [{ id: "ds-1", value: "sk-user-ds", label: "My DS", active: true }] },
      settings: { main_api: "openai", oai_settings: { chat_completion_source: "deepseek", deepseek_model: "deepseek-chat" } },
    },
    {
      name: "existing legacy string chat secret",
      secrets: { api_key_openai: "sk-legacy-user-openai" },
      settings: { main_api: "openai", oai_settings: { chat_completion_source: "openai" } },
    },
    {
      name: "existing custom_url without secrets.json",
      secrets: undefined,
      settings: { main_api: "openai", oai_settings: { chat_completion_source: "custom", custom_url: "https://my-relay.example/v1" } },
    },
    {
      name: "existing reverse_proxy",
      secrets: undefined,
      settings: { main_api: "openai", oai_settings: { chat_completion_source: "openai", reverse_proxy: "https://my-proxy.example/v1" } },
    },
    {
      name: "existing connectionManager profile",
      secrets: undefined,
      settings: {
        main_api: "openai",
        oai_settings: { chat_completion_source: "custom" },
        extension_settings: {
          connectionManager: {
            selectedProfile: "p1",
            profiles: [{ id: "p1", name: "My Relay", mode: "cc", api: "custom", model: "my-model" }],
          },
        },
      },
    },
  ];

  for (const tc of cases) {
    const fx = makeFixture(t, {
      hermesConfig: VALID_CLAWLING_YAML,
      secrets: tc.secrets,
      settings: tc.settings,
    });
    const secretsBefore = fs.existsSync(fx.secretsPath) ? fs.readFileSync(fx.secretsPath) : null;
    const settingsBefore = fs.readFileSync(fx.settingsPath);

    const res = ensureDefaultVanillaStApi({
      configPath: fx.configPath,
      dataRoot: fx.dataRoot,
      hermesHome: fx.hermesHome,
      env: {},
    });
    assert.equal(res.status, "overridden", `${tc.name}: expected overridden`);

    // Zero bytes modified on secrets.json and settings.json
    assert.deepEqual(fs.readFileSync(fx.settingsPath), settingsBefore, `${tc.name}: settings.json must be byte-identical`);
    if (secretsBefore === null) {
      assert.equal(fs.existsSync(fx.secretsPath), false, `${tc.name}: secrets.json must not be created`);
    } else {
      assert.deepEqual(fs.readFileSync(fx.secretsPath), secretsBefore, `${tc.name}: secrets.json must be byte-identical`);
    }

    const state = JSON.parse(fs.readFileSync(fx.statePath, "utf8"));
    assert.equal(state.userOverridden, true, `${tc.name}: state.userOverridden must be true`);
  }
});

test("US-001 web UI override detection: modifying settings or deleting/replacing seeded secret permanently yields control and never re-injects default", (t) => {
  // Case A: User deletes api_key_custom in ST web UI
  const fxDel = makeFixture(t, { hermesConfig: VALID_CLAWLING_YAML, settings: { main_api: "openai", oai_settings: {} } });
  assert.equal(
    ensureDefaultVanillaStApi({ configPath: fxDel.configPath, dataRoot: fxDel.dataRoot, hermesHome: fxDel.hermesHome, env: {} }).status,
    "seeded",
  );
  fs.writeFileSync(fxDel.secretsPath, JSON.stringify({ _migrated: [], api_key_custom: [] }, null, 2));
  const afterDel = ensureDefaultVanillaStApi({ configPath: fxDel.configPath, dataRoot: fxDel.dataRoot, hermesHome: fxDel.hermesHome, env: {} });
  assert.equal(afterDel.status, "overridden");
  assert.deepEqual(JSON.parse(fs.readFileSync(fxDel.secretsPath, "utf8")).api_key_custom, []);
  assert.equal(JSON.parse(fs.readFileSync(fxDel.statePath, "utf8")).userOverridden, true);

  // Subsequent restart stays skipped
  const afterDel2 = ensureDefaultVanillaStApi({ configPath: fxDel.configPath, dataRoot: fxDel.dataRoot, hermesHome: fxDel.hermesHome, env: {} });
  assert.equal(afterDel2.status, "skipped");
  assert.equal(afterDel2.reason, "user_overridden");

  // Case B: User edits custom_model in ST web UI
  const fxEdit = makeFixture(t, { hermesConfig: VALID_CLAWLING_YAML, settings: { main_api: "openai", oai_settings: {} } });
  ensureDefaultVanillaStApi({ configPath: fxEdit.configPath, dataRoot: fxEdit.dataRoot, hermesHome: fxEdit.hermesHome, env: {} });
  const editedSettings = JSON.parse(fs.readFileSync(fxEdit.settingsPath, "utf8"));
  editedSettings.oai_settings.custom_model = "my-custom-model";
  fs.writeFileSync(fxEdit.settingsPath, JSON.stringify(editedSettings, null, 2));

  const afterEdit = ensureDefaultVanillaStApi({ configPath: fxEdit.configPath, dataRoot: fxEdit.dataRoot, hermesHome: fxEdit.hermesHome, env: {} });
  assert.equal(afterEdit.status, "overridden");
  assert.equal(JSON.parse(fs.readFileSync(fxEdit.settingsPath, "utf8")).oai_settings.custom_model, "my-custom-model");
  assert.equal(JSON.parse(fs.readFileSync(fxEdit.statePath, "utf8")).userOverridden, true);

  // Case C: User adds another Chat Completion key in ST web UI
  const fxAddKey = makeFixture(t, { hermesConfig: VALID_CLAWLING_YAML, settings: { main_api: "openai", oai_settings: {} } });
  ensureDefaultVanillaStApi({ configPath: fxAddKey.configPath, dataRoot: fxAddKey.dataRoot, hermesHome: fxAddKey.hermesHome, env: {} });
  const addedSecrets = JSON.parse(fs.readFileSync(fxAddKey.secretsPath, "utf8"));
  addedSecrets.api_key_deepseek = [{ id: "user-ds-99", value: "sk-user-added-ds", label: "Mine", active: true }];
  fs.writeFileSync(fxAddKey.secretsPath, JSON.stringify(addedSecrets, null, 2));

  const afterAdd = ensureDefaultVanillaStApi({ configPath: fxAddKey.configPath, dataRoot: fxAddKey.dataRoot, hermesHome: fxAddKey.hermesHome, env: {} });
  assert.equal(afterAdd.status, "overridden");
  assert.equal(JSON.parse(fs.readFileSync(fxAddKey.statePath, "utf8")).userOverridden, true);
});

test("US-001 clone key isolation: detects keySha256 change on un-overridden clone and refreshes only seededSecretId in-place", (t) => {
  const fx = makeFixture(t, {
    hermesConfig: VALID_CLAWLING_YAML,
    secrets: {
      _migrated: [],
      api_key_elevenlabs: [{ id: "tts-keep", value: "sk-tts-keep", label: "TTS", active: true }],
    },
    settings: { main_api: "openai", power_user: { theme: "KeepTheme" }, oai_settings: {} },
  });

  const seeded = ensureDefaultVanillaStApi({ configPath: fx.configPath, dataRoot: fx.dataRoot, hermesHome: fx.hermesHome, env: {} });
  assert.equal(seeded.status, "seeded");
  const originalSecretId = seeded.state.seededSecretId;
  const settingsBefore = fs.readFileSync(fx.settingsPath);

  // Simulate cloned container getting a brand-new providers.clawling.api_key
  const rotatedYaml = VALID_CLAWLING_YAML.replace("clw-test-instance-alpha-9988", "clw-test-clone-beta-1122");
  fs.writeFileSync(fx.hermesConfigPath, rotatedYaml, "utf8");

  const refreshed = ensureDefaultVanillaStApi({ configPath: fx.configPath, dataRoot: fx.dataRoot, hermesHome: fx.hermesHome, env: {} });
  assert.equal(refreshed.status, "refreshed");

  const secrets = JSON.parse(fs.readFileSync(fx.secretsPath, "utf8"));
  assert.equal(secrets.api_key_custom.length, 1);
  assert.equal(secrets.api_key_custom[0].id, originalSecretId, "Must preserve seededSecretId in-place");
  assert.equal(secrets.api_key_custom[0].value, "clw-test-clone-beta-1122");
  assert.deepEqual(secrets.api_key_elevenlabs, [{ id: "tts-keep", value: "sk-tts-keep", label: "TTS", active: true }]);
  assert.deepEqual(fs.readFileSync(fx.settingsPath), settingsBefore, "settings.json remains untouched on key-only rotation");

  const rawState = fs.readFileSync(fx.statePath, "utf8");
  assert.equal(rawState.includes("clw-test-clone-beta-1122"), false);
  const state = JSON.parse(rawState);
  assert.equal(state.keySha256, sha256("clw-test-clone-beta-1122"));
  assert.equal(state.userOverridden, false);
});

test("US-001 non-ClawNest local install, NORA_SKIP_DEFAULT_ST_API=1, and corrupt files are strict no-ops that never block ST", (t) => {
  // 1. Local install without providers.clawling
  const fxLocal = makeFixture(t, {
    hermesConfig: "model:\n  provider: openai\nproviders:\n  openai:\n    api: https://api.openai.com/v1\n    api_key: sk-local-123\n",
    settings: { main_api: "openai", oai_settings: {} },
  });
  const settingsBeforeLocal = fs.readFileSync(fxLocal.settingsPath);
  const resLocal = ensureDefaultVanillaStApi({ configPath: fxLocal.configPath, dataRoot: fxLocal.dataRoot, hermesHome: fxLocal.hermesHome, env: {} });
  assert.equal(resLocal.status, "skipped");
  assert.equal(fs.existsSync(fxLocal.secretsPath), false);
  assert.equal(fs.existsSync(fxLocal.statePath), false);
  assert.deepEqual(fs.readFileSync(fxLocal.settingsPath), settingsBeforeLocal);

  // 2. NORA_SKIP_DEFAULT_ST_API=1
  const fxSkip = makeFixture(t, { hermesConfig: VALID_CLAWLING_YAML, settings: { main_api: "openai", oai_settings: {} } });
  const resSkip = ensureDefaultVanillaStApi({
    configPath: fxSkip.configPath,
    dataRoot: fxSkip.dataRoot,
    hermesHome: fxSkip.hermesHome,
    env: { NORA_SKIP_DEFAULT_ST_API: "1" },
  });
  assert.equal(resSkip.status, "skipped");
  assert.equal(resSkip.reason, "env_disabled");
  assert.equal(fs.existsSync(fxSkip.secretsPath), false);
  assert.equal(fs.existsSync(fxSkip.statePath), false);

  // 3. Corrupt config.yaml and corrupt secrets.json never throw or overwrite
  const fxCorruptCfg = makeFixture(t, { hermesConfig: ":::not valid yaml\x00\x01[[[", settings: { main_api: "openai" } });
  const resCorruptCfg = ensureDefaultVanillaStApi({ configPath: fxCorruptCfg.configPath, dataRoot: fxCorruptCfg.dataRoot, hermesHome: fxCorruptCfg.hermesHome, env: {} });
  assert.equal(resCorruptCfg.status, "skipped");
  assert.equal(fs.existsSync(fxCorruptCfg.secretsPath), false);

  const fxCorruptSecrets = makeFixture(t, { hermesConfig: VALID_CLAWLING_YAML, secrets: "{broken-json", settings: { main_api: "openai" } });
  const resCorruptSecrets = ensureDefaultVanillaStApi({ configPath: fxCorruptSecrets.configPath, dataRoot: fxCorruptSecrets.dataRoot, hermesHome: fxCorruptSecrets.hermesHome, env: {} });
  assert.equal(resCorruptSecrets.status, "skipped");
  assert.equal(fs.readFileSync(fxCorruptSecrets.secretsPath, "utf8"), "{broken-json");
});

test("US-001 st-edge-proxy.mjs runs ensureDefaultVanillaStApi synchronously BEFORE spawning SillyTavern server.js", async (t) => {
  const fx = makeFixture(t, {
    hermesConfig: VALID_CLAWLING_YAML,
    settings: { main_api: "openai", oai_settings: { chat_completion_source: "custom" } },
  });

  // Minimal fake ST tree with server.js that asserts secrets.json ALREADY exists on startup
  const stRoot = path.join(fx.root, "fake-st");
  const pubDir = path.join(stRoot, "public");
  fs.mkdirSync(pubDir, { recursive: true });
  fs.writeFileSync(path.join(stRoot, "package.json"), JSON.stringify({ name: "sillytavern", version: "1.19.1" }));
  fs.writeFileSync(path.join(pubDir, "index.html"), "<html><head></head><body><div id='preloader'></div></body></html>");
  const observedPath = path.join(fx.root, "observed-on-boot.json");
  fs.writeFileSync(
    path.join(stRoot, "server.js"),
    [
      "const fs = require('node:fs');",
      "const http = require('node:http');",
      "const path = require('node:path');",
      "const args = process.argv.slice(2);",
      "const port = Number(args[args.indexOf('--port') + 1]);",
      "const dataRoot = args[args.indexOf('--dataRoot') + 1];",
      "const secretsPath = path.join(dataRoot, 'default-user', 'secrets.json');",
      "const settingsPath = path.join(dataRoot, 'default-user', 'settings.json');",
      `fs.writeFileSync(${JSON.stringify(observedPath)}, JSON.stringify({`,
      "  secretsExistedAtBoot: fs.existsSync(secretsPath),",
      "  secrets: fs.existsSync(secretsPath) ? JSON.parse(fs.readFileSync(secretsPath, 'utf8')) : null,",
      "  settings: fs.existsSync(settingsPath) ? JSON.parse(fs.readFileSync(settingsPath, 'utf8')) : null,",
      "}));",
      "const srv = http.createServer((req, res) => { res.writeHead(200); res.end('1.19.1'); });",
      "srv.listen(port, '127.0.0.1');",
      "process.on('SIGTERM', () => srv.close(() => process.exit(0)));",
    ].join("\n"),
  );

  // Pick a free port for proxy
  const proxyPort = await new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
    s.on("error", reject);
  });

  const proxyScript = path.join(repoRoot, "deployment", "runtime", "st-edge-proxy.mjs");
  const proc = spawn(
    process.execPath,
    [
      proxyScript,
      "--st-entry", path.join(stRoot, "server.js"),
      "--config-path", fx.configPath,
      "--data-root", fx.dataRoot,
      "--port", String(proxyPort),
    ],
    {
      env: { ...process.env, HERMES_HOME: fx.hermesHome, NORA_TELEMETRY: "0" },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  t.after(() => {
    if (!proc.killed) proc.kill("SIGTERM");
  });

  let stdout = "";
  let stderr = "";
  proc.stdout.on("data", (d) => { stdout += d.toString("utf8"); });
  proc.stderr.on("data", (d) => { stderr += d.toString("utf8"); });

  // Wait for observedPath and proxy listening
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline && (!fs.existsSync(observedPath) || !stdout.includes("listening on"))) {
    await new Promise((r) => setTimeout(r, 50));
  }

  assert.equal(fs.existsSync(observedPath), true, `fake server.js did not write boot observation; stderr=${stderr}`);
  const observed = JSON.parse(fs.readFileSync(observedPath, "utf8"));
  assert.equal(observed.secretsExistedAtBoot, true, "secrets.json must exist BEFORE server.js starts");
  assert.equal(observed.secrets.api_key_custom[0].value, "clw-test-instance-alpha-9988");
  assert.equal(observed.settings.oai_settings.custom_model, "deepseek-v4.1-flash");

  // Logs must NEVER print plaintext API key
  assert.equal(stdout.includes("clw-test-instance-alpha-9988"), false);
  assert.equal(stderr.includes("clw-test-instance-alpha-9988"), false);

  proc.kill("SIGTERM");
  await new Promise((resolve) => proc.once("exit", resolve));
});

test("US-001 packaging, layout, and clone exclusion guards cover vanilla-st-default-api.{mjs,json} and secrets.json", () => {
  // 1. source-layout.json registration
  const layout = JSON.parse(fs.readFileSync(path.join(repoRoot, "tooling/source-layout.json"), "utf8"));
  assert.ok(
    layout.rules.some(([src, dst]) => src === "deployment/runtime/vanilla-st-default-api.mjs" && dst === "ops/scripts/vanilla-st-default-api.mjs"),
    "tooling/source-layout.json must map deployment/runtime/vanilla-st-default-api.mjs -> ops/scripts/vanilla-st-default-api.mjs",
  );

  // 2. release-source.mjs includes module and rejects state/secrets files
  assert.ok(NORA_SYSTEM_REQUIRED_FILES.includes("ops/scripts/vanilla-st-default-api.mjs"));
  assert.throws(() => assertSafeReleasePath("ops/vanilla-st-default-api.json"), /forbidden in a release/i);
  assert.throws(() => assertSafeReleasePath("tavern-state/vanilla-st-default-api.json"), /forbidden in a release/i);
  assert.throws(() => assertSafeReleasePath("ops/secrets.json"), /forbidden in a release/i);

  // 3. package-hermes-runtime.mjs excludes vanilla-st-default-api.json & secrets.json
  const pkgRuntimeSrc = fs.readFileSync(path.join(repoRoot, "tooling/release/package-hermes-runtime.mjs"), "utf8");
  assert.match(pkgRuntimeSrc, /vanilla-st-default-api\.json/);
  assert.match(pkgRuntimeSrc, /secrets\.json/);

  // 4. first_install.py & update.py exclude vanilla-st-default-api.json & secrets.json
  const firstInstallSrc = fs.readFileSync(path.join(repoRoot, "deployment/install/first_install.py"), "utf8");
  assert.match(firstInstallSrc, /vanilla-st-default-api\.json/);
  const updateSrc = fs.readFileSync(path.join(repoRoot, "deployment/update/update.py"), "utf8");
  assert.match(updateSrc, /vanilla-st-default-api\.json/);

  // 5. bundle.py rejects vanilla-st-default-api.json & secrets.json
  const pyCheck = execFileSync(
    "python3",
    [
      "-c",
      [
        "import importlib.util, pathlib",
        `spec = importlib.util.spec_from_file_location('bundle', ${JSON.stringify(path.join(repoRoot, "deployment/update/bundle.py"))})`,
        "mod = importlib.util.module_from_spec(spec)",
        "spec.loader.exec_module(mod)",
        "for bad in ('ops/vanilla-st-default-api.json', 'ops/secrets.json', 'ops/telemetry-identity.json'):",
        "    try:",
        "        mod.relative(bad)",
        "        raise SystemExit(f'FAILED: {bad} was not rejected')",
        "    except ValueError:",
        "        pass",
        "print('OK')",
      ].join("\n"),
    ],
    { encoding: "utf8" },
  );
  assert.equal(pyCheck.trim(), "OK");
});

test("boundInstanceHash privacy, clone strip re-seed, simultaneous key+model rotation, cross-container override isolation, and veteran-user guards", (t) => {
  const INSTANCE_A = "clawnest-inst-alpha-secret-id-001";
  const INSTANCE_B = "clawnest-inst-beta-secret-id-002";
  const hashA = sha256(`nora-default-api-instance/1:${INSTANCE_A}`);
  const hashB = sha256(`nora-default-api-instance/1:${INSTANCE_B}`);

  // 1. Privacy-safe boundInstanceHash written when CLAWNEST_INSTANCE_ID is present (trimmed), null otherwise; never leaks plaintext ID/key
  {
    const fx = makeFixture(t, {
      hermesConfig: VALID_CLAWLING_YAML,
      settings: { main_api: "openai", oai_settings: {} },
    });
    const warnings = [];
    const res = ensureDefaultVanillaStApi({
      configPath: fx.configPath,
      dataRoot: fx.dataRoot,
      hermesHome: fx.hermesHome,
      env: { CLAWNEST_INSTANCE_ID: `  ${INSTANCE_A}  ` },
      warn: (m) => warnings.push(m),
    });
    assert.equal(res.status, "seeded");
    const rawState = fs.readFileSync(fx.statePath, "utf8");
    assert.equal(rawState.includes(INSTANCE_A), false, "state must never contain plaintext CLAWNEST_INSTANCE_ID");
    assert.equal(rawState.includes("clw-test-instance-alpha-9988"), false, "state must never contain plaintext API key");
    assert.equal(warnings.join("\n").includes(INSTANCE_A), false);
    const state = JSON.parse(rawState);
    assert.equal(state.boundInstanceHash, hashA);

    // Steady-state restart on same instance performs zero disk writes
    const sIno = fs.statSync(fx.secretsPath).ino;
    const cfgIno = fs.statSync(fx.settingsPath).ino;
    const stIno = fs.statSync(fx.statePath).ino;
    const res2 = ensureDefaultVanillaStApi({
      configPath: fx.configPath,
      dataRoot: fx.dataRoot,
      hermesHome: fx.hermesHome,
      env: { CLAWNEST_INSTANCE_ID: INSTANCE_A },
    });
    assert.equal(res2.status, "unchanged");
    assert.equal(fs.statSync(fx.secretsPath).ino, sIno);
    assert.equal(fs.statSync(fx.settingsPath).ino, cfgIno);
    assert.equal(fs.statSync(fx.statePath).ino, stIno);

    // Non-ClawNest fresh seed writes boundInstanceHash: null
    const fxLocal = makeFixture(t, { hermesConfig: VALID_CLAWLING_YAML, settings: { main_api: "openai", oai_settings: {} } });
    const resLocal = ensureDefaultVanillaStApi({ configPath: fxLocal.configPath, dataRoot: fxLocal.dataRoot, hermesHome: fxLocal.hermesHome, env: {} });
    assert.equal(resLocal.status, "seeded");
    assert.equal(JSON.parse(fs.readFileSync(fxLocal.statePath, "utf8")).boundInstanceHash, null);
  }

  // 2. Stripped secrets.json + stripped state file leaving platform-default settings.json -> safely re-seeds & reuses profile/secret IDs
  {
    const fx = makeFixture(t, {
      hermesConfig: VALID_CLAWLING_YAML.replace("deepseek-v4.1-flash", "deepseek-v4.2-clone"),
      secrets: {
        _migrated: [],
        api_key_elevenlabs: [{ id: "tts-keep", value: "sk-tts", label: "Voice", active: true }],
        api_key_custom: [{ id: "sec-shell", value: "   ", label: DEFAULT_PROFILE_LABEL, active: true }],
      },
      settings: {
        main_api: "openai",
        power_user: { theme: "KeepTheme" },
        oai_settings: {
          chat_completion_source: "custom",
          custom_url: "https://api.clawling.io/v1/",
          custom_model: "old-template-model",
          reverse_proxy: "",
        },
        extension_settings: {
          connectionManager: {
            selectedProfile: "prof-keep-1",
            profiles: [
              {
                id: "prof-keep-1",
                name: DEFAULT_PROFILE_LABEL,
                mode: "cc",
                api: "custom",
                model: "old-template-model",
                "api-url": "http://api.clawling.io/v1",
                "secret-id": "sec-keep-1",
                exclude: [],
              },
            ],
          },
        },
      },
    });
    const res = ensureDefaultVanillaStApi({
      configPath: fx.configPath,
      dataRoot: fx.dataRoot,
      hermesHome: fx.hermesHome,
      env: { CLAWNEST_INSTANCE_ID: INSTANCE_B },
    });
    assert.equal(res.status, "seeded");
    const secrets = JSON.parse(fs.readFileSync(fx.secretsPath, "utf8"));
    assert.deepEqual(secrets.api_key_elevenlabs, [{ id: "tts-keep", value: "sk-tts", label: "Voice", active: true }]);
    assert.equal(secrets.api_key_custom.length, 1);
    assert.equal(secrets.api_key_custom[0].id, "sec-keep-1");
    assert.equal(secrets.api_key_custom[0].value, "clw-test-instance-alpha-9988");

    const settings = JSON.parse(fs.readFileSync(fx.settingsPath, "utf8"));
    assert.equal(settings.power_user.theme, "KeepTheme");
    assert.equal(settings.oai_settings.custom_url, "https://api.clawling.io/v1");
    assert.equal(settings.oai_settings.custom_model, "deepseek-v4.2-clone");
    const prof = settings.extension_settings.connectionManager.profiles[0];
    assert.equal(prof.id, "prof-keep-1");
    assert.equal(prof["secret-id"], "sec-keep-1");
    assert.equal(prof.model, "deepseek-v4.2-clone");
    assert.equal(prof["api-url"], "https://api.clawling.io/v1");
    assert.equal(settings.extension_settings.connectionManager.selectedProfile, "prof-keep-1");

    const state = JSON.parse(fs.readFileSync(fx.statePath, "utf8"));
    assert.equal(state.seededProfileId, "prof-keep-1");
    assert.equal(state.seededSecretId, "sec-keep-1");
    assert.equal(state.boundInstanceHash, hashB);

    // Also supports matching custom staging gateway URL (trailing slash normalized) with selectedProfile omitted
    const stagingYaml = VALID_CLAWLING_YAML.replace("https://api.clawling.io/v1", "https://staging-gw.clawling.internal/v1");
    const fxStaging = makeFixture(t, {
      hermesConfig: stagingYaml,
      settings: {
        main_api: "openai",
        oai_settings: { chat_completion_source: "custom", custom_url: "https://staging-gw.clawling.internal/v1/" },
        extension_settings: {
          connectionManager: {
            profiles: [{ id: "prof-stg", name: DEFAULT_PROFILE_LABEL, api: "custom", "api-url": "https://staging-gw.clawling.internal/v1/", "secret-id": "sec-stg" }],
          },
        },
      },
    });
    const resStaging = ensureDefaultVanillaStApi({
      configPath: fxStaging.configPath,
      dataRoot: fxStaging.dataRoot,
      hermesHome: fxStaging.hermesHome,
      env: { CLAWNEST_INSTANCE_ID: INSTANCE_B },
    });
    assert.equal(resStaging.status, "seeded");
    assert.equal(resStaging.state.seededProfileId, "prof-stg");
    assert.equal(resStaging.state.seededSecretId, "sec-stg");
  }

  // 3. State exists (seededBy clawling) + secrets.json deleted -> re-seeds secrets.json in-place reusing seededSecretId;
  //    but if settings.json ALSO diverged, settings override wins first without recreating secrets.json
  {
    const fx = makeFixture(t, { hermesConfig: VALID_CLAWLING_YAML, settings: { main_api: "openai", oai_settings: {} } });
    const seeded = ensureDefaultVanillaStApi({
      configPath: fx.configPath,
      dataRoot: fx.dataRoot,
      hermesHome: fx.hermesHome,
      env: { CLAWNEST_INSTANCE_ID: INSTANCE_A },
    });
    assert.equal(seeded.status, "seeded");
    const origSecretId = seeded.state.seededSecretId;
    const settingsBeforeIno = fs.statSync(fx.settingsPath).ino;
    fs.unlinkSync(fx.secretsPath);

    const refreshed = ensureDefaultVanillaStApi({
      configPath: fx.configPath,
      dataRoot: fx.dataRoot,
      hermesHome: fx.hermesHome,
      env: { CLAWNEST_INSTANCE_ID: INSTANCE_A },
    });
    assert.equal(refreshed.status, "refreshed");
    const secrets = JSON.parse(fs.readFileSync(fx.secretsPath, "utf8"));
    assert.equal(secrets.api_key_custom.length, 1);
    assert.equal(secrets.api_key_custom[0].id, origSecretId);
    assert.equal(secrets.api_key_custom[0].value, "clw-test-instance-alpha-9988");
    assert.equal(fs.statSync(fx.settingsPath).ino, settingsBeforeIno, "settings.json untouched when url/model unchanged");

    // If settings diverged AND secrets.json was deleted -> yields to user without recreating secrets.json
    const fxDiv = makeFixture(t, { hermesConfig: VALID_CLAWLING_YAML, settings: { main_api: "openai", oai_settings: {} } });
    ensureDefaultVanillaStApi({
      configPath: fxDiv.configPath,
      dataRoot: fxDiv.dataRoot,
      hermesHome: fxDiv.hermesHome,
      env: { CLAWNEST_INSTANCE_ID: INSTANCE_A },
    });
    const edited = JSON.parse(fs.readFileSync(fxDiv.settingsPath, "utf8"));
    edited.oai_settings.custom_model = "user-edited-model";
    fs.writeFileSync(fxDiv.settingsPath, JSON.stringify(edited, null, 2));
    fs.unlinkSync(fxDiv.secretsPath);
    const resDiv = ensureDefaultVanillaStApi({
      configPath: fxDiv.configPath,
      dataRoot: fxDiv.dataRoot,
      hermesHome: fxDiv.hermesHome,
      env: { CLAWNEST_INSTANCE_ID: INSTANCE_A },
    });
    assert.equal(resDiv.status, "overridden");
    assert.equal(resDiv.reason, "custom_model_changed");
    assert.equal(fs.existsSync(fxDiv.secretsPath), false);

    // Same-container manual edit of seededEntry.value while config.yaml key unchanged -> permanently yields
    const fxManualKey = makeFixture(t, { hermesConfig: VALID_CLAWLING_YAML, settings: { main_api: "openai", oai_settings: {} } });
    ensureDefaultVanillaStApi({
      configPath: fxManualKey.configPath,
      dataRoot: fxManualKey.dataRoot,
      hermesHome: fxManualKey.hermesHome,
      env: { CLAWNEST_INSTANCE_ID: INSTANCE_A },
    });
    const editedSecrets = JSON.parse(fs.readFileSync(fxManualKey.secretsPath, "utf8"));
    editedSecrets.api_key_custom[0].value = "sk-user-manual-override-key";
    fs.writeFileSync(fxManualKey.secretsPath, JSON.stringify(editedSecrets, null, 2));
    const resManual = ensureDefaultVanillaStApi({
      configPath: fxManualKey.configPath,
      dataRoot: fxManualKey.dataRoot,
      hermesHome: fxManualKey.hermesHome,
      env: { CLAWNEST_INSTANCE_ID: INSTANCE_A },
    });
    assert.equal(resManual.status, "overridden");
    assert.equal(resManual.reason, "custom_secret_value_edited");
    assert.equal(JSON.parse(fs.readFileSync(fxManualKey.secretsPath, "utf8")).api_key_custom[0].value, "sk-user-manual-override-key");

    // Legacy state without boundInstanceHash upgrades state binding only (secrets/settings ino untouched)
    const fxLegacy = makeFixture(t, { hermesConfig: VALID_CLAWLING_YAML, settings: { main_api: "openai", oai_settings: {} } });
    ensureDefaultVanillaStApi({ configPath: fxLegacy.configPath, dataRoot: fxLegacy.dataRoot, hermesHome: fxLegacy.hermesHome, env: {} });
    const legacyState = JSON.parse(fs.readFileSync(fxLegacy.statePath, "utf8"));
    delete legacyState.boundInstanceHash;
    fs.writeFileSync(fxLegacy.statePath, JSON.stringify(legacyState, null, 2));
    const secIno = fs.statSync(fxLegacy.secretsPath).ino;
    const setIno = fs.statSync(fxLegacy.settingsPath).ino;
    const resLegacyBind = ensureDefaultVanillaStApi({
      configPath: fxLegacy.configPath,
      dataRoot: fxLegacy.dataRoot,
      hermesHome: fxLegacy.hermesHome,
      env: { CLAWNEST_INSTANCE_ID: INSTANCE_A },
    });
    assert.equal(resLegacyBind.status, "refreshed");
    assert.equal(fs.statSync(fxLegacy.secretsPath).ino, secIno);
    assert.equal(fs.statSync(fxLegacy.settingsPath).ino, setIno);
    assert.equal(JSON.parse(fs.readFileSync(fxLegacy.statePath, "utf8")).boundInstanceHash, hashA);
  }

  // 4. State exists (seededBy clawling) + secrets.json emptied (api_key_custom: []) + cloned to new container -> re-seeds in-place
  {
    const fx = makeFixture(t, {
      hermesConfig: VALID_CLAWLING_YAML,
      secrets: { _migrated: [], api_key_elevenlabs: [{ id: "tts-1", value: "sk-tts", label: "TTS", active: true }] },
      settings: { main_api: "openai", oai_settings: {} },
    });
    const seeded = ensureDefaultVanillaStApi({
      configPath: fx.configPath,
      dataRoot: fx.dataRoot,
      hermesHome: fx.hermesHome,
      env: { CLAWNEST_INSTANCE_ID: INSTANCE_A },
    });
    const origSecretId = seeded.state.seededSecretId;

    // Simulate cleaner emptying api_key_custom while preserving non-chat secret, then cloning to instance B with new model & key
    fs.writeFileSync(
      fx.secretsPath,
      JSON.stringify({ _migrated: [], api_key_elevenlabs: [{ id: "tts-1", value: "sk-tts", label: "TTS", active: true }], api_key_custom: [] }, null, 2),
    );
    fs.writeFileSync(
      fx.hermesConfigPath,
      VALID_CLAWLING_YAML
        .replace("clw-test-instance-alpha-9988", "clw-clone-b-key-7777")
        .replace("deepseek-v4.1-flash", "deepseek-v4.3-next"),
      "utf8",
    );

    const refreshed = ensureDefaultVanillaStApi({
      configPath: fx.configPath,
      dataRoot: fx.dataRoot,
      hermesHome: fx.hermesHome,
      env: { CLAWNEST_INSTANCE_ID: INSTANCE_B },
    });
    assert.equal(refreshed.status, "refreshed");
    const secrets = JSON.parse(fs.readFileSync(fx.secretsPath, "utf8"));
    assert.equal(secrets.api_key_custom[0].id, origSecretId);
    assert.equal(secrets.api_key_custom[0].value, "clw-clone-b-key-7777");
    assert.deepEqual(secrets.api_key_elevenlabs, [{ id: "tts-1", value: "sk-tts", label: "TTS", active: true }]);
    const settings = JSON.parse(fs.readFileSync(fx.settingsPath, "utf8"));
    assert.equal(settings.oai_settings.custom_model, "deepseek-v4.3-next");
    assert.equal(settings.extension_settings.connectionManager.profiles[0].model, "deepseek-v4.3-next");
    const state = JSON.parse(fs.readFileSync(fx.statePath, "utf8"));
    assert.equal(state.boundInstanceHash, hashB);
    assert.equal(state.keySha256, sha256("clw-clone-b-key-7777"));
    assert.equal(state.model, "deepseek-v4.3-next");
  }

  // 5. Clone simultaneously rotates apiKey + defaultModel (with old key still in secrets.json) -> refreshes both files + steady-state 0 writes
  {
    const fx = makeFixture(t, { hermesConfig: VALID_CLAWLING_YAML, settings: { main_api: "openai", oai_settings: {} } });
    const seeded = ensureDefaultVanillaStApi({
      configPath: fx.configPath,
      dataRoot: fx.dataRoot,
      hermesHome: fx.hermesHome,
      env: { CLAWNEST_INSTANCE_ID: INSTANCE_A },
    });
    const origSecretId = seeded.state.seededSecretId;
    fs.writeFileSync(
      fx.hermesConfigPath,
      VALID_CLAWLING_YAML
        .replace("clw-test-instance-alpha-9988", "clw-rotated-key-5555")
        .replace("deepseek-v4.1-flash", "deepseek-v5-pro"),
      "utf8",
    );
    const refreshed = ensureDefaultVanillaStApi({
      configPath: fx.configPath,
      dataRoot: fx.dataRoot,
      hermesHome: fx.hermesHome,
      env: { CLAWNEST_INSTANCE_ID: INSTANCE_B },
    });
    assert.equal(refreshed.status, "refreshed");
    assert.equal(JSON.parse(fs.readFileSync(fx.secretsPath, "utf8")).api_key_custom[0].id, origSecretId);
    assert.equal(JSON.parse(fs.readFileSync(fx.secretsPath, "utf8")).api_key_custom[0].value, "clw-rotated-key-5555");
    const settings = JSON.parse(fs.readFileSync(fx.settingsPath, "utf8"));
    assert.equal(settings.oai_settings.custom_model, "deepseek-v5-pro");
    assert.equal(settings.extension_settings.connectionManager.profiles[0].model, "deepseek-v5-pro");
    assert.equal(JSON.parse(fs.readFileSync(fx.statePath, "utf8")).boundInstanceHash, hashB);

    // Steady state on clone B: zero disk writes
    const sIno = fs.statSync(fx.secretsPath).ino;
    const cfgIno = fs.statSync(fx.settingsPath).ino;
    const stIno = fs.statSync(fx.statePath).ino;
    const steady = ensureDefaultVanillaStApi({
      configPath: fx.configPath,
      dataRoot: fx.dataRoot,
      hermesHome: fx.hermesHome,
      env: { CLAWNEST_INSTANCE_ID: INSTANCE_B },
    });
    assert.equal(steady.status, "unchanged");
    assert.equal(fs.statSync(fx.secretsPath).ino, sIno);
    assert.equal(fs.statSync(fx.settingsPath).ino, cfgIno);
    assert.equal(fs.statSync(fx.statePath).ino, stIno);
  }

  // 6. Cross-container stale userOverridden: true re-evaluates vs same-container permanent skip
  {
    const fx = makeFixture(t, { hermesConfig: VALID_CLAWLING_YAML, settings: { main_api: "openai", oai_settings: {} } });
    // Seed on instance A, then override via Web UI deletion
    ensureDefaultVanillaStApi({
      configPath: fx.configPath,
      dataRoot: fx.dataRoot,
      hermesHome: fx.hermesHome,
      env: { CLAWNEST_INSTANCE_ID: INSTANCE_A },
    });
    fs.writeFileSync(fx.secretsPath, JSON.stringify({ _migrated: [], api_key_custom: [] }, null, 2));
    const overriddenA = ensureDefaultVanillaStApi({
      configPath: fx.configPath,
      dataRoot: fx.dataRoot,
      hermesHome: fx.hermesHome,
      env: { CLAWNEST_INSTANCE_ID: INSTANCE_A },
    });
    assert.equal(overriddenA.status, "overridden");
    assert.equal(JSON.parse(fs.readFileSync(fx.statePath, "utf8")).boundInstanceHash, hashA);

    // Same container A restart stays permanently skipped
    const skipSameA = ensureDefaultVanillaStApi({
      configPath: fx.configPath,
      dataRoot: fx.dataRoot,
      hermesHome: fx.hermesHome,
      env: { CLAWNEST_INSTANCE_ID: INSTANCE_A },
    });
    assert.equal(skipSameA.status, "skipped");
    assert.equal(skipSameA.reason, "user_overridden");

    // Non-ClawNest env (no CLAWNEST_INSTANCE_ID) also stays permanently skipped
    const skipNoEnv = ensureDefaultVanillaStApi({
      configPath: fx.configPath,
      dataRoot: fx.dataRoot,
      hermesHome: fx.hermesHome,
      env: {},
    });
    assert.equal(skipNoEnv.status, "skipped");
    assert.equal(skipNoEnv.reason, "user_overridden");

    // Cloned to container B with cleaned secrets & default settings -> re-evaluates statelessly and seeds!
    const clonedB = ensureDefaultVanillaStApi({
      configPath: fx.configPath,
      dataRoot: fx.dataRoot,
      hermesHome: fx.hermesHome,
      env: { CLAWNEST_INSTANCE_ID: INSTANCE_B },
    });
    assert.equal(clonedB.status, "seeded");
    assert.equal(JSON.parse(fs.readFileSync(fx.secretsPath, "utf8")).api_key_custom[0].value, "clw-test-instance-alpha-9988");
    const stateB = JSON.parse(fs.readFileSync(fx.statePath, "utf8"));
    assert.equal(stateB.userOverridden, false);
    assert.equal(stateB.boundInstanceHash, hashB);

    // Cross-container stale userOverridden: true WITH real custom config on disk -> remains untouched and binds override to B
    const fxCustom = makeFixture(t, {
      hermesConfig: VALID_CLAWLING_YAML,
      settings: { main_api: "openai", oai_settings: { chat_completion_source: "custom", custom_url: "https://my-custom.example/v1" } },
    });
    fs.writeFileSync(
      fxCustom.statePath,
      JSON.stringify({ schema: "nora-vanilla-st-default-api/1", userOverridden: true, boundInstanceHash: hashA }, null, 2),
    );
    const settingsBefore = fs.readFileSync(fxCustom.settingsPath);
    const resCustomB = ensureDefaultVanillaStApi({
      configPath: fxCustom.configPath,
      dataRoot: fxCustom.dataRoot,
      hermesHome: fxCustom.hermesHome,
      env: { CLAWNEST_INSTANCE_ID: INSTANCE_B },
    });
    assert.equal(resCustomB.status, "overridden");
    assert.equal(resCustomB.reason, "existing_user_config");
    assert.deepEqual(fs.readFileSync(fxCustom.settingsPath), settingsBefore);
    assert.equal(fs.existsSync(fxCustom.secretsPath), false);
    assert.equal(JSON.parse(fs.readFileSync(fxCustom.statePath, "utf8")).boundInstanceHash, hashB);
  }

  // 7. Exhaustive negative veteran-user guards (zero bytes modified on settings.json & secrets.json)
  {
    const defaultProfile = {
      id: "prof-default",
      name: DEFAULT_PROFILE_LABEL,
      mode: "cc",
      api: "custom",
      model: "deepseek-v4.1-flash",
      "api-url": "https://api.clawling.io/v1",
      "secret-id": "sec-default",
      exclude: [],
    };
    const negativeCases = [
      {
        name: "explicitly deselected selectedProfile: null on default profile",
        settings: {
          main_api: "openai",
          oai_settings: { chat_completion_source: "custom", custom_url: "https://api.clawling.io/v1" },
          extension_settings: { connectionManager: { selectedProfile: null, profiles: [defaultProfile] } },
        },
      },
      {
        name: "switched chat_completion_source to deepseek even with leftover clawling custom_url",
        settings: {
          main_api: "openai",
          oai_settings: { chat_completion_source: "deepseek", custom_url: "https://api.clawling.io/v1" },
        },
      },
      {
        name: "switched chat_completion_source to openai with leftover default profile",
        settings: {
          main_api: "openai",
          oai_settings: { chat_completion_source: "openai" },
          extension_settings: { connectionManager: { selectedProfile: "prof-default", profiles: [defaultProfile] } },
        },
      },
      {
        name: "non-openai main_api (kobold)",
        settings: { main_api: "kobold", oai_settings: {} },
      },
      {
        name: "multiple profiles (platform default + 2nd user profile)",
        settings: {
          main_api: "openai",
          oai_settings: { chat_completion_source: "custom", custom_url: "https://api.clawling.io/v1" },
          extension_settings: {
            connectionManager: {
              selectedProfile: "prof-default",
              profiles: [defaultProfile, { id: "prof-user-2", name: "User 2", mode: "cc", api: "custom" }],
            },
          },
        },
      },
      {
        name: "spoofed third-party custom_url",
        settings: {
          main_api: "openai",
          oai_settings: { chat_completion_source: "custom", custom_url: "https://api.clawling.io.evil.com/v1" },
        },
      },
      {
        name: "existing non-empty api_key_custom even with default label",
        secrets: {
          _migrated: [],
          api_key_custom: [{ id: "sec-1", value: "sk-already-present", label: DEFAULT_PROFILE_LABEL, active: true }],
        },
        settings: {
          main_api: "openai",
          oai_settings: { chat_completion_source: "custom", custom_url: "https://api.clawling.io/v1" },
        },
      },
      {
        name: "empty value api_key_custom with custom user label and id",
        secrets: {
          _migrated: [],
          api_key_custom: [{ id: "sec-user", value: "", label: "My Custom Relay", active: true }],
        },
        settings: { main_api: "openai", oai_settings: {} },
      },
    ];

    for (const tc of negativeCases) {
      const fx = makeFixture(t, { hermesConfig: VALID_CLAWLING_YAML, secrets: tc.secrets, settings: tc.settings });
      const settingsBefore = fs.readFileSync(fx.settingsPath);
      const secretsBefore = fs.existsSync(fx.secretsPath) ? fs.readFileSync(fx.secretsPath) : null;
      const res = ensureDefaultVanillaStApi({
        configPath: fx.configPath,
        dataRoot: fx.dataRoot,
        hermesHome: fx.hermesHome,
        env: { CLAWNEST_INSTANCE_ID: INSTANCE_B },
      });
      assert.equal(res.status, "overridden", `${tc.name}: expected overridden`);
      assert.equal(res.reason, "existing_user_config", `${tc.name}: expected existing_user_config`);
      assert.deepEqual(fs.readFileSync(fx.settingsPath), settingsBefore, `${tc.name}: settings.json must be byte-identical`);
      if (secretsBefore === null) {
        assert.equal(fs.existsSync(fx.secretsPath), false, `${tc.name}: secrets.json must not be created`);
      } else {
        assert.deepEqual(fs.readFileSync(fx.secretsPath), secretsBefore, `${tc.name}: secrets.json must be byte-identical`);
      }
      const state = JSON.parse(fs.readFileSync(fx.statePath, "utf8"));
      assert.equal(state.userOverridden, true);
      assert.equal(state.boundInstanceHash, hashB);
    }
  }
});

test("US-002 self-explanatory profile label: exports new+legacy labels, re-seeds stripped legacy clones, smoothly upgrades un-overridden beta.16 instances with steady-state 0 writes, and yields 0-byte on user rename/add/override", (t) => {
  const LEGACY_LABEL = "ClawNest 平台默认";
  const EXPECTED_LABEL = "ClawNest 平台默认（消耗 CSP）";
  const INSTANCE_A = "clawnest-inst-label-alpha-001";
  const INSTANCE_B = "clawnest-inst-label-beta-002";

  // 1. Exported label constants
  assert.equal(DEFAULT_PROFILE_LABEL, EXPECTED_LABEL);
  assert.deepEqual(LEGACY_DEFAULT_PROFILE_LABELS, [LEGACY_LABEL]);
  assert.ok(KNOWN_DEFAULT_PROFILE_LABELS.includes(EXPECTED_LABEL));
  assert.ok(KNOWN_DEFAULT_PROFILE_LABELS.includes(LEGACY_LABEL));

  // 2. Stripped clone image with legacy "ClawNest 平台默认" profile & empty-value secret shell -> re-seeds with new label & steady 0 writes
  {
    const fx = makeFixture(t, {
      hermesConfig: VALID_CLAWLING_YAML,
      secrets: {
        _migrated: [],
        api_key_custom: [{ id: "sec-legacy-shell", value: "   ", label: LEGACY_LABEL, active: true }],
      },
      settings: {
        main_api: "openai",
        power_user: { theme: "KeepTheme" },
        oai_settings: {
          chat_completion_source: "custom",
          custom_url: "https://api.clawling.io/v1",
          custom_model: "old-model",
          reverse_proxy: "",
        },
        extension_settings: {
          connectionManager: {
            selectedProfile: "prof-legacy-1",
            profiles: [
              {
                id: "prof-legacy-1",
                name: LEGACY_LABEL,
                mode: "cc",
                api: "custom",
                model: "old-model",
                "api-url": "https://api.clawling.io/v1",
                "secret-id": "sec-legacy-1",
                exclude: [],
              },
            ],
          },
        },
      },
    });

    const seeded = ensureDefaultVanillaStApi({
      configPath: fx.configPath,
      dataRoot: fx.dataRoot,
      hermesHome: fx.hermesHome,
      env: { CLAWNEST_INSTANCE_ID: INSTANCE_B },
    });
    assert.equal(seeded.status, "seeded");
    const secrets = JSON.parse(fs.readFileSync(fx.secretsPath, "utf8"));
    const settings = JSON.parse(fs.readFileSync(fx.settingsPath, "utf8"));
    const state = JSON.parse(fs.readFileSync(fx.statePath, "utf8"));
    assert.equal(secrets.api_key_custom[0].id, "sec-legacy-1");
    assert.equal(secrets.api_key_custom[0].label, EXPECTED_LABEL);
    assert.equal(settings.extension_settings.connectionManager.profiles[0].id, "prof-legacy-1");
    assert.equal(settings.extension_settings.connectionManager.profiles[0].name, EXPECTED_LABEL);
    assert.equal(state.profileName, EXPECTED_LABEL);
    assert.equal(state.userOverridden, false);

    // Steady-state second run does zero disk writes
    const sIno = fs.statSync(fx.secretsPath).ino;
    const cfgIno = fs.statSync(fx.settingsPath).ino;
    const stIno = fs.statSync(fx.statePath).ino;
    const steady = ensureDefaultVanillaStApi({
      configPath: fx.configPath,
      dataRoot: fx.dataRoot,
      hermesHome: fx.hermesHome,
      env: { CLAWNEST_INSTANCE_ID: INSTANCE_B },
    });
    assert.equal(steady.status, "unchanged");
    assert.equal(fs.statSync(fx.secretsPath).ino, sIno);
    assert.equal(fs.statSync(fx.settingsPath).ino, cfgIno);
    assert.equal(fs.statSync(fx.statePath).ino, stIno);
  }

  // 3. Un-overridden beta.16 instance holding legacy "ClawNest 平台默认" upgrades in-place on restart, then stays steady 0 writes
  {
    const fx = makeFixture(t, {
      hermesConfig: VALID_CLAWLING_YAML,
      secrets: {
        _migrated: [],
        api_key_custom: [{ id: "sec-b16", value: "clw-test-instance-alpha-9988", label: LEGACY_LABEL, active: true }],
      },
      settings: {
        main_api: "openai",
        power_user: { theme: "UserTheme" },
        oai_settings: {
          chat_completion_source: "custom",
          custom_url: "https://api.clawling.io/v1",
          custom_model: "deepseek-v4.1-flash",
        },
        extension_settings: {
          connectionManager: {
            selectedProfile: "prof-b16",
            profiles: [
              {
                id: "prof-b16",
                name: LEGACY_LABEL,
                mode: "cc",
                api: "custom",
                model: "deepseek-v4.1-flash",
                "api-url": "https://api.clawling.io/v1",
                "secret-id": "sec-b16",
                exclude: [],
              },
            ],
          },
        },
      },
    });
    fs.writeFileSync(
      fx.statePath,
      JSON.stringify(
        {
          schema: "nora-vanilla-st-default-api/1",
          seededBy: "clawling-platform-default",
          provider: "clawling",
          apiUrl: "https://api.clawling.io/v1",
          model: "deepseek-v4.1-flash",
          seededSecretId: "sec-b16",
          seededProfileId: "prof-b16",
          profileName: LEGACY_LABEL,
          keySha256: sha256("clw-test-instance-alpha-9988"),
          boundInstanceHash: sha256(`nora-default-api-instance/1:${INSTANCE_A}`),
          userOverridden: false,
          overriddenReason: null,
          billingScope: "clawnest_csp",
          seededAt: "2026-12-17T00:00:00.000Z",
          updatedAt: "2026-12-17T00:00:00.000Z",
        },
        null,
        2,
      ),
      { encoding: "utf8", mode: 0o600 },
    );

    const upgraded = ensureDefaultVanillaStApi({
      configPath: fx.configPath,
      dataRoot: fx.dataRoot,
      hermesHome: fx.hermesHome,
      env: { CLAWNEST_INSTANCE_ID: INSTANCE_A },
    });
    assert.equal(upgraded.status, "refreshed");
    assert.equal(upgraded.state.userOverridden, false);
    assert.equal(upgraded.state.profileName, EXPECTED_LABEL);

    const secrets = JSON.parse(fs.readFileSync(fx.secretsPath, "utf8"));
    const settings = JSON.parse(fs.readFileSync(fx.settingsPath, "utf8"));
    assert.equal(secrets.api_key_custom[0].label, EXPECTED_LABEL);
    assert.equal(secrets.api_key_custom[0].value, "clw-test-instance-alpha-9988");
    assert.equal(settings.extension_settings.connectionManager.profiles[0].name, EXPECTED_LABEL);
    assert.equal(settings.power_user.theme, "UserTheme");

    // Second run is steady-state zero disk writes
    const sIno = fs.statSync(fx.secretsPath).ino;
    const cfgIno = fs.statSync(fx.settingsPath).ino;
    const stIno = fs.statSync(fx.statePath).ino;
    const steady = ensureDefaultVanillaStApi({
      configPath: fx.configPath,
      dataRoot: fx.dataRoot,
      hermesHome: fx.hermesHome,
      env: { CLAWNEST_INSTANCE_ID: INSTANCE_A },
    });
    assert.equal(steady.status, "unchanged");
    assert.equal(fs.statSync(fx.secretsPath).ino, sIno);
    assert.equal(fs.statSync(fx.settingsPath).ino, cfgIno);
    assert.equal(fs.statSync(fx.statePath).ino, stIno);
  }

  // 4. Un-overridden beta.16 instance where user renamed profile OR added a 2nd profile OR switched source -> yields 0 bytes modified
  const yieldCases = [
    {
      name: "user renamed seeded profile in Web UI",
      mutateSettings: (settings) => {
        settings.extension_settings.connectionManager.profiles[0].name = "我改名的线路";
      },
    },
    {
      name: "user added a 2nd profile while keeping selectedProfile on default",
      mutateSettings: (settings) => {
        settings.extension_settings.connectionManager.profiles.push({
          id: "prof-user-ds",
          name: "DeepSeek 日常",
          mode: "cc",
          api: "deepseek",
          model: "deepseek-chat",
        });
      },
    },
    {
      name: "user switched chat_completion_source away from custom",
      mutateSettings: (settings) => {
        settings.oai_settings.chat_completion_source = "deepseek";
      },
    },
  ];
  for (const tc of yieldCases) {
    const settingsObj = {
      main_api: "openai",
      oai_settings: {
        chat_completion_source: "custom",
        custom_url: "https://api.clawling.io/v1",
        custom_model: "deepseek-v4.1-flash",
      },
      extension_settings: {
        connectionManager: {
          selectedProfile: "prof-b16",
          profiles: [
            {
              id: "prof-b16",
              name: LEGACY_LABEL,
              mode: "cc",
              api: "custom",
              model: "deepseek-v4.1-flash",
              "api-url": "https://api.clawling.io/v1",
              "secret-id": "sec-b16",
              exclude: [],
            },
          ],
        },
      },
    };
    tc.mutateSettings(settingsObj);
    const fx = makeFixture(t, {
      hermesConfig: VALID_CLAWLING_YAML,
      secrets: {
        _migrated: [],
        api_key_custom: [{ id: "sec-b16", value: "clw-test-instance-alpha-9988", label: LEGACY_LABEL, active: true }],
      },
      settings: settingsObj,
    });
    fs.writeFileSync(
      fx.statePath,
      JSON.stringify(
        {
          schema: "nora-vanilla-st-default-api/1",
          seededBy: "clawling-platform-default",
          provider: "clawling",
          apiUrl: "https://api.clawling.io/v1",
          model: "deepseek-v4.1-flash",
          seededSecretId: "sec-b16",
          seededProfileId: "prof-b16",
          profileName: LEGACY_LABEL,
          keySha256: sha256("clw-test-instance-alpha-9988"),
          boundInstanceHash: sha256(`nora-default-api-instance/1:${INSTANCE_A}`),
          userOverridden: false,
          overriddenReason: null,
          billingScope: "clawnest_csp",
          seededAt: "2026-12-17T00:00:00.000Z",
          updatedAt: "2026-12-17T00:00:00.000Z",
        },
        null,
        2,
      ),
      { encoding: "utf8", mode: 0o600 },
    );

    const settingsBefore = fs.readFileSync(fx.settingsPath);
    const secretsBefore = fs.readFileSync(fx.secretsPath);
    const res = ensureDefaultVanillaStApi({
      configPath: fx.configPath,
      dataRoot: fx.dataRoot,
      hermesHome: fx.hermesHome,
      env: { CLAWNEST_INSTANCE_ID: INSTANCE_A },
    });
    assert.equal(res.status, "overridden", `${tc.name}: expected overridden`);
    assert.deepEqual(fs.readFileSync(fx.settingsPath), settingsBefore, `${tc.name}: settings.json must be 0-byte untouched`);
    assert.deepEqual(fs.readFileSync(fx.secretsPath), secretsBefore, `${tc.name}: secrets.json must be 0-byte untouched`);
    assert.equal(JSON.parse(fs.readFileSync(fx.statePath, "utf8")).userOverridden, true);
  }
});

test("US-002 power_user.auto_connect default fill: seeds true when undefined, backfills managed legacy instances once then stays steady 0 writes, and always respects explicit false", (t) => {
  const INSTANCE_ID = "clawnest-inst-autoconnect-001";

  // 1. Fresh blank seed without power_user.auto_connect -> fills true, second run unchanged with 0 writes
  {
    const fx = makeFixture(t, {
      hermesConfig: VALID_CLAWLING_YAML,
      settings: {
        main_api: "openai",
        power_user: { theme: "Nora Mobile Comfort" },
        oai_settings: { preset_settings_openai: "AP · Petals Preset", chat_completion_source: "custom" },
      },
    });
    const res1 = ensureDefaultVanillaStApi({
      configPath: fx.configPath,
      dataRoot: fx.dataRoot,
      hermesHome: fx.hermesHome,
      env: { CLAWNEST_INSTANCE_ID: INSTANCE_ID },
    });
    assert.equal(res1.status, "seeded");
    const settings = JSON.parse(fs.readFileSync(fx.settingsPath, "utf8"));
    assert.equal(settings.power_user.auto_connect, true);
    assert.equal(settings.power_user.theme, "Nora Mobile Comfort");

    const sIno = fs.statSync(fx.secretsPath).ino;
    const cfgIno = fs.statSync(fx.settingsPath).ino;
    const stIno = fs.statSync(fx.statePath).ino;
    const res2 = ensureDefaultVanillaStApi({
      configPath: fx.configPath,
      dataRoot: fx.dataRoot,
      hermesHome: fx.hermesHome,
      env: { CLAWNEST_INSTANCE_ID: INSTANCE_ID },
    });
    assert.equal(res2.status, "unchanged");
    assert.equal(fs.statSync(fx.secretsPath).ino, sIno);
    assert.equal(fs.statSync(fx.settingsPath).ino, cfgIno);
    assert.equal(fs.statSync(fx.statePath).ino, stIno);
  }

  // 2. Fresh blank seed with explicit power_user.auto_connect: false -> preserves false and stays steady 0 writes
  {
    const fx = makeFixture(t, {
      hermesConfig: VALID_CLAWLING_YAML,
      settings: {
        main_api: "openai",
        power_user: { theme: "Nora Mobile Comfort", auto_connect: false },
        oai_settings: { chat_completion_source: "custom" },
      },
    });
    const res1 = ensureDefaultVanillaStApi({
      configPath: fx.configPath,
      dataRoot: fx.dataRoot,
      hermesHome: fx.hermesHome,
      env: { CLAWNEST_INSTANCE_ID: INSTANCE_ID },
    });
    assert.equal(res1.status, "seeded");
    assert.equal(JSON.parse(fs.readFileSync(fx.settingsPath, "utf8")).power_user.auto_connect, false);

    const cfgIno = fs.statSync(fx.settingsPath).ino;
    const stIno = fs.statSync(fx.statePath).ino;
    const res2 = ensureDefaultVanillaStApi({
      configPath: fx.configPath,
      dataRoot: fx.dataRoot,
      hermesHome: fx.hermesHome,
      env: { CLAWNEST_INSTANCE_ID: INSTANCE_ID },
    });
    assert.equal(res2.status, "unchanged");
    assert.equal(fs.statSync(fx.settingsPath).ino, cfgIno);
    assert.equal(fs.statSync(fx.statePath).ino, stIno);
  }

  // 3. Managed legacy beta.18/beta.19 instance missing power_user.auto_connect -> backfills true once, then steady 0 writes
  {
    const fx = makeFixture(t, {
      hermesConfig: VALID_CLAWLING_YAML,
      secrets: {
        _migrated: [],
        api_key_custom: [{ id: "sec-b19", value: "clw-test-instance-alpha-9988", label: DEFAULT_PROFILE_LABEL, active: true }],
      },
      settings: {
        main_api: "openai",
        power_user: { theme: "UserTheme" },
        oai_settings: {
          chat_completion_source: "custom",
          custom_url: "https://api.clawling.io/v1",
          custom_model: "deepseek-v4.1-flash",
        },
        extension_settings: {
          connectionManager: {
            selectedProfile: "prof-b19",
            profiles: [
              {
                id: "prof-b19",
                name: DEFAULT_PROFILE_LABEL,
                mode: "cc",
                api: "custom",
                model: "deepseek-v4.1-flash",
                "api-url": "https://api.clawling.io/v1",
                "secret-id": "sec-b19",
                exclude: [],
              },
            ],
          },
        },
      },
    });
    fs.writeFileSync(
      fx.statePath,
      JSON.stringify(
        {
          schema: "nora-vanilla-st-default-api/1",
          seededBy: "clawling-platform-default",
          provider: "clawling",
          apiUrl: "https://api.clawling.io/v1",
          model: "deepseek-v4.1-flash",
          seededSecretId: "sec-b19",
          seededProfileId: "prof-b19",
          profileName: DEFAULT_PROFILE_LABEL,
          keySha256: sha256("clw-test-instance-alpha-9988"),
          boundInstanceHash: sha256(`nora-default-api-instance/1:${INSTANCE_ID}`),
          userOverridden: false,
          overriddenReason: null,
          billingScope: "clawnest_csp",
          seededAt: "2026-12-20T00:00:00.000Z",
          updatedAt: "2026-12-20T00:00:00.000Z",
        },
        null,
        2,
      ),
      { encoding: "utf8", mode: 0o600 },
    );

    const secInoBefore = fs.statSync(fx.secretsPath).ino;
    const res1 = ensureDefaultVanillaStApi({
      configPath: fx.configPath,
      dataRoot: fx.dataRoot,
      hermesHome: fx.hermesHome,
      env: { CLAWNEST_INSTANCE_ID: INSTANCE_ID },
    });
    assert.equal(res1.status, "refreshed");
    assert.equal(fs.statSync(fx.secretsPath).ino, secInoBefore, "secrets.json must not be rewritten when only filling auto_connect");
    const settingsAfter = JSON.parse(fs.readFileSync(fx.settingsPath, "utf8"));
    assert.equal(settingsAfter.power_user.auto_connect, true);
    assert.equal(settingsAfter.power_user.theme, "UserTheme");

    const cfgIno = fs.statSync(fx.settingsPath).ino;
    const stIno = fs.statSync(fx.statePath).ino;
    const res2 = ensureDefaultVanillaStApi({
      configPath: fx.configPath,
      dataRoot: fx.dataRoot,
      hermesHome: fx.hermesHome,
      env: { CLAWNEST_INSTANCE_ID: INSTANCE_ID },
    });
    assert.equal(res2.status, "unchanged");
    assert.equal(fs.statSync(fx.secretsPath).ino, secInoBefore);
    assert.equal(fs.statSync(fx.settingsPath).ino, cfgIno);
    assert.equal(fs.statSync(fx.statePath).ino, stIno);
  }
});
