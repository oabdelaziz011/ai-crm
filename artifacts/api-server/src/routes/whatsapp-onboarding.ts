import { Router, type IRouter } from "express";
import { createServiceDataClient } from "../platform/service-data-client.js";
import { requireCompanyScope, requireSupabaseAuth } from "../middleware/supabase-auth.js";
import { confineToPathPrefixes } from "../middleware/confine-router-paths.js";
import { HttpError } from "../middleware/error-handler.js";
import { assertRouteCommercialFeature } from "../lib/route-commercial-auth.js";
import { requireRequestAnyCompanyPermission, requireRequestCompanyPermission } from "../lib/request-company-permission.js";
import { evaluateAppointmentReminderReadiness } from "../services/whatsapp-templates/appointment-reminder-readiness.js";
import {
  listCompanyOnboardingTemplates,
  provisionCompanyOnboardingTemplates,
  provisionCompanyTransactionalTemplates,
  saveCompanyTemplateOverride,
  syncCompanyOnboardingTemplatesFromMeta,
} from "../services/whatsapp-templates/whatsapp-onboarding-templates.js";
import { WHATSAPP_MASTER_TEMPLATES } from "../services/whatsapp-templates/whatsapp-master-template-library.js";
import { assertMasterLibraryValid } from "../services/whatsapp-templates/whatsapp-template-content.js";

const router: IRouter = Router();

router.use(confineToPathPrefixes("/whatsapp"));
router.use(requireSupabaseAuth);
router.use((req, _res, next) => {
  if (req.method === "GET") {
    const queryCompanyId = String(req.query.companyId ?? "").trim();
    if (queryCompanyId) {
      const body =
        req.body && typeof req.body === "object" && !Array.isArray(req.body)
          ? (req.body as Record<string, unknown>)
          : {};
      req.body = { ...body, companyId: queryCompanyId };
    }
  }
  next();
});
router.use(requireCompanyScope("companyId"));

function readCompanyId(req: { query?: Record<string, unknown>; body?: Record<string, unknown> }): string {
  return String(req.body?.companyId ?? req.query?.companyId ?? "").trim();
}

router.get("/whatsapp/onboarding", async (req, res, next) => {
  try {
    const companyId = readCompanyId(req);
    if (!companyId) throw new HttpError(400, "companyId required", "bad_request");
    await assertRouteCommercialFeature(companyId, "whatsapp_channel");
    await requireRequestAnyCompanyPermission(req, companyId, ["settings.view", "settings.edit", "scheduling.view"]);
    const client = createServiceDataClient();
    let provisionError: string | null = null;
    try {
      // Continue automatic provisioning when this company already has WhatsApp authorization.
      const provisioned = await provisionCompanyOnboardingTemplates(client, companyId, { submitMissing: true });
      provisionError = provisioned.error;
      await provisionCompanyTransactionalTemplates(client, companyId);
      const { reconcileRestaurantNotificationTemplates } = await import(
        "../services/restaurant-notifications/restaurant-notification-template-reconcile.js"
      );
      await reconcileRestaurantNotificationTemplates(client, companyId).catch(() => undefined);
    } catch (error) {
      provisionError = error instanceof Error ? error.message : "Template provisioning failed.";
      try {
        await syncCompanyOnboardingTemplatesFromMeta(client, companyId);
      } catch (syncError) {
        provisionError = syncError instanceof Error ? syncError.message : provisionError;
      }
    }
    const readiness = await evaluateAppointmentReminderReadiness(client, companyId);
    const templates = await listCompanyOnboardingTemplates(client, companyId);
    res.json({
      companyId,
      readiness,
      templates,
      masterTemplates: WHATSAPP_MASTER_TEMPLATES,
      provisionError,
    });
  } catch (error) {
    next(error);
  }
});

router.get("/whatsapp/onboarding/catalog", async (req, res, next) => {
  try {
    const companyId = readCompanyId(req);
    if (!companyId) throw new HttpError(400, "companyId required", "bad_request");
    await assertRouteCommercialFeature(companyId, "whatsapp_channel");
    await requireRequestAnyCompanyPermission(req, companyId, ["settings.view", "settings.edit", "scheduling.view"]);
    const client = createServiceDataClient();
    const templates = await listCompanyOnboardingTemplates(client, companyId);
    const readiness = await evaluateAppointmentReminderReadiness(client, companyId);
    res.json({
      companyId,
      readiness,
      templates,
      masterTemplates: WHATSAPP_MASTER_TEMPLATES,
    });
  } catch (error) {
    next(error);
  }
});

router.post("/whatsapp/onboarding/sync", async (req, res, next) => {
  try {
    const companyId = readCompanyId(req);
    if (!companyId) throw new HttpError(400, "companyId required", "bad_request");
    await assertRouteCommercialFeature(companyId, "whatsapp_channel");
    await requireRequestCompanyPermission(req, companyId, "settings.edit");
    const client = createServiceDataClient();
    const result = await provisionCompanyOnboardingTemplates(client, companyId, {
      submitMissing: true,
      allowResubmitDeleted: true,
    });
    if (result.error && result.provider === "none") {
      throw new HttpError(400, result.error, "whatsapp_credentials_invalid");
    }
    await provisionCompanyTransactionalTemplates(client, companyId).catch(() => undefined);
    const { reconcileRestaurantNotificationTemplates } = await import(
      "../services/restaurant-notifications/restaurant-notification-template-reconcile.js"
    );
    await reconcileRestaurantNotificationTemplates(client, companyId).catch(() => undefined);
    const readiness = await evaluateAppointmentReminderReadiness(client, companyId);
    res.json({ result, readiness });
  } catch (error) {
    next(error);
  }
});

