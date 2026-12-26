import { createEmailToken, createRefreshToken, hashOpaqueToken, issueAccessToken, verifyAccessToken } from "./tokens.js";
import { decryptRefreshReplay, encryptRefreshReplay } from "./refresh-replay-crypto.js";
import { hashPassword, verifyPassword } from "./password.js";
import { sendTransactionalEmail, type MailerConfig, type MailSendResult } from "./resend-mailer.js";
import { renderAuthEmail } from "./auth-email-templates.js";
import {
  evaluateEmailVerificationAccess,
  type EmailVerificationAccess,
  type EmailVerificationPolicy,
} from "./email-verification-policy.js";
import {
  normalizePendingCompanyOnboarding,
  type PendingCompanyOnboardingRecord,
} from "./pending-company-onboarding.js";

export type AuthUserRecord = {
  id: string;
  email: string;
  passwordHash: string | null;
  emailConfirmedAt: string | null;
  bannedUntil: string | null;
  deletedAt: string | null;
  companyId: string | null;
  isSuperAdmin: boolean;
  createdAt?: string | null;
  preferredLanguage?: string | null;
  fullName?: string | null;
  companyName?: string | null;
  verificationExempt?: boolean;
};

export type AuthSessionRecord = {
  id: string;
  userId: string;
  refreshTokenHash: string;
  companyId: string | null;
  expiresAt: string;
  revokedAt: string | null;
  successorSessionId?: string | null;
  replayCiphertext?: string | null;
  replayExpiresAt?: string | null;
};

export const REFRESH_REPLAY_WINDOW_MS = 30_000;

export type AuthEmailTokenRecord = {
  purpose: "verification" | "password_reset" | "invitation";
  tokenHash: string;
  userId: string;
  email: string;
  expiresAt: string;
  consumedAt: string | null;
  companyId?: string | null;
  createdAt?: string | null;
};

export const VERIFICATION_RESEND_COOLDOWN_MS = 60_000;

export type ResendVerificationResult =
  | MailSendResult
  | { status: "accepted" }
  | { status: "cooldown"; retryAfterSeconds: number };

export interface FirstPartyAuthStore {
  findUserByEmail(email: string): Promise<AuthUserRecord | null>;
  findUserById(userId: string): Promise<AuthUserRecord | null>;
  createUser(input: { email: string; passwordHash: string }): Promise<AuthUserRecord>;
  updatePassword(userId: string, passwordHash: string): Promise<void>;
  markEmailConfirmed(userId: string): Promise<void>;
  insertSession(session: AuthSessionRecord): Promise<void>;
  findSessionById(sessionId: string): Promise<AuthSessionRecord | null>;
  findSessionByRefreshHash(hash: string): Promise<AuthSessionRecord | null>;
  revokeSession(sessionId: string): Promise<void>;
  revokeUserSessions(userId: string): Promise<void>;
  claimSessionRotation?(
    sessionId: string,
    replay: { successorSessionId: string; replayCiphertext: string; replayExpiresAt: string },
  ): Promise<boolean>;
  clearSessionReplay?(sessionId: string): Promise<void>;
  insertEmailToken(token: AuthEmailTokenRecord): Promise<void>;
  invalidateOutstandingEmailTokens(userId: string, purpose: AuthEmailTokenRecord["purpose"]): Promise<void>;
  consumeEmailToken(purpose: AuthEmailTokenRecord["purpose"], tokenHash: string): Promise<AuthEmailTokenRecord | null>;
  findOutstandingEmailToken?(purpose: AuthEmailTokenRecord["purpose"], tokenHash: string): Promise<AuthEmailTokenRecord | null>;
  findLatestEmailTokenCreatedAt?(userId: string, purpose: AuthEmailTokenRecord["purpose"]): Promise<string | null>;
  getEmailVerificationPolicy?(): Promise<EmailVerificationPolicy | null>;
  findCompanyName?(companyId: string): Promise<string | null>;
  savePendingCompanyOnboarding?(
    userId: string,
    draft: { payload: Record<string, unknown>; branches: unknown[] | null },
  ): Promise<void>;
  loadPendingCompanyOnboarding?(
    userId: string,
  ): Promise<{ payload: Record<string, unknown>; branches: unknown[] | null } | null>;
  clearPendingCompanyOnboarding?(userId: string): Promise<void>;
}

export type InvitationProfileContext = {
  fullName?: string | null;
  preferredLanguage?: string | null;
};

