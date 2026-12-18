/**
 * Permission-aware home dashboard widget registry.
 * Visibility is derived from exact permission codes + commercial entitlements — never role names.
 */

export type HomeWidgetId =
  | "attention.pending_bookings"
  | "attention.unread_conversations"
  | "attention.unassigned_conversations"
  | "attention.outstanding_invoices"
  | "attention.overdue_invoices"
  | "attention.open_tickets"
  | "attention.leads_follow_up"
  | "kpi.customers_total"
  | "kpi.customers_new"
  | "kpi.collected_revenue"
  | "kpi.outstanding"
  | "kpi.bookings"
  | "kpi.opportunities"
  | "kpi.conversion_rate"
  | "kpi.leads_open"
  | "kpi.products"
  | "kpi.tickets_open"
  | "chart.revenue_trend"
  | "chart.bookings_trend"
  | "chart.bookings_weekly"
  | "chart.booking_status"
  | "chart.customer_growth"
  | "chart.channel_mix"
  | "chart.conversation_status"
  | "chart.pipeline_stages"
  | "chart.invoice_status"
  | "chart.ticket_status"
  | "ops.today_bookings"
  | "ops.pending_bookings"
  | "ops.missed_bookings"
  | "ops.follow_ups"
  | "inbox.summary"
  | "activity.business"
  | "actions.quick"
  | "overview.products"
  | "overview.pipeline"
  | "overview.leads"
  | "overview.invoices"
  | "overview.finance"
  | "overview.support"
  | "insight.ai_vision"
  | "platform.companies";

export type HomeWidgetDefinition = {
  id: HomeWidgetId;
  module: string;
  titleKey: string;
  descriptionKey?: string;
  /** Any-of view permissions (empty = special platform/always with other gates). */
  requiredAnyPermissions: readonly string[];
  requiredAllPermissions?: readonly string[];
  commercialFeatureCode?: string;
  /** Super-admin / platform only */
  platformOnly?: boolean;
  /** Live operational metric — ignore historical date filter */
  liveState?: boolean;
  supportsDateFilter?: boolean;
  createPermission?: string;
  href?: string;
  hideWhenZero?: boolean;
};

