import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ClipboardList, MoreHorizontal, Search } from "lucide-react";
import { useAuth } from "@/context/auth-context";
import { useRegisterFloatingAiContext } from "@/context/floating-ai-context";
import { useAuthUser } from "@/hooks/use-rbac";
import { useToast } from "@/hooks/use-toast";
import {
  useSalesOrderApprovalActions,
  useSalesOrdersList,
} from "@/hooks/sales/use-sales-orders";
import { allowedLifecycleTransitionsFrom } from "@/lib/sales-orders/sales-orders-query";
import {
  SALES_ORDER_STATUSES,
  SALES_ORDERS_PAGE_SIZES,
  type SalesOrderPaymentMethod,
  type SalesOrderStatus,
  type SalesOrdersPageSize,
} from "@/lib/sales-orders/sales-order-types";
import { formatSalesMoney } from "@/lib/sales/sales-localize";
import { EnterpriseEmptyState } from "@/components/enterprise";
import { DashboardErrorBanner } from "@/components/dashboard/ui";
import { NumberedListPagination } from "@/components/ui/numbered-list-pagination";
import { SalesOrderDetailsPanel } from "@/components/sales-orders/sales-order-details-panel";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

type LifecycleMenuStatus = "processing" | "out_for_delivery" | "delivered";

const LIFECYCLE_MENU_STATUSES: readonly LifecycleMenuStatus[] = [
  "processing",
  "out_for_delivery",
  "delivered",
];

function statusBadgeClass(status: SalesOrderStatus): string {
  switch (status) {
    case "delivered":
      return "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300";
    case "cancelled":
      return "bg-destructive/10 text-destructive";
    case "pending_approval":
      return "bg-amber-500/15 text-amber-800 dark:text-amber-300";
    case "confirmed":
    case "processing":
    case "out_for_delivery":
      return "bg-sky-500/15 text-sky-800 dark:text-sky-300";
    default:
      return "bg-muted text-muted-foreground";
  }
}

