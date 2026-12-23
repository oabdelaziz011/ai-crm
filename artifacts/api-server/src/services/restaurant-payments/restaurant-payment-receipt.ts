/**
 * Payment receipt into the conversation that placed a social order.
 * Called only after a verified webhook marked the order paid.
 *
 * The recipient is derived from server-written records and every link between
 * them must agree; otherwise nothing is sent.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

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

async function dispatchThroughOmnichannel(message: RestaurantReceiptMessage): Promise<void> {
  const { assertLocalExternalOutboundAllowed } = await import("../../lib/local-outbound-guard.js");
  assertLocalExternalOutboundAllowed("restaurant-payment-receipt");
  const { dispatchOmnichannelOutboundMessage } = await import("../omnichannel-outbound-dispatch.js");
  await dispatchOmnichannelOutboundMessage(
    { userId: null, companyId: null, isSuperAdmin: true, hasPermission: () => true },
    message,
  );
}

export function createRestaurantReceiptSender(options: {
  db: SupabaseClient;
  dispatch?: (message: RestaurantReceiptMessage) => Promise<void>;
}): RestaurantReceiptSender {
  const { db } = options;
  const dispatch = options.dispatch ?? dispatchThroughOmnichannel;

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
      .select("company_channel_id, external_thread_id")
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

    await dispatch({
      companyId,
      conversationId,
      companyChannelId: String(session.company_channel_id),
      channelKey: channel,
      externalThreadId,
      text: restaurantReceiptText(
        context.content_language,
        String(order.order_number),
        Number(order.total),
        String(order.currency).trim(),
      ),
      metadata: { source: "restaurant_payment_receipt", restaurantOrderId: orderId },
      persistConversationMessage: true,
    });
    return { sent: true };
  };
}
