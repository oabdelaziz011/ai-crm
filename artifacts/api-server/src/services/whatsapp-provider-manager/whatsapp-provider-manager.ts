import type { SupabaseClient } from "@supabase/supabase-js";
import {
  disconnectEvolutionWhatsApp,
  loadEvolutionSettings,
  type ActiveWhatsAppProvider as LegacyActive,
} from "../evolution-whatsapp/evolution-whatsapp-service.js";
import { ensureEvolutionWhatsAppChannel } from "../evolution-whatsapp/ensure-evolution-whatsapp-channel.js";
import {
  isEvolutionWhatsAppEnabled,
  resolveEvolutionApiKey,
} from "../evolution-whatsapp/evolution-whatsapp-flags.js";
import type {
  ActiveWhatsAppProvider,
  WhatsAppConnectionMethod,
  WhatsAppConnectionStatus,
  WhatsAppProviderManagerSnapshot,
  WhatsAppProviderMethodSnapshot,
} from "./types.js";

export type { ActiveWhatsAppProvider, WhatsAppConnectionMethod, WhatsAppProviderManagerSnapshot };

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function normalizeActiveProvider(value: unknown): ActiveWhatsAppProvider {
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
  if (error) {
    throw new Error(
      `Unable to resolve active WhatsApp provider (${error.message}). Outbound was not dispatched.`,
    );
  }
  return normalizeActiveProvider(data);
}

async function recordManagerEvent(
  client: SupabaseClient,
  input: {
    companyId: string;
    action: string;
    fromProvider?: string | null;
    toProvider?: string | null;
    connectionMethod?: string | null;
    status?: string;
    errorMessage?: string | null;
    meta?: Record<string, unknown>;
  },
): Promise<void> {
  try {
    await client.rpc("record_whatsapp_provider_manager_event", {
      p_company_id: input.companyId,
      p_action: input.action,
      p_from_provider: input.fromProvider ?? null,
      p_to_provider: input.toProvider ?? null,
      p_connection_method: input.connectionMethod ?? null,
      p_status: input.status ?? "succeeded",
      p_error_message: input.errorMessage ?? null,
      p_meta: input.meta ?? {},
    });
  } catch {
    // Audit must not block switching.
  }
}

export async function switchActiveWhatsAppProvider(
  client: SupabaseClient,
  companyId: string,
  provider: ActiveWhatsAppProvider,
  expectedFrom?: ActiveWhatsAppProvider | null,
): Promise<{ from: ActiveWhatsAppProvider; to: ActiveWhatsAppProvider }> {
  const { data, error } = await client.rpc("switch_company_whatsapp_active_provider", {
    p_company_id: companyId,
    p_provider: provider,
    p_expected_from: expectedFrom ?? null,
  });
  if (error) {
    throw new Error(error.message);
  }
  const row = asRecord(data);
  return {
    from: normalizeActiveProvider(row.from),
    to: normalizeActiveProvider(row.to ?? provider),
  };
}

type MetaSettingsLite = {
  enabled: boolean;
  phoneNumberId: string | null;
  businessAccountId: string | null;
  tokenStatus: string | null;
  hasAccessToken: boolean;
};

type EmbeddedSignupLite = {
  status: string | null;
  coexistenceEnabled: boolean;
  coexistenceEligible: boolean;
  onboardingMethod: string | null;
};

