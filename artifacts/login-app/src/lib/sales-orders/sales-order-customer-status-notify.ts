/**
 * Customer WhatsApp follow-up for sales-order lifecycle transitions.
 * Uses company Meta WhatsApp (same transport as worker notify). No Email fallback.
 * Outside Meta messaging window → skipped (recorded).
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { isWithinMessagingResponseWindow } from "@/lib/campaigns/thread-eligibility";
import {
  sendWhatsAppPurposeMessage,
  sendWhatsAppTextMessage,
} from "@/lib/notifications/providers/whatsapp/services/whatsapp-api-client";
import { customerStatusToWhatsAppPurpose } from "@/lib/notifications/providers/whatsapp/templates/whatsapp-purpose-templates";
import type { SalesOrderStatus } from "./sales-order-types";
import {
  buildCustomerOrderStatusMessageLocalized,
  normalizeSalesOrderMessageLang,
  resolveSalesOrderMessageLang,
} from "./sales-order-whatsapp-copy";
import { loadCustomerSpokenLanguage } from "./sales-order-conversation-language";
import {
  normalizeStatusNotifyAudience,
  statusNotifyAllowsCustomer,
} from "@/lib/sales-order-settings/company-order-settings";

function customerTemplateName(name: string | null | undefined, language: string): string {
  const trimmed = String(name ?? "").trim();
  if (trimmed) return trimmed;
  const lang = normalizeSalesOrderMessageLang(language);
  if (lang === "ar") return "عميلنا";
  if (lang === "de") return "Kunde";
  return "there";
}

export type CustomerStatusNotifyOutcome =
  | "sent"
  | "skipped"
  | "failed"
  | "already_sent";

export type CustomerStatusNotifyResult = {
  outcome: CustomerStatusNotifyOutcome;
  reason: string;
  messageId: string | null;
  messageText: string;
  idempotencyKey: string;
};

export function buildCustomerOrderStatusMessage(input: {
  orderNumber: string;
  status: SalesOrderStatus | string;
  customerName?: string | null;
  language?: string | null;
  etaText?: string | null;
}): string {
  return buildCustomerOrderStatusMessageLocalized({
    orderNumber: input.orderNumber,
    status: input.status,
    customerName: input.customerName,
    language: input.language,
    etaText: input.etaText,
  });
}

async function resolveWhatsAppConversationWindow(
  client: SupabaseClient,
  conversationId: string | null | undefined,
): Promise<
  | { ok: true; lastInboundAt: string | null }
  | { ok: false; reason: string }
> {
  const id = String(conversationId ?? "").trim();
  if (!id) return { ok: false, reason: "no_conversation" };

  const { data: session, error } = await client
    .from("channel_sessions")
    .select("channel_key, last_inbound_at, company_channel_id, external_thread_id")
    .eq("conversation_id", id)
    .order("updated_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) return { ok: false, reason: error.message };
  if (!session?.company_channel_id || !session.external_thread_id) {
    return { ok: false, reason: "no_channel_session" };
  }
  const channelKey = String(session.channel_key ?? "").toLowerCase();
  if (channelKey !== "whatsapp") {
    return { ok: false, reason: `channel_not_whatsapp:${channelKey || "unknown"}` };
  }
  return {
    ok: true,
    lastInboundAt: session.last_inbound_at ? String(session.last_inbound_at) : null,
  };
}

export async function notifyCustomerOrderStatusOnWhatsApp(input: {
  client: SupabaseClient;
  companyId: string;
  orderId: string;
  orderNumber: string;
  status: SalesOrderStatus | string;
  conversationId: string | null | undefined;
  customerPhone: string | null | undefined;
  customerName?: string | null;
  language?: string | null;
  etaText?: string | null;
  idempotencyKey: string;
  /** When true, do not call Meta — record dry-run success. */
  dryRun?: boolean;
}): Promise<CustomerStatusNotifyResult> {
  const idempotencyKey = input.idempotencyKey.trim();

  const { data: existing } = await input.client
    .from("sales_orders")
    .select(
      "customer_status_notify_status, customer_status_notify_idempotency_key, customer_status_notify_message_id, customer_status_notify_for_status, preferred_language",
    )
    .eq("company_id", input.companyId)
    .eq("id", input.orderId)
    .maybeSingle();

  let companyDefaultLanguage: string | null = null;
  try {
    const { data: waSettings } = await input.client
      .from("company_whatsapp_settings")
      .select("default_language")
      .eq("company_id", input.companyId)
      .maybeSingle();
    companyDefaultLanguage = waSettings?.default_language
      ? String(waSettings.default_language)
      : null;
  } catch {
    companyDefaultLanguage = null;
  }

  const spokenLanguage = await loadCustomerSpokenLanguage(input.client, input.conversationId);
  const language = resolveSalesOrderMessageLang({
    conversationLanguage: spokenLanguage,
    preferredLanguage: existing?.preferred_language ? String(existing.preferred_language) : null,
    companyDefaultLanguage,
  });

  const messageText = buildCustomerOrderStatusMessage({
    orderNumber: input.orderNumber,
    status: input.status,
    customerName: input.customerName,
    language,
    etaText: input.etaText,
  });

  if (
    existing?.customer_status_notify_status === "sent" &&
    existing?.customer_status_notify_for_status === input.status &&
    existing?.customer_status_notify_idempotency_key === idempotencyKey
  ) {
    return {
      outcome: "already_sent",
      reason: "idempotent_replay",
      messageId: existing.customer_status_notify_message_id
        ? String(existing.customer_status_notify_message_id)
        : null,
      messageText,
      idempotencyKey,
    };
  }

  let audience = normalizeStatusNotifyAudience(null);
  try {
    const { data: orderSettings } = await input.client
      .from("company_order_settings")
      .select("status_notify_audience")
      .eq("company_id", input.companyId)
      .maybeSingle();
    audience = normalizeStatusNotifyAudience(orderSettings?.status_notify_audience);
  } catch {
    audience = "customer_and_delivery";
  }
  if (!statusNotifyAllowsCustomer(audience)) {
    await recordCustomerStatusNotify(input.client, {
      companyId: input.companyId,
      orderId: input.orderId,
      status: input.status,
      idempotencyKey,
      notifyStatus: "skipped",
      error: "audience_excludes_customer",
      messageId: null,
    });
    return {
      outcome: "skipped",
      reason: "audience_excludes_customer",
      messageId: null,
      messageText,
      idempotencyKey,
    };
  }

  const phone = String(input.customerPhone ?? "").trim();
  if (!phone) {
    await recordCustomerStatusNotify(input.client, {
      companyId: input.companyId,
      orderId: input.orderId,
      status: input.status,
      idempotencyKey,
      notifyStatus: "skipped",
      error: "no_customer_phone",
      messageId: null,
    });
    return {
      outcome: "skipped",
      reason: "no_customer_phone",
      messageId: null,
      messageText,
      idempotencyKey,
    };
  }

  const windowCheck = await resolveWhatsAppConversationWindow(input.client, input.conversationId);
  // A missing conversation must not block an approved order-status template.
  // Freeform text is used only while the customer session window is open.
  const sessionWindowOpen =
    windowCheck.ok && isWithinMessagingResponseWindow(windowCheck.lastInboundAt);
  const purpose = customerStatusToWhatsAppPurpose(String(input.status));

  if (input.dryRun) {
    const messageId = `dry-run-customer-status-${Date.now()}`;
    await recordCustomerStatusNotify(input.client, {
      companyId: input.companyId,
      orderId: input.orderId,
      status: input.status,
      idempotencyKey,
      notifyStatus: "sent",
      error: null,
      messageId,
    });
    return {
      outcome: "sent",
      reason: sessionWindowOpen ? "dry_run_freeform" : "dry_run_template",
      messageId,
      messageText,
      idempotencyKey,
    };
  }

  try {
    let result: unknown;
    let deliveredAsTemplate = !sessionWindowOpen;
    if (sessionWindowOpen) {
      try {
        result = await sendWhatsAppTextMessage(input.companyId, phone, messageText, {
          sessionWindowOpen: true,
        });
      } catch (freeformError) {
        if (!purpose) throw freeformError;
        result = await sendWhatsAppPurposeMessage(
          input.companyId,
          phone,
          purpose,
          {
            customerName: customerTemplateName(input.customerName, language),
            orderNumber: input.orderNumber.trim(),
          },
          language,
        );
        deliveredAsTemplate = true;
      }
    } else if (!purpose) {
      const reason = windowCheck.ok
        ? "messaging_window_closed_no_purpose_template"
        : windowCheck.reason;
      await recordCustomerStatusNotify(input.client, {
        companyId: input.companyId,
        orderId: input.orderId,
        status: input.status,
        idempotencyKey,
        notifyStatus: "skipped",
        error: reason,
        messageId: null,
      });
      return {
        outcome: "skipped",
        reason,
        messageId: null,
        messageText,
        idempotencyKey,
      };
    } else {
      result = await sendWhatsAppPurposeMessage(
        input.companyId,
        phone,
        purpose,
        {
          customerName: customerTemplateName(input.customerName, language),
          orderNumber: input.orderNumber.trim(),
        },
        language,
      );
    }
    const messageId =
      result && typeof result === "object" && "messageId" in result
        ? String((result as { messageId?: string }).messageId ?? "") || null
        : null;
    await recordCustomerStatusNotify(input.client, {
      companyId: input.companyId,
      orderId: input.orderId,
      status: input.status,
      idempotencyKey,
      notifyStatus: "sent",
      error: null,
      messageId,
    });
    return {
      outcome: "sent",
      reason: deliveredAsTemplate ? "template_delivered" : "freeform_delivered",
      messageId,
      messageText,
      idempotencyKey,
    };
  } catch (error) {
    const err = error instanceof Error ? error.message : String(error);
    await recordCustomerStatusNotify(input.client, {
      companyId: input.companyId,
      orderId: input.orderId,
      status: input.status,
      idempotencyKey,
      notifyStatus: "failed",
      error: err,
      messageId: null,
    });
    return {
      outcome: "failed",
      reason: err,
      messageId: null,
      messageText,
      idempotencyKey,
    };
  }
}

export async function recordCustomerStatusNotify(
  client: SupabaseClient,
  input: {
    companyId: string;
    orderId: string;
    status: string;
    idempotencyKey: string;
    notifyStatus: "pending" | "sent" | "failed" | "skipped";
    error: string | null;
    messageId: string | null;
  },
): Promise<void> {
  const now = new Date().toISOString();
  await client
    .from("sales_orders")
    .update({
      customer_status_notify_status: input.notifyStatus,
      customer_status_notify_idempotency_key: input.idempotencyKey,
      customer_status_notify_error: input.error,
      customer_status_notify_message_id: input.messageId,
      customer_status_notify_attempted_at: now,
      customer_status_notify_for_status: input.status,
      updated_at: now,
    })
    .eq("company_id", input.companyId)
    .eq("id", input.orderId);
}
