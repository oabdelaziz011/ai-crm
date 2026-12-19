import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Loader2 } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { parseCompanyHost } from "@/lib/platform/company-subdomain";
import { redirectLegacyCompanyHost } from "@/lib/platform/platform-admin-context";

export function TenantPublicHostGate({ children }: { children: ReactNode }) {
  const { t } = useTranslation("common");
  const host = typeof window === "undefined" ? "" : window.location.hostname;
  const isTenantHost = parseCompanyHost(host).kind === "tenant";
  const [state, setState] = useState<"checking" | "ok" | "denied">(isTenantHost ? "checking" : "ok");
  const [reason, setReason] = useState("unknownHost");

  useEffect(() => {
    if (!isTenantHost) return;
    let cancelled = false;
    void supabase.rpc("resolve_public_company_host", { p_host: host }).then(({ data, error }) => {
      if (cancelled) return;
      const value = error ? "unknown_host" : String(data ?? "unknown_host");
      if (value === "ok") {
        setState("ok");
        return;
      }
      if (value.startsWith("redirect:")) {
        void redirectLegacyCompanyHost(value.slice("redirect:".length));
        return;
      }
      setReason(value === "inactive" ? "inactive" : "unknownHost");
      setState("denied");
    });
    return () => {
      cancelled = true;
    };
  }, [host, isTenantHost]);

  if (state === "checking") {
    return (
      <div className="flex min-h-40 items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-primary" />
      </div>
    );
  }
  if (state === "denied") {
    return (
      <div className="mx-auto max-w-lg px-6 py-16 text-center">
        <h1 className="text-xl font-semibold">{t("platformAdmin.deniedTitle")}</h1>
        <p className="mt-3 text-sm text-muted-foreground">{t(`platformAdmin.${reason}`)}</p>
      </div>
    );
  }
  return <>{children}</>;
}
