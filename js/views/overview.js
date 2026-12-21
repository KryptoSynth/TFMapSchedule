import { loadAndDecodeHeroImage, updateArtwork } from "../artwork.js";
import { formatCountdown, formatLocalTime } from "../clock.js";
import { HERO_PRELOAD_LEAD_MS } from "../constants.js";
import { getRotation } from "../schedule.js";
import { updateDocumentTitle } from "./dom.js";

export function renderOverview(now, ctx) {
  const { runtimesByPanelId, overviewCardsByModeId, overviewActive, instant = false } = ctx;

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
      updateArtwork(refs.artwork, currentMap, {
        suffix: "-thumb",
        instant,
        isInitial: !refs.renderedMapId,
        isCurrent: () => refs.renderedMapId === currentMap.id,
      });
      refs.renderedMapId = currentMap.id;
    } else if (instant && refs.artwork.activeImage.dataset.source !== currentMap.id) {
      updateArtwork(refs.artwork, currentMap, {
        suffix: "-thumb",
        instant: true,
        isCurrent: () => refs.renderedMapId === currentMap.id,
      });
    }

    if (
      !document.hidden &&
      overviewActive &&
      rotation.remainingMs <= HERO_PRELOAD_LEAD_MS &&
      refs.artwork.activeImage.dataset.source === currentMap.id
    ) {
      const { currentImage, nextImage } = refs.artwork;
      const inactiveImage = refs.artwork.activeImage === currentImage ? nextImage : currentImage;
      if (inactiveImage.dataset.source !== nextMap.id) {
        void loadAndDecodeHeroImage(inactiveImage, nextMap, "-thumb").catch(() => {});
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

  updateDocumentTitle(now, ctx);
}
