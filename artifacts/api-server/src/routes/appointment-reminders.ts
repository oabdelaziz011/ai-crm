import { Router, type IRouter } from "express";
import { createServiceDataClient } from "../platform/service-data-client.js";
import { requireCompanyScope, requireSupabaseAuth } from "../middleware/supabase-auth.js";
import { confineToPathPrefixes } from "../middleware/confine-router-paths.js";
import { HttpError } from "../middleware/error-handler.js";
import { requireRequestAnyCompanyPermission } from "../lib/request-company-permission.js";
import {
  getAppointmentReminderSettings,
  saveAppointmentReminderSettings,
} from "../services/appointment-reminder-settings.js";
import { buildAppointmentTimezoneDetection } from "../services/appointment-reminder-timezone.js";
import {
  assertAppointmentRemindersCanEnable,
  evaluateAppointmentReminderReadiness,
} from "../services/whatsapp-templates/appointment-reminder-readiness.js";
import {
  getAppointmentReminderTestSendStatus,
  sendAppointmentReminderControlledTest,
} from "../services/appointment-reminder-test-send.js";
import { assertLocalExternalOutboundAllowed } from "../lib/local-outbound-guard.js";
import {
  DEFAULT_APPOINTMENT_REMINDER_SETTINGS,
  describeTimeZone,
  listSupportedTimeZones,
  normalizeAppointmentReminderLanguage,
  normalizeIanaTimeZone,
  type AppointmentReminderSettings,
} from "@workspace/scheduling-engine";

const router: IRouter = Router();

router.use(confineToPathPrefixes("/scheduling/appointment-reminders"));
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

router.get("/scheduling/appointment-reminders/settings", async (req, res, next) => {
  try {
    const companyId = readCompanyId(req);
    if (!companyId) throw new HttpError(400, "companyId required", "bad_request");
    await requireRequestAnyCompanyPermission(req, companyId, ["scheduling.view", "settings.view"]);
    const client = createServiceDataClient();
    const settings = await getAppointmentReminderSettings(client, companyId);
    const readiness = await evaluateAppointmentReminderReadiness(client, companyId);
    let testAuth: Record<string, unknown> | null = null;
    {
      const withSendMeta = await client
        .from("appointment_reminder_settings")
        .select("test_recipient, test_authorized_at, test_last_message_id, test_last_status, test_last_sent_at, test_last_language, test_last_error")
        .eq("company_id", companyId)
        .maybeSingle();
      if (withSendMeta.error && /test_last_|schema cache|column/i.test(withSendMeta.error.message)) {
        const legacy = await client
          .from("appointment_reminder_settings")
          .select("test_recipient, test_authorized_at")
          .eq("company_id", companyId)
          .maybeSingle();
        testAuth = (legacy.data as Record<string, unknown> | null) ?? null;
      } else if (withSendMeta.error) {
        throw new HttpError(500, withSendMeta.error.message, "test_auth_lookup_failed");
      } else {
        testAuth = (withSendMeta.data as Record<string, unknown> | null) ?? null;
      }
    }
    const recipient = typeof testAuth?.test_recipient === "string" ? String(testAuth.test_recipient).trim() : "";
    const testSend = await getAppointmentReminderTestSendStatus(client, companyId);
    res.json({
      settings,
      timezone: describeTimeZone(settings.timezone),
      readiness,
      testAuthorization: {
        authorized: Boolean(testAuth?.test_authorized_at) && recipient.length > 0,
        recipient: recipient || null,
        recipientValid: /^\+[1-9]\d{7,14}$/.test(recipient),
        sent: Boolean(testAuth?.test_last_message_id),
      },
      testSend,
    });
    // testSend already falls back safely when migration 515 columns are absent.
  } catch (error) {
    next(error);
  }
});

router.get("/scheduling/appointment-reminders/timezones", async (req, res, next) => {
  try {
    const companyId = readCompanyId(req);
    if (!companyId) throw new HttpError(400, "companyId required", "bad_request");
    await requireRequestAnyCompanyPermission(req, companyId, ["scheduling.view", "settings.view"]);
    const zones = listSupportedTimeZones();
    res.json({
      zones,
      count: zones.length,
    });
  } catch (error) {
    next(error);
  }
});

