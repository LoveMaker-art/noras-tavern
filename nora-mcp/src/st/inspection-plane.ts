import fs from "node:fs/promises";
import path from "node:path";
import YAML from "yaml";

import type { NoraMcpConfig } from "../config.js";
import { NoraRequestError } from "../errors.js";
import { StMcpError } from "./errors.js";
import { StHttpClient } from "./http.js";
import { hasPlaceholderAvatarMarker } from "./card-authoring.js";
import {
  extractVisibleText,
  foldBoundedJson,
  MAX_BOUNDED_FOLD_CHARS,
  readPngCardMetadataFast,
  resolveSafeJsonPath,
  runWithConcurrency,
  type UiKind,
} from "./bounded-fold.js";
import { assertSafeRelativeSegment, resolveInsideRoot } from "./path-guard.js";
import type { PresetApiId } from "./presets-regex-qr-plane.js";
import {
  boundJsonValue,
  extractTavernHelperScripts,
  fetchCharacterCard,
  inspectCardRuntimeReadiness,
  isHeavyFrontendRegexScript,
  measureJsonChars,
  resolveCharacterAvatar,
  stripSensitiveFields,
  truncateText,
} from "./st-helpers.js";

export class StInspectionPlane {
  constructor(
    private readonly config: Pick<NoraMcpConfig, "baseUrl" | "configPath" | "mcpRoot" | "projectRoot" | "stRoot">
      & Partial<Pick<NoraMcpConfig, "runtimeMode" | "userDataRoot">>,
    private readonly http: StHttpClient,
  ) {}

  private isVanillaSt(): boolean {
    return this.config.runtimeMode === "vanilla-st";
  }

  private async readLocalCharacterPngMeta(
    avatar: string,
  ): Promise<{ isPlaceholder: boolean | null; card: Record<string, unknown> | null }> {
    const userDataRoot = this.config.userDataRoot;
    if (!userDataRoot || !avatar || !avatar.trim()) {
      return { isPlaceholder: null, card: null };
    }
    try {
      const charactersDir = path.join(userDataRoot, "characters");
      const fullPath = await resolveInsideRoot(charactersDir, avatar.trim(), {
        mustExist: true,
        rejectSymlinkLeaf: true,
      });
      const bytes = await fs.readFile(fullPath);
      const parsed = readPngCardMetadataFast(bytes);
      return {
        isPlaceholder: parsed.isPlaceholder ?? hasPlaceholderAvatarMarker(bytes),
        card: parsed.card,
      };
    } catch {
      return { isPlaceholder: null, card: null };
    }
  }

  private async inspectAvatarStatus(avatar: string): Promise<{ isPlaceholder: boolean | null; replaceVia: string }> {
    const replaceVia = "st.character.manage(action='edit_avatar', avatar, avatarFilePath, confirm=true)";
    const local = await this.readLocalCharacterPngMeta(avatar);
    return {
      isPlaceholder: local.isPlaceholder,
      replaceVia,
    };
  }

  async doctor(): Promise<Record<string, unknown>> {
    const checks: Record<string, unknown> = {
      baseUrl: this.config.baseUrl,
      mcpRoot: this.config.mcpRoot,
      stRoot: this.config.stRoot,
      configPath: this.config.configPath,
      projectRoot: this.config.projectRoot,
    };

    try {
      checks.csrf = Boolean(await this.http.csrf());
    } catch (error) {
      checks.csrf = false;
      checks.error = String(error);
    }

    checks.stRootExists = await exists(this.config.stRoot);
    checks.configExists = await exists(this.config.configPath);
    checks.packageExists = await exists(path.join(this.config.stRoot, "package.json"));

    try {
      const extensions = await this.http.get("/api/extensions/discover");
      checks.extensionsEndpoint = Array.isArray(extensions);
      checks.extensionCount = Array.isArray(extensions) ? extensions.length : 0;
    } catch (error) {
      checks.extensionsEndpoint = false;
      checks.extensionsError = String(error);
    }

    try {
      const settings = await this.http.post("/api/settings/get", {});
      checks.settingsEndpoint = isRecord(settings);
    } catch (error) {
      checks.settingsEndpoint = false;
      checks.settingsError = String(error);
    }

    checks.ok = Boolean(checks.csrf && checks.stRootExists && checks.configExists && checks.packageExists && checks.extensionsEndpoint && checks.settingsEndpoint);
    return checks;
  }

