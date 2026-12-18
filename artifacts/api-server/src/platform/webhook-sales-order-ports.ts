/**
 * Webhook host for AI sales order tools.
 * Reuses CRM customer port + follow-up cancel after purchase.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  createSupabaseSalesOrderPorts,
  type SalesOrderToolPorts,
  type ToolCustomerServicePort,
} from "@workspace/ai-tool-router";
import { resolveCompanyActorUserId } from "@workspace/automation-platform";
import i18next from "i18next";
import { WhatsAppRenderer } from "@login-app/lib/notifications/providers/whatsapp/renderer/whatsapp-renderer";
import { createWhatsAppProvider } from "@login-app/lib/notifications/providers/whatsapp/services/whatsapp-provider";
import { createWhatsAppMessagesCommercialPort } from "./whatsapp-messages-commercial-adapter.js";
import { resolveWhatsAppProviderTransport } from "./resolve-whatsapp-provider-transport.js";

async function createCompanyWhatsAppProvider(client: SupabaseClient, companyId: string) {
  const t = i18next.getFixedT("en", "common");
  const renderer = WhatsAppRenderer.fromI18n(t);
  const transport = await resolveWhatsAppProviderTransport(client, companyId, undefined, {
    workflowKey: "notification",
  });
  return createWhatsAppProvider(client, transport, renderer, {
    whatsappMessagesCommercial: createWhatsAppMessagesCommercialPort(client),
  });
}

export function createWebhookSalesOrderPorts(
  client: SupabaseClient,
  customerService: ToolCustomerServicePort,
): SalesOrderToolPorts {
  const ports = createSupabaseSalesOrderPorts(client, {
    customerService,
    resolveActorUserIdForCompany: (companyId) => resolveCompanyActorUserId(client, companyId),
    async cancelFollowUpAfterPurchase({ companyId, leadId }) {
      const { cancelSalesFollowUpAfterLeadStop } = await import(
        "../services/sales-follow-up-schedule-on-qualify.js"
      );
      await cancelSalesFollowUpAfterLeadStop(client, {
        companyId,
        leadId,
        reason: "converted",
      });
    },
    async notifyCancellationWorkerWhatsApp(input) {
      try {
        const { assertLocalExternalOutboundAllowed } = await import("../lib/local-outbound-guard.js");
        try {
          assertLocalExternalOutboundAllowed("order-cancellation-worker-whatsapp");
        } catch {
          return {
            ok: true,
            messageId: `dry-run-cancel-${input.idempotencyKey}`,
          };
        }

        const { data: existing } = await client
          .from("sales_orders")
          .select("cancellation_notify_status, cancellation_notify_message_id")
          .eq("company_id", input.companyId)
          .eq("id", input.orderId)
          .eq("cancellation_notify_idempotency_key", input.idempotencyKey)
          .maybeSingle();
        if (existing?.cancellation_notify_status === "sent") {
          return {
            ok: true,
            messageId: existing.cancellation_notify_message_id
              ? String(existing.cancellation_notify_message_id)
              : null,
          };
        }

        const { data: cancelSettings } = await client
          .from("company_order_settings")
          .select("status_notify_audience")
          .eq("company_id", input.companyId)
          .maybeSingle();
        if (cancelSettings?.status_notify_audience === "customer") {
          return { ok: true, messageId: null };
        }
        const provider = await createCompanyWhatsAppProvider(client, input.companyId);
        const { data: orderRow } = await client
          .from("sales_orders")
          .select("order_number, customer_name")
          .eq("company_id", input.companyId)
          .eq("id", input.orderId)
          .maybeSingle();
        const result = await provider.sendPurposeTemplate(
          input.companyId,
          input.workerPhone,
          "delivery_worker_cancellation",
          {
            orderNumber: String(orderRow?.order_number ?? input.orderId),
            customerName: String(orderRow?.customer_name ?? "customer"),
          },
          { freeformText: input.message },
        );
        return {
          ok: true,
          messageId:
            result && typeof result === "object" && "messageId" in result
              ? String((result as { messageId?: string }).messageId ?? "") || null
              : null,
        };
      } catch (error) {
        return {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    },
    async notifyCustomerOrderStatusWhatsApp(input) {
      try {
        const { assertLocalExternalOutboundAllowed } = await import("../lib/local-outbound-guard.js");
        try {
          assertLocalExternalOutboundAllowed("order-customer-status-whatsapp");
        } catch {
          return {
            ok: true,
            skipped: true,
            messageId: `dry-run-customer-status-${input.idempotencyKey}`,
          };
        }

        const { data: orderSettings } = await client
          .from("company_order_settings")
          .select("status_notify_audience")
          .eq("company_id", input.companyId)
          .maybeSingle();
        if (orderSettings?.status_notify_audience === "delivery") {
          await client
            .from("sales_orders")
            .update({
              customer_status_notify_status: "skipped",
              customer_status_notify_error: "audience_excludes_customer",
              customer_status_notify_idempotency_key: input.idempotencyKey,
              customer_status_notify_for_status: input.status,
              customer_status_notify_attempted_at: new Date().toISOString(),
            })
            .eq("company_id", input.companyId)
            .eq("id", input.orderId);
          return { ok: true, skipped: true, error: "audience_excludes_customer" };
        }

        // WhatsApp-only: require a WhatsApp channel session (no Email fallback).
        let sessionWindowOpen = false;
        if (input.conversationId) {
          const { data: session } = await client
            .from("channel_sessions")
            .select("channel_key, last_inbound_at")
            .eq("conversation_id", input.conversationId)
            .order("updated_at", { ascending: false })
            .limit(1)
            .maybeSingle();
          const channelKey = String(session?.channel_key ?? "").toLowerCase();
          if (channelKey !== "whatsapp") {
            await client
              .from("sales_orders")
              .update({
                customer_status_notify_status: "skipped",
                customer_status_notify_error: `channel_not_whatsapp:${channelKey || "unknown"}`,
                customer_status_notify_idempotency_key: input.idempotencyKey,
                customer_status_notify_for_status: input.status,
                customer_status_notify_attempted_at: new Date().toISOString(),
              })
              .eq("company_id", input.companyId)
              .eq("id", input.orderId);
            return { ok: true, skipped: true, error: "channel_not_whatsapp" };
          }
          const { isWithinMessagingResponseWindow } = await import(
            "@login-app/lib/campaigns/thread-eligibility.js"
          );
          sessionWindowOpen = isWithinMessagingResponseWindow(
            session?.last_inbound_at ? String(session.last_inbound_at) : null,
          );
        }

        const { buildCustomerOrderStatusMessage } = await import(
          "@login-app/lib/sales-orders/sales-order-customer-status-notify.js"
        );
        const { buildBookingCompleteCustomerMessageLocalized } = await import(
          "@login-app/lib/sales-orders/sales-order-whatsapp-copy.js"
        );
        const { customerStatusToWhatsAppPurpose } = await import(
          "@login-app/lib/notifications/providers/whatsapp/templates/whatsapp-purpose-templates.js"
        );
        const { loadCustomerSpokenLanguage } = await import(
          "@login-app/lib/sales-orders/sales-order-conversation-language.js"
        );
        const { resolveSalesOrderMessageLang } = await import(
          "@login-app/lib/sales-orders/sales-order-whatsapp-copy.js"
        );
        const spoken = await loadCustomerSpokenLanguage(client, input.conversationId);
        const { data: waSettings } = await client
          .from("company_whatsapp_settings")
          .select("default_language")
          .eq("company_id", input.companyId)
          .maybeSingle();
        const lang = resolveSalesOrderMessageLang({
          conversationLanguage: spoken,
          preferredLanguage: input.preferredLanguage ?? null,
          companyDefaultLanguage: waSettings?.default_language ? String(waSettings.default_language) : null,
        });
        const name =
          input.customerName.trim() ||
          (lang === "ar" ? "عميلنا" : lang === "de" ? "Kunde" : "there");
        if (spoken) {
          await client
            .from("sales_orders")
            .update({ preferred_language: spoken })
            .eq("company_id", input.companyId)
            .eq("id", input.orderId);
        }
        const message =
          (input.status === "pending_approval" || input.status === "confirmed") && input.etaText
            ? buildBookingCompleteCustomerMessageLocalized({
                orderNumber: input.orderNumber,
                customerName: name,
                etaText: input.etaText,
                language: lang,
                paymentMethod: "COD",
              })
            : buildCustomerOrderStatusMessage({
                orderNumber: input.orderNumber,
                status: input.status,
                customerName: name,
                language: lang,
                etaText: input.etaText,
              });
        const purpose = customerStatusToWhatsAppPurpose(String(input.status));
        const provider = await createCompanyWhatsAppProvider(client, input.companyId);

        let result;
        if (sessionWindowOpen) {
          result = await provider.sendFreeformText(
            input.companyId,
            input.customerPhone,
            message,
            { sessionWindowOpen: true },
          );
        } else if (!purpose) {
          await client
            .from("sales_orders")
            .update({
              customer_status_notify_status: "skipped",
              customer_status_notify_error: "messaging_window_closed_no_purpose_template",
              customer_status_notify_idempotency_key: input.idempotencyKey,
              customer_status_notify_for_status: input.status,
              customer_status_notify_attempted_at: new Date().toISOString(),
            })
            .eq("company_id", input.companyId)
            .eq("id", input.orderId);
          return { ok: true, skipped: true, error: "messaging_window_closed_no_purpose_template" };
        } else {
          result = await provider.sendPurposeTemplate(
            input.companyId,
            input.customerPhone,
            purpose,
            { customerName: name, orderNumber: input.orderNumber },
            { freeformText: message, languageCode: lang },
          );
        }

        const messageId =
          result && typeof result === "object" && "messageId" in result
            ? String((result as { messageId?: string }).messageId ?? "") || null
            : null;
        await client
          .from("sales_orders")
          .update({
            customer_status_notify_status: "sent",
            customer_status_notify_message_id: messageId,
            customer_status_notify_error: null,
            customer_status_notify_idempotency_key: input.idempotencyKey,
            customer_status_notify_for_status: input.status,
            customer_status_notify_attempted_at: new Date().toISOString(),
          })
          .eq("company_id", input.companyId)
          .eq("id", input.orderId);
        return { ok: true, messageId };
      } catch (error) {
        const err = error instanceof Error ? error.message : String(error);
        await client
          .from("sales_orders")
          .update({
            customer_status_notify_status: "failed",
            customer_status_notify_error: err,
            customer_status_notify_idempotency_key: input.idempotencyKey,
            customer_status_notify_for_status: input.status,
            customer_status_notify_attempted_at: new Date().toISOString(),
          })
          .eq("company_id", input.companyId)
          .eq("id", input.orderId);
        return { ok: false, error: err };
      }
    },
  });

  const createSalesOrder = ports.createSalesOrder.bind(ports);
  ports.createSalesOrder = async (input) => {
    const { loadCustomerSpokenLanguage } = await import(
      "@login-app/lib/sales-orders/sales-order-conversation-language.js"
    );
    const spoken = await loadCustomerSpokenLanguage(client, input.conversationId);
    return createSalesOrder({
      ...input,
      preferredLanguage: spoken || input.preferredLanguage,
    });
  };
  return ports;
}
