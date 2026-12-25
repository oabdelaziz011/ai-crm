/**
 * Restaurant order lifecycle — live local RPC verification.
 *
 * LOCAL ONLY. Lifecycle scenarios run inside a transaction that is rolled back.
 * Historical payment, currency, and open orders are read-only checks.
 * Run: node --test scripts/restaurant-order-lifecycle-live.test.mjs
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import pg from "../lib/db/node_modules/pg/lib/index.js";

const LOCAL_DB_URL = "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
if (LOCAL_DB_URL !== "postgresql://postgres:postgres@127.0.0.1:54322/postgres") {
  throw new Error("Refusing to run: restaurant lifecycle live test is local-only (127.0.0.1:54322).");
}

const PERMISSIONS = [
  "restaurant.settings.view",
  "restaurant.settings.manage",
  "restaurant.menu.view",
  "restaurant.menu.edit",
  "restaurant.menu.publish",
  "restaurant.orders.view",
  "restaurant.orders.manage",
  "restaurant.payments.view",
  "restaurant.payments.manage",
  "restaurant.pos.manage",
  "restaurant.tables.view",
  "restaurant.tables.manage",
  "restaurant.kitchen.view",
  "restaurant.kitchen.manage",
  "restaurant.receipts.print",
  "restaurant.drivers.view",
  "restaurant.drivers.manage",
  "restaurant.delivery.assign",
  "restaurant.reports.view",
];

const client = new pg.Client({ connectionString: LOCAL_DB_URL });
let fx = null;
let historicalSnapshot = null;
let protectedSnapshot = null;

before(async () => {
  await client.connect();
  historicalSnapshot = (
    await client.query(`
      select id, payment_method, payment_status, currency
      from public.restaurant_orders
      order by id
    `)
  ).rows;
  protectedSnapshot = (
    await client.query(`
      select id, display_number, display_date::text as display_date, status, kitchen_status,
             fulfillment_status, delivery_status, payment_status, currency
      from public.restaurant_orders
      where status not in ('completed', 'cancelled')
        and (
          (display_date = date '2026-12-22' and display_number in (2, 3, 5))
          or (display_date = date '2026-12-24' and display_number = 2)
        )
      order by display_date, display_number
    `)
  ).rows;
});

after(async () => {
  const afterHistorical = (
    await client.query(`
      select id, payment_method, payment_status, currency
      from public.restaurant_orders
      where id = any($1::uuid[])
      order by id
    `, [historicalSnapshot.map((row) => row.id)])
  ).rows;
  assert.deepEqual(afterHistorical, historicalSnapshot);

  const afterProtected = (
    await client.query(`
      select id, display_number, display_date::text as display_date, status, kitchen_status,
             fulfillment_status, delivery_status, payment_status, currency
      from public.restaurant_orders
      where id = any($1::uuid[])
      order by display_date, display_number
    `, [protectedSnapshot.map((row) => row.id)])
  ).rows;
  assert.deepEqual(afterProtected, protectedSnapshot);
  await client.end();
});

async function inTx(fn) {
  await client.query("begin");
  try {
    fx = await seed();
    return await fn();
  } finally {
    await client.query("rollback");
    fx = null;
  }
}

async function asUser(sub, fn) {
  await client.query("savepoint sp_as_user");
  try {
    await client.query(`select set_config('request.jwt.claim.sub', $1, true)`, [sub]);
    await client.query(`select set_config('request.jwt.claim.role', 'authenticated', true)`);
    await client.query(`select set_config('request.jwt.claims', $1, true)`, [
      JSON.stringify({ sub, role: "authenticated" }),
    ]);
    await client.query("set local role authenticated");
    return await fn();
  } finally {
    try {
      await client.query("reset role");
      await client.query(`select set_config('request.jwt.claim.sub', '', true)`);
      await client.query(`select set_config('request.jwt.claim.role', '', true)`);
      await client.query(`select set_config('request.jwt.claims', '', true)`);
    } catch {
      /* aborted */
    }
  }
}

