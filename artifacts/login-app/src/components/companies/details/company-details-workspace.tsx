import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { formatCompanyLocation } from "@/components/companies/company-onboarding-wizard";
import { useCompanyEntitlements } from "@/hooks/billing/use-company-entitlements";
import { useCompanyResourceOccupancy } from "@/hooks/billing/use-company-resource-occupancy";
import {
  translateBillingCycle,
  translateSubscriptionStatus,
} from "@/lib/billing/billing-display-i18n";
import type { BillingSubscriptionStatus } from "@/lib/billing/types";
import {
  companyAccessReason,
  companyInternalFlag,
} from "@/lib/companies/company-access-state";
import { occupancyDisplayRow, occupancyRatioLabel } from "@/lib/companies/company-occupancy-display";
import { resolveCompanyApprovalStatus } from "@/lib/companies/company-list-filters";
import {
  visibleCompanyRowActions,
  type CompanyRowActionCapabilities,
  type CompanyRowActionId,
} from "@/lib/companies/company-row-actions";
import { companyPackageDisplaySource } from "@/lib/companies/company-table-query";
import { resolveGeoDisplayLabel } from "@/lib/companies/geo";
import type { Company } from "@/lib/types";
import { companyHostname } from "@/lib/platform/company-subdomain";
import { enterCompanyWorkspace } from "@/lib/platform/platform-admin-context";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import { CompanyUsageStatusPanel } from "@/components/companies/company-usage-status-panel";
import { InvoiceHistoryPanel } from "@/components/billing/panels/invoice-history-panel";
import { useCompanyPayablePreview } from "@/hooks/companies/use-company-commercial-terms";
import { CompanyCommercialRequestsPanel } from "@/components/companies/company-commercial-requests-panel";
import { formatBillingSubscriptionCurrency } from "@/lib/billing/format";
import { readPayableNumber } from "@/lib/billing/invoice-payment-discount";

type CompanyDetailsWorkspaceProps = {
  company: Company;
  capabilities: CompanyRowActionCapabilities;
  onAction: (id: CompanyRowActionId) => void;
};

function billingProfile(company: Company) {
  const profile = company.billing_profile;
  return Array.isArray(profile) ? profile[0] ?? null : profile ?? null;
}

function primaryBranch(company: Company) {
  const branch = company.primary_branch;
  return Array.isArray(branch) ? branch[0] ?? null : branch ?? null;
}

function Field({ label, value, ltr = false }: { label: string; value: string; ltr?: boolean }) {
  return (
    <div className="min-w-0 text-start">
      <p className="text-[11px] font-medium text-muted-foreground">{label}</p>
      <p className="mt-0.5 truncate text-start text-sm font-medium text-foreground">
        {/* Keep LTR content readable without pulling the value away from the RTL caption. */}
        {ltr ? <bdi dir="ltr">{value}</bdi> : value}
      </p>
    </div>
  );
}

function translateCompanyType(
  t: (key: string, options?: { defaultValue?: string }) => string,
  company: Company,
  dash: string,
): string {
  const businessType = company.business_type?.trim();
  if (businessType) {
    return t(`companyOnboarding.businessTypes.${businessType}`, {
      defaultValue: businessType,
    });
  }
  const companyType = company.company_type?.trim();
  if (!companyType || companyType === "tenant" || companyType === "platform") {
    return dash;
  }
  return t(`companyOnboarding.businessTypes.${companyType}`, {
    defaultValue: companyType,
  });
}

