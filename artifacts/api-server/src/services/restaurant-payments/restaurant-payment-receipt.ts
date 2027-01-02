/**
 * Payment receipt into the conversation that placed a social order.
 * Called only after a verified webhook marked the order paid.
 *
 * Payment confirmation does not depend on delivery. The recipient is derived
 * from server-written records, the company opt-in is rechecked immediately
 * before the provider call, and WhatsApp policy uses the shared Meta window
 * helper plus the existing approved confirmation template path.
 *
 * An in-flight provider call cannot be recalled if the company disables
 * notifications after the send has started. A durable provider_send_started
 * marker is written before the provider call so a later reclaim cannot resend.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { decideMetaWhatsAppSendMode, isInsideMetaCustomerCareWindow } from "@workspace/channel-platform";
import { restaurantCustomerNotificationsEligible } from "../restaurant-notifications/restaurant-notification-eligibility.js";

const SOCIAL_CHANNELS: ReadonlySet<string> = new Set(["whatsapp", "messenger", "instagram"]);
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
/** Written by the conversational confirm tool: social:{conversationId}:{cartId}. */
const SOCIAL_KEY = new RegExp(`^social:(${UUID}):(${UUID})$`, "i");

export type RestaurantReceiptMessage = {
  companyId: string;
  conversationId: string;
  companyChannelId: string;
  channelKey: string;
  externalThreadId: string;
  text: string;
  metadata: Record<string, unknown>;
  persistConversationMessage: true;
};

export type RestaurantReceiptResult = { sent: true } | { sent: false; reason: string };

export type RestaurantReceiptSender = (input: {
  companyId: string;
  orderId: string;
}) => Promise<RestaurantReceiptResult>;

export type RestaurantReceiptTemplateSender = (input: {
  companyId: string;
  conversationId: string;
  language: string;
  orderNumber: string;
  total: number;
  currency: string;
}) => Promise<{ sent: boolean; reason?: string; messageId?: string | null }>;

type ReceiptLine = {
  quantity?: number;
  name?: string;
  variant?: string | null;
  addOns?: string[];
  originalPrice?: number | null;
  offerPrice?: number | null;
  discount?: number | null;
  lineTotal?: number;
};

export type ReceiptDetails = {
  restaurantName?: string | null;
  branchName?: string | null;
  branchAddress?: string | null;
  orderedAt?: string | null;
  customerName?: string | null;
  customerPhone?: string | null;
  fulfillment?: string | null;
  deliveryAddress?: string | null;
  pickupInstructions?: string | null;
  paymentMethod?: string | null;
  paymentStatus?: string | null;
  discountAmount?: number | null;
  subtotal?: number | null;
  deliveryFee?: number | null;
  taxAmount?: number | null;
  paymentReference?: string | null;
  lines?: ReceiptLine[];
};

export function frozenReceiptLanguage(orderLanguage: unknown, cartLanguage: unknown): "ar" | "en" | "de" {
  if (orderLanguage === "ar" || orderLanguage === "en" || orderLanguage === "de") return orderLanguage;
  if (cartLanguage === "ar" || cartLanguage === "en" || cartLanguage === "de") return cartLanguage;
  return "en";
}

function receiptLocale(language: unknown): string {
  if (language === "ar") return "ar-EG";
  if (language === "de") return "de-DE";
  return "en-EG";
}

function receiptMoney(amount: number, currency: string, language: unknown): string {
  try {
    return new Intl.NumberFormat(receiptLocale(language), { style: "currency", currency }).format(amount);
  } catch {
    return `${amount.toFixed(2)} ${currency}`;
  }
}

function receiptDate(value: string | null | undefined, language: unknown): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat(receiptLocale(language), { dateStyle: "medium", timeStyle: "short" }).format(date);
}

