import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Link, useLocation } from "wouter";
import { Instagram, MessageCircle, MessagesSquare } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { DashboardCard } from "@/components/dashboard/ui";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/context/auth-context";
import { useCompanyPermissionAuth } from "@/hooks/billing/use-company-permission-auth";
import { useCompanyResourceOccupancy } from "@/hooks/billing/use-company-resource-occupancy";
import { useToast } from "@/hooks/use-toast";
import { occupancyAllowsCreate, occupancyDisplayUsed } from "@/lib/billing/company-resource-limits";
import { RestaurantBranchWorkspace } from "./restaurant-branch-workspace";
import { RestaurantDeliveryDashboard } from "./restaurant-delivery-dashboard";
import { RestaurantDeliveryDetails } from "./restaurant-delivery-details";
import { RestaurantNotificationsPage } from "./restaurant-notifications-page";
import { registrationSuccessLoginUrl } from "@/lib/platform/registration-success-url";
import { supabase } from "@/lib/supabase";
import { RestaurantPageFrame } from "./restaurant-ui";
import { ModuleOnlinePaymentSetting } from "@/components/payments/module-online-payment-setting";
import {
  emptyRestaurantDay,
  readRestaurantHours,
  restaurantHoursAreValid,
  RESTAURANT_CONTENT_LANGUAGES,
  RESTAURANT_SETTINGS_MANAGE,
  RESTAURANT_WEEKDAYS,
  isRestaurantNotificationsLocation,
  restaurantSettingsTabHref,
  type RestaurantBranchSettingsRow,
  type RestaurantHours,
  type RestaurantSettingsRow,
} from "@/lib/restaurants/restaurant-settings";
import {
  isRestaurantBranchMode,
  readRestaurantChannelOrderingRows,
  RESTAURANT_BRANCH_MODES,
  RESTAURANT_SOCIAL_CHANNEL_KEYS,
  restaurantChannelOrderingDraft,
  restaurantChannelOrderingErrorCode,
  restaurantChannelOrderingSaveArgs,
  validateRestaurantChannelOrdering,
  type RestaurantChannelOrderingRow,
} from "@/lib/restaurants/restaurant-social-ordering";
import { restaurantRpcRows } from "@/lib/restaurants/restaurant-menu";
import { RESTAURANT_DELIVERY_ASSIGN, restaurantOpsErrorKey } from "@/lib/restaurants/restaurant-phase7";
import { parseRestaurantZonePriority, type RestaurantDeliveryZoneRow } from "@/lib/restaurants/restaurant-ordering";
import {
  RESTAURANT_ORDERS_MANAGE,
  RESTAURANT_ORDERS_VIEW,
  restaurantMoneyFromMinor,
  restaurantMoneyFromMinorNumber,
  restaurantMoneyToMinor,
} from "@/lib/restaurants/restaurant-ordering-money";

type BranchRow = {
  id: string;
  name: string;
  timezone: string;
  latitude: number | null;
  longitude: number | null;
};

const SETTINGS_KEY = "restaurant-settings";

