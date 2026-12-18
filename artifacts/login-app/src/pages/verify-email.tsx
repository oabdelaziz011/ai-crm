import { useMemo, useState } from "react";
import { Link, useSearch } from "wouter";
import { useTranslation } from "react-i18next";
import { Mail } from "lucide-react";
import { AuthLayout } from "@/components/layout/auth-layout";
import { Button } from "@/components/ui/button";

type ResendState = "idle" | "sent" | "failed";

export default function VerifyEmail() {
  const { t } = useTranslation("common");
  const search = useSearch();
  const email = useMemo(() => new URLSearchParams(search).get("email")?.trim() ?? "", [search]);
  const [resendState, setResendState] = useState<ResendState>("idle");
  const [deliveryNote, setDeliveryNote] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  const resend = async () => {
    if (!email || sending) return;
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
      };
      if (!response.ok) {
        setResendState("failed");
        setDeliveryNote(t("auth.verifyEmail.resendFailed"));
        return;
      }
      setResendState("sent");
      setDeliveryNote(t("auth.verifyEmail.resent"));
      if (payload.emailDelivery === "blocked" && payload.emailDeliveryReason) {
        setDeliveryNote(
          t("auth.verifyEmail.resendFailed", {
            defaultValue: "Could not send the confirmation email. Try again in a moment.",
          }),
        );
        setResendState("failed");
      }
    } catch {
      setResendState("failed");
      setDeliveryNote(t("auth.errors.networkError"));
    } finally {
      setSending(false);
    }
  };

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

        <Button className="w-full" type="button" onClick={() => void resend()} disabled={!email || sending}>
          {sending ? t("common.loading", { defaultValue: "Loading…" }) : t("auth.verifyEmail.resend")}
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
