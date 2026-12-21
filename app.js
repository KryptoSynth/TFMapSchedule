const SCHEDULE_DATA_URL = "./data.json";
const SCHEDULE_REFRESH_INTERVAL_MS = 5 * 60_000;

async function fetchScheduleData() {
  const response = await fetch(SCHEDULE_DATA_URL, {
    cache: "no-store",
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(8_000),
  });

  if (!response.ok) {
    throw new Error(`Failed to load ${SCHEDULE_DATA_URL} (HTTP ${response.status}).`);
  }

  return response.json();
}

function parseAnchorMs(spec) {
  if (typeof spec.defaultAnchor === "string") {
    const parsed = Date.parse(spec.defaultAnchor);
    if (Number.isFinite(parsed)) return parsed;
  }
  return Number.isFinite(spec.defaultAnchorMs) ? spec.defaultAnchorMs : NaN;
}

let SCHEDULE_DATA;
try {
  SCHEDULE_DATA = await fetchScheduleData();
} catch (error) {
  const container = document.querySelector("[data-mode-panels]");
  if (container) {
    const notice = document.createElement("p");
    notice.className = "status-message";
    notice.setAttribute("role", "alert");
    notice.textContent = "Could not load rotation data (data.json). Check your connection and reload.";
    container.replaceChildren(notice);
  }
  throw error;
}

const SCHEDULE_SIGNATURE = JSON.stringify(SCHEDULE_DATA);
let lastScheduleCheckMs = Date.now();

async function checkForScheduleUpdate() {
  const nowMs = Date.now();
  if (nowMs - lastScheduleCheckMs < SCHEDULE_REFRESH_INTERVAL_MS) return;
  lastScheduleCheckMs = nowMs;

  try {
    const latest = await fetchScheduleData();
    if (JSON.stringify(latest) !== SCHEDULE_SIGNATURE) {
      window.location.reload();
    }
  } catch {
    // Ignore transient offline errors when checking for updates.
  }
}

const MAPS_BY_ID = new Map(SCHEDULE_DATA.maps.map((map) => [map.id, map]));
const LAST_UPDATED = SCHEDULE_DATA.lastUpdated;
const GAME_VERSION = SCHEDULE_DATA.gameVersion;
const STORAGE_KEY = "the-finals-map-rotation:v1";
const TIME_API_URL = "https://utctime.app/api/now";
const CLOCK_SYNC_INTERVAL_MS = 60 * 60_000;
const CLOCK_SYNC_SAMPLE_COUNT = 3;
const CLOCK_SYNC_TIMEOUT_MS = 8_000;
const HERO_PRELOAD_LEAD_MS = 15_000;
const STALE_NOTIFICATION_GRACE_MS = 60_000;

let serviceWorkerRegistrationPromise;
let synchronizedClock = null;
let clockSyncPromise = null;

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

const lastUpdatedElement = document.querySelector("[data-last-updated]");

if (lastUpdatedElement) {
  lastUpdatedElement.textContent = `Rotations last updated: ${LAST_UPDATED} · Game version: ${GAME_VERSION}`;
}

function getCurrentTime() {
  if (!synchronizedClock) return Date.now();

  return synchronizedClock.epochMs
    + (performance.now() - synchronizedClock.performanceMs);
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

      const bestSample = samples.reduce((best, sample) =>
        sample.roundTripMs < best.roundTripMs ? sample : best,
      );

      const isInitialSync = synchronizedClock === null;
      const previousNow = getCurrentTime();

      synchronizedClock = {
        epochMs: bestSample.epochMs,
        performanceMs: bestSample.performanceMs,
      };

      const now = getCurrentTime();
      let clockShiftedSlot = isInitialSync;

      for (const runtime of runtimesByPanelId.values()) {
        const previousSlot = getRotation(runtime, previousNow).slot;
        const correctedSlot = getRotation(runtime, now).slot;

        if (correctedSlot !== previousSlot) {
          clockShiftedSlot = true;
        }

        if (isInitialSync || correctedSlot < runtime.lastNotificationSlot) {
          runtime.lastNotificationSlot = correctedSlot;
          runtime.lastLeadNotificationSlot = correctedSlot;
        }
      }

      if (!document.hidden) {
        renderActiveView(now, { instant: clockShiftedSlot });
      }

      updateClockSyncStatus(true);
      return true;
    } catch (error) {
      console.warn("Internet clock synchronization failed:", error);
      updateClockSyncStatus(false);
      return false;
    }
  })().finally(() => {
    clockSyncPromise = null;
  });

  return clockSyncPromise;
}

function getModeScheduleSignature(mode) {
  const cycleMs = mode.defaultDurationMs * mode.maps.length;
  const phaseMs = positiveModulo(
    mode.defaultAnchorMs - mode.defaultMapIndex * mode.defaultDurationMs,
    cycleMs,
  );
  return JSON.stringify([
    mode.defaultDurationMs,
    phaseMs,
    mode.maps.map((map) => map.id),
  ]);
}

function groupModes(rawModes) {
  const grouped = [];
  const clustersByKey = new Map();

  for (const mode of rawModes) {
    if (!mode.group) {
      grouped.push({ ...mode, aliasPanelIds: [mode.panelId] });
      continue;
    }

    const key = `${mode.group}::${getModeScheduleSignature(mode)}`;
    let cluster = clustersByKey.get(key);
    if (!cluster) {
      cluster = [];
      clustersByKey.set(key, cluster);
      grouped.push(cluster);
    }
    cluster.push(mode);
  }

  return grouped.map((entry) => {
    if (!Array.isArray(entry)) return entry;
    if (entry.length === 1) {
      return { ...entry[0], aliasPanelIds: [entry[0].panelId] };
    }
    const primary = entry.find((mode) => mode.id === mode.group) ?? entry[0];
    return {
      ...primary,
      name: entry.map((mode) => mode.name).join("/"),
      navLabel: entry.map((mode) => mode.navLabel).join("/"),
      aliasPanelIds: entry.map((mode) => mode.panelId),
    };
  });
}

