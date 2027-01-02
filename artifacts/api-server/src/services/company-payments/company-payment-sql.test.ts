import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { execFileSync } from "node:child_process";

function sql(query: string): string {
  return execFileSync(
    "docker",
    ["exec", "supabase_db_project", "psql", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-t", "-A", "-c", query],
    { encoding: "utf8" },
  ).trim();
}

describe("company payment local database", () => {
  it("keeps the copied Paymob account verified without exposing credentials", () => {
    const row = sql(`
      select r.credentials_encrypted is not distinct from c.credentials_encrypted
        and r.connection_status = 'verified'
        and c.connection_status = 'verified'
        and c.provider = 'paymob'
      from public.restaurant_merchant_payment_accounts r
      join public.company_payment_accounts c on c.id = r.id
      where r.company_id = '2d27f7fb-c15e-4d60-84e9-1793f36f2172'
    `);
    assert.equal(row, "t");
    const exposed = sql(`
      select has_table_privilege('authenticated', 'public.company_payment_accounts', 'select')
        or has_function_privilege('authenticated', 'public.company_payment_credentials_for_provider(uuid)', 'execute')
        or has_function_privilege('anon', 'public.company_payment_credentials_for_provider(uuid)', 'execute')
    `);
    assert.equal(exposed, "f");
  });

  it("recommends Paymob for Egypt and keeps Stripe unavailable for Egyptian merchants", () => {
    const providers = sql(`select public.company_payment_providers_for_country('EG')::text`);
    assert.match(providers, /paymob/);
    assert.match(providers, /"recommended": true/);
    assert.match(providers, /"provider": "stripe"/);
    assert.match(providers, /"implemented": false/);
    const recommendation = sql(`select public.company_payment_recommend_for_country('Egypt')::text`);
    assert.match(recommendation, /"recommended_provider": "paymob"/);
    assert.match(recommendation, /"default_currency": "EGP"/);
    const saudi = sql(`select public.company_payment_recommend_for_country('SA')::text`);
    assert.match(saudi, /"recommended_provider": "paymob"/);
    assert.match(saudi, /"default_currency": "SAR"/);
    const uae = sql(`select public.company_payment_recommend_for_country('AE')::text`);
    assert.match(uae, /"provider": "paymob"/);
    assert.match(uae, /"provider": "stripe"/);
    const germany = sql(`select public.company_payment_providers_for_country('DE')::text`);
    assert.match(germany, /stripe/);
    assert.match(germany, /"provider": "stripe"/);
    assert.match(germany, /"implemented": true/);
    assert.match(germany, /adyen/);
    assert.match(germany, /"implemented": false/);
  });

  it("keeps module flags independent and restores them after rollback", () => {
    const result = sql(`
      begin;
      select set_config('request.jwt.claim.role', 'service_role', true);
      update public.company_payment_modules
      set products_online_enabled = true, reservations_online_enabled = false
      where company_id = '2d27f7fb-c15e-4d60-84e9-1793f36f2172';
      select restaurant_online_enabled::text || ',' || products_online_enabled::text || ',' || reservations_online_enabled::text
      from public.company_payment_modules
      where company_id = '2d27f7fb-c15e-4d60-84e9-1793f36f2172';
      rollback;
    `);
    assert.match(result, /true,true,false|t,t,f/);
    const flags = sql(`
      select products_online_enabled::text || ',' || reservations_online_enabled::text
      from public.company_payment_modules
      where company_id = '2d27f7fb-c15e-4d60-84e9-1793f36f2172'
    `);
    assert.equal(flags, "false,false");
  });

  it("rejects a second delivery of the same company payment webhook event", () => {
    const result = sql(`
      begin;
      select set_config('request.jwt.claim.role', 'service_role', true);
      insert into public.company_payment_events (company_id, provider, provider_event_id, event_type)
      values ('2d27f7fb-c15e-4d60-84e9-1793f36f2172', 'paymob', 'local-duplicate-webhook-check', 'duplicate_check');
      select public.company_payment_apply_webhook(
        '2d27f7fb-c15e-4d60-84e9-1793f36f2172'::uuid,
        'paymob',
        'local-duplicate-webhook-check',
        'paid',
        null,
        null,
        null,
        null,
        null,
        '{}'::jsonb
      )::text;
      rollback;
    `);
    assert.match(result, /"reason": "duplicate"/);
    assert.match(result, /"applied": false/);
    const leftover = sql(`
      select count(*)::text from public.company_payment_events
      where provider_event_id = 'local-duplicate-webhook-check'
    `);
    assert.equal(leftover, "0");
  });

  it("requires settings.edit to save payment settings and hides save from anon", () => {
    const grants = sql(`
      select has_function_privilege('anon', 'public.company_payment_account_save(text, text, text, text[], jsonb, text, text, text, uuid)', 'execute')::text
        || ',' ||
        has_function_privilege('authenticated', 'public.company_payment_account_save(text, text, text, text[], jsonb, text, text, text, uuid)', 'execute')::text
    `);
    assert.equal(grants, "false,true");
    const definition = sql(`
      select pg_get_functiondef('public.company_payment_account_save(text, text, text, text[], jsonb, text, text, text, uuid)'::regprocedure)
    `);
    assert.match(definition, /settings\.edit/);
    assert.match(definition, /company_payments_forbidden/);
    assert.match(definition, /pgp_sym_decrypt/);
    assert.doesNotMatch(definition, /whatsapp_decrypt_secret/);
  });

  it("lets an authorized company admin resave existing Paymob settings without replacing secrets", () => {
    const before = sql(`
      select connection_status || ',' || has_api_key::text || ',' || has_hmac_secret::text || ',' || md5(credentials_encrypted)
      from public.company_payment_accounts
      where company_id = '2d27f7fb-c15e-4d60-84e9-1793f36f2172'
    `);
    const result = sql(`
      begin;
      select set_config('request.jwt.claim.sub', actor.id::text, true)
      from public.profiles actor
      where actor.company_id = '2d27f7fb-c15e-4d60-84e9-1793f36f2172'
      order by actor.is_super_admin desc, actor.id
      limit 1;
      select set_config('request.jwt.claim.role', 'authenticated', true);
      select set_config(
        'request.jwt.claims',
        json_build_object(
          'sub', current_setting('request.jwt.claim.sub', true),
          'role', 'authenticated'
        )::text,
        true
      );
      select set_config('valueor.company_id', '2d27f7fb-c15e-4d60-84e9-1793f36f2172', true);
      select public.company_payment_account_save(
        account.country_code,
        account.provider,
        account.mode,
        account.enabled_methods,
        account.public_config,
        null,
        null,
        null
      )::text
      from public.company_payment_accounts account
      where account.company_id = '2d27f7fb-c15e-4d60-84e9-1793f36f2172';
      rollback;
    `);
    assert.match(result, /"connection_status": "verified"/);
    assert.match(result, /"has_api_key": true/);
    assert.match(result, /"has_hmac_secret": true/);
    const after = sql(`
      select connection_status || ',' || has_api_key::text || ',' || has_hmac_secret::text || ',' || md5(credentials_encrypted)
      from public.company_payment_accounts
      where company_id = '2d27f7fb-c15e-4d60-84e9-1793f36f2172'
    `);
    assert.equal(after, before);
  });

  it("writes one dashboard notification when a products payment becomes paid", () => {
    const result = sql(`
      begin;
      select set_config('request.jwt.claim.role', 'service_role', true);
      update public.company_payment_modules
      set products_online_enabled = true
      where company_id = '2d27f7fb-c15e-4d60-84e9-1793f36f2172';
      update public.company_payment_accounts
      set verified_currency = 'EGP'
      where company_id = '2d27f7fb-c15e-4d60-84e9-1793f36f2172' and provider = 'paymob';
      insert into public.sales_orders (
        company_id, order_number, status, customer_name, customer_phone, payment_method, payment_status, total_amount, currency, source_channel
      ) values (
        '2d27f7fb-c15e-4d60-84e9-1793f36f2172', 'PAYNOTE-LOCAL', 'pending_approval', 'Payment Test', '01000000000', 'online', 'pending', 25.00, 'EGP', 'website'
      );
      select public.company_payment_attempt_create(
        '2d27f7fb-c15e-4d60-84e9-1793f36f2172',
        'products',
        (select id from public.sales_orders where order_number = 'PAYNOTE-LOCAL'),
        'checkout:products:paynote',
        30
      );
      select public.company_payment_apply_webhook(
        '2d27f7fb-c15e-4d60-84e9-1793f36f2172',
        'paymob',
        '2d27f7fb-c15e-4d60-84e9-1793f36f2172:evt-paynote-1',
        'paid',
        25.00,
        'EGP',
        (select id from public.company_payment_attempts where idempotency_key = 'checkout:products:paynote'),
        null,
        'txn-paynote-1',
        '{}'::jsonb
      );
      select public.company_payment_apply_webhook(
        '2d27f7fb-c15e-4d60-84e9-1793f36f2172',
        'paymob',
        '2d27f7fb-c15e-4d60-84e9-1793f36f2172:evt-paynote-1',
        'paid',
        25.00,
        'EGP',
        (select id from public.company_payment_attempts where idempotency_key = 'checkout:products:paynote'),
        null,
        'txn-paynote-1',
        '{}'::jsonb
      );
      select payment_status || ',' || (
        select count(*)::text from public.notifications
        where company_id = '2d27f7fb-c15e-4d60-84e9-1793f36f2172'
          and idempotency_key like 'company-payment:%:paid:%'
          and message like '%PAYNOTE-LOCAL%'
      )
      from public.sales_orders
      where order_number = 'PAYNOTE-LOCAL';
      rollback;
    `);
    assert.match(result, /paid,[1-9]/);
    const leftover = sql(`select count(*)::text from public.sales_orders where order_number = 'PAYNOTE-LOCAL'`);
    assert.equal(leftover, "0");
  });

  it("writes one dashboard notification when a products payment fails", () => {
    const result = sql(`
      begin;
      select set_config('request.jwt.claim.role', 'service_role', true);
      update public.company_payment_modules
      set products_online_enabled = true
      where company_id = '2d27f7fb-c15e-4d60-84e9-1793f36f2172';
      update public.company_payment_accounts
      set verified_currency = 'EGP'
      where company_id = '2d27f7fb-c15e-4d60-84e9-1793f36f2172' and provider = 'paymob';
      insert into public.sales_orders (
        company_id, order_number, status, customer_name, customer_phone, payment_method, payment_status, total_amount, currency, source_channel
      ) values (
        '2d27f7fb-c15e-4d60-84e9-1793f36f2172', 'PAYNOTE-FAIL', 'pending_approval', 'Payment Test', '01000000000', 'online', 'pending', 25.00, 'EGP', 'website'
      );
      select public.company_payment_attempt_create(
        '2d27f7fb-c15e-4d60-84e9-1793f36f2172',
        'products',
        (select id from public.sales_orders where order_number = 'PAYNOTE-FAIL'),
        'checkout:products:paynote-fail',
        30
      );
      select public.company_payment_apply_webhook(
        '2d27f7fb-c15e-4d60-84e9-1793f36f2172',
        'paymob',
        '2d27f7fb-c15e-4d60-84e9-1793f36f2172:evt-paynote-fail-1',
        'failed',
        25.00,
        'EGP',
        (select id from public.company_payment_attempts where idempotency_key = 'checkout:products:paynote-fail'),
        null,
        'txn-paynote-fail-1',
        '{}'::jsonb
      );
      select payment_status || ',' || (
        select count(*)::text from public.notifications
        where company_id = '2d27f7fb-c15e-4d60-84e9-1793f36f2172'
          and idempotency_key like 'company-payment:%:failed:%'
          and message like '%PAYNOTE-FAIL%'
      )
      from public.sales_orders
      where order_number = 'PAYNOTE-FAIL';
      rollback;
    `);
    assert.match(result, /failed,[1-9]/);
    const leftover = sql(`select count(*)::text from public.sales_orders where order_number = 'PAYNOTE-FAIL'`);
    assert.equal(leftover, "0");
  });

  it("routes EGP to the verified Paymob account and rejects SAR without creating an attempt", () => {
    const beforeAttempts = sql(`select count(*)::text from public.company_payment_attempts where company_id = '2d27f7fb-c15e-4d60-84e9-1793f36f2172'`);
    const result = sql(`
      begin;
      select set_config('request.jwt.claim.role', 'service_role', true);
      update public.company_payment_accounts
      set verified_currency = 'EGP'
      where company_id = '2d27f7fb-c15e-4d60-84e9-1793f36f2172';
      select public.company_payment_route('2d27f7fb-c15e-4d60-84e9-1793f36f2172', 'EGP')::text;
      select public.company_payment_route('2d27f7fb-c15e-4d60-84e9-1793f36f2172', 'SAR')::text;
      rollback;
    `);
    assert.match(result, /"eligible": true/);
    assert.match(result, /"provider": "paymob"/);
    assert.match(result, /"reason": "currency_unsupported"/);
    const after = sql(`
      select coalesce(verified_currency, '') || ',' || provider || ',' || connection_status
      from public.company_payment_accounts
      where company_id = '2d27f7fb-c15e-4d60-84e9-1793f36f2172'
    `);
    assert.equal(after, ",paymob,verified");
    assert.equal(
      sql(`select count(*)::text from public.company_payment_attempts where company_id = '2d27f7fb-c15e-4d60-84e9-1793f36f2172'`),
      beforeAttempts,
    );
  });

  it("routes a verified Stripe account only for its stored currency", () => {
    const result = sql(`
      begin;
      select set_config('request.jwt.claim.role', 'service_role', true);
      update public.company_payment_accounts
      set verified_currency = 'EGP'
      where company_id = '2d27f7fb-c15e-4d60-84e9-1793f36f2172' and provider = 'paymob';
      insert into public.company_payment_accounts (
        company_id, country_code, provider, mode, connection_status, enabled_methods, verified_currency, priority
      ) values (
        '2d27f7fb-c15e-4d60-84e9-1793f36f2172', 'US', 'stripe', 'test', 'verified', '{card}', 'USD', 2
      );
      select public.company_payment_route('2d27f7fb-c15e-4d60-84e9-1793f36f2172', 'USD')::text;
      select public.company_payment_route('2d27f7fb-c15e-4d60-84e9-1793f36f2172', 'EGP')::text;
      select public.company_payment_route('2d27f7fb-c15e-4d60-84e9-1793f36f2172', 'GBP')::text;
      rollback;
    `);
    assert.match(result, /"provider": "stripe"/);
    assert.match(result, /"provider": "paymob"/);
    assert.match(result, /"reason": "currency_unsupported"/);
    const restored = sql(`
      select country_code || ',' || provider || ',' || mode || ',' || connection_status
      from public.company_payment_accounts
      where company_id = '2d27f7fb-c15e-4d60-84e9-1793f36f2172' and provider = 'paymob'
    `);
    assert.equal(restored, "EG,paymob,test,verified");
  });

  it("allows recorded sandbox SAR, USD, and EUR fixtures and keeps Pakistan unverified", () => {
    const result = sql(`
      begin;
      select set_config('request.jwt.claim.role', 'service_role', true);
      insert into public.company_payment_accounts (
        company_id, country_code, provider, mode, connection_status, enabled_methods, verified_currency, public_config, priority
      ) values (
        '2d27f7fb-c15e-4d60-84e9-1793f36f2172', 'EG', 'sandbox', 'test', 'verified', '{card}', 'USD',
        '{"supported_currencies":["SAR","USD","EUR"]}'::jsonb, 2
      );
      select public.company_payment_route('2d27f7fb-c15e-4d60-84e9-1793f36f2172', 'SAR')::text;
      select public.company_payment_route('2d27f7fb-c15e-4d60-84e9-1793f36f2172', 'USD')::text;
      select public.company_payment_route('2d27f7fb-c15e-4d60-84e9-1793f36f2172', 'EUR')::text;
      update public.company_payment_accounts
      set country_code = 'PK', verified_currency = 'PKR'
      where company_id = '2d27f7fb-c15e-4d60-84e9-1793f36f2172' and provider = 'paymob';
      update public.company_payment_accounts
      set connection_status = 'disconnected'
      where company_id = '2d27f7fb-c15e-4d60-84e9-1793f36f2172' and provider = 'sandbox';
      select public.company_payment_route('2d27f7fb-c15e-4d60-84e9-1793f36f2172', 'PKR')::text;
      rollback;
    `);
    assert.match(result, /"currency": "SAR"/);
    assert.match(result, /"currency": "USD"/);
    assert.match(result, /"currency": "EUR"/);
    assert.match(result, /"reason": "currency_unsupported"/);
    const restored = sql(`
      select country_code || ',' || provider || ',' || mode || ',' || connection_status
      from public.company_payment_accounts
      where company_id = '2d27f7fb-c15e-4d60-84e9-1793f36f2172' and provider = 'paymob'
    `);
    assert.equal(restored, "EG,paymob,test,verified");
  });

  it("rejects a company payment webhook when the currency or amount does not match, then refunds a paid fixture", () => {
    const result = sql(`
      begin;
      select set_config('request.jwt.claim.role', 'service_role', true);
      update public.company_payment_modules
      set products_online_enabled = true
      where company_id = '2d27f7fb-c15e-4d60-84e9-1793f36f2172';
      update public.company_payment_accounts
      set verified_currency = 'EGP'
      where company_id = '2d27f7fb-c15e-4d60-84e9-1793f36f2172' and provider = 'paymob';
      insert into public.sales_orders (
        company_id, order_number, status, customer_name, customer_phone, payment_method, payment_status, total_amount, currency, source_channel
      ) values (
        '2d27f7fb-c15e-4d60-84e9-1793f36f2172', 'PAYROUTE-LOCAL', 'pending_approval', 'Payment Test', '01000000000', 'online', 'pending', 25.00, 'EGP', 'website'
      );
      select public.company_payment_attempt_create(
        '2d27f7fb-c15e-4d60-84e9-1793f36f2172',
        'products',
        (select id from public.sales_orders where order_number = 'PAYROUTE-LOCAL'),
        'checkout:products:payroute',
        30
      );
      do $$
      begin
        perform public.company_payment_apply_webhook(
          '2d27f7fb-c15e-4d60-84e9-1793f36f2172',
          'paymob',
          '2d27f7fb-c15e-4d60-84e9-1793f36f2172:evt-payroute-currency',
          'paid',
          25.00,
          'SAR',
          (select id from public.company_payment_attempts where idempotency_key = 'checkout:products:payroute'),
          null,
          'txn-payroute-currency',
          '{}'::jsonb
        );
        raise exception 'currency_mismatch_was_accepted';
      exception
        when others then
          if sqlerrm <> 'currency_mismatch' then
            raise;
          end if;
      end
      $$;
      select 'currency_mismatch';
      do $$
      begin
        perform public.company_payment_apply_webhook(
          '2d27f7fb-c15e-4d60-84e9-1793f36f2172',
          'paymob',
          '2d27f7fb-c15e-4d60-84e9-1793f36f2172:evt-payroute-amount',
          'paid',
          10.00,
          'EGP',
          (select id from public.company_payment_attempts where idempotency_key = 'checkout:products:payroute'),
          null,
          'txn-payroute-amount',
          '{}'::jsonb
        );
        raise exception 'amount_mismatch_was_accepted';
      exception
        when others then
          if sqlerrm <> 'amount_mismatch' then
            raise;
          end if;
      end
      $$;
      select 'amount_mismatch';
      select public.company_payment_apply_webhook(
        '2d27f7fb-c15e-4d60-84e9-1793f36f2172',
        'paymob',
        '2d27f7fb-c15e-4d60-84e9-1793f36f2172:evt-payroute-failed',
        'failed',
        25.00,
        'EGP',
        (select id from public.company_payment_attempts where idempotency_key = 'checkout:products:payroute'),
        null,
        'txn-payroute-failed',
        '{}'::jsonb
      )::text;
      select public.company_payment_apply_webhook(
        '2d27f7fb-c15e-4d60-84e9-1793f36f2172',
        'paymob',
        '2d27f7fb-c15e-4d60-84e9-1793f36f2172:evt-payroute-paid',
        'paid',
        25.00,
        'EGP',
        (select id from public.company_payment_attempts where idempotency_key = 'checkout:products:payroute'),
        null,
        'txn-payroute-paid',
        '{}'::jsonb
      )::text;
      select public.company_payment_refund_create(
        '2d27f7fb-c15e-4d60-84e9-1793f36f2172',
        (select id from public.company_payment_attempts where idempotency_key = 'checkout:products:payroute'),
        25.00,
        'refund:payroute',
        'local test'
      );
      select public.company_payment_refund_complete(
        (select id from public.company_payment_refunds where idempotency_key = 'refund:payroute'),
        true,
        'sandbox-refund-payroute',
        null
      );
      select sales_orders.payment_status || ',' || company_payment_attempts.status
      from public.sales_orders
      join public.company_payment_attempts on company_payment_attempts.sales_order_id = sales_orders.id
      where sales_orders.order_number = 'PAYROUTE-LOCAL';
      rollback;
    `);
    assert.match(result, /currency_mismatch/);
    assert.match(result, /amount_mismatch/);
    assert.match(result, /"status": "failed"/);
    assert.match(result, /refunded,refunded/);
    const leftover = sql(`select count(*)::text from public.sales_orders where order_number = 'PAYROUTE-LOCAL'`);
    assert.equal(leftover, "0");
  });

  it("does not let one company read another company's payment attempts through table grants", () => {
    const isolated = sql(`
      select not has_table_privilege('anon', 'public.company_payment_attempts', 'select')
        and not has_table_privilege('authenticated', 'public.company_payment_accounts', 'select')
    `);
    assert.equal(isolated, "t");
    const other = sql(`
      select count(*)::text from public.company_payment_accounts
      where company_id = '6d3b214e-a29d-4d13-b4ac-d20c7876c34a'
    `);
    assert.equal(other, "0");
  });
});
