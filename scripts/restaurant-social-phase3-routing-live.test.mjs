/**
 * Phase 3 pickup and delivery routing — live local RPC verification.
 * LOCAL ONLY. Fixtures roll back. Does not create orders or payments.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import pg from "../lib/db/node_modules/pg/lib/index.js";

const LOCAL_DB_URL = "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
if (LOCAL_DB_URL !== "postgresql://postgres:postgres@127.0.0.1:54322/postgres") {
  throw new Error("Refusing to run: Phase 3 routing live test is local-only.");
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

async function seedTenant(label) {
  await client.query(`select set_config('vault.provisioning_bootstrap', 'true', true)`);
  await client.query(`select set_config('valueor.allow_privileged_profile_update', 'on', true)`);
  await client.query(`select set_config('valueor.is_super_admin', 'true', true)`);
  const company = await client.query(
    `insert into public.companies (
       name, status, subscription_plan, subscription_status, company_type,
       approval_status, approval_requested_at, tenant_provisioning_status
     ) values ($1, 'Active', 'Basic', 'active', 'tenant', 'approved', now(), 'pending')
     returning id`,
    [`Phase3 route ${label} ${randomUUID()}`],
  );
  const companyId = company.rows[0].id;
  await client.query(
    `insert into public.restaurant_settings (
       company_id, enabled, business_type, default_currency, default_content_language,
       tax_percent, status, sequence_reset, kitchen_target_minutes
     ) values ($1, true, 'restaurant', 'EGP', 'en', 0, 'active', 'daily', 20)`,
    [companyId],
  );
  await client.query(
    `update public.company_resource_limits set max_branches = 10 where company_id = $1`,
    [companyId],
  );
  return companyId;
}

async function insertBranch(companyId, name, { pickup, delivery }) {
  const branch = await client.query(
    `insert into public.branches (company_id, name, timezone, status, city, country, latitude, longitude)
     values ($1, $2, 'Africa/Cairo', 'active', 'Cairo', 'EG', 30.05, 31.23)
     returning id`,
    [companyId, name],
  );
  const branchId = branch.rows[0].id;
  await client.query(
    `insert into public.restaurant_branch_settings (
       branch_id, company_id, accepting_orders, pickup_enabled, delivery_enabled,
       cod_enabled, online_payment_enabled
     ) values ($1, $2, true, $3, $4, true, false)`,
    [branchId, companyId, pickup, delivery],
  );
  return branchId;
}

async function insertZone(companyId, branchId, { name, fee, priority = 0 }) {
  const zone = await client.query(
    `insert into public.restaurant_delivery_zones (
       company_id, branch_id, name, delivery_fee, is_active, sort_order,
       coverage_kind, coverage, coverage_priority
     ) values ($1, $2, $3, $4, true, $5, 'circle', $6::jsonb, $5)
     returning id`,
    [
      companyId,
      branchId,
      name,
      fee,
      priority,
      JSON.stringify({ lat: 30.05, lng: 31.23, radius_m: 8000 }),
    ],
  );
  return zone.rows[0].id;
}

async function resolveDelivery(companyId, location) {
  const { rows } = await client.query(
    `select public.restaurant_delivery_route_resolve_for_company($1, $2::jsonb) as result`,
    [companyId, JSON.stringify(location)],
  );
  return rows[0].result;
}

async function resolvePickup(companyId, location) {
  const { rows } = await client.query(
    `select public.restaurant_pickup_route_resolve_for_company($1, $2::jsonb) as result`,
    [companyId, JSON.stringify(location)],
  );
  return rows[0].result;
}

const PIN = { latitude: 30.05, longitude: 31.23 };

describe("restaurant phase 3 pickup and delivery routing", () => {
  it("assigns a pickup-only branch for pickup and rejects delivery on that branch", async () => {
    await inTx(async () => {
      const companyId = await seedTenant("pickup-only");
      const branchId = await insertBranch(companyId, "Pickup Only", { pickup: true, delivery: false });
      const zoneId = await insertZone(companyId, branchId, { name: "Pickup zone", fee: 22 });
      const pickup = await resolvePickup(companyId, PIN);
      const delivery = await resolveDelivery(companyId, PIN);
      assert.equal(pickup.status, "COVERED");
      assert.equal(pickup.branchId, branchId);
      assert.equal(pickup.zoneId, zoneId);
      assert.equal(Number(pickup.deliveryFee), 0);
      assert.equal(delivery.status, "OUT_OF_COVERAGE");
      assert.equal(delivery.branchAssigned, false);
    });
  });

  it("keeps delivery routing unchanged for a delivery-only branch", async () => {
    await inTx(async () => {
      const companyId = await seedTenant("delivery-only");
      const branchId = await insertBranch(companyId, "Delivery Only", { pickup: false, delivery: true });
      await insertZone(companyId, branchId, { name: "Delivery zone", fee: 18 });
      const delivery = await resolveDelivery(companyId, PIN);
      const pickup = await resolvePickup(companyId, PIN);
      assert.equal(delivery.status, "COVERED");
      assert.equal(delivery.branchId, branchId);
      assert.equal(Number(delivery.deliveryFee), 18);
      assert.equal(pickup.status, "OUT_OF_COVERAGE");
    });
  });

  it("uses coverage priority for pickup and asks again when priority ties", async () => {
    await inTx(async () => {
      const companyId = await seedTenant("pickup-priority");
      const preferred = await insertBranch(companyId, "Preferred", { pickup: true, delivery: true });
      const other = await insertBranch(companyId, "Other", { pickup: true, delivery: true });
      await insertZone(companyId, preferred, { name: "Preferred", fee: 12, priority: 1 });
      await insertZone(companyId, other, { name: "Other", fee: 30, priority: 5 });
      const ranked = await resolvePickup(companyId, PIN);
      assert.equal(ranked.status, "COVERED");
      assert.equal(ranked.branchId, preferred);
      assert.equal(Number(ranked.deliveryFee), 0);

      await client.query(
        `update public.restaurant_delivery_zones set coverage_priority = 1 where company_id = $1`,
        [companyId],
      );
      const tied = await resolvePickup(companyId, PIN);
      assert.equal(tied.status, "NEEDS_PRECISE_LOCATION");
      assert.equal(tied.branchAssigned, false);
    });
  });

  it("rejects pickup outside coverage and does not create an order", async () => {
    await inTx(async () => {
      const companyId = await seedTenant("pickup-out");
      const branchId = await insertBranch(companyId, "Nasr", { pickup: true, delivery: true });
      await insertZone(companyId, branchId, { name: "Nasr", fee: 15 });
      const before = await client.query(
        `select count(*)::int as n from public.restaurant_orders where company_id = $1`,
        [companyId],
      );
      const result = await resolvePickup(companyId, { latitude: 29.9, longitude: 31.2 });
      const after = await client.query(
        `select count(*)::int as n from public.restaurant_orders where company_id = $1`,
        [companyId],
      );
      assert.equal(result.status, "OUT_OF_COVERAGE");
      assert.equal(result.branchAssigned, false);
      assert.equal(after.rows[0].n, before.rows[0].n);
    });
  });

  it("asks for a precise location when pickup coordinates are missing", async () => {
    await inTx(async () => {
      const companyId = await seedTenant("pickup-pin");
      const result = await resolvePickup(companyId, { address: "12 Tahrir" });
      assert.equal(result.status, "NEEDS_PRECISE_LOCATION");
      assert.equal(result.branchAssigned, false);
    });
  });

  it("does not route one company's pickup location onto another company's branch", async () => {
    await inTx(async () => {
      const companyA = await seedTenant("tenant-a");
      const companyB = await seedTenant("tenant-b");
      const branchA = await insertBranch(companyA, "A", { pickup: true, delivery: true });
      await insertZone(companyA, branchA, { name: "A zone", fee: 10 });
      const branchB = await insertBranch(companyB, "B", { pickup: true, delivery: true });
      await insertZone(companyB, branchB, { name: "B zone", fee: 40 });
      const result = await resolvePickup(companyA, PIN);
      assert.equal(result.status, "COVERED");
      assert.equal(result.branchId, branchA);
      assert.notEqual(result.branchId, branchB);
    });
  });
});
