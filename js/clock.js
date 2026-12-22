import {
  CLOCK_SYNC_INTERVAL_MS,
  CLOCK_SYNC_SAMPLE_COUNT,
  CLOCK_SYNC_TIMEOUT_MS,
  TIME_API_URL,
} from "./constants.js";

let localTimeFormatter = null;
let longTimeZoneFormatter = null;
const localTimeCache = new Map();
const MAX_LOCAL_TIME_CACHE_SIZE = 256;

export function updateTimeZoneFormatters(timeZoneSetting) {
  localTimeCache.clear();
  const timeZone = timeZoneSetting !== "auto" ? timeZoneSetting : undefined;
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

export function formatCountdown(milliseconds) {
  const totalSeconds = Math.max(0, Math.ceil(milliseconds / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const two = (value) => String(value).padStart(2, "0");

  return hours > 0 ? `${hours}:${two(minutes)}:${two(seconds)}` : `${two(minutes)}:${two(seconds)}`;
}

export function formatLocalTime(epochMs) {
  const minuteKey = Math.floor(epochMs / 60_000);
  const cached = localTimeCache.get(minuteKey);
  if (cached !== undefined) return cached;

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

  const formatted = parts.map((part) => part.value).join("");
  if (localTimeCache.size >= MAX_LOCAL_TIME_CACHE_SIZE) {
    localTimeCache.clear();
  }
  localTimeCache.set(minuteKey, formatted);
  return formatted;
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

export function createClock({ onSync, onStatus } = {}) {
  let synchronizedClock = null;
  let clockSyncPromise = null;

  function getCurrentTime() {
    if (!synchronizedClock) return Date.now();

    return synchronizedClock.epochMs
      + (performance.now() - synchronizedClock.performanceMs);
  }

  function isSynced() {
    return synchronizedClock !== null;
  }

  async function synchronize({ force = false } = {}) {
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
        onSync?.({ isInitialSync, previousNow, now });
        onStatus?.(true);
        return true;
      } catch (error) {
        console.warn("Internet clock synchronization failed:", error);
        onStatus?.(false);
        return false;
      }
    })().finally(() => {
      clockSyncPromise = null;
    });

    return clockSyncPromise;
  }

  return { getCurrentTime, isSynced, synchronize };
}
