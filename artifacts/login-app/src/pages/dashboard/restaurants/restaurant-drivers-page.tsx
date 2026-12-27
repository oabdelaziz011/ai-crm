import { useEffect, useState } from "react";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Bike, Clock3, MapPinned, Package, Pencil, Phone, Plus, Radio, Trash2, UserRound, Users } from "lucide-react";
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
import { CustomerPhoneInput } from "@/components/customers/customer-phone-input";
import { validateCustomerPhoneFormInput } from "@/lib/customers/customer-phone-form";
import { Switch } from "@/components/ui/switch";
import { EnterpriseEmptyState } from "@/components/enterprise";
import { useToast } from "@/hooks/use-toast";
import { restaurantRpcRows } from "@/lib/restaurants/restaurant-menu";
import type { RestaurantBranchOption, RestaurantDeliveryZoneRow } from "@/lib/restaurants/restaurant-ordering";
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
import {
  callRestaurantRpc,
  RESTAURANT_SELECT_CLASS,
  RestaurantBranchSelect,
  RestaurantQueryError,
  useRestaurantBranches,
  useRestaurantOpsErrors,
  useRestaurantPageAccess,
  useRestaurantPageGate,
} from "./restaurant-ops-shared";
import { RestaurantPageFrame, RestaurantStatusBadge } from "./restaurant-ui";

const DRIVERS_KEY = "restaurant-drivers";

type DispatchSettings = {
  automatic_dispatch: boolean;
  target_orders_per_trip: number;
  max_orders_per_trip: number;
  max_waiting_minutes: number;
  zone_matching: boolean;
  assignment_strategy: RestaurantAssignmentStrategy;
};

type DeliveryTripRow = {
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
  waiting_minutes: number;
};

function readDispatchSettings(value: unknown): DispatchSettings {
  const row = value && typeof value === "object" ? value as Partial<DispatchSettings> : {};
  const strategy = row.assignment_strategy;
  return {
    automatic_dispatch: row.automatic_dispatch === true,
    target_orders_per_trip: Number(row.target_orders_per_trip ?? 3),
    max_orders_per_trip: Number(row.max_orders_per_trip ?? 5),
    max_waiting_minutes: Number(row.max_waiting_minutes ?? 15),
    zone_matching: row.zone_matching !== false,
    assignment_strategy: strategy === "round_robin" || strategy === "quota" ? strategy : "manual",
  };
}

function driverTone(driver: RestaurantDriverRow): "available" | "busy" | "unavailable" {
  if (!driver.is_available) return "unavailable";
  if (driver.active_orders > 0) return "busy";
  return "available";
}

