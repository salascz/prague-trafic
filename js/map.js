// Map panel: the user's position, the journey's stops and the next boarding stop.
// Uses the vendored Leaflet (global `L`) with OpenStreetMap tiles.

let map = null;
let layer = null;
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
}

const label = (s) => `${s.name}${s.platform ? ` ${s.platform}` : ""}`;

/**
 * @param {{position?: {lat, lon, accuracy}, stops: Array, target?: object}} view
 */
export function updateMap({ position, stops, target }) {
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
  const points = [position, target].filter((p) => p?.lat != null);
  const fitKey = `${target?.id ?? ""}|${position ? "pos" : ""}`;
  if (fitKey !== lastFitKey) {
    lastFitKey = fitKey;
    if (points.length === 2) map.fitBounds(points.map((p) => [p.lat, p.lon]), { padding: [40, 40], maxZoom: 17 });
    else if (points.length === 1) map.setView([points[0].lat, points[0].lon], 16);
    else if (stops.length) map.fitBounds(stops.filter((s) => s.lat != null).map((s) => [s.lat, s.lon]), { padding: [30, 30] });
  }
}
