import type { ComponentType, ElementType, LazyExoticComponent } from "react";
import { lazy } from "react";
import {
  BarChart3,
  BookOpen,
  Bot,
  Building2,
  Calendar,
  CalendarDays,
  CalendarRange,
  ClipboardList,
  CreditCard,
  FileText,
  LayoutGrid,
  MessageSquare,
  MessageSquareText,
  Handshake,
  Briefcase,
  Target,
  Settings,
  ShieldCheck,
  Sparkles,
  Radio,
  Send,
  Coins,
  Activity,
  Gauge,
  GitBranch,
  Globe,
  Plug,
  Store,
  Package,
  Presentation,
  UserCog,
  Users,
  Ticket,
  FlaskConical,
  Workflow,
  ScrollText,
  Mail,
  Megaphone,
  UtensilsCrossed,
  Armchair,
  Bike,
  ChefHat,
  MonitorSmartphone,
  WalletCards,
} from "lucide-react";
import type { PlatformAIFeatureKey } from "@workspace/platform-ai-provider";
import { PLATFORM_AI_FEATURE_KEY } from "@workspace/platform-ai-provider";
import { isAnyChannelManagementEntitled } from "@/lib/billing/channel-management-entitlement";
import {
  DASHBOARD_BASE_PATH,
  type DashboardSectionId,
  type DashboardSidebarGroupId,
} from "@/config/dashboard-section-ids";

export {
  DASHBOARD_BASE_PATH,
  type DashboardSectionId,
  type DashboardSidebarGroupId,
} from "@/config/dashboard-section-ids";

export type DashboardRouteDefinition = {
  id: DashboardSectionId;
  /** Absolute application path */
  path: `${typeof DASHBOARD_BASE_PATH}/${string}`;
  /** Path segment relative to the nested /dashboard router */
  nestedPath: `/${string}`;
  titleKey: string;
  icon: ElementType;
  permission?: string;
  superAdminOnly?: boolean;
  sidebarGroup?: DashboardSidebarGroupId;
  /** When set, route and sidebar require the Platform AI feature flag (kill-switch). */
  platformFeatureKey?: PlatformAIFeatureKey;
  /**
   * Phase 6 commercial entitlement code (feature_definitions.code).
   * When set: RBAC ∧ company entitlement ∧ optional kill-switch.
   * Do NOT set for core non-commercial modules (customers / core_crm).
   */
  commercialFeatureCode?: string;
  /**
   * When set: requires RBAC and at least one sellable channel transport SKU
   * (whatsapp/facebook/instagram/email). Omnichannel alone does not satisfy.
   */
  requiresAnyChannelEntitlement?: boolean;
  Page: LazyExoticComponent<ComponentType>;
};

export type DashboardSidebarGroupDefinition = {
  id: DashboardSidebarGroupId;
  titleKey: string;
  icon: ElementType;
  childIds: readonly DashboardSectionId[];
};

export const DASHBOARD_SIDEBAR_GROUPS: readonly DashboardSidebarGroupDefinition[] = [
  {
    id: "company-hub",
    titleKey: "navigation.companyHub",
    icon: Building2,
    childIds: ["company", "website", "organization"],
  },
  {
    id: "restaurants",
    titleKey: "navigation.restaurants",
    icon: UtensilsCrossed,
    childIds: [
      "restaurant-menu",
      "restaurant-orders",
      "restaurant-pos",
      "restaurant-tables",
      "restaurant-kitchen",
      "restaurant-drivers",
      "restaurant-payments",
      "restaurant-reports",
    ],
  },
  {
    id: "ai-platform",
    titleKey: "navigation.aiPlatform",
    icon: Sparkles,
    childIds: [
      "omnichannel",
      "channels",
      "communication",
      "email",
      "sms",
      "ai-assistant",
      "ai-employees",
      "ai-chat",
      "knowledge",
      "prompts",
      "automation",
      "ai-usage",
      "ai-analytics",
    ],
  },
  {
    id: "user-management",
    titleKey: "navigation.userManagement",
    icon: UserCog,
    childIds: ["users", "roles"],
  },
  {
    id: "sales",
    titleKey: "navigation.sales",
    icon: Handshake,
    childIds: [
      "leads",
      "campaigns",
      "opportunities",
      "products",
      "product-demos",
      "quotes",
      "sales-orders",
    ],
  },
] as const;

const lazyPage = (loader: () => Promise<{ default: ComponentType }>) => lazy(loader);

