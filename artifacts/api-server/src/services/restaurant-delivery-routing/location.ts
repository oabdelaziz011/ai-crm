/**
 * Backend normalization for restaurant delivery locations.
 * Coordinates, country codes, and governorate codes are validated here.
 * This module never invents coordinates or coverage.
 */

export type RestaurantDeliveryLocationInput = {
  country?: unknown;
  governorate?: unknown;
  governorateName?: unknown;
  governorateCode?: unknown;
  governorate_code?: unknown;
  city?: unknown;
  district?: unknown;
  area?: unknown;
  address?: unknown;
  fullAddress?: unknown;
  line1?: unknown;
  latitude?: unknown;
  longitude?: unknown;
  lat?: unknown;
  lng?: unknown;
};

export type NormalizedRestaurantDeliveryLocation = {
  country: string | null;
  governorate: string | null;
  governorateCode: string | null;
  city: string | null;
  district: string | null;
  address: string | null;
  latitude: number | null;
  longitude: number | null;
};

export class RestaurantDeliveryLocationError extends Error {
  readonly code: string;

  constructor(code: string) {
    super(code);
    this.code = code;
  }
}

const EG_GOVERNORATES: Record<string, string> = {
  C: "Cairo",
  GZ: "Giza",
  ALX: "Alexandria",
  SHR: "Sharqia",
  DK: "Dakahlia",
  BH: "Beheira",
  FYM: "Faiyum",
  GH: "Gharbia",
  IS: "Ismailia",
  MNF: "Monufia",
  KB: "Qalyubia",
  WAD: "New Valley",
  SUZ: "Suez",
  ASN: "Aswan",
  AST: "Asyut",
  BNS: "Beni Suef",
  PTS: "Port Said",
  DT: "Damietta",
  JS: "South Sinai",
  KFS: "Kafr El Sheikh",
  MT: "Matrouh",
  LX: "Luxor",
  KN: "Qena",
  SIN: "North Sinai",
  SHG: "Sohag",
};

const SA_GOVERNORATES: Record<string, string> = {
  "01": "Riyadh",
  "02": "Makkah",
  "03": "Madinah",
  "04": "Eastern Province",
  "05": "Qassim",
  "06": "Hail",
  "07": "Tabuk",
  "08": "Northern Borders",
  "09": "Jazan",
  "10": "Najran",
  "11": "Bahah",
  "12": "Jawf",
  "14": "Asir",
};

const NAME_ALIASES: Record<string, { country: string; code: string }> = {
  cairo: { country: "EG", code: "C" },
  القاهره: { country: "EG", code: "C" },
  القاهرة: { country: "EG", code: "C" },
  giza: { country: "EG", code: "GZ" },
  الجيزه: { country: "EG", code: "GZ" },
  الجيزة: { country: "EG", code: "GZ" },
  alexandria: { country: "EG", code: "ALX" },
  riyadh: { country: "SA", code: "01" },
  الرياض: { country: "SA", code: "01" },
};

function text(value: unknown): string | null {
  if (value == null) return null;
  const trimmed = String(value).trim();
  return trimmed ? trimmed : null;
}

function fold(value: string): string {
  return value.normalize("NFKC").replace(/\s+/g, " ").trim().toLocaleLowerCase();
}

function catalog(country: string | null): Record<string, string> | null {
  if (country === "EG") return EG_GOVERNORATES;
  if (country === "SA") return SA_GOVERNORATES;
  return null;
}

function parseCoordinate(value: unknown): number | null {
  if (value == null || value === "") return null;
  const parsed = typeof value === "number" ? value : Number(String(value).trim());
  if (!Number.isFinite(parsed)) throw new RestaurantDeliveryLocationError("invalid_coordinates");
  return parsed;
}

export function normalizeRestaurantDeliveryLocation(
  input: RestaurantDeliveryLocationInput | null | undefined,
): NormalizedRestaurantDeliveryLocation {
  const source = input ?? {};
  const countryRaw = text(source.country);
  const country = countryRaw ? countryRaw.toUpperCase() : null;
  if (country && !/^[A-Z]{2}$/.test(country)) {
    throw new RestaurantDeliveryLocationError("invalid_country");
  }

  let governorate = text(source.governorate) ?? text(source.governorateName);
  let governorateCode = text(source.governorateCode) ?? text(source.governorate_code);
  if (governorateCode) {
    governorateCode = governorateCode.toUpperCase().replace(/^(EG|SA)-/, "");
  }

  const latitude = parseCoordinate(source.latitude ?? source.lat);
  const longitude = parseCoordinate(source.longitude ?? source.lng);
  if ((latitude == null) !== (longitude == null)) {
    throw new RestaurantDeliveryLocationError("invalid_coordinates");
  }
  if (
    latitude != null
    && longitude != null
    && (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180)
  ) {
    throw new RestaurantDeliveryLocationError("invalid_coordinates");
  }

  const places = catalog(country);
  if (governorateCode) {
    if (places) {
      const name = places[governorateCode];
      if (!name) throw new RestaurantDeliveryLocationError("invalid_governorate_code");
      governorate = governorate ?? name;
    } else if (!/^[A-Z0-9-]{1,16}$/.test(governorateCode)) {
      throw new RestaurantDeliveryLocationError("invalid_governorate_code");
    }
  } else if (governorate) {
    const alias = NAME_ALIASES[fold(governorate)];
    if (alias && (!country || country === alias.country)) {
      governorateCode = alias.code;
      governorate = catalog(alias.country)?.[alias.code] ?? governorate;
    } else if (places) {
      const match = Object.entries(places).find(([, name]) => fold(name) === fold(governorate!));
      if (match) {
        governorateCode = match[0];
        governorate = match[1];
      }
    }
  }

  return {
    country,
    governorate,
    governorateCode,
    city: text(source.city),
    district: text(source.district) ?? text(source.area),
    address: text(source.address) ?? text(source.fullAddress) ?? text(source.line1),
    latitude,
    longitude,
  };
}

export function locationNeedsPreciseDetails(location: NormalizedRestaurantDeliveryLocation): boolean {
  return location.latitude == null || location.longitude == null;
}

/** Phase 2 AI handoff. Do not geocode a typed address or assign a branch from it. */
export const RESTAURANT_NEEDS_PRECISE_LOCATION_HANDOFF = {
  status: "NEEDS_PRECISE_LOCATION",
  askCustomerToShareLocation: true,
  askCustomerForMapPin: true,
  geocodeTypedAddress: false,
  assignBranch: false,
  message: "Please share your location or drop a precise map pin. A typed address alone is not enough to assign a branch.",
} as const;
