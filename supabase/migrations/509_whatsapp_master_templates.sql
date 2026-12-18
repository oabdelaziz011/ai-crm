-- Central WhatsApp master template library and per-company content overrides.
-- Additive only. Does not modify existing Meta templates or company connections.

create table if not exists public.whatsapp_master_templates (
  id uuid primary key default gen_random_uuid(),
  purpose_key text not null,
  language_code text not null,
  meta_template_name text not null,
  category text not null default 'UTILITY',
  meta_body text not null,
  local_body text not null,
  variable_keys text[] not null,
  version integer not null default 1,
  status text not null default 'active'
    check (status in ('active', 'retired')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint whatsapp_master_templates_purpose_lang_version_uniq
    unique (purpose_key, language_code, version)
);

create unique index if not exists whatsapp_master_templates_active_uniq
  on public.whatsapp_master_templates (purpose_key, language_code)
  where status = 'active';

create table if not exists public.company_whatsapp_template_overrides (
  company_id uuid not null references public.companies(id) on delete cascade,
  purpose_key text not null,
  language_code text not null,
  local_body text not null,
  updated_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (company_id, purpose_key, language_code)
);

alter table public.company_whatsapp_templates
  add column if not exists waba_id text,
  add column if not exists provider_type text,
  add column if not exists master_version integer,
  add column if not exists structure_match boolean;

comment on table public.whatsapp_master_templates is
  'ValueOR master WhatsApp templates. Tenant approval is never stored here.';
comment on table public.company_whatsapp_template_overrides is
  'Per-company message content. Required variables must remain intact.';
comment on column public.company_whatsapp_templates.waba_id is
  'WABA that Meta reported for this tenant template. Approval is never shared across companies.';

alter table public.whatsapp_master_templates enable row level security;
alter table public.company_whatsapp_template_overrides enable row level security;

drop policy if exists whatsapp_master_templates_select on public.whatsapp_master_templates;
create policy whatsapp_master_templates_select
  on public.whatsapp_master_templates
  for select
  using (auth.role() = 'authenticated');

drop policy if exists whatsapp_master_templates_write on public.whatsapp_master_templates;
create policy whatsapp_master_templates_write
  on public.whatsapp_master_templates
  for all
  using (auth.role() = 'authenticated' and public.is_super_admin())
  with check (auth.role() = 'authenticated' and public.is_super_admin());

drop policy if exists company_whatsapp_template_overrides_select on public.company_whatsapp_template_overrides;
create policy company_whatsapp_template_overrides_select
  on public.company_whatsapp_template_overrides
  for select
  using (
    auth.role() = 'authenticated'
    and (public.is_super_admin() or company_id = public.current_company_id())
  );

drop policy if exists company_whatsapp_template_overrides_write on public.company_whatsapp_template_overrides;
create policy company_whatsapp_template_overrides_write
  on public.company_whatsapp_template_overrides
  for all
  using (
    auth.role() = 'authenticated'
    and (
      public.is_super_admin()
      or (company_id = public.current_company_id() and public.is_company_admin())
    )
  )
  with check (
    auth.role() = 'authenticated'
    and (
      public.is_super_admin()
      or (company_id = public.current_company_id() and public.is_company_admin())
    )
  );

revoke all on table public.whatsapp_master_templates from anon, public;
revoke all on table public.company_whatsapp_template_overrides from anon, public;
grant select on table public.whatsapp_master_templates to authenticated;
grant select on table public.company_whatsapp_template_overrides to authenticated;
grant select, insert, update, delete on table public.whatsapp_master_templates to service_role;
grant select, insert, update, delete on table public.company_whatsapp_template_overrides to service_role;

insert into public.whatsapp_master_templates (
  purpose_key, language_code, meta_template_name, category, meta_body, local_body, variable_keys, version, status
) values
(
  'appointment_reminder_en', 'en_US', 'appointment_reminder', 'UTILITY',
  'Hello {{1}}, this is a reminder for {{2}} on {{3}} at {{4}} with {{5}}. Location: {{6}}. Reference {{7}}. Please arrive a few minutes early.',
  'Hello {{customer_name}}, this is a reminder for {{service_name}} on {{appointment_date}} at {{appointment_time}} with {{company_name}}. Location: {{appointment_location}}. Reference {{booking_reference}}.',
  array['customer_name','service_name','appointment_date','appointment_time','company_name','appointment_location','booking_reference'],
  1, 'active'
),
(
  'appointment_reminder_ar', 'ar', 'appointment_reminder_ar', 'UTILITY',
  'مرحبا {{1}}، نذكرك بموعدك القادم لخدمة {{2}} بتاريخ {{3}} في تمام الساعة {{4}} لدى {{5}}. عنوان الموعد هو {{6}}. رقم الحجز المرجعي هو {{7}}. يرجى الحضور قبل الموعد بعدة دقائق.',
  'مرحباً {{customer_name}}، هذا تذكير بموعد {{service_name}} يوم {{appointment_date}} الساعة {{appointment_time}} لدى {{company_name}}. الموقع: {{appointment_location}}. المرجع {{booking_reference}}.',
  array['customer_name','service_name','appointment_date','appointment_time','company_name','appointment_location','booking_reference'],
  1, 'active'
),
(
  'appointment_reminder_de', 'de', 'appointment_reminder_de', 'UTILITY',
  'Hallo {{1}}, dies ist eine Erinnerung an {{2}} am {{3}} um {{4}} bei {{5}}. Ort: {{6}}. Referenz {{7}}. Bitte kommen Sie einige Minuten frueher.',
  'Hallo {{customer_name}}, dies ist eine Erinnerung an {{service_name}} am {{appointment_date}} um {{appointment_time}} bei {{company_name}}. Ort: {{appointment_location}}. Referenz {{booking_reference}}.',
  array['customer_name','service_name','appointment_date','appointment_time','company_name','appointment_location','booking_reference'],
  1, 'active'
),
(
  'booking_confirmation_en', 'en_US', 'booking_confirmation', 'UTILITY',
  'Hello {{1}}, your {{2}} booking with {{3}} is confirmed for {{4}} at {{5}}. Location: {{6}}. Reference {{7}}.',
  'Hello {{customer_name}}, your {{service_name}} booking with {{company_name}} is confirmed for {{appointment_date}} at {{appointment_time}}. Location: {{appointment_location}}. Reference {{booking_reference}}.',
  array['customer_name','service_name','company_name','appointment_date','appointment_time','appointment_location','booking_reference'],
  1, 'active'
),
(
  'booking_confirmation_ar', 'ar', 'booking_confirmation_ar', 'UTILITY',
  'مرحبا {{1}}، تم تأكيد حجز {{2}} لدى {{3}} بتاريخ {{4}} في تمام الساعة {{5}}. العنوان: {{6}}. رقم الحجز المرجعي هو {{7}}.',
  'مرحباً {{customer_name}}، تم تأكيد حجز {{service_name}} لدى {{company_name}} يوم {{appointment_date}} الساعة {{appointment_time}}. الموقع: {{appointment_location}}. المرجع {{booking_reference}}.',
  array['customer_name','service_name','company_name','appointment_date','appointment_time','appointment_location','booking_reference'],
  1, 'active'
),
(
  'booking_confirmation_de', 'de', 'booking_confirmation_de', 'UTILITY',
  'Hallo {{1}}, Ihre Buchung fuer {{2}} bei {{3}} ist bestaetigt fuer {{4}} um {{5}}. Ort: {{6}}. Referenz {{7}}.',
  'Hallo {{customer_name}}, Ihre Buchung fuer {{service_name}} bei {{company_name}} ist bestaetigt fuer {{appointment_date}} um {{appointment_time}}. Ort: {{appointment_location}}. Referenz {{booking_reference}}.',
  array['customer_name','service_name','company_name','appointment_date','appointment_time','appointment_location','booking_reference'],
  1, 'active'
),
(
  'booking_rescheduled_en', 'en_US', 'booking_rescheduled', 'UTILITY',
  'Hello {{1}}, your {{2}} booking with {{3}} was moved to {{4}} at {{5}}. Location: {{6}}. Reference {{7}}.',
  'Hello {{customer_name}}, your {{service_name}} booking with {{company_name}} was moved to {{appointment_date}} at {{appointment_time}}. Location: {{appointment_location}}. Reference {{booking_reference}}.',
  array['customer_name','service_name','company_name','appointment_date','appointment_time','appointment_location','booking_reference'],
  1, 'active'
),
(
  'booking_rescheduled_ar', 'ar', 'booking_rescheduled_ar', 'UTILITY',
  'مرحبا {{1}}، تم تغيير موعد حجز {{2}} لدى {{3}} إلى {{4}} في تمام الساعة {{5}}. العنوان: {{6}}. رقم الحجز المرجعي هو {{7}}.',
  'مرحباً {{customer_name}}، تم تغيير موعد حجز {{service_name}} لدى {{company_name}} إلى {{appointment_date}} الساعة {{appointment_time}}. الموقع: {{appointment_location}}. المرجع {{booking_reference}}.',
  array['customer_name','service_name','company_name','appointment_date','appointment_time','appointment_location','booking_reference'],
  1, 'active'
),
(
  'booking_rescheduled_de', 'de', 'booking_rescheduled_de', 'UTILITY',
  'Hallo {{1}}, Ihre Buchung fuer {{2}} bei {{3}} wurde auf {{4}} um {{5}} verschoben. Ort: {{6}}. Referenz {{7}}.',
  'Hallo {{customer_name}}, Ihre Buchung fuer {{service_name}} bei {{company_name}} wurde auf {{appointment_date}} um {{appointment_time}} verschoben. Ort: {{appointment_location}}. Referenz {{booking_reference}}.',
  array['customer_name','service_name','company_name','appointment_date','appointment_time','appointment_location','booking_reference'],
  1, 'active'
),
(
  'booking_cancelled_en', 'en_US', 'booking_cancelled', 'UTILITY',
  'Hello {{1}}, your {{2}} booking with {{3}} on {{4}} at {{5}} was cancelled. Location: {{6}}. Reference {{7}}.',
  'Hello {{customer_name}}, your {{service_name}} booking with {{company_name}} on {{appointment_date}} at {{appointment_time}} was cancelled. Location: {{appointment_location}}. Reference {{booking_reference}}.',
  array['customer_name','service_name','company_name','appointment_date','appointment_time','appointment_location','booking_reference'],
  1, 'active'
),
(
  'booking_cancelled_ar', 'ar', 'booking_cancelled_ar', 'UTILITY',
  'مرحبا {{1}}، تم إلغاء حجز {{2}} لدى {{3}} بتاريخ {{4}} في تمام الساعة {{5}}. العنوان: {{6}}. رقم الحجز المرجعي هو {{7}}.',
  'مرحباً {{customer_name}}، تم إلغاء حجز {{service_name}} لدى {{company_name}} يوم {{appointment_date}} الساعة {{appointment_time}}. الموقع: {{appointment_location}}. المرجع {{booking_reference}}.',
  array['customer_name','service_name','company_name','appointment_date','appointment_time','appointment_location','booking_reference'],
  1, 'active'
),
(
  'booking_cancelled_de', 'de', 'booking_cancelled_de', 'UTILITY',
  'Hallo {{1}}, Ihre Buchung fuer {{2}} bei {{3}} am {{4}} um {{5}} wurde storniert. Ort: {{6}}. Referenz {{7}}.',
  'Hallo {{customer_name}}, Ihre Buchung fuer {{service_name}} bei {{company_name}} am {{appointment_date}} um {{appointment_time}} wurde storniert. Ort: {{appointment_location}}. Referenz {{booking_reference}}.',
  array['customer_name','service_name','company_name','appointment_date','appointment_time','appointment_location','booking_reference'],
  1, 'active'
)
on conflict (purpose_key, language_code, version) do nothing;
