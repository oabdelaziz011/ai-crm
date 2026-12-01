/**
 * Real PostgreSQL behavioral proof for migration 486 atomic sales order create.
 * Prefers local Supabase DB on 127.0.0.1:54322; falls back to isolated docker 54329
 * only when that instance has the sales_orders schema.
 * Refuses any non-local DATABASE_URL. Never targets Production.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import pg from "../../lib/db/node_modules/pg/lib/index.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const migrationSql = readFileSync(
  resolve(root, "supabase/migrations/486_sales_order_create_atomic.sql"),
  "utf8",
);

const CANDIDATES = [
  process.env.LOCAL_SALES_ORDER_PG_URL,
  "postgresql://postgres:postgres@127.0.0.1:54322/postgres",
  "postgresql://postgres:postgres@127.0.0.1:54329/postgres",
].filter(Boolean) as string[];

function assertLocalOnly(url: string) {
  if (!/127\.0\.0\.1|localhost/.test(url) || /supabase\.co|pooler\.supabase/i.test(url)) {
    throw new Error("Refusing sales-orders-486 local test against a non-local DATABASE_URL.");
  }
}

async function connectFirstAvailable(): Promise<{ client: InstanceType<typeof pg.Client>; url: string } | null> {
  for (const url of CANDIDATES) {
    assertLocalOnly(url);
    const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 1500 });
    try {
      await client.connect();
      const probe = await client.query(
        `select to_regclass('public.sales_orders') as orders, to_regclass('public.companies') as companies`,
      );
      if (!probe.rows[0]?.orders || !probe.rows[0]?.companies) {
        await client.end();
        continue;
      }
      return { client, url };
    } catch {
      try {
        await client.end();
      } catch {
        /* ignore */
      }
    }
  }
  return null;
}

