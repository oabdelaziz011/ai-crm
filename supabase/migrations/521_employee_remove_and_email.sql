-- Removing an employee clears company_id. A remaining department_id then fails
-- profiles.department_id requires profiles.company_id. Clear the department with the company.
-- Company admins can also change an employee login email in auth.users and profiles together.

create or replace function internal.remove_company_employee(p_user_id uuid)
returns void
language plpgsql
security definer
set search_path to internal, public
as $$
declare
  v_company_id uuid;
  v_target_company_id uuid;
  v_is_super boolean;
begin
  if auth.uid() is null then
    raise exception 'Unauthorized';
  end if;

  if p_user_id is null then
    raise exception 'User required';
  end if;

  if p_user_id = auth.uid() then
    raise exception 'Cannot remove yourself';
  end if;

  select company_id into v_target_company_id
  from public.profiles
  where id = p_user_id;

  if v_target_company_id is null then
    raise exception 'Employee not found';
  end if;

  v_company_id := public.current_company_id();
  v_is_super := public.is_super_admin();

  if not v_is_super and (v_company_id is null or v_company_id <> v_target_company_id) then
    raise exception 'Forbidden';
  end if;

  if not (
    v_is_super
    or public.user_has_permission('users.delete')
    or public.user_has_permission('employees.manage')
    or public.user_has_permission('users.edit')
  ) then
    raise exception 'Forbidden';
  end if;

  if exists (
    select 1 from public.profiles where id = p_user_id and is_super_admin = true
  ) then
    raise exception 'Cannot remove a platform administrator';
  end if;

  delete from public.user_roles
  where user_id = p_user_id
    and role_id in (
      select r.id from public.roles r where r.company_id = v_target_company_id
    );

  delete from public.user_branch_assignments
  where user_id = p_user_id
    and company_id = v_target_company_id;

  update public.profiles
  set
    company_id = null,
    department_id = null,
    department = null,
    is_active = false,
    updated_at = now()
  where id = p_user_id;
end;
$$;

create or replace function public.update_company_employee_email(p_user_id uuid, p_email text)
returns jsonb
language plpgsql
security definer
set search_path to public, auth
as $$
declare
  v_email text := lower(trim(coalesce(p_email, '')));
  v_company_id uuid;
  v_target public.profiles%rowtype;
  v_confirmed boolean;
begin
  if auth.uid() is null then
    raise exception 'Unauthorized';
  end if;

  if p_user_id is null then
    raise exception 'User required';
  end if;

  if v_email = '' or v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' then
    raise exception 'invalid_email';
  end if;

  select * into v_target
  from public.profiles
  where id = p_user_id;

  if v_target.id is null or v_target.company_id is null then
    raise exception 'Employee not found';
  end if;

  if coalesce(v_target.is_super_admin, false) then
    raise exception 'Cannot change a platform administrator email';
  end if;

  v_company_id := public.current_company_id();
  if not public.is_super_admin() and (v_company_id is null or v_company_id <> v_target.company_id) then
    raise exception 'Forbidden';
  end if;

  if not (
    public.is_super_admin()
    or public.user_has_permission('employees.manage')
    or public.user_has_permission('users.edit')
  ) then
    raise exception 'Forbidden';
  end if;

  if exists (
    select 1
    from auth.users u
    where lower(u.email) = v_email
      and u.id <> p_user_id
  ) or exists (
    select 1
    from public.profiles p
    where lower(p.email) = v_email
      and p.id <> p_user_id
  ) then
    raise exception 'email_exists';
  end if;

  begin
    update auth.users
    set email = v_email,
        updated_at = now()
    where id = p_user_id;

    update auth.identities
    set identity_data = jsonb_set(coalesce(identity_data, '{}'::jsonb), '{email}', to_jsonb(v_email), true),
        updated_at = now()
    where user_id = p_user_id;
  exception
    when unique_violation then
      raise exception 'email_exists';
  end;

  -- Self-service profile updates cannot change email. This admin path is the allowed exception.
  perform set_config('valueor.allow_privileged_profile_update', 'on', true);

  update public.profiles
  set email = v_email,
      updated_at = now()
  where id = p_user_id;

  perform set_config('valueor.allow_privileged_profile_update', 'off', true);

  if p_user_id is distinct from auth.uid() then
    update app_runtime.auth_sessions
    set revoked_at = now()
    where user_id = p_user_id
      and revoked_at is null;
  end if;

  select u.email_confirmed_at is not null
    into v_confirmed
  from auth.users u
  where u.id = p_user_id;

  return jsonb_build_object(
    'email', v_email,
    'email_confirmed', coalesce(v_confirmed, false)
  );
end;
$$;

revoke all on function public.update_company_employee_email(uuid, text) from public, anon;
grant execute on function public.update_company_employee_email(uuid, text) to authenticated;
grant execute on function public.update_company_employee_email(uuid, text) to service_role;
