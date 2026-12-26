import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const sql = readFileSync(resolve(here, "../migrations/592_restaurant_driver_notification_active_assignment.sql"), "utf8");
const receipt = readFileSync(resolve(here, "../migrations/595_restaurant_payment_receipt_ambiguous_acceptance.sql"), "utf8");

describe("migration 592 cancelled driver assignment", () => {
  it("resolves a cancelled assignment as assignment_inactive", () => {
    assert.match(sql, /v_assignment\.status = 'cancelled'/);
    assert.match(sql, /assignment_inactive/);
    assert.match(sql, /create or replace function public\.restaurant_driver_notification_resolve/);
  });
});

describe("migration 595 receipt acceptance guard", () => {
  it("does not reclaim a receipt after the provider send started", () => {
    assert.match(receipt, /provider_send_started/);
    assert.match(receipt, /provider_acceptance_unknown/);
    assert.match(receipt, /provider_message_id/);
  });
});
