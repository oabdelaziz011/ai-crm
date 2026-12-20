import { useTranslation } from "react-i18next";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { formatBillingCurrency, formatBillingDate } from "@/lib/billing/format";
import type { BillingInvoice, BillingInvoiceLineItem } from "@/lib/billing/types";

function snapshotText(snapshot: Record<string, unknown> | null | undefined, keys: string[]): string {
  if (!snapshot) return "";
  for (const key of keys) {
    const value = snapshot[key];
    if (typeof value === "string" && value.trim()) return value;
  }
  return "";
}

export function BillingInvoiceDetailDialog({
  invoice,
  open,
  onOpenChange,
}: {
  invoice: BillingInvoice | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation("common");
  const lines = (invoice?.line_items ?? []) as BillingInvoiceLineItem[];
  const companyName = snapshotText(invoice?.company_snapshot, ["name", "company_name", "legal_name"]);
  const legalName = snapshotText(invoice?.company_snapshot, ["legal_name", "name"]);
  const contact = snapshotText(invoice?.billing_contact_snapshot, ["email", "billing_email", "name", "contact_name"]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>{invoice?.invoice_number ?? t("billing.invoiceDetail.title")}</DialogTitle>
        </DialogHeader>
        {invoice ? (
          <div className="space-y-2 text-sm">
            <p>{t("billing.invoiceDetail.status")}: {t(`billing.invoiceStatus.${invoice.status}`)}</p>
            <p>{t("billing.invoiceDetail.company")}: {companyName || t("billing.invoiceDetail.unavailable")}</p>
            <p>{t("billing.invoiceDetail.legalName")}: {legalName || t("billing.invoiceDetail.unavailable")}</p>
            <p>{t("billing.invoiceDetail.contact")}: {contact || t("billing.invoiceDetail.unavailable")}</p>
            <p>{t("billing.invoiceDetail.period")}: {formatBillingDate(invoice.period_start)} – {formatBillingDate(invoice.period_end)}</p>
            <p>{t("billing.invoiceDetail.issuedAt")}: {formatBillingDate(invoice.issued_at, true)}</p>
            <p>{t("billing.invoiceDetail.paidAt")}: {formatBillingDate(invoice.paid_at, true)}</p>
            <div className="space-y-2 rounded-lg border border-border/70 p-3">
              {lines.length === 0 ? <p>{t("billing.invoiceDetail.noLines")}</p> : null}
              {lines.map((line, index) => (
                <div key={index} className="space-y-1">
                  <p className="font-medium">{line.package_name || line.description}</p>
                  {line.previous_package_name ? <p>{t("billing.invoiceDetail.previousPackage")}: {line.previous_package_name}</p> : null}
                  {line.billing_cycle ? <p>{t("billing.invoiceDetail.cycle")}: {line.billing_cycle}</p> : null}
                  <p>{t("billing.invoiceDetail.quantity")}: {line.quantity ?? 1}</p>
                  <p>{t("billing.invoiceDetail.unit")}: {formatBillingCurrency(Number(line.unit_amount ?? 0), invoice.currency)}</p>
                  {line.discount_amount ? <p>{t("billing.invoiceDetail.discount")}: {formatBillingCurrency(Number(line.discount_amount), invoice.currency)}</p> : null}
                  {line.payment_method ? <p>{t("billing.invoiceDetail.method")}: {line.payment_method}</p> : null}
                  {line.receipt_number ? <p>{t("billing.invoiceDetail.receipt")}: {line.receipt_number}</p> : null}
                </div>
              ))}
            </div>
            <p>{t("billing.invoiceDetail.subtotal")}: {formatBillingCurrency(invoice.subtotal_amount, invoice.currency)}</p>
            <p>{t("billing.invoiceDetail.tax")}: {formatBillingCurrency(invoice.tax_amount, invoice.currency)}</p>
            <p className="font-medium">{t("billing.invoiceDetail.total")}: {formatBillingCurrency(invoice.total_amount, invoice.currency)}</p>
            <p>{t("billing.invoiceDetail.currency")}: {invoice.currency}</p>
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
