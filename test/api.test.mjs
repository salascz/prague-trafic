import { test } from "node:test";
import assert from "node:assert/strict";
import { fetchBoards, PAGE_SIZE } from "../js/api.js";

// The live API caps each response at 100 entries; fetchBoards must page with offset.
test("fetchBoards reads each stop page by page until a short page", async () => {
  (await import("../js/api.js")).resetPacing();
  const calls = [];
  const sizes = { "Výtoň": [100, 100, 37], "Praha-Uhříněves": [13] };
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
  const r = await fetchBoards(["Výtoň", "Praha-Uhříněves"], "arrivals", { apiKey: "test" });
  assert.equal(r.departures.length, 237 + 13);
  assert.deepEqual(r.counts, { "Výtoň": 237, "Praha-Uhříněves": 13 });
  assert.deepEqual(r.truncated, []);
  assert.deepEqual(calls.sort(), ["Praha-Uhříněves@0", "Výtoň@0", "Výtoň@100", "Výtoň@200"]);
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
