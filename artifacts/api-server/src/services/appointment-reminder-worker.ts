/**
 * Appointment reminder worker.
 * Safe defaults: worker on, provider send off. Existing pending customer rows are not messaged
 * unless APPOINTMENT_REMINDER_ALLOW_SEND=true.
 */
import {
  createSupabaseWhatsAppCredentialsLoader,
  whatsAppGraphBaseUrl,
} from "@workspace/channel-platform";
import {
  appointmentReminderBodyParameters,
  appointmentReminderTemplateForLanguage,
  classifyAppointmentReminderFailure,
  formatAppointmentReminderDateTime,
  isWithinQuietHours,
  metaAppointmentReminderLanguageCode,
  nextAppointmentReminderAttemptAt,
  renderAppointmentReminderTemplate,
  resolveAppointmentReminderLanguage,
  resolveAppointmentReminderRoute,
  resolveAppointmentSchedulingTimezone,
} from "@workspace/scheduling-engine";
import type { SupabaseClient } from "@supabase/supabase-js";
import { logger } from "../lib/logger.js";
import { getAppointmentReminderSettings } from "./appointment-reminder-settings.js";
import { resolveCompanyWhatsAppConnection } from "./whatsapp-connections/whatsapp-connection-service.js";
import { isCompanyFeatureEnabled } from "../lib/require-company-feature.js";
import {
  isEvolutionWhatsAppEnabled,
  resolveEvolutionApiBaseUrl,
  resolveEvolutionApiKey,
} from "./evolution-whatsapp/evolution-whatsapp-flags.js";
import { loadEvolutionSettings } from "./evolution-whatsapp/evolution-whatsapp-service.js";

export type AppointmentReminderWorkerHandle = {
  stop: () => void;
};

const STALE_PROCESSING_MS = 5 * 60_000;

function envTrue(name: string, fallback: string): boolean {
  return ["1", "true", "yes", "on"].includes(String(process.env[name] ?? fallback).trim().toLowerCase());
}

export function isAppointmentReminderWorkerEnabled(): boolean {
  return envTrue("APPOINTMENT_REMINDER_WORKER_ENABLED", "true");
}

export function isAppointmentReminderSendAllowed(): boolean {
  return envTrue("APPOINTMENT_REMINDER_ALLOW_SEND", "false");
}

let lastReminderTickAt = 0;
let lastReminderTickOk = false;
let lastReminderTickError: string | null = null;

export function recordAppointmentReminderWorkerTick(ok: boolean, error?: string | null): void {
  lastReminderTickAt = Date.now();
  lastReminderTickOk = ok;
  lastReminderTickError = ok ? null : error ?? "Reminder worker tick failed.";
}

export function getAppointmentReminderWorkerHealth(): {
  enabled: boolean;
  allowSend: boolean;
  lastTickAt: number | null;
  lastTickOk: boolean;
  lastTickError: string | null;
  stale: boolean;
} {
  const intervalMs = Math.max(15_000, Number(process.env.APPOINTMENT_REMINDER_WORKER_INTERVAL_MS ?? 60_000) || 60_000);
  const staleAfterMs = intervalMs * 3;
  return {
    enabled: isAppointmentReminderWorkerEnabled(),
    allowSend: isAppointmentReminderSendAllowed(),
    lastTickAt: lastReminderTickAt || null,
    lastTickOk: lastReminderTickOk,
    lastTickError: lastReminderTickError,
    stale: !lastReminderTickAt || Date.now() - lastReminderTickAt > staleAfterMs,
  };
}

function hashRecipient(value: string): string {
  let hash = 0;
  for (let i = 0; i < value.length; i += 1) hash = (hash << 5) - hash + value.charCodeAt(i);
  return `h${Math.abs(hash | 0)}`;
}