export function RestaurantDriversPage() {
  const { t } = useTranslation("common");
  const queryClient = useQueryClient();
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
    refetchInterval: 15_000,
    queryFn: async () => {
      const data = await callRestaurantRpc("restaurant_driver_list", { p_branch_id: branchId });
      return (Array.isArray(data) ? data : []) as RestaurantDriverRow[];
    },
  });

  const zonesQuery = useQuery({
    queryKey: [DRIVERS_KEY, companyId, "zones", branchId],
    enabled,
    queryFn: async () => restaurantRpcRows<RestaurantDeliveryZoneRow>(
      await callRestaurantRpc("restaurant_delivery_zone_list", { p_branch_id: branchId }),
    ),
  });

  const settingsQuery = useQuery({
    queryKey: [DRIVERS_KEY, companyId, "dispatch", branchId],
    enabled,
    queryFn: async () => readDispatchSettings(
      await callRestaurantRpc("restaurant_delivery_dispatch_settings_get", { p_branch_id: branchId }),
    ),
  });

  const gate = useRestaurantPageGate(access);
  if (gate) return <RestaurantPageFrame>{gate}</RestaurantPageFrame>;

  const drivers = driversQuery.data ?? [];
  const activeDrivers = drivers.filter((driver) => driver.is_active);
  const availableCount = activeDrivers.filter((driver) => driverTone(driver) === "available").length;
  const busyCount = activeDrivers.filter((driver) => driverTone(driver) === "busy").length;
  const unavailableCount = activeDrivers.filter((driver) => driverTone(driver) === "unavailable").length;

  return (
    <RestaurantPageFrame>
      <div className="overflow-hidden rounded-3xl border border-border/60 bg-gradient-to-br from-primary/10 via-card to-card p-5 shadow-sm md:p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="max-w-2xl">
            <p className="text-xs font-semibold uppercase tracking-[0.18em] text-primary">{t("restaurantDrivers.drivers")}</p>
            <h1 className="mt-2 text-2xl font-semibold tracking-tight">{t("restaurantDrivers.title")}</h1>
            <p className="mt-2 text-sm leading-6 text-muted-foreground">{t("restaurantDrivers.subtitle")}</p>
          </div>
          {canManage && branchId ? (
            <Button type="button" className="min-h-11" onClick={() => setEditing("new")}>
              <Plus className="size-4" />
              {t("restaurantDrivers.addDriver")}
            </Button>
          ) : null}
        </div>
        <div className="mt-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <StatCard icon={Users} label={t("restaurantDrivers.totalDrivers")} value={driversQuery.isSuccess ? String(drivers.length) : "—"} />
          <StatCard icon={Bike} label={t("restaurantDrivers.available")} value={driversQuery.isSuccess ? String(availableCount) : "—"} tone="green" />
          <StatCard icon={Package} label={t("restaurantDrivers.busyDrivers")} value={driversQuery.isSuccess ? String(busyCount) : "—"} tone="orange" />
          <StatCard icon={UserRound} label={t("restaurantDrivers.unavailable")} value={driversQuery.isSuccess ? String(unavailableCount) : "—"} tone="red" />
        </div>
      </div>

      <div className="max-w-sm rounded-2xl border border-border/60 bg-card p-4 shadow-sm">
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
      </div>

      <section className="grid gap-4">
        <div>
          <h2 className="text-lg font-semibold">{t("restaurantDrivers.drivers")}</h2>
          <p className="mt-1 text-sm text-muted-foreground">{t("restaurantDrivers.driversHint")}</p>
        </div>
        <RestaurantQueryError error={driversQuery.error} />
        {driversQuery.isLoading ? (
          <div className="grid gap-4 lg:grid-cols-2">
            {[0, 1].map((item) => <div key={item} className="h-48 animate-pulse rounded-3xl border border-border/60 bg-muted/40" />)}
          </div>
        ) : null}
        {driversQuery.isSuccess && drivers.length === 0 ? (
          <EnterpriseEmptyState
            icon={<Bike className="size-6" aria-hidden />}
            title={t("restaurantDrivers.empty")}
            description={t("restaurantDrivers.emptyHint")}
            primaryAction={canManage && branchId ? {
              label: t("restaurantDrivers.addFirstDriver"),
              onClick: () => setEditing("new"),
            } : undefined}
          />
        ) : null}
        {drivers.length > 0 ? (
          <div className="grid gap-4 xl:grid-cols-2">
            {drivers.map((driver) => (
              <DriverCard
                key={driver.id}
                driver={driver}
                branches={branchState.branches}
                zones={zonesQuery.data ?? []}
                canManage={canManage}
                onEdit={() => setEditing(driver)}
                onChanged={refresh}
              />
            ))}
          </div>
        ) : null}
      </section>

      <Dialog open={Boolean(canManage && editing)} onOpenChange={(open) => { if (!open) setEditing(null); }}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{editing && editing !== "new" ? t("restaurantDrivers.edit") : t("restaurantDrivers.addDriver")}</DialogTitle>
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
        <DispatchSettingsForm
          branchId={branchId}
          settings={settingsQuery.data}
          error={settingsQuery.error instanceof Error ? settingsQuery.error : settingsQuery.error ? new Error(String(settingsQuery.error)) : null}
          canSave={canManage || canSetStrategy}
          canSetStrategy={canSetStrategy}
          onSaved={refresh}
        />
      ) : null}

      {branchId ? (
        <DeliveryOrders
          companyId={companyId!}
          branchId={branchId}
          drivers={drivers}
          strategy={settingsQuery.data?.assignment_strategy ?? "manual"}
          canAssign={canAssign}
        />
      ) : null}
    </RestaurantPageFrame>
  );
}

function StatCard({
  icon: Icon,
  label,
  value,
  tone = "blue",
}: {
  icon: typeof Users;
  label: string;
  value: string;
  tone?: "green" | "orange" | "red" | "blue";
}) {
  const tones = {
    green: "text-emerald-700",
    orange: "text-amber-700",
    red: "text-rose-700",
    blue: "text-sky-700",
  };
  return (
    <div className="rounded-2xl border border-border/50 bg-background/80 p-4 shadow-sm">
      <div className="flex items-center gap-2 text-sm text-muted-foreground">
        <Icon className={`size-4 ${tones[tone]}`} />
        {label}
      </div>
      <p className="mt-2 text-2xl font-semibold tracking-tight">{value}</p>
    </div>
  );
}

