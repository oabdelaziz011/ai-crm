-- =============================================================================
-- 559 — Settings-owned tax and service, restaurant currency cascade,
--       and a kitchen column for delivery tickets that are out for delivery.
-- =============================================================================

alter table public.restaurant_settings
  add column if not exists tax_enabled boolean not null default false,
  add column if not exists service_enabled boolean not null default false,
  add column if not exists service_percent numeric(6,3) not null default 0;

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'restaurant_settings_service_percent_check'
  ) then
    alter table public.restaurant_settings
      add constraint restaurant_settings_service_percent_check
      check (service_percent >= 0 and service_percent <= 100);
  end if;
end;
$$;

update public.restaurant_settings
set tax_enabled = true
where tax_enabled = false
  and tax_mode is not null
  and coalesce(tax_percent, 0) > 0;

do $$
declare
  r record;
begin
  for r in
    select conname
    from pg_constraint
    where conrelid = 'public.restaurant_kitchen_tickets'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%status%'
  loop
    execute format('alter table public.restaurant_kitchen_tickets drop constraint %I', r.conname);
  end loop;
end;
$$;

alter table public.restaurant_kitchen_tickets
  add constraint restaurant_kitchen_tickets_status_check
  check (status in ('new', 'preparing', 'ready', 'served', 'out_for_delivery', 'completed', 'cancelled'));

alter table public.restaurant_orders
  drop constraint if exists restaurant_orders_kitchen_status_check;
alter table public.restaurant_orders
  add constraint restaurant_orders_kitchen_status_check
  check (kitchen_status in ('new', 'preparing', 'ready', 'served', 'out_for_delivery', 'completed'));