  async inspectCharacter(
    avatar: string,
    options: {
      full?: boolean;
      fields?: string[];
      regexId?: string;
      scriptId?: string;
      jsonPath?: string;
      maxFieldChars?: number;
      maxChars?: number;
    } = {},
  ): Promise<unknown> {
    const { avatar: canonicalAvatar, card } = await fetchCharacterCard(this.http, avatar);
    const totalChars = measureJsonChars(card);
    const avatarStatus = await this.inspectAvatarStatus(canonicalAvatar);
    const runtimeReadiness = this.isVanillaSt()
      ? await inspectCardRuntimeReadiness(this.http, canonicalAvatar, card)
      : undefined;

    const meta = this.isVanillaSt()
      ? {
        configurationAvailable: true,
        mutationTool: "st.character.update",
        mutationTools: ["st.character.update", "st.character.manage", "st.character.delete", "st.character.export"],
        requiresLiveClient: false,
        reason: "Edit character cards via st.character.update, replace avatar or manage lifecycle via st.character.manage (e.g. action='edit_avatar'), export via st.character.export, or delete via st.character.delete (requires confirm: true).",
      }
      : {
        configurationAvailable: false,
        reason: "Library source cards are read-only; edit the active World runtime card through nora.control.execute with cards.fields.",
      };

    // L2 drill-down: safe in-memory jsonPath lookup on sanitized card
    if (typeof options.jsonPath === "string" && options.jsonPath.trim()) {
      const targetPath = options.jsonPath.trim();
      const sanitizedCard = stripSensitiveFields(card).sanitized;
      const resolvedValue = resolveSafeJsonPath(sanitizedCard, targetPath, { rootAlias: "card" });
      const maxDetailChars = Math.max(1000, Math.min(24000, Math.floor(options.maxChars ?? 12000)));
      const folded = options.full === true
        ? { value: resolvedValue, folded: false, foldedPaths: [] as string[] }
        : foldBoundedJson(resolvedValue, {
            maxChars: Math.max(512, maxDetailChars - 600),
            alreadySanitized: true,
            pathPrefix: targetPath,
          });
      return {
        schema: "st-character-core/v1",
        mode: "json-path",
        avatar: canonicalAvatar,
        avatarStatus,
        jsonPath: targetPath,
        value: folded.value,
        folded: folded.folded,
        ...(folded.foldedPaths.length > 0 ? { foldedPaths: folded.foldedPaths } : {}),
        truncated: folded.folded,
        totalChars,
        ...(runtimeReadiness ? { runtimeReadiness } : {}),
        ...meta,
      };
    }

    const cardData = isRecord(card.data) ? card.data : card;
    const cardExts = isRecord(cardData.extensions)
      ? cardData.extensions
      : (isRecord(card.extensions) ? card.extensions : {});
    const visibleTextSummary = buildCharacterVisibleTextSummary(card, cardData, cardExts);

    // L2 drill-down: targeted single regex script by id or scriptName
    if (typeof options.regexId === "string" && options.regexId.trim()) {
      const needle = options.regexId.trim();
      const needleLower = needle.toLowerCase();
      const rawScripts = Array.isArray(cardExts.regex_scripts) ? cardExts.regex_scripts.filter(isRecord) : [];
      const matched = rawScripts.find((s) => String(s.id || "").trim() === needle || String(s.scriptName || "").trim() === needle)
        ?? rawScripts.find((s) => String(s.id || "").trim().toLowerCase() === needleLower || String(s.scriptName || "").trim().toLowerCase() === needleLower);
      if (!matched) {
        throw new NoraRequestError(`Character regex script '${needle}' not found on '${canonicalAvatar}'.`, "NORA_REGEX_NOT_FOUND");
      }
      const scriptTotalChars = measureJsonChars(matched);
      const maxDetailChars = Math.max(1000, Math.min(64000, Math.floor(options.maxChars ?? 16000)));
      const replaceRaw = typeof matched.replaceString === "string" ? matched.replaceString : "";
      const findRaw = typeof matched.findRegex === "string" ? matched.findRegex : "";
      let detailTruncated = false;
      let boundedScript: Record<string, unknown> = {
        ...matched,
        enabled: matched.disabled !== true,
        isHeavyFrontendHtml: isHeavyFrontendRegexScript(matched),
        replaceStringChars: replaceRaw.length,
      };
      if (options.full !== true && measureJsonChars(boundedScript) > maxDetailChars) {
        const findBudget = Math.min(1000, Math.max(160, Math.floor(maxDetailChars * 0.2)));
        const replaceBudget = Math.max(240, maxDetailChars - findBudget - 600);
        const findRes = truncateText(findRaw, findBudget);
        const replaceRes = truncateText(replaceRaw, replaceBudget);
        detailTruncated = findRes.truncated || replaceRes.truncated;
        boundedScript = {
          ...boundedScript,
          findRegex: findRes.text,
          replaceString: replaceRes.text,
          ...(findRes.truncated ? { findRegexTruncated: true } : {}),
          ...(replaceRes.truncated ? { replaceStringTruncated: true } : {}),
        };
        if (measureJsonChars(boundedScript) > maxDetailChars) {
          const fallbackBounded = boundJsonValue(boundedScript, { maxTotalChars: maxDetailChars, maxStringChars: replaceBudget });
          boundedScript = isRecord(fallbackBounded.value) ? fallbackBounded.value : boundedScript;
          detailTruncated = true;
        }
      }
      return {
        schema: "st-character-core/v1",
        mode: "regex-detail",
        avatar: canonicalAvatar,
        avatarStatus,
        regexId: needle,
        script: boundedScript,
        truncated: detailTruncated,
        totalChars: scriptTotalChars,
        ...(runtimeReadiness ? { runtimeReadiness } : {}),
        ...meta,
      };
    }

    // L2 drill-down: targeted single tavern_helper script by id or name
    if (typeof options.scriptId === "string" && options.scriptId.trim()) {
      const needle = options.scriptId.trim();
      const needleLower = needle.toLowerCase();
      const allHelperScripts = extractTavernHelperScripts(cardExts);
      const matched = allHelperScripts.find((s) => s.id === needle || s.name === needle)
        ?? allHelperScripts.find((s) => s.id.toLowerCase() === needleLower || s.name.toLowerCase() === needleLower);
      if (!matched) {
        throw new NoraRequestError(`Tavern Helper script '${needle}' not found on '${canonicalAvatar}'.`, "NORA_SCRIPT_NOT_FOUND");
      }
      const scriptTotalChars = measureJsonChars(matched.raw);
      const maxDetailChars = Math.max(1000, Math.min(64000, Math.floor(options.maxChars ?? 16000)));
      let detailTruncated = false;
      let contentText = matched.content;
      if (options.full !== true) {
        const contentBudget = Math.max(240, maxDetailChars - 600);
        const contentRes = truncateText(matched.content, contentBudget);
        contentText = contentRes.text;
        detailTruncated = contentRes.truncated;
      }
      const boundedScript: Record<string, unknown> = {
        id: matched.id,
        name: matched.name,
        enabled: matched.enabled,
        ...(matched.folder ? { folder: matched.folder } : {}),
        sourceKey: matched.sourceKey,
        contentChars: matched.contentChars,
        content: contentText,
        ...(detailTruncated ? { contentTruncated: true } : {}),
      };
      return {
        schema: "st-character-core/v1",
        mode: "tavern-helper-script-detail",
        avatar: canonicalAvatar,
        avatarStatus,
        scriptId: needle,
        script: boundedScript,
        truncated: detailTruncated,
        totalChars: scriptTotalChars,
        ...(runtimeReadiness ? { runtimeReadiness } : {}),
        ...meta,
      };
    }

    const expandedFields = new Set((options.fields || []).map((f) => f.trim()).filter(Boolean));
    const isDefaultL1 = options.full !== true && expandedFields.size === 0;
    const maxFieldChars = Math.max(100, Math.floor(options.maxFieldChars ?? 800));
    let truncated = false;
    const truncatedFields: string[] = [];
    const markTruncated = (fieldName: string) => {
      truncated = true;
      if (!truncatedFields.includes(fieldName)) truncatedFields.push(fieldName);
    };

    const LONG_CHAR_FIELDS = [
      "description",
      "personality",
      "scenario",
      "first_mes",
      "mes_example",
      "creator_notes",
      "creatorcomment",
      "system_prompt",
      "post_history_instructions",
    ];

    let boundedCard: Record<string, unknown> = card;
    let alternateGreetingsTotal: number | undefined;

    if (options.full !== true) {
      boundedCard = { ...card };
      const rawDataObj = isRecord(card.data) ? card.data : null;
      const PROMPT_OVERRIDE_CARD_FIELDS = new Set(["system_prompt", "post_history_instructions"]);

      for (const field of LONG_CHAR_FIELDS) {
        if (expandedFields.has(field)) continue;
        const val = boundedCard[field];
        if (isDefaultL1 && PROMPT_OVERRIDE_CARD_FIELDS.has(field) && typeof val === "string" && val.length > 80) {
          const dataHasSame = Boolean(rawDataObj && typeof rawDataObj[field] === "string" && rawDataObj[field] === val);
          boundedCard[field] = {
            folded: true,
            totalChars: val.length,
            jsonPath: dataHasSame ? `card.data.${field}` : `card.${field}`,
          };
          markTruncated(field);
          continue;
        }
        if (typeof val === "string" && val.length > maxFieldChars) {
          boundedCard[field] = truncateText(val, maxFieldChars).text;
          markTruncated(field);
        }
      }
      if (isDefaultL1 && typeof boundedCard.creatorcomment === "string") {
        const refNotes = (rawDataObj && typeof rawDataObj.creator_notes === "string" ? rawDataObj.creator_notes : "")
          || (typeof card.creator_notes === "string" ? card.creator_notes : "");
        if (refNotes && boundedCard.creatorcomment === refNotes) {
          delete boundedCard.creatorcomment;
        }
      }
      if (typeof boundedCard.json_data === "string" && !expandedFields.has("json_data") && boundedCard.json_data.length > maxFieldChars) {
        boundedCard.json_data = truncateText(boundedCard.json_data, Math.min(240, maxFieldChars)).text;
        markTruncated("json_data");
      }
      if (Array.isArray(boundedCard.alternate_greetings) && !expandedFields.has("alternate_greetings")) {
        const altRes = boundAlternateGreetings(boundedCard.alternate_greetings, Math.min(400, maxFieldChars));
        alternateGreetingsTotal = altRes.total;
        if (altRes.truncated) {
          boundedCard.alternate_greetings = altRes.items;
          markTruncated("alternate_greetings");
        }
      }
      if (isRecord(boundedCard.data)) {
        const nextData: Record<string, unknown> = { ...boundedCard.data };
        for (const field of LONG_CHAR_FIELDS) {
          if (expandedFields.has(field)) continue;
          const rawDataVal = rawDataObj ? rawDataObj[field] : nextData[field];
          const rawTopVal = card[field];
          // Default L1 dedup: drop redundant data.* copy when top-level has identical non-empty string
          if (
            isDefaultL1
            && typeof rawTopVal === "string"
            && rawTopVal.length > 0
            && typeof rawDataVal === "string"
            && rawDataVal === rawTopVal
          ) {
            delete nextData[field];
            continue;
          }
          const val = nextData[field];
          if (isDefaultL1 && PROMPT_OVERRIDE_CARD_FIELDS.has(field) && typeof val === "string" && val.length > 80) {
            nextData[field] = {
              folded: true,
              totalChars: val.length,
              jsonPath: `card.data.${field}`,
            };
            markTruncated(field);
            continue;
          }
          if (typeof val === "string" && val.length > maxFieldChars) {
            nextData[field] = truncateText(val, maxFieldChars).text;
            markTruncated(field);
          }
        }
        if (Array.isArray(nextData.alternate_greetings) && !expandedFields.has("alternate_greetings")) {
          if (
            isDefaultL1
            && Array.isArray(card.alternate_greetings)
            && JSON.stringify(card.alternate_greetings) === JSON.stringify(rawDataObj?.alternate_greetings)
          ) {
            delete boundedCard.alternate_greetings;
          }
          const altRes = boundAlternateGreetings(nextData.alternate_greetings, Math.min(400, maxFieldChars));
          alternateGreetingsTotal = altRes.total;
          if (altRes.truncated) {
            nextData.alternate_greetings = altRes.items;
            markTruncated("alternate_greetings");
          }
        }
        if (isRecord(nextData.character_book) && !expandedFields.has("character_book")) {
          const bookSummary = summarizeCharacterBook(nextData.character_book);
          if (bookSummary.didSummarize) {
            nextData.character_book = bookSummary.summary;
            markTruncated("character_book");
          }
        }
        if (isRecord(nextData.extensions)) {
          const nextExts: Record<string, unknown> = { ...nextData.extensions };
          if (Array.isArray(nextExts.regex_scripts) && !expandedFields.has("regex_scripts")) {
            const rxSummary = summarizeCardRegexScripts(nextExts.regex_scripts);
            if (rxSummary.didSummarize) {
              nextExts.regex_scripts = rxSummary.summary;
              markTruncated("regex_scripts");
            }
          }
          if (Object.prototype.hasOwnProperty.call(nextExts, "tavern_helper") && !expandedFields.has("tavern_helper")) {
            const thSummary = summarizeTavernHelperExtension(nextExts, "tavern_helper", isDefaultL1);
            if (thSummary.didSummarize) {
              nextExts.tavern_helper = thSummary.summary;
              markTruncated("tavern_helper");
            }
          }
          if (Object.prototype.hasOwnProperty.call(nextExts, "TavernHelper_scripts") && !expandedFields.has("TavernHelper_scripts")) {
            const legacySummary = summarizeTavernHelperExtension(nextExts, "TavernHelper_scripts", isDefaultL1);
            if (legacySummary.didSummarize) {
              nextExts.TavernHelper_scripts = legacySummary.summary;
              markTruncated("TavernHelper_scripts");
            }
          }

          // Bound ALL remaining unknown data.extensions keys to prevent context explosion
          const KNOWN_COMPACT_EXT_KEYS = new Set(["world", "fav", "talkativeness", "regex_scripts", "tavern_helper", "TavernHelper_scripts"]);
          let unknownBudgetRemaining = 1200;
          for (const [extKey, extVal] of Object.entries(nextExts)) {
            if (KNOWN_COMPACT_EXT_KEYS.has(extKey)) continue;
            if (expandedFields.has(extKey) || expandedFields.has(`extensions.${extKey}`)) continue;
            const extChars = measureJsonChars(extVal);
            if (extChars > 240 || (extChars > 80 && unknownBudgetRemaining <= 0)) {
              const perKeyBudget = Math.min(256, Math.max(120, unknownBudgetRemaining));
              nextExts[extKey] = {
                summarized: true,
                totalChars: extChars,
                ...(unknownBudgetRemaining > 120
                  ? {
                    preview: boundJsonValue(extVal, {
                      maxTotalChars: perKeyBudget,
                      maxStringChars: 80,
                      maxArrayItems: 4,
                      maxObjectKeys: 6,
                      maxDepth: 2,
                    }).value,
                  }
                  : {}),
              };
              unknownBudgetRemaining -= measureJsonChars(nextExts[extKey]);
              markTruncated(`extensions.${extKey}`);
            } else {
              unknownBudgetRemaining -= extChars;
            }
          }
          nextData.extensions = nextExts;
        }
        boundedCard.data = nextData;
      }
    }

    const result: Record<string, unknown> = {
      schema: "st-character-core/v1",
      avatar: canonicalAvatar,
      avatarStatus,
      uiKind: visibleTextSummary.uiKind,
      externalUrls: visibleTextSummary.externalUrls,
      visibleTextSummary,
      ...(isDefaultL1 ? { playGuideHint: "For spoiler-free play guide, UI/FAQ/tag protocols, worldbook switches, and active preset/chat diagnostics in one call, prefer st.play.snapshot." } : {}),
      card: boundedCard,
      coreFields: characterCoreFields(),
      truncated,
      totalChars,
      ...(truncatedFields.length > 0 ? { truncatedFields } : {}),
      ...(alternateGreetingsTotal !== undefined ? { alternateGreetingsTotal } : {}),
      ...(runtimeReadiness ? { runtimeReadiness } : {}),
      ...meta,
    };

    // Whole-payload <= 8,192 chars fuse (applies strictly to default L1; never alters full:true or fields)
    if (isDefaultL1) {
      const maxTotalPayloadChars = Math.max(2048, Math.min(32000, Math.floor(options.maxChars ?? 8192)));
      enforceDefaultL1PayloadBudget(result, boundedCard, LONG_CHAR_FIELDS, markTruncated, maxTotalPayloadChars);
      result.truncated = truncated;
      if (truncatedFields.length > 0) {
        result.truncatedFields = truncatedFields;
      }
    }

    return result;
  }

