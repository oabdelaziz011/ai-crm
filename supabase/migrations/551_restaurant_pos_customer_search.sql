-- POS cashiers can find a saved customer by name or phone without opening the CRM list.

create or replace function public.restaurant_pos_customer_search(
  p_company_id uuid,
  p_query text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_query text := nullif(btrim(coalesce(p_query, '')), '');
  v_rows jsonb;
begin
  if p_company_id is null then
    raise exception 'company_required';
  end if;
  if coalesce(auth.role(), '') <> 'service_role'
     and not internal.super_admin_cross_company() then
    if p_company_id is distinct from internal.current_company_id()
       or not internal.company_has_permission(p_company_id, 'restaurant.pos.manage') then
      raise exception 'restaurant_pos_forbidden';
    end if;
  end if;
  if not public.is_feature_enabled(p_company_id, 'restaurants') then
    return '[]'::jsonb;
  end if;
  if v_query is null or char_length(v_query) < 2 then
    return '[]'::jsonb;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', matched.id,
    'name', matched.name,
    'phone', matched.phone
  ) order by matched.name), '[]'::jsonb)
    into v_rows
  from (
    select
      c.id,
      c.name,
      coalesce(nullif(btrim(c.phone), ''), nullif(btrim(c.phone_e164), ''), nullif(btrim(c.phone_national), '')) as phone
    from public.customers c
    where c.company_id = p_company_id
      and (
        c.name ilike '%' || replace(replace(v_query, '%', ''), '_', '') || '%'
        or coalesce(c.phone, '') ilike '%' || replace(replace(v_query, '%', ''), '_', '') || '%'
        or coalesce(c.phone_e164, '') ilike '%' || replace(replace(v_query, '%', ''), '_', '') || '%'
        or coalesce(c.phone_national, '') ilike '%' || replace(replace(v_query, '%', ''), '_', '') || '%'
      )
    order by c.name
    limit 8
  ) matched;

  return coalesce(v_rows, '[]'::jsonb);
end;
$$;

comment on function public.restaurant_pos_customer_search(uuid, text) is
  'POS customer lookup by name or phone. Requires restaurant POS permission. Returns id, name, and phone only.';

revoke all on function public.restaurant_pos_customer_search(uuid, text) from public, anon;
grant execute on function public.restaurant_pos_customer_search(uuid, text) to authenticated, service_role;

do $$
begin
  if has_function_privilege('anon', 'public.restaurant_pos_customer_search(uuid, text)', 'execute') then
    raise exception '551 fail-closed: POS customer search is granted to anon';
  end if;
  if not has_function_privilege('authenticated', 'public.restaurant_pos_customer_search(uuid, text)', 'execute') then
    raise exception '551 fail-closed: POS customer search is not executable';
  end if;
end $$;
