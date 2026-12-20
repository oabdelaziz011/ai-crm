import { useTranslation } from "react-i18next";
import { Input } from "@/components/ui/input";
import { formatBillingSubscriptionCurrency } from "@/lib/billing/format";
import type { InvoiceDiscountInput } from "@/lib/billing/invoice-payment-discount";

type InvoiceDiscountFieldsProps = {
  kind: InvoiceDiscountInput["kind"];
  value: string;
  currency: string | null;
  discountAmount: number;
  netAmount: number | null;
  error: string | null;
  onKindChange: (kind: InvoiceDiscountInput["kind"]) => void;
  onValueChange: (value: string) => void;
};

export function InvoiceDiscountFields({
  kind,
  value,
  currency,
  discountAmount,
  netAmount,
  error,
  onKindChange,
  onValueChange,
}: InvoiceDiscountFieldsProps) {
  const { t } = useTranslation("common");
  return (
    <div className="space-y-2 rounded-lg border border-border/70 p-3">
      <p className="text-sm font-medium">{t("billing.paymentDiscount.title")}</p>
      <p className="text-xs text-muted-foreground">{t("billing.paymentDiscount.hint")}</p>
      <div className="flex flex-wrap gap-2">
        <select
          className="rounded-md border border-border bg-background px-3 py-2 text-sm"
          value={kind}
          onChange={(event) => onKindChange(event.target.value as InvoiceDiscountInput["kind"])}
        >
          <option value="amount">{t("billing.paymentDiscount.amount")}</option>
          <option value="percent">{t("billing.paymentDiscount.percent")}</option>
        </select>
        <Input
          className="h-9 w-32"
          inputMode="decimal"
          value={value}
          onChange={(event) => onValueChange(event.target.value)}
          placeholder={kind === "percent" ? "0" : "0.00"}
        />
      </div>
      {discountAmount > 0 ? (
        <p className="text-sm">
          {t("billing.paymentDiscount.applied")}: {formatBillingSubscriptionCurrency(discountAmount, currency)}
        </p>
      ) : null}
      {netAmount != null ? (
        <p className="text-sm font-medium">
          {t("billing.paymentDiscount.net")}: {formatBillingSubscriptionCurrency(netAmount, currency)}
        </p>
      ) : null}
      {error ? <p className="text-sm text-destructive">{error}</p> : null}
    </div>
  );
}
