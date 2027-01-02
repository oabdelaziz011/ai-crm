import { useEffect, useMemo, useRef, useState } from "react";
import { useToast } from "@/hooks/use-toast";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { RestaurantMap } from "@/components/restaurants/restaurant-map";
import { RestaurantPlaceSearch } from "@/components/restaurants/restaurant-place-search";
import { CustomerPhoneInput } from "@/components/customers/customer-phone-input";
import { validateCustomerPhoneFormInput } from "@/lib/customers/customer-phone-form";
import { useCreateBranch } from "@/lib/company/branches/hooks/use-branches";
import { restaurantRpcRows } from "@/lib/restaurants/restaurant-menu";
import {
  readRestaurantCoverage,
  RESTAURANT_ISO_CURRENCIES,
  restaurantCountryCode,
  restaurantCountryOptions,
  restaurantDisplayDistance,
  restaurantDistanceUnit,
  restaurantMetersFromDisplay,
  restaurantTimeZones,
  restaurantTimezoneAt,
  reverseRestaurantPlace,
  type RestaurantCoverage,
  type RestaurantLatLng,
} from "@/lib/restaurants/restaurant-geo";
import { parseRestaurantZonePriority, type RestaurantDeliveryZoneRow } from "@/lib/restaurants/restaurant-ordering";
import { restaurantMoneyFromMinor, restaurantMoneyFromMinorNumber, restaurantMoneyToMinor } from "@/lib/restaurants/restaurant-ordering-money";
import type { RestaurantDriverRow } from "@/lib/restaurants/restaurant-phase7";
import {
  editableRestaurantHours,
  emptyRestaurantDay,
  restaurantBranchStepStatus,
  restaurantHoursAreValid,
  RESTAURANT_WEEKDAYS,
  type RestaurantBranchSettingsRow,
  type RestaurantHours,
} from "@/lib/restaurants/restaurant-settings";
import { restaurantOpsErrorKey } from "@/lib/restaurants/restaurant-phase7";
import { callRestaurantRpc } from "./restaurant-ops-shared";

type BranchProfile = {
  id: string;
  name: string;
  code: string | null;
  timezone: string;
  address_line1: string | null;
  city: string | null;
  country: string | null;
  phone: string | null;
  latitude: number | null;
  longitude: number | null;
  currency: string | null;
  distance_unit: string | null;
};

type ZoneDraft = {
  id: string | null;
  name: string;
  fee: string;
  active: boolean;
  coverage: RestaurantCoverage | null;
  sortOrder: number;
  priority: string;
};

const STEPS = ["details", "hours", "drivers", "zones", "dispatch", "review"] as const;

function draftKey(companyId: string, branchId: string | null) {
  return `restaurant-branch-draft:${companyId}:${branchId ?? "new"}`;
}

function readBranchProfiles(data: unknown): BranchProfile[] {
  let value = data;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value) as unknown;
    } catch {
      return [];
    }
  }
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const wrapped = value as { profiles?: unknown };
    if (Array.isArray(wrapped.profiles)) value = wrapped.profiles;
  }
  return restaurantRpcRows<BranchProfile>(value).filter((row) => Boolean(row && typeof row.id === "string" && row.id && row.name));
}

function fullHours(value: unknown): RestaurantHours {
  return editableRestaurantHours(value);
}

function defaultCenter(profile?: BranchProfile | null): RestaurantLatLng {
  if (profile?.latitude != null && profile.longitude != null) {
    return { lat: Number(profile.latitude), lng: Number(profile.longitude) };
  }
  return { lat: 20, lng: 0 };
}

function branchCode(name: string): string {
  const base = name.trim().toUpperCase().replace(/[^A-Z0-9]+/g, "").slice(0, 8) || "BRANCH";
  return `${base}${Date.now().toString().slice(-4)}`.slice(0, 32);
}

function driverPhoneE164(phone: string, region: string | null): string | null {
  const validation = validateCustomerPhoneFormInput({ phone, region });
  return validation.code === "ok" ? validation.preview.phoneE164 : null;
}

