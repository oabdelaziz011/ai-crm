import { Router, type IRouter } from "express";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createServiceDataClient } from "../platform/service-data-client.js";
import i18next from "i18next";
import en from "@login-app/locales/en/common.json" with { type: "json" };
import { WhatsAppRenderer } from "@login-app/lib/notifications/providers/whatsapp/renderer/whatsapp-renderer";
import { createWhatsAppProvider } from "@login-app/lib/notifications/providers/whatsapp/services/whatsapp-provider";
import { createWhatsAppMessagesCommercialPort } from "../platform/whatsapp-messages-commercial-adapter.js";
import {
  EvolutionWhatsAppActiveProviderError,
  resolveWhatsAppProviderTransport,
} from "../platform/resolve-whatsapp-provider-transport.js";
import { WhatsAppActiveProviderResolutionError } from "../services/evolution-whatsapp/evolution-whatsapp-service.js";
import {
  parseWhatsAppChannelReferences,
  performWhatsAppOutboundHealthCheck,
  performWhatsAppConnectionTest,
  persistConnectionTestResult,
  createSupabaseWhatsAppCredentialsLoader,
  createSupabaseWhatsAppCredentialLifecycle,
  resolveWhatsAppRuntimeConfiguration,
  fingerprintWhatsAppAccessToken,
} from "@workspace/channel-platform";
import { providerOpsRateLimiter } from "../middleware/rate-limit.js";
import { requireCompanyScope, requireSupabaseAuth } from "../middleware/supabase-auth.js";
import { confineToPathPrefixes } from "../middleware/confine-router-paths.js";
import { HttpError } from "../middleware/error-handler.js";
import { assertRouteCommercialFeature } from "../lib/route-commercial-auth.js";
import {
  createUserScopedSupabaseClient,
  requireRequestAnyCompanyPermission,
  requireRequestCompanyPermission,
} from "../lib/request-company-permission.js";
import { isCompanyPermissionAuthorized } from "../lib/has-company-permission.js";
import {
  WhatsAppConnectionLifecycleError,
  disconnectCompanyWhatsAppConnection,
  transferCompanyWhatsAppConnection,
} from "../services/whatsapp-connection-lifecycle.js";
import { readMetaEmbeddedSignupEnvConfig } from "../services/whatsapp-embedded-signup-flags.js";
import {
  WhatsAppBusinessProfileError,
  createWhatsAppBusinessProfileDeps,
  diagnoseWhatsAppBusinessProfileAccess,
  getWhatsAppBusinessProfile,
  getWhatsAppPhoneVerificationStatus,
  syncWhatsAppBusinessProfile,
  updateWhatsAppBusinessProfile,
  updateWhatsAppBusinessProfilePicture,
} from "../services/whatsapp-business-profile.js";
import {
  listCompanyWhatsAppConnections,
  listCompanyWhatsAppWorkflowRoutes,
  markWhatsAppConnectionVerified,
  setDefaultWhatsAppConnection,
  setWhatsAppWorkflowRoute,
} from "../services/whatsapp-connections/whatsapp-connection-service.js";
import type { WhatsAppWorkflowKey } from "../services/whatsapp-connections/whatsapp-connection-routing.js";

/** Matches public.whatsapp_settings_can_manage (settings.edit). */
const WHATSAPP_SETTINGS_MANAGE_PERMISSION = "settings.edit";

/** Purpose-template sends are used by sales + settings flows. */
const WHATSAPP_PURPOSE_SEND_PERMISSIONS = [
  "orders.edit",
  "orders.assign_delivery",
  "orders.approve_cancellation",
  "settings.edit",
] as const;

function mapBusinessProfileError(error: unknown): never {
  if (error instanceof WhatsAppBusinessProfileError) {
    throw new HttpError(error.statusCode, error.message, error.code);
  }
  throw error;
}

async function assertWhatsAppBusinessProfileAccess(
  req: Parameters<typeof requireRequestCompanyPermission>[0],
  companyId: string,
): Promise<void> {
  await assertRouteCommercialFeature(companyId, "whatsapp_channel");
  await requireRequestCompanyPermission(req, companyId, WHATSAPP_SETTINGS_MANAGE_PERMISSION);
}

const router: IRouter = Router();

function mapLifecycleError(error: unknown): never {
  if (error instanceof WhatsAppConnectionLifecycleError) {
    throw new HttpError(error.statusCode, error.message, error.code);
  }
  throw error;
}

void i18next.init({
  lng: "en",
  resources: { en: { common: en } },
});

router.use(confineToPathPrefixes("/whatsapp"));
router.use(providerOpsRateLimiter);
router.use(requireSupabaseAuth);
// GET routes pass companyId as query; requireCompanyScope only reads body.
// Copy for every GET on this router (path shape varies by mount: /whatsapp/... vs /...).
router.use((req, res, next) => {
  if (req.method !== "GET") {
    next();
    return;
  }
  const queryCompanyId = String(req.query.companyId ?? "").trim();
  if (!queryCompanyId) {
    next();
    return;
  }
  const body =
    req.body && typeof req.body === "object" && !Array.isArray(req.body) && !Buffer.isBuffer(req.body)
      ? (req.body as Record<string, unknown>)
      : {};
  const bodyCompanyId = String(body.companyId ?? "").trim();
  if (bodyCompanyId && queryCompanyId !== bodyCompanyId) {
    res.status(400).json({ error: "companyId_mismatch" });
    return;
  }
  req.body = { ...body, companyId: queryCompanyId };
  next();
});
router.use(requireCompanyScope("companyId"));

