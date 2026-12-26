-- =============================================================================
-- 573 — Seed the AI Employee route flag that the dashboard actually reads
-- =============================================================================
-- The agents route resolves `ai.employee` from platform_feature_flags.
-- A missing company row denies non-super-admin users even after the commercial
-- grant and the platform_ai_feature_flags row exist. Existing explicit rows stay
-- unchanged.
-- =============================================================================

create or replace function internal.ensure_company_platform_ai_flags(p_company_id uuid)
returns void
language plpgsql
security definer
set search_path = public, internal
as $$
begin
  if p_company_id is null then
    return;
  end if;

  insert into public.platform_ai_feature_flags (company_id, feature_key, is_enabled)
  select p_company_id, feature_key, true
  from (
    values
      ('ai_chat'),
      ('tool_calling'),
      ('knowledge'),
      ('automation'),
      ('voice'),
      ('embeddings'),
      ('ai_agents')
  ) as defaults(feature_key)
  on conflict (company_id, feature_key) do nothing;

  insert into public.platform_feature_flags (
    feature_key, scope_type, scope_id, enabled, environment
  )
  select mapped.feature_key, 'company', p_company_id::text, true, 'all'
  from (
    values
      ('ai.chat'),
      ('tool.calling'),
      ('knowledge.platform'),
      ('workflow.automation'),
      ('channel.voice'),
      ('embeddings'),
      ('ai.employee')
  ) as mapped(feature_key)
  where exists (
    select 1
    from public.platform_feature_flag_registry r
    where r.feature_key = mapped.feature_key
  )
  on conflict (feature_key, scope_type, scope_id, environment) do nothing;
end;
$$;

comment on function internal.ensure_company_platform_ai_flags(uuid) is
  'Inserts missing Platform AI and dashboard AI Employee flags as enabled. Does not change an existing explicit flag.';

do $$
declare
  v_company_id uuid;
begin
  for v_company_id in
    select c.id from public.companies c
  loop
    perform internal.ensure_company_platform_ai_flags(v_company_id);
  end loop;
end;
$$;

revoke all on function internal.ensure_company_platform_ai_flags(uuid) from public, anon, authenticated;
