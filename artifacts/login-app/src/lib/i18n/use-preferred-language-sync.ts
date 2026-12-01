import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { useUser } from "@/context/auth-context";
import { cacheAppLanguage, resolveAppLanguage } from "@/lib/i18n/resolve-app-language";
import { persistPreferredLanguage } from "@/lib/i18n/persist-preferred-language";
import { consumeLoginLanguageChoice } from "@/lib/i18n/login-language-choice";

/**
 * Synchronize i18n from profile.preferred_language after auth.
 * A language chosen on the login page is applied once (and persisted) so it is
 * not overwritten by a stale profile default during hydrate.
 */
export function usePreferredLanguageSync() {
  const { i18n } = useTranslation();
  const { profile } = useUser();

  useEffect(() => {
    if (!profile) return;

    const loginChoice = consumeLoginLanguageChoice();
    if (loginChoice) {
      void (async () => {
        try {
          await persistPreferredLanguage(loginChoice);
        } catch {
          cacheAppLanguage(loginChoice);
        }
        if (i18n.resolvedLanguage !== loginChoice) {
          void i18n.changeLanguage(loginChoice);
        }
      })();
      return;
    }

    const resolved = resolveAppLanguage(profile.preferred_language);
    if (i18n.resolvedLanguage !== resolved) {
      void i18n.changeLanguage(resolved);
    }
    cacheAppLanguage(resolved);
  }, [profile?.preferred_language, profile, i18n]);
}
