import { useMemo, useState } from "react";
import { Link, useSearch } from "wouter";
import { useTranslation } from "react-i18next";
import { AuthLayout } from "@/components/layout/auth-layout";
import { Button } from "@/components/ui/button";

export default function VerifyEmail() {
  const { t } = useTranslation("common");
  const search = useSearch();
  const email = useMemo(() => new URLSearchParams(search).get("email")?.trim() ?? "", [search]);
  const [status, setStatus] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  const resend = async () => {
    if (!email || sending) return;
    setSending(true);
    setStatus(null);
    try {
      const origin = String(import.meta.env?.VITE_API_SERVER_URL ?? "").replace(/\/$/, "");
      await fetch(`${origin}/api/first-party/resend-verification`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
      setStatus(t("auth.verifyEmail.resent"));
    } catch {
      setStatus(t("auth.errors.networkError"));
    } finally {
      setSending(false);
    }
  };

  return (
    <AuthLayout title={t("auth.verifyEmail.title")} subtitle={t("auth.verifyEmail.subtitle")}>
      <p className="text-sm text-muted-foreground">{t("auth.verifyEmail.description")}</p>
      {email ? <p className="mt-3 text-sm font-medium text-foreground">{email}</p> : null}
      <p className="mt-3 text-sm text-muted-foreground">{t("auth.verifyEmail.nextStep")}</p>
      <Button className="mt-6 w-full" type="button" onClick={() => void resend()} disabled={!email || sending}>
        {t("auth.verifyEmail.resend")}
      </Button>
      {status ? <p className="mt-3 text-sm text-foreground">{status}</p> : null}
      <div className="mt-6 text-center text-sm">
        <Link href="/login" className="font-medium text-primary hover:text-primary/80">
          {t("auth.verifyEmail.backToLogin")}
        </Link>
      </div>
    </AuthLayout>
  );
}
