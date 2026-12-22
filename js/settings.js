import { FALLBACK_TIME_ZONES, VALID_LEAD_TIMES } from "./constants.js";
import {
  playNotificationChime,
  sendTestNotification,
  setStatus,
  setStatusMessage,
} from "./notifications.js";
import { isValidTimeZone, saveAppSettings, saveModeNotifications } from "./storage.js";
import { syncNotificationButton } from "./views/dom.js";

function populateTimeZoneSelect(timeZoneSelect, currentTimeZone) {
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
  if (currentTimeZone !== "auto" && !zones.includes(currentTimeZone)) {
    zones.push(currentTimeZone);
  }

  const fragment = document.createDocumentFragment();
  for (const zone of zones) {
    const option = document.createElement("option");
    option.value = zone;
    option.textContent = zone.replaceAll("_", " ");
    fragment.append(option);
  }
  timeZoneSelect.append(fragment);
  timeZoneSelect.value = currentTimeZone;
}

export function bindSettings({
  settingsPanel,
  appSettings,
  runtimesByPanelId,
  getCurrentTime,
  isClockSynced,
  onTitleChange,
  onScheduleChange,
  onTimeZoneChange,
  onSyncClock,
}) {
  const settingsStatusElement = settingsPanel?.querySelector("[data-settings-status]") ?? null;
  const testNotificationButton = settingsPanel?.querySelector('[data-action="test-notification"]') ?? null;
  const clearNotificationsButton = settingsPanel?.querySelector('[data-action="clear-notifications"]') ?? null;
  const syncClockButton = settingsPanel?.querySelector('[data-action="sync-clock"]') ?? null;
  const clockSyncStatusElement = settingsPanel?.querySelector("[data-clock-sync-status]") ?? null;
  const dynamicTitleInput = settingsPanel?.querySelector('[data-setting="dynamic-title"]') ?? null;
  const leadTimeSelect = settingsPanel?.querySelector('[data-setting="lead-time"]') ?? null;
  const soundAlertInput = settingsPanel?.querySelector('[data-setting="sound-alert"]') ?? null;
  const timeZoneSelect = settingsPanel?.querySelector('[data-setting="time-zone"]') ?? null;

  populateTimeZoneSelect(timeZoneSelect, appSettings.timeZone);
  if (dynamicTitleInput) {
    dynamicTitleInput.checked = appSettings.dynamicTitle;
  }
  if (leadTimeSelect) {
    leadTimeSelect.value = String(appSettings.leadTimeSec);
  }
  if (soundAlertInput) {
    soundAlertInput.checked = appSettings.soundAlert;
  }

  function updateClockSyncStatus(synced = isClockSynced()) {
    if (!clockSyncStatusElement) return;
    if (synced && isClockSynced()) {
      const offsetMs = Math.round(getCurrentTime() - Date.now());
      const sign = offsetMs >= 0 ? "+" : "";
      clockSyncStatusElement.textContent = `Synced to utctime.app (offset: ${sign}${offsetMs} ms).`;
    } else {
      clockSyncStatusElement.textContent = "Using local system clock (utctime.app unavailable).";
    }
  }

  if (testNotificationButton) {
    testNotificationButton.addEventListener("click", () => {
      void sendTestNotification(testNotificationButton, settingsStatusElement, appSettings);
    });
  }

  if (dynamicTitleInput) {
    dynamicTitleInput.addEventListener("change", () => {
      appSettings.dynamicTitle = dynamicTitleInput.checked;
      saveAppSettings(appSettings);
      onTitleChange();
    });
  }

  if (leadTimeSelect) {
    leadTimeSelect.addEventListener("change", () => {
      const value = Number(leadTimeSelect.value);
      appSettings.leadTimeSec = VALID_LEAD_TIMES.includes(value) ? value : 0;
      saveAppSettings(appSettings);
      onScheduleChange();
      setStatusMessage(settingsStatusElement, "Notification offset updated.");
    });
  }

  if (soundAlertInput) {
    soundAlertInput.addEventListener("change", () => {
      appSettings.soundAlert = soundAlertInput.checked;
      saveAppSettings(appSettings);
      if (appSettings.soundAlert) {
        playNotificationChime(appSettings.soundAlert);
      }
    });
  }

  if (timeZoneSelect) {
    timeZoneSelect.addEventListener("change", () => {
      const selected = timeZoneSelect.value;
      appSettings.timeZone = isValidTimeZone(selected) ? selected : "auto";
      saveAppSettings(appSettings);
      onTimeZoneChange();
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
      onScheduleChange();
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
        const ok = await onSyncClock();
        setStatusMessage(
          settingsStatusElement,
          ok ? "Clock synchronized." : "Clock synchronization failed. Using local clock.",
        );
      } finally {
        syncClockButton.disabled = false;
      }
    });
  }

  return { updateClockSyncStatus };
}