function DriverCard({
  driver,
  branches,
  zones,
  canManage,
  onEdit,
  onChanged,
}: {
  driver: RestaurantDriverRow;
  branches: RestaurantBranchOption[];
  zones: RestaurantDeliveryZoneRow[];
  canManage: boolean;
  onEdit: () => void;
  onChanged: () => Promise<unknown>;
}) {
  const { t } = useTranslation("common");
  const { showError } = useRestaurantOpsErrors();
  const tone = driverTone(driver);
  const branchNames = (driver.branch_ids ?? [])
    .map((id) => branches.find((branch) => branch.id === id)?.name)
    .filter((name): name is string => Boolean(name));
  const zoneNames = (driver.zone_ids ?? [])
    .map((id) => zones.find((zone) => zone.id === id)?.name)
    .filter((name): name is string => Boolean(name));
  const availability = useMutation({
    mutationFn: (available: boolean) => callRestaurantRpc("restaurant_driver_save", {
      p_id: driver.id,
      p_name: driver.name,
      p_phone: driver.phone,
      p_is_available: available,
    }),
    onSuccess: () => onChanged(),
    onError: (error: Error) => showError(t("restaurantDrivers.saveFailed"), error),
  });
  const remove = useMutation({
    mutationFn: async () => {
      if (driver.active_orders > 0) throw new Error(t("restaurantDrivers.driverHasOrders"));
      if (!window.confirm(t("restaurantDrivers.deleteConfirm"))) return;
      await callRestaurantRpc("restaurant_driver_save", {
        p_id: driver.id,
        p_name: driver.name,
        p_phone: driver.phone,
        p_branch_ids: driver.branch_ids,
        p_zone_ids: driver.zone_ids ?? [],
        p_is_active: false,
        p_is_available: false,
        p_working_hours: driver.working_hours ?? {},
        p_max_active_orders: driver.max_active_orders,
        p_max_orders_per_trip: driver.max_orders_per_trip,
        p_quota: driver.quota,
      });
    },
    onSuccess: () => onChanged(),
    onError: (error: Error) => showError(t("restaurantDrivers.saveFailed"), error),
  });
  const reactivate = useMutation({
    mutationFn: () => callRestaurantRpc("restaurant_driver_save", {
      p_id: driver.id,
      p_name: driver.name,
      p_phone: driver.phone,
      p_branch_ids: driver.branch_ids,
      p_zone_ids: driver.zone_ids ?? [],
      p_is_active: true,
      p_is_available: true,
      p_working_hours: driver.working_hours ?? {},
      p_max_active_orders: driver.max_active_orders,
      p_max_orders_per_trip: driver.max_orders_per_trip,
      p_quota: driver.quota,
    }),
    onSuccess: () => onChanged(),
    onError: (error: Error) => showError(t("restaurantDrivers.saveFailed"), error),
  });

  return (
    <article className="grid gap-4 rounded-3xl border border-border/60 bg-card p-5 shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="truncate text-lg font-semibold">{driver.name}</p>
          <p className="mt-1 flex items-center gap-2 text-sm text-muted-foreground" dir="ltr">
            <Phone className="size-3.5" />
            {driver.phone}
          </p>
        </div>
        <RestaurantStatusBadge
          status={!driver.is_active ? "unpaid" : tone === "available" ? "available" : tone === "busy" ? "pending" : "unpaid"}
          label={!driver.is_active
            ? t("restaurantDrivers.inactive")
            : tone === "available"
              ? t("restaurantDrivers.available")
              : tone === "busy"
                ? t("restaurantDrivers.busyDrivers")
                : t("restaurantDrivers.unavailable")}
        />
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <InfoBlock icon={MapPinned} label={t("restaurantDrivers.branches")} value={branchNames.length > 0 ? branchNames.join(" · ") : t("restaurantDrivers.noBranchesLinked")} />
        <InfoBlock
          icon={Radio}
          label={t("restaurantDrivers.zones")}
          value={driver.zone_ids?.length
            ? (zoneNames.length > 0 ? zoneNames.join(" · ") : t("restaurantDrivers.zonesLinked", { count: driver.zone_ids.length }))
            : t("restaurantDrivers.allZones")}
        />
        <InfoBlock icon={Package} label={t("restaurantDrivers.maxOrders")} value={t("restaurantDrivers.load", { count: driver.active_orders, max: driver.max_active_orders })} />
        <InfoBlock icon={Bike} label={t("restaurantDrivers.maxOrdersPerTrip")} value={t("restaurantDrivers.tripLimit", { max: driver.max_orders_per_trip })} />
      </div>
      {driver.whatsapp_opt_in === true ? null : (
        <p className="text-sm text-muted-foreground">{t("restaurantDrivers.whatsappOptInOff")}</p>
      )}
      {canManage ? (
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border/50 pt-4">
          <label className="flex items-center gap-2 text-sm">
            <Switch
              checked={driver.is_available}
              disabled={availability.isPending || !driver.is_active}
              onCheckedChange={(checked) => availability.mutate(checked)}
            />
            {t("restaurantDrivers.availability")}
          </label>
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" variant="outline" onClick={onEdit}>
              <Pencil className="size-4" />
              {t("restaurantDrivers.edit")}
            </Button>
            {driver.is_active ? (
              <Button type="button" size="sm" variant="outline" disabled={remove.isPending} onClick={() => remove.mutate()}>
                <Trash2 className="size-4" />
                {t("restaurantDrivers.delete")}
              </Button>
            ) : (
              <Button type="button" size="sm" variant="outline" disabled={reactivate.isPending} onClick={() => reactivate.mutate()}>
                {t("restaurantDrivers.reactivate")}
              </Button>
            )}
          </div>
        </div>
      ) : null}
    </article>
  );
}

