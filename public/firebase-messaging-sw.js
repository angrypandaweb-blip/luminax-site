// LuminaX – background worker.
// 1) Keeps a copy of the app on the phone so it opens with no signal.
// 2) Receives reminder notifications when the app is closed.

/* ---------- offline copy of the app ---------- */
const CACHE = "luminax-offline-v2";
const SHELL = [
  "/",
  "/index.html",
  "/firebase-adapter.js",
  "/manifest.json?v=3",
  "/lumina2-icon-192.png",
  "/lumina2-icon-512.png",
  "/lumina2-icon-maskable.png",
  "/lumina2-apple-touch.png",
  "/__/firebase/init.json",
];
// Files from other sites that the app needs to start (Firebase code and fonts).
const CDN_HOSTS = ["www.gstatic.com", "fonts.googleapis.com", "fonts.gstatic.com", "cdn.jsdelivr.net"];
// Live services: never cached, they handle being offline themselves.
const SKIP = /(^|\.)(firestore|identitytoolkit|securetoken|firebaseinstallations|fcmregistrations|firebaselogging|cloudfunctions)\.googleapis\.com$|\.cloudfunctions\.net$|\.run\.app$|^play\.google\.com$/;

self.addEventListener("install", (e) => {
  e.waitUntil(
    caches.open(CACHE)
      .then((c) => Promise.all(SHELL.map((u) => c.add(new Request(u, { cache: "reload" })).catch(() => {}))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith("luminax-offline-") && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

function timeout(ms) { return new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), ms)); }

// Fresh copy when the signal is good; the saved copy when it's missing or too slow.
async function networkFirst(req, fallbackUrl) {
  const cache = await caches.open(CACHE);
  const net = fetch(req).then((res) => {
    if (res && res.ok) cache.put(req, res.clone()).catch(() => {});
    return res;
  });
  try {
    return await Promise.race([net, timeout(navigator.onLine === false ? 1 : 10000)]);
  } catch (_) {
    const hit = (await cache.match(req, { ignoreSearch: true })) || (fallbackUrl && (await cache.match(fallbackUrl)));
    if (hit) return hit;
    return net; // nothing saved yet – keep waiting for the network
  }
}

// Saved copy straight away, refreshed in the background (for files that rarely change).
async function cacheFirst(req) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(req);
  const net = fetch(req).then((res) => {
    if (res && (res.ok || res.type === "opaque")) cache.put(req, res.clone()).catch(() => {});
    return res;
  }).catch(() => null);
  return hit || (await net) || Response.error();
}

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (!/^https?:$/.test(url.protocol) || SKIP.test(url.hostname)) return;
  const same = url.origin === self.location.origin;
  if (same && url.pathname.startsWith("/__/auth/")) return; // Google sign-in pages
  if (same && url.pathname === "/version.json") return; // always ask the server
  if (req.mode === "navigate") { e.respondWith(networkFirst(req, "/index.html")); return; }
  if (same) {
    if (/\.(png|jpg|jpeg|webp|svg|ico)$/i.test(url.pathname)) e.respondWith(cacheFirst(req));
    else e.respondWith(networkFirst(req));
    return;
  }
  if (CDN_HOSTS.includes(url.hostname)) e.respondWith(cacheFirst(req));
});

/* ---------- reminder notifications ---------- */
try {
  importScripts("/__/firebase/11.0.2/firebase-app-compat.js");
  importScripts("/__/firebase/11.0.2/firebase-messaging-compat.js");
  importScripts("/__/firebase/init.js");
  firebase.messaging();
} catch (e) {
  // No signal while the worker updates – notifications start again next time.
}
// Notifications sent with a "notification" payload are shown automatically.
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  e.waitUntil(clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
    for (const c of list) { if ("focus" in c) return c.focus(); }
    return clients.openWindow("/");
  }));
});
