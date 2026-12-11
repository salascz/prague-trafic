// Runs the planner on real API responses recorded with `node tools/record-boards.mjs --save`.
// Skipped until a recording exists.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { normalizeBoard, planJourney, rideOptions } from "../js/planner.js";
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

  // The Vršovice tram leg towards Výtoň must board at platform A only (towards the centre).
  const tram = rideOptions(DEFAULT_JOURNEYS[0].legs[1], departures, arrivals);
  assert.ok(tram.every((o) => o.dep.stopId === "U463Z1P"), "tram to Výtoň boards at Nádraží Vršovice A");
});
