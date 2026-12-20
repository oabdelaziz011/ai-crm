-- Super admin company workspace must read the opened company, not the platform company.
-- The data API sets valueor.company_id only after a live platform admin context matches the company host.

create or replace function internal.current_company_id()
returns uuid
language sql
stable
security definer
set search_path to internal, public
as $$
  select case
    when coalesce(p.is_super_admin, false)
      and nullif(current_setting('valueor.company_id', true), '') is not null
      and exists (
        select 1
        from public.platform_admin_contexts ctx
        where ctx.actor_id = auth.uid()
          and ctx.company_id = nullif(current_setting('valueor.company_id', true), '')::uuid
          and ctx.revoked_at is null
          and ctx.expires_at > now()
      )
    then nullif(current_setting('valueor.company_id', true), '')::uuid
    else p.company_id
  end
  from public.profiles p
  where p.id = auth.uid() or p.user_id = auth.uid()
  order by case when p.id = auth.uid() then 0 else 1 end
  limit 1;
$$;
