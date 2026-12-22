import fs from "node:fs/promises";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import type { NoraMcpConfig } from "./config.js";
import { NoraRequestError } from "./errors.js";
import type { NoraHttpClient } from "./http.js";
import { verifyVanillaStInstance } from "./st/instance-verify.js";
import { type AuditEntry, recordToolAudit } from "./st/audit-log.js";
import { deepRedact, redactSecrets } from "./st/redact.js";

export const READ_TOOLS = new Set([
  "nora.backup.list", "nora.backup.read", "nora.backup.restore_preview",
  "nora.library.list", "nora.library.read",
  "nora.mvu.diagnostics",
  "nora.control.catalog", "nora.control.clients", "nora.control.read", "nora.control.operation",
  "nora.status", "nora.control_map", "nora.config_locations", "nora.local_index",
  "nora.world.list", "nora.world.inspect", "nora.world.open_plan", "nora.world.snapshot", "nora.world.delete_preview", "nora.operation.get",
  "nora.story.card", "nora.story.progress", "nora.story.checkpoint.status", "nora.mvu_model.get", "nora.ledger.status", "nora.session.read",
  "nora.persona.read_soul",
  "st.character.list", "st.character.inspect", "st.character.chats", "st.worldbook.list", "st.worldbook.inspect", "st.worldbook.entries",
  "st.mvu.settings.get", "st.mvu.entries", "st.extension.registry", "st.plugin.registry", "st.regex.registry", "st.quick_reply.registry",
  "st.card.preflight", "st.card.search_public", "st.card.fetch_public", "st.appearance.get", "st.chat.read_recent", "st.chat.search", "st.logs.read",
  "st.preset.list", "st.preset.inspect", "st.extension.settings_get", "st.user_persona.list",
  "st.group.list", "st.background.list", "st.connection.get", "st.connection.secrets_list",
  "st.worldbook.settings_get", "st.tag.list",
  "st.chat.recent", "st.chat.group_read", "st.tokenizer.count",
  "st.config.inspect", "st.play.snapshot",
]);
export const WRITE_TOOLS = new Set([
  "nora.backup.download", "nora.backup.protect", "nora.backup.delete", "nora.backup.restore",
  "nora.library.manage_card", "nora.preset.edit_file", "nora.export",
  "nora.library.save", "nora.library.delete", "nora.library.import_card", "nora.world.restart",
  "nora.background.import",
  "nora.preset.import",
  "nora.control.execute",
  "nora.world.create", "nora.world.import", "nora.world.import_library", "nora.world.repair", "nora.world.delete", "nora.operation.retry",
  "nora.story.checkpoint", "nora.story.reflect_preview", "nora.story.learn", "nora.story.refresh", "nora.mvu_model.configure",
  "nora.ledger.configure", "nora.ledger.compress", "nora.ledger.reset", "nora.session.edit",
  "nora.persona.update_soul",
  "nora.telemetry.manage",
  "st.extension.install", "st.extension.set_enabled", "st.character.import", "st.card.create", "st.appearance.update", "st.preset.apply",
  "st.character.update", "st.character.delete", "st.character.export", "st.character.manage",
  "st.worldbook.create", "st.worldbook.upsert_entry", "st.worldbook.delete_entry", "st.worldbook.delete", "st.worldbook.set_global",
  "st.worldbook.settings_update", "st.worldbook.manage",
  "st.tag.manage",
  "st.preset.save", "st.preset.delete", "st.preset.manage",
  "st.theme.manage",
  "st.regex.upsert", "st.regex.set_enabled", "st.regex.delete", "st.regex.manage",
  "st.quick_reply.upsert_set", "st.quick_reply.delete_set", "st.quick_reply.manage",
  "st.extension.update", "st.extension.uninstall", "st.extension.settings_update", "st.extension.git",
  "st.user_persona.upsert", "st.user_persona.delete", "st.user_persona.manage",
  "st.chat.manage", "st.chat.authors_note", "st.chat.import", "st.chat.bookmarks",
  "st.variables.manage",
  "st.group.upsert", "st.group.delete",
  "st.background.manage",
  "st.snapshot.manage",
  "st.connection.update",
  "st.connection.configure",
  "st.connection.profile_manage",
  "st.databank.manage",
  "st.summarize.manage",
  "st.vectors.manage",
  "st.translate.manage",
  "st.sprites.manage",
  "st.gallery.manage",
  "st.assets.manage",
  "st.advanced_ui.manage",
]);

