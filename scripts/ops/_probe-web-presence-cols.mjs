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
const cols=await c.query(`select column_name, data_type, is_nullable from information_schema.columns where table_schema='public' and table_name='web_presence_pages' order by ordinal_position`);
console.log(JSON.stringify(cols.rows,null,2));
const wcols=await c.query(`select column_name from information_schema.columns where table_schema='public' and table_name='web_chat_widgets' order by ordinal_position`);
console.log("widgets", wcols.rows.map(r=>r.column_name));
const cat=await c.query(`select column_name, is_nullable from information_schema.columns where table_schema='public' and table_name='catalog_products' order by ordinal_position`);
console.log("catalog", cat.rows);
await c.end();
