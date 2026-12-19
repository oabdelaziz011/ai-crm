import { useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useLocation } from "wouter";
import { CompanyOnboardingWizard } from "@/components/companies/company-onboarding-wizard";
import { useAuth } from "@/context/auth-context";
import { useOnboardOwnCompany } from "@/hooks/companies/use-company-onboarding";
import { useToast } from "@/hooks/use-toast";
import {
  clearAwaitingCompanyMembership,
  clearCompanyOnboardingCompleted,
  clearPendingCompanyOnboarding,
  companyOnboardingValuesFromPayload,
  isAwaitingCompanyMembership,
  loadPendingCompanyOnboarding,
  markCompanyOnboardingCompleted,
  savePendingCompanyOnboarding,
  shouldOpenFirstTimeCompanyOnboarding,
  wasCompanyOnboardingJustCompleted,
  type CompanyOnboardingValues,
} from "@/lib/companies/onboarding";
import { supabase } from "@/lib/supabase";
import { persistPreferredLanguage } from "@/lib/i18n/persist-preferred-language";
import { resolveBootstrapAppLanguage } from "@/lib/i18n/resolve-app-language";
import { isPublicUnauthenticatedPath, RESET_PASSWORD_PATH } from "@/lib/auth-redirect";
import {
  clearPendingOnboardingBranches,
  loadPendingOnboardingBranches,
  savePendingOnboardingBranches,
} from "@/lib/companies/onboarding/branch-draft-storage";
import { saveOnboardingBranches } from "@/lib/companies/onboarding/save-onboarding-branches";
import {
  clearServerPendingCompanyOnboarding,
  loadServerPendingCompanyOnboarding,
} from "@/lib/companies/onboarding/pending-onboarding-server";
import { navigateToCompanyWorkspace } from "@/lib/platform/platform-admin-context";
import { registrationSuccessLoginUrl } from "@/lib/platform/registration-success-url";
import { CompanyWorkspaceReady } from "@/components/companies/company-workspace-ready";
import { readFirstPartyAccessClaims } from "@/lib/auth/first-party-access-claims";

/**
 * Only for users who signed up but never got a company (e.g. email-confirm path).
 * Registration that already called onboard_own_company must NOT land here empty —
 * applyCompanyMembership + company_id + completed marker prevent that.
 */
