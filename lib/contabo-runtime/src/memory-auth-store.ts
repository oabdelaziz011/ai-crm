import type {
  AuthEmailTokenRecord,
  AuthSessionRecord,
  AuthUserRecord,
  FirstPartyAuthStore,
} from "./auth-service.js";

export class MemoryAuthStore implements FirstPartyAuthStore {
  readonly users = new Map<string, AuthUserRecord>();
  readonly sessions = new Map<string, AuthSessionRecord>();
  readonly emailTokens: AuthEmailTokenRecord[] = [];
  readonly companies = new Map<string, string>();
  readonly pendingOnboarding = new Map<string, { payload: Record<string, unknown>; branches: unknown[] | null }>();

  async savePendingCompanyOnboarding(
    userId: string,
    draft: { payload: Record<string, unknown>; branches: unknown[] | null },
  ): Promise<void> {
    this.pendingOnboarding.set(userId, draft);
  }

  async loadPendingCompanyOnboarding(
    userId: string,
  ): Promise<{ payload: Record<string, unknown>; branches: unknown[] | null } | null> {
    return this.pendingOnboarding.get(userId) ?? null;
  }

  async clearPendingCompanyOnboarding(userId: string): Promise<void> {
    this.pendingOnboarding.delete(userId);
  }

  async findCompanyName(companyId: string): Promise<string | null> {
    const name = this.companies.get(companyId)?.trim();
    return name ? name : null;
  }

  async findUserByEmail(email: string): Promise<AuthUserRecord | null> {
    return [...this.users.values()].find((user) => user.email === email) ?? null;
  }

  async findUserById(userId: string): Promise<AuthUserRecord | null> {
    return this.users.get(userId) ?? null;
  }

  async createUser(input: { email: string; passwordHash: string }): Promise<AuthUserRecord> {
    const user: AuthUserRecord = {
      id: crypto.randomUUID(),
      email: input.email,
      passwordHash: input.passwordHash,
      emailConfirmedAt: null,
      bannedUntil: null,
      deletedAt: null,
      companyId: null,
      isSuperAdmin: false,
      createdAt: new Date().toISOString(),
      preferredLanguage: "en",
      fullName: null,
      companyName: null,
      verificationExempt: false,
    };
    this.users.set(user.id, user);
    return user;
  }

  async updatePassword(userId: string, passwordHash: string): Promise<void> {
    const user = this.users.get(userId);
    if (user) user.passwordHash = passwordHash;
  }

  async markEmailConfirmed(userId: string): Promise<void> {
    const user = this.users.get(userId);
    if (user) user.emailConfirmedAt = new Date().toISOString();
  }

  async insertSession(session: AuthSessionRecord): Promise<void> {
    this.sessions.set(session.id, session);
  }

  async findSessionById(sessionId: string): Promise<AuthSessionRecord | null> {
    return this.sessions.get(sessionId) ?? null;
  }

  async findSessionByRefreshHash(hash: string): Promise<AuthSessionRecord | null> {
    return [...this.sessions.values()].find((session) => session.refreshTokenHash === hash) ?? null;
  }

  async revokeSession(sessionId: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (session && !session.revokedAt) session.revokedAt = new Date().toISOString();
  }

  async revokeUserSessions(userId: string): Promise<void> {
    for (const session of this.sessions.values()) {
      if (session.userId === userId && !session.revokedAt) session.revokedAt = new Date().toISOString();
      if (session.userId === userId) {
        session.replayCiphertext = null;
        session.replayExpiresAt = null;
      }
    }
  }

  async claimSessionRotation(
    sessionId: string,
    replay: { successorSessionId: string; replayCiphertext: string; replayExpiresAt: string },
  ): Promise<boolean> {
    const session = this.sessions.get(sessionId);
    if (!session || session.revokedAt) return false;
    session.revokedAt = new Date().toISOString();
    session.successorSessionId = replay.successorSessionId;
    session.replayCiphertext = replay.replayCiphertext;
    session.replayExpiresAt = replay.replayExpiresAt;
    return true;
  }

  async clearSessionReplay(sessionId: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    session.replayCiphertext = null;
    session.replayExpiresAt = null;
  }

  async insertEmailToken(token: AuthEmailTokenRecord): Promise<void> {
    this.emailTokens.push({
      ...token,
      createdAt: token.createdAt ?? new Date().toISOString(),
    });
  }

  async findLatestEmailTokenCreatedAt(
    userId: string,
    purpose: AuthEmailTokenRecord["purpose"],
  ): Promise<string | null> {
    const matches = this.emailTokens.filter((item) => item.userId === userId && item.purpose === purpose);
    const latest = matches.at(-1);
    return latest?.createdAt ?? null;
  }

  async invalidateOutstandingEmailTokens(userId: string, purpose: AuthEmailTokenRecord["purpose"]): Promise<void> {
    const now = new Date().toISOString();
    for (const token of this.emailTokens) {
      if (token.userId === userId && token.purpose === purpose && !token.consumedAt) {
        token.consumedAt = now;
      }
    }
  }

  async findOutstandingEmailToken(
    purpose: AuthEmailTokenRecord["purpose"],
    tokenHash: string,
  ): Promise<AuthEmailTokenRecord | null> {
    const token = this.emailTokens.find(
      (item) => item.purpose === purpose && item.tokenHash === tokenHash && !item.consumedAt,
    );
    if (!token || Date.parse(token.expiresAt) <= Date.now()) return null;
    return token;
  }

  async consumeEmailToken(
    purpose: AuthEmailTokenRecord["purpose"],
    tokenHash: string,
  ): Promise<AuthEmailTokenRecord | null> {
    const token = this.emailTokens.find(
      (item) => item.purpose === purpose && item.tokenHash === tokenHash && !item.consumedAt,
    );
    if (!token || Date.parse(token.expiresAt) <= Date.now()) return null;
    token.consumedAt = new Date().toISOString();
    return token;
  }
}
