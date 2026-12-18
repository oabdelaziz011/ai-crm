/**
 * First-time Company Onboarding should open only when the authenticated user
 * has no company membership and is not a platform super-admin.
 *
 * Wait until auth + identity (profile/company) are settled so a normal login
 * does not flash the onboarding wizard while company_id is still loading.
 *
 * Prefer any settled membership signal: profile.company_id, loaded company
 * record, or first-party session/JWT companyId. Established tenants must never
 * be trapped behind a blank company-setup wizard because profile RPC lagged.
 */
export function shouldOpenFirstTimeCompanyOnboarding(input: {
  isAuthLoading: boolean;
  isAuthenticated: boolean;
  companyId: string | null | undefined;
  isSuperAdmin: boolean;
  /** True while profile/company membership is still resolving after sign-in. */
  isIdentityPending?: boolean;
}): boolean {
  if (input.isAuthLoading) return false;
  if (input.isIdentityPending) return false;
  if (!input.isAuthenticated) return false;
  if (input.isSuperAdmin) return false;
  const companyId = typeof input.companyId === "string" ? input.companyId.trim() : "";
  return !companyId;
}
