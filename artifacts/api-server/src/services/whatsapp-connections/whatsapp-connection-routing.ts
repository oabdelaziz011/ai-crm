export type WhatsAppConnectionProvider = "meta_cloud" | "evolution";
export type WhatsAppConnectionStatus = "connected" | "connecting" | "disconnected" | "error";
export type WhatsAppWorkflowKey = "appointment_reminder" | "notification" | "conversation_outbound";

export type WhatsAppConnectionRecord = {
  id: string;
  companyId: string;
  providerType: WhatsAppConnectionProvider;
  phoneNumber: string | null;
  providerAccountId: string;
  connectionStatus: WhatsAppConnectionStatus;
  enabled: boolean;
  isDefault: boolean;
  webhookConfigured: boolean;
  lastVerifiedAt: string | null;
  lastError: string | null;
  createdAt: string | null;
  updatedAt: string | null;
};

export function evolutionPairingConfirmed(input: {
  connectionState: string | null | undefined;
  phoneNumber: string | null | undefined;
}): boolean {
  return input.connectionState === "open" && Boolean(String(input.phoneNumber ?? "").replace(/\D/g, ""));
}

export function deriveEvolutionConnectionStatus(input: {
  enabled: boolean;
  connectionState: string | null | undefined;
  phoneNumber: string | null | undefined;
  lastError?: string | null;
}): WhatsAppConnectionStatus {
  if (input.lastError && input.connectionState !== "open") return "error";
  if (evolutionPairingConfirmed(input)) return "connected";
  if (input.connectionState === "connecting") return "connecting";
  return "disconnected";
}

export function deriveMetaConnectionStatus(input: {
  enabled: boolean;
  phoneNumberId: string | null | undefined;
  hasAccessToken: boolean;
}): WhatsAppConnectionStatus {
  if (input.enabled && String(input.phoneNumberId ?? "").trim() && input.hasAccessToken) {
    return "connected";
  }
  return "disconnected";
}

export function selectOutboundWhatsAppConnection(input: {
  companyId: string;
  connections: WhatsAppConnectionRecord[];
  workflowRoutes: Array<{ workflowKey: string; connectionId: string }>;
  connectionId?: string | null;
  workflowKey?: WhatsAppWorkflowKey | null;
}): WhatsAppConnectionRecord {
  const companyConnections = input.connections.filter((row) => row.companyId === input.companyId);
  const explicitId = String(input.connectionId ?? "").trim();
  if (explicitId) {
    const explicit = companyConnections.find((row) => row.id === explicitId);
    if (!explicit) {
      throw Object.assign(new Error("The selected WhatsApp connection was not found for this company."), {
        code: "WHATSAPP_CONNECTION_NOT_FOUND",
      });
    }
    if (!explicit.enabled) {
      throw Object.assign(new Error("The selected WhatsApp connection is disabled. Message was not sent."), {
        code: "WHATSAPP_CONNECTION_DISABLED",
      });
    }
    if (explicit.connectionStatus !== "connected") {
      throw Object.assign(new Error("The selected WhatsApp connection is not connected. Message was not sent."), {
        code: "WHATSAPP_CONNECTION_NOT_CONNECTED",
      });
    }
    return explicit;
  }

  const workflowKey = input.workflowKey ?? null;
  if (workflowKey) {
    const route = input.workflowRoutes.find((row) => row.workflowKey === workflowKey);
    if (route) {
      const routed = companyConnections.find((row) => row.id === route.connectionId);
      if (!routed || !routed.enabled || routed.connectionStatus !== "connected") {
        throw Object.assign(
          new Error("The WhatsApp connection configured for this workflow is unavailable. Message was not sent."),
          { code: "WHATSAPP_WORKFLOW_CONNECTION_UNAVAILABLE" },
        );
      }
      return routed;
    }
  }

  const fallback = companyConnections.find(
    (row) => row.isDefault && row.enabled && row.connectionStatus === "connected",
  );
  if (!fallback) {
    throw Object.assign(
      new Error("No connected default WhatsApp connection is configured for this company. Message was not sent."),
      { code: "WHATSAPP_DEFAULT_CONNECTION_MISSING" },
    );
  }
  return fallback;
}

export function publicWhatsAppConnection(row: WhatsAppConnectionRecord): WhatsAppConnectionRecord {
  return {
    id: row.id,
    companyId: row.companyId,
    providerType: row.providerType,
    phoneNumber: row.phoneNumber,
    providerAccountId: row.providerAccountId,
    connectionStatus: row.connectionStatus,
    enabled: row.enabled,
    isDefault: row.isDefault,
    webhookConfigured: row.webhookConfigured,
    lastVerifiedAt: row.lastVerifiedAt,
    lastError: row.lastError,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