async function loadMetaSettingsLite(
  client: SupabaseClient,
  companyId: string,
): Promise<MetaSettingsLite> {
  const { data, error } = await client
    .from("company_whatsapp_settings")
    .select(
      "enabled, phone_number_id, business_account_id, token_status, access_token_encrypted, access_token",
    )
    .eq("company_id", companyId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  const row = asRecord(data);
  const enc = typeof row.access_token_encrypted === "string" ? row.access_token_encrypted : "";
  const plain = typeof row.access_token === "string" ? row.access_token : "";
  return {
    enabled: row.enabled === true,
    phoneNumberId:
      typeof row.phone_number_id === "string" && row.phone_number_id.trim()
        ? row.phone_number_id.trim()
        : null,
    businessAccountId:
      typeof row.business_account_id === "string" && row.business_account_id.trim()
        ? row.business_account_id.trim()
        : null,
    tokenStatus: typeof row.token_status === "string" ? row.token_status : null,
    hasAccessToken: Boolean(enc || plain),
  };
}

async function loadEmbeddedSignupLite(
  client: SupabaseClient,
  companyId: string,
): Promise<EmbeddedSignupLite> {
  const { data, error } = await client
    .from("company_whatsapp_embedded_signup")
    .select("status, coexistence_enabled, coexistence_eligible, onboarding_method")
    .eq("company_id", companyId)
    .maybeSingle();
  if (error) {
    // Table may be empty / RLS — treat as no ES row.
    return {
      status: null,
      coexistenceEnabled: false,
      coexistenceEligible: false,
      onboardingMethod: null,
    };
  }
  const row = asRecord(data);
  return {
    status: typeof row.status === "string" ? row.status : null,
    coexistenceEnabled: row.coexistence_enabled === true,
    coexistenceEligible: row.coexistence_eligible === true,
    onboardingMethod: typeof row.onboarding_method === "string" ? row.onboarding_method : null,
  };
}

export function evaluateEvolutionReadiness(input: {
  featureEnabled: boolean;
  enabled: boolean;
  connectionState: string;
  instanceName: string;
  hasApiKey: boolean;
  lastError: string | null;
}): { ready: boolean; status: WhatsAppConnectionStatus; detail: string | null } {
  if (!input.featureEnabled) {
    return { ready: false, status: "disconnected", detail: "Evolution feature disabled" };
  }
  if (input.connectionState === "connecting") {
    return { ready: false, status: "connecting", detail: "Waiting for QR pairing" };
  }
  if (input.lastError && input.connectionState !== "open") {
    return { ready: false, status: "failed", detail: input.lastError };
  }
  if (
    input.enabled &&
    input.connectionState === "open" &&
    input.instanceName.trim() &&
    input.hasApiKey
  ) {
    return { ready: true, status: "connected", detail: null };
  }
  return { ready: false, status: "disconnected", detail: "Evolution not paired" };
}

export function evaluateMetaReadiness(input: {
  enabled: boolean;
  phoneNumberId: string | null;
  hasAccessToken: boolean;
  tokenStatus: string | null;
  coexistence: boolean;
}): { ready: boolean; status: WhatsAppConnectionStatus; detail: string | null } {
  if (input.tokenStatus === "expired") {
    return { ready: false, status: "expired", detail: "Meta access token expired" };
  }
  if (input.tokenStatus === "invalid") {
    return { ready: false, status: "failed", detail: "Meta access token invalid" };
  }
  if (
    input.enabled &&
    input.phoneNumberId &&
    input.hasAccessToken &&
    input.tokenStatus !== "missing"
  ) {
    return { ready: true, status: "connected", detail: null };
  }
  if (input.phoneNumberId || input.hasAccessToken) {
    return {
      ready: false,
      status: "failed",
      detail: input.coexistence
        ? "Meta Coexistence credentials incomplete"
        : "Meta Cloud credentials incomplete",
    };
  }
  return {
    ready: false,
    status: "disconnected",
    detail: input.coexistence ? "Meta Coexistence not connected" : "Meta Cloud API not connected",
  };
}

function withActive(
  status: WhatsAppConnectionStatus,
  ready: boolean,
  isActive: boolean,
): WhatsAppConnectionStatus {
  if (isActive && ready) return "active";
  if (isActive && !ready) {
    // Selected but not ready — still surface readiness problem, keep selected visible via snapshot.activeProvider
    return status === "disconnected" ? "failed" : status;
  }
  return status;
}

export async function getCompanyWhatsAppProviderSnapshot(
  client: SupabaseClient,
  companyId: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<WhatsAppProviderManagerSnapshot> {
  const [activeProvider, evo, meta, es] = await Promise.all([
    getActiveWhatsAppProvider(client, companyId),
    loadEvolutionSettings(client, companyId),
    loadMetaSettingsLite(client, companyId),
    loadEmbeddedSignupLite(client, companyId),
  ]);

  const evoReady = evaluateEvolutionReadiness({
    featureEnabled: isEvolutionWhatsAppEnabled(env),
    enabled: evo.enabled,
    connectionState: evo.connectionState,
    instanceName: evo.instanceName,
    hasApiKey: Boolean(resolveEvolutionApiKey(env)),
    lastError: evo.lastError,
  });

  const coexistenceMode =
    es.coexistenceEnabled ||
    (es.status === "completed" && es.coexistenceEligible) ||
    /coexist/i.test(es.onboardingMethod ?? "");

  const metaCloudReady = evaluateMetaReadiness({
    enabled: meta.enabled,
    phoneNumberId: meta.phoneNumberId,
    hasAccessToken: meta.hasAccessToken,
    tokenStatus: meta.tokenStatus,
    coexistence: false,
  });

  const metaCoexReady = evaluateMetaReadiness({
    enabled: meta.enabled && coexistenceMode,
    phoneNumberId: coexistenceMode ? meta.phoneNumberId : null,
    hasAccessToken: coexistenceMode ? meta.hasAccessToken : false,
    tokenStatus: coexistenceMode ? meta.tokenStatus : "missing",
    coexistence: true,
  });

  // If coexistence mode is active on ES, prefer coexistence method as the Meta connection surface;
  // cloud_api still shows connected when Meta creds exist without coexistence.
  const methods: WhatsAppProviderMethodSnapshot[] = [
    {
      method: "evolution_qr",
      status: withActive(
        evoReady.status,
        evoReady.ready,
        activeProvider === "evolution_api",
      ),
      ready: evoReady.ready,
      phoneNumber: evo.phoneNumber,
      detail: evoReady.detail,
    },
    {
      method: "meta_cloud_api",
      status: withActive(
        coexistenceMode ? "disconnected" : metaCloudReady.status,
        !coexistenceMode && metaCloudReady.ready,
        activeProvider === "meta_cloud" && !coexistenceMode,
      ),
      ready: !coexistenceMode && metaCloudReady.ready,
      phoneNumber: coexistenceMode ? null : meta.phoneNumberId,
      detail: coexistenceMode
        ? "Company uses Meta Coexistence mode for Meta credentials"
        : metaCloudReady.detail,
    },
    {
      method: "meta_coexistence",
      status: withActive(
        coexistenceMode ? metaCoexReady.status : "disconnected",
        coexistenceMode && metaCoexReady.ready,
        activeProvider === "meta_cloud" && coexistenceMode,
      ),
      ready: coexistenceMode && metaCoexReady.ready,
      phoneNumber: coexistenceMode ? meta.phoneNumberId : null,
      detail: coexistenceMode ? metaCoexReady.detail : "Meta Coexistence not enabled",
    },
  ];

  const messagingAvailable =
    (activeProvider === "evolution_api" && evoReady.ready) ||
    (activeProvider === "meta_cloud" &&
      ((coexistenceMode && metaCoexReady.ready) || (!coexistenceMode && metaCloudReady.ready)));

  return {
    companyId,
    activeProvider,
    messagingAvailable,
    methods,
  };
}

export async function validateProviderReadiness(
  client: SupabaseClient,
  companyId: string,
  target: ActiveWhatsAppProvider,
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (target === "none") return { ok: true };
  const snapshot = await getCompanyWhatsAppProviderSnapshot(client, companyId, env);
  if (target === "evolution_api") {
    const method = snapshot.methods.find((m) => m.method === "evolution_qr");
    if (!method?.ready) {
      return { ok: false, reason: method?.detail ?? "Evolution is not ready" };
    }
    return { ok: true };
  }
  // meta_cloud — either cloud_api or coexistence method ready
  const metaMethod = snapshot.methods.find(
    (m) => (m.method === "meta_cloud_api" || m.method === "meta_coexistence") && m.ready,
  );
  if (!metaMethod) {
    return { ok: false, reason: "Meta WhatsApp is not connected or credentials are invalid" };
  }
  return { ok: true };
}

export async function activateWhatsAppProvider(input: {
  client: SupabaseClient;
  companyId: string;
  target: ActiveWhatsAppProvider;
  env?: NodeJS.ProcessEnv;
}): Promise<WhatsAppProviderManagerSnapshot> {
  const env = input.env ?? process.env;
  if (input.target === "none") {
    throw new Error("Cannot activate provider 'none'; disconnect instead.");
  }
  if (input.target === "evolution_api" && !isEvolutionWhatsAppEnabled(env)) {
    throw new Error("Evolution WhatsApp is disabled.");
  }

  const current = await getActiveWhatsAppProvider(input.client, input.companyId);
  const readiness = await validateProviderReadiness(
    input.client,
    input.companyId,
    input.target,
    env,
  );
  if (!readiness.ok) {
    await recordManagerEvent(input.client, {
      companyId: input.companyId,
      action: "validate_failed",
      fromProvider: current,
      toProvider: input.target,
      status: "rejected",
      errorMessage: readiness.reason,
    });
    throw new Error(readiness.reason);
  }

  try {
    const switched = await switchActiveWhatsAppProvider(
      input.client,
      input.companyId,
      input.target,
      current,
    );
    if (input.target === "evolution_api") {
      const settings = await loadEvolutionSettings(input.client, input.companyId);
      await ensureEvolutionWhatsAppChannel(input.client, {
        companyId: input.companyId,
        phoneNumber: settings.phoneNumber,
        instanceName: settings.instanceName,
      });
    }
    await recordManagerEvent(input.client, {
      companyId: input.companyId,
      action: switched.from === switched.to ? "activate" : "switch",
      fromProvider: switched.from,
      toProvider: switched.to,
      connectionMethod:
        input.target === "evolution_api" ? "evolution_qr" : "meta_cloud_api",
      status: "succeeded",
    });
  } catch (error) {
    await recordManagerEvent(input.client, {
      companyId: input.companyId,
      action: "switch_failed",
      fromProvider: current,
      toProvider: input.target,
      status: "failed",
      errorMessage: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }

  return getCompanyWhatsAppProviderSnapshot(input.client, input.companyId, env);
}

export async function disconnectWhatsAppProviderMethod(input: {
  client: SupabaseClient;
  companyId: string;
  method: WhatsAppConnectionMethod;
  env?: NodeJS.ProcessEnv;
  /**
   * Soft Meta disconnect callback — clears Meta credentials without touching Evolution.
   * Injected to avoid circular imports with whatsapp connection lifecycle.
   */
  disconnectMetaCredentials?: (companyId: string) => Promise<void>;
}): Promise<WhatsAppProviderManagerSnapshot> {
  const env = input.env ?? process.env;
  const before = await getActiveWhatsAppProvider(input.client, input.companyId);

  if (input.method === "evolution_qr") {
    // disconnectEvolutionWhatsApp already clears active_provider when it was evolution_api.
    await disconnectEvolutionWhatsApp({
      client: input.client,
      companyId: input.companyId,
      env,
    });
    const after = await getActiveWhatsAppProvider(input.client, input.companyId);
    await recordManagerEvent(input.client, {
      companyId: input.companyId,
      action: "disconnect",
      fromProvider: before,
      toProvider: after,
      connectionMethod: "evolution_qr",
      status: "succeeded",
    });
  } else {
    // Meta cloud or coexistence — clear Meta credentials only when caller provides hook.
    if (input.disconnectMetaCredentials) {
      await input.disconnectMetaCredentials(input.companyId);
    }
    if (before === "meta_cloud") {
      await switchActiveWhatsAppProvider(input.client, input.companyId, "none", before);
    }
    await recordManagerEvent(input.client, {
      companyId: input.companyId,
      action: "disconnect",
      fromProvider: before,
      toProvider: before === "meta_cloud" ? "none" : before,
      connectionMethod: input.method,
      status: "succeeded",
    });
  }

  return getCompanyWhatsAppProviderSnapshot(input.client, input.companyId, env);
}

/** Map manager active provider to legacy type used by older call sites (excludes none→meta invent). */
export function toLegacyActiveProvider(
  provider: ActiveWhatsAppProvider,
): LegacyActive | "none" {
  return provider;
}