export function RestaurantSettingsPage() {
  const { t, i18n } = useTranslation("common");
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { company, isSuperAdmin } = useAuth();
  const companyId = company?.id ?? null;
  const companyPortalUrl = registrationSuccessLoginUrl(company?.subdomain) ?? null;
  const [branchModalOpen, setBranchModalOpen] = useState(false);
  const [location, setLocation] = useLocation();
  const [settingsTab, setSettingsTab] = useState(() =>
    isRestaurantNotificationsLocation(location) ? "notifications" : "activity",
  );
  useEffect(() => {
    if (isRestaurantNotificationsLocation(location)) {
      setSettingsTab("notifications");
      return;
    }
    setSettingsTab((current) => (current === "notifications" ? "activity" : current));
  }, [location]);
  const occupancyQuery = useCompanyResourceOccupancy(companyId);
  const branchOccupancy = occupancyQuery.data?.branches ?? null;
  const canAddBranch = occupancyQuery.isLoading ? false : isSuperAdmin || occupancyAllowsCreate(branchOccupancy);
  const branchUsed = branchOccupancy ? occupancyDisplayUsed(branchOccupancy) : null;
  const branchMax = branchOccupancy?.max_allowed ?? null;
  const branchOverLimit = Boolean(branchOccupancy?.is_over_limit);
  const { hasCompanyPermission, isReady } = useCompanyPermissionAuth();
  const canView = hasCompanyPermission("restaurant.settings.view") || hasCompanyPermission(RESTAURANT_SETTINGS_MANAGE);
  const canManage = hasCompanyPermission(RESTAURANT_SETTINGS_MANAGE);
  const canViewZones = hasCompanyPermission(RESTAURANT_ORDERS_VIEW) || hasCompanyPermission(RESTAURANT_ORDERS_MANAGE);

  const settingsQuery = useQuery({
    queryKey: [SETTINGS_KEY, companyId],
    enabled: Boolean(companyId),
    queryFn: async () => {
      const { data, error } = await supabase
        .from("restaurant_settings")
        .select("company_id, enabled, business_type, default_currency, default_content_language, tax_mode, tax_percent, tax_enabled, service_enabled, service_percent, discount_enabled, discount_type, discount_value, discount_pos_enabled, cart_ttl_minutes, description, ordering_instructions, status")
        .eq("company_id", companyId)
        .maybeSingle();
      if (error) throw new Error(error.message);
      return (data ?? null) as RestaurantSettingsRow | null;
    },
  });

  const branchesQuery = useQuery({
    queryKey: [SETTINGS_KEY, "branches", companyId],
    enabled: Boolean(companyId),
    refetchOnMount: "always",
    retry: 4,
    retryDelay: (attempt) => Math.min(800 * 2 ** attempt, 4_000),
    refetchOnWindowFocus: true,
    queryFn: async () => {
      const { callRestaurantRpc } = await import("./restaurant-ops-shared");
      return restaurantRpcRows<BranchRow>(await callRestaurantRpc("restaurant_accessible_branches"));
    },
  });

  const branchSettingsQuery = useQuery({
    queryKey: [SETTINGS_KEY, "branch-settings", companyId],
    enabled: Boolean(companyId),
    queryFn: async () => {
      const { data, error } = await supabase
        .from("restaurant_branch_settings")
        .select("branch_id, company_id, accepting_orders, hours, delivery_enabled, pickup_enabled, cod_enabled, online_payment_enabled, assignment_strategy")
        .eq("company_id", companyId);
      if (error) throw new Error(error.message);
      return (data ?? []) as RestaurantBranchSettingsRow[];
    },
  });

  const [enabled, setEnabled] = useState(false);
  const [businessType, setBusinessType] = useState<"restaurant" | "cafe">("restaurant");
  const [currency, setCurrency] = useState("");
  const [language, setLanguage] = useState("");
  const [taxEnabled, setTaxEnabled] = useState(false);
  const [taxMode, setTaxMode] = useState("");
  const [taxPercent, setTaxPercent] = useState("0");
  const [serviceEnabled, setServiceEnabled] = useState(false);
  const [servicePercent, setServicePercent] = useState("0");
  const [discountEnabled, setDiscountEnabled] = useState(false);
  const [discountType, setDiscountType] = useState<"percent" | "amount">("percent");
  const [discountValue, setDiscountValue] = useState("0");
  const [discountPosEnabled, setDiscountPosEnabled] = useState(false);
  const [cartTtl, setCartTtl] = useState("");
  const [description, setDescription] = useState("");
  const [instructions, setInstructions] = useState("");

  useEffect(() => {
    const row = settingsQuery.data;
    setEnabled(row?.enabled === true);
    setBusinessType(row?.business_type === "cafe" ? "cafe" : "restaurant");
    setCurrency(row?.default_currency ?? "");
    setLanguage(row?.default_content_language ?? "");
    setTaxEnabled(row?.tax_enabled === true);
    setTaxMode(row?.tax_mode ?? "");
    setTaxPercent(String(row?.tax_percent ?? 0));
    setServiceEnabled(row?.service_enabled === true);
    setServicePercent(String(row?.service_percent ?? 0));
    setDiscountEnabled(row?.discount_enabled === true);
    setDiscountType(row?.discount_type === "amount" ? "amount" : "percent");
    setDiscountValue(String(row?.discount_value ?? 0));
    setDiscountPosEnabled(row?.discount_pos_enabled === true);
    setCartTtl(row?.cart_ttl_minutes == null ? "" : String(row.cart_ttl_minutes));
    setDescription(row?.description ?? "");
    setInstructions(row?.ordering_instructions ?? "");
  }, [settingsQuery.data]);

  const branchSettings = useMemo(() => {
    const map = new Map<string, RestaurantBranchSettingsRow>();
    for (const row of branchSettingsQuery.data ?? []) map.set(row.branch_id, row);
    return map;
  }, [branchSettingsQuery.data]);

  const kitchenSaveRef = useRef<(() => Promise<void>) | null>(null);
  const [kitchenReady, setKitchenReady] = useState(false);
  const onKitchenSaveReady = useCallback((save: (() => Promise<void>) | null, ready: boolean) => {
    kitchenSaveRef.current = save;
    setKitchenReady(ready);
  }, []);

  const saveSettings = useMutation({
    mutationFn: async () => {
      const ttl = cartTtl.trim() ? Number(cartTtl) : null;
      const parsedDiscount = Number(discountValue);
      if (discountEnabled && (!Number.isFinite(parsedDiscount) || parsedDiscount <= 0)) {
        throw new Error("invalid_discount");
      }
      if (discountEnabled && discountType === "percent" && parsedDiscount > 100) {
        throw new Error("invalid_discount");
      }
      const { error } = await supabase.rpc("restaurant_settings_save", {
        p_enabled: enabled,
        p_business_type: businessType,
        p_default_currency: currency.trim() || null,
        p_default_content_language: language || null,
        p_tax_mode: taxEnabled ? taxMode || null : null,
        p_tax_percent: taxEnabled ? Number(taxPercent) : 0,
        p_tax_enabled: taxEnabled,
        p_service_enabled: serviceEnabled,
        p_service_percent: serviceEnabled ? Number(servicePercent) : 0,
        p_cart_ttl_minutes: ttl,
        p_description: description,
        p_ordering_instructions: instructions,
      });
      if (error) throw new Error(error.message);
      const discountSave = await supabase.rpc("restaurant_settings_save_discount", {
        p_discount_enabled: discountEnabled,
        p_discount_type: discountType,
        p_discount_value: discountEnabled ? parsedDiscount : 0,
        p_discount_pos_enabled: discountEnabled && discountPosEnabled,
      });
      if (discountSave.error) throw new Error(discountSave.error.message);
      if (kitchenSaveRef.current) await kitchenSaveRef.current();
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: [SETTINGS_KEY, companyId] });
      toast({ title: t("restaurantSettings.saved") });
    },
    onError: (error: Error) => {
      const key = restaurantOpsErrorKey(error.message);
      toast({ title: t("restaurantSettings.saveFailed"), description: key ? t(key) : error.message, variant: "destructive" });
    },
  });

  if (!companyId) {
    return (
      <RestaurantPageFrame>
        <Alert><AlertDescription>{t("restaurantSettings.companyRequired")}</AlertDescription></Alert>
      </RestaurantPageFrame>
    );
  }
  if (!isReady) {
    return (
      <RestaurantPageFrame>
        <p className="text-sm text-muted-foreground">{t("restaurantOps.loading")}</p>
      </RestaurantPageFrame>
    );
  }
  if (!canView) {
    return (
      <RestaurantPageFrame>
        <Alert variant="destructive"><AlertDescription>{t("restaurantOps.permissionDenied")}</AlertDescription></Alert>
      </RestaurantPageFrame>
    );
  }

  return (
    <RestaurantPageFrame>
    <DashboardCard className="overflow-hidden">
      <div className="border-b border-border/60 p-5">
        <h2 className="text-sm font-semibold">{t("restaurantSettings.title")}</h2>
        <p className="mt-1 text-xs text-muted-foreground">{t("restaurantSettings.subtitle")}</p>
      </div>
      <div className="space-y-4 p-5">
        <ModuleOnlinePaymentSetting module="restaurant" />
      {settingsQuery.error ? (
        <Alert variant="destructive"><AlertDescription>{settingsQuery.error.message}</AlertDescription></Alert>
      ) : null}

      <Tabs
        value={settingsTab}
        onValueChange={(value) => {
          setSettingsTab(value);
          const next = restaurantSettingsTabHref(location, value);
          if (location !== next) setLocation(next);
        }}
        dir={i18n.dir()}
      >
        <TabsList className={`mb-5 grid h-auto w-full grid-cols-2 gap-2 rounded-2xl bg-muted/50 p-1.5 ${canViewZones ? "md:grid-cols-5" : "md:grid-cols-4"}`}>
          <TabsTrigger className="rounded-xl data-[state=active]:bg-background data-[state=active]:shadow-sm" value="activity">{t("restaurantSettings.tabs.activity")}</TabsTrigger>
          <TabsTrigger className="rounded-xl data-[state=active]:bg-background data-[state=active]:shadow-sm" value="branches">{t("restaurantSettings.tabs.branches")}</TabsTrigger>
          <TabsTrigger className="rounded-xl data-[state=active]:bg-background data-[state=active]:shadow-sm" value="channels">{t("restaurantSettings.tabs.channels")}</TabsTrigger>
          {canViewZones ? <TabsTrigger className="rounded-xl data-[state=active]:bg-background data-[state=active]:shadow-sm" value="delivery">{t("restaurantSettings.tabs.delivery")}</TabsTrigger> : null}
          <TabsTrigger className="rounded-xl data-[state=active]:bg-background data-[state=active]:shadow-sm" value="notifications">{t("restaurantSettings.tabs.notifications")}</TabsTrigger>
        </TabsList>
        <TabsContent value="activity" className="grid gap-4">
      <section className="grid gap-4 rounded-2xl border border-border/60 bg-card p-4">
        <div>
          <h3 className="text-sm font-semibold">{t("restaurantSettings.activityIdentity")}</h3>
          <p className="mt-1 text-xs text-muted-foreground">{t("restaurantSettings.activityIdentityHint")}</p>
        </div>
        <div className="flex items-center justify-between gap-4 rounded-xl bg-muted/40 px-3 py-3">
          <Label htmlFor="restaurant-enabled">{t("restaurantSettings.enabled")}</Label>
          <Switch id="restaurant-enabled" checked={enabled} disabled={!canManage} onCheckedChange={setEnabled} />
        </div>
        <div className="grid gap-3 md:grid-cols-2">
          <div className="grid gap-2">
            <Label htmlFor="restaurant-type">{t("restaurantSettings.businessType")}</Label>
            <select
              id="restaurant-type"
              className="h-10 rounded-md border bg-background px-3"
              value={businessType}
              disabled={!canManage}
              onChange={(event) => setBusinessType(event.target.value === "cafe" ? "cafe" : "restaurant")}
            >
              <option value="restaurant">{t("restaurantSettings.restaurant")}</option>
              <option value="cafe">{t("restaurantSettings.cafe")}</option>
            </select>
          </div>
          <div className="grid gap-2">
            <Label htmlFor="restaurant-language">{t("restaurantSettings.contentLanguage")}</Label>
            <select
              id="restaurant-language"
              className="h-10 rounded-md border bg-background px-3"
              value={language}
              disabled={!canManage}
              onChange={(event) => setLanguage(event.target.value)}
            >
              <option value="">{t("restaurantSettings.languageUnset")}</option>
              {RESTAURANT_CONTENT_LANGUAGES.map((code) => (
                <option key={code} value={code}>{t(`restaurantSettings.languages.${code}`)}</option>
              ))}
            </select>
          </div>
        </div>
      </section>
      <section className="grid gap-4 rounded-2xl border border-border/60 bg-card p-4">
        <div>
          <h3 className="text-sm font-semibold">{t("restaurantSettings.feesTitle")}</h3>
          <p className="mt-1 text-xs text-muted-foreground">{t("restaurantSettings.feesHint")}</p>
        </div>
        <div className="grid gap-4 lg:grid-cols-3">
          <div className="grid gap-3 rounded-xl border border-border/50 p-3">
            <div className="flex items-center justify-between gap-4">
              <Label htmlFor="restaurant-tax-enabled">{t("restaurantSettings.taxEnabled")}</Label>
              <Switch id="restaurant-tax-enabled" checked={taxEnabled} disabled={!canManage} onCheckedChange={setTaxEnabled} />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="restaurant-tax-mode">{t("restaurantSettings.taxMode")}</Label>
              <select
                id="restaurant-tax-mode"
                className="h-10 rounded-md border bg-background px-3"
                value={taxMode}
                disabled={!canManage || !taxEnabled}
                onChange={(event) => setTaxMode(event.target.value)}
              >
                <option value="">{t("restaurantSettings.taxModeUnset")}</option>
                <option value="inclusive">{t("restaurantSettings.taxInclusive")}</option>
                <option value="exclusive">{t("restaurantSettings.taxExclusive")}</option>
              </select>
            </div>
            <div className="grid gap-2">
              <Label htmlFor="restaurant-tax">{t("restaurantSettings.taxPercent")}</Label>
              <Input id="restaurant-tax" value={taxPercent} disabled={!canManage || !taxEnabled} onChange={(event) => setTaxPercent(event.target.value)} />
            </div>
          </div>
          <div className="grid gap-3 rounded-xl border border-border/50 p-3">
            <div className="flex items-center justify-between gap-4">
              <Label htmlFor="restaurant-service-enabled">{t("restaurantSettings.serviceEnabled")}</Label>
              <Switch id="restaurant-service-enabled" checked={serviceEnabled} disabled={!canManage} onCheckedChange={setServiceEnabled} />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="restaurant-service">{t("restaurantSettings.servicePercent")}</Label>
              <Input id="restaurant-service" value={servicePercent} disabled={!canManage || !serviceEnabled} onChange={(event) => setServicePercent(event.target.value)} />
            </div>
            <p className="text-xs text-muted-foreground">{t("restaurantSettings.serviceHint")}</p>
          </div>
          <div className="grid gap-3 rounded-xl border border-border/50 p-3">
            <div className="flex items-center justify-between gap-4">
              <Label htmlFor="restaurant-discount-enabled">{t("restaurantSettings.discountEnabled")}</Label>
              <Switch id="restaurant-discount-enabled" checked={discountEnabled} disabled={!canManage} onCheckedChange={setDiscountEnabled} />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="restaurant-discount-type">{t("restaurantSettings.discountType")}</Label>
              <select
                id="restaurant-discount-type"
                className="h-10 rounded-md border bg-background px-3"
                value={discountType}
                disabled={!canManage || !discountEnabled}
                onChange={(event) => setDiscountType(event.target.value === "amount" ? "amount" : "percent")}
              >
                <option value="percent">{t("restaurantSettings.discountPercent")}</option>
                <option value="amount">{t("restaurantSettings.discountAmount")}</option>
              </select>
            </div>
            <div className="grid gap-2">
              <Label htmlFor="restaurant-discount-value">{t("restaurantSettings.discountValue")}</Label>
              <Input id="restaurant-discount-value" value={discountValue} disabled={!canManage || !discountEnabled} onChange={(event) => setDiscountValue(event.target.value)} />
            </div>
            <div className="flex items-center justify-between gap-4">
              <Label htmlFor="restaurant-discount-pos">{t("restaurantSettings.discountPosEnabled")}</Label>
              <Switch id="restaurant-discount-pos" checked={discountPosEnabled} disabled={!canManage || !discountEnabled} onCheckedChange={setDiscountPosEnabled} />
            </div>
            <p className="text-xs text-muted-foreground">{t("restaurantSettings.discountHint")}</p>
          </div>
        </div>
      </section>
      <section className="grid gap-4 rounded-2xl border border-border/60 bg-card p-4">
        <div className="grid gap-2">
          <Label htmlFor="restaurant-ttl">{t("restaurantSettings.cartTtl")}</Label>
          <Input id="restaurant-ttl" type="number" min={1} max={60} value={cartTtl} disabled={!canManage} onChange={(event) => setCartTtl(event.target.value)} />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="restaurant-description">{t("restaurantSettings.description")}</Label>
          <Textarea id="restaurant-description" value={description} disabled={!canManage} onChange={(event) => setDescription(event.target.value)} />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="restaurant-instructions">{t("restaurantSettings.orderingInstructions")}</Label>
          <Textarea id="restaurant-instructions" value={instructions} disabled={!canManage} onChange={(event) => setInstructions(event.target.value)} />
        </div>
        {!canManage ? (
          <p className="text-sm text-muted-foreground">{t("restaurantSettings.readOnly")}</p>
        ) : null}
      </section>

      <KitchenSettingsSection
        companyId={companyId}
        canManage={canManage}
        onSaveReady={onKitchenSaveReady}
      />
      {canManage ? (
        <Button type="button" disabled={saveSettings.isPending || !kitchenReady} onClick={() => saveSettings.mutate()}>
          {t("restaurantSettings.save")}
        </Button>
      ) : null}
        </TabsContent>
        <TabsContent value="branches" className="grid gap-4">
        {occupancyQuery.isLoading ? <p className="text-sm text-muted-foreground">{t("restaurantOps.loading")}</p> : null}
        {branchesQuery.error ? (
          <Alert variant="destructive"><AlertDescription>{branchesQuery.error.message === "restaurant_request_timeout" ? t("restaurantBranch.loadFailed") : branchesQuery.error.message}</AlertDescription></Alert>
        ) : null}
        {occupancyQuery.error ? (
          <Alert variant="destructive"><AlertDescription>{occupancyQuery.error.message === "restaurant_request_timeout" ? t("restaurantBranch.loadFailed") : occupancyQuery.error.message}</AlertDescription></Alert>
        ) : null}
        {branchUsed != null ? (
          <p className="text-sm text-muted-foreground">
            {branchMax == null
              ? t("branches.occupancy.unlimitedUsage", { used: branchUsed })
              : t("branches.occupancy.usage", { used: branchUsed, max: branchMax })}
          </p>
        ) : null}
        {canManage && !occupancyQuery.isLoading && !occupancyAllowsCreate(branchOccupancy) ? (
          <p className={`text-sm ${isSuperAdmin ? "text-muted-foreground" : "text-destructive"}`}>
            {isSuperAdmin
              ? t("branches.occupancy.superAdminCanAdd")
              : branchOverLimit
                ? t("branches.occupancy.overLimit")
                : t("branches.occupancy.atLimit", { used: branchUsed ?? 0, max: branchMax ?? 0 })}
          </p>
        ) : null}
        <RestaurantBranchWorkspace
          companyId={companyId}
          canManage={canManage}
          canAddBranch={canAddBranch}
          createOpen={branchModalOpen}
          onCreateOpenChange={setBranchModalOpen}
          seedBranches={branchesQuery.data ?? []}
        />
        </TabsContent>
        <TabsContent value="channels">
      <SocialOrderingSection
        companyId={companyId}
        branches={branchesQuery.data ?? []}
        branchesLoaded={branchesQuery.isSuccess}
        canManage={canManage}
      />
        </TabsContent>
        {canViewZones ? (
          <TabsContent value="delivery" className="grid gap-4">
            <RestaurantDeliveryDetails
              companyId={companyId}
              branches={branchesQuery.data ?? []}
              canManage={hasCompanyPermission(RESTAURANT_ORDERS_MANAGE)}
              onOpenBranches={() => setSettingsTab("branches")}
            />
            <RestaurantDeliveryDashboard
              companyId={companyId}
              branches={branchesQuery.data ?? []}
              canAssign={hasCompanyPermission(RESTAURANT_DELIVERY_ASSIGN)}
            />
          </TabsContent>
        ) : null}
        <TabsContent value="notifications" className="grid gap-4">
          <RestaurantNotificationsPage embedded />
        </TabsContent>
      </Tabs>
      </div>
    </DashboardCard>
    </RestaurantPageFrame>
  );
}

