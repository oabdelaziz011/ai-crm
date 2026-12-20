import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/hooks/use-toast";
import {
  useCompanyCommercialTerms,
  useCompanyUsageLimitOverrides,
  useUpsertCompanyCommercialTerms,
  useUpsertCompanyUsageLimitOverrides,
} from "@/hooks/companies/use-company-commercial-terms";
import { useCompanyUsageStatus, useInvalidateCompanyUsage } from "@/hooks/billing/use-company-usage-status";
import {
  estimateLimitCostUsd,
  formatLimitCostUsd,
  formatUsageQuantity,
} from "@/lib/billing/package-usage-limits";
import { cn } from "@/lib/utils";

export function CompanyUsageStatusPanel({
  companyId,
  showCost,
  canTopUp,
}: {
  companyId: string;
  showCost: boolean;
  canTopUp: boolean;
}) {
  const { t } = useTranslation("common");
  const { toast } = useToast();
  const statusQuery = useCompanyUsageStatus(companyId, true);
  const overridesQuery = useCompanyUsageLimitOverrides(companyId, canTopUp);
  const termsQuery = useCompanyCommercialTerms(companyId, canTopUp);
  const upsertLimits = useUpsertCompanyUsageLimitOverrides();
  const upsertTerms = useUpsertCompanyCommercialTerms();
  const invalidateUsage = useInvalidateCompanyUsage();
  const [metricCode, setMetricCode] = useState("ai_tokens");
  const [quantity, setQuantity] = useState("");
  const [extraPrice, setExtraPrice] = useState("");

  const metrics = statusQuery.data?.metrics ?? [];
  const model = statusQuery.data?.model ?? null;

  const selected = useMemo(
    () => metrics.find((row) => row.metric_code === metricCode) ?? metrics[0] ?? null,
    [metricCode, metrics],
  );

  async function saveTopUp() {
    if (!selected) return;
    const nextQuantity = Number(quantity);
    if (!Number.isFinite(nextQuantity) || nextQuantity < 0) {
      toast({ title: t("companies.details.topUpQuantityInvalid"), variant: "destructive" });
      return;
    }
    const existing = (overridesQuery.data ?? []).find((row) => row.metric_code === selected.metric_code);
    const rows = [
      {
        metric_code: selected.metric_code,
        included_quantity: nextQuantity,
        is_unlimited: false,
        overage_allowed: false,
        overage_unit_size: existing?.overage_unit_size ?? null,
        overage_unit_price: existing?.overage_unit_price ?? null,
      },
    ];
    try {
      await upsertLimits.mutateAsync({ companyId, rows });
      const price = extraPrice.trim() === "" ? null : Number(extraPrice);
      if (price != null && Number.isFinite(price) && price >= 0) {
        const terms = termsQuery.data;
        await upsertTerms.mutateAsync({
          companyId,
          pricingSource: "custom",
          discountPercent: terms?.discount_percent ?? 0,
          customPriceMonthly: price,
          customPriceYearly: terms?.custom_price_yearly ?? null,
          notes: terms?.notes ?? null,
          subscriptionBillingCurrency: terms?.subscription_billing_currency ?? null,
        });
      }
      invalidateUsage(companyId);
      toast({ title: t("companies.details.topUpSaved") });
    } catch (error) {
      toast({
        title: t("companies.details.topUpFailed"),
        description: error instanceof Error ? error.message : undefined,
        variant: "destructive",
      });
    }
  }

  return (
    <section className="space-y-3">
      <h3 className="text-start text-sm font-semibold">{t("companies.details.usageTitle")}</h3>
      {statusQuery.isError ? (
        <p className="text-sm text-destructive">{t("companies.details.usageLoadFailed")}</p>
      ) : null}
      <div className="overflow-x-auto rounded-lg border border-border">
        <table className="w-full min-w-[640px] text-sm">
          <thead className="bg-muted/40 text-xs text-muted-foreground">
            <tr>
              <th className="px-3 py-2 text-start font-medium">{t("companies.approval.wizard.metric")}</th>
              <th className="px-3 py-2 text-start font-medium">{t("companies.details.current")}</th>
              <th className="px-3 py-2 text-start font-medium">{t("companies.details.limit")}</th>
              <th className="px-3 py-2 text-start font-medium">{t("companies.details.usagePercent")}</th>
              {showCost ? (
                <th className="px-3 py-2 text-start font-medium">{t("companies.approval.limitCost")}</th>
              ) : null}
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {metrics.map((row) => {
              const percent = row.percent;
              const alert = percent != null && percent >= 70;
              const cost = estimateLimitCostUsd({
                metricCode: row.metric_code,
                includedQuantity: row.limit,
                model,
              });
              return (
                <tr key={row.metric_code}>
                  <td className="px-3 py-2 text-start font-medium">
                    {t(`companies.usageMetrics.${row.metric_code}`, { defaultValue: row.metric_code })}
                  </td>
                  <td className="px-3 py-2 text-start tabular-nums">{formatUsageQuantity(row.metric_code, Number(row.used))}</td>
                  <td className="px-3 py-2 text-start tabular-nums">
                    {row.unlimited ? t("companies.details.unlimited") : formatUsageQuantity(row.metric_code, row.limit)}
                  </td>
                  <td className={cn("px-3 py-2 text-start tabular-nums", alert && "font-semibold text-destructive")}>
                    {percent == null ? "—" : `${percent}%`}
                  </td>
                  {showCost ? (
                    <td className="px-3 py-2 text-start">
                      {cost.kind === "amount"
                        ? formatLimitCostUsd(cost)
                        : cost.kind === "zero"
                          ? t("companies.approval.limitCostZero")
                          : t("companies.approval.limitCostUnknown")}
                    </td>
                  ) : null}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {canTopUp ? (
        <div className="space-y-3 rounded-lg border border-border p-3">
          <p className="text-sm font-medium">{t("companies.details.topUpTitle")}</p>
          <p className="text-xs text-muted-foreground">{t("companies.details.topUpHint")}</p>
          <div className="flex flex-wrap items-end gap-3">
            <div className="space-y-1">
              <Label>{t("companies.approval.wizard.metric")}</Label>
              <select
                className="h-8 rounded-md border border-input bg-background px-2 text-sm"
                value={selected?.metric_code ?? metricCode}
                onChange={(event) => setMetricCode(event.target.value)}
              >
                {metrics.map((row) => (
                  <option key={row.metric_code} value={row.metric_code}>
                    {t(`companies.usageMetrics.${row.metric_code}`, { defaultValue: row.metric_code })}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <Label>{t("companies.details.topUpQuantity")}</Label>
              <Input
                type="number"
                min={0}
                className="h-8 w-32"
                value={quantity}
                onChange={(event) => setQuantity(event.target.value)}
              />
            </div>
            <div className="space-y-1">
              <Label>{t("companies.details.topUpPrice")}</Label>
              <Input
                type="number"
                min={0}
                className="h-8 w-32"
                value={extraPrice}
                onChange={(event) => setExtraPrice(event.target.value)}
              />
            </div>
            <Button type="button" size="sm" disabled={upsertLimits.isPending} onClick={() => void saveTopUp()}>
              {t("companies.details.topUpSave")}
            </Button>
          </div>
        </div>
      ) : null}
    </section>
  );
}
