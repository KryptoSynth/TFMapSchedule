import { syncArtworkAndPreload } from "../artwork.js";
import { formatCountdown, formatLocalTime } from "../clock.js";
import { getRotation, positiveModulo } from "../schedule.js";
import { setText, updateDocumentTitle } from "./dom.js";

export function renderModeRotation(runtime, now, ctx) {
  const { activeRuntime, instant = false } = ctx;
  const rotation = getRotation(runtime, now);
  const maps = runtime.mode.maps;
  const currentMap = maps[rotation.currentIndex];
  const nextMap = maps[(rotation.currentIndex + 1) % maps.length];
  const mapChanged = runtime.renderedCurrentMapId !== currentMap.id;
  const isInitial = !runtime.renderedCurrentMapId;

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

    if (mapChanged) {
      runtime.elements.currentName.textContent = currentMap.name;
      runtime.elements.art.style.setProperty("--map-color", currentMap.color);
      runtime.elements.progress.style.setProperty("--current-map-color", currentMap.color);
      runtime.currentMapColor = currentMap.color;
      runtime.renderedCurrentMapId = currentMap.id;

      if (runtime === activeRuntime) {
        document.documentElement.style.setProperty("--accent", currentMap.color);
      }
    }
  }

  syncArtworkAndPreload(runtime.heroArtwork, currentMap, nextMap, {
    mapChanged,
    instant,
    initialFetchPriority: runtime === activeRuntime ? "high" : "low",
    isInitial,
    isCurrent: () => runtime.renderedCurrentMapId === currentMap.id,
    remainingMs: rotation.remainingMs,
    canPreload: !document.hidden && runtime === activeRuntime,
  });

  setText(runtime.elements.nextCountdown, formatCountdown(rotation.remainingMs));
  runtime.elements.progress.value = rotation.progress;

  const { mapEntries } = runtime;
  const count = mapEntries.length;
  for (let i = 0; i < count; i += 1) {
    const distance = positiveModulo(i - rotation.currentIndex, count);
    let countdownText;
    if (distance === 0) {
      countdownText = "Active now";
    } else {
      const timeToTurn = rotation.remainingMs + (distance - 1) * rotation.durationMs;
      countdownText = `Active in ${formatCountdown(timeToTurn)} · ${formatLocalTime(now + timeToTurn)}`;
    }
    setText(mapEntries[i].countdown, countdownText);
  }

  if (runtime === activeRuntime) {
    updateDocumentTitle(now, ctx);
  }
}