export type AuthTokens = {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  user: { id: string; email: string; companyId: string | null; isSuperAdmin: boolean };
  verificationRequired: boolean;
  graceEndsAt: string | null;
};

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function accountUsable(user: AuthUserRecord | null, now = Date.now()): user is AuthUserRecord {
  if (!user || user.deletedAt) return false;
  if (user.bannedUntil && Date.parse(user.bannedUntil) > now) return false;
  return true;
}

export class FirstPartyAuthService {
  constructor(
    private readonly store: FirstPartyAuthStore,
    private readonly secret: string,
    private readonly mailer: MailerConfig,
    private readonly appOrigin: string,
    private readonly captureEmailToken?: (purpose: AuthEmailTokenRecord["purpose"], token: string, email: string) => void,
    private readonly policy: EmailVerificationPolicy = {
      enabled: false,
      activatedAt: null,
      graceDays: 30,
      enforcementState: "inactive",
    },
    private readonly now: () => number = () => Date.now(),
    private readonly resendCooldownMs: number = VERIFICATION_RESEND_COOLDOWN_MS,
  ) {}

  async login(email: string, password: string): Promise<AuthTokens> {
    const user = await this.store.findUserByEmail(normalizeEmail(email));
    if (!accountUsable(user, this.now()) || !(await verifyPassword(password, user.passwordHash))) {
      throw new Error("invalid_credentials");
    }
    const access = await this.evaluateAccess(user);
    if (!access.allowed) throw new Error("email_not_confirmed");
    return this.issueSession(user, access);
  }

  async register(
    email: string,
    password: string,
    onboarding?: unknown,
  ): Promise<{ accepted: true; verification: MailSendResult | { status: "accepted" } }> {
    const normalized = normalizeEmail(email);
    if (password.length < 8) throw new Error("password_too_short");
    if (!normalized.includes("@")) throw new Error("invalid_email");
    if (await this.store.findUserByEmail(normalized)) {
      return { accepted: true, verification: { status: "accepted" } };
    }
    const user = await this.store.createUser({ email: normalized, passwordHash: await hashPassword(password) });
    const draft = normalizePendingCompanyOnboarding(onboarding);
    if (draft && this.store.savePendingCompanyOnboarding) {
      try {
        await this.store.savePendingCompanyOnboarding(user.id, draft);
      } catch {
        // Registration still succeeds if the draft table is not migrated yet.
      }
    }
    const verification = await this.issueEmailToken(user, "verification");
    return { accepted: true, verification };
  }

  async pendingCompanyOnboarding(userId: string): Promise<PendingCompanyOnboardingRecord | null> {
    const user = await this.store.findUserById(userId);
    if (!user || user.companyId) {
      if (user?.companyId) await this.clearPendingCompanyOnboarding(userId);
      return null;
    }
    if (!this.store.loadPendingCompanyOnboarding) return null;
    try {
      return await this.store.loadPendingCompanyOnboarding(userId);
    } catch {
      return null;
    }
  }

  async clearPendingCompanyOnboarding(userId: string): Promise<void> {
    if (!this.store.clearPendingCompanyOnboarding) return;
    try {
      await this.store.clearPendingCompanyOnboarding(userId);
    } catch {
      /* table may be absent before migration */
    }
  }

  async resendVerification(email: string): Promise<ResendVerificationResult> {
    const user = await this.store.findUserByEmail(normalizeEmail(email));
    if (!accountUsable(user, this.now()) || user.emailConfirmedAt) {
      return { status: "accepted" };
    }
    const retryAfterSeconds = await this.verificationCooldownRemainingSeconds(user.id);
    if (retryAfterSeconds > 0) {
      return { status: "cooldown", retryAfterSeconds };
    }
    return this.issueEmailToken(user, "verification");
  }

  private async verificationCooldownRemainingSeconds(userId: string): Promise<number> {
    if (!this.store.findLatestEmailTokenCreatedAt || this.resendCooldownMs <= 0) return 0;
    const createdAt = await this.store.findLatestEmailTokenCreatedAt(userId, "verification");
    if (!createdAt) return 0;
    const elapsed = this.now() - Date.parse(createdAt);
    if (!Number.isFinite(elapsed) || elapsed >= this.resendCooldownMs) return 0;
    return Math.max(1, Math.ceil((this.resendCooldownMs - elapsed) / 1000));
  }

