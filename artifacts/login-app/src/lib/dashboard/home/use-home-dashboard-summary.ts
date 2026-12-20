import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { addDays, endOfMonth, format, startOfMonth, subMonths, subWeeks } from "date-fns";
import { supabase } from "@/lib/supabase";
import { RevenueReportService } from "@/lib/billing/reports/revenue-report-service";
import { APP_QUERY_STALE_MS } from "@/lib/react-query/create-query-client";
import { resolveHomeDateWindow, type HomeDateRangeKey } from "@/lib/dashboard/home/date-range";
import {
  INVOICE_OPEN_STATUSES,
  isInvoiceOutstandingStatus,
  isInvoiceOverdue,
  isInvoicePaidStatus,
  invoiceOpenBalance,
} from "@/lib/dashboard/home/invoice-financial-status";
import {
  buildBookingsChartMonths,
  monthlyFromInvoiceCollections,
  monthlyFromPayments,
  seriesHasPositiveValues,
} from "@/lib/dashboard/home/home-chart-series";
import type { HomeAccessContext, HomeWidgetId } from "@/lib/dashboard/home/widget-registry";
import { listVisibleHomeWidgets } from "@/lib/dashboard/home/widget-registry";
import type { MonthlyPoint } from "@/lib/dashboard/executive-metrics";
import { EXECUTIVE_MONTHS } from "@/lib/dashboard/executive-metrics";

/** Completed cash statuses on customer_payments (legacy rows may use `paid`). */
const PAYMENT_COLLECTED_STATUSES = ["completed", "paid"] as const;

/** Weekly bookings chart horizon: past weeks + upcoming scheduled appointments. */
const BOOKINGS_CHART_WEEKS_BACK = 7;
const BOOKINGS_CHART_WEEKS_FORWARD = 12;

export type HomeChannelCount = { channel: string; count: number };
export type HomeWeeklyPoint = { weekKey: string; label: string; value: number };
export type HomeStatusCount = { key: string; label: string; count: number; amount?: number };
export type HomePipelineStage = {
  id: string;
  name: string;
  count: number;
  revenue: number;
  sortOrder: number;
};
export type HomeInboxPreviewRow = {
  id: string;
  channel: string;
  title: string;
  preview: string;
  updatedAt: string | null;
  state?: string | null;
  assigneeName?: string | null;
  unread?: boolean;
};

export type HomeSummaryCounts = {
  customersTotal: number | null;
  customersNew: number | null;
  customersNewPrevious: number | null;
  /** Monthly new-customer counts for growth chart. */
  customersMonthly: MonthlyPoint[] | null;
  collectedCents: number | null;
  collectedCentsPrevious: number | null;
  /** Monthly completed payment totals (major currency units) aligned with collected KPI. */
  collectedMonthly: MonthlyPoint[] | null;
  outstandingCents: number | null;
  outstandingCount: number | null;
  bookingsInRange: number | null;
  bookingsPrevious: number | null;
  bookingsToday: number | null;
  bookingsPending: number | null;
  bookingsMissedToday: number | null;
  /** Weekly booking counts within the selected date window. */
  bookingsWeekly: HomeWeeklyPoint[] | null;
  /** Booking status distribution in the selected window. */
  bookingStatusMix: HomeStatusCount[] | null;
  /** Completed ÷ (completed + cancelled) in range; null when no terminal outcomes. */
  bookingCompletionRate: number | null;
  opportunitiesOpen: number | null;
  opportunitiesWon: number | null;
  opportunitiesLost: number | null;
  /** Open pipeline expected revenue (major units). */
  pipelineValue: number | null;
  pipelineStages: HomePipelineStage[] | null;
  /** Closed-won / (closed-won + closed-lost) in range; null when no closed outcomes. */
  conversionRate: number | null;
  conversionWon: number | null;
  conversionLost: number | null;
  leadsOpen: number | null;
  productsActive: number | null;
  productsInactive: number | null;
  ticketsOpen: number | null;
  ticketStatusMix: HomeStatusCount[] | null;
  ticketPriorityMix: HomeStatusCount[] | null;
  invoicesPaidCount: number | null;
  invoicesOverdueCount: number | null;
  /** Invoice status buckets with open balance / paid totals (major units in amount). */
  invoiceStatusMix: HomeStatusCount[] | null;
  conversationsUnread: number | null;
  conversationsUnassigned: number | null;
  /** Conversations assigned to the current user (RLS-visible scope). */
  conversationsAssignedToMe: number | null;
  /** Unread conversations assigned to the current user. */
  conversationsWaitingOnMe: number | null;
  conversationStatusMix: HomeStatusCount[] | null;
  /** All conversations by channel (donut). */
  channelMix: HomeChannelCount[] | null;
  /** Unread conversations by channel (inbox widget). */
  channelUnreadMix: HomeChannelCount[] | null;
  /** Recent unread conversations for the unified inbox widget. */
  inboxPreview: HomeInboxPreviewRow[] | null;
  companiesTotal: number | null;
  companiesNew7d: number | null;
  companiesPending: number | null;
  companiesActive: number | null;
  companiesSuspended: number | null;
  companiesTrial: number | null;
};

export type HomeSummaryResult = {
  counts: HomeSummaryCounts;
  isLoading: boolean;
  isFetching: boolean;
  error: Error | null;
  partialErrors: string[];
  visibleWidgetIds: Set<HomeWidgetId>;
  refetch: () => void;
};