export function CompanyDetailsWorkspace({
  company,
  capabilities,
  onAction,
}: CompanyDetailsWorkspaceProps) {
  const { t, i18n } = useTranslation("common");
  const { toast } = useToast();
  const subdomain = company.subdomain?.trim() ?? "";
  const loginUrl = subdomain ? `https://${companyHostname(subdomain)}` : "";
  const domainStatus = !subdomain || company.subdomain_status === "unprovisioned"
    ? t("platformAdmin.domainUnprovisioned", { defaultValue: "Domain not provisioned" })
    : t("platformAdmin.domainAssigned", {
        defaultValue: "Assigned. DNS and TLS are verified separately before this URL is treated as live.",
      });
  const occupancyQuery = useCompanyResourceOccupancy(company.id, true);
  const entitlementsQuery = useCompanyEntitlements(company.id, true);
  const payableQuery = useCompanyPayablePreview(company.id, true);
  const users = occupancyDisplayRow(occupancyQuery.data?.users);
  const branches = occupancyDisplayRow(occupancyQuery.data?.branches);
  const pkg = companyPackageDisplaySource(company);
  const approval = resolveCompanyApprovalStatus(company);
  const flag = companyInternalFlag(company);
  const reason = companyAccessReason(company);
  const billing = billingProfile(company);
  const branch = primaryBranch(company);
  const dash = t("companies.table.dash");
  const unlimited = t("companies.details.unlimited");
  const actions = visibleCompanyRowActions(company, capabilities).filter((action) => action.id !== "view");
  const commercialFeatures = (entitlementsQuery.data ?? []).filter((row) => row.enabled);
  const language = i18n.language ?? "en";

  function formatDate(value: string | null | undefined) {
    if (!value) return dash;
    return new Date(value).toLocaleDateString(language.startsWith("ar") ? "ar" : "en");
  }

  const packageLabel = pkg.key
    ? t(`companies.packages.${pkg.key}`, { defaultValue: pkg.rawLabel || dash })
    : t("companies.packages.none");

  const countryLabel =
    resolveGeoDisplayLabel(branch?.country, language) ?? dash;
  const cityLabel =
    resolveGeoDisplayLabel(branch?.city, language, { countryValue: branch?.country }) ?? dash;
  const addressLabel =
    branch?.address_line1?.trim() ||
    billing?.address?.trim() ||
    formatCompanyLocation(company, language) ||
    dash;

  const subscriptionStatusLabel = company.subscription_status
    ? translateSubscriptionStatus(t, company.subscription_status as BillingSubscriptionStatus)
    : dash;
  const billingCycleLabel = company.billing_cycle
    ? translateBillingCycle(t, company.billing_cycle)
    : dash;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="shrink-0 border-b border-border px-6 py-4">
        <p className="text-start text-xs font-medium text-muted-foreground">
          {t("companies.details.eyebrow")}
        </p>
        <div className="mt-1 flex flex-wrap items-start justify-between gap-3">
          <h2 className="text-start text-xl font-semibold tracking-tight">{company.name}</h2>
          <div className="flex flex-wrap gap-2">
            {actions.map((action) => (
              <Button
                key={action.id}
                type="button"
                size="sm"
                variant={
                  action.id === "suspend" || action.id === "reject" || action.id === "delete"
                    ? "destructive"
                    : "outline"
                }
                className="rounded-lg"
                onClick={() => onAction(action.id)}
              >
                {t(`companies.actions.${action.id}`)}
              </Button>
            ))}
          </div>
        </div>
        {flag ? (
          <div className="mt-3 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-start text-sm text-destructive">
            <p className="font-semibold">
              {flag === "suspended" ? t("companies.flags.suspended") : t("companies.flags.rejected")}
            </p>
            {reason ? (
              <p className="mt-1 text-destructive/90">
                {t("companies.flags.reason")}: {reason}
              </p>
            ) : null}
          </div>
        ) : null}
      </header>

      <div className="min-h-0 flex-1 space-y-8 overflow-y-auto px-6 py-5">
        <section className="space-y-3 rounded-xl border border-border/70 p-4">
          <h3 className="text-start text-sm font-semibold">
            {t("platformAdmin.loginUrl", { defaultValue: "Company login URL" })}
          </h3>
          <p className="text-sm text-muted-foreground">{domainStatus}</p>
          {loginUrl ? (
            <>
              <p className="break-all text-sm font-medium" dir="ltr">{loginUrl}</p>
              <p className="text-xs text-muted-foreground" dir="ltr">{subdomain}.valueor.org</p>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    void navigator.clipboard.writeText(loginUrl).then(
                      () => toast({ title: t("platformAdmin.loginUrlCopied", { defaultValue: "Login URL copied" }), description: loginUrl }),
                      () => toast({ title: t("platformAdmin.loginUrlCopyFailed", { defaultValue: "Could not copy login URL" }), variant: "destructive" }),
                    );
                  }}
                >
                  {t("platformAdmin.copyLoginUrl", { defaultValue: "Copy login URL" })}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    void enterCompanyWorkspace({
                      companyId: company.id,
                      companyName: company.name,
                      subdomain,
                      subdomainStatus: company.subdomain_status,
                      status: company.status,
                      approvalStatus: company.approval_status,
                    }).catch((error: unknown) => {
                      const reason = error instanceof Error ? error.message : "forbidden";
                      toast({
                        title: t("platformAdmin.deniedTitle"),
                        description: t(`platformAdmin.openBlocked.${reason}`, {
                          defaultValue: t("platformAdmin.forbidden"),
                        }),
                        variant: "destructive",
                      });
                    });
                  }}
                >
                  {t("platformAdmin.openCompanyUrl", { defaultValue: "Open company" })}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  onClick={() => {
                    void enterCompanyWorkspace({
                      companyId: company.id,
                      companyName: company.name,
                      subdomain,
                      subdomainStatus: company.subdomain_status,
                      status: company.status,
                      approvalStatus: company.approval_status,
                    }).catch((error: unknown) => {
                      const reason = error instanceof Error ? error.message : "forbidden";
                      toast({
                        title: t("platformAdmin.deniedTitle"),
                        description: t(`platformAdmin.openBlocked.${reason}`, {
                          defaultValue: t("platformAdmin.forbidden"),
                        }),
                        variant: "destructive",
                      });
                    });
                  }}
                >
                  {t("platformAdmin.openCompany", { defaultValue: "Open company workspace" })}
                </Button>
              </div>
            </>
          ) : (
            <p className="text-sm text-muted-foreground">
              {t("platformAdmin.domainUnprovisioned", { defaultValue: "Domain not provisioned" })}
            </p>
          )}
        </section>
        <section className="space-y-3">
          <h3 className="text-start text-sm font-semibold">{t("companies.details.overview")}</h3>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Field label={t("companies.table.name")} value={company.name} />
            <Field label={t("companies.details.legalName")} value={billing?.legal_name || dash} />
            <Field
              label={t("companies.details.companyType")}
              value={translateCompanyType(t, company, dash)}
            />
            <Field
              label={t("companies.details.operationalStatus")}
              value={t(`companies.displayStatus.${company.status === "Trial" ? "trial" : company.status === "Suspended" ? "suspended" : "active"}`)}
            />
            <Field
              label={t("companies.details.approvalStatus")}
              value={t(`companies.approval.status.${approval}`)}
            />
            <Field
              label={t("companies.details.acquisitionSource")}
              value={
                company.acquisition_source
                  ? t(`companyOnboarding.acquisitionSources.${company.acquisition_source}`, {
                      defaultValue: company.acquisition_source,
                    })
                  : dash
              }
            />
            {company.acquisition_source === "social_media" && company.acquisition_source_detail ? (
              <Field
                label={t("companies.details.acquisitionPlatform")}
                value={
                  ["facebook", "instagram", "x", "tiktok", "youtube"].includes(
                    company.acquisition_source_detail,
                  )
                    ? t(
                        `companyOnboarding.acquisitionSocialPlatforms.${company.acquisition_source_detail}`,
                      )
                    : company.acquisition_source_detail
                }
              />
            ) : null}
            {company.acquisition_source === "advertisement" && company.acquisition_source_detail ? (
              <Field
                label={t("companies.details.acquisitionPlatform")}
                value={
                  [
                    "facebook",
                    "instagram",
                    "linkedin",
                    "google",
                    "youtube",
                    "x",
                    "tiktok",
                  ].includes(company.acquisition_source_detail)
                    ? t(
                        `companyOnboarding.acquisitionAdPlacements.${company.acquisition_source_detail}`,
                        { defaultValue: company.acquisition_source_detail },
                      )
                    : company.acquisition_source_detail
                }
              />
            ) : null}
            {company.acquisition_source === "other" ? (
              <Field
                label={t("companies.details.acquisitionSourceDetail")}
                value={company.acquisition_source_detail?.trim() || dash}
              />
            ) : null}
            <Field label={t("companies.table.plan")} value={packageLabel} />
            <Field label={t("companies.details.subscriptionStatus")} value={subscriptionStatusLabel} />
            <Field label={t("companies.details.billingCycle")} value={billingCycleLabel} />
            <Field label={t("companies.details.subscriptionExpires")} value={formatDate(company.subscription_expires_at)} />
            {company.status === "Trial" || company.subscription_status === "trialing" ? (
              <Field label={t("companies.details.trialEnds")} value={formatDate(company.subscription_expires_at)} />
            ) : null}
            <Field label={t("companies.table.created")} value={formatDate(company.created_at)} />
            <Field label={t("companies.table.updated")} value={formatDate(company.updated_at)} />
          </div>
        </section>

        <section className="space-y-3">
          <h3 className="text-start text-sm font-semibold">{t("companies.details.contact")}</h3>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Field label={t("companies.table.email")} value={company.contact_email || dash} ltr />
            <Field label={t("companies.table.phone")} value={company.contact_phone || dash} ltr />
            <Field label={t("companies.table.owner")} value={company.contact_person || dash} />
            <Field label={t("companies.details.country")} value={countryLabel} />
            <Field label={t("companies.details.city")} value={cityLabel} />
            <Field label={t("companies.details.address")} value={addressLabel} />
            <Field label={t("companies.details.taxId")} value={billing?.tax_id || dash} />
            <Field
              label={t("companies.details.registration")}
              value={billing?.commercial_registration || dash}
            />
          </div>
        </section>

        <section className="space-y-3">
          <h3 className="text-start text-sm font-semibold">{t("companies.details.resources")}</h3>
          <div className="overflow-x-auto rounded-lg border border-border">
            <table className="w-full min-w-[520px] text-sm">
              <thead className="bg-muted/40 text-xs text-muted-foreground">
                <tr>
                  <th className="px-3 py-2 text-start font-medium">{t("companies.details.resource")}</th>
                  <th className="px-3 py-2 text-start font-medium">{t("companies.details.current")}</th>
                  <th className="px-3 py-2 text-start font-medium">{t("companies.details.limit")}</th>
                  <th className="px-3 py-2 text-start font-medium">{t("companies.details.remaining")}</th>
                  <th className="px-3 py-2 text-start font-medium">{t("companies.details.state")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {[
                  { key: "users", row: users, label: t("companies.details.users") },
                  { key: "branches", row: branches, label: t("companies.details.branches") },
                ].map((item) => (
                  <tr key={item.key}>
                    <td className="px-3 py-2 text-start font-medium">{item.label}</td>
                    <td className="px-3 py-2 text-start tabular-nums">{item.row.used}</td>
                    <td className="px-3 py-2 text-start tabular-nums">{item.row.unlimited ? unlimited : item.row.limit}</td>
                    <td className="px-3 py-2 text-start tabular-nums">
                      {item.row.unlimited ? unlimited : item.row.remaining}
                    </td>
                    <td className={cn("px-3 py-2 text-start", item.row.overLimit && "font-semibold text-destructive")}>
                      {item.row.overLimit
                        ? t("companies.details.overLimit")
                        : occupancyRatioLabel(item.row, unlimited)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <CompanyUsageStatusPanel
          companyId={company.id}
          showCost
          canTopUp={capabilities.canCommercial}
        />

        <section className="space-y-3">
          <h3 className="text-start text-sm font-semibold">{t("companies.details.commercial")}</h3>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <Field label={t("companies.table.plan")} value={packageLabel} />
            <Field label={t("companies.details.subscriptionStatus")} value={subscriptionStatusLabel} />
            <Field
              label={t("companies.commercial.catalogPrice")}
              value={formatBillingSubscriptionCurrency(
                readPayableNumber(payableQuery.data?.list_amount),
                typeof payableQuery.data?.currency === "string" ? payableQuery.data.currency : null,
              )}
            />
            <Field
              label={t("companies.commercial.agreedPrice")}
              value={formatBillingSubscriptionCurrency(
                readPayableNumber(payableQuery.data?.payable_amount),
                typeof payableQuery.data?.currency === "string" ? payableQuery.data.currency : null,
              )}
            />
            <Field
              label={t("companies.details.trial")}
              value={
                company.status === "Trial" || company.subscription_status === "trialing"
                  ? t("companies.details.yes")
                  : t("companies.details.no")
              }
            />
          </div>
          <div className="flex flex-wrap gap-2">
            {commercialFeatures.length === 0 ? (
              <p className="text-start text-sm text-muted-foreground">{t("companies.details.noCommercialFeatures")}</p>
            ) : (
              commercialFeatures.slice(0, 24).map((row) => (
                <span key={row.feature_code} className="rounded-full border border-border px-2.5 py-1 text-xs">
                  {row.label || row.feature_code}
                </span>
              ))
            )}
          </div>
        </section>

        <section className="space-y-3">
          <CompanyCommercialRequestsPanel companyId={company.id} />
        </section>

        <section className="space-y-3">
          <h3 className="text-start text-sm font-semibold">{t("companyWorkspace.tabs.invoices")}</h3>
          <InvoiceHistoryPanel companyId={company.id} audience="platform" />
        </section>
      </div>
    </div>
  );
}
