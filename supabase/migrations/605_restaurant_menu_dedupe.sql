-- Collapse duplicate restaurant categories and same-version menu items.
-- Keeps the copy that already has photos, copies missing photos onto that keeper,
-- and rejects later saves that would recreate the same category or item name.
-- Draft clones stay separate from the published product; uniqueness is per menu version.

create or replace function internal.restaurant_menu_normalized_name(p_name text)
returns text
language sql
immutable
as $$
  select lower(btrim(coalesce(p_name, '')));
$$;

revoke all on function internal.restaurant_menu_normalized_name(text) from public, anon, authenticated;

create or replace function internal.restaurant_menu_copy_missing_translations(
  p_company_id uuid,
  p_entity_type text,
  p_from_id uuid,
  p_to_id uuid
)
returns void
language plpgsql
security definer
set search_path = public, internal
as $$
begin
  insert into public.restaurant_content_translations (
    company_id, entity_type, entity_id, field_name, language, value, updated_by
  )
  select
    p_company_id, p_entity_type, p_to_id, t.field_name, t.language, t.value, t.updated_by
  from public.restaurant_content_translations t
  where t.company_id = p_company_id
    and t.entity_type = p_entity_type
    and t.entity_id = p_from_id
  on conflict (entity_type, entity_id, field_name, language) do nothing;
end;
$$;

revoke all on function internal.restaurant_menu_copy_missing_translations(uuid, text, uuid, uuid)
  from public, anon, authenticated;

create or replace function internal.restaurant_menu_retire_duplicate_product(
  p_company_id uuid,
  p_keeper_id uuid,
  p_loser_id uuid
)
returns void
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_keeper_images text[];
  v_loser_images text[];
begin
  if p_keeper_id is null or p_loser_id is null or p_keeper_id = p_loser_id then
    return;
  end if;

  select coalesce(image_urls, '{}'::text[]) into v_keeper_images
  from public.catalog_products
  where id = p_keeper_id and company_id = p_company_id;

  select coalesce(image_urls, '{}'::text[]) into v_loser_images
  from public.catalog_products
  where id = p_loser_id and company_id = p_company_id;

  if coalesce(array_length(v_keeper_images, 1), 0) = 0
     and coalesce(array_length(v_loser_images, 1), 0) > 0 then
    update public.catalog_products
    set image_urls = v_loser_images,
        metadata = coalesce(metadata, '{}'::jsonb) - 'restaurant_menu_image',
        updated_at = now()
    where id = p_keeper_id
      and company_id = p_company_id;
  end if;

  perform internal.restaurant_menu_copy_missing_translations(
    p_company_id, 'catalog_product', p_loser_id, p_keeper_id
  );

  update public.restaurant_order_items
  set product_id = p_keeper_id
  where company_id = p_company_id
    and product_id = p_loser_id;

  update public.restaurant_cart_items
  set product_id = p_keeper_id
  where company_id = p_company_id
    and product_id = p_loser_id;

  delete from public.restaurant_branch_item_overrides loser
  where loser.company_id = p_company_id
    and loser.product_id = p_loser_id
    and exists (
      select 1
      from public.restaurant_branch_item_overrides keeper
      where keeper.branch_id = loser.branch_id
        and keeper.product_id = p_keeper_id
    );

  update public.restaurant_branch_item_overrides
  set product_id = p_keeper_id,
      updated_at = now()
  where company_id = p_company_id
    and product_id = p_loser_id;

  update public.catalog_products draft
  set deleted_at = now(),
      is_active = false,
      updated_at = now()
  where draft.company_id = p_company_id
    and draft.product_type = 'restaurant_menu'
    and draft.deleted_at is null
    and draft.id <> p_keeper_id
    and draft.metadata->>'restaurant_menu_cloned_from' = p_loser_id::text;

  update public.restaurant_item_profiles
  set is_published = false,
      updated_at = now()
  where company_id = p_company_id
    and product_id = p_loser_id;

  update public.catalog_products
  set deleted_at = now(),
      is_active = false,
      updated_at = now()
  where id = p_loser_id
    and company_id = p_company_id
    and product_type = 'restaurant_menu'
    and deleted_at is null;
end;
$$;

revoke all on function internal.restaurant_menu_retire_duplicate_product(uuid, uuid, uuid)
  from public, anon, authenticated;

create or replace function internal.restaurant_menu_dedupe_existing()
returns void
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company record;
  v_version record;
  v_group record;
  v_keeper uuid;
  v_loser uuid;
  v_category record;
  v_category_keeper uuid;
