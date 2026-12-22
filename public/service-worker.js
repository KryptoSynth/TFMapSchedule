"use strict";

const APP_SHELL_CACHE_NAME = "tf-map-schedule-shell-dev";
const SCHEDULE_DATA_CACHE_NAME = "tf-map-schedule-data";
const MAP_ASSETS_CACHE_NAME = "tf-map-schedule-maps-dev";
const SCHEDULE_DATA_URL = "./data.json";
const SCOPE_URL = new URL(self.registration.scope);
const DATA_URL = new URL(SCHEDULE_DATA_URL, SCOPE_URL);
const MAP_ASSETS_PREFIX = `${SCOPE_URL.pathname}assets/maps/`;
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

function isInScope(url) {
  return url.origin === SCOPE_URL.origin && url.pathname.startsWith(SCOPE_URL.pathname);
}

function respond(event, handler) {
  let backgroundTask;
  const responsePromise = handler((promise) => {
    backgroundTask = promise;
  });
  event.respondWith(responsePromise);
  event.waitUntil(responsePromise.then(() => backgroundTask, () => {}));
}

async function cacheIfOk(cache, request, response, clone = true) {
  if (!response.ok) return;
  await cache.put(request, clone ? response.clone() : response).catch(() => {});
}

async function cacheFirst(request, cacheName, { track, cacheOnMiss = false, fallbackUrl = null } = {}) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);
  if (cached) return cached;

  try {
    const response = await fetch(request);
    if (cacheOnMiss) track(cacheIfOk(cache, request, response));
    return response;
  } catch {
    const fallback = fallbackUrl ? await cache.match(fallbackUrl) : null;
    if (fallback) return fallback;
    throw new Error("Network unavailable and resource not cached.");
  }
}

async function scheduleDataResponse(request, track) {
  const cache = await caches.open(SCHEDULE_DATA_CACHE_NAME);

  if (request.cache === "no-store") {
    try {
      const response = await fetch(request);
      await cacheIfOk(cache, request, response);
      return response;
    } catch {
      const cached = await cache.match(request);
      if (cached) return cached;
      throw new Error("Network unavailable and schedule data not cached.");
    }
  }

  const cached = await cache.match(request);
  if (cached) {
    const revalidateRequest = new Request(request.url, {
      cache: "no-cache",
      credentials: "same-origin",
    });
    track(
      fetch(revalidateRequest)
        .then((response) => cacheIfOk(cache, request, response, false))
        .catch(() => {}),
    );
    return cached;
  }

  const response = await fetch(request);
  track(cacheIfOk(cache, request, response));
  return response;
}

async function ensureAppShell() {
  const hadCache = await caches.has(APP_SHELL_CACHE_NAME);
  const cache = await caches.open(APP_SHELL_CACHE_NAME);
  if (hadCache) {
    const matches = await Promise.all(APP_SHELL_URLS.map((url) => cache.match(url)));
    if (matches.every(Boolean)) return;
  }
  await cache.addAll(APP_SHELL_URLS.map((url) => new Request(url, { cache: "reload" })));
}

async function ensureScheduleData() {
  const cache = await caches.open(SCHEDULE_DATA_CACHE_NAME);
  if (await cache.match(SCHEDULE_DATA_URL)) return;
  await cache.add(new Request(SCHEDULE_DATA_URL, { cache: "reload" })).catch(() => {});
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    Promise.all([ensureAppShell(), ensureScheduleData()]).then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(
      keys.filter((key) => !ACTIVE_CACHES.has(key)).map((key) => caches.delete(key)),
    );
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const requestUrl = new URL(request.url);
  if (!isInScope(requestUrl)) return;

  if (requestUrl.pathname.startsWith(MAP_ASSETS_PREFIX)) {
    respond(event, (track) =>
      cacheFirst(request, MAP_ASSETS_CACHE_NAME, { track, cacheOnMiss: true }),
    );
    return;
  }

  if (requestUrl.pathname === DATA_URL.pathname && requestUrl.search === DATA_URL.search) {
    respond(event, (track) => scheduleDataResponse(request, track));
    return;
  }

  respond(event, () =>
    cacheFirst(request, APP_SHELL_CACHE_NAME, {
      fallbackUrl: request.mode === "navigate" ? "./index.html" : null,
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const parsedTarget = URL.parse(event.notification.data?.url || SCOPE_URL.href);
  const targetUrl = parsedTarget && isInScope(parsedTarget) ? parsedTarget : SCOPE_URL;

  event.waitUntil((async () => {
    const windowClients = await self.clients.matchAll({
      type: "window",
      includeUncontrolled: true,
    });

    for (const client of windowClients) {
      const clientUrl = URL.parse(client.url);
      if (!clientUrl || !isInScope(clientUrl)) continue;

      if (clientUrl.href === targetUrl.href) {
        await client.focus();
        return;
      }

      if (
        clientUrl.origin === targetUrl.origin &&
        clientUrl.pathname === targetUrl.pathname &&
        clientUrl.search === targetUrl.search
      ) {
        client.postMessage({ type: "navigate-hash", hash: targetUrl.hash });
        await client.focus();
        return;
      }

      const navigated = await client.navigate(targetUrl.href).catch(() => null);
      await (navigated ?? client).focus();
      return;
    }

    await self.clients.openWindow(targetUrl.href);
  })());
});