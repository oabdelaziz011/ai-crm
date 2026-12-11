/**
 * Contabo selfhost: API DATABASE_URL often targets supabase-pooler on loopback.
 * Periodic session prune can surface ENOIDENTIFIER when the pooler tenant is
 * missing/misaligned. Login/session CRUD still works; prune is best-effort.
 */

export type SessionPruneErrorKind = "pooler_enoidentifier" | "other";

function errorText(error: unknown): string {
  if (error == null) return "";
  if (typeof error === "string") return error;
  if (error instanceof Error) {
    const withCode = error as Error & { code?: unknown; errno?: unknown };
    return [error.message, withCode.code, withCode.errno].filter(Boolean).join(" ");
  }
  if (typeof error === "object") {
    const record = error as { message?: unknown; code?: unknown; errno?: unknown };
    return [record.message, record.code, record.errno].filter(Boolean).join(" ");
  }
  return String(error);
}

/** True when prune failed due to pooler/tenant identifier issues (non-blocking). */
export function isSessionPrunePoolerCompatibilityError(error: unknown): boolean {
  const text = errorText(error).toUpperCase();
  return (
    text.includes("ENOIDENTIFIER") ||
    text.includes("NO TENANT IDENTIFIER") ||
    text.includes("SNI_HOSTNAME") ||
    text.includes("TENANT OR USER NOT FOUND") ||
    (/\bXX000\b/.test(text) && text.includes("IDENTIFIER"))
  );
}

export function classifySessionPruneError(error: unknown): SessionPruneErrorKind {
  return isSessionPrunePoolerCompatibilityError(error) ? "pooler_enoidentifier" : "other";
}

/**
 * Prefer an optional direct/session URL when operators expose loopback Postgres
 * on a dedicated port. Falls back to DATABASE_URL (unchanged production default).
 */
export function resolveSessionStoreConnectionString(
  env: NodeJS.ProcessEnv = process.env,
): string {
  const sessionUrl = String(env.SESSION_DATABASE_URL ?? "").trim();
  if (sessionUrl) return sessionUrl;
  return String(env.DATABASE_URL ?? "").trim();
}