create or replace function internal.restaurant_apply_currency(p_company_id uuid, p_currency text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_currency text := nullif(upper(btrim(coalesce(p_currency, ''))), '');
begin
  if p_company_id is null or v_currency is null or v_currency !~ '^[A-Z]{3}$' then
    return;
  end if;

  update public.catalog_products
  set currency = v_currency,
      updated_at = now()
  where company_id = p_company_id
    and product_type = 'restaurant_menu'
    and currency is distinct from v_currency;

  update public.restaurant_carts
  set currency = v_currency,
      last_priced_at = null,
      last_pricing_breakdown = null
  where company_id = p_company_id
    and status = 'open'
    and currency is distinct from v_currency;
end;
$$;

do $$
declare
  v_row record;
begin
  for v_row in
    select company_id, default_currency
    from public.restaurant_settings
    where default_currency is not null
  loop
    perform internal.restaurant_apply_currency(v_row.company_id, v_row.default_currency);
  end loop;
end;
$$;

drop function if exists public.restaurant_settings_save(boolean, text, text, text, text, numeric, integer, text, text);

create or replace function public.restaurant_settings_save(
  p_enabled boolean,
  p_business_type text,
  p_default_currency text,
  p_default_content_language text,
  p_tax_mode text,
  p_tax_percent numeric,
  p_cart_ttl_minutes integer,
  p_description text,
  p_ordering_instructions text,
  p_tax_enabled boolean default null,
  p_service_enabled boolean default null,
  p_service_percent numeric default null
)
returns public.restaurant_settings
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
  v_row public.restaurant_settings;
  v_currency text := nullif(upper(btrim(coalesce(p_default_currency, ''))), '');
  v_language text := nullif(btrim(coalesce(p_default_content_language, '')), '');
  v_tax_mode text := nullif(btrim(coalesce(p_tax_mode, '')), '');
  v_tax_enabled boolean;
  v_service_enabled boolean;
  v_service_percent numeric(6,3);
  v_existing public.restaurant_settings;
begin
  if v_company_id is null then
    raise exception 'company_required';
  end if;
  if not internal.company_has_permission(v_company_id, 'restaurant.settings.manage')
     and not internal.super_admin_cross_company() then
    raise exception 'restaurant_settings_forbidden';
  end if;
  if coalesce(p_business_type, '') not in ('restaurant', 'cafe') then
    raise exception 'invalid_business_type';
  end if;
  if v_language is not null and v_language not in ('ar', 'en', 'de') then
    raise exception 'unsupported_language';
  end if;
  if v_tax_mode is not null and v_tax_mode not in ('inclusive', 'exclusive') then
    raise exception 'invalid_tax_mode';
  end if;
  if p_tax_percent is null or p_tax_percent < 0 or p_tax_percent > 100 then
    raise exception 'invalid_tax_percent';
  end if;
  if p_cart_ttl_minutes is not null and p_cart_ttl_minutes <= 0 then
    raise exception 'invalid_cart_ttl';
  end if;
  if v_currency is not null and v_currency !~ '^[A-Z]{3}$' then
    raise exception 'invalid_currency';
  end if;
  if p_service_percent is not null and (p_service_percent < 0 or p_service_percent > 100) then
    raise exception 'invalid_service_percent';
  end if;

  select * into v_existing
  from public.restaurant_settings
  where company_id = v_company_id;

  v_tax_enabled := coalesce(p_tax_enabled, v_existing.tax_enabled, false);
  v_service_enabled := coalesce(p_service_enabled, v_existing.service_enabled, false);
  v_service_percent := coalesce(p_service_percent, v_existing.service_percent, 0);

  if v_tax_enabled and (v_tax_mode is null or p_tax_percent <= 0) then
    raise exception 'invalid_tax_percent';
  end if;
  if not v_tax_enabled then
    v_tax_mode := null;
  end if;

  insert into public.restaurant_settings (
    company_id, enabled, business_type, default_currency, default_content_language,
    tax_mode, tax_percent, tax_enabled, service_enabled, service_percent,
    cart_ttl_minutes, description, ordering_instructions, status
  ) values (
    v_company_id,
    coalesce(p_enabled, false),
    p_business_type,
    v_currency,
    v_language,
    v_tax_mode,
    case when v_tax_enabled then p_tax_percent else 0 end,
    v_tax_enabled,
    v_service_enabled,
    case when v_service_enabled then v_service_percent else 0 end,
    p_cart_ttl_minutes,
    nullif(btrim(coalesce(p_description, '')), ''),
    nullif(btrim(coalesce(p_ordering_instructions, '')), ''),
    case when coalesce(p_enabled, false) then 'active' else 'disabled' end
  )
  on conflict (company_id) do update
  set enabled = excluded.enabled,
      business_type = excluded.business_type,
      default_currency = excluded.default_currency,
      default_content_language = excluded.default_content_language,
      tax_mode = excluded.tax_mode,
      tax_percent = excluded.tax_percent,
      tax_enabled = excluded.tax_enabled,
      service_enabled = excluded.service_enabled,
      service_percent = excluded.service_percent,
      cart_ttl_minutes = excluded.cart_ttl_minutes,
      description = excluded.description,
      ordering_instructions = excluded.ordering_instructions,
      status = excluded.status,
      updated_at = now()
  returning * into v_row;

  perform internal.restaurant_apply_currency(v_company_id, v_row.default_currency);
  return v_row;
end;
$$;

revoke all on function public.restaurant_settings_save(boolean, text, text, text, text, numeric, integer, text, text, boolean, boolean, numeric) from public, anon;
grant execute on function public.restaurant_settings_save(boolean, text, text, text, text, numeric, integer, text, text, boolean, boolean, numeric) to authenticated, service_role;

create or replace function public.restaurant_pos_fee_settings()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
  v_settings public.restaurant_settings;
begin
  if v_company_id is null then
    raise exception 'company_required';
  end if;
  if not internal.company_has_permission(v_company_id, 'restaurant.pos.manage')
     and not internal.company_has_permission(v_company_id, 'restaurant.settings.view')
     and not internal.company_has_permission(v_company_id, 'restaurant.settings.manage')
     and not internal.super_admin_cross_company() then
    raise exception 'restaurant_pos_forbidden';
  end if;

  select * into v_settings
  from public.restaurant_settings
  where company_id = v_company_id;

  return jsonb_build_object(
    'currency', coalesce(nullif(upper(btrim(coalesce(v_settings.default_currency, ''))), ''), 'USD'),
    'taxEnabled', coalesce(v_settings.tax_enabled, false),
    'taxMode', case when coalesce(v_settings.tax_enabled, false) then v_settings.tax_mode else null end,
    'taxPercent', case when coalesce(v_settings.tax_enabled, false) then coalesce(v_settings.tax_percent, 0) else 0 end,
    'serviceEnabled', coalesce(v_settings.service_enabled, false),
    'servicePercent', case when coalesce(v_settings.service_enabled, false) then coalesce(v_settings.service_percent, 0) else 0 end
  );
end;
$$;

revoke all on function public.restaurant_pos_fee_settings() from public, anon;
grant execute on function public.restaurant_pos_fee_settings() to authenticated, service_role;

create or replace function internal.restaurant_cart_price_breakdown(p_cart public.restaurant_carts)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_item public.restaurant_cart_items;
  v_modifier_ids uuid[];
  v_line jsonb;
  v_items jsonb := '[]'::jsonb;
  v_subtotal numeric(14,2) := 0;
  v_discount numeric(12,2) := 0;
  v_taxable numeric(14,2) := 0;
  v_delivery numeric(12,2) := 0;
  v_tax numeric(12,2) := 0;
  v_total numeric(14,2) := 0;
  v_tax_mode text;
  v_tax_percent numeric(6,3) := 0;
  v_tax_enabled boolean := false;
  v_service_enabled boolean := false;
  v_service_percent numeric(6,3) := 0;
  v_service numeric(12,2) := 0;
  v_currency text;
begin
  if p_cart.fulfillment_method = 'delivery' then
    if not exists (
      select 1
      from public.restaurant_branch_settings bs
      where bs.branch_id = p_cart.branch_id
        and bs.company_id = p_cart.company_id
        and bs.delivery_enabled = true
    ) then
      raise exception 'delivery_disabled';
    end if;
    if p_cart.delivery_zone_id is null then
      raise exception 'delivery_zone_required';
    end if;
    select z.delivery_fee into v_delivery
    from public.restaurant_delivery_zones z
    where z.id = p_cart.delivery_zone_id
      and z.company_id = p_cart.company_id
      and z.branch_id = p_cart.branch_id
      and z.is_active = true;
    if not found then
      raise exception 'delivery_zone_inactive';
    end if;
  elsif p_cart.fulfillment_method = 'pickup' then
    if not exists (
      select 1
      from public.restaurant_branch_settings bs
      where bs.branch_id = p_cart.branch_id
        and bs.company_id = p_cart.company_id
        and bs.pickup_enabled = true
    ) then
      raise exception 'pickup_disabled';
    end if;
    v_delivery := 0;
  else
    v_delivery := 0;
  end if;

  select
    s.tax_mode,
    coalesce(s.tax_percent, 0),
    coalesce(s.tax_enabled, false),
    coalesce(s.service_enabled, false),
    coalesce(s.service_percent, 0),
    nullif(upper(btrim(coalesce(s.default_currency, ''))), '')
    into v_tax_mode, v_tax_percent, v_tax_enabled, v_service_enabled, v_service_percent, v_currency
  from public.restaurant_settings s
  where s.company_id = p_cart.company_id;

  if not coalesce(v_tax_enabled, false) then
    v_tax_mode := null;
    v_tax_percent := 0;
  end if;
  v_tax_percent := coalesce(v_tax_percent, 0);
  v_currency := coalesce(v_currency, nullif(btrim(p_cart.currency), ''), 'USD');

  for v_item in
    select i.*
    from public.restaurant_cart_items i
    where i.cart_id = p_cart.id
      and i.company_id = p_cart.company_id
    order by i.sort_order, i.created_at, i.id
  loop
    v_modifier_ids := internal.restaurant_cart_item_modifier_ids(v_item.id, p_cart.company_id);

    v_line := internal.restaurant_price_line(
      p_cart.company_id,
      p_cart.branch_id,
      v_item.product_id,
      v_item.variant_id,
      v_modifier_ids,
      v_item.quantity,
      v_currency,
      v_item.id,
      v_item.special_instructions,
      v_item.item_notes,
      v_item.sort_order
    );
    v_items := v_items || jsonb_build_array(v_line);
    v_subtotal := v_subtotal + (v_line->>'line_subtotal')::numeric;
  end loop;

  v_subtotal := round(v_subtotal, 2);
  if p_cart.source_channel = 'pos' then
    v_discount := round(least(greatest(coalesce(p_cart.pos_discount_amount, 0), 0), v_subtotal), 2);
  end if;
  v_taxable := round(v_subtotal - v_discount, 2);
  if p_cart.fulfillment_method = 'dine_in' and coalesce(v_service_enabled, false) then
    v_service_percent := least(greatest(coalesce(v_service_percent, 0), 0), 100);
    v_service := round(v_taxable * v_service_percent / 100, 2);
  else
    v_service_percent := 0;
    v_service := 0;
  end if;
  v_taxable := round(v_taxable + v_service, 2);

  if v_tax_mode is null or v_tax_percent = 0 then
    v_tax := 0;
    v_total := round(v_taxable + v_delivery, 2);
  elsif v_tax_mode = 'inclusive' then
    v_tax := round(v_taxable - (v_taxable / (1 + (v_tax_percent / 100))), 2);
    v_total := round(v_taxable + v_delivery, 2);
  elsif v_tax_mode = 'exclusive' then
    v_tax := round(v_taxable * v_tax_percent / 100, 2);
    v_total := round(v_taxable + v_delivery + v_tax, 2);
  else
    v_tax := 0;
    v_total := round(v_taxable + v_delivery, 2);
  end if;

  return jsonb_build_object(
    'currency', v_currency,
    'items', v_items,
    'subtotal', v_subtotal,
    'discount_amount', v_discount,
    'service_percent', v_service_percent,
    'service_amount', v_service,
    'delivery_fee', v_delivery,
    'tax_mode', v_tax_mode,
    'tax_percent', v_tax_percent,
    'tax_amount', v_tax,
    'total', v_total
  );
end;
$$;

create or replace function internal.restaurant_kitchen_refresh_order(p_order_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_stages constant text[] := array['new', 'preparing', 'ready', 'out_for_delivery', 'served', 'completed'];
  v_status text;
begin
  select case
      when bool_or(t.status = 'preparing') then 'preparing'
      else v_stages[min(array_position(v_stages, t.status))]
    end
    into v_status
  from public.restaurant_kitchen_tickets t
  where t.order_id = p_order_id
    and t.status <> 'cancelled';
  if v_status is not null then
    update public.restaurant_orders
    set kitchen_status = v_status
    where id = p_order_id
      and kitchen_status is distinct from v_status;
  end if;
end;
$$;

create or replace function internal.restaurant_kitchen_sync_delivery(p_order_id uuid, p_status text)
returns void
language plpgsql
security definer
set search_path = public, internal
as $$
begin
  if p_status = 'out_for_delivery' then
    update public.restaurant_kitchen_tickets
    set status = 'out_for_delivery'
    where order_id = p_order_id
      and status in ('ready', 'served');
    perform internal.restaurant_kitchen_refresh_order(p_order_id);
  elsif p_status in ('completed', 'delivered') then
    update public.restaurant_kitchen_tickets
    set status = 'completed',
        completed_at = coalesce(completed_at, now())
    where order_id = p_order_id
      and status in ('ready', 'served', 'out_for_delivery');
    perform internal.restaurant_kitchen_refresh_order(p_order_id);
  end if;
end;
$$;

create or replace function public.restaurant_kitchen_queue(p_branch_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid;
  v_target integer;
begin
  v_company_id := internal.restaurant_assert_branch_permission(
    p_branch_id,
    array['restaurant.kitchen.view', 'restaurant.kitchen.manage'],
    'restaurant_kitchen_forbidden'
  );
  select s.kitchen_target_minutes into v_target
  from public.restaurant_settings s
  where s.company_id = v_company_id;
  v_target := coalesce(v_target, 20);

  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'ticket_id', t.id,
      'sequence', t.sequence,
      'status', t.status,
      'order_id', o.id,
      'order_number', o.order_number,
      'display_number', o.display_number,
      'display_date', o.display_date,
      'order_type', o.order_type,
      'order_status', o.status,
      'delivery_status', o.delivery_status,
      'source_channel', o.source_channel,
      'table_name', tb.name,
      'created_at', t.created_at,
      'age_minutes', floor(extract(epoch from (now() - t.created_at)) / 60)::integer,
      'target_minutes', v_target,
      'overdue', t.status in ('new', 'preparing')
        and now() - t.created_at > make_interval(mins => v_target),
      'items', coalesce((
        select jsonb_agg(jsonb_build_object(
          'order_item_id', i.order_item_id,
          'product_name', i.product_name,
          'quantity', i.quantity,
          'variant', i.variant_snapshot,
          'modifiers', i.modifiers_snapshot,
          'special_instructions', i.special_instructions,
          'item_notes', i.item_notes
        ) order by i.sort_order, i.id)
        from public.restaurant_kitchen_ticket_items i
        where i.ticket_id = t.id
      ), '[]'::jsonb)
    ) order by t.created_at, t.sequence)
    from public.restaurant_kitchen_tickets t
    join public.restaurant_orders o on o.id = t.order_id
    left join public.restaurant_tables tb on tb.id = o.table_id
    where t.company_id = v_company_id
      and t.branch_id = p_branch_id
      and t.status in ('new', 'preparing', 'ready', 'out_for_delivery')
      and o.status <> 'cancelled'
  ), '[]'::jsonb);
