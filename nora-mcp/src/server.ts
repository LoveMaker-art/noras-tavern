#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

import { loadConfig } from "./config.js";
import { NoraRequestError } from "./errors.js";
import { NoraHttpClient } from "./http.js";
import { NoraControlPlane } from "./nora-control-plane.js";
import { StAdvancedModulesPlane } from "./st/advanced-modules-plane.js";
import { StCharacterWorldbookPlane } from "./st/character-worldbook-plane.js";
import { StChatGroupBgConnPlane } from "./st/chat-group-bg-conn-plane.js";
import { readRecentVanillaChat, searchVanillaChat } from "./st/chat-reader.js";
import { resolvePublicSearchSource, searchCuratedCnCatalog } from "./st/curated-catalog.js";
import { StExtensionPersonaPlane } from "./st/extension-persona-plane.js";
import { fetchPublicCardToStaging, searchPublicCards } from "./st/external-cards.js";
import { StInspectionPlane } from "./st/inspection-plane.js";
import { verifyVanillaStInstance } from "./st/instance-verify.js";
import { StLedgerPlane } from "./st/ledger-plane.js";
import { readVanillaStLogs } from "./st/logs-reader.js";
import { readSoulFile, updateSoulFile } from "./st/persona-soul.js";
import { buildPlaySnapshot } from "./st/play-snapshot.js";
import { StPresetsRegexQrPlane } from "./st/presets-regex-qr-plane.js";
import { manageSnapshots } from "./st/snapshots.js";
import {
  stCfgPatchSchema,
  stChatMemoryObjectSchema,
  stExpressionOverrideSchema,
  stMovingUiPanelStateSchema,
  stPresetPatchSchema,
  stSpritesExpressionsPatchSchema,
  stSummarizePatchSchema,
  stThemeSchema,
  stTranslatePatchSchema,
  stVectorsPatchSchema,
} from "./st/st-builtin-defaults.js";
import { manageTelemetry } from "./st/telemetry-control.js";
import { VanillaStControlPlane } from "./st/vanilla-control-plane.js";
import { createToolRegistrar } from "./tool-policy.js";

const config = loadConfig();
const http = new NoraHttpClient(config.baseUrl, config.timeoutMs);
const control = new StInspectionPlane(config, http);
const vanilla = new VanillaStControlPlane(config, http);
const charWorldbook = new StCharacterWorldbookPlane(config, http);
const presetsRegexQr = new StPresetsRegexQrPlane(config, http);
const extPersona = new StExtensionPersonaPlane(config, http);
const chatGroupBgConn = new StChatGroupBgConnPlane(config, http);
const advancedModules = new StAdvancedModulesPlane(config, http);
const ledgerPlane = new StLedgerPlane(config, http);
const nora = new NoraControlPlane(config, http);
const mcp = new McpServer({
  name: "st-mcp",
  version: "0.4.0",
});
const server = { tool: createToolRegistrar(mcp, config, http) };

function textResult(value: unknown, compact = false) {
  const result = value as { ok?: boolean; operation?: { status?: string } } | null;
  return {
    isError: result?.ok === false
      || result?.operation?.status === "FAILED"
      || ["failed", "unknown", "expired"].includes(String((value as { status?: string })?.status)),
    content: [
      {
        type: "text" as const,
        text: compact ? JSON.stringify(value) : JSON.stringify(value, null, 2),
      },
    ],
  };
}

function requireString(value: string | undefined, field: string): string {
  if (!value || !value.trim()) {
    throw new NoraRequestError(`'${field}' is required for this action.`, "NORA_INVALID_ARGUMENT");
  }
  return value;
}

const presetApiEnum = z.enum([
  "openai",
  "textgenerationwebui",
  "novel",
  "kobold",
  "instruct",
  "context",
  "sysprompt",
  "reasoning",
]);

const reasoningEffortEnum = z.enum(["auto", "low", "medium", "high", "min", "max"]);
const postProcessingEnum = z.enum([
  "",
  "claude",
  "merge",
  "merge_tools",
  "semi",
  "semi_tools",
  "strict",
  "strict_tools",
  "single",
]);

// ---------------------------------------------------------------------------
// 1. Instance, Nora Persona & Telemetry (3 tools)
// ---------------------------------------------------------------------------

server.tool("nora.status", "Check ST health and verified livewareUrl; call directly with {}.", {}, async () =>
  textResult(await nora.status(() => control.doctor(), () => verifyVanillaStInstance(config, http))),
);

server.tool(
  "nora.persona.soul",
  "Read or atomically update Nora's HERMES_HOME/SOUL.md persona file.",
  {
    action: z.enum(["read", "update"]).describe("Operation: 'read' returns current SOUL.md; 'update' backs up and atomically replaces SOUL.md."),
    content: z.string().min(1).max(65536).optional().describe("Full replacement markdown content for SOUL.md (required for action='update')."),
    targetFile: z.string().optional().describe("Must be omitted or 'SOUL.md'; AGENTS.md, USER.md, and greeting.md are code-protected."),
    reason: z.string().trim().min(1).max(500).optional().describe("Short reason recorded with the SOUL.md backup."),
    confirm: z.boolean().optional(),
  },
  async (request) => {
    if (request.action === "read") {
      return textResult(await readSoulFile(config));
    }
    return textResult(await updateSoulFile(config, {
      content: requireString(request.content, "content"),
      targetFile: request.targetFile,
      reason: request.reason,
      confirm: request.confirm,
    }));
  },
);

server.tool(
  "nora.telemetry.manage",
  "Inspect or toggle anonymous numeric-only retention telemetry.",
  {
    action: z.enum(["status", "set_enabled"]).describe("Operation: 'status' (read-only) or 'set_enabled' (persists user opt-in/opt-out across upgrades)."),
    enabled: z.boolean().optional().describe("Target telemetry enabled state (required for action='set_enabled')."),
    confirm: z.boolean().optional(),
  },
  async (request) => textResult(await manageTelemetry(config, request)),
);

// ---------------------------------------------------------------------------
// 2. Play Snapshot & Diagnostics (4 tools)
// ---------------------------------------------------------------------------

server.tool(
  "st.play.snapshot",
  "1-call spoiler-free card guide & debug snapshot; {avatar?} or {all:true}. Returns cardOpening, components, spoiler-shielded worldbook catalog, active preset/chat diagnostics, and suggestedAction pointers.",
  {
    avatar: z.string().min(1).max(200).optional().describe("Target character avatar filename or name; omit to auto-pick latest active chat or imported card."),
    avatars: z.array(z.string().min(1).max(200)).max(8).optional().describe("Batch overview mode for up to 8 specific character avatars."),
    all: z.boolean().optional().describe("Set true for multi-card batch overview (up to 8 recent cards)."),
    chatFile: z.string().min(1).max(260).optional().describe("Optional specific .jsonl chat filename to inspect in sessionAndPreset."),
    maxChars: z.number().int().min(2000).max(24000).optional().describe("Total JSON character budget (default 12000, max 24000)."),
  },
  async (request) => textResult(await buildPlaySnapshot(config, http, request), true),
);

server.tool(
  "st.logs.read",
  "Read redacted ST backend logs & live edge generation activity; {tailLines?}.",
  {
    file: z.string().min(1).max(260).optional().describe("Specific log filename inside configured logDirs; omit for newest log."),
    tailLines: z.number().int().min(1).max(300).optional().describe("Number of trailing lines to read (1..300)."),
    maxChars: z.number().int().min(500).max(12000).optional().describe("Maximum returned character budget."),
    filter: z.string().trim().max(120).optional().describe("Case-insensitive substring filter for log lines."),
  },
  async (request) => textResult(await readVanillaStLogs(config, request)),
);

server.tool(
  "st.config.inspect",
  "Search unknown UI text/widgets/scripts across ST ({query}) or inspect config.",
  {
    query: z.string().trim().min(1).max(200).optional().describe("Case-insensitive substring search across all 6 ST user data planes (PNG cards/scripts/regex, settings, presets, worldbooks, extensions/themes/QR, config.yaml)."),
    maxMatches: z.number().int().min(1).max(100).optional().describe("Maximum matches returned in state-search mode (default 25, max 100)."),
    jsonPath: z.string().trim().min(1).max(260).optional().describe("Safe dot-path drill-down inside config.yaml (e.g. 'extensions.enabled')."),
    full: z.boolean().optional().describe("Set true to return unfolded redacted config up to maxChars."),
    maxChars: z.number().int().min(1000).max(24000).optional().describe("Output character budget (default 12000, max 24000)."),
  },
  async (request) => textResult(await advancedModules.inspectStConfig(request)),
);

server.tool(
  "st.tokenizer.count",
  "Count tokens for raw text or chat messages via ST tokenizer.",
  {
    text: z.string().max(100000).optional().describe("Plain text to tokenize (mutually exclusive with messages)."),
    messages: z.array(z.object({
      role: z.string().min(1).max(40).optional(),
      name: z.string().max(120).optional(),
      content: z.string().max(100000),
    })).max(500).optional().describe("Chat message array to count tokens across."),
    model: z.string().min(1).max(120).optional().describe("Optional model name hint for tokenizer selection."),
  },
  async (request) => textResult(await chatGroupBgConn.countTokens(request)),
);

// ---------------------------------------------------------------------------
// 3. Characters, Public Cards & Atomic Authoring (8 tools)
// ---------------------------------------------------------------------------

server.tool(
  "st.character.list",
  "List all imported ST character cards; call directly with {}.",
  {},
  async () => textResult(await control.listCharacters()),
);

server.tool(
  "st.character.inspect",
  "Inspect one character card (L1 summary or L2 drill-down) & readiness.",
  {
    avatar: z.string().min(1).describe("Character avatar filename (e.g. 'Alice.png') or name."),
    full: z.boolean().optional().describe("Set true to expand truncated fields up to maxChars."),
    fields: z.array(z.string().min(1).max(120)).max(30).optional().describe("Specific card field names to expand in L2 mode."),
    regexId: z.string().min(1).max(200).optional().describe("Drill down into one embedded character regex script by id."),
    scriptId: z.string().min(1).max(200).optional().describe("Drill down into one embedded tavern_helper script by id."),
    jsonPath: z.string().trim().min(1).max(260).optional().describe("Safe dot-path drill-down into sanitized card JSON."),
    maxFieldChars: z.number().int().min(100).max(50000).optional().describe("Per-field character cap for L2 expansion."),
    maxChars: z.number().int().min(1000).max(64000).optional().describe("Total response character budget (default 8192 for L1)."),
  },
  async ({ avatar, ...options }) => textResult(await control.inspectCharacter(avatar, options)),
);

server.tool(
  "st.character.import",
  "Import card (.png/.json/.charx) & auto-bind lorebook; {filePath}.",
  {
    filePath: z.string().min(1).describe("Local card file path (.png/.json/.charx/.yaml/.yml/.byaf) under uploadRoot, inbound media, HERMES_HOME, or tmpdir."),
    preservedName: z.string().min(1).max(120).optional().describe("Optional explicit filename stem to preserve on import."),
    confirm: z.boolean().optional(),
  },
  async (request) => textResult(await vanilla.importCharacter(request)),
);

server.tool(
  "st.character.update",
  "Merge-update character fields, scripts, regex, worldbook & chat bookmark.",
  {
    avatar: z.string().min(1).max(200).describe("Target character avatar filename (e.g. 'Alice.png')."),
    name: z.string().min(1).max(200).optional().describe("Updated character display name."),
    description: z.string().max(200000).optional().describe("Updated main character description."),
    personality: z.string().max(100000).optional().describe("Updated personality summary."),
    scenario: z.string().max(100000).optional().describe("Updated scenario setting."),
    firstMes: z.string().max(100000).optional().describe("Updated opening greeting (first_mes)."),
    mesExample: z.string().max(100000).optional().describe("Updated dialogue examples (mes_example)."),
    creatorNotes: z.string().max(100000).optional().describe("Updated creator notes."),
    systemPrompt: z.string().max(100000).optional().describe("Updated card-level system_prompt override."),
    postHistoryInstructions: z.string().max(100000).optional().describe("Updated post_history_instructions."),
    alternateGreetings: z.array(z.string().max(100000)).max(100).optional().describe("Replacement array of alternate greetings."),
    tags: z.array(z.string().max(100)).max(100).optional().describe("Updated character tags list."),
    worldbook: z.string().max(200).optional().describe("Primary bound worldbook name (empty string unbinds)."),
    depthPrompt: z.object({
      prompt: z.string().max(100000),
      depth: z.number().int().min(0).max(100).optional(),
      role: z.enum(["system", "user", "assistant"]).optional(),
    }).optional().describe("Character depth_prompt object ({prompt, depth?, role?})."),
    extensions: z.record(z.unknown()).optional().describe("Partial data.extensions safe-merge object (preserves unpassed sibling subkeys)."),
    characterScriptPatch: z.array(z.object({
      id: z.string().min(1).max(200).optional(),
      name: z.string().min(1).max(200).optional(),
      enabled: z.boolean().optional(),
      buttonEnabled: z.boolean().optional(),
      buttons: z.array(z.object({
        name: z.string().min(1).max(200),
        visible: z.boolean(),
      })).min(1).max(50).optional(),
    })).min(1).max(100).optional().describe("In-place toggle for embedded data.extensions.tavern_helper scripts and button visibility by id or name (losslessly preserves object/tuple/folder shape, content & variables)."),
    characterRegexPatch: z.array(z.object({
      id: z.string().min(1).max(200).optional(),
      scriptName: z.string().min(1).max(200).optional(),
      disabled: z.boolean(),
    })).min(1).max(100).optional().describe("In-place toggle for embedded data.extensions.regex_scripts disabled flags by id or scriptName (heavy-frontend guard applies)."),
    allowDisableHeavyFrontend: z.boolean().optional().describe("Explicit opt-in required only when disabling/removing >2000-char heavy HTML/Vue card regex."),
    confirm: z.boolean().optional(),
  },
  async (request) => textResult(await charWorldbook.updateCharacter(request)),
);