export function RestaurantBranchWorkspace({
  companyId,
  canManage,
  canAddBranch,
  createOpen,
  onCreateOpenChange,
  seedBranches = [],
}: {
  companyId: string;
  canManage: boolean;
  canAddBranch: boolean;
  createOpen: boolean;
  onCreateOpenChange: (open: boolean) => void;
  seedBranches?: Array<{
    id: string;
    name: string;
    timezone?: string | null;
    latitude?: number | null;
    longitude?: number | null;
  }>;
}) {
  const { t } = useTranslation("common");
  const queryClient = useQueryClient();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creatingBranchId, setCreatingBranchId] = useState<string | null>(null);

  const profilesQuery = useQuery({
    queryKey: ["restaurant-branch-workspace", companyId],
    refetchOnMount: "always",
    retry: 4,
    retryDelay: (attempt) => Math.min(800 * 2 ** attempt, 4_000),
    refetchOnWindowFocus: true,
    queryFn: async () => readBranchProfiles(await callRestaurantRpc("restaurant_branch_profile_list")),
  });
  const listedProfiles = profilesQuery.data ?? [];
  const fallbackQuery = useQuery({
    queryKey: ["restaurant-branch-workspace", companyId, "accessible"],
    refetchOnMount: "always",
    retry: 4,
    retryDelay: (attempt) => Math.min(800 * 2 ** attempt, 4_000),
    refetchOnWindowFocus: true,
    queryFn: async () => restaurantRpcRows<{ id: string; name: string; timezone: string; latitude: number | null; longitude: number | null }>(
      await callRestaurantRpc("restaurant_accessible_branches"),
    ).filter((row) => Boolean(row?.id && row.name)).map((row) => ({
      id: row.id,
      name: row.name,
      code: null,
      timezone: row.timezone || "UTC",
      address_line1: null,
      city: null,
      country: null,
      phone: null,
      latitude: row.latitude,
      longitude: row.longitude,
      currency: null,
      distance_unit: null,
    })),
  });
  const settingsQuery = useQuery({
    queryKey: ["restaurant-branch-workspace", companyId, "settings"],
    queryFn: async () => {
      const { supabase } = await import("@/lib/supabase");
      const { data, error } = await supabase
        .from("restaurant_branch_settings")
        .select("branch_id, company_id, accepting_orders, hours, delivery_enabled, pickup_enabled, cod_enabled, online_payment_enabled, assignment_strategy, currency, distance_unit")
        .eq("company_id", companyId);
      if (error) throw new Error(error.message);
      return (data ?? []) as Array<RestaurantBranchSettingsRow & { currency?: string | null; distance_unit?: string | null }>;
    },
  });

  const seededProfiles = seedBranches
    .filter((row) => Boolean(row?.id && row.name))
    .map((row) => ({
      id: row.id,
      name: row.name,
      code: null,
      timezone: row.timezone || "UTC",
      address_line1: null,
      city: null,
      country: null,
      phone: null,
      latitude: row.latitude ?? null,
      longitude: row.longitude ?? null,
      currency: null,
      distance_unit: null,
    }));
  const profiles = listedProfiles.length > 0
    ? listedProfiles
    : (fallbackQuery.data && fallbackQuery.data.length > 0 ? fallbackQuery.data : seededProfiles);
  const selected = profiles.find((row) => row.id === selectedId) ?? null;
  const branchesLoading = profiles.length === 0 && (profilesQuery.isLoading || fallbackQuery.isLoading);
  const branchesError = profiles.length === 0 ? (fallbackQuery.error ?? profilesQuery.error) : null;
  const retryBranches = () => {
    void profilesQuery.refetch();
    void fallbackQuery.refetch();
  };

  useEffect(() => {
    if (profiles.length > 0 || (!profilesQuery.isError && !fallbackQuery.isError)) return;
    const timer = window.setTimeout(() => retryBranches(), 2_000);
    return () => window.clearTimeout(timer);
  }, [profiles.length, profilesQuery.isError, fallbackQuery.isError, profilesQuery.failureCount, fallbackQuery.failureCount]);

  useEffect(() => {
    if (!selectedId && profiles[0]?.id) setSelectedId(profiles[0].id);
  }, [profiles, selectedId]);

  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: ["restaurant-branch-workspace", companyId] });
    await queryClient.invalidateQueries({ queryKey: ["restaurant-settings"] });
  };

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3 rounded-2xl border border-border/60 bg-muted/30 p-4">
        <div>
          <h3 className="text-sm font-semibold">{t("restaurantSettings.branchesTitle")}</h3>
          <p className="mt-1 text-sm text-muted-foreground">{t("restaurantBranch.workspaceHint")}</p>
        </div>
        {canManage ? (
          <Button type="button" disabled={!canAddBranch} onClick={() => onCreateOpenChange(true)}>
            {t("restaurantSettings.addBranch")}
          </Button>
        ) : null}
      </div>
      {branchesLoading ? <p className="text-sm text-muted-foreground">{t("restaurantBranch.loading")}</p> : null}
      {branchesError ? (
        <div className="flex flex-wrap items-center gap-3">
          <Alert variant="destructive"><AlertDescription>{branchesError instanceof Error && branchesError.message === "restaurant_request_timeout" ? t("restaurantBranch.loadFailed") : branchesError instanceof Error ? branchesError.message : String(branchesError)}</AlertDescription></Alert>
          <Button type="button" variant="outline" onClick={retryBranches}>{t("restaurantBranch.retry")}</Button>
        </div>
      ) : null}
      {!branchesLoading && !branchesError && profiles.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("restaurantSettings.branchesEmpty")}</p>
      ) : null}
      <div className="grid gap-4 lg:grid-cols-[16rem_minmax(0,1fr)]">
        <div className="grid content-start gap-2">
          {profiles.map((branch) => (
            <button
              key={branch.id}
              type="button"
              className={`rounded-xl border px-3 py-2 text-start ${selectedId === branch.id ? "border-primary bg-primary/5" : "border-border/60"}`}
              onClick={() => {
                setSelectedId(branch.id);
                if (createOpen && branch.id !== creatingBranchId) onCreateOpenChange(false);
                if (!createOpen || branch.id !== creatingBranchId) setCreatingBranchId(null);
              }}
            >
              <span className="block font-medium">{branch.name}</span>
              <span className="block text-xs text-muted-foreground">{[branch.city, branch.country].filter(Boolean).join(" · ") || branch.timezone}</span>
              <span className="mt-1 block text-xs text-primary">{t("restaurantBranch.editBranch")}</span>
            </button>
          ))}
        </div>
        {createOpen ? (
          <BranchEditor
            companyId={companyId}
            profile={null}
            settings={null}
            canManage={canManage}
            onCancel={() => {
              setCreatingBranchId(null);
              onCreateOpenChange(false);
            }}
            onCreated={async (id) => {
              setCreatingBranchId(id);
              setSelectedId(id);
              await refresh();
            }}
            onSaved={async (id) => {
              setCreatingBranchId(null);
              onCreateOpenChange(false);
              setSelectedId(id);
              await refresh();
            }}
          />
        ) : selected ? (
          <BranchEditor
            key={selected.id}
            companyId={companyId}
            profile={selected}
            settings={settingsQuery.data?.find((row) => row.branch_id === selected.id) ?? null}
            canManage={canManage}
            onSaved={refresh}
          />
        ) : null}
      </div>
    </div>
  );
}

