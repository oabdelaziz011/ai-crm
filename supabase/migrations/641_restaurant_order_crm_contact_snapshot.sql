-- Copy the confirmed order contact and delivery address onto the linked CRM customer.
-- WhatsApp identity matching stays unchanged. A typed guest phone still does not
-- select a different customer.

create or replace function internal.restaurant_crm_link_order_customer(
  p_company_id uuid,
  p_order_id uuid,
  p_customer_id uuid,
  p_conversation_id uuid,
  p_lead_id uuid,
  p_source_channel text
)
returns jsonb
language plpgsql
security definer
set search_path = public, internal
as $$
declare
  v_order public.restaurant_orders;
  v_lead public.leads;
  v_converted boolean := false;
  v_phone text;
  v_name text;
  v_address text;
begin
  select * into v_order
  from public.restaurant_orders
  where id = p_order_id
    and company_id = p_company_id
  for update;
  if v_order.id is null then
    raise exception 'order_not_found';
  end if;

  if v_order.customer_id is not null and v_order.customer_id is distinct from p_customer_id then
    return jsonb_build_object(
      'linked', false,
      'reason', 'order_customer_conflict',
      'customerId', v_order.customer_id,
      'orderId', v_order.id
    );
  end if;

  if not exists (
    select 1 from public.customers c
    where c.id = p_customer_id and c.company_id = p_company_id
  ) then
    return jsonb_build_object('linked', false, 'reason', 'customer_company_mismatch', 'customerId', null);
  end if;

  update public.restaurant_orders
  set customer_id = p_customer_id
  where id = v_order.id
    and company_id = p_company_id
    and customer_id is null;

  if v_order.cart_id is not null then
    update public.restaurant_carts
    set customer_id = p_customer_id
    where id = v_order.cart_id
      and company_id = p_company_id
      and customer_id is null;
  end if;

  v_phone := nullif(btrim(coalesce(v_order.guest_contact->>'phone', '')), '');
  v_name := nullif(btrim(coalesce(v_order.guest_contact->>'name', '')), '');
  v_address := nullif(btrim(concat_ws(', ',
    nullif(btrim(coalesce(v_order.delivery_address_snapshot->>'line1', '')), ''),
    nullif(btrim(coalesce(v_order.delivery_address_snapshot->>'city', '')), '')
  )), '');
  if v_address = 'map_pin' then
    v_address := null;
  end if;

  update public.customers
  set
    name = case
      when v_name is not null and (nullif(btrim(name), '') is null or name in ('Channel customer', 'Website customer'))
        then left(v_name, 200)
      else name
    end,
    phone = coalesce(nullif(btrim(phone), ''), left(v_phone, 40)),
    delivery_address = coalesce(v_address, delivery_address),
    updated_at = now()
  where id = p_customer_id
    and company_id = p_company_id;

  if p_conversation_id is not null then
    update public.conversations
    set customer_id = coalesce(customer_id, p_customer_id),
        metadata = coalesce(metadata, '{}'::jsonb)
          || jsonb_build_object(
            'trustedChannelCustomerId', p_customer_id::text,
            'restaurantOrderCustomerId', p_customer_id::text,
            'restaurantOrderSourceChannel', p_source_channel
          )
    where id = p_conversation_id
      and company_id = p_company_id
      and deleted_at is null
      and (customer_id is null or customer_id = p_customer_id);
  end if;

  if p_lead_id is not null then
    select * into v_lead
    from public.leads
    where id = p_lead_id
      and company_id = p_company_id
      and deleted_at is null
    for update;

    if v_lead.id is not null then
      if v_lead.customer_id is not null and v_lead.customer_id is distinct from p_customer_id then
        return jsonb_build_object(
          'linked', true,
          'customerId', p_customer_id,
          'orderId', v_order.id,
          'leadId', v_lead.id,
          'leadConverted', false,
          'reason', 'lead_customer_conflict'
        );
      end if;

      update public.leads
      set customer_id = p_customer_id,
          lifecycle_status = 'converted',
          converted_at = coalesce(converted_at, now()),
          conversation_id = coalesce(conversation_id, p_conversation_id),
          updated_at = now()
      where id = v_lead.id
        and company_id = p_company_id;

      if v_lead.lifecycle_status is distinct from 'converted' or v_lead.customer_id is null then
        insert into public.lead_conversion_history (
          company_id, lead_id, customer_id, converted_by, preserved_payload
        ) values (
          p_company_id,
          v_lead.id,
          p_customer_id,
          null,
          jsonb_build_object(
            'source', 'restaurant_order',
            'orderId', v_order.id,
            'conversationId', p_conversation_id,
            'sourceChannel', p_source_channel,
            'previousLifecycle', v_lead.lifecycle_status
          )
        );
        insert into public.lead_history (
          company_id, lead_id, field_name, previous_value, new_value, change_action, actor_user_id
        ) values (
          p_company_id,
          v_lead.id,
          'lifecycle_status',
          v_lead.lifecycle_status,
          'converted',
          'restaurant_order_convert',
          null
        );
        v_converted := true;
      end if;
    end if;
  end if;

  return jsonb_build_object(
    'linked', true,
    'customerId', p_customer_id,
    'orderId', v_order.id,
    'leadId', p_lead_id,
    'leadConverted', v_converted,
    'conversationId', p_conversation_id,
    'sourceChannel', p_source_channel
  );
end;
$$;

revoke all on function internal.restaurant_crm_link_order_customer(uuid, uuid, uuid, uuid, uuid, text) from public, anon, authenticated;
