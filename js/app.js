// UI: wires location, data refresh and rendering together.

import { fetchBoards, fetchVehicles, ApiError } from "./api.js";
import { demoBoard, demoVehicles } from "./demo.js";
import { normalizeVehicles, boundingBox, tripsOfInterest, classifyVehicles } from "./vehicles.js";
import {
  normalizeBoard,
  mergeStops,
  planJourney,
  detectStartLeg,
  nearestStop,
  boardNames,
  validateJourneys,
} from "./planner.js";
import {
  loadJourneys,
  saveJourneys,
  loadSettings,
  saveSettings,
  loadLastJourney,
  saveLastJourney,
  DEFAULT_JOURNEYS,
} from "./config.js";
import { showMap, updateMap, updateVehicles } from "./map.js";

const $ = (id) => document.getElementById(id);

// Replace content only when it changed: rebuilding buttons every second would
// swallow taps on iPhone (the element is replaced between touchstart and click).
function setHtml(el, html) {
  if (el.dataset.html !== html) {
    el.innerHTML = html;
    el.dataset.html = html;
  }
}
const FORCE_DEMO = new URLSearchParams(location.search).has("demo");

// A start leg is picked automatically only if its stop is this close (metres).
const AUTO_LEG_MAX_M = 2500;
// Two journeys whose nearest stops are within this many metres of each other are a tie:
// keep the last one used (for example at Vršovice, where both journeys change).
const JOURNEY_TIE_M = 300;
// After this long in the background, the app re-picks journey and leg on return.
const NEW_SESSION_MS = 5 * 60_000;
const STALE_MS = 2 * 60_000;

const state = {
  journeys: loadJourneys(),
  settings: loadSettings(),
  journeyId: null,
  pinnedLeg: null,
  autoChosen: false,
  position: null,
  locationError: null,
  boards: null,
  error: null,
  loading: false,
  retryAt: 0,
  hiddenAt: null,
  mapOpen: false,
  vehicles: null,
};

state.journeyId = state.journeys.some((j) => j.id === loadLastJourney()) ? loadLastJourney() : state.journeys[0].id;

const isDemo = () => FORCE_DEMO || !state.settings.apiKey;
const journey = () => state.journeys.find((j) => j.id === state.journeyId) ?? state.journeys[0];
const stops = () => (state.boards ? mergeStops(state.boards.departures, state.boards.arrivals) : new Map());
const usablePosition = () =>
  state.settings.useLocation && state.position && (state.position.accuracy ?? 0) < 1000 ? state.position : null;

// ---------- formatting ----------

const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const clock = new Intl.DateTimeFormat("cs-CZ", { hour: "numeric", minute: "2-digit", timeZone: "Europe/Prague" });
const fmtTime = (ms) => clock.format(new Date(ms));

function fmtCountdown(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s >= 3600) return `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`;
  if (s >= 600) return `${Math.floor(s / 60)} min`;
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

function fmtDelay(entry) {
  if (entry.canceled) return `<span class="delay very-late">cancelled</span>`;
  if (entry.delaySec == null) return `<span class="delay unknown">sched.</span>`;
  const min = Math.round(entry.delaySec / 60);
  if (min <= 0 && entry.delaySec > -60) return `<span class="delay on-time">on time</span>`;
  if (min < 0) return `<span class="delay on-time">${min}</span>`;
  return `<span class="delay ${min >= 5 ? "very-late" : "late"}">+${min}</span>`;
}

