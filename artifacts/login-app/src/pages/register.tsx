import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation } from "wouter";
import { useTranslation } from "react-i18next";
import { ArrowLeft, ArrowRight, Check, Loader2, UserPlus } from "lucide-react";
import { AuthLayout } from "@/components/layout/auth-layout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/context/auth-context";
import { useAuthErrorMessage } from "@/hooks/use-auth-error-message";
import { useOnboardOwnCompany } from "@/hooks/companies/use-company-onboarding";
import { navigateToCompanyWorkspace } from "@/lib/platform/platform-admin-context";
import { registrationSuccessLoginUrl } from "@/lib/platform/registration-success-url";
import { CompanyWorkspaceReady } from "@/components/companies/company-workspace-ready";
import { usePlans } from "@/hooks/use-plans";
import { useToast } from "@/hooks/use-toast";
import { AUTH_CONTROL_CLASS } from "@/lib/auth/auth-field-styles";
import { resolveAuthErrorKey } from "@/lib/auth-errors";
import { PasswordStrengthMeter } from "@/components/auth/password-strength-meter";
import { CompanyAcquisitionSourceField } from "@/components/companies/company-acquisition-source-field";
import { PaymentGatewayRecommendation } from "@/components/payments/payment-gateway-recommendation";
import { OnboardingBranchesStep } from "@/components/companies/onboarding-branches-step";
import { OnboardingPhoneField } from "@/components/companies/onboarding-phone-field";
import { persistPreferredLanguage } from "@/lib/i18n/persist-preferred-language";
import {
  rememberVerificationDelivery,
  startVerificationResendCooldown,
} from "@/lib/verify-email-resend";
import { isAppLanguage } from "@/lib/i18n/resolve-app-language";
import {
  clearAwaitingCompanyMembership,
  clearPendingCompanyOnboarding,
  COMPANY_BUSINESS_TYPES,
  COMPANY_INDUSTRIES,
  COMPANY_ONBOARDING_CURRENCIES,
  OWNER_JOB_TITLE_OPTIONS,
  buildCompanyOnboardingPayload,
  buildOwnerDisplayName,
  emptyCompanyOnboardingValues,
  markAwaitingCompanyMembership,
  markCompanyOnboardingCompleted,
  ONBOARDING_PHONE_DEFAULT_REGION,
  resolveOnboardingPhoneE164,
  savePendingCompanyOnboarding,
  syncOwnerFromAccount,
  validateCompanyOnboardingStep,
  validateOnboardingPhoneInput,
  type CompanyOnboardingFieldErrors,
  type CompanyOnboardingValues,
  type OnboardingPlanChoice,
} from "@/lib/companies/onboarding";
import { supabase } from "@/lib/supabase";
import {
  COMPANY_GEO_COUNTRIES,
  geoLabel,
  getCitiesForCountry,
  withLegacyOption,
} from "@/lib/companies/geo";
import { PROFILE_TIMEZONE_OPTIONS } from "@/lib/profile-timezones";
import { cn } from "@/lib/utils";
import {
  createBranchDraft,
  validateBranchDrafts,
  type BranchDraft,
} from "@/lib/companies/onboarding/branch-draft";
import {
  clearPendingOnboardingBranches,
  loadPendingOnboardingBranches,
  savePendingOnboardingBranches,
} from "@/lib/companies/onboarding/branch-draft-storage";
import { saveOnboardingBranches } from "@/lib/companies/onboarding/save-onboarding-branches";
import { composePersonName, validatePersonNameParts } from "@/lib/profile/person-name";

type RegisterStepId = "account" | "company" | "business" | "branches" | "plan" | "review";

const REGISTER_STEPS: readonly RegisterStepId[] = [
  "account",
  "company",
  "business",
  "branches",
  "plan",
  "review",
] as const;

type AccountDraft = {
  firstName: string;
  middleName: string;
  lastName: string;
  jobTitle: string;
  email: string;
  password: string;
  phone: string;
  phoneRegion: string;
};

type AccountFieldErrors = Partial<Record<keyof AccountDraft | "phoneRegion" | "fullName", string>>;

function RequiredMark() {
  return <span className="text-destructive"> *</span>;
}

function FieldError({ message }: { message?: string }) {
  if (!message) return null;
  return <p className="mt-1 text-xs text-destructive">{message}</p>;
}

function splitFullName(fullName: string): { first: string; last: string } {
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return { first: "", last: "" };
  if (parts.length === 1) return { first: parts[0], last: parts[0] };
  return { first: parts[0], last: parts.slice(1).join(" ") };
}

function ownerJobTitleLabel(
  value: string,
  translate: (key: string) => string,
): string {
  const option = OWNER_JOB_TITLE_OPTIONS.find((item) => item.value === value);
  return option
    ? translate(`companyOnboarding.ownerJobTitles.${option.i18nKey}`)
    : value;
}

const REGISTER_FIELD_IDS: Record<string, string> = {
  firstName: "reg-first-name",
  middleName: "reg-middle-name",
  lastName: "reg-last-name",
  jobTitle: "reg-job-title",
  email: "reg-email",
  password: "reg-password",
  phone: "reg-phone",
  name: "reg-name",
  legalName: "reg-legal",
  businessType: "reg-business-type",
  industry: "reg-industry",
  contactEmail: "reg-contact-email",
  contactPhone: "reg-contact-phone",
  website: "reg-website",
  country: "reg-country",
  city: "reg-city",
  address: "reg-address",
  timezone: "reg-timezone",
  currency: "reg-currency",
};

function scrollToFirstError(fieldKey: string | undefined) {
  if (!fieldKey) return;
  const id = REGISTER_FIELD_IDS[fieldKey];
  if (!id) return;
  requestAnimationFrame(() => {
    document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "center" });
    document.getElementById(id)?.focus?.();
  });
}

const MIN_PASSWORD_LENGTH = 8;

function validateAccountStep(account: AccountDraft): AccountFieldErrors {
  const errors: AccountFieldErrors = {
    ...validatePersonNameParts(account),
  };
  if (!account.jobTitle.trim()) errors.jobTitle = "required";
  const phoneCheck = validateOnboardingPhoneInput({
    phone: account.phone,
    region: account.phoneRegion || ONBOARDING_PHONE_DEFAULT_REGION,
    required: true,
  });
  if (phoneCheck.code === "empty") errors.phone = "required";
  else if (phoneCheck.code === "phone_region_required") errors.phone = "phoneRegionRequired";
  else if (phoneCheck.code !== "ok") errors.phone = "invalidPhone";
  if (!account.email.trim()) errors.email = "required";
  else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(account.email.trim())) {
    errors.email = "emailInvalid";
  }
  if (!account.password) errors.password = "required";
  else if (account.password.length < MIN_PASSWORD_LENGTH) errors.password = "passwordMin";
  return errors;
}

