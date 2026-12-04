/* Haunt Transport service worker — offline-first with no-reinstall updates.
 *
 * The HAUNT_RELEASE line and the hashed bundle entry in CORE_ASSETS are
 * rewritten by build.mjs on every build (keep the marker comments intact).
 *
 * Strategy:
 *  - install: precache the app shell into `haunt-<RELEASE>`, then skipWaiting()
 *  - activate: delete older haunt-* caches, then clients.claim()
 *  - navigations (index.html): network-first, cache fallback when offline
 *  - same-origin GET assets: stale-while-revalidate
 *
 * Because index.html is network-first AND the JS bundle filename is
 * content-hashed, a new release takes effect on the next visit + reload —
 * the user never deletes/reinstalls anything. The page shows an
 * "update ready → reload" banner on controllerchange (see src/main.ts).
 */
const HAUNT_RELEASE = "0.3.0+2d03393c"; // HAUNT-RELEASE: rewritten by build.mjs
const CACHE = `haunt-${HAUNT_RELEASE}`;
const CORE_ASSETS = [
  "./",
  "./index.html",
  "./styles.css",
  "./manifest.webmanifest",
  "./vendor/qrcode.js",
  "./vendor/jsQR.js",
  "./fonts/creepster.ttf",
  "./fonts/cinzel-700.ttf",
  "./fonts/spacemono-400.ttf",
  "./build/haunt-bundle.2d03393c.js", // HAUNT-BUNDLE: rewritten by build.mjs
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      await cache.addAll(CORE_ASSETS);
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => k.startsWith("haunt-") && k !== CACHE).map((k) => caches.delete(k)));
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  let url;
  try {
    url = new URL(req.url);
  } catch {
    return;
  }
  if (url.origin !== self.location.origin) return; // camera libs, fonts: none — nothing cross-origin to handle

  if (req.mode === "navigate") {
    // Fresh shell when reachable; cached shell when truly offline.
    event.respondWith(
      (async () => {
        try {
          const fresh = await fetch(req);
          const cache = await caches.open(CACHE);
          cache.put(req, fresh.clone());
          return fresh;
        } catch {
          const cached = await caches.match(req);
          if (cached) return cached;
          return caches.match("./index.html");
        }
      })(),
    );
    return;
  }

  // Versioned assets: serve instantly, refresh quietly in the background.
  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE);
      const hit = await cache.match(req);
      const refresh = fetch(req)
        .then((fresh) => {
          if (fresh && fresh.ok) cache.put(req, fresh.clone());
          return fresh;
        })
        .catch(() => null);
      if (hit) return hit;
      const fresh = await refresh;
      if (fresh) return fresh;
      throw new Error("haunt: offline and asset not cached");
    })(),
  );
});