export const HOME_WIDGET_REGISTRY: readonly HomeWidgetDefinition[] = [
  {
    id: "attention.pending_bookings",
    module: "bookings",
    titleKey: "dashboard.home.smart.attention.pendingBookings",
    requiredAnyPermissions: ["bookings.view", "operations.read"],
    commercialFeatureCode: "bookings",
    liveState: true,
    hideWhenZero: true,
    href: "/operations/queue",
  },
  {
    id: "attention.unread_conversations",
    module: "omnichannel",
    titleKey: "dashboard.home.smart.attention.unreadConversations",
    requiredAnyPermissions: ["ai.conversations.view", "ai.conversations.view_assigned"],
    commercialFeatureCode: "omnichannel",
    liveState: true,
    hideWhenZero: true,
    href: "/omnichannel",
  },
  {
    id: "attention.unassigned_conversations",
    module: "omnichannel",
    titleKey: "dashboard.home.smart.attention.unassignedConversations",
    requiredAnyPermissions: ["handoff.manage", "users.view"],
    requiredAllPermissions: ["ai.conversations.view"],
    commercialFeatureCode: "omnichannel",
    liveState: true,
    hideWhenZero: true,
    href: "/omnichannel",
  },
  {
    id: "attention.outstanding_invoices",
    module: "finance",
    titleKey: "dashboard.home.smart.attention.outstandingInvoices",
    requiredAnyPermissions: ["invoices.view"],
    commercialFeatureCode: "finance",
    liveState: true,
    hideWhenZero: true,
    href: "/invoices",
  },
  {
    id: "attention.overdue_invoices",
    module: "finance",
    titleKey: "dashboard.home.smart.attention.overdueInvoices",
    requiredAnyPermissions: ["invoices.view"],
    commercialFeatureCode: "finance",
    liveState: true,
    hideWhenZero: true,
    href: "/invoices",
  },
  {
    id: "attention.open_tickets",
    module: "tickets",
    titleKey: "dashboard.home.smart.attention.openTickets",
    requiredAnyPermissions: ["tickets.view"],
    commercialFeatureCode: "ticketing",
    liveState: true,
    hideWhenZero: true,
    href: "/tickets",
  },
  {
    id: "attention.leads_follow_up",
    module: "leads",
    titleKey: "dashboard.home.smart.attention.leadsFollowUp",
    requiredAnyPermissions: ["leads.view"],
    commercialFeatureCode: "leads",
    liveState: true,
    hideWhenZero: true,
    href: "/leads",
  },
  {
    id: "kpi.customers_total",
    module: "customers",
    titleKey: "dashboard.home.smart.kpi.customersTotal",
    requiredAnyPermissions: ["customers.view"],
    supportsDateFilter: false,
    href: "/customers",
  },
  {
    id: "kpi.customers_new",
    module: "customers",
    titleKey: "dashboard.home.smart.kpi.customersNew",
    requiredAnyPermissions: ["customers.view"],
    supportsDateFilter: true,
    href: "/customers",
  },
  {
    id: "kpi.collected_revenue",
    module: "finance",
    titleKey: "dashboard.home.smart.kpi.collectedRevenue",
    requiredAnyPermissions: ["invoices.view", "reports.view"],
    commercialFeatureCode: "finance",
    supportsDateFilter: true,
    href: "/invoices",
  },
  {
    id: "kpi.outstanding",
    module: "finance",
    titleKey: "dashboard.home.smart.kpi.outstanding",
    requiredAnyPermissions: ["invoices.view"],
    commercialFeatureCode: "finance",
    liveState: true,
    href: "/invoices",
  },
  {
    id: "kpi.bookings",
    module: "bookings",
    titleKey: "dashboard.home.smart.kpi.bookings",
    requiredAnyPermissions: ["bookings.view"],
    commercialFeatureCode: "bookings",
    supportsDateFilter: true,
    href: "/operations",
  },
  {
    id: "kpi.opportunities",
    module: "sales",
    titleKey: "dashboard.home.smart.kpi.opportunities",
    requiredAnyPermissions: ["opportunities.view"],
    commercialFeatureCode: "opportunities",
    supportsDateFilter: true,
    href: "/opportunities",
  },
  {
    id: "kpi.conversion_rate",
    module: "sales",
    titleKey: "dashboard.home.smart.kpi.conversionRate",
    requiredAnyPermissions: ["opportunities.view"],
    commercialFeatureCode: "opportunities",
    supportsDateFilter: true,
    href: "/opportunities",
  },
  {
    id: "kpi.leads_open",
    module: "leads",
    titleKey: "dashboard.home.smart.kpi.leadsOpen",
    requiredAnyPermissions: ["leads.view"],
    commercialFeatureCode: "leads",
    hideWhenZero: true,
    href: "/leads",
  },
  {
    id: "kpi.products",
    module: "products",
    titleKey: "dashboard.home.smart.kpi.products",
    requiredAnyPermissions: ["products.view"],
    commercialFeatureCode: "opportunities",
    hideWhenZero: true,
    href: "/products",
  },
  {
    id: "kpi.tickets_open",
    module: "tickets",
    titleKey: "dashboard.home.smart.kpi.ticketsOpen",
    requiredAnyPermissions: ["tickets.view"],
    commercialFeatureCode: "ticketing",
    liveState: true,
    hideWhenZero: true,
    href: "/tickets",
  },
  {
    id: "chart.revenue_trend",
    module: "finance",
    titleKey: "dashboard.home.smart.charts.revenueTrend",
    requiredAnyPermissions: ["invoices.view", "reports.view"],
    commercialFeatureCode: "finance",
    supportsDateFilter: true,
  },
  {
    id: "chart.bookings_trend",
    module: "bookings",
    titleKey: "dashboard.home.smart.charts.bookingsTrend",
    requiredAnyPermissions: ["bookings.view"],
    commercialFeatureCode: "bookings",
    supportsDateFilter: true,
  },
  {
    id: "chart.bookings_weekly",
    module: "bookings",
    titleKey: "dashboard.home.smart.charts.bookingsWeekly",
    requiredAnyPermissions: ["bookings.view"],
    commercialFeatureCode: "bookings",
    supportsDateFilter: true,
  },
  {
    id: "chart.customer_growth",
    module: "customers",
    titleKey: "dashboard.home.smart.charts.customerGrowth",
    requiredAnyPermissions: ["customers.view"],
    supportsDateFilter: true,
  },
  {
    id: "chart.channel_mix",
    module: "omnichannel",
    titleKey: "dashboard.home.smart.charts.channelMix",
    requiredAnyPermissions: ["ai.conversations.view", "ai.conversations.view_assigned", "channels.view"],
    commercialFeatureCode: "omnichannel",
    supportsDateFilter: false,
  },
  {
    id: "chart.booking_status",
    module: "bookings",
    titleKey: "dashboard.home.smart.charts.bookingStatus",
    requiredAnyPermissions: ["bookings.view"],
    commercialFeatureCode: "bookings",
    supportsDateFilter: true,
  },
  {
    id: "chart.conversation_status",
    module: "omnichannel",
    titleKey: "dashboard.home.smart.charts.conversationStatus",
    requiredAnyPermissions: ["ai.conversations.view", "ai.conversations.view_assigned"],
    commercialFeatureCode: "omnichannel",
    supportsDateFilter: false,
    liveState: true,
  },
  {
    id: "chart.pipeline_stages",
    module: "sales",
    titleKey: "dashboard.home.smart.charts.pipelineStages",
    requiredAnyPermissions: ["opportunities.view"],
    commercialFeatureCode: "opportunities",
    supportsDateFilter: false,
    liveState: true,
  },
  {
    id: "chart.invoice_status",
    module: "finance",
    titleKey: "dashboard.home.smart.charts.invoiceStatus",
    requiredAnyPermissions: ["invoices.view"],
    commercialFeatureCode: "finance",
    supportsDateFilter: false,
    liveState: true,
  },
  {
    id: "chart.ticket_status",
    module: "tickets",
    titleKey: "dashboard.home.smart.charts.ticketStatus",
    requiredAnyPermissions: ["tickets.view"],
    commercialFeatureCode: "ticketing",
    supportsDateFilter: false,
    liveState: true,
  },
  {
    id: "ops.today_bookings",
    module: "bookings",
    titleKey: "dashboard.home.smart.ops.todayBookings",
    requiredAnyPermissions: ["bookings.view", "operations.read"],
    commercialFeatureCode: "bookings",
    liveState: true,
    href: "/operations",
  },
  {
    id: "ops.pending_bookings",
    module: "bookings",
    titleKey: "dashboard.home.smart.ops.pendingBookings",
    requiredAnyPermissions: ["operations.read", "bookings.view"],
    commercialFeatureCode: "operations",
    liveState: true,
    href: "/operations/queue",
  },
  {
    id: "ops.missed_bookings",
    module: "bookings",
    titleKey: "dashboard.home.smart.ops.missedBookings",
    requiredAnyPermissions: ["operations.read", "bookings.view"],
    commercialFeatureCode: "bookings",
    liveState: true,
    href: "/operations",
  },
  {
    id: "ops.follow_ups",
    module: "operations",
    titleKey: "dashboard.home.smart.ops.followUps",
    requiredAnyPermissions: [
      "bookings.view",
      "leads.view",
      "operations.read",
      "invoices.view",
    ],
    liveState: true,
  },
  {
    id: "inbox.summary",
    module: "omnichannel",
    titleKey: "dashboard.home.smart.inbox.summary",
    requiredAnyPermissions: ["ai.conversations.view", "ai.conversations.view_assigned"],
    commercialFeatureCode: "omnichannel",
    liveState: true,
    href: "/omnichannel",
  },
  {
    id: "activity.business",
    module: "activity",
    titleKey: "dashboard.home.smart.activity.title",
    requiredAnyPermissions: [
      "customers.view",
      "bookings.view",
      "invoices.view",
      "operations.read",
    ],
    liveState: true,
  },
  {
    id: "actions.quick",
    module: "actions",
    titleKey: "dashboard.home.smart.actions.title",
    requiredAnyPermissions: [],
  },
  {
    id: "overview.products",
    module: "products",
    titleKey: "dashboard.home.smart.overview.products",
    requiredAnyPermissions: ["products.view"],
    commercialFeatureCode: "opportunities",
    liveState: true,
    href: "/products",
  },
  {
    id: "overview.pipeline",
    module: "sales",
    titleKey: "dashboard.home.smart.overview.pipeline",
    requiredAnyPermissions: ["opportunities.view"],
    commercialFeatureCode: "opportunities",
    liveState: true,
    href: "/opportunities",
  },
  {
    id: "overview.leads",
    module: "leads",
    titleKey: "dashboard.home.smart.overview.leads",
    requiredAnyPermissions: ["leads.view"],
    commercialFeatureCode: "leads",
    liveState: true,
    href: "/leads",
  },
  {
    id: "overview.invoices",
    module: "finance",
    titleKey: "dashboard.home.smart.overview.invoices",
    requiredAnyPermissions: ["invoices.view"],
    commercialFeatureCode: "finance",
    liveState: true,
    href: "/invoices",
  },
  {
    id: "overview.finance",
    module: "finance",
    titleKey: "dashboard.home.smart.overview.finance",
    requiredAnyPermissions: ["invoices.view", "reports.view"],
    commercialFeatureCode: "finance",
    liveState: true,
    href: "/invoices",
  },
  {
    id: "overview.support",
    module: "tickets",
    titleKey: "dashboard.home.smart.overview.support",
    requiredAnyPermissions: ["tickets.view"],
    commercialFeatureCode: "ticketing",
    liveState: true,
    href: "/tickets",
  },
  {
    id: "insight.ai_vision",
    module: "intelligence",
    titleKey: "dashboard.home.smart.aiVision.title",
    requiredAnyPermissions: [
      "ai_chat.view",
      "reports.view",
      "ai.conversations.view",
      "ai.conversations.view_assigned",
      "bookings.view",
      "invoices.view",
      "leads.view",
      "customers.view",
    ],
    liveState: true,
  },
  {
    id: "platform.companies",
    module: "platform",
    titleKey: "dashboard.home.smart.platform.companies",
    requiredAnyPermissions: ["companies.view"],
    platformOnly: true,
    liveState: true,
    href: "/companies",
  },
] as const;

