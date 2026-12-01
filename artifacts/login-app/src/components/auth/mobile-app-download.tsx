import { useTranslation } from "react-i18next";
import { FaApple } from "react-icons/fa";
import { IoLogoGooglePlaystore } from "react-icons/io5";
import { resolveMobileDownload } from "@/lib/mobile/mobile-download";
import { cn } from "@/lib/utils";

type StoreBadgeProps = {
  href: string | null;
  enabled: boolean;
  ariaLabel: string;
  comingSoonLabel: string;
  eyebrow: string;
  title: string;
  icon: "apple" | "play";
};

function StoreBadge({
  href,
  enabled,
  ariaLabel,
  comingSoonLabel,
  eyebrow,
  title,
  icon,
}: StoreBadgeProps) {
  const className = cn(
    "group relative flex min-h-[52px] w-full min-w-0 flex-1 items-center gap-3 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-start shadow-sm transition",
    enabled
      ? "hover:border-slate-300 hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0D9488]/40"
      : "cursor-not-allowed opacity-75",
  );

  const inner = (
    <>
      <span className="flex size-8 shrink-0 items-center justify-center text-slate-900" aria-hidden>
        {icon === "apple" ? (
          <FaApple className="size-[1.65rem]" />
        ) : (
          <IoLogoGooglePlaystore className="size-[1.55rem] text-[#414141]" />
        )}
      </span>
      <span className="min-w-0 flex-1 leading-tight">
        <span className="block text-[10px] font-medium uppercase tracking-wide text-slate-500">
          {eyebrow}
        </span>
        <span className="block text-[15px] font-semibold tracking-tight text-slate-900">
          {title}
        </span>
        {!enabled ? (
          <span className="mt-0.5 block text-[10px] font-semibold uppercase tracking-wide text-slate-400">
            {comingSoonLabel}
          </span>
        ) : null}
      </span>
    </>
  );

  if (enabled && href) {
    return (
      <a
        className={className}
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        aria-label={ariaLabel}
        data-testid={icon === "apple" ? "mobile-app-store-badge" : "mobile-play-store-badge"}
      >
        {inner}
      </a>
    );
  }

  return (
    <button
      type="button"
      className={className}
      disabled
      aria-disabled="true"
      aria-label={`${ariaLabel}. ${comingSoonLabel}`}
      data-testid={icon === "apple" ? "mobile-app-store-badge" : "mobile-play-store-badge"}
    >
      {inner}
    </button>
  );
}

export function MobileAppDownload() {
  const { t } = useTranslation("common");
  const model = resolveMobileDownload({
    androidApkUrl: import.meta.env.VITE_VALUEOR_ANDROID_APK_URL as string | undefined,
    androidVersion: import.meta.env.VITE_VALUEOR_ANDROID_VERSION as string | undefined,
    appStoreUrl: import.meta.env.VITE_VALUEOR_APP_STORE_URL as string | undefined,
    playStoreUrl: import.meta.env.VITE_VALUEOR_PLAY_STORE_URL as string | undefined,
  });

  return (
    <section
      className="mt-6 border-t border-slate-200/90 pt-5 text-center"
      data-testid="mobile-app-download"
    >
      <h2 className="text-[13px] font-medium text-slate-500">{t("auth.login.mobileApps.title")}</h2>
      <div
        dir="ltr"
        className="mt-3 flex flex-col gap-2.5 sm:flex-row sm:items-stretch"
      >
        <StoreBadge
          icon="apple"
          href={model.appStoreUrl}
          enabled={model.appStoreStatus === "ready"}
          ariaLabel={t("auth.login.mobileApps.appStoreAria")}
          comingSoonLabel={t("auth.login.mobileApps.comingSoon")}
          eyebrow={t("auth.login.mobileApps.appStoreEyebrow")}
          title={t("auth.login.mobileApps.appStoreTitle")}
        />
        <StoreBadge
          icon="play"
          href={model.playStoreUrl}
          enabled={model.playStoreStatus === "ready"}
          ariaLabel={t("auth.login.mobileApps.playStoreAria")}
          comingSoonLabel={t("auth.login.mobileApps.comingSoon")}
          eyebrow={t("auth.login.mobileApps.playStoreEyebrow")}
          title={t("auth.login.mobileApps.playStoreTitle")}
        />
      </div>
    </section>
  );
}
