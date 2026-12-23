import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { ClipboardList, MoreHorizontal, Search } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { DashboardStatCard } from "@/components/dashboard/ui";
import { EnterpriseEmptyState } from "@/components/enterprise";
import { RestaurantDataTable, RestaurantPageShell, RestaurantStatusBadge, RestaurantSurface, RestaurantTableSkeleton } from "./restaurant-ui";
import { useAuth } from "@/context/auth-context";
import { useCompanyPermissionAuth } from "@/hooks/billing/use-company-permission-auth";
import { useToast } from "@/hooks/use-toast";
import { restaurantRpcRows } from "@/lib/restaurants/restaurant-menu";
import {
  parseRestaurantCartPrice,
  parseRestaurantOrderDetail,
  restaurantAddressText,
  restaurantDisplayedPriceChanged,
  restaurantFulfillmentMethodLabelKey,
  restaurantFulfillmentStatusLabelKey,
  restaurantFulfillmentStatusTransitions,
  restaurantOrderStatusLabelKey,
  restaurantOrderStatusTransitions,
  restaurantOrderingAccessDenied,
  restaurantOrderingErrorKey,
  restaurantPaymentStatusLabelKey,
  restaurantTaxModeLabelKey,
  type RestaurantBranchOption,
  type RestaurantCartPriceSnapshot,
  type RestaurantCartRow,
  type RestaurantDeliveryZoneRow,
  type RestaurantOrderDetail,
  type RestaurantOrderItemRow,
  type RestaurantOrderRow,
} from "@/lib/restaurants/restaurant-ordering";
import {
  RESTAURANT_ORDERS_MANAGE,
  RESTAURANT_ORDERS_VIEW,
  restaurantMoneyFromMinor,
  restaurantMoneyFromMinorNumber,
  restaurantMoneyToMinor,
} from "@/lib/restaurants/restaurant-ordering-money";
import { refundRestaurantOrder } from "@/lib/restaurants/restaurant-payments-api";
import {
  formatRestaurantDateTime,
  RESTAURANT_PAYMENTS_MANAGE,
  RESTAURANT_POS_MANAGE,
  parseRestaurantRefundBalance,
  restaurantDisplayNumber,
  restaurantOrderTypeLabelKey,
  restaurantRefundAmountProblem,
  restaurantSourceChannelLabelKey,
  RESTAURANT_SOURCE_CHANNELS,
} from "@/lib/restaurants/restaurant-phase7";
import { supabase } from "@/lib/supabase";
import { notifyRestaurantOrderStatus } from "@/lib/restaurants/restaurant-order-notify";
import { RestaurantReceiptPrint } from "./restaurant-receipt-print";

const ORDERS_KEY = "restaurant-orders";
const SELECT_CLASS = "h-10 rounded-md border bg-background px-3";

function useOrderErrorText() {
  const { t } = useTranslation("common");
  return (message: string) => {
    const key = restaurantOrderingErrorKey(message);
    return key ? t(key) : message;
  };
}

function formatMoney(value: number | string | null | undefined, currency: string): string {
  const minor = restaurantMoneyToMinor(value);
  if (minor == null) return "—";
  const amount = restaurantMoneyFromMinor(minor);
  return currency ? `${amount} ${currency}` : amount;
}

function statusText(
  t: (key: string) => string,
  key: string | null,
  fallback: string,
): string {
  return key ? t(key) : fallback;
}