export type HomeAccessContext = {
  isSuperAdmin: boolean;
  hasPermission: (code: string) => boolean;
  commercialFeatureEnabled?: (code: string) => boolean | undefined;
  /** Tenant company selected — false for platform operators with null company_id. */
  hasCompanyContext?: boolean;
};

export function isHomeWidgetVisible(
  widget: HomeWidgetDefinition,
  access: HomeAccessContext,
): boolean {
  const hasCompany = access.hasCompanyContext !== false;

  // Platform-only operators: never mix tenant operational widgets without a company context.
  if (access.isSuperAdmin && !hasCompany) {
    return widget.platformOnly === true;
  }

  if (access.isSuperAdmin) {
    return true;
  }
  if (widget.platformOnly) {
    return widget.requiredAnyPermissions.some((code) => access.hasPermission(code));
  }
  if (!hasCompany) {
    return false;
  }
  if (widget.commercialFeatureCode) {
    if (access.commercialFeatureEnabled?.(widget.commercialFeatureCode) !== true) {
      return false;
    }
  }
  if (widget.requiredAllPermissions?.length) {
    if (!widget.requiredAllPermissions.every((code) => access.hasPermission(code))) {
      return false;
    }
  }
  if (widget.requiredAnyPermissions.length === 0) {
    return true;
  }
  return widget.requiredAnyPermissions.some((code) => access.hasPermission(code));
}

