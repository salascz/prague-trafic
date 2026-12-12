import { test } from "node:test";
import assert from "node:assert/strict";
import {
  normalizeBoard,
  rideOptions,
  planJourney,
  detectStartLeg,
  mergeStops,
  boardNames,
  validateJourneys,
} from "../js/planner.js";
import { walkingMinutes, distanceMeters } from "../js/geo.js";

// A tiny hand-made world, in the shape of the Golemio departure board response.
const T0 = Date.parse("2026-12-11T07:00:00Z");
const at = (min) => new Date(T0 + min * 60_000).toISOString();

const STOPS = [
  { stop_id: "U461Z301", stop_name: "Praha-Uhříněves", stop_lat: 50.033501, stop_lon: 14.591714 },
  { stop_id: "U463Z301", stop_name: "Praha-Vršovice", stop_lat: 50.064518, stop_lon: 14.44767 },
  { stop_id: "U463Z1P", stop_name: "Nádraží Vršovice", stop_lat: 50.066113, stop_lon: 14.447584, platform_code: "A" },
  { stop_id: "U463Z2P", stop_name: "Nádraží Vršovice", stop_lat: 50.065994, stop_lon: 14.448458, platform_code: "B" },
  { stop_id: "U878Z1P", stop_name: "Výtoň", stop_lat: 50.068123, stop_lon: 14.415007, platform_code: "A" },
];

function dep(tripId, route, stopId, min, { delaySec = 0, live = true, canceled = false, headsign = "X", track = null } = {}) {
  const stamp = { scheduled: at(min), predicted: live ? at(min + delaySec / 60) : null };
  return {
    arrival_timestamp: stamp,
    departure_timestamp: stamp,
    delay: { is_available: live, seconds: live ? delaySec : null },
    route: { short_name: route, type: 0 },
    stop: { id: stopId, platform_code: track },
    trip: { id: tripId, headsign, is_canceled: canceled, is_at_stop: false },
  };
}

const board = (departures, kind) => normalizeBoard({ stops: STOPS, departures }, kind);

const JOURNEY = {
  id: "to-work",
  name: "To work",
  legs: [
    { from: "Praha-Uhříněves", to: "Praha-Vršovice" },
    { from: "Nádraží Vršovice", to: "Výtoň" },
  ],
};

// Departures at origins (Uhříněves, Nádraží Vršovice) and arrivals at destinations (Vršovice, Výtoň).
const DEPARTURES = board(
  [
    dep("s9a", "S9", "U461Z301", 5, { track: "2" }),
    dep("s9b", "S9", "U461Z301", 35, { delaySec: 120, track: "2" }),
    dep("south", "S9", "U461Z301", 10), // goes away from Prague: never arrives at Vršovice
    dep("t7a", "7", "U463Z1P", 20),
    dep("t7b", "7", "U463Z1P", 22),
    dep("t7c", "7", "U463Z1P", 30),
    dep("t7x", "7", "U463Z2P", 21), // other direction, platform B
    dep("t7d", "7", "U463Z1P", 52),
  ],
  "departures",
);
const ARRIVALS = board(
  [
    dep("s9a", "S9", "U463Z301", 19, { track: "3" }),
    dep("s9b", "S9", "U463Z301", 49, { delaySec: 120, track: "3" }),
    dep("t7a", "7", "U878Z1P", 29),
    dep("t7b", "7", "U878Z1P", 31),
    dep("t7c", "7", "U878Z1P", 39),
    dep("t7d", "7", "U878Z1P", 61),
  ],
  "arrivals",
);

test("walking time uses detour factor and rounds up", () => {
  const train = { lat: 50.064518, lon: 14.44767 };
  const tramA = { lat: 50.066113, lon: 14.447584 };
  const m = distanceMeters(train, tramA);
  assert.ok(m > 170 && m < 185, `distance ${m}`);
  assert.equal(walkingMinutes(train, tramA), 3); // 178 m * 1.3 / 80 = 2.9 -> 3
  assert.equal(walkingMinutes(train, train), 1); // never zero
});

test("normalizeBoard uses predicted time and falls back to scheduled", () => {
  const b = board([dep("a", "7", "U463Z1P", 10, { delaySec: 60 }), dep("b", "7", "U463Z1P", 12, { live: false })], "departures");
  assert.equal(b.entries[0].time, T0 + 11 * 60_000);
  assert.equal(b.entries[0].delaySec, 60);
  assert.equal(b.entries[1].time, T0 + 12 * 60_000);
  assert.equal(b.entries[1].delaySec, null);
  assert.equal(b.entries[0].stopName, "Nádraží Vršovice");
  assert.equal(b.entries[0].platform, "A");
});

