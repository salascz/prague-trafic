import { test } from "node:test";
import assert from "node:assert/strict";
import {
  normalizeBoard,
  rideOptions,
  planJourney,
  detectStartLeg,
  pickJourney,
  inHours,
  TRIP_MAX_MS,
  mergeStops,
  boardNames,
  validateJourneys,
} from "../js/planner.js";
import { walkingMinutes, distanceMeters } from "../js/geo.js";

// A tiny hand-made world, in the shape of the Golemio departure board response.
const T0 = Date.parse("2026-12-11T07:00:00Z");
const at = (min) => new Date(T0 + min * 60_000).toISOString();

const STOPS = [
  { stop_id: "T1", stop_name: "Okraj", stop_lat: 50.053501, stop_lon: 14.491714 },
  { stop_id: "T2", stop_name: "Město", stop_lat: 50.084518, stop_lon: 14.34767 },
  { stop_id: "T2A", stop_name: "Nádraží Město", stop_lat: 50.086113, stop_lon: 14.347584, platform_code: "A" },
  { stop_id: "T2B", stop_name: "Nádraží Město", stop_lat: 50.085994, stop_lon: 14.348458, platform_code: "B" },
  { stop_id: "T3A", stop_name: "Centrum", stop_lat: 50.088123, stop_lon: 14.315007, platform_code: "A" },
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
    { from: "Okraj", to: "Město" },
    { from: "Nádraží Město", to: "Centrum" },
  ],
};

// Departures at origins (Okraj, Nádraží Město) and arrivals at destinations (Město, Centrum).
const DEPARTURES = board(
  [
    dep("s1a", "S1", "T1", 5, { track: "2" }),
    dep("s1b", "S1", "T1", 35, { delaySec: 120, track: "2" }),
    dep("south", "S1", "T1", 10), // goes the other way: never arrives at Město
    dep("t1a", "1", "T2A", 20),
    dep("t1b", "1", "T2A", 22),
    dep("t1c", "1", "T2A", 30),
    dep("t1x", "1", "T2B", 21), // other direction, platform B
    dep("t1d", "1", "T2A", 52),
  ],
  "departures",
);
const ARRIVALS = board(
  [
    dep("s1a", "S1", "T2", 19, { track: "3" }),
    dep("s1b", "S1", "T2", 49, { delaySec: 120, track: "3" }),
    dep("t1a", "1", "T3A", 29),
    dep("t1b", "1", "T3A", 31),
    dep("t1c", "1", "T3A", 39),
    dep("t1d", "1", "T3A", 61),
  ],
  "arrivals",
);

test("walking time uses detour factor and rounds up", () => {
  const train = { lat: 50.084518, lon: 14.34767 };
  const tramA = { lat: 50.086113, lon: 14.347584 };
  const m = distanceMeters(train, tramA);
  assert.ok(m > 170 && m < 185, `distance ${m}`);
  assert.equal(walkingMinutes(train, tramA), 3); // 178 m * 1.3 / 80 = 2.9 -> 3
  assert.equal(walkingMinutes(train, train), 1); // never zero
});

test("normalizeBoard uses predicted time and falls back to scheduled", () => {
  const b = board([dep("a", "1", "T2A", 10, { delaySec: 60 }), dep("b", "1", "T2A", 12, { live: false })], "departures");
  assert.equal(b.entries[0].time, T0 + 11 * 60_000);
  assert.equal(b.entries[0].delaySec, 60);
  assert.equal(b.entries[1].time, T0 + 12 * 60_000);
  assert.equal(b.entries[1].delaySec, null);
  assert.equal(b.entries[0].stopName, "Nádraží Město");
  assert.equal(b.entries[0].platform, "A");
});

test("rideOptions keeps only trips that reach the destination (direction from data)", () => {
  const opts = rideOptions(JOURNEY.legs[0], DEPARTURES, ARRIVALS);
  assert.deepEqual(opts.map((o) => o.dep.tripId), ["s1a", "s1b"]);
  const trams = rideOptions(JOURNEY.legs[1], DEPARTURES, ARRIVALS);
  assert.deepEqual(trams.map((o) => o.dep.tripId), ["t1a", "t1b", "t1c", "t1d"]);
});

