import type { SupabaseClient } from "@supabase/supabase-js";
import {
  isSupportedIanaTimeZone,
  validateAppointmentReminderTemplate,
} from "@workspace/scheduling-engine";
import { getAppointmentReminderSettings } from "../appointment-reminder-settings.js";
import {
  getAppointmentReminderWorkerHealth,
  isAppointmentReminderSendAllowed,
  isAppointmentReminderWorkerEnabled,
} from "../appointment-reminder-worker.js";
import { resolveCompanyWhatsAppConnection } from "../whatsapp-connections/whatsapp-connection-service.js";
import { listCompanyOnboardingTemplates } from "./whatsapp-onboarding-templates.js";
import { REQUIRED_ONBOARDING_TEMPLATES, REQUIRED_REMINDER_TEMPLATES } from "./whatsapp-master-template-library.js";
import { validateLocalTemplateBody } from "./whatsapp-template-content.js";

export type OnboardingStatus = "ready" | "pending_approval" | "action_required" | "connection_issue" | "not_supported";

export type OnboardingCheck = {
  key: string;
  status: OnboardingStatus;
  detail: string;
  action: string | null;
  variant: string;
  params: Record<string, string>;
};

export type ReminderReadiness = {
  companyId: string;
  canEnable: boolean;
  blockers: string[];
  checks: OnboardingCheck[];
  provider: "meta_cloud" | "evolution" | "none";
  phoneNumber: string | null;
  wabaId: string | null;
};

function check(
  key: string,
  status: OnboardingStatus,
  detail: string,
  action: string | null = null,
  variant: string = status,
  params: Record<string, string> = {},
): OnboardingCheck {
  return { key, status, detail, action, variant, params };
}

