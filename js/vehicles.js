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
      mine.push({ ...v, trip, metersToStop: meters, progress: vehicleProgress(v, trip.boardStop) });
    } else {
      others.push(v);
    }
  }
  mine.sort((a, b) => a.trip.rank - b.trip.rank);
  return { mine, others };
}

const pragueParts = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/Prague",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

/**
 * GTFS "HH:MM:SS" (Prague local time, may exceed 24:00 for trips past midnight)
 * → epoch ms, taking the occurrence closest to `now`.
 */
export function pragueTimeToMs(hms, now) {
  const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(hms ?? "");
  if (!m) return null;
  const target = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3] ?? 0);
  const p = Object.fromEntries(pragueParts.formatToParts(new Date(now)).map((x) => [x.type, x.value]));
  const nowSec = Number(p.hour) * 3600 + Number(p.minute) * 60 + Number(p.second);
  let diff = target - nowSec;
  // Pick the day that puts the time nearest to now (handles 24:xx and late-evening queries).
  while (diff > 12 * 3600) diff -= 24 * 3600;
  while (diff < -12 * 3600) diff += 24 * 3600;
  return Math.floor(now / 1000) * 1000 + diff * 1000;
}

/**
 * /v2/public/vehiclepositions/{vehicleId}?scopes=info,stop_times,shapes,vehicle_descriptor
 * → what the vehicle panel shows.
 */
export function normalizeVehicleDetail(raw, now, maxStops = 5) {
  if (!raw) return null;
  const vd = raw.vehicle_descriptor ?? {};
  const stops = (raw.stop_times?.features ?? [])
    .map((f) => {
      const p = f.properties ?? {};
      const [lon, lat] = f.geometry?.coordinates ?? [];
      return {
        name: p.stop_name ?? "",
        seq: p.stop_sequence ?? 0,
        dist: p.shape_dist_traveled ?? null,
        // Trains often give only a realtime departure; prefer any realtime value.
        time: pragueTimeToMs(p.realtime_arrival_time ?? p.realtime_departure_time ?? p.arrival_time, now),
        scheduled: pragueTimeToMs(p.arrival_time, now),
        lat,
        lon,
      };
    })
    .sort((a, b) => a.seq - b.seq);
  const lastSeq = Number.isFinite(raw.last_stop_sequence) ? raw.last_stop_sequence : null;
  // A stop with two platforms can appear twice in a row: keep the first.
  const upcoming = (lastSeq == null ? stops : stops.filter((s) => s.seq > lastSeq)).filter(
    (s, i, list) => i === 0 || s.name !== list[i - 1].name,
  );

  const travelled = Number.isFinite(raw.shape_dist_traveled) ? raw.shape_dist_traveled : null;
  const shape = { done: [], todo: [] };
  for (const f of raw.shapes?.features ?? []) {
    const [lon, lat] = f.geometry?.coordinates ?? [];
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const d = f.properties?.shape_dist_traveled;
    (travelled != null && d != null && d <= travelled ? shape.done : shape.todo).push([lat, lon]);
  }
  // Join the two parts so the line has no gap at the vehicle.
  if (shape.done.length && shape.todo.length) shape.todo.unshift(shape.done.at(-1));

  const [lon, lat] = raw.geometry?.coordinates ?? [];
  return {
    route: raw.route_short_name ?? "?",
    headsign: raw.trip_headsign ?? "",
    routeType: raw.route_type ?? null,
    lat: Number.isFinite(lat) ? lat : null,
    lon: Number.isFinite(lon) ? lon : null,
    delaySec: Number.isFinite(raw.delay) ? raw.delay : null,
    state: raw.state_position ?? null,
    updatedAt: raw.origin_timestamp ? Date.parse(raw.origin_timestamp) : null,
    model: vd.vehicle_type ?? null,
    operator: vd.operator ?? null,
    registration: vd.vehicle_registration_number ?? null,
    accessible: vd.is_wheelchair_accessible ?? null,
    airConditioned: vd.is_air_conditioned ?? null,
    usb: vd.has_usb_chargers ?? null,
    nextStops: upcoming.slice(0, maxStops),
    shape,
  };
}

/** Initial compass bearing (degrees, 0 = north) from a to b. */
export function bearingTo(a, b) {
  const rad = (d) => (d * Math.PI) / 180;
  const y = Math.sin(rad(b.lon - a.lon)) * Math.cos(rad(b.lat));
  const x = Math.cos(rad(a.lat)) * Math.sin(rad(b.lat)) - Math.sin(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.cos(rad(b.lon - a.lon));
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

const AT_STOP_M = 150;

/**
 * Has a vehicle reached or left a stop? Uses the vehicle's heading: moving towards the
 * stop means it is still coming. Returns "at-stop", "approaching", "departed" or "unknown".
 */
export function vehicleProgress(vehicle, stop) {
  // "before_track*": the vehicle is still on its previous run; its position and
  // heading say nothing about this trip yet (seen in live data 2026-12-11).
  if (String(vehicle.state ?? "").startsWith("before_track")) return "not-started";
  if (!stop || !Number.isFinite(stop.lat)) return "unknown";
  if (distanceMeters(vehicle, stop) <= AT_STOP_M) return "at-stop";
  if (vehicle.bearing == null) return "unknown";
  const diff = Math.abs(((bearingTo(vehicle, stop) - vehicle.bearing + 540) % 360) - 180);
  // Within 100° of the direction to the stop: heading there (rails curve a little).
  return diff <= 100 ? "approaching" : "departed";
}

/**
 * Trip ids whose vehicle has already left the stop the departure board lists them at,
 * even though the board still shows the departure (late data, rounding, grace period).
 * Only departures due within `windowMs` are judged: further ahead, a vehicle heading
 * away is usually still finishing an earlier run (live data showed 6 of 23 such cases).
 */
export function departedTrips(vehicles, departures, stops, now, windowMs = 3 * 60_000) {
  const byTrip = new Map(vehicles.filter((v) => v.tripId).map((v) => [v.tripId, v]));
  const gone = new Set();
  for (const d of departures.entries) {
    if (d.time - now > windowMs) continue;
    const v = byTrip.get(d.tripId);
    if (v && vehicleProgress(v, stops.get(d.stopId)) === "departed") gone.add(d.tripId);
  }
  return gone;
}
