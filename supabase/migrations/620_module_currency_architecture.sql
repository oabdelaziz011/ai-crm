-- 615 — Module currency architecture
-- Restaurant uses the selected branch currency. Products and reservations use
-- company settings currency. Amounts are never converted. Historical snapshots stay.

create or replace function internal.normalize_currency_code(p_currency text)
returns text
language plpgsql
immutable
as $$
declare
  v_code text := upper(btrim(coalesce(p_currency, '')));
begin
  if v_code ~ '^[A-Z]{3}$' then
    return v_code;
  end if;
  return null;
end;
$$;

revoke all on function internal.normalize_currency_code(text) from public, anon, authenticated;

create or replace function public.resolve_company_operational_currency(p_company_id uuid)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_code text;
begin
  if p_company_id is null then
    raise exception 'currency_unavailable';
  end if;

  select nullif(upper(btrim(coalesce(default_currency, ''))), '')
    into v_code
  from public.company_financial_settings
  where company_id = p_company_id;

  if v_code is not null then
    if v_code !~ '^[A-Z]{3}$' then
      raise exception 'currency_invalid';
    end if;
    return v_code;
  end if;

  v_code := nullif(upper(btrim(coalesce(public.resolve_billing_setting_value('default_currency', p_company_id)#>>'{}', ''))), '');
  if v_code is not null then
    if v_code !~ '^[A-Z]{3}$' then
      raise exception 'currency_invalid';
    end if;
    return v_code;
  end if;

  raise exception 'currency_unavailable';
end;
$$;

revoke all on function public.resolve_company_operational_currency(uuid) from public;
grant execute on function public.resolve_company_operational_currency(uuid) to authenticated, service_role;

-- Preserve current restaurant behavior by copying the previously resolved
-- branch currency into empty branch settings. Prices, taxes, and totals stay.
update public.restaurant_branch_settings bs
set currency = internal.restaurant_operational_currency(bs.branch_id)
where internal.normalize_currency_code(bs.currency) is null
  and internal.normalize_currency_code(internal.restaurant_operational_currency(bs.branch_id)) is not null;

create or replace function internal.restaurant_operational_currency(p_branch_id uuid)
returns text
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_currency text;
  v_company_id uuid;
begin
  if p_branch_id is null then
    raise exception 'currency_unavailable';
  end if;

  select b.company_id, internal.normalize_currency_code(bs.currency)
    into v_company_id, v_currency
  from public.branches b
  left join public.restaurant_branch_settings bs on bs.branch_id = b.id
  where b.id = p_branch_id
    and b.deleted_at is null;

  if v_company_id is null then
    raise exception 'branch_not_found';
  end if;
  if v_currency is null then
    raise exception 'currency_unavailable';
  end if;
  return v_currency;
end;
$$;

revoke all on function internal.restaurant_operational_currency(uuid) from public, anon, authenticated;

create or replace function public.website_company_currency(p_slug text)
returns text
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_ctx record;
begin
  select * into v_ctx from internal.website_published_context(p_slug) limit 1;
  if not found then
    return null;
  end if;
  return public.resolve_company_operational_currency(v_ctx.company_id);
end;
$$;

revoke all on function public.website_company_currency(text) from public;
grant execute on function public.website_company_currency(text) to anon, authenticated, service_role;

create or replace function internal.freeze_currency_column()
returns trigger
language plpgsql
as $$
begin
  if new.currency is distinct from old.currency then
    raise exception 'currency_snapshot_immutable';
  end if;
  return new;
end;
$$;

drop trigger if exists sales_orders_currency_immutable on public.sales_orders;
create trigger sales_orders_currency_immutable
before update on public.sales_orders
for each row execute function internal.freeze_currency_column();

drop trigger if exists scheduling_bookings_currency_immutable on public.scheduling_bookings;
create trigger scheduling_bookings_currency_immutable
before update on public.scheduling_bookings
for each row execute function internal.freeze_currency_column();

drop trigger if exists company_payment_attempts_currency_immutable on public.company_payment_attempts;
create trigger company_payment_attempts_currency_immutable
before update on public.company_payment_attempts
for each row execute function internal.freeze_currency_column();

drop trigger if exists company_payment_refunds_currency_immutable on public.company_payment_refunds;
create trigger company_payment_refunds_currency_immutable
before update on public.company_payment_refunds
for each row execute function internal.freeze_currency_column();

drop trigger if exists restaurant_payment_attempts_currency_immutable on public.restaurant_payment_attempts;
create trigger restaurant_payment_attempts_currency_immutable
before update on public.restaurant_payment_attempts
for each row execute function internal.freeze_currency_column();

do $$
declare
  def text;
begin
  def := pg_get_functiondef('public.website_public_restaurant_menu(text,text,uuid)'::regprocedure);
  if position('internal.restaurant_company_branch_currency(v_company_id)' in def) = 0 then
    raise exception 'menu currency resolver snippet missing';
  end if;
  def := replace(
    def,
    $old$
  v_currency := case
    when p_branch_id is not null then internal.restaurant_operational_currency(p_branch_id)
    else coalesce(
      internal.restaurant_company_branch_currency(v_company_id),
      nullif(upper(btrim(coalesce(v_settings.default_currency, ''))), ''),
      'USD'
    )
  end;
$old$,
    $new$
  if p_branch_id is not null then
    v_currency := internal.restaurant_operational_currency(p_branch_id);
  else
    v_currency := internal.restaurant_company_branch_currency(v_company_id);
    if v_currency is null then
      select internal.restaurant_operational_currency(b.id)
        into v_currency
      from public.branches b
      join public.restaurant_branch_settings bs
        on bs.branch_id = b.id
       and bs.company_id = v_company_id
      where b.company_id = v_company_id
        and b.deleted_at is null
        and b.status = 'active'
      order by b.is_primary desc nulls last, b.name
      limit 1;
    end if;
  end if;
  if v_currency is null or v_currency !~ '^[A-Z]{3}$' then
    raise exception 'currency_unavailable';
  end if;
$new$
  );
  def := replace(
    def,
    $old$        'country', b.country,$old$,
    $new$        'country', b.country,
        'currency', internal.restaurant_operational_currency(b.id),$new$
  );
  def := replace(
    def,
    $old$      'currency', coalesce(nullif(btrim(v_row.currency), ''), v_currency),$old$,
    $new$      'currency', v_currency,$new$
  );
  execute def;
end;
$$;

do $$
declare
  def text;
begin
  def := pg_get_functiondef('internal.restaurant_price_line(uuid,uuid,uuid,uuid,uuid[],integer,text,uuid,text,text,integer)'::regprocedure);
  if position($old$  if upper(btrim(v_product.currency)) <> v_currency then
    raise exception 'currency_mismatch';
  end if;$old$ in def) = 0
     and position('internal.restaurant_operational_currency(p_branch_id)' in def) = 0 then
    raise exception 'price line currency snippet missing';
  end if;
  if position($old$  if upper(btrim(v_product.currency)) <> v_currency then
    raise exception 'currency_mismatch';
  end if;$old$ in def) > 0 then
    def := replace(
      def,
      $old$  if upper(btrim(v_product.currency)) <> v_currency then
    raise exception 'currency_mismatch';
  end if;$old$,
      $new$  -- Restaurant amounts stay stored. The selected branch currency is authoritative.
  if p_branch_id is not null
     and v_currency <> internal.restaurant_operational_currency(p_branch_id) then
    raise exception 'currency_mismatch';
  end if;$new$
    );
    execute def;
  end if;
end;
$$;

do $$
declare
  def text;
begin
  def := pg_get_functiondef('internal.restaurant_cart_price_breakdown(public.restaurant_carts)'::regprocedure);
  if position($old$  v_currency := coalesce(v_currency, nullif(btrim(p_cart.currency), ''), 'USD');$old$ in def) = 0 then
    raise exception 'cart price currency snippet missing';
  end if;
  def := replace(
    def,
    $old$  v_currency := coalesce(v_currency, nullif(btrim(p_cart.currency), ''), 'USD');$old$,
    $new$  if p_cart.branch_id is not null then
    v_currency := internal.restaurant_operational_currency(p_cart.branch_id);
  else
    v_currency := internal.normalize_currency_code(p_cart.currency);
  end if;
  if v_currency is null then
    raise exception 'currency_unavailable';
  end if;
  if internal.normalize_currency_code(p_cart.currency) is distinct from v_currency then
    raise exception 'currency_mismatch';
  end if;$new$
  );
  execute def;
end;
$$;

do $$
declare
  def text;
begin
  def := pg_get_functiondef('public.website_public_shop_order(text,text,text,text,text,uuid,jsonb,text)'::regprocedure);
  if position($old$      v_currency := coalesce(nullif(btrim(v_product.currency), ''), 'EGP');$old$ in def) = 0 then
    raise exception 'shop order currency snippet missing';
  end if;
  def := replace(
    def,
    $old$  if not found then
    raise exception 'website_unavailable';
  end if;$old$,
    $new$  if not found then
    raise exception 'website_unavailable';
  end if;
  v_currency := public.resolve_company_operational_currency(v_ctx.company_id);$new$
  );
  def := replace(
    def,
    $old$    if v_currency is null then
      v_currency := coalesce(nullif(btrim(v_product.currency), ''), 'EGP');
    elsif v_currency <> coalesce(nullif(btrim(v_product.currency), ''), 'EGP') then
      raise exception 'website_shop_currency';
    end if;$old$,
    $new$    if internal.normalize_currency_code(v_product.currency) is distinct from v_currency then
      raise exception 'website_shop_currency';
    end if;$new$
  );
  def := replace(
    def,
    $old$      'currency', coalesce(v_currency, 'EGP'),$old$,
    $new$      'currency', v_currency,$new$
  );
  execute def;
end;
$$;

create or replace function public.website_public_products(p_slug text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_ctx record;
  v_content jsonb;
  v_ids_raw jsonb;
  v_selected uuid[] := '{}'::uuid[];
  v_use_selected boolean := false;
  v_shop boolean := false;
  v_currency text;
begin
  select * into v_ctx from internal.website_published_context(p_slug) limit 1;
  if not found then
    return '[]'::jsonb;
  end if;

  select coalesce(p.content, '{}'::jsonb)
    into v_content
  from public.web_presence_pages p
  where p.company_id = v_ctx.company_id;

  v_shop := coalesce((v_content #>> '{shop,enabled}')::boolean, false);
  if coalesce((v_ctx.sections->>'products')::boolean, false) is not true and not v_shop then
    return '[]'::jsonb;
  end if;

  v_currency := public.resolve_company_operational_currency(v_ctx.company_id);

  v_ids_raw := v_content #> '{products,ids}';
  if coalesce(v_content #>> '{products,mode}', 'all') = 'selected'
     and jsonb_typeof(v_ids_raw) = 'array' then
    select coalesce(array_agg(d.id order by d.ord), '{}'::uuid[])
    into v_selected
    from (
      select e.id, min(e.ord) as ord
      from (
        select
          case
            when t.value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
              then t.value::uuid
            else null
          end as id,
          t.ord
        from jsonb_array_elements_text(v_ids_raw) with ordinality as t(value, ord)
        where t.ord <= 48
      ) e
      where e.id is not null
      group by e.id
    ) d;
    v_use_selected := coalesce(cardinality(v_selected), 0) > 0;
  end if;

  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', item.id,
      'name', item.name,
      'description', left(coalesce(item.description, ''), 1000),
      'price', item.customer_price,
      'currency', v_currency,
      'imageUrl', item.image_url,
      'imageUrls', item.image_urls,
      'categoryId', item.category_id,
      'categoryName', item.category_name
    ) order by item.sort_ord nulls last, item.name, item.id)
    from (
      select
        p.id,
        p.name,
        p.description,
        p.category_id,
        c.name as category_name,
        sel.ord as sort_ord,
        case
          when coalesce(p.tax_percent, 0) <= 0 then p.base_price
          when coalesce(p.price_tax_mode, 'inclusive') = 'exclusive'
            then round((p.base_price * (1 + p.tax_percent / 100.0))::numeric, 2)
          else p.base_price
        end as customer_price,
        (
          select img
          from unnest(p.image_urls) as img
          where img ~ '^(https://[^[:space:]]+|http://(localhost|127\.0\.0\.1)(:[0-9]+)?/storage/v1/object/public/company-branding/[^[:space:]]+)$'
          limit 1
        ) as image_url,
        coalesce((
          select jsonb_agg(photo.img order by photo.ord)
          from (
            select img, ord
            from unnest(p.image_urls) with ordinality as listed(img, ord)
            where img ~ '^(https://[^[:space:]]+|http://(localhost|127\.0\.0\.1)(:[0-9]+)?/storage/v1/object/public/company-branding/[^[:space:]]+)$'
            limit 5
          ) photo
        ), '[]'::jsonb) as image_urls
      from public.catalog_products p
      left join public.product_categories c
        on c.id = p.category_id
       and c.company_id = p.company_id
       and c.deleted_at is null
      left join unnest(v_selected) with ordinality as sel(id, ord) on sel.id = p.id
      where p.company_id = v_ctx.company_id
        and p.is_active
        and p.deleted_at is null
        and p.product_type is distinct from 'restaurant_menu'
        and internal.normalize_currency_code(p.currency) = v_currency
        and (not v_use_selected or sel.id is not null)
      order by sel.ord nulls last, p.name, p.id
      limit case when v_use_selected then 48 else 240 end
    ) item
  ), '[]'::jsonb);
end;
$$;

create or replace function public.website_service_pricing(p_company_id uuid, p_service_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_allowed boolean := false;
  v_currency text;
begin
  if p_company_id is null or p_service_id is null then
    return '[]'::jsonb;
  end if;

  if auth.role() = 'authenticated'
     and (public.is_super_admin() or p_company_id = public.current_company_id()) then
    v_allowed := true;
  else
    select exists (
      select 1
      from public.web_presence_pages p
      where p.company_id = p_company_id
        and p.published
        and p.enabled
    )
    into v_allowed;
  end if;

  if not v_allowed then
    return '[]'::jsonb;
  end if;

  if not exists (
    select 1
    from public.scheduling_services s
    where s.id = p_service_id
      and s.company_id = p_company_id
      and s.status = 'active'
      and s.deleted_at is null
  ) then
    return '[]'::jsonb;
  end if;

  v_currency := public.resolve_company_operational_currency(p_company_id);

  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', r.id,
      'code', t.code,
      'label', t.label,
      'priceCents', r.price_cents,
      'currency', v_currency,
      'durationMinutes', r.duration_minutes,
      'isDefault', r.is_default
    ) order by r.is_default desc, t.sort_order, t.label)
    from public.scheduling_service_pricing_rules r
    join public.scheduling_pricing_rule_types t
      on t.id = r.type_id
     and t.company_id = r.company_id
     and t.active
    where r.company_id = p_company_id
      and r.service_id = p_service_id
      and r.deleted_at is null
      and (
        internal.normalize_currency_code(r.currency) is null
        or internal.normalize_currency_code(r.currency) = v_currency
      )
  ), '[]'::jsonb);
end;
$$;

do $$
declare
  def text;
begin
  def := pg_get_functiondef('public.website_public_resolve(text)'::regprocedure);
  if position($old$          'currency', coalesce(svc.currency, 'USD')$old$ in def) = 0 then
    raise exception 'website resolve currency snippet missing';
  end if;
  def := replace(
    def,
    $old$          'currency', coalesce(svc.currency, 'USD')$old$,
    $new$          'currency', public.resolve_company_operational_currency(v_ctx.company_id)$new$
  );
  def := replace(
    def,
    $old$        and deleted_at is null
      order by name
      limit 24
    ) svc;$old$,
    $new$        and deleted_at is null
        and (
          internal.normalize_currency_code(currency) is null
          or internal.normalize_currency_code(currency) = public.resolve_company_operational_currency(v_ctx.company_id)
        )
      order by name
      limit 24
    ) svc;$new$
  );
  execute def;