function getServiceClient() {
  return createServiceDataClient();
}

/** Fail-closed: never silent-fall back to Meta when Evolution is selected. */
async function resolveWhatsAppTransport(
  client: SupabaseClient,
  companyId: string,
) {
  return resolveWhatsAppProviderTransport(client, companyId);
}

function mapWhatsAppProviderResolutionError(error: unknown): never {
  if (
    error instanceof EvolutionWhatsAppActiveProviderError ||
    error instanceof WhatsAppActiveProviderResolutionError
  ) {
    throw new HttpError(503, error.message, error.code);
  }
  throw error;
}

async function createProvider(client: SupabaseClient, companyId = "") {
  const t = i18next.getFixedT("en", "common");
  const renderer = WhatsAppRenderer.fromI18n(t);
  // Supabase client generics differ between service-role factory and provider constructors.
  const providerClient = client as unknown as Parameters<typeof createWhatsAppProvider>[0];
  let transport;
  try {
    transport = await resolveWhatsAppTransport(client, companyId);
  } catch (error) {
    mapWhatsAppProviderResolutionError(error);
  }
  return createWhatsAppProvider(providerClient, transport, renderer, {
    whatsappMessagesCommercial: createWhatsAppMessagesCommercialPort(
      client as unknown as Parameters<typeof createWhatsAppMessagesCommercialPort>[0],
    ),
  });
}

router.post("/whatsapp/health", async (req, res, next) => {
  try {
    const companyId = String(req.body?.companyId ?? "");
    const client = getServiceClient();
    const credentialsLoader = createSupabaseWhatsAppCredentialsLoader(client);
    const credentials = companyId
      ? await credentialsLoader.loadByCompanyId(companyId)
      : null;
    const tokenFp = credentials
      ? fingerprintWhatsAppAccessToken(credentials.accessToken)
      : null;
    if (credentials && tokenFp) {
      console.info("[whatsapp.health]", {
        at: new Date().toISOString(),
        companyId,
        phoneNumberId: credentials.phoneNumberId || null,
        businessAccountId: credentials.businessAccountId || null,
        tokenSource: "company_whatsapp_settings.get_company_whatsapp_settings_decrypted",
        tokenFrom: "database",
        ...tokenFp,
      });
    }
    const provider = await createProvider(client, companyId);
    const result = await provider.healthCheck(companyId);
    console.info("[whatsapp.health.result]", {
      at: new Date().toISOString(),
      companyId,
      ok: result.ok,
      tokenFingerprint: tokenFp?.sha256_12 ?? null,
      tokenLength: tokenFp?.length ?? null,
    });
    res.json({
      ...result,
      diagnostics: credentials && tokenFp
        ? {
            tokenSource: "company_whatsapp_settings.get_company_whatsapp_settings_decrypted",
            tokenFrom: "database",
            tokenFingerprint: tokenFp,
            phoneNumberId: credentials.phoneNumberId || null,
            checkedAt: new Date().toISOString(),
          }
        : undefined,
    });
  } catch (error) {
    next(error);
  }
});

router.post("/whatsapp/test-message", async (req, res, next) => {
  try {
    const { assertLocalExternalOutboundAllowed } = await import("../lib/local-outbound-guard.js");
    assertLocalExternalOutboundAllowed("whatsapp/test-message");
    const companyId = String(req.body?.companyId ?? "");
    const recipientPhone = String(req.body?.recipientPhone ?? "");
    if (!recipientPhone) {
      res.status(400).json({ error: "recipientPhone required" });
      return;
    }
    await assertRouteCommercialFeature(companyId, "whatsapp_channel");
    const client = getServiceClient();
    const provider = await createProvider(client, companyId);
    const result = await provider.sendTestMessage(companyId, recipientPhone);
    res.json(result);
  } catch (error) {
    next(error);
  }
});

router.post("/whatsapp/send-text", async (req, res, next) => {
  try {
    const { assertLocalExternalOutboundAllowed } = await import("../lib/local-outbound-guard.js");
    assertLocalExternalOutboundAllowed("whatsapp/send-text");
    const companyId = String(req.body?.companyId ?? "");
    const recipientPhone = String(req.body?.recipientPhone ?? "");
    const text = String(req.body?.text ?? "");
    // sessionWindowOpen from the client is intentionally ignored — the provider
    // derives the Meta 24h window from channel_sessions.last_inbound_at.
    if (!recipientPhone) {
      res.status(400).json({ error: "recipientPhone required" });
      return;
    }
    if (!text.trim()) {
      res.status(400).json({ error: "text required" });
      return;
    }
    await assertRouteCommercialFeature(companyId, "whatsapp_channel");
    const client = getServiceClient();
    const provider = await createProvider(client, companyId);
    const result = await provider.sendFreeformText(companyId, recipientPhone, text);
    res.json(result);
  } catch (error) {
    next(error);
  }
});

