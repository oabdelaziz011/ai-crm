import type { SupabaseClient } from "@supabase/supabase-js";
import type {
  CompanyWhatsAppSettings,
  WhatsAppProviderKind,
  WhatsAppTokenStatus,
} from "@/lib/notifications/providers/whatsapp/types/whatsapp-types";
import type { CompanyWhatsAppTemplateBindings } from "@/lib/notifications/providers/whatsapp/templates/whatsapp-purpose-templates";
import {
  normalizeWhatsAppSecretForUpsert,
  whatsappSecretInputMeta,
} from "@/lib/notifications/providers/whatsapp/services/whatsapp-secret-input";
import { parseCompanyWhatsAppTemplateBindings } from "@/lib/notifications/providers/whatsapp/services/whatsapp-template-bindings";
import { resolveAuthenticatedApiBase } from "@/lib/api-server/normalize-api-base";

function mapTokenStatus(value: unknown): WhatsAppTokenStatus {
  const status = String(value ?? "unknown");
  if (
    status === "valid" ||
    status === "expired" ||
    status === "invalid" ||
    status === "unknown" ||
    status === "missing"
  ) {
    return status;
  }
  return "unknown";
}

function mapPublicRecord(
  record: Record<string, unknown>,
  templateBindings: CompanyWhatsAppTemplateBindings = {},
): CompanyWhatsAppSettings {
  return {
    companyId: String(record.company_id),
    enabled: Boolean(record.enabled),
    provider: (record.provider as WhatsAppProviderKind) ?? "meta_cloud",
    // Never expose masked secrets into editable form state — empty means "keep existing".
    accessToken: "",
    phoneNumberId: String(record.phone_number_id ?? ""),
    businessAccountId: String(record.business_account_id ?? ""),
    webhookVerifyToken: "",
    apiVersion: String(record.api_version ?? "v21.0"),
    appSecret: "",
    webhookCallbackUrl: String(record.webhook_callback_url ?? "").trim(),
    defaultLanguage: String(record.default_language ?? "en"),
    maxRetryCount: Number(record.max_retry_count ?? 3),
    templateBindings,
    hasAccessToken: Boolean(record.has_access_token),
    hasWebhookVerifyToken: Boolean(record.has_webhook_verify_token),
    hasAppSecret: Boolean(record.has_app_secret),
    tokenStatus: mapTokenStatus(record.token_status),
    tokenExpiresAt: record.token_expires_at ? String(record.token_expires_at) : null,
    tokenCheckedAt: record.token_checked_at ? String(record.token_checked_at) : null,
    lastSuccessfulSendAt: record.last_successful_send_at
      ? String(record.last_successful_send_at)
      : null,
    lastAuthError: record.last_auth_error ? String(record.last_auth_error) : null,
    lastAuthErrorAt: record.last_auth_error_at ? String(record.last_auth_error_at) : null,
    lastAuthErrorCode:
      record.last_auth_error_code == null || record.last_auth_error_code === ""
        ? null
        : Number(record.last_auth_error_code),
    updatedAt: record.updated_at ? String(record.updated_at) : undefined,
  };
}

export type WhatsAppSettingsDraft = Omit<
  CompanyWhatsAppSettings,
  | "companyId"
  | "hasAccessToken"
  | "hasWebhookVerifyToken"
  | "hasAppSecret"
  | "updatedAt"
  | "tokenStatus"
  | "tokenExpiresAt"
  | "tokenCheckedAt"
  | "lastSuccessfulSendAt"
  | "lastAuthError"
  | "lastAuthErrorAt"
  | "lastAuthErrorCode"
>;

export class WhatsAppSettingsRepository {
  constructor(private readonly client: SupabaseClient) {}

  private async loadTemplateBindings(companyId: string): Promise<CompanyWhatsAppTemplateBindings> {
    const { data, error } = await this.client
      .from("company_whatsapp_settings")
      .select("template_bindings")
      .eq("company_id", companyId)
      .maybeSingle();
    if (error) {
      // Column may not exist until migration 482 is applied — treat as empty.
      if (/template_bindings|column/i.test(error.message)) return {};
      throw new Error(error.message);
    }
    return parseCompanyWhatsAppTemplateBindings(
      (data as { template_bindings?: unknown } | null)?.template_bindings,
    );
  }

  async getPublic(companyId: string): Promise<CompanyWhatsAppSettings> {
    const { data, error } = await this.client.rpc("get_company_whatsapp_settings", {
      p_company_id: companyId,
    });
    if (error) throw new Error(error.message);
    const bindings = await this.loadTemplateBindings(companyId);
    return mapPublicRecord(data as Record<string, unknown>, bindings);
  }