export async function evaluateAppointmentReminderReadiness(
  client: SupabaseClient,
  companyId: string,
): Promise<ReminderReadiness> {
  const checks: OnboardingCheck[] = [];
  const settings = await getAppointmentReminderSettings(client, companyId);
  let provider: ReminderReadiness["provider"] = "none";
  let phoneNumber: string | null = null;
  let wabaId: string | null = null;
  let connectionStatus = "disconnected";

  try {
    const connection = await resolveCompanyWhatsAppConnection(client, companyId, {
      workflowKey: "appointment_reminder",
    });
    provider = connection.providerType;
    phoneNumber = connection.phoneNumber;
    connectionStatus = connection.connectionStatus;
    if (connection.providerType === "meta_cloud") wabaId = connection.providerAccountId || null;
    if (connection.connectionStatus === "connected") {
      checks.push(check("whatsapp_connection", "ready", "WhatsApp connection is verified.", null, "ready"));
    } else {
      checks.push(
        check(
          "whatsapp_connection",
          "connection_issue",
          `WhatsApp connection status is ${connection.connectionStatus}.`,
          "Reconnect WhatsApp and wait until the connection shows connected.",
          "status",
          { state: connection.connectionStatus },
        ),
      );
    }
    if (connection.phoneNumber) {
      checks.push(check("phone_number", "ready", `Phone number ${connection.phoneNumber} is identified.`, null, "ready", { phone: connection.phoneNumber }));
    } else {
      checks.push(
        check(
          "phone_number",
          "action_required",
          "The connected WhatsApp phone number has not been identified.",
          "Finish WhatsApp pairing or Meta phone registration so the number appears.",
        ),
      );
    }
    checks.push(
      check(
        "provider_capabilities",
        "ready",
        connection.providerType === "evolution"
          ? "Evolution can send ValueOR reminder text after the number is paired. Meta template approval is not required for this provider."
          : "Meta Cloud API can send approved templates for this company's WABA.",
        null,
        connection.providerType === "evolution" ? "evolution" : "meta",
      ),
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : "No WhatsApp connection is configured.";
    checks.push(check("whatsapp_connection", "connection_issue", message, "Connect Meta Cloud API or Evolution WhatsApp.", "missing"));
    checks.push(check("phone_number", "connection_issue", "No phone number is available until WhatsApp is connected.", "Connect WhatsApp."));
    checks.push(check("provider_capabilities", "not_supported", "Provider capabilities cannot be verified without a connection.", "Connect WhatsApp."));
  }

  const templates = await listCompanyOnboardingTemplates(client, companyId).catch(() => [] as Awaited<ReturnType<typeof listCompanyOnboardingTemplates>>);
  const reminderTemplates = REQUIRED_REMINDER_TEMPLATES.map((master) => {
    const row = templates.find(
      (item) => item.purposeKey === master.purposeKey && item.languageCode === master.languageCode,
    );
    return { master, row };
  });
  const onboardingTemplates = REQUIRED_ONBOARDING_TEMPLATES.map((master) => {
    const row = templates.find(
      (item) => item.purposeKey === master.purposeKey && item.languageCode === master.languageCode,
    );
    return { master, row };
  });

  if (provider === "evolution") {
    const localErrors = [
      ...validateLocalTemplateBody(settings.templateEn, REQUIRED_REMINDER_TEMPLATES[0]!.variableKeys),
      ...validateLocalTemplateBody(settings.templateAr, REQUIRED_REMINDER_TEMPLATES[1]!.variableKeys),
      ...validateLocalTemplateBody(settings.templateDe, REQUIRED_REMINDER_TEMPLATES[2]!.variableKeys),
    ];
    if (localErrors.length === 0) {
      checks.push(check("required_templates", "ready", "ValueOR reminder templates are available for Evolution rendering.", null, "evolution"));
      checks.push(check("template_approval", "ready", "Evolution messages use the company templates and do not require Meta approval.", null, "evolution"));
      checks.push(check("booking_workflows", "ready", "Evolution booking messages use the centralized ValueOR templates and do not require Meta approval.", null, "evolution"));
    } else {
      checks.push(check("required_templates", "action_required", localErrors[0] ?? "Reminder templates are invalid.", "Restore the required template variables.", "invalid", { error: localErrors[0] ?? "Reminder templates are invalid." }));
      checks.push(check("template_approval", "ready", "Evolution messages do not require Meta approval.", null, "evolution"));
    }
  } else if (provider === "meta_cloud") {
    const missing = onboardingTemplates.filter((item) => !item.row || item.row.metaStatus === "NOT_CREATED");
    const mismatched = onboardingTemplates.filter((item) => item.row?.structureMatch === false && item.row.metaStatus !== "NOT_CREATED");
    if (missing.length === 0 && mismatched.length === 0) {
      checks.push(check("required_templates", "ready", "Required templates are present on this company's WABA.", null, "meta"));
    } else if (mismatched.length > 0) {
      checks.push(
        check(
          "required_templates",
          "action_required",
          `${mismatched[0]!.master.metaTemplateName} on this WABA does not match the ValueOR master definition.`,
          "Do not edit the approved Meta template. Contact ValueOR if a replacement version is required.",
          "mismatch",
          { name: mismatched[0]!.master.metaTemplateName },
        ),
      );
    } else {
      checks.push(
        check(
          "required_templates",
          "action_required",
          `${missing.length} required template(s) are missing from this company's WABA.`,
          "ValueOR submits missing templates automatically for this WABA. Reconnect WhatsApp if Meta authorization is missing.",
          "missing",
          { count: String(missing.length) },
        ),
      );
    }

    const reminderMissingApproval = reminderTemplates.filter((item) => item.row?.metaStatus !== "APPROVED");
    const pending = reminderTemplates.filter((item) => item.row?.metaStatus === "PENDING" || item.row?.metaStatus === "IN_APPEAL");
    const rejected = reminderTemplates.filter((item) => item.row?.metaStatus === "REJECTED");
    if (reminderMissingApproval.length === 0) {
      checks.push(check("template_approval", "ready", "Meta confirmed approval for this company's appointment reminder templates.", null, "meta"));
    } else if (rejected.length > 0) {
      checks.push(
        check(
          "template_approval",
          "action_required",
          `${rejected[0]!.master.metaTemplateName} was rejected by Meta for this WABA.`,
          "Review the rejection in Meta WhatsApp Manager for this WABA, then sync template status.",
          "rejected",
          { name: rejected[0]!.master.metaTemplateName },
        ),
      );
    } else if (pending.length > 0) {
      checks.push(
        check(
          "template_approval",
          "pending_approval",
          `${pending[0]!.master.metaTemplateName} is waiting for Meta approval on this WABA.`,
          "No action is required unless Meta asks for a change. ValueOR will sync the approval status.",
          "pending",
          { name: pending[0]!.master.metaTemplateName },
        ),
      );
    } else {
      checks.push(
        check(
          "template_approval",
          "action_required",
          "Appointment reminder templates are not approved for this company's WABA.",
          "Wait for Meta approval on this WABA. Approval on another WABA does not apply.",
          "missing",
        ),
      );
    }

    const bookingTemplates = onboardingTemplates.filter((item) => !item.master.requiredForReminders);
    const bookingApproved = bookingTemplates.filter((item) => item.row?.metaStatus === "APPROVED");
    const bookingPending = bookingTemplates.filter((item) => item.row?.metaStatus === "PENDING" || item.row?.metaStatus === "IN_APPEAL");
    const bookingRejected = bookingTemplates.filter((item) => item.row?.metaStatus === "REJECTED");
    if (bookingApproved.length === bookingTemplates.length && bookingTemplates.length > 0) {
      checks.push(check("booking_workflows", "ready", "Booking confirmation, reschedule, and cancellation templates are approved for this WABA.", null, "meta"));
    } else if (bookingRejected.length > 0) {
      checks.push(
        check(
          "booking_workflows",
          "action_required",
          `${bookingRejected[0]!.master.metaTemplateName} was rejected by Meta for this WABA.`,
          bookingRejected[0]!.row?.lastError ?? "Review the Meta rejection for this WABA. ValueOR will not mark the template approved.",
          "rejected",
          { name: bookingRejected[0]!.master.metaTemplateName },
        ),
      );
    } else if (bookingPending.length > 0) {
      checks.push(
        check(
          "booking_workflows",
          "pending_approval",
          `${bookingApproved.length} of ${bookingTemplates.length} booking templates are approved. Meta approval is still pending.`,
          "ValueOR continues syncing approval automatically. Booking messages stay blocked until the required template is approved.",
          "pending",
          { approved: String(bookingApproved.length), total: String(bookingTemplates.length) },
        ),
      );
    } else {
      checks.push(
        check(
          "booking_workflows",
          "action_required",
          "Booking confirmation, reschedule, and cancellation templates are not approved for this WABA.",
          "ValueOR provisions these templates automatically after WhatsApp authorization.",
          "missing",
        ),
      );
    }
  } else {
    checks.push(check("required_templates", "connection_issue", "Templates cannot be prepared until WhatsApp is connected.", "Connect WhatsApp."));
    checks.push(check("template_approval", "connection_issue", "Template approval cannot be checked until WhatsApp is connected.", "Connect WhatsApp."));
    checks.push(check("booking_workflows", "connection_issue", "Booking templates cannot be provisioned until WhatsApp is connected.", "Connect WhatsApp."));
  }

  if (settings.language === "en" || settings.language === "ar" || settings.language === "de") {
    checks.push(check("reminder_language", "ready", `Reminder language is set to ${settings.language}.`, null, "ready", { language: settings.language }));
  } else {
    checks.push(check("reminder_language", "action_required", "Reminder language is not configured.", "Choose English, Arabic, or German."));
  }

  if (settings.persisted && isSupportedIanaTimeZone(settings.timezone)) {
    checks.push(check("company_timezone", "ready", `Company time zone is ${settings.timezone}.`, null, "ready", { timezone: settings.timezone }));
  } else {
    checks.push(
      check(
        "company_timezone",
        "action_required",
        "Company time zone has not been saved.",
        "Save the appointment reminder time zone for this company.",
      ),
    );
  }

  checks.push(
    check(
      "customer_consent",
      "ready",
      "WhatsApp reminders require customer consent and a phone number. A phone number alone is never treated as consent.",
    ),
  );

  if (settings.persisted && settings.reminders.length > 0) {
    checks.push(check("reminder_schedule", "ready", "Reminder schedule is saved."));
  } else {
    checks.push(check("reminder_schedule", "action_required", "Reminder schedule has not been saved.", "Save at least one reminder interval."));
  }

  const variableErrors = [
    ...validateAppointmentReminderTemplate(settings.templateEn),
    ...validateAppointmentReminderTemplate(settings.templateAr),
    ...validateAppointmentReminderTemplate(settings.templateDe),
  ];
  if (variableErrors.length === 0) {
    checks.push(check("dynamic_variables", "ready", "Reminder templates use only the supported dynamic variables."));
  } else {
    checks.push(check("dynamic_variables", "action_required", variableErrors[0] ?? "Template variables are invalid.", "Keep the required {{variable_name}} placeholders.", "invalid", { error: variableErrors[0] ?? "Template variables are invalid." }));
  }

  const worker = getAppointmentReminderWorkerHealth();
  if (!isAppointmentReminderWorkerEnabled()) {
    checks.push(check("worker_health", "connection_issue", "The appointment reminder worker is disabled.", "ValueOR must enable the reminder worker process.", "disabled"));
  } else if (worker.stale || !worker.lastTickOk) {
    checks.push(
      check(
        "worker_health",
        "connection_issue",
        worker.lastTickError
          ? `The reminder worker has not completed a healthy scheduled tick. ${worker.lastTickError}`
          : "The reminder worker is enabled, but no recent scheduled tick has been recorded.",
        "Wait for the worker to complete a tick, then refresh this checklist.",
        "unhealthy",
      ),
    );
  } else if (connectionStatus !== "connected") {
    checks.push(check("worker_health", "connection_issue", "The reminder worker is ticking, but WhatsApp is not connected.", "Reconnect WhatsApp.", "disconnected"));
  } else {
    checks.push(check("worker_health", "ready", "The reminder worker completed a recent scheduled tick and the WhatsApp provider is connected."));
  }

  const testAuthQuery = await client
    .from("appointment_reminder_settings")
    .select("test_recipient, test_authorized_at, test_last_message_id, test_last_status, test_last_sent_at")
    .eq("company_id", companyId)
    .maybeSingle();
  const testAuth =
    testAuthQuery.error && /test_last_|schema cache|column/i.test(testAuthQuery.error.message)
      ? (
          await client
            .from("appointment_reminder_settings")
            .select("test_recipient, test_authorized_at")
            .eq("company_id", companyId)
            .maybeSingle()
        ).data
      : testAuthQuery.data;
  const testRecipient = typeof testAuth?.test_recipient === "string" ? testAuth.test_recipient.trim() : "";
  const testAuthorized =
    Boolean(testAuth?.test_authorized_at) && /^\+[1-9]\d{7,14}$/.test(testRecipient);
  const testSent =
    Boolean((testAuth as { test_last_message_id?: string | null } | null)?.test_last_message_id) &&
    ["sent", "delivered", "read"].includes(
      String((testAuth as { test_last_status?: string | null } | null)?.test_last_status ?? "").toLowerCase(),
    );
  if (testSent) {
    checks.push(
      check(
        "test_message",
        "ready",
        `A controlled reminder test was accepted by Meta for ${testRecipient}. API acceptance is not the same as confirmed delivery.`,
        null,
        "ready",
        { recipient: testRecipient },
      ),
    );
  } else if (testAuthorized) {
    checks.push(
      check(
        "test_message",
        "action_required",
        `A controlled test recipient is authorized for ${testRecipient}, but no successful reminder test-send has been recorded yet.`,
        "Use Send Test Reminder on Settings → Appointments → Notifications & Reminders. Do not enable production reminders until the test succeeds.",
        "authorized_not_sent",
        { recipient: testRecipient },
      ),
    );
  } else {
    checks.push(
      check(
        "test_message",
        "action_required",
        "No valid owner-designated test recipient has been authorized. Opening this checklist does not send a message.",
        "Enter a non-customer international mobile number, authorize the controlled test, then use Send Test Reminder.",
      ),
    );
  }

  // Company-level production authorization = successful controlled test for this tenant.
  // APPOINTMENT_REMINDER_ALLOW_SEND is a separate platform kill-switch for the worker.
  if (testSent) {
    checks.push(
      check(
        "send_authorization",
        "ready",
        "Production reminder sending is authorized for this company after a successful controlled test.",
      ),
    );
  } else {
    checks.push(
      check(
        "send_authorization",
        "action_required",
        "Production reminder sending is not authorized. Template approval does not enable sending.",
        "Complete a successful controlled test-send for this company first. That authorizes production reminders for this tenant only.",
      ),
    );
  }

  if (!isAppointmentReminderSendAllowed()) {
    checks.push(
      check(
        "platform_send_gate",
        "action_required",
        "The platform send gate is still closed. Company authorization alone cannot deliver WhatsApp reminders yet.",
        "Set APPOINTMENT_REMINDER_ALLOW_SEND=true on the API host after controlled testing, then restart the API.",
        "platform_gate_closed",
      ),
    );
  } else {
    checks.push(
      check(
        "platform_send_gate",
        "ready",
        "The platform send gate is open for authorized companies.",
      ),
    );
  }

  // Controlled test-send is mandatory before production reminders can enable.
  // booking_workflows remains advisory and does not block enablement.
  const mandatory = checks.filter((item) => item.key !== "booking_workflows");
  const blockers = mandatory
    .filter((item) => item.status !== "ready")
    .map((item) => item.action ? `${item.detail} ${item.action}` : item.detail);

  return {
    companyId,
    canEnable: blockers.length === 0,
    blockers,
    checks,
    provider,
    phoneNumber,
    wabaId,
  };
}

export async function assertAppointmentRemindersCanEnable(
  client: SupabaseClient,
  companyId: string,
): Promise<ReminderReadiness> {
  const readiness = await evaluateAppointmentReminderReadiness(client, companyId);
  if (!readiness.canEnable) {
    throw Object.assign(new Error(readiness.blockers[0] ?? "Appointment reminders are not ready."), {
      statusCode: 409,
      code: "reminders_not_ready",
      blockers: readiness.blockers,
    });
  }
  return readiness;
}
