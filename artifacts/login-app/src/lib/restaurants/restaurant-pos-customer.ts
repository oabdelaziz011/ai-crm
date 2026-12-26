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
  return [parts.governorate, parts.cityArea, parts.address, parts.notes]
    .map((part) => part.trim())
    .filter(Boolean)
    .join("، ");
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
