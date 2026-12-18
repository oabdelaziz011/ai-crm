/**
 * Local-only tenant wipe for register testing.
 * Keeps users whose email contains oabdelaziz011 (and optional extra substrings),
 * keeps those users' companies, deletes other companies/users, clears inbox.
 *
 * Usage:
 *   node scripts/local-tenant-wipe-keep-omar.mjs
 *   node scripts/local-tenant-wipe-keep-omar.mjs --confirm=wipe-local-keep-omar
 *
 * Env: DATABASE_URL (preferred) or SUPABASE_DB_URL
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, "..");
const require = createRequire(import.meta.url);
const pg = require(resolve(root, "lib/db/node_modules/pg"));
const CONFIRM = "wipe-local-keep-omar";
const KEEP_EMAIL_DEFAULT = ["oabdelaziz011"];

function loadEnv() {
  const env = { ...process.env };
  for (const p of [
    resolve(root, ".env.localstack"),
    resolve(root, ".env"),
    resolve(root, "artifacts/api-server/.env"),
    resolve(root, "artifacts/login-app/.env.local"),
  ]) {
    try {
      for (const line of readFileSync(p, "utf8").split(/\r?\n/)) {
        const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
        if (m) env[m[1]] ??= m[2].replace(/^["']|["']$/g, "");
      }
    } catch {
      /* optional */
    }
  }
  return env;
}

function parseArgs(argv) {
  const out = { confirm: "", keepEmails: KEEP_EMAIL_DEFAULT.slice() };
  for (const arg of argv) {
    if (arg.startsWith("--confirm=")) out.confirm = arg.slice("--confirm=".length);
    if (arg.startsWith("--keep-email=")) {
      out.keepEmails = arg
        .slice("--keep-email=".length)
        .split(",")
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean);
    }
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
if (args.confirm !== CONFIRM) {
  console.error(`Refusing to wipe. Pass --confirm=${CONFIRM}`);
  process.exit(2);
}

const env = loadEnv();
const databaseUrl = env.DATABASE_URL || env.SUPABASE_DB_URL;
if (!databaseUrl) {
  console.error("DATABASE_URL (or SUPABASE_DB_URL) is required");
  process.exit(4);
}

const client = new pg.Client({ connectionString: databaseUrl });
await client.connect();

try {
  await client.query("BEGIN");
  await client.query("SET LOCAL session_replication_role = replica");

  const { rows: profiles } = await client.query(`
    select p.id::text as id,
           coalesce(p.email, u.email) as email,
           p.company_id::text as company_id
    from public.profiles p
    left join auth.users u on u.id = p.id
  `);
  const { rows: authUsers } = await client.query(`select id::text as id, email from auth.users`);

  const keepUserIds = new Set();
  for (const row of [...profiles, ...authUsers]) {
    const email = String(row.email || "").toLowerCase();
    if (email && args.keepEmails.some((s) => email.includes(s))) {
      keepUserIds.add(String(row.id).toLowerCase());
    }
  }
  if (keepUserIds.size === 0) {
    throw new Error("No keep users matched oabdelaziz011 — aborting wipe");
  }

  const keepCompanyIds = new Set();
  for (const row of profiles) {
    if (keepUserIds.has(String(row.id).toLowerCase()) && row.company_id) {
      keepCompanyIds.add(String(row.company_id).toLowerCase());
    }
  }

  // Always keep Omar / ValueOR / Meta-review tenants even if the user is temporarily
  // attached to a demo company.
  const KNOWN_KEEP_COMPANY_IDS = new Set([
    "2d27f7fb-c15e-4d60-84e9-1793f36f2172", // ValueOR (local Omar)
    "d0000010-0001-4001-8001-000000000002", // DEMO Beta / Meta review
  ]);
  const { rows: companies } = await client.query(`select id::text as id, name from public.companies`);
  for (const row of companies) {
    const id = String(row.id).toLowerCase();
    const name = String(row.name || "").toLowerCase();
    if (KNOWN_KEEP_COMPANY_IDS.has(id)) keepCompanyIds.add(id);
    if (
      name.includes("valueor") ||
      name.includes("عمر") ||
      name.includes("omar") ||
      (name.includes("meta") && (name.includes("review") || name.includes("demo"))) ||
      name.includes("demo beta")
    ) {
      keepCompanyIds.add(id);
    }
  }

  const deleteCompanyIds = companies
    .map((r) => String(r.id))
    .filter((id) => !keepCompanyIds.has(id.toLowerCase()));

  console.log(`keep_user_count=${keepUserIds.size}`);
  console.log(`keep_company_count=${keepCompanyIds.size}`);
  console.log(`delete_company_count=${deleteCompanyIds.length}`);

  const delMsg = await client.query("DELETE FROM public.conversation_messages");
  console.log(`deleted_conversation_messages=${delMsg.rowCount}`);
  const delPart = await client.query("DELETE FROM public.conversation_participants");
  console.log(`deleted_conversation_participants=${delPart.rowCount}`);
  const delConv = await client.query("DELETE FROM public.conversations");
  console.log(`deleted_conversations=${delConv.rowCount}`);

  if (deleteCompanyIds.length) {
    const nulled = await client.query(
      `UPDATE public.profiles SET company_id = NULL WHERE company_id = ANY($1::uuid[])`,
      [deleteCompanyIds],
    );
    console.log(`nulled_profiles_on_deleted_companies=${nulled.rowCount}`);
    const deletedCompanies = await client.query(
      `DELETE FROM public.companies WHERE id = ANY($1::uuid[])`,
      [deleteCompanyIds],
    );
    console.log(`deleted_companies=${deletedCompanies.rowCount}`);
  } else {
    console.log("deleted_companies=0");
  }

  const deleteUserIds = authUsers
    .map((r) => String(r.id))
    .filter((id) => !keepUserIds.has(id.toLowerCase()));
  console.log(`delete_user_count=${deleteUserIds.length}`);
  if (deleteUserIds.length) {
    const deletedUsers = await client.query(`DELETE FROM auth.users WHERE id = ANY($1::uuid[])`, [
      deleteUserIds,
    ]);
    console.log(`deleted_auth_users=${deletedUsers.rowCount}`);
  } else {
    console.log("deleted_auth_users=0");
  }

  await client.query("SET LOCAL session_replication_role = DEFAULT");
  await client.query("COMMIT");

  const leftCompanies = await client.query(`select id::text as id, name from public.companies order by name`);
  const leftUsers = await client.query(`select count(*)::int as n from auth.users`);
  console.log(`remaining_companies=${leftCompanies.rowCount}`);
  for (const row of leftCompanies.rows) {
    console.log(`remaining_company id=${row.id} name=${JSON.stringify(row.name)}`);
  }
  console.log(`remaining_auth_users=${leftUsers.rows[0].n}`);
  console.log("wipe_done=ok");
} catch (error) {
  try {
    await client.query("ROLLBACK");
  } catch {
    /* ignore */
  }
  console.error("wipe_failed=", error instanceof Error ? error.message : error);
  process.exit(1);
} finally {
  await client.end();
}
