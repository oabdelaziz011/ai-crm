import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { supabase } from "@/lib/supabase";
import { resolveAuthenticatedApiBase } from "@/lib/api-server/normalize-api-base";

const COUNTRY_CODES = ["+20", "+966", "+971", "+965", "+974", "+973", "+968", "+962", "+49", "+43", "+41", "+44", "+1"];

function readFirstPartyToken(): string {
  try {
    const raw = localStorage.getItem("valueor.first-party.session");
    const parsed = raw ? (JSON.parse(raw) as { access_token?: string }) : null;
    return parsed?.access_token?.trim() ?? "";
  } catch {
    return "";
  }
}

async function authHeaders(): Promise<Record<string, string>> {
  const { data: session } = await supabase.auth.getSession();
  const token = session.session?.access_token || readFirstPartyToken();
  return {
    "Content-Type": "application/json",
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
}

export type AppointmentReminderTestSendState = {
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

export function AppointmentReminderTestAuthorization({
  companyId,
  canEdit,
  storedRecipient,
  storedRecipientValid,
  language = "ar",
  testSend,
  onAuthorized,
  onTestSent,
}: {
  companyId: string;
  canEdit: boolean;
  storedRecipient?: string | null;
  storedRecipientValid?: boolean;
  language?: string;
  testSend?: AppointmentReminderTestSendState | null;
  onAuthorized?: () => void;
  onTestSent?: () => void;
}) {
  const { t } = useTranslation("common");
  const [countryCode, setCountryCode] = useState("+20");
  const [recipient, setRecipient] = useState("");
  const [confirmTest, setConfirmTest] = useState(false);
  const [busy, setBusy] = useState(false);
  const [sendBusy, setSendBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sendError, setSendError] = useState<string | null>(null);
  const [authorizedRecipient, setAuthorizedRecipient] = useState<string | null>(null);
  const [sendResult, setSendResult] = useState<AppointmentReminderTestSendState | null>(testSend ?? null);
  const digits = recipient.replace(/\D/g, "").replace(/^0+/, "");
  const e164 = `${countryCode}${digits}`;
  const valid = /^\+[1-9]\d{7,14}$/.test(e164) && digits.length >= 8;
  const canSend =
    Boolean(storedRecipientValid || authorizedRecipient) &&
    Boolean((storedRecipientValid && storedRecipient) || authorizedRecipient);

  useEffect(() => {
    setSendResult(testSend ?? null);
  }, [testSend]);

  if (!canEdit) return null;

  const deliveryLabel = String(
    sendResult?.lastDeliveryStatus || sendResult?.lastStatus || "",
  ).toLowerCase();

  return (
    <section className="space-y-3 rounded-md border p-3" data-testid="whatsapp-test-authorization">
      <div className="space-y-2">
        <p className="text-sm font-medium">{t("notifications.whatsapp.settings.onboarding.testTitle")}</p>
        <p className="text-xs text-muted-foreground">{t("notifications.whatsapp.settings.onboarding.testHint")}</p>
        <p className="text-xs text-muted-foreground">{t("scheduling.reminders.testNoSend")}</p>
        {storedRecipient ? (
          <p className="text-xs" data-testid="appointment-reminder-stored-test-recipient">
            {storedRecipientValid
              ? t("scheduling.reminders.testStored", { recipient: storedRecipient })
              : t("scheduling.reminders.testStoredInvalid")}
          </p>
        ) : null}
        <ol className="list-decimal space-y-1 ps-5 text-xs text-muted-foreground">
          <li>{t("notifications.whatsapp.settings.onboarding.testStep1")}</li>
          <li>{t("notifications.whatsapp.settings.onboarding.testStep2")}</li>
          <li>{t("notifications.whatsapp.settings.onboarding.testStep3")}</li>
        </ol>
        <Label htmlFor="reminder-test-recipient">{t("notifications.whatsapp.settings.onboarding.testRecipient")}</Label>
        <p className="text-xs text-muted-foreground">{t("notifications.whatsapp.settings.onboarding.testRecipientHelp")}</p>
        <div className="flex gap-2">
          <select
            id="reminder-test-country"
            dir="ltr"
            className="flex h-10 w-28 shrink-0 rounded-md border border-input bg-background px-2 text-sm"
            value={countryCode}
            onChange={(event) => setCountryCode(event.target.value)}
          >
            {COUNTRY_CODES.map((code) => (
              <option key={code} value={code}>{code}</option>
            ))}
          </select>
          <Input
            id="reminder-test-recipient"
            dir="ltr"
            inputMode="tel"
            autoComplete="tel-national"
            placeholder={t("notifications.whatsapp.settings.onboarding.testRecipientPlaceholder")}
            value={recipient}
            onChange={(event) => setRecipient(event.target.value)}
          />
        </div>
        {recipient.trim() && !valid ? (
          <p className="text-xs text-destructive">{t("notifications.whatsapp.settings.onboarding.testRecipientInvalid")}</p>
        ) : null}
        <label className="flex items-center gap-2 text-xs">
          <input type="checkbox" checked={confirmTest} onChange={(event) => setConfirmTest(event.target.checked)} />
          {t("notifications.whatsapp.settings.onboarding.testConfirm")}
        </label>
        {error ? <p className="text-xs text-destructive">{error}</p> : null}
        {authorizedRecipient ? (
          <p className="text-xs text-emerald-700" data-testid="appointment-reminder-test-authorized">
            {t("scheduling.reminders.testAuthorized", { recipient: authorizedRecipient })}
          </p>
        ) : null}
        <Button
          type="button"
          size="sm"
          disabled={busy || !confirmTest || !valid}
          onClick={() => {
            setBusy(true);
            setError(null);
            void (async () => {
              const base = resolveAuthenticatedApiBase();
              if (!base) throw new Error("API is not configured");
              const response = await fetch(`${base}/scheduling/appointment-reminders/test-authorization`, {
                method: "POST",
                headers: await authHeaders(),
                body: JSON.stringify({ companyId, recipient: e164, confirmTest: true }),
              });
              const payload = (await response.json().catch(() => ({}))) as {
                message?: string;
                error?: string;
                sent?: boolean;
                recipient?: string;
              };
              if (!response.ok) throw new Error(payload.message || payload.error || "Authorization failed");
              if (payload.sent) throw new Error("Authorization must not send a message.");
              setAuthorizedRecipient(payload.recipient ?? e164);
              onAuthorized?.();
            })()
              .catch((err: unknown) => setError(err instanceof Error ? err.message : t("notifications.whatsapp.settings.onboarding.actionFailed")))
              .finally(() => setBusy(false));
          }}
        >
          {t("notifications.whatsapp.settings.onboarding.testAuthorize")}
        </Button>
        {!confirmTest || !valid ? (
          <p className="text-xs text-muted-foreground">{t("notifications.whatsapp.settings.onboarding.testNeedInput")}</p>
        ) : null}
      </div>

      <div className="space-y-2 border-t pt-3" data-testid="appointment-reminder-test-send">
        <p className="text-sm font-medium">{t("scheduling.reminders.testSendTitle")}</p>
        <p className="text-xs text-muted-foreground">{t("scheduling.reminders.testSendHint")}</p>
        <p className="text-xs text-muted-foreground">{t("scheduling.reminders.testSendDeliveryNote")}</p>
        {sendResult?.recipientMasked || sendResult?.lastStatus ? (
          <div className="space-y-1 text-xs" data-testid="appointment-reminder-test-send-status">
            {sendResult.recipientMasked ? (
              <p>{t("scheduling.reminders.testSendRecipient", { recipient: sendResult.recipientMasked })}</p>
            ) : null}
            <p>
              {t("scheduling.reminders.testSendStatus", {
                status: deliveryLabel || "pending",
              })}
            </p>
            {sendResult.lastLanguage ? (
              <p>{t("scheduling.reminders.testSendLanguage", { language: sendResult.lastLanguage })}</p>
            ) : null}
            {sendResult.lastMessageId ? (
              <p dir="ltr">{t("scheduling.reminders.testSendMessageId", { id: sendResult.lastMessageId })}</p>
            ) : null}
            {sendResult.deliveryConfirmed ? (
              <p className="text-emerald-700">{t("scheduling.reminders.testSendDelivered")}</p>
            ) : sendResult.sent ? (
              <p className="text-amber-700">{t("scheduling.reminders.testSendAcceptedOnly")}</p>
            ) : null}
            {sendResult.lastError ? <p className="text-destructive">{sendResult.lastError}</p> : null}
          </div>
        ) : null}
        {sendError ? <p className="text-xs text-destructive">{sendError}</p> : null}
        <Button
          type="button"
          size="sm"
          data-testid="appointment-reminder-send-test"
          disabled={sendBusy || !canSend}
          onClick={() => {
            setSendBusy(true);
            setSendError(null);
            void (async () => {
              const base = resolveAuthenticatedApiBase();
              if (!base) throw new Error("API is not configured");
              const response = await fetch(`${base}/scheduling/appointment-reminders/test-send`, {
                method: "POST",
                headers: await authHeaders(),
                body: JSON.stringify({ companyId, language }),
              });
              const payload = (await response.json().catch(() => ({}))) as {
                message?: string;
                error?: string;
                sent?: boolean;
                status?: string;
                deliveryStatus?: string;
                recipientMasked?: string;
                providerMessageId?: string | null;
                language?: string;
                readinessNote?: string;
              };
              if (!response.ok) throw new Error(payload.message || payload.error || "Test send failed");
              setSendResult({
                authorized: true,
                recipientMasked: payload.recipientMasked ?? null,
                recipientValid: true,
                lastStatus: payload.status ?? null,
                lastDeliveryStatus: payload.deliveryStatus ?? null,
                lastMessageId: payload.providerMessageId ?? null,
                lastLanguage: payload.language ?? language,
                lastSentAt: new Date().toISOString(),
                lastError: null,
                sent: payload.sent === true,
                deliveryConfirmed: payload.deliveryStatus === "delivered" || payload.deliveryStatus === "read",
              });
              onTestSent?.();
            })()
              .catch((err: unknown) => setSendError(err instanceof Error ? err.message : t("scheduling.reminders.testSendFailed")))
              .finally(() => setSendBusy(false));
          }}
        >
          {sendBusy ? t("scheduling.reminders.testSendBusy") : t("scheduling.reminders.testSendButton")}
        </Button>
        {!canSend ? (
          <p className="text-xs text-muted-foreground">{t("scheduling.reminders.testSendNeedAuth")}</p>
        ) : null}
      </div>
    </section>
  );
}