function BranchEditor({
  companyId,
  profile,
  settings,
  canManage,
  onCancel,
  onCreated,
  onSaved,
}: {
  companyId: string;
  profile: BranchProfile | null;
  settings: (RestaurantBranchSettingsRow & { currency?: string | null; distance_unit?: string | null }) | null;
  canManage: boolean;
  onCancel?: () => void;
  onCreated?: (id: string) => Promise<void> | void;
  onSaved: (id: string) => Promise<void> | void;
}) {
  const { t, i18n } = useTranslation("common");
  const { toast } = useToast();
  const createBranch = useCreateBranch(companyId);
  const [step, setStep] = useState<(typeof STEPS)[number]>("details");
  const [name, setName] = useState(profile?.name ?? "");
  const [country, setCountry] = useState(profile?.country ?? "");
  const [city, setCity] = useState(profile?.city ?? "");
  const [address, setAddress] = useState(profile?.address_line1 ?? "");
  const [phone, setPhone] = useState(profile?.phone ?? "");
  const [timezone, setTimezone] = useState(profile?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
  const [currency, setCurrency] = useState(profile?.currency ?? "");
  const [distanceUnit, setDistanceUnit] = useState<"metric" | "imperial">(restaurantDistanceUnit(profile?.country, profile?.distance_unit));
  const [point, setPoint] = useState<RestaurantLatLng | null>(
    profile?.latitude != null && profile.longitude != null ? { lat: Number(profile.latitude), lng: Number(profile.longitude) } : null,
  );
  const [hours, setHoursState] = useState<RestaurantHours>(() => fullHours(settings?.hours));
  const hoursTouched = useRef(false);
  const settingsTouched = useRef(false);
  const detailsTouched = useRef(false);
  const zonesDirty = useRef(false);
  const touchDetails = () => {
    detailsTouched.current = true;
  };
  const setHours = (update: RestaurantHours | ((current: RestaurantHours) => RestaurantHours)) => {
    hoursTouched.current = true;
    setHoursState(update);
  };
  const [accepting, setAccepting] = useState(settings?.accepting_orders === true);
  const [delivery, setDelivery] = useState(settings?.delivery_enabled === true);
  const [pickup, setPickup] = useState(settings?.pickup_enabled !== false);
  const [online, setOnline] = useState(settings?.online_payment_enabled === true);
  const [driverIds, setDriverIds] = useState<string[]>([]);
  const [zones, setZones] = useState<ZoneDraft[]>([]);
  const [zoneName, setZoneName] = useState("");
  const [zoneFee, setZoneFee] = useState("");
  const [drawMode, setDrawMode] = useState<"circle" | "polygon">("circle");
  const [radius, setRadius] = useState("3");
  const [draftPoints, setDraftPoints] = useState<RestaurantLatLng[]>([]);
  const [error, setError] = useState<string | null>(null);
  const restaurantErrorText = (message: string) => {
    const key = restaurantOpsErrorKey(message);
    return key ? t(key) : (message || t("restaurantBranch.saveFailed"));
  };
  const [persistedBranchId, setPersistedBranchId] = useState<string | null>(profile?.id ?? null);
  const [creatingBranch, setCreatingBranch] = useState(false);
  const [driverName, setDriverName] = useState("");
  const [driverPhone, setDriverPhone] = useState("");
  const [driverRegion, setDriverRegion] = useState<string | null>(null);
  const [driverAvailable, setDriverAvailable] = useState(true);
  const [driverMaxActive, setDriverMaxActive] = useState("3");
  const [driverMaxTrip, setDriverMaxTrip] = useState("3");
  const [driverEdits, setDriverEdits] = useState<Record<string, { available: boolean; maxActive: string; maxTrip: string }>>({});
  const [pendingDrivers, setPendingDrivers] = useState<Array<{ name: string; phone: string; available: boolean; maxActive: string; maxTrip: string }>>([]);
  const [draftOffer, setDraftOffer] = useState(() => Boolean(localStorage.getItem(draftKey(companyId, profile?.id ?? null))));
  const [automatic, setAutomatic] = useState(false);
  const [targetOrders, setTargetOrders] = useState("3");
  const [maxTrip, setMaxTrip] = useState("5");
  const [waitMinutes, setWaitMinutes] = useState("15");
  const [strategy, setStrategy] = useState<"manual" | "round_robin" | "quota">("manual");
  const countries = useMemo(() => restaurantCountryOptions(i18n.language), [i18n.language]);
  const timeZones = useMemo(() => restaurantTimeZones(), []);
  const unit = distanceUnit;
  const branchId = profile?.id ?? persistedBranchId;
  const driverPhoneRegion = driverRegion ?? (/^[A-Za-z]{2}$/.test(country.trim()) ? country.trim().toUpperCase() : null);

  const zonesQuery = useQuery({
    queryKey: ["restaurant-branch-workspace", profile?.id, "zones"],
    enabled: Boolean(profile?.id),
    queryFn: async () => restaurantRpcRows<RestaurantDeliveryZoneRow & { coverage_kind?: string | null; coverage?: unknown }>(
      await callRestaurantRpc("restaurant_delivery_zone_list", { p_branch_id: profile!.id }),
    ),
  });
  const driversQuery = useQuery({
    queryKey: ["restaurant-branch-workspace", companyId, "drivers"],
    queryFn: async () => restaurantRpcRows<RestaurantDriverRow>(await callRestaurantRpc("restaurant_driver_list", { p_branch_id: null })),
  });
  const dispatchQuery = useQuery({
    queryKey: ["restaurant-branch-workspace", profile?.id, "dispatch"],
    enabled: Boolean(profile?.id),
    queryFn: async () => {
      const data = await callRestaurantRpc("restaurant_delivery_dispatch_settings_get", { p_branch_id: profile!.id });
      return data && typeof data === "object" ? data as Record<string, unknown> : {};
    },
  });

  useEffect(() => {
    const raw = localStorage.getItem(draftKey(companyId, branchId));
    setDraftOffer(Boolean(raw));
  }, [companyId, branchId]);

  const restoreDraft = () => {
    const raw = localStorage.getItem(draftKey(companyId, branchId));
    if (!raw) return;
    try {
      const draft = JSON.parse(raw) as Record<string, unknown>;
      detailsTouched.current = true;
      if (typeof draft.name === "string") setName(draft.name);
      if (typeof draft.country === "string") setCountry(draft.country);
      if (typeof draft.city === "string") setCity(draft.city);
      if (typeof draft.address === "string") setAddress(draft.address);
      if (typeof draft.phone === "string") setPhone(draft.phone);
      if (typeof draft.timezone === "string") setTimezone(draft.timezone);
      if (typeof draft.currency === "string") setCurrency(draft.currency);
      if (draft.point && typeof draft.point === "object") {
        const next = draft.point as RestaurantLatLng;
        if (Number.isFinite(next.lat) && Number.isFinite(next.lng)) setPoint(next);
      }
      if (draft.hours) {
        const restored = fullHours(draft.hours);
        const staleClosedDraft = RESTAURANT_WEEKDAYS.every((day) => restored[day]?.closed);
        const savedHours = fullHours(settings?.hours);
        const savedHasOpenDay = RESTAURANT_WEEKDAYS.some((day) => savedHours[day] && !savedHours[day]?.closed);
        hoursTouched.current = true;
        setHoursState(staleClosedDraft && savedHasOpenDay ? savedHours : restored);
      }
      setDraftOffer(false);
      toast({ title: t("restaurantBranch.draftRestored") });
    } catch {
      localStorage.removeItem(draftKey(companyId, branchId));
      setDraftOffer(false);
    }
  };

  useEffect(() => {
    if (!profile || detailsTouched.current) return;
    setName(profile.name ?? "");
    setCountry(restaurantCountryCode(profile.country) || (profile.country ?? ""));
    setCity(profile.city ?? "");
    setAddress(profile.address_line1 ?? "");
    setPhone(profile.phone ?? "");
    setTimezone(profile.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
    setCurrency(profile.currency ?? settings?.currency ?? "");
    setDistanceUnit(restaurantDistanceUnit(profile.country, profile.distance_unit ?? settings?.distance_unit));
    setPoint(
      profile.latitude != null && profile.longitude != null
        ? { lat: Number(profile.latitude), lng: Number(profile.longitude) }
        : null,
    );
  }, [profile, settings]);

  useEffect(() => {
    if (!profile || !settings) return;
    if (!hoursTouched.current) setHoursState(fullHours(settings.hours));
    if (!settingsTouched.current) {
      setAccepting(settings.accepting_orders === true);
      setDelivery(settings.delivery_enabled === true);
      setPickup(settings.pickup_enabled !== false);
      setOnline(settings.online_payment_enabled === true);
    }
  }, [profile, settings]);

  useEffect(() => {
    if (draftOffer) return;
    if (profile && !settings) return;
    localStorage.setItem(draftKey(companyId, branchId), JSON.stringify({
      name, country, city, address, phone, timezone, currency, point, hours,
    }));
  }, [companyId, profile, settings, branchId, name, country, city, address, phone, timezone, currency, point, hours, draftOffer]);

  useEffect(() => {
    if (!dispatchQuery.data) return;
    setAutomatic(dispatchQuery.data.automatic_dispatch === true);
    setTargetOrders(String(dispatchQuery.data.target_orders_per_trip ?? 3));
    setMaxTrip(String(dispatchQuery.data.max_orders_per_trip ?? 5));
    setWaitMinutes(String(dispatchQuery.data.max_waiting_minutes ?? 15));
    const next = dispatchQuery.data.assignment_strategy;
    setStrategy(next === "round_robin" || next === "quota" ? next : "manual");
  }, [dispatchQuery.data]);

  useEffect(() => {
    if (!zonesQuery.data || zonesDirty.current) return;
    setZones(zonesQuery.data.map((zone) => ({
      id: zone.id,
      name: zone.name,
      fee: restaurantMoneyFromMinor(restaurantMoneyToMinor(zone.delivery_fee) ?? 0),
      active: zone.is_active,
      coverage: readRestaurantCoverage(zone.coverage_kind, zone.coverage),
      sortOrder: zone.sort_order ?? 0,
      priority: String(zone.coverage_priority ?? 0),
    })));
  }, [zonesQuery.data]);

  useEffect(() => {
    if (!driversQuery.data || !branchId) {
      if (!branchId) setDriverIds([]);
      return;
    }
    setDriverIds(driversQuery.data.filter((driver) => driver.is_active && driver.branch_ids?.includes(branchId)).map((driver) => driver.id));
    setDriverEdits(Object.fromEntries(driversQuery.data.map((driver) => [driver.id, {
      available: driver.is_available,
      maxActive: String(driver.max_active_orders),
      maxTrip: String(driver.max_orders_per_trip),
    }])));
  }, [driversQuery.data, branchId]);

  const ensureBranchCreated = async () => {
    if (branchId) return branchId;
    if (!name.trim()) throw new Error(t("restaurantBranch.nameRequired"));
    const created = await createBranch.mutateAsync({
      name: name.trim(),
      code: branchCode(name),
      address: address.trim(),
      locationUrl: "",
      city: city.trim(),
      state: "",
      country: country.trim(),
      postal_code: "",
      phone: phone.trim(),
      email: "",
      timezone,
      is_primary: false,
      status: "active",
      manager_user_id: null,
    });
    setPersistedBranchId(created.id);
    await onCreated?.(created.id);
    await callRestaurantRpc("restaurant_branch_profile_save", {
      p_branch_id: created.id,
      p_name: name.trim(),
      p_address: address.trim(),
      p_city: city.trim(),
      p_country: country.trim(),
      p_timezone: timezone,
      p_latitude: point?.lat ?? null,
      p_longitude: point?.lng ?? null,
      p_currency: currency.trim() || null,
      p_distance_unit: distanceUnit,
      p_phone: phone.trim() || null,
    });
    const draft = localStorage.getItem(draftKey(companyId, null));
    if (draft) {
      localStorage.setItem(draftKey(companyId, created.id), draft);
      localStorage.removeItem(draftKey(companyId, null));
    }
    return created.id;
  };

  const save = useMutation({
    mutationFn: async () => {
      if (!name.trim()) throw new Error(t("restaurantBranch.nameRequired"));
      const needsLocation = !profile || zones.some((zone) => zone.active && zone.coverage);
      if (!point && needsLocation) throw new Error(t("restaurantBranch.locationRequired"));
      if (!restaurantHoursAreValid(hours)) throw new Error(t("restaurantSettings.invalidHours"));
      let branchId = profile?.id ?? persistedBranchId ?? "";
      if (!branchId) {
        const created = await createBranch.mutateAsync({
          name: name.trim(),
          code: branchCode(name),
          address: address.trim(),
          locationUrl: "",
          city: city.trim(),
          state: "",
          country: country.trim(),
          postal_code: "",
          phone: phone.trim(),
          email: "",
          timezone,
          is_primary: false,
          status: "active",
          manager_user_id: null,
        });
        branchId = created.id;
      }
      await callRestaurantRpc("restaurant_branch_profile_save", {
        p_branch_id: branchId,
        p_name: name.trim(),
        p_address: address.trim(),
        p_city: city.trim(),
        p_country: country.trim(),
        p_timezone: timezone,
        p_latitude: point?.lat ?? null,
        p_longitude: point?.lng ?? null,
        p_currency: currency.trim() || null,
        p_distance_unit: distanceUnit,
        p_phone: phone.trim() || null,
      });
      await callRestaurantRpc("restaurant_branch_settings_save", {
        p_branch_id: branchId,
        p_accepting_orders: accepting,
        p_hours: fullHours(hours),
        p_delivery_enabled: delivery,
        p_pickup_enabled: pickup,
        p_cod_enabled: settings?.cod_enabled === true,
        p_online_payment_enabled: online,
      });
      const kept = new Set(zones.map((zone) => zone.id).filter((id): id is string => Boolean(id)));
      for (const zone of zonesQuery.data ?? []) {
        if (kept.has(zone.id)) continue;
        const feeMinor = restaurantMoneyToMinor(zone.delivery_fee) ?? 0;
        await callRestaurantRpc("restaurant_delivery_zone_save", {
          p_id: zone.id,
          p_branch_id: branchId,
          p_name: zone.name,
          p_delivery_fee: restaurantMoneyFromMinorNumber(feeMinor),
          p_is_active: false,
          p_sort_order: zone.sort_order ?? 0,
          p_coverage_priority: zone.coverage_priority ?? 0,
        });
      }
      for (const zone of zones) {
        const feeMinor = restaurantMoneyToMinor(zone.fee);
        if (!zone.name.trim() || feeMinor == null) throw new Error(t("restaurantOrders.zoneSaveFailed"));
        const coveragePriority = parseRestaurantZonePriority(zone.priority);
        if (coveragePriority == null) throw new Error(t("restaurantDeliveryDetails.zonePriorityInvalid"));
        await callRestaurantRpc("restaurant_delivery_zone_save", {
          p_id: zone.id,
          p_branch_id: branchId,
          p_name: zone.name.trim(),
          p_delivery_fee: restaurantMoneyFromMinorNumber(feeMinor),
          p_is_active: zone.active,
          p_sort_order: zone.sortOrder,
          p_coverage_priority: coveragePriority,
          p_coverage_kind: zone.coverage?.kind ?? null,
          p_coverage: zone.coverage?.kind === "circle"
            ? { lat: zone.coverage.lat, lng: zone.coverage.lng, radius_m: zone.coverage.radius_m }
            : zone.coverage?.kind === "polygon"
              ? { points: zone.coverage.points }
              : null,
        });
      }
      const pendingPhone = driverPhone.trim() ? driverPhoneE164(driverPhone, driverPhoneRegion) : null;
      if (driverName.trim() && driverPhone.trim() && !pendingPhone) throw new Error(t("restaurantBranch.driverPhoneInvalid"));
      const driversToCreate = [
        ...pendingDrivers,
        ...(driverName.trim() && pendingPhone
          ? [{ name: driverName.trim(), phone: pendingPhone, available: driverAvailable, maxActive: driverMaxActive, maxTrip: driverMaxTrip }]
          : []),
      ];
      for (const driver of driversToCreate) {
        await callRestaurantRpc("restaurant_driver_save", {
          p_id: null,
          p_name: driver.name,
          p_phone: driver.phone,
          p_branch_ids: [branchId],
          p_zone_ids: [],
          p_is_active: true,
          p_is_available: driver.available,
          p_working_hours: {},
          p_max_active_orders: Number(driver.maxActive) || 3,
          p_max_orders_per_trip: Number(driver.maxTrip) || 3,
          p_quota: null,
        });
      }
      if (!profile || dispatchQuery.isSuccess) {
        await callRestaurantRpc("restaurant_delivery_dispatch_settings_save", {
          p_branch_id: branchId,
          p_automatic_dispatch: automatic,
          p_target_orders_per_trip: Number(targetOrders),
          p_max_orders_per_trip: Number(maxTrip),
          p_max_waiting_minutes: Number(waitMinutes),
          p_zone_matching: dispatchQuery.data?.zone_matching !== false,
        });
        await callRestaurantRpc("restaurant_delivery_strategy_save", { p_branch_id: branchId, p_strategy: strategy });
      }
      for (const driver of driversQuery.data ?? []) {
        if (!driver.is_active) continue;
        const linked = driverIds.includes(driver.id);
        const current = driver.branch_ids ?? [];
        const next = linked ? Array.from(new Set([...current, branchId])) : current.filter((id) => id !== branchId);
        const edit = driverEdits[driver.id];
        const limitsChanged = Boolean(edit) && (
          edit.available !== driver.is_available
          || Number(edit.maxActive) !== driver.max_active_orders
          || Number(edit.maxTrip) !== driver.max_orders_per_trip
        );
        if (next.join() === current.join() && !limitsChanged) continue;
        if (next.length === 0) throw new Error(t("restaurantBranch.driverNeedsBranch"));
        await callRestaurantRpc("restaurant_driver_save", {
          p_id: driver.id,
          p_name: driver.name,
          p_phone: driver.phone,
          p_branch_ids: next,
          p_zone_ids: driver.zone_ids ?? [],
          p_is_active: driver.is_active,
          p_is_available: edit?.available ?? driver.is_available,
          p_working_hours: driver.working_hours ?? {},
          p_max_active_orders: Number(edit?.maxActive ?? driver.max_active_orders),
          p_max_orders_per_trip: Number(edit?.maxTrip ?? driver.max_orders_per_trip),
          p_quota: driver.quota,
        });
      }
      return branchId;
    },
    onSuccess: async (id) => {
      setError(null);
      zonesDirty.current = false;
      setPendingDrivers([]);
      setDriverName("");
      setDriverPhone("");
      setDriverRegion(null);
      localStorage.removeItem(draftKey(companyId, id));
      localStorage.removeItem(draftKey(companyId, null));
      toast({ title: t("restaurantBranch.saved") });
      await onSaved(id);
    },
    onError: (saveError: Error) => {
      setError(restaurantErrorText(saveError.message));
      toast({ title: t("restaurantBranch.saveFailed"), description: restaurantErrorText(saveError.message), variant: "destructive" });
    },
  });

  const addDriver = useMutation({
    mutationFn: async () => {
      if (!driverName.trim() || !driverPhone.trim()) throw new Error(t("restaurantBranch.driverRequired"));
      const phoneE164 = driverPhoneE164(driverPhone, driverPhoneRegion);
      if (!phoneE164) throw new Error(t("restaurantBranch.driverPhoneInvalid"));
      if (!branchId) {
        setPendingDrivers((current) => [...current, {
          name: driverName.trim(),
          phone: phoneE164,
          available: driverAvailable,
          maxActive: driverMaxActive,
          maxTrip: driverMaxTrip,
        }]);
        return;
      }
      await callRestaurantRpc("restaurant_driver_save", {
        p_id: null,
        p_name: driverName.trim(),
        p_phone: phoneE164,
        p_branch_ids: [branchId],
        p_zone_ids: [],
        p_is_active: true,
        p_is_available: driverAvailable,
        p_working_hours: {},
        p_max_active_orders: Number(driverMaxActive) || 3,
        p_max_orders_per_trip: Number(driverMaxTrip) || 3,
        p_quota: null,
      });
    },
    onSuccess: async () => {
      setDriverName("");
      setDriverPhone("");
      setDriverRegion(country.length === 2 ? country : null);
      setError(null);
      toast({ title: t("restaurantBranch.driverAdded") });
      await driversQuery.refetch();
    },
    onError: (driverError: Error) => {
      setError(restaurantErrorText(driverError.message));
      toast({ title: t("restaurantBranch.saveFailed"), description: restaurantErrorText(driverError.message), variant: "destructive" });
    },
  });

  const removeDriver = async (driver: RestaurantDriverRow) => {
    if (!branchId) return;
    if (driver.active_orders > 0) {
      setError(t("restaurantBranch.driverHasOrders"));
      return;
    }
    if (!window.confirm(t("restaurantBranch.deleteDriverConfirm"))) return;
    const remaining = (driver.branch_ids ?? []).filter((id) => id !== branchId);
    try {
      await callRestaurantRpc("restaurant_driver_save", {
        p_id: driver.id,
        p_name: driver.name,
        p_phone: driver.phone,
        p_branch_ids: remaining.length > 0 ? remaining : (driver.branch_ids?.length ? driver.branch_ids : [branchId]),
        p_zone_ids: driver.zone_ids ?? [],
        p_is_active: remaining.length > 0 ? driver.is_active : false,
        p_is_available: remaining.length > 0 ? driver.is_available : false,
        p_working_hours: driver.working_hours ?? {},
        p_max_active_orders: driver.max_active_orders,
        p_max_orders_per_trip: driver.max_orders_per_trip,
        p_quota: driver.quota,
      });
      setError(null);
      toast({ title: t("restaurantBranch.driverDeleted") });
      await driversQuery.refetch();
    } catch (deleteError) {
      const message = restaurantErrorText(deleteError instanceof Error ? deleteError.message : "");
      setError(message);
      toast({ title: t("restaurantBranch.saveFailed"), description: message, variant: "destructive" });
    }
  };

  const advanceFromDetails = async (nextStep: (typeof STEPS)[number]) => {
    if (!name.trim()) {
      setError(t("restaurantBranch.nameRequired"));
      return false;
    }
    if (!profile?.id && !persistedBranchId) {
      setCreatingBranch(true);
      try {
        await ensureBranchCreated();
      } catch (createError) {
        const message = createError instanceof Error ? createError.message : t("restaurantBranch.saveFailed");
        setError(message);
        toast({ title: t("restaurantBranch.saveFailed"), description: message, variant: "destructive" });
        return false;
      } finally {
        setCreatingBranch(false);
      }
    }
    setError(null);
    setStep(nextStep);
    return true;
  };

  const addZone = () => {
    const feeMinor = restaurantMoneyToMinor(zoneFee);
    if (!zoneName.trim() || feeMinor == null) {
      setError(t("restaurantOrders.zoneSaveFailed"));
      return;
    }
    let coverage: RestaurantCoverage | null = null;
    if (drawMode === "circle" && point && Number(radius) > 0) {
      coverage = { kind: "circle", lat: point.lat, lng: point.lng, radius_m: restaurantMetersFromDisplay(Number(radius) || 0, unit) };
    } else if (drawMode === "polygon" && draftPoints.length >= 3) {
      coverage = { kind: "polygon", points: draftPoints };
    }
    zonesDirty.current = true;
    setZones((current) => [...current, { id: null, name: zoneName.trim(), fee: zoneFee, active: true, coverage, sortOrder: 0, priority: "0" }]);
    setZoneName("");
    setZoneFee("");
    setDraftPoints([]);
    setError(null);
  };

  return (
    <section className="grid gap-4 rounded-2xl border border-border/60 bg-card p-4">
      <p className="text-sm text-muted-foreground">{name || t("restaurantBranch.name")} · {STEPS.indexOf(step) + 1}/{STEPS.length}</p>
      <div className="h-2 overflow-hidden rounded-full bg-muted">
        <div className="h-full bg-primary" style={{ width: `${((STEPS.indexOf(step) + 1) / STEPS.length) * 100}%` }} />
      </div>
      <div className="flex flex-wrap gap-2">
        {STEPS.map((item, index) => (
          <button
            key={item}
            type="button"
            className={`rounded-full px-3 py-1 text-sm ${step === item ? "bg-primary text-primary-foreground" : "bg-muted"}`}
            onClick={() => {
              if (item === "details" || profile?.id || persistedBranchId) {
                setStep(item);
                return;
              }
              void advanceFromDetails(item);
            }}
          >
            {index + 1}. {t(`restaurantBranch.steps.${item}`)} · {t(`restaurantBranch.stepStatus.${restaurantBranchStepStatus(item, {
              name,
              country,
              city,
              address,
              hasLocation: point != null,
              currency,
              hoursValid: restaurantHoursAreValid(hours),
              deliveryEnabled: delivery,
              driverCount: driverIds.length + pendingDrivers.length,
              zoneCount: zones.length,
              dispatchReady: dispatchQuery.isSuccess,
            })}`)}
          </button>
        ))}
      </div>
      {draftOffer ? (
        <Alert>
          <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
            <span>{t("restaurantBranch.draftAvailable")}</span>
            <Button type="button" size="sm" variant="outline" onClick={restoreDraft}>{t("restaurantBranch.restoreDraft")}</Button>
          </AlertDescription>
        </Alert>
      ) : null}
      {error ? <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert> : null}

      {step === "details" ? (
        <div className="grid gap-3">
          <div className="grid gap-2 md:grid-cols-2">
            <div className="grid gap-2">
              <Label htmlFor="restaurant-branch-name">{t("restaurantBranch.name")}</Label>
              <Input id="restaurant-branch-name" value={name} disabled={!canManage} onChange={(event) => { touchDetails(); setName(event.target.value); }} />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="restaurant-branch-country">{t("restaurantBranch.country")}</Label>
              <select id="restaurant-branch-country" className="h-10 rounded-md border bg-background px-3" value={country} disabled={!canManage} onChange={(event) => {
                touchDetails();
                setCountry(event.target.value);
                setDistanceUnit(restaurantDistanceUnit(event.target.value));
              }}>
                <option value="">{t("restaurantBranch.chooseCountry")}</option>
                {country && !countries.some((item) => item.code === country) ? <option value={country}>{country}</option> : null}
                {countries.map((item) => <option key={item.code} value={item.code}>{item.name}</option>)}
              </select>
            </div>
            <div className="grid gap-2">
              <Label htmlFor="restaurant-branch-city">{t("restaurantBranch.city")}</Label>
              <Input id="restaurant-branch-city" value={city} disabled={!canManage} onChange={(event) => { touchDetails(); setCity(event.target.value); }} />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="restaurant-branch-address">{t("restaurantBranch.address")}</Label>
              <Input id="restaurant-branch-address" value={address} disabled={!canManage} onChange={(event) => { touchDetails(); setAddress(event.target.value); }} />
            </div>
          </div>
          <RestaurantPlaceSearch
            country={country}
            city={city}
            language={i18n.language.split("-")[0] ?? "en"}
            placeholder={t("restaurantBranch.searchScopedPlace")}
            needsScopeLabel={t("restaurantBranch.searchNeedsScope")}
            loadingLabel={t("restaurantBranch.searchLoading")}
            emptyLabel={t("restaurantBranch.searchEmpty")}
            failedLabel={t("restaurantBranch.searchFailed")}
            disabled={!canManage}
            onPick={(hit) => {
              touchDetails();
              setPoint({ lat: hit.lat, lng: hit.lng });
              setCity(hit.city || city);
              if (hit.country) setCountry(hit.country);
              if (hit.timezone) setTimezone(hit.timezone);
              else void restaurantTimezoneAt(hit).then((zone) => { if (zone) setTimezone(zone); }).catch(() => undefined);
              setDistanceUnit(restaurantDistanceUnit(hit.country || country));
              if (!address) setAddress(hit.label);
              setError(null);
            }}
          />
          <RestaurantMap
            center={point ?? defaultCenter(profile)}
            marker={point}
            onMoveMarker={canManage ? (next) => { touchDetails(); setPoint(next); } : undefined}
            onPick={canManage ? (next) => {
              touchDetails();
              setPoint(next);
              void reverseRestaurantPlace(next, i18n.language.split("-")[0] ?? "en").then((hit) => {
                if (!hit) return;
                if (hit.city) setCity(hit.city);
                if (hit.country) {
                  setCountry(hit.country);
                  setDistanceUnit(restaurantDistanceUnit(hit.country));
                }
                if (hit.timezone) setTimezone(hit.timezone);
                if (!address) setAddress(hit.label);
              }).catch(() => setError(t("restaurantBranch.searchFailed")));
            } : undefined}
          />
          <p className="text-sm text-muted-foreground">{point ? `${point.lat.toFixed(5)}, ${point.lng.toFixed(5)} · ${timezone}` : t("restaurantBranch.pickMap")}</p>
          <div className="grid gap-3 md:grid-cols-2">
            <div className="grid gap-2">
              <Label htmlFor="restaurant-branch-timezone">{t("restaurantBranch.timezone")}</Label>
              <select id="restaurant-branch-timezone" className="h-10 rounded-md border bg-background px-3" value={timezone} disabled={!canManage} onChange={(event) => { touchDetails(); setTimezone(event.target.value); }}>
                {timeZones.map((zone) => <option key={zone} value={zone}>{zone}</option>)}
              </select>
            </div>
            <div className="grid gap-2">
              <Label htmlFor="restaurant-branch-currency">{t("restaurantBranch.currency")}</Label>
              <select id="restaurant-branch-currency" className="h-10 rounded-md border bg-background px-3" value={currency} disabled={!canManage} onChange={(event) => { touchDetails(); setCurrency(event.target.value); }}>
                <option value="">{t("restaurantDeliveryDetails.currencyUnset")}</option>
                {RESTAURANT_ISO_CURRENCIES.map((code) => <option key={code} value={code}>{code}</option>)}
              </select>
              <p className="text-xs text-muted-foreground">{t("restaurantBranch.currencyOnce")}</p>
            </div>
          </div>
          <details className="rounded-xl border border-border/60 p-3">
            <summary className="cursor-pointer text-sm font-medium">{t("restaurantBranch.moreSettings")}</summary>
            <div className="mt-3 grid gap-3 md:grid-cols-2">
              <div className="grid gap-2">
                <Label htmlFor="restaurant-branch-phone">{t("restaurantBranch.phone")}</Label>
                <Input id="restaurant-branch-phone" value={phone} disabled={!canManage} onChange={(event) => { touchDetails(); setPhone(event.target.value); }} />
              </div>
              <div className="grid gap-2">
                <Label htmlFor="restaurant-branch-unit">{t("restaurantBranch.distanceUnit")}</Label>
                <select id="restaurant-branch-unit" className="h-10 rounded-md border bg-background px-3" value={distanceUnit} disabled={!canManage} onChange={(event) => setDistanceUnit(event.target.value === "imperial" ? "imperial" : "metric")}>
                  <option value="metric">{t("restaurantBranch.metric")}</option>
                  <option value="imperial">{t("restaurantBranch.imperial")}</option>
                </select>
              </div>
            </div>
          </details>
        </div>
      ) : null}

      {step === "hours" ? (
        <div className="grid gap-2">
          {RESTAURANT_WEEKDAYS.map((day) => {
            const value = hours[day] ?? emptyRestaurantDay();
            return (
              <div key={day} className="grid gap-2 md:grid-cols-[8rem_1fr_1fr_auto] md:items-center">
                <span>{t(`restaurantSettings.days.${day}`)}</span>
                <Input type="time" value={value.open} disabled={!canManage || value.closed} onChange={(event) => setHours((current) => ({ ...current, [day]: { ...value, open: event.target.value, periods: [{ open: event.target.value, close: value.close }, ...(value.periods ?? []).slice(1)] } }))} />
                <Input type="time" value={value.close} disabled={!canManage || value.closed} onChange={(event) => setHours((current) => ({ ...current, [day]: { ...value, close: event.target.value, periods: [{ open: value.open, close: event.target.value }, ...(value.periods ?? []).slice(1)] } }))} />
                <label className="flex items-center gap-2 text-sm">
                  <Switch checked={value.closed} disabled={!canManage} onCheckedChange={(closed) => setHours((current) => ({
                    ...current,
                    [day]: {
                      ...value,
                      closed,
                      open: value.open || "09:00",
                      close: value.close || "22:00",
                    },
                  }))} />
                  {t("restaurantSettings.closed")}
                </label>
                {(value.periods ?? []).slice(1).map((period, periodIndex) => (
                  <div key={`${day}-${periodIndex}`} className="grid gap-2 md:col-span-4 md:grid-cols-[8rem_1fr_1fr]">
                    <span />
                    <Input type="time" value={period.open} disabled={!canManage || value.closed} onChange={(event) => setHours((current) => {
                      const periods = [...(value.periods ?? [{ open: value.open, close: value.close }])];
                      periods[periodIndex + 1] = { ...period, open: event.target.value };
                      return { ...current, [day]: { ...value, periods } };
                    })} />
                    <Input type="time" value={period.close} disabled={!canManage || value.closed} onChange={(event) => setHours((current) => {
                      const periods = [...(value.periods ?? [{ open: value.open, close: value.close }])];
                      periods[periodIndex + 1] = { ...period, close: event.target.value };
                      return { ...current, [day]: { ...value, periods } };
                    })} />
                  </div>
                ))}
                {canManage && !value.closed ? (
                  <Button type="button" variant="outline" className="md:col-span-4" onClick={() => setHours((current) => ({
                    ...current,
                    [day]: { ...value, periods: [...(value.periods?.length ? value.periods : [{ open: value.open, close: value.close }]), { open: "18:00", close: "22:00" }] },
                  }))}>{t("restaurantBranch.addPeriod")}</Button>
                ) : null}
              </div>
            );
          })}
          <label className="mt-2 flex items-center justify-between gap-4 rounded-xl bg-muted/40 px-3 py-2">
            <span>{t("restaurantSettings.acceptingOrders")}</span>
            <Switch checked={accepting} disabled={!canManage} onCheckedChange={(checked) => { settingsTouched.current = true; setAccepting(checked); }} />
          </label>
          <label className="flex items-center justify-between gap-4 rounded-xl bg-muted/40 px-3 py-2">
            <span>{t("restaurantSettings.onlinePayment")}</span>
            <Switch checked={online} disabled={!canManage} onCheckedChange={(checked) => { settingsTouched.current = true; setOnline(checked); }} />
          </label>
          <p className="text-sm text-muted-foreground">{t("restaurantSettings.onlinePaymentHint")}</p>
        </div>
      ) : null}

      {step === "drivers" ? (
        <div className="grid gap-3">
          <div className="grid gap-2">
            <p className="text-sm font-medium">{t("restaurantBranch.drivers")}</p>
            {(driversQuery.data ?? []).filter((driver) => driver.is_active && branchId && driver.branch_ids?.includes(branchId)).map((driver) => (
              <div key={driver.id} className="grid gap-2 rounded-xl border px-3 py-2 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <span>{driver.name} · {driver.phone} · {driver.active_orders}/{driver.max_active_orders}</span>
                  {canManage ? (
                    <Button type="button" size="sm" variant="outline" onClick={() => { void removeDriver(driver); }}>
                      {t("restaurantBranch.deleteDriver")}
                    </Button>
                  ) : null}
                </div>
                <div className="grid gap-2 md:grid-cols-3">
                  <label className="flex items-center justify-between gap-2">
                    <span>{t("restaurantDrivers.available")}</span>
                    <Switch
                      checked={driverEdits[driver.id]?.available ?? driver.is_available}
                      disabled={!canManage}
                      onCheckedChange={(available) => setDriverEdits((current) => ({ ...current, [driver.id]: { available, maxActive: current[driver.id]?.maxActive ?? String(driver.max_active_orders), maxTrip: current[driver.id]?.maxTrip ?? String(driver.max_orders_per_trip) } }))}
                    />
                  </label>
                  <div className="grid gap-1">
                    <Label>{t("restaurantBranch.maxActive")}</Label>
                    <Input value={driverEdits[driver.id]?.maxActive ?? String(driver.max_active_orders)} disabled={!canManage} onChange={(event) => setDriverEdits((current) => ({ ...current, [driver.id]: { available: current[driver.id]?.available ?? driver.is_available, maxActive: event.target.value, maxTrip: current[driver.id]?.maxTrip ?? String(driver.max_orders_per_trip) } }))} />
                  </div>
                  <div className="grid gap-1">
                    <Label>{t("restaurantBranch.maxTrip")}</Label>
                    <Input value={driverEdits[driver.id]?.maxTrip ?? String(driver.max_orders_per_trip)} disabled={!canManage} onChange={(event) => setDriverEdits((current) => ({ ...current, [driver.id]: { available: current[driver.id]?.available ?? driver.is_available, maxActive: current[driver.id]?.maxActive ?? String(driver.max_active_orders), maxTrip: event.target.value } }))} />
                  </div>
                </div>
              </div>
            ))}
            {pendingDrivers.map((driver, index) => (
              <div key={`${driver.phone}-${index}`} className="flex items-center justify-between gap-3 rounded-xl border px-3 py-2 text-sm">
                <span>{driver.name} · {driver.phone}</span>
                {canManage ? (
                  <Button type="button" size="sm" variant="outline" onClick={() => setPendingDrivers((current) => current.filter((_, itemIndex) => itemIndex !== index))}>
                    {t("restaurantBranch.deleteDriver")}
                  </Button>
                ) : null}
              </div>
            ))}
          </div>
          {canManage ? (
            <div className="grid gap-2 rounded-xl border p-3 md:grid-cols-2">
              <div className="grid gap-1">
                <Label htmlFor="restaurant-branch-driver-name">{t("restaurantBranch.driverName")}</Label>
                <Input id="restaurant-branch-driver-name" value={driverName} onChange={(event) => setDriverName(event.target.value)} />
              </div>
              <div className="grid gap-1 md:col-span-2">
                <Label htmlFor="restaurant-branch-driver-phone">{t("restaurantBranch.driverPhone")}</Label>
                <p className="text-xs text-muted-foreground">{t("restaurantBranch.driverPhoneCountry")}</p>
                <CustomerPhoneInput
                  id="restaurant-branch-driver-phone"
                  phone={driverPhone}
                  region={driverPhoneRegion}
                  onPhoneChange={setDriverPhone}
                  onRegionChange={setDriverRegion}
                />
              </div>
              <div className="grid gap-1">
                <Label htmlFor="restaurant-branch-driver-max-active">{t("restaurantBranch.maxActive")}</Label>
                <Input id="restaurant-branch-driver-max-active" value={driverMaxActive} onChange={(event) => setDriverMaxActive(event.target.value)} />
              </div>
              <div className="grid gap-1">
                <Label htmlFor="restaurant-branch-driver-max-trip">{t("restaurantBranch.maxTrip")}</Label>
                <Input id="restaurant-branch-driver-max-trip" value={driverMaxTrip} onChange={(event) => setDriverMaxTrip(event.target.value)} />
              </div>
              <label className="flex items-center justify-between gap-2 md:col-span-2">
                <span>{t("restaurantDrivers.available")}</span>
                <Switch checked={driverAvailable} onCheckedChange={setDriverAvailable} />
              </label>
              <Button type="button" className="md:col-span-2" disabled={addDriver.isPending} onClick={() => addDriver.mutate()}>
                {addDriver.isPending ? t("restaurantBranch.saving") : t("restaurantBranch.addDriver")}
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}

      {step === "zones" ? (
        <div className="grid gap-3">
          <label className="flex items-center justify-between gap-4 rounded-xl bg-muted/40 px-3 py-2">
            <span>{t("restaurantSettings.delivery")}</span>
            <Switch checked={delivery} disabled={!canManage} onCheckedChange={(checked) => { settingsTouched.current = true; setDelivery(checked); }} />
          </label>
          <RestaurantPlaceSearch
            country={country}
            city={city}
            language={i18n.language.split("-")[0] ?? "en"}
            placeholder={t("restaurantBranch.searchScopedPlace")}
            needsScopeLabel={t("restaurantBranch.searchNeedsScope")}
            loadingLabel={t("restaurantBranch.searchLoading")}
            emptyLabel={t("restaurantBranch.searchEmpty")}
            failedLabel={t("restaurantBranch.searchFailed")}
            disabled={!canManage}
            onPick={(hit) => {
              setPoint({ lat: hit.lat, lng: hit.lng });
              setError(null);
            }}
          />
          <RestaurantMap
            center={point ?? defaultCenter(profile)}
            marker={point}
            zones={zones.map((zone, index) => ({ id: zone.id ?? `draft-${index}`, name: zone.name, coverage: zone.coverage }))}
            draftPoints={draftPoints}
            draftCircle={drawMode === "circle" && point ? { center: point, radius_m: restaurantMetersFromDisplay(Number(radius) || 0, unit) } : null}
            onPick={canManage ? (next) => {
              if (drawMode === "polygon") setDraftPoints((current) => [...current, next]);
              else setPoint(next);
            } : undefined}
          />
          <div className="grid gap-2 md:grid-cols-4">
            <Input value={zoneName} placeholder={t("restaurantOrders.zoneName")} onChange={(event) => setZoneName(event.target.value)} />
            <Input value={zoneFee} placeholder={t("restaurantOrders.zoneFee")} onChange={(event) => setZoneFee(event.target.value)} />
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
          <p className="text-xs text-muted-foreground">
            {drawMode === "circle"
              ? t("restaurantBranch.radiusHint", { unit: unit === "imperial" ? "mi" : "km" })
              : t("restaurantBranch.polygonHint")}
          </p>
          <p className="text-xs text-muted-foreground">{t("restaurantDeliveryDetails.zonePriorityHint")}</p>
          {canManage ? <Button type="button" variant="outline" onClick={addZone}>{t("restaurantBranch.addZone")}</Button> : null}
          <div className="grid gap-2">
            {zones.map((zone, index) => (
              <div key={`${zone.id ?? "new"}-${index}`} className="grid gap-2 rounded-xl border px-3 py-2 md:grid-cols-[1fr_8rem_8rem_auto]">
                <Input value={zone.name} disabled={!canManage} onChange={(event) => {
                  zonesDirty.current = true;
                  setZones((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, name: event.target.value } : item));
                }} />
                <Input value={zone.fee} disabled={!canManage} onChange={(event) => {
                  zonesDirty.current = true;
                  setZones((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, fee: event.target.value } : item));
                }} />
                <Input
                  value={zone.priority}
                  disabled={!canManage}
                  inputMode="numeric"
                  aria-label={t("restaurantDeliveryDetails.zonePriority")}
                  onChange={(event) => {
                    zonesDirty.current = true;
                    setZones((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, priority: event.target.value } : item));
                  }}
                />
                {canManage ? (
                  <Button type="button" variant="outline" onClick={() => {
                    zonesDirty.current = true;
                    setZones((current) => current.filter((_, itemIndex) => itemIndex !== index));
                  }}>
                    {t("restaurantBranch.removeZone")}
                  </Button>
                ) : null}
                <p className="text-sm text-muted-foreground md:col-span-4">
                  {currency || t("restaurantDeliveryDetails.currencyUnset")}
                  {zone.coverage?.kind === "circle" ? ` · ${restaurantDisplayDistance(zone.coverage.radius_m, unit).value} ${restaurantDisplayDistance(zone.coverage.radius_m, unit).unit}` : ""}
                  {" · "}
                  {t("restaurantDeliveryDetails.zonePriorityValue", { priority: parseRestaurantZonePriority(zone.priority) ?? zone.priority })}
                </p>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {step === "dispatch" ? (
        <div className="grid gap-3">
          <p className="text-sm font-medium">{t("restaurantBranch.dispatchTitle")}</p>
          <label className="flex items-center justify-between gap-4 rounded-xl bg-muted/40 px-3 py-2">
            <span>{t("restaurantDrivers.enableAutomatic")}</span>
            <Switch checked={automatic} disabled={!canManage} onCheckedChange={setAutomatic} />
          </label>
          <div className="grid gap-3 md:grid-cols-3">
            <div className="grid gap-1">
              <Label htmlFor="restaurant-dispatch-target">{t("restaurantDrivers.targetOrders")}</Label>
              <Input id="restaurant-dispatch-target" value={targetOrders} disabled={!canManage} onChange={(event) => setTargetOrders(event.target.value)} />
            </div>
            <div className="grid gap-1">
              <Label htmlFor="restaurant-dispatch-max">{t("restaurantDrivers.tripMaxOrders")}</Label>
              <Input id="restaurant-dispatch-max" value={maxTrip} disabled={!canManage} onChange={(event) => setMaxTrip(event.target.value)} />
            </div>
            <div className="grid gap-1">
              <Label htmlFor="restaurant-dispatch-wait">{t("restaurantDrivers.maxWait")}</Label>
              <Input id="restaurant-dispatch-wait" value={waitMinutes} disabled={!canManage} onChange={(event) => setWaitMinutes(event.target.value)} />
            </div>
          </div>
          <select className="h-10 rounded-md border bg-background px-3" value={strategy} disabled={!canManage} onChange={(event) => setStrategy(event.target.value === "round_robin" || event.target.value === "quota" ? event.target.value : "manual")}>
            <option value="manual">{t("restaurantDrivers.strategies.manual")}</option>
            <option value="round_robin">{t("restaurantDrivers.strategies.round_robin")}</option>
            <option value="quota">{t("restaurantDrivers.strategies.quota")}</option>
          </select>
        </div>
      ) : null}

      {step === "review" ? (
        <div className="grid gap-2 text-sm">
          <p><strong>{name}</strong> · {[address, city, country].filter(Boolean).join(", ")}</p>
          <p>{timezone} · {point ? `${point.lat.toFixed(5)}, ${point.lng.toFixed(5)}` : t("restaurantBranch.locationRequired")}</p>
          <p>{t("restaurantBranch.reviewHours", { count: RESTAURANT_WEEKDAYS.filter((day) => hours[day] && !hours[day]?.closed).length })}</p>
          <p>{currency || t("restaurantDeliveryDetails.currencyUnset")} · {timezone}</p>
          <p>{t("restaurantBranch.reviewDelivery", { drivers: driverIds.length + pendingDrivers.length, zones: zones.length })}</p>
          <label className="flex items-center justify-between gap-4 rounded-xl bg-muted/40 px-3 py-2">
            <span>{t("restaurantSettings.onlinePayment")}</span>
            <Switch checked={online} disabled={!canManage} onCheckedChange={(checked) => { settingsTouched.current = true; setOnline(checked); }} />
          </label>
          <p className="text-sm text-muted-foreground">{t("restaurantSettings.onlinePaymentHint")}</p>
        </div>
      ) : null}

      <div className="flex flex-wrap gap-2">
        {step !== "details" ? <Button type="button" variant="outline" onClick={() => setStep(STEPS[Math.max(0, STEPS.indexOf(step) - 1)])}>{t("restaurantBranch.back")}</Button> : null}
        {step !== "review" ? <Button type="button" disabled={creatingBranch} onClick={() => {
          const nextStep = STEPS[Math.min(STEPS.length - 1, STEPS.indexOf(step) + 1)];
          if (step === "details") {
            void advanceFromDetails(nextStep);
            return;
          }
          if (step === "hours" && !restaurantHoursAreValid(hours)) {
            setError(t("restaurantSettings.invalidHours"));
            return;
          }
          setError(null);
          setStep(nextStep);
        }}>{creatingBranch ? t("restaurantBranch.saving") : t("restaurantBranch.next")}</Button> : null}
        {canManage && (step === "review" || profile || persistedBranchId) ? (
          <Button type="button" disabled={save.isPending} onClick={() => save.mutate()}>{save.isPending ? t("restaurantBranch.saving") : t("restaurantBranch.save")}</Button>
        ) : null}
        {canManage ? <Button type="button" variant="outline" onClick={() => {
          localStorage.setItem(draftKey(companyId, branchId), JSON.stringify({ name, country, city, address, phone, timezone, currency, point, hours }));
          toast({ title: t("restaurantBranch.draftSaved") });
        }}>{t("restaurantBranch.saveDraft")}</Button> : null}
        {onCancel ? <Button type="button" variant="ghost" onClick={onCancel}>{t("restaurantBranch.cancel")}</Button> : null}
      </div>
    </section>
  );
}
