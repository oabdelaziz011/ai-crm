import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const sql = readFileSync(resolve(here, "../migrations/603_restaurant_cycle_kitchen_branches.sql"), "utf8");

describe("migration 603 restaurant cycle kitchen and branches", () => {
  it("advances kitchen tickets when staff move order or fulfillment status", () => {
    assert.match(sql, /restaurant_advance_kitchen_tickets/);
    assert.match(sql, /restaurant_order_transition_status/);
    assert.match(sql, /restaurant_order_transition_fulfillment/);
    assert.match(sql, /restaurant_sync_execution/);
  });

  it("returns branch country and city for scoped place search", () => {
    assert.match(sql, /country text/);
    assert.match(sql, /city text/);
    assert.match(sql, /b\.country, b\.city/);
  });
});