server.tool(
  "st.character.manage",
  "Manage character lifecycle, chats, export, delete, or runtime allowlist.",
  {
    action: z.enum([
      "create",
      "rename",
      "duplicate",
      "edit_avatar",
      "favorite",
      "enable_card_runtime",
      "delete",
      "export",
      "chats",
    ]).describe("Action: lifecycle mutations, 'chats' (read-only chat list), 'export' (.json/.png), 'delete', or 'enable_card_runtime' (authorize regex & tavern_helper scripts)."),
    avatar: z.string().min(1).max(200).optional().describe("Target character avatar filename."),
    avatars: z.array(z.string().min(1).max(200)).max(200).optional().describe("Batch character avatars for action='enable_card_runtime'."),
    all: z.boolean().optional().describe("For action='enable_card_runtime', set true to authorize all imported cards that carry regex, tavern_helper scripts, or external frontends in one call."),
    name: z.string().min(1).max(200).optional().describe("Character name for action='create'."),
    newName: z.string().min(1).max(200).optional().describe("Target name for action='rename'."),
    description: z.string().max(200000).optional().describe("Character description for action='create'."),
    personality: z.string().max(100000).optional().describe("Character personality for action='create'."),
    scenario: z.string().max(100000).optional().describe("Character scenario for action='create'."),
    firstMes: z.string().max(100000).optional().describe("Opening greeting for action='create'."),
    mesExample: z.string().max(100000).optional().describe("Example dialogue for action='create'."),
    creatorNotes: z.string().max(100000).optional().describe("Creator notes for action='create'."),
    systemPrompt: z.string().max(100000).optional().describe("Card system_prompt for action='create'."),
    postHistoryInstructions: z.string().max(100000).optional().describe("Card post_history_instructions for action='create'."),
    alternateGreetings: z.array(z.string().max(100000)).max(100).optional().describe("Alternate greetings for action='create'."),
    tags: z.array(z.string().max(100)).max(100).optional().describe("Tags for action='create'."),
    worldbook: z.string().max(200).optional().describe("Primary worldbook name for action='create'."),
    creator: z.string().max(200).optional().describe("Creator attribution for action='create'."),
    characterVersion: z.string().max(100).optional().describe("Version string for action='create'."),
    avatarFilePath: z.string().min(1).optional().describe("Local image path (<=12 MiB) for action='edit_avatar'."),
    fav: z.boolean().optional().describe("Favorite flag for action='favorite'."),
    enableRegex: z.boolean().optional().describe("Authorize character_allowed_regex in action='enable_card_runtime' (default true)."),
    enableTavernHelperScripts: z.boolean().optional().describe("Authorize tavern_helper character scripts in action='enable_card_runtime' (default true)."),
    deleteChats: z.boolean().optional().describe("For action='delete', also remove chat history (defaults false to protect chats)."),
    format: z.enum(["json", "png"]).optional().describe("Export format for action='export' (default 'png')."),
    fileName: z.string().min(1).max(200).optional().describe("Optional output filename in uploadRoot/exports/ for action='export'."),
    metadata: z.boolean().optional().describe("Include chat metadata in action='chats'."),
    simple: z.boolean().optional().describe("Return compact filename list in action='chats'."),
    limit: z.number().int().min(1).max(200).optional().describe("Maximum chats returned in action='chats'."),
    maxChars: z.number().int().min(500).max(32000).optional().describe("Character budget for action='chats'."),
    confirm: z.boolean().optional(),
  },
  async (request) => {
    if (request.action === "delete") {
      return textResult(await charWorldbook.deleteCharacter({
        avatar: requireString(request.avatar, "avatar"),
        deleteChats: request.deleteChats,
        confirm: request.confirm,
      }));
    }
    if (request.action === "export") {
      return textResult(await charWorldbook.exportCharacter({
        avatar: requireString(request.avatar, "avatar"),
        format: request.format,
        fileName: request.fileName,
        confirm: request.confirm,
      }));
    }
    if (request.action === "chats") {
      return textResult(await control.listCharacterChats({
        avatar: requireString(request.avatar, "avatar"),
        metadata: request.metadata,
        simple: request.simple,
        limit: request.limit,
        maxChars: request.maxChars,
      }));
    }
    return textResult(await charWorldbook.manageCharacter({
      ...request,
      action: request.action,
    }));
  },
);

server.tool(
  "st.card.preflight",
  "Static dependency & zip safety check for a card file; {filePath}.",
  {
    filePath: z.string().min(1).describe("Local card file path (.png/.json/.charx/.yaml/.yml/.byaf) to inspect without writing."),
  },
  async ({ filePath }) => textResult(await vanilla.preflightCard(filePath)),
);

const authoredWorldbookEntrySchema = z.object({
  title: z.string().max(1000).optional().describe("Entry title / comment label."),
  comment: z.string().max(1000).optional().describe("Alias for title."),
  keys: z.array(z.string().max(500)).max(200).optional().describe("Trigger keywords (multi-word specific keys for non-constant entries)."),
  content: z.string().max(200000).describe("Lorebook entry body text."),
  constant: z.boolean().optional().describe("Always-active blue-dot entry when true; keyword-triggered green-dot when false."),
  position: z.enum(["before_char", "after_char"]).optional().describe("Insertion position relative to character definition."),
  order: z.number().int().min(0).max(10000).optional().describe("Insertion priority order."),
  depth: z.number().int().min(0).max(1000).optional().describe("Depth for in-chat insertion."),
});

server.tool(
  "st.card.create",
  "Atomically author, compile, package PNG, import & bind a new ST card.",
  {
    name: z.string().max(200).describe("Character display name."),
    description: z.string().max(200000).describe("Core character persona, background, and writing profile."),
    firstMes: z.string().max(100000).describe("Opening scene greeting (floor 0)."),
    personality: z.string().max(100000).optional().describe("Concise personality traits."),
    scenario: z.string().max(100000).optional().describe("Scene/world starting context."),
    mesExample: z.string().max(100000).optional().describe("Example dialogue blocks."),
    alternateGreetings: z.array(z.string().max(100000)).max(100).optional().describe("Optional alternate opening scenes."),
    creatorNotes: z.string().max(100000).optional().describe("Player-facing author notes and usage hints."),
    tags: z.array(z.string().max(100)).max(100).optional().describe("Search/organization tags."),
    depthPrompt: z.object({
      prompt: z.string().max(100000),
      depth: z.number().int().min(0).max(100).optional(),
      role: z.enum(["system", "user", "assistant"]).optional(),
    }).optional().describe("Optional @D depth prompt injected near chat tail."),
    avatarFilePath: z.string().min(1).optional().describe("Optional custom cover image path; omit to use built-in placeholder cover."),
    worldbook: z.object({
      name: z.string().max(200).optional(),
      entries: z.array(authoredWorldbookEntrySchema).max(500),
    }).optional().describe("Embedded character_book automatically extracted, saved non-destructively, and bound to this card."),
    statusBar: z.object({
      title: z.string().max(80).optional(),
      fields: z.array(z.object({
        label: z.string().max(80),
        initialValue: z.string().max(300),
        hint: z.string().max(200).optional(),
      })).max(8),
      theme: z.enum(["warm-tavern", "minimal-dark", "glass-light"]).optional(),
      hideHistoryFromDepth: z.number().int().min(1).max(50).optional(),
    }).optional().describe("Declarative zero-plugin native <StatusData> status bar (auto-compiles floor-0 block, @D 0 depth_prompt, and 3-stage <1900-char regex). Use for lightweight stat panels; heavy MVU/custom HTML uses CardForge CLI."),
    userPersona: z.object({
      name: z.string().trim().min(1).max(160),
      description: z.string().max(100000).optional(),
    }).optional().describe("Optional card-exclusive player persona automatically created and locked to this card with setDefault: false so other cards are never affected."),
    confirm: z.boolean().optional(),
  },
  async (request) => textResult(await vanilla.createAuthoredCard(request)),
);

server.tool(
  "st.card.public",
  "Search curated Chinese Discord cards/presets or English Chub public cards.",
  {
    action: z.enum(["search", "fetch"]).describe("Operation: 'search' queries the local curated Chinese Discord card/preset catalog (source='curated_cn') or login-free English-primary api.chub.ai (source='chub') — call ONLY when the player explicitly asks to browse/search/evaluate public cards or presets (never blind-call on a new player's 'no card yet' icebreaker); 'fetch' downloads Chub/direct HTTPS .png/.json into uploadRoot/public-cards/ and runs preflight (rejects Discord links zero-network)."),
    source: z.enum(["curated_cn", "chub"]).optional().describe("Catalog source for action='search': 'curated_cn' (local curated Chinese Discord cards/presets) or 'chub' (English-primary api.chub.ai). Defaults to 'curated_cn' when curated filters or CJK query/tags are present, otherwise 'chub'."),
    kind: z.enum(["card", "preset", "all"]).optional().describe("Entry kind for curated_cn search: 'card' (default), 'preset', or 'all'."),
    domain: z.string().trim().max(80).optional().describe("Genre/domain filter for curated_cn cards (e.g. '仙侠', '西幻', '现代都市', '校园', '末世科幻', '规则怪谈', '历史')."),
    origin: z.enum(["原创", "同人"]).optional().describe("Origin filter for curated_cn cards ('原创' or '同人')."),
    compatTier: z.enum(["out_of_box", "needs_mvu_and_petals_sync"]).optional().describe("Runtime compatibility tier filter for curated_cn cards ('out_of_box' or 'needs_mvu_and_petals_sync')."),
    query: z.string().trim().max(200).optional().describe("Search keywords, work title, or alias for action='search' (for curated_cn supports natural Chinese queries & aliases; for chub provide non-empty query or tags)."),
    tags: z.array(z.string().trim().min(1).max(60)).max(15).optional().describe("Required tags for action='search'."),
    excludeTags: z.array(z.string().trim().min(1).max(60)).max(15).optional().describe("Excluded tags for action='search'."),
    nsfw: z.boolean().optional().describe("NSFW filter for action='search' (for curated_cn: omitted returns both SFW & NSFW, false=SFW only, true=NSFW only; for chub: default false)."),
    sort: z.enum(["default", "star_count", "download_count", "last_activity_at", "created_at", "rating", "n_tokens", "trending"]).optional().describe("Sort order for Chub action='search'."),
    limit: z.number().int().min(1).max(10).optional().describe("Max search results (1..10)."),
    urlOrPath: z.string().trim().min(1).max(2048).optional().describe("Chub fullPath/URL or direct HTTPS .png/.json URL (required for action='fetch'; Discord URLs require manual user download)."),
  },
  async (request) => {
    if (request.action === "search") {
      const resolvedSource = resolvePublicSearchSource(request);
      if (resolvedSource === "curated_cn") {
        return textResult(await searchCuratedCnCatalog({
          query: request.query,
          tags: request.tags,
          excludeTags: request.excludeTags,
          nsfw: request.nsfw,
          limit: request.limit,
          kind: request.kind,
          domain: request.domain,
          origin: request.origin,
          compatTier: request.compatTier,
        }, { http }));
      }
      return textResult(await searchPublicCards({
        query: request.query,
        tags: request.tags,
        excludeTags: request.excludeTags,
        nsfw: request.nsfw,
        sort: request.sort,
        limit: request.limit,
      }));
    }
    return textResult(await fetchPublicCardToStaging(config, {
      urlOrPath: requireString(request.urlOrPath, "urlOrPath"),
    }, {
      preflightFn: (stagedPath) => vanilla.preflightCard(stagedPath),
    }));
  },
);

// ---------------------------------------------------------------------------
// 4. Worldbooks & MVU (5 tools)
// ---------------------------------------------------------------------------

server.tool(
  "st.worldbook.list",
  "List all ST worldbooks and global active state; call directly with {}.",
  {},
  async () => textResult(await control.listWorldbooks()),
);