export function RestaurantOrdersPage() {
  const { t, i18n } = useTranslation("common");
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const errorText = useOrderErrorText();
  const { company } = useAuth();
  const companyId = company?.id ?? null;
  const { hasCompanyPermission, isReady } = useCompanyPermissionAuth();
  const canView = hasCompanyPermission(RESTAURANT_ORDERS_VIEW)
    || hasCompanyPermission(RESTAURANT_ORDERS_MANAGE)
    || hasCompanyPermission(RESTAURANT_POS_MANAGE);
  const canManage = hasCompanyPermission(RESTAURANT_ORDERS_MANAGE);
  const canChangeStatus = canManage || hasCompanyPermission(RESTAURANT_POS_MANAGE);
  const canRefund = hasCompanyPermission(RESTAURANT_PAYMENTS_MANAGE);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [branchId, setBranchId] = useState("");
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [paymentFilter, setPaymentFilter] = useState("all");
  const [branchFilter, setBranchFilter] = useState("all");
  const [channelFilter, setChannelFilter] = useState("all");
  const [sortKey, setSortKey] = useState<"newest" | "oldest" | "total" | "number">("newest");
  const [staffCartOpen, setStaffCartOpen] = useState(false);
  const [cartId, setCartId] = useState<string | null>(null);
  const [sessionKey, setSessionKey] = useState<string | null>(null);
  const [productId, setProductId] = useState("");
  const [quantity, setQuantity] = useState("1");
  const [method, setMethod] = useState<"pickup" | "delivery">("pickup");
  const [zoneId, setZoneId] = useState("");
  const [fulfillmentReady, setFulfillmentReady] = useState(false);
  const [preview, setPreview] = useState<RestaurantCartPriceSnapshot | null>(null);
  const [priceChanged, setPriceChanged] = useState(false);
  const lastTotalRef = useRef<number | string | null>(null);

  const ordersQuery = useQuery({
    queryKey: [ORDERS_KEY, companyId, "list"],
    enabled: Boolean(companyId) && isReady && canView,
    refetchInterval: 10_000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("restaurant_order_list", { p_limit: 50 });
      if (error) throw new Error(error.message);
      return restaurantRpcRows<RestaurantOrderRow>(data);
    },
  });

  const detailQuery = useQuery({
    queryKey: [ORDERS_KEY, companyId, "detail", selectedId],
    enabled: Boolean(companyId && selectedId) && isReady && canView,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("restaurant_order_get", { p_order_id: selectedId });
      if (error) throw new Error(error.message);
      const detail = parseRestaurantOrderDetail(data);
      if (!detail) throw new Error("order_not_found");
      return detail;
    },
  });

  const branchesQuery = useQuery({
    queryKey: [ORDERS_KEY, companyId, "branches"],
    enabled: Boolean(companyId) && isReady && canView,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("restaurant_accessible_branches");
      if (error) throw new Error(error.message);
      return restaurantRpcRows<RestaurantBranchOption>(data);
    },
  });

  const zonesQuery = useQuery({
    queryKey: [ORDERS_KEY, companyId, "zones", branchId],
    enabled: Boolean(companyId && branchId) && isReady && canView,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("restaurant_delivery_zone_list", { p_branch_id: branchId });
      if (error) throw new Error(error.message);
      return restaurantRpcRows<RestaurantDeliveryZoneRow>(data);
    },
  });

  const publishedMenuQuery = useQuery({
    queryKey: [ORDERS_KEY, companyId, "published-menu", branchId, i18n.language],
    enabled: Boolean(companyId && branchId && canManage) && isReady,
    queryFn: async () => {
      const language = i18n.language.split("-")[0] ?? "";
      const { data, error } = await supabase.rpc("restaurant_pos_menu", {
        p_company_id: companyId,
        p_branch_id: branchId,
        p_language: ["ar", "en", "de"].includes(language) ? language : null,
      });
      if (error) throw new Error(error.message);
      const menu = data as { items?: unknown } | null;
      return (Array.isArray(menu?.items) ? menu.items : []).flatMap((item) => {
        if (!item || typeof item !== "object") return [];
        const row = item as { id?: string; name?: string; price?: number; currency?: string };
        if (!row.id) return [];
        return [{ id: row.id, name: row.name ?? "", price: Number(row.price ?? 0), currency: row.currency ?? "" }];
      });
    },
  });

  useEffect(() => {
    const first = branchesQuery.data?.[0]?.id;
    if (!branchId && first) setBranchId(first);
  }, [branchId, branchesQuery.data]);

  const action = useMutation({
    mutationFn: async (call: { name: string; args: Record<string, unknown> }) => {
      const { data, error } = await supabase.rpc(call.name, call.args);
      if (error) throw new Error(error.message);
      return data;
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: [ORDERS_KEY, companyId] }),
  });

  const fail = (titleKey: string, error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    toast({ title: t(titleKey), description: errorText(message), variant: "destructive" });
  };

  const resetCartPreview = () => {
    setPreview(null);
    setPriceChanged(false);
    lastTotalRef.current = null;
    setFulfillmentReady(false);
  };

  const rememberPrice = (data: unknown) => {
    const next = parseRestaurantCartPrice(data);
    if (!next) throw new Error("invalid_price");
    setPriceChanged(restaurantDisplayedPriceChanged(lastTotalRef.current, next.total));
    lastTotalRef.current = next.total;
    setPreview(next);
  };

  const runStatus = async (name: string, args: Record<string, unknown>) => {
    try {
      await action.mutateAsync({ name, args });
      if (typeof args.p_order_id === "string") void notifyRestaurantOrderStatus(args.p_order_id);
      toast({ title: t("restaurantOrders.saved") });
    } catch (error) {
      fail("restaurantOrders.saveFailed", error);
    }
  };

  const createCart = async () => {
    const session = crypto.randomUUID();
    try {
      const data = await action.mutateAsync({
        name: "restaurant_cart_create",
        args: {
          p_branch_id: branchId,
          p_source_channel: "internal",
          p_session_key: session,
          p_content_language: null,
        },
      });
      const cart = restaurantRpcRows<RestaurantCartRow>(data)[0];
      if (!cart?.id) throw new Error("cart_not_found");
      setCartId(cart.id);
      setSessionKey(session);
      setProductId("");
      setQuantity("1");
      setMethod("pickup");
      setZoneId("");
      resetCartPreview();
      toast({ title: t("restaurantOrders.cartCreated") });
    } catch (error) {
      fail("restaurantOrders.confirmFailed", error);
    }
  };

  const addItem = async () => {
    const qty = Number(quantity);
    if (!productId.trim() || !Number.isInteger(qty) || qty < 1 || qty > 99) {
      fail("restaurantOrders.confirmFailed", new Error("invalid_quantity"));
      return;
    }
    try {
      await action.mutateAsync({
        name: "restaurant_cart_add_item",
        args: {
          p_cart_id: cartId,
          p_product_id: productId.trim(),
          p_quantity: qty,
          p_variant_id: null,
          p_modifier_ids: null,
          p_special_instructions: null,
          p_item_notes: null,
          p_session_key: sessionKey,
        },
      });
      setPreview(null);
      setPriceChanged(false);
      lastTotalRef.current = null;
      toast({ title: t("restaurantOrders.saved") });
    } catch (error) {
      fail("restaurantOrders.confirmFailed", error);
    }
  };

  const setFulfillment = async () => {
    try {
      await action.mutateAsync({
        name: "restaurant_cart_set_fulfillment",
        args: {
          p_cart_id: cartId,
          p_method: method,
          p_delivery_zone_id: method === "delivery" ? zoneId || null : null,
          p_delivery_address: null,
          p_session_key: sessionKey,
        },
      });
      setFulfillmentReady(true);
      setPreview(null);
      setPriceChanged(false);
      lastTotalRef.current = null;
      toast({ title: t("restaurantOrders.saved") });
    } catch (error) {
      fail("restaurantOrders.confirmFailed", error);
    }
  };

  const previewPrice = async () => {
    try {
      const data = await action.mutateAsync({
        name: "restaurant_cart_price",
        args: { p_cart_id: cartId, p_session_key: sessionKey },
      });
      rememberPrice(data);
    } catch (error) {
      fail("restaurantOrders.confirmFailed", error);
    }
  };

  const confirmOrder = async () => {
    try {
      const data = await action.mutateAsync({
        name: "restaurant_order_confirm",
        args: {
          p_cart_id: cartId,
          p_idempotency_key: cartId,
          p_session_key: sessionKey,
        },
      });
      const order = restaurantRpcRows<RestaurantOrderRow>(data)[0];
      if (order?.id) setSelectedId(order.id);
      setCartId(null);
      setSessionKey(null);
      resetCartPreview();
      toast({ title: t("restaurantOrders.orderConfirmed") });
    } catch (error) {
      fail("restaurantOrders.confirmFailed", error);
    }
  };

  if (!companyId) {
    return <Alert><AlertDescription>{t("restaurantOrders.companyRequired")}</AlertDescription></Alert>;
  }

  const orders = ordersQuery.data ?? [];
  const branches = branchesQuery.data ?? [];
  const zones = zonesQuery.data ?? [];
  const serverDenied = ordersQuery.error ? restaurantOrderingAccessDenied(ordersQuery.error.message) : false;
  const branchName = (id: string) => branches.find((branch) => branch.id === id)?.name ?? id;
  const query = search.trim().toLowerCase();
  const visibleOrders = orders
    .filter((order) => {
      if (statusFilter !== "all" && order.status !== statusFilter) return false;
      if (paymentFilter !== "all" && order.payment_status !== paymentFilter) return false;
      if (branchFilter !== "all" && order.branch_id !== branchFilter) return false;
      if (channelFilter !== "all" && order.source_channel !== channelFilter) return false;
      if (!query) return true;
      const haystack = [
        order.order_number,
        String(order.display_number ?? ""),
        order.guest_contact?.name ?? "",
        order.guest_contact?.phone ?? "",
      ].join(" ").toLowerCase();
      return haystack.includes(query);
    })
    .sort((left, right) => {
      if (sortKey === "oldest") return left.created_at.localeCompare(right.created_at);
      if (sortKey === "number") return (right.display_number ?? 0) - (left.display_number ?? 0);
      if (sortKey === "total") return (restaurantMoneyToMinor(right.total) ?? 0) - (restaurantMoneyToMinor(left.total) ?? 0);
      return right.created_at.localeCompare(left.created_at);
    });
  const unpaidStatuses = new Set(["unpaid", "cod_pending", "pending", "processing", "failed"]);

  return (
    <RestaurantPageShell title={t("restaurantOrders.title")} subtitle={t("restaurantOrders.subtitle")}>
      {!isReady ? <RestaurantTableSkeleton rows={3} /> : null}

      {isReady && (!canView || serverDenied) ? (
        <Alert variant="destructive"><AlertDescription>{t("restaurantOrders.permissionDenied")}</AlertDescription></Alert>
      ) : null}

      {isReady && canView && !serverDenied ? (
        <>
          <p className="text-sm text-muted-foreground">{t("restaurantOrders.audience")}</p>
          {!canChangeStatus ? <p className="text-sm text-muted-foreground">{t("restaurantOrders.readOnly")}</p> : null}

          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <DashboardStatCard label={t("restaurantOrders.kpiNew")} value={orders.filter((order) => order.status === "pending").length} icon={ClipboardList} onClick={() => setStatusFilter("pending")} />
            <DashboardStatCard label={t("restaurantOrders.kpiPreparing")} value={orders.filter((order) => order.status === "preparing").length} icon={ClipboardList} onClick={() => setStatusFilter("preparing")} />
            <DashboardStatCard label={t("restaurantOrders.kpiReady")} value={orders.filter((order) => order.status === "ready").length} icon={ClipboardList} onClick={() => setStatusFilter("ready")} />
            <DashboardStatCard label={t("restaurantOrders.kpiUnpaid")} value={orders.filter((order) => unpaidStatuses.has(order.payment_status)).length} icon={ClipboardList} onClick={() => setPaymentFilter("unpaid")} />
          </div>
          <p className="text-xs text-muted-foreground">{t("restaurantOrders.inboxHint")}</p>

          <div className="grid gap-3 rounded-2xl border border-border/50 bg-card/40 p-4 md:grid-cols-2 xl:grid-cols-6">
            <div className="grid gap-1 md:col-span-2">
              <Label htmlFor="restaurant-orders-search">{t("restaurantOrders.search")}</Label>
              <div className="relative">
                <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                <Input id="restaurant-orders-search" className="ps-9" value={search} placeholder={t("restaurantOrders.searchPlaceholder")} onChange={(event) => setSearch(event.target.value)} />
              </div>
            </div>
            <FilterSelect id="restaurant-orders-status" label={t("restaurantOrders.orderStatus")} value={statusFilter} onChange={setStatusFilter} options={["pending", "confirmed", "preparing", "ready", "out_for_delivery", "completed", "cancelled"].map((status) => ({ value: status, label: t(`restaurantOrders.statuses.${status}`) }))} allLabel={t("restaurantOrders.filterAll")} />
            <FilterSelect id="restaurant-orders-payment" label={t("restaurantOrders.paymentStatus")} value={paymentFilter} onChange={setPaymentFilter} options={["unpaid", "cod_pending", "pending", "processing", "paid", "failed", "refunded", "partially_refunded"].map((status) => ({ value: status, label: t(`restaurantOrders.payments.${status}`) }))} allLabel={t("restaurantOrders.filterAll")} />
            <FilterSelect id="restaurant-orders-branch-filter" label={t("restaurantOrders.branch")} value={branchFilter} onChange={setBranchFilter} options={branches.map((branch) => ({ value: branch.id, label: branch.name }))} allLabel={t("restaurantOrders.filterAll")} />
            <FilterSelect id="restaurant-orders-channel" label={t("restaurantOrders.channel")} value={channelFilter} onChange={setChannelFilter} options={RESTAURANT_SOURCE_CHANNELS.map((channel) => ({ value: channel, label: statusText(t, restaurantSourceChannelLabelKey(channel), channel) }))} allLabel={t("restaurantOrders.filterAll")} />
            <FilterSelect id="restaurant-orders-sort" label={t("restaurantOrders.sort")} value={sortKey} onChange={(value) => setSortKey(value as typeof sortKey)} options={[
              { value: "newest", label: t("restaurantOrders.sortNewest") },
              { value: "oldest", label: t("restaurantOrders.sortOldest") },
              { value: "total", label: t("restaurantOrders.sortTotal") },
              { value: "number", label: t("restaurantOrders.sortNumber") },
            ]} />
          </div>

          {ordersQuery.error && !serverDenied ? (
            <Alert variant="destructive"><AlertDescription>{errorText(ordersQuery.error.message)}</AlertDescription></Alert>
          ) : null}

          <RestaurantSurface>
            {ordersQuery.isPending ? <RestaurantTableSkeleton /> : null}
            {ordersQuery.isSuccess && visibleOrders.length === 0 ? (
              <div className="p-4">
                <EnterpriseEmptyState
                  icon={<ClipboardList className="size-6" aria-hidden />}
                  title={t("restaurantOrders.emptyTitle")}
                  description={t("restaurantOrders.emptyBody")}
                />
              </div>
            ) : null}
            {visibleOrders.length > 0 ? (
              <RestaurantDataTable
                columns={[
                  t("restaurantOrders.columns.number"),
                  t("restaurantOrders.columns.type"),
                  t("restaurantOrders.columns.channel"),
                  t("restaurantOrders.columns.guest"),
                  t("restaurantOrders.columns.status"),
                  t("restaurantOrders.columns.payment"),
                  t("restaurantOrders.columns.total"),
                  t("restaurantOrders.columns.time"),
                  t("restaurantOrders.columns.actions"),
                ]}
              >
                {visibleOrders.map((order) => (
                  <tr
                    key={order.id}
                    className={`cursor-pointer hover:bg-muted/30 ${selectedId === order.id ? "bg-primary/5" : ""}`}
                    onClick={() => setSelectedId(order.id)}
                  >
                    <td className="px-4 py-3 font-medium">
                      {restaurantDisplayNumber(order.display_number, order.order_number)}
                      {order.status === "pending" ? <span className="ms-2 text-[11px] font-semibold text-warning">{t("restaurantOrders.newBadge")}</span> : null}
                    </td>
                    <td className="px-4 py-3">{statusText(t, restaurantOrderTypeLabelKey(order.order_type), order.order_type ?? "—")}</td>
                    <td className="px-4 py-3">{statusText(t, restaurantSourceChannelLabelKey(order.source_channel), order.source_channel)}</td>
                    <td className="px-4 py-3">{order.guest_contact?.name || t("restaurantOrders.noGuest")}</td>
                    <td className="px-4 py-3">
                      <RestaurantStatusBadge status={order.status} label={statusText(t, restaurantOrderStatusLabelKey(order.status), order.status)} />
                    </td>
                    <td className="px-4 py-3">
                      <RestaurantStatusBadge status={order.payment_status} label={statusText(t, restaurantPaymentStatusLabelKey(order.payment_status), order.payment_status)} />
                    </td>
                    <td className="px-4 py-3 tabular-nums">{formatMoney(order.total, order.currency)}</td>
                    <td className="px-4 py-3 text-muted-foreground">{formatRestaurantDateTime(order.created_at, i18n.language)}</td>
                    <td className="px-4 py-3" onClick={(event) => event.stopPropagation()}>
                      {canChangeStatus ? (
                        <OrderStatusMenu
                          status={order.status}
                          pending={action.isPending}
                          onStatus={(status) => runStatus("restaurant_cashier_transition_status", { p_order_id: order.id, p_status: status })}
                        />
                      ) : null}
                    </td>
                  </tr>
                ))}
              </RestaurantDataTable>
            ) : null}
          </RestaurantSurface>

          <Sheet open={Boolean(selectedId)} onOpenChange={(open) => { if (!open) setSelectedId(null); }}>
            <SheetContent side="right" className="w-full overflow-y-auto sm:max-w-xl">
              <SheetHeader>
                <SheetTitle>{t("restaurantOrders.details")}</SheetTitle>
                <SheetDescription>
                  {detailQuery.data
                    ? t("restaurantOrders.orderNumber", {
                        number: detailQuery.data.order.display_number ?? detailQuery.data.order.order_number,
                      })
                    : t("restaurantOrders.details")}
                </SheetDescription>
              </SheetHeader>
              {selectedId ? (
                <OrderDetail
                  detail={detailQuery.data ?? null}
                  loading={detailQuery.isPending}
                  error={detailQuery.error}
                  canManage={canManage}
                  canChangeStatus={canChangeStatus}
                  canRefund={canRefund}
                  pending={action.isPending}
                  branchName={branchName}
                  locale={i18n.language}
                  onStatus={(status) => runStatus("restaurant_cashier_transition_status", { p_order_id: selectedId, p_status: status })}
                  onFulfillment={(status) => runStatus("restaurant_order_transition_fulfillment", { p_order_id: selectedId, p_status: status })}
                  onCollectCod={() => runStatus("restaurant_order_mark_cod_collected", { p_order_id: selectedId })}
                  onRefunded={() => {
                    void queryClient.invalidateQueries({ queryKey: [ORDERS_KEY, companyId] });
                  }}
                />
              ) : null}
            </SheetContent>
          </Sheet>

          {canManage ? (
            <section className="grid gap-4 rounded-2xl border border-border/50 bg-card/40 p-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-base font-semibold">{t("restaurantOrders.staffCart")}</h2>
                  <p className="text-sm text-muted-foreground">{t("restaurantOrders.staffCartHint")}</p>
                </div>
                <Button type="button" variant="outline" onClick={() => setStaffCartOpen((open) => !open)}>
                  {staffCartOpen ? t("restaurantOrders.staffCartHide") : t("restaurantOrders.staffCartShow")}
                </Button>
              </div>
              {staffCartOpen ? (
              <>
              <div className="grid max-w-sm gap-2">
                <Label htmlFor="restaurant-orders-branch">{t("restaurantOrders.branch")}</Label>
                <select
                  id="restaurant-orders-branch"
                  className={SELECT_CLASS}
                  value={branchId}
                  onChange={(event) => {
                    setBranchId(event.target.value);
                    setZoneId("");
                  }}
                >
                  <option value="">{t("restaurantOrders.chooseBranch")}</option>
                  {branches.map((branch) => (
                    <option key={branch.id} value={branch.id}>{branch.name}</option>
                  ))}
                </select>
              </div>
              <Button type="button" variant="outline" disabled={action.isPending || !branchId} onClick={createCart}>
                {t("restaurantOrders.createCart")}
              </Button>
              {cartId ? (
                <div className="grid gap-3">
                  <div className="grid gap-2 md:grid-cols-[1fr_8rem_auto]">
                    <div className="grid gap-2">
                      <Label htmlFor="restaurant-cart-product">{t("restaurantOrders.chooseItem")}</Label>
                      <select
                        id="restaurant-cart-product"
                        className={SELECT_CLASS}
                        value={productId}
                        onChange={(event) => setProductId(event.target.value)}
                      >
                        <option value="">{t("restaurantOrders.chooseItem")}</option>
                        {(publishedMenuQuery.data ?? []).map((item) => (
                          <option key={item.id} value={item.id}>{item.name}</option>
                        ))}
                      </select>
                      {publishedMenuQuery.isSuccess && (publishedMenuQuery.data ?? []).length === 0 ? (
                        <p className="text-sm text-muted-foreground">{t("restaurantOrders.menuEmpty")}</p>
                      ) : null}
                    </div>
                    <div className="grid gap-2">
                      <Label htmlFor="restaurant-cart-qty">{t("restaurantOrders.quantityLabel")}</Label>
                      <Input id="restaurant-cart-qty" value={quantity} onChange={(event) => setQuantity(event.target.value)} />
                    </div>
                    <div className="flex items-end">
                      <Button type="button" variant="outline" disabled={action.isPending} onClick={addItem}>
                        {t("restaurantOrders.addItem")}
                      </Button>
                    </div>
                  </div>
                  <div className="grid gap-2 md:grid-cols-2">
                    <div className="grid gap-2">
                      <Label htmlFor="restaurant-cart-method">{t("restaurantOrders.fulfillmentMethod")}</Label>
                      <select
                        id="restaurant-cart-method"
                        className={SELECT_CLASS}
                        value={method}
                        onChange={(event) => setMethod(event.target.value === "delivery" ? "delivery" : "pickup")}
                      >
                        <option value="pickup">{t("restaurantOrders.pickup")}</option>
                        <option value="delivery">{t("restaurantOrders.delivery")}</option>
                      </select>
                    </div>
                    {method === "delivery" ? (
                      <div className="grid gap-2">
                        <Label htmlFor="restaurant-cart-zone">{t("restaurantOrders.chooseZone")}</Label>
                        <select
                          id="restaurant-cart-zone"
                          className={SELECT_CLASS}
                          value={zoneId}
                          onChange={(event) => setZoneId(event.target.value)}
                        >
                          <option value="">{t("restaurantOrders.chooseZone")}</option>
                          {zones.filter((zone) => zone.is_active).map((zone) => (
                            <option key={zone.id} value={zone.id}>{zone.name}</option>
                          ))}
                        </select>
                      </div>
                    ) : null}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      disabled={action.isPending || (method === "delivery" && !zoneId)}
                      onClick={setFulfillment}
                    >
                      {t("restaurantOrders.setFulfillment")}
                    </Button>
                    <Button type="button" variant="outline" disabled={action.isPending} onClick={previewPrice}>
                      {t("restaurantOrders.previewPrice")}
                    </Button>
                    <Button type="button" disabled={action.isPending || !fulfillmentReady} onClick={confirmOrder}>
                      {t("restaurantOrders.confirmOrder")}
                    </Button>
                  </div>
                  {priceChanged ? <Alert><AlertDescription>{t("restaurantOrders.priceChanged")}</AlertDescription></Alert> : null}
                  {preview ? (
                    <div className="grid gap-1 text-sm">
                      <p className="font-medium">{t("restaurantOrders.pricePreview")}</p>
                      {preview.items.map((item, index) => (
                        <p key={`${item.product_name ?? "item"}-${index}`}>
                          {item.product_name ?? t("restaurantOrders.items")}
                          {" · "}
                          {t("restaurantOrders.quantity", { count: item.quantity ?? 0 })}
                          {" · "}
                          {formatMoney(item.line_subtotal, preview.currency)}
                        </p>
                      ))}
                      <p>{t("restaurantOrders.subtotal")}: {formatMoney(preview.subtotal, preview.currency)}</p>
                      <p>{t("restaurantOrders.deliveryFee")}: {formatMoney(preview.delivery_fee, preview.currency)}</p>
                      <p>{t("restaurantOrders.tax")}: {formatMoney(preview.tax_amount, preview.currency)} ({t(restaurantTaxModeLabelKey(preview.tax_mode))})</p>
                      <p className="font-medium">{t("restaurantOrders.total")}: {formatMoney(preview.total, preview.currency)}</p>
                    </div>
                  ) : null}
                </div>
              ) : null}
              </>
              ) : null}
            </section>
          ) : null}
        </>
      ) : null}
    </RestaurantPageShell>
  );
}

