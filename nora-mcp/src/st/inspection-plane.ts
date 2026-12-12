import fs from "node:fs/promises";
import path from "node:path";
import YAML from "yaml";

import type { NoraMcpConfig } from "../config.js";
import { StMcpError } from "./errors.js";
import { StHttpClient } from "./http.js";
import { boundJsonValue, measureJsonChars, truncateText } from "./st-helpers.js";

export class StInspectionPlane {
  constructor(
    private readonly config: Pick<NoraMcpConfig, "baseUrl" | "configPath" | "mcpRoot" | "projectRoot" | "stRoot">
      & Partial<Pick<NoraMcpConfig, "runtimeMode">>,
    private readonly http: StHttpClient,
  ) {}

  private isVanillaSt(): boolean {
    return this.config.runtimeMode === "vanilla-st";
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
    options: { full?: boolean; fields?: string[]; maxFieldChars?: number } = {},
  ): Promise<unknown> {
    const card = await this.http.post("/api/characters/get", { avatar_url: avatar });
    if (!isRecord(card)) throw new StMcpError(`character not found: ${avatar}`);

    const totalChars = measureJsonChars(card);
    const expandedFields = new Set((options.fields || []).map((f) => f.trim()).filter(Boolean));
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
      for (const field of LONG_CHAR_FIELDS) {
        if (expandedFields.has(field)) continue;
        const val = boundedCard[field];
        if (typeof val === "string" && val.length > maxFieldChars) {
          boundedCard[field] = truncateText(val, maxFieldChars).text;
          markTruncated(field);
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
          const val = nextData[field];
          if (typeof val === "string" && val.length > maxFieldChars) {
            nextData[field] = truncateText(val, maxFieldChars).text;
            markTruncated(field);
          }
        }
        if (Array.isArray(nextData.alternate_greetings) && !expandedFields.has("alternate_greetings")) {
          const altRes = boundAlternateGreetings(nextData.alternate_greetings, Math.min(400, maxFieldChars));
          alternateGreetingsTotal = altRes.total;
          if (altRes.truncated) {
            nextData.alternate_greetings = altRes.items;
            markTruncated("alternate_greetings");
          }
        }
        if (isRecord(nextData.character_book) && !expandedFields.has("character_book") && measureJsonChars(nextData.character_book) > 4000) {
          nextData.character_book = boundJsonValue(nextData.character_book, {
            maxTotalChars: 3000,
            maxStringChars: 240,
            maxArrayItems: 20,
          }).value;
          markTruncated("character_book");
        }
        if (isRecord(nextData.extensions)) {
          const nextExts: Record<string, unknown> = { ...nextData.extensions };
          if (Array.isArray(nextExts.regex_scripts) && !expandedFields.has("regex_scripts") && measureJsonChars(nextExts.regex_scripts) > 3000) {
            nextExts.regex_scripts = boundJsonValue(nextExts.regex_scripts, {
              maxTotalChars: 2400,
              maxStringChars: 240,
              maxArrayItems: 20,
            }).value;
            markTruncated("regex_scripts");
          }
          nextData.extensions = nextExts;
        }
        boundedCard.data = nextData;
      }
    }

    const meta = this.isVanillaSt()
      ? {
        configurationAvailable: true,
        mutationTool: "st.character.update",
        mutationTools: ["st.character.update", "st.character.delete", "st.character.export"],
        requiresLiveClient: false,
        reason: "Edit character cards directly via st.character.update, export via st.character.export, or delete via st.character.delete (requires confirm: true).",
      }
      : {
        configurationAvailable: false,
        reason: "Library source cards are read-only; edit the active World runtime card through nora.control.execute with cards.fields.",
      };

