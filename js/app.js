// UI: wires location, data refresh and rendering together.

import { fetchBoards, fetchVehicles, fetchVehicleDetail, ApiError, rateLimitedUntil } from "./api.js";
import { demoBoard, demoVehicles, demoVehicleDetail } from "./demo.js";
import {
  normalizeBoard,
  mergeStops,
  planJourney,
  detectStartLeg,
  pickJourney,
  hasArrived,
  nearestStop,
  boardNames,
  validateJourneys,
} from "./planner.js";
import {
  normalizeVehicles,
  normalizeVehicleDetail,
  boundingBox,
  tripsOfInterest,
  classifyVehicles,
  departedTrips,
} from "./vehicles.js";
import {
  loadJourneys,
  saveJourneys,
  loadSettings,
  saveSettings,
  loadLastJourney,
  saveLastJourney,
  loadTrip,
  saveTrip,
  DEFAULT_JOURNEYS,
  loadStopCoords,
  saveStopCoords,
} from "./config.js";
import { showMap, mapReady, updateMap, updateVehicles, showVehicleRoute, clearVehicleRoute, panTo } from "./map.js";
import { icon } from "./icons.js";
import { distanceMeters } from "./geo.js";
import { createEditor } from "./editor.js";
import { unknownStops } from "./stops.js";
import { lineColor, typeLabel, typeObject } from "./lines.js";
import { t, setLanguage, applyStatic, lang, dictionaries } from "./i18n.js";

const $ = (id) => document.getElementById(id);
const FORCE_DEMO = new URLSearchParams(location.search).has("demo");

// A start leg is picked automatically only if its stop is this close (metres).
const AUTO_LEG_MAX_M = 2500;
// After this long in the background, the app re-picks journey and leg on return.
const NEW_SESSION_MS = 5 * 60_000;
const STALE_MS = 2 * 60_000;
const MAX_CONNECTIONS = 6;
// Trains start their run far out (often 30+ km away), so look wide for vehicles.
const VEHICLE_SEARCH_METERS = 45_000;
const VEHICLE_NEARBY_METERS = 6_000;
// Connections you would normally just miss, offered under "Earlier" in case they run late.
const MISSED_CONNECTIONS = 2;
// Departure predictions change about every 30 s; refreshing more often only costs requests.
const REFRESH_MS = 30_000;
// The refresh button does nothing if data is younger than this.
const MANUAL_MIN_MS = 10_000;
// Rough average speeds (m/min) to spot a vehicle that cannot make its departure time.
const SPEED_M_PER_MIN = { 0: 300, 1: 600, 2: 1000, 3: 350 };

setLanguage(loadSettings().language);

// The default journeys keep default names in the current language: a journey whose
// name is still "To work" / "Do práce" (or "Home" / "Domů") is shown translated.
const NAME_KEYS = { "to-work": "journey.toWork", home: "journey.home" };
const defaultNames = (key) => Object.values(dictionaries).map((d) => d[key]);
const localizeNames = (journeys) =>
  journeys.map((j) => (NAME_KEYS[j.id] && defaultNames(NAME_KEYS[j.id]).includes(j.name) ? { ...j, name: t(NAME_KEYS[j.id]) } : j));
const localizedDefaults = () => localizeNames(structuredClone(DEFAULT_JOURNEYS));

const state = {
  journeys: localizeNames(loadJourneys()),
  settings: loadSettings(),
  journeyId: null,
  pinnedLeg: null,
  autoChosen: false,
  position: null,
  locationError: null,
  boards: null, // boards of the journey on screen
  boardCache: new Map(), // journey id -> boards, so switching tabs needn't refetch
  stopCoords: loadStopCoords(),
  error: null,
  loading: false,
  retryAt: 0,
  hiddenAt: null,
  mapOpen: localStorage.getItem("pt.mapOpen") === "1",
  vehicles: null,
  selectedTrip: null, // first ride's trip id of the connection being shown
  sheet: null, // { vehicleId, loading, detail, error }
  pins: null, // rides chosen by hand after a transfer: { firstTrip, legs: { [legIndex]: tripId } }
  altOpen: null, // leg index whose "Change" list is open
};

state.journeyId = state.journeys.some((j) => j.id === loadLastJourney()) ? loadLastJourney() : state.journeys[0].id;

const isDemo = () => FORCE_DEMO || !state.settings.apiKey;
const journey = () => state.journeys.find((j) => j.id === state.journeyId) ?? state.journeys[0];
const stops = () => (state.boards ? mergeStops(state.boards.departures, state.boards.arrivals) : new Map());
const usablePosition = () =>
  state.settings.useLocation && state.position && (state.position.accuracy ?? 0) < 1000 ? state.position : null;

// Replace content only when it changed: rebuilding buttons every second would
// swallow taps on iPhone (the element is replaced between touchstart and click).
function setHtml(el, html) {
  if (el.dataset.html !== html) {
    el.innerHTML = html;
    el.dataset.html = html;
  }
}

// ---------- formatting ----------

const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const clock = new Intl.DateTimeFormat("cs-CZ", { hour: "numeric", minute: "2-digit", timeZone: "Europe/Prague" });
const fmtTime = (ms) => clock.format(new Date(ms));
/** Minutes after midnight in Prague. */
const clockMinutes = (ms) => {
  const part = Object.fromEntries(clock.formatToParts(new Date(ms)).map((p) => [p.type, Number(p.value)]));
  return part.hour * 60 + part.minute;
};

function fmtCountdown(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s >= 3600) return `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`;
  if (s >= 600) return `${Math.floor(s / 60)} min`;
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

