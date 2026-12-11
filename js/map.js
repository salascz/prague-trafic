// Map panel: the user's position, the journey's stops and the next boarding stop.
// Uses the vendored Leaflet (global `L`) with OpenStreetMap tiles.

let map = null;
let layer = null;
let vehicleLayer = null;
let lastFitKey = "";

export function showMap(el) {
  if (map) {
    map.invalidateSize();
    return;
  }
  map = L.map(el, { zoomControl: false, attributionControl: true }).setView([50.0755, 14.4378], 13);
  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
  }).addTo(map);
  L.control.zoom({ position: "bottomright" }).addTo(map);
  layer = L.layerGroup().addTo(map);
  vehicleLayer = L.layerGroup().addTo(map);
}

const label = (s) => `${s.name}${s.platform ? ` ${s.platform}` : ""}`;

/**
 * @param {{position?: {lat, lon, accuracy}, stops: Array, target?: object, focus?: object}} view
 * `focus` (optional) is an extra point to include when the view is first fitted, e.g. your tram.
 */
export function updateMap({ position, stops, target, focus }) {
  if (!map) return;
  layer.clearLayers();

  for (const s of stops) {
    if (s.lat == null || s === target) continue;
    L.circleMarker([s.lat, s.lon], { radius: 5, color: "#9fb2cc", weight: 2, fillOpacity: 0.6 })
      .bindTooltip(label(s))
      .addTo(layer);
  }
  if (target?.lat != null) {
    L.circleMarker([target.lat, target.lon], { radius: 9, color: "#f2b134", weight: 3, fillOpacity: 0.9 })
      .bindTooltip(label(target), { permanent: true, direction: "top", className: "stop-label", offset: [0, -8] })
      .addTo(layer);
  }
  if (position) {
    if (position.accuracy && position.accuracy < 1000) {
      L.circle([position.lat, position.lon], { radius: position.accuracy, color: "#4da3ff", weight: 1, fillOpacity: 0.12 }).addTo(layer);
    }
    L.circleMarker([position.lat, position.lon], { radius: 7, color: "#fff", weight: 2, fillColor: "#4da3ff", fillOpacity: 1 }).addTo(layer);
    if (target?.lat != null) {
      L.polyline([[position.lat, position.lon], [target.lat, target.lon]], { color: "#f2b134", weight: 3, dashArray: "6 8" }).addTo(layer);
    }
  }

  // Refit only when what is shown changes, so the user can pan and zoom freely.
  const points = [position, target, focus].filter((p) => p?.lat != null);
  const fitKey = `${target?.id ?? ""}|${position ? "pos" : ""}|${focus ? "focus" : ""}`;
  if (fitKey !== lastFitKey) {
    lastFitKey = fitKey;
    if (points.length >= 2) map.fitBounds(points.map((p) => [p.lat, p.lon]), { padding: [40, 40], maxZoom: 17 });
    else if (points.length === 1) map.setView([points[0].lat, points[0].lon], 16);
    else if (stops.length) map.fitBounds(stops.filter((s) => s.lat != null).map((s) => [s.lat, s.lon]), { padding: [30, 30] });
  }
}

const escHtml = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

function vehicleIcon(v, mine) {
  const arrow =
    v.bearing == null ? "" : `<span class="veh-arrow" style="transform: rotate(${Math.round(v.bearing)}deg)"></span>`;
  return L.divIcon({
    className: "",
    html: `<div class="veh t${v.routeType}${mine ? " mine" : ""}">${arrow}<b>${escHtml(v.route)}</b></div>`,
    iconSize: null,
    iconAnchor: [mine ? 17 : 13, mine ? 12 : 9],
  });
}

const fmtDist = (m) => (m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m / 10) * 10} m`);

/**
 * Draw live vehicles. `mine` are the vehicles of rides on the cards (highlighted),
 * `others` the rest of the same lines (faded).
 */
export function updateVehicles({ mine = [], others = [] }) {
  if (!map) return;
  vehicleLayer.clearLayers();
  for (const v of others) {
    L.marker([v.lat, v.lon], { icon: vehicleIcon(v, false), interactive: false, zIndexOffset: -100 }).addTo(vehicleLayer);
  }
  for (const v of mine) {
    const where = v.metersToStop != null && v.trip.boardStop
      ? ` · ${fmtDist(v.metersToStop)} from ${escHtml(v.trip.boardStop.name)}${v.trip.boardStop.platform ? " " + escHtml(v.trip.boardStop.platform) : ""}`
      : "";
    L.marker([v.lat, v.lon], { icon: vehicleIcon(v, true), zIndexOffset: 1000 - v.trip.rank })
      .bindTooltip(`${escHtml(v.route)} → ${escHtml(v.trip.headsign)}${where} · card ${v.trip.rank + 1}`, { direction: "top", offset: [0, -12] })
      .addTo(vehicleLayer);
  }
}
