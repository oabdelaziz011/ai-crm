-- Atomic daily sequential sales order numbers: SO-YYYYMMDD-####
-- Replaces race-prone count+1 allocation in application code.

create table if not exists public.company_sales_order_daily_counters (
  company_id uuid not null references public.companies (id) on delete cascade,
  day_key text not null,
  last_seq integer not null default 0,
  updated_at timestamptz not null default now(),
  primary key (company_id, day_key),
  constraint company_sales_order_daily_counters_day_key_chk
    check (day_key ~ '^[0-9]{8}$'),
  constraint company_sales_order_daily_counters_last_seq_chk
    check (last_seq >= 0)
);

comment on table public.company_sales_order_daily_counters is
  'Per-company daily sequence for sales order numbers (SO-YYYYMMDD-####).';

create or replace function public.allocate_sales_order_number(p_company_id uuid)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_day_key text;
  v_next integer;
  v_prefix text;
  v_existing_max integer;
begin
  if p_company_id is null then
    raise exception 'company_id required';
  end if;

  v_day_key := to_char((now() at time zone 'utc'), 'YYYYMMDD');
  v_prefix := 'SO-' || v_day_key || '-';

  -- Seed from existing rows for this day so restarts do not collide.
  select coalesce(
    max(
      nullif(
        substring(order_number from length(v_prefix) + 1),
        ''
      )::integer
    ),
    0
  )
  into v_existing_max
  from public.sales_orders
  where company_id = p_company_id
    and order_number like v_prefix || '%'
    and order_number ~ ('^' || v_prefix || '[0-9]{4,}$');

  insert into public.company_sales_order_daily_counters (company_id, day_key, last_seq)
  values (p_company_id, v_day_key, v_existing_max)
  on conflict (company_id, day_key) do nothing;

  update public.company_sales_order_daily_counters
  set
    last_seq = greatest(last_seq, v_existing_max) + 1,
    updated_at = now()
  where company_id = p_company_id
    and day_key = v_day_key
  returning last_seq into v_next;

  if v_next is null then
    raise exception 'failed to allocate sales order number';
  end if;

  return v_prefix || lpad(v_next::text, 4, '0');
end;
$$;

revoke all on function public.allocate_sales_order_number(uuid) from public;
grant execute on function public.allocate_sales_order_number(uuid) to service_role;
grant execute on function public.allocate_sales_order_number(uuid) to authenticated;

comment on function public.allocate_sales_order_number(uuid) is
  'Atomically allocates the next SO-YYYYMMDD-#### for a company (UTC day).';
