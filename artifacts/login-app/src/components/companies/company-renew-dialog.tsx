import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useCommercialPackages } from "@/hooks/billing/use-commercial-packages";
import { useBillingPaymentOptions } from "@/hooks/billing/use-billing-payment-options";
import { useCompanyRenewalPreview, useRenewCompanySubscription } from "@/hooks/billing/use-company-renewal";
import { formatBillingDate, formatBillingSubscriptionCurrency } from "@/lib/billing/format";
import { translateBillingCycle } from "@/lib/billing/billing-display-i18n";
import { InvoiceDiscountFields } from "@/components/billing/invoice-discount-fields";
import { renewalChargeAmount } from "@/lib/billing/renewal-package-price";
import {
  resolveInvoicePaymentDiscount,
  type InvoiceDiscountInput,
} from "@/lib/billing/invoice-payment-discount";
import type { Company } from "@/lib/types";

type CompanyRenewDialogProps = {
  company: Company | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSuccess?: (invoiceNumber: string) => void;
  onError?: (message: string) => void;
};

export function CompanyRenewDialog({
  company,
  open,
  onOpenChange,
  onSuccess,
  onError,
}: CompanyRenewDialogProps) {
  const { t } = useTranslation("common");
  const packagesQuery = useCommercialPackages(open);
  const [planId, setPlanId] = useState("");
  const [cycle, setCycle] = useState<"monthly" | "yearly">("monthly");
  const [method, setMethod] = useState("manual");
  const [agreedAmount, setAgreedAmount] = useState("");
  const [discountKind, setDiscountKind] = useState<InvoiceDiscountInput["kind"]>("amount");
  const [discountValue, setDiscountValue] = useState("");
  const [idempotencyKey, setIdempotencyKey] = useState("");
  const preview = useCompanyRenewalPreview(company?.id ?? null, planId || null, cycle, open);
  const paymentOptions = useBillingPaymentOptions(company?.id ?? null, open);
  const renew = useRenewCompanySubscription();

  useEffect(() => {
    if (!open || !company) return;
    setPlanId("");
    setAgreedAmount("");
    setDiscountKind("amount");
    setDiscountValue("");
    setIdempotencyKey(crypto.randomUUID());
  }, [open, company]);

  useEffect(() => {
    if (!preview.data) return;
    if (!planId && preview.data.selected_plan_id) setPlanId(preview.data.selected_plan_id);
    if (preview.data.billing_cycle === "yearly" || preview.data.billing_cycle === "monthly") {
      setCycle(preview.data.billing_cycle);
    }
  }, [preview.data, planId]);

  useEffect(() => {
    const first = paymentOptions.data?.payment_methods?.[0]?.code;
    if (first) setMethod(first);
  }, [paymentOptions.data]);

  const packages = useMemo(
    () => (packagesQuery.data ?? []).filter((pkg) => pkg.is_active !== false),
    [packagesQuery.data],
  );
  const quote = preview.data?.quote;
  const requiresAgreed = Boolean(quote?.requires_agreed_amount);
  const planChanged = Boolean(planId && preview.data?.current_plan_id && planId !== preview.data.current_plan_id);
  const currency = quote?.currency ?? "USD";
  const payable = renewalChargeAmount({
    planChanged,
    requiresAgreedAmount: requiresAgreed,
    quotePayable: quote?.payable_amount == null ? null : Number(quote.payable_amount),
    enteredAmount: agreedAmount,
  }) ?? NaN;
  const discount = Number.isFinite(payable)
    ? resolveInvoicePaymentDiscount(payable, { kind: discountKind, value: discountValue })
    : null;
  const netPayable = discount && !discount.error ? discount.netAmount : payable;
  const taxRate = Number(quote?.tax_rate ?? 0);
  const taxAmount = Number.isFinite(netPayable) ? Math.round(netPayable * taxRate) / 100 : null;
  const total = Number.isFinite(netPayable) && taxAmount != null ? netPayable + taxAmount : null;
  const canPay =
    Boolean(planId) &&
    Number.isFinite(payable) &&
    payable > 0 &&
    !discount?.error &&
    !renew.isPending &&
    !preview.isLoading;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("companies.renew.title", { name: company?.name ?? "" })}</DialogTitle>
        </DialogHeader>
        <div className="space-y-3 text-sm">
          <p>{t("companies.renew.currentPackage")}: {preview.data?.current_plan_name || t("companies.table.dash")}</p>
          <p>
            {t("companies.renew.currentAgreedPrice")}:{" "}
            {preview.data?.current_payable_amount == null
              ? t("companies.table.dash")
              : formatBillingSubscriptionCurrency(Number(preview.data.current_payable_amount), currency)}
          </p>
          <p>{t("companies.renew.periodEnd")}: {formatBillingDate(preview.data?.current_period_end)}</p>
          <p>{t("companies.renew.status")}: {preview.data?.subscription_status || preview.data?.company_status || t("companies.table.dash")}</p>
          {preview.data?.administrative_suspension ? (
            <p className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2">
              {t("companies.renew.adminSuspendNote")}
            </p>
          ) : null}
          {preview.data && !preview.data.apply_immediately ? (
            <p className="text-muted-foreground">{t("companies.renew.nextPeriodNote")}</p>
          ) : (
            <p className="text-muted-foreground">{t("companies.renew.immediateNote")}</p>
          )}
          <label className="block space-y-1">
            <span>{t("companies.renew.nextPackage")}</span>
            <select
              className="w-full rounded-md border border-border bg-background px-3 py-2"
              value={planId}
              onChange={(event) => setPlanId(event.target.value)}
            >
              <option value="">{t("companies.renew.choosePackage")}</option>
              {packages.map((pkg) => (
                <option key={pkg.id} value={pkg.id}>
                  {pkg.display_name || pkg.name}
                </option>
              ))}
            </select>
          </label>
          <label className="block space-y-1">
            <span>{t("companies.renew.cycle")}</span>
            <select
              className="w-full rounded-md border border-border bg-background px-3 py-2"
              value={cycle}
              onChange={(event) => setCycle(event.target.value as "monthly" | "yearly")}
            >
              <option value="monthly">{translateBillingCycle(t, "monthly")}</option>
              <option value="yearly">{translateBillingCycle(t, "yearly")}</option>
            </select>
          </label>
          {requiresAgreed || planChanged ? (
            <label className="block space-y-1">
              <span>{planChanged ? t("companies.renew.newPackageAgreedAmount") : t("companies.renew.agreedAmount")}</span>
              <input
                className="w-full rounded-md border border-border bg-background px-3 py-2"
                inputMode="decimal"
                value={agreedAmount}
                onChange={(event) => setAgreedAmount(event.target.value)}
              />
              {planChanged ? (
                <span className="text-xs text-muted-foreground">{t("companies.renew.newPackagePriceNote")}</span>
              ) : null}
            </label>
          ) : null}
          <div className="rounded-lg border border-border/70 p-3">
            <p>{t("companies.commercial.catalogPrice")}: {quote?.list_amount == null ? t("companies.table.dash") : formatBillingSubscriptionCurrency(Number(quote.list_amount), currency)}</p>
            <p>{t("companies.renew.salePrice")}: {Number.isFinite(payable) ? formatBillingSubscriptionCurrency(payable, currency) : t("companies.renew.priceMissing")}</p>
            <p>{t("companies.renew.tax")}: {taxAmount == null ? t("companies.table.dash") : formatBillingSubscriptionCurrency(taxAmount, currency)} ({taxRate}%)</p>
            <p className="font-medium">{t("companies.renew.total")}: {total == null ? t("companies.table.dash") : formatBillingSubscriptionCurrency(total, currency)}</p>
          </div>
          <InvoiceDiscountFields
            kind={discountKind}
            value={discountValue}
            currency={currency}
            discountAmount={discount?.discountAmount ?? 0}
            netAmount={Number.isFinite(netPayable) ? netPayable : null}
            error={discount?.error ? t("billing.paymentDiscount.invalid") : null}
            onKindChange={setDiscountKind}
            onValueChange={setDiscountValue}
          />
          <label className="block space-y-1">
            <span>{t("companies.renew.paymentMethod")}</span>
            <select
              className="w-full rounded-md border border-border bg-background px-3 py-2"
              value={method}
              onChange={(event) => setMethod(event.target.value)}
            >
              {(paymentOptions.data?.payment_methods ?? [{ code: "manual", display_name: "Manual", category: null }]).map((item) => (
                <option key={item.code} value={item.code}>{item.display_name}</option>
              ))}
            </select>
          </label>
          {preview.error ? <p className="text-destructive">{preview.error.message}</p> : null}
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            {t("companies.renew.cancel")}
          </Button>
          <Button
            type="button"
            disabled={!canPay || !company}
            onClick={() => {
              if (!company || !planId) return;
              renew.mutate(
                {
                  companyId: company.id,
                  planId,
                  billingCycle: cycle,
                  amount: payable,
                  paymentMethodCode: method,
                  idempotencyKey,
                  discountAmount: discount?.discountPercent == null ? discount?.discountAmount ?? 0 : 0,
                  discountPercent: discount?.discountPercent ?? null,
                },
                {
                  onSuccess: (result) => {
                    onOpenChange(false);
                    onSuccess?.(String(result.invoice_number ?? ""));
                  },
                  onError: (error) => onError?.(error.message),
                },
              );
            }}
          >
            {t("companies.renew.confirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