test("rideOptions keeps only trips that reach the destination (direction from data)", () => {
  const opts = rideOptions(JOURNEY.legs[0], DEPARTURES, ARRIVALS);
  assert.deepEqual(opts.map((o) => o.dep.tripId), ["s9a", "s9b"]);
  const trams = rideOptions(JOURNEY.legs[1], DEPARTURES, ARRIVALS);
  assert.deepEqual(trams.map((o) => o.dep.tripId), ["t7a", "t7b", "t7c", "t7d"]);
});

test("rideOptions honours a route filter", () => {
  const leg = { ...JOURNEY.legs[1], routes: ["17"] };
  assert.equal(rideOptions(leg, DEPARTURES, ARRIVALS).length, 0);
});

test("stop names are matched after Unicode normalisation (NFD input)", () => {
  const leg = { from: "Nádraží Vršovice".normalize("NFD"), to: "Výtoň".normalize("NFD") };
  assert.equal(rideOptions(leg, DEPARTURES, ARRIVALS).length, 4);
});

test("planJourney chains the train into the first reachable tram after the transfer walk", () => {
  const { itineraries } = planJourney({ journey: JOURNEY, now: T0, departures: DEPARTURES, arrivals: ARRIVALS });
  assert.equal(itineraries.length, 2);
  const [first, second] = itineraries;
  // Train arrives 07:19, walk 3 min -> ready 07:22 -> tram t7b at 07:22 (t7a at 07:20 is too early).
  const rides = first.steps.filter((s) => s.type === "ride").map((s) => s.dep.tripId);
  assert.deepEqual(rides, ["s9a", "t7b"]);
  assert.equal(first.steps[2].minutes, 3);
  assert.equal(first.arrivalAt, T0 + 31 * 60_000);
  assert.ok(first.complete);
  // Delayed train: arrives 07:51, ready 07:54 -> tram at 07:52 missed -> none left in data.
  assert.equal(second.complete, false);
  assert.equal(second.steps.at(-1).type, "missing");
});

test("transferMinutes in config overrides the computed walk", () => {
  const journey = { ...JOURNEY, legs: [JOURNEY.legs[0], { ...JOURNEY.legs[1], transferMinutes: 0 }] };
  const { itineraries } = planJourney({ journey, now: T0, departures: DEPARTURES, arrivals: ARRIVALS });
  const rides = itineraries[0].steps.filter((s) => s.type === "ride").map((s) => s.dep.tripId);
  assert.deepEqual(rides, ["s9a", "t7a"]);
});

test("slack accounts for walking from the current position; missed rides are dropped", () => {
  const nearTram = { lat: 50.0657, lon: 14.4476 }; // ~50 m from platform A
  const now = T0 + 19 * 60_000;
  const { itineraries } = planJourney({
    journey: JOURNEY,
    startLeg: 1,
    now,
    position: nearTram,
    departures: DEPARTURES,
    arrivals: ARRIVALS,
  });
  assert.deepEqual(itineraries.map((i) => i.steps[1].dep.tripId), ["t7a", "t7b", "t7c"]);
  assert.equal(itineraries[0].walkMinutes, 1);
  assert.equal(itineraries[0].slackMs, 0); // tram at :20, walk 1 min, now :19

  const later = planJourney({ journey: JOURNEY, startLeg: 1, now: now + 60_000, position: nearTram, departures: DEPARTURES, arrivals: ARRIVALS });
  assert.equal(later.itineraries[0].steps[1].dep.tripId, "t7b");
});

test("cancelled trips are reported, not planned", () => {
  const deps = board([dep("c1", "7", "U463Z1P", 20, { canceled: true }), dep("t7c", "7", "U463Z1P", 30)], "departures");
  const { itineraries, cancelled } = planJourney({ journey: JOURNEY, startLeg: 1, now: T0, departures: deps, arrivals: ARRIVALS });
  assert.deepEqual(cancelled.map((c) => c.tripId), []); // c1 never arrives in ARRIVALS
  const arrs = board([dep("c1", "7", "U878Z1P", 29), dep("t7c", "7", "U878Z1P", 39)], "arrivals");
  const r = planJourney({ journey: JOURNEY, startLeg: 1, now: T0, departures: deps, arrivals: arrs });
  assert.deepEqual(r.cancelled.map((c) => c.tripId), ["c1"]);
  assert.deepEqual(r.itineraries.map((i) => i.steps[1].dep.tripId), ["t7c"]);
});

