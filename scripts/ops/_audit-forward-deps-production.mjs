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

async function connect() {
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
  let last = null;
  for (const url of urls) {
    if (!isRecordedProductionDatabaseUrl(url)) continue;
    const c = new pg.Client({
      connectionString: url,
      ssl: { rejectUnauthorized: false },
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
  throw last || new Error("connect failed");
}

const REQUIRED_FUNCS = [
  ["public", "company_workspace_unlocked"],
  ["internal", "company_publicly_unlocked"],
  ["public", "is_super_admin"],
  ["public", "is_feature_enabled"],
  ["public", "current_company_id"],
  ["public", "set_updated_at"],
  ["public", "user_has_permission"],
  ["public", "company_has_permission"],
  ["internal", "company_has_permission"],
  ["internal", "is_noncommercial_channel_catalog_key"],
  ["internal", "resolve_channel_commercial_feature_code"],
  ["public", "lead_platform_ensure_default_pipeline"],
];

const REQUIRED_TABLES = [
  "companies",
  "company_channels",
  "feature_definitions",
  "permissions",
  "feature_definition_permissions",
  "feature_flags",
  "platform_role_template_permissions",
  "role_permissions",
  "catalog_products",
  "conversations",
  "conversation_messages",
  "channel_sessions",
  "ai_employees",
  "leads",
  "lead_sources",
];

// Created by forward — expected missing before apply
const FORWARD_CREATED_TABLES = [
  "web_presence_pages",
  "web_chat_widgets",
  "web_chat_visitor_sessions",
  "web_chat_message_submissions",
  "web_chat_rate_limit_buckets",
];

async function main() {
  const client = await connect();
  try {
    const funcs = {};
    for (const [schema, name] of REQUIRED_FUNCS) {
      const r = await client.query(
        `SELECT EXISTS (
           SELECT 1 FROM pg_proc p
           JOIN pg_namespace n ON n.oid=p.pronamespace
           WHERE n.nspname=$1 AND p.proname=$2
         ) AS ok`,
        [schema, name],
      );
      funcs[`${schema}.${name}`] = r.rows[0].ok;
    }
    const tables = {};
    for (const t of REQUIRED_TABLES) {
      const r = await client.query(`SELECT to_regclass($1) IS NOT NULL AS ok`, [
        `public.${t}`,
      ]);
      tables[t] = r.rows[0].ok;
    }
    const forwardTables = {};
    for (const t of FORWARD_CREATED_TABLES) {
      const r = await client.query(`SELECT to_regclass($1) IS NOT NULL AS ok`, [
        `public.${t}`,
      ]);
      forwardTables[t] = r.rows[0].ok;
    }
    const missingFuncs = Object.entries(funcs)
      .filter(([, v]) => !v)
      .map(([k]) => k);
    const missingTables = Object.entries(tables)
      .filter(([, v]) => !v)
      .map(([k]) => k);
    console.log(
      JSON.stringify(
        {
          missing_required_funcs: missingFuncs,
          missing_required_tables: missingTables,
          funcs,
          tables,
          forward_created_tables_before_apply: forwardTables,
        },
        null,
        2,
      ),
    );
  } finally {
    await client.end();
  }
}

main().catch((e) => {
  console.error(JSON.stringify({ ok: false, error: String(e.message || e) }));
  process.exit(1);
});
