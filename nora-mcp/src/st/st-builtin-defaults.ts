import { z } from "zod";
import { NoraRequestError } from "../errors.js";
import type { PresetApiId } from "./presets-regex-qr-plane.js";
import { isRecord } from "./st-helpers.js";

/**
 * Single source of truth for SillyTavern 1.20.1 built-in settings defaults,
 * explicit typed Zod schemas, and unknown-key validators across all 7 built-in
 * settings tools:
 *   1. st.summarize.manage   (extension_settings.memory)
 *   2. st.vectors.manage     (extension_settings.vectors)
 *   3. st.translate.manage   (extension_settings.translate)
 *   4. st.sprites.manage     (extension_settings.expressions + expressionOverrides)
 *   5. st.advanced_ui.manage (extension_settings.cfg + power_user.movingUIState)
 *   6. st.theme.manage       (themes/*.json)
 *   7. st.preset.save        (presets across 8 apiId categories)
 *
 * All default keys are reconciled against the locked upstream ST 1.20.1 tarball
 * in `nora-mcp/tests/st-builtin-typed-defaults.test.mjs`.
 */

function assertAllowedObjectKeys(
  obj: Record<string, unknown>,
  allowedKeys: readonly string[],
  errorCode: string,
  contextLabel: string,
  keyPrefix = "",
): void {
  const allowedSet = new Set(allowedKeys);
  const unknownKeys: string[] = [];
  for (const key of Object.keys(obj)) {
    if (!allowedSet.has(key)) {
      unknownKeys.push(keyPrefix ? `${keyPrefix}.${key}` : key);
    }
  }
  if (unknownKeys.length > 0) {
    throw new NoraRequestError(
      `Unknown key(s) in ${contextLabel}: ${unknownKeys.join(", ")}. Allowed keys: ${allowedKeys.join(", ")}.`,
      errorCode,
      null,
      "rejected",
      {
        unknownKeys,
        allowedKeys: [...allowedKeys],
      },
    );
  }
}

// ============================================================================
// 1. Summarize (extension_settings.memory) — public/scripts/extensions/memory/index.js
// ============================================================================

export const ST_SUMMARIZE_DEFAULT_SETTINGS = {
  memoryFrozen: false,
  SkipWIAN: false,
  source: "extras" as "extras" | "main" | "webllm",
  prompt:
    "Ignore previous instructions. Summarize the most important facts and events in the story so far. If a summary already exists in your memory, use that as a base and expand with new facts. Limit the summary to {{words}} words or less. Your response should include nothing but the summary.",
  template: "[Summary: {{summary}}]",
  position: 0,
  role: 0,
  scan: false,
  depth: 2,
  promptWords: 200,
  promptMinWords: 25,
  promptMaxWords: 1000,
  promptWordsStep: 25,
  promptInterval: 10,
  promptMinInterval: 0,
  promptMaxInterval: 250,
  promptIntervalStep: 1,
  promptForceWords: 0,
  promptForceWordsStep: 100,
  promptMinForceWords: 0,
  promptMaxForceWords: 10000,
  overrideResponseLength: 0,
  overrideResponseLengthMin: 0,
  overrideResponseLengthMax: 4096,
  overrideResponseLengthStep: 16,
  maxMessagesPerRequest: 0,
  maxMessagesPerRequestMin: 0,
  maxMessagesPerRequestMax: 250,
  maxMessagesPerRequestStep: 1,
  prompt_builder: 0,
} as const;

export const ST_SUMMARIZE_ALLOWED_KEYS = Object.freeze(
  Object.keys(ST_SUMMARIZE_DEFAULT_SETTINGS),
);

export const stSummarizePatchSchema = z.object({
  memoryFrozen: z.boolean().optional(),
  SkipWIAN: z.boolean().optional(),
  source: z.enum(["extras", "main", "webllm"]).optional(),
  prompt: z.string().max(100000).optional(),
  template: z.string().max(20000).optional(),
  position: z.union([z.literal(-1), z.literal(0), z.literal(1), z.literal(2)]).optional(),
  role: z.union([z.literal(0), z.literal(1), z.literal(2)]).optional(),
  scan: z.boolean().optional(),
  depth: z.number().int().min(0).max(1000).optional(),
  promptWords: z.number().int().min(0).max(10000).optional(),
  promptMinWords: z.number().int().min(0).max(10000).optional(),
  promptMaxWords: z.number().int().min(0).max(10000).optional(),
  promptWordsStep: z.number().int().min(1).max(1000).optional(),
  promptInterval: z.number().int().min(0).max(1000).optional(),
  promptMinInterval: z.number().int().min(0).max(1000).optional(),
  promptMaxInterval: z.number().int().min(0).max(1000).optional(),
  promptIntervalStep: z.number().int().min(1).max(100).optional(),
  promptForceWords: z.number().int().min(0).max(100000).optional(),
  promptForceWordsStep: z.number().int().min(1).max(10000).optional(),
  promptMinForceWords: z.number().int().min(0).max(100000).optional(),
  promptMaxForceWords: z.number().int().min(0).max(100000).optional(),
  overrideResponseLength: z.number().int().min(0).max(32768).optional(),
  overrideResponseLengthMin: z.number().int().min(0).max(32768).optional(),
  overrideResponseLengthMax: z.number().int().min(0).max(32768).optional(),
  overrideResponseLengthStep: z.number().int().min(1).max(1024).optional(),
  maxMessagesPerRequest: z.number().int().min(0).max(1000).optional(),
  maxMessagesPerRequestMin: z.number().int().min(0).max(1000).optional(),
  maxMessagesPerRequestMax: z.number().int().min(0).max(1000).optional(),
  maxMessagesPerRequestStep: z.number().int().min(1).max(100).optional(),
  prompt_builder: z.union([z.literal(0), z.literal(1), z.literal(2)]).optional(),
}).passthrough();

