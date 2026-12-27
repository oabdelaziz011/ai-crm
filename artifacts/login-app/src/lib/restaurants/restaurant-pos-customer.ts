export type PosCustomerRecord = {
  id: string;
  name: string;
  phone: string;
  governorate: string;
  cityArea: string;
  address: string;
  notes: string;
};

export type PosCustomerAddress = {
  governorate: string;
  cityArea: string;
  address: string;
  notes: string;
  latitude?: number | null;
  longitude?: number | null;
};

export function readPosCustomer(value: unknown): PosCustomerRecord | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  if (typeof row.id !== "string" || typeof row.name !== "string" || !row.name.trim()) return null;
  return {
    id: row.id,
    name: row.name,
    phone: typeof row.phone === "string" ? row.phone : "",
    governorate: typeof row.governorate === "string" ? row.governorate : "",
    cityArea: typeof row.city_area === "string" ? row.city_area : "",
    address: typeof row.address === "string" ? row.address : "",
    notes: typeof row.notes === "string" ? row.notes : "",
  };
}

export function composePosCustomerAddress(parts: PosCustomerAddress): string {
  return [parts.governorate, parts.cityArea, parts.address]
    .map((part) => part.trim())
    .filter(Boolean)
    .join("، ");
}

export const POS_UNMAPPED_SERVICE_RADIUS_M = 45_000;

export function branchServiceAreaQuery(name: string): string {
  return name.replace(/^(فرع|branch)\s+/iu, "").trim();
}

export function normalizeCoverageText(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

export function matchDeliveryZone<T extends { id: string; name: string }>(
  zones: T[],
  parts: { governorate: string; cityArea: string; address: string; notes: string },
): T | null {
  const area = normalizeCoverageText(parts.cityArea);
  const haystack = normalizeCoverageText([parts.governorate, parts.cityArea, parts.address, parts.notes].join(" "));
  if (!haystack) return null;
  const ranked = zones
    .map((zone) => ({ zone, name: normalizeCoverageText(zone.name) }))
    .filter((row) => row.name.length >= 2)
    .sort((left, right) => right.name.length - left.name.length);
  return ranked.find((row) => (
    haystack.includes(row.name)
    || (area.length >= 2 && (row.name.includes(area) || area.includes(row.name)))
  ))?.zone ?? null;
}

export function driverServesDeliveryZone(
  driver: { is_active?: boolean; branch_ids?: string[] | null; zone_ids?: string[] | null },
  branchId: string,
  zoneId: string,
): boolean {
  if (driver.is_active === false) return false;
  const branches = driver.branch_ids ?? [];
  if (branches.length > 0 && !branches.includes(branchId)) return false;
  const zones = driver.zone_ids ?? [];
  return zones.length === 0 || zones.includes(zoneId);
}

export function posDeliveryAddressPayload(parts: PosCustomerAddress): Record<string, string | number> | null {
  const payload: Record<string, string | number> = {
    governorate: parts.governorate.trim(),
    area: parts.cityArea.trim(),
    line1: parts.address.trim(),
    notes: parts.notes.trim(),
  };
  if (parts.latitude != null && parts.longitude != null) {
    payload.latitude = parts.latitude;
    payload.longitude = parts.longitude;
  }
  const entries = Object.entries(payload).filter(([, value]) => value !== "");
  return entries.length > 0 ? Object.fromEntries(entries) : null;
}
