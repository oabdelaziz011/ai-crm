import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const migration = readFileSync(
  join(
    dirname(fileURLToPath(import.meta.url)),
    "../../../../supabase/migrations/497_whatsapp_verify_token_hash_service_role.sql",
  ),
  "utf8",
);

describe("whatsapp verify token hash migration", () => {
  it("lets the API role hash a verify token without schema extensions usage", () => {
    assert.match(migration, /security definer/);
    assert.match(migration, /extensions\.digest/);
    assert.match(migration, /grant execute on function public\.whatsapp_verify_token_lookup_hash/);
    assert.doesNotMatch(migration, /update\s+company_whatsapp_settings/i);
  });
});
