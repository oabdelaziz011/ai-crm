-- Controlled appointment-reminder test-send tracking.
-- Does not enable production sending. Does not change credentials or WABA data.

alter table public.appointment_reminder_attempts
  drop constraint if exists appointment_reminder_attempts_status_check;

alter table public.appointment_reminder_attempts
  add constraint appointment_reminder_attempts_status_check
  check (status in (
    'pending',
    'sent',
    'delivered',
    'failed',
    'blocked',
    'unavailable',
    'skipped',
    'dead_letter'
  ));

alter table public.appointment_reminder_attempts
  add column if not exists delivery_status text,
  add column if not exists delivery_updated_at timestamptz,
  add column if not exists recipient_hash text,
  add column if not exists language_code text,
  add column if not exists is_test boolean not null default false;

comment on column public.appointment_reminder_attempts.is_test is
  'True for controlled reminder test-sends. Production reminder jobs remain false.';

alter table public.appointment_reminder_settings
  add column if not exists test_last_sent_at timestamptz,
  add column if not exists test_last_message_id text,
  add column if not exists test_last_status text,
  add column if not exists test_last_language text,
  add column if not exists test_last_error text;

create index if not exists idx_appointment_reminder_attempts_provider_message
  on public.appointment_reminder_attempts (company_id, provider_message_id)
  where provider_message_id is not null;
