-- Preserve per-company WhatsApp template status history.
-- Adds Meta lifecycle statuses that are not time-based expiry.
-- Does not change template IDs, WABA IDs, or credentials.

alter table public.company_whatsapp_templates
  drop constraint if exists company_whatsapp_templates_meta_status_check;

alter table public.company_whatsapp_templates
  add constraint company_whatsapp_templates_meta_status_check
  check (meta_status in (
    'NOT_CREATED',
    'PENDING',
    'APPROVED',
    'REJECTED',
    'PAUSED',
    'DISABLED',
    'IN_APPEAL',
    'DELETED',
    'PENDING_DELETION',
    'ARCHIVED',
    'LIMIT_EXCEEDED',
    'LOCKED',
    'UNKNOWN'
  ));

alter table public.company_whatsapp_templates
  add column if not exists previous_meta_status text,
  add column if not exists status_changed_at timestamptz,
  add column if not exists status_reason text;

create table if not exists public.company_whatsapp_template_status_history (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  purpose_key text not null,
  language_code text not null,
  meta_template_name text not null,
  meta_template_id text,
  waba_id text,
  from_status text,
  to_status text not null,
  reason text,
  source text not null default 'sync',
  changed_at timestamptz not null default now()
);

create index if not exists company_whatsapp_template_status_history_company_idx
  on public.company_whatsapp_template_status_history (company_id, changed_at desc);

alter table public.company_whatsapp_template_status_history enable row level security;

drop policy if exists company_whatsapp_template_status_history_select
  on public.company_whatsapp_template_status_history;
create policy company_whatsapp_template_status_history_select
  on public.company_whatsapp_template_status_history
  for select
  using (
    auth.role() = 'authenticated'
    and (public.is_super_admin() or company_id = public.current_company_id())
  );

revoke all on table public.company_whatsapp_template_status_history from anon, public;
grant select on table public.company_whatsapp_template_status_history to authenticated;
grant select, insert on table public.company_whatsapp_template_status_history to service_role;

comment on table public.company_whatsapp_template_status_history is
  'Per-company WhatsApp template status changes. Approval is never copied across tenants.';
