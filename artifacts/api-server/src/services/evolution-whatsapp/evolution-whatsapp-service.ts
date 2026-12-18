import type { SupabaseClient } from "@supabase/supabase-js";
import { EvolutionApiClient } from "./evolution-api-client.js";
import {
  ensureEvolutionWhatsAppChannel,
  findEnabledWhatsAppCompanyChannelId,
} from "./ensure-evolution-whatsapp-channel.js";
import {
  buildEvolutionInstanceName,
  isEvolutionWhatsAppEnabled,
  resolveEvolutionApiBaseUrl,
  resolveEvolutionApiKey,
} from "./evolution-whatsapp-flags.js";

export type ActiveWhatsAppProvider = "meta_cloud" | "evolution_api" | "none";
export type EvolutionConnectionState = "close" | "connecting" | "open";

/**
 * Thrown when the active WhatsApp provider cannot be determined from the database.
 * Callers must not dispatch outbound messages and must not invent a Meta selection.
 */
export class WhatsAppActiveProviderResolutionError extends Error {
  readonly code = "WHATSAPP_ACTIVE_PROVIDER_RESOLUTION_FAILED";

  constructor(message: string) {
    super(message);
    this.name = "WhatsAppActiveProviderResolutionError";
  }
}

export type EvolutionWhatsAppSettingsRow = {
  companyId: string;
  enabled: boolean;
  instanceName: string;
  instanceToken: string;
  connectionState: EvolutionConnectionState;
  phoneNumber: string | null;
  lastError: string | null;
};

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function createEvolutionApiClientFromEnv(
  env: NodeJS.ProcessEnv = process.env,
  fetchFn?: typeof fetch,
): EvolutionApiClient {
  const apiKey = resolveEvolutionApiKey(env);
  if (!apiKey) {
    throw new Error("EVOLUTION_API_KEY is not configured");
  }
  return new EvolutionApiClient({
    baseUrl: resolveEvolutionApiBaseUrl(env),
    apiKey,
    fetchFn,
  });
}

export function normalizeActiveWhatsAppProvider(value: unknown): ActiveWhatsAppProvider {
  if (value === "evolution_api") return "evolution_api";
  if (value === "meta_cloud") return "meta_cloud";
  if (value === "none") return "none";
  return "none";
}

export async function getActiveWhatsAppProvider(
  client: SupabaseClient,
  companyId: string,
): Promise<ActiveWhatsAppProvider> {
  const { data, error } = await client.rpc("get_company_whatsapp_active_provider", {
    p_company_id: companyId,
  });
  // Never invent Meta on RPC failure — that would silently cross providers.
  if (error) {
    throw new WhatsAppActiveProviderResolutionError(
      `Unable to resolve active WhatsApp provider for company (${error.message}). Outbound was not dispatched; retry after provider resolution recovers.`,
    );
  }
  // Missing/unknown → none (messaging unavailable until an explicit activate).
  return normalizeActiveWhatsAppProvider(data);
}

export async function setActiveWhatsAppProvider(
  client: SupabaseClient,
  companyId: string,
  provider: ActiveWhatsAppProvider,
): Promise<ActiveWhatsAppProvider> {
  const { data, error } = await client.rpc("set_company_whatsapp_active_provider", {
    p_company_id: companyId,
    p_provider: provider,
  });
  if (error) throw new Error(error.message);
  return normalizeActiveWhatsAppProvider(data);
}

export async function loadEvolutionSettings(
  client: SupabaseClient,
  companyId: string,
): Promise<EvolutionWhatsAppSettingsRow> {
  const { data, error } = await client
    .from("company_evolution_whatsapp_settings")
    .select("*")
    .eq("company_id", companyId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) {
    return {
      companyId,
      enabled: false,
      instanceName: "",
      instanceToken: "",
      connectionState: "close",
      phoneNumber: null,
      lastError: null,
    };
  }
  const row = asRecord(data);
  const stateRaw = String(row.connection_state ?? "close");
  const connectionState: EvolutionConnectionState =
    stateRaw === "open" || stateRaw === "connecting" ? stateRaw : "close";
  return {
    companyId,
    enabled: Boolean(row.enabled),
    instanceName: String(row.instance_name ?? ""),
    instanceToken: String(row.instance_token ?? ""),
    connectionState,
    phoneNumber: typeof row.phone_number === "string" ? row.phone_number : null,
    lastError: typeof row.last_error === "string" ? row.last_error : null,
  };
}