router.post("/whatsapp/send-purpose", async (req, res, next) => {
  try {
    const { assertLocalExternalOutboundAllowed } = await import("../lib/local-outbound-guard.js");
    assertLocalExternalOutboundAllowed("whatsapp/send-purpose");
    const companyId = String(req.body?.companyId ?? "");
    const recipientPhone = String(req.body?.recipientPhone ?? "");
    const purpose = String(req.body?.purpose ?? "");
    const params =
      req.body?.params && typeof req.body.params === "object" && !Array.isArray(req.body.params)
        ? (req.body.params as Record<string, string>)
        : {};
    if (!recipientPhone) {
      res.status(400).json({ error: "recipientPhone required" });
      return;
    }
    if (!purpose.trim()) {
      res.status(400).json({ error: "purpose required" });
      return;
    }
    const { isWhatsAppMessagePurpose } = await import(
      "@login-app/lib/notifications/providers/whatsapp/templates/whatsapp-purpose-templates.js"
    );
    if (!isWhatsAppMessagePurpose(purpose)) {
      res.status(400).json({ error: "invalid_purpose", purpose });
      return;
    }
    if (purpose === "connection_test") {
      res.status(400).json({
        error: "connection_test_not_allowed",
        message: "connection_test cannot be sent via send-purpose; use the connection test endpoint.",
      });
      return;
    }
    await assertRouteCommercialFeature(companyId, "whatsapp_channel");
    await requireRequestAnyCompanyPermission(req, companyId, WHATSAPP_PURPOSE_SEND_PERMISSIONS);
    const client = getServiceClient();
    const provider = await createProvider(client, companyId);
    const result = await provider.sendPurposeTemplate(companyId, recipientPhone, purpose, params);
    res.json(result);
  } catch (error) {
    next(error);
  }
});

router.post("/whatsapp/process-queue", async (req, res, next) => {
  try {
    const { assertLocalExternalOutboundAllowed } = await import("../lib/local-outbound-guard.js");
    assertLocalExternalOutboundAllowed("whatsapp/process-queue");
    const companyId = String(req.body?.companyId ?? "");
    const client = getServiceClient();
    const provider = await createProvider(client, companyId);
    const result = await provider.processPending(companyId);
    res.json(result);
  } catch (error) {
    next(error);
  }
});

router.get("/whatsapp/templates/catalog", async (req, res, next) => {
  try {
    const companyId = String(req.query.companyId ?? req.body?.companyId ?? "").trim();
    if (!companyId) {
      res.status(400).json({ error: "companyId required" });
      return;
    }
    await assertRouteCommercialFeature(companyId, "whatsapp_channel");
    const { getWhatsAppPurposeCatalogForApi } = await import(
      "@login-app/lib/notifications/providers/whatsapp/services/whatsapp-company-templates.js"
    );
    res.json({ companyId, catalog: getWhatsAppPurposeCatalogForApi() });
  } catch (error) {
    next(error);
  }
});

router.get("/whatsapp/templates", async (req, res, next) => {
  try {
    const companyId = String(req.query.companyId ?? req.body?.companyId ?? "").trim();
    if (!companyId) {
      res.status(400).json({ error: "companyId required" });
      return;
    }
    await assertRouteCommercialFeature(companyId, "whatsapp_channel");
    await requireRequestCompanyPermission(req, companyId, WHATSAPP_SETTINGS_MANAGE_PERMISSION);

    const client = getServiceClient();
    const { WhatsAppSettingsRepository } = await import(
      "@login-app/lib/notifications/providers/whatsapp/services/whatsapp-settings-repository.js"
    );
    const { listCompanyWhatsAppTemplates, getWhatsAppPurposeCatalogForApi } = await import(
      "@login-app/lib/notifications/providers/whatsapp/services/whatsapp-company-templates.js"
    );
    const { computeWhatsAppTemplateSetupReadiness } = await import(
      "@login-app/lib/notifications/providers/whatsapp/services/whatsapp-template-readiness.js"
    );
    const { isWhatsAppTemplateSetupError } = await import(
      "@login-app/lib/notifications/providers/whatsapp/services/whatsapp-template-setup-error.js"
    );
    const settingsRepo = new WhatsAppSettingsRepository(client);
    const publicSettings = await settingsRepo.getPublic(companyId);

    let templates: Awaited<ReturnType<typeof listCompanyWhatsAppTemplates>> = [];
    let setupPending = false;
    try {
      templates = await listCompanyWhatsAppTemplates(client, companyId);
    } catch (error) {
      if (isWhatsAppTemplateSetupError(error)) {
        setupPending = true;
      } else {
        throw error;
      }
    }

    const lastSyncedAt = templates.reduce<string | null>((latest, row) => {
      if (!row.lastSyncedAt) return latest;
      if (!latest || row.lastSyncedAt > latest) return row.lastSyncedAt;
      return latest;
    }, null);
    const readiness = computeWhatsAppTemplateSetupReadiness(templates, { setupPending });

    res.json({
      companyId,
      setupPending,
      connection: {
        enabled: publicSettings.enabled,
        phoneNumberId: publicSettings.phoneNumberId,
        businessAccountId: publicSettings.businessAccountId,
        tokenStatus: publicSettings.tokenStatus,
        defaultLanguage: publicSettings.defaultLanguage,
      },
      lastSyncedAt,
      catalog: getWhatsAppPurposeCatalogForApi(),
      templates,
      readiness,
    });
  } catch (error) {
    next(error);
  }
});

/**
 * Template admin credentials: WABA + token only.
 * Intentionally does NOT require settings.enabled — outbound sending stays gated
 * in createWhatsAppProvider / send paths.
 */
async function loadTemplateAdminCredentialsForCompany(companyId: string) {
  const client = getServiceClient();
  const {
    loadWhatsAppTemplateAdminCredentials,
    WhatsAppTemplateAdminCredentialsError,
  } = await import("../services/whatsapp-template-admin-credentials.js");
  try {
    return await loadWhatsAppTemplateAdminCredentials(client, companyId);
  } catch (error) {
    if (error instanceof WhatsAppTemplateAdminCredentialsError) {
      throw new HttpError(error.statusCode, error.message, error.code);
    }
    throw error;
  }
}

