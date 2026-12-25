/** Shared first-party session policy for refresh failures. */

export function isAuthRateLimited(error: unknown): boolean {
  return readStatus(error) === 429;
}

export function readStatus(error: unknown): number {
  if (typeof error !== "object" || error === null || !("status" in error)) return 0;
  const status = Number((error as { status?: number }).status);
  return Number.isFinite(status) ? status : 0;
}

export function isTimeoutError(error: unknown): boolean {
  return error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
}

export function isNetworkError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (error.name === "TypeError" || error.name === "TimeoutError" || error.name === "AbortError") return true;
  return /fetch|network|timeout|abort/i.test(error.message);
}

export function isMalformedAuthResponse(error: unknown): boolean {
  return error instanceof Error && error.message === "malformed_auth_response";
}

/**
 * Keep the stored session only for transient failures.
 * A kept session never makes an expired access token valid; the API remains authoritative.
 * HTTP 401, invalid refresh tokens, and HTTP 403 account rejection clear the session.
 * Malformed responses are not treated as authenticated success.
 */
export function shouldKeepSessionAfterRefreshFailure(error: unknown): boolean {
  if (isAuthRateLimited(error)) return true;
  const status = readStatus(error);
  if (status === 401 || status === 403) return false;
  if (status >= 500) return true;
  if (status === 408) return true;
  if (status >= 400) return false;
  if (isMalformedAuthResponse(error)) return true;
  if (status === 0 && (isTimeoutError(error) || isNetworkError(error))) return true;
  return false;
}

export function refreshResponseIsComplete(payload: unknown): payload is {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  user: { id: string; email: string };
} {
  if (!payload || typeof payload !== "object") return false;
  const row = payload as Record<string, unknown>;
  const user = row.user;
  return typeof row.accessToken === "string" && row.accessToken.length > 0
    && typeof row.refreshToken === "string" && row.refreshToken.length > 0
    && typeof row.expiresIn === "number" && Number.isFinite(row.expiresIn) && row.expiresIn > 0
    && !!user && typeof user === "object"
    && typeof (user as { id?: unknown }).id === "string"
    && typeof (user as { email?: unknown }).email === "string";
}
