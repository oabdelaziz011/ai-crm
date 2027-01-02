import { useTranslation } from "react-i18next";

export function PublicPaymentReturnPage() {
  const { t } = useTranslation("common");
  const status = typeof window === "undefined" ? "" : new URLSearchParams(window.location.search).get("status");
  const cancelled = status === "cancel";

  return (
    <main className="mx-auto flex min-h-screen max-w-lg flex-col justify-center gap-3 px-6 py-16">
      <h1 className="text-2xl font-semibold">{t("paymentReturn.title")}</h1>
      <p className="text-sm text-muted-foreground">
        {cancelled ? t("paymentReturn.cancel") : t("paymentReturn.success")}
      </p>
      <p className="text-sm text-muted-foreground">{t("paymentReturn.note")}</p>
    </main>
  );
}
