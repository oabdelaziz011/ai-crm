import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { checkMigrationVersionUniqueness } from "./check-migration-version-uniqueness.mjs";

function writeSql(dir, name) {
  writeFileSync(join(dir, name), "select 1;\n", "utf8");
}

describe("migration version uniqueness checker", () => {
  const fixtureDir = mkdtempSync(join(tmpdir(), "migration-versions-"));
  after(() => {
    rmSync(fixtureDir, { recursive: true, force: true });
  });

  it("accepts unique numeric prefixes", () => {
    const dir = mkdtempSync(join(fixtureDir, "unique-"));
    writeSql(dir, "496_evolution_manage_rbac.sql");
    writeSql(dir, "497_whatsapp_verify_token_hash_service_role.sql");
    writeSql(dir, "498_company_subdomains_production_safe.sql");
    writeSql(dir, "647_meta_settings_updated_by_safe_uid.sql");
    const result = checkMigrationVersionUniqueness(dir);
    assert.equal(result.ok, true);
    assert.equal(result.uniqueCount, 4);
    assert.deepEqual(result.duplicates, []);
  });

  it("rejects a duplicate 497 prefix instead of treating it as a legacy exception", () => {
    const dir = mkdtempSync(join(fixtureDir, "duplicate-497-"));
    writeSql(dir, "496_evolution_manage_rbac.sql");
    writeSql(dir, "497_whatsapp_verify_token_hash_service_role.sql");
    writeSql(dir, "497_duplicate_example.sql");
    writeSql(dir, "498_company_subdomains_production_safe.sql");
    const result = checkMigrationVersionUniqueness(dir);
    assert.equal(result.ok, false);
    assert.equal(result.duplicates.length, 1);
    assert.equal(result.duplicates[0][0], "497");
    assert.deepEqual(result.duplicates[0][1], [
      "497_duplicate_example.sql",
      "497_whatsapp_verify_token_hash_service_role.sql",
    ]);
  });

  it("rejects filenames that do not start with a numeric prefix", () => {
    const dir = mkdtempSync(join(fixtureDir, "invalid-"));
    writeSql(dir, "not_a_migration.sql");
    const result = checkMigrationVersionUniqueness(dir);
    assert.equal(result.ok, false);
    assert.deepEqual(result.invalidFiles, ["not_a_migration.sql"]);
  });
});
