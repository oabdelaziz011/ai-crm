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
const companyId = "2d27f7fb-c15e-4d60-84e9-1793f36f2172";
const fd = await c.query(`
  SELECT code, default_enabled, is_billable, requires_subscription, is_active
  FROM public.feature_definitions
  WHERE code IN ('web_presence_page','web_chat_widget')
`);
const ff = await c.query(`
  SELECT feature_code, is_globally_enabled FROM public.feature_flags
  WHERE feature_code IN ('web_presence_page','web_chat_widget')
`);
const ov = await c.query(`
  SELECT feature_code, override_state, source, is_active
  FROM public.company_feature_overrides
  WHERE company_id=$1 AND feature_code IN ('web_presence_page','web_chat_widget')
`, [companyId]);
const en = await c.query(`
  SELECT public.is_feature_enabled($1,'web_presence_page') AS page,
         public.is_feature_enabled($1,'web_chat_widget') AS chat
`, [companyId]);
console.log(JSON.stringify({ fd: fd.rows, ff: ff.rows, ov: ov.rows, en: en.rows[0] }, null, 2));

const ovCols = await c.query(`
  SELECT column_name, is_nullable, column_default
  FROM information_schema.columns
  WHERE table_schema='public' AND table_name='company_feature_overrides'
  ORDER BY ordinal_position
`);
console.log("override_cols", ovCols.rows);
await c.end();
