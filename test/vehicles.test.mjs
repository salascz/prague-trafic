import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeVehicles, boundingBox, tripsOfInterest, classifyVehicles } from "../js/vehicles.js";

const feature = (trip, route, type, lat, lon, extra = {}) => ({
  type: "Feature",
  geometry: { type: "Point", coordinates: [lon, lat] },
  properties: { gtfs_trip_id: trip, gtfs_route_short_name: route, route_type: type, bearing: 90, vehicle_id: `v-${trip}`, ...extra },
});

test("normalizeVehicles reads GeoJSON [lon, lat] and maps route type names", () => {
  const v = normalizeVehicles({
    type: "FeatureCollection",
    features: [
      feature("t1", "7", "tram", 50.07, 14.43),
      feature("s1", "S9", "train", 50.05, 14.5),
      { type: "Feature", geometry: { type: "Point", coordinates: [] }, properties: {} },
    ],
  });
  assert.equal(v.length, 2);
  assert.deepEqual([v[0].lat, v[0].lon, v[0].routeType], [50.07, 14.43, 0]);
  assert.equal(v[1].routeType, 2);
  assert.equal(normalizeVehicles(null).length, 0);
});

test("boundingBox is top-left then bottom-right, padded", () => {
  const box = boundingBox([{ lat: 50.0, lon: 14.4 }, { lat: 50.1, lon: 14.6 }], 1000).split(",").map(Number);
  const [top, left, bottom, right] = box;
  assert.ok(top > 50.1 && bottom < 50.0 && left < 14.4 && right > 14.6);
  assert.ok(Math.abs(top - 50.1 - 1000 / 111_320) < 1e-4);
  assert.equal(boundingBox([]), null);
});

test("vehicles on shown rides are 'mine', with distance to the boarding stop", () => {
  const stop = { id: "U463Z1P", lat: 50.066113, lon: 14.447584 };
  const ride = (tripId, route) => ({
    type: "ride",
    dep: { tripId, route, headsign: "Kotlářka", stopId: "U463Z1P", time: 1, delaySec: 60 },
    arr: {},
  });
  const itineraries = [
    { steps: [{ type: "walk" }, ride("t1", "7")] },
    { steps: [{ type: "walk" }, ride("t2", "7")] },
  ];
  const trips = tripsOfInterest(itineraries, new Map([[stop.id, stop]]));
  assert.equal(trips.get("t2").rank, 1);

  const vehicles = normalizeVehicles({
    features: [feature("t2", "7", "tram", 50.0661, 14.4609), feature("t1", "7", "tram", 50.0661, 14.4476), feature("other", "7", "tram", 50.08, 14.4)],
  });
  const { mine, others } = classifyVehicles(vehicles, trips);
  assert.deepEqual(mine.map((v) => v.tripId), ["t1", "t2"]); // sorted by card order
  assert.ok(mine[0].metersToStop < 20);
  assert.ok(mine[1].metersToStop > 900 && mine[1].metersToStop < 1000);
  assert.deepEqual(others.map((v) => v.tripId), ["other"]);
});

import { pragueTimeToMs, normalizeVehicleDetail } from "../js/vehicles.js";

test("pragueTimeToMs converts Prague wall time, across midnight and DST", () => {
  // Winter (UTC+1): 15:20 Prague = 14:20Z.
  const winter = Date.parse("2026-12-11T14:00:00Z");
  assert.equal(new Date(pragueTimeToMs("15:20:00", winter)).toISOString(), "2026-12-11T14:20:00.000Z");
  // Summer (UTC+2): 15:20 Prague = 13:20Z.
  const summer = Date.parse("2026-07-01T13:00:00Z");
  assert.equal(new Date(pragueTimeToMs("15:20:00", summer)).toISOString(), "2026-07-01T13:20:00.000Z");
  // Trip past midnight written as 24:10, asked at 23:50 Prague.
  const late = Date.parse("2026-12-11T22:50:00Z");
  assert.equal(new Date(pragueTimeToMs("24:10:00", late)).toISOString(), "2026-12-11T23:10:00.000Z");
  // Asked just after midnight about 23:55 → yesterday evening.
  const early = Date.parse("2026-12-11T23:05:00Z"); // 00:05 Prague
  assert.equal(new Date(pragueTimeToMs("23:55:00", early)).toISOString(), "2026-12-11T22:55:00.000Z");
  assert.equal(pragueTimeToMs("nonsense", winter), null);
});

