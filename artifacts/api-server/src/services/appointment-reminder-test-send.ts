/**
 * Controlled appointment-reminder test-send.
 * Works while production reminders and APPOINTMENT_REMINDER_ALLOW_SEND stay disabled.
 * Never falls back to a customer number.
 */
import {
  createSupabaseWhatsAppCredentialsLoader,
  whatsAppGraphBaseUrl,
} from "@workspace/channel-platform";
import {
  appointmentReminderBodyParameters,
  appointmentReminderTemplateForLanguage,
  formatAppointmentReminderDateTime,
  metaAppointmentReminderLanguageCode,
  normalizeAppointmentReminderLanguage,
  type AppointmentReminderLanguage,
} from "@workspace/scheduling-engine";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getAppointmentReminderSettings } from "./appointment-reminder-settings.js";
import { resolveCompanyWhatsAppConnection } from "./whatsapp-connections/whatsapp-connection-service.js";
import { isCompanyFeatureEnabled } from "../lib/require-company-feature.js";

const E164_RE = /^\+[1-9]\d{7,14}$/;
const TEST_COOLDOWN_MS = 60_000;

export type AppointmentReminderTestSendResult = {
  companyId: string;
  sent: boolean;
  status: "sent" | "failed" | "pending";
  deliveryStatus: "pending" | "sent" | "delivered" | "failed" | "read";
  recipientMasked: string;
  language: AppointmentReminderLanguage;
  languageCode: "en_US" | "ar" | "de";
  templateName: string;
  provider: "meta_cloud";
  providerMessageId: string | null;
  attemptId: string | null;
  variables: Record<string, string>;
  error: string | null;
  readinessNote: string;
};

function hashRecipient(value: string): string {
  let hash = 0;
  for (let i = 0; i < value.length; i += 1) hash = (hash << 5) - hash + value.charCodeAt(i);
  return `h${Math.abs(hash | 0)}`;
}

export function maskPhoneNumber(value: string): string {
  const digits = value.replace(/\D/g, "");
  if (digits.length < 6) return "***";
  return `+${digits.slice(0, 2)}******${digits.slice(-3)}`;
}

function normalizePhoneDigits(value: string): string {
  return value.replace(/\D/g, "");
}

function buildTestVariables(input: {
  companyName: string;
  language: AppointmentReminderLanguage;
  timezone: string;
}): Record<string, string> {
  const startAt = new Date(Date.now() + 2 * 60 * 60_000).toISOString();
  const when = formatAppointmentReminderDateTime(startAt, input.timezone || "Africa/Cairo", input.language);
  const names =
    input.language === "ar"
      ? {
          customer_name: "مستلم اختبار ValueOR",
          service_name: "استشارة اختبارية",
          appointment_location: "فرع الاختبار - القاهرة",
        }
      : input.language === "de"
        ? {
            customer_name: "ValueOR Testempfaenger",
            service_name: "Testberatung",
            appointment_location: "Testfiliale - Kairo",
          }
        : {
            customer_name: "ValueOR Test Recipient",
            service_name: "Test Consultation",
            appointment_location: "Test Branch - Cairo",
          };
  return {
    ...names,
    appointment_date: when.appointmentDate,
    appointment_time: when.appointmentTime,
    company_name: input.companyName || "ValueOR",
    booking_reference: `TEST-${Date.now().toString().slice(-8)}`,
  };
}

function assertCompleteVariables(variables: Record<string, string>): void {
  for (const [key, value] of Object.entries(variables)) {
    const trimmed = String(value ?? "").trim();
    if (!trimmed || trimmed === "-" || /\{\{|\}\}/.test(trimmed)) {
      throw Object.assign(new Error(`Reminder test variable ${key} is empty or unresolved.`), {
        statusCode: 400,
        code: "test_variable_invalid",
      });
    }
  }
}

