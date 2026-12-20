import { useTranslation } from "react-i18next";
import { InvoiceHistoryPanel } from "@/components/billing/panels/invoice-history-panel";
import { useAuth } from "@/context/auth-context";
import { useCompanyWorkspace } from "@/context/company-workspace-context";

export function CompanyInvoicesTab() {
  const { t } = useTranslation("common");
  const { company } = useAuth();
  const { bundle, permissions } = useCompanyWorkspace();
  const companyId = company?.id ?? bundle?.companyId ?? null;

  if (!permissions.canSubscription || !companyId) {
    return (
      <div className="rounded-2xl border border-border bg-background p-8 text-center text-sm text-muted-foreground">
        {t("companyWorkspace.subscription.ownerOnly")}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-base font-semibold tracking-tight">{t("companyWorkspace.invoices.title")}</h2>
        <p className="mt-1 text-sm text-muted-foreground">{t("companyWorkspace.invoices.subtitle")}</p>
      </div>
      <InvoiceHistoryPanel companyId={companyId} enabled={permissions.canSubscription} audience="company" />
    </div>
  );
}
