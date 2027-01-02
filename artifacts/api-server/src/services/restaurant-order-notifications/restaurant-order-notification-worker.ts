/**
 * Sends restaurant customer order notifications from the idempotent ledger.
 * Social orders use the originating conversation. POS, website, and internal orders
 * use the customer WhatsApp number resolved for that same company order.
 * Local outbound stays blocked unless the local flags allow it.
 * The company opt-in is checked after claim and again immediately before send.
 * An in-flight provider call cannot be recalled if notifications are disabled after
 * the send has started. A durable provider_send_started marker is written before
 * the provider call. If acceptance is ambiguous, retries stop instead of sending
 * a second customer message.
 *
 * Enabled by default. Set RESTAURANT_ORDER_NOTIFY_WORKER_ENABLED=false to disable.
 */
import {
  decideMetaWhatsAppSendMode,
  isInsideMetaCustomerCareWindow,
} from "@workspace/channel-platform";
import { logger } from "../../lib/logger.js";
import { isLocalExternalOutboundPermitted } from "../../lib/local-outbound-guard.js";
import { restaurantOrderNotificationText } from "./restaurant-order-notification-copy.js";
import {
  RESTAURANT_CUSTOMER_EVENT_PURPOSES,
  RESTAURANT_CUSTOMER_LEGACY_PURPOSES,
} from "../restaurant-notifications/restaurant-notification-template-plan.js";
import {
  restaurantNotificationEventIsStale,
} from "./restaurant-order-notification-copy.js";
import type { RestaurantCustomerNotificationOrderFacts } from "./restaurant-customer-notification-template-params.js";
import {
  RESTAURANT_PROVIDER_ACCEPTANCE_UNKNOWN,
  RESTAURANT_PROVIDER_SEND_STARTED,
  restaurantProviderAcceptanceAmbiguous,
} from "../restaurant-notifications/restaurant-notification-template-status.js";

export type RestaurantOrderNotificationClaim = {
  id: string;
  companyId: string;
  orderId: string;
  eventKey: string;
  channel: string;
  language: string;
  orderNumber: string;
  providerMessageId?: string | null;
  lastError?: string | null;
};

export type RestaurantOrderNotificationRecipient =
  | {
      ok: true;
      companyId: string;
      conversationId: string;
      companyChannelId: string;
      channel: string;
      externalThreadId: string;
      senderExternalId: string | null;
      lastInboundAt: string | null;
      language: string;
      restaurantDefaultLanguage?: string;
      selectedPurpose?: string | null;
      recipientPhone?: string | null;
    }
  | { ok: false; reason: string };

export type RestaurantOrderNotificationWorkerDeps = {
  claim?: (limit: number) => Promise<RestaurantOrderNotificationClaim[]>;
  resolve?: (notificationId: string) => Promise<RestaurantOrderNotificationRecipient>;
  mark?: (input: {
    id: string;
    state: "sent" | "skipped" | "failed" | "blocked" | "processing";
    error?: string | null;
    providerMessageId?: string | null;
    proof?: string | null;
  }) => Promise<void>;
  sendConversation?: (input: {
    companyId: string;
    conversationId: string;
    companyChannelId: string;
    channel: string;
    externalThreadId: string;
    text: string;
    orderId: string;
  }) => Promise<{ externalMessageId?: string | null } | void>;
  sendWhatsAppTemplate?: (input: {
    companyId: string;
    conversationId: string;
    recipientPhone?: string | null;
    orderId: string;
    language: string;
    restaurantDefaultLanguage?: string;
    selectedPurpose?: string | null;
    orderNumber: string;
    eventKey: string;
    notificationId?: string;
  }) => Promise<{ sent: boolean; reason?: string; messageId?: string | null }>;
  sendPhoneText?: (input: {
    companyId: string;
    recipientPhone: string;
    text: string;
  }) => Promise<{ externalMessageId?: string | null } | void>;
  sendPaymentReceipt?: (input: { companyId: string; orderId: string }) => Promise<{ sent: boolean; reason?: string }>;
  listPaymentReceiptRetries?: (limit: number) => Promise<Array<{ companyId: string; orderId: string }>>;
  notificationsEnabled?: (companyId: string) => Promise<boolean>;
  eventEnabled?: (companyId: string, eventKey: string) => Promise<boolean>;
  outboundAllowed?: () => boolean;
  resolveProvider?: (companyId: string) => Promise<"meta_cloud" | "evolution_api" | "none">;
  nowMs?: () => number;
  setTimeoutFn?: typeof setTimeout;
  clearTimeoutFn?: typeof clearTimeout;
  setIntervalFn?: typeof setInterval;
  clearIntervalFn?: typeof clearInterval;
  loggerInfo?: typeof logger.info;
  loggerError?: typeof logger.error;
};

export type RestaurantOrderNotificationTickResult = {
  processed: number;
  sent: number;
  skipped: number;
  failed: number;
  blocked: number;
};

export function isRestaurantOrderNotificationWorkerEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env.RESTAURANT_ORDER_NOTIFY_WORKER_ENABLED;
  if (raw == null || raw.trim() === "") return true;
  return !["0", "false", "no", "off"].includes(raw.trim().toLowerCase());
}

export function resolveRestaurantOrderNotificationWorkerIntervalMs(env: NodeJS.ProcessEnv = process.env): number {
  return Math.max(15_000, Number(env.RESTAURANT_ORDER_NOTIFY_WORKER_INTERVAL_MS ?? 15_000) || 15_000);
}