end;
$$;

create or replace function public.restaurant_kitchen_transition(
  p_ticket_id uuid,
  p_status text
)
returns public.restaurant_kitchen_tickets
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_ticket public.restaurant_kitchen_tickets;
  v_next text := nullif(btrim(coalesce(p_status, '')), '');
  v_order public.restaurant_orders;
begin
  select * into v_ticket
  from public.restaurant_kitchen_tickets
  where id = p_ticket_id
    and company_id = internal.current_company_id();
  if v_ticket.id is null then
    raise exception 'ticket_not_found';
  end if;
  perform internal.restaurant_assert_branch_permission(
    v_ticket.branch_id, array['restaurant.kitchen.manage'], 'restaurant_kitchen_forbidden'
  );
  select * into v_order from public.restaurant_orders where id = v_ticket.order_id for update;
  select * into v_ticket from public.restaurant_kitchen_tickets where id = p_ticket_id for update;

  if v_next = 'served' and v_order.order_type is distinct from 'dine_in' then
    raise exception 'invalid_kitchen_transition';
  end if;
  if v_next = 'out_for_delivery' and v_order.order_type is distinct from 'delivery' then
    raise exception 'invalid_kitchen_transition';
  end if;

  if v_next is null or not (
    (v_ticket.status = 'new' and v_next = 'preparing')
    or (v_ticket.status = 'preparing' and v_next = 'ready')
    or (v_ticket.status = 'ready' and v_next in ('served', 'completed', 'out_for_delivery'))
    or (v_ticket.status = 'served' and v_next = 'completed')
    or (v_ticket.status = 'out_for_delivery' and v_next = 'completed')
  ) then
    raise exception 'invalid_kitchen_transition';
  end if;

  update public.restaurant_kitchen_tickets
  set status = v_next,
      started_at = case when v_next = 'preparing' then now() else started_at end,
      ready_at = case when v_next = 'ready' then now() else ready_at end,
      served_at = case when v_next = 'served' then now() else served_at end,
      completed_at = case when v_next = 'completed' then now() else completed_at end
  where id = v_ticket.id
  returning * into v_ticket;

  if v_next = 'out_for_delivery' and v_order.status = 'ready' then
    update public.restaurant_orders
    set status = 'out_for_delivery',
        fulfillment_status = case
          when fulfillment_status = 'preparing' then 'out_for_delivery'
          else fulfillment_status
        end,
        delivery_status = case
          when delivery_status in ('unassigned', 'assigned', 'picked_up') then delivery_status
          else delivery_status
        end
    where id = v_order.id;
  end if;

  perform internal.restaurant_kitchen_refresh_order(v_ticket.order_id);
  perform internal.restaurant_audit(
    v_ticket.company_id, 'UPDATE', 'restaurant_kitchen_tickets', v_ticket.id::text,
    jsonb_build_object('status', v_next)
  );
  return v_ticket;
