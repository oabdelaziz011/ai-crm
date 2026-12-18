import type { SupabaseClient } from "@supabase/supabase-js";
import { createPostgresDataClient, serviceTenantContext, verifyAccessToken } from "@workspace/contabo-runtime";
import { contaboPool } from "./contabo-pool.js";

export function createServiceDataClient(): SupabaseClient {
  return createPostgresDataClient(contaboPool, serviceTenantContext()) as unknown as SupabaseClient;
}

export function createUserDataClient(token: string): SupabaseClient {
  const secret = process.env.FIRST_PARTY_AUTH_SECRET?.trim() ?? "";
  const claims = secret ? verifyAccessToken(secret, token) : null;
  if (!claims) {
    throw new Error("authentication_required");
  }
  return createPostgresDataClient(contaboPool, {
    userId: claims.sub,
    role: "authenticated",
    companyId: claims.companyId,
    isSuperAdmin: false,
  }) as unknown as SupabaseClient;
}
