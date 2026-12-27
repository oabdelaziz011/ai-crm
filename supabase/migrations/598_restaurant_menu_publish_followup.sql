-- =============================================================================
-- 598 — Keep menu photos, live POS types, unpublished deletes, and fast publish
-- =============================================================================
-- Publishing used to freeze draft-only image writes, so item photos stopped.
-- Size and type edits stayed on the draft until a slow publish finished.
-- Unpublished items disappeared from the items list and could not be deleted.
-- Publish also filled missing names one request at a time.

create or replace function internal.restaurant_menu_live_product_id(p_product_id uuid)
returns uuid
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid;
  v_status text;
  v_cloned uuid;
  v_live uuid;
  v_name text;
  v_category uuid;
  v_sort integer;
begin
  select p.company_id, v.status, c.name, c.category_id, p.sort_order,
         nullif(c.metadata->>'restaurant_menu_cloned_from', '')::uuid
    into v_company_id, v_status, v_name, v_category, v_sort, v_cloned
  from public.restaurant_item_profiles p
  join public.restaurant_menu_versions v on v.id = p.menu_version_id
  join public.catalog_products c on c.id = p.product_id
  where p.product_id = p_product_id
    and c.deleted_at is null;

  if v_company_id is null then
    return null;
  end if;
  if v_status = 'published' then
    return p_product_id;
  end if;
  if v_status not in ('draft', 'review') then
    return null;
  end if;

  if v_cloned is not null then
    select c.id into v_live
    from public.catalog_products c
    join public.restaurant_item_profiles p on p.product_id = c.id
    join public.restaurant_menu_versions v on v.id = p.menu_version_id
    where c.id = v_cloned
      and c.company_id = v_company_id
      and c.deleted_at is null
      and v.status = 'published';
    if v_live is not null then
      return v_live;
    end if;
  end if;

  select c.id into v_live
  from public.restaurant_item_profiles p
  join public.restaurant_menu_versions v
    on v.id = p.menu_version_id
   and v.company_id = p.company_id
   and v.status = 'published'
  join public.catalog_products c on c.id = p.product_id
  where p.company_id = v_company_id
    and c.deleted_at is null
    and c.name = v_name
    and c.category_id is not distinct from v_category
    and p.sort_order = v_sort
  order by p.is_published desc, c.created_at
  limit 1;
  if v_live is not null then
    return v_live;
  end if;

  select c.id into v_live
  from public.restaurant_item_profiles p
  join public.restaurant_menu_versions v
    on v.id = p.menu_version_id
   and v.company_id = p.company_id
   and v.status = 'published'
  join public.catalog_products c on c.id = p.product_id
  where p.company_id = v_company_id
    and c.deleted_at is null
    and c.name = v_name
    and p.sort_order = v_sort
  order by p.is_published desc, c.created_at
  limit 1;
  if v_live is not null then
    return v_live;
  end if;

  if (
    select count(*)
    from public.restaurant_item_profiles p
    join public.restaurant_menu_versions v
      on v.id = p.menu_version_id
     and v.company_id = p.company_id
     and v.status = 'published'
    join public.catalog_products c on c.id = p.product_id
    where p.company_id = v_company_id
      and c.deleted_at is null
      and c.name = v_name
  ) = 1 then
    select c.id into v_live
    from public.restaurant_item_profiles p
    join public.restaurant_menu_versions v
      on v.id = p.menu_version_id
     and v.company_id = p.company_id
     and v.status = 'published'
    join public.catalog_products c on c.id = p.product_id
    where p.company_id = v_company_id
      and c.deleted_at is null
      and c.name = v_name
    limit 1;
  end if;
  return v_live;
end;
$$;

create or replace function internal.restaurant_menu_sync_live_options(p_product_id uuid)
returns void
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid;
  v_status text;
  v_published boolean;
  v_live uuid;
  v_group record;
  v_live_group uuid;
  v_opt record;
  v_live_opt uuid;
