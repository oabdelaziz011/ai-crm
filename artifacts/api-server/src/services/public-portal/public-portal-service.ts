/**
 * Public booking reads and writes for anonymous visitors.
 * Returns catalog and availability only. Customer, staff, and internal records stay off this path.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { createBookingDomainStack } from "@workspace/scheduling-engine";
import {
  isImportPhoneWritable,
  resolveImportPhoneIdentity,
} from "@workspace/ai-tool-router";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const TIME_PATTERN = /^\d{2}:\d{2}$/;
const MAX_DATES = 31;

export class PublicPortalError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(code: string, status = 400) {
    super(code);
    this.name = "PublicPortalError";
    this.code = code;
    this.status = status;
  }
}

type Row = Record<string, unknown>;

function asRow(value: unknown): Row | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Row) : null;
}

function str(value: unknown): string {
  return value == null ? "" : String(value).trim();
}

function uuid(value: unknown, code: string): string {
  const id = str(value).toLowerCase();
  if (!UUID_PATTERN.test(id)) throw new PublicPortalError(code, 400);
  return id;
}

export function createPublicPortalService(db: SupabaseClient) {
  const scheduling = createBookingDomainStack(db);

  async function companyIsPublic(companyId: string): Promise<boolean> {
    const portal = await db
      .from("customer_portal_settings")
      .select("enabled")
      .eq("company_id", companyId)
      .maybeSingle();
    if (asRow(portal.data)?.enabled === true) return true;
    const site = await db
      .from("web_presence_pages")
      .select("published, enabled")
      .eq("company_id", companyId)
      .maybeSingle();
    const page = asRow(site.data);
    return page?.published === true && page?.enabled === true;
  }

  async function requirePublicCompany(input: { companyId?: unknown; slug?: unknown }): Promise<string> {
    const slug = str(input.slug).toLowerCase();
    if (slug) {
      const portal = await db
        .from("customer_portal_settings")
        .select("company_id")
        .eq("slug", slug)
        .maybeSingle();
      const companyId = str(asRow(portal.data)?.company_id);
      if (companyId && (await companyIsPublic(companyId))) return companyId;
      throw new PublicPortalError("not_found", 404);
    }
    const companyId = uuid(input.companyId, "not_found");
    if (!(await companyIsPublic(companyId))) throw new PublicPortalError("not_found", 404);
    return companyId;
  }

  async function requireOffer(companyId: string, resourceId: string, serviceId: string, branchId?: string | null) {
    const resource = asRow(
      (
        await db
          .from("scheduling_resources")
          .select("id, company_id, branch_id, status, deleted_at")
          .eq("id", resourceId)
          .eq("company_id", companyId)
          .maybeSingle()
      ).data,
    );
    const service = asRow(
      (
        await db
          .from("scheduling_services")
          .select("id, company_id, status, deleted_at")
          .eq("id", serviceId)
          .eq("company_id", companyId)
          .maybeSingle()
      ).data,
    );
    if (!resource || resource.status !== "active" || resource.deleted_at) {
      throw new PublicPortalError("resource_not_found", 404);
    }
    if (!service || service.status !== "active" || service.deleted_at) {
      throw new PublicPortalError("service_not_found", 404);
    }
    if (branchId) {
      if (str(resource.branch_id) !== branchId) throw new PublicPortalError("branch_mismatch", 409);
    }
    const mapping = await db
      .from("resource_services")
      .select("id")
      .eq("company_id", companyId)
      .eq("resource_id", resourceId)
      .eq("service_id", serviceId)
      .is("deleted_at", null)
      .maybeSingle();
    if (!mapping.data) throw new PublicPortalError("service_not_offered", 409);
    return { branchId: str(resource.branch_id) || null };
  }

  return {
    async profile(input: { slug?: unknown }) {
      const companyId = await requirePublicCompany(input);
      const portal = await db
        .from("customer_portal_settings")
        .select("company_id, slug, enabled, description, timezone, branding, working_hours, location")
        .eq("company_id", companyId)
        .maybeSingle();
      const company = await db
        .from("companies")
        .select("name, logo_url")
        .eq("id", companyId)
        .maybeSingle();
      if (portal.error || company.error) throw new PublicPortalError("unavailable", 503);
      const row = asRow(portal.data);
      if (!row) throw new PublicPortalError("not_found", 404);
      const branding = (row.branding ?? {}) as Record<string, unknown>;
      const location = (row.location ?? {}) as Record<string, unknown>;
      const companyRow = asRow(company.data);
      return {
        companyId,
        slug: str(row.slug) || str(input.slug).toLowerCase(),
        name: str(companyRow?.name) || str(row.slug) || "Company",
        description: str(row.description) || null,
        timezone: str(row.timezone) || "UTC",
        enabled: row.enabled === true,
        branding: {
          logoUrl: str(branding.logoUrl) || str(companyRow?.logo_url) || null,
          coverImageUrl: str(branding.coverImageUrl) || null,
          primaryColor: str(branding.primaryColor) || "#6366f1",
          secondaryColor: str(branding.secondaryColor) || "#8b5cf6",
          fontFamily: str(branding.fontFamily) || "Inter, sans-serif",
          faviconUrl: str(branding.faviconUrl) || null,
          darkMode: branding.darkMode === true,
          customDomain: str(branding.customDomain) || null,
        },
        workingHours: row.working_hours && typeof row.working_hours === "object" ? row.working_hours : {},
        location: {
          address: str(location.address) || null,
          city: str(location.city) || null,
          country: str(location.country) || null,
          lat: typeof location.lat === "number" ? location.lat : null,
          lng: typeof location.lng === "number" ? location.lng : null,
        },
      };
    },

    async catalog(input: { companyId?: unknown; slug?: unknown }) {
      const companyId = await requirePublicCompany(input);
      const currencyResult = await db.rpc("resolve_company_operational_currency", { p_company_id: companyId });
      const companyCurrency = str(currencyResult.data).toUpperCase();
      if (currencyResult.error || !/^[A-Z]{3}$/.test(companyCurrency)) {
        throw new PublicPortalError("currency_unavailable", 409);
      }
      const [services, resources, mappings] = await Promise.all([
        db
          .from("scheduling_services")
          .select("id, name, description, duration_minutes, price_cents, currency")
          .eq("company_id", companyId)
          .eq("status", "active")
          .is("deleted_at", null)
          .order("name"),
        db
          .from("scheduling_resources")
          .select("id, name, resource_type, metadata, branch_id")
          .eq("company_id", companyId)
          .eq("status", "active")
          .is("deleted_at", null)
          .order("name"),
        db
          .from("resource_services")
          .select("resource_id, service_id")
          .eq("company_id", companyId)
          .is("deleted_at", null),
      ]);
      if (services.error || resources.error || mappings.error) {
        throw new PublicPortalError("unavailable", 503);
      }
      return {
        services: (services.data ?? []).flatMap((row) => {
          const stored = str(row.currency).toUpperCase();
          if (stored && stored !== companyCurrency) return [];
          return [{
            id: row.id,
            name: row.name,
            description: row.description ?? null,
            durationMinutes: Number(row.duration_minutes) || 0,
            priceCents: Number(row.price_cents) || 0,
            currency: companyCurrency,
          }];
        }),
        resources: (resources.data ?? []).map((row) => {
          const meta = (row.metadata ?? {}) as Record<string, unknown>;
          return {
            id: row.id,
            name: row.name,
            type: row.resource_type,
            specialty: typeof meta.specialty === "string" ? meta.specialty : null,
            experienceYears: typeof meta.experienceYears === "number" ? meta.experienceYears : null,
            profileImageUrl: typeof meta.profileImageUrl === "string" ? meta.profileImageUrl : null,
            rating: typeof meta.rating === "number" ? meta.rating : null,
            bio: typeof meta.bio === "string" ? meta.bio : null,
            branchId: row.branch_id ?? null,
          };
        }),
        offers: (mappings.data ?? []).map((row) => ({
          resourceId: row.resource_id,
          serviceId: row.service_id,
        })),
      };
    },

    async slots(input: {
      companyId?: unknown;
      slug?: unknown;
      resourceId?: unknown;
      serviceId?: unknown;
      date?: unknown;
      dates?: unknown;
      durationMinutes?: unknown;
      branchId?: unknown;
    }) {
      const companyId = await requirePublicCompany(input);
      const resourceId = uuid(input.resourceId, "resource_not_found");
      const serviceId = uuid(input.serviceId, "service_not_found");
      const branchId = str(input.branchId) ? uuid(input.branchId, "branch_mismatch") : null;
      await requireOffer(companyId, resourceId, serviceId, branchId);
      const dates = Array.isArray(input.dates)
        ? input.dates.map((value) => str(value)).filter((value) => DATE_PATTERN.test(value)).slice(0, MAX_DATES)
        : [];
      const single = str(input.date);
      if (dates.length === 0) {
        if (!DATE_PATTERN.test(single)) throw new PublicPortalError("invalid_date", 400);
        dates.push(single);
      }
      const slots: Array<{ date: string; startTime: string; endTime: string; available: true }> = [];
      for (const date of dates) {
        const resolved = await scheduling.slotGenerationEngine.getAvailableSlots(
          companyId,
          resourceId,
          serviceId,
          date,
          { respectBookingRules: true },
        );
        for (const startTime of resolved.slots) {
          slots.push({ date, startTime, endTime: startTime, available: true });
        }
      }
      return { slots };
    },

    async book(input: {
      companyId?: unknown;
      slug?: unknown;
      resourceId?: unknown;
      serviceId?: unknown;
      date?: unknown;
      slotStart?: unknown;
      branchId?: unknown;
      notes?: unknown;
      pricingRuleId?: unknown;
      visitType?: unknown;
      customer?: unknown;
    }) {
      const companyId = await requirePublicCompany(input);
      const resourceId = uuid(input.resourceId, "resource_not_found");
      const serviceId = uuid(input.serviceId, "service_not_found");
      const date = str(input.date);
      const slotStart = str(input.slotStart);
      if (!DATE_PATTERN.test(date) || !TIME_PATTERN.test(slotStart)) {
        throw new PublicPortalError("invalid_slot", 400);
      }
      const customer = asRow(input.customer) ?? {};
      const name = str(customer.name);
      const phone = str(customer.phone);
      if (name.length < 2 || phone.length < 6) throw new PublicPortalError("invalid_customer", 400);
      const branchId = str(input.branchId) ? uuid(input.branchId, "branch_mismatch") : null;
      const offer = await requireOffer(companyId, resourceId, serviceId, branchId);

      const phonePreview = resolveImportPhoneIdentity({
        phone,
        rowRegion: str(customer.phoneRegion) || null,
        source: "explicit",
      });
      if (!isImportPhoneWritable(phonePreview) || !phonePreview.identity?.phone_e164) {
        throw new PublicPortalError("invalid_phone", 400);
      }

      const upsert = await db.rpc("portal_upsert_customer", {
        p_company_id: companyId,
        p_name: name,
        p_email: str(customer.email) || null,
        p_phone: phonePreview.identity.phone_e164,
        p_owner_user_id: null,
        p_preferred_language: str(customer.preferredLanguage) || "en",
        p_marketing_consent: customer.marketingConsent === true,
        p_phone_e164: phonePreview.identity.phone_e164,
        p_phone_country_iso: phonePreview.identity.phone_country_iso,
        p_phone_region_source: phonePreview.identity.phone_region_source,
        p_phone_national: phonePreview.identity.phone_national,
      });
      if (upsert.error || !upsert.data) throw new PublicPortalError("booking_unavailable", 503);
      const customerId = String(upsert.data);

      try {
        const result = await scheduling.bookingDomain.createBooking({
          companyId,
          customerId,
          resourceId,
          serviceId,
          date,
          slotStart,
          source: "public_booking",
          notes: str(input.notes) || null,
          branchId: branchId ?? offer.branchId,
          visitType: str(input.visitType) || undefined,
          createdBy: null,
        });
        return {
          bookingId: result.booking.id,
          customerId,
          status: result.booking.status,
          startAt: result.booking.start_at,
          endAt: result.booking.end_at,
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : "booking_unavailable";
        throw new PublicPortalError(message.slice(0, 120), 409);
      }
    },
  };
}

export type PublicPortalService = ReturnType<typeof createPublicPortalService>;
