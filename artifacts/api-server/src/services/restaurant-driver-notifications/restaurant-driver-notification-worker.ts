/**
 * Sends restaurant delivery-driver WhatsApp notifications from the idempotent ledger.
 * Assignment stays valid if delivery fails. Local outbound stays blocked unless the local flags allow it.
 * Driver messages use approved templates because there is no trusted driver conversation window.
 *
 * Enabled by default. Set RESTAURANT_DRIVER_NOTIFY_WORKER_ENABLED=false to disable.
 */
import type { WhatsAppMessagePurpose } from "@login-app/lib/notifications/providers/whatsapp/templates/whatsapp-purpose-templates";
import { logger } from "../../lib/logger.js";
import { isLocalExternalOutboundPermitted } from "../../lib/local-outbound-guard.js";
import { restaurantDriverNotificationTemplateParams } from "../restaurant-order-notifications/restaurant-customer-notification-template-params.js";
import {
  RESTAURANT_PROVIDER_ACCEPTANCE_UNKNOWN,
  RESTAURANT_PROVIDER_SEND_STARTED,
  restaurantProviderAcceptanceAmbiguous,
} from "../restaurant-notifications/restaurant-notification-template-status.js";

function normalizeDriverWhatsAppPhone(raw: string): string | null {
  const value = String(raw ?? "").trim();
  if (/^\+[1-9][0-9]{7,14}$/.test(value)) return value;
  const digits = value.replace(/\D/g, "");
  if (/^01[0-9]{9}$/.test(digits)) return `+20${digits.slice(1)}`;
  if (/^201[0-9]{9}$/.test(digits)) return `+${digits}`;
  return null;
}

const DRIVER_PURPOSES = new Set([
  "restaurant_driver_assigned",
  "restaurant_driver_ready_for_pickup",
  "restaurant_driver_trip_started",
  "restaurant_driver_delivery_completed",
  "restaurant_driver_assignment_cancelled",
]);

export type RestaurantDriverNotificationClaim = {
  id: string;
  companyId: string;
  orderId: string;
  assignmentId: string;
  driverId: string;
  eventKey: string;
  language: string;
  providerMessageId?: string | null;
  lastError?: string | null;
};

export type RestaurantDriverNotificationRecipient =
  | {
      ok: true;
      companyId: string;
      driverId: string;
      driverPhone: string;
      purpose: string;
      language: string;
      restaurantDefaultLanguage?: string;
      orderNumber: string;
      branchName: string;
      pickupAddress: string;
      deliveryAddress: string;
      customerContact: string;
      orderSummary: string;
      deliveryInstructions: string;
    }
  | { ok: false; reason: string };

export type RestaurantDriverNotificationWorkerDeps = {
  claim?: (limit: number) => Promise<RestaurantDriverNotificationClaim[]>;
  resolve?: (notificationId: string) => Promise<RestaurantDriverNotificationRecipient>;
  mark?: (input: {
    id: string;
    state: "sent" | "skipped" | "failed" | "blocked" | "processing";
    error?: string | null;
    providerMessageId?: string | null;
  }) => Promise<void>;
  sendTemplate?: (input: {
    companyId: string;
    driverPhone: string;
    purpose: string;
    language: string;
    restaurantDefaultLanguage?: string;
    params: Record<string, string>;
    notificationId?: string;
  }) => Promise<{ sent: boolean; reason?: string; messageId?: string | null }>;
  outboundAllowed?: () => boolean;
  notificationsEnabled?: (companyId: string) => Promise<boolean>;
  setTimeoutFn?: typeof setTimeout;
  clearTimeoutFn?: typeof clearTimeout;
  setIntervalFn?: typeof setInterval;
  clearIntervalFn?: typeof clearInterval;
  loggerInfo?: typeof logger.info;
  loggerError?: typeof logger.error;
};

export type RestaurantDriverNotificationTickResult = {
  processed: number;
  sent: number;
  skipped: number;
  failed: number;
  blocked: number;
};

export function isRestaurantDriverNotificationWorkerEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env.RESTAURANT_DRIVER_NOTIFY_WORKER_ENABLED;
  if (raw == null || raw.trim() === "") return true;
  return !["0", "false", "no", "off"].includes(raw.trim().toLowerCase());
}

export function resolveRestaurantDriverNotificationWorkerIntervalMs(env: NodeJS.ProcessEnv = process.env): number {
  return Math.max(15_000, Number(env.RESTAURANT_DRIVER_NOTIFY_WORKER_INTERVAL_MS ?? 15_000) || 15_000);
}