async function approvedTemplateLanguage(
  client: SupabaseClient,
  companyId: string,
  templateName: string,
  languageCode: string,
): Promise<boolean> {
  const { data } = await client
    .from("company_whatsapp_templates")
    .select("meta_status, company_id")
    .eq("company_id", companyId)
    .eq("meta_template_name", templateName)
    .eq("language_code", languageCode)
    .maybeSingle();
  if (String(data?.company_id ?? companyId) !== companyId) return false;
  return String(data?.meta_status ?? "") === "APPROVED";
}

async function sendMetaTemplate(input: {
  client: SupabaseClient;
  companyId: string;
  to: string;
  templateName: string;
  languageCode: string;
  bodyParams: string[];
}): Promise<string> {
  const credentials = await createSupabaseWhatsAppCredentialsLoader(input.client).loadByCompanyId(input.companyId);
  if (!credentials?.accessToken || !credentials.phoneNumberId) {
    throw Object.assign(new Error("Company WhatsApp connection is missing."), {
      statusCode: 409,
      code: "whatsapp_connection_missing",
    });
  }
  const version = credentials.apiVersion?.trim() || "v21.0";
  const response = await fetch(`${whatsAppGraphBaseUrl(version)}/${credentials.phoneNumberId}/messages`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${credentials.accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      messaging_product: "whatsapp",
      to: input.to.replace(/\D/g, ""),
      type: "template",
      template: {
        name: input.templateName,
        language: { code: input.languageCode },
        components: [
          {
            type: "body",
            parameters: input.bodyParams.map((text) => ({ type: "text", text })),
          },
        ],
      },
    }),
  });
  const body = (await response.json().catch(() => ({}))) as {
    messages?: Array<{ id?: string }>;
    error?: { message?: string; code?: number };
  };
  if (!response.ok || !body.messages?.[0]?.id) {
    throw Object.assign(new Error(body.error?.message ?? `WhatsApp reminder test send failed (${response.status})`), {
      statusCode: response.status >= 400 ? response.status : 502,
      code: "whatsapp_test_send_failed",
      metaCode: body.error?.code ?? null,
    });
  }
  return body.messages[0].id;
}