  /** Server-side only — includes plaintext secrets via decrypt RPC. */
  async getSecure(companyId: string): Promise<CompanyWhatsAppSettings | null> {
    const { data, error } = await this.client.rpc("get_company_whatsapp_settings_decrypted", {
      p_company_id: companyId,
    });
    if (error) throw new Error(error.message);
    if (!data || typeof data !== "object") return null;

    const decrypted = data as Record<string, unknown>;
    const publicSettings = await this.getPublic(companyId);
    return {
      ...publicSettings,
      accessToken: String(decrypted.access_token ?? ""),
      webhookVerifyToken: String(decrypted.webhook_verify_token ?? ""),
      appSecret: String(decrypted.app_secret ?? ""),
      phoneNumberId: String(decrypted.phone_number_id ?? publicSettings.phoneNumberId),
      businessAccountId: String(decrypted.business_account_id ?? publicSettings.businessAccountId),
      apiVersion: String(decrypted.api_version ?? publicSettings.apiVersion),
      hasAccessToken: Boolean(
        decrypted.has_access_token ?? String(decrypted.access_token ?? "").trim(),
      ),
      hasWebhookVerifyToken: Boolean(
        decrypted.has_webhook_verify_token ??
          String(decrypted.webhook_verify_token ?? "").trim(),
      ),
      hasAppSecret: Boolean(
        decrypted.has_app_secret ?? String(decrypted.app_secret ?? "").trim(),
      ),
    };
  }

  async updateTemplateBindings(
    companyId: string,
    bindings: CompanyWhatsAppTemplateBindings,
  ): Promise<CompanyWhatsAppTemplateBindings> {
    const parsed = parseCompanyWhatsAppTemplateBindings(bindings);
    const { error } = await this.client
      .from("company_whatsapp_settings")
      .update({ template_bindings: parsed, updated_at: new Date().toISOString() })
      .eq("company_id", companyId);
    if (error) throw new Error(error.message);
    return parsed;
  }

  async upsert(companyId: string, settings: WhatsAppSettingsDraft): Promise<CompanyWhatsAppSettings> {
    const accessToken = normalizeWhatsAppSecretForUpsert(settings.accessToken);
    const webhookVerifyToken = normalizeWhatsAppSecretForUpsert(settings.webhookVerifyToken);
    const appSecret = normalizeWhatsAppSecretForUpsert(settings.appSecret);

    let prior: CompanyWhatsAppSettings | null = null;
    try {
      prior = await this.getPublic(companyId);
    } catch {
      prior = null;
    }
    const priorBound = Boolean(
      (prior?.phoneNumberId ?? "").trim() || prior?.hasAccessToken,
    );
    const nextPhone = String(settings.phoneNumberId ?? "").trim();
    const nextBound = Boolean(nextPhone || accessToken || prior?.hasAccessToken);

    // Safe diagnostics only — never log plaintext secrets.
    console.info("[whatsapp-settings.upsert]", {
      at: new Date().toISOString(),
      companyId,
      tokenSource: "request.body.accessToken",
      tokenFrom: "request",
      accessToken: whatsappSecretInputMeta(settings.accessToken),
      accessTokenWillReplace: Boolean(accessToken),
      webhookVerifyToken: whatsappSecretInputMeta(settings.webhookVerifyToken),
      webhookVerifyTokenWillReplace: Boolean(webhookVerifyToken),
      appSecret: whatsappSecretInputMeta(settings.appSecret),
      appSecretWillReplace: Boolean(appSecret),
      phoneNumberId: nextPhone || null,
      businessAccountId: settings.businessAccountId?.trim() || null,
    });

    const { data, error } = await this.client.rpc("upsert_company_whatsapp_settings", {
      p_company_id: companyId,
      p_enabled: settings.enabled,
      p_provider: settings.provider,
      p_access_token: accessToken,
      p_phone_number_id: settings.phoneNumberId,
      p_business_account_id: settings.businessAccountId,
      p_webhook_verify_token: webhookVerifyToken,
      p_default_language: settings.defaultLanguage,
      p_max_retry_count: settings.maxRetryCount,
      p_api_version: settings.apiVersion,
      p_app_secret: appSecret,
      p_webhook_callback_url: settings.webhookCallbackUrl?.trim() ?? "",
    });
    if (error) throw new Error(error.message);

    if (settings.templateBindings && Object.keys(settings.templateBindings).length > 0) {
      await this.updateTemplateBindings(companyId, settings.templateBindings);
    }

    const bindings = await this.loadTemplateBindings(companyId);
    const saved = mapPublicRecord(data as Record<string, unknown>, bindings);
    // Reconnect audit when a previously unbound company gains a working binding.
    if (!priorBound && nextBound && settings.enabled !== false) {
      try {
        await this.client.rpc("record_whatsapp_connection_lifecycle_event", {
          p_action: "reconnect_manual",
          p_company_id: companyId,
          p_phone_number_id: saved.phoneNumberId || nextPhone || null,
          p_business_account_id: saved.businessAccountId || null,
          p_meta: { source: "manual" },
          p_actor_user_id: null,
        });
      } catch {
        // Audit must not block a successful settings save.
      }
    }
    // Manual Meta connect must create this company's templates immediately.
    // Failure here must not undo a successful settings save; the sync worker retries.
    if (saved.phoneNumberId && saved.businessAccountId && settings.enabled !== false) {
      try {
        const base = resolveAuthenticatedApiBase();
        const session = await this.client.auth.getSession();
        const token = session.data.session?.access_token;
        if (base && token) {
          await fetch(`${base}/whatsapp/onboarding/prepare`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({ companyId }),
          });
        }
      } catch {
        // Template preparation is retried by the sync worker.
      }
    }
    return saved;
  }
}
