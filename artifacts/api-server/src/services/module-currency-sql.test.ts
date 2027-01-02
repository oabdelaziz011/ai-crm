import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { execFileSync } from "node:child_process";

const COMPANY = "2d27f7fb-c15e-4d60-84e9-1793f36f2172";
const OTHER = "6d3b214e-a29d-4d13-b4ac-d20c7876c34a";
const CAIRO = "1c6b7910-705a-451b-85e1-e1daef10aa34";
const SECOND = "a1f15301-ffdf-4e8c-a4ff-eaf5558a98d2";

function sql(query: string): string {
  return execFileSync(
    "docker",
    ["exec", "supabase_db_project", "psql", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-t", "-A", "-c", query],
    { encoding: "utf8" },
  ).trim();
}

function sqlFails(query: string): string {
  try {
    sql(query);
    return "";
  } catch (error) {
    const err = error as { stderr?: string; message?: string };
    return `${err.stderr ?? ""} ${err.message ?? ""}`;
  }
}

describe("module currency local database", () => {
  it("uses branch currency for restaurant and company currency for products and reservations", () => {
    const original = sql(`
      select string_agg(branch_id::text || '=' || btrim(currency), ',' order by branch_id)
      from public.restaurant_branch_settings
      where company_id = '${COMPANY}'
    `);
    const secondAccepting = sql(`select accepting_orders::text from public.restaurant_branch_settings where branch_id = '${SECOND}'`);
    try {
      sql(`
        update public.restaurant_branch_settings set currency = 'SAR' where branch_id = '${CAIRO}';
        update public.restaurant_branch_settings set currency = 'EGP', accepting_orders = true where branch_id = '${SECOND}';
      `);
      assert.equal(sql(`select internal.restaurant_operational_currency('${CAIRO}')`), "SAR");
      assert.equal(sql(`select internal.restaurant_operational_currency('${SECOND}')`), "EGP");
      assert.equal(sql(`select public.resolve_company_operational_currency('${COMPANY}')`), "EGP");

      const carts = sql(`
        insert into public.restaurant_carts (company_id, branch_id, session_key, source_channel, currency, status, expires_at)
        values
          ('${COMPANY}', '${CAIRO}', 'currency-test-cairo', 'website', internal.restaurant_operational_currency('${CAIRO}'), 'open', now() + interval '30 minutes'),
          ('${COMPANY}', '${SECOND}', 'currency-test-second', 'website', internal.restaurant_operational_currency('${SECOND}'), 'open', now() + interval '30 minutes');
        select string_agg(btrim(currency), ',' order by session_key)
        from public.restaurant_carts
        where session_key in ('currency-test-cairo', 'currency-test-second');
      `);
      assert.match(carts, /SAR,EGP/);
      const product = sql(`
        select id::text from public.catalog_products
        where company_id = '${COMPANY}' and product_type = 'restaurant_menu' and name = 'Cards UX Check' and deleted_at is null
        order by created_at desc limit 1
      `);
      const priced = sql(`
        select (internal.restaurant_price_line('${COMPANY}', '${SECOND}', '${product}', null, '{}'::uuid[], 1, 'EGP') ->> 'unit_price')
          || ',' || (internal.restaurant_price_line('${COMPANY}', '${SECOND}', '${product}', null, '{}'::uuid[], 1, 'EGP') ->> 'currency')
      `);
      assert.match(priced, /^12\.50,EGP$/);
      assert.match(
        sqlFails(`select internal.restaurant_price_line('${COMPANY}', '${SECOND}', '${product}', null, '{}'::uuid[], 1, 'SAR')`),
        /currency_mismatch/,
      );
    } finally {
      sql(`
        delete from public.restaurant_carts
        where session_key in ('currency-test-cairo', 'currency-test-second');
        update public.restaurant_branch_settings bs
        set currency = split_part(pair, '=', 2)
        from unnest(string_to_array('${original}', ',')) as pair
        where bs.branch_id = split_part(pair, '=', 1)::uuid;
        update public.restaurant_branch_settings
        set accepting_orders = ${secondAccepting === "true" || secondAccepting === "t"}
        where branch_id = '${SECOND}';
      `);
    }
  });

  it("keeps historical restaurant order currency after a branch currency change", () => {
    const order = sql(`
      select id::text || ',' || btrim(currency) || ',' || branch_id::text
      from public.restaurant_orders
      where company_id = '${COMPANY}'
      order by created_at desc
      limit 1
    `);
    const [orderId, currency, branchId] = order.split(",");
    assert.ok(orderId && currency && branchId);
    const previous = sql(`select btrim(currency) from public.restaurant_branch_settings where branch_id = '${branchId}'`);
    try {
      sql(`update public.restaurant_branch_settings set currency = 'EGP' where branch_id = '${branchId}'`);
      assert.equal(
        sql(`select btrim(currency) from public.restaurant_orders where id = '${orderId}'`),
        currency,
      );
      const frozen = sqlFails(`update public.restaurant_orders set currency = 'EGP' where id = '${orderId}'`);
      assert.match(frozen, /order_snapshot_immutable|currency_snapshot_immutable/);
    } finally {
      sql(`update public.restaurant_branch_settings set currency = '${previous}' where branch_id = '${branchId}'`);
    }
  });

  it("rejects missing or invalid currency settings and isolates companies", () => {
    const previous = sql(`select btrim(currency) from public.restaurant_branch_settings where branch_id = '${CAIRO}'`);
    try {
      sql(`update public.restaurant_branch_settings set currency = null where branch_id = '${CAIRO}'`);
      assert.match(sqlFails(`select internal.restaurant_operational_currency('${CAIRO}')`), /currency_unavailable/);
    } finally {
      sql(`update public.restaurant_branch_settings set currency = '${previous}' where branch_id = '${CAIRO}'`);
    }

    const companyCurrency = sql(`
      select btrim(default_currency) from public.company_financial_settings where company_id = '${COMPANY}'
    `);
    try {
      sql(`update public.company_financial_settings set default_currency = 'ZZ' where company_id = '${COMPANY}'`);
      assert.match(
        sqlFails(`select public.resolve_company_operational_currency('${COMPANY}')`),
        /currency_invalid/,
      );
    } finally {
      sql(`
        update public.company_financial_settings
        set default_currency = '${companyCurrency}'
        where company_id = '${COMPANY}'
      `);
    }

    assert.equal(sql(`select public.resolve_company_operational_currency('${COMPANY}')`), "EGP");
    const other = sqlFails(`select public.resolve_company_operational_currency('${OTHER}')`);
    assert.ok(other === "" || /currency_unavailable/.test(other) || /^[A-Z]{3}$/.test(sql(`select coalesce(public.resolve_company_operational_currency('${OTHER}'), '')`)));
    assert.notEqual(
      sql(`select count(*) from public.restaurant_branch_settings where company_id = '${OTHER}' and branch_id = '${CAIRO}'`),
      "1",
    );
  });

  it("rejects a booking payment target when the booking currency is missing", () => {
    const definition = sql(`
      select pg_get_functiondef('public.website_public_booking_payment_target(text,uuid,text)'::regprocedure)
    `);
    assert.doesNotMatch(definition, /coalesce\(v_booking\.currency, 'EGP'\)/);
    assert.match(definition, /currency_unavailable/);
    assert.equal(
      sql(`select public.resolve_company_operational_currency('${COMPANY}')`),
      "EGP",
    );
  });

  it("freezes payment attempt and refund currency snapshots", () => {
    const attempts = sql(`
      select count(*) from pg_trigger
      where tgname in (
        'company_payment_attempts_currency_immutable',
        'company_payment_refunds_currency_immutable',
        'restaurant_payment_attempts_currency_immutable',
        'sales_orders_currency_immutable',
        'scheduling_bookings_currency_immutable'
      )
    `);
    assert.equal(attempts, "5");
    assert.equal(
      sql(`
        select count(*) from public.company_payment_accounts
        where company_id = '${COMPANY}' and provider = 'paymob' and connection_status = 'verified'
      `),
      "1",
    );
  });
});
