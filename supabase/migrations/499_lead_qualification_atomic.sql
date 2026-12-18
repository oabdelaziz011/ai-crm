-- Atomic lead qualification. One transaction locks the lead, transitions it only
-- when it is still unqualified, and writes the lead_qualified activity and history
-- with that transition. Concurrent losers return already_qualified.
--
-- Unique indexes reject a second lead_qualified activity for the same message or
-- the same qualification generation. Historical rows are not rewritten.
--
-- Apply to local/dev first. Do not apply this migration to Production from agent tooling.

create unique index if not exists lead_activities_qualified_message_uidx
  on public.lead_activities (company_id, lead_id, ((payload->>'messageId')))
  where activity_type = 'lead_qualified'
    and coalesce(payload->>'messageId', '') <> '';

create unique index if not exists lead_activities_qualified_generation_uidx
  on public.lead_activities (company_id, lead_id, ((payload->>'qualificationGeneration')))
  where activity_type = 'lead_qualified'
    and coalesce(payload->>'qualificationGeneration', '') <> '';

comment on index public.lead_activities_qualified_message_uidx is
  'One lead_qualified activity per lead and qualification message id.';
comment on index public.lead_activities_qualified_generation_uidx is
  'One lead_qualified activity per lead qualification generation.';

create or replace function public.lead_qualify_transition(
  p_company_id uuid,
  p_lead_id uuid,
  p_stage_id uuid,
  p_score integer,
  p_qualified_at timestamptz,
  p_metadata jsonb,
  p_actor_user_id uuid,
  p_previous_lifecycle text,
  p_previous_stage_id uuid,
  p_activity_summary text,
  p_activity_payload jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_lead public.leads%rowtype;
  v_generation integer;
  v_payload jsonb;
  v_metadata jsonb;
begin
  if p_company_id is null or p_lead_id is null or p_stage_id is null then
    raise exception 'company, lead and stage ids are required' using errcode = '22023';
  end if;

  if session_user not in ('postgres', 'supabase_admin')
     and coalesce(auth.role(), '') <> 'service_role'
     and not public.has_company_permission(p_company_id, 'leads.qualify') then
    raise exception 'Missing permission: leads.qualify' using errcode = '42501';
  end if;

  select * into v_lead
    from public.leads
   where id = p_lead_id
     and company_id = p_company_id
     and deleted_at is null
   for update;

  if not found then
    raise exception 'Lead not found' using errcode = 'P0002';
  end if;

  if coalesce(v_lead.is_qualified, false) or lower(coalesce(v_lead.lifecycle_status, '')) = 'qualified' then
    return jsonb_build_object(
      'won', false,
      'reason', 'already_qualified',
      'lead', to_jsonb(v_lead)
    );
  end if;

  v_generation := coalesce(nullif(v_lead.metadata->>'qualificationGeneration', '')::integer, 0) + 1;
  v_metadata := coalesce(p_metadata, v_lead.metadata, '{}'::jsonb)
    || jsonb_build_object('qualificationGeneration', v_generation);
  v_payload := coalesce(p_activity_payload, '{}'::jsonb)
    || jsonb_build_object(
      'qualificationGeneration', v_generation::text,
      'previousLifecycle', coalesce(p_previous_lifecycle, v_lead.lifecycle_status),
      'previousStageId', coalesce(p_previous_stage_id, v_lead.stage_id),
      'newLifecycle', 'qualified',
      'newStageId', p_stage_id
    );

  update public.leads
     set is_qualified = true,
         lifecycle_status = 'qualified',
         stage_id = p_stage_id,
         score = greatest(0, least(100, coalesce(p_score, v_lead.score, 0))),
         qualified_at = coalesce(p_qualified_at, now()),
         metadata = v_metadata,
         updated_by = p_actor_user_id,
         updated_at = now()
   where id = p_lead_id
     and company_id = p_company_id
     and deleted_at is null
     and coalesce(is_qualified, false) = false
     and lower(coalesce(lifecycle_status, '')) <> 'qualified'
  returning * into v_lead;

  if not found then
    select * into v_lead
      from public.leads
     where id = p_lead_id
       and company_id = p_company_id;
    return jsonb_build_object(
      'won', false,
      'reason', 'already_qualified',
      'lead', to_jsonb(v_lead)
    );
  end if;

  insert into public.lead_history (
    company_id, lead_id, field_name, previous_value, new_value, change_action, actor_user_id
  ) values (
    p_company_id, p_lead_id, 'lifecycle_status', p_previous_lifecycle, 'qualified', 'qualify', p_actor_user_id
  );

  insert into public.lead_activities (
    company_id, lead_id, activity_type, summary, payload, actor_user_id
  ) values (
    p_company_id,
    p_lead_id,
    'lead_qualified',
    coalesce(nullif(trim(p_activity_summary), ''), 'Qualification applied from verified evidence'),
    v_payload,
    p_actor_user_id
  );

  return jsonb_build_object(
    'won', true,
    'reason', 'qualified',
    'lead', to_jsonb(v_lead)
  );
exception
  when unique_violation then
    select * into v_lead
      from public.leads
     where id = p_lead_id
       and company_id = p_company_id;
    return jsonb_build_object(
      'won', false,
      'reason', 'already_qualified',
      'lead', to_jsonb(v_lead)
    );
end;
$$;

comment on function public.lead_qualify_transition(uuid, uuid, uuid, integer, timestamptz, jsonb, uuid, text, uuid, text, jsonb) is
  'Locks one lead and qualifies it once. Concurrent callers receive already_qualified and do not insert another lead_qualified activity.';

revoke all on function public.lead_qualify_transition(uuid, uuid, uuid, integer, timestamptz, jsonb, uuid, text, uuid, text, jsonb) from public;
grant execute on function public.lead_qualify_transition(uuid, uuid, uuid, integer, timestamptz, jsonb, uuid, text, uuid, text, jsonb) to authenticated, service_role;