  async listCharacters(): Promise<unknown> {
    const characters = await this.http.post("/api/characters/all", {});
    if (!Array.isArray(characters)) throw new StMcpError("characters endpoint returned non-array response");
    const validChars = characters.filter(isRecord);
    const replaceVia = "st.character.manage(action='edit_avatar', avatar, avatarFilePath, confirm=true)";

    const summaries = await runWithConcurrency(validChars, 8, async (char) => {
      const avatar = typeof char.avatar === "string" ? char.avatar : "";
      const data = isRecord(char.data) ? char.data : {};
      const exts = isRecord(data.extensions) ? data.extensions : {};

      const localMeta = await this.readLocalCharacterPngMeta(avatar);
      const avatarStatus = {
        isPlaceholder: localMeta.isPlaceholder,
        replaceVia,
      };

      const shallowAlt = Array.isArray(data.alternate_greetings)
        ? data.alternate_greetings
        : (Array.isArray(char.alternate_greetings) ? char.alternate_greetings : undefined);
      const shallowFirstMes = (typeof data.first_mes === "string" && data.first_mes.trim().length > 0)
        ? data.first_mes
        : (typeof char.first_mes === "string" && char.first_mes.trim().length > 0 ? char.first_mes : undefined);

      let hydratedCard: Record<string, unknown> | null = localMeta.card;
      if (!hydratedCard && avatar && shallowAlt === undefined && shallowFirstMes === undefined) {
        const fetched = await this.http.post("/api/characters/get", { avatar_url: avatar }).catch(() => null);
        if (isRecord(fetched) && fetched.error !== true) {
          hydratedCard = fetched;
        }
      }

      const hydratedData = hydratedCard && isRecord(hydratedCard.data)
        ? hydratedCard.data
        : (hydratedCard ?? {});
      const hydratedExts = isRecord(hydratedData.extensions)
        ? hydratedData.extensions
        : (hydratedCard && isRecord(hydratedCard.extensions) ? hydratedCard.extensions : {});

      const tags = Array.isArray(char.tags) && char.tags.length > 0
        ? char.tags.filter((t): t is string => typeof t === "string")
        : (Array.isArray(data.tags) && data.tags.length > 0
          ? data.tags.filter((t): t is string => typeof t === "string")
          : (Array.isArray(hydratedData.tags)
            ? hydratedData.tags.filter((t): t is string => typeof t === "string")
            : []));

      const rawAlternateGreetings = (shallowAlt && shallowAlt.length > 0)
        ? shallowAlt
        : (Array.isArray(hydratedData.alternate_greetings)
          ? hydratedData.alternate_greetings
          : (hydratedCard && Array.isArray(hydratedCard.alternate_greetings)
            ? hydratedCard.alternate_greetings
            : (shallowAlt ?? [])));
      const nonEmptyAlts = rawAlternateGreetings.filter(
        (item): item is string => typeof item === "string" && item.trim().length > 0,
      );
      const alternateGreetingCount = nonEmptyAlts.length;

      const worldbook = typeof exts.world === "string" && exts.world
        ? exts.world
        : (typeof hydratedExts.world === "string" ? hydratedExts.world : "");

      const firstMesPreview = buildCharacterListPreview(
        data.first_mes,
        char.first_mes ?? hydratedData.first_mes ?? hydratedCard?.first_mes,
        120,
      );
      const firstAlternatePreview = firstMesPreview.trim().length < 30 && nonEmptyAlts.length > 0
        ? buildCharacterListPreview(nonEmptyAlts[0], "", 120)
        : "";

      return {
        avatar,
        avatarStatus,
        name: typeof char.name === "string" && char.name
          ? char.name
          : (typeof data.name === "string" && data.name
            ? data.name
            : (typeof hydratedData.name === "string" ? hydratedData.name : "")),
        creator: typeof data.creator === "string" && data.creator
          ? data.creator
          : (typeof char.creator === "string" && char.creator
            ? char.creator
            : (typeof hydratedData.creator === "string" ? hydratedData.creator : "")),
        characterVersion: typeof data.character_version === "string" && data.character_version
          ? data.character_version
          : (typeof hydratedData.character_version === "string" ? hydratedData.character_version : ""),
        tags,
        worldbook,
        fav: Boolean(char.fav || exts.fav || hydratedExts.fav),
        chatSize: typeof char.chat_size === "number" ? char.chat_size : 0,
        dateLastChat: char.date_last_chat ?? null,
        dateAdded: char.date_added ?? null,
        descriptionPreview: buildCharacterListPreview(
          data.description,
          char.description ?? hydratedData.description ?? hydratedCard?.description,
          100,
        ),
        firstMesPreview,
        ...(firstAlternatePreview ? { firstAlternatePreview } : {}),
        alternateGreetingCount,
      };
    });
    return {
      schema: "st-character-list/v1",
      count: summaries.length,
      compact: true,
      characters: summaries,
      inspectTool: "st.character.inspect",
      chatListTool: "st.character.chats",
    };
  }

  async listCharacterChats(request: {
    avatar: string;
    metadata?: boolean;
    simple?: boolean;
    limit?: number;
    maxChars?: number;
  }): Promise<unknown> {
    let canonicalAvatar = await resolveCharacterAvatar(this.http, request.avatar);
    let chats: unknown;
    try {
      chats = await this.http.post("/api/characters/chats", {
        avatar_url: canonicalAvatar,
        metadata: Boolean(request.metadata),
        simple: request.simple !== false,
      });
    } catch (error) {
      const err = error as { code?: string; status?: number | null };
      if (err?.code === "NORA_HTTP_FAILED" && err?.status === 200) {
        // Real ST returns HTTP 200 { error: true } when a valid character has no chats directory yet.
        const existing = await fetchCharacterCard(this.http, canonicalAvatar).catch(() => null);
        if (existing) {
          canonicalAvatar = existing.avatar;
          return {
            schema: "st-character-chats/v1",
            avatar: canonicalAvatar,
            count: 0,
            returnedCount: 0,
            truncated: false,
            totalChars: 0,
            chats: [],
            inspectTool: "st.chat.read_recent",
          };
        }
      }
      throw error;
    }
    if (isRecord(chats) && chats.error) {
      return {
        schema: "st-character-chats/v1",
        avatar: canonicalAvatar,
        count: 0,
        returnedCount: 0,
        truncated: false,
        totalChars: 0,
        chats: [],
        inspectTool: "st.chat.read_recent",
      };
    }
    if (!Array.isArray(chats)) throw new StMcpError("character chats endpoint returned non-array response");

    const isDetailed = request.simple === false || Boolean(request.metadata);
    const limit = Math.max(1, Math.min(200, Math.floor(request.limit ?? (isDetailed ? 20 : 50))));
    const maxChars = Math.max(500, Math.min(32000, Math.floor(request.maxChars ?? 8000)));
    const totalChars = measureJsonChars(chats);
    let truncated = chats.length > limit;
    const boundedChats: unknown[] = [];
    let usedChars = 2;

    for (const rawItem of chats.slice(0, limit)) {
      let item: unknown = rawItem;
      if (isRecord(rawItem)) {
        const nextItem: Record<string, unknown> = { ...rawItem };
        for (const [k, v] of Object.entries(nextItem)) {
          if (typeof v === "string") {
            const fieldMax = k === "mes" ? 300 : 500;
            if (v.length > fieldMax) {
              nextItem[k] = truncateText(v, fieldMax).text;
              truncated = true;
            }
          }
        }
        item = nextItem;
      } else if (typeof rawItem === "string" && rawItem.length > 500) {
        item = truncateText(rawItem, 500).text;
        truncated = true;
      }
      const itemChars = measureJsonChars(item) + (boundedChats.length > 0 ? 1 : 0);
      if (boundedChats.length > 0 && usedChars + itemChars > maxChars) {
        truncated = true;
        break;
      }
      boundedChats.push(item);
      usedChars += itemChars;
    }

    return {
      schema: "st-character-chats/v1",
      avatar: canonicalAvatar,
      count: chats.length,
      returnedCount: boundedChats.length,
      truncated,
      totalChars,
      chats: boundedChats,
      inspectTool: "st.chat.read_recent",
    };
  }

  async listWorldbookEntries(
    book: string,
    options: { uid?: number; query?: string; full?: boolean; maxEntries?: number; maxContentChars?: number; maxChars?: number } = {},
  ): Promise<unknown> {
    const rawData = await this.readWorldbook(book);
    const data = isRecord(stripSensitiveFields(rawData).sanitized) ? stripSensitiveFields(rawData).sanitized as Record<string, unknown> : rawData;
    const allEntries = worldbookEntryRecords(data);
    const totalChars = measureJsonChars(data);
    const query = typeof options.query === "string" ? options.query.trim().toLowerCase() : "";

    let matched = allEntries;
    if (options.uid !== undefined) {
      matched = matched.filter(([uid]) => Number(uid) === options.uid);
    }
    if (query) {
      matched = matched.filter(([, entry]) => worldbookEntryMatchesQuery(entry, query));
    }

    const wantFullContent = options.full === true
      || options.uid !== undefined
      || (Boolean(query) && matched.length === 1);
    const maxEntries = Math.max(1, Math.min(200, Math.floor(options.maxEntries ?? 50)));
    const maxContentChars = Math.max(80, Math.floor(options.maxContentChars ?? 240));
    const maxChars = options.full === true
      ? Math.max(1000, Math.min(64000, Math.floor(options.maxChars ?? 12000)))
      : Math.max(1000, Math.min(MAX_BOUNDED_FOLD_CHARS, Math.floor(options.maxChars ?? 12000)));
    const entriesBudget = Math.max(600, maxChars - 800);

    let truncated = !wantFullContent && matched.length > maxEntries;
    const entries: Array<Record<string, unknown>> = [];
    let usedChars = 2;

    const slice = wantFullContent ? matched : matched.slice(0, maxEntries);
    for (const [uid, entry] of slice) {
      const rawContent = String(entry.content ?? "");
      const contentCap = options.full === true
        ? rawContent.length
        : (wantFullContent ? Math.max(240, entriesBudget - 400) : maxContentChars);
      const contentRes = options.full === true
        ? { text: rawContent, truncated: false, totalChars: rawContent.length }
        : truncateText(rawContent, contentCap);
      if (contentRes.truncated) truncated = true;

      const record: Record<string, unknown> = {
        uid: Number(uid),
        comment: entry.comment,
        enabled: !Boolean(entry.disable),
        keys: entry.key,
        secondaryKeys: entry.keysecondary,
        order: entry.order,
        position: entry.position,
        depth: entry.depth,
        role: entry.role,
        content: contentRes.text,
        ...(contentRes.truncated ? { contentLength: contentRes.totalChars, contentTruncated: true } : {}),
      };
      const recordChars = measureJsonChars(record) + (entries.length > 0 ? 1 : 0);
      if (options.full !== true && entries.length > 0 && usedChars + recordChars > entriesBudget) {
        truncated = true;
        break;
      }
      entries.push(record);
      usedChars += recordChars;
    }

    const meta = this.isVanillaSt()
      ? {
        mutationTool: "st.worldbook.upsert_entry",
        mutationTools: ["st.worldbook.upsert_entry", "st.worldbook.delete_entry"],
        mutationActions: ["st.worldbook.upsert_entry", "st.worldbook.delete_entry"],
        mutationScope: "vanilla-st-worldbook-entries",
        requiresLiveClient: false,
      }
      : {
        mutationTool: "nora.control.execute",
        mutationActions: ["worldbook.update-entry", "worldbook.delete-entry"],
        mutationScope: "active-world-owned-entries",
      };

    const result: Record<string, unknown> = {
      schema: "st-worldbook-entries/v1",
      book,
      ...(options.full !== true ? { playGuideHint: "For spoiler-free play guide, worldbook switches, and author FAQ without leaking triggered plot spoilers, prefer st.play.snapshot." } : {}),
      count: allEntries.length,
      matchedCount: matched.length,
      returnedCount: entries.length,
      truncated,
      totalChars,
      entries,
      ...meta,
    };

    if (options.full !== true && measureJsonChars(result) > maxChars) {
      const marked: Record<string, unknown> = { ...result, truncated: true };
      const focusKeys = [
        "schema",
        "book",
        "playGuideHint",
        "count",
        "matchedCount",
        "returnedCount",
        "truncated",
        "totalChars",
        "mutationTool",
        "mutationTools",
        "mutationActions",
        "mutationScope",
        "requiresLiveClient",
      ];
      const folded = foldBoundedJson(marked, {
        maxChars,
        focusPaths: focusKeys,
        alreadySanitized: true,
        previewChars: 80,
      });
      if (isRecord(folded.value)) {
        const out: Record<string, unknown> = { ...folded.value, truncated: true };
        if (measureJsonChars(out) > maxChars) {
          const refold = foldBoundedJson(out, {
            maxChars: Math.max(512, maxChars - 32),
            focusPaths: focusKeys,
            alreadySanitized: true,
            previewChars: 60,
          });
          if (isRecord(refold.value)) return { ...refold.value, truncated: true };
        }
        return out;
      }
    }

    return result;
  }