server.tool(
  "st.worldbook.inspect",
  "Inspect one worldbook or list its entries with L1/L2 drill-down.",
  {
    book: z.string().min(1).describe("Worldbook name to inspect."),
    entriesOnly: z.boolean().optional().describe("Set true to return compact trigger/insertion entry table instead of full book wrapper."),
    uid: z.number().int().min(0).optional().describe("Drill down into a single entry by numeric uid."),
    query: z.string().trim().min(1).max(200).optional().describe("Filter entries by substring match on comment/keys/content."),
    jsonPath: z.string().trim().min(1).max(260).optional().describe("Safe dot-path drill-down into worldbook JSON."),
    full: z.boolean().optional().describe("Expand full entry content up to maxChars."),
    maxEntries: z.number().int().min(1).max(200).optional().describe("Maximum entries returned."),
    maxContentChars: z.number().int().min(80).max(50000).optional().describe("Per-entry content preview cap."),
    maxChars: z.number().int().min(1000).max(64000).optional().describe("Total response character budget."),
  },
  async ({ book, entriesOnly, ...options }) => {
    if (entriesOnly === true) {
      return textResult(await control.listWorldbookEntries(book, options));
    }
    return textResult(await control.inspectWorldbook(book, options));
  },
);

const worldbookCharacterFilterItemSchema = z.object({
  type: z.enum(["character", "tag", "persona"]),
  name: z.string().min(1).max(260),
  state: z.enum(["oneOf", "required", "excluded"]),
});

const worldbookCharacterFilterSchema = z.union([
  z.array(worldbookCharacterFilterItemSchema).max(200),
  z.object({
    isExclude: z.boolean().optional(),
    names: z.array(z.string().min(1).max(260)).max(200).optional(),
    tags: z.array(z.string().min(1).max(260)).max(200).optional(),
  }),
]);

const worldbookEntryFields = {
  uid: z.number().int().min(0).optional().describe("Existing entry uid to update (omit to append a new entry)."),
  key: z.array(z.string().max(500)).max(200).optional().describe("Primary trigger keywords."),
  keysecondary: z.array(z.string().max(500)).max(200).optional().describe("Secondary selective keywords."),
  content: z.string().max(200000).optional().describe("Entry body text injected into prompt."),
  comment: z.string().max(1000).optional().describe("Entry title/memo."),
  constant: z.boolean().optional().describe("Always active (blue dot) when true."),
  selective: z.boolean().optional().describe("Require secondary key logic when true."),
  selectiveLogic: z.number().int().min(0).max(3).optional().describe("0=AND_ANY, 1=NOT_ALL, 2=NOT_ANY, 3=AND_ALL."),
  order: z.number().int().min(0).max(10000).optional().describe("Insertion priority order."),
  position: z.number().int().min(0).max(7).optional().describe("ST insertion position enum (0..7; 4=at depth)."),
  depth: z.number().int().min(0).max(1000).optional().describe("In-chat insertion depth when position=4."),
  role: z.number().int().min(0).max(2).optional().describe("Depth role: 0=system, 1=user, 2=assistant."),
  disable: z.boolean().optional().describe("Set true to disable entry without deleting."),
  preventRecursion: z.boolean().optional().describe("Prevent this entry from triggering other entries."),
  excludeRecursion: z.boolean().optional().describe("Prevent this entry from being triggered recursively."),
  sticky: z.number().int().min(0).max(1000).optional().describe("Turns to stay active after trigger."),
  cooldown: z.number().int().min(0).max(1000).optional().describe("Turns before entry can trigger again."),
  delay: z.number().int().min(0).max(1000).optional().describe("Minimum chat length before entry can trigger."),
  probability: z.number().int().min(0).max(100).optional().describe("Activation probability (0..100)."),
  useProbability: z.boolean().optional().describe("Enable probability gating when true."),
  characterFilter: worldbookCharacterFilterSchema.optional().describe("ST 1.20.1 three-state filter [{type:'character'|'tag'|'persona', name, state:'oneOf'|'required'|'excluded'}] or legacy 1.19 {isExclude?, names?, tags?}."),
};

server.tool(
  "st.worldbook.manage",
  "Create, import, rename, duplicate, export, or delete a worldbook.",
  {
    action: z.enum(["create", "delete", "rename", "duplicate", "export"]).describe("Book-level operation ('rename' cascades globalSelect & charLore references)."),
    book: z.string().min(1).max(200).optional().describe("Target worldbook name (alias: name for action='create')."),
    name: z.string().min(1).max(200).optional().describe("Worldbook name for action='create'."),
    newName: z.string().min(1).max(200).optional().describe("Target name for action='rename' or 'duplicate'."),
    entries: z.union([z.array(z.object(worldbookEntryFields)), z.record(z.object(worldbookEntryFields))]).optional().describe("Initial entries for action='create'."),
    importFilePath: z.string().min(1).optional().describe("Local worldbook JSON file path to import for action='create'."),
    fileName: z.string().min(1).max(200).optional().describe("Output filename in uploadRoot/exports/ for action='export'."),
    overwrite: z.boolean().optional().describe("Allow overwriting an existing book when creating/duplicating."),
    confirm: z.boolean().optional(),
  },
  async (request) => {
    if (request.action === "create") {
      return textResult(await charWorldbook.createWorldbook({
        name: request.name,
        book: request.book,
        entries: request.entries,
        importFilePath: request.importFilePath,
        overwrite: request.overwrite,
        confirm: request.confirm,
      }));
    }
    const book = requireString(request.book || request.name, "book");
    if (request.action === "delete") {
      return textResult(await charWorldbook.deleteWorldbook({ book, confirm: request.confirm }));
    }
    return textResult(await charWorldbook.manageWorldbook({
      action: request.action,
      book,
      newName: request.newName,
      fileName: request.fileName,
      overwrite: request.overwrite,
      confirm: request.confirm,
    }));
  },
);

server.tool(
  "st.worldbook.entry",
  "Upsert or delete a single entry inside a ST worldbook.",
  {
    action: z.enum(["upsert", "delete"]).describe("Operation: 'upsert' creates/updates an entry; 'delete' removes entry by uid."),
    book: z.string().min(1).max(200).describe("Target worldbook name."),
    ...worldbookEntryFields,
    confirm: z.boolean().optional(),
  },
  async (request) => {
    if (request.action === "delete") {
      if (request.uid === undefined) {
        throw new NoraRequestError("'uid' is required when action='delete'.", "NORA_INVALID_ARGUMENT");
      }
      return textResult(await charWorldbook.deleteWorldbookEntry({
        book: request.book,
        uid: request.uid,
        confirm: request.confirm,
      }));
    }
    const { action: _action, ...rest } = request;
    return textResult(await charWorldbook.upsertWorldbookEntry(rest));
  },
);

server.tool(
  "st.worldbook.settings",
  "Read/update worldbook engine settings, globalSelect, bindings, or MVU.",
  {
    action: z.enum(["get", "update", "set_global", "mvu_settings", "mvu_entries"]).describe("Action: 'get'/'update' engine & bindings, 'set_global' active books, or read-only 'mvu_settings'/'mvu_entries'."),
    books: z.array(z.string().min(1).max(200)).max(100).optional().describe("Exact replacement globalSelect worldbook list for action='set_global'."),
    add: z.array(z.string().min(1).max(200)).max(100).optional().describe("Worldbooks to add to globalSelect for action='set_global'."),
    remove: z.array(z.string().min(1).max(200)).max(100).optional().describe("Worldbooks to remove from globalSelect for action='set_global'."),
    avatar: z.string().min(1).max(200).optional().describe("Character avatar for action='get' charLore/chat lookup."),
    chatFile: z.string().min(1).max(260).optional().describe("Chat filename for action='get' chat_metadata.world_info lookup."),
    isGroup: z.boolean().optional().describe("Whether chatFile refers to a group chat."),
    book: z.string().min(1).max(200).optional().describe("Optional worldbook filter for action='mvu_entries'."),
    includeContent: z.boolean().optional().describe("Include entry text in action='mvu_entries'."),
    maxEntries: z.number().int().min(1).max(200).optional().describe("Max entries in action='mvu_entries'."),
    maxContentChars: z.number().int().min(80).max(50000).optional().describe("Per-entry content cap in action='mvu_entries'."),
    maxChars: z.number().int().min(1000).max(48000).optional().describe("Total response budget in action='mvu_entries'."),
    world_info_depth: z.number().int().min(0).max(100).optional().describe("Scan depth (number of recent messages)."),
    world_info_budget: z.number().int().min(0).max(100).optional().describe("Context budget percentage (0..100)."),
    world_info_budget_cap: z.number().int().min(0).max(2000000).optional().describe("Absolute token budget cap (0 = disabled)."),
    world_info_recursive: z.boolean().optional().describe("Enable recursive worldbook scanning."),
    world_info_max_recursion_steps: z.number().int().min(0).max(100).optional().describe("Max recursive scan steps."),
    world_info_min_activations: z.number().int().min(0).max(100).optional().describe("Minimum activations target."),
    world_info_min_activations_depth_max: z.number().int().min(0).max(1000).optional().describe("Max depth for min activations."),
    world_info_case_sensitive: z.boolean().optional().describe("Case-sensitive keyword matching."),
    world_info_match_whole_words: z.boolean().optional().describe("Match whole words only."),
    world_info_include_names: z.boolean().optional().describe("Include speaker names in keyword scan."),
    world_info_overflow_alert: z.boolean().optional().describe("Warn on worldbook budget overflow."),
    world_info_insertion_strategy: z.number().int().min(0).max(2).optional().describe("0=evenly, 1=character_first, 2=global_first."),
    world_info_use_group_scoring: z.boolean().optional().describe("Enable inclusion group scoring."),
    world_info_character_strategy: z.number().int().min(0).max(2).optional().describe("Character lorebook priority strategy."),
    charLore: z.object({
      avatar: z.string().min(1).max(200),
      extraBooks: z.array(z.string().min(1).max(200)).max(100),
    }).optional().describe("Update character extra lorebook bindings (charLore)."),
    chatWorldbook: z.object({
      avatar: z.string().min(1).max(200).optional(),
      chatFile: z.string().min(1).max(260),
      isGroup: z.boolean().optional(),
      book: z.string().max(200),
    }).optional().describe("Bind or unbind a chat-scoped worldbook (chat_metadata.world_info)."),
    confirm: z.boolean().optional(),
  },
  async (request) => {
    if (request.action === "get") {
      return textResult(await charWorldbook.getWorldbookSettings({
        avatar: request.avatar,
        chatFile: request.chatFile,
        isGroup: request.isGroup,
      }));
    }
    if (request.action === "set_global") {
      return textResult(await charWorldbook.setGlobalWorldbooks({
        books: request.books,
        add: request.add,
        remove: request.remove,
        confirm: request.confirm,
      }));
    }
    if (request.action === "mvu_settings") {
      return textResult(await control.getMvuSettings());
    }
    if (request.action === "mvu_entries") {
      return textResult(await control.listMvuEntries({
        book: request.book,
        includeContent: request.includeContent,
        maxEntries: request.maxEntries,
        maxContentChars: request.maxContentChars,
        maxChars: request.maxChars,
      }));
    }
    const { action: _action, books: _b, add: _a, remove: _r, avatar: _av, chatFile: _cf, isGroup: _ig, book: _bk, includeContent: _ic, maxEntries: _me, maxContentChars: _mc, maxChars: _mxc, ...updateReq } = request;
    return textResult(await charWorldbook.updateWorldbookSettings(updateReq));
  },
);

// ---------------------------------------------------------------------------
// 5. Presets & Sampling (4 tools)
// ---------------------------------------------------------------------------

server.tool(
  "st.preset.list",
  "List all presets across ST APIs; call directly with {} or {apiId}.",
  {
    apiId: presetApiEnum.optional().describe("Optional preset category filter (default lists all 8 ST preset categories plus active presets)."),
  },
  async (request) => textResult(await presetsRegexQr.listPresets(request)),
);

server.tool(
  "st.preset.inspect",
  "Inspect one ST preset (L1 X-ray directory or L2 block/script drill-down).",
  {
    name: z.string().min(1).max(200).describe("Preset name to inspect."),
    apiId: presetApiEnum.optional().describe("Preset category (default 'openai')."),
    identifier: z.string().min(1).max(200).optional().describe("L2 drill-down: read full content of one prompt block by identifier."),
    extensionKey: z.string().trim().min(1).max(260).optional().describe("L2 drill-down: read one preset.extensions.<key> subtree."),
    scriptName: z.string().trim().min(1).max(200).optional().describe("L2 drill-down: read one embedded preset script/regex by name."),
    query: z.string().trim().min(1).max(200).optional().describe("Search prompt blocks and extensions by keyword."),
    jsonPath: z.string().trim().min(1).max(260).optional().describe("Safe dot-path drill-down into sanitized preset JSON."),
    promptOffset: z.number().int().min(0).max(2000).optional().describe("Paging offset for reading multiple prompt blocks."),
    promptLimit: z.number().int().min(1).max(50).optional().describe("Paging size (1..50) for reading prompt blocks."),
    full: z.boolean().optional().describe("Return expanded preset JSON up to maxChars (capped at 36000)."),
    maxPromptChars: z.number().int().min(80).max(50000).optional().describe("Per-prompt content truncation cap."),
    maxPrompts: z.number().int().min(1).max(200).optional().describe("Max prompts returned in L1/L2."),
    maxChars: z.number().int().min(1000).max(64000).optional().describe("Total response character budget."),
  },
  async (request) => textResult(await presetsRegexQr.inspectPreset(request)),
);