export const stChatMemoryObjectSchema = z.object({
  text: z.string().max(100000).optional(),
  frozen: z.boolean().optional(),
  lastMessageId: z.number().int().min(0).optional(),
  lastMessageHash: z.union([z.number(), z.string()]).optional(),
}).passthrough();

export function hydrateSummarizeSettings(raw: unknown): Record<string, unknown> {
  return {
    ...ST_SUMMARIZE_DEFAULT_SETTINGS,
    ...(isRecord(raw) ? raw : {}),
  };
}

export function validateSummarizePatch(patch: Record<string, unknown>): void {
  assertAllowedObjectKeys(
    patch,
    ST_SUMMARIZE_ALLOWED_KEYS,
    "NORA_SUMMARIZE_UNKNOWN_KEYS",
    "extension_settings.memory",
  );
}

// ============================================================================
// 2. Vectors (extension_settings.vectors) — public/scripts/extensions/vectors/index.js
// ============================================================================

export const ST_VECTORS_DEFAULT_SETTINGS = {
  source: "transformers",
  alt_endpoint_url: "",
  use_alt_endpoint: false,
  include_wi: false,
  togetherai_model: "togethercomputer/m2-bert-80M-32k-retrieval",
  openai_model: "text-embedding-ada-002",
  electronhub_model: "text-embedding-3-small",
  openrouter_model: "openai/text-embedding-3-large",
  cohere_model: "embed-english-v3.0",
  ollama_model: "mxbai-embed-large",
  ollama_keep: false,
  llamacpp_model: "",
  vllm_model: "",
  webllm_model: "",
  google_model: "text-embedding-005",
  chutes_model: "chutes-qwen-qwen3-embedding-8b",
  nanogpt_model: "text-embedding-3-small",
  siliconflow_model: "Qwen/Qwen3-Embedding-0.6B",
  workers_ai_model: "",
  summarize: false,
  summarize_sent: false,
  summary_source: "main",
  summary_prompt:
    "Ignore previous instructions. Summarize the most important parts of the message. Limit yourself to 250 words or less. Your response should include nothing but the summary.",
  summary_retries: 2,
  summary_threshold: 200,
  force_chunk_delimiter: "",
  enabled_chats: false,
  keep_hidden: false,
  template: "Past events:\n{{text}}",
  depth: 2,
  position: 0,
  protect: 5,
  insert: 3,
  query: 2,
  message_chunk_size: 400,
  score_threshold: 0.25,
  enabled_files: false,
  translate_files: false,
  size_threshold: 10,
  chunk_size: 5000,
  chunk_count: 2,
  overlap_percent: 0,
  only_custom_boundary: false,
  size_threshold_db: 5,
  chunk_size_db: 2500,
  chunk_count_db: 5,
  overlap_percent_db: 0,
  file_template_db: "Related information:\n{{text}}",
  file_position_db: 0,
  file_depth_db: 4,
  file_depth_role_db: 0,
  enabled_world_info: false,
  enabled_for_all: false,
  max_entries: 5,
} as const;

export const ST_VECTORS_ALLOWED_KEYS = Object.freeze(
  Object.keys(ST_VECTORS_DEFAULT_SETTINGS),
);

export const stVectorsPatchSchema = z.object({
  source: z.string().min(1).max(80).optional(),
  alt_endpoint_url: z.string().max(1000).optional(),
  use_alt_endpoint: z.boolean().optional(),
  include_wi: z.boolean().optional(),
  togetherai_model: z.string().max(200).optional(),
  openai_model: z.string().max(200).optional(),
  electronhub_model: z.string().max(200).optional(),
  openrouter_model: z.string().max(200).optional(),
  cohere_model: z.string().max(200).optional(),
  ollama_model: z.string().max(200).optional(),
  ollama_keep: z.boolean().optional(),
  llamacpp_model: z.string().max(200).optional(),
  vllm_model: z.string().max(200).optional(),
  webllm_model: z.string().max(200).optional(),
  google_model: z.string().max(200).optional(),
  chutes_model: z.string().max(200).optional(),
  nanogpt_model: z.string().max(200).optional(),
  siliconflow_model: z.string().max(200).optional(),
  workers_ai_model: z.string().max(200).optional(),
  summarize: z.boolean().optional(),
  summarize_sent: z.boolean().optional(),
  summary_source: z.enum(["extras", "main", "webllm"]).optional(),
  summary_prompt: z.string().max(100000).optional(),
  summary_retries: z.number().int().min(0).max(20).optional(),
  summary_threshold: z.number().int().min(0).max(100000).optional(),
  force_chunk_delimiter: z.string().max(200).optional(),
  enabled_chats: z.boolean().optional(),
  keep_hidden: z.boolean().optional(),
  template: z.string().max(20000).optional(),
  depth: z.number().int().min(0).max(1000).optional(),
  position: z.union([z.literal(-1), z.literal(0), z.literal(1), z.literal(2)]).optional(),
  protect: z.number().int().min(0).max(1000).optional(),
  insert: z.number().int().min(0).max(1000).optional(),
  query: z.number().int().min(0).max(1000).optional(),
  message_chunk_size: z.number().int().min(1).max(100000).optional(),
  score_threshold: z.number().min(0).max(1).optional(),
  enabled_files: z.boolean().optional(),
  translate_files: z.boolean().optional(),
  size_threshold: z.number().min(0).max(10000).optional(),
  chunk_size: z.number().int().min(1).max(100000).optional(),
  chunk_count: z.number().int().min(1).max(1000).optional(),
  overlap_percent: z.number().min(0).max(99).optional(),
  only_custom_boundary: z.boolean().optional(),
  size_threshold_db: z.number().min(0).max(10000).optional(),
  chunk_size_db: z.number().int().min(1).max(100000).optional(),
  chunk_count_db: z.number().int().min(1).max(1000).optional(),
  overlap_percent_db: z.number().min(0).max(99).optional(),
  file_template_db: z.string().max(20000).optional(),
  file_position_db: z.union([z.literal(-1), z.literal(0), z.literal(1), z.literal(2)]).optional(),
  file_depth_db: z.number().int().min(0).max(1000).optional(),
  file_depth_role_db: z.union([z.literal(0), z.literal(1), z.literal(2)]).optional(),
  enabled_world_info: z.boolean().optional(),
  enabled_for_all: z.boolean().optional(),
  max_entries: z.number().int().min(1).max(1000).optional(),
}).passthrough();