  async listWorldbooks(): Promise<unknown> {
    const books = await this.http.post("/api/worldinfo/list", {});
    if (!Array.isArray(books)) throw new StMcpError("worldbook list endpoint returned non-array response");
    const meta = this.isVanillaSt()
      ? {
        mutationTool: "st.worldbook.create",
        mutationTools: [
          "st.worldbook.create",
          "st.worldbook.upsert_entry",
          "st.worldbook.delete_entry",
          "st.worldbook.delete",
          "st.worldbook.set_global",
          "st.worldbook.settings_get",
          "st.worldbook.settings_update",
          "st.worldbook.manage",
        ],
        mutationActions: [
          "st.worldbook.create",
          "st.worldbook.upsert_entry",
          "st.worldbook.delete_entry",
          "st.worldbook.delete",
          "st.worldbook.set_global",
          "st.worldbook.settings_get",
          "st.worldbook.settings_update",
          "st.worldbook.manage",
        ],
        mutationScope: "vanilla-st-worldbooks",
        requiresLiveClient: false,
      }
      : {
        mutationTool: "nora.control.execute",
        mutationActions: ["worldbook.update-entry", "worldbook.delete-entry"],
        mutationScope: "active-world-owned-entries",
      };

    return {
      schema: "st-worldbook-list/v1",
      count: books.length,
      books,
      inspectTool: "st.worldbook.inspect",
      ...meta,
    };
  }

  async inspectWorldbook(
    book: string,
    options: { uid?: number; query?: string; jsonPath?: string; full?: boolean; maxEntries?: number; maxContentChars?: number; maxChars?: number } = {},
  ): Promise<unknown> {
    const rawData = await this.readWorldbook(book);
    const stripped = stripSensitiveFields(rawData).sanitized;
    const data: Record<string, unknown> = isRecord(stripped) ? stripped : rawData;
    const allEntries = worldbookEntryRecords(data);
    const totalChars = measureJsonChars(data);
    const maxChars = options.full === true
      ? Math.max(1000, Math.min(64000, Math.floor(options.maxChars ?? 12000)))
      : Math.max(1000, Math.min(MAX_BOUNDED_FOLD_CHARS, Math.floor(options.maxChars ?? 12000)));

    const meta = this.isVanillaSt()
      ? {
        mutationTool: "st.worldbook.upsert_entry",
        mutationTools: [
          "st.worldbook.upsert_entry",
          "st.worldbook.delete_entry",
          "st.worldbook.delete",
          "st.worldbook.set_global",
          "st.worldbook.settings_get",
          "st.worldbook.settings_update",
          "st.worldbook.manage",
        ],
        mutationActions: [
          "st.worldbook.upsert_entry",
          "st.worldbook.delete_entry",
          "st.worldbook.delete",
          "st.worldbook.set_global",
          "st.worldbook.settings_get",
          "st.worldbook.settings_update",
          "st.worldbook.manage",
        ],
        mutationScope: "vanilla-st-worldbooks",
        requiresLiveClient: false,
      }
      : {
        mutationTool: "nora.control.execute",
        mutationActions: ["worldbook.update-entry", "worldbook.delete-entry"],
        mutationScope: "active-world-owned-entries",
      };

    if (typeof options.jsonPath === "string" && options.jsonPath.trim()) {
      const targetPath = options.jsonPath.trim();
      const resolvedValue = resolveSafeJsonPath(data, targetPath, { rootAlias: "data" });
      const folded = options.full === true
        ? { value: resolvedValue, folded: false, foldedPaths: [] as string[] }
        : foldBoundedJson(resolvedValue, {
            maxChars: Math.max(512, maxChars - 1000),
            alreadySanitized: true,
            pathPrefix: targetPath,
          });
      return {
        schema: "st-worldbook/v1",
        mode: "json-path",
        book,
        jsonPath: targetPath,
        value: folded.value,
        folded: folded.folded,
        ...(folded.foldedPaths.length > 0 ? { foldedPaths: folded.foldedPaths } : {}),
        entryCount: allEntries.length,
        truncated: folded.folded,
        totalChars,
        ...meta,
      };
    }

    const query = typeof options.query === "string" ? options.query.trim().toLowerCase() : "";

    let matched = allEntries;
    if (options.uid !== undefined) {
      matched = matched.filter(([uid]) => Number(uid) === options.uid);
    }
    if (query) {
      matched = matched.filter(([, entry]) => worldbookEntryMatchesQuery(entry, query));
    }

    const wantFullContent = options.full === true
      || options.uid !== undefined
      || (Boolean(query) && matched.length === 1);
    const maxEntries = Math.max(1, Math.min(200, Math.floor(options.maxEntries ?? 50)));
    const maxContentChars = Math.max(80, Math.floor(options.maxContentChars ?? 240));
    const dataBudget = Math.max(800, maxChars - 1100);

    let truncated = false;
    let boundedData: Record<string, unknown> = data;
    let returnedEntryCount = allEntries.length;
    let foldedPaths: string[] = [];

    if (options.full !== true) {
      const boundedEntries: Record<string, Record<string, unknown>> = {};
      if (!wantFullContent && matched.length > maxEntries) truncated = true;
      const slice = wantFullContent ? matched : matched.slice(0, maxEntries);
      let usedChars = 2;
      const entriesBudget = Math.max(600, dataBudget - 600);

      for (const [uid, entry] of slice) {
        const rawContent = String(entry.content ?? "");
        const contentCap = wantFullContent ? Math.max(240, entriesBudget - 400) : maxContentChars;
        const contentRes = truncateText(rawContent, contentCap);
        if (contentRes.truncated) truncated = true;
        const nextEntry: Record<string, unknown> = {
          ...entry,
          content: contentRes.text,
          ...(contentRes.truncated ? { contentLength: contentRes.totalChars, contentTruncated: true } : {}),
        };
        const entryChars = measureJsonChars(nextEntry) + uid.length + 4;
        if (Object.keys(boundedEntries).length > 0 && usedChars + entryChars > entriesBudget) {
          truncated = true;
          break;
        }
        boundedEntries[uid] = nextEntry;
        usedChars += entryChars;
      }

      const candidateData: Record<string, unknown> = {
        ...data,
        entries: boundedEntries,
      };
      const folded = foldBoundedJson(candidateData, {
        maxChars: dataBudget,
        focusPaths: ["entries"],
        alwaysFoldNonFocusOverChars: 800,
        alreadySanitized: true,
      });
      boundedData = isRecord(folded.value) ? folded.value : candidateData;
      if (folded.folded) {
        truncated = true;
        foldedPaths = folded.foldedPaths;
      }
      returnedEntryCount = Object.keys(boundedEntries).length;
    }

    const result: Record<string, unknown> = {
      schema: "st-worldbook/v1",
      book,
      data: boundedData,
      entryCount: allEntries.length,
      returnedEntryCount,
      truncated,
      ...(foldedPaths.length > 0 ? { foldedPaths } : {}),
      totalChars,
      ...meta,
    };

    if (options.full !== true && measureJsonChars(result) > maxChars) {
      const marked: Record<string, unknown> = { ...result, truncated: true };
      const focusKeys = [
        "schema",
        "book",
        "entryCount",
        "returnedEntryCount",
        "truncated",
        "totalChars",
        "mutationTool",
        "mutationTools",
        "mutationActions",
        "mutationScope",
        "requiresLiveClient",
      ];
      const folded = foldBoundedJson(marked, {
        maxChars,
        focusPaths: focusKeys,
        alreadySanitized: true,
        previewChars: 80,
      });
      if (isRecord(folded.value)) {
        return { ...folded.value, truncated: true };
      }
    }

    return result;
  }

  async getMvuSettings(): Promise<unknown> {
    const settings = await this.settings();
    const mvuSettings = getPath(settings, "extension_settings.mvu_settings");
    const model = getPath(settings, "extension_settings.mvu_settings.额外模型解析配置");
    const meta = this.isVanillaSt()
      ? {
        connectionTool: "st.extension.settings_update",
        runtimeControlTool: "st.extension.settings_update",
        runtimeActions: ["st.extension.settings_get", "st.extension.settings_update", "st.extension.set_enabled"],
        configurationAvailable: true,
        requiresLiveClient: false,
      }
      : {
        connectionTool: "nora.mvu_model.configure",
        runtimeControlTool: "nora.control.execute",
        runtimeActions: ["mvu.configure", "mvu.enabled", "mvu.model", "mvu.runtime", "mvu.retry"],
      };

    return {
      schema: "st-mvu-settings/v1",
      storage: {
        settingsPath: "extension_settings.mvu_settings",
        endpoint: "/api/settings/get",
        saveEndpoint: "/api/settings/save",
      },
      configured: isRecord(mvuSettings),
      enabled: isMvuVariableModelEnabled(mvuSettings),
      updateMode: getPath(mvuSettings, "更新方式") ?? null,
      model: isRecord(model) ? {
        autoRequest: model["启用自动请求"] ?? null,
        source: model["模型来源"] ?? null,
        name: model["模型名称"] ?? null,
        apiUrl: model["api地址"] ?? null,
        maxChatHistory: model.max_chat_history ?? null,
        maxReplyTokens: model["最大回复token数"] ?? null,
        temperature: model["温度"] ?? null,
      } : null,
      // The raw third-party settings can contain API secrets. Return only the
      // explicitly selected, non-secret fields above.
      ...meta,
    };
  }

