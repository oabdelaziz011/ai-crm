import type { SupabaseClient } from "@supabase/supabase-js";
import { MetaWhatsAppTransport } from "@login-app/lib/notifications/providers/whatsapp/adapter/meta-whatsapp-transport";
import { EvolutionWhatsAppTransport } from "@login-app/lib/notifications/providers/whatsapp/adapter/evolution-whatsapp-transport";
import type { WhatsAppTransport } from "@login-app/lib/notifications/providers/whatsapp/types/whatsapp-types";
import {
  getActiveWhatsAppProvider,
  loadEvolutionSettings,
  WhatsAppActiveProviderResolutionError,
} from "../services/evolution-whatsapp/evolution-whatsapp-service.js";
import {
  isEvolutionWhatsAppEnabled,
  resolveEvolutionApiBaseUrl,
  resolveEvolutionApiKey,
} from "../services/evolution-whatsapp/evolution-whatsapp-flags.js";

export { WhatsAppActiveProviderResolutionError };

/**
 * Thrown when the company active WhatsApp provider is Evolution but Evolution
 * cannot send. Callers must NOT fall back to Meta. Notification-queue failures
 * that are not WhatsAppProviderRejectedError remain retryable via WhatsAppRetryPolicy.
 */
export class EvolutionWhatsAppActiveProviderError extends Error {
  readonly code = "EVOLUTION_WHATSAPP_ACTIVE_PROVIDER_ERROR";
  readonly activeProvider = "evolution_api" as const;

  constructor(message: string) {
    super(message);
    this.name = "EvolutionWhatsAppActiveProviderError";
  }
}

export type ResolveWhatsAppProviderTransportDeps = {
  getActiveWhatsAppProvider: typeof getActiveWhatsAppProvider;
  loadEvolutionSettings: typeof loadEvolutionSettings;
  isEvolutionWhatsAppEnabled: typeof isEvolutionWhatsAppEnabled;
  resolveEvolutionApiBaseUrl: typeof resolveEvolutionApiBaseUrl;
  resolveEvolutionApiKey: typeof resolveEvolutionApiKey;
  createMetaTransport?: () => WhatsAppTransport;
  createEvolutionTransport?: (opts: {
    baseUrl: string;
    apiKey: string;
    instanceName: string;
  }) => WhatsAppTransport;
};

const defaultDeps: ResolveWhatsAppProviderTransportDeps = {
  getActiveWhatsAppProvider,
  loadEvolutionSettings,
  isEvolutionWhatsAppEnabled,
  resolveEvolutionApiBaseUrl,
  resolveEvolutionApiKey,
  createMetaTransport: () => new MetaWhatsAppTransport(),
  createEvolutionTransport: (opts) => new EvolutionWhatsAppTransport(opts),
};

/**
 * Pick Meta vs Evolution notification transport for a company.
 * One active provider per company. Never silently falls back to Meta when
 * Evolution is selected — that would risk dual/wrong-provider sends.
 */
export async function resolveWhatsAppProviderTransport(
  client: SupabaseClient,
  companyId: string,
  deps: ResolveWhatsAppProviderTransportDeps = defaultDeps,
): Promise<WhatsAppTransport> {
  const createMeta = deps.createMetaTransport ?? (() => new MetaWhatsAppTransport());
  const createEvolution =
    deps.createEvolutionTransport ?? ((opts) => new EvolutionWhatsAppTransport(opts));

  if (!String(companyId ?? "").trim()) {
    throw new WhatsAppActiveProviderResolutionError(
      "companyId is required to resolve the active WhatsApp provider. Outbound was not dispatched.",
    );
  }

  // Active provider from DB is authoritative. Feature flag only gates Evolution usability.
  const featureEnabled = deps.isEvolutionWhatsAppEnabled();
  const active = await deps.getActiveWhatsAppProvider(client, companyId);

  if (active === "none") {
    throw new WhatsAppActiveProviderResolutionError(
      "No active WhatsApp provider is selected for this company. Activate Evolution or Meta before sending. Message was not dispatched.",
    );
  }

  if (active !== "evolution_api") {
    return createMeta();
  }

  if (!featureEnabled) {
    throw new EvolutionWhatsAppActiveProviderError(
      "WhatsApp active provider is Evolution API, but EVOLUTION_WHATSAPP_ENABLED is off. Re-enable Evolution or switch the active provider to Meta Cloud. Message was not sent via Meta.",
    );
  }

  let settings;
  try {
    settings = await deps.loadEvolutionSettings(client, companyId);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new EvolutionWhatsAppActiveProviderError(
      `WhatsApp active provider is Evolution API, but Evolution settings could not be loaded (${detail}). Message was not sent via Meta; safe to retry after Evolution recovers.`,
    );
  }

  const apiKey = deps.resolveEvolutionApiKey();
  if (!settings.instanceName || !apiKey) {
    throw new EvolutionWhatsAppActiveProviderError(
      "WhatsApp active provider is Evolution API, but the Evolution instance or API key is missing. Complete QR pairing or switch the active provider to Meta Cloud. Message was not sent via Meta.",
    );
  }

  return createEvolution({
    baseUrl: deps.resolveEvolutionApiBaseUrl(),
    apiKey,
    instanceName: settings.instanceName,
  });
}
