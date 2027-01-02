import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { decodeAdminHostHandoff, encodeAdminHostHandoff } from "./admin-host-handoff.ts";
import {
  allocateCompanySubdomain,
  buildCompanyLoginOrigin,
  buildCompanyPasswordSetupCallbackUrl,
  normalizeCompanySubdomain,
  parseCompanyHost,
  RESERVED_COMPANY_SUBDOMAINS,
} from "./company-subdomain.ts";

describe("company subdomain", () => {
  it("normalizes names and rejects reserved or invalid labels", () => {
    assert.equal(normalizeCompanySubdomain("  Acme Clinic  "), "acme-clinic");
    assert.equal(normalizeCompanySubdomain("app"), null);
    assert.equal(normalizeCompanySubdomain("api"), null);
    assert.equal(normalizeCompanySubdomain("valueor"), null);
    assert.equal(RESERVED_COMPANY_SUBDOMAINS.includes("valueor"), true);
    assert.equal(normalizeCompanySubdomain("supabase"), null);
    assert.equal(normalizeCompanySubdomain("www"), null);
    assert.equal(normalizeCompanySubdomain("a"), null);
    assert.equal(normalizeCompanySubdomain("bad label!"), "bad-label");
    assert.equal(normalizeCompanySubdomain("-admin-"), null);
    assert.equal(normalizeCompanySubdomain("سوفتوير"), "swftwyr");
    assert.equal(normalizeCompanySubdomain("شركة عمر"), "shrkt-amr");
  });

  it("adds a suffix when the subdomain is already taken", () => {
    const taken = new Set(["acme", "acme-2"]);
    assert.equal(allocateCompanySubdomain("Acme", taken), "acme-3");
    assert.equal(allocateCompanySubdomain("Admin", new Set()), "company");
    assert.equal(allocateCompanySubdomain("سوفتوير", new Set()), "swftwyr");
    assert.equal(allocateCompanySubdomain("شركة النور", new Set()), "shrkt-alnwr");
  });

  it("resolves tenant hosts and leaves platform, reserved, and foreign hosts alone", () => {
    assert.deepEqual(parseCompanyHost("acme.valueor.org"), { kind: "tenant", subdomain: "acme" });
    assert.deepEqual(parseCompanyHost("clinic.localhost"), { kind: "tenant", subdomain: "clinic" });
    assert.deepEqual(parseCompanyHost("valueor.localhost"), { kind: "tenant", subdomain: "valueor" });
    assert.deepEqual(parseCompanyHost("valueor.localhost:5180"), { kind: "tenant", subdomain: "valueor" });
    assert.deepEqual(parseCompanyHost("app.valueor.org"), { kind: "platform" });
    assert.deepEqual(parseCompanyHost("www.valueor.org"), { kind: "platform" });
    assert.deepEqual(parseCompanyHost("localhost"), { kind: "platform" });
    assert.deepEqual(parseCompanyHost("127.0.0.1"), { kind: "platform" });
    assert.deepEqual(parseCompanyHost("api.localhost"), { kind: "platform" });
    assert.deepEqual(parseCompanyHost("app.localhost"), { kind: "platform" });
    assert.deepEqual(parseCompanyHost("valueor.valueor.org"), { kind: "platform" });
    assert.deepEqual(parseCompanyHost("api.valueor.org"), { kind: "platform" });
    assert.deepEqual(parseCompanyHost("webhook.valueor.org"), { kind: "platform" });
    assert.deepEqual(parseCompanyHost("unknown.example.com"), { kind: "ignore" });
    assert.deepEqual(parseCompanyHost("not a host"), { kind: "ignore" });
  });

  it("builds company login origins and invite callbacks without the platform host", () => {
    assert.equal(buildCompanyLoginOrigin("acme"), "https://acme.valueor.org");
    assert.equal(
      buildCompanyLoginOrigin("acme", { protocol: "http:", hostname: "localhost", port: "5180" }),
      "http://acme.localhost:5180",
    );
    const callback = buildCompanyPasswordSetupCallbackUrl("acme");
    assert.equal(callback, "https://acme.valueor.org/auth/callback?next=%2Freset-password");
    assert.doesNotMatch(callback, /app\.valueor\.org/);
  });
});

describe("admin host handoff", () => {
  it("round-trips a session handoff and ignores unrelated window names", () => {
    const encoded = encodeAdminHostHandoff({
      accessToken: "access",
      refreshToken: "refresh",
      context: {
        id: "ctx",
        companyId: "company",
        companyName: "Gamma",
        subdomain: "demo-gamma",
        returnOrigin: "http://127.0.0.1:5180",
      },
    });
    assert.deepEqual(decodeAdminHostHandoff(encoded)?.context?.subdomain, "demo-gamma");
    assert.equal(decodeAdminHostHandoff("other"), null);
  });
});

describe("company subdomain migration", () => {
  const sql = readFileSync(
    new URL("../../../../../supabase/migrations/445_company_subdomains_and_platform_admin_context.sql", import.meta.url),
    "utf8",
  );
  const productionSafeSql = readFileSync(
    new URL("../../../../../supabase/migrations/498_company_subdomains_production_safe.sql", import.meta.url),
    "utf8",
  );

  it("keeps company identity separate from the subdomain and blocks tenant edits", () => {
    assert.match(sql, /add column if not exists subdomain text/);
    assert.match(sql, /companies_subdomain_unique/);
    assert.match(sql, /is_super_admin\(\)/);
    assert.match(sql, /platform_admin_contexts/);
    assert.match(sql, /expires_at/);
    assert.match(sql, /revoked_at/);
    assert.match(sql, /scope', 'platform'/);
    assert.doesNotMatch(sql, /grant execute on function public\.open_platform_company_context\(uuid\) to anon/);
  });

  it("keeps SQL host resolvers treating reserved valueor as a platform label", () => {
    assert.match(sql, /'valueor'/);
    assert.match(productionSafeSql, /v_label = any \(v_reserved\)/);
    assert.match(productionSafeSql, /'platform'::text/);
    assert.match(productionSafeSql, /resolve_company_by_host/);
  });
});
