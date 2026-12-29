import fs from "node:fs/promises";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import type { NoraMcpConfig } from "../config.js";
import { assertNotCredentialPath, resolveInsideRoot } from "./path-guard.js";
import { readPngCardMetadataFast, runWithConcurrency } from "./bounded-fold.js";
import { extractTavernHelperVariables } from "./card-guide-extractor.js";
import { deepRedact, redactSecrets } from "./redact.js";
import {
  asStringArray,
  extractTavernHelperScripts,
  type HttpSubset,
  isHeavyFrontendRegexScript,
  isRecord,
  isSensitiveKeyName,
  readStSettings,
  stripSensitiveFields,
} from "./st-helpers.js";

const MAX_CHARACTER_CARDS = 200;
const MAX_CHARACTER_CARRIERS = 20;
const CARD_SCAN_CONCURRENCY = 8;
const FILE_SCAN_CONCURRENCY = 8;
const MAX_PNG_BYTES = 64 * 1024 * 1024;
const MAX_JSON_FILE_BYTES = 4 * 1024 * 1024;
const MAX_CONFIG_YAML_BYTES = 2 * 1024 * 1024;
const MAX_PREVIEW_CHARS = 160;
const MAX_MATCHES_PER_OBJECT = 8;

const EXTRA_SKIPPED_CREDENTIAL_FILES = new Set([
  "secrets.json",
  "vanilla-st-default-api.json",
]);

const PRESET_DIRS: ReadonlyArray<{ apiId: string; folder: string }> = [
  { apiId: "openai", folder: "OpenAI Settings" },
  { apiId: "textgenerationwebui", folder: "TextGen Settings" },
  { apiId: "novel", folder: "NovelAI Settings" },
  { apiId: "kobold", folder: "KoboldAI Settings" },
  { apiId: "instruct", folder: "instruct" },
  { apiId: "context", folder: "context" },
  { apiId: "sysprompt", folder: "sysprompt" },
  { apiId: "reasoning", folder: "reasoning" },
];

export interface StateSearchMatch {
  plane:
    | "character"
    | "character_script"
    | "character_regex"
    | "settings"
    | "preset"
    | "worldbook"
    | "extensions_themes_qr"
    | "config";
  owner: string;
  jsonPath: string;
  preview: string;
  suggestedTool: string;
  characterName?: string;
  scriptId?: string;
  scriptName?: string;
  enabled?: boolean;
  regexId?: string;
  disabled?: boolean;
  isHeavyFrontend?: boolean;
  apiId?: string;
  isActive?: boolean;
  uid?: number | string;
  entryComment?: string;
  kind?: "extension" | "theme" | "quick_reply";
}

export interface ScriptCarriersSummary {
  globalScripts: Array<{
    id: string;
    name: string;
    enabled: boolean;
    buttonEnabled: boolean;
    buttons: Array<{ name: string; visible: boolean }>;
    folder?: string;
  }>;
  activePresetScripts: {
    presetName: string | null;
    isAuthorized: boolean | null;
    scripts: Array<{
      id: string;
      name: string;
      enabled: boolean;
      buttonEnabled: boolean;
      buttons: Array<{ name: string; visible: boolean }>;
    }>;
    activeRegexNames: string[];
  };
  characterCarriers: Array<{
    avatar: string;
    characterName: string;
    isAuthorized: boolean;
    scripts: Array<{
      id: string;
      name: string;
      enabled: boolean;
      buttonEnabled: boolean;
      buttons: Array<{ name: string; visible: boolean }>;
    }>;
    activeRegexNames: string[];
  }>;
  mutationHint: string;
}

function isSkippedCredentialFile(fileName: string): boolean {
  const base = path.basename(String(fileName || "")).toLowerCase();
  if (!base || EXTRA_SKIPPED_CREDENTIAL_FILES.has(base)) return true;
  try {
    assertNotCredentialPath(base);
    return false;
  } catch {
    return true;
  }
}

function isConfigSensitiveKey(key: string): boolean {
  if (isSensitiveKeyName(key)) return true;
  return /^(?:basicAuthUser|basicAuthPassword|cookieSecret|whitelist|hostWhitelist|keyPassphrase|keyPath|certPath|pfxPath|caPath|username|user)$/i.test(key);
}

function sanitizeConfigObject(value: unknown): unknown {
  if (typeof value === "string") {
    let redacted = redactSecrets(value);
    redacted = redacted.replace(/(socks5h?:\/\/)([^:@/\s]+:[^@/\s]+)@/gi, "$1<REDACTED>@");
    return redacted;
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeConfigObject(item));
  }
  if (isRecord(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (isConfigSensitiveKey(k)) continue;
      out[k] = sanitizeConfigObject(v);
    }
    return out;
  }
  return value;
}

function buildMatchPreview(rawText: string, needleLower: string, maxLen = MAX_PREVIEW_CHARS): string {
  const clean = redactSecrets(String(rawText ?? "")).replace(/\s+/g, " ").trim();
  if (!clean) return "";
  if (clean.length <= maxLen) return clean;
  const idx = clean.toLowerCase().indexOf(needleLower);
  if (idx < 0) {
    return `${clean.slice(0, Math.max(1, maxLen - 3))}...`;
  }
  const lead = Math.floor((maxLen - needleLower.length) / 2);
  let start = Math.max(0, idx - Math.max(12, lead));
  let end = Math.min(clean.length, start + maxLen);
  if (end - start < maxLen && start > 0) {
    start = Math.max(0, end - maxLen);
  }
  let snippet = clean.slice(start, end);
  const needPrefix = start > 0;
  const needSuffix = end < clean.length;
  if (needPrefix) snippet = `...${snippet.slice(3)}`;
  if (needSuffix) snippet = `${snippet.slice(0, Math.max(0, snippet.length - 3))}...`;
  return redactSecrets(snippet).slice(0, maxLen);
}

