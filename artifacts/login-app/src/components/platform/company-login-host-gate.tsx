import { useEffect, useState, type ReactNode } from "react";
import { useLocation } from "wouter";
import { useTranslation } from "react-i18next";
import { Loader2 } from "lucide-react";
import { useAuth } from "@/context/auth-context";
import { supabase } from "@/lib/supabase";
import { parseCompanyHost } from "@/lib/platform/company-subdomain";

function localPlatformHost(hostname: string): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";
}

export function CompanyLoginHostGate({ children }: { children: ReactNode }) {
  const { t } = useTranslation("common");
  const [, setLocation] = useLocation();
  const { user, profile, company, isLoading, signOut } = useAuth();
  const [state, setState] = useState<"checking" | "ok" | "denied">("checking");

  useEffect(() => {
    if (isLoading) return;
    if (!user || !profile) {
      setState("ok");
      return;
    }
    const hostname = window.location.hostname.trim().toLowerCase();
    if (localPlatformHost(hostname)) {
      setState("ok");
      return;
    }
    let cancelled = false;
    void (async () => {
      const host = parseCompanyHost(hostname);
      if (profile.is_super_admin) {
        if (!cancelled) setState("ok");
        return;
      }
      const companyId = profile.company_id ?? company?.id ?? null;
      if (!companyId) {
        if (!cancelled) setState(host.kind === "platform" ? "ok" : "denied");
        return;
      }
      const { data } = await supabase.from("companies").select("subdomain").eq("id", companyId).maybeSingle();
      if (cancelled) return;
      const subdomain = String(data?.subdomain ?? "").trim().toLowerCase();
      if (!subdomain) {
        setState(host.kind === "platform" ? "ok" : "denied");
        return;
      }
      const allowed = host.kind === "tenant" && host.subdomain === subdomain;
      if (allowed) {
        setState("ok");
        return;
      }
      setState("denied");
      await signOut();
      setLocation("/login?reason=wrong_company_host");
    })();
    return () => {
      cancelled = true;
    };
  }, [company?.id, isLoading, profile, setLocation, signOut, user]);

  if (state === "checking" || isLoading) {
    return (
      <div className="flex min-h-40 items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-primary" aria-label={t("auth.errors.wrongCompanyHost")} />
      </div>
    );
  }
  if (state === "denied") {
    return (
      <div className="mx-auto max-w-lg px-6 py-16 text-center" data-testid="wrong-company-host">
        <p className="text-sm text-muted-foreground">{t("auth.errors.wrongCompanyHost")}</p>
      </div>
    );
  }
  return <>{children}</>;
}