router.post("/whatsapp/templates/sync", async (req, res, next) => {
  try {
    const companyId = String(req.body?.companyId ?? "").trim();
    if (!companyId) {
      res.status(400).json({ error: "companyId required" });
      return;
    }
    await assertRouteCommercialFeature(companyId, "whatsapp_channel");
    await requireRequestAnyCompanyPermission(req, companyId, [
      WHATSAPP_SETTINGS_MANAGE_PERMISSION,
      "restaurant.settings.manage",
    ]);

    const { client, credentials } = await loadTemplateAdminCredentialsForCompany(companyId);
    const { syncCompanyWhatsAppTemplatesFromMeta } = await import(
      "@login-app/lib/notifications/providers/whatsapp/services/whatsapp-company-templates.js"
    );
    const { WhatsAppTemplateMetaClientError } = await import(
      "@login-app/lib/notifications/providers/whatsapp/services/whatsapp-template-meta-client.js"
    );
    const { isWhatsAppTemplateSetupError } = await import(
      "@login-app/lib/notifications/providers/whatsapp/services/whatsapp-template-setup-error.js"
    );

    const canManageWhatsAppSettings = Boolean(req.supabaseIsSuperAdmin)
      || await isCompanyPermissionAuthorized(
        createUserScopedSupabaseClient(req),
        companyId,
        WHATSAPP_SETTINGS_MANAGE_PERMISSION,
      );
    let purposes: string[] | undefined;
    if (!canManageWhatsAppSettings) {
      const { restaurantNotificationLibraryPurposes } = await import(
        "@login-app/lib/notifications/whatsapp-template-library.js"
      );
      purposes = [...restaurantNotificationLibraryPurposes()];
    }

    try {
      // Graph calls are scoped to this company's WABA only.
      const result = await syncCompanyWhatsAppTemplatesFromMeta(client, {
        companyId,
        accessToken: credentials.accessToken,
        businessAccountId: credentials.businessAccountId,
        apiVersion: credentials.apiVersion,
        languageCode: resolveRequestedTemplateLanguage(req.body?.languageCode, credentials.defaultLanguage),
        purposes: purposes as
          | import("@login-app/lib/notifications/providers/whatsapp/templates/whatsapp-purpose-templates").WhatsAppMessagePurpose[]
          | undefined,
      });
      res.json(result);
    } catch (error) {
      if (isWhatsAppTemplateSetupError(error)) {
        throw new HttpError(error.statusCode, error.message, error.code);
      }
      if (error instanceof WhatsAppTemplateMetaClientError) {
        throw new HttpError(error.statusCode, error.message, error.code);
      }
      throw error;
    }
  } catch (error) {
    next(error);
  }
});

function resolveRequestedTemplateLanguage(raw: unknown, fallback: string): string {
  const value = String(raw ?? "").trim().toLowerCase();
  if (!value) return fallback;
  if (value === "en" || value === "en_us" || value === "en-us") return "en_US";
  if (value === "ar" || value.startsWith("ar_") || value.startsWith("ar-")) return "ar";
  if (value === "de" || value.startsWith("de_") || value.startsWith("de-")) return "de";
  throw new HttpError(400, "languageCode must be en, ar, or de", "language_invalid");
}

router.post("/whatsapp/templates/provision", async (req, res, next) => {
  try {
    const companyId = String(req.body?.companyId ?? "").trim();
    if (!companyId) {
      res.status(400).json({ error: "companyId required" });
      return;
    }
    await assertRouteCommercialFeature(companyId, "whatsapp_channel");
    await requireRequestAnyCompanyPermission(req, companyId, [
      WHATSAPP_SETTINGS_MANAGE_PERMISSION,
      "restaurant.settings.manage",
    ]);

    const { client, credentials } = await loadTemplateAdminCredentialsForCompany(companyId);
    const { provisionCompanyWhatsAppTemplates } = await import(
      "@login-app/lib/notifications/providers/whatsapp/services/whatsapp-template-provisioning.js"
    );
    const { WhatsAppTemplateMetaClientError } = await import(
      "@login-app/lib/notifications/providers/whatsapp/services/whatsapp-template-meta-client.js"
    );
    const { isWhatsAppTemplateSetupError } = await import(
      "@login-app/lib/notifications/providers/whatsapp/services/whatsapp-template-setup-error.js"
    );
    const { isWhatsAppMessagePurpose } = await import(
      "@login-app/lib/notifications/providers/whatsapp/templates/whatsapp-purpose-templates.js"
    );

    // Optional purposes[] scopes Meta create/reuse. Omit / empty → all transactional.
    // connection_test is never accepted for provisioning.
    let purposes: string[] | undefined;
    const rawPurposes = req.body?.purposes;
    if (rawPurposes !== undefined && rawPurposes !== null) {
      if (!Array.isArray(rawPurposes)) {
        res.status(400).json({ error: "purposes_invalid", message: "purposes must be an array of purpose keys" });
        return;
      }
      purposes = rawPurposes
        .map((p: unknown) => String(p ?? "").trim())
        .filter((p: string) => p && p !== "connection_test" && isWhatsAppMessagePurpose(p));
      if (purposes.length === 0) {
        res.status(400).json({
          error: "purposes_invalid",
          message: "No valid transactional WhatsApp template purposes were provided.",
        });
        return;
      }
    }

    const canManageWhatsAppSettings = Boolean(req.supabaseIsSuperAdmin)
      || await isCompanyPermissionAuthorized(
        createUserScopedSupabaseClient(req),
        companyId,
        WHATSAPP_SETTINGS_MANAGE_PERMISSION,
      );
    if (!canManageWhatsAppSettings) {
      const { restaurantNotificationLibraryPurposes } = await import(
        "@login-app/lib/notifications/whatsapp-template-library.js"
      );
      const allowed = new Set<string>(restaurantNotificationLibraryPurposes());
      if (!purposes || purposes.some((purpose) => !allowed.has(purpose))) {
        throw new HttpError(
          403,
          "Restaurant template provisioning is limited to restaurant notification purposes.",
          "forbidden",
        );
      }
    }

    try {
      // Graph calls are scoped to this company's WABA only.
      const result = await provisionCompanyWhatsAppTemplates(client, {
        companyId,
        accessToken: credentials.accessToken,
        businessAccountId: credentials.businessAccountId,
        apiVersion: credentials.apiVersion,
        languageCode: resolveRequestedTemplateLanguage(req.body?.languageCode, credentials.defaultLanguage),
        purposes: purposes as
          | import("@login-app/lib/notifications/providers/whatsapp/templates/whatsapp-purpose-templates").WhatsAppMessagePurpose[]
          | undefined,
      });
      res.json(result);
    } catch (error) {
      if (isWhatsAppTemplateSetupError(error)) {
        throw new HttpError(error.statusCode, error.message, error.code);
      }
      if (error instanceof WhatsAppTemplateMetaClientError) {
        throw new HttpError(error.statusCode, error.message, error.code);
      }
      throw error;
    }
  } catch (error) {
    next(error);
  }
});