function KitchenSettingsSection({
  companyId,
  canManage,
  onSaveReady,
}: {
  companyId: string;
  canManage: boolean;
  onSaveReady: (save: (() => Promise<void>) | null, ready: boolean) => void;
}) {
  const { t } = useTranslation("common");
  const queryClient = useQueryClient();
  const queryKey = [SETTINGS_KEY, "kitchen", companyId];
  const [reset, setReset] = useState<"daily" | "never">("daily");
  const [target, setTarget] = useState("20");

  const kitchenQuery = useQuery({
    queryKey,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("restaurant_settings")
        .select("sequence_reset, kitchen_target_minutes")
        .eq("company_id", companyId)
        .maybeSingle();
      if (error) throw new Error(error.message);
      return (data ?? null) as { sequence_reset: "daily" | "never"; kitchen_target_minutes: number } | null;
    },
  });

  useEffect(() => {
    setReset(kitchenQuery.data?.sequence_reset === "never" ? "never" : "daily");
    setTarget(String(kitchenQuery.data?.kitchen_target_minutes ?? 20));
  }, [kitchenQuery.data]);

  const validTarget = /^\d+$/.test(target) && Number(target) >= 1 && Number(target) <= 1440;

  useEffect(() => {
    onSaveReady(async () => {
      if (!validTarget) throw new Error(t("restaurantSettings.kitchen.invalidTarget"));
      const { error } = await supabase.rpc("restaurant_pos_settings_save", {
        p_sequence_reset: reset,
        p_kitchen_target_minutes: Number(target),
      });
      if (error) throw new Error(error.message);
      await queryClient.invalidateQueries({ queryKey });
    }, validTarget);
    return () => onSaveReady(null, false);
  }, [onSaveReady, queryClient, queryKey, reset, t, target, validTarget]);

  return (
    <section className="grid gap-4 rounded-lg border p-4">
      <h2 className="text-lg font-semibold">{t("restaurantSettings.kitchen.title")}</h2>
      {kitchenQuery.error ? (
        <Alert variant="destructive"><AlertDescription>{kitchenQuery.error.message}</AlertDescription></Alert>
      ) : null}
      <div className="grid gap-2 md:grid-cols-2">
        <div className="grid gap-2">
          <Label htmlFor="restaurant-kitchen-target">{t("restaurantSettings.kitchen.targetMinutes")}</Label>
          <Input
            id="restaurant-kitchen-target"
            inputMode="numeric"
            value={target}
            disabled={!canManage}
            onChange={(event) => setTarget(event.target.value)}
          />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="restaurant-sequence-reset">{t("restaurantSettings.kitchen.sequenceReset")}</Label>
          <select
            id="restaurant-sequence-reset"
            className="h-10 rounded-md border bg-background px-3"
            value={reset}
            disabled={!canManage}
            onChange={(event) => setReset(event.target.value === "never" ? "never" : "daily")}
          >
            <option value="daily">{t("restaurantSettings.kitchen.daily")}</option>
            <option value="never">{t("restaurantSettings.kitchen.never")}</option>
          </select>
        </div>
      </div>
    </section>
  );
}

