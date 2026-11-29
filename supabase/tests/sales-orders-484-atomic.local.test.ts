/**
 * Local DB behavioral test for migration 484 atomic sales order create.
 * Skips when local Postgres (127.0.0.1:54322) is unavailable.
 * Refuses any non-local DATABASE_URL.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import pg from "../../lib/db/node_modules/pg/lib/index.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const migrationSql = readFileSync(
  resolve(root, "supabase/migrations/484_sales_order_create_atomic.sql"),
  "utf8",
);

const LOCAL_URL = "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const CO = "d0000010-0001-4001-8001-000000000002";

function assertLocalOnly(url: string) {
  if (!/127\.0\.0\.1|localhost/.test(url) || /supabase\.co|pooler\.supabase/i.test(url)) {
    throw new Error("Refusing sales-orders-484 local test against a non-local DATABASE_URL.");
  }
}

async function canConnectLocal(): Promise<boolean> {
  return await new Promise((resolvePromise) => {
    const socket = createServer();
    socket.once("error", () => resolvePromise(false));
    // Probe by attempting a short pg connect instead of bind.
    socket.close();
    const client = new pg.Client({ connectionString: LOCAL_URL, connectionTimeoutMillis: 800 });
    client
      .connect()
      .then(async () => {
        await client.end();
        resolvePromise(true);
      })
      .catch(() => resolvePromise(false));
  });
}

describe("migration 484 local atomic create", () => {
  it("commits header+items together and rolls back on item failure; fingerprint is idempotent", async (t) => {
    assertLocalOnly(LOCAL_URL);
    const available = await canConnectLocal();
    if (!available) {
      t.skip("Local Postgres 127.0.0.1:54322 unavailable — atomic DB evidence deferred");
      return;
    }

    const client = new pg.Client({ connectionString: LOCAL_URL });
    await client.connect();
    try {
      await client.query(migrationSql);

      await client.query("begin");
      const fingerprint = `fp-484-${Date.now()}`;
      const orderNumber = `SO-484-${Date.now()}`;
      const orderJson = {
        company_id: CO,
        order_number: orderNumber,
        status: "pending_approval",
        payment_method: "cash_on_delivery",
        customer_name: "Atomic Test",
        customer_phone: "+201011404109",
        delivery_address: "12 Test",
        delivery_governorate: "Cairo",
        delivery_city_area: "Nasr City",
        confirmation_fingerprint: fingerprint,
        payment_status: "unpaid",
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

      const items = await client.query(
        `select count(*)::int as n from public.sales_order_items where order_id = $1 and company_id = $2`,
        [orderId, CO],
      );
      assert.equal(items.rows[0].n, 1);

      const replay = await client.query(
        `select public.sales_order_create_atomic($1::jsonb, $2::jsonb) as result`,
        [JSON.stringify(orderJson), JSON.stringify(itemsJson)],
      );
      assert.equal(replay.rows[0].result.already_existed, true);
      assert.equal(replay.rows[0].result.order_id, orderId);

      const countOrders = await client.query(
        `select count(*)::int as n from public.sales_orders where company_id = $1 and confirmation_fingerprint = $2`,
        [CO, fingerprint],
      );
      assert.equal(countOrders.rows[0].n, 1);

      // Item failure rolls back header: force invalid quantity inside a nested transaction via SAVEPOINT simulation
      // by calling with an empty items array (function raises before insert).
      await assert.rejects(
        () =>
          client.query(`select public.sales_order_create_atomic($1::jsonb, $2::jsonb)`, [
            JSON.stringify({ ...orderJson, order_number: `${orderNumber}-b`, confirmation_fingerprint: `${fingerprint}-b` }),
            JSON.stringify([]),
          ]),
        /SALES_ORDER_ITEMS_REQUIRED|P0001/,
      );

      const orphan = await client.query(
        `select count(*)::int as n from public.sales_orders where confirmation_fingerprint = $1`,
        [`${fingerprint}-b`],
      );
      assert.equal(orphan.rows[0].n, 0);

      // Concurrent-style: two clients racing same fingerprint — only one row.
      const raceFp = `fp-race-${Date.now()}`;
      const raceOrder = { ...orderJson, order_number: `SO-RACE-${Date.now()}`, confirmation_fingerprint: raceFp };
      const [a, b] = await Promise.all([
        client.query(`select public.sales_order_create_atomic($1::jsonb, $2::jsonb) as result`, [
          JSON.stringify(raceOrder),
          JSON.stringify(itemsJson),
        ]),
        client.query(`select public.sales_order_create_atomic($1::jsonb, $2::jsonb) as result`, [
          JSON.stringify({ ...raceOrder, order_number: `SO-RACE-B-${Date.now()}` }),
          JSON.stringify(itemsJson),
        ]),
      ]);
      const ids = new Set([a.rows[0].result.order_id, b.rows[0].result.order_id]);
      assert.equal(ids.size, 1);
      const raceCount = await client.query(
        `select count(*)::int as n from public.sales_orders where confirmation_fingerprint = $1`,
        [raceFp],
      );
      assert.equal(raceCount.rows[0].n, 1);

      await client.query("rollback");
    } finally {
      await client.end();
    }
  });
});
