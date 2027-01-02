/**
 * Webhook host for conversational restaurant ordering tools.
 * Adds the optional WhatsApp order confirmation template to the shared Supabase ports.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  createSupabaseRestaurantOrderToolPorts,
  resolveWhatsAppSenderPhoneE164,
  type RestaurantContentLanguage,
  type RestaurantOrderToolPorts,
} from "@workspace/ai-tool-router";
import { decideMetaWhatsAppSendMode, isInsideMetaCustomerCareWindow } from "@workspace/channel-platform";
import i18next from "i18next";
import { WhatsAppRenderer } from "@login-app/lib/notifications/providers/whatsapp/renderer/whatsapp-renderer";
import { createWhatsAppProvider } from "@login-app/lib/notifications/providers/whatsapp/services/whatsapp-provider";
import type { WhatsAppMessagePurpose } from "@login-app/lib/notifications/providers/whatsapp/templates/whatsapp-purpose-templates";
import { createWhatsAppMessagesCommercialPort } from "./whatsapp-messages-commercial-adapter.js";
import { resolveWhatsAppProviderTransport } from "./resolve-whatsapp-provider-transport.js";

const ORDER_TEMPLATE_PURPOSE = "restaurant_order_confirmation";
const PAYMENT_LINK_PURPOSE = "restaurant_customer_payment_link";
const PAYMENT_CONFIRMED_PURPOSE = "restaurant_customer_payment_confirmed";

type TemplateInput = Parameters<
  NonNullable<RestaurantOrderToolPorts["trySendWhatsAppOrderTemplate"]>
>[0];

export function restaurantPaymentLinkText(input: {
  language: RestaurantContentLanguage | null;
  orderNumber: string;
  amount: number;
  currency: string;
  checkoutUrl: string;
}): string {
  const amount = `${input.amount.toFixed(2)} ${input.currency}`;
  if (input.language === "ar") {
    return [
      "تم إنشاء طلبك بنجاح.",
      "",
      `الطلب: ${input.orderNumber}`,
      `المبلغ: ${amount}`,
      "",
      "يرجى إكمال الدفع عبر الرابط الآمن أدناه:",
      "",
      input.checkoutUrl,
      "",
      "سيتم تأكيد طلبك بعد التحقق من نجاح الدفع.",
    ].join("\n");
  }
  if (input.language === "de") {
    return [
      "Ihre Bestellung wurde erfolgreich erstellt.",
      "",
      `Bestellung: ${input.orderNumber}`,
      `Betrag: ${amount}`,
      "",
      "Bitte schließen Sie die Zahlung über den sicheren Link unten ab:",
      "",
      input.checkoutUrl,
      "",
      "Ihre Bestellung wird bestätigt, sobald die Zahlung erfolgreich geprüft wurde.",
    ].join("\n");
  }
  return [
    "Your order has been created successfully.",
    "",
    `Order: ${input.orderNumber}`,
    `Amount: ${amount}`,
    "",
    "Please complete your payment using the secure link below:",
    "",
    input.checkoutUrl,
    "",
    "Your order will be confirmed once payment is successfully verified.",
  ].join("\n");
}

/** The recipient is the WhatsApp sender of this conversation, never a number typed by anyone. */
async function loadConversationSender(
  client: SupabaseClient,
  input: { companyId: string; conversationId: string },
): Promise<string | null> {
  const { data, error } = await client
    .from("channel_sessions")
    .select("sender_external_id, external_thread_id")
    .eq("company_id", input.companyId)
    .eq("conversation_id", input.conversationId)
    .eq("channel_key", "whatsapp")
    .order("updated_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(error.message);
  const sender = String(data?.sender_external_id ?? data?.external_thread_id ?? "").trim();
  if (!sender) return null;
  return resolveWhatsAppSenderPhoneE164(sender) ?? sender;
}

export async function sendApprovedRestaurantWhatsAppPurpose(
  client: SupabaseClient,
  input: {
    companyId: string;
    conversationId: string;
    language: RestaurantContentLanguage;
    purpose: WhatsAppMessagePurpose;
    params: Record<string, string>;
    outboundAction: string;
  },
): Promise<{ sent: true; messageId?: string | null } | { sent: false; reason: string }> {
  try {
    const { resolveApprovedCompanyWhatsAppTemplate } = await import(
      "@login-app/lib/notifications/providers/whatsapp/services/whatsapp-company-templates.js"
    );
    const { listCompanyWhatsAppTemplates } = await import(
      "@login-app/lib/notifications/providers/whatsapp/services/whatsapp-company-templates.js"
    );
    const {
      metaLanguageCodeForNotificationLanguage,
      resolveApprovedNotificationLanguage,
    } = await import(
      "@login-app/lib/notifications/providers/whatsapp/services/whatsapp-notification-language.js"
    );
    const { getActiveWhatsAppProvider } = await import("../services/evolution-whatsapp/evolution-whatsapp-service.js");
    const { renderPurposeTemplateText } = await import(
      "@login-app/lib/notifications/providers/whatsapp/templates/whatsapp-purpose-templates.js"
    );
    const { resolveNotificationLanguagePreference } = await import(
      "@login-app/lib/notifications/providers/whatsapp/services/whatsapp-notification-language.js"
    );
    const activeProvider = await getActiveWhatsAppProvider(client, input.companyId);
    const templates = await listCompanyWhatsAppTemplates(client, input.companyId);
    const language = activeProvider === "evolution_api"
      ? (resolveNotificationLanguagePreference({
          preferredLanguage: input.language,
          restaurantDefaultLanguage: input.language,
        })[0] ?? "en")
      : resolveApprovedNotificationLanguage({
          preferredLanguage: input.language,
          restaurantDefaultLanguage: input.language,
          approvedLanguages: templates
            .filter((row) => row.purposeKey === input.purpose && row.metaStatus === "APPROVED")
            .map((row) => row.languageCode),
        });
    if (!language) return { sent: false, reason: "template_not_approved" };
    const languageCode = metaLanguageCodeForNotificationLanguage(language);
    if (activeProvider === "meta_cloud") {
      const template = await resolveApprovedCompanyWhatsAppTemplate(client, {
        companyId: input.companyId,
        purpose: input.purpose,
        languageCode,
      });
      if (!template) return { sent: false, reason: "template_not_approved" };
    } else if (activeProvider !== "evolution_api") {
      return { sent: false, reason: "whatsapp_provider_unavailable" };
    }

    const recipient = await loadConversationSender(client, input);
    if (!recipient) return { sent: false, reason: "recipient_unknown" };

    const { assertLocalExternalOutboundAllowed } = await import("../lib/local-outbound-guard.js");
    try {
      assertLocalExternalOutboundAllowed(input.outboundAction);
    } catch {
      return { sent: false, reason: "local_outbound_blocked" };
    }

    const transport = await resolveWhatsAppProviderTransport(client, input.companyId, undefined, {
      workflowKey: "notification",
    });
    const renderer = WhatsAppRenderer.fromI18n(i18next.getFixedT(language, "common"));
    const provider = createWhatsAppProvider(client, transport, renderer, {
      whatsappMessagesCommercial: createWhatsAppMessagesCommercialPort(client),
    });
    const result = await provider.sendPurposeTemplate(
      input.companyId,
      recipient,
      input.purpose,
      input.params,
      activeProvider === "evolution_api"
        ? { languageCode, freeformText: renderPurposeTemplateText(input.purpose, language, input.params) }
        : { languageCode },
    );
    return { sent: true, messageId: result.messageId ?? null };
  } catch (error) {
    console.error("[restaurant-order] WhatsApp purpose template failed", error);
    return { sent: false, reason: "send_failed" };
  }
}

export function createWebhookRestaurantOrderPorts(client: SupabaseClient): RestaurantOrderToolPorts {
  return createSupabaseRestaurantOrderToolPorts(client, {
    async createOnlinePaymentLink(input) {
      const { getRestaurantPaymentService } = await import(
        "../services/restaurant-payments/restaurant-payment-service-instance.js"
      );
      const link = await getRestaurantPaymentService().createPaymentLink({
        companyId: input.companyId,
        orderId: input.orderId,
      });
      return {
        checkoutUrl: link.checkoutUrl,
        paymentStatus: "pending",
        amount: link.amount,
        currency: link.currency,
        expiresAt: link.expiresAt,
      };
    },
    async sendOnlinePaymentLink(input) {
      if (!/^https:\/\//i.test(input.checkoutUrl)) return { sent: false, reason: "insecure_checkout_url" };
      const { data: session, error } = await client
        .from("channel_sessions")
        .select("company_channel_id, external_thread_id, last_inbound_at")
        .eq("company_id", input.companyId)
        .eq("conversation_id", input.conversationId)
        .eq("channel_key", input.sourceChannel)
        .order("updated_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (error) throw new Error(error.message);
      const externalThreadId = String(session?.external_thread_id ?? "").trim();
      if (!session?.company_channel_id || !externalThreadId) return { sent: false, reason: "recipient_unknown" };

      const orderNumber = input.orderNumber?.trim() || "order";
      const amount = typeof input.amount === "number" ? input.amount : 0;
      const currency = input.currency?.trim() || "";
      const text = restaurantPaymentLinkText({
        language: input.language,
        orderNumber,
        amount,
        currency,
        checkoutUrl: input.checkoutUrl,
      });
      const language = input.language === "ar" || input.language === "de" ? input.language : "en";

      if (input.sourceChannel === "whatsapp") {
        const { getActiveWhatsAppProvider } = await import("../services/evolution-whatsapp/evolution-whatsapp-service.js");
        const activeProvider = await getActiveWhatsAppProvider(client, input.companyId);
        const decision = decideMetaWhatsAppSendMode({
          lastCustomerMessageAt: session.last_inbound_at,
          hasApprovedPurposeTemplate: true,
          now: new Date(),
        });
        if (activeProvider === "meta_cloud" && decision.mode === "approved_template") {
          return sendApprovedRestaurantWhatsAppPurpose(client, {
            companyId: input.companyId,
            conversationId: input.conversationId,
            language,
            purpose: PAYMENT_LINK_PURPOSE,
            params: {
              orderNumber,
              totalAmount: `${amount.toFixed(2)} ${currency}`.trim(),
              paymentUrl: input.checkoutUrl,
            },
            outboundAction: "restaurant-payment-link-template",
          });
        }
        if (activeProvider === "meta_cloud" && decision.mode !== "freeform_session") {
          return { sent: false, reason: decision.reason === "outside_window_no_approved_template" ? "template_not_approved" : "policy_window_closed" };
        }
      } else if (
        !isInsideMetaCustomerCareWindow({
          lastCustomerMessageAt: session.last_inbound_at,
          now: new Date(),
        })
      ) {
        return { sent: false, reason: "policy_window_closed" };
      }

      try {
        const { assertLocalExternalOutboundAllowed } = await import("../lib/local-outbound-guard.js");
        assertLocalExternalOutboundAllowed("restaurant-payment-link");
        const { dispatchOmnichannelOutboundMessage } = await import("../services/omnichannel-outbound-dispatch.js");
        await dispatchOmnichannelOutboundMessage(
          { userId: null, companyId: null, isSuperAdmin: true, hasPermission: () => true },
          {
            companyId: input.companyId,
            conversationId: input.conversationId,
            companyChannelId: String(session.company_channel_id),
            channelKey: input.sourceChannel,
            externalThreadId,
            text,
            metadata: { source: "restaurant_payment_link" },
            persistConversationMessage: true,
          },
        );
        return { sent: true };
      } catch (error) {
        const blocked = /LOCAL_OUTBOUND_BLOCKED|local_outbound_blocked/i.test(
          error instanceof Error ? error.message : "",
        );
        return { sent: false, reason: blocked ? "local_outbound_blocked" : "send_failed" };
      }
    },
    async trySendWhatsAppOrderTemplate(input: TemplateInput) {
      return sendApprovedRestaurantWhatsAppPurpose(client, {
        companyId: input.companyId,
        conversationId: input.conversationId,
        language: input.language,
        purpose: ORDER_TEMPLATE_PURPOSE,
        params: {
          orderNumber: input.order.orderNumber,
          totalAmount: `${input.order.total.toFixed(2)} ${input.order.currency}`,
        },
        outboundAction: "restaurant-order-confirmation-whatsapp",
      });
    },
  });
}

export { PAYMENT_CONFIRMED_PURPOSE, PAYMENT_LINK_PURPOSE };