function SocialOrderingSection({
  companyId,
  branches,
  branchesLoaded,
  canManage,
}: {
  companyId: string;
  branches: BranchRow[];
  branchesLoaded: boolean;
  canManage: boolean;
}) {
  const { t } = useTranslation("common");
  const queryClient = useQueryClient();
  const queryKey = [SETTINGS_KEY, "channel-ordering", companyId];

  const channelsQuery = useQuery({
    queryKey,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("restaurant_channel_ordering_list");
      if (error) throw new Error(error.message);
      return readRestaurantChannelOrderingRows(data);
    },
  });

  const rows = channelsQuery.data ?? [];
  const channelIcons = {
    whatsapp: MessageCircle,
    messenger: MessagesSquare,
    instagram: Instagram,
  };
  const channelTones = {
    whatsapp: "bg-emerald-50 text-emerald-700",
    messenger: "bg-sky-50 text-sky-700",
    instagram: "bg-rose-50 text-rose-700",
  };

  return (
    <section className="grid gap-5">
      <div className="overflow-hidden rounded-3xl border border-border/60 bg-gradient-to-br from-primary/10 via-card to-card p-5 shadow-sm md:p-6">
        <p className="text-xs font-semibold uppercase tracking-[0.18em] text-primary">{t("restaurantSettings.tabs.channels")}</p>
        <h2 className="mt-2 text-2xl font-semibold tracking-tight">{t("restaurantSettings.socialOrdering.title")}</h2>
        <p className="mt-2 max-w-3xl text-sm leading-6 text-muted-foreground">{t("restaurantSettings.socialOrdering.hint")}</p>
      </div>
      {channelsQuery.isLoading ? (
        <div className="grid gap-4 lg:grid-cols-3">
          {[0, 1, 2].map((item) => <div key={item} className="h-40 animate-pulse rounded-3xl border border-border/60 bg-muted/40" />)}
        </div>
      ) : null}
      {channelsQuery.error ? (
        <Alert variant="destructive">
          <AlertDescription>
            {t("restaurantSettings.socialOrdering.loadFailed")} {channelsQuery.error.message}
          </AlertDescription>
        </Alert>
      ) : null}
      {channelsQuery.isSuccess && rows.length === 0 ? (
        <div className="rounded-3xl border border-dashed border-border/70 bg-card px-6 py-8 text-center">
          <p className="text-base font-semibold">{t("restaurantSettings.socialOrdering.emptyTitle")}</p>
          <p className="mx-auto mt-2 max-w-xl text-sm text-muted-foreground">{t("restaurantSettings.socialOrdering.empty")}</p>
          <Button type="button" className="mt-4" asChild>
            <Link href="~/dashboard/channels">{t("restaurantSettings.socialOrdering.openChannels")}</Link>
          </Button>
        </div>
      ) : null}
      {channelsQuery.isSuccess ? (
        <div className="grid gap-4">
          {RESTAURANT_SOCIAL_CHANNEL_KEYS.map((channelKey) => {
            const channelRows = rows.filter((row) => row.channel_key === channelKey);
            const Icon = channelIcons[channelKey];
            return (
              <section key={channelKey} className="grid gap-3 rounded-3xl border border-border/60 bg-card p-5 shadow-sm">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="flex items-start gap-3">
                    <div className={`rounded-2xl p-2 ${channelTones[channelKey]}`}>
                      <Icon className="size-5" />
                    </div>
                    <div>
                      <h3 className="text-lg font-semibold">{t(`restaurantSettings.socialOrdering.channels.${channelKey}`)}</h3>
                      <p className="mt-1 text-sm text-muted-foreground">{t(`restaurantSettings.socialOrdering.channelHints.${channelKey}`)}</p>
                    </div>
                  </div>
                  <span className={`inline-flex rounded-full px-2.5 py-1 text-xs font-semibold ring-1 ${channelRows.length > 0 ? "bg-emerald-50 text-emerald-800 ring-emerald-200" : "bg-muted text-muted-foreground ring-border"}`}>
                    {channelRows.length > 0 ? t("restaurantSettings.socialOrdering.connected") : t("restaurantSettings.socialOrdering.notConnected")}
                  </span>
                </div>
                {channelRows.length === 0 ? (
                  <p className="text-sm text-muted-foreground">{t("restaurantSettings.socialOrdering.notConnectedHint")}</p>
                ) : channelRows.map((row) => (
                  <ChannelOrderingCard
                    key={row.company_channel_id}
                    row={row}
                    branches={branches}
                    branchesLoaded={branchesLoaded}
                    canManage={canManage}
                    onSaved={async () => {
                      await queryClient.invalidateQueries({ queryKey });
                    }}
                  />
                ))}
              </section>
            );
          })}
        </div>
      ) : null}
    </section>
  );
}

