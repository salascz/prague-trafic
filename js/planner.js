// Journey planning on top of PID departure boards. Pure functions, no browser APIs,
// so everything here is unit-tested in test/planner.test.mjs.
//
// A journey is a list of ride legs, each given by stop *names*:
//   { id, name, legs: [{ from: "Praha-Radotín", to: "Praha-Smíchov", routes?: ["S7"], transferMinutes?: 3 }],
//     hours?: { from: "05:00", to: "12:00" } }
//
// Direction is never configured. For each leg the app loads departures at `from`
// and arrivals at `to`; a trip that appears in both, arriving after it departs,
// goes the right way. This also yields the arrival time, which chains legs.

import { walkingMinutes, distanceMeters, DEFAULT_WALKING } from "./geo.js";

const MINUTE = 60_000;

const asList = (v) => (Array.isArray(v) ? v : [v]);
const nfc = (s) => String(s ?? "").normalize("NFC").trim();

function timeOf(ts) {
  if (!ts) return null;
  const iso = ts.predicted ?? ts.scheduled;
  return iso ? Date.parse(iso) : null;
}

/**
 * Turn a raw /v2/pid/departureboards response into
 * { stops: Map<stopId, Stop>, entries: Entry[] }.
 * `kind` is "departures" or "arrivals": it decides which timestamp is `time`.
 */
export function normalizeBoard(raw, kind) {
  const stops = new Map();
  for (const s of raw?.stops ?? []) {
    stops.set(s.stop_id, {
      id: s.stop_id,
      name: nfc(s.stop_name),
      platform: s.platform_code ?? null,
      lat: s.stop_lat,
      lon: s.stop_lon,
    });
  }
  const tsKey = kind === "arrivals" ? "arrival_timestamp" : "departure_timestamp";
  const entries = [];
  for (const d of raw?.departures ?? []) {
    const ts = d[tsKey];
    const time = timeOf(ts);
    if (time == null || !d.trip?.id) continue;
    const stop = stops.get(d.stop?.id);
    entries.push({
      tripId: d.trip.id,
      route: d.route?.short_name ?? "?",
      routeType: d.route?.type ?? null,
      headsign: d.trip.headsign ?? "",
      stopId: d.stop?.id,
      stopName: stop?.name ?? "",
      // Trains report the track; trams and buses use the stop's platform letter.
      platform: d.stop?.platform_code ?? stop?.platform ?? null,
      time,
      scheduled: ts?.scheduled ? Date.parse(ts.scheduled) : time,
      hasLive: Boolean(d.delay?.is_available),
      delaySec: d.delay?.is_available ? d.delay.seconds ?? 0 : null,
      canceled: Boolean(d.trip.is_canceled),
      atStop: Boolean(d.trip.is_at_stop),
    });
  }
  entries.sort((a, b) => a.time - b.time);
  return { stops, entries };
}

/** Merge several normalized boards' stop maps into one. */
export function mergeStops(...boards) {
  const all = new Map();
  for (const b of boards) for (const [id, s] of b?.stops ?? []) all.set(id, s);
  return all;
}

/** All rides for one leg: departures at `from` matched by trip with arrivals at `to`. */
export function rideOptions(leg, departures, arrivals) {
  const fromNames = new Set(asList(leg.from).map(nfc));
  const toNames = new Set(asList(leg.to).map(nfc));
  const routes = leg.routes?.length ? new Set(leg.routes.map(String)) : null;

  const arrByTrip = new Map();
  for (const a of arrivals.entries) {
    if (!toNames.has(a.stopName)) continue;
    const list = arrByTrip.get(a.tripId) ?? [];
    list.push(a);
    arrByTrip.set(a.tripId, list);
  }

  const options = [];
  for (const dep of departures.entries) {
    if (!fromNames.has(dep.stopName)) continue;
    if (routes && !routes.has(dep.route)) continue;
    const arr = (arrByTrip.get(dep.tripId) ?? []).find((a) => a.time > dep.time);
    if (arr) options.push({ dep, arr });
  }
  return options.sort((a, b) => a.dep.time - b.dep.time);
}

/** Nearest stop (by straight line) among stops with one of the given names. */
export function nearestStop(position, names, stops) {
  const wanted = new Set(asList(names).map(nfc));
  let best = null;
  for (const s of stops.values()) {
    if (!wanted.has(s.name) || s.lat == null) continue;
    const meters = distanceMeters(position, s);
    if (!best || meters < best.meters) best = { stop: s, meters };
  }
  return best;
}

