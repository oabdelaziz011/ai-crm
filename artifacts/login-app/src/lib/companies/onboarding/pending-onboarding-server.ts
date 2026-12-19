import type { CompanyOnboardingPayload } from "./types";
import type { BranchDraft } from "./branch-draft";

export type ServerPendingCompanyOnboarding = {
  payload: CompanyOnboardingPayload;
  branches: BranchDraft[] | null;
};

function apiOrigin(): string {
  const fromVite = import.meta.env?.VITE_API_SERVER_URL;
  return String(fromVite ?? "").replace(/\/$/, "");
}

function accessToken(): string | null {
  try {
    const raw = localStorage.getItem("valueor.first-party.session");
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { access_token?: string };
    return typeof parsed.access_token === "string" ? parsed.access_token : null;
  } catch {
    return null;
  }
}

export async function loadServerPendingCompanyOnboarding(): Promise<ServerPendingCompanyOnboarding | null> {
  const token = accessToken();
  if (!token) return null;
  try {
    const response = await fetch(`${apiOrigin()}/api/first-party/pending-onboarding`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!response.ok) return null;
    const body = (await response.json()) as {
      payload?: CompanyOnboardingPayload | null;
      branches?: BranchDraft[] | null;
    };
    if (!body.payload || typeof body.payload !== "object" || !body.payload.name) return null;
    return {
      payload: body.payload,
      branches: Array.isArray(body.branches) ? body.branches : null,
    };
  } catch {
    return null;
  }
}

export async function clearServerPendingCompanyOnboarding(): Promise<void> {
  const token = accessToken();
  if (!token) return;
  try {
    await fetch(`${apiOrigin()}/api/first-party/pending-onboarding`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch {
    /* best-effort */
  }
}
