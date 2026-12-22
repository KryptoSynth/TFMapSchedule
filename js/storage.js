import { STORAGE_KEY, VALID_LEAD_TIMES } from "./constants.js";

export function readStorage(key) {
  try {
    return JSON.parse(localStorage.getItem(key));
  } catch {
    return null;
  }
}

export function writeStorage(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

export function readModeNotifications(mode) {
  const saved = readStorage(`${STORAGE_KEY}:notifications:${mode.id}`);
  if (saved?.version !== 1 || !Array.isArray(saved.mapIds)) return new Set();

  const validIds = new Set(mode.maps.map(({ id }) => id));
  return new Set(saved.mapIds.filter((id) => validIds.has(id)));
}

export function saveModeNotifications(runtime) {
  return writeStorage(`${STORAGE_KEY}:notifications:${runtime.mode.id}`, {
    version: 1,
    mapIds: [...runtime.notificationMapIds],
  });
}

export function isValidTimeZone(timeZone) {
  if (typeof timeZone !== "string" || !timeZone || timeZone === "auto") return false;
  try {
    new Intl.DateTimeFormat(undefined, { timeZone });
    return true;
  } catch {
    return false;
  }
}

export function readAppSettings() {
  const saved = readStorage(`${STORAGE_KEY}:settings`);
  const leadTimeSec = Number(saved?.leadTimeSec);
  return {
    dynamicTitle: saved?.dynamicTitle !== false,
    leadTimeSec: VALID_LEAD_TIMES.includes(leadTimeSec) ? leadTimeSec : 0,
    soundAlert: saved?.soundAlert === true,
    timeZone: isValidTimeZone(saved?.timeZone) ? saved.timeZone : "auto",
  };
}

export function saveAppSettings(appSettings) {
  return writeStorage(`${STORAGE_KEY}:settings`, {
    version: 1,
    ...appSettings,
  });
}
