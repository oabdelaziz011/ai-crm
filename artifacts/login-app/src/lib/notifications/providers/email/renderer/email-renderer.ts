import type { TFunction } from "i18next";
import {
  renderEmailFromRegistry,
  type EmailRenderFn,
} from "@/lib/notifications/providers/email/templates/email-template-registry";
import type { RenderedEmail } from "@/lib/notifications/providers/email/types/email-types";
import {
  normalizeNotificationEmailLanguage,
  prepareNotificationEmailParams,
  wrapNotificationEmailHtml,
  type NotificationEmailLanguage,
} from "./notification-email-presentation";

type LanguageAwareI18n = {
  language?: string;
  getFixedT: (lng: string, ns?: string) => TFunction;
};

function escapeHtmlParams(params: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(params).map(([key, value]) => [
      key,
      String(value)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;"),
    ]),
  );
}

/** Renders email content from template registry. No transport logic. */
export class EmailRenderer {
  constructor(
    private readonly render: EmailRenderFn,
    private readonly defaultLanguage: () => string = () => "en",
  ) {}

  static fromI18n(t: TFunction, language?: string | (() => string)): EmailRenderer {
    return new EmailRenderer(
      (key, params) => t(key, params),
      typeof language === "function" ? language : () => language ?? "en",
    );
  }

  static fromI18next(i18n: LanguageAwareI18n): EmailRenderer {
    return new EmailRenderer(
      (key, params) => {
        const language = normalizeNotificationEmailLanguage(
          params.language || params.locale || params.preferredLanguage || i18n.language,
        );
        return i18n.getFixedT(language, "common")(key, params);
      },
      () => i18n.language ?? "en",
    );
  }

  renderEvent(event: string, params: Record<string, string> = {}): RenderedEmail {
    const language = normalizeNotificationEmailLanguage(
      params.language || params.locale || params.preferredLanguage || this.defaultLanguage(),
    );
    const prepared = prepareNotificationEmailParams(params, language);
    const escaped = escapeHtmlParams(prepared);
    const rendered = renderEmailFromRegistry(event, escaped, this.render);
    const text = renderEmailFromRegistry(event, prepared, this.render);
    return {
      ...rendered,
      html: wrapNotificationEmailHtml({
        language,
        title: text.subject,
        html: rendered.html,
      }),
      text: `${text.text}\n\n${language === "ar" ? "مع التحية،\nValueOR" : language === "de" ? "Mit freundlichen Grüßen,\nValueOR" : "Regards,\nValueOR"}`,
      subject: text.subject,
    };
  }
}

export function createDefaultEmailRenderer(t: TFunction): EmailRenderer {
  return EmailRenderer.fromI18n(t);
}

export type { NotificationEmailLanguage };
