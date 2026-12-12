// Demo data: made-up departures shaped like real /v2/pid/departureboards responses,
// for the default journeys. Used when no API key is set or with ?demo in the URL.
// Stop IDs and positions are the real ones from the PID GTFS feed.

const STOPS = {
  U456Z301: { stop_name: "Praha-Radotín", stop_lat: 49.985874, stop_lon: 14.364065, platform_code: null },
  U458Z301: { stop_name: "Praha-Smíchov", stop_lat: 50.06131, stop_lon: 14.40813, platform_code: null },
  U458Z1P: { stop_name: "Smíchovské nádraží", stop_lat: 50.061462, stop_lon: 14.409273, platform_code: "A" },
  U458Z2P: { stop_name: "Smíchovské nádraží", stop_lat: 50.060932, stop_lon: 14.40922, platform_code: "B" },
  U1040Z3P: { stop_name: "Anděl", stop_lat: 50.071712, stop_lon: 14.404213, platform_code: "C" },
  U1040Z4P: { stop_name: "Anděl", stop_lat: 50.070976, stop_lon: 14.404552, platform_code: "D" },
};

// calls: [stopId, minutes after the trip's first listed call, train track or null]
const LINES = [
  { route: "S7", type: 2, headsign: "Praha hl.n.", every: 30, phase: 20, from: 225, speed: 900, calls: [["U456Z301", 0, "1"], ["U458Z301", 10, "5"]] },
  { route: "S7", type: 2, headsign: "Beroun", every: 30, phase: 24, from: 45, speed: 700, calls: [["U458Z301", 0, "6"], ["U456Z301", 9, "5"]] },
  { route: "12", type: 0, headsign: "Lehovec", every: 8, phase: 2, from: 200, speed: 280, calls: [["U458Z1P", 0], ["U1040Z3P", 4]] },
  { route: "20", type: 0, headsign: "Dědina", every: 8, phase: 6, from: 200, speed: 280, calls: [["U458Z1P", 0], ["U1040Z3P", 4]] },
  { route: "12", type: 0, headsign: "Sídliště Barrandov", every: 8, phase: 4, from: 10, speed: 280, calls: [["U1040Z4P", 0], ["U458Z2P", 4]] },
  { route: "20", type: 0, headsign: "Sídliště Modřany", every: 8, phase: 0, from: 10, speed: 280, calls: [["U1040Z4P", 0], ["U458Z2P", 4]] },
];

function delayFor(seed) {
  // Deterministic small delays: mostly 0-2 min, sometimes none known.
  const r = (seed * 9301 + 49297) % 233280;
  if (r % 11 === 0) return null;
  return [0, 0, 30, 60, 90, 120, 200][r % 7];
}

export function demoBoard(names, mode, now = Date.now()) {
  const wanted = new Set(names.map((n) => n.normalize("NFC")));
  const stopIds = Object.keys(STOPS).filter((id) => wanted.has(STOPS[id].stop_name));
  const dayStart = new Date(now);
  dayStart.setHours(0, 0, 0, 0);
  const departures = [];

  for (const line of LINES) {
    for (let start = line.phase; start < 24 * 60; start += line.every) {
      const base = dayStart.getTime() + start * 60_000;
      if (base < now - 60 * 60_000 || base > now + 150 * 60_000) continue;
      const tripId = `demo_${line.route}_${line.headsign}_${start}`;
      const delay = delayFor(start + line.phase * 7);
      line.calls.forEach(([stopId, offset, track], i) => {
        if (!stopIds.includes(stopId)) return;
        const isFirst = i === 0;
        const isLast = i === line.calls.length - 1;
        if (mode === "departures" && isLast) return;
        if (mode === "arrivals" && isFirst) return;
        const sched = base + offset * 60_000;
        const pred = sched + (delay ?? 0) * 1000;
        if (pred < now - 60_000 || pred > now + 150 * 60_000) return;
        const stamp = {
          scheduled: new Date(sched).toISOString(),
          predicted: delay == null ? null : new Date(pred).toISOString(),
        };
        departures.push({
          arrival_timestamp: stamp,
          departure_timestamp: stamp,
          delay: { is_available: delay != null, minutes: Math.floor((delay ?? 0) / 60), seconds: delay ?? 0 },
          route: { short_name: line.route, type: line.type },
          stop: { id: stopId, platform_code: track ?? STOPS[stopId].platform_code },
          trip: { id: tripId, headsign: line.headsign, is_canceled: false, is_at_stop: false },
        });
      });
    }
  }
  return {
    stops: stopIds.map((id) => ({ stop_id: id, ...STOPS[id] })),
    departures,
    infotexts: [],
  };
}

/**
 * Made-up vehicle positions (GeoJSON like /v2/public/vehiclepositions) for the demo trips:
 * approaching the first stop for up to 25 minutes, then moving between its stops.
 */