export function SalesOrdersPage() {
  const { t, i18n } = useTranslation("common");
  const { profile } = useAuth();
  const { user, hasPermission, isSuperAdmin } = useAuthUser();
  const { toast } = useToast();
  const companyId = profile?.company_id ?? null;
  const canView = isSuperAdmin || hasPermission("orders.view");
  const canEdit = isSuperAdmin || hasPermission("orders.edit");
  const { updateLifecycleStatus } = useSalesOrderApprovalActions(companyId);
  const [statusUpdatingOrderId, setStatusUpdatingOrderId] = useState<string | null>(null);

  const changeLifecycleStatus = (orderId: string, toStatus: LifecycleMenuStatus) => {
    if (!user?.id) return;
    setStatusUpdatingOrderId(orderId);
    updateLifecycleStatus.mutate(
      { orderId, userId: user.id, toStatus },
      {
        onSuccess: () => {
          toast({
            title: t("salesOrders.actions.statusUpdated", {
              status: t(`salesOrders.status.${toStatus}`),
            }),
          });
        },
        onError: (error) => {
          toast({
            variant: "destructive",
            title: t("salesOrders.actions.statusUpdateFailed"),
            description: error instanceof Error ? error.message : undefined,
          });
        },
        onSettled: () => setStatusUpdatingOrderId(null),
      },
    );
  };
  useRegisterFloatingAiContext({
    page: "sales-orders",
    moduleLabel: t("navigation.salesOrders"),
    pageTitle: t("navigation.salesOrders"),
  });

  const [search, setSearch] = useState("");

  const [status, setStatus] = useState<SalesOrderStatus | "all">("all");
  const [paymentMethod, setPaymentMethod] = useState<SalesOrderPaymentMethod | "all">("all");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<SalesOrdersPageSize>(25);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detailsOpen, setDetailsOpen] = useState(false);

  const filters = useMemo(
    () => ({ search, status, paymentMethod, dateFrom, dateTo, page, pageSize }),
    [search, status, paymentMethod, dateFrom, dateTo, page, pageSize],
  );

  const list = useSalesOrdersList(canView ? companyId : null, filters);
  const items = list.data?.items ?? [];
  const total = list.data?.total ?? 0;
  const totalPages = list.data?.totalPages ?? 1;

  if (!canView) {
    return (
      <div className="space-y-2 p-6" dir={i18n.dir()}>
        <h1 className="text-[1.35rem] font-semibold tracking-tight">{t("navigation.salesOrders")}</h1>
        <p className="text-sm text-muted-foreground">{t("salesOrders.noPermission")}</p>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 w-full flex-col gap-5" dir={i18n.dir()} data-testid="sales-orders-page">
      <div className="space-y-1">
        <h1 className="text-[1.35rem] font-semibold tracking-tight">{t("navigation.salesOrders")}</h1>
        <p className="max-w-2xl text-[13px] text-muted-foreground">{t("salesOrders.subtitle")}</p>
        <p className="max-w-2xl text-[12px] text-muted-foreground">{t("salesOrders.listHint")}</p>
      </div>

      <div className="space-y-3 rounded-2xl border border-border/50 bg-card/40 p-4">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="space-y-1 sm:col-span-2">
            <Label htmlFor="sales-orders-search">{t("salesOrders.filters.search")}</Label>
            <div className="relative">
              <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                id="sales-orders-search"
                className="ps-9"
                value={search}
                placeholder={t("salesOrders.filters.searchPlaceholder")}
                onChange={(event) => {
                  setSearch(event.target.value);
                  setPage(1);
                }}
              />
            </div>
          </div>
          <div className="space-y-1">
            <Label htmlFor="sales-orders-status">{t("salesOrders.filters.status")}</Label>
            <select
              id="sales-orders-status"
              className="flex h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
              value={status}
              onChange={(event) => {
                const next = event.target.value;
                setStatus(next === "all" ? "all" : (next as SalesOrderStatus));
                setPage(1);
              }}
            >
              <option value="all">{t("salesOrders.filters.allStatuses")}</option>
              {SALES_ORDER_STATUSES.map((value) => (
                <option key={value} value={value}>
                  {t(`salesOrders.status.${value}`)}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1">
            <Label htmlFor="sales-orders-payment">{t("salesOrders.filters.payment")}</Label>
            <select
              id="sales-orders-payment"
              className="flex h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
              value={paymentMethod}
              onChange={(event) => {
                const next = event.target.value;
                setPaymentMethod(next === "all" ? "all" : (next as SalesOrderPaymentMethod));
                setPage(1);
              }}
            >
              <option value="all">{t("salesOrders.filters.allPayments")}</option>
              <option value="cash_on_delivery">{t("salesOrders.payment.cash_on_delivery")}</option>
            </select>
          </div>
        </div>
        <div className="grid max-w-xl grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="space-y-1">
            <Label htmlFor="sales-orders-from">{t("salesOrders.filters.from")}</Label>
            <Input
              id="sales-orders-from"
              type="date"
              value={dateFrom}
              onChange={(event) => {
                setDateFrom(event.target.value);
                setPage(1);
              }}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="sales-orders-to">{t("salesOrders.filters.to")}</Label>
            <Input
              id="sales-orders-to"
              type="date"
              value={dateTo}
              onChange={(event) => {
                setDateTo(event.target.value);
                setPage(1);
              }}
            />
          </div>
        </div>
      </div>

      {list.error ? <DashboardErrorBanner message={list.error.message} /> : null}

      {list.isLoading ? (
        <div className="space-y-2">
          <Skeleton className="h-16 w-full rounded-2xl" />
          <Skeleton className="h-16 w-full rounded-2xl" />
          <Skeleton className="h-16 w-full rounded-2xl" />
        </div>
      ) : items.length === 0 ? (
        <EnterpriseEmptyState
          icon={<ClipboardList className="size-6" aria-hidden />}
          title={t("salesOrders.emptyTitle")}
          description={t("salesOrders.emptyBody")}
        />
      ) : (
        <div className="overflow-hidden rounded-2xl border border-border/50 bg-card/40 shadow-sm">
          <div className="hidden border-b border-border/40 bg-muted/20 px-4 py-2.5 text-[11px] font-semibold uppercase tracking-[0.06em] text-muted-foreground xl:grid xl:grid-cols-[minmax(0,1.1fr)_minmax(0,1.2fr)_minmax(0,1.1fr)_minmax(0,1.4fr)_minmax(0,0.7fr)_minmax(0,0.9fr)_minmax(0,0.8fr)_minmax(0,0.9fr)_minmax(0,1fr)_auto] xl:gap-3">
            <span>{t("salesOrders.columns.orderNumber")}</span>
            <span>{t("salesOrders.columns.customer")}</span>
            <span>{t("salesOrders.columns.phone")}</span>
            <span>{t("salesOrders.columns.product")}</span>
            <span>{t("salesOrders.columns.quantity")}</span>
            <span>{t("salesOrders.columns.lineTotal")}</span>
            <span>{t("salesOrders.columns.deliveryFee")}</span>
            <span>{t("salesOrders.columns.payment")}</span>
            <span>{t("salesOrders.columns.status")}</span>
            <span>{t("salesOrders.columns.actions")}</span>
          </div>

          <div className="divide-y divide-border/40">
            {items.map((row) => (
              <div
                key={row.rowKey}
                className="grid gap-2 px-4 py-3 text-sm xl:grid-cols-[minmax(0,1.1fr)_minmax(0,1.2fr)_minmax(0,1.1fr)_minmax(0,1.4fr)_minmax(0,0.7fr)_minmax(0,0.9fr)_minmax(0,0.8fr)_minmax(0,0.9fr)_minmax(0,1fr)_auto] xl:items-center xl:gap-3"
                data-testid="sales-order-line-row"
                data-order-id={row.orderId}
              >
                <div>
                  <p className="font-medium">{row.orderNumber}</p>
                  <p className="text-xs text-muted-foreground xl:hidden">
                    {new Date(row.createdAt).toLocaleString(i18n.language)}
                  </p>
                </div>
                <p className="min-w-0 text-start">{row.customerName || "—"}</p>
                <p className="min-w-0 text-start">
                  <span dir="ltr" className="inline-block">
                    {row.customerPhone || "—"}
                  </span>
                </p>
                <p className="min-w-0 truncate text-start">{row.productName || t("salesOrders.noItems")}</p>
                <p className="tabular-nums">{row.itemId ? row.quantity : "—"}</p>
                <p className="tabular-nums">
                  {row.itemId
                    ? formatSalesMoney(row.lineTotal, row.currency, i18n.language)
                    : "—"}
                </p>
                <p className="tabular-nums">
                  {formatSalesMoney(row.deliveryFee, row.currency, i18n.language)}
                </p>
                <p>{t(`salesOrders.payment.${row.paymentMethod}`)}</p>
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={cn(
                      "rounded-full px-2 py-0.5 text-[11px] font-medium",
                      statusBadgeClass(row.status),
                    )}
                  >
                    {t(`salesOrders.status.${row.status}`)}
                  </span>
                  <span className="hidden text-xs text-muted-foreground xl:inline">
                    {new Date(row.createdAt).toLocaleDateString(i18n.language)}
                  </span>
                </div>
                <div className="flex items-center gap-1">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="rounded-xl"
                    onClick={() => {
                      setSelectedId(row.orderId);
                      setDetailsOpen(true);
                    }}
                  >
                    {t("salesOrders.actions.view")}
                  </Button>
                  {canEdit && user?.id
                    ? (() => {
                        const transitions = allowedLifecycleTransitionsFrom(row.status).filter(
                          (next): next is LifecycleMenuStatus =>
                            (LIFECYCLE_MENU_STATUSES as readonly string[]).includes(next),
                        );
                        if (transitions.length === 0) return null;
                        const updating =
                          updateLifecycleStatus.isPending && statusUpdatingOrderId === row.orderId;
                        return (
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <Button
                                type="button"
                                size="icon"
                                variant="ghost"
                                className="size-8 rounded-xl"
                                disabled={updating}
                                aria-label={t("salesOrders.actions.more")}
                                data-testid="sales-order-status-menu"
                              >
                                <MoreHorizontal className="size-4" aria-hidden />
                              </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end">
                              <DropdownMenuLabel>{t("salesOrders.actions.changeStatus")}</DropdownMenuLabel>
                              <DropdownMenuSeparator />
                              {transitions.map((next) => (
                                <DropdownMenuItem
                                  key={next}
                                  disabled={updateLifecycleStatus.isPending}
                                  data-testid={`sales-order-status-option-${next}`}
                                  aria-label={t("salesOrders.actions.setStatus", {
                                    status: t(`salesOrders.status.${next}`),
                                  })}
                                  onSelect={() => changeLifecycleStatus(row.orderId, next)}
                                >
                                  {t(`salesOrders.status.${next}`)}
                                </DropdownMenuItem>
                              ))}
                            </DropdownMenuContent>
                          </DropdownMenu>
                        );
                      })()
                    : null}
                </div>
              </div>
            ))}
          </div>

          <NumberedListPagination
            page={page}
            totalPages={totalPages}
            total={total}
            pageSize={pageSize}
            pageSizeOptions={SALES_ORDERS_PAGE_SIZES}
            onPageChange={setPage}
            onPageSizeChange={(next) => {
              setPageSize((SALES_ORDERS_PAGE_SIZES as readonly number[]).includes(next) ? (next as SalesOrdersPageSize) : 25);
              setPage(1);
            }}
          />
        </div>
      )}

      <SalesOrderDetailsPanel
        companyId={companyId}
        orderId={selectedId}
        open={detailsOpen}
        onOpenChange={(open) => {
          setDetailsOpen(open);
          if (!open) setSelectedId(null);
        }}
      />
    </div>
  );
}