function InfoBlock({ icon: Icon, label, value }: { icon: typeof Users; label: string; value: string }) {
  return (
    <div className="rounded-2xl bg-muted/40 px-3 py-3">
      <p className="flex items-center gap-2 text-xs text-muted-foreground">
        <Icon className="size-3.5 text-primary" />
        {label}
      </p>
      <p className="mt-1 text-sm font-semibold">{value}</p>
    </div>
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
  const [phoneRegion, setPhoneRegion] = useState<string | null>(null);
  const [whatsappOptIn, setWhatsappOptIn] = useState(driver?.whatsapp_opt_in === true);
  const [active, setActive] = useState(driver?.is_active ?? true);
  const [available, setAvailable] = useState(driver?.is_available ?? true);
  const [maxActive, setMaxActive] = useState(String(driver?.max_active_orders ?? 3));
  const [maxTrip, setMaxTrip] = useState(String(driver?.max_orders_per_trip ?? 3));
  const [quota, setQuota] = useState(driver?.quota == null ? "" : String(driver.quota));
  const [branchIds, setBranchIds] = useState<string[]>(driver?.branch_ids?.length ? driver.branch_ids : [branchId]);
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
      if (branchIds.length === 0) throw new Error("branch_required");
      if (!restaurantHoursAreValid(hours)) throw new Error("invalid_hours");
      const phoneCheck = validateCustomerPhoneFormInput({ phone, region: phoneRegion });
      if (phoneCheck.code !== "ok" || !phoneCheck.preview.phoneE164) throw new Error(t("restaurantDrivers.phoneInvalid"));
      return callRestaurantRpc("restaurant_driver_save", {
        p_id: driver?.id ?? null,
        p_name: name.trim(),
        p_phone: phoneCheck.preview.phoneE164,
        p_branch_ids: branchIds,
        p_zone_ids: zonesLoaded ? zoneIds.filter((id) => zones.some((zone) => zone.id === id)) : null,
        p_is_active: active,
        p_is_available: available,
        p_working_hours: hours,
        p_max_active_orders: Number(maxActive),
        p_max_orders_per_trip: Number(maxTrip),
        p_quota: quota.trim() ? Number(quota) : null,
        p_whatsapp_opt_in: whatsappOptIn,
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
      <section className="grid gap-3 rounded-2xl border border-border/60 p-4">
        <h3 className="text-sm font-semibold">{t("restaurantDrivers.details")}</h3>
        <div className="grid gap-3 md:grid-cols-2">
          <div className="grid gap-2">
            <Label htmlFor="restaurant-driver-name">{t("restaurantDrivers.name")}</Label>
            <Input id="restaurant-driver-name" value={name} onChange={(event) => setName(event.target.value)} />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="restaurant-driver-phone">{t("restaurantDrivers.phone")}</Label>
            <CustomerPhoneInput
              id="restaurant-driver-phone"
              phone={phone}
              region={phoneRegion}
              onPhoneChange={setPhone}
              onRegionChange={setPhoneRegion}
            />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="restaurant-driver-trip-max">{t("restaurantDrivers.maxOrdersPerTrip")}</Label>
            <Input id="restaurant-driver-trip-max" inputMode="numeric" value={maxTrip} onChange={(event) => setMaxTrip(event.target.value)} />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="restaurant-driver-active-max">{t("restaurantDrivers.maxOrders")}</Label>
            <Input id="restaurant-driver-active-max" inputMode="numeric" value={maxActive} onChange={(event) => setMaxActive(event.target.value)} />
          </div>
        </div>
        <div className="flex items-center justify-between gap-4 rounded-xl bg-muted/40 px-3 py-3">
          <div>
            <Label htmlFor="restaurant-driver-whatsapp">{t("restaurantDrivers.whatsappOptIn")}</Label>
            <p className="mt-1 text-xs text-muted-foreground">{t("restaurantDrivers.whatsappOptInHint")}</p>
          </div>
          <Switch id="restaurant-driver-whatsapp" checked={whatsappOptIn} onCheckedChange={setWhatsappOptIn} />
        </div>
        <div className="flex items-center justify-between gap-4 rounded-xl bg-muted/40 px-3 py-3">
          <Label htmlFor="restaurant-driver-available">{t("restaurantDrivers.availability")}</Label>
          <Switch id="restaurant-driver-available" checked={available} onCheckedChange={setAvailable} />
        </div>
        <div className="flex items-center justify-between gap-4 rounded-xl bg-muted/40 px-3 py-3">
          <Label htmlFor="restaurant-driver-active">{t("restaurantDrivers.activeLabel")}</Label>
          <Switch id="restaurant-driver-active" checked={active} onCheckedChange={setActive} />
        </div>
      </section>

      <section className="grid gap-3 rounded-2xl border border-border/60 p-4">
        <h3 className="text-sm font-semibold">{t("restaurantDrivers.coverage")}</h3>
        <fieldset className="grid gap-2">
          <legend className="text-sm font-medium">{t("restaurantDrivers.assignedBranch")}</legend>
          <p className="text-xs text-muted-foreground">{t("restaurantDrivers.branchRequired")}</p>
          {branches.map((branch) => (
            <label key={branch.id} className="flex items-center gap-2 rounded-xl bg-muted/30 px-3 py-2 text-sm">
              <input
                type="checkbox"
                checked={branchIds.includes(branch.id)}
                onChange={(event) => setBranchIds((current) => toggle(current, branch.id, event.target.checked))}
              />
              {branch.name}
            </label>
          ))}
        </fieldset>
        <fieldset className="grid gap-2">
          <legend className="text-sm font-medium">{t("restaurantDrivers.assignedZones")}</legend>
          <p className="text-xs text-muted-foreground">{t("restaurantDrivers.zonesHint")}</p>
          {zoneQueries.map((query, index) => (
            <RestaurantQueryError key={branchIds[index]} error={query.error} />
          ))}
          {zones.map((zone) => (
            <label key={zone.id} className="flex items-center gap-2 rounded-xl bg-muted/30 px-3 py-2 text-sm">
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

      <section className="grid gap-3 rounded-2xl border border-border/60 p-4">
        <h3 className="text-sm font-semibold">{t("restaurantDrivers.moreSettings")}</h3>
        <div className="grid gap-2">
          <Label htmlFor="restaurant-driver-quota">{t("restaurantDrivers.quota")}</Label>
          <Input id="restaurant-driver-quota" inputMode="numeric" value={quota} onChange={(event) => setQuota(event.target.value)} />
        </div>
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

function DispatchSettingsForm({
  branchId,
  settings,
  error,
  canSave,
  canSetStrategy,
  onSaved,
}: {
  branchId: string;
  settings: DispatchSettings | undefined;
  error: Error | null;
  canSave: boolean;
  canSetStrategy: boolean;
  onSaved: () => Promise<unknown>;
}) {
  const { t } = useTranslation("common");
  const { toast } = useToast();
  const { showError } = useRestaurantOpsErrors();
  const [automatic, setAutomatic] = useState(false);
  const [target, setTarget] = useState("3");
  const [maxOrders, setMaxOrders] = useState("5");
  const [wait, setWait] = useState("15");
  const [zoneMatching, setZoneMatching] = useState(true);
  const [strategy, setStrategy] = useState<RestaurantAssignmentStrategy>("manual");
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    if (!settings || dirty) return;
    setAutomatic(settings.automatic_dispatch);
    setTarget(String(settings.target_orders_per_trip));
    setMaxOrders(String(settings.max_orders_per_trip));
    setWait(String(settings.max_waiting_minutes));
    setZoneMatching(settings.zone_matching);
    setStrategy(settings.assignment_strategy);
  }, [settings, dirty, branchId]);

  const save = useMutation({
    mutationFn: async () => {
      await callRestaurantRpc("restaurant_delivery_dispatch_settings_save", {
        p_branch_id: branchId,
        p_automatic_dispatch: automatic,
        p_target_orders_per_trip: Number(target),
        p_max_orders_per_trip: Number(maxOrders),
        p_max_waiting_minutes: Number(wait),
        p_zone_matching: zoneMatching,
      });
      if (canSetStrategy && strategy !== settings?.assignment_strategy) {
        await callRestaurantRpc("restaurant_delivery_strategy_save", { p_branch_id: branchId, p_strategy: strategy });
      }
    },
    onSuccess: async () => {
      setDirty(false);
      toast({ title: t("restaurantDrivers.settingsSaved") });
      await onSaved();
    },
    onError: (saveError: Error) => showError(t("restaurantDrivers.saveFailed"), saveError),
  });

  const mark = () => setDirty(true);

  return (
    <section className="grid gap-4 rounded-3xl border border-border/60 bg-card p-5 shadow-sm">
      <div className="flex items-start gap-3">
        <div className="rounded-2xl bg-primary/10 p-2 text-primary"><Radio className="size-5" /></div>
        <div>
          <h2 className="text-lg font-semibold">{t("restaurantDrivers.automaticTitle")}</h2>
          <p className="mt-1 text-sm text-muted-foreground">{t("restaurantDrivers.automaticHint")}</p>
        </div>
      </div>
      <RestaurantQueryError error={error} />
      <div className="flex items-center justify-between gap-4 rounded-2xl bg-muted/40 px-4 py-3">
        <div>
          <Label htmlFor="restaurant-auto-dispatch">{t("restaurantDrivers.enableAutomatic")}</Label>
          <p className="mt-1 text-sm text-muted-foreground">{t("restaurantDrivers.enableAutomaticHint")}</p>
        </div>
        <Switch
          id="restaurant-auto-dispatch"
          checked={automatic}
          disabled={!canSave}
          onCheckedChange={(checked) => { setAutomatic(checked); mark(); }}
        />
      </div>
      <div className="grid gap-3 md:grid-cols-3">
        <div className="grid gap-2 rounded-2xl border border-border/50 p-3">
          <Label htmlFor="restaurant-trip-target">{t("restaurantDrivers.targetOrders")}</Label>
          <Input id="restaurant-trip-target" inputMode="numeric" value={target} disabled={!canSave} onChange={(event) => { setTarget(event.target.value); mark(); }} />
          <p className="text-xs text-muted-foreground">{t("restaurantDrivers.targetOrdersHint")}</p>
        </div>
        <div className="grid gap-2 rounded-2xl border border-border/50 p-3">
          <Label htmlFor="restaurant-trip-max">{t("restaurantDrivers.tripMaxOrders")}</Label>
          <Input id="restaurant-trip-max" inputMode="numeric" value={maxOrders} disabled={!canSave} onChange={(event) => { setMaxOrders(event.target.value); mark(); }} />
          <p className="text-xs text-muted-foreground">{t("restaurantDrivers.tripMaxOrdersHint")}</p>
        </div>
        <div className="grid gap-2 rounded-2xl border border-border/50 p-3">
          <Label htmlFor="restaurant-trip-wait">{t("restaurantDrivers.maxWait")}</Label>
          <Input id="restaurant-trip-wait" inputMode="numeric" value={wait} disabled={!canSave} onChange={(event) => { setWait(event.target.value); mark(); }} />
          <p className="text-xs text-muted-foreground">{t("restaurantDrivers.maxWaitHint")}</p>
        </div>
      </div>
      <div className="flex items-center justify-between gap-4 rounded-2xl bg-muted/40 px-4 py-3">
        <div>
          <Label htmlFor="restaurant-zone-matching">{t("restaurantDrivers.zoneMatching")}</Label>
          <p className="text-sm text-muted-foreground">{t("restaurantDrivers.zoneMatchingHint")}</p>
        </div>
        <Switch
          id="restaurant-zone-matching"
          checked={zoneMatching}
          disabled={!canSave}
          onCheckedChange={(checked) => { setZoneMatching(checked); mark(); }}
        />
      </div>
      <div className="grid gap-2">
        <Label htmlFor="restaurant-strategy">{t("restaurantDrivers.strategy")}</Label>
        <select
          id="restaurant-strategy"
          className={RESTAURANT_SELECT_CLASS}
          value={strategy}
          disabled={!canSetStrategy}
          onChange={(event) => { setStrategy(event.target.value as RestaurantAssignmentStrategy); mark(); }}
        >
          {RESTAURANT_ASSIGNMENT_STRATEGIES.map((code) => (
            <option key={code} value={code}>{t(`restaurantDrivers.strategies.${code}`)}</option>
          ))}
        </select>
        <p className="text-sm text-muted-foreground">{t(`restaurantDrivers.strategyHints.${strategy}`)}</p>
      </div>
      {automatic && strategy === "manual" ? (
        <Alert>
          <AlertDescription>{t("restaurantDrivers.manualAutomaticHint")}</AlertDescription>
        </Alert>
      ) : null}
      {canSave ? (
        <div>
          <Button type="button" disabled={save.isPending} onClick={() => save.mutate()}>
            {t("restaurantDrivers.saveSettings")}
          </Button>
        </div>
      ) : null}
    </section>
  );
}

function DeliveryOrders({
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
  const queryClient = useQueryClient();
  const [openId, setOpenId] = useState<string | null>(null);

  const ordersQuery = useQuery({
    queryKey: [DRIVERS_KEY, companyId, "trips", branchId],
    refetchInterval: 15_000,
    queryFn: async () => restaurantRpcRows<DeliveryTripRow>(
      await callRestaurantRpc("restaurant_delivery_trip_list", { p_branch_id: branchId }),
    ),
  });

  const orders = ordersQuery.data ?? [];
  const blocked = orders.some((order) => order.trip_status === "blocked");
  const awaitingManual = orders.some((order) => order.trip_status === "awaiting_manual");

  return (
    <section className="grid gap-4">
      <div>
        <h2 className="text-lg font-semibold">{t("restaurantDrivers.deliveries")}</h2>
        <p className="mt-1 text-sm text-muted-foreground">{t("restaurantDrivers.deliveriesHint")}</p>
      </div>
      {blocked ? (
        <Alert>
          <AlertDescription>{t("restaurantDrivers.dispatchBlocked")}</AlertDescription>
        </Alert>
      ) : null}
      {awaitingManual ? (
        <Alert>
          <AlertDescription>{t("restaurantDrivers.awaitingManual")}</AlertDescription>
        </Alert>
      ) : null}
      <RestaurantQueryError error={ordersQuery.error} />
      {ordersQuery.isLoading ? <div className="h-32 animate-pulse rounded-3xl border border-border/60 bg-muted/40" /> : null}
      {ordersQuery.isSuccess && orders.length === 0 ? (
        <EnterpriseEmptyState
          compact
          icon={<Package className="size-6" aria-hidden />}
          title={t("restaurantDrivers.noDeliveries")}
          description={t("restaurantDrivers.deliveriesHint")}
        />
      ) : null}
      <div className="grid gap-3">
        {orders.map((order) => (
          <DeliveryOrderCard
            key={order.order_id}
            companyId={companyId}
            order={order}
            drivers={drivers}
            strategy={strategy}
            canAssign={canAssign}
            open={openId === order.order_id}
            onToggle={() => setOpenId((current) => current === order.order_id ? null : order.order_id)}
            onChanged={() => queryClient.invalidateQueries({ queryKey: [DRIVERS_KEY, companyId] })}
          />
        ))}
      </div>
    </section>
  );
}

function DeliveryOrderCard({
  order,
  drivers,
  strategy,
  canAssign,
  open,
  onToggle,
  onChanged,
}: {
  companyId: string;
  order: DeliveryTripRow;
  drivers: RestaurantDriverRow[];
  strategy: RestaurantAssignmentStrategy;
  canAssign: boolean;
  open: boolean;
  onToggle: () => void;
  onChanged: () => void;
}) {
  const { t } = useTranslation("common");
  const { toast } = useToast();
  const { showError } = useRestaurantOpsErrors();
  const [choice, setChoice] = useState("");
  const [reason, setReason] = useState("");
  const [noDriver, setNoDriver] = useState(false);
  const active = restaurantDeliveryIsActive(order.delivery_status);
  const automatic = strategy !== "manual";
  const statusKey = restaurantDeliveryIsActive(order.delivery_status)
    ? order.delivery_status
    : order.trip_status === "collecting" || order.trip_status === "blocked" || order.trip_status === "awaiting_manual"
      ? order.trip_status
      : order.delivery_status;

  const action = useMutation({
    mutationFn: (call: { name: string; args: Record<string, unknown> }) => callRestaurantRpc(call.name, call.args),
    onSuccess: (data) => {
      const result = data as { assigned?: boolean } | null;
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
    onSettled: onChanged,
  });

  return (
    <article className="grid gap-3 rounded-3xl border border-border/60 bg-card p-4 shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="font-semibold">{restaurantDisplayNumber(order.display_number, order.order_number, order.display_date)}</p>
          <p className="mt-1 text-sm text-muted-foreground">{order.branch_name} · {order.zone_name || t("restaurantDrivers.noZone")}</p>
        </div>
        <RestaurantStatusBadge
          status={statusKey === "blocked" || statusKey === "awaiting_manual" ? "failed" : statusKey === "collecting" ? "pending" : statusKey}
          label={t(`restaurantDrivers.tripStatuses.${statusKey}`, { defaultValue: t(`restaurantDrivers.deliveryStatuses.${order.delivery_status}`) })}
        />
      </div>
      <div className="grid gap-2 text-sm sm:grid-cols-2">
        <p>{t("restaurantDrivers.columns.driver")}: {order.driver_name || "—"}</p>
        <p className="flex items-center gap-2 text-muted-foreground">
          <Clock3 className="size-3.5" />
          {t("restaurantDrivers.waitingMinutes", { minutes: order.waiting_minutes })}
        </p>
      </div>
      {canAssign ? (
        <div>
          <Button type="button" size="sm" variant="outline" onClick={onToggle}>
            {open ? t("restaurantDrivers.hideActions") : t("restaurantDrivers.actions")}
          </Button>
        </div>
      ) : null}
      {open && canAssign ? (
        <div className="grid gap-3 rounded-2xl bg-muted/30 p-3">
          {noDriver ? <Alert><AlertDescription>{t("restaurantDrivers.noEligibleDriver")}</AlertDescription></Alert> : null}
          <div className="grid gap-2 md:grid-cols-[minmax(0,1fr)_auto] md:items-center">
            <select
              aria-label={t("restaurantDrivers.driver")}
              className={RESTAURANT_SELECT_CLASS}
              value={choice}
              onChange={(event) => setChoice(event.target.value)}
            >
              <option value="">{automatic ? t("restaurantDrivers.automatic") : t("restaurantDrivers.chooseDriver")}</option>
              {drivers.filter((driver) => driver.is_active && driver.id !== order.driver_id).map((driver) => (
                <option key={driver.id} value={driver.id}>{driver.name}</option>
              ))}
            </select>
            {active ? null : (
              <Button
                type="button"
                disabled={action.isPending || (!choice && !automatic) || order.order_status !== "ready" || !["ready", "served", "out_for_delivery", "completed"].includes(order.kitchen_status ?? "")}
                onClick={() => action.mutate({
                  name: "restaurant_delivery_assign",
                  args: { p_order_id: order.order_id, p_driver_id: choice || null },
                })}
              >
                {t("restaurantDrivers.assign")}
              </Button>
            )}
          </div>
          {active ? (
            <div className="grid gap-2 md:grid-cols-[minmax(0,1fr)_auto] md:items-center">
              <Input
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
                  args: { p_order_id: order.order_id, p_driver_id: choice || null, p_reason: reason.trim() },
                })}
              >
                {t("restaurantDrivers.reassign")}
              </Button>
            </div>
          ) : null}
          <div className="flex flex-wrap gap-2">
            {restaurantDeliveryNextStatuses(order.delivery_status).map((status) => (
              <Button
                key={status}
                type="button"
                variant="outline"
                disabled={action.isPending}
                onClick={() => action.mutate({
                  name: "restaurant_delivery_transition",
                  args: { p_order_id: order.order_id, p_status: status, p_note: null },
                })}
              >
                {t(`restaurantDrivers.transitions.${status}`)}
              </Button>
            ))}
          </div>
        </div>
      ) : null}
    </article>
  );
}

export default RestaurantDriversPage;
