-- POS dine-in service, customer link, table settlement, CRM order history, and status messages.


alter table public.restaurant_carts
  add column if not exists pos_service_percent numeric(6,3) not null default 0;

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'restaurant_carts_pos_service_percent_check'
  ) then
    alter table public.restaurant_carts
      add constraint restaurant_carts_pos_service_percent_check
      check (pos_service_percent >= 0 and pos_service_percent <= 100);
  end if;
end;
$$;

create table if not exists public.restaurant_order_status_messages (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  order_id uuid not null references public.restaurant_orders(id) on delete cascade,
  status text not null,
  phone text,
  body text not null,
  delivery_state text not null default 'queued'
    check (delivery_state in ('queued', 'sent', 'blocked', 'skipped')),
  created_at timestamptz not null default now()
);

create index if not exists idx_restaurant_order_status_messages_order
  on public.restaurant_order_status_messages (order_id, created_at desc);

alter table public.restaurant_order_status_messages enable row level security;
revoke all on table public.restaurant_order_status_messages from public, anon, authenticated;

create or replace function public.restaurant_pos_cart_set_order_type(
  p_cart_id uuid,
  p_order_type text,
  p_table_id uuid,
  p_session_key text
)
returns public.restaurant_carts
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_cart public.restaurant_carts;
  v_type text := nullif(btrim(coalesce(p_order_type, '')), '');
  v_settings public.restaurant_branch_settings;
begin
  v_cart := internal.restaurant_cart_assert_open(
    internal.restaurant_cart_load(p_cart_id, p_session_key, true, 'mutate')
  );
  if v_cart.source_channel is distinct from 'pos' then
    raise exception 'cart_forbidden';
  end if;
  if auth.role() is distinct from 'service_role'
     and not internal.super_admin_cross_company()
     and not internal.company_has_permission(v_cart.company_id, 'restaurant.pos.manage') then
    raise exception 'restaurant_pos_forbidden';
  end if;
  if v_type is null or v_type not in ('dine_in', 'takeaway', 'delivery') then
    raise exception 'invalid_order_type';
  end if;
  select * into v_settings
  from public.restaurant_branch_settings
  where branch_id = v_cart.branch_id and company_id = v_cart.company_id;
  if v_type = 'takeaway' and not coalesce(v_settings.pickup_enabled, false) then
    raise exception 'pickup_disabled';
  end if;
  if v_type = 'delivery' and not coalesce(v_settings.delivery_enabled, false) then
    raise exception 'delivery_disabled';
  end if;
  if v_type = 'dine_in' then
    if p_table_id is null then
      raise exception 'table_required';
    end if;
    if exists (
      select 1 from public.restaurant_carts c
      where c.table_id = p_table_id and c.status = 'open' and c.id <> v_cart.id
    ) or exists (
      select 1 from public.restaurant_orders o
      where o.table_id = p_table_id and o.table_released_at is null and o.status <> 'cancelled'
    ) then
      raise exception 'table_occupied';
    end if;
    update public.restaurant_carts
    set order_type = 'dine_in',
        fulfillment_method = 'dine_in',
        table_id = p_table_id,
        delivery_zone_id = null,
        delivery_address = null,
        last_priced_at = null,
        last_pricing_breakdown = null
    where id = v_cart.id
    returning * into v_cart;
    return v_cart;
  end if;
  update public.restaurant_carts
  set order_type = v_type,
      fulfillment_method = case when v_type = 'takeaway' then 'pickup' else null end,
      table_id = null,
      delivery_zone_id = null,
      delivery_address = null,
      pos_service_percent = 0,
      last_priced_at = null,
      last_pricing_breakdown = null
  where id = v_cart.id
  returning * into v_cart;
  return v_cart;
end;
$$;

create or replace function public.restaurant_pos_cart_set_service(
  p_cart_id uuid,
  p_service_percent numeric,
  p_session_key text
)
returns public.restaurant_carts
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_cart public.restaurant_carts;
  v_percent numeric(6,3) := round(coalesce(p_service_percent, 0), 3);
