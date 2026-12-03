import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Loader2, QrCode, RefreshCw, Unplug, Zap } from "lucide-react";
import { ChannelWorkflowBindingSection } from "@/components/channels/channel-workflow-binding-section";
import { DashboardCard } from "@/components/dashboard/ui";
import { Button } from "@/components/ui/button";
import { useChannelWorkflowBindingForm } from "@/hooks/channels/use-channel-workflow-binding";
import { useToast } from "@/hooks/use-toast";
import {
  activateEvolutionWhatsApp,
  connectEvolutionWhatsApp,
  disconnectEvolutionWhatsApp,
  getEvolutionWhatsAppStatus,
  isWhatsAppEvolutionApiConfigured,
  type EvolutionWhatsAppConnectionState,
  type EvolutionWhatsAppStatusResponse,
} from "@/lib/channels/whatsapp-evolution-client";
import type { ActiveWhatsAppProvider } from "@/lib/channels/whatsapp-settings-tabs";

type Props = {
  companyId: string;
  onActiveProviderChange?: (provider: ActiveWhatsAppProvider) => void;
};

function stateLabel(
  state: EvolutionWhatsAppConnectionState,
  t: (key: string) => string,
): string {
  switch (state) {
    case "open":
      return t("notifications.whatsapp.settings.evolution.stateOpen");
    case "connecting":
      return t("notifications.whatsapp.settings.evolution.stateConnecting");
    default:
      return t("notifications.whatsapp.settings.evolution.stateClose");
  }
}

