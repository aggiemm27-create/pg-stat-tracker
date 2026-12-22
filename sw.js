// Keeps the app's files on the phone so it opens with no signal.
// Firebase data syncing is handled separately by Firebase itself.
const CACHE = "pg-stats-v54";
const CORE = [
  "./", "./index.html", "./card.html", "./css/app.css", "./js/app.js", "./js/data.js", "./js/season.js", "./js/breakdown.js", "./js/article.js", "./js/firebase.js",
  "./manifest.webmanifest", "./icons/icon-192.png", "./icons/icon-512.png", "./icons/apple-touch-icon.png",
];
const CDN = ["www.gstatic.com", "fonts.googleapis.com", "fonts.gstatic.com"];
// Saved on the very first open too, so the app works offline right after setup
// (before, these were only saved on the second open).
const LIBS = [
  "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js",
  "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js",
  "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js",
  "https://fonts.googleapis.com/css2?family=Barlow+Condensed:wght@600;700&family=Source+Sans+3:wght@400;600;700&display=swap",
];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then(async (c) => {
    // cache: "reload" skips the browser's own short-term file cache, so a new version
    // never saves leftover copies of the old files.
    await c.addAll(CORE.map((u) => new Request(u, { cache: "reload" })));
    // Libraries must be saved; fonts are nice to have (system font is used offline otherwise).
    await Promise.all(LIBS.map((u) => c.add(u).catch((err) => { if (u.includes("firebasejs")) throw err; })));
  }).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  const sameOrigin = url.origin === self.location.origin;
  const cdn = CDN.includes(url.hostname) && (url.hostname !== "www.gstatic.com" || url.pathname.startsWith("/firebasejs/"));
  if (!sameOrigin && !cdn) return; // never touch Firebase's own data traffic

  if (cdn) {
    // Versioned library and font files: use the saved copy if there is one.
    e.respondWith(caches.match(req).then((hit) => hit || fetch(req).then((res) => {
      if (res.ok || res.type === "opaque") { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); }
      return res;
    })));
    return;
  }

  // App files: get the newest copy from GitHub when there's a signal (so updates show right away),
  // but never wait more than 2 seconds; with no or weak signal, use the saved copy.
  e.respondWith(caches.open(CACHE).then(async (c) => {
    const hit = await c.match(req, { ignoreSearch: true });
    // "no-cache": always check GitHub for a newer file (a quick check when nothing changed).
    const net = fetch(req.url, { cache: "no-cache", credentials: "same-origin" })
      .then((res) => { if (res.ok) c.put(req, res.clone()); return res; });
    if (!hit) return net;
    return Promise.race([net.catch(() => hit), new Promise((r) => setTimeout(() => r(hit), 2000))]);
  }));
});
