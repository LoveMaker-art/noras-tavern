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
  "nora.status",
  "st.play.snapshot",
  "st.logs.read",
  "st.config.inspect",
  "st.tokenizer.count",
  "st.character.list",
  "st.character.inspect",
  "st.card.preflight",
  "st.card.public",
  "st.worldbook.list",
  "st.worldbook.inspect",
  "st.preset.list",
  "st.preset.inspect",
  "st.connection.get",
  "st.chat.read_recent",
  "st.chat.search",
  "st.ledger.read",
  "st.appearance.get",
  "st.extension.registry",
  "st.regex.registry",
]);

export const MIXED_READ_WRITE_TOOLS = new Set([
  "nora.persona.soul",
  "nora.telemetry.manage",
  "st.character.manage",
  "st.worldbook.settings",
  "st.chat.authors_note",
  "st.chat.manage",
  "st.ledger.manage",
  "st.group.manage",
  "st.theme.manage",
  "st.background.manage",
  "st.extension.manage",
  "st.regex.manage",
  "st.quick_reply.manage",
  "st.variables.manage",
  "st.user_persona.manage",
  "st.tag.manage",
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

export const WRITE_TOOLS = new Set([
  ...MIXED_READ_WRITE_TOOLS,
  "st.character.import",
  "st.character.update",
  "st.card.create",
  "st.worldbook.manage",
  "st.worldbook.entry",
  "st.preset.save",
  "st.preset.manage",
  "st.connection.configure",
  "st.connection.profile_manage",
  "st.appearance.update",
]);

const SKIP_INSTANCE_ASSERT_TOOLS = new Set([
  "nora.status",
  "nora.persona.soul",
  "nora.telemetry.manage",
]);

export function allowedTool(
  name: string,
  mode: NoraMcpConfig["mode"],
): boolean {
  return READ_TOOLS.has(name)
    || MIXED_READ_WRITE_TOOLS.has(name)
    || (mode === "operator" && WRITE_TOOLS.has(name));
}

export function visibleTools(mode: NoraMcpConfig["mode"]): string[] {
  const all = [...new Set([...READ_TOOLS, ...MIXED_READ_WRITE_TOOLS, ...(mode === "operator" ? WRITE_TOOLS : [])])];
  return all.filter((name) => allowedTool(name, mode));
}

export async function assertInstance(config: NoraMcpConfig, http: NoraHttpClient): Promise<void> {
  await verifyVanillaStInstance(config, http);
}

function isReadOnlySubAction(name: string, args: Record<string, unknown>): boolean {
  const action = args.action;
  return (name === "nora.persona.soul" && action === "read")
    || (name === "nora.telemetry.manage" && action === "status")
    || (name === "st.character.manage" && action === "chats")
    || (name === "st.worldbook.settings" && (action === "get" || action === "mvu_settings" || action === "mvu_entries"))
    || (name === "st.chat.authors_note" && action === "get")
    || (name === "st.chat.manage" && (action === "recent" || action === "bookmarks_list"))
    || (name === "st.ledger.manage" && action === "status")
    || (name === "st.group.manage" && action === "list")
    || (name === "st.theme.manage" && (action === "list" || action === "get"))
    || (name === "st.background.manage" && (action === "list" || action === "list_folders"))
    || (name === "st.extension.manage" && (action === "settings_get" || action === "git_version" || action === "git_branches"))
    || (name === "st.regex.manage" && action === "dry_run")
    || (name === "st.quick_reply.manage" && action === "list")
    || (name === "st.variables.manage" && action === "get")
    || (name === "st.user_persona.manage" && (action === "list" || action === "list_avatars"))
    || (name === "st.tag.manage" && action === "list")
    || (name === "st.snapshot.manage" && (action === "list_st" || action === "list_pre_edit"))
    || (name === "st.databank.manage" && action === "list")
    || (name === "st.summarize.manage" && (action === "get_settings" || action === "get_chat_memory"))
    || (name === "st.vectors.manage" && (action === "get_settings" || action === "list"))
    || (name === "st.translate.manage" && action === "get_settings")
    || (name === "st.sprites.manage" && action === "list")
    || (name === "st.gallery.manage" && (action === "list_folders" || action === "list"))
    || (name === "st.assets.manage" && (action === "list" || action === "list_character"))
    || (name === "st.advanced_ui.manage" && action === "get");
}

export function createToolRegistrar(server: McpServer, config: NoraMcpConfig, http: NoraHttpClient) {
  return function tool<S extends z.ZodRawShape>(
    name: string,
    description: string,
    schema: S,
    handler: (args: z.infer<z.ZodObject<S>>) => Promise<CallToolResult>,
  ) {
    if (!allowedTool(name, config.mode)) return;
    const readOnly = READ_TOOLS.has(name);
    return server.registerTool<z.ZodRawShape, z.ZodRawShape>(name, {
      description,
      inputSchema: schema,
      annotations: {
        readOnlyHint: readOnly,
        destructiveHint: !readOnly,
        idempotentHint: readOnly,
        openWorldHint: !readOnly,
      },
    }, async (args): Promise<CallToolResult> => {
      const started = Date.now();
      const knownSecrets: string[] = typeof args.apiKey === "string" && args.apiKey.trim() ? [args.apiKey.trim()] : [];
      const extractAuditMeta = (parsed: Record<string, unknown> | null): Partial<AuditEntry> => {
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
        if (name === "st.card.public") {
          const action = typeof args.action === "string" ? args.action : undefined;
          if (action === "search") {
            return {
              action: "search",
              source: typeof parsed?.source === "string" ? parsed.source : "chub.ai",
              endpointHost: typeof parsed?.endpointHost === "string" ? parsed.endpointHost : "api.chub.ai",
            };
          }
          const out: Partial<AuditEntry> = { ...(action ? { action } : {}) };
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
        if (name === "st.config.inspect") {
          if (typeof args.query === "string" && args.query.trim()) {
            return { action: "state_search" };
          }
          return {};
        }
        if (typeof args.action === "string") {
          return { action: args.action };
        }
        return {};
      };

      try {
        const readOnlySub = isReadOnlySubAction(name, args);
        if (config.mode === "read-only" && !readOnly && !readOnlySub) {
          throw new NoraRequestError("Write actions are disabled in read-only mode.", "NORA_READ_ONLY_DENIED");
        }
        const skipInstanceCheck = SKIP_INSTANCE_ASSERT_TOOLS.has(name)
          || (name === "st.card.public" && args.action === "search");
        if (!skipInstanceCheck) {
          await assertInstance(config, http);
        }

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
          ...extractAuditMeta(parsedBody),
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
          ...extractAuditMeta(null),
        }, knownSecrets);
        const safeMessage = redactSecrets(
          request?.message || "Operation failed. Check input and instance; do not blindly retry writes.",
          knownSecrets,
        );
        const safeDetails = request?.details ? deepRedact(request.details, knownSecrets) : undefined;
        return {
          isError: true,
          content: [{
            type: "text",
            text: JSON.stringify({
              ok: false,
              code: errorCode,
              outcome: request?.outcome || "rejected",
              message: safeMessage,
              ...safeDetails,
            }),
          }],
        };
      }
    });
  };
}