begin
  if current_setting('internal.restaurant_menu_live_sync', true) = '1' then
    return;
  end if;

  select p.company_id, v.status, p.is_published
    into v_company_id, v_status, v_published
  from public.restaurant_item_profiles p
  join public.restaurant_menu_versions v on v.id = p.menu_version_id
  where p.product_id = p_product_id;

  if v_company_id is null or v_status not in ('draft', 'review') or v_published is not true then
    return;
  end if;

  v_live := internal.restaurant_menu_live_product_id(p_product_id);
  if v_live is null or v_live = p_product_id then
    return;
  end if;

  perform set_config('internal.restaurant_menu_live_sync', '1', true);

  for v_group in
    select * from public.restaurant_variant_groups
    where company_id = v_company_id and product_id = p_product_id
    order by sort_order, name
  loop
    select id into v_live_group
    from public.restaurant_variant_groups
    where company_id = v_company_id
      and product_id = v_live
      and name = v_group.name
    order by sort_order
    limit 1;

    if v_live_group is null then
      insert into public.restaurant_variant_groups (
        company_id, product_id, name, required, min_select, max_select, sort_order
      ) values (
        v_company_id, v_live, v_group.name, v_group.required, v_group.min_select, v_group.max_select, v_group.sort_order
      ) returning id into v_live_group;
    else
      update public.restaurant_variant_groups
      set required = v_group.required,
          min_select = v_group.min_select,
          max_select = v_group.max_select,
          sort_order = v_group.sort_order,
          updated_at = now()
      where id = v_live_group;
    end if;

    for v_opt in
      select * from public.restaurant_variants
      where company_id = v_company_id and group_id = v_group.id
      order by sort_order, name
    loop
      select id into v_live_opt
      from public.restaurant_variants
      where company_id = v_company_id
        and group_id = v_live_group
        and name = v_opt.name
      order by sort_order
      limit 1;

      if v_live_opt is null then
        insert into public.restaurant_variants (
          company_id, group_id, name, price_delta, is_available, sort_order, image_url
        ) values (
          v_company_id, v_live_group, v_opt.name, v_opt.price_delta, v_opt.is_available, v_opt.sort_order, v_opt.image_url
        );
      else
        update public.restaurant_variants
        set price_delta = v_opt.price_delta,
            is_available = v_opt.is_available,
            sort_order = v_opt.sort_order,
            image_url = v_opt.image_url,
            updated_at = now()
        where id = v_live_opt;
      end if;
    end loop;

    delete from public.restaurant_variants live
    where live.company_id = v_company_id
      and live.group_id = v_live_group
      and not exists (
        select 1 from public.restaurant_variants draft
        where draft.group_id = v_group.id
          and draft.name = live.name
      )
      and not exists (
        select 1 from public.restaurant_cart_items ci
        where ci.variant_id = live.id
      );
  end loop;

  delete from public.restaurant_variant_groups live
  where live.company_id = v_company_id
    and live.product_id = v_live
    and not exists (
      select 1 from public.restaurant_variant_groups draft
      where draft.product_id = p_product_id
        and draft.name = live.name
    )
    and not exists (
      select 1
      from public.restaurant_variants variant
      join public.restaurant_cart_items ci on ci.variant_id = variant.id
      where variant.group_id = live.id
    );

  for v_group in
    select * from public.restaurant_modifier_groups
    where company_id = v_company_id and product_id = p_product_id
    order by sort_order, name
  loop
    select id into v_live_group
    from public.restaurant_modifier_groups
    where company_id = v_company_id
      and product_id = v_live
      and name = v_group.name
    order by sort_order
    limit 1;

    if v_live_group is null then
      insert into public.restaurant_modifier_groups (
        company_id, product_id, name, min_select, max_select, sort_order
      ) values (
        v_company_id, v_live, v_group.name, v_group.min_select, v_group.max_select, v_group.sort_order
      ) returning id into v_live_group;
    else
      update public.restaurant_modifier_groups
      set min_select = v_group.min_select,
          max_select = v_group.max_select,
          sort_order = v_group.sort_order,
          updated_at = now()
      where id = v_live_group;
    end if;

    for v_opt in
      select * from public.restaurant_modifiers
      where company_id = v_company_id and group_id = v_group.id
      order by sort_order, name
    loop
      select id into v_live_opt
      from public.restaurant_modifiers
      where company_id = v_company_id
        and group_id = v_live_group
        and name = v_opt.name
      order by sort_order
      limit 1;

      if v_live_opt is null then
        insert into public.restaurant_modifiers (
          company_id, group_id, name, price, is_available, sort_order
        ) values (
          v_company_id, v_live_group, v_opt.name, v_opt.price, v_opt.is_available, v_opt.sort_order
        );
      else
        update public.restaurant_modifiers
        set price = v_opt.price,
            is_available = v_opt.is_available,
            sort_order = v_opt.sort_order,
            updated_at = now()
        where id = v_live_opt;
      end if;
    end loop;

    delete from public.restaurant_modifiers live
    where live.company_id = v_company_id
      and live.group_id = v_live_group
      and not exists (
        select 1 from public.restaurant_modifiers draft
        where draft.group_id = v_group.id
          and draft.name = live.name
      )
      and not exists (
        select 1 from public.restaurant_cart_item_modifiers cm
        where cm.modifier_id = live.id
      );
  end loop;

  delete from public.restaurant_modifier_groups live
  where live.company_id = v_company_id
    and live.product_id = v_live
    and not exists (
      select 1 from public.restaurant_modifier_groups draft
      where draft.product_id = p_product_id
        and draft.name = live.name
    )
    and not exists (
      select 1
      from public.restaurant_modifiers modifier
      join public.restaurant_cart_item_modifiers cm on cm.modifier_id = modifier.id
      where modifier.group_id = live.id
    );

  perform set_config('internal.restaurant_menu_live_sync', '0', true);
