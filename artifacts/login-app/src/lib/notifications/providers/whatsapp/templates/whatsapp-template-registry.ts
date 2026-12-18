import type { RenderedWhatsAppMessage } from "@/lib/notifications/providers/whatsapp/types/whatsapp-types";

export type WhatsAppTemplateDefinition = {
  key: string;
  notificationEvent: string;
  /** Meta-approved template names per locale (e.g. en, ar). */
  templateIds: Record<string, string>;
  bodyKey: string;
  parameterKeys: string[];
};

const BOOKING_PARAMETER_KEYS = [
  "customerName",
  "service",
  "companyName",
  "date",
  "time",
  "location",
  "bookingReference",
];

export const WHATSAPP_TEMPLATE_REGISTRY: Record<string, WhatsAppTemplateDefinition> = {
  appointment_created: {
    key: "booking_confirmation",
    notificationEvent: "appointment_created",
    templateIds: {
      en: "booking_confirmation",
      ar: "booking_confirmation_ar",
      de: "booking_confirmation_de",
    },
    bodyKey: "notifications.whatsapp.templates.appointmentConfirmation.body",
    parameterKeys: BOOKING_PARAMETER_KEYS,
  },
  appointment_reminder: {
    key: "appointment_reminder",
    notificationEvent: "appointment_reminder",
    templateIds: { en: "appointment_reminder", ar: "appointment_reminder_ar", de: "appointment_reminder_de" },
    bodyKey: "notifications.whatsapp.templates.appointmentReminder.body",
    parameterKeys: ["customerName", "service", "date", "time"],
  },
  appointment_updated: {
    key: "booking_reschedule",
    notificationEvent: "appointment_updated",
    templateIds: {
      en: "booking_reschedule",
      ar: "booking_reschedule_ar",
      de: "booking_reschedule_de",
    },
    bodyKey: "notifications.whatsapp.templates.appointmentUpdated.body",
    parameterKeys: BOOKING_PARAMETER_KEYS,
  },
  appointment_cancelled: {
    key: "booking_cancellation",
    notificationEvent: "appointment_cancelled",
    templateIds: {
      en: "booking_cancellation",
      ar: "booking_cancellation_ar",
      de: "booking_cancellation_de",
    },
    bodyKey: "notifications.whatsapp.templates.appointmentCancelled.body",
    parameterKeys: BOOKING_PARAMETER_KEYS,
  },
  invoice_created: {
    key: "invoice_created",
    notificationEvent: "invoice_created",
    templateIds: { en: "invoice_created", ar: "invoice_created_ar" },
    bodyKey: "notifications.whatsapp.templates.invoiceCreated.body",
    parameterKeys: ["customerName", "invoiceId", "amount"],
  },
  payment_received: {
    key: "payment_received",
    notificationEvent: "payment_received",
    templateIds: { en: "payment_received", ar: "payment_received_ar" },
    bodyKey: "notifications.whatsapp.templates.paymentReceived.body",
    parameterKeys: ["customerName", "amount"],
  },
  generic_system: {
    key: "generic_system",
    notificationEvent: "generic_system",
    templateIds: { en: "generic_system", ar: "generic_system_ar" },
    bodyKey: "notifications.whatsapp.templates.genericSystem.body",
    parameterKeys: ["detail"],
  },
};

export function resolveWhatsAppTemplate(event: string): WhatsAppTemplateDefinition {
  return WHATSAPP_TEMPLATE_REGISTRY[event] ?? WHATSAPP_TEMPLATE_REGISTRY.generic_system;
}

export type WhatsAppRenderFn = (key: string, params: Record<string, string>) => string;

export function normalizeWhatsAppNotificationLanguage(languageCode: string): "en" | "ar" | "de" {
  const normalized = languageCode.trim().toLowerCase().split(/[-_]/)[0] ?? "en";
  if (normalized === "ar" || normalized === "de") return normalized;
  return "en";
}

export function metaLanguageCodeForNotification(languageCode: string): string {
  const language = normalizeWhatsAppNotificationLanguage(languageCode);
  if (language === "ar") return "ar";
  if (language === "de") return "de";
  return "en_US";
}

export function resolveWhatsAppNotificationLanguage(input: {
  customerLanguage?: string | null;
  companyLanguage?: string | null;
}): "en" | "ar" | "de" {
  const customer = input.customerLanguage?.trim();
  if (customer) return normalizeWhatsAppNotificationLanguage(customer);
  const company = input.companyLanguage?.trim();
  if (company) return normalizeWhatsAppNotificationLanguage(company);
  return "en";
}

