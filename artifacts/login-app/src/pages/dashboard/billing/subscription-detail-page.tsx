import { useEffect, useMemo, useState } from "react";
import { useRoute } from "wouter";
import { ArrowLeft } from "lucide-react";
import { Link } from "wouter";
import { useTranslation } from "react-i18next";
import { BillingAssignPlanDialog } from "@/components/billing/dialogs/billing-assign-plan-dialog";
import { BillingChangePackageDialog } from "@/components/billing/dialogs/billing-change-package-dialog";
import { BillingConvertTrialDialog } from "@/components/billing/dialogs/billing-convert-trial-dialog";
import { BillingEditContactDialog } from "@/components/billing/dialogs/billing-edit-contact-dialog";
import {
  BillingLifecycleActionDialog,
  type BillingLifecycleActionMode,
} from "@/components/billing/dialogs/billing-lifecycle-action-dialog";
import { BillingRecordPaymentDialog } from "@/components/billing/dialogs/billing-record-payment-dialog";
import { BillingSetFirstPaymentDueDialog } from "@/components/billing/dialogs/billing-set-first-payment-due-dialog";
import { BillingSetBillingCycleDialog } from "@/components/billing/dialogs/billing-set-billing-cycle-dialog";
import { BillingSubscriptionStatusDialog } from "@/components/billing/dialogs/billing-subscription-status-dialog";
import { CompanyIdentityHeader } from "@/components/billing/identity/company-identity-header";
import { CompanyProvisioningGate } from "@/components/billing/layout/company-provisioning-gate";
import { BillingContactPanel } from "@/components/billing/panels/billing-contact-panel";
import { InvoiceHistoryPanel } from "@/components/billing/panels/invoice-history-panel";
import { PaymentHistoryPanel } from "@/components/billing/panels/payment-history-panel";
import { PlanExperiencePanel } from "@/components/billing/panels/plan-experience-panel";
import { PlanFeaturesPanel } from "@/components/billing/panels/plan-features-panel";
import { ReceiptHistoryPanel } from "@/components/billing/panels/receipt-history-panel";
import { SubscriptionActivityPanel } from "@/components/billing/panels/subscription-activity-panel";
import { SubscriptionAuditPanel } from "@/components/billing/panels/subscription-audit-panel";
import { SubscriptionNotificationsPanel } from "@/components/billing/panels/subscription-notifications-panel";
import { SubscriptionTimelinePanel } from "@/components/billing/panels/subscription-timeline-panel";
import { UsageSummaryPanel } from "@/components/billing/panels/usage-summary-panel";
import { SubscriptionStatusBadge } from "@/components/billing/status/subscription-status-badge";
import { DashboardCard, DashboardErrorBanner } from "@/components/dashboard/ui";
import { DashboardPageFallback } from "@/components/dashboard/dashboard-page-fallback";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useBillingHealthContext } from "@/context/billing-health-context";
import { useBillingPaymentOptions, BillingPaymentOptionsError } from "@/hooks/billing/use-billing-payment-options";
import {
  MARK_PAST_DUE_UI_STATUSES,
  RECORD_RENEWAL_FAILURE_UI_STATUSES,
} from "@/hooks/billing/use-billing-lifecycle";
import { useCompanyProvisioning } from "@/hooks/billing/use-company-provisioning";
import { useRecordSubscriptionPayment } from "@/hooks/billing/use-record-subscription-payment";
import { resolveInvoicePaymentDiscount, type InvoiceDiscountInput } from "@/lib/billing/invoice-payment-discount";
import {
  useCompanyCommercialTerms,
  useCompanyPayablePreview,
} from "@/hooks/companies/use-company-commercial-terms";
import { useSubscriptionEvents } from "@/hooks/billing/use-subscription-events";
import { useToast } from "@/hooks/use-toast";
import { useAuthUser } from "@/hooks/use-rbac";
import {
  canEditBilling,
  canRecordBillingPayment,
  canViewBilling,
  canViewBillingAudit,
} from "@/lib/billing/billing-permissions";
import { billingNotAvailable, translateBillingCycle, translateCompanyStatus } from "@/lib/billing/billing-display-i18n";
import { formatBillingDate, formatBillingSubscriptionCurrency } from "@/lib/billing/format";
import { resolveSubscriptionBillingCurrency } from "@/lib/currency/resolve";
import { isUuidSegment } from "@/lib/billing/subscription-status-display";
import { canManageCompanyCommercialAccess } from "@/lib/companies/company-permissions";
import { NEST_INDEX } from "@/lib/routing";

