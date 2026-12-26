/**
 * Backend owner of restaurant WhatsApp template provisioning and submission.
 * Uses the company's own WABA credentials. Never marks a template approved
 * unless Meta already reported that status.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { isLocalExternalOutboundPermitted } from "../../lib/local-outbound-guard.js";
import {
  loadWhatsAppTemplateAdminCredentials,
  WhatsAppTemplateAdminCredentialsError,
} from "../whatsapp-template-admin-credentials.js";
import {
  RESTAURANT_TEMPLATE_LANGUAGE_CODES,
  requiredRestaurantNotificationPurposes,
  restaurantTemplateAlreadyTracked,
  restaurantTemplateIdempotencyKey,
  restaurantTemplateSubmissionEligible,
  type RestaurantNotificationTemplateSettings,
} from "./restaurant-notification-template-plan.js";

export type RestaurantTemplateReconcileResult = {
  companyId: string;
  provider: "meta_cloud" | "evolution_api" | "none";
  status: "connection_required" | "evolution_not_applicable" | "queued" | "submitted" | "idle" | "blocked";
  requiredPurposes: string[];
  queued: number;
  submitted: number;
  skipped: number;
  failed: number;
  reason: string | null;
};

type JobRow = {
  id: string;
  company_id: string;
  purpose_key: string;
  language_code: string;
  state: string;
  attempt_count: number;
};

function backoffMinutes(attemptCount: number): number {
  return Math.min(60, 2 ** Math.max(0, attemptCount - 1));
}

async function activeProvider(client: SupabaseClient, companyId: string): Promise<"meta_cloud" | "evolution_api" | "none"> {
  const { data, error } = await client.rpc("get_company_whatsapp_active_provider", { p_company_id: companyId });
  if (error) throw new Error(error.message);
  if (data === "meta_cloud" || data === "evolution_api") return data;
  return "none";
}

async function loadSettings(
  client: SupabaseClient,
  companyId: string,
): Promise<RestaurantNotificationTemplateSettings> {
  const { data, error } = await client
    .from("restaurant_settings")
    .select("customer_order_notifications_enabled, driver_notifications_enabled, customer_notification_config, driver_notification_config")
    .eq("company_id", companyId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return {
    customerEnabled: data?.customer_order_notifications_enabled === true,
    driverEnabled: data?.driver_notifications_enabled === true,
    customerConfig: (data?.customer_notification_config ?? {}) as RestaurantNotificationTemplateSettings["customerConfig"],
    driverConfig: (data?.driver_notification_config ?? {}) as RestaurantNotificationTemplateSettings["driverConfig"],
  };
}

async function enqueueRequiredJobs(
  client: SupabaseClient,
  companyId: string,
  wabaId: string,
  purposes: string[],
): Promise<number> {
  let queued = 0;
  const { data: templates, error } = await client
    .from("company_whatsapp_templates")
    .select("purpose_key, language_code, meta_status")
    .eq("company_id", companyId);
  if (error) throw new Error(error.message);
  const statusByKey = new Map(
    (templates ?? []).map((row) => [`${row.purpose_key}:${String(row.language_code).toLowerCase()}`, String(row.meta_status ?? "")]),
  );

  for (const purpose of purposes) {
    for (const languageCode of RESTAURANT_TEMPLATE_LANGUAGE_CODES) {
      const status = statusByKey.get(`${purpose}:${languageCode.toLowerCase()}`)
        ?? statusByKey.get(`${purpose}:${languageCode === "en_US" ? "en" : languageCode}`);
      if (restaurantTemplateAlreadyTracked(status)) continue;
      if (status && !restaurantTemplateSubmissionEligible(status) && status.toUpperCase() !== "NOT_CREATED") {
        continue;
      }
      const idempotencyKey = restaurantTemplateIdempotencyKey({ companyId, wabaId, purpose, languageCode });
      const { data: existing } = await client
        .from("restaurant_whatsapp_template_jobs")
        .select("id, state, waba_id")
        .eq("company_id", companyId)
        .eq("purpose_key", purpose)
        .eq("language_code", languageCode)
        .maybeSingle();
      const sameWaba = !wabaId || !existing?.waba_id || existing.waba_id === wabaId;
      if (
        sameWaba
        && (existing?.state === "queued"
          || existing?.state === "processing"
          || existing?.state === "submitted"
          || existing?.state === "failed")
      ) {
        continue;
      }
      const { error: upsertError } = await client.from("restaurant_whatsapp_template_jobs").upsert(
        {
          company_id: companyId,
          waba_id: wabaId || null,
          purpose_key: purpose,
          language_code: languageCode,
          idempotency_key: idempotencyKey,
          state: "queued",
          next_attempt_at: new Date().toISOString(),
          last_error: null,
          last_error_code: null,
          updated_at: new Date().toISOString(),
        },
        { onConflict: "company_id,purpose_key,language_code" },
      );
      if (upsertError) throw new Error(upsertError.message);
      queued += 1;
    }
  }
  return queued;
}

export async function reconcileRestaurantNotificationTemplates(
  client: SupabaseClient,
  companyId: string,
  deps: {
    loadCredentials?: typeof loadWhatsAppTemplateAdminCredentials;
  } = {},
): Promise<RestaurantTemplateReconcileResult> {
  const provider = await activeProvider(client, companyId);
  const settings = await loadSettings(client, companyId);
  const requiredPurposes = requiredRestaurantNotificationPurposes(settings);
  const base = {
    companyId,
    provider,
    requiredPurposes,
    queued: 0,
    submitted: 0,
    skipped: 0,
    failed: 0,
  };
  if (requiredPurposes.length === 0) {
    return { ...base, status: "idle", reason: null };
  }
  if (provider === "evolution_api") {
    return { ...base, status: "evolution_not_applicable", reason: "evolution_text_only" };
  }
  if (provider !== "meta_cloud") {
    return { ...base, status: "connection_required", reason: "meta_cloud_required" };
  }

  let wabaId = "";
  try {
    const loaded = await (deps.loadCredentials ?? loadWhatsAppTemplateAdminCredentials)(client, companyId);
    wabaId = loaded.credentials.businessAccountId;
  } catch (error) {
    const reason = error instanceof WhatsAppTemplateAdminCredentialsError ? error.code : "meta_credentials_incomplete";
    return { ...base, status: "connection_required", reason };
  }

  const queued = await enqueueRequiredJobs(client, companyId, wabaId, requiredPurposes);
  return { ...base, status: queued > 0 ? "queued" : "idle", queued, reason: null };
}

export async function processRestaurantNotificationTemplateJobs(
  client: SupabaseClient,
  limit = 20,
): Promise<{ processed: number; submitted: number; skipped: number; failed: number }> {
  const { data, error } = await client.rpc("restaurant_whatsapp_template_job_claim", { p_limit: limit });
  if (error) throw new Error(error.message);
  const jobs = (Array.isArray(data) ? data : []) as JobRow[];
  const result = { processed: 0, submitted: 0, skipped: 0, failed: 0 };

  for (const job of jobs) {
    result.processed += 1;
    try {
      const settings = await loadSettings(client, job.company_id);
      const required = new Set(requiredRestaurantNotificationPurposes(settings));
      if (!required.has(job.purpose_key)) {
        await markJob(client, job.id, "skipped", "event_disabled", null);
        result.skipped += 1;
        continue;
      }
      const provider = await activeProvider(client, job.company_id);
      if (provider !== "meta_cloud") {
        await markJob(client, job.id, "failed", "connection_required", "connection_required", 30);
        result.failed += 1;
        continue;
      }
      if (!isLocalExternalOutboundPermitted()) {
        await client
          .from("restaurant_whatsapp_template_jobs")
          .update({
            state: "queued",
            last_error: "local_outbound_blocked",
            last_error_code: "LOCAL_OUTBOUND_BLOCKED",
            next_attempt_at: new Date(Date.now() + 5 * 60_000).toISOString(),
            updated_at: new Date().toISOString(),
          })
          .eq("id", job.id);
        result.skipped += 1;
        continue;
      }

      const loaded = await loadWhatsAppTemplateAdminCredentials(client, job.company_id);
      const { listCompanyWhatsAppTemplates } = await import(
        "@login-app/lib/notifications/providers/whatsapp/services/whatsapp-company-templates.js"
      );
      const templates = await listCompanyWhatsAppTemplates(client, job.company_id);
      const current = templates.find((row) =>
        row.purposeKey === job.purpose_key
        && String(row.languageCode).toLowerCase().startsWith(job.language_code.toLowerCase().startsWith("en") ? "en" : job.language_code.toLowerCase()),
      );
      if (restaurantTemplateAlreadyTracked(current?.metaStatus)) {
        await markJob(client, job.id, "submitted", null, null);
        result.skipped += 1;
        continue;
      }
      const currentStatus = String(current?.metaStatus ?? "").toUpperCase();
      if (currentStatus === "REJECTED" || currentStatus === "PAUSED" || currentStatus === "DISABLED") {
        await markJob(client, job.id, "skipped", currentStatus.toLowerCase(), currentStatus);
        result.skipped += 1;
        continue;
      }

      const { provisionCompanyWhatsAppTemplates } = await import(
        "@login-app/lib/notifications/providers/whatsapp/services/whatsapp-template-provisioning.js"
      );
      const provisioned = await provisionCompanyWhatsAppTemplates(client, {
        companyId: job.company_id,
        accessToken: loaded.credentials.accessToken,
        businessAccountId: loaded.credentials.businessAccountId,
        apiVersion: loaded.credentials.apiVersion,
        languageCode: job.language_code,
        purposes: [job.purpose_key as never],
      });
      const purposeResult = provisioned.purposes[0];
      if (!purposeResult || purposeResult.action === "failed") {
        const code = purposeResult?.errorCode ?? "provision_failed";
        const retryable = /rate|timeout|temporar|too many calls|80008|429|5\d\d/i.test(
          `${code} ${purposeResult?.error ?? ""}`,
        );
        await markJob(
          client,
          job.id,
          "failed",
          purposeResult?.error ?? "provision_failed",
          code,
          retryable ? backoffMinutes(job.attempt_count) : 24 * 60,
        );
        result.failed += 1;
        continue;
      }
      await markJob(client, job.id, "submitted", null, null);
      result.submitted += 1;
    } catch (error) {
      const message = error instanceof Error ? error.message : "provision_failed";
      const sanitized = message.replace(/(api[_-]?key|hmac|secret|token|password)/gi, "redacted").slice(0, 180);
      const code = error instanceof WhatsAppTemplateAdminCredentialsError ? error.code : "provision_failed";
      await markJob(client, job.id, "failed", sanitized, code, backoffMinutes(job.attempt_count));
      result.failed += 1;
    }
  }
  return result;
}

async function markJob(
  client: SupabaseClient,
  id: string,
  state: "submitted" | "skipped" | "failed",
  error: string | null,
  errorCode: string | null,
  retryMinutes?: number,
): Promise<void> {
  const nextAttempt = retryMinutes
    ? new Date(Date.now() + retryMinutes * 60_000).toISOString()
    : new Date().toISOString();
  const { error: updateError } = await client
    .from("restaurant_whatsapp_template_jobs")
    .update({
      state,
      last_error: error,
      last_error_code: errorCode,
      next_attempt_at: nextAttempt,
      updated_at: new Date().toISOString(),
    })
    .eq("id", id);
  if (updateError) throw new Error(updateError.message);
}

export async function retryFailedRestaurantNotificationTemplateJobs(
  client: SupabaseClient,
  companyId: string,
): Promise<number> {
  const { data, error } = await client
    .from("restaurant_whatsapp_template_jobs")
    .update({
      state: "queued",
      next_attempt_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    })
    .eq("company_id", companyId)
    .eq("state", "failed")
    .select("id");
  if (error) throw new Error(error.message);
  return data?.length ?? 0;
}

export async function syncPendingRestaurantNotificationTemplates(
  client: SupabaseClient,
  companyId: string,
): Promise<{ synced: number; reason: string | null }> {
  const provider = await activeProvider(client, companyId);
  if (provider !== "meta_cloud") return { synced: 0, reason: provider === "evolution_api" ? "evolution_not_applicable" : "connection_required" };
  if (!isLocalExternalOutboundPermitted()) return { synced: 0, reason: "local_outbound_blocked" };
  try {
    const loaded = await loadWhatsAppTemplateAdminCredentials(client, companyId);
    const { syncCompanyWhatsAppTemplatesFromMeta } = await import(
      "@login-app/lib/notifications/providers/whatsapp/services/whatsapp-company-templates.js"
    );
    const { restaurantNotificationLibraryPurposes } = await import(
      "@login-app/lib/notifications/whatsapp-template-library.js"
    );
    const purposes = restaurantNotificationLibraryPurposes();
    let synced = 0;
    for (const languageCode of RESTAURANT_TEMPLATE_LANGUAGE_CODES) {
      const result = await syncCompanyWhatsAppTemplatesFromMeta(client, {
        companyId,
        accessToken: loaded.credentials.accessToken,
        businessAccountId: loaded.credentials.businessAccountId,
        apiVersion: loaded.credentials.apiVersion,
        languageCode,
        purposes,
      });
      synced += result.upserted;
    }
    return { synced, reason: null };
  } catch (error) {
    const message = error instanceof Error ? error.message : "sync_failed";
    return { synced: 0, reason: message.replace(/(api[_-]?key|hmac|secret|token|password)/gi, "redacted").slice(0, 180) };
  }
}

export async function reconcileEnabledRestaurantNotificationCompanies(
  client: SupabaseClient,
): Promise<number> {
  const { data, error } = await client
    .from("restaurant_settings")
    .select("company_id")
    .or("customer_order_notifications_enabled.eq.true,driver_notifications_enabled.eq.true")
    .limit(200);
  if (error) throw new Error(error.message);
  let count = 0;
  for (const row of data ?? []) {
    const companyId = String(row.company_id);
    await syncPendingRestaurantNotificationTemplates(client, companyId).catch(() => undefined);
    await reconcileRestaurantNotificationTemplates(client, companyId);
    count += 1;
  }
  return count;
}
