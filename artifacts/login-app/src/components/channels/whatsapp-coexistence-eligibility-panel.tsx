import { useEffect, useState } from "react";
import { Loader2, QrCode } from "lucide-react";
import { useTranslation } from "react-i18next";
import { DashboardCard } from "@/components/dashboard/ui";
import { supabase } from "@/lib/supabase";
import {
  isAuthenticatedApiConfigured,
  resolveAuthenticatedApiBase,
} from "@/lib/api-server/normalize-api-base";

type Eligibility = {
  connected: boolean;
  displayPhoneNumber: string | null;
  verifiedName: string | null;
  platformType: string | null;
  isOnBizApp: boolean | null;
  eligible: boolean;
  coexistenceFlagEnabled: boolean;
  reason: string;
  reasonCode?: string;
  status: string | null;
  qualityRating: string | null;
};

export function WhatsAppCoexistenceEligibilityPanel({ companyId }: { companyId: string }) {
  const { t } = useTranslation("common");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [eligibility, setEligibility] = useState<Eligibility | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      setError(null);
      try {
        const base = resolveAuthenticatedApiBase();
        if (!base || !isAuthenticatedApiConfigured()) {
          throw new Error("api_not_configured");
        }
        const { data } = await supabase.auth.getSession();
        const response = await fetch(`${base}/whatsapp/coexistence/eligibility`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(data.session?.access_token
              ? { Authorization: `Bearer ${data.session.access_token}` }
              : {}),
          },
          credentials: "include",
          body: JSON.stringify({ companyId }),
        });
        const payload = (await response.json()) as { eligibility?: Eligibility; message?: string };
        if (!response.ok || !payload.eligibility) {
          throw new Error("eligibility_failed");
        }
        if (!cancelled) setEligibility(payload.eligibility);
      } catch {
        if (!cancelled) setError(t("notifications.whatsapp.settings.coexistence.checkFailed"));
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [companyId, t]);

  const stateKey = !eligibility
    ? "notStarted"
    : eligibility.eligible && eligibility.isOnBizApp
      ? "eligible"
      : eligibility.connected
        ? "notStarted"
        : "disconnected";

  const reasonKey = eligibility?.reasonCode
    ? `notifications.whatsapp.settings.coexistence.reason_${eligibility.reasonCode}`
    : "notifications.whatsapp.settings.coexistence.reason_biz_app_unconfirmed";

  return (
    <DashboardCard className="space-y-3 p-6" data-testid="whatsapp-coexistence-eligibility">
      <div className="flex items-center gap-2">
        <QrCode className="h-4 w-4 text-primary" />
        <h3 className="font-semibold">{t("notifications.whatsapp.settings.coexistence.title")}</h3>
      </div>
      <p className="text-sm text-muted-foreground">{t("notifications.whatsapp.settings.coexistence.description")}</p>
      {loading ? (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />
          {t("notifications.loading")}
        </p>
      ) : error ? (
        <p className="text-sm text-rose-600">{error}</p>
      ) : eligibility ? (
        <div className="space-y-2 text-sm">
          <p>
            <span className="text-muted-foreground">{t("notifications.whatsapp.settings.coexistence.state")}: </span>
            {t(`notifications.whatsapp.settings.coexistence.state_${stateKey}`)}
          </p>
          <p>
            <span className="text-muted-foreground">{t("notifications.whatsapp.settings.coexistence.phone")}: </span>
            {eligibility.displayPhoneNumber ?? "—"}
          </p>
          <p>
            <span className="text-muted-foreground">{t("notifications.whatsapp.settings.coexistence.businessApp")}: </span>
            {eligibility.isOnBizApp == null
              ? t("notifications.whatsapp.settings.coexistence.unknown")
              : eligibility.isOnBizApp
                ? t("notifications.whatsapp.settings.coexistence.yes")
                : t("notifications.whatsapp.settings.coexistence.no")}
          </p>
          <p>
            <span className="text-muted-foreground">{t("notifications.whatsapp.settings.coexistence.platform")}: </span>
            {eligibility.platformType ?? "—"}
          </p>
          <p className="rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2">{t(reasonKey)}</p>
          {!eligibility.eligible || !eligibility.coexistenceFlagEnabled ? (
            <p className="text-xs text-muted-foreground">{t("notifications.whatsapp.settings.coexistence.leftUnchanged")}</p>
          ) : null}
        </div>
      ) : null}
    </DashboardCard>
  );
}
