import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const sql = readFileSync(resolve(here, "../migrations/604_tenant_isolation_and_menu_images.sql"), "utf8");

describe("migration 604 tenant isolation", () => {
  it("stops super admin from reading another company through tenant policies", () => {
    assert.match(sql, /super_admin_platform_scope/);
    assert.match(sql, /is_super_admin/);
    assert.match(sql, /select false;/);
    assert.match(sql, /p_company_id = public\.current_company_id\(\)/);
    assert.match(sql, /company_id = v_company_id/);
    assert.doesNotMatch(sql, /coalesce\(v_company_id, company_id\)/);
  });

  it("copies menu photos by product lineage", () => {
    assert.match(sql, /restaurant_menu_cloned_from/);
    assert.match(sql, /'product_id', i\.product_id/);
    assert.doesNotMatch(sql, /draft\.name = v_product\.name/);
  });
});
