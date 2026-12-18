import type { SupabaseClient } from "@supabase/supabase-js";
import {
  deriveEvolutionConnectionStatus,
  deriveMetaConnectionStatus,
  publicWhatsAppConnection,
  selectOutboundWhatsAppConnection,
  type WhatsAppConnectionProvider,
  type WhatsAppConnectionRecord,
  type WhatsAppWorkflowKey,
} from "./whatsapp-connection-routing.js";

function asIso(value: unknown): string | null {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString();
  if (typeof value === "string" && value.trim()) return value;
  return null;
}

function mapConnection(row: Record<string, unknown>): WhatsAppConnectionRecord {
  return {
    id: String(row.id),
    companyId: String(row.company_id),
    providerType: row.provider_type === "evolution" ? "evolution" : "meta_cloud",
    phoneNumber: typeof row.phone_number === "string" && row.phone_number.trim() ? row.phone_number : null,
    providerAccountId: String(row.provider_account_id ?? ""),
    connectionStatus:
      row.connection_status === "connected" ||
      row.connection_status === "connecting" ||
      row.connection_status === "error"
        ? row.connection_status
        : "disconnected",
    enabled: row.enabled === true,
    isDefault: row.is_default === true,
    webhookConfigured: row.webhook_configured === true,
    lastVerifiedAt: asIso(row.last_verified_at),
    lastError: typeof row.last_error === "string" ? row.last_error : null,
    createdAt: asIso(row.created_at),
    updatedAt: asIso(row.updated_at),
  };
}

async function upsertConnection(
  client: SupabaseClient,
  input: {
    companyId: string;
    providerType: WhatsAppConnectionProvider;
    phoneNumber: string | null;
    providerAccountId: string;
    connectionStatus: WhatsAppConnectionRecord["connectionStatus"];
    enabled: boolean;
    webhookConfigured: boolean;
    lastError: string | null;
  },
): Promise<void> {
  const accountId = input.providerAccountId.trim();
  if (!accountId) return;

  const { data: existing, error: readError } = await client
    .from("company_whatsapp_connections")
    .select("id, is_default, phone_number")
    .eq("company_id", input.companyId)
    .eq("provider_type", input.providerType)
    .eq("provider_account_id", accountId)
    .maybeSingle();
  if (readError) throw new Error(readError.message);

  const existingPhone =
    typeof existing?.phone_number === "string" && existing.phone_number.trim() ? existing.phone_number : null;
  const patch = {
    // Meta sync does not rewrite the display phone. Keep a previously verified number.
    phone_number: input.phoneNumber ?? existingPhone,
    connection_status: input.connectionStatus,
    enabled: input.enabled,
    webhook_configured: input.webhookConfigured,
    last_error: input.lastError,
    updated_at: new Date().toISOString(),
  };

  if (existing?.id) {
    const { error } = await client.from("company_whatsapp_connections").update(patch).eq("id", existing.id);
    if (error) throw new Error(error.message);
    return;
  }

  const { error } = await client.from("company_whatsapp_connections").insert({
    company_id: input.companyId,
    provider_type: input.providerType,
    provider_account_id: accountId,
    is_default: false,
    ...patch,
  });
  if (error) throw new Error(error.message);
}

async function stampChannelConnection(
  client: SupabaseClient,
  companyId: string,
  providerType: WhatsAppConnectionProvider,
  connectionId: string,
): Promise<void> {
  const { data: rows, error } = await client
    .from("company_channels")
    .select("id, provider, configuration")
    .eq("company_id", companyId)
    .is("deleted_at", null)
    .limit(30);
  if (error || !rows) return;

  for (const row of rows) {
    const provider = String(row.provider ?? "").toLowerCase();
    const config =
      row.configuration && typeof row.configuration === "object" && !Array.isArray(row.configuration)
        ? { ...(row.configuration as Record<string, unknown>) }
        : {};
    const source = String(config.credentialsSource ?? "").toLowerCase();
    const isEvolution = provider === "evolution_api" || source.includes("evolution");
    const isMeta = !isEvolution && (provider === "meta_cloud" || provider === "meta" || provider === "" || source.includes("meta"));
    if (providerType === "evolution" ? !isEvolution : !isMeta) continue;
    if (config.whatsappConnectionId === connectionId) continue;
    config.whatsappConnectionId = connectionId;
    await client.from("company_channels").update({ configuration: config }).eq("id", row.id).eq("company_id", companyId);
  }
}

