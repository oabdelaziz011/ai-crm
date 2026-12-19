import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { supabase } from "@/lib/supabase";
import { Button } from "@/components/ui/button";
import {
  remainingVerificationResendSeconds,
  startVerificationResendCooldown,
  verificationDeliverySucceeded,
} from "@/lib/verify-email-resend";

export function EmailVerificationBanner() {
  const { t, i18n } = useTranslation("common");
  const [status, setStatus] = useState<string | null>(null);
  const [cooldown, setCooldown] = useState(0);
  const session = (() => {
    try {
      const raw = localStorage.getItem("valueor.first-party.session");
      return raw ? JSON.parse(raw) as { verificationRequired?: boolean; graceEndsAt?: string | null; user?: { email?: string } } : null;
    } catch {
      return null;
    }
  })();
  const email = session?.user?.email?.trim() ?? "";

  useEffect(() => {
    if (!email) return;
    const tick = () => setCooldown(remainingVerificationResendSeconds(email));
    tick();
    const timer = window.setInterval(tick, 250);
    return () => window.clearInterval(timer);
  }, [email]);

  if (!session?.verificationRequired) return null;

  const resend = async () => {
    if (!email || remainingVerificationResendSeconds(email) > 0) return;
    const origin = String(import.meta.env?.VITE_API_SERVER_URL ?? "").replace(/\/$/, "");
    const response = await fetch(`${origin}/api/first-party/resend-verification`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email }),
    });
    const payload = (await response.json().catch(() => ({}))) as {
      emailDelivery?: string;
      retryAfterSeconds?: number;
    };
    const wait = Number(payload.retryAfterSeconds);
    startVerificationResendCooldown(email, Number.isFinite(wait) && wait > 0 ? wait : 60);
    setCooldown(remainingVerificationResendSeconds(email));
    setStatus(
      response.ok && verificationDeliverySucceeded(payload.emailDelivery)
        ? t("auth.verifyEmail.resent")
        : t("auth.verifyEmail.resendFailed"),
    );
    await supabase.auth.getSession();
  };

  return (
    <div className="relative z-[80] border-b border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p>
          {session.graceEndsAt
            ? t("auth.verifyEmail.legacyPrompt", {
                date: new Date(session.graceEndsAt).toLocaleDateString(
                  i18n.language?.toLowerCase().startsWith("ar") ? "ar-EG-u-nu-latn" : "en-GB",
                  { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" },
                ),
              })
            : t("auth.verifyEmail.prompt")}
        </p>
        <Button type="button" size="sm" variant="outline" disabled={cooldown > 0} onClick={() => void resend()}>
          {cooldown > 0 ? t("auth.verifyEmail.resendIn", { seconds: cooldown }) : t("auth.verifyEmail.resend")}
        </Button>
      </div>
      {status ? <p className="mt-2">{status}</p> : null}
    </div>
  );
}
