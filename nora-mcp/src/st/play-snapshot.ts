import fs from "node:fs/promises";
import path from "node:path";
import type { NoraMcpConfig } from "../config.js";
import { NoraRequestError } from "../errors.js";
import {
  extractVisibleText,
  foldBoundedJson,
  readPngCardMetadataFast,
  runWithConcurrency,
  stripHtmlComments,
  type UiKind,
} from "./bounded-fold.js";
import { hasPlaceholderAvatarMarker } from "./card-authoring.js";
import {
  extractEmbeddedCardGuideSignals,
  extractExternalAppDigests,
  extractWorldbookAuthorGuides,
  type ExternalAppFetchOptions,
} from "./card-guide-extractor.js";
import { type ChatCandidate, discoverActiveCharacters, parseJsonlChatSafely } from "./chat-reader.js";
import { buildLedgerSummaryForPlaySnapshot } from "./ledger-plane.js";
import { assertNotCredentialPath, assertSafeRelativeSegment, resolveInsideRoot } from "./path-guard.js";
import { buildPresetL1Diagnostics, computePresetPromptStats } from "./presets-regex-qr-plane.js";
import { redactSecrets } from "./redact.js";
import {
  asStringArray,
  extractGlobalTavernHelperScripts,
  extractTavernHelperScripts,
  fetchCharacterCard,
  type HttpSubset,
  inspectCardRuntimeReadiness,
  isHeavyFrontendRegexScript,
  isRecord,
  measureJsonChars,
  parseSettingsEnvelope,
  stripSensitiveFields,
  truncateText,
} from "./st-helpers.js";

const DEFAULT_SNAPSHOT_MAX_CHARS = 12000;
const MAX_SNAPSHOT_CHARS = 24000;
const MIN_SNAPSHOT_CHARS = 2000;
const MAX_ALTERNATE_GREETINGS = 20;
const MAX_MULTI_CARD_SNAPSHOT = 8;
const MULTI_CARD_CONCURRENCY = 4;
const COVER_SHELL_VISIBLE_THRESHOLD = 40;

export interface PlaySnapshotRequest {
  avatar?: string;
  avatars?: string[];
  all?: boolean;
  chatFile?: string;
  maxChars?: number;
}

interface CandidateSummary {
  avatar: string;
  name: string;
  worldbook: string;
  lastActiveAt: string | null;
  dateAdded: unknown;
  source: "active-chat" | "imported-card";
}

function stripPng(value: string): string {
  return value.replace(/\.png$/i, "");
}

function clipClean(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  let end = Math.max(0, maxChars - 1);
  if (end > 0) {
    const code = text.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  }
  return `${text.slice(0, end).trimEnd()}…`;
}

function numericTimestamp(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const asNum = Number(value);
    if (Number.isFinite(asNum)) return asNum;
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}

function matchCharacterEntryForChatFolder(
  characters: Record<string, unknown>[],
  folderName: string,
): Record<string, unknown> | null {
  const lower = folderName.trim().toLowerCase();
  return characters.find((c) => {
    const av = typeof c.avatar === "string" ? c.avatar.trim() : "";
    const stem = stripPng(av).toLowerCase();
    const topName = typeof c.name === "string" ? c.name.trim().toLowerCase() : "";
    const dataName = isRecord(c.data) && typeof c.data.name === "string" ? c.data.name.trim().toLowerCase() : "";
    return av.toLowerCase() === lower || stem === lower || topName === lower || dataName === lower;
  }) ?? null;
}

async function inspectLocalAvatarStatus(
  userDataRoot: string | undefined,
  avatar: string,
): Promise<{ isPlaceholder: boolean | null; replaceVia: string }> {
  const replaceVia = "st.character.manage(action='edit_avatar', avatar, avatarFilePath)";
  if (!userDataRoot || !avatar.trim()) return { isPlaceholder: null, replaceVia };
  try {
    const fullPath = await resolveInsideRoot(path.join(userDataRoot, "characters"), avatar.trim(), {
      mustExist: true,
      rejectSymlinkLeaf: true,
    });
    const bytes = await fs.readFile(fullPath);
    const meta = readPngCardMetadataFast(bytes);
    return {
      isPlaceholder: meta.isPlaceholder ?? hasPlaceholderAvatarMarker(bytes),
      replaceVia,
    };
  } catch {
    return { isPlaceholder: null, replaceVia };
  }
}

async function readLatestTwoChatMessages(
  userDataRoot: string,
  canonicalAvatar: string,
  characterName: string,
  activeChats: ChatCandidate[],
  requestedChatFile?: string,
): Promise<Record<string, unknown>> {
  if (requestedChatFile) {
    assertNotCredentialPath(requestedChatFile);
    const checked = assertSafeRelativeSegment(requestedChatFile, "chatFile");
    if (!checked.toLowerCase().endsWith(".jsonl")) {
      throw new NoraRequestError("Chat file must be a .jsonl file.", "NORA_PATH_TRAVERSAL_DENIED");
    }
  }

  const stem = stripPng(canonicalAvatar);
  const matchedChat = activeChats.find(
    (c) => c.characterFolder.toLowerCase() === stem.toLowerCase()
      || c.characterFolder.toLowerCase() === characterName.toLowerCase(),
  );
  const folderName = matchedChat?.characterFolder || stem;
  const chatsRoot = path.join(userDataRoot, "chats");
  const chatsRootStat = await fs.stat(chatsRoot).catch(() => null);
  if (!chatsRootStat || !chatsRootStat.isDirectory()) {
    return { status: "no-chats", chatFile: null, totalMessages: 0, chatMetadata: {}, recentMessages: [] };
  }

  try {
    const safeFolder = assertSafeRelativeSegment(folderName, "character chat folder");
    const charDir = await resolveInsideRoot(chatsRoot, safeFolder, { mustExist: false, rejectSymlinkLeaf: true });
    const dirStat = await fs.stat(charDir).catch(() => null);
    if (!dirStat || !dirStat.isDirectory()) {
      return { status: "no-chats", chatFile: null, totalMessages: 0, chatMetadata: {}, recentMessages: [] };
    }
    let fileName = matchedChat?.latestChatFile || "";
    if (requestedChatFile) {
      fileName = assertSafeRelativeSegment(requestedChatFile, "chatFile");
    } else if (!fileName) {
      const files = await fs.readdir(charDir, { withFileTypes: true }).catch(() => []);
      let latestMs = -1;
      for (const f of files) {
        if (!f.isFile() || !f.name.toLowerCase().endsWith(".jsonl")) continue;
        const st = await fs.stat(path.join(charDir, f.name)).catch(() => null);
        const mtime = st ? st.mtimeMs : 0;
        if (mtime > latestMs) {
          latestMs = mtime;
          fileName = f.name;
        }
      }
    }

    if (!fileName) {
      return { status: "no-chats", chatFile: null, totalMessages: 0, chatMetadata: {}, recentMessages: [] };
    }

    const fullPath = await resolveInsideRoot(charDir, fileName, { mustExist: false, rejectSymlinkLeaf: true });
    const fileStat = await fs.stat(fullPath).catch(() => null);
    if (!fileStat || !fileStat.isFile()) {
      return { status: "no-chats", chatFile: null, totalMessages: 0, chatMetadata: {}, recentMessages: [] };
    }
    const parsed = await parseJsonlChatSafely(fullPath, characterName);
    const tail = parsed.messages.slice(-2).map((m) => {
      const clipped = truncateText(m.text, 300, "…");
      return {
        index: m.index,
        role: m.role,
        name: m.name,
        text: clipped.text,
        ...(clipped.truncated ? { truncated: true } : {}),
        ...(m.sendDate ? { sendDate: m.sendDate } : {}),
        runtimeMeta: m.runtimeMeta,
      };
    });

    return {
      status: "ready",
      chatFile: fileName,
      totalMessages: parsed.messages.length,
      chatMetadata: parsed.chatMetadata,
      recentMessages: tail,
    };
  } catch (error) {
    if (error instanceof NoraRequestError && (error.code === "NORA_CREDENTIAL_ACCESS_DENIED" || error.code === "NORA_PATH_TRAVERSAL_DENIED")) {
      throw error;
    }
    return { status: "no-chats", chatFile: null, totalMessages: 0, chatMetadata: {}, recentMessages: [] };
  }
}