end;
$$;

create or replace function internal.restaurant_menu_sync_live_options_trigger()
returns trigger
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_product_id uuid;
  v_group_id uuid;
begin
  if tg_table_name = 'restaurant_variant_groups' or tg_table_name = 'restaurant_modifier_groups' then
    v_product_id := coalesce(new.product_id, old.product_id);
  else
    v_group_id := coalesce(new.group_id, old.group_id);
    if tg_table_name = 'restaurant_variants' then
      select product_id into v_product_id
      from public.restaurant_variant_groups
      where id = v_group_id;
    else
      select product_id into v_product_id
      from public.restaurant_modifier_groups
      where id = v_group_id;
    end if;
  end if;

  if v_product_id is not null then
    perform internal.restaurant_menu_sync_live_options(v_product_id);
  end if;
  return coalesce(new, old);
end;
$$;

drop trigger if exists restaurant_variant_groups_live_sync on public.restaurant_variant_groups;
create trigger restaurant_variant_groups_live_sync
after insert or update or delete on public.restaurant_variant_groups
for each row execute function internal.restaurant_menu_sync_live_options_trigger();

drop trigger if exists restaurant_variants_live_sync on public.restaurant_variants;
create trigger restaurant_variants_live_sync
after insert or update or delete on public.restaurant_variants
for each row execute function internal.restaurant_menu_sync_live_options_trigger();

drop trigger if exists restaurant_modifier_groups_live_sync on public.restaurant_modifier_groups;
create trigger restaurant_modifier_groups_live_sync
after insert or update or delete on public.restaurant_modifier_groups
for each row execute function internal.restaurant_menu_sync_live_options_trigger();

drop trigger if exists restaurant_modifiers_live_sync on public.restaurant_modifiers;
create trigger restaurant_modifiers_live_sync
after insert or update or delete on public.restaurant_modifiers
for each row execute function internal.restaurant_menu_sync_live_options_trigger();

create or replace function internal.restaurant_menu_sync_live_images_trigger()
returns trigger
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_live uuid;
begin
  if current_setting('internal.restaurant_menu_live_sync', true) = '1' then
    return new;
  end if;
  if new.product_type is distinct from 'restaurant_menu' or new.deleted_at is not null then
    return new;
  end if;
  if new.image_urls is not distinct from old.image_urls
     and coalesce(new.metadata->>'restaurant_menu_image', '') is not distinct from coalesce(old.metadata->>'restaurant_menu_image', '') then
    return new;
  end if;

  v_live := internal.restaurant_menu_live_product_id(new.id);
  if v_live is null or v_live = new.id then
    return new;
  end if;

  perform set_config('internal.restaurant_menu_live_sync', '1', true);
  update public.catalog_products
  set image_urls = new.image_urls,
      metadata = case
        when coalesce(new.metadata->>'restaurant_menu_image', '') = 'cleared'
          then coalesce(metadata, '{}'::jsonb) || jsonb_build_object('restaurant_menu_image', 'cleared')
        else coalesce(metadata, '{}'::jsonb) - 'restaurant_menu_image'
      end,
      updated_at = now()
  where id = v_live
    and company_id = new.company_id
    and product_type = 'restaurant_menu'
    and deleted_at is null;
  perform set_config('internal.restaurant_menu_live_sync', '0', true);
  return new;
end;
$$;

