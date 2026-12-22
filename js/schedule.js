import { SCHEDULE_DATA_URL } from "./constants.js";

export async function fetchScheduleData({ bypassCache = false } = {}) {
  const response = await fetch(SCHEDULE_DATA_URL, {
    ...(bypassCache ? { cache: "no-store", headers: { Accept: "application/json" } } : {}),
    signal: AbortSignal.timeout(8_000),
  });

  if (!response.ok) {
    throw new Error(`Failed to load ${SCHEDULE_DATA_URL} (HTTP ${response.status}).`);
  }

  return response.json();
}

export function parseAnchorMs(spec) {
  if (typeof spec.defaultAnchor === "string") {
    const parsed = Date.parse(spec.defaultAnchor);
    if (Number.isFinite(parsed)) return parsed;
  }
  return Number.isFinite(spec.defaultAnchorMs) ? spec.defaultAnchorMs : NaN;
}

export function positiveModulo(value, length) {
  return ((value % length) + length) % length;
}

function getModeScheduleSignature(mode) {
  const cycleMs = mode.defaultDurationMs * mode.maps.length;
  const phaseMs = positiveModulo(
    mode.defaultAnchorMs - mode.defaultMapIndex * mode.defaultDurationMs,
    cycleMs,
  );
  return JSON.stringify([
    mode.defaultDurationMs,
    phaseMs,
    mode.maps.map((map) => map.id),
  ]);
}

function groupModes(rawModes) {
  const grouped = [];
  const clustersByKey = new Map();

  for (const mode of rawModes) {
    if (!mode.group) {
      grouped.push({ ...mode, aliasPanelIds: [mode.panelId] });
      continue;
    }

    const key = `${mode.group}::${getModeScheduleSignature(mode)}`;
    let cluster = clustersByKey.get(key);
    if (!cluster) {
      cluster = [];
      clustersByKey.set(key, cluster);
      grouped.push(cluster);
    }
    cluster.push(mode);
  }

  return grouped.map((entry) => {
    if (!Array.isArray(entry)) return entry;
    if (entry.length === 1) {
      return { ...entry[0], aliasPanelIds: [entry[0].panelId] };
    }
    const primary = entry.find((mode) => mode.id === mode.group) ?? entry[0];
    return {
      ...primary,
      name: entry.map((mode) => mode.name).join("/"),
      navLabel: entry.map((mode) => mode.navLabel).join("/"),
      aliasPanelIds: entry.map((mode) => mode.panelId),
    };
  });
}

export function buildModes(scheduleData) {
  const mapsById = new Map(scheduleData.maps.map((map) => [map.id, map]));
  const rawModes = scheduleData.modes
    .map((spec) => ({
      id: spec.id,
      panelId: spec.panelId,
      name: spec.name,
      navLabel: spec.navLabel || spec.name,
      group: typeof spec.group === "string" && spec.group.trim() ? spec.group.trim() : null,
      defaultDurationMs: spec.defaultDurationMin * 60_000,
      defaultAnchorMs: parseAnchorMs(spec),
      defaultMapIndex: spec.defaultMapIndex ?? 0,
      maps: spec.mapIds.map((id) => mapsById.get(id)).filter(Boolean),
    }))
    .filter(
      (mode) =>
        mode.maps.length > 0 &&
        mode.defaultDurationMs > 0 &&
        Number.isFinite(mode.defaultAnchorMs),
    );

  const modes = groupModes(rawModes);
  const panelAliases = new Map();
  for (const mode of modes) {
    for (const alias of mode.aliasPanelIds) {
      panelAliases.set(alias, mode.panelId);
    }
  }

  return { modes, panelAliases };
}

export function getRotation(runtime, now) {
  const { defaultAnchorMs, defaultMapIndex, defaultDurationMs, maps } = runtime.mode;
  const elapsedMs = now - defaultAnchorMs;
  const slot = Math.floor(elapsedMs / defaultDurationMs);
  const elapsedInSlotMs = positiveModulo(elapsedMs, defaultDurationMs);
  const remainingMs = defaultDurationMs - elapsedInSlotMs;
  const currentIndex = positiveModulo(defaultMapIndex + slot, maps.length);

  return {
    currentIndex,
    slot,
    elapsedInSlotMs,
    remainingMs,
    durationMs: defaultDurationMs,
    progress: (elapsedInSlotMs / defaultDurationMs) * 100,
  };
}