async function readActivePresetSnapshot(
  userDataRoot: string,
  settings: Record<string, unknown> | null,
): Promise<Record<string, unknown>> {
  const oai = settings && isRecord(settings.oai_settings) ? settings.oai_settings : {};
  const extSettings = settings && isRecord(settings.extension_settings) ? settings.extension_settings : {};
  const presetName = typeof oai.preset_settings_openai === "string" && oai.preset_settings_openai.trim()
    ? oai.preset_settings_openai.trim()
    : null;
  const presetAllowedRaw = isRecord(extSettings.preset_allowed_regex) ? extSettings.preset_allowed_regex : {};
  const presetRegexAllowed = presetName
    ? asStringArray(presetAllowedRaw.openai).includes(presetName)
    : false;

  let presetObj: Record<string, unknown> | null = null;
  if (presetName) {
    try {
      const safeName = assertSafeRelativeSegment(presetName, "preset name");
      const presetPath = await resolveInsideRoot(
        path.join(userDataRoot, "OpenAI Settings"),
        `${safeName}.json`,
        { mustExist: true, rejectSymlinkLeaf: true },
      );
      const parsed = JSON.parse(await fs.readFile(presetPath, "utf8"));
      if (isRecord(parsed)) {
        const sanitized = stripSensitiveFields(parsed).sanitized;
        if (isRecord(sanitized)) presetObj = sanitized;
      }
    } catch {
      presetObj = null;
    }
  }

  const rawFallbackFromOai: Record<string, unknown> = {
    temperature: oai.temp_openai,
    top_p: oai.top_p_openai,
    openai_max_context: oai.openai_max_context,
    openai_max_tokens: oai.openai_max_tokens,
    stream_openai: oai.stream_openai,
    function_calling: oai.function_calling,
    custom_prompt_post_processing: oai.custom_prompt_post_processing,
    show_thoughts: oai.show_thoughts,
    reasoning_effort: oai.reasoning_effort,
    prompts: Array.isArray(oai.prompts) ? oai.prompts : [],
    prompt_order: Array.isArray(oai.prompt_order) ? oai.prompt_order : [],
    extensions: isRecord(oai.extensions) ? oai.extensions : {},
  };
  const sanitizedFallback = stripSensitiveFields(rawFallbackFromOai).sanitized;
  const fallbackFromOai = isRecord(sanitizedFallback) ? sanitizedFallback : {};

  const sourceObj = presetObj ?? fallbackFromOai;
  const diagnostics = buildPresetL1Diagnostics(sourceObj, { maxDirectoryItems: 5, maxPreviewChars: 36 });
  const allPrompts = Array.isArray(sourceObj.prompts) ? sourceObj.prompts.filter(isRecord) : [];
  const promptStats = computePresetPromptStats(allPrompts, sourceObj.prompt_order);

  return {
    name: presetName,
    source: presetObj ? "preset-file" : "oai-settings",
    presetRegexAllowed,
    promptCount: allPrompts.length,
    enabledPromptCount: promptStats.enabledPromptCount,
    coreSettings: diagnostics.coreSettings,
    placeholderWarnings: diagnostics.placeholderWarnings.slice(0, 5),
    extensionsSummary: diagnostics.extensionsSummary,
  };
}

function buildConnectionSummary(settings: Record<string, unknown> | null): Record<string, unknown> {
  if (!settings) {
    return { mainApi: null, chatCompletionSource: null, model: null, selectedProfileName: null };
  }
  const mainApi = typeof settings.main_api === "string" ? settings.main_api : null;
  const oai = isRecord(settings.oai_settings) ? settings.oai_settings : {};
  const chatCompletionSource = typeof oai.chat_completion_source === "string" ? oai.chat_completion_source : null;

  const modelKeys = [
    "openai_model",
    "claude_model",
    "openrouter_model",
    "custom_model",
    "google_model",
    "deepseek_model",
    "mistralai_model",
    "groq_model",
    "xai_model",
    "perplexity_model",
    "cohere_model",
  ];
  let model: string | null = null;
  const sourceModelKey = chatCompletionSource ? `${chatCompletionSource}_model` : "";
  if (sourceModelKey && typeof oai[sourceModelKey] === "string" && (oai[sourceModelKey] as string).trim()) {
    model = redactSecrets((oai[sourceModelKey] as string).trim()).slice(0, 120);
  }
  if (!model) {
    for (const k of modelKeys) {
      if (typeof oai[k] === "string" && (oai[k] as string).trim()) {
        model = redactSecrets((oai[k] as string).trim()).slice(0, 120);
        break;
      }
    }
  }

  const ext = isRecord(settings.extension_settings) ? settings.extension_settings : {};
  const cm = isRecord(ext.connectionManager) ? ext.connectionManager : {};
  const selectedId = typeof cm.selectedProfile === "string" ? cm.selectedProfile : "";
  const profiles = Array.isArray(cm.profiles) ? cm.profiles.filter(isRecord) : [];
  const activeProfile = selectedId ? profiles.find((p) => p.id === selectedId) : null;
  const selectedProfileName = activeProfile && typeof activeProfile.name === "string" ? activeProfile.name : null;
  if (!model && activeProfile && typeof activeProfile.model === "string" && activeProfile.model.trim()) {
    model = redactSecrets(activeProfile.model.trim()).slice(0, 120);
  }

  return {
    mainApi,
    chatCompletionSource,
    model,
    selectedProfileName,
  };
}

function buildGlobalTavernHelperScriptsSummary(settings: Record<string, unknown> | null): Record<string, unknown> {
  const ext = settings && isRecord(settings.extension_settings) ? settings.extension_settings : {};
  const rawTh = isRecord(ext.tavern_helper) ? ext.tavern_helper : {};
  const thScript = isRecord(rawTh.script) ? rawTh.script : {};
  const thEnabled = isRecord(thScript.enabled) ? thScript.enabled : {};
  const globalScriptsEnabled = thEnabled.global !== false;
  const scripts = extractGlobalTavernHelperScripts(rawTh);
  return {
    globalScriptsEnabled,
    count: scripts.length,
    enabledCount: scripts.filter((s) => s.enabled).length,
    scripts: scripts.slice(0, 20).map((s) => ({
      id: s.id,
      name: clipClean(s.name, 64),
      enabled: s.enabled,
      buttonEnabled: s.buttonEnabled,
      buttons: s.buttons,
      ...(s.folder ? { folder: clipClean(s.folder, 48) } : {}),
    })),
  };
}