export function listVisibleHomeWidgets(access: HomeAccessContext): HomeWidgetDefinition[] {
  return HOME_WIDGET_REGISTRY.filter((widget) => isHomeWidgetVisible(widget, access));
}

/** Permission-aware module shortcuts for "My Workspace". */
export type WorkspaceShortcutId =
  | "workspace.inbox"
  | "workspace.customers"
  | "workspace.products"
  | "workspace.bookings"
  | "workspace.invoices"
  | "workspace.leads"
  | "workspace.opportunities"
  | "workspace.tickets"
  | "workspace.companies";

export type WorkspaceShortcutDefinition = {
  id: WorkspaceShortcutId;
  titleKey: string;
  href: string;
  requiredAnyPermissions: readonly string[];
  commercialFeatureCode?: string;
  platformOnly?: boolean;
};

export const HOME_WORKSPACE_SHORTCUTS: readonly WorkspaceShortcutDefinition[] = [
  {
    id: "workspace.inbox",
    titleKey: "dashboard.home.smart.workspace.inbox",
    href: "/omnichannel",
    requiredAnyPermissions: ["ai.conversations.view", "ai.conversations.view_assigned"],
    commercialFeatureCode: "omnichannel",
  },
  {
    id: "workspace.customers",
    titleKey: "dashboard.home.smart.workspace.customers",
    href: "/customers",
    requiredAnyPermissions: ["customers.view"],
  },
  {
    id: "workspace.products",
    titleKey: "dashboard.home.smart.workspace.products",
    href: "/products",
    requiredAnyPermissions: ["products.view"],
    commercialFeatureCode: "opportunities",
  },
  {
    id: "workspace.bookings",
    titleKey: "dashboard.home.smart.workspace.bookings",
    /** Prefer bookings route — `/operations` requires `operations.read` + operations entitlement. */
    href: "/bookings",
    requiredAnyPermissions: ["bookings.view"],
    commercialFeatureCode: "bookings",
  },
  {
    id: "workspace.invoices",
    titleKey: "dashboard.home.smart.workspace.invoices",
    href: "/invoices",
    requiredAnyPermissions: ["invoices.view"],
    commercialFeatureCode: "finance",
  },
  {
    id: "workspace.leads",
    titleKey: "dashboard.home.smart.workspace.leads",
    href: "/leads",
    requiredAnyPermissions: ["leads.view"],
    commercialFeatureCode: "leads",
  },
  {
    id: "workspace.opportunities",
    titleKey: "dashboard.home.smart.workspace.opportunities",
    href: "/opportunities",
    requiredAnyPermissions: ["opportunities.view"],
    commercialFeatureCode: "opportunities",
  },
  {
    id: "workspace.tickets",
    titleKey: "dashboard.home.smart.workspace.tickets",
    href: "/tickets",
    requiredAnyPermissions: ["tickets.view"],
    commercialFeatureCode: "ticketing",
  },
  {
    id: "workspace.companies",
    titleKey: "dashboard.home.smart.workspace.companies",
    href: "/companies",
    requiredAnyPermissions: ["companies.view"],
    platformOnly: true,
  },
];