function ChannelOrderingCard({
  row,
  branches,
  branchesLoaded,
  canManage,
  onSaved,
}: {
  row: RestaurantChannelOrderingRow;
  branches: BranchRow[];
  branchesLoaded: boolean;
  canManage: boolean;
  onSaved: () => Promise<void>;
}) {
  const { t } = useTranslation("common");
  const { toast } = useToast();
  const [draft, setDraft] = useState(() => restaurantChannelOrderingDraft(row));

  useEffect(() => {
    setDraft(restaurantChannelOrderingDraft(row));
  }, [row]);

  const problem = validateRestaurantChannelOrdering(draft, branchesLoaded ? branches.map((branch) => branch.id) : null);
  const branchMissing = draft.dedicatedBranchId !== "" && !branches.some((branch) => branch.id === draft.dedicatedBranchId);
  const enabledId = `restaurant-social-enabled-${row.company_channel_id}`;
  const modeId = `restaurant-social-mode-${row.company_channel_id}`;
  const branchId = `restaurant-social-branch-${row.company_channel_id}`;

  const save = useMutation({
    mutationFn: async () => {
      if (problem) throw new Error(problem);
      const { error } = await supabase.rpc(
        "restaurant_channel_ordering_save",
        restaurantChannelOrderingSaveArgs(row.company_channel_id, draft),
      );
      if (error) throw new Error(error.message);
    },
    onSuccess: async () => {
      await onSaved();
      toast({ title: t("restaurantSettings.socialOrdering.saved") });
    },
    onError: (error: Error) => {
      const code = restaurantChannelOrderingErrorCode(error.message);
      toast({
        title: t("restaurantSettings.socialOrdering.saveFailed"),
        description: code ? t(`restaurantSettings.socialOrdering.errors.${code}`) : error.message,
        variant: "destructive",
      });
    },
  });

  return (
    <article className="grid gap-3 rounded-2xl border border-border/60 bg-muted/20 p-4">
      <div>
        <h4 className="font-medium">{row.display_name || t(`restaurantSettings.socialOrdering.channels.${row.channel_key}`)}</h4>
        {row.enabled === null ? (
          <p className="text-sm text-muted-foreground">{t("restaurantSettings.socialOrdering.notConfigured")}</p>
        ) : null}
      </div>
      {row.channel_enabled ? null : (
        <Alert>
          <AlertDescription>{t("restaurantSettings.socialOrdering.channelInactive")}</AlertDescription>
        </Alert>
      )}
      <div className="flex items-center justify-between gap-4 rounded-xl bg-background px-3 py-3">
        <div>
          <Label htmlFor={enabledId}>{t("restaurantSettings.socialOrdering.enable")}</Label>
          <p className="mt-1 text-xs text-muted-foreground">{t("restaurantSettings.socialOrdering.enableHint")}</p>
        </div>
        <Switch
          id={enabledId}
          checked={draft.enabled}
          disabled={!canManage}
          onCheckedChange={(enabled) => setDraft((current) => ({ ...current, enabled }))}
        />
      </div>
      <div className="grid gap-2">
        <Label htmlFor={modeId}>{t("restaurantSettings.socialOrdering.branchMode")}</Label>
        <div className="grid gap-2 md:grid-cols-2">
          {RESTAURANT_BRANCH_MODES.map((mode) => (
            <button
              key={mode}
              type="button"
              disabled={!canManage}
              onClick={() => setDraft((current) => ({ ...current, branchMode: mode }))}
              className={`rounded-2xl border px-3 py-3 text-start ${draft.branchMode === mode ? "border-primary bg-primary/5" : "border-border/60 bg-background"}`}
            >
              <p className="text-sm font-semibold">{t(`restaurantSettings.socialOrdering.${mode}`)}</p>
              <p className="mt-1 text-xs text-muted-foreground">{t(`restaurantSettings.socialOrdering.${mode}Hint`)}</p>
            </button>
          ))}
        </div>
        <select
          id={modeId}
          className="sr-only"
          value={draft.branchMode}
          disabled={!canManage}
          onChange={(event) => {
            const branchMode = event.target.value;
            if (!isRestaurantBranchMode(branchMode)) return;
            setDraft((current) => ({ ...current, branchMode }));
          }}
        >
          {RESTAURANT_BRANCH_MODES.map((mode) => (
            <option key={mode} value={mode}>{t(`restaurantSettings.socialOrdering.${mode}`)}</option>
          ))}
        </select>
      </div>
      {draft.branchMode === "dedicated" ? (
        <div className="grid gap-2">
          <Label htmlFor={branchId}>{t("restaurantSettings.socialOrdering.branch")}</Label>
          <select
            id={branchId}
            className="h-10 rounded-md border bg-background px-3"
            value={draft.dedicatedBranchId}
            disabled={!canManage}
            onChange={(event) => setDraft((current) => ({ ...current, dedicatedBranchId: event.target.value }))}
          >
            <option value="">{t("restaurantSettings.socialOrdering.chooseBranch")}</option>
            {branchMissing ? (
              <option value={draft.dedicatedBranchId}>{t("restaurantSettings.socialOrdering.branchUnavailable")}</option>
            ) : null}
            {branches.map((branch) => (
              <option key={branch.id} value={branch.id}>{branch.name}</option>
            ))}
          </select>
        </div>
      ) : null}
      {canManage && problem ? (
        <Alert>
          <AlertDescription>{t(`restaurantSettings.socialOrdering.errors.${problem}`)}</AlertDescription>
        </Alert>
      ) : null}
      {canManage ? (
        <Button type="button" disabled={save.isPending || problem !== null} onClick={() => save.mutate()}>
          {t("restaurantSettings.socialOrdering.save")}
        </Button>
      ) : null}
    </article>
  );
}

