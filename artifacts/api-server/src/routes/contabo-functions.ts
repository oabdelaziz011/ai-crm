import { Router, type IRouter } from "express";
import {
  PostgresAuthStore,
  hashPassword,
} from "@workspace/contabo-runtime";
import { firstPartyAuthService } from "../lib/first-party-session.js";
import { pool } from "@workspace/db";
import { logger } from "../lib/logger.js";
import { confineToPathPrefixes } from "../middleware/confine-router-paths.js";
import { resolveActiveFirstPartyClaims } from "../lib/first-party-session.js";
import { createServiceDataClient, createUserDataClient } from "../platform/service-data-client.js";

const router: IRouter = Router();
router.use(confineToPathPrefixes("/functions"));

function authService() {
  return firstPartyAuthService();
}

function isUuid(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function passwordOk(password: string, confirm: string): string | null {
  if (password !== confirm) return "password_mismatch";
  if (password.length < 8 || password.length > 128) return "password_policy";
  if (!/[a-z]/.test(password) || !/[A-Z]/.test(password) || !/\d/.test(password)) return "password_policy";
  return null;
}

router.post("/functions/:name", async (req, res): Promise<void> => {
  const header = req.header("authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  const claims = token ? await resolveActiveFirstPartyClaims(token) : null;
  if (!claims) {
    res.status(401).json({ error: "unauthorized" });
    return;
  }
  const name = String(req.params.name ?? "");
  const admin = createServiceDataClient();
  const user = createUserDataClient(token);
  const store = new PostgresAuthStore({ query: (sql, values) => pool.query(sql, values) });

  if (name === "provision-user") {
    const email = String(req.body?.email ?? "").trim().toLowerCase();
    const fullName = String(req.body?.fullName ?? "").trim();
    const requestedCompanyId = typeof req.body?.companyId === "string" ? req.body.companyId : null;
    const requestedRoleId = typeof req.body?.roleId === "string" ? req.body.roleId : null;
    const redirectTo = String(req.body?.redirectTo ?? "").trim();
    if (!email || !fullName || !requestedCompanyId || !requestedRoleId || !redirectTo) {
      res.status(400).json({ error: "Missing required fields." });
      return;
    }
    const permission = await user.rpc("user_has_permission", { p_code: "users.edit" });
    const { data: caller } = await admin.from("profiles").select("id, company_id, is_super_admin").eq("id", claims.sub).maybeSingle();
    if (!caller || (permission.data !== true && caller.is_super_admin !== true)) {
      res.status(403).json({ error: "Forbidden" });
      return;
    }
    const effectiveCompanyId = caller.is_super_admin ? requestedCompanyId : String(caller.company_id ?? "");
    if (!caller.is_super_admin && requestedCompanyId !== effectiveCompanyId) {
      res.status(403).json({ error: "Forbidden" });
      return;
    }
    const { data: role } = await admin.from("roles").select("id, company_id, role_type").eq("id", requestedRoleId).maybeSingle();
    if (!role || role.company_id !== effectiveCompanyId || role.role_type === "PLATFORM") {
      res.status(403).json({ error: "Forbidden" });
      return;
    }
    const { data: existing } = await admin
      .from("profiles")
      .select("id, company_id, is_super_admin")
      .eq("email", email)
      .maybeSingle();
    if (existing?.id && (existing.is_super_admin === true || existing.company_id)) {
      res.status(409).json({ error: "User already exists", code: "email_exists" });
      return;
    }
    const auth = authService();
    if (!auth) {
      res.status(503).json({ error: "first_party_auth_unconfigured" });
      return;
    }
    const invited = await auth.invite(email, effectiveCompanyId, {
      fullName,
      preferredLanguage: typeof req.body?.preferredLanguage === "string" ? req.body.preferredLanguage : null,
    });
    logger.info({
      event: "first_party_email",
      status: invited.status,
      kind: "kind" in invited ? invited.kind : "invitation",
      reason: invited.status === "blocked" ? invited.reason : null,
    });
    const created = await store.findUserByEmail(email);
    if (!created) {
      res.status(500).json({ error: "Unable to invite user." });
      return;
    }
    const { error: profileUpdateError } = await admin.from("profiles").update({
      full_name: fullName,
      company_id: effectiveCompanyId,
      is_active: req.body?.isActive !== false,
      is_super_admin: false,
      job_title: req.body?.jobTitle ?? null,
      department_id: req.body?.departmentId ?? null,
      department: typeof req.body?.department === "string" ? req.body.department : null,
      phone: req.body?.phone ?? null,
      avatar_url: req.body?.avatarUrl ?? null,
      preferred_language: req.body?.preferredLanguage ?? null,
      timezone: req.body?.timezone ?? null,
    }).eq("id", created.id);
    if (profileUpdateError) {
      res.status(500).json({ error: "Unable to invite user." });
      return;
    }
    await admin.rpc("replace_user_role", { p_user_id: created.id, p_role_id: requestedRoleId });
    res.json({ ok: true, userId: created.id, invited });
    return;
  }

  if (name === "resend-invitation") {
    const email = String(req.body?.email ?? "").trim().toLowerCase();
    const requestedCompanyId = typeof req.body?.companyId === "string" ? req.body.companyId : null;
    if (!email || !requestedCompanyId) {
      res.status(400).json({ error: "Missing required fields." });
      return;
    }
    const permission = await user.rpc("user_has_permission", { p_code: "users.edit" });
    const { data: caller } = await admin.from("profiles").select("id, company_id, is_super_admin").eq("id", claims.sub).maybeSingle();
    if (!caller || (permission.data !== true && caller.is_super_admin !== true)) {
      res.status(403).json({ error: "Forbidden" });
      return;
    }
    const effectiveCompanyId = caller.is_super_admin ? requestedCompanyId : String(caller.company_id ?? "");
    if (!caller.is_super_admin && requestedCompanyId !== effectiveCompanyId) {
      res.status(403).json({ error: "Forbidden" });
      return;
    }
    const auth = authService();
    if (!auth) {
      res.status(503).json({ error: "first_party_auth_unconfigured" });
      return;
    }
    try {
      const invited = await auth.resendInvitation(email, effectiveCompanyId);
      logger.info({
        event: "first_party_email",
        status: invited.status,
        kind: "kind" in invited ? invited.kind : "invitation",
        reason: invited.status === "blocked" ? invited.reason : null,
      });
      res.json({ ok: true, invited });
    } catch {
      res.status(400).json({ error: "invitation_unavailable" });
    }
    return;
  }

  if (name === "reset-employee-password") {
    const targetUserId = req.body?.targetUserId;
    const companyId = typeof req.body?.companyId === "string" ? req.body.companyId : null;
    const newPassword = String(req.body?.newPassword ?? "");
    const confirmPassword = String(req.body?.confirmPassword ?? "");
    const policy = passwordOk(newPassword, confirmPassword);
    if (!isUuid(targetUserId) || policy) {
      res.status(400).json({ error: policy ?? "invalid_target" });
      return;
    }
    const { data: caller } = await admin.from("profiles").select("id, company_id, is_super_admin").eq("id", claims.sub).maybeSingle();
    const manage = await user.rpc("user_has_permission", { p_code: "employees.manage" });
    const usersEdit = await user.rpc("user_has_permission", { p_code: "users.edit" });
    const { data: target } = await admin.from("profiles").select("id, email, company_id, is_super_admin").eq("id", targetUserId).maybeSingle();
    if (!caller || !target?.email) {
      res.status(403).json({ error: "request_denied" });
      return;
    }
    if (caller.is_super_admin !== true && manage.data !== true && usersEdit.data !== true) {
      res.status(403).json({ error: "missing_permission" });
      return;
    }
    if (caller.is_super_admin !== true && target.company_id !== caller.company_id) {
      res.status(403).json({ error: "company_mismatch" });
      return;
    }
    if (companyId && target.company_id !== companyId) {
      res.status(403).json({ error: "company_mismatch" });
      return;
    }
    await store.updatePassword(target.id, await hashPassword(newPassword));
    await store.revokeUserSessions(target.id);
    res.json({ ok: true, companyId: target.company_id, targetUserId: target.id, targetEmail: target.email });
    return;
  }

  if (name === "reset-company-admin-password") {
    const companyId = req.body?.companyId;
    const newPassword = String(req.body?.newPassword ?? "");
    const confirmPassword = String(req.body?.confirmPassword ?? "");
    const policy = passwordOk(newPassword, confirmPassword);
    if (!isUuid(companyId) || policy) {
      res.status(400).json({ error: policy ?? "invalid_company" });
      return;
    }
    const { data: caller } = await admin.from("profiles").select("is_super_admin").eq("id", claims.sub).maybeSingle();
    if (caller?.is_super_admin !== true) {
      res.status(403).json({ error: "request_denied" });
      return;
    }
    const { data: roles } = await admin.from("roles").select("id").eq("company_id", companyId).eq("template_key", "admin");
    const roleIds = (roles ?? []).map((row: { id: string }) => row.id);
    const { data: assignments } = roleIds.length
      ? await admin.from("user_roles").select("user_id").in("role_id", roleIds)
      : { data: [] };
    const userIds = [...new Set((assignments ?? []).map((row: { user_id: string }) => row.user_id))];
    const { data: profiles } = userIds.length
      ? await admin.from("profiles").select("id, email, created_at").in("id", userIds).eq("company_id", companyId).eq("is_active", true).order("created_at", { ascending: true })
      : { data: [] };
    const adminUser = (profiles ?? [])[0] as { id: string; email: string | null } | undefined;
    if (!adminUser?.id || !adminUser.email) {
      res.status(404).json({ error: "request_denied" });
      return;
    }
    if (req.body?.adminUserId && req.body.adminUserId !== adminUser.id) {
      res.status(409).json({ error: "request_denied" });
      return;
    }
    await store.updatePassword(adminUser.id, await hashPassword(newPassword));
    await store.revokeUserSessions(adminUser.id);
    res.json({ ok: true, companyId, adminUserId: adminUser.id, adminEmail: adminUser.email });
    return;
  }

  res.status(404).json({ error: "unknown_function" });
});

export default router;