router.post("/whatsapp/onboarding/prepare", async (req, res, next) => {
  try {
    const companyId = readCompanyId(req);
    if (!companyId) throw new HttpError(400, "companyId required", "bad_request");
    await assertRouteCommercialFeature(companyId, "whatsapp_channel");
    await requireRequestCompanyPermission(req, companyId, "settings.edit");
    const client = createServiceDataClient();
    // Existing approved templates on this WABA are reused. Missing templates are submitted only for this company.
    const result = await provisionCompanyOnboardingTemplates(client, companyId, {
      submitMissing: true,
      allowResubmitDeleted: true,
    });
    if (result.error && result.provider === "none") {
      throw new HttpError(400, result.error, "whatsapp_credentials_invalid");
    }
    await provisionCompanyTransactionalTemplates(client, companyId).catch(() => undefined);
    const { reconcileRestaurantNotificationTemplates } = await import(
      "../services/restaurant-notifications/restaurant-notification-template-reconcile.js"
    );
    await reconcileRestaurantNotificationTemplates(client, companyId).catch(() => undefined);
    const readiness = await evaluateAppointmentReminderReadiness(client, companyId);
    res.json({ result, readiness });
  } catch (error) {
    next(error);
  }
});

router.post("/whatsapp/onboarding/content", async (req, res, next) => {
  try {
    const companyId = readCompanyId(req);
    if (!companyId) throw new HttpError(400, "companyId required", "bad_request");
    await assertRouteCommercialFeature(companyId, "whatsapp_channel");
    await requireRequestCompanyPermission(req, companyId, "settings.edit");
    const client = createServiceDataClient();
    await saveCompanyTemplateOverride(client, {
      companyId,
      purposeKey: String(req.body?.purposeKey ?? ""),
      languageCode: String(req.body?.languageCode ?? ""),
      localBody: String(req.body?.localBody ?? ""),
      userId: req.supabaseUser?.id ?? null,
    });
    res.json({ ok: true });
  } catch (error) {
    const err = error as Error & { statusCode?: number };
    if (err.statusCode) {
      next(new HttpError(err.statusCode, err.message, "bad_request"));
      return;
    }
    next(error);
  }
});

router.get("/whatsapp/master-templates", async (req, res, next) => {
  try {
    const companyId = readCompanyId(req);
    if (!companyId) throw new HttpError(400, "companyId required", "bad_request");
    await requireRequestAnyCompanyPermission(req, companyId, ["settings.view", "settings.edit"]);
    const client = createServiceDataClient();
    const { data, error } = await client
      .from("whatsapp_master_templates")
      .select("purpose_key, language_code, meta_template_name, category, meta_body, local_body, variable_keys, version, status")
      .order("purpose_key", { ascending: true })
      .order("version", { ascending: false });
    if (error) throw new HttpError(500, error.message, "master_templates_failed");
    res.json({
      templates: data ?? [],
      libraryErrors: assertMasterLibraryValid(WHATSAPP_MASTER_TEMPLATES),
      canManage: req.supabaseIsSuperAdmin === true,
    });
  } catch (error) {
    next(error);
  }
});

router.post("/whatsapp/master-templates", async (req, res, next) => {
  try {
    if (!req.supabaseIsSuperAdmin) {
      throw new HttpError(403, "Only a ValueOR administrator can version master templates.", "forbidden");
    }
    const companyId = readCompanyId(req);
    if (!companyId) throw new HttpError(400, "companyId required", "bad_request");
    const purposeKey = String(req.body?.purposeKey ?? "").trim();
    const languageCode = String(req.body?.languageCode ?? "").trim();
    const current = WHATSAPP_MASTER_TEMPLATES.find(
      (row) => row.purposeKey === purposeKey && row.languageCode === languageCode,
    );
    if (!current) throw new HttpError(400, "Unknown master template.", "bad_request");
    const metaBody = String(req.body?.metaBody ?? current.metaBody);
    const localBody = String(req.body?.localBody ?? current.localBody);
    const client = createServiceDataClient();
    const { data: latest } = await client
      .from("whatsapp_master_templates")
      .select("version")
      .eq("purpose_key", purposeKey)
      .eq("language_code", languageCode)
      .order("version", { ascending: false })
      .limit(1)
      .maybeSingle();
    const nextVersion = Number(latest?.version ?? current.version) + 1;
    await client
      .from("whatsapp_master_templates")
      .update({ status: "retired", updated_at: new Date().toISOString() })
      .eq("purpose_key", purposeKey)
      .eq("language_code", languageCode)
      .eq("status", "active");
    const { error } = await client.from("whatsapp_master_templates").insert({
      purpose_key: purposeKey,
      language_code: languageCode,
      meta_template_name: current.metaTemplateName,
      category: current.category,
      meta_body: metaBody,
      local_body: localBody,
      variable_keys: current.variableKeys,
      version: nextVersion,
      status: "active",
    });
    if (error) throw new HttpError(500, error.message, "master_template_version_failed");
    res.json({ ok: true, version: nextVersion });
  } catch (error) {
    next(error);
  }
});

export default router;
