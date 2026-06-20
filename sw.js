/* Service worker: makes lulu installable + offline.
 * - App shell is precached so the app opens with no network.
 * - Map tiles are cached as you view them ("auto-cache as you walk"),
 *   capped so storage stays small. Revisited areas then work offline.
 */
const SHELL = "lulu-shell-v3";
const TILES = "lulu-tiles-v1";
const TILE_CAP = 4000; // ~ a few hundred MB max; old tiles evicted first

const SHELL_FILES = [
  "./", "./index.html", "./style.css", "./app.js", "./gcj02.js",
  "./manifest.webmanifest",
  "./data/cities/110000.json", "./data/cities/120000.json",
  "./vendor/leaflet.js", "./vendor/leaflet.css",
  "./vendor/images/marker-icon.png", "./vendor/images/marker-icon-2x.png",
  "./vendor/images/marker-shadow.png", "./vendor/images/layers.png",
  "./vendor/images/layers-2x.png",
  "./icons/icon-180.png", "./icons/icon-192.png",
  "./icons/icon-512.png", "./icons/icon-512-maskable.png",
];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(SHELL).then((c) => c.addAll(SHELL_FILES)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(
    keys.filter((k) => k !== SHELL && k !== TILES).map((k) => caches.delete(k))
  )).then(() => self.clients.claim()));
});

const isTile = (url) =>
  url.hostname.endsWith("tile.openstreetmap.org") || url.hostname.endsWith("basemaps.cartocdn.com");

async function trimTiles() {
  const c = await caches.open(TILES);
  const keys = await c.keys();
  if (keys.length <= TILE_CAP) return;
  for (let i = 0; i < keys.length - TILE_CAP; i++) await c.delete(keys[i]);
}

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);

  // Map tiles: cache-first, fill cache on miss.
  if (isTile(url)) {
    e.respondWith((async () => {
      const c = await caches.open(TILES);
      const hit = await c.match(req);
      if (hit) return hit;
      try {
        const res = await fetch(req);
        c.put(req, res.clone()); trimTiles();
        return res;
      } catch {
        return hit || Response.error();
      }
    })());
    return;
  }

  // Same-origin app: network-first so updates arrive whenever you're online,
  // falling back to the cached copy (and cached index.html) when offline.
  if (url.origin === location.origin) {
    e.respondWith((async () => {
      try {
        const res = await fetch(req);
        const c = await caches.open(SHELL);
        c.put(req, res.clone());
        return res;
      } catch {
        const cached = await caches.match(req);
        if (cached) return cached;
        if (req.mode === "navigate") return caches.match("./index.html");
        return Response.error();
      }
    })());
  }
});
