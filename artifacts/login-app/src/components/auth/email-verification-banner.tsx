import { useState } from "react";
import { useTranslation } from "react-i18next";
import { supabase } from "@/lib/supabase";
import { Button } from "@/components/ui/button";

export function EmailVerificationBanner() {
  const { t, i18n } = useTranslation("common");
  const [status, setStatus] = useState<string | null>(null);
  const session = (() => {
    try {
      const raw = localStorage.getItem("valueor.first-party.session");
      return raw ? JSON.parse(raw) as { verificationRequired?: boolean; graceEndsAt?: string | null; user?: { email?: string } } : null;
    } catch {
      return null;
    }
  })();

  if (!session?.verificationRequired) return null;

  const resend = async () => {
    const email = session.user?.email?.trim();
    if (!email) return;
    const origin = String(import.meta.env?.VITE_API_SERVER_URL ?? "").replace(/\/$/, "");
    await fetch(`${origin}/api/first-party/resend-verification`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email }),
    });
    setStatus(t("auth.verifyEmail.resent"));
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
        <Button type="button" size="sm" variant="outline" onClick={() => void resend()}>
          {t("auth.verifyEmail.resend")}
        </Button>
      </div>
      {status ? <p className="mt-2">{status}</p> : null}
    </div>
  );
}
