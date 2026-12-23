import { useState } from "react";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { EnterpriseEmptyState } from "@/components/enterprise";
import { Bike } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { restaurantRpcRows } from "@/lib/restaurants/restaurant-menu";
import {
  restaurantAddressText,
  type RestaurantBranchOption,
  type RestaurantDeliveryZoneRow,
  type RestaurantOrderRow,
} from "@/lib/restaurants/restaurant-ordering";
import {
  RESTAURANT_ASSIGNMENT_STRATEGIES,
  RESTAURANT_DELIVERY_ASSIGN,
  RESTAURANT_DRIVERS_MANAGE,
  RESTAURANT_DRIVERS_VIEW,
  restaurantDeliveryIsActive,
  restaurantDeliveryNextStatuses,
  restaurantDisplayNumber,
  type RestaurantAssignmentStrategy,
  type RestaurantDriverRow,
} from "@/lib/restaurants/restaurant-phase7";
import {
  emptyRestaurantDay,
  readRestaurantHours,
  restaurantHoursAreValid,
  RESTAURANT_SETTINGS_MANAGE,
  RESTAURANT_WEEKDAYS,
  type RestaurantHours,
} from "@/lib/restaurants/restaurant-settings";
import { supabase } from "@/lib/supabase";
import {
  callRestaurantRpc,
  RESTAURANT_SELECT_CLASS,
  RestaurantBranchSelect,
  RestaurantPageHeader,
  RestaurantQueryError,
  useRestaurantBranches,
  useRestaurantOpsErrors,
  useRestaurantPageAccess,
  useRestaurantPageGate,
} from "./restaurant-ops-shared";
import { RestaurantPageFrame, RestaurantStatusBadge, RestaurantSurface } from "./restaurant-ui";

const DRIVERS_KEY = "restaurant-drivers";