function receiptLabels(language: unknown) {
  if (language === "ar") {
    return {
      paidIntro: "تم استلام الدفع.",
      restaurant: "المطعم",
      branch: "الفرع",
      branchAddress: "عنوان الفرع",
      order: "الطلب",
      date: "التاريخ",
      customer: "العميل",
      fulfillment: "طريقة الاستلام",
      pickup: "استلام من الفرع",
      delivery: "توصيل",
      deliveryAddress: "عنوان التوصيل",
      pickupInstructions: "تعليمات الاستلام",
      original: "السعر الأصلي",
      offer: "سعر العرض",
      discount: "الخصم",
      subtotal: "المجموع الفرعي",
      deliveryFee: "رسوم التوصيل",
      tax: "الضريبة",
      total: "الإجمالي المدفوع",
      paymentMethod: "طريقة الدفع",
      cash: "الدفع عند الاستلام",
      online: "دفع إلكتروني",
      terminal: "بطاقة",
      paymentStatus: "حالة الدفع",
      paid: "مدفوع",
      reference: "مرجع الدفع",
    };
  }
  if (language === "de") {
    return {
      paidIntro: "Zahlung erhalten.",
      restaurant: "Restaurant",
      branch: "Filiale",
      branchAddress: "Filialadresse",
      order: "Bestellung",
      date: "Datum",
      customer: "Kunde",
      fulfillment: "Erfüllung",
      pickup: "Abholung",
      delivery: "Lieferung",
      deliveryAddress: "Lieferadresse",
      pickupInstructions: "Abholhinweise",
      original: "Originalpreis",
      offer: "Angebotspreis",
      discount: "Rabatt",
      subtotal: "Zwischensumme",
      deliveryFee: "Liefergebühr",
      tax: "Steuer",
      total: "Bezahlter Betrag",
      paymentMethod: "Zahlungsart",
      cash: "Zahlung bei Abholung",
      online: "Online-Zahlung",
      terminal: "Karte",
      paymentStatus: "Zahlungsstatus",
      paid: "bezahlt",
      reference: "Zahlungsreferenz",
    };
  }
  return {
    paidIntro: "Payment received.",
    restaurant: "Restaurant",
    branch: "Branch",
    branchAddress: "Branch address",
    order: "Order",
    date: "Date",
    customer: "Customer",
    fulfillment: "Fulfillment",
    pickup: "Pickup",
    delivery: "Delivery",
    deliveryAddress: "Delivery address",
    pickupInstructions: "Pickup instructions",
    original: "Original price",
    offer: "Offer price",
    discount: "Discount",
    subtotal: "Subtotal",
    deliveryFee: "Delivery fee",
    tax: "Tax",
    total: "Amount paid",
    paymentMethod: "Payment method",
    cash: "Pay at branch",
    online: "Online payment",
    terminal: "Card",
    paymentStatus: "Payment status",
    paid: "paid",
    reference: "Payment reference",
  };
}

function fulfillmentLabel(language: unknown, value: string | null | undefined): string {
  const labels = receiptLabels(language);
  if (value === "pickup") return labels.pickup;
  if (value === "delivery") return labels.delivery;
  return "";
}

function paymentMethodLabel(language: unknown, value: string | null | undefined): string {
  const labels = receiptLabels(language);
  if (value === "cash") return labels.cash;
  if (value === "online") return labels.online;
  if (value === "terminal") return labels.terminal;
  return "";
}

function withDocumentDirection(language: unknown, text: string): string {
  if (language === "ar") return `\u202B${text}\u202C`;
  return `\u202A${text}\u202C`;
}

