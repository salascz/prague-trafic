// Map panel: your position, the journey's stops, the next boarding stop, live vehicles
// and the route of a selected vehicle. Uses the vendored Leaflet (global `L`) and OSM tiles.

import { lineColor } from "./lines.js";

let map = null;
let stopLayer = null;
let routeLayer = null;
let vehicleLayer = null;
let lastFitKey = "";
let onVehicleClick = () => {};

const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

export function showMap(el, { onVehicle } = {}) {
  if (onVehicle) onVehicleClick = onVehicle;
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
  routeLayer = L.layerGroup().addTo(map);
  stopLayer = L.layerGroup().addTo(map);
  vehicleLayer = L.layerGroup().addTo(map);
}

export const mapReady = () => map != null;

const stopLabel = (s) => `${s.name}${s.platform ? ` ${s.platform}` : ""}`;

/**
 * Stops, your position and the boarding stop. `focus` (optional) is an extra point,
 * such as your tram, included when the view is first fitted.
 */
export function updateMap({ position, stops, target, focus }) {
  if (!map) return;
  stopLayer.clearLayers();

  for (const s of stops) {
    if (s.lat == null || s === target) continue;
    L.circleMarker([s.lat, s.lon], { radius: 5, color: "#64748b", weight: 2, fillColor: "#fff", fillOpacity: 1 })
      .bindTooltip(esc(stopLabel(s)))
      .addTo(stopLayer);
  }
  if (target?.lat != null) {
    L.circleMarker([target.lat, target.lon], { radius: 8, color: "#fff", weight: 3, fillColor: "#0f172a", fillOpacity: 1 })
      .bindTooltip(esc(stopLabel(target)), { permanent: true, direction: "top", className: "map-label", offset: [0, -8] })
      .addTo(stopLayer);
  }
  if (position) {
    if (position.accuracy && position.accuracy < 1000) {
      L.circle([position.lat, position.lon], { radius: position.accuracy, color: "#3b82f6", weight: 1, fillOpacity: 0.1 }).addTo(stopLayer);
    }
    if (target?.lat != null) {
      L.polyline(
        [
          [position.lat, position.lon],
          [target.lat, target.lon],
        ],
        { color: "#3b82f6", weight: 3, dashArray: "2 7", lineCap: "round" },
      ).addTo(stopLayer);
    }
    L.circleMarker([position.lat, position.lon], { radius: 7, color: "#fff", weight: 3, fillColor: "#3b82f6", fillOpacity: 1 }).addTo(stopLayer);
  }

  // Refit only when what is shown changes, so you can pan and zoom freely.
  const points = [position, target, focus].filter((p) => p?.lat != null);
  const fitKey = `${target?.id ?? ""}|${position ? "pos" : ""}|${focus ? "focus" : ""}`;
  if (fitKey !== lastFitKey) {
    lastFitKey = fitKey;
    if (points.length >= 2) map.fitBounds(points.map((p) => [p.lat, p.lon]), { padding: [48, 48], maxZoom: 17 });
    else if (points.length === 1) map.setView([points[0].lat, points[0].lon], 16);
    else if (stops.length) map.fitBounds(stops.filter((s) => s.lat != null).map((s) => [s.lat, s.lon]), { padding: [30, 30] });
  }
}

function vehicleIcon(v, kind) {
  const { bg, fg } = lineColor(v.routeType, v.route);
  const arrow = v.bearing == null ? "" : `<span class="veh-dir" style="transform: rotate(${Math.round(v.bearing)}deg)"><i></i></span>`;
  return L.divIcon({
    className: "veh-wrap",
    html: `<div class="veh veh-${kind}" style="--vbg:${bg};--vfg:${fg}">${arrow}<b>${esc(v.route)}</b></div>`,
    iconSize: [0, 0],
  });
}

/**
 * Live vehicles: `mine` (rides on the cards) stand out, `others` (same lines) are muted.
 * `selectedId` is the vehicle whose panel is open.
 */
export function updateVehicles({ mine = [], others = [] }, selectedId = null) {
  if (!map) return;
  vehicleLayer.clearLayers();
  const add = (v, kind, z) =>
    L.marker([v.lat, v.lon], { icon: vehicleIcon(v, kind), zIndexOffset: z, keyboard: false })
      .on("click", () => onVehicleClick(v))
      .addTo(vehicleLayer);
  for (const v of others) add(v, v.vehicleId === selectedId ? "selected" : "other", -100);
  for (const v of mine) add(v, v.vehicleId === selectedId ? "selected" : "mine", 1000 - (v.trip?.rank ?? 0));
}

/** Draw a vehicle's route: travelled part muted, the rest in the line colour, with next stops. */
export function showVehicleRoute(detail) {
  if (!map) return;
  routeLayer.clearLayers();
  if (!detail) return;
  const { bg } = lineColor(detail.routeType, detail.route);
  if (detail.shape.done.length > 1) L.polyline(detail.shape.done, { color: "#94a3b8", weight: 4, opacity: 0.7 }).addTo(routeLayer);
  if (detail.shape.todo.length > 1) L.polyline(detail.shape.todo, { color: bg, weight: 5, opacity: 0.9 }).addTo(routeLayer);
  for (const s of detail.nextStops) {
    if (!Number.isFinite(s.lat)) continue;
    L.circleMarker([s.lat, s.lon], { radius: 4, color: bg, weight: 2, fillColor: "#fff", fillOpacity: 1 })
      .bindTooltip(esc(s.name))
      .addTo(routeLayer);
  }
}

export function clearVehicleRoute() {
  routeLayer?.clearLayers();
}

export function panTo(lat, lon, zoom = 15) {
  if (map && Number.isFinite(lat)) map.setView([lat, lon], Math.max(map.getZoom(), zoom), { animate: true });
}
