-- Keep restaurant menu item amounts in the stored catalog currency.
-- Branch currency remains the cart and fee currency. Amounts are not converted.
-- Variants and modifiers have no currency column and stay in the parent item currency.

create or replace function internal.restaurant_menu_item_currency(p_item_currency text, p_fallback text)
returns text
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_currency text;
begin
  v_currency := internal.normalize_currency_code(p_item_currency);
  if v_currency is not null then
    return v_currency;
  end if;

  v_currency := internal.normalize_currency_code(p_fallback);
  if v_currency is not null then
    return v_currency;
  end if;

  raise exception 'currency_unavailable';
end;
$$;

revoke all on function internal.restaurant_menu_item_currency(text, text) from public, anon, authenticated;

do $$
declare
  def text;
  fn text;
begin
  foreach fn in array array[
    'public.restaurant_social_menu(uuid,uuid,text)',
    'public.restaurant_pos_menu(uuid,uuid,text)',
    'public.website_public_restaurant_menu(text,text,uuid)'
  ]
  loop
    def := replace(pg_get_functiondef(fn::regprocedure), E'\r\n', E'\n');
    if position($old$      'currency', v_currency,$old$ in def) > 0 then
      def := replace(
        def,
        $old$      'currency', v_currency,$old$,
        $new$      'currency', internal.restaurant_menu_item_currency(v_row.currency, v_currency),$new$
      );
    elsif position('internal.restaurant_menu_item_currency(v_row.currency, v_currency)' in def) = 0 then
      raise exception '% item currency snippet missing', fn;
    end if;
    execute def;
  end loop;
end;
$$;