test("rideOptions honours a route filter", () => {
  const leg = { ...JOURNEY.legs[1], routes: ["17"] };
  assert.equal(rideOptions(leg, DEPARTURES, ARRIVALS).length, 0);
});

test("stop names are matched after Unicode normalisation (NFD input)", () => {
  const leg = { from: "Nádraží Město".normalize("NFD"), to: "Centrum".normalize("NFD") };
  assert.equal(rideOptions(leg, DEPARTURES, ARRIVALS).length, 4);
});

test("planJourney chains the train into the first reachable tram after the transfer walk", () => {
  const { itineraries } = planJourney({ journey: JOURNEY, now: T0, departures: DEPARTURES, arrivals: ARRIVALS });
  assert.equal(itineraries.length, 2);
  const [first, second] = itineraries;
  // Train arrives 07:19, walk 3 min -> ready 07:22 -> tram t1b at 07:22 (t1a at 07:20 is too early).
  const rides = first.steps.filter((s) => s.type === "ride").map((s) => s.dep.tripId);
  assert.deepEqual(rides, ["s1a", "t1b"]);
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
  assert.deepEqual(rides, ["s1a", "t1a"]);
});

test("slack accounts for walking from the current position; missed rides are dropped", () => {
  const nearTram = { lat: 50.0857, lon: 14.3476 }; // ~50 m from platform A
  const now = T0 + 19 * 60_000;
  const { itineraries } = planJourney({
    journey: JOURNEY,
    startLeg: 1,
    now,
    position: nearTram,
    departures: DEPARTURES,
    arrivals: ARRIVALS,
  });
  assert.deepEqual(itineraries.map((i) => i.steps[1].dep.tripId), ["t1a", "t1b", "t1c"]);
  assert.equal(itineraries[0].walkMinutes, 1);
  assert.equal(itineraries[0].slackMs, 0); // tram at :20, walk 1 min, now :19

  const later = planJourney({ journey: JOURNEY, startLeg: 1, now: now + 60_000, position: nearTram, departures: DEPARTURES, arrivals: ARRIVALS });
  assert.equal(later.itineraries[0].steps[1].dep.tripId, "t1b");
});

test("cancelled trips are reported, not planned", () => {
  const deps = board([dep("c1", "1", "T2A", 20, { canceled: true }), dep("t1c", "1", "T2A", 30)], "departures");
  const { itineraries, cancelled } = planJourney({ journey: JOURNEY, startLeg: 1, now: T0, departures: deps, arrivals: ARRIVALS });
  assert.deepEqual(cancelled.map((c) => c.tripId), []); // c1 never arrives in ARRIVALS
  const arrs = board([dep("c1", "1", "T3A", 29), dep("t1c", "1", "T3A", 39)], "arrivals");
  const r = planJourney({ journey: JOURNEY, startLeg: 1, now: T0, departures: deps, arrivals: arrs });
  assert.deepEqual(r.cancelled.map((c) => c.tripId), ["c1"]);
  assert.deepEqual(r.itineraries.map((i) => i.steps[1].dep.tripId), ["t1c"]);
});

test("detectStartLeg picks the leg whose boarding stop is nearest", () => {
  const stops = mergeStops(DEPARTURES, ARRIVALS);
  const atCityTrain = { lat: 50.0846, lon: 14.3476 };
  assert.equal(detectStartLeg(JOURNEY, atCityTrain, stops).index, 1);
  const atOuter = { lat: 50.054, lon: 14.49 };
  assert.equal(detectStartLeg(JOURNEY, atOuter, stops).index, 0);
  assert.equal(detectStartLeg(JOURNEY, null, stops), null);
});

