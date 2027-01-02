-- Present restaurant menu headers and item prices in the serving or holding
-- branch operational currency. Stored catalog amounts and currency labels stay
-- unchanged. Mixed-currency companies must not fall back to the company default.

create or replace function internal.restaurant_menu_display_currency(p_company_id uuid, p_branch_id uuid)
returns text
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_currency text;
begin
  if p_company_id is null then
    raise exception 'company_required';
  end if;
  if p_branch_id is not null then
    return internal.restaurant_operational_currency(p_branch_id);
  end if;

  v_currency := internal.restaurant_company_branch_currency(p_company_id);
  if v_currency is not null then
    return v_currency;
  end if;

  select internal.restaurant_operational_currency(b.id)
    into v_currency
  from public.branches b
  join public.restaurant_branch_settings bs
    on bs.branch_id = b.id
   and bs.company_id = b.company_id
  where b.company_id = p_company_id
    and b.deleted_at is null
    and b.status = 'active'
    and coalesce(bs.accepting_orders, false)
  order by b.created_at, b.id
  limit 1;

  if v_currency is null or v_currency !~ '^[A-Z]{3}$' then
    raise exception 'currency_unavailable';
  end if;
  return v_currency;
end;
$$;

revoke all on function internal.restaurant_menu_display_currency(uuid, uuid) from public, anon, authenticated;

do $$
declare
  def text;
  fn text;
begin
  foreach fn in array array[
    'public.restaurant_social_menu(uuid,uuid,text)',
    'public.restaurant_pos_menu(uuid,uuid,text)'
  ]
  loop
    def := replace(pg_get_functiondef(fn::regprocedure), E'\r\n', E'\n');
    if position($old$      'currency', coalesce(nullif(btrim(v_row.currency), ''), v_currency),$old$ in def) > 0 then
      def := replace(
        def,
        $old$      'currency', coalesce(nullif(btrim(v_row.currency), ''), v_currency),$old$,
        $new$      'currency', v_currency,$new$
      );
    elsif position($new$      'currency', v_currency,$new$ in def) = 0 then
      raise exception '% item currency snippet missing', fn;
    end if;

    if position($old$  v_currency := case
    when p_branch_id is not null then internal.restaurant_operational_currency(p_branch_id)
    else coalesce(
      internal.restaurant_company_branch_currency(p_company_id),
      nullif(upper(btrim(coalesce(v_settings.default_currency, ''))), ''),
      'USD'
    )
  end;$old$ in def) > 0 then
      def := replace(
        def,
        $old$  v_currency := case
    when p_branch_id is not null then internal.restaurant_operational_currency(p_branch_id)
    else coalesce(
      internal.restaurant_company_branch_currency(p_company_id),
      nullif(upper(btrim(coalesce(v_settings.default_currency, ''))), ''),
      'USD'
    )
  end;$old$,
        $new$  v_currency := internal.restaurant_menu_display_currency(p_company_id, p_branch_id);$new$
      );
    elsif position('internal.restaurant_menu_display_currency(p_company_id, p_branch_id)' in def) = 0 then
      raise exception '% header currency snippet missing', fn;
    end if;

    execute def;
  end loop;
end;
$$;

do $$
declare
  def text;
begin
  def := replace(pg_get_functiondef('public.website_public_restaurant_menu(text,text,uuid)'::regprocedure), E'\r\n', E'\n');
  if position($old$  v_currency := case
    when p_branch_id is not null then internal.restaurant_operational_currency(p_branch_id)
    else coalesce(
      internal.restaurant_company_branch_currency(v_company_id),
      nullif(upper(btrim(coalesce(v_settings.default_currency, ''))), ''),
      'USD'
    )
  end;$old$ in def) > 0 then
    def := replace(
      def,
      $old$  v_currency := case
    when p_branch_id is not null then internal.restaurant_operational_currency(p_branch_id)
    else coalesce(
      internal.restaurant_company_branch_currency(v_company_id),
      nullif(upper(btrim(coalesce(v_settings.default_currency, ''))), ''),
      'USD'
    )
  end;$old$,
      $new$  v_currency := internal.restaurant_menu_display_currency(v_company_id, p_branch_id);$new$
    );
    execute def;
  elsif position('internal.restaurant_menu_display_currency(v_company_id, p_branch_id)' in def) = 0 then
    raise exception 'website_public_restaurant_menu header currency snippet missing';
  end if;
end;
$$;
