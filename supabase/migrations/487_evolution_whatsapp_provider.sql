-- Evolution API WhatsApp provider (parallel to Meta Cloud).
-- Does not alter Meta credential columns or Embedded Signup RPCs.

create table if not exists public.company_whatsapp_active_provider (
  company_id uuid primary key references public.companies(id) on delete cascade,
  provider text not null default 'meta_cloud'
    check (provider in ('meta_cloud', 'evolution_api')),
  updated_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now()
);

create table if not exists public.company_evolution_whatsapp_settings (
  company_id uuid primary key references public.companies(id) on delete cascade,
  enabled boolean not null default false,
  instance_name text not null default '',
  instance_token text not null default '',
  connection_state text not null default 'close'
    check (connection_state in ('close', 'connecting', 'open')),
  phone_number text,
  last_error text,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_company_evolution_whatsapp_instance
  on public.company_evolution_whatsapp_settings (instance_name)
  where instance_name <> '';

alter table public.company_whatsapp_active_provider enable row level security;
alter table public.company_evolution_whatsapp_settings enable row level security;

drop policy if exists company_whatsapp_active_provider_select on public.company_whatsapp_active_provider;
create policy company_whatsapp_active_provider_select
  on public.company_whatsapp_active_provider for select
  using (
    auth.role() = 'authenticated'
    and (public.is_super_admin() or company_id = public.current_company_id())
  );

drop policy if exists company_whatsapp_active_provider_upsert on public.company_whatsapp_active_provider;
create policy company_whatsapp_active_provider_upsert
  on public.company_whatsapp_active_provider for all
  using (
    auth.role() = 'authenticated'
    and (public.is_super_admin() or (company_id = public.current_company_id() and public.is_company_admin()))
  )
  with check (
    auth.role() = 'authenticated'
    and (public.is_super_admin() or (company_id = public.current_company_id() and public.is_company_admin()))
  );

drop policy if exists company_evolution_whatsapp_settings_select on public.company_evolution_whatsapp_settings;
create policy company_evolution_whatsapp_settings_select
  on public.company_evolution_whatsapp_settings for select
  using (
    auth.role() = 'authenticated'
    and (public.is_super_admin() or company_id = public.current_company_id())
  );

drop policy if exists company_evolution_whatsapp_settings_upsert on public.company_evolution_whatsapp_settings;
create policy company_evolution_whatsapp_settings_upsert
  on public.company_evolution_whatsapp_settings for all
  using (
    auth.role() = 'authenticated'
    and (public.is_super_admin() or (company_id = public.current_company_id() and public.is_company_admin()))
  )
  with check (
    auth.role() = 'authenticated'
    and (public.is_super_admin() or (company_id = public.current_company_id() and public.is_company_admin()))
  );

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

  return coalesce(v_provider, 'meta_cloud');
end;
$$;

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
  if p_provider not in ('meta_cloud', 'evolution_api') then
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

create or replace function public.get_company_evolution_whatsapp_settings(p_company_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  row public.company_evolution_whatsapp_settings;
begin
  if auth.role() <> 'authenticated' and auth.role() <> 'service_role' then
    raise exception 'Not authenticated';
  end if;
  if auth.role() = 'authenticated'
     and not (public.is_super_admin() or p_company_id = public.current_company_id()) then
    raise exception 'Forbidden';
  end if;

  select * into row from public.company_evolution_whatsapp_settings where company_id = p_company_id;
  if not found then
    return jsonb_build_object(
      'company_id', p_company_id,
      'enabled', false,
      'instance_name', '',
      'has_instance_token', false,
      'connection_state', 'close',
      'phone_number', null,
      'last_error', null
    );
  end if;

  return jsonb_build_object(
    'company_id', row.company_id,
    'enabled', row.enabled,
    'instance_name', row.instance_name,
    'has_instance_token', row.instance_token <> '',
    'connection_state', row.connection_state,
    'phone_number', row.phone_number,
    'last_error', row.last_error,
    'updated_at', row.updated_at
  );
end;
$$;

create or replace function public.upsert_company_evolution_whatsapp_settings(
  p_company_id uuid,
  p_enabled boolean,
  p_instance_name text,
  p_instance_token text,
  p_connection_state text,
  p_phone_number text default null,
  p_last_error text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  existing public.company_evolution_whatsapp_settings;
  resolved_token text;
  resolved_state text;
begin
  if auth.role() <> 'authenticated' and auth.role() <> 'service_role' then
    raise exception 'Not authenticated';
  end if;
  if auth.role() = 'authenticated'
     and not (public.is_super_admin() or (p_company_id = public.current_company_id() and public.is_company_admin())) then
    raise exception 'Forbidden';
  end if;

  resolved_state := coalesce(nullif(trim(p_connection_state), ''), 'close');
  if resolved_state not in ('close', 'connecting', 'open') then
    raise exception 'Invalid connection_state';
  end if;

  select * into existing from public.company_evolution_whatsapp_settings where company_id = p_company_id;

  resolved_token := coalesce(p_instance_token, '');
  if resolved_token = '********' and existing.company_id is not null then
    resolved_token := existing.instance_token;
  end if;

  insert into public.company_evolution_whatsapp_settings (
    company_id, enabled, instance_name, instance_token, connection_state,
    phone_number, last_error, updated_by, updated_at
  ) values (
    p_company_id, coalesce(p_enabled, false), coalesce(p_instance_name, ''),
    resolved_token, resolved_state, nullif(trim(coalesce(p_phone_number, '')), ''),
    nullif(trim(coalesce(p_last_error, '')), ''), auth.uid(), now()
  )
  on conflict (company_id) do update set
    enabled = excluded.enabled,
    instance_name = excluded.instance_name,
    instance_token = excluded.instance_token,
    connection_state = excluded.connection_state,
    phone_number = excluded.phone_number,
    last_error = excluded.last_error,
    updated_by = auth.uid(),
    updated_at = now();

  return public.get_company_evolution_whatsapp_settings(p_company_id);
end;
$$;

grant execute on function public.get_company_whatsapp_active_provider(uuid) to authenticated, service_role;
grant execute on function public.set_company_whatsapp_active_provider(uuid, text) to authenticated, service_role;
grant execute on function public.get_company_evolution_whatsapp_settings(uuid) to authenticated, service_role;
grant execute on function public.upsert_company_evolution_whatsapp_settings(uuid, boolean, text, text, text, text, text) to authenticated, service_role;
