import { supabase } from "@/lib/supabase";
import {
  isAuthenticatedApiConfigured,
  resolveAuthenticatedApiBase,
} from "@/lib/api-server/normalize-api-base";

async function buildAuthHeaders(): Promise<Record<string, string>> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

function mapWhatsAppNetworkError(error: unknown, base: string): Error {
  const message = error instanceof Error ? error.message : String(error);
  if (/failed to fetch|networkerror|load failed|fetch failed/i.test(message)) {
    return new Error(
      `Cannot reach WhatsApp API at ${base}. Check that VITE_API_SERVER_URL is online (api-server running) and reachable from this browser.`,
    );
  }
  return error instanceof Error ? error : new Error(message);
}

async function postWhatsAppApi<T>(path: string, body: Record<string, unknown>): Promise<T> {
  const base = resolveAuthenticatedApiBase();
  if (!base) {
    throw new Error("VITE_API_SERVER_URL is not configured");
  }

  let response: Response;
  try {
    response = await fetch(`${base}${path}`, {
      method: "POST",
      headers: await buildAuthHeaders(),
      credentials: "include",
      body: JSON.stringify(body),
    });
  } catch (error) {
    throw mapWhatsAppNetworkError(error, base);
  }

  let payload: T & { error?: string; message?: string };
  try {
    payload = (await response.json()) as T & { error?: string; message?: string };
  } catch {
    throw new Error(`WhatsApp API returned non-JSON (${response.status}) from ${base}${path}`);
  }
  if (!response.ok) {
    throw new Error(payload.message ?? payload.error ?? `WhatsApp API failed (${response.status})`);
  }
  return payload;
}

export type WhatsAppHealthResponse = {
  ok: boolean;
  provider: string;
  latencyMs: number;
  enabled: boolean;
  error?: string;
};

export type WhatsAppConnectionTestResponse = {
  ok: boolean;
  latencyMs: number;
  error?: string;
  metaErrorCode?: number;
  metaErrorSubcode?: number;
  tokenStatus: "valid" | "expired" | "invalid" | "unknown" | "missing";
  tokenExpiresAt: string | null;
  accessToken: { ok: boolean; error?: string; ownerId?: string; ownerName?: string };
  phoneNumber: {
    ok: boolean;
    error?: string;
    id?: string;
    displayPhoneNumber?: string;
    verifiedName?: string;
    owningWabaId?: string | null;
  };
  businessAccount: {
    ok: boolean;
    error?: string;
    id?: string;
    name?: string;
    phoneNumberBelongsToWaba?: boolean;
  };
  mismatch?: {
    configuredPhoneNumberId: string;
    configuredWabaId: string | null;
    actualWabaIdFromMeta: string | null;
    incorrectValue: "phone_number_id" | "waba_id" | "access_token" | "unknown";
    wabaPhoneNumberIds?: string[];
    detail: string;
  };
  diagnostics?: {
    tokenSource: string;
    tokenFrom: string;
    phoneNumberId: string | null;
    checkedAt: string;
    tokenFingerprint: {
      present: boolean;
      length: number;
      prefix: string | null;
      sha256_12: string | null;
    };
  };
};

export function fetchWhatsAppHealth(companyId: string): Promise<WhatsAppHealthResponse> {
  return postWhatsAppApi<WhatsAppHealthResponse>("/whatsapp/health", { companyId });
}

export function testWhatsAppConnection(companyId: string): Promise<WhatsAppConnectionTestResponse> {
  return postWhatsAppApi<WhatsAppConnectionTestResponse>("/whatsapp/test-connection", {
    companyId,
  });
}

export function sendWhatsAppTestMessage(companyId: string, recipientPhone: string) {
  return postWhatsAppApi("/whatsapp/test-message", { companyId, recipientPhone });
}

export function sendWhatsAppTextMessage(
  companyId: string,
  recipientPhone: string,
  text: string,
  _options?: { sessionWindowOpen?: boolean },
) {
  // sessionWindowOpen is ignored by the server (channel_sessions.last_inbound_at).
  return postWhatsAppApi("/whatsapp/send-text", {
    companyId,
    recipientPhone,
    text,
  });
}

export function sendWhatsAppPurposeMessage(
  companyId: string,
  recipientPhone: string,
  purpose: string,
  params: Record<string, string>,
  languageCode?: string,
) {
  return postWhatsAppApi("/whatsapp/send-purpose", {
    companyId,
    recipientPhone,
    purpose,
    params,
    ...(languageCode ? { languageCode } : {}),
  });
}

export function processWhatsAppQueue(companyId: string) {
  return postWhatsAppApi("/whatsapp/process-queue", { companyId });
}

