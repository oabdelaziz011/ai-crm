import { Router, type IRouter } from "express";
import { pool } from "@workspace/db";
import { firstPartyAuthService, resolveActiveFirstPartyClaims } from "../lib/first-party-session.js";
import { evaluateLoginHostAccess } from "../lib/login-host-access.js";
import { logger } from "../lib/logger.js";
import { authRateLimiter, authRefreshRateLimiter } from "../middleware/rate-limit.js";
import { confineToPathPrefixes } from "../middleware/confine-router-paths.js";

function logEmailResult(result: {
  status: string;
  kind?: string;
  reason?: string;
  actionUrl?: string;
  loginUrl?: string;
}): void {
  const allowDryRunLinks =
    process.env.VALUEOR_ENV !== "production" && process.env.NODE_ENV !== "production";
  logger.info({
    event: "first_party_email",
    status: result.status,
    kind: result.kind ?? null,
    reason: result.status === "blocked" ? result.reason ?? null : null,
    // Local/dev dry_run: surface confirm + login URLs so register can be tested without Resend.
    actionUrl: allowDryRunLinks && result.status === "dry_run" ? result.actionUrl ?? null : null,
    loginUrl: allowDryRunLinks && result.status === "dry_run" ? result.loginUrl ?? null : null,
  });
}

function emailDeliveryPayload(result: { status: string; reason?: string } | null | undefined) {
  if (!result?.status) {
    return { emailDelivery: "not_attempted" as const, emailDeliveryReason: null as string | null };
  }
  return {
    emailDelivery: result.status,
    emailDeliveryReason: result.status === "blocked" ? result.reason ?? null : null,
  };
}

const router: IRouter = Router();
router.use(confineToPathPrefixes("/first-party"));
router.use((req, res, next) => {
  if (req.method === "GET" && req.path === "/first-party/session") {
    next();
    return;
  }
  if (req.method === "POST" && req.path === "/first-party/refresh") {
    authRefreshRateLimiter(req, res, next);
    return;
  }
  authRateLimiter(req, res, next);
});

function service() {
  return firstPartyAuthService();
}

async function loginHostDenied(
  userId: string,
  origin: string | undefined,
  referer: string | undefined,
): Promise<{ loginHost: string | null } | null> {
  const membership = await pool.query(
    `select coalesce(p.is_super_admin, false) as is_super_admin, c.subdomain
       from public.profiles p
       left join public.companies c on c.id = p.company_id
      where p.id = $1
      limit 1`,
    [userId],
  );
  const row = membership.rows[0] as { is_super_admin?: boolean; subdomain?: string | null } | undefined;
  const hostAccess = evaluateLoginHostAccess({
    origin,
    referer,
    isSuperAdmin: row?.is_super_admin === true,
    companySubdomain: row?.subdomain ?? null,
  });
  if (hostAccess.ok) return null;
  return { loginHost: hostAccess.loginHost };
}

function unavailable(res: { status: (code: number) => { json: (body: unknown) => void } }): void {
  res.status(503).json({ error: "first_party_auth_unavailable" });
}


router.post("/first-party/login", async (req, res): Promise<void> => {
  const auth = service();
  if (!auth) {
    unavailable(res);
    return;
  }
  try {
    const result = await auth.login(String(req.body?.email ?? ""), String(req.body?.password ?? ""));
    const denied = await loginHostDenied(result.user.id, req.header("origin"), req.header("referer"));
    if (denied) {
      await auth.logout(result.refreshToken);
      res.status(403).json({
        error: "wrong_company_host",
        loginHost: denied.loginHost,
      });
      return;
    }
    res.json(result);
  } catch (error) {
    const message = error instanceof Error ? error.message : "invalid_credentials";
    res.status(message === "email_not_confirmed" ? 403 : 401).json({
      error: message === "email_not_confirmed" ? "email_not_confirmed" : "invalid_credentials",
    });
  }
});

router.post("/first-party/refresh", async (req, res): Promise<void> => {
  const auth = service();
  if (!auth) {
    unavailable(res);
    return;
  }
  try {
    res.json(await auth.refresh(String(req.body?.refreshToken ?? "")));
  } catch (error) {
    const message = error instanceof Error ? error.message : "invalid_refresh_token";
    if (message === "refresh_replay_encrypt_failed" || message === "refresh_replay_unavailable") {
      res.status(503).json({ error: "refresh_unavailable" });
      return;
    }
    res.status(message === "email_not_confirmed" ? 403 : 401).json({
      error: message === "email_not_confirmed" ? "email_not_confirmed" : "invalid_refresh_token",
    });
  }
});

router.post("/first-party/logout", async (req, res): Promise<void> => {
  const auth = service();
  if (!auth) {
    unavailable(res);
    return;
  }
  await auth.logout(String(req.body?.refreshToken ?? ""));
  res.json({ success: true });
});