async function insertCompany(label) {
  const { rows } = await client.query(
    `insert into public.companies (
       name, status, subscription_plan, subscription_status, company_type,
       approval_status, approval_requested_at, tenant_provisioning_status
     ) values ($1, 'Active', 'Basic', 'active', 'tenant', 'approved', now(), 'pending')
     returning id`,
    [`Restaurant lifecycle ${label} ${randomUUID()}`],
  );
  const companyId = rows[0].id;
  const subFn = await client.query(
    `select to_regprocedure('public._ensure_company_subscription_row(uuid)') is not null as ok`,
  );
  if (subFn.rows[0].ok) {
    await client.query(`select public._ensure_company_subscription_row($1)`, [companyId]);
    await client.query(
      `update public.company_subscriptions
       set status = 'active',
           current_period_start = coalesce(current_period_start, now()),
           current_period_end = coalesce(current_period_end, now() + interval '30 days')
       where company_id = $1`,
      [companyId],
    );
  }
  await client.query(
    `update public.companies
     set status = 'Active', approval_status = 'approved', subscription_status = 'active'
     where id = $1`,
    [companyId],
  );
  return companyId;
}

async function insertAuthUser(email) {
  const userId = randomUUID();
  await client.query(
    `insert into auth.users (
       id, instance_id, aud, role, email, encrypted_password,
       email_confirmed_at, raw_app_meta_data, raw_user_meta_data,
       created_at, updated_at
     ) values (
       $1::uuid, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
       $2, crypt('restaurant-lifecycle-live', gen_salt('bf')), now(),
       '{"provider":"email","providers":["email"]}'::jsonb,
       '{"full_name":"Restaurant lifecycle"}'::jsonb, now(), now()
     )`,
    [userId, email],
  );
  return userId;
}

