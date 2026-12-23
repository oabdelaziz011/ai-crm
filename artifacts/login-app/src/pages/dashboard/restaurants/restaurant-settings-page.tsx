import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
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
import { occupancyAllowsCreate } from "@/lib/billing/company-resource-limits";
import { BranchFormDialog } from "@/lib/company/branches/components/branch-form-dialog";
import { useCreateBranch } from "@/lib/company/branches/hooks/use-branches";
import { formatBranchError } from "@/lib/company/branches/hooks";
import type { BranchFormSchema } from "@/lib/company/branches/validators";
import { registrationSuccessLoginUrl } from "@/lib/platform/registration-success-url";
import { supabase } from "@/lib/supabase";
import { RESTAURANT_CURRENCIES, RestaurantPageFrame } from "./restaurant-ui";
import {
  emptyRestaurantDay,
  readRestaurantHours,
  restaurantHoursAreValid,
  RESTAURANT_CONTENT_LANGUAGES,
  RESTAURANT_SETTINGS_MANAGE,
  RESTAURANT_WEEKDAYS,
  type RestaurantBranchSettingsRow,
  type RestaurantHours,
  type RestaurantSettingsRow,
} from "@/lib/restaurants/restaurant-settings";
import {
  isRestaurantBranchMode,
  readRestaurantChannelOrderingRows,
  RESTAURANT_BRANCH_MODES,
  restaurantChannelOrderingDraft,
  restaurantChannelOrderingErrorCode,
  restaurantChannelOrderingSaveArgs,
  validateRestaurantChannelOrdering,
  type RestaurantChannelOrderingRow,
} from "@/lib/restaurants/restaurant-social-ordering";
import { restaurantRpcRows } from "@/lib/restaurants/restaurant-menu";
import { restaurantOpsErrorKey } from "@/lib/restaurants/restaurant-phase7";
import type { RestaurantDeliveryZoneRow } from "@/lib/restaurants/restaurant-ordering";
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
  const { company } = useAuth();
  const companyId = company?.id ?? null;
  const companyPortalUrl = registrationSuccessLoginUrl(company?.subdomain) ?? null;
  const [branchModalOpen, setBranchModalOpen] = useState(false);
  const [branchSaving, setBranchSaving] = useState(false);
  const createBranch = useCreateBranch(companyId);
  const occupancyQuery = useCompanyResourceOccupancy(companyId);
  const canAddBranch = occupancyQuery.isLoading ? false : occupancyAllowsCreate(occupancyQuery.data?.branches ?? null);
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
        .select("company_id, enabled, business_type, default_currency, default_content_language, tax_mode, tax_percent, cart_ttl_minutes, description, ordering_instructions, status")
        .eq("company_id", companyId)
        .maybeSingle();
      if (error) throw new Error(error.message);
      return (data ?? null) as RestaurantSettingsRow | null;
    },
  });

  const branchesQuery = useQuery({
    queryKey: [SETTINGS_KEY, "branches", companyId],
    enabled: Boolean(companyId),
    queryFn: async () => {
      const { data, error } = await supabase.rpc("restaurant_accessible_branches");
      if (error) throw new Error(error.message);
      return restaurantRpcRows<BranchRow>(data);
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
  const [taxMode, setTaxMode] = useState("");
  const [taxPercent, setTaxPercent] = useState("0");
  const [cartTtl, setCartTtl] = useState("");
  const [description, setDescription] = useState("");
  const [instructions, setInstructions] = useState("");

  useEffect(() => {
    const row = settingsQuery.data;
    setEnabled(row?.enabled === true);
    setBusinessType(row?.business_type === "cafe" ? "cafe" : "restaurant");
    setCurrency(row?.default_currency ?? "");
    setLanguage(row?.default_content_language ?? "");
    setTaxMode(row?.tax_mode ?? "");
    setTaxPercent(String(row?.tax_percent ?? 0));
    setCartTtl(row?.cart_ttl_minutes == null ? "" : String(row.cart_ttl_minutes));
    setDescription(row?.description ?? "");
    setInstructions(row?.ordering_instructions ?? "");
  }, [settingsQuery.data]);

  const branchSettings = useMemo(() => {
    const map = new Map<string, RestaurantBranchSettingsRow>();
    for (const row of branchSettingsQuery.data ?? []) map.set(row.branch_id, row);
    return map;
  }, [branchSettingsQuery.data]);

  const saveSettings = useMutation({
    mutationFn: async () => {
      const ttl = cartTtl.trim() ? Number(cartTtl) : null;
      const { error } = await supabase.rpc("restaurant_settings_save", {
        p_enabled: enabled,
        p_business_type: businessType,
        p_default_currency: currency.trim() || null,
        p_default_content_language: language || null,
        p_tax_mode: taxMode || null,
        p_tax_percent: Number(taxPercent),
        p_cart_ttl_minutes: ttl,
        p_description: description,
        p_ordering_instructions: instructions,
      });
      if (error) throw new Error(error.message);
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: [SETTINGS_KEY, companyId] });
      toast({ title: t("restaurantSettings.saved") });
    },
    onError: (error: Error) => {
      toast({ title: t("restaurantSettings.saveFailed"), description: error.message, variant: "destructive" });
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

  const currencyOptions = currency && !(RESTAURANT_CURRENCIES as readonly string[]).includes(currency)
    ? [currency, ...RESTAURANT_CURRENCIES]
    : [...RESTAURANT_CURRENCIES];

  const handleCreateBranch = async (values: BranchFormSchema) => {
    setBranchSaving(true);
    try {
      await createBranch.mutateAsync(values);
      await queryClient.invalidateQueries({ queryKey: [SETTINGS_KEY, "branches", companyId] });
      toast({ title: t("branches.created") });
      setBranchModalOpen(false);
    } catch (submitError) {
      toast({
        variant: "destructive",
        title: t("branches.errors.title"),
        description: formatBranchError(submitError),
      });
    } finally {
      setBranchSaving(false);
    }
  };

  return (
    <RestaurantPageFrame>
    <DashboardCard className="overflow-hidden">
      <div className="border-b border-border/60 p-5">
        <h2 className="text-sm font-semibold">{t("restaurantSettings.title")}</h2>
        <p className="mt-1 text-xs text-muted-foreground">{t("restaurantSettings.subtitle")}</p>
      </div>
      <div className="space-y-4 p-5">
      {settingsQuery.error ? (
        <Alert variant="destructive"><AlertDescription>{settingsQuery.error.message}</AlertDescription></Alert>
      ) : null}

      <Tabs defaultValue="activity" dir={i18n.dir()}>
        <TabsList className="mb-4 flex h-auto w-full flex-wrap justify-start gap-1 bg-transparent p-0">
          <TabsTrigger value="activity">{t("restaurantSettings.tabs.activity")}</TabsTrigger>
          <TabsTrigger value="branches">{t("restaurantSettings.tabs.branches")}</TabsTrigger>
          <TabsTrigger value="channels">{t("restaurantSettings.tabs.channels")}</TabsTrigger>
          {canViewZones ? <TabsTrigger value="delivery">{t("restaurantSettings.tabs.delivery")}</TabsTrigger> : null}
        </TabsList>
        <TabsContent value="activity" className="grid gap-5">
      <section className="grid gap-4">
        <div className="flex items-center justify-between gap-4">
          <Label htmlFor="restaurant-enabled">{t("restaurantSettings.enabled")}</Label>
          <Switch id="restaurant-enabled" checked={enabled} disabled={!canManage} onCheckedChange={setEnabled} />
        </div>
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
        <div className="grid gap-2 md:grid-cols-2">
          <div className="grid gap-2">
            <Label htmlFor="restaurant-currency">{t("restaurantSettings.currency")}</Label>
            <select
              id="restaurant-currency"
              className="h-10 rounded-md border bg-background px-3"
              value={currency}
              disabled={!canManage}
              onChange={(event) => setCurrency(event.target.value)}
            >
              <option value="">{t("restaurantSettings.languageUnset")}</option>
              {currencyOptions.map((code) => (
                <option key={code} value={code}>{code}</option>
              ))}
            </select>
            <p className="text-xs text-muted-foreground">{t("restaurantSettings.currencyHint")}</p>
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
        <div className="grid gap-2 md:grid-cols-3">
          <div className="grid gap-2">
            <Label htmlFor="restaurant-tax-mode">{t("restaurantSettings.taxMode")}</Label>
            <select
              id="restaurant-tax-mode"
              className="h-10 rounded-md border bg-background px-3"
              value={taxMode}
              disabled={!canManage}
              onChange={(event) => setTaxMode(event.target.value)}
            >
              <option value="">{t("restaurantSettings.taxModeUnset")}</option>
              <option value="inclusive">{t("restaurantSettings.taxInclusive")}</option>
              <option value="exclusive">{t("restaurantSettings.taxExclusive")}</option>
            </select>
          </div>
          <div className="grid gap-2">
            <Label htmlFor="restaurant-tax">{t("restaurantSettings.taxPercent")}</Label>
            <Input id="restaurant-tax" value={taxPercent} disabled={!canManage} onChange={(event) => setTaxPercent(event.target.value)} />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="restaurant-ttl">{t("restaurantSettings.cartTtl")}</Label>
            <Input id="restaurant-ttl" value={cartTtl} disabled={!canManage} onChange={(event) => setCartTtl(event.target.value)} />
          </div>
        </div>
        <div className="grid gap-2">
          <Label htmlFor="restaurant-description">{t("restaurantSettings.description")}</Label>
          <Textarea id="restaurant-description" value={description} disabled={!canManage} onChange={(event) => setDescription(event.target.value)} />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="restaurant-instructions">{t("restaurantSettings.orderingInstructions")}</Label>
          <Textarea id="restaurant-instructions" value={instructions} disabled={!canManage} onChange={(event) => setInstructions(event.target.value)} />
        </div>
        {canManage ? (
          <Button type="button" disabled={saveSettings.isPending} onClick={() => saveSettings.mutate()}>
            {t("restaurantSettings.save")}
          </Button>
        ) : (
          <p className="text-sm text-muted-foreground">{t("restaurantSettings.readOnly")}</p>
        )}
      </section>

      <KitchenSettingsSection companyId={companyId} canManage={canManage} />
        </TabsContent>
        <TabsContent value="branches" className="grid gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-muted-foreground">{t("restaurantSettings.branchesHint")}</p>
          {canManage ? (
            <Button
              type="button"
              disabled={!canAddBranch}
              title={!canAddBranch && !occupancyQuery.isLoading ? t("branches.occupancy.overLimit") : undefined}
              onClick={() => setBranchModalOpen(true)}
            >
              {t("restaurantSettings.addBranch")}
            </Button>
          ) : null}
        </div>
        {canManage && !canAddBranch && !occupancyQuery.isLoading ? (
          <p className="text-sm text-destructive">{t("branches.occupancy.overLimit")}</p>
        ) : null}
        {(branchesQuery.data ?? []).map((branch) => (
          <BranchSettingsCard
            key={branch.id}
            branch={branch}
            settings={branchSettings.get(branch.id) ?? null}
            canManage={canManage}
            onSaved={async () => {
              await queryClient.invalidateQueries({ queryKey: [SETTINGS_KEY, "branch-settings", companyId] });
              await queryClient.invalidateQueries({ queryKey: [SETTINGS_KEY, "branches", companyId] });
            }}
          />
        ))}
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
          <TabsContent value="delivery">
            <DeliveryZonesSection companyId={companyId} branches={branchesQuery.data ?? []} />
          </TabsContent>
        ) : null}
      </Tabs>
      </div>
    </DashboardCard>
    <BranchFormDialog
      open={branchModalOpen}
      onClose={() => setBranchModalOpen(false)}
      branch={null}
      onSubmit={handleCreateBranch}
      isSaving={branchSaving}
      companyPortalUrl={companyPortalUrl}
    />
    </RestaurantPageFrame>
  );
}

function KitchenSettingsSection({ companyId, canManage }: { companyId: string; canManage: boolean }) {
  const { t } = useTranslation("common");
  const { toast } = useToast();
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

  const save = useMutation({
    mutationFn: async () => {
      const { error } = await supabase.rpc("restaurant_pos_settings_save", {
        p_sequence_reset: reset,
        p_kitchen_target_minutes: Number(target),
      });
      if (error) throw new Error(error.message);
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey });
      toast({ title: t("restaurantSettings.kitchen.saved") });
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

  const validTarget = /^\d+$/.test(target) && Number(target) >= 1 && Number(target) <= 1440;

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
      {canManage ? (
        <Button type="button" disabled={save.isPending || !validTarget} onClick={() => save.mutate()}>
          {t("restaurantSettings.kitchen.save")}
        </Button>
      ) : null}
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

  return (
    <section className="grid gap-4">
      <h2 className="text-lg font-semibold">{t("restaurantSettings.socialOrdering.title")}</h2>
      <p className="text-sm text-muted-foreground">{t("restaurantSettings.socialOrdering.hint")}</p>
      {channelsQuery.isLoading ? (
        <p className="text-sm text-muted-foreground">{t("restaurantSettings.socialOrdering.loading")}</p>
      ) : null}
      {channelsQuery.error ? (
        <Alert variant="destructive">
          <AlertDescription>
            {t("restaurantSettings.socialOrdering.loadFailed")} {channelsQuery.error.message}
          </AlertDescription>
        </Alert>
      ) : null}
      {channelsQuery.data?.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("restaurantSettings.socialOrdering.empty")}</p>
      ) : null}
      {(channelsQuery.data ?? []).map((row) => (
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
    <article className="grid gap-3 rounded-lg border p-4">
      <div>
        <h3 className="font-medium">{t(`restaurantSettings.socialOrdering.channels.${row.channel_key}`)}</h3>
        {row.display_name ? <p className="text-sm text-muted-foreground">{row.display_name}</p> : null}
        {row.enabled === null ? (
          <p className="text-sm text-muted-foreground">{t("restaurantSettings.socialOrdering.notConfigured")}</p>
        ) : null}
      </div>
      {row.channel_enabled ? null : (
        <Alert>
          <AlertDescription>{t("restaurantSettings.socialOrdering.channelInactive")}</AlertDescription>
        </Alert>
      )}
      <div className="flex items-center justify-between gap-4">
        <Label htmlFor={enabledId}>{t("restaurantSettings.socialOrdering.enable")}</Label>
        <Switch
          id={enabledId}
          checked={draft.enabled}
          disabled={!canManage}
          onCheckedChange={(enabled) => setDraft((current) => ({ ...current, enabled }))}
        />
      </div>
      <div className="grid gap-2">
        <Label htmlFor={modeId}>{t("restaurantSettings.socialOrdering.branchMode")}</Label>
        <select
          id={modeId}
          className="h-10 rounded-md border bg-background px-3"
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
        <p className="text-sm text-muted-foreground">
          {t(`restaurantSettings.socialOrdering.${draft.branchMode}Hint`)}
        </p>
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
    <article className="grid gap-3 rounded-lg border p-4">
      <div>
        <h3 className="font-medium">{branch.name}</h3>
        <p className="text-sm text-muted-foreground">{t("restaurantSettings.timezone", { timezone: branch.timezone })}</p>
      </div>
      <label className="flex items-center justify-between gap-4">
        <span>{t("restaurantSettings.acceptingOrders")}</span>
        <Switch checked={accepting} disabled={!canManage} onCheckedChange={setAccepting} />
      </label>
      <label className="flex items-center justify-between gap-4">
        <span>{t("restaurantSettings.delivery")}</span>
        <Switch checked={delivery} disabled={!canManage} onCheckedChange={setDelivery} />
      </label>
      <label className="flex items-center justify-between gap-4">
        <span>{t("restaurantSettings.pickup")}</span>
        <Switch checked={pickup} disabled={!canManage} onCheckedChange={setPickup} />
      </label>
      <label className="flex items-center justify-between gap-4">
        <span>{t("restaurantSettings.cod")}</span>
        <Switch checked={cod} disabled={!canManage} onCheckedChange={setCod} />
      </label>
      <label className="flex items-center justify-between gap-4">
        <span>{t("restaurantSettings.onlinePayment")}</span>
        <Switch checked={online} disabled={!canManage} onCheckedChange={setOnline} />
      </label>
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
    const { error } = await supabase.rpc("restaurant_delivery_zone_save", {
      p_id: zoneEditId,
      p_branch_id: branchId,
      p_name: zoneName.trim(),
      p_delivery_fee: restaurantMoneyFromMinorNumber(feeMinor),
      p_is_active: zoneActive,
      p_sort_order: sortText === "" ? 0 : Number(sortText),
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