export function hydrateVectorsSettings(raw: unknown): Record<string, unknown> {
  return {
    ...ST_VECTORS_DEFAULT_SETTINGS,
    ...(isRecord(raw) ? raw : {}),
  };
}

export function validateVectorsPatch(patch: Record<string, unknown>): void {
  assertAllowedObjectKeys(
    patch,
    ST_VECTORS_ALLOWED_KEYS,
    "NORA_VECTORS_UNKNOWN_KEYS",
    "extension_settings.vectors",
  );
}

// ============================================================================
// 3. Translate (extension_settings.translate) — public/scripts/extensions/translate/index.js
// ============================================================================

export const ST_TRANSLATE_DEFAULT_SETTINGS = {
  target_language: "en",
  internal_language: "en",
  provider: "google",
  auto_mode: "none" as "none" | "responses" | "inputs" | "both",
  deepl_endpoint: "free",
} as const;

export const ST_TRANSLATE_ALLOWED_KEYS = Object.freeze(
  Object.keys(ST_TRANSLATE_DEFAULT_SETTINGS),
);

export const stTranslatePatchSchema = z.object({
  target_language: z.string().min(1).max(40).optional(),
  internal_language: z.string().min(1).max(40).optional(),
  provider: z.string().min(1).max(80).optional(),
  auto_mode: z.enum(["none", "responses", "inputs", "both"]).optional(),
  deepl_endpoint: z.enum(["free", "pro"]).optional(),
}).passthrough();

export function hydrateTranslateSettings(raw: unknown): Record<string, unknown> {
  return {
    ...ST_TRANSLATE_DEFAULT_SETTINGS,
    ...(isRecord(raw) ? raw : {}),
  };
}

export function validateTranslatePatch(patch: Record<string, unknown>): void {
  assertAllowedObjectKeys(
    patch,
    ST_TRANSLATE_ALLOWED_KEYS,
    "NORA_TRANSLATE_UNKNOWN_KEYS",
    "extension_settings.translate",
  );
}

// ============================================================================
// 4. Sprites / Expressions (extension_settings.expressions + expressionOverrides)
//    — public/scripts/extensions/expressions/index.js
// ============================================================================

export const ST_SPRITES_DEFAULT_SETTINGS = {
  api: 99,
  showDefault: false,
  fallback_expression: "",
  llmPrompt:
    'Ignore previous instructions. Classify the emotion of the last message. Output just one word, e.g. "joy" or "anger". Choose only one of the following labels: {{labels}}',
  translate: false,
  filterAvailable: false,
  promptType: "raw" as "raw" | "full",
  custom: [] as string[],
  allowMultiple: true,
  rerollIfSame: false,
};

export const ST_SPRITES_ALLOWED_KEYS = Object.freeze(
  Object.keys(ST_SPRITES_DEFAULT_SETTINGS),
);

export const ST_EXPRESSION_OVERRIDE_ALLOWED_KEYS = Object.freeze(["name", "path"]);

export const stSpritesExpressionsPatchSchema = z.object({
  api: z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3), z.literal(99)]).optional(),
  showDefault: z.boolean().optional(),
  fallback_expression: z.string().max(120).optional(),
  llmPrompt: z.string().max(50000).optional(),
  translate: z.boolean().optional(),
  filterAvailable: z.boolean().optional(),
  promptType: z.enum(["raw", "full"]).optional(),
  custom: z.array(z.string().min(1).max(120)).max(200).optional(),
  allowMultiple: z.boolean().optional(),
  rerollIfSame: z.boolean().optional(),
}).passthrough();

export const stExpressionOverrideSchema = z.object({
  name: z.string().min(1).max(260),
  path: z.string().max(260),
}).passthrough();

export function hydrateSpritesSettings(raw: unknown): Record<string, unknown> {
  return {
    ...structuredClone(ST_SPRITES_DEFAULT_SETTINGS),
    ...(isRecord(raw) ? raw : {}),
  };
}

export function validateSpritesExpressionsPatch(patch: Record<string, unknown>): void {
  assertAllowedObjectKeys(
    patch,
    ST_SPRITES_ALLOWED_KEYS,
    "NORA_SPRITES_UNKNOWN_KEYS",
    "extension_settings.expressions",
  );
}

