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

const router: IRouter = Router();
router.use(confineToPathPrefixes("/data"));

async function contextFromRequest(authorization: string | undefined): Promise<TenantQueryContext | null> {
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
  return {
    userId: claims.sub,
    role: "authenticated",
    companyId: row?.company_id ?? claims.companyId,
    isSuperAdmin: row?.is_super_admin === true,
  };
}

router.post("/data/query", async (req, res): Promise<void> => {
  const context = await contextFromRequest(req.header("authorization"));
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
  const context = await contextFromRequest(req.header("authorization"));
  const result = await executeRpc(contaboPool, name, args, context);
  const status = result.error?.message === "authentication_required" ? 401 : result.error ? 400 : 200;
  res.status(status).json(result);
});

export default router;
