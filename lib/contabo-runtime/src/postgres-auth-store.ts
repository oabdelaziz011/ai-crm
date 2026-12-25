import type {
  AuthEmailTokenRecord,
  AuthSessionRecord,
  AuthUserRecord,
  FirstPartyAuthStore,
} from "./auth-service.js";
import type { EmailVerificationPolicy } from "./email-verification-policy.js";

export type SqlClient = {
  query(
    sql: string,
    values?: unknown[],
  ): Promise<{ rows: Array<Record<string, unknown>> }>;
};

function mapUser(row: Record<string, unknown>): AuthUserRecord {
  return {
    id: String(row.id),
    email: String(row.email ?? "").toLowerCase(),
    passwordHash: row.encrypted_password ? String(row.encrypted_password) : null,
    emailConfirmedAt: row.email_confirmed_at ? String(row.email_confirmed_at) : null,
    bannedUntil: row.banned_until ? String(row.banned_until) : null,
    deletedAt: row.deleted_at ? String(row.deleted_at) : null,
    companyId: row.company_id ? String(row.company_id) : null,
    isSuperAdmin: row.is_super_admin === true,
    createdAt: row.created_at ? String(row.created_at) : null,
    preferredLanguage: row.preferred_language ? String(row.preferred_language) : null,
    fullName: row.full_name ? String(row.full_name) : null,
    companyName: row.company_name ? String(row.company_name) : null,
    verificationExempt: row.verification_exempt === true,
  };
}

/** Reads existing GoTrue users and profiles. Does not rewrite passwords. */
export class PostgresAuthStore implements FirstPartyAuthStore {
  constructor(private readonly client: SqlClient) {}

  async findCompanyName(companyId: string): Promise<string | null> {
    const result = await this.client.query(
      `select name from public.companies where id = $1 limit 1`,
      [companyId],
    );
    const name = result.rows[0]?.name;
    return typeof name === "string" && name.trim() ? name.trim() : null;
  }

  async findUserByEmail(email: string): Promise<AuthUserRecord | null> {
    const result = await this.client.query(
      `select u.id, u.email, u.encrypted_password, u.email_confirmed_at, u.banned_until, u.deleted_at, u.created_at,
              p.company_id, coalesce(p.is_super_admin, false) as is_super_admin,
              p.preferred_language, p.full_name, c.name as company_name,
              exists(select 1 from app_runtime.email_verification_exemptions e where e.user_id = u.id) as verification_exempt
         from auth.users u
         left join public.profiles p on p.id = u.id
         left join public.companies c on c.id = p.company_id
        where lower(u.email) = lower($1)
        limit 1`,
      [email],
    );
    return result.rows[0] ? mapUser(result.rows[0]) : null;
  }

  async findUserById(userId: string): Promise<AuthUserRecord | null> {
    const result = await this.client.query(
      `select u.id, u.email, u.encrypted_password, u.email_confirmed_at, u.banned_until, u.deleted_at, u.created_at,
              p.company_id, coalesce(p.is_super_admin, false) as is_super_admin,
              p.preferred_language, p.full_name, c.name as company_name,
              exists(select 1 from app_runtime.email_verification_exemptions e where e.user_id = u.id) as verification_exempt
         from auth.users u
         left join public.profiles p on p.id = u.id
         left join public.companies c on c.id = p.company_id
        where u.id = $1
        limit 1`,
      [userId],
    );
    return result.rows[0] ? mapUser(result.rows[0]) : null;
  }

  async createUser(input: { email: string; passwordHash: string }): Promise<AuthUserRecord> {
    const result = await this.client.query(
      `insert into auth.users (id, email, encrypted_password, aud, role, created_at, updated_at)
       values (gen_random_uuid(), $1, $2, 'authenticated', 'authenticated', now(), now())
       returning id, email, encrypted_password, email_confirmed_at, banned_until, deleted_at, created_at`,
      [input.email, input.passwordHash],
    );
    const created = result.rows[0];
    if (!created) throw new Error("user_create_failed");
    return mapUser({ ...created, company_id: null, is_super_admin: false });
  }

  async updatePassword(userId: string, passwordHash: string): Promise<void> {
    await this.client.query(
      `update auth.users set encrypted_password = $2, updated_at = now() where id = $1`,
      [userId, passwordHash],
    );
  }

  async markEmailConfirmed(userId: string): Promise<void> {
    await this.client.query(
      `update auth.users set email_confirmed_at = coalesce(email_confirmed_at, now()), updated_at = now() where id = $1`,
      [userId],
    );
  }

