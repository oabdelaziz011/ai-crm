-- Additive notification inbox permission codes.
-- Canonical application codes are notification.read and notification.write.
-- configuration.notifications.* remain configuration permissions and are not reused.
-- Grants follow the existing notifications RLS: company members may select and update
-- notifications for their current company. Existing role assignments are preserved.
-- Do not apply to Production until staging acceptance and explicit cutover approval.

insert into public.permissions (code, category, module, action, description)
values
  ('notification.read', 'Notifications', 'Notifications', 'Read', 'Read company notifications'),
  ('notification.write', 'Notifications', 'Notifications', 'Write', 'Mark and archive company notifications')
on conflict (code) do nothing;

insert into public.role_permissions (role_id, permission_id)
select r.id, p.id
from public.roles r
join public.permissions p on p.code in ('notification.read', 'notification.write')
where r.company_id is not null
  and coalesce(r.role_type, '') <> 'PLATFORM'
on conflict do nothing;

create or replace function app_runtime.grant_notification_permissions()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.company_id is not null and coalesce(new.role_type, '') <> 'PLATFORM' then
    insert into public.role_permissions (role_id, permission_id)
    select new.id, p.id
    from public.permissions p
    where p.code in ('notification.read', 'notification.write')
    on conflict do nothing;
  end if;
  return new;
end;
$$;

drop trigger if exists grant_notification_permissions on public.roles;
create trigger grant_notification_permissions
after insert on public.roles
for each row execute function app_runtime.grant_notification_permissions();
