import { useCallback, useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { DashboardCard } from "@/components/dashboard/ui";
import { AppointmentReminderTestAuthorization } from "@/components/scheduling/appointment-reminder-test-authorization";
import { supabase } from "@/lib/supabase";
import { resolveAuthenticatedApiBase } from "@/lib/api-server/normalize-api-base";

type Check = {
  key: string;
  status: "ready" | "pending_approval" | "action_required" | "connection_issue" | "not_supported";
  detail: string;
  action: string | null;
  variant?: string;
  params?: Record<string, string>;
};

type TemplateRow = {
  companyId?: string;
  purposeKey: string;
  languageCode: string;
  metaTemplateName: string;
  metaStatus: string;
  category?: string | null;
  lastError: string | null;
};

type OnboardingResponse = {
  readiness: {
    canEnable: boolean;
    blockers: string[];
    checks: Check[];
    provider: string;
    phoneNumber: string | null;
    wabaId: string | null;
  };
  templates: TemplateRow[];
  provisionError?: string | null;
};

function readFirstPartyToken(): string {
  try {
    const raw = localStorage.getItem("valueor.first-party.session");
    const parsed = raw ? (JSON.parse(raw) as { access_token?: string }) : null;
    return parsed?.access_token?.trim() ?? "";
  } catch {
    return "";
  }
}

async function api<T>(method: "GET" | "POST", path: string, companyId: string): Promise<T> {
  const base = resolveAuthenticatedApiBase();
  if (!base) throw new Error("API is not configured");
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token || readFirstPartyToken();
  const url = method === "GET" ? `${base}${path}?companyId=${encodeURIComponent(companyId)}` : `${base}${path}`;
  const response = await fetch(url, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: method === "POST" ? JSON.stringify({ companyId }) : undefined,
  });
  const payload = (await response.json().catch(() => ({}))) as T & { error?: string; message?: string };
  if (!response.ok) throw new Error(payload.message || payload.error || "Request failed");
  return payload;
}

function localizeCheck(
  t: (key: string, options?: Record<string, string>) => string,
  kind: "details" | "actions",
  item: Check,
): string {
  const variant = item.variant || item.status;
  const key = `notifications.whatsapp.settings.onboarding.${kind}.${item.key}.${variant}`;
  const translated = t(key, item.params ?? {});
  if (translated && translated !== key) return translated;
  return kind === "details" ? item.detail : item.action ?? "";
}

function progressCounts(templates: TemplateRow[]) {
  const required = templates.filter((row) =>
    /^(appointment_reminder|booking_confirmation|booking_reschedule|booking_cancellation)_/.test(row.purposeKey),
  );
  return {
    total: required.length,
    approved: required.filter((row) => row.metaStatus === "APPROVED").length,
    pending: required.filter((row) => row.metaStatus === "PENDING" || row.metaStatus === "IN_APPEAL").length,
    missing: required.filter((row) => row.metaStatus === "NOT_CREATED" || row.metaStatus === "UNKNOWN").length,
    rejected: required.filter((row) => row.metaStatus === "REJECTED").length,
  };
}