export async function syncCompanyWhatsAppConnections(
  client: SupabaseClient,
  companyId: string,
): Promise<WhatsAppConnectionRecord[]> {
  const { data: meta } = await client
    .from("company_whatsapp_settings")
    .select("enabled, phone_number_id, webhook_verify_token, webhook_verify_token_encrypted, updated_at")
    .eq("company_id", companyId)
    .maybeSingle();

  const metaPhoneId = String(meta?.phone_number_id ?? "").trim();
  if (metaPhoneId) {
    const webhookConfigured =
      Boolean(String(meta?.webhook_verify_token ?? "").trim()) || meta?.webhook_verify_token_encrypted != null;
    await upsertConnection(client, {
      companyId,
      providerType: "meta_cloud",
      phoneNumber: null,
      providerAccountId: metaPhoneId,
      connectionStatus: deriveMetaConnectionStatus({
        enabled: meta?.enabled === true,
        phoneNumberId: metaPhoneId,
        // Credentials stay in company_whatsapp_settings and may be encrypted at rest.
        hasAccessToken: meta?.enabled === true,
      }),
      enabled: meta?.enabled === true,
      webhookConfigured,
      lastError: null,
    });
  }

  const { data: evolution } = await client
    .from("company_evolution_whatsapp_settings")
    .select("enabled, instance_name, phone_number, connection_state, last_error")
    .eq("company_id", companyId)
    .maybeSingle();
  const instanceName = String(evolution?.instance_name ?? "").trim();
  if (instanceName) {
    await upsertConnection(client, {
      companyId,
      providerType: "evolution",
      phoneNumber: String(evolution?.phone_number ?? "").trim() || null,
      providerAccountId: instanceName,
      connectionStatus: deriveEvolutionConnectionStatus({
        enabled: evolution?.enabled === true,
        connectionState: typeof evolution?.connection_state === "string" ? evolution.connection_state : "close",
        phoneNumber: typeof evolution?.phone_number === "string" ? evolution.phone_number : null,
        lastError: typeof evolution?.last_error === "string" ? evolution.last_error : null,
      }),
      enabled: evolution?.enabled === true,
      webhookConfigured: true,
      lastError: typeof evolution?.last_error === "string" ? evolution.last_error : null,
    });
  }

  const connections = await listCompanyWhatsAppConnections(client, companyId, { sync: false });
  if (!connections.some((row) => row.isDefault)) {
    const preferred =
      connections.find((row) => row.providerType === "meta_cloud" && row.enabled) ??
      connections.find((row) => row.enabled) ??
      null;
    if (preferred) {
      await client
        .from("company_whatsapp_connections")
        .update({ is_default: true, updated_at: new Date().toISOString() })
        .eq("id", preferred.id)
        .eq("company_id", companyId);
    }
  }

  const refreshed = await listCompanyWhatsAppConnections(client, companyId, { sync: false });
  for (const connection of refreshed) {
    await stampChannelConnection(client, companyId, connection.providerType, connection.id);
  }
  return refreshed.map(publicWhatsAppConnection);
}

export async function listCompanyWhatsAppConnections(
  client: SupabaseClient,
  companyId: string,
  options: { sync?: boolean } = {},
): Promise<WhatsAppConnectionRecord[]> {
  if (options.sync !== false) {
    return syncCompanyWhatsAppConnections(client, companyId);
  }
  const { data, error } = await client
    .from("company_whatsapp_connections")
    .select(
      "id, company_id, provider_type, phone_number, provider_account_id, connection_status, enabled, is_default, webhook_configured, last_verified_at, last_error, created_at, updated_at",
    )
    .eq("company_id", companyId)
    .order("created_at", { ascending: true });
  if (error) throw new Error(error.message);
  return (data ?? []).map((row) => mapConnection(row as Record<string, unknown>));
}

export async function listCompanyWhatsAppWorkflowRoutes(
  client: SupabaseClient,
  companyId: string,
): Promise<Array<{ workflowKey: WhatsAppWorkflowKey; connectionId: string }>> {
  const { data, error } = await client
    .from("company_whatsapp_workflow_routes")
    .select("workflow_key, connection_id")
    .eq("company_id", companyId);
  if (error) throw new Error(error.message);
  return (data ?? []).map((row) => ({
    workflowKey: row.workflow_key as WhatsAppWorkflowKey,
    connectionId: String(row.connection_id),
  }));
}

export async function resolveCompanyWhatsAppConnection(
  client: SupabaseClient,
  companyId: string,
  routing: { connectionId?: string | null; workflowKey?: WhatsAppWorkflowKey | null } = {},
): Promise<WhatsAppConnectionRecord> {
  const connections = await syncCompanyWhatsAppConnections(client, companyId);
  const workflowRoutes = await listCompanyWhatsAppWorkflowRoutes(client, companyId);
  return selectOutboundWhatsAppConnection({
    companyId,
    connections,
    workflowRoutes,
    connectionId: routing.connectionId,
    workflowKey: routing.workflowKey,
  });
}

