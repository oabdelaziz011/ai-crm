/**
 * Local Phase 3 checks against 127.0.0.1:54322.
 * Does not call Paymob. Does not mark orders paid.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import pg from "../lib/db/node_modules/pg/lib/index.js";

const connectionString =
  process.env.DATABASE_URL?.trim() || "postgresql://postgres:postgres@127.0.0.1:54322/postgres";

if (!/127\.0\.0\.1|localhost/.test(connectionString) || /supabase\.co|pooler\.supabase/i.test(connectionString)) {
  throw new Error("Refusing to run Phase 3 local tests against a non-local database.");
}

async function withClient(fn) {
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

describe("restaurant social phase 3 local database", () => {
  it("keeps delivery routing on delivery_enabled and adds a pickup resolver", async () => {
    await withClient(async (client) => {
      const delivery = await client.query(`
        select pg_get_functiondef('internal.restaurant_route_delivery(uuid,jsonb)'::regprocedure) as def
      `);
      const pickup = await client.query(`
        select pg_get_functiondef('internal.restaurant_route_pickup(uuid,jsonb)'::regprocedure) as def
      `);
      assert.match(delivery.rows[0].def, /delivery_enabled/);
      assert.doesNotMatch(delivery.rows[0].def, /pickup_enabled/);
      assert.match(pickup.rows[0].def, /pickup_enabled/);
      assert.doesNotMatch(pickup.rows[0].def, /delivery_enabled/);
      assert.match(pickup.rows[0].def, /coverage_priority/);
      assert.match(pickup.rows[0].def, /'deliveryFee', 0/);
      assert.match(pickup.rows[0].def, /ambiguous_coverage/);
    });
  });

  it("does not grant pickup routing or confirmation guards to anon or authenticated", async () => {
    await withClient(async (client) => {
      const grants = await client.query(`
        select
          has_function_privilege('anon', 'public.restaurant_social_route_pickup(uuid,jsonb)', 'execute') as anon_pickup,
          has_function_privilege('authenticated', 'public.restaurant_social_route_pickup(uuid,jsonb)', 'execute') as auth_pickup,
          has_function_privilege('anon', 'public.restaurant_social_present_summary(uuid,text)', 'execute') as anon_summary,
          has_function_privilege('authenticated', 'public.restaurant_social_assert_summary(uuid,text)', 'execute') as auth_assert,
          has_function_privilege('anon', 'public.restaurant_pickup_route_resolve_for_company(uuid,jsonb)', 'execute') as anon_resolve
      `);
      assert.equal(grants.rows[0].anon_pickup, false);
      assert.equal(grants.rows[0].auth_pickup, false);
      assert.equal(grants.rows[0].anon_summary, false);
      assert.equal(grants.rows[0].auth_assert, false);
      assert.equal(grants.rows[0].anon_resolve, false);
    });
  });

  it("stores confirmation fingerprints and does not mark cash or online orders paid", async () => {
    await withClient(async (client) => {
      const present = await client.query(`
        select pg_get_functiondef('public.restaurant_social_present_summary(uuid,text)'::regprocedure) as def
      `);
      const asserted = await client.query(`
        select pg_get_functiondef('public.restaurant_social_assert_summary(uuid,text)'::regprocedure) as def
      `);
      const status = await client.query(`
        select pg_get_functiondef('public.restaurant_social_order_status(uuid,uuid)'::regprocedure) as def
      `);
      const fingerprint = await client.query(`
        select pg_get_functiondef('internal.restaurant_social_cart_fingerprint(uuid,text)'::regprocedure) as def
      `);
      const store = await client.query(`
        select pg_get_functiondef('internal.restaurant_social_store_route(uuid,jsonb,boolean)'::regprocedure) as def
      `);
      const resolved = await client.query(`
        select pg_get_functiondef('internal.restaurant_social_assert_resolved_zone(restaurant_social_order_contexts,restaurant_carts)'::regprocedure) as def
      `);
      assert.match(present.rows[0].def, /restaurant_social_assert_resolved_zone/);
      assert.match(resolved.rows[0].def, /branch_resolved/);
      assert.match(present.rows[0].def, /branchName/);
      assert.match(fingerprint.rows[0].def, /fulfillment_zone_id/);
      const replace = await client.query(`
        select pg_get_functiondef('internal.restaurant_social_replace_holding_cart(restaurant_social_order_contexts,uuid,uuid,boolean,double precision,double precision)'::regprocedure) as def
      `);
      assert.match(store.rows[0].def, /restaurant_social_replace_holding_cart/);
      assert.match(replace.rows[0].def, /restaurant_cart_create/);
      assert.match(replace.rows[0].def, /abandoned/);
      assert.doesNotMatch(store.rows[0].def, /set branch_id = v_branch_id,\s*delivery_zone_id/);
      assert.match(asserted.rows[0].def, /restaurant_summary_changed/);
      assert.match(asserted.rows[0].def, /restaurant_cart_price_breakdown/);
      assert.match(asserted.rows[0].def, /o\.cart_id = v_cart\.id/);
      assert.match(status.rows[0].def, /cash_pending_collection/);
      assert.match(status.rows[0].def, /cash_on_delivery/);
      assert.doesNotMatch(asserted.rows[0].def, /payment_status = 'paid'/);
    });
  });

  it("keeps payment configuration free of merchant secrets", async () => {
    await withClient(async (client) => {
      const sql = await client.query(`
        select pg_get_functiondef('public.restaurant_social_payment_configuration(uuid)'::regprocedure) as def
      `);
      const def = sql.rows[0].def;
      assert.match(def, /restaurant_merchant_verified/);
      assert.doesNotMatch(def, /credentials_encrypted/);
      assert.doesNotMatch(def, /webhook_secret/);
    });
  });

  it("registers Phase 3 tool definitions", async () => {
    await withClient(async (client) => {
      const tools = await client.query(`
        select key from public.tool_definitions
        where key in (
          'restaurant_resolve_fulfillment_branch',
          'restaurant_present_order_summary',
          'restaurant_read_payment_configuration',
          'restaurant_create_payment_link',
          'restaurant_send_payment_link',
          'restaurant_read_payment_status'
        )
        order by 1
      `);
      assert.equal(tools.rowCount, 6);
    });
  });

  it("isolates pickup routing to the conversation company", async () => {
    await withClient(async (client) => {
      const sql = await client.query(`
        select pg_get_functiondef('public.restaurant_social_route_pickup(uuid,jsonb)'::regprocedure) as def
      `);
      assert.match(sql.rows[0].def, /v_context\.company_id/);
      assert.match(sql.rows[0].def, /restaurant_pickup_route_resolve_for_company/);
      assert.match(sql.rows[0].def, /customerChoosesBranch/);
    });
  });
});
