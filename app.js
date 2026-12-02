const MAPS_BY_ID = new Map(SCHEDULE_DATA.maps.map((map) => [map.id, map]));
const LAST_UPDATED = SCHEDULE_DATA.lastUpdated;
const GAME_VERSION = SCHEDULE_DATA.gameVersion;
const STORAGE_KEY = "the-finals-map-rotation:v1";
const MIN_DURATION_MS = 60_000;
const MAX_DURATION_MS = 180 * 60_000;
const TIME_API_URL = "https://utctime.app/api/now";
const CLOCK_SYNC_INTERVAL_MS = 60 * 60_000;
const CLOCK_SYNC_SAMPLE_COUNT = 3;
const CLOCK_SYNC_TIMEOUT_MS = 8_000;

let serviceWorkerRegistrationPromise;
let synchronizedClock = null;
let clockSyncPromise = null;
let clockSyncFailed = false;

function getServiceWorkerRegistration() {
  if (!("serviceWorker" in navigator)) {
    return Promise.reject(new Error("Service workers are not supported."));
  }

  if (!serviceWorkerRegistrationPromise) {
    serviceWorkerRegistrationPromise = navigator.serviceWorker
      .register("./service-worker.js")
      .then(() => navigator.serviceWorker.ready)
      .catch((error) => {
        serviceWorkerRegistrationPromise = null;
        throw error;
      });
  }

  return serviceWorkerRegistrationPromise;
}

// The worker's default scope is its containing directory, including on
// GitHub Pages project sites such as /repository-name/.
void getServiceWorkerRegistration().catch(() => { });

const lastUpdatedElement = document.querySelector("[data-last-updated]");
const clockStatusElement = document.querySelector("[data-clock-status]");

if (lastUpdatedElement) {
  lastUpdatedElement.textContent = `Last updated: ${LAST_UPDATED} · Game version: ${GAME_VERSION} ·`;
}

function getCurrentTime() {
  if (!synchronizedClock) return Date.now();

  return synchronizedClock.epochMs
    + (performance.now() - synchronizedClock.performanceMs);
}

function updateClockStatus() {
  if (!clockStatusElement) return;

  clockStatusElement.textContent = !synchronizedClock
    ? "Clock: device fallback"
    : clockSyncFailed
      ? "Clock: internet UTC (last successful sync)"
      : "Clock: internet UTC";
}

async function fetchClockSample(sampleIndex) {
  const requestStarted = performance.now();
  const controller = new AbortController();
  const timeoutId = window.setTimeout(
    () => controller.abort(),
    CLOCK_SYNC_TIMEOUT_MS,
  );

  try {
    const url = new URL(TIME_API_URL);
    url.searchParams.set(
      "_",
      `${Math.floor(requestStarted)}-${sampleIndex}`,
    );

    const response = await fetch(url, {
      cache: "no-store",
      headers: { Accept: "application/json" },
      signal: controller.signal,
    });

    if (!response.ok) {
      throw new Error(`Time API returned HTTP ${response.status}.`);
    }

    const data = await response.json();
    const responseReceived = performance.now();
    const serverTimeMs = Number(data.unix_ms);

    if (!Number.isFinite(serverTimeMs) || serverTimeMs <= 0) {
      throw new Error("Time API returned an invalid timestamp.");
    }

    const roundTripMs = responseReceived - requestStarted;

    return {
      epochMs: serverTimeMs,
      performanceMs: requestStarted + roundTripMs / 2,
      roundTripMs,
    };
  } finally {
    window.clearTimeout(timeoutId);
  }
}

async function synchronizeClock({ force = false } = {}) {
  if (clockSyncPromise) return clockSyncPromise;

  if (
    !force &&
    synchronizedClock &&
    performance.now() - synchronizedClock.performanceMs < CLOCK_SYNC_INTERVAL_MS
  ) {
    return true;
  }

  clockSyncPromise = (async () => {
    try {
      const results = await Promise.allSettled(
        Array.from(
          { length: CLOCK_SYNC_SAMPLE_COUNT },
          (_, index) => fetchClockSample(index),
        ),
      );

      const samples = results
        .filter((result) => result.status === "fulfilled")
        .map((result) => result.value);

      if (samples.length === 0) {
        const failure = results.find(
          (result) => result.status === "rejected",
        );
        throw failure?.reason ?? new Error("No valid clock samples received.");
      }

      // The lowest-latency sample provides the least network uncertainty.
      const bestSample = samples.reduce((best, sample) =>
        sample.roundTripMs < best.roundTripMs ? sample : best,
      );

      const isInitialSync = synchronizedClock === null;

      synchronizedClock = {
        epochMs: bestSample.epochMs,
        performanceMs: bestSample.performanceMs,
      };

      clockSyncFailed = false;
      updateClockStatus();

      const now = getCurrentTime();

      for (const runtime of runtimesByPanelId.values()) {
        const correctedSlot = getRotation(runtime, now).slot;

        // Establish the initial baseline and suppress false notifications
        // if a later clock correction moves backward across a rotation.
        if (isInitialSync || correctedSlot < runtime.lastNotificationSlot) {
          runtime.lastNotificationSlot = correctedSlot;
        }
      }

      if (activeRuntime) renderModeRotation(activeRuntime, now);

      return true;
    } catch (error) {
      clockSyncFailed = true;
      updateClockStatus();
      console.warn("Internet clock synchronization failed:", error);
      return false;
    }
  })().finally(() => {
    clockSyncPromise = null;
  });

  return clockSyncPromise;
}