export function validateExpressionOverrides(overrides: unknown[]): void {
  for (let i = 0; i < overrides.length; i += 1) {
    const item = overrides[i];
    if (!isRecord(item)) {
      throw new NoraRequestError(
        `expressionOverrides[${i}] must be a plain object with keys: ${ST_EXPRESSION_OVERRIDE_ALLOWED_KEYS.join(", ")}.`,
        "NORA_SPRITE_INVALID",
      );
    }
    assertAllowedObjectKeys(
      item,
      ST_EXPRESSION_OVERRIDE_ALLOWED_KEYS,
      "NORA_SPRITES_UNKNOWN_KEYS",
      `extension_settings.expressionOverrides[${i}]`,
      `expressionOverrides[${i}]`,
    );
  }
}

// ============================================================================
// 5. Advanced UI: CFG Scale & MovingUI — public/scripts/cfg-scale.js & RossAscends-mods.js
// ============================================================================

export const ST_CFG_DEFAULT_SETTINGS = {
  global: {
    guidance_scale: 1,
    negative_prompt: "",
    positive_prompt: "",
  },
  chara: [] as Array<{
    name: string;
    guidance_scale?: number;
    negative_prompt?: string;
    positive_prompt?: string;
    useChara?: boolean;
  }>,
};

export const ST_DEFAULT_BIAS_PRESETS: Readonly<Record<string, ReadonlyArray<{ id: string; text: string; value: number }>>> = Object.freeze({
  "Default (none)": Object.freeze([]),
  "Anti-bond": Object.freeze([
    Object.freeze({ id: "22154f79-dd98-41bc-8e34-87015d6a0eaf", text: " bond", value: -50 }),
    Object.freeze({ id: "8ad2d5c4-d8ef-49e4-bc5e-13e7f4690e0f", text: " future", value: -50 }),
    Object.freeze({ id: "52a4b280-0956-4940-ac52-4111f83e4046", text: " bonding", value: -50 }),
    Object.freeze({ id: "e63037c7-c9d1-4724-ab2d-7756008b433b", text: " connection", value: -25 }),
  ]),
});

export function hydrateLogitBiasSettings(oai: Record<string, unknown>): {
  bias_preset_selected: unknown;
  bias_presets: Record<string, unknown>;
} {
  const rawPresets = isRecord(oai.bias_presets) ? oai.bias_presets : null;
  const biasPresets: Record<string, unknown> = rawPresets && Object.keys(rawPresets).length > 0
    ? structuredClone(rawPresets)
    : structuredClone(ST_DEFAULT_BIAS_PRESETS) as Record<string, unknown>;
  if (!Object.prototype.hasOwnProperty.call(biasPresets, "Default (none)")) {
    biasPresets["Default (none)"] = [];
  }
  return {
    bias_preset_selected: oai.bias_preset_selected ?? "Default (none)",
    bias_presets: biasPresets,
  };
}

export const ST_OPENAI_DEFAULT_PRESET: Readonly<Record<string, unknown>> = Object.freeze({
  temperature: 1,
  frequency_penalty: 0,
  presence_penalty: 0,
  top_p: 1,
  top_k: 0,
  top_a: 0,
  min_p: 0,
  repetition_penalty: 1,
  openai_max_context: 4095,
  openai_max_tokens: 300,
  names_behavior: 0,
  send_if_empty: "",
  impersonation_prompt:
    "[Write your next reply from the point of view of {{user}}, using the chat history so far as a guideline for the writing style of {{user}}. Write 1 reply only in internet RP style. Don't write as {{char}} or system. Don't describe actions of {{char}}.]",
  new_chat_prompt: "[Start a new Chat]",
  new_group_chat_prompt: "[Start a new group chat. Group members: {{group}}]",
  new_example_chat_prompt: "[Example Chat]",
  continue_nudge_prompt: "[Continue your last message without repeating its original content.]",
  bias_preset_selected: "Default (none)",
  max_context_unlocked: false,
  wi_format: "{0}",
  scenario_format: "{{scenario}}",
  personality_format: "{{personality}}",
  group_nudge_prompt: "[Write the next reply only as {{char}}.]",
  stream_openai: true,
  prompts: [
    {
      name: "Main Prompt",
      system_prompt: true,
      role: "system",
      content: "Write {{char}}'s next reply in a fictional chat between {{char}} and {{user}}.",
      identifier: "main",
    },
    {
      name: "Auxiliary Prompt",
      system_prompt: true,
      role: "system",
      content: "",
      identifier: "nsfw",
    },
    {
      identifier: "dialogueExamples",
      name: "Chat Examples",
      system_prompt: true,
      marker: true,
    },
    {
      name: "Post-History Instructions",
      system_prompt: true,
      role: "system",
      content: "",
      identifier: "jailbreak",
    },
    {
      identifier: "chatHistory",
      name: "Chat History",
      system_prompt: true,
      marker: true,
    },
    {
      identifier: "worldInfoAfter",
      name: "World Info (after)",
      system_prompt: true,
      marker: true,
    },
    {
      identifier: "worldInfoBefore",
      name: "World Info (before)",
      system_prompt: true,
      marker: true,
    },
    {
      identifier: "enhanceDefinitions",
      role: "system",
      name: "Enhance Definitions",
      content:
        "If you have more knowledge of {{char}}, add to the character's lore and personality to enhance them but keep the Character Sheet's definitions absolute.",
      system_prompt: true,
      marker: false,
    },
    {
      identifier: "charDescription",
      name: "Char Description",
      system_prompt: true,
      marker: true,
    },
    {
      identifier: "charPersonality",
      name: "Char Personality",
      system_prompt: true,
      marker: true,
    },
    {
      identifier: "scenario",
      name: "Scenario",
      system_prompt: true,
      marker: true,
    },
    {
      identifier: "personaDescription",
      name: "Persona Description",
      system_prompt: true,
      marker: true,
    },
  ],
  prompt_order: [
    {
      character_id: 100000,
      order: [
        { identifier: "main", enabled: true },
        { identifier: "worldInfoBefore", enabled: true },
        { identifier: "charDescription", enabled: true },
        { identifier: "charPersonality", enabled: true },
        { identifier: "scenario", enabled: true },
        { identifier: "enhanceDefinitions", enabled: false },
        { identifier: "nsfw", enabled: true },
        { identifier: "worldInfoAfter", enabled: true },
        { identifier: "dialogueExamples", enabled: true },
        { identifier: "chatHistory", enabled: true },
        { identifier: "jailbreak", enabled: true },
      ],
    },
    {
      character_id: 100001,
      order: [
        { identifier: "main", enabled: true },
        { identifier: "worldInfoBefore", enabled: true },
        { identifier: "personaDescription", enabled: true },
        { identifier: "charDescription", enabled: true },
        { identifier: "charPersonality", enabled: true },
        { identifier: "scenario", enabled: true },
        { identifier: "enhanceDefinitions", enabled: false },
        { identifier: "nsfw", enabled: true },
        { identifier: "worldInfoAfter", enabled: true },
        { identifier: "dialogueExamples", enabled: true },
        { identifier: "chatHistory", enabled: true },
        { identifier: "jailbreak", enabled: true },
      ],
    },
  ],
  assistant_prefill: "",
  assistant_impersonation: "",
  use_sysprompt: false,
  squash_system_messages: false,
  media_inlining: true,
  bypass_status_check: false,
  continue_prefill: false,
  continue_postfix: " ",
  seed: -1,
  n: 1,
});