const lazyNamed = <T extends ComponentType>(
  loader: () => Promise<Record<string, T>>,
  exportName: string,
) =>
  lazy(() =>
    loader().then((module) => ({
      default: module[exportName],
    })),
  );

export const DASHBOARD_ROUTE_REGISTRY: readonly DashboardRouteDefinition[] = [
  {
    id: "company",
    path: "/dashboard/workspace",
    nestedPath: "/workspace",
    titleKey: "navigation.companyWorkspace",
    icon: Building2,
    permission: "company.view",
    sidebarGroup: "company-hub",
    Page: lazyNamed(
      () => import("@/pages/dashboard/company/company-workspace-page"),
      "CompanyWorkspacePage",
    ),
  },
  {
    id: "website",
    path: "/dashboard/website",
    nestedPath: "/website",
    titleKey: "navigation.website",
    icon: Globe,
    permission: "web_presence.view",
    sidebarGroup: "company-hub",
    Page: lazyNamed(
      () => import("@/pages/dashboard/website/website-studio-page"),
      "WebsiteStudioPage",
    ),
  },
  {
    id: "restaurant",
    path: "/dashboard/restaurant",
    nestedPath: "/restaurant",
    titleKey: "navigation.restaurant",
    icon: Store,
    permission: "restaurant.settings.view",
    commercialFeatureCode: "restaurants",
    Page: lazyNamed(
      () => import("@/pages/dashboard/restaurants/restaurant-settings-redirect"),
      "RestaurantSettingsRedirect",
    ),
  },
  {
    id: "restaurant-menu",
    path: "/dashboard/restaurant-menu",
    nestedPath: "/restaurant-menu",
    titleKey: "navigation.restaurantMenu",
    icon: UtensilsCrossed,
    permission: "restaurant.menu.view",
    commercialFeatureCode: "restaurants",
    sidebarGroup: "restaurants",
    Page: lazyNamed(
      () => import("@/pages/dashboard/restaurants/restaurant-menu-page"),
      "RestaurantMenuPage",
    ),
  },
  {
    id: "restaurant-orders",
    path: "/dashboard/restaurant-orders",
    nestedPath: "/restaurant-orders",
    titleKey: "navigation.restaurantOrders",
    icon: ClipboardList,
    permission: "restaurant.orders.view",
    commercialFeatureCode: "restaurants",
    sidebarGroup: "restaurants",
    Page: lazyNamed(
      () => import("@/pages/dashboard/restaurants/restaurant-orders-page"),
      "RestaurantOrdersPage",
    ),
  },
  {
    id: "restaurant-payments",
    path: "/dashboard/restaurant-payments",
    nestedPath: "/restaurant-payments",
    titleKey: "navigation.restaurantPayments",
    icon: WalletCards,
    permission: "restaurant.payments.view",
    commercialFeatureCode: "restaurants",
    sidebarGroup: "restaurants",
    Page: lazyNamed(
      () => import("@/pages/dashboard/restaurants/restaurant-payments-page"),
      "RestaurantPaymentsPage",
    ),
  },
  {
    id: "restaurant-pos",
    path: "/dashboard/restaurant-pos",
    nestedPath: "/restaurant-pos",
    titleKey: "navigation.restaurantPos",
    icon: MonitorSmartphone,
    permission: "restaurant.pos.manage",
    commercialFeatureCode: "restaurants",
    sidebarGroup: "restaurants",
    Page: lazyNamed(
      () => import("@/pages/dashboard/restaurants/restaurant-pos-page"),
      "RestaurantPosPage",
    ),
  },
  {
    id: "restaurant-tables",
    path: "/dashboard/restaurant-tables",
    nestedPath: "/restaurant-tables",
    titleKey: "navigation.restaurantTables",
    icon: Armchair,
    permission: "restaurant.tables.view",
    commercialFeatureCode: "restaurants",
    sidebarGroup: "restaurants",
    Page: lazyNamed(
      () => import("@/pages/dashboard/restaurants/restaurant-tables-page"),
      "RestaurantTablesPage",
    ),
  },
  {
    id: "restaurant-kitchen",
    path: "/dashboard/restaurant-kitchen",
    nestedPath: "/restaurant-kitchen",
    titleKey: "navigation.restaurantKitchen",
    icon: ChefHat,
    permission: "restaurant.kitchen.view",
    commercialFeatureCode: "restaurants",
    sidebarGroup: "restaurants",
    Page: lazyNamed(
      () => import("@/pages/dashboard/restaurants/restaurant-kitchen-page"),
      "RestaurantKitchenPage",
    ),
  },
  {
    id: "restaurant-drivers",
    path: "/dashboard/restaurant-drivers",
    nestedPath: "/restaurant-drivers",
    titleKey: "navigation.restaurantDrivers",
    icon: Bike,
    permission: "restaurant.drivers.view",
    commercialFeatureCode: "restaurants",
    sidebarGroup: "restaurants",
    Page: lazyNamed(
      () => import("@/pages/dashboard/restaurants/restaurant-drivers-page"),
      "RestaurantDriversPage",
    ),
  },
  {
    id: "restaurant-reports",
    path: "/dashboard/restaurant-reports",
    nestedPath: "/restaurant-reports",
    titleKey: "navigation.restaurantReports",
    icon: BarChart3,
    permission: "restaurant.reports.view",
    commercialFeatureCode: "restaurants",
    sidebarGroup: "restaurants",
    Page: lazyNamed(
      () => import("@/pages/dashboard/restaurants/restaurant-reports-page"),
      "RestaurantReportsPage",
    ),
  },
  {
    id: "omnichannel",
    path: "/dashboard/omnichannel",
    nestedPath: "/omnichannel",
    titleKey: "navigation.omnichannel",
    icon: MessageSquare,
    permission: "ai.conversations.view",
    commercialFeatureCode: "omnichannel",
    sidebarGroup: "ai-platform",
    Page: lazyPage(() => import("@/pages/dashboard/conversations/omnichannel-console-page")),
  },
  {
    id: "channels",
    path: "/dashboard/channels",
    nestedPath: "/channels",
    titleKey: "navigation.channels",
    icon: Radio,
    permission: "channels.view",
    requiresAnyChannelEntitlement: true,
    sidebarGroup: "ai-platform",
    Page: lazyPage(() => import("@/pages/dashboard/channels/channels-page")),
  },
  {
    id: "communication",
    path: "/dashboard/communication",
    nestedPath: "/communication",
    titleKey: "navigation.communication",
    icon: Send,
    permission: "channels.view",
    commercialFeatureCode: "email_channel",
    sidebarGroup: "ai-platform",
    Page: lazyNamed(
      () => import("@/pages/dashboard/communication/communication-center-page"),
      "CommunicationCenterPage",
    ),
  },
  {
    id: "campaigns",
    path: "/dashboard/campaigns",
    nestedPath: "/campaigns",
    titleKey: "navigation.campaigns",
    icon: Megaphone,
    permission: "campaigns.view",
    commercialFeatureCode: "campaigns",
    Page: lazyNamed(() => import("@/pages/campaigns"), "CampaignsPage"),
  },
  {
    id: "email",
    path: "/dashboard/email",
    nestedPath: "/email",
    titleKey: "navigation.email",
    icon: Mail,
    permission: "email.view",
    commercialFeatureCode: "email_channel",
    sidebarGroup: "ai-platform",
    Page: lazyNamed(() => import("@/pages/email"), "EmailPage"),
  },
  {
    id: "sms",
    path: "/dashboard/sms",
    nestedPath: "/sms",
    titleKey: "navigation.sms",
    icon: MessageSquareText,
    permission: "sms.view",
    commercialFeatureCode: "sms_channel",
    sidebarGroup: "ai-platform",
    Page: lazyNamed(() => import("@/pages/sms"), "SmsPage"),
  },
  {
    id: "ai-usage",
    path: "/dashboard/ai-usage",
    nestedPath: "/ai-usage",
    titleKey: "navigation.aiUsage",
    icon: Coins,
    permission: "ai.costs.view",
    commercialFeatureCode: "advanced_reports",
    sidebarGroup: "ai-platform",
    Page: lazyPage(() => import("@/pages/dashboard/ai/ai-usage-page")),
  },
  {
    id: "ai-analytics",
    path: "/dashboard/ai-analytics",
    nestedPath: "/ai-analytics",
    titleKey: "navigation.aiAnalytics",
    icon: Activity,
    permission: "ai.analytics.view",
    platformFeatureKey: PLATFORM_AI_FEATURE_KEY.AI_ANALYTICS,
    commercialFeatureCode: "advanced_reports",
    sidebarGroup: "ai-platform",
    Page: lazyPage(() => import("@/pages/dashboard/ai/ai-analytics-page")),
  },
  {
    id: "customers",
    path: "/dashboard/customers",
    nestedPath: "/customers",
    titleKey: "navigation.customers",
    icon: Users,
    permission: "customers.view",
    Page: lazyPage(() => import("@/pages/dashboard/customers/customers-layout")),
  },
  {
    id: "tickets",
    path: "/dashboard/tickets",
    nestedPath: "/tickets",
    titleKey: "navigation.tickets",
    icon: Ticket,
    permission: "tickets.view",
    commercialFeatureCode: "ticketing",
    Page: lazyNamed(() => import("@/pages/dashboard/tickets-page"), "TicketsPage"),
  },
  {
    id: "bookings",
    path: "/dashboard/bookings",
    nestedPath: "/bookings",
    titleKey: "navigation.bookings",
    icon: CalendarDays,
    permission: "bookings.view",
    commercialFeatureCode: "bookings",
    Page: lazyPage(() => import("@/pages/dashboard/bookings-page")),
  },
  {
    id: "calendar",
    path: "/dashboard/calendar",
    nestedPath: "/calendar",
    titleKey: "navigation.calendar",
    icon: Calendar,
    permission: "bookings.view",
    commercialFeatureCode: "bookings",
    /** Not in main sidebar — entry lives under Settings → Calendar. */
    Page: lazyNamed(() => import("@/pages/dashboard/calendar/calendar-page"), "CalendarPage"),
  },
  {
    id: "scheduling",
    path: "/dashboard/scheduling",
    nestedPath: "/scheduling",
    titleKey: "navigation.scheduling",
    icon: CalendarRange,
    permission: "bookings.view",
    commercialFeatureCode: "bookings",
    /** Not in main sidebar — setup lives under Settings → Scheduling. */
    Page: lazyNamed(() => import("@/pages/dashboard/scheduling/scheduling-page"), "SchedulingPage"),
  },
  {
    id: "product-demos",
    path: "/dashboard/product-demos",
    nestedPath: "/product-demos",
    titleKey: "navigation.productDemos",
    icon: Presentation,
    permission: "product_demos.view",
    Page: lazyNamed(() => import("@/pages/dashboard/product-demos-page"), "ProductDemosPage"),
  },
  {
    id: "universal-operations",
    path: "/dashboard/operations",
    nestedPath: "/operations",
    titleKey: "navigation.universalOperations",
    icon: Briefcase,
    permission: "operations.read",
    commercialFeatureCode: "operations",
    Page: lazyNamed(() => import("@/pages/dashboard/operations/operations-page"), "OperationsPage"),
  },
  {
    id: "leads",
    path: "/dashboard/leads",
    nestedPath: "/leads",
    titleKey: "navigation.leads",
    icon: Target,
    permission: "leads.view",
    commercialFeatureCode: "leads",
    Page: lazyNamed(() => import("@/pages/dashboard/leads-page"), "LeadsPage"),
  },
  {
    id: "opportunities",
    path: "/dashboard/opportunities",
    nestedPath: "/opportunities",
    titleKey: "navigation.opportunities",
    icon: Briefcase,
    permission: "opportunities.view",
    commercialFeatureCode: "opportunities",
    Page: lazyNamed(
      () => import("@/pages/dashboard/opportunities-page"),
      "OpportunitiesPage",
    ),
  },
  {
    id: "products",
    path: "/dashboard/products",
    nestedPath: "/products",
    titleKey: "navigation.products",
    icon: Package,
    permission: "products.view",
    commercialFeatureCode: "opportunities",
    Page: lazyNamed(() => import("@/pages/dashboard/products-page"), "ProductsPage"),
  },
  {
    id: "quotes",
    path: "/dashboard/quotes",
    nestedPath: "/quotes",
    titleKey: "navigation.quotes",
    icon: FileText,
    permission: "quotes.view",
    commercialFeatureCode: "opportunities",
    Page: lazyNamed(() => import("@/pages/dashboard/quotes-page"), "QuotesPage"),
  },
  {
    id: "quotes-send-requests",
    path: "/dashboard/quotes/send-requests",
    nestedPath: "/quotes/send-requests",
    titleKey: "navigation.quoteSendRequests",
    icon: FileText,
    permission: "quotes.send",
    commercialFeatureCode: "opportunities",
    // Inbox moved under Settings → Sales → Quote send approvals.
    Page: lazyNamed(
      () => import("@/pages/dashboard/quotes-send-requests-redirect-page"),
      "QuotesSendRequestsRedirectPage",
    ),
  },
  {
    id: "sales-orders",
    path: "/dashboard/sales-orders",
    nestedPath: "/sales-orders",
    titleKey: "navigation.salesOrders",
    icon: ClipboardList,
    permission: "orders.view",
    commercialFeatureCode: "opportunities",
    Page: lazyNamed(() => import("@/pages/dashboard/sales-orders-page"), "SalesOrdersPage"),
  },
  {
    id: "invoices",
    path: "/dashboard/invoices",
    nestedPath: "/invoices",
    titleKey: "navigation.financialWorkspace",
    icon: FileText,
    permission: "invoices.view",
    commercialFeatureCode: "finance",
    Page: lazyPage(() => import("@/pages/dashboard/invoices-page")),
  },
  {
    id: "financial",
    path: "/dashboard/financial",
    nestedPath: "/financial",
    titleKey: "navigation.financialWorkspace",
    icon: Coins,
    permission: "invoices.view",
    commercialFeatureCode: "finance",
    /** Hidden from sidebar — redirects into unified invoices workspace. */
    Page: lazyNamed(
      () => import("@/pages/dashboard/financial/financial-billing-dashboard-page"),
      "FinancialBillingDashboardPage",
    ),
  },
  {
    id: "executive",
    path: "/dashboard/executive",
    nestedPath: "/executive",
    titleKey: "navigation.executive",
    icon: BarChart3,
    permission: "executive.view",
    commercialFeatureCode: "operations",
    Page: lazyNamed(
      () => import("@/pages/dashboard/executive/executive-dashboard-page"),
      "ExecutiveDashboardPage",
    ),
  },
  {
    id: "organization",
    path: "/dashboard/organization",
    nestedPath: "/organization",
    titleKey: "navigation.organization",
    icon: GitBranch,
    permission: "organization.view",
    commercialFeatureCode: "operations",
    sidebarGroup: "company-hub",
    Page: lazyNamed(
      () => import("@/pages/dashboard/organization/organization-dashboard-page"),
      "OrganizationDashboardPage",
    ),
  },
  {
    id: "integrations",
    path: "/dashboard/integrations",
    nestedPath: "/integrations",
    titleKey: "navigation.integrations",
    icon: Plug,
    permission: "integrations.view",
    commercialFeatureCode: "api_access",
    Page: lazyNamed(
      () => import("@/pages/dashboard/integrations/integrations-dashboard-page"),
      "IntegrationsDashboardPage",
    ),
  },
  {
    id: "marketplace",
    path: "/dashboard/marketplace",
    nestedPath: "/marketplace",
    titleKey: "navigation.marketplace",
    icon: Store,
    permission: "marketplace.view",
    commercialFeatureCode: "api_access",
    Page: lazyNamed(
      () => import("@/pages/dashboard/marketplace/marketplace-dashboard-page"),
      "MarketplaceDashboardPage",
    ),
  },
  {
    id: "companies",
    path: "/dashboard/companies",
    nestedPath: "/companies",
    titleKey: "navigation.companies",
    icon: Building2,
    permission: "companies.view",
    superAdminOnly: true,
    Page: lazyNamed(() => import("@/pages/companies"), "CompaniesPage"),
  },
  {
    id: "platform-ai-operations",
    path: "/dashboard/platform/ai-operations",
    nestedPath: "/platform/ai-operations",
    titleKey: "navigation.platformAiOperations",
    icon: Gauge,
    superAdminOnly: true,
    Page: lazyNamed(
      () => import("@/pages/dashboard/platform/platform-ai-operations-page"),
      "PlatformAiOperationsPage",
    ),
  },
  {
    id: "demo-scenarios",
    path: "/dashboard/demo-scenarios",
    nestedPath: "/demo-scenarios",
    titleKey: "navigation.demoScenarios",
    icon: FlaskConical,
    superAdminOnly: true,
    Page: lazyNamed(() => import("@/pages/dashboard/demo-scenarios-page"), "DemoScenariosPage"),
  },
  {
    id: "workspace",
    path: "/dashboard/workspace-legacy",
    nestedPath: "/workspace-legacy",
    titleKey: "navigation.workspace",
    icon: LayoutGrid,
    permission: "workspace.view",
    /** Not in sidebar — redirects to Company Workspace → Plan & billing. */
    Page: lazyNamed(() => import("@/pages/workspace"), "WorkspacePage"),
  },
  {
    id: "subscriptions",
    path: "/dashboard/subscriptions",
    nestedPath: "/subscriptions",
    titleKey: "navigation.billing",
    icon: CreditCard,
    permission: "subscriptions.view",
    Page: lazyNamed(() => import("@/pages/subscriptions"), "SubscriptionsPage"),
  },
  {
    id: "audit-logs",
    path: "/dashboard/audit-logs",
    nestedPath: "/audit-logs",
    titleKey: "navigation.auditLogs",
    icon: ShieldCheck,
    permission: "audit_logs.view",
    Page: lazyNamed(() => import("@/pages/audit-logs"), "AuditLogsPage"),
  },
  {
    id: "users",
    path: "/dashboard/users",
    nestedPath: "/users",
    titleKey: "navigation.users",
    icon: Users,
    permission: "users.view",
    sidebarGroup: "user-management",
    Page: lazyNamed(() => import("@/pages/users"), "UsersPage"),
  },
  {
    id: "roles",
    path: "/dashboard/roles",
    nestedPath: "/roles",
    titleKey: "navigation.roles",
    icon: ShieldCheck,
    permission: "roles.view",
    sidebarGroup: "user-management",
    Page: lazyNamed(() => import("@/pages/roles"), "RolesPage"),
  },
  {
    id: "whatsapp",
    path: "/dashboard/whatsapp",
    nestedPath: "/whatsapp",
    titleKey: "navigation.whatsapp",
    icon: MessageSquare,
    permission: "whatsapp.view",
    commercialFeatureCode: "whatsapp_channel",
    Page: lazyPage(() => import("@/pages/dashboard/whatsapp-page")),
  },
  {
    id: "ai-assistant",
    path: "/dashboard/ai-assistant",
    nestedPath: "/ai-assistant",
    titleKey: "navigation.aiAssistant",
    icon: Sparkles,
    permission: "ai_assistant.view",
    commercialFeatureCode: "ai_assistant",
    sidebarGroup: "ai-platform",
    Page: lazyNamed(() => import("@/pages/ai-assistant"), "AiAssistantPage"),
  },
  {
    id: "ai-employees",
    path: "/dashboard/agents",
    nestedPath: "/agents",
    titleKey: "navigation.aiEmployees",
    icon: Bot,
    permission: "agents.view",
    platformFeatureKey: PLATFORM_AI_FEATURE_KEY.AI_AGENTS,
    commercialFeatureCode: "ai_employee",
    sidebarGroup: "ai-platform",
    Page: lazyPage(() => import("@/pages/dashboard/agents/agents-page")),
  },
  {
    id: "ai-chat",
    path: "/dashboard/ai-chat",
    nestedPath: "/ai-chat",
    titleKey: "navigation.aiChat",
    icon: Bot,
    permission: "ai_chat.view",
    commercialFeatureCode: "ai_assistant",
    sidebarGroup: "ai-platform",
    Page: lazyPage(() => import("@/pages/dashboard/ai-chat-page")),
  },
  {
    id: "knowledge",
    path: "/dashboard/knowledge",
    nestedPath: "/knowledge",
    titleKey: "navigation.knowledge",
    icon: BookOpen,
    permission: "knowledge.view",
    platformFeatureKey: PLATFORM_AI_FEATURE_KEY.KNOWLEDGE,
    commercialFeatureCode: "ai_employee",
    sidebarGroup: "ai-platform",
    Page: lazyNamed(() => import("@/pages/knowledge"), "KnowledgePage"),
  },
  {
    id: "prompts",
    path: "/dashboard/prompts",
    nestedPath: "/prompts",
    titleKey: "navigation.prompts",
    icon: ScrollText,
    permission: "prompts.view",
    commercialFeatureCode: "ai_employee",
    sidebarGroup: "ai-platform",
    Page: lazyNamed(() => import("@/pages/prompts"), "PromptPage"),
  },
  {
    id: "automation",
    path: "/dashboard/automation",
    nestedPath: "/automation",
    titleKey: "navigation.automation",
    icon: Workflow,
    permission: "automation.view",
    platformFeatureKey: PLATFORM_AI_FEATURE_KEY.AUTOMATION,
    commercialFeatureCode: "workflow_automation",
    sidebarGroup: "ai-platform",
    Page: lazyPage(() => import("@/pages/dashboard/automation-page")),
  },
  {
    id: "reports",
    path: "/dashboard/reports",
    nestedPath: "/reports",
    titleKey: "navigation.reports",
    icon: BarChart3,
    permission: "reports.view",
    commercialFeatureCode: "basic_reports",
    Page: lazyPage(() => import("@/pages/dashboard/reports-page")),
  },
  {
    id: "settings",
    path: "/dashboard/settings",
    nestedPath: "/settings",
    titleKey: "navigation.settings",
    icon: Settings,
    permission: "settings.view",
    Page: lazyPage(() => import("@/pages/dashboard/settings-page")),
  },
] as const;

