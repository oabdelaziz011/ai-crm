/**
 * Delivery zone coverage priority — live local RPC verification.
 *
 * LOCAL ONLY. Fixtures are created inside a transaction and rolled back.
 * Run: node --test scripts/restaurant-delivery-zone-priority-live.test.mjs
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import pg from "../lib/db/node_modules/pg/lib/index.js";

const LOCAL_DB_URL = "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
if (LOCAL_DB_URL !== "postgresql://postgres:postgres@127.0.0.1:54322/postgres") {
  throw new Error("Refusing to run: restaurant zone priority live test is local-only.");
}

const ADMIN_PERMISSIONS = [
  "restaurant.settings.view",
  "restaurant.settings.manage",
  "restaurant.orders.view",
  "restaurant.orders.manage",
];

const VIEW_PERMISSIONS = [
  "restaurant.settings.view",
  "restaurant.orders.view",
];

const client = new pg.Client({ connectionString: LOCAL_DB_URL });

before(async () => {
  await client.connect();
});

after(async () => {
  await client.end();
});

async function inTx(fn) {
  await client.query("begin");
  try {
    return await fn();
  } finally {
    await client.query("rollback");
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
      /* already aborted */
    }
    throw error;
  } finally {
    try {
      await client.query("reset role");
      await client.query(`select set_config('request.jwt.claim.sub', '', true)`);
      await client.query(`select set_config('request.jwt.claim.role', '', true)`);
      await client.query(`select set_config('request.jwt.claims', '', true)`);
      await client.query("release savepoint sp_as_user");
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
    [`Zone priority ${label} ${randomUUID()}`],
  );
  return rows[0].id;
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
       $2, crypt('restaurant-zone-priority-live', gen_salt('bf')), now(),
       '{"provider":"email","providers":["email"]}'::jsonb,
       '{"full_name":"Zone priority"}'::jsonb, now(), now()
     )`,
    [userId, email],
  );
  return userId;
}

async function grantPermissions(companyId, userId, permissions, label) {
  const email = `zone-priority-${label}-${randomUUID()}@example.test`;
  await client.query(
    `insert into public.profiles (id, user_id, email, company_id, is_active, is_super_admin, role)
     values ($1, $1, $2, $3, true, false, 'admin')
     on conflict (id) do update
       set company_id = excluded.company_id, email = excluded.email, is_active = true,
           is_super_admin = false, role = 'admin'`,
    [userId, email, companyId],
  );
  const existing = permissions.includes("restaurant.orders.manage")
    ? await client.query(
      `select id from public.roles
       where company_id = $1 and role_type = 'DEFAULT' and template_key = 'admin'
       limit 1`,
      [companyId],
    )
    : { rows: [] };
  let roleId = existing.rows[0]?.id;
  if (!roleId) {
    const created = permissions.includes("restaurant.orders.manage")
      ? await client.query(
        `insert into public.roles (company_id, name, description, is_system, role_type, template_key)
         values ($1, 'Admin', 'zone priority live', true, 'DEFAULT', 'admin')
         returning id`,
        [companyId],
      )
      : await client.query(
        `insert into public.roles (company_id, name, description, is_system, role_type, template_key)
         values ($1, $2, 'zone priority live viewer', false, 'CUSTOM', null)
         returning id`,
        [companyId, `Zone viewer ${randomUUID().slice(0, 8)}`],
      );
    roleId = created.rows[0].id;
  }
  await client.query(
    `insert into public.role_permissions (role_id, permission_id)
     select $1, p.id from public.permissions p where p.code = any($2::text[])
     on conflict do nothing`,
    [roleId, permissions],
  );
  await client.query(
    `insert into public.user_roles (user_id, role_id) values ($1, $2) on conflict do nothing`,
    [userId, roleId],
  );
}

async function seedTenant(label, permissions = ADMIN_PERMISSIONS) {
  await client.query(`select set_config('vault.provisioning_bootstrap', 'true', true)`);
  await client.query(`select set_config('valueor.allow_privileged_profile_update', 'on', true)`);
  await client.query(`select set_config('valueor.is_super_admin', 'true', true)`);
  const companyId = await insertCompany(label);
  const subFn = await client.query(
    `select to_regprocedure('public._ensure_company_subscription_row(uuid)') is not null as ok`,
  );
  if (subFn.rows[0].ok) {
    await client.query(`select public._ensure_company_subscription_row($1)`, [companyId]);
  }
  await client.query(
    `update public.companies
     set status = 'Active', approval_status = 'approved', subscription_status = 'active'
     where id = $1`,
    [companyId],
  );
  await client.query(
    `insert into public.company_feature_overrides (
       company_id, feature_code, override_state, source, is_active, reason, starts_at
     ) values ($1, 'restaurants', 'enabled', 'manual', true, 'zone priority live test', now())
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
  await client.query(
    `update public.company_resource_limits
     set max_branches = 10
     where company_id = $1`,
    [companyId],
  );
  const userId = await insertAuthUser(`zone-priority-${label}-${randomUUID()}@example.test`);
  await grantPermissions(companyId, userId, permissions, label);
  const branch = await client.query(
    `insert into public.branches (company_id, name, timezone, status, city, country, latitude, longitude)
     values ($1, $2, 'Africa/Cairo', 'active', 'Cairo', 'EG', 30.05, 31.23)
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
  const zone = await client.query(
    `insert into public.restaurant_delivery_zones (
       company_id, branch_id, name, delivery_fee, is_active, sort_order,
       coverage_kind, coverage, coverage_priority
     ) values ($1, $2, $3, 18, true, 4, 'circle', $4::jsonb, 5)
     returning id, coverage_priority, sort_order, coverage_kind, coverage, delivery_fee, name`,
    [companyId, branchId, `${label} Zone`, JSON.stringify({ lat: 30.0561, lng: 31.3301, radius_m: 2500 })],
  );
  return {
    companyId,
    userId,
    branchId,
    zone: zone.rows[0],
  };
}

async function saveZone(args) {
  const { rows } = await client.query(
    `select *
     from public.restaurant_delivery_zone_save(
       $1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9
     )`,
    [
      args.id,
      args.branchId,
      args.name,
      args.fee,
      args.active,
      args.sortOrder,
      args.coverageKind ?? null,
      args.coverage == null ? null : JSON.stringify(args.coverage),
      args.priority ?? null,
    ],
  );
  return rows[0];
}

describe("restaurant delivery zone coverage priority", () => {
  it("lets an authorized restaurant admin update priority and keeps zone configuration", async () => {
    await inTx(async () => {
      const tenant = await seedTenant("admin");
      const saved = await asUser(tenant.userId, () => saveZone({
        id: tenant.zone.id,
        branchId: tenant.branchId,
        name: tenant.zone.name,
        fee: tenant.zone.delivery_fee,
        active: true,
        sortOrder: tenant.zone.sort_order,
        coverageKind: tenant.zone.coverage_kind,
        coverage: tenant.zone.coverage,
        priority: 1,
      }));
      assert.equal(saved.coverage_priority, 1);
      assert.equal(saved.sort_order, 4);
      assert.equal(saved.coverage_kind, "circle");
      assert.equal(Number(saved.delivery_fee), 18);
      assert.equal(saved.coverage.radius_m, 2500);
      const listed = await asUser(tenant.userId, async () => {
        const { rows } = await client.query(
          `select id, coverage_priority, sort_order, coverage_kind
           from public.restaurant_delivery_zone_list($1)`,
          [tenant.branchId],
        );
        return rows[0];
      });
      assert.equal(listed.id, tenant.zone.id);
      assert.equal(listed.coverage_priority, 1);
      assert.equal(listed.sort_order, 4);
    });
  });

  it("preserves existing priority when a caller omits the new argument", async () => {
    await inTx(async () => {
      const tenant = await seedTenant("legacy");
      const saved = await asUser(tenant.userId, async () => {
        const { rows } = await client.query(
          `select *
           from public.restaurant_delivery_zone_save($1, $2, $3, $4, $5, $6)`,
          [tenant.zone.id, tenant.branchId, tenant.zone.name, 18, true, 4],
        );
        return rows[0];
      });
      assert.equal(saved.coverage_priority, 5);
      assert.equal(saved.coverage_kind, "circle");
    });
  });

  it("rejects a negative coverage priority", async () => {
    await inTx(async () => {
      const tenant = await seedTenant("invalid");
      await assert.rejects(
        () => asUser(tenant.userId, () => saveZone({
          id: tenant.zone.id,
          branchId: tenant.branchId,
          name: tenant.zone.name,
          fee: 18,
          active: true,
          sortOrder: 4,
          priority: -1,
        })),
        /invalid_coverage_priority/,
      );
      const current = await client.query(
        `select coverage_priority from public.restaurant_delivery_zones where id = $1`,
        [tenant.zone.id],
      );
      assert.equal(current.rows[0].coverage_priority, 5);
    });
  });

  it("rejects priority updates from a user without manage permission", async () => {
    await inTx(async () => {
      const tenant = await seedTenant("viewer", VIEW_PERMISSIONS);
      await assert.rejects(
        () => asUser(tenant.userId, () => saveZone({
          id: tenant.zone.id,
          branchId: tenant.branchId,
          name: tenant.zone.name,
          fee: 18,
          active: true,
          sortOrder: 4,
          priority: 1,
        })),
        /restaurant_orders_forbidden/,
      );
    });
  });

  it("rejects cross-tenant priority updates", async () => {
    await inTx(async () => {
      const owner = await seedTenant("owner");
      const outsider = await seedTenant("outsider");
      await assert.rejects(
        () => asUser(outsider.userId, () => saveZone({
          id: owner.zone.id,
          branchId: owner.branchId,
          name: owner.zone.name,
          fee: 18,
          active: true,
          sortOrder: 4,
          priority: 0,
        })),
        /branch_forbidden|zone_forbidden/,
      );
      const current = await client.query(
        `select coverage_priority from public.restaurant_delivery_zones where id = $1`,
        [owner.zone.id],
      );
      assert.equal(current.rows[0].coverage_priority, 5);
    });
  });
});
