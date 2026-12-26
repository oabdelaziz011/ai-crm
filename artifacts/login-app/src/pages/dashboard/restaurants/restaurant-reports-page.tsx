import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { DashboardStatCard } from "@/components/dashboard/ui";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { BarChart3 } from "lucide-react";
import { restaurantRpcRows } from "@/lib/restaurants/restaurant-menu";
import {
  formatRestaurantAmount,
  RESTAURANT_ORDER_TYPES,
  RESTAURANT_PAYMENT_METHODS,
  RESTAURANT_REPORT_COUNT_KPIS,
  RESTAURANT_REPORT_MONEY_KPIS,
  RESTAURANT_REPORTS_VIEW,
  RESTAURANT_SOURCE_CHANNELS,
  type RestaurantReportSummary,
} from "@/lib/restaurants/restaurant-phase7";
import {
  callRestaurantRpc,
  RESTAURANT_SELECT_CLASS,
  RestaurantPageHeader,
  RestaurantQueryError,
  useRestaurantBranches,
  useRestaurantPageAccess,
  useRestaurantPageGate,
} from "./restaurant-ops-shared";
import { RestaurantPageFrame, RestaurantSurface } from "./restaurant-ui";

const REPORTS_KEY = "restaurant-reports";

const PAYMENT_STATUSES = [
  "unpaid",
  "cod_pending",
  "pending",
  "processing",
  "paid",
  "failed",
  "expired",
  "cancelled",
  "refunded",
  "partially_refunded",
] as const;

const ORDER_STATUSES = [
  "pending",
  "confirmed",
  "preparing",
  "ready",
  "out_for_delivery",
  "completed",
  "cancelled",
] as const;

type Column = { key: string; label: string; render: (row: Record<string, unknown>) => string };