const RAW_MODES = SCHEDULE_DATA.modes
  .map((spec) => ({
    id: spec.id,
    panelId: spec.panelId,
    name: spec.name,
    navLabel: spec.navLabel || spec.name,
    group: typeof spec.group === "string" && spec.group.trim() ? spec.group.trim() : null,
    defaultDurationMs: spec.defaultDurationMin * 60_000,
    defaultAnchorMs: parseAnchorMs(spec),
    defaultMapIndex: spec.defaultMapIndex ?? 0,
    maps: spec.mapIds.map((id) => MAPS_BY_ID.get(id)).filter(Boolean),
  }))
  .filter(
    (mode) =>
      mode.maps.length > 0 &&
      mode.defaultDurationMs > 0 &&
      Number.isFinite(mode.defaultAnchorMs),
  );

const MODES = groupModes(RAW_MODES);
const panelAliases = new Map();
for (const mode of MODES) {
  for (const alias of mode.aliasPanelIds) {
    panelAliases.set(alias, mode.panelId);
  }
}

const OVERVIEW_PANEL_ID = "overview";
const SETTINGS_PANEL_ID = "settings";
const DEFAULT_ACCENT_COLOR = "#e9ff68";
const DEFAULT_DOCUMENT_TITLE = document.title;
const FALLBACK_TIME_ZONES = [
  "UTC",
  "America/New_York",
  "America/Chicago",
  "America/Denver",
  "America/Los_Angeles",
  "America/Sao_Paulo",
  "Europe/London",
  "Europe/Paris",
  "Europe/Berlin",
  "Asia/Dubai",
  "Asia/Kolkata",
  "Asia/Singapore",
  "Asia/Tokyo",
  "Australia/Sydney",
];
let localTimeFormatter = null;
let longTimeZoneFormatter = null;
const modeNav = document.querySelector("[data-mode-nav]");
const modePanelsContainer = document.querySelector("[data-mode-panels]");
const settingsPanel = document.getElementById(SETTINGS_PANEL_ID);
const settingsStatusElement = settingsPanel?.querySelector("[data-settings-status]") ?? null;
const testNotificationButton = settingsPanel?.querySelector('[data-action="test-notification"]') ?? null;
const clearNotificationsButton = settingsPanel?.querySelector('[data-action="clear-notifications"]') ?? null;
const syncClockButton = settingsPanel?.querySelector('[data-action="sync-clock"]') ?? null;
const clockSyncStatusElement = settingsPanel?.querySelector("[data-clock-sync-status]") ?? null;
const dynamicTitleInput = settingsPanel?.querySelector('[data-setting="dynamic-title"]') ?? null;
const leadTimeSelect = settingsPanel?.querySelector('[data-setting="lead-time"]') ?? null;
const soundAlertInput = settingsPanel?.querySelector('[data-setting="sound-alert"]') ?? null;
const timeZoneSelect = settingsPanel?.querySelector('[data-setting="time-zone"]') ?? null;
let sharedAudioContext = null;
let modePanels = [];
let modeLinks = [];
const runtimesByPanelId = new Map();
const overviewCardsByModeId = new Map();
let overviewPanel = null;
let activeRuntime = null;

function isOverviewActive() {
  return getSelectedPanelId() === OVERVIEW_PANEL_ID;
}

function getSelectedPanelId() {
  const hashId = window.location.hash.slice(1);
  if (hashId === SETTINGS_PANEL_ID && settingsPanel) return SETTINGS_PANEL_ID;
  if (runtimesByPanelId.has(hashId)) return hashId;
  const aliasedPanelId = panelAliases.get(hashId);
  if (aliasedPanelId && runtimesByPanelId.has(aliasedPanelId)) return aliasedPanelId;
  return overviewPanel ? OVERVIEW_PANEL_ID : MODES[0]?.panelId;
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

function isValidTimeZone(timeZone) {
  if (typeof timeZone !== "string" || !timeZone || timeZone === "auto") return false;
  try {
    new Intl.DateTimeFormat(undefined, { timeZone });
    return true;
  } catch {
    return false;
  }
}

function readAppSettings() {
  const saved = readStorage(`${STORAGE_KEY}:settings`);
  const leadTimeSec = Number(saved?.leadTimeSec);
  return {
    dynamicTitle: saved?.dynamicTitle !== false,
    leadTimeSec: [0, 60, 120].includes(leadTimeSec) ? leadTimeSec : 0,
    soundAlert: saved?.soundAlert === true,
    timeZone: isValidTimeZone(saved?.timeZone) ? saved.timeZone : "auto",
  };
}

function saveAppSettings() {
  return writeStorage(`${STORAGE_KEY}:settings`, {
    version: 1,
    ...appSettings,
  });
}

function updateTimeZoneFormatters() {
  const timeZone = appSettings.timeZone !== "auto" ? appSettings.timeZone : undefined;
  localTimeFormatter = new Intl.DateTimeFormat(undefined, {
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
    ...(timeZone ? { timeZone } : {}),
  });
  longTimeZoneFormatter = new Intl.DateTimeFormat("en-US", {
    timeZoneName: "long",
    ...(timeZone ? { timeZone } : {}),
  });
}

function populateTimeZoneSelect() {
  if (!timeZoneSelect) return;

  const detectedZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const autoOption = timeZoneSelect.querySelector('option[value="auto"]');
  if (autoOption) {
    autoOption.textContent = detectedZone
      ? `Detected (${detectedZone.replaceAll("_", " ")})`
      : "Detected (automatic)";
  }

  const supported = typeof Intl.supportedValuesOf === "function"
    ? Intl.supportedValuesOf("timeZone")
    : FALLBACK_TIME_ZONES;
  const zones = [...new Set(["UTC", ...supported])];
  if (appSettings.timeZone !== "auto" && !zones.includes(appSettings.timeZone)) {
    zones.push(appSettings.timeZone);
  }

  const fragment = document.createDocumentFragment();
  for (const zone of zones) {
    const option = document.createElement("option");
    option.value = zone;
    option.textContent = zone.replaceAll("_", " ");
    fragment.append(option);
  }
  timeZoneSelect.append(fragment);
  timeZoneSelect.value = appSettings.timeZone;
}

const appSettings = readAppSettings();
updateTimeZoneFormatters();
populateTimeZoneSelect();
if (dynamicTitleInput) {
  dynamicTitleInput.checked = appSettings.dynamicTitle;
}
if (leadTimeSelect) {
  leadTimeSelect.value = String(appSettings.leadTimeSec);
}
if (soundAlertInput) {
  soundAlertInput.checked = appSettings.soundAlert;
}

function updateClockSyncStatus(synced = Boolean(synchronizedClock)) {
  if (!clockSyncStatusElement) return;
  if (synced && synchronizedClock) {
    const offsetMs = Math.round(getCurrentTime() - Date.now());
    const sign = offsetMs >= 0 ? "+" : "";
    clockSyncStatusElement.textContent = `Synced to utctime.app (offset: ${sign}${offsetMs} ms).`;
  } else {
    clockSyncStatusElement.textContent = "Using local system clock (utctime.app unavailable).";
  }
}

function playNotificationChime() {
  if (!appSettings.soundAlert) return;
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx) return;

  try {
    if (!sharedAudioContext) {
      sharedAudioContext = new AudioCtx();
    }
    if (sharedAudioContext.state === "suspended") {
      void sharedAudioContext.resume();
    }

    const start = sharedAudioContext.currentTime;
    const notes = [587.33, 880];
    notes.forEach((freq, index) => {
      const osc = sharedAudioContext.createOscillator();
      const gain = sharedAudioContext.createGain();
      const noteStart = start + index * 0.11;
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, noteStart);
      gain.gain.setValueAtTime(0.0001, noteStart);
      gain.gain.exponentialRampToValueAtTime(0.08, noteStart + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, noteStart + 0.22);
      osc.connect(gain);
      gain.connect(sharedAudioContext.destination);
      osc.start(noteStart);
      osc.stop(noteStart + 0.24);
    });
  } catch {
    // Ignore audio errors when autoplay/audio context is restricted.
  }
}