function BranchSettingsCard({
  branch,
  settings,
  canManage,
  onSaved,
}: {
  branch: BranchRow;
  settings: RestaurantBranchSettingsRow | null;
  canManage: boolean;
  onSaved: () => Promise<void>;
}) {
  const { t } = useTranslation("common");
  const { toast } = useToast();
  const [accepting, setAccepting] = useState(settings?.accepting_orders === true);
  const [delivery, setDelivery] = useState(settings?.delivery_enabled === true);
  const [pickup, setPickup] = useState(settings?.pickup_enabled === true);
  const [cod, setCod] = useState(settings?.cod_enabled === true);
  const [online, setOnline] = useState(settings?.online_payment_enabled === true);
  const [hours, setHours] = useState<RestaurantHours>(() => readRestaurantHours(settings?.hours));
  const [latitude, setLatitude] = useState(branch.latitude == null ? "" : String(branch.latitude));
  const [longitude, setLongitude] = useState(branch.longitude == null ? "" : String(branch.longitude));

  useEffect(() => {
    setAccepting(settings?.accepting_orders === true);
    setDelivery(settings?.delivery_enabled === true);
    setPickup(settings?.pickup_enabled === true);
    setCod(settings?.cod_enabled === true);
    setOnline(settings?.online_payment_enabled === true);
    setHours(readRestaurantHours(settings?.hours));
    setLatitude(branch.latitude == null ? "" : String(branch.latitude));
    setLongitude(branch.longitude == null ? "" : String(branch.longitude));
  }, [branch.latitude, branch.longitude, settings]);

  const save = useMutation({
    mutationFn: async () => {
      if (!restaurantHoursAreValid(hours)) throw new Error(t("restaurantSettings.invalidHours"));
      const settingsResult = await supabase.rpc("restaurant_branch_settings_save", {
        p_branch_id: branch.id,
        p_accepting_orders: accepting,
        p_hours: hours,
        p_delivery_enabled: delivery,
        p_pickup_enabled: pickup,
        p_cod_enabled: cod,
        p_online_payment_enabled: online,
      });
      if (settingsResult.error) throw new Error(settingsResult.error.message);
      const coordinates = await supabase.rpc("restaurant_branch_coordinates_save", {
        p_branch_id: branch.id,
        p_latitude: latitude.trim() ? Number(latitude) : null,
        p_longitude: longitude.trim() ? Number(longitude) : null,
      });
      if (coordinates.error) throw new Error(coordinates.error.message);
    },
    onSuccess: async () => {
      await onSaved();
      toast({ title: t("restaurantSettings.branchSaved") });
    },
    onError: (error: Error) => {
      const key = restaurantOpsErrorKey(error.message);
      toast({
        title: t("restaurantSettings.saveFailed"),
        description: key ? t(key) : error.message,
        variant: "destructive",
      });
    },
  });

  return (
    <article className="grid gap-4 rounded-2xl border border-border/60 bg-card p-4 shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-base font-semibold">{branch.name}</h3>
          <p className="text-sm text-muted-foreground">{t("restaurantSettings.timezone", { timezone: branch.timezone })}</p>
        </div>
        <span className={`rounded-full px-2.5 py-1 text-xs font-medium ${accepting ? "bg-primary/10 text-primary" : "bg-muted text-muted-foreground"}`}>
          {accepting ? t("restaurantSettings.acceptingOrders") : t("restaurantSettings.notAccepting")}
        </span>
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
      <label className="flex items-center justify-between gap-4 rounded-xl bg-muted/40 px-3 py-2">
        <span>{t("restaurantSettings.acceptingOrders")}</span>
        <Switch checked={accepting} disabled={!canManage} onCheckedChange={setAccepting} />
      </label>
      <label className="flex items-center justify-between gap-4 rounded-xl bg-muted/40 px-3 py-2">
        <span>{t("restaurantSettings.delivery")}</span>
        <Switch checked={delivery} disabled={!canManage} onCheckedChange={setDelivery} />
      </label>
      <label className="flex items-center justify-between gap-4 rounded-xl bg-muted/40 px-3 py-2">
        <span>{t("restaurantSettings.pickup")}</span>
        <Switch checked={pickup} disabled={!canManage} onCheckedChange={setPickup} />
      </label>
      <label className="flex items-center justify-between gap-4 rounded-xl bg-muted/40 px-3 py-2">
        <span>{t("restaurantSettings.cod")}</span>
        <Switch checked={cod} disabled={!canManage} onCheckedChange={setCod} />
      </label>
      <label className="flex items-center justify-between gap-4 rounded-xl bg-muted/40 px-3 py-2 sm:col-span-2">
        <span>{t("restaurantSettings.onlinePayment")}</span>
        <Switch checked={online} disabled={!canManage} onCheckedChange={setOnline} />
      </label>
      </div>
      <p className="text-sm text-muted-foreground">{t("restaurantSettings.onlinePaymentHint")}</p>
      <div className="grid gap-2">
        {RESTAURANT_WEEKDAYS.map((day) => {
          const value = hours[day] ?? emptyRestaurantDay();
          return (
            <div key={day} className="grid gap-2 md:grid-cols-[8rem_1fr_1fr_auto] md:items-center">
              <span>{t(`restaurantSettings.days.${day}`)}</span>
              <Input
                value={value.open}
                disabled={!canManage || value.closed}
                placeholder="09:00"
                onChange={(event) => setHours((current) => ({ ...current, [day]: { ...value, open: event.target.value } }))}
              />
              <Input
                value={value.close}
                disabled={!canManage || value.closed}
                placeholder="22:00"
                onChange={(event) => setHours((current) => ({ ...current, [day]: { ...value, close: event.target.value } }))}
              />
              <label className="flex items-center gap-2 text-sm">
                <Switch
                  checked={value.closed}
                  disabled={!canManage}
                  onCheckedChange={(closed) => setHours((current) => ({ ...current, [day]: { ...value, closed } }))}
                />
                {t("restaurantSettings.closed")}
              </label>
            </div>
          );
        })}
      </div>
      <div className="grid gap-2 md:grid-cols-2">
        <div className="grid gap-2">
          <Label htmlFor={`restaurant-lat-${branch.id}`}>{t("restaurantSettings.latitude")}</Label>
          <Input id={`restaurant-lat-${branch.id}`} value={latitude} disabled={!canManage} onChange={(event) => setLatitude(event.target.value)} />
        </div>
        <div className="grid gap-2">
          <Label htmlFor={`restaurant-lng-${branch.id}`}>{t("restaurantSettings.longitude")}</Label>
          <Input id={`restaurant-lng-${branch.id}`} value={longitude} disabled={!canManage} onChange={(event) => setLongitude(event.target.value)} />
        </div>
      </div>
      {canManage ? (
        <Button type="button" disabled={save.isPending} onClick={() => save.mutate()}>
          {t("restaurantSettings.saveBranch")}
        </Button>
      ) : null}
    </article>
  );
}

