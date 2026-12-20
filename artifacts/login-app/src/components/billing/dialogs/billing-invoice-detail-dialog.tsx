import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { formatBillingDate, formatBillingSubscriptionCurrency } from "@/lib/billing/format";
import type { BillingInvoice, BillingInvoiceLineItem } from "@/lib/billing/types";

function snapshotText(snapshot: Record<string, unknown> | null | undefined, keys: string[]): string {
  if (!snapshot) return "";
  for (const key of keys) {
    const value = snapshot[key];
    if (typeof value === "string" && value.trim()) return value;
  }
  return "";
}

function money(amount: number | null | undefined, currency: string | null | undefined) {
  return formatBillingSubscriptionCurrency(amount ?? null, currency);
}

export function BillingInvoiceDetailDialog({
  invoice,
  open,
  onOpenChange,
  audience = "company",
}: {
  invoice: BillingInvoice | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  audience?: "company" | "platform";
}) {
  const { t } = useTranslation("common");
  const lines = (invoice?.line_items ?? []) as BillingInvoiceLineItem[];
  const companyName = snapshotText(invoice?.company_snapshot, ["name", "company_name", "legal_name"]);
  const legalName = snapshotText(invoice?.company_snapshot, ["legal_name", "name"]);
  const contact = snapshotText(invoice?.billing_contact_snapshot, ["email", "billing_email", "name", "contact_name"]);
  const platformCopy = audience === "platform";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl print:max-w-none print:border-0 print:shadow-none">
        <DialogHeader className="print:hidden">
          <DialogTitle>{invoice?.invoice_number ?? t("billing.invoiceDetail.title")}</DialogTitle>
        </DialogHeader>
        {invoice ? (
          <div id="billing-invoice-print" className="space-y-5 text-sm">
            <style>{`@media print { body * { visibility: hidden; } #billing-invoice-print, #billing-invoice-print * { visibility: visible; } #billing-invoice-print { position: absolute; inset: 0; padding: 24px; background: white; color: black; } }`}</style>
            <div className="flex items-start justify-between gap-4 border-b border-border pb-4">
              <div>
                <p className="text-xs uppercase tracking-wide text-muted-foreground">ValueOR</p>
                <h2 className="text-xl font-semibold">{t("billing.invoiceDetail.title")}</h2>
                <p className="mt-1 font-medium">{invoice.invoice_number}</p>
              </div>
              <div className="text-end">
                <p>{t("billing.invoiceDetail.status")}: {t(`billing.invoiceStatus.${invoice.status}`)}</p>
                <p>{t("billing.invoiceDetail.issuedAt")}: {formatBillingDate(invoice.issued_at, true)}</p>
                <p>{t("billing.invoiceDetail.paidAt")}: {formatBillingDate(invoice.paid_at, true)}</p>
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <p className="text-xs text-muted-foreground">{t("billing.invoiceDetail.company")}</p>
                <p className="font-medium">{companyName || t("billing.invoiceDetail.unavailable")}</p>
                <p>{legalName || t("billing.invoiceDetail.unavailable")}</p>
              </div>
              <div>
                <p className="text-xs text-muted-foreground">{t("billing.invoiceDetail.contact")}</p>
                <p>{contact || t("billing.invoiceDetail.unavailable")}</p>
                <p className="mt-2 text-xs text-muted-foreground">{t("billing.invoiceDetail.period")}</p>
                <p>{formatBillingDate(invoice.period_start)} – {formatBillingDate(invoice.period_end)}</p>
              </div>
            </div>

            <div className="overflow-hidden rounded-lg border border-border">
              <table className="w-full text-sm">
                <thead className="bg-muted/40 text-xs text-muted-foreground">
                  <tr>
                    <th className="px-3 py-2 text-start font-medium">{t("billing.invoiceDetail.description")}</th>
                    <th className="px-3 py-2 text-start font-medium">{t("billing.invoiceDetail.quantity")}</th>
                    <th className="px-3 py-2 text-start font-medium">{t("billing.invoiceDetail.agreedPrice")}</th>
                    {platformCopy ? (
                      <th className="px-3 py-2 text-start font-medium">{t("billing.invoiceDetail.catalogPrice")}</th>
                    ) : null}
                    <th className="px-3 py-2 text-start font-medium">{t("billing.invoiceDetail.discount")}</th>
                  </tr>
                </thead>
                <tbody>
                  {lines.length === 0 ? (
                    <tr>
                      <td className="px-3 py-3" colSpan={platformCopy ? 5 : 4}>{t("billing.invoiceDetail.noLines")}</td>
                    </tr>
                  ) : (
                    lines.map((line, index) => (
                      <tr key={index} className="border-t border-border/70">
                        <td className="px-3 py-2">
                          <p className="font-medium">{line.package_name || line.description}</p>
                          {line.billing_cycle ? <p className="text-xs text-muted-foreground">{line.billing_cycle}</p> : null}
                          {platformCopy && line.previous_package_name ? (
                            <p className="text-xs text-muted-foreground">
                              {t("billing.invoiceDetail.previousPackage")}: {line.previous_package_name}
                            </p>
                          ) : null}
                        </td>
                        <td className="px-3 py-2">{line.quantity ?? 1}</td>
                        <td className="px-3 py-2">{money(Number(line.agreed_amount ?? line.unit_amount ?? 0), invoice.currency)}</td>
                        {platformCopy ? (
                          <td className="px-3 py-2">{money(line.list_amount == null ? null : Number(line.list_amount), invoice.currency)}</td>
                        ) : null}
                        <td className="px-3 py-2">{money(Number(line.discount_amount ?? 0), invoice.currency)}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            <div className="ms-auto w-full max-w-xs space-y-1">
              <p className="flex justify-between gap-4"><span>{t("billing.invoiceDetail.subtotal")}</span><span>{money(invoice.subtotal_amount, invoice.currency)}</span></p>
              <p className="flex justify-between gap-4"><span>{t("billing.invoiceDetail.tax")}</span><span>{money(invoice.tax_amount, invoice.currency)}</span></p>
              <p className="flex justify-between gap-4 font-semibold"><span>{t("billing.invoiceDetail.total")}</span><span>{money(invoice.total_amount, invoice.currency)}</span></p>
              <p className="flex justify-between gap-4 text-muted-foreground"><span>{t("billing.invoiceDetail.currency")}</span><span>{invoice.currency}</span></p>
              {lines[0]?.receipt_number ? (
                <p className="flex justify-between gap-4"><span>{t("billing.invoiceDetail.receipt")}</span><span>{lines[0].receipt_number}</span></p>
              ) : null}
              {lines[0]?.payment_method ? (
                <p className="flex justify-between gap-4"><span>{t("billing.invoiceDetail.method")}</span><span>{lines[0].payment_method}</span></p>
              ) : null}
            </div>

            <div className="flex justify-end print:hidden">
              <Button type="button" onClick={() => window.print()}>
                {t("billing.invoiceDetail.print")}
              </Button>
            </div>
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
