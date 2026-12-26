/**
 * Webhook host for conversational restaurant ordering tools.
 * Adds the optional WhatsApp order confirmation template to the shared Supabase ports.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  createSupabaseRestaurantOrderToolPorts,
  resolveWhatsAppSenderPhoneE164,
  type RestaurantOrderToolPorts,
} from "@workspace/ai-tool-router";
import i18next from "i18next";
import { WhatsAppRenderer } from "@login-app/lib/notifications/providers/whatsapp/renderer/whatsapp-renderer";
import { createWhatsAppProvider } from "@login-app/lib/notifications/providers/whatsapp/services/whatsapp-provider";
import { createWhatsAppMessagesCommercialPort } from "./whatsapp-messages-commercial-adapter.js";
import { resolveWhatsAppProviderTransport } from "./resolve-whatsapp-provider-transport.js";
const TEMPLATE_PURPOSE = "restaurant_order_confirmation";
const TEMPLATE_LANGUAGE_CODES = { ar: "ar", en: "en_US", de: "de" } as const;

type TemplateInput = Parameters<
  NonNullable<RestaurantOrderToolPorts["trySendWhatsAppOrderTemplate"]>
>[0];

/** The recipient is the WhatsApp sender of this conversation, never a number typed by anyone. */
async function loadConversationSender(
  client: SupabaseClient,
  input: TemplateInput,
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
      return { checkoutUrl: link.checkoutUrl, paymentStatus: "pending" };
    },
    async sendOnlinePaymentLink(input) {
      const { data: session, error } = await client
        .from("channel_sessions")
        .select("company_channel_id, external_thread_id")
        .eq("company_id", input.companyId)
        .eq("conversation_id", input.conversationId)
        .eq("channel_key", input.sourceChannel)
        .order("updated_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (error) throw new Error(error.message);
      const externalThreadId = String(session?.external_thread_id ?? "").trim();
      if (!session?.company_channel_id || !externalThreadId) return { sent: false };
      const text = input.language === "ar"
        ? `رابط الدفع: ${input.checkoutUrl}\nالطلب غير مدفوع حتى يؤكد مزود الدفع العملية.`
        : input.language === "de"
          ? `Zahlungslink: ${input.checkoutUrl}\nDie Bestellung ist erst bezahlt, wenn der Zahlungsanbieter sie bestätigt.`
          : `Payment link: ${input.checkoutUrl}\nThe order is not paid until the payment provider confirms it.`;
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
    },
    async trySendWhatsAppOrderTemplate(input) {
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
                .filter((row) => row.purposeKey === TEMPLATE_PURPOSE && row.metaStatus === "APPROVED")
                .map((row) => row.languageCode),
            });
        if (!language) return { sent: false, reason: "template_not_approved" };
        const languageCode = metaLanguageCodeForNotificationLanguage(language);
        if (activeProvider === "meta_cloud") {
          // With a language given, the lookup never returns another language's template.
          const template = await resolveApprovedCompanyWhatsAppTemplate(client, {
            companyId: input.companyId,
            purpose: TEMPLATE_PURPOSE,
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
          assertLocalExternalOutboundAllowed("restaurant-order-confirmation-whatsapp");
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
        const params = {
          orderNumber: input.order.orderNumber,
          totalAmount: `${input.order.total.toFixed(2)} ${input.order.currency}`,
        };
        const result = await provider.sendPurposeTemplate(
          input.companyId,
          recipient,
          TEMPLATE_PURPOSE,
          params,
          activeProvider === "evolution_api"
            ? { languageCode, freeformText: renderPurposeTemplateText(TEMPLATE_PURPOSE, language, params) }
            : { languageCode },
        );
        return { sent: true, messageId: result.messageId ?? null };
      } catch (error) {
        console.error("[restaurant-order] WhatsApp confirmation template failed", error);
        return { sent: false, reason: "send_failed" };
      }
    },
  });
}
