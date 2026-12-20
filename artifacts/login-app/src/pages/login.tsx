import { z } from "zod";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { LoginExperienceLayout } from "@/components/auth/login-experience-layout";
import { MobileAppDownload } from "@/components/auth/mobile-app-download";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Link, useLocation } from "wouter";
import { useToast } from "@/hooks/use-toast";
import { Loader2, ArrowRight, Eye, EyeOff, Lock, Mail } from "lucide-react";
import { useEffect, useState } from "react";
import {
  remainingVerificationResendSeconds,
  startVerificationResendCooldown,
  verificationDeliverySucceeded,
} from "@/lib/verify-email-resend";
import { useAuth } from "@/context/auth-context";
import { useAuthErrorMessage } from "@/hooks/use-auth-error-message";
import { hasPendingPasswordSetupIntent, RESET_PASSWORD_PATH } from "@/lib/auth-redirect";
import {
  clearLoginFailures,
  getLoginRateLimitStatus,
  recordLoginFailure,
} from "@/lib/auth/login-rate-limiter";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";

/** Compact controls so the login card fits without an inner scrollbar. */
const LOGIN_CONTROL_CLASS =
  "h-11 rounded-[11px] border-slate-200 bg-white px-4 text-[14px] text-slate-900 placeholder:text-slate-400 focus-visible:ring-[#0D9488]/35 focus-visible:border-[#0D9488]/50";


type LoginFormValues = {
  email: string;
  password: string;
};