test("normalizeVehicleDetail: upcoming stops, descriptor, split shape", () => {
  const now = Date.parse("2026-12-11T14:00:00Z");
  const stop = (name, seq, t, rt, lon) => ({
    type: "Feature",
    geometry: { type: "Point", coordinates: [lon, 50.06] },
    properties: { stop_name: name, stop_sequence: seq, arrival_time: t, realtime_arrival_time: rt, shape_dist_traveled: seq },
  });
  const pt = (lon, d) => ({ type: "Feature", geometry: { type: "Point", coordinates: [lon, 50.06] }, properties: { shape_dist_traveled: d } });
  const d = normalizeVehicleDetail(
    {
      route_short_name: "7",
      trip_headsign: "Kotlářka",
      route_type: "tram",
      geometry: { type: "Point", coordinates: [14.45, 50.06] },
      delay: 120,
      last_stop_sequence: 2,
      shape_dist_traveled: 2.5,
      origin_timestamp: "2026-12-11T13:59:40Z",
      vehicle_descriptor: { vehicle_type: "Škoda 15T", operator: "DPP", vehicle_registration_number: "9301", is_air_conditioned: true },
      stop_times: { features: [stop("A", 1, "14:50:00", null, 14.5), stop("B", 2, "14:55:00", "14:57:00", 14.48), stop("C", 3, "15:00:00", "15:02:00", 14.46), stop("D", 4, "15:03:00", null, 14.44)] },
      shapes: { features: [pt(14.5, 1), pt(14.48, 2), pt(14.46, 3), pt(14.44, 4)] },
    },
    now,
  );
  assert.deepEqual(d.nextStops.map((s) => s.name), ["C", "D"]);
  assert.equal(new Date(d.nextStops[0].time).toISOString(), "2026-12-11T14:02:00.000Z"); // realtime preferred
  assert.equal(new Date(d.nextStops[1].time).toISOString(), "2026-12-11T14:03:00.000Z"); // falls back to schedule
  assert.equal(d.model, "Škoda 15T");
  assert.equal(d.airConditioned, true);
  assert.equal(d.accessible, null);
  assert.equal(d.delaySec, 120);
  assert.equal(d.shape.done.length, 2);
  assert.equal(d.shape.todo.length, 3); // 2 points + joint
  assert.equal(normalizeVehicleDetail(null, now), null);
});

import { vehicleProgress, departedTrips, bearingTo } from "../js/vehicles.js";
import { normalizeBoard, planJourney, mergeStops } from "../js/planner.js";

test("vehicleProgress uses heading: towards the stop = approaching, away = departed", () => {
  const stop = { lat: 50.0335, lon: 14.5917 }; // Praha-Uhříněves
  const east = { lat: 50.0335, lon: 14.6817 }; // ~6.4 km east (towards Říčany)
  assert.ok(Math.abs(bearingTo(east, stop) - 270) < 1);
  assert.equal(vehicleProgress({ ...east, bearing: 270 }, stop), "approaching");
  assert.equal(vehicleProgress({ ...east, bearing: 90 }, stop), "departed");
  assert.equal(vehicleProgress({ ...east, bearing: null }, stop), "unknown");
  assert.equal(vehicleProgress({ lat: 50.0340, lon: 14.5920, bearing: 90 }, stop), "at-stop");
});

