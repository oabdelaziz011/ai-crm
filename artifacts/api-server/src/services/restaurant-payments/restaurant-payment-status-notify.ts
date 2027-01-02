/**
 * Failed, expired, or cancelled payment notices into the originating social conversation.
 * Payment state is never changed here. Delivery failure does not reopen or mark the order paid.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { decideMetaWhatsAppSendMode, isInsideMetaCustomerCareWindow } from "@workspace/channel-platform";
import type { RestaurantReceiptResult, RestaurantReceiptSender } from "./restaurant-payment-receipt.js";

const SOCIAL_CHANNELS: ReadonlySet<string> = new Set(["whatsapp", "messenger", "instagram"]);
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const SOCIAL_KEY = new RegExp(`^social:(${UUID}):(${UUID})$`, "i");

export function restaurantPaymentFailedText(language: unknown, orderNumber: string, status: string): string {
  if (language === "ar") {
    return status === "expired"
      ? `انتهت صلاحية رابط دفع طلب المطعم ${orderNumber}. الطلب ما زال غير مدفوع. يمكنك طلب رابط دفع جديد.`
      : `لم يكتمل دفع طلب المطعم ${orderNumber}. الطلب ما زال غير مدفوع. يمكنك طلب رابط دفع جديد.`;
  }
  if (language === "de") {
    return status === "expired"
      ? `Der Zahlungslink für Restaurantbestellung ${orderNumber} ist abgelaufen. Die Bestellung ist weiterhin unbezahlt. Sie können einen neuen Zahlungslink anfordern.`
      : `Die Zahlung für Restaurantbestellung ${orderNumber} wurde nicht abgeschlossen. Die Bestellung ist weiterhin unbezahlt. Sie können einen neuen Zahlungslink anfordern.`;
  }
  return status === "expired"
    ? `The payment link for restaurant order ${orderNumber} has expired. The order is still unpaid. You can ask for a new payment link.`
    : `Payment for restaurant order ${orderNumber} was not completed. The order is still unpaid. You can ask for a new payment link.`;
}

async function dispatchThroughOmnichannel(message: {
  companyId: string;
  conversationId: string;
  companyChannelId: string;
  channelKey: string;
  externalThreadId: string;
  text: string;
  metadata: Record<string, unknown>;
  persistConversationMessage: true;
}): Promise<void> {
  const { assertLocalExternalOutboundAllowed } = await import("../../lib/local-outbound-guard.js");
  assertLocalExternalOutboundAllowed("restaurant-payment-status");
  const { dispatchOmnichannelOutboundMessage } = await import("../omnichannel-outbound-dispatch.js");
  await dispatchOmnichannelOutboundMessage(
    { userId: null, companyId: null, isSuperAdmin: true, hasPermission: () => true },
    message,
  );
}

export function createRestaurantPaymentStatusNotifier(options: {
  db: SupabaseClient;
  dispatch?: typeof dispatchThroughOmnichannel;
  nowMs?: () => number;
}): RestaurantReceiptSender {
  const { db } = options;
  const dispatch = options.dispatch ?? dispatchThroughOmnichannel;
  const nowMs = options.nowMs ?? Date.now;

  return async ({ companyId, orderId }): Promise<RestaurantReceiptResult> => {
    const { data: order, error } = await db
      .from("restaurant_orders")
      .select("id, order_number, cart_id, source_channel, idempotency_key, payment_status")
      .eq("company_id", companyId)
      .eq("id", orderId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!order) return { sent: false, reason: "order_not_found" };
    if (order.payment_status === "paid") return { sent: false, reason: "order_already_paid" };
    if (!["failed", "expired", "cancelled"].includes(String(order.payment_status))) {
      return { sent: false, reason: "payment_not_failed" };
    }
    const channel = String(order.source_channel ?? "");
    if (!SOCIAL_CHANNELS.has(channel)) return { sent: false, reason: "not_a_social_order" };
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
    if (!conversation) return { sent: false, reason: "conversation_unknown" };

    const { data: context, error: contextError } = await db
      .from("restaurant_social_order_contexts")
      .select("company_channel_id, source_channel, session_key, content_language")
      .eq("company_id", companyId)
      .eq("conversation_id", conversationId)
      .maybeSingle();
    if (contextError) throw new Error(contextError.message);
    if (!context || context.source_channel !== channel) return { sent: false, reason: "conversation_unknown" };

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

    const language = context.content_language;
    if (channel === "whatsapp") {
      const decision = decideMetaWhatsAppSendMode({
        lastCustomerMessageAt: session.last_inbound_at,
        hasApprovedPurposeTemplate: true,
        now: new Date(nowMs()),
      });
      if (decision.mode === "approved_template") {
        const { getWebhookPlatform } = await import("../../platform/create-webhook-platform.js");
        const { sendApprovedRestaurantWhatsAppPurpose } = await import("../../platform/webhook-restaurant-order-ports.js");
        const template = await sendApprovedRestaurantWhatsAppPurpose(getWebhookPlatform().client, {
          companyId,
          conversationId,
          language: language === "ar" || language === "de" ? language : "en",
          purpose: "restaurant_customer_payment_failed",
          params: { orderNumber: String(order.order_number) },
          outboundAction: "restaurant-payment-status-template",
        });
        return template.sent ? { sent: true } : { sent: false, reason: template.reason };
      }
      if (decision.mode !== "freeform_session") {
        return { sent: false, reason: "policy_window_closed" };
      }
    } else if (
      !isInsideMetaCustomerCareWindow({
        lastCustomerMessageAt: session.last_inbound_at,
        now: new Date(nowMs()),
      })
    ) {
      return { sent: false, reason: "policy_window_closed" };
    }

    try {
      await dispatch({
        companyId,
        conversationId,
        companyChannelId: String(session.company_channel_id),
        channelKey: channel,
        externalThreadId,
        text: restaurantPaymentFailedText(language, String(order.order_number), String(order.payment_status)),
        metadata: { source: "restaurant_payment_status", restaurantOrderId: orderId },
        persistConversationMessage: true,
      });
      return { sent: true };
    } catch (error) {
      const blocked = /LOCAL_OUTBOUND_BLOCKED|local_outbound_blocked/i.test(
        error instanceof Error ? error.message : "",
      );
      return { sent: false, reason: blocked ? "local_outbound_blocked" : "send_failed" };
    }
  };
}
