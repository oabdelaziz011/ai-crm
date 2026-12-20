import { supabase } from "@/lib/supabase";
import { decodeAdminHostHandoff, encodeAdminHostHandoff } from "@/lib/platform/admin-host-handoff";
import { buildCompanyLoginOrigin } from "@/lib/platform/company-subdomain";

const STORAGE_KEY = "valueor.platform_admin_context";

export type StoredPlatformAdminContext = {
  id: string;
  companyId: string;
  companyName: string;
  subdomain: string;
  returnOrigin: string;
};

export function readPlatformAdminContext(): StoredPlatformAdminContext | null {
  if (typeof sessionStorage === "undefined") return null;
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredPlatformAdminContext;
    if (!parsed?.id || !parsed.companyId || !parsed.subdomain) return null;
    return { ...parsed, returnOrigin: parsed.returnOrigin || window.location.origin };
  } catch {
    return null;
  }
}

export function writePlatformAdminContext(value: StoredPlatformAdminContext): void {
  sessionStorage.setItem(STORAGE_KEY, JSON.stringify(value));
}

export function clearPlatformAdminContext(): void {
  sessionStorage.removeItem(STORAGE_KEY);
}

function resolveBrowserHostContext(): {
  protocol: string;
  hostname: string;
  port: string;
} {
  if (typeof window !== "undefined" && window.location) {
    return {
      protocol: window.location.protocol || "https:",
      hostname: window.location.hostname || "",
      port: window.location.port || "",
    };
  }
  return { protocol: "https:", hostname: "", port: "" };
}

export function tenantWorkspaceUrl(subdomain: string): string {
  return `${companyLoginOrigin(subdomain)}/dashboard`;
}

/** Origin only (no path) — for copy/share after company create. */
export function companyLoginOrigin(subdomain: string): string {
  const ctx = resolveBrowserHostContext();
  return buildCompanyLoginOrigin(subdomain, ctx);
}

/**
 * Carry the current auth session to the company tenant host (same-tab handoff).
 * Used after self-serve onboarding so the owner lands on their company URL, not app/www.
 */
/** Move an old fallback host such as company-3 onto the company-name host, keeping the session and path. */
export async function redirectLegacyCompanyHost(subdomain: string): Promise<void> {
  const label = String(subdomain ?? "").trim().toLowerCase();
  if (!label || typeof window === "undefined") return;
  await prepareAdminHostHandoff(null);
  const next = `${companyLoginOrigin(label)}${window.location.pathname}${window.location.search}${window.location.hash}`;
  window.location.replace(next);
}

export async function navigateToCompanyWorkspace(subdomain: string): Promise<void> {
  const label = String(subdomain ?? "").trim().toLowerCase();
  if (!label) return;
  await prepareAdminHostHandoff(null);
  window.location.assign(tenantWorkspaceUrl(label));
}

export function platformAdminUrl(returnOrigin?: string | null): string {
  if (returnOrigin) {
    return `${returnOrigin.replace(/\/$/, "")}/dashboard/companies`;
  }
  const { protocol, hostname, port } = window.location;
  const suffix = port ? `:${port}` : "";
  if (hostname === "localhost" || hostname.endsWith(".localhost") || hostname === "127.0.0.1") {
    return `${protocol}//127.0.0.1${suffix}/dashboard/companies`;
  }
  return `${protocol}//app.valueor.org/dashboard/companies`;
}

export async function prepareAdminHostHandoff(context: StoredPlatformAdminContext | null): Promise<void> {
  const { data } = await supabase.auth.getSession();
  const session = data.session;
  if (!session?.access_token || !session.refresh_token) {
    if (context) throw new Error("session_missing");
    return;
  }
  window.name = encodeAdminHostHandoff({
    accessToken: session.access_token,
    refreshToken: session.refresh_token,
    context,
  });
}

export function companyOpenBlockReason(input: {
  subdomain?: string | null;
  subdomainStatus?: string | null;
  status?: string | null;
  approvalStatus?: string | null;
}): "missing_subdomain" | "unprovisioned" | "suspended" | "rejected" | null {
  const subdomain = String(input.subdomain ?? "").trim().toLowerCase();
  if (!subdomain) return "missing_subdomain";
  if (input.subdomainStatus && input.subdomainStatus !== "assigned") return "unprovisioned";
  if (input.approvalStatus === "rejected") return "rejected";
  if (input.status === "Suspended") return "suspended";
  return null;
}