export function listVisibleWorkspaceShortcuts(
  access: HomeAccessContext,
): WorkspaceShortcutDefinition[] {
  return HOME_WORKSPACE_SHORTCUTS.filter((item) => {
    const hasCompany = access.hasCompanyContext !== false;
    if (access.isSuperAdmin && !hasCompany) {
      return item.platformOnly === true;
    }
    if (access.isSuperAdmin) return true;
    if (item.platformOnly) {
      return item.requiredAnyPermissions.some((code) => access.hasPermission(code));
    }
    if (!hasCompany) return false;
    if (item.commercialFeatureCode) {
      if (access.commercialFeatureEnabled?.(item.commercialFeatureCode) !== true) {
        return false;
      }
    }
    return item.requiredAnyPermissions.some((code) => access.hasPermission(code));
  });
}

/**
 * First authorized operational destination for the Welcome CTA.
 * Prefer inbox → customers → bookings → products → sales/finance modules.
 * Never return `/operations` unless the caller has `operations.read`.
 */
export function resolveHomeWorkspaceDestination(
  access: HomeAccessContext,
): { href: string; titleKey: string } | null {
  const preferredOrder: WorkspaceShortcutId[] = [
    "workspace.inbox",
    "workspace.customers",
    "workspace.bookings",
    "workspace.products",
    "workspace.leads",
    "workspace.opportunities",
    "workspace.invoices",
    "workspace.tickets",
    "workspace.companies",
  ];
  const visible = listVisibleWorkspaceShortcuts(access);
  // Only expose Universal Operations when both permission and entitlement allow it.
  const canUseOperations =
    access.isSuperAdmin
    || (
      access.hasPermission("operations.read")
      && access.commercialFeatureEnabled?.("operations") === true
    );
  for (const id of preferredOrder) {
    const match = visible.find((item) => item.id === id);
    if (!match) continue;
    if (match.href.startsWith("/operations") && !canUseOperations) continue;
    return { href: match.href, titleKey: match.titleKey };
  }
  if (canUseOperations) {
    return { href: "/operations", titleKey: "dashboard.home.smart.workspace.bookings" };
  }
  return null;
}

