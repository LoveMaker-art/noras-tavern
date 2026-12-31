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
export const MAX_DIGEST_FLOORS = 5000;

const DEFERRED_TRIM_SYMBOL = Symbol("nora_ledger_trim");
const floorDigestCache = new WeakMap();
const worldInfoTrimBridges = new WeakMap();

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

function computeGhostWindowCutRange(coreChat, rawChat, coveredEndFloor, keepRecentTurns) {
  const safeCovered = Number(coveredEndFloor);
  const safeKeep = Math.max(1, Number(keepRecentTurns) || 10);
  if (!Array.isArray(coreChat) || coreChat.length <= 2 || !Number.isInteger(safeCovered) || safeCovered <= 0) {
    return { canTrim: false, startRemovableIdx: 0, cutIdx: 0, removedCount: 0, keptTailCoreCount: 0 };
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
    return { canTrim: false, startRemovableIdx, cutIdx: startRemovableIdx, removedCount: 0, keptTailCoreCount: 0 };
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
    return { canTrim: false, startRemovableIdx, cutIdx: startRemovableIdx, removedCount: 0, keptTailCoreCount: 0 };
  }

  const removedCount = chosenCutIdx - startRemovableIdx;
  const keptTailCoreCount = coreChat.length - chosenCutIdx;
  return {
    canTrim: keptTailCoreCount > 0,
    startRemovableIdx,
    cutIdx: chosenCutIdx,
    removedCount,
    keptTailCoreCount,
  };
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
  const cut = computeGhostWindowCutRange(coreChat, rawChat, coveredEndFloor, keepRecentTurns);
  if (!cut.canTrim || cut.removedCount <= 0) {
    return { trimmed: false, removedCount: 0, keptTailCoreCount: 0 };
  }
  coreChat.splice(cut.startRemovableIdx, cut.removedCount);
  const keptTailCoreCount = coreChat.length - cut.startRemovableIdx;
  return { trimmed: true, removedCount: cut.removedCount, keptTailCoreCount };
}

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function encodeUtf8Bytes(str) {
  const s = String(str ?? "");
  if (typeof TextEncoder !== "undefined") {
    return new TextEncoder().encode(s);
  }
  const out = [];
  for (let i = 0; i < s.length; i += 1) {
    let cp = s.charCodeAt(i);
    if (cp >= 0xd800 && cp <= 0xdbff) {
      if (i + 1 < s.length) {
        const next = s.charCodeAt(i + 1);
        if (next >= 0xdc00 && next <= 0xdfff) {
          cp = ((cp - 0xd800) << 10) + (next - 0xdc00) + 0x10000;
          i += 1;
        } else {
          cp = 0xfffd;
        }
      } else {
        cp = 0xfffd;
      }
    } else if (cp >= 0xdc00 && cp <= 0xdfff) {
      cp = 0xfffd;
    }
    if (cp < 0x80) {
      out.push(cp);
    } else if (cp < 0x800) {
      out.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
    } else if (cp < 0x10000) {
      out.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
    } else {
      out.push(
        0xf0 | (cp >> 18),
        0x80 | ((cp >> 12) & 0x3f),
        0x80 | ((cp >> 6) & 0x3f),
        0x80 | (cp & 0x3f),
      );
    }
  }
  return new Uint8Array(out);
}

/**
 * Zero-dependency pure-JS UTF-8 SHA-256 fallback for LAN non-HTTPS origins where
 * `crypto.subtle` is undefined. Byte-for-byte identical to Node `crypto.createHash("sha256")`.
 */