export function RestaurantDriversPage() {
  const { t } = useTranslation("common");
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { showError } = useRestaurantOpsErrors();
  const access = useRestaurantPageAccess([
    RESTAURANT_DRIVERS_VIEW,
    RESTAURANT_DRIVERS_MANAGE,
    RESTAURANT_DELIVERY_ASSIGN,
  ]);
  const { companyId } = access;
  const canManage = access.can(RESTAURANT_DRIVERS_MANAGE);
  const canAssign = access.can(RESTAURANT_DELIVERY_ASSIGN);
  const canSetStrategy = access.can(RESTAURANT_SETTINGS_MANAGE);
  const ready = Boolean(companyId) && access.isReady && access.canView;
  const branchState = useRestaurantBranches(companyId, ready);
  const { branchId } = branchState;
  const [editing, setEditing] = useState<RestaurantDriverRow | "new" | null>(null);
  const enabled = ready && Boolean(branchId);
  const refresh = () => queryClient.invalidateQueries({ queryKey: [DRIVERS_KEY, companyId] });

  const driversQuery = useQuery({
    queryKey: [DRIVERS_KEY, companyId, "list", branchId],
    enabled,
    queryFn: async () => {
      const data = await callRestaurantRpc("restaurant_driver_list", { p_branch_id: branchId });
      return (Array.isArray(data) ? data : []) as RestaurantDriverRow[];
    },
  });

  const strategyQuery = useQuery({
    queryKey: [DRIVERS_KEY, companyId, "strategy", branchId],
    enabled,
    queryFn: async () => {
      const strategy = await callRestaurantRpc("restaurant_delivery_strategy_get", { p_branch_id: branchId });
      return typeof strategy === "string" ? strategy as RestaurantAssignmentStrategy : null;
    },
  });
  const strategy = strategyQuery.data ?? "manual";

  const saveStrategy = useMutation({
    mutationFn: (next: string) =>
      callRestaurantRpc("restaurant_delivery_strategy_save", { p_branch_id: branchId, p_strategy: next }),
    onSuccess: () => toast({ title: t("restaurantDrivers.strategySaved") }),
    onError: (error: Error) => showError(t("restaurantDrivers.saveFailed"), error),
    onSettled: refresh,
  });

  const gate = useRestaurantPageGate(access);
  if (gate) return <RestaurantPageFrame>{gate}</RestaurantPageFrame>;

  const drivers = driversQuery.data ?? [];

  return (
    <RestaurantPageFrame>
      <RestaurantPageHeader
        title={t("restaurantDrivers.title")}
        subtitle={t("restaurantDrivers.subtitle")}
        actions={canManage && branchId ? (
          <Button type="button" onClick={() => setEditing("new")}>{t("restaurantDrivers.newDriver")}</Button>
        ) : null}
      />
      <RestaurantBranchSelect
        id="restaurant-drivers-branch"
        state={{
          ...branchState,
          setBranchId: (next) => {
            setEditing(null);
            branchState.setBranchId(next);
          },
        }}
      />

      {branchId ? (
        <RestaurantSurface className="grid max-w-xl gap-2 p-4">
          <Label htmlFor="restaurant-strategy">{t("restaurantDrivers.strategy")}</Label>
          <select
            id="restaurant-strategy"
            className={RESTAURANT_SELECT_CLASS}
            value={strategy}
            disabled={!canSetStrategy || saveStrategy.isPending}
            onChange={(event) => saveStrategy.mutate(event.target.value)}
          >
            {RESTAURANT_ASSIGNMENT_STRATEGIES.map((code) => (
              <option key={code} value={code}>{t(`restaurantDrivers.strategies.${code}`)}</option>
            ))}
          </select>
          <p className="text-sm text-muted-foreground">{t(`restaurantDrivers.strategyHints.${strategy}`)}</p>
        </RestaurantSurface>
      ) : null}

      <div className="grid items-start gap-4 xl:grid-cols-2">
      <RestaurantSurface>
        <div className="flex items-center justify-between gap-3 border-b border-border/40 px-4 py-3">
          <h2 className="text-base font-semibold">{t("restaurantDrivers.drivers")}</h2>
        </div>
        {driversQuery.error || (driversQuery.isSuccess && drivers.length === 0) ? (
          <div className="p-4">
            <RestaurantQueryError error={driversQuery.error} />
            {driversQuery.isSuccess && drivers.length === 0 ? (
              <EnterpriseEmptyState compact icon={<Bike className="size-6" aria-hidden />} title={t("restaurantDrivers.empty")} description={t("restaurantDrivers.subtitle")} />
            ) : null}
          </div>
        ) : null}
        {drivers.length > 0 ? (
          <div>
            <div className="hidden border-b border-border/40 bg-muted/20 px-4 py-2.5 text-[11px] font-semibold uppercase tracking-[0.06em] text-muted-foreground md:grid md:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,0.8fr)_minmax(0,0.8fr)_auto] md:gap-3">
              <span>{t("restaurantDrivers.name")}</span>
              <span>{t("restaurantDrivers.phone")}</span>
              <span>{t("restaurantDrivers.available")}</span>
              <span>{t("restaurantDrivers.maxOrders")}</span>
              <span className="sr-only">{t("restaurantDrivers.edit")}</span>
            </div>
            <div className="divide-y divide-border/40">
              {drivers.map((driver) => (
                <div key={driver.id} className="grid gap-2 px-4 py-3 text-sm md:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,0.8fr)_minmax(0,0.8fr)_auto] md:items-center md:gap-3">
                  <p className="font-medium">{driver.name}</p>
                  <p className="text-muted-foreground" dir="ltr">{driver.phone}</p>
                  <RestaurantStatusBadge
                    status={driver.is_available ? "available" : "unpaid"}
                    label={driver.is_available ? t("restaurantDrivers.available") : t("restaurantDrivers.unavailable")}
                  />
                  <p className="text-muted-foreground">
                    {t("restaurantDrivers.load", { count: driver.active_orders, max: driver.max_active_orders })}
                    {driver.is_active ? "" : ` · ${t("restaurantDrivers.inactive")}`}
                  </p>
                  {canManage ? (
                    <Button type="button" size="sm" variant="outline" onClick={() => setEditing(driver)}>
                      {t("restaurantDrivers.edit")}
                    </Button>
                  ) : null}
                </div>
              ))}
            </div>
          </div>
        ) : null}
      </RestaurantSurface>

      <Dialog open={Boolean(canManage && editing)} onOpenChange={(open) => { if (!open) setEditing(null); }}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{editing && editing !== "new" ? t("restaurantDrivers.edit") : t("restaurantDrivers.newDriver")}</DialogTitle>
          </DialogHeader>
          {canManage && editing ? (
            <DriverForm
              key={editing === "new" ? "new" : editing.id}
              companyId={companyId!}
              branchId={branchId}
              branches={branchState.branches}
              driver={editing === "new" ? null : editing}
              onClose={() => setEditing(null)}
              onSaved={async () => {
                setEditing(null);
                await refresh();
              }}
            />
          ) : null}
        </DialogContent>
      </Dialog>

      {branchId ? (
        <Deliveries
          companyId={companyId!}
          branchId={branchId}
          drivers={drivers}
          strategy={strategy}
          canAssign={canAssign}
        />
      ) : null}
      </div>
    </RestaurantPageFrame>
  );
}

