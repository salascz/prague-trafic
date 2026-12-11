import { test } from "node:test";
import assert from "node:assert/strict";
import { demoBoard } from "../js/demo.js";
import { normalizeBoard, planJourney, boardNames } from "../js/planner.js";
import { DEFAULT_JOURNEYS } from "../js/config.js";

test("demo data plans complete itineraries for every default journey", () => {
  const now = Date.parse("2026-12-11T07:30:00+01:00");
  for (const journey of DEFAULT_JOURNEYS) {
    const names = boardNames(journey);
    const departures = normalizeBoard(demoBoard(names.from, "departures", now), "departures");
    const arrivals = normalizeBoard(demoBoard(names.to, "arrivals", now), "arrivals");
    const { itineraries } = planJourney({ journey, now, departures, arrivals });
    assert.equal(itineraries.length, 3, journey.name);
    assert.ok(itineraries.every((i) => i.complete), journey.name);
    for (const it of itineraries) {
      const rides = it.steps.filter((s) => s.type === "ride");
      assert.equal(rides.length, journey.legs.length);
      // Each ride ends after it starts, and the next one starts after the previous arrival.
      rides.forEach((r, i) => {
        assert.ok(r.arr.time > r.dep.time);
        if (i) assert.ok(r.dep.time >= rides[i - 1].arr.time);
      });
    }
  }
});
