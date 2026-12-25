import { Suspense, lazy } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Redirect, Route, Switch, useLocation, useSearch } from "wouter";
import NotFound from "@/pages/not-found";
import {
  DASHBOARD_ROUTE_REGISTRY,
  sectionIdFromNestedPath,
} from "@/config/dashboard-route-registry";
import { DashboardPageFallback } from "@/components/dashboard/dashboard-page-fallback";
import { DashboardSectionRoute } from "@/components/dashboard/dashboard-section-route";
import { DashboardHomePage } from "@/pages/dashboard/home-page";

const NotificationDetailPage = lazy(() =>
  import("@/pages/dashboard/notification-detail-page").then((module) => ({
    default: module.NotificationDetailPage,
  })),
);

const CUSTOMER_WORKSPACE_PATH = /^\/customers\/[0-9a-f-]{36}(?:\/|$)/i;
const OMNICHANNEL_CONSOLE_PATH = /^\/omnichannel(?:\/|$)/i;
const CALENDAR_PATH = /^\/calendar(?:\/|$)/i;
const EMAIL_MODULE_PATH = /^\/email(?:\/|$)/i;
const SMS_MODULE_PATH = /^\/sms(?:\/|$)/i;
const WEBSITE_BUILDER_PATH = /^\/website(?:\/|$)/i;
const RESTAURANT_KITCHEN_PATH = /^\/restaurant-kitchen(?:\/|$)/i;

function LegacyCompanyWorkspaceRedirect() {
  const search = useSearch();
  return <Redirect to={search ? `/workspace?${search}` : "/workspace"} />;
}

function LegacyWorkspaceBillingRedirect() {
  return <Redirect to="/workspace?tab=subscription" />;
}

export function DashboardOutlet() {
  const [location] = useLocation();
  const activeSectionId = sectionIdFromNestedPath(location) ?? "home";
  const isCustomerWorkspace = CUSTOMER_WORKSPACE_PATH.test(location);
  const isOmnichannelConsole = OMNICHANNEL_CONSOLE_PATH.test(location);
  const isCalendarPage = CALENDAR_PATH.test(location);
  const isEmailModule = EMAIL_MODULE_PATH.test(location);
  const isSmsModule = SMS_MODULE_PATH.test(location);
  const isWebsiteBuilder = WEBSITE_BUILDER_PATH.test(location);
  const isRestaurantKitchen = RESTAURANT_KITCHEN_PATH.test(location);
  const isFullBleed =
    isCustomerWorkspace ||
    isOmnichannelConsole ||
    isCalendarPage ||
    isEmailModule ||
    isSmsModule ||
    isWebsiteBuilder ||
    isRestaurantKitchen;

  return (
    <main
      className={
        isFullBleed
          ? "relative flex h-full min-h-0 flex-1 overflow-hidden p-0"
          : "relative flex-1 overflow-y-auto px-6 py-6 md:px-10 md:py-8 lg:px-12"
      }
    >
      <AnimatePresence mode="wait">
        <motion.div
          key={activeSectionId}
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -4 }}
          transition={{ duration: 0.18, ease: "easeOut" }}
          className={
            isFullBleed
              ? "relative z-10 flex h-full min-h-0 w-full flex-col"
              : "relative z-10 w-full"
          }
        >
          <Suspense fallback={<DashboardPageFallback />}>
            <Switch>
              <Route path="/profiles">
                <Redirect to="/settings/profile" />
              </Route>
              <Route path="/platform/ai-settings">
                <Redirect to="/settings/platform-ai" />
              </Route>
              <Route path="/ai-runtime">
                <Redirect to="/ai-analytics" />
              </Route>
              <Route path="/company">
                <LegacyCompanyWorkspaceRedirect />
              </Route>
              <Route path="/workspace/billing">
                <LegacyWorkspaceBillingRedirect />
              </Route>
              <Route path="/workspace/usage">
                <Redirect to="/workspace" />
              </Route>
              <Route path="/restaurant-crm-orders">
                <Redirect to="/customers" />
              </Route>
              <Route path="/notifications/:notificationId">
                <Suspense fallback={<DashboardPageFallback />}>
                  <NotificationDetailPage />
                </Suspense>
              </Route>
              {DASHBOARD_ROUTE_REGISTRY.map((route) =>
                route.id === "subscriptions" || route.id === "workspace" || route.id === "settings" || route.id === "knowledge" || route.id === "automation" || route.id === "scheduling" || route.id === "product-demos" || route.id === "universal-operations" || route.id === "leads" || route.id === "opportunities" || route.id === "customers" || route.id === "ai-employees" || route.id === "prompts" || route.id === "email" || route.id === "sms" || route.id === "campaigns" ? (
                  <Route key={route.id} path={route.nestedPath} nest>
                    <DashboardSectionRoute route={route} />
                  </Route>
                ) : (
                  <Route key={route.id} path={route.nestedPath}>
                    <DashboardSectionRoute route={route} />
                  </Route>
                ),
              )}
              <Route path="/">
                <DashboardHomePage />
              </Route>
              <Route>
                <NotFound />
              </Route>
            </Switch>
          </Suspense>
        </motion.div>
      </AnimatePresence>
    </main>
  );
}
