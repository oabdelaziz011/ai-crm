import { Router, type IRouter } from "express";
import { firstPartyAuthService, resolveActiveFirstPartyClaims } from "../lib/first-party-session.js";
import { logger } from "../lib/logger.js";
import { authRateLimiter } from "../middleware/rate-limit.js";
import { confineToPathPrefixes } from "../middleware/confine-router-paths.js";

function logEmailResult(result: { status: string; kind?: string; reason?: string }): void {
  logger.info({
    event: "first_party_email",
    status: result.status,
    kind: result.kind ?? null,
    reason: result.status === "blocked" ? result.reason ?? null : null,
  });
}

const router: IRouter = Router();
router.use(confineToPathPrefixes("/first-party"));
router.use((req, res, next) => {
  if (req.method === "GET" && req.path === "/first-party/session") {
    next();
    return;
  }
  authRateLimiter(req, res, next);
});

function service() {
  return firstPartyAuthService();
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
    const result = await auth.register(String(req.body?.email ?? ""), String(req.body?.password ?? ""));
    if (result.verification && "kind" in result.verification) logEmailResult(result.verification);
    res.status(201).json({ accepted: true });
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
  if ("kind" in result) logEmailResult(result);
  res.json({ accepted: true });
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
    res.json(await auth.confirmInvitation(String(req.body?.token ?? ""), String(req.body?.password ?? "")));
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
    companyId: claims.companyId,
    verificationRequired: access?.verificationRequired === true,
    graceEndsAt: access?.graceEndsAt ?? null,
  });
});

export default router;
