// Golemio PID API client. Docs: https://api.golemio.cz/pid/docs/openapi/
// Every endpoint needs a free key (header X-Access-Token), from https://api.golemio.cz/api-keys/

const BASE = "https://api.golemio.cz/v2/pid/departureboards";

export class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

// The API returns at most this many entries per request, whatever `limit` says
// (checked 2026-12-11), so longer boards are read page by page with `offset`.
export const PAGE_SIZE = 100;
const MAX_PAGES = 10;

export function boardUrl(names, mode, { minutesAfter = 90, limit = PAGE_SIZE, offset = 0 } = {}) {
  const params = new URLSearchParams();
  for (const n of names) params.append("names[]", n);
  params.set("mode", mode);
  params.set("minutesBefore", "0");
  params.set("minutesAfter", String(minutesAfter));
  params.set("limit", String(limit));
  params.set("total", String(PAGE_SIZE * MAX_PAGES));
  params.set("offset", String(offset));
  params.set("order", "real");
  return `${BASE}?${params}`;
}

/** Load the departure ("departures") or arrival ("arrivals") board for stops by name. */
export async function fetchBoard(names, mode, { apiKey, signal, ...opts }) {
  if (!apiKey) throw new ApiError("No API key set. Add it in Settings.", 401);
  let res;
  try {
    res = await fetch(boardUrl(names, mode, opts), {
      headers: { "X-Access-Token": apiKey, Accept: "application/json" },
      signal,
    });
  } catch (e) {
    if (e.name === "AbortError") throw e;
    throw new ApiError("Network error: no connection to the PID data service.", 0);
  }
  if (res.status === 401 || res.status === 403) throw new ApiError("The API key was rejected. Check it in Settings.", res.status);
  if (res.status === 404) throw new ApiError(`No PID stop found for: ${names.join(", ")}. Check the stop names in Settings.`, 404);
  if (res.status === 429) throw new ApiError("Too many requests. Waiting before the next refresh.", 429);
  if (!res.ok) throw new ApiError(`PID data service error (HTTP ${res.status}).`, res.status);
  return res.json();
}

/** One stop name's whole board: pages of PAGE_SIZE until a short page. */
async function fetchAllPages(name, mode, opts) {
  const pages = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const r = await fetchBoard([name], mode, { ...opts, limit: PAGE_SIZE, offset: page * PAGE_SIZE });
    pages.push(r);
    if ((r.departures?.length ?? 0) < PAGE_SIZE) return { pages, truncated: false };
  }
  return { pages, truncated: true };
}

/**
 * Load boards for several stop names, one stop at a time (busy stops would crowd
 * quieter ones out of a shared result), each read to the end page by page, and
 * merge them into one response. `truncated` lists names that hit MAX_PAGES.
 */
export async function fetchBoards(names, mode, opts) {
  const results = await Promise.all(names.map((n) => fetchAllPages(n, mode, opts)));
  const all = results.flatMap((r) => r.pages);
  return {
    stops: all.flatMap((r) => r.stops ?? []),
    departures: all.flatMap((r) => r.departures ?? []),
    infotexts: results.flatMap((r) => r.pages[0]?.infotexts ?? []),
    truncated: names.filter((_, i) => results[i].truncated),
    counts: Object.fromEntries(names.map((n, i) => [n, results[i].pages.reduce((sum, r) => sum + (r.departures?.length ?? 0), 0)])),
    requests: all.length,
  };
}

const VEHICLES = "https://api.golemio.cz/v2/public/vehiclepositions";

/** Live positions of vehicles on the given lines inside a bounding box (GeoJSON). */
export async function fetchVehicles(routes, boundingBox, { apiKey, signal }) {
  if (!apiKey) throw new ApiError("No API key set. Add it in Settings.", 401);
  const params = new URLSearchParams();
  for (const r of routes) params.append("routeShortName", r);
  if (boundingBox) params.set("boundingBox", boundingBox);
  let res;
  try {
    res = await fetch(`${VEHICLES}?${params}`, { headers: { "X-Access-Token": apiKey, Accept: "application/json" }, signal });
  } catch (e) {
    if (e.name === "AbortError") throw e;
    throw new ApiError("Network error while loading vehicle positions.", 0);
  }
  if (!res.ok) throw new ApiError(`Vehicle positions unavailable (HTTP ${res.status}).`, res.status);
  return res.json();
}

/** Details of one vehicle: descriptor, stop times with live predictions, route shape. */
export async function fetchVehicleDetail(vehicleId, { apiKey, signal }) {
  if (!apiKey) throw new ApiError("No API key set. Add it in Settings.", 401);
  const params = new URLSearchParams();
  for (const s of ["info", "stop_times", "shapes", "vehicle_descriptor"]) params.append("scopes", s);
  let res;
  try {
    res = await fetch(`${VEHICLES}/${encodeURIComponent(vehicleId)}?${params}`, {
      headers: { "X-Access-Token": apiKey, Accept: "application/json" },
      signal,
    });
  } catch (e) {
    if (e.name === "AbortError") throw e;
    throw new ApiError("Network error while loading vehicle details.", 0);
  }
  if (res.status === 404) throw new ApiError("This vehicle is no longer tracked.", 404);
  if (!res.ok) throw new ApiError(`Vehicle details unavailable (HTTP ${res.status}).`, res.status);
  return res.json();
}