export function resolveTemplateId(
  template: WhatsAppTemplateDefinition,
  languageCode: string,
): string {
  const normalized = normalizeWhatsAppNotificationLanguage(languageCode);
  return template.templateIds[normalized] ?? template.templateIds.en ?? template.key;
}

export function bookingTemplateParametersResolved(parameters: string[]): boolean {
  return parameters.length > 0 && parameters.every((value) => {
    const text = value.trim();
    return text.length > 0 && !text.includes("{{") && !text.includes("}}");
  });
}

const BOOKING_LOCAL_BODIES: Record<string, Record<"en" | "ar" | "de", string>> = {
  appointment_created: {
    en: "Hello {{customerName}}, this confirms your {{service}} appointment with {{companyName}}. The appointment is scheduled for {{date}} at {{time}}. The appointment location is {{location}}. Your booking reference is {{bookingReference}}. Please keep this reference for any later change.",
    ar: "مرحباً {{customerName}}، نؤكد موعد {{service}} لدى {{companyName}}. الموعد يوم {{date}} الساعة {{time}}. موقع الموعد هو {{location}}. رقم الحجز هو {{bookingReference}}. يرجى الاحتفاظ بهذا الرقم عند أي تعديل لاحق.",
    de: "Hallo {{customerName}}, hiermit bestätigen wir Ihren Termin für {{service}} bei {{companyName}}. Der Termin ist am {{date}} um {{time}}. Der Terminort ist {{location}}. Ihre Buchungsnummer ist {{bookingReference}}. Bitte bewahren Sie diese Nummer für spätere Änderungen auf.",
  },
  appointment_updated: {
    en: "Hello {{customerName}}, your {{service}} appointment with {{companyName}} has been rescheduled. The new appointment is on {{date}} at {{time}}. The appointment location is {{location}}. Your booking reference is {{bookingReference}}. Please keep this reference for any later change.",
    ar: "مرحباً {{customerName}}، تم تغيير موعد {{service}} لدى {{companyName}}. الموعد الجديد يوم {{date}} الساعة {{time}}. موقع الموعد هو {{location}}. رقم الحجز هو {{bookingReference}}. يرجى الاحتفاظ بهذا الرقم عند أي تعديل لاحق.",
    de: "Hallo {{customerName}}, Ihr Termin für {{service}} bei {{companyName}} wurde verschoben. Der neue Termin ist am {{date}} um {{time}}. Der Terminort ist {{location}}. Ihre Buchungsnummer ist {{bookingReference}}. Bitte bewahren Sie diese Nummer für spätere Änderungen auf.",
  },
  appointment_cancelled: {
    en: "Hello {{customerName}}, your {{service}} appointment with {{companyName}} on {{date}} at {{time}} has been cancelled. The appointment location was {{location}}. Your booking reference is {{bookingReference}}. Please contact us if you need to book another appointment.",
    ar: "مرحباً {{customerName}}، تم إلغاء موعد {{service}} لدى {{companyName}} يوم {{date}} الساعة {{time}}. موقع الموعد كان {{location}}. رقم الحجز هو {{bookingReference}}. يرجى التواصل معنا إذا رغبت في حجز موعد آخر.",
    de: "Hallo {{customerName}}, Ihr Termin für {{service}} bei {{companyName}} am {{date}} um {{time}} wurde storniert. Der Terminort war {{location}}. Ihre Buchungsnummer ist {{bookingReference}}. Bitte kontaktieren Sie uns, wenn Sie einen neuen Termin benötigen.",
  },
};

function renderNamedBody(body: string, params: Record<string, string>): string {
  return body.replace(/\{\{\s*([a-zA-Z]+)\s*\}\}/g, (_all, key: string) => params[key] ?? "");
}

export function renderWhatsAppFromRegistry(
  event: string,
  params: Record<string, string>,
  languageCode: string,
  render: WhatsAppRenderFn,
): RenderedWhatsAppMessage {
  const template = resolveWhatsAppTemplate(event);
  const bodyParameters = template.parameterKeys.map((key) => params[key] ?? "");
  const language = normalizeWhatsAppNotificationLanguage(languageCode);
  const localBody = BOOKING_LOCAL_BODIES[event]?.[language];
  return {
    templateKey: template.key,
    templateId: resolveTemplateId(template, languageCode),
    languageCode: metaLanguageCodeForNotification(languageCode),
    bodyParameters,
    fallbackText: localBody ? renderNamedBody(localBody, params) : render(template.bodyKey, params),
  };
}
