/* Echo Tac Toe service worker: offline play.
 *
 * The ET_RELEASE line and the bundle entry in ASSETS are rewritten by build.mjs on
 * every build (keep the marker comments intact), so this file changes whenever the
 * code does and browsers install the new worker by themselves.
 *
 *  - install: precache the shell into `echo-tactoe-<RELEASE>`, then skipWaiting()
 *  - activate: delete older echo-tactoe-* caches, then clients.claim()
 *  - page loads: network first, cached shell when offline
 *  - other same-origin GETs: cache first, refreshed in the background
 */
const ET_RELEASE = "0.1.0+e953513d"; // ET-RELEASE: rewritten by build.mjs
const CACHE = `echo-tactoe-${ET_RELEASE}`;
const ASSETS = [
  "./",
  "./index.html",
  "./styles.css",
  "./manifest.webmanifest",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./build/echo-tactoe.e953513d.js", // ET-BUNDLE: rewritten by build.mjs
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      await (await caches.open(CACHE)).addAll(ASSETS);
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => k.startsWith("echo-tactoe-") && k !== CACHE).map((k) => caches.delete(k)));
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (req.mode === "navigate") {
    event.respondWith(
      (async () => {
        try {
          const fresh = await fetch(req);
          if (fresh.ok) (await caches.open(CACHE)).put(req, fresh.clone());
          return fresh;
        } catch {
          return (await caches.match(req)) ?? (await caches.match("./index.html")) ?? Response.error();
        }
      })(),
    );
    return;
  }

  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE);
      const hit = await cache.match(req);
      const refresh = fetch(req)
        .then((fresh) => {
          if (fresh.ok) cache.put(req, fresh.clone());
          return fresh;
        })
        .catch(() => null);
      return hit ?? (await refresh) ?? Response.error();
    })(),
  );
});