function extractActiveQrSetNames(rawSetList: unknown): string[] {
  if (!Array.isArray(rawSetList)) return [];
  const out: string[] = [];
  for (const item of rawSetList) {
    if (typeof item === "string" && item.trim()) {
      const name = item.trim();
      if (!out.includes(name)) out.push(name);
    } else if (isRecord(item) && typeof item.set === "string" && item.set.trim() && item.isVisible !== false) {
      const name = item.set.trim();
      if (!out.includes(name)) out.push(name);
    }
  }
  return out.slice(0, 20);
}

function buildQuickReplySummary(
  settings: Record<string, unknown> | null,
  canonicalAvatar?: string,
): { globalEnabled: boolean; globalSets: string[]; characterSets: string[] } {
  const ext = settings && isRecord(settings.extension_settings) ? settings.extension_settings : {};
  const qrV2 = isRecord(ext.quickReplyV2) ? ext.quickReplyV2 : null;
  if (!qrV2) {
    const legacy = isRecord(ext.quickReply) ? ext.quickReply : null;
    const legacyEnabled = Boolean(legacy && legacy.quickReplyEnabled);
    const legacySet = legacy && typeof legacy.selectedPreset === "string" && legacy.selectedPreset.trim()
      ? [legacy.selectedPreset.trim()]
      : [];
    return {
      globalEnabled: legacyEnabled,
      globalSets: legacyEnabled ? legacySet : [],
      characterSets: [],
    };
  }
  const globalEnabled = qrV2.isEnabled !== false;
  const cfg = isRecord(qrV2.config) ? qrV2.config : {};
  const globalSets = extractActiveQrSetNames(cfg.setList);

  let characterSets: string[] = [];
  if (canonicalAvatar) {
    const charConfigs = isRecord(qrV2.characterConfigs) ? qrV2.characterConfigs : {};
    const entry = isRecord(charConfigs[canonicalAvatar])
      ? (charConfigs[canonicalAvatar] as Record<string, unknown>)
      : (isRecord(charConfigs[stripPng(canonicalAvatar)])
        ? (charConfigs[stripPng(canonicalAvatar)] as Record<string, unknown>)
        : null);
    if (entry) {
      characterSets = extractActiveQrSetNames(entry.setList);
    }
  }

  return {
    globalEnabled,
    globalSets,
    characterSets,
  };
}

function buildWorldbookSnapshot(
  primaryBook: string,
  bookData: Record<string, unknown> | null,
  worldbookExists: boolean,
  extraBooks: string[],
  globalBooks: string[],
): Record<string, unknown> {
  if (!primaryBook) {
    return {
      primaryBook: "",
      exists: false,
      extraBooks,
      globalBooks,
      spoilerShield: "catalog-only-for-triggered-entries",
      entryCount: 0,
      enabledCount: 0,
      constantCount: 0,
      triggeredCount: 0,
      directory: [],
      constantRulesPreview: [],
      authorGuides: [],
    };
  }

  const records: Array<[string, Record<string, unknown>]> = [];
  if (bookData && Array.isArray(bookData.entries)) {
    bookData.entries.forEach((entry, idx) => {
      if (isRecord(entry)) {
        const key = typeof entry.uid === "number" || typeof entry.uid === "string"
          ? String(entry.uid)
          : String(idx);
        records.push([key, entry]);
      }
    });
  } else if (bookData && isRecord(bookData.entries)) {
    for (const [k, v] of Object.entries(bookData.entries)) {
      if (isRecord(v)) records.push([k, v]);
    }
  }
  records.sort(([a], [b]) => Number(a) - Number(b));

  let enabledCount = 0;
  let constantCount = 0;
  let triggeredCount = 0;
  const directory: Array<Record<string, unknown>> = [];
  const constantRulesPreview: Array<Record<string, unknown>> = [];

  for (const [uidStr, entry] of records) {
    const uid = Number.isFinite(Number(uidStr)) ? Number(uidStr) : (typeof entry.uid === "number" ? entry.uid : directory.length);
    const enabled = entry.disable !== true;
    const isConstant = entry.constant === true;
    const hasSecondaryKeys = Array.isArray(entry.keysecondary)
      && entry.keysecondary.some((k) => typeof k === "string" && k.trim().length > 0);
    const triggerMode: "constant" | "selective" | "keyword" = isConstant
      ? "constant"
      : (entry.selective === true && hasSecondaryKeys ? "selective" : "keyword");
    if (enabled) enabledCount += 1;
    if (isConstant) constantCount += 1;
    else triggeredCount += 1;

    const rawComment = typeof entry.comment === "string" ? entry.comment : "";
    const cleanedTitle = clipClean(redactSecrets(stripHtmlComments(rawComment)), 64);
    const keysRaw = Array.isArray(entry.key) ? entry.key : [];
    const keysPreview = keysRaw
      .filter((k): k is string => typeof k === "string" && k.trim().length > 0)
      .slice(0, 3)
      .map((k) => clipClean(redactSecrets(k.trim()), 20));

    // Strictly catalog metadata only — NEVER include content of triggered entries here!
    directory.push({
      uid,
      title: cleanedTitle,
      triggerMode,
      enabled,
      ...(keysPreview.length > 0 ? { keysPreview } : {}),
    });

    // ONLY enabled constant:true entries may expose a compact base-rule preview (anti-spoiler invariant)
    if (isConstant && enabled && constantRulesPreview.length < 8) {
      const rawContent = typeof entry.content === "string" ? entry.content : "";
      const cleanedContent = extractVisibleText(stripHtmlComments(rawContent), {
        maxChars: 220,
        preserveNewlines: false,
      }).visibleText;
      if (cleanedContent) {
        constantRulesPreview.push({
          uid,
          title: cleanedTitle,
          preview: cleanedContent,
        });
      }
    }
  }

  const authorGuides = extractWorldbookAuthorGuides(records, 6);

  return {
    primaryBook,
    exists: worldbookExists,
    extraBooks,
    globalBooks,
    spoilerShield: "catalog-only-for-triggered-entries",
    entryCount: records.length,
    enabledCount,
    constantCount,
    triggeredCount,
    directory,
    constantRulesPreview,
    authorGuides,
  };
}

