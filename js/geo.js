// Distance and walking-time helpers. Pure functions, no browser APIs.

const EARTH_RADIUS_M = 6371000;

/** Great-circle distance in metres between two {lat, lon} points. */
export function distanceMeters(a, b) {
  const rad = (d) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLon = rad(b.lon - a.lon);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.sqrt(h));
}

export const DEFAULT_WALKING = {
  // Streets are not straight lines: real walking distance is typically
  // 1.2-1.4x the straight-line distance in a city.
  detourFactor: 1.3,
  // About 4.8 km/h, a normal brisk pace.
  metersPerMinute: 80,
};

/**
 * Walking time in whole minutes (rounded up, at least 1) between two points,
 * estimated from straight-line distance.
 */
export function walkingMinutes(a, b, walking = DEFAULT_WALKING) {
  const meters = distanceMeters(a, b) * walking.detourFactor;
  return Math.max(1, Math.ceil(meters / walking.metersPerMinute));
}