async function seed() {
  await client.query(`select set_config('vault.provisioning_bootstrap', 'true', true)`);
  await client.query(`select set_config('valueor.allow_privileged_profile_update', 'on', true)`);
  const companyId = await insertCompany("A");
  const email = `restaurant-lifecycle-${randomUUID()}@example.test`;
  const userId = await insertAuthUser(email);
  await client.query(
    `insert into public.profiles (id, user_id, email, company_id, is_active, is_super_admin, role)
     values ($1, $1, $2, $3, true, false, 'admin')
     on conflict (id) do update
       set company_id = excluded.company_id, email = excluded.email, is_active = true,
           is_super_admin = false, role = 'admin'`,
    [userId, email, companyId],
  );
  const existing = await client.query(
    `select id from public.roles
     where company_id = $1 and role_type = 'DEFAULT' and template_key = 'admin'
     limit 1`,
    [companyId],
  );
  let roleId = existing.rows[0]?.id;
  if (!roleId) {
    const created = await client.query(
      `insert into public.roles (company_id, name, description, is_system, role_type, template_key)
       values ($1, 'Admin', 'restaurant lifecycle live', true, 'DEFAULT', 'admin')
       returning id`,
      [companyId],
    );
    roleId = created.rows[0].id;
  }
  await client.query(
    `insert into public.role_permissions (role_id, permission_id)
     select $1, p.id from public.permissions p where p.code = any($2::text[])
     on conflict do nothing`,
    [roleId, PERMISSIONS],
  );
  await client.query(
    `insert into public.user_roles (user_id, role_id) values ($1, $2) on conflict do nothing`,
    [userId, roleId],
  );
  await client.query(
    `insert into public.company_feature_overrides (
       company_id, feature_code, override_state, source, is_active, reason, starts_at
     ) values ($1, 'restaurants', 'enabled', 'manual', true, 'restaurant lifecycle live test', now())
     on conflict (company_id, feature_code) where (is_active = true)
     do update set override_state = 'enabled'`,
    [companyId],
  );
  await client.query(
    `insert into public.restaurant_settings (
       company_id, enabled, business_type, default_currency, default_content_language,
       tax_percent, status, sequence_reset, kitchen_target_minutes
     ) values ($1, true, 'restaurant', 'SAR', 'en', 0, 'active', 'daily', 20)`,
    [companyId],
  );
  const branch = await client.query(
    `insert into public.branches (company_id, name, timezone, is_primary)
     values ($1, 'Lifecycle Main', 'UTC', true) returning id`,
    [companyId],
  );
  const branchId = branch.rows[0].id;
  await client.query(
    `insert into public.restaurant_branch_settings (
       branch_id, company_id, accepting_orders, pickup_enabled, delivery_enabled,
       cod_enabled, online_payment_enabled
     ) values ($1, $2, true, true, true, true, false)`,
    [branchId, companyId],
  );
  const product = await client.query(
    `insert into public.catalog_products (
       company_id, product_type, name, sku, description, base_price, currency, is_active
     ) values ($1, 'restaurant_menu', 'House Burger', $2, 'Seed menu item', 10, 'SAR', true)
     returning id`,
    [companyId, `RM-${randomUUID().slice(0, 8)}`],
  );
  const version = await client.query(
    `insert into public.restaurant_menu_versions (
       company_id, version_number, status, label, published_at, published_by, created_by
     ) values ($1, 1, 'published', 'Live', now(), $2, $2)
     returning id`,
    [companyId, userId],
  );
  await client.query(
    `insert into public.restaurant_item_profiles (
       product_id, company_id, menu_version_id, sort_order, is_published, source_language
     ) values ($1, $2, $3, 0, true, 'en')`,
    [product.rows[0].id, companyId, version.rows[0].id],
  );
  const zone = await client.query(
    `insert into public.restaurant_delivery_zones (
       company_id, branch_id, name, delivery_fee, is_active
     ) values ($1, $2, 'Downtown', 3.50, true) returning id`,
    [companyId, branchId],
  );
  return {
    companyId,
    userId,
    branchId,
    productId: product.rows[0].id,
    zoneId: zone.rows[0].id,
  };
}

async function posOrder({ orderType, tableId = null }) {
  const cart = await client.query(
    `select * from public.restaurant_pos_cart_create($1, $2, $3, 'en', null)`,
    [fx.branchId, orderType, tableId],
  );
  const row = cart.rows[0];
  await client.query(
    `select * from public.restaurant_cart_add_item($1, $2, 1, null, '{}'::uuid[], null, null, $3)`,
    [row.id, fx.productId, row.session_key],
  );
  if (orderType === "delivery") {
    await client.query(
      `select * from public.restaurant_cart_set_fulfillment($1, 'delivery', $2, $3::jsonb, $4)`,
      [row.id, fx.zoneId, JSON.stringify({ line1: "12 Nile St" }), row.session_key],
    );
  }
  const order = await client.query(
    `select * from public.restaurant_pos_confirm($1, $2, 'cash')`,
    [row.id, `pos-${randomUUID()}`],
  );
  return order.rows[0];
}

async function ticketFor(orderId) {
  const ticket = await client.query(
    `select id, status from public.restaurant_kitchen_tickets where order_id = $1 order by sequence limit 1`,
    [orderId],
  );
  return ticket.rows[0];
}

async function orderState(orderId) {
  const stored = await client.query(
    `select status, kitchen_status, fulfillment_status, delivery_status, payment_method, payment_status, currency
     from public.restaurant_orders where id = $1`,
    [orderId],
  );
  return stored.rows[0];
}