function localDate(offsetDays: number): string {
  const date = new Date();
  date.setDate(date.getDate() + offsetDays);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${String(date.getDate()).padStart(2, "0")}`;
}

export function RestaurantReportsPage() {
  const { t } = useTranslation("common");
  const access = useRestaurantPageAccess([RESTAURANT_REPORTS_VIEW]);
  const { companyId } = access;
  const ready = Boolean(companyId) && access.isReady && access.canView;
  const branchState = useRestaurantBranches(companyId, ready);
  const [branchId, setBranchId] = useState("");
  const [from, setFrom] = useState(() => localDate(-29));
  const [to, setTo] = useState(() => localDate(0));
  const [source, setSource] = useState("");
  const [orderType, setOrderType] = useState("");
  const [paymentMethod, setPaymentMethod] = useState("");
  const [paymentStatus, setPaymentStatus] = useState("");
  const [status, setStatus] = useState("");

  const range = { p_from: from || null, p_to: to || null, p_branch_id: branchId || null };
  const scope = { ...range, p_source: source || null, p_order_type: orderType || null };
  const summaryArgs = {
    ...scope,
    p_payment_method: paymentMethod || null,
    p_payment_status: paymentStatus || null,
    p_status: status || null,
  };

  const currencyQuery = useQuery({
    queryKey: [REPORTS_KEY, companyId, "currency", branchId],
    enabled: ready,
    queryFn: async () => {
      const { supabase } = await import("@/lib/supabase");
      if (branchId) {
        const branch = await supabase
          .from("restaurant_branch_settings")
          .select("currency")
          .eq("company_id", companyId)
          .eq("branch_id", branchId)
          .maybeSingle();
        if (branch.error) throw new Error(branch.error.message);
        return String(branch.data?.currency ?? "").trim().toUpperCase();
      }
      const branches = await supabase
        .from("restaurant_branch_settings")
        .select("currency")
        .eq("company_id", companyId);
      if (branches.error) throw new Error(branches.error.message);
      const codes = [...new Set((branches.data ?? []).map((row) => String((row as { currency?: string | null }).currency ?? "").trim().toUpperCase()).filter(Boolean))];
      return codes.length === 1 ? codes[0]! : codes.join(" · ");
    },
  });

  const summaryQuery = useQuery({
    queryKey: [REPORTS_KEY, companyId, "summary", summaryArgs],
    enabled: ready,
    queryFn: async () =>
      (await callRestaurantRpc("restaurant_report_summary", summaryArgs)) as RestaurantReportSummary,
  });

  const productsQuery = useQuery({
    queryKey: [REPORTS_KEY, companyId, "products", scope],
    enabled: ready,
    queryFn: async () =>
      restaurantRpcRows<Record<string, unknown>>(
        await callRestaurantRpc("restaurant_report_products", { ...scope, p_limit: 50 }),
      ),
  });

  const driversQuery = useQuery({
    queryKey: [REPORTS_KEY, companyId, "drivers", range],
    enabled: ready,
    queryFn: async () =>
      restaurantRpcRows<Record<string, unknown>>(await callRestaurantRpc("restaurant_report_drivers", range)),
  });

  const gate = useRestaurantPageGate(access);
  if (gate) return <RestaurantPageFrame>{gate}</RestaurantPageFrame>;

  const summary = summaryQuery.data ?? null;
  const currency = currencyQuery.isSuccess ? (currencyQuery.data ?? "") : (summary?.currency ?? "");
  const money = (value: unknown) => formatRestaurantAmount(value, currency);

  const select = (
    id: string,
    label: string,
    value: string,
    onChange: (next: string) => void,
    options: Array<{ value: string; label: string }>,
  ) => (
    <div className="grid gap-2">
      <Label htmlFor={id}>{label}</Label>
      <select id={id} className={RESTAURANT_SELECT_CLASS} value={value} onChange={(event) => onChange(event.target.value)}>
        <option value="">{t("restaurantReports.all")}</option>
        {options.map((option) => (
          <option key={option.value} value={option.value}>{option.label}</option>
        ))}
      </select>
    </div>
  );

  const text = (key: string, prefix: string): Column => ({
    key,
    label: t(`restaurantReports.columns.${key}`),
    render: (row) => (row[key] ? t(`${prefix}.${String(row[key])}`, { defaultValue: String(row[key]) }) : "—"),
  });
  const plain = (key: string): Column => ({
    key,
    label: t(`restaurantReports.columns.${key}`),
    render: (row) => (row[key] == null ? "—" : String(row[key])),
  });
  const amount = (key: string): Column => ({
    key,
    label: t(`restaurantReports.columns.${key}`),
    render: (row) => money(row[key]),
  });

  const breakdowns: Array<{ id: string; rows: Array<Record<string, unknown>>; columns: Column[] }> = summary
    ? [
        {
          id: "by_channel",
          rows: summary.by_channel,
          columns: [text("source_channel", "restaurantOps.channels"), plain("orders"), plain("cancelled"), amount("sales"), amount("net_revenue")],
        },
        {
          id: "by_branch",
          rows: summary.by_branch,
          columns: [plain("branch_name"), plain("orders"), plain("cancelled"), amount("sales"), amount("net_revenue")],
        },
        { id: "by_zone", rows: summary.by_zone, columns: [plain("zone_name"), plain("orders"), amount("sales"), amount("delivery_fees")] },
        {
          id: "by_order_type",
          rows: summary.by_order_type,
          columns: [text("order_type", "restaurantOps.orderTypes"), plain("orders"), amount("sales")],
        },
        {
          id: "by_payment_method",
          rows: summary.by_payment_method,
          columns: [text("payment_method", "restaurantOps.paymentMethods"), plain("orders"), amount("sales"), amount("net_revenue")],
        },
        {
          id: "by_payment_status",
          rows: summary.by_payment_status,
          columns: [{
            key: "payment_status",
            label: t("restaurantReports.columns.payment_status"),
            render: (row) => {
              const status = String(row.payment_status ?? "");
              if (!status) return "—";
              return t(`restaurantOrders.payments.${status === "cod_pending" ? "cash_pending" : status}`, { defaultValue: status });
            },
          }, plain("orders"), amount("total")],
        },
        {
          id: "by_status",
          rows: summary.by_status,
          columns: [text("status", "restaurantOrders.statuses"), plain("orders"), amount("total")],
        },
        { id: "daily", rows: summary.daily, columns: [plain("date"), plain("orders"), amount("sales"), amount("net_revenue")] },
      ]
    : [];

  return (
    <RestaurantPageFrame>
      <RestaurantPageHeader title={t("restaurantReports.title")} subtitle={t("restaurantReports.subtitle")} />

      <RestaurantSurface className="grid gap-3 p-4">
        <h2 className="text-lg font-semibold">{t("restaurantReports.filters")}</h2>
        <div className="grid gap-3 md:grid-cols-4">
          <div className="grid gap-2">
            <Label htmlFor="restaurant-report-from">{t("restaurantReports.from")}</Label>
            <Input id="restaurant-report-from" type="date" value={from} onChange={(event) => setFrom(event.target.value)} />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="restaurant-report-to">{t("restaurantReports.to")}</Label>
            <Input id="restaurant-report-to" type="date" value={to} onChange={(event) => setTo(event.target.value)} />
          </div>
          {select("restaurant-report-branch", t("restaurantOps.branch"), branchId, setBranchId,
            branchState.branches.map((branch) => ({ value: branch.id, label: branch.name })))}
          {select("restaurant-report-source", t("restaurantReports.channel"), source, setSource,
            RESTAURANT_SOURCE_CHANNELS.map((code) => ({ value: code, label: t(`restaurantOps.channels.${code}`) })))}
          {select("restaurant-report-type", t("restaurantOps.orderType"), orderType, setOrderType,
            RESTAURANT_ORDER_TYPES.map((code) => ({ value: code, label: t(`restaurantOps.orderTypes.${code}`) })))}
          {select("restaurant-report-method", t("restaurantReports.paymentMethod"), paymentMethod, setPaymentMethod,
            RESTAURANT_PAYMENT_METHODS.map((code) => ({ value: code, label: t(`restaurantOps.paymentMethods.${code}`) })))}
          {select("restaurant-report-payment-status", t("restaurantReports.paymentStatus"), paymentStatus, setPaymentStatus,
            PAYMENT_STATUSES.map((code) => ({ value: code, label: t(`restaurantOrders.payments.${code === "cod_pending" ? "cash_pending" : code}`) })))}
          {select("restaurant-report-status", t("restaurantReports.orderStatus"), status, setStatus,
            ORDER_STATUSES.map((code) => ({ value: code, label: t(`restaurantOrders.statuses.${code}`) })))}
        </div>
        <p className="text-xs text-muted-foreground">{t("restaurantReports.filterHint")}</p>
      </RestaurantSurface>

      <RestaurantQueryError error={summaryQuery.error} />
      {summaryQuery.isPending ? <p className="text-sm text-muted-foreground">{t("restaurantOps.loading")}</p> : null}

      {summary ? (
        <>
          {Number(summary.other_currency_orders) > 0 ? (
            <Alert>
              <AlertDescription>
                {t("restaurantReports.otherCurrency", { count: Number(summary.other_currency_orders), currency })}
              </AlertDescription>
            </Alert>
          ) : null}
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {RESTAURANT_REPORT_MONEY_KPIS.map((key) => (
              <DashboardStatCard key={key} label={t(`restaurantReports.kpis.${key}`)} value={money(summary[key])} icon={BarChart3} />
            ))}
            {RESTAURANT_REPORT_COUNT_KPIS.map((key) => (
              <DashboardStatCard key={key} label={t(`restaurantReports.kpis.${key}`)} value={String(summary[key] ?? 0)} icon={BarChart3} />
            ))}
          </div>
          {breakdowns.map((table) => (
            <ReportTable
              key={table.id}
              title={t(`restaurantReports.sections.${table.id}`)}
              columns={table.columns}
              rows={table.rows}
            />
          ))}
        </>
      ) : null}

      <RestaurantQueryError error={productsQuery.error} />
      {productsQuery.data ? (
        <ReportTable
          title={t("restaurantReports.sections.products")}
          columns={[
            plain("product_name"),
            plain("quantity"),
            plain("order_count"),
            {
              key: "gross_sales",
              label: t("restaurantReports.columns.gross_sales"),
              render: (row) => formatRestaurantAmount(row.gross_sales, String(row.currency ?? "").trim()),
            },
          ]}
          rows={productsQuery.data}
        />
      ) : null}

      <RestaurantQueryError error={driversQuery.error} />
      {driversQuery.data ? (
        <ReportTable
          title={t("restaurantReports.sections.drivers")}
          columns={[
            plain("driver_name"),
            plain("assignments"),
            plain("delivered"),
            plain("failed"),
            plain("returned"),
            plain("cancelled"),
            plain("active"),
            plain("avg_delivery_minutes"),
            amount("delivery_fees"),
          ]}
          rows={driversQuery.data}
        />
      ) : null}
    </RestaurantPageFrame>
  );
}

function ReportTable({
  title,
  columns,
  rows,
}: {
  title: string;
  columns: Column[];
  rows: Array<Record<string, unknown>>;
}) {
  const { t } = useTranslation("common");
  return (
    <RestaurantSurface className="grid gap-2 p-4">
      <h2 className="text-lg font-semibold">{title}</h2>
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("restaurantReports.noData")}</p>
      ) : (
        <div className="min-w-0 overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr>
                {columns.map((column) => (
                  <th key={column.key} className="px-2 py-1 text-start font-medium">{column.label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, index) => (
                <tr key={index} className="border-t">
                  {columns.map((column) => (
                    <td key={column.key} className="px-2 py-1">{column.render(row)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </RestaurantSurface>
  );
}

export default RestaurantReportsPage;
