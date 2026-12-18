-- =============================================================================
-- 517 — Scope conversation WRITE policies to conversation_visible_to_caller
-- =============================================================================
-- SELECT already uses Phase 6D visibility (371). UPDATE on conversations and
-- INSERT on conversation_messages still allowed any same-company actor with
-- ai.conversations.reply to mutate / reply on threads they cannot SELECT.
--
-- Fix:
--   conversations_update USING  → reply ∧ visible (cannot touch hidden rows)
--   conversations_update CHECK  → reply only (allows reassign-away after takeover)
--   conversation_messages_insert → reply ∧ parent conversation visible
--   confirm_conversation_message_outbound → can_read_conversation for authenticated
--     (except service_role, super admin, and channel.platform.dispatch)
--
-- Local-only apply. No new permission codes. service_role still bypasses RLS.
-- =============================================================================

drop policy if exists conversations_update on public.conversations;
create policy conversations_update on public.conversations for update
using (
  public.company_has_permission(company_id, 'ai.conversations.reply')
  and public.conversation_visible_to_caller(company_id, assigned_user_id, department_id)
)
with check (
  public.company_has_permission(company_id, 'ai.conversations.reply')
);

comment on policy conversations_update on public.conversations is
  'Phase 6D write: must already see the row (view/view_assigned) + reply; WITH CHECK allows reassign-away.';

drop policy if exists conversation_messages_insert on public.conversation_messages;
create policy conversation_messages_insert
  on public.conversation_messages
  for insert
  with check (
    exists (
      select 1
      from public.conversations c
      where c.id = conversation_id
        and c.deleted_at is null
        and public.company_has_permission(c.company_id, 'ai.conversations.reply')
        and public.conversation_visible_to_caller(c.company_id, c.assigned_user_id, c.department_id)
    )
  );

comment on policy conversation_messages_insert on public.conversation_messages is
  'Phase 6D: reply only on conversations visible to the caller (view or view_assigned scope).';

create or replace function public.confirm_conversation_message_outbound(
  p_message_id uuid,
  p_status text,
  p_external_message_id text default null
)
returns public.conversation_messages
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.conversation_messages%rowtype;
  v_company_id uuid;
  v_status text;
begin
  if auth.role() <> 'service_role' and auth.role() <> 'authenticated' then
    raise exception 'Authentication required';
  end if;

  if p_message_id is null then
    raise exception 'message_id is required';
  end if;

  v_status := lower(coalesce(nullif(trim(p_status), ''), 'sent'));
  if v_status not in ('sent', 'delivered', 'read', 'failed', 'pending') then
    v_status := 'sent';
  end if;

  select m.*
  into v_row
  from public.conversation_messages m
  where m.id = p_message_id
  for update of m;

  if not found then
    raise exception 'Conversation message % not found', p_message_id;
  end if;

  select c.company_id
  into v_company_id
  from public.conversations c
  where c.id = v_row.conversation_id;

  if auth.role() = 'authenticated' then
    if v_company_id is distinct from public.current_company_id()
       and not public.is_super_admin() then
      raise exception 'Insufficient permissions to confirm outbound message';
    end if;
    if not public.is_super_admin()
       and not public.user_has_permission('channel.platform.dispatch')
       and not public.user_has_permission('conversation.reply')
       and not public.user_has_permission('ai.conversations.reply') then
      raise exception 'Insufficient permissions to confirm outbound message';
    end if;
    -- Visibility: staff with reply may only confirm on threads they can read.
    if not public.is_super_admin()
       and not public.user_has_permission('channel.platform.dispatch')
       and not public.can_read_conversation(v_row.conversation_id) then
      raise exception 'Insufficient permissions to confirm outbound message';
    end if;
  end if;

  begin
    update public.conversation_messages
    set
      status = case when v_status = 'pending' then status else v_status end,
      external_message_id = coalesce(nullif(trim(p_external_message_id), ''), external_message_id),
      metadata = coalesce(metadata, '{}'::jsonb) || jsonb_build_object(
        'outboundPhase', case when v_status = 'pending' then 'dispatching' else v_status end,
        'dispatchConfirmed', (v_status in ('sent', 'delivered', 'read')),
        'dispatchFailed', (v_status = 'failed'),
        'optimistic', false
      )
    where id = p_message_id
    returning * into v_row;
  exception
    when unique_violation then
      update public.conversation_messages
      set
        status = case when v_status = 'pending' then status else v_status end,
        metadata = coalesce(metadata, '{}'::jsonb) || jsonb_build_object(
          'outboundPhase', case when v_status = 'pending' then 'dispatching' else v_status end,
          'dispatchConfirmed', (v_status in ('sent', 'delivered', 'read')),
          'dispatchFailed', (v_status = 'failed'),
          'optimistic', false
        )
      where id = p_message_id
      returning * into v_row;
  end;

  return v_row;
end;
$$;

revoke all on function public.confirm_conversation_message_outbound(uuid, text, text) from public;
grant execute on function public.confirm_conversation_message_outbound(uuid, text, text) to authenticated, service_role;

comment on function public.confirm_conversation_message_outbound(uuid, text, text) is
  'Confirm outbound delivery status; authenticated callers need reply + can_read_conversation (or dispatch/super-admin).';
