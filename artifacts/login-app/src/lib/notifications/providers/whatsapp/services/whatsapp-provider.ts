import type { NotificationQueueItem } from "@/lib/notifications/types";
import type { WhatsAppRenderer } from "@/lib/notifications/providers/whatsapp/renderer/whatsapp-renderer";
import { WhatsAppDeliveryLogRepository } from "@/lib/notifications/providers/whatsapp/services/whatsapp-delivery-log-repository";
import { WhatsAppQueueConsumer } from "@/lib/notifications/providers/whatsapp/services/whatsapp-queue-consumer";
import { validateRecipientPhone } from "@/lib/notifications/providers/whatsapp/services/whatsapp-phone-validator";
import { resolveRecipientPhone } from "@/lib/notifications/providers/whatsapp/services/whatsapp-recipient-resolver";
import { resolveWhatsAppOutboundPhone } from "@/lib/notifications/providers/whatsapp/services/whatsapp-outbound-phone";
import { WhatsAppRetryPolicy } from "@/lib/notifications/providers/whatsapp/services/whatsapp-retry-policy";
import { WhatsAppProviderRejectedError } from "@/lib/notifications/providers/whatsapp/adapter/meta-whatsapp-transport";
import { decideWhatsAppQueueFailure } from "@/lib/notifications/providers/whatsapp/services/whatsapp-send-outcome";
import { WhatsAppSettingsRepository } from "@/lib/notifications/providers/whatsapp/services/whatsapp-settings-repository";
import {
  assertLegacyRegistryTemplateSendable,
  planPurposeTemplate,
  planSessionFreeformText,
  type MetaApprovedTemplateRecord,
} from "@/lib/notifications/providers/whatsapp/services/whatsapp-outbound-message-policy";
import {
  mapMetaWhatsAppTemplateProviderError,
  WhatsAppTemplateConfigurationError,
} from "@/lib/notifications/providers/whatsapp/services/whatsapp-template-configuration-error";
import {
  resolveCompanyWhatsAppTemplateByMetaName,
  resolveCompanyWhatsAppTemplateForPurpose,
} from "@/lib/notifications/providers/whatsapp/services/whatsapp-company-templates";
import { bookingTemplateParametersResolved } from "@/lib/notifications/providers/whatsapp/templates/whatsapp-template-registry";
import {
  loadWhatsAppLastInboundAtForRecipient,
  resolveTrustedWhatsAppSessionWindowOpen,
} from "@/lib/notifications/providers/whatsapp/services/whatsapp-session-window";
import type { WhatsAppMessagePurpose } from "@/lib/notifications/providers/whatsapp/templates/whatsapp-purpose-templates";
import type {
  CompanyWhatsAppSettings,
  MetaWhatsAppConfig,
  WhatsAppDeliveryResult,
  WhatsAppTransport,
  WhatsAppTransportHealthResult,
} from "@/lib/notifications/providers/whatsapp/types/whatsapp-types";
import { WHATSAPP_PROVIDER } from "@/lib/notifications/providers/whatsapp/types/whatsapp-types";
import type { WhatsAppMessagesCommercialPort } from "@workspace/channel-platform";
import type { SupabaseClient } from "@supabase/supabase-js";
import { reconcileCampaignRecipientSendSuccess } from "@/lib/campaigns/reconcile-campaign-recipient-delivery";

export type WhatsAppProviderOptions = {
  /** Required — callers cannot construct a production-capable sender without commercial enforcement. */
  whatsappMessagesCommercial: WhatsAppMessagesCommercialPort;
};

export type WhatsAppProviderProcessResult = {
  processed: number;
  completed: number;
  failed: number;
  results: WhatsAppDeliveryResult[];
};

/** Consumes whatsapp channel queue items — no business rules. */
export class WhatsAppProvider {
  constructor(
    private readonly client: SupabaseClient,
    private readonly transport: WhatsAppTransport,
    private readonly renderer: WhatsAppRenderer,
    private readonly queueConsumer: WhatsAppQueueConsumer,
    private readonly settingsRepository: WhatsAppSettingsRepository,
    private readonly deliveryLogRepository: WhatsAppDeliveryLogRepository,
    private readonly whatsappMessagesCommercial: WhatsAppMessagesCommercialPort,
  ) {}