function DriverForm({
  companyId,
  branchId,
  branches,
  driver,
  onClose,
  onSaved,
}: {
  companyId: string;
  branchId: string;
  branches: RestaurantBranchOption[];
  driver: RestaurantDriverRow | null;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const { t } = useTranslation("common");
  const { toast } = useToast();
  const { showError } = useRestaurantOpsErrors();
  const [name, setName] = useState(driver?.name ?? "");
  const [phone, setPhone] = useState(driver?.phone ?? "");
  const [active, setActive] = useState(driver?.is_active ?? true);
  const [available, setAvailable] = useState(driver?.is_available ?? true);
  const [maxOrders, setMaxOrders] = useState(String(driver?.max_active_orders ?? 3));
  const [quota, setQuota] = useState(driver?.quota == null ? "" : String(driver.quota));
  const [branchIds, setBranchIds] = useState<string[]>(driver?.branch_ids ?? [branchId]);
  const [zoneIds, setZoneIds] = useState<string[]>(driver?.zone_ids ?? []);
  const [hours, setHours] = useState<RestaurantHours>(() => readRestaurantHours(driver?.working_hours));

  const zoneQueries = useQueries({
    queries: branchIds.map((id) => ({
      queryKey: [DRIVERS_KEY, companyId, "zones", id],
      queryFn: async () =>
        restaurantRpcRows<RestaurantDeliveryZoneRow>(
          await callRestaurantRpc("restaurant_delivery_zone_list", { p_branch_id: id }),
        ),
    })),
  });
  const zonesLoaded = zoneQueries.every((query) => query.isSuccess);
  const zones = zoneQueries.flatMap((query) => query.data ?? []);

  const save = useMutation({
    mutationFn: () => {
      if (!restaurantHoursAreValid(hours)) throw new Error("invalid_hours");
      return callRestaurantRpc("restaurant_driver_save", {
        p_id: driver?.id ?? null,
        p_name: name.trim(),
        p_phone: phone.trim(),
        p_branch_ids: branchIds,
        // Null keeps stored zones when they could not all be read.
        p_zone_ids: zonesLoaded ? zoneIds.filter((id) => zones.some((zone) => zone.id === id)) : null,
        p_is_active: active,
        p_is_available: available,
        p_working_hours: hours,
        p_max_active_orders: Number(maxOrders),
        p_quota: quota.trim() ? Number(quota) : null,
      });
    },
    onSuccess: async () => {
      toast({ title: t("restaurantDrivers.saved") });
      await onSaved();
    },
    onError: (error: Error) => showError(t("restaurantDrivers.saveFailed"), error),
  });

  const toggle = (list: string[], id: string, checked: boolean) =>
    checked ? [...list, id] : list.filter((value) => value !== id);

  return (
    <div className="grid gap-4">
      <section className="grid gap-3">
        <h3 className="text-sm font-semibold">{t("restaurantDrivers.details")}</h3>
      <div className="grid gap-2 md:grid-cols-2">
        <div className="grid gap-2">
          <Label htmlFor="restaurant-driver-name">{t("restaurantDrivers.name")}</Label>
          <Input id="restaurant-driver-name" value={name} onChange={(event) => setName(event.target.value)} />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="restaurant-driver-phone">{t("restaurantDrivers.phone")}</Label>
          <Input id="restaurant-driver-phone" dir="ltr" value={phone} onChange={(event) => setPhone(event.target.value)} />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="restaurant-driver-max">{t("restaurantDrivers.maxOrders")}</Label>
          <Input id="restaurant-driver-max" inputMode="numeric" value={maxOrders} onChange={(event) => setMaxOrders(event.target.value)} />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="restaurant-driver-quota">{t("restaurantDrivers.quota")}</Label>
          <Input id="restaurant-driver-quota" inputMode="numeric" value={quota} onChange={(event) => setQuota(event.target.value)} />
        </div>
      </div>
      <div className="flex items-center justify-between gap-4">
        <Label htmlFor="restaurant-driver-active">{t("restaurantDrivers.activeLabel")}</Label>
        <Switch id="restaurant-driver-active" checked={active} onCheckedChange={setActive} />
      </div>
      <div className="flex items-center justify-between gap-4">
        <Label htmlFor="restaurant-driver-available">{t("restaurantDrivers.available")}</Label>
        <Switch id="restaurant-driver-available" checked={available} onCheckedChange={setAvailable} />
      </div>
      </section>
      <section className="grid gap-3">
        <h3 className="text-sm font-semibold">{t("restaurantDrivers.coverage")}</h3>
      <fieldset className="grid gap-1">
        <legend className="text-sm font-medium">{t("restaurantDrivers.branches")}</legend>
        {branches.map((branch) => (
          <label key={branch.id} className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={branchIds.includes(branch.id)}
              onChange={(event) => setBranchIds((current) => toggle(current, branch.id, event.target.checked))}
            />
            {branch.name}
          </label>
        ))}
      </fieldset>
      <fieldset className="grid gap-1">
        <legend className="text-sm font-medium">{t("restaurantDrivers.zones")}</legend>
        <p className="text-xs text-muted-foreground">{t("restaurantDrivers.zonesHint")}</p>
        {zoneQueries.map((query, index) => (
          <RestaurantQueryError key={branchIds[index]} error={query.error} />
        ))}
        {zones.map((zone) => (
          <label key={zone.id} className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={zoneIds.includes(zone.id)}
              onChange={(event) => setZoneIds((current) => toggle(current, zone.id, event.target.checked))}
            />
            {zone.name} · {branches.find((branch) => branch.id === zone.branch_id)?.name ?? ""}
          </label>
        ))}
      </fieldset>
      </section>
      <section className="grid gap-2">
        <h3 className="text-sm font-semibold">{t("restaurantDrivers.hours")}</h3>
        <p className="text-sm font-medium">{t("restaurantDrivers.workingHours")}</p>
        {RESTAURANT_WEEKDAYS.map((day) => {
          const value = hours[day] ?? emptyRestaurantDay();
          return (
            <div key={day} className="grid gap-2 md:grid-cols-[8rem_1fr_1fr_auto] md:items-center">
              <span>{t(`restaurantSettings.days.${day}`)}</span>
              <Input
                value={value.open}
                disabled={value.closed}
                placeholder="09:00"
                onChange={(event) => setHours((current) => ({ ...current, [day]: { ...value, open: event.target.value } }))}
              />
              <Input
                value={value.close}
                disabled={value.closed}
                placeholder="22:00"
                onChange={(event) => setHours((current) => ({ ...current, [day]: { ...value, close: event.target.value } }))}
              />
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={value.closed}
                  onChange={(event) => setHours((current) => ({ ...current, [day]: { ...value, closed: event.target.checked } }))}
                />
                {t("restaurantSettings.closed")}
              </label>
            </div>
          );
        })}
      </section>
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          disabled={save.isPending || !name.trim() || !phone.trim() || branchIds.length === 0}
          onClick={() => save.mutate()}
        >
          {t("restaurantDrivers.save")}
        </Button>
        <Button type="button" variant="outline" onClick={onClose}>{t("restaurantDrivers.cancel")}</Button>
      </div>
    </div>
  );
}

function Deliveries({
  companyId,
  branchId,
  drivers,
  strategy,
  canAssign,
}: {
  companyId: string;
  branchId: string;
  drivers: RestaurantDriverRow[];
  strategy: RestaurantAssignmentStrategy;
  canAssign: boolean;
}) {
  const { t } = useTranslation("common");

  const ordersQuery = useQuery({
    queryKey: [DRIVERS_KEY, companyId, "orders", branchId],
    refetchInterval: 15_000,
    queryFn: async () =>
      restaurantRpcRows<RestaurantOrderRow>(
        await callRestaurantRpc("restaurant_delivery_queue", { p_branch_id: branchId, p_limit: 100 }),
      ),
  });

  const assignmentsQuery = useQuery({
    queryKey: [DRIVERS_KEY, companyId, "assignments", branchId],
    refetchInterval: 15_000,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("restaurant_delivery_assignments")
        .select("order_id, driver_id, status")
        .eq("company_id", companyId)
        .eq("branch_id", branchId)
        .in("status", ["assigned", "picked_up", "out_for_delivery"]);
      if (error) throw new Error(error.message);
      return (data ?? []) as Array<{ order_id: string; driver_id: string; status: string }>;
    },
  });

  const orders = (ordersQuery.data ?? []).filter(
    (order) =>
      order.branch_id === branchId
      && order.order_type === "delivery"
      && order.status !== "cancelled"
      && order.delivery_status !== "delivered",
  );

  return (
    <RestaurantSurface className="grid gap-3 p-4">
      <h2 className="text-lg font-semibold">{t("restaurantDrivers.deliveries")}</h2>
      <p className="text-sm text-muted-foreground">{t("restaurantDrivers.deliveriesHint")}</p>
      <RestaurantQueryError error={ordersQuery.error} />
      <RestaurantQueryError error={assignmentsQuery.error} />
      {ordersQuery.isSuccess && orders.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("restaurantDrivers.noDeliveries")}</p>
      ) : null}
      {orders.map((order) => (
        <DeliveryCard
          key={order.id}
          companyId={companyId}
          order={order}
          drivers={drivers}
          driverId={assignmentsQuery.data?.find((row) => row.order_id === order.id)?.driver_id ?? null}
          strategy={strategy}
          canAssign={canAssign}
        />
      ))}
    </RestaurantSurface>
  );
}

