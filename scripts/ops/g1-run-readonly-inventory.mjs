#!/usr/bin/env node
/**
 * ValueOR G1 — run READ-ONLY Cloud inventory queries.
 *
 * Usage (PowerShell — process env only, do not write secrets to disk/chat):
 *   $env:VALUEOR_G1_DATABASE_URL = '<production pooler URL>'
 *   node scripts/ops/g1-run-readonly-inventory.mjs
 *   Remove-Item Env:VALUEOR_G1_DATABASE_URL
 *
 * Or: $env:DATABASE_URL = '...' (same rules)
 *
 * Guarantees:
 * - SET default_transaction_read_only = on
 * - SET TRANSACTION READ ONLY per session
 * - statement_timeout
 * - Never prints connection string, passwords, emails, hashes, or object paths
 * - Refuses non-hosted / non-production-looking URLs unless VALUEOR_G1_ALLOW_ANY_HOST=1
 */
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "../../lib/db/node_modules/pg/lib/index.js";
import {
  isProductionDatabaseUrl,
  recordedProductionSupabaseOrigin,
} from "../lib/env-mode.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const sqlPath = resolve(root, "scripts/ops/g1-readonly-cloud-inventory.sql");

function redactError(err) {
  const msg = String(err?.message || err);
  return msg.replace(/postgresql:\/\/[^\s]+/gi, "[redacted-url]");
}

function assertSafeUrl(raw) {
  if (!raw?.trim()) {
    throw new Error(
      "Missing VALUEOR_G1_DATABASE_URL or DATABASE_URL. Set a process-only env var, or use Supabase SQL Editor (see script header).",
    );
  }
  let hostname = "";
  try {
    hostname = new URL(raw.trim().replace(/^postgresql:/i, "http:")).hostname;
  } catch {
    throw new Error("DATABASE_URL is not a parseable URL.");
  }
  const allowAny = process.env.VALUEOR_G1_ALLOW_ANY_HOST === "1";
  if (!allowAny && !isProductionDatabaseUrl(raw)) {
    throw new Error(
      `Refusing host "${hostname}". Expected hosted Supabase pooler/db URL. Set VALUEOR_G1_ALLOW_ANY_HOST=1 only for an approved non-prod replica.`,
    );
  }
  return { hostname };
}

const QUERIES = {
  database_size: `
    select current_database() as db,
           pg_size_pretty(pg_database_size(current_database())) as size_pretty,
           pg_database_size(current_database())::bigint as size_bytes`,
  top20_tables: `
    select n.nspname as schema,
           c.relname as table_name,
           pg_size_pretty(pg_table_size(c.oid)) as table_heap_pretty,
           pg_table_size(c.oid)::bigint as table_heap_bytes,
           pg_size_pretty(pg_indexes_size(c.oid)) as indexes_pretty,
           pg_indexes_size(c.oid)::bigint as indexes_bytes,
           pg_size_pretty(pg_total_relation_size(c.oid)) as total_pretty,
           pg_total_relation_size(c.oid)::bigint as total_bytes
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where c.relkind = 'r'
      and n.nspname not in ('pg_catalog', 'information_schema')
    order by pg_total_relation_size(c.oid) desc
    limit 20`,
  storage_buckets: `
    select b.id as bucket_id,
           b.public as is_public,
           b.file_size_limit,
           count(o.id)::int as object_count,
           coalesce(sum(nullif(o.metadata->>'size', '')::bigint), 0)::bigint as bytes_from_metadata,
           pg_size_pretty(coalesce(sum(nullif(o.metadata->>'size', '')::bigint), 0)) as size_pretty
    from storage.buckets b
    left join storage.objects o on o.bucket_id = b.id
    group by b.id, b.public, b.file_size_limit
    order by b.id`,
  auth_users_total: `select count(*)::int as auth_users_total from auth.users`,
  auth_providers: `
    select provider, count(*)::int as identity_count
    from auth.identities
    group by provider
    order by identity_count desc`,
  auth_flags: `
    select
      count(*) filter (where email_confirmed_at is not null)::int as email_confirmed,
      count(*) filter (where banned_until is not null)::int as banned
    from auth.users`,
  extensions: `select extname, extversion from pg_extension order by 1`,
  migrations: `
    select count(*)::int as applied_migrations,
           max(version) as latest_version
    from supabase_migrations.schema_migrations`,
};

async function main() {
  const raw = process.env.VALUEOR_G1_DATABASE_URL || process.env.DATABASE_URL || "";
  const { hostname } = assertSafeUrl(raw);

  // Confirm SQL file exists and contains no write verbs (defense-in-depth for operators).
  const sqlText = readFileSync(sqlPath, "utf8");
  if (/\b(insert|update|delete|truncate|alter|drop|create|grant|revoke|copy\s+\w+\s+from)\b/i.test(
    sqlText.replace(/--.*$/gm, ""),
  )) {
    // Allow words only inside comments already stripped; still block DDL/DML in body.
    const body = sqlText
      .split(/\r?\n/)
      .filter((l) => !l.trim().startsWith("--"))
      .join("\n");
    if (/\b(insert|update|delete|truncate|alter\s+table|drop|create|grant|revoke)\b/i.test(body)) {
      throw new Error("Refusing to run: SQL file body appears to contain write/DDL statements.");
    }
  }

  const client = new pg.Client({
    connectionString: raw,
    ssl: { rejectUnauthorized: false },
    statement_timeout: 60000,
    query_timeout: 60000,
  });

  const out = {
    gate: "G1",
    mode: "read_only",
    recorded_cloud_origin: recordedProductionSupabaseOrigin(),
    connected_host: hostname,
    timestamp_utc: new Date().toISOString(),
    results: {},
    errors: {},
  };

  try {
    await client.connect();
    await client.query("SET default_transaction_read_only = on");
    await client.query("SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY");
    await client.query("SET statement_timeout = '60s'");

    // Prove read-only: a write must fail.
    try {
      await client.query("CREATE TEMP TABLE valueor_g1_write_probe(id int)");
      out.errors.write_probe = "UNEXPECTED_WRITE_ALLOWED";
    } catch {
      out.write_probe = "blocked_as_expected";
    }

    for (const [name, sql] of Object.entries(QUERIES)) {
      try {
        const res = await client.query(sql);
        out.results[name] = res.rows;
      } catch (err) {
        out.errors[name] = redactError(err);
      }
    }
  } finally {
    try {
      await client.end();
    } catch {
      /* ignore */
    }
  }

  console.log(JSON.stringify(out, null, 2));
  if (out.errors.write_probe === "UNEXPECTED_WRITE_ALLOWED") process.exit(3);
  if (Object.keys(out.errors).length && !out.results.database_size) process.exit(2);
}

main().catch((err) => {
  console.error(JSON.stringify({ ok: false, error: redactError(err) }));
  process.exit(1);
});
