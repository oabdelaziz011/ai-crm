import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { assertRpcCompanyScope, scopeTenantDataQuery } from "./tenant-scope.js";

const context = {
  userId: "user-1",
  role: "authenticated" as const,
  companyId: "company-1",
  isSuperAdmin: true,
};

describe("tenant data scope", () => {
  it("adds the active company to an unscoped customer query", () => {
    const scoped = scopeTenantDataQuery({ table: "customers", action: "select" }, context);
    assert.deepEqual(scoped.filters, [{ op: "eq", column: "company_id", value: "company-1" }]);
  });

  it("rejects a super admin query for another company", () => {
    assert.throws(
      () => scopeTenantDataQuery({
        table: "conversations",
        action: "select",
        filters: [{ op: "eq", column: "company_id", value: "company-2" }],
      }, context),
      /cross_company_access_denied/,
    );
  });

  it("keeps the platform company directory unscoped", () => {
    const scoped = scopeTenantDataQuery({ table: "companies", action: "select" }, context);
    assert.equal(scoped.filters, undefined);
  });

  it("keeps global feature and WhatsApp template catalogs unscoped", () => {
    for (const table of ["feature_definitions", "feature_definition_permissions", "whatsapp_master_templates"]) {
      const scoped = scopeTenantDataQuery({ table, action: "select" }, context);
      assert.equal(scoped.filters, undefined);
    }
  });

  it("rejects a restaurant search for another company", () => {
    assert.throws(
      () => assertRpcCompanyScope({ p_company_id: "company-2", p_query: "omar" }, context),
      /cross_company_access_denied/,
    );
  });
});
