import { runWithoutTransitions } from "./artwork.js";
import { createClock, updateTimeZoneFormatters } from "./clock.js";
import {
  CLOCK_SYNC_INTERVAL_MS,
  DEFAULT_ACCENT_COLOR,
  OVERVIEW_PANEL_ID,
  SCHEDULE_REFRESH_INTERVAL_MS,
  SETTINGS_PANEL_ID,
} from "./constants.js";
import {
  checkRotationNotifications,
  getServiceWorkerRegistration,
  toggleMapNotification,
} from "./notifications.js";
import { buildModes, fetchScheduleData, getRotation } from "./schedule.js";
import { bindSettings } from "./settings.js";
import { readAppSettings } from "./storage.js";
import {
  buildModeShell,
  createModeRuntime,
  ensureMapList,
  updateDocumentTitle,
} from "./views/dom.js";
import { renderModeRotation } from "./views/mode.js";
import { renderOverview } from "./views/overview.js";

let scheduleData;
try {
  scheduleData = await fetchScheduleData();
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

const scheduleSignature = JSON.stringify(scheduleData);
let lastScheduleCheckMs = Date.now();

async function checkForScheduleUpdate() {
  const nowMs = Date.now();
  if (nowMs - lastScheduleCheckMs < SCHEDULE_REFRESH_INTERVAL_MS) return;
  lastScheduleCheckMs = nowMs;

  try {
    const latest = await fetchScheduleData({ bypassCache: true });
    if (JSON.stringify(latest) !== scheduleSignature) {
      window.location.reload();
    }
  } catch {
    // Ignore transient offline errors when checking for updates.
  }
}

const lastUpdatedElement = document.querySelector("[data-last-updated]");
if (lastUpdatedElement) {
  lastUpdatedElement.textContent = `Rotations last updated: ${scheduleData.lastUpdated} · Game version: ${scheduleData.gameVersion}`;
}

const { modes, panelAliases } = buildModes(scheduleData);
const DEFAULT_DOCUMENT_TITLE = document.title;
const modeNav = document.querySelector("[data-mode-nav]");
const modePanelsContainer = document.querySelector("[data-mode-panels]");
const settingsPanel = document.getElementById(SETTINGS_PANEL_ID);
const runtimesByPanelId = new Map();
let activeRuntime = null;
let settings = null;

const appSettings = readAppSettings();
updateTimeZoneFormatters(appSettings.timeZone);

const { overviewPanel, overviewCardsByModeId, modeLinks, modePanels } = buildModeShell({
  modeNav,
  modePanelsContainer,
  settingsPanel,
  modes,
});

function getSelectedPanelId() {
  const hashId = window.location.hash.slice(1);
  if (hashId === SETTINGS_PANEL_ID && settingsPanel) return SETTINGS_PANEL_ID;
  if (runtimesByPanelId.has(hashId)) return hashId;
  const aliasedPanelId = panelAliases.get(hashId);
  if (aliasedPanelId && runtimesByPanelId.has(aliasedPanelId)) return aliasedPanelId;
  return overviewPanel ? OVERVIEW_PANEL_ID : modes[0]?.panelId;
}

function isOverviewActive() {
  return getSelectedPanelId() === OVERVIEW_PANEL_ID;
}

function getViewContext(instant = false) {
  const selectedPanelId = getSelectedPanelId();
  return {
    activeRuntime,
    selectedPanelId,
    overviewActive: selectedPanelId === OVERVIEW_PANEL_ID,
    runtimesByPanelId,
    overviewCardsByModeId,
    dynamicTitle: appSettings.dynamicTitle,
    defaultTitle: DEFAULT_DOCUMENT_TITLE,
    instant,
  };
}

function renderActiveView(now = clock.getCurrentTime(), { instant = false } = {}) {
  const ctx = getViewContext(instant);
  const render = () => {
    if (activeRuntime) renderModeRotation(activeRuntime, now, ctx);
    else if (ctx.overviewActive) renderOverview(now, ctx);
    else updateDocumentTitle(now, ctx);
  };

  if (instant) {
    runWithoutTransitions(render);
  } else {
    render();
  }
}

const clock = createClock({
  onSync: ({ isInitialSync, previousNow, now }) => {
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
  },
  onStatus: (synced) => {
    settings?.updateClockSyncStatus(synced);
  },
});

function showSelectedMode() {
  const selectedPanelId = getSelectedPanelId();
  activeRuntime = runtimesByPanelId.get(selectedPanelId);
  const now = clock.getCurrentTime();
  const ctx = getViewContext(true);

  runWithoutTransitions(() => {
    for (const panel of modePanels) panel.hidden = panel.id !== selectedPanelId;
    for (const link of modeLinks) {
      if (link.hash === `#${selectedPanelId}`) link.setAttribute("aria-current", "page");
      else link.removeAttribute("aria-current");
    }

    if (activeRuntime) {
      ensureMapList(activeRuntime);
      renderModeRotation(activeRuntime, now, ctx);
      if (activeRuntime.currentMapColor) {
        document.documentElement.style.setProperty("--accent", activeRuntime.currentMapColor);
      }
    } else {
      document.documentElement.style.setProperty("--accent", DEFAULT_ACCENT_COLOR);
      if (selectedPanelId === OVERVIEW_PANEL_ID) {
        renderOverview(now, ctx);
      } else {
        updateDocumentTitle(now, ctx);
      }
    }
  });
}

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
    const rotation = getRotation(runtime, now);
    let targetDelayMs;
    if (leadMs > 0) {
      if (rotation.remainingMs > leadMs) {
        targetDelayMs = rotation.remainingMs - leadMs;
      } else if (runtime.lastLeadNotificationSlot !== rotation.slot) {
        targetDelayMs = 0;
      } else {
        targetDelayMs = rotation.remainingMs + Math.max(0, rotation.durationMs - leadMs);
      }
    } else {
      targetDelayMs = rotation.remainingMs;
    }
    if (targetDelayMs < minDelayMs) minDelayMs = targetDelayMs;
  }
  return Number.isFinite(minDelayMs) ? minDelayMs + 50 : null;
}

