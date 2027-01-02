/**
 * Geocodes a typed restaurant delivery address.
 * A bare area name is not accepted as a verified point.
 */

export type RestaurantGeocodeHit = {
  latitude: number;
  longitude: number;
  label: string;
};

function westernDigits(text: string): string {
  return text
    .replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 1632))
    .replace(/[۰-۹]/g, (digit) => String(digit.charCodeAt(0) - 1776));
}

function detailedEnough(address: string): boolean {
  const text = westernDigits(address).trim();
  if (text.length < 12) return false;
  const words = text.split(/\s+/).filter(Boolean);
  return words.length >= 3 || /\d/.test(text);
}

async function searchNominatim(address: string): Promise<RestaurantGeocodeHit[]> {
  const url = new URL("https://nominatim.openstreetmap.org/search");
  url.searchParams.set("q", address);
  url.searchParams.set("format", "jsonv2");
  url.searchParams.set("limit", "3");
  const response = await fetch(url, {
    signal: AbortSignal.timeout(8000),
    headers: { "User-Agent": "ValueOR-local-restaurant-ordering" },
  });
  if (!response.ok) return [];
  const body = await response.json() as Array<Record<string, unknown>>;
  if (!Array.isArray(body)) return [];
  return body.flatMap((row) => {
    const latitude = Number(row.lat);
    const longitude = Number(row.lon);
    const label = typeof row.display_name === "string" ? row.display_name : "";
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || !label) return [];
    return [{ latitude, longitude, label }];
  });
}

export async function geocodeRestaurantDeliveryAddress(address: string): Promise<RestaurantGeocodeHit | null> {
  const query = westernDigits(address).trim();
  if (!detailedEnough(query)) return null;
  const hits = await searchNominatim(query);
  if (hits.length === 0) return null;
  if (hits.length > 1) {
    const first = hits[0]!;
    const second = hits[1]!;
    const latGap = Math.abs(first.latitude - second.latitude);
    const lngGap = Math.abs(first.longitude - second.longitude);
    if (latGap > 0.05 || lngGap > 0.05) return null;
  }
  return hits[0] ?? null;
}