  async insertSession(session: AuthSessionRecord): Promise<void> {
    await this.client.query(
      `insert into app_runtime.auth_sessions
         (id, user_id, refresh_token_hash, company_id, expires_at, revoked_at)
       values ($1, $2, $3, $4, $5, $6)`,
      [session.id, session.userId, session.refreshTokenHash, session.companyId, session.expiresAt, session.revokedAt],
    );
  }

  async findSessionById(sessionId: string): Promise<AuthSessionRecord | null> {
    const result = await this.client.query(
      `select id, user_id, refresh_token_hash, company_id, expires_at, revoked_at,
              successor_session_id, replay_ciphertext, replay_expires_at
         from app_runtime.auth_sessions
        where id = $1
        limit 1`,
      [sessionId],
    );
    const row = result.rows[0];
    if (!row) return null;
    return {
      id: String(row.id),
      userId: String(row.user_id),
      refreshTokenHash: String(row.refresh_token_hash),
      companyId: row.company_id ? String(row.company_id) : null,
      expiresAt: String(row.expires_at),
      revokedAt: row.revoked_at ? String(row.revoked_at) : null,
      successorSessionId: row.successor_session_id ? String(row.successor_session_id) : null,
      replayCiphertext: row.replay_ciphertext ? String(row.replay_ciphertext) : null,
      replayExpiresAt: row.replay_expires_at ? String(row.replay_expires_at) : null,
    };
  }

  async findSessionByRefreshHash(hash: string): Promise<AuthSessionRecord | null> {
    const result = await this.client.query(
      `select id, user_id, refresh_token_hash, company_id, expires_at, revoked_at,
              successor_session_id, replay_ciphertext, replay_expires_at
         from app_runtime.auth_sessions
        where refresh_token_hash = $1
        limit 1`,
      [hash],
    );
    const row = result.rows[0];
    if (!row) return null;
    return {
      id: String(row.id),
      userId: String(row.user_id),
      refreshTokenHash: String(row.refresh_token_hash),
      companyId: row.company_id ? String(row.company_id) : null,
      expiresAt: String(row.expires_at),
      revokedAt: row.revoked_at ? String(row.revoked_at) : null,
      successorSessionId: row.successor_session_id ? String(row.successor_session_id) : null,
      replayCiphertext: row.replay_ciphertext ? String(row.replay_ciphertext) : null,
      replayExpiresAt: row.replay_expires_at ? String(row.replay_expires_at) : null,
    };
  }

  async revokeSession(sessionId: string): Promise<void> {
    await this.client.query(
      `update app_runtime.auth_sessions set revoked_at = now() where id = $1 and revoked_at is null`,
      [sessionId],
    );
  }

  async revokeUserSessions(userId: string): Promise<void> {
    await this.client.query(
      `update app_runtime.auth_sessions
          set revoked_at = coalesce(revoked_at, now()),
              replay_ciphertext = null,
              replay_expires_at = null
        where user_id = $1`,
      [userId],
    );
  }

  async claimSessionRotation(
    sessionId: string,
    replay: { successorSessionId: string; replayCiphertext: string; replayExpiresAt: string },
  ): Promise<boolean> {
    const result = await this.client.query(
      `update app_runtime.auth_sessions
          set revoked_at = now(),
              successor_session_id = $2,
              replay_ciphertext = $3,
              replay_expires_at = $4
        where id = $1
          and revoked_at is null
        returning id`,
      [sessionId, replay.successorSessionId, replay.replayCiphertext, replay.replayExpiresAt],
    );
    return result.rows.length > 0;
  }

  async clearSessionReplay(sessionId: string): Promise<void> {
    await this.client.query(
      `update app_runtime.auth_sessions
          set replay_ciphertext = null,
              replay_expires_at = null
        where id = $1`,
      [sessionId],
    );
  }

  async invalidateOutstandingEmailTokens(userId: string, purpose: AuthEmailTokenRecord["purpose"]): Promise<void> {
    await this.client.query(
      `update app_runtime.auth_email_tokens
          set consumed_at = now()
        where user_id = $1
          and purpose = $2
          and consumed_at is null`,
      [userId, purpose],
    );
  }

  async insertEmailToken(token: AuthEmailTokenRecord): Promise<void> {
    await this.client.query(
      `insert into app_runtime.auth_email_tokens
         (purpose, token_hash, user_id, email, expires_at, consumed_at, company_id)
       values ($1, $2, $3, $4, $5, $6, $7)`,
      [token.purpose, token.tokenHash, token.userId, token.email, token.expiresAt, token.consumedAt, token.companyId ?? null],
    );
  }