router.get("/scheduling/appointment-reminders/timezone-detection", async (req, res, next) => {
  try {
    const companyId = readCompanyId(req);
    if (!companyId) throw new HttpError(400, "companyId required", "bad_request");
    await requireRequestAnyCompanyPermission(req, companyId, ["scheduling.view", "settings.view"]);
    const browserTimezone = normalizeIanaTimeZone(req.query.browserTimezone);
    const detection = await buildAppointmentTimezoneDetection(
      createServiceDataClient(),
      companyId,
      browserTimezone,
    );
    const settings = await getAppointmentReminderSettings(createServiceDataClient(), companyId);
    res.json({
      detection,
      saved: {
        timezone: settings.timezone,
        timezoneMode: settings.timezoneMode,
        timezoneDetectionSource: settings.timezoneDetectionSource,
        timezoneDetectedAt: settings.timezoneDetectedAt,
        persisted: settings.persisted,
      },
      overwriteBlocked: settings.persisted && settings.timezoneMode === "manual",
    });
  } catch (error) {
    next(error);
  }
});

router.post("/scheduling/appointment-reminders/settings", async (req, res, next) => {
  try {
    const companyId = readCompanyId(req);
    if (!companyId) throw new HttpError(400, "companyId required", "bad_request");
    await requireRequestAnyCompanyPermission(req, companyId, ["scheduling.edit", "settings.edit"]);
    const body = (req.body?.settings ?? req.body ?? {}) as AppointmentReminderSettings & {
      returnToAutomatic?: boolean;
      confirmedTimezone?: string | null;
      browserTimezone?: string | null;
    };
    const client = createServiceDataClient();
    const previous = await getAppointmentReminderSettings(client, companyId);
    const wantsEnable = Boolean(body.enabled);
    const saved = await saveAppointmentReminderSettings(
      client,
      companyId,
      {
        enabled: wantsEnable ? previous.enabled : false,
        timezone: String(body.timezone || "UTC"),
        timezoneMode: body.timezoneMode === "automatic" ? "automatic" : "manual",
        timezoneDetectionSource: body.timezoneDetectionSource ?? null,
        timezoneDetectedAt: body.timezoneDetectedAt ?? null,
        language: normalizeAppointmentReminderLanguage(body.language) ?? "en",
        primaryChannel: body.primaryChannel,
        fallbackChannel: body.fallbackChannel ?? null,
        quietHoursStart: body.quietHoursStart ?? null,
        quietHoursEnd: body.quietHoursEnd ?? null,
        retryMax: Number(body.retryMax ?? 3),
        retryBackoffMinutes: Number(body.retryBackoffMinutes ?? 15),
        cancelOnBookingCancel: body.cancelOnBookingCancel !== false,
        reminders: Array.isArray(body.reminders) ? body.reminders : [],
        templateEn: String(body.templateEn || DEFAULT_APPOINTMENT_REMINDER_SETTINGS.templateEn),
        templateAr: String(body.templateAr || DEFAULT_APPOINTMENT_REMINDER_SETTINGS.templateAr),
        templateDe: String(body.templateDe || DEFAULT_APPOINTMENT_REMINDER_SETTINGS.templateDe),
        whatsappTemplateName: String(body.whatsappTemplateName ?? "appointment_reminder"),
        whatsappTemplateNameAr: String(body.whatsappTemplateNameAr ?? "appointment_reminder_ar"),
        whatsappTemplateNameDe: String(body.whatsappTemplateNameDe ?? "appointment_reminder_de"),
        returnToAutomatic: body.returnToAutomatic === true,
        confirmedTimezone: body.confirmedTimezone ?? null,
        browserTimezone: body.browserTimezone ?? null,
      },
      null,
    );
    if (wantsEnable) {
      await assertAppointmentRemindersCanEnable(client, companyId);
      const enabled = saved.enabled
        ? saved
        : await saveAppointmentReminderSettings(client, companyId, { ...saved, enabled: true }, null);
      const readiness = await evaluateAppointmentReminderReadiness(client, companyId);
      res.json({ settings: enabled, timezone: describeTimeZone(enabled.timezone), readiness });
      return;
    }
    const readiness = await evaluateAppointmentReminderReadiness(client, companyId);
    res.json({ settings: saved, timezone: describeTimeZone(saved.timezone), readiness });
  } catch (error) {
    const err = error as Error & { statusCode?: number; code?: string; blockers?: string[] };
    if (err.statusCode) {
      next(new HttpError(err.statusCode, err.blockers?.join(" ") || err.message, err.code ?? "bad_request"));
      return;
    }
    next(error);
  }
});

function normalizePhoneDigits(value: string): string {
  return value.replace(/\D/g, "");
}