begin
  for v_company in
    select distinct company_id
    from public.restaurant_item_profiles
  loop
    for v_version in
      select id
      from public.restaurant_menu_versions
      where company_id = v_company.company_id
        and status in ('draft', 'review', 'published')
    loop
      for v_group in
        select internal.restaurant_menu_normalized_name(p.name) as name_key
        from public.restaurant_item_profiles ip
        join public.catalog_products p on p.id = ip.product_id
        where ip.company_id = v_company.company_id
          and ip.menu_version_id = v_version.id
          and p.company_id = v_company.company_id
          and p.product_type = 'restaurant_menu'
          and p.deleted_at is null
        group by internal.restaurant_menu_normalized_name(p.name)
        having count(*) > 1
      loop
        select p.id
          into v_keeper
        from public.restaurant_item_profiles ip
        join public.catalog_products p on p.id = ip.product_id
        where ip.company_id = v_company.company_id
          and ip.menu_version_id = v_version.id
          and p.company_id = v_company.company_id
          and p.product_type = 'restaurant_menu'
          and p.deleted_at is null
          and internal.restaurant_menu_normalized_name(p.name) = v_group.name_key
        order by coalesce(array_length(p.image_urls, 1), 0) desc, p.created_at asc, p.id asc
        limit 1;

        for v_loser in
          select p.id
          from public.restaurant_item_profiles ip
          join public.catalog_products p on p.id = ip.product_id
          where ip.company_id = v_company.company_id
            and ip.menu_version_id = v_version.id
            and p.company_id = v_company.company_id
            and p.product_type = 'restaurant_menu'
            and p.deleted_at is null
            and p.id <> v_keeper
            and internal.restaurant_menu_normalized_name(p.name) = v_group.name_key
        loop
          perform internal.restaurant_menu_retire_duplicate_product(
            v_company.company_id, v_keeper, v_loser
          );
        end loop;
      end loop;
    end loop;

    for v_category in
      select internal.restaurant_menu_normalized_name(c.name) as name_key
      from public.product_categories c
      where c.company_id = v_company.company_id
        and c.deleted_at is null
        and coalesce(c.metadata->>'restaurant_menu', 'false') = 'true'
      group by internal.restaurant_menu_normalized_name(c.name)
      having count(*) > 1
    loop
      select c.id
        into v_category_keeper
      from public.product_categories c
      where c.company_id = v_company.company_id
        and c.deleted_at is null
        and coalesce(c.metadata->>'restaurant_menu', 'false') = 'true'
        and internal.restaurant_menu_normalized_name(c.name) = v_category.name_key
      order by (
        select count(*)
        from public.catalog_products p
        where p.company_id = v_company.company_id
          and p.category_id = c.id
          and p.deleted_at is null
      ) desc, c.created_at asc, c.id asc
      limit 1;

      for v_loser in
        select c.id
        from public.product_categories c
        where c.company_id = v_company.company_id
          and c.deleted_at is null
          and coalesce(c.metadata->>'restaurant_menu', 'false') = 'true'
          and c.id <> v_category_keeper
          and internal.restaurant_menu_normalized_name(c.name) = v_category.name_key
      loop
        perform internal.restaurant_menu_copy_missing_translations(
          v_company.company_id, 'product_category', v_loser, v_category_keeper
        );

        update public.catalog_products
        set category_id = v_category_keeper,
            updated_at = now()
        where company_id = v_company.company_id
          and category_id = v_loser;

        update public.product_categories
        set deleted_at = now(),
            is_active = false,
            updated_at = now()
        where id = v_loser
          and company_id = v_company.company_id
          and deleted_at is null;
      end loop;
    end loop;
  end loop;
end;
$$;

revoke all on function internal.restaurant_menu_dedupe_existing() from public, anon, authenticated;

select internal.restaurant_menu_dedupe_existing();

create unique index if not exists product_categories_restaurant_menu_name_uidx
  on public.product_categories (company_id, (lower(btrim(name))))
  where deleted_at is null
    and coalesce(metadata->>'restaurant_menu', 'false') = 'true';

create or replace function public.restaurant_menu_category_save(
  p_id uuid,
  p_name text,
  p_description text,
  p_sort_order integer,
  p_is_active boolean
)
returns public.product_categories
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
  v_name text := nullif(btrim(coalesce(p_name, '')), '');
  v_slug text;
  v_row public.product_categories;