export function WhatsAppEvolutionPanel({ companyId, onActiveProviderChange }: Props) {
  const { t } = useTranslation("common");
  const { toast } = useToast();
  const [status, setStatus] = useState<EvolutionWhatsAppStatusResponse | null>(null);
  const [qrcodeBase64, setQrcodeBase64] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const companyChannelId = status?.companyChannelId ?? null;
  const workflowBinding = useChannelWorkflowBindingForm(
    companyId,
    companyChannelId,
    Boolean(companyChannelId),
  );

  const refresh = useCallback(async () => {
    if (!isWhatsAppEvolutionApiConfigured()) {
      setStatus(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const next = await getEvolutionWhatsAppStatus(companyId);
      setStatus(next);
      if (next.qrcodeBase64) setQrcodeBase64(next.qrcodeBase64);
      if (next.connectionState === "open") setQrcodeBase64(null);
      onActiveProviderChange?.(next.activeProvider);
    } catch (error) {
      toast({
        title: t("notifications.whatsapp.settings.evolution.statusFailed"),
        description: error instanceof Error ? error.message : String(error),
        variant: "destructive",
      });
    } finally {
      setLoading(false);
    }
  }, [companyId, onActiveProviderChange, t, toast]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (!status || status.connectionState === "open" || !qrcodeBase64) return;
    const timer = window.setInterval(() => {
      void refresh();
    }, 4000);
    return () => window.clearInterval(timer);
  }, [status, qrcodeBase64, refresh]);

  const onConnect = async () => {
    setBusy(true);
    try {
      const result = await connectEvolutionWhatsApp(companyId);
      setQrcodeBase64(result.qrcodeBase64);
      setStatus((prev) =>
        prev
          ? {
              ...prev,
              instanceName: result.instanceName,
              connectionState: result.connectionState,
              activeProvider: result.activeProvider,
              qrcodeBase64: result.qrcodeBase64,
              companyChannelId: result.companyChannelId ?? prev.companyChannelId,
              lastError: null,
            }
          : prev,
      );
      onActiveProviderChange?.(result.activeProvider);
      toast({ title: t("notifications.whatsapp.settings.evolution.connectStarted") });
      void refresh();
    } catch (error) {
      toast({
        title: t("notifications.whatsapp.settings.evolution.connectFailed"),
        description: error instanceof Error ? error.message : String(error),
        variant: "destructive",
      });
    } finally {
      setBusy(false);
    }
  };

  const onDisconnect = async () => {
    const currentlyActive = status?.activeProvider === "evolution_api";
    if (currentlyActive) {
      const confirmed =
        typeof window !== "undefined"
          ? window.confirm(
              t("notifications.whatsapp.settings.evolution.disconnectActiveConfirm", {
                defaultValue:
                  "Evolution is the active WhatsApp provider. Disconnecting will stop WhatsApp messaging until you activate another connected provider. Continue?",
              }),
            )
          : true;
      if (!confirmed) return;
    }
    setBusy(true);
    try {
      await disconnectEvolutionWhatsApp(companyId);
      setQrcodeBase64(null);
      onActiveProviderChange?.("none");
      toast({ title: t("notifications.whatsapp.settings.evolution.disconnected") });
      await refresh();
    } catch (error) {
      toast({
        title: t("notifications.whatsapp.settings.evolution.disconnectFailed"),
        description: error instanceof Error ? error.message : String(error),
        variant: "destructive",
      });
    } finally {
      setBusy(false);
    }
  };

  const onActivate = async () => {
    setBusy(true);
    try {
      const result = await activateEvolutionWhatsApp(companyId);
      onActiveProviderChange?.(result.activeProvider);
      toast({ title: t("notifications.whatsapp.settings.evolution.activated") });
      await refresh();
    } catch (error) {
      toast({
        title: t("notifications.whatsapp.settings.evolution.activateFailed"),
        description: error instanceof Error ? error.message : String(error),
        variant: "destructive",
      });
    } finally {
      setBusy(false);
    }
  };

  const onSaveWorkflow = async () => {
    if (!companyChannelId) return;
    if (workflowBinding.workflowEnabled && !workflowBinding.selectedFlowId) {
      toast({
        title: t("notifications.whatsapp.settings.evolution.workflowSaveFailed"),
        description: t("dashboard.channels.automationWorkflow.selectWorkflow"),
        variant: "destructive",
      });
      return;
    }
    try {
      await workflowBinding.saveBinding.mutateAsync(workflowBinding.binding);
      toast({ title: t("notifications.whatsapp.settings.evolution.workflowSaved") });
    } catch (error) {
      toast({
        title: t("notifications.whatsapp.settings.evolution.workflowSaveFailed"),
        description: error instanceof Error ? error.message : String(error),
        variant: "destructive",
      });
    }
  };

  if (!isWhatsAppEvolutionApiConfigured()) {
    return (
      <DashboardCard className="p-6 space-y-3">
        <div className="flex items-center gap-2">
          <QrCode className="w-4 h-4 text-primary" />
          <h3 className="font-semibold">{t("notifications.whatsapp.settings.evolution.title")}</h3>
        </div>
        <p className="text-sm text-muted-foreground">
          {t("notifications.whatsapp.settings.evolution.apiMissing")}
        </p>
      </DashboardCard>
    );
  }

  const featureOff = Boolean(status && !status.featureEnabled);
  const isActive = status?.activeProvider === "evolution_api";
  const noActiveProvider = status?.activeProvider === "none" || !status?.activeProvider;
  const isOpen = status?.connectionState === "open";
  const connectionLabel = !status
    ? "—"
    : isActive && isOpen
      ? t("notifications.whatsapp.settings.lifecycle.active", { defaultValue: "Active" })
      : isOpen
        ? t("notifications.whatsapp.settings.lifecycle.connected", { defaultValue: "Connected" })
        : status.connectionState === "connecting"
          ? t("notifications.whatsapp.settings.lifecycle.connecting", { defaultValue: "Connecting" })
          : t("notifications.whatsapp.settings.lifecycle.disconnected", {
              defaultValue: "Disconnected",
            });

  return (
    <DashboardCard className="p-6 space-y-5" data-testid="whatsapp-evolution-panel">
      <div className="flex items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <QrCode className="w-4 h-4 text-primary" />
            <h3 className="font-semibold">{t("notifications.whatsapp.settings.evolution.title")}</h3>
          </div>
          <p className="text-sm text-muted-foreground">
            {t("notifications.whatsapp.settings.evolution.description")}
          </p>
          <p className="text-xs text-muted-foreground" data-testid="whatsapp-evolution-lifecycle-status">
            {t("notifications.whatsapp.settings.lifecycle.methodEvolution", {
              defaultValue: "Connection method: Evolution QR",
            })}
            {" · "}
            {connectionLabel}
          </p>
        </div>
        <Button type="button" variant="outline" size="sm" onClick={() => void refresh()} disabled={loading || busy}>
          <RefreshCw className={`w-3.5 h-3.5 mr-1.5 ${loading ? "animate-spin" : ""}`} />
          {t("notifications.whatsapp.settings.evolution.refresh")}
        </Button>
      </div>

      {featureOff ? (
        <p className="text-sm text-amber-700 dark:text-amber-300">
          {t("notifications.whatsapp.settings.evolution.featureOff")}
        </p>
      ) : null}

      {noActiveProvider ? (
        <p
          className="text-sm rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-amber-900 dark:text-amber-100"
          data-testid="whatsapp-messaging-unavailable"
        >
          {t("notifications.whatsapp.settings.lifecycle.messagingUnavailable", {
            defaultValue:
              "WhatsApp messaging is unavailable. Connect a provider, then use Switch/Activate to make it active.",
          })}
        </p>
      ) : !isActive ? (
        <p className="text-sm rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-amber-900 dark:text-amber-100">
          {t("notifications.whatsapp.settings.evolution.metaActiveBanner")}
        </p>
      ) : isOpen ? (
        <p className="text-sm rounded-md border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-emerald-900 dark:text-emerald-100">
          {t("notifications.whatsapp.settings.evolution.activeBanner")}
        </p>
      ) : (
        <p
          className="text-sm rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-amber-900 dark:text-amber-100"
          data-testid="whatsapp-evolution-active-not-paired"
        >
          {t("notifications.whatsapp.settings.evolution.activeNotPairedBanner")}
        </p>
      )}

      {loading && !status ? (
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="w-4 h-4 animate-spin" />
          {t("notifications.loading")}
        </div>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 text-sm">
          <div>
            <div className="text-muted-foreground">{t("notifications.whatsapp.settings.evolution.baseUrl")}</div>
            <div className="font-mono text-xs break-all">{status?.baseUrl ?? "—"}</div>
          </div>
          <div>
            <div className="text-muted-foreground">{t("notifications.whatsapp.settings.evolution.instance")}</div>
            <div className="font-mono text-xs break-all">{status?.instanceName ?? "—"}</div>
          </div>
          <div>
            <div className="text-muted-foreground">{t("notifications.whatsapp.settings.evolution.state")}</div>
            <div>{status ? stateLabel(status.connectionState, t) : "—"}</div>
          </div>
          <div>
            <div className="text-muted-foreground">{t("notifications.whatsapp.settings.evolution.phone")}</div>
            <div className="font-mono text-xs">{status?.phoneNumber ?? "—"}</div>
          </div>
        </div>
      )}

      {status?.lastError ? (
        <p className="text-sm text-destructive">{status.lastError}</p>
      ) : null}

      {qrcodeBase64 && !isOpen ? (
        <div className="flex flex-col items-center gap-3 rounded-lg border border-border bg-background p-4">
          <p className="text-sm text-center text-muted-foreground">
            {t("notifications.whatsapp.settings.evolution.scanHint")}
          </p>
          <img
            src={qrcodeBase64.startsWith("data:") ? qrcodeBase64 : `data:image/png;base64,${qrcodeBase64}`}
            alt={t("notifications.whatsapp.settings.evolution.qrAlt")}
            className="h-56 w-56 rounded-md bg-white p-2"
            data-testid="whatsapp-evolution-qr"
          />
        </div>
      ) : null}

      <div className="flex flex-wrap gap-2">
        <Button type="button" onClick={() => void onConnect()} disabled={busy || featureOff}>
          {busy ? <Loader2 className="w-4 h-4 mr-1.5 animate-spin" /> : <QrCode className="w-4 h-4 mr-1.5" />}
          {isOpen
            ? t("notifications.whatsapp.settings.evolution.reconnect")
            : t("notifications.whatsapp.settings.evolution.connect")}
        </Button>
        {!isActive ? (
          <Button
            type="button"
            variant="secondary"
            onClick={() => void onActivate()}
            disabled={busy || !isOpen || featureOff}
            data-testid="whatsapp-evolution-switch-activate"
          >
            <Zap className="w-4 h-4 mr-1.5" />
            {t("notifications.whatsapp.settings.evolution.activate", {
              defaultValue: "Switch to this provider",
            })}
          </Button>
        ) : null}
        <Button type="button" variant="outline" onClick={() => void onDisconnect()} disabled={busy || featureOff}>
          <Unplug className="w-4 h-4 mr-1.5" />
          {t("notifications.whatsapp.settings.evolution.disconnect")}
        </Button>
      </div>

      {companyChannelId ? (
        <div className="space-y-3" data-testid="whatsapp-evolution-workflow-binding">
          <p className="text-sm text-muted-foreground">
            {t("notifications.whatsapp.settings.evolution.workflowHint")}
          </p>
          <ChannelWorkflowBindingSection
            workflowEnabled={workflowBinding.workflowEnabled}
            onWorkflowEnabledChange={workflowBinding.setWorkflowEnabled}
            selectedFlowId={workflowBinding.selectedFlowId}
            onSelectedFlowIdChange={workflowBinding.setSelectedFlowId}
            flows={workflowBinding.flows}
            loading={workflowBinding.flowsLoading || workflowBinding.bindingLoading}
            disabled={busy || workflowBinding.saveBinding.isPending}
          />
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => void onSaveWorkflow()}
            disabled={busy || workflowBinding.saveBinding.isPending || workflowBinding.bindingLoading}
          >
            {workflowBinding.saveBinding.isPending ? (
              <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />
            ) : null}
            {t("notifications.whatsapp.settings.evolution.saveWorkflow")}
          </Button>
          <p className="text-xs text-muted-foreground">
            {t("notifications.whatsapp.settings.evolution.aiHint")}
          </p>
        </div>
      ) : null}
    </DashboardCard>
  );
}
