/**
 * Guardrail #6: Deterministic code-layer redaction for logs, errors, and diagnostic strings.
 * Replaces API keys (sk-*, AIza*, gsk_*, pplx-*, xai-*, hf_*), JWTs (eyJ*),
 * Bearer/token/secret/password values, URL credentials, and any caller-supplied known secrets
 * with <REDACTED>.
 */
export function redactSecrets(input: string, extraSecrets?: readonly string[]): string {
  if (!input) return "";
  let text = String(input);
  // Explicitly scrub caller-supplied secrets (raw and URL-encoded) first so non-standard key formats never leak
  if (extraSecrets && extraSecrets.length > 0) {
    for (const raw of extraSecrets) {
      if (typeof raw !== "string") continue;
      const trimmed = raw.trim();
      if (trimmed.length < 4) continue;
      text = text.split(trimmed).join("<REDACTED>");
      const encoded = encodeURIComponent(trimmed);
      if (encoded !== trimmed) {
        text = text.split(encoded).join("<REDACTED>");
      }
    }
  }
  // URL embedded credentials: https://user:pass@host -> https://<REDACTED>@host
  text = text.replace(/(https?:\/\/)([^:@/\s]+:[^@/\s]+)@/gi, "$1<REDACTED>@");
  // OpenAI / Anthropic / OpenRouter / Google / Groq / Perplexity / xAI / HF keys and JWT tokens (eyJ*)
  text = text.replace(/\beyJ[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_.-]+)*/g, "<REDACTED>");
  text = text.replace(/\bsk-[A-Za-z0-9_-]{4,}/g, "<REDACTED>");
  text = text.replace(/\b(?:AIza[A-Za-z0-9_-]{10,}|gsk_[A-Za-z0-9_-]{10,}|pplx-[A-Za-z0-9_-]{10,}|xai-[A-Za-z0-9_-]{10,}|hf_[A-Za-z0-9_-]{10,})/g, "<REDACTED>");
  // Bearer <token>
  text = text.replace(/\b(Bearer)(\s+)[^\s"',;}\]]+/gi, "$1$2<REDACTED>");
  // Key-value secret patterns (api_key, authorization, token, password, secret, liveware_token, ?key=...)
  text = text.replace(
    /(\b(?:api[_-]?key|x-api-key|x-goog-api-key|access[_-]?token|refresh[_-]?token|auth[_-]?token|liveware[_-]?token|authorization|password|secret(?:[_-]?key)?)\b)(\s*[:=]\s*["']?)[^\s"',;}\]]+/gi,
    "$1$2<REDACTED>",
  );
  text = text.replace(/([?&]key=)[^&\s"']+/gi, "$1<REDACTED>");
  return text;
}

export function deepRedact<T>(value: T, extraSecrets?: readonly string[]): T {
  if (typeof value === "string") {
    return redactSecrets(value, extraSecrets) as unknown as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => deepRedact(item, extraSecrets)) as unknown as T;
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = deepRedact(v, extraSecrets);
    }
    return out as T;
  }
  return value;
}
