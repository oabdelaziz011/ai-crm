export type NotificationEmailLanguage = "en" | "ar" | "de";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function normalizeNotificationEmailLanguage(value: string | null | undefined): NotificationEmailLanguage {
  const raw = String(value ?? "").trim().toLowerCase();
  if (raw.startsWith("ar")) return "ar";
  if (raw.startsWith("de")) return "de";
  return "en";
}

export function escapeNotificationEmailHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function looksLikeUuid(value: string): boolean {
  return UUID_RE.test(value.trim());
}

function firstNonEmpty(...values: Array<string | undefined>): string {
  for (const value of values) {
    const trimmed = String(value ?? "").trim();
    if (trimmed) return trimmed;
  }
  return "";
}

function invoiceFallback(language: NotificationEmailLanguage): string {
  if (language === "ar") return "فاتورتك";
  if (language === "de") return "Ihre Rechnung";
  return "your invoice";
}

function nameFallback(language: NotificationEmailLanguage): string {
  if (language === "ar") return "عميلنا";
  if (language === "de") return "Kundin oder Kunde";
  return "there";
}

function amountLabel(params: Record<string, string>): string {
  const amount = firstNonEmpty(params.amount, params.total, params.amountLabel);
  const currency = firstNonEmpty(params.currency).toUpperCase();
  if (!amount) return "";
  if (currency && !amount.toUpperCase().includes(currency)) return `${amount} ${currency}`;
  return amount;
}

function scheduleLabel(params: Record<string, string>, language: NotificationEmailLanguage): string {
  const raw = firstNonEmpty(
    params.startsAt,
    params.scheduledAt,
    params.appointmentDate,
    params.date,
    params.startTime,
  );
  if (!raw) return "";
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return raw;
  const locale = language === "ar" ? "ar-EG-u-nu-latn" : language === "de" ? "de-DE" : "en-GB";
  return new Intl.DateTimeFormat(locale, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "UTC",
  }).format(date);
}

export function prepareNotificationEmailParams(
  params: Record<string, string>,
  language: NotificationEmailLanguage,
): Record<string, string> {
  const invoiceReference = firstNonEmpty(params.invoiceNumber, params.invoiceReference);
  const invoiceId = firstNonEmpty(params.invoiceId);
  const usedFallbackInvoice = !invoiceReference && (!invoiceId || looksLikeUuid(invoiceId));
  const safeInvoice = invoiceReference || (invoiceId && !looksLikeUuid(invoiceId) ? invoiceId : invoiceFallback(language));
  const invoiceSubject =
    language === "ar"
      ? usedFallbackInvoice ? "فاتورتك جاهزة" : `الفاتورة ${safeInvoice} جاهزة`
      : language === "de"
        ? usedFallbackInvoice ? "Ihre Rechnung ist bereit" : `Rechnung ${safeInvoice} ist bereit`
        : usedFallbackInvoice ? "Your invoice is ready" : `Invoice ${safeInvoice} is ready`;
  const amount = amountLabel(params);
  const schedule = scheduleLabel(params, language);
  const name = firstNonEmpty(params.name, params.customerName) || nameFallback(language);
  const detail = firstNonEmpty(params.detail);

  let amountSentence = "";
  if (amount) {
    if (language === "ar") amountSentence = ` بمبلغ ${amount}`;
    else if (language === "de") amountSentence = ` in Höhe von ${amount}`;
    else amountSentence = ` of ${amount}`;
  }

  let invoiceAmountSentence = "";
  if (amount) {
    if (language === "ar") invoiceAmountSentence = ` قيمة الفاتورة ${amount}.`;
    else if (language === "de") invoiceAmountSentence = ` Der Betrag beträgt ${amount}.`;
    else invoiceAmountSentence = ` The amount is ${amount}.`;
  }

  let scheduleSentence = "";
  if (schedule) {
    if (language === "ar") scheduleSentence = ` الموعد هو ${schedule}.`;
    else if (language === "de") scheduleSentence = ` Der Termin ist am ${schedule}.`;
    else scheduleSentence = ` It is scheduled for ${schedule}.`;
  }

  return {
    ...params,
    language,
    name,
    invoiceId: safeInvoice,
    invoiceReference: safeInvoice,
    invoiceSubject,
    amount: amount || "",
    amountSentence,
    invoiceAmountSentence,
    scheduleSentence,
    detail: detail || (language === "ar" ? "هناك تحديث جديد بخصوص حسابك." : language === "de" ? "Es gibt ein neues Update zu Ihrem Konto." : "There is a new update about your account."),
  };
}

export function wrapNotificationEmailHtml(input: {
  language: NotificationEmailLanguage;
  title: string;
  html: string;
}): string {
  if (/<html[\s>]/i.test(input.html)) return input.html;
  const rtl = input.language === "ar";
  const dir = rtl ? "rtl" : "ltr";
  const align = rtl ? "right" : "left";
  const footer =
    input.language === "ar"
      ? "إذا احتجت إلى مساعدة، تواصل مع الشركة أو مسؤول حساب ValueOR."
      : input.language === "de"
        ? "Wenn Sie Hilfe benötigen, wenden Sie sich an das Unternehmen oder Ihren ValueOR-Kontoadministrator."
        : "If you need help, contact the company or your ValueOR account administrator.";
  return `<!DOCTYPE html>
<html lang="${input.language}" dir="${dir}">
  <body style="margin:0;padding:0;background:#F4F6F8;font-family:Arial,Helvetica,sans-serif;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F4F6F8;padding:24px 12px;">
      <tr>
        <td align="center">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#ffffff;border-radius:12px;padding:32px;text-align:${align};">
            <tr><td>
              <p style="margin:0 0 8px;font-size:13px;letter-spacing:0.08em;color:#0D9488;font-weight:700;">VALUEOR</p>
              <h1 style="margin:0 0 20px;font-size:24px;line-height:1.3;color:#111827;">${escapeNotificationEmailHtml(input.title)}</h1>
              <div style="font-size:16px;line-height:1.6;color:#1F2937;">${input.html}</div>
              <p style="margin:24px 0 0;font-size:14px;line-height:1.6;color:#4B5563;">${escapeNotificationEmailHtml(footer)}</p>
            </td></tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
}
