-- =============================================================================
-- 572 — Seed missing Platform AI flags for companies created after the defaults
-- =============================================================================
-- Migration 171 enabled the original Platform AI flags for companies that
-- already existed. Later companies can be created with no flag rows. After the
-- fail-closed kill switch, a missing row denies AI Employees, tool calling,
-- and knowledge even when the commercial feature is granted.
-- Existing explicit rows, including a disabled flag, are left unchanged.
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
end;
$$;

comment on function internal.ensure_company_platform_ai_flags(uuid) is
  'Inserts missing Platform AI flag rows as enabled. Does not change an existing explicit flag.';

create or replace function internal.trg_companies_ensure_platform_ai_flags()
returns trigger
language plpgsql
security definer
set search_path = public, internal
as $$
begin
  perform internal.ensure_company_platform_ai_flags(new.id);
  return new;
end;
$$;

drop trigger if exists companies_ensure_platform_ai_flags on public.companies;
create trigger companies_ensure_platform_ai_flags
  after insert on public.companies
  for each row
  execute function internal.trg_companies_ensure_platform_ai_flags();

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
revoke all on function internal.trg_companies_ensure_platform_ai_flags() from public, anon, authenticated;
