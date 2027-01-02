import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { loadCountryPaymentRecommendation } from "@/lib/payments/company-payments-api";

export function PaymentGatewayRecommendation(props: { country: string }) {
  const { t } = useTranslation("common");
  const country = props.country.trim();
  const query = useQuery({
    queryKey: ["company-payment-recommendation", country],
    enabled: country.length > 0,
    queryFn: () => loadCountryPaymentRecommendation(country),
  });

  if (!country) return null;
  if (query.isLoading) return <p className="text-sm text-muted-foreground">{t("companyPayments.loadingRecommendation")}</p>;
  if (query.error) return <Alert variant="destructive"><AlertDescription>{(query.error as Error).message}</AlertDescription></Alert>;

  const recommendation = query.data;
  const providers = recommendation?.providers ?? [];
  const recommended = providers.find((item) => item.provider === recommendation?.recommended_provider) ?? null;
  const available = providers.filter((item) => item.implemented && item.provider !== "sandbox");
  const unavailable = providers.filter((item) => !item.implemented);

  return (
    <section className="grid gap-3 rounded-xl border p-4">
      <div>
        <h4 className="text-base font-semibold">{t("companyPayments.recommendedGateway")}</h4>
        <p className="text-sm text-muted-foreground">{t("companyPayments.recommendationHint")}</p>
      </div>
      <p className="text-sm">
        {t("companyPayments.businessCountry")}: {recommendation?.country_name ?? recommendation?.country_code ?? country}
      </p>
      <p className="text-sm">
        {t("companyPayments.recommendedGateway")}:{" "}
        {recommended
          ? recommended.display_name ?? t(`companyPayments.providers.${recommended.provider}`)
          : t("companyPayments.noRecommendedGateway")}
      </p>
      <p className="text-sm">
        {t("companyPayments.supportedCurrencies")}:{" "}
        {recommended?.documented_currencies?.length
          ? recommended.documented_currencies.join(", ")
          : recommendation?.default_currency ?? t("companyPayments.currenciesUnverified")}
      </p>
      <p className="text-sm">
        {t("companyPayments.availableGateways")}:{" "}
        {available.length
          ? available.map((item) => item.display_name ?? t(`companyPayments.providers.${item.provider}`)).join(", ")
          : t("companyPayments.noAvailableGateway")}
      </p>
      {recommended?.methods?.length ? (
        <p className="text-sm">
          {t("companyPayments.methods")}: {recommended.methods.map((method) => t(`companyPayments.methodNames.${method}`)).join(", ")}
        </p>
      ) : null}
      {unavailable.map((item) => (
        <Alert key={item.provider}>
          <AlertDescription>
            {(item.display_name ?? t(`companyPayments.providers.${item.provider}`))}:{" "}
            {item.availability_reason ?? t("companyPayments.providerNotReady")}
          </AlertDescription>
        </Alert>
      ))}
    </section>
  );
}
