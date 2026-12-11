import { test } from "node:test";
import assert from "node:assert/strict";
import { fetchBoards, PAGE_SIZE } from "../js/api.js";

// The live API caps each response at 100 entries; fetchBoards must page with offset.
test("fetchBoards reads each stop page by page until a short page", async () => {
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