export function restaurantReceiptText(
  language: unknown,
  orderNumber: string,
  amount: number,
  currency: string,
  details?: ReceiptDetails,
): string {
  const labels = receiptLabels(language);
  const total = receiptMoney(amount, currency, language);
  const branch = details?.branchName?.trim() ? details.branchName.trim() : "";
  const branchAddress = details?.branchAddress?.trim() ? details.branchAddress.trim() : "";
  const restaurant = details?.restaurantName?.trim() ? details.restaurantName.trim() : "";
  const orderedAt = receiptDate(details?.orderedAt, language);
  const customer = [details?.customerName?.trim(), details?.customerPhone?.trim()].filter(Boolean).join(" · ");
  const fulfillment = fulfillmentLabel(language, details?.fulfillment);
  const deliveryAddress = details?.deliveryAddress?.trim() ? details.deliveryAddress.trim() : "";
  const pickupInstructions = details?.pickupInstructions?.trim() ? details.pickupInstructions.trim() : "";
  const paymentMethod = paymentMethodLabel(language, details?.paymentMethod);
  const paymentStatus = !details?.paymentStatus || details.paymentStatus === "paid" ? labels.paid : "";
  const reference = details?.paymentReference?.trim() ? details.paymentReference.trim() : "";
  const lines = (details?.lines ?? []).map((line) => {
    const size = line.variant ? ` (${line.variant})` : "";
    const extras = line.addOns?.length ? ` + ${line.addOns.join(" + ")}` : "";
    const original = typeof line.originalPrice === "number" ? ` · ${labels.original}: ${receiptMoney(line.originalPrice, currency, language)}` : "";
    const offer = typeof line.offerPrice === "number" ? ` · ${labels.offer}: ${receiptMoney(line.offerPrice, currency, language)}` : "";
    const discount = typeof line.discount === "number" && line.discount > 0 ? ` · ${labels.discount}: ${receiptMoney(line.discount, currency, language)}` : "";
    const lineTotal = typeof line.lineTotal === "number" ? ` — ${receiptMoney(line.lineTotal, currency, language)}` : "";
    return `- ${line.quantity ?? 1} × ${line.name ?? ""}${size}${extras}${original}${offer}${discount}${lineTotal}`;
  });
  const moneyLine = (label: string, value: number | null | undefined) =>
    typeof value === "number" ? `${label}: ${receiptMoney(value, currency, language)}` : "";
  return withDocumentDirection(language, [
    labels.paidIntro,
    restaurant ? `${labels.restaurant}: ${restaurant}` : "",
    branch ? `${labels.branch}: ${branch}` : "",
    branchAddress ? `${labels.branchAddress}: ${branchAddress}` : "",
    `${labels.order}: ${orderNumber}`,
    orderedAt ? `${labels.date}: ${orderedAt}` : "",
    customer ? `${labels.customer}: ${customer}` : "",
    fulfillment ? `${labels.fulfillment}: ${fulfillment}` : "",
    details?.fulfillment === "delivery" && deliveryAddress ? `${labels.deliveryAddress}: ${deliveryAddress}` : "",
    details?.fulfillment === "pickup" && branchAddress ? `${labels.branchAddress}: ${branchAddress}` : "",
    details?.fulfillment === "pickup" && pickupInstructions ? `${labels.pickupInstructions}: ${pickupInstructions}` : "",
    ...lines,
    moneyLine(labels.discount, details?.discountAmount),
    moneyLine(labels.subtotal, details?.subtotal),
    moneyLine(labels.deliveryFee, details?.deliveryFee),
    moneyLine(labels.tax, details?.taxAmount),
    `${labels.total}: ${total}.`,
    paymentMethod ? `${labels.paymentMethod}: ${paymentMethod}` : "",
    paymentStatus ? `${labels.paymentStatus}: ${paymentStatus}.` : "",
    reference ? `${labels.reference}: ${reference}` : "",
  ].filter(Boolean).join("\n"));
}

function moneyValue(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() && Number.isFinite(Number(value))) return Number(value);
  return null;
}

function addressText(value: unknown): string | null {
  if (!value || typeof value !== "object") return typeof value === "string" && value.trim() ? value.trim() : null;
  const row = value as Record<string, unknown>;
  const parts = [
    row.area, row.city, row.line1, row.street, row.building, row.floor, row.apartment, row.landmark, row.line2,
  ].map((part) => (typeof part === "string" ? part.trim() : "")).filter(Boolean);
  return parts.length > 0 ? [...new Set(parts)].join(", ") : null;
}

