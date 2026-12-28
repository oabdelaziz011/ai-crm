import { normalizeRestaurantPlaceText, restaurantCityNeedles, restaurantCountryCode } from "./restaurant-geo";

export type PosCustomerAddressRecord = {
  id: string;
  label: string;
  isDefault: boolean;
  country: string;
  governorate: string;
  city: string;
  district: string;
  street: string;
  buildingNumber: string;
  floor: string;
  apartment: string;
  landmark: string;
  addressLine: string;
  notes: string;
  latitude: number | null;
  longitude: number | null;
};

export type PosCustomerRecord = {
  id: string;
  name: string;
  phone: string;
  phoneE164: string;
  phoneCountryIso: string;
  secondaryPhone: string;
  governorate: string;
  cityArea: string;
  address: string;
  notes: string;
  latitude: number | null;
  longitude: number | null;
  addresses: PosCustomerAddressRecord[];
};

export type PosCustomerAddress = {
  governorate: string;
  cityArea: string;
  address: string;
  notes: string;
  country?: string;
  city?: string;
  district?: string;
  street?: string;
  buildingNumber?: string;
  floor?: string;
  apartment?: string;
  landmark?: string;
  latitude?: number | null;
  longitude?: number | null;
};

export type PosDeliveryZoneChoice = {
  id: string;
  name: string;
  is_active: boolean;
  fee: string | null;
  coverageKind?: string | null;
};

export type PosCoverageDecision =
  | { status: "covered"; zoneId: string; fee: string }
  | { status: "outside" }
  | { status: "needs_zone" }
  | { status: "needs_location" };

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function coord(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() && Number.isFinite(Number(value))) return Number(value);
  return null;
}

export function readPosCustomerAddress(value: unknown): PosCustomerAddressRecord | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  if (typeof row.id !== "string") return null;
  return {
    id: row.id,
    label: text(row.label),
    isDefault: row.is_default === true,
    country: text(row.country),
    governorate: text(row.governorate),
    city: text(row.city),
    district: text(row.district),
    street: text(row.street),
    buildingNumber: text(row.building_number),
    floor: text(row.floor),
    apartment: text(row.apartment),
    landmark: text(row.landmark),
    addressLine: text(row.address_line),
    notes: text(row.notes),
    latitude: coord(row.latitude),
    longitude: coord(row.longitude),
  };
}

export function readPosCustomer(value: unknown): PosCustomerRecord | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  if (typeof row.id !== "string" || typeof row.name !== "string" || !row.name.trim()) return null;
  const addresses = Array.isArray(row.addresses)
    ? row.addresses.flatMap((item) => {
      const address = readPosCustomerAddress(item);
      return address ? [address] : [];
    })
    : [];
  const fallback = addresses.find((item) => item.isDefault) ?? addresses[0] ?? null;
  return {
    id: row.id,
    name: row.name,
    phone: text(row.phone),
    phoneE164: text(row.phone_e164),
    phoneCountryIso: text(row.phone_country_iso),
    secondaryPhone: text(row.secondary_phone),
    governorate: text(row.governorate) || fallback?.governorate || "",
    cityArea: text(row.city_area) || fallback?.district || fallback?.city || "",
    address: text(row.address) || composeSavedAddress(fallback),
    notes: text(row.notes) || fallback?.notes || "",
    latitude: coord(row.latitude) ?? fallback?.latitude ?? null,
    longitude: coord(row.longitude) ?? fallback?.longitude ?? null,
    addresses,
  };
}

export function composeSavedAddress(address: PosCustomerAddressRecord | null): string {
  if (!address) return "";
  return [
    address.street,
    address.buildingNumber,
    address.floor,
    address.apartment,
    address.landmark,
    address.addressLine,
  ].map((part) => part.trim()).filter(Boolean).join("، ");
}

export function branchCountryIso(country: string | null | undefined): string | null {
  const code = restaurantCountryCode(country);
  return code || null;
}