export type QuickActionId =
  | "customer.create"
  | "booking.create"
  | "invoice.create"
  | "product.create"
  | "lead.create"
  | "opportunity.create"
  | "ticket.create"
  | "inbox.send"
  | "campaign.create";

export type QuickActionDefinition = {
  id: QuickActionId;
  titleKey: string;
  permission: string;
  commercialFeatureCode?: string;
  /** Alternative: any of these permissions */
  anyPermissions?: readonly string[];
  href?: string;
  modal?: "customer" | "booking" | "invoice";
};

export const HOME_QUICK_ACTIONS: readonly QuickActionDefinition[] = [
  {
    id: "booking.create",
    titleKey: "dashboard.home.smart.actions.newBooking",
    permission: "bookings.create",
    commercialFeatureCode: "bookings",
    modal: "booking",
  },
  {
    id: "customer.create",
    titleKey: "dashboard.home.smart.actions.addCustomer",
    permission: "customers.create",
    modal: "customer",
  },
  {
    id: "inbox.send",
    titleKey: "dashboard.home.smart.actions.sendMessage",
    permission: "ai.conversations.reply",
    commercialFeatureCode: "omnichannel",
    href: "/omnichannel",
  },
  {
    id: "invoice.create",
    titleKey: "dashboard.home.smart.actions.newInvoice",
    permission: "invoices.create",
    commercialFeatureCode: "finance",
    modal: "invoice",
  },
  {
    id: "lead.create",
    titleKey: "dashboard.home.smart.actions.createLead",
    permission: "leads.create",
    commercialFeatureCode: "leads",
    href: "/leads",
  },
  {
    id: "opportunity.create",
    titleKey: "dashboard.home.smart.actions.createOpportunity",
    permission: "opportunities.create",
    commercialFeatureCode: "opportunities",
    href: "/opportunities",
  },
  {
    id: "product.create",
    titleKey: "dashboard.home.smart.actions.addProduct",
    permission: "products.create",
    commercialFeatureCode: "opportunities",
    href: "/products",
  },
  {
    id: "ticket.create",
    titleKey: "dashboard.home.smart.actions.createTicket",
    permission: "tickets.create",
    anyPermissions: ["tickets.create", "tickets.manage"],
    commercialFeatureCode: "ticketing",
    href: "/tickets",
  },
  {
    id: "campaign.create",
    titleKey: "dashboard.home.smart.actions.createCampaign",
    permission: "campaigns.create",
    commercialFeatureCode: "campaigns",
    href: "/campaigns/new",
  },
];

export function listVisibleQuickActions(access: HomeAccessContext): QuickActionDefinition[] {
  return HOME_QUICK_ACTIONS.filter((action) => {
    const hasCompany = access.hasCompanyContext !== false;
    // Platform operators without a tenant company should not see tenant create actions.
    if (access.isSuperAdmin && !hasCompany) return false;
    if (access.isSuperAdmin) return true;
    if (action.commercialFeatureCode) {
      if (access.commercialFeatureEnabled?.(action.commercialFeatureCode) !== true) {
        return false;
      }
    }
    if (action.anyPermissions?.length) {
      return action.anyPermissions.some((code) => access.hasPermission(code));
    }
    return access.hasPermission(action.permission);
  });
}