function scheduleNextTick(now = clock.getCurrentTime()) {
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
    void clock.synchronize({ force: true });
  }

  const now = clock.getCurrentTime();
  for (const runtime of runtimesByPanelId.values()) {
    checkRotationNotifications(runtime, now, appSettings);
  }
  if (!document.hidden) {
    renderActiveView(now);
  }
  scheduleNextTick(now);
}

settings = bindSettings({
  settingsPanel,
  appSettings,
  runtimesByPanelId,
  getCurrentTime: clock.getCurrentTime,
  isClockSynced: clock.isSynced,
  onTitleChange: () => updateDocumentTitle(clock.getCurrentTime(), getViewContext()),
  onScheduleChange: () => scheduleNextTick(),
  onTimeZoneChange: () => {
    updateTimeZoneFormatters(appSettings.timeZone);
    renderActiveView(clock.getCurrentTime());
  },
  onSyncClock: () => clock.synchronize({ force: true }),
});

const initialNow = clock.getCurrentTime();
const onToggleNotification = (runtime, map) => {
  void toggleMapNotification(runtime, map);
};
for (const mode of modes) {
  const runtime = createModeRuntime(mode, false, initialNow, onToggleNotification);
  runtimesByPanelId.set(mode.panelId, runtime);
}

if ("serviceWorker" in navigator) {
  const registerServiceWorker = () => {
    void getServiceWorkerRegistration().catch(() => {});
  };
  if (document.readyState === "complete") {
    registerServiceWorker();
  } else {
    window.addEventListener("load", registerServiceWorker, { once: true });
  }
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

window.addEventListener("hashchange", showSelectedMode);

document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    scheduleNextTick();
    return;
  }

  void checkForScheduleUpdate();

  const now = clock.getCurrentTime();
  renderActiveView(now, { instant: true });
  scheduleNextTick(now);

  void clock.synchronize().then(() => {
    if (document.hidden) return;
    const syncedNow = clock.getCurrentTime();

    for (const runtime of runtimesByPanelId.values()) {
      checkRotationNotifications(runtime, syncedNow, appSettings);
    }

    scheduleNextTick(syncedNow);
  });
});

window.addEventListener("pageshow", (event) => {
  if (event.persisted) {
    void clock.synchronize({ force: true });
  }
});

window.addEventListener("online", () => {
  void clock.synchronize({ force: true });
});

showSelectedMode();
void clock.synchronize();

window.setInterval(() => {
  void clock.synchronize({ force: true });
}, CLOCK_SYNC_INTERVAL_MS);

scheduleNextTick();