end;
$$;

create or replace function public.restaurant_cashier_transition_status(
  p_order_id uuid,
  p_status text
)
returns public.restaurant_orders
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_order public.restaurant_orders;
  v_next text := nullif(btrim(coalesce(p_status, '')), '');
begin
  select * into v_order
  from public.restaurant_orders
  where id = p_order_id
    and company_id = internal.current_company_id()
  for update;
  if v_order.id is null then
    raise exception 'order_not_found';
  end if;
  perform internal.restaurant_assert_branch_permission(
    v_order.branch_id,
    array['restaurant.pos.manage', 'restaurant.orders.manage'],
    'restaurant_orders_forbidden'
  );
  perform internal.restaurant_order_assert_status_transition(v_order.status, v_next);
  update public.restaurant_orders
  set status = v_next,
      fulfillment_status = case
        when v_next = 'cancelled' and fulfillment_status not in ('delivered', 'cancelled') then 'cancelled'
        when v_next = 'out_for_delivery' and fulfillment_status = 'preparing' then 'out_for_delivery'
        else fulfillment_status
      end
  where id = v_order.id
  returning * into v_order;
  perform internal.restaurant_kitchen_sync_delivery(v_order.id, v_order.status);
  return v_order;
end;
$$;

create or replace function public.restaurant_delivery_transition(
  p_order_id uuid,
  p_status text,
  p_note text default null
)
returns public.restaurant_delivery_assignments
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_order public.restaurant_orders;
  v_row public.restaurant_delivery_assignments;
  v_next text := nullif(btrim(coalesce(p_status, '')), '');
  v_from text;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  v_order := internal.restaurant_delivery_order_for_update(p_order_id);
  select * into v_row
  from public.restaurant_delivery_assignments
  where order_id = v_order.id
  order by assigned_at desc, id
  limit 1
  for update;
  if v_row.id is null then
    raise exception 'no_active_assignment';
  end if;
  v_from := v_row.status;
  if v_next is null or not (
    (v_from = 'assigned' and v_next in ('picked_up', 'failed', 'cancelled'))
    or (v_from = 'picked_up' and v_next in ('out_for_delivery', 'failed', 'returned'))
    or (v_from = 'out_for_delivery' and v_next in ('delivered', 'failed', 'returned'))
    or (v_from = 'failed' and v_next = 'returned')
  ) then
    raise exception 'invalid_delivery_transition';
  end if;

  update public.restaurant_delivery_assignments
  set status = v_next,
      note = coalesce(v_note, note),
      picked_up_at = case when v_next = 'picked_up' then now() else picked_up_at end,
      out_for_delivery_at = case when v_next = 'out_for_delivery' then now() else out_for_delivery_at end,
      delivered_at = case when v_next = 'delivered' then now() else delivered_at end,
      ended_at = case when v_next in ('delivered', 'failed', 'returned', 'cancelled') then now() else ended_at end
  where id = v_row.id
  returning * into v_row;

  update public.restaurant_orders
  set delivery_status = case when v_next = 'cancelled' then 'unassigned' else v_next end,
      status = case
        when v_next = 'out_for_delivery' and status = 'ready' then 'out_for_delivery'
        when v_next = 'delivered' and status = 'out_for_delivery' then 'completed'
        else status
      end,
      fulfillment_status = case
        when v_next = 'out_for_delivery' and fulfillment_status = 'preparing' then 'out_for_delivery'
        when v_next = 'delivered' and fulfillment_status = 'out_for_delivery' then 'delivered'
        else fulfillment_status
      end
  where id = v_order.id;

  if v_next = 'out_for_delivery' then
    perform internal.restaurant_kitchen_sync_delivery(v_order.id, 'out_for_delivery');
  elsif v_next = 'delivered' then
    perform internal.restaurant_kitchen_sync_delivery(v_order.id, 'delivered');
  end if;

  insert into public.restaurant_delivery_events (
    company_id, order_id, assignment_id, driver_id, event_type, from_status, to_status, note, actor_id
  ) values (
    v_order.company_id, v_order.id, v_row.id, v_row.driver_id, 'status_changed', v_from, v_next, v_note, auth.uid()
  );
  perform internal.restaurant_audit(
    v_order.company_id, 'UPDATE', 'restaurant_delivery_assignments', v_row.id::text,
    jsonb_build_object('status', v_next)
  );
  return v_row;