function isAccountStepValid(account: AccountDraft): boolean {
  return Object.keys(validateAccountStep(account)).length === 0;
}

function accountErrorMessage(
  field: keyof AccountDraft | "fullName",
  code: string | undefined,
  translate: (key: string, options?: Record<string, string>) => string,
): string | undefined {
  if (!code) return undefined;
  if (field === "password") {
    if (code === "weakPassword") return translate("auth.errors.weakPassword");
    if (code === "required") {
      return translate("companyOnboarding.validation.required", {
        defaultValue: translate("auth.validation.passwordMinNew"),
      });
    }
    return translate("auth.validation.passwordMinNew");
  }
  if (field === "email") {
    if (code === "emailAlreadyExists") return translate("auth.errors.emailAlreadyExists");
    if (code === "emailInvalid" || code === "invalidEmail") {
      return translate("auth.validation.email");
    }
    return translate(`companyOnboarding.validation.${code}`, { defaultValue: code });
  }
  if (field === "phone" || field === "phoneRegion") {
    if (code === "invalidPhone") {
      return translate("companyOnboarding.validation.invalidPhone", {
        defaultValue: translate("forms.customer.invalidPhone"),
      });
    }
    if (code === "phoneRegionRequired") {
      return translate("companyOnboarding.validation.phoneRegionRequired", {
        defaultValue: translate("forms.customer.phoneRegionRequired"),
      });
    }
    return translate(`companyOnboarding.validation.${code}`, {
      defaultValue: translate("companyOnboarding.validation.required"),
    });
  }
  if (field === "firstName" || field === "middleName" || field === "lastName" || field === "fullName") {
    if (code === "tooLong") return translate("auth.validation.nameTooLong");
    if (field === "firstName") return translate("auth.validation.firstName");
    if (field === "middleName") return translate("auth.validation.middleName");
    if (field === "lastName") return translate("auth.validation.lastName");
  }
  return translate(`companyOnboarding.validation.${code}`, { defaultValue: code });
}

function syncFromAccount(
  values: CompanyOnboardingValues,
  account: AccountDraft,
): CompanyOnboardingValues {
  return syncOwnerFromAccount(
    values,
    {
      firstName: account.firstName,
      middleName: account.middleName,
      lastName: account.lastName,
      email: account.email,
      phone: account.phone,
      phoneRegion: account.phoneRegion,
      jobTitle: account.jobTitle,
    },
    splitFullName,
    buildOwnerDisplayName,
  );
}

