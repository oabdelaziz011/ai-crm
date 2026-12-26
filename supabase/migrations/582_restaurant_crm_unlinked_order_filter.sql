-- Migration 582 — Identify restaurant orders that remain unlinked from CRM.
--
-- Adds an unlinked-only filter to the existing company CRM order list.
-- Does not rewrite historical orders or customers.
--
-- DO NOT apply to production without explicit approval.

drop function if exists public.restaurant_crm_order_list(text, text, text, text, text, uuid, date, date, integer, integer);

create or replace function public.restaurant_crm_order_list(
  p_search text default null,
  p_status text default null,
  p_payment_status text default null,
  p_fulfillment_method text default null,
  p_source_channel text default null,
  p_branch_id uuid default null,
  p_from date default null,
  p_to date default null,
  p_limit integer default 25,
  p_offset integer default 0,
  p_unlinked_only boolean default false
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
  v_limit integer := greatest(1, least(coalesce(p_limit, 25), 100));
  v_offset integer := greatest(coalesce(p_offset, 0), 0);
  v_search text := nullif(btrim(coalesce(p_search, '')), '');
  v_unlinked boolean := coalesce(p_unlinked_only, false);
  v_total integer;
  v_rows jsonb;
begin
  if v_company_id is null then
    raise exception 'company_required';
  end if;
  if not internal.restaurant_crm_can_view_orders() then
    raise exception 'restaurant_orders_forbidden';
  end if;
  if p_branch_id is not null and not exists (
    select 1 from public.branches b
    where b.id = p_branch_id and b.company_id = v_company_id and b.deleted_at is null
  ) then
    raise exception 'branch_not_found';
  end if;

  select count(*)::integer into v_total
  from public.restaurant_orders o
  left join public.customers c on c.id = o.customer_id and c.company_id = o.company_id
  where o.company_id = v_company_id
    and internal.restaurant_crm_branch_visible(o.company_id, o.branch_id)
    and (p_branch_id is null or o.branch_id = p_branch_id)
    and (p_status is null or o.status = p_status)
    and (p_payment_status is null or o.payment_status = p_payment_status)
    and (p_fulfillment_method is null or o.fulfillment_method = p_fulfillment_method)
    and (p_source_channel is null or o.source_channel = p_source_channel)
    and (p_from is null or o.created_at >= p_from::timestamptz)
    and (p_to is null or o.created_at < (p_to + 1)::timestamptz)
    and (v_unlinked is not true or o.customer_id is null)
    and (
      v_search is null
      or o.order_number ilike '%' || v_search || '%'
      or coalesce(o.display_number::text, '') ilike '%' || v_search || '%'
      or coalesce(c.name, '') ilike '%' || v_search || '%'
      or coalesce(o.guest_contact->>'name', '') ilike '%' || v_search || '%'
    );

  select coalesce(jsonb_agg(row_data order by created_at desc), '[]'::jsonb)
    into v_rows
  from (
    select
      o.created_at,
      jsonb_build_object(
        'id', o.id,
        'order_number', o.order_number,
        'display_number', o.display_number,
        'display_date', o.display_date,
        'customer_id', o.customer_id,
        'customer_name', coalesce(nullif(btrim(c.name), ''), nullif(btrim(o.guest_contact->>'name'), ''), ''),
        'source_channel', o.source_channel,
        'fulfillment_method', o.fulfillment_method,
        'branch_id', o.branch_id,
        'branch_name', coalesce(b.name, ''),
        'status', o.status,
        'payment_status', o.payment_status,
        'total', o.total,
        'currency', btrim(o.currency),
        'created_at', o.created_at,
        'unlinked', o.customer_id is null
      ) as row_data
    from public.restaurant_orders o
    left join public.customers c on c.id = o.customer_id and c.company_id = o.company_id
    left join public.branches b on b.id = o.branch_id and b.company_id = o.company_id
    where o.company_id = v_company_id
      and internal.restaurant_crm_branch_visible(o.company_id, o.branch_id)
      and (p_branch_id is null or o.branch_id = p_branch_id)
      and (p_status is null or o.status = p_status)
      and (p_payment_status is null or o.payment_status = p_payment_status)
      and (p_fulfillment_method is null or o.fulfillment_method = p_fulfillment_method)
      and (p_source_channel is null or o.source_channel = p_source_channel)
      and (p_from is null or o.created_at >= p_from::timestamptz)
      and (p_to is null or o.created_at < (p_to + 1)::timestamptz)
      and (v_unlinked is not true or o.customer_id is null)
      and (
        v_search is null
        or o.order_number ilike '%' || v_search || '%'
        or coalesce(o.display_number::text, '') ilike '%' || v_search || '%'
        or coalesce(c.name, '') ilike '%' || v_search || '%'
        or coalesce(o.guest_contact->>'name', '') ilike '%' || v_search || '%'
      )
    order by o.created_at desc
    limit v_limit offset v_offset
  ) listed;

  return jsonb_build_object(
    'rows', coalesce(v_rows, '[]'::jsonb),
    'total', coalesce(v_total, 0),
    'limit', v_limit,
    'offset', v_offset,
    'branches', coalesce((
      select jsonb_agg(jsonb_build_object('id', b.id, 'name', b.name) order by b.name)
      from public.branches b
      where b.company_id = v_company_id
        and b.deleted_at is null
        and internal.restaurant_crm_branch_visible(b.company_id, b.id)
    ), '[]'::jsonb)
  );
end;
$$;

revoke all on function public.restaurant_crm_order_list(text, text, text, text, text, uuid, date, date, integer, integer, boolean) from public, anon;
grant execute on function public.restaurant_crm_order_list(text, text, text, text, text, uuid, date, date, integer, integer, boolean) to authenticated, service_role;
