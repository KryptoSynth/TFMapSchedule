import { formatCountdown } from "./clock.js";
import { SETTINGS_PANEL_ID, STALE_NOTIFICATION_GRACE_MS } from "./constants.js";
import { getRotation } from "./schedule.js";
import { saveModeNotifications } from "./storage.js";
import { syncNotificationButton } from "./views/dom.js";

let serviceWorkerRegistrationPromise;
let sharedAudioContext = null;

export function getServiceWorkerRegistration() {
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

export function playNotificationChime(enabled) {
  if (!enabled) return;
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

export function setStatusMessage(element, message = "") {
  if (element) element.textContent = message;
}

export function setStatus(runtime, message = "") {
  setStatusMessage(runtime.elements.status, message);
}

export function getModeMapButtons(runtime, mapId) {
  if (!runtime.mapListBuilt) return [];
  return runtime.mode.maps.flatMap((entryMap, index) =>
    entryMap.id === mapId ? [runtime.mapEntries[index].notificationButton] : [],
  );
}

export function syncModeNotificationButtons(runtime, map, enabled) {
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

function applyMapNotificationState(runtime, map, enabled) {
  if (enabled) runtime.notificationMapIds.add(map.id);
  else runtime.notificationMapIds.delete(map.id);
  syncModeNotificationButtons(runtime, map, enabled);

  const verb = enabled ? "enabled" : "disabled";
  const message = saveModeNotifications(runtime)
    ? `Notifications ${verb} for ${map.name}.`
    : `Notifications ${verb}, but this browser could not save the preference.`;
  setStatus(runtime, message);
}

async function showRotationNotification(registration, { body, tag, hash, soundAlert }) {
  await registration.showNotification("THE FINALS map rotation", {
    body,
    icon: new URL("./favicon.svg", registration.scope).href,
    tag,
    data: {
      url: new URL(`#${hash}`, registration.scope).href,
    },
  });
  playNotificationChime(soundAlert);
}

export async function toggleMapNotification(runtime, map) {
  if (runtime.notificationMapIds.has(map.id)) {
    applyMapNotificationState(runtime, map, false);
    return;
  }

  const matchingButtons = getModeMapButtons(runtime, map.id);
  for (const btn of matchingButtons) btn.disabled = true;

  try {
    const registration = await ensureNotificationRegistration(runtime.elements.status);
    if (!registration) return;

    applyMapNotificationState(runtime, map, true);
  } catch {
    setStatus(runtime, "Could not enable service-worker notifications. Check site permissions and reload.");
  } finally {
    for (const btn of matchingButtons) btn.disabled = false;
  }
}

export async function sendTestNotification(button, statusElement, { soundAlert }) {
  button.disabled = true;

  try {
    const registration = await ensureNotificationRegistration(statusElement);
    if (!registration) return;

    await showRotationNotification(registration, {
      body: "Test notification: browser notifications are working.",
      tag: "the-finals-test-notification",
      hash: SETTINGS_PANEL_ID,
      soundAlert,
    });
    setStatusMessage(statusElement, "Test notification sent.");
  } catch {
    setStatusMessage(
      statusElement,
      "Could not send the test notification. Check site permissions and reload.",
    );
  } finally {
    button.disabled = false;
  }
}

async function notifyMapActive(runtime, map, slot, bodyText, { soundAlert }) {
  if (!map || !runtime.notificationMapIds.has(map.id)) return;
  if (!("Notification" in window) || window.Notification.permission !== "granted") return;

  try {
    const registration = await getServiceWorkerRegistration();

    await showRotationNotification(registration, {
      body: bodyText || `${map.name} is now active in ${runtime.mode.name}.`,
      tag: `the-finals-${runtime.mode.id}-${slot}`,
      hash: runtime.mode.panelId,
      soundAlert,
    });
  } catch {
    setStatus(runtime, "Could not display the browser notification.");
  }
}

export function checkRotationNotifications(runtime, now, appSettings) {
  const rotation = getRotation(runtime, now);
  const leadMs = appSettings.leadTimeSec * 1000;

  if (leadMs > 0) {
    if (rotation.remainingMs <= leadMs && runtime.lastLeadNotificationSlot !== rotation.slot) {
      runtime.lastLeadNotificationSlot = rotation.slot;
      const nextMap = runtime.mode.maps[(rotation.currentIndex + 1) % runtime.mode.maps.length];
      if (nextMap && runtime.notificationMapIds.has(nextMap.id)) {
        const body = `${nextMap.name} starts in ${formatCountdown(rotation.remainingMs)} in ${runtime.mode.name}.`;
        void notifyMapActive(runtime, nextMap, `lead-${rotation.slot}`, body, appSettings);
      }
    }
    runtime.lastNotificationSlot = rotation.slot;
    return;
  }

  if (rotation.slot === runtime.lastNotificationSlot) return;

  runtime.lastNotificationSlot = rotation.slot;
  if (rotation.elapsedInSlotMs > STALE_NOTIFICATION_GRACE_MS) return;

  void notifyMapActive(runtime, runtime.mode.maps[rotation.currentIndex], rotation.slot, null, appSettings);
}