  async refresh(refreshToken: string): Promise<AuthTokens> {
    const session = await this.store.findSessionByRefreshHash(hashOpaqueToken(refreshToken));
    if (!session || Date.parse(session.expiresAt) <= this.now()) {
      throw new Error("invalid_refresh_token");
    }
    if (session.revokedAt) {
      return this.replayRefresh(session);
    }
    const user = await this.store.findUserById(session.userId);
    if (!accountUsable(user, this.now())) throw new Error("invalid_refresh_token");
    const access = await this.evaluateAccess(user);
    if (!access.allowed) {
      await this.revokeSessionAndReplay(session.id);
      throw new Error("email_not_confirmed");
    }
    if (!this.store.claimSessionRotation) {
      throw new Error("refresh_replay_unavailable");
    }
    const issued = await this.issueSession(user, access);
    const successorSessionId = verifyAccessToken(this.secret, issued.accessToken)?.sessionId;
    if (!successorSessionId) {
      throw new Error("invalid_refresh_token");
    }
    let ciphertext: string;
    try {
      ciphertext = encryptRefreshReplay(this.secret, session.id, {
        ...issued,
        successorSessionId,
      });
    } catch {
      await this.store.revokeSession(successorSessionId);
      throw new Error("refresh_replay_encrypt_failed");
    }
    const replayExpiresAt = new Date(this.now() + REFRESH_REPLAY_WINDOW_MS).toISOString();
    const claimed = await this.store.claimSessionRotation(session.id, {
      successorSessionId,
      replayCiphertext: ciphertext,
      replayExpiresAt,
    });
    if (!claimed) {
      await this.store.revokeSession(successorSessionId);
      const latest = await this.store.findSessionById(session.id);
      if (!latest) throw new Error("invalid_refresh_token");
      return this.replayRefresh(latest);
    }
    return issued;
  }

  async logout(refreshToken: string): Promise<void> {
    const session = await this.store.findSessionByRefreshHash(hashOpaqueToken(refreshToken));
    if (!session) return;
    await this.revokeSessionAndReplay(session.id);
    if (session.successorSessionId) await this.revokeSessionAndReplay(session.successorSessionId);
  }

  private async replayRefresh(session: AuthSessionRecord): Promise<AuthTokens> {
    if (!session.replayCiphertext || !session.replayExpiresAt || Date.parse(session.replayExpiresAt) <= this.now()) {
      throw new Error("invalid_refresh_token");
    }
    let payload;
    try {
      payload = decryptRefreshReplay(this.secret, session.id, session.replayCiphertext);
    } catch {
      throw new Error("invalid_refresh_token");
    }
    const successor = await this.store.findSessionById(payload.successorSessionId);
    if (!successor || successor.revokedAt || Date.parse(successor.expiresAt) <= this.now()) {
      await this.store.clearSessionReplay?.(session.id);
      throw new Error("invalid_refresh_token");
    }
    if (successor.userId !== session.userId) throw new Error("invalid_refresh_token");
    const user = await this.store.findUserById(session.userId);
    if (!accountUsable(user, this.now())) throw new Error("invalid_refresh_token");
    const access = await this.evaluateAccess(user);
    if (!access.allowed) {
      await this.revokeSessionAndReplay(session.id);
      await this.revokeSessionAndReplay(successor.id);
      throw new Error("email_not_confirmed");
    }
    return {
      accessToken: payload.accessToken,
      refreshToken: payload.refreshToken,
      expiresIn: payload.expiresIn,
      user: payload.user,
      verificationRequired: payload.verificationRequired,
      graceEndsAt: payload.graceEndsAt,
    };
  }

  private async revokeSessionAndReplay(sessionId: string): Promise<void> {
    await this.store.revokeSession(sessionId);
    await this.store.clearSessionReplay?.(sessionId);
  }

  async requestPasswordReset(email: string): Promise<MailSendResult> {
    const user = await this.store.findUserByEmail(normalizeEmail(email));
    if (!accountUsable(user, this.now())) {
      return { status: "dry_run", sender: "auth@mail.valueor.org", to: normalizeEmail(email), kind: "password_reset" };
    }
    return this.issueEmailToken(user, "password_reset");
  }

  async confirmPasswordReset(token: string, password: string): Promise<void> {
    if (password.length < 8) throw new Error("password_too_short");
    const record = await this.store.consumeEmailToken("password_reset", hashOpaqueToken(token));
    if (!record) throw new Error("invalid_reset_token");
    await this.store.updatePassword(record.userId, await hashPassword(password));
    await this.store.revokeUserSessions(record.userId);
    const user = await this.store.findUserById(record.userId);
    if (user) await this.sendAccountNotice(user, "password_changed");
  }

