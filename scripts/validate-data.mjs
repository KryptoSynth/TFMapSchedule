import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

const rootDir = path.resolve(import.meta.dirname, "..");
let data;
try {
  data = JSON.parse(readFileSync(path.join(rootDir, "data.json"), "utf8"));
} catch (error) {
  console.error(`Failed to parse data.json: ${error.message}`);
  process.exit(1);
}
const errors = [];
const ISO_UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?Z$/;

if (!data || !Array.isArray(data.maps) || !Array.isArray(data.modes)) {
  console.error("Invalid data.json structure.");
  process.exit(1);
}

if (typeof data.lastUpdated !== "string" || !data.lastUpdated.trim()) {
  errors.push("Missing or invalid lastUpdated string.");
}
if (typeof data.gameVersion !== "string" || !data.gameVersion.trim()) {
  errors.push("Missing or invalid gameVersion string.");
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

  if (
    mode.group !== undefined &&
    (typeof mode.group !== "string" || !mode.group.trim())
  ) {
    errors.push(`Mode "${mode.id}" has invalid group: ${mode.group}`);
  }

  if (typeof mode.defaultDurationMin !== "number" || mode.defaultDurationMin <= 0) {
    errors.push(`Mode "${mode.id}" has invalid defaultDurationMin: ${mode.defaultDurationMin}`);
  }
  const hasIsoAnchor =
    typeof mode.defaultAnchor === "string" &&
    ISO_UTC_RE.test(mode.defaultAnchor) &&
    Number.isFinite(Date.parse(mode.defaultAnchor));
  const hasNumericAnchor =
    typeof mode.defaultAnchorMs === "number" && Number.isFinite(mode.defaultAnchorMs);
  if (!hasIsoAnchor && !hasNumericAnchor) {
    errors.push(`Mode "${mode.id}" must have a valid ISO-8601 UTC defaultAnchor (or numeric defaultAnchorMs).`);
  }
  if (
    mode.defaultMapIndex !== undefined &&
    (!Number.isInteger(mode.defaultMapIndex) || mode.defaultMapIndex < 0)
  ) {
    errors.push(`Mode "${mode.id}" has invalid defaultMapIndex: ${mode.defaultMapIndex}`);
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
