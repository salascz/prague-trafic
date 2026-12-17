// Runs the planner on real API responses recorded with `node tools/record-boards.mjs --save`.
// Skipped until a recording exists.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { detectStartLeg, mergeStops, normalizeBoard, pickJourney, planJourney, rideOptions } from "../js/planner.js";
import { DEFAULT_JOURNEYS } from "../js/config.js";

const file = new URL("./fixtures/live.json", import.meta.url);
const recorded = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null;

test("recorded live data: every leg has rides, all in the right direction", { skip: !recorded && "no recording yet" }, () => {
  const now = Date.parse(recorded.meta.recordedAt);
  const departures = normalizeBoard(recorded.departures, "departures");
  const arrivals = normalizeBoard(recorded.arrivals, "arrivals");

  for (const journey of DEFAULT_JOURNEYS) {
    for (const leg of journey.legs) {
      const opts = rideOptions(leg, departures, arrivals);
      assert.ok(opts.length > 0, `${leg.from} → ${leg.to}: no rides`);
      for (const { dep, arr } of opts) {
        assert.equal(dep.stopName, leg.from);
        assert.equal(arr.stopName, leg.to);
        assert.ok(arr.time > dep.time);
      }
    }
    const { itineraries } = planJourney({ journey, now, departures, arrivals });
    assert.ok(itineraries.length > 0, `${journey.name}: no itineraries`);
  }

  // The same stop pair in opposite directions must never share a trip (direction comes from the data).
  const there = rideOptions(DEFAULT_JOURNEYS[0].legs[1], departures, arrivals);
  const back = new Set(rideOptions(DEFAULT_JOURNEYS[1].legs[0], departures, arrivals).map((o) => o.dep.tripId));
  assert.ok(there.length && back.size);
  assert.ok(there.every((o) => !back.has(o.dep.tripId)), "a trip listed in both directions");
  // Each direction boards at its own platforms.
  const herePlatforms = new Set(there.map((o) => o.dep.stopId));
  const backDeps = rideOptions(DEFAULT_JOURNEYS[1].legs[0], departures, arrivals).map((o) => o.arr.stopId);
  assert.ok(backDeps.every((id) => !herePlatforms.has(id)), "arrivals the other way come in at the boarding platforms");
});

test("recorded live data: at every platform in Smíchov the direction holds", { skip: !recorded && "no recording yet" }, () => {
  const now = Date.parse(recorded.meta.recordedAt);
  const departures = normalizeBoard(recorded.departures, "departures");
  const arrivals = normalizeBoard(recorded.arrivals, "arrivals");
  const stops = mergeStops(departures, arrivals);
  const named = (...names) => [...stops.values()].filter((s) => names.includes(s.name) && s.lat != null);
  const platforms = named("Praha-Smíchov", "Smíchovské nádraží");
  assert.ok(platforms.length > 10);
  const [work, home] = DEFAULT_JOURNEYS;
  const pick = (position, opts) => pickJourney({ journeys: DEFAULT_JOURNEYS, position, stops, now, minutes: 8 * 60, ...opts })?.id;

  for (const p of platforms) {
    const where = `${p.name} ${p.platform}`;
    for (const [j, other, minutes] of [[work, home, 8 * 60], [home, work, 17 * 60]]) {
      // On the way, whatever the hours say and whichever journey was on screen.
      const trip = { id: j.id, at: now - 20 * 60_000 };
      for (const m of [8 * 60, 17 * 60]) assert.equal(pick(p, { trip, minutes: m, currentId: other.id }), j.id, `${where}: trip ${j.id}`);
      // Opened here first: the usual hours.
      assert.equal(pick(p, { minutes, currentId: other.id }), j.id, `${where}: hours ${j.id}`);
      // And it continues with the second ride, which has connections.
      const leg = detectStartLeg(j, p, stops).index;
      assert.equal(leg, 1, `${where}: leg of ${j.id}`);
      const { itineraries } = planJourney({ journey: j, startLeg: leg, now, position: p, departures, arrivals });
      assert.ok(itineraries.length > 0, `${where}: no connection for ${j.id}`);
    }
  }
  // The trip to work is over at Anděl, the trip home at Radotín.
  for (const p of named("Anděl")) assert.equal(pick(p, { trip: { id: work.id, at: now }, currentId: work.id }), home.id);
  for (const p of named("Praha-Radotín")) assert.equal(pick(p, { trip: { id: home.id, at: now }, currentId: home.id }), work.id);
});
