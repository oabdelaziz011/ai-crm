import type { HomeWidgetId } from "@/lib/dashboard/home/widget-registry";

export type HomeAiSuggestionSeverity = "info" | "warning" | "success";

export type HomeAiSuggestion = {
  id: string;
  severity: HomeAiSuggestionSeverity;
  titleKey: string;
  bodyKey: string;
  bodyParams?: Record<string, string | number>;
  href: string;
  ctaKey: string;
};

export type HomeAiSuggestionCounts = {
  conversationsWaitingOnMe: number | null;
  conversationsUnread: number | null;
  invoicesOverdueCount: number | null;
  bookingsPending: number | null;
  leadsOpen: number | null;
  bookingsToday: number | null;
  customersTotal: number | null;
};

export type HomeGrowthSuggestionCounts = {
  invoicesOverdueCount: number | null;
  invoicesOutstandingAmount: number | null;
  leadsOpen: number | null;
  pipelineOpenCount: number | null;
  pipelineValue: number | null;
  customersNew: number | null;
  bookingsPending: number | null;
  collectedRevenue: number | null;
};

/**
 * Deterministic AI Vision suggestions from live home aggregates.
 * Only emits items the caller is allowed to see (via visible widget ids).
 */
export function deriveHomeAiSuggestions(
  counts: HomeAiSuggestionCounts,
  visible: ReadonlySet<HomeWidgetId>,
  limit = 3,
): HomeAiSuggestion[] {
  const out: HomeAiSuggestion[] = [];

  const waiting =
    counts.conversationsWaitingOnMe
    ?? (visible.has("inbox.summary") ? counts.conversationsUnread : null);
  if (
    visible.has("inbox.summary")
    && waiting != null
    && waiting > 0
  ) {
    out.push({
      id: "waiting-inbox",
      severity: "warning",
      titleKey: "dashboard.home.smart.aiVision.waitingTitle",
      bodyKey: "dashboard.home.smart.aiVision.waitingBody",
      bodyParams: { count: waiting },
      href: "/omnichannel",
      ctaKey: "dashboard.home.smart.aiVision.ctaInbox",
    });
  }

  if (
    visible.has("attention.overdue_invoices")
    && (counts.invoicesOverdueCount ?? 0) > 0
  ) {
    out.push({
      id: "overdue-invoices",
      severity: "warning",
      titleKey: "dashboard.home.executive.aiInsight.overdueTitle",
      bodyKey: "dashboard.home.executive.aiInsight.overdueBody",
      bodyParams: { count: counts.invoicesOverdueCount ?? 0 },
      href: "/invoices",
      ctaKey: "dashboard.home.smart.aiVision.ctaInvoices",
    });
  }

  if (
    (visible.has("attention.pending_bookings") || visible.has("kpi.bookings"))
    && (counts.bookingsPending ?? 0) > 0
  ) {
    out.push({
      id: "pending-bookings",
      severity: "warning",
      titleKey: "dashboard.home.executive.aiInsight.pendingTitle",
      bodyKey: "dashboard.home.executive.aiInsight.pendingBody",
      bodyParams: { count: counts.bookingsPending ?? 0 },
      href: "/bookings",
      ctaKey: "dashboard.home.smart.aiVision.ctaBookings",
    });
  }

  if (
    visible.has("attention.leads_follow_up")
    && (counts.leadsOpen ?? 0) > 0
  ) {
    out.push({
      id: "leads-follow-up",
      severity: "info",
      titleKey: "dashboard.home.smart.aiVision.leadsTitle",
      bodyKey: "dashboard.home.smart.aiVision.leadsBody",
      bodyParams: { count: counts.leadsOpen ?? 0 },
      href: "/leads",
      ctaKey: "dashboard.home.smart.aiVision.ctaLeads",
    });
  }

  if (out.length === 0) {
    out.push({
      id: "steady",
      severity: "success",
      titleKey: "dashboard.home.executive.aiInsight.defaultTitle",
      bodyKey: "dashboard.home.executive.aiInsight.defaultBody",
      bodyParams: {
        today: counts.bookingsToday ?? 0,
        customers: counts.customersTotal ?? 0,
      },
      href: "/customers",
      ctaKey: "dashboard.home.smart.aiVision.ctaCustomers",
    });
  }

  return out.slice(0, Math.max(1, limit));
}