  async listMvuEntries(options: {
    book?: string;
    includeContent?: boolean;
    maxEntries?: number;
    maxContentChars?: number;
    maxChars?: number;
  } = {}): Promise<unknown> {
    const bookNames = options.book ? [options.book] : await this.listWorldbookNames();
    const maxEntries = Math.max(1, Math.min(200, Math.floor(options.maxEntries ?? 50)));
    const maxContentChars = Math.max(80, Math.floor(options.maxContentChars ?? (options.includeContent ? 1500 : 240)));
    const maxChars = Math.max(1000, Math.min(48000, Math.floor(options.maxChars ?? 12000)));

    const rawResult: Array<Record<string, unknown>> = [];
    let totalChars = 0;
    for (const book of bookNames) {
      const data = await this.readWorldbook(book).catch((error) => ({ error: String(error), entries: {} }));
      if (!isRecord(data) || data.error) {
        const errItem = { book, error: isRecord(data) ? data.error : "invalid worldbook" };
        rawResult.push(errItem);
        totalChars += measureJsonChars(errItem);
        continue;
      }
      for (const [uid, entry] of worldbookEntryRecords(data)) {
        const kind = classifyMvuWorldbookEntry(entry);
        if (!kind) continue;
        const rawContent = String(entry.content ?? "");
        const item: Record<string, unknown> = {
          book,
          uid: Number(uid),
          kind,
          comment: entry.comment,
          enabled: !Boolean(entry.disable),
          keys: entry.key,
          order: entry.order,
          position: entry.position,
          depth: entry.depth,
          storage: {
            uri: `st://worldbooks/${encodeURIComponent(book)}/entries/${uid}`,
            field: "entries.{uid}.disable",
          },
          content: rawContent,
        };
        totalChars += measureJsonChars(item);
        rawResult.push(item);
      }
    }

    let truncated = rawResult.length > maxEntries;
    const boundedResult: Array<Record<string, unknown>> = [];
    let usedChars = 2;

    for (const item of rawResult.slice(0, maxEntries)) {
      let nextItem = item;
      if (typeof item.content === "string") {
        const res = truncateText(item.content, maxContentChars);
        if (res.truncated) {
          truncated = true;
          nextItem = {
            ...item,
            content: res.text,
            contentLength: res.totalChars,
            contentTruncated: true,
          };
        }
      }
      const itemChars = measureJsonChars(nextItem) + (boundedResult.length > 0 ? 1 : 0);
      if (boundedResult.length > 0 && usedChars + itemChars > maxChars) {
        truncated = true;
        break;
      }
      boundedResult.push(nextItem);
      usedChars += itemChars;
    }

    const meta = this.isVanillaSt()
      ? {
        mutationTool: "st.worldbook.upsert_entry",
        mutationTools: ["st.worldbook.upsert_entry", "st.worldbook.delete_entry"],
        mutationActions: ["st.worldbook.upsert_entry", "st.worldbook.delete_entry"],
        mutationScope: "vanilla-st-worldbook-entries",
        requiresLiveClient: false,
      }
      : {
        mutationTool: "nora.control.execute",
        mutationActions: ["worldbook.update-entry", "worldbook.delete-entry"],
        mutationScope: "active-world-owned-entries",
      };

    return {
      schema: "st-mvu-entries/v1",
      scope: options.book ? "worldbook" : "all-worldbooks",
      book: options.book,
      count: rawResult.filter((item) => !item.error).length,
      returnedCount: boundedResult.length,
      truncated,
      totalChars,
      entries: boundedResult,
      ...meta,
    };
  }

  async extensionRegistry(): Promise<unknown> {
    const settings: Record<string, unknown> = await this.settings();
    const extensionSettings = isRecord(settings.extension_settings) ? settings.extension_settings : {};
    const disabled = new Set(asStringArray(extensionSettings.disabledExtensions));
    const discovered = await this.http.get("/api/extensions/discover");
    if (!Array.isArray(discovered)) throw new StMcpError("Extension discovery returned a non-array response.");
    const extensions = Array.isArray(discovered) ? discovered.filter(isRecord).map((item) => {
      const name = String(item.name || "");
      const isJsSlashRunner = /^(?:third-party\/)?js-slash-runner$/i.test(name.trim())
        || name.trim().toLowerCase().endsWith("/js-slash-runner");
      const candidates = isJsSlashRunner
        ? [...new Set(["tavern_helper", ...extensionConfigCandidates(name)])]
        : extensionConfigCandidates(name);
      const configKey = candidates.find((candidate) => Object.prototype.hasOwnProperty.call(extensionSettings, candidate)) || null;
      const runtimeSummary = isJsSlashRunner
        ? buildTavernHelperRuntimeSummary(extensionSettings.tavern_helper)
        : undefined;
      return {
        ...item,
        enabled: !disabled.has(name),
        configKey,
        configCandidates: candidates,
        hasConfig: Boolean(configKey),
        configKeys: configKey && isRecord(extensionSettings[configKey]) ? Object.keys(extensionSettings[configKey] as Record<string, unknown>) : [],
        ...(runtimeSummary ? { runtimeSummary } : {}),
      };
    }) : discovered;

    const meta = this.isVanillaSt()
      ? {
        controlTool: "st.extension.set_enabled",
        controlTools: [
          "st.extension.install",
          "st.extension.set_enabled",
          "st.extension.update",
          "st.extension.uninstall",
          "st.extension.settings_get",
          "st.extension.settings_update",
          "st.extension.git",
        ],
        controlActions: [
          "st.extension.install",
          "st.extension.set_enabled",
          "st.extension.update",
          "st.extension.uninstall",
          "st.extension.settings_get",
          "st.extension.settings_update",
          "st.extension.git",
        ],
        inventoryKind: "discovered-modules",
        lifecyclePolicy: "Manage third-party extensions directly via st.extension.* tools (built-in/reserved extensions are protected from uninstall; requires confirm: true).",
        configurationAvailable: true,
        requiresLiveClient: false,
        settingsRoot: "extension_settings",
      }
      : {
        controlTool: "nora.control.execute",
        controlActions: ["plugins.enabled", "plugins.configure", "plugins.install", "plugins.update", "plugins.uninstall"],
        inventoryKind: "discovered-modules",
        liveLibraryAction: "plugins.list",
        lifecyclePolicy: "Read plugins.list for editable/protected policy and revision; discovered modules are not necessarily editable library items.",
        requiresLiveClient: true,
        settingsRoot: "extension_settings",
      };

    return {
      extensions,
      extensionSettingsKeys: Object.keys(extensionSettings).sort(),
      disabledExtensions: [...disabled].sort(),
      ...meta,
    };
  }

  async pluginRegistry(): Promise<unknown> {
    const config = await this.readYamlFile(this.config.configPath);
    const meta = this.isVanillaSt()
      ? {
        serverPluginConfigurationAvailable: false,
        frontendExtensionConfigurationAvailable: true,
        frontendExtensionTools: [
          "st.extension.registry",
          "st.extension.install",
          "st.extension.set_enabled",
          "st.extension.update",
          "st.extension.uninstall",
          "st.extension.settings_get",
          "st.extension.settings_update",
          "st.extension.git",
        ],
        requiresLiveClient: false,
        reason: "Server plugins in config.yaml/plugins are inspection-only; manage frontend extensions via st.extension.install, st.extension.set_enabled, st.extension.update, st.extension.uninstall, and st.extension.settings_update.",
      }
      : {
        configurationAvailable: false,
        reason: "Server plugins are inspection-only; frontend extension controls are exposed by st.extension.registry.",
      };

    return {
      serverPluginsEnabled: getPath(config, "enableServerPlugins"),
      serverPluginsAutoUpdate: getPath(config, "enableServerPluginsAutoUpdate"),
      plugins: await this.listServerPlugins(),
      routesMount: "/api/plugins/{pluginId}",
      ...meta,
    };
  }