begin
  if v_company_id is null then raise exception 'company_required'; end if;
  if not internal.company_has_permission(v_company_id, 'restaurant.menu.edit') then
    raise exception 'restaurant_menu_forbidden';
  end if;
  if not internal.restaurant_module_enabled(v_company_id) then
    raise exception 'module_disabled';
  end if;
  if v_name is null then raise exception 'invalid_name'; end if;

  if exists (
    select 1
    from public.product_categories c
    where c.company_id = v_company_id
      and c.deleted_at is null
      and coalesce(c.metadata->>'restaurant_menu', 'false') = 'true'
      and internal.restaurant_menu_normalized_name(c.name) = internal.restaurant_menu_normalized_name(v_name)
      and (p_id is null or c.id <> p_id)
  ) then
    raise exception 'duplicate_category';
  end if;

  v_slug := lower(regexp_replace(v_name, '[^a-zA-Z0-9]+', '-', 'g'));
  v_slug := trim(both '-' from v_slug);
  if v_slug = '' then
    v_slug := 'menu-category';
  end if;
  v_slug := left(v_slug, 48) || '-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 8);

  if p_id is null then
    insert into public.product_categories (
      company_id, name, slug, description, sort_order, is_active, metadata, created_by, updated_by
    ) values (
      v_company_id, v_name, v_slug, coalesce(p_description, ''), coalesce(p_sort_order, 0),
      coalesce(p_is_active, true), jsonb_build_object('restaurant_menu', true), auth.uid(), auth.uid()
    )
    returning * into v_row;
    perform internal.restaurant_audit(v_company_id, 'CREATE', 'product_categories', v_row.id::text,
      jsonb_build_object('restaurant_menu', true));
  else
    update public.product_categories
    set name = v_name,
        description = coalesce(p_description, description),
        sort_order = coalesce(p_sort_order, sort_order),
        is_active = coalesce(p_is_active, is_active),
        metadata = coalesce(metadata, '{}'::jsonb) || jsonb_build_object('restaurant_menu', true),
        updated_by = auth.uid(),
        updated_at = now()
    where id = p_id
      and company_id = v_company_id
      and deleted_at is null
      and coalesce(metadata->>'restaurant_menu', 'false') = 'true'
    returning * into v_row;
    if v_row.id is null then raise exception 'category_forbidden'; end if;
    perform internal.restaurant_audit(v_company_id, 'UPDATE', 'product_categories', v_row.id::text,
      jsonb_build_object('restaurant_menu', true));
  end if;
  return v_row;
end;
$$;

revoke all on function public.restaurant_menu_category_save(uuid, text, text, integer, boolean) from public, anon;
grant execute on function public.restaurant_menu_category_save(uuid, text, text, integer, boolean) to authenticated, service_role;

create or replace function public.restaurant_menu_item_save(
  p_product_id uuid,
  p_menu_version_id uuid,
  p_category_id uuid,
  p_name text,
  p_description text,
  p_base_price numeric,
  p_currency text,
  p_image_urls text[],
  p_is_active boolean,
  p_sort_order integer,
  p_source_language text,
  p_is_published boolean
)
returns jsonb
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
  v_name text := nullif(btrim(coalesce(p_name, '')), '');
  v_language text := coalesce(nullif(btrim(coalesce(p_source_language, '')), ''), 'en');
  v_currency text;
  v_version public.restaurant_menu_versions;
  v_product public.catalog_products;
  v_profile public.restaurant_item_profiles;
  v_sku text;
