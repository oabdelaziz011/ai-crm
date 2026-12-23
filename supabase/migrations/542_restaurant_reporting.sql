-- =============================================================================
-- 542 — Restaurant reporting (Phase 7)
-- =============================================================================
-- Read-only restaurant sales, product and driver reports for the current
-- company's accessible branches. This is restaurant revenue from guests. It is
-- not ValueOR SaaS billing and reads no billing or sales_orders table.
--
-- Accounting:
--   * Dates are the order business date (display_date, branch timezone).
--   * total_sales is booked value of orders that are not cancelled.
--   * collected_revenue is money taken: paid cash, recorded terminal payments,
--     and captured online attempts. Pending, processing, failed and expired
--     attempts and unpaid cash are excluded.
--   * An order is collected once. Extra captured attempts are reported as
--     unrefunded_duplicate_captures and are not revenue.
--   * Succeeded refunds reduce net_revenue. Pending refunds do not.
--   * Money is summed in the company default currency only.
-- =============================================================================

create index if not exists idx_restaurant_orders_company_business_date
  on public.restaurant_orders (company_id, display_date, branch_id);

insert into public.permissions (code, category, module, action, description)
values
  ('restaurant.reports.view', 'Restaurants', 'Restaurants', 'View', 'View restaurant sales, product and driver reports')
on conflict (code) do update
set category = excluded.category,
    module = excluded.module,
    action = excluded.action,
    description = excluded.description,
    updated_at = now();

insert into public.feature_definition_permissions (feature_code, permission_code)
values ('restaurants', 'restaurant.reports.view')
on conflict (feature_code, permission_code) do nothing;

insert into public.platform_role_template_permissions (template_key, permission_code)
select v.template_key, v.permission_code
from (
  values
    ('admin', 'restaurant.reports.view'),
    ('manager', 'restaurant.reports.view')
) as v(template_key, permission_code)
where exists (select 1 from public.permissions p where p.code = v.permission_code)
on conflict (template_key, permission_code) do nothing;

insert into public.role_permissions (role_id, permission_id)
select r.id, p.id
from public.roles r
cross join public.permissions p
where r.company_id is not null
  and r.role_type = 'DEFAULT'
  and r.template_key in ('admin', 'manager')
  and p.code = 'restaurant.reports.view'
on conflict do nothing;

-- Branches the caller may report on. Company-wide operators keep the history of
-- removed branches.
create or replace function internal.restaurant_report_scope(
  p_branch_id uuid,
  out o_company_id uuid,
  out o_branch_ids uuid[]
)
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_all boolean;
begin
  o_company_id := internal.current_company_id();
  if o_company_id is null then
    raise exception 'company_required';
  end if;
  if not internal.company_has_permission(o_company_id, 'restaurant.reports.view')
     and not internal.super_admin_cross_company() then
    raise exception 'restaurant_reports_forbidden';
  end if;
  v_all := internal.super_admin_cross_company()
    or internal.company_has_permission(o_company_id, 'restaurant.settings.manage')
    or internal.company_has_permission(o_company_id, 'restaurant.orders.manage');

  select coalesce(array_agg(b.id), '{}'::uuid[]) into o_branch_ids
  from public.branches b
  where b.company_id = o_company_id
    and (v_all or internal.restaurant_branch_in_scope(b.id))
    and (p_branch_id is null or b.id = p_branch_id);

  if p_branch_id is not null and cardinality(o_branch_ids) = 0 then
    raise exception 'branch_forbidden';
  end if;
end;
$$;

create or replace function internal.restaurant_report_orders(
  p_company_id uuid,
  p_branch_ids uuid[],
  p_from date,
  p_to date,
  p_source text,
  p_order_type text,
  p_payment_method text,
  p_payment_status text,
  p_status text
)
returns setof public.restaurant_orders
language sql
stable
security definer
set search_path = public
as $$
  select o.*
  from public.restaurant_orders o
  where o.company_id = p_company_id
    and o.branch_id = any (p_branch_ids)
    and o.display_date between p_from and p_to
    and (nullif(p_source, '') is null or o.source_channel = p_source)
    and (nullif(p_order_type, '') is null or o.order_type = p_order_type)
    and (nullif(p_payment_method, '') is null or o.payment_method = p_payment_method)
    and (nullif(p_payment_status, '') is null or o.payment_status = p_payment_status)
    and (nullif(p_status, '') is null or o.status = p_status);
$$;