async function recordAttempt(
  client: SupabaseClient,
  row: {
    companyId: string;
    scheduleId: string;
    bookingId: string | null;
    channel: string;
    status: "sent" | "failed" | "blocked" | "unavailable" | "skipped" | "dead_letter";
    provider?: string | null;
    providerMessageId?: string | null;
    errorCode?: string | null;
    errorMessage?: string | null;
    attemptNo: number;
    idempotencyKey: string;
  },
): Promise<void> {
  const { error } = await client.from("appointment_reminder_attempts").insert({
    company_id: row.companyId,
    schedule_id: row.scheduleId,
    booking_id: row.bookingId,
    channel: row.channel,
    status: row.status,
    provider: row.provider ?? null,
    provider_message_id: row.providerMessageId ?? null,
    error_code: row.errorCode ?? null,
    error_message: row.errorMessage ?? null,
    attempt_no: row.attemptNo,
    idempotency_key: row.idempotencyKey,
  });
  if (error && !/duplicate|unique/i.test(error.message)) {
    logger.warn({ err: error.message }, "appointment reminder attempt insert failed");
  }
}

async function recoverStaleProcessing(client: SupabaseClient, now: Date): Promise<void> {
  const staleBefore = new Date(now.getTime() - STALE_PROCESSING_MS).toISOString();
  await client
    .from("communication_reminder_schedules")
    .update({ status: "pending", updated_at: now.toISOString() })
    .eq("status", "processing")
    .lt("updated_at", staleBefore);
}

async function approvedTemplateLanguage(
  client: SupabaseClient,
  companyId: string,
  templateName: string,
  languageCode: string,
): Promise<boolean> {
  const { data } = await client
    .from("company_whatsapp_templates")
    .select("meta_status, language_code, meta_template_name, waba_id, company_id")
    .eq("company_id", companyId)
    .eq("meta_template_name", templateName)
    .eq("language_code", languageCode)
    .maybeSingle();
  if (String(data?.company_id ?? companyId) !== companyId) return false;
  return String(data?.meta_status ?? "") === "APPROVED";
}

async function sendMetaTemplate(input: {
  client: SupabaseClient;
  companyId: string;
  to: string;
  templateName: string;
  languageCode: string;
  bodyParams: string[];
}): Promise<string> {
  const credentials = await createSupabaseWhatsAppCredentialsLoader(input.client).loadByCompanyId(input.companyId);
  if (!credentials?.accessToken || !credentials.phoneNumberId) {
    throw new Error("Company WhatsApp connection is missing.");
  }
  const version = credentials.apiVersion?.trim() || "v21.0";
  const response = await fetch(
    `${whatsAppGraphBaseUrl(version)}/${credentials.phoneNumberId}/messages`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${credentials.accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        to: input.to.replace(/\D/g, ""),
        type: "template",
        template: {
          name: input.templateName,
          language: { code: input.languageCode },
          components: [
            {
              type: "body",
              parameters: input.bodyParams.map((text) => ({ type: "text", text })),
            },
          ],
        },
      }),
    },
  );
  const body = (await response.json().catch(() => ({}))) as {
    messages?: Array<{ id?: string }>;
    error?: { message?: string; code?: number };
  };
  if (!response.ok || !body.messages?.[0]?.id) {
    const error = new Error(body.error?.message ?? `WhatsApp reminder send failed (${response.status})`) as Error & {
      statusCode?: number;
    };
    error.statusCode = response.status;
    throw error;
  }
  return body.messages[0].id;
}

