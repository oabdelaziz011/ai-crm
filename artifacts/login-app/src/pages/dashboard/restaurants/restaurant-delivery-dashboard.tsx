import { useMemo, useState } from "react";
import { useMutation, useQueries, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { restaurantRpcRows } from "@/lib/restaurants/restaurant-menu";
import { restaurantOrderStatusLabelKey, type RestaurantBranchOption } from "@/lib/restaurants/restaurant-ordering";
import { restaurantDisplayNumber, type RestaurantDriverRow } from "@/lib/restaurants/restaurant-phase7";
import { callRestaurantRpc } from "./restaurant-ops-shared";
import { RestaurantStatusBadge, RestaurantSurface } from "./restaurant-ui";

type TripRow = {
  order_id: string;
  order_number: string;
  display_number: number | null;
  display_date: string | null;
  branch_name: string;
  zone_name: string | null;
  driver_id: string | null;
  driver_name: string | null;
  order_status: string;
  kitchen_status?: string | null;
  delivery_status: string;
  trip_id: string | null;
  trip_status: string | null;
  trip_opened_at?: string | null;
  waiting_minutes: number;
  address?: string | {
    line1?: string | null;
    latitude?: number | string | null;
    longitude?: number | string | null;
    lat?: number | string | null;
    lng?: number | string | null;
  } | null;
  created_at?: string | null;
};

function addressLine(address: TripRow["address"]): string {
  if (typeof address === "string") return address;
  const line = address?.line1?.trim() || "";
  const lat = address?.lat ?? address?.latitude;
  const lng = address?.lng ?? address?.longitude;
  if (lat == null || lng == null || lat === "" || lng === "") return line;
  return [line, `(${lat}, ${lng})`].filter(Boolean).join(" ");
}

function tripLabel(
  status: string | null | undefined,
  deliveryStatus: string | null | undefined,
  t: (key: string, options?: { defaultValue?: string }) => string,
): string {
  if (deliveryStatus === "delivered" || status === "completed") return t("restaurantDrivers.deliveryStatuses.delivered");
  if (status === "dispatched" || deliveryStatus === "out_for_delivery") return t("restaurantDeliveryDashboard.dispatched");
  if (deliveryStatus === "assigned" || deliveryStatus === "picked_up") {
    return t(`restaurantDrivers.deliveryStatuses.${deliveryStatus}`, { defaultValue: deliveryStatus });
  }
  if (status === "collecting") return t("restaurantDeliveryDashboard.collecting");
  if (status === "awaiting_manual") return t("restaurantDrivers.tripStatuses.awaiting_manual");
  if (status === "blocked") return t("restaurantDeliveryDashboard.blocked");
  if (!status) return t("restaurantDeliveryDashboard.unassigned");
  return t(`restaurantDrivers.tripStatuses.${status}`, { defaultValue: status });
}

function isOpenDelivery(row: TripRow): boolean {
  return row.delivery_status !== "delivered" && row.order_status !== "completed" && row.order_status !== "cancelled";
}

export function RestaurantDeliveryDashboard({
  companyId,
  branches,
  canAssign,
}: {
  companyId: string;
  branches: RestaurantBranchOption[];
  canAssign: boolean;
}) {
  const { t, i18n } = useTranslation("common");
  const queryClient = useQueryClient();
  const [branchId, setBranchId] = useState("");
  const [status, setStatus] = useState("");
  const [openTrip, setOpenTrip] = useState<string | null>(null);
  const [driverChoice, setDriverChoice] = useState<Record<string, string>>({});
  const [reason, setReason] = useState<Record<string, string>>({});
  const visibleBranches = branches.filter((branch) => !branchId || branch.id === branchId);

  const driverQueries = useQueries({
    queries: visibleBranches.map((branch) => ({
      queryKey: ["restaurant-delivery-dashboard", companyId, "drivers", branch.id],
      refetchInterval: 15_000,
      queryFn: async () => restaurantRpcRows<RestaurantDriverRow>(
        await callRestaurantRpc("restaurant_driver_list", { p_branch_id: branch.id }),
      ),
    })),
  });
  const tripQueries = useQueries({
    queries: visibleBranches.map((branch) => ({
      queryKey: ["restaurant-delivery-dashboard", companyId, "trips", branch.id],
      refetchInterval: 15_000,
      queryFn: async () => restaurantRpcRows<TripRow>(
        await callRestaurantRpc("restaurant_delivery_trip_list", { p_branch_id: branch.id }),
      ),
    })),
  });

  const drivers = driverQueries.flatMap((query, index) =>
    (query.data ?? []).filter((driver) => driver.is_active).map((driver) => ({ ...driver, branchName: visibleBranches[index]?.name ?? "", branchId: visibleBranches[index]?.id ?? "" })),
  );
  const allTrips = tripQueries.flatMap((query) => query.data ?? []);
  const openTrips = allTrips.filter(isOpenDelivery);
  const trips = allTrips.filter((trip) => {
    if (status === "delivered") return trip.delivery_status === "delivered" || trip.order_status === "completed";
    if (!isOpenDelivery(trip)) return false;
    if (!status) return true;
    return trip.trip_status === status || trip.delivery_status === status || trip.order_status === status;
  });
  const waiting = openTrips.filter((trip) => !trip.driver_id || trip.trip_status === "awaiting_manual").length;
  const activeTrips = new Set(
    openTrips
      .filter((trip) => trip.delivery_status === "out_for_delivery" || trip.trip_status === "dispatched" || trip.trip_status === "collecting")
      .map((trip) => trip.trip_id ?? trip.order_id),
  ).size;
  const availableDrivers = drivers.filter((driver) => driver.is_active && driver.is_available && driver.active_orders === 0).length;
  const loading = driverQueries.some((query) => query.isLoading) || tripQueries.some((query) => query.isLoading);
  const error = [...driverQueries, ...tripQueries].find((query) => query.error)?.error;

  const grouped = useMemo(() => {
    const map = new Map<string, TripRow[]>();
    for (const trip of trips) {
      const key = trip.trip_id ?? `order-${trip.order_id}`;
      map.set(key, [...(map.get(key) ?? []), trip]);
    }
    return [...map.entries()];
  }, [trips]);

  const action = useMutation({
    mutationFn: async (input: { name: "restaurant_delivery_assign" | "restaurant_delivery_reassign"; orderId: string; driverId: string | null; reason?: string }) => {
      if (input.name === "restaurant_delivery_reassign") {
        return callRestaurantRpc(input.name, { p_order_id: input.orderId, p_driver_id: input.driverId, p_reason: input.reason ?? "" });
      }
      return callRestaurantRpc(input.name, { p_order_id: input.orderId, p_driver_id: input.driverId });
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["restaurant-delivery-dashboard", companyId] });
    },
  });

  const formatTime = (value: string | null | undefined) => {
    if (!value) return "—";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "—";
    return new Intl.DateTimeFormat(i18n.language, { dateStyle: "short", timeStyle: "short" }).format(date);
  };

  return (
    <div className="grid gap-4 rounded-3xl border border-border/60 bg-card p-5 shadow-sm">
      <div>
        <h3 className="text-lg font-semibold tracking-tight">{t("restaurantDeliveryDashboard.title")}</h3>
        <p className="mt-1 text-sm text-muted-foreground">{t("restaurantDeliveryDashboard.hint")}</p>
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4"><p className="text-sm text-amber-800">{t("restaurantDeliveryDashboard.waiting")}</p><p className="mt-1 text-2xl font-semibold text-amber-950">{waiting}</p></div>
        <div className="rounded-2xl border border-sky-200 bg-sky-50 p-4"><p className="text-sm text-sky-800">{t("restaurantDeliveryDashboard.activeTrips")}</p><p className="mt-1 text-2xl font-semibold text-sky-950">{activeTrips}</p></div>
        <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-4"><p className="text-sm text-emerald-800">{t("restaurantDeliveryDashboard.availableDrivers")}</p><p className="mt-1 text-2xl font-semibold text-emerald-950">{availableDrivers}</p></div>
      </div>
      <div className="grid gap-3 md:grid-cols-2">
        <select className="h-10 rounded-md border bg-background px-3" value={branchId} onChange={(event) => setBranchId(event.target.value)}>
          <option value="">{t("restaurantDeliveryDashboard.allBranches")}</option>
          {branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}
        </select>
        <select className="h-10 rounded-md border bg-background px-3" value={status} onChange={(event) => setStatus(event.target.value)}>
          <option value="">{t("restaurantDeliveryDashboard.allStatuses")}</option>
          <option value="awaiting_manual">{t("restaurantDrivers.tripStatuses.awaiting_manual")}</option>
          <option value="collecting">{t("restaurantDeliveryDashboard.collecting")}</option>
          <option value="blocked">{t("restaurantDeliveryDashboard.blocked")}</option>
          <option value="failed">{t("restaurantDrivers.deliveryStatuses.failed")}</option>
          <option value="returned">{t("restaurantDrivers.deliveryStatuses.returned")}</option>
          <option value="out_for_delivery">{t("restaurantDrivers.deliveryStatuses.out_for_delivery")}</option>
          <option value="delivered">{t("restaurantDrivers.deliveryStatuses.delivered")}</option>
        </select>
      </div>
      {error ? <p className="text-sm text-destructive">{error instanceof Error ? error.message : String(error)}</p> : null}
      {action.error ? <p className="text-sm text-destructive">{action.error instanceof Error ? action.error.message : String(action.error)}</p> : null}
      {loading ? <p className="text-sm text-muted-foreground">{t("restaurantDeliveryDashboard.loading")}</p> : null}
      <div className="grid gap-3 lg:grid-cols-2">
        {drivers.map((driver) => {
          const current = openTrips.filter((trip) => trip.driver_id === driver.id);
          const trip = current[0];
          return (
            <RestaurantSurface key={`${driver.branchName}-${driver.id}`} className="grid gap-1 p-4">
              <div className="flex items-center justify-between gap-3">
                <p className="font-medium">{driver.name}</p>
                <RestaurantStatusBadge
                  status={driver.is_available ? "available" : "unpaid"}
                  label={!driver.is_available ? t("restaurantDrivers.unavailable") : driver.active_orders > 0 ? t("restaurantDeliveryDashboard.onTrip") : t("restaurantDrivers.available")}
                />
              </div>
              <p className="text-sm text-muted-foreground">{driver.branchName}</p>
              <p className="text-sm">{t("restaurantDrivers.load", { count: driver.active_orders, max: driver.max_active_orders })}</p>
              <p className="text-sm">{t("restaurantDrivers.tripLimit", { max: driver.max_orders_per_trip })}</p>
              {trip ? (
                <p className="text-sm text-muted-foreground">
                  {tripLabel(trip.trip_status, trip.delivery_status, t)}
                  {trip.trip_opened_at ? ` · ${t("restaurantDeliveryDashboard.collectingSince")}: ${formatTime(trip.trip_opened_at)}` : ""}
                </p>
              ) : null}
              {current.map((order) => (
                <p key={order.order_id} className="text-sm">{restaurantDisplayNumber(order.display_number, order.order_number, order.display_date)}</p>
              ))}
            </RestaurantSurface>
          );
        })}
      </div>
      <div className="grid gap-3">
        {grouped.map(([tripId, orders]) => {
          const first = orders[0];
          const open = openTrip === tripId;
          return (
            <RestaurantSurface key={tripId} className="grid gap-2 p-4">
              <button type="button" className="flex flex-wrap items-center justify-between gap-2 text-start" onClick={() => setOpenTrip(open ? null : tripId)}>
                <p className="font-medium">{first?.driver_name || t("restaurantDeliveryDashboard.unassigned")}</p>
                <RestaurantStatusBadge
                  status={first?.trip_status === "awaiting_manual" ? "failed" : "pending"}
                  label={tripLabel(first?.trip_status, first?.delivery_status, t)}
                />
              </button>
              <p className="text-sm text-muted-foreground">
                {first?.branch_name} · {t("restaurantDrivers.columns.waiting")}: {first?.waiting_minutes ?? 0}
                {first?.trip_opened_at ? ` · ${t("restaurantDeliveryDashboard.collectingSince")}: ${formatTime(first.trip_opened_at)}` : ""}
              </p>
              {open ? orders.map((order) => (
                <div key={order.order_id} className="grid gap-2 rounded-xl border px-3 py-2 text-sm">
                  <Link href={`~/dashboard/restaurant-orders?order=${order.order_id}`} className="font-medium text-primary">
                    {restaurantDisplayNumber(order.display_number, order.order_number, order.display_date)}
                  </Link>
                  <p>{addressLine(order.address) || order.zone_name || t("restaurantDrivers.noZone")}</p>
                  <p className="text-muted-foreground">
                    {formatTime(order.created_at)}
                    {" · "}
                    {t(`restaurantDrivers.deliveryStatuses.${order.delivery_status}`, { defaultValue: order.delivery_status })}
                    {" · "}
                    {t(restaurantOrderStatusLabelKey(order.order_status) ?? "", { defaultValue: order.order_status })}
                  </p>
                  {canAssign ? (
                    <div className="grid gap-2 md:grid-cols-[minmax(0,1fr)_auto]">
                      <select
                        className="h-10 rounded-md border bg-background px-3"
                        value={driverChoice[order.order_id] ?? ""}
                        onChange={(event) => setDriverChoice((current) => ({ ...current, [order.order_id]: event.target.value }))}
                      >
                        <option value="">{t("restaurantDrivers.chooseDriver")}</option>
                        {drivers.filter((driver) => driver.is_active && driver.id !== order.driver_id).map((driver) => (
                          <option key={driver.id} value={driver.id}>{driver.name}</option>
                        ))}
                      </select>
                      {order.driver_id ? (
                        <div className="grid gap-2">
                          <Input
                            value={reason[order.order_id] ?? ""}
                            placeholder={t("restaurantDrivers.reason")}
                            onChange={(event) => setReason((current) => ({ ...current, [order.order_id]: event.target.value }))}
                          />
                          <Button
                            type="button"
                            variant="outline"
                            disabled={action.isPending || !(reason[order.order_id] ?? "").trim() || !driverChoice[order.order_id]}
                            onClick={() => action.mutate({
                              name: "restaurant_delivery_reassign",
                              orderId: order.order_id,
                              driverId: driverChoice[order.order_id] || null,
                              reason: reason[order.order_id],
                            })}
                          >
                            {t("restaurantDrivers.reassign")}
                          </Button>
                        </div>
                      ) : (
                        <Button
                          type="button"
                          disabled={action.isPending || !driverChoice[order.order_id] || order.order_status !== "ready" || !["ready", "served", "out_for_delivery", "completed"].includes(order.kitchen_status ?? "")}
                          onClick={() => action.mutate({
                            name: "restaurant_delivery_assign",
                            orderId: order.order_id,
                            driverId: driverChoice[order.order_id] || null,
                          })}
                        >
                          {t("restaurantDrivers.assign")}
                        </Button>
                      )}
                    </div>
                  ) : null}
                </div>
              )) : (
                <p className="text-sm text-muted-foreground">{t("restaurantDeliveryDashboard.openTrip", { count: orders.length })}</p>
              )}
            </RestaurantSurface>
          );
        })}
      </div>
    </div>
  );
}