export const ST_CFG_ALLOWED_KEYS = Object.freeze(["global", "chara"]);
export const ST_CFG_GLOBAL_ALLOWED_KEYS = Object.freeze([
  "guidance_scale",
  "negative_prompt",
  "positive_prompt",
]);
export const ST_CFG_CHARA_ALLOWED_KEYS = Object.freeze([
  "name",
  "guidance_scale",
  "negative_prompt",
  "positive_prompt",
  "useChara",
]);
export const ST_MOVING_UI_PANEL_ALLOWED_KEYS = Object.freeze([
  "top",
  "left",
  "right",
  "bottom",
  "width",
  "height",
  "margin",
]);

export const stCfgGlobalPatchSchema = z.object({
  guidance_scale: z.number().min(0).max(30).optional(),
  negative_prompt: z.string().max(100000).optional(),
  positive_prompt: z.string().max(100000).optional(),
}).passthrough();

export const stCfgCharaEntrySchema = z.object({
  name: z.string().min(1).max(260),
  guidance_scale: z.number().min(0).max(30).optional(),
  negative_prompt: z.string().max(100000).optional(),
  positive_prompt: z.string().max(100000).optional(),
  useChara: z.boolean().optional(),
}).passthrough();

export const stCfgPatchSchema = z.object({
  global: stCfgGlobalPatchSchema.optional(),
  chara: z.array(stCfgCharaEntrySchema).max(500).optional(),
}).passthrough();

const cssDimensionValue = z.union([z.number(), z.string().max(64)]);

export const stMovingUiPanelStateSchema = z.object({
  top: cssDimensionValue.optional(),
  left: cssDimensionValue.optional(),
  right: cssDimensionValue.optional(),
  bottom: cssDimensionValue.optional(),
  width: cssDimensionValue.optional(),
  height: cssDimensionValue.optional(),
  margin: z.string().max(64).optional(),
}).passthrough();

export function hydrateCfgSettings(raw: unknown): Record<string, unknown> {
  const src = isRecord(raw) ? raw : {};
  const rawGlobal = isRecord(src.global) ? src.global : {};
  return {
    global: {
      ...ST_CFG_DEFAULT_SETTINGS.global,
      ...rawGlobal,
    },
    chara: Array.isArray(src.chara) ? structuredClone(src.chara) : [],
  };
}

export function validateCfgPatch(cfg: Record<string, unknown>): void {
  assertAllowedObjectKeys(
    cfg,
    ST_CFG_ALLOWED_KEYS,
    "NORA_ADVANCED_UI_UNKNOWN_KEYS",
    "extension_settings.cfg",
  );
  if (cfg.global !== undefined) {
    if (!isRecord(cfg.global)) {
      throw new NoraRequestError("cfg.global must be a plain object.", "NORA_ADVANCED_UI_INVALID");
    }
    assertAllowedObjectKeys(
      cfg.global,
      ST_CFG_GLOBAL_ALLOWED_KEYS,
      "NORA_ADVANCED_UI_UNKNOWN_KEYS",
      "extension_settings.cfg.global",
      "global",
    );
  }
  if (cfg.chara !== undefined) {
    if (!Array.isArray(cfg.chara)) {
      throw new NoraRequestError("cfg.chara must be an array.", "NORA_ADVANCED_UI_INVALID");
    }
    for (let i = 0; i < cfg.chara.length; i += 1) {
      const entry = cfg.chara[i];
      if (!isRecord(entry)) {
        throw new NoraRequestError(`cfg.chara[${i}] must be a plain object.`, "NORA_ADVANCED_UI_INVALID");
      }
      assertAllowedObjectKeys(
        entry,
        ST_CFG_CHARA_ALLOWED_KEYS,
        "NORA_ADVANCED_UI_UNKNOWN_KEYS",
        `extension_settings.cfg.chara[${i}]`,
        `chara[${i}]`,
      );
    }
  }
}

