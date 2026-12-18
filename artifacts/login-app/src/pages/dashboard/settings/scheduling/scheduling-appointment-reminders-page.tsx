import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useAuth } from "@/context/auth-context";
import { useSchedulingEditAccess } from "@/components/scheduling/layout/scheduling-route-guard";
import { TimeZoneSelect } from "@/components/scheduling/timezone-select";
import { AppointmentReminderTestAuthorization } from "@/components/scheduling/appointment-reminder-test-authorization";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { DashboardCard, DashboardErrorBanner } from "@/components/dashboard/ui";
import { useToast } from "@/hooks/use-toast";
import { supabase } from "@/lib/supabase";
import { resolveAuthenticatedApiBase } from "@/lib/api-server/normalize-api-base";
import {
  describeTimeZone,
  detectBrowserTimeZone,
  type AppointmentTimezoneDetectionSource,
  type AppointmentTimezoneMode,
} from "@workspace/scheduling-engine";

type ReminderRule = { amount: number; unit: "minutes" | "hours" | "days" };

type Settings = {
  enabled: boolean;
  timezone: string;
  timezoneMode?: AppointmentTimezoneMode;
  timezoneDetectionSource?: AppointmentTimezoneDetectionSource | null;
  timezoneDetectedAt?: string | null;
  language: "en" | "ar" | "de";
  primaryChannel: "whatsapp" | "email" | "sms" | "original";
  fallbackChannel: "whatsapp" | "email" | "sms" | "original" | null;
  quietHoursStart: string | null;
  quietHoursEnd: string | null;
  retryMax: number;
  retryBackoffMinutes: number;
  cancelOnBookingCancel: boolean;
  reminders: ReminderRule[];
  templateEn: string;
  templateAr: string;
  templateDe: string;
  whatsappTemplateName: string;
  whatsappTemplateNameAr: string;
  whatsappTemplateNameDe: string;
  persisted?: boolean;
};

type Readiness = {
  canEnable: boolean;
  blockers: string[];
};

type DetectionResponse = {
  detection: {
    timezone: string | null;
    source: AppointmentTimezoneDetectionSource;
    conflict: boolean;
    browserTimezone: string | null;
    locationTimezone: string | null;
    detectedAt: string;
    supportedCount: number;
  };
  saved: {
    timezone: string;
    timezoneMode?: AppointmentTimezoneMode;
    persisted: boolean;
  };
  overwriteBlocked: boolean;
};

async function api<T>(
  method: "GET" | "POST",
  path: string,
  companyId: string,
  body?: unknown,
  query?: Record<string, string>,
): Promise<T> {
  const base = resolveAuthenticatedApiBase();
  if (!base) throw new Error("API is not configured");
  const { data } = await supabase.auth.getSession();
  const params = new URLSearchParams({ companyId, ...(query ?? {}) });
  const url = method === "GET" ? `${base}${path}?${params.toString()}` : `${base}${path}`;
  const response = await fetch(url, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(data.session?.access_token ? { Authorization: `Bearer ${data.session.access_token}` } : {}),
    },
    credentials: "include",
    body: method === "POST" ? JSON.stringify({ companyId, ...(body as object) }) : undefined,
  });
  const payload = (await response.json()) as T & { message?: string };
  if (!response.ok) throw new Error(payload.message ?? `Request failed (${response.status})`);
  return payload;
}

