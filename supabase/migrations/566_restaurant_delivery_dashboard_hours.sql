-- =============================================================================
-- 566 — Delivery dashboard includes recent delivered orders, and driver shifts
-- honor every working period stored on the branch or driver hours.
-- Order amounts, currency, and lifecycle rules stay unchanged.
-- =============================================================================

create or replace function public.restaurant_delivery_trip_list(p_branch_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid;
begin
  v_company_id := internal.restaurant_assert_branch_permission(
    p_branch_id,
    array['restaurant.drivers.view', 'restaurant.drivers.manage', 'restaurant.delivery.assign'],
    'restaurant_delivery_forbidden'
  );

  return coalesce((
    select jsonb_agg(row_data order by sort_open desc, created_at desc)
    from (
      select
        o.created_at,
        case when coalesce(o.delivery_status, 'unassigned') = 'delivered' then 0 else 1 end as sort_open,
        jsonb_build_object(
          'order_id', o.id,
          'order_number', o.order_number,
          'display_number', o.display_number,
          'display_date', o.display_date,
          'branch_id', o.branch_id,
          'branch_name', b.name,
          'zone_id', o.delivery_zone_id,
          'zone_name', z.name,
          'driver_id', a.driver_id,
          'driver_name', d.name,
          'order_status', o.status,
          'delivery_status', coalesce(o.delivery_status, 'unassigned'),
          'trip_id', t.id,
          'trip_status', t.status,
          'trip_opened_at', t.opened_at,
          'waiting_minutes', greatest(0, floor(extract(epoch from (now() - coalesce(t.opened_at, o.updated_at, o.created_at))) / 60)::integer),
          'created_at', o.created_at,
          'address', o.delivery_address_snapshot
        ) as row_data
      from public.restaurant_orders o
      join public.branches b on b.id = o.branch_id
      left join public.restaurant_delivery_zones z on z.id = o.delivery_zone_id
      left join public.restaurant_delivery_trip_orders link on link.order_id = o.id
      left join public.restaurant_delivery_trips t on t.id = link.trip_id and t.status <> 'cancelled'
      left join public.restaurant_delivery_assignments a
        on a.order_id = o.id
       and a.status in ('assigned', 'picked_up', 'out_for_delivery', 'delivered')
      left join public.restaurant_drivers d on d.id = a.driver_id
      where o.company_id = v_company_id
        and o.branch_id = p_branch_id
        and o.order_type = 'delivery'
        and o.status is distinct from 'cancelled'
        and (
          coalesce(o.delivery_status, 'unassigned') is distinct from 'delivered'
          or o.updated_at >= now() - interval '7 days'
        )
      order by sort_open desc, o.created_at desc
      limit 100
    ) listed
  ), '[]'::jsonb);
end;
$$;

create or replace function internal.restaurant_driver_on_shift(
  p_hours jsonb,
  p_timezone text
)
returns boolean
language plpgsql
stable
set search_path = public
as $$
declare
  v_timezone text;
  v_local timestamp;
  v_time text;
  v_today jsonb;
  v_previous jsonb;
  v_period jsonb;
  v_open text;
  v_close text;
begin
  if p_hours is null or p_hours = '{}'::jsonb then
    return true;
  end if;
  select tz.name into v_timezone from pg_catalog.pg_timezone_names tz where tz.name = p_timezone;
  v_local := now() at time zone coalesce(v_timezone, 'UTC');
  v_time := to_char(v_local, 'HH24:MI');
  v_today := p_hours -> lower(to_char(v_local, 'FMDay'));
  v_previous := p_hours -> lower(to_char(v_local - interval '1 day', 'FMDay'));

  if v_today is not null and not coalesce((v_today->>'closed')::boolean, false) then
    for v_period in
      select value
      from jsonb_array_elements(
        case
          when jsonb_typeof(v_today -> 'periods') = 'array' and jsonb_array_length(v_today -> 'periods') > 0
            then v_today -> 'periods'
          else jsonb_build_array(jsonb_build_object('open', v_today->>'open', 'close', v_today->>'close'))
        end
      )
    loop
      v_open := v_period->>'open';
      v_close := v_period->>'close';
      if v_open is null or v_close is null then
        continue;
      end if;
      if v_open = v_close then
        return true;
      elsif v_open < v_close then
        if v_time >= v_open and v_time < v_close then
          return true;
        end if;
      elsif v_time >= v_open then
        return true;
      end if;
    end loop;
  end if;

  if v_previous is null or coalesce((v_previous->>'closed')::boolean, false) then
    return false;
  end if;

  for v_period in
    select value
    from jsonb_array_elements(
      case
        when jsonb_typeof(v_previous -> 'periods') = 'array' and jsonb_array_length(v_previous -> 'periods') > 0
          then v_previous -> 'periods'
        else jsonb_build_array(jsonb_build_object('open', v_previous->>'open', 'close', v_previous->>'close'))
      end
    )
  loop
    v_open := v_period->>'open';
    v_close := v_period->>'close';
    if v_open is not null and v_close is not null and v_open > v_close and v_time < v_close then
      return true;
    end if;
  end loop;

  return false;
end;
$$;
