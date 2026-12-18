/** UI guidance for Meta token failures. Never includes the token itself. */

export function describeWhatsAppTokenAction(input: {
  tokenStatus?: string | null;
  lastAuthError?: string | null;
}): string | null {
  const message = String(input.lastAuthError ?? "");
  const status = String(input.tokenStatus ?? "");
  if (status === "expired" || /session has expired|token.*(expired|expire)/i.test(message)) {
    return "The Meta token for this company has expired. Reconnect WhatsApp for this company only, save the new token in Settings → Channels → WhatsApp, then run Test Connection and Refresh approval status. Keep the current phone number and WABA.";
  }
  if (/revoked|invalidated|session is invalid|logged out/i.test(message)) {
    return "Meta revoked this company's token. Reconnect WhatsApp for this company only and save the replacement in WhatsApp Settings. Do not change another company's connection.";
  }
  if (/permission|#10|#200|#131005|does not have permission/i.test(message)) {
    return "The token is present but Meta refused the action for missing permission. Confirm business_management, whatsapp_business_management, and whatsapp_business_messaging on this WABA. If Meta still denies the call, an authorized admin must generate a replacement system-user token and save it in WhatsApp Settings.";
  }
  if (status === "invalid" || status === "missing") {
    return "Update this company's WhatsApp credentials in Settings → Channels → WhatsApp, then run Test Connection. Do not replace another company's token.";
  }
  return null;
}
