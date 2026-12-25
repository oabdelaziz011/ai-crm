/**
 * Restaurant delivery routing — live local verification.
 *
 * LOCAL ONLY. Fixtures are created inside a transaction and rolled back.
 * Run: node --test scripts/restaurant-delivery-route-live.test.mjs
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import pg from "../lib/db/node_modules/pg/lib/index.js";

const LOCAL_DB_URL = "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
if (LOCAL_DB_URL !== "postgresql://postgres:postgres@127.0.0.1:54322/postgres") {
  throw new Error("Refusing to run: restaurant delivery routing live test is local-only.");
}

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

async function insertCompany(label) {
  const { rows } = await client.query(
    `insert into public.companies (
       name, status, subscription_plan, subscription_status, company_type,
       approval_status, approval_requested_at, tenant_provisioning_status
     ) values ($1, 'Active', 'Basic', 'active', 'tenant', 'approved', now(), 'pending')
     returning id`,
    [`Route ${label} ${randomUUID()}`],
  );
  return rows[0].id;
}

async function insertBranch(companyId, name, status = "active") {
  await client.query(`select set_config('valueor.is_super_admin', 'true', true)`);
  const branch = await client.query(
    `insert into public.branches (company_id, name, timezone, status, city, country, latitude, longitude)
     values ($1, $2, 'Africa/Cairo', $3, 'Cairo', 'EG', 30.05, 31.23)
     returning id`,
    [companyId, name, status],
  );
  const branchId = branch.rows[0].id;
  await client.query(
    `insert into public.restaurant_branch_settings (
       branch_id, company_id, accepting_orders, pickup_enabled, delivery_enabled,
       cod_enabled, online_payment_enabled
     ) values ($1, $2, true, true, true, true, false)`,
    [branchId, companyId],
  );
  return branchId;
}

async function insertZone(companyId, branchId, { name, fee, lat, lng, radius = 2500, priority = 0, active = true }) {
  const zone = await client.query(
    `insert into public.restaurant_delivery_zones (
       company_id, branch_id, name, delivery_fee, is_active, sort_order,
       coverage_kind, coverage, coverage_priority
     ) values ($1, $2, $3, $4, $5, $6, 'circle', $7::jsonb, $8)
     returning id`,
    [
      companyId,
      branchId,
      name,
      fee,
      active,
      priority,
      JSON.stringify({ lat, lng, radius_m: radius }),
      priority,
    ],
  );
  return zone.rows[0].id;
}

async function resolve(companyId, location) {
  const { rows } = await client.query(
    `select public.restaurant_delivery_route_resolve_for_company($1, $2::jsonb) as result`,
    [companyId, JSON.stringify(location)],
  );
  return rows[0].result;
}

async function seedTenant(label) {
  await client.query(`select set_config('vault.provisioning_bootstrap', 'true', true)`);
  await client.query(`select set_config('valueor.allow_privileged_profile_update', 'on', true)`);
  const companyId = await insertCompany(label);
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
  return companyId;
}

describe("restaurant delivery route resolve", () => {
  it("assigns the only covering branch and zone fee", async () => {
    await inTx(async () => {
      const companyId = await seedTenant("one");
      const branchId = await insertBranch(companyId, "Nasr");
      const zoneId = await insertZone(companyId, branchId, {
        name: "Nasr Circle",
        fee: 18,
        lat: 30.0561,
        lng: 31.3301,
        priority: 1,
      });
      const result = await resolve(companyId, {
        country: "EG",
        governorate: "Cairo",
        city: "Nasr City",
        district: "Seventh District",
        address: "12 Abbas El Akkad",
        latitude: 30.0561,
        longitude: 31.3301,
      });
      assert.equal(result.status, "COVERED");
      assert.equal(result.branchId, branchId);
      assert.equal(result.zoneId, zoneId);
      assert.equal(Number(result.deliveryFee), 18);
      assert.equal(result.currency, "EGP");
      assert.equal(result.location.governorateCode, "C");
    });
  });

  it("returns OUT_OF_COVERAGE and creates no order", async () => {
    await inTx(async () => {
      const companyId = await seedTenant("out");
      const branchId = await insertBranch(companyId, "Nasr");
      await insertZone(companyId, branchId, {
        name: "Nasr Circle",
        fee: 18,
        lat: 30.0561,
        lng: 31.3301,
      });
      const before = await client.query(
        `select count(*)::int as n from public.restaurant_orders where company_id = $1`,
        [companyId],
      );
      const result = await resolve(companyId, { latitude: 29.9, longitude: 31.2 });
      const after = await client.query(
        `select count(*)::int as n from public.restaurant_orders where company_id = $1`,
        [companyId],
      );
      assert.equal(result.status, "OUT_OF_COVERAGE");
      assert.equal(result.branchAssigned, false);
      assert.equal(result.branchId, undefined);
      assert.match(result.message, /outside our delivery coverage/);
      assert.equal(after.rows[0].n, before.rows[0].n);
    });
  });

  it("uses configured priority when two branches cover the same point", async () => {
    await inTx(async () => {
      const companyId = await seedTenant("priority");
      const preferred = await insertBranch(companyId, "Preferred");
      const other = await insertBranch(companyId, "Other");
      const preferredZone = await insertZone(companyId, preferred, {
        name: "Preferred",
        fee: 12,
        lat: 30.05,
        lng: 31.23,
        radius: 8000,
        priority: 1,
      });
      await insertZone(companyId, other, {
        name: "Other",
        fee: 30,
        lat: 30.05,
        lng: 31.23,
        radius: 8000,
        priority: 5,
      });
      const result = await resolve(companyId, { latitude: 30.05, longitude: 31.23 });
      assert.equal(result.status, "COVERED");
      assert.equal(result.branchId, preferred);
      assert.equal(result.zoneId, preferredZone);
      assert.equal(Number(result.deliveryFee), 12);
    });
  });

  it("asks for a precise location when equal-priority branches overlap", async () => {
    await inTx(async () => {
      const companyId = await seedTenant("ambiguous");
      const first = await insertBranch(companyId, "First");
      const second = await insertBranch(companyId, "Second");
      await insertZone(companyId, first, {
        name: "First",
        fee: 10,
        lat: 30.05,
        lng: 31.23,
        radius: 8000,
        priority: 2,
      });
      await insertZone(companyId, second, {
        name: "Second",
        fee: 11,
        lat: 30.05,
        lng: 31.23,
        radius: 8000,
        priority: 2,
      });
      const result = await resolve(companyId, { latitude: 30.05, longitude: 31.23 });
      assert.equal(result.status, "NEEDS_PRECISE_LOCATION");
      assert.equal(result.reason, "ambiguous_coverage");
      assert.equal(result.branchAssigned, false);
      assert.equal(result.branchId, undefined);
    });
  });

  it("asks for a precise location when coordinates are missing", async () => {
    await inTx(async () => {
      const companyId = await seedTenant("nocoords");
      const branchId = await insertBranch(companyId, "Nasr");
      await insertZone(companyId, branchId, {
        name: "Nasr Circle",
        fee: 18,
        lat: 30.0561,
        lng: 31.3301,
      });
      const result = await resolve(companyId, {
        country: "EG",
        governorate: "Cairo",
        city: "Nasr City",
        address: "Abbas El Akkad",
      });
      assert.equal(result.status, "NEEDS_PRECISE_LOCATION");
      assert.equal(result.reason, "coordinates_required");
      assert.equal(result.branchAssigned, false);
      assert.equal(result.branchId, undefined);
      assert.equal(result.location?.latitude ?? null, null);
      assert.equal(result.location?.longitude ?? null, null);
      assert.match(result.message, /share your location or drop a precise map pin/i);
    });
  });

  it("ignores inactive zones and inactive branches", async () => {
    await inTx(async () => {
      const companyId = await seedTenant("inactive");
      const inactiveBranch = await insertBranch(companyId, "Closed", "inactive");
      const activeBranch = await insertBranch(companyId, "Open");
      await insertZone(companyId, inactiveBranch, {
        name: "Closed zone",
        fee: 9,
        lat: 30.05,
        lng: 31.23,
        radius: 8000,
      });
      await insertZone(companyId, activeBranch, {
        name: "Inactive zone",
        fee: 9,
        lat: 30.05,
        lng: 31.23,
        radius: 8000,
        active: false,
      });
      const result = await resolve(companyId, { latitude: 30.05, longitude: 31.23 });
      assert.equal(result.status, "OUT_OF_COVERAGE");
      assert.equal(result.branchAssigned, false);
    });
  });

  it("keeps zone ownership on the matching branch and never picks another tenant", async () => {
    await inTx(async () => {
      const companyA = await seedTenant("tenant-a");
      const companyB = await seedTenant("tenant-b");
      const branchA = await insertBranch(companyA, "A");
      const branchB = await insertBranch(companyB, "B");
      const zoneA = await insertZone(companyA, branchA, {
        name: "A zone",
        fee: 15,
        lat: 30.05,
        lng: 31.23,
        radius: 8000,
      });
      await insertZone(companyB, branchB, {
        name: "B zone",
        fee: 40,
        lat: 30.05,
        lng: 31.23,
        radius: 8000,
      });
      const resultA = await resolve(companyA, { latitude: 30.05, longitude: 31.23 });
      const resultB = await resolve(companyB, { latitude: 30.05, longitude: 31.23 });
      assert.equal(resultA.branchId, branchA);
      assert.equal(resultA.zoneId, zoneA);
      assert.equal(Number(resultA.deliveryFee), 15);
      assert.equal(resultB.branchId, branchB);
      assert.notEqual(resultB.zoneId, zoneA);
      assert.equal(Number(resultB.deliveryFee), 40);
    });
  });

  it("saves customer location on the existing CRM record without merging by name", async () => {
    await inTx(async () => {
      const companyId = await seedTenant("crm");
      const userId = randomUUID();
      await client.query(
        `insert into auth.users (
           id, instance_id, aud, role, email, encrypted_password,
           email_confirmed_at, raw_app_meta_data, raw_user_meta_data,
           created_at, updated_at
         ) values (
           $1::uuid, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
           $2, crypt('route-live', gen_salt('bf')), now(),
           '{"provider":"email","providers":["email"]}'::jsonb,
           '{"full_name":"Route"}'::jsonb, now(), now()
         )`,
        [userId, `route-${randomUUID()}@example.test`],
      );
      const first = await client.query(
        `insert into public.customers (user_id, company_id, name, phone, source)
         values ($1, $2, 'Nour', '01000000001', 'whatsapp') returning id`,
        [userId, companyId],
      );
      const second = await client.query(
        `insert into public.customers (user_id, company_id, name, phone, source)
         values ($1, $2, 'Nour', '01000000002', 'whatsapp') returning id`,
        [userId, companyId],
      );
      const saved = await client.query(
        `select public.restaurant_customer_delivery_location_save($1, $2::jsonb, 'whatsapp', null) as result`,
        [
          first.rows[0].id,
          JSON.stringify({
            country: "EG",
            governorateCode: "EG-C",
            city: "Nasr City",
            district: "Seventh",
            address: "12 Abbas",
            latitude: 30.0561,
            longitude: 31.3301,
          }),
        ],
      );
      const untouched = await client.query(
        `select delivery_address, delivery_lat from public.customers where id = $1`,
        [second.rows[0].id],
      );
      assert.equal(saved.rows[0].result.customerId, first.rows[0].id);
      assert.equal(saved.rows[0].result.location.governorateCode, "C");
      assert.equal(saved.rows[0].result.location.city, "Nasr City");
      assert.equal(Number(saved.rows[0].result.location.latitude), 30.0561);
      assert.equal(untouched.rows[0].delivery_address, null);
      assert.equal(untouched.rows[0].delivery_lat, null);
    });
  });

  it("keeps branch, zone, fee, and address snapshots after later configuration edits", async () => {
    await inTx(async () => {
      const companyId = await seedTenant("snapshot");
      const branchId = await insertBranch(companyId, "Snapshot Branch");
      const zoneId = await insertZone(companyId, branchId, {
        name: "Original Zone",
        fee: 18,
        lat: 30.0561,
        lng: 31.3301,
      });
      const order = await client.query(
        `insert into public.restaurant_orders (
           company_id, branch_id, order_number, source_channel, fulfillment_method,
           delivery_zone_id, delivery_address_snapshot, currency, subtotal, delivery_fee,
           tax_amount, total, pricing_breakdown, status, payment_status, fulfillment_status,
           idempotency_key
         ) values (
           $1, $2, $3, 'whatsapp', 'delivery', $4, $5::jsonb, 'EGP', 50, 18, 0, 68,
           '{"delivery_fee":18}'::jsonb, 'pending', 'cod_pending', 'pending', $6
         ) returning id, branch_snapshot, delivery_zone_snapshot, delivery_address_snapshot, delivery_fee`,
        [
          companyId,
          branchId,
          `R-ROUTE-${randomUUID().slice(0, 8)}`,
          zoneId,
          JSON.stringify({
            country: "EG",
            governorate: "Cairo",
            governorateCode: "C",
            city: "Nasr City",
            district: "Seventh",
            address: "12 Abbas",
            latitude: 30.0561,
            longitude: 31.3301,
          }),
          `route-${randomUUID()}`,
        ],
      );
      await client.query(
        `update public.restaurant_delivery_zones set name = 'Edited Zone', delivery_fee = 99 where id = $1`,
        [zoneId],
      );
      await client.query(`update public.branches set name = 'Edited Branch' where id = $1`, [branchId]);
      const after = await client.query(
        `select branch_snapshot, delivery_zone_snapshot, delivery_address_snapshot, delivery_fee
         from public.restaurant_orders where id = $1`,
        [order.rows[0].id],
      );
      assert.equal(after.rows[0].branch_snapshot.name, "Snapshot Branch");
      assert.equal(after.rows[0].delivery_zone_snapshot.name, "Original Zone");
      assert.equal(Number(after.rows[0].delivery_zone_snapshot.deliveryFee), 18);
      assert.equal(Number(after.rows[0].delivery_fee), 18);
      assert.equal(after.rows[0].delivery_address_snapshot.address, "12 Abbas");
      await assert.rejects(
        () => client.query(
          `update public.restaurant_orders set delivery_zone_snapshot = '{"name":"hack"}'::jsonb where id = $1`,
          [order.rows[0].id],
        ),
        /order_snapshot_immutable/,
      );
    });
  });
});
