import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";

const rootDir = path.resolve(import.meta.dirname, "..");
const dataSource = readFileSync(path.join(rootDir, "data.js"), "utf8");
const context = vm.createContext({});
vm.runInContext(`${dataSource}\nthis.__SCHEDULE_DATA__ = SCHEDULE_DATA;`, context);

const data = context.__SCHEDULE_DATA__;
const errors = [];

if (!data || !Array.isArray(data.maps) || !Array.isArray(data.modes)) {
  console.error("Invalid SCHEDULE_DATA structure.");
  process.exit(1);
}

const mapIds = new Set();
const assetDir = path.join(rootDir, "assets", "maps");
const expectedSuffixes = [".jxl", ".webp", "-thumb.jxl", "-thumb.webp"];

for (const map of data.maps) {
  if (!map.id || typeof map.id !== "string") {
    errors.push(`Map missing valid id: ${JSON.stringify(map)}`);
    continue;
  }
  if (mapIds.has(map.id)) {
    errors.push(`Duplicate map id: ${map.id}`);
  }
  mapIds.add(map.id);

  if (!map.name) {
    errors.push(`Map "${map.id}" is missing a name.`);
  }
  if (!/^#[0-9a-f]{6}$/i.test(map.color || "")) {
    errors.push(`Map "${map.id}" has invalid hex color: ${map.color}`);
  }

  for (const suffix of expectedSuffixes) {
    const assetPath = path.join(assetDir, `${map.id}${suffix}`);
    if (!existsSync(assetPath)) {
      errors.push(`Missing asset file: assets/maps/${map.id}${suffix}`);
    }
  }
}

const modeIds = new Set();
const panelIds = new Set();

for (const mode of data.modes) {
  if (!mode.id || modeIds.has(mode.id)) {
    errors.push(`Invalid or duplicate mode id: ${mode.id}`);
  }
  modeIds.add(mode.id);

  if (!mode.panelId || panelIds.has(mode.panelId)) {
    errors.push(`Invalid or duplicate mode panelId: ${mode.panelId}`);
  }
  panelIds.add(mode.panelId);

  if (typeof mode.defaultDurationMin !== "number" || mode.defaultDurationMin <= 0) {
    errors.push(`Mode "${mode.id}" has invalid defaultDurationMin: ${mode.defaultDurationMin}`);
  }
  if (typeof mode.defaultAnchorMs !== "number" || !Number.isFinite(mode.defaultAnchorMs)) {
    errors.push(`Mode "${mode.id}" has invalid defaultAnchorMs: ${mode.defaultAnchorMs}`);
  }
  if (!Array.isArray(mode.mapIds) || mode.mapIds.length === 0) {
    errors.push(`Mode "${mode.id}" has no mapIds.`);
    continue;
  }

  for (const mapId of mode.mapIds) {
    if (!mapIds.has(mapId)) {
      errors.push(`Mode "${mode.id}" references unknown mapId "${mapId}".`);
    }
  }
}

if (errors.length > 0) {
  for (const error of errors) {
    console.error(`ERROR: ${error}`);
  }
  process.exit(1);
}

console.log(
  `Validated ${data.maps.length} maps (${data.maps.length * expectedSuffixes.length} assets) and ${data.modes.length} modes.`,
);