async function sendEvolutionReminderText(input: {
  client: SupabaseClient;
  companyId: string;
  to: string;
  text: string;
}): Promise<string> {
  if (!isEvolutionWhatsAppEnabled()) {
    throw Object.assign(new Error("Evolution WhatsApp is disabled. Reminder was not sent via Meta."), {
      statusCode: 503,
    });
  }
  const settings = await loadEvolutionSettings(input.client, input.companyId);
  const apiKey = resolveEvolutionApiKey();
  if (!settings.instanceName || !apiKey || settings.connectionState !== "open" || !settings.phoneNumber) {
    throw Object.assign(
      new Error("Evolution reminder delivery requires a paired Evolution connection. Reminder was not sent via Meta."),
      { statusCode: 503 },
    );
  }
  const response = await fetch(
    `${resolveEvolutionApiBaseUrl()}/message/sendText/${encodeURIComponent(settings.instanceName)}`,
    {
      method: "POST",
      headers: { apikey: apiKey, "Content-Type": "application/json" },
      body: JSON.stringify({ number: input.to.replace(/\D/g, ""), text: input.text }),
    },
  );
  const body = (await response.json().catch(() => ({}))) as { key?: { id?: string }; message?: string };
  if (!response.ok || !body.key?.id) {
    const error = new Error(body.message ?? `Evolution reminder send failed (${response.status})`) as Error & {
      statusCode?: number;
    };
    error.statusCode = response.status;
    throw error;
  }
  return body.key.id;
}

