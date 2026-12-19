import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { allocateCompanySubdomain, normalizeCompanySubdomain } from "./company-subdomain.ts";

const here = dirname(fileURLToPath(import.meta.url));

describe("company domain assignment and admin display", () => {
  it("gives duplicate names unique slugs and Arabic names a Latin form of the company name", () => {
    assert.equal(normalizeCompanySubdomain("Nile Clinic"), "nile-clinic");
    assert.equal(allocateCompanySubdomain("Nile Clinic", new Set(["nile-clinic"])), "nile-clinic-2");
    assert.equal(allocateCompanySubdomain("شركة النور", new Set()), "shrkt-alnwr");
    assert.equal(allocateCompanySubdomain("شركة النور", new Set(["shrkt-alnwr"])), "shrkt-alnwr-2");
    assert.equal(normalizeCompanySubdomain("supabase"), null);
    assert.equal(normalizeCompanySubdomain("app"), null);
  });

  it("shows the authoritative company login URL in company details", () => {
    const source = readFileSync(
      resolve(here, "../../components/companies/details/company-details-workspace.tsx"),
      "utf8",
    );
    assert.match(source, /company\.subdomain/);
    assert.match(source, /https:\/\/\$\{companyHostname\(subdomain\)\}/);
    assert.match(source, /copyLoginUrl/);
    assert.match(source, /openCompanyUrl/);
    assert.match(source, /domainUnprovisioned/);
    assert.match(source, /treated as live/);
    assert.doesNotMatch(source, /Domain live/);
    assert.doesNotMatch(source, /window\.location\.hostname/);
  });

  it("shows the registered company URL before redirecting to the company host", () => {
    const register = readFileSync(resolve(here, "../../pages/register.tsx"), "utf8");
    assert.match(register, /CompanyWorkspaceReady/);
    assert.match(register, /navigateToCompanyWorkspace/);
    assert.match(register, /successOnboardingWithHost/);
    assert.match(register, /workspaceReadyUrl/);
    const ready = readFileSync(
      resolve(here, "../../components/companies/company-workspace-ready.tsx"),
      "utf8",
    );
    assert.match(ready, /treated as live/);
  });

  it("builds invite and password callbacks on the stored company host", () => {
    const redirect = readFileSync(resolve(here, "../auth-redirect.ts"), "utf8");
    const users = readFileSync(resolve(here, "../../hooks/use-users-management.ts"), "utf8");
    const provision = readFileSync(
      resolve(here, "../../../../../supabase/functions/provision-user/index.ts"),
      "utf8",
    );
    assert.match(redirect, /getPasswordSetupCallbackUrlForCompany/);
    assert.match(redirect, /parseCompanyHost/);
    assert.match(users, /select\("subdomain"\)/);
    assert.match(users, /getPasswordSetupCallbackUrlForCompany/);
    assert.match(provision, /isTrustedInviteRedirect/);
    assert.match(provision, /Invite redirect does not match the company login host/);
  });

  it("keeps registration on the primary domain and rejects unknown tenant hosts", () => {
    const app = readFileSync(resolve(here, "../../App.tsx"), "utf8");
    assert.match(app, /https:\/\/valueor\.org\/register/);
    assert.match(app, /TenantPublicHostGate/);
    const migration = readFileSync(
      resolve(here, "../../../../../supabase/migrations/498_company_subdomains_production_safe.sql"),
      "utf8",
    );
    assert.match(migration, /allocate_company_subdomain/);
    assert.match(migration, /where subdomain is null/);
    assert.match(migration, /resolve_public_company_host/);
    assert.match(migration, /subdomain_taken/);
    assert.doesNotMatch(migration, /drop table public\.companies/i);
    assert.doesNotMatch(migration, /truncate/i);
  });
});
