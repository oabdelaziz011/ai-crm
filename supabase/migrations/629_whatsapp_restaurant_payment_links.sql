-- 624 — WhatsApp restaurant payment links reuse the existing order and payment lifecycle.
-- Stripe webhooks can settle restaurant attempts. Social payment configuration matches confirm rules.
-- Payment-link templates are catalogued only; Meta approval is never assumed.

do $$
declare
  v_def text;
begin
  v_def := pg_get_functiondef('public.restaurant_payment_apply_webhook_core'::regproc);
  if position('paymob'', ''sandbox'', ''stripe' in v_def) = 0 then
    v_def := replace(
      v_def,
      'if v_provider not in (''paymob'', ''sandbox'') then',
      'if v_provider not in (''paymob'', ''sandbox'', ''stripe'') then'
    );
    execute v_def;
  end if;

  v_def := pg_get_functiondef('public.restaurant_payment_account_save'::regproc);
  if position('stripe' in v_def) = 0 and position('paymob'', ''sandbox' in v_def) > 0 then
    v_def := replace(v_def, '''paymob'', ''sandbox''', '''paymob'', ''sandbox'', ''stripe''');
    execute v_def;
  end if;
end;
$$;

create or replace function public.restaurant_social_payment_configuration(p_conversation_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public', 'internal'
as $$
declare
  v_context public.restaurant_social_order_contexts;
  v_cod boolean := false;
  v_online boolean := false;
  v_merchant boolean := false;
  v_module boolean := false;
begin
  if coalesce(auth.role(), '') <> 'service_role'
     and current_user not in ('postgres', 'supabase_admin') then
    raise exception 'restaurant_social_forbidden';
  end if;
  select * into v_context
  from public.restaurant_social_order_contexts
  where conversation_id = p_conversation_id;
  if v_context.conversation_id is null then
    raise exception 'conversation_forbidden';
  end if;

  if v_context.branch_id is not null then
    select coalesce(bs.cod_enabled, false), coalesce(bs.online_payment_enabled, false)
      into v_cod, v_online
    from public.restaurant_branch_settings bs
    where bs.branch_id = v_context.branch_id
      and bs.company_id = v_context.company_id;
  end if;
  v_merchant := internal.restaurant_merchant_verified(v_context.company_id);
  v_module := internal.company_payment_module_enabled(v_context.company_id, 'restaurant');

  return jsonb_build_object(
    'cashEnabled', coalesce(v_cod, false),
    'onlinePaymentEnabled', coalesce(v_online, false) and v_merchant and v_module,
    'merchantVerified', v_merchant,
    'onlineUnavailableReason', case
      when not coalesce(v_online, false) then 'online_payment_disabled'
      when not v_module then 'restaurant_online_disabled'
      when not v_merchant then 'merchant_account_missing'
      else null
    end
  );
end;
$$;

revoke all on function public.restaurant_social_payment_configuration(uuid) from public, anon, authenticated;
grant execute on function public.restaurant_social_payment_configuration(uuid) to service_role;

insert into public.whatsapp_master_templates (
  purpose_key, language_code, meta_template_name, category, meta_body, local_body, variable_keys,
  version, status, library_category, display_name, module_key
)
values
  (
    'restaurant_customer_payment_link', 'en_US', 'valueor_restaurant_customer_payment_link', 'UTILITY',
    'Your restaurant order {{1}} is ready for payment. Amount {{2}}. Please complete payment using the secure link {{3}}. Your order will be confirmed once payment is successfully verified.',
    'Your restaurant order {{1}} is ready for payment. Amount {{2}}. Please complete payment using the secure link {{3}}. Your order will be confirmed once payment is successfully verified.',
    array['orderNumber','totalAmount','paymentUrl'], 1, 'active', 'payment', 'Restaurant payment link', 'restaurants'
  ),
  (
    'restaurant_customer_payment_link', 'ar', 'valueor_restaurant_customer_payment_link', 'UTILITY',
    'طلب المطعم {{1}} جاهز للدفع. المبلغ {{2}}. يرجى إكمال الدفع عبر الرابط الآمن {{3}}. سيتم تأكيد الطلب بعد التحقق من الدفع.',
    'طلب المطعم {{1}} جاهز للدفع. المبلغ {{2}}. يرجى إكمال الدفع عبر الرابط الآمن {{3}}. سيتم تأكيد الطلب بعد التحقق من الدفع.',
    array['orderNumber','totalAmount','paymentUrl'], 1, 'active', 'payment', 'Restaurant payment link', 'restaurants'
  ),
  (
    'restaurant_customer_payment_link', 'de', 'valueor_restaurant_customer_payment_link', 'UTILITY',
    'Ihre Restaurantbestellung {{1}} ist zur Zahlung bereit. Betrag {{2}}. Bitte zahlen Sie über den sicheren Link {{3}}. Die Bestellung wird erst nach erfolgreicher Zahlungsprüfung bestätigt.',
    'Ihre Restaurantbestellung {{1}} ist zur Zahlung bereit. Betrag {{2}}. Bitte zahlen Sie über den sicheren Link {{3}}. Die Bestellung wird erst nach erfolgreicher Zahlungsprüfung bestätigt.',
    array['orderNumber','totalAmount','paymentUrl'], 1, 'active', 'payment', 'Restaurant payment link', 'restaurants'
  ),
  (
    'restaurant_customer_payment_failed', 'en_US', 'valueor_restaurant_customer_payment_failed', 'UTILITY',
    'Payment for restaurant order {{1}} was not completed. The order is still unpaid. Reply here if you want a new payment link.',
    'Payment for restaurant order {{1}} was not completed. The order is still unpaid. Reply here if you want a new payment link.',
    array['orderNumber'], 1, 'active', 'payment', 'Restaurant payment failed', 'restaurants'
  ),
  (
    'restaurant_customer_payment_failed', 'ar', 'valueor_restaurant_customer_payment_failed', 'UTILITY',
    'لم يكتمل دفع طلب المطعم {{1}}. الطلب ما زال غير مدفوع. يمكنك الرد هنا إذا أردت رابط دفع جديد.',
    'لم يكتمل دفع طلب المطعم {{1}}. الطلب ما زال غير مدفوع. يمكنك الرد هنا إذا أردت رابط دفع جديد.',
    array['orderNumber'], 1, 'active', 'payment', 'Restaurant payment failed', 'restaurants'
  ),
  (
    'restaurant_customer_payment_failed', 'de', 'valueor_restaurant_customer_payment_failed', 'UTILITY',
    'Die Zahlung für Restaurantbestellung {{1}} wurde nicht abgeschlossen. Die Bestellung ist weiterhin unbezahlt. Antworten Sie hier, wenn Sie einen neuen Zahlungslink möchten.',
    'Die Zahlung für Restaurantbestellung {{1}} wurde nicht abgeschlossen. Die Bestellung ist weiterhin unbezahlt. Antworten Sie hier, wenn Sie einen neuen Zahlungslink möchten.',
    array['orderNumber'], 1, 'active', 'payment', 'Restaurant payment failed', 'restaurants'
  )
on conflict (purpose_key, language_code, version) do nothing;
