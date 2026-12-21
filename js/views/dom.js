import { createHeroPicture, createOverviewThumbPicture } from "../artwork.js";
import { formatCountdown } from "../clock.js";
import { OVERVIEW_PANEL_ID, SETTINGS_PANEL_ID } from "../constants.js";
import { getRotation } from "../schedule.js";
import { readModeNotifications } from "../storage.js";

export function updateDocumentTitle(now, { activeRuntime, selectedPanelId, dynamicTitle, defaultTitle }) {
  if (!dynamicTitle) {
    if (document.title !== defaultTitle) {
      document.title = defaultTitle;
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

  if (selectedPanelId === OVERVIEW_PANEL_ID) {
    document.title = `Overview · ${defaultTitle}`;
    return;
  }
  if (selectedPanelId === SETTINGS_PANEL_ID) {
    document.title = `Settings · ${defaultTitle}`;
    return;
  }

  document.title = defaultTitle;
}

export function syncNotificationButton(button, map, enabled) {
  button.setAttribute("aria-pressed", String(enabled));
  button.setAttribute(
    "aria-label",
    `${enabled ? "Disable" : "Enable"} notifications for ${map.name}`,
  );
  button.title = enabled
    ? `Notifications enabled for ${map.name}`
    : `Notify when ${map.name} becomes active`;
}

export function makeNotificationButton(map) {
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

function createModePanelElement(mode) {
  const panel = document.createElement("section");
  panel.className = "mode-panel";
  panel.id = mode.panelId;
  panel.dataset.modePanel = mode.id;
  panel.hidden = true;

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
    createHeroPicture("low"),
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

function createOverviewPanelElement(modes) {
  const overviewCardsByModeId = new Map();
  const panel = document.createElement("section");
  panel.className = "mode-panel overview-panel";
  panel.id = OVERVIEW_PANEL_ID;
  panel.dataset.tabPanel = OVERVIEW_PANEL_ID;
  panel.setAttribute("aria-label", "All modes overview");

  const grid = document.createElement("div");
  grid.className = "overview-grid";

  for (const mode of modes) {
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
      artwork: {
        currentImage: firstThumb.image,
        nextImage: secondThumb.image,
        activeImage: firstThumb.image,
        request: 0,
      },
      currentName,
      timer,
      nextText,
      progress,
      renderedMapId: null,
    });
  }

  panel.append(grid);
  return { overviewPanel: panel, overviewCardsByModeId };
}

export function buildModeShell({ modeNav, modePanelsContainer, settingsPanel, modes }) {
  const navFragment = document.createDocumentFragment();
  const panelFragment = document.createDocumentFragment();

  const { overviewPanel, overviewCardsByModeId } = createOverviewPanelElement(modes);
  panelFragment.append(overviewPanel);

  const overviewLink = document.createElement("a");
  overviewLink.className = "mode-link";
  overviewLink.href = `#${OVERVIEW_PANEL_ID}`;
  overviewLink.textContent = "Overview";
  overviewLink.setAttribute("aria-current", "page");
  navFragment.append(overviewLink);

  for (const mode of modes) {
    const link = document.createElement("a");
    link.className = "mode-link";
    link.href = `#${mode.panelId}`;
    link.textContent = mode.navLabel;
    navFragment.append(link);

    panelFragment.append(createModePanelElement(mode));
  }

  if (settingsPanel) {
    const settingsLink = document.createElement("a");
    settingsLink.className = "mode-link";
    settingsLink.href = `#${SETTINGS_PANEL_ID}`;
    settingsLink.textContent = "Settings";
    navFragment.append(settingsLink);
  }

  modeNav.replaceChildren(navFragment);
  modePanelsContainer.replaceChildren(panelFragment);
  const modeLinks = [...modeNav.querySelectorAll(".mode-link")];
  const modePanels = [
    ...modePanelsContainer.querySelectorAll("[data-mode-panel]"),
    overviewPanel,
    ...(settingsPanel ? [settingsPanel] : []),
  ];

  return { overviewPanel, overviewCardsByModeId, modeLinks, modePanels };
}

function bindMapListEvents(runtime, onToggleNotification) {
  runtime.elements.mapList.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-action]");
    if (!button) return;

    const map = runtime.byId.get(button.dataset.mapId);
    if (!map) return;

    if (button.dataset.action === "toggle-notification") {
      onToggleNotification(runtime, map);
    }
  });
}

export function createModeRuntime(mode, isInitialActive, now, onToggleNotification) {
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
    heroArtwork: {
      currentImage: elements.currentImage,
      nextImage: elements.nextImage,
      activeImage: elements.currentImage,
      request: 0,
    },
    elements,
  };

  runtime.lastNotificationSlot = getRotation(runtime, now).slot;
  runtime.lastLeadNotificationSlot = runtime.lastNotificationSlot;

  buildMapList(runtime, isInitialActive);
  bindMapListEvents(runtime, onToggleNotification);

  return runtime;
}
