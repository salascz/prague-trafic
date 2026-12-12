// Stop names for the journey editor: loading data/stops.json, searching it, and
// small helpers for editing journeys. No DOM here, so it can be tested in Node.

import { distanceMeters } from "./geo.js";

/** Lowercase, without diacritics: "Smíchovské nádraží" -> "smichovske nadrazi". */
export const fold = (s) =>
  String(s ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .trim();

/** [[name, lat, lon, kind]] -> [{ name, lat, lon, train, key }] */
export function prepareStops(rows) {
  return rows.map(([name, lat, lon, kind]) => ({ name, lat, lon, train: kind === "t", key: fold(name) }));
}

let loading = null;
/** Load the stop list once (it is ~110 kB compressed, so only when the editor opens). */
export function loadStops(url = "data/stops.json") {
  loading ??= fetch(url)
    .then((r) => {
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.json();
    })
    .then(prepareStops)
    .catch((e) => {
      loading = null;
      throw e;
    });
  return loading;
}

/**
 * Stops matching `query`, best first: whole name, then name start, then a word start,
 * then anywhere; every word of the query must appear. Ties go to the nearest stop
 * when `near` ({lat, lon}) is given, otherwise to the shorter name.
 */
export function searchStops(stops, query, { near = null, limit = 8 } = {}) {
  const q = fold(query);
  if (!q) return [];
  const words = q.split(/\s+/);
  const hits = [];
  for (const s of stops) {
    if (!words.every((w) => s.key.includes(w))) continue;
    let rank = 3;
    if (s.key === q) rank = 0;
    else if (s.key.startsWith(q)) rank = 1;
    else if (new RegExp(`(^|[\\s,.-])${q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`).test(s.key)) rank = 2;
    hits.push({ s, rank, dist: near ? distanceMeters(near, s) : s.name.length });
  }
  hits.sort((a, b) => a.rank - b.rank || a.dist - b.dist || a.s.name.localeCompare(b.s.name, "cs"));
  return hits.slice(0, limit).map((h) => h.s);
}

/** The exact stop name for user text, if the text is a known stop (diacritics optional). */
export function exactStop(stops, text) {
  const k = fold(text);
  return stops.find((s) => s.key === k) ?? null;
}

/** A journey id from its name, unique among `taken` ids. */
export function makeId(name, taken) {
  const base =
    fold(name)
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "journey";
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
  return id;
}

/** "7, 22 S9" -> ["7", "22", "S9"]; empty -> undefined. */
export function parseRoutes(text) {
  const list = String(text ?? "")
    .split(/[\s,;]+/)
    .map((r) => r.trim())
    .filter(Boolean);
  return list.length ? list : undefined;
}

/** The way back: legs in reverse order, each with from and to swapped. */
export function reverseJourney(journey, taken, suffix = " (back)") {
  const name = `${journey.name}${suffix}`;
  return {
    id: makeId(name, taken),
    name,
    legs: [...journey.legs].reverse().map((leg) => {
      const back = { from: leg.to, to: leg.from };
      if (leg.routes) back.routes = [...leg.routes];
      return back;
    }),
  };
}

/** Stop names a journey list uses that are not in the stop list. */
export function unknownStops(journeys, stops) {
  const known = new Set(stops.map((s) => s.name.normalize("NFC")));
  const missing = new Set();
  for (const j of journeys)
    for (const leg of j.legs ?? [])
      for (const n of [leg.from, leg.to].flat()) if (n && !known.has(String(n).normalize("NFC"))) missing.add(n);
  return [...missing];
}
