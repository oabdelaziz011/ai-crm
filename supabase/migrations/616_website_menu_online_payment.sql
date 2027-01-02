-- Local website menu: expose whether a branch can take online payment.
-- Do not apply to production without explicit approval.

do $$
declare
  def text;
begin
  def := pg_get_functiondef('public.website_public_restaurant_menu(text,text,uuid)'::regprocedure);
  if position('onlinePaymentEnabled' in def) = 0 then
    def := replace(
      def,
      '''acceptingOrders'', bs.accepting_orders,',
      '''acceptingOrders'', bs.accepting_orders,
        ''onlinePaymentEnabled'', coalesce(bs.online_payment_enabled, false) and internal.restaurant_merchant_verified(v_company_id),'
    );
    execute def;
  end if;
end
$$;