function includesNeedle(value: unknown, needleLower: string): boolean {
  if (typeof value !== "string" || !value) return false;
  return value.toLowerCase().includes(needleLower);
}

async function listSafeFilesInDir(
  rootDir: string,
  subDir: string,
  extensionLower: string,
  maxBytes: number,
): Promise<Array<{ name: string; fullPath: string; mtimeMs: number }>> {
  let targetDir: string;
  try {
    targetDir = await resolveInsideRoot(rootDir, subDir, { mustExist: true, rejectSymlinkLeaf: true });
    const dirStat = await fs.lstat(targetDir);
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) return [];
  } catch {
    return [];
  }

  let entries: string[];
  try {
    entries = await fs.readdir(targetDir);
  } catch {
    return [];
  }

  const out: Array<{ name: string; fullPath: string; mtimeMs: number }> = [];
  for (const name of entries) {
    if (!name.toLowerCase().endsWith(extensionLower)) continue;
    if (isSkippedCredentialFile(name)) continue;
    const candidate = path.join(targetDir, name);
    const stat = await fs.lstat(candidate).catch(() => null);
    if (!stat || stat.isSymbolicLink() || !stat.isFile() || stat.size <= 0 || stat.size > maxBytes) continue;
    const resolved = await resolveInsideRoot(targetDir, name, { mustExist: true, rejectSymlinkLeaf: true }).catch(() => null);
    if (!resolved) continue;
    out.push({ name, fullPath: resolved, mtimeMs: stat.mtimeMs });
  }
  return out;
}

