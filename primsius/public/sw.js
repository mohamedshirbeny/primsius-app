"use strict";

// The offline shell.
//
// The working data lives on the computer that runs Primsius, not in the phone.
// This worker keeps only the interface: the app page, its styles and scripts, the
// icons and the offline page. When the computer cannot be reached it answers with
// the offline page instead of a blank screen, and API calls fail loudly so the
// interface can say the server is unreachable.

const VERSION = "v2.20.0";
const CACHE = `primsius-shell-${VERSION}`;

const SHELL = [
  "/app.html",
  "/offline.html",
  "/offline.js",
  "/styles.css",
  "/app.css",
  "/office.css",
  "/board.css",
  "/pwa.js",
  "/app-shell.js",
  "/office.js",
  "/board.js",
  "/manifest.webmanifest",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/icon-512-maskable.png",
  "/icons/apple-touch-icon.png",
];

const OFFLINE_JSON = JSON.stringify({
  offline: true,
  error: "لا اتصال ببرنامج Primsius على حاسوبك. البيانات هناك، وليست في الهاتف.",
});

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((cache) => cache.addAll(SHELL))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (url.pathname.startsWith("/api/")) {
    event.respondWith(fetch(request).catch(() => new Response(OFFLINE_JSON, {
      status: 503,
      headers: { "Content-Type": "application/json; charset=utf-8", "X-Primsius-Offline": "1" },
    })));
    return;
  }

  if (request.mode === "navigate") {
    event.respondWith((async () => {
      try {
        const response = await fetch(request);
        if (response && response.ok) {
          const copy = response.clone();
          caches.open(CACHE).then((cache) => cache.put(request, copy)).catch(() => {});
        }
        return response;
      } catch {
        const cached = await caches.match(request);
        if (cached) return cached;
        const app = await caches.match("/app.html");
        if (app) return app;
        return (await caches.match("/offline.html")) || new Response("", { status: 503 });
      }
    })());
    return;
  }

  event.respondWith((async () => {
    const cached = await caches.match(request);
    if (cached) return cached;
    try {
      const response = await fetch(request);
      if (response && response.ok) {
        const copy = response.clone();
        caches.open(CACHE).then((cache) => cache.put(request, copy)).catch(() => {});
      }
      return response;
    } catch {
      return (await caches.match("/offline.html")) || new Response("", { status: 503 });
    }
  })());
});
