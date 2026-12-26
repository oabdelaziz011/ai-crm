import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const sql = readFileSync(resolve(here, "../migrations/584_restaurant_notifications_order_tracking.sql"), "utf8");

describe("migration 584 restaurant notifications and tracking", () => {
  it("revokes tracking tokens and keeps the public payload free of staff fields", () => {
    assert.match(sql, /add column if not exists revoked_at timestamptz/);
    assert.match(sql, /t\.revoked_at is null/);
    assert.match(sql, /'kitchenProgress'/);
    assert.match(sql, /'deliveryProgress'/);
    assert.doesNotMatch(sql, /guest_contact/);
    assert.doesNotMatch(sql, /driver_name|driver_phone/);
  });

  it("defaults customer notifications off and does not drain old status messages", () => {
    assert.match(sql, /customer_order_notifications_enabled boolean not null default false/);
    assert.match(sql, /restaurant_order_customer_notifications/);
    assert.match(sql, /unverified_identity/);
    assert.doesNotMatch(sql, /from public\.restaurant_order_status_messages/);
    assert.doesNotMatch(sql, /update public\.restaurant_order_status_messages/);
    assert.doesNotMatch(sql, /guest_contact->>'phone'/);
  });
});
