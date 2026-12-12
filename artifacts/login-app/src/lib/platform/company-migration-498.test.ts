import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { allocateCompanySubdomain, normalizeCompanySubdomain } from "./company-subdomain.ts";
import { inviteRedirectMatchesCompany, isTrustedInviteRedirect } from "./invite-redirect.ts";

const sql = readFileSync(
  fileURLToPath(new URL("../../../../../supabase/migrations/498_company_subdomains_production_safe.sql", import.meta.url)),
  "utf8",
);

describe("migration 498 company subdomain safety", () => {
  it("adds columns idempotently and does not rewrite company identity", () => {
    assert.match(sql, /add column if not exists subdomain text/);
    assert.match(sql, /add column if not exists subdomain_status text/);
    assert.match(sql, /create unique index if not exists companies_subdomain_unique/);
    assert.match(sql, /pg_advisory_xact_lock/);
    assert.doesNotMatch(sql, /delete from public\.companies/i);
    assert.doesNotMatch(sql, /drop table public\.companies/i);
    assert.doesNotMatch(sql, /truncate/i);
    assert.doesNotMatch(sql, /update public\.companies\s+set id/i);
  });

  it("backfills only companies that have no subdomain", () => {
    assert.match(sql, /where subdomain is null or length\(trim\(subdomain\)\) = 0/);
    assert.match(sql, /and \(subdomain is null or length\(trim\(subdomain\)\) = 0\)/);
  });

  it("reserves infrastructure hostnames and falls back for Arabic-only names", () => {
    for (const reserved of ["www", "app", "api", "admin", "auth", "supabase", "mail", "support", "status"]) {
      assert.match(sql, new RegExp(`'${reserved}'`));
      assert.equal(normalizeCompanySubdomain(reserved), null);
    }
    assert.equal(allocateCompanySubdomain("عيادة النيل", new Set()), "company");
    assert.equal(allocateCompanySubdomain("Nile Clinic", new Set(["nile-clinic"])), "nile-clinic-2");
  });

  it("keeps invite and reset links off another company's host", () => {
    assert.equal(isTrustedInviteRedirect("https://nile-clinic.valueor.org/auth/callback"), true);
    assert.equal(isTrustedInviteRedirect("https://evil.example/auth/callback"), false);
    assert.equal(
      inviteRedirectMatchesCompany("https://nile-clinic.valueor.org/auth/callback?next=%2Freset-password", "nile-clinic"),
      true,
    );
    assert.equal(
      inviteRedirectMatchesCompany("https://abc-company.valueor.org/auth/callback?next=%2Freset-password", "nile-clinic"),
      false,
    );
    assert.equal(inviteRedirectMatchesCompany("https://valueor.org/auth/callback", "nile-clinic"), true);
  });
});
