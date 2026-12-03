-- WhatsApp provider lifecycle: allow active_provider=none, atomic switch with lock.
-- Local/DEMO use. Does not delete Evolution or Meta credential rows.

-- 1) Allow none as an explicit disconnected routing state
alter table public.company_whatsapp_active_provider
  drop constraint if exists company_whatsapp_active_provider_provider_check;

alter table public.company_whatsapp_active_provider
  add constraint company_whatsapp_active_provider_provider_check
  check (provider in ('meta_cloud', 'evolution_api', 'none'));

-- 2) get: missing row → none (do not invent meta_cloud)
create or replace function public.get_company_whatsapp_active_provider(p_company_id uuid)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_provider text;
begin
  if auth.role() <> 'authenticated' and auth.role() <> 'service_role' then
    raise exception 'Not authenticated';
  end if;
  if auth.role() = 'authenticated'
     and not (public.is_super_admin() or p_company_id = public.current_company_id()) then
    raise exception 'Forbidden';
  end if;

  select provider into v_provider
  from public.company_whatsapp_active_provider
  where company_id = p_company_id;

  return coalesce(v_provider, 'none');
end;
$$;

-- 3) set: allow none
create or replace function public.set_company_whatsapp_active_provider(
  p_company_id uuid,
  p_provider text
)
returns text
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.role() <> 'authenticated' and auth.role() <> 'service_role' then
    raise exception 'Not authenticated';
  end if;
  if auth.role() = 'authenticated'
     and not (public.is_super_admin() or (p_company_id = public.current_company_id() and public.is_company_admin())) then
    raise exception 'Forbidden';
  end if;
  if p_provider not in ('meta_cloud', 'evolution_api', 'none') then
    raise exception 'Invalid provider';
  end if;

  insert into public.company_whatsapp_active_provider (company_id, provider, updated_by, updated_at)
  values (p_company_id, p_provider, auth.uid(), now())
  on conflict (company_id) do update set
    provider = excluded.provider,
    updated_by = auth.uid(),
    updated_at = now();

  return p_provider;
end;
$$;

-- 4) Atomic switch with advisory lock + optional expected_from
create or replace function public.switch_company_whatsapp_active_provider(
  p_company_id uuid,
  p_provider text,
  p_expected_from text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_from text;
  v_lock_key bigint;
begin
  if auth.role() <> 'authenticated' and auth.role() <> 'service_role' then
    raise exception 'Not authenticated';
  end if;
  if auth.role() = 'authenticated'
     and not (public.is_super_admin() or (p_company_id = public.current_company_id() and public.is_company_admin())) then
    raise exception 'Forbidden';
  end if;
  if p_provider not in ('meta_cloud', 'evolution_api', 'none') then
    raise exception 'Invalid provider';
  end if;

  -- Company-scoped transaction lock (hashtext is stable for uuid text)
  v_lock_key := hashtext('wa_provider_switch:' || p_company_id::text);
  perform pg_advisory_xact_lock(v_lock_key);

  select provider into v_from
  from public.company_whatsapp_active_provider
  where company_id = p_company_id;
  v_from := coalesce(v_from, 'none');

  if p_expected_from is not null and p_expected_from <> v_from then
    raise exception 'active_provider_conflict: expected %, found %', p_expected_from, v_from
      using errcode = '40001';
  end if;

  insert into public.company_whatsapp_active_provider (company_id, provider, updated_by, updated_at)
  values (p_company_id, p_provider, auth.uid(), now())
  on conflict (company_id) do update set
    provider = excluded.provider,
    updated_by = auth.uid(),
    updated_at = now();

  return jsonb_build_object(
    'from', v_from,
    'to', p_provider,
    'company_id', p_company_id
  );
end;
$$;

revoke all on function public.switch_company_whatsapp_active_provider(uuid, text, text) from public;
grant execute on function public.switch_company_whatsapp_active_provider(uuid, text, text)
  to authenticated, service_role;

-- 5) Provider-manager audit table (separate from Meta soft-disconnect events)
create table if not exists public.whatsapp_provider_manager_events (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  action text not null
    check (action in (
      'connect', 'activate', 'deactivate', 'disconnect', 'switch', 'switch_failed', 'validate_failed'
    )),
  from_provider text,
  to_provider text,
  connection_method text,
  status text not null default 'succeeded'
    check (status in ('succeeded', 'failed', 'rejected')),
  error_message text,
  meta jsonb not null default '{}'::jsonb,
  actor_user_id uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);

create index if not exists whatsapp_provider_manager_events_company_idx
  on public.whatsapp_provider_manager_events (company_id, created_at desc);

alter table public.whatsapp_provider_manager_events enable row level security;

drop policy if exists whatsapp_provider_manager_events_select on public.whatsapp_provider_manager_events;
create policy whatsapp_provider_manager_events_select
  on public.whatsapp_provider_manager_events for select
  using (
    auth.role() = 'authenticated'
    and (public.is_super_admin() or company_id = public.current_company_id())
  );

revoke all on table public.whatsapp_provider_manager_events from public;
grant select on table public.whatsapp_provider_manager_events to authenticated;
grant select, insert on table public.whatsapp_provider_manager_events to service_role;

create or replace function public.record_whatsapp_provider_manager_event(
  p_company_id uuid,
  p_action text,
  p_from_provider text default null,
  p_to_provider text default null,
  p_connection_method text default null,
  p_status text default 'succeeded',
  p_error_message text default null,
  p_meta jsonb default '{}'::jsonb
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
begin
  if auth.role() <> 'authenticated' and auth.role() <> 'service_role' then
    raise exception 'Not authenticated';
  end if;
  if auth.role() = 'authenticated'
     and not (public.is_super_admin() or (p_company_id = public.current_company_id() and public.is_company_admin())) then
    raise exception 'Forbidden';
  end if;

  insert into public.whatsapp_provider_manager_events (
    company_id, action, from_provider, to_provider, connection_method,
    status, error_message, meta, actor_user_id
  ) values (
    p_company_id,
    p_action,
    p_from_provider,
    p_to_provider,
    p_connection_method,
    coalesce(nullif(trim(p_status), ''), 'succeeded'),
    p_error_message,
    coalesce(p_meta, '{}'::jsonb),
    auth.uid()
  )
  returning id into v_id;

  return v_id;
end;
$$;

revoke all on function public.record_whatsapp_provider_manager_event(uuid, text, text, text, text, text, text, jsonb) from public;
grant execute on function public.record_whatsapp_provider_manager_event(uuid, text, text, text, text, text, text, jsonb)
  to authenticated, service_role;