export function receiptLineFromOrderSnapshot(
  item: {
    product_name?: unknown;
    quantity?: unknown;
    unit_price?: unknown;
    original_unit_price?: unknown;
    discount_amount?: unknown;
    line_subtotal?: unknown;
    variant_snapshot?: { name?: unknown; price_delta?: unknown } | null;
    modifiers_snapshot?: Array<{ name?: unknown; price?: unknown; quantity?: unknown; line_total?: unknown }>;
  },
  currency: string,
  language: unknown,
): ReceiptLine {
  const original = moneyValue(item.original_unit_price);
  const selling = moneyValue(item.unit_price);
  const discount = moneyValue(item.discount_amount);
  const variantDelta = moneyValue(item.variant_snapshot?.price_delta);
  const variantName = item.variant_snapshot?.name ? String(item.variant_snapshot.name) : null;
  return {
    quantity: typeof item.quantity === "number" ? item.quantity : 1,
    name: String(item.product_name ?? ""),
    variant: variantName
      ? (variantDelta != null ? `${variantName} (${receiptMoney(variantDelta, currency, language)})` : variantName)
      : null,
    addOns: Array.isArray(item.modifiers_snapshot)
      ? item.modifiers_snapshot.map((addon) => {
          const name = String(addon.name ?? "").trim();
          const price = moneyValue(addon.line_total ?? addon.price);
          return name ? (price != null ? `${name} (${receiptMoney(price, currency, language)})` : name) : "";
        }).filter(Boolean)
      : [],
    originalPrice: original,
    offerPrice: original != null && selling != null && original !== selling ? selling : null,
    discount: discount != null && discount > 0 ? discount : null,
    lineTotal: moneyValue(item.line_subtotal) ?? undefined,
  };
}

function branchAddressText(branch: { address_line1?: unknown; address_line2?: unknown; city?: unknown } | null): string | null {
  if (!branch) return null;
  return [branch.address_line1, branch.address_line2, branch.city]
    .map((part) => (typeof part === "string" ? part.trim() : ""))
    .filter(Boolean)
    .join(", ") || null;
}