describe("Restaurant order lifecycle live RPCs", { concurrency: false }, () => {
  it("completes a takeaway cash order through kitchen and collection", async () => {
    await inTx(async () => {
      await asUser(fx.userId, async () => {
        const order = await posOrder({ orderType: "takeaway" });
        const ticket = await ticketFor(order.id);
        await client.query(`select * from public.restaurant_kitchen_transition($1, 'preparing')`, [ticket.id]);
        await client.query(`select * from public.restaurant_kitchen_transition($1, 'ready')`, [ticket.id]);
        await client.query(`select * from public.restaurant_kitchen_transition($1, 'completed')`, [ticket.id]);
        const ready = await orderState(order.id);
        assert.equal(ready.status, "completed");
        assert.equal(ready.kitchen_status, "completed");
        assert.equal(ready.fulfillment_status, "delivered");
        assert.equal(ready.payment_status, "cod_pending");
        assert.equal(ready.currency, "SAR");
        await client.query(`select * from public.restaurant_order_mark_cod_collected($1)`, [order.id]);
        const paid = await orderState(order.id);
        assert.equal(paid.payment_status, "paid");
        assert.equal(paid.currency, "SAR");
      });
    });
  });

  it("completes a dine-in cash order through served and collection", async () => {
    await inTx(async () => {
      await asUser(fx.userId, async () => {
        const table = await client.query(
          `select * from public.restaurant_table_save(null, $1, 'T-life', 2, true)`,
          [fx.branchId],
        );
        const order = await posOrder({ orderType: "dine_in", tableId: table.rows[0].id });
        const ticket = await ticketFor(order.id);
        await client.query(`select * from public.restaurant_kitchen_transition($1, 'preparing')`, [ticket.id]);
        await client.query(`select * from public.restaurant_kitchen_transition($1, 'ready')`, [ticket.id]);
        await client.query(`select * from public.restaurant_kitchen_transition($1, 'served')`, [ticket.id]);
        await client.query(`select * from public.restaurant_kitchen_transition($1, 'completed')`, [ticket.id]);
        await client.query(`select * from public.restaurant_order_mark_cod_collected($1)`, [order.id]);
        const done = await orderState(order.id);
        assert.equal(done.status, "completed");
        assert.equal(done.kitchen_status, "completed");
        assert.equal(done.fulfillment_status, "delivered");
        assert.equal(done.payment_status, "paid");
      });
    });
  });

  it("completes a delivery cash order only after assignment and delivery", async () => {
    await inTx(async () => {
      await asUser(fx.userId, async () => {
        const driver = await client.query(
          `select * from public.restaurant_driver_save(
             null, 'Lifecycle Driver', '0100999', array[$1]::uuid[], array[$2]::uuid[], true, true, '{}'::jsonb, 8, 1
           )`,
          [fx.branchId, fx.zoneId],
        );
        const order = await posOrder({ orderType: "delivery" });
        const ticket = await ticketFor(order.id);
        await client.query(`select * from public.restaurant_kitchen_transition($1, 'preparing')`, [ticket.id]);
        await client.query(`select * from public.restaurant_kitchen_transition($1, 'ready')`, [ticket.id]);
        const ready = await orderState(order.id);
        assert.equal(ready.status, "ready");
        assert.equal(ready.kitchen_status, "ready");
        await client.query(`select public.restaurant_delivery_assign($1, $2)`, [order.id, driver.rows[0].id]);
        await client.query(`select * from public.restaurant_kitchen_transition($1, 'out_for_delivery')`, [ticket.id]);
        await client.query(`select * from public.restaurant_delivery_transition($1, 'delivered')`, [order.id]);
        const delivered = await orderState(order.id);
        assert.equal(delivered.status, "completed");
        assert.equal(delivered.kitchen_status, "completed");
        assert.equal(delivered.fulfillment_status, "delivered");
        assert.equal(delivered.delivery_status, "delivered");
        assert.equal(delivered.payment_status, "cod_pending");
        await client.query(`select * from public.restaurant_order_mark_cod_collected($1)`, [order.id]);
        const paid = await orderState(order.id);
        assert.equal(paid.payment_status, "paid");
      });
    });
  });

  it("rejects driver assignment when a cashier marks ready before the kitchen ticket is ready", async () => {
    await inTx(async () => {
      await asUser(fx.userId, async () => {
        const driver = await client.query(
          `select * from public.restaurant_driver_save(
             null, 'Early Ready Driver', '0100888', array[$1]::uuid[], array[$2]::uuid[], true, true, '{}'::jsonb, 8, 1
           )`,
          [fx.branchId, fx.zoneId],
        );
        const order = await posOrder({ orderType: "delivery" });
        await client.query(`select * from public.restaurant_cashier_transition_status($1, 'confirmed')`, [order.id]);
        await client.query(`select * from public.restaurant_cashier_transition_status($1, 'preparing')`, [order.id]);
        await client.query(`select * from public.restaurant_cashier_transition_status($1, 'ready')`, [order.id]);
        const early = await orderState(order.id);
        assert.equal(early.status, "ready");
        assert.notEqual(early.kitchen_status, "ready");
        await client.query("savepoint sp_kitchen_gate");
        let blocked = null;
        try {
          await client.query(`select public.restaurant_delivery_assign($1, $2)`, [order.id, driver.rows[0].id]);
        } catch (error) {
          blocked = error;
          await client.query("rollback to savepoint sp_kitchen_gate");
        }
        assert.match(String(blocked?.message ?? ""), /kitchen_not_ready/);
        const ticket = await ticketFor(order.id);
        await client.query(`select * from public.restaurant_kitchen_transition($1, 'preparing')`, [ticket.id]);
        await client.query(`select * from public.restaurant_kitchen_transition($1, 'ready')`, [ticket.id]);
        const assigned = await client.query(`select public.restaurant_delivery_assign($1, $2) as result`, [order.id, driver.rows[0].id]);
        assert.equal(assigned.rows[0].result.assigned, true);
      });
    });
  });

  it("blocks authenticated callers from the legacy company-wide status RPC", async () => {
    await inTx(async () => {
      await asUser(fx.userId, async () => {
        const order = await posOrder({ orderType: "takeaway" });
        await client.query("savepoint sp_legacy");
        let blocked = null;
        try {
          await client.query(`select * from public.restaurant_order_transition_status($1, 'preparing')`, [order.id]);
        } catch (error) {
          blocked = error;
          await client.query("rollback to savepoint sp_legacy");
        }
        assert.match(String(blocked?.message ?? ""), /permission denied|42501/i);
      });
    });
  });

  it("maps kitchen reject onto order cancel without adding a status", async () => {
    await inTx(async () => {
      await asUser(fx.userId, async () => {
        const order = await posOrder({ orderType: "takeaway" });
        const ticket = await ticketFor(order.id);
        await client.query(`select * from public.restaurant_kitchen_reject($1)`, [ticket.id]);
        const cancelled = await ticketFor(order.id);
        const after = await orderState(order.id);
        assert.equal(cancelled.status, "cancelled");
        assert.equal(after.status, "cancelled");
        assert.equal(after.kitchen_status, "cancelled");
      });
    });
  });

  it("cancels kitchen tickets and kitchen_status without changing payment or currency", async () => {
    await inTx(async () => {
      await asUser(fx.userId, async () => {
        const order = await posOrder({ orderType: "takeaway" });
        const ticket = await ticketFor(order.id);
        await client.query(`select * from public.restaurant_kitchen_transition($1, 'preparing')`, [ticket.id]);
        const before = await orderState(order.id);
        await client.query(`select * from public.restaurant_cashier_transition_status($1, 'cancelled')`, [order.id]);
        const cancelledTicket = await ticketFor(order.id);
        const after = await orderState(order.id);
        assert.equal(cancelledTicket.status, "cancelled");
        assert.equal(after.status, "cancelled");
        assert.equal(after.kitchen_status, "cancelled");
        assert.equal(after.fulfillment_status, "cancelled");
        assert.equal(after.payment_status, before.payment_status);
        assert.equal(after.payment_method, before.payment_method);
        assert.equal(after.currency, before.currency);
      });
    });
  });
});
