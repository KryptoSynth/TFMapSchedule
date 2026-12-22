import { syncArtworkAndPreload } from "../artwork.js";
import { formatCountdown, formatLocalTime } from "../clock.js";
import { getRotation } from "../schedule.js";
import { setText, updateDocumentTitle } from "./dom.js";

export function renderOverview(now, ctx) {
  const { runtimesByPanelId, overviewCardsByModeId, overviewActive, instant = false } = ctx;

  for (const runtime of runtimesByPanelId.values()) {
    const refs = overviewCardsByModeId.get(runtime.mode.id);
    if (!refs) continue;

    const rotation = getRotation(runtime, now);
    const maps = runtime.mode.maps;
    const currentMap = maps[rotation.currentIndex];
    const nextMap = maps[(rotation.currentIndex + 1) % maps.length];
    const mapChanged = refs.renderedMapId !== currentMap.id;
    const isInitial = !refs.renderedMapId;

    if (mapChanged) {
      refs.currentName.textContent = currentMap.name;
      refs.card.style.setProperty("--map-color", currentMap.color);
      refs.card.style.setProperty("--next-map-color", nextMap.color);
      refs.progress.style.setProperty("--current-map-color", currentMap.color);
      refs.progress.style.setProperty("--next-map-color", nextMap.color);
      refs.renderedMapId = currentMap.id;
    }

    syncArtworkAndPreload(refs.artwork, currentMap, nextMap, {
      mapChanged,
      suffix: "-thumb",
      instant,
      isInitial,
      isCurrent: () => refs.renderedMapId === currentMap.id,
      remainingMs: rotation.remainingMs,
      canPreload: !document.hidden && overviewActive,
    });

    setText(refs.timer, formatCountdown(rotation.remainingMs));
    setText(refs.nextText, `Up Next: ${nextMap.name} · ${formatLocalTime(now + rotation.remainingMs)}`);
    refs.progress.value = rotation.progress;
  }

  updateDocumentTitle(now, ctx);
}
