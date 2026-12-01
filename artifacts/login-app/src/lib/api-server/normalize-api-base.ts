/**
 * Normalizes VITE_API_SERVER_URL to the authenticated api-server mount point.
 * Server routes live under `/api/*`; webhook URLs append `/api/webhooks/*` separately.
 */
export function normalizeApiBase(base: string): string {
  const trimmed = base.trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  if (trimmed.endsWith("/api")) return trimmed;
  return `${trimmed}/api`;
}

function readApiServerRootUrl(): string {
  const viteEnv = (import.meta as ImportMeta & { env?: Record<string, unknown> }).env;
  const fromVite =
    typeof viteEnv?.VITE_API_SERVER_URL === "string" ? viteEnv.VITE_API_SERVER_URL.trim() : "";
  if (fromVite) return fromVite;

  const browserGlobal = globalThis as typeof globalThis & { window?: unknown };
  if (typeof browserGlobal.window === "undefined" && typeof process !== "undefined") {
    return process.env.VITE_API_SERVER_URL?.trim() ?? "";
  }

  return "";
}

/** Authenticated api-server base URL including the `/api` prefix. */
export function resolveAuthenticatedApiBase(): string {
  return normalizeApiBase(readApiServerRootUrl());
}

export function isAuthenticatedApiConfigured(): boolean {
  return Boolean(resolveAuthenticatedApiBase());
}
