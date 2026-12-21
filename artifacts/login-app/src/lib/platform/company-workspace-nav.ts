import { parseCompanyHost } from "@/lib/platform/company-subdomain";

/** Company hosts show that company's workspace, including when a super admin opened it. */
export function isTenantCompanyHost(
  hostname: string | null | undefined = typeof window === "undefined" ? "" : window.location.hostname,
): boolean {
  return parseCompanyHost(hostname).kind === "tenant";
}

/** Platform menu and unrestricted platform scope stay on the platform host. */
export function actsAsPlatformSuperAdmin(
  isSuperAdmin: boolean,
  hostname?: string | null,
): boolean {
  return isSuperAdmin && !isTenantCompanyHost(hostname ?? (typeof window === "undefined" ? "" : window.location.hostname));
}
