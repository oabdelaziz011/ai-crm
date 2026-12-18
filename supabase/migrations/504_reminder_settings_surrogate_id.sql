-- 504 — first-party query builder expects an id column on upserted rows.
alter table public.appointment_reminder_settings
  add column if not exists id uuid not null default gen_random_uuid();

alter table public.whatsapp_business_profile_snapshots
  add column if not exists id uuid not null default gen_random_uuid();

create unique index if not exists appointment_reminder_settings_id_uidx
  on public.appointment_reminder_settings (id);

create unique index if not exists whatsapp_business_profile_snapshots_id_uidx
  on public.whatsapp_business_profile_snapshots (id);
