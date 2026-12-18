import { Button } from "@/components/ui/button";
import { useTranslation } from "react-i18next";
import { copyRegistrationLoginUrl } from "@/lib/platform/registration-success-url";

export function CompanyWorkspaceReady({
  loginUrl,
  onContinue,
}: {
  loginUrl: string;
  onContinue: () => void;
}) {
  const { t } = useTranslation("common");
  return (
    <div className="space-y-4 rounded-2xl border border-border bg-card p-5 text-start">
      <div>
        <h2 className="text-lg font-semibold">
          {t("auth.register.successTitle", { defaultValue: "Company workspace ready" })}
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          {t("auth.register.successOnboardingWithHost", {
            host: loginUrl,
            defaultValue: "Your company workspace is ready: {{host}}",
          })}
        </p>
      </div>
      <p className="break-all font-medium" dir="ltr">
        {loginUrl}
      </p>
      <p className="text-xs text-muted-foreground">
        {t("platformAdmin.domainAssigned", {
          defaultValue: "Assigned. DNS and TLS are verified separately before this URL is treated as live.",
        })}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          onClick={() => {
            void copyRegistrationLoginUrl(loginUrl, navigator.clipboard);
          }}
        >
          {t("platformAdmin.copyLoginUrl", { defaultValue: "Copy login URL" })}
        </Button>
        <Button type="button" onClick={onContinue}>
          {t("auth.register.openCompanyWorkspace", { defaultValue: "Open company workspace" })}
        </Button>
      </div>
    </div>
  );
}
