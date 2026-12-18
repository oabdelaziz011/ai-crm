import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "wouter";
import { DashboardCard } from "@/components/dashboard/ui";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import { whatsappSettingsTabHref } from "@/lib/channels/whatsapp-settings-tabs";
import {
  connectEvolutionWhatsApp,
  disconnectEvolutionWhatsApp,
} from "@/lib/channels/whatsapp-evolution-client";
import {
  listWhatsAppConnections,
  setDefaultWhatsAppConnection,
  setWhatsAppWorkflowRoute,
  testWhatsAppConnection,
  type WhatsAppConnectionCard,
  type WhatsAppWorkflowRoute,
} from "@/lib/channels/whatsapp-connections-client";

const WORKFLOWS: WhatsAppWorkflowRoute["workflowKey"][] = [
  "appointment_reminder",
  "notification",
  "conversation_outbound",
];

export function WhatsAppConnectionsPanel({
  companyId,
  canManageEvolution,
}: {
  companyId: string;
  canManageEvolution: boolean;
}) {
  const { t, i18n } = useTranslation("common");
  const { toast } = useToast();
  const [connections, setConnections] = useState<WhatsAppConnectionCard[]>([]);
  const [routes, setRoutes] = useState<WhatsAppWorkflowRoute[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const payload = await listWhatsAppConnections(companyId);
      setConnections(payload.connections);
      setRoutes(payload.workflowRoutes);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("notifications.whatsapp.settings.connections.loadFailed"));
    } finally {
      setLoading(false);
    }
  }, [companyId, t]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const formatTime = (value: string | null) => {
    if (!value) return t("notifications.whatsapp.settings.connections.neverVerified");
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return t("notifications.whatsapp.settings.connections.neverVerified");
    return new Intl.DateTimeFormat(i18n.language, { dateStyle: "medium", timeStyle: "short" }).format(date);
  };

  const providerLabel = (provider: WhatsAppConnectionCard["providerType"]) =>
    provider === "evolution"
      ? t("notifications.whatsapp.settings.connections.providerEvolution")
      : t("notifications.whatsapp.settings.connections.providerMeta");

  return (
    <div className="space-y-4" data-testid="whatsapp-connections-panel">
      <div>
        <h3 className="font-semibold">{t("notifications.whatsapp.settings.connections.title")}</h3>
        <p className="text-sm text-muted-foreground">{t("notifications.whatsapp.settings.connections.intro")}</p>
      </div>
      {loading ? (
        <p className="text-sm text-muted-foreground">{t("notifications.loading")}</p>
      ) : error ? (
        <p className="text-sm text-rose-600">{t("notifications.whatsapp.settings.connections.loadFailed")}</p>
      ) : connections.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("notifications.whatsapp.settings.connections.empty")}</p>
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {connections.map((connection) => (
            <DashboardCard key={connection.id} className="space-y-3 p-4" data-testid={`whatsapp-connection-${connection.providerType}`}>
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="font-medium">{providerLabel(connection.providerType)}</p>
                  <p className="text-sm text-muted-foreground" dir="ltr">
                    {connection.phoneNumber || connection.providerAccountId || "—"}
                  </p>
                </div>
                {connection.isDefault ? (
                  <span className="rounded-full bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary">
                    {t("notifications.whatsapp.settings.connections.defaultBadge")}
                  </span>
                ) : null}
              </div>
              <dl className="grid gap-1 text-sm">
                <div className="flex justify-between gap-3">
                  <dt className="text-muted-foreground">{t("notifications.whatsapp.settings.connections.status")}</dt>
                  <dd>{t(`notifications.whatsapp.settings.connections.status_${connection.connectionStatus}`)}</dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt className="text-muted-foreground">{t("notifications.whatsapp.settings.connections.enabled")}</dt>
                  <dd>
                    {connection.enabled
                      ? t("notifications.whatsapp.settings.connections.active")
                      : t("notifications.whatsapp.settings.connections.inactive")}
                  </dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt className="text-muted-foreground">{t("notifications.whatsapp.settings.connections.lastVerified")}</dt>
                  <dd>{formatTime(connection.lastVerifiedAt)}</dd>
                </div>
              </dl>
              {connection.providerType === "evolution" && connection.connectionStatus !== "connected" ? (
                <p className="text-xs text-amber-800 dark:text-amber-200">
                  {t("notifications.whatsapp.settings.connections.evolutionNotPaired")}
                </p>
              ) : null}
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busyId === connection.id}
                  onClick={() => {
                    setBusyId(connection.id);
                    void testWhatsAppConnection(companyId, connection.id)
                      .then((result) => {
                        toast({
                          title: result.ok
                            ? t("notifications.whatsapp.settings.connections.testOk")
                            : t("notifications.whatsapp.settings.connections.testFailed"),
                        });
                        return refresh();
                      })
                      .catch(() => {
                        toast({
                          title: t("notifications.whatsapp.settings.connections.testFailed"),
                          variant: "destructive",
                        });
                      })
                      .finally(() => setBusyId(null));
                  }}
                >
                  {t("notifications.whatsapp.settings.connections.test")}
                </Button>
                <Button type="button" size="sm" variant="outline" asChild>
                  <Link href={whatsappSettingsTabHref(connection.providerType === "evolution" ? "evolution" : "meta")}>
                    {t("notifications.whatsapp.settings.connections.configure")}
                  </Link>
                </Button>
                {!connection.isDefault && connection.enabled && connection.connectionStatus === "connected" ? (
                  <Button
                    type="button"
                    size="sm"
                    disabled={busyId === connection.id}
                    onClick={() => {
                      setBusyId(connection.id);
                      void setDefaultWhatsAppConnection(companyId, connection.id)
                        .then(() => refresh())
                        .catch(() => {
                          toast({
                            title: t("notifications.whatsapp.settings.connections.defaultFailed"),
                            variant: "destructive",
                          });
                        })
                        .finally(() => setBusyId(null));
                    }}
                  >
                    {t("notifications.whatsapp.settings.connections.setDefault")}
                  </Button>
                ) : null}
                {connection.providerType === "evolution" && canManageEvolution ? (
                  <>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={busyId === connection.id}
                      onClick={() => {
                        setBusyId(connection.id);
                        void connectEvolutionWhatsApp(companyId)
                          .then(() => refresh())
                          .catch(() => {
                            toast({
                              title: t("notifications.whatsapp.settings.connections.reconnectFailed"),
                              variant: "destructive",
                            });
                          })
                          .finally(() => setBusyId(null));
                      }}
                    >
                      {t("notifications.whatsapp.settings.connections.reconnect")}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="destructive"
                      disabled={busyId === connection.id}
                      onClick={() => {
                        if (!window.confirm(t("notifications.whatsapp.settings.connections.disconnectEvolutionConfirm"))) {
                          return;
                        }
                        setBusyId(connection.id);
                        void disconnectEvolutionWhatsApp(companyId)
                          .then(() => refresh())
                          .catch(() => {
                            toast({
                              title: t("notifications.whatsapp.settings.connections.disconnectFailed"),
                              variant: "destructive",
                            });
                          })
                          .finally(() => setBusyId(null));
                      }}
                    >
                      {t("notifications.whatsapp.settings.connections.disconnect")}
                    </Button>
                  </>
                ) : null}
              </div>
            </DashboardCard>
          ))}
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" variant="outline" asChild>
          <Link href={whatsappSettingsTabHref("meta")}>{t("notifications.whatsapp.settings.connections.addMeta")}</Link>
        </Button>
        {canManageEvolution ? (
          <Button type="button" size="sm" variant="outline" asChild>
            <Link href={whatsappSettingsTabHref("evolution")}>
              {t("notifications.whatsapp.settings.connections.addEvolution")}
            </Link>
          </Button>
        ) : null}
      </div>

      {connections.length > 0 ? (
        <div className="space-y-2">
          <h4 className="text-sm font-medium">{t("notifications.whatsapp.settings.connections.workflowTitle")}</h4>
          {WORKFLOWS.map((workflowKey) => {
            const current = routes.find((route) => route.workflowKey === workflowKey)?.connectionId ?? "";
            return (
              <label key={workflowKey} className="flex flex-col gap-1 text-sm sm:flex-row sm:items-center sm:justify-between">
                <span>{t(`notifications.whatsapp.settings.connections.workflow_${workflowKey}`)}</span>
                <select
                  className="rounded-md border bg-background px-2 py-1"
                  value={current}
                  onChange={(event) => {
                    const connectionId = event.target.value;
                    if (!connectionId) return;
                    void setWhatsAppWorkflowRoute(companyId, workflowKey, connectionId)
                      .then(() => refresh())
                      .catch(() => {
                        toast({
                          title: t("notifications.whatsapp.settings.connections.workflowFailed"),
                          variant: "destructive",
                        });
                      });
                  }}
                >
                  <option value="">{t("notifications.whatsapp.settings.connections.useDefault")}</option>
                  {connections
                    .filter((connection) => connection.enabled && connection.connectionStatus === "connected")
                    .map((connection) => (
                      <option key={connection.id} value={connection.id}>
                        {providerLabel(connection.providerType)}
                      </option>
                    ))}
                </select>
              </label>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
