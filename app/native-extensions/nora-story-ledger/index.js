/**
 * Nora Story Ledger v3 — official SillyTavern 1.20.1 third-party baseline extension.
 *
 * - loading_order: 50 (runs before Advanced Preset 100; naturally isolated from MVU generateRaw).
 * - In-memory Ghost Window trimming only; never modifies chat.jsonl or message is_system flags.
 * - 300ms hard timeout on POST /__nora_edge/ledger/context with graceful pass-through on failure.
 * - Zero floating balls over #chat .mes_text; provides Extensions collapsible TOC panel + Wand shortcut.
 */

export const PROMPT_KEY = "nora_story_ledger";
export const DEFAULT_TIMEOUT_MS = 300;
export const MAX_DIGEST_FLOORS = 600;

export const EXTENSION_PROMPT_TYPES = Object.freeze({
  NONE: -1,
  IN_PROMPT: 0,
  IN_CHAT: 1,
  BEFORE_PROMPT: 2,
});

export const EXTENSION_PROMPT_ROLES = Object.freeze({
  SYSTEM: 0,
  USER: 1,
  ASSISTANT: 2,
});

const LEDGER_BASE = "/__nora_edge/ledger";
const LEDGER_HEADERS = Object.freeze({
  "Content-Type": "application/json",
  "X-Nora-Ledger": "1",
});

function defaultGetContext() {
  try {
    return globalThis.SillyTavern?.getContext?.() || null;
  } catch {
    return null;
  }
}

export function clearLedgerExtensionPrompt(ctx) {
  if (!ctx || typeof ctx.setExtensionPrompt !== "function") return;
  const inChat = ctx.extension_prompt_types?.IN_CHAT ?? EXTENSION_PROMPT_TYPES.IN_CHAT;
  const sysRole = ctx.extension_prompt_roles?.SYSTEM ?? EXTENSION_PROMPT_ROLES.SYSTEM;
  try {
    ctx.setExtensionPrompt(PROMPT_KEY, "", inChat, 0, false, sysRole);
  } catch {
    // never break generation on prompt clear
  }
}

export function resolveActiveChatTarget(ctx) {
  if (!ctx || ctx.groupId) return null;
  const chars = Array.isArray(ctx.characters) ? ctx.characters : [];
  const rawIdx = ctx.characterId;
  const charObj = rawIdx !== undefined && rawIdx !== null ? chars[rawIdx] : null;
  const characterId = (typeof charObj?.avatar === "string" && charObj.avatar.trim())
    || (typeof charObj?.name === "string" && charObj.name.trim())
    || "";
  const rawChatId = typeof ctx.getCurrentChatId === "function"
    ? ctx.getCurrentChatId()
    : (typeof ctx.chatId === "string" ? ctx.chatId : "");
  const chatId = typeof rawChatId === "string" ? rawChatId.trim().replace(/\.jsonl$/i, "") : "";
  if (!characterId || !chatId) return null;
  return {
    characterId,
    characterName: (typeof charObj?.name === "string" && charObj.name.trim()) || characterId.replace(/\.png$/i, ""),
    chatId,
    rawChat: Array.isArray(ctx.chat) ? ctx.chat : null,
  };
}

function isToolMessage(msg) {
  if (!msg || typeof msg !== "object") return false;
  if (msg.role === "tool" || msg.extra?.type === "tool") return true;
  if (typeof msg.tool_call_id === "string" && msg.tool_call_id.length > 0) return true;
  if (typeof msg.extra?.tool_call_id === "string" && msg.extra.tool_call_id.length > 0) return true;
  return false;
}

function extractToolCallIds(msg) {
  const ids = [];
  const lists = [msg?.tool_calls, msg?.extra?.tool_calls, msg?.extra?.tool_invocations];
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const tc of list) {
      if (tc && typeof tc === "object" && typeof tc.id === "string" && tc.id) {
        ids.push(tc.id);
      }
    }
  }
  return ids;
}

function hasToolCalls(msg) {
  if (!msg || typeof msg !== "object") return false;
  if (Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0) return true;
  if (Array.isArray(msg.extra?.tool_calls) && msg.extra.tool_calls.length > 0) return true;
  if (Array.isArray(msg.extra?.tool_invocations) && msg.extra.tool_invocations.length > 0) return true;
  return false;
}

