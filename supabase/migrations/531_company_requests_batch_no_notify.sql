-- Company requests: save without notifications, and accept several items in one submit.

create or replace function public.create_company_commercial_request_v1(
  p_company_id uuid,
  p_request_type text,
  p_payload jsonb,
  p_reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_type text := lower(trim(coalesce(p_request_type, '')));
  v_payload jsonb := coalesce(p_payload, '{}'::jsonb);
  v_target text;
  v_company public.companies%rowtype;
  v_row public.company_commercial_requests%rowtype;
  v_plan public.plans%rowtype;
begin
  if auth.uid() is null then
    raise exception 'not_authenticated';
  end if;
  if not public._can_request_company_commercial(p_company_id) then
    raise exception 'Insufficient permissions';
  end if;
  if v_type not in ('feature', 'usage_limit', 'resource_limit', 'package_upgrade') then
    raise exception 'invalid_request_type';
  end if;

  select * into v_company from public.companies where id = p_company_id;
  if not found then
    raise exception 'company_not_found';
  end if;
  if coalesce(v_company.approval_status, 'approved') <> 'approved' then
    raise exception 'Company must be approved';
  end if;

  if v_type = 'feature' then
    v_target := nullif(trim(coalesce(v_payload->>'feature_code', '')), '');
    if v_target is null or not exists (
      select 1 from public.feature_definitions d where d.code = v_target and d.is_active = true
    ) then
      raise exception 'unknown_feature_code';
    end if;
  elsif v_type = 'usage_limit' then
    v_target := nullif(trim(coalesce(v_payload->>'metric_code', '')), '');
    if v_target is null or not exists (
      select 1 from public.usage_metric_definitions d where d.code = v_target and d.is_active = true
    ) then
      raise exception 'unknown_metric_code';
    end if;
    if coalesce((v_payload->>'is_unlimited')::boolean, false) is not true
       and coalesce(nullif(v_payload->>'included_quantity', '')::numeric, 0) <= 0 then
      raise exception 'usage_limit_required';
    end if;
  elsif v_type = 'resource_limit' then
    v_target := nullif(trim(coalesce(v_payload->>'resource', '')), '');
    if v_target not in ('users', 'branches') then
      raise exception 'invalid_resource';
    end if;
    if coalesce(nullif(v_payload->>'requested_limit', '')::integer, 0) <= 0 then
      raise exception 'resource_limit_required';
    end if;
  else
    v_target := nullif(trim(coalesce(v_payload->>'plan_id', '')), '');
    if v_target is null then
      raise exception 'plan_required';
    end if;
    select * into v_plan from public.plans where id = v_target::uuid and is_active = true;
    if not found then
      raise exception 'Package not found or inactive';
    end if;
  end if;

  insert into public.company_commercial_requests (
    company_id, request_type, target_key, payload, reason, requested_by
  ) values (
    p_company_id, v_type, v_target, v_payload, nullif(trim(coalesce(p_reason, '')), ''), auth.uid()
  )
  returning * into v_row;

  return to_jsonb(v_row);
exception
  when unique_violation then
    raise exception 'pending_request_exists';
end;
$$;

create or replace function public.create_company_commercial_requests_v1(
  p_company_id uuid,
  p_items jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_item jsonb;
  v_results jsonb := '[]'::jsonb;
begin
  if auth.uid() is null then
    raise exception 'not_authenticated';
  end if;
  if not public._can_request_company_commercial(p_company_id) then
    raise exception 'Insufficient permissions';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'request_items_required';
  end if;
  if jsonb_array_length(p_items) > 20 then
    raise exception 'too_many_request_items';
  end if;

  for v_item in
    select value from jsonb_array_elements(p_items)
  loop
    v_results := v_results || jsonb_build_array(
      public.create_company_commercial_request_v1(
        p_company_id,
        coalesce(v_item->>'request_type', ''),
        coalesce(v_item->'payload', '{}'::jsonb),
        v_item->>'reason'
      )
    );
  end loop;

  return v_results;
end;
$$;

create or replace function public.review_company_commercial_request_v1(
  p_request_id uuid,
  p_decision text,
  p_admin_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_decision text := lower(trim(coalesce(p_decision, '')));
  v_row public.company_commercial_requests%rowtype;
  v_limits public.company_resource_limits%rowtype;
  v_requested integer;
  v_users integer;
  v_branches integer;
begin
  if not public.is_super_admin() and auth.role() <> 'service_role' then
    raise exception 'Insufficient permissions';
  end if;
  if v_decision not in ('approved', 'rejected') then
    raise exception 'invalid_decision';
  end if;

  select * into v_row from public.company_commercial_requests where id = p_request_id for update;
  if not found then
    raise exception 'request_not_found';
  end if;
  if v_row.status <> 'pending' then
    raise exception 'request_not_pending';
  end if;

  if v_decision = 'approved' then
    if v_row.request_type = 'feature' then
      perform public.set_company_feature_grant(
        v_row.company_id,
        v_row.target_key,
        true,
        'manual',
        now(),
        null,
        coalesce(v_row.reason, 'Approved company request'),
        'Approved company feature request'
      );
    elsif v_row.request_type = 'usage_limit' then
      perform public.upsert_company_usage_limit_overrides_v1(
        v_row.company_id,
        jsonb_build_array(jsonb_build_object(
          'metric_code', v_row.target_key,
          'included_quantity', v_row.payload->>'included_quantity',
          'is_unlimited', coalesce((v_row.payload->>'is_unlimited')::boolean, false),
          'notes', coalesce(p_admin_note, v_row.reason, 'Approved company request')
        ))
      );
    elsif v_row.request_type = 'resource_limit' then
      v_requested := (v_row.payload->>'requested_limit')::integer;
      select * into v_limits from public.company_resource_limits where company_id = v_row.company_id;
      v_users := v_limits.max_users;
      v_branches := v_limits.max_branches;
      if v_row.target_key = 'users' then
        if v_requested < public._count_occupying_users(v_row.company_id) then
          raise exception 'resource_limit_below_usage';
        end if;
        v_users := v_requested;
      else
        if v_requested < public._count_occupying_branches(v_row.company_id) then
          raise exception 'resource_limit_below_usage';
        end if;
        v_branches := v_requested;
      end if;
      perform public.set_company_resource_limits_v1(v_row.company_id, v_users, v_branches, 'contract');
    end if;
  end if;

  update public.company_commercial_requests
  set status = v_decision,
      admin_note = nullif(trim(coalesce(p_admin_note, '')), ''),
      reviewed_by = auth.uid(),
      reviewed_at = now(),
      updated_at = now()
  where id = p_request_id
  returning * into v_row;

  if v_row.requested_by is not null
     and exists (select 1 from auth.users u where u.id = v_row.requested_by) then
    perform public.insert_notification(
      v_row.company_id,
      v_row.requested_by,
      case when v_decision = 'approved'
        then 'notifications.events.companyRequestApproved.title'
        else 'notifications.events.companyRequestRejected.title'
      end,
      jsonb_build_object(
        'messageKey', case when v_decision = 'approved'
          then 'notifications.events.companyRequestApproved.message'
          else 'notifications.events.companyRequestRejected.message'
        end,
        'params', jsonb_build_object(
          'requestType', v_row.request_type,
          'navigationTarget', '/dashboard/workspace?tab=requests'
        )
      )::text,
      case when v_decision = 'approved' then 'success' else 'warning' end,
      'subscription'
    );
  end if;

  return to_jsonb(v_row) || jsonb_build_object(
    'package_unchanged', v_row.request_type = 'package_upgrade'
  );
end;
$$;

revoke all on function public.create_company_commercial_request_v1(uuid, text, jsonb, text) from public, anon;
revoke all on function public.create_company_commercial_requests_v1(uuid, jsonb) from public, anon;
revoke all on function public.review_company_commercial_request_v1(uuid, text, text) from public, anon;

grant execute on function public.create_company_commercial_request_v1(uuid, text, jsonb, text) to authenticated, service_role;
grant execute on function public.create_company_commercial_requests_v1(uuid, jsonb) to authenticated, service_role;
grant execute on function public.review_company_commercial_request_v1(uuid, text, text) to authenticated, service_role;
