import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Link } from "wouter";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/hooks/use-toast";
import { loadCompanyPaymentModules, saveCompanyPaymentModule } from "@/lib/payments/company-payments-api";

export function ModuleOnlinePaymentSetting({
  module,
}: {
  module: "restaurant" | "products" | "reservations";
}) {
  const { t } = useTranslation("common");
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: ["company-payment-modules"],
    queryFn: loadCompanyPaymentModules,
  });
  const save = useMutation({
    mutationFn: (enabled: boolean) => saveCompanyPaymentModule(module, enabled),
    onSuccess: (data) => queryClient.setQueryData(["company-payment-modules"], data),
    onError: (error: Error) => toast({ title: t("companyPayments.moduleSaveFailed"), description: error.message, variant: "destructive" }),
  });
  const verified = query.data?.verified === true;
  const enabled = query.data?.[module] === true;

  return (
    <div className="rounded-xl border p-4">
      <div className="flex items-start justify-between gap-4">
        <div>
          <p className="text-sm font-medium">{t("companyPayments.moduleTitle")}</p>
          <p className="mt-1 text-xs text-muted-foreground">{t(`companyPayments.moduleHint.${module}`)}</p>
          {!verified ? (
            <p className="mt-2 text-xs text-muted-foreground">
              {t("companyPayments.moduleNeedsGateway")}{" "}
              <Link href="~/dashboard/workspace?tab=payments" className="font-medium text-primary underline-offset-4 hover:underline">
                {t("companyPayments.openSettings")}
              </Link>
            </p>
          ) : null}
        </div>
        <Switch
          checked={enabled}
          disabled={!verified || save.isPending || query.isPending}
          onCheckedChange={(checked) => save.mutate(checked)}
          aria-label={t("companyPayments.moduleTitle")}
        />
      </div>
    </div>
  );
}