drop trigger if exists restaurant_menu_live_images on public.catalog_products;
create trigger restaurant_menu_live_images
after update of image_urls, metadata on public.catalog_products
for each row execute function internal.restaurant_menu_sync_live_images_trigger();

create or replace function public.restaurant_menu_item_image_save(
  p_product_id uuid,
  p_image_urls text[]
)
returns jsonb
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
  v_product public.catalog_products;
  v_live uuid;
  v_urls text[] := coalesce(p_image_urls, '{}'::text[]);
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

  update public.catalog_products
  set image_urls = v_urls,
      metadata = case
        when coalesce(array_length(v_urls, 1), 0) = 0
          then coalesce(metadata, '{}'::jsonb) || jsonb_build_object('restaurant_menu_image', 'cleared')
        else coalesce(metadata, '{}'::jsonb) - 'restaurant_menu_image'
      end,
      updated_by = auth.uid(),
      updated_at = now()
  where id = p_product_id
    and company_id = v_company_id
    and product_type = 'restaurant_menu'
    and deleted_at is null
  returning * into v_product;
  if v_product.id is null then raise exception 'item_forbidden'; end if;

  v_live := internal.restaurant_menu_live_product_id(p_product_id);
  if v_live is not null and v_live <> p_product_id then
    update public.catalog_products
    set image_urls = v_urls,
        metadata = case
          when coalesce(array_length(v_urls, 1), 0) = 0
            then coalesce(metadata, '{}'::jsonb) || jsonb_build_object('restaurant_menu_image', 'cleared')
          else coalesce(metadata, '{}'::jsonb) - 'restaurant_menu_image'
        end,
        updated_by = auth.uid(),
        updated_at = now()
    where id = v_live
      and company_id = v_company_id
      and product_type = 'restaurant_menu'
      and deleted_at is null;
  elsif v_live = p_product_id then
    update public.catalog_products draft
    set image_urls = v_urls,
        metadata = case
          when coalesce(array_length(v_urls, 1), 0) = 0
            then coalesce(draft.metadata, '{}'::jsonb) || jsonb_build_object('restaurant_menu_image', 'cleared')
          else coalesce(draft.metadata, '{}'::jsonb) - 'restaurant_menu_image'
        end,
        updated_at = now()
    from public.restaurant_item_profiles p
    join public.restaurant_menu_versions v on v.id = p.menu_version_id
    where draft.id = p.product_id
      and draft.company_id = v_company_id
      and draft.deleted_at is null
      and v.status in ('draft', 'review')
      and (
        draft.metadata->>'restaurant_menu_cloned_from' = p_product_id::text
        or draft.name = v_product.name
      );
  end if;

  return jsonb_build_object('product', to_jsonb(v_product));
end;
$$;

create or replace function public.restaurant_variant_image_save(
  p_variant_id uuid,
  p_image_url text
)
returns public.restaurant_variants
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
  v_image text := nullif(btrim(coalesce(p_image_url, '')), '');
  v_row public.restaurant_variants;
  v_group public.restaurant_variant_groups;
begin
  if v_company_id is null then raise exception 'company_required'; end if;
  if not internal.company_has_permission(v_company_id, 'restaurant.menu.edit')
     and not internal.super_admin_cross_company() then
    raise exception 'restaurant_menu_forbidden';
  end if;

  update public.restaurant_variants
  set image_url = v_image,
      updated_at = now()
  where id = p_variant_id
    and company_id = v_company_id
  returning * into v_row;
  if v_row.id is null then raise exception 'variant_forbidden'; end if;

  select * into v_group
  from public.restaurant_variant_groups
  where id = v_row.group_id and company_id = v_company_id;
  if v_group.id is null then raise exception 'variant_group_forbidden'; end if;

  -- The variant trigger copies the photo onto the live POS size when this row is still a draft.
  perform internal.restaurant_menu_sync_live_options(v_group.product_id);
  return v_row;
end;
$$;

