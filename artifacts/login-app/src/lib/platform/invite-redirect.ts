import { parseCompanyHost } from "./company-subdomain.ts";

/** Invite and password links may target only platform hosts or a company tenant host. */
export function isTrustedInviteRedirect(value: string): boolean {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" && url.protocol !== "http:") return false;
    if (url.username || url.password) return false;
    const host = parseCompanyHost(url.hostname);
    if (host.kind === "platform") return true;
    return host.kind === "tenant";
  } catch {
    return false;
  }
}

/**
 * A company invitation may land on that company's host or on the platform host
 * during migration. It must not land on another company's host.
 */
export function inviteRedirectMatchesCompany(redirectTo: string, companySubdomain: string | null | undefined): boolean {
  if (!isTrustedInviteRedirect(redirectTo)) return false;
  const subdomain = String(companySubdomain ?? "").trim().toLowerCase();
  if (!subdomain) return true;
  const host = parseCompanyHost(new URL(redirectTo).hostname);
  if (host.kind === "platform") return true;
  return host.kind === "tenant" && host.subdomain === subdomain;
}
