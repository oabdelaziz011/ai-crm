import type { SupabaseClient } from "@supabase/supabase-js";
import { MetaWhatsAppTransport } from "@/lib/notifications/providers/whatsapp/adapter/meta-whatsapp-transport";
import { EvolutionWhatsAppTransport } from "@/lib/notifications/providers/whatsapp/adapter/evolution-whatsapp-transport";
import type { WhatsAppTransport } from "@/lib/notifications/providers/whatsapp/types/whatsapp-types";

export type ActiveWhatsAppProvider = "meta_cloud" | "evolution_api" | "none";

/** Mirrors api-server fail-closed errors — no Meta silent fallback. */
export class CompanyWhatsAppProviderResolutionError extends Error {
  readonly code:
    | "WHATSAPP_ACTIVE_PROVIDER_RESOLUTION_FAILED"
    | "EVOLUTION_WHATSAPP_ACTIVE_PROVIDER_ERROR";

  constructor(
    message: string,
    code:
      | "WHATSAPP_ACTIVE_PROVIDER_RESOLUTION_FAILED"
      | "EVOLUTION_WHATSAPP_ACTIVE_PROVIDER_ERROR" = "EVOLUTION_WHATSAPP_ACTIVE_PROVIDER_ERROR",
  ) {
    super(message);
    this.name = "CompanyWhatsAppProviderResolutionError";
    this.code = code;
  }
}

function envFlagTrue(name: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = String(env[name] ?? "")
    .trim()
    .toLowerCase();
  return raw === "1" || raw === "true" || raw === "yes" || raw === "on";
}

function resolveEvolutionApiBaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  return String(env.EVOLUTION_API_BASE_URL ?? "").trim() || "http://127.0.0.1:8080";
}

function resolveEvolutionApiKey(env: NodeJS.ProcessEnv = process.env): string {
  return String(env.EVOLUTION_API_KEY ?? "").trim();
}

export type ResolveCompanyWhatsAppTransportOptions = {
  env?: NodeJS.ProcessEnv;
  createMetaTransport?: () => WhatsAppTransport;
  createEvolutionTransport?: (opts: {
    baseUrl: string;
    apiKey: string;
    instanceName: string;
  }) => WhatsAppTransport;
};

/**
 * Resolve company WhatsApp transport without silent Meta fallback.
 * Used by login-app queue processing when api-server is not configured.
 */
export async function resolveCompanyWhatsAppTransport(
  client: SupabaseClient,
  companyId: string,
  options: ResolveCompanyWhatsAppTransportOptions = {},
): Promise<WhatsAppTransport> {
  const env = options.env ?? process.env;
  const createMeta = options.createMetaTransport ?? (() => new MetaWhatsAppTransport());
  const createEvolution =
    options.createEvolutionTransport ?? ((opts) => new EvolutionWhatsAppTransport(opts));

  if (!String(companyId ?? "").trim()) {
    throw new CompanyWhatsAppProviderResolutionError(
      "companyId is required to resolve the active WhatsApp provider. Outbound was not dispatched.",
      "WHATSAPP_ACTIVE_PROVIDER_RESOLUTION_FAILED",
    );
  }

  const { data, error } = await client
    .from("company_whatsapp_connections")
    .select("provider_type, enabled, is_default, connection_status")
    .eq("company_id", companyId)
    .eq("is_default", true)
    .maybeSingle();
  if (error) {
    throw new CompanyWhatsAppProviderResolutionError(
      `Unable to resolve the default WhatsApp connection for this company (${error.message}). Outbound was not dispatched; retry after connection resolution recovers.`,
      "WHATSAPP_ACTIVE_PROVIDER_RESOLUTION_FAILED",
    );
  }

  const connection = data as {
    provider_type?: string;
    enabled?: boolean;
    is_default?: boolean;
    connection_status?: string;
  } | null;
  const active: ActiveWhatsAppProvider =
    connection?.enabled === true && connection.connection_status === "connected"
      ? connection.provider_type === "evolution"
        ? "evolution_api"
        : connection.provider_type === "meta_cloud"
          ? "meta_cloud"
          : "none"
      : "none";

  if (active === "none") {
    throw new CompanyWhatsAppProviderResolutionError(
      "No connected default WhatsApp connection is configured for this company. Message was not dispatched.",
      "WHATSAPP_ACTIVE_PROVIDER_RESOLUTION_FAILED",
    );
  }

  if (active !== "evolution_api") {
    return createMeta();
  }

  if (!envFlagTrue("EVOLUTION_WHATSAPP_ENABLED", env)) {
    throw new CompanyWhatsAppProviderResolutionError(
      "WhatsApp active provider is Evolution API, but Evolution is disabled. Switch the active provider to Meta Cloud or enable Evolution. Message was not sent via Meta.",
    );
  }

  const { data: settings, error: settingsError } = await client
    .from("company_evolution_whatsapp_settings")
    .select("instance_name")
    .eq("company_id", companyId)
    .maybeSingle();
  if (settingsError) {
    throw new CompanyWhatsAppProviderResolutionError(
      `WhatsApp active provider is Evolution API, but Evolution settings could not be loaded (${settingsError.message}). Message was not sent via Meta; safe to retry after Evolution recovers.`,
    );
  }

  const instanceName = String(
    (settings as { instance_name?: string } | null)?.instance_name ?? "",
  ).trim();
  const apiKey = resolveEvolutionApiKey(env);
  if (!instanceName || !apiKey) {
    throw new CompanyWhatsAppProviderResolutionError(
      "WhatsApp active provider is Evolution API, but the Evolution instance or API key is missing. Complete QR pairing or switch the active provider to Meta Cloud. Message was not sent via Meta.",
    );
  }

  return createEvolution({
    baseUrl: resolveEvolutionApiBaseUrl(env),
    apiKey,
    instanceName,
  });
}