const MODES = SCHEDULE_DATA.modes.map((spec) => ({
  id: spec.id,
  panelId: spec.panelId,
  name: spec.name,
  navLabel: spec.navLabel || spec.name,
  defaultDurationMs: spec.defaultDurationMin * 60_000,
  defaultAnchorMs: spec.defaultAnchorMs,
  defaultMapIndex: spec.defaultMapIndex ?? 0,
  hasCounters: Boolean(spec.hasCounters),
  maps: spec.mapIds.map((id) => MAPS_BY_ID.get(id)).filter(Boolean),
}));

const modeNav = document.querySelector("[data-mode-nav]");
const modePanelsContainer = document.querySelector("[data-mode-panels]");
let modePanels = [];
let modeLinks = [];
const runtimesByPanelId = new Map();
let activeRuntime = null;

function getSelectedPanelId() {
  const hashId = window.location.hash.slice(1);
  return runtimesByPanelId.has(hashId) ? hashId : MODES[0]?.panelId;
}

function readStorage(key) {
  try {
    return JSON.parse(localStorage.getItem(key));
  } catch {
    return null;
  }
}

function writeStorage(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

function makeDefaultRotation(mode) {
  return {
    anchorMs: mode.defaultAnchorMs,
    startingMapIndex: mode.defaultMapIndex,
    durationMs: mode.defaultDurationMs,
  };
}

function parseRotation(rotation, mode) {
  const durationMs = Number(rotation?.durationMs);
  const anchorMs = Number(rotation?.anchorMs);
  const startingMapIndex = Number(rotation?.startingMapIndex);

  if (
    !Number.isFinite(anchorMs) ||
    !Number.isFinite(durationMs) || durationMs < MIN_DURATION_MS || durationMs > MAX_DURATION_MS ||
    !Number.isInteger(startingMapIndex) || startingMapIndex < 0 || startingMapIndex >= mode.maps.length
  ) {
    return null;
  }

  return { anchorMs, startingMapIndex, durationMs };
}

function readModeRotation(mode) {
  const saved = readStorage(`${STORAGE_KEY}:${mode.id}`);
  if (saved?.version === 1) {
    const parsed = parseRotation(saved.rotation, mode);
    if (parsed) return parsed;
  }

  return makeDefaultRotation(mode);
}

function saveModeRotation(runtime) {
  const saved = writeStorage(`${STORAGE_KEY}:${runtime.mode.id}`, {
    version: 1,
    rotation: runtime.rotation,
  });
  if (!saved) setStatus(runtime, "This browser could not save rotation settings.");
  return saved;
}

function makeDefaultCounts(mode) {
  return Object.fromEntries(mode.maps.map(({ id }) => [id, 0]));
}

function readModeCounts(mode) {
  const saved = readStorage(`${STORAGE_KEY}:counts:${mode.id}`);
  if (saved?.version !== 1) return makeDefaultCounts(mode);
  return Object.fromEntries(mode.maps.map(({ id }) => {
    const value = Number(saved?.counts?.[id]);
    return [id, Number.isSafeInteger(value) && value >= 0 ? value : 0];
  }));
}

function readModeNotifications(mode) {
  const saved = readStorage(`${STORAGE_KEY}:notifications:${mode.id}`);
  if (saved?.version !== 1 || !Array.isArray(saved.mapIds)) return new Set();

  const validIds = new Set(mode.maps.map(({ id }) => id));
  return new Set(saved.mapIds.filter((id) => validIds.has(id)));
}

function saveModeNotifications(runtime) {
  return writeStorage(`${STORAGE_KEY}:notifications:${runtime.mode.id}`, {
    version: 1,
    mapIds: [...runtime.notificationMapIds],
  });
}

function saveModeCounts(runtime) {
  const saved = writeStorage(`${STORAGE_KEY}:counts:${runtime.mode.id}`, {
    version: 1,
    counts: runtime.counts,
  });
  if (!saved) setStatus(runtime, "This browser could not save session data.");
  return saved;
}

function setStatus(runtime, message = "") {
  if (runtime.elements.status) runtime.elements.status.textContent = message;
}

function makeNotificationButton(map) {
  const button = document.createElement("button");
  button.className = "notification-button";
  button.type = "button";
  button.dataset.action = "toggle-notification";
  button.dataset.mapId = map.id;

  const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  icon.setAttribute("viewBox", "0 0 24 24");
  icon.setAttribute("width", "19");
  icon.setAttribute("height", "19");
  icon.setAttribute("fill", "none");
  icon.setAttribute("stroke", "currentColor");
  icon.setAttribute("stroke-width", "2");
  icon.setAttribute("stroke-linecap", "round");
  icon.setAttribute("stroke-linejoin", "round");
  icon.setAttribute("aria-hidden", "true");

  const bell = document.createElementNS("http://www.w3.org/2000/svg", "path");
  bell.setAttribute("d", "M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9");

  const clapper = document.createElementNS("http://www.w3.org/2000/svg", "path");
  clapper.setAttribute("d", "M10 21h4");

  icon.append(bell, clapper);
  button.append(icon);

  syncNotificationButton(button, map, false);
  return button;
}

function syncNotificationButton(button, map, enabled) {
  button.setAttribute("aria-pressed", String(enabled));
  button.setAttribute(
    "aria-label",
    `${enabled ? "Disable" : "Enable"} notifications for ${map.name}`,
  );
  button.title = enabled
    ? `Notifications enabled for ${map.name}`
    : `Notify when ${map.name} becomes active`;
}

async function toggleMapNotification(runtime, map, button) {
  if (runtime.notificationMapIds.has(map.id)) {
    runtime.notificationMapIds.delete(map.id);
    syncNotificationButton(button, map, false);

    if (!saveModeNotifications(runtime)) {
      setStatus(runtime, "Notifications disabled, but this browser could not save the preference.");
    } else {
      setStatus(runtime, `${map.name} notifications disabled.`);
    }
    return;
  }

  if (!("Notification" in window)) {
    setStatus(runtime, "The Notification API is not supported by this browser.");
    return;
  }

  if (!("serviceWorker" in navigator)) {
    setStatus(runtime, "Service-worker notifications are not supported by this browser.");
    return;
  }

  button.disabled = true;

  try {
    let permission = window.Notification.permission;

    if (permission === "default") {
      permission = await window.Notification.requestPermission();
    }

    if (permission !== "granted") {
      setStatus(
        runtime,
        permission === "denied"
          ? "Notifications are blocked. Allow them in your browser's site settings."
          : "Notification permission was not granted.",
      );
      return;
    }

    const registration = await getServiceWorkerRegistration();
    if (!registration.showNotification) {
      throw new Error("Service-worker notifications are unavailable.");
    }

    runtime.notificationMapIds.add(map.id);
    syncNotificationButton(button, map, true);

    if (!saveModeNotifications(runtime)) {
      setStatus(runtime, "Notifications enabled, but this browser could not save the preference.");
    } else {
      setStatus(runtime, `Notifications enabled for ${map.name}.`);
    }
  } catch {
    setStatus(runtime, "Could not enable service-worker notifications. Check site permissions and reload.");
  } finally {
    button.disabled = false;
  }
}

async function notifyMapActive(runtime, map) {
  if (!runtime.notificationMapIds.has(map.id)) return;
  if (!("Notification" in window) || window.Notification.permission !== "granted") return;

  try {
    const registration = await getServiceWorkerRegistration();
    const rotation = getRotation(runtime);

    await registration.showNotification("THE FINALS map rotation", {
      body: `${map.name} is now active in ${runtime.mode.name}.`,
      icon: new URL("./favicon.svg", registration.scope).href,
      tag: `the-finals-${runtime.mode.id}-${rotation.slot}`,
      data: {
        url: new URL(`#${runtime.mode.panelId}`, registration.scope).href,
      },
    });
  } catch {
    setStatus(runtime, "Could not display the browser notification.");
  }
}

function checkRotationNotifications(runtime, now = getCurrentTime()) {
  const rotation = getRotation(runtime, now);

  if (rotation.slot === runtime.lastNotificationSlot) return;

  runtime.lastNotificationSlot = rotation.slot;
  notifyMapActive(runtime, runtime.mode.maps[rotation.currentIndex]);
}

function positiveModulo(value, length) {
  return ((value % length) + length) % length;
}

function getRotation(runtime, now = getCurrentTime()) {
  const { anchorMs, startingMapIndex, durationMs } = runtime.rotation;
  const elapsedMs = now - anchorMs;
  const slot = Math.floor(elapsedMs / durationMs);
  const elapsedInSlotMs = positiveModulo(elapsedMs, durationMs);
  const remainingMs = durationMs - elapsedInSlotMs;
  const currentIndex = positiveModulo(startingMapIndex + slot, runtime.mode.maps.length);

  return {
    currentIndex,
    slot,
    remainingMs,
    durationMs,
    progress: (elapsedInSlotMs / durationMs) * 100,
  };
}

function formatCountdown(milliseconds) {
  const totalSeconds = Math.max(0, Math.ceil(milliseconds / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const two = (value) => String(value).padStart(2, "0");

  return hours > 0 ? `${hours}:${two(minutes)}:${two(seconds)}` : `${two(minutes)}:${two(seconds)}`;
}

function setHeroImageSource(image, map) {
  const basePath = `./assets/maps/${map.id}`;
  image.previousElementSibling.srcset = `${basePath}.jxl`;
  image.dataset.source = map.id;
  image.src = `${basePath}.webp`;
}

function loadAndDecodeHeroImage(image, map) {
  const loaded = new Promise((resolve, reject) => {
    image.addEventListener("load", resolve, { once: true });
    image.addEventListener("error", reject, { once: true });
  });
  setHeroImageSource(image, map);
  return loaded.then(() => image.decode().catch(() => { }));
}

function makeCountButton(action, symbol, label, mapId) {
  const button = document.createElement("button");
  button.className = "count-button";
  button.type = "button";
  button.textContent = symbol;
  button.setAttribute("aria-label", label);
  button.dataset.action = action;
  button.dataset.mapId = mapId;
  return button;
}

function createMapCard(map, hasCounters) {
  const card = document.createElement("article");
  card.className = "map-card";
  if (map.color) card.style.setProperty("--map-color", map.color);

  const thumbnail = document.createElement("span");
  thumbnail.className = "map-thumbnail";

  const picture = document.createElement("picture");
  const jxlSource = document.createElement("source");
  jxlSource.type = "image/jxl";
  jxlSource.srcset = `./assets/maps/${map.id}-thumb.jxl`;

  const image = document.createElement("img");
  image.src = `./assets/maps/${map.id}-thumb.webp`;
  image.alt = "";
  image.loading = "lazy";
  image.decoding = "async";
  image.fetchPriority = "low";
  image.addEventListener("error", () => image.remove(), { once: true });
  const revealDecodedImage = () => {
    image.decode().then(() => image.classList.add("is-loaded")).catch(() => { });
  };
  image.addEventListener("load", revealDecodedImage, { once: true });
  picture.append(jxlSource, image);
  thumbnail.append(picture);
  if (image.complete && image.naturalWidth > 0) revealDecodedImage();

  const stateLabel = document.createElement("span");
  stateLabel.className = "map-state";
  stateLabel.hidden = true;

  const name = document.createElement("h3");
  name.className = "map-name";
  name.textContent = map.name;

  const nameLine = document.createElement("div");
  nameLine.className = "map-name-line";
  const notificationButton = makeNotificationButton(map);
  nameLine.append(stateLabel, name, notificationButton);

  const countdown = document.createElement("p");
  countdown.className = "map-countdown";

  const text = document.createElement("div");
  text.className = "map-card-text";
  text.append(nameLine, countdown);

  const copy = document.createElement("div");
  copy.className = "map-card-copy";
  copy.append(text);

  let countNumber = null;
  let decrease = null;
  if (hasCounters) {
    card.dataset.mapId = map.id;
    const count = document.createElement("div");
    count.className = "map-count";
    countNumber = document.createElement("span");
    countNumber.className = "count-number";
    const countCaption = document.createElement("span");
    countCaption.className = "count-caption";
    countCaption.textContent = "MATCHES PLAYED";
    count.append(countNumber, countCaption);

    decrease = makeCountButton("decrease", "−", `Decrease ${map.name} count`, map.id);
    const increase = makeCountButton("increase", "+", `Increase ${map.name} count`, map.id);
    const controls = document.createElement("div");
    controls.className = "count-controls";
    controls.append(decrease, increase);
    card.append(thumbnail, copy, count, controls);
  } else {
    card.append(thumbnail, copy);
  }

  return {
    card,
    stateLabel,
    countdown,
    countNumber,
    decrease,
    notificationButton,
  };
}

function buildMapList(runtime) {
  const fragment = document.createDocumentFragment();
  for (const map of runtime.mode.maps) {
    const refs = createMapCard(map, runtime.mode.hasCounters);
    syncNotificationButton(refs.notificationButton, map, runtime.notificationMapIds.has(map.id));

    runtime.mapEntries.push(refs);
    runtime.mapElements.set(map.id, refs);
    fragment.append(refs.card);
  }
  runtime.elements.mapList.replaceChildren(fragment);
}

function buildMapSelect(runtime) {
  const options = runtime.mode.maps.map((map) => {
    const option = document.createElement("option");
    option.value = map.id;
    option.textContent = map.name;
    return option;
  });
  runtime.elements.settingsMap.replaceChildren(...options);
}

function renderCounts(runtime) {
  if (!runtime.mode.hasCounters) return;
  let total = 0;

  for (const map of runtime.mode.maps) {
    const count = runtime.counts[map.id];
    const { countNumber, decrease } = runtime.mapElements.get(map.id);
    countNumber.textContent = String(count);
    decrease.disabled = count === 0;
    total += count;
  }

  runtime.elements.total.textContent = String(total);
}

function updateHeroArtwork(runtime, currentMap) {
  const { currentImage, nextImage } = runtime.elements;

  if (!runtime.renderedCurrentMapId) {
    currentImage.fetchPriority = runtime === activeRuntime ? "high" : "low";
    const request = ++runtime.heroImageRequest;
    loadAndDecodeHeroImage(currentImage, currentMap).then(() => {
      if (request !== runtime.heroImageRequest || runtime.renderedCurrentMapId !== currentMap.id) return;
      currentImage.classList.add("is-visible");
      window.requestAnimationFrame(() => {
        window.requestAnimationFrame(() => {
          currentImage.classList.add("can-transition");
          nextImage.classList.add("can-transition");
        });
      });
    }).catch(() => { });
    return;
  }

  const incomingImage = runtime.activeHeroImage === currentImage ? nextImage : currentImage;
  const imageReady = incomingImage.dataset.source === currentMap.id
    ? incomingImage.decode().catch(() => { })
    : loadAndDecodeHeroImage(incomingImage, currentMap);
  const request = ++runtime.heroImageRequest;
  imageReady.then(() => {
    if (request !== runtime.heroImageRequest || runtime.renderedCurrentMapId !== currentMap.id) return;
    incomingImage.classList.add("is-visible");
    runtime.activeHeroImage.classList.remove("is-visible");
    runtime.activeHeroImage = incomingImage;
  }).catch(() => { });
}

function renderModeRotation(runtime, now = getCurrentTime()) {
  const rotation = getRotation(runtime, now);
  const maps = runtime.mode.maps;
  const currentMap = maps[rotation.currentIndex];
  const nextMap = maps[(rotation.currentIndex + 1) % maps.length];

  if (runtime.renderedCurrentMapId !== currentMap.id) {
    const previous = runtime.mapElements.get(runtime.renderedCurrentMapId);
    if (previous) {
      previous.card.classList.remove("is-current");
      previous.card.removeAttribute("aria-current");
      previous.stateLabel.hidden = true;
    }

    const current = runtime.mapElements.get(currentMap.id);
    current.card.classList.add("is-current");
    current.card.setAttribute("aria-current", "true");
    current.stateLabel.hidden = false;
    current.stateLabel.textContent = "NOW";

    runtime.elements.currentName.textContent = currentMap.name;
    runtime.elements.art.style.setProperty("--map-color", currentMap.color);
    runtime.elements.progress.parentElement.style.setProperty("--next-map-color", nextMap.color);
    runtime.elements.progress.style.setProperty("--current-map-color", currentMap.color);
    runtime.elements.progress.style.setProperty("--next-map-color", nextMap.color);
    runtime.elements.nextName.textContent = nextMap.name;

    updateHeroArtwork(runtime, currentMap);
    runtime.currentMapColor = currentMap.color;
    runtime.renderedCurrentMapId = currentMap.id;

    if (runtime === activeRuntime) {
      document.documentElement.style.setProperty("--accent", currentMap.color);
    }
  }

  runtime.elements.nextCountdown.textContent = formatCountdown(rotation.remainingMs);
  runtime.elements.progress.value = rotation.progress;

  const { mapEntries } = runtime;
  const count = mapEntries.length;
  for (let i = 0; i < count; i += 1) {
    const distance = positiveModulo(i - rotation.currentIndex, count);
    const isCurrent = distance === 0;
    const timeToTurn = isCurrent
      ? rotation.remainingMs
      : rotation.remainingMs + (distance - 1) * rotation.durationMs;

    mapEntries[i].countdown.textContent = isCurrent
      ? `Active for ${formatCountdown(timeToTurn)}`
      : `Active in ${formatCountdown(timeToTurn)}`;
  }
}

function clearValidationState(runtime) {
  runtime.elements.settingsDuration.removeAttribute("aria-invalid");
  runtime.elements.settingsElapsed.removeAttribute("aria-invalid");
}

function syncSettingsFromRotation(runtime, now = getCurrentTime()) {
  const rotation = getRotation(runtime, now);
  const elapsedMs = rotation.durationMs - rotation.remainingMs;
  const durationMinutes = Number((rotation.durationMs / 60_000).toFixed(1));
  const rawElapsed = Math.floor((elapsedMs / 60_000) * 10) / 10;
  const maxValidElapsed = Math.max(0, Number((durationMinutes - 0.1).toFixed(1)));

  runtime.elements.settingsMap.value = runtime.mode.maps[rotation.currentIndex].id;
  runtime.elements.settingsDuration.value = String(durationMinutes);
  runtime.elements.settingsElapsed.value = String(Math.min(rawElapsed, maxValidElapsed));
  clearValidationState(runtime);
}

function applyRotationUpdate(runtime, rotation, message) {
  runtime.rotation = rotation;
  runtime.lastNotificationSlot = getRotation(runtime).slot;
  const saved = saveModeRotation(runtime);
  renderModeRotation(runtime);
  syncSettingsFromRotation(runtime);
  if (saved) setStatus(runtime, message);
}

function bindCounterEvents(runtime) {
  runtime.elements.mapList.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-action]");
    if (!button) return;

    const map = runtime.byId.get(button.dataset.mapId);
    if (!map) return;

    const action = button.dataset.action;

    if (action === "toggle-notification") {
      void toggleMapNotification(runtime, map, button);
      return;
    }

    if (!runtime.mode.hasCounters || (action !== "increase" && action !== "decrease")) return;

    const change = action === "increase" ? 1 : -1;
    runtime.counts[map.id] = Math.max(0, runtime.counts[map.id] + change);

    const saved = saveModeCounts(runtime);
    renderCounts(runtime);
    if (saved) setStatus(runtime, `${map.name} ${change > 0 ? "+1" : "-1"}`);
  });

  if (!runtime.mode.hasCounters) return;

  runtime.elements.resetCounters.addEventListener("click", () => {
    if (!window.confirm(`Reset all ${runtime.mode.name} map counts for this session?`)) return;

    runtime.counts = makeDefaultCounts(runtime.mode);
    const saved = saveModeCounts(runtime);
    renderCounts(runtime);
    if (saved) setStatus(runtime, "Session map counts reset.");
  });
}