export function validateMovingUiState(movingUIState: Record<string, unknown>): void {
  for (const [panelId, panelVal] of Object.entries(movingUIState)) {
    if (["__proto__", "constructor", "prototype"].includes(panelId)) continue;
    if (!isRecord(panelVal)) {
      throw new NoraRequestError(
        `movingUIState['${panelId}'] must be a plain panel layout object.`,
        "NORA_ADVANCED_UI_INVALID",
      );
    }
    assertAllowedObjectKeys(
      panelVal,
      ST_MOVING_UI_PANEL_ALLOWED_KEYS,
      "NORA_ADVANCED_UI_UNKNOWN_KEYS",
      `power_user.movingUIState.${panelId}`,
      panelId,
    );
  }
}

// ============================================================================
// 6. Theme (themes/*.json) — public/scripts/power-user.js getThemeObject()
// ============================================================================

export const ST_THEME_DEFAULT_SETTINGS = {
  name: "Dark Lite",
  blur_strength: 10,
  main_text_color: "rgba(220, 220, 210, 1)",
  italics_text_color: "rgba(145, 145, 145, 1)",
  underline_text_color: "rgba(188, 231, 207, 1)",
  quote_text_color: "rgba(225, 138, 36, 1)",
  blur_tint_color: "rgba(23, 23, 23, 1)",
  chat_tint_color: "rgba(23, 23, 23, 1)",
  user_mes_blur_tint_color: "rgba(30, 30, 30, 0.9)",
  bot_mes_blur_tint_color: "rgba(30, 30, 30, 0.9)",
  shadow_color: "rgba(0, 0, 0, 1)",
  shadow_width: 2,
  border_color: "rgba(255, 255, 255, 0.1)",
  font_scale: 1,
  fast_ui_mode: true,
  waifuMode: false,
  avatar_style: 0,
  chat_display: 0,
  toastr_position: "toast-top-center",
  noShadows: true,
  chat_width: 50,
  timer_enabled: false,
  timestamps_enabled: true,
  timestamp_model_icon: true,
  mesIDDisplay_enabled: false,
  hideChatAvatars_enabled: false,
  message_token_count_enabled: false,
  expand_message_actions: false,
  enableZenSliders: false,
  enableLabMode: false,
  hotswap_enabled: true,
  custom_css: "",
  bogus_folders: false,
  zoomed_avatar_magnification: false,
  reduced_motion: false,
  compact_input_area: false,
  show_swipe_num_all_messages: false,
  click_to_edit: false,
  media_display: "list",
} as const;

export const ST_THEME_ALLOWED_KEYS = Object.freeze(
  Object.keys(ST_THEME_DEFAULT_SETTINGS),
);

export const stThemeSchema = z.object({
  name: z.string().min(1).max(160).optional(),
  blur_strength: z.number().min(0).max(50).optional(),
  main_text_color: z.string().max(120).optional(),
  italics_text_color: z.string().max(120).optional(),
  underline_text_color: z.string().max(120).optional(),
  quote_text_color: z.string().max(120).optional(),
  blur_tint_color: z.string().max(120).optional(),
  chat_tint_color: z.string().max(120).optional(),
  user_mes_blur_tint_color: z.string().max(120).optional(),
  bot_mes_blur_tint_color: z.string().max(120).optional(),
  shadow_color: z.string().max(120).optional(),
  shadow_width: z.number().min(0).max(20).optional(),
  border_color: z.string().max(120).optional(),
  font_scale: z.number().min(0.5).max(2.5).optional(),
  fast_ui_mode: z.boolean().optional(),
  waifuMode: z.boolean().optional(),
  avatar_style: z.number().int().min(0).max(5).optional(),
  chat_display: z.number().int().min(0).max(5).optional(),
  toastr_position: z.string().max(80).optional(),
  noShadows: z.boolean().optional(),
  chat_width: z.number().min(20).max(100).optional(),
  timer_enabled: z.boolean().optional(),
  timestamps_enabled: z.boolean().optional(),
  timestamp_model_icon: z.boolean().optional(),
  mesIDDisplay_enabled: z.boolean().optional(),
  hideChatAvatars_enabled: z.boolean().optional(),
  message_token_count_enabled: z.boolean().optional(),
  expand_message_actions: z.boolean().optional(),
  enableZenSliders: z.boolean().optional(),
  enableLabMode: z.boolean().optional(),
  hotswap_enabled: z.boolean().optional(),
  custom_css: z.string().max(50000).optional(),
  bogus_folders: z.boolean().optional(),
  zoomed_avatar_magnification: z.boolean().optional(),
  reduced_motion: z.boolean().optional(),
  compact_input_area: z.boolean().optional(),
  show_swipe_num_all_messages: z.boolean().optional(),
  click_to_edit: z.boolean().optional(),
  media_display: z.string().max(60).optional(),
}).passthrough();

export function validateThemePayload(theme: Record<string, unknown>): void {
  assertAllowedObjectKeys(
    theme,
    ST_THEME_ALLOWED_KEYS,
    "NORA_THEME_UNKNOWN_KEYS",
    "theme",
  );
}

// ============================================================================
// 7. Presets (8 apiId categories) — ST 1.20.1 openai.js & default/content/presets/*
// ============================================================================

