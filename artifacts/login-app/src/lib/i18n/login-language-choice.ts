import {
  cacheAppLanguage,
  isAppLanguage,
  type AppLanguage,
} from "@/lib/i18n/resolve-app-language";

const LOGIN_LANGUAGE_CHOICE_KEY = "app.language.loginChoice";

/** Remember the language selected on the public login/register surface. */
export function markLoginLanguageChoice(language: string | null | undefined): AppLanguage | null {
  if (!isAppLanguage(language)) return null;
  cacheAppLanguage(language);
  if (typeof window !== "undefined") {
    window.sessionStorage.setItem(LOGIN_LANGUAGE_CHOICE_KEY, language);
  }
  return language;
}

/** Consume a one-shot login language choice (survives auth hydrate races). */
export function consumeLoginLanguageChoice(): AppLanguage | null {
  if (typeof window === "undefined") return null;
  const value = window.sessionStorage.getItem(LOGIN_LANGUAGE_CHOICE_KEY);
  if (!isAppLanguage(value)) return null;
  window.sessionStorage.removeItem(LOGIN_LANGUAGE_CHOICE_KEY);
  return value;
}

export function peekLoginLanguageChoice(): AppLanguage | null {
  if (typeof window === "undefined") return null;
  const value = window.sessionStorage.getItem(LOGIN_LANGUAGE_CHOICE_KEY);
  return isAppLanguage(value) ? value : null;
}
