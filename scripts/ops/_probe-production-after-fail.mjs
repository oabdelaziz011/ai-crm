#!/usr/bin/env node
import { readFileSync, existsSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "../../lib/db/node_modules/pg/lib/index.js";
import { isRecordedProductionDatabaseUrl } from "../lib/env-mode.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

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

async function main() {
  const env = parseEnvFile("D:/ValueOR/project/.env");
  const ref = env.SUPABASE_PROJECT_REF.trim();
  const pw = encodeURIComponent(env.SUPABASE_DB_PASSWORD.trim());
  const region = (env.SUPABASE_REGION || "").trim();
  const urls = [
    `postgresql://postgres:${pw}@db.${ref}.supabase.co:5432/postgres`,
  ];
  if (region) {
    urls.push(
      `postgresql://postgres.${ref}:${pw}@aws-0-${region}.pooler.supabase.com:6543/postgres`,
    );
  }
  let client = null;
  let last = null;
  for (const url of urls) {
    if (!isRecordedProductionDatabaseUrl(url)) continue;
    const c = new pg.Client({
      connectionString: url,
      ssl: { rejectUnauthorized: false },
      connectionTimeoutMillis: 15000,
    });
    try {
      await c.connect();
      client = c;
      break;
    } catch (err) {
      last = err;
      try {
        await c.end();
      } catch {
        /* ignore */
      }
    }
  }
  if (!client) throw last || new Error("connect failed");
  const r = await client.query(`
    SELECT jsonb_build_object(
      'company_workspace_unlocked', EXISTS (
        SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname='company_workspace_unlocked'
      ),
      'company_publicly_unlocked', EXISTS (
        SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='internal' AND p.proname='company_publicly_unlocked'
      ),
      'web_presence_pages', to_regclass('public.web_presence_pages') IS NOT NULL,
      'history_20261118144500', EXISTS (
        SELECT 1 FROM supabase_migrations.schema_migrations WHERE version='20261118144500'
      ),
      'history_392', EXISTS (
        SELECT 1 FROM supabase_migrations.schema_migrations WHERE version::text ~ '^0*392$'
      ),
      'remote_447', (
        SELECT jsonb_build_object('version', version, 'name', name)
        FROM supabase_migrations.schema_migrations
        WHERE version::text ~ '^0*447$'
        ORDER BY version::text DESC LIMIT 1
      )
    ) AS j
  `);
  console.log(JSON.stringify(r.rows[0].j, null, 2));
  await client.end();
}

main().catch((e) => {
  console.error(JSON.stringify({ ok: false, error: String(e.message || e) }));
  process.exit(1);
});
