/**
 * Server-side restaurant delivery dispatch.
 * Waiting-time expiry must run even when the drivers dashboard is closed.
 *
 * Enabled by default. Set RESTAURANT_DELIVERY_DISPATCH_WORKER_ENABLED=false to disable.
 * RESTAURANT_DELIVERY_DISPATCH_WORKER_INTERVAL_MS defaults to 15000 (minimum 15000).
 * RESTAURANT_DELIVERY_DISPATCH_WORKER_LIMIT defaults to 25 (maximum 100).
 */
import { logger } from "../lib/logger.js";

export type RestaurantDeliveryDispatchWorkerHandle = {
  stop: () => void;
};

export type RestaurantDeliveryDispatchTickResult = {
  branches?: number;
  dispatched?: number;
  blocked?: number;
  awaiting_manual?: number;
  errors?: number;
};

export type RestaurantDeliveryDispatchWorkerDeps = {
  rpc?: (limit: number) => Promise<RestaurantDeliveryDispatchTickResult>;
  setTimeoutFn?: typeof setTimeout;
  clearTimeoutFn?: typeof clearTimeout;
  setIntervalFn?: typeof setInterval;
  clearIntervalFn?: typeof clearInterval;
  loggerInfo?: typeof logger.info;
  loggerError?: typeof logger.error;
};

export function isRestaurantDeliveryDispatchWorkerEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env.RESTAURANT_DELIVERY_DISPATCH_WORKER_ENABLED;
  if (raw == null || raw.trim() === "") return true;
  return !["0", "false", "no", "off"].includes(raw.trim().toLowerCase());
}

export function resolveRestaurantDeliveryDispatchWorkerIntervalMs(env: NodeJS.ProcessEnv = process.env): number {
  return Math.max(15_000, Number(env.RESTAURANT_DELIVERY_DISPATCH_WORKER_INTERVAL_MS ?? 15_000) || 15_000);
}

export function resolveRestaurantDeliveryDispatchWorkerLimit(env: NodeJS.ProcessEnv = process.env): number {
  return Math.max(1, Math.min(100, Number(env.RESTAURANT_DELIVERY_DISPATCH_WORKER_LIMIT ?? 25) || 25));
}

async function defaultRpc(limit: number): Promise<RestaurantDeliveryDispatchTickResult> {
  const { getWebhookPlatform } = await import("../platform/create-webhook-platform.js");
  const { data, error } = await getWebhookPlatform().client.rpc("restaurant_delivery_dispatch_worker_tick", {
    p_limit: limit,
  });
  if (error) throw new Error(error.message);
  return (data ?? {}) as RestaurantDeliveryDispatchTickResult;
}

export function startRestaurantDeliveryDispatchWorker(
  deps: RestaurantDeliveryDispatchWorkerDeps = {},
): RestaurantDeliveryDispatchWorkerHandle | null {
  if (!isRestaurantDeliveryDispatchWorkerEnabled()) {
    logger.info("Restaurant delivery dispatch worker disabled");
    return null;
  }

  const intervalMs = resolveRestaurantDeliveryDispatchWorkerIntervalMs();
  const limit = resolveRestaurantDeliveryDispatchWorkerLimit();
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
          event: "restaurant.delivery.dispatch.worker.tick",
          branches: result.branches ?? 0,
          dispatched: result.dispatched ?? 0,
          blocked: result.blocked ?? 0,
          awaitingManual: result.awaiting_manual ?? 0,
          errors: result.errors ?? 0,
          intervalMs,
          limit,
        },
        "Restaurant delivery dispatch worker tick completed",
      );
    } catch (error) {
      logError(
        {
          err: error instanceof Error ? { message: error.message, name: error.name } : error,
          event: "restaurant.delivery.dispatch.worker.error",
        },
        "Restaurant delivery dispatch worker tick failed",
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
    { event: "restaurant.delivery.dispatch.worker.start", intervalMs, limit },
    "Restaurant delivery dispatch worker started",
  );

  return {
    stop: () => {
      stopped = true;
      if (startTimer) clearTimeoutFn(startTimer);
      if (intervalId) clearIntervalFn(intervalId);
    },
  };
}
