/**
 * LOCAL ONLY: talks to 127.0.0.1:54322.
 * Opens and closes a platform company context, then confirms tenant isolation.
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, before, describe, it } from "node:test";
import { executeDataQuery, executeRpc, type SqlPool } from "./data-executor.js";
import type { TenantQueryContext } from "./tenant-context.js";

const LOCAL_DB_URL = "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
if (LOCAL_DB_URL !== "postgresql://postgres:postgres@127.0.0.1:54322/postgres") {
  throw new Error("Refusing to run: platform company context test is local-only (127.0.0.1:54322).");
}

const require = createRequire(new URL("../../db/package.json", import.meta.url));
const pg = require("pg") as typeof import("pg");

const PLATFORM_OWNER_ID = "d0000001-0001-4001-8001-000000000001";
const VALUEOR_ID = "2d27f7fb-c15e-4d60-84e9-1793f36f2172";
const OTHER_COMPANY_ID = "d0000010-0001-4001-8001-000000000001";
const VALUEOR_MEMBER_ID = "fc2f9f7a-5d3e-4176-8b8f-9406bd064fc2";

const pool = new pg.Pool({ connectionString: LOCAL_DB_URL });
const sqlPool: SqlPool = {
  async connect() {
    const client = await pool.connect();
    return {
      query: (sql, values) => client.query(sql, values),
      release: () => client.release(),
    };
  },
};

const previousNodeEnv = process.env.NODE_ENV;
const previousValueorEnv = process.env.VALUEOR_ENV;
let openedContextId: string | null = null;

function platformOwner(companyId: string | null = null, companyWorkspace = false): TenantQueryContext {
  return {
    userId: PLATFORM_OWNER_ID,
    role: "authenticated",
    companyId,
    isSuperAdmin: true,
    companyWorkspace,
  };
}

async function readOwnerCompanyId(): Promise<string | null> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query("set local role authenticated");
    await client.query(`select set_config('request.jwt.claim.sub', $1, true)`, [PLATFORM_OWNER_ID]);
    await client.query(`select set_config('request.jwt.claim.role', 'authenticated', true)`);
    await client.query(`select set_config('valueor.company_id', $1, true)`, [VALUEOR_ID]);
    await client.query(`select set_config('valueor.company_workspace', '1', true)`);
    const result = await client.query(`select public.current_company_id() as company_id`);
    await client.query("rollback");
    return (result.rows[0]?.company_id as string | null) ?? null;
  } finally {
    client.release();
  }
}

async function revokeOwnerContexts(): Promise<void> {
  await pool.query(
    `update public.platform_admin_contexts
        set revoked_at = now()
      where actor_id = $1
        and revoked_at is null`,
    [PLATFORM_OWNER_ID],
  );
}

describe("local platform company context against the database", () => {
  before(async () => {
    process.env.NODE_ENV = "development";
    process.env.VALUEOR_ENV = "local";
    await pool.query("select 1");
    await revokeOwnerContexts();
  });

  after(async () => {
    if (openedContextId) {
      await executeRpc(sqlPool, "close_platform_company_context", { p_context_id: openedContextId }, platformOwner());
    }
    await revokeOwnerContexts();
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
    if (previousValueorEnv === undefined) delete process.env.VALUEOR_ENV;
    else process.env.VALUEOR_ENV = previousValueorEnv;
    await pool.end();
  });

  it("lets the local platform owner open ValueOR and then read only that company", async () => {
    const opened = await executeRpc(
      sqlPool,
      "open_platform_company_context",
      { p_company_id: VALUEOR_ID },
      platformOwner(),
    );
    assert.equal(opened.error, null);
    assert.equal(typeof opened.data, "string");
    openedContextId = String(opened.data);

    const live = await pool.query(
      `select actor_id, company_id, revoked_at is null as live
         from public.platform_admin_contexts
        where id = $1`,
      [openedContextId],
    );
    assert.equal(live.rows[0]?.actor_id, PLATFORM_OWNER_ID);
    assert.equal(live.rows[0]?.company_id, VALUEOR_ID);
    assert.equal(live.rows[0]?.live, true);

    const unscoped = await executeDataQuery(
      sqlPool,
      { table: "catalog_products", action: "select", columns: "id", limit: 1 },
      platformOwner(),
    );
    assert.equal(unscoped.error?.message, "company_required");

    const scoped = await executeDataQuery(
      sqlPool,
      { table: "catalog_products", action: "select", columns: "id, company_id", limit: 5 },
      platformOwner(VALUEOR_ID, true),
    );
    assert.equal(scoped.error, null);
    assert.equal(Array.isArray(scoped.data), true);
    assert.equal((scoped.data as Array<{ company_id: string }>).every((row) => row.company_id === VALUEOR_ID), true);

    const otherCompany = await executeDataQuery(
      sqlPool,
      {
        table: "catalog_products",
        action: "select",
        columns: "id",
        filters: [{ op: "eq", column: "company_id", value: OTHER_COMPANY_ID }],
        limit: 1,
      },
      platformOwner(VALUEOR_ID, true),
    );
    assert.equal(otherCompany.error?.message, "cross_company_access_denied");
  });

  it("rejects another user closing or reading the owner context", async () => {
    assert.ok(openedContextId);
    const memberClose = await executeRpc(
      sqlPool,
      "close_platform_company_context",
      { p_context_id: openedContextId },
      {
        userId: VALUEOR_MEMBER_ID,
        role: "authenticated",
        companyId: VALUEOR_ID,
        isSuperAdmin: false,
      },
    );
    assert.match(memberClose.error?.message ?? "", /forbidden|context_not_found/);

    const stillLive = await pool.query(
      `select revoked_at is null as live from public.platform_admin_contexts where id = $1`,
      [openedContextId],
    );
    assert.equal(stillLive.rows[0]?.live, true);

    const client = await pool.connect();
    try {
      await client.query("begin");
      await client.query("set local role authenticated");
      await client.query(`select set_config('request.jwt.claim.sub', $1, true)`, [VALUEOR_MEMBER_ID]);
      await client.query(`select set_config('request.jwt.claim.role', 'authenticated', true)`);
      const visible = await client.query(`select id from public.platform_admin_contexts where id = $1`, [openedContextId]);
      assert.equal(visible.rows.length, 0);
      await client.query("rollback");
    } finally {
      client.release();
    }
  });

  it("rejects tenant reads after the context is closed or expired", async () => {
    assert.ok(openedContextId);
    const closed = await executeRpc(
      sqlPool,
      "close_platform_company_context",
      { p_context_id: openedContextId },
      platformOwner(),
    );
    assert.equal(closed.error, null);

    const afterClose = await readOwnerCompanyId();
    assert.equal(afterClose, null);

    const expired = await pool.query(
      `insert into public.platform_admin_contexts (actor_id, company_id, expires_at)
       values ($1, $2, now() - interval '1 minute')
       returning id`,
      [PLATFORM_OWNER_ID, VALUEOR_ID],
    );
    const expiredId = String(expired.rows[0]?.id);
    const afterExpiry = await readOwnerCompanyId();
    assert.equal(afterExpiry, null);
    await pool.query(`delete from public.platform_admin_contexts where id = $1`, [expiredId]);
    openedContextId = null;
  });
});
