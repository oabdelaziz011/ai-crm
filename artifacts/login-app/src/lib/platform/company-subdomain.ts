/**
 * Company hostnames.
 *
 * Production: `{subdomain}.valueor.org`, with `app.valueor.org` as the platform host
 * (Super Admin / marketing entry). Local: `{subdomain}.localhost` (for example
 * `acme.localhost`). `localhost` and `app.localhost` stay the platform host.
 *
 * Production requires Cloudflare DNS `*.valueor.org` → Contabo origin, Nginx
 * `server_name *.valueor.org`, and an Origin Certificate that covers the wildcard.
 * Webhook and API hosts (`api.valueor.org`, fly.dev, and so on) are not tenant hosts.
 */

export const COMPANY_SUBDOMAIN_ROOTS = ["valueor.org", "localhost"] as const;

export const RESERVED_COMPANY_SUBDOMAINS = [
  "app",
  "api",
  "admin",
  "www",
  "mail",
  "smtp",
  "ftp",
  "localhost",
  "valueor",
  "platform",
  "support",
  "billing",
  "webhook",
  "webhooks",
  "static",
  "cdn",
  "status",
  "docs",
  "help",
  "auth",
  "login",
  "dashboard",
  "superadmin",
  "root",
  "ns1",
  "ns2",
  "staging",
  "test",
  "dev",
  "supabase",
] as const;

const RESERVED = new Set<string>(RESERVED_COMPANY_SUBDOMAINS);
const SUBDOMAIN_PATTERN = /^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$/;

/** Latin letters for Arabic company names. Host labels cannot contain Arabic script. */
const ARABIC_SUBDOMAIN_LETTERS: Record<string, string> = {
  ا: "a",
  أ: "a",
  إ: "i",
  آ: "a",
  ٱ: "a",
  ى: "a",
  ب: "b",
  ت: "t",
  ة: "t",
  ث: "th",
  ج: "j",
  ح: "h",
  خ: "kh",
  د: "d",
  ذ: "dh",
  ر: "r",
  ز: "z",
  س: "s",
  ش: "sh",
  ص: "s",
  ض: "d",
  ط: "t",
  ظ: "z",
  ع: "a",
  غ: "gh",
  ف: "f",
  ق: "q",
  ك: "k",
  ل: "l",
  م: "m",
  ن: "n",
  ه: "h",
  و: "w",
  ي: "y",
  ئ: "",
  ؤ: "",
  ء: "",
  "ـ": "",
  "\u064B": "",
  "\u064C": "",
  "\u064D": "",
  "\u064E": "",
  "\u064F": "",
  "\u0650": "",
  "\u0651": "",
  "\u0652": "",
  "\u0670": "",
  "٠": "0",
  "١": "1",
  "٢": "2",
  "٣": "3",
  "٤": "4",
  "٥": "5",
  "٦": "6",
  "٧": "7",
  "٨": "8",
  "٩": "9",
};

export function transliterateCompanyName(value: string | null | undefined): string {
  return [...(value ?? "")].map((char) => ARABIC_SUBDOMAIN_LETTERS[char] ?? char).join("");
}

export function normalizeCompanySubdomain(value: string | null | undefined): string | null {
  const normalized = transliterateCompanyName(value)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
  if (!SUBDOMAIN_PATTERN.test(normalized)) return null;
  if (RESERVED.has(normalized)) return null;
  return normalized;
}

export function allocateCompanySubdomain(
  name: string,
  taken: ReadonlySet<string>,
): string {
  const base = normalizeCompanySubdomain(name) ?? "company";
  let candidate = RESERVED.has(base) ? "company" : base;
  let suffix = 2;
  while (taken.has(candidate) || RESERVED.has(candidate)) {
    const stem = candidate.startsWith(base) ? base : "company";
    candidate = `${stem.slice(0, 36)}-${suffix}`;
    suffix += 1;
    if (suffix > 100) break;
  }
  return candidate;
}

export type ParsedCompanyHost =
  | { kind: "platform" }
  | { kind: "ignore" }
  | { kind: "tenant"; subdomain: string };

export function parseCompanyHost(hostname: string | null | undefined): ParsedCompanyHost {
  const host = (hostname ?? "").trim().toLowerCase().replace(/\.$/, "").split(":")[0] ?? "";
  if (!host || host === "localhost" || host === "127.0.0.1" || host === "[::1]") {
    return { kind: "platform" };
  }
  for (const root of COMPANY_SUBDOMAIN_ROOTS) {
    if (host === root || host === `www.${root}` || host === `app.${root}`) {
      return { kind: "platform" };
    }
    if (!host.endsWith(`.${root}`)) continue;
    const label = host.slice(0, -(root.length + 1));
    if (!label || label.includes(".")) return { kind: "ignore" };
    // Local-only: the existing ValueOR company already stores slug "valueor".
    // Keep the label reserved for assignment and keep production valueor.valueor.org on the platform path.
    if (host === "valueor.localhost") return { kind: "tenant", subdomain: "valueor" };
    if (RESERVED.has(label)) return { kind: "platform" };
    const subdomain = normalizeCompanySubdomain(label);
    if (!subdomain) return { kind: "ignore" };
    return { kind: "tenant", subdomain };
  }
  return { kind: "ignore" };
}

export function companyHostname(subdomain: string, root = "valueor.org"): string {
  return `${subdomain}.${root}`;
}

/**
 * Pure origin builder (no `window`). Prefer this from unit tests and auth email redirects.
 * Local browser hosts use `{sub}.localhost`; production uses `https://{sub}.valueor.org`.
 */
export function buildCompanyLoginOrigin(
  subdomain: string,
  opts?: {
    protocol?: string;
    hostname?: string;
    port?: string;
  },
): string {
  const label = String(subdomain ?? "").trim().toLowerCase();
  const protocol = opts?.protocol ?? "https:";
  const hostname = opts?.hostname ?? "";
  const port = opts?.port ?? "";
  const suffix = port ? `:${port}` : "";
  if (hostname === "localhost" || hostname.endsWith(".localhost") || hostname === "127.0.0.1") {
    return `${protocol}//${label}.localhost${suffix}`;
  }
  return `${protocol}//${label}.valueor.org`;
}

/** Password-setup / invite callback on the company tenant host. */
export function buildCompanyPasswordSetupCallbackUrl(
  subdomain: string,
  opts?: {
    protocol?: string;
    hostname?: string;
    port?: string;
    basePath?: string;
  },
): string {
  const origin = buildCompanyLoginOrigin(subdomain, opts);
  const basePath = (opts?.basePath ?? "").replace(/\/$/, "");
  return `${origin}${basePath}/auth/callback?next=${encodeURIComponent("/reset-password")}`;
}

export function isOperableCompanyStatus(status: string | null | undefined, approvalStatus?: string | null): boolean {
  if (approvalStatus === "rejected") return false;
  return status === "Active" || status === "Trial";
}
