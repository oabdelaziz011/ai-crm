import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Link } from "wouter";
import { ChevronDown } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { useAuth } from "@/context/auth-context";
import { useCompanyPermissionAuth } from "@/hooks/billing/use-company-permission-auth";
import { useCommercialFeatureLookup } from "@/hooks/billing/use-commercial-feature-lookup";
import { useAuthUser } from "@/hooks/use-rbac";
import { isSettingsRoutePermitted } from "@/lib/settings/settings-permissions";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import { supabase } from "@/lib/supabase";
import { RestaurantPageFrame } from "./restaurant-ui";
import {
  RESTAURANT_CUSTOMER_NOTIFICATION_EVENTS,
  RESTAURANT_CUSTOMER_NOTIFICATION_GROUPS,
  RESTAURANT_CUSTOMER_NOTIFICATION_PURPOSES,
  RESTAURANT_DRIVER_NOTIFICATION_EVENTS,
  RESTAURANT_DRIVER_NOTIFICATION_PURPOSES,
  RESTAURANT_SETTINGS_MANAGE,
  customerNotificationConfigForDisplay,
  customerNotificationEventEnabled,
  customerNotificationEventsForSave,
  customerNotificationTemplatesForSave,
  restaurantCustomerTemplateForEvent,
  driverNotificationEventEnabled,
  type RestaurantCustomerNotificationConfig,
  type RestaurantDriverNotificationConfig,
  type RestaurantSettingsRow,
} from "@/lib/restaurants/restaurant-settings";
import { restaurantOpsErrorKey } from "@/lib/restaurants/restaurant-phase7";
import {
  WHATSAPP_TEMPLATE_LIBRARY_CATEGORIES,
  filterWhatsAppTemplateLibrary,
  listWhatsAppTemplateLibrary,
  previewWhatsAppTemplateLibraryEntry,
  restaurantNotificationLibraryPurposes,
  whatsappTemplateLibraryInternalName,
  whatsappTemplateLibrarySampleValues,
  type WhatsAppTemplateLibraryCategory,
} from "@/lib/notifications/whatsapp-template-library";
import {
  isMetaTemplateActivatable,
  NOTIFICATION_LANGUAGES,
} from "@/lib/notifications/providers/whatsapp/services/whatsapp-notification-language";
import { syncWhatsAppCompanyTemplates } from "@/lib/notifications/providers/whatsapp/services/whatsapp-api-client";
import { WHATSAPP_PURPOSE_TEMPLATE_SPECS } from "@/lib/notifications/providers/whatsapp/templates/whatsapp-purpose-templates";
import { whatsappSettingsTabHref } from "@/lib/channels/whatsapp-settings-tabs";
import {
  fetchRestaurantNotificationProviderStatus,
  reconcileRestaurantNotificationTemplates,
  retryFailedRestaurantNotificationTemplates,
  validateRestaurantNotificationConnection,
} from "@/lib/restaurants/restaurant-notification-api";

const SETTINGS_KEY = "restaurant-settings";
const RESTAURANT_PURPOSES = new Set(restaurantNotificationLibraryPurposes());

function statusToneClass(status: string): string {
  if (status === "APPROVED") return "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300";
  if (status === "PENDING" || status === "IN_APPEAL" || status === "queued") return "bg-amber-500/15 text-amber-800 dark:text-amber-200";
  if (status === "REJECTED" || status === "DISABLED" || status === "failed") return "bg-destructive/10 text-destructive";
  if (status === "PAUSED") return "bg-orange-500/15 text-orange-800 dark:text-orange-200";
  if (status === "connected") return "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300";
  return "bg-muted text-muted-foreground";
}

function StatusChip({ label, status }: { label: string; status: string }) {
  return (
    <span className={cn("inline-flex rounded-md px-1.5 py-0.5 text-[10px] font-semibold", statusToneClass(status))}>
      {label}
    </span>
  );
}

type TemplateRow = {
  purpose_key: string;
  language_code: string;
  meta_template_name: string;
  meta_template_id: string | null;
  meta_status: string;
  last_synced_at: string | null;
  last_error: string | null;
  status_reason: string | null;
};