/**
 * Deterministic growth / revenue suggestions for the home middle column.
 * Permission-scoped via visible widget ids — never invents metrics.
 */
export function deriveHomeGrowthSuggestions(
  counts: HomeGrowthSuggestionCounts,
  visible: ReadonlySet<HomeWidgetId>,
  limit = 3,
): HomeAiSuggestion[] {
  const out: HomeAiSuggestion[] = [];

  if (
    visible.has("attention.overdue_invoices")
    && (counts.invoicesOverdueCount ?? 0) > 0
  ) {
    out.push({
      id: "collect-overdue",
      severity: "warning",
      titleKey: "dashboard.home.smart.aiGrowth.collectTitle",
      bodyKey: "dashboard.home.smart.aiGrowth.collectBody",
      bodyParams: { count: counts.invoicesOverdueCount ?? 0 },
      href: "/invoices",
      ctaKey: "dashboard.home.smart.aiGrowth.ctaInvoices",
    });
  } else if (
    (visible.has("kpi.outstanding") || visible.has("kpi.collected_revenue"))
    && (counts.invoicesOutstandingAmount ?? 0) > 0
  ) {
    out.push({
      id: "collect-outstanding",
      severity: "info",
      titleKey: "dashboard.home.smart.aiGrowth.outstandingTitle",
      bodyKey: "dashboard.home.smart.aiGrowth.outstandingBody",
      href: "/invoices",
      ctaKey: "dashboard.home.smart.aiGrowth.ctaInvoices",
    });
  }

  if (
    visible.has("chart.pipeline_stages")
    && (counts.pipelineOpenCount ?? 0) > 0
  ) {
    out.push({
      id: "advance-pipeline",
      severity: "info",
      titleKey: "dashboard.home.smart.aiGrowth.pipelineTitle",
      bodyKey: "dashboard.home.smart.aiGrowth.pipelineBody",
      bodyParams: { count: counts.pipelineOpenCount ?? 0 },
      href: "/leads",
      ctaKey: "dashboard.home.smart.aiGrowth.ctaPipeline",
    });
  }

  if (
    visible.has("attention.leads_follow_up")
    && (counts.leadsOpen ?? 0) > 0
  ) {
    out.push({
      id: "convert-leads",
      severity: "info",
      titleKey: "dashboard.home.smart.aiGrowth.leadsTitle",
      bodyKey: "dashboard.home.smart.aiGrowth.leadsBody",
      bodyParams: { count: counts.leadsOpen ?? 0 },
      href: "/leads",
      ctaKey: "dashboard.home.smart.aiGrowth.ctaLeads",
    });
  }

  if (
    visible.has("kpi.customers_new")
    && counts.customersNew != null
    && counts.customersNew === 0
  ) {
    out.push({
      id: "acquire-customers",
      severity: "warning",
      titleKey: "dashboard.home.smart.aiGrowth.acquireTitle",
      bodyKey: "dashboard.home.smart.aiGrowth.acquireBody",
      href: "/customers",
      ctaKey: "dashboard.home.smart.aiGrowth.ctaCustomers",
    });
  }

  if (
    (visible.has("attention.pending_bookings") || visible.has("kpi.bookings"))
    && (counts.bookingsPending ?? 0) > 0
  ) {
    out.push({
      id: "confirm-bookings",
      severity: "info",
      titleKey: "dashboard.home.smart.aiGrowth.bookingsTitle",
      bodyKey: "dashboard.home.smart.aiGrowth.bookingsBody",
      bodyParams: { count: counts.bookingsPending ?? 0 },
      href: "/bookings",
      ctaKey: "dashboard.home.smart.aiGrowth.ctaBookings",
    });
  }

  if (out.length === 0) {
    out.push({
      id: "grow-steady",
      severity: "success",
      titleKey: "dashboard.home.smart.aiGrowth.defaultTitle",
      bodyKey: "dashboard.home.smart.aiGrowth.defaultBody",
      href: visible.has("overview.products") ? "/products" : "/customers",
      ctaKey: visible.has("overview.products")
        ? "dashboard.home.smart.aiGrowth.ctaProducts"
        : "dashboard.home.smart.aiGrowth.ctaCustomers",
    });
  }

  return out.slice(0, Math.max(1, limit));
}