begin
  if v_company_id is null then raise exception 'company_required'; end if;
  if not internal.company_has_permission(v_company_id, 'restaurant.menu.edit') then
    raise exception 'restaurant_menu_forbidden';
  end if;
  if not internal.restaurant_module_enabled(v_company_id) then
    raise exception 'module_disabled';
  end if;
  if v_name is null then raise exception 'invalid_name'; end if;
  if v_language not in ('ar', 'en', 'de') then raise exception 'unsupported_language'; end if;
  if p_base_price is null or p_base_price < 0 then raise exception 'invalid_price'; end if;

  select * into v_version
  from public.restaurant_menu_versions
  where id = p_menu_version_id
    and company_id = v_company_id;
  if v_version.id is null then raise exception 'version_forbidden'; end if;
  if v_version.status not in ('draft', 'review') then raise exception 'version_not_editable'; end if;

  if p_category_id is not null then
    if not exists (
      select 1 from public.product_categories c
      where c.id = p_category_id
        and c.company_id = v_company_id
        and c.deleted_at is null
        and coalesce(c.metadata->>'restaurant_menu', 'false') = 'true'
    ) then
      raise exception 'category_forbidden';
    end if;
  end if;

  if exists (
    select 1
    from public.restaurant_item_profiles ip
    join public.catalog_products p on p.id = ip.product_id
    where ip.company_id = v_company_id
      and ip.menu_version_id = p_menu_version_id
      and p.company_id = v_company_id
      and p.product_type = 'restaurant_menu'
      and p.deleted_at is null
      and internal.restaurant_menu_normalized_name(p.name) = internal.restaurant_menu_normalized_name(v_name)
      and (p_product_id is null or p.id <> p_product_id)
  ) then
    raise exception 'duplicate_item';
  end if;

  v_currency := coalesce(
    internal.restaurant_company_branch_currency(v_company_id),
    nullif(upper(btrim(coalesce(p_currency, ''))), ''),
    (
      select nullif(upper(btrim(coalesce(s.default_currency, ''))), '')
      from public.restaurant_settings s
      where s.company_id = v_company_id
    ),
    'USD'
  );
  if v_currency !~ '^[A-Z]{3}$' then raise exception 'invalid_currency'; end if;

  if p_product_id is null then
    v_sku := 'RM-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 12);
    insert into public.catalog_products (
      company_id, category_id, product_type, name, sku, description, base_price, currency,
      image_urls, metadata, is_active, created_by, updated_by
    ) values (
      v_company_id, p_category_id, 'restaurant_menu', v_name, v_sku, coalesce(p_description, ''),
      p_base_price, v_currency, coalesce(p_image_urls, '{}'::text[]),
      '{}'::jsonb, coalesce(p_is_active, true),
      auth.uid(), auth.uid()
    )
    returning * into v_product;

    insert into public.restaurant_item_profiles (
      product_id, company_id, menu_version_id, sort_order, is_published, source_language
    ) values (
      v_product.id, v_company_id, p_menu_version_id, coalesce(p_sort_order, 0),
      coalesce(p_is_published, false), v_language
    )
    returning * into v_profile;

    perform internal.restaurant_audit(v_company_id, 'CREATE', 'catalog_products', v_product.id::text,
      jsonb_build_object('restaurant_menu', true, 'menu_version_id', p_menu_version_id));
  else
    select * into v_profile
    from public.restaurant_item_profiles
    where product_id = p_product_id and company_id = v_company_id;
    if v_profile.product_id is null then raise exception 'item_forbidden'; end if;
    if v_profile.menu_version_id <> p_menu_version_id then raise exception 'version_not_editable'; end if;
    perform internal.restaurant_menu_assert_editable_product(p_product_id);

    update public.catalog_products
    set category_id = p_category_id,
        name = v_name,
        description = coalesce(p_description, description),
        base_price = p_base_price,
        currency = v_currency,
        image_urls = coalesce(p_image_urls, image_urls),
        metadata = case
          when p_image_urls is null then metadata
          when coalesce(array_length(p_image_urls, 1), 0) = 0
            then coalesce(metadata, '{}'::jsonb) || jsonb_build_object('restaurant_menu_image', 'cleared')
          else coalesce(metadata, '{}'::jsonb) - 'restaurant_menu_image'
        end,
        is_active = coalesce(p_is_active, is_active),
        updated_by = auth.uid(),
        updated_at = now()
    where id = p_product_id
      and company_id = v_company_id
      and product_type = 'restaurant_menu'
      and deleted_at is null
    returning * into v_product;
    if v_product.id is null then raise exception 'item_forbidden'; end if;

    update public.restaurant_item_profiles
    set sort_order = coalesce(p_sort_order, sort_order),
        is_published = coalesce(p_is_published, is_published),
        source_language = v_language,
        updated_at = now()
    where product_id = p_product_id
      and company_id = v_company_id
    returning * into v_profile;

    perform internal.restaurant_audit(v_company_id, 'UPDATE', 'catalog_products', v_product.id::text,
      jsonb_build_object('restaurant_menu', true, 'menu_version_id', p_menu_version_id));
  end if;

  return jsonb_build_object('product', to_jsonb(v_product), 'profile', to_jsonb(v_profile));
end;
$$;

revoke all on function public.restaurant_menu_item_save(uuid, uuid, uuid, text, text, numeric, text, text[], boolean, integer, text, boolean) from public, anon;
grant execute on function public.restaurant_menu_item_save(uuid, uuid, uuid, text, text, numeric, text, text[], boolean, integer, text, boolean) to authenticated, service_role;
