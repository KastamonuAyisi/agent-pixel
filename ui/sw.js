/* Agent Pixel service worker — app shell cached, live data always from network. */
const CACHE = "agent-pixel-0.3.0";
const STATIC = [
  "/",
  "/manifest.webmanifest",
  "/icon-192.png",
  "/icon-512.png",
  "/icon-maskable-512.png",
  "/apple-touch-icon.png",
];
const OFFLINE = '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Agent Pixel</title><body style="margin:0;background:#060918;color:#e7ecff;font-family:monospace;padding:24px">Agent Pixel cannot reach the panel server right now. It will refresh automatically when the connection returns.</body></html>';

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((cache) => Promise.allSettled(
        STATIC.map((u) => cache.add(new Request(u, { cache: "reload" })))
      ))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  // Live API calls always go to the network and are never cached.
  if (url.pathname === "/api" || url.pathname.startsWith("/api/")) return;

  if (req.mode === "navigate" || url.pathname === "/" || url.pathname === "/index.html") {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then((cache) => cache.put("/", copy));
          }
          return res;
        })
        .catch(() => caches.match("/").then((hit) => hit || new Response(OFFLINE, {
          status: 503,
          headers: { "Content-Type": "text/html; charset=utf-8" },
        })))
    );
    return;
  }

  // Other same-origin assets (icons, manifest): stale-while-revalidate so a
  // release updates the cached copy without ever blocking on the network.
  const network = fetch(req).then((res) => {
    if (res && res.ok) {
      const copy = res.clone();
      caches.open(CACHE).then((cache) => cache.put(req, copy)).catch(() => {});
    }
    return res;
  });
  event.waitUntil(network.catch(() => {}));
  event.respondWith((async () => {
    const hit = await caches.match(req);
    if (hit) return hit;
    try {
      const res = await network;
      if (res) return res;
    } catch {
      // fall through to the offline response
    }
    return new Response("", { status: 503 });
  })());
});