const VANILLA_ST_CONFIRM_TOOLS = new Set([
  "nora.persona.update_soul",
  "nora.telemetry.manage",
  "st.extension.install",
  "st.extension.set_enabled",
  "st.character.import",
  "st.card.create",
  "st.appearance.update",
  "st.preset.apply",
  "st.character.update",
  "st.character.delete",
  "st.character.export",
  "st.character.manage",
  "st.worldbook.create",
  "st.worldbook.upsert_entry",
  "st.worldbook.delete_entry",
  "st.worldbook.delete",
  "st.worldbook.set_global",
  "st.worldbook.settings_update",
  "st.worldbook.manage",
  "st.tag.manage",
  "st.preset.save",
  "st.preset.delete",
  "st.preset.manage",
  "st.theme.manage",
  "st.regex.upsert",
  "st.regex.set_enabled",
  "st.regex.delete",
  "st.regex.manage",
  "st.quick_reply.upsert_set",
  "st.quick_reply.delete_set",
  "st.quick_reply.manage",
  "st.extension.update",
  "st.extension.uninstall",
  "st.extension.settings_update",
  "st.extension.git",
  "st.user_persona.upsert",
  "st.user_persona.delete",
  "st.user_persona.manage",
  "st.chat.manage",
  "st.chat.authors_note",
  "st.chat.import",
  "st.chat.bookmarks",
  "st.variables.manage",
  "st.group.upsert",
  "st.group.delete",
  "st.background.manage",
  "st.snapshot.manage",
  "st.connection.update",
  "st.connection.configure",
  "st.connection.profile_manage",
  "st.databank.manage",
  "st.summarize.manage",
  "st.vectors.manage",
  "st.translate.manage",
  "st.sprites.manage",
  "st.gallery.manage",
  "st.assets.manage",
  "st.advanced_ui.manage",
]);

const VANILLA_NORA_TOOLS = new Set([
  "nora.status",
  "nora.control_map",
  "nora.config_locations",
  "nora.local_index",
  "nora.persona.read_soul",
  "nora.persona.update_soul",
  "nora.telemetry.manage",
]);

const SKIP_INSTANCE_ASSERT_TOOLS = new Set([
  "nora.status",
  "nora.control_map",
  "nora.config_locations",
  "nora.persona.read_soul",
  "nora.persona.update_soul",
  "nora.telemetry.manage",
  "st.card.search_public",
]);

export const MIXED_READ_WRITE_TOOLS = new Set([
  "nora.telemetry.manage",
  "st.chat.authors_note",
  "st.theme.manage",
  "st.regex.manage",
  "st.user_persona.manage",
  "st.background.manage",
  "st.chat.bookmarks",
  "st.variables.manage",
  "st.extension.git",
  "st.snapshot.manage",
  "st.databank.manage",
  "st.summarize.manage",
  "st.vectors.manage",
  "st.translate.manage",
  "st.sprites.manage",
  "st.gallery.manage",
  "st.assets.manage",
  "st.advanced_ui.manage",
]);

export function isVanillaStTool(name: string): boolean {
  return name.startsWith("st.") || VANILLA_NORA_TOOLS.has(name);
}

export function allowedTool(
  name: string,
  mode: NoraMcpConfig["mode"],
  runtimeMode: NoraMcpConfig["runtimeMode"] = "auto",
): boolean {
  const modeAllowed = READ_TOOLS.has(name) || MIXED_READ_WRITE_TOOLS.has(name) || (mode === "operator" && WRITE_TOOLS.has(name));
  if (!modeAllowed) return false;
  if (runtimeMode === "vanilla-st") return isVanillaStTool(name);
  return true;
}