function fitSnapshotToBudget(snapshot: Record<string, unknown>, maxChars: number): Record<string, unknown> {
  if (measureJsonChars(snapshot) <= maxChars) return snapshot;

  const cardOpening = isRecord(snapshot.cardOpening) ? snapshot.cardOpening : null;
  const firstGreeting = cardOpening && isRecord(cardOpening.firstGreeting) ? cardOpening.firstGreeting : null;
  const altGreetings = cardOpening && isRecord(cardOpening.alternateGreetings) ? cardOpening.alternateGreetings : null;
  const worldbook = isRecord(snapshot.worldbook) ? snapshot.worldbook : null;
  const components = isRecord(snapshot.components) ? snapshot.components : null;
  const sessionAndPreset = isRecord(snapshot.sessionAndPreset) ? snapshot.sessionAndPreset : null;
  const latestChat = sessionAndPreset && isRecord(sessionAndPreset.latestChat) ? sessionAndPreset.latestChat : null;
  const activePreset = sessionAndPreset && isRecord(sessionAndPreset.activePreset) ? sessionAndPreset.activePreset : null;

  // Pass 1: Compact previews in worldbook, chat, preset, and alternate greetings
  if (worldbook && Array.isArray(worldbook.constantRulesPreview)) {
    worldbook.constantRulesPreview = (worldbook.constantRulesPreview as Array<Record<string, unknown>>).slice(0, 5).map((item) => ({
      ...item,
      preview: typeof item.preview === "string" ? clipClean(item.preview, 120) : "",
    }));
  }
  if (worldbook && Array.isArray(worldbook.authorGuides)) {
    worldbook.authorGuides = (worldbook.authorGuides as Array<Record<string, unknown>>).slice(0, 5).map((item) => ({
      ...item,
      preview: typeof item.preview === "string" ? clipClean(item.preview, 160) : "",
    }));
  }
  if (components && Array.isArray(components.embeddedUiGuides)) {
    components.embeddedUiGuides = (components.embeddedUiGuides as Array<Record<string, unknown>>).slice(0, 4).map((item) => ({
      ...item,
      visibleGuide: typeof item.visibleGuide === "string" ? clipClean(item.visibleGuide, 220) : "",
    }));
  }
  if (components && Array.isArray(components.externalAppDigest)) {
    components.externalAppDigest = (components.externalAppDigest as Array<Record<string, unknown>>).map((d) => ({
      ...d,
      ...(typeof d.visibleText === "string" ? { visibleText: clipClean(d.visibleText, 360) } : {}),
      ...(Array.isArray(d.scriptGuides)
        ? { scriptGuides: (d.scriptGuides as string[]).slice(0, 8).map((s) => clipClean(String(s), 180)) }
        : {}),
    }));
  }
  if (latestChat && Array.isArray(latestChat.recentMessages)) {
    latestChat.recentMessages = (latestChat.recentMessages as Array<Record<string, unknown>>).map((m) => ({
      ...m,
      text: typeof m.text === "string" ? clipClean(m.text, 160) : "",
    }));
  }
  if (activePreset && isRecord(activePreset.extensionsSummary)) {
    const extSum = activePreset.extensionsSummary;
    if (isRecord(extSum.tavernHelperScripts) && Array.isArray(extSum.tavernHelperScripts.scripts)) {
      extSum.tavernHelperScripts.scripts = (extSum.tavernHelperScripts.scripts as Array<Record<string, unknown>>)
        .slice(0, 6)
        .map(({ preview: _p, ...rest }) => rest);
    }
  }
  if (altGreetings && Array.isArray(altGreetings.items)) {
    altGreetings.items = (altGreetings.items as Array<Record<string, unknown>>).map((item) => ({
      ...item,
      visiblePreview: typeof item.visiblePreview === "string" ? clipClean(item.visiblePreview, 72) : "",
    }));
  }
  if (measureJsonChars(snapshot) <= maxChars) return snapshot;

  // Pass 2: Tighten firstGreeting.visibleText and creatorNotes moderately
  for (const [fgCap, notesCap] of [[1600, 1400], [1100, 900]] as const) {
    if (firstGreeting && typeof firstGreeting.visibleText === "string" && firstGreeting.visibleText.length > fgCap) {
      firstGreeting.visibleText = clipClean(firstGreeting.visibleText, fgCap);
      firstGreeting.truncated = true;
    }
    if (cardOpening && typeof cardOpening.creatorNotes === "string" && cardOpening.creatorNotes.length > notesCap) {
      cardOpening.creatorNotes = clipClean(cardOpening.creatorNotes, notesCap);
      cardOpening.creatorNotesTruncated = true;
    }
    if (measureJsonChars(snapshot) <= maxChars) return snapshot;
  }

  // Pass 3: Trim worldbook directory verbosity while preserving all entries as long as possible
  if (worldbook && Array.isArray(worldbook.directory)) {
    worldbook.directory = (worldbook.directory as Array<Record<string, unknown>>).map((item) => {
      const { keysPreview: _kp, ...rest } = item;
      return {
        ...rest,
        title: typeof item.title === "string" ? clipClean(item.title, 36) : "",
      };
    });
    if (measureJsonChars(snapshot) <= maxChars) return snapshot;

    // If still over budget (e.g. 200+ entries), prioritize enabled/constant entries and report omitted count
    const allDir = worldbook.directory as Array<Record<string, unknown>>;
    const prioritized = [...allDir].sort((a, b) => {
      const score = (x: Record<string, unknown>) => (x.triggerMode === "constant" ? 4 : 0) + (x.enabled === true ? 2 : 0);
      return score(b) - score(a);
    });
    let keepCount = prioritized.length;
    while (keepCount > 12 && measureJsonChars(snapshot) > maxChars) {
      keepCount = Math.max(12, Math.floor(keepCount * 0.7));
      worldbook.directory = prioritized.slice(0, keepCount);
      worldbook.omittedDirectoryEntries = allDir.length - keepCount;
    }
  }
  if (measureJsonChars(snapshot) <= maxChars) return snapshot;

  // Pass 4: Hard recursive fold fuse guaranteeing <= maxChars (preserve script button arrays when budget allows)
  const preservedCharButtons = components && Array.isArray(components.tavernHelperScripts)
    ? (components.tavernHelperScripts as Array<Record<string, unknown>>).map((s) => ({
      id: s.id,
      name: s.name,
      enabled: s.enabled,
      buttonEnabled: s.buttonEnabled,
      buttons: Array.isArray(s.buttons) ? s.buttons : [],
    }))
    : null;
  const reservedChars = preservedCharButtons ? measureJsonChars(preservedCharButtons) : 0;
  const canPreserveButtons = Boolean(preservedCharButtons && reservedChars > 0 && reservedChars < Math.floor(maxChars * 0.4));
  const folded = foldBoundedJson(snapshot, {
    maxChars: canPreserveButtons ? Math.max(512, maxChars - reservedChars) : maxChars,
    focusPaths: ["target", "suggestedAction", "suggestedActions", "cardOpening", "components", "worldbook", "sessionAndPreset"],
    alreadySanitized: true,
    previewChars: 80,
  });
  const out = isRecord(folded.value) ? folded.value : snapshot;
  if (canPreserveButtons && preservedCharButtons && isRecord(out.components)) {
    const prevScripts = out.components.tavernHelperScripts;
    out.components.tavernHelperScripts = preservedCharButtons;
    if (measureJsonChars(out) > maxChars) {
      out.components.tavernHelperScripts = prevScripts;
    }
  }
  return out;
}

const SUB_API_VAR_KEY_RE = /(?:api_?url|base_?url|endpoint|api_?key|api_?model|\bmodel\b)/i;

function hasEmptySubApiFields(fields: Record<string, unknown>, depth = 0): boolean {
  if (depth > 3) return false;
  for (const [k, v] of Object.entries(fields)) {
    if (!isRecord(v)) continue;
    if (SUB_API_VAR_KEY_RE.test(k)) {
      if (v.empty === true || v.configured === false) return true;
    }
    if (v.type === "object" && isRecord(v.fields) && hasEmptySubApiFields(v.fields, depth + 1)) {
      return true;
    }
  }
  return false;
}

