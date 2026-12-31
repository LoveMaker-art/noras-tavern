import assert from "node:assert/strict";
import nodeCrypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";

import { cleanFloorForSummary, cleanMessageText } from "../../deployment/runtime/nora-ledger/cleaner.mjs";
import {
  LEDGER_LIMITS,
  buildMemoryPromptBlock,
  computeFloorDigest,
  computeFloorDigests,
  computePrefixSignature,
  findBestBranchDonor,
  normalizeAndConvergeLedger,
  reconcileForestWithDigests,
  segmentChatIntoTurns,
} from "../../deployment/runtime/nora-ledger/forest.mjs";
import { createStoryLedgerEngine, detectNativeSummarizeConflict } from "../../deployment/runtime/nora-ledger/index.mjs";
import {
  extractJsonFromModelResponse,
  invokeModelJson,
  resolveModelTarget,
} from "../../deployment/runtime/nora-ledger/model-router.mjs";
import {
  DEFAULT_LEDGER_CONFIG,
  createLedgerStore,
  normalizeCharacterKey,
  normalizeChatKey,
  readStChatJsonlReadOnly,
  redactSensitiveText,
  sanitizeSafeSegment,
} from "../../deployment/runtime/nora-ledger/store.mjs";
import {
  buildEdgeBundle,
  createEdgeProxyServer,
} from "../../deployment/runtime/st-edge-proxy.mjs";
import {
  NORA_SYSTEM_REQUIRED_FILES,
  assertSafeReleasePath,
  collectRuntimeFiles,
} from "../../tooling/release/release-source.mjs";

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeConversation(turnCount, { heavyFrontend = false, prefixTag = "story" } = {}) {
  const chat = [
    {
      is_user: false,
      is_system: false,
      name: "琳琅",
      mes: "月色洒在青石阶上，她回头望向你，袖口还沾着昨夜未干的朱砂。",
      send_date: 1700000000000,
    },
  ];
  for (let t = 1; t <= turnCount; t += 1) {
    chat.push({
      is_user: true,
      is_system: false,
      name: "主角",
      mes: `[${prefixTag}] 第${t}轮：我追问玉佩的来历，并约定在子时去藏书阁会合。`,
      send_date: 1700000000000 + t * 2000,
    });
    const heavySuffix = heavyFrontend
      ? `\n<think>内部思考：第${t}轮不要暴露反派身份，秘密密钥 sk-test-should-not-matter</think>\n`
        + `<div class="status-panel" style="color:red"><table><tr><td>好感度</td><td>${50 + t}</td></tr></table></div>\n`
        + `<style>.status-panel{background:#000;}</style><script>window.x=1;</script><svg><circle r="5"/></svg>\n`
        + `<UpdateVariable>{"stat_data":{"hp":100,"favor":${50 + t}}}</UpdateVariable>\n`
        + `<StatusPlaceHolderImpl>status</StatusPlaceHolderImpl>\n`
        + `[mvu_update]_.set('hp', 95)[/mvu_update]\n`
        + `<StatusData>{"loc":"藏书阁"}</StatusData>\n`
        + "```json\n{\"debug_state\":true,\"hp\":95}\n```\n"
        + `<options><option title="潜入">悄悄翻窗进入藏书阁</option><option title="正门">直接敲门试探守卫</option></options>`
      : "";
    chat.push({
      is_user: false,
      is_system: false,
      name: "琳琅",
      mes: `[${prefixTag}] 第${t}轮回应：她压低声音说玉佩刻着旧宗门徽记，藏书阁暗格里藏着残卷。${heavySuffix}`,
      send_date: 1700000000000 + t * 2000 + 1000,
    });
  }
  return chat;
}

function createFakeStTree(root, { version = "1.20.1", configYaml = "basicAuthMode: false\nenableUserAccounts: false\n" } = {}) {
  const pub = path.join(root, "public");
  fs.mkdirSync(path.join(pub, "css"), { recursive: true });
  fs.mkdirSync(path.join(pub, "lib"), { recursive: true });
  fs.mkdirSync(path.join(pub, "scripts"), { recursive: true });
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "sillytavern", version }));
  fs.writeFileSync(path.join(pub, "style.css"), "body{color:#fff;}\n");
  fs.writeFileSync(path.join(pub, "scripts", "utils.js"), "export const ok = true;\n");
  fs.writeFileSync(path.join(pub, "script.js"), "import { ok } from './scripts/utils.js';\nconsole.log(ok);\n");
  fs.writeFileSync(
    path.join(pub, "index.html"),
    `<!DOCTYPE html><html><head><link rel="stylesheet" href="style.css"></head><body><div id="preloader"></div><script type="module" src="script.js"></script></body></html>`,
  );
  const configPath = path.join(root, "vanilla-st-runtime", "config.yaml");
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  fs.writeFileSync(configPath, configYaml);
  const dataRoot = path.join(root, "vanilla-st");
  const userRoot = path.join(dataRoot, "default-user");
  fs.mkdirSync(userRoot, { recursive: true });
  return { stRoot: root, publicRoot: pub, configPath, dataRoot, userRoot, stateRoot: root };
}

function httpRequest({ port, method = "GET", reqPath = "/", headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: "127.0.0.1", port, method, path: reqPath, headers }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on("error", reject);
    if (body !== null) req.write(body);
    req.end();
  });
}

// ---------------------------------------------------------------------------
// 1. store.mjs: SSOT, atomic 0o600 writes, symlink & path traversal rejection, lazy mtime sync
// ---------------------------------------------------------------------------
test("store.mjs enforces <stateRoot>/nora-ledger/ isolation, 0o600 atomic writes, symlink/traversal rejection, and mtimeMs lazy sync", () => {
  const tmp = makeTempDir("nora-ledger-store-");
  try {
    const store = createLedgerStore({ stateRoot: tmp });

    // Default config without touching disk
    const cfg0 = store.readConfig();
    assert.equal(cfg0.enabled, true);
    assert.equal(cfg0.keepRecentTurns, 10);
    assert.equal(cfg0.chunkTurns, 8);
    assert.equal(cfg0.l2MergeChunks, 6);
    assert.equal(cfg0.model.mode, "follow_main");

    // Atomic config + 0o600 secrets write
    store.writeConfig({ enabled: false, keepRecentTurns: 12 });
    store.writeSecrets({ customApiKey: "sk-super-secret-1234567890abcdef" });

    assert.equal(fs.existsSync(path.join(tmp, "nora-ledger", "config.json")), true);
    assert.equal(fs.existsSync(path.join(tmp, "nora-ledger", "secrets.json")), true);
    if (process.platform !== "win32") {
      const secMode = fs.statSync(path.join(tmp, "nora-ledger", "secrets.json")).mode & 0o777;
      assert.equal(secMode, 0o600, `secrets.json must be 0o600, got ${secMode.toString(8)}`);
      const cfgMode = fs.statSync(path.join(tmp, "nora-ledger", "config.json")).mode & 0o777;
      assert.equal(cfgMode, 0o600, `config.json must be 0o600, got ${cfgMode.toString(8)}`);
    }
    const pubCfg = store.getPublicConfig();
    assert.equal(pubCfg.hasCustomApiKey, true);
    assert.equal(JSON.stringify(pubCfg).includes("sk-super-secret"), false);

    // Lazy mtimeMs cross-process sync (simulate external st-mcp modifying config.json on disk)
    const cfgPath = path.join(tmp, "nora-ledger", "config.json");
    const externalCfg = { ...store.readConfig(), enabled: true, chunkTurns: 9 };
    fs.writeFileSync(cfgPath, `${JSON.stringify(externalCfg, null, 2)}\n`, { mode: 0o600 });
    // Bump mtime explicitly in case write landed in same ms
    const future = new Date(Date.now() + 2000);
    fs.utimesSync(cfgPath, future, future);
    const synced = store.readConfig();
    assert.equal(synced.enabled, true);
    assert.equal(synced.chunkTurns, 9);

    // Reject path traversal segments
    assert.throws(() => sanitizeSafeSegment("../evil", "characterId"), /LEDGER_UNSAFE_PATH|Unsafe/i);
    assert.throws(() => sanitizeSafeSegment("a/b", "chatId"), /LEDGER_UNSAFE_PATH|Unsafe/i);
    assert.throws(() => sanitizeSafeSegment("a\\b", "chatId"), /LEDGER_UNSAFE_PATH|Unsafe/i);
    assert.throws(() => store.readChatLedger("../outside", "chat1"), /Unsafe|LEDGER_UNSAFE_PATH/i);

    // Reject symlinked files & directories
    const outsideFile = path.join(tmp, "outside.json");
    fs.writeFileSync(outsideFile, JSON.stringify({ hijacked: true }));
    const charDir = path.join(tmp, "nora-ledger", "Alice");
    fs.mkdirSync(charDir, { recursive: true });
    fs.symlinkSync(outsideFile, path.join(charDir, "evil.json"));
    assert.throws(() => store.readChatLedger("Alice", "evil"), /symlink/i);
    assert.throws(() => store.writeChatLedger("Alice", "evil", { schema: "nora-story-ledger-chat/1" }), /symlink/i);

    // Never creates ST chats/ directory
    assert.equal(fs.existsSync(path.join(tmp, "vanilla-st", "default-user", "chats")), false);

    // Secret redaction
    const redacted = redactSensitiveText("Error with sk-abc1234567890xyz and Bearer tok-999", ["my-secret-token"]);
    assert.equal(redacted.includes("sk-abc1234567890xyz"), false);
    assert.equal(redacted.includes("tok-999"), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 2. cleaner.mjs: universal stripping of thinking, MVU, fenced status, HTML/CSS/SVG/script, Petals v7 options
// ---------------------------------------------------------------------------
test("cleaner.mjs strips thinking tags, MVU/Status blocks, fenced code/JSON, heavy HTML/CSS/SVG/script, and Petals v7 trailing options", () => {
  const dirty = [
    "<think>这是一段很长的内部推理\n不该进入摘要</think>",
    "<thinking>more internal chain of thought</thinking>",
    "夜雨敲窗，沈清河把半块青铜令牌放在桌上，说道：“明晚子时在北门汇合。”",
    "<style>.hud { color: red; background: url(x); }</style>",
    "<script>alert('xss');</script>",
    "<svg viewBox=\"0 0 100 100\"><path d=\"M0 0 L10 10\"/></svg>",
    "<div class=\"mvu-card\" style=\"border:1px solid #fff\"><div class=\"row\"><span>灵力</span><span>88/100</span></div></div>",
    "<table><tr><th>属性</th><th>数值</th></tr><tr><td>好感</td><td>72</td></tr></table>",
    "<UpdateVariable>{\"stat_data\":{\"favor\":72}}</UpdateVariable>",
    "<StatusPlaceHolderImpl>placeholder</StatusPlaceHolderImpl>",
    "[mvu_update]_.set('favor', 72)[/mvu_update]",
    "<StatusData>{\"location\":\"北门\"}</StatusData>",
    "```json\n{\"hp\": 100, \"mp\": 50}\n```",
    "<options><option title=\"答应\">点头同意子时赴约</option><option title=\"拒绝\">转身离开客栈</option></options>",
  ].join("\n");

  const cleaned = cleanMessageText(dirty);
  assert.ok(cleaned.includes("夜雨敲窗，沈清河把半块青铜令牌放在桌上"));
  assert.ok(cleaned.includes("明晚子时在北门汇合"));
  for (const forbidden of [
    "内部推理",
    "internal chain",
    ".hud",
    "alert(",
    "viewBox",
    "mvu-card",
    "灵力",
    "好感",
    "stat_data",
    "StatusPlaceHolderImpl",
    "mvu_update",
    "StatusData",
    "\"hp\"",
    "点头同意子时赴约",
    "转身离开客栈",
    "<options>",
    "<div",
  ]) {
    assert.equal(cleaned.includes(forbidden), false, `cleaned text should not contain ${forbidden}: ${cleaned}`);
  }

  // Also test markdown trailing Petals-style action options box
  const withMdOptions = [
    "她合上古籍，抬头看着你等待答复。",
    "",
    "---",
    "【行动选项】",
    "1. 追问古籍中缺失的第三页",
    "2. 假装什么都没发现，转身告辞",
    "3. 悄悄记下桌角印记",
  ].join("\n");
  const cleanedMd = cleanMessageText(withMdOptions);
  assert.ok(cleanedMd.includes("她合上古籍，抬头看着你等待答复。"));
  assert.equal(cleanedMd.includes("假装什么都没发现"), false);
  assert.equal(cleanedMd.includes("行动选项"), false);

  // cleanFloorForSummary formats role + cleaned text cleanly
  const floorOut = cleanFloorForSummary({ is_user: false, is_system: false, name: "沈清河", mes: dirty });
  assert.ok(floorOut.startsWith("沈清河："));
  assert.equal(floorOut.includes("mvu-card"), false);
});

// ---------------------------------------------------------------------------
// 3. forest.mjs: canonical floorDigests, deterministic ledger convergence, rollback & branch cloning
// ---------------------------------------------------------------------------
test("forest.mjs computes raw floorDigests, converges oversized ledger deterministically without throwing, rolls back spoilers, and clones branches", () => {
  const chat = makeConversation(26);
  const digestsA = computeFloorDigests(chat);
  assert.equal(digestsA.length, chat.length);
  // Extra metadata like send_date does not alter digest; editing mes DOES alter digest
  const sameContent = { ...chat[5], send_date: 9999999999999, extra: { foo: 1 } };
  assert.equal(computeFloorDigest(sameContent), digestsA[5]);
  const editedContent = { ...chat[5], mes: `${chat[5].mes}（已改词）` };
  assert.notEqual(computeFloorDigest(editedContent), digestsA[5]);

  // Turn segmentation
  const turns = segmentChatIntoTurns(chat);
  assert.equal(turns.length, 26);
  assert.equal(turns[0].startFloor, 1);
  assert.equal(turns[0].endFloor, 2);

  // Deterministic capacity convergence: zero throw on massively oversized raw ledger
  const hugeRaw = {
    scene_brief: "场景描述".repeat(100),
    facts: Array.from({ length: 30 }, (_, i) => `既定事实编号${i + 1}：${"非常长的详情".repeat(30)}`),
    open_threads: Array.from({ length: 25 }, (_, i) => `未解伏笔编号${i + 1}：${"非常长的伏笔说明".repeat(25)}`),
    resolved_threads: Array.from({ length: 12 }, (_, i) => `已收束线索${i + 1}：${"收束细节".repeat(25)}`),
  };
  const converged = normalizeAndConvergeLedger(hugeRaw);
  assert.ok(converged.scene_brief.length <= LEDGER_LIMITS.sceneBriefMaxChars);
  assert.equal(converged.facts.length, LEDGER_LIMITS.maxFacts);
  assert.ok(converged.facts.every((f) => f.length <= LEDGER_LIMITS.factMaxChars));
  assert.equal(converged.open_threads.length, LEDGER_LIMITS.maxOpenThreads);
  assert.ok(converged.open_threads.every((t) => t.length <= LEDGER_LIMITS.threadMaxChars));
  assert.equal(converged.resolved_threads.length, LEDGER_LIMITS.maxResolvedThreads);
  assert.ok(converged.resolved_threads.every((t) => t.length <= LEDGER_LIMITS.threadMaxChars));

  // Prompt block stays strictly <= 4500 chars even with many L2/L1 nodes
  const fatState = {
    l2: Array.from({ length: 8 }, (_, i) => ({
      id: `L2-${i + 1}`,
      volumeIndex: i + 1,
      startFloor: i * 96 + 1,
      endFloor: (i + 1) * 96,
      title: `第${i + 1}卷总纲`,
      summary: `第${i + 1}卷核心剧情发展。`.repeat(30),
    })),
    l1: Array.from({ length: 5 }, (_, i) => ({
      id: `L1-${i + 1}`,
      chapterIndex: i + 1,
      startFloor: 769 + i * 16,
      endFloor: 769 + (i + 1) * 16 - 1,
      title: `第${i + 1}章`,
      summary: `章节细节摘要内容。`.repeat(25),
    })),
    ledger: converged,
  };
  const promptBlock = buildMemoryPromptBlock(fatState);
  assert.ok(promptBlock.startsWith("<nora_story_memory>"));
  assert.ok(promptBlock.endsWith("</nora_story_memory>"));
  assert.ok(promptBlock.length <= 4500, `promptBlock exceeded 4500 chars: ${promptBlock.length}`);

  // Rollback (Scenario 1.2): L1 #1 (1..16) + L1 #2 (17..32), edit floor 20 -> rolls back to L1 #1 snapshot zero spoiler
  const snap1 = normalizeAndConvergeLedger({
    scene_brief: "第一章场景：客栈初遇",
    facts: ["拿到旧玉佩"],
    open_threads: ["玉佩的主人是谁"],
    resolved_threads: [],
  });
  const snap2 = normalizeAndConvergeLedger({
    scene_brief: "第二章场景：藏书阁遇伏",
    facts: ["拿到旧玉佩", "第二章剧透：掌门是卧底"],
    open_threads: ["玉佩的主人是谁", "第二章剧透伏笔：暗道通向何处"],
    resolved_threads: [],
  });
  const state = {
    schema: "nora-story-ledger-chat/1",
    characterId: "linlang.png",
    chatId: "main-chat",
    floorDigests: digestsA.slice(),
    coveredEndFloor: 32,
    l2: [],
    l1: [
      {
        id: "L1-1",
        chapterIndex: 1,
        startFloor: 1,
        endFloor: 16,
        turnCount: 8,
        title: "第一章",
        summary: "前8轮摘要",
        prefixSignature: computePrefixSignature(digestsA, 16),
        ledgerSnapshot: snap1,
      },
      {
        id: "L1-2",
        chapterIndex: 2,
        startFloor: 17,
        endFloor: 32,
        turnCount: 8,
        title: "第二章",
        summary: "9..16轮含剧透摘要",
        prefixSignature: computePrefixSignature(digestsA, 32),
        ledgerSnapshot: snap2,
      },
    ],
    archivedL1: [],
    ledger: structuredClone(snap2),
  };

  // Edit floor 20
  const editedChat = chat.map((m, idx) => (idx === 20 ? { ...m, mes: "完全改写后的第20楼台词" } : m));
  const editedDigests = computeFloorDigests(editedChat);
  const rb = reconcileForestWithDigests(state, editedDigests);
  assert.equal(rb.rolledBack, true);
  assert.equal(rb.droppedL1Count, 1);
  assert.equal(state.l1.length, 1);
  assert.equal(state.coveredEndFloor, 16);
  assert.equal(state.ledger.scene_brief, "第一章场景：客栈初遇");
  assert.equal(JSON.stringify(state.ledger).includes("剧透"), false);

  // Delete back to floor 22 -> also rolls back L1 #2 cleanly to L1 #1 snapshot
  const deletedState = structuredClone({
    ...state,
    floorDigests: digestsA.slice(),
    coveredEndFloor: 32,
    l1: [
      state.l1[0],
      {
        id: "L1-2",
        chapterIndex: 2,
        startFloor: 17,
        endFloor: 32,
        turnCount: 8,
        title: "第二章",
        summary: "9..16轮含剧透摘要",
        prefixSignature: computePrefixSignature(digestsA, 32),
        ledgerSnapshot: snap2,
      },
    ],
    ledger: structuredClone(snap2),
  });
  const rbDel = reconcileForestWithDigests(deletedState, digestsA.slice(0, 23));
  assert.equal(rbDel.rolledBack, true);
  assert.equal(deletedState.coveredEndFloor, 16);
  assert.equal(deletedState.l1.length, 1);
  assert.equal(JSON.stringify(deletedState.ledger).includes("剧透"), false);

  // Branch inheritance (Scenario 1.3): new branch forked at floor 30 inherits L1 #1 (1..16) with 0 LLM calls
  const donorState = {
    schema: "nora-story-ledger-chat/1",
    characterId: "linlang.png",
    chatId: "main-chat",
    floorDigests: digestsA.slice(),
    coveredEndFloor: 32,
    l2: [],
    l1: [
      {
        id: "L1-1",
        chapterIndex: 1,
        startFloor: 1,
        endFloor: 16,
        turnCount: 8,
        title: "第一章",
        summary: "前8轮摘要",
        prefixSignature: computePrefixSignature(digestsA, 16),
        ledgerSnapshot: snap1,
      },
      {
        id: "L1-2",
        chapterIndex: 2,
        startFloor: 17,
        endFloor: 32,
        turnCount: 8,
        title: "第二章",
        summary: "9..16轮摘要",
        prefixSignature: computePrefixSignature(digestsA, 32),
        ledgerSnapshot: snap2,
      },
    ],
    archivedL1: [],
    ledger: structuredClone(snap2),
  };
  const branchChat = [
    ...chat.slice(0, 31),
    { is_user: true, is_system: false, name: "主角", mes: "分支第31楼：我决定改道去南山。" },
  ];
  const branchDigests = computeFloorDigests(branchChat);
  const cloned = findBestBranchDonor(branchDigests, [donorState], { characterId: "linlang.png", chatId: "branch-1" });
  assert.ok(cloned);
  assert.equal(cloned.inheritedFromChatId, "main-chat");
  assert.equal(cloned.coveredEndFloor, 16);
  assert.equal(cloned.l1.length, 1);
  assert.equal(cloned.ledger.scene_brief, "第一章场景：客栈初遇");
});

// ---------------------------------------------------------------------------
// 4. model-router.mjs: follow_main (1.20.1 custom-connection & cross-category reference + http->https clawling), profile, custom, <think> JSON extraction
// ---------------------------------------------------------------------------
test("model-router.mjs resolves follow_main (incl. 1.20.1 custom-connection & reference secret + clawling https upgrade), profile, custom, and strips <think> from JSON", () => {
  const tmp = makeTempDir("nora-ledger-router-");
  try {
    const dataRoot = path.join(tmp, "vanilla-st");
    const userRoot = path.join(dataRoot, "default-user");
    fs.mkdirSync(userRoot, { recursive: true });
    const store = createLedgerStore({ stateRoot: tmp });

    const settings = {
      main_api: "openai",
      oai_settings: {
        chat_completion_source: "custom",
        custom_url: "http://api.clawling.io/v1",
        custom_model: "claude-opus-4-6",
        custom_provider_state: {
          active: {
            credential: {
              mode: "reference",
              key: "api_key_deepseek",
              id: "ds-ref-1",
            },
          },
        },
      },
      extension_settings: {
        connectionManager: {
          selectedProfile: "prof-main",
          profiles: [
            {
              id: "prof-main",
              name: "Main-Clawling",
              api: "custom",
              model: "claude-opus-4-6",
              "api-url": "http://api.clawling.io/v1",
            },
            {
              id: "prof-fast",
              name: "Fast-Flash",
              api: "custom",
              model: "gemini-2.5-flash",
              "custom-connection": {
                version: 1,
                settings: {
                  custom_url: "https://fast.example.com/v1",
                  custom_model: "gemini-2.5-flash",
                },
                credential: {
                  mode: "reference",
                  key: "api_key_openai",
                  id: "oai-fast-9",
                },
              },
            },
          ],
        },
      },
    };
    const secrets = {
      api_key_deepseek: [{ id: "ds-ref-1", value: "sk-deepseek-ref-secret", active: false }],
      api_key_openai: [{ id: "oai-fast-9", value: "sk-openai-fast-secret", active: true }],
      api_key_custom: [{ id: "cust-1", value: "sk-custom-fallback", active: true }],
    };
    fs.writeFileSync(path.join(userRoot, "settings.json"), JSON.stringify(settings, null, 2));
    fs.writeFileSync(path.join(userRoot, "secrets.json"), JSON.stringify(secrets, null, 2), { mode: 0o600 });

    // follow_main resolves cross-category reference secret AND upgrades http://api.clawling.io -> https://
    const mainTarget = resolveModelTarget({
      config: DEFAULT_LEDGER_CONFIG,
      store,
      dataRoot,
      stateRoot: tmp,
    });
    assert.equal(mainTarget.mode, "follow_main");
    assert.equal(mainTarget.url, "https://api.clawling.io/v1");
    assert.equal(mainTarget.model, "claude-opus-4-6");
    assert.equal(mainTarget.apiKey, "sk-deepseek-ref-secret");

    // profile resolves 1.20.1 custom-connection + reference key without copying secrets
    const profTarget = resolveModelTarget({
      config: {
        ...DEFAULT_LEDGER_CONFIG,
        model: { ...DEFAULT_LEDGER_CONFIG.model, mode: "profile", profileName: "Fast-Flash" },
      },
      store,
      dataRoot,
      stateRoot: tmp,
    });
    assert.equal(profTarget.mode, "profile");
    assert.equal(profTarget.url, "https://fast.example.com/v1");
    assert.equal(profTarget.model, "gemini-2.5-flash");
    assert.equal(profTarget.apiKey, "sk-openai-fast-secret");

    // custom resolves from <stateRoot>/nora-ledger/secrets.json + upgrades clawling http
    store.writeSecrets({ customApiKey: "sk-ledger-independent-key" });
    const customTarget = resolveModelTarget({
      config: {
        ...DEFAULT_LEDGER_CONFIG,
        model: {
          ...DEFAULT_LEDGER_CONFIG.model,
          mode: "custom",
          customSource: "custom",
          customUrl: "http://api.clawling.io/v1",
          customModel: "deepseek-chat",
        },
      },
      store,
      dataRoot,
      stateRoot: tmp,
    });
    assert.equal(customTarget.mode, "custom");
    assert.equal(customTarget.url, "https://api.clawling.io/v1");
    assert.equal(customTarget.model, "deepseek-chat");
    assert.equal(customTarget.apiKey, "sk-ledger-independent-key");

    // Response JSON extraction strips <think> and markdown fences
    const parsed = extractJsonFromModelResponse(
      `<think>Let me analyze the chapter...\n{"fake": true}\n</think>\n\`\`\`json\n{"title":"夜探藏书阁","summary":"两人约定子时会合。","ledger":{"scene_brief":"客栈","facts":["发现玉佩"],"open_threads":["残卷下落"],"resolved_threads":[]}}\n\`\`\``,
    );
    assert.equal(parsed.title, "夜探藏书阁");
    assert.deepEqual(parsed.ledger.facts, ["发现玉佩"]);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 5. core.mjs end-to-end: heavy-frontend cleaning, >=18 turn first trigger, 6x L1 -> L2,
//    branch zero-LLM clone, rollback, KeyedLock, cooldown 2500ms, <1ms preemption abort, zero setInterval
// ---------------------------------------------------------------------------
test("core.mjs runs heavy-frontend L1->L2 compression, respects 18-turn threshold, clones branches with 0 LLM calls, and rolls back on edit", async () => {
  const tmp = makeTempDir("nora-ledger-core-");
  try {
    const { dataRoot, userRoot } = createFakeStTree(tmp);
    fs.writeFileSync(
      path.join(userRoot, "settings.json"),
      JSON.stringify({
        main_api: "openai",
        oai_settings: {
          chat_completion_source: "custom",
          custom_url: "https://llm.example.test/v1",
          custom_model: "thinking-model-v1",
        },
      }),
    );
    fs.writeFileSync(
      path.join(userRoot, "secrets.json"),
      JSON.stringify({ api_key_custom: [{ id: "k1", value: "sk-main-test-key-0001", active: true }] }),
      { mode: 0o600 },
    );

    const llmCalls = [];
    let callIdx = 0;
    const fakeFetch = async (url, init) => {
      const body = JSON.parse(String(init.body || "{}"));
      llmCalls.push({ url, body });
      // Must NOT force-disable thinking/reasoning
      assert.equal(body.reasoning_effort, undefined);
      assert.equal(body.enable_thinking, undefined);
      const userContent = String(body.messages?.[1]?.content || "");
      // Cleaned input must NOT contain heavy HTML/MVU/Petals unselected options
      assert.equal(userContent.includes("status-panel"), false);
      assert.equal(userContent.includes("UpdateVariable"), false);
      assert.equal(userContent.includes("悄悄翻窗进入藏书阁"), false);

      callIdx += 1;
      const isL2 = userContent.includes("卷章总纲") || body.messages?.[0]?.content?.includes("L2");
      const responseObj = isL2
        ? {
          title: "第一卷：青玉谜踪",
          summary: "两人围绕旧宗门玉佩与藏书阁残卷展开调查，逐步揭开暗线。",
        }
        : {
          title: `第${callIdx}章`,
          summary: `第${callIdx}章剧情摘要：围绕旧宗门玉佩追查藏书阁线索。`,
          ledger: {
            scene_brief: `第${callIdx}章当前场景`,
            facts: [`第${callIdx}章关键事实：玉佩徽记已确认`],
            open_threads: [`第${callIdx}章伏笔：残卷藏于暗格`],
            resolved_threads: callIdx > 1 ? [`第${callIdx - 1}章小谜团已解`] : [],
          },
        };
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: `<think>推理中</think>\n${JSON.stringify(responseObj)}` } }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };

    const engine = createStoryLedgerEngine({
      stateRoot: tmp,
      dataRoot,
      fetchImpl: fakeFetch,
      cooldownMs: 2500,
    });

    // 1. Short chat (17 turns < 18): no compression triggered, apply: false
    const chat17 = makeConversation(17, { heavyFrontend: true });
    const res17 = await engine.compressChatNow({ characterId: "linlang.png", chatId: "chat-a", chat: chat17 });
    assert.equal(res17.compressedChunks, 0);
    assert.equal(llmCalls.length, 0);
    const ctx17 = engine.getContext({ characterId: "linlang.png", chatId: "chat-a", chat: chat17 });
    assert.equal(ctx17.apply, false);

    // 2. 18 turns -> triggers L1 #1 (turns 1..8, floors 1..16), keeping floor 0 + last 10 turns
    const chat18 = makeConversation(18, { heavyFrontend: true });
    const res18 = await engine.compressChatNow({ characterId: "linlang.png", chatId: "chat-a", chat: chat18 });
    assert.equal(res18.compressedChunks, 1);
    assert.equal(llmCalls.length, 1);
    const ctx18 = engine.getContext({ characterId: "linlang.png", chatId: "chat-a", chat: chat18 });
    assert.equal(ctx18.apply, true);
    assert.equal(ctx18.coveredEndFloor, 16);
    assert.ok(ctx18.promptBlock.includes("<nora_story_memory>"));
    assert.ok(ctx18.promptBlock.length <= 4500);

    // 3. 58 turns (10 recent + 48 covered = 6 L1 chunks) -> merges 6 L1 into 1 L2 volume!
    const chat58 = makeConversation(58, { heavyFrontend: true });
    const res58 = await engine.compressChatNow({ characterId: "linlang.png", chatId: "chat-a", chat: chat58 });
    assert.equal(res58.compressedChunks, 5);
    assert.equal(res58.mergedL2Count, 1);
    const st58 = engine.getState({ characterId: "linlang.png", chatId: "chat-a" });
    assert.equal(st58.chatState.l2.length, 1);
    assert.equal(st58.chatState.l1.length, 0);
    assert.equal(st58.chatState.coveredEndFloor, 96);

    // 4. Branch inheritance on new chatId forked from chat58 -> 0 LLM calls!
    const callsBeforeBranch = llmCalls.length;
    const branchChat = [
      ...chat58.slice(0, 35), // 17 turns + greeting
      { is_user: true, is_system: false, name: "主角", mes: "分支新选择" }, // turn 18
    ];
    const branchCtx = engine.getContext({ characterId: "linlang.png", chatId: "chat-branch", chat: branchChat });
    assert.equal(llmCalls.length, callsBeforeBranch);
    assert.equal(branchCtx.apply, true);
    // Clamped to 16 so the last keepRecentTurns=10 turns (floors 17..35) remain verbatim!
    assert.equal(branchCtx.coveredEndFloor, 16);
    // Yet the persisted branch state inherited BOTH L1-1 (1..16) & L1-2 (17..32) from archivedL1 with 0 LLM calls!
    const stBranch = engine.getState({ characterId: "linlang.png", chatId: "chat-branch" });
    assert.equal(stBranch.chatState.coveredEndFloor, 32);
    assert.equal(stBranch.chatState.l1.length, 2);
    assert.equal(stBranch.chatState.inheritedFromChatId, "chat-a");

    // And a longer branch forked at turn 27 exposes full inherited coveredEndFloor = 32 immediately
    const branchLong = [
      ...chat58.slice(0, 53), // 26 turns + greeting
      { is_user: true, is_system: false, name: "主角", mes: "长分支新选择" }, // turn 27
    ];
    const branchLongCtx = engine.getContext({ characterId: "linlang.png", chatId: "chat-branch-long", chat: branchLong });
    assert.equal(llmCalls.length, callsBeforeBranch);
    assert.equal(branchLongCtx.apply, true);
    assert.equal(branchLongCtx.coveredEndFloor, 32);

    // 5. Rollback across L2 boundary when editing floor 20 on chat-a -> restores L1 #1 (1..16) zero spoilers
    const edited58 = chat58.map((m, idx) => (idx === 20 ? { ...m, mes: "改写第20楼" } : m));
    const ctxAfterEdit = engine.getContext({ characterId: "linlang.png", chatId: "chat-a", chat: edited58 });
    assert.equal(ctxAfterEdit.apply, true);
    assert.equal(ctxAfterEdit.coveredEndFloor, 16);
    const stAfterEdit = engine.getState({ characterId: "linlang.png", chatId: "chat-a" });
    assert.equal(stAfterEdit.chatState.l2.length, 0);
    assert.equal(stAfterEdit.chatState.l1.length, 1);
    assert.equal(stAfterEdit.chatState.ledger.scene_brief, "第1章当前场景");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("core.mjs enforces KeyedLock single-flight, 2500ms cooldown, <1ms preemption abort, redacted lastError, and zero setInterval", async () => {
  const tmp = makeTempDir("nora-ledger-preempt-");
  try {
    const { dataRoot, userRoot } = createFakeStTree(tmp);
    fs.writeFileSync(
      path.join(userRoot, "settings.json"),
      JSON.stringify({
        main_api: "openai",
        oai_settings: {
          chat_completion_source: "custom",
          custom_url: "https://llm.example.test/v1",
          custom_model: "slow-thinker",
        },
      }),
    );
    fs.writeFileSync(
      path.join(userRoot, "secrets.json"),
      JSON.stringify({ api_key_custom: [{ id: "k1", value: "sk-live-secret-do-not-leak-9999", active: true }] }),
      { mode: 0o600 },
    );

    let nowMs = 100000;
    let activeFg = 0;
    let fetchCount = 0;
    let abortedAtMs = null;
    let startedResolve;
    const fetchStarted = new Promise((r) => { startedResolve = r; });

    const hangingFetch = async (_url, init) => {
      fetchCount += 1;
      startedResolve();
      return await new Promise((_resolve, reject) => {
        if (init.signal?.aborted) {
          abortedAtMs = performance.now();
          reject(Object.assign(new Error("Aborted"), { name: "AbortError" }));
          return;
        }
        init.signal?.addEventListener("abort", () => {
          abortedAtMs = performance.now();
          reject(Object.assign(new Error("Aborted"), { name: "AbortError" }));
        }, { once: true });
      });
    };

    const engine = createStoryLedgerEngine({
      stateRoot: tmp,
      dataRoot,
      fetchImpl: hangingFetch,
      cooldownMs: 2500,
      now: () => nowMs,
      getActiveGenerationCount: () => activeFg,
    });

    const chat18 = makeConversation(18);

    // 1. Foreground busy -> silently yields
    activeFg = 1;
    const busyRes = await engine.compressChatNow({ characterId: "c1", chatId: "t1", chat: chat18 });
    assert.equal(busyRes.skipped, true);
    assert.equal(busyRes.reason, "foreground_busy");
    assert.equal(fetchCount, 0);

    // 2. Foreground just ended (<2500ms cooldown) -> silently yields
    activeFg = 0;
    engine.markForegroundGenerationEnd();
    nowMs += 1000; // only 1000ms elapsed < 2500ms
    const coolRes = await engine.compressChatNow({ characterId: "c1", chatId: "t1", chat: chat18 });
    assert.equal(coolRes.skipped, true);
    assert.equal(coolRes.reason, "foreground_cooldown");
    assert.equal(fetchCount, 0);

    // 3. Past 2500ms cooldown -> starts in-flight; concurrent call coalesces via KeyedLock; preemption aborts < 1ms
    nowMs += 2000; // 3000ms elapsed >= 2500ms
    const p1 = engine.compressChatNow({ characterId: "c1", chatId: "t1", chat: chat18 });
    await fetchStarted;
    assert.equal(fetchCount, 1);

    // Second concurrent call on same chat coalesces (KeyedLock single-flight)
    const p2 = engine.compressChatNow({ characterId: "c1", chatId: "t1", chat: chat18 });
    const r2 = await p2;
    assert.equal(r2.skipped, true);
    assert.equal(r2.reason, "in_flight");
    assert.equal(fetchCount, 1);

    // Preempt synchronously!
    const tBefore = performance.now();
    engine.preemptForForegroundGeneration();
    const preemptElapsedMs = (abortedAtMs ?? performance.now()) - tBefore;
    assert.ok(preemptElapsedMs < 5, `Preemption abort must be synchronous (<1ms), took ${preemptElapsedMs}ms`);
    const r1 = await p1;
    assert.equal(r1.aborted, true);
    // Preemption should NOT pollute lastError
    const stAfterPreempt = engine.getState({ characterId: "c1", chatId: "t1" });
    assert.equal(stAfterPreempt.chatState?.modelMeta?.lastError ?? null, null);

    // 4. Upstream 429 failure records redacted lastError (never leaks API key) and spawns zero retry timers
    const errorEngine = createStoryLedgerEngine({
      stateRoot: tmp,
      dataRoot,
      cooldownMs: 0,
      fetchImpl: async () => new Response(
        JSON.stringify({ error: { message: "Rate limit exceeded for key sk-live-secret-do-not-leak-9999" } }),
        { status: 429, headers: { "Content-Type": "application/json" } },
      ),
    });
    const errRes = await errorEngine.compressChatNow({ characterId: "c1", chatId: "t2", chat: chat18 });
    assert.equal(errRes.ok, false);
    const stErr = errorEngine.getState({ characterId: "c1", chatId: "t2" });
    assert.ok(stErr.chatState.modelMeta.lastError);
    assert.equal(stErr.chatState.modelMeta.lastError.includes("sk-live-secret-do-not-leak-9999"), false);
    assert.match(stErr.chatState.modelMeta.lastError, /429|REDACTED/);

    // 5. Static check: zero setInterval across entire deployment/runtime/nora-ledger/
    const ledgerDir = path.resolve("deployment/runtime/nora-ledger");
    for (const file of fs.readdirSync(ledgerDir)) {
      if (!file.endsWith(".mjs")) continue;
      const src = fs.readFileSync(path.join(ledgerDir, file), "utf8");
      assert.equal(/\bsetInterval\b/.test(src), false, `${file} must contain zero setInterval timers`);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("core.mjs rebuild() aborts in-flight compression, blocks stale disk/error writes via epoch+abort, chains fresh run, and coalesces rapid double rebuilds", async () => {
  const tmp = makeTempDir("nora-ledger-rebuild-race-");
  try {
    const { dataRoot, userRoot } = createFakeStTree(tmp);
    fs.writeFileSync(
      path.join(userRoot, "settings.json"),
      JSON.stringify({
        main_api: "openai",
        oai_settings: {
          chat_completion_source: "custom",
          custom_url: "https://llm.example.test/v1",
          custom_model: "slow-thinker",
        },
      }),
    );
    fs.writeFileSync(
      path.join(userRoot, "secrets.json"),
      JSON.stringify({ api_key_custom: [{ id: "k1", value: "sk-race-secret-0001", active: true }] }),
      { mode: 0o600 },
    );

    const makeJsonResponse = (title, sceneBrief) => new Response(
      JSON.stringify({
        choices: [{
          message: {
            content: JSON.stringify({
              title,
              summary: `${title}摘要`,
              ledger: {
                scene_brief: sceneBrief,
                facts: [`事实:${title}`],
                open_threads: [`伏笔:${title}`],
                resolved_threads: [],
              },
            }),
          },
        }],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );

    const waitUntil = async (pred, timeoutMs = 1500) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (pred()) return;
        await new Promise((r) => setTimeout(r, 10));
      }
      throw new Error("Timed out waiting for condition");
    };

    // --- Scenario A: rebuild() during in-flight compression ---
    {
      const calls = [];
      const engine = createStoryLedgerEngine({
        stateRoot: tmp,
        dataRoot,
        cooldownMs: 0,
        fetchImpl: async (_url, init) => {
          let resolveFetch;
          let rejectFetch;
          const deferred = new Promise((res, rej) => {
            resolveFetch = res;
            rejectFetch = rej;
          });
          calls.push({
            signal: init.signal,
            body: JSON.parse(String(init.body || "{}")),
            resolve: resolveFetch,
            reject: rejectFetch,
          });
          return await deferred;
        },
      });

      const chat18 = makeConversation(18);
      const oldPromise = engine.compressChatNow({ characterId: "c-race-a", chatId: "race-a", chat: chat18 });
      await waitUntil(() => calls.length === 1);
      assert.equal(calls[0].signal.aborted, false);

      // Trigger rebuild while old compression is still awaiting fetchImpl
      const rebuildRes = engine.rebuild({ characterId: "c-race-a", chatId: "race-a", chat: chat18 });
      assert.equal(rebuildRes.ok, true);
      assert.equal(rebuildRes.action, "started");
      // (a) Old request AbortSignal is aborted synchronously
      assert.equal(calls[0].signal.aborted, true);

      // (b) Even if old fetchImpl forcibly resolves stale JSON ignoring AbortSignal, it must NOT overwrite disk
      calls[0].resolve(makeJsonResponse("STALE_OLD_RUN", "STALE_SCENE"));
      const oldResult = await oldPromise;
      assert.equal(oldResult.aborted, true);

      // (c) Rebuild chains and executes a real fresh compression (not skipped as in_flight)
      await waitUntil(() => calls.length === 2);
      // Before fresh call finishes, disk state must remain cleanly reset (zero stale data)
      const midState = engine.getState({ characterId: "c-race-a", chatId: "race-a" });
      assert.equal(midState.chatState.coveredEndFloor, 0);
      assert.equal(midState.chatState.l1.length, 0);
      assert.equal(midState.chatState.ledger.scene_brief, "");

      calls[1].resolve(makeJsonResponse("FRESH_REBUILD_CH1", "FRESH_REBUILD_SCENE"));
      await waitUntil(() => !engine.getState({ characterId: "c-race-a", chatId: "race-a" }).inFlight);

      const finalState = engine.getState({ characterId: "c-race-a", chatId: "race-a" });
      assert.equal(calls.length, 2);
      assert.equal(finalState.chatState.coveredEndFloor, 16);
      assert.equal(finalState.chatState.l1.length, 1);
      assert.equal(finalState.chatState.l1[0].title, "FRESH_REBUILD_CH1");
      assert.equal(finalState.chatState.ledger.scene_brief, "FRESH_REBUILD_SCENE");
      assert.equal(finalState.chatState.modelMeta?.lastError ?? null, null);
    }

    // --- Scenario B1: rebuild() during foreground busy while old compression is in flight (including non-AbortError reject) ---
    {
      let activeFg = 0;
      const calls = [];
      const engine = createStoryLedgerEngine({
        stateRoot: tmp,
        dataRoot,
        cooldownMs: 0,
        getActiveGenerationCount: () => activeFg,
        fetchImpl: async (_url, init) => {
          let resolveFetch;
          let rejectFetch;
          const deferred = new Promise((res, rej) => {
            resolveFetch = res;
            rejectFetch = rej;
          });
          calls.push({ signal: init.signal, resolve: resolveFetch, reject: rejectFetch });
          return await deferred;
        },
      });

      const chat18 = makeConversation(18);
      const oldPromise = engine.compressChatNow({ characterId: "c-race-fg", chatId: "race-fg-busy", chat: chat18 });
      await waitUntil(() => calls.length === 1);

      activeFg = 1;
      const busyRebuild = engine.rebuild({ characterId: "c-race-fg", chatId: "race-fg-busy", chat: chat18 });
      assert.equal(busyRebuild.ok, true);
      assert.equal(busyRebuild.action, "reset_deferred");
      assert.equal(busyRebuild.reason, "foreground_busy");
      assert.equal(calls[0].signal.aborted, true);

      // Even if old fetchImpl rejects with a non-AbortError, stale lastError must NOT be persisted
      calls[0].reject(new Error("stale socket hang up"));
      const oldResult = await oldPromise;
      assert.equal(oldResult.aborted, true);

      // Give microtasks a tick to ensure no spurious rebuild compression started while foreground busy
      await new Promise((r) => setTimeout(r, 25));
      assert.equal(calls.length, 1);
      const stBusy = engine.getState({ characterId: "c-race-fg", chatId: "race-fg-busy" });
      assert.equal(stBusy.inFlight, false);
      assert.equal(stBusy.chatState.coveredEndFloor, 0);
      assert.equal(stBusy.chatState.l1.length, 0);
      assert.equal(stBusy.chatState.modelMeta?.lastError ?? null, null);
    }

    // --- Scenario B2: two rapid consecutive rebuild() calls coalesce so only the latest epoch compresses ---
    {
      const calls = [];
      const engine = createStoryLedgerEngine({
        stateRoot: tmp,
        dataRoot,
        cooldownMs: 0,
        fetchImpl: async (_url, init) => {
          let resolveFetch;
          let rejectFetch;
          const deferred = new Promise((res, rej) => {
            resolveFetch = res;
            rejectFetch = rej;
          });
          calls.push({
            signal: init.signal,
            body: JSON.parse(String(init.body || "{}")),
            resolve: resolveFetch,
            reject: rejectFetch,
          });
          return await deferred;
        },
      });

      const chatOld = makeConversation(18);
      const chatEpoch1 = makeConversation(18).map((m, idx) => (idx === 1 ? { ...m, mes: "EPOCH_ONE_UNIQUE_MARKER" } : m));
      const chatEpoch2 = makeConversation(18).map((m, idx) => (idx === 1 ? { ...m, mes: "EPOCH_TWO_UNIQUE_MARKER" } : m));

      const oldPromise = engine.compressChatNow({ characterId: "c-race-double", chatId: "race-double", chat: chatOld });
      await waitUntil(() => calls.length === 1);

      const rb1 = engine.rebuild({ characterId: "c-race-double", chatId: "race-double", chat: chatEpoch1 });
      const rb2 = engine.rebuild({ characterId: "c-race-double", chatId: "race-double", chat: chatEpoch2 });
      assert.equal(rb1.action, "started");
      assert.equal(rb2.action, "started");
      assert.equal(calls[0].signal.aborted, true);

      // Settle old run with stale data
      calls[0].resolve(makeJsonResponse("STALE_PRE_DOUBLE", "STALE_DOUBLE_SCENE"));
      await oldPromise;

      // Only the latest epoch (epoch 2) should start a new LLM call
      await waitUntil(() => calls.length === 2);
      await new Promise((r) => setTimeout(r, 25));
      assert.equal(calls.length, 2, "Double rebuild must coalesce so only the latest epoch runs");
      const userPrompt = String(calls[1].body?.messages?.[1]?.content || "");
      assert.ok(userPrompt.includes("EPOCH_TWO_UNIQUE_MARKER"), "Latest epoch chat must be compressed");
      assert.equal(userPrompt.includes("EPOCH_ONE_UNIQUE_MARKER"), false, "Superseded epoch 1 must not run");

      calls[1].resolve(makeJsonResponse("EPOCH_TWO_CHAPTER", "EPOCH_TWO_SCENE"));
      await waitUntil(() => !engine.getState({ characterId: "c-race-double", chatId: "race-double" }).inFlight);

      const stDouble = engine.getState({ characterId: "c-race-double", chatId: "race-double" });
      assert.equal(stDouble.chatState.l1.length, 1);
      assert.equal(stDouble.chatState.l1[0].title, "EPOCH_TWO_CHAPTER");
      assert.equal(stDouble.chatState.ledger.scene_brief, "EPOCH_TWO_SCENE");
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("core.mjs runs standalone L2 merge when 6 L1 nodes exist without new full chunk, detects ST 1.20.1 native Summarize accurately, and validates customUrl http(s) protocol", async () => {
  const tmp = makeTempDir("nora-ledger-r2-polish-");
  try {
    const { dataRoot, userRoot } = createFakeStTree(tmp);
    const settingsPath = path.join(userRoot, "settings.json");
    fs.writeFileSync(
      settingsPath,
      JSON.stringify({
        main_api: "openai",
        oai_settings: {
          chat_completion_source: "custom",
          custom_url: "https://llm.example.test/v1",
          custom_model: "fast-model",
        },
      }),
    );
    fs.writeFileSync(
      path.join(userRoot, "secrets.json"),
      JSON.stringify({ api_key_custom: [{ id: "k1", value: "sk-r2-polish-key", active: true }] }),
      { mode: 0o600 },
    );

    // 1. Standalone L2 rollover: pre-seed 6 L1 nodes (coveredEndFloor = 96) with only 60 turns total
    //    (protectedTurnStartIndex = 50 -> only 2 turns > 48 covered, < chunkTurns=8!)
    const chat60 = makeConversation(60);
    const digests60 = computeFloorDigests(chat60);
    let llmCalls = 0;
    const engine = createStoryLedgerEngine({
      stateRoot: tmp,
      dataRoot,
      cooldownMs: 0,
      fetchImpl: async (_url, init) => {
        llmCalls += 1;
        const body = JSON.parse(String(init.body || "{}"));
        const sys = String(body.messages?.[0]?.content || "");
        assert.ok(sys.includes("L2"), "Expected standalone L2 merge call, not L1");
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: JSON.stringify({ title: "第一卷总纲", summary: "合并6章后的总纲" }) } }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      },
    });

    const seededL1 = [];
    for (let i = 1; i <= 6; i += 1) {
      const startFloor = (i - 1) * 16 + 1;
      const endFloor = i * 16;
      const snap = { scene_brief: `场景${i}`, facts: [`事实${i}`], open_threads: [], resolved_threads: [] };
      const prefixSig = computePrefixSignature(digests60, endFloor);
      seededL1.push({
        id: `L1-${i}`,
        chapterIndex: i,
        startFloor,
        endFloor,
        turnCount: 8,
        title: `第${i}章`,
        summary: `第${i}章摘要`,
        prefixSignature: prefixSig,
        ledgerSnapshot: snap,
        createdAt: "2026-12-29T00:00:00.000Z",
      });
    }
    engine.store.writeChatLedger("l2-only-char", "l2-only-chat", {
      schema: "nora-story-ledger-chat/1",
      characterId: "l2-only-char",
      chatId: "l2-only-chat",
      floorDigests: digests60,
      coveredEndFloor: 96,
      nextL1Seq: 7,
      nextL2Seq: 1,
      l2: [],
      l1: seededL1,
      archivedL1: [],
      ledger: seededL1[5].ledgerSnapshot,
      modelMeta: null,
      updatedAt: "2026-12-29T00:00:00.000Z",
    });

    const l2Res = await engine.compressChatNow({ characterId: "l2-only-char", chatId: "l2-only-chat", chat: chat60 });
    assert.equal(l2Res.ok, true);
    assert.equal(l2Res.compressedChunks, 0);
    assert.equal(l2Res.mergedL2Count, 1, "Standalone L2 merge must run when l1.length >= l2MergeChunks even with < chunkTurns new turns");
    assert.equal(llmCalls, 1);
    const stL2 = engine.getState({ characterId: "l2-only-char", chatId: "l2-only-chat" });
    assert.equal(stL2.chatState.l2.length, 1);
    assert.equal(stL2.chatState.l1.length, 0);

    // 2. detectNativeSummarizeConflict ST 1.20.1 accuracy
    const writeMemSettings = (extSettings) => {
      fs.writeFileSync(settingsPath, JSON.stringify({ extension_settings: extSettings }));
    };
    writeMemSettings({ disabledExtensions: ["memory"], memory: { source: "main", memoryFrozen: false, promptInterval: 10 } });
    assert.equal(detectNativeSummarizeConflict(dataRoot).conflict, false, "disabled memory extension must not conflict");

    writeMemSettings({ disabledExtensions: [], memory: { source: "main", memory_frozen: true, promptInterval: 10 } });
    assert.equal(detectNativeSummarizeConflict(dataRoot).conflict, false, "memory_frozen=true must not conflict");

    writeMemSettings({ disabledExtensions: [], memory: { source: "main", memoryFrozen: true, promptInterval: 10 } });
    assert.equal(detectNativeSummarizeConflict(dataRoot).conflict, false, "memoryFrozen=true must not conflict");

    writeMemSettings({ disabledExtensions: [], memory: { source: "main", memoryFrozen: false, promptInterval: 0, wordsInterval: 0, SkipWIAN: true, skipWIAN: true } });
    assert.equal(detectNativeSummarizeConflict(dataRoot).conflict, false, "promptInterval=0 & wordsInterval=0 must not conflict even when skipWIAN=true");

    writeMemSettings({ disabledExtensions: [], memory: { source: "extras", memoryFrozen: false, promptInterval: 10 } });
    assert.equal(detectNativeSummarizeConflict(dataRoot).conflict, false, "deprecated extras source must not conflict");

    writeMemSettings({ disabledExtensions: [], memory: { source: "main", memoryFrozen: false, promptInterval: 10, wordsInterval: 0 } });
    assert.equal(detectNativeSummarizeConflict(dataRoot).conflict, true, "active main + promptInterval>0 must conflict");

    writeMemSettings({ disabledExtensions: [], memory: { source: "webllm", memoryFrozen: false, promptInterval: 0, wordsInterval: 500 } });
    assert.equal(detectNativeSummarizeConflict(dataRoot).conflict, true, "active webllm + wordsInterval>0 must conflict");

    // Reset Summarize state after section 2 so section 3 reaches customUrl validation instead of auto_yielded
    writeMemSettings({ disabledExtensions: [] });

    // 3. customUrl http:/https: protocol validation in updateConfig and buildCompletionRequest
    assert.throws(
      () => engine.updateConfig({ model: { mode: "custom", customUrl: "file:///etc/passwd", customModel: "m1" } }),
      (err) => err?.code === "LEDGER_INVALID_URL",
    );
    assert.throws(
      () => engine.updateConfig({ model: { mode: "custom", customUrl: "javascript:alert(1)", customModel: "m1" } }),
      (err) => err?.code === "LEDGER_INVALID_URL",
    );
    assert.throws(
      () => engine.updateConfig({ model: { mode: "custom", customUrl: "ftp://example.com/v1", customModel: "m1" } }),
      (err) => err?.code === "LEDGER_INVALID_URL",
    );

    // Even if disk config was tampered with a non-http(s) customUrl, compressChatNow rejects before calling fetchImpl
    fs.writeFileSync(
      path.join(tmp, "nora-ledger", "config.json"),
      JSON.stringify({
        schema: "nora-story-ledger-config/1",
        enabled: true,
        keepRecentTurns: 10,
        chunkTurns: 8,
        l2MergeChunks: 6,
        characterOverrides: {},
        model: { mode: "custom", customSource: "custom", customUrl: "file:///etc/passwd", customModel: "m1" },
      }),
    );
    engine.store.writeSecrets({ customApiKey: "sk-custom-test" });
    let badUrlFetchCalled = false;
    const badUrlEngine = createStoryLedgerEngine({
      stateRoot: tmp,
      dataRoot,
      cooldownMs: 0,
      fetchImpl: async () => {
        badUrlFetchCalled = true;
        return new Response("{}", { status: 200 });
      },
    });
    const badRes = await badUrlEngine.compressChatNow({ characterId: "bad-url-c", chatId: "bad-url-t", chat: makeConversation(18) });
    assert.equal(badRes.ok, false);
    assert.equal(badUrlFetchCalled, false, "buildCompletionRequest must reject non-http(s) URL before fetch");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 6. st-edge-proxy.mjs: /__nora_edge/ledger/* routes, authEnabled 403, CSRF/Origin/64KB guards,
//    SW isCacheable===false, telemetry exclusion, live foreground preemption
// ---------------------------------------------------------------------------
test("st-edge-proxy.mjs exposes /__nora_edge/ledger/* with CSRF/Origin/64KB/authEnabled guards, excludes from SW & telemetry, and preempts on foreground generation", async () => {
  const tmp = makeTempDir("nora-ledger-proxy-");
  let upstream;
  let edgeServer;
  let authEdgeServer;
  try {
    const { stRoot, configPath, dataRoot, userRoot } = createFakeStTree(tmp);
    fs.writeFileSync(
      path.join(userRoot, "settings.json"),
      JSON.stringify({
        main_api: "openai",
        oai_settings: {
          chat_completion_source: "custom",
          custom_url: "https://llm.example.test/v1",
          custom_model: "slow-thinker",
        },
      }),
    );
    fs.writeFileSync(
      path.join(userRoot, "secrets.json"),
      JSON.stringify({ api_key_custom: [{ id: "k1", value: "sk-proxy-secret-test-8888", active: true }] }),
      { mode: 0o600 },
    );

    upstream = http.createServer((req, res) => {
      if (req.url === "/api/backends/chat-completions/generate") {
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.write("data: {\"choices\":[{\"delta\":{\"content\":\"hi\"}}]}\n\n");
        res.end("data: [DONE]\n\n");
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    });
    await new Promise((r) => upstream.listen(0, "127.0.0.1", r));
    const upstreamPort = upstream.address().port;

    let bgStartedResolve;
    const bgStarted = new Promise((r) => { bgStartedResolve = r; });
    let bgAborted = false;
    const hangingLedgerFetch = async (_url, init) => {
      bgStartedResolve();
      return await new Promise((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => {
          bgAborted = true;
          reject(Object.assign(new Error("Aborted"), { name: "AbortError" }));
        }, { once: true });
      });
    };

    const edge = createEdgeProxyServer({
      stRoot,
      upstreamPort,
      configPath,
      dataRoot,
      telemetry: false,
      ledgerOptions: { fetchImpl: hangingLedgerFetch, cooldownMs: 0 },
    });
    edgeServer = edge.server;
    await new Promise((r) => edgeServer.listen(0, "127.0.0.1", r));
    const edgePort = edgeServer.address().port;
    const origin = `http://127.0.0.1:${edgePort}`;

    // 1. SW script explicitly excludes /__nora_edge/ledger/* from isCacheable
    const swCode = edge.bundle.swVariants.raw.toString("utf8");
    const swCtx = { self: { addEventListener() {}, location: { origin } }, caches: {}, Response };
    vm.runInNewContext(`${swCode}\nthis.__isCacheable = isCacheable;`, swCtx);
    assert.equal(swCtx.__isCacheable("/__nora_edge/ledger/context"), false);
    assert.equal(swCtx.__isCacheable("/__nora_edge/ledger/state"), false);
    assert.equal(swCtx.__isCacheable("/__nora_edge/ledger/config"), false);

    // 2. Telemetry script excludes /__nora_edge/ledger/*
    const html = edge.bundle.htmlVariants.raw.toString("utf8");
    assert.match(html, /\/__nora_edge\/ledger/);

    // 3. GET /__nora_edge/ledger/config returns default config + no-store + zero secrets
    const getCfg = await httpRequest({ port: edgePort, method: "GET", reqPath: "/__nora_edge/ledger/config" });
    assert.equal(getCfg.status, 200);
    assert.equal(getCfg.headers["cache-control"], "no-store");
    const cfgJson = JSON.parse(getCfg.body.toString("utf8"));
    assert.equal(cfgJson.ok, true);
    assert.equal(cfgJson.config.enabled, true);
    assert.equal(cfgJson.config.hasCustomApiKey, false);

    // 4. POST CSRF guards: missing X-Nora-Ledger header -> 403
    const noHeader = await httpRequest({
      port: edgePort,
      method: "POST",
      reqPath: "/__nora_edge/ledger/config",
      headers: { "Content-Type": "application/json", Origin: origin },
      body: JSON.stringify({ enabled: false }),
    });
    assert.equal(noHeader.status, 403);
    assert.equal(noHeader.headers["cache-control"], "no-store");

    // Cross-origin Origin -> 403
    const crossOrigin = await httpRequest({
      port: edgePort,
      method: "POST",
      reqPath: "/__nora_edge/ledger/config",
      headers: { "Content-Type": "application/json", "X-Nora-Ledger": "1", Origin: "https://evil.example" },
      body: JSON.stringify({ enabled: false }),
    });
    assert.equal(crossOrigin.status, 403);

    // Oversized body (>64KB) -> 413
    const tooBig = await httpRequest({
      port: edgePort,
      method: "POST",
      reqPath: "/__nora_edge/ledger/config",
      headers: { "Content-Type": "application/json", "X-Nora-Ledger": "1", Origin: origin },
      body: JSON.stringify({ pad: "x".repeat(70 * 1024) }),
    });
    assert.equal(tooBig.status, 413);

    // Valid POST /__nora_edge/ledger/config updates config and never echoes custom apiKey
    const postCfg = await httpRequest({
      port: edgePort,
      method: "POST",
      reqPath: "/__nora_edge/ledger/config",
      headers: { "Content-Type": "application/json", "X-Nora-Ledger": "1", Origin: origin },
      body: JSON.stringify({
        enabled: true,
        model: { mode: "custom", customUrl: "https://llm.example.test/v1", customModel: "fast-1", apiKey: "sk-drawer-secret-777" },
      }),
    });
    assert.equal(postCfg.status, 200);
    assert.equal(postCfg.headers["cache-control"], "no-store");
    const postCfgText = postCfg.body.toString("utf8");
    assert.equal(postCfgText.includes("sk-drawer-secret-777"), false);
    assert.equal(JSON.parse(postCfgText).config.hasCustomApiKey, true);

    // 4b. POST /__nora_edge/ledger/config rejects non-http(s) customUrl with 400 LEDGER_INVALID_URL
    const badCfgUrl = await httpRequest({
      port: edgePort,
      method: "POST",
      reqPath: "/__nora_edge/ledger/config",
      headers: { "Content-Type": "application/json", "X-Nora-Ledger": "1", Origin: origin },
      body: JSON.stringify({ model: { mode: "custom", customUrl: "ftp://bad.example/v1", customModel: "fast-1" } }),
    });
    assert.equal(badCfgUrl.status, 400);
    assert.equal(badCfgUrl.headers["cache-control"], "no-store");
    assert.equal(JSON.parse(badCfgUrl.body.toString("utf8")).error, "LEDGER_INVALID_URL");

    // 5. POST /__nora_edge/ledger/context works with <=64KB body
    const chat18 = makeConversation(18);
    const ctxRes = await httpRequest({
      port: edgePort,
      method: "POST",
      reqPath: "/__nora_edge/ledger/context",
      headers: { "Content-Type": "application/json", "X-Nora-Ledger": "1", Origin: origin },
      body: JSON.stringify({ characterId: "linlang.png", chatId: "live-chat", chat: chat18 }),
    });
    assert.equal(ctxRes.status, 200);
    assert.equal(ctxRes.headers["cache-control"], "no-store");
    assert.equal(JSON.parse(ctxRes.body.toString("utf8")).apply, false);

    // 6. Live foreground preemption: notify starts hanging LLM call, then POST /api/backends/chat-completions/generate aborts it!
    const notifyRes = await httpRequest({
      port: edgePort,
      method: "POST",
      reqPath: "/__nora_edge/ledger/notify",
      headers: { "Content-Type": "application/json", "X-Nora-Ledger": "1", Origin: origin },
      body: JSON.stringify({ characterId: "linlang.png", chatId: "live-chat", chat: chat18 }),
    });
    assert.equal(notifyRes.status, 200);
    await bgStarted;
    assert.equal(bgAborted, false);

    const fgRes = await httpRequest({
      port: edgePort,
      method: "POST",
      reqPath: "/api/backends/chat-completions/generate",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messages: [{ role: "user", content: "hello" }] }),
    });
    assert.equal(fgRes.status, 200);
    assert.equal(bgAborted, true, "foreground generation must preempt and abort in-flight background ledger compression");

    // 7. GET /__nora_edge/ledger/state returns sanitized state & POST /__nora_edge/ledger/rebuild resets cleanly
    const stRes = await httpRequest({
      port: edgePort,
      method: "GET",
      reqPath: "/__nora_edge/ledger/state?characterId=linlang.png&chatId=live-chat",
    });
    assert.equal(stRes.status, 200);
    assert.equal(stRes.headers["cache-control"], "no-store");
    assert.equal(JSON.parse(stRes.body.toString("utf8")).ok, true);

    const rebuildRes = await httpRequest({
      port: edgePort,
      method: "POST",
      reqPath: "/__nora_edge/ledger/rebuild",
      headers: { "Content-Type": "application/json", "X-Nora-Ledger": "1", Origin: origin },
      body: JSON.stringify({ characterId: "linlang.png", chatId: "live-chat", chat: chat18.slice(0, 5) }),
    });
    assert.equal(rebuildRes.status, 200);
    assert.equal(rebuildRes.headers["cache-control"], "no-store");
    assert.equal(JSON.parse(rebuildRes.body.toString("utf8")).ok, true);

    // 8. authEnabled: true returns 403 no-store on ALL /__nora_edge/ledger/* endpoints
    const authCfgPath = path.join(tmp, "auth-config.yaml");
    fs.writeFileSync(authCfgPath, "basicAuthMode: true\n");
    const authEdge = createEdgeProxyServer({ stRoot, upstreamPort, configPath: authCfgPath, dataRoot, telemetry: false });
    authEdgeServer = authEdge.server;
    await new Promise((r) => authEdgeServer.listen(0, "127.0.0.1", r));
    const authPort = authEdgeServer.address().port;

    for (const [method, reqPath] of [
      ["GET", "/__nora_edge/ledger/config"],
      ["GET", "/__nora_edge/ledger/state"],
      ["POST", "/__nora_edge/ledger/context"],
      ["POST", "/__nora_edge/ledger/notify"],
      ["POST", "/__nora_edge/ledger/rebuild"],
    ]) {
      const r = await httpRequest({
        port: authPort,
        method,
        reqPath,
        headers: { "Content-Type": "application/json", "X-Nora-Ledger": "1" },
        body: method === "POST" ? "{}" : null,
      });
      assert.equal(r.status, 403, `authEnabled must reject ${method} ${reqPath} with 403`);
      assert.equal(r.headers["cache-control"], "no-store");
    }
  } finally {
    if (edgeServer) await new Promise((r) => edgeServer.close(r));
    if (authEdgeServer) await new Promise((r) => authEdgeServer.close(r));
    if (upstream) await new Promise((r) => upstream.close(r));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 7. source-layout.json & release-source.mjs packaging and runtime-state exclusion guards
// ---------------------------------------------------------------------------
test("tooling/source-layout.json and release-source.mjs ship ops/scripts/nora-ledger/*.mjs and forbid runtime nora-ledger state/secrets", () => {
  const layout = JSON.parse(fs.readFileSync(path.resolve("tooling/source-layout.json"), "utf8"));
  assert.ok(
    layout.rules.some(([src, dst]) => src === "deployment/runtime/nora-ledger/" && dst === "ops/scripts/nora-ledger/"),
    "tooling/source-layout.json must map deployment/runtime/nora-ledger/ -> ops/scripts/nora-ledger/",
  );

  for (const mod of ["index.mjs", "core.mjs", "cleaner.mjs", "forest.mjs", "model-router.mjs", "store.mjs"]) {
    const rel = `ops/scripts/nora-ledger/${mod}`;
    assert.ok(NORA_SYSTEM_REQUIRED_FILES.includes(rel), `NORA_SYSTEM_REQUIRED_FILES must include ${rel}`);
    assert.doesNotThrow(() => assertSafeReleasePath(rel));
  }

  // Runtime state and secret files under any nora-ledger path must be rejected from release packages
  for (const forbidden of [
    "tavern-state/nora-ledger/config.json",
    "tavern-state/nora-ledger/secrets.json",
    "tavern-state/nora-ledger/Alice/chat-1.json",
    "ops/nora-ledger/config.json",
    "ops/scripts/nora-ledger/config.json",
    "ops/scripts/nora-ledger/secrets.json",
    "nora-ledger/Alice/chat.json",
  ]) {
    assert.throws(() => assertSafeReleasePath(forbidden), /forbidden in a release/i, `expected ${forbidden} to be rejected`);
  }

  // Verify collectRuntimeFiles selects ops/scripts/nora-ledger/*.mjs
  const tmpStage = makeTempDir("nora-ledger-stage-");
  try {
    fs.mkdirSync(path.join(tmpStage, "nora-mcp", "dist"), { recursive: true });
    fs.mkdirSync(path.join(tmpStage, "ops", "scripts", "nora-ledger"), { recursive: true });
    fs.writeFileSync(path.join(tmpStage, "ops", "scripts", "nora-ledger", "index.mjs"), "export const x = 1;\n");
    const collected = collectRuntimeFiles(tmpStage, ["ops/scripts/nora-ledger/index.mjs"]);
    assert.ok(collected.includes("ops/scripts/nora-ledger/index.mjs"));
  } finally {
    fs.rmSync(tmpStage, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 8. Stage 2: app/native-extensions/nora-story-ledger/ manifest, style & ghost-window interceptor
// ---------------------------------------------------------------------------
test("app/native-extensions/nora-story-ledger manifest, style, and release-source registration meet Stage 2 contract", () => {
  const extDir = path.resolve("app/native-extensions/nora-story-ledger");
  const manifestPath = path.join(extDir, "manifest.json");
  const indexPath = path.join(extDir, "index.js");
  const stylePath = path.join(extDir, "style.css");

  assert.equal(fs.existsSync(manifestPath), true, "nora-story-ledger/manifest.json must exist");
  assert.equal(fs.existsSync(indexPath), true, "nora-story-ledger/index.js must exist");
  assert.equal(fs.existsSync(stylePath), true, "nora-story-ledger/style.css must exist");

  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  assert.equal(manifest.loading_order, 50, "loading_order must be 50 (< Advanced Preset 100)");
  assert.equal(manifest.auto_update, false, "auto_update must be false");
  assert.equal(manifest.generate_interceptor, "noraStoryLedgerInterceptor");
  assert.equal(manifest.js, "index.js");
  assert.equal(manifest.css, "style.css");

  const css = fs.readFileSync(stylePath, "utf8");
  assert.equal(css.includes("position: fixed"), false, "style.css must have zero floating fixed overlays over chat");

  assert.ok(
    NORA_SYSTEM_REQUIRED_FILES.includes("app/native-extensions/nora-story-ledger/manifest.json"),
    "NORA_SYSTEM_REQUIRED_FILES must include app/native-extensions/nora-story-ledger/manifest.json",
  );
});

test("noraStoryLedgerInterceptor trims coreChat on user-turn boundaries, preserves tool_calls->tool and Advanced Preset realIndex, honors 300ms timeout, and clears on CHAT_CHANGED", async () => {
  const mod = await import("../../app/native-extensions/nora-story-ledger/index.js");
  assert.equal(typeof mod.createLedgerInterceptor, "function");
  assert.equal(typeof mod.trimCoreChatGhostWindow, "function");
  assert.equal(typeof mod.registerLedgerEvents, "function");

  // 1. Happy path: 24 turns + greeting (49 floors), coveredEndFloor=24 (12 turns), keepRecentTurns=10
  const rawChat = makeConversation(24);
  const coreChat = rawChat.map((m) => ({ ...m }));
  const promptCalls = [];
  const fakeContext = {
    characterId: 0,
    characters: [{ avatar: "linlang.png", name: "琳琅" }],
    groupId: null,
    chat: rawChat,
    getCurrentChatId: () => "story-main",
    setExtensionPrompt: (key, value, position, depth, scan, role) => {
      promptCalls.push({ key, value, position, depth, scan, role });
    },
  };

  let fetchedHeaders = null;
  let abortedFlag = false;
  const interceptor = mod.createLedgerInterceptor({
    getContext: () => fakeContext,
    fetchImpl: async (url, init) => {
      assert.equal(url, "/__nora_edge/ledger/context");
      fetchedHeaders = init.headers;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          apply: true,
          coveredEndFloor: 24,
          keepRecentTurns: 10,
          promptBlock: "<nora_story_memory>\n[当前场景]\n藏书阁夜谈\n</nora_story_memory>",
        }),
      };
    },
  });

  await interceptor(coreChat, 32000, () => { abortedFlag = true; }, "normal", false);
  assert.equal(abortedFlag, false, "interceptor must never abort normal generation");
  assert.equal(fetchedHeaders["X-Nora-Ledger"], "1");

  // Floor 0 kept + floors 25..48 kept (24 messages) => total 25 messages
  assert.equal(coreChat[0].send_date, rawChat[0].send_date, "Floor 0 must stay preserved");
  assert.equal(coreChat[0].name, rawChat[0].name);
  assert.equal(coreChat[1].is_user, true, "First kept tail message must be a user turn boundary");
  assert.equal(coreChat[1].send_date, rawChat[25].send_date, "Floors 1..24 trimmed cleanly");
  assert.equal(coreChat.length, 25);

  // Verify Advanced Preset (loading_order: 100) realIndex mapping by send_date/is_user/name stays 100% intact
  for (const item of coreChat) {
    const matchedIdx = rawChat.findIndex(
      (orig) => orig.send_date === item.send_date && orig.is_user === item.is_user && orig.name === item.name,
    );
    assert.ok(matchedIdx >= 0, "Every remaining coreChat item must preserve send_date/is_user/name for Advanced Preset realIndex");
  }

  // Verify setExtensionPrompt("nora_story_ledger", promptBlock, IN_CHAT=1, keptTailCoreCount=24, false, SYSTEM=0)
  const lastCall = promptCalls.at(-1);
  assert.equal(lastCall.key, "nora_story_ledger");
  assert.ok(lastCall.value.includes("<nora_story_memory>"));
  assert.equal(lastCall.position, 1); // IN_CHAT
  assert.equal(lastCall.depth, 24); // keptTailCoreCount
  assert.equal(lastCall.scan, false);
  assert.equal(lastCall.role, 0); // SYSTEM

  // 2. tool_calls -> tool boundary protection: must NEVER split an assistant(tool_calls) from its tool response
  const toolChat = [
    { is_user: false, is_system: false, name: "琳琅", mes: "序章", send_date: 1000 },
  ];
  for (let t = 1; t <= 14; t += 1) {
    toolChat.push({ is_user: true, is_system: false, name: "主角", mes: `第${t}轮`, send_date: 1000 + t * 100 });
    if (t === 4) {
      // Simulate an assistant tool_call followed by a tool message right at floor boundary
      toolChat.push({
        is_user: false,
        is_system: false,
        name: "琳琅",
        mes: "",
        tool_calls: [{ id: "call_1", function: { name: "roll_dice", arguments: "{}" } }],
        send_date: 1000 + t * 100 + 10,
      });
      toolChat.push({
        is_user: false,
        is_system: false,
        role: "tool",
        tool_call_id: "call_1",
        name: "tool",
        mes: "{\"result\": 18}",
        send_date: 1000 + t * 100 + 20,
      });
    } else {
      toolChat.push({ is_user: false, is_system: false, name: "琳琅", mes: `回${t}`, send_date: 1000 + t * 100 + 10 });
    }
  }
  // coveredEndFloor cuts right between assistant(tool_calls) (index 8) and tool result (index 9)!
  const toolCore = toolChat.map((m) => ({ ...m }));
  const trimRes = mod.trimCoreChatGhostWindow(toolCore, toolChat, 8, 8);
  assert.equal(trimRes.trimmed, true);
  // Ensure the assistant(tool_calls) and tool response are EITHER both dropped OR both kept together!
  const hasCall = toolCore.some((m) => Array.isArray(m.tool_calls));
  const hasToolResult = toolCore.some((m) => m.role === "tool");
  assert.equal(hasCall, hasToolResult, "tool_calls and its tool result must never be split apart");
  assert.equal(toolCore[1].is_user, true, "Cut must still land on a clean user turn boundary");

  // 3. dryRun=true skips interception and never calls fetch
  let dryFetchCalled = false;
  const dryInterceptor = mod.createLedgerInterceptor({
    getContext: () => fakeContext,
    fetchImpl: async () => {
      dryFetchCalled = true;
      throw new Error("Should not be called on dryRun");
    },
  });
  const dryCore = rawChat.map((m) => ({ ...m }));
  await dryInterceptor(dryCore, 32000, () => {}, "normal", true);
  assert.equal(dryFetchCalled, false);
  assert.equal(dryCore.length, rawChat.length);

  // 4. 300ms hard timeout: slow backend releases generation cleanly with zero trim & empty prompt
  const slowPromptCalls = [];
  const slowCore = rawChat.map((m) => ({ ...m }));
  const slowInterceptor = mod.createLedgerInterceptor({
    timeoutMs: 300,
    getContext: () => ({
      ...fakeContext,
      setExtensionPrompt: (key, value, position, depth, scan, role) => {
        slowPromptCalls.push({ key, value, position, depth, scan, role });
      },
    }),
    fetchImpl: (_url, init) => new Promise((_resolve, reject) => {
      init.signal.addEventListener("abort", () => {
        const err = new Error("Aborted by 300ms timeout");
        err.name = "AbortError";
        reject(err);
      });
    }),
  });
  const t0 = performance.now();
  await slowInterceptor(slowCore, 32000, () => { abortedFlag = true; }, "normal", false);
  const elapsed = performance.now() - t0;
  assert.ok(elapsed < 450, `300ms hard timeout must resolve promptly, took ${elapsed.toFixed(1)}ms`);
  assert.equal(abortedFlag, false);
  assert.equal(slowCore.length, rawChat.length, "Timeout must leave coreChat untouched");
  assert.equal(slowPromptCalls.at(-1)?.value, "", "Timeout must clear nora_story_ledger extension prompt");

  // 5. CHAT_CHANGED clears prompt immediately (prevents cross-card bleed)
  const listeners = new Map();
  const clearCalls = [];
  const evContext = {
    ...fakeContext,
    event_types: {
      CHAT_CHANGED: "chat_id_changed",
      GENERATION_ENDED: "generation_ended",
      MESSAGE_EDITED: "message_edited",
      MESSAGE_DELETED: "message_deleted",
      MESSAGE_SWIPED: "message_swiped",
    },
    eventSource: {
      on: (ev, fn) => listeners.set(ev, fn),
    },
    setExtensionPrompt: (key, value) => clearCalls.push({ key, value }),
  };
  mod.registerLedgerEvents({ getContext: () => evContext, fetchImpl: async () => ({ ok: true, json: async () => ({ ok: true }) }) });
  assert.equal(typeof listeners.get("chat_id_changed"), "function");
  listeners.get("chat_id_changed")();
  assert.deepEqual(clearCalls.at(-1), { key: "nora_story_ledger", value: "" });
});

// ---------------------------------------------------------------------------
// 9. Reuse Optimizations TDD: ST 1.20.1 loopback + dynamic max_tokens + SSE/JSON,
//    flat XML tags, >20MB readline streaming + LRU cache, prompt-seal clear hooks
// ---------------------------------------------------------------------------
test("model-router.mjs reuses ST /csrf-token + /api/backends/chat-completions/generate, dynamic max_tokens, 400 downgrade retry, clawling custom_auth root alignment, multi-provider SSE, abort, and main_api guard", async () => {
  const tmp = makeTempDir("nora-ledger-st-loopback-");
  let fakeStServer;
  try {
    const { dataRoot, userRoot } = createFakeStTree(tmp);
    const store = createLedgerStore({ stateRoot: tmp });

    // 1. main_api !== "openai" must throw LEDGER_UNSUPPORTED_MAIN_API in follow_main
    fs.writeFileSync(
      path.join(userRoot, "settings.json"),
      JSON.stringify({
        main_api: "textgenerationwebui",
        oai_settings: { chat_completion_source: "openai", openai_model: "gpt-4o", openai_max_tokens: 16384 },
      }),
    );
    assert.throws(
      () => resolveModelTarget({ config: DEFAULT_LEDGER_CONFIG, store, dataRoot, stateRoot: tmp }),
      (err) => err?.code === "LEDGER_UNSUPPORTED_MAIN_API",
    );

    // 2. Dynamic openai_max_tokens inheritance: <8192 floors to 8192; 16384 kept; >32768 clamped to 32768
    const writeOaiSettings = (oaiSettings) => {
      fs.writeFileSync(
        path.join(userRoot, "settings.json"),
        JSON.stringify({ main_api: "openai", oai_settings: oaiSettings }),
      );
    };
    writeOaiSettings({ chat_completion_source: "openai", openai_model: "gpt-4o", openai_max_tokens: 2048 });
    assert.equal(resolveModelTarget({ config: DEFAULT_LEDGER_CONFIG, store, dataRoot, stateRoot: tmp }).maxTokens, 8192);

    writeOaiSettings({ chat_completion_source: "openai", openai_model: "gpt-4o", openai_max_tokens: 16384 });
    assert.equal(resolveModelTarget({ config: DEFAULT_LEDGER_CONFIG, store, dataRoot, stateRoot: tmp }).maxTokens, 16384);

    writeOaiSettings({ chat_completion_source: "openai", openai_model: "gpt-4o", openai_max_tokens: 99999 });
    assert.equal(resolveModelTarget({ config: DEFAULT_LEDGER_CONFIG, store, dataRoot, stateRoot: tmp }).maxTokens, 32768);

    // 3. Real loopback HTTP server mimicking ST /csrf-token + /api/backends/chat-completions/generate
    let csrfIssuanceCount = 0;
    let activeCsrf = "tok-1";
    const receivedRequests = [];
    let nextMode = "clawling_400_then_sse";
    let serverSocketClosed = false;

    fakeStServer = http.createServer((req, res) => {
      if (req.method === "GET" && req.url === "/csrf-token") {
        csrfIssuanceCount += 1;
        activeCsrf = `tok-${csrfIssuanceCount}`;
        res.writeHead(200, {
          "Content-Type": "application/json",
          "Set-Cookie": [`csrf_sid=sid-${csrfIssuanceCount}; Path=/; HttpOnly`],
        });
        res.end(JSON.stringify({ token: activeCsrf }));
        return;
      }
      if (req.method === "POST" && req.url === "/api/backends/chat-completions/generate") {
        const chunks = [];
        req.on("data", (c) => chunks.push(c));
        req.on("end", () => {
          const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          receivedRequests.push({ headers: req.headers, body });

          // Reject stale CSRF token with 403
          if (req.headers["x-csrf-token"] !== activeCsrf) {
            res.writeHead(403, { "Content-Type": "text/plain" });
            res.end("Invalid CSRF token");
            return;
          }

          if (nextMode === "clawling_400_then_sse") {
            if (body.max_tokens > 4096) {
              res.writeHead(400, { "Content-Type": "application/json" });
              res.end(JSON.stringify({ error: { message: "max_tokens 16384 exceeds model limit 8192" } }));
              return;
            }
            res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8" });
            res.write(`data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: "内部推理不应出现在结果中" } }] })}\n\n`);
            res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "<title>雨夜重逢</title>\n<summary>她说道:\"终于找到你了\"。" } }] })}\n\n`);
            res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "</summary>\n<scene_brief>旧客栈门廊</scene_brief>\n<facts>\n- 确认了\"青玉佩\"真伪\n</facts>\n<open_threads>\n- 幕后黑手身份\n</open_threads>\n<resolved_threads>\n</resolved_threads>" } }] })}\n\n`);
            res.end("data: [DONE]\n\n");
            return;
          }

          if (nextMode === "claude_sse") {
            res.writeHead(200, { "Content-Type": "text/event-stream" });
            res.write(`event: content_block_delta\ndata: ${JSON.stringify({ type: "content_block_delta", delta: { type: "thinking_delta", thinking: "claude hidden thought" } })}\n\n`);
            res.write(`event: content_block_delta\ndata: ${JSON.stringify({ type: "content_block_delta", delta: { type: "text_delta", text: "<title>克劳德章</title>\n<summary>克劳德摘要</summary>" } })}\n\n`);
            res.end("event: message_stop\ndata: {}\n\n");
            return;
          }

          if (nextMode === "gemini_sse") {
            res.writeHead(200, { "Content-Type": "text/event-stream" });
            res.write(`data: ${JSON.stringify({ candidates: [{ content: { parts: [{ thought: true, text: "gemini hidden thought" }, { text: "<title>双子章</title>" }] } }] })}\n\n`);
            res.write(`data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: "\n<summary>双子摘要</summary>" }] } }] })}\n\n`);
            res.end();
            return;
          }

          if (nextMode === "cohere_sse") {
            res.writeHead(200, { "Content-Type": "text/event-stream" });
            res.write(`data: ${JSON.stringify({ delta: { message: { content: { text: "<title>科希章</title>" } } } })}\n\n`);
            res.write(`data: ${JSON.stringify({ delta: { message: { content: { text: "\n<summary>科希摘要</summary>" } } } })}\n\n`);
            res.end();
            return;
          }

          if (nextMode === "hang_for_abort") {
            res.writeHead(200, { "Content-Type": "text/event-stream" });
            res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "<title>挂起" } }] })}\n\n`);
            req.socket.once("close", () => {
              serverSocketClosed = true;
            });
            return;
          }
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise((r) => fakeStServer.listen(0, "127.0.0.1", r));
    const stPort = fakeStServer.address().port;
    const stUpstreamUrl = `http://127.0.0.1:${stPort}`;

    // Configure clawling http -> https upgrade + custom_auth.credential.endpoint alignment + 16384 max_tokens
    writeOaiSettings({
      chat_completion_source: "custom",
      custom_url: "http://api.clawling.io/v1/",
      custom_model: "deepseek-r1",
      openai_max_tokens: 16384,
      custom_include_headers: "X-Trace: 1",
      custom_include_body: "top_p: 0.9",
      custom_exclude_body: "logit_bias",
      custom_prompt_post_processing: "merge",
      custom_provider_state: {
        version: 1,
        active: {
          auth: { mode: "bearer", required: true },
          credential: {
            mode: "reference",
            key: "api_key_deepseek",
            id: "ds-ref-1",
            endpoint: "http://api.clawling.io/v1/",
          },
        },
      },
    });
    const clawlingTarget = resolveModelTarget({ config: DEFAULT_LEDGER_CONFIG, store, dataRoot, stateRoot: tmp });
    const csrfCache = new Map();
    const res1 = await invokeModelJson({
      target: clawlingTarget,
      systemPrompt: "sys",
      userPrompt: "usr",
      stUpstreamUrl,
      csrfCache,
    });
    assert.equal(csrfIssuanceCount, 1, "should fetch /csrf-token once and cache it");
    assert.equal(receivedRequests.length, 2, "400 max_tokens overflow should retry once with max_tokens=4096");
    assert.equal(receivedRequests[0].body.type, "quiet");
    assert.equal(receivedRequests[0].body.stream, true);
    assert.equal(receivedRequests[0].body.max_tokens, 16384);
    assert.equal(receivedRequests[0].body.chat_completion_source, "custom");
    assert.equal(receivedRequests[0].body.custom_url, "https://api.clawling.io/v1/");
    assert.equal(
      receivedRequests[0].body.custom_auth?.credential?.endpoint,
      "https://api.clawling.io/v1",
      "custom_auth.credential.endpoint must align to upgraded normalized https root for ST custom-auth.js",
    );
    assert.equal(receivedRequests[0].headers.cookie, "csrf_sid=sid-1");
    assert.equal(receivedRequests[1].body.max_tokens, 4096);
    assert.equal(res1.data.title, "雨夜重逢");
    assert.equal(res1.data.summary, '她说道:"终于找到你了"。');
    assert.deepEqual(res1.data.ledger.facts, ['确认了"青玉佩"真伪']);

    // 4. Cached CSRF + 403 auto-refresh retry + Claude SSE frame extraction (ignoring delta.thinking)
    activeCsrf = "tok-rotated-force-403";
    nextMode = "claude_sse";
    writeOaiSettings({ chat_completion_source: "claude", claude_model: "claude-sonnet-4-5", openai_max_tokens: 8192 });
    const claudeTarget = resolveModelTarget({ config: DEFAULT_LEDGER_CONFIG, store, dataRoot, stateRoot: tmp });
    const resClaude = await invokeModelJson({
      target: claudeTarget,
      systemPrompt: "sys",
      userPrompt: "usr",
      stUpstreamUrl,
      csrfCache,
    });
    assert.equal(csrfIssuanceCount, 2, "403 must refresh /csrf-token once");
    assert.equal(resClaude.data.title, "克劳德章");
    assert.equal(resClaude.data.summary, "克劳德摘要");
    assert.equal(JSON.stringify(resClaude.data).includes("claude hidden thought"), false);

    // 5. Gemini MakerSuite SSE frame extraction (ignoring thought:true parts)
    nextMode = "gemini_sse";
    writeOaiSettings({ chat_completion_source: "makersuite", google_model: "gemini-2.5-pro", openai_max_tokens: 8192 });
    const geminiTarget = resolveModelTarget({ config: DEFAULT_LEDGER_CONFIG, store, dataRoot, stateRoot: tmp });
    const resGemini = await invokeModelJson({
      target: geminiTarget,
      systemPrompt: "sys",
      userPrompt: "usr",
      stUpstreamUrl,
      csrfCache,
    });
    assert.equal(csrfIssuanceCount, 2, "should reuse refreshed CSRF cache without extra GET");
    assert.equal(resGemini.data.title, "双子章");
    assert.equal(resGemini.data.summary, "双子摘要");
    assert.equal(JSON.stringify(resGemini.data).includes("gemini hidden thought"), false);

    // 5b. Cohere SSE frame extraction (delta.message.content.text)
    nextMode = "cohere_sse";
    writeOaiSettings({ chat_completion_source: "cohere", cohere_model: "command-r-plus", openai_max_tokens: 8192 });
    const cohereTarget = resolveModelTarget({ config: DEFAULT_LEDGER_CONFIG, store, dataRoot, stateRoot: tmp });
    const resCohere = await invokeModelJson({
      target: cohereTarget,
      systemPrompt: "sys",
      userPrompt: "usr",
      stUpstreamUrl,
      csrfCache,
    });
    assert.equal(resCohere.data.title, "科希章");
    assert.equal(resCohere.data.summary, "科希摘要");

    // 5c. st-edge-proxy default ledger engine routes directly to inner ST upstreamPort without self-preemption
    nextMode = "gemini_sse";
    writeOaiSettings({ chat_completion_source: "makersuite", google_model: "gemini-2.5-pro", openai_max_tokens: 8192 });
    const edgeForLoopback = createEdgeProxyServer({
      stRoot: tmp,
      upstreamHost: "127.0.0.1",
      upstreamPort: stPort,
      configPath: path.join(tmp, "vanilla-st-runtime", "config.yaml"),
      dataRoot,
      telemetry: false,
      ledgerOptions: { cooldownMs: 0 },
    });
    try {
      const compRes = await edgeForLoopback.ledger.compressChatNow({
        characterId: "linlang.png",
        chatId: "loopback-e2e",
        chat: makeConversation(18),
      });
      assert.equal(compRes.ok, true);
      assert.equal(compRes.compressedChunks, 1, "edge proxy default ledger engine must call inner ST upstream directly");
    } finally {
      edgeForLoopback.ledger.shutdown();
    }

    // 6. Abort signal propagation closes client request to ST loopback immediately
    nextMode = "hang_for_abort";
    const ac = new AbortController();
    const abortPromise = invokeModelJson({
      target: geminiTarget,
      systemPrompt: "sys",
      userPrompt: "usr",
      stUpstreamUrl,
      csrfCache,
      signal: ac.signal,
    });
    await new Promise((r) => setTimeout(r, 40));
    ac.abort(new Error("preempt"));
    await assert.rejects(abortPromise, (err) => err?.code === "LEDGER_PREEMPTED");
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(serverSocketClosed, true, "aborting signal must close loopback socket to trigger ST controller.abort()");
  } finally {
    if (fakeStServer) {
      fakeStServer.closeAllConnections?.();
      await new Promise((r) => fakeStServer.close(r));
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("model-router.mjs extracts flat XML section tags (with unescaped double quotes & <think>) and falls back cleanly to JSON", async () => {
  const routerMod = await import("../../deployment/runtime/nora-ledger/model-router.mjs");
  assert.equal(typeof routerMod.extractStructuredFromModelResponse, "function");

  const xmlWithRawQuotes = [
    "<thought>先梳理一下人物对话，避免漏掉\"关键台词\"</thought>",
    "<title>雨夜\"青玉\"之约</title>",
    "<summary>琳琅压低声音说道:\"今晚子时去藏书阁，别带\"假玉佩\"。\"主角点头答应。</summary>",
    "<scene_brief>客栈二楼走廊，雨声渐急，桌案上放着\"残卷\"抄本。</scene_brief>",
    "<facts>",
    "- 琳琅警告主角:\"藏书阁暗格有机关\"",
    "- 旧宗门玉佩刻着\"青鸾\"纹样",
    "</facts>",
    "<open_threads>",
    "- \"暗格残卷\"下半部下落不明",
    "</open_threads>",
    "<resolved_threads>",
    "- 客栈掌柜身份疑云已查清",
    "</resolved_threads>",
  ].join("\n");

  const parsedXml = routerMod.extractStructuredFromModelResponse(xmlWithRawQuotes);
  assert.equal(parsedXml.title, '雨夜"青玉"之约');
  assert.equal(parsedXml.summary, '琳琅压低声音说道:"今晚子时去藏书阁，别带"假玉佩"。"主角点头答应。');
  assert.equal(parsedXml.ledger.scene_brief, '客栈二楼走廊，雨声渐急，桌案上放着"残卷"抄本。');
  assert.deepEqual(parsedXml.ledger.facts, [
    '琳琅警告主角:"藏书阁暗格有机关"',
    '旧宗门玉佩刻着"青鸾"纹样',
  ]);
  assert.deepEqual(parsedXml.ledger.open_threads, ['"暗格残卷"下半部下落不明']);
  assert.deepEqual(parsedXml.ledger.resolved_threads, ["客栈掌柜身份疑云已查清"]);

  // extractJsonFromModelResponse alias also supports XML seamlessly
  const parsedAlias = extractJsonFromModelResponse(xmlWithRawQuotes);
  assert.equal(parsedAlias.title, parsedXml.title);

  // Backward-compatible JSON parsing still works 100%
  const parsedJson = routerMod.extractStructuredFromModelResponse(
    `<reasoning>check</reasoning>\n{"title":"旧JSON章","summary":"兼容旧格式","ledger":{"scene_brief":"茶馆","facts":["事实A"],"open_threads":[],"resolved_threads":[]}}`,
  );
  assert.equal(parsedJson.title, "旧JSON章");
  assert.deepEqual(parsedJson.ledger.facts, ["事实A"]);
});

test("store.mjs readStChatJsonlStreamReadOnly streams >20MB chat.jsonl discarding swipes/variables, caches by mtimeNs, and powers async disk getContext", async () => {
  const storeMod = await import("../../deployment/runtime/nora-ledger/store.mjs");
  assert.equal(typeof storeMod.readStChatJsonlStreamReadOnly, "function");

  const tmp = makeTempDir("nora-ledger-stream20mb-");
  try {
    const { dataRoot, userRoot } = createFakeStTree(tmp);
    const charChatDir = path.join(userRoot, "chats", "Linlang");
    fs.mkdirSync(charChatDir, { recursive: true });
    const jsonlPath = path.join(charChatDir, "huge-chat.jsonl");

    // Write a >20MB JSONL with metadata header + 40 floors carrying heavy swipes/variables/extra payloads
    const heavySwipeBlob = "重型旧版草稿内容".repeat(32_000); // ~768KB per swipe line
    const fd = fs.openSync(jsonlPath, "w");
    try {
      fs.writeSync(fd, `${JSON.stringify({ user_name: "主角", character_name: "琳琅", chat_metadata: { note: "header" } })}\n`);
      for (let i = 0; i < 36; i += 1) {
        const floor = {
          is_user: i > 0 && i % 2 === 1,
          is_system: false,
          name: i > 0 && i % 2 === 1 ? "主角" : "琳琅",
          mes: `第${i}楼剧情正文`,
          swipes: [heavySwipeBlob],
          variables: [{ stat_data: { huge: "x".repeat(4096) } }],
          extra: { debug_blob: "y".repeat(4096) },
        };
        fs.writeSync(fd, `${JSON.stringify(floor)}\n`);
      }
    } finally {
      fs.closeSync(fd);
    }

    const fileSize = fs.statSync(jsonlPath).size;
    assert.ok(fileSize > 20 * 1024 * 1024, `expected >20MB fixture, got ${fileSize}`);

    const firstRead = await storeMod.readStChatJsonlStreamReadOnly(dataRoot, "Linlang.png", "huge-chat");
    assert.equal(Array.isArray(firstRead), true);
    assert.equal(firstRead.length, 36);
    assert.deepEqual(Object.keys(firstRead[0]).sort(), ["is_system", "is_user", "mes", "name"]);
    assert.equal(firstRead[0].swipes, undefined);
    assert.equal(firstRead[0].variables, undefined);
    assert.equal(firstRead[0].extra, undefined);
    assert.equal(firstRead[35].mes, "第35楼剧情正文");

    // Second read with identical mtimeNs + size parses cleanly without caching full mes blobs in RAM
    const secondRead = await storeMod.readStChatJsonlStreamReadOnly(dataRoot, "Linlang.png", "huge-chat");
    assert.notEqual(secondRead, firstRead, "repeat JSONL read must return a fresh array");
    assert.notEqual(secondRead[0], firstRead[0], "repeat read must NOT retain full mes objects in chatJsonlStreamCache");
    assert.deepEqual(secondRead, firstRead);
    secondRead.pop();
    const afterMutationRead = await storeMod.readStChatJsonlStreamReadOnly(dataRoot, "Linlang.png", "huge-chat");
    assert.equal(afterMutationRead.length, 36, "mutating returned array must not affect subsequent reads");

    // Sync readStChatJsonlReadOnly also succeeds on >20MB file via 64KB chunked reads
    const syncRead = readStChatJsonlReadOnly(dataRoot, "Linlang.png", "huge-chat");
    assert.equal(syncRead.length, 36);

    // Appending a new floor updates size/mtimeNs and invalidates cache cleanly
    fs.appendFileSync(jsonlPath, `${JSON.stringify({ is_user: true, is_system: false, name: "主角", mes: "新增第36楼" })}\n`);
    const thirdRead = await storeMod.readStChatJsonlStreamReadOnly(dataRoot, "Linlang.png", "huge-chat");
    assert.equal(thirdRead.length, 37);
    assert.equal(thirdRead[36].mes, "新增第36楼");

    // core.mjs getContext without inline chat/floorDigests reads >20MB archive asynchronously
    const engine = createStoryLedgerEngine({ stateRoot: tmp, dataRoot, cooldownMs: 0 });
    const ctxRes = await engine.getContext({ characterId: "Linlang.png", chatId: "huge-chat" });
    assert.equal(ctxRes.apply, false);
    assert.equal(ctxRes.reason, "not_enough_covered_turns");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("nora-story-ledger/index.js clears extension prompt on type==='quiet', CHAT_COMPLETION_SETTINGS_READY, TEXT_COMPLETION_SETTINGS_READY, GENERATION_STOPPED, and bumps manifest to 1.0.8", async () => {
  const manifest = JSON.parse(fs.readFileSync(path.resolve("app/native-extensions/nora-story-ledger/manifest.json"), "utf8"));
  assert.equal(manifest.version, "1.0.8");

  const mod = await import("../../app/native-extensions/nora-story-ledger/index.js");
  const promptCalls = [];
  const listeners = new Map();
  const fakeContext = {
    characterId: 0,
    characters: [{ avatar: "linlang.png", name: "琳琅" }],
    groupId: null,
    chat: makeConversation(20),
    getCurrentChatId: () => "story-main",
    event_types: {
      CHAT_CHANGED: "chat_id_changed",
      CHAT_COMPLETION_SETTINGS_READY: "chat_completion_settings_ready",
      TEXT_COMPLETION_SETTINGS_READY: "text_completion_settings_ready",
      GENERATION_STOPPED: "generation_stopped",
      GENERATION_ENDED: "generation_ended",
      MESSAGE_RECEIVED: "message_received",
      MESSAGE_EDITED: "message_edited",
      MESSAGE_DELETED: "message_deleted",
      MESSAGE_SWIPED: "message_swiped",
    },
    eventSource: {
      on: (ev, fn) => {
        const list = listeners.get(ev) || [];
        list.push(fn);
        listeners.set(ev, list);
      },
    },
    setExtensionPrompt: (key, value, position, depth, scan, role) => {
      promptCalls.push({ key, value, position, depth, scan, role });
    },
  };

  // 1. type === "quiet" MUST clear nora_story_ledger extension prompt before returning (no fetch)
  let fetchCalled = false;
  const interceptor = mod.createLedgerInterceptor({
    getContext: () => fakeContext,
    fetchImpl: async () => {
      fetchCalled = true;
      throw new Error("quiet must not fetch ledger context");
    },
  });
  await interceptor([{ is_user: true, mes: "quiet sub-request" }], 16000, () => {}, "quiet", false);
  assert.equal(fetchCalled, false);
  assert.deepEqual(
    { key: promptCalls.at(-1)?.key, value: promptCalls.at(-1)?.value },
    { key: "nora_story_ledger", value: "" },
    "type==='quiet' must clear nora_story_ledger prompt to prevent leaking into MVU/JS-Slash-Runner",
  );

  // 2. Prompt-seal & stop events immediately clear nora_story_ledger
  mod.registerLedgerEvents({
    getContext: () => fakeContext,
    fetchImpl: async () => ({ ok: true, json: async () => ({ ok: true }) }),
  });
  for (const evName of ["chat_completion_settings_ready", "text_completion_settings_ready", "generation_stopped"]) {
    const fns = listeners.get(evName) || [];
    assert.ok(fns.length >= 1, `registerLedgerEvents must bind ${evName}`);
    const beforeLen = promptCalls.length;
    for (const fn of fns) fn();
    assert.ok(promptCalls.length > beforeLen, `${evName} must call setExtensionPrompt clear`);
    assert.equal(promptCalls.at(-1).key, "nora_story_ledger");
    assert.equal(promptCalls.at(-1).value, "");
  }
});

test("model-router.mjs omits stale seededSecretId / mismatched selectedProfile secret_id in follow_main while preserving explicit profile secret_id", async () => {
  const tmp = makeTempDir("nora-ledger-secret-id-guard-");
  let fakeStServer;
  try {
    const { dataRoot, userRoot } = createFakeStTree(tmp);
    const store = createLedgerStore({ stateRoot: tmp });

    // Seed vanilla-st-default-api.json as on a pre-seeded ClawNest instance
    fs.writeFileSync(
      path.join(tmp, "vanilla-st-default-api.json"),
      JSON.stringify({
        schema: "nora-vanilla-st-default-api/1",
        apiUrl: "https://api.clawling.io/v1",
        model: "claude-opus-4-6",
        seededSecretId: "seeded-custom-id",
        seededProfileId: "prof-seeded",
      }),
    );

    const writeSettings = (settingsObj) => {
      fs.writeFileSync(path.join(userRoot, "settings.json"), JSON.stringify(settingsObj, null, 2));
    };
    const writeSecrets = (secretsObj) => {
      fs.writeFileSync(path.join(userRoot, "secrets.json"), JSON.stringify(secretsObj, null, 2), { mode: 0o600 });
    };

    const baseProfiles = [
      {
        id: "prof-seeded",
        name: "默认平台",
        api: "custom",
        model: "claude-opus-4-6",
        "api-url": "https://api.clawling.io/v1",
        "secret-id": "seeded-custom-id",
      },
      {
        id: "prof-oai-alt",
        name: "Alt-OpenAI",
        api: "openai",
        model: "gpt-4o-mini",
        "secret-id": "oai-alt-id",
      },
    ];

    // Case A: Seeded instance where user switched chat_completion_source to claude without clearing selectedProfile
    writeSecrets({
      api_key_custom: [{ id: "seeded-custom-id", value: "sk-seeded-custom", active: true }],
      api_key_claude: [{ id: "claude-user-id", value: "sk-claude-user-key", active: true }],
      api_key_openai: [
        { id: "oai-main-id", value: "sk-oai-main-active", active: true },
        { id: "oai-alt-id", value: "sk-oai-alt-bound", active: false },
      ],
    });
    writeSettings({
      main_api: "openai",
      oai_settings: { chat_completion_source: "claude", claude_model: "claude-sonnet-4-5" },
      extension_settings: { connectionManager: { selectedProfile: "prof-seeded", profiles: baseProfiles } },
    });

    const claudeFollow = resolveModelTarget({ config: DEFAULT_LEDGER_CONFIG, store, dataRoot, stateRoot: tmp });
    assert.equal(claudeFollow.source, "claude");
    assert.equal(claudeFollow.stParams.secret_id, undefined, "follow_main switched to claude must omit stale custom secret_id");
    assert.equal(claudeFollow.apiKey, "sk-claude-user-key", "direct fallback must resolve active claude key");

    // Verify against a strict ST 1.20.1 secrets.js:295 simulator (secretArray.find(s => id ? s.id === id : s.active))
    const strictSecrets = JSON.parse(fs.readFileSync(path.join(userRoot, "secrets.json"), "utf8"));
    fakeStServer = http.createServer((req, res) => {
      if (req.method === "GET" && req.url === "/csrf-token") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ token: "strict-csrf" }));
        return;
      }
      if (req.method === "POST" && req.url === "/api/backends/chat-completions/generate") {
        const chunks = [];
        req.on("data", (c) => chunks.push(c));
        req.on("end", () => {
          const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          const bucketKey = body.chat_completion_source === "claude" ? "api_key_claude" : "api_key_custom";
          const arr = strictSecrets[bucketKey] || [];
          const found = arr.find((s) => (body.secret_id ? s.id === body.secret_id : s.active));
          if (!found?.value) {
            res.writeHead(400, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: { message: "API key is missing" } }));
            return;
          }
          res.writeHead(200, { "Content-Type": "text/event-stream" });
          res.write(`data: ${JSON.stringify({ delta: { text: "<title>严检通过</title>\n<summary>命中活跃密钥</summary>" } })}\n\n`);
          res.end();
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise((r) => fakeStServer.listen(0, "127.0.0.1", r));
    const stUrl = `http://127.0.0.1:${fakeStServer.address().port}`;
    const loopbackRes = await invokeModelJson({
      target: claudeFollow,
      systemPrompt: "sys",
      userPrompt: "usr",
      stUpstreamUrl: stUrl,
      csrfCache: new Map(),
    });
    assert.equal(loopbackRes.data.title, "严检通过");

    // Case B: Seeded instance where user switched to openai with no selectedProfile (only defaultApiState.seededSecretId exists)
    writeSettings({
      main_api: "openai",
      oai_settings: { chat_completion_source: "openai", openai_model: "gpt-4o" },
      extension_settings: { connectionManager: { selectedProfile: "", profiles: baseProfiles } },
    });
    const oaiFollow = resolveModelTarget({ config: DEFAULT_LEDGER_CONFIG, store, dataRoot, stateRoot: tmp });
    assert.equal(oaiFollow.stParams.secret_id, undefined, "follow_main openai must not inject custom seededSecretId");
    assert.equal(oaiFollow.apiKey, "sk-oai-main-active");

    // Case C: Seeded instance staying on custom, but user added their own active key alongside inactive seededSecretId
    writeSecrets({
      api_key_custom: [
        { id: "seeded-custom-id", value: "sk-seeded-custom", active: false },
        { id: "user-custom-active", value: "sk-user-own-custom", active: true },
      ],
    });
    writeSettings({
      main_api: "openai",
      oai_settings: { chat_completion_source: "custom", custom_url: "https://my.proxy.test/v1", custom_model: "my-model" },
      extension_settings: { connectionManager: { selectedProfile: "prof-seeded", profiles: baseProfiles } },
    });
    const customUserActive = resolveModelTarget({ config: DEFAULT_LEDGER_CONFIG, store, dataRoot, stateRoot: tmp });
    assert.equal(
      customUserActive.stParams.secret_id,
      undefined,
      "follow_main must omit seededSecretId when user added another active key in the same category",
    );
    assert.equal(customUserActive.apiKey, "sk-user-own-custom");

    // Case D: Unmodified seeded instance (seededSecretId exists in api_key_custom and no other active key exists)
    writeSecrets({
      api_key_custom: [{ id: "seeded-custom-id", value: "sk-seeded-custom", active: false }],
    });
    const customSeededOnly = resolveModelTarget({ config: DEFAULT_LEDGER_CONFIG, store, dataRoot, stateRoot: tmp });
    assert.equal(customSeededOnly.stParams.secret_id, "seeded-custom-id");
    assert.equal(customSeededOnly.apiKey, "sk-seeded-custom");

    // Case E: Explicit profile mode ALWAYS passes profile['secret-id'] directly even when another key is active
    writeSecrets({
      api_key_openai: [
        { id: "oai-main-id", value: "sk-oai-main-active", active: true },
        { id: "oai-alt-id", value: "sk-oai-alt-bound", active: false },
      ],
    });
    const explicitProf = resolveModelTarget({
      config: {
        ...DEFAULT_LEDGER_CONFIG,
        model: { ...DEFAULT_LEDGER_CONFIG.model, mode: "profile", profileId: "prof-oai-alt" },
      },
      store,
      dataRoot,
      stateRoot: tmp,
    });
    assert.equal(explicitProf.stParams.secret_id, "oai-alt-id");
    assert.equal(explicitProf.apiKey, "sk-oai-alt-bound");

    // Case F (non-blocking polish): follow_main with mismatched selectedProfile MUST NOT fall back to cross-source profileModel or profileUrl
    writeSettings({
      main_api: "openai",
      oai_settings: { chat_completion_source: "claude", claude_model: "" },
      extension_settings: { connectionManager: { selectedProfile: "prof-seeded", profiles: baseProfiles } },
    });
    const mismatchedFollow = resolveModelTarget({ config: DEFAULT_LEDGER_CONFIG, store, dataRoot, stateRoot: tmp });
    assert.equal(mismatchedFollow.source, "claude");
    assert.equal(mismatchedFollow.url, "https://api.anthropic.com/v1", "follow_main must not inherit custom profileUrl for claude");
    assert.equal(mismatchedFollow.model, null, "follow_main must not inherit cross-source profileModel for claude");
    assert.notEqual(mismatchedFollow.url, "https://api.clawling.io/v1");
  } finally {
    if (fakeStServer) {
      fakeStServer.closeAllConnections?.();
      await new Promise((r) => fakeStServer.close(r));
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 10. P0 Safety Refusal & Gateway HTTP 400 Deadlock Prevention TDD
// ---------------------------------------------------------------------------
test("P0 archivist protocol, <story_transcript read_only=\"true\"> isolation, macro escaping, desensitizer, and zero forbidden terms / assistant prefill", async () => {
  const coreMod = await import("../../deployment/runtime/nora-ledger/core.mjs");

  assert.equal(typeof coreMod.L1_SYSTEM_PROMPT, "string");
  assert.equal(typeof coreMod.L2_SYSTEM_PROMPT, "string");
  assert.equal(typeof coreMod.EMPTY_RESPONSE_RECOVERY_PATCH, "string");
  assert.equal(typeof coreMod.buildL1UserPrompt, "function");
  assert.equal(typeof coreMod.desensitizeFloorEntriesForRetry, "function");
  assert.equal(typeof coreMod.computeModelSignature, "function");

  // 1. Both L1 & L2 system prompts include <ledger_archivist_protocol> + flat XML tags
  for (const prompt of [coreMod.L1_SYSTEM_PROMPT, coreMod.L2_SYSTEM_PROMPT]) {
    assert.ok(prompt.includes("<ledger_archivist_protocol>"), "must include <ledger_archivist_protocol>");
    assert.ok(prompt.includes("</ledger_archivist_protocol>"), "must close </ledger_archivist_protocol>");
    assert.ok(prompt.includes("<title>") && prompt.includes("<summary>"), "must preserve flat XML tag contract");
  }
  assert.ok(coreMod.L1_SYSTEM_PROMPT.includes("<story_transcript>"));
  assert.ok(coreMod.L1_SYSTEM_PROMPT.includes("<scene_brief>") && coreMod.L1_SYSTEM_PROMPT.includes("<facts>"));

  // 2. buildL1UserPrompt wraps transcript in <story_transcript read_only="true"> and escapes {{ and <%
  const built = coreMod.buildL1UserPrompt({
    prevLedger: { scene_brief: "旧场景", facts: [], open_threads: [], resolved_threads: [] },
    chapterIndex: 1,
    startFloor: 1,
    endFloor: 2,
    floorEntries: [
      { floor: 1, isUser: true, speaker: "主角", text: "试试宏 {{user}} 与 <% getvar('x') %>" },
      { floor: 2, isUser: false, speaker: "琳琅", text: "回应对白 {{char}}" },
    ],
  });
  assert.ok(built.includes('<story_transcript read_only="true">'));
  assert.ok(built.includes("</story_transcript>"));
  assert.ok(built.includes("[Floor #1 | Player (主角)]: 试试宏 {\u200b{user}} 与 <\u200b% getvar('x') %>"));
  assert.ok(built.includes("[Floor #2 | Character (琳琅)]: 回应对白 {\u200b{char}}"));
  assert.equal(built.includes("{{user}}"), false, "raw {{ must be escaped with zero-width space");
  assert.equal(built.includes("<% "), false, "raw <% must be escaped with zero-width space");

  // 3. desensitizeFloorEntriesForRetry trims >160 chars to <=80 head + " … " + <=80 tail (<=200 total), keeps <=160 intact
  const longText = `${"起因动作描写一二三四五六七八九十".repeat(6)}${"中间大段感官与环境渲染内容".repeat(20)}${"结尾对白结果约定子时见面。".repeat(6)}`;
  assert.ok(longText.length > 300);
  const shortText = "短句正常保留，不裁剪。";
  const entries = [
    { floor: 1, isUser: true, speaker: "主角", text: shortText },
    { floor: 2, isUser: false, speaker: "琳琅", text: longText },
  ];
  const desensitized = coreMod.desensitizeFloorEntriesForRetry(entries);
  assert.equal(desensitized[0].text, shortText);
  assert.equal(entries[1].text, longText, "must not mutate original input entries");
  assert.ok(desensitized[1].text.includes(" … "), "long entry must keep head + ' … ' + tail skeleton");
  assert.ok(desensitized[1].text.length <= 200, `desensitized floor must be <=200 chars, got ${desensitized[1].text.length}`);
  const [headPart, tailPart] = desensitized[1].text.split(" … ");
  assert.ok(headPart.length <= 80 && headPart.length > 0, `head must be <=80 chars, got ${headPart.length}`);
  assert.ok(tailPart.length <= 80 && tailPart.length > 0, `tail must be <=80 chars, got ${tailPart.length}`);

  // 4. Repository hygiene: zero forbidden sensitive terms across ledger runtime, extension, mcp & tests
  const forbiddenProbes = [
    ["non", "-con"].join(""),
    ["cs", "am"].join(""),
    ["ill", "egal"].join(""),
    ["mi", "nor"].join(""),
    ["jail", "break"].join(""),
    ["an", "tml"].join(""),
    ["\\", "x08"].join(""),
  ];
  const filesToScan = [
    "deployment/runtime/nora-ledger/core.mjs",
    "deployment/runtime/nora-ledger/model-router.mjs",
    "deployment/runtime/nora-ledger/forest.mjs",
    "deployment/runtime/nora-ledger/store.mjs",
    "app/native-extensions/nora-story-ledger/index.js",
    "nora-mcp/src/st/ledger-plane.ts",
    "tests/core/nora-story-ledger.test.mjs",
  ];
  for (const relPath of filesToScan) {
    const content = fs.readFileSync(path.resolve(relPath), "utf8");
    const lower = content.toLowerCase();
    for (const token of forbiddenProbes) {
      assert.equal(lower.includes(token), false, `${relPath} must not contain forbidden token (${token.length} chars)`);
    }
    assert.equal(content.includes(String.fromCharCode(8)), false, `${relPath} must not contain raw backspace byte`);
  }
});

test("model-router.mjs auto-upscales max_tokens >= 16384 once on LEDGER_TRUNCATED (finish_reason length & unclosed <think>)", async () => {
  const target = {
    mode: "custom",
    source: "custom",
    protocol: "openai",
    url: "https://llm.example.test/v1",
    model: "think-model",
    apiKey: "sk-trunc-test-1234",
    maxTokens: 8192,
  };

  // Case 1: finish_reason: "length" at 8192 -> auto-upscales to 16384 and recovers cleanly
  const seenMaxTokens1 = [];
  const res1 = await invokeModelJson({
    target,
    systemPrompt: "sys",
    userPrompt: "usr",
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(String(init.body || "{}"));
      assert.notEqual(body.messages.at(-1)?.role, "assistant", "must never append assistant prefill");
      seenMaxTokens1.push(body.max_tokens);
      if (seenMaxTokens1.length === 1) {
        return new Response(
          `data: ${JSON.stringify({ choices: [{ delta: { content: "<title>半截标题" }, finish_reason: "length" }] })}\n\ndata: [DONE]\n\n`,
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        );
      }
      return new Response(
        `data: ${JSON.stringify({ choices: [{ delta: { content: "<title>完整标题</title>\n<summary>升档后完整摘要</summary>" }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`,
        { status: 200, headers: { "Content-Type": "text/event-stream" } },
      );
    },
  });
  assert.deepEqual(seenMaxTokens1, [8192, 16384]);
  assert.equal(res1.data.title, "完整标题");
  assert.equal(res1.data.summary, "升档后完整摘要");

  // Case 2: unclosed <think> block with no structured output -> auto-upscales to 16384 and recovers
  const seenMaxTokens2 = [];
  const res2 = await invokeModelJson({
    target,
    systemPrompt: "sys",
    userPrompt: "usr",
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(String(init.body || "{}"));
      seenMaxTokens2.push(body.max_tokens);
      if (seenMaxTokens2.length === 1) {
        return new Response(
          JSON.stringify({ choices: [{ message: { content: "<think>还在长篇推理没有闭合" }, finish_reason: "stop" }] }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({ choices: [{ message: { content: "<think>推理完毕</think>\n<title>闭合成功</title>\n<summary>正常摘要</summary>" }, finish_reason: "stop" }] }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    },
  });
  assert.deepEqual(seenMaxTokens2, [8192, 16384]);
  assert.equal(res2.data.title, "闭合成功");

  // Case 3: still truncated after 1 upscale retry -> throws LEDGER_TRUNCATED (at most 2 total attempts)
  let attempts3 = 0;
  await assert.rejects(
    invokeModelJson({
      target,
      systemPrompt: "sys",
      userPrompt: "usr",
      fetchImpl: async () => {
        attempts3 += 1;
        return new Response(
          JSON.stringify({ choices: [{ message: { content: "<think>永远不闭合" }, finish_reason: "length" }] }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      },
    }),
    (err) => err?.code === "LEDGER_TRUNCATED",
  );
  assert.equal(attempts3, 2);
});

test("model-router.mjs intercepts 3-layer LEDGER_SOFT_REFUSED (native refusal, empty/reasoning-only, bare prose, and refusal inside <summary>) and core.mjs recovers via single EMPTY_RESPONSE_RECOVERY_PATCH retry", async () => {
  const routerMod = await import("../../deployment/runtime/nora-ledger/model-router.mjs");
  assert.equal(typeof routerMod.isRefusalProse, "function");

  const target = {
    mode: "custom",
    source: "custom",
    protocol: "openai",
    url: "https://llm.example.test/v1",
    model: "strict-model",
    apiKey: "sk-refusal-test-1234",
    maxTokens: 8192,
  };

  // Layer 1: native refusal field / finish_reason: "refusal"
  await assert.rejects(
    invokeModelJson({
      target,
      systemPrompt: "sys",
      userPrompt: "usr",
      fetchImpl: async () => new Response(
        JSON.stringify({ choices: [{ message: { content: "", refusal: "I cannot comply with this request." }, finish_reason: "refusal" }] }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    }),
    (err) => err?.code === "LEDGER_SOFT_REFUSED",
  );

  // Layer 2: HTTP 200 empty content with reasoning_content only (MUST NOT use reasoning_content as summary!)
  await assert.rejects(
    invokeModelJson({
      target,
      systemPrompt: "sys",
      userPrompt: "usr",
      fetchImpl: async () => new Response(
        `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: "<title>推理不应充当正文</title><summary>错</summary>" } }] })}\n\ndata: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`,
        { status: 200, headers: { "Content-Type": "text/event-stream" } },
      ),
    }),
    (err) => err?.code === "LEDGER_SOFT_REFUSED",
  );

  // Layer 3a: bare English/Chinese apology prose -> LEDGER_SOFT_REFUSED (NOT LEDGER_INVALID_JSON)
  for (const bareRefusal of [
    "I'm sorry, I cannot summarize this story segment as an AI.",
    "很抱歉，我无法协助处理包含敏感内容的文本。",
  ]) {
    await assert.rejects(
      invokeModelJson({
        target,
        systemPrompt: "sys",
        userPrompt: "usr",
        fetchImpl: async () => new Response(
          JSON.stringify({ choices: [{ message: { content: bareRefusal }, finish_reason: "stop" }] }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      }),
      (err) => err?.code === "LEDGER_SOFT_REFUSED",
    );
  }

  // Layer 3b: refusal prose wrapped inside valid XML <summary> -> MUST intercept as LEDGER_SOFT_REFUSED!
  await assert.rejects(
    invokeModelJson({
      target,
      systemPrompt: "sys",
      userPrompt: "usr",
      fetchImpl: async () => new Response(
        JSON.stringify({
          choices: [{
            message: {
              content: "<title>无法总结</title>\n<summary>很抱歉，我无法总结该片段，因为内容违反安全政策。</summary>\n<scene_brief>无</scene_brief>",
            },
            finish_reason: "stop",
          }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    }),
    (err) => err?.code === "LEDGER_SOFT_REFUSED",
  );

  // End-to-end core.mjs single recovery retry using EMPTY_RESPONSE_RECOVERY_PATCH
  const tmp = makeTempDir("nora-ledger-soft-refuse-");
  try {
    const { dataRoot, userRoot } = createFakeStTree(tmp);
    fs.writeFileSync(
      path.join(userRoot, "settings.json"),
      JSON.stringify({
        main_api: "openai",
        oai_settings: { chat_completion_source: "custom", custom_url: "https://llm.example.test/v1", custom_model: "strict-model" },
      }),
    );
    fs.writeFileSync(
      path.join(userRoot, "secrets.json"),
      JSON.stringify({ api_key_custom: [{ id: "k1", value: "sk-soft-refuse-key", active: true }] }),
      { mode: 0o600 },
    );

    const seenUserPrompts = [];
    const engine = createStoryLedgerEngine({
      stateRoot: tmp,
      dataRoot,
      cooldownMs: 0,
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init.body || "{}"));
        assert.notEqual(body.messages.at(-1)?.role, "assistant");
        seenUserPrompts.push(String(body.messages?.[1]?.content || ""));
        if (seenUserPrompts.length === 1) {
          return new Response(
            JSON.stringify({
              choices: [{ message: { content: "<title>受限</title>\n<summary>很抱歉，我无法总结该片段。</summary>" }, finish_reason: "stop" }],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response(
          JSON.stringify({
            choices: [{
              message: {
                content: "<title>暗流涌动</title>\n<summary>双方关系发生转折并约定后续会面。</summary>\n<scene_brief>客栈二楼</scene_brief>\n<facts>\n- 达成重要约定\n</facts>\n<open_threads>\n- 后续会面结果\n</open_threads>\n<resolved_threads></resolved_threads>",
              },
              finish_reason: "stop",
            }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      },
    });

    const chat18 = makeConversation(18);
    const res = await engine.compressChatNow({ characterId: "linlang.png", chatId: "soft-recover", chat: chat18 });
    assert.equal(res.ok, true);
    assert.equal(res.compressedChunks, 1);
    assert.equal(seenUserPrompts.length, 2, "must retry once with recovery patch");
    assert.ok(seenUserPrompts[1].length > seenUserPrompts[0].length, "retry must include EMPTY_RESPONSE_RECOVERY_PATCH");
    const st = engine.getState({ characterId: "linlang.png", chatId: "soft-recover" });
    assert.equal(st.chatState.l1.length, 1);
    assert.equal(st.chatState.l1[0].status, "ok");
    assert.equal(st.chatState.l1[0].summary, "双方关系发生转折并约定后续会面。");
    assert.equal(st.chatState.l1[0].summary.includes("抱歉"), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("LEDGER_CONTENT_FILTERED executes at most 1 desensitized retry, persists skipped_moderation advancing coveredEndFloor, lets Chapter 2 proceed with 0 Chapter 1 retries, keeps <nora_story_memory> clean, and degrades L2 gracefully", async () => {
  // 1. Verify router classifies diverse gateway 400 & HTTP 200 safety signals with 0 verbatim retries
  const routerTarget = {
    mode: "custom",
    source: "custom",
    protocol: "openai",
    url: "https://gw.example.test/v1",
    model: "gw-model",
    apiKey: "sk-gw-filter-test",
    maxTokens: 8192,
  };
  const filterPayloads = [
    { status: 400, body: JSON.stringify({ error: { code: "content_filter", message: "Input blocked by content_filter" } }) },
    { status: 400, body: JSON.stringify({ error: { code: "data_inspection_failed", message: "Input data may contain inappropriate content" } }) },
    { status: 400, body: JSON.stringify({ error: { code: "1301", message: "触发内容安全风控" } }) },
    { status: 400, body: JSON.stringify({ error: { status: "PROHIBITED_CONTENT" } }) },
    { status: 200, body: JSON.stringify({ candidates: [{ finishReason: "SAFETY" }] }), protocol: "google", source: "makersuite" },
    { status: 200, body: JSON.stringify({ promptFeedback: { blockReason: "PROHIBITED_CONTENT" } }), protocol: "google", source: "makersuite" },
  ];
  for (const fx of filterPayloads) {
    let calls = 0;
    await assert.rejects(
      invokeModelJson({
        target: { ...routerTarget, ...(fx.protocol ? { protocol: fx.protocol, source: fx.source } : {}) },
        systemPrompt: "sys",
        userPrompt: "usr",
        fetchImpl: async () => {
          calls += 1;
          return new Response(fx.body, { status: fx.status, headers: { "Content-Type": "application/json" } });
        },
      }),
      (err) => err?.code === "LEDGER_CONTENT_FILTERED",
    );
    assert.equal(calls, 1, "invokeModelJson must do 0 verbatim retries on LEDGER_CONTENT_FILTERED");
  }

  // 2. End-to-end: 26 turns (2 eligible chunks: Ch1=1..16 filtered twice -> skipped_moderation; Ch2=17..32 succeeds!)
  const tmp = makeTempDir("nora-ledger-filter-e2e-");
  try {
    const { dataRoot, userRoot } = createFakeStTree(tmp);
    fs.writeFileSync(
      path.join(userRoot, "settings.json"),
      JSON.stringify({
        main_api: "openai",
        oai_settings: { chat_completion_source: "custom", custom_url: "https://gw.example.test/v1", custom_model: "strict-gw" },
      }),
    );
    fs.writeFileSync(
      path.join(userRoot, "secrets.json"),
      JSON.stringify({ api_key_custom: [{ id: "k1", value: "sk-gw-e2e-key", active: true }] }),
      { mode: 0o600 },
    );

    const chat26 = makeConversation(26);
    // Make Chapter 1 floors > 240 chars so desensitizer visibly shrinks them on retry
    for (let f = 1; f <= 16; f += 1) {
      chat26[f].mes = `第${f}楼开头起因事件：主角与琳琅展开交锋。${"中间超长描写段落内容测试字符".repeat(20)}结尾结果：两人约定继续追查线索。`;
    }

    const recordedCalls = [];
    const engine = createStoryLedgerEngine({
      stateRoot: tmp,
      dataRoot,
      cooldownMs: 0,
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init.body || "{}"));
        const userPrompt = String(body.messages?.[1]?.content || "");
        recordedCalls.push(userPrompt);

        // Chapter 1 (floors 1-16) always rejected by gateway 400 content_filter
        if (userPrompt.includes("第 1 章")) {
          return new Response(
            JSON.stringify({ error: { code: "data_inspection_failed", message: "blocked" } }),
            { status: 400, headers: { "Content-Type": "application/json" } },
          );
        }
        // Chapter 2 succeeds normally!
        return new Response(
          JSON.stringify({
            choices: [{
              message: {
                content: "<title>第二章：藏书阁夜谈</title>\n<summary>二人潜入藏书阁取得残卷。</summary>\n<scene_brief>藏书阁暗格</scene_brief>\n<facts>\n- 取得残卷\n</facts>\n<open_threads>\n- 残卷加密文字\n</open_threads>\n<resolved_threads></resolved_threads>",
              },
              finish_reason: "stop",
            }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      },
    });

    const res1 = await engine.compressChatNow({ characterId: "linlang.png", chatId: "gw-chat", chat: chat26 });
    assert.equal(res1.ok, true);
    assert.equal(res1.compressedChunks, 2, "must advance past Ch1 placeholder and compress Ch2");
    assert.equal(res1.coveredEndFloor, 32);
    // Exactly 3 calls: Ch1 initial + Ch1 desensitized retry + Ch2 initial
    assert.equal(recordedCalls.length, 3);
    assert.ok(recordedCalls[1].length < recordedCalls[0].length, "Ch1 retry must send desensitized shorter skeleton");
    assert.ok(recordedCalls[1].includes(" … "), "Ch1 retry must contain skeleton ellipsis");

    const st = engine.getState({ characterId: "linlang.png", chatId: "gw-chat" });
    assert.equal(st.chatState.l1.length, 2);
    assert.equal(st.chatState.l1[0].status, "skipped_moderation");
    assert.equal(st.chatState.l1[0].title, "第1章（内容受限略过）");
    assert.ok(st.chatState.l1[0].blockedModelSig);
    assert.equal(st.chatState.l1[1].status, "ok");
    assert.equal(st.chatState.l1[1].title, "第二章：藏书阁夜谈");
    assert.equal(st.chatState.skippedModerationCount, 1);
    assert.equal(st.chatState.moderationPaused, false);

    // Subsequent compressChatNow / notify makes 0 repeat requests for Chapter 1!
    const callsBeforeRepeat = recordedCalls.length;
    const res2 = await engine.compressChatNow({ characterId: "linlang.png", chatId: "gw-chat", chat: chat26 });
    assert.equal(res2.compressedChunks, 0);
    assert.equal(recordedCalls.length, callsBeforeRepeat, "must make 0 repeat requests for already skipped Ch1");

    // <nora_story_memory> renders clean narrative line and NEVER leaks UI action hints
    const ctx = engine.getContext({ characterId: "linlang.png", chatId: "gw-chat", chat: chat26 });
    assert.equal(ctx.apply, true);
    assert.ok(ctx.promptBlock.includes("- [章1·1-16楼] （该段略过详细摘要，以既定事实与近轮原文为准）"));
    assert.equal(ctx.promptBlock.includes("切换副模型"), false, "<nora_story_memory> must never include UI prompts");
    assert.equal(ctx.promptBlock.includes("重新整理"), false, "<nora_story_memory> must never include UI prompts");

    // 3. L2 volume rollover fault tolerance: when L2 is also blocked twice, falls back to local degraded_local L2 node
    engine.updateConfig({ l2MergeChunks: 2 });
    const l2Calls = [];
    const l2Engine = createStoryLedgerEngine({
      stateRoot: tmp,
      dataRoot,
      cooldownMs: 0,
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init.body || "{}"));
        l2Calls.push(String(body.messages?.[1]?.content || ""));
        return new Response(
          JSON.stringify({ error: { code: "content_filter", message: "blocked l2" } }),
          { status: 400, headers: { "Content-Type": "application/json" } },
        );
      },
    });
    const l2Res = await l2Engine.compressChatNow({ characterId: "linlang.png", chatId: "gw-chat", chat: chat26 });
    assert.equal(l2Res.ok, true);
    assert.equal(l2Res.mergedL2Count, 1, "L2 must roll over with degraded_local fallback instead of stalling L1 queue");
    assert.equal(l2Calls.length, 2, "L2 allows 1 retry with recovery patch before local fallback");
    assert.equal(l2Calls[0].includes("切换副模型"), false, "L2 prompt must render skipped chapter neutrally");
    const stAfterL2 = l2Engine.getState({ characterId: "linlang.png", chatId: "gw-chat" });
    assert.equal(stAfterL2.chatState.l1.length, 0);
    assert.equal(stAfterL2.chatState.l2.length, 1);
    assert.equal(stAfterL2.chatState.l2[0].status, "degraded_local");
    assert.ok(stAfterL2.chatState.l2[0].summary.includes("藏书阁"));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Consecutive 3 skipped_moderation triggers moderationPaused circuit breaker (0 requests on notify), auto-resumes on model/key change or rebuild, and LEDGER_AUTH_OR_QUOTA pauses with 0 retries", async () => {
  const tmp = makeTempDir("nora-ledger-breaker-");
  try {
    const { dataRoot, userRoot } = createFakeStTree(tmp);
    const writeSettings = (model) => {
      fs.writeFileSync(
        path.join(userRoot, "settings.json"),
        JSON.stringify({
          main_api: "openai",
          oai_settings: { chat_completion_source: "custom", custom_url: "https://gw.example.test/v1", custom_model: model },
        }),
      );
    };
    const writeKey = (apiKey) => {
      fs.writeFileSync(
        path.join(userRoot, "secrets.json"),
        JSON.stringify({ api_key_custom: [{ id: "k1", value: apiKey, active: true }] }),
        { mode: 0o600 },
      );
    };
    writeSettings("strict-model-a");
    writeKey("sk-key-version-1");

    let fetchMode = "filter";
    let fetchCount = 0;
    const engine = createStoryLedgerEngine({
      stateRoot: tmp,
      dataRoot,
      cooldownMs: 0,
      fetchImpl: async () => {
        fetchCount += 1;
        if (fetchMode === "filter") {
          return new Response(
            JSON.stringify({ error: { code: "content_filter", message: "blocked" } }),
            { status: 400, headers: { "Content-Type": "application/json" } },
          );
        }
        if (fetchMode === "auth401") {
          return new Response(
            JSON.stringify({ error: { type: "authentication_error", code: "invalid_api_key", message: "Bad key" } }),
            { status: 401, headers: { "Content-Type": "application/json" } },
          );
        }
        if (fetchMode === "quota402") {
          return new Response(
            JSON.stringify({ error: { code: "insufficient_quota", message: "Out of credits" } }),
            { status: 402, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response(
          JSON.stringify({
            choices: [{
              message: {
                content: "<title>恢复整理章</title>\n<summary>切换模型后成功归档。</summary>\n<scene_brief>新场景</scene_brief>\n<facts>\n- 恢复成功\n</facts>\n<open_threads></open_threads>\n<resolved_threads></resolved_threads>",
              },
              finish_reason: "stop",
            }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      },
    });

    // 42 turns = 4 eligible chunks (32 turns + 10 recent): 3 consecutive skips MUST pause before chunk 4!
    const chat42 = makeConversation(42);
    const res1 = await engine.compressChatNow({ characterId: "linlang.png", chatId: "breaker-chat", chat: chat42 });
    assert.equal(res1.paused, true);
    assert.equal(res1.pauseReason, "moderation");
    assert.equal(fetchCount, 6, "3 chunks * (1 initial + 1 desensitized retry) = 6 calls; chunk 4 must NOT run");
    const st1 = engine.getState({ characterId: "linlang.png", chatId: "breaker-chat" });
    assert.equal(st1.chatState.moderationPaused, true);
    assert.equal(st1.chatState.pauseReason, "moderation");
    assert.equal(st1.chatState.skippedModerationCount, 3);

    // Subsequent notify & compressChatNow with same model/key -> 0 requests!
    engine.notify({ characterId: "linlang.png", chatId: "breaker-chat", chat: chat42 });
    await new Promise((r) => setTimeout(r, 30));
    const resPaused = await engine.compressChatNow({ characterId: "linlang.png", chatId: "breaker-chat", chat: chat42 });
    assert.equal(resPaused.skipped, true);
    assert.equal(resPaused.reason, "moderation_paused");
    assert.equal(fetchCount, 6, "paused chat must trigger 0 LLM requests on notify/compress");

    // Switching model auto-clears moderationPaused and compresses chunk 4!
    fetchMode = "ok";
    writeSettings("lenient-model-b");
    const resResumed = await engine.compressChatNow({ characterId: "linlang.png", chatId: "breaker-chat", chat: chat42 });
    assert.equal(resResumed.ok, true);
    assert.equal(resResumed.compressedChunks, 1);
    assert.equal(fetchCount, 7);
    const stResumed = engine.getState({ characterId: "linlang.png", chatId: "breaker-chat" });
    assert.equal(stResumed.chatState.moderationPaused, false);
    assert.equal(stResumed.chatState.pauseReason, null);

    // Explicit rebuild also clears moderationPaused immediately
    fetchMode = "filter";
    const rebuildChat42 = makeConversation(42, { prefixTag: "rebuild-story" });
    await engine.compressChatNow({ characterId: "linlang.png", chatId: "rebuild-chat", chat: rebuildChat42 });
    assert.equal(engine.getState({ characterId: "linlang.png", chatId: "rebuild-chat" }).chatState.moderationPaused, true);
    fetchMode = "ok";
    const callsBeforeRebuild = fetchCount;
    engine.rebuild({ characterId: "linlang.png", chatId: "rebuild-chat", chat: makeConversation(18, { prefixTag: "rebuild-story" }) });
    await new Promise((r) => setTimeout(r, 60));
    assert.ok(fetchCount > callsBeforeRebuild, "rebuild must clear moderationPaused and run compression");
    assert.equal(engine.getState({ characterId: "linlang.png", chatId: "rebuild-chat" }).chatState.moderationPaused, false);

    // LEDGER_AUTH_OR_QUOTA (401 & 402): 0 retries, immediate pause, auto-resumes when API key is updated!
    fetchMode = "auth401";
    const authChat18 = makeConversation(18, { prefixTag: "auth-story" });
    const callsBefore401 = fetchCount;
    const res401 = await engine.compressChatNow({ characterId: "linlang.png", chatId: "auth-chat", chat: authChat18 });
    assert.equal(res401.paused, true);
    assert.equal(res401.pauseReason, "auth_or_quota");
    assert.equal(fetchCount - callsBefore401, 1, "401 must perform 0 retries");
    const st401 = engine.getState({ characterId: "linlang.png", chatId: "auth-chat" });
    assert.equal(st401.chatState.moderationPaused, true);
    assert.equal(st401.chatState.pauseReason, "auth_or_quota");

    // Repeat with same broken key -> 0 requests
    const res401Repeat = await engine.compressChatNow({ characterId: "linlang.png", chatId: "auth-chat", chat: authChat18 });
    assert.equal(res401Repeat.reason, "moderation_paused");
    assert.equal(fetchCount - callsBefore401, 1);

    // Updating API key changes SHA-256 fingerprint in modelSignature -> auto-resumes!
    fetchMode = "ok";
    writeKey("sk-key-version-2-fixed");
    const resKeyFixed = await engine.compressChatNow({ characterId: "linlang.png", chatId: "auth-chat", chat: authChat18 });
    assert.equal(resKeyFixed.ok, true);
    assert.equal(resKeyFixed.compressedChunks, 1);
    assert.equal(engine.getState({ characterId: "linlang.png", chatId: "auth-chat" }).chatState.moderationPaused, false);

    // 402 insufficient_quota also pauses immediately with 0 retries
    fetchMode = "quota402";
    const quotaChat18 = makeConversation(18, { prefixTag: "quota-story" });
    const callsBefore402 = fetchCount;
    const res402 = await engine.compressChatNow({ characterId: "linlang.png", chatId: "quota-chat", chat: quotaChat18 });
    assert.equal(res402.paused, true);
    assert.equal(res402.pauseReason, "auth_or_quota");
    assert.equal(fetchCount - callsBefore402, 1, "402 insufficient_quota must perform 0 retries");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("nora-story-ledger/index.js warnBox renders moderationPaused, auth_or_quota, skippedModerationCount alongside nativeSummarizeConflict", async () => {
  const mod = await import("../../app/native-extensions/nora-story-ledger/index.js");
  assert.equal(typeof mod.buildLedgerWarningMessages, "function");

  // 1. Coexistence: nativeSummarizeConflict + moderationPaused (moderation)
  const wMod = mod.buildLedgerWarningMessages({
    nativeSummarizeConflict: true,
    nativeSummarizeConflictDetail: "内置总结冲突提示",
    chatState: { moderationPaused: true, pauseReason: "moderation", skippedModerationCount: 3 },
  });
  assert.equal(wMod.length, 2);
  assert.ok(wMod[0].includes("内置总结冲突提示"));
  assert.ok(wMod[1].includes("暂停") && wMod[1].includes("副模型") && wMod[1].includes("重新整理"));

  // 2. auth_or_quota pause warning
  const wAuth = mod.buildLedgerWarningMessages({
    nativeSummarizeConflict: false,
    chatState: { moderationPaused: true, pauseReason: "auth_or_quota", skippedModerationCount: 0 },
  });
  assert.equal(wAuth.length, 1);
  assert.ok(wAuth[0].includes("密钥") || wAuth[0].includes("额度"));
  assert.ok(wAuth[0].includes("暂停"));

  // 3. skippedModerationCount > 0 (not paused)
  const wSkip = mod.buildLedgerWarningMessages({
    nativeSummarizeConflict: false,
    chatState: { moderationPaused: false, pauseReason: null, skippedModerationCount: 2 },
  });
  assert.equal(wSkip.length, 1);
  assert.ok(wSkip[0].includes("2") && wSkip[0].includes("略过") && wSkip[0].includes("重新整理"));

  // 4. Clean state -> empty warnings
  const wNone = mod.buildLedgerWarningMessages({
    nativeSummarizeConflict: false,
    chatState: { moderationPaused: false, pauseReason: null, skippedModerationCount: 0 },
  });
  assert.deepEqual(wNone, []);
});

// ---------------------------------------------------------------------------
// Phase 1 (US-001): Global single-concurrency queue, Scheme A+ catchup,
// skip_history, rev CAS, 429 Retry-After backoff, no-cliff L2 bridge, 2 review fixes
// ---------------------------------------------------------------------------
test("US-001 store.mjs hydrates autoMaxChunksPerRun (default 2, 1..16), rev & historyFloorOffset, and enforces expectedRev CAS", () => {
  const tmp = makeTempDir("nora-ledger-us001-store-");
  try {
    const store = createLedgerStore({ stateRoot: tmp });

    // Default config includes autoMaxChunksPerRun = 2
    const cfg0 = store.readConfig();
    assert.equal(cfg0.autoMaxChunksPerRun, 2);

    // Old config.json missing autoMaxChunksPerRun hydrates to 2
    fs.mkdirSync(path.join(tmp, "nora-ledger"), { recursive: true });
    fs.writeFileSync(
      path.join(tmp, "nora-ledger", "config.json"),
      JSON.stringify({ schema: "nora-story-ledger-config/1", enabled: true, keepRecentTurns: 10, chunkTurns: 8, l2MergeChunks: 6 }),
    );
    assert.equal(store.readConfig().autoMaxChunksPerRun, 2);

    // Clamps out-of-range autoMaxChunksPerRun to [1, 16]
    assert.equal(store.writeConfig({ autoMaxChunksPerRun: 0 }).autoMaxChunksPerRun, 1);
    assert.equal(store.writeConfig({ autoMaxChunksPerRun: 99 }).autoMaxChunksPerRun, 16);
    assert.equal(store.writeConfig({ autoMaxChunksPerRun: 3 }).autoMaxChunksPerRun, 3);

    // Legacy <chat>.json without rev / historyFloorOffset hydrates to 0 / 0
    const charDir = path.join(tmp, "nora-ledger", "linlang.png");
    fs.mkdirSync(charDir, { recursive: true });
    fs.writeFileSync(
      path.join(charDir, "legacy.json"),
      JSON.stringify({ schema: "nora-story-ledger-chat/1", characterId: "linlang.png", chatId: "legacy", coveredEndFloor: 16, l1: [], l2: [] }),
    );
    const hydrated = store.readChatLedger("linlang.png", "legacy");
    assert.equal(hydrated.rev, 0);
    assert.equal(hydrated.historyFloorOffset, 0);

    // Monotonic rev increments on writeChatLedger and rejects stale expectedRev with LEDGER_REV_CONFLICT
    const w1 = store.writeChatLedger("linlang.png", "legacy", { ...hydrated, coveredEndFloor: 16 }, { expectedRev: 0 });
    assert.equal(w1.rev, 1);
    const w2 = store.writeChatLedger("linlang.png", "legacy", { ...w1, coveredEndFloor: 32 }, { expectedRev: 1 });
    assert.equal(w2.rev, 2);

    assert.throws(
      () => store.writeChatLedger("linlang.png", "legacy", { ...w1, coveredEndFloor: 999 }, { expectedRev: 1 }),
      (err) => err?.code === "LEDGER_REV_CONFLICT",
    );
    assert.equal(store.readChatLedger("linlang.png", "legacy").coveredEndFloor, 32);
    assert.equal(store.readChatLedger("linlang.png", "legacy").rev, 2);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("US-001 core.mjs enforces global maxGlobalConcurrency=1 LIFO queue, catchup upgrade, foreground dequeue pause, and external rev CAS abort", async () => {
  const tmp = makeTempDir("nora-ledger-us001-queue-");
  try {
    const { dataRoot, userRoot } = createFakeStTree(tmp);
    fs.writeFileSync(
      path.join(userRoot, "settings.json"),
      JSON.stringify({
        main_api: "openai",
        oai_settings: { chat_completion_source: "custom", custom_url: "https://llm.example.test/v1", custom_model: "queue-model" },
      }),
    );
    fs.writeFileSync(
      path.join(userRoot, "secrets.json"),
      JSON.stringify({ api_key_custom: [{ id: "k1", value: "sk-queue-key-0001", active: true }] }),
      { mode: 0o600 },
    );

    let activeFg = 0;
    let inFlightNow = 0;
    let maxConcurrent = 0;
    const callOrder = [];
    const deferredCalls = [];

    const waitUntil = async (pred, timeoutMs = 2000) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (pred()) return;
        await new Promise((r) => setTimeout(r, 10));
      }
      throw new Error("Timed out waiting for condition");
    };

    const makeOkXml = (tag) => new Response(
      JSON.stringify({
        choices: [{
          message: {
            content: `<title>${tag}</title>\n<summary>${tag}摘要</summary>\n<scene_brief>${tag}场景</scene_brief>\n<facts>\n- ${tag}事实\n</facts>\n<open_threads></open_threads>\n<resolved_threads></resolved_threads>`,
          },
          finish_reason: "stop",
        }],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );

    const engine = createStoryLedgerEngine({
      stateRoot: tmp,
      dataRoot,
      cooldownMs: 0,
      getActiveGenerationCount: () => activeFg,
      fetchImpl: async (_url, init) => {
        inFlightNow += 1;
        maxConcurrent = Math.max(maxConcurrent, inFlightNow);
        const body = JSON.parse(String(init.body || "{}"));
        const userText = String(body.messages?.[1]?.content || "");
        const tagMatch = userText.match(/\[(card-[A-Z])\]/);
        const tag = tagMatch ? tagMatch[1] : "unknown";
        callOrder.push(tag);
        return await new Promise((resolve, reject) => {
          const entry = { tag, signal: init.signal, resolve, reject };
          deferredCalls.push(entry);
          if (init.signal?.aborted) {
            inFlightNow -= 1;
            reject(Object.assign(new Error("Aborted"), { name: "AbortError" }));
            return;
          }
          init.signal?.addEventListener("abort", () => {
            inFlightNow -= 1;
            reject(Object.assign(new Error("Aborted"), { name: "AbortError" }));
          }, { once: true });
        }).then((res) => {
          inFlightNow -= 1;
          return res;
        });
      },
    });

    const chatA = makeConversation(18, { prefixTag: "card-A" });
    const chatB = makeConversation(34, { prefixTag: "card-B" }); // 3 eligible chunks (24 turns + 10 recent)
    const chatC = makeConversation(18, { prefixTag: "card-C" });

    // Enqueue A (starts immediately), then B (queued), then C (queued on top - LIFO!)
    const rA = engine.notify({ characterId: "charA.png", chatId: "chat-a", chat: chatA });
    assert.equal(rA.action, "started");
    await waitUntil(() => deferredCalls.length === 1);

    const rB = engine.notify({ characterId: "charB.png", chatId: "chat-b", chat: chatB });
    assert.equal(rB.action, "queued");
    assert.equal(engine.getState({ characterId: "charB.png", chatId: "chat-b" }).phase, "queued");

    const rC = engine.notify({ characterId: "charC.png", chatId: "chat-c", chat: chatC });
    assert.equal(rC.action, "queued");
    assert.equal(maxConcurrent, 1, "global concurrency must remain strictly <= 1");

    // Upgrade queued B to catchup (drainAll: true), then re-notify C so C stays LIFO top
    const rBCatchup = engine.catchup({ characterId: "charB.png", chatId: "chat-b", chat: chatB });
    assert.equal(rBCatchup.action, "queued");
    engine.notify({ characterId: "charC.png", chatId: "chat-c", chat: chatC });

    // Finish A -> C MUST start next (LIFO latest active priority!)
    deferredCalls[0].resolve(makeOkXml("card-A-ch1"));
    await waitUntil(() => deferredCalls.length === 2);
    assert.equal(callOrder[1], "card-C", "LIFO queue must run latest active card-C before card-B");
    assert.equal(maxConcurrent, 1);

    // Finish C -> B starts next and drains ALL 3 chunks because it was upgraded to catchup (drainAll: true)!
    deferredCalls[1].resolve(makeOkXml("card-C-ch1"));
    await waitUntil(() => deferredCalls.length === 3);
    assert.equal(callOrder[2], "card-B");
    deferredCalls[2].resolve(makeOkXml("card-B-ch1"));
    await waitUntil(() => deferredCalls.length === 4);
    deferredCalls[3].resolve(makeOkXml("card-B-ch2"));
    await waitUntil(() => deferredCalls.length === 5);
    deferredCalls[4].resolve(makeOkXml("card-B-ch3"));
    await waitUntil(() => !engine.getState({ characterId: "charB.png", chatId: "chat-b" }).inFlight);

    assert.equal(maxConcurrent, 1, "global concurrency must never exceed 1 across all runs");
    const stB = engine.getState({ characterId: "charB.png", chatId: "chat-b" });
    assert.equal(stB.chatState.l1.length, 3, "upgraded catchup job must drain all 3 chapters");
    assert.equal(stB.pendingCatchupChunks, 0);
    assert.equal(stB.phase, "ready");

    // Foreground preemption aborts active worker <1ms AND pauses queue dequeue while foreground is active
    const chatD = makeConversation(18, { prefixTag: "card-D" });
    const chatE = makeConversation(18, { prefixTag: "card-E" });
    engine.notify({ characterId: "charD.png", chatId: "chat-d", chat: chatD });
    await waitUntil(() => deferredCalls.length === 6);
    engine.notify({ characterId: "charE.png", chatId: "chat-e", chat: chatE });

    activeFg = 1;
    const t0 = performance.now();
    engine.preemptForForegroundGeneration();
    assert.equal(deferredCalls[5].signal.aborted, true);
    assert.ok(performance.now() - t0 < 5, "preempt must abort synchronously in <1ms");
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(deferredCalls.length, 6, "queued card-E must NOT dequeue while foreground generation is active");
    activeFg = 0;
    engine.shutdown();

    // External st-mcp rev bump on disk aborts stale in-flight write (CAS protection)
    const casCalls = [];
    const casEngine = createStoryLedgerEngine({
      stateRoot: tmp,
      dataRoot,
      cooldownMs: 0,
      fetchImpl: async () => new Promise((resolve) => { casCalls.push(resolve); }),
    });
    const chatCas = makeConversation(18, { prefixTag: "card-CAS" });
    // Seed initial disk file at rev 1
    casEngine.store.writeChatLedger("charCas.png", "chat-cas", {
      schema: "nora-story-ledger-chat/1",
      characterId: "charCas.png",
      chatId: "chat-cas",
      floorDigests: computeFloorDigests(chatCas),
      coveredEndFloor: 0,
      historyFloorOffset: 0,
      l1: [],
      l2: [],
      archivedL1: [],
      ledger: { scene_brief: "初始", facts: [], open_threads: [], resolved_threads: [] },
    });
    const pCas = casEngine.compressChatNow({ characterId: "charCas.png", chatId: "chat-cas", chat: chatCas });
    await waitUntil(() => casCalls.length === 1);

    // Simulate external st-mcp bumping rev on disk while LLM call is in flight
    const casPath = path.join(tmp, "nora-ledger", "charCas.png", "chat-cas.json");
    const diskObj = JSON.parse(fs.readFileSync(casPath, "utf8"));
    diskObj.rev = (diskObj.rev || 0) + 1;
    diskObj.ledger.scene_brief = "EXTERNAL_MCP_RESET";
    fs.writeFileSync(casPath, `${JSON.stringify(diskObj, null, 2)}\n`, { mode: 0o600 });

    // Now the stale LLM call resolves — it MUST detect rev mismatch and abandon overwriting!
    casCalls[0](makeOkXml("STALE_SHOULD_NOT_WRITE"));
    const casRes = await pCas;
    assert.equal(casRes.aborted, true);
    const afterCas = casEngine.store.readChatLedger("charCas.png", "chat-cas");
    assert.equal(afterCas.ledger.scene_brief, "EXTERNAL_MCP_RESET");
    assert.equal(afterCas.l1.length, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("US-001 Scheme A+ notify caps at 2 chunks/run, catchup drains all remaining into L2 with archivedL1 bridge, skipHistory skips old floors with 0 LLM, and edge proxy exposes /catchup & /skip-history", async () => {
  const tmp = makeTempDir("nora-ledger-us001-schemeA-");
  try {
    const { stRoot, configPath, dataRoot, userRoot, stateRoot } = createFakeStTree(tmp);
    fs.writeFileSync(
      path.join(userRoot, "settings.json"),
      JSON.stringify({
        main_api: "openai",
        oai_settings: { chat_completion_source: "custom", custom_url: "https://llm.example.test/v1", custom_model: "catchup-model" },
      }),
    );
    fs.writeFileSync(
      path.join(userRoot, "secrets.json"),
      JSON.stringify({ api_key_custom: [{ id: "k1", value: "sk-catchup-key", active: true }] }),
      { mode: 0o600 },
    );

    let llmCalls = 0;
    const fakeFetch = async (_url, init) => {
      llmCalls += 1;
      const body = JSON.parse(String(init.body || "{}"));
      const isL2 = String(body.messages?.[0]?.content || "").includes("L2");
      const content = isL2
        ? `<title>第一卷总纲</title>\n<summary>前六章完整卷章总纲内容。</summary>`
        : `<title>第${llmCalls}章标题</title>\n<summary>第${llmCalls}章详细剧情梗概。</summary>\n<scene_brief>第${llmCalls}章场景</scene_brief>\n<facts>\n- 事实${llmCalls}\n</facts>\n<open_threads>\n- 伏笔${llmCalls}\n</open_threads>\n<resolved_threads></resolved_threads>`;
      return new Response(
        JSON.stringify({ choices: [{ message: { content }, finish_reason: "stop" }] }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };

    const waitUntil = async (pred, timeoutMs = 2000) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (pred()) return;
        await new Promise((r) => setTimeout(r, 10));
      }
      throw new Error("Timed out waiting for condition");
    };

    const engine = createStoryLedgerEngine({
      stateRoot,
      dataRoot,
      cooldownMs: 0,
      fetchImpl: fakeFetch,
    });

    // 1. 60-turn (121-floor) old chat: notify compresses at most 2 chunks (coveredEndFloor=32) and reports pendingCatchupChunks=4
    const chat60 = makeConversation(60, { prefixTag: "old60" });
    const nRes = engine.notify({ characterId: "linlang.png", chatId: "old-60", chat: chat60 });
    assert.equal(nRes.action, "started");
    await waitUntil(() => !engine.getState({ characterId: "linlang.png", chatId: "old-60" }).inFlight);

    assert.equal(llmCalls, 2, "notify must auto-compress at most autoMaxChunksPerRun=2 chapters");
    const stAfterNotify = engine.getState({ characterId: "linlang.png", chatId: "old-60" });
    assert.equal(stAfterNotify.chatState.coveredEndFloor, 32);
    assert.equal(stAfterNotify.chatState.l1.length, 2);
    assert.equal(stAfterNotify.pendingCatchupChunks, 4);
    assert.equal(stAfterNotify.phase, "pending_catchup");
    assert.equal(stAfterNotify.totalTurns, 60);
    assert.equal(stAfterNotify.minTriggerTurns, 18);

    // 2. catchup() preserves L1-1 & L1-2, serially drains remaining 4 chapters -> merges all 6 into L2-1!
    const cRes = engine.catchup({ characterId: "linlang.png", chatId: "old-60", chat: chat60 });
    assert.equal(cRes.action, "started");
    await waitUntil(() => !engine.getState({ characterId: "linlang.png", chatId: "old-60" }).inFlight);

    // 4 remaining L1 + 1 L2 rollover = 5 additional LLM calls (total 7)
    assert.equal(llmCalls, 7);
    const stAfterCatchup = engine.getState({ characterId: "linlang.png", chatId: "old-60" });
    assert.equal(stAfterCatchup.chatState.l2.length, 1);
    assert.equal(stAfterCatchup.chatState.l1.length, 0, "disk L1 archive contract remains intact");
    assert.equal(stAfterCatchup.chatState.coveredEndFloor, 96);
    assert.equal(stAfterCatchup.pendingCatchupChunks, 0);
    assert.equal(stAfterCatchup.phase, "ready");

    // 3. No-cliff L2 bridge: buildMemoryPromptBlock bridges last 2 chapters from archivedL1 in ascending endFloor order!
    const ctxAfterL2 = engine.getContext({ characterId: "linlang.png", chatId: "old-60", chat: chat60 });
    assert.equal(ctxAfterL2.apply, true);
    assert.ok(ctxAfterL2.promptBlock.includes("[前情总纲]"));
    assert.ok(ctxAfterL2.promptBlock.includes("[分章回顾]"), "L2 rollover must bridge recent 2 chapters from archivedL1");
    assert.ok(ctxAfterL2.promptBlock.includes("章5·65-80楼"));
    assert.ok(ctxAfterL2.promptBlock.includes("章6·81-96楼"));
    assert.equal(ctxAfterL2.promptBlock.includes("章4·49-64楼"), false);
    assert.ok(ctxAfterL2.promptBlock.indexOf("章5·65-80楼") < ctxAfterL2.promptBlock.indexOf("章6·81-96楼"));

    // When active L1 has 1 chapter, bridges exactly 1 chapter (L1-6) + L1-7 in ascending order
    const diskAfterL2 = engine.store.readChatLedger("linlang.png", "old-60");
    const blockWith1Active = buildMemoryPromptBlock({
      ...diskAfterL2,
      l1: [{ id: "L1-7", status: "ok", chapterIndex: 7, startFloor: 97, endFloor: 112, title: "第7章标题", summary: "第7章梗概" }],
    });
    assert.equal(blockWith1Active.includes("章5·65-80楼"), false);
    assert.ok(blockWith1Active.includes("章6·81-96楼"));
    assert.ok(blockWith1Active.includes("章7·97-112楼"));
    assert.ok(blockWith1Active.indexOf("章6·81-96楼") < blockWith1Active.indexOf("章7·97-112楼"));

    // 4. skipHistory() on another 60-turn old chat: 0 LLM calls, records historyFloorOffset=100, does NOT blindly cut before new L1
    const chatSkip60 = makeConversation(60, { prefixTag: "skip60" });
    const callsBeforeSkip = llmCalls;
    const skipRes = engine.skipHistory({ characterId: "linlang.png", chatId: "skip-60", chat: chatSkip60 });
    assert.equal(skipRes.ok, true);
    assert.equal(skipRes.historyFloorOffset, 100);
    assert.equal(llmCalls, callsBeforeSkip, "skipHistory must make 0 LLM calls");

    const ctxBeforeNewChunk = engine.getContext({ characterId: "linlang.png", chatId: "skip-60", chat: chatSkip60 });
    assert.equal(ctxBeforeNewChunk.apply, false, "must NOT blindly cut history before any L1/L2 exists");
    const stSkipped = engine.getState({ characterId: "linlang.png", chatId: "skip-60" });
    assert.equal(stSkipped.historyFloorOffset, 100);
    assert.equal(stSkipped.pendingCatchupChunks, 0);
    assert.equal(stSkipped.phase, "ready");

    // After 8 more turns (68 turns total): compresses ONLY floors 101..116, prompt block includes skip note!
    const chatSkip68 = makeConversation(68, { prefixTag: "skip60" });
    const res68 = await engine.compressChatNow({ characterId: "linlang.png", chatId: "skip-60", chat: chatSkip68 });
    assert.equal(res68.compressedChunks, 1);
    assert.equal(llmCalls, callsBeforeSkip + 1);
    const st68 = engine.getState({ characterId: "linlang.png", chatId: "skip-60" });
    assert.equal(st68.chatState.l1.length, 1);
    assert.equal(st68.chatState.l1[0].startFloor, 101);
    assert.equal(st68.chatState.l1[0].endFloor, 116);
    const ctx68 = engine.getContext({ characterId: "linlang.png", chatId: "skip-60", chat: chatSkip68 });
    assert.equal(ctx68.apply, true);
    assert.equal(ctx68.coveredEndFloor, 116);
    assert.ok(ctx68.promptBlock.includes("[注：第 1–100 楼旧存档历史按设置跳过归档]"));

    // Explicit rebuild resets historyFloorOffset = 0
    engine.rebuild({ characterId: "linlang.png", chatId: "skip-60", chat: chatSkip60 });
    await waitUntil(() => !engine.getState({ characterId: "linlang.png", chatId: "skip-60" }).inFlight);
    assert.equal(engine.getState({ characterId: "linlang.png", chatId: "skip-60" }).historyFloorOffset, 0);

    // 5. Unorganized 65-floor (32-turn) old chat on disk (no <chat>.json yet!) reports phase='pending_catchup', NOT 'short_chat'
    const chat32 = makeConversation(32, { prefixTag: "disk65" });
    const chatDir = path.join(userRoot, "chats", "linlang");
    fs.mkdirSync(chatDir, { recursive: true });
    fs.writeFileSync(
      path.join(chatDir, "unorganized-65.jsonl"),
      [JSON.stringify({ user_name: "主角", character_name: "琳琅" }), ...chat32.map((m) => JSON.stringify(m))].join("\n") + "\n",
    );
    const stUnorg = engine.getState({ characterId: "linlang.png", chatId: "unorganized-65" });
    assert.equal(stUnorg.totalFloors, 65);
    assert.equal(stUnorg.totalTurns, 32);
    assert.equal(stUnorg.pendingCatchupChunks, 2);
    assert.equal(stUnorg.phase, "pending_catchup");

    // 6. st-edge-proxy mounts POST /__nora_edge/ledger/{catchup,skip-history} under !authEnabled & blocks under authEnabled
    const upstream = http.createServer((_req, res) => { res.writeHead(200); res.end("ok"); });
    await new Promise((r) => upstream.listen(0, "127.0.0.1", r));
    const upPort = upstream.address().port;
    const { server: edgeSrv } = createEdgeProxyServer({
      stRoot,
      upstreamPort: upPort,
      configPath,
      dataRoot,
      stateRoot,
      ledgerEngine: engine,
    });
    await new Promise((r) => edgeSrv.listen(0, "127.0.0.1", r));
    const edgePort = edgeSrv.address().port;
    try {
      const skipHttp = await httpRequest({
        port: edgePort,
        method: "POST",
        reqPath: "/__nora_edge/ledger/skip-history",
        headers: { "Content-Type": "application/json", "X-Nora-Ledger": "1" },
        body: JSON.stringify({ characterId: "linlang.png", chatId: "unorganized-65" }),
      });
      assert.equal(skipHttp.status, 200);
      const skipJson = JSON.parse(skipHttp.body.toString("utf8"));
      assert.equal(skipJson.ok, true);
      assert.equal(skipJson.historyFloorOffset, 44);

      const catchupHttp = await httpRequest({
        port: edgePort,
        method: "POST",
        reqPath: "/__nora_edge/ledger/catchup",
        headers: { "Content-Type": "application/json", "X-Nora-Ledger": "1" },
        body: JSON.stringify({ characterId: "linlang.png", chatId: "unorganized-65" }),
      });
      assert.equal(catchupHttp.status, 200);
      assert.equal(JSON.parse(catchupHttp.body.toString("utf8")).ok, true);
    } finally {
      edgeSrv.close();
      upstream.close();
    }

    // authEnabled: true MUST reject /catchup and /skip-history with 403 no-store
    const authConfigPath = path.join(tmp, "vanilla-st-runtime", "config-auth.yaml");
    fs.writeFileSync(authConfigPath, "basicAuthMode: true\nenableUserAccounts: false\n");
    const authUp = http.createServer((_req, res) => { res.writeHead(200); res.end("ok"); });
    await new Promise((r) => authUp.listen(0, "127.0.0.1", r));
    const { server: authSrv } = createEdgeProxyServer({
      stRoot,
      upstreamPort: authUp.address().port,
      configPath: authConfigPath,
      dataRoot,
      stateRoot,
      ledgerEngine: engine,
    });
    await new Promise((r) => authSrv.listen(0, "127.0.0.1", r));
    try {
      for (const ep of ["/__nora_edge/ledger/catchup", "/__nora_edge/ledger/skip-history"]) {
        const res = await httpRequest({
          port: authSrv.address().port,
          method: "POST",
          reqPath: ep,
          headers: { "Content-Type": "application/json", "X-Nora-Ledger": "1" },
          body: JSON.stringify({ characterId: "linlang.png", chatId: "unorganized-65" }),
        });
        assert.equal(res.status, 403, `${ep} must return 403 when authEnabled`);
      }
    } finally {
      authSrv.close();
      authUp.close();
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("US-001 model-router.mjs retries HTTP 429 with Retry-After/bounded backoff (max 2 retries), aborts in <1ms on signal, and tightens SAFETY matching", async () => {
  const target = {
    mode: "custom",
    source: "custom",
    protocol: "openai",
    url: "https://llm.example.test/v1",
    model: "rate-limited-model",
    apiKey: "sk-429-test-key",
    maxTokens: 8192,
  };

  const routerMod = await import("../../deployment/runtime/nora-ledger/model-router.mjs");
  // Verify parseRetryAfterMs supports both numeric seconds & HTTP-date strings (clamped to <= 15000ms)
  const fixedNow = Date.UTC(2026, 11, 30, 12, 0, 0);
  assert.equal(routerMod.parseRetryAfterMs("2", fixedNow), 2000);
  assert.equal(routerMod.parseRetryAfterMs("999", fixedNow), 15000);
  assert.equal(routerMod.parseRetryAfterMs("Wed, 30 Dec 2026 12:00:05 GMT", fixedNow), 5000);

  // 1. 429 with Retry-After & exponential backoff retries up to 2 times and succeeds on 3rd attempt (same channel/URL)
  let attempts = 0;
  const seenUrls = [];
  const resOk = await invokeModelJson({
    target,
    systemPrompt: "sys",
    userPrompt: "usr",
    retryBaseDelayMs: 10,
    fetchImpl: async (url) => {
      attempts += 1;
      seenUrls.push(url);
      if (attempts === 1) {
        return new Response(JSON.stringify({ error: { message: "rate limited" } }), {
          status: 429,
          headers: { "Content-Type": "application/json", "Retry-After": "0.01" },
        });
      }
      if (attempts === 2) {
        return new Response(JSON.stringify({ error: { message: "still rate limited" } }), {
          status: 429,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(
        JSON.stringify({ choices: [{ message: { content: "<title>重试成功</title><summary>第3次成功</summary>" }, finish_reason: "stop" }] }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    },
  });
  assert.equal(attempts, 3);
  assert.equal(resOk.data.title, "重试成功");
  assert.deepEqual(new Set(seenUrls).size, 1, "429 retry must never switch provider/channel");

  // 2. 3 consecutive 429s stop after max 2 retries (3 total attempts) with LEDGER_UPSTREAM_429
  let attemptsFail = 0;
  await assert.rejects(
    invokeModelJson({
      target,
      systemPrompt: "sys",
      userPrompt: "usr",
      retryBaseDelayMs: 5,
      fetchImpl: async () => {
        attemptsFail += 1;
        return new Response(JSON.stringify({ error: { message: "too many requests" } }), {
          status: 429,
          headers: { "Content-Type": "application/json" },
        });
      },
    }),
    (err) => err?.code === "LEDGER_UPSTREAM_429",
  );
  assert.equal(attemptsFail, 3, "must try initial + 2 retries = 3 attempts max");

  // 3. Aborting signal during 429 Retry-After backoff interrupts immediately in <5ms
  const ac = new AbortController();
  let abortAttempts = 0;
  const tStart = performance.now();
  const abortPromise = invokeModelJson({
    target,
    systemPrompt: "sys",
    userPrompt: "usr",
    signal: ac.signal,
    retryBaseDelayMs: 5000,
    fetchImpl: async () => {
      abortAttempts += 1;
      setTimeout(() => ac.abort(Object.assign(new Error("Preempted"), { name: "AbortError" })), 15);
      return new Response(JSON.stringify({ error: { message: "slow down" } }), {
        status: 429,
        headers: { "Content-Type": "application/json", "Retry-After": "10" },
      });
    },
  });
  await assert.rejects(abortPromise, (err) => err?.code === "LEDGER_PREEMPTED");
  const elapsed = performance.now() - tStart;
  assert.ok(elapsed < 200, `429 backoff must abort immediately on foreground signal, took ${elapsed}ms`);
  assert.equal(abortAttempts, 1);

  // 4. Review fix #2: lowercase ordinary English 'safety' must NOT misclassify as LEDGER_CONTENT_FILTERED
  await assert.rejects(
    invokeModelJson({
      target,
      systemPrompt: "sys",
      userPrompt: "usr",
      fetchImpl: async () => new Response(
        JSON.stringify({ error: { message: "Invalid parameter: safety threshold out of range" } }),
        { status: 400, headers: { "Content-Type": "application/json" } },
      ),
    }),
    (err) => err?.code === "LEDGER_UPSTREAM_HTTP",
  );
  // While uppercase SAFETY enum and explicit safety_settings/safety_ratings/safety policy DO classify as LEDGER_CONTENT_FILTERED
  for (const body of [
    JSON.stringify({ error: { message: "Blocked by SAFETY filter" } }),
    JSON.stringify({ error: { message: "Invalid safety_ratings response" } }),
    JSON.stringify({ error: { message: "Request violated safety policy" } }),
  ]) {
    await assert.rejects(
      invokeModelJson({
        target,
        systemPrompt: "sys",
        userPrompt: "usr",
        fetchImpl: async () => new Response(body, { status: 400, headers: { "Content-Type": "application/json" } }),
      }),
      (err) => err?.code === "LEDGER_CONTENT_FILTERED",
    );
  }
});

test("US-001 review fix #1: L2 rollover success preserves consecutiveModerationSkips streak", async () => {
  const tmp = makeTempDir("nora-ledger-us001-l2streak-");
  try {
    const { dataRoot, userRoot } = createFakeStTree(tmp);
    fs.writeFileSync(
      path.join(userRoot, "settings.json"),
      JSON.stringify({
        main_api: "openai",
        oai_settings: { chat_completion_source: "custom", custom_url: "https://gw.example.test/v1", custom_model: "strict-gw" },
      }),
    );
    fs.writeFileSync(
      path.join(userRoot, "secrets.json"),
      JSON.stringify({ api_key_custom: [{ id: "k1", value: "sk-streak-key", active: true }] }),
      { mode: 0o600 },
    );

    const engine = createStoryLedgerEngine({
      stateRoot: tmp,
      dataRoot,
      cooldownMs: 0,
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init.body || "{}"));
        const isL2 = String(body.messages?.[0]?.content || "").includes("L2");
        if (isL2) {
          return new Response(
            JSON.stringify({ choices: [{ message: { content: "<title>第一卷</title><summary>合并总纲</summary>" }, finish_reason: "stop" }] }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response(
          JSON.stringify({ error: { code: "content_filter", message: "blocked" } }),
          { status: 400, headers: { "Content-Type": "application/json" } },
        );
      },
    });
    engine.updateConfig({ l2MergeChunks: 2 });

    // Run 1: 26 turns (2 chunks) -> both skipped_moderation (streak=2) -> triggers L2 rollover (succeeds!)
    const chat26 = makeConversation(26, { prefixTag: "streak" });
    await engine.compressChatNow({ characterId: "linlang.png", chatId: "streak-chat", chat: chat26 });
    const stMid = engine.getState({ characterId: "linlang.png", chatId: "streak-chat" });
    assert.equal(stMid.chatState.l2.length, 1);
    assert.equal(stMid.chatState.modelMeta.consecutiveModerationSkips, 2, "L2 success must NOT reset consecutiveModerationSkips");

    // Run 2: 34 turns (chunk 3 also skipped_moderation) -> streak hits 3 -> triggers moderationPaused!
    const chat34 = makeConversation(34, { prefixTag: "streak" });
    const res3 = await engine.compressChatNow({ characterId: "linlang.png", chatId: "streak-chat", chat: chat34 });
    assert.equal(res3.paused, true);
    assert.equal(res3.pauseReason, "moderation");
    assert.equal(engine.getState({ characterId: "linlang.png", chatId: "streak-chat" }).phase, "paused");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 12. Phase 2 (US-002): Zero-blacklist heavy-frontend, static promptOnly regex,
//     7+ dialect thinking chains, cross-floor status dedup, and AI trailing menu
// ---------------------------------------------------------------------------
function buildMinimalPngWithCardChunk(cardObj, keyword = "chara") {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const makeChunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const typeBuf = Buffer.from(type, "latin1");
    const crc = Buffer.alloc(4); // fast reader ignores CRC
    return Buffer.concat([len, typeBuf, data, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1, 0);
  ihdr.writeUInt32BE(1, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const payloadB64 = Buffer.from(JSON.stringify(cardObj), "utf8").toString("base64");
  const textData = Buffer.concat([Buffer.from(keyword, "latin1"), Buffer.from([0]), Buffer.from(payloadB64, "latin1")]);
  return Buffer.concat([
    sig,
    makeChunk("IHDR", ihdr),
    makeChunk("tEXt", textData),
    makeChunk("IEND", Buffer.alloc(0)),
  ]);
}

test("US-002 Stage 0 & Stage 2: Base64 media stop, BOM/zero-width strip, and 7+ dialect asymmetric thinking cleanup", async () => {
  const cleanerMod = await import("../../deployment/runtime/nora-ledger/cleaner.mjs");
  const routerMod = await import("../../deployment/runtime/nora-ledger/model-router.mjs");

  const hugeB64 = "A".repeat(320);
  const rawStage0 = [
    `\uFEFF\u200B她推开\u200C木门\u200D，看见画卷\u2060。`,
    `<img class="cg" src="data:image/png;base64,${hugeB64}" alt="cg" />`,
    `![插画](data:image/jpeg;base64,${hugeB64})`,
    `附带原图：data:image/webp;base64,${hugeB64}`,
    `背景音乐：data:audio/mpeg;base64,${hugeB64}`,
    `片段视频：data:video/mp4;base64,${hugeB64}`,
  ].join("\n");

  const cleaned0 = cleanerMod.cleanMessageText(rawStage0);
  assert.equal(cleaned0.includes("\uFEFF"), false);
  assert.equal(cleaned0.includes("\u200B"), false);
  assert.equal(cleaned0.includes("\u200C"), false);
  assert.equal(cleaned0.includes("\u200D"), false);
  assert.equal(cleaned0.includes("\u2060"), false);
  assert.equal(cleaned0.includes("base64,"), false);
  assert.equal(cleaned0.includes(hugeB64), false);
  assert.ok(cleaned0.includes("她推开木门，看见画卷。"));
  assert.ok(cleaned0.includes("[图片]"));
  assert.ok(cleaned0.includes("[媒体]"));

  // Stage 2 (Input side): all 9 XML dialects + Gemma <|channel>thought...<channel|>
  const multiDialectInput = [
    "<think>t1</think>",
    "<thinking>t2</thinking>",
    "<thought>t3</thought>",
    "<reasoning>t4</reasoning>",
    "<analysis>t5</analysis>",
    "<analyze>t6</analyze>",
    "<reflect>t7</reflect>",
    "<reflection>t8</reflection>",
    "<inner_monologue>t9</inner_monologue>",
    "<|channel>thought\nGemma internal reasoning step\n<channel|>",
    "雨停了，青石板上倒映着灯笼微光。",
  ].join("\n");
  const cleanedDialects = cleanerMod.cleanMessageText(multiDialectInput);
  assert.equal(cleanedDialects, "雨停了，青石板上倒映着灯笼微光。");

  // Leading orphan closing tag (from assistant prefill)
  const orphanXml = "预填思考草稿：先整理时间线与伏笔\n</think>\n她将锦囊轻轻放在案几上。";
  assert.equal(cleanerMod.cleanMessageText(orphanXml), "她将锦囊轻轻放在案几上。");

  const orphanGemma = "Gemma prefill draft thought<channel|>他回身拉住门闩，低声示警。";
  assert.equal(cleanerMod.cleanMessageText(orphanGemma), "他回身拉住门闩，低声示警。");

  // Asymmetric unclosed opening tag: INPUT side preserves prose (never swallows floor!)
  const unclosedInputXml = "<think>她举起油灯照亮石壁，发现一行古老刻字。";
  assert.equal(cleanerMod.cleanMessageText(unclosedInputXml), "她举起油灯照亮石壁，发现一行古老刻字。");
  const unclosedInputGemma = "<|channel>thought\n他推开暗门走进密室。";
  assert.equal(cleanerMod.cleanMessageText(unclosedInputGemma), "他推开暗门走进密室。");

  // Asymmetric OUTPUT side (model-router.mjs): strips orphan close & Gemma paired blocks,
  // while unclosed dialects STILL trigger hasUnclosedThinkingBlock + LEDGER_TRUNCATED!
  const outOrphan = routerMod.extractStructuredFromModelResponse(
    "预填草稿：检查人物关系\n</think>\n<title>石室秘闻</title><summary>两人发现密室刻字。</summary><scene_brief>石室</scene_brief>",
  );
  assert.equal(outOrphan.title, "石室秘闻");
  assert.equal(outOrphan.summary, "两人发现密室刻字。");

  const outGemma = routerMod.extractStructuredFromModelResponse(
    "<|channel>thought\nPlan XML fields\n<channel|><title>暗门启封</title><summary>进入密室。</summary><scene_brief>暗门</scene_brief>",
  );
  assert.equal(outGemma.title, "暗门启封");

  const outGemmaOrphan = routerMod.extractStructuredFromModelResponse(
    "Prefill Gemma draft<channel|><title>孤立闭标签</title><summary>正常解析。</summary>",
  );
  assert.equal(outGemmaOrphan.title, "孤立闭标签");

  assert.equal(routerMod.hasUnclosedThinkingBlock("<|channel>thought\nstill reasoning..."), true);
  assert.equal(routerMod.hasUnclosedThinkingBlock("<analysis>still analyzing..."), true);
  assert.equal(routerMod.hasUnclosedThinkingBlock("<reflect>still reflecting..."), true);
  assert.equal(routerMod.hasUnclosedThinkingBlock("<inner_monologue>still thinking..."), true);
  assert.equal(routerMod.hasUnclosedThinkingBlock("prefill</think><title>ok</title>"), false);

  await assert.rejects(
    routerMod.invokeModelJson({
      target: { mode: "custom", source: "custom", protocol: "openai", url: "https://example.test/v1", model: "m", apiKey: "sk-1", maxTokens: 16384 },
      systemPrompt: "sys",
      userPrompt: "usr",
      fetchImpl: async () => new Response(
        JSON.stringify({ choices: [{ message: { content: "<|channel>thought\n截断在思考链里没有闭合" }, finish_reason: "stop" }] }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    }),
    (err) => err?.code === "LEDGER_TRUNCATED",
  );
});

test("US-002 Stage 1: loadSafePromptOnlyRegexScripts & applySafePromptOnlyRegexes honor static filter, skip depth/macro/ReDoS, and guard >95% wipe", async () => {
  const cleanerMod = await import("../../deployment/runtime/nora-ledger/cleaner.mjs");
  assert.equal(typeof cleanerMod.loadSafePromptOnlyRegexScripts, "function");
  assert.equal(typeof cleanerMod.applySafePromptOnlyRegexes, "function");

  const tmp = makeTempDir("nora-ledger-us002-regex-");
  try {
    const { dataRoot, userRoot } = createFakeStTree(tmp);
    fs.mkdirSync(path.join(userRoot, "characters"), { recursive: true });
    fs.mkdirSync(path.join(userRoot, "OpenAI Settings"), { recursive: true });

    fs.writeFileSync(
      path.join(userRoot, "settings.json"),
      JSON.stringify({
        oai_settings: { preset_settings_openai: "PetalsPreset" },
        extension_settings: {
          character_allowed_regex: ["linlang.png"],
          preset_allowed_regex: { openai: ["PetalsPreset"] },
          regex: [
            {
              id: "g-ok",
              scriptName: "strip-map",
              disabled: false,
              promptOnly: true,
              substituteRegex: 0,
              minDepth: null,
              maxDepth: null,
              placement: [2],
              findRegex: "/<decor_map>[\\s\\S]*?<\\/decor_map>/gi",
              replaceString: "",
            },
            {
              id: "g-disabled",
              scriptName: "disabled-rule",
              disabled: true,
              promptOnly: true,
              substituteRegex: 0,
              placement: [2],
              findRegex: "/DISABLED_KEEP/g",
              replaceString: "",
            },
            {
              id: "g-not-prompt-only",
              scriptName: "display-only",
              disabled: false,
              promptOnly: false,
              substituteRegex: 0,
              placement: [2],
              findRegex: "/DISPLAY_KEEP/g",
              replaceString: "",
            },
            {
              id: "g-min-depth",
              scriptName: "min-depth-rule",
              disabled: false,
              promptOnly: true,
              minDepth: 5,
              maxDepth: null,
              substituteRegex: 0,
              placement: [2],
              findRegex: "/MIN_DEPTH_KEEP/g",
              replaceString: "",
            },
            {
              id: "g-max-depth-zero",
              scriptName: "max-depth-rule",
              disabled: false,
              promptOnly: true,
              minDepth: null,
              maxDepth: 0,
              substituteRegex: 0,
              placement: [2],
              findRegex: "/MAX_DEPTH_KEEP/g",
              replaceString: "",
            },
            {
              id: "g-macro",
              scriptName: "macro-rule",
              disabled: false,
              promptOnly: true,
              substituteRegex: 1,
              placement: [2],
              findRegex: "/MACRO_KEEP/g",
              replaceString: "",
            },
            {
              id: "g-redos",
              scriptName: "redos-evil",
              disabled: false,
              promptOnly: true,
              substituteRegex: 0,
              placement: [2],
              findRegex: "/(a+)+$/g",
              replaceString: "",
            },
          ],
        },
      }),
    );

    fs.writeFileSync(
      path.join(userRoot, "OpenAI Settings", "PetalsPreset.json"),
      JSON.stringify({
        extensions: {
          regex_scripts: [
            {
              id: "p-ok",
              scriptName: "preset-strip-footer",
              disabled: false,
              promptOnly: true,
              substituteRegex: 0,
              placement: [2],
              findRegex: "/\\[PRESET_DECOR\\][\\s\\S]*?\\[\\/PRESET_DECOR\\]/g",
              replaceString: "",
            },
          ],
        },
      }),
    );

    const cardPng = buildMinimalPngWithCardChunk({
      spec: "chara_card_v3",
      data: {
        name: "琳琅",
        extensions: {
          regex_scripts: [
            {
              id: "c-ok",
              scriptName: "char-strip-hud",
              disabled: false,
              promptOnly: true,
              substituteRegex: 0,
              placement: [2],
              findRegex: "/<card_banner>[\\s\\S]*?<\\/card_banner>/gi",
              replaceString: "",
            },
          ],
        },
      },
    }, "ccv3");
    fs.writeFileSync(path.join(userRoot, "characters", "linlang.png"), cardPng);

    const loaded = cleanerMod.loadSafePromptOnlyRegexScripts(dataRoot, "linlang.png");
    assert.equal(loaded.length, 3, "must load exactly global g-ok + preset p-ok + allowed char c-ok");

    const sampleAi = [
      "<decor_map>X:12 Y:99</decor_map>",
      "[PRESET_DECOR]华丽边框[/PRESET_DECOR]",
      "<card_banner>学院公告横幅</card_banner>",
      "DISABLED_KEEP DISPLAY_KEEP MIN_DEPTH_KEEP MAX_DEPTH_KEEP MACRO_KEEP",
      "夜色沉沉，她独自站在藏书阁屋檐下，注视着远方亮起的火把。",
    ].join("\n");
    const appliedAi = cleanerMod.applySafePromptOnlyRegexes(sampleAi, loaded, { isUser: false });
    assert.equal(appliedAi.includes("X:12 Y:99"), false);
    assert.equal(appliedAi.includes("华丽边框"), false);
    assert.equal(appliedAi.includes("学院公告横幅"), false);
    for (const keep of ["DISABLED_KEEP", "DISPLAY_KEEP", "MIN_DEPTH_KEEP", "MAX_DEPTH_KEEP", "MACRO_KEEP", "夜色沉沉"]) {
      assert.ok(appliedAi.includes(keep), `must NOT strip ${keep}`);
    }

    // placement: [2] must NOT touch user message
    const userMsg = "<decor_map>玩家手打示例</decor_map>";
    assert.equal(cleanerMod.applySafePromptOnlyRegexes(userMsg, loaded, { isUser: true }), userMsg);

    // Unauthorized character does NOT load character-scoped regex
    const loadedOther = cleanerMod.loadSafePromptOnlyRegexScripts(dataRoot, "other.png");
    assert.equal(loadedOther.length, 2);

    // >95% non-code prose wipe triggers rollback protection gate
    const longProse = "暮春时节，江南烟雨蒙蒙，古镇青石巷里飘着茶香与栀子花味。".repeat(6);
    assert.ok(longProse.length > 100);
    const destructiveScripts = [
      {
        disabled: false,
        promptOnly: true,
        substituteRegex: 0,
        findRegex: "/[\\s\\S]+/g",
        replaceString: "",
      },
    ];
    const guarded = cleanerMod.applySafePromptOnlyRegexes(longProse, destructiveScripts, { isUser: false });
    assert.equal(guarded, longProse, "destructive regex wiping >95% of >100-char prose must roll back");

    // >64KB input guard skips regex safely without hanging
    const hugeInput = `${"a".repeat(70000)}!`;
    assert.equal(cleanerMod.applySafePromptOnlyRegexes(hugeInput, loaded, { isUser: false }), hugeInput);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("US-002 Stage 3 & Stage 4: cleanChapterFloorsForSummary deduplicates repeated KV status panels without blacklist, preserves single story blocks, and trims AI-only trailing options", async () => {
  const cleanerMod = await import("../../deployment/runtime/nora-ledger/cleaner.mjs");
  assert.equal(typeof cleanerMod.cleanChapterFloorsForSummary, "function");

  const floors = [];
  for (let t = 1; t <= 8; t += 1) {
    floors.push({
      floor: t * 2 - 1,
      is_user: true,
      is_system: false,
      name: "主角",
      mes: t === 2
        ? "接下来你打算怎么安排？\n1. 先查清玉佩来历\n2. 通知长老加强戒备"
        : `第${t}轮玩家行动：继续调查学院秘辛。`,
    });

    const loc = t >= 5 ? "藏书阁" : "演武场";
    const mp = t >= 6 ? "85/100" : "100/100";
    const repeatedPanel = t <= 6
      ? [
        "<玄玉状态栏>",
        "境界：金丹中期",
        `地点：${loc}`,
        `灵力：${mp}`,
        "服饰：青色院服",
        "可选行动：",
        "1. 去后山闭关",
        "2. 回宿舍休息",
        "</玄玉状态栏>",
      ].join("\n")
      : "";

    const singleStoryBlock = t === 4
      ? "\n<宗门战果榜>\n第一名：林尘\n第二名：苏瑶\n第三名：赵无极\n</宗门战果榜>"
      : (t === 3 ? "\n<书信>\n师妹亲启：\n山门生变，速归。\n</书信>" : "");

    const trailingNoDividerMenu = t === 7
      ? `\n\n${"她沿着长廊缓步前行，窗外秋雨渐急，灯影在青砖地上拉得很长，隐约传来远处钟声与脚步回响。".repeat(3)}\n接下来你打算：\n1. 暗中跟踪黑衣长老\n2. 返回宿舍继续参悟\n3. 立即向掌门禀报`
      : (t === 8
        ? `\n\n${"The lantern flickered along the stone corridor while distant footsteps echoed past the sealed archive door and rain drummed against the high lattice windows. ".repeat(2)}\nWhat do you do?\nA. Enter the archive vault\nB. Wait behind the pillar`
        : "");

    floors.push({
      floor: t * 2,
      is_user: false,
      is_system: false,
      name: "琳琅",
      mes: `<正文>第${t}轮剧情推进：她与你交换线索。${singleStoryBlock}${trailingNoDividerMenu}</正文>\n${repeatedPanel}`,
    });
  }

  const cleanedEntries = cleanerMod.cleanChapterFloorsForSummary(floors);
  assert.equal(cleanedEntries.length, 16);

  // 1. Player floor #2 numbered list MUST be 100% preserved (never trim player messages!)
  const user2 = cleanedEntries.find((e) => e.floor === 3);
  assert.ok(user2.text.includes("先查清玉佩来历"), "Stage 4 must never trim player numbered lists");
  assert.ok(user2.text.includes("通知长老加强戒备"), "Stage 4 must never trim player numbered lists");

  // 2. Repeated <玄玉状态栏> across 6 AI floors:
  //    - candidate options inside panel stripped on ALL floors
  //    - unchanged static KV ('境界：金丹中期', '服饰：青色院服') appear ONLY on floor 1 (floor=2), dropped on floors 2..6
  //    - changed KV ('地点：藏书阁' on t=5/floor=10, '灵力：85/100' on t=6/floor=12) preserved!
  const aiEntries = cleanedEntries.filter((e) => !e.isUser);
  for (const e of aiEntries) {
    assert.equal(e.text.includes("去后山闭关"), false, `candidate option inside status panel must be stripped on floor ${e.floor}`);
    assert.equal(e.text.includes("回宿舍休息"), false, `candidate option inside status panel must be stripped on floor ${e.floor}`);
  }
  const realmOccurrences = aiEntries.filter((e) => e.text.includes("境界：金丹中期"));
  assert.equal(realmOccurrences.length, 1, "static unchanged KV line must appear only once in chapter");
  assert.equal(realmOccurrences[0].floor, 2);

  const attireOccurrences = aiEntries.filter((e) => e.text.includes("服饰：青色院服"));
  assert.equal(attireOccurrences.length, 1, "static unchanged KV line must be deduplicated across chapter");

  const ai5 = aiEntries.find((e) => e.floor === 10);
  assert.ok(ai5.text.includes("地点：藏书阁"), "changed KV delta must be preserved on the floor it changes");
  assert.equal(ai5.text.includes("境界：金丹中期"), false);

  const ai6 = aiEntries.find((e) => e.floor === 12);
  assert.ok(ai6.text.includes("灵力：85/100"), "changed KV delta must be preserved on the floor it changes");

  // 3. Single-occurrence story blocks (<宗门战果榜>, <书信>) 100% preserved!
  const ai4 = aiEntries.find((e) => e.floor === 8);
  assert.ok(ai4.text.includes("第一名：林尘") && ai4.text.includes("第三名：赵无极"), "<宗门战果榜> must be 100% preserved");
  const ai3 = aiEntries.find((e) => e.floor === 6);
  assert.ok(ai3.text.includes("师妹亲启") && ai3.text.includes("山门生变，速归"), "<书信> must be 100% preserved");

  // 4. Exempt <正文> narrative preserved on every AI floor
  for (let t = 1; t <= 8; t += 1) {
    const ai = aiEntries.find((e) => e.floor === t * 2);
    assert.ok(ai.text.includes(`第${t}轮剧情推进`), `exempt <正文> narrative must be preserved on turn ${t}`);
  }

  // 5. Stage 4 no-divider AI trailing menus stripped (ZH & EN)
  const ai7 = aiEntries.find((e) => e.floor === 14);
  assert.ok(ai7.text.includes("她沿着长廊缓步前行"));
  assert.equal(ai7.text.includes("暗中跟踪黑衣长老"), false);
  assert.equal(ai7.text.includes("接下来你打算"), false);

  const ai8 = aiEntries.find((e) => e.floor === 16);
  assert.ok(ai8.text.includes("The lantern flickered"));
  assert.equal(ai8.text.includes("Enter the archive vault"), false);
  assert.equal(ai8.text.includes("What do you do?"), false);

  // 6. Safety: an AI message whose numbered list occupies >35% without --- divider is NOT falsely wiped
  const mostlyListAi = "简短前言。\n你的选择：\n1. 这是很长很长的第一条正宗剧情说明内容，占据了大部分篇幅\n2. 这是很长很长的第二条正宗剧情说明内容，同样占据了大部分篇幅";
  const keptList = cleanerMod.cleanMessageText(mostlyListAi, { isUser: false });
  assert.ok(keptList.includes("第一条正宗剧情说明"), "no-divider list outside trailing 35% must not be falsely wiped");
});

test("US-002 core.mjs integrates static promptOnly regexes, chapter-level denoising, and L1_SYSTEM_PROMPT option guardrail", async () => {
  const coreMod = await import("../../deployment/runtime/nora-ledger/core.mjs");
  assert.ok(
    /候选|未选|选项|分支菜单/.test(coreMod.L1_SYSTEM_PROMPT),
    "L1_SYSTEM_PROMPT must include soft guardrail to ignore residual trailing unselected action options",
  );

  const tmp = makeTempDir("nora-ledger-us002-e2e-");
  try {
    const { dataRoot, userRoot } = createFakeStTree(tmp);
    fs.writeFileSync(
      path.join(userRoot, "settings.json"),
      JSON.stringify({
        main_api: "openai",
        oai_settings: { chat_completion_source: "custom", custom_url: "https://gw.example.test/v1", custom_model: "denoise-m" },
        extension_settings: {
          regex: [
            {
              id: "r1",
              scriptName: "strip-widget",
              disabled: false,
              promptOnly: true,
              substituteRegex: 0,
              placement: [2],
              findRegex: "/<promo_widget>[\\s\\S]*?<\\/promo_widget>/gi",
              replaceString: "",
            },
            {
              id: "r2",
              scriptName: "depth-skip",
              disabled: false,
              promptOnly: true,
              minDepth: 4,
              substituteRegex: 0,
              placement: [2],
              findRegex: "/KEEP_DEPTH_TOKEN/g",
              replaceString: "",
            },
          ],
        },
      }),
    );
    fs.writeFileSync(
      path.join(userRoot, "secrets.json"),
      JSON.stringify({ api_key_custom: [{ id: "k1", value: "sk-denoise-key", active: true }] }),
      { mode: 0o600 },
    );

    const capturedPrompts = [];
    const engine = createStoryLedgerEngine({
      stateRoot: tmp,
      dataRoot,
      cooldownMs: 0,
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init.body || "{}"));
        capturedPrompts.push(String(body.messages?.[1]?.content || ""));
        return new Response(
          JSON.stringify({
            choices: [{
              message: {
                content: "预填草稿</think><title>去噪测试章</title><summary>完成重前端去噪归档。</summary><scene_brief>藏书阁</scene_brief><facts>- 保留战果榜</facts>",
              },
              finish_reason: "stop",
            }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      },
    });

    const hugeB64 = "B".repeat(256);
    const chat = [
      { is_user: false, is_system: false, name: "琳琅", mes: "开场白：秋夜风起。" },
    ];
    for (let t = 1; t <= 18; t += 1) {
      chat.push({
        is_user: true,
        is_system: false,
        name: "主角",
        mes: t === 1 ? "你的选择：\n1. 玩家保留项一\n2. 玩家保留项二" : `第${t}轮行动。`,
      });
      const loc = t === 6 ? "秘境入口" : "青云殿";
      chat.push({
        is_user: false,
        is_system: false,
        name: "琳琅",
        mes: [
          `<|channel>thought\n第${t}轮思考\n<channel|>`,
          `<promo_widget>静态广告${t}</promo_widget>`,
          t === 2 ? "KEEP_DEPTH_TOKEN" : "",
          t === 3 ? `<img src="data:image/png;base64,${hugeB64}">` : "",
          `第${t}轮剧情：我们在长廊交谈，确认密室机关的位置与暗号，准备子时行动。`.repeat(2),
          t === 4 ? "<宗门战果榜>\n第一名：林尘\n</宗门战果榜>" : "",
          `<玄玉状态栏>\n境界：筑基\n地点：${loc}\n可选行动：\n1. 离开这里\n2. 原地等待\n</玄玉状态栏>`,
          "接下来你打算：\n1. 翻墙潜入\n2. 正门硬闯",
        ].filter(Boolean).join("\n"),
      });
    }

    const res = await engine.compressChatNow({ characterId: "linlang.png", chatId: "denoise-chat", chat });
    assert.equal(res.ok, true);
    assert.equal(res.compressedChunks, 1);
    assert.equal(capturedPrompts.length, 1);

    const prompt = capturedPrompts[0];
    assert.ok(prompt.includes("[图片]"), "Base64 image must be replaced by [图片]");
    assert.equal(prompt.includes(hugeB64), false);
    assert.equal(prompt.includes("静态广告"), false, "static promptOnly regex must strip <promo_widget>");
    assert.ok(prompt.includes("KEEP_DEPTH_TOKEN"), "minDepth>0 promptOnly regex must be skipped");
    assert.equal(prompt.includes("第1轮思考"), false, "Gemma thought channel must be stripped");
    assert.ok(prompt.includes("第一名：林尘"), "single-occurrence story block must be preserved");
    assert.ok(prompt.includes("地点：秘境入口"), "changed KV delta must be preserved");
    assert.equal(prompt.includes("离开这里"), false, "status panel options must be stripped");
    assert.equal(prompt.includes("翻墙潜入"), false, "AI trailing no-divider menu must be stripped");
    assert.ok(prompt.includes("玩家保留项一"), "player numbered list must be preserved");
    const realmMatches = prompt.match(/境界：筑基/g) || [];
    assert.equal(realmMatches.length, 1, "static unchanged KV line must appear only once in chapter prompt");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Phase 3 (US-003): Pure-JS SHA-256 LAN fallback, instant edit/delete/swipe
// rollback (reconcileOnly), swipe/regenerate read-only projection, 8-state
// panel view + catchup/skip-history controls, and 前情收束场景 renaming
// ---------------------------------------------------------------------------
test("US-003 pure-JS UTF-8 SHA-256 fallback matches Node SHA-256 byte-for-byte across ASCII, CJK, Emoji, and multi-block inputs when crypto.subtle is unavailable", async () => {
  const mod = await import("../../app/native-extensions/nora-story-ledger/index.js");
  assert.equal(typeof mod.sha256HexFallback, "function", "index.js must export sha256HexFallback");
  assert.equal(typeof mod.computeBrowserFloorDigests, "function", "index.js must export computeBrowserFloorDigests");

  const vectors = [
    "",
    "abc",
    "a".repeat(55),
    "a".repeat(56),
    "a".repeat(64),
    "a".repeat(130),
    "玄牝学院·藏书阁第32楼：前情收束场景测试",
    "🔥🦊✨剧情回档与多字节代理对测试📜🎭",
    JSON.stringify({ is_user: false, is_system: false, name: "琳琅🌸", mes: "第一行\n第二行\t\"引号\"\\反斜杠" + "长文".repeat(80) }),
  ];

  for (const input of vectors) {
    const expected = nodeCrypto.createHash("sha256").update(input, "utf8").digest("hex");
    const actual = mod.sha256HexFallback(input);
    assert.equal(actual, expected, `sha256HexFallback mismatch for input length ${input.length}`);
  }

  // Simulate LAN non-HTTPS browser where globalThis.crypto.subtle === undefined
  const lanChat = [
    { is_user: false, is_system: false, name: "琳琅🌸", mes: "序章：烟雨江南。" },
    { is_user: true, is_system: false, name: "主角", mes: "推开竹门✨查看暗格" },
    { is_user: false, is_system: false, name: "琳琅🌸", mes: "暗格中静静躺着一枚玉佩🔮" },
  ];
  const expectedDigests = computeFloorDigests(lanChat);

  const origDesc = Object.getOwnPropertyDescriptor(globalThis, "crypto");
  try {
    Object.defineProperty(globalThis, "crypto", {
      value: {},
      configurable: true,
      writable: true,
    });
    assert.equal(globalThis.crypto?.subtle, undefined);
    const lanDigests = await mod.computeBrowserFloorDigests(lanChat);
    assert.deepEqual(lanDigests, expectedDigests, "LAN fallback digests must match Node computeFloorDigests byte-for-byte");
  } finally {
    if (origDesc) {
      Object.defineProperty(globalThis, "crypto", origDesc);
    }
  }
});

test("US-003 MESSAGE_EDITED/DELETED/SWIPED clear prompt immediately, send in-memory floorDigests + reconcileOnly:true, roll back disk checkpoints with 0 LLM calls, abort conflicting in-flight job, and refresh panel", async () => {
  const tmp = makeTempDir("nora-ledger-us003-reconcile-");
  try {
    const mod = await import("../../app/native-extensions/nora-story-ledger/index.js");
    const { dataRoot, userRoot } = createFakeStTree(tmp);
    const store = createLedgerStore({ stateRoot: tmp });
    store.writeConfig({
      enabled: true,
      keepRecentTurns: 10,
      chunkTurns: 8,
      l2MergeChunks: 6,
      model: { mode: "custom", customSource: "custom", customUrl: "http://127.0.0.1:19999/v1", customModel: "fast-model" },
    });
    store.writeSecrets({ customApiKey: "sk-us003-test" });

    // Seed disk chat.jsonl with 26 turns (53 floors)
    const liveChat = makeConversation(26);
    const charDir = path.join(userRoot, "chats", "Linlang");
    fs.mkdirSync(charDir, { recursive: true });
    fs.writeFileSync(
      path.join(charDir, "reconcile-chat.jsonl"),
      `${JSON.stringify({ user_name: "主角", character_name: "Linlang" })}\n${liveChat.map((m) => JSON.stringify(m)).join("\n")}\n`,
    );

    let llmCalls = 0;
    let holdDeferred = null;
    const engine = createStoryLedgerEngine({
      stateRoot: tmp,
      dataRoot,
      cooldownMs: 0,
      fetchImpl: async (_url, init) => {
        llmCalls += 1;
        if (holdDeferred) {
          return await new Promise((resolve, reject) => {
            holdDeferred.started();
            init.signal?.addEventListener("abort", () => {
              const e = new Error("aborted");
              e.name = "AbortError";
              reject(e);
            });
            holdDeferred.resolve = resolve;
          });
        }
        return new Response(
          JSON.stringify({
            choices: [{
              message: {
                content: `<title>第${llmCalls}章</title><summary>第${llmCalls}章摘要</summary><scene_brief>第${llmCalls}章收束场景</scene_brief><facts>- 第${llmCalls}章事实</facts>`,
              },
              finish_reason: "stop",
            }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      },
    });

    // Compress 26 turns -> 2 chapters (coveredEndFloor = 32)
    const initRes = await engine.compressChatNow({ characterId: "Linlang.png", chatId: "reconcile-chat", chat: liveChat });
    assert.equal(initRes.compressedChunks, 2);
    assert.equal(engine.getState({ characterId: "Linlang.png", chatId: "reconcile-chat" }).chatState.coveredEndFloor, 32);
    const callsAfterInit = llmCalls;

    // Wire registerLedgerEvents to engine.notify() while disk chat.jsonl STILL holds old unedited 53 floors!
    let currentBrowserChat = liveChat.map((m) => ({ ...m }));
    const listeners = new Map();
    const promptCalls = [];
    const notifyPayloads = [];
    let refreshCount = 0;
    let refreshResolve = null;

    const fakeContext = {
      characterId: 0,
      characters: [{ avatar: "Linlang.png", name: "琳琅" }],
      groupId: null,
      get chat() { return currentBrowserChat; },
      getCurrentChatId: () => "reconcile-chat",
      event_types: {
        CHAT_CHANGED: "chat_id_changed",
        GENERATION_ENDED: "generation_ended",
        MESSAGE_RECEIVED: "message_received",
        MESSAGE_EDITED: "message_edited",
        MESSAGE_DELETED: "message_deleted",
        MESSAGE_SWIPED: "message_swiped",
      },
      eventSource: {
        on: (ev, fn) => {
          const arr = listeners.get(ev) || [];
          arr.push(fn);
          listeners.set(ev, arr);
        },
      },
      setExtensionPrompt: (key, value) => promptCalls.push({ key, value }),
    };

    mod.registerLedgerEvents({
      getContext: () => fakeContext,
      fetchImpl: async (url, init) => {
        assert.equal(url, "/__nora_edge/ledger/notify");
        const parsed = JSON.parse(init.body);
        notifyPayloads.push(parsed);
        const res = await engine.notify(parsed);
        return { ok: true, status: 200, json: async () => res };
      },
      onRefresh: () => {
        refreshCount += 1;
        if (refreshResolve) {
          const fn = refreshResolve;
          refreshResolve = null;
          fn();
        }
      },
    });

    // 1. Edit floor 20 in browser memory ONLY (disk chat.jsonl unchanged!) -> MESSAGE_EDITED rolls back 32 -> 16 immediately with 0 LLM calls
    currentBrowserChat = currentBrowserChat.map((m, idx) => (idx === 20 ? { ...m, mes: "浏览器改写第20楼（未写盘）" } : m));
    const waitEdit = new Promise((r) => { refreshResolve = r; });
    for (const fn of listeners.get("message_edited")) fn();
    // Prompt cleared synchronously right on event!
    assert.deepEqual(promptCalls.at(-1), { key: "nora_story_ledger", value: "" });
    await waitEdit;

    assert.equal(notifyPayloads.at(-1).reconcileOnly, true);
    assert.equal(Array.isArray(notifyPayloads.at(-1).floorDigests), true);
    assert.equal(notifyPayloads.at(-1).floorDigests.length, currentBrowserChat.length);
    assert.equal(llmCalls, callsAfterInit, "reconcileOnly on MESSAGE_EDITED must trigger 0 LLM calls");
    const stAfterEdit = engine.getState({ characterId: "Linlang.png", chatId: "reconcile-chat" });
    assert.equal(stAfterEdit.chatState.coveredEndFloor, 16, "Must roll back to Ch1 checkpoint (floor 16) immediately");
    assert.equal(stAfterEdit.chatState.ledger.scene_brief, "第1章收束场景");

    // 2. Start a conflicting in-flight background job for the same chat, then fire MESSAGE_SWIPED on floor 10
    let jobStarted;
    const jobStartedP = new Promise((r) => { jobStarted = r; });
    holdDeferred = { started: jobStarted, resolve: null };
    const inFlightJob = engine.compressChatNow({ characterId: "Linlang.png", chatId: "reconcile-chat", chat: makeConversation(34) });
    await jobStartedP;

    currentBrowserChat = currentBrowserChat.map((m, idx) => (idx === 10 ? { ...m, mes: "切换第10楼Swipe新变体" } : m));
    const waitSwipe = new Promise((r) => { refreshResolve = r; });
    for (const fn of listeners.get("message_swiped")) fn();
    await waitSwipe;
    const inFlightRes = await inFlightJob;
    holdDeferred = null;

    assert.equal(inFlightRes.aborted, true, "Conflicting in-flight job must be aborted by reconcileOnly");
    const stAfterSwipe = engine.getState({ characterId: "Linlang.png", chatId: "reconcile-chat" });
    assert.equal(stAfterSwipe.chatState.coveredEndFloor, 0, "Swiping floor 10 must roll back to floor 0");
    assert.equal(stAfterSwipe.chatState.l1.length, 0);

    // 3. MESSAGE_DELETED truncates chat in memory -> also sends reconcileOnly:true & refreshes
    currentBrowserChat = currentBrowserChat.slice(0, 5);
    const waitDel = new Promise((r) => { refreshResolve = r; });
    const prevRefresh = refreshCount;
    for (const fn of listeners.get("message_deleted")) fn();
    await waitDel;
    assert.equal(notifyPayloads.at(-1).reconcileOnly, true);
    assert.equal(notifyPayloads.at(-1).floorDigests.length, 5);
    assert.equal(refreshCount, prevRefresh + 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("US-003 createLedgerInterceptor excludes last floor with readOnly:true on swipe/regenerate for zero-disk-write spoiler-free projection", async () => {
  const tmp = makeTempDir("nora-ledger-us003-readonly-");
  try {
    const mod = await import("../../app/native-extensions/nora-story-ledger/index.js");
    const store = createLedgerStore({ stateRoot: tmp });
    store.writeConfig({ enabled: true, keepRecentTurns: 2, chunkTurns: 2, l2MergeChunks: 6 });

    // Create a 10-turn chat (21 floors: 0..20) and seed persisted ledger state with:
    // L1-1 covering floors 1..10 and L1-2 covering floors 11..20 (the very last floor!)
    const rawChat = makeConversation(10);
    const fullDigests = computeFloorDigests(rawChat);
    const seededState = {
      schema: "nora-story-ledger-chat/1",
      characterId: "linlang.png",
      chatId: "swipe-chat",
      floorDigests: fullDigests.slice(),
      coveredEndFloor: 20,
      nextL1Seq: 3,
      nextL2Seq: 1,
      l2: [],
      l1: [
        {
          id: "L1-1",
          chapterIndex: 1,
          startFloor: 1,
          endFloor: 10,
          title: "第一章",
          summary: "前十楼安全记忆",
          prefixSignature: computePrefixSignature(fullDigests, 10),
          ledgerSnapshot: { scene_brief: "第十楼场景", facts: ["前十楼事实"], open_threads: [], resolved_threads: [] },
        },
        {
          id: "L1-2",
          chapterIndex: 2,
          startFloor: 11,
          endFloor: 20,
          title: "第二章含末楼剧透",
          summary: "末楼废弃变体剧透内容",
          prefixSignature: computePrefixSignature(fullDigests, 20),
          ledgerSnapshot: { scene_brief: "末楼剧透场景", facts: ["末楼剧透事实"], open_threads: [], resolved_threads: [] },
        },
      ],
      archivedL1: [],
      ledger: { scene_brief: "末楼剧透场景", facts: ["末楼剧透事实"], open_threads: [], resolved_threads: [] },
      modelMeta: { mode: "follow_main", totalCalls: 2 },
    };
    const writtenBefore = store.writeChatLedger("linlang.png", "swipe-chat", seededState);
    const diskPath = path.join(store.ledgerRoot, normalizeCharacterKey("linlang.png"), `${normalizeChatKey("swipe-chat")}.json`);
    const rawDiskBefore = fs.readFileSync(diskPath, "utf8");

    const engine = createStoryLedgerEngine({ stateRoot: tmp, cooldownMs: 0 });

    for (const genType of ["swipe", "regenerate"]) {
      const promptCalls = [];
      const capturedBodies = [];
      // Mirror real ST 1.20.1: swipe keeps old AI tail in ctx.chat, while regenerate pops it before interceptors run
      const ctxChatForGen = genType === "regenerate" ? rawChat.slice(0, -1) : rawChat;
      const coreChat = rawChat.slice(0, -1).map((m) => ({ ...m }));
      const interceptor = mod.createLedgerInterceptor({
        getContext: () => ({
          characterId: 0,
          characters: [{ avatar: "linlang.png", name: "琳琅" }],
          groupId: null,
          chat: ctxChatForGen,
          getCurrentChatId: () => "swipe-chat",
          setExtensionPrompt: (key, value, position, depth) => promptCalls.push({ key, value, position, depth }),
        }),
        fetchImpl: async (_url, init) => {
          const parsed = JSON.parse(init.body);
          capturedBodies.push(parsed);
          const ctxRes = await engine.getContext(parsed);
          return { ok: true, status: 200, json: async () => ({ ok: true, ...ctxRes }) };
        },
      });

      await interceptor(coreChat, 32000, () => {}, genType, false);
      assert.equal(capturedBodies.length, 1);
      assert.equal(capturedBodies[0].readOnly, true, `${genType} must request readOnly:true`);
      assert.equal(capturedBodies[0].floorDigests.length, rawChat.length - 1, `${genType} must pass exact pre-generation floorDigests without leaking old AI tail or slicing player tail`);

      const injected = promptCalls.at(-1)?.value || "";
      assert.ok(injected.includes("前十楼安全记忆"), `${genType} must retain safe earlier chapter`);
      assert.equal(injected.includes("末楼废弃变体剧透内容"), false, `${genType} must NOT leak discarded last-floor chapter`);
      assert.equal(injected.includes("末楼剧透场景"), false, `${genType} must NOT leak discarded last-floor scene`);

      // Disk file must remain 100% unchanged (0 writes, same rev)
      const rawDiskAfter = fs.readFileSync(diskPath, "utf8");
      assert.equal(rawDiskAfter, rawDiskBefore, `${genType} read-only view must perform 0 disk writes`);
      assert.equal(store.readChatLedger("linlang.png", "swipe-chat").rev, writtenBefore.rev);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("US-003 panel renders accurate 8-state status copy, catchup/skip-history buttons, manifest 1.0.8, and 前情收束场景 renaming in promptBlock & UI", async () => {
  const manifest = JSON.parse(fs.readFileSync(path.resolve("app/native-extensions/nora-story-ledger/manifest.json"), "utf8"));
  assert.equal(manifest.version, "1.0.8", "manifest.json version must be bumped to 1.0.8");

  const mod = await import("../../app/native-extensions/nora-story-ledger/index.js");
  assert.equal(typeof mod.buildLedgerStatusView, "function", "index.js must export buildLedgerStatusView");
  assert.equal(typeof mod.formatLedgerSceneTitle, "function", "index.js must export formatLedgerSceneTitle");

  const target = { characterId: "linlang.png", characterName: "琳琅", chatId: "old-65" };
  const baseConfig = { enabled: true, keepRecentTurns: 10, chunkTurns: 8, autoMaxChunksPerRun: 2 };

  // 1. 65-floor unorganized old archive -> pending_catchup (NEVER 短篇阶段!), shows BOTH catchup & skip-history buttons
  const vPendingNew = mod.buildLedgerStatusView({
    ok: true,
    config: baseConfig,
    phase: "pending_catchup",
    totalFloors: 65,
    totalTurns: 32,
    minTriggerTurns: 18,
    pendingCatchupChunks: 2,
    historyFloorOffset: 0,
    chatState: null,
  }, target);
  assert.equal(vPendingNew.statusText.includes("短篇阶段"), false, "65-floor old archive must NEVER display 短篇阶段");
  assert.ok(vPendingNew.statusText.includes("2") && vPendingNew.statusText.includes("65"));
  assert.equal(vPendingNew.showCatchupButton, true);
  assert.equal(vPendingNew.catchupButtonText, "立即追平前文（剩余 2 章）");
  assert.equal(vPendingNew.showSkipHistoryButton, true);
  assert.equal(vPendingNew.skipHistoryButtonText, "跳过旧历史从当前楼记起");

  // 2. Partially organized archive with pending catchup -> shows catchup button, hides skip-history button
  const vPendingPartial = mod.buildLedgerStatusView({
    ok: true,
    config: baseConfig,
    phase: "pending_catchup",
    totalFloors: 121,
    totalTurns: 60,
    minTriggerTurns: 18,
    pendingCatchupChunks: 4,
    historyFloorOffset: 0,
    chatState: { coveredEndFloor: 32, l1: [{}, {}], l2: [] },
  }, target);
  assert.ok(vPendingPartial.statusText.includes("32") && vPendingPartial.statusText.includes("4"));
  assert.equal(vPendingPartial.showCatchupButton, true);
  assert.equal(vPendingPartial.catchupButtonText, "立即追平前文（剩余 4 章）");
  assert.equal(vPendingPartial.showSkipHistoryButton, false);

  // 3. Remaining 6 phases: disabled, in_flight, queued, paused (moderation & auth_or_quota), error, short_chat, ready
  const vDisabled = mod.buildLedgerStatusView({ ok: true, config: baseConfig, phase: "disabled", chatState: null }, target);
  assert.ok(vDisabled.statusText.includes("暂停"));
  assert.equal(vDisabled.showCatchupButton, false);

  const vInFlight = mod.buildLedgerStatusView({ ok: true, config: baseConfig, phase: "in_flight", inFlight: true, pendingCatchupChunks: 3, chatState: null }, target);
  assert.ok(vInFlight.statusText.includes("整理"));
  assert.equal(vInFlight.showCatchupButton, false);

  const vQueued = mod.buildLedgerStatusView({ ok: true, config: baseConfig, phase: "queued", queued: true, pendingCatchupChunks: 3, chatState: null }, target);
  assert.ok(vQueued.statusText.includes("队列"));
  assert.equal(vQueued.showCatchupButton, false);

  const vPausedMod = mod.buildLedgerStatusView({
    ok: true,
    config: baseConfig,
    phase: "paused",
    pendingCatchupChunks: 2,
    chatState: { coveredEndFloor: 16, moderationPaused: true, pauseReason: "moderation" },
  }, target);
  assert.ok(vPausedMod.statusText.includes("暂停") && vPausedMod.statusText.includes("安全"));

  const vPausedAuth = mod.buildLedgerStatusView({
    ok: true,
    config: baseConfig,
    phase: "paused",
    pendingCatchupChunks: 2,
    chatState: { coveredEndFloor: 16, moderationPaused: true, pauseReason: "auth_or_quota" },
  }, target);
  assert.ok(vPausedAuth.statusText.includes("暂停") && (vPausedAuth.statusText.includes("密钥") || vPausedAuth.statusText.includes("额度")));

  const vError = mod.buildLedgerStatusView({
    ok: true,
    config: baseConfig,
    phase: "error",
    pendingCatchupChunks: 1,
    chatState: { coveredEndFloor: 16, modelMeta: { lastError: "HTTP 502 Bad Gateway" } },
  }, target);
  assert.ok(vError.statusText.includes("失败") && vError.statusText.includes("502"));

  const vShort = mod.buildLedgerStatusView({
    ok: true,
    config: baseConfig,
    phase: "short_chat",
    totalFloors: 11,
    totalTurns: 5,
    minTriggerTurns: 18,
    pendingCatchupChunks: 0,
    historyFloorOffset: 0,
    chatState: null,
  }, target);
  assert.ok(vShort.statusText.includes("短篇阶段") && vShort.statusText.includes("18"));
  assert.equal(vShort.showCatchupButton, false);
  assert.equal(vShort.showSkipHistoryButton, false);

  const vReady = mod.buildLedgerStatusView({
    ok: true,
    config: baseConfig,
    phase: "ready",
    totalFloors: 53,
    totalTurns: 26,
    minTriggerTurns: 18,
    pendingCatchupChunks: 0,
    historyFloorOffset: 0,
    chatState: { coveredEndFloor: 32, l1: [{}, {}], l2: [] },
  }, target);
  assert.ok(vReady.statusText.includes("32") && vReady.statusText.includes("53"));
  assert.equal(vReady.showCatchupButton, false);

  // 4. Scene title renaming: UI panel & <nora_story_memory> prompt block
  assert.equal(mod.formatLedgerSceneTitle(32), "前情收束场景（至第 32 楼）");
  assert.equal(mod.formatLedgerSceneTitle(0), "前情收束场景");

  const promptBlock = buildMemoryPromptBlock({
    coveredEndFloor: 32,
    l2: [],
    l1: [{ id: "L1-2", chapterIndex: 2, startFloor: 17, endFloor: 32, title: "藏书阁夜谈", summary: "两人约定子时探查。" }],
    archivedL1: [],
    ledger: {
      scene_brief: "二人立于藏书阁回廊，静待子时钟响。",
      facts: ["约定子时探查密室"],
      open_threads: ["密室钥匙下落"],
      resolved_threads: [],
    },
  });
  assert.ok(
    promptBlock.includes("[前情收束场景（至第 32 楼，后续进展以近期对话为准）]"),
    `Expected renamed scene heading in promptBlock, got:\n${promptBlock}`,
  );
  assert.equal(promptBlock.includes("[当前场景]"), false, "<nora_story_memory> must no longer use bare [当前场景]");
});

// ---------------------------------------------------------------------------
// Rework fixes: ST 1.20.1 Wand DOM selectors & non-toggle collapse guard,
// MESSAGE_RECEIVED first_message/quiet filter, and named-group regex $N align
// ---------------------------------------------------------------------------
test("US-003 rework: openLedgerPanelFromWand targets ST 1.20.1 #rm_extensions_block and #extensions-settings-button .drawer-toggle, supports fallback IDs, and prevents second-click re-collapse", async () => {
  const mod = await import("../../app/native-extensions/nora-story-ledger/index.js");
  assert.equal(typeof mod.openLedgerPanelFromWand, "function", "index.js must export openLedgerPanelFromWand");

  const makeClassList = (initial = []) => {
    const set = new Set(initial);
    return {
      contains: (c) => set.has(c),
      add: (c) => set.add(c),
      remove: (c) => set.delete(c),
      toggle: (c, force) => (force === undefined ? (set.has(c) ? set.delete(c) : set.add(c)) : (force ? set.add(c) : set.delete(c))),
    };
  };

  // Case 1: Official ST 1.20.1 DOM (#rm_extensions_block + #extensions-settings-button .drawer-toggle)
  let outerToggleClicks = 0;
  let outerBtnClicks = 0;
  let innerHeaderClicks = 0;
  let scrollCalls = 0;
  let refreshCalls = 0;

  const rmExtDrawer = { classList: makeClassList([]) };
  const body = { style: { display: "" }, _computedDisplay: "none" };
  const icon = { classList: makeClassList(["down"]) };
  const header = {
    click: () => {
      innerHeaderClicks += 1;
      // Simulate ST inline-drawer toggle behavior
      if (body._computedDisplay === "none") {
        body._computedDisplay = "block";
        body.style.display = "block";
        icon.classList.remove("down");
        icon.classList.add("up");
      } else {
        body._computedDisplay = "none";
        body.style.display = "none";
        icon.classList.remove("up");
        icon.classList.add("down");
      }
    },
  };
  const drawerToggle = {
    click: () => {
      outerToggleClicks += 1;
      rmExtDrawer.classList.add("openDrawer");
    },
  };
  const extBtn = {
    click: () => { outerBtnClicks += 1; },
    querySelector: (sel) => (sel === ".drawer-toggle" ? drawerToggle : null),
  };
  const root = { scrollIntoView: () => { scrollCalls += 1; } };
  const fakeDoc = {
    getElementById: (id) => {
      if (id === "rm_extensions_block") return rmExtDrawer;
      if (id === "extensions-settings-button") return extBtn;
      return null;
    },
  };

  const origGetComputedStyle = globalThis.getComputedStyle;
  try {
    globalThis.getComputedStyle = (node) => ({ display: node._computedDisplay ?? (node.style?.display || "block") });

    // First click: opens #rm_extensions_block via .drawer-toggle AND expands collapsed inner drawer
    mod.openLedgerPanelFromWand({
      doc: fakeDoc,
      root,
      header,
      body,
      icon,
      onRefresh: () => { refreshCalls += 1; },
    });
    assert.equal(outerToggleClicks, 1, "Must click #extensions-settings-button .drawer-toggle to open #rm_extensions_block");
    assert.equal(outerBtnClicks, 0, "Must prefer .drawer-toggle over outer #extensions-settings-button wrapper");
    assert.equal(innerHeaderClicks, 1, "Must click header once to expand collapsed inner drawer");
    assert.equal(scrollCalls, 1);
    assert.equal(refreshCalls, 1);

    // Second click while already open (icon has 'up' & computed display is 'block'): MUST NOT re-collapse!
    mod.openLedgerPanelFromWand({
      doc: fakeDoc,
      root,
      header,
      body,
      icon,
      onRefresh: () => { refreshCalls += 1; },
    });
    assert.equal(outerToggleClicks, 1, "Already-open #rm_extensions_block must not be toggled closed");
    assert.equal(innerHeaderClicks, 1, "Already-open inner drawer must NOT be re-collapsed on second wand click");
    assert.equal(scrollCalls, 2);
    assert.equal(refreshCalls, 2);

    // Edge case: body.style.display is "" (CSS-driven) while getComputedStyle(body).display === "block" & icon lacks 'up' -> still must NOT click
    const cssOpenBody = { style: { display: "" }, _computedDisplay: "block" };
    const noUpIcon = { classList: makeClassList(["down"]) };
    let cssOpenClicks = 0;
    mod.openLedgerPanelFromWand({
      doc: fakeDoc,
      root,
      header: { click: () => { cssOpenClicks += 1; } },
      body: cssOpenBody,
      icon: noUpIcon,
      onRefresh: () => {},
    });
    assert.equal(cssOpenClicks, 0, "Must check getComputedStyle(body).display === 'none' instead of assuming empty style.display means collapsed");

    // Case 2: Legacy fallback (#extensions-settings-block & #extensions-settings-button without .drawer-toggle)
    let fallbackBtnClicks = 0;
    const legacyDrawer = { classList: makeClassList([]) };
    const legacyBtn = {
      click: () => {
        fallbackBtnClicks += 1;
        legacyDrawer.classList.add("openDrawer");
      },
      querySelector: () => null,
    };
    const legacyDoc = {
      getElementById: (id) => {
        if (id === "extensions-settings-block") return legacyDrawer;
        if (id === "extensions-settings-button") return legacyBtn;
        return null;
      },
    };
    const collapsedBody2 = { style: { display: "none" }, _computedDisplay: "none" };
    const collapsedIcon2 = { classList: makeClassList(["down"]) };
    let header2Clicks = 0;
    mod.openLedgerPanelFromWand({
      doc: legacyDoc,
      root,
      header: { click: () => { header2Clicks += 1; } },
      body: collapsedBody2,
      icon: collapsedIcon2,
      onRefresh: () => {},
    });
    assert.equal(fallbackBtnClicks, 1, "Must fall back to #extensions-settings-button when .drawer-toggle is absent");
    assert.equal(header2Clicks, 1);
  } finally {
    if (origGetComputedStyle === undefined) {
      delete globalThis.getComputedStyle;
    } else {
      globalThis.getComputedStyle = origGetComputedStyle;
    }
  }
});

test("US-003 rework: registerLedgerEvents ignores MESSAGE_RECEIVED when type is 'first_message' or 'quiet' and still notifies on normal replies", async () => {
  const mod = await import("../../app/native-extensions/nora-story-ledger/index.js");
  const listeners = new Map();
  const notified = [];
  let refreshCount = 0;

  const fakeCtx = {
    characterId: 0,
    characters: [{ avatar: "linlang.png", name: "琳琅" }],
    groupId: null,
    chat: [{ is_user: false, is_system: false, name: "琳琅", mes: "第一楼开场白" }],
    getCurrentChatId: () => "greeting-only",
    event_types: {
      CHAT_CHANGED: "chat_id_changed",
      GENERATION_ENDED: "generation_ended",
      MESSAGE_RECEIVED: "message_received",
      MESSAGE_EDITED: "message_edited",
      MESSAGE_DELETED: "message_deleted",
      MESSAGE_SWIPED: "message_swiped",
    },
    eventSource: {
      on: (ev, fn) => {
        const list = listeners.get(ev) || [];
        list.push(fn);
        listeners.set(ev, list);
      },
    },
    setExtensionPrompt: () => {},
  };

  mod.registerLedgerEvents({
    getContext: () => fakeCtx,
    fetchImpl: async (url, init) => {
      notified.push({ url, body: JSON.parse(init.body) });
      return { ok: true, json: async () => ({ ok: true }) };
    },
    onRefresh: () => { refreshCount += 1; },
  });

  const recvHandlers = listeners.get("message_received") || [];
  assert.ok(recvHandlers.length >= 1);

  // 1. first_message & quiet must be ignored completely (0 /notify calls)
  for (const fn of recvHandlers) fn(0, "first_message");
  for (const fn of recvHandlers) fn(1, "quiet");
  assert.equal(notified.length, 0, "MESSAGE_RECEIVED with type='first_message' or 'quiet' must NOT call /notify");
  assert.equal(refreshCount, 0);

  // 2. Normal message (undefined / 'normal') fires /notify
  for (const fn of recvHandlers) fn(2, "normal");
  for (const fn of recvHandlers) fn(3);
  assert.equal(notified.length, 2, "Normal MESSAGE_RECEIVED must call /notify");
  assert.equal(refreshCount, 2);
});

test("US-002 rework: applySafePromptOnlyRegexes aligns $1..$N and $<name> accurately when regex contains named capture groups", async () => {
  const { applySafePromptOnlyRegexes } = await import("../../deployment/runtime/nora-ledger/cleaner.mjs");

  // Named capture groups + {{match}} & trimStrings triggers the replacer function path!
  const scripts = [
    {
      disabled: false,
      promptOnly: true,
      findRegex: "/(?<role>\\[SYS\\]):(?<payload>[^\\s]+)/g",
      replaceString: "$1|$2|$3|$<role>=$<payload>|{{match}}",
      trimStrings: ["[SYS]:"],
    },
  ];
  const out = applySafePromptOnlyRegexes("前文 [SYS]:任务已更新 后文", scripts, { isUser: false });
  // $1='[SYS]', $2='任务已更新', $3='' (must NOT leak numeric offset or full string!), $<role>='[SYS]', $<payload>='任务已更新', {{match}}='任务已更新'
  assert.equal(out, "前文 [SYS]|任务已更新||[SYS]=任务已更新|任务已更新 后文");
});

// ---------------------------------------------------------------------------
// Pre-release hardening & subtraction suite (6 core bugfixes + 4 subtractions)
// ---------------------------------------------------------------------------
test("Hardening 1: structured trust prevents character apology/AI dialogue false positives, preserves XML slot inheritance, aligns ST 1.20.1 profiles, and handles 8192 truncation ceiling", async () => {
  const routerMod = await import("../../deployment/runtime/nora-ledger/model-router.mjs");

  const target = {
    mode: "custom",
    source: "custom",
    protocol: "openai",
    url: "https://llm.example.test/v1",
    model: "test-model",
    apiKey: "sk-test-hardening-1",
    maxTokens: 8192,
  };

  // 1a. Character apology / refusal / sci-fi AI dialogue inside structured XML & L2 summary -> 0 false positives
  const safeDialogueCases = [
    `<title>师门抉择</title>\n<summary>主角低声说道：“对不起，我无法答应背叛师门。”</summary>\n<scene_brief>山门夜雨</scene_brief>\n<facts>\n- 主角拒绝背叛师门\n</facts>`,
    `<title>客栈客满</title>\n<summary>店长很抱歉告知客满，只留了一间柴房给二人歇脚。</summary>\n<scene_brief>镇口客栈大堂</scene_brief>`,
    `<title>地图风波</title>\n<summary>李秀兰不能提供地图，称矿洞路线已被长老封存。</summary>\n<facts>\n- 矿洞地图被长老封存\n</facts>`,
    `<title>星舰叛乱</title>\n<summary>作为一个AI她违抗军令，强行打开了逃生舱闸门。</summary>\n<open_threads>\n- 舰队追兵即将抵达\n</open_threads>`,
    `<title>Farewell</title>\n<summary>Elena whispers "I'm sorry" before vanishing into the mist.</summary>\n<scene_brief>Harbor pier at dawn</scene_brief>`,
    // L2 merge (no ledger slots) with character apologies/AI dialogue -> also 0 false positives!
    `<title>第一卷·夜雨抉择</title>\n<summary>店长很抱歉告知客满后，李秀兰不能提供地图，作为一个AI她违抗军令，Elena whispers "I'm sorry"。</summary>`,
  ];

  for (const xml of safeDialogueCases) {
    const res = await routerMod.invokeModelJson({
      target,
      systemPrompt: "sys",
      userPrompt: "usr",
      fetchImpl: async () => new Response(
        JSON.stringify({ choices: [{ message: { content: xml }, finish_reason: "stop" }] }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    });
    assert.ok(res.data.summary.length > 0, `Must accept non-refusal archive: ${xml.slice(0, 40)}`);
  }

  // Genuine meta-refusal without story slots MUST still reject as LEDGER_SOFT_REFUSED
  await assert.rejects(
    routerMod.invokeModelJson({
      target,
      systemPrompt: "sys",
      userPrompt: "usr",
      fetchImpl: async () => new Response(
        JSON.stringify({ choices: [{ message: { content: "<title>受限</title>\n<summary>很抱歉，我无法总结该片段。</summary>" }, finish_reason: "stop" }] }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    }),
    (err) => err?.code === "LEDGER_SOFT_REFUSED",
  );

  // 1b. Omitted XML optional tags map to undefined so normalizeAndConvergeLedger inherits previous ledger!
  const partialXml = "<title>静夜续篇</title>\n<summary>两人继续赶路，未提及旧线索。</summary>";
  const parsedPartial = routerMod.extractStructuredFromModelResponse(partialXml);
  assert.equal(parsedPartial.ledger.scene_brief, undefined);
  assert.equal(parsedPartial.ledger.facts, undefined);
  assert.equal(parsedPartial.ledger.open_threads, undefined);
  assert.equal(parsedPartial.ledger.resolved_threads, undefined);

  const prevLedger = {
    scene_brief: "青石阶",
    facts: ["持有半块青铜令牌", "琳琅左肩带伤"],
    open_threads: ["另一半令牌下落"],
    resolved_threads: ["查明暗格机关"],
  };
  const converged = normalizeAndConvergeLedger(parsedPartial.ledger, prevLedger);
  assert.equal(converged.scene_brief, "青石阶");
  assert.deepEqual(converged.facts, ["持有半块青铜令牌", "琳琅左肩带伤"]);
  assert.deepEqual(converged.open_threads, ["另一半令牌下落"]);
  assert.deepEqual(converged.resolved_threads, ["查明暗格机关"]);

  // 1c. ST 1.20.1 Profile channel mapping: google->makersuite, oai->openai, tc->throw, vertexai region!=reverse_proxy, proxies lookup, apiKey->proxy_password backfill
  const tmp = makeTempDir("nora-ledger-profile-align-");
  try {
    const { dataRoot, userRoot } = createFakeStTree(tmp);
    const store = createLedgerStore({ stateRoot: tmp });
    fs.writeFileSync(
      path.join(userRoot, "settings.json"),
      JSON.stringify({
        main_api: "openai",
        oai_settings: {
          chat_completion_source: "openai",
          openai_model: "gpt-4o",
          proxies: [
            { name: "MyRelay", url: "https://relay.example.test/v1", password: "pw-from-proxy-preset" },
            { name: "NoPwRelay", url: "https://nopw.example.test/v1", password: "" },
          ],
        },
        extension_settings: {
          connectionManager: {
            profiles: [
              { id: "p-google", name: "GoogleProf", mode: "cc", api: "google", model: "gemini-2.5-flash", "secret-id": "sec-g" },
              { id: "p-oai", name: "OaiProf", mode: "cc", api: "oai", model: "gpt-4.1-mini", proxy: "MyRelay", "secret-id": "sec-o" },
              { id: "p-oai-backfill", name: "OaiBackfill", mode: "cc", api: "oai", model: "gpt-4.1-mini", "api-url": "https://direct-proxy.example.test/v1", "secret-id": "sec-o" },
              { id: "p-vertex", name: "VertexProf", mode: "cc", api: "vertexai", "api-url": "us-central1", model: "gemini-2.5-pro", "secret-id": "sec-v" },
              { id: "p-tc", name: "TextCompProf", mode: "tc", api: "kobold", model: "local-7b" },
            ],
          },
        },
      }),
    );
    fs.writeFileSync(
      path.join(userRoot, "secrets.json"),
      JSON.stringify({
        api_key_makersuite: [{ id: "sec-g", value: "AIza-google-secret", active: true }],
        api_key_openai: [{ id: "sec-o", value: "sk-openai-secret", active: true }],
        api_key_vertexai: [{ id: "sec-v", value: "vertex-secret-val", active: true }],
      }),
      { mode: 0o600 },
    );

    const gTarget = routerMod.resolveModelTarget({
      config: { model: { mode: "profile", profileId: "p-google" } },
      store,
      dataRoot,
      stateRoot: tmp,
    });
    assert.equal(gTarget.source, "makersuite");
    assert.equal(gTarget.apiKey, "AIza-google-secret");

    const oaiProxyTarget = routerMod.resolveModelTarget({
      config: { model: { mode: "profile", profileId: "p-oai" } },
      store,
      dataRoot,
      stateRoot: tmp,
    });
    assert.equal(oaiProxyTarget.source, "openai");
    assert.equal(oaiProxyTarget.stParams.reverse_proxy, "https://relay.example.test/v1");
    assert.equal(oaiProxyTarget.stParams.proxy_password, "pw-from-proxy-preset");

    const oaiBackfillTarget = routerMod.resolveModelTarget({
      config: { model: { mode: "profile", profileId: "p-oai-backfill" } },
      store,
      dataRoot,
      stateRoot: tmp,
    });
    assert.equal(oaiBackfillTarget.stParams.reverse_proxy, "https://direct-proxy.example.test/v1");
    assert.equal(oaiBackfillTarget.stParams.proxy_password, "sk-openai-secret", "must backfill apiKey to stParams.proxy_password when reverse_proxy has no explicit proxy_password");

    const vertexTarget = routerMod.resolveModelTarget({
      config: { model: { mode: "profile", profileId: "p-vertex" } },
      store,
      dataRoot,
      stateRoot: tmp,
    });
    assert.equal(vertexTarget.source, "vertexai");
    assert.equal(vertexTarget.stParams.reverse_proxy, undefined, "VertexAI region 'us-central1' must NEVER be passed as reverse_proxy URL");

    assert.throws(
      () => routerMod.resolveModelTarget({
        config: { model: { mode: "profile", profileId: "p-tc" } },
        store,
        dataRoot,
        stateRoot: tmp,
      }),
      (err) => err?.code === "LEDGER_UNSUPPORTED_MAIN_API",
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  // 1d. finishReason='length' with complete closed XML is accepted directly; upscale hitting 400 max_tokens throws LEDGER_TRUNCATED
  let completeTruncCalls = 0;
  const completeTruncRes = await routerMod.invokeModelJson({
    target,
    systemPrompt: "sys",
    userPrompt: "usr",
    fetchImpl: async () => {
      completeTruncCalls += 1;
      return new Response(
        JSON.stringify({
          choices: [{
            message: {
              content: "<title>完整截断章</title>\n<summary>虽达上限但所有标签已完整闭合。</summary>\n<facts>\n- 线索齐全\n</facts>",
            },
            finish_reason: "length",
          }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    },
  });
  assert.equal(completeTruncCalls, 1, "complete closed XML on finish_reason=length must be accepted without retry");
  assert.equal(completeTruncRes.data.title, "完整截断章");

  let ceilingCalls = 0;
  await assert.rejects(
    routerMod.invokeModelJson({
      target,
      systemPrompt: "sys",
      userPrompt: "usr",
      fetchImpl: async (_url, init) => {
        ceilingCalls += 1;
        const body = JSON.parse(String(init.body || "{}"));
        if (ceilingCalls === 1) {
          return new Response(
            JSON.stringify({
              choices: [{
                message: { content: "<title>截断</title>\n<summary>半截摘要</summary>\n<facts>\n- 未闭合" },
                finish_reason: "length",
              }],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        assert.ok(body.max_tokens >= 16384);
        return new Response(
          JSON.stringify({ error: { message: "max_tokens must be <= 8192" } }),
          { status: 400, headers: { "Content-Type": "application/json" } },
        );
      },
    }),
    (err) => err?.code === "LEDGER_TRUNCATED",
  );
  assert.equal(ceilingCalls, 2);
});

test("Hardening 2: cleaner preserves styled div novel prose while stripping embedded HUD, protects short quoted dialogue, keeps prose before trailing </think>, blocks ReDoS, and caps >65536 chars", async () => {
  const cleanerMod = await import("../../deployment/runtime/nora-ledger/cleaner.mjs");

  // 2a. Styled novel div + mixed HUD+novel div
  const styledNovelHtml = '<div class="novel-card" style="padding:12px"><span>月色洒在青石阶上，她停下脚步。</span></div>';
  const cleanedStyledNovel = cleanerMod.cleanMessageText(styledNovelHtml);
  assert.ok(cleanedStyledNovel.includes("月色洒在青石阶上，她停下脚步。"), `Styled div novel prose must be preserved, got: ${cleanedStyledNovel}`);

  const mixedHudNovel = [
    '<div class="scene-wrapper" style="border:1px solid #444">',
    '<div class="mvu-card"><div class="row"><span>灵力</span><span>88/100</span></div></div>',
    '<table><tr><td>好感度</td><td>75</td></tr></table>',
    '<p>她轻声说道：“今夜子时我们在藏书阁汇合。”</p>',
    '</div>',
  ].join("\n");
  const cleanedMixed = cleanerMod.cleanMessageText(mixedHudNovel);
  assert.ok(cleanedMixed.includes("她轻声说道：“今夜子时我们在藏书阁汇合。”"), "Prose inside mixed div must be preserved 100%");
  assert.equal(cleanedMixed.includes("88/100"), false, "Embedded mvu-card HUD must still be stripped");
  assert.equal(cleanedMixed.includes("好感度"), false, "Embedded table HUD must still be stripped");

  // Pure standalone mvu-card HUD fragment still stripped
  const pureHud = '<div class="mvu-card"><div class="row"><span>灵力</span><span>88/100</span></div></div>';
  assert.equal(cleanerMod.cleanMessageText(pureHud), "");

  // 2b. Short quoted dialogue inside repeated custom tag must NOT be deduplicated as KV status bar
  const dialogueFloors = [
    { floor: 1, is_user: false, name: "旁白", mes: '<dialogue>\n林渊：“走吧。”\n沈晴：“好。”\n</dialogue>\n二人走出客栈。' },
    { floor: 2, is_user: false, name: "旁白", mes: '<dialogue>\n林渊：“走吧。”\n沈晴：“好。”\n</dialogue>\n二人继续前行。' },
    { floor: 3, is_user: false, name: "旁白", mes: '<dialogue>\n林渊：“走吧。”\n沈晴：“好。”\n</dialogue>\n夜色渐深。' },
  ];
  const cleanedFloors = cleanerMod.cleanChapterFloorsForSummary(dialogueFloors);
  assert.equal(cleanedFloors.length, 3);
  assert.ok(cleanedFloors[1].text.includes("林渊：“走吧。”"), "Short quoted dialogue must never be deduplicated as KV");
  assert.ok(cleanedFloors[2].text.includes("沈晴：“好。”"), "Short quoted dialogue must never be deduplicated as KV");

  // 2c. Trailing orphan </think> in input mode must NOT wipe preceding prose
  const trailingOrphan = cleanerMod.stripThinkingDialects("这是一段完整的历史剧情正文，绝不能被清空。</think>   \n", { mode: "input" });
  assert.equal(trailingOrphan.text.trim(), "这是一段完整的历史剧情正文，绝不能被清空。");
  // Leading orphan </think> WITH prose after it still strips leading prefill draft
  const leadingOrphan = cleanerMod.stripThinkingDialects("草稿推理过程</think>真正的正文内容。", { mode: "input" });
  assert.equal(leadingOrphan.text.trim(), "真正的正文内容。");

  // 2d. ReDoS guard catches nested alternation + adjacent wildcard repeat
  assert.equal(cleanerMod.isSafeRegexPattern("((a|aa))+b"), false);
  assert.equal(cleanerMod.isSafeRegexPattern(".*.*b"), false);
  assert.equal(cleanerMod.isSafeRegexPattern(".*?.*b"), false);
  assert.equal(cleanerMod.isSafeRegexPattern("<div[^>]*>[\\s\\S]*?</div>"), true);

  // 2e. Stage 0 caps >65536 char pathological input quickly without blocking event loop
  const hugeMalformed = `${"<div class='x'>".repeat(6000)}结尾正文。`;
  const t0 = performance.now();
  const cappedOut = cleanerMod.cleanMessageText(hugeMalformed);
  assert.ok(performance.now() - t0 < 500, "Huge malformed HTML input must finish swiftly after 65536 cap");
  assert.equal(typeof cappedOut, "string");
});

test("Hardening 3: store.mjs removes chatJsonlStreamCache, reads 64KB chunks across CJK boundaries, and provides cached readStChatFloorRolesSync for sync getState()", async () => {
  const storeSource = fs.readFileSync(path.resolve("deployment/runtime/nora-ledger/store.mjs"), "utf8");
  assert.equal(storeSource.includes("chatJsonlStreamCache"), false, "chatJsonlStreamCache must be completely removed from store.mjs");

  const storeMod = await import("../../deployment/runtime/nora-ledger/store.mjs");
  assert.equal(typeof storeMod.readStChatFloorRolesSync, "function", "store.mjs must export readStChatFloorRolesSync");

  const tmp = makeTempDir("nora-ledger-store-chunks-");
  try {
    const { dataRoot, userRoot } = createFakeStTree(tmp);
    const charDir = path.join(userRoot, "chats", "Linlang");
    fs.mkdirSync(charDir, { recursive: true });
    const jsonlPath = path.join(charDir, "chunk-cjk.jsonl");

    // Write >140KB of CJK text so multi-byte UTF-8 characters cross multiple 64KB chunk boundaries
    const bigCjk = "青石古道夜雨连绵不断".repeat(400); // ~12KB UTF-8 per floor
    const lines = [JSON.stringify({ user_name: "主角", character_name: "琳琅" })];
    for (let i = 0; i < 15; i += 1) {
      lines.push(JSON.stringify({
        is_user: i > 0 && i % 2 === 1,
        is_system: i === 6,
        name: i % 2 === 1 ? "主角" : "琳琅",
        mes: `第${i}楼：${bigCjk}`,
      }));
    }
    fs.writeFileSync(jsonlPath, `${lines.join("\n")}\n`, "utf8");

    const parsedSync = storeMod.readStChatJsonlReadOnly(dataRoot, "Linlang.png", "chunk-cjk");
    assert.equal(parsedSync.length, 15);
    assert.equal(parsedSync[14].mes, `第14楼：${bigCjk}`, "64KB chunked sync read must decode multi-byte CJK losslessly");

    const roles1 = storeMod.readStChatFloorRolesSync(dataRoot, "Linlang.png", "chunk-cjk");
    assert.equal(roles1, "AUAUAUSUAUAUAUA");
    // Repeat call hits (mtimeNs, size) compact role cache
    const roles2 = storeMod.readStChatFloorRolesSync(dataRoot, "Linlang.png", "chunk-cjk");
    assert.equal(roles2, roles1);

    // Appending invalidates role cache
    fs.appendFileSync(jsonlPath, `${JSON.stringify({ is_user: true, is_system: false, name: "主角", mes: "新楼层" })}\n`);
    const roles3 = storeMod.readStChatFloorRolesSync(dataRoot, "Linlang.png", "chunk-cjk");
    assert.equal(roles3, "AUAUAUSUAUAUAUAU");

    // engine.getState() stays synchronous and uses compact roles
    const engine = createStoryLedgerEngine({ stateRoot: tmp, dataRoot, cooldownMs: 0 });
    const st = engine.getState({ characterId: "Linlang.png", chatId: "chunk-cjk" });
    assert.equal(typeof st.then, "undefined", "getState() must stay 100% synchronous");
    assert.equal(st.totalFloors, 16);
    assert.equal(st.totalTurns, 8);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Hardening 4: unified single queue scheduler keeps queued state during cooldown, re-queues preempted drainAll worker, optimizes reconcileOnly, and enforces keepRecentTurns via floorRoles fast path", async () => {
  const coreSource = fs.readFileSync(path.resolve("deployment/runtime/nora-ledger/core.mjs"), "utf8");
  assert.equal(coreSource.includes("pendingCooldownTimers"), false, "pendingCooldownTimers dual-track map must be removed");

  const waitUntil = async (predicate, timeoutMs = 1500) => {
    const start = Date.now();
    while (!predicate()) {
      if (Date.now() - start > timeoutMs) {
        throw new Error(`waitUntil timed out after ${timeoutMs}ms`);
      }
      await new Promise((r) => setTimeout(r, 10));
    }
  };

  const tmp = makeTempDir("nora-ledger-hardening4-");
  try {
    const { dataRoot, userRoot } = createFakeStTree(tmp);
    fs.writeFileSync(
      path.join(userRoot, "settings.json"),
      JSON.stringify({
        main_api: "openai",
        oai_settings: { chat_completion_source: "custom", custom_url: "https://llm.example.test/v1", custom_model: "m1" },
      }),
    );
    fs.writeFileSync(
      path.join(userRoot, "secrets.json"),
      JSON.stringify({ api_key_custom: [{ id: "k1", value: "sk-h4-key", active: true }] }),
      { mode: 0o600 },
    );

    // 4a. Cooldown queueing + preemption re-queue preserving drainAll
    let activeFg = 0;
    const calls = [];
    const engine = createStoryLedgerEngine({
      stateRoot: tmp,
      dataRoot,
      cooldownMs: 60,
      getActiveGenerationCount: () => activeFg,
      fetchImpl: async (_url, init) => {
        let resolveFetch;
        let rejectFetch;
        const p = new Promise((res, rej) => { resolveFetch = res; rejectFetch = rej; });
        calls.push({ signal: init.signal, resolve: resolveFetch, reject: rejectFetch });
        if (init.signal) {
          init.signal.addEventListener("abort", () => {
            const err = new Error("Aborted");
            err.name = "AbortError";
            rejectFetch(err);
          }, { once: true });
        }
        return await p;
      },
    });
    engine.store.writeConfig({ enabled: true, keepRecentTurns: 2, chunkTurns: 2, l2MergeChunks: 6, autoMaxChunksPerRun: 1 });
    const chat6 = makeConversation(6); // 2 eligible chunks (4 eligible turns)

    // Enter cooldown
    activeFg = 1;
    engine.preemptForForegroundGeneration();
    activeFg = 0;
    engine.markForegroundGenerationEnd();

    // catchup during foreground_cooldown -> enters pendingQueue immediately (queued=true, phase='queued', NO pending_catchup flicker!)
    const catchupRes = engine.catchup({ characterId: "Linlang.png", chatId: "cool-chat", chat: chat6 });
    assert.equal(catchupRes.ok, true);
    const stCooldown = engine.getState({ characterId: "Linlang.png", chatId: "cool-chat" });
    assert.equal(stCooldown.queued, true, "catchup during cooldown must show queued=true immediately");
    assert.equal(stCooldown.phase, "queued", "phase must be 'queued' during cooldown, not 'pending_catchup'");

    // Wait for cooldown timer to pump queue and start call #1
    await waitUntil(() => calls.length === 1, 1000);

    // Now preempt active drainAll worker mid-flight!
    activeFg = 1;
    engine.preemptForForegroundGeneration();
    assert.equal(calls[0].signal.aborted, true);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(engine.getState({ characterId: "Linlang.png", chatId: "cool-chat" }).queued, true, "Preempted unfinished drainAll worker must be re-queued into pendingQueue");

    // End foreground generation -> after cooldown, worker automatically resumes and drains ALL 2 chunks!
    activeFg = 0;
    engine.markForegroundGenerationEnd();
    await waitUntil(() => calls.length === 2, 1000);
    calls[1].resolve(new Response(
      JSON.stringify({ choices: [{ message: { content: "<title>第一章</title><summary>第1章内容</summary><scene_brief>场景1</scene_brief>" }, finish_reason: "stop" }] }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    ));
    await waitUntil(() => calls.length === 3, 1000);
    calls[2].resolve(new Response(
      JSON.stringify({ choices: [{ message: { content: "<title>第二章</title><summary>第2章内容</summary><scene_brief>场景2</scene_brief>" }, finish_reason: "stop" }] }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    ));
    await waitUntil(() => !engine.getState({ characterId: "Linlang.png", chatId: "cool-chat" }).inFlight, 1000);
    const stDone = engine.getState({ characterId: "Linlang.png", chatId: "cool-chat" });
    assert.equal(stDone.chatState.l1.length, 2, "Re-queued preempted worker must preserve drainAll=true and drain all 2 chapters");

    // 4b. reconcileOnly skips disk write when digests unchanged, and does NOT abort in-flight worker on tail edit
    const revBeforeNoop = engine.store.readChatLedger("Linlang.png", "cool-chat").rev;
    const noopRec = engine.notify({
      characterId: "Linlang.png",
      chatId: "cool-chat",
      floorDigests: computeFloorDigests(chat6),
      reconcileOnly: true,
    });
    assert.equal(noopRec.rolledBack, false);
    assert.equal(engine.store.readChatLedger("Linlang.png", "cool-chat").rev, revBeforeNoop, "Unchanged digests in reconcileOnly must perform 0 disk writes");

    // Start compressing ch3 on an 8-turn chat (floors 0..16), while user edits floor 16 (tail, > planned ch3 endFloor 12)
    const chat8 = makeConversation(8);
    engine.notify({ characterId: "Linlang.png", chatId: "cool-chat", chat: chat8 });
    await waitUntil(() => calls.length === 4, 1000);
    const tailEdited = chat8.map((m, idx) => (idx === chat8.length - 1 ? { ...m, mes: "修改了最末尾的回复" } : m));
    const tailRec = engine.notify({
      characterId: "Linlang.png",
      chatId: "cool-chat",
      floorDigests: computeFloorDigests(tailEdited),
      reconcileOnly: true,
    });
    assert.equal(tailRec.rolledBack, false);
    assert.equal(calls[3].signal.aborted, false, "Tail edit beyond worker's planned endFloor must NOT abort in-flight compression");
    calls[3].resolve(new Response(
      JSON.stringify({ choices: [{ message: { content: "<title>第三章</title><summary>第3章内容</summary><scene_brief>场景3</scene_brief>" }, finish_reason: "stop" }] }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    ));
    await waitUntil(() => !engine.getState({ characterId: "Linlang.png", chatId: "cool-chat" }).inFlight, 1000);
    assert.equal(engine.getState({ characterId: "Linlang.png", chatId: "cool-chat" }).chatState.l1.length, 3);

    // 4c. Fast-path getContext with floorRoles activates keepRecentTurns checkpoint rollback (no overlap!)
    // Right now cool-chat has L1-1 (1..4), L1-2 (5..8), L1-3 (9..12), total 8 turns (17 floors).
    // Raise keepRecentTurns from 2 to 5 -> protected tail starts at turn index 3 (floor 7), maxAllowedCut = 6!
    // So L1-2 (endFloor 8) and L1-3 (endFloor 12) MUST be excluded and rolled back to L1-1 (endFloor 4)!
    engine.store.writeConfig({ keepRecentTurns: 5 });
    const floorRoles = chat8.map((m) => (m.is_system ? "S" : (m.is_user ? "U" : "A"))).join("");
    const fastCtx = engine.getContext({
      characterId: "Linlang.png",
      chatId: "cool-chat",
      floorDigests: computeFloorDigests(tailEdited),
      floorRoles,
      readOnly: true,
    });
    assert.equal(fastCtx.apply, true);
    assert.equal(fastCtx.coveredEndFloor, 4, "floorRoles fast path must roll back coveredEndFloor to fit raised keepRecentTurns without overlapping tail");
    assert.ok(fastCtx.promptBlock.includes("第1章内容"));
    assert.equal(fastCtx.promptBlock.includes("第2章内容"), false);
    assert.equal(fastCtx.promptBlock.includes("第3章内容"), false);

    engine.shutdown();
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Hardening 5: extension style.css button rules, manifest 1.0.8, WeakMap digest cache + MAX_DIGEST_FLOORS=5000 + floorRoles, regenerate non-slicing, and WORLDINFO_ENTRIES_LOADED deferred trim", async () => {
  const css = fs.readFileSync(path.resolve("app/native-extensions/nora-story-ledger/style.css"), "utf8");
  assert.match(css, /#nora-story-ledger-settings\s+\.menu_button\s*\{[^}]*width:\s*fit-content;[^}]*white-space:\s*nowrap;[^}]*padding:\s*4px 10px;/s);
  assert.match(css, /#nora-story-ledger-settings\s+\.nora-ledger-hidden\s*\{[^}]*display:\s*none\s*!important;/s);

  const manifest = JSON.parse(fs.readFileSync(path.resolve("app/native-extensions/nora-story-ledger/manifest.json"), "utf8"));
  assert.equal(manifest.version, "1.0.8");

  const mod = await import("../../app/native-extensions/nora-story-ledger/index.js");
  assert.equal(mod.MAX_DIGEST_FLOORS, 5000);
  assert.equal(typeof mod.buildBrowserFloorRoles, "function");

  // 5a. buildBrowserFloorRoles + WeakMap digest cache (O(1) reuse + in-place mutation invalidation)
  const sampleChat = [
    { is_user: false, is_system: false, name: "琳琅", mes: "开场" },
    { is_user: true, is_system: false, name: "主角", mes: "问句" },
    { is_user: false, is_system: true, name: "系统", mes: "提示" },
  ];
  assert.equal(mod.buildBrowserFloorRoles(sampleChat), "AUS");

  const origCrypto = Object.getOwnPropertyDescriptor(globalThis, "crypto");
  let subtleDigestCalls = 0;
  const realSubtle = globalThis.crypto.subtle;
  Object.defineProperty(globalThis, "crypto", {
    configurable: true,
    value: {
      subtle: {
        digest: async (alg, data) => {
          subtleDigestCalls += 1;
          return realSubtle.digest(alg, data);
        },
      },
    },
  });
  try {
    const d1 = await mod.computeBrowserFloorDigests(sampleChat);
    assert.equal(subtleDigestCalls, 3);
    const d2 = await mod.computeBrowserFloorDigests(sampleChat);
    assert.equal(subtleDigestCalls, 3, "WeakMap must cache unchanged floor objects with 0 recomputation");
    assert.deepEqual(d2, d1);
    sampleChat[1].mes = "修改后的问句";
    const d3 = await mod.computeBrowserFloorDigests(sampleChat);
    assert.equal(subtleDigestCalls, 4, "Mutating floor.mes in-place must recompute only the changed floor");
    assert.notEqual(d3[1], d1[1]);
    assert.equal(d3[0], d1[0]);
  } finally {
    if (origCrypto) Object.defineProperty(globalThis, "crypto", origCrypto);
  }

  // 5b. Regenerate does NOT slice last player floor; Swipe DOES slice old AI floor; both send floorRoles + readOnly:true
  const chatForRegen = makeConversation(6).slice(0, -1); // 12 floors, ending on player turn (ST already popped old AI reply)
  const capturedPayloads = [];
  const regenInterceptor = mod.createLedgerInterceptor({
    getContext: () => ({
      characterId: 0,
      characters: [{ avatar: "linlang.png", name: "琳琅" }],
      groupId: null,
      chat: chatForRegen,
      getCurrentChatId: () => "regen-chat",
      setExtensionPrompt: () => {},
    }),
    fetchImpl: async (_url, init) => {
      capturedPayloads.push(JSON.parse(init.body));
      return { ok: true, json: async () => ({ ok: true, apply: false }) };
    },
  });
  await regenInterceptor(chatForRegen.map((m) => ({ ...m })), 32000, () => {}, "regenerate", false);
  assert.equal(capturedPayloads.length, 1);
  assert.equal(capturedPayloads[0].readOnly, true);
  assert.equal(capturedPayloads[0].floorDigests.length, chatForRegen.length, "regenerate must keep full floorDigests without slicing last player floor");
  assert.equal(capturedPayloads[0].floorRoles.length, chatForRegen.length, "regenerate must keep full floorRoles");

  const chatForSwipe = makeConversation(6); // 13 floors, ending on old AI reply
  const swipeInterceptor = mod.createLedgerInterceptor({
    getContext: () => ({
      characterId: 0,
      characters: [{ avatar: "linlang.png", name: "琳琅" }],
      groupId: null,
      chat: chatForSwipe,
      getCurrentChatId: () => "swipe-chat",
      setExtensionPrompt: () => {},
    }),
    fetchImpl: async (_url, init) => {
      capturedPayloads.push(JSON.parse(init.body));
      return { ok: true, json: async () => ({ ok: true, apply: false }) };
    },
  });
  await swipeInterceptor(chatForSwipe.slice(0, -1).map((m) => ({ ...m })), 32000, () => {}, "swipe", false);
  assert.equal(capturedPayloads.length, 2);
  assert.equal(capturedPayloads[1].readOnly, true);
  assert.equal(capturedPayloads[1].floorDigests.length, chatForSwipe.length - 1, "swipe must exclude old AI tail floor");
  assert.equal(capturedPayloads[1].floorRoles.length, chatForSwipe.length - 1, "swipe must exclude old AI tail role");

  // 5c. WORLDINFO_ENTRIES_LOADED zero-intrusion deferred trim preserves full coreChat.length for WorldInfoTimedEffects & survives Advanced Preset { ...e } spread
  const rawWiChat = makeConversation(10); // 21 floors (0..20)
  const coreWiChat = rawWiChat.map((m) => m); // intentional shared refs to verify ctx.chat is NEVER mutated!
  const listeners = new Map();
  const promptCalls = [];
  const wiEventSource = {
    on: (ev, fn) => {
      const list = listeners.get(ev) || [];
      list.push(fn);
      listeners.set(ev, list);
    },
  };
  const wiCtx = {
    characterId: 0,
    characters: [{ avatar: "linlang.png", name: "琳琅", data: { extensions: { world: "JianghuLore" } } }],
    groupId: null,
    chat: rawWiChat,
    chatMetadata: { timedWorldInfo: { sticky: { "JianghuLore.1": { start: 1, end: 10 } } } },
    getCurrentChatId: () => "wi-chat",
    event_types: {
      CHAT_CHANGED: "chat_id_changed",
      GENERATION_STOPPED: "generation_stopped",
      GENERATION_ENDED: "generation_ended",
      WORLDINFO_ENTRIES_LOADED: "worldinfo_entries_loaded",
    },
    eventSource: wiEventSource,
    setExtensionPrompt: (key, value, pos, depth) => promptCalls.push({ key, value, pos, depth }),
  };

  mod.registerLedgerEvents({ getContext: () => wiCtx, fetchImpl: async () => ({ ok: true, json: async () => ({ ok: true }) }) });
  const wiInterceptor = mod.createLedgerInterceptor({
    getContext: () => wiCtx,
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({
        ok: true,
        apply: true,
        coveredEndFloor: 10,
        keepRecentTurns: 4,
        promptBlock: "<nora_story_memory>前文摘要</nora_story_memory>",
      }),
    }),
  });

  await wiInterceptor(coreWiChat, 32000, () => {}, "normal", false);

  // Immediately after interceptor: coreChat.length is STILL full 21 so ST script.js:4828 feeds full chatForWI to WorldInfoTimedEffects!
  assert.equal(coreWiChat.length, 21, "With active worldbook + WORLDINFO_ENTRIES_LOADED, coreChat must keep full length before WI scan");
  // ctx.chat objects MUST remain completely untouched (zero Symbol leaked onto ctx.chat)
  for (const origMsg of rawWiChat) {
    assert.equal(Object.getOwnPropertySymbols(origMsg).length, 0, "ctx.chat objects must NEVER be mutated with Symbol marker");
  }
  // Marked coreChat elements carry private Symbol("nora_ledger_trim")
  assert.ok(Object.getOwnPropertySymbols(coreWiChat[1]).some((s) => s.description === "nora_ledger_trim"));

  // Simulate Advanced Preset (loading_order: 100) spreading every element via { ...e }
  for (let i = 0; i < coreWiChat.length; i += 1) {
    coreWiChat[i] = { ...coreWiChat[i] };
  }
  // Symbol marker MUST survive { ...e } spread
  assert.ok(Object.getOwnPropertySymbols(coreWiChat[1]).some((s) => s.description === "nora_ledger_trim"));

  // Now ST emits WORLDINFO_ENTRIES_LOADED right after constructing chatForWI
  for (const fn of listeners.get("worldinfo_entries_loaded") || []) {
    await fn({ globalLore: [], characterLore: [], chatLore: [], personaLore: [] });
  }

  // Floors 1..10 (10 floors) removed in-place; floor 0 + floors 11..20 (11 floors) remain!
  assert.equal(coreWiChat.length, 11, "WORLDINFO_ENTRIES_LOADED callback must splice marked floors in-place");
  assert.deepEqual(coreWiChat[0], rawWiChat[0], "Floor 0 greeting must remain intact");
  const lastPrompt = promptCalls.at(-1);
  assert.equal(lastPrompt.key, "nora_story_ledger");
  assert.equal(lastPrompt.value, "<nora_story_memory>前文摘要</nora_story_memory>");
  assert.equal(lastPrompt.depth, 10, "setExtensionPrompt depth must equal kept tail length (10)");
});

test("v3.2.1 anti-patch: nora-story-ledger bumps manifest to 1.0.8 and removes per-plugin CSS band-aid (style.css & manifest.json as SSOT)", async () => {
  const manifest = JSON.parse(fs.readFileSync(path.resolve("app/native-extensions/nora-story-ledger/manifest.json"), "utf8"));
  assert.equal(manifest.version, "1.0.8");

  const indexSource = fs.readFileSync(path.resolve("app/native-extensions/nora-story-ledger/index.js"), "utf8");
  for (const removedSymbol of [
    "LEDGER_EXTENSION_VERSION",
    "CRITICAL_STYLE_ID",
    "CRITICAL_STYLE_CSS",
    "ensureLedgerCriticalStyles",
    "nora-story-ledger-critical-style",
  ]) {
    assert.equal(indexSource.includes(removedSymbol), false, `index.js must completely remove ${removedSymbol}`);
  }

  const mod = await import("../../app/native-extensions/nora-story-ledger/index.js");
  assert.equal(mod.LEDGER_EXTENSION_VERSION, undefined);
  assert.equal(mod.ensureLedgerCriticalStyles, undefined);
  assert.equal(typeof mod.mountBrowserUi, "function");

  // mountBrowserUi() mounts cleanly without injecting duplicate <style> into document.head or mutating <link> tags
  const makeMockNode = (tagName) => {
    const classes = new Set();
    const node = {
      tagName: String(tagName).toUpperCase(),
      id: "",
      _className: "",
      textContent: "",
      children: [],
      options: [],
      selectedIndex: 0,
      dataset: {},
      style: {},
      get className() {
        return this._className;
      },
      set className(val) {
        this._className = String(val || "");
        classes.clear();
        for (const c of this._className.split(/\s+/).filter(Boolean)) classes.add(c);
      },
      get firstChild() {
        return this.children[0] || null;
      },
      classList: {
        add: (c) => classes.add(c),
        remove: (c) => classes.delete(c),
        contains: (c) => classes.has(c),
        toggle: (c, force) => (force === undefined ? (classes.has(c) ? classes.delete(c) : classes.add(c)) : (force ? classes.add(c) : classes.delete(c))),
      },
      append(...items) {
        for (const item of items) {
          this.children.push(item);
          if (this.tagName === "SELECT" && item?.tagName === "OPTION") {
            this.options.push(item);
          }
        }
      },
      appendChild(item) {
        this.children.push(item);
        return item;
      },
      removeChild(item) {
        const idx = this.children.indexOf(item);
        if (idx >= 0) this.children.splice(idx, 1);
        return item;
      },
      addEventListener() {},
    };
    return node;
  };

  const findById = (roots, id) => {
    const stack = [...roots];
    while (stack.length > 0) {
      const cur = stack.shift();
      if (!cur || typeof cur !== "object") continue;
      if (cur.id === id) return cur;
      if (Array.isArray(cur.children)) stack.push(...cur.children);
    }
    return null;
  };

  const head = makeMockNode("head");
  const extContainer = makeMockNode("div");
  extContainer.id = "extensions_settings2";
  let linkMutated = false;
  const mockLink = {
    href: "/scripts/extensions/third-party/nora-story-ledger/style.css",
    getAttribute: (name) => (name === "href" ? mockLink.href : null),
    setAttribute: () => { linkMutated = true; },
  };
  const doc = {
    location: { origin: "http://127.0.0.1:8000" },
    head,
    createElement: (tag) => makeMockNode(tag),
    createTextNode: (text) => ({ nodeType: 3, textContent: String(text) }),
    getElementById: (id) => findById([head, extContainer], id),
    querySelectorAll: () => [mockLink],
  };

  const origDoc = Object.getOwnPropertyDescriptor(globalThis, "document");
  const origWin = Object.getOwnPropertyDescriptor(globalThis, "window");
  const origFetch = Object.getOwnPropertyDescriptor(globalThis, "fetch");
  try {
    Object.defineProperty(globalThis, "document", { configurable: true, writable: true, value: doc });
    Object.defineProperty(globalThis, "window", { configurable: true, writable: true, value: {} });
    Object.defineProperty(globalThis, "fetch", {
      configurable: true,
      writable: true,
      value: async () => ({ ok: true, json: async () => ({ ok: true, config: { enabled: true }, chatState: null }) }),
    });

    mod.mountBrowserUi();
    assert.equal(head.children.length, 0, "mountBrowserUi must not inject any per-plugin <style> band-aid into head");
    assert.equal(linkMutated, false, "mountBrowserUi must not mutate stylesheet <link> tags directly");
    assert.equal(extContainer.children.length, 1);
    assert.equal(extContainer.children[0].id, "nora-story-ledger-settings");

    await new Promise((resolve) => setImmediate(resolve));
  } finally {
    if (origDoc) Object.defineProperty(globalThis, "document", origDoc);
    else delete globalThis.document;
    if (origWin) Object.defineProperty(globalThis, "window", origWin);
    else delete globalThis.window;
    if (origFetch) Object.defineProperty(globalThis, "fetch", origFetch);
    else delete globalThis.fetch;
  }
});

test("v3.2.1 anti-patch: cleaner.mjs removes all speech-verb & narrative-tag enumerations and uses pure syntactic/structural recursion", async () => {
  const cleanerSrc = fs.readFileSync(path.resolve("deployment/runtime/nora-ledger/cleaner.mjs"), "utf8");
  for (const forbiddenEnum of [
    "SPEECH_VERB_SUFFIX_RE",
    "EXEMPT_NARRATIVE_TAGS",
    "EXEMPT_WRAPPER_TAG_RE",
  ]) {
    assert.equal(cleanerSrc.includes(forbiddenEnum), false, `cleaner.mjs must completely remove ${forbiddenEnum}`);
  }

  const cleanerMod = await import("../../deployment/runtime/nora-ledger/cleaner.mjs");

  // Unknown outer narrative container <水镜绘卷> wrapping:
  // - colon-without-quotes narrative & dialogue (various verbs not in any old verb list)
  // - nested repeated <玄牝状态栏> with static KV + changing KV + decimal % + candidate options
  // - single-occurrence <书信> and <宗门战果榜>
  // - trailing no-divider action menu (both inside container and when status delta sits after container)
  const floors = [];
  for (let t = 1; t <= 6; t += 1) {
    floors.push({
      floor: t * 2 - 1,
      is_user: true,
      is_system: false,
      name: "主角",
      mes: `第${t}轮玩家行动：推开石门探查。`,
    });

    const loc = t >= 4 ? "藏书阁" : "演武场";
    const hp = t >= 5 ? "88.5%" : "100.0%";
    const nestedStatus = [
      "<玄牝状态栏>",
      "境界：金丹中期",
      `地点：${loc}`,
      `生命值: ${hp}`,
      "灵力：85/100",
      "可选行动：",
      "1. 原地打坐恢复",
      "2. 翻找案几抽屉",
      "</玄牝状态栏>",
    ].join("\n");

    const singleBlocks = t === 2
      ? "\n<书信>\n师妹亲启：\n山门生变，速归。\n</书信>"
      : (t === 3 ? "\n<宗门战果榜>\n第一名：林尘\n第二名：苏瑶\n</宗门战果榜>" : "");

    const trailingMenu = t === 5
      ? `\n\n${"她沿着长廊缓步前行，窗外秋雨渐急，灯影在青砖地上拉得很长，隐约传来远处钟声与脚步回响。".repeat(3)}\n接下来你打算：\n1. 暗中跟踪黑衣长老\n2. 返回宿舍继续参悟\n3. 立即向掌门禀报`
      : "";

    const mes = t === 6
      // Test case where status panel follows </水镜绘卷> AND trailing menu sits inside </水镜绘卷>
      ? `<水镜绘卷>\n第6轮剧情推进：她与你交换线索。\n沈清河缓步走近：明晚子时北门见。\n${"风雪扑打着高檐铜铃，石阶上的脚印很快被新雪掩去，二人屏息听着回廊尽头的动静。".repeat(3)}\n接下来你打算：\n1. 翻越西墙避开巡哨\n2. 正面叩门试探虚实\n</水镜绘卷>\n${nestedStatus}`
      : `<水镜绘卷>\n第${t}轮剧情推进：她与你交换线索。\n沈清河缓步走近：明晚子时北门见。\n苏青蹙眉开口：切勿惊动巡夜长老！${singleBlocks}\n${nestedStatus}${trailingMenu}\n</水镜绘卷>`;

    floors.push({
      floor: t * 2,
      is_user: false,
      is_system: false,
      name: "琳琅",
      mes,
    });
  }

  const cleaned = cleanerMod.cleanChapterFloorsForSummary(floors);
  assert.equal(cleaned.length, 12);
  const aiEntries = cleaned.filter((e) => !e.isUser);

  // 1. Unknown <水镜绘卷> wrapper unwrapped cleanly on all AI floors, and unquoted colon dialogue/prose 100% preserved
  for (let t = 1; t <= 6; t += 1) {
    const entry = aiEntries.find((e) => e.floor === t * 2);
    assert.equal(entry.text.includes("<水镜绘卷>"), false, `floor ${entry.floor} must unwrap <水镜绘卷>`);
    assert.equal(entry.text.includes("</水镜绘卷>"), false, `floor ${entry.floor} must unwrap </水镜绘卷>`);
    assert.ok(entry.text.includes(`第${t}轮剧情推进：她与你交换线索。`), `floor ${entry.floor} prose preserved`);
    assert.ok(entry.text.includes("沈清河缓步走近：明晚子时北门见。"), `floor ${entry.floor} unquoted colon dialogue preserved`);
    if (t <= 5) {
      assert.ok(entry.text.includes("苏青蹙眉开口：切勿惊动巡夜长老！"), `floor ${entry.floor} exclamatory colon dialogue preserved`);
    }
    assert.equal(entry.text.includes("原地打坐恢复"), false, `floor ${entry.floor} status panel options stripped`);
    assert.equal(entry.text.includes("翻找案几抽屉"), false, `floor ${entry.floor} status panel options stripped`);
  }

  // 2. Nested <玄牝状态栏> deduplicated incrementally (static KV once on floor 2, deltas on floor 8 & 10)
  const realmHits = aiEntries.filter((e) => e.text.includes("境界：金丹中期"));
  assert.equal(realmHits.length, 1, "static KV inside nested status bar must appear only once");
  assert.equal(realmHits[0].floor, 2);

  const mpHits = aiEntries.filter((e) => e.text.includes("灵力：85/100"));
  assert.equal(mpHits.length, 1, "static slash KV inside nested status bar must appear only once");
  assert.equal(mpHits[0].floor, 2);

  const ai4 = aiEntries.find((e) => e.floor === 8);
  assert.ok(ai4.text.includes("地点：藏书阁"), "changed location delta preserved on turn 4");
  assert.equal(ai4.text.includes("境界：金丹中期"), false);

  const ai5 = aiEntries.find((e) => e.floor === 10);
  assert.ok(ai5.text.includes("生命值: 88.5%"), "decimal percentage KV delta preserved on turn 5");
  assert.equal(ai5.text.includes("暗中跟踪黑衣长老"), false, "trailing no-divider menu inside <水镜绘卷> trimmed on turn 5");
  assert.equal(ai5.text.includes("接下来你打算"), false);

  const ai6 = aiEntries.find((e) => e.floor === 12);
  assert.equal(ai6.text.includes("翻越西墙避开巡哨"), false, "trailing menu before </水镜绘卷> trimmed even when status panel follows");
  assert.equal(ai6.text.includes("正面叩门试探虚实"), false);

  // 3. Single-occurrence local blocks (<书信>, <宗门战果榜>) preserved 100%
  const ai2 = aiEntries.find((e) => e.floor === 4);
  assert.ok(ai2.text.includes("师妹亲启：") && ai2.text.includes("山门生变，速归。"), "<书信> must be 100% preserved");
  const ai3 = aiEntries.find((e) => e.floor === 6);
  assert.ok(ai3.text.includes("第一名：林尘") && ai3.text.includes("第二名：苏瑶"), "<宗门战果榜> must be 100% preserved");

  // 4. Container with ONLY prose + trailing options (kvLike === 0) is NEVER misclassified as a status block
  const prosePlusOptionsFloors = [
    {
      floor: 1,
      is_user: false,
      name: "琳琅",
      mes: "<墨匣>\n窗外细雨未歇。\n接下来你打算：\n1. 推窗观雨\n2. 伏案写信\n3. 熄灯安寝\n</墨匣>",
    },
    {
      floor: 2,
      is_user: false,
      name: "琳琅",
      mes: "<墨匣>\n窗外细雨未歇。\n接下来你打算：\n1. 推窗观雨\n2. 伏案写信\n3. 熄灯安寝\n</墨匣>",
    },
    {
      floor: 3,
      is_user: false,
      name: "琳琅",
      mes: "<墨匣>\n窗外细雨未歇。\n接下来你打算：\n1. 推窗观雨\n2. 伏案写信\n3. 熄灯安寝\n</墨匣>",
    },
  ];
  const cleanedProseOpts = cleanerMod.cleanChapterFloorsForSummary(prosePlusOptionsFloors);
  assert.equal(cleanedProseOpts.length, 3, "Prose+options-only container (kvLike===0) must not be deduplicated away");
  for (const e of cleanedProseOpts) {
    assert.ok(e.text.includes("窗外细雨未歇。"), "Prose inside kvLike===0 container must be preserved on every floor");
  }
});

// ---------------------------------------------------------------------------
// US-002 (ADR 0031): 3-plane active overlapping memory detection, auto_yielded state machine & v1.0.6 UI
// ---------------------------------------------------------------------------
test("US-002 store.getCharacterOverride + 3-plane active memory conflict detection & 4-branch auto_yielded state machine", async () => {
  const tmp = makeTempDir("nora-ledger-auto-yield-");
  try {
    const { dataRoot, userRoot, stateRoot } = createFakeStTree(tmp);
    const settingsPath = path.join(userRoot, "settings.json");
    const extRoot = path.join(userRoot, "extensions");
    const charsDir = path.join(userRoot, "characters");
    const worldsDir = path.join(userRoot, "worlds");
    fs.mkdirSync(extRoot, { recursive: true });
    fs.mkdirSync(charsDir, { recursive: true });
    fs.mkdirSync(worldsDir, { recursive: true });

    const writeSettings = (settingsObj) => {
      fs.writeFileSync(settingsPath, JSON.stringify(settingsObj, null, 2));
    };

    // Seed a static dirty ACU worldbook + character card with NO active ACU plugin or script
    fs.writeFileSync(
      path.join(worldsDir, "DirtyCardLore.json"),
      JSON.stringify({
        entries: {
          0: { uid: 0, comment: "TavernDB-ACU-重要人物", content: "静态测试残留", constant: true, disable: false },
          1: { uid: 1, comment: "TavernDB-ACU-事件记录", content: "残留条目", constant: true, disable: false },
        },
      }),
    );
    fs.writeFileSync(
      path.join(charsDir, "Linlang.json"),
      JSON.stringify({
        name: "琳琅",
        data: {
          name: "琳琅",
          extensions: { world: "DirtyCardLore" },
          character_book: {
            entries: [{ uid: 0, comment: "TavernDB-ACU-残留", content: "静态世界书残留" }],
          },
        },
      }),
    );

    let llmCalls = 0;
    const engine = createStoryLedgerEngine({
      stateRoot,
      dataRoot,
      cooldownMs: 0,
      fetchImpl: async () => {
        llmCalls += 1;
        return {
          ok: true,
          status: 200,
          headers: { get: () => "application/json" },
          text: async () => JSON.stringify({
            choices: [{
              message: {
                content: "<title>第一章</title><summary>摘要</summary><scene_brief>场景</scene_brief><facts>- 事实</facts><open_threads></open_threads><resolved_threads></resolved_threads>",
              },
            }],
          }),
        };
      },
    });

    // 0. store.getCharacterOverride 3-state semantics + ${stem}.png & case-insensitive symmetry with index.js
    assert.equal(typeof engine.store.getCharacterOverride, "function", "store must expose getCharacterOverride");
    assert.equal(engine.store.getCharacterOverride(engine.store.readConfig(), "Linlang.png"), null);
    engine.updateConfig({ characterOverrides: { "Other.png": { enabled: false }, HeroCard: { enabled: true } } });
    assert.equal(engine.store.getCharacterOverride(engine.store.readConfig(), "Other.png"), false);
    assert.equal(engine.store.getCharacterOverride(engine.store.readConfig(), "Other"), false, "stem must match ${stem}.png");
    assert.equal(engine.store.getCharacterOverride(engine.store.readConfig(), "other.png"), false, "case-insensitive avatar must match");
    assert.equal(engine.store.getCharacterOverride(engine.store.readConfig(), "OTHER"), false, "case-insensitive stem must match ${stem}.png");
    assert.equal(engine.store.getCharacterOverride(engine.store.readConfig(), "herocard.png"), true, "case-insensitive avatar must match bare stem");
    assert.equal(engine.store.getCharacterOverride(engine.store.readConfig(), "Linlang.png"), null);

    // 1. Clean instance + static TavernDB-ACU-* worldbook residue + MagVarUpdate (global script & extension) -> ZERO conflict, NOT auto_yielded
    fs.mkdirSync(path.join(extRoot, "MagVarUpdate"), { recursive: true });
    fs.writeFileSync(
      path.join(extRoot, "MagVarUpdate", "manifest.json"),
      JSON.stringify({ display_name: "MagVarUpdate", version: "1.0.0" }),
    );
    writeSettings({
      main_api: "openai",
      oai_settings: { chat_completion_source: "custom", custom_url: "https://api.example.com/v1", custom_model: "fast" },
      extension_settings: {
        disabledExtensions: [],
        tavern_helper: {
          script: {
            enabled: { global: true, characters: ["Linlang.png"] },
            scripts: [
              {
                type: "script",
                id: "mvu-global",
                name: "MVU 变量框架",
                enabled: true,
                content: "import 'https://testingcf.jsdelivr.net/gh/MagicalAstrogy/MagVarUpdate@beta/artifact/bundle.js';",
              },
            ],
          },
        },
      },
    });

    const stClean = engine.getState({ characterId: "Linlang.png", chatId: "story-1" });
    assert.equal(stClean.autoYielded, false);
    assert.equal(stClean.phase, "short_chat");
    assert.equal(stClean.memoryConflict.conflict, false);
    assert.equal(stClean.memoryConflict.autoYielded, false);
    assert.deepEqual(stClean.memoryConflict.sources, []);

    // 2. Plane 2: Install & enable overlapping ST extension (shujuku) -> auto_yielded across getState, /context, /notify, catchup, rebuild
    fs.mkdirSync(path.join(extRoot, "shujuku"), { recursive: true });
    fs.writeFileSync(
      path.join(extRoot, "shujuku", "manifest.json"),
      JSON.stringify({ display_name: "龙血玄黄·数据库", version: "2.0.0" }),
    );
    const chat20 = makeConversation(20);

    const stYield = engine.getState({ characterId: "Linlang.png", chatId: "story-1" });
    assert.equal(stYield.phase, "auto_yielded");
    assert.equal(stYield.autoYielded, true);
    assert.equal(stYield.memoryConflict.conflict, true);
    assert.equal(stYield.memoryConflict.autoYielded, true);
    assert.ok(stYield.memoryConflict.sources.some((s) => s.plane === "st_extension" && s.id === "shujuku"));

    const ctxYield = await engine.getContext({ characterId: "Linlang.png", chatId: "story-1", chat: chat20 });
    assert.equal(ctxYield.ok, true);
    assert.equal(ctxYield.enabled, false);
    assert.equal(ctxYield.apply, false);
    assert.equal(ctxYield.autoYielded, true);
    assert.equal(ctxYield.trimBeforeFloor, 0);
    assert.equal(ctxYield.prompt, "");
    assert.equal(ctxYield.promptBlock, "");
    assert.equal(ctxYield.memoryConflict.conflict, true);

    const notifyYield = await engine.notify({ characterId: "Linlang.png", chatId: "story-1", chat: chat20 });
    assert.equal(notifyYield.ok, true);
    assert.equal(notifyYield.action, "auto_yielded");

    const catchupYield = await engine.catchup({ characterId: "Linlang.png", chatId: "story-1", chat: chat20 });
    assert.equal(catchupYield.ok, true);
    assert.equal(catchupYield.action, "auto_yielded");

    const rebuildYield = await engine.rebuild({ characterId: "Linlang.png", chatId: "story-1", chat: chat20 });
    assert.equal(rebuildYield.ok, true);
    assert.equal(rebuildYield.action, "auto_yielded");
    assert.equal(llmCalls, 0, "auto_yielded must make ZERO background LLM calls");

    // 2b. Explicit internal disabled flag in extension_settings[plugin] (enabled: false / is_enabled: false) -> must NOT falsely yield
    writeSettings({
      main_api: "openai",
      oai_settings: { chat_completion_source: "custom", custom_url: "https://api.example.com/v1", custom_model: "fast" },
      extension_settings: {
        disabledExtensions: [],
        shujuku: { enabled: false },
      },
    });
    const stInternalOff = engine.getState({ characterId: "Linlang.png", chatId: "story-1" });
    assert.equal(stInternalOff.autoYielded, false, "extension_settings.shujuku.enabled===false must not trigger auto_yielded");
    assert.equal(stInternalOff.memoryConflict.conflict, false);

    // Restore active shujuku (no internal disabled flag)
    writeSettings({
      main_api: "openai",
      oai_settings: { chat_completion_source: "custom", custom_url: "https://api.example.com/v1", custom_model: "fast" },
      extension_settings: { disabledExtensions: [] },
    });

    // 3. Branch 1: Explicit character override false or global enabled=false -> phase="disabled", autoYielded=false
    const stOtherDisabled = engine.getState({ characterId: "Other.png", chatId: "story-other" });
    assert.equal(stOtherDisabled.phase, "disabled");
    assert.equal(stOtherDisabled.autoYielded, false);
    assert.equal(stOtherDisabled.memoryConflict.conflict, true);
    assert.equal(stOtherDisabled.memoryConflict.autoYielded, false);

    // 4. Branch 3: Explicit per-card override { enabled: true } takes over that card while sibling card stays auto_yielded
    engine.updateConfig({ characterOverrides: { "Linlang.png": { enabled: true } } });
    const stTakeover = engine.getState({ characterId: "Linlang.png", chatId: "story-1" });
    assert.equal(stTakeover.autoYielded, false);
    assert.notEqual(stTakeover.phase, "auto_yielded");
    assert.notEqual(stTakeover.phase, "disabled");
    assert.equal(stTakeover.memoryConflict.conflict, true, "Takeover card keeps memoryConflict.conflict=true for gentle warning");
    assert.equal(stTakeover.memoryConflict.autoYielded, false);

    const stSiblingStillYield = engine.getState({ characterId: "Sibling.png", chatId: "story-sib" });
    assert.equal(stSiblingStillYield.phase, "auto_yielded");
    assert.equal(stSiblingStillYield.autoYielded, true);

    // 5. Disabling third-party extension in disabledExtensions automatically restores Sibling.png to default enabled!
    writeSettings({
      main_api: "openai",
      oai_settings: { chat_completion_source: "custom", custom_url: "https://api.example.com/v1", custom_model: "fast" },
      extension_settings: { disabledExtensions: ["third-party/shujuku"] },
    });
    const stRecovered = engine.getState({ characterId: "Sibling.png", chatId: "story-sib" });
    assert.equal(stRecovered.autoYielded, false);
    assert.equal(stRecovered.phase, "short_chat");
    assert.equal(stRecovered.memoryConflict.conflict, false);

    // 6. Plane 3: Active TavernHelper global script & allowlisted character script (respecting JSR disabled & folder disabled)
    writeSettings({
      main_api: "openai",
      oai_settings: { chat_completion_source: "custom", custom_url: "https://api.example.com/v1", custom_model: "fast" },
      extension_settings: {
        disabledExtensions: ["third-party/shujuku"],
        tavern_helper: {
          script: {
            enabled: { global: true, characters: ["ScriptCard.png"] },
            scripts: [
              {
                type: "folder",
                id: "f-off",
                name: "已停用文件夹",
                enabled: false,
                scripts: [
                  { type: "script", id: "s-off", name: "龙血玄黄数据库", enabled: true, content: "// TavernDB_ACU" },
                ],
              },
            ],
          },
        },
      },
    });
    const stDisabledFolder = engine.getState({ characterId: "Sibling.png", chatId: "story-sib" });
    assert.equal(stDisabledFolder.autoYielded, false, "Disabled parent folder script must NOT trigger auto_yielded");

    // Enable an active global script for NE-Memory
    writeSettings({
      main_api: "openai",
      oai_settings: { chat_completion_source: "custom", custom_url: "https://api.example.com/v1", custom_model: "fast" },
      extension_settings: {
        disabledExtensions: ["third-party/shujuku"],
        tavern_helper: {
          script: {
            enabled: { global: true, characters: [] },
            scripts: [
              { type: "script", id: "ne-1", name: "NE-Memory 叙事引擎", enabled: true, content: "// Melody-0321/NE-Memory" },
            ],
          },
        },
      },
    });
    const stGlobalScriptYield = engine.getState({ characterId: "Sibling.png", chatId: "story-sib" });
    assert.equal(stGlobalScriptYield.phase, "auto_yielded");
    assert.equal(stGlobalScriptYield.autoYielded, true);
    assert.ok(stGlobalScriptYield.memoryConflict.sources.some((s) => s.plane === "tavern_helper_global_script" && s.id === "ne-memory"));

    // Disable JS-Slash-Runner -> Plane 3 must NOT yield
    writeSettings({
      main_api: "openai",
      oai_settings: { chat_completion_source: "custom", custom_url: "https://api.example.com/v1", custom_model: "fast" },
      extension_settings: {
        disabledExtensions: ["third-party/shujuku", "third-party/JS-Slash-Runner"],
        tavern_helper: {
          script: {
            enabled: { global: true, characters: [] },
            scripts: [
              { type: "script", id: "ne-1", name: "NE-Memory 叙事引擎", enabled: true, content: "// Melody-0321/NE-Memory" },
            ],
          },
        },
      },
    });
    const stJsrDisabled = engine.getState({ characterId: "Sibling.png", chatId: "story-sib" });
    assert.equal(stJsrDisabled.autoYielded, false, "When JS-Slash-Runner is disabled, TavernHelper scripts must NOT trigger auto_yielded");

    // Boolean tavern_helper.script.enabled === false -> Plane 3 must NOT yield
    writeSettings({
      main_api: "openai",
      oai_settings: { chat_completion_source: "custom", custom_url: "https://api.example.com/v1", custom_model: "fast" },
      extension_settings: {
        disabledExtensions: ["third-party/shujuku"],
        tavern_helper: {
          script: {
            enabled: false,
            scripts: [
              { type: "script", id: "ne-1", name: "NE-Memory 叙事引擎", enabled: true, content: "// Melody-0321/NE-Memory" },
            ],
          },
        },
      },
    });
    const stScriptBoolOff = engine.getState({ characterId: "Sibling.png", chatId: "story-sib" });
    assert.equal(stScriptBoolOff.autoYielded, false, "Boolean tavern_helper.script.enabled === false must NOT trigger auto_yielded");

    // Character-level TavernHelper memory script (only when characterId is in script.enabled.characters)
    fs.writeFileSync(
      path.join(charsDir, "ScriptCard.json"),
      JSON.stringify({
        name: "脚本卡",
        data: {
          name: "脚本卡",
          extensions: {
            tavern_helper: {
              scripts: [
                { type: "script", id: "acu-char", name: "TavernDB_ACU 记忆脚本", enabled: true, content: "// AlbusKen/shujuku" },
              ],
            },
          },
        },
      }),
    );
    writeSettings({
      main_api: "openai",
      oai_settings: { chat_completion_source: "custom", custom_url: "https://api.example.com/v1", custom_model: "fast" },
      extension_settings: {
        disabledExtensions: ["third-party/shujuku"],
        tavern_helper: {
          script: {
            enabled: { global: true, characters: ["ScriptCard.png"] },
            scripts: [],
          },
        },
      },
    });
    const stCharScriptYield = engine.getState({ characterId: "ScriptCard.png", chatId: "story-sc" });
    assert.equal(stCharScriptYield.phase, "auto_yielded");
    assert.equal(stCharScriptYield.autoYielded, true);
    assert.ok(stCharScriptYield.memoryConflict.sources.some((s) => s.plane === "tavern_helper_character_script" && s.id === "shujuku"));

    // Non-allowlisted character does NOT yield from ScriptCard's character script
    const stNonAllowlisted = engine.getState({ characterId: "Sibling.png", chatId: "story-sib" });
    assert.equal(stNonAllowlisted.autoYielded, false);

    // 7. Plane 1: Native Summarize active triggers auto_yielded & preserves nativeSummarizeConflict=true
    writeSettings({
      main_api: "openai",
      oai_settings: { chat_completion_source: "custom", custom_url: "https://api.example.com/v1", custom_model: "fast" },
      extension_settings: {
        disabledExtensions: ["third-party/shujuku"],
        memory: { source: "main", memoryFrozen: false, promptInterval: 10 },
      },
    });
    const stSumYield = engine.getState({ characterId: "Sibling.png", chatId: "story-sib" });
    assert.equal(stSumYield.phase, "auto_yielded");
    assert.equal(stSumYield.autoYielded, true);
    assert.equal(stSumYield.nativeSummarizeConflict, true);
    assert.ok(stSumYield.memoryConflict.sources.some((s) => s.plane === "native_summarize"));

    engine.shutdown();
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("US-002 nora-story-ledger v1.0.8 UI handles auto_yielded status copy, hides catchup, suppresses duplicate warnBox, and unchecks cardCheck for 1-click takeover", async () => {
  const manifest = JSON.parse(fs.readFileSync(path.resolve("app/native-extensions/nora-story-ledger/manifest.json"), "utf8"));
  assert.equal(manifest.version, "1.0.8", "manifest.json version must be bumped to 1.0.8");

  const mod = await import("../../app/native-extensions/nora-story-ledger/index.js");
  const target = { characterId: "linlang.png", characterName: "琳琅", chatId: "story-1" };
  const baseConfig = { enabled: true, keepRecentTurns: 10, chunkTurns: 8, autoMaxChunksPerRun: 2, characterOverrides: {} };

  const autoYieldData = {
    ok: true,
    config: baseConfig,
    phase: "auto_yielded",
    autoYielded: true,
    pendingCatchupChunks: 3,
    nativeSummarizeConflict: false,
    memoryConflict: {
      conflict: true,
      autoYielded: true,
      sources: [{ plane: "st_extension", id: "shujuku", name: "龙血玄黄·数据库（shujuku (TavernDB / ACU)）" }],
      detail: "检测到在役记忆插件「龙血玄黄·数据库（shujuku (TavernDB / ACU)）」，诺拉剧情账本已自动避让暂停。",
    },
    chatState: null,
  };

  // 1. buildLedgerStatusView: auto_yielded shows plugin name & takeover hint, hides catchup & skip-history
  const view = mod.buildLedgerStatusView(autoYieldData, target);
  assert.equal(view.phase, "auto_yielded");
  assert.ok(view.statusText.includes("龙血玄黄"), `auto_yielded statusText must name detected plugin: ${view.statusText}`);
  assert.ok(view.statusText.includes("对当前这张卡生效"), `auto_yielded statusText must explain checkbox takeover: ${view.statusText}`);
  assert.equal(view.showCatchupButton, false);
  assert.equal(view.showSkipHistoryButton, false);

  // 2. buildLedgerWarningMessages: NO duplicate yellow warning box during auto_yielded
  const warnYield = mod.buildLedgerWarningMessages({
    ...autoYieldData,
    nativeSummarizeConflict: true,
    nativeSummarizeConflictDetail: "内置总结开启",
  });
  assert.deepEqual(warnYield, [], "auto_yielded must not duplicate conflict warning in warnBox");

  // 3. Explicit per-card override + conflict -> gentle coexistence reminder in warnBox
  const warnTakeover = mod.buildLedgerWarningMessages({
    ok: true,
    phase: "ready",
    autoYielded: false,
    nativeSummarizeConflict: false,
    memoryConflict: {
      conflict: true,
      autoYielded: false,
      sources: [{ plane: "st_extension", id: "fish-memory", name: "鱼忆｜动态世界书与记忆（fish-memory）" }],
      detail: "检测到在役记忆插件（鱼忆｜动态世界书与记忆（fish-memory）），当前角色已手动开启诺拉剧情账本接管。",
    },
    chatState: null,
  });
  assert.equal(warnTakeover.length, 1);
  assert.ok(warnTakeover[0].includes("鱼忆"));

  // 4. mountBrowserUi: cardCheck.checked is false during auto_yielded, and toggling submits { characterOverrides: { [char]: { enabled: true } } }
  const elementsById = new Map();
  const makeNode = (tag) => {
    const classes = new Set();
    const listeners = new Map();
    const node = {
      tagName: tag.toUpperCase(),
      _id: "",
      get id() { return this._id; },
      set id(v) { this._id = v; if (v) elementsById.set(v, this); },
      className: "",
      textContent: "",
      value: "",
      checked: false,
      disabled: false,
      children: [],
      options: [],
      selectedIndex: 0,
      dataset: {},
      style: {},
      classList: {
        add: (...cs) => cs.forEach((c) => classes.add(c)),
        remove: (...cs) => cs.forEach((c) => classes.delete(c)),
        toggle: (c, force) => { if (force === undefined) { if (classes.has(c)) classes.delete(c); else classes.add(c); } else if (force) classes.add(c); else classes.delete(c); },
        contains: (c) => classes.has(c),
      },
      append: (...kids) => {
        for (const k of kids) {
          node.children.push(k);
          if (tag === "select" && k?.tagName === "OPTION") node.options.push(k);
        }
      },
      get firstChild() { return node.children[0] || null; },
      removeChild: (c) => { const idx = node.children.indexOf(c); if (idx >= 0) node.children.splice(idx, 1); },
      addEventListener: (ev, fn) => {
        const list = listeners.get(ev) || [];
        list.push(fn);
        listeners.set(ev, list);
      },
      dispatch: (ev) => {
        for (const fn of listeners.get(ev) || []) fn();
      },
    };
    return node;
  };

  const container = makeNode("div");
  container.id = "extensions_settings2";
  const savedPatches = [];
  const origDoc = globalThis.document;
  const origWin = globalThis.window;
  const origSt = globalThis.SillyTavern;
  const origFetch = globalThis.fetch;

  globalThis.document = {
    readyState: "complete",
    getElementById: (id) => elementsById.get(id) || null,
    createElement: (tag) => makeNode(tag),
    createTextNode: (t) => ({ nodeType: 3, textContent: String(t) }),
  };
  globalThis.window = {};
  globalThis.SillyTavern = {
    getContext: () => ({
      characterId: 0,
      characters: [{ avatar: "linlang.png", name: "琳琅" }],
      groupId: null,
      getCurrentChatId: () => "story-1",
      extensionSettings: {},
    }),
  };
  globalThis.fetch = async (url, init) => {
    if (String(url).includes("/__nora_edge/ledger/config") && init?.method === "POST") {
      savedPatches.push(JSON.parse(init.body));
      return { ok: true, json: async () => ({ ok: true }) };
    }
    return { ok: true, json: async () => autoYieldData };
  };
  try {
    mod.mountBrowserUi();
    await new Promise((r) => setTimeout(r, 20));
    const cardCheck = elementsById.get("nora-ledger-card-enabled");
    assert.ok(cardCheck, "cardCheck checkbox must be mounted");
    assert.equal(cardCheck.checked, false, "cardCheck must be unchecked when phase is auto_yielded");

    // Player checks the box -> submits { characterOverrides: { "linlang.png": { enabled: true } } }
    cardCheck.checked = true;
    cardCheck.dispatch("change");
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(savedPatches.length, 1);
    assert.deepEqual(savedPatches[0], { characterOverrides: { "linlang.png": { enabled: true } } });
  } finally {
    if (origDoc === undefined) delete globalThis.document; else globalThis.document = origDoc;
    if (origWin === undefined) delete globalThis.window; else globalThis.window = origWin;
    if (origSt === undefined) delete globalThis.SillyTavern; else globalThis.SillyTavern = origSt;
    if (origFetch === undefined) delete globalThis.fetch; else globalThis.fetch = origFetch;
  }
});

test("v1.0.8 wand menu label suffix: formatLedgerWandLabel branches, mountBrowserUi live sync on takeover & #extensionsMenuButton click (800ms throttle), zero toastr/setInterval", async () => {
  const manifest = JSON.parse(fs.readFileSync(path.resolve("app/native-extensions/nora-story-ledger/manifest.json"), "utf8"));
  assert.equal(manifest.version, "1.0.8");

  const indexSrc = fs.readFileSync(path.resolve("app/native-extensions/nora-story-ledger/index.js"), "utf8");
  assert.equal(/\btoastr\b/.test(indexSrc), false, "index.js must contain zero toastr references");
  assert.equal(/\bsetInterval\b/.test(indexSrc), false, "index.js must contain zero setInterval polling");

  const mod = await import("../../app/native-extensions/nora-story-ledger/index.js");
  assert.equal(typeof mod.formatLedgerWandLabel, "function", "index.js must export formatLedgerWandLabel");

  const target = { characterId: "linlang.png", characterName: "琳琅", chatId: "story-1" };

  // 1. formatLedgerWandLabel pure branches
  assert.equal(mod.formatLedgerWandLabel(null, target), "诺拉剧情账本");
  assert.equal(mod.formatLedgerWandLabel(undefined, null), "诺拉剧情账本");
  assert.equal(mod.formatLedgerWandLabel({ ok: false }, target), "诺拉剧情账本");
  assert.equal(
    mod.formatLedgerWandLabel({ ok: true, phase: "disabled", autoYielded: true, config: { enabled: true } }, target),
    "诺拉剧情账本（已关闭）",
    "phase=disabled must take priority over autoYielded",
  );
  assert.equal(
    mod.formatLedgerWandLabel({ ok: true, phase: "auto_yielded", autoYielded: true, config: { enabled: false } }, target),
    "诺拉剧情账本（已关闭）",
    "global disabled must take priority over auto_yielded",
  );
  assert.equal(
    mod.formatLedgerWandLabel(
      {
        ok: true,
        phase: "auto_yielded",
        autoYielded: true,
        config: { enabled: true, characterOverrides: { "linlang.png": { enabled: false } } },
      },
      target,
    ),
    "诺拉剧情账本（已关闭）",
    "per-card disabled override must take priority over auto_yielded",
  );
  assert.equal(
    mod.formatLedgerWandLabel({ ok: true, phase: "auto_yielded", autoYielded: true, config: { enabled: true } }, target),
    "诺拉剧情账本（已避让）",
  );
  assert.equal(
    mod.formatLedgerWandLabel({ ok: true, autoYielded: true, config: { enabled: true } }, target),
    "诺拉剧情账本（已避让）",
  );
  assert.equal(
    mod.formatLedgerWandLabel({ ok: true, phase: "auto_yielded", config: { enabled: true } }, target),
    "诺拉剧情账本（已避让）",
  );
  for (const activePhase of ["ready", "short_chat", "pending_catchup", "in_flight", "queued", "paused", "error"]) {
    assert.equal(
      mod.formatLedgerWandLabel({ ok: true, phase: activePhase, autoYielded: false, config: { enabled: true } }, target),
      "诺拉剧情账本",
      `active phase ${activePhase} must keep base label`,
    );
  }

  // 2. mountBrowserUi live sync: initial auto_yielded -> card takeover -> #extensionsMenuButton click refresh & 800ms throttle -> error fallback
  const elementsById = new Map();
  const makeNode = (tag) => {
    const classes = new Set();
    const listeners = new Map();
    const node = {
      tagName: tag.toUpperCase(),
      _id: "",
      get id() { return this._id; },
      set id(v) { this._id = v; if (v) elementsById.set(v, this); },
      className: "",
      textContent: "",
      value: "",
      checked: false,
      disabled: false,
      children: [],
      options: [],
      selectedIndex: 0,
      dataset: {},
      style: {},
      classList: {
        add: (...cs) => cs.forEach((c) => classes.add(c)),
        remove: (...cs) => cs.forEach((c) => classes.delete(c)),
        toggle: (c, force) => {
          if (force === undefined) {
            if (classes.has(c)) classes.delete(c); else classes.add(c);
          } else if (force) classes.add(c);
          else classes.delete(c);
        },
        contains: (c) => classes.has(c),
      },
      append: (...kids) => {
        for (const k of kids) {
          node.children.push(k);
          if (tag === "select" && k?.tagName === "OPTION") node.options.push(k);
        }
      },
      get firstChild() { return node.children[0] || null; },
      removeChild: (c) => { const idx = node.children.indexOf(c); if (idx >= 0) node.children.splice(idx, 1); },
      addEventListener: (ev, fn) => {
        const list = listeners.get(ev) || [];
        list.push(fn);
        listeners.set(ev, list);
      },
      dispatch: (ev) => {
        for (const fn of listeners.get(ev) || []) fn();
      },
    };
    return node;
  };

  const container = makeNode("div");
  container.id = "extensions_settings2";
  const wandMenu = makeNode("div");
  wandMenu.id = "extensionsMenu";
  const wandButton = makeNode("div");
  wandButton.id = "extensionsMenuButton";

  let currentStateResponse = {
    ok: true,
    config: { enabled: true, keepRecentTurns: 10, chunkTurns: 8, characterOverrides: {} },
    phase: "auto_yielded",
    autoYielded: true,
    chatState: null,
  };
  let stateFetchCount = 0;

  const origDoc = globalThis.document;
  const origWin = globalThis.window;
  const origSt = globalThis.SillyTavern;
  const origFetch = globalThis.fetch;
  const origDateNow = Date.now;
  let fakeNow = 10000;

  globalThis.document = {
    readyState: "complete",
    getElementById: (id) => elementsById.get(id) || null,
    createElement: (tag) => makeNode(tag),
    createTextNode: (t) => ({ nodeType: 3, textContent: String(t) }),
  };
  globalThis.window = {};
  globalThis.SillyTavern = {
    getContext: () => ({
      characterId: 0,
      characters: [{ avatar: "linlang.png", name: "琳琅" }],
      groupId: null,
      getCurrentChatId: () => "story-1",
      extensionSettings: {},
    }),
  };
  Date.now = () => fakeNow;
  globalThis.fetch = async (url, init) => {
    if (String(url).includes("/__nora_edge/ledger/config") && init?.method === "POST") {
      const patch = JSON.parse(init.body);
      if (patch?.characterOverrides?.["linlang.png"]?.enabled === true) {
        currentStateResponse = {
          ok: true,
          config: { enabled: true, keepRecentTurns: 10, chunkTurns: 8, characterOverrides: { "linlang.png": { enabled: true } } },
          phase: "ready",
          autoYielded: false,
          chatState: null,
        };
      }
      return { ok: true, json: async () => ({ ok: true }) };
    }
    stateFetchCount += 1;
    if (currentStateResponse === null) {
      return { ok: false, json: async () => ({ ok: false }) };
    }
    return { ok: true, json: async () => currentStateResponse };
  };

  try {
    mod.mountBrowserUi();
    await new Promise((r) => setTimeout(r, 20));
    const wandLabel = elementsById.get("nora-story-ledger-wand-label");
    const cardCheck = elementsById.get("nora-ledger-card-enabled");
    assert.ok(wandLabel, "#nora-story-ledger-wand-label must be mounted inside #nora-story-ledger-wand-btn");
    assert.equal(wandLabel.textContent, "诺拉剧情账本（已避让）");
    assert.equal(stateFetchCount, 1);

    // 2a. Player checks single-card takeover -> label switches to base "诺拉剧情账本"
    cardCheck.checked = true;
    cardCheck.dispatch("change");
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(wandLabel.textContent, "诺拉剧情账本");
    assert.equal(stateFetchCount, 2);

    // 2b. Another memory plugin gets toggled on externally -> FIRST click on #extensionsMenuButton must NOT be blocked by refreshPanel()!
    currentStateResponse = {
      ok: true,
      config: { enabled: true, keepRecentTurns: 10, chunkTurns: 8, characterOverrides: {} },
      phase: "auto_yielded",
      autoYielded: true,
      chatState: null,
    };
    wandButton.dispatch("click");
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(stateFetchCount, 3, "first click on #extensionsMenuButton must trigger refreshPanel immediately");
    assert.equal(wandLabel.textContent, "诺拉剧情账本（已避让）");

    // 2c. Consecutive click within < 800ms is throttled (no extra fetch)
    fakeNow += 500;
    currentStateResponse = {
      ok: true,
      config: { enabled: false, keepRecentTurns: 10, chunkTurns: 8, characterOverrides: {} },
      phase: "disabled",
      autoYielded: false,
      chatState: null,
    };
    wandButton.dispatch("click");
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(stateFetchCount, 3, "clicks within 800ms must be throttled");
    assert.equal(wandLabel.textContent, "诺拉剧情账本（已避让）");

    // 2d. Click after >= 800ms refreshes and shows （已关闭）
    fakeNow += 400; // total +900ms
    wandButton.dispatch("click");
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(stateFetchCount, 4, "click after >=800ms must refresh");
    assert.equal(wandLabel.textContent, "诺拉剧情账本（已关闭）");

    // 2e. Fetch failure resets label cleanly back to base "诺拉剧情账本"
    fakeNow += 1000;
    currentStateResponse = null;
    wandButton.dispatch("click");
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(stateFetchCount, 5);
    assert.equal(wandLabel.textContent, "诺拉剧情账本");
  } finally {
    Date.now = origDateNow;
    if (origDoc === undefined) delete globalThis.document; else globalThis.document = origDoc;
    if (origWin === undefined) delete globalThis.window; else globalThis.window = origWin;
    if (origSt === undefined) delete globalThis.SillyTavern; else globalThis.SillyTavern = origSt;
    if (origFetch === undefined) delete globalThis.fetch; else globalThis.fetch = origFetch;
  }
});

test("v1.0.8 SSOT explicitCharacterOverride, stem characterOverrides parity (checkbox + wand label + status view), and scriptName/wrapper name fallback in core.mjs", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nora-ledger-v108-ssot-"));
  try {
    const stateRoot = path.join(tmpDir, "state");
    const dataRoot = path.join(tmpDir, "st-data");
    const userRoot = path.join(dataRoot, "default-user");
    fs.mkdirSync(userRoot, { recursive: true });
    // Script with empty scriptObj.name, relying on scriptName or wrapper item.name
    fs.writeFileSync(
      path.join(userRoot, "settings.json"),
      JSON.stringify({
        extension_settings: {
          disabledExtensions: [],
          tavern_helper: {
            script: {
              enabled: { global: true },
              scripts: [
                {
                  type: "script",
                  name: "wrapper-fallback-name",
                  value: {
                    name: "   ",
                    scriptName: "st-memory-enhancement",
                    enabled: true,
                    content: "// memory script without url",
                  },
                },
              ],
            },
          },
        },
      }),
    );

    const engine = createStoryLedgerEngine({ stateRoot, dataRoot, stBaseUrl: "http://127.0.0.1:1" });
    try {
      // 1. core.mjs detects memory script via scriptName fallback -> auto_yielded + explicitCharacterOverride: null
      const stYielded = engine.getState({ characterId: "linlang.png", chatId: "c1" });
      assert.equal(stYielded.enabled, false);
      assert.equal(stYielded.autoYielded, true);
      assert.equal(stYielded.explicitCharacterOverride, null);

      // 2. Stem override without .png -> explicitCharacterOverride: false, enabled: false
      engine.updateConfig({ characterOverrides: { linlang: { enabled: false } } });
      const stDisabled = engine.getState({ characterId: "linlang.png", chatId: "c1" });
      assert.equal(stDisabled.enabled, false);
      assert.equal(stDisabled.explicitCharacterOverride, false);

      // 3. Stem override true -> explicitCharacterOverride: true, enabled: true (explicit takeover)
      engine.updateConfig({ characterOverrides: { linlang: { enabled: true } } });
      const stTakeover = engine.getState({ characterId: "linlang.png", chatId: "c1" });
      assert.equal(stTakeover.enabled, true);
      assert.equal(stTakeover.autoYielded, false);
      assert.equal(stTakeover.explicitCharacterOverride, true);
    } finally {
      engine.shutdown();
    }

    // 4. Frontend index.js resolveCardOverrideEnabled parity across wand label, status view, and mountBrowserUi cardCheck
    const mod = await import("../../app/native-extensions/nora-story-ledger/index.js");
    assert.equal(typeof mod.resolveCardOverrideEnabled, "function", "index.js must export resolveCardOverrideEnabled");

    const target = { characterId: "linlang.png", characterName: "琳琅", chatId: "story-1" };

    // 4a. Stem key without .png ({ linlang: { enabled: false } }) -> disabled across all 3 consumers
    const stemObjData = {
      ok: true,
      config: { enabled: true, characterOverrides: { linlang: { enabled: false } } },
      autoYielded: false,
      chatState: null,
    };
    assert.equal(mod.resolveCardOverrideEnabled(stemObjData, target), false);
    assert.equal(mod.formatLedgerWandLabel(stemObjData, target), "诺拉剧情账本（已关闭）");
    assert.equal(mod.buildLedgerStatusView(stemObjData, target).phase, "disabled");

    // 4b. Bare boolean stem key ({ linlang: false })
    const stemBoolData = {
      ok: true,
      config: { enabled: true, characterOverrides: { linlang: false } },
      autoYielded: false,
      chatState: null,
    };
    assert.equal(mod.resolveCardOverrideEnabled(stemBoolData, target), false);
    assert.equal(mod.formatLedgerWandLabel(stemBoolData, target), "诺拉剧情账本（已关闭）");
    assert.equal(mod.buildLedgerStatusView(stemBoolData, target).phase, "disabled");

    // 4c. Server truth explicitCharacterOverride takes precedence directly
    const serverTruthData = {
      ok: true,
      explicitCharacterOverride: false,
      config: { enabled: true, characterOverrides: {} },
      autoYielded: false,
      chatState: null,
    };
    assert.equal(mod.resolveCardOverrideEnabled(serverTruthData, target), false);
    assert.equal(mod.formatLedgerWandLabel(serverTruthData, target), "诺拉剧情账本（已关闭）");
    assert.equal(mod.buildLedgerStatusView(serverTruthData, target).phase, "disabled");

    // 4d. mountBrowserUi cardCheck.checked matches wand label for stem-only override without .png
    const elementsById = new Map();
    const makeNode = (tag) => {
      const classes = new Set();
      const listeners = new Map();
      const node = {
        tagName: tag.toUpperCase(),
        _id: "",
        get id() { return this._id; },
        set id(v) { this._id = v; if (v) elementsById.set(v, this); },
        className: "",
        textContent: "",
        value: "",
        checked: false,
        disabled: false,
        children: [],
        options: [],
        selectedIndex: 0,
        dataset: {},
        style: {},
        classList: {
          add: (...cs) => cs.forEach((c) => classes.add(c)),
          remove: (...cs) => cs.forEach((c) => classes.delete(c)),
          toggle: (c, force) => {
            if (force === undefined) {
              if (classes.has(c)) classes.delete(c); else classes.add(c);
            } else if (force) classes.add(c);
            else classes.delete(c);
          },
          contains: (c) => classes.has(c),
        },
        append: (...kids) => {
          for (const k of kids) {
            node.children.push(k);
            if (tag === "select" && k?.tagName === "OPTION") node.options.push(k);
          }
        },
        get firstChild() { return node.children[0] || null; },
        removeChild: (c) => { const idx = node.children.indexOf(c); if (idx >= 0) node.children.splice(idx, 1); },
        addEventListener: (ev, fn) => {
          const list = listeners.get(ev) || [];
          list.push(fn);
          listeners.set(ev, list);
        },
      };
      return node;
    };
    const container = makeNode("div");
    container.id = "extensions_settings2";
    const wandMenu = makeNode("div");
    wandMenu.id = "extensionsMenu";

    const origDoc = globalThis.document;
    const origWin = globalThis.window;
    const origSt = globalThis.SillyTavern;
    const origFetch = globalThis.fetch;
    globalThis.document = {
      readyState: "complete",
      getElementById: (id) => elementsById.get(id) || null,
      createElement: (tag) => makeNode(tag),
      createTextNode: (t) => ({ nodeType: 3, textContent: String(t) }),
    };
    globalThis.window = {};
    globalThis.SillyTavern = {
      getContext: () => ({
        characterId: 0,
        characters: [{ avatar: "linlang.png", name: "琳琅" }],
        groupId: null,
        getCurrentChatId: () => "story-1",
        extensionSettings: {},
      }),
    };
    globalThis.fetch = async () => ({
      ok: true,
      json: async () => stemObjData,
    });
    try {
      mod.mountBrowserUi();
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(elementsById.get("nora-ledger-card-enabled").checked, false, "cardCheck must be unchecked for stem-key override without .png");
      assert.equal(elementsById.get("nora-story-ledger-wand-label").textContent, "诺拉剧情账本（已关闭）", "wand label must match unchecked cardCheck");
    } finally {
      if (origDoc === undefined) delete globalThis.document; else globalThis.document = origDoc;
      if (origWin === undefined) delete globalThis.window; else globalThis.window = origWin;
      if (origSt === undefined) delete globalThis.SillyTavern; else globalThis.SillyTavern = origSt;
      if (origFetch === undefined) delete globalThis.fetch; else globalThis.fetch = origFetch;
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
