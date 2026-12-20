-- Companies can carry subscription_plan without a company_subscriptions row.
-- Usage limits still resolve from that package code.

create or replace function public.company_effective_usage_limit(
  p_company_id uuid,
  p_metric text
)
returns numeric
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_override public.company_usage_limit_overrides%rowtype;
  v_plan_code text;
  v_trial boolean := false;
begin
  select * into v_override
  from public.company_usage_limit_overrides
  where company_id = p_company_id
    and metric_code = p_metric
    and is_active = true;

  if found then
    if v_override.is_unlimited then
      return null;
    end if;
    if v_override.included_quantity is not null then
      return v_override.included_quantity;
    end if;
  end if;

  select lower(coalesce(p.code, c.subscription_plan, '')),
         coalesce(s.status = 'trialing', c.subscription_status = 'trialing', c.status = 'Trial', false)
    into v_plan_code, v_trial
  from public.companies c
  left join public.company_subscriptions s on s.company_id = c.id
  left join public.plans p on p.id = coalesce(s.plan_id, c.plan_id)
  where c.id = p_company_id;

  return public.package_usage_default_quantity(v_plan_code, v_trial, p_metric);
end;
$$;