export function sha256HexFallback(input) {
  const bytes = encodeUtf8Bytes(input);
  const byteLen = bytes.length;
  const paddedLen = (byteLen + 9 + 63) & ~63;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[byteLen] = 0x80;

  const bitLenHi = Math.floor(byteLen / 0x20000000);
  const bitLenLo = (byteLen << 3) >>> 0;
  const dv = new DataView(padded.buffer);
  dv.setUint32(paddedLen - 8, bitLenHi, false);
  dv.setUint32(paddedLen - 4, bitLenLo, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = dv.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const w15 = w[i - 15];
      const w2 = w[i - 2];
      const s0 = ((w15 >>> 7) | (w15 << 25)) ^ ((w15 >>> 18) | (w15 << 14)) ^ (w15 >>> 3);
      const s1 = ((w2 >>> 17) | (w2 << 15)) ^ ((w2 >>> 19) | (w2 << 13)) ^ (w2 >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i += 1) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return (
    h0.toString(16).padStart(8, "0")
    + h1.toString(16).padStart(8, "0")
    + h2.toString(16).padStart(8, "0")
    + h3.toString(16).padStart(8, "0")
    + h4.toString(16).padStart(8, "0")
    + h5.toString(16).padStart(8, "0")
    + h6.toString(16).padStart(8, "0")
    + h7.toString(16).padStart(8, "0")
  );
}

export function buildBrowserFloorRoles(rawChat) {
  if (!Array.isArray(rawChat) || rawChat.length === 0 || rawChat.length > MAX_DIGEST_FLOORS) {
    return null;
  }
  let roles = "";
  for (let i = 0; i < rawChat.length; i += 1) {
    const floor = rawChat[i];
    if (floor?.is_system) roles += "S";
    else if (floor?.is_user) roles += "U";
    else roles += "A";
  }
  return roles;
}

export async function computeBrowserFloorDigests(rawChat, { allowEmpty = false } = {}) {
  if (!Array.isArray(rawChat) || rawChat.length > MAX_DIGEST_FLOORS) {
    return null;
  }
  if (rawChat.length === 0) {
    return allowEmpty ? [] : null;
  }
  const subtle = globalThis.crypto?.subtle;
  const canUseSubtle = Boolean(subtle && typeof subtle.digest === "function" && typeof TextEncoder !== "undefined");
  const encoder = canUseSubtle ? new TextEncoder() : null;
  const digests = new Array(rawChat.length);
  for (let i = 0; i < rawChat.length; i += 1) {
    const floor = rawChat[i];
    const isUser = Boolean(floor?.is_user);
    const isSystem = Boolean(floor?.is_system);
    const name = typeof floor?.name === "string" ? floor.name : "";
    const mes = typeof floor?.mes === "string" ? floor.mes : "";
    const isObj = Boolean(floor && typeof floor === "object");

    if (isObj) {
      const cached = floorDigestCache.get(floor);
      if (
        cached
        && cached.is_user === isUser
        && cached.is_system === isSystem
        && cached.name === name
        && cached.mes === mes
      ) {
        digests[i] = cached.hex;
        continue;
      }
    }

    const canonical = JSON.stringify({
      is_user: isUser,
      is_system: isSystem,
      name,
      mes,
    });
    let hex = null;
    if (canUseSubtle) {
      try {
        const hashBuf = await subtle.digest("SHA-256", encoder.encode(canonical));
        const bytes = new Uint8Array(hashBuf);
        let h = "";
        for (let b = 0; b < bytes.length; b += 1) {
          h += bytes[b].toString(16).padStart(2, "0");
        }
        hex = h;
      } catch {
        // Fall through to pure-JS SHA-256 when subtle rejects in insecure context
      }
    }
    if (!hex) {
      hex = sha256HexFallback(canonical);
    }
    if (isObj) {
      floorDigestCache.set(floor, {
        is_user: isUser,
        is_system: isSystem,
        name,
        mes,
        hex,
      });
    }
    digests[i] = hex;
  }
  return digests;
}

function hasActiveWorldInfoForContext(ctx) {
  if (!ctx || typeof ctx !== "object") return false;
  const chars = Array.isArray(ctx.characters) ? ctx.characters : [];
  const charObj = ctx.characterId !== undefined && ctx.characterId !== null ? chars[ctx.characterId] : null;
  if (typeof charObj?.data?.extensions?.world === "string" && charObj.data.extensions.world.trim()) {
    return true;
  }
  const charBookEntries = charObj?.data?.character_book?.entries;
  if (
    (Array.isArray(charBookEntries) && charBookEntries.length > 0)
    || (charBookEntries && typeof charBookEntries === "object" && Object.keys(charBookEntries).length > 0)
  ) {
    return true;
  }

  const chatMeta = ctx.chatMetadata || ctx.chat_metadata;
  if (chatMeta && typeof chatMeta === "object") {
    if (typeof chatMeta.world_info === "string" && chatMeta.world_info.trim()) {
      return true;
    }
    const timed = chatMeta.timedWorldInfo;
    if (timed && typeof timed === "object" && Object.keys(timed).length > 0) {
      return true;
    }
  }

  const wiSettings = ctx.worldInfo || ctx.world_info || ctx.extensionSettings?.world_info;
  if (wiSettings && typeof wiSettings === "object") {
    if (Array.isArray(wiSettings.globalSelect) && wiSettings.globalSelect.length > 0) {
      return true;
    }
    if (Array.isArray(wiSettings.charLore) && charObj) {
      const charNames = new Set([
        typeof charObj.avatar === "string" ? charObj.avatar.trim() : "",
        typeof charObj.name === "string" ? charObj.name.trim() : "",
      ].filter(Boolean));
      for (const item of wiSettings.charLore) {
        if (
          item
          && typeof item === "object"
          && charNames.has(String(item.name || "").trim())
          && Array.isArray(item.extraBooks)
          && item.extraBooks.length > 0
        ) {
          return true;
        }
      }
    }
  }
  if (Array.isArray(ctx.selected_world_info) && ctx.selected_world_info.length > 0) {
    return true;
  }

  const defaultPersona = ctx.powerUserSettings?.default_persona;
  const personaLore = defaultPersona
    ? ctx.powerUserSettings?.persona_descriptions?.[defaultPersona]?.lorebook
    : null;
  if (typeof personaLore === "string" && personaLore.trim()) {
    return true;
  }

  if (typeof document !== "undefined" && typeof document.getElementById === "function") {
    const wiSelect = document.getElementById("world_info");
    if (wiSelect && wiSelect.selectedOptions && wiSelect.selectedOptions.length > 0) {
      return true;
    }
  }
  return false;
}

function applyPendingDeferredTrim(bridge) {
  const pending = bridge?.pending;
  if (!pending) return;
  bridge.pending = null;
  const { coreChat, promptBlock, inChat, sysRole, getContext } = pending;
  const liveCtx = typeof getContext === "function" ? getContext() : defaultGetContext();
  if (!Array.isArray(coreChat) || coreChat.length === 0) {
    clearLedgerExtensionPrompt(liveCtx);
    return;
  }
  let firstMarkedIdx = -1;
  let removedCount = 0;
  for (let i = coreChat.length - 1; i >= 0; i -= 1) {
    if (coreChat[i] && typeof coreChat[i] === "object" && coreChat[i][DEFERRED_TRIM_SYMBOL] === true) {
      coreChat.splice(i, 1);
      removedCount += 1;
      firstMarkedIdx = i;
    }
  }
  if (removedCount <= 0) {
    clearLedgerExtensionPrompt(liveCtx);
    return;
  }
  const keptTailCoreCount = coreChat.length - firstMarkedIdx;
  if (keptTailCoreCount <= 0) {
    clearLedgerExtensionPrompt(liveCtx);
    return;
  }
  if (typeof liveCtx?.setExtensionPrompt === "function") {
    liveCtx.setExtensionPrompt(PROMPT_KEY, promptBlock, inChat, keptTailCoreCount, false, sysRole);
  }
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

    const isSwipe = type === "swipe";
    const isRegenOrSwipe = isSwipe || type === "regenerate";
    let floorDigests = null;
    let floorRoles = null;
    try {
      floorDigests = await computeBrowserFloorDigests(target.rawChat);
      floorRoles = buildBrowserFloorRoles(target.rawChat);
      if (isSwipe) {
        if (Array.isArray(floorDigests) && floorDigests.length > 0) {
          floorDigests = floorDigests.slice(0, -1);
        }
        if (typeof floorRoles === "string" && floorRoles.length > 0) {
          floorRoles = floorRoles.slice(0, -1);
        }
      }
    } catch {
      floorDigests = null;
      floorRoles = null;
    }

    const payload = {
      characterId: target.characterId,
      chatId: target.chatId,
      ...(floorDigests ? { floorDigests } : {}),
      ...(typeof floorRoles === "string" && floorRoles.length > 0 ? { floorRoles } : {}),
      ...(isRegenOrSwipe ? { readOnly: true } : {}),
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

    const wiBridge = ctx?.eventSource ? worldInfoTrimBridges.get(ctx.eventSource) : null;
    if (wiBridge) {
      wiBridge.pending = null;
    }

    if (!data || data.ok !== true || data.apply !== true || typeof data.promptBlock !== "string" || !data.promptBlock.trim()) {
      clearLedgerExtensionPrompt(ctx);
      return;
    }

    const inChat = ctx?.extension_prompt_types?.IN_CHAT ?? EXTENSION_PROMPT_TYPES.IN_CHAT;
    const sysRole = ctx?.extension_prompt_roles?.SYSTEM ?? EXTENSION_PROMPT_ROLES.SYSTEM;

    if (wiBridge && wiBridge.bound === true && hasActiveWorldInfoForContext(ctx)) {
      const cut = computeGhostWindowCutRange(
        coreChat,
        target.rawChat,
        data.coveredEndFloor,
        data.keepRecentTurns,
      );
      if (!cut.canTrim || cut.removedCount <= 0 || cut.keptTailCoreCount <= 0) {
        clearLedgerExtensionPrompt(ctx);
        return;
      }
      // Mark shallow-copied coreChat entries with private Symbol (never mutating ctx.chat;
      // survives Advanced Preset loading_order:100 `{ ...e }` spreading) so ST script.js:4828
      // passes full coreChat.length to WorldInfoTimedEffects before WORLDINFO_ENTRIES_LOADED trims.
      for (let i = cut.startRemovableIdx; i < cut.cutIdx; i += 1) {
        coreChat[i] = { ...coreChat[i], [DEFERRED_TRIM_SYMBOL]: true };
      }
      clearLedgerExtensionPrompt(ctx);
      wiBridge.pending = {
        coreChat,
        promptBlock: data.promptBlock,
        inChat,
        sysRole,
        getContext,
      };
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
  const eventTypes = ctx?.event_types || ctx?.eventTypes;
  if (!eventSource || typeof eventSource.on !== "function" || !eventTypes) {
    return false;
  }

  let wiBridge = worldInfoTrimBridges.get(eventSource) || null;
  if (eventTypes.WORLDINFO_ENTRIES_LOADED && !wiBridge) {
    wiBridge = { bound: true, pending: null };
    worldInfoTrimBridges.set(eventSource, wiBridge);
    eventSource.on(eventTypes.WORLDINFO_ENTRIES_LOADED, () => {
      applyPendingDeferredTrim(wiBridge);
    });
  }

  const clearPendingDeferredTrim = () => {
    const activeBridge = worldInfoTrimBridges.get(eventSource);
    if (activeBridge) activeBridge.pending = null;
  };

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

  const fireReconcileNotify = () => {
    const liveCtx = getContext();
    clearLedgerExtensionPrompt(liveCtx);
    const target = resolveActiveChatTarget(liveCtx);
    if (!target) {
      if (typeof onRefresh === "function") onRefresh();
      return;
    }
    void (async () => {
      let floorDigests = null;
      try {
        floorDigests = await computeBrowserFloorDigests(target.rawChat, { allowEmpty: true });
      } catch {
        floorDigests = null;
      }
      const body = {
        characterId: target.characterId,
        chatId: target.chatId,
        reconcileOnly: true,
        ...(Array.isArray(floorDigests) ? { floorDigests } : {}),
      };
      try {
        await fetchImpl(`${LEDGER_BASE}/notify`, {
          method: "POST",
          headers: LEDGER_HEADERS,
          credentials: "same-origin",
          cache: "no-store",
          body: JSON.stringify(body),
        });
      } catch {
        // never break UI on reconcile fetch error
      } finally {
        if (typeof onRefresh === "function") {
          onRefresh();
        }
      }
    })();
  };

  if (eventTypes.CHAT_CHANGED) {
    eventSource.on(eventTypes.CHAT_CHANGED, () => {
      clearPendingDeferredTrim();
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
        if (clearKey === "GENERATION_STOPPED") {
          clearPendingDeferredTrim();
        }
        clearLedgerExtensionPrompt(getContext());
      });
    }
  }

  if (eventTypes.GENERATION_ENDED) {
    eventSource.on(eventTypes.GENERATION_ENDED, () => {
      clearPendingDeferredTrim();
      fireNotify();
    });
  }

  if (eventTypes.MESSAGE_RECEIVED) {
    eventSource.on(eventTypes.MESSAGE_RECEIVED, (_messageId, type) => {
      if (type === "first_message" || type === "quiet") return;
      fireNotify();
    });
  }

  for (const key of ["MESSAGE_EDITED", "MESSAGE_DELETED", "MESSAGE_SWIPED"]) {
    const ev = eventTypes[key];
    if (ev) {
      eventSource.on(ev, fireReconcileNotify);
    }
  }
  return true;
}

export function formatLedgerSceneTitle(coveredEndFloor) {
  const floor = Number(coveredEndFloor);
  if (Number.isInteger(floor) && floor > 0) {
    return `前情收束场景（至第 ${floor} 楼）`;
  }
  return "前情收束场景";
}

export function resolveCardOverrideEnabled(data, target = null) {
  if (typeof data?.explicitCharacterOverride === "boolean") {
    return data.explicitCharacterOverride;
  }
  const raw = typeof target?.characterId === "string" ? target.characterId.trim() : "";
  if (!raw) return null;
  const cfg = data?.config && typeof data.config === "object" ? data.config : null;
  const overrides = cfg?.characterOverrides && typeof cfg.characterOverrides === "object"
    ? cfg.characterOverrides
    : null;
  if (!overrides) return null;
  const rawStem = raw.replace(/\.(?:png|webp|jpe?g|gif)$/i, "");
  const rawLower = raw.toLowerCase();
  const rawStemLower = rawStem.toLowerCase();
  const readEntry = (val) => {
    if (typeof val === "boolean") return val;
    if (val && typeof val === "object" && typeof val.enabled === "boolean") return val.enabled;
    return null;
  };
  for (const candidate of [raw, rawStem, rawLower, rawStemLower]) {
    if (!candidate) continue;
    if (Object.prototype.hasOwnProperty.call(overrides, candidate)) {
      const resolved = readEntry(overrides[candidate]);
      if (resolved !== null) return resolved;
    }
  }
  for (const [k, v] of Object.entries(overrides)) {
    const kl = k.trim().toLowerCase();
    if (kl === rawLower || (rawStemLower && kl === rawStemLower)) {
      const resolved = readEntry(v);
      if (resolved !== null) return resolved;
    }
  }
  return null;
}

export function formatLedgerWandLabel(data, target = null) {
  const cfg = data?.config && typeof data.config === "object" ? data.config : {};
  const globalEnabled = cfg.enabled !== false;
  const cardOverride = resolveCardOverrideEnabled(data, target);
  const cardEnabled = cardOverride !== false;
  if (data?.phase === "disabled" || (data?.ok === true && (!globalEnabled || !cardEnabled))) {
    return "诺拉剧情账本（已关闭）";
  }
  if (data?.autoYielded === true || data?.phase === "auto_yielded") {
    return "诺拉剧情账本（已避让）";
  }
  return "诺拉剧情账本";
}

export function buildLedgerStatusView(data, target) {
  const empty = {
    phase: "unavailable",
    statusText: "剧情账本服务暂不可用（当前不影响正常聊天）。",
    showCatchupButton: false,
    catchupButtonText: "",
    showSkipHistoryButton: false,
    skipHistoryButtonText: "跳过旧历史从当前楼记起",
  };
  if (!data || !data.ok) return empty;
  if (!target) {
    return {
      ...empty,
      phase: "no_target",
      statusText: "打开任意角色卡聊天后，将在此显示剧情进度与分章目录。",
    };
  }

  const cfg = data.config && typeof data.config === "object" ? data.config : {};
  const cs = data.chatState && typeof data.chatState === "object" ? data.chatState : null;
  const coveredEndFloor = Number(cs?.coveredEndFloor || 0) || 0;
  const totalFloors = Number(data.totalFloors ?? cs?.totalFloors ?? coveredEndFloor ?? 0) || 0;
  const totalTurns = Number(data.totalTurns ?? cs?.totalTurns ?? 0) || 0;
  const minTriggerTurns = Number(
    data.minTriggerTurns
      ?? cs?.minTriggerTurns
      ?? ((Number(cfg.keepRecentTurns) || 10) + (Number(cfg.chunkTurns) || 8)),
  ) || 18;
  const pendingCatchupChunks = Math.max(0, Number(data.pendingCatchupChunks ?? cs?.pendingCatchupChunks ?? 0) || 0);
  const historyFloorOffset = Math.max(0, Number(data.historyFloorOffset ?? cs?.historyFloorOffset ?? 0) || 0);
  const autoMaxChunks = Math.max(1, Number(cfg.autoMaxChunksPerRun) || 2);
  const l1Count = Array.isArray(cs?.l1) ? cs.l1.length : 0;
  const l2Count = Array.isArray(cs?.l2) ? cs.l2.length : 0;
  const chCount = l1Count + l2Count;
  const pauseReason = cs?.pauseReason ?? cs?.modelMeta?.pauseReason ?? null;
  const lastError = cs?.modelMeta?.lastError ? String(cs.modelMeta.lastError).trim() : "";

  const globalEnabled = cfg.enabled !== false;
  const cardOverride = resolveCardOverrideEnabled(data, target);
  const cardEnabled = cardOverride !== false;

  let phase = typeof data.phase === "string" && data.phase ? data.phase : null;
  if (!phase) {
    if (!globalEnabled || !cardEnabled) phase = "disabled";
    else if (data.autoYielded === true) phase = "auto_yielded";
    else if (data.inFlight) phase = "in_flight";
    else if (data.queued) phase = "queued";
    else if (cs?.moderationPaused || cs?.modelMeta?.moderationPaused) phase = "paused";
    else if (lastError) phase = "error";
    else if (pendingCatchupChunks > 0) phase = "pending_catchup";
    else if (coveredEndFloor > 0 || historyFloorOffset > 0) phase = "ready";
    else phase = "short_chat";
  }

  let statusText = "";
  switch (phase) {
    case "disabled":
      statusText = `当前角色「${target.characterName}」已暂停剧情账本，聊天按原生全文发送。`;
      break;
    case "auto_yielded": {
      const conflictSources = Array.isArray(data.memoryConflict?.sources)
        ? data.memoryConflict.sources
            .map((s) => (s && typeof s.name === "string" ? s.name.trim() : ""))
            .filter(Boolean)
        : [];
      const sourceLabel = conflictSources.length > 0
        ? conflictSources.join("、")
        : (data.nativeSummarizeConflict ? "原版内置总结（Summarize）" : "其他在役记忆插件");
      statusText = `检测到在役记忆插件「${sourceLabel}」，诺拉剧情账本已自动避让暂停（0 裁剪、0 后台总结）。如需让诺拉接管「${target.characterName}」，请勾选上方「对当前这张卡生效」。`;
      break;
    }
    case "in_flight":
      statusText = `正在后台静默整理「${target.characterName}」的前文章节（你随时可发消息，会自动让路）…`;
      break;
    case "queued":
      statusText = `「${target.characterName}」已排入后台整理队列（全局单通道防限流，轮到后自动整理）…`;
      break;
    case "paused":
      statusText = pauseReason === "auth_or_quota"
        ? "后台整理已暂停（整理模型密钥或额度异常），请检查配置或在下方切换模型后点击「重新整理当前聊天」。"
        : "后台整理已暂停（连续触发当前模型安全限制），建议在下方切换独立副模型后点击「重新整理当前聊天」。";
      break;
    case "error":
      statusText = `上次后台整理失败（不影响正常聊天）：${lastError ? lastError.slice(0, 120) : "请检查整理模型配置或稍后重试"}`;
      break;
    case "pending_catchup":
      if (coveredEndFloor > 0) {
        statusText = `已整理 1–${coveredEndFloor} 楼（共 ${totalFloors} 楼 · ${chCount} 卷/章），尚有 ${pendingCatchupChunks} 章前文待追平（发消息每轮自动追 ${autoMaxChunks} 章）。`;
      } else {
        statusText = `检测到 ${totalFloors} 楼未整理旧存档（共约 ${totalTurns} 轮，尚有 ${pendingCatchupChunks} 章待整理；发消息每轮自动追 ${autoMaxChunks} 章）。`;
      }
      break;
    case "short_chat":
      statusText = `当前为短篇阶段（已聊 ${totalTurns} 轮，满 ${minTriggerTurns} 轮自动开始后台整理，目前原汁原味不裁剪）。`;
      break;
    case "ready":
    default:
      if (coveredEndFloor > 0 && historyFloorOffset > 0) {
        statusText = `已整理至第 ${coveredEndFloor} 楼（第 1–${historyFloorOffset} 楼旧历史已按设置跳过 · 共 ${totalFloors} 楼 · ${chCount} 卷/章）。`;
      } else if (coveredEndFloor > 0) {
        statusText = `已整理 1–${coveredEndFloor} 楼（共 ${totalFloors} 楼 · ${chCount} 卷/章），剧情账本同步就绪。`;
      } else if (historyFloorOffset > 0) {
        statusText = `已跳过第 1–${historyFloorOffset} 楼旧历史（共 ${totalFloors} 楼），后续新聊满 ${Number(cfg.chunkTurns) || 8} 轮将从新楼层自动建账。`;
      } else {
        statusText = `剧情账本已就绪（共 ${totalFloors} 楼）。`;
      }
      break;
  }

  const canActCatchup = phase !== "disabled"
    && phase !== "auto_yielded"
    && phase !== "in_flight"
    && phase !== "queued"
    && pendingCatchupChunks > 0;
  const showCatchupButton = canActCatchup;
  const catchupButtonText = showCatchupButton ? `立即追平前文（剩余 ${pendingCatchupChunks} 章）` : "";
  const showSkipHistoryButton = canActCatchup && coveredEndFloor === 0 && historyFloorOffset === 0;

  return {
    phase,
    statusText,
    showCatchupButton,
    catchupButtonText,
    showSkipHistoryButton,
    skipHistoryButtonText: "跳过旧历史从当前楼记起",
  };
}

export function buildLedgerWarningMessages(data) {
  const warnings = [];
  const isAutoYielded = data?.autoYielded === true || data?.phase === "auto_yielded";
  if (!isAutoYielded) {
    if (data?.memoryConflict && data.memoryConflict.conflict === true) {
      const conflictSources = Array.isArray(data.memoryConflict.sources)
        ? data.memoryConflict.sources
            .map((s) => (s && typeof s.name === "string" ? s.name.trim() : ""))
            .filter(Boolean)
        : [];
      const fallbackMsg = conflictSources.length > 0
        ? `检测到在役记忆插件「${conflictSources.join("、")}」同时开启，当前角色已手动开启诺拉剧情账本接管；双开可能导致重复总结与额外 token 消耗，请注意按需取舍。`
        : "检测到其他记忆插件同时开启，双开可能导致重复总结与额外 token 消耗，建议按需只保留一套。";
      warnings.push(
        (typeof data.memoryConflict.detail === "string" && data.memoryConflict.detail.trim())
          ? data.memoryConflict.detail.trim()
          : fallbackMsg,
      );
    } else if (data?.nativeSummarizeConflict) {
      warnings.push(
        data.nativeSummarizeConflictDetail || "检测到内置「总结」同时开启，建议只保留一套以免重复消耗。",
      );
    }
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

export function openLedgerPanelFromWand({
  doc = typeof document !== "undefined" ? document : null,
  root,
  header,
  body,
  icon,
  onRefresh = null,
} = {}) {
  if (!doc || !root || !header || !body) return;
  const extDrawer = doc.getElementById("rm_extensions_block") || doc.getElementById("extensions-settings-block");
  const extBtn = doc.getElementById("extensions-settings-button");
  const extToggle = extBtn?.querySelector?.(".drawer-toggle") || extBtn;
  if (extToggle && extDrawer && !extDrawer.classList?.contains("openDrawer")) {
    extToggle.click();
  }
  const isCollapsed = !icon?.classList?.contains("up")
    && (typeof globalThis.getComputedStyle === "function"
      ? globalThis.getComputedStyle(body).display === "none"
      : (!body.style?.display || body.style.display === "none"));
  if (isCollapsed) {
    header.click();
  }
  root.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
  if (typeof onRefresh === "function") {
    onRefresh();
  }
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

export function mountBrowserUi() {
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

  const catchupRow = el("div", "nora-ledger-actions nora-ledger-catchup-actions nora-ledger-hidden");
  const catchupBtn = el("button", "menu_button", "立即追平前文");
  catchupBtn.type = "button";
  catchupBtn.id = "nora-ledger-catchup-btn";
  const skipHistoryBtn = el("button", "menu_button", "跳过旧历史从当前楼记起");
  skipHistoryBtn.type = "button";
  skipHistoryBtn.id = "nora-ledger-skip-history-btn";
  catchupRow.append(catchupBtn, skipHistoryBtn);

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

  // 3. Story TOC (Scene summary at covered floor, open threads, facts, collapsible chapters)
  const tocSection = el("div", "nora-ledger-section");
  const sceneTitle = el("div", "nora-ledger-section-title", "前情收束场景");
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

  body.append(toggleRow, statusBox, warnBox, catchupRow, tocSection, modelSection);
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
  let wandLabel = null;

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
      if (wandLabel) wandLabel.textContent = formatLedgerWandLabel(null, target);
      return;
    }

    if (wandLabel) wandLabel.textContent = formatLedgerWandLabel(data, target);

    currentConfig = data.config || {};
    globalCheck.checked = currentConfig.enabled !== false;

    const isAutoYielded = data.autoYielded === true || data.phase === "auto_yielded";
    if (target) {
      cardCheck.disabled = false;
      const cardOverride = resolveCardOverrideEnabled(data, target);
      cardCheck.checked = isAutoYielded ? false : cardOverride !== false;
    } else {
      cardCheck.disabled = true;
      cardCheck.checked = !isAutoYielded;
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
    const statusView = buildLedgerStatusView(data, target);
    statusBox.textContent = statusView.statusText;
    catchupBtn.textContent = statusView.catchupButtonText || "立即追平前文";
    catchupBtn.classList.toggle("nora-ledger-hidden", !statusView.showCatchupButton);
    skipHistoryBtn.textContent = statusView.skipHistoryButtonText;
    skipHistoryBtn.classList.toggle("nora-ledger-hidden", !statusView.showSkipHistoryButton);
    catchupRow.classList.toggle("nora-ledger-hidden", !statusView.showCatchupButton && !statusView.showSkipHistoryButton);

    sceneTitle.textContent = formatLedgerSceneTitle(cs?.coveredEndFloor);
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

  catchupBtn.addEventListener("click", async () => {
    const target = resolveActiveChatTarget(defaultGetContext());
    if (!target) return;
    statusBox.textContent = "已提交追平请求，正在后台串行追赶剩余前文章节…";
    try {
      await globalThis.fetch(`${LEDGER_BASE}/catchup`, {
        method: "POST",
        headers: LEDGER_HEADERS,
        credentials: "same-origin",
        cache: "no-store",
        body: JSON.stringify({ characterId: target.characterId, chatId: target.chatId }),
      });
      await refreshPanel();
    } catch {
      statusBox.textContent = "追平请求提交失败，请稍后重试。";
    }
  });

  skipHistoryBtn.addEventListener("click", async () => {
    const target = resolveActiveChatTarget(defaultGetContext());
    if (!target) return;
    statusBox.textContent = "正在记录跳过旧历史偏移（0 模型消耗）…";
    try {
      await globalThis.fetch(`${LEDGER_BASE}/skip-history`, {
        method: "POST",
        headers: LEDGER_HEADERS,
        credentials: "same-origin",
        cache: "no-store",
        body: JSON.stringify({ characterId: target.characterId, chatId: target.chatId }),
      });
      await refreshPanel();
    } catch {
      statusBox.textContent = "跳过旧历史失败，请稍后重试。";
    }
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
    wandLabel = el("span", "", "诺拉剧情账本");
    wandLabel.id = "nora-story-ledger-wand-label";
    wandItem.append(wandIcon, wandLabel);
    wandItem.addEventListener("click", () => {
      openLedgerPanelFromWand({
        doc: document,
        root,
        header,
        body,
        icon,
        onRefresh: () => { void refreshPanel(); },
      });
    });
    wandMenu.append(wandItem);
  }

  const wandButton = document.getElementById("extensionsMenuButton");
  if (wandButton && typeof wandButton.addEventListener === "function") {
    let lastWandClickRefreshMs = 0;
    wandButton.addEventListener("click", () => {
      const nowMs = Date.now();
      if (nowMs - lastWandClickRefreshMs < 800) return;
      lastWandClickRefreshMs = nowMs;
      void refreshPanel();
    });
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
