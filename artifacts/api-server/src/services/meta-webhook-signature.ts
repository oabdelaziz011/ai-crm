export function collectMetaWebhookAppSecrets(
  primary: string | null | undefined,
  extras: Array<string | null | undefined> = [],
): string[] {
  const secrets: string[] = [];
  for (const value of [primary, ...extras]) {
    const secret = String(value ?? "").trim();
    if (secret && !secrets.includes(secret)) secrets.push(secret);
  }
  return secrets;
}

export function readInstagramWebhookFallbackSecrets(
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  return collectMetaWebhookAppSecrets(null, [
    env.META_INSTAGRAM_LOGIN_APP_SECRET,
    env.META_PAGES_OAUTH_APP_SECRET,
    env.META_MESSENGER_OAUTH_APP_SECRET,
    env.META_EMBEDDED_SIGNUP_APP_SECRET,
  ]);
}

export function readMessengerWebhookFallbackSecrets(
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  return collectMetaWebhookAppSecrets(null, [
    env.META_MESSENGER_OAUTH_APP_SECRET,
    env.META_PAGES_OAUTH_APP_SECRET,
    env.META_EMBEDDED_SIGNUP_APP_SECRET,
  ]);
}

export async function verifyMetaWebhookSignatureAgainstSecrets(input: {
  signatureHeader?: string | null;
  rawBody: string;
  secrets: string[];
  requireSecret: boolean;
  verify: (args: {
    signatureHeader?: string | null;
    rawBody: string;
    appSecret?: string | null;
    requireSecret?: boolean;
  }) => Promise<boolean>;
}): Promise<boolean> {
  if (input.secrets.length === 0) {
    return input.verify({
      signatureHeader: input.signatureHeader,
      rawBody: input.rawBody,
      appSecret: null,
      requireSecret: input.requireSecret,
    });
  }

  for (const secret of input.secrets) {
    const valid = await input.verify({
      signatureHeader: input.signatureHeader,
      rawBody: input.rawBody,
      appSecret: secret,
      requireSecret: true,
    });
    if (valid) return true;
  }

  return input.requireSecret ? false : true;
}
