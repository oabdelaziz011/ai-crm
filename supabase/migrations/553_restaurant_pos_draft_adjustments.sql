-- POS drafts can carry a permitted discount and an optional tax override.
-- Open POS carts stay available for a week so a power cut does not drop the draft.

insert into public.permissions (code, category, module, action, description)
values
  ('restaurant.pos.adjust', 'Restaurants', 'Restaurants', 'Manage', 'Apply a POS discount or tax override')
on conflict (code) do update
set category = excluded.category,
    module = excluded.module,
    action = excluded.action,
    description = excluded.description,
    updated_at = now();

insert into public.feature_definition_permissions (feature_code, permission_code)
select 'restaurants', 'restaurant.pos.adjust'
on conflict (feature_code, permission_code) do nothing;

insert into public.platform_role_template_permissions (template_key, permission_code)
select t.template_key, 'restaurant.pos.adjust'
from (values ('admin'), ('manager')) as t(template_key)
on conflict (template_key, permission_code) do nothing;

insert into public.role_permissions (role_id, permission_id)
select r.id, p.id
from public.roles r
cross join public.permissions p
where r.company_id is not null
  and r.role_type = 'DEFAULT'
  and r.template_key in ('admin', 'manager')
  and p.code = 'restaurant.pos.adjust'
on conflict do nothing;

alter table public.restaurant_carts
  add column if not exists pos_discount_amount numeric(12,2) not null default 0,
  add column if not exists pos_tax_percent numeric(6,3);

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'restaurant_carts_pos_discount_amount_check'
  ) then
    alter table public.restaurant_carts
      add constraint restaurant_carts_pos_discount_amount_check
      check (pos_discount_amount >= 0);
  end if;
  if not exists (
    select 1 from pg_constraint where conname = 'restaurant_carts_pos_tax_percent_check'
  ) then
    alter table public.restaurant_carts
      add constraint restaurant_carts_pos_tax_percent_check
      check (pos_tax_percent is null or (pos_tax_percent >= 0 and pos_tax_percent <= 100));
  end if;
end;
$$;

create or replace function internal.restaurant_pos_cart_keep_draft()
returns trigger
language plpgsql
as $$
begin
  if new.source_channel = 'pos' and new.status = 'open' then
    new.expires_at := greatest(new.expires_at, now() + interval '7 days');
  end if;
  return new;
end;
$$;

drop trigger if exists restaurant_pos_cart_keep_draft on public.restaurant_carts;
create trigger restaurant_pos_cart_keep_draft
  before insert or update on public.restaurant_carts
  for each row execute function internal.restaurant_pos_cart_keep_draft();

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
    'delivery_fee', v_delivery,
    'tax_mode', v_tax_mode,
    'tax_percent', v_tax_percent,
    'tax_amount', v_tax,
    'total', v_total
  );
end;
$$;

create or replace function public.restaurant_pos_cart_set_adjustments(
  p_cart_id uuid,
  p_discount_amount numeric,
  p_tax_percent numeric,
  p_session_key text
)
returns public.restaurant_carts
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_cart public.restaurant_carts;
  v_discount numeric(12,2) := round(coalesce(p_discount_amount, 0), 2);
begin
  v_cart := internal.restaurant_cart_assert_open(
    internal.restaurant_cart_load(p_cart_id, p_session_key, true, 'mutate')
  );
  if v_cart.source_channel is distinct from 'pos' then
    raise exception 'cart_forbidden';
  end if;
  if auth.role() is distinct from 'service_role'
     and not internal.super_admin_cross_company()
     and not internal.company_has_permission(v_cart.company_id, 'restaurant.pos.adjust') then
    raise exception 'restaurant_pos_adjust_forbidden';
  end if;
  if v_discount < 0 then
    raise exception 'invalid_discount';
  end if;
  if p_tax_percent is not null and (p_tax_percent < 0 or p_tax_percent > 100) then
    raise exception 'invalid_tax';
  end if;

  update public.restaurant_carts
  set pos_discount_amount = v_discount,
      pos_tax_percent = p_tax_percent,
      last_priced_at = null,
      last_pricing_breakdown = null
  where id = v_cart.id
  returning * into v_cart;

  return v_cart;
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
  v_delivery_fee := round((v_breakdown->>'delivery_fee')::numeric, 2);
  v_tax := round((v_breakdown->>'tax_amount')::numeric, 2);
  v_total := round((v_breakdown->>'total')::numeric, 2);
  v_tax_mode := nullif(v_breakdown->>'tax_mode', '');
  v_tax_percent := coalesce((v_breakdown->>'tax_percent')::numeric, 0);

  if v_tax_mode = 'exclusive' then
    if v_total <> round(v_subtotal - v_discount + v_delivery_fee + v_tax, 2) then
      raise exception 'invalid_price';
    end if;
  elsif v_total <> round(v_subtotal - v_discount + v_delivery_fee, 2) then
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
revoke all on function internal.restaurant_pos_cart_keep_draft() from public, anon;
revoke all on function public.restaurant_pos_cart_set_adjustments(uuid, numeric, numeric, text) from public, anon;
grant execute on function public.restaurant_pos_cart_set_adjustments(uuid, numeric, numeric, text) to authenticated, service_role;
grant execute on function public.restaurant_order_receipt_payload(uuid) to authenticated, service_role;
