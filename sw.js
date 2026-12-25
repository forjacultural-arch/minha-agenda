const CACHE_NAME = "minha-agenda-v7";
const APP_BASE = new URL("./", self.location.href);
const SHELL = [
  "./",
  "index.html",
  "app.css",
  "app.js",
  "manifest.webmanifest",
  "icons/icon-192.svg",
  "icons/icon-512.svg",
  "icons/icon-maskable.svg",
].map((path) => new URL(path, APP_BASE).href);

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET" || new URL(request.url).origin !== self.location.origin) return;
  event.respondWith(
    caches.match(request).then((cached) => cached || fetch(request).then((response) => {
      if (response.ok) caches.open(CACHE_NAME).then((cache) => cache.put(request, response.clone()));
      return response;
    }).catch(() => request.mode === "navigate" ? caches.match(APP_BASE.href) : Response.error())),
  );
});

self.addEventListener("push", (event) => {
  let payload = {};
  try { payload = event.data ? event.data.json() : {}; } catch (error) { console.error("Push recebido com conteúdo inválido.", error); }
  const notificationUrl = payload.url ? new URL(payload.url, APP_BASE).href : APP_BASE.href;
  event.waitUntil(self.registration.showNotification(payload.title || "Minha agenda", {
    body: payload.body || "Você tem um compromisso chegando.",
    icon: new URL("icons/icon-192.svg", APP_BASE).href,
    badge: new URL("icons/icon-192.svg", APP_BASE).href,
    tag: payload.tag || "minha-agenda-reminder",
    data: { url: notificationUrl },
  }));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const destination = new URL(event.notification.data?.url || APP_BASE.href, self.location.origin).href;
  event.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clients) => {
    const existing = clients.find((client) => client.url === destination);
    return existing ? existing.focus() : self.clients.openWindow(destination);
  }));
});
