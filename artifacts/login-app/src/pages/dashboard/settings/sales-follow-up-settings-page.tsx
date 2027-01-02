import { useEffect, useMemo, useState } from "react";
import { Info, MessageSquareReply } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useLocation, useSearch } from "wouter";
import { useAuth } from "@/context/auth-context";
import { useAuthUser } from "@/hooks/use-rbac";
import { DashboardCard } from "@/components/dashboard/ui";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { SalesFollowUpTab } from "@/components/settings/sales/sales-follow-up-tab";
import { SalesOrderManagementTab } from "@/components/settings/sales/sales-order-management-tab";
import { SalesDeliverySettingsTab } from "@/components/settings/sales/sales-delivery-settings-tab";
import { SalesDeliveryWorkersTab } from "@/components/settings/sales/sales-delivery-workers-tab";
import { SalesOrderApprovalsTab } from "@/components/settings/sales/sales-order-approvals-tab";
import { LeadsFollowUpDraftsPage } from "@/pages/dashboard/leads/leads-follow-up-drafts-page";
import { QuotesSendRequestsPage } from "@/pages/dashboard/quotes-send-requests-page";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { ModuleOnlinePaymentSetting } from "@/components/payments/module-online-payment-setting";

/**
 * Recommended first-use order for selling products:
 * 1 orders → 2 delivery → 3 workers → 4 order approvals →
 * 5 quote send approvals → 6 follow-up → 7 follow-up drafts
 */
const SALES_SETTINGS_TABS = [
  "orders",
  "delivery",
  "workers",
  "approvals",
  "quote-approvals",
  "follow-up",
  "drafts",
] as const;
type SalesSettingsTabId = (typeof SALES_SETTINGS_TABS)[number];

const DEFAULT_TAB: SalesSettingsTabId = "orders";

function resolveSalesSettingsTab(search: string): SalesSettingsTabId {
  const raw = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search).get("tab");
  return (SALES_SETTINGS_TABS as readonly string[]).includes(raw ?? "")
    ? (raw as SalesSettingsTabId)
    : DEFAULT_TAB;
}