    return {
      schema: "st-character-core/v1",
      avatar,
      card: boundedCard,
      coreFields: characterCoreFields(),
      truncated,
      totalChars,
      ...(truncatedFields.length > 0 ? { truncatedFields } : {}),
      ...(alternateGreetingsTotal !== undefined ? { alternateGreetingsTotal } : {}),
      ...meta,
    };
  }

  async listCharacters(): Promise<unknown> {
    const characters = await this.http.post("/api/characters/all", {});
    if (!Array.isArray(characters)) throw new StMcpError("characters endpoint returned non-array response");
    const summaries = characters.filter(isRecord).map((char) => {
      const data = isRecord(char.data) ? char.data : {};
      const exts = isRecord(data.extensions) ? data.extensions : {};
      const tags = Array.isArray(char.tags)
        ? char.tags.filter((t): t is string => typeof t === "string")
        : (Array.isArray(data.tags) ? data.tags.filter((t): t is string => typeof t === "string") : []);
      return {
        avatar: typeof char.avatar === "string" ? char.avatar : "",
        name: typeof char.name === "string" ? char.name : (typeof data.name === "string" ? data.name : ""),
        creator: typeof data.creator === "string" ? data.creator : (typeof char.creator === "string" ? char.creator : ""),
        characterVersion: typeof data.character_version === "string" ? data.character_version : "",
        tags,
        worldbook: typeof exts.world === "string" ? exts.world : "",
        fav: Boolean(char.fav || exts.fav),
        chatSize: typeof char.chat_size === "number" ? char.chat_size : 0,
        dateLastChat: char.date_last_chat ?? null,
        dateAdded: char.date_added ?? null,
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
    let chats: unknown;
    try {
      chats = await this.http.post("/api/characters/chats", {
        avatar_url: request.avatar,
        metadata: Boolean(request.metadata),
        simple: request.simple !== false,
      });
    } catch (error) {
      const err = error as { code?: string; status?: number | null };
      if (err?.code === "NORA_HTTP_FAILED" && err?.status === 200) {
        // Real ST returns HTTP 200 { error: true } when a valid character has no chats directory yet.
        const existing = await this.http.post("/api/characters/get", { avatar_url: request.avatar }).catch(() => null);
        if (isRecord(existing)) {
          return {
            schema: "st-character-chats/v1",
            avatar: request.avatar,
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
        avatar: request.avatar,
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
      avatar: request.avatar,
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
    const data = await this.readWorldbook(book);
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
    const maxChars = Math.max(1000, Math.min(64000, Math.floor(options.maxChars ?? 16000)));

    let truncated = !wantFullContent && matched.length > maxEntries;
    const entries: Array<Record<string, unknown>> = [];
    let usedChars = 2;

    const slice = wantFullContent ? matched : matched.slice(0, maxEntries);
    for (const [uid, entry] of slice) {
      const rawContent = String(entry.content ?? "");
      const contentRes = wantFullContent
        ? { text: rawContent, truncated: false, totalChars: rawContent.length }
        : truncateText(rawContent, maxContentChars);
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
      if (!wantFullContent && entries.length > 0 && usedChars + recordChars > maxChars) {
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

    return {
      schema: "st-worldbook-entries/v1",
      book,
      count: allEntries.length,
      matchedCount: matched.length,
      returnedCount: entries.length,
      truncated,
      totalChars,
      entries,
      ...meta,
    };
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
        ],
        mutationActions: [
          "st.worldbook.create",
          "st.worldbook.upsert_entry",
          "st.worldbook.delete_entry",
          "st.worldbook.delete",
          "st.worldbook.set_global",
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
    options: { uid?: number; query?: string; full?: boolean; maxEntries?: number; maxContentChars?: number; maxChars?: number } = {},
  ): Promise<unknown> {
    const data = await this.readWorldbook(book);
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
    const maxChars = Math.max(1000, Math.min(64000, Math.floor(options.maxChars ?? 16000)));

    let truncated = false;
    let boundedData: Record<string, unknown> = data;
    let returnedEntryCount = allEntries.length;

    if (options.full !== true) {
      const boundedEntries: Record<string, Record<string, unknown>> = {};
      if (!wantFullContent && matched.length > maxEntries) truncated = true;
      const slice = wantFullContent ? matched : matched.slice(0, maxEntries);
      let usedChars = 2;

      for (const [uid, entry] of slice) {
        const rawContent = String(entry.content ?? "");
        const contentRes = wantFullContent
          ? { text: rawContent, truncated: false, totalChars: rawContent.length }
          : truncateText(rawContent, maxContentChars);
        if (contentRes.truncated) truncated = true;
        const nextEntry: Record<string, unknown> = {
          ...entry,
          content: contentRes.text,
          ...(contentRes.truncated ? { contentLength: contentRes.totalChars, contentTruncated: true } : {}),
        };
        const entryChars = measureJsonChars(nextEntry) + uid.length + 4;
        if (!wantFullContent && Object.keys(boundedEntries).length > 0 && usedChars + entryChars > maxChars) {
          truncated = true;
          break;
        }
        boundedEntries[uid] = nextEntry;
        usedChars += entryChars;
      }

      boundedData = {
        ...data,
        entries: boundedEntries,
      };
      returnedEntryCount = Object.keys(boundedEntries).length;
    }

    const meta = this.isVanillaSt()
      ? {
        mutationTool: "st.worldbook.upsert_entry",
        mutationTools: ["st.worldbook.upsert_entry", "st.worldbook.delete_entry", "st.worldbook.delete", "st.worldbook.set_global"],
        mutationActions: ["st.worldbook.upsert_entry", "st.worldbook.delete_entry", "st.worldbook.delete", "st.worldbook.set_global"],
        mutationScope: "vanilla-st-worldbooks",
        requiresLiveClient: false,
      }
      : {
        mutationTool: "nora.control.execute",
        mutationActions: ["worldbook.update-entry", "worldbook.delete-entry"],
        mutationScope: "active-world-owned-entries",
      };

    return {
      schema: "st-worldbook/v1",
      book,
      data: boundedData,
      entryCount: allEntries.length,
      returnedEntryCount,
      truncated,
      totalChars,
      ...meta,
    };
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
      const candidates = extensionConfigCandidates(name);
      const configKey = candidates.find((candidate) => Object.prototype.hasOwnProperty.call(extensionSettings, candidate)) || null;
      return {
        ...item,
        enabled: !disabled.has(name),
        configKey,
        configCandidates: candidates,
        hasConfig: Boolean(configKey),
        configKeys: configKey && isRecord(extensionSettings[configKey]) ? Object.keys(extensionSettings[configKey] as Record<string, unknown>) : [],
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
        ],
        controlActions: [
          "st.extension.install",
          "st.extension.set_enabled",
          "st.extension.update",
          "st.extension.uninstall",
          "st.extension.settings_get",
          "st.extension.settings_update",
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
    id?: string;
    scriptName?: string;
    full?: boolean;
    maxFieldChars?: number;
    maxScripts?: number;
    maxChars?: number;
  } = {}): Promise<unknown> {
    const settings: Record<string, unknown> = await this.settings();
    const extensionSettings = asRecord(settings.extension_settings);
    const allScripts = Array.isArray(extensionSettings.regex) ? extensionSettings.regex.filter(isRecord) : [];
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
        controlTools: ["st.regex.upsert", "st.regex.set_enabled", "st.regex.delete"],
        controlActions: ["st.regex.upsert", "st.regex.set_enabled", "st.regex.delete"],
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
      scope: "global",
      settingsPath: "extension_settings.regex",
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
        mutationTools: ["st.quick_reply.upsert_set", "st.quick_reply.delete_set"],
        requiresLiveClient: false,
        reason: "Manage Quick Reply V2 sets directly via st.quick_reply.upsert_set and st.quick_reply.delete_set (requires confirm: true).",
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

async function exists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}