export function resolveRestaurantDriverNotificationWorkerLimit(env: NodeJS.ProcessEnv = process.env): number {
  return Math.max(1, Math.min(100, Number(env.RESTAURANT_DRIVER_NOTIFY_WORKER_LIMIT ?? 25) || 25));
}

async function defaultNotificationsEnabled(companyId: string): Promise<boolean> {
  const { getWebhookPlatform } = await import("../../platform/create-webhook-platform.js");
  const { data, error } = await getWebhookPlatform().client
    .from("restaurant_settings")
    .select("driver_notifications_enabled")
    .eq("company_id", companyId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data?.driver_notifications_enabled === true;
}

function templateParams(
  recipient: Extract<RestaurantDriverNotificationRecipient, { ok: true }>,
): Record<string, string> | null {
  return restaurantDriverNotificationTemplateParams({
    purpose: recipient.purpose,
    language: recipient.language,
    orderNumber: recipient.orderNumber,
    branchName: recipient.branchName,
    pickupAddress: recipient.pickupAddress,
    deliveryAddress: recipient.deliveryAddress,
    customerContact: recipient.customerContact,
    orderSummary: recipient.orderSummary,
    deliveryInstructions: recipient.deliveryInstructions,
  });
}

async function defaultClaim(limit: number): Promise<RestaurantDriverNotificationClaim[]> {
  const { getWebhookPlatform } = await import("../../platform/create-webhook-platform.js");
  const { data, error } = await getWebhookPlatform().client.rpc("restaurant_driver_notification_claim", {
    p_limit: limit,
  });
  if (error) throw new Error(error.message);
  if (!Array.isArray(data)) return [];
  return (data as RestaurantDriverNotificationClaim[]).map((row) => ({
    ...row,
    providerMessageId: row.providerMessageId ?? null,
    lastError: row.lastError ?? null,
  }));
}

async function defaultResolve(notificationId: string): Promise<RestaurantDriverNotificationRecipient> {
  const { getWebhookPlatform } = await import("../../platform/create-webhook-platform.js");
  const { data, error } = await getWebhookPlatform().client.rpc("restaurant_driver_notification_resolve", {
    p_notification_id: notificationId,
  });
  if (error) throw new Error(error.message);
  const row = (data ?? {}) as Record<string, unknown>;
  if (row.ok !== true) return { ok: false, reason: String(row.reason ?? "recipient_unknown") };
  return {
    ok: true,
    companyId: String(row.companyId ?? ""),
    driverId: String(row.driverId ?? ""),
    driverPhone: String(row.driverPhone ?? ""),
    purpose: String(row.purpose ?? ""),
    language: String(row.language ?? "en"),
    restaurantDefaultLanguage: String(row.restaurantDefaultLanguage ?? "en"),
    orderNumber: String(row.orderNumber ?? ""),
    branchName: String(row.branchName ?? ""),
    pickupAddress: String(row.pickupAddress ?? ""),
    deliveryAddress: String(row.deliveryAddress ?? ""),
    customerContact: String(row.customerContact ?? ""),
    orderSummary: String(row.orderSummary ?? ""),
    deliveryInstructions: String(row.deliveryInstructions ?? ""),
  };
}

async function defaultMark(input: {
  id: string;
  state: "sent" | "skipped" | "failed" | "blocked" | "processing";
  error?: string | null;
  providerMessageId?: string | null;
}): Promise<void> {
  const { getWebhookPlatform } = await import("../../platform/create-webhook-platform.js");
  const { error } = await getWebhookPlatform().client.rpc("restaurant_driver_notification_mark", {
    p_notification_id: input.id,
    p_state: input.state,
    p_error: input.error ?? null,
    p_provider_message_id: input.providerMessageId ?? null,
  });
  if (error) throw new Error(error.message);
}

async function defaultSendTemplate(input: {
  companyId: string;
  driverPhone: string;
  purpose: string;
  language: string;
  restaurantDefaultLanguage?: string;
  params: Record<string, string>;
  notificationId?: string;
}): Promise<{ sent: boolean; reason?: string; messageId?: string | null }> {
  if (!DRIVER_PURPOSES.has(input.purpose)) return { sent: false, reason: "unsupported_purpose" };
  const { assertLocalExternalOutboundAllowed } = await import("../../lib/local-outbound-guard.js");
  try {
    assertLocalExternalOutboundAllowed("restaurant-driver-notification");
  } catch {
    return { sent: false, reason: "local_outbound_blocked" };
  }
  const { getWebhookPlatform } = await import("../../platform/create-webhook-platform.js");
  const client = getWebhookPlatform().client;
  const {
    listCompanyWhatsAppTemplates,
    resolveApprovedCompanyWhatsAppTemplate,
  } = await import(
    "@login-app/lib/notifications/providers/whatsapp/services/whatsapp-company-templates.js"
  );
  const {
    metaLanguageCodeForNotificationLanguage,
    resolveApprovedNotificationLanguage,
    resolveNotificationLanguagePreference,
  } = await import(
    "@login-app/lib/notifications/providers/whatsapp/services/whatsapp-notification-language.js"
  );
  const { renderPurposeTemplateText } = await import(
    "@login-app/lib/notifications/providers/whatsapp/templates/whatsapp-purpose-templates.js"
  );
  const { getActiveWhatsAppProvider } = await import("../evolution-whatsapp/evolution-whatsapp-service.js");
  const activeProvider = await getActiveWhatsAppProvider(client, input.companyId);

  const { resolveWhatsAppSenderPhoneE164 } = await import("@workspace/ai-tool-router");
  const phone = resolveWhatsAppSenderPhoneE164(input.driverPhone) ?? input.driverPhone;
  const normalizedPhone = normalizeDriverWhatsAppPhone(phone);
  if (!normalizedPhone) return { sent: false, reason: "invalid_driver_whatsapp" };

  const { resolveWhatsAppProviderTransport } = await import("../../platform/resolve-whatsapp-provider-transport.js");
  const { WhatsAppRenderer } = await import(
    "@login-app/lib/notifications/providers/whatsapp/renderer/whatsapp-renderer"
  );
  const { createWhatsAppProvider } = await import(
    "@login-app/lib/notifications/providers/whatsapp/services/whatsapp-provider"
  );
  const { createWhatsAppMessagesCommercialPort } = await import(
    "../../platform/whatsapp-messages-commercial-adapter.js"
  );
  const i18next = (await import("i18next")).default;
  const transport = await resolveWhatsAppProviderTransport(client, input.companyId, undefined, {
    workflowKey: "notification",
  });

  if (activeProvider === "evolution_api") {
    if (input.notificationId) {
      await defaultMark({ id: input.notificationId, state: "processing", error: RESTAURANT_PROVIDER_SEND_STARTED });
    }
    const language = resolveNotificationLanguagePreference({
      preferredLanguage: input.language,
      restaurantDefaultLanguage: input.restaurantDefaultLanguage,
    })[0] ?? "en";
    const renderer = WhatsAppRenderer.fromI18n(i18next.getFixedT(language, "common"));
    const provider = createWhatsAppProvider(client, transport, renderer, {
      whatsappMessagesCommercial: createWhatsAppMessagesCommercialPort(client),
    });
    try {
      const result = await provider.sendPurposeTemplate(
        input.companyId,
        normalizedPhone,
        input.purpose as WhatsAppMessagePurpose,
        input.params,
        {
          languageCode: metaLanguageCodeForNotificationLanguage(language),
          freeformText: renderPurposeTemplateText(input.purpose as WhatsAppMessagePurpose, language, input.params),
        },
      );
      return { sent: true, messageId: result.messageId ?? null };
    } catch (error) {
      const reason = error instanceof Error ? error.message : "send_failed";
      const safe = reason.replace(/(api[_-]?key|hmac|secret|token|password|bearer)\s*[:=]?\s*\S+/gi, "redacted").slice(0, 180);
      if (/timeout|network|econn|socket|fetch failed|aborted/i.test(safe)) {
        return { sent: false, reason: RESTAURANT_PROVIDER_ACCEPTANCE_UNKNOWN };
      }
      return { sent: false, reason: safe || "send_failed" };
    }
  }

  if (activeProvider !== "meta_cloud") return { sent: false, reason: "whatsapp_provider_unavailable" };

  const templates = await listCompanyWhatsAppTemplates(client, input.companyId);
  const approvedLanguages = templates
    .filter((row) => row.purposeKey === input.purpose && row.metaStatus === "APPROVED")
    .map((row) => row.languageCode);
  const language = resolveApprovedNotificationLanguage({
    preferredLanguage: input.language,
    restaurantDefaultLanguage: input.restaurantDefaultLanguage,
    approvedLanguages,
  });
  if (!language) {
    const { classifyRestaurantTemplateSendStatus, restaurantTemplateStatusForLanguage } = await import(
      "../restaurant-notifications/restaurant-notification-template-status.js"
    );
    const preferredLanguage =
      resolveNotificationLanguagePreference({
        preferredLanguage: input.language,
        restaurantDefaultLanguage: input.restaurantDefaultLanguage,
      })[0] ?? "en";
    const preferred = metaLanguageCodeForNotificationLanguage(preferredLanguage);
    const decision = classifyRestaurantTemplateSendStatus(
      restaurantTemplateStatusForLanguage(templates, input.purpose, preferred),
    );
    return { sent: false, reason: decision.reason ?? "template_not_approved" };
  }
  const languageCode = metaLanguageCodeForNotificationLanguage(language);
  const template = await resolveApprovedCompanyWhatsAppTemplate(client, {
    companyId: input.companyId,
    purpose: input.purpose as WhatsAppMessagePurpose,
    languageCode,
  });
  if (!template) return { sent: false, reason: "template_not_approved" };
  if (input.notificationId) {
    await defaultMark({ id: input.notificationId, state: "processing", error: RESTAURANT_PROVIDER_SEND_STARTED });
  }

  const renderer = WhatsAppRenderer.fromI18n(i18next.getFixedT(language, "common"));
  const provider = createWhatsAppProvider(client, transport, renderer, {
    whatsappMessagesCommercial: createWhatsAppMessagesCommercialPort(client),
  });
  try {
    const result = await provider.sendPurposeTemplate(
      input.companyId,
      normalizedPhone,
      input.purpose as WhatsAppMessagePurpose,
      input.params,
      { languageCode },
    );
    if (input.notificationId) {
      try {
        await client
          .from("restaurant_driver_notifications")
          .update({
            template_name: template.metaTemplateName,
            template_language: languageCode,
            recipient: normalizedPhone,
            delivery_status: "sent",
          })
          .eq("id", input.notificationId)
          .eq("company_id", input.companyId);
      } catch {
        // Provider accepted the message. Metadata failure must not resend.
      }
    }
    return { sent: true, messageId: result.messageId ?? null };
  } catch (error) {
    const reason = error instanceof Error ? error.message : "send_failed";
    const safe = reason.replace(/(api[_-]?key|hmac|secret|token|password|bearer)\s*[:=]?\s*\S+/gi, "redacted").slice(0, 180);
    if (/timeout|network|econn|socket|fetch failed|aborted/i.test(safe)) {
      return { sent: false, reason: RESTAURANT_PROVIDER_ACCEPTANCE_UNKNOWN };
    }
    return { sent: false, reason: safe || "send_failed" };
  }
}

export async function processRestaurantDriverNotifications(
  limit: number,
  deps: RestaurantDriverNotificationWorkerDeps = {},
): Promise<RestaurantDriverNotificationTickResult> {
  const claim = deps.claim ?? defaultClaim;
  const resolve = deps.resolve ?? defaultResolve;
  const mark = deps.mark ?? defaultMark;
  const sendTemplate = deps.sendTemplate ?? defaultSendTemplate;
  const outboundAllowed = deps.outboundAllowed ?? isLocalExternalOutboundPermitted;
  const notificationsEnabled = deps.notificationsEnabled ?? defaultNotificationsEnabled;
  const result: RestaurantDriverNotificationTickResult = {
    processed: 0,
    sent: 0,
    skipped: 0,
    failed: 0,
    blocked: 0,
  };

  const rows = await claim(limit);
  for (const row of rows) {
    result.processed += 1;
    let providerSendStarted = false;
    try {
      if (row.providerMessageId) {
        await mark({ id: row.id, state: "sent", providerMessageId: row.providerMessageId });
        result.sent += 1;
        continue;
      }
      if (restaurantProviderAcceptanceAmbiguous(row.lastError)) {
        await mark({ id: row.id, state: "blocked", error: RESTAURANT_PROVIDER_ACCEPTANCE_UNKNOWN });
        result.blocked += 1;
        continue;
      }
      const recipient = await resolve(row.id);
      if (!recipient.ok) {
        await mark({ id: row.id, state: "skipped", error: recipient.reason });
        result.skipped += 1;
        continue;
      }
      if (recipient.companyId !== row.companyId || recipient.driverId !== row.driverId) {
        await mark({ id: row.id, state: "skipped", error: "company_mismatch" });
        result.skipped += 1;
        continue;
      }
      if (!(await notificationsEnabled(row.companyId))) {
        await mark({ id: row.id, state: "skipped", error: "notifications_disabled" });
        result.skipped += 1;
        continue;
      }
      if (!outboundAllowed()) {
        await mark({ id: row.id, state: "blocked", error: "local_outbound_blocked" });
        result.blocked += 1;
        continue;
      }
      const params = templateParams(recipient);
      if (!params) {
        await mark({ id: row.id, state: "skipped", error: "missing_template_params" });
        result.skipped += 1;
        continue;
      }
      providerSendStarted = true;
      const sent = await sendTemplate({
        companyId: recipient.companyId,
        driverPhone: recipient.driverPhone,
        purpose: recipient.purpose,
        language: recipient.language || row.language,
        restaurantDefaultLanguage: recipient.restaurantDefaultLanguage,
        params,
        notificationId: row.id,
      });
      if (sent.sent) {
        try {
          await mark({
            id: row.id,
            state: "processing",
            error: "provider_accepted_pending_ledger",
            providerMessageId: sent.messageId ?? null,
          });
        } catch {
          // Final sent mark below remains the confirmation path.
        }
        try {
          await mark({ id: row.id, state: "sent", providerMessageId: sent.messageId ?? null });
        } catch {
          try {
            await mark({
              id: row.id,
              state: "sent",
              error: "provider_accepted_ledger_unconfirmed",
              providerMessageId: sent.messageId ?? null,
            });
          } catch {
            // Provider accepted. Claim finalizes accepted rows and must not resend.
          }
        }
        result.sent += 1;
      } else if (sent.reason === "local_outbound_blocked") {
        await mark({ id: row.id, state: "blocked", error: "local_outbound_blocked" });
        result.blocked += 1;
      } else if (sent.reason === RESTAURANT_PROVIDER_ACCEPTANCE_UNKNOWN) {
        await mark({ id: row.id, state: "blocked", error: RESTAURANT_PROVIDER_ACCEPTANCE_UNKNOWN });
        result.blocked += 1;
      } else if (
        sent.reason === "send_failed"
        || sent.reason === "template_pending"
        || sent.reason === "template_not_ready"
        || (sent.reason && !["template_not_approved", "local_outbound_blocked", "unsupported_purpose", "invalid_driver_whatsapp", "whatsapp_provider_unavailable"].includes(sent.reason))
      ) {
        const blocked = sent.reason === "template_pending" || sent.reason === "template_not_ready";
        await mark({
          id: row.id,
          state: blocked ? "blocked" : "failed",
          error: sent.reason,
        });
        if (blocked) result.blocked += 1;
        else result.failed += 1;
      } else {
        await mark({ id: row.id, state: "skipped", error: sent.reason ?? "template_not_approved" });
        result.skipped += 1;
      }
    } catch (error) {
      if (providerSendStarted) {
        await mark({ id: row.id, state: "blocked", error: RESTAURANT_PROVIDER_ACCEPTANCE_UNKNOWN });
        result.blocked += 1;
        continue;
      }
      const message = error instanceof Error ? error.message : "send_failed";
      await mark({
        id: row.id,
        state: "failed",
        error: message.replace(/(api[_-]?key|hmac|secret|token|password)/gi, "redacted").slice(0, 180),
      });
      result.failed += 1;
    }
  }
  return result;
}

export function startRestaurantDriverNotificationWorker(
  deps: RestaurantDriverNotificationWorkerDeps = {},
): { stop: () => void } | null {
  if (!isRestaurantDriverNotificationWorkerEnabled()) {
    logger.info("Restaurant driver notification worker disabled");
    return null;
  }

  const intervalMs = resolveRestaurantDriverNotificationWorkerIntervalMs();
  const limit = resolveRestaurantDriverNotificationWorkerLimit();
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
      const tickResult = await processRestaurantDriverNotifications(limit, deps);
      logInfo(
        { event: "restaurant.driver.notify.tick", ...tickResult, intervalMs, limit },
        "Restaurant driver notification tick completed",
      );
    } catch (error) {
      logError(
        {
          err: error instanceof Error ? { message: error.message, name: error.name } : error,
          event: "restaurant.driver.notify.error",
        },
        "Restaurant driver notification tick failed",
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

  return {
    stop: () => {
      stopped = true;
      if (startTimer) clearTimeoutFn(startTimer);
      if (intervalId) clearIntervalFn(intervalId);
    },
  };
}
