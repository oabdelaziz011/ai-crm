begin;
select set_config('request.jwt.claim.role', 'service_role', true);
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
update public.company_payment_modules
set products_online_enabled = true
where company_id = '2d27f7fb-c15e-4d60-84e9-1793f36f2172';
update public.company_payment_accounts
set verified_currency = 'EGP'
where company_id = '2d27f7fb-c15e-4d60-84e9-1793f36f2172' and provider = 'paymob';

insert into public.sales_orders (
  company_id, order_number, status, customer_name, customer_phone, payment_method, payment_status, total_amount, currency, source_channel
) values (
  '2d27f7fb-c15e-4d60-84e9-1793f36f2172', 'PAYTEST-LOCAL', 'pending_approval', 'Payment Test', '01000000000', 'online', 'pending', 25.00, 'EGP', 'website'
);

select public.company_payment_attempt_create(
  '2d27f7fb-c15e-4d60-84e9-1793f36f2172',
  'products',
  (select id from public.sales_orders where order_number = 'PAYTEST-LOCAL'),
  'checkout:products:paytest',
  30
);

select public.company_payment_attempt_create(
  '2d27f7fb-c15e-4d60-84e9-1793f36f2172',
  'products',
  (select id from public.sales_orders where order_number = 'PAYTEST-LOCAL'),
  'checkout:products:paytest',
  30
);

select count(*) as attempts from public.company_payment_attempts where idempotency_key = 'checkout:products:paytest';

select public.company_payment_apply_webhook(
  '2d27f7fb-c15e-4d60-84e9-1793f36f2172',
  'paymob',
  '2d27f7fb-c15e-4d60-84e9-1793f36f2172:evt-paytest-1',
  'paid',
  25.00,
  'EGP',
  (select id from public.company_payment_attempts where idempotency_key = 'checkout:products:paytest'),
  null,
  'txn-paytest-1',
  '{}'::jsonb
);

select public.company_payment_apply_webhook(
  '2d27f7fb-c15e-4d60-84e9-1793f36f2172',
  'paymob',
  '2d27f7fb-c15e-4d60-84e9-1793f36f2172:evt-paytest-1',
  'paid',
  25.00,
  'EGP',
  (select id from public.company_payment_attempts where idempotency_key = 'checkout:products:paytest'),
  null,
  'txn-paytest-1',
  '{}'::jsonb
);

select payment_status from public.sales_orders where order_number = 'PAYTEST-LOCAL';

select public.company_payment_refund_create(
  '2d27f7fb-c15e-4d60-84e9-1793f36f2172',
  (select id from public.company_payment_attempts where idempotency_key = 'checkout:products:paytest'),
  25.00,
  'refund:paytest',
  'local test'
);

select public.company_payment_refund_complete(
  (select id from public.company_payment_refunds where idempotency_key = 'refund:paytest'),
  true,
  'sandbox-refund-paytest',
  null
);

select status from public.company_payment_attempts where idempotency_key = 'checkout:products:paytest';

select public.restaurant_payment_apply_webhook(
  '2d27f7fb-c15e-4d60-84e9-1793f36f2172',
  'paymob',
  '2d27f7fb-c15e-4d60-84e9-1793f36f2172:evt-paytest-bridge',
  'processing',
  25.00,
  'EGP',
  (select id from public.company_payment_attempts where idempotency_key = 'checkout:products:paytest'),
  null,
  null,
  null,
  '{}'::jsonb
);

rollback;
select products_online_enabled from public.company_payment_modules where company_id = '2d27f7fb-c15e-4d60-84e9-1793f36f2172';
select count(*) from public.sales_orders where order_number = 'PAYTEST-LOCAL';
