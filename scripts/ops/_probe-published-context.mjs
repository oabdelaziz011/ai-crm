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
const def=await c.query(`
  SELECT pg_get_functiondef(p.oid) AS def
  FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
  WHERE n.nspname='internal' AND p.proname='website_published_context'
`);
console.log(def.rows[0]?.def || "MISSING");
const localShape = await c.query(`
  SELECT
    EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='web_presence_pages' AND column_name='slug') AS has_slug,
    EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='web_presence_pages' AND column_name='portal_settings_id') AS has_portal_settings_id,
    EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='web_presence_pages' AND column_name='headline') AS has_headline,
    EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='web_presence_pages' AND column_name='headline_override') AS has_headline_override
`);
console.log(localShape.rows[0]);
await c.end();
