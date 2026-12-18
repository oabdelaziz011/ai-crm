export type AuthEmailLanguage = "en" | "ar";

export type AuthEmailKind =
  | "verification"
  | "password_reset"
  | "invitation"
  | "welcome"
  | "password_changed"
  | "invitation_accepted";

export type AuthEmailContent = {
  subject: string;
  text: string;
  html: string;
  language: AuthEmailLanguage;
  ctaUrl: string | null;
};

export function normalizeAuthEmailLanguage(value: string | null | undefined): AuthEmailLanguage {
  return String(value ?? "").trim().toLowerCase().startsWith("ar") ? "ar" : "en";
}

export function escapeEmailHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function layout(input: {
  language: AuthEmailLanguage;
  title: string;
  greeting: string;
  body: string[];
  ctaLabel?: string;
  ctaUrl?: string;
  footer: string;
}): string {
  const rtl = input.language === "ar";
  const dir = rtl ? "rtl" : "ltr";
  const align = rtl ? "right" : "left";
  const paragraphs = input.body
    .map((line) => `<p style="margin:0 0 16px;font-size:16px;line-height:1.6;color:#1F2937;">${escapeEmailHtml(line)}</p>`)
    .join("");
  const button = input.ctaLabel && input.ctaUrl
    ? `<p style="margin:24px 0;"><a href="${escapeEmailHtml(input.ctaUrl)}" style="display:inline-block;background:#0D9488;color:#ffffff;text-decoration:none;padding:12px 20px;border-radius:8px;font-size:16px;font-weight:600;">${escapeEmailHtml(input.ctaLabel)}</a></p>
       <p style="margin:0 0 16px;font-size:14px;line-height:1.6;color:#4B5563;">${escapeEmailHtml(input.ctaUrl)}</p>`
    : "";
  return `<!DOCTYPE html>
<html lang="${input.language}" dir="${dir}">
  <body style="margin:0;padding:0;background:#F4F6F8;font-family:Arial,Helvetica,sans-serif;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F4F6F8;padding:24px 12px;">
      <tr>
        <td align="center">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#ffffff;border-radius:12px;padding:32px;text-align:${align};">
            <tr><td>
              <p style="margin:0 0 8px;font-size:13px;letter-spacing:0.08em;color:#0D9488;font-weight:700;">VALUEOR</p>
              <h1 style="margin:0 0 20px;font-size:24px;line-height:1.3;color:#111827;">${escapeEmailHtml(input.title)}</h1>
              <p style="margin:0 0 16px;font-size:16px;line-height:1.6;color:#1F2937;">${escapeEmailHtml(input.greeting)}</p>
              ${paragraphs}
              ${button}
              <p style="margin:24px 0 0;font-size:14px;line-height:1.6;color:#4B5563;">${escapeEmailHtml(input.footer)}</p>
            </td></tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
}

function textBody(lines: string[]): string {
  return lines.filter(Boolean).join("\n\n");
}

export function renderAuthEmail(input: {
  kind: AuthEmailKind;
  language?: string | null;
  recipientName?: string | null;
  companyName?: string | null;
  actionUrl?: string | null;
  /** Post-confirm sign-in URL shown in verification mail. */
  loginUrl?: string | null;
  expiresInHours?: number;
}): AuthEmailContent {
  const language = normalizeAuthEmailLanguage(input.language);
  const name = input.recipientName?.trim() || (language === "ar" ? "عميل ValueOR" : "there");
  const company = input.companyName?.trim() || "";
  const hours = input.expiresInHours ?? 1;
  const url = input.actionUrl?.trim() || null;
  const loginUrl = input.loginUrl?.trim() || null;

  if (language === "ar") {
    const greeting = `مرحبًا ${name}،`;
    const footer = "إذا احتجت إلى مساعدة، تواصل مع مسؤول حسابك في ValueOR. لا تشارك هذا الرابط مع أي شخص.";
    if (input.kind === "verification") {
      const subject = "أكد بريدك الإلكتروني لتفعيل حساب ValueOR";
      const body = [
        "لقد أنشأت حسابًا في ValueOR. يجب تأكيد هذا البريد الإلكتروني قبل تفعيل الوصول إلى مساحة العمل.",
        `ينتهي رابط التأكيد خلال ${hours} ساعة، ويمكن استخدامه مرة واحدة فقط.`,
        loginUrl
          ? `بعد التأكيد، سجّل الدخول من هذا الرابط: ${loginUrl}`
          : "بعد التأكيد، سجّل الدخول من صفحة تسجيل الدخول في ValueOR.",
        "إذا لم تنشئ هذا الحساب، يمكنك تجاهل هذه الرسالة.",
      ];
      return {
        language,
        subject,
        ctaUrl: url,
        text: textBody([
          greeting,
          ...body,
          url ? `أكد بريدك الإلكتروني: ${url}` : "",
          loginUrl ? `رابط تسجيل الدخول: ${loginUrl}` : "",
          "مع التحية،",
          "فريق ValueOR",
          footer,
        ]),
        html: layout({ language, title: subject, greeting, body, ctaLabel: "تأكيد البريد الإلكتروني", ctaUrl: url ?? undefined, footer }),
      };
    }
    if (input.kind === "password_reset") {
      const subject = "إعادة تعيين كلمة مرور حساب ValueOR";
      const body = [
        "تلقينا طلبًا لإعادة تعيين كلمة مرور حسابك في ValueOR.",
        `ينتهي رابط إعادة التعيين خلال ${hours} ساعة، ويمكن استخدامه مرة واحدة فقط.`,
        "إذا لم تطلب إعادة التعيين، تجاهل هذه الرسالة. لن يتم تغيير كلمة المرور.",
      ];
      return {
        language,
        subject,
        ctaUrl: url,
        text: textBody([greeting, ...body, url ? `إعادة تعيين كلمة المرور: ${url}` : "", "مع التحية،", "فريق ValueOR", footer]),
        html: layout({ language, title: subject, greeting, body, ctaLabel: "إعادة تعيين كلمة المرور", ctaUrl: url ?? undefined, footer }),
      };
    }
    if (input.kind === "invitation") {
      const namedCompany = company && company !== "ValueOR" ? company : "";
      const subject = namedCompany ? `دعوة للانضمام إلى ${namedCompany} على ValueOR` : "دعوة للانضمام إلى ValueOR";
      const body = [
        namedCompany ? `دعتك ${namedCompany} للانضمام إلى مساحة العمل على ValueOR.` : "تمت دعوتك للانضمام إلى مساحة العمل على ValueOR.",
        "اقبل الدعوة وعيّن كلمة المرور لتفعيل حسابك. قبول الدعوة يؤكد هذا البريد الإلكتروني.",
        `تنتهي صلاحية الدعوة خلال ${hours} ساعة، ويمكن استخدامها مرة واحدة فقط.`,
      ];
      return {
        language,
        subject,
        ctaUrl: url,
        text: textBody([greeting, ...body, url ? `قبول الدعوة: ${url}` : "", "مع التحية،", "فريق ValueOR", footer]),
        html: layout({ language, title: subject, greeting, body, ctaLabel: "قبول الدعوة", ctaUrl: url ?? undefined, footer }),
      };
    }
    if (input.kind === "welcome") {
      const subject = "مرحبًا بك في ValueOR";
      const body = [
        "تم تأكيد بريدك الإلكتروني، وأصبح حسابك جاهزًا لتسجيل الدخول.",
        "الخطوة التالية هي تسجيل الدخول ومتابعة إعداد مساحة العمل الخاصة بشركتك.",
      ];
      return {
        language,
        subject,
        ctaUrl: url,
        text: textBody([greeting, ...body, url ? `تسجيل الدخول: ${url}` : "", "مع التحية،", "فريق ValueOR", footer]),
        html: layout({ language, title: subject, greeting, body, ctaLabel: "تسجيل الدخول", ctaUrl: url ?? undefined, footer }),
      };
    }
    if (input.kind === "password_changed") {
      const subject = "تم تغيير كلمة مرور حساب ValueOR";
      const body = [
        "تم تغيير كلمة مرور حسابك في ValueOR، وتم إنهاء الجلسات السابقة لهذا الحساب.",
        "إذا لم تقم بهذا التغيير، أعد تعيين كلمة المرور فورًا وتواصل مع مسؤول الحساب.",
      ];
      return {
        language,
        subject,
        ctaUrl: url,
        text: textBody([greeting, ...body, url ? `تسجيل الدخول: ${url}` : "", "مع التحية،", "فريق ValueOR", footer]),
        html: layout({ language, title: subject, greeting, body, ctaLabel: url ? "تسجيل الدخول" : undefined, ctaUrl: url ?? undefined, footer }),
      };
    }
    const namedCompany = company && company !== "ValueOR" ? company : "";
    const subject = namedCompany ? `تم قبول دعوة ${namedCompany}` : "تم قبول دعوتك إلى ValueOR";
    const body = [
      namedCompany ? `تم قبول دعوتك إلى ${namedCompany} على ValueOR.` : "تم قبول دعوتك إلى ValueOR.",
      "يمكنك الآن تسجيل الدخول والبدء في مساحة العمل وفق الصلاحيات الممنوحة لك.",
    ];
    return {
      language,
      subject,
      ctaUrl: url,
      text: textBody([greeting, ...body, url ? `تسجيل الدخول: ${url}` : "", "مع التحية،", "فريق ValueOR", footer]),
      html: layout({ language, title: subject, greeting, body, ctaLabel: "تسجيل الدخول", ctaUrl: url ?? undefined, footer }),
    };
  }

  const greeting = `Hello ${name},`;
  const footer = "If you need help, contact your ValueOR account administrator. Do not share this link with anyone.";
  if (input.kind === "verification") {
    const subject = "Confirm your email to activate your ValueOR account";
    const body = [
      "You created a ValueOR account. Confirm this email address before you can access the workspace.",
      `This confirmation link expires in ${hours} hour${hours === 1 ? "" : "s"} and can be used only once.`,
      loginUrl
        ? `After confirming, sign in here: ${loginUrl}`
        : "After confirming, sign in from the ValueOR login page.",
      "If you did not create this account, you can ignore this email.",
    ];
    return {
      language,
      subject,
      ctaUrl: url,
      text: textBody([
        greeting,
        ...body,
        url ? `Confirm your email: ${url}` : "",
        loginUrl ? `Sign-in link: ${loginUrl}` : "",
        "Regards,",
        "The ValueOR team",
        footer,
      ]),
      html: layout({ language, title: subject, greeting, body, ctaLabel: "Confirm email address", ctaUrl: url ?? undefined, footer }),
    };
  }
  if (input.kind === "password_reset") {
    const subject = "Reset your ValueOR password";
    const body = [
      "We received a request to reset the password for your ValueOR account.",
      `This reset link expires in ${hours} hour${hours === 1 ? "" : "s"} and can be used only once.`,
      "If you did not request a reset, ignore this email. Your password will stay the same.",
    ];
    return {
      language,
      subject,
      ctaUrl: url,
      text: textBody([greeting, ...body, url ? `Reset your password: ${url}` : "", "Regards,", "The ValueOR team", footer]),
      html: layout({ language, title: subject, greeting, body, ctaLabel: "Reset password", ctaUrl: url ?? undefined, footer }),
    };
  }
  if (input.kind === "invitation") {
    const namedCompany = company && company !== "ValueOR" ? company : "";
    const subject = namedCompany ? `You are invited to join ${namedCompany} on ValueOR` : "You are invited to ValueOR";
    const body = [
      namedCompany ? `${namedCompany} invited you to join its ValueOR workspace.` : "You were invited to join a ValueOR workspace.",
      "Accept the invitation and set your password to activate the account. Accepting the invitation confirms this email address.",
      `This invitation expires in ${hours} hour${hours === 1 ? "" : "s"} and can be used only once.`,
    ];
    return {
      language,
      subject,
      ctaUrl: url,
      text: textBody([greeting, ...body, url ? `Accept invitation: ${url}` : "", "Regards,", "The ValueOR team", footer]),
      html: layout({ language, title: subject, greeting, body, ctaLabel: "Accept invitation", ctaUrl: url ?? undefined, footer }),
    };
  }
  if (input.kind === "welcome") {
    const subject = "Welcome to ValueOR";
    const body = [
      "Your email address is confirmed and your account is ready for sign-in.",
      "Next, sign in and continue setting up your company workspace.",
    ];
    return {
      language,
      subject,
      ctaUrl: url,
      text: textBody([greeting, ...body, url ? `Sign in: ${url}` : "", "Regards,", "The ValueOR team", footer]),
      html: layout({ language, title: subject, greeting, body, ctaLabel: "Sign in to ValueOR", ctaUrl: url ?? undefined, footer }),
    };
  }
  if (input.kind === "password_changed") {
    const subject = "Your ValueOR password was changed";
    const body = [
      "The password for your ValueOR account was changed, and previous sessions for this account were signed out.",
      "If you did not make this change, reset your password immediately and contact your account administrator.",
    ];
    return {
      language,
      subject,
      ctaUrl: url,
      text: textBody([greeting, ...body, url ? `Sign in: ${url}` : "", "Regards,", "The ValueOR team", footer]),
      html: layout({ language, title: subject, greeting, body, ctaLabel: url ? "Sign in to ValueOR" : undefined, ctaUrl: url ?? undefined, footer }),
    };
  }
  const namedCompany = company && company !== "ValueOR" ? company : "";
  const subject = namedCompany ? `Your invitation to ${namedCompany} was accepted` : "Your ValueOR invitation was accepted";
  const body = [
    namedCompany ? `Your invitation to ${namedCompany} on ValueOR was accepted.` : "Your ValueOR invitation was accepted.",
    "You can now sign in and start working with the permissions assigned to your account.",
  ];
  return {
    language,
    subject,
    ctaUrl: url,
    text: textBody([greeting, ...body, url ? `Sign in: ${url}` : "", "Regards,", "The ValueOR team", footer]),
    html: layout({ language, title: subject, greeting, body, ctaLabel: "Sign in to ValueOR", ctaUrl: url ?? undefined, footer }),
  };
}
