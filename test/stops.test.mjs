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
  assert.equal(exactStop(STOPS, "Praha-Smíchov").train, true);
  assert.equal(exactStop(STOPS, "Smíchovské nádraží").train, false);
});

test("search ignores diacritics and case, best match first", () => {
  assert.equal(fold("Smíchovské nádraží"), "smichovske nadrazi");
  assert.equal(searchStops(STOPS, "andel")[0].name, "Anděl");
  assert.equal(searchStops(STOPS, "radot")[0].name.includes("Radotín"), true);
  // Every word must match, in any order.
  assert.ok(names(searchStops(STOPS, "nadr smichov")).includes("Smíchovské nádraží"));
  assert.deepEqual(searchStops(STOPS, ""), []);
  assert.ok(searchStops(STOPS, "a", { limit: 5 }).length === 5);
});

test("search prefers stops near you on ties", () => {
  assert.notEqual(searchStops(STOPS, "nadrazi")[0].name, "Nádraží Braník");
  const branik = { lat: 50.0288, lon: 14.4058 };
  const hits = searchStops(STOPS, "nadrazi", { near: branik, limit: 3 });
  assert.equal(hits[0].name, "Nádraží Braník");
});

test("ids, lines and the way back", () => {
  assert.equal(makeId("To parents", new Set()), "to-parents");
  assert.equal(makeId("Domů", new Set(["domu"])), "domu-2");
  assert.equal(makeId("", new Set()), "journey");
  assert.deepEqual(parseRoutes("7, 22 S9"), ["7", "22", "S9"]);
  assert.equal(parseRoutes("  "), undefined);

  const back = reverseJourney(DEFAULT_JOURNEYS[0], new Set(["to-work", "home"]));
  assert.deepEqual(back.legs, [
    { from: "Anděl", to: "Smíchovské nádraží" },
    { from: "Praha-Smíchov", to: "Praha-Radotín" },
  ]);
  assert.deepEqual(validateJourneys([...DEFAULT_JOURNEYS, back]), []);
});
