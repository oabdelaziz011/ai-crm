/**
 * Reconciles enabled restaurant notification templates and processes the
 * company-scoped submission queue. Never sends customer or driver messages.
 */
import { logger } from "../../lib/logger.js";
import { createServiceDataClient } from "../../platform/service-data-client.js";
import {
  processRestaurantNotificationTemplateJobs,
  reconcileEnabledRestaurantNotificationCompanies,
} from "./restaurant-notification-template-reconcile.js";

export type RestaurantNotificationTemplateWorkerHandle = { stop: () => void };

export function startRestaurantNotificationTemplateWorker(): RestaurantNotificationTemplateWorkerHandle | null {
  const enabled = !["0", "false", "no", "off"].includes(
    String(process.env.RESTAURANT_TEMPLATE_WORKER_ENABLED ?? "true").trim().toLowerCase(),
  );
  if (!enabled) {
    logger.info("Restaurant notification template worker disabled");
    return null;
  }
  const intervalMs = Math.max(15_000, Number(process.env.RESTAURANT_TEMPLATE_WORKER_INTERVAL_MS ?? 30_000) || 30_000);
  let stopped = false;
  let running = false;

  const tick = async () => {
    if (stopped || running) return;
    running = true;
    try {
      const client = createServiceDataClient();
      await reconcileEnabledRestaurantNotificationCompanies(client);
      const result = await processRestaurantNotificationTemplateJobs(client, 20);
      if (result.processed > 0) {
        logger.info({ ...result }, "Restaurant notification template jobs processed");
      }
    } catch (error) {
      logger.warn({ err: error }, "Restaurant notification template worker tick failed");
    } finally {
      running = false;
    }
  };

  const timer = setInterval(() => {
    void tick();
  }, intervalMs);
  void tick();
  logger.info({ intervalMs }, "Restaurant notification template worker started");
  return {
    stop: () => {
      stopped = true;
      clearInterval(timer);
    },
  };
}