const ROUTE_BY_ID = new Map<DashboardSectionId, DashboardRouteDefinition>(
  DASHBOARD_ROUTE_REGISTRY.map((route) => [route.id, route]),
);

const ROUTE_BY_NESTED_PATH = new Map<string, DashboardRouteDefinition>(
  DASHBOARD_ROUTE_REGISTRY.map((route) => [route.nestedPath, route]),
);

const ROUTE_BY_ABSOLUTE_PATH = new Map<string, DashboardRouteDefinition>(
  DASHBOARD_ROUTE_REGISTRY.map((route) => [route.path, route]),
);

/** Sidebar order: top-level routes plus grouped entries in display order */
export const DASHBOARD_SIDEBAR_ORDER: readonly (
  | { type: "route"; id: DashboardSectionId }
  | { type: "group"; id: DashboardSidebarGroupId }
)[] = [
  { type: "group", id: "company-hub" },
  { type: "group", id: "restaurants" },
  { type: "group", id: "ai-platform" },
  { type: "route", id: "customers" },
  { type: "route", id: "tickets" },
  { type: "route", id: "universal-operations" },
  { type: "group", id: "sales" },
  { type: "route", id: "invoices" },
  { type: "route", id: "executive" },
  { type: "route", id: "integrations" },
  { type: "route", id: "marketplace" },
  { type: "route", id: "companies" },
  { type: "route", id: "platform-ai-operations" },
  { type: "route", id: "demo-scenarios" },
  { type: "route", id: "subscriptions" },
  { type: "route", id: "audit-logs" },
  { type: "group", id: "user-management" },
  { type: "route", id: "reports" },
  { type: "route", id: "settings" },
];

