-- Per-company WhatsApp outbound pacing for sales follow-up (Meta anti-ban).

alter table public.sales_follow_up_settings
  add column if not exists min_seconds_between_outbound integer not null default 60;

alter table public.sales_follow_up_settings
  drop constraint if exists sales_follow_up_settings_min_seconds_between_outbound_check;

alter table public.sales_follow_up_settings
  add constraint sales_follow_up_settings_min_seconds_between_outbound_check
  check (min_seconds_between_outbound between 0 and 600);

comment on column public.sales_follow_up_settings.min_seconds_between_outbound is
  'Minimum seconds between successful WhatsApp follow-up sends for this company (default 60).';
