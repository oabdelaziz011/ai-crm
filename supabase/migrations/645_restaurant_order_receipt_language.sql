-- Proposed only. Do not apply without explicit approval.
-- Freezes the receipt language on the order at confirmation.
-- Later conversation language changes do not rewrite receipt_language.
-- Historical orders stay unchanged until this migration is approved and applied.

alter table public.restaurant_orders
  add column if not exists receipt_language text;

alter table public.restaurant_orders
  drop constraint if exists restaurant_orders_receipt_language_check;

alter table public.restaurant_orders
  add constraint restaurant_orders_receipt_language_check
  check (receipt_language is null or receipt_language in ('ar', 'en', 'de'));

create or replace function internal.restaurant_order_freeze_receipt_language()
returns trigger
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_language text;
begin
  if tg_op = 'UPDATE' then
    if old.receipt_language is not null then
      new.receipt_language := old.receipt_language;
    end if;
    return new;
  end if;

  select nullif(btrim(coalesce(c.content_language, '')), '')
    into v_language
  from public.restaurant_social_order_contexts c
  where c.company_id = new.company_id
    and c.cart_id = new.cart_id
  order by c.updated_at desc
  limit 1;

  if v_language is null or v_language not in ('ar', 'en', 'de') then
    select nullif(btrim(coalesce(cart.content_language, '')), '')
      into v_language
    from public.restaurant_carts cart
    where cart.id = new.cart_id
      and cart.company_id = new.company_id;
  end if;

  if v_language is null or v_language not in ('ar', 'en', 'de') then
    v_language := 'en';
  end if;
  new.receipt_language := v_language;
  return new;
end;
$$;

drop trigger if exists restaurant_order_freeze_receipt_language on public.restaurant_orders;
create trigger restaurant_order_freeze_receipt_language
before insert or update of receipt_language on public.restaurant_orders
for each row
execute function internal.restaurant_order_freeze_receipt_language();

revoke all on function internal.restaurant_order_freeze_receipt_language() from public, anon, authenticated;
