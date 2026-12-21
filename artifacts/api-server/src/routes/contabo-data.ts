import { Router, type IRouter } from "express";
import {
  executeDataQuery,
  executeRpc,
  type DataQueryRequest,
  type TenantQueryContext,
} from "@workspace/contabo-runtime";
import { pool } from "@workspace/db";
import { contaboPool } from "../platform/contabo-pool.js";
import { confineToPathPrefixes } from "../middleware/confine-router-paths.js";
import { resolveActiveFirstPartyClaims } from "../lib/first-party-session.js";
import { parseCompanyHost } from "@login-app/lib/platform/company-subdomain";
import { resolveTenantHostHint } from "../middleware/tenant-host-access.js";

const router: IRouter = Router();
router.use(confineToPathPrefixes("/data"));

async function contextFromRequest(
  authorization: string | undefined,
  origin: string | undefined,
  hostHeader: string | undefined,
): Promise<TenantQueryContext | null> {
  const token = authorization?.startsWith("Bearer ") ? authorization.slice(7).trim() : "";
  if (!token) return null;
  const claims = await resolveActiveFirstPartyClaims(token);
  if (!claims) return null;
  const profile = await pool.query(
    `select company_id, coalesce(is_super_admin, false) as is_super_admin
       from public.profiles
      where id = $1
      limit 1`,
    [claims.sub],
  );
  const row = profile.rows[0] as { company_id?: string | null; is_super_admin?: boolean } | undefined;
  const isSuperAdmin = row?.is_super_admin === true;
  let companyId = row?.company_id ?? claims.companyId;
  let companyWorkspace = false;
  const host = resolveTenantHostHint(hostHeader, origin, parseCompanyHost);
  if (isSuperAdmin && host.kind === "tenant") {
    const opened = await pool.query(
      `select c.id
         from public.companies c
         join public.platform_admin_contexts ctx on ctx.company_id = c.id
        where (
            lower(c.subdomain) = $1
            or lower(coalesce(c.previous_subdomain, '')) = $1
          )
          and ctx.actor_id = $2
          and ctx.revoked_at is null
          and ctx.expires_at > now()
        limit 1`,
      [host.subdomain, claims.sub],
    );
    const openedId = (opened.rows[0] as { id?: string } | undefined)?.id;
    if (!openedId) return null;
    companyId = openedId;
    companyWorkspace = true;
  }
  return {
    userId: claims.sub,
    role: "authenticated",
    companyId,
    isSuperAdmin,
    companyWorkspace,
  };
}

router.post("/data/query", async (req, res): Promise<void> => {
  const context = await contextFromRequest(req.header("authorization"), req.header("origin"), req.header("host"));
  if (!context) {
    res.status(401).json({ data: null, error: { message: "authentication_required" } });
    return;
  }
  const result = await executeDataQuery(contaboPool, req.body as DataQueryRequest, context);
  res.status(result.error ? 400 : 200).json(result);
});

router.post("/data/rpc", async (req, res): Promise<void> => {
  const name = String(req.body?.name ?? "");

  const args = (req.body?.args ?? {}) as Record<string, unknown>;
  const context = await contextFromRequest(req.header("authorization"), req.header("origin"), req.header("host"));
  const result = await executeRpc(contaboPool, name, args, context);
  const status = result.error?.message === "authentication_required" ? 401 : result.error ? 400 : 200;
  res.status(status).json(result);
});

export default router;