begin
  v_cart := internal.restaurant_cart_assert_open(
    internal.restaurant_cart_load(p_cart_id, p_session_key, true, 'mutate')
  );
  if v_cart.source_channel is distinct from 'pos' then
    raise exception 'cart_forbidden';
  end if;
  if auth.role() is distinct from 'service_role'
     and not internal.super_admin_cross_company()
     and not internal.company_has_permission(v_cart.company_id, 'restaurant.pos.manage') then
    raise exception 'restaurant_pos_forbidden';
  end if;
  if v_cart.fulfillment_method is distinct from 'dine_in' then
    raise exception 'service_dine_in_only';
  end if;
  if v_percent < 0 or v_percent > 100 then
    raise exception 'invalid_service';
  end if;
  update public.restaurant_carts
  set pos_service_percent = v_percent,
      last_priced_at = null,
      last_pricing_breakdown = null
  where id = v_cart.id
  returning * into v_cart;
  return v_cart;
end;
$$;

create or replace function public.restaurant_pos_cart_set_customer(
  p_cart_id uuid,
  p_customer_id uuid,
  p_session_key text
)
returns public.restaurant_carts
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_cart public.restaurant_carts;
  v_customer public.customers;
begin
  v_cart := internal.restaurant_cart_assert_open(
    internal.restaurant_cart_load(p_cart_id, p_session_key, true, 'mutate')
  );
  if v_cart.source_channel is distinct from 'pos' then
    raise exception 'cart_forbidden';
  end if;
  if auth.role() is distinct from 'service_role'
     and not internal.super_admin_cross_company()
     and not internal.company_has_permission(v_cart.company_id, 'restaurant.pos.manage') then
    raise exception 'restaurant_pos_forbidden';
  end if;
  if p_customer_id is null then
    update public.restaurant_carts set customer_id = null where id = v_cart.id returning * into v_cart;
    return v_cart;
  end if;
  select * into v_customer
  from public.customers
  where id = p_customer_id and company_id = v_cart.company_id;
  if v_customer.id is null then
    raise exception 'customer_not_found';
  end if;
  update public.restaurant_carts
  set customer_id = v_customer.id,
      guest_contact = jsonb_strip_nulls(jsonb_build_object(
        'name', nullif(btrim(coalesce(v_customer.name, '')), ''),
        'phone', nullif(btrim(coalesce(v_customer.phone, v_customer.phone_e164, v_customer.phone_national, '')), '')
      ))
  where id = v_cart.id
  returning * into v_cart;
  return v_cart;
end;
$$;

create or replace function public.restaurant_table_settle(
  p_table_id uuid,
  p_payment_method text default 'cash'
)
returns jsonb
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_table public.restaurant_tables;
  v_order public.restaurant_orders;
  v_method text := coalesce(nullif(btrim(p_payment_method), ''), 'cash');
begin
  if v_method not in ('cash', 'terminal') then
    raise exception 'invalid_payment_method';
  end if;
  select * into v_table
  from public.restaurant_tables
  where id = p_table_id
    and company_id = internal.current_company_id()
  for update;
  if v_table.id is null then
    raise exception 'table_forbidden';
  end if;
  perform internal.restaurant_assert_branch_permission(
    v_table.branch_id,
    array['restaurant.pos.manage', 'restaurant.tables.manage'],
    'restaurant_tables_forbidden'
  );
  select * into v_order
  from public.restaurant_orders
  where table_id = v_table.id
    and table_released_at is null
    and status <> 'cancelled'
  for update;
  if v_order.id is not null
     and v_order.total > 0
     and v_order.payment_status not in ('paid', 'partially_refunded', 'refunded') then
    if v_order.payment_status in ('pending', 'processing') then
      raise exception 'table_has_unpaid_order';
    end if;
    perform set_config('valueor.restaurant_payment_write', '1', true);
    update public.restaurant_orders
    set payment_method = v_method,
        payment_status = 'paid'
    where id = v_order.id
    returning * into v_order;
    perform set_config('valueor.restaurant_payment_write', '', true);
  end if;
  perform public.restaurant_table_close(p_table_id);
  return jsonb_build_object('table_id', p_table_id, 'order_id', v_order.id);
end;
$$;

