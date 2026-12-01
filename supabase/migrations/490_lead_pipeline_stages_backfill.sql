-- Self-heal default lead pipelines that only have a subset of stages
-- (common local symptom: Kanban shows only New + Opportunity/demo_completed).

create or replace function public.lead_platform_ensure_default_pipeline(p_company_id uuid)
returns uuid
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_pipeline_id uuid;
begin
  select id into v_pipeline_id
  from public.lead_pipelines
  where company_id = p_company_id and is_default = true and deleted_at is null
  limit 1;

  if v_pipeline_id is null then
    insert into public.lead_pipelines (company_id, name, slug, is_default, is_active)
    values (p_company_id, 'Default Pipeline', 'default', true, true)
    returning id into v_pipeline_id;
  end if;

  -- Insert any missing canonical stages (idempotent by pipeline_id + slug).
  insert into public.lead_stages (
    company_id, pipeline_id, name, slug, lifecycle_status, sort_order, probability_percent
  )
  values
    (p_company_id, v_pipeline_id, 'New', 'new', 'new', 0, 5),
    (p_company_id, v_pipeline_id, 'Qualified', 'qualified', 'qualified', 1, 20),
    (p_company_id, v_pipeline_id, 'Contacted', 'contacted', 'contacted', 2, 30),
    (p_company_id, v_pipeline_id, 'Demo Scheduled', 'demo_scheduled', 'demo_scheduled', 3, 45),
    (p_company_id, v_pipeline_id, 'Demo Completed', 'demo_completed', 'demo_completed', 4, 50),
    (p_company_id, v_pipeline_id, 'Proposal Sent', 'proposal_sent', 'proposal_sent', 5, 60),
    (p_company_id, v_pipeline_id, 'Negotiation', 'negotiation', 'negotiation', 6, 75),
    (p_company_id, v_pipeline_id, 'Won', 'won', 'won', 7, 100),
    (p_company_id, v_pipeline_id, 'Lost', 'lost', 'lost', 8, 0),
    (p_company_id, v_pipeline_id, 'Converted', 'converted', 'converted', 9, 100)
  on conflict (pipeline_id, slug) do nothing;

  -- Align sort_order / probability for the canonical seed set (non-destructive for custom slugs).
  update public.lead_stages s
  set
    sort_order = v.sort_order,
    probability_percent = v.probability_percent,
    lifecycle_status = v.lifecycle_status,
    name = case when s.name in ('Opportunity', 'فرصة') and v.slug = 'demo_completed'
      then s.name else coalesce(nullif(s.name, ''), v.name) end,
    updated_at = now(),
    deleted_at = null
  from (
    values
      ('new', 'new', 0, 5, 'New'),
      ('qualified', 'qualified', 1, 20, 'Qualified'),
      ('contacted', 'contacted', 2, 30, 'Contacted'),
      ('demo_scheduled', 'demo_scheduled', 3, 45, 'Demo Scheduled'),
      ('demo_completed', 'demo_completed', 4, 50, 'Demo Completed'),
      ('proposal_sent', 'proposal_sent', 5, 60, 'Proposal Sent'),
      ('negotiation', 'negotiation', 6, 75, 'Negotiation'),
      ('won', 'won', 7, 100, 'Won'),
      ('lost', 'lost', 8, 0, 'Lost'),
      ('converted', 'converted', 9, 100, 'Converted')
  ) as v(slug, lifecycle_status, sort_order, probability_percent, name)
  where s.pipeline_id = v_pipeline_id
    and s.slug = v.slug;

  return v_pipeline_id;
end;
$$;

comment on function public.lead_platform_ensure_default_pipeline(uuid) is
  'Ensures default lead pipeline and backfills the full canonical stage set when stages are missing.';

-- One-shot repair for every existing default pipeline.
do $$
declare
  r record;
begin
  for r in
    select company_id
    from public.lead_pipelines
    where is_default = true and deleted_at is null
  loop
    perform public.lead_platform_ensure_default_pipeline(r.company_id);
  end loop;
end;
$$;
