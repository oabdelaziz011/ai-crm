import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { executeDataQuery, executeRpc, type SqlPool } from "./data-executor.js";
import type { TenantQueryContext } from "./tenant-context.js";

const previousNodeEnv = process.env.NODE_ENV;
const previousValueorEnv = process.env.VALUEOR_ENV;

afterEach(() => {
  if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = previousNodeEnv;
  if (previousValueorEnv === undefined) delete process.env.VALUEOR_ENV;
  else process.env.VALUEOR_ENV = previousValueorEnv;
});

function useLocalRuntime(): void {
  process.env.NODE_ENV = "development";
  process.env.VALUEOR_ENV = "local";
}

function useProductionRuntime(): void {
  process.env.NODE_ENV = "production";
  process.env.VALUEOR_ENV = "production";
}

const platformOwner: TenantQueryContext = {
  userId: "platform-owner",
  role: "authenticated",
  companyId: null,
  isSuperAdmin: true,
};

function mockPool(options?: {
  company?: { status: string; approval_status: string } | null;
  rpcResult?: unknown;
}): { pool: SqlPool; sql: string[] } {
  const sql: string[] = [];
  const pool: SqlPool = {
    async connect() {
      return {
        async query(text: string, values?: unknown[]) {
          sql.push(text);
          const normalized = text.replace(/\s+/g, " ").trim().toLowerCase();
          if (
            normalized === "begin" ||
            normalized === "commit" ||
            normalized === "rollback" ||
            normalized.startsWith("set local role") ||
            normalized.includes("set_config(")
          ) {
            return { rows: [] };
          }
          if (normalized.includes("pg_catalog.pg_proc")) {
            return {
              rows: [
                {
                  proargnames: ["p_company_id"],
                  proargmodes: null,
                  input_types: ["uuid"],
                },
              ],
            };
          }
          if (normalized.includes("from public.companies")) {
            if (options?.company === null) return { rows: [] };
            return {
              rows: [options?.company ?? { status: "Active", approval_status: "approved" }],
            };
          }
          if (normalized.includes("open_platform_company_context")) {
            return { rows: [{ open_platform_company_context: options?.rpcResult ?? "context-1" }] };
          }
          if (normalized.includes("close_platform_company_context")) {
            return { rows: [{ close_platform_company_context: null }] };
          }
          if (normalized.includes("from public.catalog_products") || normalized.includes("catalog_products")) {
            return { rows: [{ id: "product-1", company_id: values?.[0] ?? "company-valueor" }] };
          }
          return { rows: [] };
        },
        release() {},
      };
    },
  };
  return { pool, sql };
}

describe("local platform company context RPC execution", () => {
  it("rejects an unauthenticated open request", async () => {
    useLocalRuntime();
    const { pool } = mockPool();
    const result = await executeRpc(pool, "open_platform_company_context", { p_company_id: "company-valueor" }, null);
    assert.equal(result.data, null);
    assert.equal(result.error?.message, "authentication_required");
  });

  it("lets a local authenticated super admin open an active company context", async () => {
    useLocalRuntime();
    const { pool, sql } = mockPool();
    const result = await executeRpc(
      pool,
      "open_platform_company_context",
      { p_company_id: "company-valueor" },
      platformOwner,
    );
    assert.equal(result.error, null);
    assert.equal(result.data, "context-1");
    assert.equal(sql.some((entry) => entry.includes("open_platform_company_context")), true);
  });

  it("lets the same user close the context", async () => {
    useLocalRuntime();
    const { pool, sql } = mockPool();
    const result = await executeRpc(
      pool,
      "close_platform_company_context",
      { p_context_id: "context-1" },
      platformOwner,
    );
    assert.equal(result.error, null);
    assert.equal(sql.some((entry) => entry.includes("close_platform_company_context")), true);
  });

  it("rejects a production super admin open request", async () => {
    useProductionRuntime();
    const { pool, sql } = mockPool();
    const result = await executeRpc(
      pool,
      "open_platform_company_context",
      { p_company_id: "company-valueor" },
      platformOwner,
    );
    assert.equal(result.error?.message, "cross_company_access_denied");
    assert.equal(sql.some((entry) => entry.includes("open_platform_company_context")), false);
  });

  it("rejects a non-super-admin even if the payload claims super admin", async () => {
    useLocalRuntime();
    const { pool } = mockPool();
    const result = await executeRpc(
      pool,
      "open_platform_company_context",
      { p_company_id: "company-valueor", is_super_admin: true },
      { ...platformOwner, isSuperAdmin: false, companyId: "company-1" },
    );
    assert.equal(result.error?.message, "cross_company_access_denied");
  });

  it("rejects opening an inactive company", async () => {
    useLocalRuntime();
    const { pool, sql } = mockPool({ company: { status: "Suspended", approval_status: "approved" } });
    const result = await executeRpc(
      pool,
      "open_platform_company_context",
      { p_company_id: "company-valueor" },
      platformOwner,
    );
    assert.equal(result.error?.message, "company_unavailable");
    assert.equal(sql.some((entry) => entry.includes("open_platform_company_context")), false);
  });

  it("does not let the open exception authorize another company's tenant RPC", async () => {
    useLocalRuntime();
    const { pool } = mockPool();
    const result = await executeRpc(
      pool,
      "restaurant_search_menu",
      { p_company_id: "company-valueor" },
      platformOwner,
    );
    assert.equal(result.error?.message, "cross_company_access_denied");
  });

  it("still requires a company id for tenant reads", async () => {
    useLocalRuntime();
    const { pool } = mockPool();
    const result = await executeDataQuery(
      pool,
      { table: "catalog_products", action: "select", columns: "id" },
      platformOwner,
    );
    assert.equal(result.error?.message, "company_required");
  });

  it("rejects a workspace read for another company", async () => {
    useLocalRuntime();
    const { pool } = mockPool();
    const result = await executeDataQuery(
      pool,
      {
        table: "catalog_products",
        action: "select",
        columns: "id",
        filters: [{ op: "eq", column: "company_id", value: "company-other" }],
      },
      { ...platformOwner, companyId: "company-valueor", companyWorkspace: true },
    );
    assert.equal(result.error?.message, "cross_company_access_denied");
  });
});
