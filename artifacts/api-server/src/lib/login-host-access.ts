import { parseCompanyHost } from "@login-app/lib/platform/company-subdomain";

export type LoginHostDecision =
  | { ok: true }
  | { ok: false; code: "wrong_company_host"; loginHost: string | null };

function hostnameFromOrigin(origin: string | null | undefined): string {
  const raw = String(origin ?? "").trim();
  if (!raw) return "";
  try {
    return new URL(raw).hostname.trim().toLowerCase();
  } catch {
    return "";
  }
}

function isLocalPlatformHost(hostname: string): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";
}

/** Company members sign in only on their company host. Super admins sign in on the platform host. */
export function evaluateLoginHostAccess(input: {
  origin: string | null | undefined;
  referer?: string | null | undefined;
  isSuperAdmin: boolean;
  companySubdomain: string | null | undefined;
}): LoginHostDecision {
  const hostname = hostnameFromOrigin(input.origin) || hostnameFromOrigin(input.referer);
  if (isLocalPlatformHost(hostname)) return { ok: true };
  if (!hostname) {
    return { ok: false, code: "wrong_company_host", loginHost: input.isSuperAdmin ? "valueor.org" : null };
  }

  const host = parseCompanyHost(hostname);
  const subdomain = String(input.companySubdomain ?? "").trim().toLowerCase();

  if (input.isSuperAdmin) {
    if (host.kind === "platform") return { ok: true };
    return { ok: false, code: "wrong_company_host", loginHost: "valueor.org" };
  }

  if (!subdomain) {
    if (host.kind === "platform") return { ok: true };
    return { ok: false, code: "wrong_company_host", loginHost: null };
  }

  if (host.kind === "tenant" && host.subdomain === subdomain) return { ok: true };
  return { ok: false, code: "wrong_company_host", loginHost: `${subdomain}.valueor.org` };
}