export async function saveEvolutionSettings(
  client: SupabaseClient,
  input: {
    companyId: string;
    enabled: boolean;
    instanceName: string;
    instanceToken: string;
    connectionState: EvolutionConnectionState;
    phoneNumber?: string | null;
    lastError?: string | null;
  },
): Promise<void> {
  const { error } = await client.from("company_evolution_whatsapp_settings").upsert(
    {
      company_id: input.companyId,
      enabled: input.enabled,
      instance_name: input.instanceName,
      instance_token: input.instanceToken,
      connection_state: input.connectionState,
      phone_number: input.phoneNumber ?? null,
      last_error: input.lastError ?? null,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "company_id" },
  );
  if (error) throw new Error(error.message);
}

export function resolveEvolutionWebhookUrl(companyId: string, env: NodeJS.ProcessEnv = process.env): string {
  const base = String(
    env.EVOLUTION_WEBHOOK_BASE_URL ??
      env.PUBLIC_API_BASE_URL ??
      env.VITE_API_SERVER_URL ??
      "http://127.0.0.1:3001",
  )
    .trim()
    .replace(/\/+$/, "");
  return `${base}/api/webhooks/evolution-whatsapp/${companyId}`;
}

export async function getEvolutionWhatsAppStatus(input: {
  client: SupabaseClient;
  companyId: string;
  env?: NodeJS.ProcessEnv;
  evo?: EvolutionApiClient;
}): Promise<{
  enabled: boolean;
  featureEnabled: boolean;
  baseUrl: string | null;
  instanceName: string | null;
  connectionState: EvolutionConnectionState;
  phoneNumber: string | null;
  lastError: string | null;
  activeProvider: ActiveWhatsAppProvider;
  qrcodeBase64: string | null;
  companyChannelId: string | null;
}> {
  const env = input.env ?? process.env;
  const featureEnabled = isEvolutionWhatsAppEnabled(env);
  const settings = await loadEvolutionSettings(input.client, input.companyId);
  const activeProvider = await getActiveWhatsAppProvider(input.client, input.companyId);

  let connectionState = settings.connectionState;
  let lastError = settings.lastError;
  if (featureEnabled && settings.instanceName) {
    try {
      const evo = input.evo ?? createEvolutionApiClientFromEnv(env);
      connectionState = await evo.connectionState(settings.instanceName);
      if (connectionState !== settings.connectionState) {
        await saveEvolutionSettings(input.client, {
          ...settings,
          connectionState,
          lastError: null,
        });
        lastError = null;
      }
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
  }

  let companyChannelId: string | null = null;
  try {
    companyChannelId = await findEnabledWhatsAppCompanyChannelId(input.client, input.companyId);
  } catch {
    companyChannelId = null;
  }

  return {
    enabled: settings.enabled,
    featureEnabled,
    baseUrl: featureEnabled ? resolveEvolutionApiBaseUrl(env) : null,
    instanceName: settings.instanceName || null,
    connectionState,
    phoneNumber: settings.phoneNumber,
    lastError,
    activeProvider,
    qrcodeBase64: null,
    companyChannelId,
  };
}

export async function connectEvolutionWhatsApp(input: {
  client: SupabaseClient;
  companyId: string;
  env?: NodeJS.ProcessEnv;
  evo?: EvolutionApiClient;
}): Promise<{
  instanceName: string;
  connectionState: EvolutionConnectionState;
  qrcodeBase64: string | null;
  activeProvider: ActiveWhatsAppProvider;
  companyChannelId: string;
}> {
  const env = input.env ?? process.env;
  if (!isEvolutionWhatsAppEnabled(env)) {
    throw new Error("Evolution WhatsApp is disabled");
  }

  const evo = input.evo ?? createEvolutionApiClientFromEnv(env);
  const existing = await loadEvolutionSettings(input.client, input.companyId);
  const instanceName = existing.instanceName || buildEvolutionInstanceName(input.companyId);
  const webhookUrl = resolveEvolutionWebhookUrl(input.companyId, env);

  let qrcodeBase64: string | null = null;
  let connectionState: EvolutionConnectionState = "connecting";
  let instanceToken = existing.instanceToken;

  try {
    const created = await evo.createInstance({
      instanceName,
      qrcode: true,
      webhookUrl,
    });
    qrcodeBase64 = created.qrcodeBase64;
    connectionState = created.state === "open" ? "open" : "connecting";
    if (created.instanceToken) instanceToken = created.instanceToken;
  } catch (error) {
    const alreadyExists =
      error instanceof Error &&
      ((error as Error & { alreadyExists?: boolean }).alreadyExists === true ||
        /already|exist/i.test(error.message));
    if (!alreadyExists) throw error;
    const connected = await evo.connect(instanceName);
    qrcodeBase64 = connected.qrcodeBase64;
    connectionState = connected.state === "open" ? "open" : "connecting";
    try {
      await evo.setWebhook({
        instanceName,
        webhookUrl,
        headers: instanceToken ? { apikey: instanceToken } : undefined,
      });
    } catch {
      // Webhook set is best-effort on reconnect.
    }
  }

  if (instanceToken) {
    try {
      await evo.setWebhook({
        instanceName,
        webhookUrl,
        headers: { apikey: instanceToken },
      });
    } catch {
      // Create already stored a nested webhook. Header refresh is best-effort.
    }
  }

  await saveEvolutionSettings(input.client, {
    companyId: input.companyId,
    enabled: true,
    instanceName,
    instanceToken,
    connectionState,
    phoneNumber: existing.phoneNumber,
    lastError: null,
  });

  // Connect/QR pairing must NOT flip active_provider — activate is explicit.
  const activeProvider = await getActiveWhatsAppProvider(input.client, input.companyId);

  // Auto-create/enable WhatsApp company channel so inbox + webhooks work without
  // a manual Channels page create/link step.
  const channel = await ensureEvolutionWhatsAppChannel(input.client, {
    companyId: input.companyId,
    phoneNumber: existing.phoneNumber,
    instanceName,
  });

  return {
    instanceName,
    connectionState,
    qrcodeBase64,
    activeProvider,
    companyChannelId: channel.companyChannelId,
  };
}

export async function disconnectEvolutionWhatsApp(input: {
  client: SupabaseClient;
  companyId: string;
  env?: NodeJS.ProcessEnv;
  evo?: EvolutionApiClient;
}): Promise<void> {
  const env = input.env ?? process.env;
  const settings = await loadEvolutionSettings(input.client, input.companyId);
  if (settings.instanceName && isEvolutionWhatsAppEnabled(env)) {
    try {
      const evo = input.evo ?? createEvolutionApiClientFromEnv(env);
      await evo.logout(settings.instanceName);
    } catch {
      // Logout may fail if already closed; still clear local state.
    }
  }
  await saveEvolutionSettings(input.client, {
    companyId: input.companyId,
    enabled: false,
    instanceName: settings.instanceName,
    instanceToken: settings.instanceToken,
    connectionState: "close",
    phoneNumber: settings.phoneNumber,
    lastError: null,
  });
  // Disconnect only Evolution. Keep Meta routing when Meta remains the connected default.
  try {
    const { listCompanyWhatsAppConnections, syncCompanyWhatsAppConnections } = await import(
      "../whatsapp-connections/whatsapp-connection-service.js"
    );
    await syncCompanyWhatsAppConnections(input.client, input.companyId);
    const connections = await listCompanyWhatsAppConnections(input.client, input.companyId, { sync: false });
    const metaDefault = connections.find(
      (row) =>
        row.providerType === "meta_cloud" &&
        row.isDefault &&
        row.enabled &&
        row.connectionStatus === "connected",
    );
    if (metaDefault) {
      await setActiveWhatsAppProvider(input.client, input.companyId, "meta_cloud");
    } else {
      const remainingDefault = connections.find(
        (row) => row.isDefault && row.enabled && row.connectionStatus === "connected",
      );
      if (!remainingDefault) {
        const active = await getActiveWhatsAppProvider(input.client, input.companyId);
        if (active === "evolution_api") {
          await setActiveWhatsAppProvider(input.client, input.companyId, "none");
        }
      }
    }
  } catch {
    // Connection sync is best-effort. Never disable Meta because Evolution disconnected.
  }
}