export function FirstTimeCompanyOnboardingGate({
  children,
}: {
  children: React.ReactNode;
}) {
  const { t, i18n } = useTranslation("common");
  const { toast } = useToast();
  const [location, setLocation] = useLocation();
  const {
    user,
    profile,
    company,
    session,
    isLoading,
    isRefreshing,
    isSuperAdmin,
    refreshAuthContext,
    applyCompanyMembership,
  } = useAuth();
  const onboard = useOnboardOwnCompany();
  const onboardRef = useRef(onboard);
  onboardRef.current = onboard;
  const [wizardOpen, setWizardOpen] = useState(false);
  const [readyUrl, setReadyUrl] = useState("");
  const [readySubdomain, setReadySubdomain] = useState("");
  const [pendingBusy, setPendingBusy] = useState(false);
  const [wizardPrefill, setWizardPrefill] = useState<Partial<CompanyOnboardingValues> | null>(
    null,
  );
  const pendingTriedRef = useRef(false);
  const identityRecheckRef = useRef(false);

  const sessionUser = user as
    | (typeof user & { companyId?: string | null; isSuperAdmin?: boolean })
    | null;
  const accessClaims = readFirstPartyAccessClaims(
    typeof session?.access_token === "string" ? session.access_token : null,
  );
  const sessionCompanyId =
    (typeof sessionUser?.companyId === "string" && sessionUser.companyId.trim()
      ? sessionUser.companyId.trim()
      : null) || accessClaims.companyId;

  const settledCompanyId =
    (typeof profile?.company_id === "string" && profile.company_id.trim()
      ? profile.company_id.trim()
      : null) ||
    (typeof company?.id === "string" && company.id.trim() ? company.id.trim() : null) ||
    sessionCompanyId;

  const isSuperAdminUser = Boolean(
    isSuperAdmin || profile?.is_super_admin || sessionUser?.isSuperAdmin === true,
  );
  const isIdentityPending = Boolean(user) && (isLoading || isRefreshing);

  const needsOnboarding = shouldOpenFirstTimeCompanyOnboarding({
    isAuthLoading: isLoading,
    isIdentityPending,
    isAuthenticated: Boolean(user),
    companyId: settledCompanyId,
    isSuperAdmin: isSuperAdminUser,
  });

  useEffect(() => {
    if (!settledCompanyId) return;
    clearPendingCompanyOnboarding();
    clearAwaitingCompanyMembership();
    clearCompanyOnboardingCompleted();
    pendingTriedRef.current = false;
    identityRecheckRef.current = false;
    setWizardOpen(false);
    setPendingBusy(false);
    setWizardPrefill(null);
  }, [settledCompanyId]);

  useEffect(() => {
    if (!needsOnboarding) {
      setWizardOpen(false);
      setPendingBusy(false);
      return;
    }
    if (isPublicUnauthenticatedPath(location) || location === RESET_PASSWORD_PATH) {
      return;
    }

    // Register just finished successfully — never flash a second empty wizard while
    // profile.company_id catches up from the server.
    if (wasCompanyOnboardingJustCompleted()) {
      setWizardOpen(false);
      if (!identityRecheckRef.current) {
        identityRecheckRef.current = true;
        setPendingBusy(true);
        void refreshAuthContext().finally(() => {
          setPendingBusy(false);
        });
      }
      return;
    }

    // Auto-finish from the registration draft on this browser or the server copy.
    // Email confirmation on another device has no local draft.
    if (!pendingTriedRef.current) {
      pendingTriedRef.current = true;
      setPendingBusy(true);
      setWizardOpen(false);
      void (async () => {
        let pending = loadPendingCompanyOnboarding();
        if (!pending) {
          const remote = await loadServerPendingCompanyOnboarding();
          if (remote?.payload) {
            pending = remote.payload;
            savePendingCompanyOnboarding(remote.payload);
            if (remote.branches?.length) savePendingOnboardingBranches(remote.branches);
          }
        }
        if (!pending) {
          if (!identityRecheckRef.current) {
            identityRecheckRef.current = true;
            void refreshAuthContext().finally(() => {
              setPendingBusy(false);
            });
            return;
          }
          setPendingBusy(false);
          return;
        }
        setWizardPrefill(companyOnboardingValuesFromPayload(pending));
        try {
          const lang = resolveBootstrapAppLanguage();
          await persistPreferredLanguage(lang);
          await i18n.changeLanguage(lang);
        } catch {
          /* best-effort */
        }
        try {
          const result = await onboardRef.current.mutateAsync(pending);
          applyCompanyMembership({
            companyId: result.companyId,
            companyName: result.company?.name ?? pending.name,
          });
          const drafts = loadPendingOnboardingBranches();
          if (drafts?.length) {
            try {
              await saveOnboardingBranches({
                companyId: result.companyId,
                drafts,
                timezone: pending.timezone || "UTC",
                city: pending.city || "",
                country: pending.country || "",
              });
              clearPendingOnboardingBranches();
            } catch {
              toast({
                title: t("auth.register.branches.saveFailed"),
              });
            }
          }
          clearPendingCompanyOnboarding();
          clearAwaitingCompanyMembership();
          markCompanyOnboardingCompleted();
          await clearServerPendingCompanyOnboarding();
          await supabase.auth.refreshSession();
          await refreshAuthContext();
          const subdomain = result.company?.subdomain?.trim() ?? "";
          const loginOrigin = registrationSuccessLoginUrl(result.company?.subdomain) ?? "";
          toast({
            title: t("auth.register.successTitle"),
            description: loginOrigin
              ? t("auth.register.successOnboardingWithHost", {
                  host: loginOrigin,
                  defaultValue: "Your company workspace is ready: {{host}}",
                })
              : t("auth.register.successOnboardingDescription", {
                  defaultValue: "Your account and company are ready.",
                }),
          });
          if (subdomain && loginOrigin) {
            // After email confirm → login → company create: land on the system company host.
            setReadySubdomain(subdomain);
            setReadyUrl(loginOrigin);
            void navigateToCompanyWorkspace(subdomain);
            return;
          }
        } catch (error) {
          const message = error instanceof Error ? error.message : "";
          if (message === "company_already_assigned") {
            const drafts = loadPendingOnboardingBranches();
            if (drafts?.length && user?.id) {
              const { data: row } = await supabase
                .from("profiles")
                .select("company_id, timezone")
                .eq("id", user.id)
                .maybeSingle();
              const companyId = row?.company_id;
              if (companyId) {
                try {
                  await saveOnboardingBranches({
                    companyId,
                    drafts,
                    timezone: row.timezone || pending.timezone || "UTC",
                    city: pending.city || "",
                    country: pending.country || "",
                  });
                  clearPendingOnboardingBranches();
                } catch {
                  toast({
                    title: t("auth.register.branches.saveFailed"),
                  });
                }
              }
            }
            clearPendingCompanyOnboarding();
            clearAwaitingCompanyMembership();
            markCompanyOnboardingCompleted();
            await clearServerPendingCompanyOnboarding();
            await supabase.auth.refreshSession();
            await refreshAuthContext();
            return;
          }
          // Keep draft; open wizard prefilled so the user does not retype everything.
          clearAwaitingCompanyMembership();
          setWizardOpen(true);
        } finally {
          setPendingBusy(false);
        }
      })();
      return;
    }

    if (pendingTriedRef.current && !pendingBusy) {
      const pending = loadPendingCompanyOnboarding();
      if (pending) {
        setWizardPrefill(companyOnboardingValuesFromPayload(pending));
        setWizardOpen(true);
        return;
      }
      if (isAwaitingCompanyMembership()) {
        clearAwaitingCompanyMembership();
      }
      setWizardPrefill(null);
      setWizardOpen(true);
    }
  }, [
    needsOnboarding,
    location,
    refreshAuthContext,
    applyCompanyMembership,
    t,
    toast,
    i18n,
  ]);

  if (Boolean(user) && (isLoading || isRefreshing) && !settledCompanyId && !isSuperAdminUser) {
    if (isPublicUnauthenticatedPath(location) || location === RESET_PASSWORD_PATH) {
      return <>{children}</>;
    }
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-background px-6 text-center">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      </div>
    );
  }

  if (readyUrl) {
    return (
      <div className="mx-auto flex min-h-screen max-w-lg items-center px-6">
        <CompanyWorkspaceReady
          loginUrl={readyUrl}
          onContinue={() => {
            void navigateToCompanyWorkspace(readySubdomain);
          }}
        />
      </div>
    );
  }

  if (!needsOnboarding) {
    return <>{children}</>;
  }

  if (isPublicUnauthenticatedPath(location) || location === RESET_PASSWORD_PATH) {
    return <>{children}</>;
  }

  return (
    <>
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-background px-6 text-center">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
        <div>
          <p className="text-base font-semibold">{t("companyOnboarding.gateTitle")}</p>
          <p className="mt-1 text-sm text-muted-foreground">
            {pendingBusy
              ? t("auth.register.finishingCompany", {
                  defaultValue: "Finishing your company setup…",
                })
              : t("companyOnboarding.gateBody")}
          </p>
        </div>
      </div>
      <CompanyOnboardingWizard
        open={wizardOpen && !pendingBusy}
        mode="first_time"
        initialValues={wizardPrefill ?? undefined}
        onOpenChange={() => {
          /* first-time cannot dismiss without completing */
        }}
        onCompleted={async (company) => {
          applyCompanyMembership({
            companyId: company.id,
            companyName: company.name,
          });
          clearPendingCompanyOnboarding();
          clearAwaitingCompanyMembership();
          markCompanyOnboardingCompleted();
          await clearServerPendingCompanyOnboarding();
          await supabase.auth.refreshSession();
          await refreshAuthContext();
          const subdomain = company.subdomain?.trim() ?? "";
          const loginOrigin = registrationSuccessLoginUrl(company.subdomain) ?? "";
          if (subdomain && loginOrigin) {
            setReadySubdomain(subdomain);
            setReadyUrl(loginOrigin);
            void navigateToCompanyWorkspace(subdomain);
          }
        }}
      />
    </>
  );
}