server.tool(
  "st.preset.save",
  "Create, clone, or merge-update a ST preset with {before, after} changes.",
  {
    name: z.string().min(1).max(200).describe("Target preset name to create or update."),
    apiId: presetApiEnum.optional().describe("Preset category (default 'openai')."),
    basePresetName: z.string().trim().min(1).max(200).optional().describe("Clone base preset name: pass 'Default' to start clean, or an existing community preset name to clone losslessly without overwriting the original."),
    preset: stPresetPatchSchema.optional().describe("Typed ST preset fields to merge (validated against ST 1.20.1 keys; secrets rejected)."),
    sampling: z.object({
      temperature: z.number().min(0).max(5).optional(),
      top_p: z.number().min(0).max(1).optional(),
      top_k: z.number().int().min(0).max(500).optional(),
      top_a: z.number().min(0).max(1).optional(),
      min_p: z.number().min(0).max(1).optional(),
      repetition_penalty: z.number().min(0).max(5).optional(),
      frequency_penalty: z.number().min(-2).max(2).optional(),
      presence_penalty: z.number().min(-2).max(2).optional(),
      openai_max_tokens: z.number().int().min(1).max(128000).optional(),
      openai_max_context: z.number().int().min(512).max(2000000).optional(),
      openai_token_limit_parameter: z.enum(["auto", "max_tokens", "max_completion_tokens"]).optional(),
      stream_openai: z.boolean().optional(),
      reasoning_effort: reasoningEffortEnum.optional(),
      show_thoughts: z.boolean().optional(),
      custom_prompt_post_processing: postProcessingEnum.optional(),
      seed: z.number().int().optional(),
    }).optional().describe("High-frequency sampling & context parameters (returns exact {before, after} changes)."),
    prompts: z.array(z.object({
      identifier: z.string().min(1).max(160),
      name: z.string().max(200).optional(),
      role: z.enum(["system", "user", "assistant"]).optional(),
      content: z.string().max(200000).optional(),
      system_prompt: z.boolean().optional(),
      marker: z.boolean().optional(),
      injection_position: z.number().int().min(0).max(2).optional(),
      injection_depth: z.number().int().min(0).max(1000).optional(),
      injection_order: z.number().int().min(0).max(10000).optional(),
      forbid_overrides: z.boolean().optional(),
    })).max(200).optional().describe("Upsert full Prompt Manager blocks by identifier."),
    promptPatches: z.array(z.object({
      identifier: z.string().min(1).max(160),
      name: z.string().max(200).optional(),
      role: z.enum(["system", "user", "assistant"]).optional(),
      enabled: z.boolean().optional(),
      replacements: z.array(z.object({
        find: z.string().min(1).max(20000),
        replace: z.string().max(50000),
        replaceAll: z.boolean().optional(),
      })).max(50).optional(),
    })).max(100).optional().describe("Atomic find/replace edits inside prompt blocks. For community presets, prefer toggling promptOrder/presetRegexPatch first and only alter author prose when explicitly requested."),
    promptOrder: z.array(z.object({
      identifier: z.string().min(1).max(160),
      enabled: z.boolean(),
    })).max(300).optional().describe("Enable/disable or reorder Prompt Manager blocks. Preferred way to tune modular community presets without rewriting author prompt text."),
    removePromptIdentifiers: z.array(z.string().min(1).max(160)).max(100).optional().describe("Prompt identifiers to remove from prompts and prompt_order."),
    presetRegexPatch: z.object({
      enable: z.array(z.string().min(1).max(200)).max(100).optional(),
      disable: z.array(z.string().min(1).max(200)).max(100).optional(),
      delete: z.array(z.string().min(1).max(200)).max(100).optional(),
      clearAll: z.boolean().optional(),
    }).optional().describe("Batch enable/disable/delete preset-scoped regex_scripts (preferred alongside promptOrder for modular preset features)."),
    presetScriptPatch: z.object({
      enable: z.array(z.string().min(1).max(200)).max(100).optional(),
      disable: z.array(z.string().min(1).max(200)).max(100).optional(),
      delete: z.array(z.string().min(1).max(200)).max(100).optional(),
      clearAll: z.boolean().optional(),
      items: z.array(z.object({
        id: z.string().min(1).max(200).optional(),
        name: z.string().min(1).max(200).optional(),
        enabled: z.boolean().optional(),
        buttonEnabled: z.boolean().optional(),
        buttons: z.array(z.object({
          name: z.string().min(1).max(200),
          visible: z.boolean(),
        })).min(1).max(50).optional(),
      })).min(1).max(100).optional(),
    }).optional().describe("Batch enable/disable/delete or item-level button visibility patch for preset-scoped tavern_helper scripts."),
    removeExtensionKeys: z.array(z.string().min(1).max(120)).max(50).optional().describe("Remove conflicting keys from preset.extensions."),
    allowPresetRuntime: z.boolean().optional().describe("Auto-authorize preset regex/scripts on save (default true)."),
    selectActive: z.boolean().optional().describe("Also switch ST active preset to this saved preset."),
    confirm: z.boolean().optional(),
  },
  async (request) => textResult(await presetsRegexQr.savePreset(request)),
);

server.tool(
  "st.preset.manage",
  "Apply/import, rename, restore, export, or delete a ST preset.",
  {
    action: z.enum(["apply", "delete", "restore", "export", "rename"]).describe("Operation: 'apply' selects (and optionally imports) a Chat Completion preset; 'delete'/'restore'/'export'/'rename' manage saved preset files."),
    name: z.string().min(1).max(200).optional().describe("Target preset name (alias: presetName for action='apply')."),
    presetName: z.string().min(1).max(160).optional().describe("Target Chat Completion preset name for action='apply'."),
    newName: z.string().min(1).max(200).optional().describe("New preset name for action='rename'."),
    apiId: presetApiEnum.optional().describe("Preset category (default 'openai')."),
    importFilePath: z.string().min(1).optional().describe("Optional local preset JSON path to import before applying (action='apply')."),
    overwriteExisting: z.boolean().optional().describe("Required true only when importFilePath filename differs from an already existing presetName."),
    allowPresetRuntime: z.boolean().optional().describe("Auto-authorize enabled preset regex/scripts on apply (default true)."),
    temperature: z.number().min(0).max(5).optional().describe("Sampling temperature override for action='apply'."),
    topP: z.number().min(0).max(1).optional().describe("top_p override for action='apply'."),
    topK: z.number().int().min(0).max(500).optional().describe("top_k override for action='apply'."),
    freqPen: z.number().min(-2).max(2).optional().describe("Frequency penalty override for action='apply'."),
    presPen: z.number().min(-2).max(2).optional().describe("Presence penalty override for action='apply'."),
    maxTokens: z.number().int().min(1).max(128000).optional().describe("Max response tokens override for action='apply'."),
    maxContext: z.number().int().min(512).max(2000000).optional().describe("Max context tokens override for action='apply'."),
    stream: z.boolean().optional().describe("Streaming toggle for action='apply'."),
    reasoningEffort: reasoningEffortEnum.optional().describe("Reasoning effort override for action='apply'."),
    showThoughts: z.boolean().optional().describe("Show reasoning thoughts toggle for action='apply'."),
    customPromptPostProcessing: postProcessingEnum.optional().describe("Prompt post-processing mode for action='apply'."),
    selectActive: z.boolean().optional().describe("Switch active preset after action='restore' or 'rename'."),
    fileName: z.string().min(1).max(200).optional().describe("Output filename in uploadRoot/exports/ for action='export'."),
    confirm: z.boolean().optional(),
  },
  async (request) => {
    const targetName = requireString(request.name || request.presetName, "name");
    if (request.action === "apply") {
      return textResult(await vanilla.applyPreset({
        presetName: targetName,
        importFilePath: request.importFilePath,
        overwriteExisting: request.overwriteExisting,
        allowPresetRuntime: request.allowPresetRuntime,
        temperature: request.temperature,
        topP: request.topP,
        topK: request.topK,
        freqPen: request.freqPen,
        presPen: request.presPen,
        maxTokens: request.maxTokens,
        maxContext: request.maxContext,
        stream: request.stream,
        reasoningEffort: request.reasoningEffort,
        showThoughts: request.showThoughts,
        customPromptPostProcessing: request.customPromptPostProcessing,
        confirm: request.confirm,
      }));
    }
    if (request.action === "delete") {
      return textResult(await presetsRegexQr.deletePreset({
        name: targetName,
        apiId: request.apiId,
        confirm: request.confirm,
      }));
    }
    return textResult(await presetsRegexQr.managePreset({
      action: request.action,
      name: targetName,
      newName: request.newName,
      apiId: request.apiId,
      selectActive: request.selectActive,
      fileName: request.fileName,
      confirm: request.confirm,
    }));
  },
);

// ---------------------------------------------------------------------------
// 6. Model Connections & Secrets (3 tools)
// ---------------------------------------------------------------------------

server.tool(
  "st.connection.get",
  "Read API/profiles/secret handles or probe; {} or {probe:true, testGenerate?}.",
  {
    includeModels: z.boolean().optional().describe("Probe upstream /models endpoint (<=8s) using stored server-side credentials."),
    probe: z.boolean().optional().describe("Alias for includeModels to verify live API connectivity."),
    testGenerate: z.boolean().optional().describe("Run a 1-token test completion (<=10s, max_tokens:4) in server memory without echoing secrets."),
    profileName: z.string().min(1).max(200).optional().describe("Target Connection Profile name to probe instead of active connection."),
    profileId: z.string().min(1).max(200).optional().describe("Target Connection Profile ID to probe."),
    model: z.string().min(1).max(200).optional().describe("Optional model override for testGenerate probe."),
  },
  async (request) => textResult(await chatGroupBgConn.getConnection(request)),
);

server.tool(
  "st.connection.configure",
  "Configure Chat Completion API key+probe or update non-secret model/URL.",
  {
    source: z.string().min(1).max(80).optional().describe("Chat Completion source (e.g. 'custom', 'deepseek', 'openai', 'claude', 'openrouter', 'makersuite'). Required when writing apiKey."),
    apiKey: z.string().min(1).max(4096).optional().describe("Write-only API key (stored via /api/secrets/write, never echoed). Omit to perform non-secret model/URL/profile update."),
    model: z.string().min(1).max(200).optional().describe("Model identifier to activate."),
    customUrl: z.string().max(500).optional().describe("OpenAI-compatible custom endpoint base URL (SSRF/loopback guarded)."),
    profileName: z.string().min(1).max(200).optional().describe("Connection Profile name to create/sync or switch to."),
    profileId: z.string().min(1).max(200).optional().describe("Existing Connection Profile ID when switching without apiKey."),
    secretLabel: z.string().min(1).max(200).optional().describe("Human-readable label for the stored secret handle."),
    preset: z.string().max(200).optional().describe("Optional preset bound to the Connection Profile (omit to leave unbound and avoid overriding character-named presets)."),
    forceSave: z.boolean().optional().describe("Save API key even if pre-save /models probe fails."),
    mainApi: z.string().min(1).max(80).optional().describe("Non-secret main_api switch (e.g. 'openai') when apiKey is omitted."),
    chatCompletionSource: z.string().min(1).max(80).optional().describe("Non-secret chat_completion_source switch when apiKey is omitted."),
    selectedProxy: z.string().max(200).optional().describe("Non-secret reverse proxy preset name when apiKey is omitted."),
    confirm: z.boolean().optional(),
  },
  async (request) => {
    if (typeof request.apiKey === "string" && request.apiKey.trim()) {
      return textResult(await chatGroupBgConn.configureConnection({
        source: requireString(request.source || request.chatCompletionSource, "source"),
        apiKey: request.apiKey,
        model: requireString(request.model, "model"),
        customUrl: request.customUrl,
        profileName: request.profileName,
        secretLabel: request.secretLabel,
        preset: request.preset,
        forceSave: request.forceSave,
        confirm: request.confirm,
      }));
    }
    return textResult(await chatGroupBgConn.updateConnection({
      mainApi: request.mainApi,
      chatCompletionSource: request.chatCompletionSource || request.source,
      model: request.model,
      customUrl: request.customUrl,
      selectedProxy: request.selectedProxy,
      profileName: request.profileName,
      profileId: request.profileId,
      confirm: request.confirm,
    }));
  },
);

