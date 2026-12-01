#!/usr/bin/env node
/**
 * APPROVED Production single-file apply for 20261118144500 only.
 * Loads DATABASE_URL from D:\ValueOR\project\.env (never prints it).
 * Never runs db push --include-all. Never touches 447 history except guard.
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import pg from "../../lib/db/node_modules/pg/lib/index.js";
import {
  isRecordedProductionDatabaseUrl,
  recordedProductionSupabaseOrigin,
} from "../lib/env-mode.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const expectedSha =
  "e0fbfcf879e3abd7bcf646ae2affe55e6b330dd91683b5577b3f685bcd568799";
const fwdName = "20261118144500_valueor_website_catalog_cloud_repair.sql";
const fwdPath = resolve(root, "supabase/migrations", fwdName);
const historyPath = resolve(
  root,
  "scripts/ops/PRODUCTION-HISTORY-RECONCILE-20261118144500.sql",
);
const postverifyPath = resolve(root, "scripts/ops/repair-postverify-readonly.sql");
const reportPath = resolve(root, "scripts/ops/PRODUCTION-POSTVERIFY-REPORT.md");
const resultPath = resolve(root, "scripts/ops/PRODUCTION-APPLY-RESULT.json");

function parseEnvFile(filePath) {
  const env = {};
  if (!existsSync(filePath)) return env;
  for (const line of readFileSync(filePath, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const match = trimmed.match(/^([A-Z0-9_]+)\s*=\s*(.*)$/);
    if (!match) continue;
    env[match[1]] = match[2].replace(/^["']|["']$/g, "");
  }
  return env;
}

function redact(err) {
  return String(err?.message || err).replace(/postgresql:\/\/[^\s"']+/gi, "[redacted-url]");
}

function loadEnvMap() {
  const candidates = [
    resolve("D:/ValueOR/project/.env"),
    resolve(root, ".env"),
  ];
  const merged = {};
  for (const p of candidates) {
    Object.assign(merged, parseEnvFile(p));
  }
  return merged;
}

function loadDbUrl() {
  const fromProc = process.env.VALUEOR_G1_DATABASE_URL || process.env.DATABASE_URL || "";
  if (fromProc.trim()) return fromProc.trim();
  const env = loadEnvMap();
  if (env.DATABASE_URL?.trim()) return env.DATABASE_URL.trim();

  const ref = (env.SUPABASE_PROJECT_REF || "").trim();
  const password = (env.SUPABASE_DB_PASSWORD || "").trim();
  const region = (env.SUPABASE_REGION || "").trim();
  if (ref !== "lfbtnskmvibikalsxwsm") {
    throw new Error(`REFUSING_UNEXPECTED_PROJECT_REF:${ref || "<empty>"}`);
  }
  if (!password) throw new Error("NO_DB_PASSWORD");

  // Prefer direct DB host (SQL-Editor-equivalent single connection).
  const direct = `postgresql://postgres:${encodeURIComponent(password)}@db.${ref}.supabase.co:5432/postgres`;
  if (region) {
    // Keep pooler as fallback candidate via env for retries only.
    process.env.__VALUEOR_POOLER_CANDIDATE = `postgresql://postgres.${ref}:${encodeURIComponent(password)}@aws-0-${region}.pooler.supabase.com:6543/postgres`;
  }
  return direct;
}

async function probe(client) {
  const r = await client.query(`
    SELECT jsonb_build_object(
      'history_20261118144500', EXISTS (
        SELECT 1 FROM supabase_migrations.schema_migrations WHERE version = '20261118144500'
      ),
      'history_name', (
        SELECT name FROM supabase_migrations.schema_migrations WHERE version = '20261118144500'
      ),
      'remote_447', (
        SELECT jsonb_build_object('version', version, 'name', name)
        FROM supabase_migrations.schema_migrations
        WHERE version::text ~ '^0*447$'
        ORDER BY version::text DESC LIMIT 1
      ),
      'web_presence_pages', to_regclass('public.web_presence_pages') IS NOT NULL,
      'web_chat_widgets', to_regclass('public.web_chat_widgets') IS NOT NULL,
      'website_public_resolve', EXISTS (
        SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname='website_public_resolve'
      ),
      'website_public_products', EXISTS (
        SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.proname='website_public_products'
      ),
      'price_tax_mode', EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema='public' AND table_name='catalog_products' AND column_name='price_tax_mode'
      ),
      'aliases', EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema='public' AND table_name='catalog_products' AND column_name='aliases'
      ),
      'split_rls_select', EXISTS (
        SELECT 1 FROM pg_policies
        WHERE schemaname='public' AND tablename='catalog_products' AND policyname='catalog_products_select'
      ),
      'feat_page', EXISTS (SELECT 1 FROM public.feature_definitions WHERE code='web_presence_page'),
      'perm_manage', EXISTS (SELECT 1 FROM public.permissions WHERE code='web_presence.manage')
    ) AS j
  `);
  return r.rows[0].j;
}

function objectsComplete(j) {
  return Boolean(
    j.web_presence_pages &&
      j.web_chat_widgets &&
      j.website_public_resolve &&
      j.website_public_products &&
      j.price_tax_mode &&
      j.aliases &&
      j.split_rls_select &&
      j.feat_page &&
      j.perm_manage,
  );
}

async function main() {
  const fwdSql = readFileSync(fwdPath, "utf8");
  const sha256 = createHash("sha256").update(fwdSql).digest("hex");
  if (sha256 !== expectedSha) {
    throw new Error(`SHA256_MISMATCH got=${sha256}`);
  }
  if (fwdSql.charCodeAt(0) === 0xfeff) {
    throw new Error("BOM_PRESENT");
  }

  const dbUrl = loadDbUrl();
  if (!isRecordedProductionDatabaseUrl(dbUrl)) {
    throw new Error("REFUSING_NON_RECORDED_PRODUCTION_DB_URL");
  }

  async function connectWithFallback(primaryUrl) {
    const urls = [primaryUrl];
    if (process.env.__VALUEOR_POOLER_CANDIDATE) {
      urls.push(process.env.__VALUEOR_POOLER_CANDIDATE);
      delete process.env.__VALUEOR_POOLER_CANDIDATE;
    }
    let lastErr = null;
    for (const url of urls) {
      if (!isRecordedProductionDatabaseUrl(url)) {
        lastErr = new Error("REFUSING_NON_RECORDED_PRODUCTION_DB_URL");
        continue;
      }
      const c = new pg.Client({
        connectionString: url,
        ssl: { rejectUnauthorized: false },
        statement_timeout: 300000,
        query_timeout: 300000,
      });
      try {
        await c.connect();
        return c;
      } catch (err) {
        lastErr = err;
        try {
          await c.end();
        } catch {
          /* ignore */
        }
      }
    }
    throw lastErr || new Error("CONNECT_FAILED");
  }

  const result = {
    ok: false,
    phase: "init",
    project: "lfbtnskmvibikalsxwsm",
    recorded_origin: recordedProductionSupabaseOrigin(),
    file: fwdName,
    sha256,
    timestamp_utc: new Date().toISOString(),
    already_applied: false,
    apply: null,
    history: null,
    postverify: null,
    before: null,
    after: null,
  };

  let client;
  try {
    client = await connectWithFallback(dbUrl);
    result.phase = "probe_before";
    result.before = await probe(client);

    const historyPresent = Boolean(result.before.history_20261118144500);
    const objsOk = objectsComplete(result.before);

    if (historyPresent && objsOk) {
      result.already_applied = true;
      result.phase = "already_complete";
      result.apply = { skipped: true, reason: "history+objects already present" };
    } else if (objsOk && !historyPresent) {
      result.phase = "objects_present_history_missing";
      result.apply = { skipped: true, reason: "objects already present; history reconcile only" };
    } else {
      result.phase = "apply_forward_sql";
      try {
        await client.query(fwdSql);
        result.apply = { ok: true };
      } catch (err) {
        result.apply = { ok: false, error: redact(err) };
        throw err;
      }
    }

    // History reconcile only for 20261118144500
    result.phase = "history_reconcile";
    const historySql = readFileSync(historyPath, "utf8");
    try {
      const histRes = await client.query(historySql);
      result.history = {
        ok: true,
        row: histRes.rows?.[0]?.history_reconcile_result ?? histRes.rows?.[0] ?? null,
      };
    } catch (err) {
      result.history = { ok: false, error: redact(err) };
      throw err;
    }

    result.phase = "postverify";
    const postSql = readFileSync(postverifyPath, "utf8");
    const postRes = await client.query(postSql);
    // First statement is the jsonb aggregate; grants query may be second
    result.postverify = postRes.rows?.[0]?.repair_postverify ?? postRes.rows?.[0] ?? null;
    if (Array.isArray(postRes) && postRes[0]?.rows?.[0]?.repair_postverify) {
      result.postverify = postRes[0].rows[0].repair_postverify;
    }

    // node-pg with multiple statements: may return array of results
    if (Array.isArray(postRes)) {
      const main = postRes.find((r) => r.rows?.[0]?.repair_postverify);
      if (main) result.postverify = main.rows[0].repair_postverify;
    }

    result.after = await probe(client);
    result.ok =
      objectsComplete(result.after) &&
      Boolean(result.after.history_20261118144500) &&
      result.after.remote_447?.name === "whatsapp_connection_lifecycle" &&
      result.history?.ok === true;

    result.phase = result.ok ? "complete" : "complete_with_failures";
  } catch (err) {
    result.ok = false;
    result.error = redact(err);
  } finally {
    try {
      await client.end();
    } catch {
      /* ignore */
    }
  }

  writeFileSync(resultPath, JSON.stringify(result, null, 2) + "\n", "utf8");

  // Update postverify report (no secrets)
  const md = `# ValueOR — Production Postverify Report

**Status:** ${result.ok ? "**PASS**" : "**FAIL**"}  
**Executed UTC:** ${result.timestamp_utc}  
**File:** \`${fwdName}\`  
**SHA256:** \`${sha256}\`  
**Already applied:** ${result.already_applied}

## Checklist

| Check | Expected | Observed |
|-------|----------|----------|
| History row \`20261118144500\` | present | ${result.after?.history_20261118144500 ? "present (" + (result.after?.history_name || "") + ")" : "MISSING"} |
| Forged history 398–424 | absent (forward strategy) | not inserted by this run |
| Remote 447 name unchanged | \`whatsapp_connection_lifecycle\` | ${result.after?.remote_447?.name ?? "MISSING"} |
| \`web_presence_pages\` / \`web_chat_widgets\` | exist | ${result.after?.web_presence_pages} / ${result.after?.web_chat_widgets} |
| \`website_public_resolve\` / \`website_public_products\` | exist | ${result.after?.website_public_resolve} / ${result.after?.website_public_products} |
| \`price_tax_mode\` / \`aliases\` | exist | ${result.after?.price_tax_mode} / ${result.after?.aliases} |
| \`catalog_products_select\` policy | exist (416) | ${result.after?.split_rls_select} |
| Features/perms | present | feat=${result.after?.feat_page} perm=${result.after?.perm_manage} |
| Apply phase | ok/skipped | ${JSON.stringify(result.apply)} |
| History reconcile | ok | ${result.history?.ok} |

## Raw postverify JSON

\`\`\`json
${JSON.stringify(result.postverify, null, 2)}
\`\`\`

## Probe after

\`\`\`json
${JSON.stringify(result.after, null, 2)}
\`\`\`
`;
  writeFileSync(reportPath, md, "utf8");

  console.log(
    JSON.stringify(
      {
        ok: result.ok,
        phase: result.phase,
        already_applied: result.already_applied,
        apply: result.apply,
        history_ok: result.history?.ok ?? false,
        after: result.after,
        error: result.error ?? null,
        result_path: "scripts/ops/PRODUCTION-APPLY-RESULT.json",
      },
      null,
      2,
    ),
  );
  process.exit(result.ok ? 0 : 1);
}

main().catch((err) => {
  console.error(JSON.stringify({ ok: false, error: redact(err) }, null, 2));
  process.exit(1);
});
