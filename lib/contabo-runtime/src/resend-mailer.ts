export const TRANSACTIONAL_SENDER_ADDRESS = "auth@mail.valueor.org";
export const TRANSACTIONAL_SENDER_NAME = "ValueOR";

export type TransactionalEmailKind =
  | "verification"
  | "password_reset"
  | "invitation"
  | "auth_notification";

export type TransactionalEmail = {
  kind: TransactionalEmailKind;
  to: string;
  subject: string;
  text: string;
  html?: string;
};

export type MailerConfig = {
  apiKey?: string | null;
  sendEnabled?: boolean;
  authorizedMailbox?: string | null;
};

export type MailSendResult =
  | { status: "blocked"; reason: string }
  | {
      status: "dry_run";
      sender: string;
      to: string;
      kind: TransactionalEmailKind;
      /** Present when the auth layer attaches the confirm link for local logs. */
      actionUrl?: string;
      loginUrl?: string;
    }
  | { status: "sent"; id: string; sender: string; to: string; kind: TransactionalEmailKind };

function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}

export function resendMailerReady(config: MailerConfig): { ready: boolean; missing: string[] } {
  const missing: string[] = [];
  if (!config.apiKey?.trim()) missing.push("RESEND_API_KEY");
  if (config.sendEnabled !== true) missing.push("VALUEOR_EMAIL_SEND_ENABLED=true");
  return { ready: missing.length === 0, missing };
}

export async function sendTransactionalEmail(
  email: TransactionalEmail,
  config: MailerConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<MailSendResult> {
  const to = normalizeEmail(email.to);
  if (!to.includes("@")) {
    return { status: "blocked", reason: "invalid_recipient" };
  }

  const readiness = resendMailerReady(config);
  if (!readiness.ready) {
    return {
      status: "dry_run",
      sender: TRANSACTIONAL_SENDER_ADDRESS,
      to,
      kind: email.kind,
    };
  }

  // Optional allowlist for local/staging only. When unset/empty, production can send
  // to any recipient once RESEND_API_KEY + VALUEOR_EMAIL_SEND_ENABLED=true are set.
  // Previous bug: empty mailbox blocked EVERY recipient (`!authorized` was always true).
  const authorized = normalizeEmail(config.authorizedMailbox ?? "");
  if (authorized && to !== authorized) {
    return { status: "blocked", reason: "recipient_not_authorized_internal_mailbox" };
  }

  let response: Response | null = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    response = await fetchImpl("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: `${TRANSACTIONAL_SENDER_NAME} <${TRANSACTIONAL_SENDER_ADDRESS}>`,
        to: [to],
        subject: email.subject,
        text: email.text,
        html: email.html,
      }),
    });
    if (response.ok || (response.status !== 429 && response.status < 500) || attempt === 2) break;
  }

  if (!response?.ok) {
    return { status: "blocked", reason: `resend_http_${response?.status ?? 0}` };
  }
  const payload = (await response.json()) as { id?: string };
  return {
    status: "sent",
    id: payload.id ?? "",
    sender: TRANSACTIONAL_SENDER_ADDRESS,
    to,
    kind: email.kind,
  };
}
