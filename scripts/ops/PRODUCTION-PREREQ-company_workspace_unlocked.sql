-- ValueOR — Production prerequisite (function-only)
-- Project: lfbtnskmvibikalsxwsm
-- Purpose: Unblock approved forward repair 20261118144500
-- Source: extracted from 392_suspended_workspace_hard_lock.sql §1 ONLY
--
-- INCLUDED:
--   public.company_workspace_unlocked(uuid) + revoke/grant + comment
-- EXCLUDED (not required to apply the approved forward file):
--   §2 patch of internal.is_feature_enabled
--   §3 RESTRICTIVE RLS sweep across existing company_id tables
--   schema_migrations history for 392
--
-- Proven Production deps (read-only probe):
--   public.is_super_admin() EXISTS
--   public.companies EXISTS
--   public.company_workspace_unlocked MISSING
--
-- Security:
--   Does not drop/alter existing policies.
--   Does not grant anon execute.
--   SECURITY DEFINER + fixed search_path = public.
--   Returns false for null company / missing company / Suspended (non-super-admin).

create or replace function public.company_workspace_unlocked(p_company_id uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_status text;
begin
  if p_company_id is null then
    return false;
  end if;

  -- Platform operators retain read/manage for support; tenant lock is for members.
  if public.is_super_admin() then
    return true;
  end if;

  select c.status into v_status
    from public.companies c
   where c.id = p_company_id;

  if not found then
    return false;
  end if;

  return v_status is distinct from 'Suspended';
end;
$$;

revoke all on function public.company_workspace_unlocked(uuid) from public, anon;
grant execute on function public.company_workspace_unlocked(uuid) to authenticated, service_role;

comment on function public.company_workspace_unlocked(uuid) is
  'False when companies.status=Suspended (tenant hard lock). Super-admin bypass. Used by RESTRICTIVE RLS.';

-- Read-only proof for operator
select jsonb_build_object(
  'prereq', 'company_workspace_unlocked',
  'present', exists (
    select 1
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname = 'company_workspace_unlocked'
      and pg_get_function_identity_arguments(p.oid) = 'p_company_id uuid'
  ),
  'anon_execute', has_function_privilege('anon', 'public.company_workspace_unlocked(uuid)', 'execute'),
  'authenticated_execute', has_function_privilege('authenticated', 'public.company_workspace_unlocked(uuid)', 'execute'),
  'service_role_execute', has_function_privilege('service_role', 'public.company_workspace_unlocked(uuid)', 'execute')
) as prereq_result;
