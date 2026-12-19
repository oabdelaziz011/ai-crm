import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { allocateCompanySubdomain, normalizeCompanySubdomain } from "./company-subdomain.ts";

const sql = readFileSync(
  fileURLToPath(new URL("../../../../../supabase/migrations/520_company_subdomain_from_company_name.sql", import.meta.url)),
  "utf8",
);

describe("company subdomain from company name", () => {
  it("builds the host label from an Arabic company name", () => {
    assert.equal(normalizeCompanySubdomain("سوفتوير"), "swftwyr");
    assert.equal(allocateCompanySubdomain("سوفتوير", new Set(["company", "company-2", "company-3"])), "swftwyr");
  });

  it("keeps the previous fallback host and redirects it to the company-name host", () => {
    assert.match(sql, /previous_subdomain/);
    assert.match(sql, /redirect:/);
    assert.match(sql, /transliterate_company_subdomain_source/);
    assert.equal(sql.includes("where subdomain ~ '^company(-[0-9]+)?$'"), true);
    assert.doesNotMatch(sql, /delete from public\.companies/i);
  });
});