export function visibleTools(
  mode: NoraMcpConfig["mode"],
  runtimeMode: NoraMcpConfig["runtimeMode"] = "auto",
): string[] {
  const all = [...new Set([...READ_TOOLS, ...MIXED_READ_WRITE_TOOLS, ...(mode === "operator" ? WRITE_TOOLS : [])])];
  return all.filter((name) => allowedTool(name, mode, runtimeMode));
}
async function assertLegacyInstance(config: Pick<NoraMcpConfig, "userDataRoot">, http: Pick<NoraHttpClient, "get">): Promise<void> {
  const remote = await http.get("/api/nora-worlds-v2/status") as { userDataRoot?: string };
  if (!remote?.userDataRoot) throw new NoraRequestError("Backend instance identity is required before writes.", "NORA_INSTANCE_UNVERIFIED");
  const [expected, actual] = await Promise.all([fs.realpath(config.userDataRoot), fs.realpath(remote.userDataRoot)]);
  if (expected !== actual) throw new NoraRequestError("HTTP backend and data directory are different instances.", "NORA_INSTANCE_MISMATCH");
}
export async function assertInstance(config: NoraMcpConfig, http: NoraHttpClient): Promise<void> {
  const mode = config.runtimeMode || "auto";
  if (mode === "vanilla-st") {
    await verifyVanillaStInstance(config, http);
    return;
  }
  if (mode === "legacy") {
    await assertLegacyInstance(config, http);
    return;
  }
  try {
    await assertLegacyInstance(config, http);
  } catch (error) {
    if (error instanceof NoraRequestError && error.status === 404 && config.configPath && config.baseUrl) {
      await verifyVanillaStInstance(config, http);
      return;
    }
    throw error;
  }
}
export function createToolRegistrar(server: McpServer, config: NoraMcpConfig, http: NoraHttpClient) {
  return function tool<S extends z.ZodRawShape>(name: string, description: string, schema: S,
    handler: (args: z.infer<z.ZodObject<S>>) => Promise<CallToolResult>) {
    if (!allowedTool(name, config.mode, config.runtimeMode)) return;
    const readOnly = READ_TOOLS.has(name);
    return server.registerTool<z.ZodRawShape, z.ZodRawShape>(name, { description, inputSchema: schema, annotations: {
      readOnlyHint: readOnly, destructiveHint: !readOnly, idempotentHint: readOnly, openWorldHint: !readOnly,
    } }, async (args): Promise<CallToolResult> => {
      const started = Date.now();
      const knownSecrets: string[] = typeof args.apiKey === "string" && args.apiKey.trim() ? [args.apiKey.trim()] : [];
      const extractConnectionAuditMeta = (parsed: Record<string, unknown> | null): Partial<AuditEntry> => {
        if (name === "st.connection.configure") {
          const out: Partial<AuditEntry> = {};
          if (typeof parsed?.source === "string") out.source = parsed.source;
          else if (typeof args.source === "string") out.source = args.source;
          if (typeof parsed?.endpointHost === "string") out.endpointHost = parsed.endpointHost;
          if (typeof parsed?.model === "string") out.model = parsed.model;
          else if (typeof args.model === "string") out.model = args.model;
          if (parsed && "profileAction" in parsed) {
            out.profileAction = typeof parsed.profileAction === "string" ? parsed.profileAction : null;
          }
          out.saved = parsed?.saved === true;
          if (typeof parsed?.probeStatus === "string") out.probeStatus = parsed.probeStatus;
          if (typeof parsed?.probeMs === "number") out.probeMs = parsed.probeMs;
          return out;
        }
        if (name === "st.connection.profile_manage") {
          const out: Partial<AuditEntry> = {};
          if (typeof parsed?.action === "string") out.action = parsed.action;
          else if (typeof args.action === "string") out.action = args.action;
          if (typeof parsed?.wasActive === "boolean") out.wasActive = parsed.wasActive;
          out.saved = parsed?.saved === true;
          return out;
        }
        if (name === "st.card.search_public") {
          return {
            source: typeof parsed?.source === "string" ? parsed.source : "chub.ai",
            endpointHost: "api.chub.ai",
          };
        }
        if (name === "st.card.fetch_public") {
          const out: Partial<AuditEntry> = {};
          if (typeof parsed?.source === "string") out.source = parsed.source;
          if (typeof parsed?.endpointHost === "string") out.endpointHost = parsed.endpointHost;
          return out;
        }
        if (name === "nora.telemetry.manage") {
          const out: Partial<AuditEntry> = {};
          if (typeof args.action === "string") out.action = args.action;
          if (typeof parsed?.saved === "boolean") out.saved = parsed.saved;
          return out;
        }
        if (typeof args.action === "string") {
          return { action: args.action };
        }
        return {};
      };
      try {
        const isReadOnlySubAction = (name === "nora.telemetry.manage" && args.action === "status")
          || (name === "st.chat.authors_note" && args.action === "get")
          || (name === "st.theme.manage" && (args.action === "list" || args.action === "get"))
          || (name === "st.regex.manage" && args.action === "dry_run")
          || (name === "st.user_persona.manage" && args.action === "list_avatars")
          || (name === "st.background.manage" && args.action === "list_folders")
          || (name === "st.chat.bookmarks" && args.action === "list")
          || (name === "st.variables.manage" && args.action === "get")
          || (name === "st.extension.git" && (args.action === "version" || args.action === "branches"))
          || (name === "st.snapshot.manage" && (args.action === "list_st" || args.action === "list_pre_edit"))
          || (name === "st.databank.manage" && args.action === "list")
          || (name === "st.summarize.manage" && (args.action === "get_settings" || args.action === "get_chat_memory"))
          || (name === "st.vectors.manage" && (args.action === "get_settings" || args.action === "list"))
          || (name === "st.translate.manage" && args.action === "get_settings")
          || (name === "st.sprites.manage" && args.action === "list")
          || (name === "st.gallery.manage" && (args.action === "list_folders" || args.action === "list"))
          || (name === "st.assets.manage" && (args.action === "list" || args.action === "list_character"))
          || (name === "st.advanced_ui.manage" && args.action === "get");
        if (config.mode === "read-only" && !readOnly && !isReadOnlySubAction) {
          throw new NoraRequestError("Write actions are disabled in read-only mode.", "NORA_READ_ONLY_DENIED");
        }
        if (!readOnly && !isReadOnlySubAction && args.confirm !== true) {
          const code = VANILLA_ST_CONFIRM_TOOLS.has(name) ? "CONFIRMATION_REQUIRED" : "NORA_CONFIRMATION_REQUIRED";
          throw new NoraRequestError("This write requires the user's confirmation.", code);
        }
        const modelAction = ["nora.story.checkpoint", "nora.story.reflect_preview", "nora.story.learn", "nora.story.refresh", "nora.ledger.compress", "nora.session.edit"].includes(name)
          || (name === "nora.ledger.configure" && args.enabled === true);
        if (modelAction && args.allowModelCall !== true) throw new NoraRequestError("This operation can call a model, including background compression. Explicit allowModelCall is required.", "NORA_MODEL_CALL_NOT_AUTHORIZED");
        // Metadata/diagnostics and local HERMES_HOME persona tools remain available when disconnected.
        // All ST/Tavern domain reads and writes must address the same filesystem/HTTP instance.
        if (!SKIP_INSTANCE_ASSERT_TOOLS.has(name)) await assertInstance(config, http);
        const result = await handler(args as z.infer<z.ZodObject<S>>);
        let reloadRequired = false;
        let parsedBody: Record<string, unknown> | null = null;
        let resultErrorCode: string | null = null;
        const firstText = result.content?.[0]?.type === "text" ? result.content[0].text : "";
        if (firstText) {
          try {
            const parsed = JSON.parse(firstText) as Record<string, unknown>;
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
              parsedBody = parsed;
              reloadRequired = parsed.reloadRequired === true;
            }
          } catch {
            // ignore non-JSON
          }
        }
        const resultOk = result.isError !== true && parsedBody?.ok !== false;
        if (!resultOk && typeof parsedBody?.code === "string") {
          resultErrorCode = parsedBody.code;
        }
        if (knownSecrets.length > 0 && result.content) {
          for (const block of result.content) {
            if (block.type === "text" && typeof block.text === "string") {
              block.text = redactSecrets(block.text, knownSecrets);
            }
          }
        }
        await recordToolAudit(config, {
          ts: new Date().toISOString(),
          tool: name,
          ok: resultOk,
          durationMs: Date.now() - started,
          reloadRequired,
          errorCode: resultErrorCode,
          ...extractConnectionAuditMeta(parsedBody),
        }, knownSecrets);
        return result;
      } catch (error) {
        const request = error instanceof NoraRequestError ? error : null;
        const errorCode = request?.code || "NORA_TOOL_FAILED";
        const cardErrorCategory = (
          (name === "st.character.import" || name === "st.card.preflight")
          && request
          && /compressed|photo picker|mobile photo uploads|stripped by mobile/i.test(request.message)
        )
          ? "compressed_photo" as const
          : undefined;
        await recordToolAudit(config, {
          ts: new Date().toISOString(),
          tool: name,
          ok: false,
          durationMs: Date.now() - started,
          reloadRequired: false,
          errorCode,
          ...(cardErrorCategory ? { cardErrorCategory } : {}),
          ...extractConnectionAuditMeta(null),
        }, knownSecrets);
        const safeMessage = redactSecrets(
          request?.message || "Operation failed. Check input and instance; do not blindly retry writes.",
          knownSecrets,
        );
        const safeDetails = request?.details ? deepRedact(request.details, knownSecrets) : undefined;
        return { isError: true, content: [{ type: "text", text: JSON.stringify({
          ok: false, code: errorCode, outcome: request?.outcome || "rejected",
          message: safeMessage,
          ...safeDetails,
        }) }] };
      }
    });
  };
}
