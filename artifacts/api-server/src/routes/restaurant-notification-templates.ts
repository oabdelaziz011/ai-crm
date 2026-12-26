/**
 * Restaurant notification provider status and template reconciliation.
 * Responses never include access tokens or other WABA secrets.
 */
import { Router, type IRouter } from "express";
import { requireSupabaseAuth } from "../middleware/supabase-auth.js";
import { confineToPathPrefixes } from "../middleware/confine-router-paths.js";
import { HttpError } from "../middleware/error-handler.js";
import { requireRequestAnyCompanyPermission } from "../lib/request-company-permission.js";
import { assertRouteCommercialFeature } from "../lib/route-commercial-auth.js";
import { createServiceDataClient } from "../platform/service-data-client.js";
import { isWhatsAppEmbeddedSignupEnabled } from "../services/whatsapp-embedded-signup-flags.js";
import {
  reconcileRestaurantNotificationTemplates,
  retryFailedRestaurantNotificationTemplateJobs,
} from "../services/restaurant-notifications/restaurant-notification-template-reconcile.js";
import { readMetaEmbeddedSignupEnvConfig } from "../services/whatsapp-embedded-signup-flags.js";

const router: IRouter = Router();
router.use(confineToPathPrefixes("/restaurant/notifications"));
router.use(requireSupabaseAuth);

function companyOf(req: { supabaseCompanyId?: string | null }): string {
  const companyId = String(req.supabaseCompanyId ?? "").trim();
  if (!companyId) throw new HttpError(401, "Authenticated company context required", "unauthorized");
  return companyId;
}

function connectionState(input: {
  activeProvider: "meta_cloud" | "evolution_api" | "none";
  metaConfigured: boolean;
  metaConnected: boolean;
  tokenStatus: string;
  evolutionConfigured: boolean;
  evolutionEnabled: boolean;
  evolutionState: string;
}): "connected" | "disconnected" | "incomplete" | "invalid" | "expired" | "missing" {
  if (input.tokenStatus === "expired") return "expired";
  if (input.tokenStatus === "invalid") return "invalid";
  if (input.activeProvider === "meta_cloud" && input.metaConnected) return "connected";
  if (input.activeProvider === "evolution_api" && input.evolutionEnabled && input.evolutionState === "open") {
    return "connected";
  }
  if (input.metaConfigured && !input.metaConnected) return "incomplete";
  if (input.evolutionConfigured && (!input.evolutionEnabled || input.evolutionState !== "open")) return "disconnected";
  if (input.activeProvider === "none" && (input.metaConfigured || input.evolutionConfigured)) return "disconnected";
  return "missing";
}

async function loadProviderStatus(companyId: string) {
  const client = createServiceDataClient();
  const [{ data: provider }, settingsResult, { data: evolution }, { data: connections }, { data: jobs }] = await Promise.all([
    client.rpc("get_company_whatsapp_active_provider", { p_company_id: companyId }),
    client.rpc("get_company_whatsapp_settings", { p_company_id: companyId }),
    client
      .from("company_evolution_whatsapp_settings")
      .select("enabled, connection_state, last_error, phone_number")
      .eq("company_id", companyId)
      .maybeSingle(),
    client
      .from("company_whatsapp_connections")
      .select("provider_type, connection_status, enabled, webhook_configured")
      .eq("company_id", companyId),
    client
      .from("restaurant_whatsapp_template_jobs")
      .select("purpose_key, language_code, state, last_error, last_error_code, updated_at, attempt_count")
      .eq("company_id", companyId),
  ]);

  const publicSettings = settingsResult.data && typeof settingsResult.data === "object"
    ? settingsResult.data as Record<string, unknown>
    : null;
  const hasPhoneNumberId = Boolean(String(publicSettings?.phone_number_id ?? "").trim());
  const hasWabaId = Boolean(String(publicSettings?.business_account_id ?? "").trim());
  const hasAccessToken = publicSettings?.has_access_token === true;
  const metaConfigured = hasPhoneNumberId || hasWabaId || hasAccessToken || publicSettings?.enabled === true;
  const tokenStatus = String(publicSettings?.token_status ?? (metaConfigured ? "unknown" : "missing"));
  const metaConnected = Boolean(publicSettings?.enabled === true && hasPhoneNumberId && hasWabaId && hasAccessToken);
  const activeProvider = provider === "meta_cloud" || provider === "evolution_api" ? provider : "none";
  const missingSteps: string[] = [];
  if (!metaConfigured && !evolution) missingSteps.push("no_whatsapp_connection");
  if (!hasWabaId) missingSteps.push("waba_id");
  if (!hasPhoneNumberId) missingSteps.push("phone_number_id");
  if (!hasAccessToken) missingSteps.push("access_token");
  if (activeProvider === "none") missingSteps.push("active_provider");
  if (!isWhatsAppEmbeddedSignupEnabled()) missingSteps.push("embedded_signup_unavailable");

  return {
    companyId,
    activeProvider,
    connectionState: connectionState({
      activeProvider,
      metaConfigured,
      metaConnected,
      tokenStatus,
      evolutionConfigured: Boolean(evolution),
      evolutionEnabled: evolution?.enabled === true,
      evolutionState: String(evolution?.connection_state ?? "missing"),
    }),
    meta: {
      configured: metaConfigured,
      connected: metaConnected,
      enabled: publicSettings?.enabled === true,
      hasPhoneNumberId,
      hasWabaId,
      hasAccessToken,
      tokenStatus,
      lastAuthError: publicSettings?.last_auth_error ? "credential_error" : null,
    },
    evolution: {
      configured: Boolean(evolution),
      enabled: evolution?.enabled === true,
      connectionState: evolution?.connection_state ?? "missing",
      lastError: evolution?.last_error ? "evolution_error" : null,
    },
    connections: (connections ?? []).map((row) => ({
      providerType: row.provider_type,
      connectionStatus: row.connection_status,
      enabled: row.enabled === true,
      webhookConfigured: row.webhook_configured === true,
    })),
    jobs: jobs ?? [],
    embeddedSignup: {
      serverEnabled: isWhatsAppEmbeddedSignupEnabled(),
    },
    missingSteps,
  };
}

