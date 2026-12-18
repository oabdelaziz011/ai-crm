-- 506 — reminder retry, backoff, and terminal failure tracking.
alter table public.communication_reminder_schedules
  add column if not exists attempt_count integer not null default 0;

alter table public.communication_reminder_schedules
  add column if not exists next_attempt_at timestamptz;

alter table public.communication_reminder_schedules
  add column if not exists last_error text;

alter table public.communication_reminder_schedules
  add column if not exists provider_message_id text;

alter table public.appointment_reminder_attempts
  drop constraint if exists appointment_reminder_attempts_status_check;

alter table public.appointment_reminder_attempts
  add constraint appointment_reminder_attempts_status_check
  check (status in ('sent', 'failed', 'blocked', 'unavailable', 'skipped', 'dead_letter'));

create index if not exists idx_comm_reminder_schedules_retry_due
  on public.communication_reminder_schedules (status, scheduled_at, next_attempt_at)
  where status = 'pending';
