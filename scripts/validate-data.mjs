import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { listFiles, parseAppShellUrls, resolveWithin } from "./sw-utils.mjs";

const rootDir = path.resolve(import.meta.dirname, "..", "public");
let data;
try {
  data = JSON.parse(readFileSync(path.join(rootDir, "data.json"), "utf8"));
} catch (error) {
  console.error(`Failed to parse public/data.json: ${error.message}`);
  process.exit(1);
}
const errors = [];
const ISO_UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?Z$/;
const RESERVED_PANEL_IDS = new Set(["overview", "settings"]);
const isNonEmptyString = (value) => typeof value === "string" && value.trim().length > 0;

if (!data || !Array.isArray(data.maps) || !Array.isArray(data.modes)) {
  console.error("Invalid public/data.json structure.");
  process.exit(1);
}

if (!isNonEmptyString(data.lastUpdated)) {
  errors.push("Missing or invalid lastUpdated string.");
}
if (!isNonEmptyString(data.gameVersion)) {
  errors.push("Missing or invalid gameVersion string.");
}

const mapIds = new Set();
const expectedAssets = new Set();
const assetDir = path.join(rootDir, "assets", "maps");
const expectedSuffixes = [".jxl", ".webp", "-thumb.jxl", "-thumb.webp"];
const existingAssets = statSync(assetDir, { throwIfNoEntry: false })?.isDirectory()
  ? new Set(listFiles(assetDir))
  : null;

if (!existingAssets) {
  errors.push("Missing directory: public/assets/maps");
}

for (const map of data.maps) {
  if (!isNonEmptyString(map.id)) {
    errors.push(`Map missing valid id: ${JSON.stringify(map)}`);
    continue;
  }
  if (mapIds.has(map.id)) {
    errors.push(`Duplicate map id: ${map.id}`);
  }
  mapIds.add(map.id);

  if (!isNonEmptyString(map.name)) {
    errors.push(`Map "${map.id}" is missing a valid name.`);
  }
  if (!/^#[0-9a-f]{6}$/i.test(map.color || "")) {
    errors.push(`Map "${map.id}" has invalid hex color: ${map.color}`);
  }

  for (const suffix of expectedSuffixes) {
    const fileName = `${map.id}${suffix}`;
    expectedAssets.add(fileName);
    if (existingAssets && !existingAssets.has(fileName)) {
      errors.push(`Missing asset file: public/assets/maps/${fileName}`);
    }
  }
}

if (existingAssets) {
  for (const fileName of existingAssets) {
    if (!expectedAssets.has(fileName)) {
      errors.push(`Orphan asset file: public/assets/maps/${fileName}`);
    }
  }
}

const modeIds = new Set();
const panelIds = new Set();

for (const mode of data.modes) {
  if (!isNonEmptyString(mode.id) || modeIds.has(mode.id)) {
    errors.push(`Invalid or duplicate mode id: ${mode.id}`);
  }
  modeIds.add(mode.id);

  if (!isNonEmptyString(mode.panelId) || panelIds.has(mode.panelId)) {
    errors.push(`Invalid or duplicate mode panelId: ${mode.panelId}`);
  } else if (RESERVED_PANEL_IDS.has(mode.panelId)) {
    errors.push(`Mode "${mode.id}" uses reserved panelId: ${mode.panelId}`);
  }
  panelIds.add(mode.panelId);

  if (!isNonEmptyString(mode.name)) {
    errors.push(`Mode "${mode.id}" is missing a valid name.`);
  }
  if (mode.navLabel !== undefined && !isNonEmptyString(mode.navLabel)) {
    errors.push(`Mode "${mode.id}" has invalid navLabel: ${mode.navLabel}`);
  }
  if (mode.group !== undefined && !isNonEmptyString(mode.group)) {
    errors.push(`Mode "${mode.id}" has invalid group: ${mode.group}`);
  }

  if (typeof mode.defaultDurationMin !== "number" || mode.defaultDurationMin <= 0) {
    errors.push(`Mode "${mode.id}" has invalid defaultDurationMin: ${mode.defaultDurationMin}`);
  }
  const hasIsoAnchor =
    typeof mode.defaultAnchor === "string" &&
    ISO_UTC_RE.test(mode.defaultAnchor) &&
    Number.isFinite(Date.parse(mode.defaultAnchor));
  if (!hasIsoAnchor) {
    errors.push(`Mode "${mode.id}" must have a valid ISO-8601 UTC defaultAnchor.`);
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

const swPath = path.join(rootDir, "service-worker.js");
let shellUrls = [];
const shellPaths = new Set();
const seenShellUrls = new Set();

if (!statSync(swPath, { throwIfNoEntry: false })?.isFile()) {
  errors.push("Missing file: public/service-worker.js");
} else {
  const swSource = readFileSync(swPath, "utf8");
  const parsedShellUrls = parseAppShellUrls(swSource);
  if (!parsedShellUrls) {
    errors.push("Could not find APP_SHELL_URLS array in public/service-worker.js.");
  } else {
    shellUrls = parsedShellUrls;

    for (const entry of shellUrls) {
      if (seenShellUrls.has(entry)) {
        errors.push(`Duplicate APP_SHELL_URLS entry in public/service-worker.js: ${entry}`);
        continue;
      }
      seenShellUrls.add(entry);

      const resolved = resolveWithin(rootDir, entry);
      if (!resolved) {
        errors.push(`APP_SHELL_URLS entry escapes public directory: ${entry}`);
        continue;
      }
      if (!statSync(resolved, { throwIfNoEntry: false })) {
        errors.push(`Missing file referenced in public/service-worker.js APP_SHELL_URLS: ${entry}`);
      }
      if (resolved !== rootDir) {
        shellPaths.add(path.relative(rootDir, resolved).replaceAll(path.sep, "/"));
      }
    }
  }
}

function readDirectoryFiles(relDir) {
  const fullDir = path.resolve(rootDir, relDir);
  if (!statSync(fullDir, { throwIfNoEntry: false })?.isDirectory()) {
    errors.push(`Missing directory: public/${relDir}`);
    return null;
  }
  return listFiles(fullDir);
}

const jsFiles = readDirectoryFiles("js") ?? [];
const fontDirFiles = readDirectoryFiles("assets/fonts");
const fontFiles = fontDirFiles?.filter((file) => file.endsWith(".woff2")) ?? [];

if (fontDirFiles) {
  if (fontFiles.length === 0) {
    errors.push("No .woff2 font files found in public/assets/fonts/.");
  }
  if (!fontDirFiles.includes("OFL.txt")) {
    errors.push("Missing font license file: public/assets/fonts/OFL.txt");
  }
}

for (const [relDir, files, label] of [
  ["js", jsFiles, "File in public/js/"],
  ["assets/fonts", fontFiles, "Font file"],
]) {
  for (const relFile of files) {
    const relPath = `${relDir}/${relFile}`;
    if (!shellPaths.has(relPath)) {
      errors.push(`${label} missing from public/service-worker.js APP_SHELL_URLS: ./${relPath}`);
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
  `Validated ${data.maps.length} maps (${expectedAssets.size} expected assets), ${data.modes.length} modes, ${jsFiles.length} js/ files, and ${fontFiles.length} font file(s) against ${shellUrls.length} APP_SHELL_URLS entries.`,
);
