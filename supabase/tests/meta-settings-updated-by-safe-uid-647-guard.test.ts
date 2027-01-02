import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const migrationsDir = resolve(here, "../migrations");
const sql = readFileSync(resolve(migrationsDir, "647_meta_settings_updated_by_safe_uid.sql"), "utf8");

describe("migration 647 meta settings updated_by safe uid", () => {
  it("patches Messenger and Instagram upserts only when auth.uid() is a real user", () => {
    assert.match(sql, /internal\.upsert_company_messenger_settings/);
    assert.match(sql, /internal\.upsert_company_instagram_settings/);
    assert.match(sql, /\(select u\.id from auth\.users u where u\.id = auth\.uid\(\)\)/);
    assert.match(sql, /replace\(def, 'auth\.uid\(\)', safe_uid\)/);
    assert.doesNotMatch(sql, /drop function/i);
    assert.doesNotMatch(sql, /delete from/i);
  });

  it("is numbered 647 and is not stored under the historical 497 prefix", () => {
    assert.equal(
      readFileSync(resolve(migrationsDir, "497_whatsapp_verify_token_hash_service_role.sql"), "utf8").includes(
        "whatsapp_verify_token_lookup_hash",
      ),
      true,
    );
    assert.throws(() => readFileSync(resolve(migrationsDir, "497_meta_settings_updated_by_safe_uid.sql"), "utf8"));
  });
});
