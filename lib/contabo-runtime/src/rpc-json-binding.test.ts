/**
 * Reproduces the browser Contabo RPC bind failure for jsonb arrays.
 * LOCAL ONLY: talks to 127.0.0.1:54322 and never mutates restaurant orders.
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, before, describe, it } from "node:test";
import { executeRpc, type SqlPool } from "./data-executor.js";
import { compileRpc } from "./query-builder.js";
import { serviceTenantContext } from "./postgres-data-client.js";

const LOCAL_DB_URL = "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
if (LOCAL_DB_URL !== "postgresql://postgres:postgres@127.0.0.1:54322/postgres") {
  throw new Error("Refusing to run: RPC JSON binding test is local-only (127.0.0.1:54322).");
}

const require = createRequire(new URL("../../db/package.json", import.meta.url));
const pg = require("pg") as typeof import("pg");

const BROWSER_ITEMS = [
  {
    product_id: "11111111-1111-4111-8111-111111111111",
    quantity: 1,
    variant_id: null,
    modifier_ids: [],
    special_instructions: null,
  },
];

const BROWSER_ARGS = {
  p_order_id: "00000000-0000-4000-8000-000000000099",
  p_items: BROWSER_ITEMS,
  p_idempotency_key: "rpc-json-binding-regression",
};

const pool = new pg.Pool({ connectionString: LOCAL_DB_URL });
const sqlPool: SqlPool = {
  async connect() {
    const client = await pool.connect();
    return {
      query: (sql, values) => client.query(sql, values),
      release: () => client.release(),
    };
  },
};

describe("browser RPC jsonb array binding", () => {
  before(async () => {
    await pool.query("select 1");
  });

  after(async () => {
    await pool.end();
  });

  it("reproduces invalid input syntax for type json when compileRpc passes a JS array", async () => {
    const compiled = compileRpc("restaurant_pos_add_items_to_open_order", BROWSER_ARGS);
    assert.equal(Array.isArray(compiled.values[1]), true);
    await assert.rejects(
      () => pool.query(compiled.sql, compiled.values),
      /invalid input syntax for type json/,
    );
  });

  it("keeps uuid[] and text[] parameters as native arrays", async () => {
    const modifierIds = ["11111111-1111-4111-8111-111111111111"];
    const methods = ["card", "cash"];
    const uuidBound = compileRpc(
      "restaurant_cart_add_item",
      { p_modifier_ids: modifierIds },
      { p_modifier_ids: "uuid[]" },
    );
    const textBound = compileRpc(
      "restaurant_payment_account_save",
      { p_enabled_methods: methods },
      { p_enabled_methods: "text[]" },
    );
    assert.deepEqual(uuidBound.values[0], modifierIds);
    assert.deepEqual(textBound.values[0], methods);
    const uuidResult = await pool.query("select $1::uuid[] as value", uuidBound.values);
    const textResult = await pool.query("select $1::text[] as value", textBound.values);
    assert.deepEqual(uuidResult.rows[0]?.value, modifierIds);
    assert.deepEqual(textResult.rows[0]?.value, methods);
  });

  it("lets executeRpc bind the same browser p_items payload as jsonb", async () => {
    const result = await executeRpc(
      sqlPool,
      "restaurant_pos_add_items_to_open_order",
      BROWSER_ARGS,
      serviceTenantContext(),
    );
    assert.equal(result.data, null);
    assert.match(result.error?.message ?? "", /order_not_found/);
    assert.doesNotMatch(result.error?.message ?? "", /invalid input syntax for type json/);
  });
});
