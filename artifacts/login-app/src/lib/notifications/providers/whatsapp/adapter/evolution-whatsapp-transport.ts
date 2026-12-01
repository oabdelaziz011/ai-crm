import type {
  MetaWhatsAppConfig,
  WhatsAppOutboundMessage,
  WhatsAppProviderKind,
  WhatsAppTransport,
  WhatsAppTransportHealthResult,
  WhatsAppTransportSendResult,
} from "@/lib/notifications/providers/whatsapp/types/whatsapp-types";
import { WhatsAppProviderRejectedError } from "@/lib/notifications/providers/whatsapp/adapter/meta-whatsapp-transport";

export type EvolutionWhatsAppTransportOptions = {
  baseUrl: string;
  apiKey: string;
  instanceName: string;
  fetchFn?: typeof fetch;
};

/**
 * Evolution API transport for notification-queue WhatsApp sends.
 * Config from MetaWhatsAppConfig is ignored — instance credentials come from constructor.
 */
export class EvolutionWhatsAppTransport implements WhatsAppTransport {
  readonly provider: WhatsAppProviderKind = "evolution_api";
  private readonly fetchFn: typeof fetch;

  constructor(private readonly options: EvolutionWhatsAppTransportOptions) {
    this.fetchFn = options.fetchFn ?? globalThis.fetch.bind(globalThis);
  }

  private url(path: string): string {
    return `${this.options.baseUrl.replace(/\/+$/, "")}${path.startsWith("/") ? path : `/${path}`}`;
  }

  async send(
    message: WhatsAppOutboundMessage,
    _config: MetaWhatsAppConfig,
  ): Promise<WhatsAppTransportSendResult> {
    const text = (message.fallbackText || "").trim();
    if (!text) {
      throw new WhatsAppProviderRejectedError("Evolution send requires text body");
    }
    const number = message.to.replace(/\D/g, "");
    const response = await this.fetchFn(
      this.url(`/message/sendText/${encodeURIComponent(this.options.instanceName)}`),
      {
        method: "POST",
        headers: {
          apikey: this.options.apiKey,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ number, text }),
      },
    );
    const body = (await response.json().catch(() => ({}))) as {
      key?: { id?: string };
      message?: string;
      error?: string;
    };
    if (!response.ok) {
      throw new WhatsAppProviderRejectedError(
        body.message ?? body.error ?? `Evolution send failed (${response.status})`,
      );
    }
    return {
      messageId: body.key?.id ?? null,
      provider: this.provider,
    };
  }

  async healthCheck(_config: MetaWhatsAppConfig): Promise<WhatsAppTransportHealthResult> {
    const started = Date.now();
    try {
      const response = await this.fetchFn(
        this.url(`/instance/connectionState/${encodeURIComponent(this.options.instanceName)}`),
        { headers: { apikey: this.options.apiKey } },
      );
      const body = (await response.json().catch(() => ({}))) as {
        instance?: { state?: string };
        message?: string;
      };
      if (!response.ok) {
        throw new Error(body.message ?? `Evolution health failed (${response.status})`);
      }
      const state = String(body.instance?.state ?? "").toLowerCase();
      if (state !== "open") {
        return {
          ok: false,
          provider: this.provider,
          latencyMs: Date.now() - started,
          error: `Evolution connection state is ${state || "unknown"}`,
        };
      }
      return {
        ok: true,
        provider: this.provider,
        latencyMs: Date.now() - started,
      };
    } catch (error) {
      return {
        ok: false,
        provider: this.provider,
        latencyMs: Date.now() - started,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }
}
