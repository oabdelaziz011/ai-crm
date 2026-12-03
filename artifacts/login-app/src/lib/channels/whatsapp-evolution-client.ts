import {
  isAuthenticatedApiConfigured,
  resolveAuthenticatedApiBase,
} from "@/lib/api-server/normalize-api-base";
import { supabase } from "@/lib/supabase";
import type { ActiveWhatsAppProvider } from "@/lib/channels/whatsapp-settings-tabs";

async function buildAuthHeaders(): Promise<Record<string, string>> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

async function evolutionApi<T>(
  method: "GET" | "POST",
  path: string,
  body?: Record<string, unknown>,
): Promise<T> {
  const base = resolveAuthenticatedApiBase();
  if (!base) {
    throw new Error("VITE_API_SERVER_URL is not configured");
  }

  const response = await fetch(`${base}${path}`, {
    method,
    headers: await buildAuthHeaders(),
    credentials: "include",
    body: body ? JSON.stringify(body) : undefined,
  });

  const payload = (await response.json().catch(() => ({}))) as T & {
    error?: string;
    message?: string;
    code?: string;
  };

  if (!response.ok) {
    const err = new Error(payload.message ?? payload.error ?? `Request failed (${response.status})`);
    (err as Error & { code?: string }).code = payload.error ?? payload.code;
    throw err;
  }
  return payload;
}

export type EvolutionWhatsAppConnectionState = "close" | "connecting" | "open";

export type EvolutionWhatsAppStatusResponse = {
  enabled: boolean;
  featureEnabled: boolean;
  baseUrl: string | null;
  instanceName: string | null;
  connectionState: EvolutionWhatsAppConnectionState;
  phoneNumber: string | null;
  lastError: string | null;
  activeProvider: ActiveWhatsAppProvider;
  qrcodeBase64: string | null;
  companyChannelId: string | null;
};

export type EvolutionWhatsAppConnectResponse = {
  instanceName: string;
  connectionState: EvolutionWhatsAppConnectionState;
  qrcodeBase64: string | null;
  activeProvider: ActiveWhatsAppProvider;
  companyChannelId?: string;
};

export function isWhatsAppEvolutionApiConfigured(): boolean {
  return isAuthenticatedApiConfigured();
}

export async function getEvolutionWhatsAppStatus(
  companyId: string,
): Promise<EvolutionWhatsAppStatusResponse> {
  return evolutionApi("GET", `/whatsapp/evolution/status?companyId=${encodeURIComponent(companyId)}`);
}

export async function connectEvolutionWhatsApp(
  companyId: string,
): Promise<EvolutionWhatsAppConnectResponse> {
  return evolutionApi("POST", "/whatsapp/evolution/connect", { companyId });
}

export async function disconnectEvolutionWhatsApp(companyId: string): Promise<{ ok: true }> {
  return evolutionApi("POST", "/whatsapp/evolution/disconnect", { companyId });
}

export async function activateEvolutionWhatsApp(
  companyId: string,
): Promise<{ activeProvider: ActiveWhatsAppProvider; companyChannelId?: string }> {
  return evolutionApi("POST", "/whatsapp/evolution/activate", { companyId });
}

export async function activateMetaWhatsAppProvider(
  companyId: string,
): Promise<{ activeProvider: ActiveWhatsAppProvider; messagingAvailable?: boolean }> {
  return evolutionApi("POST", "/whatsapp/evolution/deactivate", { companyId });
}

export type WhatsAppProviderManagerSnapshot = {
  companyId: string;
  activeProvider: ActiveWhatsAppProvider;
  messagingAvailable: boolean;
  methods: Array<{
    method: "evolution_qr" | "meta_cloud_api" | "meta_coexistence";
    status: string;
    ready: boolean;
    phoneNumber: string | null;
    detail: string | null;
  }>;
};

export async function getWhatsAppProviderManagerStatus(
  companyId: string,
): Promise<WhatsAppProviderManagerSnapshot> {
  return evolutionApi(
    "GET",
    `/whatsapp/evolution/provider-manager/status?companyId=${encodeURIComponent(companyId)}`,
  );
}

export async function activateWhatsAppProviderManager(
  companyId: string,
  target: "meta_cloud" | "evolution_api",
): Promise<WhatsAppProviderManagerSnapshot> {
  return evolutionApi("POST", "/whatsapp/evolution/provider-manager/activate", {
    companyId,
    target,
  });
}