export type WhatsAppTemplateCatalogEntry = {
  purpose: string;
  recommendedMetaName: string;
  language: string;
  category: string;
  recipient: string;
  body: string;
  variableKeys: string[];
  examples: Record<string, string>;
  allowsHelloWorld: boolean;
  description: string;
};

export type WhatsAppCompanyTemplateRow = {
  id: string;
  companyId: string;
  purposeKey: string;
  languageCode: string;
  metaTemplateName: string;
  metaTemplateId: string | null;
  metaStatus: string;
  category: string | null;
  recipient: string | null;
  lastSyncedAt: string | null;
  lastError: string | null;
  lastErrorCode: string | null;
  createdAt: string;
  updatedAt: string;
};

export type WhatsAppTemplateReadinessPayload = import("@/lib/notifications/providers/whatsapp/services/whatsapp-template-readiness").WhatsAppTemplateSetupReadiness;

export type WhatsAppTemplatesListResponse = {
  companyId: string;
  setupPending?: boolean;
  connection: {
    enabled: boolean;
    phoneNumberId: string | null;
    businessAccountId: string | null;
    tokenStatus: string;
    defaultLanguage: string;
  };
  lastSyncedAt: string | null;
  catalog: WhatsAppTemplateCatalogEntry[];
  templates: WhatsAppCompanyTemplateRow[];
  readiness?: WhatsAppTemplateReadinessPayload;
};

export type WhatsAppTemplatesSyncResponse = {
  companyId: string;
  syncedAt: string;
  listedFromMeta: number;
  upserted: number;
  notCreated: number;
  approved: number;
  templates: WhatsAppCompanyTemplateRow[];
};

export type WhatsAppTemplatesProvisionResponse = {
  companyId: string;
  languageCode: string;
  listedFromMeta: number;
  created: number;
  reused: number;
  failed: number;
  /** True only when every requested purpose succeeded. */
  ok: boolean;
  /** True when some purposes failed and some succeeded. */
  partial: boolean;
  purposes: Array<{
    purpose: string;
    action: string;
    metaTemplateName: string;
    languageCode: string;
    metaStatus: string;
    metaTemplateId: string | null;
    error: string | null;
    errorCode: string | null;
    at?: string;
    companyId?: string;
  }>;
  failures: Array<{
    purpose: string;
    metaTemplateName: string;
    companyId: string;
    at: string;
    errorCode: string | null;
    error: string | null;
  }>;
  templates: WhatsAppCompanyTemplateRow[];
};

async function getWhatsAppApi<T>(path: string, query: Record<string, string>): Promise<T> {
  const base = resolveAuthenticatedApiBase();
  if (!base) {
    throw new Error("VITE_API_SERVER_URL is not configured");
  }
  const params = new URLSearchParams(query);
  const url = `${base}${path}?${params.toString()}`;
  let response: Response;
  try {
    response = await fetch(url, {
      method: "GET",
      headers: await buildAuthHeaders(),
      credentials: "include",
    });
  } catch (error) {
    throw mapWhatsAppNetworkError(error, base);
  }
  let payload: T & { error?: string; message?: string };
  try {
    payload = (await response.json()) as T & { error?: string; message?: string };
  } catch {
    throw new Error(`WhatsApp API returned non-JSON (${response.status}) from ${url}`);
  }
  if (!response.ok) {
    throw new Error(payload.message ?? payload.error ?? `WhatsApp API failed (${response.status})`);
  }
  return payload;
}

export function fetchWhatsAppTemplateCatalog(companyId: string) {
  return getWhatsAppApi<{ companyId: string; catalog: WhatsAppTemplateCatalogEntry[] }>(
    "/whatsapp/templates/catalog",
    { companyId },
  );
}

export function fetchWhatsAppCompanyTemplates(companyId: string) {
  return getWhatsAppApi<WhatsAppTemplatesListResponse>("/whatsapp/templates", { companyId });
}

export function syncWhatsAppCompanyTemplates(companyId: string, options?: { languageCode?: string }) {
  return postWhatsAppApi<WhatsAppTemplatesSyncResponse>("/whatsapp/templates/sync", {
    companyId,
    ...(options?.languageCode ? { languageCode: options.languageCode } : {}),
  });
}

export function provisionWhatsAppCompanyTemplates(
  companyId: string,
  options?: { purposes?: string[]; languageCode?: string },
) {
  const purposes =
    options?.purposes?.map((p) => String(p).trim()).filter(Boolean) ?? undefined;
  return postWhatsAppApi<WhatsAppTemplatesProvisionResponse>("/whatsapp/templates/provision", {
    companyId,
    ...(purposes && purposes.length > 0 ? { purposes } : {}),
    ...(options?.languageCode ? { languageCode: options.languageCode } : {}),
  });
}

export function isWhatsAppApiConfigured(): boolean {
  return isAuthenticatedApiConfigured();
}
