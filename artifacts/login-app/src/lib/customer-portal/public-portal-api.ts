import { resolveAuthenticatedApiBase } from "@/lib/api-server/normalize-api-base";
import type {
  PortalBookingRequest,
  PortalBookingResult,
  PortalPublicProfile,
  PortalResourceView,
  PortalServiceView,
  PortalSlotView,
} from "@/lib/customer-portal/types";

async function publicPortal<T>(path: string, body: Record<string, unknown>): Promise<T> {
  const base = resolveAuthenticatedApiBase();
  if (!base) throw new Error("API_SERVER_NOT_CONFIGURED");
  const response = await fetch(`${base}/public/portal/${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const payload = (await response.json().catch(() => ({}))) as { error?: string } & T;
  if (!response.ok) throw new Error(payload.error ?? "booking_unavailable");
  return payload;
}

export async function loadPublicPortalProfile(slug: string): Promise<PortalPublicProfile> {
  return publicPortal("profile", { slug });
}

export async function loadPublicPortalCatalog(companyId: string): Promise<{
  services: PortalServiceView[];
  resources: Array<PortalResourceView & { branchId: string | null }>;
  offers: Array<{ resourceId: string; serviceId: string }>;
}> {
  return publicPortal("catalog", { companyId });
}

export async function loadPublicPortalSlots(input: {
  companyId: string;
  resourceId: string;
  serviceId: string;
  date?: string;
  dates?: string[];
  durationMinutes?: number | null;
  branchId?: string | null;
}): Promise<Array<PortalSlotView & { date: string }>> {
  const payload = await publicPortal<{ slots?: Array<{ date?: string; startTime?: string; endTime?: string; available?: boolean }> }>(
    "slots",
    {
      companyId: input.companyId,
      resourceId: input.resourceId,
      serviceId: input.serviceId,
      date: input.date,
      dates: input.dates,
      durationMinutes: input.durationMinutes ?? null,
      branchId: input.branchId ?? null,
    },
  );
  return (payload.slots ?? []).flatMap((row) => {
    const startTime = typeof row.startTime === "string" ? row.startTime : "";
    const date = typeof row.date === "string" ? row.date : input.date ?? "";
    if (!startTime || !date) return [];
    return [{
      date,
      startTime,
      endTime: typeof row.endTime === "string" ? row.endTime : startTime,
      available: row.available !== false,
    }];
  });
}

export async function createPublicPortalBooking(request: PortalBookingRequest): Promise<PortalBookingResult> {
  return publicPortal<PortalBookingResult>("book", {
    companyId: request.companyId,
    resourceId: request.resourceId,
    serviceId: request.serviceId,
    date: request.date,
    slotStart: request.slotStart,
    branchId: request.branchId ?? null,
    notes: request.notes ?? null,
    pricingRuleId: request.pricingRuleId ?? null,
    visitType: request.visitType ?? null,
    customer: request.customer,
  });
}
