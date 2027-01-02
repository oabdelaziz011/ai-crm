import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { execFileSync } from "node:child_process";

const COMPANY = "2d27f7fb-c15e-4d60-84e9-1793f36f2172";

function sql(query: string): string {
  return execFileSync(
    "docker",
    ["exec", "supabase_db_project", "psql", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-t", "-A", "-c", query],
    { encoding: "utf8" },
  ).trim();
}

describe("company payment multi-provider accounts", () => {
  it("keeps Paymob connected when a Stripe fixture is inserted and rolled back", () => {
    const before = sql(`
      select id::text || ',' || md5(credentials_encrypted) || ',' || octet_length(credentials_encrypted)::text
      from public.company_payment_accounts
      where company_id = '${COMPANY}' and provider = 'paymob'
    `);
    const result = sql(`
      begin;
      insert into public.company_payment_accounts (
        company_id, country_code, provider, mode, connection_status, enabled_methods, verified_currency, priority
      ) values (
        '${COMPANY}', 'US', 'stripe', 'test', 'verified', '{card}', 'USD', 2
      );
      select count(*)::text || ',' || string_agg(provider, ',' order by priority)
      from public.company_payment_accounts
      where company_id = '${COMPANY}' and connection_status = 'verified';
      rollback;
    `);
    assert.match(result, /2,paymob,stripe/);
    const after = sql(`
      select id::text || ',' || md5(credentials_encrypted) || ',' || octet_length(credentials_encrypted)::text || ',' || count(*) over ()::text
      from public.company_payment_accounts
      where company_id = '${COMPANY}' and provider = 'paymob'
    `);
    assert.equal(after, `${before},1`);
    assert.equal(
      sql(`select count(*)::text from public.company_payment_accounts where company_id = '${COMPANY}' and provider = 'stripe'`),
      "0",
    );
  });

  it("routes by currency and priority without creating an attempt for an unsupported currency", () => {
    const beforeAttempts = sql(`select count(*)::text from public.company_payment_attempts where company_id = '${COMPANY}'`);
    const result = sql(`
      begin;
      select set_config('request.jwt.claim.role', 'service_role', true);
      update public.company_payment_accounts
      set verified_currency = 'EGP', priority = 1
      where company_id = '${COMPANY}' and provider = 'paymob';
      insert into public.company_payment_accounts (
        company_id, country_code, provider, mode, connection_status, enabled_methods, verified_currency, priority
      ) values
        ('${COMPANY}', 'US', 'stripe', 'test', 'verified', '{card}', 'USD', 2),
        ('${COMPANY}', 'SA', 'sandbox', 'test', 'verified', '{card}', 'SAR', 3);
      update public.company_payment_accounts
      set public_config = '{"supported_currencies":["SAR","EUR"]}'::jsonb
      where company_id = '${COMPANY}' and provider = 'sandbox';
      select public.company_payment_route('${COMPANY}', 'EGP')::text;
      select public.company_payment_route('${COMPANY}', 'USD')::text;
      select public.company_payment_route('${COMPANY}', 'SAR')::text;
      select public.company_payment_route('${COMPANY}', 'EUR')::text;
      select public.company_payment_route('${COMPANY}', 'GBP')::text;
      update public.company_payment_accounts set priority = 1 where company_id = '${COMPANY}' and provider = 'stripe';
      update public.company_payment_accounts set priority = 2, verified_currency = 'USD' where company_id = '${COMPANY}' and provider = 'paymob';
      update public.company_payment_accounts set verified_currency = 'USD', country_code = 'US' where company_id = '${COMPANY}' and provider = 'stripe';
      select public.company_payment_route('${COMPANY}', 'USD')::text;
      rollback;
    `);
    assert.match(result, /"provider": "paymob"/);
    assert.match(result, /"provider": "stripe"/);
    assert.match(result, /"provider": "sandbox"/);
    assert.match(result, /"currency": "EUR"/);
    assert.match(result, /"reason": "currency_unsupported"/);
    assert.match(result, /"priority": 1/);
    assert.equal(
      sql(`select count(*)::text from public.company_payment_attempts where company_id = '${COMPANY}'`),
      beforeAttempts,
    );
  });

  it("does not let a Stripe webhook update a Paymob attempt, and ignores a duplicate event", () => {
    const result = sql(`
      begin;
      select set_config('request.jwt.claim.role', 'service_role', true);
      update public.company_payment_modules set products_online_enabled = true where company_id = '${COMPANY}';
      update public.company_payment_accounts set verified_currency = 'EGP' where company_id = '${COMPANY}' and provider = 'paymob';
      insert into public.sales_orders (
        company_id, order_number, status, customer_name, customer_phone, payment_method, payment_status, total_amount, currency, source_channel
      ) values (
        '${COMPANY}', 'PAYMULTI-LOCAL', 'pending_approval', 'Payment Test', '01000000000', 'online', 'pending', 25.00, 'EGP', 'website'
      );
      select public.company_payment_attempt_create(
        '${COMPANY}',
        'products',
        (select id from public.sales_orders where order_number = 'PAYMULTI-LOCAL'),
        'checkout:products:paymulti',
        30
      );
      select public.company_payment_apply_webhook(
        '${COMPANY}',
        'stripe',
        '${COMPANY}:evt-paymulti-stripe',
        'paid',
        25.00,
        'EGP',
        (select id from public.company_payment_attempts where idempotency_key = 'checkout:products:paymulti'),
        null,
        'txn-paymulti-stripe',
        '{}'::jsonb
      )::text;
      select status from public.company_payment_attempts where idempotency_key = 'checkout:products:paymulti';
      select public.company_payment_apply_webhook(
        '${COMPANY}',
        'paymob',
        '${COMPANY}:evt-paymulti-paymob',
        'paid',
        25.00,
        'EGP',
        (select id from public.company_payment_attempts where idempotency_key = 'checkout:products:paymulti'),
        null,
        'txn-paymulti-paymob',
        '{}'::jsonb
      )::text;
      select public.company_payment_apply_webhook(
        '${COMPANY}',
        'paymob',
        '${COMPANY}:evt-paymulti-paymob',
        'paid',
        25.00,
        'EGP',
        (select id from public.company_payment_attempts where idempotency_key = 'checkout:products:paymulti'),
        null,
        'txn-paymulti-paymob',
        '{}'::jsonb
      )::text;
      select amount::text || ',' || currency || ',' || provider || ',' || status
      from public.company_payment_attempts
      where idempotency_key = 'checkout:products:paymulti';
      rollback;
    `);
    assert.match(result, /"reason": "restaurant"/);
    assert.match(result, /pending/);
    assert.match(result, /"reason": "applied"/);
    assert.match(result, /"reason": "duplicate"/);
    assert.match(result, /25.00,EGP,paymob,paid/);
    assert.equal(sql(`select count(*)::text from public.sales_orders where order_number = 'PAYMULTI-LOCAL'`), "0");
  });

  it("keeps the other provider verified when one fixture is disconnected", () => {
    const result = sql(`
      begin;
      insert into public.company_payment_accounts (
        company_id, country_code, provider, mode, connection_status, enabled_methods, verified_currency, priority
      ) values (
        '${COMPANY}', 'US', 'stripe', 'test', 'verified', '{card}', 'USD', 2
      );
      update public.company_payment_accounts
      set connection_status = 'disconnected'
      where company_id = '${COMPANY}' and provider = 'stripe';
      select provider || ',' || connection_status
      from public.company_payment_accounts
      where company_id = '${COMPANY}'
      order by provider;
      rollback;
    `);
    assert.match(result, /paymob,verified/);
    assert.match(result, /stripe,disconnected/);
    assert.equal(
      sql(`select connection_status from public.company_payment_accounts where company_id = '${COMPANY}' and provider = 'paymob'`),
      "verified",
    );
  });
});