function bindSettingsEvents(runtime) {
  const { settingsDetails, settingsForm, settingsDuration, settingsElapsed, resetRotation } = runtime.elements;

  for (const input of [settingsDuration, settingsElapsed]) {
    input.addEventListener("input", () => input.removeAttribute("aria-invalid"));
  }

  settingsDetails.addEventListener("toggle", () => {
    if (settingsDetails.open) syncSettingsFromRotation(runtime);
  });

  resetRotation.addEventListener("click", () => {
    applyRotationUpdate(
      runtime,
      makeDefaultRotation(runtime.mode),
      runtime.mode.hasCounters
        ? "Rotation timings reset to defaults. Map counts were kept."
        : "Rotation timings reset to defaults.",
    );
  });

  settingsForm.addEventListener("submit", (event) => {
    event.preventDefault();
    clearValidationState(runtime);

    const selectedMap = runtime.byId.get(runtime.elements.settingsMap.value);
    const durationMinutes = Number(settingsDuration.value);
    const elapsedMinutes = Number(settingsElapsed.value);

    if (!selectedMap || !Number.isFinite(durationMinutes) || durationMinutes < 1 || durationMinutes > 180) {
      settingsDuration.setAttribute("aria-invalid", "true");
      settingsDuration.focus();
      setStatus(runtime, "Choose a map and a rotation length from 1 to 180 minutes.");
      return;
    }

    if (!Number.isFinite(elapsedMinutes) || elapsedMinutes < 0 || elapsedMinutes >= durationMinutes) {
      settingsElapsed.setAttribute("aria-invalid", "true");
      settingsElapsed.focus();
      setStatus(runtime, "Elapsed time must be zero or more and less than the rotation length.");
      return;
    }

    applyRotationUpdate(
      runtime,
      {
      anchorMs: getCurrentTime() - elapsedMinutes * 60_000,
        startingMapIndex: selectedMap.index,
        durationMs: durationMinutes * 60_000,
      },
      runtime.mode.hasCounters
        ? "Rotation timing updated. Map counts were kept."
        : "Rotation timing updated.",
    );
  });
}