  private async assertCommercialAccess(companyId: string): Promise<void> {
    const scopedCompanyId = companyId?.trim();
    if (!scopedCompanyId) {
      throw new Error("WhatsApp commercial access unavailable.");
    }
    const access = await this.whatsappMessagesCommercial.checkAccess({
      companyId: scopedCompanyId,
    });
    if (!access.allowed) {
      throw new Error(
        access.reason === "quota_exceeded"
          ? "WhatsApp message quota exceeded."
          : access.reason === "not_entitled"
            ? "WhatsApp channel is not entitled."
            : "WhatsApp commercial access unavailable.",
      );
    }
  }

  private isEvolutionTransport(): boolean {
    return this.transport.provider === "evolution_api";
  }

  /**
   * Delivery-log persistence must not turn an accepted provider send into a
   * failed API response. A client retry after that false failure would send again.
   */
  private async appendDeliveryLog(result: WhatsAppDeliveryResult): Promise<void> {
    try {
      await this.deliveryLogRepository.append(result);
    } catch (error) {
      console.error("[whatsapp.delivery-log] persistence failed after provider outcome", {
        companyId: result.companyId,
        status: result.status,
        messageIdPresent: Boolean(result.messageId),
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  async healthCheck(
    companyId: string,
  ): Promise<WhatsAppTransportHealthResult & { enabled: boolean }> {
    if (this.isEvolutionTransport()) {
      const result = await this.transport.healthCheck(this.emptyMetaConfig());
      return { ...result, enabled: true };
    }
    const settings = await this.settingsRepository.getSecure(companyId);
    if (!settings?.enabled) {
      return {
        ok: false,
        provider: this.transport.provider,
        latencyMs: 0,
        enabled: false,
        error: "WhatsApp provider is disabled",
      };
    }
    const result = await this.transport.healthCheck(this.toMetaConfig(settings));
    return { ...result, enabled: true };
  }

  /**
   * Session freeform text (Meta type: text).
   * 24h window is derived server-side from channel_sessions.last_inbound_at —
   * client sessionWindowOpen is ignored. Does not use generic_system. No Email fallback.
   */
  async sendFreeformText(
    companyId: string,
    recipientPhone: string,
    text: string,
    _options?: { sessionWindowOpen?: boolean },
  ): Promise<WhatsAppDeliveryResult> {
    await this.assertCommercialAccess(companyId);
    const settings = await this.settingsRepository.getSecure(companyId);
    if (!this.isEvolutionTransport() && !settings?.enabled) {
      throw new Error("WhatsApp provider is disabled");
    }
    if (settings) this.assertCredentialsSendable(settings);

    const outbound = resolveWhatsAppOutboundPhone({ phone: recipientPhone });
    const phoneValidation = outbound.ok
      ? validateRecipientPhone(outbound.phone)
      : { valid: false as const, normalized: null, error: outbound.reason };
    if (!phoneValidation.valid || !phoneValidation.normalized) {
      throw new Error(`Invalid recipient phone: ${phoneValidation.error ?? "invalid"}`);
    }

    // Ignore client-provided sessionWindowOpen. Missing session / timestamp ⇒ closed.
    let lastInboundAt: string | null = null;
    try {
      lastInboundAt = await loadWhatsAppLastInboundAtForRecipient(this.client, {
        companyId,
        recipientPhone: phoneValidation.normalized,
      });
    } catch {
      lastInboundAt = null;
    }
    const sessionWindowOpen = resolveTrustedWhatsAppSessionWindowOpen(lastInboundAt);

    const plan = planSessionFreeformText({
      text,
      sessionWindowOpen,
      languageCode: settings?.defaultLanguage ?? "en",
    });

    const started = Date.now();
    try {
      const sendResult = await this.transport.send(
        {
          to: phoneValidation.normalized,
          templateKey: null,
          templateId: null,
          languageCode: plan.languageCode,
          bodyParameters: [],
          fallbackText: plan.text,
        },
        settings ? this.toMetaConfig(settings) : this.emptyMetaConfig(),
      );

      return {
        queueId: "delivery-dispatch",
        notificationId: null,
        companyId,
        provider: this.transport.provider,
        status: "completed",
        durationMs: Date.now() - started,
        attempts: 1,
        lastError: null,
        recipientPhone,
        messageId: sendResult.messageId,
        templateKey: null,
        timestamp: new Date().toISOString(),
      };
    } catch (error) {
      if (error instanceof WhatsAppTemplateConfigurationError) throw error;
      const message = error instanceof Error ? error.message : String(error);
      const mapped = mapMetaWhatsAppTemplateProviderError(message);
      if (mapped) throw mapped;
      throw new Error(`WhatsApp dispatch failed: ${message}`);
    }
  }

  /**
   * Purpose-specific Meta template. Requires a synced company row with Meta status APPROVED.
   * Never substitutes hello_world for transactional purposes. No Email fallback.
   */
  async sendPurposeTemplate(
    companyId: string,
    recipientPhone: string,
    purpose: WhatsAppMessagePurpose,
    params: Record<string, string>,
    options?: {
      approvedTemplates?: MetaApprovedTemplateRecord[] | null;
      freeformText?: string;
      languageCode?: string;
    },
  ): Promise<WhatsAppDeliveryResult> {
    await this.assertCommercialAccess(companyId);
    const settings = await this.settingsRepository.getSecure(companyId);
    if (!this.isEvolutionTransport() && !settings?.enabled) {
      throw new Error("WhatsApp provider is disabled");
    }
    if (settings) this.assertCredentialsSendable(settings);

    // Evolution is text-first: Meta templates are Meta-only.
    if (this.isEvolutionTransport()) {
      const text = (options?.freeformText ?? "").trim();
      if (!text) {
        throw new Error(
          "Evolution WhatsApp requires freeform text for purpose sends (Meta templates are Meta-only).",
        );
      }
      const outbound = resolveWhatsAppOutboundPhone({ phone: recipientPhone });
      const phoneValidation = outbound.ok
        ? validateRecipientPhone(outbound.phone)
        : { valid: false as const, normalized: null, error: outbound.reason };
      if (!phoneValidation.valid || !phoneValidation.normalized) {
        throw new Error(`Invalid recipient phone: ${phoneValidation.error ?? "invalid"}`);
      }
      const started = Date.now();
      const sendResult = await this.transport.send(
        {
          to: phoneValidation.normalized,
          templateKey: null,
          templateId: null,
          languageCode: settings?.defaultLanguage ?? "en",
          bodyParameters: [],
          fallbackText: text,
        },
        settings ? this.toMetaConfig(settings) : this.emptyMetaConfig(),
      );
      return {
        queueId: "purpose-dispatch",
        notificationId: null,
        companyId,
        provider: this.transport.provider,
        status: "completed",
        durationMs: Date.now() - started,
        attempts: 1,
        lastError: null,
        recipientPhone,
        messageId: sendResult.messageId,
        templateKey: null,
        timestamp: new Date().toISOString(),
      };
    }

    const companyTemplate = await resolveCompanyWhatsAppTemplateForPurpose(this.client, {
      companyId,
      purpose,
      languageCode: options?.languageCode ?? settings!.defaultLanguage,
    });

    const plan = planPurposeTemplate({
      purpose,
      params,
      companyTemplate: companyTemplate
        ? {
            purposeKey: String(companyTemplate.purposeKey),
            metaTemplateName: companyTemplate.metaTemplateName,
            languageCode: companyTemplate.languageCode,
            metaStatus: companyTemplate.metaStatus,
          }
        : null,
      bindings: settings!.templateBindings ?? {},
      approvedTemplates: options?.approvedTemplates,
      text: options?.freeformText,
    });

    const outbound = resolveWhatsAppOutboundPhone({ phone: recipientPhone });
    const phoneValidation = outbound.ok
      ? validateRecipientPhone(outbound.phone)
      : { valid: false as const, normalized: null, error: outbound.reason };
    if (!phoneValidation.valid || !phoneValidation.normalized) {
      throw new Error(`Invalid recipient phone: ${phoneValidation.error ?? "invalid"}`);
    }

    const started = Date.now();
    try {
      const sendResult = await this.transport.send(
        {
          to: phoneValidation.normalized,
          templateKey: plan.templateKey,
          templateId: plan.templateId,
          languageCode: plan.languageCode,
          bodyParameters: plan.bodyParameters,
          fallbackText: plan.text || plan.templateId,
        },
        this.toMetaConfig(settings!),
      );

      return {
        queueId: "purpose-dispatch",
        notificationId: null,
        companyId,
        provider: this.transport.provider,
        status: "completed",
        durationMs: Date.now() - started,
        attempts: 1,
        lastError: null,
        recipientPhone,
        messageId: sendResult.messageId,
        templateKey: plan.templateKey,
        timestamp: new Date().toISOString(),
      };
    } catch (error) {
      if (error instanceof WhatsAppTemplateConfigurationError) throw error;
      const message = error instanceof Error ? error.message : String(error);
      const mapped = mapMetaWhatsAppTemplateProviderError(message, {
        purpose,
        metaName: plan.templateId,
        language: plan.languageCode,
      });
      if (mapped) throw mapped;
      throw new Error(`WhatsApp dispatch failed: ${message}`);
    }
  }

  async sendTestMessage(companyId: string, recipientPhone: string): Promise<WhatsAppDeliveryResult> {
    await this.assertCommercialAccess(companyId);
    const settings = await this.settingsRepository.getSecure(companyId);
    if (!this.isEvolutionTransport() && !settings?.enabled) {
      throw new Error("WhatsApp provider is disabled");
    }
    if (settings) this.assertCredentialsSendable(settings);

    // D5.1 — test messages use canonical outbound resolution (no Egypt-guess).
    const outbound = resolveWhatsAppOutboundPhone({ phone: recipientPhone });
    const phoneValidation = outbound.ok
      ? validateRecipientPhone(outbound.phone)
      : { valid: false as const, normalized: null, error: outbound.reason };
    if (!phoneValidation.valid || !phoneValidation.normalized) {
      throw new Error(`Invalid recipient phone: ${phoneValidation.error ?? "invalid"}`);
    }

    if (this.isEvolutionTransport()) {
      const started = Date.now();
      try {
        const sendResult = await this.transport.send(
          {
            to: phoneValidation.normalized,
            templateKey: null,
            templateId: null,
            languageCode: "en",
            bodyParameters: [],
            fallbackText: "WhatsApp connection test",
          },
          settings ? this.toMetaConfig(settings) : this.emptyMetaConfig(),
        );
        const result: WhatsAppDeliveryResult = {
          queueId: "test",
          notificationId: null,
          companyId,
          provider: this.transport.provider,
          status: "completed",
          durationMs: Date.now() - started,
          attempts: 1,
          lastError: null,
          recipientPhone,
          messageId: sendResult.messageId,
          templateKey: null,
          timestamp: new Date().toISOString(),
        };
        await this.appendDeliveryLog(result);
        return result;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const result: WhatsAppDeliveryResult = {
          queueId: "test",
          notificationId: null,
          companyId,
          provider: this.transport.provider,
          status: "failed",
          durationMs: Date.now() - started,
          attempts: 1,
          lastError: message,
          recipientPhone,
          messageId: null,
          templateKey: null,
          timestamp: new Date().toISOString(),
        };
        await this.appendDeliveryLog(result);
        throw error;
      }
    }

    const companyTemplate = await resolveCompanyWhatsAppTemplateForPurpose(this.client, {
      companyId,
      purpose: "connection_test",
      languageCode: "en_US",
    });
    const plan = planPurposeTemplate({
      purpose: "connection_test",
      params: {},
      companyTemplate: companyTemplate
        ? {
            purposeKey: String(companyTemplate.purposeKey),
            metaTemplateName: companyTemplate.metaTemplateName,
            languageCode: companyTemplate.languageCode,
            metaStatus: companyTemplate.metaStatus,
          }
        : null,
      text: "WhatsApp connection test",
    });

    const started = Date.now();
    try {
      const sendResult = await this.transport.send(
        {
          to: phoneValidation.normalized,
          templateKey: plan.templateKey,
          templateId: plan.templateId,
          languageCode: plan.languageCode,
          bodyParameters: plan.bodyParameters,
          fallbackText: plan.text || "WhatsApp connection test",
        },
        this.toMetaConfig(settings!),
      );

      const result: WhatsAppDeliveryResult = {
        queueId: "test",
        notificationId: null,
        companyId,
        provider: WHATSAPP_PROVIDER,
        status: "completed",
        durationMs: Date.now() - started,
        attempts: 1,
        lastError: null,
        recipientPhone,
        messageId: sendResult.messageId,
        templateKey: plan.templateKey,
        timestamp: new Date().toISOString(),
      };
      await this.appendDeliveryLog(result);
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const mapped =
        error instanceof WhatsAppTemplateConfigurationError
          ? error
          : mapMetaWhatsAppTemplateProviderError(message, {
              purpose: "connection_test",
              metaName: plan.templateId,
              language: plan.languageCode,
            });
      const failMessage = mapped?.message ?? message;
      const result: WhatsAppDeliveryResult = {
        queueId: "test",
        notificationId: null,
        companyId,
        provider: WHATSAPP_PROVIDER,
        status: "failed",
        durationMs: Date.now() - started,
        attempts: 1,
        lastError: failMessage,
        recipientPhone,
        messageId: null,
        templateKey: plan.templateKey,
        timestamp: new Date().toISOString(),
      };
      await this.appendDeliveryLog(result);
      throw mapped ?? error;
    }
  }

  async processPending(companyId: string, limit = 25): Promise<WhatsAppProviderProcessResult> {
    const settings = await this.settingsRepository.getSecure(companyId);
    // Evolution can drain the queue when active even if Meta "enabled" is off.
    if (!settings) {
      return { processed: 0, completed: 0, failed: 0, results: [] };
    }
    if (!settings.enabled && !this.isEvolutionTransport()) {
      return { processed: 0, completed: 0, failed: 0, results: [] };
    }

    const retryPolicy = new WhatsAppRetryPolicy(settings.maxRetryCount);
    const pending = await this.queueConsumer.listPendingWhatsApp(companyId, limit);
    const results: WhatsAppDeliveryResult[] = [];
    let completed = 0;
    let failed = 0;

    for (const item of pending) {
      const result = await this.processQueueItem(item, settings, retryPolicy);
      results.push(result);
      if (result.status === "completed") completed += 1;
      else failed += 1;
    }

    return {
      processed: pending.length,
      completed,
      failed,
      results,
    };
  }

  private async processQueueItem(
    item: NotificationQueueItem,
    settings: CompanyWhatsAppSettings,
    retryPolicy: WhatsAppRetryPolicy,
  ): Promise<WhatsAppDeliveryResult> {
    const started = Date.now();
    const params = this.extractParams(item.payload);
    const event = String(item.payload.event ?? "generic_system");
    const attempts = item.retryCount + 1;

    await this.queueConsumer.markProcessing(item.companyId, item.id);
    let providerAttempted = false;
    let acceptedMessageId: string | null = null;

    try {
      this.assertCredentialsSendable(settings);

      const recipient = await resolveRecipientPhone(this.client, {
        ...params,
        companyId: params.companyId || item.companyId,
      });
      if (!recipient.phone) {
        const reason = recipient.validation.error ?? recipient.optIn.reason ?? "no_recipient";
        throw new Error(`Recipient phone unavailable: ${reason}`);
      }

      const languageCode = params.language ?? params.locale ?? settings.defaultLanguage;
      const rendered = this.renderer.renderEvent(event, params, languageCode);
      if (
        (event === "appointment_created" || event === "appointment_updated" || event === "appointment_cancelled") &&
        !bookingTemplateParametersResolved(rendered.bodyParameters)
      ) {
        throw new WhatsAppTemplateConfigurationError(
          "template_params_invalid",
          `Refusing to send ${event} because a WhatsApp template variable is empty or unresolved.`,
          { purpose: event, metaName: rendered.templateId ?? undefined, language: rendered.languageCode ?? undefined },
        );
      }

      let companyTemplate: {
        purposeKey: string;
        metaTemplateName: string;
        languageCode: string;
        metaStatus: string;
      } | null = null;
      let companyTemplateLookupError = false;
      const templateId = String(rendered.templateId ?? "").trim();
      const isConnectionTestHelloWorld =
        event === "connection_test" && templateId.toLowerCase() === "hello_world";
      if (!isConnectionTestHelloWorld) {
        try {
          const row = await resolveCompanyWhatsAppTemplateByMetaName(this.client, {
            companyId: item.companyId,
            metaTemplateName: templateId,
            languageCode: rendered.languageCode,
          });
          companyTemplate = row
            ? {
                purposeKey: String(row.purposeKey),
                metaTemplateName: row.metaTemplateName,
                languageCode: row.languageCode,
                metaStatus: row.metaStatus,
              }
            : null;
        } catch {
          companyTemplateLookupError = true;
        }
      }

      assertLegacyRegistryTemplateSendable({
        templateId,
        event,
        languageCode: rendered.languageCode,
        companyTemplate,
        companyTemplateLookupError,
        approvedTemplates: null,
      });

      try {
        await this.assertCommercialAccess(item.companyId);
      } catch (commercialError) {
        const denialMessage =
          commercialError instanceof Error
            ? commercialError.message
            : "WhatsApp commercial access unavailable.";
        // Entitlement/quota denials are terminal — never reschedule Meta sends.
        await this.queueConsumer.markFailed(
          item.companyId,
          item.id,
          denialMessage,
          item.retryCount,
          undefined,
        );
        const denied: WhatsAppDeliveryResult = {
          queueId: item.id,
          notificationId: item.notificationId,
          companyId: item.companyId,
          provider: WHATSAPP_PROVIDER,
          status: "failed",
          durationMs: Date.now() - started,
          attempts,
          lastError: denialMessage,
          recipientPhone: recipient.phone,
          messageId: null,
          templateKey: rendered.templateKey,
          timestamp: new Date().toISOString(),
        };
        await this.deliveryLogRepository.append(denied).catch(() => undefined);
        return denied;
      }

      providerAttempted = true;
      const sendResult = await this.transport.send(
        {
          to: recipient.phone,
          templateKey: rendered.templateKey,
          templateId: rendered.templateId,
          languageCode: rendered.languageCode,
          bodyParameters: rendered.bodyParameters,
          fallbackText: rendered.fallbackText,
        },
        this.toMetaConfig(settings),
      );

      const messageId = sendResult.messageId?.trim() ?? "";
      if (!messageId) {
        throw new Error("WhatsApp API did not return an outbound message id.");
      }
      acceptedMessageId = messageId;

      await this.queueConsumer.markCompleted(item.companyId, item.id);

      await this.whatsappMessagesCommercial
        .recordUsage({
          companyId: item.companyId,
          externalMessageId: messageId,
          usageSource: "notification_queue",
          referenceType: "notification_queue",
          referenceId: item.id,
        })
        .catch(() => undefined);

      const result: WhatsAppDeliveryResult = {
        queueId: item.id,
        notificationId: item.notificationId,
        companyId: item.companyId,
        provider: WHATSAPP_PROVIDER,
        status: "completed",
        durationMs: Date.now() - started,
        attempts,
        lastError: null,
        recipientPhone: recipient.phone,
        messageId,
        templateKey: rendered.templateKey,
        timestamp: new Date().toISOString(),
      };
      await this.appendDeliveryLog(result);
      // Campaign WhatsApp: link Meta wamid onto marketing_campaign_recipients
      // via company_id + notification_queue_id (no phone matching).
      await reconcileCampaignRecipientSendSuccess(this.client, {
        companyId: item.companyId,
        queueId: item.id,
        providerMessageId: messageId,
      }).catch(() => undefined);
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const decision = decideWhatsAppQueueFailure({
        providerAttempted,
        acceptedMessageId,
        confirmedRejection: error instanceof WhatsAppProviderRejectedError,
      });
      if (decision.action === "complete_without_resend") {
        await this.queueConsumer.markCompleted(item.companyId, item.id).catch(() => undefined);
        const result: WhatsAppDeliveryResult = {
          queueId: item.id,
          notificationId: item.notificationId,
          companyId: item.companyId,
          provider: WHATSAPP_PROVIDER,
          status: "completed",
          durationMs: Date.now() - started,
          attempts,
          lastError: message,
          recipientPhone: null,
          messageId: decision.messageId,
          templateKey: null,
          timestamp: new Date().toISOString(),
        };
        await this.deliveryLogRepository.append(result).catch(() => undefined);
        return result;
      }
      if (decision.action === "hold_without_resend") {
        await this.queueConsumer.noteAmbiguousHold(item.companyId, item.id, message);
        const held: WhatsAppDeliveryResult = {
          queueId: item.id,
          notificationId: item.notificationId,
          companyId: item.companyId,
          provider: WHATSAPP_PROVIDER,
          status: "failed",
          durationMs: Date.now() - started,
          attempts,
          lastError: message,
          recipientPhone: null,
          messageId: null,
          templateKey: null,
          timestamp: new Date().toISOString(),
        };
        await this.deliveryLogRepository.append(held).catch(() => undefined);
        return held;
      }

      const retry = retryPolicy.evaluate(item.retryCount);
      const rescheduleAt = retry.shouldRetry
        ? new Date(Date.now() + retry.delayMs).toISOString()
        : undefined;

      await this.queueConsumer.markFailed(
        item.companyId,
        item.id,
        message,
        retry.nextAttempt,
        rescheduleAt,
      );

      const result: WhatsAppDeliveryResult = {
        queueId: item.id,
        notificationId: item.notificationId,
        companyId: item.companyId,
        provider: WHATSAPP_PROVIDER,
        status: "failed",
        durationMs: Date.now() - started,
        attempts,
        lastError: message,
        recipientPhone: null,
        messageId: null,
        templateKey: null,
        timestamp: new Date().toISOString(),
      };
      await this.deliveryLogRepository.append(result);
      return result;
    }
  }

  private extractParams(payload: Record<string, unknown>): Record<string, string> {
    const raw = payload.params;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    return Object.fromEntries(
      Object.entries(raw as Record<string, unknown>).map(([key, value]) => [key, String(value ?? "")]),
    );
  }

  private emptyMetaConfig(): MetaWhatsAppConfig {
    return {
      accessToken: "",
      phoneNumberId: "",
      businessAccountId: "",
      webhookVerifyToken: "",
      defaultLanguage: "en",
    };
  }

  private assertCredentialsSendable(settings: CompanyWhatsAppSettings): void {
    if (this.isEvolutionTransport()) return;
    if (settings.tokenStatus === "missing" || !settings.hasAccessToken) {
      throw new Error(
        "WhatsApp access token is missing. Update Settings → WhatsApp credentials.",
      );
    }
    if (settings.tokenStatus === "expired") {
      const when = settings.tokenExpiresAt ? ` Token expired at ${settings.tokenExpiresAt}.` : "";
      const last = settings.lastAuthError?.trim()
        ? ` Last Meta error: ${settings.lastAuthError.trim()}`
        : "";
      throw new Error(
        `WhatsApp access token is expired.${when}${last} Update Settings → WhatsApp credentials and run Test Connection.`.trim(),
      );
    }
    if (settings.tokenStatus === "invalid") {
      throw new Error(
        settings.lastAuthError?.trim() ||
          "WhatsApp access token is invalid. Update Settings → WhatsApp credentials.",
      );
    }
    if (settings.tokenExpiresAt) {
      const expiresAt = Date.parse(settings.tokenExpiresAt);
      if (!Number.isNaN(expiresAt) && expiresAt <= Date.now()) {
        throw new Error(
          `WhatsApp access token is expired. Token expired at ${settings.tokenExpiresAt}. Update Settings → WhatsApp credentials and run Test Connection.`,
        );
      }
    }
  }

  private toMetaConfig(settings: CompanyWhatsAppSettings): MetaWhatsAppConfig {
    return {
      accessToken: settings.accessToken,
      phoneNumberId: settings.phoneNumberId,
      businessAccountId: settings.businessAccountId,
      webhookVerifyToken: settings.webhookVerifyToken,
      apiVersion: settings.apiVersion,
      appSecret: settings.appSecret || undefined,
      defaultLanguage: settings.defaultLanguage,
    };
  }
}

export function createWhatsAppProvider(
  client: SupabaseClient,
  transport: WhatsAppTransport,
  renderer: WhatsAppRenderer,
  options: WhatsAppProviderOptions,
): WhatsAppProvider {
  if (!options?.whatsappMessagesCommercial) {
    throw new Error(
      "WhatsAppMessagesCommercialPort is required — cannot construct WhatsApp sender without commercial enforcement.",
    );
  }
  return new WhatsAppProvider(
    client,
    transport,
    renderer,
    new WhatsAppQueueConsumer(client),
    new WhatsAppSettingsRepository(client),
    new WhatsAppDeliveryLogRepository(client),
    options.whatsappMessagesCommercial,
  );
}