export function demoVehicles(now = Date.now()) {
  const dayStart = new Date(now);
  dayStart.setHours(0, 0, 0, 0);
  const features = [];
  const typeName = { 0: "tram", 2: "train" };
  for (const line of LINES) {
    for (let start = line.phase; start < 24 * 60; start += line.every) {
      const delay = delayFor(start + line.phase * 7) ?? 0;
      const base = dayStart.getTime() + start * 60_000 + delay * 1000;
      const calls = line.calls.map(([id, offset]) => ({ stop: STOPS[id], at: base + offset * 60_000 }));
      const first = calls[0];
      const last = calls.at(-1);
      if (now < first.at - 25 * 60_000 || now > last.at) continue;
      let lat;
      let lon;
      let bearing;
      if (now < first.at) {
        const meters = ((first.at - now) / 60_000) * line.speed;
        const rad = (line.from * Math.PI) / 180;
        lat = first.stop.stop_lat + (meters * Math.cos(rad)) / 111_320;
        lon = first.stop.stop_lon + (meters * Math.sin(rad)) / (111_320 * Math.cos((first.stop.stop_lat * Math.PI) / 180));
        bearing = (line.from + 180) % 360;
      } else {
        const f = (now - first.at) / (last.at - first.at);
        lat = first.stop.stop_lat + f * (last.stop.stop_lat - first.stop.stop_lat);
        lon = first.stop.stop_lon + f * (last.stop.stop_lon - first.stop.stop_lon);
        bearing = (Math.atan2(last.stop.stop_lon - first.stop.stop_lon, last.stop.stop_lat - first.stop.stop_lat) * 180) / Math.PI;
      }
      features.push({
        type: "Feature",
        geometry: { type: "Point", coordinates: [lon, lat] },
        properties: {
          gtfs_trip_id: `demo_${line.route}_${line.headsign}_${start}`,
          gtfs_route_short_name: line.route,
          route_type: typeName[line.type],
          bearing: (bearing + 360) % 360,
          vehicle_id: `demo-${line.route}-${start}`,
          state_position: "on_track",
        },
      });
    }
  }
  return { type: "FeatureCollection", features };
}

const DEMO_FLEET = {
  0: { vehicle_type: "Škoda 15T ForCity Alfa", operator: "Dopravní podnik hl. m. Prahy", is_wheelchair_accessible: true, is_air_conditioned: true, has_usb_chargers: false },
  2: { vehicle_type: "Škoda 471 CityElefant", operator: "České dráhy", is_wheelchair_accessible: true, is_air_conditioned: true, has_usb_chargers: true },
};

const hms = (ms) => new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Prague", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).format(new Date(ms));

/** Made-up details for a demo vehicle, shaped like /v2/public/vehiclepositions/{vehicleId}. */
export function demoVehicleDetail(vehicleId, now = Date.now()) {
  const feature = demoVehicles(now).features.find((f) => f.properties.vehicle_id === vehicleId);
  if (!feature) return null;
  const p = feature.properties;
  const line = LINES.find((l) => p.gtfs_trip_id.startsWith(`demo_${l.route}_${l.headsign}_`));
  const start = Number(p.gtfs_trip_id.split("_").at(-1));
  const delay = delayFor(start + line.phase * 7) ?? 0;
  const dayStart = new Date(now);
  dayStart.setHours(0, 0, 0, 0);
  const base = dayStart.getTime() + start * 60_000;
  const [lon, lat] = feature.geometry.coordinates;
  const first = STOPS[line.calls[0][0]];
  const before = base + delay * 1000 > now; // still approaching the first listed stop
  // One made-up stop before the first real one, so the panel has something behind it.
  const origin = { stop_name: "Předchozí zastávka", stop_lat: 2 * lat - first.stop_lat, stop_lon: 2 * lon - first.stop_lon };
  const calls = [[origin, -3], ...line.calls.map(([id, off]) => [STOPS[id], off])];
  const stopTimes = calls.map(([s, off], i) => {
    const sched = base + off * 60_000;
    return {
      type: "Feature",
      geometry: { type: "Point", coordinates: [s.stop_lon, s.stop_lat] },
      properties: {
        stop_name: s.stop_name,
        stop_sequence: i + 1,
        shape_dist_traveled: i,
        arrival_time: hms(sched),
        realtime_arrival_time: hms(sched + delay * 1000),
      },
    };
  });
  return {
    gtfs_trip_id: p.gtfs_trip_id,
    route_type: p.route_type,
    route_short_name: line.route,
    trip_headsign: line.headsign,
    geometry: feature.geometry,
    bearing: p.bearing,
    delay,
    state_position: "on_track",
    last_stop_sequence: before ? 1 : 2,
    shape_dist_traveled: before ? 0.5 : 1.5,
    origin_timestamp: new Date(now - 8000).toISOString(),
    stop_times: { type: "FeatureCollection", features: stopTimes },
    shapes: { type: "FeatureCollection", features: stopTimes.map((f) => ({ type: "Feature", geometry: f.geometry, properties: { shape_dist_traveled: f.properties.shape_dist_traveled } })) },
    vehicle_descriptor: { ...DEMO_FLEET[line.type], vehicle_registration_number: String(9200 + (start % 97)) },
  };
}
