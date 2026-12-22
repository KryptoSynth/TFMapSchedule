import { createHash } from "node:crypto";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { listFiles, parseAppShellUrls, resolveWithin } from "./sw-utils.mjs";

const CACHE_PATTERNS = {
  shell: /const\s+APP_SHELL_CACHE_NAME\s*=\s*["'][^"']+["'];/,
  maps: /const\s+MAP_ASSETS_CACHE_NAME\s*=\s*["'][^"']+["'];/,
};

function hashEntry(hash, key, filePath) {
  hash.update(`${key}\0`);
  if (statSync(filePath).isFile()) {
    hash.update(readFileSync(filePath));
  }
  hash.update("\0");
}

const targetDir = path.resolve(process.argv[2] ?? path.resolve(import.meta.dirname, "..", "public"));
const swPath = path.join(targetDir, "service-worker.js");
const swSource = readFileSync(swPath, "utf8");

if (!CACHE_PATTERNS.shell.test(swSource)) {
  throw new Error("Could not find APP_SHELL_CACHE_NAME in service-worker.js.");
}
if (!CACHE_PATTERNS.maps.test(swSource)) {
  throw new Error("Could not find MAP_ASSETS_CACHE_NAME in service-worker.js.");
}

const shellUrls = parseAppShellUrls(swSource)?.sort();
if (!shellUrls) {
  throw new Error("Could not find APP_SHELL_URLS in service-worker.js.");
}

const mapsDir = path.join(targetDir, "assets", "maps");
if (!statSync(mapsDir, { throwIfNoEntry: false })?.isDirectory()) {
  throw new Error("Could not find assets/maps directory.");
}

const mapFiles = listFiles(mapsDir);
if (mapFiles.length === 0) {
  throw new Error("No map asset files found in assets/maps/.");
}

const shellHash = createHash("sha256");
const normalizedSw = swSource
  .replace(CACHE_PATTERNS.shell, 'const APP_SHELL_CACHE_NAME = "__HASH__";')
  .replace(CACHE_PATTERNS.maps, 'const MAP_ASSETS_CACHE_NAME = "__HASH__";');
shellHash.update(`service-worker.js\0${normalizedSw}\0`);

for (const entry of shellUrls) {
  const resolved = resolveWithin(targetDir, entry);
  if (!resolved) {
    throw new Error(`APP_SHELL_URLS entry escapes target directory: ${entry}`);
  }
  hashEntry(shellHash, entry, resolved);
}

const mapsHash = createHash("sha256");
for (const relPath of mapFiles) {
  hashEntry(mapsHash, relPath, path.join(mapsDir, relPath));
}

const nextShellCacheName = `tf-map-schedule-shell-${shellHash.digest("hex").slice(0, 12)}`;
const nextMapsCacheName = `tf-map-schedule-maps-${mapsHash.digest("hex").slice(0, 12)}`;
const updated = swSource
  .replace(CACHE_PATTERNS.shell, `const APP_SHELL_CACHE_NAME = "${nextShellCacheName}";`)
  .replace(CACHE_PATTERNS.maps, `const MAP_ASSETS_CACHE_NAME = "${nextMapsCacheName}";`);

writeFileSync(swPath, updated);
console.log(`Stamped ${nextShellCacheName} and ${nextMapsCacheName}`);