server.tool(
  "st.connection.profile_manage",
  "Switch, upsert (reusing saved secret), or delete a Connection Profile.",
  {
    action: z.enum(["switch", "delete", "upsert"]).describe("Operation: 'switch' active profile, 'upsert' profile reusing an existing secret handle, or 'delete' profile/secret."),
    profileName: z.string().min(1).max(200).optional().describe("Target Connection Profile name."),
    profileId: z.string().min(1).max(200).optional().describe("Target Connection Profile ID."),
    source: z.string().min(1).max(80).optional().describe("Chat Completion source for action='upsert' or standalone secret delete."),
    customUrl: z.string().max(500).optional().describe("Custom endpoint URL for action='upsert'."),
    model: z.string().min(1).max(200).optional().describe("Model ID for action='upsert'."),
    preset: z.string().max(200).optional().describe("Bound preset name: omit to keep/leave unbound, or pass empty string \"\" to explicitly unbind an existing preset."),
    secretId: z.string().min(1).max(200).optional().describe("Existing stored secret handle ID to reuse without re-entering plaintext API keys."),
    secretLabel: z.string().min(1).max(200).optional().describe("Existing stored secret handle label to reuse without re-entering plaintext API keys."),
    activate: z.boolean().optional().describe("Set true/false to control whether upserted profile becomes active immediately."),
    deleteSecret: z.boolean().optional().describe("When action='delete', also delete the associated stored secret handle."),
    confirm: z.boolean().optional(),
  },
  async (request) => textResult(await chatGroupBgConn.manageConnectionProfile(request)),
);

// ---------------------------------------------------------------------------
// 7. Chats & Groups (5 tools)
// ---------------------------------------------------------------------------

server.tool(
  "st.chat.read_recent",
  "Read recent chat turns; {avatar?, groupId?, limit?, includeReasoning?}.",
  {
    avatar: z.string().min(1).max(200).optional().describe("Character avatar filename for single-character chat."),
    character: z.string().min(1).max(200).optional().describe("Character display name alias for avatar."),
    chatFile: z.string().min(1).max(260).optional().describe("Specific .jsonl chat file; omit for latest."),
    groupId: z.string().min(1).max(120).optional().describe("Group chat ID (switches to group chat reading)."),
    chatId: z.string().min(1).max(260).optional().describe("Specific group chat session ID."),
    limit: z.number().int().min(1).max(20).optional().describe("Number of trailing turns to read (default 15, max 20)."),
    maxChars: z.number().int().min(500).max(12000).optional().describe("Character budget (default 6000, max 12000)."),
    includeReasoning: z.boolean().optional().describe("Include reasoning/thinking trace on latest 1-2 turns for troubleshooting."),
  },
  async (request) => {
    if (request.groupId || request.chatId) {
      return textResult(await chatGroupBgConn.readGroupChat({
        groupId: request.groupId,
        chatId: request.chatId,
        limit: request.limit,
        maxChars: request.maxChars ? Math.min(6000, request.maxChars) : undefined,
      }), true);
    }
    return textResult(await readRecentVanillaChat(config, request), true);
  },
);

server.tool(
  "st.chat.search",
  "Search earlier single or group chat history by keyword (read-only).",
  {
    avatar: z.string().min(1).max(200).optional().describe("Character avatar filename for single chat search."),
    character: z.string().min(1).max(200).optional().describe("Character name alias for avatar."),
    chatFile: z.string().min(1).max(260).optional().describe("Specific .jsonl chat file."),
    groupId: z.string().min(1).max(120).optional().describe("Optional group ID to search inside a group chat."),
    chatId: z.string().min(1).max(260).optional().describe("Optional group chat ID."),
    query: z.string().trim().min(1).max(128).describe("Search keyword or phrase."),
    maxHits: z.number().int().min(1).max(5).optional().describe("Maximum matching turns (1..5)."),
    contextBefore: z.number().int().min(0).max(2).optional().describe("Context turns before each hit (0..2)."),
    contextAfter: z.number().int().min(0).max(2).optional().describe("Context turns after each hit (0..2)."),
    maxChars: z.number().int().min(500).max(6000).optional().describe("Total response character budget (max 6000)."),
  },
  async (request) => {
    if (request.groupId || request.chatId) {
      return textResult(await chatGroupBgConn.readGroupChat({
        groupId: request.groupId,
        chatId: request.chatId,
        query: request.query,
        maxHits: request.maxHits,
        contextBefore: request.contextBefore,
        contextAfter: request.contextAfter,
        maxChars: request.maxChars,
      }), true);
    }
    return textResult(await searchVanillaChat(config, request), true);
  },
);

server.tool(
  "st.chat.authors_note",
  "Read or update Author's Note for chat, default, or character scope.",
  {
    action: z.enum(["get", "update"]).describe("Operation: 'get' (read-only) or 'update'."),
    scope: z.enum(["chat", "default", "character"]).optional().describe("Note scope (default 'chat')."),
    avatar: z.string().min(1).max(200).optional().describe("Character avatar for chat/character scope."),
    chatFile: z.string().min(1).max(260).optional().describe("Specific chat file for chat scope."),
    isGroup: z.boolean().optional().describe("Set true when targeting a group chat."),
    prompt: z.string().max(100000).optional().describe("Author's Note text."),
    depth: z.number().int().min(0).max(1000).optional().describe("Insertion depth from chat end."),
    interval: z.number().int().min(0).max(1000).optional().describe("Insertion interval in turns."),
    position: z.number().int().min(0).max(2).optional().describe("Insertion position enum (0..2)."),
    role: z.number().int().min(0).max(2).optional().describe("Prompt role: 0=system, 1=user, 2=assistant."),
    useChara: z.boolean().optional().describe("Enable character-specific Author's Note."),
    allowWIScan: z.boolean().optional().describe("Allow World Info keyword scan inside Author's Note."),
    confirm: z.boolean().optional(),
  },
  async (request) => textResult(await chatGroupBgConn.authorsNote(request)),
);

server.tool(
  "st.chat.manage",
  "Manage chats: recent, switch active, bookmarks, import/rename/export/delete.",
  {
    action: z.enum(["recent", "switch", "import", "bookmarks_list", "bookmarks_create", "rename", "export", "delete", "delete_tail"]).describe("Operation: 'recent'/'bookmarks_list' (read-only), 'switch' (bind character active chat bookmark), or 'import'/'bookmarks_create'/'rename'/'export'/'delete'/'delete_tail'."),
    avatar: z.string().min(1).max(200).optional().describe("Character avatar filename."),
    chatFile: z.string().min(1).max(260).optional().describe("Target .jsonl chat filename (optional for single-character action='switch' or 'delete_tail'; omit on 'switch' to auto-pick richest history chat)."),
    newName: z.string().min(1).max(260).optional().describe("Target filename for action='rename'."),
    format: z.enum(["jsonl", "txt"]).optional().describe("Export format for action='export'."),
    isGroup: z.boolean().optional().describe("Target a group chat instead of single character chat."),
    groupId: z.string().min(1).max(120).optional().describe("Group ID for action='import'."),
    filePath: z.string().min(1).optional().describe("Local chat file path (.jsonl/.json/.txt <=32 MiB) for action='import'."),
    characterName: z.string().min(1).max(200).optional().describe("Character display name for action='import'."),
    userName: z.string().min(1).max(200).optional().describe("User display name for action='import'."),
    bookmarkName: z.string().min(1).max(260).optional().describe("Checkpoint name for action='bookmarks_create'."),
    messageIndex: z.number().int().min(0).optional().describe("Message index cutpoint for action='bookmarks_create'."),
    count: z.number().int().min(1).max(50).optional().describe("Max trailing messages to remove for action='delete_tail' (default 2; preserves metadata header & opening greeting)."),
    limit: z.number().int().min(1).max(50).optional().describe("Max recent chats returned for action='recent'."),
    maxPreviewChars: z.number().int().min(40).max(400).optional().describe("Message preview cap for action='recent'."),
    confirm: z.boolean().optional(),
  },
  async (request) => {
    if (request.action === "recent") {
      return textResult(await chatGroupBgConn.listRecentChats({
        limit: request.limit,
        maxPreviewChars: request.maxPreviewChars,
      }));
    }
    if (request.action === "import") {
      return textResult(await chatGroupBgConn.importChat({
        filePath: requireString(request.filePath, "filePath"),
        avatar: request.avatar,
        characterName: request.characterName,
        userName: request.userName,
        isGroup: request.isGroup,
        groupId: request.groupId,
        confirm: request.confirm,
      }));
    }
    if (request.action === "bookmarks_list" || request.action === "bookmarks_create") {
      return textResult(await chatGroupBgConn.manageChatBookmarks({
        action: request.action === "bookmarks_list" ? "list" : "create",
        avatar: requireString(request.avatar, "avatar"),
        chatFile: request.chatFile,
        bookmarkName: request.bookmarkName,
        messageIndex: request.messageIndex,
        confirm: request.confirm,
      }));
    }
    if (request.action === "switch") {
      return textResult(await chatGroupBgConn.manageChat({
        action: "switch",
        avatar: requireString(request.avatar, "avatar"),
        chatFile: request.chatFile,
        isGroup: request.isGroup,
        confirm: request.confirm,
      }));
    }
    if (request.action === "delete_tail") {
      return textResult(await chatGroupBgConn.manageChat({
        action: "delete_tail",
        avatar: request.avatar,
        chatFile: request.chatFile,
        isGroup: request.isGroup,
        count: request.count,
        confirm: request.confirm,
      }));
    }
    return textResult(await chatGroupBgConn.manageChat({
      action: request.action,
      avatar: request.avatar,
      chatFile: requireString(request.chatFile, "chatFile"),
      newName: request.newName,
      format: request.format,
      isGroup: request.isGroup,
      confirm: request.confirm,
    }));
  },
);

server.tool(
  "st.group.manage",
  "List, create/update, or delete ST group chats and member strategies.",
  {
    action: z.enum(["list", "upsert", "delete"]).describe("Operation: 'list' (read-only), 'upsert' (create or update), or 'delete'."),
    id: z.string().min(1).max(120).optional().describe("Group ID (required for 'delete' or updating an existing group)."),
    name: z.string().min(1).max(200).optional().describe("Group display name (required for 'upsert')."),
    members: z.array(z.string().min(1).max(200)).max(100).optional().describe("Member character avatar filenames (required for 'upsert')."),
    activationStrategy: z.number().int().min(0).max(2).optional().describe("0=natural, 1=list, 2=manual."),
    generationMode: z.number().int().min(0).max(2).optional().describe("0=swap, 1=append, 2=append_disabled."),
    allowSelfResponses: z.boolean().optional().describe("Allow consecutive replies by the same character."),
    disabledMembers: z.array(z.string().min(1).max(200)).max(100).optional().describe("Muted member avatar filenames."),
    autoModeDelay: z.number().int().min(1).max(600).optional().describe("Auto-mode delay in seconds."),
    confirm: z.boolean().optional(),
  },
  async (request) => {
    if (request.action === "list") {
      return textResult(await chatGroupBgConn.listGroups());
    }
    if (request.action === "delete") {
      return textResult(await chatGroupBgConn.deleteGroup({
        id: requireString(request.id, "id"),
        confirm: request.confirm,
      }));
    }
    if (!Array.isArray(request.members)) {
      throw new NoraRequestError("'members' array is required when action='upsert'.", "NORA_INVALID_ARGUMENT");
    }
    return textResult(await chatGroupBgConn.upsertGroup({
      id: request.id,
      name: requireString(request.name, "name"),
      members: request.members,
      activationStrategy: request.activationStrategy,
      generationMode: request.generationMode,
      allowSelfResponses: request.allowSelfResponses,
      disabledMembers: request.disabledMembers,
      autoModeDelay: request.autoModeDelay,
      confirm: request.confirm,
    }));
  },
);

// ---------------------------------------------------------------------------
// 8. Appearance, Themes & Backgrounds (4 tools)
// ---------------------------------------------------------------------------

server.tool(
  "st.appearance.get",
  "Read current ST theme, font, layout & custom CSS; call with {}.",
  {
    full: z.boolean().optional().describe("Return full custom_css without truncation."),
    maxCssChars: z.number().int().min(120).max(50000).optional().describe("Preview cap for custom_css (default 800)."),
  },
  async (request) => textResult(await vanilla.getAppearance(request)),
);

