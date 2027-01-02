import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const sql = readFileSync(resolve(here, "../migrations/630_restaurant_route_accepting_branch.sql"), "utf8");
const coverage = readFileSync(resolve(here, "../migrations/562_restaurant_branch_workspace.sql"), "utf8");

describe("restaurant zone coverage routing", () => {
  it("claims coverage only for an active mapped zone on an eligible accepting branch", () => {
    assert.match(sql, /z\.is_active/);
    assert.match(sql, /z\.coverage_kind is not null/);
    assert.match(sql, /internal\.restaurant_coverage_contains/);
    assert.match(sql, /coalesce\(bs\.accepting_orders, false\)/);
    assert.match(sql, /coalesce\(bs\.delivery_enabled, false\)/);
    assert.match(sql, /coalesce\(bs\.pickup_enabled, false\)/);
    assert.match(sql, /OUT_OF_COVERAGE/);
    assert.doesNotMatch(sql, /update\s+public\.restaurant_delivery_zones/i);
  });

  it("does not treat missing geometry as coverage", () => {
    assert.match(coverage, /if p_kind is null or p_coverage is null or p_lat is null or p_lng is null then/);
    assert.match(coverage, /return false;/);
  });

  it("rejects website name-only coverage and unmapped pickup assignment", () => {
    const assign = readFileSync(resolve(here, "../migrations/638_restaurant_website_zone_coverage_guard.sql"), "utf8");
    assert.match(assign, /delivery_location_required/);
    assert.match(assign, /z\.coverage_kind is not null/);
    assert.match(assign, /internal\.restaurant_route_pickup/);
    assert.match(assign, /internal\.restaurant_route_delivery/);
    assert.doesNotMatch(assign, /position\(lower\(v_zone.name\) in v_hay\)/);
  });
});