const fmtMeters = (m) => (m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m / 10) * 10} m`);

function stopLabel(entryOrStop) {
  const name = entryOrStop.stopName ?? entryOrStop.name ?? "";
  const p = entryOrStop.platform;
  if (!p) return name;
  return entryOrStop.routeType === 2 ? `${name}, track ${p}` : `${name} ${p}`;
}

// ---------- data ----------

function allNames() {
  const from = new Set();
  const to = new Set();
  for (const j of state.journeys) {
    const n = boardNames(j);
    n.from.forEach((x) => from.add(x));
    n.to.forEach((x) => to.add(x));
  }
  return { from: [...from], to: [...to] };
}

let inflight = null;

async function refresh() {
  if (state.loading) return;
  state.loading = true;
  renderFooter();
  const { from, to } = allNames();
  const now = Date.now();
  try {
    let depRaw;
    let arrRaw;
    if (isDemo()) {
      depRaw = demoBoard(from, "departures", now);
      arrRaw = demoBoard(to, "arrivals", now);
    } else {
      inflight?.abort();
      inflight = new AbortController();
      const opts = { apiKey: state.settings.apiKey, signal: inflight.signal };
      [depRaw, arrRaw] = await Promise.all([
        fetchBoards(from, "departures", { ...opts, minutesAfter: 90 }),
        fetchBoards(to, "arrivals", { ...opts, minutesAfter: 150 }),
      ]);
    }
    const departures = normalizeBoard(depRaw, "departures");
    const arrivals = normalizeBoard(arrRaw, "arrivals");
    const known = new Set([...mergeStops(departures, arrivals).values()].map((s) => s.name));
    const seen = new Set();
    const infotexts = [...(depRaw.infotexts ?? []), ...(arrRaw.infotexts ?? [])]
      .map((t) => t.text_en || t.text)
      .filter((t) => t && !seen.has(t) && seen.add(t));
    state.boards = {
      departures,
      arrivals,
      infotexts,
      fetchedAt: now,
      demo: isDemo(),
      unknownNames: [...from, ...to].filter((n) => !known.has(n)),
      truncated: [...new Set([...(depRaw.truncated ?? []), ...(arrRaw.truncated ?? [])])],
      counts: { departures: depRaw.counts, arrivals: arrRaw.counts },
    };
    state.error = null;
    state.retryAt = 0;
    autoSelectJourney();
  } catch (e) {
    if (e.name === "AbortError") return;
    state.error = e instanceof ApiError ? e.message : `Unexpected error: ${e.message}`;
    // Back off on errors; longer when rate-limited or the key is wrong.
    const wait = e.status === 429 ? 120 : e.status === 401 || e.status === 403 ? 600 : 30;
    state.retryAt = Date.now() + wait * 1000;
  } finally {
    state.loading = false;
    render();
  }
  if (state.boards && !state.error) refreshVehicles();
}

// Vehicles of the lines on the cards, in an area around all journey stops.
// Positions come from the same refresh cycle; a failure here never blocks departures.
async function refreshVehicles() {
  const routes = [
    ...new Set((lastPlan?.itineraries ?? []).flatMap((it) => it.steps.filter((s) => s.type === "ride").map((s) => s.dep.route))),
  ];
  if (!routes.length) {
    state.vehicles = null;
    return;
  }
  try {
    let geo;
    if (isDemo()) geo = demoVehicles(Date.now());
    else {
      const points = [...stops().values(), usablePosition()].filter(Boolean);
      geo = await fetchVehicles(routes, boundingBox(points, 6000), { apiKey: state.settings.apiKey });
    }
    state.vehicles = { list: normalizeVehicles(geo).filter((v) => routes.includes(v.route)), fetchedAt: Date.now(), error: null };
  } catch (e) {
    if (e.name === "AbortError") return;
    state.vehicles = { list: [], fetchedAt: Date.now(), error: e.message };
  }
  render();
}

function dueForRefresh() {
  if (document.hidden || state.loading) return false;
  const now = Date.now();
  if (state.retryAt) return now >= state.retryAt;
  return !state.boards || now - state.boards.fetchedAt >= state.settings.refreshSeconds * 1000;
}

// ---------- journey and leg selection ----------

function autoSelectJourney() {
  if (state.autoChosen || !state.boards) return;
  const pos = usablePosition();
  if (!pos) return;
  const all = stops();
  const ranked = state.journeys
    .map((j) => ({ j, near: detectStartLeg(j, pos, all) }))
    .filter((r) => r.near)
    .sort((a, b) => a.near.meters - b.near.meters);
  if (!ranked.length) return;
  state.autoChosen = true;
  const [best, second] = ranked;
  if (second && second.near.meters - best.near.meters < JOURNEY_TIE_M) return; // tie: keep the current one
  if (best.j.id !== state.journeyId) {
    state.journeyId = best.j.id;
    state.pinnedLeg = null;
  }
}

function startLeg() {
  const j = journey();
  if (state.pinnedLeg != null && state.pinnedLeg < j.legs.length) return { index: state.pinnedLeg, auto: false };
  const near = detectStartLeg(j, usablePosition(), stops());
  if (near && near.meters <= AUTO_LEG_MAX_M) return { index: near.index, auto: true };
  return { index: 0, auto: false };
}

// ---------- location ----------

let watchId = null;

function startLocation() {
  if (!state.settings.useLocation || watchId != null) return;
  if (!("geolocation" in navigator)) {
    state.locationError = "This browser has no location service.";
    return;
  }
  watchId = navigator.geolocation.watchPosition(
    (p) => {
      state.position = { lat: p.coords.latitude, lon: p.coords.longitude, accuracy: p.coords.accuracy, at: p.timestamp };
      state.locationError = null;
      autoSelectJourney();
      render();
    },
    (err) => {
      state.locationError =
        err.code === err.PERMISSION_DENIED
          ? "Location is not allowed. On iPhone: Settings → Privacy → Location Services → Safari Websites."
          : "Location unavailable right now.";
      render();
    },
    { enableHighAccuracy: true, maximumAge: 10_000, timeout: 20_000 },
  );
}

function stopLocation() {
  if (watchId != null) navigator.geolocation.clearWatch(watchId);
  watchId = null;
}

// ---------- rendering ----------

function renderTabs() {
  setHtml($("journeys"), state.journeys
    .map(
      (j) =>
        `<button class="tab" role="tab" data-id="${esc(j.id)}" aria-selected="${j.id === state.journeyId}">${esc(j.name)}</button>`,
    )
    .join(""));
}

function renderBanner() {
  const parts = [];
  let cls = "";
  if (state.error) {
    parts.push(esc(state.error));
    cls = "error";
  }
  if (state.boards?.unknownNames?.length) {
    parts.push(`Unknown stop names: ${state.boards.unknownNames.map(esc).join(", ")}. Check them in Settings.`);
    cls ||= "error";
  }
  if (state.boards?.truncated?.length) {
    parts.push(`Some later departures may be missing (too many at ${state.boards.truncated.map(esc).join(", ")}).`);
    cls ||= "error";
  }
  if (state.boards && !state.boards.demo && Date.now() - state.boards.fetchedAt > STALE_MS) {
    parts.push(`Showing data from ${fmtTime(state.boards.fetchedAt)}: no fresh data since then.`);
    cls ||= "error";
  }
  if (FORCE_DEMO) {
    parts.push('Demo data (made up), because the address ends with <b>?demo</b>. <a href="./">Open without it</a> for live departures.');
    cls ||= "demo";
  } else if (isDemo()) {
    parts.push("Demo data (made up). Add your Golemio API key in Settings to see live departures.");
    cls ||= "demo";
  }
  for (const t of state.boards?.infotexts ?? []) parts.push(`ⓘ ${esc(t)}`);
  const el = $("banner");
  el.hidden = parts.length === 0;
  el.className = `banner ${cls}`;
  setHtml(el, parts.map((p) => `<p>${p}</p>`).join(""));
}

function renderContext(start) {
  const j = journey();
  setHtml(
    $("legs"),
    `<span class="label">Start at</span>` +
    j.legs
      .map((leg, i) => {
        const pressed = i === start.index;
        const name = Array.isArray(leg.from) ? leg.from[0] : leg.from;
        return `<button class="chip" data-leg="${i}" aria-pressed="${pressed}">${esc(name)}${
          pressed && start.auto ? ' <span class="auto">· auto</span>' : ""
        }</button>`;
      })
      .join(""),
  );

  let loc;
  if (!state.settings.useLocation) loc = "Location is off: times show when each ride departs.";
  else if (state.locationError) loc = esc(state.locationError);
  else if (!state.position) loc = "Finding your location…";
  else {
    const pos = state.position;
    const near = nearestStop(pos, j.legs[start.index].from, stops());
    loc = `📍 ±${Math.round(pos.accuracy)} m`;
    if (near) loc += ` · ${fmtMeters(near.meters)} to ${esc(near.stop.name)}`;
    if (pos.accuracy >= 1000) loc += " (too inaccurate to use)";
  }
  setHtml($("location"), loc);
}

function liveHtml(v) {
  if (!v) return "";
  const stop = v.trip.boardStop;
  if (v.metersToStop == null || !stop) return `<div class="live">📡 <b>live</b> on the map</div>`;
  const where = v.metersToStop < 80 ? "at the stop" : `${fmtMeters(v.metersToStop)} from ${esc(stopLabel(stop))}`;
  return `<div class="live">📡 <b>live</b> ${where}</div>`;
}

function rideHtml(step, vehicle) {
  const { dep, arr } = step;
  return `<li class="step">
    <span class="badge t${dep.routeType ?? 3}">${esc(dep.route)}</span>
    <div class="ride">
      <div class="line1"><span class="time">${fmtTime(dep.scheduled)}</span> ${fmtDelay(dep)} → ${esc(dep.headsign)}</div>
      <div class="line2">${esc(stopLabel(dep))} → ${esc(arr.stopName)} <span class="time">${fmtTime(arr.time)}</span></div>
      ${liveHtml(vehicle)}
    </div>
  </li>`;
}

function walkHtml(step, isFirst) {
  if (isFirst) {
    if (step.minutes == null) {
      if (step.meters != null) return `<li class="step walk">🚶 ${fmtMeters(step.meters)} away: too far to estimate the walk</li>`;
      return "";
    }
    const dist = step.meters != null ? ` (${fmtMeters(step.meters)})` : "";
    return `<li class="step walk">🚶 ${step.minutes} min to ${esc(stopLabel(step.to ?? {}))}${dist}</li>`;
  }
  const spare = Math.floor((step.spareMs ?? 0) / 60_000);
  const what = step.minutes === 0 ? "Change on the same platform" : `🚶 ${step.minutes} min to ${esc(stopLabel(step.to ?? {}))}`;
  return `<li class="step walk">${what} · ${spare} min to spare</li>`;
}

function cardHtml(it, index, now, vehicleByTrip) {
  const walkKnown = it.walkMinutes != null;
  const firstRide = it.steps.find((s) => s.type === "ride");
  const slack = walkKnown ? it.leaveAt - now : firstRide.dep.time - now;
  const cls = slack < 0 ? "late" : slack < 2 * 60_000 ? "soon" : "";
  let head;
  if (walkKnown) {
    head = slack < 0 ? `Hurry<strong>−${fmtCountdown(-slack)}</strong>` : slack < 30_000 ? `Leave<strong>now</strong>` : `Leave in<strong>${fmtCountdown(slack)}</strong>`;
  } else {
    head = slack < 30_000 ? `Departs<strong>now</strong>` : `Departs in<strong>${fmtCountdown(slack)}</strong>`;
  }
  const steps = it.steps
    .map((s, i) => {
      if (s.type === "walk") return walkHtml(s, i === 0);
      if (s.type === "ride") return rideHtml(s, vehicleByTrip.get(s.dep.tripId));
      return `<li class="step missing">No connection yet for ${esc(s.leg.from)} → ${esc(s.leg.to)} in the loaded data.</li>`;
    })
    .join("");
  const arrive = it.arrivalAt ? `<div class="arrive">arrive<b>${fmtTime(it.arrivalAt)}</b></div>` : "";
  return `<article class="card ${cls} ${index === 0 ? "first" : ""}">
    <div class="head"><div class="leave">${head}</div>${arrive}</div>
    <ol class="steps">${steps}</ol>
  </article>`;
}

let lastPlan = null;
let lastVehicles = { mine: [], others: [] };

function renderCards(start) {
  const now = Date.now();
  const el = $("cards");
  if (!state.boards) {
    setHtml(el, `<div class="empty">${state.error ? "No data." : "Loading departures…"}</div>`);
    lastPlan = null;
    return;
  }
  const j = journey();
  const leg = j.legs[start.index];
  const plan = planJourney({
    journey: j,
    startLeg: start.index,
    now,
    position: usablePosition(),
    firstWalkMinutes: Number.isFinite(leg.walkMinutes) ? leg.walkMinutes : null,
    departures: state.boards.departures,
    arrivals: state.boards.arrivals,
    walking: state.settings.walking,
    max: 3,
    graceMs: 60_000,
  });
  lastPlan = plan;
  lastVehicles = classifyVehicles(state.vehicles?.list ?? [], tripsOfInterest(plan.itineraries, stops()));
  const vehicleByTrip = new Map(lastVehicles.mine.map((v) => [v.tripId, v]));
  let html = plan.itineraries.map((it, i) => cardHtml(it, i, now, vehicleByTrip)).join("");
  if (!plan.itineraries.length) html = `<div class="empty">No departures found in the next 90 minutes.</div>`;
  if (plan.cancelled.length) {
    html += `<div class="empty small">Cancelled: ${plan.cancelled
      .map((d) => `${esc(d.route)} ${fmtTime(d.scheduled)} → ${esc(d.headsign)}`)
      .join(", ")}</div>`;
  }
  setHtml(el, html);
}

let lastMapKey = "";

function renderMap(start) {
  if (!state.mapOpen) return;
  const j = journey();
  const all = stops();
  const names = new Set(j.legs.flatMap((l) => [l.from, l.to]).flat().map((n) => n.normalize("NFC")));
  const journeyStops = [...all.values()].filter((s) => names.has(s.name));
  const firstRide = lastPlan?.itineraries[0]?.steps.find((s) => s.type === "ride");
  const target =
    (firstRide && all.get(firstRide.dep.stopId)) ||
    (usablePosition() && nearestStop(usablePosition(), j.legs[start.index].from, all)?.stop) ||
    null;
  const pos = usablePosition();
  // Include your first ride's vehicle in the initial view if it is reasonably close.
  const mine0 = lastVehicles.mine.find((v) => v.trip.rank === 0 && (v.metersToStop ?? Infinity) < 4000) ?? null;
  const key = `${j.id}|${target?.id}|${pos?.lat}|${pos?.lon}|${pos?.accuracy}|${journeyStops.length}|${mine0 ? "f" : ""}`;
  if (key !== lastMapKey) {
    lastMapKey = key;
    updateMap({ position: pos, stops: journeyStops, target, focus: mine0 });
  }
  const vKey = `${state.vehicles?.fetchedAt}|${lastVehicles.mine.map((v) => v.tripId).join(",")}`;
  if (vKey !== lastVehiclesKey) {
    lastVehiclesKey = vKey;
    updateVehicles(lastVehicles);
  }
}

let lastVehiclesKey = "";

function renderFooter() {
  const b = state.boards;
  let text = "";
  if (state.loading) text = "Updating…";
  else if (b) {
    const ago = Math.round((Date.now() - b.fetchedAt) / 1000);
    text = `${b.demo ? "Demo data" : "Live data"} · updated ${ago < 60 ? `${ago} s` : `${Math.round(ago / 60)} min`} ago`;
  }
  $("updated").textContent = text;
}

function render() {
  const start = startLeg();
  renderTabs();
  renderBanner();
  renderContext(start);
  renderCards(start);
  renderMap(start);
  renderFooter();
}

// ---------- settings ----------

function openSettings() {
  const s = state.settings;
  $("api-key").value = s.apiKey;
  $("use-location").checked = s.useLocation;
  $("walk-speed").value = ((s.walking.metersPerMinute * 60) / 1000).toFixed(1);
  $("walk-detour").value = s.walking.detourFactor;
  $("journeys-json").value = JSON.stringify(state.journeys, null, 2);
  $("settings-errors").hidden = true;
  $("settings").showModal();
}

function saveSettingsFromForm() {
  const errors = [];
  let journeys;
  try {
    journeys = JSON.parse($("journeys-json").value);
    errors.push(...validateJourneys(journeys));
  } catch (e) {
    errors.push(`Journeys are not valid JSON: ${e.message}`);
  }
  const kmh = Number($("walk-speed").value);
  const detour = Number($("walk-detour").value);
  if (!(kmh >= 2 && kmh <= 8)) errors.push("Walking speed must be between 2 and 8 km/h.");
  if (!(detour >= 1 && detour <= 2)) errors.push("Detour factor must be between 1 and 2.");
  if (errors.length) {
    $("settings-errors").innerHTML = errors.map(esc).join("<br>");
    $("settings-errors").hidden = false;
    return;
  }

  const prevKey = state.settings.apiKey;
  const prevJourneys = JSON.stringify(state.journeys);
  state.settings = {
    ...state.settings,
    apiKey: $("api-key").value.trim(),
    useLocation: $("use-location").checked,
    walking: { metersPerMinute: (kmh * 1000) / 60, detourFactor: detour },
  };
  saveSettings(state.settings);
  saveJourneys(journeys);
  state.journeys = journeys;
  if (!journeys.some((j) => j.id === state.journeyId)) state.journeyId = journeys[0].id;

  if (state.settings.useLocation) startLocation();
  else {
    stopLocation();
    state.position = null;
  }
  $("settings").close();
  if (prevKey !== state.settings.apiKey || prevJourneys !== JSON.stringify(journeys)) {
    state.boards = null;
    state.retryAt = 0;
    refresh();
  }
  render();
}

// ---------- events ----------

$("journeys").addEventListener("click", (e) => {
  const id = e.target.closest("[data-id]")?.dataset.id;
  if (!id) return;
  state.journeyId = id;
  state.pinnedLeg = null;
  saveLastJourney(id);
  render();
});

$("legs").addEventListener("click", (e) => {
  const btn = e.target.closest("[data-leg]");
  if (!btn) return;
  const i = Number(btn.dataset.leg);
  // Tapping the pinned leg again goes back to automatic.
  state.pinnedLeg = state.pinnedLeg === i ? null : i;
  render();
});

$("toggle-map").addEventListener("click", () => {
  state.mapOpen = !state.mapOpen;
  $("map").hidden = !state.mapOpen;
  $("toggle-map").textContent = state.mapOpen ? "Hide map" : "Show map";
  if (state.mapOpen) showMap($("map"));
  lastMapKey = "";
  lastVehiclesKey = "";
  render();
});

$("refresh").addEventListener("click", () => {
  state.retryAt = 0;
  refresh();
});
$("open-settings").addEventListener("click", openSettings);
$("save-settings").addEventListener("click", saveSettingsFromForm);
$("reset-journeys").addEventListener("click", () => {
  $("journeys-json").value = JSON.stringify(DEFAULT_JOURNEYS, null, 2);
});

document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    state.hiddenAt = Date.now();
    stopLocation();
    return;
  }
  if (state.hiddenAt && Date.now() - state.hiddenAt > NEW_SESSION_MS) {
    state.autoChosen = false;
    state.pinnedLeg = null;
  }
  state.hiddenAt = null;
  startLocation();
  state.retryAt = 0;
  refresh();
});

// One timer: per-second countdown, and refresh when due.
setInterval(() => {
  if (document.hidden) return;
  if (dueForRefresh()) refresh();
  else render();
}, 1000);

if ("serviceWorker" in navigator && !location.hostname.match(/^(localhost|127\.0\.0\.1)$/)) {
  navigator.serviceWorker.register("sw.js").catch(() => {});
}

startLocation();
render();
refresh();