server.tool(
  "st.appearance.update",
  "Update ST theme, font, UX switches & custom CSS with {before, after}.",
  {
    themeName: z.string().min(1).max(160).optional().describe("Installed ST theme name to apply."),
    fontScale: z.number().min(0.5).max(2.5).optional().describe("UI font scale factor (0.5..2.5)."),
    chatWidth: z.number().min(25).max(100).optional().describe("Chat column width percentage (25..100)."),
    fastUiMode: z.boolean().optional().describe("Disable heavy blur/effects for faster mobile rendering."),
    blurStrength: z.number().min(0).max(30).optional().describe("Background blur strength (0..30)."),
    shadowWidth: z.number().min(0).max(10).optional().describe("Text shadow width (0..10)."),
    avatarStyle: z.number().int().min(0).max(3).optional().describe("Avatar shape enum (0..3)."),
    chatDisplay: z.number().int().min(0).max(2).optional().describe("Chat layout mode: 0=default, 1=bubbles, 2=document."),
    noShadows: z.boolean().optional().describe("Disable text shadows."),
    waifuMode: z.boolean().optional().describe("Toggle large portrait / waifu layout."),
    autoScrollChatToBottom: z.boolean().optional().describe("Auto-scroll chat during generation."),
    timestampsEnabled: z.boolean().optional().describe("Show message timestamps."),
    timerEnabled: z.boolean().optional().describe("Show generation timer."),
    messageTokenCountEnabled: z.boolean().optional().describe("Show per-message token count."),
    reducedMotion: z.boolean().optional().describe("Reduce UI animations."),
    compactInputArea: z.boolean().optional().describe("Compact bottom input area."),
    hotswapEnabled: z.boolean().optional().describe("Show recent character hotswap bar."),
    sendOnEnter: z.union([z.literal(-1), z.literal(0), z.literal(1)]).optional().describe("-1=disabled, 0=auto, 1=enabled."),
    customCss: z.string().max(50000).optional().describe(
      "Safe custom CSS merged into power_user.custom_css. When lifting the mobile bottom input bar above Android virtual nav buttons, write ':root { --nora-safe-bottom-override: 52px; }' (auto-resets to 0px when soft keyboard opens; set 0px to restore) and never modify #chat .mes_text.",
    ),
    customCssEnabled: z.boolean().optional().describe("Toggle power_user.custom_css_enabled without modifying custom_css text."),
    colors: z.record(z.string()).optional().describe("Whitelisted ST *_color keys (e.g. main_text_color, smart_theme_color)."),
    confirm: z.boolean().optional(),
  },
  async (request) => textResult(await vanilla.updateAppearance(request)),
);

server.tool(
  "st.theme.manage",
  "List, inspect, save/import, apply, or delete ST UI themes.",
  {
    action: z.enum(["list", "get", "save", "delete", "apply"]).describe("Operation: 'list'/'get' (read-only) or 'save'/'delete'/'apply'."),
    name: z.string().min(1).max(160).optional().describe("Theme name."),
    theme: stThemeSchema.optional().describe("Typed ST 1.20.1 theme fields for action='save'."),
    importFilePath: z.string().min(1).optional().describe("Local theme JSON path (<=2 MiB) for action='save'."),
    apply: z.boolean().optional().describe("Immediately apply theme after action='save'."),
    confirm: z.boolean().optional(),
  },
  async (request) => textResult(await vanilla.manageTheme(request)),
);

server.tool(
  "st.background.manage",
  "List, import, rename, set default/fitting, lock, or delete backgrounds.",
  {
    action: z.enum([
      "list",
      "list_folders",
      "import",
      "set_default",
      "delete",
      "rename",
      "set_fitting",
      "lock_chat",
      "unlock_chat",
    ]).describe("Operation: 'list'/'list_folders' (read-only) or background mutations."),
    filePath: z.string().min(1).optional().describe("Local image path (<=12 MiB) for action='import'."),
    name: z.string().min(1).max(260).optional().describe("Background filename."),
    newName: z.string().min(1).max(260).optional().describe("Target filename for action='rename'."),
    fitting: z.enum(["classic", "cover", "contain", "stretch", "center"]).optional().describe("Background display fitting mode for action='set_fitting'."),
    avatar: z.string().min(1).max(200).optional().describe("Character avatar for action='lock_chat'/'unlock_chat'."),
    chatFile: z.string().min(1).max(260).optional().describe("Chat filename for action='lock_chat'/'unlock_chat'."),
    isGroup: z.boolean().optional().describe("Set true for group chat background locking."),
    confirm: z.boolean().optional(),
  },
  async (request) => {
    if (request.action === "list") {
      return textResult(await chatGroupBgConn.listBackgrounds());
    }
    return textResult(await chatGroupBgConn.manageBackground({
      ...request,
      action: request.action,
    }));
  },
);

// ---------------------------------------------------------------------------
// 9. Extensions, Regex, Quick Replies & Variables (6 tools)
// ---------------------------------------------------------------------------

server.tool(
  "st.extension.registry",
  "List ST extensions, plugins & active script carriers; call with {}.",
  {},
  async () => textResult(await control.extensionRegistry()),
);

server.tool(
  "st.extension.manage",
  "Install, toggle, update, uninstall, configure, or inspect git extensions.",
  {
    action: z.enum([
      "install",
      "set_enabled",
      "update",
      "uninstall",
      "settings_get",
      "settings_update",
      "git_version",
      "git_branches",
      "git_switch_branch",
    ]).describe("Operation: 'settings_get'/'git_version'/'git_branches' (read-only), or 'install' (isolated staging, disabled by default)/'set_enabled'/'update'/'uninstall'/'settings_update'/'git_switch_branch'."),
    url: z.string().min(1).optional().describe("Git repository HTTPS URL for action='install'."),
    branch: z.string().min(1).max(120).optional().describe("Git branch name for action='install' or 'git_switch_branch'."),
    extensionName: z.string().min(1).max(200).optional().describe("Installed extension name (built-in/reserved extensions cannot be uninstalled)."),
    enabled: z.boolean().optional().describe("Target enabled state for action='set_enabled'."),
    extensionKey: z.string().min(1).max(200).optional().describe("Key under extension_settings for 'settings_get'/'settings_update'."),
    patch: z.record(z.unknown()).optional().describe("Config object for action='settings_update' (supports $NORA_ACTIVE_API_* and $NORA_PROFILE_API_*:<profile> server-side placeholders; optional when scriptPatch is provided for tavern_helper)."),
    scriptPatch: z.array(z.object({
      id: z.string().min(1).max(200).optional(),
      name: z.string().min(1).max(200).optional(),
      enabled: z.boolean().optional(),
      buttonEnabled: z.boolean().optional(),
      buttons: z.array(z.object({
        name: z.string().min(1).max(200),
        visible: z.boolean(),
      })).min(1).max(50).optional(),
    })).min(1).max(100).optional().describe("In-place toggle for global tavern_helper scripts and button visibility when action='settings_update' and extensionKey='tavern_helper'."),
    allowSecretWrite: z.boolean().optional().describe("Explicit opt-in required only when writing a raw secret literal in action='settings_update' instead of $NORA_ACTIVE_API_KEY / $NORA_PROFILE_API_KEY:<profile>."),
    replace: z.boolean().optional().describe("Replace whole extension_settings.<extensionKey> instead of merging."),
    global: z.boolean().optional().describe("Target global extension directory for git actions."),
    maxChars: z.number().int().min(500).max(32000).optional().describe("Character cap for action='settings_get'."),
    full: z.boolean().optional().describe("Return full non-secret config in action='settings_get'."),
    confirm: z.boolean().optional(),
  },
  async (request) => {
    switch (request.action) {
      case "install":
        return textResult(await vanilla.installExtension({
          url: requireString(request.url, "url"),
          branch: request.branch,
          confirm: request.confirm,
        }));
      case "set_enabled":
        if (typeof request.enabled !== "boolean") {
          throw new NoraRequestError("'enabled' boolean is required when action='set_enabled'.", "NORA_INVALID_ARGUMENT");
        }
        return textResult(await vanilla.setExtensionEnabled({
          extensionName: requireString(request.extensionName, "extensionName"),
          enabled: request.enabled,
          confirm: request.confirm,
        }));
      case "update":
        return textResult(await extPersona.updateExtension({
          extensionName: requireString(request.extensionName, "extensionName"),
          confirm: request.confirm,
        }));
      case "uninstall":
        return textResult(await extPersona.uninstallExtension({
          extensionName: requireString(request.extensionName, "extensionName"),
          confirm: request.confirm,
        }));
      case "settings_get":
        return textResult(await extPersona.getExtensionSettings({
          extensionKey: requireString(request.extensionKey, "extensionKey"),
          maxChars: request.maxChars,
          full: request.full,
        }));
      case "settings_update": {
        const hasPatch = Boolean(request.patch && typeof request.patch === "object");
        const hasScriptPatch = Array.isArray(request.scriptPatch) && request.scriptPatch.length > 0;
        if (!hasPatch && !hasScriptPatch) {
          throw new NoraRequestError("'patch' object or 'scriptPatch' array is required when action='settings_update'.", "NORA_INVALID_ARGUMENT");
        }
        return textResult(await extPersona.updateExtensionSettings({
          extensionKey: requireString(request.extensionKey, "extensionKey"),
          patch: request.patch,
          scriptPatch: request.scriptPatch,
          allowSecretWrite: request.allowSecretWrite,
          replace: request.replace,
          confirm: request.confirm,
        }));
      }
      case "git_version":
      case "git_branches":
      case "git_switch_branch":
        return textResult(await extPersona.manageExtensionGit({
          action: request.action === "git_version"
            ? "version"
            : (request.action === "git_branches" ? "branches" : "switch_branch"),
          extensionName: requireString(request.extensionName, "extensionName"),
          branch: request.branch,
          global: request.global,
          confirm: request.confirm,
        }));
    }
  },
);

server.tool(
  "st.regex.registry",
  "List global or preset ST regex scripts with L2 drill-down.",
  {
    scope: z.enum(["global", "preset"]).optional().describe("Regex scope to inspect (default 'global')."),
    presetName: z.string().min(1).max(200).optional().describe("Preset name when scope='preset'."),
    apiId: presetApiEnum.optional().describe("Preset category when scope='preset' (default 'openai')."),
    id: z.string().min(1).max(160).optional().describe("L2 drill-down by regex script ID."),
    scriptName: z.string().min(1).max(200).optional().describe("L2 drill-down by scriptName."),
    full: z.boolean().optional().describe("Return full untruncated regex fields."),
    maxFieldChars: z.number().int().min(80).max(50000).optional().describe("Per-field preview cap."),
    maxScripts: z.number().int().min(1).max(200).optional().describe("Maximum scripts returned."),
    maxChars: z.number().int().min(1000).max(48000).optional().describe("Total response character budget."),
  },
  async (request) => textResult(await control.regexRegistry(request)),
);

server.tool(
  "st.regex.manage",
  "Upsert, toggle, delete, reorder, or dry-run ST regex scripts.",
  {
    action: z.enum(["upsert", "set_enabled", "delete", "reorder", "preset_upsert", "preset_delete", "dry_run"]).describe("Operation: 'dry_run' (read-only ReDoS-safe preview), or mutations across global/character/preset scopes."),
    scope: z.enum(["global", "character", "preset"]).optional().describe("Target regex scope (default 'global')."),
    avatar: z.string().min(1).max(200).optional().describe("Character avatar when scope='character'."),
    presetName: z.string().min(1).max(200).optional().describe("Preset name when scope='preset' or action='preset_*'."),
    apiId: presetApiEnum.optional().describe("Preset category (default 'openai')."),
    orderedIds: z.array(z.string().min(1).max(200)).max(300).optional().describe("Ordered list of script IDs for action='reorder'."),
    id: z.string().min(1).max(160).optional().describe("Target regex script ID."),
    scriptName: z.string().min(1).max(200).optional().describe("Regex script display name."),
    findRegex: z.string().min(1).max(20000).optional().describe("Regex pattern string (e.g. '/foo/gi')."),
    replaceString: z.string().max(50000).optional().describe("Replacement template string."),
    trimStrings: z.array(z.string().max(1000)).max(50).optional().describe("Substrings stripped from captured matches."),
    placement: z.array(z.number().int().min(1).max(6)).max(10).optional().describe("ST placement targets (1=user, 2=AI, 3=slash, 5=worldinfo, 6=reasoning)."),
    enabled: z.boolean().optional().describe("Target enabled state for action='set_enabled'."),
    disabled: z.boolean().optional().describe("Disabled flag for action='upsert'/'preset_upsert'."),
    markdownOnly: z.boolean().optional().describe("Apply regex only to display markdown."),
    promptOnly: z.boolean().optional().describe("Apply regex only to prompt sent to LLM."),
    runOnEdit: z.boolean().optional().describe("Re-run regex when messages are edited."),
    substituteRegex: z.union([z.literal(0), z.literal(1), z.literal(2)]).optional().describe("Macro substitution mode (0=none, 1=raw, 2=escaped)."),
    minDepth: z.number().int().min(0).max(10000).nullable().optional().describe("Minimum message depth."),
    maxDepth: z.number().int().min(0).max(10000).nullable().optional().describe("Maximum message depth."),
    allowPresetRegex: z.boolean().optional().describe("Auto-authorize preset regex on preset_upsert."),
    allowDisableHeavyFrontend: z.boolean().optional().describe("Explicit opt-in required only when disabling/deleting >2000-char heavy HTML/Vue card regex."),
    sampleText: z.string().max(16000).optional().describe("Sample input text for action='dry_run'."),
    includeDisabled: z.boolean().optional().describe("Include disabled scripts in action='dry_run'."),
    confirm: z.boolean().optional(),
  },
  async (request) => {
    if (request.action === "upsert") {
      return textResult(await presetsRegexQr.upsertRegex({
        scope: request.scope === "character" ? "character" : "global",
        avatar: request.avatar,
        id: request.id,
        scriptName: requireString(request.scriptName, "scriptName"),
        findRegex: requireString(request.findRegex, "findRegex"),
        replaceString: request.replaceString ?? "",
        trimStrings: request.trimStrings,
        placement: request.placement,
        disabled: request.disabled,
        markdownOnly: request.markdownOnly,
        promptOnly: request.promptOnly,
        runOnEdit: request.runOnEdit,
        substituteRegex: request.substituteRegex,
        minDepth: request.minDepth,
        maxDepth: request.maxDepth,
        allowDisableHeavyFrontend: request.allowDisableHeavyFrontend,
        confirm: request.confirm,
      }));
    }
    if (request.action === "set_enabled") {
      if (typeof request.enabled !== "boolean") {
        throw new NoraRequestError("'enabled' boolean is required when action='set_enabled'.", "NORA_INVALID_ARGUMENT");
      }
      return textResult(await presetsRegexQr.setRegexEnabled({
        scope: request.scope === "character" ? "character" : "global",
        avatar: request.avatar,
        id: request.id,
        scriptName: request.scriptName,
        enabled: request.enabled,
        allowDisableHeavyFrontend: request.allowDisableHeavyFrontend,
        confirm: request.confirm,
      }));
    }
    if (request.action === "delete") {
      return textResult(await presetsRegexQr.deleteRegex({
        scope: request.scope === "character" ? "character" : "global",
        avatar: request.avatar,
        id: request.id,
        scriptName: request.scriptName,
        allowDisableHeavyFrontend: request.allowDisableHeavyFrontend,
        confirm: request.confirm,
      }));
    }
    return textResult(await presetsRegexQr.manageRegex({
      ...request,
      action: request.action,
    }));
  },
);

