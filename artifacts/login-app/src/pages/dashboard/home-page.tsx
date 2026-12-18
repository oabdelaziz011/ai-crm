import {
  lazy,
  Suspense,
  useMemo,
  useState,
  type ElementType,
} from "react";
import { format, formatDistanceToNow } from "date-fns";
import { resolveDateFnsLocale } from "@/lib/i18n/date-fns-locale";
import { useLocation } from "wouter";
import {
  AlertTriangle,
  CalendarDays,
  CalendarPlus,
  DollarSign,
  FileText,
  Inbox,
  Mail,
  MessageSquare,
  Package,
  Send,
  Target,
  Ticket,
  UserCheck,
  UserPlus,
  Users,
  type LucideIcon,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { useAuth } from "@/context/auth-context";
import { DashboardTrialBanner } from "@/components/dashboard/dashboard-trial-banner";
import { DashboardSubscriptionPaymentBanner } from "@/components/dashboard/dashboard-subscription-payment-banner";
import { CompanySaasPaymentPanel } from "@/components/company-workspace/company-saas-payment-panel";
import { useCompanyIdentity } from "@/hooks/company-workspace/use-company-identity";
import { useCompanySubscription } from "@/hooks/billing/use-company-subscriptions";
import { useWorkspaceBillingSummary } from "@/hooks/workspace/use-workspace-billing-summary";
import { useCustomers } from "@/hooks/use-customers";
import { useBookings } from "@/hooks/use-bookings";
import { useInvoices } from "@/hooks/use-invoices";
import { useAuthUser } from "@/hooks/use-rbac";
import { useCommercialFeatureLookup } from "@/hooks/billing/use-commercial-feature-lookup";
import { CustomerModal } from "@/components/dashboard/customer-modal";
import { BookingModal } from "@/components/dashboard/booking-modal";
import { InvoiceModal } from "@/components/dashboard/invoice-modal";
import {
  DashboardCard,
  DashboardErrorBanner,
} from "@/components/dashboard/ui";
import {
  canInitiateCompanyOnlinePayment,
  canUpdateCompany,
  canViewCompanySubscription,
} from "@/lib/company-workspace/permissions";
import { resolveTrialBanner } from "@/lib/dashboard/resolve-trial-banner";
import { resolveSubscriptionPaymentNotice } from "@/lib/dashboard/resolve-subscription-payment-notice";
import type { CompanySubscription } from "@/lib/billing/types";
import {
  buildActivityTimeline,
  buildMonthBuckets,
  comparePeriods,
  monthlyBookings,
  monthlyRevenue,
} from "@/lib/dashboard/executive-metrics";
import {
  buildBookingsChartMonths,
  seriesHasPositiveValues,
} from "@/lib/dashboard/home/home-chart-series";
import {
  HOME_DATE_RANGE_OPTIONS,
  type HomeDateRangeKey,
} from "@/lib/dashboard/home/date-range";
import {
  listVisibleQuickActions,
  resolveHomeWorkspaceDestination,
  type HomeAccessContext,
  type HomeWidgetId,
  type QuickActionId,
} from "@/lib/dashboard/home/widget-registry";
import { useHomeDashboardSummary } from "@/lib/dashboard/home/use-home-dashboard-summary";
import { HomeKpiCard, HomeKpiSkeleton } from "@/components/dashboard/home/home-kpi-card";
import { HomeWelcomePanel } from "@/components/dashboard/home/home-welcome-panel";
import { HomeMyFocus, type HomeFocusItem } from "@/components/dashboard/home/home-my-focus";
import { HomeSectionHeader } from "@/components/dashboard/home/home-section-header";
import {
  HomeQuickActionsGrid,
  HomeLatestActivityList,
} from "@/components/dashboard/home/home-ops-widgets";
import { HomeInboxCommand } from "@/components/dashboard/home/home-inbox-command";
import { HomeServicesPulse, type HomeServiceTile } from "@/components/dashboard/home/home-services-pulse";
import { HomeAiVision } from "@/components/dashboard/home/home-ai-vision";
import {
  deriveHomeAiSuggestions,
  deriveHomeGrowthSuggestions,
} from "@/lib/dashboard/home/derive-home-ai-suggestions";
import { QueryRefreshIndicator } from "@/components/ui/query-refresh-indicator";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { formatCompanyMoney } from "@/lib/currency/format-money";

const HomeBookingsBarChart = lazy(() =>
  import("@/components/dashboard/home/home-bookings-bar-chart").then((m) => ({
    default: m.HomeBookingsBarChart,
  })),
);
const HomeRevenueAreaChart = lazy(() =>
  import("@/components/dashboard/home/home-revenue-area-chart").then((m) => ({
    default: m.HomeRevenueAreaChart,
  })),
);
const HomeHorizontalBarsChart = lazy(() =>
  import("@/components/dashboard/home/home-horizontal-bars-chart").then((m) => ({
    default: m.HomeHorizontalBarsChart,
  })),
);

function fmtMoneyExact(amount: number): string {
  return formatCompanyMoney(amount, undefined, undefined, {
    preferCode: true,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function centsToMajor(cents: number | null | undefined): number | null {
  if (cents == null) return null;
  return Number(cents) / 100;
}

function trendFromCounts(current: number, previous: number) {
  const trend = comparePeriods(current, previous);
  if (current === 0 && previous === 0) return null;
  return {
    changePct: trend.changePct,
    trendUp: trend.trendUp,
    comparisonLabel: trend.comparisonLabel,
  };
}

function channelLabelKey(channel: string): string {
  const key = channel.toLowerCase();
  if (key.includes("whatsapp") || key === "wa") return "whatsapp";
  if (key.includes("email") || key === "mail") return "email";
  if (
    key.includes("web")
    || key.includes("site")
    || key.includes("chat")
    || key === "widget"
  ) {
    return "web";
  }
  return "other";
}

const QUICK_ACTION_ORDER: QuickActionId[] = [
  "booking.create",
  "customer.create",
  "invoice.create",
  "opportunity.create",
  "lead.create",
  "product.create",
  "ticket.create",
  "inbox.send",
];

type KpiDraft = {
  id: HomeWidgetId;
  label: string;
  value: string | number;
  icon: ElementType;
  href: string;
  unavailable: boolean;
  info: string;
  trend: ReturnType<typeof trendFromCounts>;
  priority: number;
};

export function DashboardHomePage() {
  const { t, i18n } = useTranslation("common");
  const [, setLocation] = useLocation();
  const { displayName, company, profile, user, isLoading: authLoading } = useAuth();
  const { identity } = useCompanyIdentity(Boolean(company?.id ?? profile?.company_id));
  const { hasPermission, isSuperAdmin } = useAuthUser();
  const { lookup: commercialFeatureEnabled } = useCommercialFeatureLookup();
  const companyId = profile?.company_id ?? null;
  const dateLocale = resolveDateFnsLocale(i18n.language);
  const [dateRange, setDateRange] = useState<HomeDateRangeKey>("30d");

  const access = useMemo<HomeAccessContext>(
    () => ({
      isSuperAdmin,
      hasPermission,
      commercialFeatureEnabled: (code) => commercialFeatureEnabled(code),
      hasCompanyContext: Boolean(companyId),
    }),
    [isSuperAdmin, hasPermission, commercialFeatureEnabled, companyId],
  );

  const canSeeTrialBanner =
    canViewCompanySubscription(access) || canUpdateCompany(access);
  const canPayOnline = canInitiateCompanyOnlinePayment(access);
  const subscriptionQuery = useCompanySubscription(companyId, canSeeTrialBanner);
  const paymentNotice = useMemo(
    () =>
      resolveSubscriptionPaymentNotice({
        canView: canSeeTrialBanner,
        companyStatus: company?.status,
        companySubscriptionStatus: company?.subscription_status,
        companyExpiresAt: company?.subscription_expires_at,
        suspensionReason: (company as { suspension_reason?: string | null } | null)?.suspension_reason,
        subscriptionStatus: subscriptionQuery.data?.status,
        trialEndsAt: subscriptionQuery.data?.trial_ends_at,
        nextRenewalAt: subscriptionQuery.data?.next_renewal_at,
        currentPeriodEnd: subscriptionQuery.data?.current_period_end,
        gracePeriodEndsAt: subscriptionQuery.data?.grace_period_ends_at,
      }),
    [
      canSeeTrialBanner,
      company,
      subscriptionQuery.data?.status,
      subscriptionQuery.data?.trial_ends_at,
      subscriptionQuery.data?.next_renewal_at,
      subscriptionQuery.data?.current_period_end,
      subscriptionQuery.data?.grace_period_ends_at,
    ],
  );

  const billingSummaryQuery = useWorkspaceBillingSummary(
    Boolean(companyId && canPayOnline && paymentNotice?.showPayCta),
  );

  const trialBanner = useMemo(() => {
    if (paymentNotice && paymentNotice.phase !== "locked") return null;
    return resolveTrialBanner({
      canView: canSeeTrialBanner,
      companyStatus: company?.status,
      companySubscriptionStatus: company?.subscription_status,
      companyExpiresAt: company?.subscription_expires_at,
      subscriptionStatus: subscriptionQuery.data?.status,
      trialEndsAt: subscriptionQuery.data?.trial_ends_at,
      currentPeriodEnd: subscriptionQuery.data?.current_period_end,
    });
  }, [
    paymentNotice,
    canSeeTrialBanner,
    company?.status,
    company?.subscription_status,
    company?.subscription_expires_at,
    subscriptionQuery.data?.status,
    subscriptionQuery.data?.trial_ends_at,
    subscriptionQuery.data?.current_period_end,
  ]);

  const summary = useHomeDashboardSummary({
    companyId,
    access,
    dateRange,
    userId: user?.id ?? null,
  });
  const visible = summary.visibleWidgetIds;

  const canViewCustomers = visible.has("kpi.customers_total") || visible.has("activity.business");
  const canViewBookings = visible.has("kpi.bookings");
  const canViewInvoices = visible.has("kpi.collected_revenue") || visible.has("activity.business");

  const customersQuery = useCustomers();
  const bookingsQuery = useBookings({
    enabled:
      Boolean(companyId)
      && (canViewBookings
        || visible.has("chart.bookings_weekly")
        || visible.has("chart.bookings_trend")),
  });
  const invoicesQuery = useInvoices(500, {
    enabled:
      Boolean(companyId)
      && canViewInvoices
      && (visible.has("activity.business") || visible.has("chart.revenue_trend")),
  });

  const customers = customersQuery.data ?? [];
  const bookings = bookingsQuery.data ?? [];
  const invoices = invoicesQuery.data ?? [];

  const [customerModalOpen, setCustomerModalOpen] = useState(false);
  const [bookingModalOpen, setBookingModalOpen] = useState(false);
  const [invoiceModalOpen, setInvoiceModalOpen] = useState(false);

  const now = useMemo(() => new Date(), []);
  const hour = now.getHours();
  const greetingKey =
    hour < 12
      ? "dashboard.home.greetingMorning"
      : hour < 17
        ? "dashboard.home.greetingAfternoon"
        : "dashboard.home.greetingEvening";

  const greetingName = useMemo(() => {
    const composed = [profile?.first_name, profile?.last_name]
      .map((part) => (part ?? "").trim())
      .filter(Boolean)
      .join(" ");
    if (composed) return composed;
    const fromProfile = (profile?.full_name || "").trim();
    if (fromProfile) return fromProfile;
    const fromAuth = (displayName || "").trim();
    if (fromAuth) return fromAuth;
    const email = (user?.email || "").trim();
    if (email.includes("@")) return email.split("@")[0] ?? email;
    return email;
  }, [displayName, profile?.first_name, profile?.last_name, profile?.full_name, user?.email]);

  const allQuickActions = useMemo(() => listVisibleQuickActions(access), [access]);
  const periodLabel = t(`dashboard.home.smart.dateRange.${dateRange}`);
  const companyLabel = identity?.name || company?.name || "";

  const workspaceDest = useMemo(() => resolveHomeWorkspaceDestination(access), [access]);

  /** Personal work pulse — assigned to me / waiting on me / actionable ops. */
  const myFocusItems = useMemo(() => {
    const items: HomeFocusItem[] = [];
    const push = (
      id: string,
      count: number | null | undefined,
      tone: HomeFocusItem["tone"],
      icon: ElementType,
      href: string,
      labelKey: string,
      hint?: string,
    ) => {
      if (count == null || count <= 0) return;
      items.push({
        id,
        count,
        tone,
        icon,
        href,
        label: t(labelKey),
        hint,
      });
    };

    if (visible.has("inbox.summary")) {
      push(
        "focus.waiting_on_me",
        summary.counts.conversationsWaitingOnMe,
        "amber",
        Inbox,
        "/omnichannel",
        "dashboard.home.smart.focus.waitingOnMe",
        t("dashboard.home.smart.focus.waitingOnMeHint", {
          defaultValue: "Unread · assigned to you",
        }),
      );
      push(
        "focus.assigned_to_me",
        summary.counts.conversationsAssignedToMe,
        "teal",
        UserCheck,
        "/omnichannel",
        "dashboard.home.smart.focus.assignedToMe",
        t("dashboard.home.smart.focus.assignedToMeHint", {
          defaultValue: "In your queue",
        }),
      );
      // Fall back to unread in scope when assigned-to-me is unavailable.
      if (
        (summary.counts.conversationsWaitingOnMe == null
          || summary.counts.conversationsWaitingOnMe === 0)
        && (summary.counts.conversationsUnread ?? 0) > 0
      ) {
        push(
          "focus.unread",
          summary.counts.conversationsUnread,
          "sky",
          MessageSquare,
          "/omnichannel",
          "dashboard.home.smart.attention.unreadConversations",
        );
      }
    }
    if (visible.has("attention.pending_bookings")) {
      push(
        "focus.pending_bookings",
        summary.counts.bookingsPending,
        "teal",
        CalendarDays,
        "/bookings",
        "dashboard.home.smart.attention.pendingBookings",
      );
    }
    if (visible.has("attention.overdue_invoices")) {
      push(
        "focus.overdue",
        summary.counts.invoicesOverdueCount,
        "rose",
        AlertTriangle,
        "/invoices",
        "dashboard.home.smart.attention.overdueInvoices",
      );
    }
    if (visible.has("attention.leads_follow_up")) {
      push(
        "focus.leads",
        summary.counts.leadsOpen,
        "violet",
        Target,
        "/leads",
        "dashboard.home.smart.attention.leadsFollowUp",
      );
    }
    if (visible.has("attention.open_tickets")) {
      push(
        "focus.tickets",
        summary.counts.ticketsOpen,
        "sky",
        Ticket,
        "/tickets",
        "dashboard.home.smart.attention.openTickets",
      );
    }
    return items.slice(0, 4);
  }, [summary.counts, t, visible]);

  const welcomeFocusChips = useMemo(() => {
    return myFocusItems.slice(0, 3).map((item) => ({
      id: item.id,
      label: item.label,
      value: item.count,
      onClick: () => setLocation(item.href),
    }));
  }, [myFocusItems, setLocation]);

  /** Exactly four KPI slots — permission-ranked, no duplicates elsewhere. */
  const kpiCards = useMemo(() => {
    const pool: KpiDraft[] = [];
    const add = (
      id: HomeWidgetId,
      priority: number,
      label: string,
      raw: number | string | null,
      icon: ElementType,
      href: string,
      infoKey: string,
      current?: number | null,
      previous?: number | null,
    ) => {
      if (!visible.has(id)) return;
      pool.push({
        id,
        priority,
        label,
        value: raw == null ? "—" : raw,
        icon,
        href,
        unavailable: raw == null,
        info: t(infoKey),
        trend:
          current != null && previous != null ? trendFromCounts(current, previous) : null,
      });
    };

    const collectedMajor = centsToMajor(summary.counts.collectedCents);
    add(
      "kpi.collected_revenue",
      10,
      t("dashboard.home.smart.kpi.collectedRevenue"),
      collectedMajor != null ? fmtMoneyExact(collectedMajor) : null,
      DollarSign,
      "/invoices",
      "dashboard.home.smart.kpi.info.collectedRevenue",
      collectedMajor,
      centsToMajor(summary.counts.collectedCentsPrevious),
    );
    add(
      "kpi.customers_total",
      20,
      t("dashboard.home.smart.kpi.customersTotal"),
      summary.counts.customersTotal,
      Users,
      "/customers",
      "dashboard.home.smart.kpi.info.customersTotal",
    );
    add(
      "kpi.customers_new",
      25,
      t("dashboard.home.smart.kpi.customersNew"),
      summary.counts.customersNew,
      UserPlus,
      "/customers",
      "dashboard.home.smart.kpi.info.customersNew",
      summary.counts.customersNew,
      summary.counts.customersNewPrevious,
    );
    add(
      "kpi.bookings",
      30,
      t("dashboard.home.smart.kpi.bookings"),
      summary.counts.bookingsInRange,
      CalendarDays,
      "/bookings",
      "dashboard.home.smart.kpi.info.bookings",
      summary.counts.bookingsInRange,
      summary.counts.bookingsPrevious,
    );
    add(
      "kpi.leads_open",
      40,
      t("dashboard.home.smart.kpi.leadsOpen"),
      summary.counts.leadsOpen,
      Target,
      "/leads",
      "dashboard.home.smart.kpi.info.leadsOpen",
    );
    add(
      "kpi.outstanding",
      50,
      t("dashboard.home.smart.kpi.outstanding"),
      centsToMajor(summary.counts.outstandingCents) != null
        ? fmtMoneyExact(centsToMajor(summary.counts.outstandingCents)!)
        : null,
      FileText,
      "/invoices",
      "dashboard.home.smart.kpi.info.outstanding",
    );
    add(
      "kpi.opportunities",
      60,
      t("dashboard.home.smart.kpi.opportunities"),
      summary.counts.opportunitiesOpen,
      Target,
      "/opportunities",
      "dashboard.home.smart.kpi.info.opportunities",
    );
    add(
      "kpi.tickets_open",
      70,
      t("dashboard.home.smart.kpi.ticketsOpen"),
      summary.counts.ticketsOpen,
      Ticket,
      "/tickets",
      "dashboard.home.smart.kpi.info.ticketsOpen",
    );

    // Prefer customers_total over customers_new when both available (avoid two customer KPIs).
    const sorted = [...pool].sort((a, b) => a.priority - b.priority);
    const picked: KpiDraft[] = [];
    let hasCustomerKpi = false;
    for (const card of sorted) {
      if (picked.length >= 4) break;
      if (card.id === "kpi.customers_total" || card.id === "kpi.customers_new") {
        if (hasCustomerKpi) continue;
        hasCustomerKpi = true;
      }
      picked.push(card);
    }
    return picked;
  }, [summary.counts, t, visible]);

  const inboxPreviewIds = useMemo(() => {
    return new Set((summary.counts.inboxPreview ?? []).map((row) => row.id));
  }, [summary.counts.inboxPreview]);

  const activity = useMemo(() => {
    if (!visible.has("activity.business")) return [];
    const cust = canViewCustomers ? customers : [];
    const book = canViewBookings ? bookings : [];
    const inv = canViewInvoices ? invoices : [];
    return buildActivityTimeline(cust, book, inv, 12)
      .filter((item) => !inboxPreviewIds.has(String(item.id)))
      .slice(0, 5);
  }, [
    visible,
    canViewCustomers,
    canViewBookings,
    canViewInvoices,
    customers,
    bookings,
    invoices,
    inboxPreviewIds,
  ]);

  const quickActionItems = useMemo(() => {
    const byId = new Map(allQuickActions.map((a) => [a.id, a]));
    const ordered = QUICK_ACTION_ORDER.map((id) => byId.get(id)).filter(
      (a): a is NonNullable<typeof a> => Boolean(a),
    );
    const extras = allQuickActions.filter((a) => !QUICK_ACTION_ORDER.includes(a.id));
    const list = [...ordered, ...extras].slice(0, 4);

    const iconMap: Record<string, LucideIcon> = {
      "customer.create": UserPlus,
      "booking.create": CalendarPlus,
      "invoice.create": FileText,
      "inbox.send": Send,
      "lead.create": Target,
      "opportunity.create": Target,
      "product.create": Package,
      "ticket.create": Ticket,
      "campaign.create": Mail,
    };

    const toneById: Record<string, "teal" | "sky" | "amber" | "violet" | "rose"> = {
      "booking.create": "teal",
      "customer.create": "sky",
      "invoice.create": "amber",
      "opportunity.create": "violet",
      "lead.create": "violet",
      "inbox.send": "sky",
      "product.create": "teal",
      "ticket.create": "rose",
      "campaign.create": "amber",
    };

    return list.map((action) => ({
      id: action.id,
      label: t(action.titleKey),
      icon: iconMap[action.id] ?? MessageSquare,
      href: action.href,
      tone: toneById[action.id] ?? "teal",
      onClick: () => {
        if (action.modal === "customer") setCustomerModalOpen(true);
        else if (action.modal === "booking") setBookingModalOpen(true);
        else if (action.modal === "invoice") setInvoiceModalOpen(true);
        else if (action.href) setLocation(action.href);
      },
    }));
  }, [allQuickActions, setLocation, t]);

  const inboxChannelRows = useMemo(() => {
    const iconMap: Record<string, LucideIcon> = {
      whatsapp: MessageSquare,
      web: MessageSquare,
      email: Mail,
      other: MessageSquare,
    };
    const preview = summary.counts.inboxPreview ?? [];
    return preview.map((row) => {
      const key = channelLabelKey(row.channel);
      const channelLabel = t(`dashboard.home.smart.channels.${key}`);
      const metaParts = [
        row.state
          ? t(`dashboard.home.smart.inbox.state.${row.state}`, { defaultValue: String(row.state) })
          : null,
        row.assigneeName
          ? t("dashboard.home.smart.inbox.assignedTo", {
              name: row.assigneeName,
              defaultValue: `Assigned: ${row.assigneeName}`,
            })
          : null,
      ].filter(Boolean);
      return {
        id: row.id,
        label: row.title,
        count: 1,
        icon: iconMap[key] ?? MessageSquare,
        href: `/omnichannel?conversation=${encodeURIComponent(row.id)}`,
        subtitle: [channelLabel, row.preview].filter(Boolean).join(" · "),
        meta: metaParts.length > 0 ? metaParts.join(" · ") : undefined,
        unread: row.unread === true,
        timeLabel: row.updatedAt
          ? formatDistanceToNow(new Date(row.updatedAt), {
              addSuffix: true,
              locale: dateLocale,
            })
          : undefined,
      };
    });
  }, [summary.counts.inboxPreview, dateLocale, t]);

  const channelSegments = useMemo(() => {
    const rows = summary.counts.channelMix ?? [];
    const grouped = new Map<string, number>();
    for (const row of rows) {
      const key = channelLabelKey(row.channel);
      grouped.set(key, (grouped.get(key) ?? 0) + row.count);
    }
    return (["whatsapp", "web", "email", "other"] as const)
      .map((key) => ({
        channel: key,
        label: t(`dashboard.home.smart.channels.${key}`),
        count: grouped.get(key) ?? 0,
      }))
      .filter((row) => row.count > 0);
  }, [summary.counts.channelMix, t]);

  const revenueChartData = useMemo(() => {
    const fromSummary = summary.counts.collectedMonthly ?? [];
    if (seriesHasPositiveValues(fromSummary)) return fromSummary;
    // CRM invoices already power Latest Activity — reuse them when payments series is empty.
    if (canViewInvoices && invoices.length > 0) {
      return monthlyRevenue(invoices, buildMonthBuckets());
    }
    return fromSummary;
  }, [summary.counts.collectedMonthly, canViewInvoices, invoices]);

  const bookingsBarData = useMemo(() => {
    const fromSummary = (summary.counts.bookingsWeekly ?? []).map((row) => ({
      label: row.label,
      value: row.value,
    }));
    if (seriesHasPositiveValues(fromSummary)) return fromSummary;
    // Shared list hook (scheduling + legacy) — include upcoming months for scheduled appts.
    if (bookings.length > 0) {
      return monthlyBookings(bookings, buildBookingsChartMonths()).map((row) => ({
        label: row.label,
        value: row.value,
      }));
    }
    return fromSummary;
  }, [summary.counts.bookingsWeekly, bookings]);

  const activityRows = useMemo(
    () =>
      activity.map((item) => {
        const typeLabel = t(`dashboard.home.executive.activity.${item.type}`, {
          status: item.subtitle,
          defaultValue: item.type,
        });
        const tone =
          item.type === "booking"
            ? ("teal" as const)
            : item.type === "invoice"
              ? ("amber" as const)
              : ("sky" as const);
        return {
          id: item.id,
          title: `${typeLabel}: ${item.title}`,
          timeLabel: formatDistanceToNow(new Date(item.timestamp), {
            addSuffix: true,
            locale: dateLocale,
          }),
          icon:
            item.type === "booking"
              ? CalendarDays
              : item.type === "invoice"
                ? FileText
                : Users,
          href: item.href,
          tone,
        };
      }),
    [activity, dateLocale, t],
  );

  const conversationStatusSegments = useMemo(() => {
    const rows = summary.counts.conversationStatusMix ?? [];
    return rows
      .filter((row) => row.count > 0)
      .map((row) => ({
        key: row.key,
        label: t(`dashboard.home.smart.inbox.state.${row.key}`, {
          defaultValue: row.label || row.key,
        }),
        count: row.count,
      }));
  }, [summary.counts.conversationStatusMix, t]);

  const serviceTiles = useMemo(() => {
    const tiles: HomeServiceTile[] = [];
    if (visible.has("inbox.summary")) {
      tiles.push({
        id: "svc.inbox",
        label: t("dashboard.home.smart.services.tiles.inbox", {
          defaultValue: "Unread inbox",
        }),
        value: summary.counts.conversationsUnread,
        href: "/omnichannel",
        icon: Inbox,
        tone: "sky",
      });
    }
    if (visible.has("attention.pending_bookings") || visible.has("kpi.bookings")) {
      tiles.push({
        id: "svc.bookings",
        label: t("dashboard.home.smart.services.tiles.bookings", {
          defaultValue: "Pending bookings",
        }),
        value: summary.counts.bookingsPending,
        href: "/bookings",
        icon: CalendarDays,
        tone: "amber",
      });
    }
    if (visible.has("attention.leads_follow_up") || visible.has("kpi.leads_open")) {
      tiles.push({
        id: "svc.leads",
        label: t("dashboard.home.smart.services.tiles.leads", {
          defaultValue: "Open leads",
        }),
        value: summary.counts.leadsOpen,
        href: "/leads",
        icon: Target,
        tone: "violet",
      });
    }
    if (visible.has("overview.products")) {
      const productsTotal =
        summary.counts.productsActive != null || summary.counts.productsInactive != null
          ? Number(summary.counts.productsActive ?? 0)
            + Number(summary.counts.productsInactive ?? 0)
          : null;
      tiles.push({
        id: "svc.products",
        label: t("dashboard.home.smart.services.tiles.products", {
          defaultValue: "Products",
        }),
        value: productsTotal,
        href: "/products",
        icon: Package,
        tone: "teal",
      });
    }
    return tiles.slice(0, 4);
  }, [summary.counts, t, visible]);

  // Keep chart cards mounted whenever the widget is permitted (empty state is fine —
  // hiding when series is empty made Revenue Analytics look "removed").
  const showRevenueChart = visible.has("chart.revenue_trend");
  const showBookingsChart =
    visible.has("chart.bookings_weekly") || visible.has("chart.bookings_trend");
  const showPipelineChart = visible.has("chart.pipeline_stages");
  const showCustomerGrowthChart = visible.has("chart.customer_growth");
  // Channel + conversation status charts live in the middle Inbox command card (no duplicate below).

  // Pipeline sits under Latest Activity; analytics row keeps revenue + customer growth (+ bookings).
  const analyticsChartCount =
    Number(showRevenueChart)
    + Number(showBookingsChart)
    + Number(showCustomerGrowthChart);

  const formatDashboardError = (raw: string) => {
    if (/authentication_required/i.test(raw)) {
      return t("dashboard.home.smart.errors.sessionRequired", {
        defaultValue: "Your session expired or is still loading. Sign in again to refresh dashboard data.",
      });
    }
    return raw;
  };

  const hardErrors = [summary.error, customersQuery.error, bookingsQuery.error, invoicesQuery.error]
    .filter(Boolean)
    .map((e) => formatDashboardError(e instanceof Error ? e.message : String(e)))
    .filter((msg) => msg.trim().length > 0);
  const softErrors = (summary.partialErrors ?? [])
    .filter((msg) => /authentication_required/i.test(msg))
    .map(formatDashboardError)
    .filter((msg) => msg.trim().length > 0);
  const errorMessages = [...new Set([...hardErrors, ...softErrors])];
  const sessionAuthIssue = errorMessages.some((msg) =>
    /session expired|sessionRequired|authentication/i.test(msg),
  );

  const showProducts = visible.has("overview.products");
  const showInbox = visible.has("inbox.summary");
  const showActivity = visible.has("activity.business");
  const showAiVision = visible.has("insight.ai_vision");
  const canAskAi = isSuperAdmin || hasPermission("ai_chat.view");

  const aiVisionItems = useMemo(() => {
    if (!showAiVision) return [];
    return deriveHomeAiSuggestions(
      {
        conversationsWaitingOnMe: summary.counts.conversationsWaitingOnMe,
        conversationsUnread: summary.counts.conversationsUnread,
        invoicesOverdueCount: summary.counts.invoicesOverdueCount,
        bookingsPending: summary.counts.bookingsPending,
        leadsOpen: summary.counts.leadsOpen,
        bookingsToday: summary.counts.bookingsToday,
        customersTotal: summary.counts.customersTotal,
      },
      visible,
    ).map((row) => ({
      id: row.id,
      severity: row.severity,
      title: t(row.titleKey),
      body: t(row.bodyKey, row.bodyParams),
      ctaLabel: t(row.ctaKey),
      href: row.href,
    }));
  }, [showAiVision, summary.counts, visible, t]);

  const aiGrowthItems = useMemo(() => {
    if (!showAiVision) return [];
    const pipelineOpenCount = (summary.counts.pipelineStages ?? []).reduce(
      (sum, stage) => sum + (stage.count ?? 0),
      0,
    );
    return deriveHomeGrowthSuggestions(
      {
        invoicesOverdueCount: summary.counts.invoicesOverdueCount,
        invoicesOutstandingAmount: centsToMajor(summary.counts.outstandingCents),
        leadsOpen: summary.counts.leadsOpen,
        pipelineOpenCount: summary.counts.pipelineStages ? pipelineOpenCount : null,
        pipelineValue: summary.counts.pipelineValue,
        customersNew: summary.counts.customersNew,
        bookingsPending: summary.counts.bookingsPending,
        collectedRevenue: centsToMajor(summary.counts.collectedCents),
      },
      visible,
      6,
    ).map((row) => ({
      id: row.id,
      severity: row.severity,
      title: t(row.titleKey, { defaultValue: row.titleKey }),
      body: t(row.bodyKey, { ...row.bodyParams, defaultValue: row.bodyKey }),
      ctaLabel: t(row.ctaKey, { defaultValue: row.ctaKey }),
      href: row.href,
    }));
  }, [showAiVision, summary.counts, visible, t]);

  const kpiAccents = ["teal", "sky", "amber", "violet"] as const;

  return (
    <div className="box-border flex w-full min-w-0 max-w-none flex-col gap-5 bg-transparent px-4 py-4 sm:gap-6 sm:px-6 sm:py-5">
      {paymentNotice ? (
        <DashboardSubscriptionPaymentBanner
          model={paymentNotice}
          access={access}
          paymentPanel={
            paymentNotice.showPayCta
            && canPayOnline
            && companyId
            && subscriptionQuery.data ? (
              <CompanySaasPaymentPanel
                companyId={companyId}
                subscription={subscriptionQuery.data as CompanySubscription}
                plan={
                  (billingSummaryQuery.data?.plan as CompanySubscription["plan"] | null | undefined)
                  ?? null
                }
                currency={billingSummaryQuery.data?.currency ?? null}
              />
            ) : null
          }
        />
      ) : null}
      {trialBanner ? <DashboardTrialBanner model={trialBanner} access={access} /> : null}

      {errorMessages.length > 0 ? (
        <DashboardErrorBanner message={errorMessages.join(" · ")}>
          {sessionAuthIssue ? (
            <button
              type="button"
              className="ms-3 text-sm font-semibold underline underline-offset-2"
              onClick={() => setLocation("/login")}
            >
              {t("dashboard.home.smart.errors.signInAgain", { defaultValue: "Sign in again" })}
            </button>
          ) : null}
        </DashboardErrorBanner>
      ) : null}

      {/* Hero — greeting + live personal focus chips */}
      <HomeWelcomePanel
        dateLabel={format(
          now,
          i18n.language?.startsWith("ar") ? "EEEE، d MMMM yyyy" : "EEEE, MMMM d, yyyy",
          { locale: dateLocale },
        )}
        greeting={t(greetingKey, {
          name: greetingName || t("dashboard.home.smart.fallbackName", { defaultValue: "there" }),
          defaultValue: t("dashboard.home.greeting", {
            name: greetingName || t("dashboard.home.smart.fallbackName", { defaultValue: "there" }),
          }),
        })}
        subtitle={t("dashboard.home.smart.subtitlePlain", {
          defaultValue: "Today's business snapshot and what needs follow-up.",
        })}
        companyLabel={companyLabel || undefined}
        focusChips={welcomeFocusChips}
        ctaLabel={
          workspaceDest
            ? t("dashboard.home.smart.welcome.cta", { defaultValue: "Open workspace" })
            : undefined
        }
        onCtaClick={
          workspaceDest ? () => setLocation(workspaceDest.href) : undefined
        }
        trailing={<QueryRefreshIndicator active={summary.isFetching || authLoading} />}
      />

      {/* Platform strip — directly under welcome (platform operators only) */}
      {visible.has("platform.companies") ? (
        <section>
          <HomeSectionHeader
            eyebrow="Platform"
            title={t("dashboard.home.smart.platform.companies")}
          />
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 md:grid-cols-6">
            {(
              [
                ["total", summary.counts.companiesTotal, "from-sky-500/15"],
                ["new7d", summary.counts.companiesNew7d, "from-teal-500/15"],
                ["pending", summary.counts.companiesPending, "from-amber-500/15"],
                ["active", summary.counts.companiesActive, "from-emerald-500/15"],
                ["suspended", summary.counts.companiesSuspended, "from-rose-500/15"],
                ["trial", summary.counts.companiesTrial, "from-violet-500/15"],
              ] as const
            ).map(([key, value, wash]) => (
              <button
                key={key}
                type="button"
                onClick={() => setLocation("/companies")}
                className={`group relative overflow-hidden rounded-2xl border border-border/70 bg-gradient-to-br ${wash} to-card p-3 text-start shadow-sm transition duration-200 hover:-translate-y-0.5 hover:border-primary/40 hover:shadow-md`}
              >
                <span
                  className="pointer-events-none absolute -end-3 -top-3 size-14 rounded-full bg-primary/5 transition group-hover:bg-primary/10"
                  aria-hidden
                />
                <p className="relative text-[11px] font-medium text-muted-foreground">
                  {t(`dashboard.home.smart.platform.${key}`)}
                </p>
                <p className="relative mt-1 text-xl font-semibold tracking-tight tabular-nums text-foreground">
                  {value ?? "—"}
                </p>
              </button>
            ))}
          </div>
        </section>
      ) : null}

      {/* Business summary KPIs */}
      {kpiCards.length > 0 ? (
        <section>
          <HomeSectionHeader
            eyebrow={t("dashboard.home.smart.kpi.eyebrow", { defaultValue: "Business pulse" })}
            title={t("dashboard.home.smart.kpi.title")}
            description={t("dashboard.home.smart.filter.liveNote", {
              defaultValue:
                "Date filter applies to period KPIs and analytics. Your focus items stay live.",
            })}
            action={
              <Select value={dateRange} onValueChange={(v) => setDateRange(v as HomeDateRangeKey)}>
                <SelectTrigger className="h-8 w-[160px] text-xs">
                  <SelectValue placeholder={t("dashboard.home.smart.dateRange.label")} />
                </SelectTrigger>
                <SelectContent>
                  {HOME_DATE_RANGE_OPTIONS.map((key) => (
                    <SelectItem key={key} value={key}>
                      {t(`dashboard.home.smart.dateRange.${key}`)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            }
          />
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {summary.isLoading || authLoading
              ? Array.from({ length: 4 }).map((_, i) => <HomeKpiSkeleton key={i} />)
              : kpiCards.map((kpi, index) => (
                  <HomeKpiCard
                    key={kpi.id}
                    label={kpi.label}
                    value={kpi.value}
                    icon={kpi.icon}
                    accent={kpiAccents[index % kpiAccents.length]}
                    unavailable={kpi.unavailable}
                    info={kpi.info}
                    trend={
                      kpi.trend
                        ? {
                            ...kpi.trend,
                            periodLabel,
                          }
                        : null
                    }
                    onClick={() => setLocation(kpi.href)}
                  />
                ))}
          </div>
        </section>
      ) : null}

      {/* My work — focus + inbox + activity + pipeline | services + actions + AI */}
      {(showInbox || showProducts || quickActionItems.length > 0 || myFocusItems.length > 0 || serviceTiles.length > 0 || showAiVision || showActivity || showPipelineChart) ? (
        <section className="grid grid-cols-1 items-start gap-3 xl:grid-cols-12">
          <div className="flex flex-col gap-3 xl:col-span-7">
            <HomeSectionHeader
              eyebrow={t("dashboard.home.smart.focus.eyebrow", { defaultValue: "My work" })}
              title={t("dashboard.home.smart.focus.title", { defaultValue: "Waiting on you" })}
              description={t("dashboard.home.smart.focus.subtitle", {
                defaultValue: "Assigned work and items that need your action right now.",
              })}
            />
            <HomeMyFocus
              title={t("dashboard.home.smart.focus.railTitle", { defaultValue: "Focus now" })}
              subtitle={t("dashboard.home.smart.focus.railSub", {
                defaultValue: "Live · scoped to your permissions",
              })}
              items={myFocusItems}
              onNavigate={setLocation}
              emptyLabel={t("dashboard.home.smart.focus.clear", {
                defaultValue: "Nothing is waiting on you right now.",
              })}
            />
            {showInbox ? (
              <HomeInboxCommand
                title={t("dashboard.home.smart.inbox.summary")}
                channelTitle={t("dashboard.home.smart.charts.channelMix")}
                statusTitle={t("dashboard.home.smart.charts.conversationStatus")}
                previewRows={inboxChannelRows}
                channelSegments={channelSegments}
                statusSegments={
                  visible.has("chart.conversation_status")
                    ? conversationStatusSegments
                    : []
                }
                unreadTotal={summary.counts.conversationsUnread}
                emptyPreviewLabel={t("dashboard.home.smart.empty.noInboxPreview", {
                  defaultValue: t("dashboard.home.smart.empty.noChannelData"),
                })}
                emptyChannelLabel={t("dashboard.home.smart.empty.noChannelData")}
                totalLabel={t("dashboard.home.smart.charts.channelTotal")}
                footerLabel={t("dashboard.home.smart.actions.openInbox")}
                onFooterClick={() => setLocation("/omnichannel")}
                onRowClick={(row) => setLocation(row.href || "/omnichannel")}
                loading={
                  (summary.isLoading || authLoading)
                  && !summary.counts.inboxPreview
                  && !summary.counts.channelMix
                }
              />
            ) : null}
            {showActivity ? (
              <HomeLatestActivityList
                title={t("dashboard.home.smart.activity.title")}
                items={activityRows}
                emptyLabel={t("dashboard.home.executive.noActivity")}
                footerLabel={t("dashboard.home.smart.activity.viewAll")}
                onFooterClick={() => setLocation("/customers")}
                onItemClick={(item) => {
                  if (item.href) setLocation(item.href);
                }}
                loading={
                  (canViewCustomers && customersQuery.isLoading)
                  || (canViewBookings && bookingsQuery.isLoading)
                  || (canViewInvoices && invoicesQuery.isLoading)
                }
              />
            ) : null}
            {showPipelineChart ? (
              <Suspense
                fallback={
                  <DashboardCard className="h-[240px] animate-pulse bg-muted/40">
                    <span className="sr-only">Loading</span>
                  </DashboardCard>
                }
              >
                <HomeHorizontalBarsChart
                  title={t("dashboard.home.smart.charts.pipelineStages")}
                  subtitle={t("dashboard.home.smart.charts.pipelineStagesSub", {
                    defaultValue: "Open opportunities by stage",
                  })}
                  badgeLabel={
                    summary.counts.pipelineValue != null
                      ? fmtMoneyExact(summary.counts.pipelineValue)
                      : undefined
                  }
                  data={(summary.counts.pipelineStages ?? []).map((s) => ({
                    label: s.name,
                    value: s.count,
                    secondary: s.revenue,
                  }))}
                  loading={(summary.isLoading || authLoading) && !summary.counts.pipelineStages}
                  emptyLabel={t("dashboard.home.smart.empty.noPipeline")}
                />
              </Suspense>
            ) : null}
          </div>

          <div className="flex flex-col gap-3 xl:col-span-5">
            <HomeSectionHeader
              eyebrow={t("dashboard.home.smart.services.eyebrow", { defaultValue: "Services" })}
              title={t("dashboard.home.smart.services.title", { defaultValue: "Your modules" })}
              description={t("dashboard.home.smart.services.subtitle", {
                defaultValue: "Catalog and shortcuts for what you can run today.",
              })}
            />
            {serviceTiles.length > 0 || showProducts ? (
              <HomeServicesPulse
                title={t("dashboard.home.smart.services.pulseTitle", {
                  defaultValue: "Service pulse",
                })}
                tiles={serviceTiles}
                productsActive={showProducts ? summary.counts.productsActive : null}
                productsInactive={showProducts ? summary.counts.productsInactive : null}
                productsTitle={t("dashboard.home.smart.overview.products")}
                activeLabel={t("dashboard.home.smart.overview.active")}
                inactiveLabel={t("dashboard.home.smart.overview.inactive")}
                emptyCatalogLabel={t("dashboard.home.smart.services.emptyCatalog", {
                  defaultValue: "No products in the catalog yet — add your first offering.",
                })}
                manageCatalogLabel={t("dashboard.home.smart.overview.viewProducts", {
                  defaultValue: "View products",
                })}
                onManageCatalog={() => setLocation("/products")}
                onNavigate={setLocation}
                loading={
                  (summary.isLoading || authLoading)
                  && summary.counts.productsActive == null
                  && summary.counts.conversationsUnread == null
                }
              />
            ) : null}
            {quickActionItems.length > 0 ? (
              <HomeQuickActionsGrid
                title={t("dashboard.home.smart.actions.title")}
                actions={quickActionItems}
                onNavigate={setLocation}
              />
            ) : null}
            {showAiVision && aiVisionItems.length > 0 ? (
              <HomeAiVision
                title={t("dashboard.home.smart.aiVision.title", {
                  defaultValue: "AI Vision",
                })}
                subtitle={t("dashboard.home.smart.aiVision.subtitle", {
                  defaultValue: "Suggested next steps from your live workspace signals.",
                })}
                items={aiVisionItems}
                onNavigate={setLocation}
                askAiLabel={
                  canAskAi
                    ? t("dashboard.home.smart.aiVision.askAi", {
                        defaultValue: "Ask the AI assistant",
                      })
                    : undefined
                }
                onAskAi={canAskAi ? () => setLocation("/ai-chat") : undefined}
              />
            ) : null}
          </div>
        </section>
      ) : null}

      {/* Full-width growth coach — does not replace any chart card */}
      {showAiVision && aiGrowthItems.length > 0 ? (
        <HomeAiVision
          layout="wide"
          title={t("dashboard.home.smart.aiGrowth.title", {
            defaultValue: "AI growth coach",
          })}
          subtitle={t("dashboard.home.smart.aiGrowth.subtitle", {
            defaultValue: "Actions to raise revenue and grow the business from live signals.",
          })}
          items={aiGrowthItems}
          onNavigate={setLocation}
        />
      ) : null}

      {/* Analytics — Revenue Analytics + Customer Growth side by side (both kept) */}
      {analyticsChartCount > 0 ? (
        <section className="flex flex-col gap-3">
          <HomeSectionHeader
            eyebrow={t("dashboard.home.smart.charts.eyebrow", { defaultValue: "Insights" })}
            title={t("dashboard.home.smart.charts.title")}
            description={t("dashboard.home.smart.charts.subtitle", {
              defaultValue: "Trends from completed payments, bookings, pipeline, and conversations.",
            })}
          />
          <Suspense
            fallback={
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                {Array.from({ length: Math.min(Math.max(analyticsChartCount, 2), 2) }).map((_, i) => (
                  <DashboardCard key={i} className="h-[260px] animate-pulse bg-muted/40">
                    <span className="sr-only">Loading</span>
                  </DashboardCard>
                ))}
              </div>
            }
          >
            <div className="grid grid-cols-1 items-stretch gap-3 md:grid-cols-2">
              {showRevenueChart ? (
                <HomeRevenueAreaChart
                  title={t("dashboard.home.smart.charts.revenueTrend")}
                  subtitle={t("dashboard.home.smart.charts.revenueTrendSub")}
                  data={revenueChartData}
                  loading={
                    (summary.isLoading || authLoading || invoicesQuery.isLoading)
                    && !seriesHasPositiveValues(revenueChartData)
                  }
                  emptyLabel={t("dashboard.home.executive.noChartData")}
                  valueFormatter={fmtMoneyExact}
                />
              ) : null}
              {showCustomerGrowthChart ? (
                <HomeRevenueAreaChart
                  title={t("dashboard.home.smart.charts.customerGrowth")}
                  subtitle={t("dashboard.home.smart.charts.customerGrowthSub")}
                  data={summary.counts.customersMonthly ?? []}
                  loading={(summary.isLoading || authLoading) && !summary.counts.customersMonthly}
                  emptyLabel={t("dashboard.home.executive.noChartData")}
                  valueFormatter={(v) => Math.round(v).toLocaleString()}
                />
              ) : null}
              {showBookingsChart ? (
                <div
                  className={
                    showRevenueChart && showCustomerGrowthChart
                      ? "md:col-span-2"
                      : undefined
                  }
                >
                  <HomeBookingsBarChart
                    title={t("dashboard.home.smart.charts.bookingsWeekly")}
                    subtitle={t("dashboard.home.smart.charts.bookingsTrendSub")}
                    data={bookingsBarData}
                    loading={
                      (summary.isLoading || authLoading || bookingsQuery.isLoading)
                      && !seriesHasPositiveValues(bookingsBarData)
                    }
                    emptyLabel={t("dashboard.home.executive.noChartData")}
                  />
                </div>
              ) : null}
            </div>
          </Suspense>
        </section>
      ) : null}

      <CustomerModal open={customerModalOpen} onClose={() => setCustomerModalOpen(false)} />
      <BookingModal
        open={bookingModalOpen}
        onClose={() => setBookingModalOpen(false)}
        customers={customers}
        companyId={companyId}
      />
      <InvoiceModal
        open={invoiceModalOpen}
        onClose={() => setInvoiceModalOpen(false)}
        customers={customers}
      />
    </div>
  );
}
