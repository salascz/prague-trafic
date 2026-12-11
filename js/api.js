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
