import { Link, useSearch } from "wouter";
import { useTranslation } from "react-i18next";
import { Building2, LayoutDashboard, MessageCircle, QrCode } from "lucide-react";
import { DashboardCard } from "@/components/dashboard/ui";
import {
  resolveWhatsAppSettingsTab,
  whatsappSettingsTabHref,
  type ActiveWhatsAppProvider,
  type WhatsAppSettingsTabId,
} from "@/lib/channels/whatsapp-settings-tabs";
import { cn } from "@/lib/utils";

const TABS: {
  id: WhatsAppSettingsTabId;
  icon: typeof MessageCircle;
  titleKey: string;
}[] = [
  {
    id: "overview",
    icon: LayoutDashboard,
    titleKey: "notifications.whatsapp.settings.tabs.overview",
  },
  {
    id: "profile",
    icon: Building2,
    titleKey: "notifications.whatsapp.settings.tabs.profile",
  },
  {
    id: "meta",
    icon: MessageCircle,
    titleKey: "notifications.whatsapp.settings.tabs.meta",
  },
  {
    id: "evolution",
    icon: QrCode,
    titleKey: "notifications.whatsapp.settings.tabs.evolution",
  },
];

type Props = {
  activeTab?: WhatsAppSettingsTabId;
  activeProvider?: ActiveWhatsAppProvider | null;
  showEvolutionTab?: boolean;
};

export function WhatsAppSettingsTabsHub({
  activeTab,
  activeProvider,
  showEvolutionTab = true,
}: Props) {
  const { t } = useTranslation("common");
  const search = useSearch();
  const resolvedTab =
    activeTab ??
    resolveWhatsAppSettingsTab({
      search,
      hash: typeof window !== "undefined" ? window.location.hash : "",
    });

  return (
    <DashboardCard className="space-y-3 border-primary/15 bg-primary/[0.03] p-5">
      <h2 className="text-base font-semibold">{t("notifications.whatsapp.settings.tabsTitle")}</h2>
      <p className="text-sm text-muted-foreground">{t("notifications.whatsapp.settings.tabsIntro")}</p>
      <nav
        className="flex flex-wrap gap-1.5"
        aria-label={t("notifications.whatsapp.settings.tabsNav")}
        data-testid="whatsapp-settings-tabs"
      >
        {TABS.filter((tab) => tab.id !== "evolution" || showEvolutionTab).map((tab) => {
          const Icon = tab.icon;
          const href = whatsappSettingsTabHref(tab.id);
          const active = resolvedTab === tab.id;
          const isProviderActive =
            (tab.id === "meta" && activeProvider === "meta_cloud") ||
            (tab.id === "evolution" && activeProvider === "evolution_api");
          return (
            <Link
              key={tab.id}
              href={href}
              data-testid={`whatsapp-settings-tab-${tab.id}`}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium transition-colors",
                active
                  ? "bg-primary text-primary-foreground"
                  : "bg-background text-muted-foreground hover:bg-muted border border-border",
              )}
            >
              <Icon className="size-3.5" aria-hidden />
              {t(tab.titleKey)}
              {isProviderActive ? (
                <span className="ml-1 rounded-full bg-emerald-500/20 px-1.5 py-0.5 text-[10px] text-emerald-700 dark:text-emerald-300">
                  {t("notifications.whatsapp.settings.activeBadge")}
                </span>
              ) : null}
            </Link>
          );
        })}
      </nav>
    </DashboardCard>
  );
}