test("far-away position gives no walking time instead of a silly one", () => {
  const brno = { lat: 49.19, lon: 16.61 };
  const { itineraries } = planJourney({ journey: JOURNEY, now: T0, position: brno, departures: DEPARTURES, arrivals: ARRIVALS });
  assert.equal(itineraries[0].walkMinutes, null);
});

test("boardNames and validateJourneys", () => {
  assert.deepEqual(boardNames(JOURNEY), { from: ["Okraj", "Nádraží Město"], to: ["Město", "Centrum"] });
  assert.deepEqual(boardNames(JOURNEY, 1), { from: ["Nádraží Město"], to: ["Centrum"] });
  assert.deepEqual(validateJourneys([JOURNEY]), []);
  assert.ok(validateJourneys([]).length);
  assert.ok(validateJourneys([JOURNEY, JOURNEY]).some((p) => p.includes("duplicate")));
  assert.ok(validateJourneys([{ id: "x", name: "X", legs: [{ from: "A" }] }]).some((p) => p.includes("get off")));
});

test("an earlier first ride that reaches the same final ride is dropped", () => {
  // Two trams both connect only to train s1late: keep the later tram (more slack).
  const journey = {
    id: "home",
    name: "Home",
    legs: [
      { from: "Centrum", to: "Nádraží Město" },
      { from: "Město", to: "Okraj" },
    ],
  };
  const deps = board(
    [dep("tA", "1", "T3A", 5), dep("tB", "1", "T3A", 13), dep("s1late", "S1", "T2", 40)],
    "departures",
  );
  const arrs = board(
    [dep("tA", "1", "T2B", 14), dep("tB", "1", "T2B", 22), dep("s1late", "S1", "T1", 55)],
    "arrivals",
  );
  const { itineraries } = planJourney({ journey, now: T0, departures: deps, arrivals: arrs });
  assert.deepEqual(itineraries.map((i) => i.steps[1].dep.tripId), ["tB"]);
});

test("missed connections come first when asked for, flagged", () => {
  const now = T0 + 6 * 60_000; // s1a left at :05 in the timetable, but the board still lists it
  const { itineraries } = planJourney({ journey: JOURNEY, now, departures: DEPARTURES, arrivals: ARRIVALS, missedMax: 2 });
  assert.deepEqual(itineraries.map((i) => [i.steps[1].dep.tripId, i.missed]), [["s1a", true], ["s1b", false]]);
  assert.ok(itineraries[0].slackMs < 0);
  // Not asked for: only catchable ones.
  const plain = planJourney({ journey: JOURNEY, now, departures: DEPARTURES, arrivals: ARRIVALS });
  assert.deepEqual(plain.itineraries.map((i) => i.steps[1].dep.tripId), ["s1b"]);
});

test("a pinned tram after the train is used even with negative spare; alternatives are listed", () => {
  // Train s1a arrives :19, walk 3 -> ready :22. Default tram t1b (:22). Pin t1a (:20): 2 min short.
  const pins = { firstTrip: "s1a", legs: { 1: "t1a" } };
  const { itineraries } = planJourney({ journey: JOURNEY, now: T0, departures: DEPARTURES, arrivals: ARRIVALS, pins });
  const [first, second] = itineraries;
  const tram = first.steps.find((s) => s.type === "ride" && s.legIndex === 1);
  assert.equal(tram.dep.tripId, "t1a");
  assert.equal(tram.pinned, true);
  assert.equal(first.steps[2].spareMs, -2 * 60_000);
  assert.deepEqual(tram.alternatives.map((a) => a.opt.dep.tripId), ["t1a", "t1b", "t1c", "t1d"]);
  // The pin does not leak into another connection.
  assert.equal(second.steps.filter((s) => s.type === "ride").every((s) => !s.pinned), true);
});