export type DetailedAddressParts = {
  street: string;
  buildingNumber: string;
  floor: string;
  apartment: string;
  landmark: string;
  cityArea: string;
  governorate: string;
};

const ADDRESS_AREA_PHRASES = [
  "مدينة نصر",
  "مدينه نصر",
  "Nasr City",
  "المعادي",
  "Maadi",
  "القاهرة الجديدة",
  "New Cairo",
  "التجمع",
  "السادس من أكتوبر",
  "6th of October",
  "الشيخ زايد",
  "Sheikh Zayed",
  "الزمالك",
  "Zamalek",
  "مصر الجديدة",
  "Heliopolis",
  "المهندسين",
  "Mohandessin",
  "الدقي",
  "Dokki",
];

const ADDRESS_GOVERNORATES: Array<[string, string]> = [
  ["القاهرة", "القاهرة"],
  ["القاهره", "القاهرة"],
  ["Cairo", "Cairo"],
  ["الجيزة", "الجيزة"],
  ["الجيزه", "الجيزة"],
  ["Giza", "Giza"],
  ["الإسكندرية", "الإسكندرية"],
  ["الاسكندرية", "الإسكندرية"],
  ["Alexandria", "Alexandria"],
];

function foldAddressDigits(value: string): string {
  return value
    .replace(/[\u0660-\u0669]/g, (digit) => String(digit.charCodeAt(0) - 0x0660))
    .replace(/[\u06f0-\u06f9]/g, (digit) => String(digit.charCodeAt(0) - 0x06f0));
}

function cleanAddressPart(value: string): string {
  return value.replace(/^[\s،,.;:-]+|[\s،,.;:-]+$/g, "").replace(/\s+/g, " ").trim();
}

function captureAddressPart(text: string, pattern: RegExp): string {
  const match = text.match(pattern);
  return match?.[1] ? cleanAddressPart(match[1]) : "";
}