const fmtMeters = (m) => (m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m / 10) * 10} m`);
const fmtAgo = (ms) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? t("ago.s", { n: s }) : t("ago.min", { n: Math.round(s / 60) });
};

function fmtDelay(entry) {
  if (entry.canceled) return `<span class="delay very-late">${t("delay.cancelled")}</span>`;
  if (entry.delaySec == null) return `<span class="delay unknown">${t("delay.sched")}</span>`;
  const min = Math.round(entry.delaySec / 60);
  if (min <= 0) return `<span class="delay on-time">${min < 0 ? `${min}` : t("delay.onTime")}</span>`;
  return `<span class="delay ${min >= 5 ? "very-late" : "late"}">+${min}</span>`;
}

const platformText = (platform, routeType) => (!platform ? "" : t(routeType === 2 ? "track" : "platform", { p: platform }));
/** Text for an error: API errors carry a message code (see i18n.js). */
const errorText = (e) => (e instanceof ApiError ? t(`err.${e.code}`, e.params) : t("err.unexpected", { msg: e.message }));

const lineStyle = (type, route) => {
  const { bg, fg } = lineColor(type, route);
  return `--line:${bg};--line-fg:${fg}`;
};

// ---------- data ----------

let inflight = null;

// Stops of all journeys by name, from the remembered positions and the boards on
// screen: enough to tell which journey you are nearest to without loading them all.
function knownStops() {
  const all = new Map(Object.entries(state.stopCoords).map(([name, [lat, lon]]) => [`name:${name}`, { id: `name:${name}`, name, lat, lon }]));
  for (const [id, s] of stops()) all.set(id, s);
  return all;
}

function rememberStops(boardStops) {
  const sums = new Map();
  for (const s of boardStops.values()) {
    if (s.lat == null) continue;
    const t = sums.get(s.name) ?? [0, 0, 0];
    sums.set(s.name, [t[0] + s.lat, t[1] + s.lon, t[2] + 1]);
  }
  let changed = false;
  for (const [name, [lat, lon, n]] of sums) {
    const value = [Math.round((lat / n) * 1e5) / 1e5, Math.round((lon / n) * 1e5) / 1e5];
    if (String(state.stopCoords[name]) !== String(value)) {
      state.stopCoords[name] = value;
      changed = true;
    }
  }
  if (changed) saveStopCoords(state.stopCoords);
}

/** Show a journey: its cached boards at once, fresh ones if those are old. */
function showJourney(id) {
  state.journeyId = id;
  state.pinnedLeg = null;
  state.selectedTrip = null;
  state.pins = null;
  state.altOpen = null;
  state.boards = state.boardCache.get(id) ?? null;
  state.vehicles = null;
  saveLastJourney(id);
  // A journey you choose is the trip in progress, unless you are already at its end
  // (then you are only looking at it).
  const pos = usablePosition();
  if (!pos || !hasArrived(journey(), pos, knownStops())) saveTrip({ id, at: Date.now() });
  render();
  requestRefresh();
}

/**
 * Refresh unless that would be wasteful or unwelcome: never while the API asked us
 * to wait, not when the data is fresh, and a manual refresh at most every 10 s.
 */
function requestRefresh({ manual = false } = {}) {
  if (state.loading || rateLimitedUntil()) return false;
  const age = state.boards ? Date.now() - state.boards.fetchedAt : Infinity;
  if (manual ? age < MANUAL_MIN_MS : age < REFRESH_MS && !state.retryAt) return false;
  if (!manual && state.retryAt && Date.now() < state.retryAt) return false;
  refresh();
  return true;
}

async function refresh() {
  if (state.loading) return;
  autoSelectJourney();
  state.loading = true;
  render();
  const id = state.journeyId;
  const { from, to } = boardNames(journey());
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
        fetchBoards(to, "arrivals", { ...opts, minutesAfter: 120 }),
      ]);
    }
    const departures = normalizeBoard(depRaw, "departures");
    const arrivals = normalizeBoard(arrRaw, "arrivals");
    const known = new Set([...mergeStops(departures, arrivals).values()].map((s) => s.name));
    const seen = new Set();
    const infotexts = [...(depRaw.infotexts ?? []), ...(arrRaw.infotexts ?? [])]
      .map((x) => ({ cs: x.text, en: x.text_en }))
      .filter((x) => x.cs && !seen.has(x.cs) && seen.add(x.cs));
    const boards = {
      departures,
      arrivals,
      infotexts,
      fetchedAt: now,
      demo: isDemo(),
      unknownNames: [...from, ...to].filter((n) => !known.has(n)),
      truncated: [...new Set([...(depRaw.truncated ?? []), ...(arrRaw.truncated ?? [])])],
    };
    state.boardCache.set(id, boards);
    if (!boards.demo) rememberStops(mergeStops(departures, arrivals));
    if (state.journeyId === id) state.boards = boards;
    state.error = null;
    state.retryAt = 0;
    // On first use, positions of other journeys' stops may only be known now.
    const before = state.journeyId;
    autoSelectJourney();
    if (state.journeyId !== before) setTimeout(() => requestRefresh(), 0);
  } catch (e) {
    if (e.name === "AbortError") return;
    if (e.status === 429) {
      // The API asked us to slow down: api.js holds every request until then.
      state.error = null;
      state.retryAt = rateLimitedUntil();
    } else {
      state.error = errorText(e);
      // Back off on errors; longer when the key is wrong.
      const wait = e.status === 401 || e.status === 403 ? 600 : 30;
      state.retryAt = Date.now() + wait * 1000;
    }
  } finally {
    state.loading = false;
    render();
  }
  if (state.boards && !state.error) {
    await refreshVehicles();
    if (state.sheet) loadSheet(state.sheet.vehicleId, { quiet: true });
  }
}

// Vehicles of the lines in the plan, in an area around all journey stops.
// A failure here never blocks departures.
async function refreshVehicles() {
  if (!state.boards) return;
  const plan = computePlan();
  const routes = [...new Set(plan.optionsPerLeg.flat().map((o) => o.dep.route))];
  if (!routes.length) {
    state.vehicles = null;
    return;
  }
  const points = [...stops().values(), usablePosition()].filter(Boolean);
  try {
    let geo;
    if (isDemo()) geo = demoVehicles(Date.now());
    else {
      geo = await fetchVehicles(routes, boundingBox(points, VEHICLE_SEARCH_METERS), { apiKey: state.settings.apiKey });
    }
    // Your own rides are kept wherever they are (a train can be 30 km out when it
    // matters); other vehicles only near the stops, so the map stays readable.
    const yours = new Set(plan.optionsPerLeg.flat().map((o) => o.dep.tripId));
    const near = (v) => points.some((p) => distanceMeters(v, p) <= VEHICLE_NEARBY_METERS);
    const list = normalizeVehicles(geo).filter((v) => routes.includes(v.route) && (yours.has(v.tripId) || near(v)));
    state.vehicles = { list, fetchedAt: Date.now() };
  } catch (e) {
    if (e.name === "AbortError") return;
    // Rate-limited: keep showing the last positions.
    if (e.status === 429 && state.vehicles) return;
    state.vehicles = { list: [], fetchedAt: Date.now(), error: errorText(e) };
  }
  render();
}

function dueForRefresh() {
  if (document.hidden || state.loading || rateLimitedUntil()) return false;
  const now = Date.now();
  if (state.retryAt) return now >= state.retryAt;
  return !state.boards || now - state.boards.fetchedAt >= REFRESH_MS;
}

// ---------- journey, leg and plan ----------

function autoSelectJourney() {
  if (state.autoChosen) return;
  const pos = usablePosition();
  if (!pos) return;
  const now = Date.now();
  const pick = pickJourney({
    journeys: state.journeys,
    position: pos,
    stops: knownStops(),
    now,
    minutes: clockMinutes(now),
    currentId: state.journeyId,
    trip: loadTrip(),
  });
  if (!pick) return;
  state.autoChosen = true;
  if (pick.remember) saveTrip({ id: pick.id, at: now });
  saveLastJourney(pick.id);
  if (pick.id !== state.journeyId) {
    state.journeyId = pick.id;
    state.pinnedLeg = null;
    state.selectedTrip = null;
    state.boards = state.boardCache.get(pick.id) ?? null;
    state.vehicles = null;
  }
}

function startLeg() {
  const j = journey();
  if (state.pinnedLeg != null && state.pinnedLeg < j.legs.length) return { index: state.pinnedLeg, auto: false };
  const near = detectStartLeg(j, usablePosition(), stops());
  if (near && near.meters <= AUTO_LEG_MAX_M) return { index: near.index, auto: true };
  return { index: 0, auto: false };
}

function computePlan(start = startLeg()) {
  const j = journey();
  const leg = j.legs[start.index];
  const gone = state.vehicles ? departedTrips(state.vehicles.list, state.boards.departures, stops(), Date.now()) : null;
  return planJourney({
    journey: j,
    startLeg: start.index,
    now: Date.now(),
    position: usablePosition(),
    firstWalkMinutes: Number.isFinite(leg.walkMinutes) ? leg.walkMinutes : null,
    departures: state.boards.departures,
    arrivals: state.boards.arrivals,
    walking: state.settings.walking,
    max: MAX_CONNECTIONS,
    graceMs: 60_000,
    excludeTrips: gone,
    missedMax: MISSED_CONNECTIONS,
    pins: state.pins,
  });
}

const firstRide = (it) => it.steps.find((s) => s.type === "ride");

// ---------- location ----------

let watchId = null;

function startLocation() {
  if (!state.settings.useLocation || watchId != null) return;
  if (!("geolocation" in navigator)) {
    state.locationError = "loc.noService";
    return;
  }
  watchId = navigator.geolocation.watchPosition(
    (p) => {
      state.position = { lat: p.coords.latitude, lon: p.coords.longitude, accuracy: p.coords.accuracy, at: p.timestamp };
      state.locationError = null;
      const before = state.journeyId;
      autoSelectJourney();
      render();
      if (state.journeyId !== before) requestRefresh();
    },
    (err) => {
      state.locationError = err.code === err.PERMISSION_DENIED ? "loc.denied" : "loc.unavailable";
      render();
    },
    { enableHighAccuracy: true, maximumAge: 10_000, timeout: 20_000 },
  );
}

function stopLocation() {
  if (watchId != null) navigator.geolocation.clearWatch(watchId);
  watchId = null;
}

// ---------- rendering: header, status, notices ----------

function renderTabs() {
  setHtml(
    $("journeys"),
    state.journeys
      .map((j) => `<button role="tab" data-id="${esc(j.id)}" aria-selected="${j.id === state.journeyId}">${esc(j.name)}</button>`)
      .join(""),
  );
  const tabs = $("journeys");
  tabs.classList.toggle("scrolls", tabs.scrollWidth > tabs.clientWidth + 1);
  if (tabs.dataset.shown !== state.journeyId) {
    tabs.dataset.shown = state.journeyId;
    tabs.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
}

function renderStatus(start) {
  const j = journey();
  let loc;
  if (!state.settings.useLocation) loc = `<span class="pill grow">${icon("map-pin")}<span>${t("loc.off")}</span></span>`;
  else if (state.locationError)
    loc = `<span class="pill grow warn" title="${esc(t("loc.help"))}">${icon("circle-alert")}<span>${esc(t(state.locationError))}</span></span>`;
  else if (!state.position) loc = `<span class="pill grow">${icon("locate-fixed")}<span>${t("loc.locating")}</span></span>`;
  else {
    const near = nearestStop(state.position, j.legs[start.index].from, stops());
    const text = near ? t("loc.toStop", { dist: fmtMeters(near.meters), stop: esc(near.stop.name) }) : `±${Math.round(state.position.accuracy)} m`;
    loc = `<span class="pill grow">${icon("map-pin")}<span>${text}</span></span>`;
  }

  let live;
  if (state.loading && !state.boards) live = `<span class="dot"></span><span>${t("live.loading")}</span>`;
  else if (rateLimitedUntil()) live = `<span class="dot off"></span><span>${t("live.paused")}</span>`;
  else if (state.error) live = `<span class="dot off"></span><span>${t("live.offline")}</span>`;
  else if (state.boards?.demo) live = `<span class="dot demo"></span><span>${t("live.demo")}</span>`;
  else if (state.boards) live = `<span class="dot live"></span><span>${t("live.live")} · <span data-age></span></span>`;
  else live = `<span class="dot"></span><span>…</span>`;
  setHtml($("status"), `${loc}<button class="pill" id="refresh" title="${esc(t("live.refresh"))}">${live}</button>`);
}

function renderNotices() {
  const items = [];
  if (state.error) items.push(["error", "circle-alert", esc(state.error)]);
  const waitUntil = rateLimitedUntil();
  if (waitUntil)
    items.push([
      "error",
      "clock",
      t("n.rateLimited", { time: `<b data-retry>${fmtCountdown(waitUntil - Date.now())}</b>` }),
    ]);
  const unknown = [...new Set(state.boards?.unknownNames ?? [])];
  if (unknown.length && state.boards.demo)
    items.push(["info", "info", t("n.demoOnly", { names: unknown.map(esc).join(", ") })]);
  else if (unknown.length)
    items.push(["error", "circle-alert", t("n.unknown", { names: unknown.map(esc).join(", ") })]);
  if (state.boards?.truncated?.length)
    items.push(["error", "triangle-alert", t("n.truncated", { names: state.boards.truncated.map(esc).join(", ") })]);
  if (state.boards && !state.boards.demo && Date.now() - state.boards.fetchedAt > STALE_MS)
    items.push(["error", "wifi-off", t("n.stale", { time: fmtTime(state.boards.fetchedAt) })]);
  if (FORCE_DEMO) items.push(["demo", "info", t("n.forceDemo")]);
  else if (isDemo()) items.push(["demo", "info", t("n.demo")]);
  // PID service notices come in Czech, most also in English.
  for (const text of state.boards?.infotexts ?? []) items.push(["", "info", esc((lang() === "en" && text.en) || text.cs)]);
  setHtml($("notices"), items.map(([cls, ic, text]) => `<div class="notice ${cls}">${icon(ic)}<div>${text}</div></div>`).join(""));
}

function renderLegs(start) {
  const j = journey();
  if (j.legs.length < 2) return setHtml($("legs"), "");
  setHtml(
    $("legs"),
    `<span class="label">${t("legs.from")}</span>` +
      j.legs
        .map((leg, i) => {
          const pressed = i === start.index;
          const name = Array.isArray(leg.from) ? leg.from[0] : leg.from;
          return `<button class="chip" data-leg="${i}" aria-pressed="${pressed}">${esc(name)}${pressed && start.auto ? ` <span class="auto">· ${t("legs.auto")}</span>` : ""}</button>`;
        })
        .join(""),
  );
}

// ---------- rendering: the connection ----------

function liveChip(step, vehicle, now) {
  if (!vehicle) return "";
  const { dep } = step;
  let text;
  let warn = false;
  if (vehicle.progress === "not-started") text = t("chip.notStarted");
  else if (vehicle.progress === "at-stop") text = t("chip.atStop");
  else if (vehicle.metersToStop != null) {
    text = t("chip.away", { dist: fmtMeters(vehicle.metersToStop) });
    const speed = SPEED_M_PER_MIN[dep.routeType] ?? 350;
    const etaMs = (vehicle.metersToStop / speed) * 60_000;
    if (vehicle.progress === "approaching" && now + etaMs > dep.time + 90_000) {
      text = t("chip.late", { dist: fmtMeters(vehicle.metersToStop) });
      warn = true;
    }
  } else text = t("chip.onMap");
  return `<button class="live-chip${warn ? " warn" : ""}" data-vehicle="${esc(vehicle.vehicleId)}">${icon("radio")}${t("live.live")} · ${text}</button>`;
}

function altsHtml(step) {
  if (state.altOpen !== step.legIndex) return "";
  return `<div class="alts" role="listbox">${step.alternatives
    .map((a) => {
      const d = a.opt.dep;
      const chosen = d.tripId === step.dep.tripId;
      const spare = Math.round(a.spareMs / 60_000);
      const note =
        a.spareMs < 0
          ? `<span class="alt-note bad">${t("alt.short", { n: Math.max(1, Math.ceil(-a.spareMs / 60_000)) })}</span>`
          : `<span class="alt-note">${t("alt.spare", { n: spare })}</span>`;
      return `<button class="alt" role="option" aria-selected="${chosen}" data-alt-pick="${step.legIndex}" data-trip="${esc(d.tripId)}">
        <span class="badge" style="${lineStyle(d.routeType, d.route)}">${esc(d.route)}</span>
        <span class="alt-time">${fmtTime(d.scheduled)}</span>${fmtDelay(d)}${note}</button>`;
    })
    .join("")}</div>`;
}

function rideHtml(step, vehicle, now) {
  const { dep, arr } = step;
  const canChange = (step.alternatives?.length ?? 0) > 1;
  const change = canChange
    ? `<button class="change-btn" data-alt-toggle="${step.legIndex}" aria-expanded="${state.altOpen === step.legIndex}">${t(step.pinned ? "change.chosen" : "change")}</button>`
    : "";
  const style = lineStyle(dep.routeType, dep.route);
  const platform = platformText(dep.platform, dep.routeType);
  return `
    <li class="seg stop board" style="${style}">
      <span class="time-col">${fmtTime(dep.scheduled)}<br>${fmtDelay(dep)}</span>
      <span class="rail"><i></i></span>
      <div class="body"><span class="stop-name">${esc(dep.stopName)}</span>${platform ? ` <span class="platform">· ${esc(platform)}</span>` : ""}</div>
    </li>
    <li class="seg ride" style="${style}">
      <span class="time-col"></span>
      <span class="rail"></span>
      <div class="body">
        <span class="badge">${esc(dep.route)}</span>
        <span class="headsign">${icon("arrow-right")}${esc(dep.headsign)}</span>
        ${liveChip(step, vehicle, now)}
        ${change}
      </div>
    </li>
    ${canChange && state.altOpen === step.legIndex ? `<li class="seg alts-row" style="${style}"><span class="time-col"></span><span class="rail"></span><div class="body">${altsHtml(step)}</div></li>` : ""}
    <li class="seg stop alight" style="${style}">
      <span class="time-col">${fmtTime(arr.time)}</span>
      <span class="rail"><i></i></span>
      <div class="body"><span class="stop-name">${esc(arr.stopName)}</span></div>
    </li>`;
}

const walkSeg = (text) =>
  `<li class="seg walk"><span class="time-col"></span><span class="rail"></span><div class="body">${icon("footprints")}<span>${text}</span></div></li>`;

function walkHtml(step, isFirst) {
  if (isFirst) {
    if (step.minutes == null) return step.meters != null ? walkSeg(t("walk.far", { dist: fmtMeters(step.meters) })) : "";
    const dist = step.meters != null ? ` · ${fmtMeters(step.meters)}` : "";
    return walkSeg(`${t("walk.min", { n: step.minutes })}${dist}`);
  }
  const what = step.minutes === 0 ? t("walk.samePlatform") : t("walk.min", { n: step.minutes });
  if ((step.spareMs ?? 0) < 0) {
    const short = Math.max(1, Math.ceil(-step.spareMs / 60_000));
    return walkSeg(`${what} <span class="spare short">${t("walk.short", { n: short })}</span>`);
  }
  const spare = Math.floor(step.spareMs / 60_000);
  return walkSeg(`${what} <span class="spare${spare < 2 ? " tight" : ""}">${t("walk.spare", { n: spare })}</span>`);
}

function urgency(it, now) {
  const slack = it.walkMinutes != null ? it.leaveAt - now : firstRide(it).dep.time - now;
  if (it.missed) return { slack, cls: "late missed" };
  return { slack, cls: slack < 0 ? "late" : slack < 2 * 60_000 ? "soon" : "" };
}

function countdownLabel(it, now) {
  const { slack } = urgency(it, now);
  if (it.missed) return [t("cd.onlyIfLate"), slack < 0 ? `−${fmtCountdown(-slack)}` : fmtCountdown(slack)];
  if (it.walkMinutes != null) {
    if (slack < 0) return [t("cd.hurry"), `−${fmtCountdown(-slack)}`];
    if (slack < 30_000) return [t("cd.leave"), t("cd.now")];
    return [t("cd.leaveIn"), fmtCountdown(slack)];
  }
  if (slack < 30_000) return [t("cd.departs"), t("cd.now")];
  return [t("cd.departsIn"), fmtCountdown(slack)];
}

function tripHtml(plan, index, now, vehicleByTrip) {
  const it = plan.itineraries[index];
  const ride0 = firstRide(it);
  const start = it.walkMinutes != null ? it.leaveAt : ride0.dep.time;
  const duration = it.arrivalAt ? Math.round((it.arrivalAt - start) / 60_000) : null;
  const { cls } = urgency(it, now);
  const hint = it.missed
    ? t("hint.missed", { stop: esc(ride0.dep.stopName), n: Math.max(1, Math.round(-it.slackMs / 60_000)) })
    : it.walkMinutes != null
      ? t("hint.leave", { leave: fmtTime(it.leaveAt), type: typeObject(ride0.dep.routeType), dep: fmtTime(ride0.dep.time) })
      : t("hint.ride", { type: typeLabel(ride0.dep.routeType), route: esc(ride0.dep.route), stop: esc(ride0.dep.stopName) });

  const steps = it.steps
    .map((s, i) => {
      if (s.type === "walk") return walkHtml(s, i === 0);
      if (s.type === "ride") return rideHtml(s, vehicleByTrip.get(s.dep.tripId), now);
      return `<li class="missing">${icon("triangle-alert")}${t("missing", { from: esc(s.leg.from), to: esc(s.leg.to) })}</li>`;
    })
    .join("");

  const n = plan.itineraries.length;
  const pager =
    n > 1
      ? `<div class="pager">
          <button data-page="-1" ${index === 0 ? "disabled" : ""}>${icon("chevron-left")}${t("pager.earlier")}</button>
          <span class="pos">${t("pager.pos", { i: index + 1, n })}</span>
          <button data-page="1" ${index === n - 1 ? "disabled" : ""}>${t("pager.next")}${icon("chevron-right")}</button>
        </div>`
      : "";

  return `<article class="trip ${cls}">
      <div class="trip-head">
        <div>
          <div class="eyebrow" data-countdown-label></div>
          <div class="countdown" data-countdown aria-live="off"></div>
          <div class="hint">${hint}</div>
        </div>
        ${it.arrivalAt ? `<div class="summary"><div class="eyebrow">${t("arrive")}</div><div class="arr">${fmtTime(it.arrivalAt)}</div>${duration != null ? `<div class="dur">${duration} min</div>` : ""}</div>` : ""}
      </div>
      <ol class="timeline">${steps}</ol>
      ${pager}
    </article>`;
}

function laterHtml(plan, index) {
  if (plan.itineraries.length < 2) return "";
  return `<div class="later"><span class="label">${t("departures")}</span>${plan.itineraries
    .map((it, i) => {
      const r = firstRide(it).dep;
      return `<button data-pick="${i}" aria-current="${i === index}"${it.missed ? ` class="missed" title="${esc(t("missedTitle"))}"` : ""}><span class="badge" style="${lineStyle(r.routeType, r.route)}">${esc(r.route)}</span>${fmtTime(r.scheduled)}</button>`;
    })
    .join("")}</div>`;
}

let view = null; // what the per-second tick needs: { itinerary }

function renderTrip(start) {
  const el = $("trip");
  view = null;
  if (!state.boards) {
    setHtml(el, `<div class="empty"><div class="spinner"></div>${t(state.error ? "empty.noData" : "empty.loading")}</div>`);
    return { plan: null, vehicles: { mine: [], others: [] } };
  }
  const now = Date.now();
  const plan = computePlan(start);
  const vehicles = classifyVehicles(state.vehicles?.list ?? [], tripsOfInterest(plan.itineraries, stops()));
  const vehicleByTrip = new Map(vehicles.mine.map((v) => [v.tripId, v]));

  if (!plan.itineraries.length) {
    setHtml(el, `<div class="empty">${icon("clock")}${t("empty.none")}</div>`);
    return { plan, vehicles };
  }
  // Keep showing the chosen connection; when it is gone, fall back to the first.
  let index = plan.itineraries.findIndex((it) => firstRide(it).dep.tripId === state.selectedTrip);
  if (index < 0) {
    // Default: the first connection you can comfortably catch (missed ones come before it).
    index = Math.max(0, plan.itineraries.findIndex((it) => !it.missed));
    state.selectedTrip = null;
  }
  view = { itinerary: plan.itineraries[index] };

  let html = tripHtml(plan, index, now, vehicleByTrip) + laterHtml(plan, index);
  if (plan.cancelled.length) {
    const list = plan.cancelled.map((d) => `${esc(d.route)} ${fmtTime(d.scheduled)} → ${esc(d.headsign)}`).join(", ");
    html += `<p class="cancelled">${t("cancelled", { list })}</p>`;
  }
  setHtml(el, html);
  return { plan, vehicles, index };
}

// ---------- rendering: map and vehicle sheet ----------

let lastMapKey = "";
let lastVehiclesKey = "";

function renderMapToggle() {
  const n = state.vehicles?.list?.length ?? 0;
  const sub = !state.mapOpen && n ? `<span class="sub">· ${t("map.live", { n })}</span>` : "";
  const btn = $("toggle-map");
  setHtml(btn, `${icon("map")}<span>${t("map")}</span>${sub}${icon("chevron-right", "chev")}`);
  btn.setAttribute("aria-expanded", String(state.mapOpen));
  $("map").hidden = !state.mapOpen;
}

function renderMap(start, plan, vehicles, index) {
  renderMapToggle();
  if (!state.mapOpen || !mapReady()) return;
  const j = journey();
  const all = stops();
  const names = new Set(j.legs.flatMap((l) => [l.from, l.to]).flat().map((n) => n.normalize("NFC")));
  const journeyStops = [...all.values()].filter((s) => names.has(s.name));
  const it = plan?.itineraries[index ?? 0];
  const ride = it && firstRide(it);
  const pos = usablePosition();
  const target = (ride && all.get(ride.dep.stopId)) || (pos && nearestStop(pos, j.legs[start.index].from, all)?.stop) || null;
  const focus = vehicles.mine.find((v) => v.tripId === ride?.dep.tripId && (v.metersToStop ?? Infinity) < 4000) ?? null;
  const key = `${j.id}|${target?.id}|${pos?.lat}|${pos?.lon}|${pos?.accuracy}|${journeyStops.length}|${focus ? "f" : ""}`;
  if (key !== lastMapKey) {
    lastMapKey = key;
    updateMap({ position: pos, stops: journeyStops, target, focus });
  }
  const vKey = `${state.vehicles?.fetchedAt}|${vehicles.mine.map((v) => v.tripId).join(",")}|${state.sheet?.vehicleId}`;
  if (vKey !== lastVehiclesKey) {
    lastVehiclesKey = vKey;
    updateVehicles(vehicles, state.sheet?.vehicleId);
  }
}

function renderSheet(vehicles) {
  const el = $("vehicle-sheet");
  const sh = state.sheet;
  el.hidden = !sh;
  document.body.classList.toggle("sheet-open", Boolean(sh));
  if (!sh) return setHtml(el, "");
  const v = [...vehicles.mine, ...vehicles.others].find((x) => x.vehicleId === sh.vehicleId);
  const d = sh.detail;
  const route = d?.route ?? v?.route ?? "";
  const type = d?.routeType ?? v?.routeType;
  const sub = [typeLabel(type), d?.model, d?.registration ? t("sheet.no", { n: d.registration }) : null].filter(Boolean).map(esc).join(" · ");
  const head = `
    <div class="grab"></div>
    <div class="sheet-head">
      <span class="badge" style="${lineStyle(type, route)}">${esc(route)}</span>
      <div>
        <div class="sheet-title">${icon("arrow-right")}${esc(d?.headsign ?? v?.trip?.headsign ?? "")}</div>
        <div class="sheet-sub">${sub}</div>
      </div>
      <button class="icon-btn" data-close aria-label="${esc(t("close"))}">${icon("x")}</button>
    </div>`;

  let body = "";
  if (sh.loading && !d) body = `<div class="spinner"></div>`;
  else if (sh.error && !d) body = `<p class="error">${esc(sh.error)}</p>`;
  else if (d) {
    const facts = [];
    if (d.delaySec != null) {
      const m = Math.round(d.delaySec / 60);
      facts.push(
        m <= 0
          ? `<span class="fact ok">${icon("clock")}${t("sheet.onTime")}</span>`
          : `<span class="fact ${m >= 5 ? "bad" : "warn"}">${icon("clock")}${t("sheet.late", { n: m })}</span>`,
      );
    }
    if (d.updatedAt) facts.push(`<span class="fact">${icon("radio")}${t("sheet.position")} <span data-pos-age></span></span>`);
    if (d.state === "at_stop") facts.push(`<span class="fact">${t("sheet.atStop")}</span>`);
    if (d.accessible) facts.push(`<span class="fact">${icon("accessibility")}${t("sheet.lowFloor")}</span>`);
    if (d.airConditioned) facts.push(`<span class="fact">${icon("snowflake")}${t("sheet.ac")}</span>`);
    if (d.usb) facts.push(`<span class="fact">${icon("usb")}${t("sheet.usb")}</span>`);

    let yours = "";
    if (v?.trip) {
      const stop = v.trip.boardStop;
      const where =
        v.progress === "not-started"
          ? t("sheet.whereNotStarted")
          : v.progress === "at-stop"
            ? t("sheet.whereAtStop")
            : v.metersToStop != null
              ? t("sheet.whereAway", { dist: fmtMeters(v.metersToStop) })
              : "";
      const at = `<b>${esc(stop?.name ?? "")}${stop?.platform ? ` ${esc(stop.platform)}` : ""}</b>`;
      yours = `<div class="yours">${t("sheet.yours", { stop: at, time: fmtTime(v.trip.depTime), where })}</div>`;
    }
    const mineName = v?.trip?.boardStop?.name;
    const next = d.nextStops.length
      ? `<div class="section-title">${t("sheet.next")}</div><ol class="next-stops">${d.nextStops
          .map((s) => `<li class="${s.name === mineName ? "mine" : ""}"><span>${esc(s.name)}</span><span class="t">${s.time ? fmtTime(s.time) : ""}</span></li>`)
          .join("")}</ol>`
      : "";
    body = `<div class="facts">${facts.join("")}</div>${yours}${next}${d.operator ? `<p class="muted">${t("sheet.operator", { op: esc(d.operator) })}</p>` : ""}`;
  }
  setHtml(el, head + body);
}

async function loadSheet(vehicleId, { quiet = false } = {}) {
  if (!quiet) {
    state.sheet = { vehicleId, loading: true, detail: null, error: null };
    clearVehicleRoute();
    render();
  }
  try {
    const now = Date.now();
    const raw = isDemo() ? demoVehicleDetail(vehicleId, now) : await fetchVehicleDetail(vehicleId, { apiKey: state.settings.apiKey });
    if (state.sheet?.vehicleId !== vehicleId) return; // closed or switched meanwhile
    const detail = normalizeVehicleDetail(raw, now);
    if (!detail) throw new ApiError("vehGone", 404);
    state.sheet = { vehicleId, loading: false, detail, error: null };
    showVehicleRoute(detail);
  } catch (e) {
    if (state.sheet?.vehicleId !== vehicleId) return;
    state.sheet = { ...state.sheet, loading: false, error: e.status === 429 ? t("sheet.rateLimited") : errorText(e) };
  }
  render();
}

function openVehicle(vehicleId) {
  if (!vehicleId) return;
  const v = state.vehicles?.list.find((x) => x.vehicleId === vehicleId);
  if (!state.mapOpen) toggleMap(true);
  if (v) panTo(v.lat, v.lon);
  loadSheet(vehicleId);
  // Bring the map to the top of the screen so it stays visible above the panel.
  requestAnimationFrame(() => $("map").scrollIntoView({ block: "start", behavior: "smooth" }));
}

function closeSheet() {
  state.sheet = null;
  clearVehicleRoute();
  render();
}

// ---------- render loop ----------

function render() {
  const start = startLeg();
  renderTabs();
  renderStatus(start);
  renderNotices();
  renderLegs(start);
  const { plan, vehicles, index } = renderTrip(start);
  renderMap(start, plan, vehicles, index);
  renderSheet(vehicles);
  tick();
}

// Per-second updates that do not rebuild any HTML (so taps are never lost).
function tick() {
  const now = Date.now();
  if (view) {
    const [label, value] = countdownLabel(view.itinerary, now);
    const l = document.querySelector("[data-countdown-label]");
    const v = document.querySelector("[data-countdown]");
    if (l && l.textContent !== label) l.textContent = label;
    if (v && v.textContent !== value) v.textContent = value;
    const card = document.querySelector(".trip");
    const { cls } = urgency(view.itinerary, now);
    if (card) {
      const classes = cls.split(" ");
      for (const c of ["soon", "late", "missed"]) card.classList.toggle(c, classes.includes(c));
    }
  }
  const age = document.querySelector("[data-age]");
  if (age && state.boards) age.textContent = fmtAgo(now - state.boards.fetchedAt);
  const retry = document.querySelector("[data-retry]");
  if (retry) retry.textContent = fmtCountdown(rateLimitedUntil() - now);
  const posAge = document.querySelector("[data-pos-age]");
  if (posAge && state.sheet?.detail?.updatedAt) posAge.textContent = fmtAgo(now - state.sheet.detail.updatedAt);
}

// ---------- settings ----------

const editor = createEditor($("journey-editor"), { near: () => usablePosition(), distance: distanceMeters });

let settingsSaved = false;

/** Switch the interface language (also used to preview a choice in Settings). */
function applyLanguage(pref) {
  setLanguage(pref);
  applyStatic();
  state.journeys = localizeNames(state.journeys);
  if ($("settings").open) editor.set(localizeNames(editor.get()));
  render();
}

function openSettings() {
  const s = state.settings;
  settingsSaved = false;
  $("language").value = s.language ?? "auto";
  $("api-key").value = s.apiKey;
  $("use-location").checked = s.useLocation;
  $("walk-speed").value = ((s.walking.metersPerMinute * 60) / 1000).toFixed(1);
  $("walk-detour").value = s.walking.detourFactor;
  editor.set(state.journeys);
  $("journeys-text").open = false;
  $("settings-errors").hidden = true;
  $("settings").showModal();
}

function saveSettingsFromForm() {
  const errors = [];
  let journeys;
  try {
    // The text view, when open, is what the user is editing.
    journeys = $("journeys-text").open ? JSON.parse($("journeys-json").value) : editor.get();
    errors.push(...validateJourneys(journeys, t));
    if (!errors.length && editor.stopsLoaded()) {
      const unknown = unknownStops(journeys, editor.stops());
      if (unknown.length) errors.push(t("set.badStops", { names: unknown.join(", ") }));
    }
  } catch (e) {
    errors.push(t("set.badJson", { msg: e.message }));
  }
  const kmh = Number($("walk-speed").value);
  const detour = Number($("walk-detour").value);
  if (!(kmh >= 2 && kmh <= 8)) errors.push(t("set.speed"));
  if (!(detour >= 1 && detour <= 2)) errors.push(t("set.detourRange"));
  if (errors.length) {
    $("settings-errors").innerHTML = errors.map(esc).join("<br>");
    $("settings-errors").hidden = false;
    return;
  }

  const prevKey = state.settings.apiKey;
  const prevJourneys = JSON.stringify(state.journeys);
  settingsSaved = true;
  state.settings = {
    ...state.settings,
    language: $("language").value,
    apiKey: $("api-key").value.trim(),
    useLocation: $("use-location").checked,
    walking: { metersPerMinute: (kmh * 1000) / 60, detourFactor: detour },
  };
  saveSettings(state.settings);
  saveJourneys(journeys);
  state.journeys = journeys;
  // Positions of new stops from the stop list, so the nearest journey can be picked at once.
  for (const j of journeys)
    for (const leg of j.legs)
      for (const name of [leg.from, leg.to].flat()) {
        const s = editor.stopsLoaded() && !state.stopCoords[name] ? editor.stops().find((x) => x.name === name) : null;
        if (s) state.stopCoords[name] = [s.lat, s.lon];
      }
  saveStopCoords(state.stopCoords);
  if (!journeys.some((j) => j.id === state.journeyId)) state.journeyId = journeys[0].id;

  if (state.settings.useLocation) startLocation();
  else {
    stopLocation();
    state.position = null;
  }
  $("settings").close();
  if (prevKey !== state.settings.apiKey || prevJourneys !== JSON.stringify(journeys)) {
    state.boards = null;
    state.boardCache.clear();
    state.vehicles = null;
    if (!rateLimitedUntil()) state.retryAt = 0;
    requestRefresh();
  }
  render();
}

// ---------- events ----------

function toggleMap(open = !state.mapOpen) {
  state.mapOpen = open;
  localStorage.setItem("pt.mapOpen", open ? "1" : "0");
  renderMapToggle();
  if (open) showMap($("map"), { onVehicle: (v) => openVehicle(v.vehicleId) });
  lastMapKey = "";
  lastVehiclesKey = "";
  render();
}

$("journeys").addEventListener("click", (e) => {
  const id = e.target.closest("[data-id]")?.dataset.id;
  if (!id || id === state.journeyId) return;
  showJourney(id);
});

$("legs").addEventListener("click", (e) => {
  const btn = e.target.closest("[data-leg]");
  if (!btn) return;
  const i = Number(btn.dataset.leg);
  // Tapping the pinned leg again goes back to automatic.
  state.pinnedLeg = state.pinnedLeg === i ? null : i;
  state.selectedTrip = null;
  state.pins = null;
  state.altOpen = null;
  render();
});

$("trip").addEventListener("click", (e) => {
  const veh = e.target.closest("[data-vehicle]");
  if (veh) return openVehicle(veh.dataset.vehicle);
  const toggle = e.target.closest("[data-alt-toggle]");
  if (toggle) {
    const leg = Number(toggle.dataset.altToggle);
    state.altOpen = state.altOpen === leg ? null : leg;
    return render();
  }
  const alt = e.target.closest("[data-alt-pick]");
  if (alt) {
    const leg = Number(alt.dataset.altPick);
    const it = view?.itinerary;
    if (!it) return;
    const firstTrip = firstRide(it).dep.tripId;
    const legs = state.pins?.firstTrip === firstTrip ? { ...state.pins.legs } : {};
    legs[leg] = alt.dataset.trip;
    // Rides after the changed one are re-chained automatically.
    for (const k of Object.keys(legs)) if (Number(k) > leg) delete legs[k];
    state.pins = { firstTrip, legs };
    state.selectedTrip = firstTrip;
    state.altOpen = null;
    return render();
  }
  const page = e.target.closest("[data-page]");
  const pick = e.target.closest("[data-pick]");
  if (!page && !pick) return;
  const plan = computePlan();
  const selected = plan.itineraries.findIndex((it) => firstRide(it).dep.tripId === state.selectedTrip);
  const current = selected >= 0 ? selected : Math.max(0, plan.itineraries.findIndex((it) => !it.missed));
  const next = pick ? Number(pick.dataset.pick) : current + Number(page.dataset.page);
  const it = plan.itineraries[Math.min(Math.max(next, 0), plan.itineraries.length - 1)];
  state.selectedTrip = it ? firstRide(it).dep.tripId : null;
  render();
});

$("status").addEventListener("click", (e) => {
  if (!e.target.closest("#refresh")) return;
  if (!rateLimitedUntil()) state.retryAt = 0;
  requestRefresh({ manual: true });
});

$("vehicle-sheet").addEventListener("click", (e) => {
  if (e.target.closest("[data-close]")) closeSheet();
});

$("toggle-map").addEventListener("click", () => toggleMap());
$("open-settings").addEventListener("click", openSettings);
$("save-settings").addEventListener("click", saveSettingsFromForm);
$("reset-journeys").addEventListener("click", () => {
  editor.set(localizedDefaults());
  $("journeys-json").value = JSON.stringify(localizedDefaults(), null, 2);
});
// Picking a language shows it at once; Cancel goes back to the saved one.
$("language").addEventListener("change", () => applyLanguage($("language").value));
$("settings").addEventListener("close", () => {
  if (!settingsSaved && (state.settings.language ?? "auto") !== $("language").value) applyLanguage(state.settings.language);
});
// Switching between the form and the text view carries the edits across.
$("journeys-text").addEventListener("toggle", () => {
  if ($("journeys-text").open) {
    $("journeys-json").value = JSON.stringify(editor.get(), null, 2);
    $("journey-editor").hidden = true;
    return;
  }
  try {
    editor.set(JSON.parse($("journeys-json").value));
    $("settings-errors").hidden = true;
  } catch (e) {
    $("journeys-text").open = true;
    $("settings-errors").textContent = t("set.badJson", { msg: e.message });
    $("settings-errors").hidden = false;
    return;
  }
  $("journey-editor").hidden = false;
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && state.sheet) closeSheet();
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
    state.selectedTrip = null;
    state.pins = null;
    state.altOpen = null;
  }
  state.hiddenAt = null;
  startLocation();
  // Only if the data is old: switching apps back and forth costs no requests.
  requestRefresh();
});

// One timer: per-second countdown, and refresh when due. A full render every 5 s
// keeps "minutes to spare" and connection lists current; unchanged HTML is not touched.
let ticks = 0;
setInterval(() => {
  if (document.hidden) return;
  if (dueForRefresh()) refresh();
  else if (++ticks % 5 === 0) render();
  else tick();
}, 1000);

if ("serviceWorker" in navigator && !location.hostname.match(/^(localhost|127\.0\.0\.1)$/)) {
  navigator.serviceWorker.register("sw.js").catch(() => {});
}

applyStatic();
$("open-settings").innerHTML = icon("settings");
$("close-settings").innerHTML = icon("x");
if (state.mapOpen) toggleMap(true);
startLocation();
render();
refresh();
