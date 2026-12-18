/** ValueOR master WhatsApp templates. Approval always belongs to a tenant WABA. */

export const WHATSAPP_TEMPLATE_VARIABLES = [
  "customer_name",
  "company_name",
  "service_name",
  "appointment_date",
  "appointment_time",
  "appointment_location",
  "booking_reference",
] as const;

export type WhatsAppTemplateVariable = (typeof WHATSAPP_TEMPLATE_VARIABLES)[number];

export type WhatsAppMasterLanguage = "en_US" | "ar" | "de";

export type WhatsAppMasterTemplate = {
  purposeKey: string;
  languageCode: WhatsAppMasterLanguage;
  metaTemplateName: string;
  category: "UTILITY";
  metaBody: string;
  localBody: string;
  variableKeys: WhatsAppTemplateVariable[];
  version: number;
  requiredForReminders: boolean;
};

const REMINDER_VARS: WhatsAppTemplateVariable[] = [
  "customer_name",
  "service_name",
  "appointment_date",
  "appointment_time",
  "company_name",
  "appointment_location",
  "booking_reference",
];

const BOOKING_VARS: WhatsAppTemplateVariable[] = [
  "customer_name",
  "service_name",
  "company_name",
  "appointment_date",
  "appointment_time",
  "appointment_location",
  "booking_reference",
];

