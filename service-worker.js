"use strict";

const CACHE_NAME = "tf-map-schedule-v2";
const APP_SHELL_URLS = [
  "./",
  "./index.html",
  "./styles.css",
  "./app.js",
  "./data.json",
  "./favicon.svg",
  "./manifest.webmanifest",
];

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    await cache.addAll(APP_SHELL_URLS);
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(
      keys
        .filter((key) => key !== CACHE_NAME)
        .map((key) => caches.delete(key)),
    );
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const requestUrl = new URL(request.url);
  const scopeUrl = new URL(self.registration.scope);
  if (requestUrl.origin !== scopeUrl.origin || !requestUrl.pathname.startsWith(scopeUrl.pathname)) {
    return;
  }

  const isMapAsset = requestUrl.pathname.includes("/assets/maps/");

  if (isMapAsset) {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(request);
      if (cached) return cached;

      const response = await fetch(request);
      if (response.ok) {
        await cache.put(request, response.clone());
      }
      return response;
    })());
    return;
  }

  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    try {
      const response = await fetch(request);
      if (response.ok) {
        await cache.put(request, response.clone());
      }
      return response;
    } catch {
      const cached = await cache.match(request);
      if (cached) return cached;
      if (request.mode === "navigate") {
        const fallback = await cache.match("./index.html");
        if (fallback) return fallback;
      }
      throw new Error("Network unavailable and resource not cached.");
    }
  })());
});

self.addEventListener("notificationclick", (event) => {
  const scopeUrl = new URL(self.registration.scope);
  let targetUrl;

  try {
    targetUrl = new URL(
      event.notification.data?.url || scopeUrl.href,
    );
  } catch {
    targetUrl = scopeUrl;
  }

  if (
    targetUrl.origin !== scopeUrl.origin ||
    !targetUrl.pathname.startsWith(scopeUrl.pathname)
  ) {
    targetUrl = scopeUrl;
  }

  event.notification.close();

  event.waitUntil((async () => {
    const windowClients = await self.clients.matchAll({
      type: "window",
      includeUncontrolled: true,
    });

    for (const client of windowClients) {
      let clientUrl;

      try {
        clientUrl = new URL(client.url);
      } catch {
        continue;
      }

      if (
        clientUrl.origin !== scopeUrl.origin ||
        !clientUrl.pathname.startsWith(scopeUrl.pathname)
      ) {
        continue;
      }

      if (client.url === targetUrl.href) {
        await client.focus();
        return;
      }

      if (
        clientUrl.origin === targetUrl.origin &&
        clientUrl.pathname === targetUrl.pathname &&
        clientUrl.search === targetUrl.search
      ) {
        client.postMessage({
          type: "navigate-hash",
          hash: targetUrl.hash,
        });
        await client.focus();
        return;
      }

      try {
        const navigatedClient = await client.navigate(targetUrl.href);
        await (navigatedClient || client).focus();
      } catch {
        await client.focus();
      }

      return;
    }

    await self.clients.openWindow(targetUrl.href);
  })());
});