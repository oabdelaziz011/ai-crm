import { logger } from "../../lib/logger.js";
import { createServiceDataClient } from "../../platform/service-data-client.js";
import {
  provisionCompanyOnboardingTemplates,
  provisionCompanyTransactionalTemplates,
} from "./whatsapp-onboarding-templates.js";

export type WhatsAppTemplateSyncWorkerHandle = { stop: () => void };

export function startWhatsAppTemplateSyncWorker(): WhatsAppTemplateSyncWorkerHandle | null {
  const enabled = ["1", "true", "yes", "on"].includes(
    String(process.env.WHATSAPP_TEMPLATE_SYNC_WORKER_ENABLED ?? "true").trim().toLowerCase(),
  );
  if (!enabled) {
    logger.info("WhatsApp template sync worker disabled");
    return null;
  }
  const intervalMs = Math.max(60_000, Number(process.env.WHATSAPP_TEMPLATE_SYNC_INTERVAL_MS ?? 600_000) || 600_000);
  let stopped = false;
  let running = false;

  const tick = async () => {
    if (stopped || running) return;
    running = true;
    try {
      const client = createServiceDataClient();
      const companyIds = new Set<string>();
      const { data: connections, error: connectionError } = await client
        .from("company_whatsapp_connections")
        .select("company_id, provider_type, connection_status, enabled")
        .eq("connection_status", "connected")
        .eq("enabled", true)
        .limit(500);
      if (connectionError) throw new Error(connectionError.message);
      for (const row of connections ?? []) {
        companyIds.add(String((row as { company_id: string }).company_id));
      }
      const { data: settingsRows, error: settingsError } = await client
        .from("company_whatsapp_settings")
        .select("company_id, enabled, phone_number_id, business_account_id")
        .eq("enabled", true)
        .limit(500);
      if (settingsError) throw new Error(settingsError.message);
      for (const row of settingsRows ?? []) {
        const record = row as { company_id?: string; phone_number_id?: string | null; business_account_id?: string | null };
        if (String(record.phone_number_id ?? "").trim() && String(record.business_account_id ?? "").trim()) {
          companyIds.add(String(record.company_id));
        }
      }
      const { data, error } = await client
        .from("company_whatsapp_templates")
        .select("company_id, meta_status, provider_type")
        .in("meta_status", [
          "PENDING",
          "IN_APPEAL",
          "NOT_CREATED",
          "UNKNOWN",
          "REJECTED",
          "PAUSED",
          "DISABLED",
          "DELETED",
          "PENDING_DELETION",
          "ARCHIVED",
          "LIMIT_EXCEEDED",
          "LOCKED",
        ])
        .limit(500);
      if (error) throw new Error(error.message);
      for (const row of data ?? []) {
        companyIds.add(String((row as { company_id: string }).company_id));
      }
      for (const companyId of companyIds) {
        try {
          // Continue provisioning independently per tenant. Missing templates are submitted
          // only to that company's WABA. Status is taken from Meta, never from local success.
          const provisioned = await provisionCompanyOnboardingTemplates(client, companyId, {
            submitMissing: true,
            allowResubmitDeleted: false,
          });
          if (provisioned.error) {
            logger.warn({ companyId, error: provisioned.error }, "WhatsApp template provisioning needs attention");
          }
          await provisionCompanyTransactionalTemplates(client, companyId).catch((transactionalError: unknown) => {
            logger.warn({ err: transactionalError, companyId }, "WhatsApp transactional template provisioning failed");
          });
          const { reconcileRestaurantNotificationTemplates } = await import(
            "../restaurant-notifications/restaurant-notification-template-reconcile.js"
          );
          await reconcileRestaurantNotificationTemplates(client, companyId).catch((restaurantError: unknown) => {
            logger.warn({ err: restaurantError, companyId }, "Restaurant notification template reconcile failed");
          });
        } catch (syncError) {
          logger.warn({ err: syncError, companyId }, "WhatsApp template provisioning sync failed");
        }
      }
    } catch (error) {
      logger.warn({ err: error }, "WhatsApp template sync tick failed");
    } finally {
      running = false;
    }
  };

  const timer = setInterval(() => {
    void tick();
  }, intervalMs);
  void tick();
  logger.info({ intervalMs }, "WhatsApp template sync worker started");
  return {
    stop: () => {
      stopped = true;
      clearInterval(timer);
    },
  };
}