export const WHATSAPP_MASTER_TEMPLATES: WhatsAppMasterTemplate[] = [
  {
    purposeKey: "appointment_reminder_en",
    languageCode: "en_US",
    metaTemplateName: "appointment_reminder",
    category: "UTILITY",
    metaBody:
      "Hello {{1}}, this is a reminder for {{2}} on {{3}} at {{4}} with {{5}}. Location: {{6}}. Reference {{7}}. Please arrive a few minutes early.",
    localBody:
      "Hello {{customer_name}}, this is a reminder for {{service_name}} on {{appointment_date}} at {{appointment_time}} with {{company_name}}. Location: {{appointment_location}}. Reference {{booking_reference}}.",
    variableKeys: REMINDER_VARS,
    version: 1,
    requiredForReminders: true,
  },
  {
    purposeKey: "appointment_reminder_ar",
    languageCode: "ar",
    metaTemplateName: "appointment_reminder_ar",
    category: "UTILITY",
    metaBody:
      "مرحبا {{1}}، نذكرك بموعدك القادم لخدمة {{2}} بتاريخ {{3}} في تمام الساعة {{4}} لدى {{5}}. عنوان الموعد هو {{6}}. رقم الحجز المرجعي هو {{7}}. يرجى الحضور قبل الموعد بعدة دقائق.",
    localBody:
      "مرحباً {{customer_name}}، هذا تذكير بموعد {{service_name}} يوم {{appointment_date}} الساعة {{appointment_time}} لدى {{company_name}}. الموقع: {{appointment_location}}. المرجع {{booking_reference}}.",
    variableKeys: REMINDER_VARS,
    version: 1,
    requiredForReminders: true,
  },
  {
    purposeKey: "appointment_reminder_de",
    languageCode: "de",
    metaTemplateName: "appointment_reminder_de",
    category: "UTILITY",
    metaBody:
      "Hallo {{1}}, dies ist eine Erinnerung an {{2}} am {{3}} um {{4}} bei {{5}}. Ort: {{6}}. Referenz {{7}}. Bitte kommen Sie einige Minuten frueher.",
    localBody:
      "Hallo {{customer_name}}, dies ist eine Erinnerung an {{service_name}} am {{appointment_date}} um {{appointment_time}} bei {{company_name}}. Ort: {{appointment_location}}. Referenz {{booking_reference}}.",
    variableKeys: REMINDER_VARS,
    version: 1,
    requiredForReminders: true,
  },
  {
    purposeKey: "booking_confirmation_en",
    languageCode: "en_US",
    metaTemplateName: "booking_confirmation",
    category: "UTILITY",
    metaBody:
      "Hello {{1}}, this confirms your {{2}} appointment with {{3}}. The appointment is scheduled for {{4}} at {{5}}. The appointment location is {{6}}. Your booking reference is {{7}}. Please keep this reference for any later change.",
    localBody:
      "Hello {{customer_name}}, this confirms your {{service_name}} appointment with {{company_name}}. The appointment is scheduled for {{appointment_date}} at {{appointment_time}}. The appointment location is {{appointment_location}}. Your booking reference is {{booking_reference}}. Please keep this reference for any later change.",
    variableKeys: BOOKING_VARS,
    version: 3,
    requiredForReminders: false,
  },
  {
    purposeKey: "booking_confirmation_ar",
    languageCode: "ar",
    metaTemplateName: "booking_confirmation_ar",
    category: "UTILITY",
    metaBody:
      "مرحباً {{1}}، نؤكد موعد {{2}} لدى {{3}}. الموعد يوم {{4}} الساعة {{5}}. موقع الموعد هو {{6}}. رقم الحجز هو {{7}}. يرجى الاحتفاظ بهذا الرقم عند أي تعديل لاحق.",
    localBody:
      "مرحباً {{customer_name}}، نؤكد موعد {{service_name}} لدى {{company_name}}. الموعد يوم {{appointment_date}} الساعة {{appointment_time}}. موقع الموعد هو {{appointment_location}}. رقم الحجز هو {{booking_reference}}. يرجى الاحتفاظ بهذا الرقم عند أي تعديل لاحق.",
    variableKeys: BOOKING_VARS,
    version: 3,
    requiredForReminders: false,
  },
  {
    purposeKey: "booking_confirmation_de",
    languageCode: "de",
    metaTemplateName: "booking_confirmation_de",
    category: "UTILITY",
    metaBody:
      "Hallo {{1}}, hiermit bestätigen wir Ihren Termin für {{2}} bei {{3}}. Der Termin ist am {{4}} um {{5}}. Der Terminort ist {{6}}. Ihre Buchungsnummer ist {{7}}. Bitte bewahren Sie diese Nummer für spätere Änderungen auf.",
    localBody:
      "Hallo {{customer_name}}, hiermit bestätigen wir Ihren Termin für {{service_name}} bei {{company_name}}. Der Termin ist am {{appointment_date}} um {{appointment_time}}. Der Terminort ist {{appointment_location}}. Ihre Buchungsnummer ist {{booking_reference}}. Bitte bewahren Sie diese Nummer für spätere Änderungen auf.",
    variableKeys: BOOKING_VARS,
    version: 3,
    requiredForReminders: false,
  },
  {
    purposeKey: "booking_reschedule_en",
    languageCode: "en_US",
    metaTemplateName: "booking_reschedule",
    category: "UTILITY",
    metaBody:
      "Hello {{1}}, your {{2}} appointment with {{3}} has been rescheduled. The new appointment is on {{4}} at {{5}}. The appointment location is {{6}}. Your booking reference is {{7}}. Please keep this reference for any later change.",
    localBody:
      "Hello {{customer_name}}, your {{service_name}} appointment with {{company_name}} has been rescheduled. The new appointment is on {{appointment_date}} at {{appointment_time}}. The appointment location is {{appointment_location}}. Your booking reference is {{booking_reference}}. Please keep this reference for any later change.",
    variableKeys: BOOKING_VARS,
    version: 2,
    requiredForReminders: false,
  },
  {
    purposeKey: "booking_reschedule_ar",
    languageCode: "ar",
    metaTemplateName: "booking_reschedule_ar",
    category: "UTILITY",
    metaBody:
      "مرحباً {{1}}، تم تغيير موعد {{2}} لدى {{3}}. الموعد الجديد يوم {{4}} الساعة {{5}}. موقع الموعد هو {{6}}. رقم الحجز هو {{7}}. يرجى الاحتفاظ بهذا الرقم عند أي تعديل لاحق.",
    localBody:
      "مرحباً {{customer_name}}، تم تغيير موعد {{service_name}} لدى {{company_name}}. الموعد الجديد يوم {{appointment_date}} الساعة {{appointment_time}}. موقع الموعد هو {{appointment_location}}. رقم الحجز هو {{booking_reference}}. يرجى الاحتفاظ بهذا الرقم عند أي تعديل لاحق.",
    variableKeys: BOOKING_VARS,
    version: 2,
    requiredForReminders: false,
  },
  {
    purposeKey: "booking_reschedule_de",
    languageCode: "de",
    metaTemplateName: "booking_reschedule_de",
    category: "UTILITY",
    metaBody:
      "Hallo {{1}}, Ihr Termin für {{2}} bei {{3}} wurde verschoben. Der neue Termin ist am {{4}} um {{5}}. Der Terminort ist {{6}}. Ihre Buchungsnummer ist {{7}}. Bitte bewahren Sie diese Nummer für spätere Änderungen auf.",
    localBody:
      "Hallo {{customer_name}}, Ihr Termin für {{service_name}} bei {{company_name}} wurde verschoben. Der neue Termin ist am {{appointment_date}} um {{appointment_time}}. Der Terminort ist {{appointment_location}}. Ihre Buchungsnummer ist {{booking_reference}}. Bitte bewahren Sie diese Nummer für spätere Änderungen auf.",
    variableKeys: BOOKING_VARS,
    version: 2,
    requiredForReminders: false,
  },
  {
    purposeKey: "booking_cancellation_en",
    languageCode: "en_US",
    metaTemplateName: "booking_cancellation",
    category: "UTILITY",
    metaBody:
      "Hello {{1}}, your {{2}} appointment with {{3}} on {{4}} at {{5}} has been cancelled. The appointment location was {{6}}. Your booking reference is {{7}}. Please contact us if you need to book another appointment.",
    localBody:
      "Hello {{customer_name}}, your {{service_name}} appointment with {{company_name}} on {{appointment_date}} at {{appointment_time}} has been cancelled. The appointment location was {{appointment_location}}. Your booking reference is {{booking_reference}}. Please contact us if you need to book another appointment.",
    variableKeys: BOOKING_VARS,
    version: 2,
    requiredForReminders: false,
  },
  {
    purposeKey: "booking_cancellation_ar",
    languageCode: "ar",
    metaTemplateName: "booking_cancellation_ar",
    category: "UTILITY",
    metaBody:
      "مرحباً {{1}}، تم إلغاء موعد {{2}} لدى {{3}} يوم {{4}} الساعة {{5}}. موقع الموعد كان {{6}}. رقم الحجز هو {{7}}. يرجى التواصل معنا إذا رغبت في حجز موعد آخر.",
    localBody:
      "مرحباً {{customer_name}}، تم إلغاء موعد {{service_name}} لدى {{company_name}} يوم {{appointment_date}} الساعة {{appointment_time}}. موقع الموعد كان {{appointment_location}}. رقم الحجز هو {{booking_reference}}. يرجى التواصل معنا إذا رغبت في حجز موعد آخر.",
    variableKeys: BOOKING_VARS,
    version: 2,
    requiredForReminders: false,
  },
  {
    purposeKey: "booking_cancellation_de",
    languageCode: "de",
    metaTemplateName: "booking_cancellation_de",
    category: "UTILITY",
    metaBody:
      "Hallo {{1}}, Ihr Termin für {{2}} bei {{3}} am {{4}} um {{5}} wurde storniert. Der Terminort war {{6}}. Ihre Buchungsnummer ist {{7}}. Bitte kontaktieren Sie uns, wenn Sie einen neuen Termin benötigen.",
    localBody:
      "Hallo {{customer_name}}, Ihr Termin für {{service_name}} bei {{company_name}} am {{appointment_date}} um {{appointment_time}} wurde storniert. Der Terminort war {{appointment_location}}. Ihre Buchungsnummer ist {{booking_reference}}. Bitte kontaktieren Sie uns, wenn Sie einen neuen Termin benötigen.",
    variableKeys: BOOKING_VARS,
    version: 2,
    requiredForReminders: false,
  },
];

export const REQUIRED_ONBOARDING_TEMPLATES = WHATSAPP_MASTER_TEMPLATES;
export const REQUIRED_REMINDER_TEMPLATES = WHATSAPP_MASTER_TEMPLATES.filter((row) => row.requiredForReminders);

export function masterTemplateExamples(template: WhatsAppMasterTemplate): string[] {
  const samples: Record<WhatsAppTemplateVariable, string> = {
    customer_name: "Amina",
    company_name: "ValueOR Clinic",
    service_name: "Consultation",
    appointment_date: "2026-12-20",
    appointment_time: "10:00",
    appointment_location: "Main branch",
    booking_reference: "BK-000123",
  };
  return template.variableKeys.map((key) => samples[key]);
}

export function findMasterTemplate(purposeKey: string, languageCode: string): WhatsAppMasterTemplate | null {
  return (
    WHATSAPP_MASTER_TEMPLATES.find(
      (row) => row.purposeKey === purposeKey && row.languageCode === languageCode,
    ) ?? null
  );
}
