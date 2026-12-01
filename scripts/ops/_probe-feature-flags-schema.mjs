import { readFileSync, existsSync } from "node:fs";
import pg from "../../lib/db/node_modules/pg/lib/index.js";
import { isRecordedProductionDatabaseUrl } from "../lib/env-mode.mjs";

function parse(p) {
  const e = {};
  if (!existsSync(p)) return e;
  for (const line of readFileSync(p, "utf8").split(/\n/)) {
    const t = line.trim();
    if (!t || t[0] === "#") continue;
    const m = t.match(/^([A-Z0-9_]+)\s*=\s*(.*)$/);
    if (!m) continue;
    e[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
  return e;
}

const env = parse("D:/ValueOR/project/.env");
const ref = env.SUPABASE_PROJECT_REF.trim();
const pw = encodeURIComponent(env.SUPABASE_DB_PASSWORD.trim());
const region = env.SUPABASE_REGION.trim();
const urls = [
  `postgresql://postgres:${pw}@db.${ref}.supabase.co:5432/postgres`,
  `postgresql://postgres.${ref}:${pw}@aws-0-${region}.pooler.supabase.com:6543/postgres`,
];
let c;
let last;
for (const url of urls) {
  if (!isRecordedProductionDatabaseUrl(url)) continue;
  c = new pg.Client({
    connectionString: url,
    ssl: { rejectUnauthorized: false },
    connectionTimeoutMillis: 20000,
  });
  try {
    await c.connect();
    break;
  } catch (e) {
    last = e;
    try {
      await c.end();
    } catch {}
    c = null;
  }
}
if (!c) throw last;

const regs = await c.query(`
  SELECT
    to_regclass('public.feature_flags') AS feature_flags,
    to_regclass('public.company_features') AS company_features,
    to_regclass('public.company_feature_flags') AS company_feature_flags,
    to_regclass('public.feature_definitions') AS feature_definitions
`);
console.log("regs", regs.rows[0]);

for (const t of ["feature_flags", "company_features", "company_feature_flags", "feature_definitions", "is_feature_enabled"]) {
  const cols = await c.query(
    `SELECT column_name, data_type FROM information_schema.columns
     WHERE table_schema='public' AND table_name=$1 ORDER BY ordinal_position`,
    [t],
  );
  if (cols.rows.length) console.log(t, cols.rows);
}

const fn = await c.query(`
  SELECT pg_get_functiondef(p.oid) AS def
  FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
  WHERE n.nspname='public' AND p.proname='is_feature_enabled'
  LIMIT 1
`);
console.log("is_feature_enabled_snippet", (fn.rows[0]?.def || "").slice(0, 800));

const sample = await c.query(`
  SELECT code FROM public.feature_definitions
  WHERE code IN ('web_presence_page','web_chat_widget') OR code ILIKE '%web%'
  LIMIT 20
`);
console.log("features", sample.rows);

await c.end();
