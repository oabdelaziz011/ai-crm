import { buildCompanyLoginOrigin, companyHostname } from "./company-subdomain";

export type RegistrationHostContext = {
  protocol?: string;
  hostname?: string;
  port?: string;
};

/** Success URL comes only from the persisted company subdomain. */
export function registrationSuccessLoginUrl(
  persistedSubdomain: string | null | undefined,
  host?: RegistrationHostContext,
): string | null {
  const subdomain = String(persistedSubdomain ?? "").trim().toLowerCase();
  if (!subdomain) return null;
  return buildCompanyLoginOrigin(subdomain, host);
}

export function registrationOpenCompanyUrl(
  persistedSubdomain: string | null | undefined,
  host?: RegistrationHostContext,
): string | null {
  const origin = registrationSuccessLoginUrl(persistedSubdomain, host);
  return origin ? `${origin}/dashboard` : null;
}

export async function copyRegistrationLoginUrl(
  loginUrl: string,
  clipboard: { writeText(value: string): Promise<void> },
): Promise<string> {
  await clipboard.writeText(loginUrl);
  return loginUrl;
}

export function persistedCompanyHostname(persistedSubdomain: string): string {
  return companyHostname(persistedSubdomain);
}