  async confirmInvitation(token: string, password: string): Promise<AuthTokens> {
    if (password.length < 8) throw new Error("password_too_short");
    const tokenHash = hashOpaqueToken(token);
    const pending = this.store.findOutstandingEmailToken
      ? await this.store.findOutstandingEmailToken("invitation", tokenHash)
      : null;
    if (this.store.findOutstandingEmailToken && !pending) throw new Error("invalid_invitation_token");
    if (pending) {
      const invitedPending = await this.store.findUserById(pending.userId);
      if (!accountUsable(invitedPending, this.now()) || invitedPending.email !== normalizeEmail(pending.email)) {
        throw new Error("invalid_invitation_token");
      }
      if (pending.companyId && invitedPending.companyId !== pending.companyId) {
        throw new Error("invalid_invitation_token");
      }
    }
    const record = await this.store.consumeEmailToken("invitation", tokenHash);
    if (!record) throw new Error("invalid_invitation_token");
    const invited = await this.store.findUserById(record.userId);
    if (!accountUsable(invited, this.now()) || invited.email !== normalizeEmail(record.email)) {
      throw new Error("invalid_invitation_token");
    }
    if (record.companyId && invited.companyId !== record.companyId) {
      throw new Error("invalid_invitation_token");
    }
    await this.store.updatePassword(record.userId, await hashPassword(password));
    await this.store.markEmailConfirmed(record.userId);
    await this.store.revokeUserSessions(record.userId);
    const user = await this.store.findUserById(record.userId);
    if (!accountUsable(user, this.now())) throw new Error("invalid_invitation_token");
    await this.sendAccountNotice(user, "invitation_accepted");
    return this.issueSession(user, await this.evaluateAccess(user));
  }

  async changePassword(userId: string, password: string): Promise<void> {
    if (password.length < 8) throw new Error("password_too_short");
    await this.store.updatePassword(userId, await hashPassword(password));
    await this.store.revokeUserSessions(userId);
    const user = await this.store.findUserById(userId);
    if (user) await this.sendAccountNotice(user, "password_changed");
  }

  async confirmEmail(token: string): Promise<void> {
    const record = await this.store.consumeEmailToken("verification", hashOpaqueToken(token));
    if (!record) throw new Error("invalid_verification_token");
    await this.store.markEmailConfirmed(record.userId);
    const user = await this.store.findUserById(record.userId);
    if (user) await this.sendAccountNotice(user, "welcome");
  }

  async invite(
    email: string,
    companyId?: string | null,
    profile?: InvitationProfileContext,
  ): Promise<MailSendResult> {
    const normalized = normalizeEmail(email);
    let user = await this.store.findUserByEmail(normalized);
    if (!user) {
      user = await this.store.createUser({
        email: normalized,
        passwordHash: await hashPassword(createRefreshToken().token),
      });
    }
    if (companyId && user.companyId && user.companyId !== companyId) {
      throw new Error("invitation_company_mismatch");
    }
    const companyName =
      user.companyName ||
      (companyId && this.store.findCompanyName ? await this.store.findCompanyName(companyId) : null);
    return this.issueEmailToken(
      {
        ...user,
        fullName: profile?.fullName?.trim() || user.fullName,
        preferredLanguage: profile?.preferredLanguage?.trim() || user.preferredLanguage,
        companyName,
      },
      "invitation",
      companyId ?? user.companyId,
    );
  }

  async resendInvitation(email: string, companyId: string): Promise<MailSendResult> {
    const user = await this.store.findUserByEmail(normalizeEmail(email));
    if (!accountUsable(user, this.now()) || user.emailConfirmedAt) throw new Error("invitation_unavailable");
    if (user.companyId && user.companyId !== companyId) throw new Error("invitation_company_mismatch");
    return this.issueEmailToken(user, "invitation", companyId);
  }

  verifyAccessToken(token: string) {
    return verifyAccessToken(this.secret, token);
  }

  async resolveActiveAccessToken(token: string) {
    const claims = verifyAccessToken(this.secret, token);
    if (!claims) return null;
    const session = await this.store.findSessionById(claims.sessionId);
    if (!session || session.userId !== claims.sub || session.revokedAt) return null;
    if (Date.parse(session.expiresAt) <= this.now()) return null;
    const user = await this.store.findUserById(claims.sub);
    if (!accountUsable(user, this.now())) return null;
    const access = await this.evaluateAccess(user);
    if (!access.allowed) return null;
    return claims;
  }

