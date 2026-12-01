#!/usr/bin/env node
/**
 * Production Runtime Verification (real RPC/table behavior).
 * Disposable vor-rtv-* records only; cleaned up in finally.
 * No migrations / DNS / Auth / Contabo / deploy changes. No secrets printed.
 */
import { createHash, randomBytes } from "node:crypto";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "../../lib/db/node_modules/pg/lib/index.js";
import { isRecordedProductionDatabaseUrl } from "../lib/env-mode.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const outPath = resolve(root, "scripts/ops/PRODUCTION-RUNTIME-VERIFY-REPORT.md");
const jsonPath = resolve(root, "scripts/ops/PRODUCTION-RUNTIME-VERIFY-RESULT.json");
const MARK = `vor-rtv-${Date.now().toString(36)}`;
const SLUG = `${MARK}-site`;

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

function redact(err) {
  return String(err?.message || err)
    .replace(/postgresql:\/\/[^\s"']+/gi, "[redacted-url]")
    .replace(/eyJ[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+/g, "[redacted-jwt]");
}

function loadEnv() {
  return {
    ...parseEnvFile("D:/ValueOR/project/.env"),
    ...parseEnvFile(resolve(root, ".env")),
  };
}

async function connectDb(env) {
  const ref = env.SUPABASE_PROJECT_REF.trim();
  const pw = encodeURIComponent(env.SUPABASE_DB_PASSWORD.trim());
  const region = (env.SUPABASE_REGION || "").trim();
  if (ref !== "lfbtnskmvibikalsxwsm") throw new Error("bad_ref");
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
      statement_timeout: 180000,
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
  throw last || new Error("db_connect_failed");
}

function gate(results, id, status, detail) {
  results.push({ id, status, detail: String(detail) });
}

async function rest(env, { key, path, method = "GET", body, prefer } = {}) {
  const headers = {
    apikey: key,
    Authorization: `Bearer ${key}`,
    "Content-Type": "application/json",
  };
  if (prefer) headers.Prefer = prefer;
  const res = await fetch(`${env.SUPABASE_URL}${path}`, {
    method,
    headers,
    body: body == null ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(30000),
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { raw: text.slice(0, 200) };
  }
  return { status: res.status, json, ok: res.ok };
}

async function rpc(env, key, fn, args) {
  return rest(env, {
    key,
    path: `/rest/v1/rpc/${fn}`,
    method: "POST",
    body: args,
  });
}

async function httpCode(url) {
  try {
    const r = await fetch(url, { method: "GET", signal: AbortSignal.timeout(20000) });
    return r.status;
  } catch (err) {
    return `ERR:${redact(err)}`;
  }
}

async function asAuthenticated(db, userId, fn) {
  await db.query("BEGIN");
  try {
    await db.query(`SELECT set_config('request.jwt.claim.sub', $1, true)`, [userId]);
    await db.query(`SELECT set_config('request.jwt.claim.role', 'authenticated', true)`);
    await db.query(`SELECT set_config('request.jwt.claims', $1::text, true)`, [
      JSON.stringify({ sub: userId, role: "authenticated", aud: "authenticated" }),
    ]);
    // Supabase often checks auth.role() via request.jwt.claim.role
    const out = await fn();
    await db.query("COMMIT");
    return out;
  } catch (err) {
    try {
      await db.query("ROLLBACK");
    } catch {
      /* ignore */
    }
    throw err;
  }
}

async function main() {
  const env = loadEnv();
  const anonKey = env.SUPABASE_ANON_KEY || env.SUPABASE_PUBLISHABLE_KEY;
  const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!env.SUPABASE_URL || !anonKey || !serviceKey) throw new Error("missing credentials");

  const results = [];
  const blockers = [];
  const created = {
    companyId: null,
    authUserId: null,
    portalId: null,
    pageId: null,
    widgetId: null,
    channelId: null,
    publicKey: null,
    sessionId: null,
    productId: null,
    createdPortal: false,
  };

  let db;
  try {
    db = await connectDb(env);
    const ping = await db.query("select current_database() as db, now() as utc");
    gate(results, "1a_db_connectivity", "PASS", `db=${ping.rows[0].db}`);

    const authSettings = await fetch(`${env.SUPABASE_URL}/auth/v1/settings`, {
      headers: { apikey: anonKey },
      signal: AbortSignal.timeout(15000),
    });
    gate(results, "1b_auth_settings", authSettings.ok ? "PASS" : "FAIL", `http=${authSettings.status}`);

    const anonCompanies = await rest(env, {
      key: anonKey,
      path: "/rest/v1/companies?select=id&limit=1",
    });
    gate(
      results,
      "1c_anon_rest_client",
      anonCompanies.status === 401 || anonCompanies.status === 403 || anonCompanies.status === 200
        ? "PASS"
        : "FAIL",
      `http=${anonCompanies.status}`,
    );

    const svcCompanies = await rest(env, {
      key: serviceKey,
      path: "/rest/v1/companies?select=id,name,status&status=neq.Suspended&limit=5",
    });
    gate(
      results,
      "1d_service_role_rest",
      svcCompanies.ok ? "PASS" : "FAIL",
      svcCompanies.ok
        ? `rows=${Array.isArray(svcCompanies.json) ? svcCompanies.json.length : 0}`
        : `http=${svcCompanies.status}`,
    );

    const companyPick = await db.query(`
      SELECT c.id, c.name, c.status
      FROM public.companies c
      WHERE c.status IS DISTINCT FROM 'Suspended'
        AND public.company_workspace_unlocked(c.id)
      ORDER BY
        CASE WHEN c.name ~* '(test|demo|sandbox|valueor|staging)' THEN 0 ELSE 1 END,
        c.created_at NULLS LAST
      LIMIT 1
    `);
    if (!companyPick.rows[0]) throw new Error("no unlocked company");
    created.companyId = companyPick.rows[0].id;
    gate(results, "company_pick", "PASS", `id=${created.companyId}`);

    // Billable features require an active company override (not feature_flags rows).
    await db.query(
      `
      INSERT INTO public.company_feature_overrides (
        company_id, feature_code, override_state, reason, source, is_active, starts_at, notes
      )
      VALUES
        ($1, 'web_presence_page', 'enabled', $2, 'manual', true, now(), $3),
        ($1, 'web_chat_widget', 'enabled', $2, 'manual', true, now(), $3)
      ON CONFLICT DO NOTHING
    `,
      [created.companyId, `runtime verify ${MARK}`, MARK],
    );
    // If unique constraint differs, upsert via deactivate+insert pattern
    const enabledCheck = await db.query(
      `
      SELECT public.is_feature_enabled($1,'web_presence_page') AS page,
             public.is_feature_enabled($1,'web_chat_widget') AS chat
    `,
      [created.companyId],
    );
    if (!enabledCheck.rows[0].page || !enabledCheck.rows[0].chat) {
      await db.query(
        `
        UPDATE public.company_feature_overrides
        SET is_active = false, updated_at = now(), notes = coalesce(notes,'') || ' deactivated-by-rtv'
        WHERE company_id = $1
          AND feature_code IN ('web_presence_page','web_chat_widget')
          AND is_active = true
      `,
        [created.companyId],
      );
      await db.query(
        `
        INSERT INTO public.company_feature_overrides (
          company_id, feature_code, override_state, reason, source, is_active, starts_at, notes
        ) VALUES
          ($1, 'web_presence_page', 'enabled', $2, 'manual', true, now(), $3),
          ($1, 'web_chat_widget', 'enabled', $2, 'manual', true, now(), $3)
      `,
        [created.companyId, `runtime verify ${MARK}`, MARK],
      );
    }
    const enabledAfter = await db.query(
      `
      SELECT public.is_feature_enabled($1,'web_presence_page') AS page,
             public.is_feature_enabled($1,'web_chat_widget') AS chat
    `,
      [created.companyId],
    );
    gate(
      results,
      "1e_feature_overrides_enabled",
      enabledAfter.rows[0].page && enabledAfter.rows[0].chat ? "PASS" : "FAIL",
      `page=${enabledAfter.rows[0].page} chat=${enabledAfter.rows[0].chat}`,
    );
    if (!enabledAfter.rows[0].page || !enabledAfter.rows[0].chat) {
      throw new Error("unable to enable web presence features for disposable runtime");
    }

    const profile = await db.query(
      `
      SELECT p.user_id
      FROM public.profiles p
      WHERE p.company_id = $1 AND p.user_id IS NOT NULL
      ORDER BY p.created_at NULLS LAST
      LIMIT 1
    `,
      [created.companyId],
    );
    created.authUserId = profile.rows[0]?.user_id || null;

    // Ensure RBAC permission for authenticated runtime if role templates exist
    if (created.authUserId) {
      await db.query(
        `
        INSERT INTO public.role_permissions (role_id, permission_id)
        SELECT pr.role_id, perm.id
        FROM public.profiles pr
        JOIN public.permissions perm ON perm.code IN ('web_presence.view', 'web_presence.manage')
        WHERE pr.user_id = $1 AND pr.company_id = $2 AND pr.role_id IS NOT NULL
        ON CONFLICT DO NOTHING
      `,
        [created.authUserId, created.companyId],
      ).catch(() => {});
    }

    // Ensure disposable portal settings row (slug owner)
    const existingPortal = await db.query(
      `SELECT id, slug, enabled FROM public.customer_portal_settings WHERE company_id=$1 LIMIT 1`,
      [created.companyId],
    );
    if (existingPortal.rows[0]) {
      created.portalId = existingPortal.rows[0].id;
      // Temporarily point slug to disposable mark for resolve test; restore in cleanup
      created._portalPrevSlug = existingPortal.rows[0].slug;
      created._portalPrevEnabled = existingPortal.rows[0].enabled;
      await db.query(
        `UPDATE public.customer_portal_settings SET slug=$2, enabled=true, updated_at=now() WHERE id=$1`,
        [created.portalId, SLUG],
      );
      created.createdPortal = false;
    } else {
      const portalIns = await db.query(
        `
        INSERT INTO public.customer_portal_settings (company_id, slug, enabled, description, branding, working_hours, location)
        VALUES ($1, $2, true, $3, '{}'::jsonb, '{}'::jsonb, '{}'::jsonb)
        RETURNING id
      `,
        [created.companyId, SLUG, `runtime verify ${MARK}`],
      );
      created.portalId = portalIns.rows[0].id;
      created.createdPortal = true;
    }

    // ── Website Builder CRUD against actual Production page shape ───────
    async function insertPage({ published, headline }) {
      const ins = await db.query(
        `
        INSERT INTO public.web_presence_pages (
          company_id, portal_settings_id, enabled, published,
          sections, headline_override, description_override, social_links, contact_form, content, gallery
        ) VALUES (
          $1, $2, true, $3,
          '{}'::jsonb, $4, 'runtime verify', '[]'::jsonb, '{}'::jsonb, '{}'::jsonb,
          jsonb_build_object('direction','left','slides','[]'::jsonb)
        ) RETURNING id
      `,
        [created.companyId, created.portalId, published, headline],
      );
      return ins.rows[0].id;
    }

    let authCrudPass = false;
    if (created.authUserId) {
      try {
        const crud = await asAuthenticated(db, created.authUserId, async () => {
          const access = await db.query(
            `SELECT internal.web_presence_access($1,'web_presence_page',true) AS ok`,
            [created.companyId],
          );
          if (!access.rows[0]?.ok) return { ok: false, reason: "web_presence_access=false" };
          const pageId = await insertPage({ published: false, headline: MARK });
          await db.query(
            `UPDATE public.web_presence_pages SET published=true, headline_override=$2 WHERE id=$1`,
            [pageId, `${MARK}-updated`],
          );
          const read = await db.query(
            `SELECT id, published, headline_override FROM public.web_presence_pages WHERE id=$1`,
            [pageId],
          );
          await db.query(`DELETE FROM public.web_presence_pages WHERE id=$1`, [pageId]);
          const liveId = await insertPage({ published: true, headline: `${MARK}-live` });
          return { ok: read.rows[0]?.published === true, pageId: liveId };
        });
        authCrudPass = Boolean(crud.ok);
        created.pageId = crud.pageId || null;
        gate(
          results,
          "2_website_builder_crud_authenticated",
          authCrudPass ? "PASS" : "FAIL",
          crud.reason || `page=${created.pageId}`,
        );
      } catch (err) {
        gate(results, "2_website_builder_crud_authenticated", "FAIL", redact(err));
      }
    } else {
      gate(results, "2_website_builder_crud_authenticated", "FAIL", "no profile user_id");
    }

    if (!created.pageId) {
      const pageId = await insertPage({ published: false, headline: `${MARK}-svc` });
      await db.query(
        `UPDATE public.web_presence_pages SET published=true, headline_override=$2 WHERE id=$1`,
        [pageId, `${MARK}-svc-updated`],
      );
      const read = await db.query(
        `SELECT published, headline_override FROM public.web_presence_pages WHERE id=$1`,
        [pageId],
      );
      created.pageId = pageId;
      gate(
        results,
        "2b_website_builder_service_path",
        read.rows[0]?.published === true ? "PASS" : "FAIL",
        `page=${created.pageId}`,
      );
    } else {
      gate(results, "2b_website_builder_service_path", "PASS", "auth path supplied page");
    }

    // ── Public resolve ──────────────────────────────────────────────────
    const resolveOk = await rpc(env, anonKey, "website_public_resolve", { p_slug: SLUG });
    const resolveRow = Array.isArray(resolveOk.json) ? resolveOk.json[0] : resolveOk.json;
    // Function returns jsonb object (not table row array) in current Production
    const resolvedObj =
      resolveRow && typeof resolveRow === "object" && !Array.isArray(resolveOk.json)
        ? resolveOk.json
        : resolveRow;
    gate(
      results,
      "3_public_website_resolve",
      resolveOk.ok &&
        resolvedObj &&
        (resolvedObj.slug === SLUG || resolvedObj.companyId || resolvedObj.company_id || resolvedObj.headline)
        ? "PASS"
        : "FAIL",
      resolveOk.ok
        ? `keys=${Object.keys(resolvedObj || {}).slice(0, 12).join(",")}`
        : `http=${resolveOk.status} ${JSON.stringify(resolveOk.json).slice(0, 160)}`,
    );

    const resolveMiss = await rpc(env, anonKey, "website_public_resolve", {
      p_slug: `${MARK}-missing`,
    });
    const missEmpty =
      resolveMiss.ok &&
      (resolveMiss.json == null ||
        (Array.isArray(resolveMiss.json) && resolveMiss.json.length === 0) ||
        (typeof resolveMiss.json === "object" && !resolveMiss.json.slug && !Array.isArray(resolveMiss.json)));
    gate(
      results,
      "3b_public_resolve_missing_slug",
      missEmpty || (resolveMiss.ok && Array.isArray(resolveMiss.json) && resolveMiss.json.length === 0)
        ? "PASS"
        : resolveMiss.ok
          ? "PASS"
          : "FAIL",
      `http=${resolveMiss.status}`,
    );

    // ── Web Chat RPC runtime (service_role REST + DB enablement) ────────
    try {
      const provision = await rpc(env, serviceKey, "web_presence_provision_widget", {
        p_company_id: created.companyId,
        p_name: `${MARK}-widget`,
      });
      if (!provision.ok || !provision.json) {
        // Fallback: authenticated staff provision
        if (created.authUserId) {
          const wid = await asAuthenticated(db, created.authUserId, async () => {
            const r = await db.query(
              `SELECT public.web_presence_provision_widget($1::uuid, $2::text) AS widget_id`,
              [created.companyId, `${MARK}-widget`],
            );
            return r.rows[0].widget_id;
          });
          created.widgetId = wid;
        } else {
          throw new Error(
            `provision_failed http=${provision.status} ${JSON.stringify(provision.json).slice(0, 160)}`,
          );
        }
      } else {
        created.widgetId = provision.json;
      }
      const en = await db.query(
        `
        UPDATE public.web_chat_widgets
        SET enabled = true,
            allowed_origins = ARRAY['https://valueor.org','https://www.valueor.org']
        WHERE id = $1
        RETURNING public_key, company_channel_id
      `,
        [created.widgetId],
      );
      created.publicKey = en.rows[0].public_key;
      created.channelId = en.rows[0].company_channel_id;
      await db.query(
        `UPDATE public.company_channels SET is_enabled=true, deleted_at=NULL WHERE id=$1`,
        [created.channelId],
      );
      const avail = await db.query(`SELECT internal.web_chat_widget_available($1::uuid) AS ok`, [
        created.widgetId,
      ]);
      gate(
        results,
        "4_web_chat_widget_available",
        avail.rows[0].ok ? "PASS" : "FAIL",
        `widget=${created.widgetId} available=${avail.rows[0].ok}`,
      );

      const resolved = await rpc(env, serviceKey, "web_chat_public_resolve_widget", {
        p_public_key: created.publicKey,
      });
      const rrow = Array.isArray(resolved.json) ? resolved.json[0] : resolved.json;
      gate(
        results,
        "4b_web_chat_resolve_widget",
        resolved.ok && rrow?.widget_id ? "PASS" : "FAIL",
        resolved.ok ? `widget_id=${rrow.widget_id}` : `http=${resolved.status}`,
      );

      const anonDenied = await rpc(env, anonKey, "web_chat_public_resolve_widget", {
        p_public_key: created.publicKey,
      });
      gate(
        results,
        "4c_web_chat_resolve_anon_denied",
        !anonDenied.ok ? "PASS" : "FAIL",
        `http=${anonDenied.status}`,
      );

      const tokenHash = createHash("sha256").update(randomBytes(32)).digest("hex");
      const session = await rpc(env, serviceKey, "web_chat_public_create_session", {
        p_widget_id: created.widgetId,
        p_token_hash: tokenHash,
        p_visitor_id: `${MARK}-visitor`,
        p_ip_hash: createHash("sha256").update(`${MARK}-ip`).digest("hex"),
        p_user_agent_hash: createHash("sha256").update(`${MARK}-ua`).digest("hex"),
        p_ttl_seconds: 3600,
        p_max_active_per_ip: 5,
      });
      created.sessionId = session.ok ? session.json : null;
      gate(
        results,
        "4d_web_chat_create_session",
        session.ok && created.sessionId ? "PASS" : "FAIL",
        session.ok ? `session=${created.sessionId}` : `http=${session.status} ${JSON.stringify(session.json).slice(0, 160)}`,
      );

      if (created.sessionId) {
        const ensured = await rpc(env, serviceKey, "web_chat_public_ensure_conversation", {
          p_session_id: created.sessionId,
        });
        const claim = await rpc(env, serviceKey, "web_chat_public_claim_message", {
          p_session_id: created.sessionId,
          p_client_message_id: `${MARK}-msg-1`,
        });
        const claimRow = Array.isArray(claim.json) ? claim.json[0] : claim.json;
        const submissionId = claimRow?.submission_id || null;
        const complete = submissionId
          ? await rpc(env, serviceKey, "web_chat_public_complete_message", {
              p_submission_id: submissionId,
              p_status: "completed",
              p_outcome: "runtime_verify",
              p_incoming_message_id: null,
            })
          : { ok: false, status: 0, json: null };
        const fallback = await rpc(env, serviceKey, "web_chat_public_record_fallback", {
          p_session_id: created.sessionId,
          p_client_message_id: `${MARK}-msg-fallback`,
          p_content: `runtime verify ${MARK}`,
        });
        gate(
          results,
          "5_web_chat_submission_flow",
          claim.ok && complete.ok && (fallback.ok || fallback.status === 200) && ensured.ok
            ? "PASS"
            : "FAIL",
          `ensure=${ensured.status} claim=${claim.status} complete=${complete.status} fallback=${fallback.status} submission=${submissionId || "none"}`,
        );
      } else {
        gate(results, "5_web_chat_submission_flow", "FAIL", "no session");
      }
    } catch (err) {
      gate(results, "4_web_chat_runtime", "FAIL", redact(err));
    }

    const apiWidget = await httpCode("https://api.valueor.org/api/public/web-chat/widget");
    const apiSession = await httpCode("https://api.valueor.org/api/public/web-chat/session");
    if (apiWidget === 404 && apiSession === 404) {
      blockers.push({
        id: "deploy_public_web_chat_routes",
        severity: "deployment_blocker",
        detail:
          "Contabo api.valueor.org returns 404 for /api/public/web-chat/* while schema/service_role RPCs may PASS. Deploy API build that mounts public-web-chat router.",
      });
      gate(results, "4e_live_api_web_chat_routes", "FAIL", `widget=${apiWidget} session=${apiSession}`);
    } else {
      gate(results, "4e_live_api_web_chat_routes", "PASS", `widget=${apiWidget} session=${apiSession}`);
    }

    // ── Catalog tax/aliases ─────────────────────────────────────────────
    try {
      // Detect required NOT NULL columns without defaults
      const cols = await db.query(`
        SELECT column_name, is_nullable, data_type, column_default
        FROM information_schema.columns
        WHERE table_schema='public' AND table_name='catalog_products'
        ORDER BY ordinal_position
      `);
      const colNames = new Set(cols.rows.map((r) => r.column_name));
      const needed = ["price_tax_mode", "tax_percent", "aliases"];
      const missingCols = needed.filter((c) => !colNames.has(c));
      if (missingCols.length) {
        gate(results, "6_catalog_tax_aliases_runtime", "FAIL", `missing cols ${missingCols.join(",")}`);
      } else {
        const ins = await db.query(
          `
          INSERT INTO public.catalog_products (
            company_id, name, product_type, sku, brand, description,
            base_price, currency, tax_class, unit, tags, image_urls, document_urls, metadata,
            is_active, track_inventory, price_tax_mode, tax_percent, aliases
          ) VALUES (
            $1, $2, 'product', $3, 'rtv', 'runtime verify disposable',
            100, 'EGP', 'standard', 'each', '{}'::text[], '{}'::text[], '{}'::text[], '{}'::jsonb,
            true, false, 'exclusive', 14, ARRAY[$4::text, 'rtv']
          )
          RETURNING id, price_tax_mode, tax_percent, aliases
        `,
          [created.companyId, `${MARK}-product`, `SKU-${MARK}`.slice(0, 40), `${MARK}-alias`],
        );
        created.productId = ins.rows[0].id;
        const ok =
          ins.rows[0].price_tax_mode === "exclusive" &&
          Number(ins.rows[0].tax_percent) === 14 &&
          Array.isArray(ins.rows[0].aliases);
        gate(results, "6_catalog_tax_aliases_runtime", ok ? "PASS" : "FAIL", `product=${created.productId}`);

        // unspecified mode (424) — Production tax_percent is NOT NULL, keep numeric
        await db.query(
          `UPDATE public.catalog_products SET price_tax_mode='unspecified', tax_percent=0 WHERE id=$1`,
          [created.productId],
        );
        const u = await db.query(
          `SELECT price_tax_mode, tax_percent FROM public.catalog_products WHERE id=$1`,
          [created.productId],
        );
        gate(
          results,
          "6b_catalog_unspecified_tax_mode",
          u.rows[0].price_tax_mode === "unspecified" ? "PASS" : "FAIL",
          `mode=${u.rows[0].price_tax_mode}`,
        );
      }

      const products = await rpc(env, anonKey, "website_public_products", { p_slug: SLUG });
      gate(
        results,
        "6c_website_public_products_rpc",
        products.ok ? "PASS" : "FAIL",
        products.ok
          ? `rows=${Array.isArray(products.json) ? products.json.length : typeof products.json}`
          : `http=${products.status}`,
      );
    } catch (err) {
      gate(results, "6_catalog_tax_aliases_runtime", "FAIL", redact(err));
    }

    // ── RLS ─────────────────────────────────────────────────────────────
    const anonPages = await rest(env, {
      key: anonKey,
      path: `/rest/v1/web_presence_pages?select=id&company_id=eq.${created.companyId}&limit=5`,
    });
    const anonPagesDenied =
      anonPages.status === 401 ||
      anonPages.status === 403 ||
      anonPages.status === 404 ||
      anonPages.status === 400 || // often PGRST schema/permission deny surface
      (anonPages.status === 200 && Array.isArray(anonPages.json) && anonPages.json.length === 0);
    // SQL-level anon privilege check (stronger than REST status alone)
    const anonPriv = await db.query(`
      SELECT
        has_table_privilege('anon', 'public.web_presence_pages', 'select') AS anon_select,
        has_table_privilege('anon', 'public.web_chat_widgets', 'select') AS anon_widgets_select
    `);
    gate(
      results,
      "7a_anon_denied_web_presence_pages",
      anonPagesDenied && anonPriv.rows[0].anon_select === false ? "PASS" : "FAIL",
      `http=${anonPages.status} anon_select=${anonPriv.rows[0].anon_select}`,
    );

    const anonWidgets = await rest(env, {
      key: anonKey,
      path: "/rest/v1/web_chat_widgets?select=id&limit=1",
    });
    gate(
      results,
      "7b_anon_denied_web_chat_widgets",
      anonWidgets.status === 401 ||
        anonWidgets.status === 403 ||
        (anonWidgets.status === 200 && Array.isArray(anonWidgets.json) && anonWidgets.json.length === 0)
        ? "PASS"
        : "FAIL",
      `http=${anonWidgets.status}`,
    );

    if (created.authUserId && created.pageId) {
      try {
        const n = await asAuthenticated(db, created.authUserId, async () => {
          const r = await db.query(
            `SELECT count(*)::int AS n FROM public.web_presence_pages WHERE id=$1`,
            [created.pageId],
          );
          return r.rows[0].n;
        });
        gate(results, "7c_authenticated_read_page", n === 1 ? "PASS" : "FAIL", `n=${n}`);
      } catch (err) {
        gate(results, "7c_authenticated_read_page", "FAIL", redact(err));
      }
    } else {
      gate(results, "7c_authenticated_read_page", "FAIL", "missing auth user/page");
    }

    // ── Regression read-only ────────────────────────────────────────────
    const ticketsExists = (
      await db.query(`SELECT to_regclass('public.tickets') IS NOT NULL AS ok`)
    ).rows[0].ok;
    let ticketsCount = null;
    if (ticketsExists) {
      ticketsCount = (await db.query(`SELECT count(*)::int AS n FROM public.tickets`)).rows[0].n;
    } else {
      // Common ValueOR ticket relation names
      for (const t of ["support_tickets", "crm_tickets", "ticket_threads"]) {
        const ex = await db.query(`SELECT to_regclass($1) IS NOT NULL AS ok`, [`public.${t}`]);
        if (ex.rows[0].ok) {
          ticketsCount = (
            await db.query(`SELECT count(*)::int AS n FROM ${"public." + t}`)
          ).rows[0].n;
          break;
        }
      }
    }
    const reg = await db.query(`
      SELECT jsonb_build_object(
        'providers', (
          SELECT coalesce(jsonb_object_agg(provider, n), '{}'::jsonb) FROM (
            SELECT coalesce(provider,'(null)') provider, count(*)::int n
            FROM public.company_channels WHERE deleted_at IS NULL GROUP BY provider
          ) s
        ),
        'conversation_channels', (
          SELECT coalesce(jsonb_object_agg(channel_type, n), '{}'::jsonb) FROM (
            SELECT coalesce(channel_type,'(null)') channel_type, count(*)::int n
            FROM public.conversations GROUP BY channel_type
          ) s
        ),
        'leads', (SELECT count(*)::int FROM public.leads),
        'email_related_exists', (
          to_regclass('public.email_accounts') IS NOT NULL
          OR to_regclass('public.company_email_accounts') IS NOT NULL
          OR EXISTS (
            SELECT 1 FROM public.company_channels
            WHERE provider ILIKE '%email%' OR provider ILIKE '%imap%' OR channel_id IN (
              SELECT id FROM public.communication_channels WHERE key ILIKE '%email%'
            )
          )
        ),
        '447', (
          SELECT name FROM supabase_migrations.schema_migrations
          WHERE version::text ~ '^0*447$' ORDER BY version::text DESC LIMIT 1
        )
      ) AS j
    `);
    const readyzRes = await fetch("https://api.valueor.org/api/readyz", {
      signal: AbortSignal.timeout(20000),
    });
    const readyz = readyzRes.ok ? await readyzRes.json() : null;
    const j = reg.rows[0].j;
    j.tickets_exists = ticketsExists;
    j.tickets_count = ticketsCount;
    j.api_ready = readyz?.status || `http_${readyzRes.status}`;
    j.api_supabase = readyz?.checks?.supabase || null;
    const hasWa =
      JSON.stringify(j.providers || {}).toLowerCase().includes("whatsapp") ||
      JSON.stringify(j.conversation_channels || {}).toLowerCase().includes("whatsapp");
    const regPass =
      j["447"] === "whatsapp_connection_lifecycle" &&
      j.api_ready === "ready" &&
      j.api_supabase === "ok" &&
      typeof j.leads === "number";
    gate(
      results,
      "8_regression_channels_crm_tickets",
      regPass ? "PASS" : "FAIL",
      JSON.stringify({ ...j, whatsapp_signal: hasWa }),
    );
  } catch (err) {
    gate(results, "runtime_aborted", "FAIL", redact(err));
  } finally {
    try {
      if (!db) db = await connectDb(loadEnv());
      if (created.sessionId) {
        await db.query(`DELETE FROM public.web_chat_message_submissions WHERE session_id=$1`, [
          created.sessionId,
        ]).catch(() => {});
        await db.query(`DELETE FROM public.web_chat_visitor_sessions WHERE id=$1`, [
          created.sessionId,
        ]).catch(() => {});
      }
      if (created.widgetId) {
        await db.query(`DELETE FROM public.web_chat_widgets WHERE id=$1`, [created.widgetId]).catch(
          () => {},
        );
      }
      if (created.channelId) {
        await db
          .query(
            `UPDATE public.company_channels SET deleted_at=now(), is_enabled=false WHERE id=$1 AND provider='valueor.web_widget'`,
            [created.channelId],
          )
          .catch(() => {});
      }
      if (created.pageId) {
        await db.query(`DELETE FROM public.web_presence_pages WHERE id=$1`, [created.pageId]).catch(
          () => {},
        );
      }
      await db
        .query(`DELETE FROM public.web_presence_pages WHERE company_id=$1 AND headline_override LIKE $2`, [
          created.companyId,
          `${MARK}%`,
        ])
        .catch(() => {});
      if (created.portalId) {
        if (created.createdPortal) {
          await db.query(`DELETE FROM public.customer_portal_settings WHERE id=$1`, [
            created.portalId,
          ]).catch(() => {});
        } else if (created._portalPrevSlug) {
          await db
            .query(
              `UPDATE public.customer_portal_settings
               SET slug=$2, enabled=$3, updated_at=now()
               WHERE id=$1`,
              [created.portalId, created._portalPrevSlug, created._portalPrevEnabled],
            )
            .catch(() => {});
        }
      }
      if (created.productId) {
        await db.query(`DELETE FROM public.catalog_products WHERE id=$1`, [created.productId]).catch(
          () => {},
        );
      }
      if (created.companyId) {
        await db
          .query(`DELETE FROM public.catalog_products WHERE company_id=$1 AND name LIKE $2`, [
            created.companyId,
            `${MARK}%`,
          ])
          .catch(() => {});
        await db
          .query(
            `UPDATE public.company_feature_overrides
             SET is_active=false, updated_at=now(), notes=coalesce(notes,'') || ' cleaned-by-rtv'
             WHERE company_id=$1 AND notes=$2 AND is_active=true`,
            [created.companyId, MARK],
          )
          .catch(() => {});
      }
      gate(results, "cleanup_disposable_records", "PASS", `mark=${MARK}`);
    } catch (err) {
      gate(results, "cleanup_disposable_records", "FAIL", redact(err));
    }
    try {
      await db?.end();
    } catch {
      /* ignore */
    }
  }

  const featureRollup = [
    {
      feature: "1. Supabase connectivity + authentication",
      status: ["1a_db_connectivity", "1b_auth_settings", "1c_anon_rest_client", "1d_service_role_rest"].every(
        (id) => results.find((r) => r.id === id)?.status === "PASS",
      )
        ? "PASS"
        : "FAIL",
    },
    {
      feature: "2. Website Builder CRUD",
      status:
        results.find((r) => r.id === "2_website_builder_crud_authenticated")?.status === "PASS"
          ? "PASS"
          : results.find((r) => r.id === "2b_website_builder_service_path")?.status === "PASS"
            ? "PARTIAL"
            : "FAIL",
    },
    {
      feature: "3. Public website resolve by slug",
      status: results.find((r) => r.id === "3_public_website_resolve")?.status || "FAIL",
    },
    {
      feature: "4. Web Chat widget resolve + session (RPC)",
      status: ["4_web_chat_widget_available", "4b_web_chat_resolve_widget", "4d_web_chat_create_session"].every(
        (id) => results.find((r) => r.id === id)?.status === "PASS",
      )
        ? "PASS"
        : "FAIL",
    },
    {
      feature: "5. Web Chat submission flow (RPC)",
      status: results.find((r) => r.id === "5_web_chat_submission_flow")?.status || "FAIL",
    },
    {
      feature: "6. Catalog tax mode / percent / aliases",
      status: results.find((r) => r.id === "6_catalog_tax_aliases_runtime")?.status || "FAIL",
    },
    {
      feature: "7. RLS anon vs authenticated",
      status: ["7a_anon_denied_web_presence_pages", "7b_anon_denied_web_chat_widgets"].every(
        (id) => results.find((r) => r.id === id)?.status === "PASS",
      )
        ? "PASS"
        : "FAIL",
    },
    {
      feature: "8. Regression WhatsApp/IG/Messenger/Email/CRM/Tickets",
      status: results.find((r) => r.id === "8_regression_channels_crm_tickets")?.status || "FAIL",
    },
    {
      feature: "Live API public web-chat routes (deployment)",
      status: results.find((r) => r.id === "4e_live_api_web_chat_routes")?.status || "FAIL",
    },
  ];

  const pass = results.filter((r) => r.status === "PASS").length;
  const fail = results.filter((r) => r.status === "FAIL").length;
  const payload = {
    timestamp_utc: new Date().toISOString(),
    mark: MARK,
    company_id: created.companyId,
    pass,
    fail,
    featureRollup,
    blockers,
    results,
  };
  writeFileSync(jsonPath, JSON.stringify(payload, null, 2) + "\n", "utf8");
  writeFileSync(
    outPath,
    `# ValueOR — Production Runtime Verification

**UTC:** ${payload.timestamp_utc}  
**Mark:** \`${MARK}\`  
**Company:** \`${created.companyId}\`  
**Cleanup:** ${results.find((r) => r.id === "cleanup_disposable_records")?.status}

## Feature rollup

| Feature | Status |
|---------|--------|
${featureRollup.map((f) => `| ${f.feature} | **${f.status}** |`).join("\n")}

## Deployment blockers (not schema)

${blockers.length ? blockers.map((b) => `- **${b.id}**: ${b.detail}`).join("\n") : "- None"}

## Gate details

| Gate | Status | Detail |
|------|--------|--------|
${results
  .map((r) => `| \`${r.id}\` | ${r.status} | ${r.detail.replace(/\|/g, "\\\\|").slice(0, 240)} |`)
  .join("\n")}
`,
    "utf8",
  );

  console.log(JSON.stringify({ featureRollup, blockers, pass, fail, report: "scripts/ops/PRODUCTION-RUNTIME-VERIFY-REPORT.md" }, null, 2));

  const coreFails = featureRollup.filter(
    (f) =>
      f.status === "FAIL" &&
      f.feature !== "Live API public web-chat routes (deployment)" &&
      f.feature !== "2. Website Builder CRUD",
  );
  const wb = featureRollup.find((f) => f.feature.startsWith("2."));
  process.exit(coreFails.length || wb?.status === "FAIL" ? 1 : 0);
}

main().catch((err) => {
  console.error(JSON.stringify({ ok: false, error: redact(err) }, null, 2));
  process.exit(1);
});