async function receiptDetails(
  db: SupabaseClient,
  companyId: string,
  language: unknown,
  currency: string,
  order: {
    id?: unknown;
    branch_id?: unknown;
    created_at?: unknown;
    confirmed_at?: unknown;
    guest_contact?: unknown;
    fulfillment_method?: unknown;
    delivery_address_snapshot?: unknown;
    payment_method?: unknown;
    payment_status?: unknown;
    subtotal?: unknown;
    delivery_fee?: unknown;
    tax_amount?: unknown;
    pricing_breakdown?: unknown;
  },
): Promise<ReceiptDetails> {
  const branchId = String(order.branch_id ?? "");
  const orderId = String(order.id ?? "");
  const [{ data: branch }, { data: company }, { data: settings }, itemsResult, paymentResult] = await Promise.all([
    branchId
      ? db.from("branches").select("name, address_line1, address_line2, city").eq("company_id", companyId).eq("id", branchId).maybeSingle()
      : Promise.resolve({ data: null }),
    db.from("companies").select("name").eq("id", companyId).maybeSingle(),
    db.from("restaurant_settings").select("ordering_instructions").eq("company_id", companyId).maybeSingle(),
    orderId
      ? db.from("restaurant_order_items").select("product_name, quantity, unit_price, original_unit_price, discount_amount, line_subtotal, variant_snapshot, modifiers_snapshot").eq("company_id", companyId).eq("order_id", orderId)
      : Promise.resolve({ data: [] }),
    orderId
      ? db.from("restaurant_payment_attempts").select("provider_txn_ref, provider_order_ref, status").eq("company_id", companyId).eq("order_id", orderId).eq("status", "paid").order("paid_at", { ascending: false }).limit(1).maybeSingle()
      : Promise.resolve({ data: null }),
  ]);
  let items = itemsResult && typeof itemsResult === "object" && "data" in itemsResult ? (itemsResult as { data?: unknown }).data : null;
  if (itemsResult && typeof itemsResult === "object" && "error" in itemsResult && (itemsResult as { error?: { message?: string } }).error) {
    const message = String((itemsResult as { error?: { message?: string } }).error?.message ?? "");
    if (/original_unit_price|discount_amount/i.test(message) && orderId) {
      const fallback = await db.from("restaurant_order_items").select("product_name, quantity, unit_price, line_subtotal, variant_snapshot, modifiers_snapshot").eq("company_id", companyId).eq("order_id", orderId);
      items = fallback && typeof fallback === "object" && "data" in fallback ? (fallback as { data?: unknown }).data : null;
    }
  }
  const payment = paymentResult && typeof paymentResult === "object" && "data" in paymentResult ? (paymentResult as { data?: { provider_txn_ref?: unknown; provider_order_ref?: unknown } | null }).data : null;
  const guest = order.guest_contact && typeof order.guest_contact === "object" ? order.guest_contact as { name?: unknown; phone?: unknown } : null;
  const breakdown = order.pricing_breakdown && typeof order.pricing_breakdown === "object"
    ? order.pricing_breakdown as { discount_amount?: unknown }
    : null;
  return {
    restaurantName: company && typeof company === "object" && "name" in company ? String((company as { name?: unknown }).name ?? "") : null,
    branchName: branch && typeof branch === "object" && "name" in branch ? String((branch as { name?: unknown }).name ?? "") : null,
    branchAddress: branchAddressText(branch && typeof branch === "object" ? branch as { address_line1?: unknown; address_line2?: unknown; city?: unknown } : null),
    orderedAt: String(order.confirmed_at ?? order.created_at ?? "") || null,
    customerName: guest?.name ? String(guest.name) : null,
    customerPhone: guest?.phone ? String(guest.phone) : null,
    fulfillment: order.fulfillment_method ? String(order.fulfillment_method) : null,
    deliveryAddress: addressText(order.delivery_address_snapshot),
    pickupInstructions: settings && typeof settings === "object" && "ordering_instructions" in settings
      ? String((settings as { ordering_instructions?: unknown }).ordering_instructions ?? "").trim() || null
      : null,
    paymentMethod: order.payment_method ? String(order.payment_method) : null,
    paymentStatus: order.payment_status ? String(order.payment_status) : null,
    discountAmount: moneyValue(breakdown?.discount_amount),
    subtotal: moneyValue(order.subtotal),
    deliveryFee: moneyValue(order.delivery_fee),
    taxAmount: moneyValue(order.tax_amount),
    paymentReference: payment?.provider_txn_ref ? String(payment.provider_txn_ref) : payment?.provider_order_ref ? String(payment.provider_order_ref) : null,
    lines: Array.isArray(items)
      ? items.map((item) => receiptLineFromOrderSnapshot(
          item as {
            product_name?: unknown;
            quantity?: unknown;
            unit_price?: unknown;
            original_unit_price?: unknown;
            discount_amount?: unknown;
            line_subtotal?: unknown;
            variant_snapshot?: { name?: unknown; price_delta?: unknown } | null;
            modifiers_snapshot?: Array<{ name?: unknown; price?: unknown; quantity?: unknown; line_total?: unknown }>;
          },
          currency,
          language,
        ))
      : [],
  };
}

function safeFailureReason(error: unknown, fallback: string): string {
  const message = error instanceof Error ? error.message : fallback;
  return message.replace(/(api[_-]?key|hmac|secret|token|password)/gi, "redacted").slice(0, 180);
}

async function dispatchThroughOmnichannel(
  message: RestaurantReceiptMessage,
): Promise<{ externalMessageId: string | null }> {
  const { assertLocalExternalOutboundAllowed } = await import("../../lib/local-outbound-guard.js");
  assertLocalExternalOutboundAllowed("restaurant-payment-receipt");
  const { dispatchOmnichannelOutboundMessage } = await import("../omnichannel-outbound-dispatch.js");
  const result = await dispatchOmnichannelOutboundMessage(
    { userId: null, companyId: null, isSuperAdmin: true, hasPermission: () => true },
    message,
  );
  return { externalMessageId: result.externalMessageId ?? null };
}

