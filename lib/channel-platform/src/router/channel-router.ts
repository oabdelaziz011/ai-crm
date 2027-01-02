import { randomUUID } from "@workspace/platform-crypto";
import type { ChannelAdapterPort, ChannelAdapterRegistryPort } from "../ports/channel-adapter-port.js";
import type { ChannelTelemetryPort } from "../ports/telemetry-port.js";
import type { ChannelPlatformPorts } from "../ports/channel-platform-ports.js";
import type { InboundRouteRequestDto, InboundRouteResponseDto, WebhookEnvelopeDto } from "../dto/channel-dto.js";
import { CHANNEL_PLATFORM_PERMISSIONS } from "../constants.js";
import { PermissionDeniedError, ValidationError } from "../errors.js";
import type { ServiceContext } from "../types.js";
import { InboundMessagePipeline } from "../pipelines/inbound-message-pipeline.js";
import {
  DeliveryStatusPipeline,
  type DeliveryStatusProcessResponse,
} from "../pipelines/delivery-status-pipeline.js";
import {
  buildWebhookAdapterClassificationLog,
  logWebhookAdapterClassification,
} from "../debug/webhook-adapter-classification.js";
import { waTraceOnDeliveryStatus } from "../debug/whatsapp-conversation-trace-bridge.js";
import { assertWebhookCompanyChannel } from "../webhooks/webhook-channel-guards.js";
import type { CampaignDeliveryReconcilePort } from "../ports/campaign-delivery-reconcile-port.js";
import {
  assertInboundChannelCommercialAccess,
  ChannelCommercialNotEntitledError,
} from "../services/assert-channel-commercial-access.js";

export type WebhookRouteSingleResponse =
  | { kind: "inbound"; result: InboundRouteResponseDto }
  | { kind: "delivery_status"; result: DeliveryStatusProcessResponse }
  | { kind: "ignored"; reason: string; idempotencyKey?: string };

export type WebhookRouteResponse =
  | WebhookRouteSingleResponse
  | {
      kind: "batch";
      results: WebhookRouteSingleResponse[];
      primary?: InboundRouteResponseDto;
    };

function resolveWebhookEnvelopes(
  adapter: ChannelAdapterPort,
  ctx: Parameters<NonNullable<ChannelAdapterPort["parseWebhook"]>>[0],
  rawPayload: Record<string, unknown>,
): WebhookEnvelopeDto[] {
  if (adapter.parseWebhookEvents) {
    return adapter.parseWebhookEvents(ctx, rawPayload);
  }

  if (adapter.parseWebhook) {
    return [adapter.parseWebhook(ctx, rawPayload)];
  }

  throw new ValidationError(`Channel adapter ${adapter.channelKey} does not support webhooks.`);
}

export class ChannelRouter {
  constructor(
    private readonly inboundPipeline: InboundMessagePipeline,
    private readonly deliveryStatusPipeline: DeliveryStatusPipeline,
    private readonly adapterRegistry: ChannelAdapterRegistryPort,
    private readonly ports: ChannelPlatformPorts,
    private readonly telemetry: ChannelTelemetryPort,
    private readonly campaignDeliveryReconciler?: CampaignDeliveryReconcilePort,
  ) {}

  async routeInbound(ctx: ServiceContext, request: InboundRouteRequestDto): Promise<InboundRouteResponseDto> {
    this.assertCompanyAccess(ctx, request.companyId);

    const response = await this.inboundPipeline.process(ctx, request);

    await this.telemetry.recordInboundRouted({
      inboundEventId: response.inboundEventId,
      companyId: request.companyId,
      companyChannelId: request.companyChannelId,
      channelKey: request.channelKey,
      conversationId: response.conversationId,
      duplicate: response.duplicate ?? false,
    });

    return response;
  }