function buildSuggestedActionsForCard(
  avatar: string,
  runtimeReadiness: {
    regexAllowed?: boolean | null;
    tavernHelperCharacterScriptAllowed?: boolean | null;
    blockingIssues?: Array<{ code: string }>;
  },
  characterVariablesSummary: { keyCount: number; fields: Record<string, unknown> },
): Array<Record<string, unknown>> {
  const actions: Array<Record<string, unknown>> = [];
  const blockingCodes = new Set((runtimeReadiness.blockingIssues || []).map((i) => i.code));
  const needsRuntimeAllow = runtimeReadiness.regexAllowed === false
    || runtimeReadiness.tavernHelperCharacterScriptAllowed === false
    || blockingCodes.has("CHARACTER_REGEX_NOT_ALLOWED")
    || blockingCodes.has("TAVERN_HELPER_SCRIPT_NOT_ALLOWED")
    || blockingCodes.has("REGEX_NOT_ALLOWED");
  if (needsRuntimeAllow) {
    actions.push({
      tool: "st.character.manage",
      action: "enable_card_runtime",
      avatar,
    });
  }
  if (characterVariablesSummary.keyCount > 0 && hasEmptySubApiFields(characterVariablesSummary.fields)) {
    actions.push({
      tool: "st.variables.manage",
      action: "set",
      scope: "character",
      avatar,
      placeholders: ["$NORA_ACTIVE_API_URL", "$NORA_ACTIVE_API_KEY", "$NORA_ACTIVE_API_MODEL"],
    });
  }
  return actions;
}

function fitMultiCardSnapshotToBudget(snapshot: Record<string, unknown>, maxChars: number): Record<string, unknown> {
  if (measureJsonChars(snapshot) <= maxChars) return snapshot;

  const cards = Array.isArray(snapshot.cards) ? (snapshot.cards as Array<Record<string, unknown>>) : [];
  for (const [notesCap, fgCap, altCap, guideCap] of [
    [180, 160, 220, 140],
    [110, 100, 140, 90],
    [64, 64, 90, 0],
  ] as const) {
    for (const card of cards) {
      if (typeof card.creatorNotesPreview === "string" && card.creatorNotesPreview.length > notesCap) {
        card.creatorNotesPreview = clipClean(card.creatorNotesPreview, notesCap);
      }
      if (typeof card.firstGreetingPreview === "string" && card.firstGreetingPreview.length > fgCap) {
        card.firstGreetingPreview = clipClean(card.firstGreetingPreview, fgCap);
      }
      if (typeof card.firstAlternatePreview === "string" && card.firstAlternatePreview.length > altCap) {
        card.firstAlternatePreview = clipClean(card.firstAlternatePreview, altCap);
      }
      if (Array.isArray(card.alternateGreetingsPreview)) {
        card.alternateGreetingsPreview = (card.alternateGreetingsPreview as Array<Record<string, unknown>>)
          .slice(0, guideCap === 0 ? 1 : 2)
          .map((g) => ({
            ...g,
            visiblePreview: typeof g.visiblePreview === "string" ? clipClean(g.visiblePreview, Math.min(80, altCap)) : "",
          }));
      }
      if (Array.isArray(card.embeddedUiGuides)) {
        card.embeddedUiGuides = guideCap === 0
          ? []
          : (card.embeddedUiGuides as Array<Record<string, unknown>>).slice(0, 1).map((g) => ({
            ...g,
            visibleGuide: typeof g.visibleGuide === "string" ? clipClean(g.visibleGuide, guideCap) : "",
          }));
      }
      if (isRecord(card.worldbook) && Array.isArray(card.worldbook.authorGuides)) {
        card.worldbook.authorGuides = guideCap === 0
          ? []
          : (card.worldbook.authorGuides as Array<Record<string, unknown>>).slice(0, 1).map((g) => ({
            ...g,
            preview: typeof g.preview === "string" ? clipClean(g.preview, guideCap) : "",
          }));
      }
    }
    if (measureJsonChars(snapshot) <= maxChars) return snapshot;
  }

  const folded = foldBoundedJson(snapshot, {
    maxChars,
    focusPaths: ["mode", "cards", "sessionAndPreset"],
    alreadySanitized: true,
    previewChars: 64,
  });
  return isRecord(folded.value) ? folded.value : snapshot;
}