async function defaultSendWhatsAppTemplate(input: {
  companyId: string;
  conversationId: string;
  language: string;
  orderNumber: string;
  total: number;
  currency: string;
}): Promise<{ sent: boolean; reason?: string; messageId?: string | null }> {
  const { assertLocalExternalOutboundAllowed } = await import("../../lib/local-outbound-guard.js");
  try {
    assertLocalExternalOutboundAllowed("restaurant-payment-receipt-template");
  } catch {
    return { sent: false, reason: "local_outbound_blocked" };
  }
  const { getWebhookPlatform } = await import("../../platform/create-webhook-platform.js");
  const { sendApprovedRestaurantWhatsAppPurpose, PAYMENT_CONFIRMED_PURPOSE } = await import(
    "../../platform/webhook-restaurant-order-ports.js"
  );
  const language = input.language === "ar" || input.language === "de" ? input.language : "en";
  const result = await sendApprovedRestaurantWhatsAppPurpose(getWebhookPlatform().client, {
    companyId: input.companyId,
    conversationId: input.conversationId,
    language,
    purpose: PAYMENT_CONFIRMED_PURPOSE,
    params: { orderNumber: input.orderNumber },
    outboundAction: "restaurant-payment-receipt-template",
  });
  return result.sent
    ? { sent: true, messageId: result.messageId ?? null }
    : { sent: false, reason: result.reason ?? "template_not_approved" };
}

