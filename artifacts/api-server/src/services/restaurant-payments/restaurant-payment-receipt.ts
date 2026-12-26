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

export function restaurantReceiptText(
  language: unknown,
  orderNumber: string,
  amount: number,
  currency: string,
): string {
  const total = `${amount.toFixed(2)} ${currency}`;
  if (language === "ar") return `تم استلام الدفع. الطلب ${orderNumber}: تم دفع ${total}. شكرًا لك!`;
  if (language === "de") return `Zahlung erhalten. Bestellung ${orderNumber}: ${total} bezahlt. Vielen Dank!`;
  return `Payment received. Order ${orderNumber}: ${total} paid. Thank you!`;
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
  const { createWebhookRestaurantOrderPorts } = await import("../../platform/webhook-restaurant-order-ports.js");
  const ports = createWebhookRestaurantOrderPorts(getWebhookPlatform().client);
  if (!ports.trySendWhatsAppOrderTemplate) return { sent: false, reason: "template_not_approved" };
  const language = input.language === "ar" || input.language === "de" ? input.language : "en";
  const result = await ports.trySendWhatsAppOrderTemplate({
    companyId: input.companyId,
    conversationId: input.conversationId,
    language,
    order: {
      id: input.conversationId,
      orderNumber: input.orderNumber,
      status: "confirmed",
      paymentStatus: "paid",
      currency: input.currency,
      total: input.total,
    } as never,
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
    const { data: order, error } = await db
      .from("restaurant_orders")
      .select("id, order_number, cart_id, source_channel, idempotency_key, total, currency, payment_status")
      .eq("company_id", companyId)
      .eq("id", orderId)
      .maybeSingle();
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
      .select("session_key")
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

    const language = context.content_language;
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