router.get("/restaurant/notifications/provider-status", async (req, res, next) => {
  try {
    const companyId = companyOf(req);
    await requireRequestAnyCompanyPermission(req, companyId, [
      "restaurant.settings.view",
      "restaurant.settings.manage",
    ]);
    res.json(await loadProviderStatus(companyId));
  } catch (error) {
    next(error);
  }
});

router.post("/restaurant/notifications/validate-connection", async (req, res, next) => {
  try {
    const companyId = companyOf(req);
    await requireRequestAnyCompanyPermission(req, companyId, [
      "restaurant.settings.view",
      "restaurant.settings.manage",
    ]);
    const status = await loadProviderStatus(companyId);
    if (status.activeProvider === "evolution_api") {
      res.json({
        ok: status.connectionState === "connected",
        provider: "evolution_api",
        connectionState: status.connectionState,
        tokenStatus: "missing",
        phoneNumberBelongsToWaba: null,
        error: status.connectionState === "connected" ? null : "evolution_disconnected",
      });
      return;
    }
    if (!status.meta.hasAccessToken || !status.meta.hasPhoneNumberId || !status.meta.hasWabaId) {
      res.json({
        ok: false,
        provider: status.activeProvider,
        connectionState: status.connectionState,
        tokenStatus: status.meta.tokenStatus,
        phoneNumberBelongsToWaba: null,
        error: "meta_credentials_incomplete",
      });
      return;
    }

    const client = createServiceDataClient();
    const {
      createSupabaseWhatsAppCredentialLifecycle,
      performWhatsAppConnectionTest,
      persistConnectionTestResult,
    } = await import("@workspace/channel-platform");
    const { WhatsAppSettingsRepository } = await import(
      "@login-app/lib/notifications/providers/whatsapp/services/whatsapp-settings-repository.js"
    );
    const credentials = await new WhatsAppSettingsRepository(client).getSecure(companyId);
    if (!credentials?.accessToken || !credentials.phoneNumberId || !credentials.businessAccountId) {
      res.json({
        ok: false,
        provider: status.activeProvider,
        connectionState: "incomplete",
        tokenStatus: "missing",
        phoneNumberBelongsToWaba: null,
        error: "meta_credentials_incomplete",
      });
      return;
    }
    const report = await performWhatsAppConnectionTest({
      runtimeConfig: {
        phoneNumberId: credentials.phoneNumberId,
        accessToken: credentials.accessToken,
        verifyToken: credentials.webhookVerifyToken,
        appSecret: credentials.appSecret,
        apiVersion: credentials.apiVersion,
        businessAccountId: credentials.businessAccountId,
      },
      appSecret:
        String(credentials.appSecret ?? "").trim()
        || String(readMetaEmbeddedSignupEnvConfig()?.appSecret ?? "").trim()
        || null,
      appId: String(readMetaEmbeddedSignupEnvConfig()?.appId ?? "").trim() || null,
    });
    await persistConnectionTestResult({
      companyId,
      lifecycle: createSupabaseWhatsAppCredentialLifecycle(client),
      report,
    });
    res.json({
      ok: report.ok === true,
      provider: "meta_cloud",
      connectionState: report.ok ? "connected" : report.tokenStatus === "expired" ? "expired" : report.tokenStatus === "invalid" ? "invalid" : "incomplete",
      tokenStatus: report.tokenStatus,
      phoneNumberBelongsToWaba: report.businessAccount?.phoneNumberBelongsToWaba
        ?? (report.phoneNumber?.owningWabaId
          ? report.phoneNumber.owningWabaId === credentials.businessAccountId
          : null),
      phoneNumberId: credentials.phoneNumberId || null,
      wabaId: credentials.businessAccountId || null,
      error: report.ok ? null : "connection_test_failed",
    });
  } catch (error) {
    next(error);
  }
});

router.post("/restaurant/notifications/templates/reconcile", async (req, res, next) => {
  try {
    const companyId = companyOf(req);
    await requireRequestAnyCompanyPermission(req, companyId, ["restaurant.settings.manage"]);
    await assertRouteCommercialFeature(companyId, "whatsapp_channel");
    const client = createServiceDataClient();
    const result = await reconcileRestaurantNotificationTemplates(client, companyId);
    res.json(result);
  } catch (error) {
    next(error);
  }
});

router.post("/restaurant/notifications/templates/retry-failed", async (req, res, next) => {
  try {
    const companyId = companyOf(req);
    await requireRequestAnyCompanyPermission(req, companyId, ["restaurant.settings.manage"]);
    await assertRouteCommercialFeature(companyId, "whatsapp_channel");
    const client = createServiceDataClient();
    const retried = await retryFailedRestaurantNotificationTemplateJobs(client, companyId);
    const result = await reconcileRestaurantNotificationTemplates(client, companyId);
    res.json({ retried, ...result });
  } catch (error) {
    next(error);
  }
});

export default router;
