-- =============================================================================
-- 588 — Restaurant notification template submission jobs
-- =============================================================================
-- Queues company-scoped Meta template provisioning for enabled restaurant
-- notification events. Does not store credentials or invent approval.
-- Existing restaurant notification settings are not rewritten.
-- DO NOT apply to production without explicit approval.
-- =============================================================================

create table if not exists public.restaurant_whatsapp_template_jobs (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  waba_id text,
  purpose_key text not null,
  language_code text not null,
  idempotency_key text not null,
  state text not null default 'queued'
    check (state in ('queued', 'processing', 'submitted', 'skipped', 'failed')),
  attempt_count integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  last_error text,
  last_error_code text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint restaurant_whatsapp_template_jobs_purpose_lang_uniq
    unique (company_id, purpose_key, language_code),
  constraint restaurant_whatsapp_template_jobs_idempotency_uniq
    unique (idempotency_key)
);

create index if not exists restaurant_whatsapp_template_jobs_due_idx
  on public.restaurant_whatsapp_template_jobs (state, next_attempt_at, updated_at);

comment on table public.restaurant_whatsapp_template_jobs is
  'Company-scoped queue for restaurant WhatsApp template submission. Approval remains on company_whatsapp_templates.';

alter table public.restaurant_whatsapp_template_jobs enable row level security;

drop policy if exists restaurant_whatsapp_template_jobs_select on public.restaurant_whatsapp_template_jobs;
create policy restaurant_whatsapp_template_jobs_select
  on public.restaurant_whatsapp_template_jobs
  for select
  to authenticated
  using (
    public.is_super_admin()
    or (
      company_id = public.current_company_id()
      and (
        internal.company_has_permission(company_id, 'restaurant.settings.view')
        or internal.company_has_permission(company_id, 'restaurant.settings.manage')
      )
    )
  );

revoke all on table public.restaurant_whatsapp_template_jobs from public, anon, authenticated;
grant select on table public.restaurant_whatsapp_template_jobs to authenticated;
grant select, insert, update, delete on table public.restaurant_whatsapp_template_jobs to service_role;

create or replace function public.restaurant_whatsapp_template_job_claim(p_limit integer default 20)
returns setof public.restaurant_whatsapp_template_jobs
language plpgsql
security definer
set search_path = public
as $$
declare
  v_limit integer := greatest(1, least(coalesce(p_limit, 20), 50));
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'restaurant_template_jobs_forbidden';
  end if;

  update public.restaurant_whatsapp_template_jobs
  set state = 'failed',
      last_error = 'stale_processing',
      last_error_code = 'stale_processing',
      next_attempt_at = now() + interval '2 minutes',
      updated_at = now()
  where state = 'processing'
    and attempt_count >= 5
    and updated_at <= now() - interval '2 minutes';

  return query
  with picked as (
    select j.id
    from public.restaurant_whatsapp_template_jobs j
    where (
        j.state = 'queued'
        or (j.state = 'failed' and j.attempt_count < 5 and j.next_attempt_at <= now())
        or (j.state = 'processing' and j.attempt_count < 5 and j.updated_at <= now() - interval '2 minutes')
      )
    order by j.next_attempt_at, j.created_at, j.id
    limit v_limit
    for update skip locked
  )
  update public.restaurant_whatsapp_template_jobs j
  set state = 'processing',
      attempt_count = j.attempt_count + 1,
      updated_at = now()
  from picked
  where j.id = picked.id
  returning j.*;
end;
$$;

revoke all on function public.restaurant_whatsapp_template_job_claim(integer) from public, anon, authenticated;
grant execute on function public.restaurant_whatsapp_template_job_claim(integer) to service_role;
