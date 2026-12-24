// Service worker: keeps the app shell available offline and fast to open.
// Departure data (api.golemio.cz) and map tiles always go to the network.
// Bump VERSION on every release so phones pick up the new files.

const VERSION = "v11";
const CACHE = `odjezdy-${VERSION}`;
const SHELL = [
  "./",
  "index.html",
  "css/app.css",
  "js/app.js",
  "js/api.js",
  "js/config.js",
  "js/demo.js",
  "js/geo.js",
  "js/map.js",
  "js/planner.js",
  "js/vehicles.js",
  "js/icons.js",
  "js/lines.js",
  "js/editor.js",
  "js/stops.js",
  "js/i18n.js",
  "manifest.webmanifest",
  "icons/icon-192.png",
  "icons/apple-touch-icon.png",
  "vendor/leaflet/leaflet.js",
  "vendor/leaflet/leaflet.css",
];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== "GET" || url.origin !== self.location.origin) return;
  // Network first, so a new release shows up at once when online; cache when offline.
  event.respondWith(
    fetch(event.request)
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(event.request, copy));
        }
        return res;
      })
      .catch(() => caches.match(event.request, { ignoreSearch: true })),
  );
});
