import { readFileSync, existsSync } from "node:fs";
import pg from "../../lib/db/node_modules/pg/lib/index.js";
import { isRecordedProductionDatabaseUrl } from "../lib/env-mode.mjs";
function parse(p){const e={};if(!existsSync(p))return e;for(const line of readFileSync(p,"utf8").split(/\n/)){const t=line.trim();if(!t||t[0]==="#")continue;const m=t.match(/^([A-Z0-9_]+)\s*=\s*(.*)$/);if(!m)continue;e[m[1]]=m[2].replace(/^["']|["']$/g,""); }return e;}
const env=parse("D:/ValueOR/project/.env");
const ref=env.SUPABASE_PROJECT_REF.trim();
const pw=encodeURIComponent(env.SUPABASE_DB_PASSWORD.trim());
const region=env.SUPABASE_REGION.trim();
const urls=[`postgresql://postgres:${pw}@db.${ref}.supabase.co:5432/postgres`,`postgresql://postgres.${ref}:${pw}@aws-0-${region}.pooler.supabase.com:6543/postgres`];
let c; for(const url of urls){ if(!isRecordedProductionDatabaseUrl(url)) continue; c=new pg.Client({connectionString:url,ssl:{rejectUnauthorized:false},connectionTimeoutMillis:20000}); try{await c.connect();break;}catch{try{await c.end()}catch{};c=null;} }

const resolve = await c.query(`
  SELECT pg_get_function_identity_arguments(p.oid) args, pg_get_functiondef(p.oid) def
  FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
  WHERE n.nspname='public' AND p.proname='website_public_resolve'
`);
for (const r of resolve.rows) {
  console.log("resolve_args", r.args);
  console.log(r.def.slice(0, 1200));
  console.log("---");
}

const portal = await c.query(`
  SELECT column_name FROM information_schema.columns
  WHERE table_schema='public' AND table_name='customer_portal_settings'
  ORDER BY ordinal_position
`);
console.log("portal_settings_cols", portal.rows.map(r=>r.column_name));

const pages = await c.query(`select count(*)::int n from public.web_presence_pages`);
console.log("pages_count", pages.rows[0]);

const hist = await c.query(`select version,name from supabase_migrations.schema_migrations where version in ('20261118144500','399','398') or name ilike '%web_presence%' order by version`);
console.log("history", hist.rows);

await c.end();