function DeliveryZonesSection({
  companyId,
  branches,
}: {
  companyId: string;
  branches: BranchRow[];
}) {
  const { t } = useTranslation("common");
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { hasCompanyPermission } = useCompanyPermissionAuth();
  const canManage = hasCompanyPermission(RESTAURANT_ORDERS_MANAGE);
  const [branchId, setBranchId] = useState(branches[0]?.id ?? "");
  const [zoneEditId, setZoneEditId] = useState<string | null>(null);
  const [zoneName, setZoneName] = useState("");
  const [zoneFee, setZoneFee] = useState("");
  const [zoneActive, setZoneActive] = useState(true);
  const [zoneSort, setZoneSort] = useState("0");
  const [zonePriority, setZonePriority] = useState("0");

  useEffect(() => {
    if (!branchId && branches[0]?.id) setBranchId(branches[0].id);
  }, [branchId, branches]);

  const zonesQuery = useQuery({
    queryKey: [SETTINGS_KEY, companyId, "zones", branchId],
    enabled: Boolean(companyId && branchId),
    queryFn: async () => {
      const { data, error } = await supabase.rpc("restaurant_delivery_zone_list", { p_branch_id: branchId });
      if (error) throw new Error(error.message);
      return restaurantRpcRows<RestaurantDeliveryZoneRow>(data);
    },
  });

  const saveZone = async () => {
    const feeMinor = restaurantMoneyToMinor(zoneFee);
    if (!zoneName.trim() || feeMinor == null || feeMinor < 0) {
      toast({ title: t("restaurantOrders.zoneSaveFailed"), variant: "destructive" });
      return;
    }
    const sortText = zoneSort.trim();
    if (sortText !== "" && !/^\d+$/.test(sortText)) {
      toast({ title: t("restaurantOrders.zoneSaveFailed"), variant: "destructive" });
      return;
    }
    const coveragePriority = parseRestaurantZonePriority(zonePriority);
    if (coveragePriority == null) {
      toast({ title: t("restaurantOrders.zonePriorityInvalid"), variant: "destructive" });
      return;
    }
    const { error } = await supabase.rpc("restaurant_delivery_zone_save", {
      p_id: zoneEditId,
      p_branch_id: branchId,
      p_name: zoneName.trim(),
      p_delivery_fee: restaurantMoneyFromMinorNumber(feeMinor),
      p_is_active: zoneActive,
      p_sort_order: sortText === "" ? 0 : Number(sortText),
      p_coverage_priority: coveragePriority,
    });
    if (error) {
      toast({ title: t("restaurantOrders.zoneSaveFailed"), description: error.message, variant: "destructive" });
      return;
    }
    setZoneEditId(null);
    setZoneName("");
    setZoneFee("");
    setZoneActive(true);
    setZoneSort("0");
    setZonePriority("0");
    toast({ title: t("restaurantOrders.zoneSaved") });
    await queryClient.invalidateQueries({ queryKey: [SETTINGS_KEY, companyId, "zones", branchId] });
  };

  const zones = zonesQuery.data ?? [];

  return (
    <section className="grid gap-4">
      <div>
        <h3 className="text-sm font-semibold">{t("restaurantOrders.zones")}</h3>
        <p className="text-sm text-muted-foreground">{t("restaurantOrders.zonesHint")}</p>
      </div>
      <div className="grid max-w-sm gap-2">
        <Label htmlFor="restaurant-settings-zone-branch">{t("restaurantOrders.branch")}</Label>
        <select
          id="restaurant-settings-zone-branch"
          className="flex h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
          value={branchId}
          onChange={(event) => {
            setBranchId(event.target.value);
            setZoneEditId(null);
          }}
        >
          <option value="">{t("restaurantOrders.chooseBranch")}</option>
          {branches.map((branch) => (
            <option key={branch.id} value={branch.id}>{branch.name}</option>
          ))}
        </select>
      </div>
      {zonesQuery.error ? (
        <Alert variant="destructive"><AlertDescription>{zonesQuery.error.message}</AlertDescription></Alert>
      ) : null}
      {zonesQuery.isSuccess && zones.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("restaurantOrders.zonesEmpty")}</p>
      ) : null}
      <div className="grid gap-2">
        {zones.map((zone) => (
          <div key={zone.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/60 px-3 py-2">
            <div>
              <p className="font-medium">{zone.name}</p>
              <p className="text-sm text-muted-foreground">
                {restaurantMoneyFromMinor(restaurantMoneyToMinor(zone.delivery_fee) ?? 0)}
                {" · "}
                {zone.is_active ? t("restaurantOrders.active") : t("restaurantOrders.inactive")}
                {" · "}
                {t("restaurantOrders.zonePriorityValue", { priority: zone.coverage_priority ?? 0 })}
              </p>
            </div>
            {canManage ? (
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setZoneEditId(zone.id);
                  setZoneName(zone.name);
                  const minor = restaurantMoneyToMinor(zone.delivery_fee);
                  setZoneFee(minor == null ? "" : restaurantMoneyFromMinor(minor));
                  setZoneActive(zone.is_active);
                  setZoneSort(String(zone.sort_order ?? 0));
                  setZonePriority(String(zone.coverage_priority ?? 0));
                }}
              >
                {t("restaurantOrders.editZone")}
              </Button>
            ) : null}
          </div>
        ))}
      </div>
      {canManage && branchId ? (
        <div className="grid gap-3 rounded-xl border border-border/60 p-4">
          <h4 className="font-medium">{zoneEditId ? t("restaurantOrders.editZone") : t("restaurantOrders.newZone")}</h4>
          <div className="grid gap-2 md:grid-cols-2">
            <div className="grid gap-2">
              <Label htmlFor="restaurant-zone-name">{t("restaurantOrders.zoneName")}</Label>
              <Input id="restaurant-zone-name" value={zoneName} onChange={(event) => setZoneName(event.target.value)} />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="restaurant-zone-fee">{t("restaurantOrders.zoneFee")}</Label>
              <Input id="restaurant-zone-fee" value={zoneFee} onChange={(event) => setZoneFee(event.target.value)} />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="restaurant-zone-sort">{t("restaurantOrders.zoneSort")}</Label>
              <Input id="restaurant-zone-sort" value={zoneSort} onChange={(event) => setZoneSort(event.target.value)} />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="restaurant-zone-priority">{t("restaurantOrders.zonePriority")}</Label>
              <Input id="restaurant-zone-priority" inputMode="numeric" value={zonePriority} onChange={(event) => setZonePriority(event.target.value)} />
              <p className="text-xs text-muted-foreground">{t("restaurantOrders.zonePriorityHint")}</p>
            </div>
            <div className="flex items-center justify-between gap-4">
              <Label htmlFor="restaurant-zone-active">{t("restaurantOrders.zoneActive")}</Label>
              <Switch id="restaurant-zone-active" checked={zoneActive} onCheckedChange={setZoneActive} />
            </div>
          </div>
          <Button type="button" onClick={() => void saveZone()}>{t("restaurantOrders.saveZone")}</Button>
        </div>
      ) : null}
    </section>
  );
}

export default RestaurantSettingsPage;
