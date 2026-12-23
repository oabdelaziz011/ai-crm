-- Size photos stay on the variant so a published menu clone keeps them.

alter table public.restaurant_variants
  add column if not exists image_url text;

drop function if exists public.restaurant_variant_save(uuid, uuid, text, numeric, boolean, integer);

create or replace function public.restaurant_variant_save(
  p_id uuid,
  p_group_id uuid,
  p_name text,
  p_price_delta numeric,
  p_is_available boolean,
  p_sort_order integer,
  p_image_url text default null
)
returns public.restaurant_variants
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
  v_name text := nullif(btrim(coalesce(p_name, '')), '');
  v_image text := nullif(btrim(coalesce(p_image_url, '')), '');
  v_group public.restaurant_variant_groups;
  v_row public.restaurant_variants;
begin
  if v_company_id is null then raise exception 'company_required'; end if;
  if not internal.company_has_permission(v_company_id, 'restaurant.menu.edit')
     and not internal.super_admin_cross_company() then
    raise exception 'restaurant_menu_forbidden';
  end if;
  if v_name is null then raise exception 'invalid_name'; end if;
  select * into v_group from public.restaurant_variant_groups
  where id = p_group_id and company_id = v_company_id;
  if v_group.id is null then raise exception 'variant_group_forbidden'; end if;
  perform internal.restaurant_menu_assert_editable_product(v_group.product_id);

  if p_id is null then
    insert into public.restaurant_variants (
      company_id, group_id, name, price_delta, is_available, sort_order, image_url
    ) values (
      v_company_id, p_group_id, v_name, coalesce(p_price_delta, 0),
      coalesce(p_is_available, true), coalesce(p_sort_order, 0), v_image
    ) returning * into v_row;
  else
    update public.restaurant_variants
    set name = v_name,
        price_delta = coalesce(p_price_delta, price_delta),
        is_available = coalesce(p_is_available, is_available),
        sort_order = coalesce(p_sort_order, sort_order),
        image_url = case when p_image_url is null then image_url else v_image end,
        updated_at = now()
    where id = p_id and company_id = v_company_id and group_id = p_group_id
    returning * into v_row;
    if v_row.id is null then raise exception 'variant_forbidden'; end if;
  end if;
  return v_row;
end;
$$;

revoke all on function public.restaurant_variant_save(uuid, uuid, text, numeric, boolean, integer, text) from public, anon;
grant execute on function public.restaurant_variant_save(uuid, uuid, text, numeric, boolean, integer, text) to authenticated, service_role;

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
          company_id, group_id, name, price_delta, is_available, sort_order, image_url
        ) values (
          p_company_id, v_new_group_id, v_opt.name, v_opt.price_delta, v_opt.is_available, v_opt.sort_order, v_opt.image_url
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