create or replace function public.restaurant_customer_orders(p_customer_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
  v_rows jsonb;
begin
  if v_company_id is null then
    raise exception 'company_required';
  end if;
  if not internal.company_has_permission(v_company_id, 'customers.view')
     and not internal.company_has_permission(v_company_id, 'restaurant.orders.view')
     and not internal.super_admin_cross_company() then
    raise exception 'restaurant_orders_forbidden';
  end if;
  if not exists (
    select 1 from public.customers c where c.id = p_customer_id and c.company_id = v_company_id
  ) then
    raise exception 'customer_not_found';
  end if;
  select coalesce(jsonb_agg(row_data order by created_at desc), '[]'::jsonb)
    into v_rows
  from (
    select
      o.created_at,
      jsonb_build_object(
        'id', o.id,
        'order_number', o.order_number,
        'display_number', o.display_number,
        'order_type', o.order_type,
        'status', o.status,
        'kitchen_status', o.kitchen_status,
        'payment_status', o.payment_status,
        'total', o.total,
        'currency', btrim(o.currency),
        'created_at', o.created_at,
        'cashier_name', coalesce(nullif(btrim(p.full_name), ''), nullif(btrim(p.email), ''), ''),
        'driver_name', coalesce(d.name, '')
      ) as row_data
    from public.restaurant_orders o
    left join public.profiles p on p.user_id = o.created_by
    left join lateral (
      select drv.name
      from public.restaurant_delivery_assignments a
      join public.restaurant_drivers drv on drv.id = a.driver_id
      where a.order_id = o.id
      order by a.assigned_at desc
      limit 1
    ) d on true
    where o.company_id = v_company_id
      and o.customer_id = p_customer_id
    order by o.created_at desc
    limit 100
  ) listed;
  return coalesce(v_rows, '[]'::jsonb);
end;
$$;

create or replace function public.restaurant_order_queue_status_message(p_order_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_order public.restaurant_orders;
  v_phone text;
  v_body text;
  v_id uuid;
begin
  select * into v_order
  from public.restaurant_orders
  where id = p_order_id
    and company_id = internal.current_company_id();
  if v_order.id is null then
    raise exception 'order_not_found';
  end if;
  if not internal.company_has_permission(v_order.company_id, 'restaurant.orders.manage')
     and not internal.company_has_permission(v_order.company_id, 'restaurant.kitchen.manage')
     and not internal.company_has_permission(v_order.company_id, 'restaurant.pos.manage')
     and not internal.super_admin_cross_company() then
    raise exception 'restaurant_orders_forbidden';
  end if;
  v_phone := nullif(btrim(coalesce(v_order.guest_contact->>'phone', '')), '');
  if v_phone is null and v_order.customer_id is not null then
    select coalesce(nullif(btrim(c.phone), ''), nullif(btrim(c.phone_e164), ''), nullif(btrim(c.phone_national), ''))
      into v_phone
    from public.customers c
    where c.id = v_order.customer_id;
  end if;
  v_body := 'طلب ' || coalesce(v_order.display_number::text, v_order.order_number) || ': ' || v_order.status;
  insert into public.restaurant_order_status_messages (company_id, order_id, status, phone, body, delivery_state)
  values (
    v_order.company_id,
    v_order.id,
    v_order.status,
    v_phone,
    v_body,
    case when v_phone is null then 'skipped' else 'queued' end
  )
  returning id into v_id;
  return jsonb_build_object('id', v_id, 'phone', v_phone, 'body', v_body, 'status', v_order.status);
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
  perform internal.restaurant_order_assert_status_transition(v_order.status, nullif(btrim(coalesce(p_status, '')), ''));
  update public.restaurant_orders
  set status = p_status,
      fulfillment_status = case
        when p_status = 'cancelled' and fulfillment_status not in ('delivered', 'cancelled') then 'cancelled'
        else fulfillment_status
      end
  where id = v_order.id
  returning * into v_order;
  return v_order;
end;
$$;

create or replace function internal.restaurant_order_status_message_queue()
returns trigger
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_phone text;
  v_label text;
begin
  if tg_op = 'UPDATE'
     and new.status is not distinct from old.status
     and new.kitchen_status is not distinct from old.kitchen_status then
    return new;
  end if;
  v_phone := nullif(btrim(coalesce(new.guest_contact->>'phone', '')), '');
  if v_phone is null and new.customer_id is not null then
    select coalesce(nullif(btrim(c.phone), ''), nullif(btrim(c.phone_e164), ''), nullif(btrim(c.phone_national), ''))
      into v_phone
    from public.customers c
    where c.id = new.customer_id;
  end if;
  v_label := case
    when tg_op = 'UPDATE' and new.kitchen_status is distinct from old.kitchen_status
      then 'المطبخ: ' || new.kitchen_status
    else new.status
  end;
  insert into public.restaurant_order_status_messages (company_id, order_id, status, phone, body, delivery_state)
  values (
    new.company_id,
    new.id,
    coalesce(new.kitchen_status, new.status),
    v_phone,
    'طلب ' || coalesce(new.display_number::text, new.order_number) || ' — ' || v_label,
    case when v_phone is null then 'skipped' else 'queued' end
  );
  return new;
end;
$$;

drop trigger if exists restaurant_order_status_message_queue on public.restaurant_orders;
create trigger restaurant_order_status_message_queue
  after insert or update of status, kitchen_status on public.restaurant_orders
  for each row execute function internal.restaurant_order_status_message_queue();

create or replace function public.restaurant_order_status_message_latest(p_order_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_row public.restaurant_order_status_messages;
begin
  select * into v_row
  from public.restaurant_order_status_messages
  where order_id = p_order_id
    and company_id = internal.current_company_id()
  order by created_at desc
  limit 1;
  if v_row.id is null then
    return null;
  end if;
  return jsonb_build_object(
    'id', v_row.id,
    'phone', v_row.phone,
    'body', v_row.body,
    'status', v_row.status,
    'delivery_state', v_row.delivery_state
  );
end;
$$;

create or replace function public.restaurant_order_status_message_mark(
  p_message_id uuid,
  p_state text
)
returns void
language plpgsql
security definer
set search_path = public, internal
as $$
begin
  if p_state not in ('queued', 'sent', 'blocked', 'skipped') then
    raise exception 'invalid_status';
  end if;
  update public.restaurant_order_status_messages
  set delivery_state = p_state
  where id = p_message_id
    and company_id = internal.current_company_id();
end;
$$;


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
  v_service_percent numeric(6,3) := 0;
  v_service numeric(12,2) := 0;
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

  select s.tax_mode, coalesce(s.tax_percent, 0)
    into v_tax_mode, v_tax_percent
  from public.restaurant_settings s
  where s.company_id = p_cart.company_id;
  v_tax_percent := coalesce(v_tax_percent, 0);

  if p_cart.source_channel = 'pos' and p_cart.pos_tax_percent is not null then
    v_tax_percent := p_cart.pos_tax_percent;
    v_tax_mode := case when v_tax_percent > 0 then 'exclusive' else null end;
  end if;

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
      btrim(p_cart.currency),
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
  if p_cart.source_channel = 'pos' and p_cart.fulfillment_method = 'dine_in' then
    v_service_percent := least(greatest(coalesce(p_cart.pos_service_percent, 0), 0), 100);
    v_service := round(v_taxable * v_service_percent / 100, 2);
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
    'currency', btrim(p_cart.currency),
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

create or replace function internal.restaurant_order_confirm_core(
  p_cart_id uuid,
  p_idempotency_key text,
  p_session_key text,
  p_payment_method text
)
returns public.restaurant_orders
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_cart public.restaurant_carts;
  v_existing public.restaurant_orders;
  v_order public.restaurant_orders;
  v_key text := nullif(btrim(coalesce(p_idempotency_key, '')), '');
  v_method text := coalesce(p_payment_method, 'cash');
  v_breakdown jsonb;
  v_item jsonb;
  v_subtotal numeric(12,2);
  v_discount numeric(12,2);
  v_service numeric(12,2);
  v_delivery_fee numeric(12,2);
  v_tax numeric(12,2);
  v_total numeric(12,2);
  v_tax_mode text;
  v_tax_percent numeric(6,3);
  v_payment_status text;
  v_cod boolean := false;
  v_online boolean := false;
  v_accepting boolean := false;
  v_order_number text;
begin
  if v_key is null or char_length(v_key) > 200 then
    raise exception 'invalid_idempotency_key';
  end if;
  if v_method not in ('cash', 'online', 'terminal') then
    raise exception 'invalid_payment_method';
  end if;

  v_cart := internal.restaurant_cart_load(p_cart_id, p_session_key, true, 'mutate');
  perform pg_advisory_xact_lock(hashtextextended(v_cart.company_id::text || ':' || v_key, 0));

  select * into v_existing
  from public.restaurant_orders
  where company_id = v_cart.company_id
    and idempotency_key = v_key
  for update;

  if v_existing.id is not null then
    if v_existing.cart_id = v_cart.id
       or auth.role() = 'service_role'
       or internal.super_admin_cross_company()
       or internal.company_has_permission(v_cart.company_id, 'restaurant.orders.view')
       or internal.company_has_permission(v_cart.company_id, 'restaurant.orders.manage') then
      return v_existing;
    end if;
    raise exception 'idempotency_key_reused';
  end if;

  v_cart := internal.restaurant_cart_assert_open(v_cart);

  select coalesce(bs.accepting_orders, false),
         coalesce(bs.cod_enabled, false),
         coalesce(bs.online_payment_enabled, false)
    into v_accepting, v_cod, v_online
  from public.restaurant_branch_settings bs
  where bs.branch_id = v_cart.branch_id
    and bs.company_id = v_cart.company_id;

  if not coalesce(v_accepting, false) then
    raise exception 'branch_not_accepting';
  end if;
  if v_cart.fulfillment_method is null
     or v_cart.fulfillment_method not in ('pickup', 'delivery', 'dine_in') then
    raise exception 'fulfillment_required';
  end if;
  if not exists (
    select 1 from public.restaurant_cart_items i where i.cart_id = v_cart.id
  ) then
    raise exception 'cart_empty';
  end if;

  v_breakdown := internal.restaurant_cart_price_breakdown(v_cart);
  if jsonb_array_length(coalesce(v_breakdown->'items', '[]'::jsonb)) = 0 then
    raise exception 'cart_empty';
  end if;

  v_subtotal := round((v_breakdown->>'subtotal')::numeric, 2);
  v_discount := round(coalesce((v_breakdown->>'discount_amount')::numeric, 0), 2);
  v_service := round(coalesce((v_breakdown->>'service_amount')::numeric, 0), 2);
  v_delivery_fee := round((v_breakdown->>'delivery_fee')::numeric, 2);
  v_tax := round((v_breakdown->>'tax_amount')::numeric, 2);
  v_total := round((v_breakdown->>'total')::numeric, 2);
  v_tax_mode := nullif(v_breakdown->>'tax_mode', '');
  v_tax_percent := coalesce((v_breakdown->>'tax_percent')::numeric, 0);

  if v_tax_mode = 'exclusive' then
    if v_total <> round(v_subtotal - v_discount + v_service + v_delivery_fee + v_tax, 2) then
      raise exception 'invalid_price';
    end if;
  elsif v_total <> round(v_subtotal - v_discount + v_service + v_delivery_fee, 2) then
    raise exception 'invalid_price';
  end if;

  if v_total <= 0 then
    v_payment_status := 'unpaid';
  elsif v_method = 'cash' then
    if not coalesce(v_cod, false) and v_cart.source_channel <> 'pos' then
      raise exception 'payment_unavailable';
    end if;
    v_payment_status := 'cod_pending';
  elsif v_method = 'online' then
    if not coalesce(v_online, false)
       or not internal.restaurant_merchant_verified(v_cart.company_id) then
      raise exception 'payment_unavailable';
    end if;
    v_payment_status := 'pending';
  else
    if v_cart.source_channel <> 'pos' then
      raise exception 'payment_unavailable';
    end if;
    v_payment_status := 'unpaid';
  end if;

  v_order_number := 'R-' || to_char(now() at time zone 'utc', 'YYYYMMDD') || '-'
    || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8));

  insert into public.restaurant_orders (
    company_id, branch_id, order_number, cart_id, customer_id, guest_contact,
    source_channel, fulfillment_method, delivery_zone_id, delivery_address_snapshot,
    currency, subtotal, delivery_fee, tax_amount, total, tax_mode, tax_percent,
    pricing_breakdown, status, payment_status, payment_method, fulfillment_status,
    idempotency_key, confirmed_at, created_by
  ) values (
    v_cart.company_id,
    v_cart.branch_id,
    v_order_number,
    v_cart.id,
    v_cart.customer_id,
    v_cart.guest_contact,
    v_cart.source_channel,
    v_cart.fulfillment_method,
    case when v_cart.fulfillment_method = 'delivery' then v_cart.delivery_zone_id else null end,
    case when v_cart.fulfillment_method = 'delivery' then v_cart.delivery_address else null end,
    btrim(v_cart.currency),
    v_subtotal,
    v_delivery_fee,
    v_tax,
    v_total,
    v_tax_mode,
    v_tax_percent,
    v_breakdown,
    'pending',
    v_payment_status,
    v_method,
    'pending',
    v_key,
    now(),
    auth.uid()
  )
  returning * into v_order;

  for v_item in
    select value from jsonb_array_elements(v_breakdown->'items')
  loop
    insert into public.restaurant_order_items (
      order_id, company_id, product_id, product_name, product_description,
      quantity, unit_price, line_subtotal, currency, variant_snapshot,
      modifiers_snapshot, special_instructions, item_notes, sort_order
    ) values (
      v_order.id,
      v_cart.company_id,
      (v_item->>'product_id')::uuid,
      v_item->>'product_name',
      nullif(v_item->>'product_description', ''),
      (v_item->>'quantity')::integer,
      round((v_item->>'unit_price')::numeric, 2),
      round((v_item->>'line_subtotal')::numeric, 2),
      btrim(v_cart.currency),
      nullif(v_item->'variant_snapshot', 'null'::jsonb),
      coalesce(v_item->'modifiers_snapshot', '[]'::jsonb),
      nullif(v_item->>'special_instructions', ''),
      nullif(v_item->>'item_notes', ''),
      coalesce((v_item->>'sort_order')::integer, 0)
    );
  end loop;

  update public.restaurant_carts
  set status = 'confirmed',
      payment_method = v_method,
      last_priced_at = now(),
      last_pricing_breakdown = v_breakdown
  where id = v_cart.id;

  perform internal.restaurant_audit(
    v_cart.company_id, 'CREATE', 'restaurant_orders', v_order.id::text,
    jsonb_build_object(
      'order_number', v_order.order_number,
      'cart_id', v_cart.id,
      'total', v_total,
      'payment_method', v_method,
      'payment_status', v_payment_status
    )
  );

  perform internal.restaurant_order_after_confirm(v_order.id);
  select * into v_order from public.restaurant_orders where id = v_order.id;

  return v_order;
exception
  when unique_violation then
    select * into v_existing
    from public.restaurant_orders
    where company_id = v_cart.company_id
      and idempotency_key = v_key;
    if v_existing.id is not null then
      return v_existing;
    end if;
    raise;
end;
$$;

create or replace function public.restaurant_order_receipt_payload(p_order_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_order public.restaurant_orders;
begin
  select * into v_order
  from public.restaurant_orders
  where id = p_order_id
    and company_id = internal.current_company_id();
  if v_order.id is null then
    raise exception 'order_not_found';
  end if;
  perform internal.restaurant_assert_branch_permission(
    v_order.branch_id, array['restaurant.receipts.print'], 'restaurant_receipts_forbidden'
  );

  return jsonb_build_object(
    'restaurant', (
      select jsonb_build_object('name', c.name, 'logo_path', s.logo_path)
      from public.companies c
      left join public.restaurant_settings s on s.company_id = c.id
      where c.id = v_order.company_id
    ),
    'branch', (
      select jsonb_build_object(
        'name', b.name,
        'address', nullif(concat_ws(', ',
          nullif(btrim(coalesce(b.address_line1, '')), ''),
          nullif(btrim(coalesce(b.address_line2, '')), ''),
          nullif(btrim(coalesce(b.city, '')), ''),
          nullif(btrim(coalesce(b.country, '')), '')
        ), ''),
        'phone', b.phone,
        'timezone', b.timezone
      )
      from public.branches b
      where b.id = v_order.branch_id
    ),
    'order', jsonb_build_object(
      'id', v_order.id,
      'order_number', v_order.order_number,
      'display_number', v_order.display_number,
      'display_date', v_order.display_date,
      'order_type', v_order.order_type,
      'source_channel', v_order.source_channel,
      'table_name', (select t.name from public.restaurant_tables t where t.id = v_order.table_id),
      'created_at', v_order.created_at,
      'status', v_order.status
    ),
    'customer', v_order.guest_contact,
    'delivery_address', v_order.delivery_address_snapshot,
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
        'name', i.product_name,
        'quantity', i.quantity,
        'unit_price', i.unit_price,
        'line_subtotal', i.line_subtotal,
        'variant', i.variant_snapshot,
        'modifiers', i.modifiers_snapshot,
        'special_instructions', i.special_instructions,
        'item_notes', i.item_notes
      ) order by i.sort_order, i.created_at, i.id)
      from public.restaurant_order_items i
      where i.order_id = v_order.id
        and i.company_id = v_order.company_id
    ), '[]'::jsonb),
    'totals', jsonb_build_object(
      'currency', btrim(v_order.currency),
      'subtotal', v_order.subtotal,
      'discount_amount', coalesce((v_order.pricing_breakdown->>'discount_amount')::numeric, 0),
      'service_amount', coalesce((v_order.pricing_breakdown->>'service_amount')::numeric, 0),
      'service_percent', coalesce((v_order.pricing_breakdown->>'service_percent')::numeric, 0),
      'delivery_fee', v_order.delivery_fee,
      'tax_mode', v_order.tax_mode,
      'tax_percent', v_order.tax_percent,
      'tax_amount', v_order.tax_amount,
      'total', v_order.total
    ),
    'payment', jsonb_build_object(
      'method', v_order.payment_method,
      'status', v_order.payment_status,
      'transaction_ref', coalesce(
        (select a.provider_txn_ref
         from public.restaurant_payment_attempts a
         where a.order_id = v_order.id
           and a.status in ('paid', 'partially_refunded', 'refunded')
         order by a.paid_at
         limit 1),
        (select e.payload->>'reference'
         from public.restaurant_payment_events e
         where e.order_id = v_order.id and e.event_type = 'terminal_recorded'
         order by e.created_at desc
         limit 1)
      )
    )
  );
