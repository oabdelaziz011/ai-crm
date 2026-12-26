-- =============================================================================
-- 586 — Restaurant customer and driver WhatsApp notification settings
-- =============================================================================
-- Extends restaurant_settings. Customer notifications stay off by default and
-- keep their current send behavior. Driver WhatsApp notifications are a separate
-- company opt-in, also off by default. Assignment is persisted before any driver
-- notification is queued. Failed delivery never rolls back an assignment.
-- DO NOT apply to production without explicit approval.
-- =============================================================================

alter table public.restaurant_settings
  add column if not exists driver_notifications_enabled boolean not null default false,
  add column if not exists customer_notification_config jsonb not null default '{}'::jsonb,
  add column if not exists driver_notification_config jsonb not null default '{}'::jsonb;

comment on column public.restaurant_settings.driver_notifications_enabled is
  'Company opt-in for restaurant delivery-driver WhatsApp notifications. Default off. Independent of customer notifications.';
comment on column public.restaurant_settings.customer_notification_config is
  'Per-event customer notification toggles and approved WhatsApp template purposes. Missing event keys keep the previous all-events behavior.';
comment on column public.restaurant_settings.driver_notification_config is
  'Per-event driver WhatsApp toggles and approved template purposes. Events default off.';

alter table public.restaurant_drivers
  add column if not exists whatsapp_opt_in boolean not null default false;

comment on column public.restaurant_drivers.whatsapp_opt_in is
  'Driver consent for operational WhatsApp notifications. Default off. A valid phone alone is not enough to send.';

create table if not exists public.restaurant_driver_notifications (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  order_id uuid not null references public.restaurant_orders(id) on delete cascade,
  assignment_id uuid not null references public.restaurant_delivery_assignments(id) on delete cascade,
  driver_id uuid not null references public.restaurant_drivers(id),
  event_key text not null
    check (event_key in ('driver_assigned', 'order_ready_for_pickup', 'delivery_trip_started')),
  language text not null default 'en'
    check (language in ('ar', 'en', 'de')),
  state text not null default 'pending'
    check (state in ('pending', 'processing', 'sent', 'skipped', 'failed', 'blocked')),
  attempt_count integer not null default 0,
  last_error text,
  provider_message_id text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint restaurant_driver_notifications_unique
    unique (company_id, assignment_id, event_key)
);

comment on table public.restaurant_driver_notifications is
  'Idempotent restaurant driver WhatsApp ledger. One row per company, assignment, and event. Queued only after assignment is persisted.';

create index if not exists idx_restaurant_driver_notifications_claim
  on public.restaurant_driver_notifications (state, updated_at)
  where state in ('pending', 'failed', 'blocked', 'processing');

alter table public.restaurant_driver_notifications enable row level security;
revoke all on table public.restaurant_driver_notifications from public, anon, authenticated;
grant select, insert, update, delete on table public.restaurant_driver_notifications to service_role;

create or replace function internal.restaurant_customer_notification_event_enabled(
  p_company_id uuid,
  p_event_key text
)
returns boolean
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_config jsonb;
  v_event text := split_part(coalesce(p_event_key, ''), ':', 1);
  v_value jsonb;
begin
  select s.customer_notification_config into v_config
  from public.restaurant_settings s
  where s.company_id = p_company_id;
  v_value := coalesce(v_config, '{}'::jsonb) -> 'events' -> v_event;
  if v_value is null then
    return true;
  end if;
  return v_value = 'true'::jsonb;
end;
$$;

revoke all on function internal.restaurant_customer_notification_event_enabled(uuid, text) from public, anon, authenticated;

