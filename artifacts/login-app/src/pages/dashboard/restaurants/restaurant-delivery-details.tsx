import { useMemo, useState } from "react";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Link } from "wouter";
import { Bike, Building2, MapPinned, Pencil, Plus, Truck, Wallet } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { RestaurantMap } from "@/components/restaurants/restaurant-map";
import { restaurantRpcRows } from "@/lib/restaurants/restaurant-menu";
import { restaurantMoneyFromMinor, restaurantMoneyFromMinorNumber, restaurantMoneyToMinor } from "@/lib/restaurants/restaurant-ordering-money";
import { parseRestaurantZonePriority, type RestaurantDeliveryZoneRow } from "@/lib/restaurants/restaurant-ordering";
import {
  readRestaurantCoverage,
  restaurantDisplayDistance,
  restaurantDistanceUnit,
  restaurantMetersFromDisplay,
  searchRestaurantPlaces,
  type RestaurantCoverage,
  type RestaurantLatLng,
  type RestaurantPlaceHit,
} from "@/lib/restaurants/restaurant-geo";
import type { RestaurantDriverRow } from "@/lib/restaurants/restaurant-phase7";
import { useToast } from "@/hooks/use-toast";
import { callRestaurantRpc } from "./restaurant-ops-shared";

type BranchOption = {
  id: string;
  name: string;
  timezone?: string;
  latitude?: number | null;
  longitude?: number | null;
};

type ZoneRow = RestaurantDeliveryZoneRow & {
  coverage_kind?: string | null;
  coverage?: unknown;
};

type BranchSettings = {
  branch_id: string;
  delivery_enabled: boolean;
  currency: string | null;
  distance_unit: string | null;
  assignment_strategy: string | null;
};

function feeLabel(value: number | string, currency: string): string {
  const minor = restaurantMoneyToMinor(value);
  const amount = minor == null ? String(value) : restaurantMoneyFromMinor(minor);
  return currency ? `${amount} ${currency}` : amount;
}

function branchCenter(branch: BranchOption | undefined): RestaurantLatLng {
  if (branch?.latitude != null && branch.longitude != null) {
    return { lat: Number(branch.latitude), lng: Number(branch.longitude) };
  }
  return { lat: 20, lng: 0 };
}

function StatusPill({ tone, children }: { tone: "green" | "orange" | "red" | "blue"; children: string }) {
  const tones = {
    green: "bg-emerald-50 text-emerald-800 ring-emerald-200",
    orange: "bg-amber-50 text-amber-800 ring-amber-200",
    red: "bg-rose-50 text-rose-800 ring-rose-200",
    blue: "bg-sky-50 text-sky-800 ring-sky-200",
  };
  return <span className={`inline-flex items-center rounded-full px-2.5 py-1 text-xs font-semibold ring-1 ${tones[tone]}`}>{children}</span>;
}

