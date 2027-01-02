import type { SupabaseClient } from "@supabase/supabase-js";
import type {
  PortalBookingRequest,
  PortalBookingResult,
  PortalPolicySnapshot,
  PortalSlotView,
} from "@/lib/customer-portal/types";
import { portalBookingRateLimiter } from "@/lib/customer-portal/security/portal-rate-limiter";
import {
  createPublicPortalBooking,
  loadPublicPortalSlots,
} from "@/lib/customer-portal/public-portal-api";

/** Public booking orchestration. Guests read slots and create bookings through the public API. */
export class PublicBookingService {
  constructor(private readonly client: SupabaseClient) {}

  async getAvailableSlots(
    companyId: string,
    resourceId: string,
    serviceId: string,
    date: string,
    durationMinutes?: number | null,
  ): Promise<PortalSlotView[]> {
    const rows = await loadPublicPortalSlots({
      companyId,
      resourceId,
      serviceId,
      date,
      durationMinutes,
    });
    return rows.map((row) => ({
      startTime: row.startTime,
      endTime: row.endTime,
      available: row.available,
    }));
  }

  async getPolicies(companyId: string): Promise<PortalPolicySnapshot> {
    const { data } = await this.client
      .from("scheduling_booking_rules")
      .select("*")
      .eq("company_id", companyId)
      .maybeSingle();

    const { data: holidays } = await this.client
      .from("scheduling_holidays")
      .select("holiday_date")
      .eq("company_id", companyId);

    return {
      minBookingNoticeMinutes: data?.min_booking_notice_minutes ?? 0,
      maxAdvanceBookingDays: data?.max_booking_window_days ?? 90,
      minCancellationNoticeMinutes: data?.min_cancellation_notice_minutes ?? 0,
      minRescheduleNoticeMinutes: data?.min_reschedule_notice_minutes ?? 0,
      maxActiveBookingsPerCustomer: 10,
      blackoutDates: (holidays ?? []).map((h) => h.holiday_date),
    };
  }

  async createBooking(
    request: PortalBookingRequest,
    _ownerUserId?: string | null,
  ): Promise<PortalBookingResult> {
    const rateKey = `${request.companyId}:${request.customer.phone}`;
    if (!portalBookingRateLimiter.isAllowed(rateKey)) {
      throw new Error("Too many booking attempts. Please try again later.");
    }
    return createPublicPortalBooking(request);
  }
}
