-- Least-privilege notification visibility.
-- Private notifications (user_id set) are readable only by their owner.
-- Company-wide operational notifications (user_id null) require notification.read.
-- Super Admin status alone does not reveal another user's private notification body.
-- Do not apply to Production until staging validation and explicit approval.
-- Rollback: restore the previous company-wide SELECT/UPDATE/DELETE policies from migration 290.

drop policy if exists notifications_select_company on public.notifications;
create policy notifications_select_company
  on public.notifications
  for select
  using (
    auth.role() = 'authenticated'
    and (
      (
        user_id = auth.uid()
        and (
          internal.is_super_admin()
          or company_id = internal.current_company_id()
        )
      )
      or (
        user_id is null
        and public.company_has_permission(company_id, 'notification.read')
      )
    )
  );

drop policy if exists notifications_update_company on public.notifications;
create policy notifications_update_company
  on public.notifications
  for update
  using (
    auth.role() = 'authenticated'
    and (
      (
        user_id = auth.uid()
        and (
          internal.is_super_admin()
          or company_id = internal.current_company_id()
        )
      )
      or (
        user_id is null
        and public.company_has_permission(company_id, 'notification.write')
      )
    )
  )
  with check (
    auth.role() = 'authenticated'
    and (
      (
        user_id = auth.uid()
        and (
          internal.is_super_admin()
          or company_id = internal.current_company_id()
        )
      )
      or (
        user_id is null
        and public.company_has_permission(company_id, 'notification.write')
      )
    )
  );

drop policy if exists notifications_delete_company on public.notifications;
create policy notifications_delete_company
  on public.notifications
  for delete
  using (
    auth.role() = 'authenticated'
    and (
      (
        user_id = auth.uid()
        and (
          internal.is_super_admin()
          or company_id = internal.current_company_id()
        )
      )
      or (
        user_id is null
        and public.company_has_permission(company_id, 'notification.write')
      )
    )
  );
