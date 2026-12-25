/**
 * Removes tokens, cookies, Authorization headers, passwords, and emails
 * before anything is printed to logs or written to reports/JSON files.
 */
export function redactSecrets(text: string): string {
  return text
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [REDACTED]")
    .replace(/twiggy_session=[^;\s"'}\]]+/gi, "twiggy_session=[REDACTED]")
    .replace(/"cookie"\s*:\s*"[^"]*"/gi, '"cookie":"[REDACTED]"')
    .replace(/"authorization"\s*:\s*"[^"]*"/gi, '"authorization":"[REDACTED]"')
    .replace(
      /Authorization:\s*(?:Bearer\s+)?(?:\[REDACTED\]|[A-Za-z0-9._~+/=-]+)/gi,
      "Authorization: [REDACTED]",
    )
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[REDACTED_EMAIL]")
    .replace(/"token"\s*:\s*"[^"]*"/gi, '"token":"[REDACTED]"')
    .replace(/"password"\s*:\s*"[^"]*"/gi, '"password":"[REDACTED]"');
}

export function redactUnknown<T>(value: T): T {
  if (typeof value === "string") {
    return redactSecrets(value) as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactUnknown(item)) as T;
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const lower = k.toLowerCase();
      if (
        lower === "token" ||
        lower === "password" ||
        lower === "cookie" ||
        lower === "authorization" ||
        lower === "email"
      ) {
        out[k] = "[REDACTED]";
      } else {
        out[k] = redactUnknown(v);
      }
    }
    return out as T;
  }
  return value;
}
