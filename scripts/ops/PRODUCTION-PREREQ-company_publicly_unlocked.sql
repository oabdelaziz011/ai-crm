-- ValueOR — Production prerequisite (function-only)
-- Project: lfbtnskmvibikalsxwsm
-- Purpose: Unblock approved forward repair 20261118144500
-- Source: extracted from 397_portal_public_rpc_hardening.sql § company_publicly_unlocked ONLY
--
-- INCLUDED:
--   internal.company_publicly_unlocked(uuid) + revoke/grant + comment
-- EXCLUDED (not required to apply the approved forward file):
--   portal_company_publicly_available rewrite
--   portal_upsert_customer / portal_resolve / portal_settings_public_read rewrites
--   schema_migrations history for 397
--
-- Proven Production deps:
--   public.companies EXISTS
--   other internal.* helpers used by forward EXISTS
--   internal.company_publicly_unlocked MISSING
--
-- Security:
--   Public-surface suspension gate (no super-admin bypass).
--   Does not drop/alter existing policies or portal RPCs.
--   anon execute is intentional (same as local 397) for public website/chat gates.

create or replace function internal.company_publicly_unlocked(p_company_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select p_company_id is not null
    and exists (
      select 1
      from public.companies c
      where c.id = p_company_id
        and c.status is distinct from 'Suspended'
    );
$$;

comment on function internal.company_publicly_unlocked(uuid) is
  'Public-surface suspension gate: true only for an existing, non-Suspended company. No super-admin bypass.';

revoke all on function internal.company_publicly_unlocked(uuid) from public;
grant execute on function internal.company_publicly_unlocked(uuid) to anon, authenticated, service_role;

select jsonb_build_object(
  'prereq', 'company_publicly_unlocked',
  'present', exists (
    select 1
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'internal'
      and p.proname = 'company_publicly_unlocked'
  ),
  'anon_execute', has_function_privilege('anon', 'internal.company_publicly_unlocked(uuid)', 'execute'),
  'authenticated_execute', has_function_privilege('authenticated', 'internal.company_publicly_unlocked(uuid)', 'execute'),
  'service_role_execute', has_function_privilege('service_role', 'internal.company_publicly_unlocked(uuid)', 'execute')
) as prereq_result;
