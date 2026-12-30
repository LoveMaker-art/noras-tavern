/**
 * Core orchestrator for Nora Story Ledger v3.
 *
 * Responsibilities:
 * - `KeyedLock` single-flight per (characterId, chatId).
 * - Foreground generation quiet window (default 2500ms cooldown) & <1ms
 *   synchronous `AbortController.abort()` preemption.
 * - Zero polling timers and zero failure retry loops (preserves 2C2G idle sleep).
 * - L1 chunk compression (every `chunkTurns` complete turns past `keepRecentTurns`),
 *   L2 volume rollover (every `l2MergeChunks` L1 nodes), checkpoint rollback, and
 *   zero-LLM branch inheritance.
 */
import fs from "node:fs";
import path from "node:path";
import { cleanFloorForSummary } from "./cleaner.mjs";
import {
  LEDGER_LIMITS,
  buildMemoryPromptBlock,
  computeEffectiveCutEndFloor,
  computeFloorDigests,
  computePrefixSignature,
  createEmptyChatLedgerState,
  findBestBranchDonor,
  normalizeAndConvergeLedger,
  reconcileForestWithDigests,
  segmentChatIntoTurns,
  truncateBounded,
} from "./forest.mjs";
import { invokeModelJson, resolveModelTarget, validateHttpEndpointUrl } from "./model-router.mjs";
import {
  createLedgerStore,
  normalizeCharacterKey,
  normalizeChatKey,
  readStChatJsonlStreamReadOnly,
  redactSensitiveText,
} from "./store.mjs";

const DEFAULT_COOLDOWN_MS = 2500;
const SLOW_MAIN_MODEL_THRESHOLD_MS = 25_000;

const L1_SYSTEM_PROMPT = [
  "你是长篇互动叙事的客观剧情书记员。只依据给出的剧情片段更新章节摘要与单套极简账本，严禁编造未发生事件，严禁输出任何数值/属性/好感度面板或 HTML。",
  "请严格只按以下扁平 XML 分节标签输出（标签内无需转义双引号，列表项每行以 `- ` 开头，无内容时标签内留空）：",
  "<title><=20字章节标题</title>",
  "<summary><=350字章节梗概</summary>",
  "<scene_brief><=120字当前场景简述</scene_brief>",
  "<facts>",
  "- <=120字关键既定事实（最多16条）",
  "</facts>",
  "<open_threads>",
  "- <=100字未解伏笔或悬念（最多12条）",
  "</open_threads>",
  "<resolved_threads>",
  "- <=100字近期已收束线索（最多6条）",
  "</resolved_threads>",
].join("\n");

const L2_SYSTEM_PROMPT = [
  "你是长篇互动叙事的卷章编辑（L2 卷章总纲合并）。请将下面连续数个章节摘要合并为一段紧凑连贯的卷章总纲，保留关键人物关系、重大转折与尚未解决的核心因果。",
  "请严格只按以下扁平 XML 分节标签输出（标签内无需转义双引号）：",
  "<title><=24字本卷标题</title>",
  "<summary><=550字卷章总纲</summary>",
].join("\n");

