/**
 * Phase 5 kitchen-ready dispatch, trip recovery, and website auto-routing.
 * LOCAL ONLY. Most scenarios roll back. Concurrent assign commits then deletes
 * its fixture company.
 * Run: node --test scripts/restaurant-phase5-kitchen-dispatch-live.test.mjs
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import pg from "../lib/db/node_modules/pg/lib/index.js";

const LOCAL_DB_URL = "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
if (LOCAL_DB_URL !== "postgresql://postgres:postgres@127.0.0.1:54322/postgres") {
  throw new Error("Refusing to run: Phase 5 live test is local-only (127.0.0.1:54322).");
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

before(async () => {
  await client.connect();
});

after(async () => {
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

async function asRole(role, sub, fn, db = client) {
  await db.query("savepoint sp_as_role");
  try {
    await db.query(`select set_config('request.jwt.claim.sub', $1, true)`, [sub ?? "00000000-0000-4000-8000-000000000001"]);
    await db.query(`select set_config('request.jwt.claim.role', $1, true)`, [role]);
    await db.query(`select set_config('request.jwt.claims', $1, true)`, [
      JSON.stringify({ sub: sub ?? "00000000-0000-4000-8000-000000000001", role }),
    ]);
    await db.query(`set local role ${role}`);
    return await fn();
  } finally {
    try {
      await db.query("reset role");
      await db.query(`select set_config('request.jwt.claim.sub', '', true)`);
      await db.query(`select set_config('request.jwt.claim.role', '', true)`);
      await db.query(`select set_config('request.jwt.claims', '', true)`);
    } catch {
      /* aborted */
    }
  }
}

async function expectError(promiseFactory, pattern) {
  await client.query("savepoint sp_expect");
  try {
    await promiseFactory();
  } catch (error) {
    await client.query("rollback to savepoint sp_expect");
    if (pattern) assert.match(String(error.message), pattern);
    return error;
  }
  await client.query("release savepoint sp_expect");
  assert.fail(`expected error${pattern ? ` matching ${pattern}` : ""}`);
}

async function insertCompany(label) {
  const { rows } = await client.query(
    `insert into public.companies (
       name, status, subscription_plan, subscription_status, company_type,
       approval_status, approval_requested_at, tenant_provisioning_status
     ) values ($1, 'Active', 'Basic', 'active', 'tenant', 'approved', now(), 'pending')
     returning id`,
    [`Restaurant phase5 ${label} ${randomUUID()}`],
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
  await client.query(
    `update public.company_resource_limits set max_branches = 10 where company_id = $1`,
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
       $2, crypt('restaurant-phase5-live', gen_salt('bf')), now(),
       '{"provider":"email","providers":["email"]}'::jsonb,
       '{"full_name":"Restaurant phase5"}'::jsonb, now(), now()
     )`,
    [userId, email],
  );
  return userId;
}

async function seed() {
  await client.query(`select set_config('vault.provisioning_bootstrap', 'true', true)`);
  await client.query(`select set_config('valueor.allow_privileged_profile_update', 'on', true)`);
  await client.query(`select set_config('valueor.is_super_admin', 'true', true)`);
  const companyId = await insertCompany("A");
  const email = `restaurant-phase5-${randomUUID()}@example.test`;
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
       values ($1, 'Admin', 'restaurant phase5 live', true, 'DEFAULT', 'admin')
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
     ) values ($1, 'restaurants', 'enabled', 'manual', true, 'restaurant phase5 live test', now())
     on conflict (company_id, feature_code) where (is_active = true)
     do update set override_state = 'enabled'`,
    [companyId],
  );
  await client.query(
    `insert into public.restaurant_settings (
       company_id, enabled, business_type, default_currency, default_content_language,
       tax_percent, status, sequence_reset, kitchen_target_minutes
     ) values ($1, true, 'restaurant', 'EGP', 'en', 0, 'active', 'daily', 20)`,
    [companyId],
  );
  const branch = await client.query(
    `insert into public.branches (company_id, name, timezone, is_primary, latitude, longitude, city, country)
     values ($1, 'Phase5 Main', 'Africa/Cairo', true, 30.05, 31.23, 'Cairo', 'EG') returning id`,
    [companyId],
  );
  const branchId = branch.rows[0].id;
  await client.query(
    `insert into public.restaurant_branch_settings (
       branch_id, company_id, accepting_orders, pickup_enabled, delivery_enabled,
       cod_enabled, online_payment_enabled, assignment_strategy, automatic_dispatch,
       target_orders_per_trip, max_orders_per_trip, max_waiting_minutes, zone_matching
     ) values ($1, $2, true, true, true, true, false, 'manual', false, 1, 1, 15, true)`,
    [branchId, companyId],
  );
  const other = await client.query(
    `insert into public.branches (company_id, name, timezone, is_primary, latitude, longitude, city, country)
     values ($1, 'Phase5 Other', 'Africa/Cairo', false, 30.10, 31.40, 'Cairo', 'EG') returning id`,
    [companyId],
  );
  const otherBranchId = other.rows[0].id;
  await client.query(
    `insert into public.restaurant_branch_settings (
       branch_id, company_id, accepting_orders, pickup_enabled, delivery_enabled,
       cod_enabled, online_payment_enabled
     ) values ($1, $2, true, true, true, true, false)`,
    [otherBranchId, companyId],
  );
  const product = await client.query(
    `insert into public.catalog_products (
       company_id, product_type, name, sku, description, base_price, currency, is_active
     ) values ($1, 'restaurant_menu', 'House Burger', $2, 'Seed menu item', 10, 'EGP', true)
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
       company_id, branch_id, name, delivery_fee, is_active, coverage_kind, coverage, coverage_priority
     ) values ($1, $2, 'Main Circle', 3.50, true, 'circle', $3::jsonb, 1) returning id`,
    [companyId, branchId, JSON.stringify({ lat: 30.05, lng: 31.23, radius_m: 2500 })],
  );
  const otherZone = await client.query(
    `insert into public.restaurant_delivery_zones (
       company_id, branch_id, name, delivery_fee, is_active, coverage_kind, coverage, coverage_priority
     ) values ($1, $2, 'Other Circle', 4.50, true, 'circle', $3::jsonb, 1) returning id`,
    [companyId, otherBranchId, JSON.stringify({ lat: 30.10, lng: 31.40, radius_m: 2500 })],
  );
  return {
    companyId,
    userId,
    branchId,
    otherBranchId,
    productId: product.rows[0].id,
    zoneId: zone.rows[0].id,
    otherZoneId: otherZone.rows[0].id,
  };
}

