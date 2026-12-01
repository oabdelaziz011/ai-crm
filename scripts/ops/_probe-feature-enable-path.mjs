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
  } catch {
    try {
      await c.end();
    } catch {}
    c = null;
  }
}

const def = await c.query(`
  SELECT pg_get_functiondef(p.oid) AS def
  FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
  WHERE n.nspname='internal' AND p.proname='is_feature_enabled'
  LIMIT 1
`);
console.log(def.rows[0].def);

const tables = await c.query(`
  SELECT table_name FROM information_schema.tables
  WHERE table_schema='public'
    AND table_name ~* 'feature|entitlement|subscription|plan'
  ORDER BY table_name
`);
console.log("tables", tables.rows.map((r) => r.table_name));

await c.end();
