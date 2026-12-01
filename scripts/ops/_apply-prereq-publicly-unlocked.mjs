#!/usr/bin/env node
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import pg from "../../lib/db/node_modules/pg/lib/index.js";
import { isRecordedProductionDatabaseUrl } from "../lib/env-mode.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const sqlPath = resolve(
  root,
  "scripts/ops/PRODUCTION-PREREQ-company_publicly_unlocked.sql",
);
const outPath = resolve(
  root,
  "scripts/ops/PRODUCTION-PREREQ-PUBLICLY-APPLY-RESULT.json",
);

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

async function connect() {
  const env = parseEnvFile("D:/ValueOR/project/.env");
  const ref = env.SUPABASE_PROJECT_REF.trim();
  const pw = encodeURIComponent(env.SUPABASE_DB_PASSWORD.trim());
  const region = (env.SUPABASE_REGION || "").trim();
  if (ref !== "lfbtnskmvibikalsxwsm") throw new Error("bad_ref");
  const urls = [
    `postgresql://postgres:${pw}@db.${ref}.supabase.co:5432/postgres`,
  ];
  if (region) {
    urls.push(
      `postgresql://postgres.${ref}:${pw}@aws-0-${region}.pooler.supabase.com:6543/postgres`,
    );
  }
  let last = null;
  for (const url of urls) {
    if (!isRecordedProductionDatabaseUrl(url)) continue;
    const c = new pg.Client({
      connectionString: url,
      ssl: { rejectUnauthorized: false },
      statement_timeout: 120000,
      connectionTimeoutMillis: 20000,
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
        WHERE n.nspname='internal' AND p.proname='company_publicly_unlocked'
      ) AS present
    )
    SELECT jsonb_build_object(
      'company_publicly_unlocked', fn.present,
      'anon_execute', CASE WHEN fn.present
        THEN has_function_privilege('anon', 'internal.company_publicly_unlocked(uuid)', 'execute')
        ELSE false END,
      'authenticated_execute', CASE WHEN fn.present
        THEN has_function_privilege('authenticated', 'internal.company_publicly_unlocked(uuid)', 'execute')
        ELSE false END,
      'service_role_execute', CASE WHEN fn.present
        THEN has_function_privilege('service_role', 'internal.company_publicly_unlocked(uuid)', 'execute')
        ELSE false END,
      'history_397', EXISTS (
        SELECT 1 FROM supabase_migrations.schema_migrations WHERE version::text ~ '^0*397$'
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
  const result = {
    ok: false,
    phase: "init",
    file: "PRODUCTION-PREREQ-company_publicly_unlocked.sql",
    sha256,
    timestamp_utc: new Date().toISOString(),
  };
  const client = await connect();
  try {
    result.before = await probe(client);
    if (!result.before.company_publicly_unlocked) {
      const res = await client.query(sql);
      const rows = Array.isArray(res)
        ? res.flatMap((x) => x.rows || [])
        : res.rows || [];
      result.apply = {
        ok: true,
        proof: rows.find((r) => r.prereq_result)?.prereq_result ?? null,
      };
    } else {
      result.apply = { skipped: true, reason: "already_present" };
    }
    result.after = await probe(client);
    result.ok =
      result.after.company_publicly_unlocked === true &&
      result.after.anon_execute === true &&
      result.after.authenticated_execute === true &&
      result.after.service_role_execute === true &&
      result.after.history_397 === false &&
      result.after.remote_447?.name === "whatsapp_connection_lifecycle";
    result.phase = result.ok ? "complete" : "complete_with_failures";
  } catch (err) {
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

main().catch((e) => {
  console.error(JSON.stringify({ ok: false, error: redact(e) }, null, 2));
  process.exit(1);
});