function useWorkerStatus() {
  const [status, setStatus] = useState<{
    workerEnabled: boolean;
    allowSend: boolean;
  } | null>(null);

  useEffect(() => {
    let cancelled = false;
    const apiBase = (import.meta.env?.VITE_API_SERVER_URL as string | undefined)?.replace(/\/$/, "") || "";
    if (!apiBase) return;
    void fetch(`${apiBase}/api/sales-follow-up/status`)
      .then(async (res) => {
        if (!res.ok) return null;
        return (await res.json()) as { workerEnabled?: boolean; allowSend?: boolean };
      })
      .then((body) => {
        if (cancelled || !body) return;
        setStatus({
          workerEnabled: body.workerEnabled === true,
          allowSend: body.allowSend === true,
        });
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  return status;
}

const tabTriggerClass =
  "rounded-none border-b-2 border-transparent data-[state=active]:border-primary data-[state=active]:bg-transparent";

export function SettingsSalesFollowUpPage() {
  const { t, i18n } = useTranslation("common");
  const { profile } = useAuth();
  const { hasPermission, isSuperAdmin } = useAuthUser();
  const companyId = profile?.company_id ?? null;
  const canEdit =
    isSuperAdmin || hasPermission("settings.edit") || hasPermission("leads.manage");
  const workerStatus = useWorkerStatus();
  const dir = i18n.dir();
  const search = useSearch();
  const [, setLocation] = useLocation();
  const tabFromUrl = useMemo(() => resolveSalesSettingsTab(search), [search]);
  const [tab, setTab] = useState<SalesSettingsTabId>(tabFromUrl);

  useEffect(() => {
    setTab(tabFromUrl);
  }, [tabFromUrl]);

  const onTabChange = (value: string) => {
    const next = (SALES_SETTINGS_TABS as readonly string[]).includes(value)
      ? (value as SalesSettingsTabId)
      : DEFAULT_TAB;
    setTab(next);
    // Nested settings Router is mounted under /dashboard/settings — use ~/ for app-root paths.
    setLocation(`~/dashboard/settings/sales/follow-up?tab=${next}`);
  };

  return (
    <DashboardCard className="overflow-hidden">
      <div className="border-b border-border/60 p-5">
        <h3 className="flex items-center gap-2 text-sm font-semibold">
          <MessageSquareReply className="size-4 text-primary" />
          {t("dashboard.settings.salesFollowUp.title")}
        </h3>
        <p className="mt-1 text-xs text-muted-foreground">
          {t("dashboard.settings.salesFollowUp.subtitle")}
        </p>
      </div>

      <div className="space-y-4 p-5 pt-3" dir={dir}>
        <ModuleOnlinePaymentSetting module="products" />
        <Alert
          data-testid="sales-settings-setup-order-hint"
          className="border-sky-300/70 bg-sky-50 text-sky-950 dark:border-sky-700/60 dark:bg-sky-950/40 dark:text-sky-50"
        >
          <Info className="size-4 text-sky-700 dark:text-sky-300" />
          <AlertTitle>
            {t("dashboard.settings.salesOrder.setupOrderTitle", {
              defaultValue: "Use these tabs in this order",
            })}
          </AlertTitle>
          <AlertDescription className="space-y-2 text-sky-900/85 dark:text-sky-100/85">
            <p>
              {t("dashboard.settings.salesOrder.setupOrderBody", {
                defaultValue:
                  "Configure product selling from left to right. Start with orders and delivery before follow-up or quote approvals.",
              })}
            </p>
            <ol className="list-decimal space-y-1 ps-4">
              <li>{t("dashboard.settings.salesOrder.setupOrderStep1", { defaultValue: "Order Management — allow AI to collect orders and required fields." })}</li>
              <li>{t("dashboard.settings.salesOrder.setupOrderStep2", { defaultValue: "Delivery Settings — zones, fees, and ETA." })}</li>
              <li>{t("dashboard.settings.salesOrder.setupOrderStep3", { defaultValue: "Delivery Workers — who receives dispatch messages." })}</li>
              <li>{t("dashboard.settings.salesOrder.setupOrderStep4", { defaultValue: "Order Approvals — human approval for new orders." })}</li>
              <li>{t("dashboard.settings.salesOrder.setupOrderStep5", { defaultValue: "Quote send approvals — approve AI quote sends before the customer gets them." })}</li>
              <li>{t("dashboard.settings.salesOrder.setupOrderStep6", { defaultValue: "Sales Follow-up — delayed messages after a lead is eligible." })}</li>
              <li>{t("dashboard.settings.salesOrder.setupOrderStep7", { defaultValue: "Follow-up drafts — review AI follow-up text before send." })}</li>
            </ol>
          </AlertDescription>
        </Alert>

        <Tabs value={tab} onValueChange={onTabChange} dir={dir}>
          <TabsList className="flex h-auto w-full flex-wrap justify-start gap-0 rounded-none border-b border-border/60 bg-transparent p-0">
            <TabsTrigger value="orders" className={tabTriggerClass} data-testid="sales-settings-tab-orders">
              {t("dashboard.settings.salesOrder.tabs.ordersOrdered", {
                defaultValue: "1. Order Management",
              })}
            </TabsTrigger>
            <TabsTrigger value="delivery" className={tabTriggerClass} data-testid="sales-settings-tab-delivery">
              {t("dashboard.settings.salesOrder.tabs.deliveryOrdered", {
                defaultValue: "2. Delivery Settings",
              })}
            </TabsTrigger>
            <TabsTrigger value="workers" className={tabTriggerClass} data-testid="sales-settings-tab-workers">
              {t("dashboard.settings.salesOrder.tabs.workersOrdered", {
                defaultValue: "3. Delivery Workers",
              })}
            </TabsTrigger>
            <TabsTrigger value="approvals" className={tabTriggerClass} data-testid="sales-settings-tab-approvals">
              {t("dashboard.settings.salesOrder.tabs.approvalsOrdered", {
                defaultValue: "4. Order Approvals",
              })}
            </TabsTrigger>
            <TabsTrigger
              value="quote-approvals"
              className={tabTriggerClass}
              data-testid="sales-settings-tab-quote-approvals"
            >
              {t("dashboard.settings.salesOrder.tabs.quoteApprovalsOrdered", {
                defaultValue: "5. Quote send approvals",
              })}
            </TabsTrigger>
            <TabsTrigger value="follow-up" className={tabTriggerClass} data-testid="sales-settings-tab-follow-up">
              {t("dashboard.settings.salesOrder.tabs.followUpOrdered", {
                defaultValue: "6. Sales Follow-up",
              })}
            </TabsTrigger>
            <TabsTrigger value="drafts" className={tabTriggerClass} data-testid="sales-settings-tab-drafts">
              {t("dashboard.settings.salesOrder.tabs.draftsOrdered", {
                defaultValue: "7. Follow-up drafts",
              })}
            </TabsTrigger>
          </TabsList>

          <TabsContent value="orders" className="mt-4">
            <SalesOrderManagementTab companyId={companyId} canEdit={canEdit} />
          </TabsContent>
          <TabsContent value="delivery" className="mt-4">
            <SalesDeliverySettingsTab companyId={companyId} canEdit={canEdit} />
          </TabsContent>
          <TabsContent value="workers" className="mt-4">
            <SalesDeliveryWorkersTab
              companyId={companyId}
              canEdit={canEdit}
              onOpenDeliverySettings={() => onTabChange("delivery")}
            />
          </TabsContent>
          <TabsContent value="approvals" className="mt-4">
            <SalesOrderApprovalsTab companyId={companyId} canEdit={canEdit} />
          </TabsContent>
          <TabsContent value="quote-approvals" className="mt-4">
            <QuotesSendRequestsPage embedded />
          </TabsContent>
          <TabsContent value="follow-up" className="mt-4">
            <SalesFollowUpTab companyId={companyId} canEdit={canEdit} workerStatus={workerStatus} />
          </TabsContent>
          <TabsContent value="drafts" className="mt-4 space-y-4">
            <Alert data-testid="sales-follow-up-drafts-hint">
              <Info className="size-4" />
              <AlertTitle>
                {t("dashboard.settings.salesFollowUp.draftsHintTitle", {
                  defaultValue: "What is this page?",
                })}
              </AlertTitle>
              <AlertDescription className="space-y-2 text-muted-foreground">
                <p>
                  {t("dashboard.settings.salesFollowUp.draftsHintBody", {
                    defaultValue:
                      "AI-written follow-up messages wait here for human review before the customer receives them.",
                  })}
                </p>
                <ol className="list-decimal space-y-1 ps-4">
                  <li>
                    {t("dashboard.settings.salesFollowUp.draftsHintStep1", {
                      defaultValue:
                        "Enable Sales Follow-up on the Follow-up tab and keep approval mode on Draft.",
                    })}
                  </li>
                  <li>
                    {t("dashboard.settings.salesFollowUp.draftsHintStep2", {
                      defaultValue:
                        "When a lead becomes eligible, the worker creates a draft at the scheduled time.",
                    })}
                  </li>
                  <li>
                    {t("dashboard.settings.salesFollowUp.draftsHintStep3", {
                      defaultValue:
                        "Edit the text here, then Approve & send, Reschedule, or Reject. Approve uses the lead’s current channel.",
                    })}
                  </li>
                </ol>
              </AlertDescription>
            </Alert>
            <LeadsFollowUpDraftsPage />
          </TabsContent>
        </Tabs>
      </div>
    </DashboardCard>
  );
}