router.post("/first-party/register", async (req, res): Promise<void> => {
  const auth = service();
  if (!auth) {
    unavailable(res);
    return;
  }
  try {
    const result = await auth.register(
      String(req.body?.email ?? ""),
      String(req.body?.password ?? ""),
      req.body?.onboarding,
    );
    const verification =
      result.verification && "status" in result.verification ? result.verification : null;
    if (verification && "kind" in verification) logEmailResult(verification);
    res.status(201).json({ accepted: true, retryAfterSeconds: 60, ...emailDeliveryPayload(verification) });
  } catch (error) {
    const message = error instanceof Error ? error.message : "register_failed";
    res.status(400).json({ error: message === "password_too_short" || message === "invalid_email" ? message : "register_failed" });
  }
});

router.post("/first-party/resend-verification", async (req, res): Promise<void> => {
  const auth = service();
  if (!auth) {
    unavailable(res);
    return;
  }
  const result = await auth.resendVerification(String(req.body?.email ?? ""));
  if (result.status === "cooldown") {
    res.status(429).json({
      accepted: false,
      error: "resend_cooldown",
      retryAfterSeconds: result.retryAfterSeconds,
      emailDelivery: "cooldown",
      emailDeliveryReason: null,
    });
    return;
  }
  if ("kind" in result) logEmailResult(result);
  const delivery = "status" in result ? emailDeliveryPayload(result) : emailDeliveryPayload(null);
  res.json({ accepted: true, retryAfterSeconds: 60, ...delivery });
});

router.post("/first-party/password-reset", async (req, res): Promise<void> => {
  const auth = service();
  if (!auth) {
    unavailable(res);
    return;
  }
  const result = await auth.requestPasswordReset(String(req.body?.email ?? ""));
  logEmailResult(result);
  res.json({ accepted: true });
});

router.post("/first-party/password-reset/confirm", async (req, res): Promise<void> => {
  const auth = service();
  if (!auth) {
    unavailable(res);
    return;
  }
  try {
    await auth.confirmPasswordReset(String(req.body?.token ?? ""), String(req.body?.password ?? ""));
    res.json({ success: true });
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : "reset_failed" });
  }
});

router.post("/first-party/verify-email", async (req, res): Promise<void> => {
  const auth = service();
  if (!auth) {
    unavailable(res);
    return;
  }
  try {
    await auth.confirmEmail(String(req.body?.token ?? ""));
    res.json({ success: true });
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : "verify_failed" });
  }
});

router.post("/first-party/invitation/confirm", async (req, res): Promise<void> => {
  const auth = service();
  if (!auth) {
    unavailable(res);
    return;
  }
  try {
    const result = await auth.confirmInvitation(String(req.body?.token ?? ""), String(req.body?.password ?? ""));
    const denied = await loginHostDenied(result.user.id, req.header("origin"), req.header("referer"));
    if (denied) {
      await auth.logout(result.refreshToken);
      res.status(403).json({
        error: "wrong_company_host",
        loginHost: denied.loginHost,
      });
      return;
    }
    res.json(result);
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : "invitation_failed" });
  }
});

router.post("/first-party/password", async (req, res): Promise<void> => {
  const auth = service();
  if (!auth) {
    unavailable(res);
    return;
  }
  const header = req.header("authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice("Bearer ".length).trim() : "";
  const claims = token ? await resolveActiveFirstPartyClaims(token) : null;
  if (!claims) {
    res.status(401).json({ error: "invalid_session" });
    return;
  }
  try {
    await auth.changePassword(claims.sub, String(req.body?.password ?? ""));
    res.json({ success: true });
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : "password_change_failed" });
  }
});

router.get("/first-party/session", async (req, res): Promise<void> => {
  const auth = service();
  if (!auth) {
    unavailable(res);
    return;
  }
  const header = req.header("authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice("Bearer ".length).trim() : "";
  const claims = token ? await resolveActiveFirstPartyClaims(token) : null;
  if (!claims) {
    res.status(401).json({ error: "invalid_session" });
    return;
  }
  const access = await auth.sessionAccess(claims.sub);
  res.json({
    userId: claims.sub,
    email: claims.email,
    // Prefer the live profile membership. The access token can still say null
    // when login happened before company onboarding finished.
    companyId: access?.companyId ?? claims.companyId,
    verificationRequired: access?.verificationRequired === true,
    graceEndsAt: access?.graceEndsAt ?? null,
  });
});

router.get("/first-party/pending-onboarding", async (req, res): Promise<void> => {
  const auth = service();
  if (!auth) {
    unavailable(res);
    return;
  }
  const header = req.header("authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice("Bearer ".length).trim() : "";
  const claims = token ? await resolveActiveFirstPartyClaims(token) : null;
  if (!claims) {
    res.status(401).json({ error: "invalid_session" });
    return;
  }
  const pending = await auth.pendingCompanyOnboarding(claims.sub);
  res.json({
    payload: pending?.payload ?? null,
    branches: pending?.branches ?? null,
  });
});

router.delete("/first-party/pending-onboarding", async (req, res): Promise<void> => {
  const auth = service();
  if (!auth) {
    unavailable(res);
    return;
  }
  const header = req.header("authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice("Bearer ".length).trim() : "";
  const claims = token ? await resolveActiveFirstPartyClaims(token) : null;
  if (!claims) {
    res.status(401).json({ error: "invalid_session" });
    return;
  }
  await auth.clearPendingCompanyOnboarding(claims.sub);
  res.json({ success: true });
});

export default router;