function DeliveryCard({
  companyId,
  order,
  drivers,
  driverId,
  strategy,
  canAssign,
}: {
  companyId: string;
  order: RestaurantOrderRow;
  drivers: RestaurantDriverRow[];
  driverId: string | null;
  strategy: RestaurantAssignmentStrategy;
  canAssign: boolean;
}) {
  const { t } = useTranslation("common");
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { showError } = useRestaurantOpsErrors();
  const [choice, setChoice] = useState("");
  const [reason, setReason] = useState("");
  const [noDriver, setNoDriver] = useState(false);
  const active = restaurantDeliveryIsActive(order.delivery_status);
  const current = drivers.find((driver) => driver.id === driverId);
  const automatic = strategy !== "manual";

  const action = useMutation({
    mutationFn: (call: { name: string; args: Record<string, unknown> }) => callRestaurantRpc(call.name, call.args),
    onSuccess: (data) => {
      const result = data as { assigned?: boolean; reason?: string } | null;
      if (result?.assigned === false) {
        setNoDriver(true);
        return;
      }
      setNoDriver(false);
      setChoice("");
      setReason("");
      toast({ title: t("restaurantDrivers.updated") });
    },
    onError: (error: Error) => showError(t("restaurantDrivers.assignFailed"), error),
    onSettled: () => queryClient.invalidateQueries({ queryKey: [DRIVERS_KEY, companyId] }),
  });

  return (
    <article className="grid gap-3 rounded-xl border border-border/60 bg-background p-4">
      <div>
        <p className="font-medium">
          {restaurantDisplayNumber(order.display_number, order.order_number)} · {order.order_number}
        </p>
        <p className="text-sm text-muted-foreground">
          {restaurantAddressText(order.delivery_address_snapshot) ?? ""}
        </p>
        <p className="text-sm text-muted-foreground">
          {t(`restaurantDrivers.deliveryStatuses.${order.delivery_status ?? "unassigned"}`)}
          {active && current ? ` · ${current.name}` : ""}
        </p>
      </div>
      {noDriver ? <Alert><AlertDescription>{t("restaurantDrivers.noEligibleDriver")}</AlertDescription></Alert> : null}
      {canAssign ? (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label={t("restaurantDrivers.driver")}
              className={RESTAURANT_SELECT_CLASS}
              value={choice}
              onChange={(event) => setChoice(event.target.value)}
            >
              <option value="">
                {automatic ? t("restaurantDrivers.automatic") : t("restaurantDrivers.chooseDriver")}
              </option>
              {drivers.filter((driver) => driver.is_active && driver.id !== driverId).map((driver) => (
                <option key={driver.id} value={driver.id}>{driver.name}</option>
              ))}
            </select>
            {active ? (
              <>
                <Input
                  className="max-w-xs"
                  aria-label={t("restaurantDrivers.reason")}
                  placeholder={t("restaurantDrivers.reason")}
                  value={reason}
                  onChange={(event) => setReason(event.target.value)}
                />
                <Button
                  type="button"
                  variant="outline"
                  disabled={action.isPending || !reason.trim() || (!choice && !automatic)}
                  onClick={() => action.mutate({
                    name: "restaurant_delivery_reassign",
                    args: { p_order_id: order.id, p_driver_id: choice || null, p_reason: reason.trim() },
                  })}
                >
                  {t("restaurantDrivers.reassign")}
                </Button>
              </>
            ) : (
              <Button
                type="button"
                disabled={action.isPending || (!choice && !automatic)}
                onClick={() => action.mutate({
                  name: "restaurant_delivery_assign",
                  args: { p_order_id: order.id, p_driver_id: choice || null },
                })}
              >
                {t("restaurantDrivers.assign")}
              </Button>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            {restaurantDeliveryNextStatuses(order.delivery_status).map((status) => (
              <Button
                key={status}
                type="button"
                variant="outline"
                disabled={action.isPending}
                onClick={() => action.mutate({
                  name: "restaurant_delivery_transition",
                  args: { p_order_id: order.id, p_status: status, p_note: null },
                })}
              >
                {t(`restaurantDrivers.transitions.${status}`)}
              </Button>
            ))}
          </div>
        </>
      ) : null}
    </article>
  );
}

export default RestaurantDriversPage;