end;
$$;

revoke all on function public.restaurant_kitchen_queue(uuid) from public, anon;
revoke all on function public.restaurant_kitchen_transition(uuid, text) from public, anon;
revoke all on function public.restaurant_cashier_transition_status(uuid, text) from public, anon;
revoke all on function public.restaurant_delivery_transition(uuid, text, text) from public, anon;
grant execute on function public.restaurant_kitchen_queue(uuid) to authenticated, service_role;
grant execute on function public.restaurant_kitchen_transition(uuid, text) to authenticated, service_role;
grant execute on function public.restaurant_cashier_transition_status(uuid, text) to authenticated, service_role;
grant execute on function public.restaurant_delivery_transition(uuid, text, text) to authenticated, service_role;
revoke all on function internal.restaurant_apply_currency(uuid, text) from public, anon, authenticated;
revoke all on function internal.restaurant_kitchen_sync_delivery(uuid, text) from public, anon, authenticated;
revoke all on function internal.restaurant_kitchen_refresh_order(uuid) from public, anon, authenticated;
revoke all on function internal.restaurant_cart_price_breakdown(public.restaurant_carts) from public, anon, authenticated;

do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'restaurant_settings' and column_name = 'tax_enabled'
  ) then
    raise exception '559 fail-closed: tax_enabled missing';
  end if;
  if has_function_privilege('anon', 'public.restaurant_pos_fee_settings()', 'execute') then
    raise exception '559 fail-closed: fee settings granted to anon';
  end if;
end;
$$;