function emptyCounts(): HomeSummaryCounts {
  return {
    customersTotal: null,
    customersNew: null,
    customersNewPrevious: null,
    customersMonthly: null,
    collectedCents: null,
    collectedCentsPrevious: null,
    collectedMonthly: null,
    outstandingCents: null,
    outstandingCount: null,
    bookingsInRange: null,
    bookingsPrevious: null,
    bookingsToday: null,
    bookingsPending: null,
    bookingsMissedToday: null,
    bookingsWeekly: null,
    bookingStatusMix: null,
    bookingCompletionRate: null,
    opportunitiesOpen: null,
    opportunitiesWon: null,
    opportunitiesLost: null,
    pipelineValue: null,
    pipelineStages: null,
    conversionRate: null,
    conversionWon: null,
    conversionLost: null,
    leadsOpen: null,
    productsActive: null,
    productsInactive: null,
    ticketsOpen: null,
    ticketStatusMix: null,
    ticketPriorityMix: null,
    invoicesPaidCount: null,
    invoicesOverdueCount: null,
    invoiceStatusMix: null,
    conversationsUnread: null,
    conversationsUnassigned: null,
    conversationsAssignedToMe: null,
    conversationsWaitingOnMe: null,
    conversationStatusMix: null,
    channelMix: null,
    channelUnreadMix: null,
    inboxPreview: null,
    companiesTotal: null,
    companiesNew7d: null,
    companiesPending: null,
    companiesActive: null,
    companiesSuspended: null,
    companiesTrial: null,
  };
}

function tallyStatus(rows: Array<{ status?: string | null }>, fallback = "unknown"): HomeStatusCount[] {
  const map = new Map<string, number>();
  for (const row of rows) {
    const key = String(row.status ?? fallback).trim().toLowerCase() || fallback;
    map.set(key, (map.get(key) ?? 0) + 1);
  }
  return [...map.entries()]
    .map(([key, count]) => ({ key, label: key, count }))
    .sort((a, b) => b.count - a.count);
}

function startOfWeekMonday(d: Date): Date {
  const copy = new Date(d);
  copy.setHours(0, 0, 0, 0);
  const day = copy.getDay();
  const diff = day === 0 ? -6 : 1 - day;
  copy.setDate(copy.getDate() + diff);
  return copy;
}

function buildWeeklyBuckets(from: Date, to: Date): HomeWeeklyPoint[] {
  const buckets: HomeWeeklyPoint[] = [];
  let cursor = startOfWeekMonday(from);
  const end = to.getTime();
  let index = 1;
  while (cursor.getTime() <= end && buckets.length < 12) {
    buckets.push({
      weekKey: format(cursor, "yyyy-MM-dd"),
      label: `W${index}`,
      value: 0,
    });
    cursor = new Date(cursor);
    cursor.setDate(cursor.getDate() + 7);
    index += 1;
  }
  return buckets.length > 0 ? buckets : [{ weekKey: format(from, "yyyy-MM-dd"), label: "W1", value: 0 }];
}

async function countRows(
  table: string,
  apply: (q: ReturnType<typeof supabase.from>) => unknown,
): Promise<number> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let query: any = supabase.from(table).select("id", { count: "exact", head: true });
  query = apply(query) ?? query;
  const { count, error } = await query;
  if (error) throw new Error(error.message);
  return count ?? 0;
}

function inIsoRange(column: string, from: Date, to: Date) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (q: any) => q.gte(column, from.toISOString()).lte(column, to.toISOString());
}

function buildMonthBuckets(now = new Date(), count = EXECUTIVE_MONTHS): Date[] {
  return Array.from({ length: count }, (_, index) => subMonths(now, count - 1 - index));
}

function endOfLocalDay(d: Date): Date {
  const copy = new Date(d);
  copy.setHours(23, 59, 59, 999);
  return copy;
}