async function buildMultiCardPlaySnapshot(
  config: Pick<NoraMcpConfig, "userDataRoot">,
  http: HttpSubset,
  params: {
    requestedAvatars: string[];
    all: boolean;
    characters: Record<string, unknown>[];
    sortedByImport: Record<string, unknown>[];
    recentCandidates: CandidateSummary[];
    settings: Record<string, unknown> | null;
    availableBookNames: Set<string>;
    maxChars: number;
    externalFetchOptions?: ExternalAppFetchOptions;
  },
): Promise<Record<string, unknown>> {
  const uniqueRequested = [...new Set(params.requestedAvatars.map((a) => a.trim()).filter(Boolean))];
  let allTargetQueries: string[];
  if (uniqueRequested.length > 0) {
    allTargetQueries = uniqueRequested;
  } else {
    const ordered: string[] = [];
    const seen = new Set<string>();
    for (const c of params.recentCandidates) {
      if (c.avatar && !seen.has(c.avatar)) {
        seen.add(c.avatar);
        ordered.push(c.avatar);
      }
    }
    for (const ch of params.sortedByImport) {
      const av = typeof ch.avatar === "string" ? ch.avatar.trim() : "";
      if (av && !seen.has(av)) {
        seen.add(av);
        ordered.push(av);
      }
    }
    allTargetQueries = ordered;
  }

  const totalCharacters = uniqueRequested.length > 0 ? allTargetQueries.length : params.characters.length;
  const selectedQueries = allTargetQueries.slice(0, MAX_MULTI_CARD_SNAPSHOT);
  const omittedCount = Math.max(0, totalCharacters - selectedQueries.length);

  const [cardSummaries, activePreset] = await Promise.all([
    runWithConcurrency(selectedQueries, MULTI_CARD_CONCURRENCY, async (query) => {
      const { avatar: canonicalAvatar, card } = await fetchCharacterCard(http, query);
      const cardData = isRecord(card.data) ? card.data : card;
      const cardExts = isRecord(cardData.extensions)
        ? cardData.extensions
        : (isRecord(card.extensions) ? card.extensions : {});
      const characterName = (typeof cardData.name === "string" && cardData.name.trim())
        || (typeof card.name === "string" && card.name.trim())
        || stripPng(canonicalAvatar);

      const primaryBook = typeof cardExts.world === "string" ? cardExts.world.trim() : "";
      const [runtimeReadiness, avatarStatus, rawBookData] = await Promise.all([
        inspectCardRuntimeReadiness(http, canonicalAvatar, card),
        inspectLocalAvatarStatus(config.userDataRoot, canonicalAvatar),
        primaryBook
          ? http.post("/api/worldinfo/get", { name: primaryBook }).catch(() => null)
          : Promise.resolve(null),
      ]);

      const rawRegexScripts = Array.isArray(cardExts.regex_scripts) ? cardExts.regex_scripts.filter(isRecord) : [];
      const helperScripts = extractTavernHelperScripts(cardExts);
      const extraSources: string[] = [
        ...rawRegexScripts.map((r) => (typeof r.replaceString === "string" ? r.replaceString : "")).filter(Boolean),
        ...helperScripts.map((s) => s.content).filter(Boolean),
      ];

      const rawFirstMes = typeof cardData.first_mes === "string" && cardData.first_mes.trim().length > 0
        ? cardData.first_mes
        : (typeof card.first_mes === "string" ? card.first_mes : "");
      const firstRes = extractVisibleText(rawFirstMes, {
        maxChars: 240,
        preserveNewlines: false,
        extraSources,
      });

      const rawCreatorNotes = typeof cardData.creator_notes === "string" && cardData.creator_notes.trim().length > 0
        ? cardData.creator_notes
        : (typeof card.creatorcomment === "string" && card.creatorcomment.trim().length > 0
          ? card.creatorcomment
          : (typeof card.creator_notes === "string" ? card.creator_notes : ""));
      const creatorNotesPreview = clipClean(
        extractVisibleText(rawCreatorNotes, { maxChars: 240, preserveNewlines: false }).visibleText || redactSecrets(rawCreatorNotes.trim()),
        240,
      );

      const rawAlts = Array.isArray(cardData.alternate_greetings)
        ? cardData.alternate_greetings
        : (Array.isArray(card.alternate_greetings) ? card.alternate_greetings : []);
      const nonEmptyAlts = rawAlts
        .map((item, idx) => ({ rawIndex: idx, raw: typeof item === "string" ? item : "" }))
        .filter((entry) => entry.raw.trim().length > 0);

      const coverShellDetected = firstRes.visibleText.trim().length < COVER_SHELL_VISIBLE_THRESHOLD && nonEmptyAlts.length > 0;
      const firstAlternatePreview = coverShellDetected
        ? extractVisibleText(nonEmptyAlts[0].raw, { maxChars: 280, preserveNewlines: false }).visibleText
        : undefined;
      const alternateGreetingsPreview = nonEmptyAlts.slice(0, 3).map((entry, idx) => ({
        page: idx + 1,
        index: entry.rawIndex,
        visiblePreview: extractVisibleText(entry.raw, { maxChars: 96, preserveNewlines: false }).visibleText,
      }));

      const embeddedSignals = extractEmbeddedCardGuideSignals({
        rawFirstMes,
        rawCreatorNotes,
        cardExts,
        rawRegexScripts,
        helperScripts,
      });

      const validBookObj = isRecord(rawBookData) && (isRecord(rawBookData.entries) || Array.isArray(rawBookData.entries))
        ? rawBookData
        : null;
      const wbSnapshot = buildWorldbookSnapshot(
        primaryBook,
        validBookObj,
        Boolean(primaryBook && (params.availableBookNames.has(primaryBook) || validBookObj !== null)),
        [],
        [],
      );
      const authorGuides = Array.isArray(wbSnapshot.authorGuides)
        ? (wbSnapshot.authorGuides as Array<Record<string, unknown>>).slice(0, 2).map((g) => ({
          uid: g.uid,
          title: g.title,
          preview: typeof g.preview === "string" ? clipClean(g.preview, 140) : "",
        }))
        : [];

      const tags = Array.isArray(cardData.tags)
        ? cardData.tags.filter((t): t is string => typeof t === "string").slice(0, 6)
        : (Array.isArray(card.tags) ? card.tags.filter((t): t is string => typeof t === "string").slice(0, 6) : []);

      return {
        avatar: canonicalAvatar,
        name: characterName,
        tags,
        avatarStatus,
        uiKind: firstRes.uiKind as UiKind,
        externalUrls: firstRes.externalUrls.slice(0, 3),
        ...(creatorNotesPreview ? { creatorNotesPreview } : {}),
        firstGreetingPreview: firstRes.visibleText,
        firstGreetingVisibleChars: firstRes.visibleChars,
        ...(coverShellDetected ? { coverShellDetected: true, firstAlternatePreview } : {}),
        alternateGreetingCount: nonEmptyAlts.length,
        ...(alternateGreetingsPreview.length > 0 ? { alternateGreetingsPreview } : {}),
        runtimeReadiness: {
          cardProfile: runtimeReadiness.cardProfile,
          ready: runtimeReadiness.blockingIssues.length === 0,
          regexAllowed: runtimeReadiness.regexAllowed,
          tavernHelperCharacterScriptAllowed: runtimeReadiness.tavernHelperCharacterScriptAllowed,
          blockingIssues: runtimeReadiness.blockingIssues.map((i) => i.code),
        },
        worldbook: {
          primaryBook,
          exists: wbSnapshot.exists,
          entryCount: wbSnapshot.entryCount,
          enabledCount: wbSnapshot.enabledCount,
          ...(authorGuides.length > 0 ? { authorGuides } : {}),
        },
        ...(embeddedSignals.embeddedUiGuides.length > 0
          ? {
            embeddedUiGuides: embeddedSignals.embeddedUiGuides.slice(0, 2).map((g) => ({
              source: g.source,
              name: g.name,
              visibleGuide: clipClean(g.visibleGuide, 160),
            })),
          }
          : {}),
        ...(embeddedSignals.tagProtocols.length > 0 ? { tagProtocols: embeddedSignals.tagProtocols.slice(0, 8) } : {}),
        ...(embeddedSignals.characterVariablesSummary.keyCount > 0
          ? { characterVariablesSummary: embeddedSignals.characterVariablesSummary }
          : {}),
      };
    }),
    readActivePresetSnapshot(config.userDataRoot, params.settings),
  ]);

  const multiSnapshot: Record<string, unknown> = {
    ok: true,
    schema: "st-play-snapshot/v1",
    mode: "multi-card",
    readOnly: true,
    status: cardSummaries.length === 0 ? "no-characters" : "ok",
    totalCharacters,
    returnedCount: cardSummaries.length,
    omittedCount,
    cards: cardSummaries,
    recentCandidates: params.recentCandidates,
    sessionAndPreset: {
      connection: buildConnectionSummary(params.settings),
      activePreset,
      globalTavernHelperScripts: buildGlobalTavernHelperScriptsSummary(params.settings),
      quickReply: buildQuickReplySummary(params.settings),
    },
  };

  return fitMultiCardSnapshotToBudget(multiSnapshot, params.maxChars);
}

/**
 * 1-call 4-layer read-only play & diagnostic snapshot (`st.play.snapshot`).
 * Auto-resolves target character (explicit avatar -> latest active chat -> latest imported card),
 * strips CSS/HTML for clean visible opening text, shields constant:false worldbook spoiler text,
 * and stays strictly <= 12,000 chars in < 150ms.
 */
