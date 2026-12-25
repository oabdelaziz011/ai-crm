/**
 * Restaurant Phase 7 — live local RPC verification (migrations 539–547).
 *
 * LOCAL ONLY. Every scenario runs inside a transaction that is rolled back.
 * Run: node --test scripts/restaurant-phase7-live.test.mjs
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import pg from "../lib/db/node_modules/pg/lib/index.js";

const LOCAL_DB_URL = "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
if (LOCAL_DB_URL !== "postgresql://postgres:postgres@127.0.0.1:54322/postgres") {
  throw new Error("Refusing to run: restaurant Phase 7 live test is local-only (127.0.0.1:54322).");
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

async function asUser(sub, fn, db = client) {
  await db.query("savepoint sp_as_user");
  try {
    await db.query(`select set_config('request.jwt.claim.sub', $1, true)`, [sub]);
    await db.query(`select set_config('request.jwt.claim.role', 'authenticated', true)`);
    await db.query(`select set_config('request.jwt.claims', $1, true)`, [
      JSON.stringify({ sub, role: "authenticated" }),
    ]);
    await db.query("set local role authenticated");
    return await fn();
  } catch (error) {
    try {
      await db.query("rollback to savepoint sp_as_user");
    } catch {
      /* already aborted */
    }
    throw error;
  } finally {
    try {
      await db.query("release savepoint sp_as_user");
    } catch {
      /* rolled back */
    }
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

async function asService(fn) {
  await client.query("savepoint sp_as_service");
  try {
    await client.query(`select set_config('request.jwt.claim.role', 'service_role', true)`);
    await client.query(`select set_config('request.jwt.claims', '{"role":"service_role"}', true)`);
    await client.query("set local role service_role");
    return await fn();
  } finally {
    try {
      await client.query("release savepoint sp_as_service");
    } catch {
      /* rolled back */
    }
    try {
      await client.query("reset role");
      await client.query(`select set_config('request.jwt.claim.role', '', true)`);
      await client.query(`select set_config('request.jwt.claims', '', true)`);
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
    [`Restaurant P7 ${label} ${randomUUID()}`],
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
       $2, crypt('restaurant-p7-live', gen_salt('bf')), now(),
       '{"provider":"email","providers":["email"]}'::jsonb,
       '{"full_name":"Restaurant P7"}'::jsonb, now(), now()
     )`,
    [userId, email],
  );
  return userId;
}

async function seedCompany(label, timezone = "UTC") {
  const companyId = await insertCompany(label);
  const email = `restaurant-p7-${label}-${randomUUID()}@example.test`;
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
       values ($1, 'Admin', 'restaurant p7 live', true, 'DEFAULT', 'admin')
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
     ) values ($1, 'restaurants', 'enabled', 'manual', true, 'restaurant p7 live test', now())
     on conflict (company_id, feature_code) where (is_active = true)
     do update set override_state = 'enabled'`,
    [companyId],
  );
  await client.query(
    `insert into public.restaurant_settings (
       company_id, enabled, business_type, default_currency, default_content_language,
       tax_percent, status, sequence_reset, kitchen_target_minutes
     ) values ($1, true, 'restaurant', 'USD', 'en', 0, 'active', 'daily', 20)`,
    [companyId],
  );
  const branch = await client.query(
    `insert into public.branches (company_id, name, timezone, is_primary)
     values ($1, $2, $3, true) returning id`,
    [companyId, `${label} Main`, timezone],
  );
  const branchId = branch.rows[0].id;
  await client.query(
    `insert into public.restaurant_branch_settings (
       branch_id, company_id, accepting_orders, pickup_enabled, delivery_enabled,
       cod_enabled, online_payment_enabled
     ) values ($1, $2, true, true, true, true, false)`,
    [branchId, companyId],
  );
  return { companyId, userId, branchId };
}

async function seed() {
  await client.query(`select set_config('vault.provisioning_bootstrap', 'true', true)`);
  await client.query(`select set_config('valueor.allow_privileged_profile_update', 'on', true)`);
  const a = await seedCompany("A", "UTC");
  const b = await seedCompany("B", "UTC");
  const product = await client.query(
    `insert into public.catalog_products (
       company_id, product_type, name, sku, description, base_price, currency, is_active
     ) values ($1, 'restaurant_menu', 'House Burger', $2, 'Seed menu item', 10, 'USD', true)
     returning id`,
    [a.companyId, `RM-${randomUUID().slice(0, 8)}`],
  );
  const productId = product.rows[0].id;
  const version = await client.query(
    `insert into public.restaurant_menu_versions (
       company_id, version_number, status, label, published_at, published_by, created_by
     ) values ($1, 1, 'published', 'Live', now(), $2, $2)
     returning id`,
    [a.companyId, a.userId],
  );
  await client.query(
    `insert into public.restaurant_item_profiles (
       product_id, company_id, menu_version_id, sort_order, is_published, source_language
     ) values ($1, $2, $3, 0, true, 'en')`,
    [productId, a.companyId, version.rows[0].id],
  );
  const zone = await client.query(
    `insert into public.restaurant_delivery_zones (
       company_id, branch_id, name, delivery_fee, is_active
     ) values ($1, $2, 'Downtown', 3.50, true) returning id`,
    [a.companyId, a.branchId],
  );
  return {
    ...a,
    companyB: b.companyId,
    userB: b.userId,
    branchB: b.branchId,
    productId,
    zoneId: zone.rows[0].id,
  };
}

async function posOrder({ orderType, branchId = fx.branchId, tableId = null, paymentMethod = "cash" }) {
  const cart = await client.query(
    `select * from public.restaurant_pos_cart_create($1, $2, $3, 'en', null)`,
    [branchId, orderType, tableId],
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
    `select * from public.restaurant_pos_confirm($1, $2, $3)`,
    [row.id, `pos-${randomUUID()}`, paymentMethod],
  );
  return order.rows[0];
}

async function readyDelivery(orderId) {
  const ticket = await client.query(
    `select id from public.restaurant_kitchen_tickets where order_id = $1 order by sequence, created_at limit 1`,
    [orderId],
  );
  await client.query(`select * from public.restaurant_kitchen_transition($1, 'preparing')`, [ticket.rows[0].id]);
  await client.query(`select * from public.restaurant_kitchen_transition($1, 'ready')`, [ticket.rows[0].id]);
}

describe("Restaurant Phase 7 live RPCs", { concurrency: false }, () => {
  it("keeps merchant credentials company-scoped and hidden from authenticated reads", async () => {
    await inTx(async () => {
      await asUser(fx.userId, async () => {
        const saved = await client.query(
          `select public.restaurant_payment_account_save(
             'sandbox', 'test', array['card'], '{}'::jsonb, 'key-a', 'hmac-a', null
           ) as account`,
        );
        const account = saved.rows[0].account;
        assert.equal(account.has_api_key, true);
        assert.equal(account.api_key, undefined);
        assert.equal(JSON.stringify(account).includes("key-a"), false);
        assert.equal(JSON.stringify(account).includes("hmac-a"), false);
      });
      await asUser(fx.userB, async () => {
        const other = await client.query(`select public.restaurant_payment_account_get() as account`);
        assert.equal(other.rows[0].account.configured, false);
        assert.equal(other.rows[0].account.has_api_key ?? false, false);
      });
      await asUser(fx.userId, async () => {
        await expectError(
          () => client.query(`select credentials_encrypted from public.restaurant_merchant_payment_accounts`),
          /permission denied/i,
        );
        await expectError(
          () => client.query(`select public.restaurant_payment_credentials_for_provider($1)`, [fx.companyId]),
          /permission denied|restaurant_payments_forbidden/i,
        );
      });
      await asService(async () => {
        const creds = await client.query(
          `select public.restaurant_payment_credentials_for_provider($1) as creds`,
          [fx.companyId],
        );
        assert.equal(creds.rows[0].creds.company_id, fx.companyId);
        assert.equal(creds.rows[0].creds.api_key, "key-a");
        const other = await client.query(
          `select public.restaurant_payment_credentials_for_provider($1) as creds`,
          [fx.companyB],
        );
        assert.equal(other.rows[0].creds, null);
      });
      const enabled = await client.query(
        `update public.restaurant_branch_settings
         set online_payment_enabled = true
         where branch_id = $1
         returning online_payment_enabled`,
        [fx.branchId],
      );
      assert.equal(enabled.rows[0].online_payment_enabled, false);
    });
  });

  it("creates dine-in, takeaway and delivery POS orders on the shared order engine", async () => {
    await inTx(async () => {
      await asUser(fx.userId, async () => {
        const table = await client.query(
          `select * from public.restaurant_table_save(null, $1, 'T1', 4, true)`,
          [fx.branchId],
        );
        const dineIn = await posOrder({ orderType: "dine_in", tableId: table.rows[0].id });
        const takeaway = await posOrder({ orderType: "takeaway" });
        const delivery = await posOrder({ orderType: "delivery" });
        assert.equal(dineIn.order_type, "dine_in");
        assert.equal(dineIn.source_channel, "pos");
        assert.equal(dineIn.payment_status, "cod_pending");
        assert.equal(takeaway.order_type, "takeaway");
        assert.equal(delivery.order_type, "delivery");
        assert.equal(Number(delivery.delivery_fee), 3.5);
        assert.ok(dineIn.display_number >= 1);
        assert.notEqual(dineIn.order_number, takeaway.order_number);
        const occupied = await client.query(
          `select occupancy from public.restaurant_table_list($1) where id = $2`,
          [fx.branchId, table.rows[0].id],
        );
        assert.equal(occupied.rows[0].occupancy, "occupied");
        await expectError(
          () => client.query(
            `select * from public.restaurant_pos_cart_create($1, 'dine_in', $2, 'en', null)`,
            [fx.branchId, table.rows[0].id],
          ),
          /table_occupied/,
        );
      });
    });
  });

  it("appends dine-in items without duplicating kitchen tickets and closes after payment", async () => {
    await inTx(async () => {
      await asUser(fx.userId, async () => {
        const table = await client.query(
          `select * from public.restaurant_table_save(null, $1, 'T2', 2, true)`,
          [fx.branchId],
        );
        const order = await posOrder({ orderType: "dine_in", tableId: table.rows[0].id });
        const ticketsBefore = await client.query(
          `select count(*)::int as n from public.restaurant_kitchen_tickets where order_id = $1`,
          [order.id],
        );
        assert.equal(ticketsBefore.rows[0].n, 1);
        const first = await client.query(
          `select public.restaurant_pos_add_items_to_open_order($1, $2::jsonb, 'append-1') as result`,
          [order.id, JSON.stringify([{ product_id: fx.productId, quantity: 1 }])],
        );
        assert.equal(first.rows[0].result.replayed, false);
        const replay = await client.query(
          `select public.restaurant_pos_add_items_to_open_order($1, $2::jsonb, 'append-1') as result`,
          [order.id, JSON.stringify([{ product_id: fx.productId, quantity: 1 }])],
        );
        assert.equal(replay.rows[0].result.replayed, true);
        const ticketsAfter = await client.query(
          `select count(*)::int as n from public.restaurant_kitchen_tickets where order_id = $1`,
          [order.id],
        );
        assert.equal(ticketsAfter.rows[0].n, 2);
        const items = await client.query(
          `select count(*)::int as n from public.restaurant_order_items where order_id = $1`,
          [order.id],
        );
        assert.equal(items.rows[0].n, 2);
        await expectError(
          () => client.query(`select * from public.restaurant_table_close($1)`, [table.rows[0].id]),
          /table_has_unpaid_order/,
        );
        await client.query(`select * from public.restaurant_order_mark_cod_collected($1)`, [order.id]);
        const closed = await client.query(`select * from public.restaurant_table_close($1)`, [table.rows[0].id]);
        assert.equal(closed.rows[0].occupancy, "vacant");
      });
    });
  });

  it("allocates per-branch display numbers from the branch timezone and serializes concurrency", async () => {
    await inTx(async () => {
      await asUser(fx.userId, async () => {
        const first = await posOrder({ orderType: "takeaway" });
        const second = await posOrder({ orderType: "takeaway" });
        assert.equal(second.display_number, first.display_number + 1);
        assert.equal(String(first.display_date).slice(0, 10), String(second.display_date).slice(0, 10));
      });
      const dates = await client.query(
        `select
           (now() at time zone 'Pacific/Kiritimati')::date as east,
           (now() at time zone 'America/Los_Angeles')::date as west`,
      );
      await client.query(`update public.branches set timezone = 'Pacific/Kiritimati' where id = $1`, [fx.branchId]);
      await asUser(fx.userId, async () => {
        const east = await posOrder({ orderType: "takeaway" });
        assert.equal(String(east.display_date).slice(0, 10), String(dates.rows[0].east).slice(0, 10));
      });
      await client.query(`update public.branches set timezone = 'America/Los_Angeles' where id = $1`, [fx.branchId]);
      await asUser(fx.userId, async () => {
        const west = await posOrder({ orderType: "takeaway" });
        assert.equal(String(west.display_date).slice(0, 10), String(dates.rows[0].west).slice(0, 10));
      });
      await client.query(`update public.branches set timezone = 'UTC' where id = $1`, [fx.branchId]);
      const today = await client.query(`select (now() at time zone 'UTC')::date as today`);
      await client.query(
        `insert into public.restaurant_order_sequences (branch_id, business_date, company_id, last_number)
         values ($1, $2::date - 1, $3, 40)
         on conflict (branch_id, business_date) do update set last_number = 40`,
        [fx.branchId, today.rows[0].today, fx.companyId],
      );
      let nextDay;
      await asUser(fx.userId, async () => {
        nextDay = await posOrder({ orderType: "takeaway" });
      });
      const current = await client.query(
        `select last_number from public.restaurant_order_sequences
         where branch_id = $1 and business_date = $2::date`,
        [fx.branchId, today.rows[0].today],
      );
      assert.equal(Number(nextDay.display_number), Number(current.rows[0].last_number));
      assert.notEqual(Number(nextDay.display_number), 41);
    });

    const setup = new pg.Client({ connectionString: LOCAL_DB_URL });
    const left = new pg.Client({ connectionString: LOCAL_DB_URL });
    const right = new pg.Client({ connectionString: LOCAL_DB_URL });
    await setup.connect();
    await left.connect();
    await right.connect();
    let companyId = null;
    try {
      await setup.query(`select set_config('vault.provisioning_bootstrap', 'true', false)`);
      await setup.query(`select set_config('valueor.allow_privileged_profile_update', 'on', false)`);
      const company = await setup.query(
        `insert into public.companies (
           name, status, subscription_plan, subscription_status, company_type,
           approval_status, approval_requested_at, tenant_provisioning_status
         ) values ($1, 'Active', 'Basic', 'active', 'tenant', 'approved', now(), 'pending')
         returning id`,
        [`Restaurant P7 seq ${randomUUID()}`],
      );
      companyId = company.rows[0].id;
      await setup.query(
        `insert into public.restaurant_settings (
           company_id, enabled, business_type, default_currency, default_content_language,
           tax_percent, status, sequence_reset
         ) values ($1, true, 'restaurant', 'USD', 'en', 0, 'active', 'daily')`,
        [companyId],
      );
      const branch = await setup.query(
        `insert into public.branches (company_id, name, timezone, is_primary)
         values ($1, 'Seq', 'UTC', true) returning id`,
        [companyId],
      );
      const branchId = branch.rows[0].id;
      await left.query("begin");
      const first = await left.query(
        `select o_display_number from internal.restaurant_next_display_number($1, $2)`,
        [companyId, branchId],
      );
      const pending = right.query(
        `select o_display_number from internal.restaurant_next_display_number($1, $2)`,
        [companyId, branchId],
      );
      await new Promise((resolve) => setTimeout(resolve, 150));
      await left.query("commit");
      const second = await pending;
      assert.equal(Number(first.rows[0].o_display_number), 1);
      assert.equal(Number(second.rows[0].o_display_number), 2);
    } finally {
      await left.query("rollback").catch(() => {});
      await right.query("rollback").catch(() => {});
      if (companyId) {
        await setup.query(`delete from public.restaurant_order_sequences where company_id = $1`, [companyId]).catch(() => {});
        await setup.query(`delete from public.restaurant_settings where company_id = $1`, [companyId]).catch(() => {});
        await setup.query(`delete from public.branches where company_id = $1`, [companyId]).catch(() => {});
        await setup.query(`delete from public.companies where id = $1`, [companyId]).catch(() => {});
      }
      await setup.end();
      await left.end();
      await right.end();
    }
  });

  it("rejects served on a takeaway ticket and keeps kitchen status independent", async () => {
    await inTx(async () => {
      await asUser(fx.userId, async () => {
        const order = await posOrder({ orderType: "takeaway" });
        const ticket = await client.query(
          `select id, status from public.restaurant_kitchen_tickets where order_id = $1`,
          [order.id],
        );
        await client.query(`select * from public.restaurant_kitchen_transition($1, 'preparing')`, [ticket.rows[0].id]);
        await client.query(`select * from public.restaurant_kitchen_transition($1, 'ready')`, [ticket.rows[0].id]);
        await expectError(
          () => client.query(`select * from public.restaurant_kitchen_transition($1, 'served')`, [ticket.rows[0].id]),
          /invalid_kitchen_transition/,
        );
        const completed = await client.query(
          `select * from public.restaurant_kitchen_transition($1, 'completed')`,
          [ticket.rows[0].id],
        );
        assert.equal(completed.rows[0].status, "completed");
        const stored = await client.query(
          `select payment_status, kitchen_status from public.restaurant_orders where id = $1`,
          [order.id],
        );
        assert.equal(stored.rows[0].payment_status, "cod_pending");
        assert.equal(stored.rows[0].kitchen_status, "completed");
      });
    });
  });

  it("assigns delivery manually, by round robin and by quota, and blocks a second active assignment", async () => {
    await inTx(async () => {
      await asUser(fx.userId, async () => {
        const driverA = await client.query(
          `select * from public.restaurant_driver_save(
             null, 'Driver A', '0100', array[$1]::uuid[], array[$2]::uuid[], true, true, '{}'::jsonb, 8, 1
           )`,
          [fx.branchId, fx.zoneId],
        );
        const driverB = await client.query(
          `select * from public.restaurant_driver_save(
             null, 'Driver B', '0101', array[$1]::uuid[], array[$2]::uuid[], true, true, '{}'::jsonb, 3, 2
           )`,
          [fx.branchId, fx.zoneId],
        );
        const unavailable = await client.query(
          `select * from public.restaurant_driver_save(
             null, 'Driver C', '0102', array[$1]::uuid[], array[$2]::uuid[], true, false, '{}'::jsonb, 3, 1
           )`,
          [fx.branchId, fx.zoneId],
        );

        const manual = await posOrder({ orderType: "delivery" });
        await expectError(
          () => client.query(`select public.restaurant_delivery_assign($1, $2)`, [manual.id, driverA.rows[0].id]),
          /order_not_ready/,
        );
        await readyDelivery(manual.id);
        await expectError(
          () => client.query(`select public.restaurant_delivery_assign($1, $2)`, [manual.id, unavailable.rows[0].id]),
          /driver_unavailable|driver_not_available/,
        );
        const assigned = await client.query(
          `select public.restaurant_delivery_assign($1, $2) as result`,
          [manual.id, driverA.rows[0].id],
        );
        assert.equal(assigned.rows[0].result.assigned, true);
        const again = await client.query(
          `select public.restaurant_delivery_assign($1, $2) as result`,
          [manual.id, driverA.rows[0].id],
        );
        assert.equal(again.rows[0].result.reason, "already_assigned");
        await expectError(
          () => client.query(`select public.restaurant_delivery_assign($1, $2)`, [manual.id, driverB.rows[0].id]),
          /delivery_already_assigned/,
        );
        const reassigned = await client.query(
          `select public.restaurant_delivery_reassign($1, $2, 'driver called in') as result`,
          [manual.id, driverB.rows[0].id],
        );
        assert.equal(reassigned.rows[0].result.assigned, true);
        const history = await client.query(
          `select count(*)::int as n from public.restaurant_delivery_assignments where order_id = $1`,
          [manual.id],
        );
        assert.equal(history.rows[0].n, 2);

        await client.query(`select * from public.restaurant_delivery_strategy_save($1, 'round_robin')`, [fx.branchId]);
        const rr1 = await posOrder({ orderType: "delivery" });
        const rr2 = await posOrder({ orderType: "delivery" });
        await readyDelivery(rr1.id);
        await readyDelivery(rr2.id);
        const firstAuto = await client.query(`select public.restaurant_delivery_assign($1, null) as result`, [rr1.id]);
        const secondAuto = await client.query(`select public.restaurant_delivery_assign($1, null) as result`, [rr2.id]);
        assert.equal(firstAuto.rows[0].result.assigned, true);
        assert.equal(secondAuto.rows[0].result.assigned, true);
        assert.notEqual(
          firstAuto.rows[0].result.assignment.driver_id,
          secondAuto.rows[0].result.assignment.driver_id,
        );

        await client.query(`select * from public.restaurant_delivery_strategy_save($1, 'quota')`, [fx.branchId]);
      });
      await client.query(`update public.restaurant_drivers set quota_used = 0 where company_id = $1`, [fx.companyId]);
      await asUser(fx.userId, async () => {
        const q1 = await posOrder({ orderType: "delivery" });
        const q2 = await posOrder({ orderType: "delivery" });
        await readyDelivery(q1.id);
        await readyDelivery(q2.id);
        const quotaFirst = await client.query(`select public.restaurant_delivery_assign($1, null) as result`, [q1.id]);
        const quotaSecond = await client.query(`select public.restaurant_delivery_assign($1, null) as result`, [q2.id]);
        assert.equal(quotaFirst.rows[0].result.assigned, true, JSON.stringify(quotaFirst.rows[0].result));
        assert.equal(quotaSecond.rows[0].result.assigned, true, JSON.stringify(quotaSecond.rows[0].result));
        assert.notEqual(
          quotaFirst.rows[0].result.assignment.driver_id,
          quotaSecond.rows[0].result.assignment.driver_id,
        );
      });
    });
  });

  it("reports collected cash separately from unpaid cash and isolates tenants", async () => {
    await inTx(async () => {
      let unpaid;
      let collected;
      await asUser(fx.userId, async () => {
        unpaid = await posOrder({ orderType: "takeaway" });
        collected = await posOrder({ orderType: "takeaway" });
        await client.query(`select * from public.restaurant_order_mark_cod_collected($1)`, [collected.id]);
        const cancelled = await posOrder({ orderType: "takeaway" });
        await client.query(`select * from public.restaurant_cashier_transition_status($1, 'cancelled')`, [cancelled.id]);
        const report = await client.query(
          `select public.restaurant_report_summary($1::date, $2::date, $3, null, null, null, null, null) as report`,
          [unpaid.display_date, unpaid.display_date, fx.branchId],
        );
        const summary = report.rows[0].report;
        assert.equal(Number(summary.total_orders) >= 3, true);
        assert.equal(Number(summary.cancelled_orders) >= 1, true);
        assert.equal(Number(summary.cash_pending_amount) >= Number(unpaid.total), true);
        assert.equal(Number(summary.cash_collected) >= Number(collected.total), true);
        assert.equal(Number(summary.collected_revenue) >= Number(collected.total), true);
        assert.equal(Number(summary.collected_revenue) < Number(summary.total_sales) + Number(unpaid.total), true);
        const products = await client.query(
          `select * from public.restaurant_report_products($1::date, $2::date, $3)`,
          [unpaid.display_date, unpaid.display_date, fx.branchId],
        );
        assert.ok(products.rows.length >= 1);
      });
      await asUser(fx.userB, async () => {
        const report = await client.query(
          `select public.restaurant_report_summary($1::date, $2::date, null, null, null, null, null, null) as report`,
          [unpaid.display_date, unpaid.display_date],
        );
        assert.equal(Number(report.rows[0].report.total_orders), 0);
        await expectError(
          () => client.query(
            `select public.restaurant_report_summary($1::date, $2::date, $3, null, null, null, null, null)`,
            [unpaid.display_date, unpaid.display_date, fx.branchId],
          ),
          /branch_forbidden|restaurant_reports_forbidden/,
        );
      });
    });
  });

  it("applies a verified webhook once and ignores a mismatched amount", async () => {
    await inTx(async () => {
      await asUser(fx.userId, async () => {
        await client.query(
          `select public.restaurant_payment_account_save(
             'sandbox', 'test', array['card'], '{}'::jsonb, 'key-a', 'hmac-a', 'hook-a'
           )`,
        );
      });
      await asService(async () => {
        await client.query(
          `select public.restaurant_payment_account_mark_verified($1, true, null, null)`,
          [fx.companyId],
        );
      });
      await client.query(
        `update public.restaurant_branch_settings
         set online_payment_enabled = true
         where branch_id = $1`,
        [fx.branchId],
      );
      const enabled = await client.query(
        `select online_payment_enabled from public.restaurant_branch_settings where branch_id = $1`,
        [fx.branchId],
      );
      assert.equal(enabled.rows[0].online_payment_enabled, true);

      let order;
      await asUser(fx.userId, async () => {
        order = await posOrder({ orderType: "takeaway", paymentMethod: "online" });
        assert.equal(order.payment_status, "pending");
      });
      let attempt;
      await asService(async () => {
        const created = await client.query(
          `select * from public.restaurant_payment_attempt_create($1, $2, 'live-attempt-1', 'USD', 30)`,
          [fx.companyId, order.id],
        );
        attempt = created.rows[0];
        await client.query(
          `select * from public.restaurant_payment_attempt_set_checkout($1, 'prov-1', 'https://pay.example/1')`,
          [attempt.id],
        );
        const mismatch = await client.query(
          `select public.restaurant_payment_apply_webhook(
             $1, 'sandbox', 'evt-bad', 'paid', 1, 'USD', $2, $3, 'prov-1', 'txn-bad', '{}'::jsonb
           ) as result`,
          [fx.companyId, attempt.id, order.id],
        );
        assert.equal(mismatch.rows[0].result.applied, false);
        assert.equal(mismatch.rows[0].result.reason, "amount_mismatch");
        const paid = await client.query(
          `select public.restaurant_payment_apply_webhook(
             $1, 'sandbox', 'evt-ok', 'paid', $2, 'USD', $3, $4, 'prov-1', 'txn-ok', '{}'::jsonb
           ) as result`,
          [fx.companyId, attempt.amount, attempt.id, order.id],
        );
        assert.equal(paid.rows[0].result.applied, true);
        const duplicate = await client.query(
          `select public.restaurant_payment_apply_webhook(
             $1, 'sandbox', 'evt-ok', 'paid', $2, 'USD', $3, $4, 'prov-1', 'txn-ok', '{}'::jsonb
           ) as result`,
          [fx.companyId, attempt.amount, attempt.id, order.id],
        );
        assert.equal(duplicate.rows[0].result.applied, false);
        assert.equal(duplicate.rows[0].result.reason, "duplicate_event");
      });
      const stored = await client.query(
        `select payment_status from public.restaurant_orders where id = $1`,
        [order.id],
      );
      assert.equal(stored.rows[0].payment_status, "paid");
    });
  });

  it("refunds the remaining captured balance and rejects an over-refund", async () => {
    await inTx(async () => {
      let order;
      await asUser(fx.userId, async () => {
        order = await posOrder({ orderType: "takeaway", paymentMethod: "cash" });
        assert.equal(order.payment_status, "cod_pending");
        await client.query(`select * from public.restaurant_order_mark_cod_collected($1)`, [order.id]);
      });
      const paid = await client.query(
        `select total, payment_status from public.restaurant_orders where id = $1`,
        [order.id],
      );
      assert.equal(paid.rows[0].payment_status, "paid");
      const total = Number(paid.rows[0].total);
      assert.ok(total > 3);

      await asUser(fx.userId, async () => {
        const initial = await client.query(
          `select public.restaurant_payment_refund_balance($1) as balance`,
          [order.id],
        );
        assert.equal(Number(initial.rows[0].balance.captured), total);
        assert.equal(Number(initial.rows[0].balance.refunded), 0);
        assert.equal(Number(initial.rows[0].balance.remaining), total);

        const first = await client.query(
          `select * from public.restaurant_payment_refund($1, $2, 'partial', $3)`,
          [order.id, 1, `refund-partial-${order.id}`],
        );
        assert.equal(first.rows[0].status, "succeeded");
        assert.equal(Number(first.rows[0].amount), 1);

        const afterFirst = await client.query(
          `select public.restaurant_payment_refund_balance($1) as balance`,
          [order.id],
        );
        assert.equal(Number(afterFirst.rows[0].balance.refunded), 1);
        assert.equal(Number(afterFirst.rows[0].balance.remaining), total - 1);

        await expectError(
          () => client.query(
            `select * from public.restaurant_payment_refund($1, $2, 'too much', $3)`,
            [order.id, total, `refund-over-${order.id}`],
          ),
          /refund_exceeds_captured/,
        );

        const second = await client.query(
          `select * from public.restaurant_payment_refund($1, $2, 'second partial', $3)`,
          [order.id, 1, `refund-partial-2-${order.id}`],
        );
        assert.equal(Number(second.rows[0].amount), 1);
        const afterSecond = await client.query(
          `select public.restaurant_payment_refund_balance($1) as balance`,
          [order.id],
        );
        assert.equal(Number(afterSecond.rows[0].balance.refunded), 2);
        assert.equal(Number(afterSecond.rows[0].balance.remaining), total - 2);

        const rest = await client.query(
          `select * from public.restaurant_payment_refund($1, $2, 'remainder', $3)`,
          [order.id, total - 2, `refund-rest-${order.id}`],
        );
        assert.equal(Number(rest.rows[0].amount), total - 2);
        const closed = await client.query(
          `select public.restaurant_payment_refund_balance($1) as balance`,
          [order.id],
        );
        assert.equal(Number(closed.rows[0].balance.refunded), total);
        assert.equal(Number(closed.rows[0].balance.remaining), 0);

        await expectError(
          () => client.query(
            `select * from public.restaurant_payment_refund($1, 1, 'again', $2)`,
            [order.id, `refund-again-${order.id}`],
          ),
          /refund_exceeds_captured/,
        );
      });

      const stored = await client.query(
        `select payment_status from public.restaurant_orders where id = $1`,
        [order.id],
      );
      assert.equal(stored.rows[0].payment_status, "refunded");
      const refunded = await client.query(
        `select coalesce(sum(amount), 0) as total from public.restaurant_payment_refunds where order_id = $1 and status = 'succeeded'`,
        [order.id],
      );
      assert.equal(Number(refunded.rows[0].total), total);

      await asUser(fx.userB, async () => {
        await expectError(
          () => client.query(`select public.restaurant_payment_refund_balance($1)`, [order.id]),
          /order_not_found|restaurant_payments_forbidden/,
        );
      });
    });
  });
});
