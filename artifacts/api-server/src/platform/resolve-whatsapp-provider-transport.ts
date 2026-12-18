import type { SupabaseClient } from "@supabase/supabase-js";
import { MetaWhatsAppTransport } from "@login-app/lib/notifications/providers/whatsapp/adapter/meta-whatsapp-transport";
import { EvolutionWhatsAppTransport } from "@login-app/lib/notifications/providers/whatsapp/adapter/evolution-whatsapp-transport";
import type { WhatsAppTransport } from "@login-app/lib/notifications/providers/whatsapp/types/whatsapp-types";
import {
  getActiveWhatsAppProvider,
  loadEvolutionSettings,
  WhatsAppActiveProviderResolutionError,
} from "../services/evolution-whatsapp/evolution-whatsapp-service.js";
import { resolveCompanyWhatsAppConnection } from "../services/whatsapp-connections/whatsapp-connection-service.js";
import type { WhatsAppWorkflowKey } from "../services/whatsapp-connections/whatsapp-connection-routing.js";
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
  resolveOutboundConnection?: (
    client: SupabaseClient,
    companyId: string,
    routing?: { connectionId?: string | null; workflowKey?: WhatsAppWorkflowKey | null },
  ) => Promise<{ providerType: "meta_cloud" | "evolution"; id: string; phoneNumber: string | null }>;
};

export type WhatsAppTransportRouting = {
  connectionId?: string | null;
  workflowKey?: WhatsAppWorkflowKey | null;
};

const defaultDeps: ResolveWhatsAppProviderTransportDeps = {
  getActiveWhatsAppProvider,
  loadEvolutionSettings,
  isEvolutionWhatsAppEnabled,
  resolveEvolutionApiBaseUrl,
  resolveEvolutionApiKey,
  createMetaTransport: () => new MetaWhatsAppTransport(),
  createEvolutionTransport: (opts) => new EvolutionWhatsAppTransport(opts),
  resolveOutboundConnection: async (client, companyId, routing) => {
    const connection = await resolveCompanyWhatsAppConnection(client, companyId, routing);
    return {
      providerType: connection.providerType,
      id: connection.id,
      phoneNumber: connection.phoneNumber,
    };
  },
};

/**
 * Pick Meta vs Evolution notification transport for a company.
 * Uses the explicit connection, workflow route, or default connection.
 * Never silently falls back to another provider after a failure.
 */
export async function resolveWhatsAppProviderTransport(
  client: SupabaseClient,
  companyId: string,
  deps: ResolveWhatsAppProviderTransportDeps | undefined = defaultDeps,
  routing: WhatsAppTransportRouting = {},
): Promise<WhatsAppTransport> {
  const resolvedDeps = deps ?? defaultDeps;
  const createMeta = resolvedDeps.createMetaTransport ?? (() => new MetaWhatsAppTransport());
  const createEvolution =
    resolvedDeps.createEvolutionTransport ?? ((opts) => new EvolutionWhatsAppTransport(opts));

  if (!String(companyId ?? "").trim()) {
    throw new WhatsAppActiveProviderResolutionError(
      "companyId is required to resolve the WhatsApp connection. Outbound was not dispatched.",
    );
  }

  const featureEnabled = resolvedDeps.isEvolutionWhatsAppEnabled();
  let active: "meta_cloud" | "evolution_api" | "none";
  if (resolvedDeps.resolveOutboundConnection) {
    try {
      const connection = await resolvedDeps.resolveOutboundConnection(client, companyId, routing);
      active = connection.providerType === "evolution" ? "evolution_api" : "meta_cloud";
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new WhatsAppActiveProviderResolutionError(
        `${detail} Outbound was not dispatched.`,
      );
    }
  } else {
    active = await resolvedDeps.getActiveWhatsAppProvider(client, companyId);
  }

  if (active === "none") {
    throw new WhatsAppActiveProviderResolutionError(
      "No enabled WhatsApp connection is configured for this company. Message was not dispatched.",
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
    settings = await resolvedDeps.loadEvolutionSettings(client, companyId);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new EvolutionWhatsAppActiveProviderError(
      `WhatsApp active provider is Evolution API, but Evolution settings could not be loaded (${detail}). Message was not sent via Meta; safe to retry after Evolution recovers.`,
    );
  }

  const apiKey = resolvedDeps.resolveEvolutionApiKey();
  if (!settings.instanceName || !apiKey) {
    throw new EvolutionWhatsAppActiveProviderError(
      "WhatsApp active provider is Evolution API, but the Evolution instance or API key is missing. Complete QR pairing or switch the active provider to Meta Cloud. Message was not sent via Meta.",
    );
  }

  return createEvolution({
    baseUrl: resolvedDeps.resolveEvolutionApiBaseUrl(),
    apiKey,
    instanceName: settings.instanceName,
  });
}
