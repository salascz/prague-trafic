import { test } from "node:test";
import assert from "node:assert/strict";
import { fetchBoard, fetchBoards, fetchVehicles, fetchVehicleDetail, resetPacing, PAGE_SIZE } from "../js/api.js";

// The live API caps each response at 100 entries; fetchBoards must page with offset.
test("fetchBoards reads each stop page by page until a short page", async () => {
  (await import("../js/api.js")).resetPacing();
  const calls = [];
  const sizes = { "Anděl": [100, 100, 37], "Praha-Radotín": [13] };
  globalThis.fetch = async (url) => {
    const u = new URL(url);
    const name = u.searchParams.get("names[]");
    const offset = Number(u.searchParams.get("offset"));
    calls.push(`${name}@${offset}`);
    assert.equal(u.searchParams.get("limit"), String(PAGE_SIZE));
    const n = sizes[name][offset / PAGE_SIZE] ?? 0;
    const departures = Array.from({ length: n }, (_, i) => ({ trip: { id: `${name}-${offset + i}` } }));
    return { ok: true, status: 200, json: async () => ({ stops: [{ stop_id: name }], departures, infotexts: [] }) };
  };
  const r = await fetchBoards(["Anděl", "Praha-Radotín"], "arrivals", { apiKey: "test" });
  assert.equal(r.departures.length, 237 + 13);
  assert.deepEqual(r.counts, { "Anděl": 237, "Praha-Radotín": 13 });
  assert.deepEqual(r.truncated, []);
  assert.deepEqual(calls.sort(), ["Anděl@0", "Anděl@100", "Anděl@200", "Praha-Radotín@0"]);
  assert.equal(r.requests, 4);
});

test("at most 3 requests at once; after a 429 nothing more is sent until the wait is over", async () => {
  const { resetPacing, rateLimitedUntil, requestCount } = await import("../js/api.js");
  resetPacing();
  let active = 0;
  let peak = 0;
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    active++;
    peak = Math.max(peak, active);
    await new Promise((r) => setTimeout(r, 5));
    active--;
    const departures = [];
    return { ok: true, status: 200, json: async () => ({ stops: [], departures, infotexts: [] }) };
  };
  await fetchBoards(["A", "B", "C", "D", "E", "F", "G"], "departures", { apiKey: "k" });
  assert.equal(calls, 7);
  assert.equal(peak, 3);

  // Now the server says 429 on the second request.
  calls = 0;
  globalThis.fetch = async () => {
    calls++;
    if (calls === 2 || calls === 3) return { ok: false, status: 429, headers: new Map([["Retry-After", "90"]]), json: async () => ({}) };
    await new Promise((r) => setTimeout(r, 5));
    return { ok: true, status: 200, json: async () => ({ stops: [], departures: [], infotexts: [] }) };
  };
  await assert.rejects(fetchBoards(["A", "B", "C", "D", "E", "F"], "departures", { apiKey: "k" }), (e) => e.status === 429);
  const wait = rateLimitedUntil() - Date.now();
  assert.ok(wait > 85_000 && wait <= 90_000, `waits ${wait} ms (Retry-After 90 s beats the 60 s backoff; two 429s at once count once)`);
  assert.ok(calls <= 3, `only requests already under way went out, got ${calls}`);
  const before = requestCount();
  await assert.rejects(fetchBoards(["X"], "arrivals", { apiKey: "k" }), (e) => e.status === 429);
  assert.equal(requestCount(), before, "held locally, not sent");
  resetPacing();
});

test("a request without an answer, or with half of one, ends as a network error and frees its slot", async () => {
  const realFetch = globalThis.fetch;
  const untilAborted = (signal) => new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
  try {
    resetPacing();
    for (const hang of [
      (_url, { signal }) => untilAborted(signal),
      async (_url, { signal }) => ({ ok: true, status: 200, json: () => untilAborted(signal) }),
    ]) {
      globalThis.fetch = hang;
      const five = Array.from({ length: 5 }, () => fetchBoard(["A"], "departures", { apiKey: "k", timeoutMs: 20 }));
      for (const r of await Promise.allSettled(five)) assert.equal(r.reason?.code, "network");
    }
    globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ departures: [] }) });
    assert.deepEqual(await fetchBoard(["A"], "departures", { apiKey: "k" }), { departures: [] });
    // Cancelling is not an error to show: it stays an AbortError.
    globalThis.fetch = (_url, { signal }) => untilAborted(signal);
    const ctl = new AbortController();
    const cancelled = fetchBoard(["A"], "departures", { apiKey: "k", signal: ctl.signal });
    ctl.abort();
    await assert.rejects(cancelled, { name: "AbortError" });
  } finally {
    globalThis.fetch = realFetch;
    resetPacing();
  }
});

test("vehicle requests send the key, return the data and name their errors", async () => {
  const realFetch = globalThis.fetch;
  try {
    resetPacing();
    const seen = [];
    let status = 200;
    globalThis.fetch = async (url, init) => {
      seen.push([url, init.headers["X-Access-Token"]]);
      return { ok: status === 200, status, json: async () => ({ features: [] }) };
    };
    assert.deepEqual(await fetchVehicles(["S7", "12"], "1,2,3,4", { apiKey: "k" }), { features: [] });
    assert.deepEqual(await fetchVehicleDetail("a/b", { apiKey: "k" }), { features: [] });
    assert.match(seen[0][0], /routeShortName=S7&routeShortName=12&boundingBox=/);
    assert.match(seen[1][0], /vehiclepositions\/a%2Fb\?scopes=info/);
    assert.ok(seen.every(([, key]) => key === "k"));
    status = 404;
    await assert.rejects(fetchVehicleDetail("x", { apiKey: "k" }), { code: "vehGone" });
    status = 500;
    await assert.rejects(fetchVehicles(["1"], null, { apiKey: "k" }), { code: "vehUnavailable", status: 500 });
  } finally {
    globalThis.fetch = realFetch;
    resetPacing();
  }
});