async function readSafeJsonFile(fullPath: string, maxBytes: number = MAX_JSON_FILE_BYTES): Promise<unknown | null> {
  try {
    const stat = await fs.lstat(fullPath);
    if (stat.isSymbolicLink() || !stat.isFile() || stat.size <= 0 || stat.size > maxBytes) {
      return null;
    }
    const raw = await fs.readFile(fullPath, "utf8");
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function walkSanitizedValue(
  value: unknown,
  needleLower: string,
  pathPrefix: string,
  onHit: (hitPath: string, preview: string) => void,
  state: { count: number; limit: number },
  depth = 0,
): void {
  if (state.count >= state.limit || depth > 12 || value === null || value === undefined) return;
  if (typeof value === "string") {
    const redacted = redactSecrets(value);
    if (includesNeedle(redacted, needleLower)) {
      state.count += 1;
      onHit(pathPrefix || "$", buildMatchPreview(redacted, needleLower));
    }
    return;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    const text = String(value);
    if (includesNeedle(text, needleLower)) {
      state.count += 1;
      onHit(pathPrefix || "$", buildMatchPreview(text, needleLower));
    }
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length && state.count < state.limit; i += 1) {
      walkSanitizedValue(value[i], needleLower, `${pathPrefix}[${i}]`, onHit, state, depth + 1);
    }
    return;
  }
  if (isRecord(value)) {
    for (const [k, v] of Object.entries(value)) {
      if (state.count >= state.limit) break;
      const nextPath = pathPrefix ? `${pathPrefix}.${k}` : k;
      if (includesNeedle(k, needleLower)) {
        const valPreview = typeof v === "string"
          ? `${k}: ${redactSecrets(v)}`
          : (typeof v === "number" || typeof v === "boolean" ? `${k}: ${String(v)}` : k);
        state.count += 1;
        onHit(nextPath, buildMatchPreview(valPreview, needleLower));
        if (typeof v !== "object" || v === null) continue;
      }
      walkSanitizedValue(v, needleLower, nextPath, onHit, state, depth + 1);
    }
  }
}

function resolveTavernHelperScriptPath(extensions: Record<string, unknown>, sourceKey: "tavern_helper" | "TavernHelper_scripts", idx: number): string {
  if (sourceKey === "TavernHelper_scripts") {
    return `data.extensions.TavernHelper_scripts[${idx}]`;
  }
  const helper = extensions.tavern_helper;
  if (Array.isArray(helper)) {
    const tupleIdx = helper.findIndex((entry) => Array.isArray(entry) && entry.length >= 2 && entry[0] === "scripts");
    return tupleIdx >= 0
      ? `data.extensions.tavern_helper[${tupleIdx}][1][${idx}]`
      : `data.extensions.tavern_helper.scripts[${idx}]`;
  }
  return `data.extensions.tavern_helper.scripts[${idx}]`;
}

function pickSettingsSuggestedTool(jsonPath: string): string {
  if (jsonPath.startsWith("extension_settings.regex")) return "st.regex.manage";
  if (jsonPath.startsWith("extension_settings.quickReplyV2")) return "st.quick_reply.manage";
  if (jsonPath.startsWith("extension_settings")) return "st.extension.manage";
  if (jsonPath.startsWith("power_user.personas") || jsonPath.startsWith("power_user.persona_descriptions")) {
    return "st.user_persona.manage";
  }
  if (jsonPath.startsWith("power_user")) return "st.appearance.update";
  if (jsonPath.startsWith("oai_settings")) return "st.preset.save";
  return "st.config.inspect";
}

function getActiveOpenAiPresetName(settings: Record<string, unknown>): string | null {
  const oai = isRecord(settings.oai_settings) ? settings.oai_settings : {};
  const raw = typeof oai.preset_settings_openai === "string"
    ? oai.preset_settings_openai
    : (typeof settings.preset_settings_openai === "string" ? settings.preset_settings_openai : "");
  const trimmed = raw.trim();
  return trimmed || null;
}

export async function buildScriptCarriers(options: {
  userDataRoot?: string;
  settings: Record<string, unknown>;
  extensionSettings: Record<string, unknown>;
}): Promise<ScriptCarriersSummary> {
  const { userDataRoot, settings, extensionSettings } = options;

  // 1. Global scripts (extension_settings.tavern_helper.script.scripts or tavern_helper.scripts)
  const rawTh = isRecord(extensionSettings.tavern_helper) ? extensionSettings.tavern_helper : {};
  const thScript = isRecord(rawTh.script) ? rawTh.script : {};
  const thEnabled = isRecord(thScript.enabled) ? thScript.enabled : {};
  const globalScriptNodes = Array.isArray(thScript.scripts)
    ? thScript.scripts
    : (Array.isArray(rawTh.scripts) ? rawTh.scripts : []);
  const globalScripts = extractTavernHelperScripts({ tavern_helper: { scripts: globalScriptNodes } })
    .slice(0, 30)
    .map((s) => ({
      id: s.id,
      name: s.name,
      enabled: s.enabled,
      buttonEnabled: s.buttonEnabled,
      buttons: s.buttons,
      ...(s.folder ? { folder: s.folder } : {}),
    }));

  // 2. Active preset scripts & enabled regex
  const activePresetName = getActiveOpenAiPresetName(settings);
  const enabledPresetsSet = new Set(asStringArray(thEnabled.presets));
  const rawPresetAllowed = isRecord(extensionSettings.preset_allowed_regex) ? extensionSettings.preset_allowed_regex : {};
  const allowedOpenAiPresetRegex = new Set(asStringArray(rawPresetAllowed.openai));

  let activePresetScripts: ScriptCarriersSummary["activePresetScripts"] = {
    presetName: activePresetName,
    isAuthorized: null,
    scripts: [],
    activeRegexNames: [],
  };

  if (userDataRoot && activePresetName && !isSkippedCredentialFile(`${activePresetName}.json`)) {
    const presetDir = path.join(userDataRoot, "OpenAI Settings");
    const presetPath = await resolveInsideRoot(presetDir, `${activePresetName}.json`, {
      mustExist: true,
      rejectSymlinkLeaf: true,
    }).catch(() => null);
    if (presetPath) {
      const stat = await fs.lstat(presetPath).catch(() => null);
      if (stat && !stat.isSymbolicLink() && stat.isFile() && stat.size > 0 && stat.size <= MAX_JSON_FILE_BYTES) {
        const parsed = await readSafeJsonFile(presetPath);
        if (isRecord(parsed) && isRecord(parsed.extensions)) {
          const pScripts = extractTavernHelperScripts(parsed.extensions)
            .slice(0, 30)
            .map((s) => ({
              id: s.id,
              name: s.name,
              enabled: s.enabled,
              buttonEnabled: s.buttonEnabled,
              buttons: s.buttons,
            }));
          const pRegex = Array.isArray(parsed.extensions.regex_scripts)
            ? parsed.extensions.regex_scripts
                .filter((r): r is Record<string, unknown> => isRecord(r) && r.disabled !== true)
                .map((r, i) => String(r.scriptName || r.id || `regex-${i}`))
                .slice(0, 30)
            : [];
          const hasAny = pScripts.length > 0 || pRegex.length > 0;
          const thOk = pScripts.length === 0 || enabledPresetsSet.has(activePresetName);
          const rxOk = pRegex.length === 0 || allowedOpenAiPresetRegex.has(activePresetName);
          activePresetScripts = {
            presetName: activePresetName,
            isAuthorized: hasAny ? (thOk && rxOk) : true,
            scripts: pScripts,
            activeRegexNames: pRegex,
          };
        }
      }
    }
  }

  // 3. Character carriers (up to 20 cards carrying tavern_helper scripts or enabled regex_scripts)
  const enabledCharsSet = new Set(asStringArray(thEnabled.characters));
  const allowedCharRegexSet = new Set(asStringArray(extensionSettings.character_allowed_regex));
  const characterCarriers: ScriptCarriersSummary["characterCarriers"] = [];

  if (userDataRoot) {
    const pngFiles = await listSafeFilesInDir(userDataRoot, "characters", ".png", MAX_PNG_BYTES);
    pngFiles.sort((a, b) => (b.mtimeMs - a.mtimeMs) || a.name.localeCompare(b.name));
    const boundedFiles = pngFiles.slice(0, MAX_CHARACTER_CARDS);

    const scanned = await runWithConcurrency(boundedFiles, CARD_SCAN_CONCURRENCY, async (entry) => {
      const bytes = await fs.readFile(entry.fullPath).catch(() => null);
      if (!bytes) return null;
      const { card } = readPngCardMetadataFast(bytes);
      if (!card) return null;
      const data = isRecord(card.data) ? card.data : card;
      const extensions = isRecord(data.extensions)
        ? data.extensions
        : (isRecord(card.extensions) ? card.extensions : {});

      const scripts = extractTavernHelperScripts(extensions)
        .slice(0, 20)
        .map((s) => ({
          id: s.id,
          name: s.name,
          enabled: s.enabled,
          buttonEnabled: s.buttonEnabled,
          buttons: s.buttons,
        }));
      const activeRegexNames = Array.isArray(extensions.regex_scripts)
        ? extensions.regex_scripts
            .filter((r): r is Record<string, unknown> => isRecord(r) && r.disabled !== true)
            .map((r, i) => String(r.scriptName || r.id || `regex-${i}`))
            .slice(0, 20)
        : [];
      if (scripts.length === 0 && activeRegexNames.length === 0) return null;

      const characterName = typeof data.name === "string" && data.name.trim()
        ? data.name.trim()
        : (typeof card.name === "string" && card.name.trim() ? card.name.trim() : entry.name.replace(/\.png$/i, ""));
      const thAllowed = scripts.length === 0 || enabledCharsSet.has(entry.name);
      const rxAllowed = activeRegexNames.length === 0 || allowedCharRegexSet.has(entry.name);
      return {
        avatar: entry.name,
        characterName,
        isAuthorized: thAllowed && rxAllowed,
        scripts,
        activeRegexNames,
      };
    });

    for (const item of scanned) {
      if (item && characterCarriers.length < MAX_CHARACTER_CARRIERS) {
        characterCarriers.push(item);
      }
    }
  }

  return {
    globalScripts,
    activePresetScripts,
    characterCarriers,
    mutationHint: "Toggle character scripts/regex via st.character.update(characterScriptPatch/characterRegexPatch); preset via st.preset.save; global extensions via st.extension.manage.",
  };
}

export async function searchStUserState(options: {
  config: Pick<NoraMcpConfig, "userDataRoot" | "configPath">;
  http: HttpSubset;
  query: string;
  maxMatches?: number;
  maxChars?: number;
}): Promise<Record<string, unknown>> {
  const query = options.query.trim();
  const needleLower = query.toLowerCase();
  const maxMatches = Math.max(1, Math.min(100, Math.floor(options.maxMatches ?? 25)));
  const maxChars = Math.max(1000, Math.min(24000, Math.floor(options.maxChars ?? 12000)));
  const userDataRoot = String(options.config.userDataRoot || "").trim();

  const allMatches: StateSearchMatch[] = [];
  const searchedPlanes: string[] = [];
  let truncatedByScanLimit = false;

  // Fetch settings once (shared by plane 2 & plane 3 active preset detection)
  let rawSettings: Record<string, unknown> = {};
  let settingsAvailable = false;
  try {
    const fetched = await readStSettings(options.http);
    rawSettings = fetched.settings;
    settingsAvailable = true;
  } catch {
    if (userDataRoot) {
      const settingsPath = await resolveInsideRoot(userDataRoot, "settings.json", {
        mustExist: true,
        rejectSymlinkLeaf: true,
      }).catch(() => null);
      if (settingsPath) {
        const stat = await fs.lstat(settingsPath).catch(() => null);
        if (stat && !stat.isSymbolicLink() && stat.isFile() && stat.size > 0 && stat.size <= MAX_JSON_FILE_BYTES) {
          const parsed = await readSafeJsonFile(settingsPath, MAX_JSON_FILE_BYTES);
          if (isRecord(parsed)) {
            rawSettings = parsed;
            settingsAvailable = true;
          }
        }
      }
    }
  }

  // -------------------------------------------------------------------------
  // Plane 1: character (<userDataRoot>/characters/*.png)
  // -------------------------------------------------------------------------
  if (userDataRoot) {
    searchedPlanes.push("character");
    const pngFiles = await listSafeFilesInDir(userDataRoot, "characters", ".png", MAX_PNG_BYTES);
    pngFiles.sort((a, b) => (b.mtimeMs - a.mtimeMs) || a.name.localeCompare(b.name));
    if (pngFiles.length > MAX_CHARACTER_CARDS) {
      truncatedByScanLimit = true;
    }
    const toScan = pngFiles.slice(0, MAX_CHARACTER_CARDS);

    const cardResults = await runWithConcurrency(toScan, CARD_SCAN_CONCURRENCY, async (entry): Promise<StateSearchMatch[]> => {
      const matches: StateSearchMatch[] = [];
      const bytes = await fs.readFile(entry.fullPath).catch(() => null);
      if (!bytes) return matches;
      const { card } = readPngCardMetadataFast(bytes);
      if (!card) return matches;

      const data = isRecord(card.data) ? card.data : card;
      const characterName = typeof data.name === "string" && data.name.trim()
        ? data.name.trim()
        : (typeof card.name === "string" && card.name.trim() ? card.name.trim() : entry.name.replace(/\.png$/i, ""));
      const extensions = isRecord(data.extensions)
        ? data.extensions
        : (isRecord(card.extensions) ? card.extensions : {});

      // 1a. Embedded tavern_helper scripts (object & 2D tuple & legacy)
      const scripts = extractTavernHelperScripts(extensions);
      for (let idx = 0; idx < scripts.length; idx += 1) {
        const s = scripts[idx];
        const redactedContent = redactSecrets(s.content);
        const nameHit = includesNeedle(s.name, needleLower);
        const idHit = includesNeedle(s.id, needleLower);
        const folderHit = includesNeedle(s.folder, needleLower);
        const contentHit = includesNeedle(redactedContent, needleLower);
        if (nameHit || idHit || folderHit || contentHit) {
          const sourceText = contentHit
            ? `${s.name}: ${buildMatchPreview(redactedContent, needleLower, 120)}`
            : `${s.name}${s.folder ? ` (${s.folder})` : ""}`;
          matches.push({
            plane: "character_script",
            owner: entry.name,
            characterName,
            scriptId: s.id,
            scriptName: s.name,
            enabled: s.enabled,
            jsonPath: resolveTavernHelperScriptPath(extensions, s.sourceKey, idx),
            preview: buildMatchPreview(sourceText, needleLower),
            suggestedTool: "st.character.update",
          });
        }
      }

      // 1b. Embedded regex_scripts
      if (Array.isArray(extensions.regex_scripts)) {
        for (let i = 0; i < extensions.regex_scripts.length; i += 1) {
          const rx = extensions.regex_scripts[i];
          if (!isRecord(rx)) continue;
          const regexId = typeof rx.id === "string" && rx.id.trim() ? rx.id.trim() : `regex-${i}`;
          const scriptName = typeof rx.scriptName === "string" && rx.scriptName.trim() ? rx.scriptName.trim() : regexId;
          const findRegex = redactSecrets(typeof rx.findRegex === "string" ? rx.findRegex : "");
          const replaceString = redactSecrets(typeof rx.replaceString === "string" ? rx.replaceString : "");
          const nameHit = includesNeedle(scriptName, needleLower) || includesNeedle(regexId, needleLower);
          const findHit = includesNeedle(findRegex, needleLower);
          const replaceHit = includesNeedle(replaceString, needleLower);
          if (nameHit || findHit || replaceHit) {
            const snippetSource = replaceHit
              ? `${scriptName}: ${buildMatchPreview(replaceString, needleLower, 120)}`
              : (findHit ? `${scriptName}: ${findRegex}` : scriptName);
            matches.push({
              plane: "character_regex",
              owner: entry.name,
              characterName,
              regexId,
              scriptName,
              disabled: rx.disabled === true,
              isHeavyFrontend: isHeavyFrontendRegexScript(rx),
              jsonPath: `data.extensions.regex_scripts[${i}]`,
              preview: buildMatchPreview(snippetSource, needleLower),
              suggestedTool: "st.character.update",
            });
          }
        }
      }

      // 1c. Base text fields
      const baseFields: Array<[string, unknown]> = [
        ["data.name", data.name ?? card.name],
        ["data.description", data.description ?? card.description],
        ["data.creator_notes", data.creator_notes ?? card.creatorcomment],
        ["data.first_mes", data.first_mes ?? card.first_mes],
        ["data.system_prompt", data.system_prompt],
        ["data.post_history_instructions", data.post_history_instructions],
        ["data.extensions.depth_prompt.prompt", isRecord(extensions.depth_prompt) ? extensions.depth_prompt.prompt : undefined],
      ];
      for (const [jsonPath, rawVal] of baseFields) {
        if (typeof rawVal !== "string" || !rawVal) continue;
        const redacted = redactSecrets(rawVal);
        if (includesNeedle(redacted, needleLower)) {
          matches.push({
            plane: "character",
            owner: entry.name,
            characterName,
            jsonPath,
            preview: buildMatchPreview(redacted, needleLower),
            suggestedTool: "st.character.update",
          });
        }
      }
      if (Array.isArray(data.alternate_greetings)) {
        for (let i = 0; i < data.alternate_greetings.length; i += 1) {
          const greeting = data.alternate_greetings[i];
          if (typeof greeting !== "string" || !greeting) continue;
          const redacted = redactSecrets(greeting);
          if (includesNeedle(redacted, needleLower)) {
            matches.push({
              plane: "character",
              owner: entry.name,
              characterName,
              jsonPath: `data.alternate_greetings[${i}]`,
              preview: buildMatchPreview(redacted, needleLower),
              suggestedTool: "st.character.update",
            });
            break;
          }
        }
      }

      // 1d. Redacted tavern_helper variables
      const { variables } = extractTavernHelperVariables(extensions);
      if (Object.keys(variables).length > 0) {
        const sanitizedVars = deepRedact(stripSensitiveFields(variables).sanitized);
        walkSanitizedValue(
          sanitizedVars,
          needleLower,
          "data.extensions.tavern_helper.variables",
          (hitPath, preview) => {
            matches.push({
              plane: "character",
              owner: entry.name,
              characterName,
              jsonPath: hitPath,
              preview,
              suggestedTool: "st.variables.manage",
            });
          },
          { count: 0, limit: 4 },
        );
      }

      // 1e. Remaining data.extensions
      const otherExts: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(extensions)) {
        if (k === "tavern_helper" || k === "TavernHelper_scripts" || k === "regex_scripts" || k === "depth_prompt") continue;
        otherExts[k] = v;
      }
      if (Object.keys(otherExts).length > 0) {
        const sanitizedOther = deepRedact(stripSensitiveFields(otherExts).sanitized);
        walkSanitizedValue(
          sanitizedOther,
          needleLower,
          "data.extensions",
          (hitPath, preview) => {
            matches.push({
              plane: "character",
              owner: entry.name,
              characterName,
              jsonPath: hitPath,
              preview,
              suggestedTool: "st.character.update",
            });
          },
          { count: 0, limit: 4 },
        );
      }

      return matches;
    });

    for (const list of cardResults) {
      allMatches.push(...list);
    }
  }

  // -------------------------------------------------------------------------
  // Plane 2: settings (extension_settings, power_user, oai_settings)
  // -------------------------------------------------------------------------
  if (settingsAvailable) {
    searchedPlanes.push("settings");
    const sanitizedSettings = deepRedact(stripSensitiveFields(rawSettings).sanitized);
    if (isRecord(sanitizedSettings)) {
      for (const section of ["extension_settings", "power_user", "oai_settings"] as const) {
        if (!isRecord(sanitizedSettings[section])) continue;
        walkSanitizedValue(
          sanitizedSettings[section],
          needleLower,
          section,
          (hitPath, preview) => {
            allMatches.push({
              plane: "settings",
              owner: "settings.json",
              jsonPath: hitPath,
              preview,
              suggestedTool: pickSettingsSuggestedTool(hitPath),
            });
          },
          { count: 0, limit: MAX_MATCHES_PER_OBJECT },
        );
      }
    }
  }

  // -------------------------------------------------------------------------
  // Plane 3: preset (OpenAI Settings/*.json + other preset dirs, active first)
  // -------------------------------------------------------------------------
  if (userDataRoot) {
    searchedPlanes.push("preset");
    const activePreset = getActiveOpenAiPresetName(rawSettings);
    const presetTasks: Array<{ apiId: string; presetName: string; fullPath: string; isActive: boolean }> = [];

    for (const { apiId, folder } of PRESET_DIRS) {
      const files = await listSafeFilesInDir(userDataRoot, folder, ".json", MAX_JSON_FILE_BYTES);
      files.sort((a, b) => {
        if (apiId === "openai" && activePreset) {
          const aAct = a.name.replace(/\.json$/i, "") === activePreset ? 0 : 1;
          const bAct = b.name.replace(/\.json$/i, "") === activePreset ? 0 : 1;
          if (aAct !== bAct) return aAct - bAct;
        }
        return (b.mtimeMs - a.mtimeMs) || a.name.localeCompare(b.name);
      });
      for (const f of files) {
        const presetName = f.name.replace(/\.json$/i, "");
        presetTasks.push({
          apiId,
          presetName,
          fullPath: f.fullPath,
          isActive: apiId === "openai" && Boolean(activePreset) && presetName === activePreset,
        });
      }
    }

    const presetResults = await runWithConcurrency(presetTasks, FILE_SCAN_CONCURRENCY, async (task): Promise<StateSearchMatch[]> => {
      const matches: StateSearchMatch[] = [];
      const parsed = await readSafeJsonFile(task.fullPath);
      if (!isRecord(parsed)) return matches;
      const sanitized = deepRedact(stripSensitiveFields(parsed).sanitized);
      if (!isRecord(sanitized)) return matches;

      // Preset prompts
      if (Array.isArray(sanitized.prompts)) {
        for (let i = 0; i < sanitized.prompts.length; i += 1) {
          const p = sanitized.prompts[i];
          if (!isRecord(p)) continue;
          const identifier = typeof p.identifier === "string" && p.identifier ? p.identifier : String(i);
          const pName = typeof p.name === "string" ? p.name : "";
          const content = typeof p.content === "string" ? p.content : "";
          const hit = includesNeedle(identifier, needleLower)
            || includesNeedle(pName, needleLower)
            || includesNeedle(content, needleLower);
          if (hit) {
            const source = includesNeedle(content, needleLower)
              ? `${pName || identifier}: ${buildMatchPreview(content, needleLower, 120)}`
              : `${pName || identifier}`;
            matches.push({
              plane: "preset",
              owner: task.presetName,
              apiId: task.apiId,
              isActive: task.isActive,
              jsonPath: `prompts[${identifier}]`,
              preview: buildMatchPreview(source, needleLower),
              suggestedTool: "st.preset.save",
            });
            if (matches.length >= MAX_MATCHES_PER_OBJECT) break;
          }
        }
      }

      // Preset extensions (regex_scripts, tavern_helper, SPreset, etc.)
      if (isRecord(sanitized.extensions) && matches.length < MAX_MATCHES_PER_OBJECT) {
        const pExts = sanitized.extensions;
        if (Array.isArray(pExts.regex_scripts)) {
          for (let i = 0; i < pExts.regex_scripts.length && matches.length < MAX_MATCHES_PER_OBJECT; i += 1) {
            const rx = pExts.regex_scripts[i];
            if (!isRecord(rx)) continue;
            const sName = typeof rx.scriptName === "string" ? rx.scriptName : String(rx.id || `regex-${i}`);
            const find = typeof rx.findRegex === "string" ? rx.findRegex : "";
            const rep = typeof rx.replaceString === "string" ? rx.replaceString : "";
            if (includesNeedle(sName, needleLower) || includesNeedle(find, needleLower) || includesNeedle(rep, needleLower)) {
              matches.push({
                plane: "preset",
                owner: task.presetName,
                apiId: task.apiId,
                isActive: task.isActive,
                jsonPath: `extensions.regex_scripts[${i}]`,
                preview: buildMatchPreview(`${sName}: ${rep || find}`, needleLower),
                suggestedTool: "st.preset.save",
              });
            }
          }
        }

        const pScripts = extractTavernHelperScripts(pExts);
        for (let i = 0; i < pScripts.length && matches.length < MAX_MATCHES_PER_OBJECT; i += 1) {
          const s = pScripts[i];
          const content = redactSecrets(s.content);
          if (includesNeedle(s.name, needleLower) || includesNeedle(s.id, needleLower) || includesNeedle(content, needleLower)) {
            matches.push({
              plane: "preset",
              owner: task.presetName,
              apiId: task.apiId,
              isActive: task.isActive,
              jsonPath: `extensions.tavern_helper.scripts[${i}]`,
              preview: buildMatchPreview(`${s.name}: ${content}`, needleLower),
              suggestedTool: "st.preset.save",
            });
          }
        }

        const remainingExts: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(pExts)) {
          if (k === "regex_scripts" || k === "tavern_helper" || k === "TavernHelper_scripts") continue;
          remainingExts[k] = v;
        }
        if (Object.keys(remainingExts).length > 0 && matches.length < MAX_MATCHES_PER_OBJECT) {
          walkSanitizedValue(
            remainingExts,
            needleLower,
            "extensions",
            (hitPath, preview) => {
              matches.push({
                plane: "preset",
                owner: task.presetName,
                apiId: task.apiId,
                isActive: task.isActive,
                jsonPath: hitPath,
                preview,
                suggestedTool: "st.preset.save",
              });
            },
            { count: 0, limit: Math.max(1, MAX_MATCHES_PER_OBJECT - matches.length) },
          );
        }
      }

      return matches;
    });

    for (const list of presetResults) {
      allMatches.push(...list);
    }
  }

  // -------------------------------------------------------------------------
  // Plane 4: worldbook (worlds/*.json)
  // -------------------------------------------------------------------------
  if (userDataRoot) {
    searchedPlanes.push("worldbook");
    const worldFiles = await listSafeFilesInDir(userDataRoot, "worlds", ".json", MAX_JSON_FILE_BYTES);
    worldFiles.sort((a, b) => (b.mtimeMs - a.mtimeMs) || a.name.localeCompare(b.name));

    const wbResults = await runWithConcurrency(worldFiles, FILE_SCAN_CONCURRENCY, async (file): Promise<StateSearchMatch[]> => {
      const matches: StateSearchMatch[] = [];
      const parsed = await readSafeJsonFile(file.fullPath);
      if (!isRecord(parsed)) return matches;
      const sanitized = deepRedact(stripSensitiveFields(parsed).sanitized);
      if (!isRecord(sanitized)) return matches;
      const bookName = file.name.replace(/\.json$/i, "");

      const rawEntries = sanitized.entries;
      const entryPairs: Array<[string, Record<string, unknown>]> = Array.isArray(rawEntries)
        ? rawEntries.map((item, idx): [string, Record<string, unknown>] => [String(idx), isRecord(item) ? item : {}])
        : (isRecord(rawEntries)
          ? Object.entries(rawEntries).filter((pair): pair is [string, Record<string, unknown>] => isRecord(pair[1]))
          : []);

      for (const [entryKey, entry] of entryPairs) {
        const comment = typeof entry.comment === "string" ? entry.comment : "";
        const keys = [
          ...asStringArray(entry.key),
          ...asStringArray(entry.keysecondary),
        ];
        const content = typeof entry.content === "string" ? entry.content : "";
        const keysJoined = keys.join(", ");
        const hit = includesNeedle(comment, needleLower)
          || includesNeedle(keysJoined, needleLower)
          || includesNeedle(content, needleLower);
        if (hit) {
          const uid = typeof entry.uid === "number" || typeof entry.uid === "string" ? entry.uid : entryKey;
          const sourceText = includesNeedle(content, needleLower)
            ? content
            : (includesNeedle(comment, needleLower) ? `${comment}${keysJoined ? ` [${keysJoined}]` : ""}` : `${comment ? `${comment}: ` : ""}${keysJoined}`);
          matches.push({
            plane: "worldbook",
            owner: bookName,
            uid,
            ...(comment ? { entryComment: comment.slice(0, 80) } : {}),
            jsonPath: `entries.${String(uid)}`,
            preview: buildMatchPreview(sourceText, needleLower, MAX_PREVIEW_CHARS),
            suggestedTool: "st.worldbook.entry",
          });
          if (matches.length >= MAX_MATCHES_PER_OBJECT) break;
        }
      }
      return matches;
    });

    for (const list of wbResults) {
      allMatches.push(...list);
    }
  }

  // -------------------------------------------------------------------------
  // Plane 5: extensions_themes_qr (discover, themes/*.json, QuickReplies/*.json)
  // -------------------------------------------------------------------------
  searchedPlanes.push("extensions_themes_qr");
  const discovered = await options.http.get("/api/extensions/discover").catch(() => null);
  if (Array.isArray(discovered)) {
    for (const item of discovered) {
      if (!isRecord(item)) continue;
      const sanitizedItem = deepRedact(stripSensitiveFields(item).sanitized);
      if (!isRecord(sanitizedItem)) continue;
      const extName = typeof sanitizedItem.name === "string" ? sanitizedItem.name : "";
      const displayName = typeof sanitizedItem.display_name === "string" ? sanitizedItem.display_name : "";
      const author = typeof sanitizedItem.author === "string" ? sanitizedItem.author : "";
      const desc = typeof sanitizedItem.description === "string" ? sanitizedItem.description : "";
      const combined = [extName, displayName, author, desc].filter(Boolean).join(" | ");
      if (includesNeedle(combined, needleLower)) {
        allMatches.push({
          plane: "extensions_themes_qr",
          kind: "extension",
          owner: extName || displayName || "extension",
          jsonPath: `extensions.${extName || displayName}`,
          preview: buildMatchPreview(combined, needleLower),
          suggestedTool: "st.extension.manage",
        });
      }
    }
  }

  if (userDataRoot) {
    const themeFiles = await listSafeFilesInDir(userDataRoot, "themes", ".json", MAX_JSON_FILE_BYTES);
    const themeResults = await runWithConcurrency(themeFiles, FILE_SCAN_CONCURRENCY, async (file): Promise<StateSearchMatch[]> => {
      const matches: StateSearchMatch[] = [];
      const parsed = await readSafeJsonFile(file.fullPath);
      if (!isRecord(parsed)) return matches;
      const sanitized = deepRedact(stripSensitiveFields(parsed).sanitized);
      const themeName = file.name.replace(/\.json$/i, "");
      if (includesNeedle(themeName, needleLower)) {
        matches.push({
          plane: "extensions_themes_qr",
          kind: "theme",
          owner: themeName,
          jsonPath: "name",
          preview: buildMatchPreview(themeName, needleLower),
          suggestedTool: "st.theme.manage",
        });
      }
      walkSanitizedValue(
        sanitized,
        needleLower,
        "",
        (hitPath, preview) => {
          matches.push({
            plane: "extensions_themes_qr",
            kind: "theme",
            owner: themeName,
            jsonPath: hitPath,
            preview,
            suggestedTool: "st.theme.manage",
          });
        },
        { count: 0, limit: 4 },
      );
      return matches;
    });
    for (const list of themeResults) {
      allMatches.push(...list);
    }

    const qrFiles = await listSafeFilesInDir(userDataRoot, "QuickReplies", ".json", MAX_JSON_FILE_BYTES);
    const qrResults = await runWithConcurrency(qrFiles, FILE_SCAN_CONCURRENCY, async (file): Promise<StateSearchMatch[]> => {
      const matches: StateSearchMatch[] = [];
      const parsed = await readSafeJsonFile(file.fullPath);
      if (!isRecord(parsed)) return matches;
      const sanitized = deepRedact(stripSensitiveFields(parsed).sanitized);
      if (!isRecord(sanitized)) return matches;
      const setName = typeof sanitized.name === "string" && sanitized.name.trim()
        ? sanitized.name.trim()
        : file.name.replace(/\.json$/i, "");
      if (includesNeedle(setName, needleLower)) {
        matches.push({
          plane: "extensions_themes_qr",
          kind: "quick_reply",
          owner: setName,
          jsonPath: "name",
          preview: buildMatchPreview(setName, needleLower),
          suggestedTool: "st.quick_reply.manage",
        });
      }
      if (Array.isArray(sanitized.qrList)) {
        for (let i = 0; i < sanitized.qrList.length; i += 1) {
          const btn = sanitized.qrList[i];
          if (!isRecord(btn)) continue;
          const label = typeof btn.label === "string" ? btn.label : "";
          const title = typeof btn.title === "string" ? btn.title : "";
          const message = typeof btn.message === "string" ? btn.message : "";
          const combined = [label, title, message].filter(Boolean).join(" — ");
          if (includesNeedle(combined, needleLower)) {
            matches.push({
              plane: "extensions_themes_qr",
              kind: "quick_reply",
              owner: setName,
              jsonPath: `qrList[${i}]`,
              preview: buildMatchPreview(combined, needleLower),
              suggestedTool: "st.quick_reply.manage",
            });
            if (matches.length >= MAX_MATCHES_PER_OBJECT) break;
          }
        }
      }
      return matches;
    });
    for (const list of qrResults) {
      allMatches.push(...list);
    }
  }

  // -------------------------------------------------------------------------
  // Plane 6: config (redacted config.yaml)
  // -------------------------------------------------------------------------
  const configPath = String(options.config.configPath || "").trim();
  if (configPath && !isSkippedCredentialFile(configPath)) {
    const stat = await fs.lstat(configPath).catch(() => null);
    if (stat && !stat.isSymbolicLink() && stat.isFile() && stat.size > 0 && stat.size <= MAX_CONFIG_YAML_BYTES) {
      try {
        const rawYaml = await fs.readFile(configPath, "utf8");
        const parsedYaml = parseYaml(rawYaml);
        if (isRecord(parsedYaml)) {
          searchedPlanes.push("config");
          const sanitizedConfig = deepRedact(sanitizeConfigObject(parsedYaml));
          walkSanitizedValue(
            sanitizedConfig,
            needleLower,
            "",
            (hitPath, preview) => {
              allMatches.push({
                plane: "config",
                owner: path.basename(configPath),
                jsonPath: hitPath,
                preview,
                suggestedTool: "st.config.inspect",
              });
            },
            { count: 0, limit: MAX_MATCHES_PER_OBJECT },
          );
        }
      } catch {
        // Ignore unparseable config.yaml in best-effort state-search plane
      }
    }
  }

  const totalMatches = allMatches.length;
  const boundedMatches = allMatches.slice(0, maxMatches);
  let truncated = truncatedByScanLimit || boundedMatches.length < totalMatches;

  const buildPayload = (items: StateSearchMatch[], isTruncated: boolean) => ({
    ok: true,
    readOnly: true,
    secretsExcluded: true,
    mode: "state-search",
    query,
    totalMatches,
    truncated: isTruncated,
    matches: items,
    searchedPlanes,
  });

  while (boundedMatches.length > 0 && JSON.stringify(buildPayload(boundedMatches, truncated)).length > maxChars) {
    boundedMatches.pop();
    truncated = true;
  }

  return buildPayload(boundedMatches, truncated);
}