export function RestaurantNotificationsPage({ embedded = false }: { embedded?: boolean }) {
  const { t, i18n } = useTranslation("common");
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { company } = useAuth();
  const companyId = company?.id ?? null;
  const { hasCompanyPermission } = useCompanyPermissionAuth();
  const canManage = hasCompanyPermission(RESTAURANT_SETTINGS_MANAGE);
  const canView = hasCompanyPermission("restaurant.settings.view") || canManage;
  const { hasPermission, isSuperAdmin } = useAuthUser();
  const { lookup: commercialFeatureEnabled } = useCommercialFeatureLookup();
  const canManageWhatsApp = isSettingsRoutePermitted(
    { id: "whatsapp", permission: "settings.edit", commercialFeatureCode: "whatsapp_channel" },
    hasPermission,
    isSuperAdmin,
    commercialFeatureEnabled,
  );

  const [customerNotifications, setCustomerNotifications] = useState(false);
  const [driverNotifications, setDriverNotifications] = useState(false);
  const [customerEvents, setCustomerEvents] = useState<Record<string, boolean>>({});
  const [customerTemplates, setCustomerTemplates] = useState<Record<string, string>>({});
  const [driverEvents, setDriverEvents] = useState<Record<string, boolean>>({});
  const [driverTemplates, setDriverTemplates] = useState<Record<string, string>>({});
  const [previewLanguage, setPreviewLanguage] = useState<(typeof NOTIFICATION_LANGUAGES)[number]>("en");
  const [libraryQuery, setLibraryQuery] = useState("");
  const [libraryCategory, setLibraryCategory] = useState<WhatsAppTemplateLibraryCategory | "all">("all");
  const [libraryLanguage, setLibraryLanguage] = useState<(typeof NOTIFICATION_LANGUAGES)[number] | "all">("all");
  const [libraryStatus, setLibraryStatus] = useState("all");
  const [selectedLibraryEntry, setSelectedLibraryEntry] = useState<string | null>(null);
  const [expandedPreview, setExpandedPreview] = useState<string | null>(null);
  const [libraryOpen, setLibraryOpen] = useState(true);
  const [loadedCustomerEvents, setLoadedCustomerEvents] = useState<Record<string, boolean>>({});
  const [loadedCustomerTemplates, setLoadedCustomerTemplates] = useState<Record<string, string>>({});
  const [loadedDriverEvents, setLoadedDriverEvents] = useState<Record<string, boolean>>({});
  const [loadedDriverTemplates, setLoadedDriverTemplates] = useState<Record<string, string>>({});
  const [storedCustomerConfig, setStoredCustomerConfig] = useState<RestaurantCustomerNotificationConfig>({});

  const settingsQuery = useQuery({
    queryKey: [SETTINGS_KEY, companyId, "notifications"],
    enabled: Boolean(companyId),
    queryFn: async () => {
      const { data, error } = await supabase
        .from("restaurant_settings")
        .select("company_id, default_content_language, customer_order_notifications_enabled, driver_notifications_enabled, customer_notification_config, driver_notification_config")
        .eq("company_id", companyId)
        .maybeSingle();
      if (error) throw new Error(error.message);
      return (data ?? null) as RestaurantSettingsRow | null;
    },
  });

  const templatesQuery = useQuery({
    queryKey: [SETTINGS_KEY, "whatsapp-templates", companyId],
    enabled: Boolean(companyId),
    refetchInterval: 15_000,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("company_whatsapp_templates")
        .select("purpose_key, language_code, meta_template_name, meta_template_id, meta_status, last_synced_at, last_error, status_reason")
        .eq("company_id", companyId);
      if (error) throw new Error(error.message);
      return (data ?? []) as TemplateRow[];
    },
  });

  const providerQuery = useQuery({
    queryKey: [SETTINGS_KEY, "whatsapp-provider", companyId],
    enabled: Boolean(companyId),
    refetchInterval: 15_000,
    queryFn: async () => {
      try {
        return await fetchRestaurantNotificationProviderStatus();
      } catch {
        const { data, error } = await supabase.rpc("get_company_whatsapp_active_provider", {
          p_company_id: companyId,
        });
        if (error) throw new Error(error.message);
        const activeProvider = data === "meta_cloud" || data === "evolution_api" ? data : "none";
        return {
          companyId: companyId!,
          activeProvider,
          connectionState: activeProvider === "none" ? "missing" as const : "incomplete" as const,
          meta: {
            configured: false,
            connected: false,
            enabled: false,
            hasPhoneNumberId: false,
            hasWabaId: false,
            hasAccessToken: false,
            tokenStatus: "missing",
            lastAuthError: null,
          },
          evolution: {
            configured: false,
            enabled: false,
            connectionState: "missing",
            lastError: null,
          },
          jobs: [],
          embeddedSignup: { serverEnabled: false },
          missingSteps: activeProvider === "none" ? ["no_whatsapp_connection", "active_provider"] : [],
        };
      }
    },
  });

  useEffect(() => {
    const row = settingsQuery.data;
    setCustomerNotifications(row?.customer_order_notifications_enabled === true);
    setDriverNotifications(row?.driver_notifications_enabled === true);
    const customerConfig = customerNotificationConfigForDisplay(row);
    setStoredCustomerConfig(customerConfig);
    const nextCustomerEvents: Record<string, boolean> = {};
    const nextCustomerTemplates: Record<string, string> = {};
    for (const eventKey of RESTAURANT_CUSTOMER_NOTIFICATION_EVENTS) {
      nextCustomerEvents[eventKey] = customerNotificationEventEnabled(customerConfig, eventKey);
      nextCustomerTemplates[eventKey] = restaurantCustomerTemplateForEvent(
        eventKey,
        customerConfig.templates?.[eventKey],
      );
    }
    setCustomerEvents(nextCustomerEvents);
    setCustomerTemplates(nextCustomerTemplates);
    setLoadedCustomerEvents(nextCustomerEvents);
    setLoadedCustomerTemplates(nextCustomerTemplates);
    const driverConfig = (row?.driver_notification_config ?? {}) as RestaurantDriverNotificationConfig;
    const nextDriverEvents: Record<string, boolean> = {};
    const nextDriverTemplates: Record<string, string> = {};
    for (const eventKey of RESTAURANT_DRIVER_NOTIFICATION_EVENTS) {
      nextDriverEvents[eventKey] = driverNotificationEventEnabled(driverConfig, eventKey);
      nextDriverTemplates[eventKey] = driverConfig[eventKey]?.purpose ?? RESTAURANT_DRIVER_NOTIFICATION_PURPOSES[eventKey];
    }
    setDriverEvents(nextDriverEvents);
    setDriverTemplates(nextDriverTemplates);
    setLoadedDriverEvents(nextDriverEvents);
    setLoadedDriverTemplates(nextDriverTemplates);
  }, [settingsQuery.data, settingsQuery.isSuccess]);

  const library = useMemo(() => {
    const replaced = new Set(["restaurant_order_confirmation", "restaurant_customer_pickup_ready"]);
    const preferred = new Set(Object.values(RESTAURANT_CUSTOMER_NOTIFICATION_PURPOSES));
    return listWhatsAppTemplateLibrary(restaurantNotificationLibraryPurposes())
      .filter((entry) => !replaced.has(entry.purpose))
      .sort((left, right) => Number(preferred.has(right.purpose)) - Number(preferred.has(left.purpose)));
  }, []);

  useEffect(() => {
    const language = i18n.language?.toLowerCase().startsWith("ar")
      ? "ar"
      : i18n.language?.toLowerCase().startsWith("de")
        ? "de"
        : "en";
    setPreviewLanguage(language);
    setLibraryLanguage(language);
  }, [i18n.language]);
  const restaurantTemplateRows = (templatesQuery.data ?? []).filter((row) => RESTAURANT_PURPOSES.has(row.purpose_key as never));
  const approvedCount = restaurantTemplateRows.filter((row) => isMetaTemplateActivatable(row.meta_status)).length;
  const pendingCount = restaurantTemplateRows.filter((row) => row.meta_status === "PENDING" || row.meta_status === "IN_APPEAL").length;
  const rejectedCount = restaurantTemplateRows.filter((row) => row.meta_status === "REJECTED").length;
  const providerStatus = providerQuery.data;
  const provider = providerStatus?.activeProvider ?? "none";
  const metaProvider = provider === "meta_cloud";
  const evolutionProvider = provider === "evolution_api";
  const jobs = providerStatus?.jobs ?? [];
  const failedJobCount = jobs.filter((job) => job.state === "failed").length;
  const queuedJobCount = jobs.filter((job) => job.state === "queued" || job.state === "processing").length;
  const requiredPurposes = new Set<string>();
  if (customerNotifications) {
    for (const eventKey of RESTAURANT_CUSTOMER_NOTIFICATION_EVENTS) {
      if (customerEvents[eventKey] !== true) continue;
      const purpose = customerTemplates[eventKey] || RESTAURANT_CUSTOMER_NOTIFICATION_PURPOSES[eventKey];
      if (purpose) requiredPurposes.add(purpose);
    }
  }
  if (driverNotifications) {
    for (const eventKey of RESTAURANT_DRIVER_NOTIFICATION_EVENTS) {
      if (driverEvents[eventKey] !== true) continue;
      requiredPurposes.add(driverTemplates[eventKey] || RESTAURANT_DRIVER_NOTIFICATION_PURPOSES[eventKey]);
    }
  }
  const requiredTemplateCount = requiredPurposes.size * NOTIFICATION_LANGUAGES.length;
  const connectionRequiredCount = metaProvider ? 0 : requiredTemplateCount;
  const notSubmittedCount = restaurantTemplateRows.filter((row) => !row.meta_status || row.meta_status === "NOT_CREATED").length;

  const nextAction = (purpose: string, language: string) => {
    if (evolutionProvider) return t("restaurantNotifications.nextActions.evolution");
    if (!metaProvider) return t("restaurantNotifications.nextActions.connect");
    const job = jobFor(purpose, language);
    if (job?.state === "failed") return t("restaurantNotifications.nextActions.retry");
    if (job?.state === "queued" || job?.state === "processing") return t("restaurantNotifications.nextActions.wait");
    const status = purposeStatus(purpose, language);
    if (status === "APPROVED") return t("restaurantNotifications.nextActions.ready");
    if (status === "PENDING" || status === "IN_APPEAL") return t("restaurantNotifications.nextActions.awaitMeta");
    if (status === "REJECTED" || status === "PAUSED" || status === "DISABLED") return t("restaurantNotifications.nextActions.review");
    return t("restaurantNotifications.nextActions.submit");
  };

  const purposeStatus = (purpose: string, language: string) => {
    const row = (templatesQuery.data ?? []).find((item) =>
      item.purpose_key === purpose && item.language_code.toLowerCase().startsWith(language === "en" ? "en" : language),
    );
    return row?.meta_status ?? "NOT_CREATED";
  };

  const jobFor = (purpose: string, language: string) => jobs.find((job) =>
    job.purpose_key === purpose && job.language_code.toLowerCase().startsWith(language === "en" ? "en" : language),
  );

  const statusLabel = (purpose: string, language: string) => {
    if (evolutionProvider) return t("restaurantNotifications.evolutionTextStatus");
    if (!metaProvider) return t("restaurantNotifications.connectionRequired");
    const job = jobFor(purpose, language);
    if (job?.state === "queued" || job?.state === "processing") return t("restaurantNotifications.lifecycle.queued");
    if (job?.state === "failed") return t("restaurantNotifications.lifecycle.failed");
    const status = purposeStatus(purpose, language);
    return t(`restaurantNotifications.metaStatuses.${status}`, { defaultValue: status });
  };

  const statusKey = (purpose: string, language: string) => {
    if (evolutionProvider) return "evolution";
    if (!metaProvider) return "missing";
    const job = jobFor(purpose, language);
    if (job?.state === "queued" || job?.state === "processing") return "queued";
    if (job?.state === "failed") return "failed";
    return purposeStatus(purpose, language);
  };

  const save = useMutation({
    mutationFn: async () => {
      const customerConfig: RestaurantCustomerNotificationConfig = {
        events: customerNotificationEventsForSave(storedCustomerConfig, customerEvents, loadedCustomerEvents),
        templates: {
          ...customerNotificationTemplatesForSave(storedCustomerConfig, customerTemplates, loadedCustomerTemplates),
          ...Object.fromEntries(
            RESTAURANT_CUSTOMER_NOTIFICATION_EVENTS.map((eventKey) => [
              eventKey,
              restaurantCustomerTemplateForEvent(eventKey, customerTemplates[eventKey]),
            ]),
          ),
        },
      };
      const driverConfig: RestaurantDriverNotificationConfig = Object.fromEntries(
        RESTAURANT_DRIVER_NOTIFICATION_EVENTS.map((eventKey) => [
          eventKey,
          {
            enabled: driverEvents[eventKey] === true,
            purpose: driverTemplates[eventKey] || RESTAURANT_DRIVER_NOTIFICATION_PURPOSES[eventKey],
          },
        ]),
      );
      const notifySave = await supabase.rpc("restaurant_settings_set_customer_notifications", {
        p_enabled: customerNotifications,
      });
      if (notifySave.error) throw new Error(notifySave.error.message);
      const notificationSave = await supabase.rpc("restaurant_settings_save_notification_config", {
        p_customer_enabled: customerNotifications,
        p_customer_config: customerConfig,
        p_driver_enabled: driverNotifications,
        p_driver_config: driverConfig,
      });
      if (notificationSave.error) throw new Error(notificationSave.error.message);
      if (canManage) {
        await reconcileRestaurantNotificationTemplates().catch(() => undefined);
      }
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: [SETTINGS_KEY, companyId, "notifications"] });
      await queryClient.invalidateQueries({ queryKey: [SETTINGS_KEY, "whatsapp-templates", companyId] });
      await queryClient.invalidateQueries({ queryKey: [SETTINGS_KEY, "whatsapp-provider", companyId] });
      toast({
        title: t("restaurantNotifications.saved"),
        description: metaProvider && (customerNotifications || driverNotifications)
          ? t("restaurantNotifications.automaticSubmissionHint")
          : undefined,
      });
    },
    onError: (error: Error) => {
      const key = restaurantOpsErrorKey(error.message);
      toast({ title: t("restaurantNotifications.saveFailed"), description: key ? t(key) : error.message, variant: "destructive" });
    },
  });

  const retryFailed = useMutation({
    mutationFn: async () => {
      if (!canManage) throw new Error(t("restaurantNotifications.forbidden"));
      return retryFailedRestaurantNotificationTemplates();
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: [SETTINGS_KEY, "whatsapp-provider", companyId] });
      await queryClient.invalidateQueries({ queryKey: [SETTINGS_KEY, "whatsapp-templates", companyId] });
      toast({ title: t("restaurantNotifications.retryQueued") });
    },
    onError: (error: Error) => {
      toast({ title: t("restaurantNotifications.submitFailed"), description: error.message, variant: "destructive" });
    },
  });

  const validateConnection = useMutation({
    mutationFn: () => validateRestaurantNotificationConnection(),
    onSuccess: async (result) => {
      await queryClient.invalidateQueries({ queryKey: [SETTINGS_KEY, "whatsapp-provider", companyId] });
      toast({
        title: result.ok ? t("restaurantNotifications.connectionValid") : t("restaurantNotifications.connectionInvalid"),
        description: result.error ? t(`restaurantNotifications.connectionErrors.${result.error}`, { defaultValue: result.error }) : undefined,
        variant: result.ok ? "default" : "destructive",
      });
    },
    onError: (error: Error) => {
      toast({ title: t("restaurantNotifications.connectionInvalid"), description: error.message, variant: "destructive" });
    },
  });

  const syncTemplates = useMutation({
    mutationFn: async () => {
      if (!companyId) throw new Error("company_required");
      if (!metaProvider) throw new Error(t("restaurantNotifications.evolutionNoMetaSubmit"));
      for (const language of NOTIFICATION_LANGUAGES) {
        await syncWhatsAppCompanyTemplates(companyId, {
          languageCode: language === "en" ? "en_US" : language,
        });
      }
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: [SETTINGS_KEY, "whatsapp-templates", companyId] });
      toast({ title: t("restaurantNotifications.synced") });
    },
    onError: (error: Error) => {
      toast({ title: t("restaurantNotifications.syncFailed"), description: error.message, variant: "destructive" });
    },
  });

  if (!companyId) {
    return <Alert><AlertDescription>{t("restaurantSettings.companyRequired")}</AlertDescription></Alert>;
  }
  if (!canView) {
    return <Alert><AlertDescription>{t("restaurantNotifications.forbidden")}</AlertDescription></Alert>;
  }

  const filteredLibrary = filterWhatsAppTemplateLibrary(library, {
    query: libraryQuery,
    category: libraryCategory,
    language: libraryLanguage,
    status: metaProvider ? libraryStatus : "all",
    statusFor: (entry) => purposeStatus(entry.purpose, entry.language),
  });
  const selectedEntry = library.find((entry) => entry.internalName === selectedLibraryEntry) ?? filteredLibrary[0] ?? null;
  const languageBreakdown = NOTIFICATION_LANGUAGES.map((language) => {
    const rows = restaurantTemplateRows.filter((row) => row.language_code.toLowerCase().startsWith(language === "en" ? "en" : language));
    return {
      language,
      approved: rows.filter((row) => row.meta_status === "APPROVED").length,
      pending: rows.filter((row) => row.meta_status === "PENDING" || row.meta_status === "IN_APPEAL").length,
    };
  });

  const applyPreviewLanguage = (language: (typeof NOTIFICATION_LANGUAGES)[number]) => {
    setPreviewLanguage(language);
    setLibraryLanguage(language);
    setSelectedLibraryEntry((current) => {
      const selected = library.find((entry) => entry.internalName === current);
      if (!selected) return current;
      return whatsappTemplateLibraryInternalName(selected.purpose, language);
    });
  };

  const previewLanguageSelect = () => (
    <label className="grid gap-1 text-[11px] text-muted-foreground">
      {t("restaurantNotifications.previewLanguage")}
      <select
        className="h-8 rounded-md border bg-background px-2 text-xs text-foreground"
        value={previewLanguage}
        onChange={(event) => applyPreviewLanguage(event.target.value as (typeof NOTIFICATION_LANGUAGES)[number])}
      >
        {NOTIFICATION_LANGUAGES.map((language) => (
          <option key={language} value={language}>{t(`restaurantSettings.languages.${language}`)}</option>
        ))}
      </select>
    </label>
  );

  const languagePills = (purpose: string) => (
    <div className="flex flex-wrap gap-1">
      {NOTIFICATION_LANGUAGES.map((language) => (
        <button
          key={language}
          type="button"
          aria-pressed={previewLanguage === language}
          onClick={() => applyPreviewLanguage(language)}
          className={cn(
            "rounded-md",
            previewLanguage === language && "ring-2 ring-primary/50 ring-offset-1",
          )}
        >
          <StatusChip
            status={statusKey(purpose, language)}
            label={`${language.toUpperCase()} · ${statusLabel(purpose, language)}`}
          />
        </button>
      ))}
    </div>
  );

  const templatePreview = (
    purpose: string,
    previewKey: string,
    libraryEntry: ReturnType<typeof listWhatsAppTemplateLibrary>[number] | undefined,
  ) => {
    if (!purpose || !libraryEntry) return null;
    const previewText = previewWhatsAppTemplateLibraryEntry(libraryEntry, whatsappTemplateLibrarySampleValues(libraryEntry.purpose));
    return (
      <div className="grid gap-1">
        <p
          className={cn(
            "rounded-md bg-muted/40 px-2.5 py-2 text-xs whitespace-pre-wrap",
          )}
          dir={previewLanguage === "ar" ? "rtl" : "ltr"}
        >
          {previewText}
        </p>
        <button
          type="button"
          className="inline-flex w-fit items-center gap-1 text-[11px] font-medium text-primary"
          onClick={() => setExpandedPreview((current) => current === previewKey ? null : previewKey)}
        >
          <ChevronDown className={cn("size-3.5 transition-transform", expandedPreview === previewKey && "rotate-180")} />
          {expandedPreview === previewKey ? t("restaurantNotifications.hidePreview") : t("restaurantNotifications.showPreview")}
        </button>
      </div>
    );
  };

  const body = (
    <div className="grid gap-3" id="restaurant-notifications-tab">
      {settingsQuery.error ? (
        <Alert variant="destructive"><AlertDescription>{settingsQuery.error.message}</AlertDescription></Alert>
      ) : null}

      <section className="grid gap-3 rounded-xl border border-border/60 bg-card p-3" id="restaurant-notification-overview">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold">{t("restaurantNotifications.overview")}</h3>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {metaProvider
                ? t("restaurantNotifications.metaProviderHint")
                : evolutionProvider
                  ? t("restaurantNotifications.evolutionProviderHint")
                  : t("restaurantNotifications.noProviderHint")}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <StatusChip
              status={metaProvider || evolutionProvider ? "connected" : "missing"}
              label={
                metaProvider
                  ? t("restaurantNotifications.providerMeta")
                  : evolutionProvider
                    ? t("restaurantNotifications.providerEvolution")
                    : t("restaurantNotifications.providerNone")
              }
            />
            <StatusChip
              status={providerStatus?.connectionState === "connected" ? "connected" : "missing"}
              label={t(`restaurantNotifications.connectionStates.${providerStatus?.connectionState ?? "missing"}`)}
            />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2 md:grid-cols-4 xl:grid-cols-7">
          <div className="rounded-lg border border-border/50 bg-muted/30 px-2.5 py-2">
            <p className="text-[11px] text-muted-foreground">{t("restaurantSettings.customerNotificationsSection")}</p>
            <p className={cn("mt-0.5 text-sm font-semibold", customerNotifications ? "text-emerald-700 dark:text-emerald-300" : "text-muted-foreground")}>
              {customerNotifications ? t("restaurantSettings.notificationsOn") : t("restaurantSettings.notificationsOff")}
            </p>
          </div>
          <div className="rounded-lg border border-border/50 bg-muted/30 px-2.5 py-2">
            <p className="text-[11px] text-muted-foreground">{t("restaurantSettings.driverNotificationsSection")}</p>
            <p className={cn("mt-0.5 text-sm font-semibold", driverNotifications ? "text-emerald-700 dark:text-emerald-300" : "text-muted-foreground")}>
              {driverNotifications ? t("restaurantSettings.notificationsOn") : t("restaurantSettings.notificationsOff")}
            </p>
          </div>
          <div className="rounded-lg border border-sky-500/20 bg-sky-500/10 px-2.5 py-2">
            <p className="text-[11px] text-sky-800 dark:text-sky-200">{t("restaurantNotifications.requiredTemplates")}</p>
            <p className="mt-0.5 text-sm font-semibold">{requiredTemplateCount}</p>
          </div>
          <div className="rounded-lg border border-emerald-500/20 bg-emerald-500/10 px-2.5 py-2">
            <p className="text-[11px] text-emerald-800 dark:text-emerald-200">{t("restaurantNotifications.approvedTemplates")}</p>
            <p className="mt-0.5 text-sm font-semibold">{metaProvider ? approvedCount : t("restaurantNotifications.notApplicable")}</p>
          </div>
          <div className="rounded-lg border border-amber-500/20 bg-amber-500/10 px-2.5 py-2">
            <p className="text-[11px] text-amber-800 dark:text-amber-200">{t("restaurantNotifications.pendingApprovals")}</p>
            <p className="mt-0.5 text-sm font-semibold">{metaProvider ? pendingCount : t("restaurantNotifications.notApplicable")}</p>
          </div>
          <div className="rounded-lg border border-destructive/20 bg-destructive/10 px-2.5 py-2">
            <p className="text-[11px] text-destructive">{t("restaurantNotifications.rejectedTemplates")}</p>
            <p className="mt-0.5 text-sm font-semibold">{metaProvider ? rejectedCount : t("restaurantNotifications.notApplicable")}</p>
          </div>
          <div className="rounded-lg border border-border/50 bg-muted/40 px-2.5 py-2">
            <p className="text-[11px] text-muted-foreground">{t("restaurantNotifications.notSubmittedTemplates")}</p>
            <p className="mt-0.5 text-sm font-semibold">{metaProvider ? notSubmittedCount : connectionRequiredCount || t("restaurantNotifications.connectionRequired")}</p>
          </div>
        </div>

        <div className="flex flex-wrap gap-1.5">
          {languageBreakdown.map((row) => (
            <span key={row.language} className="rounded-md border border-border/50 bg-background px-2 py-1 text-[11px]">
              <span className="font-semibold">{t(`restaurantSettings.languages.${row.language}`)}</span>
              {" · "}
              {metaProvider
                ? t("restaurantNotifications.languageBreakdown", { approved: row.approved, pending: row.pending })
                : evolutionProvider
                  ? t("restaurantNotifications.evolutionTextStatus")
                  : t("restaurantNotifications.connectionRequired")}
            </span>
          ))}
        </div>

        <div className="rounded-lg border border-primary/20 bg-primary/5 px-3 py-2">
          <p className="text-xs font-semibold text-primary">{t("restaurantNotifications.approvalTimingTitle")}</p>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{t("restaurantNotifications.approvalTimingBody")}</p>
        </div>

        {!metaProvider ? (
          <details className="rounded-lg border border-border/50 px-3 py-2">
            <summary className="cursor-pointer text-xs font-medium">{t("restaurantNotifications.missingProviderWhy")}</summary>
            <ol className="mt-2 list-decimal space-y-1 ps-5 text-xs text-muted-foreground">
              <li>{t("restaurantNotifications.setupSteps.waba")}</li>
              <li>{t("restaurantNotifications.setupSteps.phone")}</li>
              <li>{t("restaurantNotifications.setupSteps.token")}</li>
              <li>{t("restaurantNotifications.setupSteps.webhook")}</li>
              <li>{t("restaurantNotifications.setupSteps.activeProvider")}</li>
            </ol>
            {providerStatus?.embeddedSignup.serverEnabled ? null : (
              <p className="mt-2 text-xs text-muted-foreground">{t("restaurantNotifications.embeddedSignupUnavailable")}</p>
            )}
            {canManageWhatsApp ? (
              <div className="mt-2 flex flex-wrap gap-3">
                <Link href={whatsappSettingsTabHref("meta")} className="text-sm font-medium text-primary underline-offset-2 hover:underline">
                  {t("restaurantNotifications.connectMeta")}
                </Link>
                <Link href={whatsappSettingsTabHref("evolution")} className="text-sm font-medium text-primary underline-offset-2 hover:underline">
                  {t("restaurantNotifications.connectEvolution")}
                </Link>
              </div>
            ) : (
              <p className="mt-2 text-xs text-muted-foreground">{t("restaurantNotifications.whatsappAdminRequired")}</p>
            )}
          </details>
        ) : null}

        {metaProvider && (customerNotifications || driverNotifications) && (pendingCount > 0 || queuedJobCount > 0) ? (
          <Alert>
            <AlertDescription>{t("restaurantNotifications.automaticSubmissionHint")}</AlertDescription>
          </Alert>
        ) : null}
        {metaProvider && failedJobCount > 0 ? (
          <Alert>
            <AlertDescription>{t("restaurantNotifications.failedSubmissionHint")}</AlertDescription>
          </Alert>
        ) : null}
        {metaProvider ? (
          <p className="text-xs text-muted-foreground">
            {t("restaurantNotifications.approvalOverview", {
              approved: approvedCount,
              pending: pendingCount,
              rejected: rejectedCount,
              failed: failedJobCount,
              queued: queuedJobCount,
            })}
          </p>
        ) : null}

        <div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" variant="outline" disabled={validateConnection.isPending} onClick={() => validateConnection.mutate()}>
            {t("restaurantNotifications.validateConnection")}
          </Button>
          {canManage && metaProvider ? (
            <>
              <Button type="button" size="sm" variant="outline" disabled={syncTemplates.isPending} onClick={() => syncTemplates.mutate()}>
                {t("restaurantNotifications.syncStatus")}
              </Button>
              <Button type="button" size="sm" variant="outline" disabled={retryFailed.isPending || failedJobCount === 0} onClick={() => retryFailed.mutate()}>
                {t("restaurantNotifications.retryFailed")}
              </Button>
            </>
          ) : null}
        </div>
      </section>

      <section className="grid gap-2 rounded-xl border border-border/60 bg-card p-3" id="restaurant-customer-notifications-section">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold">{t("restaurantSettings.customerNotificationsSection")}</h3>
            <p className="mt-0.5 text-xs text-muted-foreground">{t("restaurantSettings.customerNotificationsHint")}</p>
          </div>
          <div className="flex items-center gap-2">
            {previewLanguageSelect()}
            <span className="text-xs font-medium text-muted-foreground">
              {customerNotifications ? t("restaurantSettings.notificationsOn") : t("restaurantSettings.notificationsOff")}
            </span>
            <Switch
              id="restaurant-customer-notifications"
              checked={customerNotifications}
              disabled={!canManage}
              onCheckedChange={setCustomerNotifications}
            />
          </div>
        </div>
        {Object.entries(RESTAURANT_CUSTOMER_NOTIFICATION_GROUPS).map(([groupKey, eventKeys]) => (
          <div key={groupKey} className="grid gap-1.5">
            <h4 className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
              {t(`restaurantNotifications.groups.${groupKey}`)}
            </h4>
            {eventKeys.map((eventKey) => {
              const purpose = customerTemplates[eventKey] || RESTAURANT_CUSTOMER_NOTIFICATION_PURPOSES[eventKey];
              const libraryEntry = library.find((entry) => entry.purpose === purpose && entry.language === previewLanguage);
              const previewKey = `customer:${eventKey}`;
              return (
                <div key={eventKey} className="grid min-w-0 gap-2 rounded-lg border border-border/50 px-2.5 py-2">
                  <div className="flex min-w-0 items-start justify-between gap-3">
                    <div className="min-w-0">
                      <Label htmlFor={`restaurant-customer-event-${eventKey}`}>
                        {t(`restaurantSettings.customerEvents.${eventKey}`)}
                      </Label>
                      <p className="mt-0.5 text-[11px] text-muted-foreground">{t(`restaurantNotifications.customerEventHints.${eventKey}`)}</p>
                    </div>
                    <Switch
                      id={`restaurant-customer-event-${eventKey}`}
                      checked={customerEvents[eventKey] === true}
                      disabled={!canManage || !customerNotifications}
                      onCheckedChange={(checked) => setCustomerEvents((current) => ({ ...current, [eventKey]: checked }))}
                    />
                  </div>
                  <div className="grid gap-2 md:grid-cols-[minmax(0,1fr)_auto] md:items-center">
                    <select
                      className="h-8 w-full min-w-0 rounded-md border bg-background px-2 text-xs text-foreground"
                      disabled={!canManage || !customerNotifications}
                      value={customerTemplates[eventKey] ?? ""}
                      onChange={(event) => setCustomerTemplates((current) => ({ ...current, [eventKey]: event.target.value }))}
                      aria-label={t("restaurantSettings.templateLabel")}
                    >
                      <option value="">{t("restaurantSettings.templateSessionOnly")}</option>
                      {[...new Set([RESTAURANT_CUSTOMER_NOTIFICATION_PURPOSES[eventKey], customerTemplates[eventKey]].filter(Boolean))].map((option) => (
                        <option key={option} value={option}>
                          {WHATSAPP_PURPOSE_TEMPLATE_SPECS[option as keyof typeof WHATSAPP_PURPOSE_TEMPLATE_SPECS]?.description ?? option}
                        </option>
                      ))}
                    </select>
                    {purpose ? languagePills(purpose) : (
                      <p className="text-[11px] text-muted-foreground">{t("restaurantNotifications.sessionPreviewHint")}</p>
                    )}
                  </div>
                  {templatePreview(purpose, previewKey, libraryEntry)}
                </div>
              );
            })}
          </div>
        ))}
      </section>

      <section className="grid gap-2 rounded-xl border border-border/60 bg-card p-3" id="restaurant-driver-notifications-section">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold">{t("restaurantSettings.driverNotificationsSection")}</h3>
            <p className="mt-0.5 text-xs text-muted-foreground">{t("restaurantSettings.driverNotificationsHint")}</p>
          </div>
          <div className="flex items-center gap-2">
            {previewLanguageSelect()}
            <span className="text-xs font-medium text-muted-foreground">
              {driverNotifications ? t("restaurantSettings.notificationsOn") : t("restaurantSettings.notificationsOff")}
            </span>
            <Switch
              id="restaurant-driver-notifications"
              checked={driverNotifications}
              disabled={!canManage}
              onCheckedChange={setDriverNotifications}
            />
          </div>
        </div>
        <p className="text-[11px] text-muted-foreground">{t("restaurantNotifications.driverRequirements")}</p>
        {RESTAURANT_DRIVER_NOTIFICATION_EVENTS.map((eventKey) => {
          const purpose = driverTemplates[eventKey] || RESTAURANT_DRIVER_NOTIFICATION_PURPOSES[eventKey];
          const libraryEntry = library.find((entry) => entry.purpose === purpose && entry.language === previewLanguage);
          const previewKey = `driver:${eventKey}`;
          return (
            <div key={eventKey} className="grid min-w-0 gap-2 rounded-lg border border-border/50 px-2.5 py-2">
              <div className="flex min-w-0 items-start justify-between gap-3">
                <div className="min-w-0">
                  <Label htmlFor={`restaurant-driver-event-${eventKey}`}>
                    {t(`restaurantSettings.driverEvents.${eventKey}`)}
                  </Label>
                  <p className="mt-0.5 text-[11px] text-muted-foreground">{t(`restaurantSettings.driverEventHints.${eventKey}`)}</p>
                </div>
                <Switch
                  id={`restaurant-driver-event-${eventKey}`}
                  checked={driverEvents[eventKey] === true}
                  disabled={!canManage || !driverNotifications}
                  onCheckedChange={(checked) => setDriverEvents((current) => ({ ...current, [eventKey]: checked }))}
                />
              </div>
              <div className="grid gap-2 md:grid-cols-[minmax(0,1fr)_auto] md:items-center">
                <select
                  className="h-8 w-full min-w-0 rounded-md border bg-background px-2 text-xs text-foreground"
                  disabled={!canManage || !driverNotifications}
                  value={purpose}
                  onChange={(event) => setDriverTemplates((current) => ({ ...current, [eventKey]: event.target.value }))}
                  aria-label={t("restaurantSettings.templateLabel")}
                >
                  <option value={RESTAURANT_DRIVER_NOTIFICATION_PURPOSES[eventKey]}>
                    {WHATSAPP_PURPOSE_TEMPLATE_SPECS[RESTAURANT_DRIVER_NOTIFICATION_PURPOSES[eventKey] as keyof typeof WHATSAPP_PURPOSE_TEMPLATE_SPECS].description}
                  </option>
                </select>
                {languagePills(purpose)}
              </div>
              {templatePreview(purpose, previewKey, libraryEntry)}
            </div>
          );
        })}
      </section>

      <section className="grid gap-2 rounded-xl border border-border/60 bg-card p-3" id="restaurant-template-library">
        <button
          type="button"
          className="flex items-center justify-between gap-3 text-start"
          onClick={() => setLibraryOpen((current) => !current)}
        >
          <div>
            <h3 className="text-sm font-semibold">{t("restaurantNotifications.libraryTitle")}</h3>
            <p className="mt-0.5 text-xs text-muted-foreground">{t("restaurantNotifications.libraryHint")}</p>
          </div>
          <span className="inline-flex items-center gap-1 text-xs font-medium text-primary">
            {t("restaurantNotifications.libraryToggle")}
            <ChevronDown className={cn("size-4 transition-transform", libraryOpen && "rotate-180")} />
          </span>
        </button>
        {libraryOpen ? (
          <div className="grid gap-3">
            <div className="grid gap-2 md:grid-cols-4">
              <label className="grid gap-1 text-xs text-muted-foreground md:col-span-2">
                {t("restaurantNotifications.searchTemplates")}
                <Input
                  value={libraryQuery}
                  onChange={(event) => setLibraryQuery(event.target.value)}
                  placeholder={t("restaurantNotifications.searchTemplatesPlaceholder")}
                />
              </label>
              <label className="grid gap-1 text-xs text-muted-foreground">
                {t("restaurantNotifications.categoryFilter")}
                <select
                  className="h-9 rounded-md border bg-background px-2 text-sm text-foreground"
                  value={libraryCategory}
                  onChange={(event) => setLibraryCategory(event.target.value as WhatsAppTemplateLibraryCategory | "all")}
                >
                  <option value="all">{t("restaurantNotifications.allCategories")}</option>
                  {WHATSAPP_TEMPLATE_LIBRARY_CATEGORIES.map((category) => (
                    <option key={category} value={category}>{t(`restaurantNotifications.categories.${category}`)}</option>
                  ))}
                </select>
              </label>
              <label className="grid gap-1 text-xs text-muted-foreground">
                {t("restaurantNotifications.languageFilter")}
                <select
                  className="h-9 rounded-md border bg-background px-2 text-sm text-foreground"
                  value={libraryLanguage}
                  onChange={(event) => setLibraryLanguage(event.target.value as (typeof NOTIFICATION_LANGUAGES)[number] | "all")}
                >
                  <option value="all">{t("restaurantNotifications.allLanguages")}</option>
                  {NOTIFICATION_LANGUAGES.map((language) => (
                    <option key={language} value={language}>{t(`restaurantSettings.languages.${language}`)}</option>
                  ))}
                </select>
              </label>
            </div>
            {metaProvider ? (
              <label className="grid max-w-xs gap-1 text-xs text-muted-foreground">
                {t("restaurantNotifications.statusFilter")}
                <select
                  className="h-9 rounded-md border bg-background px-2 text-sm text-foreground"
                  value={libraryStatus}
                  onChange={(event) => setLibraryStatus(event.target.value)}
                >
                  <option value="all">{t("restaurantNotifications.allStatuses")}</option>
                  {["APPROVED", "PENDING", "REJECTED", "PAUSED", "DISABLED", "NOT_CREATED"].map((status) => (
                    <option key={status} value={status}>{t(`restaurantNotifications.metaStatuses.${status}`)}</option>
                  ))}
                </select>
              </label>
            ) : null}
            <div className="grid gap-3 lg:grid-cols-[minmax(0,1.2fr)_minmax(16rem,0.8fr)]">
              <div className="grid max-h-[28rem] gap-2 overflow-auto">
                {filteredLibrary.length === 0 ? (
                  <p className="text-xs text-muted-foreground">{t("restaurantNotifications.noTemplatesMatch")}</p>
                ) : null}
                {WHATSAPP_TEMPLATE_LIBRARY_CATEGORIES.map((category) => {
                  const rows = filteredLibrary.filter((entry) => entry.category === category);
                  if (rows.length === 0) return null;
                  return (
                    <div key={category} className="grid gap-1.5">
                      <h4 className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                        {t(`restaurantNotifications.categories.${category}`)}
                      </h4>
                      {rows.map((entry) => {
                        const row = (templatesQuery.data ?? []).find((item) =>
                          item.purpose_key === entry.purpose && item.language_code.toLowerCase().startsWith(entry.language === "en" ? "en" : entry.language),
                        );
                        return (
                          <button
                            key={entry.internalName}
                            type="button"
                            className={cn(
                              "grid gap-1 rounded-lg border px-2.5 py-2 text-start",
                              selectedEntry?.internalName === entry.internalName ? "border-primary/40 bg-primary/5" : "border-border/50",
                            )}
                            onClick={() => setSelectedLibraryEntry(entry.internalName)}
                          >
                            <div className="flex flex-wrap items-start justify-between gap-2">
                              <div>
                                <p className="text-sm font-medium">{entry.displayName}</p>
                                <p className="text-[11px] text-muted-foreground">
                                  {entry.language.toUpperCase()} · {entry.metaTemplateName}
                                </p>
                                <p className="mt-1 text-xs text-foreground" dir={entry.language === "ar" ? "rtl" : "ltr"}>
                                  {previewWhatsAppTemplateLibraryEntry(entry, whatsappTemplateLibrarySampleValues(entry.purpose))}
                                </p>
                              </div>
                              <StatusChip status={statusKey(entry.purpose, entry.language)} label={statusLabel(entry.purpose, entry.language)} />
                            </div>
                            {metaProvider && row?.status_reason ? (
                              <p className="text-[11px] text-muted-foreground">{row.status_reason}</p>
                            ) : null}
                          </button>
                        );
                      })}
                    </div>
                  );
                })}
              </div>
              <aside className="rounded-lg border border-border/50 p-3">
                <h4 className="text-sm font-semibold">{t("restaurantNotifications.templateDetails")}</h4>
                {selectedEntry ? (
                  <div className="mt-2 grid gap-2">
                    <p className="text-sm font-medium">{selectedEntry.displayName}</p>
                    <StatusChip status={statusKey(selectedEntry.purpose, selectedEntry.language)} label={statusLabel(selectedEntry.purpose, selectedEntry.language)} />
                    <p className="text-[11px] text-muted-foreground">
                      {selectedEntry.metaTemplateName} · {selectedEntry.metaLanguageCode}
                    </p>
                    <p className="rounded-md bg-muted/40 p-2 text-xs" dir={selectedEntry.language === "ar" ? "rtl" : "ltr"}>
                      {previewWhatsAppTemplateLibraryEntry(selectedEntry, whatsappTemplateLibrarySampleValues(selectedEntry.purpose))}
                    </p>
                    <p className="text-[11px] text-muted-foreground">{nextAction(selectedEntry.purpose, selectedEntry.language)}</p>
                    {(() => {
                      const row = (templatesQuery.data ?? []).find((item) =>
                        item.purpose_key === selectedEntry.purpose
                        && item.language_code.toLowerCase().startsWith(selectedEntry.language === "en" ? "en" : selectedEntry.language),
                      );
                      return row?.status_reason ? <p className="text-[11px] text-muted-foreground">{row.status_reason}</p> : null;
                    })()}
                  </div>
                ) : (
                  <p className="mt-2 text-xs text-muted-foreground">{t("restaurantNotifications.noTemplatesMatch")}</p>
                )}
              </aside>
            </div>
            <p className="text-xs text-muted-foreground">
              {metaProvider
                ? t("restaurantNotifications.submitHint")
                : evolutionProvider
                  ? t("restaurantNotifications.evolutionNoMetaSubmit")
                  : t("restaurantNotifications.noProviderHint")}
            </p>
            {canManage && metaProvider && failedJobCount === 0 ? (
              <p className="text-xs text-muted-foreground">{t("restaurantNotifications.retryDisabledHint")}</p>
            ) : null}
          </div>
        ) : null}
      </section>

      {canManage ? (
        <div className="sticky bottom-0 z-10 -mx-1 border-t border-border/60 bg-background/95 px-1 py-2 backdrop-blur">
          <Button type="button" disabled={save.isPending} onClick={() => save.mutate()}>
            {t("restaurantNotifications.save")}
          </Button>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">{t("restaurantSettings.readOnly")}</p>
      )}
    </div>
  );

  if (embedded) return body;
  return <RestaurantPageFrame>{body}</RestaurantPageFrame>;
}

export default RestaurantNotificationsPage;