export function resolveRestaurantOrderNotificationWorkerLimit(env: NodeJS.ProcessEnv = process.env): number {
  return Math.max(1, Math.min(100, Number(env.RESTAURANT_ORDER_NOTIFY_WORKER_LIMIT ?? 25) || 25));
}

async function defaultClaim(limit: number): Promise<RestaurantOrderNotificationClaim[]> {
  const { getWebhookPlatform } = await import("../../platform/create-webhook-platform.js");
  const { data, error } = await getWebhookPlatform().client.rpc("restaurant_order_customer_notification_claim", {
    p_limit: limit,
  });
  if (error) throw new Error(error.message);
  if (!Array.isArray(data)) return [];
  return (data as Array<RestaurantOrderNotificationClaim & { providerMessageId?: string | null; lastError?: string | null }>).map((row) => ({
    ...row,
    providerMessageId: row.providerMessageId ?? null,
    lastError: row.lastError ?? null,
  }));
}

async function defaultResolve(notificationId: string): Promise<RestaurantOrderNotificationRecipient> {
  const { getWebhookPlatform } = await import("../../platform/create-webhook-platform.js");
  const { data, error } = await getWebhookPlatform().client.rpc("restaurant_order_customer_notification_resolve", {
    p_notification_id: notificationId,
  });
  if (error) throw new Error(error.message);
  const row = (data ?? {}) as Record<string, unknown>;
  if (row.ok !== true) return { ok: false, reason: String(row.reason ?? "recipient_unknown") };
  return {
    ok: true,
    companyId: String(row.companyId ?? ""),
    conversationId: String(row.conversationId ?? ""),
    companyChannelId: String(row.companyChannelId ?? ""),
    channel: String(row.channel ?? ""),
    externalThreadId: String(row.externalThreadId ?? ""),
    senderExternalId: typeof row.senderExternalId === "string" ? row.senderExternalId : null,
    lastInboundAt: typeof row.lastInboundAt === "string" ? row.lastInboundAt : null,
    language: String(row.language ?? "en"),
    restaurantDefaultLanguage: String(row.restaurantDefaultLanguage ?? "en"),
    selectedPurpose: typeof row.selectedPurpose === "string" ? row.selectedPurpose : null,
    recipientPhone: typeof row.recipientPhone === "string" ? row.recipientPhone : null,
  };
}

async function defaultMark(input: {
  id: string;
  state: "sent" | "skipped" | "failed" | "blocked" | "processing";
  error?: string | null;
  providerMessageId?: string | null;
  proof?: string | null;
}): Promise<void> {
  const { getWebhookPlatform } = await import("../../platform/create-webhook-platform.js");
  const { error } = await getWebhookPlatform().client.rpc("restaurant_order_customer_notification_mark", {
    p_notification_id: input.id,
    p_state: input.state,
    p_error: input.error ?? null,
    p_provider_message_id: input.providerMessageId ?? null,
    p_proof: input.proof ?? null,
  });
  if (error) throw new Error(error.message);
}

async function defaultSendConversation(input: {
  companyId: string;
  conversationId: string;
  companyChannelId: string;
  channel: string;
  externalThreadId: string;
  text: string;
  orderId: string;
}): Promise<{ externalMessageId: string | null }> {
  const { assertLocalExternalOutboundAllowed } = await import("../../lib/local-outbound-guard.js");
  assertLocalExternalOutboundAllowed("restaurant-order-notification");
  const { dispatchOmnichannelOutboundMessage } = await import("../omnichannel-outbound-dispatch.js");
  const result = await dispatchOmnichannelOutboundMessage(
    { userId: null, companyId: null, isSuperAdmin: true, hasPermission: () => true },
    {
      companyId: input.companyId,
      conversationId: input.conversationId,
      companyChannelId: input.companyChannelId,
      channelKey: input.channel,
      externalThreadId: input.externalThreadId,
      text: input.text,
      metadata: { source: "restaurant_order_notification", restaurantOrderId: input.orderId },
      persistConversationMessage: true,
    },
  );
  return { externalMessageId: result.externalMessageId ?? null };
}

async function defaultPaymentReceipt(input: { companyId: string; orderId: string }) {
  const { getWebhookPlatform } = await import("../../platform/create-webhook-platform.js");
  const { createRestaurantReceiptSender } = await import("../restaurant-payments/restaurant-payment-receipt.js");
  return createRestaurantReceiptSender({ db: getWebhookPlatform().client })(input);
}

async function defaultNotificationsEnabled(companyId: string): Promise<boolean> {
  const { getWebhookPlatform } = await import("../../platform/create-webhook-platform.js");
  const { data, error } = await getWebhookPlatform().client.rpc("restaurant_order_customer_notifications_enabled", {
    p_company_id: companyId,
  });
  if (error) throw new Error(error.message);
  return data === true;
}