router.post("/whatsapp/channel-outbound-health", async (req, res, next) => {
  try {
    const companyId = String(req.body?.companyId ?? "");
    const companyChannelId = String(req.body?.companyChannelId ?? "");
    if (!companyChannelId) {
      res.status(400).json({ error: "companyChannelId required" });
      return;
    }

    const client = getServiceClient();
    const credentialsLoader = createSupabaseWhatsAppCredentialsLoader(client);

    const { data: channel, error: channelError } = await client
      .from("company_channels")
      .select("id, company_id, configuration")
      .eq("id", companyChannelId)
      .eq("company_id", companyId)
      .maybeSingle();

    if (channelError) throw channelError;
    if (!channel) {
      res.status(404).json({ error: "channel_not_found" });
      return;
    }

    const channelReferences = parseWhatsAppChannelReferences(channel.configuration ?? {});
    const runtimeConfig = await resolveWhatsAppRuntimeConfiguration(
      companyId,
      channelReferences,
      credentialsLoader,
    );

    const report = await performWhatsAppOutboundHealthCheck({
      companyId,
      runtimeConfig,
    });

    res.json(report);
  } catch (error) {
    next(error);
  }
});

router.post("/whatsapp/test-connection", async (req, res, next) => {
  try {
    const companyId = String(req.body?.companyId ?? "");
    if (!companyId) {
      res.status(400).json({ error: "companyId required" });
      return;
    }

    const client = getServiceClient();
    const credentialsLoader = createSupabaseWhatsAppCredentialsLoader(client);
    const lifecycle = createSupabaseWhatsAppCredentialLifecycle(client);
    const credentials = await credentialsLoader.loadByCompanyId(companyId);

    if (!credentials) {
      res.status(400).json({
        ok: false,
        error: "WhatsApp credentials are not configured.",
        tokenStatus: "missing",
      });
      return;
    }

    const tokenFp = fingerprintWhatsAppAccessToken(credentials.accessToken);
    console.info("[whatsapp.test-connection]", {
      at: new Date().toISOString(),
      companyId,
      phoneNumberId: credentials.phoneNumberId || null,
      businessAccountId: credentials.businessAccountId || null,
      tokenSource: "company_whatsapp_settings.get_company_whatsapp_settings_decrypted",
      tokenFrom: "database",
      ...tokenFp,
    });

    const metaAppId =
      String(readMetaEmbeddedSignupEnvConfig()?.appId ?? "").trim() ||
      String(process.env.META_EMBEDDED_SIGNUP_APP_ID ?? "").trim() ||
      null;
    const metaAppSecret =
      String(credentials.appSecret ?? "").trim() ||
      String(readMetaEmbeddedSignupEnvConfig()?.appSecret ?? "").trim() ||
      String(process.env.META_EMBEDDED_SIGNUP_APP_SECRET ?? "").trim() ||
      null;
    const report = await performWhatsAppConnectionTest({
      runtimeConfig: {
        phoneNumberId: credentials.phoneNumberId,
        accessToken: credentials.accessToken,
        verifyToken: credentials.verifyToken,
        appSecret: credentials.appSecret,
        apiVersion: credentials.apiVersion,
        businessAccountId: credentials.businessAccountId,
      },
      // Prefer company app secret; fall back to Embedded Signup app secret so
      // debug_token can inspect scopes even when company app_secret is empty.
      appSecret: metaAppSecret,
      appId: metaAppId,
    });

    console.info("[whatsapp.test-connection.result]", {
      at: new Date().toISOString(),
      companyId,
      phoneNumberId: credentials.phoneNumberId || null,
      ok: report.ok,
      tokenStatus: report.tokenStatus,
      metaErrorCode: report.metaErrorCode ?? null,
      metaErrorSubcode: report.metaErrorSubcode ?? null,
      tokenFingerprint: tokenFp.sha256_12,
      tokenLength: tokenFp.length,
    });

    await persistConnectionTestResult({
      companyId,
      lifecycle,
      report,
    });

    res.json({
      ...report,
      diagnostics: {
        tokenSource: "company_whatsapp_settings.get_company_whatsapp_settings_decrypted",
        tokenFrom: "database",
        tokenFingerprint: tokenFp,
        phoneNumberId: credentials.phoneNumberId || null,
        checkedAt: new Date().toISOString(),
      },
    });
  } catch (error) {
    next(error);
  }
});

