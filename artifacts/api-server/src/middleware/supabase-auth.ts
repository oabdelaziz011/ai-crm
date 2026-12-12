import type { NextFunction, Request, Response } from "express";
import { createClient, type User } from "@supabase/supabase-js";
import { loadPlatformEnv } from "../config/env.js";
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

const env = loadPlatformEnv();

function getAuthClient() {
  const url = env.supabaseUrl;
  const key = env.supabaseServiceRoleKey;
  if (!url || !key) {
    throw new HttpError(503, "Authentication service unavailable.", "auth_unavailable");
  }
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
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

    const client = getAuthClient();
    const { data, error } = await client.auth.getUser(token);
    if (error || !data.user) {
      throw new HttpError(401, "Invalid or expired session.", "unauthorized");
    }

    const { data: profile } = await client
      .from("profiles")
      .select("company_id, is_super_admin")
      .or(`id.eq.${data.user.id},user_id.eq.${data.user.id}`)
      .maybeSingle();

    req.supabaseUser = data.user;
    req.supabaseCompanyId = profile?.company_id ?? null;
    req.supabaseIsSuperAdmin = Boolean(profile?.is_super_admin);
    req.supabaseAuthToken = token;

    const host = resolveRequestTenantHost(req);
    if (host.kind === "conflict") {
      throw new HttpError(403, "Company host does not match this request.", "tenant_host_mismatch");
    }
    if (host.kind === "tenant") {
      const { data: company } = await client
        .from("companies")
        .select("id, status, approval_status, subdomain_status")
        .eq("subdomain", host.subdomain)
        .maybeSingle();
      let hasAdminContext = false;
      if (req.supabaseIsSuperAdmin && company?.id) {
        const { data: adminContext } = await client
          .from("platform_admin_contexts")
          .select("id")
          .eq("actor_id", data.user.id)
          .eq("company_id", company.id)
          .is("revoked_at", null)
          .gt("expires_at", new Date().toISOString())
          .maybeSingle();
        hasAdminContext = Boolean(adminContext);
      }
      const decision = evaluateTenantHostAccess({
        hostKind: "tenant",
        company: company ?? null,
        userCompanyId: profile?.company_id ?? null,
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
