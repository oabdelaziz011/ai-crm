-- Contabo-native realtime notifications.
-- Additive only. Does not drop Supabase publication or existing tables.
-- Notify failures must never abort the originating business write.
-- Do not apply to Production until staging acceptance and explicit cutover approval.

create or replace function app_runtime.notify_company_change()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_company uuid;
  v_id text;
  v_row jsonb;
  v_full text;
  v_payload text;
begin
  v_row := case when tg_op = 'DELETE' then to_jsonb(old) else to_jsonb(new) end;
  v_company := nullif(v_row->>'company_id', '')::uuid;
  if v_company is null then
    v_company := nullif(v_row->>'tenant_id', '')::uuid;
  end if;
  if v_company is null and nullif(v_row->>'conversation_id', '') is not null then
    select c.company_id into v_company
    from public.conversations c
    where c.id = (v_row->>'conversation_id')::uuid;
  end if;
  v_id := coalesce(v_row->>'id', '');
  if v_company is not null and v_id <> '' then
    v_full := json_build_object(
      'companyId', v_company,
      'table', tg_table_name,
      'type', tg_op,
      'recordId', v_id,
      'new', case when tg_op = 'DELETE' then null else to_jsonb(new) end,
      'old', case when tg_op = 'INSERT' then null else to_jsonb(old) end
    )::text;
    if octet_length(v_full) <= 7900 then
      v_payload := v_full;
    else
      v_payload := json_build_object(
        'companyId', v_company,
        'table', tg_table_name,
        'type', tg_op,
        'recordId', v_id,
        'truncated', true
      )::text;
    end if;
    begin
      perform pg_notify('valueor_events', v_payload);
    exception
      when others then
        null;
    end;
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

do $$
declare
  v_table text;
begin
  foreach v_table in array array[
    'notifications',
    'customers',
    'conversations',
    'conversation_messages',
    'channel_sessions',
    'agent_presence',
    'leads',
    'lead_stages',
    'opportunities',
    'opportunity_history',
    'opportunity_stages',
    'scheduling_bookings',
    'invoices',
    'entity_activities'
  ]
  loop
    if to_regclass('public.' || v_table) is not null then
      execute format('drop trigger if exists valueor_realtime_notify on public.%I', v_table);
      execute format(
        'create trigger valueor_realtime_notify after insert or update or delete on public.%I for each row execute function app_runtime.notify_company_change()',
        v_table
      );
    end if;
  end loop;
end;
$$;
