import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const sql = readFileSync(
  fileURLToPath(new URL("../../../../../supabase/migrations/521_employee_remove_and_email.sql", import.meta.url)),
  "utf8",
);

describe("migration 521 employee remove and email", () => {
  it("clears the department in the same update that removes the company", () => {
    assert.match(sql, /department_id = null/);
    assert.match(sql, /department = null/);
    assert.match(sql, /company_id = null/);
  });

  it("updates the login email and rejects a duplicate address", () => {
    assert.match(sql, /update_company_employee_email/);
    assert.match(sql, /update auth\.users/);
    assert.match(sql, /email_exists/);
    assert.match(sql, /allow_privileged_profile_update/);
  });
});