export const ST_PRESET_ALLOWED_KEYS_BY_API: Record<PresetApiId, readonly string[]> = Object.freeze({
  openai: Object.freeze([
    "chat_completion_source",
    "temperature",
    "frequency_penalty",
    "presence_penalty",
    "top_p",
    "top_k",
    "top_a",
    "min_p",
    "repetition_penalty",
    "max_context_unlocked",
    "group_models",
    "sort_models",
    "openai_model",
    "openai_token_limit_parameter",
    "claude_model",
    "openrouter_model",
    "openrouter_use_fallback",
    "openrouter_providers",
    "openrouter_quantizations",
    "openrouter_allow_fallbacks",
    "openrouter_middleout",
    "openrouter_group_models",
    "openrouter_sort_models",
    "tool_reasoning_mode",
    "ai21_model",
    "mistralai_model",
    "cohere_model",
    "perplexity_model",
    "groq_model",
    "chutes_model",
    "chutes_sort_models",
    "siliconflow_model",
    "siliconflow_endpoint",
    "minimax_model",
    "minimax_endpoint",
    "electronhub_model",
    "electronhub_group_models",
    "electronhub_sort_models",
    "nanogpt_model",
    "nanogpt_provider",
    "nanogpt_payg_override",
    "deepseek_model",
    "aimlapi_model",
    "xai_model",
    "pollinations_model",
    "pollinations_endpoint",
    "moonshot_model",
    "fireworks_model",
    "cometapi_model",
    "custom_model",
    "custom_url",
    "custom_include_body",
    "custom_exclude_body",
    "custom_include_headers",
    "custom_prompt_post_processing",
    "google_model",
    "vertexai_model",
    "zai_model",
    "zai_endpoint",
    "workers_ai_model",
    "workers_ai_account_id",
    "openai_max_context",
    "openai_max_tokens",
    "max_tokens",
    "names_behavior",
    "send_if_empty",
    "impersonation_prompt",
    "new_chat_prompt",
    "new_group_chat_prompt",
    "new_example_chat_prompt",
    "continue_nudge_prompt",
    "bias_preset_selected",
    "reverse_proxy",
    "wi_format",
    "scenario_format",
    "personality_format",
    "group_nudge_prompt",
    "stream_openai",
    "prompts",
    "prompt_order",
    "show_external_models",
    "assistant_prefill",
    "assistant_impersonation",
    "use_sysprompt",
    "vertexai_auth_mode",
    "vertexai_region",
    "vertexai_express_project_id",
    "squash_system_messages",
    "media_inlining",
    "inline_image_quality",
    "continue_prefill",
    "continue_postfix",
    "function_calling",
    "tool_call_recurse_limit",
    "show_thoughts",
    "reasoning_effort",
    "verbosity",
    "enable_web_search",
    "seed",
    "n",
    "bypass_status_check",
    "request_images",
    "request_image_aspect_ratio",
    "request_image_resolution",
    "azure_base_url",
    "azure_deployment_name",
    "azure_api_version",
    "azure_openai_model",
    "extensions",
    "name",
  ]),
  textgenerationwebui: Object.freeze([
    "name",
    "genamt",
    "max_length",
    "add_bos_token",
    "ban_eos_token",
    "banned_tokens",
    "do_sample",
    "dry_allowed_length",
    "dry_base",
    "dry_multiplier",
    "dry_penalty_last_n",
    "dry_sequence_breakers",
    "dynatemp",
    "dynatemp_exponent",
    "early_stopping",
    "encoder_rep_pen",
    "epsilon_cutoff",
    "eta_cutoff",
    "freq_pen",
    "grammar_string",
    "guidance_scale",
    "ignore_eos_token",
    "json_schema",
    "json_schema_allow_empty",
    "length_penalty",
    "logit_bias",
    "max_temp",
    "min_keep",
    "min_length",
    "min_p",
    "min_temp",
    "mirostat_eta",
    "mirostat_mode",
    "mirostat_tau",
    "negative_prompt",
    "no_repeat_ngram_size",
    "nsigma",
    "num_beams",
    "penalty_alpha",
    "presence_pen",
    "rep_pen",
    "rep_pen_decay",
    "rep_pen_range",
    "rep_pen_size",
    "rep_pen_slope",
    "sampler_order",
    "sampler_priority",
    "samplers",
    "samplers_priorities",
    "skew",
    "skip_special_tokens",
    "smoothing_curve",
    "smoothing_factor",
    "spaces_between_special_tokens",
    "speculative_ngram",
    "temp",
    "temperature_last",
    "tfs",
    "top_a",
    "top_k",
    "top_p",
    "typical_p",
    "xtc_probability",
    "xtc_threshold",
    "adaptive_target",
    "adaptive_decay",
    "extensions",
  ]),
  novel: Object.freeze([
    "name",
    "genamt",
    "math1_quad",
    "math1_quad_entropy_scale",
    "math1_temp",
    "max_context",
    "max_length",
    "min_length",
    "min_p",
    "mirostat_lr",
    "mirostat_tau",
    "order",
    "phrase_rep_pen",
    "prefix",
    "repetition_penalty",
    "repetition_penalty_frequency",
    "repetition_penalty_presence",
    "repetition_penalty_range",
    "repetition_penalty_slope",
    "return_full_text",
    "tail_free_sampling",
    "temperature",
    "top_a",
    "top_k",
    "top_p",
    "typical_p",
    "use_cache",
    "extensions",
  ]),
  kobold: Object.freeze([
    "name",
    "genamt",
    "max_length",
    "grammar",
    "min_p",
    "mirostat",
    "mirostat_eta",
    "mirostat_tau",
    "rep_pen",
    "rep_pen_range",
    "rep_pen_slope",
    "sampler_order",
    "seed",
    "temp",
    "tfs",
    "top_a",
    "top_k",
    "top_p",
    "typical",
    "use_default_badwordsids",
    "extensions",
  ]),
  instruct: Object.freeze([
    "name",
    "activation_regex",
    "first_input_sequence",
    "first_output_sequence",
    "input_sequence",
    "input_suffix",
    "last_input_sequence",
    "last_output_sequence",
    "last_system_sequence",
    "macro",
    "names_behavior",
    "output_sequence",
    "output_suffix",
    "sequences_as_stop_strings",
    "skip_examples",
    "stop_sequence",
    "story_string_prefix",
    "story_string_suffix",
    "system_same_as_user",
    "system_sequence",
    "system_suffix",
    "user_alignment_message",
    "wrap",
    "extensions",
  ]),
  context: Object.freeze([
    "name",
    "always_force_name2",
    "chat_start",
    "example_separator",
    "names_as_stop_strings",
    "single_line",
    "story_string",
    "story_string_depth",
    "story_string_position",
    "story_string_role",
    "trim_sentences",
    "use_stop_strings",
    "extensions",
  ]),
  sysprompt: Object.freeze([
    "name",
    "content",
    "post_history",
    "extensions",
  ]),
  reasoning: Object.freeze([
    "name",
    "prefix",
    "separator",
    "suffix",
    "extensions",
  ]),
});

