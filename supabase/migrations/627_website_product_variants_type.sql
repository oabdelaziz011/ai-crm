-- 622 — Public catalog colors and sizes are returned only for product-type items.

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
      'currency', item.currency,
      'imageUrl', item.image_url,
      'imageUrls', item.image_urls,
      'categoryId', item.category_id,
      'categoryName', item.category_name,
      'productType', item.product_type,
      'variants', item.variants
    ) order by item.sort_ord nulls last, item.name, item.id)
    from (
      select
        p.id,
        p.name,
        p.description,
        p.category_id,
        p.product_type,
        c.name as category_name,
        sel.ord as sort_ord,
        internal.normalize_currency_code(p.currency) as currency,
        case
          when coalesce(nullif(btrim(p.product_type), ''), 'product') = 'product'
            then internal.catalog_public_variants(p.metadata)
          else '{"colors":[],"sizes":[],"combinations":[]}'::jsonb
        end as variants,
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
        and internal.normalize_currency_code(p.currency) is not null
        and (not v_use_selected or sel.id is not null)
      order by sel.ord nulls last, p.name, p.id
      limit case when v_use_selected then 48 else 240 end
    ) item
  ), '[]'::jsonb);
end;
$$;

revoke all on function public.website_public_products(text) from public;
grant execute on function public.website_public_products(text) to anon, authenticated, service_role;