server.tool(
  "st.quick_reply.manage",
  "List, upsert, delete, bind, or edit Quick Reply V2 sets and buttons.",
  {
    action: z.enum([
      "list",
      "upsert_set",
      "delete_set",
      "bind_character",
      "unbind_character",
      "add_item",
      "update_item",
      "delete_item",
    ]).describe("Operation: 'list' (read-only registry), set-level upsert/delete, character bind/unbind, or single-button edits."),
    name: z.string().min(1).max(200).optional().describe("Quick Reply set name (required for all actions except 'list')."),
    setName: z.string().min(1).max(200).optional().describe("Optional set filter for action='list'."),
    avatar: z.string().min(1).max(200).optional().describe("Character avatar for bind_character/unbind_character."),
    isVisible: z.boolean().optional().describe("Show bound set bar for bind_character."),
    disableSend: z.boolean().optional().describe("Prevent auto-send for upsert_set."),
    placeBeforeInput: z.boolean().optional().describe("Place QR bar before input for upsert_set."),
    injectInput: z.boolean().optional().describe("Inject QR text into input box for upsert_set."),
    color: z.string().max(80).optional().describe("Set button color for upsert_set."),
    enableGlobal: z.boolean().optional().describe("Toggle global active setList for upsert_set."),
    qrList: z.array(z.object({
      id: z.number().int().min(0).optional(),
      label: z.string().min(1).max(120),
      title: z.string().max(300).optional(),
      message: z.string().max(50000),
      isHidden: z.boolean().optional(),
      automationId: z.string().max(120).optional(),
      executeOnStartup: z.boolean().optional(),
      executeOnUser: z.boolean().optional(),
      executeOnAi: z.boolean().optional(),
      executeOnChatChange: z.boolean().optional(),
      executeOnGroupMemberDraft: z.boolean().optional(),
      executeOnNewChat: z.boolean().optional(),
    })).max(200).optional().describe("Full button array for action='upsert_set'."),
    id: z.number().int().min(0).optional().describe("Button numeric ID for update_item/delete_item."),
    label: z.string().min(1).max(120).optional().describe("Button label for update_item/delete_item."),
    item: z.object({
      id: z.number().int().min(0).optional(),
      label: z.string().min(1).max(120).optional(),
      title: z.string().max(300).optional(),
      message: z.string().max(50000).optional(),
      isHidden: z.boolean().optional(),
      automationId: z.string().max(120).optional(),
      executeOnStartup: z.boolean().optional(),
      executeOnUser: z.boolean().optional(),
      executeOnAi: z.boolean().optional(),
      executeOnChatChange: z.boolean().optional(),
      executeOnGroupMemberDraft: z.boolean().optional(),
      executeOnNewChat: z.boolean().optional(),
    }).optional().describe("Single button payload for add_item/update_item."),
    full: z.boolean().optional().describe("Expand full messages in action='list'."),
    maxMessageChars: z.number().int().min(80).max(50000).optional().describe("Per-button message cap in action='list'."),
    maxSets: z.number().int().min(1).max(100).optional().describe("Max sets returned in action='list'."),
    maxRepliesPerSet: z.number().int().min(1).max(200).optional().describe("Max buttons per set in action='list'."),
    maxChars: z.number().int().min(1000).max(48000).optional().describe("Total response cap in action='list'."),
    confirm: z.boolean().optional(),
  },
  async (request) => {
    if (request.action === "list") {
      return textResult(await control.quickReplyRegistry({
        setName: request.setName || request.name,
        full: request.full,
        maxMessageChars: request.maxMessageChars,
        maxSets: request.maxSets,
        maxRepliesPerSet: request.maxRepliesPerSet,
        maxChars: request.maxChars,
      }));
    }
    const name = requireString(request.name || request.setName, "name");
    if (request.action === "upsert_set") {
      if (!Array.isArray(request.qrList)) {
        throw new NoraRequestError("'qrList' array is required when action='upsert_set'.", "NORA_INVALID_ARGUMENT");
      }
      return textResult(await presetsRegexQr.upsertQuickReplySet({
        name,
        disableSend: request.disableSend,
        placeBeforeInput: request.placeBeforeInput,
        injectInput: request.injectInput,
        color: request.color,
        qrList: request.qrList,
        enableGlobal: request.enableGlobal,
        confirm: request.confirm,
      }));
    }
    if (request.action === "delete_set") {
      return textResult(await presetsRegexQr.deleteQuickReplySet({
        name,
        confirm: request.confirm,
      }));
    }
    return textResult(await presetsRegexQr.manageQuickReply({
      action: request.action,
      name,
      avatar: request.avatar,
      isVisible: request.isVisible,
      id: request.id,
      label: request.label,
      item: request.item,
      confirm: request.confirm,
    }));
  },
);

server.tool(
  "st.variables.manage",
  "Read/write chat, global, or character sub-API vars ($NORA_ACTIVE_API_*).",
  {
    action: z.enum(["get", "set", "delete"]).describe("Operation: 'get' (read-only, masks sensitive fields as '<REDACTED>'), 'set', or 'delete'."),
    scope: z.enum(["global", "local", "character"]).optional().describe("Variable scope: 'global', 'local' (chat metadata + latest floor message.variables on get), or 'character' (tavern_helper.variables, e.g. in-card phone sub-API settings)."),
    avatar: z.string().min(1).max(200).optional().describe("Character avatar filename (required for scope='character' or single-chat scope='local')."),
    chatFile: z.string().min(1).max(260).optional().describe("Chat filename for scope='local' (optional for single-character chats when avatar is provided; auto-resolves active/latest chat)."),
    isGroup: z.boolean().optional().describe("Set true for group chat scope='local'."),
    key: z.string().min(1).max(200).optional().describe("Variable key or dot-path for existing nested objects (e.g. 'subApi.apiurl'; required for 'set'/'delete', optional filter for 'get')."),
    value: z.unknown().optional().describe("Value for action='set'. For sub-API fields, pass server-side secret-free placeholders '$NORA_ACTIVE_API_URL', '$NORA_ACTIVE_API_KEY', '$NORA_ACTIVE_API_MODEL', '$NORA_ACTIVE_API_SOURCE', or '$NORA_PROFILE_API_{URL,KEY,MODEL,SOURCE}:<profileIdOrName>' without exposing plaintext keys."),
    allowSecretWrite: z.boolean().optional().describe("Explicit opt-in required only when writing a raw secret literal directly instead of $NORA_ACTIVE_API_KEY / $NORA_PROFILE_API_KEY:<profile>."),
    maxChars: z.number().int().min(500).max(16000).optional().describe("Response character budget for action='get'."),
    confirm: z.boolean().optional(),
  },
  async (request) => textResult(await chatGroupBgConn.manageVariables(request)),
);

// ---------------------------------------------------------------------------
// 10. Player User Personas & Tags (2 tools)
// ---------------------------------------------------------------------------

server.tool(
  "st.user_persona.manage",
  "List, upsert, delete, upload avatar, or switch ST player User Personas.",
  {
    action: z.enum(["list", "upsert", "delete", "list_avatars", "upload_avatar", "switch_active"]).describe("Operation (strictly isolated from Nora SOUL.md): 'list'/'list_avatars' (read-only) or persona mutations."),
    avatarId: z.string().min(1).max(200).optional().describe("Persona avatar filename ID (e.g. 'hero.png'). Auto-generates placeholder PNG on upsert if missing."),
    name: z.string().min(1).max(160).optional().describe("Player persona display name (required for action='upsert')."),
    description: z.string().max(100000).optional().describe("Player persona background description."),
    title: z.string().max(200).optional().describe("Persona list subtitle."),
    position: z.number().int().min(0).max(9).optional().describe("Prompt injection position (0..9)."),
    depth: z.number().int().min(0).max(1000).optional().describe("In-chat injection depth."),
    role: z.number().int().min(0).max(2).optional().describe("Prompt role: 0=system, 1=user, 2=assistant."),
    lorebook: z.string().max(200).optional().describe("Persona-bound worldbook name."),
    connections: z.array(z.object({
      type: z.enum(["character", "group"]),
      id: z.string().min(1).max(200),
    })).max(200).optional().describe("Character/group locks bound to this persona."),
    setDefault: z.boolean().optional().describe("Set as global default persona (keep false for single-card personas)."),
    filePath: z.string().min(1).optional().describe("Local image file (<=12 MiB) for action='upload_avatar'."),
    overwriteName: z.string().min(1).max(200).optional().describe("Target filename for action='upload_avatar'."),
    full: z.boolean().optional().describe("Expand full descriptions in action='list'."),
    maxDescriptionChars: z.number().int().min(80).max(50000).optional().describe("Description preview cap in action='list'."),
    confirm: z.boolean().optional(),
  },
  async (request) => {
    if (request.action === "list") {
      return textResult(await extPersona.listUserPersonas({
        avatarId: request.avatarId,
        full: request.full,
        maxDescriptionChars: request.maxDescriptionChars,
      }));
    }
    if (request.action === "upsert") {
      return textResult(await extPersona.upsertUserPersona({
        avatarId: requireString(request.avatarId, "avatarId"),
        name: requireString(request.name, "name"),
        description: request.description,
        title: request.title,
        position: request.position,
        depth: request.depth,
        role: request.role,
        lorebook: request.lorebook,
        connections: request.connections,
        setDefault: request.setDefault,
        confirm: request.confirm,
      }));
    }
    if (request.action === "delete") {
      return textResult(await extPersona.deleteUserPersona({
        avatarId: requireString(request.avatarId, "avatarId"),
        confirm: request.confirm,
      }));
    }
    return textResult(await extPersona.manageUserPersona({
      action: request.action,
      filePath: request.filePath,
      overwriteName: request.overwriteName,
      avatarId: request.avatarId,
      setDefault: request.setDefault,
      confirm: request.confirm,
    }));
  },
);

server.tool(
  "st.tag.manage",
  "List, create, update, delete, assign ST tags, or toggle favorites.",
  {
    action: z.enum(["list", "create", "update", "delete", "assign", "unassign", "set_favorite"]).describe("Operation: 'list' (read-only) or tag/folder/favorite mutations."),
    id: z.string().min(1).max(160).optional().describe("Tag ID for update/delete."),
    name: z.string().min(1).max(160).optional().describe("Tag name."),
    newName: z.string().min(1).max(160).optional().describe("Renamed tag name for action='update'."),
    color: z.string().max(80).optional().describe("Tag foreground/accent color."),
    color2: z.string().max(80).optional().describe("Tag secondary/background color."),
    folderType: z.enum(["NONE", "OPEN", "CLOSED"]).optional().describe("Tag folder display behavior."),
    avatar: z.string().min(1).max(200).optional().describe("Character avatar for list/assign/unassign/set_favorite."),
    entityKey: z.string().min(1).max(200).optional().describe("Entity key (character avatar or group ID) for assign/unassign."),
    tagIds: z.array(z.string().min(1).max(160)).max(100).optional().describe("Tag IDs to assign or unassign."),
    tagNames: z.array(z.string().min(1).max(160)).max(100).optional().describe("Tag names to assign or unassign."),
    fav: z.boolean().optional().describe("Favorite toggle for action='set_favorite'."),
    confirm: z.boolean().optional(),
  },
  async (request) => {
    if (request.action === "list") {
      return textResult(await charWorldbook.listTags({ avatar: request.avatar }));
    }
    return textResult(await charWorldbook.manageTag({
      ...request,
      action: request.action,
    }));
  },
);

