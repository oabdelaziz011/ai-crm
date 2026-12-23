/**
 * Restaurant Phases 1–4 — live local RLS / RPC verification (migrations 533–536).
 *
 * LOCAL ONLY. Every scenario runs inside a transaction that is rolled back.
 * Run: node --test scripts/restaurant-module-rls-live.test.mjs
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import pg from "../lib/db/node_modules/pg/lib/index.js";

const LOCAL_DB_URL = "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
if (LOCAL_DB_URL !== "postgresql://postgres:postgres@127.0.0.1:54322/postgres") {
  throw new Error("Refusing to run: restaurant RLS test is local-only (127.0.0.1:54322).");
}

const RESTAURANT_PERMISSIONS = [
  "restaurant.settings.view",
  "restaurant.settings.manage",
  "restaurant.menu.view",
  "restaurant.menu.edit",
  "restaurant.menu.publish",
  "restaurant.orders.view",
  "restaurant.orders.manage",
];

const client = new pg.Client({ connectionString: LOCAL_DB_URL });

/** @type {null | Awaited<ReturnType<typeof seed>>} */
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
  } catch (error) {
    try {
      await client.query("rollback to savepoint sp_as_user");
    } catch {
      /* already aborted; outer expectError / inTx recovers */
    }
    throw error;
  } finally {
    try {
      await client.query("release savepoint sp_as_user");
    } catch {
      /* rolled back already */
    }
    try {
      await client.query("reset role");
      await client.query(`select set_config('request.jwt.claim.sub', '', true)`);
      await client.query(`select set_config('request.jwt.claim.role', '', true)`);
      await client.query(`select set_config('request.jwt.claims', '', true)`);
    } catch {
      /* aborted transaction — do not replace the original error */
    }
  }
}

