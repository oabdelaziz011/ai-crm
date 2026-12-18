/**
 * First-party auth client for the Contabo runtime.
 * Login, refresh, and logout use the first-party API. Supabase Auth is not a fallback.
 */
export type FirstPartySession = {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  user: { id: string; email: string; companyId: string | null; isSuperAdmin: boolean };
};

function apiOrigin(): string {
  return String(import.meta.env?.VITE_API_SERVER_URL ?? "").replace(/\/$/, "");
}

export function firstPartyAuthEnabled(): boolean {
  return true;
}


async function post<T>(path: string, body: unknown): Promise<T> {
  const response = await fetch(`${apiOrigin()}/api/first-party/${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const payload = (await response.json()) as T & { error?: string };
  if (!response.ok) throw new Error(payload.error ?? "first_party_auth_failed");
  return payload;
}

export function loginWithFirstParty(email: string, password: string): Promise<FirstPartySession> {
  return post<FirstPartySession>("login", { email, password });
}

export function refreshFirstPartySession(refreshToken: string): Promise<FirstPartySession> {
  return post<FirstPartySession>("refresh", { refreshToken });
}

export function logoutFirstParty(refreshToken: string): Promise<{ success: boolean }> {
  return post("logout", { refreshToken });
}
