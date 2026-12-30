/**
 * Fingerprinted L1/L2 story forest, spoiler-free rollback checkpoints,
 * zero-LLM branch cloning, and deterministic bounded ledger convergence.
 */
import crypto from "node:crypto";
import { cleanMessageText } from "./cleaner.mjs";
import { LEDGER_CHAT_SCHEMA, redactSensitiveText } from "./store.mjs";

export const LEDGER_LIMITS = Object.freeze({
  sceneBriefMaxChars: 120,
  maxFacts: 16,
  factMaxChars: 120,
  maxOpenThreads: 12,
  maxResolvedThreads: 6,
  threadMaxChars: 100,
  maxPromptChars: 4500,
  l1TitleMaxChars: 40,
  l1SummaryMaxChars: 420,
  l2TitleMaxChars: 50,
  l2SummaryMaxChars: 600,
  maxArchivedL1: 64,
});

function isRecord(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function truncateBounded(raw, maxChars) {
  const cleaned = redactSensitiveText(cleanMessageText(String(raw ?? ""), { maxChars: 0 }))
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "";
  if (cleaned.length <= maxChars) return cleaned;
  return `${cleaned.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

export function createEmptyLedger() {
  return {
    scene_brief: "",
    facts: [],
    open_threads: [],
    resolved_threads: [],
  };
}

function dedupeBoundedList(items, { maxItems, maxItemChars, excludeNormalized = null }) {
  const seen = new Set();
  const list = [];
  for (const raw of Array.isArray(items) ? items : []) {
    const val = truncateBounded(raw, maxItemChars);
    if (!val) continue;
    const norm = val.toLowerCase();
    if (excludeNormalized && excludeNormalized.has(norm)) continue;
    if (seen.has(norm)) continue;
    seen.add(norm);
    list.push(val);
  }
  if (list.length > maxItems) {
    return list.slice(list.length - maxItems);
  }
  return list;
}

/**
 * Deterministic capacity convergence — never throws even on malformed or oversized LLM outputs.
 */
export function normalizeAndConvergeLedger(rawLedger, fallbackLedger = null) {
  const src = isRecord(rawLedger) ? rawLedger : {};
  const fb = isRecord(fallbackLedger) ? fallbackLedger : createEmptyLedger();

  const rawScene = typeof src.scene_brief === "string" ? src.scene_brief : fb.scene_brief;
  const scene_brief = truncateBounded(rawScene, LEDGER_LIMITS.sceneBriefMaxChars);

  const rawResolved = Array.isArray(src.resolved_threads) ? src.resolved_threads : fb.resolved_threads;
  const resolved_threads = dedupeBoundedList(rawResolved, {
    maxItems: LEDGER_LIMITS.maxResolvedThreads,
    maxItemChars: LEDGER_LIMITS.threadMaxChars,
  });
  const resolvedSet = new Set(resolved_threads.map((t) => t.toLowerCase()));

  const rawFacts = Array.isArray(src.facts) ? src.facts : fb.facts;
  const facts = dedupeBoundedList(rawFacts, {
    maxItems: LEDGER_LIMITS.maxFacts,
    maxItemChars: LEDGER_LIMITS.factMaxChars,
  });

  const rawOpen = Array.isArray(src.open_threads) ? src.open_threads : fb.open_threads;
  const open_threads = dedupeBoundedList(rawOpen, {
    maxItems: LEDGER_LIMITS.maxOpenThreads,
    maxItemChars: LEDGER_LIMITS.threadMaxChars,
    excludeNormalized: resolvedSet,
  });

  return {
    scene_brief,
    facts,
    open_threads,
    resolved_threads,
  };
}

export function normalizeFloorForDigest(floor) {
  return {
    is_user: Boolean(floor?.is_user),
    is_system: Boolean(floor?.is_system),
    name: typeof floor?.name === "string" ? floor.name : "",
    mes: typeof floor?.mes === "string" ? floor.mes : "",
  };
}

export function computeFloorDigest(floor) {
  const canonical = JSON.stringify(normalizeFloorForDigest(floor));
  return crypto.createHash("sha256").update(canonical, "utf8").digest("hex");
}

export function computeFloorDigests(chat) {
  if (!Array.isArray(chat)) return [];
  return chat.map((floor) => computeFloorDigest(floor));
}

export function computePrefixSignature(floorDigests, endFloor) {
  if (!Array.isArray(floorDigests) || endFloor < 0 || endFloor >= floorDigests.length) {
    return "";
  }
  const joined = floorDigests.slice(0, endFloor + 1).join("\n");
  return crypto.createHash("sha256").update(joined, "utf8").digest("hex");
}

export function longestCommonPrefixLength(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b)) return 0;
  const len = Math.min(a.length, b.length);
  let i = 0;
  while (i < len && a[i] === b[i]) {
    i += 1;
  }
  return i;
}

/**
 * Segments a SillyTavern chat array into user-initiated complete turns.
 * Floor 0 (if non-user greeting) stays outside turns as the opening prologue.
 */
export function segmentChatIntoTurns(chat) {
  if (!Array.isArray(chat) || chat.length === 0) return [];
  const turns = [];
  let current = null;

  for (let i = 0; i < chat.length; i += 1) {
    const floor = chat[i];
    if (!floor || typeof floor !== "object") continue;
    if (floor.is_system) {
      if (current) current.endFloor = i;
      continue;
    }
    if (floor.is_user) {
      if (current) {
        turns.push(current);
      }
      current = {
        turnIndex: turns.length,
        startFloor: i,
        endFloor: i,
        hasAssistantReply: false,
      };
    } else if (current) {
      current.endFloor = i;
      current.hasAssistantReply = true;
    }
  }
  if (current) {
    turns.push(current);
  }
  return turns;
}

export function countSkippedModerationNodes(state) {
  let count = 0;
  for (const list of [state?.l1, state?.archivedL1]) {
    if (!Array.isArray(list)) continue;
    for (const node of list) {
      if (isRecord(node) && node.status === "skipped_moderation") {
        count += 1;
      }
    }
  }
  return count;
}

export function createEmptyChatLedgerState({ characterId, chatId }) {
  return {
    schema: LEDGER_CHAT_SCHEMA,
    rev: 0,
    historyFloorOffset: 0,
    characterId: String(characterId || ""),
    chatId: String(chatId || ""),
    floorDigests: [],
    coveredEndFloor: 0,
    nextL1Seq: 1,
    nextL2Seq: 1,
    l2: [],
    l1: [],
    archivedL1: [],
    ledger: createEmptyLedger(),
    inheritedFromChatId: null,
    modelMeta: {
      mode: "follow_main",
      source: null,
      model: null,
      lastLatencyMs: null,
      avgLatencyMs: null,
      totalCalls: 0,
      lastError: null,
      lastCompressedAt: null,
      consecutiveModerationSkips: 0,
      skippedModerationCount: 0,
      moderationPaused: false,
      pauseReason: null,
      moderationPausedModelSig: null,
    },
    updatedAt: null,
  };
}

function isValidNodeAtDigests(node, digests, matchLen) {
  if (!isRecord(node)) return false;
  const endFloor = Number(node.endFloor);
  if (!Number.isInteger(endFloor) || endFloor < 0 || endFloor >= matchLen || endFloor >= digests.length) {
    return false;
  }
  if (typeof node.prefixSignature !== "string" || !node.prefixSignature) return false;
  return node.prefixSignature === computePrefixSignature(digests, endFloor);
}

/**
 * Reconciles persisted L2/L1 forest against current floorDigests.
 * On edit/delete/Swipe, rolls back to the longest matching checkpoint and restores
 * its exact ledgerSnapshot so zero future spoilers survive.
 */
export function reconcileForestWithDigests(state, currentDigests) {
  const prevDigests = Array.isArray(state.floorDigests) ? state.floorDigests : [];
  const matchLen = prevDigests.length > 0
    ? longestCommonPrefixLength(prevDigests, currentDigests)
    : currentDigests.length;

  const origL2 = Array.isArray(state.l2) ? state.l2 : [];
  const origL1 = Array.isArray(state.l1) ? state.l1 : [];
  const origArchivedL1 = Array.isArray(state.archivedL1) ? state.archivedL1 : [];

  const validL2 = [];
  let droppedL2Count = 0;
  for (const node of origL2) {
    if (droppedL2Count === 0 && isValidNodeAtDigests(node, currentDigests, matchLen)) {
      validL2.push(node);
    } else {
      droppedL2Count += 1;
    }
  }

  const lastValidL2End = validL2.length > 0 ? validL2[validL2.length - 1].endFloor : 0;

  let validL1 = [];
  let validArchivedL1 = [];
  let droppedL1Count = 0;

  if (droppedL2Count > 0) {
    // Some L2 volume(s) were invalidated: keep archivedL1 covered by surviving L2s,
    // and promote still-valid archivedL1 checkpoints beyond surviving L2s back into active l1!
    for (const arch of origArchivedL1) {
      if (!isValidNodeAtDigests(arch, currentDigests, matchLen)) continue;
      if (arch.endFloor <= lastValidL2End) {
        validArchivedL1.push(arch);
      } else {
        validL1.push(arch);
      }
    }
    for (const node of origL1) {
      if (isValidNodeAtDigests(node, currentDigests, matchLen) && node.endFloor > lastValidL2End) {
        validL1.push(node);
      } else {
        droppedL1Count += 1;
      }
    }
    validL1.sort((a, b) => a.endFloor - b.endFloor);
  } else {
    validArchivedL1 = origArchivedL1.filter((arch) => isValidNodeAtDigests(arch, currentDigests, matchLen));
    for (const node of origL1) {
      if (isValidNodeAtDigests(node, currentDigests, matchLen)) {
        validL1.push(node);
      } else {
        droppedL1Count += 1;
      }
    }
  }

  const rolledBack = droppedL1Count > 0 || droppedL2Count > 0;
  const latestNode = validL1.length > 0
    ? validL1[validL1.length - 1]
    : (validL2.length > 0 ? validL2[validL2.length - 1] : null);

  state.l2 = validL2;
  state.l1 = validL1;
  state.archivedL1 = validArchivedL1;
  state.floorDigests = currentDigests.slice();
  state.coveredEndFloor = latestNode ? latestNode.endFloor : 0;
  const rawOffset = Number.isInteger(state.historyFloorOffset) && state.historyFloorOffset > 0
    ? state.historyFloorOffset
    : 0;
  if (currentDigests.length === 0) {
    state.historyFloorOffset = 0;
  } else if (rawOffset >= currentDigests.length) {
    state.historyFloorOffset = Math.max(0, currentDigests.length - 1);
  } else {
    state.historyFloorOffset = rawOffset;
  }

  if (rolledBack || !latestNode) {
    state.ledger = latestNode && isRecord(latestNode.ledgerSnapshot)
      ? normalizeAndConvergeLedger(latestNode.ledgerSnapshot)
      : createEmptyLedger();
    if (isRecord(state.modelMeta)) {
      state.modelMeta.skippedModerationCount = countSkippedModerationNodes(state);
    }
  }

  return {
    rolledBack,
    droppedL1Count,
    droppedL2Count,
    coveredEndFloor: state.coveredEndFloor,
    matchLen,
  };
}

/**
 * Finds the sibling chat ledger with the longest matching checkpoint prefix
 * and deep-clones its matching L2/L1 checkpoints & ledgerSnapshot with 0 LLM calls.
 */
export function findBestBranchDonor(targetDigests, siblingLedgers, { characterId, chatId }) {
  if (!Array.isArray(targetDigests) || targetDigests.length === 0) return null;
  if (!Array.isArray(siblingLedgers) || siblingLedgers.length === 0) return null;

  let best = null;

  for (const donor of siblingLedgers) {
    if (!isRecord(donor) || !Array.isArray(donor.floorDigests) || donor.floorDigests.length === 0) continue;
    const lcp = longestCommonPrefixLength(targetDigests, donor.floorDigests);
    if (lcp <= 1) continue;

    // Clone donor and reconcile against targetDigests
    const candidate = structuredClone(donor);
    reconcileForestWithDigests(candidate, targetDigests);
    const inheritedEnd = candidate.coveredEndFloor || 0;
    if (inheritedEnd <= 0 || (candidate.l1.length === 0 && candidate.l2.length === 0)) continue;

    if (
      !best
      || inheritedEnd > best.inheritedEnd
      || (inheritedEnd === best.inheritedEnd && lcp > best.lcp)
    ) {
      best = { inheritedEnd, lcp, donorChatId: donor.chatId || null, state: candidate };
    }
  }

  if (!best) return null;

  const cloned = best.state;
  cloned.schema = LEDGER_CHAT_SCHEMA;
  cloned.characterId = String(characterId || cloned.characterId || "");
  cloned.chatId = String(chatId || "");
  cloned.inheritedFromChatId = best.donorChatId;
  cloned.nextL1Seq = Math.max(
    Number(cloned.nextL1Seq) || 1,
    cloned.l1.length + cloned.archivedL1.length + 1,
  );
  cloned.nextL2Seq = Math.max(Number(cloned.nextL2Seq) || 1, cloned.l2.length + 1);
  return cloned;
}

/**
 * Computes the safe ghost-window cut boundary (`coveredEndFloor`):
 * floors 1..cutEndFloor may be omitted from coreChat while keeping floor 0
 * and at least `keepRecentTurns` complete user turns verbatim.
 */
export function computeEffectiveCutEndFloor(chat, state, keepRecentTurns) {
  const covered = Number(state?.coveredEndFloor || 0);
  if (covered <= 0) return 0;
  const hasSummaries = (Array.isArray(state?.l1) && state.l1.length > 0)
    || (Array.isArray(state?.l2) && state.l2.length > 0);
  if (!hasSummaries) return 0;

  if (!Array.isArray(chat) || chat.length === 0) {
    return covered;
  }

  const turns = segmentChatIntoTurns(chat);
  if (turns.length <= keepRecentTurns) return 0;
  const protectedStartFloor = turns[turns.length - keepRecentTurns].startFloor;
  const maxAllowedCut = protectedStartFloor - 1;
  if (maxAllowedCut < 1) return 0;
  return Math.min(covered, maxAllowedCut);
}

/**
 * Renders `<nora_story_memory>...</nora_story_memory>` strictly bounded to <= maxChars (default 4500).
 */
export function buildMemoryPromptBlock(state, { maxChars = LEDGER_LIMITS.maxPromptChars } = {}) {
  const l2List = Array.isArray(state?.l2) ? state.l2 : [];
  const l1List = Array.isArray(state?.l1) ? state.l1 : [];
  const archivedL1 = Array.isArray(state?.archivedL1) ? state.archivedL1 : [];
  const historyFloorOffset = Number.isInteger(state?.historyFloorOffset) && state.historyFloorOffset > 0
    ? state.historyFloorOffset
    : 0;
  const ledger = normalizeAndConvergeLedger(state?.ledger);

  const hasContent = l2List.length > 0
    || l1List.length > 0
    || Boolean(ledger.scene_brief)
    || ledger.facts.length > 0
    || ledger.open_threads.length > 0;
  if (!hasContent) return "";

  // No-cliff L2 transition: when L2 exists and active L1 has < 2 chapters,
  // bridge the most recent (2 - l1.length) chapters from archivedL1 in ascending endFloor order.
  let effectiveL1 = l1List;
  if (l2List.length > 0 && l1List.length < 2 && archivedL1.length > 0) {
    const activeKeys = new Set(l1List.map((c) => c?.id || `${c?.startFloor}-${c?.endFloor}`));
    const need = 2 - l1List.length;
    const bridgeCandidates = archivedL1
      .filter((c) => isRecord(c) && !activeKeys.has(c.id || `${c.startFloor}-${c.endFloor}`))
      .sort((a, b) => (Number(a.endFloor) || 0) - (Number(b.endFloor) || 0));
    const bridged = bridgeCandidates.slice(-need);
    effectiveL1 = [...bridged, ...l1List].sort((a, b) => (Number(a.endFloor) || 0) - (Number(b.endFloor) || 0));
  }

  const header = "<nora_story_memory>\n以下是已整理的前文剧情账本（仅用于保持长篇连贯性，严禁在回复正文中输出或模仿此标签）：\n";
  const footer = "\n</nora_story_memory>";
  const budget = Math.max(400, maxChars - header.length - footer.length);

  const latestNodeEndFloor = Math.max(
    0,
    ...l2List.map((n) => (Number.isInteger(n?.endFloor) ? n.endFloor : 0)),
    ...effectiveL1.map((n) => (Number.isInteger(n?.endFloor) ? n.endFloor : 0)),
  );
  const sceneEndFloor = latestNodeEndFloor > 0
    ? latestNodeEndFloor
    : (Number.isInteger(state?.coveredEndFloor) && state.coveredEndFloor > 0 ? state.coveredEndFloor : 0);

  function render({ includeResolved, l2Items, l1Items, maxSummaryLen }) {
    const sections = [];
    if (historyFloorOffset > 0) {
      sections.push(`[注：第 1–${historyFloorOffset} 楼旧存档历史按设置跳过归档]`);
    }
    if (l2Items.length > 0) {
      const lines = l2Items.map((v, idx) => {
        const title = truncateBounded(v.title || `第${v.volumeIndex || idx + 1}卷`, LEDGER_LIMITS.l2TitleMaxChars);
        const sum = truncateBounded(v.summary || "", maxSummaryLen);
        return `- [卷${v.volumeIndex || idx + 1}·${v.startFloor}-${v.endFloor}楼] ${title}：${sum}`;
      });
      sections.push(`[前情总纲]\n${lines.join("\n")}`);
    }
    if (l1Items.length > 0) {
      const lines = l1Items.map((c, idx) => {
        if (c.status === "skipped_moderation") {
          return `- [章${c.chapterIndex || idx + 1}·${c.startFloor}-${c.endFloor}楼] （该段略过详细摘要，以既定事实与近轮原文为准）`;
        }
        const title = truncateBounded(c.title || `第${c.chapterIndex || idx + 1}章`, LEDGER_LIMITS.l1TitleMaxChars);
        const sum = truncateBounded(c.summary || "", maxSummaryLen);
        return `- [章${c.chapterIndex || idx + 1}·${c.startFloor}-${c.endFloor}楼] ${title}：${sum}`;
      });
      sections.push(`[分章回顾]\n${lines.join("\n")}`);
    }
    if (ledger.scene_brief) {
      const sceneHeading = sceneEndFloor > 0
        ? `[前情收束场景（至第 ${sceneEndFloor} 楼，后续进展以近期对话为准）]`
        : "[前情收束场景（后续进展以近期对话为准）]";
      sections.push(`${sceneHeading}\n${ledger.scene_brief}`);
    }
    if (ledger.facts.length > 0) {
      sections.push(`[既定事实]\n${ledger.facts.map((f) => `- ${f}`).join("\n")}`);
    }
    if (ledger.open_threads.length > 0) {
      sections.push(`[未解伏笔]\n${ledger.open_threads.map((t) => `- ${t}`).join("\n")}`);
    }
    if (includeResolved && ledger.resolved_threads.length > 0) {
      sections.push(`[已收束线索]\n${ledger.resolved_threads.map((t) => `- ${t}`).join("\n")}`);
    }
    return sections.join("\n\n");
  }

  // Progressive deterministic fitting: full -> drop resolved -> tighten summaries -> trim oldest L2 -> trim oldest L1
  const attempts = [
    { includeResolved: true, l2Items: l2List, l1Items: effectiveL1, maxSummaryLen: LEDGER_LIMITS.l2SummaryMaxChars },
    { includeResolved: false, l2Items: l2List, l1Items: effectiveL1, maxSummaryLen: LEDGER_LIMITS.l2SummaryMaxChars },
    { includeResolved: false, l2Items: l2List, l1Items: effectiveL1, maxSummaryLen: 260 },
    { includeResolved: false, l2Items: l2List.slice(-4), l1Items: effectiveL1, maxSummaryLen: 200 },
    { includeResolved: false, l2Items: l2List.slice(-2), l1Items: effectiveL1.slice(-4), maxSummaryLen: 160 },
    { includeResolved: false, l2Items: l2List.slice(-1), l1Items: effectiveL1.slice(-2), maxSummaryLen: 120 },
  ];

  for (const plan of attempts) {
    const body = render(plan);
    if (body.length <= budget) {
      return `${header}${body}${footer}`;
    }
  }

  const hardTrimmed = render(attempts[attempts.length - 1]).slice(0, budget - 1).trimEnd();
  return `${header}${hardTrimmed}…${footer}`;
}
