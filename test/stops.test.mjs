import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { prepareStops, searchStops, exactStop, makeId, parseRoutes, reverseJourney, unknownStops, fold } from "../js/stops.js";
import { DEFAULT_JOURNEYS } from "../js/config.js";
import { validateJourneys } from "../js/planner.js";

const STOPS = prepareStops(JSON.parse(readFileSync(new URL("../data/stops.json", import.meta.url), "utf8")));
const names = (list) => list.map((s) => s.name);

test("the stop list has the stops of the default journeys", () => {
  assert.ok(STOPS.length > 5000);
  assert.deepEqual(unknownStops(DEFAULT_JOURNEYS, STOPS), []);
  assert.equal(exactStop(STOPS, "Praha-Vršovice").train, true);
  assert.equal(exactStop(STOPS, "Nádraží Vršovice").train, false);
});

test("search ignores diacritics and case, best match first", () => {
  assert.equal(fold("Nádraží Vršovice"), "nadrazi vrsovice");
  assert.equal(searchStops(STOPS, "vyton")[0].name, "Výtoň");
  assert.equal(searchStops(STOPS, "uhrin")[0].name.startsWith("Praha-Uhříněves") || searchStops(STOPS, "uhrin")[0].name.startsWith("Uhříněves"), true);
  // Every word must match, in any order.
  assert.ok(names(searchStops(STOPS, "vrsovice nadr")).includes("Nádraží Vršovice"));
  assert.deepEqual(searchStops(STOPS, ""), []);
  assert.ok(searchStops(STOPS, "a", { limit: 5 }).length === 5);
});

test("search prefers stops near you on ties", () => {
  const vrsovice = { lat: 50.0661, lon: 14.448 };
  const hits = searchStops(STOPS, "nadrazi", { near: vrsovice, limit: 3 });
  assert.equal(hits[0].name, "Nádraží Vršovice");
});

test("ids, lines and the way back", () => {
  assert.equal(makeId("To parents", new Set()), "to-parents");
  assert.equal(makeId("Domů", new Set(["domu"])), "domu-2");
  assert.equal(makeId("", new Set()), "journey");
  assert.deepEqual(parseRoutes("7, 22 S9"), ["7", "22", "S9"]);
  assert.equal(parseRoutes("  "), undefined);

  const back = reverseJourney(DEFAULT_JOURNEYS[0], new Set(["to-work", "home"]));
  assert.deepEqual(back.legs, [
    { from: "Výtoň", to: "Nádraží Vršovice" },
    { from: "Praha-Vršovice", to: "Praha-Uhříněves" },
  ]);
  assert.deepEqual(validateJourneys([...DEFAULT_JOURNEYS, back]), []);
});