  async sessionAccess(userId: string): Promise<(EmailVerificationAccess & { companyId: string | null }) | null> {
    const user = await this.store.findUserById(userId);
    if (!accountUsable(user, this.now())) return null;
    const access = await this.evaluateAccess(user);
    return { ...access, companyId: user.companyId };
  }

  private async currentPolicy(): Promise<EmailVerificationPolicy> {
    const stored = await this.store.getEmailVerificationPolicy?.();
    if (stored?.activatedAt) {
      return {
        ...stored,
        enabled: this.policy.enabled,
        graceDays: this.policy.graceDays || stored.graceDays,
      };
    }
    return this.policy;
  }

  private async evaluateAccess(user: AuthUserRecord): Promise<EmailVerificationAccess> {
    return evaluateEmailVerificationAccess({
      policy: await this.currentPolicy(),
      emailConfirmedAt: user.emailConfirmedAt,
      createdAt: user.createdAt ?? null,
      verificationExempt: user.verificationExempt === true,
      now: this.now(),
    });
  }

  private async issueSession(user: AuthUserRecord, access?: EmailVerificationAccess): Promise<AuthTokens> {
    const evaluated = access ?? await this.evaluateAccess(user);
    const refresh = createRefreshToken();
    const sessionId = createRefreshToken().token;
    const expiresIn = 900;
    await this.store.insertSession({
      id: sessionId,
      userId: user.id,
      refreshTokenHash: refresh.hash,
      companyId: user.companyId,
      expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
      revokedAt: null,
    });
    return {
      accessToken: issueAccessToken(this.secret, {
        sub: user.id,
        email: user.email,
        companyId: user.companyId,
        sessionId,
      }, expiresIn),
      refreshToken: refresh.token,
      expiresIn,
      user: {
        id: user.id,
        email: user.email,
        companyId: user.companyId,
        isSuperAdmin: user.isSuperAdmin,
      },
      verificationRequired: evaluated.verificationRequired,
      graceEndsAt: evaluated.graceEndsAt,
    };
  }

  private loginUrl(): string {
    return `${this.appOrigin.replace(/\/$/, "")}/login`;
  }

  private async sendAccountNotice(user: AuthUserRecord, kind: "welcome" | "password_changed" | "invitation_accepted"): Promise<void> {
    const rendered = renderAuthEmail({
      kind,
      language: user.preferredLanguage,
      recipientName: user.fullName,
      companyName: user.companyName,
      actionUrl: this.loginUrl(),
    });
    await sendTransactionalEmail(
      {
        kind: "auth_notification",
        to: user.email,
        subject: rendered.subject,
        text: rendered.text,
        html: rendered.html,
      },
      this.mailer,
    );
  }

  private async issueEmailToken(
    user: AuthUserRecord,
    purpose: AuthEmailTokenRecord["purpose"],
    companyId?: string | null,
  ): Promise<MailSendResult> {
    const token = createEmailToken();
    this.captureEmailToken?.(purpose, token.token, user.email);
    await this.store.invalidateOutstandingEmailTokens(user.id, purpose);
    await this.store.insertEmailToken({
      purpose,
      tokenHash: token.hash,
      userId: user.id,
      email: user.email,
      expiresAt: new Date(this.now() + 60 * 60 * 1000).toISOString(),
      consumedAt: null,
      companyId: companyId ?? user.companyId ?? null,
      createdAt: new Date(this.now()).toISOString(),
    });
    const link = `${this.appOrigin.replace(/\/$/, "")}/auth/callback?type=${purpose}&token=${encodeURIComponent(token.token)}`;
    const loginUrl = this.loginUrl();
    const rendered = renderAuthEmail({
      kind: purpose,
      language: user.preferredLanguage,
      recipientName: user.fullName,
      companyName: user.companyName,
      actionUrl: link,
      loginUrl: purpose === "verification" ? loginUrl : undefined,
      expiresInHours: 1,
    });
    const result = await sendTransactionalEmail(
      {
        kind: purpose === "invitation" ? "invitation" : purpose,
        to: user.email,
        subject: rendered.subject,
        text: rendered.text,
        html: rendered.html,
      },
      this.mailer,
    );
    if (result.status === "dry_run") {
      return {
        ...result,
        actionUrl: link,
        loginUrl: purpose === "verification" ? loginUrl : undefined,
      };
    }
    return result;
  }
}
