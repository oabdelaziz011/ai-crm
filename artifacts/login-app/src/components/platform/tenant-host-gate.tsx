import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Loader2 } from "lucide-react";
import { useAuth } from "@/context/auth-context";
import { supabase } from "@/lib/supabase";
import { parseCompanyHost } from "@/lib/platform/company-subdomain";
import { redirectLegacyCompanyHost } from "@/lib/platform/platform-admin-context";

type GateState = "checking" | "ok" | "denied";

function reasonKey(reason: string): "unknownHost" | "inactive" | "forbidden" {
  if (reason === "unknown_host") return "unknownHost";
  if (reason === "inactive") return "inactive";
  return "forbidden";
}

function accessAllowed(value: string): boolean {
  return value === "ok" || value === "platform" || value === "ignore";
}

export function TenantHostGate({ children }: { children: ReactNode }) {
  const { t } = useTranslation("common");
  const { session, isLoading } = useAuth();
  const host = typeof window === "undefined" ? "" : window.location.hostname;
  const isTenantHost = parseCompanyHost(host).kind === "tenant";
  const [state, setState] = useState<GateState>(isTenantHost ? "checking" : "ok");
  const [reason, setReason] = useState("forbidden");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!isTenantHost) return;
    // A host check before the session is ready returns forbidden and hides the inbox.
    if (isLoading) {
      setState("checking");
      return;
    }
    if (!session) {
      setReason("forbidden");
      setState("denied");
      return;
    }

    let cancelled = false;
    let retryTimer = 0;
    setState("checking");
    void supabase.rpc("assert_tenant_host_access", { p_host: host }).then(({ data, error }) => {
      if (cancelled) return;
      const value = error ? "forbidden" : String(data ?? "forbidden");
      if (accessAllowed(value)) {
        setState("ok");
        return;
      }
      if ((value === "unauthenticated" || error) && attempt < 2) {
        retryTimer = window.setTimeout(() => setAttempt((current) => current + 1), 400);
        return;
      }
      if (value.startsWith("redirect:")) {
        void redirectLegacyCompanyHost(value.slice("redirect:".length));
        return;
      }
      setReason(value);
      setState("denied");
      void supabase.rpc("log_platform_access_denied", { p_event: "tenant_host_denied" });
    });
    return () => {
      cancelled = true;
      if (retryTimer) window.clearTimeout(retryTimer);
    };
  }, [host, isTenantHost, isLoading, session, attempt]);

  if (state === "checking") {
    return (
      <div className="flex min-h-40 items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-primary" aria-label={t("platformAdmin.deniedTitle")} />
      </div>
    );
  }

  if (state === "denied") {
    return (
      <div className="mx-auto max-w-lg px-6 py-16 text-center" data-testid="tenant-host-denied">
        <h1 className="text-xl font-semibold text-foreground">{t("platformAdmin.deniedTitle")}</h1>
        <p className="mt-3 text-sm text-muted-foreground">{t(`platformAdmin.${reasonKey(reason)}`)}</p>
        <p className="mt-2 text-sm text-muted-foreground">{t("platformAdmin.deniedBody")}</p>
      </div>
    );
  }

  return <>{children}</>;
}