test("detectStartLeg picks the leg whose boarding stop is nearest", () => {
  const stops = mergeStops(DEPARTURES, ARRIVALS);
  const atVrsoviceTrain = { lat: 50.0646, lon: 14.4476 };
  assert.equal(detectStartLeg(JOURNEY, atVrsoviceTrain, stops).index, 1);
  const inUhrineves = { lat: 50.034, lon: 14.59 };
  assert.equal(detectStartLeg(JOURNEY, inUhrineves, stops).index, 0);
  assert.equal(detectStartLeg(JOURNEY, null, stops), null);
});

test("far-away position gives no walking time instead of a silly one", () => {
  const brno = { lat: 49.19, lon: 16.61 };
  const { itineraries } = planJourney({ journey: JOURNEY, now: T0, position: brno, departures: DEPARTURES, arrivals: ARRIVALS });
  assert.equal(itineraries[0].walkMinutes, null);
});

test("boardNames and validateJourneys", () => {
  assert.deepEqual(boardNames(JOURNEY), { from: ["Praha-Uhříněves", "Nádraží Vršovice"], to: ["Praha-Vršovice", "Výtoň"] });
  assert.deepEqual(boardNames(JOURNEY, 1), { from: ["Nádraží Vršovice"], to: ["Výtoň"] });
  assert.deepEqual(validateJourneys([JOURNEY]), []);
  assert.ok(validateJourneys([]).length);
  assert.ok(validateJourneys([JOURNEY, JOURNEY]).some((p) => p.includes("duplicate")));
  assert.ok(validateJourneys([{ id: "x", name: "X", legs: [{ from: "A" }] }]).some((p) => p.includes("get off")));
});

test("an earlier first ride that reaches the same final ride is dropped", () => {
  // Two trams both connect only to train s9late: keep the later tram (more slack).
  const journey = {
    id: "home",
    name: "Home",
    legs: [
      { from: "Výtoň", to: "Nádraží Vršovice" },
      { from: "Praha-Vršovice", to: "Praha-Uhříněves" },
    ],
  };
  const deps = board(
    [dep("tA", "7", "U878Z1P", 5), dep("tB", "7", "U878Z1P", 13), dep("s9late", "S9", "U463Z301", 40)],
    "departures",
  );
  const arrs = board(
    [dep("tA", "7", "U463Z2P", 14), dep("tB", "7", "U463Z2P", 22), dep("s9late", "S9", "U461Z301", 55)],
    "arrivals",
  );
  const { itineraries } = planJourney({ journey, now: T0, departures: deps, arrivals: arrs });
  assert.deepEqual(itineraries.map((i) => i.steps[1].dep.tripId), ["tB"]);
});

test("missed connections come first when asked for, flagged", () => {
  const now = T0 + 6 * 60_000; // s9a left at :05 in the timetable, but the board still lists it
  const { itineraries } = planJourney({ journey: JOURNEY, now, departures: DEPARTURES, arrivals: ARRIVALS, missedMax: 2 });
  assert.deepEqual(itineraries.map((i) => [i.steps[1].dep.tripId, i.missed]), [["s9a", true], ["s9b", false]]);
  assert.ok(itineraries[0].slackMs < 0);
  // Not asked for: only catchable ones.
  const plain = planJourney({ journey: JOURNEY, now, departures: DEPARTURES, arrivals: ARRIVALS });
  assert.deepEqual(plain.itineraries.map((i) => i.steps[1].dep.tripId), ["s9b"]);
});

test("a pinned tram after the train is used even with negative spare; alternatives are listed", () => {
  // Train s9a arrives :19, walk 3 -> ready :22. Default tram t7b (:22). Pin t7a (:20): 2 min short.
  const pins = { firstTrip: "s9a", legs: { 1: "t7a" } };
  const { itineraries } = planJourney({ journey: JOURNEY, now: T0, departures: DEPARTURES, arrivals: ARRIVALS, pins });
  const [first, second] = itineraries;
  const tram = first.steps.find((s) => s.type === "ride" && s.legIndex === 1);
  assert.equal(tram.dep.tripId, "t7a");
  assert.equal(tram.pinned, true);
  assert.equal(first.steps[2].spareMs, -2 * 60_000);
  assert.deepEqual(tram.alternatives.map((a) => a.opt.dep.tripId), ["t7a", "t7b", "t7c", "t7d"]);
  // The pin does not leak into another connection.
  assert.equal(second.steps.filter((s) => s.type === "ride").every((s) => !s.pinned), true);
});
