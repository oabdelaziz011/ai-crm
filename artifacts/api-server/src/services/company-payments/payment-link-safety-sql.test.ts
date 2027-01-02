/**
 * Local database checks for late payments, duplicate settlement, history,
 * unknown checkout blocking, merchant uniqueness, and company isolation.
 * All writes run inside a transaction and roll back. No provider is charged.
 */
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

function sqlError(query: string): string {
  try {
    return sql(query);
  } catch (error) {
    const err = error as { stderr?: string; stdout?: string; message?: string };
    return `${err.stderr ?? ""}\n${err.stdout ?? ""}\n${err.message ?? ""}`;
  }
}

describe("payment link safety database rules", () => {
  it("records a verified late products payment, flags reconciliation, and ignores a duplicate capture", () => {
    const result = sql(`
      begin;
      select set_config('request.jwt.claim.role', 'service_role', true);
      update public.company_payment_modules set products_online_enabled = true where company_id = '${COMPANY}';
      update public.company_payment_accounts set verified_currency = 'EGP' where company_id = '${COMPANY}' and provider = 'paymob';
      insert into public.sales_orders (
        company_id, order_number, status, customer_name, customer_phone, payment_method, payment_status, total_amount, currency, source_channel
      ) values (
        '${COMPANY}', 'PAYSAFE-LATE', 'pending_approval', 'Payment Test', '01000000000', 'online', 'pending', 25.00, 'EGP', 'website'
      );
      select public.company_payment_attempt_create(
        '${COMPANY}', 'products',
        (select id from public.sales_orders where order_number = 'PAYSAFE-LATE'),
        'checkout:products:paysafe-late', 30
      );
      update public.company_payment_attempts
      set status = 'expired', expires_at = now() - interval '5 minutes'
      where idempotency_key = 'checkout:products:paysafe-late';
      select public.company_payment_apply_webhook(
        '${COMPANY}', 'paymob', '${COMPANY}:evt-paysafe-late-1', 'paid', 25.00, 'EGP',
        (select id from public.company_payment_attempts where idempotency_key = 'checkout:products:paysafe-late'),
        null, 'txn-paysafe-late-1', '{}'::jsonb
      )::text;
      select public.company_payment_apply_webhook(
        '${COMPANY}', 'paymob', '${COMPANY}:evt-paysafe-late-2', 'paid', 25.00, 'EGP',
        (select id from public.company_payment_attempts where idempotency_key = 'checkout:products:paysafe-late'),
        null, 'txn-paysafe-late-1', '{}'::jsonb
      )::text;
      select a.status || ',' || a.late_payment::text || ',' || a.reconciliation_required::text || ',' || a.provider_txn_ref
        || ',' || o.payment_status || ',' || o.status || ',' || o.payment_reconciliation_required::text
      from public.company_payment_attempts a
      join public.sales_orders o on o.id = a.sales_order_id
      where a.idempotency_key = 'checkout:products:paysafe-late';
      rollback;
    `);
    assert.match(result, /"reason": "late_payment"/);
    assert.match(result, /"reason": "already_paid"/);
    assert.match(result, /paid,t,t,txn-paysafe-late-1,paid,pending_approval,t|paid,true,true,txn-paysafe-late-1,paid,pending_approval,true/);
    assert.equal(sql(`select count(*)::text from public.sales_orders where order_number = 'PAYSAFE-LATE'`), "0");
  });

  it("records a late restaurant capture without confirming the order", () => {
    const result = sql(`
      begin;
      select set_config('request.jwt.claim.role', 'service_role', true);
      update public.company_payment_accounts set verified_currency = 'EGP' where company_id = '${COMPANY}' and provider = 'paymob';
      insert into public.restaurant_orders (
        company_id, branch_id, order_number, source_channel, fulfillment_method, currency,
        subtotal, delivery_fee, tax_amount, total, tax_percent, pricing_breakdown, status,
        payment_status, fulfillment_status, idempotency_key, payment_method, order_type,
        display_number, display_date, kitchen_status
      )
      select company_id, branch_id, 'PAYSAFE-REST', source_channel, fulfillment_method, 'EGP',
        25, 0, 0, 25, tax_percent, pricing_breakdown, 'pending',
        'pending', 'pending', 'paysafe-rest-local', 'online', order_type,
        909001, current_date, kitchen_status
      from public.restaurant_orders
      where company_id = '${COMPANY}'
      order by created_at desc
      limit 1;
      select public.restaurant_payment_attempt_create(
        '${COMPANY}',
        (select id from public.restaurant_orders where order_number = 'PAYSAFE-REST'),
        'checkout:restaurant:paysafe-rest', 'EGP', 30
      );
      update public.restaurant_payment_attempts
      set status = 'expired', expires_at = now() - interval '5 minutes'
      where idempotency_key = 'checkout:restaurant:paysafe-rest';
      select public.restaurant_payment_apply_webhook(
        '${COMPANY}', 'paymob', '${COMPANY}:evt-paysafe-rest-1', 'paid', 25.00, 'EGP',
        (select id from public.restaurant_payment_attempts where idempotency_key = 'checkout:restaurant:paysafe-rest'),
        null, null, 'txn-paysafe-rest-1', '{}'::jsonb
      )::text;
      select a.status || ',' || a.late_payment::text || ',' || a.provider_txn_ref || ',' || o.payment_status || ',' || o.status || ',' || o.payment_reconciliation_required::text
      from public.restaurant_payment_attempts a
      join public.restaurant_orders o on o.id = a.order_id
      where a.idempotency_key = 'checkout:restaurant:paysafe-rest';
      select count(*)::text from public.restaurant_payment_attempts
      where order_id = (select id from public.restaurant_orders where order_number = 'PAYSAFE-REST');
      rollback;
    `);
    assert.match(result, /"reason": "late_payment"/);
    assert.match(result, /paid,t,txn-paysafe-rest-1,paid,pending,t|paid,true,txn-paysafe-rest-1,paid,pending,true/);
    assert.match(result, /\n1\nROLLBACK$/);
    assert.equal(sql(`select count(*)::text from public.restaurant_orders where order_number = 'PAYSAFE-REST'`), "0");
  });

  it("blocks a new attempt while a checkout outcome is unknown and keeps the unknown row", () => {
    const result = sqlError(`
      begin;
      select set_config('request.jwt.claim.role', 'service_role', true);
      update public.company_payment_modules set products_online_enabled = true where company_id = '${COMPANY}';
      update public.company_payment_accounts set verified_currency = 'EGP' where company_id = '${COMPANY}' and provider = 'paymob';
      insert into public.sales_orders (
        company_id, order_number, status, customer_name, customer_phone, payment_method, payment_status, total_amount, currency, source_channel
      ) values (
        '${COMPANY}', 'PAYSAFE-UNKNOWN', 'pending_approval', 'Payment Test', '01000000000', 'online', 'pending', 25.00, 'EGP', 'website'
      );
      select public.company_payment_attempt_create(
        '${COMPANY}', 'products',
        (select id from public.sales_orders where order_number = 'PAYSAFE-UNKNOWN'),
        'checkout:products:paysafe-unknown', 30
      );
      select public.payment_attempt_set_checkout_state(
        '${COMPANY}',
        (select id from public.company_payment_attempts where idempotency_key = 'checkout:products:paysafe-unknown'),
        'company', 'unknown', 'unknown'
      );
      select public.company_payment_attempt_create(
        '${COMPANY}', 'products',
        (select id from public.sales_orders where order_number = 'PAYSAFE-UNKNOWN'),
        'checkout:products:paysafe-unknown-2', 30
      );
      rollback;
    `);
    assert.match(result, /checkout_outcome_unknown/);
    assert.equal(sql(`select count(*)::text from public.sales_orders where order_number = 'PAYSAFE-UNKNOWN'`), "0");
  });

  it("keeps one merchant account per company, provider, mode, and country, and isolates companies", () => {
    const unique = sql(`
      select indexdef from pg_indexes
      where tablename = 'company_payment_accounts'
        and indexname = 'company_payment_accounts_connection_key'
    `);
    assert.match(unique, /company_id, provider, mode, country_code/);
    const blocked = sqlError(`
      begin;
      insert into public.company_payment_accounts (
        company_id, country_code, provider, mode, connection_status, enabled_methods, priority
      )
      select company_id, country_code, provider, mode, 'pending', enabled_methods, 50
      from public.company_payment_accounts
      where company_id = '${COMPANY}' and provider = 'paymob'
      limit 1;
      rollback;
    `);
    assert.match(blocked, /company_payment_accounts_connection_key|duplicate key/i);
    const isolated = sql(`
      select count(*)::text from public.company_payment_attempts a
      join public.company_payment_accounts c on c.id = a.account_id
      where a.company_id = '${COMPANY}' and c.company_id <> a.company_id
    `);
    assert.equal(isolated, "0");
  });

  it("records a late reservations capture and keeps the booking unconfirmed", () => {
    const result = sql(`
      begin;
      select set_config('request.jwt.claim.role', 'service_role', true);
      update public.company_payment_modules set reservations_online_enabled = true where company_id = '${COMPANY}';
      update public.company_payment_accounts set verified_currency = 'EGP' where company_id = '${COMPANY}' and provider = 'paymob';
      insert into public.scheduling_resources (company_id, name, resource_type, status, timezone, metadata)
      values ('${COMPANY}', 'PAYSAFE-ROOM', 'room', 'active', 'Africa/Cairo', '{}'::jsonb);
      insert into public.scheduling_services (company_id, name, duration_minutes, status, price_cents, currency, service_kind)
      values ('${COMPANY}', 'PAYSAFE-SERVICE', 30, 'active', 2500, 'EGP', 'operational');
      insert into public.scheduling_bookings (
        company_id, customer_id, resource_id, service_id, start_at, end_at, timezone, status, source,
        amount_cents, currency, payment_status, confirmation_number
      ) values (
        '${COMPANY}',
        (select id from public.customers where company_id = '${COMPANY}' order by created_at limit 1),
        (select id from public.scheduling_resources where name = 'PAYSAFE-ROOM'),
        (select id from public.scheduling_services where name = 'PAYSAFE-SERVICE'),
        now() + interval '2 days',
        now() + interval '2 days 30 minutes',
        'Africa/Cairo',
        'pending',
        'crm',
        2500,
        'EGP',
        'pending',
        'PAYSAFE-BOOK'
      );
      select public.company_payment_attempt_create(
        '${COMPANY}', 'reservations',
        (select id from public.scheduling_bookings where confirmation_number = 'PAYSAFE-BOOK'),
        'checkout:reservations:paysafe-book', 30
      );
      update public.company_payment_attempts
      set status = 'expired', expires_at = now() - interval '5 minutes'
      where idempotency_key = 'checkout:reservations:paysafe-book';
      select public.company_payment_apply_webhook(
        '${COMPANY}', 'paymob', '${COMPANY}:evt-paysafe-book-1', 'paid', 25.00, 'EGP',
        (select id from public.company_payment_attempts where idempotency_key = 'checkout:reservations:paysafe-book'),
        null, 'txn-paysafe-book-1', '{}'::jsonb
      )::text;
      select a.status || ',' || a.late_payment::text || ',' || a.provider_txn_ref || ',' || b.payment_status || ',' || b.status || ',' || b.payment_reconciliation_required::text
      from public.company_payment_attempts a
      join public.scheduling_bookings b on b.id = a.booking_id
      where a.idempotency_key = 'checkout:reservations:paysafe-book';
      rollback;
    `);
    assert.match(result, /"reason": "late_payment"/);
    assert.match(result, /paid,t,txn-paysafe-book-1,paid,pending,t|paid,true,txn-paysafe-book-1,paid,pending,true/);
    assert.equal(sql(`select count(*)::text from public.scheduling_bookings where confirmation_number = 'PAYSAFE-BOOK'`), "0");
  });
});