export function useHomeDashboardSummary(input: {
  companyId: string | null;
  access: HomeAccessContext;
  dateRange: HomeDateRangeKey;
  userId: string | null;
}): HomeSummaryResult {
  const visible = useMemo(
    () => listVisibleHomeWidgets(input.access),
    [input.access],
  );
  const visibleIds = useMemo(() => new Set(visible.map((w) => w.id)), [visible]);
  const window = useMemo(() => resolveHomeDateWindow(input.dateRange), [input.dateRange]);

  const needsFinance = visibleIds.has("kpi.collected_revenue")
    || visibleIds.has("kpi.outstanding")
    || visibleIds.has("attention.outstanding_invoices")
    || visibleIds.has("attention.overdue_invoices")
    || visibleIds.has("chart.revenue_trend")
    || visibleIds.has("chart.invoice_status")
    || visibleIds.has("overview.invoices")
    || visibleIds.has("overview.finance")
    || visibleIds.has("ops.follow_ups");
  const needsCustomers = visibleIds.has("kpi.customers_total")
    || visibleIds.has("kpi.customers_new")
    || visibleIds.has("chart.customer_growth")
    || visibleIds.has("activity.business");
  const needsBookings = visibleIds.has("kpi.bookings")
    || visibleIds.has("attention.pending_bookings")
    || visibleIds.has("ops.today_bookings")
    || visibleIds.has("ops.pending_bookings")
    || visibleIds.has("ops.missed_bookings")
    || visibleIds.has("ops.follow_ups")
    || visibleIds.has("chart.bookings_trend")
    || visibleIds.has("chart.bookings_weekly")
    || visibleIds.has("chart.booking_status");
  const needsInbox = visibleIds.has("attention.unread_conversations")
    || visibleIds.has("attention.unassigned_conversations")
    || visibleIds.has("inbox.summary")
    || visibleIds.has("chart.channel_mix")
    || visibleIds.has("chart.conversation_status");
  const needsTickets = visibleIds.has("attention.open_tickets")
    || visibleIds.has("kpi.tickets_open")
    || visibleIds.has("overview.support")
    || visibleIds.has("chart.ticket_status");
  const needsLeads = visibleIds.has("attention.leads_follow_up")
    || visibleIds.has("kpi.leads_open")
    || visibleIds.has("overview.leads")
    || visibleIds.has("ops.follow_ups");
  const needsOpps = visibleIds.has("kpi.opportunities")
    || visibleIds.has("kpi.conversion_rate")
    || visibleIds.has("overview.pipeline")
    || visibleIds.has("chart.pipeline_stages");
  const needsProducts = visibleIds.has("kpi.products") || visibleIds.has("overview.products");
  const needsPlatform = visibleIds.has("platform.companies");
  const hasCompany = Boolean(input.companyId);
  // Wait for an authenticated principal before querying Contabo data/RPC —
  // unauthenticated proxy calls return authentication_required.
  const authReady = Boolean(input.userId) || input.access.isSuperAdmin;
  const canRun = visibleIds.size > 0 && authReady && (hasCompany || needsPlatform);

  const query = useQuery({
    queryKey: [
      "home-dashboard-summary",
      input.companyId,
      input.dateRange,
      input.userId,
      [...visibleIds].sort().join(","),
    ],
    enabled: canRun,
    staleTime: APP_QUERY_STALE_MS,
    queryFn: async (): Promise<{ counts: HomeSummaryCounts; partialErrors: string[] }> => {
      const empty = emptyCounts();
      const partialErrors: string[] = [];
      const tasks: Array<Promise<void>> = [];
      const companyId = input.companyId;

      const track = (label: string, promise: Promise<void>) => {
        tasks.push(
          promise.catch((err) => {
            partialErrors.push(
              `${label}: ${err instanceof Error ? err.message : String(err)}`,
            );
          }),
        );
      };

      if (needsFinance && companyId) {
        track(
          "finance",
          (async () => {
            try {
              const reports = new RevenueReportService(supabase);
              const metrics = await reports.getMetrics(companyId);
              empty.outstandingCents = metrics.outstandingCents;
            } catch {
              // Direct invoice/payment queries below still populate KPIs + charts.
            }

            const { data: payments, error } = await supabase
              .from("customer_payments")
              .select("amount_cents, created_at, paid_at, status")
              .eq("company_id", companyId)
              .in("status", [...PAYMENT_COLLECTED_STATUSES]);
            if (error) throw new Error(error.message);
            const rows = payments ?? [];
            const sum = (from: Date, to: Date) =>
              rows.reduce((s, p) => {
                const ts = String(p.paid_at ?? p.created_at);
                if (ts >= from.toISOString() && ts <= to.toISOString()) {
                  return s + Number(p.amount_cents);
                }
                return s;
              }, 0);
            empty.collectedCents = sum(window.from, window.to);
            empty.collectedCentsPrevious = sum(window.previousFrom, window.previousTo);
            const months = buildMonthBuckets();
            empty.collectedMonthly = monthlyFromPayments(rows, months);

            // Positive open-status filter — more reliable than not.in via data proxy.
            const { data: openRows, error: openErr } = await supabase
              .from("invoices")
              .select("id, status, total_cents, paid_cents")
              .eq("company_id", companyId)
              .eq("invoice_type", "customer")
              .in("status", [...INVOICE_OPEN_STATUSES]);
            if (openErr) throw new Error(openErr.message);
            const open = (openRows ?? []).filter((row) => isInvoiceOutstandingStatus(row.status));
            empty.outstandingCount = open.length;
            // Prefer row-level balance when available (keeps attention aligned with KPI).
            const rowOutstanding = open.reduce(
              (s, row) =>
                s
                + invoiceOpenBalance({
                  totalCents: row.total_cents,
                  paidCents: row.paid_cents,
                }),
              0,
            );
            if (open.length > 0 || (empty.outstandingCents ?? 0) === 0) {
              empty.outstandingCents = rowOutstanding;
            }

            const needsInvoiceDetail =
              visibleIds.has("overview.invoices")
              || visibleIds.has("overview.finance")
              || visibleIds.has("attention.overdue_invoices")
              || visibleIds.has("chart.invoice_status")
              || visibleIds.has("ops.follow_ups")
              || visibleIds.has("chart.revenue_trend");
            if (needsInvoiceDetail) {
              empty.invoicesPaidCount = await countRows("invoices", (q) =>
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                (q as any)
                  .eq("company_id", companyId)
                  .eq("invoice_type", "customer")
                  .eq("status", "paid"),
              );
              // Include CRM invoices (amount/invoice_date, often null invoice_type) plus
              // financial-platform customer invoices — activity feed uses the same pool.
              const { data: invoiceRows, error: invErr } = await supabase
                .from("invoices")
                .select(
                  "id, status, due_date, total_cents, paid_cents, paid_at, issued_at, created_at, amount, invoice_date, invoice_type",
                )
                .eq("company_id", companyId)
                .or("invoice_type.eq.customer,invoice_type.is.null")
                .limit(5000);
              if (invErr) throw new Error(invErr.message);
              const now = new Date();
              const invoiceList = invoiceRows ?? [];
              empty.invoicesOverdueCount = invoiceList.filter((row) =>
                isInvoiceOverdue({ status: row.status, dueDate: row.due_date, now }),
              ).length;

              // Revenue trend: prefer cash payments; fall back to invoice collections.
              if (
                visibleIds.has("chart.revenue_trend")
                && !seriesHasPositiveValues(empty.collectedMonthly)
              ) {
                empty.collectedMonthly = monthlyFromInvoiceCollections(invoiceList, months);
                if ((empty.collectedCents ?? 0) === 0) {
                  const invSum = (from: Date, to: Date) =>
                    invoiceList.reduce((s, inv) => {
                      const paidCents = Number(inv.paid_cents ?? 0);
                      if (!isInvoicePaidStatus(inv.status) && paidCents <= 0) return s;
                      const ts = String(
                        inv.paid_at ?? inv.issued_at ?? inv.invoice_date ?? inv.created_at ?? "",
                      );
                      if (!ts) return s;
                      const fromIso = from.toISOString();
                      const toIso = to.toISOString();
                      const inRange = ts.includes("T") || ts.length > 10
                        ? ts >= fromIso && ts <= toIso
                        : ts.slice(0, 10) >= fromIso.slice(0, 10)
                          && ts.slice(0, 10) <= toIso.slice(0, 10);
                      if (!inRange) return s;
                      if (paidCents > 0) return s + paidCents;
                      const totalCents = Number(inv.total_cents ?? 0);
                      if (totalCents > 0) return s + totalCents;
                      return s + Math.round(Number(inv.amount ?? 0) * 100);
                    }, 0);
                  empty.collectedCents = invSum(window.from, window.to);
                  empty.collectedCentsPrevious = invSum(window.previousFrom, window.previousTo);
                }
              }

              if (visibleIds.has("chart.invoice_status") || visibleIds.has("overview.finance")) {
                let paidAmount = 0;
                let outstandingAmount = 0;
                let overdueAmount = 0;
                let paidCount = 0;
                let outstandingOnly = 0;
                let overdueOnly = 0;
                for (const row of invoiceList) {
                  const openBal = invoiceOpenBalance({
                    totalCents: row.total_cents,
                    paidCents: row.paid_cents,
                  });
                  if (isInvoiceOverdue({ status: row.status, dueDate: row.due_date, now })) {
                    overdueOnly += 1;
                    overdueAmount += openBal;
                  } else if (isInvoiceOutstandingStatus(row.status)) {
                    outstandingOnly += 1;
                    outstandingAmount += openBal;
                  } else if (isInvoicePaidStatus(row.status)) {
                    paidCount += 1;
                    paidAmount += Number(row.total_cents ?? row.paid_cents ?? 0);
                  }
                }
                empty.invoiceStatusMix = [
                  {
                    key: "paid",
                    label: "paid",
                    count: paidCount || empty.invoicesPaidCount || 0,
                    amount: Math.round(paidAmount) / 100,
                  },
                  {
                    key: "outstanding",
                    label: "outstanding",
                    count: outstandingOnly,
                    amount: Math.round(outstandingAmount) / 100,
                  },
                  {
                    key: "overdue",
                    label: "overdue",
                    count: overdueOnly || empty.invoicesOverdueCount || 0,
                    amount: Math.round(overdueAmount) / 100,
                  },
                ].filter((row) => row.count > 0 || (row.amount ?? 0) > 0);
              }
            }
          })(),
        );
      }

      if (needsCustomers && companyId) {
        track(
          "customers",
          (async () => {
            empty.customersTotal = await countRows("customers", (q) =>
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              (q as any).eq("company_id", companyId),
            );
            empty.customersNew = await countRows("customers", (q) =>
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              inIsoRange("created_at", window.from, window.to)((q as any).eq("company_id", companyId)),
            );
            empty.customersNewPrevious = await countRows("customers", (q) =>
              inIsoRange(
                "created_at",
                window.previousFrom,
                window.previousTo,
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
              )((q as any).eq("company_id", companyId)),
            );
            if (visibleIds.has("chart.customer_growth")) {
              const months = buildMonthBuckets();
              const from = startOfMonth(months[0]!).toISOString();
              const { data: createdRows, error: createdErr } = await supabase
                .from("customers")
                .select("created_at")
                .eq("company_id", companyId)
                .gte("created_at", from)
                .limit(5000);
              if (createdErr) throw new Error(createdErr.message);
              empty.customersMonthly = months.map((month) => {
                const start = startOfMonth(month).toISOString();
                const end = endOfMonth(month).toISOString();
                const value = (createdRows ?? []).reduce((sum, row) => {
                  const ts = String(row.created_at ?? "");
                  if (!ts || ts < start || ts > end) return sum;
                  return sum + 1;
                }, 0);
                return {
                  month: format(month, "yyyy-MM"),
                  label: format(month, "MMM"),
                  value,
                };
              });
            }
          })(),
        );
      }

      if (needsBookings && companyId) {
        track(
          "bookings",
          (async () => {
            const todayStart = new Date();
            todayStart.setHours(0, 0, 0, 0);
            const todayEnd = new Date();
            todayEnd.setHours(23, 59, 59, 999);

            empty.bookingsInRange = await countRows("scheduling_bookings", (q) =>
              inIsoRange("start_at", window.from, window.to)(
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                (q as any).eq("company_id", companyId).is("deleted_at", null),
              ),
            );
            empty.bookingsPrevious = await countRows("scheduling_bookings", (q) =>
              inIsoRange("start_at", window.previousFrom, window.previousTo)(
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                (q as any).eq("company_id", companyId).is("deleted_at", null),
              ),
            );
            empty.bookingsToday = await countRows("scheduling_bookings", (q) =>
              inIsoRange("start_at", todayStart, todayEnd)(
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                (q as any).eq("company_id", companyId).is("deleted_at", null),
              ),
            );
            empty.bookingsPending = await countRows("scheduling_bookings", (q) =>
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              (q as any)
                .eq("company_id", companyId)
                .is("deleted_at", null)
                .eq("status", "pending"),
            );
            empty.bookingsMissedToday = await countRows("scheduling_bookings", (q) =>
              inIsoRange("start_at", todayStart, todayEnd)(
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                (q as any)
                  .eq("company_id", companyId)
                  .is("deleted_at", null)
                  .eq("status", "no_show"),
              ),
            );

            if (
              visibleIds.has("chart.bookings_weekly")
              || visibleIds.has("chart.bookings_trend")
              || visibleIds.has("chart.booking_status")
            ) {
              // Chart horizon is independent of the KPI date filter so short ranges
              // (today / 7d) and upcoming scheduled appointments still render.
              const chartFrom = startOfWeekMonday(subWeeks(new Date(), BOOKINGS_CHART_WEEKS_BACK));
              const chartTo = endOfLocalDay(addDays(new Date(), BOOKINGS_CHART_WEEKS_FORWARD * 7));
              const statusFrom = window.from.getTime() < chartFrom.getTime() ? window.from : chartFrom;
              const statusTo = window.to.getTime() > chartTo.getTime() ? window.to : chartTo;

              const { data: weekRows, error: weekErr } = await supabase
                .from("scheduling_bookings")
                .select("start_at, status")
                .eq("company_id", companyId)
                .is("deleted_at", null)
                .gte("start_at", statusFrom.toISOString())
                .lte("start_at", statusTo.toISOString())
                .limit(5000);
              if (weekErr) throw new Error(weekErr.message);
              const rows = weekRows ?? [];
              if (visibleIds.has("chart.bookings_weekly") || visibleIds.has("chart.bookings_trend")) {
                const buckets = buildWeeklyBuckets(chartFrom, chartTo);
                for (const row of rows) {
                  const ts = row.start_at ? new Date(String(row.start_at)) : null;
                  if (!ts || Number.isNaN(ts.getTime())) continue;
                  const key = format(startOfWeekMonday(ts), "yyyy-MM-dd");
                  const bucket = buckets.find((b) => b.weekKey === key);
                  if (bucket) bucket.value += 1;
                }
                empty.bookingsWeekly = buckets.map((b, i) => ({
                  ...b,
                  label: `W${i + 1}`,
                }));

                // If the near-term weekly window is empty, bucket by month across
                // past + upcoming months (scheduled future appointments must count).
                if (!seriesHasPositiveValues(empty.bookingsWeekly)) {
                  const months = buildBookingsChartMonths();
                  const monthFrom = startOfMonth(months[0]!);
                  const monthTo = endOfMonth(months[months.length - 1]!);
                  const [{ data: monthRows, error: monthErr }, legacyResult] = await Promise.all([
                    supabase
                      .from("scheduling_bookings")
                      .select("start_at")
                      .eq("company_id", companyId)
                      .is("deleted_at", null)
                      .gte("start_at", monthFrom.toISOString())
                      .lte("start_at", monthTo.toISOString())
                      .limit(5000),
                    input.userId
                      ? supabase
                          .from("bookings")
                          .select("booking_date")
                          .eq("user_id", input.userId)
                          .gte("booking_date", format(monthFrom, "yyyy-MM-dd"))
                          .lte("booking_date", format(monthTo, "yyyy-MM-dd"))
                          .limit(5000)
                      : Promise.resolve({ data: [] as Array<{ booking_date: string }>, error: null }),
                  ]);
                  if (monthErr) throw new Error(monthErr.message);
                  if (legacyResult.error) throw new Error(legacyResult.error.message);
                  const scheduleTs = (monthRows ?? []).map((row) => String(row.start_at ?? ""));
                  const legacyTs = (legacyResult.data ?? []).map((row) => String(row.booking_date ?? ""));
                  empty.bookingsWeekly = months.map((month) => {
                    const start = startOfMonth(month).toISOString();
                    const end = endOfMonth(month).toISOString();
                    const startDay = format(startOfMonth(month), "yyyy-MM-dd");
                    const endDay = format(endOfMonth(month), "yyyy-MM-dd");
                    let value = 0;
                    for (const ts of scheduleTs) {
                      if (ts && ts >= start && ts <= end) value += 1;
                    }
                    for (const ts of legacyTs) {
                      if (!ts) continue;
                      const day = ts.slice(0, 10);
                      if (day >= startDay && day <= endDay) value += 1;
                    }
                    return {
                      weekKey: format(month, "yyyy-MM"),
                      label: format(month, "MMM"),
                      value,
                    };
                  });
                }
              }
              if (visibleIds.has("chart.booking_status")) {
                const inWindow = rows.filter((row) => {
                  const ts = row.start_at ? String(row.start_at) : "";
                  return ts >= window.from.toISOString() && ts <= window.to.toISOString();
                });
                empty.bookingStatusMix = tallyStatus(inWindow);
                const completed = inWindow.filter((r) =>
                  ["completed", "complete", "done"].includes(String(r.status ?? "").toLowerCase()),
                ).length;
                const cancelled = inWindow.filter((r) =>
                  ["cancelled", "canceled"].includes(String(r.status ?? "").toLowerCase()),
                ).length;
                const terminal = completed + cancelled;
                empty.bookingCompletionRate = terminal > 0 ? (completed / terminal) * 100 : null;
              }
            }
          })(),
        );
      }

      if (needsInbox && companyId) {
        track(
          "inbox",
          (async () => {
            const canViewAll =
              input.access.isSuperAdmin
              || input.access.hasPermission("ai.conversations.view");
            const canReadInbox =
              canViewAll
              || input.access.hasPermission("ai.conversations.view_assigned");
            if (!canReadInbox) {
              empty.conversationsUnread = 0;
              empty.conversationsAssignedToMe = 0;
              empty.conversationsWaitingOnMe = 0;
              empty.channelMix = [];
              empty.channelUnreadMix = [];
              empty.inboxPreview = [];
              return;
            }

            // Rely on conversations SELECT RLS (conversation_visible_to_caller):
            // View All → company-wide; View Assigned → self | dept unassigned | managed depts.
            // Do NOT re-filter in JS with assigned_user_id = self — that hides manager queues.
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const unreadQ: any = supabase
              .from("conversations")
              .select("id", { count: "exact", head: true })
              .eq("company_id", companyId)
              .gt("unread_count_employee", 0);
            const unreadRes = await unreadQ;
            if (unreadRes.error) throw new Error(unreadRes.error.message);
            empty.conversationsUnread = unreadRes.count ?? 0;

            if (visibleIds.has("attention.unassigned_conversations") && canViewAll) {
              const unassigned = await supabase
                .from("conversations")
                .select("id", { count: "exact", head: true })
                .eq("company_id", companyId)
                .is("assigned_user_id", null)
                .in("state", ["open", "pending", "active", "waiting"]);
              if (unassigned.error) throw new Error(unassigned.error.message);
              empty.conversationsUnassigned = unassigned.count ?? 0;
            }

            if (
              visibleIds.has("chart.channel_mix")
              || visibleIds.has("inbox.summary")
              || visibleIds.has("chart.conversation_status")
            ) {
              const { data, error } = await supabase
                .from("conversations")
                .select(
                  "id, channel_type, state, unread_count_employee, assigned_user_id, customer_id, last_message_preview, last_message_at, updated_at",
                )
                .eq("company_id", companyId)
                .order("updated_at", { ascending: false })
                .limit(5000);
              if (error) throw new Error(error.message);
              const rows = data ?? [];
              const customerIds = [
                ...new Set(
                  rows
                    .map((r) => (r.customer_id != null ? String(r.customer_id) : null))
                    .filter((id): id is string => Boolean(id)),
                ),
              ].slice(0, 80);
              const assigneeIds = [
                ...new Set(
                  rows
                    .map((r) => (r.assigned_user_id != null ? String(r.assigned_user_id) : null))
                    .filter((id): id is string => Boolean(id)),
                ),
              ].slice(0, 40);
              const customerNames = new Map<string, string>();
              if (customerIds.length > 0) {
                const { data: customers } = await supabase
                  .from("customers")
                  .select("id, name")
                  .eq("company_id", companyId)
                  .in("id", customerIds);
                for (const c of customers ?? []) {
                  customerNames.set(String(c.id), String(c.name ?? "").trim());
                }
              }
              const assigneeNames = new Map<string, string>();
              if (assigneeIds.length > 0 && canViewAll) {
                const { data: profiles } = await supabase
                  .from("profiles")
                  .select("id, full_name, first_name, last_name, email")
                  .in("id", assigneeIds);
                for (const p of profiles ?? []) {
                  const composed = [p.first_name, p.last_name]
                    .map((part) => String(part ?? "").trim())
                    .filter(Boolean)
                    .join(" ");
                  const label = composed
                    || String(p.full_name ?? "").trim()
                    || String(p.email ?? "").trim();
                  if (label) assigneeNames.set(String(p.id), label);
                }
              }
              const allMix = new Map<string, number>();
              const unreadMix = new Map<string, number>();
              const statusMix = new Map<string, number>();
              const previewCandidates: HomeInboxPreviewRow[] = [];
              const myUserId = input.userId ? String(input.userId) : "";
              let assignedToMe = 0;
              let waitingOnMe = 0;
              for (const row of rows) {
                const key = String(row.channel_type ?? "other").toLowerCase() || "other";
                allMix.set(key, (allMix.get(key) ?? 0) + 1);
                const unread = Number(row.unread_count_employee) > 0;
                if (unread) unreadMix.set(key, (unreadMix.get(key) ?? 0) + 1);
                const assigneeId = row.assigned_user_id != null ? String(row.assigned_user_id) : "";
                if (myUserId && assigneeId === myUserId) {
                  assignedToMe += 1;
                  if (unread) waitingOnMe += 1;
                }
                // Mutually exclusive conversation buckets for the status donut
                // (avoids double-counting unread/assigned/state dimensions).
                const assigned = row.assigned_user_id != null;
                const stateKey = String(row.state ?? "open").trim().toLowerCase() || "open";
                const closed = ["closed", "resolved", "archived"].includes(stateKey);
                let bucket = "open";
                if (closed) bucket = "closed";
                else if (unread) bucket = "unread";
                else if (!assigned) bucket = "unassigned";
                else if (stateKey === "pending" || stateKey === "waiting") bucket = stateKey;
                else bucket = "assigned";
                statusMix.set(bucket, (statusMix.get(bucket) ?? 0) + 1);
                if (visibleIds.has("inbox.summary") && previewCandidates.length < 24) {
                  const customerId = row.customer_id != null ? String(row.customer_id) : "";
                  const title = (customerId && customerNames.get(customerId)) || key;
                  previewCandidates.push({
                    id: String(row.id),
                    channel: key,
                    title,
                    preview: String(row.last_message_preview ?? "").trim(),
                    updatedAt: row.last_message_at
                      ? String(row.last_message_at)
                      : row.updated_at
                        ? String(row.updated_at)
                        : null,
                    state: row.state != null ? String(row.state) : null,
                    assigneeName: assigneeId ? (assigneeNames.get(assigneeId) ?? null) : null,
                    unread,
                  });
                }
              }
              if (myUserId) {
                empty.conversationsAssignedToMe = assignedToMe;
                empty.conversationsWaitingOnMe = waitingOnMe;
              }
              empty.channelMix = [...allMix.entries()].map(([channel, count]) => ({ channel, count }));
              empty.channelUnreadMix = [...unreadMix.entries()].map(([channel, count]) => ({
                channel,
                count,
              }));
              if (visibleIds.has("chart.conversation_status")) {
                const preferred = ["unread", "unassigned", "assigned", "pending", "waiting", "open", "closed"];
                empty.conversationStatusMix = preferred
                  .filter((key) => (statusMix.get(key) ?? 0) > 0)
                  .map((key) => ({ key, label: key, count: statusMix.get(key) ?? 0 }));
              }
              if (visibleIds.has("inbox.summary")) {
                // Prefer unread threads, then recent visible conversations (RLS already scoped).
                const unreadFirst = [
                  ...previewCandidates.filter((r) => r.unread),
                  ...previewCandidates.filter((r) => !r.unread),
                ];
                empty.inboxPreview = unreadFirst.slice(0, 6);
              }
            }
          })(),
        );
      }

      if (needsTickets && companyId) {
        track(
          "tickets",
          (async () => {
            try {
              empty.ticketsOpen = await countRows("support_tickets", (q) =>
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                (q as any)
                  .eq("company_id", companyId)
                  .is("deleted_at", null)
                  .in("status", ["open", "pending", "in_progress", "waiting"]),
              );
              if (visibleIds.has("chart.ticket_status")) {
                const { data: ticketRows, error: ticketErr } = await supabase
                  .from("support_tickets")
                  .select("status, priority")
                  .eq("company_id", companyId)
                  .is("deleted_at", null)
                  .limit(5000);
                if (ticketErr) throw new Error(ticketErr.message);
                empty.ticketStatusMix = tallyStatus(ticketRows ?? []);
                const priorityMap = new Map<string, number>();
                for (const row of ticketRows ?? []) {
                  const key = String(row.priority ?? "normal").trim().toLowerCase() || "normal";
                  priorityMap.set(key, (priorityMap.get(key) ?? 0) + 1);
                }
                empty.ticketPriorityMix = [...priorityMap.entries()]
                  .map(([key, count]) => ({ key, label: key, count }))
                  .sort((a, b) => b.count - a.count);
              }
            } catch {
              empty.ticketsOpen = await countRows("tickets", (q) =>
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                (q as any)
                  .eq("company_id", companyId)
                  .in("status", ["open", "pending", "in_progress"]),
              );
            }
          })(),
        );
      }

      if (needsLeads && companyId) {
        track(
          "leads",
          (async () => {
            empty.leadsOpen = await countRows("leads", (q) =>
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              (q as any)
                .eq("company_id", companyId)
                .is("deleted_at", null)
                .in("lifecycle_status", ["new", "open", "qualified", "contacted", "working"]),
            );
          })(),
        );
      }

      if (needsOpps && companyId) {
        track(
          "opportunities",
          (async () => {
            if (
              visibleIds.has("kpi.opportunities")
              || visibleIds.has("overview.pipeline")
              || visibleIds.has("chart.pipeline_stages")
            ) {
              empty.opportunitiesOpen = await countRows("opportunities", (q) =>
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                (q as any)
                  .eq("company_id", companyId)
                  .is("deleted_at", null)
                  .is("won_at", null)
                  .is("lost_at", null),
              );
            }
            if (visibleIds.has("kpi.conversion_rate") || visibleIds.has("overview.pipeline")) {
              const won = await countRows("opportunities", (q) =>
                inIsoRange("won_at", window.from, window.to)(
                  // eslint-disable-next-line @typescript-eslint/no-explicit-any
                  (q as any).eq("company_id", companyId).is("deleted_at", null),
                ),
              );
              const lost = await countRows("opportunities", (q) =>
                inIsoRange("lost_at", window.from, window.to)(
                  // eslint-disable-next-line @typescript-eslint/no-explicit-any
                  (q as any).eq("company_id", companyId).is("deleted_at", null),
                ),
              );
              empty.conversionWon = won;
              empty.conversionLost = lost;
              empty.opportunitiesWon = won;
              empty.opportunitiesLost = lost;
              const closed = won + lost;
              empty.conversionRate = closed > 0 ? (won / closed) * 100 : null;
            }
            if (visibleIds.has("chart.pipeline_stages") || visibleIds.has("overview.pipeline")) {
              const [{ data: stages, error: stageErr }, { data: opps, error: oppErr }] =
                await Promise.all([
                  supabase
                    .from("opportunity_stages")
                    .select("id, name, sort_order, is_terminal")
                    .eq("company_id", companyId)
                    .is("deleted_at", null)
                    .order("sort_order", { ascending: true })
                    .limit(50),
                  supabase
                    .from("opportunities")
                    .select("stage_id, expected_revenue, won_at, lost_at")
                    .eq("company_id", companyId)
                    .is("deleted_at", null)
                    .is("won_at", null)
                    .is("lost_at", null)
                    .limit(5000),
                ]);
              if (stageErr) throw new Error(stageErr.message);
              if (oppErr) throw new Error(oppErr.message);
              const openOpps = opps ?? [];
              let pipelineValue = 0;
              const byStage = new Map<string, { count: number; revenue: number }>();
              for (const opp of openOpps) {
                const stageId = String(opp.stage_id ?? "");
                const revenue = Number(opp.expected_revenue ?? 0);
                pipelineValue += revenue;
                const prev = byStage.get(stageId) ?? { count: 0, revenue: 0 };
                prev.count += 1;
                prev.revenue += revenue;
                byStage.set(stageId, prev);
              }
              empty.pipelineValue = pipelineValue;
              const stageRows = (stages ?? [])
                .filter((s) => !s.is_terminal)
                .map((s) => {
                  const stats = byStage.get(String(s.id)) ?? { count: 0, revenue: 0 };
                  return {
                    id: String(s.id),
                    name: String(s.name ?? "").trim() || "Stage",
                    count: stats.count,
                    revenue: stats.revenue,
                    sortOrder: Number(s.sort_order ?? 0),
                  };
                })
                .filter((s) => s.count > 0);
              empty.pipelineStages = stageRows.length > 0
                ? stageRows
                : [...byStage.entries()].map(([id, stats], index) => ({
                    id,
                    name: `Stage ${index + 1}`,
                    count: stats.count,
                    revenue: stats.revenue,
                    sortOrder: index,
                  }));
            }
          })(),
        );
      }

      if (needsProducts && companyId) {
        track(
          "products",
          (async () => {
            empty.productsActive = await countRows("catalog_products", (q) =>
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              (q as any)
                .eq("company_id", companyId)
                .is("deleted_at", null)
                .eq("is_active", true),
            );
            empty.productsInactive = await countRows("catalog_products", (q) =>
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              (q as any)
                .eq("company_id", companyId)
                .is("deleted_at", null)
                .eq("is_active", false),
            );
          })(),
        );
      }

      if (needsPlatform) {
        track(
          "platform",
          (async () => {
            empty.companiesTotal = await countRows("companies", (q) => q);
            const weekAgo = new Date();
            weekAgo.setDate(weekAgo.getDate() - 7);
            empty.companiesNew7d = await countRows("companies", (q) =>
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              (q as any).gte("created_at", weekAgo.toISOString()),
            );
            empty.companiesPending = await countRows("companies", (q) =>
              // Approval is the companies-table status. A pending company can still be Trial.
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              (q as any).eq("approval_status", "pending"),
            );
            empty.companiesActive = await countRows("companies", (q) =>
              // Pending approval is not an active company, even when status is Trial.
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              (q as any)
                .in("status", ["Active", "active", "Trial", "trial"])
                .eq("approval_status", "approved"),
            );
            empty.companiesSuspended = await countRows("companies", (q) =>
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              (q as any).in("status", ["Suspended", "suspended", "expired"]),
            );
            empty.companiesTrial = await countRows("companies", (q) =>
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              (q as any).in("subscription_status", ["trial", "Trial", "trialing"]),
            );
          })(),
        );
      }

      await Promise.all(tasks);

      if (tasks.length > 0 && partialErrors.length === tasks.length) {
        throw new Error(partialErrors[0] ?? "Dashboard summary failed");
      }

      return { counts: empty, partialErrors };
    },
  });

  return {
    counts: query.data?.counts ?? emptyCounts(),
    isLoading: query.isLoading,
    isFetching: query.isFetching,
    error: query.error instanceof Error ? query.error : query.error ? new Error(String(query.error)) : null,
    partialErrors: query.data?.partialErrors ?? [],
    visibleWidgetIds: visibleIds,
    refetch: () => {
      void query.refetch();
    },
  };
}