export async function buildPlaySnapshot(
  config: Pick<NoraMcpConfig, "userDataRoot"> & Partial<Pick<NoraMcpConfig, "runtimeMode" | "stateRoot" | "hermesHome">>,
  http: HttpSubset,
  request: PlaySnapshotRequest = {},
  externalFetchOptions?: ExternalAppFetchOptions,
): Promise<Record<string, unknown>> {
  const maxChars = Math.max(MIN_SNAPSHOT_CHARS, Math.min(MAX_SNAPSHOT_CHARS, Math.floor(request.maxChars ?? DEFAULT_SNAPSHOT_MAX_CHARS)));

  const [rawCharacters, activeChats, settingsEnvelope, rawWorldbookList] = await Promise.all([
    http.post("/api/characters/all", {}).catch(() => []),
    discoverActiveCharacters(config.userDataRoot).catch(() => []),
    http.post("/api/settings/get", {}).catch(() => null),
    http.post("/api/worldinfo/list", {}).catch(() => []),
  ]);

  const characters = Array.isArray(rawCharacters) ? rawCharacters.filter(isRecord) : [];
  let settings: Record<string, unknown> | null = null;
  if (settingsEnvelope !== null) {
    try {
      settings = parseSettingsEnvelope(settingsEnvelope);
    } catch {
      settings = null;
    }
  }

  // Build recentCandidates (active chats first, then newest imported cards)
  const candidateMap = new Map<string, CandidateSummary>();
  for (const chat of activeChats) {
    const matched = matchCharacterEntryForChatFolder(characters, chat.characterFolder);
    if (!matched || typeof matched.avatar !== "string" || !matched.avatar.trim()) continue;
    const av = matched.avatar.trim();
    const data = isRecord(matched.data) ? matched.data : {};
    const exts = isRecord(data.extensions) ? data.extensions : {};
    if (!candidateMap.has(av)) {
      candidateMap.set(av, {
        avatar: av,
        name: (typeof matched.name === "string" && matched.name) || chat.characterName,
        worldbook: typeof exts.world === "string" ? exts.world : "",
        lastActiveAt: chat.lastActiveAt,
        dateAdded: matched.date_added ?? null,
        source: "active-chat",
      });
    }
  }

  const sortedByImport = [...characters].sort((a, b) => {
    const tB = Math.max(numericTimestamp(b.date_added), numericTimestamp(b.date_last_chat));
    const tA = Math.max(numericTimestamp(a.date_added), numericTimestamp(a.date_last_chat));
    return tB - tA;
  });
  for (const char of sortedByImport) {
    const av = typeof char.avatar === "string" ? char.avatar.trim() : "";
    if (!av || candidateMap.has(av)) continue;
    const data = isRecord(char.data) ? char.data : {};
    const exts = isRecord(data.extensions) ? data.extensions : {};
    candidateMap.set(av, {
      avatar: av,
      name: (typeof char.name === "string" && char.name) || (typeof data.name === "string" ? data.name : stripPng(av)),
      worldbook: typeof exts.world === "string" ? exts.world : "",
      lastActiveAt: null,
      dateAdded: char.date_added ?? null,
      source: "imported-card",
    });
  }
  const recentCandidates = [...candidateMap.values()].slice(0, 6);

  const availableBookNames = new Set(
    Array.isArray(rawWorldbookList)
      ? rawWorldbookList
          .filter(isRecord)
          .map((b) => String(b.file_id || b.name || "").trim())
          .filter(Boolean)
      : [],
  );

  // Multi-card batch overview mode (all: true or avatars: string[])
  const requestedAvatars = Array.isArray(request.avatars)
    ? request.avatars.map((a) => String(a || "").trim()).filter(Boolean)
    : [];
  if (request.all === true || requestedAvatars.length > 0) {
    return buildMultiCardPlaySnapshot(config, http, {
      requestedAvatars,
      all: request.all === true,
      characters,
      sortedByImport,
      recentCandidates,
      settings,
      availableBookNames,
      maxChars,
      externalFetchOptions,
    });
  }

  // Target character resolution: explicit avatar -> latest active chat -> latest imported card
  let resolvedBy: "explicit-avatar" | "latest-active-chat" | "latest-imported-card" = "explicit-avatar";
  let targetQuery = typeof request.avatar === "string" ? request.avatar.trim() : "";
  if (!targetQuery) {
    for (const chat of activeChats) {
      const matched = matchCharacterEntryForChatFolder(characters, chat.characterFolder);
      if (matched && typeof matched.avatar === "string" && matched.avatar.trim()) {
        targetQuery = matched.avatar.trim();
        resolvedBy = "latest-active-chat";
        break;
      }
    }
    if (!targetQuery && sortedByImport.length > 0 && typeof sortedByImport[0].avatar === "string") {
      targetQuery = sortedByImport[0].avatar.trim();
      resolvedBy = "latest-imported-card";
    }
  }

  if (!targetQuery) {
    return {
      ok: true,
      schema: "st-play-snapshot/v1",
      readOnly: true,
      status: "no-characters",
      target: null,
      recentCandidates: [],
      sessionAndPreset: {
        latestChat: { status: "no-chats", chatFile: null, totalMessages: 0, chatMetadata: {}, recentMessages: [] },
        connection: buildConnectionSummary(settings),
        activePreset: await readActivePresetSnapshot(config.userDataRoot, settings),
        globalTavernHelperScripts: buildGlobalTavernHelperScriptsSummary(settings),
        quickReply: buildQuickReplySummary(settings),
      },
    };
  }

  const { avatar: canonicalAvatar, card } = await fetchCharacterCard(http, targetQuery);
  const cardData = isRecord(card.data) ? card.data : card;
  const cardExts = isRecord(cardData.extensions)
    ? cardData.extensions
    : (isRecord(card.extensions) ? card.extensions : {});
  const characterName = (typeof cardData.name === "string" && cardData.name.trim())
    || (typeof card.name === "string" && card.name.trim())
    || stripPng(canonicalAvatar);

  const primaryBook = typeof cardExts.world === "string" ? cardExts.world.trim() : "";

  const worldInfoSettings = settings && isRecord(settings.world_info) ? settings.world_info : {};
  const globalBooks = asStringArray(worldInfoSettings.globalSelect);
  const charLoreArr = Array.isArray(worldInfoSettings.charLore) ? worldInfoSettings.charLore.filter(isRecord) : [];
  const charLoreEntry = charLoreArr.find((item) => item.name === canonicalAvatar || item.name === stripPng(canonicalAvatar));
  const extraBooks = charLoreEntry ? asStringArray(charLoreEntry.extraBooks) : [];

  const [runtimeReadiness, avatarStatus, rawBookData, latestChat, activePreset] = await Promise.all([
    inspectCardRuntimeReadiness(http, canonicalAvatar, card),
    inspectLocalAvatarStatus(config.userDataRoot, canonicalAvatar),
    primaryBook
      ? http.post("/api/worldinfo/get", { name: primaryBook }).catch(() => null)
      : Promise.resolve(null),
    readLatestTwoChatMessages(config.userDataRoot, canonicalAvatar, characterName, activeChats, request.chatFile),
    readActivePresetSnapshot(config.userDataRoot, settings),
  ]);

  // 1. Card Opening layer
  const rawRegexScripts = Array.isArray(cardExts.regex_scripts) ? cardExts.regex_scripts.filter(isRecord) : [];
  const helperScripts = extractTavernHelperScripts(cardExts);
  const extraSources: string[] = [
    ...rawRegexScripts.map((r) => (typeof r.replaceString === "string" ? r.replaceString : "")).filter(Boolean),
    ...helperScripts.map((s) => s.content).filter(Boolean),
  ];

  const rawFirstMes = typeof cardData.first_mes === "string" && cardData.first_mes.trim().length > 0
    ? cardData.first_mes
    : (typeof card.first_mes === "string" ? card.first_mes : "");
  const firstRes = extractVisibleText(rawFirstMes, {
    maxChars: 2400,
    preserveNewlines: true,
    extraSources,
  });

  const rawCreatorNotes = typeof cardData.creator_notes === "string" && cardData.creator_notes.trim().length > 0
    ? cardData.creator_notes
    : (typeof card.creatorcomment === "string" && card.creatorcomment.trim().length > 0
      ? card.creatorcomment
      : (typeof card.creator_notes === "string" ? card.creator_notes : ""));
  const cleanNotes = redactSecrets(rawCreatorNotes.trim());
  const notesTruncated = cleanNotes.length > 2000;
  const creatorNotes = notesTruncated ? clipClean(cleanNotes, 2000) : cleanNotes;

  const rawAlts = Array.isArray(cardData.alternate_greetings)
    ? cardData.alternate_greetings
    : (Array.isArray(card.alternate_greetings) ? card.alternate_greetings : []);
  const nonEmptyAlts = rawAlts
    .map((item, idx) => ({ rawIndex: idx, raw: typeof item === "string" ? item : "" }))
    .filter((entry) => entry.raw.trim().length > 0);
  const coverShellDetected = firstRes.visibleText.trim().length < COVER_SHELL_VISIBLE_THRESHOLD && nonEmptyAlts.length > 0;
  const firstAlternatePreview = coverShellDetected
    ? extractVisibleText(nonEmptyAlts[0].raw, { maxChars: 600, preserveNewlines: true }).visibleText
    : undefined;
  const altItems = nonEmptyAlts.slice(0, MAX_ALTERNATE_GREETINGS).map((entry, idx) => {
    const previewCap = coverShellDetected && idx < 2 ? 300 : 120;
    const vis = extractVisibleText(entry.raw, { maxChars: previewCap, preserveNewlines: false });
    return {
      page: idx + 1,
      index: entry.rawIndex,
      visiblePreview: vis.visibleText,
      rawChars: entry.raw.length,
    };
  });

  const tags = Array.isArray(cardData.tags)
    ? cardData.tags.filter((t): t is string => typeof t === "string").slice(0, 12)
    : (Array.isArray(card.tags) ? card.tags.filter((t): t is string => typeof t === "string").slice(0, 12) : []);

  const cardOpening: Record<string, unknown> = {
    avatar: canonicalAvatar,
    name: characterName,
    creator: typeof cardData.creator === "string" ? cardData.creator : (typeof card.creator === "string" ? card.creator : ""),
    characterVersion: typeof cardData.character_version === "string" ? cardData.character_version : "",
    tags,
    avatarStatus,
    creatorNotes,
    creatorNotesChars: cleanNotes.length,
    creatorNotesTruncated: notesTruncated,
    firstGreeting: {
      uiKind: firstRes.uiKind as UiKind,
      externalUrls: firstRes.externalUrls,
      visibleText: firstRes.visibleText,
      rawChars: rawFirstMes.length,
      visibleChars: firstRes.visibleChars,
      truncated: firstRes.truncated,
      ...(coverShellDetected ? { coverShellDetected: true, firstAlternatePreview } : {}),
    },
    alternateGreetings: {
      count: nonEmptyAlts.length,
      omittedCount: Math.max(0, nonEmptyAlts.length - altItems.length),
      items: altItems,
    },
  };

  // 2. Components layer (5-carrier embedded UI guides, tag protocols, variables summary, SSRF-safe external app digest)
  const embeddedSignals = extractEmbeddedCardGuideSignals({
    rawFirstMes,
    rawCreatorNotes,
    cardExts,
    rawRegexScripts,
    helperScripts,
  });
  const externalAppDigest = await extractExternalAppDigests(firstRes.externalUrls, externalFetchOptions);
  const mergedTagProtocols = [...embeddedSignals.tagProtocols];
  const tagSeen = new Set(mergedTagProtocols);
  for (const app of externalAppDigest) {
    for (const tag of app.tagProtocols || []) {
      if (!tagSeen.has(tag) && mergedTagProtocols.length < 20) {
        tagSeen.add(tag);
        mergedTagProtocols.push(tag);
      }
    }
  }

  const components: Record<string, unknown> = {
    runtimeReadiness,
    externalUrls: firstRes.externalUrls,
    regexScripts: rawRegexScripts.slice(0, 20).map((r, idx) => ({
      id: typeof r.id === "string" && r.id.trim() ? r.id.trim() : `regex-${idx}`,
      scriptName: clipClean(String(r.scriptName ?? ""), 64),
      enabled: r.disabled !== true,
      placement: Array.isArray(r.placement) ? r.placement : [],
      isHeavyFrontendHtml: isHeavyFrontendRegexScript(r),
      replaceStringChars: typeof r.replaceString === "string" ? r.replaceString.length : 0,
    })),
    tavernHelperScripts: helperScripts.slice(0, 20).map((s) => ({
      id: s.id,
      name: clipClean(s.name, 64),
      enabled: s.enabled,
      buttonEnabled: s.buttonEnabled,
      buttons: s.buttons,
      contentChars: s.contentChars,
      ...(s.folder ? { folder: clipClean(s.folder, 48) } : {}),
    })),
    embeddedUiGuides: embeddedSignals.embeddedUiGuides,
    tagProtocols: mergedTagProtocols,
    persistenceSignals: embeddedSignals.persistenceSignals,
    characterVariablesSummary: embeddedSignals.characterVariablesSummary,
    ...(externalAppDigest.length > 0 ? { externalAppDigest } : {}),
  };

  // 3. Worldbook anti-spoiler layer
  const validBookObj = isRecord(rawBookData) && (isRecord(rawBookData.entries) || Array.isArray(rawBookData.entries))
    ? rawBookData
    : null;
  const worldbookExists = Boolean(primaryBook && (availableBookNames.has(primaryBook) || validBookObj !== null));
  const worldbook = buildWorldbookSnapshot(primaryBook, validBookObj, worldbookExists, extraBooks, globalBooks);

  // 4. Current session, connection & preset layer
  const latestChatFile = typeof latestChat.chatFile === "string" ? latestChat.chatFile : null;
  const ledgerSummary = await buildLedgerSummaryForPlaySnapshot(config, settings, canonicalAvatar, latestChatFile, card);

  const sessionAndPreset: Record<string, unknown> = {
    latestChat,
    connection: buildConnectionSummary(settings),
    activePreset,
    globalTavernHelperScripts: buildGlobalTavernHelperScriptsSummary(settings),
    quickReply: buildQuickReplySummary(settings, canonicalAvatar),
  };

  const suggestedActions = buildSuggestedActionsForCard(
    canonicalAvatar,
    runtimeReadiness,
    embeddedSignals.characterVariablesSummary,
  );

  const snapshot: Record<string, unknown> = {
    ok: true,
    schema: "st-play-snapshot/v1",
    readOnly: true,
    target: {
      avatar: canonicalAvatar,
      name: characterName,
      resolvedBy,
    },
    ...(suggestedActions.length > 0 ? { suggestedAction: suggestedActions[0], suggestedActions } : {}),
    ledgerSummary,
    recentCandidates,
    cardOpening,
    components,
    worldbook,
    sessionAndPreset,
  };

  return fitSnapshotToBudget(snapshot, maxChars);
}