create or replace function public.restaurant_menu_items_set_published(
  p_menu_version_id uuid,
  p_product_ids uuid[],
  p_is_published boolean
)
returns integer
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
  v_version public.restaurant_menu_versions;
  v_count integer := 0;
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

  select * into v_version
  from public.restaurant_menu_versions
  where id = p_menu_version_id and company_id = v_company_id;
  if v_version.id is null then raise exception 'version_forbidden'; end if;
  if v_version.status not in ('draft', 'review') then raise exception 'version_not_editable'; end if;

  update public.restaurant_item_profiles p
  set is_published = coalesce(p_is_published, false),
      updated_at = now()
  from public.catalog_products c
  where p.product_id = c.id
    and p.company_id = v_company_id
    and p.menu_version_id = p_menu_version_id
    and c.deleted_at is null
    and (p_product_ids is null or p.product_id = any (p_product_ids));
  get diagnostics v_count = row_count;

  update public.catalog_products c
  set is_active = coalesce(p_is_published, false),
      updated_by = auth.uid(),
      updated_at = now()
  from public.restaurant_item_profiles p
  where p.product_id = c.id
    and p.company_id = v_company_id
    and p.menu_version_id = p_menu_version_id
    and c.product_type = 'restaurant_menu'
    and c.deleted_at is null
    and (p_product_ids is null or c.id = any (p_product_ids));

  return v_count;
end;
$$;

create or replace function public.restaurant_menu_publish(p_version_id uuid)
returns public.restaurant_menu_versions
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
  v_version public.restaurant_menu_versions;
  v_default_language text;
  v_missing integer;
begin
  if v_company_id is null then raise exception 'company_required'; end if;
  if not internal.company_has_permission(v_company_id, 'restaurant.menu.publish')
     and not internal.super_admin_cross_company() then
    raise exception 'restaurant_menu_forbidden';
  end if;
  if not internal.restaurant_module_enabled(v_company_id)
     and not internal.super_admin_cross_company() then
    raise exception 'module_disabled';
  end if;

  select * into v_version
  from public.restaurant_menu_versions
  where id = p_version_id and company_id = v_company_id;
  if v_version.id is null then raise exception 'version_forbidden'; end if;
  if v_version.status not in ('draft', 'review') then raise exception 'version_not_publishable'; end if;

  select s.default_content_language into v_default_language
  from public.restaurant_settings s
  where s.company_id = v_company_id;
  if v_default_language is null then raise exception 'default_content_language_required'; end if;

  insert into public.restaurant_content_translations (
    company_id, entity_type, entity_id, field_name, language, value, updated_by
  )
  select
    v_company_id, 'catalog_product', c.id, 'name', v_default_language, btrim(c.name), auth.uid()
  from public.restaurant_item_profiles p
  join public.catalog_products c on c.id = p.product_id
  where p.company_id = v_company_id
    and p.menu_version_id = p_version_id
    and p.is_published = true
    and c.deleted_at is null
    and p.source_language is distinct from v_default_language
    and nullif(btrim(c.name), '') is not null
    and not exists (
      select 1 from public.restaurant_content_translations t
      where t.company_id = v_company_id
        and t.entity_type = 'catalog_product'
        and t.entity_id = c.id
        and t.field_name = 'name'
        and t.language = v_default_language
        and nullif(btrim(t.value), '') is not null
    )
  on conflict (entity_type, entity_id, field_name, language) do nothing;

  select count(*)::int into v_missing
  from public.restaurant_item_profiles p
  join public.catalog_products c on c.id = p.product_id
  where p.company_id = v_company_id
    and p.menu_version_id = p_version_id
    and p.is_published = true
    and c.deleted_at is null
    and (
      case
        when p.source_language = v_default_language then nullif(btrim(c.name), '') is null
        else not exists (
          select 1 from public.restaurant_content_translations t
          where t.company_id = v_company_id
            and t.entity_type = 'catalog_product'
            and t.entity_id = c.id
            and t.field_name = 'name'
            and t.language = v_default_language
        )
      end
    );
  if v_missing > 0 then raise exception 'default_language_name_required'; end if;

  update public.restaurant_menu_versions
  set status = 'archived', updated_at = now()
  where company_id = v_company_id
    and status = 'published'
    and id <> p_version_id;

  update public.restaurant_menu_versions
  set status = 'published',
      published_at = now(),
      published_by = auth.uid(),
      updated_at = now()
  where id = p_version_id
  returning * into v_version;

  perform internal.restaurant_audit(v_company_id, 'UPDATE', 'restaurant_menu_versions', v_version.id::text,
    jsonb_build_object('status', 'published', 'version_number', v_version.version_number));
  return v_version;
end;
$$;

create or replace function public.restaurant_menu_item_archive(p_product_id uuid)
returns void
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid := internal.current_company_id();
  v_id uuid;
  v_published boolean;
