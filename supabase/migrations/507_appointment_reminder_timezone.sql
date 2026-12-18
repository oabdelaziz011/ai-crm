-- 507 — company reminder time zone mode, detection source, and timestamp.
alter table public.appointment_reminder_settings
  add column if not exists timezone_mode text not null default 'manual';

alter table public.appointment_reminder_settings
  drop constraint if exists appointment_reminder_settings_timezone_mode_check;

alter table public.appointment_reminder_settings
  add constraint appointment_reminder_settings_timezone_mode_check
  check (timezone_mode in ('automatic', 'manual'));

alter table public.appointment_reminder_settings
  add column if not exists timezone_detection_source text;

alter table public.appointment_reminder_settings
  add column if not exists timezone_detected_at timestamptz;

-- Existing saved zones stay manual so automatic detection cannot overwrite them.
update public.appointment_reminder_settings
set timezone_mode = 'manual'
where timezone_mode is null
   or timezone_mode not in ('automatic', 'manual');