end;
$$;

do $$
declare
  def text;
begin
  def := pg_get_functiondef('public.company_payment_attempt_create(uuid,text,uuid,text,integer)'::regprocedure);
  if position($old$upper(btrim(coalesce(b.currency, 'EGP')))$old$ in def) = 0 then
    raise exception 'company payment booking currency snippet missing';
  end if;
  def := replace(
    def,
    $old$upper(btrim(coalesce(b.currency, 'EGP')))$old$,
    $new$internal.normalize_currency_code(b.currency)$new$
  );
  execute def;
end;
$$;

do $$
declare
  def text;
  sig text;
begin
  for sig in
    select p.oid::regprocedure::text
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname in ('website_reservation_payment', 'website_booking_payment', 'company_reservation_checkout')
  loop
    def := pg_get_functiondef(sig::regprocedure);
    if position($old$upper(btrim(coalesce(v_booking.currency, 'EGP')))$old$ in def) > 0 then
      def := replace(
        def,
        $old$upper(btrim(coalesce(v_booking.currency, 'EGP')))$old$,
        $new$internal.normalize_currency_code(v_booking.currency)$new$
      );
      execute def;
    end if;
  end loop;
end;
$$;

revoke all on function public.website_public_products(text) from public;
grant execute on function public.website_public_products(text) to anon, authenticated, service_role;
revoke all on function public.website_service_pricing(uuid, uuid) from public;
grant execute on function public.website_service_pricing(uuid, uuid) to anon, authenticated, service_role;
