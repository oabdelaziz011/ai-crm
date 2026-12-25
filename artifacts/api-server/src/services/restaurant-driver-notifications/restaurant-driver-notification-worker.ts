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

const DRIVER_PURPOSES = new Set([
  "restaurant_driver_assigned",
  "restaurant_driver_ready_for_pickup",
  "restaurant_driver_trip_started",
  "restaurant_driver_delivery_completed",
]);

export type RestaurantDriverNotificationClaim = {
  id: string;
  companyId: string;
  orderId: string;
  assignmentId: string;
  driverId: string;
  eventKey: string;
  language: string;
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
    state: "sent" | "skipped" | "failed" | "blocked";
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
  return Array.isArray(data) ? (data as RestaurantDriverNotificationClaim[]) : [];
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
  state: "sent" | "skipped" | "failed" | "blocked";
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
}): Promise<{ sent: boolean; reason?: string; messageId?: string | null }> {
  if (!DRIVER_PURPOSES.has(input.purpose)) return { sent: false, reason: "template_not_approved" };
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
  if (!/^\+[1-9][0-9]{7,14}$/.test(phone)) return { sent: false, reason: "invalid_driver_whatsapp" };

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
    const language = resolveNotificationLanguagePreference({
      preferredLanguage: input.language,
      restaurantDefaultLanguage: input.restaurantDefaultLanguage,
    })[0] ?? "en";
    const renderer = WhatsAppRenderer.fromI18n(i18next.getFixedT(language, "common"));
    const provider = createWhatsAppProvider(client, transport, renderer, {
      whatsappMessagesCommercial: createWhatsAppMessagesCommercialPort(client),
    });
    const result = await provider.sendPurposeTemplate(
      input.companyId,
      phone,
      input.purpose as WhatsAppMessagePurpose,
      input.params,
      {
        languageCode: metaLanguageCodeForNotificationLanguage(language),
        freeformText: renderPurposeTemplateText(input.purpose as WhatsAppMessagePurpose, language, input.params),
      },
    );
    return { sent: true, messageId: result.messageId ?? null };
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
  if (!language) return { sent: false, reason: "template_not_approved" };
  const languageCode = metaLanguageCodeForNotificationLanguage(language);
  const template = await resolveApprovedCompanyWhatsAppTemplate(client, {
    companyId: input.companyId,
    purpose: input.purpose as WhatsAppMessagePurpose,
    languageCode,
  });
  if (!template) return { sent: false, reason: "template_not_approved" };

  const renderer = WhatsAppRenderer.fromI18n(i18next.getFixedT(language, "common"));
  const provider = createWhatsAppProvider(client, transport, renderer, {
    whatsappMessagesCommercial: createWhatsAppMessagesCommercialPort(client),
  });
  const result = await provider.sendPurposeTemplate(
    input.companyId,
    phone,
    input.purpose as WhatsAppMessagePurpose,
    input.params,
    { languageCode },
  );
  return { sent: true, messageId: result.messageId ?? null };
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
    try {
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
      const sent = await sendTemplate({
        companyId: recipient.companyId,
        driverPhone: recipient.driverPhone,
        purpose: recipient.purpose,
        language: recipient.language || row.language,
        restaurantDefaultLanguage: recipient.restaurantDefaultLanguage,
        params,
      });
      if (sent.sent) {
        await mark({ id: row.id, state: "sent", providerMessageId: sent.messageId ?? null });
        result.sent += 1;
      } else if (sent.reason === "local_outbound_blocked") {
        await mark({ id: row.id, state: "blocked", error: "local_outbound_blocked" });
        result.blocked += 1;
      } else if (sent.reason === "send_failed") {
        await mark({ id: row.id, state: "failed", error: "send_failed" });
        result.failed += 1;
      } else {
        await mark({ id: row.id, state: "skipped", error: sent.reason ?? "template_not_approved" });
        result.skipped += 1;
      }
    } catch (error) {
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