async function notificationsEnabled(db: SupabaseClient, companyId: string): Promise<boolean> {
  const { data, error } = await db
    .from("restaurant_settings")
    .select("customer_order_notifications_enabled, customer_notification_config")
    .eq("company_id", companyId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return restaurantCustomerNotificationsEligible(
    data?.customer_order_notifications_enabled,
    (data as { customer_notification_config?: { events?: Record<string, unknown> } } | null)?.customer_notification_config,
    "payment_confirmed",
  );
}

async function markNotification(
  db: SupabaseClient,
  input: {
    id: string;
    state: "sent" | "skipped" | "failed" | "blocked" | "processing";
    error?: string | null;
    providerMessageId?: string | null;
  },
): Promise<void> {
  const mark = await db.rpc("restaurant_order_customer_notification_mark", {
    p_notification_id: input.id,
    p_state: input.state,
    p_error: input.error ?? null,
    p_provider_message_id: input.providerMessageId ?? null,
    p_proof: "conversation_thread",
  });
  if (mark.error) throw new Error(mark.error.message);
}

export function createRestaurantReceiptSender(options: {
  db: SupabaseClient;
  dispatch?: (message: RestaurantReceiptMessage) => Promise<{ externalMessageId?: string | null } | void>;
  sendWhatsAppTemplate?: RestaurantReceiptTemplateSender;
  nowMs?: () => number;
}): RestaurantReceiptSender {
  const { db } = options;
  const dispatch = options.dispatch ?? dispatchThroughOmnichannel;
  const sendWhatsAppTemplate = options.sendWhatsAppTemplate ?? defaultSendWhatsAppTemplate;
  const nowMs = options.nowMs ?? Date.now;

  return async ({ companyId, orderId }) => {
    const orderSelect = "id, order_number, cart_id, branch_id, source_channel, idempotency_key, total, currency, payment_status, payment_method, created_at, confirmed_at, guest_contact, fulfillment_method, delivery_address_snapshot, subtotal, delivery_fee, tax_amount, pricing_breakdown";
    let orderQuery = await db
      .from("restaurant_orders")
      .select(`${orderSelect}, receipt_language`)
      .eq("company_id", companyId)
      .eq("id", orderId)
      .maybeSingle();
    if (orderQuery.error && /receipt_language/i.test(orderQuery.error.message)) {
      orderQuery = await db
        .from("restaurant_orders")
        .select(orderSelect)
        .eq("company_id", companyId)
        .eq("id", orderId)
        .maybeSingle();
    }
    const { data: order, error } = orderQuery;
    if (error) throw new Error(error.message);
    if (!order) return { sent: false, reason: "order_not_found" };
    if (order.payment_status !== "paid") return { sent: false, reason: "order_not_paid" };
    const channel = String(order.source_channel ?? "");
    if (!SOCIAL_CHANNELS.has(channel)) return { sent: false, reason: "not_a_social_order" };

    // The source channel check matters: website clients choose their own idempotency key.
    const match = SOCIAL_KEY.exec(String(order.idempotency_key ?? ""));
    if (!match || match[2]!.toLowerCase() !== String(order.cart_id ?? "").toLowerCase()) {
      return { sent: false, reason: "conversation_unknown" };
    }
    const conversationId = match[1]!;

    const { data: conversation, error: conversationError } = await db
      .from("conversations")
      .select("id, company_id")
      .eq("id", conversationId)
      .eq("company_id", companyId)
      .is("deleted_at", null)
      .maybeSingle();
    if (conversationError) throw new Error(conversationError.message);
    if (!conversation || conversation.company_id !== companyId) {
      return { sent: false, reason: "conversation_unknown" };
    }

    const { data: context, error: contextError } = await db
      .from("restaurant_social_order_contexts")
      .select("company_channel_id, source_channel, session_key, content_language")
      .eq("company_id", companyId)
      .eq("conversation_id", conversationId)
      .maybeSingle();
    if (contextError) throw new Error(contextError.message);
    if (!context || context.source_channel !== channel) {
      return { sent: false, reason: "conversation_unknown" };
    }

    const { data: cart, error: cartError } = await db
      .from("restaurant_carts")
      .select("session_key, content_language")
      .eq("company_id", companyId)
      .eq("id", order.cart_id)
      .maybeSingle();
    if (cartError) throw new Error(cartError.message);
    if (!cart?.session_key || cart.session_key !== context.session_key) {
      return { sent: false, reason: "cart_conversation_mismatch" };
    }

    const { data: session, error: sessionError } = await db
      .from("channel_sessions")
      .select("company_channel_id, external_thread_id, last_inbound_at")
      .eq("company_id", companyId)
      .eq("conversation_id", conversationId)
      .eq("channel_key", channel)
      .order("updated_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (sessionError) throw new Error(sessionError.message);
    const externalThreadId = String(session?.external_thread_id ?? "").trim();
    if (!session || !externalThreadId || session.company_channel_id !== context.company_channel_id) {
      return { sent: false, reason: "recipient_unknown" };
    }

    const claim = await db.rpc("restaurant_payment_receipt_claim", {
      p_company_id: companyId,
      p_order_id: orderId,
    });
    if (claim.error) throw new Error(claim.error.message);
    const claimed = (claim.data ?? {}) as { claimed?: boolean; reason?: string; id?: string };
    if (claimed.claimed !== true) {
      return { sent: false, reason: claimed.reason ?? "already_sent" };
    }

    const skip = async (reason: string): Promise<RestaurantReceiptResult> => {
      if (claimed.id) {
        await markNotification(db, { id: claimed.id, state: "skipped", error: reason });
      }
      return { sent: false, reason };
    };

    if (!(await notificationsEnabled(db, companyId))) {
      return skip("notifications_disabled");
    }

    const language = frozenReceiptLanguage(
      (order as { receipt_language?: unknown }).receipt_language,
      (cart as { content_language?: unknown }).content_language,
    );
    const lastInboundAt = session.last_inbound_at;
    const insideWindow = isInsideMetaCustomerCareWindow({
      lastCustomerMessageAt: lastInboundAt,
      now: new Date(nowMs()),
    });

    if (channel === "whatsapp") {
      const decision = decideMetaWhatsAppSendMode({
        lastCustomerMessageAt: lastInboundAt,
        hasApprovedPurposeTemplate: true,
        now: new Date(nowMs()),
      });
      if (decision.mode === "approved_template") {
        if (!(await notificationsEnabled(db, companyId))) {
          return skip("notifications_disabled");
        }
        if (claimed.id) {
          await markNotification(db, {
            id: claimed.id,
            state: "processing",
            error: "provider_send_started",
          });
        }
        let template: { sent: boolean; reason?: string; messageId?: string | null };
        try {
          template = await sendWhatsAppTemplate({
            companyId,
            conversationId,
            language: String(language ?? "en"),
            orderNumber: String(order.order_number),
            total: Number(order.total),
            currency: String(order.currency).trim(),
          });
        } catch {
          if (claimed.id) {
            await markNotification(db, {
              id: claimed.id,
              state: "blocked",
              error: "provider_acceptance_unknown",
            });
          }
          return { sent: false, reason: "provider_acceptance_unknown" };
        }
        if (template.sent) {
          return recordAcceptedSend(db, claimed.id, template.messageId ?? null);
        }
        if (template.reason === "local_outbound_blocked") {
          if (claimed.id) {
            await markNotification(db, {
              id: claimed.id,
              state: "blocked",
              error: "local_outbound_blocked",
            });
          }
          return { sent: false, reason: "local_outbound_blocked" };
        }
        if (template.reason === "send_failed") {
          if (claimed.id) {
            await markNotification(db, {
              id: claimed.id,
              state: "blocked",
              error: "provider_acceptance_unknown",
            });
          }
          return { sent: false, reason: "provider_acceptance_unknown" };
        }
        return skip(template.reason ?? "template_not_approved");
      }
      if (decision.mode !== "freeform_session") {
        return skip(decision.reason === "outside_window_no_approved_template" ? "template_not_approved" : "policy_window_closed");
      }
    } else if (!insideWindow) {
      return skip("policy_window_closed");
    }

    if (!(await notificationsEnabled(db, companyId))) {
      return skip("notifications_disabled");
    }

    if (claimed.id) {
      await markNotification(db, {
        id: claimed.id,
        state: "processing",
        error: "provider_send_started",
      });
    }
    let dispatched: { externalMessageId?: string | null } | void;
    try {
      dispatched = await dispatch({
        companyId,
        conversationId,
        companyChannelId: String(session.company_channel_id),
        channelKey: channel,
        externalThreadId,
        text: restaurantReceiptText(
          language,
          String(order.order_number),
          Number(order.total),
          String(order.currency).trim(),
          await receiptDetails(db, companyId, language, String(order.currency).trim(), order),
        ),
        metadata: { source: "restaurant_payment_receipt", restaurantOrderId: orderId },
        persistConversationMessage: true,
      });
    } catch (error) {
      if (claimed.id) {
        const blocked = /LOCAL_OUTBOUND_BLOCKED|local_outbound_blocked/i.test(
          error instanceof Error ? error.message : "",
        );
        await markNotification(db, {
          id: claimed.id,
          state: "blocked",
          error: blocked ? "local_outbound_blocked" : "provider_acceptance_unknown",
        });
      }
      throw error;
    }
    return recordAcceptedSend(db, claimed.id, dispatched?.externalMessageId ?? null);
  };
}

async function recordAcceptedSend(
  db: SupabaseClient,
  notificationId: string | undefined,
  providerMessageId: string | null,
): Promise<RestaurantReceiptResult> {
  if (!notificationId) return { sent: true };
  try {
    await markNotification(db, {
      id: notificationId,
      state: "processing",
      error: "provider_accepted_pending_ledger",
      providerMessageId,
    });
  } catch {
    // The sent mark below is the durable confirmation.
  }
  try {
    await markNotification(db, {
      id: notificationId,
      state: "sent",
      providerMessageId,
    });
    return { sent: true };
  } catch {
    try {
      await markNotification(db, {
        id: notificationId,
        state: "sent",
        error: "provider_accepted_ledger_unconfirmed",
        providerMessageId,
      });
    } catch {
      // Provider accepted. Receipt claim must not resend a send-started or accepted row.
    }
    return { sent: true };
  }
}