  async routeWebhook(
    ctx: ServiceContext,
    request: {
      companyId: string;
      companyChannelId: string;
      channelKey: string;
      rawPayload: Record<string, unknown>;
      executeAi?: boolean;
      runtimeConfig?: InboundRouteRequestDto["runtimeConfig"];
      aiAssistantId?: string;
      aiEmployeeId?: string;
      employeeConversationMetadata?: Record<string, unknown>;
      trace?: InboundRouteRequestDto["trace"];
      requestId?: string | null;
    },
  ): Promise<WebhookRouteResponse> {
    const companyChannel = await this.ports.registry.getCompanyChannel(request.companyChannelId);
    assertWebhookCompanyChannel(companyChannel, request.channelKey);

    try {
      await assertInboundChannelCommercialAccess(this.ports.channelCommercialEntitlement, {
        companyId: request.companyId,
        channelKey: request.channelKey,
      });
    } catch (error) {
      if (error instanceof ChannelCommercialNotEntitledError) {
        return {
          kind: "ignored",
          reason: "channel_not_entitled",
        };
      }
      throw error;
    }

    const adapter = this.adapterRegistry.require(request.channelKey);
    let envelopes: WebhookEnvelopeDto[];

    try {
      envelopes = resolveWebhookEnvelopes(adapter, { companyChannel }, request.rawPayload);
    } catch (error) {
      request.trace?.step("webhook.diag", {
        stage: "router.adapter_parse_failed",
        error: error instanceof Error ? error.message : "adapter_parse_failed",
      });
      throw error;
    }

    if (envelopes.length === 0) {
      // Meta retries non-2xx webhook deliveries. WhatsApp already acknowledges
      // unroutable events; Instagram and Messenger must do the same for
      // watermark-only reads, echoes, deletions, and other non-message payloads.
      if (
        request.channelKey === "whatsapp" ||
        request.channelKey === "instagram" ||
        request.channelKey === "messenger"
      ) {
        request.trace?.step("webhook.diag", {
          stage: "router.no_routable_events",
          channelKey: request.channelKey,
        });
        return { kind: "ignored", reason: "no_routable_events" };
      }
      throw new ValidationError(`${request.channelKey} webhook payload did not contain routable events.`);
    }

    request.trace?.step("webhook.adapter_parsed", {
      parsedEventCount: envelopes.length,
      eventTypes: envelopes.map((envelope) => envelope.eventType),
    });

    const results: WebhookRouteSingleResponse[] = [];
    let primaryInbound: InboundRouteResponseDto | undefined;

    for (const envelope of envelopes) {
      const adapterClassification = buildWebhookAdapterClassificationLog({
        channelKey: request.channelKey,
        requestId: request.requestId ?? null,
        envelope,
        parsedEventCount: envelopes.length,
      });
      logWebhookAdapterClassification(adapterClassification);
      request.trace?.step("webhook.diag", adapterClassification);

      if (envelope.eventType === "message.status" || envelope.eventType === "message.read") {
        request.trace?.step("webhook.diag", {
          stage: "router.delivery_status_only",
          eventType: envelope.eventType,
          externalMessageId: envelope.externalMessageId ?? null,
        });

        const status =
          envelope.eventType === "message.read"
            ? "read"
            : (envelope.payload.deliveryStatus as "sent" | "delivered" | "read" | "failed");

        const result = await this.deliveryStatusPipeline.process(ctx, {
          companyId: request.companyId,
          companyChannelId: request.companyChannelId,
          externalMessageId: envelope.externalMessageId ?? "",
          status,
          providerResponse:
            typeof envelope.payload.providerResponse === "object" && envelope.payload.providerResponse
              ? (envelope.payload.providerResponse as Record<string, unknown>)
              : undefined,
          errorMessage:
            typeof envelope.payload.errorMessage === "string" ? envelope.payload.errorMessage : undefined,
        });

        // Campaign WhatsApp path: reconcile marketing_campaign_recipients by
        // company_id + provider_message_id. Never creates conversations.
        if (this.campaignDeliveryReconciler && envelope.externalMessageId?.trim()) {
          try {
            await this.campaignDeliveryReconciler.reconcileDeliveryStatus({
              companyId: request.companyId,
              providerMessageId: envelope.externalMessageId,
              status,
            });
          } catch {
            // Non-fatal — conversational delivery status already applied above.
          }
        }

        // Observability only: correlate delivery/read back to the inbound TRACE.
        waTraceOnDeliveryStatus(envelope.externalMessageId, status);

        await this.telemetry.recordOutboundDispatched({
          kind: "delivery_status",
          companyId: request.companyId,
          companyChannelId: request.companyChannelId,
          channelKey: request.channelKey,
          externalMessageId: envelope.externalMessageId,
          deliveryStatus: result.deliveryStatus,
          updated: result.updated,
        });

        results.push({ kind: "delivery_status", result });
        continue;
      }

      if (envelope.eventType !== "message.received") {
        results.push({
          kind: "ignored",
          reason: `unsupported_event_type:${envelope.eventType}`,
          idempotencyKey: envelope.idempotencyKey,
        });
        continue;
      }

      const result = await this.routeInbound(ctx, {
        companyId: request.companyId,
        companyChannelId: request.companyChannelId,
        channelKey: request.channelKey,
        source: "webhook",
        idempotencyKey: envelope.idempotencyKey || randomUUID(),
        externalThreadId: envelope.externalThreadId,
        externalMessageId: envelope.externalMessageId,
        senderExternalId:
          typeof envelope.payload.senderExternalId === "string" ? envelope.payload.senderExternalId : null,
        payload: envelope.payload,
        executeAi: request.executeAi,
        runtimeConfig: request.runtimeConfig,
        aiAssistantId: request.aiAssistantId,
        aiEmployeeId: request.aiEmployeeId,
        employeeConversationMetadata: request.employeeConversationMetadata,
        trace: request.trace,
        requestId: request.requestId ?? null,
      });

      primaryInbound = result;
      results.push({ kind: "inbound", result });
    }

    if (results.length === 1) {
      return results[0]!;
    }

    return {
      kind: "batch",
      results,
      primary: primaryInbound,
    };
  }

  private assertCompanyAccess(ctx: ServiceContext, companyId: string): void {
    // Webhook platform context is super-admin with no active company. Dashboard
    // super admins keep a companyId and stay inside that company.
    if (ctx.isSuperAdmin && !ctx.companyId) return;
    if (!ctx.companyId || ctx.companyId !== companyId) {
      throw new PermissionDeniedError(CHANNEL_PLATFORM_PERMISSIONS.route);
    }
  }
}
