-- Restaurant menu editors can change menu items without catalog product permissions.
-- Catalog products that are not restaurant menu items keep the existing permission checks.

create or replace function public.catalog_products_enforce_sensitive_update()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_archive boolean;
  v_content_changed boolean;
  v_price_changed boolean;
begin
  if auth.role() is distinct from 'authenticated' then
    return new;
  end if;

  if old.product_type = 'restaurant_menu'
     and new.product_type = 'restaurant_menu'
     and new.company_id is not distinct from old.company_id
     and public.company_has_permission(old.company_id, 'restaurant.menu.edit') then
    return new;
  end if;

  v_archive := new.deleted_at is distinct from old.deleted_at and new.deleted_at is not null;
  v_price_changed :=
    new.base_price is distinct from old.base_price
    or new.cost is distinct from old.cost
    or new.margin_percent is distinct from old.margin_percent
    or new.subscription_price is distinct from old.subscription_price
    or new.currency is distinct from old.currency
    or new.subscription_interval is distinct from old.subscription_interval
    or new.price_tax_mode is distinct from old.price_tax_mode
    or new.tax_percent is distinct from old.tax_percent;
  v_content_changed :=
    new.company_id is distinct from old.company_id
    or new.category_id is distinct from old.category_id
    or new.product_type is distinct from old.product_type
    or new.name is distinct from old.name
    or new.sku is distinct from old.sku
    or new.brand is distinct from old.brand
    or new.description is distinct from old.description
    or new.tax_class is distinct from old.tax_class
    or new.track_inventory is distinct from old.track_inventory
    or new.stock_quantity is distinct from old.stock_quantity
    or new.unit is distinct from old.unit
    or new.tags is distinct from old.tags
    or new.image_urls is distinct from old.image_urls
    or new.document_urls is distinct from old.document_urls
    or new.metadata is distinct from old.metadata
    or new.created_by is distinct from old.created_by
    or new.created_at is distinct from old.created_at
    or (new.is_active is distinct from old.is_active and not v_archive);

  if v_archive and not public.company_has_permission(old.company_id, 'products.delete') then
    raise exception 'product_permission_denied: products.delete' using errcode = '42501';
  end if;
  if v_content_changed and not public.company_has_permission(old.company_id, 'products.edit') then
    raise exception 'product_permission_denied: products.edit' using errcode = '42501';
  end if;
  if v_price_changed and not public.company_has_permission(old.company_id, 'products.pricing') then
    raise exception 'product_permission_denied: products.pricing' using errcode = '42501';
  end if;
  return new;
end;
$$;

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
  if not internal.company_has_permission(v_company_id, 'restaurant.menu.edit')
     and not internal.super_admin_cross_company() then
    raise exception 'restaurant_menu_forbidden';
  end if;
  if not internal.restaurant_module_enabled(v_company_id)
     and not internal.super_admin_cross_company() then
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

  select coalesce(nullif(upper(btrim(coalesce(p_currency, ''))), ''), s.default_currency, 'USD')
    into v_currency
  from public.restaurant_settings s
  where s.company_id = v_company_id;
  v_currency := coalesce(v_currency, 'USD');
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

create or replace function internal.restaurant_menu_clone_version(
  p_company_id uuid,
  p_source_version_id uuid,
  p_target_version_id uuid
)
returns void
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_src record;
  v_new_product_id uuid;
  v_group record;
  v_new_group_id uuid;
  v_opt record;
  v_new_opt_id uuid;
  v_mod_group record;
  v_new_mod_group_id uuid;
  v_mod record;
  v_new_mod_id uuid;
