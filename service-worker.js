"use strict";

const APP_SHELL_CACHE_NAME = "tf-map-schedule-shell-v5";
const SCHEDULE_DATA_CACHE_NAME = "tf-map-schedule-data-v1";
const MAP_ASSETS_CACHE_NAME = "tf-map-schedule-maps-v1";
const SCHEDULE_DATA_URL = "./data.json";
const ACTIVE_CACHES = new Set([
  APP_SHELL_CACHE_NAME,
  SCHEDULE_DATA_CACHE_NAME,
  MAP_ASSETS_CACHE_NAME,
]);
const APP_SHELL_URLS = [
  "./",
  "./index.html",
  "./styles.css",
  "./assets/fonts/saira-normal.woff2",
  "./assets/fonts/saira-italic.woff2",
  "./js/constants.js",
  "./js/storage.js",
  "./js/schedule.js",
  "./js/clock.js",
  "./js/artwork.js",
  "./js/notifications.js",
  "./js/views/dom.js",
  "./js/views/mode.js",
  "./js/views/overview.js",
  "./js/settings.js",
  "./js/main.js",
  "./favicon.svg",
  "./manifest.webmanifest",
];

function isInScope(url, scopeUrl) {
  return url.origin === scopeUrl.origin && url.pathname.startsWith(scopeUrl.pathname);
}

function respondWithCache(
  event,
  cacheName,
  { staleWhileRevalidate = false, networkFirst = false, cacheOnMiss = true } = {},
) {
  const { request } = event;
  let backgroundTask;

  const responsePromise = (async () => {
    const cache = await caches.open(cacheName);
    const saveToCache = (response, clone = true) => {
      if (!response.ok) return undefined;
      return cache.put(request, clone ? response.clone() : response).catch(() => {});
    };

    let cached = null;
    if (!networkFirst) {
      cached = await cache.match(request);
      if (cached) {
        if (staleWhileRevalidate) {
          const revalidateRequest = request.mode === "navigate"
            ? new Request(request.url, { cache: "no-cache", credentials: "same-origin" })
            : new Request(request, { cache: "no-cache" });
          backgroundTask = fetch(revalidateRequest)
            .then((response) => saveToCache(response, false))
            .catch(() => {});
        }
        return cached;
      }
    }

    try {
      const response = await fetch(request);
      if (networkFirst) {
        await saveToCache(response);
      } else if (cacheOnMiss) {
        backgroundTask = saveToCache(response);
      }
      return response;
    } catch {
      if (networkFirst) {
        cached = await cache.match(request);
        if (cached) return cached;
      }
      if (request.mode === "navigate" && cacheName === APP_SHELL_CACHE_NAME) {
        const fallback = await cache.match("./index.html");
        if (fallback) return fallback;
      }
      throw new Error("Network unavailable and resource not cached.");
    }
  })();

  event.respondWith(responsePromise);
  event.waitUntil(responsePromise.then(() => backgroundTask, () => {}));
}

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const [shellCache, dataCache] = await Promise.all([
      caches.open(APP_SHELL_CACHE_NAME),
      caches.open(SCHEDULE_DATA_CACHE_NAME),
    ]);
    await shellCache.addAll(
      APP_SHELL_URLS.map((url) => new Request(url, { cache: "reload" })),
    );
    if (!(await dataCache.match(SCHEDULE_DATA_URL))) {
      await dataCache.add(new Request(SCHEDULE_DATA_URL, { cache: "reload" })).catch(() => {});
    }
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(
      keys
        .filter((key) => !ACTIVE_CACHES.has(key))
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
  if (!isInScope(requestUrl, scopeUrl)) return;

  const isMapAsset = requestUrl.pathname.includes("/assets/maps/");
  if (isMapAsset) {
    respondWithCache(event, MAP_ASSETS_CACHE_NAME);
    return;
  }

  const dataUrl = new URL(SCHEDULE_DATA_URL, self.registration.scope);
  const isScheduleData =
    requestUrl.pathname === dataUrl.pathname && requestUrl.search === dataUrl.search;
  if (isScheduleData) {
    respondWithCache(event, SCHEDULE_DATA_CACHE_NAME, {
      staleWhileRevalidate: true,
      networkFirst: request.cache === "no-store",
    });
    return;
  }

  respondWithCache(event, APP_SHELL_CACHE_NAME, {
    cacheOnMiss: false,
  });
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

  if (!isInScope(targetUrl, scopeUrl)) {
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

      if (!isInScope(clientUrl, scopeUrl)) {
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