function setStatusMessage(element, message = "") {
  if (element) element.textContent = message;
}

function setStatus(runtime, message = "") {
  setStatusMessage(runtime.elements.status, message);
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

function getModeMapButtons(runtime, mapId) {
  return runtime.mode.maps.flatMap((entryMap, index) =>
    entryMap.id === mapId ? [runtime.mapEntries[index].notificationButton] : [],
  );
}

function syncModeNotificationButtons(runtime, map, enabled) {
  for (const btn of getModeMapButtons(runtime, map.id)) {
    syncNotificationButton(btn, map, enabled);
  }
}

async function ensureNotificationRegistration(statusElement) {
  if (!("Notification" in window)) {
    setStatusMessage(statusElement, "The Notification API is not supported by this browser.");
    return null;
  }

  if (!("serviceWorker" in navigator)) {
    setStatusMessage(statusElement, "Service-worker notifications are not supported by this browser.");
    return null;
  }

  let permission = window.Notification.permission;

  if (permission === "default") {
    permission = await window.Notification.requestPermission();
  }

  if (permission !== "granted") {
    setStatusMessage(
      statusElement,
      permission === "denied"
        ? "Notifications are blocked. Allow them in your browser's site settings."
        : "Notification permission was not granted.",
    );
    return null;
  }

  const registration = await getServiceWorkerRegistration();
  if (!registration.showNotification) {
    throw new Error("Service-worker notifications are unavailable.");
  }

  return registration;
}

async function toggleMapNotification(runtime, map) {
  if (runtime.notificationMapIds.has(map.id)) {
    runtime.notificationMapIds.delete(map.id);
    syncModeNotificationButtons(runtime, map, false);

    if (!saveModeNotifications(runtime)) {
      setStatus(runtime, "Notifications disabled, but this browser could not save the preference.");
    } else {
      setStatus(runtime, `Notifications disabled for ${map.name}.`);
    }
    return;
  }

  const matchingButtons = getModeMapButtons(runtime, map.id);
  for (const btn of matchingButtons) btn.disabled = true;

  try {
    const registration = await ensureNotificationRegistration(runtime.elements.status);
    if (!registration) return;

    runtime.notificationMapIds.add(map.id);
    syncModeNotificationButtons(runtime, map, true);

    if (!saveModeNotifications(runtime)) {
      setStatus(runtime, "Notifications enabled, but this browser could not save the preference.");
    } else {
      setStatus(runtime, `Notifications enabled for ${map.name}.`);
    }
  } catch {
    setStatus(runtime, "Could not enable service-worker notifications. Check site permissions and reload.");
  } finally {
    for (const btn of matchingButtons) btn.disabled = false;
  }
}

async function sendTestNotification(button) {
  button.disabled = true;

  try {
    const registration = await ensureNotificationRegistration(settingsStatusElement);
    if (!registration) return;

    await registration.showNotification("THE FINALS map rotation", {
      body: "Test notification: browser notifications are working.",
      icon: new URL("./favicon.svg", registration.scope).href,
      tag: "the-finals-test-notification",
      data: {
        url: new URL(`#${SETTINGS_PANEL_ID}`, registration.scope).href,
      },
    });

    playNotificationChime();
    setStatusMessage(settingsStatusElement, "Test notification sent.");
  } catch {
    setStatusMessage(
      settingsStatusElement,
      "Could not send the test notification. Check site permissions and reload.",
    );
  } finally {
    button.disabled = false;
  }
}

async function notifyMapActive(runtime, map, slot = getRotation(runtime).slot, bodyText = null) {
  if (!map || !runtime.notificationMapIds.has(map.id)) return;
  if (!("Notification" in window) || window.Notification.permission !== "granted") return;

  try {
    const registration = await getServiceWorkerRegistration();

    await registration.showNotification("THE FINALS map rotation", {
      body: bodyText || `${map.name} is now active in ${runtime.mode.name}.`,
      icon: new URL("./favicon.svg", registration.scope).href,
      tag: `the-finals-${runtime.mode.id}-${slot}`,
      data: {
        url: new URL(`#${runtime.mode.panelId}`, registration.scope).href,
      },
    });
    playNotificationChime();
  } catch {
    setStatus(runtime, "Could not display the browser notification.");
  }
}

function checkRotationNotifications(runtime, now = getCurrentTime()) {
  const rotation = getRotation(runtime, now);
  const leadMs = appSettings.leadTimeSec * 1000;

  if (leadMs > 0) {
    if (rotation.remainingMs <= leadMs && runtime.lastLeadNotificationSlot !== rotation.slot) {
      runtime.lastLeadNotificationSlot = rotation.slot;
      const nextMap = runtime.mode.maps[(rotation.currentIndex + 1) % runtime.mode.maps.length];
      if (nextMap && runtime.notificationMapIds.has(nextMap.id)) {
        const body = `${nextMap.name} starts in ${formatCountdown(rotation.remainingMs)} in ${runtime.mode.name}.`;
        void notifyMapActive(runtime, nextMap, `lead-${rotation.slot}`, body);
      }
    }
    runtime.lastNotificationSlot = rotation.slot;
    return;
  }

  if (rotation.slot === runtime.lastNotificationSlot) return;

  runtime.lastNotificationSlot = rotation.slot;
  if (rotation.elapsedInSlotMs > STALE_NOTIFICATION_GRACE_MS) return;

  void notifyMapActive(runtime, runtime.mode.maps[rotation.currentIndex], rotation.slot);
}

function positiveModulo(value, length) {
  return ((value % length) + length) % length;
}

function getRotation(runtime, now = getCurrentTime()) {
  const { defaultAnchorMs, defaultMapIndex, defaultDurationMs, maps } = runtime.mode;
  const elapsedMs = now - defaultAnchorMs;
  const slot = Math.floor(elapsedMs / defaultDurationMs);
  const elapsedInSlotMs = positiveModulo(elapsedMs, defaultDurationMs);
  const remainingMs = defaultDurationMs - elapsedInSlotMs;
  const currentIndex = positiveModulo(defaultMapIndex + slot, maps.length);

  return {
    currentIndex,
    slot,
    elapsedInSlotMs,
    remainingMs,
    durationMs: defaultDurationMs,
    progress: (elapsedInSlotMs / defaultDurationMs) * 100,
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

function formatLocalTime(epochMs) {
  const date = new Date(epochMs);
  const parts = localTimeFormatter.formatToParts(date);
  const tzPart = parts.find((part) => part.type === "timeZoneName");

  if (tzPart && /^(?:GMT|UTC)[+-]/.test(tzPart.value)) {
    const longName = longTimeZoneFormatter.formatToParts(date)
      .find((part) => part.type === "timeZoneName")
      ?.value;
    if (longName && !/^(?:GMT|UTC)[+-]/i.test(longName)) {
      const abbr = longName.match(/\b[A-Z]/g)?.join("");
      if (abbr && abbr.length >= 2) {
        tzPart.value = abbr;
      }
    }
  }

  return parts.map((part) => part.value).join("");
}

function updateDocumentTitle(now = getCurrentTime()) {
  if (!appSettings.dynamicTitle) {
    if (document.title !== DEFAULT_DOCUMENT_TITLE) {
      document.title = DEFAULT_DOCUMENT_TITLE;
    }
    return;
  }

  if (activeRuntime) {
    const rotation = getRotation(activeRuntime, now);
    const currentMap = activeRuntime.mode.maps[rotation.currentIndex];
    if (currentMap) {
      document.title = `${formatCountdown(rotation.remainingMs)} ${currentMap.name} · ${activeRuntime.mode.name}`;
      return;
    }
  }

  const selectedPanelId = getSelectedPanelId();
  if (selectedPanelId === OVERVIEW_PANEL_ID) {
    document.title = `Overview · ${DEFAULT_DOCUMENT_TITLE}`;
    return;
  }
  if (selectedPanelId === SETTINGS_PANEL_ID) {
    document.title = `Settings · ${DEFAULT_DOCUMENT_TITLE}`;
    return;
  }

  document.title = DEFAULT_DOCUMENT_TITLE;
}

function setHeroImageSource(image, map, suffix = "") {
  const basePath = `./assets/maps/${map.id}${suffix}`;
  image.previousElementSibling.srcset = `${basePath}.jxl`;
  image.dataset.source = map.id;
  image.src = `${basePath}.webp`;
}

function loadAndDecodeHeroImage(image, map, suffix = "") {
  image._loadAbort?.abort();
  const controller = new AbortController();
  image._loadAbort = controller;

  const loaded = new Promise((resolve, reject) => {
    image.addEventListener("load", resolve, { once: true, signal: controller.signal });
    image.addEventListener("error", reject, { once: true, signal: controller.signal });
  });
  setHeroImageSource(image, map, suffix);
  return loaded.then(() => image.decode().catch(() => { }));
}

function createMapCard(map, eager = true) {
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
  image.decoding = "async";
  if (!eager) image.loading = "lazy";
  image.addEventListener("error", () => image.remove(), { once: true });
  picture.append(jxlSource, image);
  thumbnail.append(picture);

  const name = document.createElement("h3");
  name.className = "map-name";
  name.textContent = map.name;

  const nameLine = document.createElement("div");
  nameLine.className = "map-name-line";
  const notificationButton = makeNotificationButton(map);
  nameLine.append(name, notificationButton);

  const countdown = document.createElement("p");
  countdown.className = "map-countdown";

  const text = document.createElement("div");
  text.className = "map-card-text";
  text.append(nameLine, countdown);

  const copy = document.createElement("div");
  copy.className = "map-card-copy";
  copy.append(text);

  card.append(thumbnail, copy);

  return {
    card,
    countdown,
    notificationButton,
  };
}

function buildMapList(runtime, eager = true) {
  const fragment = document.createDocumentFragment();
  for (const map of runtime.mode.maps) {
    const refs = createMapCard(map, eager);
    syncNotificationButton(refs.notificationButton, map, runtime.notificationMapIds.has(map.id));

    runtime.mapEntries.push(refs);
    fragment.append(refs.card);
  }
  runtime.elements.mapList.replaceChildren(fragment);
}

let transitionResetFrame = 0;

function runWithoutTransitions(callback) {
  const root = document.documentElement;
  root.classList.remove("accent-ready");
  callback();
  void root.offsetWidth;

  window.cancelAnimationFrame(transitionResetFrame);
  transitionResetFrame = window.requestAnimationFrame(() => {
    transitionResetFrame = window.requestAnimationFrame(() => {
      transitionResetFrame = 0;
      root.classList.add("accent-ready");
    });
  });
}

function renderActiveView(now = getCurrentTime(), { instant = false } = {}) {
  const render = () => {
    if (activeRuntime) renderModeRotation(activeRuntime, now, { instant });
    else if (isOverviewActive()) renderOverview(now, { instant });
    else updateDocumentTitle(now);
  };

  if (instant) {
    runWithoutTransitions(render);
  } else {
    render();
  }
}

function scheduleEnableImageTransitions(firstImage, secondImage) {
  window.requestAnimationFrame(() => {
    window.requestAnimationFrame(() => {
      firstImage.classList.add("can-transition");
      secondImage.classList.add("can-transition");
    });
  });
}

function snapImageSwap(incomingImage, outgoingImage) {
  incomingImage.classList.remove("can-transition");
  outgoingImage.classList.remove("can-transition");
  incomingImage.classList.add("is-visible");
  outgoingImage.classList.remove("is-visible");
  void incomingImage.offsetWidth;
  scheduleEnableImageTransitions(incomingImage, outgoingImage);
}

function cancelImageLoad(image) {
  image._loadAbort?.abort();
  image._loadAbort = null;
}

function updateHeroArtwork(runtime, currentMap, { instant = false } = {}) {
  const { currentImage, nextImage } = runtime.elements;

  if (!runtime.renderedCurrentMapId) {
    currentImage.fetchPriority = runtime === activeRuntime ? "high" : "low";
    setHeroImageSource(currentImage, currentMap);
    currentImage.classList.add("is-visible");
    scheduleEnableImageTransitions(currentImage, nextImage);
    return;
  }

  if (instant && runtime.activeHeroImage.dataset.source === currentMap.id) {
    const otherImage = runtime.activeHeroImage === currentImage ? nextImage : currentImage;
    cancelImageLoad(otherImage);
    runtime.heroImageRequest += 1;
    runtime.activeHeroImage.classList.add("is-visible");
    otherImage.classList.remove("is-visible");
    return;
  }

  const incomingImage = runtime.activeHeroImage === currentImage ? nextImage : currentImage;
  const isAlreadyLoaded = incomingImage.dataset.source === currentMap.id
    && incomingImage.complete
    && incomingImage.naturalWidth > 0;
  const request = ++runtime.heroImageRequest;

  if (instant) {
    cancelImageLoad(runtime.activeHeroImage);
    cancelImageLoad(incomingImage);
    if (isAlreadyLoaded) {
      incomingImage.classList.add("is-visible");
      runtime.activeHeroImage.classList.remove("is-visible");
      runtime.activeHeroImage = incomingImage;
      return;
    }

    currentImage.classList.remove("is-visible");
    nextImage.classList.remove("is-visible");
    loadAndDecodeHeroImage(incomingImage, currentMap).then(() => {
      if (request !== runtime.heroImageRequest || runtime.renderedCurrentMapId !== currentMap.id) return;
      snapImageSwap(incomingImage, runtime.activeHeroImage);
      runtime.activeHeroImage = incomingImage;
    }).catch(() => { });
    return;
  }

  const imageReady = isAlreadyLoaded
    ? incomingImage.decode().catch(() => { })
    : loadAndDecodeHeroImage(incomingImage, currentMap);
  imageReady.then(() => {
    if (request !== runtime.heroImageRequest || runtime.renderedCurrentMapId !== currentMap.id) return;
    incomingImage.classList.add("is-visible");
    runtime.activeHeroImage.classList.remove("is-visible");
    runtime.activeHeroImage = incomingImage;
  }).catch(() => { });
}

function renderModeRotation(runtime, now = getCurrentTime(), { instant = false } = {}) {
  const rotation = getRotation(runtime, now);
  const maps = runtime.mode.maps;
  const currentMap = maps[rotation.currentIndex];
  const nextMap = maps[(rotation.currentIndex + 1) % maps.length];

  if (runtime.renderedCurrentIndex !== rotation.currentIndex) {
    const previous = runtime.mapEntries[runtime.renderedCurrentIndex];
    if (previous) {
      previous.card.classList.remove("is-current");
      previous.card.removeAttribute("aria-current");
    }

    const current = runtime.mapEntries[rotation.currentIndex];
    current.card.classList.add("is-current");
    current.card.setAttribute("aria-current", "true");

    runtime.elements.progress.parentElement.style.setProperty("--next-map-color", nextMap.color);
    runtime.elements.nextName.textContent = nextMap.name;
    runtime.renderedCurrentIndex = rotation.currentIndex;

    if (runtime.renderedCurrentMapId !== currentMap.id) {
      runtime.elements.currentName.textContent = currentMap.name;
      runtime.elements.art.style.setProperty("--map-color", currentMap.color);
      runtime.elements.progress.style.setProperty("--current-map-color", currentMap.color);

      updateHeroArtwork(runtime, currentMap, { instant });
      runtime.currentMapColor = currentMap.color;
      runtime.renderedCurrentMapId = currentMap.id;

      if (runtime === activeRuntime) {
        document.documentElement.style.setProperty("--accent", currentMap.color);
      }
    } else if (instant && runtime.activeHeroImage.dataset.source !== currentMap.id) {
      updateHeroArtwork(runtime, currentMap, { instant: true });
    }
  } else if (instant && runtime.activeHeroImage.dataset.source !== currentMap.id) {
    updateHeroArtwork(runtime, currentMap, { instant: true });
  }

  if (
    !document.hidden &&
    runtime === activeRuntime &&
    rotation.remainingMs <= HERO_PRELOAD_LEAD_MS &&
    runtime.activeHeroImage.dataset.source === currentMap.id
  ) {
    const { currentImage, nextImage } = runtime.elements;
    const inactiveImage = runtime.activeHeroImage === currentImage ? nextImage : currentImage;
    if (inactiveImage.dataset.source !== nextMap.id) {
      void loadAndDecodeHeroImage(inactiveImage, nextMap).catch(() => { });
    }
  }

  const nextText = formatCountdown(rotation.remainingMs);
  if (runtime.elements.nextCountdown.textContent !== nextText) {
    runtime.elements.nextCountdown.textContent = nextText;
  }
  runtime.elements.progress.value = rotation.progress;

  const { mapEntries } = runtime;
  const count = mapEntries.length;
  for (let i = 0; i < count; i += 1) {
    const distance = positiveModulo(i - rotation.currentIndex, count);
    const isCurrent = distance === 0;
    const timeToTurn = isCurrent
      ? rotation.remainingMs
      : rotation.remainingMs + (distance - 1) * rotation.durationMs;
    const localTimeText = formatLocalTime(now + timeToTurn);

    const countdownText = isCurrent
      ? `Active now`
      : `Active in ${formatCountdown(timeToTurn)} · ${localTimeText}`;
    if (mapEntries[i].countdown.textContent !== countdownText) {
      mapEntries[i].countdown.textContent = countdownText;
    }
  }

  if (runtime === activeRuntime) {
    updateDocumentTitle(now);
  }
}

function bindMapListEvents(runtime) {
  runtime.elements.mapList.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-action]");
    if (!button) return;

    const map = runtime.byId.get(button.dataset.mapId);
    if (!map) return;

    if (button.dataset.action === "toggle-notification") {
      void toggleMapNotification(runtime, map);
    }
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
  image.fetchPriority = fetchPriority;
  if (fetchPriority === "high") {
    image.loading = "eager";
    image.decoding = "sync";
  }
  picture.append(source, image);
  return picture;
}

function createModePanelElement(mode, isFirst) {
  const panel = document.createElement("section");
  panel.className = "mode-panel";
  panel.id = mode.panelId;
  panel.dataset.modePanel = mode.id;
  if (!isFirst) panel.hidden = true;

  const rotationPanel = document.createElement("section");
  rotationPanel.className = "rotation-panel";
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
  mapSection.className = "mode-maps";
  mapSection.setAttribute("aria-label", `${mode.name} maps`);

  const mapList = document.createElement("div");
  mapList.className = "map-list";
  mapList.dataset.modeMapList = mode.id;
  mapList.setAttribute("aria-label", `${mode.name} maps`);

  const status = document.createElement("p");
  status.className = "status-message";
  status.dataset.status = "";
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");

  mapSection.append(mapList, status);

  panel.append(rotationPanel, mapSection);
  return panel;
}

function createOverviewThumbPicture() {
  const picture = document.createElement("picture");
  const jxlSource = document.createElement("source");
  jxlSource.type = "image/jxl";
  const image = document.createElement("img");
  image.alt = "";
  image.decoding = "async";
  image.addEventListener("error", () => {
    delete image.dataset.source;
    image.classList.remove("is-visible");
  });
  picture.append(jxlSource, image);
  return { picture, image };
}

function updateOverviewArtwork(refs, currentMap, { instant = false } = {}) {
  const { currentImage, nextImage } = refs;

  if (!refs.renderedMapId) {
    setHeroImageSource(currentImage, currentMap, "-thumb");
    currentImage.classList.add("is-visible");
    scheduleEnableImageTransitions(currentImage, nextImage);
    return;
  }

  if (instant && refs.activeImage.dataset.source === currentMap.id) {
    const otherImage = refs.activeImage === currentImage ? nextImage : currentImage;
    cancelImageLoad(otherImage);
    refs.imageRequest += 1;
    refs.activeImage.classList.add("is-visible");
    otherImage.classList.remove("is-visible");
    return;
  }

  const incomingImage = refs.activeImage === currentImage ? nextImage : currentImage;
  const isAlreadyLoaded = incomingImage.dataset.source === currentMap.id
    && incomingImage.complete
    && incomingImage.naturalWidth > 0;
  const request = ++refs.imageRequest;

  if (instant) {
    cancelImageLoad(refs.activeImage);
    cancelImageLoad(incomingImage);
    if (isAlreadyLoaded) {
      incomingImage.classList.add("is-visible");
      refs.activeImage.classList.remove("is-visible");
      refs.activeImage = incomingImage;
      return;
    }

    currentImage.classList.remove("is-visible");
    nextImage.classList.remove("is-visible");
    loadAndDecodeHeroImage(incomingImage, currentMap, "-thumb").then(() => {
      if (request !== refs.imageRequest || refs.renderedMapId !== currentMap.id) return;
      snapImageSwap(incomingImage, refs.activeImage);
      refs.activeImage = incomingImage;
    }).catch(() => { });
    return;
  }

  const imageReady = isAlreadyLoaded
    ? incomingImage.decode().catch(() => { })
    : loadAndDecodeHeroImage(incomingImage, currentMap, "-thumb");
  imageReady.then(() => {
    if (request !== refs.imageRequest || refs.renderedMapId !== currentMap.id) return;
    incomingImage.classList.add("is-visible");
    refs.activeImage.classList.remove("is-visible");
    refs.activeImage = incomingImage;
  }).catch(() => { });
}

function createOverviewPanelElement() {
  const panel = document.createElement("section");
  panel.className = "mode-panel overview-panel";
  panel.id = OVERVIEW_PANEL_ID;
  panel.dataset.tabPanel = OVERVIEW_PANEL_ID;
  panel.setAttribute("aria-label", "All modes overview");

  const grid = document.createElement("div");
  grid.className = "overview-grid";

  for (const mode of MODES) {
    const card = document.createElement("a");
    card.className = "overview-card";
    card.href = `#${mode.panelId}`;

    const thumbnail = document.createElement("span");
    thumbnail.className = "map-thumbnail";
    const firstThumb = createOverviewThumbPicture();
    const secondThumb = createOverviewThumbPicture();
    thumbnail.append(firstThumb.picture, secondThumb.picture);

    const art = document.createElement("div");
    art.className = "overview-card-art";

    const heading = document.createElement("div");
    heading.className = "overview-card-heading";
    const eyebrow = document.createElement("p");
    eyebrow.className = "eyebrow";
    eyebrow.textContent = mode.navLabel;
    const currentName = document.createElement("h2");
    currentName.className = "overview-card-map";
    currentName.textContent = "Loading…";
    heading.append(eyebrow, currentName);

    art.append(thumbnail, heading);

    const footer = document.createElement("div");
    footer.className = "overview-card-footer";
    const infoRow = document.createElement("div");
    infoRow.className = "overview-card-info-row";
    const nextText = document.createElement("p");
    nextText.className = "overview-card-next";
    nextText.textContent = "Next: —";
    const timer = document.createElement("div");
    timer.className = "overview-card-timer";
    timer.textContent = "--:--";
    infoRow.append(nextText, timer);

    const progress = document.createElement("progress");
    progress.max = 100;
    progress.value = 0;
    progress.setAttribute("aria-label", `${mode.name} map rotation progress`);
    footer.append(infoRow, progress);

    card.append(art, footer);
    grid.append(card);

    overviewCardsByModeId.set(mode.id, {
      card,
      currentImage: firstThumb.image,
      nextImage: secondThumb.image,
      activeImage: firstThumb.image,
      imageRequest: 0,
      currentName,
      timer,
      nextText,
      progress,
      renderedMapId: null,
    });
  }

  panel.append(grid);
  return panel;
}

function renderOverview(now = getCurrentTime(), { instant = false } = {}) {
  const overviewActive = isOverviewActive();

  for (const runtime of runtimesByPanelId.values()) {
    const refs = overviewCardsByModeId.get(runtime.mode.id);
    if (!refs) continue;

    const rotation = getRotation(runtime, now);
    const maps = runtime.mode.maps;
    const currentMap = maps[rotation.currentIndex];
    const nextMap = maps[(rotation.currentIndex + 1) % maps.length];

    if (refs.renderedMapId !== currentMap.id) {
      refs.currentName.textContent = currentMap.name;
      refs.card.style.setProperty("--map-color", currentMap.color);
      refs.card.style.setProperty("--next-map-color", nextMap.color);
      refs.progress.style.setProperty("--current-map-color", currentMap.color);
      refs.progress.style.setProperty("--next-map-color", nextMap.color);
      updateOverviewArtwork(refs, currentMap, { instant });
      refs.renderedMapId = currentMap.id;
    } else if (instant && refs.activeImage.dataset.source !== currentMap.id) {
      updateOverviewArtwork(refs, currentMap, { instant: true });
    }

    if (
      !document.hidden &&
      overviewActive &&
      rotation.remainingMs <= HERO_PRELOAD_LEAD_MS &&
      refs.activeImage.dataset.source === currentMap.id
    ) {
      const inactiveImage = refs.activeImage === refs.currentImage ? refs.nextImage : refs.currentImage;
      if (inactiveImage.dataset.source !== nextMap.id) {
        void loadAndDecodeHeroImage(inactiveImage, nextMap, "-thumb").catch(() => { });
      }
    }

    const countdown = formatCountdown(rotation.remainingMs);
    if (refs.timer.textContent !== countdown) {
      refs.timer.textContent = countdown;
    }

    const nextLine = `Up Next: ${nextMap.name} · ${formatLocalTime(now + rotation.remainingMs)}`;
    if (refs.nextText.textContent !== nextLine) {
      refs.nextText.textContent = nextLine;
    }
    refs.progress.value = rotation.progress;
  }

  updateDocumentTitle(now);
}

function buildModeShell() {
  const navFragment = document.createDocumentFragment();
  const panelFragment = document.createDocumentFragment();

  overviewPanel = createOverviewPanelElement();
  panelFragment.append(overviewPanel);
  const overviewLink = document.createElement("a");
  overviewLink.className = "mode-link";
  overviewLink.href = `#${OVERVIEW_PANEL_ID}`;
  overviewLink.textContent = "Overview";
  overviewLink.setAttribute("aria-current", "page");
  navFragment.append(overviewLink);

  MODES.forEach((mode) => {
    const link = document.createElement("a");
    link.className = "mode-link";
    link.href = `#${mode.panelId}`;
    link.textContent = mode.navLabel;
    navFragment.append(link);

    panelFragment.append(createModePanelElement(mode, false));
  });

  if (settingsPanel) {
    const settingsLink = document.createElement("a");
    settingsLink.className = "mode-link";
    settingsLink.href = `#${SETTINGS_PANEL_ID}`;
    settingsLink.textContent = "Settings";
    navFragment.append(settingsLink);
  }

  modeNav.replaceChildren(navFragment);
  modePanelsContainer.replaceChildren(panelFragment);
  modeLinks = [...modeNav.querySelectorAll(".mode-link")];
  modePanels = [
    ...modePanelsContainer.querySelectorAll("[data-mode-panel]"),
    overviewPanel,
    ...(settingsPanel ? [settingsPanel] : []),
  ];
}

function createModeRuntime(mode, isInitialActive = false) {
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
  };

  for (const image of heroImages) {
    image.addEventListener("error", () => {
      delete image.dataset.source;
      image.classList.remove("is-visible");
    });
  }

  const runtime = {
    mode,
    byId: new Map(mode.maps.map((map) => [map.id, map])),
    notificationMapIds: readModeNotifications(mode),
    mapEntries: [],
    renderedCurrentIndex: undefined,
    renderedCurrentMapId: undefined,
    currentMapColor: undefined,
    activeHeroImage: elements.currentImage,
    heroImageRequest: 0,
    elements,
  };

  runtime.lastNotificationSlot = getRotation(runtime).slot;
  runtime.lastLeadNotificationSlot = runtime.lastNotificationSlot;

  buildMapList(runtime, isInitialActive);
  bindMapListEvents(runtime);

  return runtime;
}

function showSelectedMode() {
  const selectedPanelId = getSelectedPanelId();
  activeRuntime = runtimesByPanelId.get(selectedPanelId);
  const now = getCurrentTime();

  runWithoutTransitions(() => {
    for (const panel of modePanels) panel.hidden = panel.id !== selectedPanelId;
    for (const link of modeLinks) {
      if (link.hash === `#${selectedPanelId}`) link.setAttribute("aria-current", "page");
      else link.removeAttribute("aria-current");
    }

    if (activeRuntime) {
      renderModeRotation(activeRuntime, now, { instant: true });
      for (const image of activeRuntime.elements.mapList.querySelectorAll('img[loading="lazy"]')) {
        image.removeAttribute("loading");
      }
      if (activeRuntime.currentMapColor) {
        document.documentElement.style.setProperty("--accent", activeRuntime.currentMapColor);
      }
    } else {
      document.documentElement.style.setProperty("--accent", DEFAULT_ACCENT_COLOR);
      if (selectedPanelId === OVERVIEW_PANEL_ID) {
        renderOverview(now, { instant: true });
      } else {
        updateDocumentTitle(now);
      }
    }
  });
}

if (testNotificationButton) {
  testNotificationButton.addEventListener("click", () => {
    void sendTestNotification(testNotificationButton);
  });
}

if (dynamicTitleInput) {
  dynamicTitleInput.addEventListener("change", () => {
    appSettings.dynamicTitle = dynamicTitleInput.checked;
    saveAppSettings();
    updateDocumentTitle();
  });
}

if (leadTimeSelect) {
  leadTimeSelect.addEventListener("change", () => {
    const value = Number(leadTimeSelect.value);
    appSettings.leadTimeSec = [0, 60, 120].includes(value) ? value : 0;
    saveAppSettings();
    scheduleNextTick();
    setStatusMessage(settingsStatusElement, "Notification offset updated.");
  });
}

if (soundAlertInput) {
  soundAlertInput.addEventListener("change", () => {
    appSettings.soundAlert = soundAlertInput.checked;
    saveAppSettings();
    if (appSettings.soundAlert) {
      playNotificationChime();
    }
  });
}

if (timeZoneSelect) {
  timeZoneSelect.addEventListener("change", () => {
    const selected = timeZoneSelect.value;
    appSettings.timeZone = isValidTimeZone(selected) ? selected : "auto";
    saveAppSettings();
    updateTimeZoneFormatters();
    const now = getCurrentTime();
    for (const runtime of runtimesByPanelId.values()) {
      renderModeRotation(runtime, now);
    }
    renderOverview(now);
  });
}

if (clearNotificationsButton) {
  clearNotificationsButton.addEventListener("click", () => {
    let clearedCount = 0;
    for (const runtime of runtimesByPanelId.values()) {
      if (runtime.notificationMapIds.size === 0) continue;
      clearedCount += runtime.notificationMapIds.size;
      runtime.notificationMapIds.clear();
      runtime.mapEntries.forEach((refs, index) => {
        const map = runtime.mode.maps[index];
        if (map) syncNotificationButton(refs.notificationButton, map, false);
      });
      saveModeNotifications(runtime);
      setStatus(runtime, "");
    }
    scheduleNextTick();
    setStatusMessage(
      settingsStatusElement,
      clearedCount > 0 ? `Cleared ${clearedCount} watched map notification(s).` : "No watched maps to clear.",
    );
  });
}

if (syncClockButton) {
  syncClockButton.addEventListener("click", async () => {
    syncClockButton.disabled = true;
    setStatusMessage(settingsStatusElement, "Synchronizing clock…");
    try {
      const ok = await synchronizeClock({ force: true });
      setStatusMessage(
        settingsStatusElement,
        ok ? "Clock synchronized." : "Clock synchronization failed. Using local clock.",
      );
    } finally {
      syncClockButton.disabled = false;
    }
  });
}

buildModeShell();

const initialPanelId = getSelectedPanelId();
let hasSavedNotifications = false;
for (const mode of MODES) {
  const runtime = createModeRuntime(mode, mode.panelId === initialPanelId);
  if (runtime.notificationMapIds.size > 0) hasSavedNotifications = true;
  runtimesByPanelId.set(mode.panelId, runtime);
}

if ("serviceWorker" in navigator) {
  void getServiceWorkerRegistration().catch(() => { });
}

window.addEventListener("hashchange", showSelectedMode);
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.addEventListener("message", (event) => {
    if (event.data?.type !== "navigate-hash") return;
    const nextHash = typeof event.data.hash === "string" ? event.data.hash : "";
    if (nextHash && window.location.hash !== nextHash) {
      window.location.hash = nextHash;
    } else {
      showSelectedMode();
    }
  });
}
document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    scheduleNextTick();
    return;
  }

  void checkForScheduleUpdate();

  const now = getCurrentTime();
  renderActiveView(now, { instant: true });
  scheduleNextTick(now);

  void synchronizeClock().then(() => {
    if (document.hidden) return;
    const syncedNow = getCurrentTime();

    for (const runtime of runtimesByPanelId.values()) {
      checkRotationNotifications(runtime, syncedNow);
    }

    renderActiveView(syncedNow);
    scheduleNextTick(syncedNow);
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

window.setInterval(() => {
  void synchronizeClock({ force: true });
}, CLOCK_SYNC_INTERVAL_MS);

let lastTickWallMs = Date.now();
let lastTickPerfMs = performance.now();
let tickTimeoutId;

function hasAnyEnabledNotifications() {
  for (const runtime of runtimesByPanelId.values()) {
    if (runtime.notificationMapIds.size > 0) return true;
  }
  return false;
}

function getNextNotificationBoundaryDelayMs(now) {
  let minDelayMs = Infinity;
  const leadMs = appSettings.leadTimeSec * 1000;
  for (const runtime of runtimesByPanelId.values()) {
    if (runtime.notificationMapIds.size === 0) continue;
    const remainingMs = getRotation(runtime, now).remainingMs;
    const targetDelayMs = leadMs > 0 && remainingMs > leadMs ? remainingMs - leadMs : remainingMs;
    if (targetDelayMs < minDelayMs) minDelayMs = targetDelayMs;
  }
  return Number.isFinite(minDelayMs) ? minDelayMs + 50 : null;
}

function scheduleNextTick(now = getCurrentTime()) {
  window.clearTimeout(tickTimeoutId);
  tickTimeoutId = undefined;

  if (document.hidden) {
    if (!hasAnyEnabledNotifications()) return;
    const boundaryDelayMs = getNextNotificationBoundaryDelayMs(now);
    if (boundaryDelayMs === null) return;
    tickTimeoutId = window.setTimeout(runTick, Math.max(250, boundaryDelayMs));
    return;
  }

  let delayMs = 1000;
  if (activeRuntime) {
    delayMs = Math.max(100, (getRotation(activeRuntime, now).remainingMs % 1000) || 1000);
  } else if (isOverviewActive()) {
    let minSubSecond = 1000;
    for (const runtime of runtimesByPanelId.values()) {
      const rem = (getRotation(runtime, now).remainingMs % 1000) || 1000;
      if (rem < minSubSecond) minSubSecond = rem;
    }
    delayMs = Math.max(100, minSubSecond);
  }
  tickTimeoutId = window.setTimeout(runTick, delayMs);
}

function runTick() {
  const wallNow = Date.now();
  const perfNow = performance.now();
  const driftMs = Math.abs((wallNow - lastTickWallMs) - (perfNow - lastTickPerfMs));
  lastTickWallMs = wallNow;
  lastTickPerfMs = perfNow;

  if (driftMs > 5_000) {
    void synchronizeClock({ force: true });
  }

  const now = getCurrentTime();
  for (const runtime of runtimesByPanelId.values()) {
    checkRotationNotifications(runtime, now);
  }
  if (!document.hidden) {
    if (activeRuntime) renderModeRotation(activeRuntime, now);
    else if (isOverviewActive()) renderOverview(now);
  }
  scheduleNextTick(now);
}

scheduleNextTick();
