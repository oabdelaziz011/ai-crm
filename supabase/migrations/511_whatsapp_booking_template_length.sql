-- Lengthen booking utility templates so Meta accepts seven variables.
-- Reminder templates and tenant approval rows are not modified.

update public.whatsapp_master_templates
set status = 'retired', updated_at = now()
where purpose_key in (
  'booking_confirmation_en', 'booking_confirmation_ar', 'booking_confirmation_de',
  'booking_reschedule_en', 'booking_reschedule_ar', 'booking_reschedule_de',
  'booking_cancellation_en', 'booking_cancellation_ar', 'booking_cancellation_de'
)
and status = 'active';

insert into public.whatsapp_master_templates (
  purpose_key, language_code, meta_template_name, category, meta_body, local_body, variable_keys, version, status
) values
(
  'booking_confirmation_en', 'en_US', 'booking_confirmation', 'UTILITY',
  'Hello {{1}}, this confirms your {{2}} appointment with {{3}}. The appointment is scheduled for {{4}} at {{5}}. The appointment location is {{6}}. Your booking reference is {{7}}. Please keep this reference for any later change.',
  'Hello {{customer_name}}, this confirms your {{service_name}} appointment with {{company_name}}. The appointment is scheduled for {{appointment_date}} at {{appointment_time}}. The appointment location is {{appointment_location}}. Your booking reference is {{booking_reference}}. Please keep this reference for any later change.',
  array['customer_name','service_name','company_name','appointment_date','appointment_time','appointment_location','booking_reference'],
  3, 'active'
),
(
  'booking_confirmation_ar', 'ar', 'booking_confirmation_ar', 'UTILITY',
  'مرحباً {{1}}، نؤكد موعد {{2}} لدى {{3}}. الموعد يوم {{4}} الساعة {{5}}. موقع الموعد هو {{6}}. رقم الحجز هو {{7}}. يرجى الاحتفاظ بهذا الرقم عند أي تعديل لاحق.',
  'مرحباً {{customer_name}}، نؤكد موعد {{service_name}} لدى {{company_name}}. الموعد يوم {{appointment_date}} الساعة {{appointment_time}}. موقع الموعد هو {{appointment_location}}. رقم الحجز هو {{booking_reference}}. يرجى الاحتفاظ بهذا الرقم عند أي تعديل لاحق.',
  array['customer_name','service_name','company_name','appointment_date','appointment_time','appointment_location','booking_reference'],
  3, 'active'
),
(
  'booking_confirmation_de', 'de', 'booking_confirmation_de', 'UTILITY',
  'Hallo {{1}}, hiermit bestätigen wir Ihren Termin für {{2}} bei {{3}}. Der Termin ist am {{4}} um {{5}}. Der Terminort ist {{6}}. Ihre Buchungsnummer ist {{7}}. Bitte bewahren Sie diese Nummer für spätere Änderungen auf.',
  'Hallo {{customer_name}}, hiermit bestätigen wir Ihren Termin für {{service_name}} bei {{company_name}}. Der Termin ist am {{appointment_date}} um {{appointment_time}}. Der Terminort ist {{appointment_location}}. Ihre Buchungsnummer ist {{booking_reference}}. Bitte bewahren Sie diese Nummer für spätere Änderungen auf.',
  array['customer_name','service_name','company_name','appointment_date','appointment_time','appointment_location','booking_reference'],
  3, 'active'
),
(
  'booking_reschedule_en', 'en_US', 'booking_reschedule', 'UTILITY',
  'Hello {{1}}, your {{2}} appointment with {{3}} has been rescheduled. The new appointment is on {{4}} at {{5}}. The appointment location is {{6}}. Your booking reference is {{7}}. Please keep this reference for any later change.',
  'Hello {{customer_name}}, your {{service_name}} appointment with {{company_name}} has been rescheduled. The new appointment is on {{appointment_date}} at {{appointment_time}}. The appointment location is {{appointment_location}}. Your booking reference is {{booking_reference}}. Please keep this reference for any later change.',
  array['customer_name','service_name','company_name','appointment_date','appointment_time','appointment_location','booking_reference'],
  2, 'active'
),
(
  'booking_reschedule_ar', 'ar', 'booking_reschedule_ar', 'UTILITY',
  'مرحباً {{1}}، تم تغيير موعد {{2}} لدى {{3}}. الموعد الجديد يوم {{4}} الساعة {{5}}. موقع الموعد هو {{6}}. رقم الحجز هو {{7}}. يرجى الاحتفاظ بهذا الرقم عند أي تعديل لاحق.',
  'مرحباً {{customer_name}}، تم تغيير موعد {{service_name}} لدى {{company_name}}. الموعد الجديد يوم {{appointment_date}} الساعة {{appointment_time}}. موقع الموعد هو {{appointment_location}}. رقم الحجز هو {{booking_reference}}. يرجى الاحتفاظ بهذا الرقم عند أي تعديل لاحق.',
  array['customer_name','service_name','company_name','appointment_date','appointment_time','appointment_location','booking_reference'],
  2, 'active'
),
(
  'booking_reschedule_de', 'de', 'booking_reschedule_de', 'UTILITY',
  'Hallo {{1}}, Ihr Termin für {{2}} bei {{3}} wurde verschoben. Der neue Termin ist am {{4}} um {{5}}. Der Terminort ist {{6}}. Ihre Buchungsnummer ist {{7}}. Bitte bewahren Sie diese Nummer für spätere Änderungen auf.',
  'Hallo {{customer_name}}, Ihr Termin für {{service_name}} bei {{company_name}} wurde verschoben. Der neue Termin ist am {{appointment_date}} um {{appointment_time}}. Der Terminort ist {{appointment_location}}. Ihre Buchungsnummer ist {{booking_reference}}. Bitte bewahren Sie diese Nummer für spätere Änderungen auf.',
  array['customer_name','service_name','company_name','appointment_date','appointment_time','appointment_location','booking_reference'],
  2, 'active'
),
(
  'booking_cancellation_en', 'en_US', 'booking_cancellation', 'UTILITY',
  'Hello {{1}}, your {{2}} appointment with {{3}} on {{4}} at {{5}} has been cancelled. The appointment location was {{6}}. Your booking reference is {{7}}. Please contact us if you need to book another appointment.',
  'Hello {{customer_name}}, your {{service_name}} appointment with {{company_name}} on {{appointment_date}} at {{appointment_time}} has been cancelled. The appointment location was {{appointment_location}}. Your booking reference is {{booking_reference}}. Please contact us if you need to book another appointment.',
  array['customer_name','service_name','company_name','appointment_date','appointment_time','appointment_location','booking_reference'],
  2, 'active'
),
(
  'booking_cancellation_ar', 'ar', 'booking_cancellation_ar', 'UTILITY',
  'مرحباً {{1}}، تم إلغاء موعد {{2}} لدى {{3}} يوم {{4}} الساعة {{5}}. موقع الموعد كان {{6}}. رقم الحجز هو {{7}}. يرجى التواصل معنا إذا رغبت في حجز موعد آخر.',
  'مرحباً {{customer_name}}، تم إلغاء موعد {{service_name}} لدى {{company_name}} يوم {{appointment_date}} الساعة {{appointment_time}}. موقع الموعد كان {{appointment_location}}. رقم الحجز هو {{booking_reference}}. يرجى التواصل معنا إذا رغبت في حجز موعد آخر.',
  array['customer_name','service_name','company_name','appointment_date','appointment_time','appointment_location','booking_reference'],
  2, 'active'
),
(
  'booking_cancellation_de', 'de', 'booking_cancellation_de', 'UTILITY',
  'Hallo {{1}}, Ihr Termin für {{2}} bei {{3}} am {{4}} um {{5}} wurde storniert. Der Terminort war {{6}}. Ihre Buchungsnummer ist {{7}}. Bitte kontaktieren Sie uns, wenn Sie einen neuen Termin benötigen.',
  'Hallo {{customer_name}}, Ihr Termin für {{service_name}} bei {{company_name}} am {{appointment_date}} um {{appointment_time}} wurde storniert. Der Terminort war {{appointment_location}}. Ihre Buchungsnummer ist {{booking_reference}}. Bitte kontaktieren Sie uns, wenn Sie einen neuen Termin benötigen.',
  array['customer_name','service_name','company_name','appointment_date','appointment_time','appointment_location','booking_reference'],
  2, 'active'
)
on conflict (purpose_key, language_code, version) do update
set meta_body = excluded.meta_body,
    local_body = excluded.local_body,
    status = 'active',
    updated_at = now();
