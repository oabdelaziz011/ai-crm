-- Super admin can add a branch after the company reaches its frozen branch limit.
-- Company users stay bound to company_resource_limits.max_branches.

create or replace function public._enforce_company_branch_occupancy()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_limits public.company_resource_limits%rowtype;
  v_occ integer;
  v_was_occupying boolean := false;
  v_now_occupying boolean := false;
begin
  if tg_op = 'DELETE' then
    return old;
  end if;

  v_now_occupying := new.company_id is not null and new.deleted_at is null;

  if tg_op = 'UPDATE' then
    v_was_occupying := old.company_id is not null and old.deleted_at is null;
    if v_was_occupying
       and v_now_occupying
       and old.company_id is not distinct from new.company_id then
      return new;
    end if;
  end if;

  if not v_now_occupying then
    return new;
  end if;

  v_limits := public._ensure_company_resource_limits_locked(new.company_id);

  if v_limits.max_branches is null then
    return new;
  end if;

  v_occ := (
    select count(*)::integer
    from public.branches b
    where b.company_id = new.company_id
      and b.deleted_at is null
      and b.id is distinct from new.id
  );

  if v_occ < v_limits.max_branches then
    return new;
  end if;

  if public.is_super_admin()
     or coalesce(current_setting('valueor.is_super_admin', true), '') = 'true' then
    return new;
  end if;

  raise exception 'branch_limit_reached'
    using errcode = 'P0001',
          hint = 'Company branch occupancy is at or over its frozen resource limit';
end;
$$;
