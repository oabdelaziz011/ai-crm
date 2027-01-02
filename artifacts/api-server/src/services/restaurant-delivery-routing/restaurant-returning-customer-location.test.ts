import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, before, describe, it } from "node:test";

const require = createRequire(new URL("../../../../../lib/db/package.json", import.meta.url));
const pg = require("pg") as {
  Client: new (config: { connectionString: string }) => {
    connect(): Promise<void>;
    end(): Promise<void>;
    query(sql: string, values?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }>;
  };
};

const LOCAL_DB = "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const LIVE_CUSTOMER = "b1ad7aae-e7ac-4dff-89fc-8590d39ea68f";

describe("returning customer location persistence", () => {
  const client = new pg.Client({ connectionString: LOCAL_DB });

  before(async () => {
    await client.connect();
  });

  after(async () => {
    await client.end();
  });

  it("keeps a new saved address and reusable coordinates on disposable rows, then rolls back", async () => {
    const liveBefore = await client.query(
      `select delivery_lat, delivery_lng from customers where id = $1`,
      [LIVE_CUSTOMER],
    );
    await client.query("begin");
    try {
      const scope = await client.query(`
        select c.id as company_id
        from companies c
        join customers existing on existing.company_id = c.id
        limit 1
      `);
      const companyId = String(scope.rows[0]?.company_id ?? "");
      assert.ok(companyId);
      const owner = await client.query(`select id as user_id from auth.users limit 1`);
      const inserted = await client.query(
        `insert into customers (company_id, user_id, name, phone)
         values ($1, $2, 'RETURN-TEST', '+201000009991')
         returning id`,
        [companyId, String(owner.rows[0]!.user_id)],
      );
      const customerId = String(inserted.rows[0]!.id);
      await client.query(
        `insert into customer_delivery_addresses
           (company_id, customer_id, is_default, label, street, building_number, floor, latitude, longitude)
         values
           ($1, $2, true, 'Home', 'Old Street', '9', '1', 30.01, 31.21),
           ($1, $2, false, 'Work', 'Work Street', '4', '3', null, null)`,
        [companyId, customerId],
      );
      const saved = await client.query(
        `insert into customer_delivery_addresses
           (company_id, customer_id, is_default, label, country, city, district, street, building_number, floor, apartment, landmark, latitude, longitude)
         values ($1, $2, false, 'New', 'EG', 'Cairo', 'Nasr City', 'New Street', '12', '2', '5', 'Mosque', 30.05, 31.23)
         returning id, latitude, longitude, is_default`,
        [companyId, customerId],
      );
      assert.equal(saved.rows[0]?.is_default, false);
      assert.equal(Number(saved.rows[0]?.latitude), 30.05);
      const addresses = await client.query(
        `select label, is_default, street, latitude
         from customer_delivery_addresses
         where company_id = $1 and customer_id = $2
         order by label`,
        [companyId, customerId],
      );
      assert.equal(addresses.rows.length, 3);
      assert.equal(addresses.rows.find((row) => row.label === "Home")?.street, "Old Street");
      assert.equal(addresses.rows.find((row) => row.label === "Home")?.is_default, true);

      const snapshot = {
        line1: "New Street 12",
        latitude: 30.05,
        longitude: 31.23,
        lat: 30.05,
        lng: 31.23,
      };
      const driverText = await client.query(
        `select concat_ws(
           ' ',
           $1::jsonb ->> 'line1',
           case
             when coalesce(nullif($1::jsonb ->> 'lat', ''), nullif($1::jsonb ->> 'latitude', '')) is not null
              and coalesce(nullif($1::jsonb ->> 'lng', ''), nullif($1::jsonb ->> 'longitude', '')) is not null
             then '(' || coalesce(nullif($1::jsonb ->> 'lat', ''), $1::jsonb ->> 'latitude')
               || ', ' || coalesce(nullif($1::jsonb ->> 'lng', ''), $1::jsonb ->> 'longitude') || ')'
             else null
           end
         ) as delivery_address`,
        [JSON.stringify(snapshot)],
      );
      assert.match(String(driverText.rows[0]?.delivery_address), /\(30\.05, 31\.23\)/);
      const historical = await client.query(
        `select concat_ws(
           ' ',
           $1::jsonb ->> 'line1',
           '(' || coalesce(nullif($1::jsonb ->> 'lat', ''), nullif($1::jsonb ->> 'latitude', ''))
             || ', ' || coalesce(nullif($1::jsonb ->> 'lng', ''), nullif($1::jsonb ->> 'longitude', '')) || ')'
         ) as delivery_address`,
        [JSON.stringify({ line1: "Old snapshot", latitude: 30.01, longitude: 31.21 })],
      );
      assert.match(String(historical.rows[0]?.delivery_address), /\(30\.01, 31\.21\)/);

      const foreign = await client.query(
        `select count(*)::int as count
         from customer_delivery_addresses
         where id = $1 and company_id <> $2`,
        [saved.rows[0]!.id, companyId],
      );
      assert.equal(foreign.rows[0]?.count, 0);
    } finally {
      await client.query("rollback");
    }
    const leftover = await client.query(`select count(*)::int as count from customers where name = 'RETURN-TEST'`);
    assert.equal(leftover.rows[0]?.count, 0);
    const liveAfter = await client.query(
      `select delivery_lat, delivery_lng from customers where id = $1`,
      [LIVE_CUSTOMER],
    );
    assert.deepEqual(liveAfter.rows[0], liveBefore.rows[0]);
  });
});