  async regexRegistry(options: {
    scope?: "global" | "preset";
    presetName?: string;
    apiId?: PresetApiId;
    id?: string;
    scriptName?: string;
    full?: boolean;
    maxFieldChars?: number;
    maxScripts?: number;
    maxChars?: number;
  } = {}): Promise<unknown> {
    const scope = options.scope || "global";
    const settings: Record<string, unknown> = await this.settings();
    const extensionSettings = asRecord(settings.extension_settings);
    const characterAllowedRegex = asStringArray(extensionSettings.character_allowed_regex);
    const rawPresetAllowed = asRecord(extensionSettings.preset_allowed_regex);
    const presetAllowedRegex: Record<string, string[]> = {};
    for (const [k, v] of Object.entries(rawPresetAllowed)) {
      presetAllowedRegex[k] = asStringArray(v);
    }

    let allScripts: Record<string, unknown>[];
    let presetMeta: { apiId: PresetApiId; presetName: string; presetRegexAllowed: boolean } | null = null;
    if (scope === "preset") {
      if (!options.presetName || !options.presetName.trim()) {
        throw new NoraRequestError("presetName is required when scope is 'preset'.", "NORA_PRESET_INVALID");
      }
      if (!this.config.userDataRoot) {
        throw new NoraRequestError("userDataRoot is required to inspect preset regex scripts.", "NORA_PRESET_INVALID");
      }
      const apiId: PresetApiId = options.apiId || "openai";
      const PRESET_DIRS: Record<PresetApiId, string> = {
        openai: "OpenAI Settings",
        textgenerationwebui: "TextGen Settings",
        novel: "NovelAI Settings",
        kobold: "KoboldAI Settings",
        instruct: "instruct",
        context: "context",
        sysprompt: "sysprompt",
        reasoning: "reasoning",
      };
      const folderName = PRESET_DIRS[apiId];
      if (!folderName) {
        throw new NoraRequestError(`Unsupported preset apiId '${String(apiId)}'.`, "NORA_PRESET_INVALID");
      }
      const safePresetName = assertSafeRelativeSegment(options.presetName.trim(), "presetName");
      const presetFile = await resolveInsideRoot(
        path.join(this.config.userDataRoot, folderName),
        `${safePresetName}.json`,
        { rejectSymlinkLeaf: true },
      );
      const parsedPreset = JSON.parse(await fs.readFile(presetFile, "utf8"));
      if (!isRecord(parsedPreset)) {
        throw new NoraRequestError("Preset file is not a valid JSON object.", "NORA_PRESET_INVALID");
      }
      const presetExt = asRecord(parsedPreset.extensions);
      allScripts = Array.isArray(presetExt.regex_scripts) ? presetExt.regex_scripts.filter(isRecord) : [];
      presetMeta = {
        apiId,
        presetName: safePresetName,
        presetRegexAllowed: (presetAllowedRegex[apiId] || []).includes(safePresetName),
      };
    } else {
      allScripts = Array.isArray(extensionSettings.regex) ? extensionSettings.regex.filter(isRecord) : [];
    }

    const totalChars = measureJsonChars(allScripts);

    let matched = allScripts.map((script, index) => ({ script, index }));
    if (options.id) {
      matched = matched.filter(({ script }) => String(script.id || "") === options.id);
    }
    if (options.scriptName) {
      matched = matched.filter(({ script }) => String(script.scriptName || "") === options.scriptName);
    }

    const wantFull = options.full === true
      || ((Boolean(options.id) || Boolean(options.scriptName)) && matched.length === 1);
    const maxFieldChars = Math.max(80, Math.floor(options.maxFieldChars ?? 300));
    const maxScripts = Math.max(1, Math.min(200, Math.floor(options.maxScripts ?? 50)));
    const maxChars = Math.max(1000, Math.min(48000, Math.floor(options.maxChars ?? 14000)));

    let truncated = !wantFull && matched.length > maxScripts;
    const boundedScripts: Array<Record<string, unknown>> = [];
    let usedChars = 2;

    const slice = wantFull ? matched : matched.slice(0, maxScripts);
    for (const { script, index } of slice) {
      const findRaw = typeof script.findRegex === "string" ? script.findRegex : String(script.findRegex ?? "");
      const replaceRaw = typeof script.replaceString === "string" ? script.replaceString : String(script.replaceString ?? "");
      const findRes = wantFull ? { text: findRaw, truncated: false, totalChars: findRaw.length } : truncateText(findRaw, maxFieldChars);
      const replaceRes = wantFull ? { text: replaceRaw, truncated: false, totalChars: replaceRaw.length } : truncateText(replaceRaw, maxFieldChars);
      if (findRes.truncated || replaceRes.truncated) truncated = true;

      const entry: Record<string, unknown> = {
        index,
        id: script.id,
        name: script.scriptName,
        enabled: !Boolean(script.disabled),
        findRegex: findRes.text,
        replaceString: replaceRes.text,
        ...(findRes.truncated ? { findRegexLength: findRes.totalChars } : {}),
        ...(replaceRes.truncated ? { replaceStringLength: replaceRes.totalChars } : {}),
        placements: script.placement,
        trimStrings: script.trimStrings,
        promptOnly: script.promptOnly,
        markdownOnly: script.markdownOnly,
        runOnEdit: script.runOnEdit,
        minDepth: script.minDepth,
        maxDepth: script.maxDepth,
        substituteRegex: script.substituteRegex,
      };
      const entryChars = measureJsonChars(entry) + (boundedScripts.length > 0 ? 1 : 0);
      if (!wantFull && boundedScripts.length > 0 && usedChars + entryChars > maxChars) {
        truncated = true;
        break;
      }
      boundedScripts.push(entry);
      usedChars += entryChars;
    }

    const meta = this.isVanillaSt()
      ? {
        controlTool: "st.regex.upsert",
        controlTools: ["st.regex.upsert", "st.regex.set_enabled", "st.regex.delete", "st.regex.manage"],
        controlActions: ["st.regex.upsert", "st.regex.set_enabled", "st.regex.delete", "st.regex.manage"],
        configurationAvailable: true,
        requiresLiveClient: false,
      }
      : {
        controlTool: "nora.control.execute",
        controlActions: ["regex.create", "regex.enabled", "regex.update", "regex.delete"],
        requiresLiveClient: true,
      };

    return {
      schema: "st-regex-registry/v1",
      scope,
      ...(presetMeta ? {
        apiId: presetMeta.apiId,
        presetName: presetMeta.presetName,
        presetRegexAllowed: presetMeta.presetRegexAllowed,
      } : {}),
      settingsPath: scope === "preset" ? "preset.extensions.regex_scripts" : "extension_settings.regex",
      characterAllowedRegex,
      presetAllowedRegex,
      placements: {
        user_input: 1,
        ai_output: 2,
        slash_command: 3,
        world_info: 5,
        reasoning: 6,
      },
      substituteRegex: { none: 0, raw: 1, escaped: 2 },
      count: allScripts.length,
      returnedCount: boundedScripts.length,
      truncated,
      totalChars,
      scripts: boundedScripts,
      ...meta,
    };
  }

  async quickReplyRegistry(options: {
    setName?: string;
    full?: boolean;
    maxMessageChars?: number;
    maxSets?: number;
    maxRepliesPerSet?: number;
    maxChars?: number;
  } = {}): Promise<unknown> {
    const envelope: Record<string, unknown> = await this.settingsEnvelope();
    const settings = parseSettingsFromEnvelope(envelope);
    const extensionSettings = asRecord(settings.extension_settings);
    const quickReplyV2 = normalizeQuickReplySettings(extensionSettings.quickReplyV2, extensionSettings.quickReply);
    const allPresets: Record<string, unknown>[] = Array.isArray(envelope.quickReplyPresets)
      ? envelope.quickReplyPresets.filter(isRecord)
      : [];
    const totalChars = measureJsonChars(allPresets);

    const matchedPresets = options.setName
      ? allPresets.filter((preset) => String(preset.name || "") === options.setName)
      : allPresets;

    const wantFull = options.full === true || (Boolean(options.setName) && matchedPresets.length === 1);
    const maxMessageChars = Math.max(80, Math.floor(options.maxMessageChars ?? 240));
    const maxSets = Math.max(1, Math.min(100, Math.floor(options.maxSets ?? 30)));
    const maxRepliesPerSet = Math.max(1, Math.min(200, Math.floor(options.maxRepliesPerSet ?? 40)));
    const maxChars = Math.max(1000, Math.min(48000, Math.floor(options.maxChars ?? 14000)));

    let truncated = !wantFull && matchedPresets.length > maxSets;
    const boundedSets: Array<Record<string, unknown>> = [];
    let usedChars = 2;

    const setSlice = wantFull ? matchedPresets : matchedPresets.slice(0, maxSets);
    for (const preset of setSlice) {
      const allReplies = Array.isArray(preset.qrList) ? preset.qrList.filter(isRecord) : [];
      if (!wantFull && allReplies.length > maxRepliesPerSet) truncated = true;
      const replySlice = wantFull ? allReplies : allReplies.slice(0, maxRepliesPerSet);
      const quickReplies = replySlice.map((qr) => {
        const rawMsg = typeof qr.message === "string" ? qr.message : String(qr.message ?? "");
        const msgRes = wantFull
          ? { text: rawMsg, truncated: false, totalChars: rawMsg.length }
          : truncateText(rawMsg, maxMessageChars);
        if (msgRes.truncated) truncated = true;
        return {
          id: qr.id,
          label: qr.label,
          title: qr.title,
          hidden: qr.isHidden,
          automationId: qr.automationId,
          message: msgRes.text,
          ...(msgRes.truncated ? { messageLength: msgRes.totalChars, messageTruncated: true } : {}),
        };
      });

      const setObj: Record<string, unknown> = {
        name: preset.name,
        version: preset.version,
        disableSend: preset.disableSend,
        placeBeforeInput: preset.placeBeforeInput,
        injectInput: preset.injectInput,
        color: preset.color,
        quickReplyCount: allReplies.length,
        quickReplies,
      };
      const setChars = measureJsonChars(setObj) + (boundedSets.length > 0 ? 1 : 0);
      if (!wantFull && boundedSets.length > 0 && usedChars + setChars > maxChars) {
        truncated = true;
        break;
      }
      boundedSets.push(setObj);
      usedChars += setChars;
    }

    const meta = this.isVanillaSt()
      ? {
        configurationAvailable: true,
        mutationTool: "st.quick_reply.upsert_set",
        mutationTools: ["st.quick_reply.upsert_set", "st.quick_reply.delete_set", "st.quick_reply.manage"],
        requiresLiveClient: false,
        reason: "Manage Quick Reply V2 sets directly via st.quick_reply.upsert_set, st.quick_reply.delete_set, and st.quick_reply.manage (requires confirm: true).",
      }
      : {
        configurationAvailable: false,
        reason: "Quick Reply mutation is not part of the Nora product control catalog.",
      };

    return {
      schema: "st-quick-reply-registry/v1",
      settingsPath: "extension_settings.quickReplyV2",
      setEndpoint: "/api/quick-replies/save",
      deleteEndpoint: "/api/quick-replies/delete",
      enabled: Boolean(quickReplyV2.isEnabled),
      config: quickReplyV2.config,
      characterConfigs: isRecord(quickReplyV2.characterConfigs) ? quickReplyV2.characterConfigs : {},
      setCount: allPresets.length,
      truncated,
      totalChars,
      sets: boundedSets,
      ...meta,
    };
  }

  private async settings(): Promise<Record<string, unknown>> {
    const response = await this.settingsEnvelope();
    return parseSettingsFromEnvelope(response);
  }

  private async settingsEnvelope(): Promise<Record<string, unknown>> {
    const response = await this.http.post("/api/settings/get", {});
    if (!isRecord(response)) throw new StMcpError("settings endpoint returned non-object response");
    return response;
  }

  private async listServerPlugins(): Promise<unknown> {
    const pluginsPath = path.join(this.config.stRoot, "plugins");
    const entries = await fs.readdir(pluginsPath, { withFileTypes: true }).catch(() => []);
    return Promise.all(entries.filter((entry) => entry.isDirectory()).map(async (entry) => {
      const pluginRoot = path.join(pluginsPath, entry.name);
      const packagePath = path.join(pluginRoot, "package.json");
      const manifest = await this.readJsonFile(packagePath).catch(() => null);
      return { name: entry.name, root: pluginRoot, package: manifest };
    }));
  }

  private async readWorldbook(book: string): Promise<Record<string, unknown>> {
    const data = await this.http.post("/api/worldinfo/get", { name: book });
    if (!isRecord(data)) throw new StMcpError(`worldbook not found or invalid: ${book}`);
    if (!isRecord(data.entries)) data.entries = {};
    return data;
  }

  private async listWorldbookNames(): Promise<string[]> {
    const response = await this.http.post("/api/worldinfo/list", {});
    if (!Array.isArray(response)) throw new StMcpError("worldbook list endpoint returned non-array response");
    return response
      .filter(isRecord)
      .map((book) => String(book.file_id || book.name || "").trim())
      .filter(Boolean);
  }

  private async readJsonFile(filePath: string): Promise<unknown> {
    return JSON.parse(await fs.readFile(filePath, "utf8"));
  }

