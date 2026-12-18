import {
  isAuthenticatedApiConfigured,
  resolveAuthenticatedApiBase,
} from "@/lib/api-server/normalize-api-base";
import { supabase } from "@/lib/supabase";

export type WhatsAppConnectionCard = {
  id: string;
  companyId: string;
  providerType: "meta_cloud" | "evolution";
  phoneNumber: string | null;
  providerAccountId: string;
  connectionStatus: "connected" | "connecting" | "disconnected" | "error";
  enabled: boolean;
  isDefault: boolean;
  webhookConfigured: boolean;
  lastVerifiedAt: string | null;
  lastError: string | null;
};

export type WhatsAppWorkflowRoute = {
  workflowKey: "appointment_reminder" | "notification" | "conversation_outbound";
  connectionId: string;
};

async function connectionsApi<T>(
  method: "GET" | "POST",
  path: string,
  body?: Record<string, unknown>,
): Promise<T> {
  const base = resolveAuthenticatedApiBase();
  if (!base || !isAuthenticatedApiConfigured()) {
    throw new Error("api_not_configured");
  }
  const { data } = await supabase.auth.getSession();
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(data.session?.access_token ? { Authorization: `Bearer ${data.session.access_token}` } : {}),
    },
    credentials: "include",
    body: body ? JSON.stringify(body) : undefined,
  });
  const payload = (await response.json().catch(() => ({}))) as T & { error?: string; message?: string };
  if (!response.ok) {
    throw new Error(payload.message ?? payload.error ?? `request_failed_${response.status}`);
  }
  return payload;
}

export async function listWhatsAppConnections(companyId: string): Promise<{
  connections: WhatsAppConnectionCard[];
  workflowRoutes: WhatsAppWorkflowRoute[];
  defaultConnectionId: string | null;
}> {
  return connectionsApi("GET", `/whatsapp/connections?companyId=${encodeURIComponent(companyId)}`);
}

export async function setDefaultWhatsAppConnection(companyId: string, connectionId: string) {
  return connectionsApi("POST", "/whatsapp/connections/default", { companyId, connectionId });
}

export async function setWhatsAppWorkflowRoute(
  companyId: string,
  workflowKey: WhatsAppWorkflowRoute["workflowKey"],
  connectionId: string,
) {
  return connectionsApi("POST", "/whatsapp/connections/workflow", { companyId, workflowKey, connectionId });
}

export async function testWhatsAppConnection(companyId: string, connectionId: string) {
  return connectionsApi<{
    ok: boolean;
    sentCustomerMessage: boolean;
    paired?: boolean;
    connectionState?: string;
    displayPhoneNumber?: string | null;
  }>("POST", "/whatsapp/connections/test", { companyId, connectionId });
}
