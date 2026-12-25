/** Timeout and cancellation helpers for first-party browser API calls. */

export const SHORT_API_TIMEOUT_MS = 12_000;
export const LONG_API_TIMEOUT_MS = 120_000;

export class ApiTimeoutError extends Error {
  readonly status = 0;
  readonly code = "api_timeout";

  constructor() {
    super("api_timeout");
    this.name = "TimeoutError";
  }
}

export class ApiAbortError extends Error {
  readonly status = 0;
  readonly code = "api_aborted";

  constructor() {
    super("api_aborted");
    this.name = "AbortError";
  }
}

export function timeoutForAuthorizedUrl(input: string): number {
  try {
    const path = new URL(input, "http://local.invalid").pathname;
    if (path.includes("/api/storage/") || path.includes("/api/functions/")) return LONG_API_TIMEOUT_MS;
  } catch {
    if (input.includes("/api/storage/") || input.includes("/api/functions/")) return LONG_API_TIMEOUT_MS;
  }
  return SHORT_API_TIMEOUT_MS;
}

export function apiFetch(
  input: string,
  init: RequestInit = {},
  timeoutMs: number = SHORT_API_TIMEOUT_MS,
): Promise<Response> {
  const controller = new AbortController();
  let settled = false;
  let timedOut = false;
  const timer = timeoutMs > 0
    ? setTimeout(() => {
      if (settled) return;
      timedOut = true;
      controller.abort();
    }, timeoutMs)
    : null;

  const upstream = init.signal;
  const onUpstreamAbort = () => {
    if (!settled) controller.abort();
  };
  if (upstream) {
    if (upstream.aborted) controller.abort();
    else upstream.addEventListener("abort", onUpstreamAbort, { once: true });
  }

  return fetch(input, { ...init, signal: controller.signal }).then(
    (response) => response,
    (error: unknown) => {
      if (timedOut) throw new ApiTimeoutError();
      if (upstream?.aborted || (error instanceof Error && error.name === "AbortError")) {
        throw new ApiAbortError();
      }
      throw error;
    },
  ).finally(() => {
    settled = true;
    if (timer) clearTimeout(timer);
    upstream?.removeEventListener("abort", onUpstreamAbort);
  });
}