router.post("/scheduling/appointment-reminders/test-authorization", async (req, res, next) => {
  try {
    const companyId = readCompanyId(req);
    if (!companyId) throw new HttpError(400, "companyId required", "bad_request");
    await requireRequestAnyCompanyPermission(req, companyId, ["scheduling.edit", "settings.edit"]);
    const recipient = String(req.body?.recipient ?? "").trim().replace(/[\s()-]/g, "");
    const confirmTest = req.body?.confirmTest === true;
    const digits = normalizePhoneDigits(recipient);
    if (!confirmTest) {
      throw new HttpError(400, "Confirm that this is a controlled test message before authorizing it.", "test_confirm_required");
    }
    if (!/^\+[1-9]\d{7,14}$/.test(recipient) || digits.length < 8 || digits.length > 15) {
      throw new HttpError(400, "Enter a mobile number with a country code, for example +201012345678.", "test_recipient_invalid");
    }
    const client = createServiceDataClient();
    const { data: customers, error: customerError } = await client
      .from("customers")
      .select("phone, phone_e164")
      .eq("company_id", companyId)
      .limit(2000);
    if (customerError && !/phone_e164/i.test(customerError.message)) {
      throw new HttpError(500, customerError.message, "test_recipient_check_failed");
    }
    const customerRows = customerError
      ? ((await client.from("customers").select("phone").eq("company_id", companyId).limit(2000)).data ?? [])
      : customers ?? [];
    const matchesCustomer = customerRows.some((row) => {
      const record = row as { phone?: string | null; phone_e164?: string | null };
      return [record.phone, record.phone_e164].some((value) => normalizePhoneDigits(String(value ?? "")) === digits);
    });
    if (matchesCustomer) {
      throw new HttpError(400, "The test recipient must not be a saved customer contact.", "test_recipient_customer");
    }
    const { data: updated, error } = await client
      .from("appointment_reminder_settings")
      .update({
        test_recipient: recipient.startsWith("+") ? recipient : `+${digits}`,
        test_authorized_at: new Date().toISOString(),
        test_authorized_by: req.supabaseUser?.id ?? null,
        updated_at: new Date().toISOString(),
      })
      .eq("company_id", companyId)
      .select("company_id")
      .maybeSingle();
    if (error) throw new HttpError(500, error.message, "test_authorization_failed");
    if (!updated) throw new HttpError(409, "Save reminder settings before authorizing a controlled test.", "reminder_settings_missing");
    const readiness = await evaluateAppointmentReminderReadiness(client, companyId);
    res.json({
      authorized: true,
      sent: false,
      recipient: recipient.startsWith("+") ? recipient : `+${digits}`,
      readiness,
    });
  } catch (error) {
    next(error);
  }
});

router.post("/scheduling/appointment-reminders/test-send", async (req, res, next) => {
  try {
    assertLocalExternalOutboundAllowed("appointment-reminders/test-send");
    const companyId = readCompanyId(req);
    if (!companyId) throw new HttpError(400, "companyId required", "bad_request");
    await requireRequestAnyCompanyPermission(req, companyId, ["scheduling.edit", "settings.edit"]);
    const client = createServiceDataClient();
    const result = await sendAppointmentReminderControlledTest(client, {
      companyId,
      language: req.body?.language == null ? null : String(req.body.language),
      actorUserId: req.supabaseUser?.id ?? null,
    });
    const readiness = await evaluateAppointmentReminderReadiness(client, companyId);
    res.json({ ...result, readiness });
  } catch (error) {
    const err = error as Error & { statusCode?: number; code?: string };
    if (err.statusCode) {
      next(new HttpError(err.statusCode, err.message, err.code ?? "bad_request"));
      return;
    }
    next(error);
  }
});

router.get("/scheduling/appointment-reminders/test-send", async (req, res, next) => {
  try {
    const companyId = readCompanyId(req);
    if (!companyId) throw new HttpError(400, "companyId required", "bad_request");
    await requireRequestAnyCompanyPermission(req, companyId, ["scheduling.view", "settings.view"]);
    const client = createServiceDataClient();
    const testSend = await getAppointmentReminderTestSendStatus(client, companyId);
    res.json({ testSend });
  } catch (error) {
    next(error);
  }
});

router.get("/scheduling/appointment-reminders/attempts", async (req, res, next) => {
  try {
    const companyId = readCompanyId(req);
    if (!companyId) throw new HttpError(400, "companyId required", "bad_request");
    await requireRequestAnyCompanyPermission(req, companyId, ["scheduling.view", "settings.view"]);
    const client = createServiceDataClient();
    const { data, error } = await client
      .from("appointment_reminder_attempts")
      .select("id, booking_id, channel, status, provider, provider_message_id, error_code, error_message, created_at")
      .eq("company_id", companyId)
      .order("created_at", { ascending: false })
      .limit(50);
    if (error) throw new HttpError(500, error.message, "reminder_attempts_failed");
    res.json({ attempts: data ?? [] });
  } catch (error) {
    next(error);
  }
});

export default router;