function mapCoreChatToOriginalFloors(coreChat, rawChat) {
  if (!Array.isArray(rawChat) || rawChat.length === 0) {
    return coreChat.map((_, idx) => idx);
  }
  const indices = new Array(coreChat.length);
  let cursor = 0;
  for (let i = 0; i < coreChat.length; i += 1) {
    const item = coreChat[i];
    let found = -1;
    for (let k = cursor; k < rawChat.length; k += 1) {
      const orig = rawChat[k];
      if (!orig || typeof orig !== "object") continue;
      if (Boolean(orig.is_user) !== Boolean(item?.is_user)) continue;
      if (String(orig.name ?? "") !== String(item?.name ?? "")) continue;
      if (item?.send_date !== undefined && orig.send_date !== undefined && String(orig.send_date) !== String(item.send_date)) {
        continue;
      }
      found = k;
      break;
    }
    if (found >= 0) {
      indices[i] = found;
      cursor = found + 1;
    } else {
      indices[i] = Math.min(i, rawChat.length - 1);
    }
  }
  return indices;
}

function wouldSplitToolCallPair(coreChat, startRemovableIdx, cutIdx) {
  if (cutIdx <= startRemovableIdx || cutIdx >= coreChat.length) return false;
  if (isToolMessage(coreChat[cutIdx])) return true;
  if (hasToolCalls(coreChat[cutIdx - 1])) {
    // Look ahead to see if a tool response follows before the next assistant/user content
    for (let k = cutIdx; k < coreChat.length; k += 1) {
      if (isToolMessage(coreChat[k])) return true;
      if (!coreChat[k]?.is_system) break;
    }
  }
  // Check explicit tool_call_id links crossing the cut boundary
  const droppedCallIds = new Set();
  for (let i = startRemovableIdx; i < cutIdx; i += 1) {
    for (const id of extractToolCallIds(coreChat[i])) {
      droppedCallIds.add(id);
    }
  }
  if (droppedCallIds.size > 0) {
    for (let k = cutIdx; k < coreChat.length; k += 1) {
      const tid = coreChat[k]?.tool_call_id || coreChat[k]?.extra?.tool_call_id;
      if (typeof tid === "string" && droppedCallIds.has(tid)) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Trims in-memory `coreChat` in-place along complete `user` turn boundaries while:
 * 1. Keeping floor 0 intact;
 * 2. Keeping at least `keepRecentTurns` complete user turns at the tail;
 * 3. Never dropping any message beyond `coveredEndFloor`;
 * 4. Never splitting `assistant(tool_calls) -> tool` message pairs;
 * 5. Never mutating remaining elements' `send_date/is_user/name` (preserves Advanced Preset `realIndex`).
 */
export function trimCoreChatGhostWindow(coreChat, rawChat, coveredEndFloor, keepRecentTurns) {
  const safeCovered = Number(coveredEndFloor);
  const safeKeep = Math.max(1, Number(keepRecentTurns) || 10);
  if (!Array.isArray(coreChat) || coreChat.length <= 2 || !Number.isInteger(safeCovered) || safeCovered <= 0) {
    return { trimmed: false, removedCount: 0, keptTailCoreCount: 0 };
  }

  const origIndices = mapCoreChatToOriginalFloors(coreChat, rawChat);
  const startRemovableIdx = origIndices[0] === 0 ? 1 : 0;

  const userTurnStarts = [];
  for (let i = startRemovableIdx; i < coreChat.length; i += 1) {
    const msg = coreChat[i];
    if (msg && typeof msg === "object" && msg.is_user === true && !msg.is_system && !isToolMessage(msg)) {
      userTurnStarts.push(i);
    }
  }

  if (userTurnStarts.length <= safeKeep) {
    return { trimmed: false, removedCount: 0, keptTailCoreCount: 0 };
  }

  const maxCutStartIdx = userTurnStarts[userTurnStarts.length - safeKeep];
  let chosenCutIdx = -1;

  for (let u = userTurnStarts.length - 1; u >= 0; u -= 1) {
    const cand = userTurnStarts[u];
    if (cand <= startRemovableIdx || cand > maxCutStartIdx) continue;

    let allCovered = true;
    for (let j = startRemovableIdx; j < cand; j += 1) {
      if (origIndices[j] > safeCovered) {
        allCovered = false;
        break;
      }
    }
    if (!allCovered) continue;
    if (wouldSplitToolCallPair(coreChat, startRemovableIdx, cand)) continue;

    chosenCutIdx = cand;
    break;
  }

  if (chosenCutIdx <= startRemovableIdx) {
    return { trimmed: false, removedCount: 0, keptTailCoreCount: 0 };
  }

  const removedCount = chosenCutIdx - startRemovableIdx;
  coreChat.splice(startRemovableIdx, removedCount);
  const keptTailCoreCount = coreChat.length - startRemovableIdx;
  return { trimmed: true, removedCount, keptTailCoreCount };
}

async function computeBrowserFloorDigests(rawChat) {
  if (!Array.isArray(rawChat) || rawChat.length === 0 || rawChat.length > MAX_DIGEST_FLOORS) {
    return null;
  }
  const subtle = globalThis.crypto?.subtle;
  if (!subtle || typeof subtle.digest !== "function" || typeof TextEncoder === "undefined") {
    return null;
  }
  const encoder = new TextEncoder();
  const digests = new Array(rawChat.length);
  for (let i = 0; i < rawChat.length; i += 1) {
    const floor = rawChat[i];
    const canonical = JSON.stringify({
      is_user: Boolean(floor?.is_user),
      is_system: Boolean(floor?.is_system),
      name: typeof floor?.name === "string" ? floor.name : "",
      mes: typeof floor?.mes === "string" ? floor.mes : "",
    });
    const hashBuf = await subtle.digest("SHA-256", encoder.encode(canonical));
    const bytes = new Uint8Array(hashBuf);
    let hex = "";
    for (let b = 0; b < bytes.length; b += 1) {
      hex += bytes[b].toString(16).padStart(2, "0");
    }
    digests[i] = hex;
  }
  return digests;
}

async function fetchJsonWithTimeout(fetchImpl, url, options, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("Ledger request timeout")), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      ...options,
      signal: controller.signal,
    });
    if (!res || !res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Factory for ST `generate_interceptor` (`noraStoryLedgerInterceptor`).
 * Never throws, never aborts foreground generation, and clears prompt on any miss/timeout.
 */
export function createLedgerInterceptor({
  getContext = defaultGetContext,
  fetchImpl = (...args) => globalThis.fetch(...args),
  timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  return async function noraStoryLedgerInterceptor(coreChat, _contextSize, _abort, type, dryRun = false) {
    const ctx = getContext();
    if (dryRun === true) {
      return;
    }
    if (type === "quiet") {
      clearLedgerExtensionPrompt(ctx);
      return;
    }
    if (!Array.isArray(coreChat) || coreChat.length === 0) {
      clearLedgerExtensionPrompt(ctx);
      return;
    }

    const target = resolveActiveChatTarget(ctx);
    if (!target) {
      clearLedgerExtensionPrompt(ctx);
      return;
    }

    let floorDigests = null;
    try {
      floorDigests = await computeBrowserFloorDigests(target.rawChat);
    } catch {
      floorDigests = null;
    }

    const payload = {
      characterId: target.characterId,
      chatId: target.chatId,
      ...(floorDigests ? { floorDigests } : {}),
    };

    const data = await fetchJsonWithTimeout(
      fetchImpl,
      `${LEDGER_BASE}/context`,
      {
        method: "POST",
        headers: LEDGER_HEADERS,
        credentials: "same-origin",
        cache: "no-store",
        body: JSON.stringify(payload),
      },
      timeoutMs,
    );

    if (!data || data.ok !== true || data.apply !== true || typeof data.promptBlock !== "string" || !data.promptBlock.trim()) {
      clearLedgerExtensionPrompt(ctx);
      return;
    }

    const trimRes = trimCoreChatGhostWindow(
      coreChat,
      target.rawChat,
      data.coveredEndFloor,
      data.keepRecentTurns,
    );

    if (!trimRes.trimmed || trimRes.keptTailCoreCount <= 0) {
      clearLedgerExtensionPrompt(ctx);
      return;
    }

    const inChat = ctx?.extension_prompt_types?.IN_CHAT ?? EXTENSION_PROMPT_TYPES.IN_CHAT;
    const sysRole = ctx?.extension_prompt_roles?.SYSTEM ?? EXTENSION_PROMPT_ROLES.SYSTEM;
    if (typeof ctx?.setExtensionPrompt === "function") {
      ctx.setExtensionPrompt(PROMPT_KEY, data.promptBlock, inChat, trimRes.keptTailCoreCount, false, sysRole);
    }
  };
}

export function registerLedgerEvents({
  getContext = defaultGetContext,
  fetchImpl = (...args) => globalThis.fetch(...args),
  onRefresh = null,
} = {}) {
  const ctx = getContext();
  const eventSource = ctx?.eventSource;
  const eventTypes = ctx?.event_types;
  if (!eventSource || typeof eventSource.on !== "function" || !eventTypes) {
    return false;
  }

  const fireNotify = () => {
    const liveCtx = getContext();
    const target = resolveActiveChatTarget(liveCtx);
    if (!target) return;
    void Promise.resolve(
      fetchImpl(`${LEDGER_BASE}/notify`, {
        method: "POST",
        headers: LEDGER_HEADERS,
        credentials: "same-origin",
        cache: "no-store",
        body: JSON.stringify({ characterId: target.characterId, chatId: target.chatId }),
      }),
    ).catch(() => {});
    if (typeof onRefresh === "function") {
      onRefresh();
    }
  };

  if (eventTypes.CHAT_CHANGED) {
    eventSource.on(eventTypes.CHAT_CHANGED, () => {
      clearLedgerExtensionPrompt(getContext());
      if (typeof onRefresh === "function") {
        onRefresh();
      }
    });
  }

  for (const clearKey of [
    "CHAT_COMPLETION_SETTINGS_READY",
    "TEXT_COMPLETION_SETTINGS_READY",
    "GENERATION_STOPPED",
  ]) {
    const ev = eventTypes[clearKey];
    if (ev) {
      eventSource.on(ev, () => {
        clearLedgerExtensionPrompt(getContext());
      });
    }
  }

  for (const key of ["GENERATION_ENDED", "MESSAGE_RECEIVED", "MESSAGE_EDITED", "MESSAGE_DELETED", "MESSAGE_SWIPED"]) {
    const ev = eventTypes[key];
    if (ev) {
      eventSource.on(ev, fireNotify);
    }
  }
  return true;
}

export function buildLedgerWarningMessages(data) {
  const warnings = [];
  if (data?.nativeSummarizeConflict) {
    warnings.push(
      data.nativeSummarizeConflictDetail || "检测到内置「总结」同时开启，建议只保留一套以免重复消耗。",
    );
  }
  const cs = data?.chatState && typeof data.chatState === "object" ? data.chatState : null;
  const meta = cs?.modelMeta && typeof cs.modelMeta === "object" ? cs.modelMeta : null;
  const moderationPaused = Boolean(cs?.moderationPaused ?? meta?.moderationPaused);
  const pauseReason = cs?.pauseReason ?? meta?.pauseReason ?? null;
  const skippedModerationCount = Number(cs?.skippedModerationCount ?? meta?.skippedModerationCount ?? 0) || 0;

  if (moderationPaused && pauseReason === "auth_or_quota") {
    warnings.push("后台整理模型的 API 密钥或额度异常，已自动暂停整理。请检查密钥与额度，或在下方切换可用模型后点击「重新整理当前聊天」。");
  } else if (moderationPaused) {
    warnings.push("连续多章触发当前模型的题材安全限制，后台整理已自动暂停。建议在下方切换更宽松的独立副模型后，点击「重新整理当前聊天」补全。");
  } else if (skippedModerationCount > 0) {
    warnings.push(`有 ${skippedModerationCount} 章因当前整理模型的安全限制略过详细摘要（不影响后续正常整理），可在下方切换副模型后点击「重新整理当前聊天」补全。`);
  }
  return warnings;
}

export const noraStoryLedgerInterceptor = createLedgerInterceptor();
globalThis.noraStoryLedgerInterceptor = noraStoryLedgerInterceptor;

// ---------------------------------------------------------------------------
// Browser UI: Top-bar Extensions collapsible TOC panel + Magic Wand shortcut
// ---------------------------------------------------------------------------
function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function clearNode(node) {
  while (node && node.firstChild) node.removeChild(node.firstChild);
}

function mountBrowserUi() {
  if (typeof document === "undefined" || typeof window === "undefined") return;
  if (document.getElementById("nora-story-ledger-settings")) return;

  const container = document.getElementById("extensions_settings2") || document.getElementById("extensions_settings");
  if (!container) return;

  const root = el("div", "inline-drawer");
  root.id = "nora-story-ledger-settings";

  const header = el("div", "inline-drawer-toggle inline-drawer-header");
  const title = el("b", "", "诺拉剧情账本");
  const icon = el("div", "inline-drawer-icon fa-solid fa-circle-chevron-down down");
  header.append(title, icon);

  const body = el("div", "inline-drawer-content");

  // 1. Toggles & status
  const toggleRow = el("div", "nora-ledger-row");
  const globalLabel = el("label", "nora-ledger-toggle");
  const globalCheck = el("input");
  globalCheck.type = "checkbox";
  globalCheck.id = "nora-ledger-global-enabled";
  globalLabel.append(globalCheck, document.createTextNode("全局开启"));

  const cardLabel = el("label", "nora-ledger-toggle");
  const cardCheck = el("input");
  cardCheck.type = "checkbox";
  cardCheck.id = "nora-ledger-card-enabled";
  cardLabel.append(cardCheck, document.createTextNode("对当前这张卡生效"));
  toggleRow.append(globalLabel, cardLabel);

  const statusBox = el("div", "nora-ledger-status", "正在读取账本状态…");
  const warnBox = el("div", "nora-ledger-warn nora-ledger-hidden");

  // 2. Model routing selector
  const modelSection = el("div", "nora-ledger-section");
  modelSection.append(el("div", "nora-ledger-section-title", "后台整理模型"));

  const modeField = el("div", "nora-ledger-field");
  const modeSelect = el("select", "text_pole");
  modeSelect.id = "nora-ledger-model-mode";
  for (const [val, label] of [
    ["follow_main", "跟随当前酒馆主模型（推荐免配置）"],
    ["profile", "使用已存连接配置档"],
    ["custom", "自定义独立副模型"],
  ]) {
    const opt = el("option", "", label);
    opt.value = val;
    modeSelect.append(opt);
  }
  modeField.append(modeSelect);

  const profileWrap = el("div", "nora-ledger-field nora-ledger-hidden");
  const profileSelect = el("select", "text_pole");
  profileSelect.id = "nora-ledger-profile-select";
  profileWrap.append(el("span", "", "连接配置档"), profileSelect);

  const customWrap = el("div", "nora-ledger-hidden");
  const urlInput = el("input", "text_pole");
  urlInput.type = "text";
  urlInput.placeholder = "https://api.example.com/v1";
  const urlField = el("div", "nora-ledger-field");
  urlField.append(el("span", "", "接口地址 (URL)"), urlInput);

  const modelInput = el("input", "text_pole");
  modelInput.type = "text";
  modelInput.placeholder = "模型名，如 gemini-2.5-flash";
  const modelInputField = el("div", "nora-ledger-field");
  modelInputField.append(el("span", "", "模型名称"), modelInput);

  const keyInput = el("input", "text_pole");
  keyInput.type = "password";
  keyInput.autocomplete = "off";
  keyInput.placeholder = "留空保持已存密钥（不会明文回显）";
  const keyField = el("div", "nora-ledger-field");
  keyField.append(el("span", "", "API Key"), keyInput);

  customWrap.append(urlField, modelInputField, keyField);

  const saveModelBtn = el("button", "menu_button", "保存模型设置");
  saveModelBtn.type = "button";

  const rebuildBtn = el("button", "menu_button", "重新整理当前聊天");
  rebuildBtn.type = "button";

  const actionRow = el("div", "nora-ledger-actions");
  actionRow.append(saveModelBtn, rebuildBtn);

  modelSection.append(modeField, profileWrap, customWrap, actionRow);

  // 3. Story TOC (Current scene, open threads, facts, collapsible chapters)
  const tocSection = el("div", "nora-ledger-section");
  const sceneTitle = el("div", "nora-ledger-section-title", "当前场景");
  const sceneText = el("div", "nora-ledger-scene nora-ledger-empty", "尚未生成剧情账本");

  const threadsTitle = el("div", "nora-ledger-section-title", "未解伏笔");
  const threadsList = el("ul", "nora-ledger-list");

  const factsTitle = el("div", "nora-ledger-section-title", "既定事实");
  const factsList = el("ul", "nora-ledger-list");

  const chaptersDetails = el("details", "nora-ledger-details");
  const chaptersSummary = el("summary", "", "分章回顾（0 章）");
  const chaptersBody = el("div");
  chaptersDetails.append(chaptersSummary, chaptersBody);

  tocSection.append(sceneTitle, sceneText, threadsTitle, threadsList, factsTitle, factsList, chaptersDetails);

  body.append(toggleRow, statusBox, warnBox, tocSection, modelSection);
  root.append(header, body);
  container.append(root);

  function syncModeVisibility() {
    const mode = modeSelect.value;
    profileWrap.classList.toggle("nora-ledger-hidden", mode !== "profile");
    customWrap.classList.toggle("nora-ledger-hidden", mode !== "custom");
  }
  modeSelect.addEventListener("change", syncModeVisibility);

  function populateProfiles(selectedId, selectedName) {
    clearNode(profileSelect);
    const ctx = defaultGetContext();
    const profiles = Array.isArray(ctx?.extensionSettings?.connectionManager?.profiles)
      ? ctx.extensionSettings.connectionManager.profiles
      : [];
    if (profiles.length === 0) {
      const emptyOpt = el("option", "", "（暂无已存连接配置档）");
      emptyOpt.value = "";
      profileSelect.append(emptyOpt);
      return;
    }
    for (const p of profiles) {
      if (!p || typeof p !== "object") continue;
      const opt = el("option", "", String(p.name || p.id || "未命名配置档"));
      opt.value = String(p.id || "");
      opt.dataset.profileName = String(p.name || "");
      if ((selectedId && opt.value === selectedId) || (!selectedId && selectedName && p.name === selectedName)) {
        opt.selected = true;
      }
      profileSelect.append(opt);
    }
  }

  let currentConfig = null;

  async function refreshPanel() {
    const ctx = defaultGetContext();
    const target = resolveActiveChatTarget(ctx);
    const params = new URLSearchParams();
    if (target) {
      params.set("characterId", target.characterId);
      params.set("chatId", target.chatId);
    }
    const qs = params.toString() ? `?${params.toString()}` : "";
    let data = null;
    try {
      const res = await globalThis.fetch(`${LEDGER_BASE}/state${qs}`, { cache: "no-store", credentials: "same-origin" });
      if (res.ok) data = await res.json();
    } catch {
      data = null;
    }
    if (!data || !data.ok) {
      statusBox.textContent = "剧情账本服务暂不可用（当前不影响正常聊天）。";
      return;
    }

    currentConfig = data.config || {};
    globalCheck.checked = currentConfig.enabled !== false;

    if (target) {
      cardCheck.disabled = false;
      const overrides = currentConfig.characterOverrides || {};
      const ov = overrides[target.characterId];
      cardCheck.checked = !(ov && ov.enabled === false);
    } else {
      cardCheck.disabled = true;
      cardCheck.checked = true;
    }

    const warnings = buildLedgerWarningMessages(data);
    if (warnings.length > 0) {
      warnBox.textContent = warnings.join("\n");
      warnBox.classList.remove("nora-ledger-hidden");
    } else {
      warnBox.textContent = "";
      warnBox.classList.add("nora-ledger-hidden");
    }

    const model = currentConfig.model || {};
    modeSelect.value = model.mode === "profile" || model.mode === "custom" ? model.mode : "follow_main";
    populateProfiles(model.profileId, model.profileName);
    urlInput.value = model.customUrl || "";
    modelInput.value = model.customModel || "";
    keyInput.value = "";
    keyInput.placeholder = currentConfig.hasCustomApiKey
      ? "已保存密钥（留空保持不变，不会回显）"
      : "输入独立副模型 API Key";
    syncModeVisibility();

    const cs = data.chatState;
    if (!target) {
      statusBox.textContent = "打开任意角色卡聊天后，将在此显示剧情进度与分章目录。";
    } else if (!globalCheck.checked || !cardCheck.checked) {
      statusBox.textContent = `当前角色「${target.characterName}」已暂停剧情账本，聊天按原生全文发送。`;
    } else if (data.inFlight) {
      statusBox.textContent = `正在后台静默整理「${target.characterName}」的前文章节（你随时可发消息，会自动让路）…`;
    } else if (cs && cs.coveredEndFloor > 0) {
      const chCount = (cs.l1?.length || 0) + (cs.l2?.length || 0);
      statusBox.textContent = `已整理 1–${cs.coveredEndFloor} 楼（共 ${cs.totalFloors || cs.coveredEndFloor} 楼 · ${chCount} 卷/章）`;
    } else {
      const minTurns = (currentConfig.keepRecentTurns || 10) + (currentConfig.chunkTurns || 8);
      statusBox.textContent = `当前为短篇阶段（满 ${minTurns} 轮自动开始后台整理，目前原汁原味不裁剪）。`;
    }

    const ledger = cs?.ledger || { scene_brief: "", facts: [], open_threads: [], resolved_threads: [] };
    if (ledger.scene_brief) {
      sceneText.textContent = ledger.scene_brief;
      sceneText.classList.remove("nora-ledger-empty");
    } else {
      sceneText.textContent = "暂无已整理的场景摘要";
      sceneText.classList.add("nora-ledger-empty");
    }

    clearNode(threadsList);
    if (Array.isArray(ledger.open_threads) && ledger.open_threads.length > 0) {
      for (const item of ledger.open_threads) threadsList.append(el("li", "", item));
    } else {
      threadsList.append(el("li", "nora-ledger-empty", "暂无记录的未解伏笔"));
    }

    clearNode(factsList);
    if (Array.isArray(ledger.facts) && ledger.facts.length > 0) {
      for (const item of ledger.facts) factsList.append(el("li", "", item));
    } else {
      factsList.append(el("li", "nora-ledger-empty", "暂无记录的既定事实"));
    }

    clearNode(chaptersBody);
    const l2List = Array.isArray(cs?.l2) ? cs.l2 : [];
    const l1List = Array.isArray(cs?.l1) ? cs.l1 : [];
    chaptersSummary.textContent = `分章回顾（${l2List.length ? `${l2List.length} 卷 · ` : ""}${l1List.length} 章）`;
    for (const v of l2List) {
      const card = el("div", "nora-ledger-chapter");
      card.append(
        el("div", "nora-ledger-chapter-head", `[卷 ${v.volumeIndex || ""}] ${v.title || "卷纲"} (${v.startFloor}-${v.endFloor}楼)`),
        el("div", "", v.summary || ""),
      );
      chaptersBody.append(card);
    }
    for (const c of l1List) {
      const card = el("div", "nora-ledger-chapter");
      card.append(
        el("div", "nora-ledger-chapter-head", `[第 ${c.chapterIndex || ""} 章] ${c.title || "章节"} (${c.startFloor}-${c.endFloor}楼)`),
        el("div", "", c.summary || ""),
      );
      chaptersBody.append(card);
    }
    if (l2List.length === 0 && l1List.length === 0) {
      chaptersBody.append(el("div", "nora-ledger-empty", "尚未归档章节"));
    }
  }

  async function saveConfigPatch(patch) {
    try {
      const res = await globalThis.fetch(`${LEDGER_BASE}/config`, {
        method: "POST",
        headers: LEDGER_HEADERS,
        credentials: "same-origin",
        cache: "no-store",
        body: JSON.stringify(patch),
      });
      if (res.ok) await refreshPanel();
    } catch {
      statusBox.textContent = "保存设置失败，请稍后重试。";
    }
  }

  globalCheck.addEventListener("change", () => {
    void saveConfigPatch({ enabled: globalCheck.checked });
  });

  cardCheck.addEventListener("change", () => {
    const target = resolveActiveChatTarget(defaultGetContext());
    if (!target) return;
    void saveConfigPatch({ characterOverrides: { [target.characterId]: { enabled: cardCheck.checked } } });
  });

  saveModelBtn.addEventListener("click", () => {
    const mode = modeSelect.value;
    if (mode === "follow_main") {
      void saveConfigPatch({ model: { mode: "follow_main", profileId: null, profileName: null } });
      return;
    }
    if (mode === "profile") {
      const selectedOpt = profileSelect.options[profileSelect.selectedIndex];
      void saveConfigPatch({
        model: {
          mode: "profile",
          profileId: profileSelect.value || null,
          profileName: selectedOpt?.dataset?.profileName || null,
        },
      });
      return;
    }
    const modelPatch = {
      mode: "custom",
      customSource: "custom",
      customUrl: urlInput.value.trim() || null,
      customModel: modelInput.value.trim() || null,
    };
    if (keyInput.value.trim()) {
      modelPatch.apiKey = keyInput.value.trim();
    }
    void saveConfigPatch({ model: modelPatch });
  });

  rebuildBtn.addEventListener("click", async () => {
    const target = resolveActiveChatTarget(defaultGetContext());
    if (!target) return;
    statusBox.textContent = "已提交重整请求，正在后台整理…";
    try {
      await globalThis.fetch(`${LEDGER_BASE}/rebuild`, {
        method: "POST",
        headers: LEDGER_HEADERS,
        credentials: "same-origin",
        cache: "no-store",
        body: JSON.stringify({ characterId: target.characterId, chatId: target.chatId }),
      });
      await refreshPanel();
    } catch {
      statusBox.textContent = "重整请求提交失败，请稍后重试。";
    }
  });

  header.addEventListener("click", () => {
    setTimeout(() => { void refreshPanel(); }, 60);
  });

  // Mount Magic Wand quick shortcut in #extensionsMenu (zero floating ball!)
  const wandMenu = document.getElementById("extensionsMenu");
  if (wandMenu && !document.getElementById("nora-story-ledger-wand-btn")) {
    const wandItem = el("div", "list-group-item flex-container flexGap5 interactable");
    wandItem.id = "nora-story-ledger-wand-btn";
    wandItem.tabIndex = 0;
    const wandIcon = el("i", "fa-solid fa-book-open");
    const wandLabel = el("span", "", "诺拉剧情账本");
    wandItem.append(wandIcon, wandLabel);
    wandItem.addEventListener("click", () => {
      const extBtn = document.getElementById("extensions-settings-button");
      const extDrawer = document.getElementById("extensions-settings-block");
      if (extBtn && extDrawer && !extDrawer.classList.contains("openDrawer")) {
        extBtn.click();
      }
      if (!body.style.display || body.style.display === "none") {
        header.click();
      }
      root.scrollIntoView({ behavior: "smooth", block: "nearest" });
      void refreshPanel();
    });
    wandMenu.append(wandItem);
  }

  registerLedgerEvents({ onRefresh: () => { void refreshPanel(); } });
  void refreshPanel();
}

function scheduleBrowserMount(attemptsLeft = 10) {
  if (typeof document === "undefined" || typeof window === "undefined") return;
  const hasHost = Boolean(document.getElementById("extensions_settings2") || document.getElementById("extensions_settings"));
  if (hasHost && defaultGetContext()) {
    mountBrowserUi();
    return;
  }
  if (attemptsLeft <= 0) return;
  setTimeout(() => scheduleBrowserMount(attemptsLeft - 1), 300);
}

if (typeof document !== "undefined" && typeof window !== "undefined") {
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => scheduleBrowserMount(), { once: true });
  } else {
    scheduleBrowserMount();
  }
}
