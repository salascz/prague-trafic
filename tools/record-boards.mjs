// Live check against the real API, and fixture recorder for tests.
//
//   node tools/record-boards.mjs            print the planned itineraries for the default journeys now
//   node tools/record-boards.mjs --save     also save the raw responses to test/fixtures/
//
// The key is read from GOLEMIO_API_KEY or from ~/.config/prague-trafic/golemio.key.
// It is sent only to api.golemio.cz and never printed or written to a file.

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { fetchBoards } from "../js/api.js";
import { normalizeBoard, planJourney, boardNames } from "../js/planner.js";
import { DEFAULT_JOURNEYS } from "../js/config.js";

function apiKey() {
  if (process.env.GOLEMIO_API_KEY) return process.env.GOLEMIO_API_KEY.trim();
  try {
    return readFileSync(join(homedir(), ".config/prague-trafic/golemio.key"), "utf8").trim();
  } catch {
    console.error("No key: set GOLEMIO_API_KEY or create ~/.config/prague-trafic/golemio.key");
    process.exit(2);
  }
}

const key = apiKey();
const save = process.argv.includes("--save");
const time = new Intl.DateTimeFormat("cs-CZ", { hour: "numeric", minute: "2-digit", timeZone: "Europe/Prague" });
const t = (ms) => time.format(new Date(ms));

const from = [...new Set(DEFAULT_JOURNEYS.flatMap((j) => boardNames(j).from))];
const to = [...new Set(DEFAULT_JOURNEYS.flatMap((j) => boardNames(j).to))];
const now = Date.now();
const [depRaw, arrRaw] = await Promise.all([
  fetchBoards(from, "departures", { apiKey: key, minutesAfter: 90 }),
  fetchBoards(to, "arrivals", { apiKey: key, minutesAfter: 120 }),
]);
console.log(`departures: ${depRaw.departures.length} entries at ${depRaw.stops.map((s) => s.stop_id).join(", ")}`);
console.log(`arrivals:   ${arrRaw.departures.length} entries at ${arrRaw.stops.map((s) => s.stop_id).join(", ")}`);
console.log(`requests: ${depRaw.requests + arrRaw.requests}`);
console.log("per stop:", JSON.stringify({ departures: depRaw.counts, arrivals: arrRaw.counts }));
if (depRaw.truncated.length || arrRaw.truncated.length) console.warn("WARNING: truncated:", depRaw.truncated, arrRaw.truncated);

const departures = normalizeBoard(depRaw, "departures");
const arrivals = normalizeBoard(arrRaw, "arrivals");
for (const journey of DEFAULT_JOURNEYS) {
  console.log(`\n== ${journey.name} (now ${t(now)})`);
  const { itineraries } = planJourney({ journey, now, departures, arrivals });
  for (const it of itineraries) {
    const rides = it.steps
      .filter((s) => s.type === "ride")
      .map((s) => `${s.dep.route} ${t(s.dep.time)}${s.dep.delaySec ? ` (+${Math.round(s.dep.delaySec / 60)})` : ""} ${s.dep.stopName} ${s.dep.platform ?? ""} → ${s.arr.stopName} ${t(s.arr.time)}`);
    console.log(` - ${rides.join("  |  ")}${it.complete ? "" : "  | (no connection in data)"}`);
  }
}

if (save) {
  const dir = join(dirname(fileURLToPath(import.meta.url)), "../test/fixtures");
  mkdirSync(dir, { recursive: true });
  const meta = { recordedAt: new Date(now).toISOString(), from, to };
  writeFileSync(join(dir, "live.json"), JSON.stringify({ meta, departures: depRaw, arrivals: arrRaw }));
  console.log(`\nsaved ${join(dir, "live.json")}`);
}