create or replace function public.restaurant_report_summary(
  p_from date default null,
  p_to date default null,
  p_branch_id uuid default null,
  p_source text default null,
  p_order_type text default null,
  p_payment_method text default null,
  p_payment_status text default null,
  p_status text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_scope record;
  v_to date := coalesce(p_to, current_date);
  v_from date := coalesce(p_from, coalesce(p_to, current_date) - 29);
  v_currency text;
  v_result jsonb;
begin
  select * into v_scope from internal.restaurant_report_scope(p_branch_id);
  if v_from > v_to then
    raise exception 'invalid_date_range';
  end if;
  select coalesce(nullif(upper(btrim(coalesce(s.default_currency, ''))), ''), 'USD')
    into v_currency
  from public.restaurant_settings s
  where s.company_id = v_scope.o_company_id;
  v_currency := coalesce(v_currency, 'USD');

  with filtered as (
    select *
    from internal.restaurant_report_orders(
      v_scope.o_company_id, v_scope.o_branch_ids, v_from, v_to,
      p_source, p_order_type, p_payment_method, p_payment_status, p_status
    )
  ),
  in_currency as (
    select * from filtered where btrim(currency) = v_currency
  ),
  captured as (
    select a.order_id, sum(a.amount) as all_amount, max(a.amount) as one_amount
    from public.restaurant_payment_attempts a
    join in_currency o on o.id = a.order_id
    where a.status in ('paid', 'partially_refunded', 'refunded')
    group by a.order_id
  ),
  refunds as (
    select f.order_id, sum(f.amount) as amount
    from public.restaurant_payment_refunds f
    join in_currency o on o.id = f.order_id
    where f.status = 'succeeded'
    group by f.order_id
  ),
  taken as (
    select
      o.id,
      case
        when o.payment_method in ('cash', 'terminal')
             and o.payment_status in ('paid', 'partially_refunded', 'refunded')
        then o.total
        else 0
      end as manual_amount,
      coalesce(c.all_amount, 0) as online_all,
      coalesce(c.one_amount, 0) as online_one,
      coalesce(r.amount, 0) as refunded
    from in_currency o
    left join captured c on c.order_id = o.id
    left join refunds r on r.order_id = o.id
  ),
  counted as (
    select
      t.id,
      t.manual_amount,
      case when t.manual_amount > 0 then t.manual_amount else t.online_one end as collected,
      t.manual_amount + t.online_all
        - case when t.manual_amount > 0 then t.manual_amount else t.online_one end as excess,
      t.refunded
    from taken t
  ),
  money as (
    select
      o.*,
      c.collected,
      greatest(c.refunded - c.excess, 0) as refunded_amount,
      greatest(c.excess - c.refunded, 0) as duplicate_unrefunded,
      case
        when c.collected = 0 then null
        when c.manual_amount > 0 then o.payment_method
        else 'online'
      end as collected_via
    from in_currency o
    join counted c on c.id = o.id
  )
  select jsonb_build_object(
    'from', v_from,
    'to', v_to,
    'currency', v_currency,
    'other_currency_orders', (select count(*) from filtered where btrim(currency) <> v_currency),
    'total_orders', (select count(*) from filtered),
    'active_orders', (select count(*) from filtered where status not in ('completed', 'cancelled')),
    'completed_orders', (select count(*) from filtered where status = 'completed'),
    'cancelled_orders', (select count(*) from filtered where status = 'cancelled'),
    'whatsapp_orders', (select count(*) from filtered where source_channel = 'whatsapp'),
    'messenger_orders', (select count(*) from filtered where source_channel = 'messenger'),
    'instagram_orders', (select count(*) from filtered where source_channel = 'instagram')
  ) || (
    select jsonb_build_object(
      'total_sales', coalesce(sum(total) filter (where status <> 'cancelled'), 0),
      'average_order_value', coalesce(round(avg(total) filter (where status <> 'cancelled'), 2), 0),
      'collected_revenue', coalesce(sum(collected), 0),
      'refunded_amount', coalesce(sum(refunded_amount), 0),
      'net_revenue', coalesce(sum(collected - refunded_amount), 0),
      'outstanding_amount', coalesce(sum(total) filter (
        where status <> 'cancelled' and collected = 0
      ), 0),
      'cash_collected', coalesce(sum(collected) filter (where collected_via = 'cash'), 0),
      'cash_on_delivery_sales', coalesce(sum(collected) filter (
        where collected_via = 'cash' and order_type = 'delivery'
      ), 0),
      'cash_pending_amount', coalesce(sum(total) filter (
        where status <> 'cancelled' and payment_status = 'cod_pending'
      ), 0),
      'online_payment_sales', coalesce(sum(collected) filter (where collected_via = 'online'), 0),
      'terminal_sales', coalesce(sum(collected) filter (where collected_via = 'terminal'), 0),
      'unrefunded_duplicate_captures', coalesce(sum(duplicate_unrefunded), 0),
      'delivery_fees', coalesce(sum(delivery_fee) filter (where status <> 'cancelled'), 0),
      'tax_amount', coalesce(sum(tax_amount) filter (where status <> 'cancelled'), 0)
    )
    from money
  ) || jsonb_build_object(
    'by_channel', coalesce((
      select jsonb_agg(to_jsonb(g) order by g.orders desc, g.source_channel)
      from (
        select source_channel,
               count(*) as orders,
               count(*) filter (where status = 'cancelled') as cancelled,
               coalesce(sum(total) filter (where status <> 'cancelled'), 0) as sales,
               coalesce(sum(collected - refunded_amount), 0) as net_revenue
        from money group by source_channel
      ) g
    ), '[]'::jsonb),
    'by_branch', coalesce((
      select jsonb_agg(to_jsonb(g) order by g.sales desc, g.branch_name)
      from (
        select m.branch_id,
               b.name as branch_name,
               count(*) as orders,
               count(*) filter (where m.status = 'cancelled') as cancelled,
               coalesce(sum(m.total) filter (where m.status <> 'cancelled'), 0) as sales,
               coalesce(sum(m.collected - m.refunded_amount), 0) as net_revenue
        from money m join public.branches b on b.id = m.branch_id
        group by m.branch_id, b.name
      ) g
    ), '[]'::jsonb),
    'by_zone', coalesce((
      select jsonb_agg(to_jsonb(g) order by g.orders desc, g.zone_name)
      from (
        select m.delivery_zone_id as zone_id,
               z.name as zone_name,
               count(*) as orders,
               coalesce(sum(m.total) filter (where m.status <> 'cancelled'), 0) as sales,
               coalesce(sum(m.delivery_fee) filter (where m.status <> 'cancelled'), 0) as delivery_fees
        from money m
        left join public.restaurant_delivery_zones z on z.id = m.delivery_zone_id
        where m.order_type = 'delivery'
        group by m.delivery_zone_id, z.name
      ) g
    ), '[]'::jsonb),
    'by_order_type', coalesce((
      select jsonb_agg(to_jsonb(g) order by g.order_type)
      from (
        select order_type, count(*) as orders,
               coalesce(sum(total) filter (where status <> 'cancelled'), 0) as sales
        from money group by order_type
      ) g
    ), '[]'::jsonb),
    'by_payment_method', coalesce((
      select jsonb_agg(to_jsonb(g) order by g.payment_method)
      from (
        select payment_method, count(*) as orders,
               coalesce(sum(total) filter (where status <> 'cancelled'), 0) as sales,
               coalesce(sum(collected - refunded_amount), 0) as net_revenue
        from money group by payment_method
      ) g
    ), '[]'::jsonb),
    'by_payment_status', coalesce((
      select jsonb_agg(to_jsonb(g) order by g.payment_status)
      from (
        select payment_status, count(*) as orders, coalesce(sum(total), 0) as total
        from money group by payment_status
      ) g
    ), '[]'::jsonb),
    'by_status', coalesce((
      select jsonb_agg(to_jsonb(g) order by g.status)
      from (
        select status, count(*) as orders, coalesce(sum(total), 0) as total
        from money group by status
      ) g
    ), '[]'::jsonb),
    'top_products', coalesce((
      select jsonb_agg(to_jsonb(g) order by g.quantity desc, g.product_name)
      from (
        select i.product_id, i.product_name,
               sum(i.quantity) as quantity,
               sum(i.line_subtotal) as gross_sales
        from public.restaurant_order_items i
        join money m on m.id = i.order_id
        where m.status <> 'cancelled'
        group by i.product_id, i.product_name
        order by sum(i.quantity) desc, i.product_name
        limit 10
      ) g
    ), '[]'::jsonb),
    'daily', coalesce((
      select jsonb_agg(to_jsonb(g) order by g.date)
      from (
        select display_date as date,
               count(*) as orders,
               coalesce(sum(total) filter (where status <> 'cancelled'), 0) as sales,
               coalesce(sum(collected - refunded_amount), 0) as net_revenue
        from money group by display_date
      ) g
    ), '[]'::jsonb)
  )
  into v_result;

  return v_result;
end;
$$;

create or replace function public.restaurant_report_products(
  p_from date default null,
  p_to date default null,
  p_branch_id uuid default null,
  p_source text default null,
  p_order_type text default null,
  p_limit integer default 50
)
returns table (
  product_id uuid,
  product_name text,
  currency text,
  quantity bigint,
  order_count bigint,
  gross_sales numeric
)
language plpgsql
stable
security definer
set search_path = public, internal
as $$
#variable_conflict use_column
declare
  v_scope record;
  v_to date := coalesce(p_to, current_date);
  v_from date := coalesce(p_from, coalesce(p_to, current_date) - 29);
begin
  select * into v_scope from internal.restaurant_report_scope(p_branch_id);
  if v_from > v_to then
    raise exception 'invalid_date_range';
  end if;
  return query
  select
    i.product_id,
    i.product_name,
    btrim(i.currency)::text,
    sum(i.quantity)::bigint,
    count(distinct i.order_id)::bigint,
    sum(i.line_subtotal)
  from internal.restaurant_report_orders(
    v_scope.o_company_id, v_scope.o_branch_ids, v_from, v_to,
    p_source, p_order_type, null, null, null
  ) o
  join public.restaurant_order_items i on i.order_id = o.id
  where o.status <> 'cancelled'
  group by i.product_id, i.product_name, btrim(i.currency)
  order by sum(i.quantity) desc, i.product_name
  limit least(greatest(coalesce(p_limit, 50), 1), 500);
end;
$$;

create or replace function public.restaurant_report_drivers(
  p_from date default null,
  p_to date default null,
  p_branch_id uuid default null
)
returns table (
  driver_id uuid,
  driver_name text,
  assignments bigint,
  delivered bigint,
  failed bigint,
  returned bigint,
  cancelled bigint,
  active bigint,
  avg_delivery_minutes numeric,
  delivery_fees numeric
)
language plpgsql
stable
security definer
set search_path = public, internal
as $$
#variable_conflict use_column
declare
  v_scope record;
  v_to date := coalesce(p_to, current_date);
  v_from date := coalesce(p_from, coalesce(p_to, current_date) - 29);
begin
  select * into v_scope from internal.restaurant_report_scope(p_branch_id);
  if v_from > v_to then
    raise exception 'invalid_date_range';
  end if;
  return query
  select
    d.id,
    d.name,
    count(a.id)::bigint,
    count(a.id) filter (where a.status = 'delivered')::bigint,
    count(a.id) filter (where a.status = 'failed')::bigint,
    count(a.id) filter (where a.status = 'returned')::bigint,
    count(a.id) filter (where a.status = 'cancelled')::bigint,
    count(a.id) filter (where a.status in ('assigned', 'picked_up', 'out_for_delivery'))::bigint,
    round((avg(extract(epoch from (a.delivered_at - a.assigned_at)) / 60)
      filter (where a.status = 'delivered'))::numeric, 1),
    coalesce(sum(o.delivery_fee) filter (where a.status = 'delivered'), 0)
  from internal.restaurant_report_orders(
    v_scope.o_company_id, v_scope.o_branch_ids, v_from, v_to,
    null, 'delivery', null, null, null
  ) o
  join public.restaurant_delivery_assignments a on a.order_id = o.id
  join public.restaurant_drivers d on d.id = a.driver_id
  group by d.id, d.name
  order by count(a.id) filter (where a.status = 'delivered') desc, d.name;
end;
$$;

revoke all on function internal.restaurant_report_scope(uuid) from public, anon, authenticated;
revoke all on function internal.restaurant_report_orders(uuid, uuid[], date, date, text, text, text, text, text) from public, anon, authenticated;

revoke all on function public.restaurant_report_summary(date, date, uuid, text, text, text, text, text) from public, anon;
revoke all on function public.restaurant_report_products(date, date, uuid, text, text, integer) from public, anon;
revoke all on function public.restaurant_report_drivers(date, date, uuid) from public, anon;
grant execute on function public.restaurant_report_summary(date, date, uuid, text, text, text, text, text) to authenticated, service_role;
grant execute on function public.restaurant_report_products(date, date, uuid, text, text, integer) to authenticated, service_role;
grant execute on function public.restaurant_report_drivers(date, date, uuid) to authenticated, service_role;

do $$
begin
  if to_regprocedure('public.restaurant_report_summary(date, date, uuid, text, text, text, text, text)') is null
     or to_regprocedure('public.restaurant_report_products(date, date, uuid, text, text, integer)') is null
     or to_regprocedure('public.restaurant_report_drivers(date, date, uuid)') is null then
    raise exception '542 fail-closed: report RPCs missing';
  end if;

  if has_function_privilege('anon', 'public.restaurant_report_summary(date, date, uuid, text, text, text, text, text)', 'execute')
     or has_function_privilege('anon', 'public.restaurant_report_products(date, date, uuid, text, text, integer)', 'execute')
     or has_function_privilege('anon', 'public.restaurant_report_drivers(date, date, uuid)', 'execute')
     or has_function_privilege('authenticated', 'internal.restaurant_report_orders(uuid, uuid[], date, date, text, text, text, text, text)', 'execute') then
    raise exception '542 fail-closed: report grants are too wide';
  end if;

  if not exists (
    select 1 from public.feature_definition_permissions
    where feature_code = 'restaurants' and permission_code = 'restaurant.reports.view'
  ) then
    raise exception '542 fail-closed: restaurant report permission not mapped to restaurants';
  end if;

  if (
    select count(*)
    from public.platform_role_template_permissions
    where permission_code = 'restaurant.reports.view'
      and template_key in ('admin', 'manager')
  ) <> 2 then
    raise exception '542 fail-closed: admin or manager template missing restaurant report permission';
  end if;
end $$;