export function RestaurantDeliveryDetails({
  companyId,
  branches,
  companyCurrency,
  canManage,
  onOpenBranches,
}: {
  companyId: string;
  branches: BranchOption[];
  companyCurrency: string;
  canManage: boolean;
  onOpenBranches: () => void;
}) {
  const { t, i18n } = useTranslation("common");
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [openBranchId, setOpenBranchId] = useState<string | null>(null);
  const [editingZone, setEditingZone] = useState<ZoneRow | "new" | null>(null);

  const branchesQuery = useQuery({
    queryKey: ["restaurant-delivery-details", companyId, "branches"],
    enabled: branches.length === 0,
    queryFn: async () => restaurantRpcRows<BranchOption>(await callRestaurantRpc("restaurant_accessible_branches")),
  });
  const visibleBranches = branches.length > 0 ? branches : (branchesQuery.data ?? []);

  const settingsQuery = useQuery({
    queryKey: ["restaurant-delivery-details", companyId, "settings"],
    queryFn: async () => {
      const { supabase } = await import("@/lib/supabase");
      const { data, error } = await supabase
        .from("restaurant_branch_settings")
        .select("branch_id, delivery_enabled, currency, distance_unit, assignment_strategy")
        .eq("company_id", companyId);
      if (error) throw new Error(error.message);
      return (data ?? []) as BranchSettings[];
    },
  });

  const driversQuery = useQuery({
    queryKey: ["restaurant-delivery-details", companyId, "drivers"],
    queryFn: async () => restaurantRpcRows<RestaurantDriverRow>(
      await callRestaurantRpc("restaurant_driver_list", { p_branch_id: null }),
    ),
  });

  const zoneQueries = useQueries({
    queries: visibleBranches.map((branch) => ({
      queryKey: ["restaurant-delivery-details", companyId, "zones", branch.id],
      queryFn: async () => restaurantRpcRows<ZoneRow>(
        await callRestaurantRpc("restaurant_delivery_zone_list", { p_branch_id: branch.id }),
      ),
    })),
  });

  const dispatchQueries = useQueries({
    queries: visibleBranches.map((branch) => ({
      queryKey: ["restaurant-delivery-details", companyId, "dispatch", branch.id],
      queryFn: async () => {
        const data = await callRestaurantRpc("restaurant_delivery_dispatch_settings_get", { p_branch_id: branch.id });
        return data && typeof data === "object" ? data as Record<string, unknown> : {};
      },
    })),
  });

  const loading = branchesQuery.isLoading || settingsQuery.isLoading || driversQuery.isLoading
    || zoneQueries.some((query) => query.isLoading)
    || dispatchQueries.some((query) => query.isLoading);
  const error = branchesQuery.error || settingsQuery.error || driversQuery.error
    || zoneQueries.find((query) => query.error)?.error
    || dispatchQueries.find((query) => query.error)?.error;

  const cards = visibleBranches.map((branch, index) => {
    const settings = settingsQuery.data?.find((row) => row.branch_id === branch.id);
    const currency = settings?.currency || companyCurrency;
    const unit = restaurantDistanceUnit(null, settings?.distance_unit);
    const zones = zoneQueries[index]?.data ?? [];
    const activeZones = zones.filter((zone) => zone.is_active);
    const dispatch = dispatchQueries[index]?.data ?? {};
    const drivers = (driversQuery.data ?? []).filter((driver) => driver.is_active && driver.branch_ids?.includes(branch.id));
    const strategy = settings?.assignment_strategy === "round_robin" || settings?.assignment_strategy === "quota"
      ? settings.assignment_strategy
      : "manual";
    const fees = activeZones.map((zone) => restaurantMoneyToMinor(zone.delivery_fee)).filter((value): value is number => value != null);
    return { branch, settings, currency, unit, zones, activeZones, dispatch, drivers, strategy, fees, zonesReady: zoneQueries[index]?.isSuccess === true };
  });

  const zoneCount = cards.reduce((sum, card) => sum + card.activeZones.length, 0);
  const deliveryOnCount = cards.filter((card) => card.settings?.delivery_enabled).length;
  const openCard = cards.find((card) => card.branch.id === openBranchId) ?? null;

  const refreshZones = async (branchId: string) => {
    await queryClient.invalidateQueries({ queryKey: ["restaurant-delivery-details", companyId, "zones", branchId] });
    await queryClient.invalidateQueries({ queryKey: ["restaurant-branch-workspace", branchId, "zones"] });
  };

  const removeZone = useMutation({
    mutationFn: async (zone: ZoneRow) => {
      const feeMinor = restaurantMoneyToMinor(zone.delivery_fee) ?? 0;
      await callRestaurantRpc("restaurant_delivery_zone_save", {
        p_id: zone.id,
        p_branch_id: zone.branch_id,
        p_name: zone.name,
        p_delivery_fee: restaurantMoneyFromMinorNumber(feeMinor),
        p_is_active: false,
        p_sort_order: zone.sort_order ?? 0,
        p_coverage_priority: zone.coverage_priority ?? 0,
      });
    },
    onSuccess: async (_data, zone) => {
      toast({ title: t("restaurantDeliveryDetails.zoneRemoved") });
      await refreshZones(zone.branch_id);
    },
    onError: (saveError: Error) => {
      toast({ title: t("restaurantDeliveryDetails.zoneSaveFailed"), description: saveError.message, variant: "destructive" });
    },
  });

  const feeRange = (fees: number[], currency: string) => {
    if (fees.length === 0) return t("restaurantDeliveryDetails.noFees");
    const min = Math.min(...fees);
    const max = Math.max(...fees);
    if (min === max) return feeLabel(restaurantMoneyFromMinor(min), currency);
    return `${feeLabel(restaurantMoneyFromMinor(min), currency)} – ${feeLabel(restaurantMoneyFromMinor(max), currency)}`;
  };

  return (
    <section className="grid gap-5">
      <div className="overflow-hidden rounded-3xl border border-border/60 bg-gradient-to-br from-primary/10 via-card to-card p-5 shadow-sm md:p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="max-w-2xl">
            <p className="text-xs font-semibold uppercase tracking-[0.18em] text-primary">{t("restaurantSettings.tabs.delivery")}</p>
            <h3 className="mt-2 text-2xl font-semibold tracking-tight">{t("restaurantDeliveryDetails.title")}</h3>
            <p className="mt-2 text-sm leading-6 text-muted-foreground">{t("restaurantDeliveryDetails.hint")}</p>
          </div>
          <Button type="button" onClick={onOpenBranches}>{t("restaurantDeliveryDetails.openBranch")}</Button>
        </div>
        <div className="mt-5 grid gap-3 sm:grid-cols-3">
          <HeaderStat icon={Building2} label={t("restaurantDeliveryDetails.branchCount")} value={loading ? "—" : String(visibleBranches.length)} />
          <HeaderStat icon={MapPinned} label={t("restaurantDeliveryDetails.zoneCount")} value={loading ? "—" : String(zoneCount)} />
          <HeaderStat icon={Truck} label={t("restaurantDeliveryDetails.deliveryOnCount")} value={loading ? "—" : String(deliveryOnCount)} />
        </div>
      </div>

      {loading ? (
        <div className="grid gap-4 lg:grid-cols-2">
          {[0, 1].map((item) => <div key={item} className="h-56 animate-pulse rounded-3xl border border-border/60 bg-muted/40" />)}
        </div>
      ) : null}
      {error ? (
        <div className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          {error instanceof Error ? error.message : String(error)}
        </div>
      ) : null}
      {!loading && visibleBranches.length === 0 ? (
        <div className="rounded-3xl border border-dashed border-border/70 bg-card px-6 py-10 text-center">
          <p className="text-base font-semibold">{t("restaurantOps.noBranches")}</p>
          <p className="mt-2 text-sm text-muted-foreground">{t("restaurantDeliveryDetails.emptyHint")}</p>
        </div>
      ) : null}

      {!loading ? (
        <div className="grid gap-4 xl:grid-cols-2">
          {cards.map((card) => (
            <article key={card.branch.id} className="grid gap-4 rounded-3xl border border-border/60 bg-card p-5 shadow-sm">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h4 className="text-lg font-semibold">{card.branch.name}</h4>
                  <p className="mt-1 text-sm text-muted-foreground">
                    {card.currency || t("restaurantDeliveryDetails.currencyUnset")}
                    {card.currency && companyCurrency && card.currency !== companyCurrency
                      ? ` · ${t("restaurantDeliveryDetails.branchCurrency")}`
                      : card.currency
                        ? ` · ${t("restaurantDeliveryDetails.companyCurrency")}`
                        : ""}
                  </p>
                </div>
                <StatusPill tone={card.settings?.delivery_enabled ? "green" : "red"}>
                  {card.settings?.delivery_enabled ? t("restaurantSettings.delivery") : t("restaurantDeliveryDetails.deliveryOff")}
                </StatusPill>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <Metric label={t("restaurantDeliveryDetails.zones")} value={card.zonesReady ? String(card.activeZones.length) : "—"} />
                <Metric label={t("restaurantDeliveryDetails.fees")} value={card.zonesReady ? feeRange(card.fees, card.currency) : "—"} />
                <Metric
                  label={t("restaurantBranch.drivers")}
                  value={driversQuery.isSuccess ? t("restaurantDeliveryDetails.driverSummary", {
                    available: card.drivers.filter((driver) => driver.is_available).length,
                    total: card.drivers.length,
                  }) : "—"}
                />
                <Metric
                  label={t("restaurantBranch.dispatchTitle")}
                  value={card.dispatch.automatic_dispatch === true ? t("restaurantDeliveryDetails.automaticOn") : t("restaurantDeliveryDetails.automaticOff")}
                />
              </div>
              <div className="flex flex-wrap gap-2">
                <Button type="button" onClick={() => { setOpenBranchId(card.branch.id); setEditingZone(null); }}>
                  {t("restaurantDeliveryDetails.viewDetails")}
                </Button>
                <Button type="button" variant="outline" onClick={onOpenBranches}>{t("restaurantDeliveryDetails.manage")}</Button>
              </div>
            </article>
          ))}
        </div>
      ) : null}

      <Sheet open={Boolean(openCard)} onOpenChange={(open) => { if (!open) { setOpenBranchId(null); setEditingZone(null); } }}>
        <SheetContent side={i18n.dir() === "rtl" ? "left" : "right"} className="w-full overflow-y-auto sm:max-w-xl">
          {openCard ? (
            <div className="grid gap-5">
              <SheetHeader>
                <SheetTitle>{openCard.branch.name}</SheetTitle>
                <SheetDescription>{t("restaurantDeliveryDetails.detailsHint")}</SheetDescription>
              </SheetHeader>
              <div className="grid gap-3 rounded-2xl border border-border/60 bg-muted/30 p-4">
                <div className="flex items-center gap-2 text-sm font-medium"><Wallet className="size-4 text-sky-700" />{t("restaurantDeliveryDetails.pricingTitle")}</div>
                <p className="text-sm text-muted-foreground">
                  {openCard.currency && companyCurrency && openCard.currency !== companyCurrency
                    ? t("restaurantDeliveryDetails.branchCurrencyHint", { branch: openCard.currency, company: companyCurrency })
                    : t("restaurantDeliveryDetails.companyCurrencyHint", { currency: openCard.currency || companyCurrency || "—" })}
                </p>
                {openCard.activeZones.map((zone) => (
                  <div key={zone.id} className="flex items-center justify-between gap-3 text-sm">
                    <span>{zone.name}</span>
                    <span className="font-medium">{feeLabel(zone.delivery_fee, openCard.currency)}</span>
                  </div>
                ))}
                {openCard.zonesReady && openCard.activeZones.length === 0 ? <p className="text-sm text-muted-foreground">{t("restaurantOrders.zonesEmpty")}</p> : null}
              </div>

              <div className="grid gap-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h4 className="font-semibold">{t("restaurantBranch.steps.zones")}</h4>
                    <p className="text-sm text-muted-foreground">{t("restaurantDeliveryDetails.zonePriorityHint")}</p>
                  </div>
                  {canManage ? (
                    <Button type="button" size="sm" onClick={() => setEditingZone("new")}>
                      <Plus className="size-4" />
                      {t("restaurantDeliveryDetails.addZone")}
                    </Button>
                  ) : null}
                </div>
                {openCard.zones.map((zone) => {
                  const coverage = readRestaurantCoverage(zone.coverage_kind, zone.coverage);
                  const distance = coverage?.kind === "circle" ? restaurantDisplayDistance(coverage.radius_m, openCard.unit) : null;
                  return (
                    <div key={zone.id} className="grid gap-3 rounded-2xl border border-border/60 p-4">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div>
                          <p className="font-medium">{zone.name}</p>
                          <p className="mt-1 text-sm text-muted-foreground">
                            {coverage?.kind === "circle"
                              ? t("restaurantBranch.circle")
                              : coverage?.kind === "polygon"
                                ? t("restaurantBranch.polygon")
                                : t("restaurantDeliveryDetails.coverageMissing")}
                            {distance ? ` · ${distance.value} ${distance.unit}` : ""}
                          </p>
                        </div>
                        <StatusPill tone={zone.is_active ? "green" : "orange"}>
                          {zone.is_active ? t("restaurantDeliveryDetails.active") : t("restaurantDeliveryDetails.inactive")}
                        </StatusPill>
                      </div>
                      <p className="text-sm font-medium">{feeLabel(zone.delivery_fee, openCard.currency)}</p>
                      <p className="text-sm text-muted-foreground">
                        {t("restaurantDeliveryDetails.zonePriorityValue", { priority: zone.coverage_priority ?? 0 })}
                      </p>
                      {canManage ? (
                        <div className="flex flex-wrap gap-2">
                          <Button type="button" size="sm" variant="outline" onClick={() => setEditingZone(zone)}>
                            <Pencil className="size-4" />
                            {t("restaurantDeliveryDetails.editZone")}
                          </Button>
                          {zone.is_active ? (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={removeZone.isPending}
                              onClick={() => {
                                if (!window.confirm(t("restaurantDeliveryDetails.removeZoneConfirm"))) return;
                                removeZone.mutate(zone);
                              }}
                            >
                              {t("restaurantBranch.removeZone")}
                            </Button>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>

              {editingZone ? (
                <ZoneEditor
                  key={editingZone === "new" ? "new" : editingZone.id}
                  branch={openCard.branch}
                  currency={openCard.currency}
                  unit={openCard.unit}
                  zones={openCard.zones}
                  zone={editingZone === "new" ? null : editingZone}
                  onCancel={() => setEditingZone(null)}
                  onSaved={async () => {
                    setEditingZone(null);
                    toast({ title: t("restaurantDeliveryDetails.zoneSaved") });
                    await refreshZones(openCard.branch.id);
                  }}
                />
              ) : null}

              <div className="grid gap-3 rounded-2xl border border-border/60 p-4">
                <div className="flex items-center gap-2 text-sm font-medium"><Bike className="size-4 text-emerald-700" />{t("restaurantDeliveryDetails.dispatchSummary")}</div>
                <p className="text-sm">
                  {t("restaurantDeliveryDetails.driverSummary", {
                    available: openCard.drivers.filter((driver) => driver.is_available).length,
                    total: openCard.drivers.length,
                  })}
                </p>
                <p className="text-sm">
                  {openCard.dispatch.automatic_dispatch === true ? t("restaurantDeliveryDetails.automaticOn") : t("restaurantDeliveryDetails.automaticOff")}
                  {" · "}
                  {t(`restaurantDeliveryDetails.strategy.${openCard.strategy}`)}
                </p>
                <p className="text-sm text-muted-foreground">
                  {t("restaurantDrivers.targetOrders")}: {String(openCard.dispatch.target_orders_per_trip ?? 3)}
                  {" · "}
                  {t("restaurantDrivers.tripMaxOrders")}: {String(openCard.dispatch.max_orders_per_trip ?? 5)}
                  {" · "}
                  {t("restaurantDrivers.maxWait")}: {String(openCard.dispatch.max_waiting_minutes ?? 15)}
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button type="button" variant="outline" onClick={onOpenBranches}>{t("restaurantDeliveryDetails.manage")}</Button>
                  <Button type="button" variant="outline" asChild>
                    <Link href="~/dashboard/restaurant-drivers">{t("restaurantDeliveryDetails.openDrivers")}</Link>
                  </Button>
                </div>
              </div>
            </div>
          ) : null}
        </SheetContent>
      </Sheet>
    </section>
  );
}

function HeaderStat({ icon: Icon, label, value }: { icon: typeof Building2; label: string; value: string }) {
  return (
    <div className="rounded-2xl border border-border/50 bg-background/80 p-4 shadow-sm">
      <div className="flex items-center gap-2 text-sm text-muted-foreground">
        <Icon className="size-4 text-primary" />
        {label}
      </div>
      <p className="mt-2 text-2xl font-semibold tracking-tight">{value}</p>
    </div>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-2xl bg-muted/40 px-3 py-3">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="mt-1 text-sm font-semibold">{value}</p>
    </div>
  );
}

function ZoneEditor({
  branch,
  currency,
  unit,
  zones,
  zone,
  onCancel,
  onSaved,
}: {
  branch: BranchOption;
  currency: string;
  unit: "metric" | "imperial";
  zones: ZoneRow[];
  zone: ZoneRow | null;
  onCancel: () => void;
  onSaved: () => Promise<void>;
}) {
  const { t, i18n } = useTranslation("common");
  const existing = readRestaurantCoverage(zone?.coverage_kind, zone?.coverage);
  const [name, setName] = useState(zone?.name ?? "");
  const [fee, setFee] = useState(zone ? restaurantMoneyFromMinor(restaurantMoneyToMinor(zone.delivery_fee) ?? 0) : "");
  const [active, setActive] = useState(zone?.is_active !== false);
  const [priority, setPriority] = useState(String(zone?.coverage_priority ?? 0));
  const [drawMode, setDrawMode] = useState<"circle" | "polygon">(existing?.kind === "polygon" ? "polygon" : "circle");
  const [radius, setRadius] = useState(existing?.kind === "circle" ? String(restaurantDisplayDistance(existing.radius_m, unit).value) : "3");
  const [point, setPoint] = useState<RestaurantLatLng | null>(
    existing?.kind === "circle" ? { lat: existing.lat, lng: existing.lng } : branchCenter(branch),
  );
  const [draftPoints, setDraftPoints] = useState<RestaurantLatLng[]>(existing?.kind === "polygon" ? existing.points : []);
  const [search, setSearch] = useState("");
  const [hits, setHits] = useState<RestaurantPlaceHit[]>([]);
  const [error, setError] = useState<string | null>(null);

  const mapZones = useMemo(() => zones
    .filter((item) => item.id !== zone?.id)
    .map((item) => ({ id: item.id, name: item.name, coverage: readRestaurantCoverage(item.coverage_kind, item.coverage) })), [zones, zone?.id]);

  const save = useMutation({
    mutationFn: async () => {
      const feeMinor = restaurantMoneyToMinor(fee);
      if (!name.trim() || feeMinor == null) throw new Error(t("restaurantOrders.zoneSaveFailed"));
      const coveragePriority = parseRestaurantZonePriority(priority);
      if (coveragePriority == null) throw new Error(t("restaurantDeliveryDetails.zonePriorityInvalid"));
      let coverage: RestaurantCoverage | null = existing;
      if (drawMode === "circle" && point && Number(radius) > 0) {
        coverage = { kind: "circle", lat: point.lat, lng: point.lng, radius_m: restaurantMetersFromDisplay(Number(radius) || 0, unit) };
      } else if (drawMode === "polygon" && draftPoints.length >= 3) {
        coverage = { kind: "polygon", points: draftPoints };
      } else if (!existing) {
        throw new Error(t("restaurantBranch.coverageRequired"));
      }
      await callRestaurantRpc("restaurant_delivery_zone_save", {
        p_id: zone?.id ?? null,
        p_branch_id: branch.id,
        p_name: name.trim(),
        p_delivery_fee: restaurantMoneyFromMinorNumber(feeMinor),
        p_is_active: active,
        p_sort_order: zone?.sort_order ?? 0,
        p_coverage_priority: coveragePriority,
        p_coverage_kind: coverage?.kind ?? null,
        p_coverage: coverage?.kind === "circle"
          ? { lat: coverage.lat, lng: coverage.lng, radius_m: coverage.radius_m }
          : coverage?.kind === "polygon"
            ? { points: coverage.points }
            : null,
      });
    },
    onSuccess: () => onSaved(),
    onError: (saveError: Error) => setError(saveError.message || t("restaurantOrders.zoneSaveFailed")),
  });

  return (
    <div className="grid gap-3 rounded-2xl border border-sky-200 bg-sky-50/40 p-4">
      <p className="font-semibold">{zone ? t("restaurantDeliveryDetails.editZone") : t("restaurantDeliveryDetails.addZone")}</p>
      {error ? <p className="text-sm text-destructive">{error}</p> : null}
      <div className="grid gap-2">
        <Label htmlFor="delivery-zone-name">{t("restaurantOrders.zoneName")}</Label>
        <Input id="delivery-zone-name" value={name} onChange={(event) => setName(event.target.value)} />
      </div>
      <div className="grid gap-2">
        <Label htmlFor="delivery-zone-fee">{t("restaurantOrders.zoneFee")}{currency ? ` · ${currency}` : ""}</Label>
        <Input id="delivery-zone-fee" value={fee} onChange={(event) => setFee(event.target.value)} />
      </div>
      <div className="grid gap-2">
        <Label htmlFor="delivery-zone-priority">{t("restaurantDeliveryDetails.zonePriority")}</Label>
        <Input id="delivery-zone-priority" inputMode="numeric" value={priority} onChange={(event) => setPriority(event.target.value)} />
        <p className="text-xs text-muted-foreground">{t("restaurantDeliveryDetails.zonePriorityHint")}</p>
      </div>
      <label className="flex items-center justify-between gap-3 text-sm">
        <span>{t("restaurantDeliveryDetails.active")}</span>
        <Switch checked={active} onCheckedChange={setActive} />
      </label>
      <div className="flex flex-col gap-2 sm:flex-row">
        <Input value={search} placeholder={t("restaurantBranch.searchPlace")} onChange={(event) => setSearch(event.target.value)} />
        <Button type="button" variant="outline" onClick={() => {
          void searchRestaurantPlaces(search, i18n.language.split("-")[0] ?? "en").then((rows) => {
            setHits(rows);
            setError(rows.length === 0 ? t("restaurantBranch.searchEmpty") : null);
          }).catch(() => setError(t("restaurantBranch.searchFailed")));
        }}>{t("restaurantBranch.search")}</Button>
      </div>
      {hits.map((hit) => (
        <button key={`${hit.lat}-${hit.lng}-${hit.label}`} type="button" className="rounded-lg border bg-background px-3 py-2 text-start text-sm" onClick={() => {
          setPoint({ lat: hit.lat, lng: hit.lng });
          setHits([]);
        }}>{hit.label}</button>
      ))}
      <RestaurantMap
        center={point ?? branchCenter(branch)}
        marker={point}
        zones={mapZones}
        draftPoints={draftPoints}
        draftCircle={drawMode === "circle" && point ? { center: point, radius_m: restaurantMetersFromDisplay(Number(radius) || 0, unit) } : null}
        heightClass="h-72"
        onPick={(next) => {
          if (drawMode === "polygon") setDraftPoints((current) => [...current, next]);
          else setPoint(next);
        }}
        onMoveMarker={setPoint}
      />
      <div className="grid gap-2 sm:grid-cols-2">
        <select className="h-10 rounded-md border bg-background px-3" value={drawMode} onChange={(event) => setDrawMode(event.target.value === "polygon" ? "polygon" : "circle")}>
          <option value="circle">{t("restaurantBranch.circle")}</option>
          <option value="polygon">{t("restaurantBranch.polygon")}</option>
        </select>
        {drawMode === "circle" ? (
          <Input value={radius} onChange={(event) => setRadius(event.target.value)} aria-label={t("restaurantBranch.radius")} />
        ) : (
          <Button type="button" variant="outline" onClick={() => setDraftPoints([])}>{t("restaurantBranch.clearShape")}</Button>
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="button" disabled={save.isPending} onClick={() => save.mutate()}>{t("restaurantDeliveryDetails.saveZone")}</Button>
        <Button type="button" variant="outline" onClick={onCancel}>{t("restaurantBranch.cancel")}</Button>
      </div>
    </div>
  );
}
