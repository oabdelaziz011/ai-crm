import { useCallback, useEffect, useMemo, useState } from "react";
import { Loader2, RefreshCw } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { DashboardCard } from "@/components/dashboard/ui";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { supabase } from "@/lib/supabase";
import { resolveAuthenticatedApiBase } from "@/lib/api-server/normalize-api-base";
import { describeWhatsAppTemplateLifecycle } from "@/lib/notifications/providers/whatsapp/services/whatsapp-template-lifecycle";
import { filterAppointmentMasterTemplates } from "@/lib/notifications/providers/whatsapp/services/whatsapp-appointment-template-filter";

type MasterTemplate = {
  purposeKey: string;
  languageCode: string;
  metaTemplateName: string;
  category: string;
  localBody: string;
};

type CompanyTemplate = {
  companyId: string;
  purposeKey: string;
  languageCode: string;
  metaTemplateName: string;
  metaStatus: string;
  category: string | null;
  wabaId: string | null;
  lastError: string | null;
  providerType?: string | null;
  statusReason?: string | null;
  previousMetaStatus?: string | null;
  statusChangedAt?: string | null;
};

const CATEGORIES = [
  { id: "all", prefix: "" },
  { id: "appointment_reminder", prefix: "appointment_reminder_" },
  { id: "booking_confirmation", prefix: "booking_confirmation_" },
  { id: "booking_reschedule", prefix: "booking_reschedule_" },
  { id: "booking_cancellation", prefix: "booking_cancellation_" },
] as const;

async function api<T>(method: "GET" | "POST", path: string, body: Record<string, unknown>): Promise<T> {
  const base = resolveAuthenticatedApiBase();
  if (!base) throw new Error("API is not configured");
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  const companyId = String(body.companyId ?? "");
  const url = method === "GET" ? `${base}${path}?companyId=${encodeURIComponent(companyId)}` : `${base}${path}`;
  const response = await fetch(url, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: method === "POST" ? JSON.stringify(body) : undefined,
  });
  const payload = (await response.json().catch(() => ({}))) as T & { error?: string; message?: string };
  if (!response.ok) throw new Error(payload.message || payload.error || "Request failed");
  return payload;
}

