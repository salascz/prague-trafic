// Golemio PID API client. Docs: https://api.golemio.cz/pid/docs/openapi/
// Every endpoint needs a free key (header X-Access-Token), from https://api.golemio.cz/api-keys/

const BASE = "https://api.golemio.cz/v2/pid/departureboards";

// `code` names the message (see i18n.js, "err.<code>"); the app translates it.
export class ApiError extends Error {
  constructor(code, status, params = {}) {
    super(code);
    this.code = code;
    this.status = status;
    this.params = params;
  }
}

// ---------- request pacing ----------
// The API doesn't publish its rate limit or send rate-limit headers, so the app
// stays gentle: at most MAX_PARALLEL requests at once, and after a 429 every
// request is refused locally (without touching the network) until the wait is over.
const MAX_PARALLEL = 3;
let active = 0;
const queue = [];
let blockedUntil = 0;
let strikes = 0;
let sent = 0;

/** When the API asked us to slow down: epoch ms until which requests are held (0 = free). */
export const rateLimitedUntil = () => (blockedUntil > Date.now() ? blockedUntil : 0);
/** Requests sent to the network so far (for the record tool and tests). */
export const requestCount = () => sent;
/** Test helper. */
export function resetPacing() {
  blockedUntil = 0;
  strikes = 0;
  sent = 0;
}

function tooMany(retryAfterSec) {
  const now = Date.now();
  // Requests already under way when the first 429 came back count as the same warning.
  if (blockedUntil > now) {
    blockedUntil = Math.max(blockedUntil, now + (retryAfterSec || 0) * 1000);
    return;
  }
  // 1, 2, 4 … minutes for repeated warnings, at most 10; longer if the server says so.
  const backoff = Math.min(60 * 2 ** strikes, 600);
  strikes++;
  blockedUntil = now + Math.max(backoff, retryAfterSec || 0) * 1000;
}

// A stalled connection (a train in a tunnel) would otherwise block refreshing until the
// browser gives up, which takes a minute or more.
const TIMEOUT_MS = 20_000;

/** Fetch JSON within the limits above: { ok, status, data }, `data` only when ok. */
async function paced(url, { apiKey, signal, timeoutMs = TIMEOUT_MS }) {
  if (rateLimitedUntil()) throw new ApiError("rateLimited", 429);
  if (active >= MAX_PARALLEL) await new Promise((resolve) => queue.push(resolve));
  active++;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(new DOMException("No answer in time", "TimeoutError")), timeoutMs);
  const cancel = () => ctl.abort(signal.reason);
  if (signal?.aborted) cancel();
  signal?.addEventListener("abort", cancel);
  try {
    if (rateLimitedUntil()) throw new ApiError("rateLimited", 429);
    sent++;
    const res = await fetch(url, { headers: { "X-Access-Token": apiKey, Accept: "application/json" }, signal: ctl.signal });
    if (res.status === 429) {
      tooMany(Number(res.headers?.get?.("Retry-After")));
      throw new ApiError("rateLimited", 429);
    }
    if (res.ok) strikes = 0;
    // Read here, so that the timeout also covers a body that stops half way.
    return { ok: res.ok, status: res.status, data: res.ok ? await res.json() : null };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", cancel);
    active--;
    queue.shift()?.();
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
export async function fetchBoard(names, mode, { apiKey, signal, timeoutMs, ...opts }) {
  if (!apiKey) throw new ApiError("noKey", 401);
  let res;
  try {
    res = await paced(boardUrl(names, mode, opts), { apiKey, signal, timeoutMs });
  } catch (e) {
    if (e.name === "AbortError" || e instanceof ApiError) throw e;
    throw new ApiError("network", 0);
  }
  if (res.status === 401 || res.status === 403) throw new ApiError("keyRejected", res.status);
  if (res.status === 404) throw new ApiError("noStop", 404, { names: names.join(", ") });
  if (!res.ok) throw new ApiError("service", res.status, { status: res.status });
  return res.data;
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
  if (!apiKey) throw new ApiError("noKey", 401);
  const params = new URLSearchParams();
  for (const r of routes) params.append("routeShortName", r);
  if (boundingBox) params.set("boundingBox", boundingBox);
  let res;
  try {
    res = await paced(`${VEHICLES}?${params}`, { apiKey, signal });
  } catch (e) {
    if (e.name === "AbortError" || e instanceof ApiError) throw e;
    throw new ApiError("vehNetwork", 0);
  }
  if (!res.ok) throw new ApiError("vehUnavailable", res.status, { status: res.status });
  return res.data;
}

/** Details of one vehicle: descriptor, stop times with live predictions, route shape. */
export async function fetchVehicleDetail(vehicleId, { apiKey, signal }) {
  if (!apiKey) throw new ApiError("noKey", 401);
  const params = new URLSearchParams();
  for (const s of ["info", "stop_times", "shapes", "vehicle_descriptor"]) params.append("scopes", s);
  let res;
  try {
    res = await paced(`${VEHICLES}/${encodeURIComponent(vehicleId)}?${params}`, { apiKey, signal });
  } catch (e) {
    if (e.name === "AbortError" || e instanceof ApiError) throw e;
    throw new ApiError("detailNetwork", 0);
  }
  if (res.status === 404) throw new ApiError("vehGone", 404);
  if (!res.ok) throw new ApiError("detailUnavailable", res.status, { status: res.status });
  return res.data;
}