/**
 * Which leg the user is at: the one whose boarding stop is nearest to them.
 * Returns { index, meters } or null without a position or known stops.
 */
export function detectStartLeg(journey, position, stops) {
  if (!position) return null;
  let best = null;
  journey.legs.forEach((leg, index) => {
    const near = nearestStop(position, leg.from, stops);
    if (near && (!best || near.meters < best.meters)) best = { index, meters: near.meters };
  });
  return best;
}

/** "5:30" -> 330 minutes after midnight, or null when it is not a time. */
function clockMinutes(text) {
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(text ?? "");
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/** Is `minutes` (after midnight) within a journey's `hours`? They may pass midnight. */
export function inHours(hours, minutes) {
  const from = clockMinutes(hours?.from);
  const to = clockMinutes(hours?.to);
  if (from == null || to == null) return false;
  return from <= to ? minutes >= from && minutes < to : minutes >= from || minutes < to;
}

// Stops of one interchange (train station and the tram stop outside) are this close.
const INTERCHANGE_M = 600;
// Journeys whose nearest stops differ by less than this tie: keep the current one.
const JOURNEY_TIE_M = 300;
// Further than this from its first stop, a journey is not counted as started.
const START_MAX_M = 2500;
// A trip in progress is forgotten after this long.
export const TRIP_MAX_MS = 3 * 3600_000;

/** At the journey's last stop, rather than at one where it boards? */
export function hasArrived(journey, position, stops) {
  const end = position && nearestStop(position, journey.legs.at(-1).to, stops);
  if (!end || end.meters > INTERCHANGE_M) return false;
  const board = detectStartLeg(journey, position, stops);
  return !board || end.meters < board.meters;
}

/**
 * Which journey to show at `position`. Location cannot tell the direction at a stop
 * where you change, as the way there and the way back both pass it. So, in order:
 *
 * 1. the trip in progress (`trip`: { id, at }), until it arrives, expires, or you are
 *    at the start of another journey and away from this one;
 * 2. where you change, the journey whose `hours` include `minutes` (after midnight),
 *    or else one without hours rather than one outside its hours;
 * 3. the journey with the nearest boarding stop; near ties keep `currentId`.
 *
 * Returns { id, remember } or null when no stop positions are known. `remember` says
 * the choice is sure enough to save as the trip in progress, starting now.
 */
export function pickJourney({ journeys, position, stops, now, minutes, currentId = null, trip = null }) {
  const ranked = journeys
    .map((j) => ({ j, near: detectStartLeg(j, position, stops) }))
    .filter((r) => r.near)
    .sort((a, b) => a.near.meters - b.near.meters);
  if (!ranked.length) return null;
  const atStart = (r) => r.near.index === 0 && r.near.meters <= START_MAX_M;
  const [best] = ranked;

  const going = trip && now - trip.at < TRIP_MAX_MS ? ranked.find((r) => r.j.id === trip.id) : null;
  if (going && !hasArrived(going.j, position, stops)) {
    const elsewhere =
      going.near.meters > INTERCHANGE_M && ranked.some((r) => r !== going && r.near.index === 0 && r.near.meters <= INTERCHANGE_M);
    if (!elsewhere) return { id: going.j.id, remember: atStart(going) };
  }

  if (best.near.index > 0) {
    const changing = ranked.filter((r) => r.near.index > 0 && r.near.meters - best.near.meters <= INTERCHANGE_M);
    const active = changing.filter((r) => inHours(r.j.hours, minutes));
    const open = changing.filter((r) => !r.j.hours);
    const fit = active.length ? active : open;
    if (fit.length && fit.length < changing.length) {
      const pick = fit.find((r) => r.j.id === currentId) ?? fit[0];
      return { id: pick.j.id, remember: active.length > 0 };
    }
  }

  const tied = ranked.filter((r) => r.near.meters - best.near.meters < JOURNEY_TIE_M);
  const pick = tied.find((r) => r.j.id === currentId) ?? best;
  return { id: pick.j.id, remember: atStart(pick) };
}

function transferMinutes(leg, fromStop, toStop, walking) {
  if (Number.isFinite(leg.transferMinutes)) return leg.transferMinutes;
  if (!fromStop || !toStop || fromStop.id === toStop.id) return 0;
  return walkingMinutes(fromStop, toStop, walking);
}

/**
 * Build up to `max` itineraries for a journey starting at leg `startLeg`.
 *
 * - `position` ({lat, lon}) gives the walk to the first boarding stop; without it,
 *   `firstWalkMinutes` is used (null = unknown: slack is then time to departure).
 * - `slackMs` on each itinerary is how long the user can wait before leaving.
 * - Rides that would need negative slack below `graceMs` are skipped.
 * - Later legs take the earliest ride reachable after the transfer walk, unless
 *   `pins` ({ firstTrip, legs: { [legIndex]: tripId } }) names another ride for the
 *   connection starting with `firstTrip`: then that one is used, even with negative spare.
 * - Up to `missedMax` connections you would normally miss are included first, flagged
 *   `missed`, so you can still go for one when it runs late.
 */
export function planJourney({
  journey,
  startLeg = 0,
  now,
  position = null,
  firstWalkMinutes = null,
  departures,
  arrivals,
  walking = DEFAULT_WALKING,
  maxWalkMeters = 3000,
  max = 3,
  graceMs = 0,
  excludeTrips = null,
  missedMax = 0,
  pins = null,
}) {
  const stops = mergeStops(departures, arrivals);
  const legs = journey.legs.slice(startLeg);
  // Rides whose vehicle has already left (see vehicles.js departedTrips) are dropped.
  const optionsPerLeg = legs.map((leg) =>
    rideOptions(leg, departures, arrivals).filter((o) => !excludeTrips?.has(o.dep.tripId)),
  );

  const cancelled = [];
  const catchable = [];
  const missed = [];

  // Rides of leg i (i >= 1) you can still board after arriving with `prev`:
  // each with the transfer walk and the time to spare (negative = you would have to run).
  const transferChoices = (i, prev) => {
    const arrStop = stops.get(prev.arr.stopId);
    return optionsPerLeg[i]
      .filter((opt) => !opt.dep.canceled && opt.dep.time > prev.arr.time)
      .map((opt) => {
        const walk = transferMinutes(legs[i], arrStop, stops.get(opt.dep.stopId), walking);
        return { opt, walk, spareMs: opt.dep.time - (prev.arr.time + walk * MINUTE) };
      });
  };

  for (const first of optionsPerLeg[0] ?? []) {
    let walkMin = firstWalkMinutes;
    let walkMeters = null;
    const boardStop = stops.get(first.dep.stopId);
    if (position && boardStop?.lat != null) {
      walkMeters = distanceMeters(position, boardStop);
      walkMin = walkMeters > maxWalkMeters ? null : walkingMinutes(position, boardStop, walking);
    }
    const leaveAt = first.dep.time - (walkMin ?? 0) * MINUTE;
    const slackMs = leaveAt - now;
    const isMissed = slackMs < -graceMs;
    if (first.dep.canceled) {
      if (!isMissed) cancelled.push(first.dep);
      continue;
    }

    const steps = [{ type: "walk", minutes: walkMin, meters: walkMeters, to: boardStop ?? null }];
    steps.push({ type: "ride", legIndex: startLeg, ...first });
    let prev = first;
    let complete = true;
    // A pinned ride for a later leg applies only to the connection it was chosen in.
    const legPins = pins && pins.firstTrip === first.dep.tripId ? pins.legs : null;

    for (let i = 1; i < legs.length; i++) {
      const choices = transferChoices(i, prev);
      const pinned = legPins?.[startLeg + i];
      const chosen = (pinned && choices.find((c) => c.opt.dep.tripId === pinned)) || choices.find((c) => c.spareMs >= 0);
      if (!chosen) {
        steps.push({ type: "missing", leg: legs[i] });
        complete = false;
        break;
      }
      steps.push({
        type: "walk",
        minutes: chosen.walk,
        spareMs: chosen.spareMs,
        to: stops.get(chosen.opt.dep.stopId) ?? null,
      });
      // Alternatives around the chosen ride, for picking another one by hand.
      const at = choices.indexOf(chosen);
      const alternatives = choices.slice(Math.max(0, at - 2), at + 4);
      steps.push({ type: "ride", legIndex: startLeg + i, pinned: Boolean(pinned && chosen.opt.dep.tripId === pinned), alternatives, ...chosen.opt });
      prev = chosen.opt;
    }

    (isMissed ? missed : catchable).push({
      leaveAt,
      slackMs,
      walkMinutes: walkMin,
      steps,
      complete,
      missed: isMissed,
      arrivalAt: complete ? prev.arr.time : null,
    });
  }

  // Leaving earlier only to end up on the same final ride gains nothing: keep the
  // latest-leaving itinerary for each final ride, so the cards show real choices.
  // Rides chosen by hand (pinned) always stay.
  const lastRideTrip = (it) => it.steps.filter((s) => s.type === "ride").at(-1).dep.tripId;
  const isPinned = (it) => it.steps.some((s) => s.pinned);
  const latestFor = new Map();
  for (const it of catchable) {
    if (!it.complete) continue;
    const key = lastRideTrip(it);
    if (!latestFor.has(key) || it.leaveAt > latestFor.get(key).leaveAt) latestFor.set(key, it);
  }
  const useful = catchable.filter((it) => !it.complete || isPinned(it) || latestFor.get(lastRideTrip(it)) === it);

  // Connections you would normally miss, closest first in time order, for when the
  // vehicle is late: they come before the catchable ones.
  const earlier = missedMax > 0 ? missed.slice(-missedMax) : [];
  return { startLeg, itineraries: [...earlier, ...useful.slice(0, max)], cancelled, optionsPerLeg };
}

/** Stop names a journey needs on the departure board and the arrival board. */
export function boardNames(journey, startLeg = 0) {
  const from = new Set();
  const to = new Set();
  for (const leg of journey.legs.slice(startLeg)) {
    asList(leg.from).forEach((n) => from.add(nfc(n)));
    asList(leg.to).forEach((n) => to.add(nfc(n)));
  }
  return { from: [...from], to: [...to] };
}

/** Validate a journeys config; returns a list of human-readable problems. */
// English messages for validateJourneys when no translator is given (tests, tools).
const VALIDATION_EN = {
  "val.hours": "{where}: usual hours need two different times, e.g. 05:00 and 12:00.",
  "val.none": "Add at least one journey.",
  "val.journey": "Journey {n}",
  "val.leg": "{where}, leg {n}",
  "val.notObject": "{where}: not an object.",
  "val.noId": '{where}: missing "id".',
  "val.dupId": '{where}: duplicate id "{id}".',
  "val.noName": "{where}: missing name.",
  "val.noLegs": "{where}: needs at least one leg.",
  "val.noFrom": "{where}: missing the stop to get on.",
  "val.noTo": "{where}: missing the stop to get off.",
  "val.routes": '{where}: "routes" must be a list.',
  "val.transfer": '{where}: "transferMinutes" must be a number.',
};
const englishValidation = (key, params = {}) => VALIDATION_EN[key].replace(/\{(\w+)\}/g, (_, k) => params[k] ?? "");

/** Problems with a journey list, as messages; `tr(key, params)` translates them. */
export function validateJourneys(journeys, tr = englishValidation) {
  const problems = [];
  if (!Array.isArray(journeys) || journeys.length === 0) return [tr("val.none")];
  const ids = new Set();
  journeys.forEach((j, ji) => {
    const where = `${tr("val.journey", { n: ji + 1 })}${j?.name ? ` (${j.name})` : ""}`;
    if (!j || typeof j !== "object") return problems.push(tr("val.notObject", { where }));
    if (!j.id) problems.push(tr("val.noId", { where }));
    else if (ids.has(j.id)) problems.push(tr("val.dupId", { where, id: j.id }));
    ids.add(j.id);
    if (!j.name) problems.push(tr("val.noName", { where }));
    if (j.hours != null) {
      const [from, to] = [clockMinutes(j.hours.from), clockMinutes(j.hours.to)];
      if (from == null || to == null || from === to) problems.push(tr("val.hours", { where }));
    }
    if (!Array.isArray(j.legs) || j.legs.length === 0) return problems.push(tr("val.noLegs", { where }));
    j.legs.forEach((leg, li) => {
      const lw = tr("val.leg", { where, n: li + 1 });
      if (!leg?.from || asList(leg.from).some((n) => !nfc(n))) problems.push(tr("val.noFrom", { where: lw }));
      if (!leg?.to || asList(leg.to).some((n) => !nfc(n))) problems.push(tr("val.noTo", { where: lw }));
      if (leg?.routes != null && !Array.isArray(leg.routes)) problems.push(tr("val.routes", { where: lw }));
      if (leg?.transferMinutes != null && !Number.isFinite(leg.transferMinutes))
        problems.push(tr("val.transfer", { where: lw }));
    });
  });
  return problems;
}