export function WhatsAppAppointmentTemplatesPanel({
  companyId,
  canEdit,
}: {
  companyId: string;
  canEdit: boolean;
}) {
  const { t } = useTranslation();
  const [masters, setMasters] = useState<MasterTemplate[]>([]);
  const [rows, setRows] = useState<CompanyTemplate[]>([]);
  const [category, setCategory] = useState<(typeof CATEGORIES)[number]["id"]>("all");
  const [selectedKey, setSelectedKey] = useState("");
  const [draftBody, setDraftBody] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const next = await api<{ masterTemplates: MasterTemplate[]; templates: CompanyTemplate[] }>(
      "GET",
      "/whatsapp/onboarding/catalog",
      { companyId },
    );
    setMasters(next.masterTemplates ?? []);
    setRows(next.templates ?? []);
  }, [companyId]);

  useEffect(() => {
    void load().catch((err: unknown) => setError(err instanceof Error ? err.message : "Could not load appointment templates."));
  }, [load]);

  const visible = useMemo(() => filterAppointmentMasterTemplates(masters, category), [category, masters]);

  const selected = visible.find((item) => `${item.purposeKey}:${item.languageCode}` === selectedKey) ?? visible[0] ?? null;
  const selectedRow = selected
    ? rows.find((row) => row.purposeKey === selected.purposeKey && row.languageCode === selected.languageCode) ?? null
    : null;

  useEffect(() => {
    if (!selected) return;
    const key = `${selected.purposeKey}:${selected.languageCode}`;
    setSelectedKey(key);
    setDraftBody(selected.localBody);
  }, [selected?.purposeKey, selected?.languageCode, selected?.localBody]);

  async function run(path: string, body: Record<string, unknown>) {
    setBusy(true);
    setError(null);
    try {
      await api("POST", path, body);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "The appointment template action failed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <DashboardCard className="space-y-4 p-6" data-testid="whatsapp-appointment-templates-panel">
      <div>
        <h3 className="font-semibold">{t("notifications.whatsapp.settings.appointmentTemplates.title")}</h3>
        <p className="text-sm text-muted-foreground">{t("notifications.whatsapp.settings.appointmentTemplates.description")}</p>
      </div>
      {error ? <p className="text-sm text-destructive">{error}</p> : null}
      <div className="grid gap-3 md:grid-cols-2">
        <div className="space-y-2">
          <Label>{t("notifications.whatsapp.settings.appointmentTemplates.category")}</Label>
          <Select value={category} onValueChange={(value) => setCategory(value as typeof category)}>
            <SelectTrigger data-testid="whatsapp-appointment-template-category">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {CATEGORIES.map((item) => (
                <SelectItem key={item.id} value={item.id}>
                  {t(`notifications.whatsapp.settings.appointmentTemplates.categories.${item.id}`)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-2">
          <Label>{t("notifications.whatsapp.settings.appointmentTemplates.template")}</Label>
          <Select
            value={selected ? `${selected.purposeKey}:${selected.languageCode}` : ""}
            onValueChange={setSelectedKey}
          >
            <SelectTrigger data-testid="whatsapp-appointment-template-select">
              <SelectValue placeholder={t("notifications.whatsapp.settings.appointmentTemplates.selectPlaceholder")} />
            </SelectTrigger>
            <SelectContent>
              {visible.map((item) => (
                <SelectItem key={`${item.purposeKey}:${item.languageCode}`} value={`${item.purposeKey}:${item.languageCode}`}>
                  {item.metaTemplateName} ({item.languageCode})
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>
      <p className="text-xs text-muted-foreground" data-testid="whatsapp-appointment-template-count">
        {t("notifications.whatsapp.settings.appointmentTemplates.count", { count: masters.length })}
        {" · "}
        {t("notifications.whatsapp.settings.appointmentTemplates.dropdownCount", { count: visible.length })}
      </p>
      {selected ? (
        <div className="space-y-3 rounded-md border p-3" data-testid="whatsapp-appointment-template-preview">
          <dl className="grid gap-2 text-sm sm:grid-cols-2">
            <div>
              <dt className="text-muted-foreground">{t("notifications.whatsapp.settings.appointmentTemplates.language")}</dt>
              <dd dir="ltr">{selected.languageCode}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">{t("notifications.whatsapp.settings.appointmentTemplates.categoryLabel")}</dt>
              <dd dir="ltr">{selectedRow?.category || selected.category}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">{t("notifications.whatsapp.settings.appointmentTemplates.tenant")}</dt>
              <dd dir="ltr">{selectedRow?.companyId || companyId}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">{t("notifications.whatsapp.settings.appointmentTemplates.metaStatus")}</dt>
              <dd dir="ltr">{selectedRow?.metaStatus || "NOT_CREATED"}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">{t("notifications.whatsapp.settings.appointmentTemplates.provider")}</dt>
              <dd dir="ltr">{selectedRow?.providerType || "meta_cloud"}</dd>
            </div>
          </dl>
          {selected ? (
            <div className="rounded-md border border-amber-200 bg-amber-50 p-3 text-xs" data-testid="whatsapp-template-lifecycle">
              <p>{describeWhatsAppTemplateLifecycle(selectedRow?.metaStatus || "NOT_CREATED", selected.purposeKey).reason}</p>
              <p className="mt-1">{describeWhatsAppTemplateLifecycle(selectedRow?.metaStatus || "NOT_CREATED", selected.purposeKey).recovery}</p>
              <p className="mt-1">
                {t("notifications.whatsapp.settings.appointmentTemplates.workflows")}:{" "}
                {describeWhatsAppTemplateLifecycle(selectedRow?.metaStatus || "NOT_CREATED", selected.purposeKey).workflows.join(", ")}
              </p>
              {selectedRow?.providerType === "evolution" ? (
                <p className="mt-1">{t("notifications.whatsapp.settings.appointmentTemplates.evolutionLocal")}</p>
              ) : null}
              {selectedRow?.previousMetaStatus && selectedRow.previousMetaStatus !== selectedRow.metaStatus ? (
                <p className="mt-1">
                  {selectedRow.previousMetaStatus} → {selectedRow.metaStatus}
                  {selectedRow.statusChangedAt ? ` · ${selectedRow.statusChangedAt}` : ""}
                </p>
              ) : null}
            </div>
          ) : null}
          <Textarea
            dir={selected.languageCode === "ar" ? "rtl" : "ltr"}
            value={draftBody}
            disabled={!canEdit}
            onChange={(event) => setDraftBody(event.target.value)}
          />
          {selectedRow?.lastError ? <p className="text-xs text-destructive">{selectedRow.lastError}</p> : null}
        </div>
      ) : null}
      <div className="overflow-x-auto rounded-md border">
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
            {masters.map((item) => {
              const row = rows.find((entry) => entry.purposeKey === item.purposeKey && entry.languageCode === item.languageCode);
              return (
                <tr key={`${item.purposeKey}:${item.languageCode}`} className="border-t" data-testid={`whatsapp-master-${item.metaTemplateName}`}>
                  <td className="px-3 py-2 text-start font-mono text-xs"><bdi dir="ltr">{item.metaTemplateName}</bdi></td>
                  <td className="px-3 py-2 text-start"><bdi dir="ltr">{item.languageCode}</bdi></td>
                  <td className="px-3 py-2 text-start"><bdi dir="ltr">{row?.category || item.category}</bdi></td>
                  <td className="px-3 py-2 text-start font-mono text-xs"><bdi dir="ltr">{row?.companyId || companyId}</bdi></td>
                  <td className="px-3 py-2 text-start"><bdi dir="ltr">{row?.metaStatus || "NOT_CREATED"}</bdi></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {canEdit ? (
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy || !selected}
            onClick={() =>
              selected
                ? void run("/whatsapp/onboarding/content", {
                    companyId,
                    purposeKey: selected.purposeKey,
                    languageCode: selected.languageCode,
                    localBody: draftBody,
                  })
                : undefined
            }
          >
            {t("notifications.whatsapp.settings.appointmentTemplates.savePreview")}
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={busy}
            onClick={() => void run("/whatsapp/onboarding/prepare", { companyId })}
          >
            {busy ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : null}
            {t("notifications.whatsapp.settings.appointmentTemplates.provisionMissing")}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => void run("/whatsapp/onboarding/sync", { companyId })}
          >
            <RefreshCw className="me-2 h-4 w-4" />
            {t("notifications.whatsapp.settings.appointmentTemplates.sync")}
          </Button>
        </div>
      ) : null}
    </DashboardCard>
  );
}
