import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { isAllowedCorsOrigin } from "./cors.js";
import { parseCompanyHost } from "@login-app/lib/platform/company-subdomain";
import { assertLeadCompanyAccess } from "@workspace/lead-platform";
import {
  evaluateTenantHostAccess,
  requestedCompanyMatchesTenant,
  resolveTenantHostHint,
} from "./tenant-host-access.js";

const here = dirname(fileURLToPath(import.meta.url));

const companyA = { id: "company-a", status: "Active", approval_status: "approved", subdomain_status: "assigned" };
const companyB = { id: "company-b", status: "Active", approval_status: "approved", subdomain_status: "assigned" };

describe("tenant host binding", () => {
  it("allows a company subdomain origin and rejects reserved or foreign origins", () => {
    assert.equal(isAllowedCorsOrigin("https://nile-clinic.valueor.org"), true);
    assert.equal(isAllowedCorsOrigin("https://abc-company.valueor.org"), true);
    assert.equal(isAllowedCorsOrigin("http://valueor.localhost:5180"), true);
    assert.equal(isAllowedCorsOrigin("http://clinic.localhost:5180"), true);
    assert.equal(isAllowedCorsOrigin("https://api.valueor.org"), false);
    assert.equal(isAllowedCorsOrigin("http://api.localhost:5180"), false);
    assert.equal(isAllowedCorsOrigin("http://app.localhost:5180"), false);
    assert.equal(isAllowedCorsOrigin("https://valueor.valueor.org"), false);
    assert.equal(isAllowedCorsOrigin("https://evil.example"), false);
    assert.equal(isAllowedCorsOrigin("https://nile-clinic.valueor.org.evil.test"), false);
  });

  it("treats Origin as a host hint and never as authentication", () => {
    const apiHost = resolveTenantHostHint("api.valueor.org", "https://nile-clinic.valueor.org", parseCompanyHost);
    assert.deepEqual(apiHost, { kind: "tenant", subdomain: "nile-clinic" });
    const conflict = resolveTenantHostHint(
      "nile-clinic.valueor.org",
      "https://abc-company.valueor.org",
      parseCompanyHost,
    );
    assert.equal(conflict.kind, "conflict");
    const source = readFileSync(resolve(here, "supabase-auth.ts"), "utf8");
    const authFn = source.slice(source.indexOf("export async function requireSupabaseAuth"));
    const tokenCheck = authFn.indexOf("Authentication required.");
    const hostBind = authFn.indexOf("resolveRequestTenantHost(req)");
    assert.ok(tokenCheck >= 0 && hostBind > tokenCheck);
    assert.match(source, /Origin is a host hint only/);
    assert.match(source, /req\.headers\.host/);
    assert.match(source, /requestHostHeader\(req\)/);
    assert.doesNotMatch(source, /resolveTenantHostHint\(\s*req\.hostname/);
    assert.doesNotMatch(source, /req\.header\("x-forwarded-host"\)/i);
  });

  it("lets each company administrator use only that company's host", () => {
    assert.equal(
      evaluateTenantHostAccess({
        hostKind: "tenant",
        company: companyA,
        userCompanyId: "company-a",
        isSuperAdmin: false,
        hasAdminContext: false,
      }),
      "ok",
    );
    assert.equal(
      evaluateTenantHostAccess({
        hostKind: "tenant",
        company: companyB,
        userCompanyId: "company-b",
        isSuperAdmin: false,
        hasAdminContext: false,
      }),
      "ok",
    );
    assert.equal(
      evaluateTenantHostAccess({
        hostKind: "tenant",
        company: companyB,
        userCompanyId: "company-a",
        isSuperAdmin: false,
        hasAdminContext: false,
      }),
      "forbidden",
    );
    assert.equal(
      evaluateTenantHostAccess({
        hostKind: "tenant",
        company: companyA,
        userCompanyId: "company-b",
        isSuperAdmin: false,
        hasAdminContext: false,
      }),
      "forbidden",
    );
  });

  it("keeps overlapping record ids inside the authenticated company", () => {
    const sharedLeadId = "lead-shared";
    const companyALead = { id: sharedLeadId, companyId: "company-a" };
    const companyBLead = { id: sharedLeadId, companyId: "company-b" };
    const companyAUser = {
      userId: "user-a",
      companyId: "company-a",
      isSuperAdmin: false,
      hasPermission: () => true,
    };
    assert.doesNotThrow(() => assertLeadCompanyAccess(companyAUser, companyALead.companyId));
    assert.throws(() => assertLeadCompanyAccess(companyAUser, companyBLead.companyId));
    assert.equal(requestedCompanyMatchesTenant("company-a", companyBLead.companyId), false);
  });

  it("rejects unknown and inactive company hosts", () => {
    assert.equal(
      evaluateTenantHostAccess({
        hostKind: "tenant",
        company: null,
        userCompanyId: "company-a",
        isSuperAdmin: false,
        hasAdminContext: false,
      }),
      "unavailable",
    );
    assert.equal(
      evaluateTenantHostAccess({
        hostKind: "tenant",
        company: { ...companyA, status: "Suspended" },
        userCompanyId: "company-a",
        isSuperAdmin: false,
        hasAdminContext: false,
      }),
      "unavailable",
    );
  });

  it("keeps the primary domain on the platform path for Super Admin and company users", () => {
    assert.equal(
      evaluateTenantHostAccess({
        hostKind: "platform",
        company: null,
        userCompanyId: "company-a",
        isSuperAdmin: false,
        hasAdminContext: false,
      }),
      "platform",
    );
    assert.equal(
      evaluateTenantHostAccess({
        hostKind: "platform",
        company: null,
        userCompanyId: null,
        isSuperAdmin: true,
        hasAdminContext: false,
      }),
      "platform",
    );
  });

  it("does not let a changed company_id, hostname, or Origin bypass the host tenant", () => {
    assert.equal(requestedCompanyMatchesTenant("company-a", "company-a"), true);
    assert.equal(requestedCompanyMatchesTenant("company-a", "company-b"), false);
    const forgedOrigin = resolveTenantHostHint("api.valueor.org", "https://abc-company.valueor.org", parseCompanyHost);
    assert.equal(forgedOrigin.kind, "tenant");
    assert.equal(
      evaluateTenantHostAccess({
        hostKind: "tenant",
        company: companyB,
        userCompanyId: "company-a",
        isSuperAdmin: false,
        hasAdminContext: false,
      }),
      "forbidden",
    );
  });

  it("lets a Super Admin use ValueOR only with an opened context, and keeps other companies out", () => {
    const valueor = {
      id: "company-valueor",
      status: "Active",
      approval_status: "approved",
      subdomain_status: null,
    };
    assert.deepEqual(parseCompanyHost("valueor.localhost"), { kind: "tenant", subdomain: "valueor" });
    assert.equal(
      evaluateTenantHostAccess({
        hostKind: "tenant",
        company: valueor,
        userCompanyId: null,
        isSuperAdmin: true,
        hasAdminContext: true,
      }),
      "ok",
    );
    assert.equal(
      evaluateTenantHostAccess({
        hostKind: "tenant",
        company: valueor,
        userCompanyId: null,
        isSuperAdmin: true,
        hasAdminContext: false,
      }),
      "admin_context_required",
    );
    assert.equal(
      evaluateTenantHostAccess({
        hostKind: "tenant",
        company: valueor,
        userCompanyId: "company-a",
        isSuperAdmin: false,
        hasAdminContext: false,
      }),
      "forbidden",
    );
    const hinted = resolveTenantHostHint("localhost", "http://valueor.localhost:5180", parseCompanyHost);
    assert.deepEqual(hinted, { kind: "tenant", subdomain: "valueor" });
    const forged = resolveTenantHostHint("localhost", "http://valueor.localhost:5180", parseCompanyHost);
    assert.equal(forged.kind, "tenant");
    assert.equal(
      evaluateTenantHostAccess({
        hostKind: forged.kind,
        company: valueor,
        userCompanyId: "company-a",
        isSuperAdmin: false,
        hasAdminContext: false,
      }),
      "forbidden",
    );
  });

  it("requires an explicit Super Admin context before a company host is opened", () => {
    assert.equal(
      evaluateTenantHostAccess({
        hostKind: "tenant",
        company: companyA,
        userCompanyId: null,
        isSuperAdmin: true,
        hasAdminContext: false,
      }),
      "admin_context_required",
    );
    assert.equal(
      evaluateTenantHostAccess({
        hostKind: "tenant",
        company: companyA,
        userCompanyId: null,
        isSuperAdmin: true,
        hasAdminContext: true,
      }),
      "ok",
    );
    assert.equal(
      evaluateTenantHostAccess({
        hostKind: "tenant",
        company: companyA,
        userCompanyId: "company-a",
        isSuperAdmin: false,
        hasAdminContext: true,
      }),
      "ok",
    );
  });

  it("binds API company scope from the request host or browser origin", () => {
    const source = readFileSync(resolve(here, "supabase-auth.ts"), "utf8");
    assert.match(source, /resolveRequestTenantHost/);
    assert.match(source, /req\.header\("origin"\)/);
    assert.match(source, /evaluateTenantHostAccess/);
    assert.match(source, /tenant_host_unavailable/);
    assert.match(source, /requestedCompanyMatchesTenant/);
    assert.match(source, /tenant_host_mismatch/);
  });
});
