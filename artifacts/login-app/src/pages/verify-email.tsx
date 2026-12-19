import { useEffect, useMemo, useState } from "react";
import { Link, useSearch } from "wouter";
import { useTranslation } from "react-i18next";
import { Mail } from "lucide-react";
import { AuthLayout } from "@/components/layout/auth-layout";
import { Button } from "@/components/ui/button";
import {
  remainingVerificationResendSeconds,
  readRememberedVerificationDelivery,
  startVerificationResendCooldown,
  verificationDeliverySucceeded,
  VERIFY_EMAIL_RESEND_COOLDOWN_SECONDS,
} from "@/lib/verify-email-resend";

type ResendState = "idle" | "sent" | "failed";

export default function VerifyEmail() {
  const { t } = useTranslation("common");
  const search = useSearch();
  const email = useMemo(() => new URLSearchParams(search).get("email")?.trim() ?? "", [search]);
  const [resendState, setResendState] = useState<ResendState>("idle");
  const [deliveryNote, setDeliveryNote] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [cooldown, setCooldown] = useState(0);

  useEffect(() => {
    if (!email) return;
    const remembered = readRememberedVerificationDelivery(email);
    if (remembered && !verificationDeliverySucceeded(remembered)) {
      setResendState("failed");
      setDeliveryNote(t("auth.verifyEmail.resendFailed"));
    }
    if (remainingVerificationResendSeconds(email) <= 0) {
      startVerificationResendCooldown(email, VERIFY_EMAIL_RESEND_COOLDOWN_SECONDS);
    }
    const tick = () => setCooldown(remainingVerificationResendSeconds(email));
    tick();
    const timer = window.setInterval(tick, 250);
    return () => window.clearInterval(timer);
  }, [email, t]);

  const resend = async () => {
    if (!email || sending || cooldown > 0) return;
    setSending(true);
    setResendState("idle");
    setDeliveryNote(null);
    try {
      const origin = String(import.meta.env?.VITE_API_SERVER_URL ?? "").replace(/\/$/, "");
      const response = await fetch(`${origin}/api/first-party/resend-verification`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
      const payload = (await response.json().catch(() => ({}))) as {
        accepted?: boolean;
        emailDelivery?: string;
        emailDeliveryReason?: string | null;
        retryAfterSeconds?: number;
        error?: string;
      };
      const wait = Number(payload.retryAfterSeconds);
      startVerificationResendCooldown(
        email,
        Number.isFinite(wait) && wait > 0 ? wait : VERIFY_EMAIL_RESEND_COOLDOWN_SECONDS,
      );
      setCooldown(remainingVerificationResendSeconds(email));
      if (response.status === 429 || payload.error === "resend_cooldown") {
        setResendState("idle");
        setDeliveryNote(
          t("auth.verifyEmail.resendWait", {
            seconds: remainingVerificationResendSeconds(email),
          }),
        );
        return;
      }
      if (!response.ok || !verificationDeliverySucceeded(payload.emailDelivery)) {
        setResendState("failed");
        setDeliveryNote(t("auth.verifyEmail.resendFailed"));
        return;
      }
      setResendState("sent");
      setDeliveryNote(t("auth.verifyEmail.resent"));
    } catch {
      setResendState("failed");
      setDeliveryNote(t("auth.errors.networkError"));
    } finally {
      setSending(false);
    }
  };

  const resendLabel =
    cooldown > 0
      ? t("auth.verifyEmail.resendIn", { seconds: cooldown })
      : sending
        ? t("common.loading", { defaultValue: "Loading…" })
        : t("auth.verifyEmail.resend");

  return (
    <AuthLayout title={t("auth.verifyEmail.title")} subtitle={t("auth.verifyEmail.subtitle")}>
      <div className="space-y-5">
        <div className="flex items-start gap-3 rounded-2xl border border-border/70 bg-muted/20 p-4">
          <div className="mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
            <Mail className="h-5 w-5" aria-hidden />
          </div>
          <div className="min-w-0 space-y-2">
            <p className="text-sm text-muted-foreground">{t("auth.verifyEmail.description")}</p>
            {email ? (
              <p className="break-all text-sm font-semibold text-foreground" dir="ltr">
                {email}
              </p>
            ) : (
              <p className="text-sm text-muted-foreground">{t("auth.placeholders.email")}</p>
            )}
            <p className="text-sm text-muted-foreground">{t("auth.verifyEmail.nextStep")}</p>
          </div>
        </div>

        <Button
          className="w-full"
          type="button"
          onClick={() => void resend()}
          disabled={!email || sending || cooldown > 0}
        >
          {resendLabel}
        </Button>

        {deliveryNote ? (
          <p
            className={
              resendState === "failed"
                ? "text-center text-sm text-destructive"
                : "text-center text-sm text-foreground"
            }
            role="status"
          >
            {deliveryNote}
          </p>
        ) : cooldown > 0 ? (
          <p className="text-center text-sm text-muted-foreground" role="status">
            {t("auth.verifyEmail.resendWait", { seconds: cooldown })}
          </p>
        ) : null}

        <div className="text-center text-sm">
          <Link href="/login" className="font-medium text-primary hover:text-primary/80">
            {t("auth.verifyEmail.backToLogin")}
          </Link>
        </div>
      </div>
    </AuthLayout>
  );
}