export default function Login() {
  const { t } = useTranslation("common");
  const [, setLocation] = useLocation();
  const { toast } = useToast();
  const { user, isLoading, signIn } = useAuth();
  const authErrorMessage = useAuthErrorMessage();
  const [showPassword, setShowPassword] = useState(false);
  const [rememberMe, setRememberMe] = useState(false);
  const [verificationHint, setVerificationHint] = useState<string | null>(
    typeof window !== "undefined" && new URLSearchParams(window.location.search).get("verified") === "1"
      ? "verified"
      : null,
  );
  const [resendCooldown, setResendCooldown] = useState(0);

  const loginSchema = z.object({
    email: z.string().email(t("auth.validation.email")),
    password: z.string().min(6, t("auth.validation.passwordMin")),
  });

  const form = useForm<LoginFormValues>({
    resolver: zodResolver(loginSchema),
    defaultValues: { email: "", password: "" },
  });

  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("reason") === "wrong_company_host") {
      form.setError("root", { message: t("auth.errors.wrongCompanyHost") });
    }
  }, [form, t]);

  useEffect(() => {
    if (!user) return;
    if (hasPendingPasswordSetupIntent()) {
      setLocation(RESET_PASSWORD_PATH);
      return;
    }
    setLocation("/dashboard");
  }, [user, setLocation]);

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const timer = window.setInterval(() => {
      const email = form.getValues("email").trim();
      setResendCooldown(email ? remainingVerificationResendSeconds(email) : 0);
    }, 250);
    return () => window.clearInterval(timer);
  }, [form, resendCooldown]);

  const onSubmit = async (values: LoginFormValues) => {
    const gate = getLoginRateLimitStatus(values.email);
    if (!gate.allowed) {
      form.setError("root", {
        message: t("auth.errors.loginRateLimited", {
          minutes: Math.max(1, Math.ceil(gate.retryAfterSeconds / 60)),
        }),
      });
      return;
    }

    const { error } = await signIn(values.email, values.password);
    if (error) {
      if (error.message === "email_not_confirmed") {
        form.setError("root", { message: authErrorMessage(error) });
        setVerificationHint("required");
        return;
      }
      if (error.message === "wrong_company_host" || error.code === "wrong_company_host") {
        form.setError("root", { message: authErrorMessage(error) });
        return;
      }
      const afterFail = recordLoginFailure(values.email);
      if (!afterFail.allowed) {
        form.setError("root", {
          message: t("auth.errors.loginRateLimited", {
            minutes: Math.max(1, Math.ceil(afterFail.retryAfterSeconds / 60)),
          }),
        });
        return;
      }
      form.setError("root", { message: authErrorMessage(error) });
    } else {
      clearLoginFailures(values.email);
      toast({
        title: t("auth.login.successTitle"),
        description: t("auth.login.successDescription"),
      });
      setLocation("/dashboard");
    }
  };

  if (isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#F4F6F8]">
        <Loader2 className="w-8 h-8 animate-spin text-[#0D9488]" />
      </div>
    );
  }

  return (
    <LoginExperienceLayout subtitle={t("auth.login.subtitle")}>
      <Form {...form}>
        <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-3">
          {verificationHint === "verified" ? (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-2.5 text-center text-sm text-emerald-900">
              {t("auth.verifyEmail.verified")}
            </div>
          ) : null}
          {form.formState.errors.root && (
            <div className="rounded-xl border border-destructive/20 bg-destructive/10 p-2.5 text-center text-sm font-medium text-destructive">
              {form.formState.errors.root.message}
            </div>
          )}
          {verificationHint === "required" ? (
            <button
              type="button"
              className="w-full text-sm font-medium text-[#0D9488] disabled:opacity-60"
              disabled={resendCooldown > 0}
              onClick={() => {
                const email = form.getValues("email").trim();
                if (!email || remainingVerificationResendSeconds(email) > 0) return;
                const origin = String(import.meta.env?.VITE_API_SERVER_URL ?? "").replace(/\/$/, "");
                void fetch(`${origin}/api/first-party/resend-verification`, {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ email }),
                })
                  .then(async (response) => {
                    const payload = (await response.json().catch(() => ({}))) as {
                      emailDelivery?: string;
                      retryAfterSeconds?: number;
                    };
                    const wait = Number(payload.retryAfterSeconds);
                    startVerificationResendCooldown(email, Number.isFinite(wait) && wait > 0 ? wait : 60);
                    setResendCooldown(remainingVerificationResendSeconds(email));
                    if (!response.ok || !verificationDeliverySucceeded(payload.emailDelivery)) {
                      setVerificationHint("resend_failed");
                      return;
                    }
                    setVerificationHint("resent");
                  })
                  .catch(() => setVerificationHint("resend_failed"));
              }}
            >
              {resendCooldown > 0
                ? t("auth.verifyEmail.resendIn", { seconds: resendCooldown })
                : t("auth.verifyEmail.resend")}
            </button>
          ) : null}
          {verificationHint === "resent" ? (
            <p className="text-center text-sm text-slate-600">{t("auth.verifyEmail.resent")}</p>
          ) : null}
          {verificationHint === "resend_failed" ? (
            <p className="text-center text-sm text-destructive">{t("auth.verifyEmail.resendFailed")}</p>
          ) : null}
          <FormField
            control={form.control}
            name="email"
            render={({ field }) => (
              <FormItem>
                <FormLabel className="text-[13px] font-medium text-slate-600">
                  {t("auth.login.identity")}
                </FormLabel>
                <FormControl>
                  <div className="relative">
                    <Mail
                      className="pointer-events-none absolute start-3.5 top-1/2 size-4 -translate-y-1/2 text-slate-400"
                      aria-hidden
                    />
                    <Input
                      type="email"
                      placeholder="you@company.com"
                      className={cn(LOGIN_CONTROL_CLASS, "ps-10")}
                      autoComplete="email"
                      {...field}
                    />
                  </div>
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name="password"
            render={({ field }) => (
              <FormItem>
                <FormLabel className="text-[13px] font-medium text-slate-600">
                  {t("auth.login.passkey")}
                </FormLabel>
                <FormControl>
                  <div className="relative">
                    <Lock
                      className="pointer-events-none absolute start-3.5 top-1/2 size-4 -translate-y-1/2 text-slate-400"
                      aria-hidden
                    />
                    <Input
                      type={showPassword ? "text" : "password"}
                      placeholder={t("auth.placeholders.password")}
                      className={cn(LOGIN_CONTROL_CLASS, "ps-10 pe-10")}
                      autoComplete="current-password"
                      {...field}
                    />
                    <button
                      type="button"
                      className="absolute inset-y-0 end-3 flex items-center text-slate-400 hover:text-slate-700"
                      onClick={() => setShowPassword((value) => !value)}
                      aria-label={
                        showPassword ? t("auth.login.hidePassword") : t("auth.login.showPassword")
                      }
                    >
                      {showPassword ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                    </button>
                  </div>
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />

          <div className="flex items-center justify-between gap-3 pt-0.5 text-[13px]">
            <label className="inline-flex cursor-pointer items-center gap-2 text-slate-600 select-none">
              <input
                type="checkbox"
                className="size-3.5 rounded border-slate-300 text-[#0D9488] focus:ring-[#0D9488]/40"
                checked={rememberMe}
                onChange={(event) => setRememberMe(event.target.checked)}
              />
              <span>{t("auth.login.rememberMe")}</span>
            </label>
            <Link
              href="/forgot-password"
              className="font-medium text-[#0D9488] transition-colors hover:text-[#0f766e]"
            >
              {t("auth.login.forgotPassword")}
            </Link>
          </div>

          <Button
            type="submit"
            className="h-11 w-full rounded-[11px] bg-[#0D9488] text-[15px] font-semibold text-white shadow-sm transition-all hover:bg-[#0f766e] group"
            disabled={form.formState.isSubmitting}
          >
            {form.formState.isSubmitting ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <>
                {t("auth.login.submit")}
                <ArrowRight className="ms-2 size-4 transition-transform group-hover:translate-x-1 rtl:group-hover:-translate-x-1" />
              </>
            )}
          </Button>
        </form>
      </Form>

      <div className="mt-3 text-center text-[13px] text-slate-500">
        {t("auth.login.noAccess")}{" "}
        <Link
          href="/register"
          className="font-semibold text-[#0D9488] transition-colors hover:text-[#0f766e]"
        >
          {t("auth.login.requestEntry")}
        </Link>
      </div>
      <MobileAppDownload />
    </LoginExperienceLayout>
  );
}