async function posOrder() {
  const cart = await client.query(
    `select * from public.restaurant_pos_cart_create($1, 'delivery', null, 'en', null)`,
    [fx.branchId],
  );
  const row = cart.rows[0];
  await client.query(
    `select * from public.restaurant_cart_add_item($1, $2, 1, null, '{}'::uuid[], null, null, $3)`,
    [row.id, fx.productId, row.session_key],
  );
  await client.query(
    `select * from public.restaurant_cart_set_fulfillment($1, 'delivery', $2, $3::jsonb, $4)`,
    [row.id, fx.zoneId, JSON.stringify({ line1: "12 Nile St", latitude: 30.05, longitude: 31.23 }), row.session_key],
  );
  const order = await client.query(
    `select * from public.restaurant_pos_confirm($1, $2, 'cash')`,
    [row.id, `pos-${randomUUID()}`],
  );
  return order.rows[0];
}

async function kitchenReady(orderId) {
  const ticket = await client.query(
    `select id from public.restaurant_kitchen_tickets where order_id = $1 order by sequence limit 1`,
    [orderId],
  );
  await client.query(`select * from public.restaurant_kitchen_transition($1, 'preparing')`, [ticket.rows[0].id]);
  await client.query(`select * from public.restaurant_kitchen_transition($1, 'ready')`, [ticket.rows[0].id]);
}

async function saveDriver(name, phone) {
  const driver = await client.query(
    `select * from public.restaurant_driver_save(
       null, $1, $2, array[$3]::uuid[], array[$4]::uuid[], true, true, '{}'::jsonb, 8, 1
     )`,
    [name, phone, fx.branchId, fx.zoneId],
  );
  return driver.rows[0];
}

