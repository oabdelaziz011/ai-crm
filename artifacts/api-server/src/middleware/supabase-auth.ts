import type { NextFunction, Request, Response } from "express";
import type { User } from "@supabase/supabase-js";
import { pool } from "@workspace/db";
import { createServiceDataClient } from "../platform/service-data-client.js";
import { firstPartyTokenAccepted } from "../platform/first-party-mode.js";
import { resolveActiveFirstPartyClaims } from "../lib/first-party-session.js";

import { HttpError } from "./error-handler.js";
import {
  enterOutboundValidation,
  isOutboundDispatchPath,
  passOutboundValidation,
  recordOutbound400FromHttpError,
} from "../debug/omni-outbound-dispatch-audit.js";
import { parseCompanyHost } from "@login-app/lib/platform/company-subdomain";
import {
  evaluateTenantHostAccess,
  requestedCompanyMatchesTenant,
  resolveTenantHostHint,
} from "./tenant-host-access.js";

declare global {
  namespace Express {
    interface Request {
      supabaseUser?: User;
      supabaseCompanyId?: string | null;
      supabaseIsSuperAdmin?: boolean;
      supabaseAuthToken?: string;
      supabaseScopedCompanyIds?: Set<string>;
      /** Set only when the request hostname is a company subdomain. */
      supabaseTenantCompanyId?: string | null;
    }
  }
}

function getAuthClient() {
  return createServiceDataClient();
}


async function loadFirstPartyUser(token: string): Promise<{
  user: User;
  companyId: string | null;
  isSuperAdmin: boolean;
} | null> {
  if (!firstPartyTokenAccepted() || !token.startsWith("v1.")) return null;
  const claims = await resolveActiveFirstPartyClaims(token);
  if (!claims) return null;
  const profile = await pool.query(
    `select company_id, coalesce(is_super_admin, false) as is_super_admin
       from public.profiles
      where id = $1 or user_id = $1
      limit 1`,
    [claims.sub],
  );
  const row = profile.rows[0] as { company_id?: string | null; is_super_admin?: boolean } | undefined;
  return {
    user: {
      id: claims.sub,
      email: claims.email,
      app_metadata: {},
      user_metadata: {},
      aud: "authenticated",
      created_at: new Date(claims.iat * 1000).toISOString(),
    } as User,
    companyId: row?.company_id ?? claims.companyId,
    isSuperAdmin: row?.is_super_admin === true,
  };
}

function requestHostHeader(req: Request): string {
  // Nginx forwards the original Host. Do not use req.hostname: trust proxy can
  // replace it with a client-supplied forwarded host header.
  const host = String(req.headers.host ?? "")
    .split(",")[0]
    ?.trim()
    .toLowerCase() ?? "";
  if (host.startsWith("[")) {
    const end = host.indexOf("]");
    return end >= 0 ? host.slice(1, end) : host;
  }
  return host.replace(/:\d+$/, "");
}

function resolveRequestTenantHost(req: Request): ReturnType<typeof resolveTenantHostHint> {
  // Origin is a host hint only. The bearer session and profile membership remain authoritative.
  return resolveTenantHostHint(requestHostHeader(req), req.header("origin"), parseCompanyHost);
}

function readBearerToken(req: Request): string | null {
  const header = req.header("authorization");
  if (!header?.startsWith("Bearer ")) {
    return null;
  }
  const token = header.slice("Bearer ".length).trim();
  return token || null;
}

function isInternalApiAuthorized(req: Request): boolean {
  const configuredKey = process.env.INTERNAL_API_KEY?.trim();
  if (!configuredKey) {
    return false;
  }

  const bearer = readBearerToken(req);
  const headerKey = req.header("x-internal-api-key")?.trim();
  return bearer === configuredKey || headerKey === configuredKey;
}