  async findLatestEmailTokenCreatedAt(
    userId: string,
    purpose: AuthEmailTokenRecord["purpose"],
  ): Promise<string | null> {
    const result = await this.client.query(
      `select created_at
         from app_runtime.auth_email_tokens
        where user_id = $1
          and purpose = $2
        order by created_at desc
        limit 1`,
      [userId, purpose],
    );
    const createdAt = result.rows[0]?.created_at;
    return createdAt ? String(createdAt) : null;
  }

  async findOutstandingEmailToken(
    purpose: AuthEmailTokenRecord["purpose"],
    tokenHash: string,
  ): Promise<AuthEmailTokenRecord | null> {
    const result = await this.client.query(
      `select purpose, token_hash, user_id, email, expires_at, consumed_at, company_id
         from app_runtime.auth_email_tokens
        where purpose = $1
          and token_hash = $2
          and consumed_at is null
          and expires_at > now()
        limit 1`,
      [purpose, tokenHash],
    );
    const row = result.rows[0];
    if (!row) return null;
    return {
      purpose: row.purpose as AuthEmailTokenRecord["purpose"],
      tokenHash: String(row.token_hash),
      userId: String(row.user_id),
      email: String(row.email),
      expiresAt: String(row.expires_at),
      consumedAt: row.consumed_at ? String(row.consumed_at) : null,
      companyId: row.company_id ? String(row.company_id) : null,
    };
  }

  async consumeEmailToken(
    purpose: AuthEmailTokenRecord["purpose"],
    tokenHash: string,
  ): Promise<AuthEmailTokenRecord | null> {
    const result = await this.client.query(
      `update app_runtime.auth_email_tokens
          set consumed_at = now()
        where purpose = $1
          and token_hash = $2
          and consumed_at is null
          and expires_at > now()
        returning purpose, token_hash, user_id, email, expires_at, consumed_at, company_id`,
      [purpose, tokenHash],
    );
    const row = result.rows[0];
    if (!row) return null;
    return {
      purpose: row.purpose as AuthEmailTokenRecord["purpose"],
      tokenHash: String(row.token_hash),
      userId: String(row.user_id),
      email: String(row.email),
      expiresAt: String(row.expires_at),
      consumedAt: row.consumed_at ? String(row.consumed_at) : null,
      companyId: row.company_id ? String(row.company_id) : null,
    };
  }

  async savePendingCompanyOnboarding(
    userId: string,
    draft: { payload: Record<string, unknown>; branches: unknown[] | null },
  ): Promise<void> {
    await this.client.query(
      `insert into app_runtime.pending_company_onboardings (user_id, payload, branches, updated_at)
       values ($1, $2::jsonb, $3::jsonb, now())
       on conflict (user_id) do update
         set payload = excluded.payload,
             branches = excluded.branches,
             updated_at = now()`,
      [userId, JSON.stringify(draft.payload), draft.branches ? JSON.stringify(draft.branches) : null],
    );
  }

  async loadPendingCompanyOnboarding(
    userId: string,
  ): Promise<{ payload: Record<string, unknown>; branches: unknown[] | null } | null> {
    const result = await this.client.query(
      `select payload, branches
         from app_runtime.pending_company_onboardings
        where user_id = $1
        limit 1`,
      [userId],
    );
    const row = result.rows[0];
    if (!row || !row.payload || typeof row.payload !== "object") return null;
    return {
      payload: row.payload as Record<string, unknown>,
      branches: Array.isArray(row.branches) ? row.branches : null,
    };
  }

  async clearPendingCompanyOnboarding(userId: string): Promise<void> {
    await this.client.query(
      `delete from app_runtime.pending_company_onboardings where user_id = $1`,
      [userId],
    );
  }

  async getEmailVerificationPolicy(): Promise<EmailVerificationPolicy | null> {
    try {
      const result = await this.client.query(
        `select activated_at, grace_days, enforcement_state
           from app_runtime.email_verification_policy
          where id = 'staging'
          limit 1`,
      );
      const row = result.rows[0];
      if (!row) return null;
      return {
        enabled: true,
        activatedAt: row.activated_at ? String(row.activated_at) : null,
        graceDays: Number(row.grace_days ?? 30),
        enforcementState: row.enforcement_state === "enforced" ? "enforced" : "grace",
      };
    } catch {
      return null;
    }
  }
}
