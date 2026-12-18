-- 505 — appointment reminders support English, Arabic, and German.
alter table public.appointment_reminder_settings
  drop constraint if exists appointment_reminder_settings_language_check;

alter table public.appointment_reminder_settings
  add constraint appointment_reminder_settings_language_check
  check (language in ('en', 'ar', 'de'));

alter table public.appointment_reminder_settings
  add column if not exists template_de text not null default 'Hallo {{customer_name}}, dies ist eine Erinnerung an {{service_name}} am {{appointment_date}} um {{appointment_time}} bei {{company_name}}. Ort: {{appointment_location}}. Referenz {{booking_reference}}.';

alter table public.appointment_reminder_settings
  add column if not exists whatsapp_template_name_de text not null default 'appointment_reminder_de';
