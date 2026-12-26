/**
 * Retries website restaurant CRM attachment after checkout.
 * Checkout itself never waits on this worker.
 *
 * Enabled by default. Set RESTAURANT_CRM_ATTACH_WORKER_ENABLED=false to disable.
 * RESTAURANT_CRM_ATTACH_WORKER_INTERVAL_MS defaults to 15000 (minimum 15000).
 * RESTAURANT_CRM_ATTACH_WORKER_LIMIT defaults to 25 (maximum 100).
 */
import { logger } from "../lib/logger.js";

export type RestaurantCrmAttachRetryWorkerHandle = {
  stop: () => void;
};

export type RestaurantCrmAttachRetryTickResult = {
  processed?: number;
  linked?: number;
  failed?: number;
};

export type RestaurantCrmAttachRetryWorkerDeps = {
  rpc?: (limit: number) => Promise<RestaurantCrmAttachRetryTickResult>;
  setTimeoutFn?: typeof setTimeout;
  clearTimeoutFn?: typeof clearTimeout;
  setIntervalFn?: typeof setInterval;
  clearIntervalFn?: typeof clearInterval;
  loggerInfo?: typeof logger.info;
  loggerError?: typeof logger.error;
};

export function isRestaurantCrmAttachRetryWorkerEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env.RESTAURANT_CRM_ATTACH_WORKER_ENABLED;
  if (raw == null || raw.trim() === "") return true;
  return !["0", "false", "no", "off"].includes(raw.trim().toLowerCase());
}

export function resolveRestaurantCrmAttachRetryWorkerIntervalMs(env: NodeJS.ProcessEnv = process.env): number {
  return Math.max(15_000, Number(env.RESTAURANT_CRM_ATTACH_WORKER_INTERVAL_MS ?? 15_000) || 15_000);
}

export function resolveRestaurantCrmAttachRetryWorkerLimit(env: NodeJS.ProcessEnv = process.env): number {
  return Math.max(1, Math.min(100, Number(env.RESTAURANT_CRM_ATTACH_WORKER_LIMIT ?? 25) || 25));
}

async function defaultRpc(limit: number): Promise<RestaurantCrmAttachRetryTickResult> {
  const { getWebhookPlatform } = await import("../platform/create-webhook-platform.js");
  const { data, error } = await getWebhookPlatform().client.rpc("restaurant_crm_attach_retry_tick", {
    p_limit: limit,
  });
  if (error) throw new Error(error.message);
  return (data ?? {}) as RestaurantCrmAttachRetryTickResult;
}

export function startRestaurantCrmAttachRetryWorker(
  deps: RestaurantCrmAttachRetryWorkerDeps = {},
): RestaurantCrmAttachRetryWorkerHandle | null {
  if (!isRestaurantCrmAttachRetryWorkerEnabled()) {
    logger.info("Restaurant CRM attach retry worker disabled");
    return null;
  }

  const intervalMs = resolveRestaurantCrmAttachRetryWorkerIntervalMs();
  const limit = resolveRestaurantCrmAttachRetryWorkerLimit();
  const rpc = deps.rpc ?? defaultRpc;
  const setTimeoutFn = deps.setTimeoutFn ?? setTimeout;
  const clearTimeoutFn = deps.clearTimeoutFn ?? clearTimeout;
  const setIntervalFn = deps.setIntervalFn ?? setInterval;
  const clearIntervalFn = deps.clearIntervalFn ?? clearInterval;
  const logInfo = deps.loggerInfo ?? logger.info.bind(logger);
  const logError = deps.loggerError ?? logger.error.bind(logger);

  let stopped = false;
  let running = false;
  let intervalId: ReturnType<typeof setInterval> | null = null;
  let startTimer: ReturnType<typeof setTimeout> | null = null;

  const tick = async () => {
    if (stopped || running) return;
    running = true;
    try {
      const result = await rpc(limit);
      logInfo(
        {
          event: "restaurant.crm.attach.retry.tick",
          processed: result.processed ?? 0,
          linked: result.linked ?? 0,
          failed: result.failed ?? 0,
          intervalMs,
          limit,
        },
        "Restaurant CRM attach retry tick completed",
      );
    } catch (error) {
      logError(
        {
          err: error instanceof Error ? { message: error.message, name: error.name } : error,
          event: "restaurant.crm.attach.retry.error",
        },
        "Restaurant CRM attach retry tick failed",
      );
    } finally {
      running = false;
    }
  };

  startTimer = setTimeoutFn(() => {
    void tick();
  }, 0);
  intervalId = setIntervalFn(() => {
    void tick();
  }, intervalMs);

  logInfo(
    { event: "restaurant.crm.attach.retry.start", intervalMs, limit },
    "Restaurant CRM attach retry worker started",
  );

  return {
    stop: () => {
      stopped = true;
      if (startTimer) clearTimeoutFn(startTimer);
      if (intervalId) clearIntervalFn(intervalId);
    },
  };
}
