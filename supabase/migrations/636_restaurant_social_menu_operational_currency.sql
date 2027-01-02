-- Present published social-menu item prices in the same operational currency
-- used by restaurant carts. Stored catalog prices and currency labels stay unchanged.

do $$
declare
  def text;
begin
  def := pg_get_functiondef('public.restaurant_social_menu(uuid,uuid,text)'::regprocedure);
  if position($old$      'currency', coalesce(nullif(btrim(v_row.currency), ''), v_currency),$old$ in def) = 0 then
    if position($new$      'currency', v_currency,$new$ in def) > 0 then
      return;
    end if;
    raise exception 'restaurant_social_menu item currency snippet missing';
  end if;
  def := replace(
    def,
    $old$      'currency', coalesce(nullif(btrim(v_row.currency), ''), v_currency),$old$,
    $new$      'currency', v_currency,$new$
  );
  execute def;
end;
$$;
