/* Ouija Template service worker: offline use.
 * The TP_RELEASE line and the bundle entry in ASSETS are rewritten by build.mjs
 * on every build (keep the marker comments intact).
 */
const TP_RELEASE = "0.1.0+2f868d21"; // TP-RELEASE: rewritten by build.mjs
const CACHE = `template-${TP_RELEASE}`;
const ASSETS = [
  "./",
  "./index.html",
  "./styles.css",
  "./manifest.webmanifest",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./build/template.2f868d21.js", // TP-BUNDLE: rewritten by build.mjs
];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k.startsWith("template-") && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()),
  );
});
self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  event.respondWith(
    event.request.mode === "navigate"
      ? fetch(event.request).catch(() => caches.match("./index.html"))
      : caches.match(event.request).then((hit) => hit || fetch(event.request)),
  );
});