describe("migration 486 local atomic create (real PostgreSQL)", () => {
  it("commits header+items; rolls back on item failure; fingerprint + concurrent dedupe", async (t) => {
    const connected = await connectFirstAvailable();
    if (!connected) {
      t.skip("No local PostgreSQL with sales_orders schema available — atomic DB evidence BLOCKED");
      return;
    }
    const { client } = connected;

    try {
      await client.query(migrationSql);

      // Use an existing company if present; otherwise skip (cannot invent Production tenants).
      const company = await client.query(
        `select id::text as id from public.companies order by created_at nulls last limit 1`,
      );
      if (!company.rows[0]?.id) {
        t.skip("No local company row available for atomic create proof");
        return;
      }
      const companyId = company.rows[0].id as string;

      await client.query("begin");

      const fingerprint = `fp-486-${Date.now()}`;
      const orderNumber = `SO-486-${Date.now()}`;
      const orderJson = {
        company_id: companyId,
        order_number: orderNumber,
        status: "pending_approval",
        payment_method: "card_should_be_ignored",
        customer_name: "Atomic Test",
        customer_phone: "+201011404109",
        delivery_address: "12 Test",
        delivery_governorate: "Cairo",
        delivery_city_area: "Nasr City",
        confirmation_fingerprint: fingerprint,
        payment_status: "paid_should_be_ignored",
        subtotal: 100,
        total_amount: 100,
        currency: "EGP",
        require_human_approval: true,
        created_by_ai: true,
      };
      const itemsJson = [
        {
          product_name: "Sprint Verify Widget",
          product_sku: "SVW-001",
          quantity: 1,
          unit_price: 100,
          line_total: 100,
          sort_order: 0,
        },
      ];

      const created = await client.query(
        `select public.sales_order_create_atomic($1::jsonb, $2::jsonb) as result`,
        [JSON.stringify(orderJson), JSON.stringify(itemsJson)],
      );
      const first = created.rows[0].result;
      assert.equal(first.already_existed, false);
      const orderId = first.order_id;

      const persisted = await client.query(
        `select payment_method, payment_status, status
         from public.sales_orders where id = $1 and company_id = $2`,
        [orderId, companyId],
      );
      assert.equal(persisted.rows[0].payment_method, "cash_on_delivery");
      assert.equal(persisted.rows[0].payment_status, "unpaid");
      assert.equal(persisted.rows[0].status, "pending_approval");

      const items = await client.query(
        `select count(*)::int as n from public.sales_order_items where order_id = $1 and company_id = $2`,
        [orderId, companyId],
      );
      assert.equal(items.rows[0].n, 1);

      const events = await client.query(
        `select count(*)::int as n from public.sales_order_status_events where order_id = $1 and company_id = $2`,
        [orderId, companyId],
      );
      assert.equal(events.rows[0].n, 1);

      const replay = await client.query(
        `select public.sales_order_create_atomic($1::jsonb, $2::jsonb) as result`,
        [JSON.stringify(orderJson), JSON.stringify(itemsJson)],
      );
      assert.equal(replay.rows[0].result.already_existed, true);
      assert.equal(replay.rows[0].result.order_id, orderId);

      // Empty items → raise; no orphan header for a new fingerprint.
      const badFp = `${fingerprint}-empty`;
      await client.query("savepoint sp_empty");
      await assert.rejects(
        () =>
          client.query(`select public.sales_order_create_atomic($1::jsonb, $2::jsonb)`, [
            JSON.stringify({
              ...orderJson,
              order_number: `${orderNumber}-empty`,
              confirmation_fingerprint: badFp,
            }),
            JSON.stringify([]),
          ]),
        /SALES_ORDER_ITEMS_REQUIRED|P0001/,
      );
      await client.query("rollback to savepoint sp_empty");
      const orphanEmpty = await client.query(
        `select count(*)::int as n from public.sales_orders where confirmation_fingerprint = $1`,
        [badFp],
      );
      assert.equal(orphanEmpty.rows[0].n, 0);

      // Later item failure rolls back header + first item (function is one transaction).
      const failFp = `${fingerprint}-fail-item`;
      await client.query("savepoint sp_fail_item");
      await assert.rejects(
        () =>
          client.query(`select public.sales_order_create_atomic($1::jsonb, $2::jsonb)`, [
            JSON.stringify({
              ...orderJson,
              order_number: `${orderNumber}-fail`,
              confirmation_fingerprint: failFp,
            }),
            JSON.stringify([
              {
                product_name: "Good Line",
                product_sku: "OK",
                quantity: 1,
                unit_price: 10,
                line_total: 10,
                sort_order: 0,
              },
              {
                product_name: "Bad Line",
                product_sku: "BAD",
                quantity: -1,
                unit_price: 10,
                line_total: 10,
                sort_order: 1,
              },
            ]),
          ]),
        /sales_order_items_quantity_positive|check constraint|P0001|violates/i,
      );
      await client.query("rollback to savepoint sp_fail_item");
      const orphanFail = await client.query(
        `select count(*)::int as n from public.sales_orders where confirmation_fingerprint = $1`,
        [failFp],
      );
      assert.equal(orphanFail.rows[0].n, 0);

      // Concurrent duplicate fingerprint on two connections → exactly one order.
      const raceFp = `fp-race-${Date.now()}`;
      const raceBase = {
        ...orderJson,
        confirmation_fingerprint: raceFp,
      };
      const url = connected.url;
      const c1 = new pg.Client({ connectionString: url });
      const c2 = new pg.Client({ connectionString: url });
      await c1.connect();
      await c2.connect();
      try {
        const [a, b] = await Promise.all([
          c1.query(`select public.sales_order_create_atomic($1::jsonb, $2::jsonb) as result`, [
            JSON.stringify({ ...raceBase, order_number: `SO-RACE-A-${Date.now()}` }),
            JSON.stringify(itemsJson),
          ]),
          c2.query(`select public.sales_order_create_atomic($1::jsonb, $2::jsonb) as result`, [
            JSON.stringify({ ...raceBase, order_number: `SO-RACE-B-${Date.now()}` }),
            JSON.stringify(itemsJson),
          ]),
        ]);
        const ids = new Set([a.rows[0].result.order_id, b.rows[0].result.order_id]);
        assert.equal(ids.size, 1);
      } finally {
        await c1.end();
        await c2.end();
      }
      const raceCount = await client.query(
        `select count(*)::int as n from public.sales_orders where confirmation_fingerprint = $1`,
        [raceFp],
      );
      assert.equal(raceCount.rows[0].n, 1);
      // Clean race rows before outer rollback (they committed on separate connections).
      await client.query(`delete from public.sales_order_status_events where order_id in (
        select id from public.sales_orders where confirmation_fingerprint = $1)`, [raceFp]);
      await client.query(`delete from public.sales_order_items where order_id in (
        select id from public.sales_orders where confirmation_fingerprint = $1)`, [raceFp]);
      await client.query(`delete from public.sales_orders where confirmation_fingerprint = $1`, [raceFp]);

      // Cross-tenant: inventing another company uuid must fail closed.
      await client.query("savepoint sp_company");
      await assert.rejects(
        () =>
          client.query(`select public.sales_order_create_atomic($1::jsonb, $2::jsonb)`, [
            JSON.stringify({
              ...orderJson,
              company_id: "00000000-0000-4000-8000-000000000099",
              order_number: `SO-X-${Date.now()}`,
              confirmation_fingerprint: `fp-x-${Date.now()}`,
            }),
            JSON.stringify(itemsJson),
          ]),
        /SALES_ORDER_COMPANY_NOT_FOUND|P0002/,
      );
      await client.query("rollback to savepoint sp_company");

      // authenticated JWT role must be rejected.
      await client.query("savepoint sp_auth");
      await client.query(`select set_config('request.jwt.claim.role', 'authenticated', true)`);
      await assert.rejects(
        () =>
          client.query(`select public.sales_order_create_atomic($1::jsonb, $2::jsonb)`, [
            JSON.stringify({
              ...orderJson,
              order_number: `SO-AUTH-${Date.now()}`,
              confirmation_fingerprint: `fp-auth-${Date.now()}`,
            }),
            JSON.stringify(itemsJson),
          ]),
        /SALES_ORDER_FORBIDDEN_ROLE|42501/,
      );
      await client.query("rollback to savepoint sp_auth");
      await client.query(`select set_config('request.jwt.claim.role', 'service_role', true)`);

      await client.query("rollback");
    } finally {
      await client.end();
    }
  });
});
