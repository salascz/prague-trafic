import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeVehicles, boundingBox, tripsOfInterest, classifyVehicles } from "../js/vehicles.js";

const feature = (trip, route, type, lat, lon, extra = {}) => ({
  type: "Feature",
  geometry: { type: "Point", coordinates: [lon, lat] },
  properties: { gtfs_trip_id: trip, gtfs_route_short_name: route, route_type: type, bearing: 90, vehicle_id: `v-${trip}`, ...extra },
});

test("normalizeVehicles reads GeoJSON [lon, lat] and maps route type names", () => {
  const v = normalizeVehicles({
    type: "FeatureCollection",
    features: [
      feature("t1", "7", "tram", 50.07, 14.43),
      feature("s1", "S9", "train", 50.05, 14.5),
      { type: "Feature", geometry: { type: "Point", coordinates: [] }, properties: {} },
    ],
  });
  assert.equal(v.length, 2);
  assert.deepEqual([v[0].lat, v[0].lon, v[0].routeType], [50.07, 14.43, 0]);
  assert.equal(v[1].routeType, 2);
  assert.equal(normalizeVehicles(null).length, 0);
});

test("boundingBox is top-left then bottom-right, padded", () => {
  const box = boundingBox([{ lat: 50.0, lon: 14.4 }, { lat: 50.1, lon: 14.6 }], 1000).split(",").map(Number);
  const [top, left, bottom, right] = box;
  assert.ok(top > 50.1 && bottom < 50.0 && left < 14.4 && right > 14.6);
  assert.ok(Math.abs(top - 50.1 - 1000 / 111_320) < 1e-4);
  assert.equal(boundingBox([]), null);
});

test("vehicles on shown rides are 'mine', with distance to the boarding stop", () => {
  const stop = { id: "U463Z1P", lat: 50.066113, lon: 14.447584 };
  const ride = (tripId, route) => ({
    type: "ride",
    dep: { tripId, route, headsign: "Kotlářka", stopId: "U463Z1P", time: 1, delaySec: 60 },
    arr: {},
  });
  const itineraries = [
    { steps: [{ type: "walk" }, ride("t1", "7")] },
    { steps: [{ type: "walk" }, ride("t2", "7")] },
  ];
  const trips = tripsOfInterest(itineraries, new Map([[stop.id, stop]]));
  assert.equal(trips.get("t2").rank, 1);

  const vehicles = normalizeVehicles({
    features: [feature("t2", "7", "tram", 50.0661, 14.4609), feature("t1", "7", "tram", 50.0661, 14.4476), feature("other", "7", "tram", 50.08, 14.4)],
  });
  const { mine, others } = classifyVehicles(vehicles, trips);
  assert.deepEqual(mine.map((v) => v.tripId), ["t1", "t2"]); // sorted by card order
  assert.ok(mine[0].metersToStop < 20);
  assert.ok(mine[1].metersToStop > 900 && mine[1].metersToStop < 1000);
  assert.deepEqual(others.map((v) => v.tripId), ["other"]);
});
