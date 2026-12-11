// Live vehicle positions: normalising the API's GeoJSON and choosing what to show.
// Pure functions, tested in test/vehicles.test.mjs.

import { distanceMeters } from "./geo.js";

// The vehicle API names route types; the departure board numbers them (GTFS).
const TYPE_NUMBERS = { tram: 0, metro: 1, train: 2, bus: 3, ferry: 4, funicular: 7, trolleybus: 11 };

/** /v2/public/vehiclepositions GeoJSON → [{ tripId, route, routeType, lat, lon, bearing, vehicleId, state }] */
export function normalizeVehicles(geojson) {
  const out = [];
  for (const f of geojson?.features ?? []) {
    const [lon, lat] = f.geometry?.coordinates ?? [];
    const p = f.properties ?? {};
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const type = p.route_type;
    out.push({
      tripId: p.gtfs_trip_id ?? null,
      route: p.gtfs_route_short_name ?? "?",
      routeType: Number.isFinite(Number(type)) ? Number(type) : TYPE_NUMBERS[type] ?? 3,
      lat,
      lon,
      bearing: Number.isFinite(p.bearing) ? p.bearing : null,
      vehicleId: p.vehicle_id ?? null,
      state: p.state_position ?? null,
    });
  }
  return out;
}

/**
 * Bounding box around points, padded by `padMeters`, in the API's format:
 * "topLeft.lat,topLeft.lon,bottomRight.lat,bottomRight.lon".
 */
export function boundingBox(points, padMeters = 2000) {
  const pts = points.filter((p) => Number.isFinite(p?.lat) && Number.isFinite(p?.lon));
  if (!pts.length) return null;
  const lats = pts.map((p) => p.lat);
  const lons = pts.map((p) => p.lon);
  const midLat = (Math.min(...lats) + Math.max(...lats)) / 2;
  const dLat = padMeters / 111_320;
  const dLon = padMeters / (111_320 * Math.cos((midLat * Math.PI) / 180));
  const r = (x) => x.toFixed(5);
  return [r(Math.max(...lats) + dLat), r(Math.min(...lons) - dLon), r(Math.min(...lats) - dLat), r(Math.max(...lons) + dLon)].join(",");
}

/**
 * The rides on the shown itineraries that a vehicle could be for:
 * Map<tripId, { route, headsign, boardStop, depTime, delaySec, rank }>.
 * `rank` is the index of the itinerary (0 = the first card).
 */
export function tripsOfInterest(itineraries, stops) {
  const trips = new Map();
  itineraries.forEach((it, rank) => {
    for (const s of it.steps) {
      if (s.type !== "ride" || trips.has(s.dep.tripId)) continue;
      trips.set(s.dep.tripId, {
        route: s.dep.route,
        headsign: s.dep.headsign,
        boardStop: stops.get(s.dep.stopId) ?? null,
        depTime: s.dep.time,
        delaySec: s.dep.delaySec,
        rank,
      });
    }
  });
  return trips;
}

/**
 * Split vehicles into the ones carrying a shown ride ("mine", with distance to the
 * boarding stop) and the rest of the same lines ("others").
 */
export function classifyVehicles(vehicles, trips) {
  const mine = [];
  const others = [];
  for (const v of vehicles) {
    const trip = v.tripId ? trips.get(v.tripId) : null;
    if (trip) {
      const meters = trip.boardStop ? distanceMeters(v, trip.boardStop) : null;
      mine.push({ ...v, trip, metersToStop: meters });
    } else {
      others.push(v);
    }
  }
  mine.sort((a, b) => a.trip.rank - b.trip.rank);
  return { mine, others };
}