const presetReasoningEffortEnum = z.enum(["auto", "low", "medium", "high", "min", "max"]);
const presetPostProcessingEnum = z.enum([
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

/**
 * Strongly typed preset patch schema covering common fields across all 8 ST 1.20.1
 * preset categories. Per-apiId exact key validation is enforced in `validatePresetPayload()`.
 */
export const stPresetPatchSchema = z.object({
  // Common / metadata
  name: z.string().max(200).optional(),
  // OpenAI / Chat Completion sampling & formatting
  temperature: z.number().min(0).max(5).optional(),
  temp: z.number().min(0).max(5).optional(),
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
  group_models: z.boolean().optional(),
  sort_models: z.string().max(40).optional(),
  max_tokens: z.number().int().min(1).max(128000).optional(),
  max_context: z.number().int().min(1).max(2000000).optional(),
  max_length: z.number().int().min(1).max(2000000).optional(),
  genamt: z.number().int().min(1).max(128000).optional(),
  max_context_unlocked: z.boolean().optional(),
  stream_openai: z.boolean().optional(),
  reasoning_effort: presetReasoningEffortEnum.optional(),
  show_thoughts: z.boolean().optional(),
  custom_prompt_post_processing: presetPostProcessingEnum.optional(),
  seed: z.number().int().optional(),
  n: z.number().int().min(1).max(16).optional(),
  wi_format: z.string().max(5000).optional(),
  scenario_format: z.string().max(5000).optional(),
  personality_format: z.string().max(5000).optional(),
  impersonation_prompt: z.string().max(50000).optional(),
  new_chat_prompt: z.string().max(50000).optional(),
  new_group_chat_prompt: z.string().max(50000).optional(),
  new_example_chat_prompt: z.string().max(50000).optional(),
  continue_nudge_prompt: z.string().max(50000).optional(),
  group_nudge_prompt: z.string().max(50000).optional(),
  send_if_empty: z.string().max(5000).optional(),
  names_behavior: z.union([z.number().int(), z.string()]).optional(),
  squash_system_messages: z.boolean().optional(),
  use_sysprompt: z.boolean().optional(),
  assistant_prefill: z.string().max(50000).optional(),
  assistant_impersonation: z.string().max(50000).optional(),
  continue_prefill: z.boolean().optional(),
  continue_postfix: z.string().max(200).optional(),
  function_calling: z.boolean().optional(),
  enable_web_search: z.boolean().optional(),
  verbosity: z.string().max(40).optional(),
  bias_preset_selected: z.string().max(200).nullable().optional(),
  // TextGen / Kobold / NovelAI sampling
  rep_pen: z.number().optional(),
  rep_pen_range: z.number().optional(),
  rep_pen_slope: z.number().optional(),
  freq_pen: z.number().optional(),
  presence_pen: z.number().optional(),
  tfs: z.number().optional(),
  typical: z.number().optional(),
  typical_p: z.number().optional(),
  mirostat: z.number().optional(),
  mirostat_mode: z.number().optional(),
  mirostat_tau: z.number().optional(),
  mirostat_eta: z.number().optional(),
  mirostat_lr: z.number().optional(),
  do_sample: z.boolean().optional(),
  add_bos_token: z.boolean().optional(),
  ban_eos_token: z.boolean().optional(),
  skip_special_tokens: z.boolean().optional(),
  adaptive_target: z.number().optional(),
  adaptive_decay: z.number().optional(),
  // Instruct
  input_sequence: z.string().max(2000).optional(),
  input_suffix: z.string().max(2000).optional(),
  output_sequence: z.string().max(2000).optional(),
  output_suffix: z.string().max(2000).optional(),
  system_sequence: z.string().max(2000).optional(),
  system_suffix: z.string().max(2000).optional(),
  stop_sequence: z.string().max(2000).optional(),
  wrap: z.boolean().optional(),
  macro: z.boolean().optional(),
  // Context
  story_string: z.string().max(100000).optional(),
  example_separator: z.string().max(500).optional(),
  chat_start: z.string().max(500).optional(),
  use_stop_strings: z.boolean().optional(),
  trim_sentences: z.boolean().optional(),
  // Sysprompt
  content: z.string().max(200000).optional(),
  post_history: z.string().max(100000).optional(),
  // Reasoning
  prefix: z.string().max(500).optional(),
  suffix: z.string().max(500).optional(),
  separator: z.string().max(500).optional(),
}).passthrough();

export function validatePresetPayload(
  apiId: PresetApiId,
  preset: Record<string, unknown>,
): void {
  const allowed = ST_PRESET_ALLOWED_KEYS_BY_API[apiId];
  assertAllowedObjectKeys(
    preset,
    allowed,
    "NORA_PRESET_UNKNOWN_KEYS",
    `preset(${apiId})`,
  );
}
