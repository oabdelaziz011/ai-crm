-- Public website products: honor the Studio selection and order, make ties stable,
-- and publish enough description for the in-page product detail sheet.
--
-- * products.mode = 'selected' with a non-empty ids array returns exactly those catalog
--   products, in Studio id order. Inactive, deleted, or other-company ids are skipped.
--   The alphabetical 24-cap does not apply there; the cap is 48 (Studio keeps at most 24 ids).
-- * Any other case keeps the all-active path, ordered by name then id so equal names never swap.
-- * Description is clipped at 1000 characters (was 280). Price stays the customer gross only.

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
begin
  select * into v_ctx from internal.website_published_context(p_slug) limit 1;
  if not found or coalesce((v_ctx.sections->>'products')::boolean, false) is not true then
    return '[]'::jsonb;
  end if;

  select coalesce(p.content, '{}'::jsonb)
  into v_content
  from public.web_presence_pages p
  where p.company_id = v_ctx.company_id;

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
      'currency', coalesce(nullif(btrim(item.currency), ''), 'USD'),
      'imageUrl', item.image_url,
      'imageUrls', item.image_urls
    ) order by item.sort_ord nulls last, item.name, item.id)
    from (
      select
        p.id,
        p.name,
        p.description,
        sel.ord as sort_ord,
        case
          when coalesce(p.tax_percent, 0) <= 0 then p.base_price
          when coalesce(p.price_tax_mode, 'inclusive') = 'exclusive'
            then round((p.base_price * (1 + p.tax_percent / 100.0))::numeric, 2)
          else p.base_price
        end as customer_price,
        p.currency,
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
      left join unnest(v_selected) with ordinality as sel(id, ord) on sel.id = p.id
      where p.company_id = v_ctx.company_id
        and p.is_active
        and p.deleted_at is null
        and (not v_use_selected or sel.id is not null)
      order by sel.ord nulls last, p.name, p.id
      limit case when v_use_selected then 48 else 24 end
    ) item
  ), '[]'::jsonb);
end;
$$;

comment on function public.website_public_products(text) is
  'Active catalog products for a published company website. Studio-selected ids keep Studio order; otherwise name then id. Price is the customer gross total only.';
