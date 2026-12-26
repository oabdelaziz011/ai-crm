-- =============================================================================
-- 577 — Phase 2 social restaurant menu, cart routing, and customer profile
-- =============================================================================
-- Reuses restaurant_social_menu, restaurant carts, and Phase 1 company-level
-- delivery routing. The customer never selects a branch. Coverage is decided
-- only from validated coordinates. This migration does not create orders,
-- payment links, or driver assignments.
-- =============================================================================

create or replace function public.restaurant_social_route_delivery(
  p_conversation_id uuid,
  p_location jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_context public.restaurant_social_order_contexts;
  v_result jsonb;
  v_branch_id uuid;
  v_zone_id uuid;
begin
  if coalesce(auth.role(), '') <> 'service_role'
     and current_user not in ('postgres', 'supabase_admin') then
    raise exception 'restaurant_social_forbidden';
  end if;

  select * into v_context
  from public.restaurant_social_order_contexts
  where conversation_id = p_conversation_id;
  if v_context.conversation_id is null then
    raise exception 'conversation_forbidden';
  end if;

  v_result := public.restaurant_delivery_route_resolve_for_company(v_context.company_id, p_location);

  if coalesce(v_result->>'status', '') = 'COVERED' then
    v_branch_id := nullif(v_result->>'branchId', '')::uuid;
    v_zone_id := nullif(v_result->>'zoneId', '')::uuid;
    if v_branch_id is null or v_zone_id is null then
      raise exception 'delivery_location_required';
    end if;
    if not exists (
      select 1
      from public.branches b
      where b.id = v_branch_id
        and b.company_id = v_context.company_id
        and b.deleted_at is null
        and b.status = 'active'
    ) then
      raise exception 'branch_forbidden';
    end if;

    update public.restaurant_social_order_contexts
    set branch_id = v_branch_id,
        updated_at = now()
    where conversation_id = p_conversation_id;

    if v_context.cart_id is not null then
      update public.restaurant_carts
      set branch_id = v_branch_id,
          delivery_zone_id = v_zone_id,
          updated_at = now()
      where id = v_context.cart_id
        and company_id = v_context.company_id
        and status = 'open';
    end if;
  end if;

  return v_result || jsonb_build_object(
    'customerChoosesBranch', false,
    'branchAssigned', coalesce((v_result->>'branchAssigned')::boolean, false)
  );
end;
$$;

create or replace function public.restaurant_social_read_customer_profile(
  p_conversation_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, internal
as $$
declare
  v_context public.restaurant_social_order_contexts;
  v_customer_id uuid;
  v_customer public.customers;
begin
  if coalesce(auth.role(), '') <> 'service_role'
     and current_user not in ('postgres', 'supabase_admin') then
    raise exception 'restaurant_social_forbidden';
  end if;

  select * into v_context
  from public.restaurant_social_order_contexts
  where conversation_id = p_conversation_id;
  if v_context.conversation_id is null then
    raise exception 'conversation_forbidden';
  end if;

  v_customer_id := internal.restaurant_social_trusted_customer(p_conversation_id);
  if v_customer_id is null then
    return jsonb_build_object('found', false, 'reason', 'customer_not_linked');
  end if;

  select * into v_customer
  from public.customers c
  where c.id = v_customer_id
    and c.company_id = v_context.company_id;
  if v_customer.id is null then
    return jsonb_build_object('found', false, 'reason', 'customer_not_linked');
  end if;

  return jsonb_build_object(
    'found', true,
    'customerId', v_customer.id,
    'name', v_customer.name,
    'phone', v_customer.phone,
    'email', v_customer.email
  );
end;
$$;

revoke all on function public.restaurant_social_route_delivery(uuid, jsonb) from public, anon, authenticated;
revoke all on function public.restaurant_social_read_customer_profile(uuid) from public, anon, authenticated;
grant execute on function public.restaurant_social_route_delivery(uuid, jsonb) to service_role;
grant execute on function public.restaurant_social_read_customer_profile(uuid) to service_role;

insert into public.tool_definitions (
  key, display_name, description, category, version, is_enabled,
  required_permissions, supported_states, input_schema, output_schema, timeout_ms, retry_policy
)
values
  ('restaurant_search_menu', 'Search Restaurant Menu', 'Search the published restaurant menu by dish name or description.', 'restaurants', '1.0.0', true, '["tools.execute"]'::jsonb, '["idle","greeting","collecting_information","waiting_user","waiting_api","transferred_to_human"]'::jsonb, '{"type":"object","properties":{"query":{"type":"string"}},"required":["query"]}'::jsonb, '{"type":"object"}'::jsonb, 20000, '{"maxAttempts":1,"backoffMs":500}'::jsonb),
  ('restaurant_check_item_availability', 'Check Restaurant Item Availability', 'Check whether a published dish is available. Never invent availability.', 'restaurants', '1.0.0', true, '["tools.execute"]'::jsonb, '["idle","greeting","collecting_information","waiting_user","waiting_api","transferred_to_human"]'::jsonb, '{"type":"object","properties":{"productId":{"type":"string"}},"required":["productId"]}'::jsonb, '{"type":"object"}'::jsonb, 15000, '{"maxAttempts":1,"backoffMs":500}'::jsonb),
  ('restaurant_collect_location', 'Collect Restaurant Delivery Location', 'Ask for a shared location or map pin. A typed address alone is not enough.', 'restaurants', '1.0.0', true, '["tools.execute"]'::jsonb, '["idle","greeting","collecting_information","waiting_user","waiting_api","transferred_to_human"]'::jsonb, '{"type":"object","properties":{"latitude":{"type":"number"},"longitude":{"type":"number"},"address":{"type":"string"}}}'::jsonb, '{"type":"object"}'::jsonb, 15000, '{"maxAttempts":1,"backoffMs":500}'::jsonb),
  ('restaurant_read_customer_profile', 'Read Restaurant Customer Profile', 'Read the customer already linked to this conversation. Never search by name alone.', 'restaurants', '1.0.0', true, '["tools.execute"]'::jsonb, '["idle","greeting","collecting_information","waiting_user","waiting_api","transferred_to_human"]'::jsonb, '{"type":"object","properties":{}}'::jsonb, '{"type":"object"}'::jsonb, 15000, '{"maxAttempts":1,"backoffMs":500}'::jsonb)
on conflict (key) do update
set
  display_name = excluded.display_name,
  description = excluded.description,
  category = excluded.category,
  is_enabled = excluded.is_enabled,
  required_permissions = excluded.required_permissions,
  supported_states = excluded.supported_states,
  input_schema = excluded.input_schema,
  output_schema = excluded.output_schema,
  timeout_ms = excluded.timeout_ms,
  retry_policy = excluded.retry_policy,
  updated_at = now();

do $$
begin
  if has_function_privilege('anon', 'public.restaurant_social_route_delivery(uuid, jsonb)', 'execute')
     or has_function_privilege('authenticated', 'public.restaurant_social_route_delivery(uuid, jsonb)', 'execute') then
    raise exception '577 fail-closed: social delivery routing is service_role only';
  end if;
end $$;

-- Menu import confirm keeps review + draft-only writes. Item numbers become SKUs.
-- Existing SKUs are skipped. Confirmed items stay unpublished until the existing publish workflow.
create or replace function public.restaurant_menu_import_confirm(
  p_job_id uuid,
  p_confirmation_token uuid
)
returns public.restaurant_menu_import_jobs
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_company_id uuid;
  v_job public.restaurant_menu_import_jobs;
  v_draft public.restaurant_menu_versions;
  v_published public.restaurant_menu_versions;
  v_next integer;
  v_payload jsonb;
  v_currency text;
  v_language text;
  v_categories jsonb;
  v_items jsonb;
  v_groups jsonb;
  v_options jsonb;
  v_category jsonb;
  v_item jsonb;
  v_group jsonb;
  v_option jsonb;
  v_cat_name text;
  v_item_name text;
  v_group_name text;
  v_option_name text;
  v_slug text;
  v_sku text;
  v_description text;
  v_category_id uuid;
  v_product_id uuid;
  v_group_id uuid;
  v_price numeric;
  v_delta numeric;
  v_mod_price numeric;
  v_sort integer;
  v_sort_num numeric;
  v_option_count integer;
  v_category_count integer := 0;
  v_item_count integer := 0;
  v_i integer;
  v_j integer;
  v_k integer;
  v_n integer;
  v_option_sort integer;
begin
  if p_confirmation_token is null then
    raise exception 'invalid_confirmation_token';
  end if;
  v_company_id := internal.restaurant_menu_import_assert_access();
  v_job := internal.restaurant_menu_import_assert_job(p_job_id, true);

  -- Same confirmation_token after import is idempotent: return the existing job
  -- and do not write another draft category, item, variant, or modifier.
  if v_job.status = 'imported' then
    if v_job.confirmation_token = p_confirmation_token then
      return v_job;
    end if;
    raise exception 'import_already_confirmed';
  end if;
  if v_job.status not in ('needs_review', 'importing') then
    raise exception 'invalid_status';
  end if;

  v_payload := v_job.review_payload;
  if v_payload is null or jsonb_typeof(v_payload) <> 'object' then
    raise exception 'invalid_review_payload';
  end if;
  v_categories := v_payload->'categories';
  if v_categories is null or jsonb_typeof(v_categories) = 'null' then
    v_categories := '[]'::jsonb;
  elsif jsonb_typeof(v_categories) <> 'array' then
    raise exception 'invalid_review_payload';
  end if;

  v_currency := nullif(upper(btrim(coalesce(v_payload->>'currency', ''))), '');
  if v_currency is null then
    select coalesce(nullif(upper(btrim(coalesce(s.default_currency, ''))), ''), 'USD')
      into v_currency
    from public.restaurant_settings s
    where s.company_id = v_company_id;
    v_currency := coalesce(v_currency, 'USD');
  end if;
  if v_currency !~ '^[A-Z]{3}$' then
    raise exception 'invalid_currency';
  end if;

  v_language := coalesce(nullif(btrim(coalesce(v_payload->>'source_language', '')), ''), 'en');
  if v_language not in ('ar', 'en', 'de') then
    raise exception 'unsupported_language';
  end if;

  update public.restaurant_menu_import_jobs
  set status = 'importing',
      confirmation_token = p_confirmation_token,
      updated_at = now()
  where id = v_job.id
    and company_id = v_company_id;

  -- Draft only. The published version is read when a new draft must be cloned
  -- and is never updated here. Branch overrides are not applied to imported items.
  select * into v_draft
  from public.restaurant_menu_versions
  where company_id = v_company_id
    and status = 'draft'
  order by version_number desc
  limit 1
  for update;

  if v_draft.id is null then
    select coalesce(max(version_number), 0) + 1 into v_next
    from public.restaurant_menu_versions
    where company_id = v_company_id;

    insert into public.restaurant_menu_versions (company_id, version_number, status, created_by)
    values (v_company_id, v_next, 'draft', auth.uid())
    returning * into v_draft;

    select * into v_published
    from public.restaurant_menu_versions
    where company_id = v_company_id
      and status = 'published'
    order by version_number desc
    limit 1;

    if v_published.id is not null then
      perform internal.restaurant_menu_clone_version(v_company_id, v_published.id, v_draft.id);
    end if;

    perform internal.restaurant_audit(
      v_company_id, 'CREATE', 'restaurant_menu_versions', v_draft.id::text,
      jsonb_build_object('version_number', v_next, 'status', 'draft', 'cloned_from', v_published.id, 'source', 'menu_import')
    );
  end if;
  if v_draft.status is distinct from 'draft' then
    raise exception 'version_not_editable';
  end if;

  for v_i in 0 .. jsonb_array_length(v_categories) - 1 loop
    v_category := v_categories -> v_i;
    if jsonb_typeof(v_category) <> 'object' then
      continue;
    end if;
    if coalesce(v_category->'confirmed' = 'true'::jsonb, false) is not true then
      continue;
    end if;

    v_cat_name := nullif(btrim(coalesce(v_category->>'name', '')), '');
    if v_cat_name is null then
      raise exception 'invalid_name';
    end if;
    v_description := coalesce(v_category->>'description', '');
    v_sort := v_i;
    if jsonb_typeof(v_category->'sort_order') = 'number' then
      v_sort_num := (v_category->>'sort_order')::numeric;
      if v_sort_num >= -2147483648 and v_sort_num <= 2147483647 then
        v_sort := trunc(v_sort_num)::integer;
      end if;
    end if;

    v_slug := lower(regexp_replace(v_cat_name, '[^a-zA-Z0-9]+', '-', 'g'));
    v_slug := trim(both '-' from v_slug);
    if v_slug = '' then
      v_slug := 'menu-category';
    end if;
    v_slug := left(v_slug, 48) || '-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 8);

    insert into public.product_categories (
      company_id, name, slug, description, sort_order, is_active, metadata, created_by, updated_by
    ) values (
      v_company_id, v_cat_name, v_slug, v_description, v_sort, true,
      jsonb_build_object('restaurant_menu', true), auth.uid(), auth.uid()
    )
    returning id into v_category_id;
    v_category_count := v_category_count + 1;

    v_items := v_category->'items';
    if v_items is null or jsonb_typeof(v_items) = 'null' then
      v_items := '[]'::jsonb;
    elsif jsonb_typeof(v_items) <> 'array' then
      raise exception 'invalid_review_payload';
    end if;

    for v_j in 0 .. jsonb_array_length(v_items) - 1 loop
      v_item := v_items -> v_j;
      if jsonb_typeof(v_item) <> 'object' then
        continue;
      end if;
      if coalesce(v_item->'confirmed' = 'true'::jsonb, false) is not true then
        continue;
      end if;

      v_item_name := nullif(btrim(coalesce(v_item->>'name', '')), '');
      if v_item_name is null then
        raise exception 'invalid_name';
      end if;
      -- Confirmed rows must carry a real price. Unconfirmed rows are skipped above.
      -- Missing or non-numeric prices are never invented.
      if coalesce(v_item->'price_missing' = 'true'::jsonb, false)
         or jsonb_typeof(v_item->'base_price') is distinct from 'number' then
        raise exception 'invalid_price';
      end if;
      v_price := round((v_item->>'base_price')::numeric, 2);
      if v_price < 0 or v_price > 999999999999.99 then
        raise exception 'invalid_price';
      end if;

      v_description := coalesce(v_item->>'description', '');
      v_sort := v_j;
      if jsonb_typeof(v_item->'sort_order') = 'number' then
        v_sort_num := (v_item->>'sort_order')::numeric;
        if v_sort_num >= -2147483648 and v_sort_num <= 2147483647 then
          v_sort := trunc(v_sort_num)::integer;
        end if;
      end if;

      v_sku := nullif(btrim(coalesce(v_item->>'item_number', '')), '');
      if v_sku is not null and exists (
        select 1
        from public.catalog_products existing
        where existing.company_id = v_company_id
          and existing.sku = v_sku
      ) then
        -- Existing catalog rows are left unchanged. Import never overwrites them.
        continue;
      end if;
      if v_sku is null then
        v_sku := 'RM-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 12);
      end if;
      insert into public.catalog_products (
        company_id, category_id, product_type, name, sku, description, base_price, currency,
        image_urls, is_active, created_by, updated_by
      ) values (
        v_company_id, v_category_id, 'restaurant_menu', v_item_name, v_sku, v_description,
        v_price, v_currency, '{}'::text[], true, auth.uid(), auth.uid()
      )
      returning id into v_product_id;

      insert into public.restaurant_item_profiles (
        product_id, company_id, menu_version_id, sort_order, is_published, source_language
      ) values (
        v_product_id, v_company_id, v_draft.id, v_sort, false, v_language
      );
      v_item_count := v_item_count + 1;

      v_groups := v_item->'variants';
      if v_groups is null or jsonb_typeof(v_groups) = 'null' then
        v_groups := '[]'::jsonb;
      elsif jsonb_typeof(v_groups) <> 'array' then
        raise exception 'invalid_review_payload';
      end if;

      for v_k in 0 .. jsonb_array_length(v_groups) - 1 loop
        v_group := v_groups -> v_k;
        if jsonb_typeof(v_group) <> 'object' then
          continue;
        end if;
        v_group_name := nullif(btrim(coalesce(v_group->>'group_name', '')), '');
        v_options := v_group->'options';
        if v_group_name is null or jsonb_typeof(v_options) is distinct from 'array' then
          continue;
        end if;
        select count(*)::integer into v_option_count
        from jsonb_array_elements(v_options) as elem(value)
        where jsonb_typeof(elem.value) = 'object'
          and nullif(btrim(coalesce(elem.value->>'name', '')), '') is not null
          and jsonb_typeof(elem.value->'price_delta') = 'number';
        if v_option_count = 0 then
          continue;
        end if;

        insert into public.restaurant_variant_groups (
          company_id, product_id, name, required, min_select, max_select, sort_order
        ) values (
          v_company_id, v_product_id, v_group_name, true, 1, 1, v_k
        )
        returning id into v_group_id;

        v_option_sort := 0;
        for v_n in 0 .. jsonb_array_length(v_options) - 1 loop
          v_option := v_options -> v_n;
          if jsonb_typeof(v_option) <> 'object' then
            continue;
          end if;
          v_option_name := nullif(btrim(coalesce(v_option->>'name', '')), '');
          if v_option_name is null or jsonb_typeof(v_option->'price_delta') is distinct from 'number' then
            continue;
          end if;
          v_delta := round((v_option->>'price_delta')::numeric, 2);
          if v_delta < -9999999999.99 or v_delta > 9999999999.99 then
            raise exception 'invalid_price';
          end if;
          insert into public.restaurant_variants (
            company_id, group_id, name, price_delta, is_available, sort_order
          ) values (
            v_company_id, v_group_id, v_option_name, v_delta, true, v_option_sort
          );
          v_option_sort := v_option_sort + 1;
        end loop;
      end loop;

      v_groups := v_item->'modifiers';
      if v_groups is null or jsonb_typeof(v_groups) = 'null' then
        v_groups := '[]'::jsonb;
      elsif jsonb_typeof(v_groups) <> 'array' then
        raise exception 'invalid_review_payload';
      end if;

      for v_k in 0 .. jsonb_array_length(v_groups) - 1 loop
        v_group := v_groups -> v_k;
        if jsonb_typeof(v_group) <> 'object' then
          continue;
        end if;
        v_group_name := nullif(btrim(coalesce(v_group->>'group_name', '')), '');
        v_options := v_group->'options';
        if v_group_name is null or jsonb_typeof(v_options) is distinct from 'array' then
          continue;
        end if;
        select count(*)::integer into v_option_count
        from jsonb_array_elements(v_options) as elem(value)
        where jsonb_typeof(elem.value) = 'object'
          and nullif(btrim(coalesce(elem.value->>'name', '')), '') is not null
          and jsonb_typeof(elem.value->'price') = 'number';
        if v_option_count = 0 then
          continue;
        end if;

        insert into public.restaurant_modifier_groups (
          company_id, product_id, name, min_select, max_select, sort_order
        ) values (
          v_company_id, v_product_id, v_group_name, 0, v_option_count, v_k
        )
        returning id into v_group_id;

        v_option_sort := 0;
        for v_n in 0 .. jsonb_array_length(v_options) - 1 loop
          v_option := v_options -> v_n;
          if jsonb_typeof(v_option) <> 'object' then
            continue;
          end if;
          v_option_name := nullif(btrim(coalesce(v_option->>'name', '')), '');
          if v_option_name is null or jsonb_typeof(v_option->'price') is distinct from 'number' then
            continue;
          end if;
          v_mod_price := round((v_option->>'price')::numeric, 2);
          if v_mod_price < 0 or v_mod_price > 9999999999.99 then
            raise exception 'invalid_price';
          end if;
          insert into public.restaurant_modifiers (
            company_id, group_id, name, price, is_available, sort_order
          ) values (
            v_company_id, v_group_id, v_option_name, v_mod_price, true, v_option_sort
          );
          v_option_sort := v_option_sort + 1;
        end loop;
      end loop;
    end loop;
  end loop;

  update public.restaurant_menu_import_jobs
  set status = 'imported',
      menu_version_id = v_draft.id,
      confirmed_payload = review_payload,
      imported_at = now(),
      confirmation_token = p_confirmation_token,
      error_code = null,
      error_message = null,
      updated_at = now()
  where id = v_job.id
    and company_id = v_company_id
  returning * into v_job;

  perform internal.restaurant_audit(
    v_company_id, 'CREATE', 'restaurant_menu_import_jobs', v_job.id::text,
    jsonb_build_object(
      'status', 'imported',
      'menu_version_id', v_draft.id,
      'confirmation_token', p_confirmation_token,
      'category_count', v_category_count,
      'item_count', v_item_count
    )
  );
  return v_job;
end;
$$;