begin
  for v_src in
    select p.*, c.name, c.description, c.base_price, c.currency, c.image_urls, c.category_id, c.is_active, c.metadata
    from public.restaurant_item_profiles p
    join public.catalog_products c on c.id = p.product_id
    where p.company_id = p_company_id
      and p.menu_version_id = p_source_version_id
      and c.deleted_at is null
  loop
    insert into public.catalog_products (
      company_id, category_id, product_type, name, sku, description, base_price, currency,
      image_urls, metadata, is_active, created_by, updated_by
    ) values (
      p_company_id, v_src.category_id, 'restaurant_menu', v_src.name,
      'RM-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 12),
      coalesce(v_src.description, ''), v_src.base_price, v_src.currency,
      coalesce(v_src.image_urls, '{}'::text[]), coalesce(v_src.metadata, '{}'::jsonb),
      v_src.is_active, auth.uid(), auth.uid()
    )
    returning id into v_new_product_id;

    insert into public.restaurant_item_profiles (
      product_id, company_id, menu_version_id, sort_order, is_published, source_language
    ) values (
      v_new_product_id, p_company_id, p_target_version_id, v_src.sort_order, v_src.is_published, v_src.source_language
    );

    insert into public.restaurant_content_translations (
      company_id, entity_type, entity_id, field_name, language, value, updated_by
    )
    select t.company_id, t.entity_type, v_new_product_id, t.field_name, t.language, t.value, auth.uid()
    from public.restaurant_content_translations t
    where t.company_id = p_company_id
      and t.entity_type = 'catalog_product'
      and t.entity_id = v_src.product_id;

    for v_group in
      select * from public.restaurant_variant_groups
      where company_id = p_company_id and product_id = v_src.product_id
      order by sort_order
    loop
      insert into public.restaurant_variant_groups (
        company_id, product_id, name, required, min_select, max_select, sort_order
      ) values (
        p_company_id, v_new_product_id, v_group.name, v_group.required, v_group.min_select, v_group.max_select, v_group.sort_order
      ) returning id into v_new_group_id;

      insert into public.restaurant_content_translations (
        company_id, entity_type, entity_id, field_name, language, value, updated_by
      )
      select t.company_id, t.entity_type, v_new_group_id, t.field_name, t.language, t.value, auth.uid()
      from public.restaurant_content_translations t
      where t.company_id = p_company_id
        and t.entity_type = 'restaurant_variant_group'
        and t.entity_id = v_group.id;

      for v_opt in
        select * from public.restaurant_variants
        where company_id = p_company_id and group_id = v_group.id
        order by sort_order
      loop
        insert into public.restaurant_variants (
          company_id, group_id, name, price_delta, is_available, sort_order
        ) values (
          p_company_id, v_new_group_id, v_opt.name, v_opt.price_delta, v_opt.is_available, v_opt.sort_order
        ) returning id into v_new_opt_id;

        insert into public.restaurant_content_translations (
          company_id, entity_type, entity_id, field_name, language, value, updated_by
        )
        select t.company_id, t.entity_type, v_new_opt_id, t.field_name, t.language, t.value, auth.uid()
        from public.restaurant_content_translations t
        where t.company_id = p_company_id
          and t.entity_type = 'restaurant_variant'
          and t.entity_id = v_opt.id;
      end loop;
    end loop;

    for v_mod_group in
      select * from public.restaurant_modifier_groups
      where company_id = p_company_id and product_id = v_src.product_id
      order by sort_order
    loop
      insert into public.restaurant_modifier_groups (
        company_id, product_id, name, min_select, max_select, sort_order
      ) values (
        p_company_id, v_new_product_id, v_mod_group.name, v_mod_group.min_select, v_mod_group.max_select, v_mod_group.sort_order
      ) returning id into v_new_mod_group_id;

      insert into public.restaurant_content_translations (
        company_id, entity_type, entity_id, field_name, language, value, updated_by
      )
      select t.company_id, t.entity_type, v_new_mod_group_id, t.field_name, t.language, t.value, auth.uid()
      from public.restaurant_content_translations t
      where t.company_id = p_company_id
        and t.entity_type = 'restaurant_modifier_group'
        and t.entity_id = v_mod_group.id;

      for v_mod in
        select * from public.restaurant_modifiers
        where company_id = p_company_id and group_id = v_mod_group.id
        order by sort_order
      loop
        insert into public.restaurant_modifiers (
          company_id, group_id, name, price, is_available, sort_order
        ) values (
          p_company_id, v_new_mod_group_id, v_mod.name, v_mod.price, v_mod.is_available, v_mod.sort_order
        ) returning id into v_new_mod_id;

        insert into public.restaurant_content_translations (
          company_id, entity_type, entity_id, field_name, language, value, updated_by
        )
        select t.company_id, t.entity_type, v_new_mod_id, t.field_name, t.language, t.value, auth.uid()
        from public.restaurant_content_translations t
        where t.company_id = p_company_id
          and t.entity_type = 'restaurant_modifier'
          and t.entity_id = v_mod.id;
      end loop;
    end loop;

    insert into public.restaurant_branch_item_overrides (
      branch_id, product_id, company_id, price_override, is_available, is_listed
    )
    select o.branch_id, v_new_product_id, o.company_id, o.price_override, o.is_available, o.is_listed
    from public.restaurant_branch_item_overrides o
    where o.company_id = p_company_id and o.product_id = v_src.product_id;
  end loop;
end;
$$;

revoke all on function public.restaurant_menu_item_save(uuid, uuid, uuid, text, text, numeric, text, text[], boolean, integer, text, boolean) from public, anon;
grant execute on function public.restaurant_menu_item_save(uuid, uuid, uuid, text, text, numeric, text, text[], boolean, integer, text, boolean) to authenticated, service_role;