export function getDashboardRouteById(id: DashboardSectionId): DashboardRouteDefinition {
  const route = ROUTE_BY_ID.get(id);
  if (!route) {
    throw new Error(`Unknown dashboard section: ${id}`);
  }
  return route;
}

export function getDashboardRouteByNestedPath(nestedPath: string): DashboardRouteDefinition | null {
  if (nestedPath === "/" || nestedPath === "") {
    return null;
  }
  const normalized = nestedPath.startsWith("/") ? nestedPath : `/${nestedPath}`;
  return ROUTE_BY_NESTED_PATH.get(normalized) ?? null;
}

export function getDashboardRouteByAbsolutePath(path: string): DashboardRouteDefinition | null {
  for (const route of DASHBOARD_ROUTE_REGISTRY) {
    if (path === route.path || path.startsWith(`${route.path}/`)) {
      return route;
    }
  }
  return null;
}

export function sectionIdFromNestedPath(nestedPath: string): DashboardSectionId | null {
  const exact = getDashboardRouteByNestedPath(nestedPath)?.id;
  if (exact) {
    return exact;
  }
  for (const route of DASHBOARD_ROUTE_REGISTRY) {
    if (nestedPath === route.nestedPath || nestedPath.startsWith(`${route.nestedPath}/`)) {
      return route.id;
    }
  }
  return null;
}

