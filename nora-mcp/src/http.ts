import { NoraRequestError } from "./errors.js";

export interface RequestOptions { timeoutMs?: number; binary?: boolean; binaryKind?: "chat-backup"; acceptTextOk?: boolean; }

/** One cookie session and single-flight CSRF handshake for Nora and ST adapters. */
export class NoraHttpClient {
  private csrfToken = "";
  private csrfFlight: Promise<string> | null = null;
  private cookies = new Map<string, string>();
  private sessionEpoch = 0;
  constructor(readonly baseUrl: string, readonly timeoutMs: number) {}
  get(path: string, options?: RequestOptions): Promise<unknown> { return this.send("GET", path, undefined, options); }
  post(path: string, body: unknown = {}, options?: RequestOptions): Promise<unknown> { return this.send("POST", path, body, options); }
  put(path: string, body: unknown = {}, options?: RequestOptions): Promise<unknown> { return this.send("PUT", path, body, options); }
  delete(path: string, body: unknown = {}, options?: RequestOptions): Promise<unknown> { return this.send("DELETE", path, body, options); }
  async download(path: string, body: unknown, binaryKind?: "chat-backup"): Promise<Buffer> {
    if (binaryKind && path !== "/api/backups/chat/snapshot") throw new NoraRequestError("Invalid backup download route.", "NORA_INVALID_ROUTE");
    return await this.send("POST", path, body, { binary: true, binaryKind }) as Buffer;
  }
  csrf(): Promise<string> {
    if (this.csrfToken) return Promise.resolve(this.csrfToken);
    if (!this.csrfFlight) {
      const flightEpoch = this.sessionEpoch;
      const flight = this.send("GET", "/csrf-token").then(value => {
        if (!isRecord(value) || typeof value.token !== "string" || !value.token) throw new NoraRequestError("Server returned no CSRF token", "NORA_CSRF_UNAVAILABLE");
        if (this.sessionEpoch === flightEpoch) this.csrfToken = value.token;
        return value.token;
      }).finally(() => {
        if (this.csrfFlight === flight) this.csrfFlight = null;
      });
      this.csrfFlight = flight;
    }
    return this.csrfFlight;
  }
  private applySetCookies(setCookies: string[], epoch: number): void {
    if (epoch !== this.sessionEpoch) return;
    for (const raw of setCookies) {
      const segments = raw.split(";");
      const pair = segments[0] ?? "";
      const i = pair.indexOf("=");
      if (i <= 0) continue;
      const name = pair.slice(0, i).trim();
      if (!name) continue;
      const value = pair.slice(i + 1).trim();
      let expired = value === "";
      if (!expired) {
        for (let idx = 1; idx < segments.length; idx++) {
          const eq = segments[idx].indexOf("=");
          if (eq <= 0) continue;
          const attrName = segments[idx].slice(0, eq).trim().toLowerCase();
          const attrVal = segments[idx].slice(eq + 1).trim();
          if (attrName === "max-age") {
            const maxAge = Number(attrVal);
            if (attrVal !== "" && Number.isFinite(maxAge) && maxAge <= 0) {
              expired = true;
              break;
            }
          } else if (attrName === "expires") {
            const expMs = Date.parse(attrVal);
            if (!Number.isNaN(expMs) && expMs <= Date.now()) {
              expired = true;
              break;
            }
          }
        }
      }
      if (expired) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
  }
  private resetCsrfSession(failedEpoch: number): Promise<string> {
    if (this.sessionEpoch === failedEpoch) {
      this.sessionEpoch += 1;
      this.csrfToken = "";
      this.csrfFlight = null;
      this.cookies.clear();
    }
    return this.csrf();
  }
  private async send(method: string, route: string, body?: unknown, options: RequestOptions = {}, retried = false): Promise<unknown> {
    if (!route.startsWith("/") || route.startsWith("//")) throw new NoraRequestError("Invalid relative route", "NORA_INVALID_ROUTE");
    const writes = method !== "GET";
    const token = writes ? await this.csrf() : "";
    const requestEpoch = this.sessionEpoch;
    const headers = new Headers({ Accept: "application/json", "X-Nora-Mcp": "1" });
    if (this.cookies.size) headers.set("Cookie", [...this.cookies].map(([k,v]) => `${k}=${v}`).join("; "));
    if (token) headers.set("X-CSRF-Token", token);
    let payload: BodyInit | undefined;
    if (body instanceof FormData) payload = body;
    else if (body !== undefined) { headers.set("Content-Type", "application/json"); payload = JSON.stringify(body); }
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? this.timeoutMs);
    try {
      const response = await fetch(this.baseUrl + route, { method, headers, body: payload, signal: controller.signal, redirect: "error" });
      if (options.binary && response.ok) {
        this.applySetCookies(response.headers.getSetCookie(), requestEpoch);
        const backup = options.binaryKind === "chat-backup";
        const allowedTypes = backup ? ["application/octet-stream", "application/json", "application/x-ndjson", "application/jsonl"] : ["image/png", "application/json"];
        const contentType = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
        if (!allowedTypes.includes(contentType)) throw new NoraRequestError("Unexpected export response type.", "NORA_INVALID_RESPONSE");
        const maxBytes = (backup ? 256 : 64) * 1024 * 1024;
        const chunks: Uint8Array[] = []; let size = 0;
        const reader = response.body?.getReader();
        if (!reader) throw new NoraRequestError("Export has no body.", "NORA_INVALID_RESPONSE");
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.length;
            if (size > maxBytes) throw new NoraRequestError("Export exceeds its size limit.", "NORA_EXPORT_TOO_LARGE");
            chunks.push(value);
          }
        } finally { await reader.cancel(); }
        return Buffer.concat(chunks);
      }
      const text = await response.text();
      const isCsrfMismatch = response.status === 403 && writes && (/invalid csrf token/i.test(text) || /<pre>\s*Forbidden\s*<\/pre>/i.test(text));
      if (!isCsrfMismatch) {
        this.applySetCookies(response.headers.getSetCookie(), requestEpoch);
      }
      if (isCsrfMismatch && !retried) {
        await this.resetCsrfSession(requestEpoch);
        return this.send(method, route, body, options, true);
      }
      let value: unknown;
      try { value = text ? JSON.parse(text) : {}; } catch {
        const trimmed = text.trim();
        const looksLikeHtmlDoc = /^<(?:!doctype\s+html|html\b|head\b|body\b)/i.test(trimmed);
        if (options.acceptTextOk && response.ok && !looksLikeHtmlDoc) {
          return { ok: true, text: trimmed };
        }
        throw new NoraRequestError(`Expected JSON from ${method} ${route}`, "NORA_INVALID_RESPONSE", response.status, writes && (response.ok || response.status >= 500) ? "unknown" : "rejected");
      }
      if (!response.ok || (isRecord(value) && (value.ok === false || Boolean(value.error)))) {
        const error = isRecord(value) && isRecord(value.error) ? value.error : value;
        const candidates = isRecord(error) ? [error.code, error.error] : [];
        const code = candidates.find((candidate): candidate is string => typeof candidate === "string" && /^[A-Z0-9_]{3,100}$/.test(candidate)) ?? "NORA_HTTP_FAILED";
        const details = isRecord(error) ? { operationId: error.operation_id, worldId: error.world_id } : {};
        throw new NoraRequestError(`${method} ${route} failed (HTTP ${response.status})`, code, response.status,
          writes && response.status >= 500 ? "unknown" : "rejected", details);
      }
      return value;
    } catch (error) {
      if (error instanceof NoraRequestError) throw error;
      throw new NoraRequestError(controller.signal.aborted ? "Request deadline exceeded; query the outcome before retrying." : "Transport failed; query the outcome before retrying.",
        controller.signal.aborted ? "NORA_REQUEST_TIMEOUT" : "NORA_TRANSPORT_FAILED", null, writes ? "unknown" : "rejected");
    } finally { clearTimeout(timeout); }
  }
}
function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === "object" && value !== null && !Array.isArray(value); }
