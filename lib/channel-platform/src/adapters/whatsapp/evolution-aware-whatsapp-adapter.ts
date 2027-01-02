import type {
  ChannelAdapterContext,
  ChannelAdapterPort,
  ChannelAdapterSendResult,
} from "../../ports/channel-adapter-port.js";
import type {
  NormalizedInboundMessageDto,
  OutboundChannelMessageDto,
  WebhookEnvelopeDto,
} from "../../dto/channel-dto.js";
import type { WhatsAppCloudAdapter } from "./whatsapp-cloud-adapter.js";
import { ValidationError } from "../../errors.js";

export type EvolutionOutboundCredentials = {
  baseUrl: string;
  apiKey: string;
  instanceName: string;
};

export type EvolutionAwareWhatsAppAdapterOptions = {
  meta: WhatsAppCloudAdapter;
  resolveActiveProvider: (companyId: string) => Promise<"meta_cloud" | "evolution_api" | "none">;
  resolveEvolutionCredentials: (companyId: string) => Promise<EvolutionOutboundCredentials | null>;
  fetchFn?: typeof fetch;
};

/**
 * Delegates Meta Cloud WhatsApp adapter for parse/normalize/format.
 * When the company active provider is evolution_api, sendOutbound uses Evolution HTTP.
 */
export class EvolutionAwareWhatsAppAdapter implements ChannelAdapterPort {
  readonly channelKey = "whatsapp";
  private readonly fetchFn: typeof fetch;

  constructor(private readonly options: EvolutionAwareWhatsAppAdapterOptions) {
    this.fetchFn = options.fetchFn ?? globalThis.fetch.bind(globalThis);
  }

  parseWebhookEvents(ctx: ChannelAdapterContext, rawPayload: Record<string, unknown>): WebhookEnvelopeDto[] {
    return this.options.meta.parseWebhookEvents(ctx, rawPayload);
  }

  parseWebhook(ctx: ChannelAdapterContext, rawPayload: Record<string, unknown>): WebhookEnvelopeDto {
    return this.options.meta.parseWebhook(ctx, rawPayload);
  }

  normalizeInbound(
    ctx: ChannelAdapterContext,
    payload: Record<string, unknown>,
  ): NormalizedInboundMessageDto {
    return this.options.meta.normalizeInbound(ctx, payload);
  }

  formatOutbound(
    ctx: ChannelAdapterContext,
    message: OutboundChannelMessageDto,
  ): Record<string, unknown> {
    return this.options.meta.formatOutbound(ctx, message);
  }

  async sendOutbound(
    ctx: ChannelAdapterContext,
    formattedPayload: Record<string, unknown>,
  ): Promise<ChannelAdapterSendResult> {
    const companyId = ctx.companyChannel.companyId;
    const active = await this.options.resolveActiveProvider(companyId);
    if (active === "none") {
      throw new ValidationError(
        "No active WhatsApp provider is selected for this company. Activate Evolution or Meta before sending. Message was not sent.",
      );
    }
    if (active !== "evolution_api") {
      return this.options.meta.sendOutbound(ctx, formattedPayload);
    }

    const creds = await this.options.resolveEvolutionCredentials(companyId);
    if (!creds) {
      throw new ValidationError("Evolution WhatsApp is active but instance credentials are missing.");
    }

    const payload = (formattedPayload.payload ?? formattedPayload) as Record<string, unknown>;
    const to = String(payload.to ?? "").replace(/\D/g, "");
    const textBody =
      payload.type === "text" && payload.text && typeof payload.text === "object"
        ? String((payload.text as { body?: string }).body ?? "").trim()
        : String(payload.body ?? "").trim();
    const image = payload.type === "image" && payload.image && typeof payload.image === "object"
      ? payload.image as { link?: string; caption?: string }
      : null;
    const imageUrl = typeof image?.link === "string" ? image.link.trim() : "";

    if (!to || (!textBody && !imageUrl)) {
      // Never silent-fall-back to Meta while Evolution is active.
      throw new ValidationError(
        "Evolution WhatsApp could not send this reply. Message was not sent via Meta.",
      );
    }

    const response = await this.fetchFn(
      imageUrl
        ? `${creds.baseUrl.replace(/\/+$/, "")}/message/sendMedia/${encodeURIComponent(creds.instanceName)}`
        : `${creds.baseUrl.replace(/\/+$/, "")}/message/sendText/${encodeURIComponent(creds.instanceName)}`,
      {
        method: "POST",
        headers: {
          apikey: creds.apiKey,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(
          imageUrl
            ? {
                number: to,
                mediatype: "image",
                media: imageUrl,
                caption: typeof image?.caption === "string" ? image.caption : "",
              }
            : { number: to, text: textBody },
        ),
      },
    );
    const body = (await response.json().catch(() => ({}))) as {
      key?: { id?: string };
      message?: string;
      error?: string;
    };
    if (!response.ok) {
      throw new ValidationError(
        body.message ?? body.error ?? `Evolution send failed (${response.status})`,
      );
    }
    return {
      externalMessageId: body.key?.id?.trim() || `evolution-${Date.now()}`,
      providerResponse: body as Record<string, unknown>,
    };
  }
}

export function createEvolutionAwareWhatsAppAdapter(
  options: EvolutionAwareWhatsAppAdapterOptions,
): EvolutionAwareWhatsAppAdapter {
  return new EvolutionAwareWhatsAppAdapter(options);
}