begin
  if v_company_id is null then raise exception 'company_required'; end if;
  if not internal.company_has_permission(v_company_id, 'restaurant.menu.edit')
     and not internal.super_admin_cross_company() then
    raise exception 'restaurant_menu_forbidden';
  end if;
  perform internal.restaurant_menu_assert_editable_product(p_product_id);

  select p.is_published into v_published
  from public.restaurant_item_profiles p
  where p.product_id = p_product_id and p.company_id = v_company_id;
  if v_published is true then
    raise exception 'item_still_published';
  end if;

  update public.catalog_products
  set deleted_at = now(), is_active = false, updated_by = auth.uid(), updated_at = now()
  where id = p_product_id
    and company_id = v_company_id
    and product_type = 'restaurant_menu'
    and deleted_at is null
  returning id into v_id;
  if v_id is null then raise exception 'item_forbidden'; end if;
  delete from public.restaurant_content_translations
  where company_id = v_company_id
    and entity_type = 'catalog_product'
    and entity_id = p_product_id;
  perform internal.restaurant_audit(v_company_id, 'DELETE', 'catalog_products', p_product_id::text,
    jsonb_build_object('restaurant_menu', true));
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
  perform set_config('internal.restaurant_menu_live_sync', '1', true);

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
      coalesce(v_src.description, ''), v_src.base_price, coalesce(internal.restaurant_company_branch_currency(p_company_id), v_src.currency),
      coalesce(v_src.image_urls, '{}'::text[]),
      coalesce(v_src.metadata, '{}'::jsonb) || jsonb_build_object('restaurant_menu_cloned_from', v_src.product_id),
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

  perform set_config('internal.restaurant_menu_live_sync', '0', true);
end;
$$;

revoke all on function public.restaurant_menu_item_image_save(uuid, text[]) from public, anon;
revoke all on function public.restaurant_variant_image_save(uuid, text) from public, anon;
revoke all on function public.restaurant_menu_items_set_published(uuid, uuid[], boolean) from public, anon;
grant execute on function public.restaurant_menu_item_image_save(uuid, text[]) to authenticated, service_role;
grant execute on function public.restaurant_variant_image_save(uuid, text) to authenticated, service_role;
grant execute on function public.restaurant_menu_items_set_published(uuid, uuid[], boolean) to authenticated, service_role;
grant execute on function public.restaurant_menu_publish(uuid) to authenticated, service_role;
grant execute on function public.restaurant_menu_item_archive(uuid) to authenticated, service_role;

comment on function public.restaurant_menu_item_image_save(uuid, text[]) is
  'Saves restaurant item photos on the draft and the live published item. Allowed after the menu is published.';
comment on function public.restaurant_variant_image_save(uuid, text) is
  'Saves a size or type photo and keeps the live POS copy in sync.';
comment on function public.restaurant_menu_items_set_published(uuid, uuid[], boolean) is
  'Marks draft menu items included or excluded in one write.';

-- Existing drafts were cloned before lineage was stored. Match them to the live menu, then copy types.
update public.catalog_products draft
set metadata = coalesce(draft.metadata, '{}'::jsonb) || jsonb_build_object('restaurant_menu_cloned_from', live.id),
    updated_at = now()
from public.restaurant_item_profiles draft_profile
join public.restaurant_menu_versions draft_version
  on draft_version.id = draft_profile.menu_version_id
 and draft_version.status in ('draft', 'review')
join public.restaurant_item_profiles live_profile
  on live_profile.company_id = draft_profile.company_id
join public.restaurant_menu_versions live_version
  on live_version.id = live_profile.menu_version_id
 and live_version.status = 'published'
join public.catalog_products live
  on live.id = live_profile.product_id
 and live.deleted_at is null
where draft.id = draft_profile.product_id
  and draft.deleted_at is null
  and draft.company_id = live.company_id
  and draft.name = live.name
  and draft_profile.sort_order = live_profile.sort_order
  and nullif(draft.metadata->>'restaurant_menu_cloned_from', '') is null;

do $$
declare
  v_product_id uuid;
begin
  for v_product_id in
    select p.product_id
    from public.restaurant_item_profiles p
    join public.restaurant_menu_versions v on v.id = p.menu_version_id
    join public.catalog_products c on c.id = p.product_id
    where v.status in ('draft', 'review')
      and p.is_published = true
      and c.deleted_at is null
  loop
    perform internal.restaurant_menu_sync_live_options(v_product_id);
  end loop;
end;
$$;