function createHeroPicture(fetchPriority) {
  const picture = document.createElement("picture");
  picture.setAttribute("aria-hidden", "true");
  const source = document.createElement("source");
  source.type = "image/jxl";
  const image = document.createElement("img");
  image.className = "hero-image";
  image.alt = "";
  image.decoding = "async";
  image.fetchPriority = fetchPriority;
  if (fetchPriority === "high") image.loading = "eager";
  picture.append(source, image);
  return picture;
}

function createSettingsField(id, labelText, control) {
  const field = document.createElement("div");
  field.className = "settings-field";
  const label = document.createElement("label");
  label.htmlFor = id;
  label.textContent = labelText;
  field.append(label, control);
  return field;
}

function createNumberField(id, labelText, name, min, max) {
  const input = document.createElement("input");
  input.id = id;
  input.name = name;
  input.type = "number";
  input.min = String(min);
  if (max !== undefined) input.max = String(max);
  input.step = "0.1";
  input.required = true;

  const unit = document.createElement("span");
  unit.textContent = "min";

  const wrapper = document.createElement("span");
  wrapper.className = "input-with-unit";
  wrapper.append(input, unit);
  return createSettingsField(id, labelText, wrapper);
}

function createModePanelElement(mode, isFirst) {
  const panel = document.createElement("section");
  panel.className = "mode-panel";
  panel.id = mode.panelId;
  panel.dataset.modePanel = mode.id;
  if (!isFirst) panel.hidden = true;

  const rotationPanel = document.createElement("section");
  rotationPanel.className = mode.hasCounters ? "rotation-panel" : "rotation-panel mode-rotation";
  rotationPanel.setAttribute("aria-label", `${mode.name} rotation`);

  const rotationArt = document.createElement("div");
  rotationArt.className = "rotation-art";
  const copy = document.createElement("div");
  copy.className = "rotation-copy";
  const activeEyebrow = document.createElement("p");
  activeEyebrow.className = "eyebrow";
  activeEyebrow.textContent = "ACTIVE MAP";
  const currentName = document.createElement("h2");
  currentName.dataset.currentName = "";
  currentName.textContent = "Loading…";
  copy.append(activeEyebrow, currentName);
  rotationArt.append(
    createHeroPicture(isFirst ? "high" : "low"),
    createHeroPicture("low"),
    copy,
  );

  const rotationInfo = document.createElement("div");
  rotationInfo.className = "rotation-info";
  const headingRow = document.createElement("div");
  headingRow.className = "rotation-heading-row";
  const nextCol = document.createElement("div");
  const nextEyebrow = document.createElement("p");
  nextEyebrow.className = "eyebrow";
  nextEyebrow.textContent = "UP NEXT";
  const nextHeading = document.createElement("h2");
  const nextName = document.createElement("span");
  nextName.dataset.nextName = "";
  nextName.textContent = "—";
  nextHeading.append(nextName);
  nextCol.append(nextEyebrow, nextHeading);

  const nextCountdown = document.createElement("div");
  nextCountdown.className = "next-timer";
  nextCountdown.dataset.nextCountdown = "";
  nextCountdown.textContent = "--:--";
  headingRow.append(nextCol, nextCountdown);

  const progress = document.createElement("progress");
  progress.max = 100;
  progress.value = 0;
  progress.dataset.progress = "";
  progress.setAttribute("aria-label", `${mode.name} map rotation progress`);
  rotationInfo.append(headingRow, progress);
  rotationPanel.append(rotationArt, rotationInfo);

  const mapSection = document.createElement("section");
  mapSection.className = mode.hasCounters ? "session-section" : "mode-maps";
  mapSection.setAttribute("aria-label", mode.hasCounters ? "Session map counters" : `${mode.name} maps`);

  const mapList = document.createElement("div");
  mapList.className = "map-list";
  mapList.dataset.modeMapList = mode.id;
  mapList.setAttribute("aria-label", mode.hasCounters ? `${mode.name} map counts` : `${mode.name} maps`);
  mapSection.append(mapList);

  const status = document.createElement("p");
  status.className = "status-message";
  status.dataset.status = "";
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");

  const actions = document.createElement("div");
  actions.className = "session-actions";
  const controls = document.createElement("div");
  controls.className = "session-controls";

  const totalWrap = document.createElement("div");
  totalWrap.className = "session-total";
  totalWrap.setAttribute("aria-live", "polite");
  const totalNumber = document.createElement("span");
  totalNumber.className = "total-number";
  totalNumber.dataset.sessionTotal = "";
  totalNumber.textContent = "0";
  const totalLabel = document.createElement("span");
  totalLabel.className = "total-label";
  totalLabel.textContent = "MATCHES PLAYED";
  totalWrap.append(totalNumber, totalLabel);

  const resetCounters = document.createElement("button");
  resetCounters.className = "button button-quiet";
  resetCounters.id = "reset-counters";
  resetCounters.dataset.resetCounters = "";
  resetCounters.type = "button";
  resetCounters.textContent = "Reset matches played";

  controls.append(totalWrap, resetCounters);
  actions.append(status, controls);
  mapSection.append(actions);

  const settingsDetails = document.createElement("details");
  settingsDetails.className = "settings-panel";
  settingsDetails.dataset.settingsPanel = "";
  const summary = document.createElement("summary");
  summary.textContent = "Rotation Timings (local)";
  const settingsCopy = document.createElement("p");
  settingsCopy.className = "settings-copy";
  settingsCopy.textContent = "Use these controls to manually adjust the anchor and duration to sync with the game.";

  const form = document.createElement("form");
  form.className = "settings-form";
  form.dataset.settings = mode.id;
  form.setAttribute("aria-label", `${mode.name} rotation timings`);

  const mapSelect = document.createElement("select");
  mapSelect.id = `${mode.panelId}-settings-map`;
  mapSelect.name = "map";

  const formActions = document.createElement("div");
  formActions.className = "settings-actions";
  const resetRotation = document.createElement("button");
  resetRotation.className = "button button-quiet";
  resetRotation.dataset.resetRotation = "";
  resetRotation.type = "button";
  resetRotation.textContent = "Reset timings";
  const submitButton = document.createElement("button");
  submitButton.className = "button button-primary";
  submitButton.type = "submit";
  submitButton.textContent = "Update timings";
  formActions.append(resetRotation, submitButton);

  form.append(
    createSettingsField(mapSelect.id, "Current map", mapSelect),
    createNumberField(`${mode.panelId}-settings-duration`, "Rotation length", "duration", 1, 180),
    createNumberField(`${mode.panelId}-settings-elapsed`, "Time elapsed on this map", "elapsed", 0),
  );
  if (!mode.hasCounters) form.append(status);
  form.append(formActions);

  settingsDetails.append(summary, settingsCopy, form);
  panel.append(rotationPanel, mapSection, settingsDetails);
  return panel;
}