export async function enterCompanyWorkspace(input: {
  companyId: string;
  companyName: string;
  subdomain: string;
  subdomainStatus?: string | null;
  status?: string | null;
  approvalStatus?: string | null;
}): Promise<void> {
  const blocked = companyOpenBlockReason(input);
  if (blocked) throw new Error(blocked);
  const subdomain = input.subdomain.trim().toLowerCase();
  const stored = await openPlatformCompanyContext({
    companyId: input.companyId,
    companyName: input.companyName,
    subdomain,
  });
  await prepareAdminHostHandoff({ ...stored, subdomain });
  window.location.assign(tenantWorkspaceUrl(subdomain));
}

export async function consumePlatformAdminHandoff(): Promise<void> {
  if (typeof window === "undefined") return;
  const handoff = decodeAdminHostHandoff(window.name);
  window.name = "";
  if (!handoff) return;
  if (handoff.context) writePlatformAdminContext(handoff.context);
  await supabase.auth.setSession({
    access_token: handoff.accessToken,
    refresh_token: handoff.refreshToken,
  });
}

export async function openPlatformCompanyContext(input: {
  companyId: string;
  companyName: string;
  subdomain: string;
}): Promise<StoredPlatformAdminContext> {
  const { data, error } = await supabase.rpc("open_platform_company_context", {
    p_company_id: input.companyId,
  });
  if (error || !data) {
    throw new Error(error?.message ?? "forbidden");
  }
  const stored = {
    id: String(data),
    companyId: input.companyId,
    companyName: input.companyName,
    subdomain: input.subdomain.trim().toLowerCase(),
    returnOrigin: window.location.origin,
  };
  // The company host stores this after handoff. Writing it here shows the banner on the platform host.
  return stored;
}

export async function closePlatformCompanyContext(contextId: string): Promise<void> {
  const { error } = await supabase.rpc("close_platform_company_context", {
    p_context_id: contextId,
  });
  clearPlatformAdminContext();
  if (error) {
    throw new Error(error.message);
  }
}

function contextIsLive(row: { revoked_at?: string | null; expires_at?: string | null } | null): boolean {
  if (!row || row.revoked_at || !row.expires_at) return false;
  return new Date(row.expires_at).getTime() > Date.now();
}

export async function loadLivePlatformAdminContext(): Promise<StoredPlatformAdminContext | null> {
  if (typeof window === "undefined") return null;
  const { parseCompanyHost } = await import("@/lib/platform/company-subdomain");
  const host = parseCompanyHost(window.location.hostname);
  if (host.kind !== "tenant") return null;

  const stored = readPlatformAdminContext();
  if (stored && stored.subdomain.trim().toLowerCase() === host.subdomain) {
    const { data, error } = await supabase
      .from("platform_admin_contexts")
      .select("id, company_id, expires_at, revoked_at")
      .eq("id", stored.id)
      .maybeSingle();
    if (!error && contextIsLive(data) && data?.company_id === stored.companyId) return stored;
    clearPlatformAdminContext();
  } else if (stored) {
    clearPlatformAdminContext();
  }

  const { data: companyBySubdomain, error: companyError } = await supabase
    .from("companies")
    .select("id, name, subdomain")
    .ilike("subdomain", host.subdomain)
    .maybeSingle();
  let matched = companyBySubdomain;
  if (!matched?.id) {
    const previous = await supabase
      .from("companies")
      .select("id, name, subdomain")
      .ilike("previous_subdomain", host.subdomain)
      .maybeSingle();
    matched = previous.data;
  }
  if (companyError || !matched?.id || !matched.subdomain) return null;
  const company = matched;

  const { data: live, error: liveError } = await supabase
    .from("platform_admin_contexts")
    .select("id, company_id, expires_at, revoked_at")
    .eq("company_id", company.id)
    .is("revoked_at", null)
    .gt("expires_at", new Date().toISOString())
    .order("expires_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (liveError || !contextIsLive(live) || !live?.id) return null;

  const next = {
    id: String(live.id),
    companyId: String(company.id),
    companyName: String(company.name ?? ""),
    subdomain: String(company.subdomain),
    returnOrigin: `${window.location.protocol}//${window.location.hostname.endsWith(".localhost") ? "127.0.0.1" : "valueor.org"}${window.location.port ? `:${window.location.port}` : ""}`,
  };
  writePlatformAdminContext(next);
  return next;
}