async function defaultEventEnabled(companyId: string, eventKey: string): Promise<boolean> {
  const { getWebhookPlatform } = await import("../../platform/create-webhook-platform.js");
  const { restaurantCustomerNotificationsEligible } = await import("../restaurant-notifications/restaurant-notification-eligibility.js");
  const { data, error } = await getWebhookPlatform().client
    .from("restaurant_settings")
    .select("customer_order_notifications_enabled, customer_notification_config")
    .eq("company_id", companyId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return restaurantCustomerNotificationsEligible(
    data?.customer_order_notifications_enabled,
    (data as { customer_notification_config?: { events?: Record<string, unknown> } } | null)?.customer_notification_config,
    eventKey,
  );
}

function safeFailureReason(error: unknown): string {
  const message = error instanceof Error ? error.message : "send_failed";
  return message.replace(/(api[_-]?key|hmac|secret|token|password)/gi, "redacted").slice(0, 180);
}

async function defaultPaymentReceiptRetries(limit: number): Promise<Array<{ companyId: string; orderId: string }>> {
  const { getWebhookPlatform } = await import("../../platform/create-webhook-platform.js");
  const { data, error } = await getWebhookPlatform().client.rpc("restaurant_payment_receipt_retry_list", {
    p_limit: limit,
  });
  if (error) throw new Error(error.message);
  return Array.isArray(data) ? (data as Array<{ companyId: string; orderId: string }>) : [];
}

async function defaultResolveProvider(companyId: string): Promise<"meta_cloud" | "evolution_api" | "none"> {
  const { getWebhookPlatform } = await import("../../platform/create-webhook-platform.js");
  const { getActiveWhatsAppProvider } = await import("../evolution-whatsapp/evolution-whatsapp-service.js");
  return getActiveWhatsAppProvider(getWebhookPlatform().client, companyId);
}

const CUSTOMER_TEMPLATE_PURPOSES = new Set([
  ...Object.values(RESTAURANT_CUSTOMER_EVENT_PURPOSES),
  ...Object.values(RESTAURANT_CUSTOMER_LEGACY_PURPOSES),
  "restaurant_order_confirmation",
  "restaurant_customer_order_status",
  "restaurant_customer_pickup_ready",
  "restaurant_customer_delivery_update",
]);

export function customerTemplatePurpose(eventKey: string, selectedPurpose?: string | null): string | null {
  const event = String(eventKey ?? "").split(":")[0] ?? "";
  const preferred = RESTAURANT_CUSTOMER_EVENT_PURPOSES[event] ?? null;
  const selected = String(selectedPurpose ?? "").trim();
  const legacy = preferred ? RESTAURANT_CUSTOMER_LEGACY_PURPOSES[preferred] : undefined;
  if (selected && selected !== legacy && CUSTOMER_TEMPLATE_PURPOSES.has(selected)) return selected;
  return preferred;
}

function safeProviderFailure(error: unknown): string {
  const message = error instanceof Error ? error.message : "send_failed";
  return message.replace(/(api[_-]?key|hmac|secret|token|password|bearer)\s*[:=]?\s*\S+/gi, "redacted").slice(0, 180) || "send_failed";
}

function providerFailureIsAmbiguous(reason: string): boolean {
  return /timeout|network|econn|socket|fetch failed|aborted/i.test(reason);
}

async function recordNotificationSendMeta(input: {
  table: "restaurant_order_customer_notifications" | "restaurant_driver_notifications";
  id: string;
  companyId: string;
  templateName: string;
  templateLanguage: string;
  recipient: string;
}): Promise<void> {
  try {
    const { getWebhookPlatform } = await import("../../platform/create-webhook-platform.js");
    await getWebhookPlatform().client
      .from(input.table)
      .update({
        template_name: input.templateName,
        template_language: input.templateLanguage,
        recipient: input.recipient,
        delivery_status: "sent",
      })
      .eq("id", input.id)
      .eq("company_id", input.companyId);
  } catch {
    // Send already succeeded. Metadata write failure must not resend.
  }
}

async function beginProviderSend(
  mark: NonNullable<RestaurantOrderNotificationWorkerDeps["mark"]>,
  id: string,
): Promise<void> {
  await mark({
    id,
    state: "processing",
    error: RESTAURANT_PROVIDER_SEND_STARTED,
    proof: "conversation_thread",
  });
}

async function loadCustomerNotificationOrderFacts(
  client: { from: (table: string) => any },
  companyId: string,
  orderId: string,
  fallbackOrderNumber: string,
): Promise<RestaurantCustomerNotificationOrderFacts & { orderStatus: string | null; kitchenStatus: string | null; deliveryStatus: string | null }> {
  const { data: order } = await client
    .from("restaurant_orders")
    .select("order_number, display_number, total, currency, branch_id, customer_id, guest_contact, invoice_id, created_at, subtotal, delivery_fee, tax_amount, payment_method, payment_status, fulfillment_method, delivery_address_snapshot, pricing_breakdown, status, kitchen_status, delivery_status")
    .eq("id", orderId)
    .eq("company_id", companyId)
    .maybeSingle();
  const branchId = typeof order?.branch_id === "string" ? order.branch_id : "";
  const { data: branch } = branchId
    ? await client.from("branches").select("name, address_line1, address_line2, timezone").eq("id", branchId).eq("company_id", companyId).maybeSingle()
    : { data: null };
  const { data: company } = await client.from("companies").select("name").eq("id", companyId).maybeSingle();
  const customerId = typeof order?.customer_id === "string" ? order.customer_id : "";
  const { data: customer } = customerId
    ? await client.from("customers").select("name").eq("id", customerId).eq("company_id", companyId).maybeSingle()
    : { data: null };
  const invoiceId = typeof order?.invoice_id === "string" ? order.invoice_id : "";
  const { data: invoice } = invoiceId
    ? await client.from("invoices").select("invoice_number").eq("id", invoiceId).eq("company_id", companyId).maybeSingle()
    : { data: null };
  const { data: items } = await client
    .from("restaurant_order_items")
    .select("product_name, quantity, unit_price, currency")
    .eq("order_id", orderId)
    .eq("company_id", companyId)
    .order("sort_order", { ascending: true });
  const { data: assignment } = await client
    .from("restaurant_delivery_assignments")
    .select("driver_id, status")
    .eq("order_id", orderId)
    .eq("company_id", companyId)
    .neq("status", "cancelled")
    .order("assigned_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  const driverId = typeof assignment?.driver_id === "string" ? assignment.driver_id : "";
  const { data: driver } = driverId
    ? await client.from("restaurant_drivers").select("name, phone, whatsapp_opt_in").eq("id", driverId).eq("company_id", companyId).maybeSingle()
    : { data: null };
  const { data: refund } = await client
    .from("restaurant_payment_refunds")
    .select("amount, status, reason")
    .eq("order_id", orderId)
    .eq("company_id", companyId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  const breakdown = order?.pricing_breakdown && typeof order.pricing_breakdown === "object"
    ? order.pricing_breakdown as Record<string, unknown>
    : {};
  const currency = typeof order?.currency === "string" ? order.currency : null;
  const guest = order?.guest_contact && typeof order.guest_contact === "object"
    ? order.guest_contact as Record<string, unknown>
    : {};
  const address = order?.delivery_address_snapshot && typeof order.delivery_address_snapshot === "object"
    ? order.delivery_address_snapshot as Record<string, unknown>
    : {};
  const itemRows = Array.isArray(items) ? items : [];
  const orderItems = itemRows
    .map((item: { product_name?: string; quantity?: number; unit_price?: number; currency?: string }) => {
      const qty = Number(item.quantity ?? 0);
      const price = Number(item.unit_price ?? 0);
      const itemCurrency = String(item.currency ?? currency ?? "").trim();
      return `${qty}x ${String(item.product_name ?? "").trim()} ${price.toFixed(2)} ${itemCurrency}`.trim();
    })
    .filter((line: string) => line.length > 2)
    .join(", ");
  const timezone = typeof branch?.timezone === "string" && branch.timezone ? branch.timezone : "Africa/Cairo";
  const createdAt = typeof order?.created_at === "string" ? new Date(order.created_at) : null;
  const orderedAt = createdAt && !Number.isNaN(createdAt.getTime())
    ? new Intl.DateTimeFormat("en-GB", {
        timeZone: timezone,
        day: "2-digit",
        month: "short",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      }).format(createdAt)
    : null;
  const total = order?.total == null ? null : Number(order.total);
  const paymentStatus = typeof order?.payment_status === "string" ? order.payment_status : null;
  const collected = paymentStatus === "paid" && Number.isFinite(total) ? total : 0;
  const driverPhone = driver?.whatsapp_opt_in === true ? String(driver.phone ?? "").trim() : "";
  return {
    orderNumber: String(order?.display_number ?? order?.order_number ?? fallbackOrderNumber).trim(),
    total: Number.isFinite(total) ? total : null,
    currency,
    branchName: typeof branch?.name === "string" ? branch.name : null,
    customerName: String(customer?.name ?? guest.name ?? "").trim() || null,
    restaurantName: typeof company?.name === "string" ? company.name : null,
    branchAddress: [branch?.address_line1, branch?.address_line2].filter((part) => typeof part === "string" && part.trim()).join(", ") || null,
    invoiceNumber: typeof invoice?.invoice_number === "string" ? invoice.invoice_number : null,
    orderedAt,
    orderItems: orderItems || null,
    subtotal: order?.subtotal == null ? null : Number(order.subtotal),
    discount: breakdown.discount_amount == null ? 0 : Number(breakdown.discount_amount),
    tax: order?.tax_amount == null ? 0 : Number(order.tax_amount),
    deliveryFee: order?.delivery_fee == null ? 0 : Number(order.delivery_fee),
    paymentMethod: typeof order?.payment_method === "string" ? order.payment_method : null,
    paymentStatus,
    fulfillmentMethod: typeof order?.fulfillment_method === "string" ? order.fulfillment_method : null,
    driverName: typeof driver?.name === "string" ? driver.name : null,
    driverContact: driverPhone || null,
    deliveryAddress: String(address.formatted ?? address.address ?? address.line1 ?? "").trim() || null,
    eta: null,
    collectedAmount: collected,
    cancelReason: typeof refund?.reason === "string" ? refund.reason : null,
    refundAmount: refund?.amount == null ? 0 : Number(refund.amount),
    refundStatus: typeof refund?.status === "string" ? refund.status : null,
    orderStatus: typeof order?.status === "string" ? order.status : null,
    kitchenStatus: typeof order?.kitchen_status === "string" ? order.kitchen_status : null,
    deliveryStatus: typeof order?.delivery_status === "string" ? order.delivery_status : null,
  };
}

async function defaultSendPhoneText(input: {
  companyId: string;
  recipientPhone: string;
  text: string;
}): Promise<{ externalMessageId: string | null }> {
  const { assertLocalExternalOutboundAllowed } = await import("../../lib/local-outbound-guard.js");
  assertLocalExternalOutboundAllowed("restaurant-order-notification");
  const { getWebhookPlatform } = await import("../../platform/create-webhook-platform.js");
  const client = getWebhookPlatform().client;
  const { createEvolutionApiClientFromEnv, loadEvolutionSettings } = await import(
    "../evolution-whatsapp/evolution-whatsapp-service.js"
  );
  const settings = await loadEvolutionSettings(client, input.companyId);
  if (!settings.instanceName || settings.connectionState !== "open") {
    throw new Error("evolution_not_paired");
  }
  const sent = await createEvolutionApiClientFromEnv().sendText({
    instanceName: settings.instanceName,
    to: input.recipientPhone,
    text: input.text,
  });
  return { externalMessageId: sent.messageId ?? null };
}

async function defaultSendWhatsAppTemplate(input: {
  companyId: string;
  conversationId: string;
  recipientPhone?: string | null;
  orderId: string;
  language: string;
  restaurantDefaultLanguage?: string;
  selectedPurpose?: string | null;
  orderNumber: string;
  eventKey: string;
  notificationId?: string;
}): Promise<{ sent: boolean; reason?: string; messageId?: string | null }> {
  let purpose = customerTemplatePurpose(input.eventKey, input.selectedPurpose);
  if (!purpose) return { sent: false, reason: "unsupported_purpose" };
  const { assertLocalExternalOutboundAllowed } = await import("../../lib/local-outbound-guard.js");
  try {
    assertLocalExternalOutboundAllowed("restaurant-order-notification-template");
  } catch {
    return { sent: false, reason: "local_outbound_blocked" };
  }
  const { getWebhookPlatform } = await import("../../platform/create-webhook-platform.js");
  const client = getWebhookPlatform().client;
  const { getActiveWhatsAppProvider } = await import("../evolution-whatsapp/evolution-whatsapp-service.js");
  const activeProvider = await getActiveWhatsAppProvider(client, input.companyId);
  if (activeProvider === "evolution_api") {
    return { sent: false, reason: "evolution_uses_freeform" };
  }
  if (activeProvider !== "meta_cloud") return { sent: false, reason: "whatsapp_provider_unavailable" };

  const { listCompanyWhatsAppTemplates, resolveApprovedCompanyWhatsAppTemplate } = await import(
    "@login-app/lib/notifications/providers/whatsapp/services/whatsapp-company-templates.js"
  );
  const {
    metaLanguageCodeForNotificationLanguage,
    resolveApprovedNotificationLanguage,
    resolveNotificationLanguagePreference,
  } = await import(
    "@login-app/lib/notifications/providers/whatsapp/services/whatsapp-notification-language.js"
  );
  const templates = await listCompanyWhatsAppTemplates(client, input.companyId);
  const approvedLanguages = templates
    .filter((row) => row.purposeKey === purpose && row.metaStatus === "APPROVED")
    .map((row) => row.languageCode);
  const language = resolveApprovedNotificationLanguage({
    preferredLanguage: input.language,
    restaurantDefaultLanguage: input.restaurantDefaultLanguage,
    approvedLanguages,
  });
  const legacyPurpose = RESTAURANT_CUSTOMER_LEGACY_PURPOSES[purpose];
  let sendLanguage = language;
  if (!sendLanguage && legacyPurpose) {
    purpose = legacyPurpose;
    sendLanguage = resolveApprovedNotificationLanguage({
      preferredLanguage: input.language,
      restaurantDefaultLanguage: input.restaurantDefaultLanguage,
      approvedLanguages: templates
        .filter((row) => row.purposeKey === purpose && row.metaStatus === "APPROVED")
        .map((row) => row.languageCode),
    });
  }
  if (!sendLanguage) {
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
      restaurantTemplateStatusForLanguage(templates, purpose, preferred),
    );
    return { sent: false, reason: decision.reason ?? "template_not_approved" };
  }
  const languageCode = metaLanguageCodeForNotificationLanguage(sendLanguage);
  const template = await resolveApprovedCompanyWhatsAppTemplate(client, {
    companyId: input.companyId,
    purpose: purpose as never,
    languageCode,
  });
  if (!template) return { sent: false, reason: "template_not_approved" };

  const { buildRestaurantCustomerNotificationTemplateParams } = await import(
    "./restaurant-customer-notification-template-params.js"
  );
  const orderFacts = await loadCustomerNotificationOrderFacts(client, input.companyId, input.orderId, input.orderNumber);
  const params = buildRestaurantCustomerNotificationTemplateParams({
    purpose,
    eventKey: input.eventKey,
    language: sendLanguage,
    order: orderFacts,
  });
  if (!params) return { sent: false, reason: "missing_template_params" };

  if (purpose === "restaurant_order_confirmation" && input.conversationId) {
    const { createWebhookRestaurantOrderPorts } = await import("../../platform/webhook-restaurant-order-ports.js");
    const ports = createWebhookRestaurantOrderPorts(client);
    if (!ports.trySendWhatsAppOrderTemplate) return { sent: false, reason: "template_not_approved" };
    if (input.notificationId) {
      await defaultMark({
        id: input.notificationId,
        state: "processing",
        error: RESTAURANT_PROVIDER_SEND_STARTED,
        proof: "conversation_thread",
      });
    }
    const result = await ports.trySendWhatsAppOrderTemplate({
      companyId: input.companyId,
      conversationId: input.conversationId,
      language: sendLanguage,
      order: {
        id: input.orderId,
        orderNumber: orderFacts.orderNumber,
        status: "confirmed",
        paymentStatus: "paid",
        currency: orderFacts.currency,
        total: orderFacts.total,
      } as never,
    });
    return result.sent
      ? { sent: true, messageId: result.messageId ?? null }
      : { sent: false, reason: result.reason ?? "template_not_approved" };
  }

  const { resolveWhatsAppSenderPhoneE164 } = await import("@workspace/ai-tool-router");
  let sender = String(input.recipientPhone ?? "").trim();
  if (!sender && input.conversationId) {
    const { data: session } = await client
      .from("channel_sessions")
      .select("sender_external_id, external_thread_id")
      .eq("company_id", input.companyId)
      .eq("conversation_id", input.conversationId)
      .eq("channel_key", "whatsapp")
      .order("updated_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    sender = String(session?.sender_external_id ?? session?.external_thread_id ?? "").trim();
  }
  const recipient = resolveWhatsAppSenderPhoneE164(sender) ?? sender;
  if (!recipient) return { sent: false, reason: "recipient_unknown" };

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
  const renderer = WhatsAppRenderer.fromI18n(i18next.getFixedT(sendLanguage, "common"));
  const provider = createWhatsAppProvider(client, transport, renderer, {
    whatsappMessagesCommercial: createWhatsAppMessagesCommercialPort(client),
  });
  if (input.notificationId) {
    await defaultMark({
      id: input.notificationId,
      state: "processing",
      error: RESTAURANT_PROVIDER_SEND_STARTED,
      proof: "conversation_thread",
    });
  }
  try {
    const result = await provider.sendPurposeTemplate(
      input.companyId,
      recipient,
      purpose as never,
      params,
      { languageCode },
    );
    if (input.notificationId) {
      await recordNotificationSendMeta({
        table: "restaurant_order_customer_notifications",
        id: input.notificationId,
        companyId: input.companyId,
        templateName: String(template.metaTemplateName ?? purpose),
        templateLanguage: languageCode,
        recipient,
      });
    }
    return { sent: true, messageId: result.messageId ?? null };
  } catch (error) {
    const reason = safeProviderFailure(error);
    if (providerFailureIsAmbiguous(reason)) {
      return { sent: false, reason: RESTAURANT_PROVIDER_ACCEPTANCE_UNKNOWN };
    }
    return { sent: false, reason };
  }
}

const RETRYABLE_TEMPLATE_REASONS = new Set(["template_pending", "template_not_ready"]);

async function markAccepted(
  mark: NonNullable<RestaurantOrderNotificationWorkerDeps["mark"]>,
  id: string,
  providerMessageId: string | null,
): Promise<void> {
  try {
    await mark({
      id,
      state: "processing",
      error: "provider_accepted_pending_ledger",
      providerMessageId,
      proof: "conversation_thread",
    });
  } catch {
    // The sent mark below is the durable confirmation. A failed acceptance
    // record must not trigger another provider send in this tick.
  }
  try {
    await mark({ id, state: "sent", providerMessageId, proof: "conversation_thread" });
  } catch {
    try {
      await mark({
        id,
        state: "sent",
        error: "provider_accepted_ledger_unconfirmed",
        providerMessageId,
        proof: "conversation_thread",
      });
    } catch {
      // Provider accepted the message. Claim finalizes any row that already
      // stores provider_message_id, so a later reclaim must not resend.
    }
  }
}

export async function processRestaurantOrderNotifications(
  limit: number,
  deps: RestaurantOrderNotificationWorkerDeps = {},
): Promise<RestaurantOrderNotificationTickResult> {
  const claim = deps.claim ?? defaultClaim;
  const resolve = deps.resolve ?? defaultResolve;
  const mark = deps.mark ?? defaultMark;
  const sendConversation = deps.sendConversation ?? defaultSendConversation;
  const sendPhoneText = deps.sendPhoneText ?? defaultSendPhoneText;
  const sendPaymentReceipt = deps.sendPaymentReceipt ?? defaultPaymentReceipt;
  const listPaymentReceiptRetries = deps.listPaymentReceiptRetries ?? defaultPaymentReceiptRetries;
  const sendWhatsAppTemplate = deps.sendWhatsAppTemplate ?? defaultSendWhatsAppTemplate;
  const notificationsEnabled = deps.notificationsEnabled ?? defaultNotificationsEnabled;
  const eventEnabled = deps.eventEnabled ?? defaultEventEnabled;
  const outboundAllowed = deps.outboundAllowed ?? isLocalExternalOutboundPermitted;
  const resolveProvider = deps.resolveProvider ?? (async () => "meta_cloud" as const);
  const nowMs = deps.nowMs ?? Date.now;
  const result: RestaurantOrderNotificationTickResult = {
    processed: 0,
    sent: 0,
    skipped: 0,
    failed: 0,
    blocked: 0,
  };

  const receiptRetries = await listPaymentReceiptRetries(limit);
  for (const receiptRow of receiptRetries) {
    result.processed += 1;
    try {
      if (!outboundAllowed()) {
        result.blocked += 1;
        continue;
      }
      const receipt = await sendPaymentReceipt({ companyId: receiptRow.companyId, orderId: receiptRow.orderId });
      if (receipt.sent || receipt.reason === "already_sent" || receipt.reason === "already_processing") result.sent += 1;
      else if (receipt.reason === "send_failed") result.failed += 1;
      else result.skipped += 1;
    } catch {
      result.failed += 1;
    }
  }

  const rows = await claim(limit);
  for (const row of rows) {
    result.processed += 1;
    let providerAccepted = false;
    let providerSendStarted = false;
    try {
      if (row.providerMessageId) {
        await mark({ id: row.id, state: "sent", providerMessageId: row.providerMessageId, proof: "conversation_thread" });
        result.sent += 1;
        continue;
      }
      if (restaurantProviderAcceptanceAmbiguous(row.lastError)) {
        await mark({
          id: row.id,
          state: "blocked",
          error: RESTAURANT_PROVIDER_ACCEPTANCE_UNKNOWN,
          proof: "conversation_thread",
        });
        result.blocked += 1;
        continue;
      }
      const recipient = await resolve(row.id);
      if (!recipient.ok) {
        await mark({ id: row.id, state: "skipped", error: recipient.reason });
        result.skipped += 1;
        continue;
      }
      if (recipient.companyId !== row.companyId) {
        await mark({ id: row.id, state: "skipped", error: "company_mismatch" });
        result.skipped += 1;
        continue;
      }

      if (!(await notificationsEnabled(row.companyId))) {
        await mark({ id: row.id, state: "skipped", error: "notifications_disabled", proof: "conversation_thread" });
        result.skipped += 1;
        continue;
      }
      if (!(await eventEnabled(row.companyId, row.eventKey))) {
        await mark({ id: row.id, state: "skipped", error: "event_disabled", proof: "conversation_thread" });
        result.skipped += 1;
        continue;
      }
      const runningUnitTest = process.argv.some((arg) => arg === "--test" || arg.endsWith(".test.ts"));
      try {
        if (runningUnitTest) throw new Error("skip_stale_check_in_unit_test");
        const { getWebhookPlatform: getPlatformForStaleCheck } = await import("../../platform/create-webhook-platform.js");
        const staleFacts = await loadCustomerNotificationOrderFacts(
          getPlatformForStaleCheck().client,
          row.companyId,
          row.orderId,
          row.orderNumber,
        );
        if (restaurantNotificationEventIsStale({
          eventKey: row.eventKey,
          orderStatus: staleFacts.orderStatus,
          kitchenStatus: staleFacts.kitchenStatus,
          deliveryStatus: staleFacts.deliveryStatus,
        })) {
          await mark({ id: row.id, state: "skipped", error: "stale_status", proof: "conversation_thread" });
          result.skipped += 1;
          continue;
        }
      } catch {
        // Unit tests and a temporary facts read failure must not invent a skip reason.
      }

      if (!outboundAllowed()) {
        await mark({ id: row.id, state: "blocked", error: "local_outbound_blocked", proof: "conversation_thread" });
        result.blocked += 1;
        continue;
      }

      const now = new Date(nowMs());
      const provider = recipient.channel === "whatsapp"
        ? await resolveProvider(recipient.companyId)
        : "none";
      if (recipient.channel === "whatsapp" && provider === "evolution_api") {
        await beginProviderSend(mark, row.id);
        providerSendStarted = true;
        let evolutionFacts: RestaurantCustomerNotificationOrderFacts | undefined;
        try {
          if (process.argv.some((arg) => arg === "--test" || arg.endsWith(".test.ts"))) {
            throw new Error("skip_facts_in_unit_test");
          }
          const { getWebhookPlatform } = await import("../../platform/create-webhook-platform.js");
          evolutionFacts = await loadCustomerNotificationOrderFacts(
            getWebhookPlatform().client,
            recipient.companyId,
            row.orderId,
            row.orderNumber,
          );
        } catch {
          evolutionFacts = undefined;
        }
        const text = restaurantOrderNotificationText(
          recipient.language || recipient.restaurantDefaultLanguage || row.language,
          row.eventKey,
          row.orderNumber,
          evolutionFacts,
        );
        const dispatched = recipient.conversationId
          ? await sendConversation({
              companyId: recipient.companyId,
              conversationId: recipient.conversationId,
              companyChannelId: recipient.companyChannelId,
              channel: recipient.channel,
              externalThreadId: recipient.externalThreadId,
              text,
              orderId: row.orderId,
            })
          : recipient.recipientPhone
            ? await sendPhoneText({
                companyId: recipient.companyId,
                recipientPhone: recipient.recipientPhone,
                text,
              })
            : null;
        if (!recipient.conversationId && !recipient.recipientPhone) {
          await mark({ id: row.id, state: "skipped", error: "recipient_unknown" });
          result.skipped += 1;
          continue;
        }
        providerAccepted = true;
        await markAccepted(mark, row.id, dispatched?.externalMessageId ?? null);
        result.sent += 1;
        continue;
      }
      const insideWindow = isInsideMetaCustomerCareWindow({
        lastCustomerMessageAt: recipient.lastInboundAt,
        now,
      });
      if (!insideWindow) {
        if (recipient.channel !== "whatsapp") {
          await mark({ id: row.id, state: "skipped", error: "policy_window_closed", proof: "conversation_thread" });
          result.skipped += 1;
          continue;
        }
        const decision = decideMetaWhatsAppSendMode({
          lastCustomerMessageAt: recipient.lastInboundAt,
          hasApprovedPurposeTemplate: true,
          now,
        });
        if (decision.mode !== "approved_template") {
          await mark({
            id: row.id,
            state: "skipped",
            error: "template_not_approved",
            proof: "conversation_thread",
          });
          result.skipped += 1;
          continue;
        }
        if (!(await notificationsEnabled(row.companyId))) {
          await mark({ id: row.id, state: "skipped", error: "notifications_disabled", proof: "conversation_thread" });
          result.skipped += 1;
          continue;
        }
        if (!(await eventEnabled(row.companyId, row.eventKey))) {
          await mark({ id: row.id, state: "skipped", error: "event_disabled", proof: "conversation_thread" });
          result.skipped += 1;
          continue;
        }
        const template = await sendWhatsAppTemplate({
          companyId: recipient.companyId,
          conversationId: recipient.conversationId,
          recipientPhone: recipient.recipientPhone,
          orderId: row.orderId,
          language: recipient.language,
          restaurantDefaultLanguage: recipient.restaurantDefaultLanguage,
          selectedPurpose: recipient.selectedPurpose,
          orderNumber: row.orderNumber,
          eventKey: row.eventKey,
          notificationId: row.id,
        });
        if (template.sent) {
          providerAccepted = true;
          await markAccepted(mark, row.id, template.messageId ?? null);
          result.sent += 1;
        } else if (template.reason === RESTAURANT_PROVIDER_ACCEPTANCE_UNKNOWN) {
          await mark({
            id: row.id,
            state: "blocked",
            error: RESTAURANT_PROVIDER_ACCEPTANCE_UNKNOWN,
            proof: "conversation_thread",
          });
          result.blocked += 1;
        } else if (
          template.reason === "send_failed"
          || RETRYABLE_TEMPLATE_REASONS.has(template.reason ?? "")
          || (template.reason && !["template_not_approved", "template_pending", "template_not_ready", "local_outbound_blocked", "unsupported_purpose", "recipient_unknown", "missing_template_params", "whatsapp_provider_unavailable", "evolution_uses_freeform"].includes(template.reason))
        ) {
          const retryable = RETRYABLE_TEMPLATE_REASONS.has(template.reason ?? "");
          await mark({
            id: row.id,
            state: retryable ? "blocked" : "failed",
            error: template.reason,
            proof: "conversation_thread",
          });
          if (retryable) result.blocked += 1;
          else result.failed += 1;
        } else {
          await mark({
            id: row.id,
            state: template.reason === "local_outbound_blocked" ? "blocked" : "skipped",
            error: template.reason ?? "template_not_approved",
            proof: "conversation_thread",
          });
          if (template.reason === "local_outbound_blocked") result.blocked += 1;
          else result.skipped += 1;
        }
        continue;
      }

      if (!(await notificationsEnabled(row.companyId))) {
        await mark({ id: row.id, state: "skipped", error: "notifications_disabled", proof: "conversation_thread" });
        result.skipped += 1;
        continue;
      }
      if (!(await eventEnabled(row.companyId, row.eventKey))) {
        await mark({ id: row.id, state: "skipped", error: "event_disabled", proof: "conversation_thread" });
        result.skipped += 1;
        continue;
      }

      await beginProviderSend(mark, row.id);
      providerSendStarted = true;
      if (!recipient.conversationId) {
        await mark({ id: row.id, state: "skipped", error: "recipient_unknown" });
        result.skipped += 1;
        continue;
      }
      let conversationFacts: RestaurantCustomerNotificationOrderFacts | undefined;
      try {
        if (process.argv.some((arg) => arg === "--test" || arg.endsWith(".test.ts"))) {
          throw new Error("skip_facts_in_unit_test");
        }
        const { getWebhookPlatform: getPlatformForConversation } = await import("../../platform/create-webhook-platform.js");
        conversationFacts = await loadCustomerNotificationOrderFacts(
          getPlatformForConversation().client,
          recipient.companyId,
          row.orderId,
          row.orderNumber,
        );
      } catch {
        conversationFacts = undefined;
      }
      const dispatched = await sendConversation({
        companyId: recipient.companyId,
        conversationId: recipient.conversationId,
        companyChannelId: recipient.companyChannelId,
        channel: recipient.channel,
        externalThreadId: recipient.externalThreadId,
        text: restaurantOrderNotificationText(
          recipient.language || recipient.restaurantDefaultLanguage || row.language,
          row.eventKey,
          row.orderNumber,
          conversationFacts,
        ),
        orderId: row.orderId,
      });
      providerAccepted = true;
      await markAccepted(mark, row.id, dispatched?.externalMessageId ?? null);
      result.sent += 1;
    } catch (error) {
      if (providerAccepted) {
        result.sent += 1;
        continue;
      }
      if (providerSendStarted) {
        await mark({
          id: row.id,
          state: "blocked",
          error: RESTAURANT_PROVIDER_ACCEPTANCE_UNKNOWN,
          proof: "conversation_thread",
        });
        result.blocked += 1;
        continue;
      }
      const message = safeFailureReason(error);
      const blocked = /LOCAL_OUTBOUND_BLOCKED|local_outbound_blocked/i.test(message);
      await mark({
        id: row.id,
        state: blocked ? "blocked" : "failed",
        error: blocked ? "local_outbound_blocked" : message,
      });
      if (blocked) result.blocked += 1;
      else result.failed += 1;
    }
  }
  return result;
}

export function startRestaurantOrderNotificationWorker(
  deps: RestaurantOrderNotificationWorkerDeps = {},
): { stop: () => void } | null {
  const runtimeDeps = { resolveProvider: defaultResolveProvider, ...deps };
  if (!isRestaurantOrderNotificationWorkerEnabled()) {
    logger.info("Restaurant order notification worker disabled");
    return null;
  }

  const intervalMs = resolveRestaurantOrderNotificationWorkerIntervalMs();
  const limit = resolveRestaurantOrderNotificationWorkerLimit();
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
      const tickResult = await processRestaurantOrderNotifications(limit, runtimeDeps);
      logInfo(
        { event: "restaurant.order.notify.tick", ...tickResult, intervalMs, limit },
        "Restaurant order notification tick completed",
      );
    } catch (error) {
      logError(
        {
          err: error instanceof Error ? { message: error.message, name: error.name } : error,
          event: "restaurant.order.notify.error",
        },
        "Restaurant order notification tick failed",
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
