/**
 * Sanitize Meta / provision error strings before persistence or logging.
 * Never retain tokens, secrets, or raw Authorization material.
 */

const SECRETISH =
  /(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}|(access[_-]?token\s*[:=]\s*)[^\s&,"']+|(\bEAA[A-Za-z0-9]{8,}\b)|(Authorization:\s*)\S+/gi;

export function sanitizeWhatsAppTemplateErrorMessage(
  message: string | null | undefined,
  maxLen = 500,
): string | null {
  const raw = String(message ?? "").trim();
  if (!raw) return null;
  const cleaned = raw
    .replace(SECRETISH, (_m, p1?: string, p2?: string, _p3?: string, p4?: string) => {
      if (p1) return `${p1}[REDACTED]`;
      if (p2) return `${p2}[REDACTED]`;
      if (p4) return `${p4}[REDACTED]`;
      return "[REDACTED_TOKEN]";
    })
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return null;
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen - 1)}…` : cleaned;
}

export function sanitizeWhatsAppTemplateErrorCode(
  code: string | null | undefined,
): string | null {
  const raw = String(code ?? "").trim();
  if (!raw) return null;
  // Keep short machine codes only.
  return raw.slice(0, 120);
}
