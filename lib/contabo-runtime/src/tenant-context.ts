export type TenantQueryContext = {
  userId: string;
  role: "authenticated" | "service_role";
  companyId: string | null;
  isSuperAdmin: boolean;
  /** Super admin is viewing one company. Data stays inside that company. */
  companyWorkspace?: boolean;
};

export function tenantContextSql(context: TenantQueryContext): { sql: string; values: string[] } {
  const claims = JSON.stringify({
    sub: context.userId,
    role: context.role,
    company_id: context.companyId,
  });
  return {
    sql: `
      select
        set_config('request.jwt.claim.sub', $1, true),
        set_config('request.jwt.claim.role', $2, true),
        set_config('request.jwt.claims', $3, true),
        set_config('valueor.company_id', $4, true),
        set_config('valueor.is_super_admin', $5, true),
        set_config('valueor.company_workspace', $6, true)
    `,
    values: [
      context.userId,
      context.role,
      claims,
      context.companyId ?? "",
      context.isSuperAdmin ? "true" : "false",
      context.companyWorkspace ? "1" : "0",
    ],
  };
}

export function assertCompanyAccess(input: {
  actorCompanyId: string | null;
  requestedCompanyId: string;
  isSuperAdmin: boolean;
}): void {
  if (input.isSuperAdmin) return;
  if (!input.actorCompanyId || input.actorCompanyId !== input.requestedCompanyId) {
    throw new Error("cross_company_access_denied");
  }
}