test("a ride whose vehicle has left is dropped and the journey re-chains", () => {
  const T0 = Date.parse("2026-12-11T14:07:00Z");
  const at = (m) => new Date(T0 + m * 60_000).toISOString();
  const stops = [
    { stop_id: "U461Z301", stop_name: "Praha-Uhříněves", stop_lat: 50.0335, stop_lon: 14.5917 },
    { stop_id: "U463Z301", stop_name: "Praha-Vršovice", stop_lat: 50.0645, stop_lon: 14.4477 },
  ];
  const d = (trip, stop, m) => ({
    departure_timestamp: { scheduled: at(m), predicted: at(m) },
    arrival_timestamp: { scheduled: at(m), predicted: at(m) },
    delay: { is_available: true, seconds: 0 },
    route: { short_name: "S9", type: 2 },
    stop: { id: stop },
    trip: { id: trip, headsign: "Milovice" },
  });
  const departures = normalizeBoard({ stops, departures: [d("gone", "U461Z301", 0), d("next", "U461Z301", 30)] }, "departures");
  const arrivals = normalizeBoard({ stops, departures: [d("gone", "U463Z301", 13), d("next", "U463Z301", 43)] }, "arrivals");
  // The 'gone' train is 3 km past Uhříněves, heading west towards Prague.
  const vehicles = [{ tripId: "gone", lat: 50.04, lon: 14.55, bearing: 280 }];
  const gone = departedTrips(vehicles, departures, mergeStops(departures, arrivals), T0);
  assert.deepEqual([...gone], ["gone"]);
  const journey = { id: "w", name: "W", legs: [{ from: "Praha-Uhříněves", to: "Praha-Vršovice" }] };
  const { itineraries } = planJourney({ journey, now: T0, departures, arrivals, graceMs: 60_000, excludeTrips: gone });
  assert.deepEqual(itineraries.map((i) => i.steps[1].dep.tripId), ["next"]);
});

test("live-data cases: vehicles on their previous run are never 'departed'", () => {
  const stop = { lat: 50.0677, lon: 14.415 }; // Výtoň B
  // Seen live: tram 7 for a Výtoň departure 18 min ahead, 4 km away, heading away.
  const prevRun = { lat: 50.07, lon: 14.47, bearing: 90, state: "before_track_delayed" };
  assert.equal(vehicleProgress(prevRun, stop), "not-started");

  const T0 = Date.parse("2026-12-11T14:00:00Z");
  const entry = (tripId, mins) => ({ tripId, stopId: "S", time: T0 + mins * 60_000 });
  const stops = new Map([["S", { id: "S", ...stop }]]);
  const away = { lat: 50.07, lon: 14.47, bearing: 90, state: "on_track" };
  const deps = { entries: [entry("soon", 1), entry("later", 38)] };
  const gone = departedTrips(
    [
      { ...away, tripId: "soon" },
      { ...away, tripId: "later" },
    ],
    deps,
    stops,
    T0,
  );
  // Heading away 1 min before departure: gone. 38 min ahead: not judged.
  assert.deepEqual([...gone], ["soon"]);
});

test("vehicle detail prefers any realtime time and merges repeated stops", () => {
  const now = Date.parse("2026-12-11T14:00:00Z");
  const st = (name, seq, props) => ({ type: "Feature", geometry: { type: "Point", coordinates: [14.4, 50] }, properties: { stop_name: name, stop_sequence: seq, ...props } });
  const d = normalizeVehicleDetail(
    {
      last_stop_sequence: 0,
      stop_times: {
        features: [
          st("Praha-Eden", 1, { arrival_time: "15:27:00", realtime_arrival_time: null, realtime_departure_time: "15:28:25" }),
          st("Želivského", 2, { arrival_time: "15:30:00" }),
          st("Želivského", 3, { arrival_time: "15:30:30" }),
        ],
      },
    },
    now,
  );
  assert.equal(new Date(d.nextStops[0].time).toISOString(), "2026-12-11T14:28:25.000Z");
  assert.deepEqual(d.nextStops.map((s) => s.name), ["Praha-Eden", "Želivského"]);
});