export async function processAppointmentReminderTick(
  client: SupabaseClient,
  options?: { now?: Date; limit?: number; allowSend?: boolean },
): Promise<{ processed: number; sent: number; blocked: number }> {
  const now = options?.now ?? new Date();
  const allowSend = options?.allowSend ?? isAppointmentReminderSendAllowed();
  const limit = options?.limit ?? 25;
  await recoverStaleProcessing(client, now);

  const { count: enabledCompanies, error: enabledError } = await client
    .from("appointment_reminder_settings")
    .select("company_id", { count: "exact", head: true })
    .eq("enabled", true);
  if (enabledError) throw new Error(enabledError.message);
  if (!enabledCompanies) return { processed: 0, sent: 0, blocked: 0 };

  const { data, error } = await client
    .from("communication_reminder_schedules")
    .select("id, company_id, channel, reference_id, scheduled_at, timezone, payload, status, offset_type, attempt_count, next_attempt_at, provider_message_id")
    .eq("status", "pending")
    .eq("reference_type", "booking")
    .lte("scheduled_at", now.toISOString())
    .order("scheduled_at", { ascending: true })
    .limit(limit);
  if (error) throw new Error(error.message);

  let processed = 0;
  let sent = 0;
  let blocked = 0;

  for (const raw of data ?? []) {
    const row = raw as Record<string, unknown>;
    const scheduleId = String(row.id);
    const companyId = String(row.company_id);
    const bookingId = String(row.reference_id);
    const attemptCount = Number(row.attempt_count ?? 0);
    if (row.next_attempt_at && new Date(String(row.next_attempt_at)).getTime() > now.getTime()) {
      continue;
    }
    if (row.provider_message_id) {
      await client
        .from("communication_reminder_schedules")
        .update({ status: "sent", updated_at: now.toISOString() })
        .eq("id", scheduleId)
        .eq("company_id", companyId);
      continue;
    }
    processed += 1;

    const { data: claimed } = await client
      .from("communication_reminder_schedules")
      .update({ status: "processing", updated_at: now.toISOString() })
      .eq("id", scheduleId)
      .eq("company_id", companyId)
      .eq("status", "pending")
      .select("id")
      .maybeSingle();
    if (!claimed) continue;

    const settings = await getAppointmentReminderSettings(client, companyId);
    const attemptNo = attemptCount + 1;
    const attemptKey = `reminder:${scheduleId}:attempt:${attemptNo}:${allowSend ? "send" : "dry"}`;

    const release = async (status: string, extra?: Record<string, unknown>) => {
      await client
        .from("communication_reminder_schedules")
        .update({ status, updated_at: new Date().toISOString(), ...(extra ?? {}) })
        .eq("id", scheduleId)
        .eq("company_id", companyId);
    };

    if (!settings.enabled) {
      await recordAttempt(client, {
        companyId,
        scheduleId,
        bookingId,
        channel: String(row.channel),
        status: "skipped",
        errorCode: "REMINDERS_DISABLED",
        errorMessage: "Company appointment reminders are disabled.",
        attemptNo,
        idempotencyKey: `${attemptKey}:disabled`,
      });
      await release("pending");
      blocked += 1;
      continue;
    }

    const { data: booking } = await client
      .from("scheduling_bookings")
      .select("id, company_id, customer_id, service_id, branch_id, start_at, status, source, timezone, confirmation_number")
      .eq("id", bookingId)
      .eq("company_id", companyId)
      .maybeSingle();

    if (!booking || ["cancelled", "canceled", "rescheduled"].includes(String(booking.status))) {
      await release("cancelled");
      continue;
    }
    if (["completed", "no_show", "archived"].includes(String(booking.status))) {
      await release("unavailable", { last_error: `Appointment status ${String(booking.status)} cannot receive a reminder.` });
      continue;
    }
    if (new Date(String(booking.start_at)).getTime() <= now.getTime()) {
      await release("unavailable", { last_error: "Appointment start is already past." });
      continue;
    }

    const scheduleTimezone = resolveAppointmentSchedulingTimezone({
      bookingTimezone: String(booking.timezone || ""),
      companyTimezone: settings.timezone,
    });
    if (
      isWithinQuietHours({
        now,
        timezone: scheduleTimezone,
        start: settings.quietHoursStart,
        end: settings.quietHoursEnd,
      })
    ) {
      await release("pending");
      blocked += 1;
      continue;
    }

    const { data: customer } = await client
      .from("customers")
      .select("name, email, phone")
      .eq("id", booking.customer_id)
      .eq("company_id", companyId)
      .maybeSingle();
    if (!customer) {
      await recordAttempt(client, {
        companyId,
        scheduleId,
        bookingId,
        channel: String(row.channel),
        status: "unavailable",
        errorCode: "CUSTOMER_MISSING",
        errorMessage: "Customer record is missing for this company.",
        attemptNo,
        idempotencyKey: `${attemptKey}:customer-missing`,
      });
      await release("unavailable", { last_error: "Customer record is missing for this company." });
      continue;
    }
    const { data: prefs } = await client
      .from("customer_communication_preferences")
      .select("receive_whatsapp, receive_email, receive_sms, language")
      .eq("company_id", companyId)
      .eq("customer_id", booking.customer_id)
      .maybeSingle();
    const { data: company } = await client
      .from("companies")
      .select("name")
      .eq("id", companyId)
      .maybeSingle();
    const { data: service } = booking.service_id
      ? await client.from("scheduling_services").select("name").eq("id", booking.service_id).eq("company_id", companyId).maybeSingle()
      : { data: null };
    const { data: branch } = booking.branch_id
      ? await client.from("branches").select("name, address_line1, address_line2").eq("id", booking.branch_id).eq("company_id", companyId).maybeSingle()
      : { data: null };

    const route = resolveAppointmentReminderRoute({
      bookingSource: String(booking.source ?? ""),
      customerPhone: typeof customer?.phone === "string" ? customer.phone : null,
      customerEmail: typeof customer?.email === "string" ? customer.email : null,
      whatsappConsent: prefs?.receive_whatsapp === true,
      emailConsent: prefs?.receive_email === true,
      smsConsent: prefs?.receive_sms === true,
      primaryChannel: settings.primaryChannel,
      fallbackChannel: settings.fallbackChannel,
    });

    if (!route.channel) {
      await recordAttempt(client, {
        companyId,
        scheduleId,
        bookingId,
        channel: String(row.channel),
        status: "unavailable",
        errorCode: "NO_ELIGIBLE_CHANNEL",
        errorMessage: route.reason,
        attemptNo,
        idempotencyKey: `${attemptKey}:unavailable`,
      });
      await release("unavailable", { last_error: route.reason });
      continue;
    }

    if (String(row.channel) !== route.channel) {
      await release("cancelled", { last_error: `Scheduled channel ${String(row.channel)} does not match routed channel ${route.channel}.` });
      continue;
    }

    if (!allowSend) {
      await recordAttempt(client, {
        companyId,
        scheduleId,
        bookingId,
        channel: route.channel,
        status: "blocked",
        errorCode: "SEND_DISABLED",
        errorMessage: "Provider send is disabled for appointment reminders.",
        attemptNo,
        idempotencyKey: `reminder:${scheduleId}:dry`,
      });
      await release("pending");
      blocked += 1;
      continue;
    }

    try {
      if (route.channel !== "whatsapp") {
        throw Object.assign(new Error(`Channel ${route.channel} delivery is not enabled for automatic reminder send.`), {
          statusCode: 400,
          permanent: true,
        });
      }
      if (!(await isCompanyFeatureEnabled(companyId, "whatsapp_channel"))) {
        await recordAttempt(client, {
          companyId,
          scheduleId,
          bookingId,
          channel: "whatsapp",
          status: "blocked",
          errorCode: "FEATURE_NOT_ENTITLED",
          errorMessage: "whatsapp_channel is not entitled for this company.",
          attemptNo,
          idempotencyKey: `${attemptKey}:feature`,
        });
        await release("pending");
        blocked += 1;
        continue;
      }
      const connection = await resolveCompanyWhatsAppConnection(client, companyId, {
        workflowKey: "appointment_reminder",
      });
      if (connection.connectionStatus !== "connected") {
        throw Object.assign(new Error("Reminder delivery requires a connected WhatsApp connection."), {
          statusCode: 503,
        });
      }
      if (connection.providerType !== "meta_cloud" && connection.providerType !== "evolution") {
        throw Object.assign(new Error("No company WhatsApp connection is configured for reminder delivery."), {
          statusCode: 503,
        });
      }

      const language = resolveAppointmentReminderLanguage({
        customerLanguage: typeof prefs?.language === "string" ? prefs.language : null,
        settingsLanguage: settings.language,
      });
      const selected = appointmentReminderTemplateForLanguage(settings, language);
      const languageCode = metaAppointmentReminderLanguageCode(language);
      const purposeKey =
        language === "ar" ? "appointment_reminder_ar" : language === "de" ? "appointment_reminder_de" : "appointment_reminder_en";
      const { resolveCompanyLocalTemplateBody } = await import("./whatsapp-templates/whatsapp-onboarding-templates.js");
      const { sanitizeRenderedMessage } = await import("./whatsapp-templates/whatsapp-template-content.js");
      const localBody = await resolveCompanyLocalTemplateBody(
        client,
        companyId,
        purposeKey,
        languageCode,
        selected.template,
      );
      if (connection.providerType === "meta_cloud") {
        const approved = await approvedTemplateLanguage(client, companyId, selected.whatsappTemplateName, languageCode);
        if (!approved) {
          throw Object.assign(
            new Error(`Meta template ${selected.whatsappTemplateName} (${languageCode}) is not approved for this company.`),
            { statusCode: 400, permanent: true },
          );
        }
      }

      const when = formatAppointmentReminderDateTime(String(booking.start_at), scheduleTimezone, language);
      const location = [branch?.address_line1, branch?.address_line2, branch?.name]
        .filter((part) => typeof part === "string" && part.trim())
        .join(", ");
      const variables = {
        customer_name: String(customer?.name ?? ""),
        appointment_date: when.appointmentDate,
        appointment_time: when.appointmentTime,
        company_name: String(company?.name ?? ""),
        service_name: String(service?.name ?? ""),
        appointment_location: location,
        booking_reference: String(booking.confirmation_number || bookingId),
      };
      const rendered = sanitizeRenderedMessage(renderAppointmentReminderTemplate(localBody, variables));
      if (!rendered.trim()) {
        throw Object.assign(new Error("Rendered reminder template is empty."), { statusCode: 400, permanent: true });
      }

      const provider = connection.providerType === "evolution" ? "evolution_api" : "meta_cloud";
      const messageId =
        connection.providerType === "evolution"
          ? await sendEvolutionReminderText({
              client,
              companyId,
              to: String(customer?.phone ?? ""),
              text: rendered,
            })
          : await sendMetaTemplate({
              client,
              companyId,
              to: String(customer?.phone ?? ""),
              templateName: selected.whatsappTemplateName,
              languageCode,
              bodyParams: appointmentReminderBodyParameters(variables),
            });
      await recordAttempt(client, {
        companyId,
        scheduleId,
        bookingId,
        channel: "whatsapp",
        status: "sent",
        provider,
        providerMessageId: messageId,
        attemptNo,
        idempotencyKey: `reminder:${scheduleId}:sent`,
      });
      await client.from("communication_audit_log").insert({
        company_id: companyId,
        channel: "whatsapp",
        template_key: "appointment_reminder",
        recipient_hash: hashRecipient(String(customer?.phone ?? bookingId)),
        status: "sent",
        provider,
        idempotency_key: `reminder-sent:${scheduleId}`,
        provider_response: JSON.stringify({
          messageId,
          bookingId,
          language,
          connectionId: connection.id,
          phoneNumber: connection.phoneNumber,
          providerAccountId: connection.providerAccountId,
        }),
      });
      await release("sent", { provider_message_id: messageId, attempt_count: attemptNo, last_error: null });
      sent += 1;
    } catch (sendError) {
      const message = sendError instanceof Error ? sendError.message : "Reminder send failed";
      const statusCode = typeof (sendError as { statusCode?: number }).statusCode === "number"
        ? (sendError as { statusCode?: number }).statusCode
        : null;
      const permanent = (sendError as { permanent?: boolean }).permanent === true
        || classifyAppointmentReminderFailure(message, statusCode) === "permanent";
      const exhausted = attemptNo >= Math.max(0, settings.retryMax);
      const terminal = permanent || exhausted;
      await recordAttempt(client, {
        companyId,
        scheduleId,
        bookingId,
        channel: route.channel,
        status: terminal ? "dead_letter" : "failed",
        errorCode: terminal ? "DEAD_LETTER" : "RETRYABLE",
        errorMessage: message,
        attemptNo,
        idempotencyKey: `${attemptKey}:failed`,
      });
      if (terminal) {
        await release("failed", { attempt_count: attemptNo, last_error: message, next_attempt_at: null });
      } else {
        await release("pending", {
          attempt_count: attemptNo,
          last_error: message,
          next_attempt_at: nextAppointmentReminderAttemptAt({
            attemptNo,
            backoffMinutes: settings.retryBackoffMinutes,
            nowMs: now.getTime(),
          }),
        });
      }
    }
  }

  return { processed, sent, blocked };
}