// ---------------------------------------------------------------------------
// 11. Advanced Built-in Modules & Snapshots (9 tools)
// ---------------------------------------------------------------------------

server.tool(
  "st.snapshot.manage",
  "List, create, or restore ST native & zero-secret pre-edit snapshots.",
  {
    action: z.enum(["list_st", "list_pre_edit", "make_st", "restore_st"]).describe("Operation: 'list_st'/'list_pre_edit' (read-only) or 'make_st'/'restore_st'."),
    name: z.string().min(1).max(260).optional().describe("Native ST snapshot filename for action='restore_st'."),
    domain: z.enum(["preset", "worldbook", "regex", "quick-reply", "character", "appearance", "tag", "theme", "persona", "variables", "snapshot", "ledger", "advanced"]).optional().describe("Optional domain filter for action='list_pre_edit'."),
    limit: z.number().int().min(1).max(200).optional().describe("Maximum snapshot entries returned."),
    confirm: z.boolean().optional(),
  },
  async (request) => textResult(await manageSnapshots(config, http, request)),
);

server.tool(
  "st.databank.manage",
  "List, upload, toggle, or delete ST Data Bank attachments.",
  {
    action: z.enum(["list", "upload", "delete", "set_disabled"]).describe("Operation: 'list' (read-only) or attachment mutations."),
    scope: z.enum(["global", "character", "all"]).optional().describe("Attachment scope filter/target."),
    avatar: z.string().min(1).max(200).optional().describe("Character avatar for character-scoped attachments."),
    filePath: z.string().min(1).optional().describe("Local file path (<=12 MiB) for action='upload'."),
    name: z.string().min(1).max(260).optional().describe("Attachment filename."),
    url: z.string().min(1).max(500).optional().describe("Attachment URL path for delete/set_disabled."),
    disabled: z.boolean().optional().describe("Disabled state for action='set_disabled'."),
    limit: z.number().int().min(1).max(200).optional().describe("Max attachments returned in action='list'."),
    maxChars: z.number().int().min(500).max(16000).optional().describe("Character cap in action='list'."),
    confirm: z.boolean().optional(),
  },
  async (request) => textResult(await advancedModules.manageDatabank(request)),
);

server.tool(
  "st.summarize.manage",
  "Read or update ST Summarize settings & chat header memory (0 LLM calls).",
  {
    action: z.enum(["get_settings", "update_settings", "get_chat_memory", "set_chat_memory"]).describe("Operation: read-only get_* or write update_settings/set_chat_memory."),
    patch: stSummarizePatchSchema.optional().describe("Typed ST 1.20.1 Summarize settings patch."),
    avatar: z.string().min(1).max(200).optional().describe("Character avatar for chat memory actions."),
    chatFile: z.string().min(1).max(260).optional().describe("Chat filename for chat memory actions."),
    isGroup: z.boolean().optional().describe("Set true for group chat memory."),
    memory: z.union([z.string().max(100000), stChatMemoryObjectSchema, z.null()]).optional().describe("Chat header memory string/object (or null to clear)."),
    maxChars: z.number().int().min(500).max(16000).optional().describe("Response character budget."),
    confirm: z.boolean().optional(),
  },
  async (request) => textResult(await advancedModules.manageSummarize(request)),
);

server.tool(
  "st.vectors.manage",
  "Read/update ST Vector Storage settings and list, delete, or purge indices.",
  {
    action: z.enum(["get_settings", "update_settings", "list", "delete", "purge", "purge_all"]).describe("Operation: 'get_settings'/'list' (read-only) or write/purge actions."),
    patch: stVectorsPatchSchema.optional().describe("Typed non-secret ST 1.20.1 Vector Storage settings patch."),
    collectionId: z.string().min(1).max(260).optional().describe("Vector collection ID for list/delete/purge."),
    source: z.string().min(1).max(80).optional().describe("Embedding source filter."),
    hashes: z.array(z.union([z.number(), z.string()])).max(1000).optional().describe("Chunk hashes to remove in action='delete'."),
    limit: z.number().int().min(1).max(1000).optional().describe("Max vector items returned in action='list'."),
    maxChars: z.number().int().min(500).max(16000).optional().describe("Response character budget."),
    confirm: z.boolean().optional(),
  },
  async (request) => textResult(await advancedModules.manageVectors(request)),
);

server.tool(
  "st.translate.manage",
  "Read or update non-secret ST Translate settings (zero external calls).",
  {
    action: z.enum(["get_settings", "update_settings"]).describe("Operation: 'get_settings' (read-only) or 'update_settings'."),
    patch: stTranslatePatchSchema.optional().describe("Typed non-secret ST 1.20.1 Translate settings patch."),
    maxChars: z.number().int().min(500).max(16000).optional().describe("Response character budget."),
    confirm: z.boolean().optional(),
  },
  async (request) => textResult(await advancedModules.manageTranslate(request)),
);

server.tool(
  "st.sprites.manage",
  "List, upload, delete, or configure ST character expression sprites.",
  {
    action: z.enum(["list", "upload", "delete", "update_settings"]).describe("Operation: 'list' (read-only) or sprite/settings mutations."),
    name: z.string().min(1).max(260).optional().describe("Character sprite folder name."),
    label: z.string().min(1).max(120).optional().describe("Expression emotion label (e.g. 'joy')."),
    spriteName: z.string().min(1).max(120).optional().describe("Sprite filename for delete."),
    filePath: z.string().min(1).optional().describe("Local sprite image path (<=12 MiB) for action='upload'."),
    expressions: stSpritesExpressionsPatchSchema.optional().describe("Typed ST expressions settings patch."),
    expressionOverrides: z.array(stExpressionOverrideSchema).max(500).optional().describe("Character expression folder overrides."),
    limit: z.number().int().min(1).max(200).optional().describe("Max sprites listed."),
    maxChars: z.number().int().min(500).max(16000).optional().describe("Response character budget."),
    confirm: z.boolean().optional(),
  },
  async (request) => textResult(await advancedModules.manageSprites(request)),
);

server.tool(
  "st.gallery.manage",
  "List, upload, or delete existing ST Gallery image files.",
  {
    action: z.enum(["list_folders", "list", "upload", "delete"]).describe("Operation: 'list_folders'/'list' (read-only) or 'upload'/'delete'."),
    folder: z.string().min(1).max(200).optional().describe("Gallery subfolder name."),
    sortField: z.enum(["date", "name"]).optional().describe("Sort field for action='list'."),
    sortOrder: z.enum(["asc", "desc"]).optional().describe("Sort direction for action='list'."),
    filePath: z.string().min(1).optional().describe("Local image file (<=12 MiB) for action='upload'."),
    filename: z.string().min(1).max(200).optional().describe("Target filename for action='upload'."),
    imagePath: z.string().min(1).max(500).optional().describe("Existing gallery image path for action='delete'."),
    limit: z.number().int().min(1).max(200).optional().describe("Max images listed."),
    confirm: z.boolean().optional(),
  },
  async (request) => textResult(await advancedModules.manageGallery(request)),
);

server.tool(
  "st.assets.manage",
  "List or delete ST asset packs (bgm, ambient, blip, live2d, vrm, card).",
  {
    action: z.enum(["list", "list_character", "delete"]).describe("Operation: 'list'/'list_character' (read-only) or 'delete'."),
    name: z.string().min(1).max(200).optional().describe("Character name for action='list_character' or asset pack name."),
    category: z.enum(["bgm", "ambient", "blip", "live2d", "vrm", "character"]).optional().describe("Asset category."),
    filename: z.string().min(1).max(260).optional().describe("Asset filename to delete."),
    limit: z.number().int().min(1).max(200).optional().describe("Max assets listed."),
    maxChars: z.number().int().min(500).max(16000).optional().describe("Response character budget."),
    confirm: z.boolean().optional(),
  },
  async (request) => textResult(await advancedModules.manageAssets(request)),
);

server.tool(
  "st.advanced_ui.manage",
  "Read/update ST Logit Bias presets, CFG Scale, and MovingUI layout.",
  {
    action: z.enum(["get", "update_logit_bias", "update_cfg", "update_moving_ui"]).describe("Operation: 'get' (read-only) or targeted advanced UI updates."),
    biasPresetSelected: z.string().max(200).nullable().optional().describe("Selected Logit Bias preset name (or null)."),
    biasPresets: z.record(z.array(z.object({
      text: z.string().max(500),
      value: z.number().min(-100).max(100),
      id: z.string().max(120).optional(),
    })).max(500)).optional().describe("Logit Bias preset definitions map."),
    deletePresetName: z.string().min(1).max(200).optional().describe("Logit Bias preset name to remove."),
    cfg: stCfgPatchSchema.optional().describe("Typed CFG Scale settings patch."),
    movingUI: z.boolean().optional().describe("Enable or disable MovingUI draggable panels."),
    movingUIPreset: z.string().max(200).optional().describe("Active MovingUI preset name (e.g. 'Default' or 'Anti-bond')."),
    movingUIState: z.record(stMovingUiPanelStateSchema).optional().describe("Panel position/size overrides."),
    resetMovingUIState: z.boolean().optional().describe("Reset custom MovingUI panel positions."),
    maxChars: z.number().int().min(500).max(16000).optional().describe("Response character budget."),
    confirm: z.boolean().optional(),
  },
  async (request) => textResult(await advancedModules.manageAdvancedUi(request)),
);

server.tool(
  "st.ledger.read",
  "Read Nora Story Ledger chapters & threads; {characterAvatar?,chatFile?}. Zero LLM calls and bounded folding.",
  {
    characterAvatar: z.string().min(1).max(200).optional().describe("Character avatar filename or display name; omit to auto-pick active/recent character."),
    chatFile: z.string().min(1).max(260).optional().describe("Optional chat filename (with or without .jsonl); omit for latest chat."),
    maxChars: z.number().int().min(1000).max(24000).optional().describe("Output character budget for bounded folding (default 10000, max 24000)."),
  },
  async (request) => textResult(await ledgerPlane.readLedger(request)),
);

server.tool(
  "st.ledger.manage",
  "Manage Nora Story Ledger switches, model routing, catchup, or rebuild.",
  {
    action: z.enum(["status", "set_enabled", "configure_model", "rebuild", "catchup", "skip_history"]).describe("Operation: 'status' (read-only), 'set_enabled', 'configure_model', 'rebuild', 'catchup', or 'skip_history'."),
    enabled: z.boolean().optional().describe("Target enabled state for action='set_enabled' (global or per-character)."),
    characterAvatar: z.string().min(1).max(200).optional().describe("Optional character avatar/name for per-card set_enabled, catchup, skip_history, or rebuild."),
    chatFile: z.string().min(1).max(260).optional().describe("Optional chat filename for catchup, skip_history, or rebuild (defaults to latest active chat)."),
    mode: z.enum(["follow_main", "profile", "custom"]).optional().describe("Background summarizer routing mode for action='configure_model'."),
    profileId: z.string().min(1).max(200).optional().describe("Saved ST Connection Manager profile ID for mode='profile'."),
    profileName: z.string().min(1).max(200).optional().describe("Saved ST Connection Manager profile name for mode='profile'."),
    customSource: z.string().min(1).max(80).optional().describe("Provider source (e.g. 'custom', 'openai') or $NORA_ACTIVE_API_SOURCE / $NORA_PROFILE_API_SOURCE:<id>."),
    customUrl: z.string().min(1).max(500).optional().describe("Custom endpoint URL or $NORA_ACTIVE_API_URL / $NORA_PROFILE_API_URL:<id> placeholder."),
    customModel: z.string().min(1).max(200).optional().describe("Custom model ID or $NORA_ACTIVE_API_MODEL / $NORA_PROFILE_API_MODEL:<id> placeholder."),
    apiKey: z.string().min(1).max(1000).optional().describe("API key placeholder ($NORA_ACTIVE_API_KEY / $NORA_PROFILE_API_KEY:<id>) or plaintext key (requires allowSecretWrite:true)."),
    allowSecretWrite: z.boolean().optional().describe("Explicit opt-in required to write a plaintext custom apiKey into 0o600 secrets.json."),
    keepRecentTurns: z.number().int().min(2).max(50).optional().describe("Turns kept verbatim at chat tail (default 10)."),
    chunkTurns: z.number().int().min(2).max(32).optional().describe("Turns per L1 chapter chunk (default 8)."),
    l2MergeChunks: z.number().int().min(2).max(24).optional().describe("L1 chapters merged into one L2 volume (default 6)."),
    autoMaxChunksPerRun: z.number().int().min(1).max(16).optional().describe("Max L1 chunks auto-compressed per turn (default 2, range 1..16)."),
    confirm: z.boolean().optional(),
  },
  async (request) => textResult(await ledgerPlane.manageLedger(request)),
);

const transport = new StdioServerTransport();
await mcp.connect(transport);
