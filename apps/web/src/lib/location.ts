export interface Coordinates {
  lat: number;
  lng: number;
}

export const MAX_CITY_DISTANCE_KM = 50;
const EARTH_RADIUS_KM = 6371;

function toRadians(degrees: number): number {
  return (degrees * Math.PI) / 180;
}

export function haversineKm(from: Coordinates, to: Coordinates): number {
  const dLat = toRadians(to.lat - from.lat);
  const dLng = toRadians(to.lng - from.lng);

  const sinDLat = Math.sin(dLat / 2);
  const sinDLng = Math.sin(dLng / 2);

  const a =
    sinDLat * sinDLat +
    Math.cos(toRadians(from.lat)) *
      Math.cos(toRadians(to.lat)) *
      sinDLng *
      sinDLng;

  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
  return EARTH_RADIUS_KM * c;
}

export type LocationValidationResult =
  | { ok: true; distanceKm: number | null }
  | { ok: false; distanceKm: number; message: string };

export function validateLocationNearCity(
  coords: Coordinates,
  city: string,
  cityCentre: Coordinates | null | undefined,
): LocationValidationResult {
  if (!cityCentre) {
    return { ok: true, distanceKm: null };
  }

  const distanceKm = haversineKm(coords, cityCentre);
  if (distanceKm > MAX_CITY_DISTANCE_KM) {
    return {
      ok: false,
      distanceKm,
      message: `Your location looks far from ${city}, so delivery times would not make sense. Change your city in your profile, or keep using the city centre estimate.`,
    };
  }

  return { ok: true, distanceKm };
}
