import { readFirstPartyAccessClaims } from "./first-party-access-claims";

export type FirstPartySessionUser = {
  id: string;
  email: string;
  companyId?: string | null;
  isSuperAdmin?: boolean;
  app_metadata: Record<string, unknown>;
  user_metadata: Record<string, unknown>;
  aud: string;
  created_at: string;
};

/** Fill a handed-off session from the access token. Cross-host login has no local user yet. */
export function hydrateFirstPartySessionUser(
  token: string,
  current?: Partial<FirstPartySessionUser> | null,
): FirstPartySessionUser {
  const claims = readFirstPartyAccessClaims(token);
  const id = current?.id?.trim() || claims.sub || "";
  const email = current?.email?.trim() || claims.email || "";
  const companyId =
    (typeof current?.companyId === "string" && current.companyId.trim()
      ? current.companyId.trim()
      : null) || claims.companyId;
  return {
    id,
    email,
    companyId,
    isSuperAdmin: current?.isSuperAdmin === true || claims.isSuperAdmin,
    app_metadata: current?.app_metadata ?? {},
    user_metadata: current?.user_metadata ?? {},
    aud: current?.aud || "authenticated",
    created_at: current?.created_at || new Date().toISOString(),
  };
}
