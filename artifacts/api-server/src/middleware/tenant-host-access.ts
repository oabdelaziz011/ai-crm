export type TenantHostCompany = {
  id: string;
  status?: string | null;
  approval_status?: string | null;
  subdomain_status?: string | null;
};

export type TenantHostDecision =
  | "platform"
  | "ok"
  | "unavailable"
  | "forbidden"
  | "admin_context_required";

export function evaluateTenantHostAccess(input: {
  hostKind: "platform" | "ignore" | "tenant";
  company: TenantHostCompany | null;
  userCompanyId: string | null;
  isSuperAdmin: boolean;
  hasAdminContext: boolean;
}): TenantHostDecision {
  if (input.hostKind !== "tenant") return "platform";
  const company = input.company;
  if (
    !company ||
    company.status === "Suspended" ||
    company.approval_status === "rejected" ||
    (company.subdomain_status != null && company.subdomain_status !== "assigned")
  ) {
    return "unavailable";
  }
  if (input.isSuperAdmin) {
    return input.hasAdminContext ? "ok" : "admin_context_required";
  }
  if (!input.userCompanyId || input.userCompanyId !== company.id) return "forbidden";
  return "ok";
}

export type TenantHostHint =
  | { kind: "platform" }
  | { kind: "ignore" }
  | { kind: "tenant"; subdomain: string }
  | { kind: "conflict" };

/**
 * Hostname is authoritative when the request itself arrived on a company host.
 * Browser Origin is only a hint for API calls that land on api.valueor.org.
 * Origin is never an authentication credential and never grants membership.
 */
export function resolveTenantHostHint(
  hostname: string | null | undefined,
  origin: string | null | undefined,
  parseHost: (hostname: string | null | undefined) => { kind: "platform" | "ignore" | "tenant"; subdomain?: string },
): TenantHostHint {
  const direct = parseHost(hostname);
  let originHost: ReturnType<typeof parseHost> | null = null;
  if (origin?.trim()) {
    try {
      const url = new URL(origin);
      if (!url.username && !url.password) originHost = parseHost(url.hostname);
    } catch {
      originHost = null;
    }
  }
  if (
    direct.kind === "tenant" &&
    originHost?.kind === "tenant" &&
    originHost.subdomain &&
    direct.subdomain &&
    originHost.subdomain !== direct.subdomain
  ) {
    return { kind: "conflict" };
  }
  if (direct.kind === "tenant" && direct.subdomain) return { kind: "tenant", subdomain: direct.subdomain };
  if (originHost?.kind === "tenant" && originHost.subdomain) {
    return { kind: "tenant", subdomain: originHost.subdomain };
  }
  if (direct.kind === "ignore") return { kind: "ignore" };
  return { kind: "platform" };
}

export function requestedCompanyMatchesTenant(
  tenantCompanyId: string | null | undefined,
  requestedCompanyId: string,
): boolean {
  if (!tenantCompanyId) return true;
  return tenantCompanyId === requestedCompanyId;
}
