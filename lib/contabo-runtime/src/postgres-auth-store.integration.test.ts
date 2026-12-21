import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { describe, it } from "node:test";
import { tenantContextSql } from "./tenant-context.js";

const execFileAsync = promisify(execFile);
const CONTAINER = process.env.VALUEOR_LOCAL_DB_CONTAINER || "supabase_db_project";

async function psql(sql: string): Promise<string> {
  const { stdout } = await execFileAsync(
    "docker",
    ["exec", "-i", CONTAINER, "psql", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-At", "-c", sql],
    { windowsHide: true, maxBuffer: 1_000_000 },
  );
  return stdout.trim();
}

describe("local postgres first-party compatibility", () => {
  it("keeps existing bcrypt users and can set RLS JWT context without rewriting accounts", async () => {
    const users = Number(await psql("select count(*) from auth.users where deleted_at is null"));
    const bcryptUsers = Number(await psql("select count(*) from auth.users where encrypted_password like '$2%'"));
    const sessions = await psql("select to_regclass('app_runtime.auth_sessions') is not null");
    assert.equal(users > 0, true);
    assert.equal(bcryptUsers, users);
    assert.equal(sessions, "t");

    const context = tenantContextSql({
      userId: "00000000-0000-4000-8000-000000000001",
      role: "authenticated",
      companyId: "00000000-0000-4000-8000-000000000002",
      isSuperAdmin: false,
    });
    const applied = await psql(`
      begin;
      ${context.sql.replace(/\$1/g, `'${context.values[0]}'`).replace(/\$2/g, `'${context.values[1]}'`).replace(/\$3/g, `'${context.values[2]?.replace(/'/g, "''")}'`).replace(/\$4/g, `'${context.values[3]}'`).replace(/\$5/g, `'${context.values[4]}'`).replace(/\$6/g, `'${context.values[5]}'`)};
      select current_setting('request.jwt.claim.sub', true) || '|' || current_setting('valueor.company_id', true);
      rollback;
    `);
    assert.match(applied, /00000000-0000-4000-8000-000000000001\|00000000-0000-4000-8000-000000000002/);
  });
});