export async function findEnabledWhatsAppConnection(
  client: SupabaseClient,
  companyId: string,
  providerType: WhatsAppConnectionProvider,
  providerAccountId?: string | null,
): Promise<WhatsAppConnectionRecord | null> {
  const connections = await syncCompanyWhatsAppConnections(client, companyId);
  const accountId = String(providerAccountId ?? "").trim();
  return (
    connections.find(
      (row) =>
        row.providerType === providerType &&
        row.enabled &&
        (!accountId || row.providerAccountId === accountId),
    ) ?? null
  );
}

export async function setDefaultWhatsAppConnection(
  client: SupabaseClient,
  companyId: string,
  connectionId: string,
): Promise<WhatsAppConnectionRecord> {
  const connections = await syncCompanyWhatsAppConnections(client, companyId);
  const target = connections.find((row) => row.id === connectionId);
  if (!target) {
    throw Object.assign(new Error("WhatsApp connection not found for this company."), {
      code: "WHATSAPP_CONNECTION_NOT_FOUND",
    });
  }
  if (!target.enabled) {
    throw Object.assign(new Error("A disabled WhatsApp connection cannot be the default."), {
      code: "WHATSAPP_CONNECTION_DISABLED",
    });
  }
  if (target.connectionStatus !== "connected") {
    throw Object.assign(new Error("A disconnected WhatsApp connection cannot be the default."), {
      code: "WHATSAPP_CONNECTION_NOT_CONNECTED",
    });
  }

  const { error: clearError } = await client
    .from("company_whatsapp_connections")
    .update({ is_default: false, updated_at: new Date().toISOString() })
    .eq("company_id", companyId)
    .eq("is_default", true);
  if (clearError) throw new Error(clearError.message);

  const { error } = await client
    .from("company_whatsapp_connections")
    .update({ is_default: true, updated_at: new Date().toISOString() })
    .eq("id", connectionId)
    .eq("company_id", companyId);
  if (error) throw new Error(error.message);

  await client.rpc("set_company_whatsapp_active_provider", {
    p_company_id: companyId,
    p_provider: target.providerType === "evolution" ? "evolution_api" : "meta_cloud",
  });

  const refreshed = await listCompanyWhatsAppConnections(client, companyId, { sync: false });
  const saved = refreshed.find((row) => row.id === connectionId);
  if (!saved?.isDefault) {
    throw new Error("Default WhatsApp connection was not saved.");
  }
  return publicWhatsAppConnection(saved);
}

export async function setWhatsAppWorkflowRoute(
  client: SupabaseClient,
  companyId: string,
  workflowKey: WhatsAppWorkflowKey,
  connectionId: string,
): Promise<void> {
  const connections = await syncCompanyWhatsAppConnections(client, companyId);
  const target = connections.find((row) => row.id === connectionId && row.enabled);
  if (!target) {
    throw Object.assign(new Error("Workflow routing requires an enabled WhatsApp connection for this company."), {
      code: "WHATSAPP_CONNECTION_NOT_FOUND",
    });
  }
  if (target.connectionStatus !== "connected") {
    throw Object.assign(new Error("Workflow routing requires a connected WhatsApp connection. The route was not saved."), {
      code: "WHATSAPP_CONNECTION_NOT_CONNECTED",
    });
  }
  const { error } = await client.from("company_whatsapp_workflow_routes").upsert(
    {
      company_id: companyId,
      workflow_key: workflowKey,
      connection_id: connectionId,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "company_id,workflow_key" },
  );
  if (error) throw new Error(error.message);
}

export async function markWhatsAppConnectionVerified(
  client: SupabaseClient,
  companyId: string,
  connectionId: string,
  input: { ok: boolean; error?: string | null; phoneNumber?: string | null },
): Promise<void> {
  const patch: Record<string, unknown> = {
    last_verified_at: new Date().toISOString(),
    last_error: input.ok ? null : input.error ?? "verification_failed",
    updated_at: new Date().toISOString(),
  };
  if (input.phoneNumber) patch.phone_number = input.phoneNumber;
  if (!input.ok) patch.connection_status = "error";
  const { error } = await client
    .from("company_whatsapp_connections")
    .update(patch)
    .eq("id", connectionId)
    .eq("company_id", companyId);
  if (error) throw new Error(error.message);
}