create or replace function internal.restaurant_driver_notification_event_config(
  p_company_id uuid,
  p_event_key text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_enabled boolean := false;
  v_config jsonb;
  v_event jsonb;
begin
  select coalesce(s.driver_notifications_enabled, false), coalesce(s.driver_notification_config, '{}'::jsonb)
    into v_enabled, v_config
  from public.restaurant_settings s
  where s.company_id = p_company_id;
  if not coalesce(v_enabled, false) then
    return jsonb_build_object('enabled', false, 'purpose', null);
  end if;
  v_event := coalesce(v_config, '{}'::jsonb) -> p_event_key;
  return jsonb_build_object(
    'enabled', coalesce((v_event ->> 'enabled')::boolean, false),
    'purpose', nullif(btrim(coalesce(v_event ->> 'purpose', '')), '')
  );
end;
$$;

revoke all on function internal.restaurant_driver_notification_event_config(uuid, text) from public, anon, authenticated;

create or replace function internal.restaurant_order_customer_notification_enqueue(
  p_order public.restaurant_orders,
  p_event_key text
)
returns void
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_enabled boolean := false;
  v_channel text;
  v_language text := 'en';
begin
  select coalesce(s.customer_order_notifications_enabled, false),
         coalesce(s.default_content_language, 'en')
    into v_enabled, v_language
  from public.restaurant_settings s
  where s.company_id = p_order.company_id;
  if not coalesce(v_enabled, false) then
    return;
  end if;
  if not internal.restaurant_customer_notification_event_enabled(p_order.company_id, p_event_key) then
    return;
  end if;
  if v_language not in ('ar', 'en', 'de') then
    v_language := 'en';
  end if;
  v_channel := case
    when p_order.source_channel in ('whatsapp', 'messenger', 'instagram') then p_order.source_channel
    else 'none'
  end;
  insert into public.restaurant_order_customer_notifications (
    company_id, order_id, event_key, channel, language, state, last_error
  ) values (
    p_order.company_id,
    p_order.id,
    p_event_key,
    v_channel,
    v_language,
    case when v_channel = 'none' then 'skipped' else 'pending' end,
    case when v_channel = 'none' then 'unverified_identity' else null end
  )
  on conflict (company_id, order_id, event_key, channel) do nothing;
end;
$$;

revoke all on function internal.restaurant_order_customer_notification_enqueue(public.restaurant_orders, text)
  from public, anon, authenticated;

create or replace function internal.restaurant_driver_notification_enqueue(
  p_assignment public.restaurant_delivery_assignments,
  p_event_key text
)
returns void
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_cfg jsonb;
  v_language text := 'en';
begin
  if p_assignment.id is null or p_assignment.company_id is null then
    return;
  end if;
  if p_event_key not in ('driver_assigned', 'order_ready_for_pickup', 'delivery_trip_started') then
    return;
  end if;
  v_cfg := internal.restaurant_driver_notification_event_config(p_assignment.company_id, p_event_key);
  if coalesce((v_cfg ->> 'enabled')::boolean, false) is not true then
    return;
  end if;
  select coalesce(s.default_content_language, 'en') into v_language
  from public.restaurant_settings s
  where s.company_id = p_assignment.company_id;
  if v_language not in ('ar', 'en', 'de') then
    v_language := 'en';
  end if;
  insert into public.restaurant_driver_notifications (
    company_id, order_id, assignment_id, driver_id, event_key, language, state
  ) values (
    p_assignment.company_id,
    p_assignment.order_id,
    p_assignment.id,
    p_assignment.driver_id,
    p_event_key,
    v_language,
    'pending'
  )
  on conflict (company_id, assignment_id, event_key) do nothing;
end;
$$;

revoke all on function internal.restaurant_driver_notification_enqueue(public.restaurant_delivery_assignments, text)
  from public, anon, authenticated;

create or replace function internal.restaurant_driver_notification_queue_assignment()
returns trigger
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_order public.restaurant_orders;
begin
  if tg_op = 'INSERT' and new.status = 'assigned' then
    perform internal.restaurant_driver_notification_enqueue(new, 'driver_assigned');
    select * into v_order from public.restaurant_orders where id = new.order_id and company_id = new.company_id;
    if v_order.id is not null and internal.restaurant_kitchen_is_ready(v_order) then
      perform internal.restaurant_driver_notification_enqueue(new, 'order_ready_for_pickup');
    end if;
  elsif tg_op = 'UPDATE'
     and new.status = 'out_for_delivery'
     and old.status is distinct from 'out_for_delivery' then
    perform internal.restaurant_driver_notification_enqueue(new, 'delivery_trip_started');
  end if;
  return new;
end;
$$;

revoke all on function internal.restaurant_driver_notification_queue_assignment() from public, anon, authenticated;

drop trigger if exists restaurant_driver_notification_queue_assignment on public.restaurant_delivery_assignments;
create trigger restaurant_driver_notification_queue_assignment
  after insert or update of status
  on public.restaurant_delivery_assignments
  for each row execute function internal.restaurant_driver_notification_queue_assignment();

create or replace function internal.restaurant_driver_notification_queue_ready()
returns trigger
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_assignment public.restaurant_delivery_assignments;
begin
  if internal.restaurant_kitchen_is_ready(new)
     and not internal.restaurant_kitchen_is_ready(old) then
    select * into v_assignment
    from public.restaurant_delivery_assignments
    where order_id = new.id
      and company_id = new.company_id
      and status in ('assigned', 'picked_up', 'out_for_delivery')
    order by assigned_at desc, id desc
    limit 1;
    if v_assignment.id is not null then
      perform internal.restaurant_driver_notification_enqueue(v_assignment, 'order_ready_for_pickup');
    end if;
  end if;
  return new;
end;
$$;

revoke all on function internal.restaurant_driver_notification_queue_ready() from public, anon, authenticated;

drop trigger if exists restaurant_driver_notification_queue_ready on public.restaurant_orders;
create trigger restaurant_driver_notification_queue_ready
  after update of kitchen_status, status
  on public.restaurant_orders
  for each row execute function internal.restaurant_driver_notification_queue_ready();

create or replace function public.restaurant_settings_save_notification_config(
  p_customer_enabled boolean,
  p_customer_config jsonb,
  p_driver_enabled boolean,
  p_driver_config jsonb
)
returns public.restaurant_settings
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
  v_row public.restaurant_settings;
  v_customer jsonb := coalesce(p_customer_config, '{}'::jsonb);
  v_driver jsonb := coalesce(p_driver_config, '{}'::jsonb);
  v_event text;
  v_purpose text;
  v_allowed_customer text[] := array[
    'order_confirmed', 'payment_confirmed', 'payment_failed', 'payment_partially_refunded',
    'payment_refunded', 'kitchen_preparing', 'order_cancelled', 'order_ready',
    'driver_assigned', 'delivery_started', 'delivery_failed', 'delivery_returned', 'delivery_delivered'
  ];
  v_allowed_driver text[] := array['driver_assigned', 'order_ready_for_pickup', 'delivery_trip_started'];
  v_allowed_purposes text[] := array[
    'restaurant_order_confirmation',
    'restaurant_driver_assigned',
    'restaurant_driver_ready_for_pickup',
    'restaurant_driver_trip_started'
  ];
begin
  if v_company_id is null then
    raise exception 'company_required';
  end if;
  if not internal.company_has_permission(v_company_id, 'restaurant.settings.manage')
     and not internal.super_admin_cross_company() then
    raise exception 'restaurant_settings_forbidden';
  end if;
  if jsonb_typeof(v_customer) <> 'object' or jsonb_typeof(v_driver) <> 'object' then
    raise exception 'invalid_notification_config';
  end if;

  if v_customer ? 'events' then
    if jsonb_typeof(v_customer -> 'events') <> 'object' then
      raise exception 'invalid_notification_config';
    end if;
    for v_event in select jsonb_object_keys(v_customer -> 'events')
    loop
      if not (v_event = any (v_allowed_customer)) then
        raise exception 'invalid_notification_event';
      end if;
      if jsonb_typeof(v_customer -> 'events' -> v_event) <> 'boolean' then
        raise exception 'invalid_notification_config';
      end if;
    end loop;
  end if;
  if v_customer ? 'templates' then
    if jsonb_typeof(v_customer -> 'templates') <> 'object' then
      raise exception 'invalid_notification_config';
    end if;
    for v_event, v_purpose in select key, value from jsonb_each_text(v_customer -> 'templates')
    loop
      if not (v_event = any (v_allowed_customer)) then
        raise exception 'invalid_notification_event';
      end if;
      if v_purpose is not null and btrim(v_purpose) <> '' and not (v_purpose = any (v_allowed_purposes)) then
        raise exception 'invalid_notification_template';
      end if;
    end loop;
  end if;

  for v_event in select unnest(v_allowed_driver)
  loop
    if v_driver ? v_event then
      if jsonb_typeof(v_driver -> v_event) <> 'object' then
        raise exception 'invalid_notification_config';
      end if;
      if (v_driver -> v_event) ? 'enabled'
         and jsonb_typeof(v_driver -> v_event -> 'enabled') <> 'boolean' then
        raise exception 'invalid_notification_config';
      end if;
      v_purpose := nullif(btrim(coalesce(v_driver -> v_event ->> 'purpose', '')), '');
      if v_purpose is not null and not (v_purpose = any (v_allowed_purposes)) then
        raise exception 'invalid_notification_template';
      end if;
    end if;
  end loop;

  update public.restaurant_settings
  set customer_order_notifications_enabled = coalesce(p_customer_enabled, false),
      driver_notifications_enabled = coalesce(p_driver_enabled, false),
      customer_notification_config = v_customer,
      driver_notification_config = v_driver,
      updated_at = now()
  where company_id = v_company_id
  returning * into v_row;
  if v_row.company_id is null then
    raise exception 'restaurant_settings_missing';
  end if;
  if not coalesce(p_customer_enabled, false) then
    perform internal.restaurant_customer_notification_skip_disabled(v_company_id);
  end if;
  if not coalesce(p_driver_enabled, false) then
    update public.restaurant_driver_notifications
    set state = 'skipped',
        last_error = 'notifications_disabled',
        updated_at = now()
    where company_id = v_company_id
      and state in ('pending', 'failed', 'blocked');
  end if;
  return v_row;
end;
$$;

revoke all on function public.restaurant_settings_save_notification_config(boolean, jsonb, boolean, jsonb)
  from public, anon;
grant execute on function public.restaurant_settings_save_notification_config(boolean, jsonb, boolean, jsonb)
  to authenticated, service_role;

create or replace function public.restaurant_driver_notification_claim(p_limit integer default 25)
returns jsonb
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_limit integer := greatest(1, least(coalesce(p_limit, 25), 100));
  v_rows jsonb;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'restaurant_notifications_forbidden';
  end if;

  update public.restaurant_driver_notifications n
  set state = 'skipped',
      last_error = 'notifications_disabled',
      updated_at = now()
  where n.state in ('pending', 'failed', 'blocked')
    and not exists (
      select 1 from public.restaurant_settings s
      where s.company_id = n.company_id
        and s.driver_notifications_enabled = true
    );

  update public.restaurant_driver_notifications
  set state = 'failed',
      last_error = 'retry_exhausted',
      updated_at = now()
  where state = 'processing'
    and attempt_count >= 5
    and updated_at <= now() - interval '2 minutes';

  with picked as (
    select n.id
    from public.restaurant_driver_notifications n
    join public.restaurant_settings s on s.company_id = n.company_id
    where s.driver_notifications_enabled = true
      and (
        n.state = 'pending'
        or (n.state in ('failed', 'blocked') and n.attempt_count < 5 and n.updated_at <= now() - interval '30 seconds')
        or (n.state = 'processing' and n.attempt_count < 5 and n.updated_at <= now() - interval '2 minutes')
      )
    order by n.created_at, n.id
    limit v_limit
    for update skip locked
  ),
  claimed as (
    update public.restaurant_driver_notifications n
    set state = 'processing',
        attempt_count = n.attempt_count + 1,
        updated_at = now()
    from picked
    where n.id = picked.id
    returning n.*
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', c.id,
    'companyId', c.company_id,
    'orderId', c.order_id,
    'assignmentId', c.assignment_id,
    'driverId', c.driver_id,
    'eventKey', c.event_key,
    'language', c.language,
    'attemptCount', c.attempt_count
  ) order by c.created_at, c.id), '[]'::jsonb)
    into v_rows
  from claimed c;

  return v_rows;
