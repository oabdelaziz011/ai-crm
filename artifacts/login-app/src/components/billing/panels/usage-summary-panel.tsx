import { Gauge } from "lucide-react";
import { useTranslation } from "react-i18next";
import { BillingEmptyState } from "@/components/billing/ui/billing-empty-state";
import { DashboardCard } from "@/components/dashboard/ui";
import { useCompanyUsageStatus } from "@/hooks/billing/use-company-usage-status";
import { useCompanyResourceOccupancy } from "@/hooks/billing/use-company-resource-occupancy";
import { formatUsageQuantity } from "@/lib/billing/package-usage-limits";
import { occupancyDisplayUsed } from "@/lib/billing/company-resource-limits";
import type { CompanySubscription } from "@/lib/billing/types";

type UsageSummaryPanelProps = {
  subscription: CompanySubscription;
  enabled?: boolean;
};

function UsageMeter({
  label,
  used,
  limit,
  unlimited,
  remainingLabel,
  usedLabel,
  limitLabel,
  formatRemaining,
}: {
  label: string;
  used: number;
  limit: number | null;
  unlimited: boolean;
  remainingLabel: string;
  usedLabel: string;
  limitLabel: string | null;
  formatRemaining: (value: number) => string;
}) {
  const remaining = unlimited || limit == null ? null : Math.max(0, limit - used);
  const pct = !unlimited && limit && limit > 0 ? Math.min(100, Math.round((used / limit) * 100)) : null;

  return (
    <div className="space-y-3 rounded-xl border border-border/70 bg-background p-4">
      <div className="flex items-center justify-between gap-2 text-sm">
        <span className="text-muted-foreground">{label}</span>
        <span className="font-medium tabular-nums" dir="ltr">
          {usedLabel}
          {unlimited || limitLabel == null ? "" : ` / ${limitLabel}`}
        </span>
      </div>
      {pct != null ? (
        <div className="h-2 overflow-hidden rounded-full bg-muted">
          <div
            className={`h-full rounded-full transition-all ${pct >= 90 ? "bg-rose-500" : pct >= 70 ? "bg-amber-500" : "bg-primary"}`}
            style={{ width: `${pct}%` }}
          />
        </div>
      ) : null}
      <p className="text-xs text-muted-foreground">
        {remainingLabel}:{" "}
        <bdi dir="ltr">
          {remaining == null ? "—" : formatRemaining(remaining)}
          {pct != null ? ` · ${pct}%` : ""}
        </bdi>
      </p>
    </div>
  );
}

export function UsageSummaryPanel({ subscription, enabled = true }: UsageSummaryPanelProps) {
  const { t } = useTranslation("common");
  const usageQuery = useCompanyUsageStatus(subscription.company_id, enabled);
  const occupancyQuery = useCompanyResourceOccupancy(subscription.company_id, enabled);
  const metrics = (usageQuery.data?.metrics ?? []).filter((row) => row.unlimited || row.limit != null);
  const branches = occupancyQuery.data?.branches ?? null;

  return (
    <DashboardCard className="overflow-hidden">
      <div className="border-b border-border/60 p-5">
        <h2 className="font-semibold">{t("billing.detail.usageSummary")}</h2>
        <p className="mt-1 text-sm text-muted-foreground">{t("billing.detail.usageAssignedHint")}</p>
      </div>

      {usageQuery.error ? (
        <p className="p-4 text-sm text-destructive">{usageQuery.error.message}</p>
      ) : usageQuery.isLoading ? (
        <div className="space-y-3 p-5">
          <div className="h-16 animate-pulse rounded-xl bg-muted" />
          <div className="h-16 animate-pulse rounded-xl bg-muted" />
        </div>
      ) : metrics.length === 0 && !branches ? (
        <BillingEmptyState
          title={t("billing.detail.emptyStates.usageNoneRecorded")}
          description={t("billing.detail.emptyStates.usageNoneRecordedHint")}
          icon={Gauge}
        />
      ) : (
        <div className="grid gap-3 p-5 md:grid-cols-2">
          {metrics.map((row) => (
            <UsageMeter
              key={row.metric_code}
              label={t(`companies.usageMetrics.${row.metric_code}`, { defaultValue: row.metric_code })}
              used={Number(row.used) || 0}
              limit={row.limit}
              unlimited={row.unlimited}
              usedLabel={formatUsageQuantity(row.metric_code, Number(row.used) || 0)}
              limitLabel={row.limit == null ? null : formatUsageQuantity(row.metric_code, row.limit)}
              remainingLabel={t("companyWorkspace.overview.remaining")}
              formatRemaining={(value) => formatUsageQuantity(row.metric_code, value)}
            />
          ))}
          {branches ? (
            <UsageMeter
              label={t("companyWorkspace.subscription.resourceLimits.branches")}
              used={occupancyDisplayUsed(branches)}
              limit={branches.max_allowed}
              unlimited={Boolean(branches.is_unlimited || branches.max_allowed == null)}
              usedLabel={String(occupancyDisplayUsed(branches))}
              limitLabel={branches.max_allowed == null ? null : String(branches.max_allowed)}
              remainingLabel={t("companyWorkspace.overview.remaining")}
              formatRemaining={(value) => String(value)}
            />
          ) : null}
        </div>
      )}
    </DashboardCard>
  );
}
