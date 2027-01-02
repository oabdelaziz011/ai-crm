/**
 * Shared local-only migration apply helper matching 470/471 bookkeeping:
 * - refuse non-localhost
 * - skip if version already recorded
 * - otherwise run SQL + insert schema_migrations version
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import pg from "../lib/db/node_modules/pg/lib/index.js";
import { resolveProjectRoot } from "./lib/supabase-env.mjs";

const UTF8_BOM = 0xfeff;

/** Strip only a leading UTF-8 BOM. Leave all other SQL content unchanged. */
export function stripLeadingUtf8Bom(sql) {
  if (typeof sql !== "string" || sql.length === 0) return sql;
  return sql.charCodeAt(0) === UTF8_BOM ? sql.slice(1) : sql;
}

/** Read a UTF-8 SQL file and remove a leading BOM if present. */
export function readMigrationSql(filePath) {
  return stripLeadingUtf8Bom(readFileSync(filePath, "utf8"));
}

function assertLocalConnectionString(version, connectionString) {
  if (!/127\.0\.0\.1|localhost/.test(connectionString) || /supabase\.co|pooler\.supabase/i.test(connectionString)) {
    throw new Error(`Refusing to apply migration ${version} against a production DATABASE_URL.`);
  }
  const parsed = new URL(connectionString);
  if (parsed.hostname !== "127.0.0.1" && parsed.hostname !== "localhost") {
    throw new Error(`Refusing non-local host: ${parsed.hostname}`);
  }
  if (parsed.port && parsed.port !== "54322") {
    throw new Error(`Refusing non-local Postgres port: ${parsed.port}`);
  }
}

export async function applyLocalMigration({
  version,
  migrationFile,
  verifySql,
  client,
  migrationsDir,
  root: rootOverride,
} = {}) {
  const root = rootOverride ?? resolveProjectRoot(import.meta.url);
  const connectionString =
    process.env.DATABASE_URL?.trim() || "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
  const ownsClient = !client;
  if (ownsClient) {
    assertLocalConnectionString(version, connectionString);
  }

  const sqlDir = migrationsDir ?? resolve(root, "supabase/migrations");
  const sql = readMigrationSql(resolve(sqlDir, migrationFile));
  const c = client ?? new pg.Client({ connectionString });
  if (ownsClient) {
    await c.connect();
  }
  const report = { migration: migrationFile, version, applied: false };
  try {
    const existing = await c.query(
      `select version from supabase_migrations.schema_migrations where version = $1`,
      [version],
    );
    if ((existing.rowCount ?? 0) > 0) {
      report.skipped = "already_applied";
    } else {
      await c.query("begin");
      await c.query(sql);
      await c.query(`insert into supabase_migrations.schema_migrations (version) values ($1)`, [version]);
      await c.query("commit");
      report.applied = true;
    }
    if (typeof verifySql === "function") {
      report.verify = await verifySql(c);
    }
    console.log(JSON.stringify(report, null, 2));
  } catch (error) {
    try {
      await c.query("rollback");
    } catch {
      /* ignore */
    }
    throw error;
  } finally {
    if (ownsClient) {
      await c.end();
    }
  }
}
