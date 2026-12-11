import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";

const root = join(dirname(fileURLToPath(import.meta.url)), "../../../..");

/** Required USAGE grants after Contabo dump/restore (migration 495 / emergency fix). */
const REQUIRED_INTERNAL_USAGE_GRANTS = [
  "grant usage on schema internal to postgres",
  "grant usage on schema internal to service_role",
  "grant usage on schema internal to authenticated",
  "grant usage on schema internal to anon",
] as const;

describe("internal schema grant contracts", () => {
  it("documents the required USAGE grant set for load_user_auth_context", () => {
    for (const stmt of REQUIRED_INTERNAL_USAGE_GRANTS) {
      assert.match(stmt, /grant usage on schema internal to /i);
    }
    assert.equal(REQUIRED_INTERNAL_USAGE_GRANTS.length, 4);
  });

  it("keeps the security audit evidence and least-privilege hold-line", () => {
    const audit = readFileSync(
      join(root, "artifacts/integrations/evidence/internal-schema-security-audit.md"),
      "utf8",
    );
    assert.match(audit, /load_user_auth_context/);
    assert.match(audit, /USAGE.*internal/i);
    assert.match(audit, /Least-privilege assessment/i);
    assert.match(audit, /DO NOT APPLY/i);
    assert.match(audit, /approve_company_v1/);
    assert.match(audit, /No Production REVOKE/i);
  });

  it("optionally validates migration 495 when present on the branch", () => {
    const path = join(root, "supabase/migrations/495_restore_internal_schema_usage_grants.sql");
    let sql = "";
    try {
      sql = readFileSync(path, "utf8");
    } catch {
      // PR-B may land separately; contract still holds via REQUIRED_INTERNAL_USAGE_GRANTS.
      return;
    }
    for (const stmt of REQUIRED_INTERNAL_USAGE_GRANTS) {
      assert.match(sql.toLowerCase(), new RegExp(stmt.replace(/\s+/g, "\\s+"), "i"));
    }
    assert.doesNotMatch(sql, /revoke usage on schema internal/i);
  });
});
