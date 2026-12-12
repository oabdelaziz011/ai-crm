-- =============================================================================
-- 496 — Evolution WhatsApp linking RBAC
-- Additive / idempotent. Does not enable Evolution globally.
--
-- 1) Introduce evolution.manage (QR connect / activate / disconnect).
-- 2) Map under whatsapp_channel when that commercial feature exists.
-- 3) Seed the admin template; backfill company admin roles that currently
--    pass is_company_admin() (users.edit).
-- 4) Require evolution.manage for authenticated Evolution setting writes.
-- =============================================================================

insert into public.permissions (code, category, module, action, description)
values
  (
    'evolution.manage',
    'WhatsApp Automation',
    'WhatsApp Automation',
    'Manage',
    'Connect, activate, and disconnect WhatsApp Evolution QR linking'
  )
on conflict (code) do update
set category = excluded.category,
    module = excluded.module,
    action = excluded.action,
    description = excluded.description,
    updated_at = now();

insert into public.feature_definition_permissions (feature_code, permission_code, is_active)
select 'whatsapp_channel', 'evolution.manage', true
where exists (
  select 1 from public.feature_definitions fd where fd.code = 'whatsapp_channel'
)
on conflict (feature_code, permission_code) do nothing;

insert into public.platform_role_template_permissions (template_key, permission_code)
select 'admin', 'evolution.manage'
where exists (select 1 from public.permissions p where p.code = 'evolution.manage')
on conflict do nothing;

-- Eligible company roles: current Evolution write gate is is_company_admin()
-- which resolves to users.edit. Also include DEFAULT admin and DEMO * Admin.
with eligible as (
  select r.id as role_id
  from public.roles r
  where r.role_type = 'DEFAULT'
    and r.company_id is not null
    and r.template_key = 'admin'
  union
  select distinct r.id
  from public.roles r
  join public.role_permissions rp on rp.role_id = r.id
  join public.permissions p on p.id = rp.permission_id and p.code = 'users.edit'
  where r.company_id is not null
    and coalesce(r.role_type, 'CUSTOM') <> 'PLATFORM'
  union
  select r.id
  from public.roles r
  where r.company_id is not null
    and coalesce(r.role_type, 'CUSTOM') <> 'PLATFORM'
    and (
      r.id in (
        'd0000030-0001-4001-8001-000000000001'::uuid,
        'd0000030-0001-4001-8001-000000000002'::uuid,
        'd0000030-0001-4001-8001-000000000005'::uuid,
        'd0000030-0001-4001-8001-000000000006'::uuid,
        'd0000030-0001-4001-8001-000000000007'::uuid
      )
      or r.name ilike 'DEMO % Admin'
    )
)
insert into public.role_permissions (role_id, permission_id)
select e.role_id, p.id
from eligible e
cross join public.permissions p
where p.code = 'evolution.manage'
  and not exists (
    select 1 from public.role_permissions rp
    where rp.role_id = e.role_id and rp.permission_id = p.id
  );

drop policy if exists company_whatsapp_active_provider_upsert on public.company_whatsapp_active_provider;
create policy company_whatsapp_active_provider_upsert
  on public.company_whatsapp_active_provider for all
  using (
    auth.role() = 'authenticated'
    and (
      public.is_super_admin()
      or (
        company_id = public.current_company_id()
        and public.has_company_permission(company_id, 'evolution.manage')
      )
    )
  )
  with check (
    auth.role() = 'authenticated'
    and (
      public.is_super_admin()
      or (
        company_id = public.current_company_id()
        and public.has_company_permission(company_id, 'evolution.manage')
      )
    )
  );

drop policy if exists company_evolution_whatsapp_settings_upsert on public.company_evolution_whatsapp_settings;
create policy company_evolution_whatsapp_settings_upsert
  on public.company_evolution_whatsapp_settings for all
  using (
    auth.role() = 'authenticated'
    and (
      public.is_super_admin()
      or (
        company_id = public.current_company_id()
        and public.has_company_permission(company_id, 'evolution.manage')
      )
    )
  )
  with check (
    auth.role() = 'authenticated'
    and (
      public.is_super_admin()
      or (
        company_id = public.current_company_id()
        and public.has_company_permission(company_id, 'evolution.manage')
      )
    )
  );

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
     and not (
       public.is_super_admin()
       or (
         p_company_id = public.current_company_id()
         and public.has_company_permission(p_company_id, 'evolution.manage')
       )
     ) then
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
     and not (
       public.is_super_admin()
       or (
         p_company_id = public.current_company_id()
         and public.has_company_permission(p_company_id, 'evolution.manage')
       )
     ) then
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

grant execute on function public.set_company_whatsapp_active_provider(uuid, text) to authenticated, service_role;
grant execute on function public.upsert_company_evolution_whatsapp_settings(uuid, boolean, text, text, text, text, text) to authenticated, service_role;