function isRecord(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function buildL1UserPrompt({ prevLedger, chapterIndex, startFloor, endFloor, cleanedLines }) {
  const prevJson = JSON.stringify(prevLedger);
  return [
    `[上一检查点账本]\n${prevJson}`,
    `[本段剧情（第 ${chapterIndex} 章，第 ${startFloor}–${endFloor} 楼）]\n${cleanedLines.join("\n\n")}`,
    "请合并更新 ledger（保留仍然成立的关键事实与未解伏笔，将已解决的伏笔移入 resolved_threads，不要超过上限）并严格按上述 XML 分节标签输出。",
  ].join("\n\n");
}

function buildL2UserPrompt({ volumeIndex, chapters }) {
  const lines = chapters.map(
    (c, idx) => `第${c.chapterIndex || idx + 1}章（${c.startFloor}-${c.endFloor}楼）《${c.title}》：${c.summary}`,
  );
  return `请将以下 ${chapters.length} 个连续章节合并为第 ${volumeIndex} 卷总纲（卷章总纲）：\n\n${lines.join("\n")}`;
}

export function detectNativeSummarizeConflict(dataRoot) {
  if (!dataRoot) return { conflict: false, detail: null };
  const settingsPath = path.join(path.resolve(dataRoot), "default-user", "settings.json");
  try {
    const st = fs.lstatSync(settingsPath);
    if (st.isSymbolicLink() || !st.isFile()) return { conflict: false, detail: null };
    const parsed = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
    const ext = isRecord(parsed?.extension_settings) ? parsed.extension_settings : null;
    const disabledExts = Array.isArray(ext?.disabledExtensions) ? ext.disabledExtensions : [];
    if (disabledExts.includes("memory")) return { conflict: false, detail: null };
    const mem = isRecord(ext?.memory) ? ext.memory : null;
    if (!mem) return { conflict: false, detail: null };
    const frozen = mem.memoryFrozen === true || mem.memory_frozen === true;
    if (frozen) return { conflict: false, detail: null };
    const source = typeof mem.source === "string" ? mem.source.trim().toLowerCase() : "";
    if (source !== "main" && source !== "webllm") return { conflict: false, detail: null };
    const hasExplicitInterval =
      mem.promptInterval !== undefined
      || mem.wordsInterval !== undefined
      || mem.promptForceWords !== undefined;
    const promptInterval = mem.promptInterval !== undefined
      ? Number(mem.promptInterval)
      : (hasExplicitInterval ? 0 : 10);
    const wordsInterval = Number(mem.wordsInterval ?? mem.promptForceWords ?? 0);
    const active = (Number.isFinite(promptInterval) && promptInterval > 0)
      || (Number.isFinite(wordsInterval) && wordsInterval > 0);
    if (active) {
      return {
        conflict: true,
        detail: "检测到原版 SillyTavern 内置「总结（Summarize）」也处于开启状态，双开可能导致重复总结与额外 token 消耗。",
      };
    }
    return { conflict: false, detail: null };
  } catch {
    return { conflict: false, detail: null };
  }
}

export function createStoryLedgerEngine({
  stateRoot,
  dataRoot = null,
  stUpstreamUrl = null,
  fetchImpl = fetch,
  cooldownMs = DEFAULT_COOLDOWN_MS,
  now = () => Date.now(),
  getActiveGenerationCount = () => 0,
  llmTimeoutMs = undefined,
} = {}) {
  const store = createLedgerStore({ stateRoot });
  const inFlightRuns = new Map();
  const keyEpochs = new Map();
  const pendingCooldownTimers = new Map();
  const csrfCache = new Map();
  let lastForegroundEndMs = 0;
  let closed = false;

  function lockKeyFor(characterId, chatId) {
    return `${normalizeCharacterKey(characterId)}::${normalizeChatKey(chatId)}`;
  }

  function getEpoch(key) {
    return keyEpochs.get(key) || 0;
  }

  function bumpEpoch(key) {
    const next = getEpoch(key) + 1;
    keyEpochs.set(key, next);
    return next;
  }

  function clearPendingTimer(key) {
    const t = pendingCooldownTimers.get(key);
    if (t) {
      clearTimeout(t);
      pendingCooldownTimers.delete(key);
    }
  }

  function clearAllPendingTimers() {
    for (const t of pendingCooldownTimers.values()) {
      clearTimeout(t);
    }
    pendingCooldownTimers.clear();
  }

  function checkForegroundStatus() {
    const activeExternal = Number(getActiveGenerationCount?.() || 0);
    if (activeExternal > 0) {
      return { busy: true, reason: "foreground_busy", remainingCooldownMs: cooldownMs };
    }
    if (cooldownMs > 0 && lastForegroundEndMs > 0) {
      const elapsed = now() - lastForegroundEndMs;
      if (elapsed >= 0 && elapsed < cooldownMs) {
        return { busy: true, reason: "foreground_cooldown", remainingCooldownMs: Math.max(1, cooldownMs - elapsed) };
      }
    }
    return { busy: false, reason: null, remainingCooldownMs: 0 };
  }

  /**
   * Called synchronously by st-edge-proxy the instant a foreground generation enters.
   * Aborts all in-flight background ledger LLM calls in <1ms and cancels cooldown timers.
   */
  function preemptForForegroundGeneration() {
    clearAllPendingTimers();
    const err = new Error("Preempted by foreground generation");
    err.name = "AbortError";
    err.code = "LEDGER_PREEMPTED";
    for (const run of inFlightRuns.values()) {
      try {
        run.controller.abort(err);
      } catch {
        // ignore abort listener errors
      }
    }
  }

  function markForegroundGenerationEnd() {
    if (Number(getActiveGenerationCount?.() || 0) === 0) {
      lastForegroundEndMs = now();
    }
  }

  function loadOrInheritState(characterId, chatId, digests) {
    let state = store.readChatLedger(characterId, chatId);
    let dirty = false;

    if (!state && Array.isArray(digests) && digests.length > 0) {
      const siblings = store.listCharLedgers(characterId, { excludeChatId: chatId });
      const inherited = findBestBranchDonor(digests, siblings, { characterId, chatId });
      if (inherited) {
        state = inherited;
        dirty = true;
      }
    }

    if (!state) {
      state = createEmptyChatLedgerState({ characterId, chatId });
    }

    if (Array.isArray(digests) && digests.length > 0) {
      const rb = reconcileForestWithDigests(state, digests);
      if (rb.rolledBack) {
        dirty = true;
      }
    }

    if (dirty) {
      state = store.writeChatLedger(characterId, chatId, state);
    }
    return { state, dirty };
  }

  function resolveChatMessagesAsync(characterId, chatId, inlineChat) {
    if (Array.isArray(inlineChat)) return Promise.resolve(inlineChat);
    return readStChatJsonlStreamReadOnly(dataRoot, characterId, chatId);
  }

  function finishGetContext(config, characterId, chatId, resolvedChat, floorDigests) {
    const digests = Array.isArray(floorDigests) && floorDigests.length > 0
      ? floorDigests
      : (Array.isArray(resolvedChat) ? computeFloorDigests(resolvedChat) : []);

    if (digests.length === 0) {
      return {
        apply: false,
        reason: "empty_chat",
        coveredEndFloor: 0,
        keepRecentTurns: config.keepRecentTurns,
        promptBlock: "",
      };
    }

    const { state } = loadOrInheritState(characterId, chatId, digests);
    const effectiveCutEndFloor = computeEffectiveCutEndFloor(resolvedChat, state, config.keepRecentTurns);
    if (effectiveCutEndFloor <= 0) {
      return {
        apply: false,
        reason: "not_enough_covered_turns",
        coveredEndFloor: 0,
        keepRecentTurns: config.keepRecentTurns,
        promptBlock: "",
      };
    }

    let promptState = state;
    if (effectiveCutEndFloor < (state.coveredEndFloor || 0)) {
      const l2Fit = state.l2.filter((n) => n.endFloor <= effectiveCutEndFloor);
      const lastL2End = l2Fit.length > 0 ? l2Fit[l2Fit.length - 1].endFloor : 0;
      const l1Candidates = [
        ...state.archivedL1.filter((n) => n.endFloor > lastL2End && n.endFloor <= effectiveCutEndFloor),
        ...state.l1.filter((n) => n.endFloor > lastL2End && n.endFloor <= effectiveCutEndFloor),
      ].sort((a, b) => a.endFloor - b.endFloor);
      const latestFit = l1Candidates.length > 0
        ? l1Candidates[l1Candidates.length - 1]
        : (l2Fit.length > 0 ? l2Fit[l2Fit.length - 1] : null);
      if (!latestFit) {
        return {
          apply: false,
          reason: "not_enough_covered_turns",
          coveredEndFloor: 0,
          keepRecentTurns: config.keepRecentTurns,
          promptBlock: "",
        };
      }
      promptState = {
        ...state,
        l2: l2Fit,
        l1: l1Candidates,
        ledger: latestFit.ledgerSnapshot || state.ledger,
      };
    }

    const promptBlock = buildMemoryPromptBlock(promptState);
    if (!promptBlock) {
      return {
        apply: false,
        reason: "empty_prompt_block",
        coveredEndFloor: 0,
        keepRecentTurns: config.keepRecentTurns,
        promptBlock: "",
      };
    }

    const actualCoveredEnd = promptState === state
      ? effectiveCutEndFloor
      : (promptState.l1.length > 0
        ? promptState.l1[promptState.l1.length - 1].endFloor
        : promptState.l2[promptState.l2.length - 1].endFloor);

    return {
      apply: true,
      characterId: String(characterId),
      chatId: String(chatId),
      coveredEndFloor: actualCoveredEnd,
      keepRecentTurns: config.keepRecentTurns,
      promptBlock,
      stats: {
        l1Count: promptState.l1.length,
        l2Count: promptState.l2.length,
        totalFloors: digests.length,
        factsCount: promptState.ledger.facts.length,
        openThreadsCount: promptState.ledger.open_threads.length,
      },
    };
  }

  function getContext({ characterId, chatId, chat = null, floorDigests = null }) {
    const config = store.readConfig();
    if (!store.isCharacterEnabled(config, characterId)) {
      return {
        apply: false,
        reason: "disabled",
        coveredEndFloor: 0,
        keepRecentTurns: config.keepRecentTurns,
        promptBlock: "",
      };
    }

    if (Array.isArray(chat) || Array.isArray(floorDigests)) {
      const resolvedChat = Array.isArray(chat) ? chat : null;
      return finishGetContext(config, characterId, chatId, resolvedChat, floorDigests);
    }

    return resolveChatMessagesAsync(characterId, chatId, null).then((resolvedChat) =>
      finishGetContext(config, characterId, chatId, resolvedChat, null),
    );
  }

  function updateLatencyMeta(state, target, latencyMs) {
    const prev = isRecord(state.modelMeta) ? state.modelMeta : {};
    const prevCalls = Number(prev.totalCalls) || 0;
    const prevAvg = Number(prev.avgLatencyMs) || 0;
    const totalCalls = prevCalls + 1;
    const avgLatencyMs = prevCalls === 0
      ? latencyMs
      : Math.round((prevAvg * Math.min(prevCalls, 7) + latencyMs) / (Math.min(prevCalls, 7) + 1));
    state.modelMeta = {
      mode: target.mode,
      source: target.source,
      model: target.model,
      lastLatencyMs: latencyMs,
      avgLatencyMs,
      totalCalls,
      lastError: null,
      lastCompressedAt: new Date().toISOString(),
      slowMainModelHint: target.mode === "follow_main" && avgLatencyMs >= SLOW_MAIN_MODEL_THRESHOLD_MS,
    };
  }

  function compressChatNow({ characterId, chatId, chat = null }) {
    if (closed) {
      return Promise.resolve({ ok: false, skipped: true, reason: "engine_closed", compressedChunks: 0, mergedL2Count: 0 });
    }

    const config = store.readConfig();
    if (!store.isCharacterEnabled(config, characterId)) {
      return Promise.resolve({ ok: true, skipped: true, reason: "disabled", compressedChunks: 0, mergedL2Count: 0 });
    }

    const fg = checkForegroundStatus();
    if (fg.busy) {
      return Promise.resolve({ ok: true, skipped: true, reason: fg.reason, compressedChunks: 0, mergedL2Count: 0 });
    }

    if (Array.isArray(chat) && chat.length === 0) {
      return Promise.resolve({ ok: true, skipped: true, reason: "empty_chat", compressedChunks: 0, mergedL2Count: 0 });
    }

    const key = lockKeyFor(characterId, chatId);
    if (inFlightRuns.has(key)) {
      return Promise.resolve({ ok: true, skipped: true, reason: "in_flight", compressedChunks: 0, mergedL2Count: 0 });
    }

    const controller = new AbortController();
    const myEpoch = getEpoch(key);
    const runEntry = { controller, promise: null, epoch: myEpoch };
    inFlightRuns.set(key, runEntry);

    const isStaleOrAborted = () => closed || controller.signal.aborted || getEpoch(key) !== myEpoch;

    const runPromise = (async () => {
      let compressedChunks = 0;
      let mergedL2Count = 0;

      try {
        const messages = await resolveChatMessagesAsync(characterId, chatId, chat);
        if (isStaleOrAborted()) {
          return { ok: true, aborted: true, compressedChunks: 0, mergedL2Count: 0 };
        }
        if (!Array.isArray(messages) || messages.length === 0) {
          return { ok: true, skipped: true, reason: "empty_chat", compressedChunks: 0, mergedL2Count: 0 };
        }

        const digests = computeFloorDigests(messages);
        const { state } = loadOrInheritState(characterId, chatId, digests);
        const turns = segmentChatIntoTurns(messages);
        const protectedTurnStartIndex = turns.length - config.keepRecentTurns;

        if (protectedTurnStartIndex <= 0) {
          return { ok: true, skipped: false, compressedChunks: 0, mergedL2Count: 0, coveredEndFloor: state.coveredEndFloor };
        }

        const eligibleTurns = turns.filter(
          (t) => t.turnIndex < protectedTurnStartIndex && t.startFloor > state.coveredEndFloor,
        );

        if (eligibleTurns.length < config.chunkTurns && state.l1.length < config.l2MergeChunks) {
          return { ok: true, skipped: false, compressedChunks: 0, mergedL2Count: 0, coveredEndFloor: state.coveredEndFloor };
        }

        const target = resolveModelTarget({
          config,
          store,
          dataRoot,
          stateRoot: store.stateRoot,
        });

        // Process eligible chunks sequentially (8 turns each by default), checking abort/epoch between chunks
        let cursor = 0;
        while (eligibleTurns.length - cursor >= config.chunkTurns) {
          if (isStaleOrAborted() || checkForegroundStatus().busy) {
            return { ok: true, aborted: true, compressedChunks, mergedL2Count, coveredEndFloor: state.coveredEndFloor };
          }

          const chunk = eligibleTurns.slice(cursor, cursor + config.chunkTurns);
          const startFloor = chunk[0].startFloor;
          const endFloor = chunk[chunk.length - 1].endFloor;
          const cleanedLines = [];
          for (let f = startFloor; f <= endFloor; f += 1) {
            const line = cleanFloorForSummary(messages[f]);
            if (line) cleanedLines.push(line);
          }

          const chapterIndex = Number(state.nextL1Seq) || (state.l1.length + state.archivedL1.length + 1);
          const prevLedger = normalizeAndConvergeLedger(state.ledger);

          const { data, latencyMs } = await invokeModelJson({
            target,
            systemPrompt: L1_SYSTEM_PROMPT,
            userPrompt: buildL1UserPrompt({ prevLedger, chapterIndex, startFloor, endFloor, cleanedLines }),
            signal: controller.signal,
            fetchImpl,
            stUpstreamUrl,
            csrfCache,
            ...(llmTimeoutMs !== undefined ? { timeoutMs: llmTimeoutMs } : {}),
          });

          if (isStaleOrAborted()) {
            return { ok: true, aborted: true, compressedChunks, mergedL2Count };
          }

          const nextLedger = normalizeAndConvergeLedger(data.ledger, prevLedger);
          const l1Node = {
            id: `L1-${chapterIndex}`,
            chapterIndex,
            startFloor,
            endFloor,
            turnCount: chunk.length,
            title: truncateBounded(data.title || `第${chapterIndex}章`, LEDGER_LIMITS.l1TitleMaxChars),
            summary: truncateBounded(data.summary || "", LEDGER_LIMITS.l1SummaryMaxChars),
            prefixSignature: computePrefixSignature(digests, endFloor),
            ledgerSnapshot: structuredClone(nextLedger),
            createdAt: new Date().toISOString(),
          };

          state.l1.push(l1Node);
          state.nextL1Seq = chapterIndex + 1;
          state.coveredEndFloor = endFloor;
          state.ledger = nextLedger;
          updateLatencyMeta(state, target, latencyMs);
          store.writeChatLedger(characterId, chatId, state);

          compressedChunks += 1;
          cursor += config.chunkTurns;
        }

        // Roll over to L2 independently when active L1 reaches l2MergeChunks (default 6),
        // even if a previous run was preempted right after writing the 6th L1 node.
        while (state.l1.length >= config.l2MergeChunks) {
          if (isStaleOrAborted() || checkForegroundStatus().busy) {
            return { ok: true, aborted: true, compressedChunks, mergedL2Count, coveredEndFloor: state.coveredEndFloor };
          }
          const batch = state.l1.slice(0, config.l2MergeChunks);
          const volumeIndex = Number(state.nextL2Seq) || (state.l2.length + 1);
          const lastInBatch = batch[batch.length - 1];

          const l2Res = await invokeModelJson({
            target,
            systemPrompt: L2_SYSTEM_PROMPT,
            userPrompt: buildL2UserPrompt({ volumeIndex, chapters: batch }),
            signal: controller.signal,
            fetchImpl,
            stUpstreamUrl,
            csrfCache,
            ...(llmTimeoutMs !== undefined ? { timeoutMs: llmTimeoutMs } : {}),
          });

          if (isStaleOrAborted()) {
            return { ok: true, aborted: true, compressedChunks, mergedL2Count };
          }

          const l2Node = {
            id: `L2-${volumeIndex}`,
            volumeIndex,
            startFloor: batch[0].startFloor,
            endFloor: lastInBatch.endFloor,
            mergedL1Ids: batch.map((c) => c.id),
            title: truncateBounded(l2Res.data.title || `第${volumeIndex}卷`, LEDGER_LIMITS.l2TitleMaxChars),
            summary: truncateBounded(l2Res.data.summary || "", LEDGER_LIMITS.l2SummaryMaxChars),
            prefixSignature: lastInBatch.prefixSignature,
            ledgerSnapshot: structuredClone(lastInBatch.ledgerSnapshot),
            createdAt: new Date().toISOString(),
          };

          state.l2.push(l2Node);
          state.nextL2Seq = volumeIndex + 1;
          state.archivedL1 = [...state.archivedL1, ...batch].slice(-LEDGER_LIMITS.maxArchivedL1);
          state.l1 = state.l1.slice(config.l2MergeChunks);
          updateLatencyMeta(state, target, l2Res.latencyMs);
          store.writeChatLedger(characterId, chatId, state);
          mergedL2Count += 1;
        }

        return { ok: true, skipped: false, compressedChunks, mergedL2Count, coveredEndFloor: state.coveredEndFloor };
      } catch (err) {
        if (
          err?.code === "LEDGER_REBUILD_ABORTED"
          || err?.code === "LEDGER_PREEMPTED"
          || err?.name === "AbortError"
          || isStaleOrAborted()
        ) {
          return { ok: true, aborted: true, compressedChunks, mergedL2Count };
        }
        // Record redacted lastError cleanly and stop (ZERO retry timers!)
        const safeError = redactSensitiveText(err?.message || String(err));
        try {
          if (!isStaleOrAborted()) {
            const existing = store.readChatLedger(characterId, chatId) || createEmptyChatLedgerState({ characterId, chatId });
            existing.modelMeta = {
              ...(isRecord(existing.modelMeta) ? existing.modelMeta : {}),
              lastError: safeError.slice(0, 320),
              lastErrorAt: new Date().toISOString(),
            };
            store.writeChatLedger(characterId, chatId, existing);
          }
        } catch {
          // never throw on telemetry/error persistence
        }
        return { ok: false, error: safeError, compressedChunks, mergedL2Count };
      } finally {
        if (inFlightRuns.get(key)?.controller === controller) {
          inFlightRuns.delete(key);
        }
      }
    })();

    runEntry.promise = runPromise;
    return runPromise;
  }

  function finishNotify(characterId, chatId, inlineChat, messages, deferIfCooldown) {
    if (closed) return { ok: false, action: "closed" };
    if (Array.isArray(messages) && messages.length > 0) {
      loadOrInheritState(characterId, chatId, computeFloorDigests(messages));
    }

    const key = lockKeyFor(characterId, chatId);
    if (inFlightRuns.has(key)) {
      return { ok: true, action: "in_flight" };
    }

    const fg = checkForegroundStatus();
    if (fg.busy) {
      if (fg.reason === "foreground_cooldown" && deferIfCooldown) {
        clearPendingTimer(key);
        const timer = setTimeout(() => {
          pendingCooldownTimers.delete(key);
          if (!closed && !checkForegroundStatus().busy) {
            void compressChatNow({ characterId, chatId, chat: inlineChat });
          }
        }, fg.remainingCooldownMs);
        if (typeof timer.unref === "function") timer.unref();
        pendingCooldownTimers.set(key, timer);
        return { ok: true, action: "scheduled", deferMs: fg.remainingCooldownMs };
      }
      return { ok: true, action: "deferred", reason: fg.reason };
    }

    void compressChatNow({ characterId, chatId, chat: Array.isArray(inlineChat) ? inlineChat : messages });
    return { ok: true, action: "started" };
  }

  function notify({ characterId, chatId, chat = null, deferIfCooldown = true }) {
    if (closed) return { ok: false, action: "closed" };
    const config = store.readConfig();
    if (!store.isCharacterEnabled(config, characterId)) {
      return { ok: true, action: "disabled" };
    }

    if (Array.isArray(chat)) {
      return finishNotify(characterId, chatId, chat, chat, deferIfCooldown);
    }

    return resolveChatMessagesAsync(characterId, chatId, null).then((messages) =>
      finishNotify(characterId, chatId, null, messages, deferIfCooldown),
    );
  }

  function finishRebuild(key, myEpoch, prev, characterId, chatId, inlineChat, messages) {
    if (closed || getEpoch(key) !== myEpoch) {
      return { ok: true, action: "superseded" };
    }
    const fresh = createEmptyChatLedgerState({ characterId, chatId });
    if (Array.isArray(messages) && messages.length > 0) {
      fresh.floorDigests = computeFloorDigests(messages);
    }
    store.writeChatLedger(characterId, chatId, fresh);

    const fg = checkForegroundStatus();
    if (fg.busy) {
      return { ok: true, action: "reset_deferred", reason: fg.reason };
    }
    const nextChat = Array.isArray(inlineChat) ? inlineChat : messages;
    if (prev) {
      void prev.promise.finally(() => {
        if (!closed && getEpoch(key) === myEpoch && !checkForegroundStatus().busy) {
          void compressChatNow({ characterId, chatId, chat: nextChat });
        }
      });
    } else {
      void compressChatNow({ characterId, chatId, chat: nextChat });
    }
    return { ok: true, action: "started" };
  }

  function rebuild({ characterId, chatId, chat = null }) {
    if (closed) return { ok: false, action: "closed" };
    const key = lockKeyFor(characterId, chatId);
    const myEpoch = bumpEpoch(key);
    clearPendingTimer(key);

    const prev = inFlightRuns.get(key);
    if (prev) {
      const abortErr = new Error("Aborted by ledger rebuild");
      abortErr.name = "AbortError";
      abortErr.code = "LEDGER_REBUILD_ABORTED";
      try {
        prev.controller.abort(abortErr);
      } catch {
        // ignore abort listener errors
      }
    }

    if (Array.isArray(chat)) {
      return finishRebuild(key, myEpoch, prev, characterId, chatId, chat, chat);
    }

    return resolveChatMessagesAsync(characterId, chatId, null).then((messages) =>
      finishRebuild(key, myEpoch, prev, characterId, chatId, null, messages),
    );
  }

  function getState({ characterId = null, chatId = null } = {}) {
    const config = store.getPublicConfig();
    const nativeSummarize = detectNativeSummarizeConflict(dataRoot);
    let chatState = null;
    if (characterId && chatId) {
      chatState = store.readChatLedger(characterId, chatId);
    }
    return {
      ok: true,
      config,
      inFlight: characterId && chatId ? inFlightRuns.has(lockKeyFor(characterId, chatId)) : inFlightRuns.size > 0,
      nativeSummarizeConflict: nativeSummarize.conflict,
      nativeSummarizeConflictDetail: nativeSummarize.detail,
      chatState: chatState
        ? {
          characterId: chatState.characterId,
          chatId: chatState.chatId,
          coveredEndFloor: chatState.coveredEndFloor || 0,
          totalFloors: Array.isArray(chatState.floorDigests) ? chatState.floorDigests.length : 0,
          l2: Array.isArray(chatState.l2) ? chatState.l2 : [],
          l1: Array.isArray(chatState.l1) ? chatState.l1 : [],
          ledger: normalizeAndConvergeLedger(chatState.ledger),
          inheritedFromChatId: chatState.inheritedFromChatId || null,
          modelMeta: isRecord(chatState.modelMeta) ? chatState.modelMeta : null,
          updatedAt: chatState.updatedAt || null,
        }
        : null,
    };
  }

  function getConfig() {
    return {
      ok: true,
      config: store.getPublicConfig(),
    };
  }

  function updateConfig(patch) {
    if (!isRecord(patch)) {
      const err = new Error("Config patch must be a JSON object");
      err.code = "LEDGER_BAD_REQUEST";
      throw err;
    }
    const cleanPatch = { ...patch };
    if (isRecord(patch.model)) {
      const nextModel = { ...patch.model };
      if (Object.prototype.hasOwnProperty.call(nextModel, "customUrl")) {
        if (typeof nextModel.customUrl === "string" && nextModel.customUrl.trim()) {
          nextModel.customUrl = validateHttpEndpointUrl(nextModel.customUrl);
        } else if (nextModel.customUrl !== null && nextModel.customUrl !== "") {
          validateHttpEndpointUrl(nextModel.customUrl);
        }
      }
      if (Object.prototype.hasOwnProperty.call(nextModel, "apiKey")) {
        const rawKey = nextModel.apiKey;
        delete nextModel.apiKey;
        if (typeof rawKey === "string") {
          store.writeSecrets({ customApiKey: rawKey });
        } else if (rawKey === null) {
          store.writeSecrets({ customApiKey: null });
        }
      }
      cleanPatch.model = nextModel;
    }
    store.writeConfig(cleanPatch);
    return {
      ok: true,
      config: store.getPublicConfig(),
    };
  }

  function shutdown() {
    closed = true;
    clearAllPendingTimers();
    const err = new Error("Ledger engine shutdown");
    err.name = "AbortError";
    err.code = "LEDGER_PREEMPTED";
    for (const run of inFlightRuns.values()) {
      try {
        run.controller.abort(err);
      } catch {
        // ignore
      }
    }
  }

  return {
    store,
    getContext,
    notify,
    compressChatNow,
    rebuild,
    getState,
    getConfig,
    updateConfig,
    preemptForForegroundGeneration,
    markForegroundGenerationEnd,
    shutdown,
  };
}
