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

  it("still stamps company_id before the executor checks whether the table has that column", () => {
    const scoped = scopeTenantDataQuery({
      table: "conversation_messages",
      action: "select",
      filters: [{ op: "eq", column: "conversation_id", value: "conv-1" }],
    }, context);
    assert.equal(
      scoped.filters?.some((filter) => filter.column === "company_id" && filter.value === "company-1"),
      true,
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

describe("local platform company context RPC scope", () => {
  const platformOwner = {
    userId: "platform-owner",
    role: "authenticated" as const,
    companyId: null,
    isSuperAdmin: true,
  };
  const localEnv = { NODE_ENV: "development", VALUEOR_ENV: "local" };
  const productionEnv = { NODE_ENV: "production", VALUEOR_ENV: "production" };

  it("lets a local authenticated super admin open a company context", () => {
    assert.doesNotThrow(() =>
      assertRpcCompanyScope(
        { p_company_id: "company-2" },
        platformOwner,
        "open_platform_company_context",
        localEnv,
      ),
    );
  });

  it("rejects the same open call in production", () => {
    assert.throws(
      () =>
        assertRpcCompanyScope(
          { p_company_id: "company-2" },
          platformOwner,
          "open_platform_company_context",
          productionEnv,
        ),
      /cross_company_access_denied/,
    );
  });

  it("rejects a non-super-admin even when the client claims otherwise", () => {
    assert.throws(
      () =>
        assertRpcCompanyScope(
          { p_company_id: "company-2", is_super_admin: true },
          { ...platformOwner, isSuperAdmin: false, companyId: "company-1" },
          "open_platform_company_context",
          localEnv,
        ),
      /cross_company_access_denied/,
    );
  });

  it("does not allow the open exception to authorize other company RPCs", () => {
    assert.throws(
      () =>
        assertRpcCompanyScope(
          { p_company_id: "company-2" },
          platformOwner,
          "restaurant_search_menu",
          localEnv,
        ),
      /cross_company_access_denied/,
    );
  });

  it("still rejects tenant queries for another company after a context exists", () => {
    assert.throws(
      () =>
        scopeTenantDataQuery(
          {
            table: "catalog_products",
            action: "select",
            filters: [{ op: "eq", column: "company_id", value: "company-2" }],
          },
          { ...platformOwner, companyId: "company-1", companyWorkspace: true },
        ),
      /cross_company_access_denied/,
    );
  });
});