export function SchedulingAppointmentRemindersPage() {
  const { t } = useTranslation("common");
  const { toast } = useToast();
  const { profile } = useAuth();
  const companyId = profile?.company_id ?? null;
  const canEdit = useSchedulingEditAccess();
  const [settings, setSettings] = useState<Settings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [detection, setDetection] = useState<DetectionResponse | null>(null);
  const [now, setNow] = useState(() => new Date());
  const [returnToAutomatic, setReturnToAutomatic] = useState(false);
  const [readiness, setReadiness] = useState<Readiness | null>(null);
  const [testAuthorization, setTestAuthorization] = useState<{
    authorized: boolean;
    recipient: string | null;
    recipientValid: boolean;
    sent: boolean;
  } | null>(null);
  const [testSend, setTestSend] = useState<{
    authorized?: boolean;
    recipientMasked?: string | null;
    recipientValid?: boolean;
    lastStatus?: string | null;
    lastDeliveryStatus?: string | null;
    lastMessageId?: string | null;
    lastLanguage?: string | null;
    lastSentAt?: string | null;
    lastError?: string | null;
    sent?: boolean;
    deliveryConfirmed?: boolean;
  } | null>(null);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const load = async () => {
    if (!companyId) return;
    setLoading(true);
    const browserTimezone = detectBrowserTimeZone();
    try {
      const [settingsResult, detectionResult] = await Promise.all([
        api<{
          settings: Settings;
          readiness?: Readiness;
          testAuthorization?: { authorized: boolean; recipient: string | null; recipientValid: boolean; sent: boolean };
          testSend?: {
            authorized?: boolean;
            recipientMasked?: string | null;
            recipientValid?: boolean;
            lastStatus?: string | null;
            lastDeliveryStatus?: string | null;
            lastMessageId?: string | null;
            lastLanguage?: string | null;
            lastSentAt?: string | null;
            lastError?: string | null;
            sent?: boolean;
            deliveryConfirmed?: boolean;
          };
        }>("GET", "/scheduling/appointment-reminders/settings", companyId),
        api<DetectionResponse>(
          "GET",
          "/scheduling/appointment-reminders/timezone-detection",
          companyId,
          undefined,
          browserTimezone ? { browserTimezone } : undefined,
        ),
      ]);
      setSettings(settingsResult.settings);
      setReadiness(settingsResult.readiness ?? null);
      setTestAuthorization(settingsResult.testAuthorization ?? null);
      setTestSend(settingsResult.testSend ?? null);
      setDetection(detectionResult);
      setReturnToAutomatic(false);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : t("scheduling.reminders.loadFailed"));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [companyId]);

  const save = async () => {
    if (!companyId || !settings) return;
    setSaving(true);
    setError(null);
    try {
      const result = await api<{ settings: Settings; readiness?: Readiness }>("POST", "/scheduling/appointment-reminders/settings", companyId, {
        settings: {
          ...settings,
          timezoneMode: returnToAutomatic ? "automatic" : (settings.timezoneMode ?? "manual"),
          returnToAutomatic,
          browserTimezone: detectBrowserTimeZone(),
        },
      });
      setSettings(result.settings);
      setReadiness(result.readiness ?? null);
      setReturnToAutomatic(false);
      toast({ title: t("scheduling.reminders.saved") });
    } catch (err) {
      setError(err instanceof Error ? err.message : t("scheduling.reminders.saveFailed"));
    } finally {
      setSaving(false);
    }
  };

  if (!companyId) return <p className="text-sm text-muted-foreground">{t("notifications.noCompany")}</p>;
  if (loading) {
    return (
      <p className="flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" />
        {t("notifications.loading")}
      </p>
    );
  }

  const zoneInfo = settings ? describeTimeZone(settings.timezone, now) : null;
  const mode = returnToAutomatic ? "automatic" : (settings?.timezoneMode ?? "manual");

  return (
    <DashboardCard className="space-y-5 p-6" data-testid="appointment-reminder-settings">
      <div>
        <h2 className="text-lg font-semibold">
          {t("scheduling.reminders.title")}
        </h2>
        <p className="text-sm text-muted-foreground">
          {t("scheduling.reminders.subtitle")}
        </p>
      </div>
      {error ? <DashboardErrorBanner message={error} /> : null}
      {readiness && !readiness.canEnable ? (
        <div className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm" data-testid="appointment-reminder-readiness">
          <p className="font-medium">{t("scheduling.reminders.notReady")}</p>
          <ul className="mt-2 list-disc space-y-1 ps-5">
            {readiness.blockers.map((blocker) => (
              <li key={blocker}>
                {blocker.includes("Production reminder sending is not authorized")
                  ? t("scheduling.reminders.sendNotAuthorized")
                  : blocker}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {settings ? (
        <>
          <div className="flex items-center justify-between">
            <Label htmlFor="reminders-enabled">{t("scheduling.reminders.enabled")}</Label>
            <Switch
              id="reminders-enabled"
              checked={settings.enabled}
              disabled={!canEdit || (!settings.enabled && readiness?.canEnable === false)}
              onCheckedChange={(enabled) => setSettings({ ...settings, enabled })}
            />
          </div>

          <section className="space-y-3 rounded-lg border p-4" data-testid="appointment-timezone-section">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold">{t("scheduling.reminders.timezone")}</h3>
                <p className="text-xs text-muted-foreground">
                  {t("scheduling.reminders.timezoneHint")}
                </p>
              </div>
              <span
                className="rounded-full border px-2 py-1 text-xs font-medium"
                data-testid="appointment-timezone-mode"
              >
                {mode === "automatic" ? t("scheduling.reminders.automatic") : t("scheduling.reminders.manual")}
              </span>
            </div>

            {detection?.overwriteBlocked && !returnToAutomatic ? (
              <p className="text-xs text-muted-foreground" data-testid="appointment-timezone-manual-lock">
                {t("scheduling.reminders.manualLock")}
              </p>
            ) : null}

            {detection?.detection.conflict ? (
              <div className="space-y-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm" data-testid="appointment-timezone-conflict">
                <p>
                  {t("scheduling.reminders.conflict", {
                    browser: detection.detection.browserTimezone,
                    location: detection.detection.locationTimezone,
                  })}
                </p>
                {canEdit ? (
                  <div className="flex flex-wrap gap-2">
                    {detection.detection.browserTimezone ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() =>
                          setSettings({
                            ...settings,
                            timezone: detection.detection.browserTimezone ?? settings.timezone,
                            timezoneMode: "automatic",
                            timezoneDetectionSource: "browser",
                            timezoneDetectedAt: detection.detection.detectedAt,
                          })
                        }
                      >
                        {t("scheduling.reminders.useBrowser", { timezone: detection.detection.browserTimezone })}
                      </Button>
                    ) : null}
                    {detection.detection.locationTimezone ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() =>
                          setSettings({
                            ...settings,
                            timezone: detection.detection.locationTimezone ?? settings.timezone,
                            timezoneMode: "automatic",
                            timezoneDetectionSource: "company_location",
                            timezoneDetectedAt: detection.detection.detectedAt,
                          })
                        }
                      >
                        {t("scheduling.reminders.useLocation", { timezone: detection.detection.locationTimezone })}
                      </Button>
                    ) : null}
                  </div>
                ) : null}
              </div>
            ) : null}

            {!detection?.detection.timezone && !detection?.detection.conflict ? (
              <p className="text-xs text-muted-foreground" data-testid="appointment-timezone-manual-required">
                {t("scheduling.reminders.detectionUnavailable")}
              </p>
            ) : null}

            {detection?.detection.timezone && !detection.overwriteBlocked ? (
              <p className="text-xs text-muted-foreground" data-testid="appointment-timezone-detected">
                {t("scheduling.reminders.detected", {
                  timezone: detection.detection.timezone,
                  source: detection.detection.source,
                })}
              </p>
            ) : null}

            <div className="space-y-2">
              <Label htmlFor="appointment-timezone">{t("scheduling.reminders.manualTimezone")}</Label>
              <TimeZoneSelect
                id="appointment-timezone"
                value={settings.timezone}
                disabled={!canEdit}
                onValueChange={(timezone) =>
                  setSettings({
                    ...settings,
                    timezone,
                    timezoneMode: "manual",
                    timezoneDetectionSource: "manual",
                  })
                }
              />
            </div>

            {zoneInfo ? (
              <dl className="grid gap-2 text-sm sm:grid-cols-4" data-testid="appointment-timezone-status">
                <div>
                  <dt className="text-xs text-muted-foreground">{t("scheduling.reminders.timezone")}</dt>
                  <dd><bdi dir="ltr">{settings.timezone}</bdi></dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">{t("scheduling.reminders.localTime")}</dt>
                  <dd>{zoneInfo.localTime}</dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">{t("scheduling.reminders.utcOffset")}</dt>
                  <dd>{zoneInfo.utcOffset}</dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">{t("scheduling.reminders.daylightSaving")}</dt>
                  <dd>{zoneInfo.daylightSaving ? t("scheduling.reminders.inEffect") : t("scheduling.reminders.notInEffect")}</dd>
                </div>
              </dl>
            ) : null}

            <p className="text-xs text-muted-foreground" data-testid="appointment-timezone-cairo-note">
              {t("scheduling.reminders.cairoNote")}
            </p>
            <p className="text-xs text-muted-foreground">
              {t("scheduling.reminders.detectionSource", { source: settings.timezoneDetectionSource ?? "—" })}
              {settings.timezoneDetectedAt
                ? ` · ${t("scheduling.reminders.lastDetection", { time: settings.timezoneDetectedAt })}`
                : ""}
            </p>

            {canEdit ? (
              <div className="flex flex-wrap gap-2">
                {detection?.detection.timezone && !detection.overwriteBlocked ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() =>
                      setSettings({
                        ...settings,
                        timezone: detection.detection.timezone ?? settings.timezone,
                        timezoneMode: "automatic",
                        timezoneDetectionSource: detection.detection.source,
                        timezoneDetectedAt: detection.detection.detectedAt,
                      })
                    }
                  >
                    {t("scheduling.reminders.useAutomatic")}
                  </Button>
                ) : null}
                {mode === "manual" ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    data-testid="appointment-timezone-return-automatic"
                    onClick={() => {
                      if (detection?.detection.conflict || !detection?.detection.timezone) {
                        setError(t("scheduling.reminders.confirmDetected"));
                        return;
                      }
                      setReturnToAutomatic(true);
                      setSettings({
                        ...settings,
                        timezone: detection.detection.timezone,
                        timezoneMode: "automatic",
                        timezoneDetectionSource: detection.detection.source,
                        timezoneDetectedAt: detection.detection.detectedAt,
                      });
                    }}
                  >
                    {t("scheduling.reminders.returnAutomatic")}
                  </Button>
                ) : null}
              </div>
            ) : null}
          </section>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label>{t("scheduling.reminders.language")}</Label>
              <select
                className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
                value={settings.language}
                disabled={!canEdit}
                onChange={(event) => {
                  const value = event.target.value;
                  setSettings({ ...settings, language: value === "ar" || value === "de" ? value : "en" });
                }}
              >
                <option value="en">English</option>
                <option value="ar">العربية</option>
                <option value="de">Deutsch</option>
              </select>
            </div>
            <div className="space-y-2">
              <Label>{t("scheduling.reminders.primaryChannel")}</Label>
              <select
                className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
                value={settings.primaryChannel}
                disabled={!canEdit}
                onChange={(event) =>
                  setSettings({ ...settings, primaryChannel: event.target.value as Settings["primaryChannel"] })
                }
              >
                <option value="whatsapp">WhatsApp</option>
                <option value="email">Email</option>
                <option value="sms">SMS</option>
                <option value="original">{t("scheduling.reminders.originalChannel")}</option>
              </select>
            </div>
            <div className="space-y-2">
              <Label>{t("scheduling.reminders.fallbackChannel")}</Label>
              <select
                className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
                value={settings.fallbackChannel ?? "original"}
                disabled={!canEdit}
                onChange={(event) =>
                  setSettings({ ...settings, fallbackChannel: event.target.value as Settings["fallbackChannel"] })
                }
              >
                <option value="original">{t("scheduling.reminders.originalChannel")}</option>
                <option value="email">Email</option>
                <option value="sms">SMS</option>
                <option value="whatsapp">WhatsApp</option>
              </select>
            </div>
          </div>
          <div className="space-y-3">
            <Label>{t("scheduling.reminders.remindersBefore")}</Label>
            {settings.reminders.map((rule, index) => (
              <div key={index} className="flex gap-2">
                <Input
                  type="number"
                  min={1}
                  value={rule.amount}
                  disabled={!canEdit}
                  onChange={(event) => {
                    const reminders = [...settings.reminders];
                    reminders[index] = { ...rule, amount: Number(event.target.value) };
                    setSettings({ ...settings, reminders });
                  }}
                />
                {canEdit ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={settings.reminders.length <= 1}
                    onClick={() =>
                      setSettings({
                        ...settings,
                        reminders: settings.reminders.filter((_, reminderIndex) => reminderIndex !== index),
                      })
                    }
                  >
                    {t("scheduling.reminders.removeReminder")}
                  </Button>
                ) : null}
                <select
                  className="h-9 rounded-md border border-input bg-background px-3 text-sm"
                  value={rule.unit}
                  disabled={!canEdit}
                  onChange={(event) => {
                    const reminders = [...settings.reminders];
                    reminders[index] = { ...rule, unit: event.target.value as ReminderRule["unit"] };
                    setSettings({ ...settings, reminders });
                  }}
                >
                  <option value="minutes">{t("scheduling.reminders.minutes")}</option>
                  <option value="hours">{t("scheduling.reminders.hours")}</option>
                  <option value="days">{t("scheduling.reminders.days")}</option>
                </select>
              </div>
            ))}
            {canEdit ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setSettings({ ...settings, reminders: [...settings.reminders, { amount: 1, unit: "hours" }] })}
              >
                {t("scheduling.reminders.addReminder")}
              </Button>
            ) : null}
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label>{t("scheduling.reminders.quietStart")}</Label>
              <Input
                type="time"
                value={settings.quietHoursStart?.slice(0, 5) ?? ""}
                disabled={!canEdit}
                onChange={(event) => setSettings({ ...settings, quietHoursStart: event.target.value || null })}
              />
            </div>
            <div className="space-y-2">
              <Label>{t("scheduling.reminders.quietEnd")}</Label>
              <Input
                type="time"
                value={settings.quietHoursEnd?.slice(0, 5) ?? ""}
                disabled={!canEdit}
                onChange={(event) => setSettings({ ...settings, quietHoursEnd: event.target.value || null })}
              />
            </div>
          </div>
          <div className="grid gap-3 sm:grid-cols-3" data-testid="appointment-reminder-whatsapp-templates">
            <div className="space-y-1 text-sm">
              <p className="text-muted-foreground">{t("scheduling.reminders.whatsappTemplateEn")}</p>
              <p className="text-start"><bdi dir="ltr">{settings.whatsappTemplateName}</bdi></p>
            </div>
            <div className="space-y-1 text-sm">
              <p className="text-muted-foreground">{t("scheduling.reminders.whatsappTemplateAr")}</p>
              <p className="text-start"><bdi dir="ltr">{settings.whatsappTemplateNameAr}</bdi></p>
            </div>
            <div className="space-y-1 text-sm">
              <p className="text-muted-foreground">{t("scheduling.reminders.whatsappTemplateDe")}</p>
              <p className="text-start"><bdi dir="ltr">{settings.whatsappTemplateNameDe}</bdi></p>
            </div>
          </div>
          <div className="space-y-2">
            <Label>{t("scheduling.reminders.templateEn")}</Label>
            <Textarea
              value={settings.templateEn}
              disabled={!canEdit}
              onChange={(event) => setSettings({ ...settings, templateEn: event.target.value })}
            />
          </div>
          <div className="space-y-2">
            <Label>{t("scheduling.reminders.templateAr")}</Label>
            <Textarea
              dir="rtl"
              lang="ar"
              value={settings.templateAr}
              disabled={!canEdit}
              onChange={(event) => setSettings({ ...settings, templateAr: event.target.value })}
            />
          </div>
          <div className="space-y-2">
            <Label>{t("scheduling.reminders.templateDe")}</Label>
            <Textarea
              dir="ltr"
              lang="de"
              value={settings.templateDe}
              disabled={!canEdit}
              onChange={(event) => setSettings({ ...settings, templateDe: event.target.value })}
            />
          </div>
          <p className="text-xs text-muted-foreground">
            {t("scheduling.reminders.languageHint")}
          </p>
          <p className="text-xs text-muted-foreground">
            {t("scheduling.reminders.variables")}{" "}
            {"{{customer_name}} {{appointment_date}} {{appointment_time}} {{company_name}} {{service_name}} {{appointment_location}} {{booking_reference}}"}
          </p>
          {canEdit ? (
            <Button onClick={() => void save()} disabled={saving}>
              {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
              {t("scheduling.reminders.save")}
            </Button>
          ) : null}
          <AppointmentReminderTestAuthorization
            companyId={companyId}
            canEdit={canEdit}
            storedRecipient={testAuthorization?.recipient}
            storedRecipientValid={testAuthorization?.recipientValid}
            language={settings.language}
            testSend={testSend}
            onAuthorized={() => void load()}
            onTestSent={() => void load()}
          />
        </>
      ) : null}
    </DashboardCard>
  );
}