/**
 * Soft-disconnect WhatsApp for a company inside ValueOR only.
 * Never calls Meta Graph DELETE / deregister / unsubscribe.
 */
router.post("/whatsapp/disconnect", async (req, res, next) => {
  try {
    const companyId = String(req.body?.companyId ?? "").trim();
    if (!companyId) {
      throw new HttpError(400, "companyId required", "bad_request");
    }
    await assertRouteCommercialFeature(companyId, "whatsapp_channel");
    // Service-role RPC bypasses SQL JWT checks — enforce manage permission here.
    await requireRequestCompanyPermission(req, companyId, WHATSAPP_SETTINGS_MANAGE_PERMISSION);

    const client = getServiceClient();
    const result = await disconnectCompanyWhatsAppConnection(
      {
        companyId,
        confirmPhoneNumberId:
          req.body?.confirmPhoneNumberId == null
            ? null
            : String(req.body.confirmPhoneNumberId),
        confirmText: String(req.body?.confirmText ?? ""),
        actorUserId: req.supabaseUser?.id ?? null,
      },
      client,
    );
    // Clear Meta from the routing selector when it was active — do not leave
    // outbound resolving to Meta after credentials are wiped.
    try {
      const {
        getActiveWhatsAppProvider,
        setActiveWhatsAppProvider,
      } = await import("../services/evolution-whatsapp/evolution-whatsapp-service.js");
      const active = await getActiveWhatsAppProvider(client, companyId);
      if (active === "meta_cloud") {
        await setActiveWhatsAppProvider(client, companyId, "none");
      }
    } catch (clearActiveError) {
      console.warn("[whatsapp.lifecycle.disconnect] clear active_provider failed", {
        companyId,
        error:
          clearActiveError instanceof Error ? clearActiveError.message : String(clearActiveError),
      });
    }
    console.info("[whatsapp.lifecycle.disconnect]", {
      companyId: result.companyId ?? companyId,
      phoneNumberId: result.phoneNumberId,
      eventId: result.eventId,
      actorUserId: req.supabaseUser?.id ?? null,
      metaGraph: "none",
    });
    res.json(result);
  } catch (error) {
    try {
      mapLifecycleError(error);
    } catch (mapped) {
      next(mapped);
    }
  }
});

/**
 * Transfer WhatsApp binding between companies inside ValueOR.
 * Moves encrypted credentials server-side; never returns tokens to the client.
 */
router.post("/whatsapp/transfer", async (req, res, next) => {
  try {
    const fromCompanyId = String(req.body?.companyId ?? req.body?.fromCompanyId ?? "").trim();
    const toCompanyId = String(req.body?.toCompanyId ?? "").trim();
    if (!fromCompanyId || !toCompanyId) {
      throw new HttpError(400, "companyId (source) and toCompanyId required", "bad_request");
    }
    // Transfer is Super Admin only at the API boundary (service_role RPC bypasses JWT checks).
    if (!req.supabaseIsSuperAdmin) {
      throw new HttpError(403, "Only a super admin can transfer WhatsApp between companies.", "forbidden");
    }
    await assertRouteCommercialFeature(fromCompanyId, "whatsapp_channel");
    await assertRouteCommercialFeature(toCompanyId, "whatsapp_channel");

    const client = getServiceClient();
    const result = await transferCompanyWhatsAppConnection(
      {
        fromCompanyId,
        toCompanyId,
        confirmPhoneNumberId: String(req.body?.confirmPhoneNumberId ?? ""),
        confirmText: String(req.body?.confirmText ?? ""),
        actorUserId: req.supabaseUser?.id ?? null,
      },
      client,
    );
    console.info("[whatsapp.lifecycle.transfer]", {
      fromCompanyId: result.fromCompanyId,
      toCompanyId: result.toCompanyId,
      phoneNumberId: result.phoneNumberId,
      eventId: result.eventId,
      actorUserId: req.supabaseUser?.id ?? null,
      metaGraph: "none",
    });
    res.json(result);
  } catch (error) {
    try {
      mapLifecycleError(error);
    } catch (mapped) {
      next(mapped);
    }
  }
});

router.post("/whatsapp/lifecycle-events", async (req, res, next) => {
  try {
    const companyId = String(req.body?.companyId ?? "").trim();
    if (!companyId) {
      throw new HttpError(400, "companyId required", "bad_request");
    }
    await requireRequestCompanyPermission(req, companyId, WHATSAPP_SETTINGS_MANAGE_PERMISSION);
    const limit = Math.min(100, Math.max(1, Number(req.body?.limit ?? 20) || 20));
    const client = getServiceClient();
    const { data, error } = await client.rpc("list_whatsapp_connection_lifecycle_events", {
      p_company_id: companyId,
      p_limit: limit,
    });
    if (error) {
      throw new HttpError(500, error.message, "rpc_failed");
    }
    res.json({
      events: Array.isArray(data) ? data : [],
    });
  } catch (error) {
    next(error);
  }
});

/**
 * Fetch WhatsApp Business Profile from Meta for the authenticated company tenant.
 * Phone Number ID is resolved from company credentials — never trusted from the client.
 */