export function SubscriptionDetailPage() {
  const { t } = useTranslation("common");
  const { toast } = useToast();
  const [, params] = useRoute("/:companyId");
  const companyId = params?.companyId && isUuidSegment(params.companyId) ? params.companyId : null;
  const { hasPermission, isSuperAdmin } = useAuthUser();
  const { mutationsAllowed } = useBillingHealthContext();
  const canView = canViewBilling(hasPermission, isSuperAdmin);
  const canViewAudit = canViewBillingAudit(hasPermission, isSuperAdmin);
  const canEdit = canEditBilling(hasPermission, isSuperAdmin) && mutationsAllowed;
  const canRecord = canRecordBillingPayment(hasPermission, isSuperAdmin) && mutationsAllowed;
  const canManageCommercial = canManageCompanyCommercialAccess(isSuperAdmin);

  const {
    provisioning,
    isLoading: provisioningLoading,
    error: provisioningError,
    subscription,
    billingContact,
  } = useCompanyProvisioning(companyId, canView);

  const { data: events = [], isLoading: eventsLoading } = useSubscriptionEvents(subscription?.id ?? null, canView);
  const termsQuery = useCompanyCommercialTerms(companyId, Boolean(companyId && canRecord));
  const payableQuery = useCompanyPayablePreview(companyId, Boolean(companyId && canView));
  const recordPayment = useRecordSubscriptionPayment();
  const {
    data: paymentOptions,
    isLoading: paymentOptionsLoading,
    isError: paymentOptionsIsError,
    error: paymentOptionsError,
  } = useBillingPaymentOptions(companyId, Boolean(companyId && canRecord));

  const [editContactOpen, setEditContactOpen] = useState(false);
  const [assignPlanOpen, setAssignPlanOpen] = useState(false);
  const [changePackageOpen, setChangePackageOpen] = useState(false);
  const [convertTrialOpen, setConvertTrialOpen] = useState(false);
  const [statusDialogMode, setStatusDialogMode] = useState<"suspend" | "restore" | "cancel" | null>(
    null,
  );
  const [lifecycleDialogMode, setLifecycleDialogMode] = useState<BillingLifecycleActionMode | null>(
    null,
  );
  const [recordPaymentOpen, setRecordPaymentOpen] = useState(false);
  const [discountKind, setDiscountKind] = useState<InvoiceDiscountInput["kind"]>("amount");
  const [discountValue, setDiscountValue] = useState("");
  const [firstPaymentDueOpen, setFirstPaymentDueOpen] = useState(false);
  const [billingCycleOpen, setBillingCycleOpen] = useState(false);
  const [paymentError, setPaymentError] = useState<string | null>(null);
  const [selectedMethodCode, setSelectedMethodCode] = useState("");

  const paymentMethods = paymentOptions?.payment_methods ?? [];

  const paymentConfigurationError = useMemo(() => {
    if (!canRecord || paymentOptionsLoading) return null;
    if (!paymentOptionsIsError) return null;
    if (paymentOptionsError instanceof BillingPaymentOptionsError) {
      if (paymentOptionsError.code === "migration_missing") {
        return t("billing.payment.runtimeNotConfigured");
      }
      if (paymentOptionsError.code === "no_methods") {
        return t("billing.payment.noMethodsConfigured");
      }
    }
    return paymentOptionsError instanceof Error ? paymentOptionsError.message : t("billing.payment.loadFailed");
  }, [canRecord, paymentOptionsLoading, paymentOptionsIsError, paymentOptionsError, t]);

  useEffect(() => {
    if (paymentMethods.length === 0) {
      setSelectedMethodCode("");
      return;
    }
    if (!paymentMethods.some((method) => method.code === selectedMethodCode)) {
      setSelectedMethodCode(paymentMethods[0]?.code ?? "");
    }
  }, [paymentMethods, selectedMethodCode]);

  const currency = useMemo(() => {
    const payableCurrency =
      typeof payableQuery.data?.currency === "string" ? payableQuery.data.currency : undefined;
    return resolveSubscriptionBillingCurrency({
      commercialTermsCurrency: termsQuery.data?.subscription_billing_currency,
      subscriptionCurrency: (subscription as { billing_currency?: string } | null | undefined)
        ?.billing_currency,
      planPricingCurrency: (subscription?.plan as { pricing_currency?: string } | null | undefined)
        ?.pricing_currency,
      fallback: payableCurrency,
    });
  }, [payableQuery.data, termsQuery.data, subscription]);

  const currencyLoading = termsQuery.isLoading || payableQuery.isLoading;
  const currencyError = termsQuery.isError || payableQuery.isError;
  const currencyUnavailable = !currencyLoading && (currencyError || !currency);

  const showToastError = (message: string) => {
    toast({ variant: "destructive", title: t("billing.toast.errorTitle"), description: message });
  };

  const showToastSuccess = (description: string) => {
    toast({ title: t("billing.toast.successTitle"), description });
  };

  if (!companyId) {
    return <p className="text-sm text-muted-foreground">{t("billing.detail.notFound")}</p>;
  }

  if (!canView) {
    return <p className="text-sm text-muted-foreground">{t("billing.noPermission")}</p>;
  }

  if (provisioningLoading) {
    return <DashboardPageFallback />;
  }

  if (provisioningError) {
    return <DashboardErrorBanner message={provisioningError.message} />;
  }

  if (provisioning && !provisioning.ready) {
    return (
      <div className="space-y-6">
        <Button variant="ghost" size="sm" asChild>
          <Link href={NEST_INDEX}>
            <ArrowLeft className="h-4 w-4 me-2" />
            {t("billing.actions.backToOverview")}
          </Link>
        </Button>
        <CompanyProvisioningGate issues={provisioning.issues} />
      </div>
    );
  }

  if (!subscription) {
    return <DashboardErrorBanner message={t("billing.provisioning.fallbackError")} />;
  }

  const companySuspended = subscription.company?.status === "Suspended";
  const subscriptionCanceled = subscription.status === "canceled";
  const isTrialing = subscription.status === "trialing";
  const canChangePackage =
    subscription.status === "active" ||
    subscription.status === "past_due" ||
    subscription.status === "grace_period";
  /** Initial bootstrap only — never for changing an existing commercial package. */
  const canAssignInitialPackage = canEdit && !subscription.plan_id;
  const canMarkPastDue =
    canEdit &&
    (MARK_PAST_DUE_UI_STATUSES as readonly string[]).includes(subscription.status);
  const canRecordRenewalFailure =
    canEdit &&
    (RECORD_RENEWAL_FAILURE_UI_STATUSES as readonly string[]).includes(subscription.status);

  const listPrice =
    subscription.billing_cycle === "yearly"
      ? subscription.plan?.price_yearly
      : subscription.plan?.price_monthly;
  const agreedPrice =
    typeof payableQuery.data?.payable_amount === "number" || typeof payableQuery.data?.payable_amount === "string"
      ? Number(payableQuery.data.payable_amount)
      : null;
  const planPrice = agreedPrice != null && Number.isFinite(agreedPrice) ? agreedPrice : null;

  const handleRecordPayment = () => {
    if (!mutationsAllowed) return;
    if (!planPrice || !currency || !selectedMethodCode) {
      setPaymentError(t("billing.payment.noMethods"));
      return;
    }
    setPaymentError(null);
    const selectedMethod = paymentMethods.find((method) => method.code === selectedMethodCode);
    const discount = resolveInvoicePaymentDiscount(Number(planPrice), {
      kind: discountKind,
      value: discountValue,
    });
    if (discount.error) {
      setPaymentError(t("billing.paymentDiscount.invalid"));
      return;
    }
    recordPayment.mutate(
      {
        companyId: subscription.company_id,
        amount: Number(planPrice),
        currency,
        paymentMethodCode: selectedMethodCode,
        paymentMethodLabel: selectedMethod?.display_name,
        discountAmount: discount.discountPercent == null ? discount.discountAmount : 0,
        discountPercent: discount.discountPercent,
      },
      {
        onSuccess: () => {
          setRecordPaymentOpen(false);
          showToastSuccess(t("billing.payment.success"));
        },
        onError: (mutationError) => {
          setPaymentError(mutationError.message);
          showToastError(mutationError.message);
        },
      },
    );
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="ghost" size="sm" asChild>
          <Link href={NEST_INDEX}>
            <ArrowLeft className="h-4 w-4 me-2" />
            {t("billing.actions.backToOverview")}
          </Link>
        </Button>
      </div>

      <CompanyIdentityHeader
        companyId={subscription.company_id}
        name={subscription.company?.name ?? billingNotAvailable(t)}
        logoUrl={subscription.company?.logo_url}
        companyType={subscription.company?.company_type}
        billingContact={billingContact}
      />

      {companySuspended ? (
        <div
          role="status"
          className="rounded-xl border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive"
        >
          <p className="font-semibold">{t("billing.detail.lockedCompanyBannerTitle")}</p>
          <p className="mt-1 text-destructive/90">{t("billing.detail.lockedCompanyBannerBody")}</p>
        </div>
      ) : subscription.status === "past_due" ||
        subscription.status === "grace_period" ||
        subscription.status === "expired" ? (
        <div
          role="status"
          className="rounded-xl border border-orange-500/40 bg-orange-500/10 px-4 py-3 text-sm text-orange-950 dark:text-orange-50"
        >
          <p className="font-semibold">{t("billing.detail.unpaidCompanyBannerTitle")}</p>
          <p className="mt-1 text-current/80">{t("billing.detail.unpaidCompanyBannerBody")}</p>
        </div>
      ) : null}

      {canEdit ? (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" onClick={() => setEditContactOpen(true)}>
            {t("billing.edit.editContact")}
          </Button>
          {canAssignInitialPackage ? (
            <Button size="sm" variant="outline" onClick={() => setAssignPlanOpen(true)}>
              {t("billing.edit.assignInitialPackage")}
            </Button>
          ) : null}
          {canChangePackage ? (
            <Button size="sm" variant="outline" onClick={() => setChangePackageOpen(true)}>
              {t("billing.edit.changePackage")}
            </Button>
          ) : null}
          {isTrialing ? (
            <Button size="sm" onClick={() => setConvertTrialOpen(true)}>
              {t("billing.edit.convertTrial")}
            </Button>
          ) : null}
          {companySuspended ? (
            <Button size="sm" variant="outline" onClick={() => setStatusDialogMode("restore")}>
              {t("billing.edit.restoreSubscription")}
            </Button>
          ) : (
            <Button size="sm" variant="destructive" onClick={() => setStatusDialogMode("suspend")}>
              {t("billing.edit.suspendSubscription")}
            </Button>
          )}
          {!subscriptionCanceled ? (
            <Button size="sm" variant="outline" onClick={() => setStatusDialogMode("cancel")}>
              {t("billing.edit.cancelSubscription")}
            </Button>
          ) : null}
          {canMarkPastDue ? (
            <Button size="sm" variant="outline" onClick={() => setLifecycleDialogMode("past_due")}>
              {t("billing.edit.markPastDue", "Mark past due")}
            </Button>
          ) : null}
          {canRecordRenewalFailure ? (
            <Button
              size="sm"
              variant="outline"
              onClick={() => setLifecycleDialogMode("renewal_failure")}
            >
              {t("billing.edit.recordRenewalFailure", "Start grace / record renewal failure")}
            </Button>
          ) : null}
        </div>
      ) : null}

      {isSuperAdmin && mutationsAllowed ? (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" onClick={() => setFirstPaymentDueOpen(true)}>
            {t("billing.edit.setFirstPaymentDue", "Set first payment due")}
          </Button>
          {subscription.plan_id ? (
            <Button size="sm" variant="outline" onClick={() => setBillingCycleOpen(true)}>
              {t("billing.edit.setBillingCycle", "Set billing cycle")}
            </Button>
          ) : null}
        </div>
      ) : null}

      <Tabs defaultValue="overview" className="space-y-4">
        <TabsList className="flex h-auto flex-wrap justify-start gap-1 bg-card/40 p-1">
          <TabsTrigger value="overview">{t("billing.detail.tabs.overview")}</TabsTrigger>
          <TabsTrigger value="timeline">{t("billing.detail.tabs.timeline")}</TabsTrigger>
          <TabsTrigger value="activity">{t("billing.detail.tabs.activity")}</TabsTrigger>
          <TabsTrigger value="invoices">{t("billing.detail.tabs.invoices")}</TabsTrigger>
          <TabsTrigger value="payments">{t("billing.detail.tabs.payments")}</TabsTrigger>
          <TabsTrigger value="receipts">{t("billing.detail.tabs.receipts")}</TabsTrigger>
          <TabsTrigger value="entitlements">{t("billing.detail.tabs.entitlements")}</TabsTrigger>
          {canViewAudit ? <TabsTrigger value="audit">{t("billing.detail.tabs.audit")}</TabsTrigger> : null}
          <TabsTrigger value="notifications">{t("billing.detail.tabs.notifications")}</TabsTrigger>
        </TabsList>

        <TabsContent value="overview" className="space-y-4">
          <div className="grid gap-4 xl:grid-cols-3">
            <DashboardCard className="p-5 space-y-4 xl:col-span-1">
              <h2 className="font-semibold">{t("billing.detail.subscription")}</h2>
              <SubscriptionStatusBadge
                status={subscription.status}
                currentPeriodEnd={subscription.current_period_end}
                nextRenewalAt={subscription.next_renewal_at}
                trialEndsAt={subscription.trial_ends_at}
                gracePeriodEndsAt={subscription.grace_period_ends_at}
              />
              {subscription.company?.status ? (
                <p className="text-xs text-muted-foreground">
                  {t("billing.edit.companyAccess")}: {translateCompanyStatus(t, subscription.company.status)}
                </p>
              ) : null}
              {subscription.company?.approval_status ? (
                <p className="text-xs text-muted-foreground">
                  {t("billing.detail.approvalStatus", "Approval")}:{" "}
                  {subscription.company.approval_status}
                </p>
              ) : null}
              <div className="grid grid-cols-2 gap-3 text-sm">
                <div>
                  <p className="text-muted-foreground">{t("billing.detail.cycle")}</p>
                  <p className="font-medium">{translateBillingCycle(t, subscription.billing_cycle)}</p>
                </div>
                <div>
                  <p className="text-muted-foreground">{t("companies.commercial.catalogPrice")}</p>
                  <p className="font-medium">{formatBillingSubscriptionCurrency(listPrice, currency)}</p>
                </div>
                <div>
                  <p className="text-muted-foreground">{t("companies.commercial.agreedPrice")}</p>
                  <p className="font-medium">{formatBillingSubscriptionCurrency(agreedPrice, currency)}</p>
                </div>
                <div>
                  <p className="text-muted-foreground">{t("billing.detail.autoRenewal")}</p>
                  <p className="font-medium">{subscription.auto_renewal ? t("billing.common.yes") : t("billing.common.no")}</p>
                </div>
                <div>
                  <p className="text-muted-foreground">{t("billing.detail.periodEnd")}</p>
                  <p className="font-medium">{formatBillingDate(subscription.current_period_end)}</p>
                </div>
                <div>
                  <p className="text-muted-foreground">{t("billing.detail.nextRenewal")}</p>
                  <p className="font-medium">{formatBillingDate(subscription.next_renewal_at)}</p>
                </div>
                {subscription.status === "trialing" ? (
                  <div className="col-span-2">
                    <p className="text-muted-foreground">{t("billing.detail.trialEnds", "Trial ends")}</p>
                    <p className="font-medium">{formatBillingDate(subscription.trial_ends_at)}</p>
                  </div>
                ) : null}
              </div>
              {canRecord ? (
                <div className="space-y-2">
                  <Button
                    size="sm"
                    disabled={
                      recordPayment.isPending ||
                      !planPrice ||
                      currencyUnavailable ||
                      Boolean(paymentConfigurationError) ||
                      paymentOptionsLoading
                    }
                    onClick={() => setRecordPaymentOpen(true)}
                  >
                    {recordPayment.isPending ? t("billing.detail.recording") : t("billing.detail.recordPayment")}
                    {planPrice && currency ? ` · ${formatBillingSubscriptionCurrency(planPrice, currency)}` : ""}
                  </Button>
                  <p className="text-[11px] text-muted-foreground">
                    {t("billing.detail.recordPaymentAgreedPriceHint")}
                  </p>
                  {currencyUnavailable ? (
                    <p className="text-xs text-destructive">{t("billing.detail.currencyMissing")}</p>
                  ) : null}
                  {paymentConfigurationError ? (
                    <p className="text-xs text-destructive">{paymentConfigurationError}</p>
                  ) : null}
                  {paymentError ? <p className="text-xs text-destructive">{paymentError}</p> : null}
                </div>
              ) : null}
            </DashboardCard>

            <div className="xl:col-span-2 space-y-4">
              <PlanExperiencePanel
                subscription={subscription}
                canChangePackage={canEdit && canChangePackage}
                onChangePackage={() => setChangePackageOpen(true)}
              />
              <UsageSummaryPanel subscription={subscription} />
            </div>
          </div>

          <div className="grid gap-4 xl:grid-cols-2">
            <BillingContactPanel
              contact={billingContact}
              loading={false}
              canEdit={canEdit}
              onEdit={() => setEditContactOpen(true)}
            />
            <PlanFeaturesPanel
              companyId={subscription.company_id}
              canManageCommercial={canManageCommercial}
            />
          </div>
        </TabsContent>

        <TabsContent value="timeline">
          <SubscriptionTimelinePanel
            events={events}
            loading={eventsLoading}
            subscription={subscription}
            companyCreatedAt={subscription.company?.created_at}
          />
        </TabsContent>

        <TabsContent value="activity">
          <SubscriptionActivityPanel events={events} loading={eventsLoading} />
        </TabsContent>

        <TabsContent value="invoices">
          <InvoiceHistoryPanel companyId={subscription.company_id} audience="platform" />
        </TabsContent>

        <TabsContent value="payments">
          <PaymentHistoryPanel companyId={subscription.company_id} />
        </TabsContent>

        <TabsContent value="receipts">
          <ReceiptHistoryPanel companyId={subscription.company_id} />
        </TabsContent>

        <TabsContent value="entitlements">
          <PlanFeaturesPanel
            companyId={subscription.company_id}
            canManageCommercial={canManageCommercial}
          />
        </TabsContent>

        {canViewAudit ? (
          <TabsContent value="audit">
            <SubscriptionAuditPanel companyId={subscription.company_id} enabled={canViewAudit} />
          </TabsContent>
        ) : null}

        <TabsContent value="notifications">
          <SubscriptionNotificationsPanel
            companyId={subscription.company_id}
            enabled={canView}
            companyName={subscription.company?.name}
          />
        </TabsContent>
      </Tabs>

      <BillingEditContactDialog
        open={editContactOpen}
        onOpenChange={setEditContactOpen}
        companyId={subscription.company_id}
        contact={billingContact}
        onSuccess={() => showToastSuccess(t("billing.edit.contactSaved"))}
        onError={showToastError}
      />

      {canAssignInitialPackage ? (
        <BillingAssignPlanDialog
          open={assignPlanOpen}
          onOpenChange={setAssignPlanOpen}
          subscription={subscription}
          onSuccess={() => showToastSuccess(t("billing.edit.planSaved"))}
          onError={showToastError}
        />
      ) : null}

      <BillingChangePackageDialog
        open={changePackageOpen}
        onOpenChange={setChangePackageOpen}
        subscription={subscription}
        onSuccess={(result) =>
          showToastSuccess(
            result.skipped
              ? t("billing.edit.changePackageNoop", "Already on selected package")
              : t("billing.edit.changePackageSuccess", "Package updated"),
          )
        }
        onError={showToastError}
      />

      <BillingConvertTrialDialog
        open={convertTrialOpen}
        onOpenChange={setConvertTrialOpen}
        subscription={subscription}
        onSuccess={() =>
          showToastSuccess(
            t("billing.edit.convertTrialSuccess", "Subscription activated"),
          )
        }
        onError={showToastError}
      />

      {statusDialogMode ? (
        <BillingSubscriptionStatusDialog
          open
          onOpenChange={(open) => !open && setStatusDialogMode(null)}
          companyId={subscription.company_id}
          mode={statusDialogMode}
          onSuccess={() =>
            showToastSuccess(
              statusDialogMode === "suspend"
                ? t("billing.edit.suspendSuccess")
                : statusDialogMode === "restore"
                  ? t("billing.edit.restoreSuccess")
                  : t("billing.edit.cancelSuccess", "Subscription canceled"),
            )
          }
          onError={showToastError}
        />
      ) : null}

      {lifecycleDialogMode ? (
        <BillingLifecycleActionDialog
          open
          onOpenChange={(open) => !open && setLifecycleDialogMode(null)}
          companyId={subscription.company_id}
          mode={lifecycleDialogMode}
          onSuccess={() =>
            showToastSuccess(
              lifecycleDialogMode === "past_due"
                ? t("billing.edit.markPastDueSuccess", "Subscription marked past due.")
                : t(
                    "billing.edit.recordRenewalFailureSuccess",
                    "Renewal failure recorded; grace lifecycle applied if eligible.",
                  ),
            )
          }
          onError={showToastError}
        />
      ) : null}

      <BillingRecordPaymentDialog
        open={recordPaymentOpen}
        onOpenChange={setRecordPaymentOpen}
        amount={Number(planPrice ?? 0)}
        currency={currency ?? ""}
        loading={recordPayment.isPending}
        paymentMethods={paymentMethods}
        selectedMethodCode={selectedMethodCode}
        onMethodChange={setSelectedMethodCode}
        activeMode={paymentOptions?.active_mode ?? "production"}
        activeProviderCode={paymentOptions?.active_provider_code ?? "manual"}
        autoRenewal={subscription.auto_renewal}
        configurationError={paymentConfigurationError}
        discountKind={discountKind}
        discountValue={discountValue}
        discountAmount={
          planPrice
            ? resolveInvoicePaymentDiscount(Number(planPrice), { kind: discountKind, value: discountValue }).discountAmount
            : 0
        }
        netAmount={
          planPrice
            ? resolveInvoicePaymentDiscount(Number(planPrice), { kind: discountKind, value: discountValue }).netAmount
            : null
        }
        discountError={
          planPrice && resolveInvoicePaymentDiscount(Number(planPrice), { kind: discountKind, value: discountValue }).error
            ? t("billing.paymentDiscount.invalid")
            : null
        }
        onDiscountKindChange={setDiscountKind}
        onDiscountValueChange={setDiscountValue}
        onConfirm={handleRecordPayment}
      />

      {isSuperAdmin ? (
        <BillingSetFirstPaymentDueDialog
          open={firstPaymentDueOpen}
          onOpenChange={setFirstPaymentDueOpen}
          companyId={companyId}
          companyName={subscription.company?.name}
          currentDueAt={
            subscription.status === "trialing"
              ? subscription.trial_ends_at ?? subscription.next_renewal_at
              : subscription.next_renewal_at ?? subscription.trial_ends_at
          }
        />
      ) : null}

      {isSuperAdmin && subscription.plan_id ? (
        <BillingSetBillingCycleDialog
          open={billingCycleOpen}
          onOpenChange={setBillingCycleOpen}
          companyId={companyId}
          subscription={subscription}
        />
      ) : null}
    </div>
  );
}