function buildModeShell() {
  const navFragment = document.createDocumentFragment();
  const panelFragment = document.createDocumentFragment();

  MODES.forEach((mode, index) => {
    const link = document.createElement("a");
    link.className = "mode-link";
    link.href = `#${mode.panelId}`;
    link.textContent = mode.navLabel;
    if (index === 0) link.setAttribute("aria-current", "page");
    navFragment.append(link);

    panelFragment.append(createModePanelElement(mode, index === 0));
  });

  modeNav.replaceChildren(navFragment);
  modePanelsContainer.replaceChildren(panelFragment);
  modeLinks = [...modeNav.querySelectorAll(".mode-link")];
  modePanels = [...modePanelsContainer.querySelectorAll("[data-mode-panel]")];
}

function createModeRuntime(mode) {
  const panel = document.getElementById(mode.panelId);
  const heroImages = [...panel.querySelectorAll(".hero-image")];
  const elements = {
    panel,
    art: panel.querySelector(".rotation-art"),
    currentImage: heroImages[0],
    nextImage: heroImages[1],
    currentName: panel.querySelector("[data-current-name]"),
    nextName: panel.querySelector("[data-next-name]"),
    nextCountdown: panel.querySelector("[data-next-countdown]"),
    progress: panel.querySelector("[data-progress]"),
    mapList: panel.querySelector("[data-mode-map-list]"),
    status: panel.querySelector("[data-status]"),
    settingsDetails: panel.querySelector("[data-settings-panel]"),
    settingsForm: panel.querySelector("[data-settings]"),
    settingsMap: panel.querySelector('select[name="map"]'),
    settingsDuration: panel.querySelector('input[name="duration"]'),
    settingsElapsed: panel.querySelector('input[name="elapsed"]'),
    resetRotation: panel.querySelector("[data-reset-rotation]"),
    total: mode.hasCounters ? panel.querySelector("[data-session-total]") : null,
    resetCounters: mode.hasCounters ? panel.querySelector("[data-reset-counters]") : null,
  };

  for (const image of heroImages) {
    image.addEventListener("error", () => image.classList.remove("is-visible"));
  }

  const runtime = {
    mode,
    byId: new Map(mode.maps.map((map, index) => [map.id, { ...map, index }])),
    rotation: readModeRotation(mode),
    counts: mode.hasCounters ? readModeCounts(mode) : null,
    notificationMapIds: readModeNotifications(mode),
    mapEntries: [],
    mapElements: new Map(),
    renderedCurrentMapId: undefined,
    currentMapColor: undefined,
    activeHeroImage: elements.currentImage,
    heroImageRequest: 0,
    elements,
  };

  runtime.lastNotificationSlot = getRotation(runtime).slot;

  buildMapList(runtime);
  buildMapSelect(runtime);
  renderCounts(runtime);
  bindCounterEvents(runtime);
  bindSettingsEvents(runtime);

  return runtime;
}