router.post("/whatsapp/business-profile/get", async (req, res, next) => {
  try {
    const companyId = String(req.body?.companyId ?? "").trim();
    if (!companyId) throw new HttpError(400, "companyId required", "bad_request");
    await assertWhatsAppBusinessProfileAccess(req, companyId);
    const client = getServiceClient();
    const profile = await getWhatsAppBusinessProfile(
      companyId,
      createWhatsAppBusinessProfileDeps(client),
    );
    res.json({ profile });
  } catch (error) {
    try {
      mapBusinessProfileError(error);
    } catch (mapped) {
      next(mapped);
    }
  }
});

router.post("/whatsapp/business-profile/status", async (req, res, next) => {
  try {
    const companyId = String(req.body?.companyId ?? "").trim();
    if (!companyId) throw new HttpError(400, "companyId required", "bad_request");
    await assertWhatsAppBusinessProfileAccess(req, companyId);
    const client = getServiceClient();
    const status = await getWhatsAppPhoneVerificationStatus(
      companyId,
      createWhatsAppBusinessProfileDeps(client),
    );
    res.json({ status });
  } catch (error) {
    try {
      mapBusinessProfileError(error);
    } catch (mapped) {
      next(mapped);
    }
  }
});

/**
 * Tokenless Graph diagnostics (phone / WABA / templates / profile).
 * Returns status/meta codes + Meta admin checklist only — never tokens or Graph bodies.
 * Distinguishes #10 (asset/app permission) from #190 (bad token) without disconnecting WhatsApp.
 */
router.post("/whatsapp/business-profile/diagnose", async (req, res, next) => {
  try {
    const companyId = String(req.body?.companyId ?? "").trim();
    if (!companyId) throw new HttpError(400, "companyId required", "bad_request");
    await assertWhatsAppBusinessProfileAccess(req, companyId);
    const client = getServiceClient();
    const diagnostic = await diagnoseWhatsAppBusinessProfileAccess(
      companyId,
      createWhatsAppBusinessProfileDeps(client),
    );
    res.json({ diagnostic });
  } catch (error) {
    try {
      mapBusinessProfileError(error);
    } catch (mapped) {
      next(mapped);
    }
  }
});

router.post("/whatsapp/business-profile/sync", async (req, res, next) => {
  try {
    const companyId = String(req.body?.companyId ?? "").trim();
    if (!companyId) throw new HttpError(400, "companyId required", "bad_request");
    await assertWhatsAppBusinessProfileAccess(req, companyId);
    const client = getServiceClient();
    const profile = await syncWhatsAppBusinessProfile(
      companyId,
      createWhatsAppBusinessProfileDeps(client),
    );
    res.json({ profile });
  } catch (error) {
    try {
      mapBusinessProfileError(error);
    } catch (mapped) {
      next(mapped);
    }
  }
});

router.post("/whatsapp/business-profile/update", async (req, res, next) => {
  try {
    const companyId = String(req.body?.companyId ?? "").trim();
    if (!companyId) throw new HttpError(400, "companyId required", "bad_request");
    await assertWhatsAppBusinessProfileAccess(req, companyId);
    // Reject client-supplied phoneNumberId for mutations — tenant credentials win.
    if (req.body?.phoneNumberId != null && String(req.body.phoneNumberId).trim()) {
      throw new HttpError(
        400,
        "phoneNumberId cannot be supplied by the client for business profile updates.",
        "BP_PHONE_NUMBER_ID_FORBIDDEN",
      );
    }
    const client = getServiceClient();
    const profile = await updateWhatsAppBusinessProfile(
      companyId,
      {
        about: req.body?.about,
        address: req.body?.address,
        description: req.body?.description,
        email: req.body?.email,
        websites: req.body?.websites,
        vertical: req.body?.vertical,
      },
      createWhatsAppBusinessProfileDeps(client),
    );
    res.json({ profile });
  } catch (error) {
    try {
      mapBusinessProfileError(error);
    } catch (mapped) {
      next(mapped);
    }
  }
});

router.post("/whatsapp/business-profile/picture", async (req, res, next) => {
  try {
    const companyId = String(req.body?.companyId ?? "").trim();
    if (!companyId) throw new HttpError(400, "companyId required", "bad_request");
    await assertWhatsAppBusinessProfileAccess(req, companyId);
    if (req.body?.phoneNumberId != null && String(req.body.phoneNumberId).trim()) {
      throw new HttpError(
        400,
        "phoneNumberId cannot be supplied by the client for business profile picture updates.",
        "BP_PHONE_NUMBER_ID_FORBIDDEN",
      );
    }

    const mimeType = String(req.body?.mimeType ?? "").trim();
    const imageBase64 = String(req.body?.imageBase64 ?? "").trim();
    if (!imageBase64) {
      throw new HttpError(400, "imageBase64 is required", "BP_IMAGE_INVALID");
    }
    // Strip optional data-URL prefix.
    const raw = imageBase64.replace(/^data:[^;]+;base64,/, "");
    let bytes: Buffer;
    try {
      bytes = Buffer.from(raw, "base64");
    } catch {
      throw new HttpError(400, "imageBase64 is invalid", "BP_IMAGE_INVALID");
    }
    if (!bytes.length) {
      throw new HttpError(400, "imageBase64 is empty", "BP_IMAGE_INVALID");
    }

    const client = getServiceClient();
    const profile = await updateWhatsAppBusinessProfilePicture(
      companyId,
      {
        mimeType,
        bytes,
        fileName: req.body?.fileName == null ? undefined : String(req.body.fileName),
      },
      createWhatsAppBusinessProfileDeps(client),
    );
    // Never return the Meta handle to the browser — only refreshed profile fields.
    res.json({
      profile: {
        about: profile.about,
        address: profile.address,
        description: profile.description,
        email: profile.email,
        websites: profile.websites,
        vertical: profile.vertical,
        profilePictureUrl: profile.profilePictureUrl,
        phoneNumberId: profile.phoneNumberId,
        displayPhoneNumber: profile.displayPhoneNumber,
        verifiedName: profile.verifiedName,
        isOfficialBusinessAccount: profile.isOfficialBusinessAccount,
        isPinEnabled: profile.isPinEnabled,
        nameStatus: profile.nameStatus,
        syncedAt: profile.syncedAt,
      },
    });
  } catch (error) {
    try {
      mapBusinessProfileError(error);
    } catch (mapped) {
      next(mapped);
    }
  }
});

