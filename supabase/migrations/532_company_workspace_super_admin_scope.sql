-- Super admin inside an opened company workspace reads and writes that company only.
-- Platform host keeps the unrestricted super-admin scope.
-- platform_admin_contexts stays readable so the company workspace can confirm the open session.

create or replace function internal.company_workspace_active()
returns boolean
language sql
stable
as $$
  select coalesce(current_setting('valueor.company_workspace', true), '') = '1';
$$;

create or replace function internal.super_admin_cross_company()
returns boolean
language sql
stable
security definer
set search_path to internal, public
as $$
  select internal.is_super_admin() and not internal.company_workspace_active();
$$;

revoke all on function internal.company_workspace_active() from public, anon;
revoke all on function internal.super_admin_cross_company() from public, anon;
grant execute on function internal.company_workspace_active() to authenticated, service_role;
grant execute on function internal.super_admin_cross_company() to authenticated, service_role;

create or replace function internal.company_has_permission(
  p_company_id uuid,
  p_permission text
)
returns boolean
language sql
stable
security definer
set search_path to internal, public
as $$
  select
    auth.role() = 'authenticated'
    and (
      internal.super_admin_cross_company()
      or (
        internal.is_super_admin()
        and internal.company_workspace_active()
        and p_company_id is not null
        and p_company_id = public.current_company_id()
        and public.permission_available_to_company(p_company_id, p_permission)
      )
      or (
        p_company_id is not null
        and p_company_id = public.current_company_id()
        and public.user_has_permission(p_permission)
        and public.permission_available_to_company(p_company_id, p_permission)
      )
    );
$$;

create or replace function public.has_company_permission(p_code text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select
    (
      public.is_super_admin()
      and not internal.company_workspace_active()
    )
    or (
      public.is_super_admin()
      and internal.company_workspace_active()
      and nullif(trim(p_code), '') is not null
      and public.permission_available_to_company(public.current_company_id(), p_code)
    )
    or (
      nullif(trim(p_code), '') is not null
      and public.user_has_permission(p_code)
      and public.permission_available_to_company(public.current_company_id(), p_code)
    );
$$;

create or replace function public.has_company_permission(
  p_company_id uuid,
  p_code text
)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select
    (
      public.is_super_admin()
      and not internal.company_workspace_active()
    )
    or (
      public.is_super_admin()
      and internal.company_workspace_active()
      and p_company_id is not null
      and p_company_id = public.current_company_id()
      and nullif(trim(p_code), '') is not null
      and public.permission_available_to_company(p_company_id, p_code)
    )
    or (
      p_company_id is not null
      and p_company_id = public.current_company_id()
      and nullif(trim(p_code), '') is not null
      and public.user_has_permission(p_code)
      and public.permission_available_to_company(p_company_id, p_code)
    );
$$;

do $$
declare
  policy_row record;
  using_sql text;
  check_sql text;
begin
  -- supabase_admin search_path includes auth, so pg_get_expr prints uid() instead of auth.uid().
  perform set_config('search_path', 'public, extensions', true);

  for policy_row in
    select
      n.nspname as schema_name,
      c.relname as table_name,
      p.polname as policy_name,
      pg_get_expr(p.polqual, p.polrelid) as using_expr,
      pg_get_expr(p.polwithcheck, p.polrelid) as check_expr
    from pg_policy p
    join pg_class c on c.oid = p.polrelid
    join pg_namespace n on n.oid = c.relnamespace
    where c.relname is distinct from 'platform_admin_contexts'
      and (
        coalesce(pg_get_expr(p.polqual, p.polrelid), '') like '%is_super_admin%'
        or coalesce(pg_get_expr(p.polwithcheck, p.polrelid), '') like '%is_super_admin%'
        or coalesce(pg_get_expr(p.polqual, p.polrelid), '') like '%profiles.is_super_admin%'
        or coalesce(pg_get_expr(p.polwithcheck, p.polrelid), '') like '%profiles.is_super_admin%'
      )
  loop
    using_sql := policy_row.using_expr;
    check_sql := policy_row.check_expr;

    if using_sql is not null then
      using_sql := replace(using_sql, 'internal.is_super_admin()', 'internal.super_admin_cross_company()');
      using_sql := replace(using_sql, 'public.is_super_admin()', 'internal.super_admin_cross_company()');
      using_sql := replace(using_sql, 'is_super_admin()', 'internal.super_admin_cross_company()');
      using_sql := regexp_replace(
        using_sql,
        'EXISTS \(\s*SELECT 1\s+FROM profiles\s+WHERE \(\(profiles\.id = auth\.uid\(\)\) AND \(profiles\.is_super_admin = true\)\)\)',
        'internal.super_admin_cross_company()',
        'g'
      );
    end if;

    if check_sql is not null then
      check_sql := replace(check_sql, 'internal.is_super_admin()', 'internal.super_admin_cross_company()');
      check_sql := replace(check_sql, 'public.is_super_admin()', 'internal.super_admin_cross_company()');
      check_sql := replace(check_sql, 'is_super_admin()', 'internal.super_admin_cross_company()');
      check_sql := regexp_replace(
        check_sql,
        'EXISTS \(\s*SELECT 1\s+FROM profiles\s+WHERE \(\(profiles\.id = auth\.uid\(\)\) AND \(profiles\.is_super_admin = true\)\)\)',
        'internal.super_admin_cross_company()',
        'g'
      );
    end if;

    if using_sql is not null and check_sql is not null then
      execute format(
        'alter policy %I on %I.%I using (%s) with check (%s)',
        policy_row.policy_name,
        policy_row.schema_name,
        policy_row.table_name,
        using_sql,
        check_sql
      );
    elsif using_sql is not null then
      execute format(
        'alter policy %I on %I.%I using (%s)',
        policy_row.policy_name,
        policy_row.schema_name,
        policy_row.table_name,
        using_sql
      );
    elsif check_sql is not null then
      execute format(
        'alter policy %I on %I.%I with check (%s)',
        policy_row.policy_name,
        policy_row.schema_name,
        policy_row.table_name,
        check_sql
      );
    end if;
  end loop;
end $$;
