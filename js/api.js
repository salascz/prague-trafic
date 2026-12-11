// Golemio PID API client. Docs: https://api.golemio.cz/pid/docs/openapi/
// Every endpoint needs a free key (header X-Access-Token), from https://api.golemio.cz/api-keys/

const BASE = "https://api.golemio.cz/v2/pid/departureboards";

export class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

export function boardUrl(names, mode, { minutesAfter = 90, limit = 1000 } = {}) {
  const params = new URLSearchParams();
  for (const n of names) params.append("names[]", n);
  params.set("mode", mode);
  params.set("minutesBefore", "0");
  params.set("minutesAfter", String(minutesAfter));
  params.set("limit", String(limit));
  params.set("total", String(limit));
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

/**
 * Load boards for several stop names, one request per name, merged into one response.
 * Busy stops (Výtoň has four platforms) would otherwise crowd quieter ones out of a
 * shared result. `truncated` lists names whose response hit the item limit.
 */
export async function fetchBoards(names, mode, opts) {
  const limit = opts.limit ?? 1000;
  const raws = await Promise.all(names.map((n) => fetchBoard([n], mode, { ...opts, limit })));
  return {
    stops: raws.flatMap((r) => r.stops ?? []),
    departures: raws.flatMap((r) => r.departures ?? []),
    infotexts: raws.flatMap((r) => r.infotexts ?? []),
    truncated: names.filter((_, i) => (raws[i].departures?.length ?? 0) >= limit),
    counts: Object.fromEntries(names.map((n, i) => [n, raws[i].departures?.length ?? 0])),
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