async function asAnon(fn) {
  await client.query("savepoint sp_as_anon");
  try {
    await client.query(`select set_config('request.jwt.claim.role', 'anon', true)`);
    await client.query(`select set_config('request.jwt.claims', '{"role":"anon"}', true)`);
    await client.query("set local role anon");
    return await fn();
  } catch (error) {
    try {
      await client.query("rollback to savepoint sp_as_anon");
    } catch {
      /* already aborted */
    }
    throw error;
  } finally {
    try {
      await client.query("release savepoint sp_as_anon");
    } catch {
      /* rolled back */
    }
    try {
      await client.query("reset role");
      await client.query(`select set_config('request.jwt.claim.role', '', true)`);
      await client.query(`select set_config('request.jwt.claims', '', true)`);
    } catch {
      /* do not replace original error */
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

async function assertHiddenOrDenied(sql, params = []) {
  await client.query("savepoint sp_hidden");
  try {
    const { rows } = await client.query(sql, params);
    await client.query("release savepoint sp_hidden");
    assert.equal(rows.length, 0);
    return "zero-rows";
  } catch (error) {
    await client.query("rollback to savepoint sp_hidden");
    assert.match(String(error.message), /permission denied/i);
    return "permission-denied";
  }
}

async function insertCompany(label) {
  const { rows } = await client.query(
    `insert into public.companies (
       name, status, subscription_plan, subscription_status, company_type,
       approval_status, approval_requested_at, tenant_provisioning_status
     ) values ($1, 'Active', 'Basic', 'active', 'tenant', 'approved', now(), 'pending')
     returning id`,
    [`Restaurant RLS ${label} ${randomUUID()}`],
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
     set status = 'Active',
         approval_status = 'approved',
         subscription_status = 'active'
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
       $1::uuid,
       '00000000-0000-0000-0000-000000000000',
       'authenticated',
       'authenticated',
       $2,
       crypt('restaurant-rls-live', gen_salt('bf')),
       now(),
       '{"provider":"email","providers":["email"]}'::jsonb,
       '{"full_name":"Restaurant RLS"}'::jsonb,
       now(),
       now()
     )`,
    [userId, email],
  );
  return userId;
}

async function attachProfile(userId, companyId, email) {
  await client.query(
    `insert into public.profiles (id, user_id, email, company_id, is_active, is_super_admin, role)
     values ($1, $1, $2, $3, true, false, 'admin')
     on conflict (id) do update
       set company_id = excluded.company_id,
           email = excluded.email,
           is_active = true,
           is_super_admin = false,
           role = 'admin'`,
    [userId, email, companyId],
  );
}

async function grantRestaurantAdmin(userId, companyId) {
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
       values ($1, 'Admin', 'restaurant rls live', true, 'DEFAULT', 'admin')
       returning id`,
      [companyId],
    );
    roleId = created.rows[0].id;
  }
  await client.query(
    `insert into public.role_permissions (role_id, permission_id)
     select $1, p.id
     from public.permissions p
     where p.code = any($2::text[])
     on conflict do nothing`,
    [roleId, RESTAURANT_PERMISSIONS],
  );
  await client.query(
    `insert into public.user_roles (user_id, role_id) values ($1, $2) on conflict do nothing`,
    [userId, roleId],
  );
  return roleId;
}

async function seedCompany(label) {
  const companyId = await insertCompany(label);
  const email = `restaurant-rls-${label}-${randomUUID()}@example.test`;
  const userId = await insertAuthUser(email);
  await attachProfile(userId, companyId, email);
  await grantRestaurantAdmin(userId, companyId);
  await client.query(
    `insert into public.company_feature_overrides (
       company_id, feature_code, override_state, source, is_active, reason, starts_at
     ) values ($1, 'restaurants', 'enabled', 'manual', true, 'restaurant rls live test', now())
     on conflict (company_id, feature_code) where (is_active = true)
     do update set override_state = 'enabled', source = 'manual', reason = excluded.reason, starts_at = excluded.starts_at`,
    [companyId],
  );
  await client.query(
    `insert into public.restaurant_settings (
       company_id, enabled, business_type, default_currency, default_content_language,
       tax_percent, status
     ) values ($1, true, 'restaurant', 'USD', 'en', 0, 'active')`,
    [companyId],
  );
  const branch = await client.query(
    `insert into public.branches (company_id, name, timezone, is_primary)
     values ($1, $2, 'UTC', true)
     returning id`,
    [companyId, `${label} Main`],
  );
  const branchId = branch.rows[0].id;
  await client.query(
    `insert into public.restaurant_branch_settings (
       branch_id, company_id, accepting_orders, pickup_enabled, delivery_enabled,
       cod_enabled, online_payment_enabled
     ) values ($1, $2, true, true, true, true, false)`,
    [branchId, companyId],
  );
  return { companyId, userId, branchId, email };
}

async function seed() {
  await client.query(`select set_config('vault.provisioning_bootstrap', 'true', true)`);
  await client.query(`select set_config('valueor.allow_privileged_profile_update', 'on', true)`);

  const a = await seedCompany("A");
  const b = await seedCompany("B");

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
  const versionId = version.rows[0].id;
  await client.query(
    `insert into public.restaurant_item_profiles (
       product_id, company_id, menu_version_id, sort_order, is_published, source_language
     ) values ($1, $2, $3, 0, true, 'en')`,
    [productId, a.companyId, versionId],
  );
  const group = await client.query(
    `insert into public.restaurant_variant_groups (
       company_id, product_id, name, required, min_select, max_select, sort_order
     ) values ($1, $2, 'Size', false, 0, 1, 0)
     returning id`,
    [a.companyId, productId],
  );
  const variant = await client.query(
    `insert into public.restaurant_variants (
       company_id, group_id, name, price_delta, is_available, sort_order
     ) values ($1, $2, 'Regular', 0, true, 0)
     returning id`,
    [a.companyId, group.rows[0].id],
  );
  const modifierGroup = await client.query(
    `insert into public.restaurant_modifier_groups (
       company_id, product_id, name, min_select, max_select, sort_order
     ) values ($1, $2, 'Extras', 0, 1, 0)
     returning id`,
    [a.companyId, productId],
  );
  await client.query(
    `insert into public.restaurant_modifiers (
       company_id, group_id, name, price, is_available, sort_order
     ) values ($1, $2, 'Cheese', 1, true, 0)`,
    [a.companyId, modifierGroup.rows[0].id],
  );
  const zone = await client.query(
    `insert into public.restaurant_delivery_zones (
       company_id, branch_id, name, delivery_fee, is_active
     ) values ($1, $2, 'Downtown', 3.50, true)
     returning id`,
    [a.companyId, a.branchId],
  );

  const forced = await client.query(
    `select online_payment_enabled from public.restaurant_branch_settings where branch_id = $1`,
    [a.branchId],
  );
  assert.equal(forced.rows[0].online_payment_enabled, false);

  return {
    ...a,
    companyB: b.companyId,
    userB: b.userId,
    branchB: b.branchId,
    productId,
    versionId,
    variantGroupId: group.rows[0].id,
    variantId: variant.rows[0].id,
    zoneId: zone.rows[0].id,
  };
}

describe("Restaurant module RLS/RPC (serialized, one client)", { concurrency: false }, () => {
  it("1. anon cannot select restaurant_settings, restaurant_orders, or restaurant_carts", async () => {
    await inTx(async () => {
      await asAnon(async () => {
        for (const table of ["restaurant_settings", "restaurant_orders", "restaurant_carts"]) {
          const outcome = await assertHiddenOrDenied(`select 1 from public.${table} limit 1`);
          assert.ok(outcome === "zero-rows" || outcome === "permission-denied");
        }
      });
    });
  });

  it("2. anon cannot execute restaurant_cart_create or restaurant_menu_ensure_draft", async () => {
    await inTx(async () => {
      await asAnon(async () => {
        await expectError(
          () => client.query(`select public.restaurant_cart_create($1, 'internal', 'anon-session', 'en')`, [fx.branchId]),
          /permission denied/i,
        );
        await expectError(
          () => client.query(`select public.restaurant_menu_ensure_draft()`),
          /permission denied/i,
        );
      });
    });
  });

  it("3. user A can read restaurant settings and ensure a menu draft", async () => {
    await inTx(async () => {
      await asUser(fx.userId, async () => {
        const settings = await client.query(
          `select company_id, enabled, status, default_currency, default_content_language, tax_percent
           from public.restaurant_settings`,
        );
        assert.equal(settings.rows.length, 1);
        assert.equal(settings.rows[0].company_id, fx.companyId);
        assert.equal(settings.rows[0].enabled, true);
        assert.equal(settings.rows[0].status, "active");
        assert.equal(settings.rows[0].default_currency, "USD");
        assert.equal(settings.rows[0].default_content_language, "en");
        assert.equal(Number(settings.rows[0].tax_percent), 0);

        const branches = await client.query(`select * from public.restaurant_accessible_branches()`);
        assert.ok(branches.rows.some((row) => row.id === fx.branchId));

        const draft = await client.query(`select * from public.restaurant_menu_ensure_draft()`);
        assert.equal(draft.rows[0].company_id, fx.companyId);
        assert.equal(draft.rows[0].status, "draft");
      });
    });
  });

  it("4. user B cannot see company A restaurant_settings", async () => {
    await inTx(async () => {
      await asUser(fx.userB, async () => {
        const visible = await client.query(
          `select company_id from public.restaurant_settings where company_id = $1`,
          [fx.companyId],
        );
        assert.equal(visible.rows.length, 0);
        const all = await client.query(`select company_id from public.restaurant_settings`);
        assert.ok(all.rows.every((row) => row.company_id !== fx.companyId));
        assert.ok(all.rows.some((row) => row.company_id === fx.companyB));
      });
    });
  });

  it("5. user B cannot archive company A's menu product", async () => {
    await inTx(async () => {
      await asUser(fx.userB, async () => {
        await expectError(
          () => client.query(`select public.restaurant_menu_item_archive($1)`, [fx.productId]),
          /item_forbidden|restaurant_menu_forbidden|version_not_editable/,
        );
      });
      const product = await client.query(
        `select deleted_at, is_active from public.catalog_products where id = $1`,
        [fx.productId],
      );
      assert.equal(product.rows[0].deleted_at, null);
      assert.equal(product.rows[0].is_active, true);
    });
  });

  it("6. user A creates, prices, and idempotently confirms an order without sales_orders", async () => {
    await inTx(async () => {
      const beforeSales = await client.query(`select count(*)::int as n from public.sales_orders`);
      const sessionKey = `sess-${randomUUID()}`;
      const idempotencyKey = `idem-${randomUUID()}`;

      const order = await asUser(fx.userId, async () => {
        const cart = await client.query(
          `select * from public.restaurant_cart_create($1, 'internal', $2, 'en')`,
          [fx.branchId, sessionKey],
        );
        assert.equal(cart.rows[0].company_id, fx.companyId);
        assert.equal(cart.rows[0].branch_id, fx.branchId);
        assert.equal(cart.rows[0].status, "open");
        const cartId = cart.rows[0].id;

        await client.query(
          `select * from public.restaurant_cart_set_fulfillment($1, 'pickup', null, null, $2)`,
          [cartId, sessionKey],
        );
        await client.query(
          `select * from public.restaurant_cart_add_item($1, $2, 2, null, null, null, null, $3)`,
          [cartId, fx.productId, sessionKey],
        );
        const priced = await client.query(`select public.restaurant_cart_price($1, $2) as breakdown`, [
          cartId,
          sessionKey,
        ]);
        const breakdown = priced.rows[0].breakdown;
        assert.equal(Number(breakdown.subtotal), 20);
        assert.equal(Number(breakdown.delivery_fee), 0);
        assert.equal(Number(breakdown.tax_amount), 0);
        assert.equal(Number(breakdown.total), 20);
        assert.equal(breakdown.currency, "USD");

        const first = await client.query(
          `select * from public.restaurant_order_confirm($1, $2, $3)`,
          [cartId, idempotencyKey, sessionKey],
        );
        const second = await client.query(
          `select * from public.restaurant_order_confirm($1, $2, $3)`,
          [cartId, idempotencyKey, sessionKey],
        );
        assert.equal(first.rows[0].id, second.rows[0].id);
        assert.equal(first.rows[0].company_id, fx.companyId);
        assert.equal(first.rows[0].payment_status, "cod_pending");
        assert.equal(Number(first.rows[0].total), 20);
        return first.rows[0].id;
      });

      const orders = await client.query(
        `select count(*)::int as n from public.restaurant_orders where company_id = $1`,
        [fx.companyId],
      );
      assert.equal(orders.rows[0].n, 1);
      const afterSales = await client.query(`select count(*)::int as n from public.sales_orders`);
      assert.equal(afterSales.rows[0].n, beforeSales.rows[0].n);
      const row = await client.query(`select id from public.restaurant_orders where id = $1`, [order]);
      assert.equal(row.rows.length, 1);
    });
  });

  it("7. user A cannot create a cart on company B's branch", async () => {
    await inTx(async () => {
      await asUser(fx.userId, async () => {
        await expectError(
          () =>
            client.query(`select * from public.restaurant_cart_create($1, 'internal', $2, 'en')`, [
              fx.branchB,
              `sess-${randomUUID()}`,
            ]),
          /branch_forbidden/,
        );
      });
      const carts = await client.query(
        `select count(*)::int as n from public.restaurant_carts where branch_id = $1`,
        [fx.branchB],
      );
      assert.equal(carts.rows[0].n, 0);
    });
  });

  it("8. online_payment_enabled stays false when an update tries to set it", async () => {
    await inTx(async () => {
      const updated = await client.query(
        `update public.restaurant_branch_settings
         set online_payment_enabled = true
         where branch_id = $1
         returning online_payment_enabled`,
        [fx.branchId],
      );
      assert.equal(updated.rowCount, 1);
      assert.equal(updated.rows[0].online_payment_enabled, false);
      const stored = await client.query(
        `select online_payment_enabled from public.restaurant_branch_settings where branch_id = $1`,
        [fx.branchId],
      );
      assert.equal(stored.rows[0].online_payment_enabled, false);
    });
  });

  it("9. variant save on a published menu version fails version_not_editable", async () => {
    await inTx(async () => {
      const assertFn = await client.query(
        `select to_regprocedure('internal.restaurant_menu_assert_editable_product(uuid)') is not null as ok`,
      );
      assert.equal(assertFn.rows[0].ok, true, "restaurant_menu_assert_editable_product is missing");
      await asUser(fx.userId, async () => {
        await expectError(
          () =>
            client.query(`select * from public.restaurant_variant_save(null, $1, 'Large', 1.50, true, 1)`, [
              fx.variantGroupId,
            ]),
          /version_not_editable/,
        );
      });
      const version = await client.query(
        `select status from public.restaurant_menu_versions where id = $1`,
        [fx.versionId],
      );
      assert.equal(version.rows[0].status, "published");
      const variants = await client.query(
        `select count(*)::int as n from public.restaurant_variants where group_id = $1`,
        [fx.variantGroupId],
      );
      assert.equal(variants.rows[0].n, 1);
    });
  });
});
