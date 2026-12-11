import type { SessionQueryClient } from "./postgres-session-store.js";
import { resolveSessionStoreConnectionString } from "./session-prune-errors.js";

type CreatePool = (connectionString: string) => SessionQueryClient;

/**
 * Prefer a dedicated session pool when SESSION_DATABASE_URL is set (e.g. direct
 * loopback Postgres on :54322). Otherwise reuse the shared API pool so Production
 * behavior is unchanged until ops publishes a direct URL.
 *
 * Callers that set SESSION_DATABASE_URL must pass `createPool` (typically `new pg.Pool`).
 */
export function createSessionQueryClient(options: {
  sharedPool: SessionQueryClient;
  env?: NodeJS.ProcessEnv;
  createPool?: CreatePool;
}): { client: SessionQueryClient; ownsPool: boolean } {
  const env = options.env ?? process.env;
  const sessionUrl = String(env.SESSION_DATABASE_URL ?? "").trim();
  if (!sessionUrl) {
    return { client: options.sharedPool, ownsPool: false };
  }

  const sharedUrl = String(env.DATABASE_URL ?? "").trim();
  if (sessionUrl === sharedUrl) {
    return { client: options.sharedPool, ownsPool: false };
  }

  if (!options.createPool) {
    throw new Error(
      "SESSION_DATABASE_URL is set but createPool was not provided for the session store.",
    );
  }

  return { client: options.createPool(sessionUrl), ownsPool: true };
}

export { resolveSessionStoreConnectionString };
