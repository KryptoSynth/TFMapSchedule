import { loadAndDecodeHeroImage, updateArtwork } from "../artwork.js";
import { formatCountdown, formatLocalTime } from "../clock.js";
import { HERO_PRELOAD_LEAD_MS } from "../constants.js";
import { getRotation, positiveModulo } from "../schedule.js";
import { updateDocumentTitle } from "./dom.js";

export function renderModeRotation(runtime, now, ctx) {
  const { activeRuntime, instant = false } = ctx;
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

      updateArtwork(runtime.heroArtwork, currentMap, {
        instant,
        initialFetchPriority: runtime === activeRuntime ? "high" : "low",
        isInitial: !runtime.renderedCurrentMapId,
        isCurrent: () => runtime.renderedCurrentMapId === currentMap.id,
      });
      runtime.currentMapColor = currentMap.color;
      runtime.renderedCurrentMapId = currentMap.id;

      if (runtime === activeRuntime) {
        document.documentElement.style.setProperty("--accent", currentMap.color);
      }
    } else if (instant && runtime.heroArtwork.activeImage.dataset.source !== currentMap.id) {
      updateArtwork(runtime.heroArtwork, currentMap, {
        instant: true,
        isCurrent: () => runtime.renderedCurrentMapId === currentMap.id,
      });
    }
  } else if (instant && runtime.heroArtwork.activeImage.dataset.source !== currentMap.id) {
    updateArtwork(runtime.heroArtwork, currentMap, {
      instant: true,
      isCurrent: () => runtime.renderedCurrentMapId === currentMap.id,
    });
  }

  if (
    !document.hidden &&
    runtime === activeRuntime &&
    rotation.remainingMs <= HERO_PRELOAD_LEAD_MS &&
    runtime.heroArtwork.activeImage.dataset.source === currentMap.id
  ) {
    const { currentImage, nextImage } = runtime.heroArtwork;
    const inactiveImage = runtime.heroArtwork.activeImage === currentImage ? nextImage : currentImage;
    if (inactiveImage.dataset.source !== nextMap.id) {
      void loadAndDecodeHeroImage(inactiveImage, nextMap).catch(() => {});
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
      ? "Active now"
      : `Active in ${formatCountdown(timeToTurn)} · ${localTimeText}`;
    if (mapEntries[i].countdown.textContent !== countdownText) {
      mapEntries[i].countdown.textContent = countdownText;
    }
  }

  if (runtime === activeRuntime) {
    updateDocumentTitle(now, ctx);
  }
}