export async function sendAppointmentReminderControlledTest(
  client: SupabaseClient,
  input: {
    companyId: string;
    language?: string | null;
    actorUserId?: string | null;
  },
): Promise<AppointmentReminderTestSendResult> {
  const companyId = String(input.companyId || "").trim();
  if (!companyId) {
    throw Object.assign(new Error("companyId required"), {
      statusCode: 400,
      code: "bad_request",
    });
  }

  const settings = await getAppointmentReminderSettings(client, companyId);
  const { data: authRow, error: authError } = await client
    .from("appointment_reminder_settings")
    .select("test_recipient, test_authorized_at, test_last_sent_at")
    .eq("company_id", companyId)
    .maybeSingle();
  if (authError) {
    throw Object.assign(new Error(authError.message), { statusCode: 500, code: "test_auth_lookup_failed" });
  }

  const recipient = typeof authRow?.test_recipient === "string" ? authRow.test_recipient.trim() : "";
  if (!authRow?.test_authorized_at || !recipient) {
    throw Object.assign(
      new Error("Authorize a non-customer test recipient before sending a controlled reminder test."),
      { statusCode: 409, code: "test_recipient_unauthorized" },
    );
  }
  if (!E164_RE.test(recipient)) {
    throw Object.assign(
      new Error("The authorized test recipient is not a valid international mobile number. Re-authorize a valid E.164 number first."),
      { statusCode: 409, code: "test_recipient_invalid" },
    );
  }

  const digits = normalizePhoneDigits(recipient);
  const { data: customers, error: customerError } = await client
    .from("customers")
    .select("phone, phone_e164")
    .eq("company_id", companyId)
    .limit(2000);
  if (customerError && !/phone_e164/i.test(customerError.message)) {
    throw Object.assign(new Error(customerError.message), { statusCode: 500, code: "test_recipient_check_failed" });
  }
  const customerRows = customerError
    ? ((await client.from("customers").select("phone").eq("company_id", companyId).limit(2000)).data ?? [])
    : customers ?? [];
  const matchesCustomer = customerRows.some((row) => {
    const record = row as { phone?: string | null; phone_e164?: string | null };
    return [record.phone, record.phone_e164].some((value) => normalizePhoneDigits(String(value ?? "")) === digits);
  });
  if (matchesCustomer) {
    throw Object.assign(new Error("The test recipient must not be a saved customer contact."), {
      statusCode: 400,
      code: "test_recipient_customer",
    });
  }

  const lastSentAt = authRow.test_last_sent_at ? Date.parse(String(authRow.test_last_sent_at)) : NaN;
  if (Number.isFinite(lastSentAt) && Date.now() - lastSentAt < TEST_COOLDOWN_MS) {
    throw Object.assign(
      new Error("A controlled reminder test was sent recently. Wait before sending another test to avoid duplicates."),
      { statusCode: 429, code: "test_send_cooldown" },
    );
  }

  if (!(await isCompanyFeatureEnabled(companyId, "whatsapp_channel"))) {
    throw Object.assign(new Error("whatsapp_channel is not entitled for this company."), {
      statusCode: 403,
      code: "FEATURE_NOT_ENTITLED",
    });
  }

  const connection = await resolveCompanyWhatsAppConnection(client, companyId, {
    workflowKey: "appointment_reminder",
  });
  if (connection.connectionStatus !== "connected" || connection.providerType !== "meta_cloud") {
    throw Object.assign(
      new Error("Controlled reminder test-send requires a connected Meta Cloud API WhatsApp connection."),
      { statusCode: 409, code: "whatsapp_connection_unhealthy" },
    );
  }

  const language = normalizeAppointmentReminderLanguage(input.language) ?? settings.language ?? "ar";
  const selected = appointmentReminderTemplateForLanguage(settings, language);
  const languageCode = metaAppointmentReminderLanguageCode(language);
  const approved = await approvedTemplateLanguage(client, companyId, selected.whatsappTemplateName, languageCode);
  if (!approved) {
    throw Object.assign(
      new Error(`Meta template ${selected.whatsappTemplateName} (${languageCode}) is not APPROVED for this company.`),
      { statusCode: 409, code: "template_not_approved" },
    );
  }

  const { data: company } = await client.from("companies").select("name").eq("id", companyId).maybeSingle();
  const variables = buildTestVariables({
    companyName: String(company?.name ?? "ValueOR"),
    language,
    timezone: settings.timezone || "Africa/Cairo",
  });
  assertCompleteVariables(variables);
  const bodyParams = appointmentReminderBodyParameters(variables);
  if (bodyParams.some((value) => !value.trim() || value === "-")) {
    throw Object.assign(new Error("Reminder test body parameters are incomplete."), {
      statusCode: 400,
      code: "test_variable_invalid",
    });
  }

  const minuteBucket = Math.floor(Date.now() / TEST_COOLDOWN_MS);
  const idempotencyKey = `reminder-test:${companyId}:${languageCode}:${minuteBucket}`;
  const recipientHash = hashRecipient(recipient);

  const { data: existing } = await client
    .from("appointment_reminder_attempts")
    .select("id, status, provider_message_id, delivery_status, error_message")
    .eq("company_id", companyId)
    .eq("idempotency_key", idempotencyKey)
    .maybeSingle();
  if (existing?.provider_message_id) {
    return {
      companyId,
      sent: true,
      status: "sent",
      deliveryStatus: (existing.delivery_status as AppointmentReminderTestSendResult["deliveryStatus"]) || "sent",
      recipientMasked: maskPhoneNumber(recipient),
      language,
      languageCode,
      templateName: selected.whatsappTemplateName,
      provider: "meta_cloud",
      providerMessageId: String(existing.provider_message_id),
      attemptId: String(existing.id),
      variables,
      error: null,
      readinessNote:
        "Duplicate click prevented. The previous controlled test in this cooldown window is reused. Production reminders stay disabled until separately enabled.",
    };
  }

  const { data: pendingAttempt, error: pendingError } = await client
    .from("appointment_reminder_attempts")
    .insert({
      company_id: companyId,
      schedule_id: null,
      booking_id: null,
      channel: "whatsapp",
      status: "pending",
      delivery_status: "pending",
      provider: "meta_cloud",
      attempt_no: 1,
      idempotency_key: idempotencyKey,
      recipient_hash: recipientHash,
      language_code: languageCode,
      is_test: true,
    })
    .select("id")
    .maybeSingle();
  if (pendingError) {
    if (/duplicate|unique/i.test(pendingError.message)) {
      throw Object.assign(new Error("A controlled reminder test is already in progress. Wait for it to finish."), {
        statusCode: 409,
        code: "test_send_in_progress",
      });
    }
    throw Object.assign(new Error(pendingError.message), { statusCode: 500, code: "test_attempt_insert_failed" });
  }

  try {
    const messageId = await sendMetaTemplate({
      client,
      companyId,
      to: recipient,
      templateName: selected.whatsappTemplateName,
      languageCode,
      bodyParams,
    });

    await client
      .from("appointment_reminder_attempts")
      .update({
        status: "sent",
        delivery_status: "sent",
        delivery_updated_at: new Date().toISOString(),
        provider_message_id: messageId,
        error_code: null,
        error_message: null,
      })
      .eq("id", pendingAttempt?.id)
      .eq("company_id", companyId);

    await client
      .from("appointment_reminder_settings")
      .update({
        test_last_sent_at: new Date().toISOString(),
        test_last_message_id: messageId,
        test_last_status: "sent",
        test_last_language: language,
        test_last_error: null,
        updated_at: new Date().toISOString(),
      })
      .eq("company_id", companyId);

    await client.from("communication_audit_log").insert({
      company_id: companyId,
      channel: "whatsapp",
      template_key: "appointment_reminder_test",
      recipient_hash: recipientHash,
      status: "sent",
      provider: "meta_cloud",
      idempotency_key: idempotencyKey,
      provider_response: JSON.stringify({
        messageId,
        language,
        languageCode,
        templateName: selected.whatsappTemplateName,
        actorUserId: input.actorUserId ?? null,
        deliveryConfirmed: false,
      }),
    });

    return {
      companyId,
      sent: true,
      status: "sent",
      deliveryStatus: "sent",
      recipientMasked: maskPhoneNumber(recipient),
      language,
      languageCode,
      templateName: selected.whatsappTemplateName,
      provider: "meta_cloud",
      providerMessageId: messageId,
      attemptId: pendingAttempt?.id ? String(pendingAttempt.id) : null,
      variables,
      error: null,
      readinessNote:
        "Meta accepted the controlled test message. Delivery confirmation arrives separately through WhatsApp status webhooks. Production reminders remain disabled until explicitly enabled.",
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Controlled reminder test failed.";
    await client
      .from("appointment_reminder_attempts")
      .update({
        status: "failed",
        delivery_status: "failed",
        delivery_updated_at: new Date().toISOString(),
        error_code: "TEST_SEND_FAILED",
        error_message: message,
      })
      .eq("id", pendingAttempt?.id)
      .eq("company_id", companyId);
    await client
      .from("appointment_reminder_settings")
      .update({
        test_last_status: "failed",
        test_last_language: language,
        test_last_error: message,
        updated_at: new Date().toISOString(),
      })
      .eq("company_id", companyId);
    throw error;
  }
}

export async function applyAppointmentReminderDeliveryStatus(
  client: SupabaseClient,
  input: {
    companyId: string;
    providerMessageId: string;
    status: "sent" | "delivered" | "read" | "failed";
    errorMessage?: string | null;
  },
): Promise<{ updated: number }> {
  const companyId = String(input.companyId || "").trim();
  const providerMessageId = String(input.providerMessageId || "").trim();
  if (!companyId || !providerMessageId) return { updated: 0 };

  const mappedStatus =
    input.status === "delivered" || input.status === "read"
      ? "delivered"
      : input.status === "failed"
        ? "failed"
        : "sent";
  const { data, error } = await client
    .from("appointment_reminder_attempts")
    .update({
      status: mappedStatus === "delivered" ? "delivered" : mappedStatus,
      delivery_status: input.status,
      delivery_updated_at: new Date().toISOString(),
      error_message: input.status === "failed" ? input.errorMessage ?? "Provider reported delivery failure." : null,
      error_code: input.status === "failed" ? "PROVIDER_DELIVERY_FAILED" : null,
    })
    .eq("company_id", companyId)
    .eq("provider_message_id", providerMessageId)
    .select("id, is_test");
  if (error) throw new Error(error.message);

  const testRows = (data ?? []).filter((row) => row.is_test === true);
  if (testRows.length > 0) {
    await client
      .from("appointment_reminder_settings")
      .update({
        test_last_status: input.status,
        test_last_error: input.status === "failed" ? input.errorMessage ?? "Provider reported delivery failure." : null,
        updated_at: new Date().toISOString(),
      })
      .eq("company_id", companyId);
  }
  return { updated: data?.length ?? 0 };
}

export async function getAppointmentReminderTestSendStatus(
  client: SupabaseClient,
  companyId: string,
): Promise<{
  authorized: boolean;
  recipientMasked: string | null;
  recipientValid: boolean;
  lastStatus: string | null;
  lastDeliveryStatus: string | null;
  lastMessageId: string | null;
  lastLanguage: string | null;
  lastSentAt: string | null;
  lastError: string | null;
  sent: boolean;
  deliveryConfirmed: boolean;
}> {
  const withMeta = await client
    .from("appointment_reminder_settings")
    .select(
      "test_recipient, test_authorized_at, test_last_sent_at, test_last_message_id, test_last_status, test_last_language, test_last_error",
    )
    .eq("company_id", companyId)
    .maybeSingle();
  const settings =
    withMeta.error && /test_last_|schema cache|column/i.test(withMeta.error.message)
      ? (
          await client
            .from("appointment_reminder_settings")
            .select("test_recipient, test_authorized_at")
            .eq("company_id", companyId)
            .maybeSingle()
        ).data
      : withMeta.data;
  const recipient = typeof settings?.test_recipient === "string" ? settings.test_recipient.trim() : "";
  const authorized = Boolean(settings?.test_authorized_at) && recipient.length > 0;
  const recipientValid = E164_RE.test(recipient);
  let lastDeliveryStatus: string | null = null;
  const lastMessageId =
    settings && "test_last_message_id" in settings ? (settings as { test_last_message_id?: string | null }).test_last_message_id ?? null : null;
  if (lastMessageId) {
    const { data: attempt } = await client
      .from("appointment_reminder_attempts")
      .select("delivery_status, status")
      .eq("company_id", companyId)
      .eq("provider_message_id", lastMessageId)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    lastDeliveryStatus = typeof attempt?.delivery_status === "string" ? attempt.delivery_status : attempt?.status ?? null;
  }
  const row = (settings ?? {}) as {
    test_last_status?: string | null;
    test_last_language?: string | null;
    test_last_sent_at?: string | null;
    test_last_error?: string | null;
  };
  return {
    authorized,
    recipientMasked: recipient ? maskPhoneNumber(recipient) : null,
    recipientValid,
    lastStatus: row.test_last_status ?? null,
    lastDeliveryStatus,
    lastMessageId,
    lastLanguage: row.test_last_language ?? null,
    lastSentAt: row.test_last_sent_at ?? null,
    lastError: row.test_last_error ?? null,
    sent: Boolean(lastMessageId),
    deliveryConfirmed: lastDeliveryStatus === "delivered" || lastDeliveryStatus === "read",
  };
}