end;
$$;

revoke all on function public.restaurant_driver_notification_claim(integer) from public, anon, authenticated;
grant execute on function public.restaurant_driver_notification_claim(integer) to service_role;

create or replace function public.restaurant_driver_notification_resolve(p_notification_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_note public.restaurant_driver_notifications;
  v_assignment public.restaurant_delivery_assignments;
  v_driver public.restaurant_drivers;
  v_order public.restaurant_orders;
  v_branch public.branches;
  v_cfg jsonb;
  v_items text;
  v_address text;
  v_pickup text;
  v_phone text;
  v_instructions text;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'restaurant_notifications_forbidden';
  end if;

  select * into v_note
  from public.restaurant_driver_notifications
  where id = p_notification_id;
  if v_note.id is null then
    return jsonb_build_object('ok', false, 'reason', 'notification_not_found');
  end if;

  select * into v_assignment
  from public.restaurant_delivery_assignments
  where id = v_note.assignment_id
    and company_id = v_note.company_id
    and order_id = v_note.order_id
    and driver_id = v_note.driver_id;
  if v_assignment.id is null then
    return jsonb_build_object('ok', false, 'reason', 'assignment_mismatch');
  end if;

  select * into v_driver
  from public.restaurant_drivers
  where id = v_note.driver_id
    and company_id = v_note.company_id;
  if v_driver.id is null or v_driver.is_active is not true then
    return jsonb_build_object('ok', false, 'reason', 'driver_unavailable');
  end if;
  if v_driver.whatsapp_opt_in is not true then
    return jsonb_build_object('ok', false, 'reason', 'driver_whatsapp_not_configured');
  end if;
  v_phone := nullif(btrim(coalesce(v_driver.phone, '')), '');
  if v_phone is null or v_phone !~ '^\+[1-9][0-9]{7,14}$' then
    return jsonb_build_object('ok', false, 'reason', 'invalid_driver_whatsapp');
  end if;

  v_cfg := internal.restaurant_driver_notification_event_config(v_note.company_id, v_note.event_key);
  if coalesce((v_cfg ->> 'enabled')::boolean, false) is not true then
    return jsonb_build_object('ok', false, 'reason', 'event_disabled');
  end if;

  select * into v_order
  from public.restaurant_orders
  where id = v_note.order_id
    and company_id = v_note.company_id;
  if v_order.id is null then
    return jsonb_build_object('ok', false, 'reason', 'order_not_found');
  end if;

  select * into v_branch
  from public.branches
  where id = v_order.branch_id
    and company_id = v_note.company_id;

  select string_agg(i.quantity::text || 'x ' || i.product_name, ', ' order by i.sort_order, i.created_at)
    into v_items
  from public.restaurant_order_items i
  where i.order_id = v_order.id
    and i.company_id = v_note.company_id;

  v_pickup := nullif(concat_ws(', ',
    nullif(btrim(coalesce(v_branch.address_line1, '')), ''),
    nullif(btrim(coalesce(v_branch.address_line2, '')), '')
  ), '');
  v_address := nullif(btrim(coalesce(
    v_order.delivery_address_snapshot ->> 'formatted',
    v_order.delivery_address_snapshot ->> 'address',
    v_order.delivery_address_snapshot ->> 'line1',
    ''
  )), '');
  if v_address is null and v_order.delivery_address_snapshot is not null then
    v_address := nullif(concat_ws(', ',
      nullif(btrim(coalesce(v_order.delivery_address_snapshot ->> 'street', '')), ''),
      nullif(btrim(coalesce(v_order.delivery_address_snapshot ->> 'area', '')), ''),
      nullif(btrim(coalesce(v_order.delivery_address_snapshot ->> 'city', '')), '')
    ), '');
  end if;
  if v_order.delivery_address_snapshot ? 'lat' and v_order.delivery_address_snapshot ? 'lng' then
    v_address := concat_ws(' ', v_address, '(' || (v_order.delivery_address_snapshot ->> 'lat') || ', ' || (v_order.delivery_address_snapshot ->> 'lng') || ')');
  end if;
  v_instructions := nullif(btrim(coalesce(
    v_order.delivery_address_snapshot ->> 'instructions',
    v_order.delivery_address_snapshot ->> 'notes',
    ''
  )), '');

  return jsonb_build_object(
    'ok', true,
    'companyId', v_note.company_id,
    'driverId', v_driver.id,
    'driverPhone', v_phone,
    'purpose', coalesce(v_cfg ->> 'purpose', case v_note.event_key
      when 'driver_assigned' then 'restaurant_driver_assigned'
      when 'order_ready_for_pickup' then 'restaurant_driver_ready_for_pickup'
      else 'restaurant_driver_trip_started'
    end),
    'language', v_note.language,
    'orderNumber', coalesce(v_order.display_number::text, v_order.order_number),
    'branchName', coalesce(v_branch.name, ''),
    'pickupAddress', coalesce(v_pickup, ''),
    'deliveryAddress', coalesce(v_address, ''),
    'customerContact', coalesce(nullif(btrim(coalesce(v_order.guest_contact ->> 'phone', '')), ''), ''),
    'orderSummary', coalesce(v_items, ''),
    'deliveryInstructions', coalesce(v_instructions, '')
  );
end;
$$;

revoke all on function public.restaurant_driver_notification_resolve(uuid) from public, anon, authenticated;
grant execute on function public.restaurant_driver_notification_resolve(uuid) to service_role;

create or replace function public.restaurant_driver_notification_mark(
  p_notification_id uuid,
  p_state text,
  p_error text default null,
  p_provider_message_id text default null
)
returns void
language plpgsql
security definer
set search_path = public, internal
as $$
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'restaurant_notifications_forbidden';
  end if;
  if p_state not in ('pending', 'processing', 'sent', 'skipped', 'failed', 'blocked') then
    raise exception 'invalid_status';
  end if;
  update public.restaurant_driver_notifications
  set state = p_state,
      last_error = nullif(btrim(coalesce(p_error, '')), ''),
      provider_message_id = coalesce(nullif(btrim(coalesce(p_provider_message_id, '')), ''), provider_message_id),
      updated_at = now()
  where id = p_notification_id
    and state is distinct from 'sent';
end;
$$;

revoke all on function public.restaurant_driver_notification_mark(uuid, text, text, text)
  from public, anon, authenticated;
grant execute on function public.restaurant_driver_notification_mark(uuid, text, text, text) to service_role;

drop function if exists public.restaurant_driver_save(uuid, text, text, uuid[], uuid[], boolean, boolean, jsonb, integer, integer, integer);

create or replace function public.restaurant_driver_save(
  p_id uuid default null,
  p_name text default null,
  p_phone text default null,
  p_branch_ids uuid[] default null,
  p_zone_ids uuid[] default null,
  p_is_active boolean default null,
  p_is_available boolean default null,
  p_working_hours jsonb default null,
  p_max_active_orders integer default null,
  p_quota integer default null,
  p_max_orders_per_trip integer default null,
  p_whatsapp_opt_in boolean default null
)
returns public.restaurant_drivers
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
  v_name text := nullif(btrim(coalesce(p_name, '')), '');
  v_phone text := nullif(btrim(coalesce(p_phone, '')), '');
  v_row public.restaurant_drivers;
begin
  if v_company_id is null then
    raise exception 'company_required';
  end if;
  if not internal.company_has_permission(v_company_id, 'restaurant.drivers.manage')
     and not internal.super_admin_cross_company() then
    raise exception 'restaurant_drivers_forbidden';
  end if;
  if not internal.restaurant_module_enabled(v_company_id) then
    raise exception 'module_disabled';
  end if;
  if v_name is null or char_length(v_name) > 120 then
    raise exception 'invalid_name';
  end if;
  if v_phone is null or char_length(v_phone) not between 3 and 40 then
    raise exception 'invalid_phone';
  end if;
  if p_working_hours is not null and not internal.restaurant_hours_are_valid(p_working_hours) then
    raise exception 'invalid_hours';
  end if;
  if p_max_active_orders is not null and p_max_active_orders not between 1 and 100 then
    raise exception 'invalid_max_active_orders';
  end if;
  if p_max_orders_per_trip is not null and p_max_orders_per_trip not between 1 and 100 then
    raise exception 'invalid_max_orders_per_trip';
  end if;
  if p_quota is not null and p_quota not between 1 and 1000 then
    raise exception 'invalid_quota';
  end if;
  if p_id is null and (p_branch_ids is null or cardinality(p_branch_ids) = 0) then
    raise exception 'branch_required';
  end if;
  if p_branch_ids is not null and cardinality(p_branch_ids) = 0 then
    raise exception 'branch_required';
  end if;
  if p_branch_ids is not null and exists (
    select 1 from unnest(p_branch_ids) as input(branch_id)
    where not exists (
      select 1 from public.branches b
      where b.id = input.branch_id and b.company_id = v_company_id and b.deleted_at is null
    )
  ) then
    raise exception 'branch_forbidden';
  end if;

  if p_id is null then
    insert into public.restaurant_drivers (
      company_id, name, phone, is_active, is_available, working_hours,
      max_active_orders, max_orders_per_trip, quota, whatsapp_opt_in
    ) values (
      v_company_id, v_name, v_phone, coalesce(p_is_active, true), coalesce(p_is_available, false),
      coalesce(p_working_hours, '{}'::jsonb), coalesce(p_max_active_orders, 3),
      coalesce(p_max_orders_per_trip, 3), p_quota, coalesce(p_whatsapp_opt_in, false)
    )
    returning * into v_row;
  else
    update public.restaurant_drivers
    set name = v_name,
        phone = v_phone,
        is_active = coalesce(p_is_active, is_active),
        is_available = coalesce(p_is_available, is_available),
        working_hours = coalesce(p_working_hours, working_hours),
        max_active_orders = coalesce(p_max_active_orders, max_active_orders),
        max_orders_per_trip = coalesce(p_max_orders_per_trip, max_orders_per_trip),
        quota = coalesce(p_quota, quota),
        whatsapp_opt_in = coalesce(p_whatsapp_opt_in, whatsapp_opt_in)
    where id = p_id
      and company_id = v_company_id
    returning * into v_row;
    if v_row.id is null then
      raise exception 'driver_forbidden';
    end if;
  end if;

  if p_branch_ids is not null then
    delete from public.restaurant_driver_branches where driver_id = v_row.id;
    insert into public.restaurant_driver_branches (driver_id, branch_id, company_id)
    select distinct v_row.id, input.branch_id, v_company_id
    from unnest(p_branch_ids) as input(branch_id);
    delete from public.restaurant_driver_zones z
    using public.restaurant_delivery_zones dz
    where z.driver_id = v_row.id
      and dz.id = z.zone_id
      and not (dz.branch_id = any (p_branch_ids));
  end if;

  if p_zone_ids is not null then
    if exists (
      select 1 from unnest(p_zone_ids) as input(zone_id)
      where not exists (
        select 1
        from public.restaurant_delivery_zones dz
        join public.restaurant_driver_branches b
          on b.branch_id = dz.branch_id and b.driver_id = v_row.id
        where dz.id = input.zone_id and dz.company_id = v_company_id
      )
    ) then
      raise exception 'zone_forbidden';
    end if;
    delete from public.restaurant_driver_zones where driver_id = v_row.id;
    insert into public.restaurant_driver_zones (driver_id, zone_id, company_id)
    select distinct v_row.id, input.zone_id, v_company_id
    from unnest(p_zone_ids) as input(zone_id);
  end if;

  perform internal.restaurant_audit(
    v_company_id, case when p_id is null then 'CREATE' else 'UPDATE' end,
    'restaurant_drivers', v_row.id::text,
    jsonb_build_object(
      'is_active', v_row.is_active,
      'is_available', v_row.is_available,
      'max_active_orders', v_row.max_active_orders,
      'max_orders_per_trip', v_row.max_orders_per_trip,
      'whatsapp_opt_in', v_row.whatsapp_opt_in
    )
  );
  return v_row;
end;
$$;

revoke all on function public.restaurant_driver_save(uuid, text, text, uuid[], uuid[], boolean, boolean, jsonb, integer, integer, integer, boolean)
  from public, anon;
grant execute on function public.restaurant_driver_save(uuid, text, text, uuid[], uuid[], boolean, boolean, jsonb, integer, integer, integer, boolean)
  to authenticated, service_role;