describe("Restaurant Phase 5 kitchen and dispatch live RPCs", { concurrency: false }, () => {
  it("does not batch or assign a delivery until the kitchen ticket is ready", async () => {
    await inTx(async () => {
      await asRole("authenticated", fx.userId, async () => {
        const driver = await saveDriver("Gate Driver", "0100501");
        const order = await posOrder();
        await client.query(`select * from public.restaurant_cashier_transition_status($1, 'confirmed')`, [order.id]);
        await client.query(`select * from public.restaurant_cashier_transition_status($1, 'preparing')`, [order.id]);
        await client.query(`select * from public.restaurant_cashier_transition_status($1, 'ready')`, [order.id]);
        await expectError(
          () => client.query(`select public.restaurant_delivery_assign($1, $2)`, [order.id, driver.id]),
          /kitchen_not_ready/,
        );
        await kitchenReady(order.id);
        const assigned = await client.query(`select public.restaurant_delivery_assign($1, $2) as result`, [order.id, driver.id]);
        assert.equal(assigned.rows[0].result.assigned, true);
      });
    });
  });

  it("parks manual automatic dispatch in awaiting_manual and reuses that open trip", async () => {
    await inTx(async () => {
      await asRole("authenticated", fx.userId, async () => {
        await client.query(
          `select public.restaurant_delivery_dispatch_settings_save($1, true, 1, 1, 15, true)`,
          [fx.branchId],
        );
        await client.query(`select * from public.restaurant_delivery_strategy_save($1, 'manual')`, [fx.branchId]);
        const first = await posOrder();
        await kitchenReady(first.id);
        const second = await posOrder();
        await kitchenReady(second.id);
      });
      const run = await client.query(`select internal.restaurant_delivery_dispatch_run($1) as result`, [fx.branchId]);
      assert.equal(run.rows[0].result.awaiting_manual >= 1, true);
      const trips = await client.query(
        `select status, count(*)::int as n
         from public.restaurant_delivery_trips
         where branch_id = $1 and status in ('collecting', 'blocked', 'awaiting_manual')
         group by status`,
        [fx.branchId],
      );
      assert.equal(trips.rows.reduce((sum, row) => sum + row.n, 0), 1);
    });
  });

  it("auto-dispatches a kitchen-ready trip and detaches a failed delivery for re-batch", async () => {
    await inTx(async () => {
      let orderId;
      await asRole("authenticated", fx.userId, async () => {
        await saveDriver("Auto Driver", "0100502");
        await client.query(`select * from public.restaurant_delivery_strategy_save($1, 'round_robin')`, [fx.branchId]);
        await client.query(
          `select public.restaurant_delivery_dispatch_settings_save($1, true, 1, 1, 15, true)`,
          [fx.branchId],
        );
        const order = await posOrder();
        await kitchenReady(order.id);
        orderId = order.id;
      });
      const assigned = await client.query(
        `select delivery_status, status, kitchen_status from public.restaurant_orders where id = $1`,
        [orderId],
      );
      assert.equal(assigned.rows[0].status, "ready");
      assert.equal(assigned.rows[0].kitchen_status, "ready");
      assert.equal(assigned.rows[0].delivery_status, "assigned");
      await asRole("authenticated", fx.userId, async () => {
        await client.query(`select * from public.restaurant_delivery_transition($1, 'picked_up')`, [orderId]);
        await client.query(`select * from public.restaurant_delivery_transition($1, 'out_for_delivery')`, [orderId]);
        await client.query(`select * from public.restaurant_delivery_transition($1, 'failed', 'customer absent')`, [orderId]);
      });
      const recovered = await client.query(
        `select status, delivery_status from public.restaurant_orders where id = $1`,
        [orderId],
      );
      assert.equal(recovered.rows[0].status, "ready");
      assert.equal(recovered.rows[0].delivery_status, "assigned");
      const history = await client.query(
        `select status from public.restaurant_delivery_assignments where order_id = $1 order by assigned_at, id`,
        [orderId],
      );
      assert.equal(history.rows.some((row) => row.status === "failed"), true);
      assert.equal(history.rows.filter((row) => row.status === "assigned").length, 1);
    });
  });

  it("retries dispatch from the existing worker tick", async () => {
    await inTx(async () => {
      await asRole("authenticated", fx.userId, async () => {
        await saveDriver("Tick Driver", "0100503");
        await client.query(`select * from public.restaurant_delivery_strategy_save($1, 'round_robin')`, [fx.branchId]);
        await client.query(
          `select public.restaurant_delivery_dispatch_settings_save($1, true, 1, 1, 1, true)`,
          [fx.branchId],
        );
        const order = await posOrder();
        await kitchenReady(order.id);
        fx.tickOrderId = order.id;
      });
      await asRole("service_role", null, async () => {
        const tick = await client.query(`select public.restaurant_delivery_dispatch_worker_tick(25) as result`);
        assert.equal(typeof tick.rows[0].result, "object");
      });
      const assigned = await client.query(
        `select delivery_status from public.restaurant_orders where id = $1`,
        [fx.tickOrderId],
      );
      assert.equal(assigned.rows[0].delivery_status, "assigned");
    });
  });

  it("routes a website cart from location and ignores a customer-selected branch", async () => {
    await inTx(async () => {
      const sessionKey = randomUUID();
      let cartId;
      await asRole("service_role", null, async () => {
        const holding = await client.query(`select public.restaurant_website_holding_branch($1) as id`, [fx.companyId]);
        assert.ok([fx.branchId, fx.otherBranchId].includes(holding.rows[0].id));
        const cart = await client.query(
          `select * from public.restaurant_cart_create($1, 'website', $2, 'en')`,
          [holding.rows[0].id, sessionKey],
        );
        cartId = cart.rows[0].id;
        await client.query(
          `select * from public.restaurant_cart_add_item($1, $2, 1, null, '{}'::uuid[], null, null, $3)`,
          [cartId, fx.productId, sessionKey],
        );
        const routed = await client.query(
          `select public.restaurant_website_route_fulfillment($1, $2, 'delivery', $3::jsonb) as result`,
          [cartId, sessionKey, JSON.stringify({ line1: "90 Other St", latitude: 30.10, longitude: 31.40 })],
        );
        assert.equal(routed.rows[0].result.branchId, fx.otherBranchId);
        cartId = routed.rows[0].result.cartId;
      });
      const stored = await client.query(`select branch_id, delivery_zone_id from public.restaurant_carts where id = $1`, [cartId]);
      assert.equal(stored.rows[0].branch_id, fx.otherBranchId);
      assert.equal(stored.rows[0].delivery_zone_id, fx.otherZoneId);
    });
  });

  it("lets only one concurrent assign win", async () => {
    await client.query("begin");
    fx = await seed();
    await client.query("commit");
    const left = new pg.Client({ connectionString: LOCAL_DB_URL });
    const right = new pg.Client({ connectionString: LOCAL_DB_URL });
    await left.connect();
    await right.connect();
    try {
      let orderId;
      let driverA;
      let driverB;
      await client.query("begin");
      await asRole("authenticated", fx.userId, async () => {
        driverA = (await saveDriver("Race A", "0100504")).id;
        driverB = (await saveDriver("Race B", "0100505")).id;
        const order = await posOrder();
        await kitchenReady(order.id);
        orderId = order.id;
      });
      await client.query("commit");
      const assign = async (db, driverId) => {
        await db.query("begin");
        try {
          await db.query(`select set_config('request.jwt.claim.sub', $1, true)`, [fx.userId]);
          await db.query(`select set_config('request.jwt.claim.role', 'authenticated', true)`);
          await db.query(`select set_config('request.jwt.claims', $1, true)`, [
            JSON.stringify({ sub: fx.userId, role: "authenticated" }),
          ]);
          await db.query("set local role authenticated");
          const result = await db.query(`select public.restaurant_delivery_assign($1, $2) as result`, [orderId, driverId]);
          await db.query("commit");
          return { ok: true, result: result.rows[0].result };
        } catch (error) {
          await db.query("rollback");
          return { ok: false, message: String(error.message) };
        }
      };
      const [first, second] = await Promise.all([assign(left, driverA), assign(right, driverB)]);
      const wins = [first, second].filter((row) => row.ok && row.result?.assigned);
      const losses = [first, second].filter((row) => !row.ok || row.result?.assigned !== true);
      assert.equal(wins.length, 1);
      assert.equal(losses.length, 1);
      const active = await client.query(
        `select count(*)::int as n from public.restaurant_delivery_assignments
         where order_id = $1 and status in ('assigned', 'picked_up', 'out_for_delivery')`,
        [orderId],
      );
      assert.equal(active.rows[0].n, 1);
    } finally {
      await left.end();
      await right.end();
      await client.query(
        `update public.restaurant_orders
         set status = 'cancelled'
         where company_id = $1 and status not in ('completed', 'cancelled')`,
        [fx.companyId],
      );
      fx = null;
    }
  });
});
