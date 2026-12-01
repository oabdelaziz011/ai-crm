/**
 * LOCAL ONLY — forward migration rehearsal on 127.0.0.1:54322
 * Simulates Cloud hole by dropping website/tax objects inside a transaction, applies forward SQL, verifies, ROLLBACKs.
 * Also runs `supabase db push --dry-run` against local DB for CLI scope signal.
 * Never uses Production credentials.
 */
import pg from "../../lib/db/node_modules/pg/lib/index.js";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const fwdName = "20261118144500_valueor_website_catalog_cloud_repair.sql";
const fwdPath = resolve(root, "supabase/migrations", fwdName);
const reportPath = resolve(root, "scripts/ops/FORWARD-MIGRATION-REHEARSAL-REPORT.md");
const dbUrl = "postgresql://postgres:postgres@127.0.0.1:54322/postgres";

const fwdSql = readFileSync(fwdPath, "utf8");
const sha256 = createHash("sha256").update(fwdSql).digest("hex");

function sh(cmd, args) {
  const r = spawnSync(cmd, args, { encoding: "utf8", cwd: root, shell: true });
  return { status: r.status, out: `${r.stdout || ""}\n${r.stderr || ""}` };
}

async function main() {
  const client = new pg.Client({ connectionString: dbUrl, statement_timeout: 180000 });
  await client.connect();

  const before = {
    has_pages: false,
    has_tax: false,
    branding_n: null,
    catalog_n: null,
  };
  try {
    before.has_pages = (
      await client.query(`select to_regclass('public.web_presence_pages') is not null as ok`)
    ).rows[0].ok;
    before.has_tax = (
      await client.query(
        `select exists(select 1 from information_schema.columns where table_schema='public' and table_name='catalog_products' and column_name='price_tax_mode') as ok`,
      )
    ).rows[0].ok;
    before.branding_n = (
      await client.query(
        `select count(*)::int as n from storage.objects where bucket_id='company-branding'`,
      )
    ).rows[0]?.n;
    before.catalog_n = (await client.query(`select count(*)::int as n from public.catalog_products`))
      .rows[0]?.n;
  } catch (e) {
    before.probe_error = String(e.message || e);
  }

  let applyOk = false;
  let applyErr = null;
  const after = {};

  await client.query("BEGIN");
  try {
    // Simulate Cloud hole (local transaction only)
    await client.query(`
      DROP TABLE IF EXISTS public.web_chat_rate_limit_buckets CASCADE;
      DROP TABLE IF EXISTS public.web_chat_message_submissions CASCADE;
      DROP TABLE IF EXISTS public.web_chat_visitor_sessions CASCADE;
      DROP TABLE IF EXISTS public.web_presence_pages CASCADE;
      DROP TABLE IF EXISTS public.web_chat_widgets CASCADE;
      DROP FUNCTION IF EXISTS public.website_public_resolve(text) CASCADE;
      DROP FUNCTION IF EXISTS public.website_public_products(text) CASCADE;
      DROP FUNCTION IF EXISTS public.website_slug_available(uuid, text) CASCADE;
      DROP FUNCTION IF EXISTS public.website_booking_catalog(uuid) CASCADE;
      DROP FUNCTION IF EXISTS public.website_service_pricing(uuid, uuid) CASCADE;
      DROP FUNCTION IF EXISTS internal.website_published_context(text) CASCADE;
    `);
    // Remove tax/alias cols if present
    await client.query(`
      ALTER TABLE public.catalog_products DROP COLUMN IF EXISTS price_tax_mode;
      ALTER TABLE public.catalog_products DROP COLUMN IF EXISTS tax_percent;
      ALTER TABLE public.catalog_products DROP COLUMN IF EXISTS aliases;
    `);
    // Soft-delete web presence seeds if present
    await client.query(`DELETE FROM public.feature_definitions WHERE code IN ('web_presence_page','web_chat_widget')`);
    await client.query(`DELETE FROM public.permissions WHERE code IN ('web_presence.view','web_presence.manage')`);

    await client.query(fwdSql);
    applyOk = true;

    after.web_presence_pages = (
      await client.query(`select to_regclass('public.web_presence_pages') is not null as ok`)
    ).rows[0].ok;
    after.web_chat_widgets = (
      await client.query(`select to_regclass('public.web_chat_widgets') is not null as ok`)
    ).rows[0].ok;
    after.resolve = (
      await client.query(
        `select exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='website_public_resolve') as ok`,
      )
    ).rows[0].ok;
    after.products_rpc = (
      await client.query(
        `select exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='website_public_products') as ok`,
      )
    ).rows[0].ok;
    after.price_tax_mode = (
      await client.query(
        `select exists(select 1 from information_schema.columns where table_schema='public' and table_name='catalog_products' and column_name='price_tax_mode') as ok`,
      )
    ).rows[0].ok;
    after.aliases = (
      await client.query(
        `select exists(select 1 from information_schema.columns where table_schema='public' and table_name='catalog_products' and column_name='aliases') as ok`,
      )
    ).rows[0].ok;
    after.split_policy = (
      await client.query(
        `select exists(select 1 from pg_policy p join pg_class c on c.oid=p.polrelid join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relname='catalog_products' and p.polname='catalog_products_select') as ok`,
      )
    ).rows[0].ok;
    after.feat_page = (
      await client.query(`select exists(select 1 from public.feature_definitions where code='web_presence_page') as ok`)
    ).rows[0].ok;
    after.perm_manage = (
      await client.query(`select exists(select 1 from public.permissions where code='web_presence.manage') as ok`)
    ).rows[0].ok;
    after.branding_n = (
      await client.query(`select count(*)::int as n from storage.objects where bucket_id='company-branding'`)
    ).rows[0].n;
    after.catalog_n = (await client.query(`select count(*)::int as n from public.catalog_products`)).rows[0].n;
    after.unspecified_ok = (
      await client.query(
        `select pg_get_constraintdef(c.oid) as d from pg_constraint c join pg_class t on t.oid=c.conrelid join pg_namespace n on n.oid=t.relnamespace where n.nspname='public' and t.relname='catalog_products' and c.conname='catalog_products_price_tax_mode_check'`,
      )
    ).rows[0]?.d?.includes("unspecified");
  } catch (e) {
    applyErr = String(e.message || e);
  } finally {
    await client.query("ROLLBACK");
    await client.end();
  }

  const dry = sh("npx", ["supabase", "db", "push", "--dry-run", "--yes"]);
  const dryOut = dry.out;
  const proposesHistorical = /398_|399_|400_|416_|420_|447_preferred|419_website|421_sales|423_crm/.test(
    dryOut,
  );
  const proposesForward = /20261118144500/.test(dryOut);
  const includeAllHint = /include-all/i.test(dryOut);
  let cliGate = "FAIL";
  if (proposesForward && !proposesHistorical && !includeAllHint && dry.status === 0) cliGate = "PASS";
  else if (includeAllHint || proposesHistorical) cliGate = "FAIL";
  else if (proposesForward && includeAllHint) cliGate = "FAIL";
  else cliGate = "FAIL";

  const sqlGate =
    applyOk &&
    after.web_presence_pages &&
    after.web_chat_widgets &&
    after.resolve &&
    after.products_rpc &&
    after.price_tax_mode &&
    after.aliases &&
    after.split_policy &&
    after.feat_page &&
    after.perm_manage &&
    after.unspecified_ok
      ? "PASS"
      : "FAIL";

  const storageGate =
    before.branding_n == null || after.branding_n === before.branding_n ? "PASS" : "FAIL";

  const report = `# Forward Migration Rehearsal Report

**Environment:** local Postgres \`127.0.0.1:54322/postgres\` (transaction rolled back)  
**Forward file:** \`${fwdName}\`  
**SHA256:** \`${sha256}\`  
**CLI:** supabase via npx (see dry-run)  

## SQL hole-fill rehearsal (transaction + ROLLBACK)

| Check | Result |
|-------|--------|
| Apply forward SQL after simulating Cloud hole | ${applyOk ? "PASS" : "FAIL"} |
| Error | ${applyErr ? applyErr.replace(/\\|/g, "/") : "—"} |
| web_presence_pages | ${after.web_presence_pages} |
| web_chat_widgets | ${after.web_chat_widgets} |
| website_public_resolve | ${after.resolve} |
| website_public_products | ${after.products_rpc} |
| price_tax_mode / aliases | ${after.price_tax_mode} / ${after.aliases} |
| 416 split policy catalog_products_select | ${after.split_policy} |
| feature web_presence_page / perm manage | ${after.feat_page} / ${after.perm_manage} |
| tax mode allows unspecified (424) | ${after.unspecified_ok} |
| Storage branding count before→after | ${before.branding_n} → ${after.branding_n} |
| Catalog row count before→after | ${before.catalog_n} → ${after.catalog_n} |
| **SQL rehearsal gate** | **${sqlGate}** |
| **Storage preservation gate** | **${storageGate}** |

## CLI dry-run scope (local default target)

| Check | Result |
|-------|--------|
| Exit status | ${dry.status} |
| Proposes \`20261118144500\` | ${proposesForward} |
| Proposes historical/excluded versions | ${proposesHistorical} |
| Mentions \`--include-all\` | ${includeAllHint} |
| **CLI migration scope gate** | **${cliGate}** |

### Dry-run output (truncated)

\`\`\`
${dryOut.slice(0, 10000)}
\`\`\`

## Notes

- Rehearsal drops website/tax objects only inside a local transaction and always \`ROLLBACK\` — local durable data unchanged.
- This is **not** a full Production dump restore; dependency fidelity depends on local schema completeness.
- Multi-tenant authenticated browser E2E was **not** run in this pass (mark UNKNOWN in readiness gates).
`;

  writeFileSync(reportPath, report, "utf8");
  console.log(
    JSON.stringify(
      { applyOk, applyErr, sqlGate, storageGate, cliGate, sha256, after, before },
      null,
      2,
    ),
  );
  process.exit(sqlGate === "PASS" ? 0 : 2);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