function showSelectedMode() {
  const selectedPanelId = getSelectedPanelId();
  activeRuntime = runtimesByPanelId.get(selectedPanelId);

  for (const panel of modePanels) panel.hidden = panel.id !== selectedPanelId;
  for (const link of modeLinks) {
    if (link.hash === `#${selectedPanelId}`) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }

  if (activeRuntime) {
    renderModeRotation(activeRuntime);
    if (activeRuntime.currentMapColor) {
      document.documentElement.style.setProperty("--accent", activeRuntime.currentMapColor);
    }
  }
}

buildModeShell();

for (const mode of MODES) {
  runtimesByPanelId.set(mode.panelId, createModeRuntime(mode));
}

window.addEventListener("hashchange", showSelectedMode);
document.addEventListener("visibilitychange", () => {
  if (document.hidden) return;

  // Force a fresh clock reading after returning from the background.
  void synchronizeClock({ force: true }).then(() => {
    const now = getCurrentTime();

    for (const runtime of runtimesByPanelId.values()) {
      checkRotationNotifications(runtime, now);
    }

    if (activeRuntime) renderModeRotation(activeRuntime, now);
  });
});

window.addEventListener("pageshow", () => {
  void synchronizeClock({ force: true });
});

window.addEventListener("online", () => {
  void synchronizeClock({ force: true });
});

showSelectedMode();
void synchronizeClock();

window.requestAnimationFrame(() => {
  window.requestAnimationFrame(() => document.documentElement.classList.add("accent-ready"));
});

window.setInterval(() => {
  void synchronizeClock({ force: true });
}, CLOCK_SYNC_INTERVAL_MS);

window.setInterval(() => {
  const now = getCurrentTime();
  for (const runtime of runtimesByPanelId.values()) {
    checkRotationNotifications(runtime, now);
  }
  if (activeRuntime) renderModeRotation(activeRuntime, now);
}, 1000);
