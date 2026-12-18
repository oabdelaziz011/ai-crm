-- Owner-controlled appointment reminder test authorization.
-- Does not enable reminder sending and does not send any message.

alter table public.appointment_reminder_settings
  add column if not exists test_recipient text,
  add column if not exists test_authorized_at timestamptz,
  add column if not exists test_authorized_by uuid;

comment on column public.appointment_reminder_settings.test_recipient is
  'Owner-designated controlled test recipient. Authorization does not send a message.';