end;
$$;

revoke all on function internal.restaurant_cart_price_breakdown(public.restaurant_carts) from public, anon;
revoke all on function internal.restaurant_order_confirm_core(uuid, text, text, text) from public, anon, authenticated;
revoke all on function public.restaurant_pos_cart_set_order_type(uuid, text, uuid, text) from public, anon;
revoke all on function public.restaurant_pos_cart_set_service(uuid, numeric, text) from public, anon;
revoke all on function public.restaurant_pos_cart_set_customer(uuid, uuid, text) from public, anon;
revoke all on function public.restaurant_table_settle(uuid, text) from public, anon;
revoke all on function public.restaurant_customer_orders(uuid) from public, anon;
revoke all on function public.restaurant_order_queue_status_message(uuid) from public, anon;
revoke all on function public.restaurant_cashier_transition_status(uuid, text) from public, anon;
revoke all on function public.restaurant_order_status_message_latest(uuid) from public, anon;
revoke all on function public.restaurant_order_status_message_mark(uuid, text) from public, anon;
revoke all on function internal.restaurant_order_status_message_queue() from public, anon, authenticated;
grant execute on function public.restaurant_pos_cart_set_order_type(uuid, text, uuid, text) to authenticated, service_role;
grant execute on function public.restaurant_pos_cart_set_service(uuid, numeric, text) to authenticated, service_role;
grant execute on function public.restaurant_pos_cart_set_customer(uuid, uuid, text) to authenticated, service_role;
grant execute on function public.restaurant_table_settle(uuid, text) to authenticated, service_role;
grant execute on function public.restaurant_customer_orders(uuid) to authenticated, service_role;
grant execute on function public.restaurant_order_queue_status_message(uuid) to authenticated, service_role;
grant execute on function public.restaurant_cashier_transition_status(uuid, text) to authenticated, service_role;
grant execute on function public.restaurant_order_status_message_latest(uuid) to authenticated, service_role;
grant execute on function public.restaurant_order_status_message_mark(uuid, text) to authenticated, service_role;
grant execute on function public.restaurant_order_receipt_payload(uuid) to authenticated, service_role;