export async function requireSupabaseAuth(
  req: Request,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  // Preflight must never require a bearer token (CORS handles OPTIONS globally too).
  if (req.method === "OPTIONS") {
    next();
    return;
  }

  try {
    if (isInternalApiAuthorized(req)) {
      next();
      return;
    }

    const token = readBearerToken(req);
    if (!token) {
      throw new HttpError(401, "Authentication required.", "unauthorized");
    }

    // Every router mounted under /api re-applies this middleware; verify once per request.
    if (req.supabaseUser && req.supabaseAuthToken === token) {
      next();
      return;
    }

    const firstParty = await loadFirstPartyUser(token);
    let userId = firstParty?.user.id ?? "";
    if (firstParty) {
      req.supabaseUser = firstParty.user;
      req.supabaseCompanyId = firstParty.companyId;
      req.supabaseIsSuperAdmin = firstParty.isSuperAdmin;
      req.supabaseAuthToken = token;
    } else {
      throw new HttpError(401, "Invalid or expired session.", "unauthorized");
    }

    const client = getAuthClient();

    const host = resolveRequestTenantHost(req);
    if (host.kind === "conflict") {
      throw new HttpError(403, "Company host does not match this request.", "tenant_host_mismatch");
    }
    if (host.kind === "tenant") {
      const { data: companyByHost } = await client
        .from("companies")
        .select("id, status, approval_status, subdomain_status")
        .ilike("subdomain", host.subdomain)
        .maybeSingle();
      const company = companyByHost ?? (
        await client
          .from("companies")
          .select("id, status, approval_status, subdomain_status")
          .ilike("previous_subdomain", host.subdomain)
          .maybeSingle()
      ).data;
      let hasAdminContext = false;
      if (req.supabaseIsSuperAdmin && company?.id) {
        const { data: adminContext } = await client
          .from("platform_admin_contexts")
          .select("id")
          .eq("actor_id", userId)
          .eq("company_id", company.id)
          .is("revoked_at", null)
          .gt("expires_at", new Date().toISOString())
          .maybeSingle();
        hasAdminContext = Boolean(adminContext);
      }
      const decision = evaluateTenantHostAccess({
        hostKind: "tenant",
        company: company ?? null,
        userCompanyId: req.supabaseCompanyId ?? null,
        isSuperAdmin: Boolean(req.supabaseIsSuperAdmin),
        hasAdminContext,
      });
      if (decision === "unavailable") {
        throw new HttpError(403, "Company host is not available.", "tenant_host_unavailable");
      }
      if (decision === "admin_context_required") {
        throw new HttpError(
          403,
          "Platform administration context is required for this company.",
          "admin_context_required",
        );
      }
      if (decision !== "ok" || !company) {
        throw new HttpError(403, "Access denied for this company.", "forbidden");
      }
      req.supabaseTenantCompanyId = company.id;
    }

    next();
  } catch (error) {
    next(error);
  }
}

export function requireCompanyScope(field = "companyId") {
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    try {
      if (req.method === "OPTIONS") {
        next();
        return;
      }
      if (isInternalApiAuthorized(req)) {
        next();
        return;
      }

      const bodyValue = String(
        (req.body as Record<string, unknown> | undefined)?.[field] ?? "",
      ).trim();
      const queryValue = String(
        (req.query as Record<string, unknown> | undefined)?.[field] ?? "",
      ).trim();
      // GET callers pass companyId as a query param; POST/PATCH keep it in the body.
      const requestedCompanyId = bodyValue || queryValue;
      if (isOutboundDispatchPath(req)) {
        enterOutboundValidation({
          validationName: "middleware.requireCompanyScope",
          layer: "middleware.auth",
          file: "supabase-auth.ts",
          function: "requireCompanyScope",
          line: 96,
          requestPayload: { [field]: requestedCompanyId, profileCompanyId: req.supabaseCompanyId ?? null },
        });
      }
      if (!requestedCompanyId) {
        if (isOutboundDispatchPath(req)) {
          recordOutbound400FromHttpError({
            statusCode: 400,
            validationName: "middleware.requireCompanyScope.companyIdRequired",
            layer: "middleware.auth",
            file: "supabase-auth.ts",
            function: "requireCompanyScope",
            line: 97,
            code: "validation_error",
            message: `${field} required`,
            rootCause: `${field} missing from request body/query before route handler`,
          });
        }
        throw new HttpError(400, `${field} required`, "validation_error");
      }
      // Keep body-scoped handlers consistent when the caller used query.
      if (!bodyValue && queryValue) {
        const body =
          req.body && typeof req.body === "object" && !Array.isArray(req.body) && !Buffer.isBuffer(req.body)
            ? (req.body as Record<string, unknown>)
            : {};
        req.body = { ...body, [field]: queryValue };
      }
      if (isOutboundDispatchPath(req)) {
        passOutboundValidation("middleware.requireCompanyScope", { requestedCompanyId });
      }

      if (!requestedCompanyMatchesTenant(req.supabaseTenantCompanyId, requestedCompanyId)) {
        throw new HttpError(403, "Access denied for this company.", "forbidden");
      }

      if (req.supabaseIsSuperAdmin) {
        next();
        return;
      }

      if (!req.supabaseCompanyId || req.supabaseCompanyId !== requestedCompanyId) {
        throw new HttpError(403, "Access denied for this company.", "forbidden");
      }

      if (req.supabaseScopedCompanyIds?.has(requestedCompanyId)) {
        next();
        return;
      }

      // Hard subscription lock: Suspended companies cannot use workspace/business APIs.
      // Billing recovery mounts under /billing/saas without this middleware.
      const client = getAuthClient();
      const { data: companyRow } = await client
        .from("companies")
        .select("status")
        .eq("id", requestedCompanyId)
        .maybeSingle();
      if (companyRow?.status === "Suspended") {
        throw new HttpError(
          403,
          "Company workspace is locked until the subscription is renewed.",
          "COMPANY_SUSPENDED",
        );
      }

      (req.supabaseScopedCompanyIds ??= new Set()).add(requestedCompanyId);
      next();
    } catch (error) {
      next(error);
    }
  };
}
