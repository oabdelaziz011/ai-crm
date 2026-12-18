-- Align booking notification master templates with the Meta names used by workflows.
-- Does not modify existing approved appointment reminder templates.

update public.whatsapp_master_templates
set status = 'retired', updated_at = now()
where purpose_key in (
  'booking_confirmation_en', 'booking_confirmation_ar', 'booking_confirmation_de',
  'booking_rescheduled_en', 'booking_rescheduled_ar', 'booking_rescheduled_de',
  'booking_cancelled_en', 'booking_cancelled_ar', 'booking_cancelled_de'
)
and status = 'active';

insert into public.whatsapp_master_templates (
  purpose_key, language_code, meta_template_name, category, meta_body, local_body, variable_keys, version, status
) values
(
  'booking_confirmation_en', 'en_US', 'booking_confirmation', 'UTILITY',
  'Hello {{1}}, your {{2}} appointment with {{3}} is confirmed for {{4}} at {{5}}. Location: {{6}}. Booking reference: {{7}}.',
  'Hello {{customer_name}}, your {{service_name}} appointment with {{company_name}} is confirmed for {{appointment_date}} at {{appointment_time}}. Location: {{appointment_location}}. Booking reference: {{booking_reference}}.',
  array['customer_name','service_name','company_name','appointment_date','appointment_time','appointment_location','booking_reference'],
  2, 'active'
),
(
  'booking_confirmation_ar', 'ar', 'booking_confirmation_ar', 'UTILITY',
  'مرحباً {{1}}، تم تأكيد موعد {{2}} لدى {{3}} يوم {{4}} الساعة {{5}}. الموقع: {{6}}. رقم الحجز: {{7}}.',
  'مرحباً {{customer_name}}، تم تأكيد موعد {{service_name}} لدى {{company_name}} يوم {{appointment_date}} الساعة {{appointment_time}}. الموقع: {{appointment_location}}. رقم الحجز: {{booking_reference}}.',
  array['customer_name','service_name','company_name','appointment_date','appointment_time','appointment_location','booking_reference'],
  2, 'active'
),
(
  'booking_confirmation_de', 'de', 'booking_confirmation_de', 'UTILITY',
  'Hallo {{1}}, Ihr Termin für {{2}} bei {{3}} ist bestätigt für {{4}} um {{5}}. Ort: {{6}}. Buchungsnummer: {{7}}.',
  'Hallo {{customer_name}}, Ihr Termin für {{service_name}} bei {{company_name}} ist bestätigt für {{appointment_date}} um {{appointment_time}}. Ort: {{appointment_location}}. Buchungsnummer: {{booking_reference}}.',
  array['customer_name','service_name','company_name','appointment_date','appointment_time','appointment_location','booking_reference'],
  2, 'active'
),
(
  'booking_reschedule_en', 'en_US', 'booking_reschedule', 'UTILITY',
  'Hello {{1}}, your {{2}} appointment with {{3}} has been rescheduled to {{4}} at {{5}}. Location: {{6}}. Booking reference: {{7}}.',
  'Hello {{customer_name}}, your {{service_name}} appointment with {{company_name}} has been rescheduled to {{appointment_date}} at {{appointment_time}}. Location: {{appointment_location}}. Booking reference: {{booking_reference}}.',
  array['customer_name','service_name','company_name','appointment_date','appointment_time','appointment_location','booking_reference'],
  1, 'active'
),
(
  'booking_reschedule_ar', 'ar', 'booking_reschedule_ar', 'UTILITY',
  'مرحباً {{1}}، تم تغيير موعد {{2}} لدى {{3}} إلى يوم {{4}} الساعة {{5}}. الموقع: {{6}}. رقم الحجز: {{7}}.',
  'مرحباً {{customer_name}}، تم تغيير موعد {{service_name}} لدى {{company_name}} إلى يوم {{appointment_date}} الساعة {{appointment_time}}. الموقع: {{appointment_location}}. رقم الحجز: {{booking_reference}}.',
  array['customer_name','service_name','company_name','appointment_date','appointment_time','appointment_location','booking_reference'],
  1, 'active'
),
(
  'booking_reschedule_de', 'de', 'booking_reschedule_de', 'UTILITY',
  'Hallo {{1}}, Ihr Termin für {{2}} bei {{3}} wurde auf {{4}} um {{5}} verschoben. Ort: {{6}}. Buchungsnummer: {{7}}.',
  'Hallo {{customer_name}}, Ihr Termin für {{service_name}} bei {{company_name}} wurde auf {{appointment_date}} um {{appointment_time}} verschoben. Ort: {{appointment_location}}. Buchungsnummer: {{booking_reference}}.',
  array['customer_name','service_name','company_name','appointment_date','appointment_time','appointment_location','booking_reference'],
  1, 'active'
),
(
  'booking_cancellation_en', 'en_US', 'booking_cancellation', 'UTILITY',
  'Hello {{1}}, your {{2}} appointment with {{3}} on {{4}} at {{5}} has been cancelled. Location: {{6}}. Booking reference: {{7}}.',
  'Hello {{customer_name}}, your {{service_name}} appointment with {{company_name}} on {{appointment_date}} at {{appointment_time}} has been cancelled. Location: {{appointment_location}}. Booking reference: {{booking_reference}}.',
  array['customer_name','service_name','company_name','appointment_date','appointment_time','appointment_location','booking_reference'],
  1, 'active'
),
(
  'booking_cancellation_ar', 'ar', 'booking_cancellation_ar', 'UTILITY',
  'مرحباً {{1}}، تم إلغاء موعد {{2}} لدى {{3}} يوم {{4}} الساعة {{5}}. الموقع: {{6}}. رقم الحجز: {{7}}.',
  'مرحباً {{customer_name}}، تم إلغاء موعد {{service_name}} لدى {{company_name}} يوم {{appointment_date}} الساعة {{appointment_time}}. الموقع: {{appointment_location}}. رقم الحجز: {{booking_reference}}.',
  array['customer_name','service_name','company_name','appointment_date','appointment_time','appointment_location','booking_reference'],
  1, 'active'
),
(
  'booking_cancellation_de', 'de', 'booking_cancellation_de', 'UTILITY',
  'Hallo {{1}}, Ihr Termin für {{2}} bei {{3}} am {{4}} um {{5}} wurde storniert. Ort: {{6}}. Buchungsnummer: {{7}}.',
  'Hallo {{customer_name}}, Ihr Termin für {{service_name}} bei {{company_name}} am {{appointment_date}} um {{appointment_time}} wurde storniert. Ort: {{appointment_location}}. Buchungsnummer: {{booking_reference}}.',
  array['customer_name','service_name','company_name','appointment_date','appointment_time','appointment_location','booking_reference'],
  1, 'active'
)
on conflict (purpose_key, language_code, version) do nothing;

-- Local rows that were never submitted can be renamed. Approved Meta templates are untouched.
update public.company_whatsapp_templates
set purpose_key = replace(purpose_key, 'booking_rescheduled_', 'booking_reschedule_'),
    meta_template_name = replace(meta_template_name, 'booking_rescheduled', 'booking_reschedule'),
    updated_at = now()
where purpose_key like 'booking_rescheduled_%'
  and meta_status = 'NOT_CREATED'
  and coalesce(meta_template_id, '') = '';

update public.company_whatsapp_templates
set purpose_key = replace(purpose_key, 'booking_cancelled_', 'booking_cancellation_'),
    meta_template_name = replace(meta_template_name, 'booking_cancelled', 'booking_cancellation'),
    updated_at = now()
where purpose_key like 'booking_cancelled_%'
  and meta_status = 'NOT_CREATED'
  and coalesce(meta_template_id, '') = '';
