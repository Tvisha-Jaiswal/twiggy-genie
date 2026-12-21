export interface Coordinates {
  lat: number;
  lng: number;
}

const EARTH_RADIUS_KM = 6371;
// Assumption: multiplies straight-line haversine distance to approximate road distance.
export const ROAD_DISTANCE_FACTOR = 1.3;
// Assumption: average delivery travel time per km of road distance.
export const MINUTES_PER_KM = 3;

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

export function averageCoordinates(points: readonly Coordinates[]): Coordinates | null {
  if (points.length === 0) {
    return null;
  }

  let latSum = 0;
  let lngSum = 0;
  for (const point of points) {
    latSum += point.lat;
    lngSum += point.lng;
  }

  return {
    lat: latSum / points.length,
    lng: lngSum / points.length,
  };
}

export function calculateEtaMinutes(
  prepMinutes: number,
  from: Coordinates,
  to: Coordinates,
): number {
  const roadDistanceKm = haversineKm(from, to) * ROAD_DISTANCE_FACTOR;
  return Math.ceil(prepMinutes + roadDistanceKm * MINUTES_PER_KM);
}