export function sectionIdFromAbsolutePath(path: string): DashboardSectionId | null {
  return getDashboardRouteByAbsolutePath(path)?.id ?? null;
}

export type PlatformFeatureEnabledLookup = (
  featureKey: PlatformAIFeatureKey,
) => boolean | undefined;

/** Commercial entitlement lookup: true | false | undefined (loading/unknown → DENY). */
export type CommercialFeatureEnabledLookup = (featureCode: string) => boolean | undefined;

const RESTAURANT_ROUTE_ANY_PERMISSIONS: Partial<Record<DashboardSectionId, readonly string[]>> = {
  "restaurant-orders": ["restaurant.orders.view", "restaurant.orders.manage", "restaurant.pos.manage"],
  "restaurant-payments": ["restaurant.payments.view", "restaurant.payments.manage"],
  "restaurant-tables": ["restaurant.tables.view", "restaurant.tables.manage", "restaurant.pos.manage"],
  "restaurant-kitchen": ["restaurant.kitchen.view", "restaurant.kitchen.manage"],
  "restaurant-drivers": ["restaurant.drivers.view", "restaurant.drivers.manage", "restaurant.delivery.assign"],
};

export function isDashboardRoutePermitted(
  route: DashboardRouteDefinition,
  isSuperAdmin: boolean,
  hasPermission: (permission: string) => boolean,
  platformFeatureEnabled?: PlatformFeatureEnabledLookup,
  commercialFeatureEnabled?: CommercialFeatureEnabledLookup,
): boolean {
  if (isSuperAdmin) {
    return true;
  }
  if (route.superAdminOnly) {
    return false;
  }
  if (route.permission) {
    if (route.id === "subscriptions") {
      if (!hasPermission(route.permission) && !hasPermission("billing.view")) {
        return false;
      }
    } else if (route.id === "workspace") {
      if (
        !hasPermission("workspace.view") &&
        !hasPermission("billing.view_own") &&
        !hasPermission("subscriptions.view")
      ) {
        return false;
      }
    } else if (route.id === "company") {
      // Match canEnterCompanyWorkspace: full company.view OR subscription/billing-only pay surface.
      if (
        !hasPermission("company.view") &&
        !hasPermission("settings.view") &&
        !hasPermission("settings.edit") &&
        !hasPermission("company.subscription") &&
        !hasPermission("subscriptions.view") &&
        !hasPermission("billing.view_own") &&
        !hasPermission("billing.view")
      ) {
        return false;
      }
    } else if (route.id === "settings") {
      // Settings shell is always reachable so self-service Profile remains available.
      // Individual settings pages enforce their own permissions.
    } else if (route.id === "omnichannel") {
      // Agents pack view_assigned only (migration 372). View All also opens the inbox.
      if (
        !hasPermission("ai.conversations.view")
        && !hasPermission("ai.conversations.view_assigned")
      ) {
        return false;
      }
    } else if (RESTAURANT_ROUTE_ANY_PERMISSIONS[route.id]) {
      const allowed = RESTAURANT_ROUTE_ANY_PERMISSIONS[route.id] ?? [];
      if (!allowed.some((code) => hasPermission(code))) {
        return false;
      }
    } else if (!hasPermission(route.permission)) {
      return false;
    }
  }

  if (route.platformFeatureKey) {
    const enabled = platformFeatureEnabled?.(route.platformFeatureKey);
    // Fail closed: undefined (loading/error/missing) and false both deny.
    if (enabled !== true) {
      return false;
    }
  }

  if (route.commercialFeatureCode) {
    const entitled = commercialFeatureEnabled?.(route.commercialFeatureCode);
    // Fail closed: undefined (loading/error) and false both deny.
    if (entitled !== true) {
      return false;
    }
  }

  if (route.requiresAnyChannelEntitlement) {
    if (!isAnyChannelManagementEntitled(commercialFeatureEnabled)) {
      return false;
    }
  }

  return true;
}

export function getDefaultDashboardRoute(
  isSuperAdmin: boolean,
  hasPermission: (permission: string) => boolean,
): DashboardRouteDefinition | null {
  for (const entry of DASHBOARD_SIDEBAR_ORDER) {
    if (entry.type === "group") {
      const group = DASHBOARD_SIDEBAR_GROUPS.find((item) => item.id === entry.id);
      if (!group) {
        continue;
      }
      for (const childId of group.childIds) {
        const route = getDashboardRouteById(childId);
        if (isDashboardRoutePermitted(route, isSuperAdmin, hasPermission)) {
          return route;
        }
      }
      continue;
    }

    const route = getDashboardRouteById(entry.id);
    if (isDashboardRoutePermitted(route, isSuperAdmin, hasPermission)) {
      return route;
    }
  }

  return null;
}

export function getDefaultDashboardNestedPath(
  isSuperAdmin: boolean,
  hasPermission: (permission: string) => boolean,
): string | null {
  return getDefaultDashboardRoute(isSuperAdmin, hasPermission)?.nestedPath ?? null;
}

export const USER_MANAGEMENT_SECTION_IDS: readonly DashboardSectionId[] = ["users", "roles"];