export function WhatsAppOnboardingChecklist({ companyId, canEdit }: { companyId: string; canEdit: boolean }) {
  const { t } = useTranslation("common");
  const [data, setData] = useState<OnboardingResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    setError(null);
    const next = await api<OnboardingResponse>("GET", "/whatsapp/onboarding", companyId);
    setData(next);
  }, [companyId]);

  useEffect(() => {
    void load().catch((err: unknown) => setError(err instanceof Error ? err.message : t("notifications.whatsapp.settings.onboarding.loadFailed")));
  }, [load, t]);

  useEffect(() => {
    if (!data) return;
    const counts = progressCounts(data.templates ?? []);
    const unresolved = (data.readiness.checks ?? []).some((item) => item.status !== "ready");
    if (counts.pending === 0 && counts.missing === 0 && !unresolved) return;
    const timer = window.setInterval(() => {
      void api<OnboardingResponse>("GET", "/whatsapp/onboarding/catalog", companyId)
        .then((next) => setData((current) => (current ? { ...current, ...next } : next)))
        .catch(() => undefined);
    }, 20_000);
    return () => window.clearInterval(timer);
  }, [data, load]);

  async function run(path: string) {
    setBusy(true);
    setError(null);
    try {
      await api("POST", path, companyId);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("notifications.whatsapp.settings.onboarding.actionFailed"));
    } finally {
      setBusy(false);
    }
  }

  const counts = data ? progressCounts(data.templates ?? []) : null;
  const templateErrors = (data?.templates ?? []).filter((row) => row.lastError);

  return (
    <DashboardCard className="space-y-4 p-6" data-testid="whatsapp-onboarding-checklist">
      <div>
        <h3 className="font-semibold">{t("notifications.whatsapp.settings.onboarding.title")}</h3>
        <p className="text-sm text-muted-foreground">{t("notifications.whatsapp.settings.onboarding.subtitle")}</p>
      </div>
      {error ? <p className="text-sm text-destructive">{error}</p> : null}
      {data?.provisionError ? <p className="text-sm text-destructive" data-testid="whatsapp-provision-error">{data.provisionError}</p> : null}
      {!data && !error ? (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />
          {t("notifications.loading")}
        </p>
      ) : null}
      {counts && counts.total > 0 ? (
        <div className="space-y-2" data-testid="whatsapp-onboarding-progress">
          <p className="text-sm font-medium">
            {t("notifications.whatsapp.settings.onboarding.progress", {
              approved: counts.approved,
              total: counts.total,
              pending: counts.pending,
              missing: counts.missing,
            })}
          </p>
          <div className="h-2 overflow-hidden rounded-full bg-muted">
            <div
              className="h-full bg-primary"
              style={{ width: `${Math.round((counts.approved / counts.total) * 100)}%` }}
            />
          </div>
        </div>
      ) : null}
      {data ? (
        <ul className="space-y-3">
          {data.readiness.checks.map((item) => (
            <li key={item.key} className="rounded-md border p-3" data-testid={`onboarding-${item.key}`}>
              <div className="flex items-center justify-between gap-3">
                <p className="text-sm font-medium">{t(`notifications.whatsapp.settings.onboarding.checks.${item.key}`)}</p>
                <span className="text-xs font-medium">{t(`notifications.whatsapp.settings.onboarding.status.${item.status}`)}</span>
              </div>
              <p className="mt-1 text-xs text-muted-foreground">{localizeCheck(t, "details", item)}</p>
              {item.action ? <p className="mt-1 text-xs">{localizeCheck(t, "actions", item)}</p> : null}
            </li>
          ))}
        </ul>
      ) : null}
      {data?.templates?.length ? (
        <div className="overflow-x-auto rounded-md border" data-testid="whatsapp-onboarding-template-list">
          <table className="w-full text-sm">
            <thead className="bg-muted/40 text-muted-foreground">
              <tr>
                <th className="px-3 py-2 text-start">{t("notifications.whatsapp.settings.messageTemplates.columns.name")}</th>
                <th className="px-3 py-2 text-start">{t("notifications.whatsapp.settings.appointmentTemplates.language")}</th>
                <th className="px-3 py-2 text-start">{t("notifications.whatsapp.settings.appointmentTemplates.categoryLabel")}</th>
                <th className="px-3 py-2 text-start">{t("notifications.whatsapp.settings.appointmentTemplates.tenant")}</th>
                <th className="px-3 py-2 text-start">{t("notifications.whatsapp.settings.appointmentTemplates.metaStatus")}</th>
              </tr>
            </thead>
            <tbody>
              {data.templates
                .filter((row) => /^(appointment_reminder|booking_confirmation|booking_reschedule|booking_cancellation)_/.test(row.purposeKey))
                .map((row) => (
                  <tr key={`${row.purposeKey}-${row.languageCode}`} className="border-t">
                    <td className="px-3 py-2 text-start font-mono text-xs"><bdi dir="ltr">{row.metaTemplateName}</bdi></td>
                    <td className="px-3 py-2 text-start"><bdi dir="ltr">{row.languageCode}</bdi></td>
                    <td className="px-3 py-2 text-start"><bdi dir="ltr">{row.category || "UTILITY"}</bdi></td>
                    <td className="px-3 py-2 text-start font-mono text-xs"><bdi dir="ltr">{row.companyId || companyId}</bdi></td>
                    <td className="px-3 py-2 text-start"><bdi dir="ltr">{row.metaStatus}</bdi></td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      ) : null}
      <AppointmentReminderTestAuthorization companyId={companyId} canEdit={canEdit} onAuthorized={() => void load()} />
      {templateErrors.length > 0 ? (
        <ul className="space-y-1">
          {templateErrors.map((row) => (
            <li key={`${row.purposeKey}-${row.languageCode}`} className="text-xs text-destructive">
              {row.metaTemplateName} ({row.languageCode}): {row.lastError}
            </li>
          ))}
        </ul>
      ) : null}
      {canEdit ? (
        <div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" disabled={busy} onClick={() => void run("/whatsapp/onboarding/prepare")}>
            {t("notifications.whatsapp.settings.onboarding.prepare")}
          </Button>
          <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void run("/whatsapp/onboarding/sync")}>
            {t("notifications.whatsapp.settings.onboarding.sync")}
          </Button>
        </div>
      ) : null}
    </DashboardCard>
  );
}