const WHATSAPP_WORKFLOW_KEYS = new Set<WhatsAppWorkflowKey>([
  "appointment_reminder",
  "notification",
  "conversation_outbound",
]);

router.get("/whatsapp/connections", async (req, res, next) => {
  try {
    const companyId = String(req.query.companyId ?? req.body?.companyId ?? "");
    if (!companyId) {
      res.status(400).json({ error: "companyId required" });
      return;
    }
    await assertWhatsAppBusinessProfileAccess(req, companyId);
    const client = getServiceClient();
    const connections = await listCompanyWhatsAppConnections(client, companyId);
    const workflowRoutes = await listCompanyWhatsAppWorkflowRoutes(client, companyId);
    res.json({
      connections,
      workflowRoutes,
      defaultConnectionId: connections.find((row) => row.isDefault)?.id ?? null,
    });
  } catch (error) {
    next(error);
  }
});

router.post("/whatsapp/connections/default", async (req, res, next) => {
  try {
    const companyId = String(req.body?.companyId ?? "");
    const connectionId = String(req.body?.connectionId ?? "");
    if (!companyId || !connectionId) {
      res.status(400).json({ error: "companyId and connectionId required" });
      return;
    }
    await assertWhatsAppBusinessProfileAccess(req, companyId);
    const connection = await setDefaultWhatsAppConnection(getServiceClient(), companyId, connectionId);
    res.json({ connection });
  } catch (error) {
    next(error);
  }
});

router.post("/whatsapp/connections/workflow", async (req, res, next) => {
  try {
    const companyId = String(req.body?.companyId ?? "");
    const connectionId = String(req.body?.connectionId ?? "");
    const workflowKey = String(req.body?.workflowKey ?? "") as WhatsAppWorkflowKey;
    if (!companyId || !connectionId || !WHATSAPP_WORKFLOW_KEYS.has(workflowKey)) {
      res.status(400).json({ error: "companyId, workflowKey, and connectionId required" });
      return;
    }
    await assertWhatsAppBusinessProfileAccess(req, companyId);
    await setWhatsAppWorkflowRoute(getServiceClient(), companyId, workflowKey, connectionId);
    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
});

router.post("/whatsapp/connections/test", async (req, res, next) => {
  try {
    const companyId = String(req.body?.companyId ?? "");
    const connectionId = String(req.body?.connectionId ?? "");
    if (!companyId || !connectionId) {
      res.status(400).json({ error: "companyId and connectionId required" });
      return;
    }
    await assertWhatsAppBusinessProfileAccess(req, companyId);
    const client = getServiceClient();
    const connections = await listCompanyWhatsAppConnections(client, companyId, { sync: true });
    const connection = connections.find((row) => row.id === connectionId);
    if (!connection) {
      res.status(404).json({ ok: false, error: "connection_not_found" });
      return;
    }
    if (connection.providerType === "evolution") {
      const { loadEvolutionSettings } = await import("../services/evolution-whatsapp/evolution-whatsapp-service.js");
      const settings = await loadEvolutionSettings(client, companyId);
      const paired = settings.connectionState === "open";
      await markWhatsAppConnectionVerified(client, companyId, connectionId, {
        ok: paired,
        error: paired ? null : "evolution_not_paired",
        phoneNumber: settings.phoneNumber,
      });
      res.json({
        ok: paired,
        sentCustomerMessage: false,
        paired,
        connectionState: settings.connectionState,
        displayPhoneNumber: settings.phoneNumber,
      });
      return;
    }
    const credentialsLoader = createSupabaseWhatsAppCredentialsLoader(client);
    const credentials = await credentialsLoader.loadByCompanyId(companyId);
    if (!credentials) {
      await markWhatsAppConnectionVerified(client, companyId, connectionId, {
        ok: false,
        error: "credentials_missing",
      });
      res.json({ ok: false, sentCustomerMessage: false });
      return;
    }
    const report = await performWhatsAppConnectionTest({
      runtimeConfig: {
        phoneNumberId: credentials.phoneNumberId,
        accessToken: credentials.accessToken,
        verifyToken: credentials.verifyToken,
        appSecret: credentials.appSecret,
        apiVersion: credentials.apiVersion,
        businessAccountId: credentials.businessAccountId,
      },
    });
    await markWhatsAppConnectionVerified(client, companyId, connectionId, {
      ok: report.ok,
      error: report.ok ? null : report.error ?? "connection_test_failed",
      phoneNumber: report.phoneNumber.displayPhoneNumber ?? connection.phoneNumber,
    });
    res.json({
      ok: report.ok,
      sentCustomerMessage: false,
      displayPhoneNumber: report.phoneNumber.displayPhoneNumber ?? connection.phoneNumber,
    });
  } catch (error) {
    next(error);
  }
});

export default router;
