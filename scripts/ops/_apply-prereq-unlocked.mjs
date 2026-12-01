#!/usr/bin/env node
/**
 * Apply approved function-only prerequisite on Production.
 * Does NOT apply wholesale 392. Does NOT record history 392.
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import pg from "../../lib/db/node_modules/pg/lib/index.js";
import { isRecordedProductionDatabaseUrl } from "../lib/env-mode.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const expectedSha =
  "7a459038794642b3b410fe7e2dc6bbbcb4e7f507723019ffe04dea23803e876d";
const sqlPath = resolve(
  root,
  "scripts/ops/PRODUCTION-PREREQ-company_workspace_unlocked.sql",
);
const outPath = resolve(root, "scripts/ops/PRODUCTION-PREREQ-APPLY-RESULT.json");

function parseEnvFile(filePath) {
  const env = {};
  if (!existsSync(filePath)) return env;
  for (const line of readFileSync(filePath, "utf8").split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const m = t.match(/^([A-Z0-9_]+)\s*=\s*(.*)$/);
    if (!m) continue;
    env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
  return env;
}

function redact(err) {
  return String(err?.message || err).replace(/postgresql:\/\/[^\s"']+/gi, "[redacted-url]");
}

function loadUrls() {
  const env = {
    ...parseEnvFile("D:/ValueOR/project/.env"),
    ...parseEnvFile(resolve(root, ".env")),
  };
  const ref = (env.SUPABASE_PROJECT_REF || "").trim();
  const password = (env.SUPABASE_DB_PASSWORD || "").trim();
  const region = (env.SUPABASE_REGION || "").trim();
  if (ref !== "lfbtnskmvibikalsxwsm") throw new Error(`bad_ref:${ref}`);
  if (!password) throw new Error("NO_DB_PASSWORD");
  const urls = [
    `postgresql://postgres:${encodeURIComponent(password)}@db.${ref}.supabase.co:5432/postgres`,
  ];
  if (region) {
    urls.push(
      `postgresql://postgres.${ref}:${encodeURIComponent(password)}@aws-0-${region}.pooler.supabase.com:6543/postgres`,
    );
  }
  return urls.filter(isRecordedProductionDatabaseUrl);
}

async function connect() {
  let last = null;
  for (const url of loadUrls()) {
    const c = new pg.Client({
      connectionString: url,
      ssl: { rejectUnauthorized: false },
      statement_timeout: 120000,
    });
    try {
      await c.connect();
      return c;
    } catch (err) {
      last = err;
      try {
        await c.end();
      } catch {
        /* ignore */
      }
    }
  }
  throw last || new Error("CONNECT_FAILED");
}

async function probe(client) {
  const r = await client.query(`
    WITH fn AS (
      SELECT EXISTS (
        SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname='company_workspace_unlocked'
      ) AS present
    )
    SELECT jsonb_build_object(
      'company_workspace_unlocked', fn.present,
      'anon_execute', CASE WHEN fn.present
        THEN has_function_privilege('anon', 'public.company_workspace_unlocked(uuid)', 'execute')
        ELSE false END,
      'authenticated_execute', CASE WHEN fn.present
        THEN has_function_privilege('authenticated', 'public.company_workspace_unlocked(uuid)', 'execute')
        ELSE false END,
      'service_role_execute', CASE WHEN fn.present
        THEN has_function_privilege('service_role', 'public.company_workspace_unlocked(uuid)', 'execute')
        ELSE false END,
      'history_392', EXISTS (
        SELECT 1 FROM supabase_migrations.schema_migrations WHERE version::text ~ '^0*392$'
      ),
      'history_20261118144500', EXISTS (
        SELECT 1 FROM supabase_migrations.schema_migrations WHERE version='20261118144500'
      ),
      'remote_447', (
        SELECT jsonb_build_object('version', version, 'name', name)
        FROM supabase_migrations.schema_migrations
        WHERE version::text ~ '^0*447$'
        ORDER BY version::text DESC LIMIT 1
      )
    ) AS j
    FROM fn
  `);
  return r.rows[0].j;
}

async function main() {
  const sql = readFileSync(sqlPath, "utf8");
  const sha256 = createHash("sha256").update(sql).digest("hex");
  if (sha256 !== expectedSha) throw new Error(`SHA256_MISMATCH ${sha256}`);

  const result = {
    ok: false,
    phase: "init",
    file: "PRODUCTION-PREREQ-company_workspace_unlocked.sql",
    sha256,
    timestamp_utc: new Date().toISOString(),
    before: null,
    after: null,
    apply: null,
  };

  const client = await connect();
  try {
    result.phase = "probe_before";
    result.before = await probe(client);

    if (result.before.company_workspace_unlocked) {
      result.apply = { skipped: true, reason: "already_present" };
    } else {
      result.phase = "apply";
      const res = await client.query(sql);
      // Last statement may be proof select
      const rows = Array.isArray(res)
        ? res.flatMap((x) => x.rows || [])
        : res.rows || [];
      result.apply = {
        ok: true,
        proof: rows.find((r) => r.prereq_result)?.prereq_result ?? rows[rows.length - 1] ?? null,
      };
    }

    result.phase = "probe_after";
    result.after = await probe(client);
    result.ok =
      Boolean(result.after.company_workspace_unlocked) &&
      result.after.anon_execute === false &&
      result.after.authenticated_execute === true &&
      result.after.service_role_execute === true &&
      result.after.history_392 === false &&
      result.after.remote_447?.name === "whatsapp_connection_lifecycle";
    result.phase = result.ok ? "complete" : "complete_with_failures";
  } catch (err) {
    result.ok = false;
    result.error = redact(err);
  } finally {
    try {
      await client.end();
    } catch {
      /* ignore */
    }
  }

  writeFileSync(outPath, JSON.stringify(result, null, 2) + "\n", "utf8");
  console.log(JSON.stringify(result, null, 2));
  process.exit(result.ok ? 0 : 1);
}

main().catch((err) => {
  console.error(JSON.stringify({ ok: false, error: redact(err) }, null, 2));
  process.exit(1);
});