// Both ways change at Město: the train stop and the tram stop are ~180 m apart.
const BACK = {
  id: "home",
  name: "Home",
  legs: [
    { from: "Centrum", to: "Nádraží Město" },
    { from: "Město", to: "Okraj" },
  ],
};
const AT = {
  outer: { lat: 50.0535, lon: 14.4917 },
  // Just off the train: the way home boards right here, the tram to work a walk away.
  train: { lat: 50.0845, lon: 14.3477 },
  centre: { lat: 50.0881, lon: 14.315 },
};
const HOURS = [
  { ...JOURNEY, hours: { from: "04:00", to: "12:00" } },
  { ...BACK, hours: { from: "12:00", to: "04:00" } },
];
const pickAt = (position, opts = {}) =>
  pickJourney({ journeys: [JOURNEY, BACK], position, stops: mergeStops(DEPARTURES, ARRIVALS), now: T0, minutes: 8 * 60, ...opts });

test("pickJourney: at the start of a journey the nearest stop decides, whatever the hours", () => {
  assert.deepEqual(pickAt(AT.outer), { id: "to-work", remember: true });
  assert.deepEqual(pickAt(AT.centre), { id: "home", remember: true });
  assert.equal(pickAt(AT.outer, { journeys: HOURS, minutes: 20 * 60 }).id, "to-work");
  assert.equal(pickAt(AT.centre, { journeys: HOURS, minutes: 8 * 60 }).id, "home");
});

test("pickJourney: where you change, the trip in progress wins", () => {
  const trip = { id: "to-work", at: T0 - 40 * 60_000 };
  assert.equal(pickAt(AT.train, { trip, currentId: "home" }).id, "to-work");
  assert.equal(pickAt(AT.train, { trip: { ...trip, id: "home" }, currentId: "to-work" }).id, "home");
  // Also against the hours, e.g. going home early.
  assert.equal(pickAt(AT.train, { trip: { ...trip, id: "home" }, journeys: HOURS }).id, "home");
  // Its age counts from the start, so seeing it on the way does not renew it.
  assert.equal(pickAt(AT.train, { trip }).remember, false);
});

test("pickJourney: a trip ends on arrival, after a while, or when its journey is gone", () => {
  const trip = { id: "to-work", at: T0 - 60 * 60_000 };
  assert.equal(pickAt(AT.centre, { trip, currentId: "to-work" }).id, "home");
  const old = { id: "to-work", at: T0 - TRIP_MAX_MS };
  assert.equal(pickAt(AT.train, { trip: old, journeys: HOURS, minutes: 17 * 60 }).id, "home");
  assert.equal(pickAt(AT.train, { trip: { ...trip, id: "deleted" }, journeys: HOURS }).id, "to-work");
});

test("pickJourney: opened first where you change, the usual hours decide", () => {
  assert.deepEqual(pickAt(AT.train, { journeys: HOURS, currentId: "home" }), { id: "to-work", remember: true });
  assert.equal(pickAt(AT.train, { journeys: HOURS, minutes: 17 * 60, currentId: "to-work" }).id, "home");
  // Only the way home has hours, and it is outside them.
  assert.equal(pickAt(AT.train, { journeys: [JOURNEY, HOURS[1]], currentId: "home" }).id, "to-work");
});

test("pickJourney: without trip or hours, a near tie keeps the current journey", () => {
  assert.deepEqual(pickAt(AT.train, { currentId: "to-work" }), { id: "to-work", remember: false });
  assert.equal(pickAt(AT.train).id, "home");
  assert.equal(pickJourney({ journeys: [JOURNEY], position: AT.train, stops: new Map(), now: T0, minutes: 0 }), null);
});

test("usual hours may pass midnight and are validated", () => {
  const night = { from: "12:00", to: "4:00" };
  assert.deepEqual([12 * 60, 23 * 60, 3 * 60, 4 * 60, 8 * 60].map((m) => inHours(night, m)), [true, true, true, false, false]);
  assert.equal(inHours(undefined, 0), false);
  assert.deepEqual(validateJourneys(HOURS), []);
  for (const hours of [{ from: "05:00", to: "" }, { from: "25:00", to: "12:00" }, { from: "05:00", to: "05:00" }])
    assert.equal(validateJourneys([{ ...JOURNEY, hours }]).length, 1);
});