  private async readYamlFile(filePath: string): Promise<Record<string, unknown>> {
    const parsed = YAML.parse(await fs.readFile(filePath, "utf8"));
    if (!isRecord(parsed)) throw new StMcpError(`YAML file did not parse to an object: ${filePath}`);
    return parsed;
  }

}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asRecord(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function splitPath(dottedPath: string): string[] {
  const parts = dottedPath.split(".").map((part) => part.trim()).filter(Boolean);
  if (parts.length === 0) throw new StMcpError(`invalid dotted path: ${dottedPath}`);
  return parts;
}

function getPath(target: unknown, dottedPath: string): unknown {
  const parts = splitPath(dottedPath);
  let cursor = target;
  for (const part of parts) {
    if (!isRecord(cursor)) return undefined;
    cursor = cursor[part];
  }
  return cursor;
}

function isMvuVariableModelEnabled(settings: unknown): boolean {
  return isRecord(settings)
    && settings["更新方式"] === "额外模型解析"
    && asRecord(settings["额外模型解析配置"])["启用自动请求"] !== false;
}

function classifyMvuWorldbookEntry(entry: Record<string, unknown>): string | null {
  const comment = String(entry.comment || "");
  const content = String(entry.content || "");
  const keys = Array.isArray(entry.key) ? entry.key.join("\n") : "";
  const haystack = `${comment}\n${keys}\n${content}`;
  if (/\[InitVar\]/i.test(haystack)) return "init_var";
  if (/\[mvu_update\]/i.test(haystack)) return "mvu_update";
  if (/\[mvu_plot\]/i.test(haystack)) return "mvu_plot";
  if (/format_message_variable::stat_data|get_message_variable::stat_data|{{getvar::stat_data/.test(haystack)) {
    return "mvu_state_reader";
  }
  if (/变量更新规则|变量输出格式|MUV变量规则|MVU变量规则/i.test(haystack)) return "variable_rule";
  return null;
}

function summarizeCharacterBook(book: Record<string, unknown>): { summary: Record<string, unknown>; didSummarize: boolean } {
  const entriesRaw = Array.isArray(book.entries)
    ? book.entries.filter(isRecord)
    : (isRecord(book.entries) ? Object.values(book.entries).filter(isRecord) : []);
  const bookChars = measureJsonChars(book);
  if (entriesRaw.length === 0 && bookChars <= 400) {
    return { summary: book, didSummarize: false };
  }
  const enabledCount = entriesRaw.filter((e) => e.disable !== true && e.enabled !== false).length;
  const sampleEntries = entriesRaw.slice(0, 8).map((e, idx) => ({
    uid: e.uid ?? e.id ?? idx,
    comment: truncateText(String(e.comment ?? e.name ?? ""), 60).text,
    enabled: e.disable !== true && e.enabled !== false,
  }));
  return {
    didSummarize: true,
    summary: {
      summarized: true,
      name: typeof book.name === "string" ? book.name : "",
      entryCount: entriesRaw.length,
      enabledCount,
      totalChars: bookChars,
      sampleEntries,
      ...(entriesRaw.length > sampleEntries.length ? { omittedEntries: entriesRaw.length - sampleEntries.length } : {}),
    },
  };
}

function summarizeCardRegexScripts(rawScripts: unknown[]): { summary: unknown; didSummarize: boolean } {
  const scripts = rawScripts.filter(isRecord);
  if (scripts.length === 0) {
    return { summary: [], didSummarize: false };
  }
  let heavyFrontendCount = 0;
  const summarizedScripts = scripts.slice(0, 12).map((s, idx) => {
    const replaceRaw = typeof s.replaceString === "string" ? s.replaceString : "";
    const findRaw = typeof s.findRegex === "string" ? s.findRegex : "";
    const isHeavy = isHeavyFrontendRegexScript(s);
    if (isHeavy) heavyFrontendCount += 1;
    return {
      id: typeof s.id === "string" && s.id.trim() ? s.id.trim() : `regex-${idx}`,
      scriptName: truncateText(String(s.scriptName ?? ""), 80).text,
      enabled: s.disabled !== true,
      placement: Array.isArray(s.placement) ? s.placement : [],
      isHeavyFrontendHtml: isHeavy,
      replaceStringChars: replaceRaw.length,
      findRegex: truncateText(findRaw, 100).text,
      replacePreview: truncateText(replaceRaw, 100).text,
    };
  });
  for (const s of scripts.slice(12)) {
    if (isHeavyFrontendRegexScript(s)) heavyFrontendCount += 1;
  }
  return {
    didSummarize: true,
    summary: {
      summarized: true,
      count: scripts.length,
      heavyFrontendCount,
      totalChars: measureJsonChars(rawScripts),
      scripts: summarizedScripts,
      ...(scripts.length > summarizedScripts.length ? { omittedScripts: scripts.length - summarizedScripts.length } : {}),
    },
  };
}

const PROMPT_OVERRIDE_EXT_KEY_RE = /(?:jailbreak|prompt|system_?prompt|post_?history|instruction|prefill|bypass)/i;

function foldPromptOverrideVariablesInL1(
  rawVars: Record<string, unknown>,
  baseJsonPath: string,
): { variables: Record<string, unknown>; didFold: boolean } {
  const sanitizedVars = stripSensitiveFields(rawVars).sanitized;
  const source = isRecord(sanitizedVars) ? sanitizedVars : rawVars;
  const out: Record<string, unknown> = {};
  let didFold = false;
  for (const [k, v] of Object.entries(source).slice(0, 30)) {
    const keyPath = `${baseJsonPath}.${k}`;
    if (typeof v === "string" && v.length > 80 && PROMPT_OVERRIDE_EXT_KEY_RE.test(k)) {
      out[k] = {
        folded: true,
        totalChars: v.length,
        jsonPath: keyPath,
      };
      didFold = true;
    } else if (isRecord(v)) {
      const nested = foldPromptOverrideVariablesInL1(v, keyPath);
      out[k] = nested.variables;
      if (nested.didFold) didFold = true;
    } else if (typeof v === "string" && v.length > 240) {
      out[k] = {
        folded: true,
        totalChars: v.length,
        jsonPath: keyPath,
      };
      didFold = true;
    } else {
      out[k] = v;
    }
  }
  return { variables: out, didFold };
}

function summarizeTavernHelperExtension(
  extensions: Record<string, unknown>,
  key: "tavern_helper" | "TavernHelper_scripts",
  foldPromptOverrides = false,
): { summary: Record<string, unknown>; didSummarize: boolean } {
  const rawVal = extensions[key];
  const rawChars = measureJsonChars(rawVal);
  const isolated = { [key]: rawVal };
  const scripts = extractTavernHelperScripts(isolated);

  let rawVars: Record<string, unknown> | null = null;
  let varsBasePath = `card.data.extensions.${key}.variables`;
  if (key === "tavern_helper") {
    if (Array.isArray(rawVal)) {
      for (let i = 0; i < rawVal.length; i += 1) {
        const entry = rawVal[i];
        if (Array.isArray(entry) && entry.length >= 2 && entry[0] === "variables" && isRecord(entry[1])) {
          rawVars = entry[1];
          varsBasePath = `card.data.extensions.tavern_helper[${i}][1]`;
          break;
        }
      }
    } else if (isRecord(rawVal) && isRecord(rawVal.variables)) {
      rawVars = rawVal.variables;
    }
  }

  const foldedVars = rawVars && foldPromptOverrides
    ? foldPromptOverrideVariablesInL1(rawVars, varsBasePath)
    : null;

  if (scripts.length === 0 && rawChars <= 240 && !(foldedVars && foldedVars.didFold)) {
    return { summary: isRecord(rawVal) ? rawVal : { raw: rawVal }, didSummarize: false };
  }
  const format = key === "TavernHelper_scripts"
    ? "TavernHelper_scripts"
    : (Array.isArray(rawVal) ? "tuple-array" : "object");
  const scriptSummaries = scripts.slice(0, 12).map((s) => ({
    id: s.id,
    name: truncateText(s.name, 80).text,
    enabled: s.enabled,
    contentChars: s.contentChars,
    ...(s.folder ? { folder: truncateText(s.folder, 60).text } : {}),
  }));
  return {
    didSummarize: true,
    summary: {
      summarized: true,
      format,
      scriptCount: scripts.length,
      enabledCount: scripts.filter((s) => s.enabled).length,
      totalChars: rawChars,
      scripts: scriptSummaries,
      ...(scripts.length > scriptSummaries.length ? { omittedScripts: scripts.length - scriptSummaries.length } : {}),
      ...(foldedVars && Object.keys(foldedVars.variables).length > 0 ? { variables: foldedVars.variables } : {}),
    },
  };
}

function buildTavernHelperRuntimeSummary(rawHelper: unknown): Record<string, unknown> {
  const th = isRecord(rawHelper) ? rawHelper : {};
  const thRender = isRecord(th.render) ? th.render : {};
  const thScript = isRecord(th.script) ? th.script : {};
  const thEnabled = isRecord(thScript.enabled) ? thScript.enabled : {};
  const thPopuped = isRecord(thScript.popuped) ? thScript.popuped : {};
  const enabledChars = asStringArray(thEnabled.characters);
  const popupedChars = asStringArray(thPopuped.characters);
  const globalScripts = Array.isArray(thScript.scripts) ? thScript.scripts : [];
  return {
    renderEnabled: thRender.enabled !== false,
    globalScriptsEnabled: thEnabled.global !== false,
    allowedCharacterCount: enabledChars.length,
    allowedCharacters: enabledChars.slice(0, 30),
    popupedCharacterCount: popupedChars.length,
    popupedCharacters: popupedChars.slice(0, 30),
    globalScriptCount: globalScripts.length,
  };
}

function enforceDefaultL1PayloadBudget(
  result: Record<string, unknown>,
  boundedCard: Record<string, unknown>,
  longFields: readonly string[],
  markTruncated: (fieldName: string) => void,
  maxTotalChars: number,
): void {
  if (measureJsonChars(result) <= maxTotalChars) return;

  // Pass 1: strip raw json_data dump in L1 summary
  if (typeof boundedCard.json_data === "string" && boundedCard.json_data.length > 0) {
    boundedCard.json_data = "[omitted in L1 summary]";
    markTruncated("json_data");
  }
  if (measureJsonChars(result) <= maxTotalChars) return;

  // Pass 2: progressively tighten narrative fields and alternate_greetings
  const shrinkFields = (limit: number) => {
    for (const field of longFields) {
      const topVal = boundedCard[field];
      if (typeof topVal === "string" && topVal.length > limit) {
        boundedCard[field] = truncateText(topVal, limit).text;
        markTruncated(field);
      }
      if (isRecord(boundedCard.data)) {
        const dataVal = boundedCard.data[field];
        if (typeof dataVal === "string" && dataVal.length > limit) {
          boundedCard.data[field] = truncateText(dataVal, limit).text;
          markTruncated(field);
        }
      }
    }
    const altLimit = Math.min(120, limit);
    if (Array.isArray(boundedCard.alternate_greetings)) {
      const altRes = boundAlternateGreetings(boundedCard.alternate_greetings, altLimit, 2);
      if (altRes.truncated) {
        boundedCard.alternate_greetings = altRes.items;
        markTruncated("alternate_greetings");
      }
    }
    if (isRecord(boundedCard.data) && Array.isArray(boundedCard.data.alternate_greetings)) {
      const altRes = boundAlternateGreetings(boundedCard.data.alternate_greetings, altLimit, 2);
      if (altRes.truncated) {
        boundedCard.data.alternate_greetings = altRes.items;
        markTruncated("alternate_greetings");
      }
    }
  };

  for (const limit of [240, 120, 64]) {
    shrinkFields(limit);
    if (measureJsonChars(result) <= maxTotalChars) return;
  }

  // Pass 3: strip previews from summarized unknown extensions and cap unknown extension keys
  if (isRecord(boundedCard.data) && isRecord(boundedCard.data.extensions)) {
    const exts = boundedCard.data.extensions;
    const PROTECTED_KEYS = new Set(["world", "fav", "talkativeness", "regex_scripts", "tavern_helper", "TavernHelper_scripts"]);
    const unknownKeys = Object.keys(exts).filter((k) => !PROTECTED_KEYS.has(k));
    for (const key of unknownKeys) {
      const val = exts[key];
      if (isRecord(val) && val.summarized === true) {
        exts[key] = { summarized: true, totalChars: val.totalChars };
      } else if (measureJsonChars(val) > 80) {
        exts[key] = { summarized: true, totalChars: measureJsonChars(val) };
        markTruncated(`extensions.${key}`);
      }
    }
    if (unknownKeys.length > 8) {
      const omitted = unknownKeys.slice(8);
      for (const key of omitted) delete exts[key];
      exts._omittedExtensionKeys = omitted.length;
    }
  }
  if (measureJsonChars(result) <= maxTotalChars) return;

  // Pass 4: compact sample lists inside character_book / regex_scripts / tavern_helper while preserving semantic signals
  if (isRecord(boundedCard.data)) {
    if (isRecord(boundedCard.data.character_book) && Array.isArray(boundedCard.data.character_book.sampleEntries)) {
      boundedCard.data.character_book = {
        ...boundedCard.data.character_book,
        sampleEntries: (boundedCard.data.character_book.sampleEntries as unknown[]).slice(0, 3),
      };
    }
    if (isRecord(boundedCard.data.extensions)) {
      const exts = boundedCard.data.extensions;
      if (isRecord(exts.regex_scripts) && Array.isArray(exts.regex_scripts.scripts)) {
        exts.regex_scripts = {
          ...exts.regex_scripts,
          scripts: (exts.regex_scripts.scripts as Record<string, unknown>[]).slice(0, 6).map((s) => ({
            id: s.id,
            scriptName: truncateText(String(s.scriptName ?? ""), 40).text,
            enabled: s.enabled,
            isHeavyFrontendHtml: s.isHeavyFrontendHtml,
            replaceStringChars: s.replaceStringChars,
          })),
        };
      }
      if (isRecord(exts.tavern_helper) && Array.isArray(exts.tavern_helper.scripts)) {
        exts.tavern_helper = {
          ...exts.tavern_helper,
          scripts: (exts.tavern_helper.scripts as unknown[]).slice(0, 6),
        };
      }
    }
  }
  if (measureJsonChars(result) <= maxTotalChars) return;

  // Pass 5: drop redundant data.* copies of narrative strings that already exist at top-level
  if (isRecord(boundedCard.data)) {
    for (const field of longFields) {
      if (typeof boundedCard[field] === "string" && field in boundedCard.data) {
        delete boundedCard.data[field];
      }
    }
    if (isRecord(boundedCard.data.character_book) && "sampleEntries" in boundedCard.data.character_book) {
      delete boundedCard.data.character_book.sampleEntries;
    }
  }
  shrinkFields(32);
  if (measureJsonChars(result) <= maxTotalChars) return;

  // Final safety cap: compact visibleTextSummary & verbose metadata strings if still slightly over budget
  if (isRecord(result.visibleTextSummary) && measureJsonChars(result) > maxTotalChars) {
    const vts = result.visibleTextSummary;
    if (Array.isArray(vts.alternateGreetingsPreview) && vts.alternateGreetingsPreview.length > 3) {
      vts.alternateGreetingsPreview = (vts.alternateGreetingsPreview as unknown[]).slice(0, 3);
    }
    if (typeof vts.firstMesVisibleText === "string" && vts.firstMesVisibleText.length > 200) {
      vts.firstMesVisibleText = clipPreviewText(vts.firstMesVisibleText, 200);
    }
    if (measureJsonChars(result) > maxTotalChars) {
      vts.alternateGreetingsPreview = [];
      if (typeof vts.firstMesVisibleText === "string" && vts.firstMesVisibleText.length > 80) {
        vts.firstMesVisibleText = clipPreviewText(vts.firstMesVisibleText, 80);
      }
    }
  }
  if (Array.isArray(result.truncatedFields) && result.truncatedFields.length > 10) {
    result.truncatedFields = [...(result.truncatedFields as string[]).slice(0, 10), "...more"];
  }
}

function buildCharacterVisibleTextSummary(
  card: Record<string, unknown>,
  cardData: Record<string, unknown>,
  cardExts: Record<string, unknown>,
): {
  uiKind: UiKind;
  externalUrls: string[];
  firstMesVisibleText: string;
  firstMesVisibleChars: number;
  alternateGreetingsCount: number;
  alternateGreetingsPreview: Array<{ index: number; visiblePreview: string }>;
} {
  const rawFirstMes = typeof cardData.first_mes === "string" && cardData.first_mes.trim().length > 0
    ? cardData.first_mes
    : (typeof card.first_mes === "string" ? card.first_mes : "");
  const rawRegex = Array.isArray(cardExts.regex_scripts) ? cardExts.regex_scripts.filter(isRecord) : [];
  const helperScripts = extractTavernHelperScripts(cardExts);
  const extraSources: string[] = [];
  for (const rx of rawRegex) {
    if (typeof rx.replaceString === "string" && rx.replaceString.length > 0) {
      extraSources.push(rx.replaceString);
    }
  }
  for (const sc of helperScripts) {
    if (sc.content) extraSources.push(sc.content);
  }
  const firstRes = extractVisibleText(rawFirstMes, {
    maxChars: 500,
    preserveNewlines: true,
    extraSources,
  });

  const rawAlts = Array.isArray(cardData.alternate_greetings)
    ? cardData.alternate_greetings
    : (Array.isArray(card.alternate_greetings) ? card.alternate_greetings : []);
  const nonEmptyAlts = rawAlts
    .map((item, idx) => ({ idx, raw: typeof item === "string" ? item : "" }))
    .filter((entry) => entry.raw.trim().length > 0);
  const alternateGreetingsPreview = nonEmptyAlts.slice(0, 6).map(({ idx, raw }) => ({
    index: idx,
    visiblePreview: extractVisibleText(raw, { maxChars: 80, preserveNewlines: false }).visibleText,
  }));

  return {
    uiKind: firstRes.uiKind,
    externalUrls: firstRes.externalUrls,
    firstMesVisibleText: firstRes.visibleText,
    firstMesVisibleChars: firstRes.visibleChars,
    alternateGreetingsCount: nonEmptyAlts.length,
    alternateGreetingsPreview,
  };
}

function boundAlternateGreetings(
  items: unknown[],
  maxItemChars: number,
  maxItems = 5,
): { items: unknown[]; truncated: boolean; total: number } {
  const total = items.length;
  let truncated = total > maxItems;
  const bounded = items.slice(0, maxItems).map((item) => {
    if (typeof item !== "string") return item;
    const res = truncateText(item, maxItemChars);
    if (res.truncated) truncated = true;
    return res.text;
  });
  return { items: bounded, truncated, total };
}

function worldbookEntryMatchesQuery(entry: Record<string, unknown>, needleLower: string): boolean {
  const comment = String(entry.comment || "").toLowerCase();
  if (comment.includes(needleLower)) return true;
  const content = String(entry.content || "").toLowerCase();
  if (content.includes(needleLower)) return true;
  const keys = Array.isArray(entry.key) ? entry.key : [];
  if (keys.some((k) => String(k || "").toLowerCase().includes(needleLower))) return true;
  const secondary = Array.isArray(entry.keysecondary) ? entry.keysecondary : [];
  if (secondary.some((k) => String(k || "").toLowerCase().includes(needleLower))) return true;
  return false;
}

function parseSettingsFromEnvelope(envelope: Record<string, unknown>): Record<string, unknown> {
  const raw = envelope.settings;
  if (typeof raw === "string") return JSON.parse(raw) as Record<string, unknown>;
  if (isRecord(raw)) return raw;
  throw new StMcpError("settings endpoint returned no settings object");
}

function normalizeQuickReplySettings(current: unknown, legacy: unknown): Record<string, unknown> {
  if (isRecord(current)) {
    if (!isRecord(current.config)) current.config = { setList: [{ set: "Default", isVisible: true }] };
    return current;
  }
  const legacySettings = asRecord(legacy);
  return {
    isEnabled: Boolean(legacySettings.quickReplyEnabled),
    isCombined: false,
    isPopout: false,
    showPopoutButton: true,
    config: {
      setList: [{
        set: String(legacySettings.selectedPreset || legacySettings.name || "Default"),
        isVisible: true,
      }],
    },
    characterConfigs: {},
  };
}

function characterCoreFields(): string[] {
  return [
    "name",
    "description",
    "personality",
    "scenario",
    "first_mes",
    "mes_example",
    "system_prompt",
    "post_history_instructions",
    "alternate_greetings",
  ];
}

function worldbookEntryRecords(data: Record<string, unknown>): Array<[string, Record<string, unknown>]> {
  const entries = asRecord(data.entries);
  return Object.entries(entries)
    .filter((entry): entry is [string, Record<string, unknown>] => isRecord(entry[1]))
    .sort(([left], [right]) => Number(left) - Number(right));
}

function extensionConfigCandidates(name: string): string[] {
  const clean = name.trim();
  const last = clean.split("/").filter(Boolean).at(-1) || clean;
  const withoutPrefix = clean.replace(/^third-party\//, "");
  return [...new Set([withoutPrefix, last, clean].filter(Boolean))];
}

function stripHtmlForPreview(raw: string): string {
  return extractVisibleText(raw, { preserveNewlines: false }).visibleText;
}

function clipPreviewText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  let end = Math.max(0, maxChars - 1);
  if (end > 0) {
    const lastCode = text.charCodeAt(end - 1);
    if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
      end -= 1;
    }
  }
  return `${text.slice(0, end).trimEnd()}…`;
}

function buildCharacterListPreview(rawPrimary: unknown, rawFallback: unknown, maxChars: number): string {
  const primary = typeof rawPrimary === "string" && rawPrimary.trim().length > 0 ? rawPrimary : "";
  const fallback = typeof rawFallback === "string" && rawFallback.trim().length > 0 ? rawFallback : "";
  const source = primary || fallback;
  if (!source) return "";
  const cleaned = stripHtmlForPreview(source);
  if (cleaned) return clipPreviewText(cleaned, maxChars);
  if (primary && fallback && fallback !== primary) {
    const fallbackCleaned = stripHtmlForPreview(fallback);
    if (fallbackCleaned) return clipPreviewText(fallbackCleaned, maxChars);
  }
  return "";
}

async function exists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}
