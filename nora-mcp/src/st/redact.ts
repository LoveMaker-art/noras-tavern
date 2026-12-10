/**
 * Guardrail #6: Deterministic code-layer redaction for logs, errors, and diagnostic strings.
 * Replaces API keys (sk-*), JWTs (eyJ*), Bearer/token/secret/password values, and URL credentials
 * with <REDACTED>.
 */
export function redactSecrets(input: string): string {
  if (!input) return "";
  let text = String(input);
  // URL embedded credentials: https://user:pass@host -> https://<REDACTED>@host
  text = text.replace(/(https?:\/\/)([^:@/\s]+:[^@/\s]+)@/gi, "$1<REDACTED>@");
  // OpenAI / Anthropic / OpenRouter / generic sk-* keys and JWT tokens (eyJ*)
  text = text.replace(/\beyJ[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_.-]+)*/g, "<REDACTED>");
  text = text.replace(/\bsk-[A-Za-z0-9_-]{4,}/g, "<REDACTED>");
  // Bearer <token>
  text = text.replace(/\b(Bearer)(\s+)[^\s"',;}\]]+/gi, "$1$2<REDACTED>");
  // Key-value secret patterns (api_key, authorization, token, password, secret, liveware_token)
  text = text.replace(
    /(\b(?:api[_-]?key|x-api-key|access[_-]?token|refresh[_-]?token|auth[_-]?token|liveware[_-]?token|authorization|password|secret(?:[_-]?key)?)\b)(\s*[:=]\s*["']?)[^\s"',;}\]]+/gi,
    "$1$2<REDACTED>",
  );
  return text;
}