export default function Register() {
  const { t, i18n } = useTranslation("common");
  const isRtl = i18n.dir() === "rtl";
  const [, setLocation] = useLocation();
  const { toast } = useToast();
  const { user, profile, isLoading, signUp, refreshAuthContext, applyCompanyMembership } =
    useAuth();
  const authErrorMessage = useAuthErrorMessage();
  const onboard = useOnboardOwnCompany();
  const { data: plans = [] } = usePlans();
  const submittingRef = useRef(false);
  const accountRef = useRef<AccountDraft>({
    firstName: "",
    middleName: "",
    lastName: "",
    jobTitle: "Owner",
    email: "",
    password: "",
    phone: "",
    phoneRegion: ONBOARDING_PHONE_DEFAULT_REGION,
  });

  const [stepIndex, setStepIndex] = useState(0);
  const [account, setAccount] = useState<AccountDraft>({
    firstName: "",
    middleName: "",
    lastName: "",
    jobTitle: "Owner",
    email: "",
    password: "",
    phone: "",
    phoneRegion: ONBOARDING_PHONE_DEFAULT_REGION,
  });
  const [accountAttempted, setAccountAttempted] = useState(false);
  const [accountErrors, setAccountErrors] = useState<AccountFieldErrors>({});
  const [values, setValues] = useState<CompanyOnboardingValues>(() =>
    emptyCompanyOnboardingValues({ timezone: "Asia/Riyadh", currency: "SAR" }),
  );
  const [fieldErrors, setFieldErrors] = useState<CompanyOnboardingFieldErrors>({});
  const [rootError, setRootError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [workspaceReadyUrl, setWorkspaceReadyUrl] = useState("");
  const [workspaceSubdomain, setWorkspaceSubdomain] = useState("");
  const [branchDrafts, setBranchDrafts] = useState<BranchDraft[]>(
    () => loadPendingOnboardingBranches() ?? [],
  );
  const [branchErrors, setBranchErrors] = useState<
    Record<string, Partial<Record<"name" | "address" | "locationUrl" | "hours", "required" | "invalidUrl" | "invalidHours" | "duplicateName">>>
  >({});

  accountRef.current = account;
  const accountValid = isAccountStepValid(account);

  const step = REGISTER_STEPS[stepIndex] ?? "account";
  const basicPlan = useMemo(
    () => plans.find((plan) => /basic/i.test(plan.name ?? "")) ?? plans[0] ?? null,
    [plans],
  );

  useEffect(() => {
    // Only leave register once the user already has a company — never interrupt
    // an in-progress signup/onboard attempt just because a session appeared.
    if (!user || isSubmitting) return;
    if (profile?.company_id && !workspaceReadyUrl) {
      setLocation("/dashboard");
    }
  }, [user, isSubmitting, profile?.company_id, setLocation, workspaceReadyUrl]);

  const patchAccount = (partial: Partial<AccountDraft>) => {
    setAccount((prev) => {
      const next = { ...prev, ...partial };
      accountRef.current = next;
      return next;
    });
    setAccountErrors((prev) => {
      const next = { ...prev };
      for (const key of Object.keys(partial) as Array<keyof AccountDraft>) {
        delete next[key];
      }
      return next;
    });
    setRootError(null);
  };

  const validateAccountField = (field: keyof AccountDraft, draft?: AccountDraft) => {
    const source = draft ?? accountRef.current;
    const errors = validateAccountStep(source);
    setAccountErrors((prev) => {
      const next = { ...prev };
      if (errors[field]) next[field] = errors[field];
      else delete next[field];
      return next;
    });
  };

  const runAccountValidation = (draft = accountRef.current): AccountFieldErrors => {
    const errors = validateAccountStep(draft);
    setAccountErrors(errors);
    setAccountAttempted(true);
    return errors;
  };

  const patch = (partial: Partial<CompanyOnboardingValues>) => {
    setValues((prev) => ({ ...prev, ...partial }));
    setFieldErrors({});
    setRootError(null);
  };

  const goToStep = (next: RegisterStepId) => {
    const index = REGISTER_STEPS.indexOf(next);
    if (index >= 0) setStepIndex(index);
  };

  const handleBack = () => {
    if (stepIndex === 0 || isSubmitting) return;
    setStepIndex((index) => Math.max(0, index - 1));
  };

  const handleNext = () => {
    if (step === "account") {
      const errors = runAccountValidation(accountRef.current);
      if (Object.keys(errors).length > 0) {
        scrollToFirstError(Object.keys(errors)[0]);
        return;
      }
      setValues((prev) => syncFromAccount(prev, accountRef.current));
      setStepIndex(1);
      return;
    }

    if (step === "company" || step === "business") {
      const errors = validateCompanyOnboardingStep(step, values);
      setFieldErrors(errors);
      if (Object.keys(errors).length > 0) {
        scrollToFirstError(Object.keys(errors)[0]);
        return;
      }
      if (step === "business") {
        setBranchDrafts((current) => {
          if (current.some((draft) => draft.isMain)) return current;
          // Leave name/address/maps empty — the user enters them manually.
          const seeded = [createBranchDraft({ isMain: true })];
          savePendingOnboardingBranches(seeded);
          return seeded;
        });
      }
    }

    if (step === "branches") {
      const result = validateBranchDrafts(branchDrafts);
      setBranchErrors(result.byId);
      if (!result.ok) return;
      savePendingOnboardingBranches(branchDrafts);
    }

    setStepIndex((index) => Math.min(REGISTER_STEPS.length - 1, index + 1));
  };

  const handleCreate = async () => {
    if (submittingRef.current || isSubmitting) return;
    submittingRef.current = true;
    setIsSubmitting(true);
    setRootError(null);

    try {
      const accountCheck = runAccountValidation(accountRef.current);
      if (Object.keys(accountCheck).length > 0) {
        setStepIndex(0);
        scrollToFirstError(Object.keys(accountCheck)[0]);
        return;
      }

      const branchCheck = validateBranchDrafts(branchDrafts);
      if (!branchCheck.ok) {
        setBranchErrors(branchCheck.byId);
        setStepIndex(REGISTER_STEPS.indexOf("branches"));
        return;
      }

      for (const checkStep of ["company", "business", "owner"] as const) {
        const synced = syncFromAccount(values, accountRef.current);
        const errors = validateCompanyOnboardingStep(checkStep, synced);
        if (Object.keys(errors).length > 0) {
          setValues(synced);
          setFieldErrors(errors);
          setStepIndex(
            checkStep === "owner" ? 0 : REGISTER_STEPS.indexOf(checkStep as RegisterStepId),
          );
          scrollToFirstError(Object.keys(errors)[0]);
          return;
        }
      }

      const synced = syncFromAccount(values, accountRef.current);
      const payload = buildCompanyOnboardingPayload(synced, { mode: "first_time" });

      const accountPhoneE164 =
        resolveOnboardingPhoneE164(
          accountRef.current.phone,
          accountRef.current.phoneRegion,
        ) ?? undefined;

      const { error, needsEmailConfirmation, session: signedInSession, emailDelivery } = await signUp(
        accountRef.current.email.trim(),
        accountRef.current.password,
        {
          fullName: composePersonName(accountRef.current),
          firstName: accountRef.current.firstName.trim(),
          middleName: accountRef.current.middleName.trim(),
          lastName: accountRef.current.lastName.trim(),
          jobTitle: accountRef.current.jobTitle.trim() || "Owner",
          phone: accountPhoneE164 || synced.ownerPhone.trim() || undefined,
          preferredLanguage: i18n.language,
          companyOnboarding: {
            payload,
            branches: branchDrafts,
          },
        },
      );

      if (error) {
        const authKey = resolveAuthErrorKey(error);
        setStepIndex(0);
        if (authKey === "weakPassword") {
          setAccountErrors({ password: "weakPassword" });
          setRootError(null);
          scrollToFirstError("password");
        } else if (authKey === "emailAlreadyExists" || authKey === "invalidEmail") {
          setAccountErrors({
            email: authKey === "invalidEmail" ? "emailInvalid" : "emailAlreadyExists",
          });
          setRootError(null);
          scrollToFirstError("email");
        } else {
          setRootError(authErrorMessage(error));
        }
        return;
      }

      // Stash draft for email-confirm / retry paths only — not for opening a second wizard.
      savePendingCompanyOnboarding(payload);
      markAwaitingCompanyMembership();

      if (needsEmailConfirmation || !signedInSession) {
        toast({
          title: t("auth.register.confirmEmailTitle"),
          description: t("auth.register.confirmEmailOnboardingDescription", {
            defaultValue:
              "Confirm your email, then sign in — we will finish creating your company automatically.",
          }),
        });
        rememberVerificationDelivery(accountRef.current.email.trim(), emailDelivery);
        startVerificationResendCooldown(accountRef.current.email.trim());
        setLocation(`/verify-email?email=${encodeURIComponent(accountRef.current.email.trim())}`);
        return;
      }

      // Make sure the session is usable for the onboard RPC.
      const {
        data: { session: activeSession },
      } = await supabase.auth.getSession();
      if (!activeSession) {
        setRootError(t("auth.errors.unknownServerError"));
        return;
      }

      try {
        const lang = isAppLanguage(i18n.language)
          ? i18n.language
          : i18n.language?.toLowerCase().startsWith("ar")
            ? "ar"
            : "ar";
        await persistPreferredLanguage(lang);
        await i18n.changeLanguage(lang);
      } catch {
        /* language sync is best-effort */
      }

      try {
        const onboardResult = await onboard.mutateAsync(payload);
        applyCompanyMembership({
          companyId: onboardResult.companyId,
          companyName: onboardResult.company?.name ?? payload.name,
        });
        try {
          await saveOnboardingBranches({
            companyId: onboardResult.companyId,
            drafts: branchDrafts,
            timezone: synced.timezone,
            city: synced.city,
            country: synced.country,
          });
          clearPendingOnboardingBranches();
        } catch {
          setStepIndex(REGISTER_STEPS.indexOf("branches"));
          setRootError(t("auth.register.branches.saveFailed"));
          return;
        }
        clearPendingCompanyOnboarding();
        clearAwaitingCompanyMembership();
        markCompanyOnboardingCompleted();
        const subdomain = onboardResult.company?.subdomain?.trim() ?? "";
        const loginOrigin = registrationSuccessLoginUrl(onboardResult.company?.subdomain) ?? "";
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
          setWorkspaceSubdomain(subdomain);
          setWorkspaceReadyUrl(loginOrigin);
          void refreshAuthContext();
          void navigateToCompanyWorkspace(subdomain);
          return;
        }
        void refreshAuthContext();
        setLocation("/dashboard");
      } catch (onboardError) {
        const message =
          onboardError instanceof Error
            ? onboardError.message
            : t("companyOnboarding.errors.generic");
        if (message === "company_already_assigned") {
          const existingCompanyId = profile?.company_id;
          if (existingCompanyId && branchDrafts.length > 0) {
            try {
              await saveOnboardingBranches({
                companyId: existingCompanyId,
                drafts: branchDrafts,
                timezone: synced.timezone,
                city: synced.city,
                country: synced.country,
              });
              clearPendingOnboardingBranches();
            } catch {
              setStepIndex(REGISTER_STEPS.indexOf("branches"));
              setRootError(t("auth.register.branches.saveFailed"));
              return;
            }
          }
          clearPendingCompanyOnboarding();
          clearAwaitingCompanyMembership();
          markCompanyOnboardingCompleted();
          await refreshAuthContext();
          setLocation("/dashboard");
          return;
        }
        // Stay on register — never dump the user into an empty second onboarding wizard.
        clearAwaitingCompanyMembership();
        setRootError(
          t(`companyOnboarding.errors.${message}`, {
            defaultValue: message,
          }),
        );
      }
    } catch (error) {
      const message =
        error instanceof Error ? error.message : t("companyOnboarding.errors.generic");
      setRootError(
        t(`companyOnboarding.errors.${message}`, {
          defaultValue: message,
        }),
      );
    } finally {
      submittingRef.current = false;
      setIsSubmitting(false);
    }
  };

  if (isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <Loader2 className="w-8 h-8 animate-spin text-primary" />
      </div>
    );
  }

  if (workspaceReadyUrl) {
    return (
      <AuthLayout wide title={t("auth.register.successTitle")} subtitle={workspaceReadyUrl}>
        <CompanyWorkspaceReady
          loginUrl={workspaceReadyUrl}
          onContinue={() => {
            void navigateToCompanyWorkspace(workspaceSubdomain);
          }}
        />
      </AuthLayout>
    );
  }

  return (
    <AuthLayout
      wide
      title={t("auth.register.title")}
      subtitle={t("auth.register.subtitle")}
    >
      <nav
        className="mb-6 flex flex-wrap gap-2"
        aria-label={t("auth.register.progressLabel", { defaultValue: "Registration steps" })}
      >
        {REGISTER_STEPS.map((stepId, index) => {
          const active = index === stepIndex;
          const done = index < stepIndex;
          return (
            <button
              key={stepId}
              type="button"
              disabled={index > stepIndex || isSubmitting}
              onClick={() => {
                if (index <= stepIndex) setStepIndex(index);
              }}
              className={cn(
                "inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors",
                active && "border-foreground/30 bg-foreground/5 text-foreground",
                done &&
                  "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
                !active && !done && "border-border/60 text-muted-foreground",
              )}
            >
              <span
                className={cn(
                  "flex h-5 w-5 items-center justify-center rounded-full text-[10px]",
                  active || done
                    ? "bg-foreground text-background"
                    : "bg-muted text-muted-foreground",
                )}
              >
                {done ? <Check className="h-3 w-3" /> : index + 1}
              </span>
              {t(`auth.register.steps.${stepId}.label`, {
                defaultValue: t(`companyOnboarding.steps.${stepId}.label`, {
                  defaultValue: stepId,
                }),
              })}
            </button>
          );
        })}
      </nav>

      <div className="mb-5">
        <h3 className="text-base font-semibold text-foreground">
          {t(`auth.register.steps.${step}.title`, {
            defaultValue: t(`companyOnboarding.steps.${step}.title`, { defaultValue: step }),
          })}
        </h3>
        <p className="mt-1 text-sm text-muted-foreground">
          {t(`auth.register.steps.${step}.description`, {
            defaultValue: t(`companyOnboarding.steps.${step}.description`, { defaultValue: "" }),
          })}
        </p>
      </div>

      {rootError ? (
        <div className="mb-4 rounded-lg border border-destructive/20 bg-destructive/10 p-3 text-center text-sm font-medium text-destructive">
          {rootError}
        </div>
      ) : null}

      {step === "account" && (accountAttempted || Boolean(accountErrors.password)) && !accountValid ? (
        <div className="mb-4 rounded-lg border border-destructive/20 bg-destructive/10 p-3 text-center text-sm font-medium text-destructive">
          {t("auth.register.formIncomplete")}
        </div>
      ) : null}

      <div className="min-h-[280px]">
        {step === "account" ? (
          <form
            className="grid grid-cols-1 gap-4 md:grid-cols-2"
            onSubmit={(event) => {
              event.preventDefault();
              handleNext();
            }}
            noValidate
          >
            {(["firstName", "middleName", "lastName"] as const).map((field) => (
              <div key={field}>
                <Label htmlFor={REGISTER_FIELD_IDS[field]}>
                  {t(`auth.register.${field}`)}
                  <RequiredMark />
                </Label>
                <Input
                  id={REGISTER_FIELD_IDS[field]}
                  className={cn(
                    "mt-1.5",
                    AUTH_CONTROL_CLASS,
                    accountErrors[field] && "border-destructive focus-visible:ring-destructive/40",
                  )}
                  value={account[field]}
                  onChange={(event) => patchAccount({ [field]: event.target.value })}
                  onBlur={() => validateAccountField(field)}
                  autoComplete={field === "firstName" ? "given-name" : field === "lastName" ? "family-name" : "additional-name"}
                  aria-invalid={Boolean(accountErrors[field])}
                />
                <FieldError
                  message={
                    accountErrors[field]
                      ? accountErrorMessage(field, accountErrors[field], t)
                      : undefined
                  }
                />
              </div>
            ))}
            {accountErrors.fullName ? (
              <div className="md:col-span-2">
                <FieldError message={accountErrorMessage("fullName", accountErrors.fullName, t)} />
              </div>
            ) : null}
            <div>
              <Label htmlFor="reg-job-title">
                {t("auth.register.ownerJobTitle")}
                <RequiredMark />
              </Label>
              <select
                id="reg-job-title"
                className={cn(
                  "mt-1.5 w-full rounded-md border border-border px-3 py-2 text-sm",
                  AUTH_CONTROL_CLASS,
                  accountErrors.jobTitle && "border-destructive focus-visible:ring-destructive/40",
                )}
                value={account.jobTitle}
                onChange={(event) => patchAccount({ jobTitle: event.target.value })}
                onBlur={() => validateAccountField("jobTitle")}
              >
                <option value="">{t("companyOnboarding.fields.selectPlaceholder")}</option>
                {OWNER_JOB_TITLE_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {t(`companyOnboarding.ownerJobTitles.${option.i18nKey}`)}
                  </option>
                ))}
                {!OWNER_JOB_TITLE_OPTIONS.some((option) => option.value === account.jobTitle) &&
                account.jobTitle.trim() ? (
                  <option value={account.jobTitle}>{account.jobTitle}</option>
                ) : null}
              </select>
              <p className="mt-1 text-[11px] text-muted-foreground">
                {t("auth.register.jobTitleHint")}
              </p>
              <FieldError
                message={
                  accountErrors.jobTitle
                    ? accountErrorMessage("jobTitle", accountErrors.jobTitle, t)
                    : undefined
                }
              />
            </div>
            <div>
              <OnboardingPhoneField
                id="reg-phone"
                label={t("companyOnboarding.fields.accountPhone", {
                  defaultValue: t("companyOnboarding.fields.ownerPhone"),
                })}
                required
                phone={account.phone}
                region={account.phoneRegion}
                onPhoneChange={(phone) => patchAccount({ phone })}
                onRegionChange={(phoneRegion) => patchAccount({ phoneRegion })}
                errorMessage={
                  accountErrors.phone
                    ? accountErrorMessage("phone", accountErrors.phone, t)
                    : undefined
                }
              />
            </div>
            <div>
              <Label htmlFor="reg-email">
                {t("auth.register.identity")}
                <RequiredMark />
              </Label>
              <Input
                id="reg-email"
                type="email"
                className={cn(
                  "mt-1.5",
                  AUTH_CONTROL_CLASS,
                  accountErrors.email && "border-destructive focus-visible:ring-destructive/40",
                )}
                value={account.email}
                onChange={(event) => patchAccount({ email: event.target.value })}
                onBlur={() => validateAccountField("email")}
                placeholder={t("auth.placeholders.email")}
                aria-invalid={Boolean(accountErrors.email)}
              />
              <FieldError
                message={
                  accountErrors.email
                    ? accountErrorMessage("email", accountErrors.email, t)
                    : undefined
                }
              />
            </div>
            <div>
              <Label htmlFor="reg-password">
                {t("auth.register.passkey")}
                <RequiredMark />
              </Label>
              <Input
                id="reg-password"
                type="password"
                className={cn(
                  "mt-1.5",
                  AUTH_CONTROL_CLASS,
                  accountErrors.password && "border-destructive focus-visible:ring-destructive/40",
                )}
                value={account.password}
                required
                minLength={MIN_PASSWORD_LENGTH}
                autoComplete="new-password"
                onChange={(event) => {
                  const password = event.target.value;
                  setAccount((prev) => {
                    const next = { ...prev, password };
                    accountRef.current = next;
                    return next;
                  });
                  setRootError(null);
                  if (password.length > 0 && password.length < MIN_PASSWORD_LENGTH) {
                    setAccountAttempted(true);
                  }
                  setAccountErrors((prev) => {
                    const updated = { ...prev };
                    if (!password) {
                      if (accountAttempted) updated.password = "required";
                      else delete updated.password;
                    } else if (password.length < MIN_PASSWORD_LENGTH) {
                      updated.password = "passwordMin";
                    } else {
                      delete updated.password;
                    }
                    return updated;
                  });
                }}
                onBlur={() => validateAccountField("password")}
                placeholder={t("auth.placeholders.password")}
                aria-invalid={Boolean(accountErrors.password)}
              />
              <PasswordStrengthMeter password={account.password} />
              {!accountErrors.password && !account.password ? (
                <p className="mt-1 text-[11px] text-muted-foreground">
                  {t("auth.validation.passwordMinNew")}
                </p>
              ) : null}
              <FieldError
                message={
                  accountErrors.password
                    ? accountErrorMessage("password", accountErrors.password, t)
                    : undefined
                }
              />
            </div>
            <button type="submit" className="hidden" aria-hidden tabIndex={-1} />
          </form>
        ) : null}

        {step === "company" ? (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div>
              <Label htmlFor="reg-name">
                {t("companyOnboarding.fields.name")}
                <RequiredMark />
              </Label>
              <Input
                id="reg-name"
                className={cn("mt-1.5", AUTH_CONTROL_CLASS)}
                value={values.name}
                onChange={(event) => patch({ name: event.target.value })}
              />
              <FieldError
                message={
                  fieldErrors.name &&
                  t(`companyOnboarding.validation.${fieldErrors.name}`, {
                    defaultValue: fieldErrors.name,
                  })
                }
              />
            </div>
            <div>
              <Label htmlFor="reg-legal">
                {t("companyOnboarding.fields.legalName")}
                <RequiredMark />
              </Label>
              <Input
                id="reg-legal"
                className={cn("mt-1.5", AUTH_CONTROL_CLASS)}
                value={values.legalName}
                onChange={(event) => patch({ legalName: event.target.value })}
              />
              <FieldError
                message={
                  fieldErrors.legalName &&
                  t(`companyOnboarding.validation.${fieldErrors.legalName}`, {
                    defaultValue: fieldErrors.legalName,
                  })
                }
              />
            </div>
            <div>
              <Label htmlFor="reg-business-type">
                {t("companyOnboarding.fields.businessType")}
                <RequiredMark />
              </Label>
              <select
                id="reg-business-type"
                className={cn(
                  "mt-1.5 w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground",
                )}
                value={values.businessType}
                onChange={(event) => patch({ businessType: event.target.value })}
              >
                <option value="">{t("companyOnboarding.fields.selectPlaceholder")}</option>
                {COMPANY_BUSINESS_TYPES.map((type) => (
                  <option key={type} value={type}>
                    {t(`companyOnboarding.businessTypes.${type}`)}
                  </option>
                ))}
              </select>
              <FieldError
                message={
                  fieldErrors.businessType &&
                  t(`companyOnboarding.validation.${fieldErrors.businessType}`, {
                    defaultValue: fieldErrors.businessType,
                  })
                }
              />
            </div>
            <div>
              <Label htmlFor="reg-industry">
                {t("companyOnboarding.fields.industry")}
                <RequiredMark />
              </Label>
              <select
                id="reg-industry"
                className="mt-1.5 w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground"
                value={values.industry}
                onChange={(event) => patch({ industry: event.target.value })}
              >
                <option value="">{t("companyOnboarding.fields.selectPlaceholder")}</option>
                {COMPANY_INDUSTRIES.map((industry) => (
                  <option key={industry} value={industry}>
                    {t(`companyOnboarding.industries.${industry}`)}
                  </option>
                ))}
              </select>
              <FieldError
                message={
                  fieldErrors.industry &&
                  t(`companyOnboarding.validation.${fieldErrors.industry}`, {
                    defaultValue: fieldErrors.industry,
                  })
                }
              />
            </div>
            <div>
              <Label htmlFor="reg-contact-email">
                {t("companyOnboarding.fields.contactEmail")}
                <RequiredMark />
              </Label>
              <Input
                id="reg-contact-email"
                type="email"
                className={cn("mt-1.5", AUTH_CONTROL_CLASS)}
                value={values.contactEmail}
                onChange={(event) => patch({ contactEmail: event.target.value })}
              />
              <FieldError
                message={
                  fieldErrors.contactEmail &&
                  t(`companyOnboarding.validation.${fieldErrors.contactEmail}`, {
                    defaultValue: fieldErrors.contactEmail,
                  })
                }
              />
            </div>
            <div className="md:col-span-2 sm:col-span-1">
              <OnboardingPhoneField
                id="reg-contact-phone"
                label={t("companyOnboarding.fields.contactPhone")}
                required
                phone={values.contactPhone}
                region={values.contactPhoneRegion}
                onPhoneChange={(contactPhone) => patch({ contactPhone })}
                onRegionChange={(contactPhoneRegion) => patch({ contactPhoneRegion })}
                errorMessage={
                  fieldErrors.contactPhone
                    ? t(`companyOnboarding.validation.${fieldErrors.contactPhone}`, {
                        defaultValue: fieldErrors.contactPhone,
                      })
                    : undefined
                }
              />
            </div>
            <div>
              <Label htmlFor="reg-tax">{t("companyOnboarding.fields.taxId")}</Label>
              <Input
                id="reg-tax"
                className={cn("mt-1.5", AUTH_CONTROL_CLASS)}
                value={values.taxId}
                onChange={(event) => patch({ taxId: event.target.value })}
              />
            </div>
            <div>
              <Label htmlFor="reg-cr">
                {t("companyOnboarding.fields.commercialRegistration")}
              </Label>
              <Input
                id="reg-cr"
                className={cn("mt-1.5", AUTH_CONTROL_CLASS)}
                value={values.commercialRegistration}
                onChange={(event) => patch({ commercialRegistration: event.target.value })}
              />
            </div>
            <div className="md:col-span-2">
              <Label htmlFor="reg-website">{t("companyOnboarding.fields.website")}</Label>
              <Input
                id="reg-website"
                className={cn(
                  "mt-1.5",
                  AUTH_CONTROL_CLASS,
                  fieldErrors.website && "border-destructive focus-visible:ring-destructive/40",
                )}
                value={values.website}
                onChange={(event) => patch({ website: event.target.value })}
                placeholder="https://example.com"
                dir="ltr"
                aria-invalid={Boolean(fieldErrors.website)}
              />
              <FieldError
                message={
                  fieldErrors.website &&
                  t(`companyOnboarding.validation.${fieldErrors.website}`, {
                    defaultValue: fieldErrors.website,
                  })
                }
              />
            </div>
            <div className="md:col-span-2">
              <Label htmlFor="reg-description">
                {t("companyOnboarding.fields.description")}
              </Label>
              <Textarea
                id="reg-description"
                className="mt-1.5 min-h-[80px] border-border bg-background text-foreground"
                value={values.description}
                onChange={(event) => patch({ description: event.target.value })}
              />
            </div>
            <div className="md:col-span-2">
              <CompanyAcquisitionSourceField
                idPrefix="reg-acquisition"
                value={values.acquisitionSource}
                subSource={values.acquisitionSubSource}
                detail={values.acquisitionSourceDetail}
                onChange={(next) => patch(next)}
                sourceError={
                  fieldErrors.acquisitionSource
                    ? t(`companyOnboarding.validation.${fieldErrors.acquisitionSource}`, {
                        defaultValue: fieldErrors.acquisitionSource,
                      })
                    : undefined
                }
                subSourceError={
                  fieldErrors.acquisitionSubSource
                    ? t(`companyOnboarding.validation.${fieldErrors.acquisitionSubSource}`, {
                        defaultValue: fieldErrors.acquisitionSubSource,
                      })
                    : undefined
                }
                detailError={
                  fieldErrors.acquisitionSourceDetail
                    ? t(`companyOnboarding.validation.${fieldErrors.acquisitionSourceDetail}`, {
                        defaultValue: fieldErrors.acquisitionSourceDetail,
                      })
                    : undefined
                }
              />
            </div>
          </div>
        ) : null}

        {step === "business" ? (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div>
              <Label htmlFor="reg-country">
                {t("companyOnboarding.fields.country")}
                <RequiredMark />
              </Label>
              <select
                id="reg-country"
                className="mt-1.5 w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground"
                value={values.country}
                onChange={(event) => {
                  const nextCountry = event.target.value;
                  const cities = getCitiesForCountry(nextCountry);
                  const stillValid = cities.some(
                    (c) =>
                      c.value === values.city ||
                      c.labelEn === values.city ||
                      c.labelAr === values.city,
                  );
                  patch({
                    country: nextCountry,
                    city: stillValid ? values.city : "",
                  });
                }}
              >
                <option value="">{t("companyOnboarding.fields.selectPlaceholder")}</option>
                {withLegacyOption(COMPANY_GEO_COUNTRIES, values.country).map((option) => (
                  <option key={option.value} value={option.value}>
                    {geoLabel(option, i18n.language)}
                  </option>
                ))}
              </select>
              <FieldError
                message={
                  fieldErrors.country &&
                  t(`companyOnboarding.validation.${fieldErrors.country}`, {
                    defaultValue: fieldErrors.country,
                  })
                }
              />
              <div className="mt-3">
                <PaymentGatewayRecommendation country={values.country} />
              </div>
            </div>
            <div>
              <Label htmlFor="reg-city">
                {t("companyOnboarding.fields.city")}
                <RequiredMark />
              </Label>
              <select
                id="reg-city"
                className="mt-1.5 w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground"
                value={values.city}
                disabled={!values.country}
                onChange={(event) => patch({ city: event.target.value })}
              >
                <option value="">
                  {values.country
                    ? t("companyOnboarding.fields.selectPlaceholder")
                    : t("companyOnboarding.fields.selectCountryFirst")}
                </option>
                {withLegacyOption(getCitiesForCountry(values.country), values.city).map(
                  (option) => (
                    <option key={option.value} value={option.value}>
                      {geoLabel(option, i18n.language)}
                    </option>
                  ),
                )}
              </select>
              <FieldError
                message={
                  fieldErrors.city &&
                  t(`companyOnboarding.validation.${fieldErrors.city}`, {
                    defaultValue: fieldErrors.city,
                  })
                }
              />
            </div>
            <div className="md:col-span-2">
              <Label htmlFor="reg-address">{t("companyOnboarding.fields.address")}</Label>
              <Textarea
                id="reg-address"
                className="mt-1.5 min-h-[80px] border-border bg-background text-foreground"
                value={values.address}
                onChange={(event) => patch({ address: event.target.value })}
              />
            </div>
            <div>
              <Label htmlFor="reg-timezone">
                {t("companyOnboarding.fields.timezone")}
                <RequiredMark />
              </Label>
              <select
                id="reg-timezone"
                className="mt-1.5 w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground"
                value={values.timezone}
                onChange={(event) => patch({ timezone: event.target.value })}
              >
                {PROFILE_TIMEZONE_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {t(option.labelKey)}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <Label htmlFor="reg-currency">
                {t("companyOnboarding.fields.currency")}
                <RequiredMark />
              </Label>
              <select
                id="reg-currency"
                className="mt-1.5 w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground"
                value={values.currency}
                onChange={(event) => patch({ currency: event.target.value })}
              >
                {COMPANY_ONBOARDING_CURRENCIES.map((code) => (
                  <option key={code} value={code}>
                    {code}
                  </option>
                ))}
              </select>
            </div>
          </div>
        ) : null}

        {step === "branches" ? (
          <OnboardingBranchesStep
            drafts={branchDrafts}
            errors={branchErrors}
            allowExtraBranches={false}
            onChange={(next) => {
              const mainOnly = next.some((draft) => draft.isMain)
                ? next.filter((draft) => draft.isMain).slice(0, 1)
                : next.slice(0, 1);
              setBranchDrafts(mainOnly);
              savePendingOnboardingBranches(mainOnly);
              setBranchErrors({});
            }}
          />
        ) : null}

        {step === "plan" ? (
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">
              {t("companyOnboarding.plan.chooseDescription", {
                defaultValue:
                  "Choose how you want to start. You can change billing later — nothing is charged during setup.",
              })}
            </p>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              {(
                [
                  {
                    id: "trial" as const,
                    title: t("companyOnboarding.plan.choices.trial.title", {
                      defaultValue: t("companyOnboarding.plan.trialLabel"),
                    }),
                    description: t("companyOnboarding.plan.choices.trial.description", {
                      defaultValue: "Try ValueOR with the Basic plan. No payment during setup.",
                    }),
                    meta: t("companyOnboarding.plan.included"),
                    badge: t("companyOnboarding.plan.trialLabel"),
                  },
                  {
                    id: "monthly" as const,
                    title: t("companyOnboarding.plan.choices.monthly.title", {
                      defaultValue: t("companyOnboarding.plan.monthly"),
                    }),
                    description: t("companyOnboarding.plan.choices.monthly.description", {
                      defaultValue: "Basic plan billed monthly after the trial ends.",
                    }),
                    meta: basicPlan
                      ? `${basicPlan.price_monthly ?? 0} / ${t("companyOnboarding.plan.month")}`
                      : t("companyOnboarding.plan.monthly"),
                    badge: t("companyOnboarding.plan.monthly"),
                  },
                  {
                    id: "yearly" as const,
                    title: t("companyOnboarding.plan.choices.yearly.title", {
                      defaultValue: t("companyOnboarding.plan.yearly", { defaultValue: "Yearly" }),
                    }),
                    description: t("companyOnboarding.plan.choices.yearly.description", {
                      defaultValue: "Basic plan billed yearly after the trial ends.",
                    }),
                    meta: basicPlan
                      ? `${basicPlan.price_yearly ?? basicPlan.price_monthly ?? 0} / ${t(
                          "companyOnboarding.plan.year",
                          { defaultValue: "year" },
                        )}`
                      : t("companyOnboarding.plan.yearly", { defaultValue: "Yearly" }),
                    badge: t("companyOnboarding.plan.yearly", { defaultValue: "Yearly" }),
                  },
                ] satisfies Array<{
                  id: OnboardingPlanChoice;
                  title: string;
                  description: string;
                  meta: string;
                  badge: string;
                }>
              ).map((choice) => {
                const selected = values.planChoice === choice.id;
                return (
                  <button
                    key={choice.id}
                    type="button"
                    onClick={() => patch({ planChoice: choice.id })}
                    className={cn(
                      "rounded-2xl border p-4 text-start transition",
                      selected
                        ? "border-primary bg-primary/5 shadow-sm ring-1 ring-primary/40"
                        : "border-border/70 bg-muted/10 hover:border-border hover:bg-muted/20",
                    )}
                    aria-pressed={selected}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <h4 className="text-base font-semibold text-foreground">{choice.title}</h4>
                      <span className="rounded-full border border-border/70 px-2.5 py-0.5 text-[11px] font-medium">
                        {choice.badge}
                      </span>
                    </div>
                    <p className="mt-2 text-sm text-muted-foreground">{choice.description}</p>
                    <p className="mt-3 text-sm font-medium text-foreground">{choice.meta}</p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      {basicPlan?.name ?? t("companyOnboarding.plan.defaultName")}
                    </p>
                  </button>
                );
              })}
            </div>
            <p className="text-xs text-muted-foreground">{t("companyOnboarding.plan.noPaymentHint")}</p>
          </div>
        ) : null}

        {step === "review" ? (
          <div className="space-y-4">
            {(
              [
                {
                  id: "account" as const,
                  rows: [
                    ["firstName", account.firstName],
                    ["middleName", account.middleName],
                    ["lastName", account.lastName],
                    ["displayName", composePersonName(account)],
                    ["ownerJobTitle", ownerJobTitleLabel(account.jobTitle, t)],
                    ["identity", account.email],
                    ["ownerPhone", account.phone],
                  ],
                },
                {
                  id: "company" as const,
                  rows: [
                    ["name", values.name],
                    ["legalName", values.legalName],
                    [
                      "businessType",
                      values.businessType
                        ? t(`companyOnboarding.businessTypes.${values.businessType}`)
                        : "",
                    ],
                    [
                      "industry",
                      values.industry
                        ? t(`companyOnboarding.industries.${values.industry}`)
                        : "",
                    ],
                    [
                      "acquisitionSource",
                      values.acquisitionSource
                        ? t(`companyOnboarding.acquisitionSources.${values.acquisitionSource}`)
                        : "",
                    ],
                    ...(values.acquisitionSource === "social_media" && values.acquisitionSubSource
                      ? ([
                          [
                            "acquisitionSocialPlatform",
                            values.acquisitionSubSource === "other"
                              ? values.acquisitionSourceDetail
                              : t(
                                  `companyOnboarding.acquisitionSocialPlatforms.${values.acquisitionSubSource}`,
                                ),
                          ],
                        ] as const)
                      : []),
                    ...(values.acquisitionSource === "other"
                      ? ([["acquisitionSourceDetail", values.acquisitionSourceDetail]] as const)
                      : []),
                    ["contactEmail", values.contactEmail],
                    ["contactPhone", values.contactPhone],
                  ],
                },
                {
                  id: "business" as const,
                  rows: [
                    ["country", values.country],
                    ["city", values.city],
                    ["address", values.address],
                    ["timezone", values.timezone],
                    ["currency", values.currency],
                  ],
                },
                {
                  id: "plan" as const,
                  rows: [
                    ["plan", basicPlan?.name ?? t("companyOnboarding.plan.defaultName")],
                    [
                      "billingCycle",
                      values.planChoice === "yearly"
                        ? t("companyOnboarding.plan.yearly", { defaultValue: "Yearly" })
                        : values.planChoice === "monthly"
                          ? t("companyOnboarding.plan.monthly")
                          : t("companyOnboarding.plan.trialLabel"),
                    ],
                    ["status", t("status.trial")],
                  ],
                },
              ] as const
            ).map((section) => (
              <section
                key={section.id}
                className="rounded-2xl border border-border/70 bg-background"
              >
                <div className="flex items-center justify-between border-b border-border/60 px-4 py-3">
                  <h4 className="text-sm font-semibold text-foreground">
                    {t(`auth.register.review.${section.id}`, {
                      defaultValue: t(`companyOnboarding.review.${section.id}`, {
                        defaultValue: section.id,
                      }),
                    })}
                  </h4>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => goToStep(section.id)}
                    disabled={isSubmitting}
                  >
                    {t("companyOnboarding.review.edit")}
                  </Button>
                </div>
                <dl className="grid grid-cols-1 gap-3 px-4 py-4 sm:grid-cols-2">
                  {section.rows
                    .filter(([, value]) => Boolean(String(value ?? "").trim()))
                    .map(([key, value]) => (
                      <div key={key}>
                        <dt className="text-xs text-muted-foreground">
                          {t(`auth.register.${key}`, {
                            defaultValue: t(`companyOnboarding.fields.${key}`, {
                              defaultValue: t(`companyOnboarding.plan.${key}`, {
                                defaultValue: key,
                              }),
                            }),
                          })}
                        </dt>
                        <dd className="mt-1 break-words text-sm font-medium text-foreground">
                          {value}
                        </dd>
                      </div>
                    ))}
                </dl>
              </section>
            ))}
            <section className="rounded-2xl border border-border/70 bg-background">
              <div className="flex items-center justify-between border-b border-border/60 px-4 py-3">
                <h4 className="text-sm font-semibold text-foreground">
                  {t("auth.register.review.branches")}
                </h4>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => goToStep("branches")}
                  disabled={isSubmitting}
                >
                  {t("companyOnboarding.review.edit")}
                </Button>
              </div>
              <dl className="grid grid-cols-1 gap-3 px-4 py-4">
                {branchDrafts.map((draft) => (
                  <div key={draft.clientId}>
                    <dt className="text-xs text-muted-foreground">
                      {draft.isMain
                        ? t("auth.register.branches.mainTitle")
                        : t("auth.register.branches.extraTitle")}
                    </dt>
                    <dd className="mt-1 break-words text-sm font-medium text-foreground">
                      {draft.name} — {draft.address}
                      <br />
                      {draft.locationUrl}
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          </div>
        ) : null}
      </div>

      <div className="mt-6 flex items-center justify-between gap-3 border-t border-border/60 pt-4">
        <Button
          type="button"
          variant="outline"
          onClick={handleBack}
          disabled={stepIndex === 0 || isSubmitting}
          className="gap-2"
        >
          {isRtl ? <ArrowRight className="h-4 w-4" /> : <ArrowLeft className="h-4 w-4" />}
          {t("companyOnboarding.actions.back")}
        </Button>

        {step !== "review" ? (
          <Button
            type="button"
            onClick={() => {
              if (step === "account" && !isAccountStepValid(accountRef.current)) {
                const errors = runAccountValidation(accountRef.current);
                scrollToFirstError(Object.keys(errors)[0]);
                return;
              }
              handleNext();
            }}
            disabled={isSubmitting}
            aria-disabled={step === "account" && !accountValid}
            className={cn("gap-2", step === "account" && !accountValid && "opacity-60")}
          >
            {t("companyOnboarding.actions.next")}
            {isRtl ? <ArrowLeft className="h-4 w-4" /> : <ArrowRight className="h-4 w-4" />}
          </Button>
        ) : (
          <Button
            type="button"
            onClick={() => void handleCreate()}
            disabled={isSubmitting}
            className="min-w-[160px] gap-2"
          >
            {isSubmitting ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <>
                {t("auth.register.submit")}
                <UserPlus className="h-4 w-4" />
              </>
            )}
          </Button>
        )}
      </div>

      <div className="mt-6 text-center text-sm text-muted-foreground">
        {t("auth.register.already")}{" "}
        <Link
          href="/login"
          className="font-medium text-primary transition-colors hover:text-primary/80"
        >
          {t("auth.register.authenticateHere")}
        </Link>
      </div>
    </AuthLayout>
  );
}
