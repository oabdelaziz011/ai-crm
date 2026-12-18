-- 503 — WhatsApp business profile snapshots and configurable appointment reminders.
-- Additive. Does not change Meta credentials, active WhatsApp provider, or send existing reminders.

create table if not exists public.whatsapp_business_profile_snapshots (
  company_id uuid not null references public.companies(id) on delete cascade,
  provider text not null check (provider in ('meta_cloud', 'evolution_api')),
  profile jsonb not null default '{}'::jsonb,
  provider_confirmed boolean not null default false,
  synced_at timestamptz,
  last_error text,
  updated_at timestamptz not null default now(),
  primary key (company_id, provider)
);

alter table public.whatsapp_business_profile_snapshots enable row level security;

drop policy if exists wa_profile_snapshots_select on public.whatsapp_business_profile_snapshots;
create policy wa_profile_snapshots_select on public.whatsapp_business_profile_snapshots
  for select
  using (
    auth.role() = 'authenticated'
    and (public.is_super_admin() or company_id = public.current_company_id())
  );

create table if not exists public.appointment_reminder_settings (
  company_id uuid primary key references public.companies(id) on delete cascade,
  enabled boolean not null default false,
  timezone text not null default 'UTC',
  language text not null default 'en' check (language in ('en', 'ar')),
  primary_channel text not null default 'whatsapp'
    check (primary_channel in ('whatsapp', 'email', 'sms', 'original')),
  fallback_channel text
    check (fallback_channel is null or fallback_channel in ('whatsapp', 'email', 'sms', 'original')),
  quiet_hours_start time,
  quiet_hours_end time,
  retry_max integer not null default 3 check (retry_max between 0 and 10),
  retry_backoff_minutes integer not null default 15 check (retry_backoff_minutes between 1 and 1440),
  cancel_on_booking_cancel boolean not null default true,
  reminders jsonb not null default '[{"amount":24,"unit":"hours"},{"amount":2,"unit":"hours"}]'::jsonb,
  template_en text not null default 'Hello {{customer_name}}, this is a reminder for {{service_name}} on {{appointment_date}} at {{appointment_time}} with {{company_name}}. Reference {{booking_reference}}.',
  template_ar text not null default 'مرحباً {{customer_name}}، هذا تذكير بموعد {{service_name}} يوم {{appointment_date}} الساعة {{appointment_time}} لدى {{company_name}}. المرجع {{booking_reference}}.',
  whatsapp_template_name text not null default 'appointment_reminder',
  whatsapp_template_name_ar text not null default 'appointment_reminder_ar',
  updated_at timestamptz not null default now(),
  updated_by uuid
);

alter table public.appointment_reminder_settings enable row level security;

drop policy if exists appointment_reminder_settings_select on public.appointment_reminder_settings;
create policy appointment_reminder_settings_select on public.appointment_reminder_settings
  for select
  using (
    auth.role() = 'authenticated'
    and (public.is_super_admin() or company_id = public.current_company_id())
  );

drop policy if exists appointment_reminder_settings_write on public.appointment_reminder_settings;
create policy appointment_reminder_settings_write on public.appointment_reminder_settings
  for all
  using (
    auth.role() = 'authenticated'
    and (
      public.is_super_admin()
      or (
        company_id = public.current_company_id()
        and (
          public.user_has_permission('scheduling.edit')
          or public.user_has_permission('settings.edit')
        )
      )
    )
  )
  with check (
    auth.role() = 'authenticated'
    and (
      public.is_super_admin()
      or (
        company_id = public.current_company_id()
        and (
          public.user_has_permission('scheduling.edit')
          or public.user_has_permission('settings.edit')
        )
      )
    )
  );

create table if not exists public.appointment_reminder_attempts (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  schedule_id uuid references public.communication_reminder_schedules(id) on delete set null,
  booking_id uuid,
  channel text not null,
  status text not null check (status in ('sent', 'failed', 'blocked', 'unavailable', 'skipped')),
  provider text,
  provider_message_id text,
  error_code text,
  error_message text,
  attempt_no integer not null default 1,
  idempotency_key text not null,
  created_at timestamptz not null default now(),
  unique (company_id, idempotency_key)
);

create index if not exists idx_appointment_reminder_attempts_company_created
  on public.appointment_reminder_attempts (company_id, created_at desc);

alter table public.appointment_reminder_attempts enable row level security;

drop policy if exists appointment_reminder_attempts_select on public.appointment_reminder_attempts;
create policy appointment_reminder_attempts_select on public.appointment_reminder_attempts
  for select
  using (
    auth.role() = 'authenticated'
    and (public.is_super_admin() or company_id = public.current_company_id())
  );

alter table public.communication_reminder_schedules
  drop constraint if exists communication_reminder_schedules_offset_type_check;
alter table public.communication_reminder_schedules
  add constraint communication_reminder_schedules_offset_type_check
  check (
    offset_type in (
      '24h_before', '3h_before', '1h_before', '30m_before',
      'after_appointment', 'follow_up', 'birthday', 'recurring', 'custom'
    )
  );

alter table public.communication_reminder_schedules
  drop constraint if exists communication_reminder_schedules_status_check;
alter table public.communication_reminder_schedules
  add constraint communication_reminder_schedules_status_check
  check (status in ('pending', 'processing', 'sent', 'cancelled', 'failed', 'unavailable'));

create unique index if not exists idx_comm_reminder_schedules_pending_idempotent
  on public.communication_reminder_schedules (
    company_id, reference_type, reference_id, offset_type, channel, scheduled_at
  )
  where status in ('pending', 'processing');