export function splitDetailedAddress(value: string): DetailedAddressParts {
  const text = foldAddressDigits(value).replace(/\s+/g, " ").trim();
  const empty: DetailedAddressParts = {
    street: "",
    buildingNumber: "",
    floor: "",
    apartment: "",
    landmark: "",
    cityArea: "",
    governorate: "",
  };
  if (!text) return empty;

  const apartment = captureAddressPart(
    text,
    /(?:رقم\s*الشقة|رقم\s*الشقه|الشقة|الشقه|شقة|شقه|apartment|apt\.?|unit)\s*(?:رقم|no\.?|number|#)?\s*([0-9]+[A-Za-z]?)/i,
  );
  const floor = captureAddressPart(
    text,
    /(?:الدور|الطابق|طابق|floor|fl\.?)\s*(?:رقم|no\.?)?\s*([0-9]+|الأرضي|الارضي|ارضي|ground|g)(?=\s|،|,|$)/i,
  );
  const buildingNumber = captureAddressPart(
    text,
    /(?:رقم\s*العمارة|رقم\s*العماره|عمارة|عماره|مبنى|مبني|building|bldg\.?)\s*(?:رقم|no\.?|number|#)?\s*([0-9]+[A-Za-z]?)/i,
  );
  const streetStop = "عمارة|عماره|مبنى|مبني|شقة|شقه|الدور|الطابق|مدينة|مدينه|حي|منطقة|منطقه|بجوار|أمام|امام|خلف|جنب|near|building|floor|apt\\.?|apartment";
  const street = captureAddressPart(
    text,
    new RegExp(`(?:شارع|street|st\\.)\\s+(.+?)(?=\\s+(?:${streetStop})(?=$|[\\s،,.;:/\\-])|\\s*(?:،|,|$))`, "i"),
  ) || cleanAddressPart(text.match(/([0-9]+\s+)?([A-Za-z][A-Za-z0-9 .'-]{1,40})\s+(?:street|st\.)(?=\s|،|,|$)/i)?.[2] ?? "");
  const landmark = captureAddressPart(
    text,
    /(?:^|[\s،,.;:/\-])(?:بجوار|أمام|امام|خلف|جنب|near|next to|landmark)(?=$|[\s،,.;:/\-])\s+([^،,\n]+?)(?=\s*(?:،|,|$))/i,
  );

  let cityArea = "";
  const haystack = normalizeRestaurantPlaceText(text);
  const phrase = ADDRESS_AREA_PHRASES.find((item) => haystack.includes(normalizeRestaurantPlaceText(item)));
  if (phrase) cityArea = phrase;
  if (!cityArea) {
    cityArea = captureAddressPart(
      text,
      /(?:مدينة|مدينه|حي|منطقة|منطقه|district)\s+([^،,\n]+?)(?=\s*(?:،|,|$|شارع|عمارة|شقة|الدور|بجوار))/i,
    );
    if (cityArea && text.includes(`مدينة ${cityArea}`)) cityArea = `مدينة ${cityArea}`;
  }

  let governorate = captureAddressPart(text, /(?:محافظة|محافظه|governorate)\s+([^،,\n]+?)(?=\s*(?:،|,|$))/i);
  if (!governorate) {
    const haystack = normalizeRestaurantPlaceText(text);
    const found = ADDRESS_GOVERNORATES.find(([needle]) => haystack.includes(normalizeRestaurantPlaceText(needle)));
    if (found) governorate = found[1];
  }

  return { street, buildingNumber, floor, apartment, landmark, cityArea, governorate };
}

export function applyDetailedAddressSplit<T extends { address: string } & Partial<DetailedAddressParts> & { district?: string }>(
  current: T,
  nextAddress: string,
): Partial<T> {
  const previous = splitDetailedAddress(current.address);
  const next = splitDetailedAddress(nextAddress);
  const pick = (field: keyof DetailedAddressParts): string => {
    const currentValue = String(current[field] ?? "");
    if (!currentValue || currentValue === previous[field]) return next[field] || "";
    return currentValue;
  };
  const cityArea = pick("cityArea");
  return {
    street: pick("street"),
    buildingNumber: pick("buildingNumber"),
    floor: pick("floor"),
    apartment: pick("apartment"),
    landmark: pick("landmark"),
    cityArea,
    district: cityArea,
    governorate: pick("governorate"),
  } as Partial<T>;
}

export function decidePosDeliveryCoverage(input: {
  zones: PosDeliveryZoneChoice[];
  selectedZoneId: string;
  mapped: boolean;
  point: { lat: number; lng: number } | null;
  resolvedZoneId: string | null;
}): PosCoverageDecision {
  const active = input.zones.filter((zone) => zone.is_active);
  if (active.length === 0) return { status: "outside" };
  const mappedZones = active.some((zone) => zone.coverageKind === "circle" || zone.coverageKind === "polygon");
  if (input.mapped || mappedZones) {
    if (!input.point) return { status: "needs_location" };
    const resolved = active.find((zone) => zone.id === input.resolvedZoneId);
    if (!resolved || resolved.fee == null || resolved.fee === "") return { status: "outside" };
    return { status: "covered", zoneId: resolved.id, fee: resolved.fee };
  }
  if (!input.selectedZoneId) return { status: "needs_zone" };
  const selected = active.find((zone) => zone.id === input.selectedZoneId);
  if (!selected || selected.fee == null || selected.fee === "") return { status: "outside" };
  return { status: "covered", zoneId: selected.id, fee: selected.fee };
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
  const area = normalizeRestaurantPlaceText(parts.cityArea);
  if (!area) return null;
  const ranked = zones
    .map((zone) => ({
      zone,
      needles: restaurantCityNeedles(zone.name).filter((needle) => needle.length >= 2),
    }))
    .filter((row) => row.needles.length > 0)
    .sort((left, right) => Math.max(...right.needles.map((needle) => needle.length)) - Math.max(...left.needles.map((needle) => needle.length)));
  return ranked.find((row) => row.needles.some((needle) => area === needle || area.includes(needle)))?.zone ?? null;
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
