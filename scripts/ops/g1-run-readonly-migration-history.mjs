#!/usr/bin/env node
/**
 * ValueOR — run READ-ONLY migration history SQL against Cloud.
 *
 * Usage (PowerShell — process env only):
 *   $env:VALUEOR_G1_DATABASE_URL = '<production pooler URL>'
 *   node scripts/ops/g1-run-readonly-migration-history.mjs
 *   Remove-Item Env:VALUEOR_G1_DATABASE_URL
 *
 * If no URL is set, exits 1 and prints SQL Editor instructions (no invented history).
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
const sqlPath = resolve(root, "scripts/ops/g1-readonly-migration-history.sql");

function redactError(err) {
  return String(err?.message || err).replace(/postgresql:\/\/[^\s]+/gi, "[redacted-url]");
}

function assertSafeUrl(raw) {
  if (!raw?.trim()) {
    throw new Error(
      "NO_DB_URL: Missing VALUEOR_G1_DATABASE_URL or DATABASE_URL. Run scripts/ops/g1-readonly-migration-history.sql in Supabase SQL Editor instead.",
    );
  }
  let hostname = "";
  try {
    hostname = new URL(raw.trim().replace(/^postgresql:/i, "http:")).hostname;
  } catch {
    throw new Error("DATABASE_URL is not a parseable URL.");
  }
  if (process.env.VALUEOR_G1_ALLOW_ANY_HOST !== "1" && !isProductionDatabaseUrl(raw)) {
    throw new Error(
      `Refusing host "${hostname}". Expected hosted Supabase pooler/db URL.`,
    );
  }
  return { hostname };
}

function assertSqlReadOnly(sqlText) {
  const body = sqlText
    .split(/\r?\n/)
    .filter((l) => !l.trim().startsWith("--"))
    .join("\n");
  if (/\b(insert|update|delete|truncate|alter\s+table|drop|create|grant|revoke)\b/i.test(body)) {
    throw new Error("Refusing to run: SQL file body appears to contain write/DDL statements.");
  }
}

async function main() {
  const raw = process.env.VALUEOR_G1_DATABASE_URL || process.env.DATABASE_URL || "";
  let hostname;
  try {
    ({ hostname } = assertSafeUrl(raw));
  } catch (err) {
    const sqlText = readFileSync(sqlPath, "utf8");
    console.error(
      JSON.stringify(
        {
          ok: false,
          error: redactError(err),
          instruction:
            "Paste scripts/ops/g1-readonly-migration-history.sql into Supabase SQL Editor for project lfbtnskmvibikalsxwsm and return the JSON row.",
          sql_path: "scripts/ops/g1-readonly-migration-history.sql",
          sql_bytes: Buffer.byteLength(sqlText, "utf8"),
        },
        null,
        2,
      ),
    );
    process.exit(1);
  }

  const sqlText = readFileSync(sqlPath, "utf8");
  assertSqlReadOnly(sqlText);

  const client = new pg.Client({
    connectionString: raw,
    ssl: { rejectUnauthorized: false },
    statement_timeout: 60000,
    query_timeout: 60000,
  });

  const out = {
    gate: "migration_repair_inventory",
    mode: "read_only",
    recorded_cloud_origin: recordedProductionSupabaseOrigin(),
    connected_host: hostname,
    timestamp_utc: new Date().toISOString(),
  };

  try {
    await client.connect();
    await client.query("SET default_transaction_read_only = on");
    await client.query("SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY");
    await client.query("SET statement_timeout = '60s'");

    try {
      await client.query("CREATE TEMP TABLE valueor_mig_hist_write_probe(id int)");
      out.write_probe = "UNEXPECTED_WRITE_ALLOWED";
    } catch {
      out.write_probe = "blocked_as_expected";
    }

    const res = await client.query(sqlText);
    out.row = res.rows[0] ?? null;
  } finally {
    try {
      await client.end();
    } catch {
      /* ignore */
    }
  }

  console.log(JSON.stringify(out, null, 2));
  if (out.write_probe === "UNEXPECTED_WRITE_ALLOWED") process.exit(3);
}

main().catch((err) => {
  console.error(JSON.stringify({ ok: false, error: redactError(err) }));
  process.exit(1);
});