function FilterSelect({
  id,
  label,
  value,
  onChange,
  options,
  allLabel,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: Array<{ value: string; label: string }>;
  allLabel?: string;
}) {
  return (
    <div className="grid gap-1">
      <Label htmlFor={id}>{label}</Label>
      <select id={id} className={SELECT_CLASS} value={value} onChange={(event) => onChange(event.target.value)}>
        {allLabel ? <option value="all">{allLabel}</option> : null}
        {options.map((option) => (
          <option key={option.value} value={option.value}>{option.label}</option>
        ))}
      </select>
    </div>
  );
}

function OrderDetail({
  detail,
  loading,
  error,
  canManage,
  canChangeStatus,
  canRefund,
  pending,
  branchName,
  locale,
  onStatus,
  onFulfillment,
  onCollectCod,
  onRefunded,
}: {
  detail: RestaurantOrderDetail | null;
  loading: boolean;
  error: Error | null;
  canManage: boolean;
  canChangeStatus: boolean;
  canRefund: boolean;
  pending: boolean;
  branchName: (id: string) => string;
  locale: string;
  onStatus: (status: string) => void;
  onFulfillment: (status: string) => void;
  onCollectCod: () => void;
  onRefunded: () => void;
}) {
  const { t } = useTranslation("common");
  const errorText = useOrderErrorText();
  if (loading) return <p className="text-sm text-muted-foreground">{t("restaurantOrders.loading")}</p>;
  if (error) return <Alert variant="destructive"><AlertDescription>{errorText(error.message)}</AlertDescription></Alert>;
  if (!detail) return null;
  const { order, items } = detail;
  const address = restaurantAddressText(order.delivery_address_snapshot);
  const guest = [order.guest_contact?.name, order.guest_contact?.phone, order.guest_contact?.email].filter(Boolean);
  const statusNext = restaurantOrderStatusTransitions(order.status);
  const fulfillmentNext = restaurantFulfillmentStatusTransitions(order.fulfillment_status, order.fulfillment_method);
  const when = formatRestaurantDateTime(order.created_at, locale);

  return (
    <div className="grid gap-4 border-t pt-4">
      <div>
        <h3 className="text-lg font-semibold">
          {restaurantDisplayNumber(order.display_number, order.order_number)}
          {" · "}
          {t("restaurantOrders.orderNumber", { number: order.order_number })}
        </h3>
        <p className="text-sm text-muted-foreground">{when}</p>
      </div>
      <RestaurantReceiptPrint orderId={order.id} />
      <dl className="grid gap-2 text-sm md:grid-cols-2">
        <div>
          <dt className="text-muted-foreground">{t("restaurantOps.orderType")}</dt>
          <dd>{statusText(t, restaurantOrderTypeLabelKey(order.order_type), order.order_type ?? "—")}</dd>
        </div>
        {order.order_type === "dine_in" ? (
          <div>
            <dt className="text-muted-foreground">{t("restaurantOrders.table")}</dt>
            <dd>{order.table_name?.trim() || t("restaurantPos.tableMissing")}</dd>
          </div>
        ) : null}
        <div>
          <dt className="text-muted-foreground">{t("restaurantOrders.channel")}</dt>
          <dd>{statusText(t, restaurantSourceChannelLabelKey(order.source_channel), order.source_channel)}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">{t("restaurantOrders.orderStatus")}</dt>
          <dd>{statusText(t, restaurantOrderStatusLabelKey(order.status), order.status)}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">{t("restaurantOrders.fulfillmentStatus")}</dt>
          <dd>{statusText(t, restaurantFulfillmentStatusLabelKey(order.fulfillment_status), order.fulfillment_status)}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">{t("restaurantOrders.paymentStatus")}</dt>
          <dd>{statusText(t, restaurantPaymentStatusLabelKey(order.payment_status), order.payment_status)}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">{t("restaurantOrders.fulfillmentMethod")}</dt>
          <dd>{statusText(t, restaurantFulfillmentMethodLabelKey(order.fulfillment_method), order.fulfillment_method)}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">{t("restaurantOrders.branch")}</dt>
          <dd>{branchName(order.branch_id)}</dd>
        </div>
        {address ? (
          <div>
            <dt className="text-muted-foreground">{t("restaurantOrders.address")}</dt>
            <dd>{address}</dd>
          </div>
        ) : null}
      </dl>
      <div>
        <h4 className="font-medium">{t("restaurantOrders.guest")}</h4>
        <p className="text-sm text-muted-foreground">{guest.length > 0 ? guest.join(" · ") : t("restaurantOrders.noGuest")}</p>
      </div>
      <div className="grid gap-2">
        <h4 className="font-medium">{t("restaurantOrders.items")}</h4>
        {items.length === 0 ? <p className="text-sm text-muted-foreground">{t("restaurantOrders.itemsEmpty")}</p> : null}
        {items.map((item) => <OrderItem key={item.id} item={item} currency={order.currency} />)}
      </div>
      <div className="grid gap-1 text-sm">
        <h4 className="font-medium">{t("restaurantOrders.pricing")}</h4>
        <p>{t("restaurantOrders.subtotal")}: {formatMoney(order.subtotal, order.currency)}</p>
        <p>{t("restaurantOrders.deliveryFee")}: {formatMoney(order.delivery_fee, order.currency)}</p>
        <p>
          {t("restaurantOrders.tax")}: {formatMoney(order.tax_amount, order.currency)}
          {" · "}
          {t("restaurantOrders.taxMode")}: {t(restaurantTaxModeLabelKey(order.tax_mode))}
          {" · "}
          {t("restaurantOrders.taxPercent")}: {String(order.tax_percent ?? 0)}
        </p>
        <p className="font-medium">{t("restaurantOrders.total")}: {formatMoney(order.total, order.currency)}</p>
      </div>
      {canChangeStatus || canManage ? (
        <div className="grid gap-2">
          <h4 className="font-medium">{t("restaurantOrders.actions")}</h4>
          {(!canChangeStatus || statusNext.length === 0) && (!canManage || fulfillmentNext.length === 0) ? (
            <p className="text-sm text-muted-foreground">{t("restaurantOrders.noTransitions")}</p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            {canChangeStatus ? (
              <OrderStatusMenu status={order.status} pending={pending} onStatus={onStatus} />
            ) : null}
            {canManage ? fulfillmentNext.map((status) => (
              <Button key={`fulfillment-${status}`} type="button" variant="outline" disabled={pending} onClick={() => onFulfillment(status)}>
                {t("restaurantOrders.transitionFulfillment", {
                  status: statusText(t, restaurantFulfillmentStatusLabelKey(status), status),
                })}
              </Button>
            )) : null}
            {canManage && order.payment_status === "cod_pending" ? (
              <Button type="button" disabled={pending} onClick={onCollectCod}>{t("restaurantOrders.markCodCollected")}</Button>
            ) : null}
          </div>
        </div>
      ) : null}
      {canRefund && (order.payment_status === "paid" || order.payment_status === "partially_refunded") ? (
        <RefundForm companyId={order.company_id} orderId={order.id} currency={order.currency} onRefunded={onRefunded} />
      ) : null}
    </div>
  );
}

function RefundForm({
  companyId,
  orderId,
  currency,
  onRefunded,
}: {
  companyId: string;
  orderId: string;
  currency: string;
  onRefunded: () => void;
}) {
  const { t } = useTranslation("common");
  const { toast } = useToast();
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const balanceQuery = useQuery({
    queryKey: ["restaurant-refund-balance", companyId, orderId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc("restaurant_payment_refund_balance", { p_order_id: orderId });
      if (error) throw new Error(error.message);
      const balance = parseRestaurantRefundBalance(data);
      if (!balance || balance.orderId !== orderId) throw new Error("order_not_found");
      return balance;
    },
  });
  const remaining = balanceQuery.data?.remaining ?? "";
  useEffect(() => {
    if (remaining) setAmount(remaining);
  }, [orderId, remaining]);
  const amountProblem = remaining ? restaurantRefundAmountProblem(amount, remaining) : "invalid_refund_amount";
  const refund = useMutation({
    mutationFn: async () => {
      const { data, error } = await supabase.rpc("restaurant_payment_refund_balance", { p_order_id: orderId });
      if (error) throw new Error(error.message);
      const balance = parseRestaurantRefundBalance(data);
      if (!balance || balance.orderId !== orderId) throw new Error("order_not_found");
      const problem = restaurantRefundAmountProblem(amount, balance.remaining);
      if (problem) throw new Error(problem);
      const value = restaurantMoneyFromMinorNumber(restaurantMoneyToMinor(amount)!);
      return refundRestaurantOrder(companyId, orderId, value, reason.trim() || null);
    },
    onSuccess: () => {
      toast({ title: t("restaurantOrders.refundSaved") });
      void balanceQuery.refetch();
      onRefunded();
    },
    onError: (error: Error) => toast({ title: t("restaurantOrders.refundFailed"), description: error.message, variant: "destructive" }),
  });
  const displayCurrency = balanceQuery.data?.currency || currency;
  return (
    <div className="grid gap-2 rounded-md border p-3">
      <h4 className="font-medium">{t("restaurantOrders.refund")}</h4>
      <p className="text-sm text-muted-foreground">{t("restaurantOrders.refundHint")}</p>
      {balanceQuery.isPending ? <p className="text-sm text-muted-foreground">{t("restaurantOrders.refundBalanceLoading")}</p> : null}
      {balanceQuery.error ? (
        <p className="text-sm text-destructive">{t("restaurantOrders.refundBalanceFailed")}</p>
      ) : null}
      {balanceQuery.data ? (
        <div className="grid gap-1 text-sm">
          <p>{t("restaurantOrders.refundedAmount")}: {formatMoney(balanceQuery.data.refunded, displayCurrency)}</p>
          <p>{t("restaurantOrders.remainingRefundable")}: {formatMoney(balanceQuery.data.remaining, displayCurrency)}</p>
        </div>
      ) : null}
      <Label htmlFor="restaurant-refund-amount">{t("restaurantOrders.refundAmount")}</Label>
      <Input
        id="restaurant-refund-amount"
        inputMode="decimal"
        value={amount}
        disabled={!balanceQuery.data || Number(balanceQuery.data.remaining) <= 0}
        onChange={(event) => setAmount(event.target.value)}
      />
      {amountProblem === "refund_exceeds_captured" ? (
        <p className="text-sm text-destructive">{t("restaurantOrders.refundExceedsRemaining")}</p>
      ) : null}
      <Label htmlFor="restaurant-refund-reason">{t("restaurantOrders.refundReason")}</Label>
      <Input id="restaurant-refund-reason" value={reason} onChange={(event) => setReason(event.target.value)} />
      <Button
        type="button"
        disabled={refund.isPending || !balanceQuery.data || amountProblem != null || Number(balanceQuery.data.remaining) <= 0}
        onClick={() => refund.mutate()}
      >
        {t("restaurantOrders.refundSubmit", { amount: formatMoney(amount, displayCurrency) })}
      </Button>
    </div>
  );
}

function OrderStatusMenu({
  status,
  pending,
  onStatus,
}: {
  status: string;
  pending: boolean;
  onStatus: (status: string) => void;
}) {
  const { t } = useTranslation("common");
  const statusNext = restaurantOrderStatusTransitions(status);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" size="icon" variant="outline" aria-label={t("restaurantOrders.statusMenu")} disabled={pending}>
          <MoreHorizontal className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuLabel>{t("restaurantOrders.statusMenu")}</DropdownMenuLabel>
        {statusNext.length === 0 ? (
          <DropdownMenuItem disabled>{t("restaurantOrders.noTransitions")}</DropdownMenuItem>
        ) : statusNext.map((next) => (
          <DropdownMenuItem key={next} disabled={pending} onSelect={() => onStatus(next)}>
            {t("restaurantOrders.transitionStatus", {
              status: statusText(t, restaurantOrderStatusLabelKey(next), next),
            })}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function OrderItem({ item, currency }: { item: RestaurantOrderItemRow; currency: string }) {
  const { t } = useTranslation("common");
  const variant = item.variant_snapshot?.name;
  const modifiers = (item.modifiers_snapshot ?? []).map((modifier) => modifier.name).filter(Boolean);
  return (
    <div className="grid gap-1 rounded-xl border px-3 py-3 text-sm">
      <p className="font-medium">{item.quantity} × {item.product_name}</p>
      <p className="text-muted-foreground">
        {formatMoney(item.unit_price, item.currency || currency)}
        {" · "}
        {formatMoney(item.line_subtotal, item.currency || currency)}
      </p>
      {variant ? <p>{t("restaurantOrders.size")}: {variant}</p> : null}
      {modifiers.length > 0 ? <p>{t("restaurantOrders.extras")}: {modifiers.join("، ")}</p> : null}
      {item.special_instructions ? (
        <p>{t("restaurantOrders.specialInstructions")}: {item.special_instructions}</p>
      ) : null}
    </div>
  );
}
