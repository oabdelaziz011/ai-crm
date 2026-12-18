import {
  FirstPartyAuthService,
  PostgresAuthStore,
  graceDaysFromEnv,
  policyEnabledFromEnv,
  verifyAccessToken,
  type AccessTokenClaims,
} from "@workspace/contabo-runtime";
import { pool } from "@workspace/db";

function authService(): FirstPartyAuthService | null {
  const secret = process.env.FIRST_PARTY_AUTH_SECRET?.trim() ?? "";
  if (secret.length < 32) return null;
  return new FirstPartyAuthService(
    new PostgresAuthStore({
      query: (sql, values) => pool.query(sql, values),
    }),
    secret,
    {
      apiKey: process.env.RESEND_API_KEY,
      sendEnabled: process.env.VALUEOR_EMAIL_SEND_ENABLED === "true",
      authorizedMailbox: process.env.VALUEOR_AUTH_TEST_MAILBOX,
    },
    process.env.FRONTEND_ORIGIN ?? process.env.VITE_APP_ORIGIN ?? "https://valueor.org",
    undefined,
    {
      enabled: policyEnabledFromEnv(process.env.VALUEOR_EMAIL_VERIFICATION_POLICY),
      activatedAt: null,
      graceDays: graceDaysFromEnv(process.env.VALUEOR_EMAIL_VERIFICATION_GRACE_DAYS),
      enforcementState: policyEnabledFromEnv(process.env.VALUEOR_EMAIL_VERIFICATION_POLICY) ? "grace" : "inactive",
    },
  );
}

export async function resolveActiveFirstPartyClaims(token: string): Promise<AccessTokenClaims | null> {
  const secret = process.env.FIRST_PARTY_AUTH_SECRET?.trim() ?? "";
  if (!secret || !token) return null;
  const claims = verifyAccessToken(secret, token);
  if (!claims) return null;
  const auth = authService();
  if (!auth) return null;
  return auth.resolveActiveAccessToken(token);
}

export function firstPartyAuthService(): FirstPartyAuthService | null {
  return authService();
}