export function startAppointmentReminderWorker(): AppointmentReminderWorkerHandle | null {
  if (!isAppointmentReminderWorkerEnabled()) {
    logger.info("Appointment reminder worker disabled");
    return null;
  }
  const intervalMs = Math.max(15_000, Number(process.env.APPOINTMENT_REMINDER_WORKER_INTERVAL_MS ?? 60_000) || 60_000);
  let stopped = false;
  let running = false;

  const tick = async () => {
    if (stopped || running) return;
    running = true;
    try {
      const { createServiceDataClient } = await import("../platform/service-data-client.js");
      const client = createServiceDataClient();
      const result = await processAppointmentReminderTick(client);
      recordAppointmentReminderWorkerTick(true);
      if (result.processed > 0) {
        logger.info(result, "Appointment reminder tick");
      }
    } catch (error) {
      recordAppointmentReminderWorkerTick(false, error instanceof Error ? error.message : "Reminder worker tick failed.");
      logger.warn({ err: error }, "Appointment reminder tick failed");
    } finally {
      running = false;
    }
  };

  const timer = setInterval(() => {
    void tick();
  }, intervalMs);
  timer.unref();
  void tick();
  logger.info({ intervalMs, allowSend: isAppointmentReminderSendAllowed() }, "Appointment reminder worker started");
  return {
    stop: () => {
      stopped = true;
      clearInterval(timer);
    },
  };
}
