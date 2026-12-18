import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { supabase } from "@/lib/supabase";
import { Label } from "@/components/ui/label";
import {
  STATUS_NOTIFY_AUDIENCES,
  type StatusNotifyAudience,
} from "@/lib/sales-order-settings/company-order-settings";
import {
  purposeTemplateBody,
  type WhatsAppMessagePurpose,
} from "@/lib/notifications/providers/whatsapp/templates/whatsapp-purpose-templates";

const STATUS_ROWS: Array<{
  key: string;
  purpose: WhatsAppMessagePurpose;
  recipient: "customer" | "delivery";
}> = [
  { key: "pending_approval", purpose: "customer_order_status_pending_approval", recipient: "customer" },
  { key: "confirmed", purpose: "customer_order_status_confirmed", recipient: "customer" },
  { key: "processing", purpose: "customer_order_status_processing", recipient: "customer" },
  { key: "out_for_delivery", purpose: "customer_order_status_out_for_delivery", recipient: "customer" },
  { key: "delivered", purpose: "customer_order_status_delivered", recipient: "customer" },
  { key: "cancelled", purpose: "customer_order_status_cancelled", recipient: "customer" },
  { key: "delivery_dispatch", purpose: "delivery_worker_dispatch", recipient: "delivery" },
  { key: "delivery_cancelled", purpose: "delivery_worker_cancellation", recipient: "delivery" },
];

type TemplateRow = {
  purpose_key: string;
  language_code: string;
  meta_template_name: string;
  meta_status: string;
};

export function SalesOrderStatusNotifySettings({
  companyId,
  audience,
  canEdit,
  onAudienceChange,
}: {
  companyId: string | null;
  audience: StatusNotifyAudience;
  canEdit: boolean;
  onAudienceChange: (next: StatusNotifyAudience) => void;
}) {
  const { t, i18n } = useTranslation("common");
  const [previewLang, setPreviewLang] = useState<"ar" | "en" | "de">(
    i18n.language.startsWith("de") ? "de" : i18n.language.startsWith("en") ? "en" : "ar",
  );
  const [openKey, setOpenKey] = useState<string | null>("pending_approval");

  const templates = useQuery({
    queryKey: ["sales", "status-notify-templates", companyId],
    enabled: Boolean(companyId),
    queryFn: async (): Promise<TemplateRow[]> => {
      if (!companyId) return [];
      const { data, error } = await supabase
        .from("company_whatsapp_templates")
        .select("purpose_key, language_code, meta_template_name, meta_status")
        .eq("company_id", companyId)
        .in(
          "purpose_key",
          STATUS_ROWS.map((row) => row.purpose),
        );
      if (error) throw new Error(error.message);
      return (data ?? []) as TemplateRow[];
    },
  });

  const byPurpose = useMemo(() => {
    const map = new Map<string, TemplateRow[]>();
    for (const row of templates.data ?? []) {
      const list = map.get(row.purpose_key) ?? [];
      list.push(row);
      map.set(row.purpose_key, list);
    }
    return map;
  }, [templates.data]);

  return (
    <section className="space-y-3 rounded-lg border border-border/70 p-3" data-testid="sales-status-notify-settings">
      <div>
        <h3 className="text-sm font-semibold">{t("dashboard.settings.salesOrder.approvals.statusNotifyTitle")}</h3>
        <p className="mt-1 text-xs text-muted-foreground">
          {t("dashboard.settings.salesOrder.approvals.statusNotifyHelp")}
        </p>
      </div>

      <div className="grid gap-2 sm:grid-cols-3">
        {STATUS_NOTIFY_AUDIENCES.map((value) => (
          <label
            key={value}
            className={`flex cursor-pointer items-start gap-2 rounded-md border px-3 py-2 text-sm ${
              audience === value ? "border-primary bg-primary/5" : "border-border"
            }`}
          >
            <input
              type="radio"
              name="status-notify-audience"
              className="mt-1"
              checked={audience === value}
              disabled={!canEdit}
              onChange={() => onAudienceChange(value)}
            />
            <span>{t(`dashboard.settings.salesOrder.approvals.audience.${value}`)}</span>
          </label>
        ))}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <Label className="text-xs text-muted-foreground">
          {t("dashboard.settings.salesOrder.approvals.templatePreview")}
        </Label>
        <div className="flex gap-1">
          {(["ar", "en", "de"] as const).map((lang) => (
            <button
              key={lang}
              type="button"
              className={`rounded-md border px-2 py-1 text-xs ${
                previewLang === lang ? "border-primary bg-primary/10" : "border-border"
              }`}
              onClick={() => setPreviewLang(lang)}
            >
              {lang}
            </button>
          ))}
        </div>
      </div>

      <div className="divide-y rounded-md border">
        {STATUS_ROWS.map((row) => {
          const rows = byPurpose.get(row.purpose) ?? [];
          const match =
            rows.find((item) => item.language_code.toLowerCase().startsWith(previewLang)) ?? null;
          const sends =
            row.recipient === "customer" ? audience !== "delivery" : audience !== "customer";
          const open = openKey === row.key;
          return (
            <div key={row.key} className="px-3 py-2">
              <button
                type="button"
                className="flex w-full items-center justify-between gap-3 text-start"
                onClick={() => setOpenKey(open ? null : row.key)}
              >
                <span className="min-w-0">
                  <span className="block text-sm font-medium">
                    {t(`dashboard.settings.salesOrder.approvals.status.${row.key}`)}
                  </span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {match?.meta_template_name || row.purpose}
                    {" · "}
                    {match?.meta_status || t("dashboard.settings.salesOrder.approvals.templateMissing")}
                    {" · "}
                    {sends
                      ? t("dashboard.settings.salesOrder.approvals.willSend")
                      : t("dashboard.settings.salesOrder.approvals.willSkip")}
                  </span>
                </span>
                <span className="shrink-0 text-xs text-muted-foreground">{open ? "−" : "+"}</span>
              </button>
              {open ? (
                <p className="mt-2 whitespace-pre-wrap rounded-md bg-muted/40 px-2 py-2 text-xs leading-5">
                  {purposeTemplateBody(row.purpose, previewLang)}
                </p>
              ) : null}
            </div>
          );
        })}
      </div>
    </section>
  );
}
