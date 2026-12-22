import { readdirSync } from "node:fs";
import path from "node:path";

export function listFiles(dir) {
  return readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile())
    .map((entry) =>
      path.relative(dir, path.join(entry.parentPath, entry.name)).replaceAll(path.sep, "/"),
    )
    .sort();
}

export function parseAppShellUrls(swSource) {
  const shellMatch = swSource.match(/const\s+APP_SHELL_URLS\s*=\s*\[([\s\S]*?)\]/);
  if (!shellMatch) return null;

  const cleaned = shellMatch[1].replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, "");
  return [...cleaned.matchAll(/"([^"]+)"|'([^']+)'/g)].map(
    (match) => match[1] ?? match[2],
  );
}

export function resolveWithin(rootDir, entry) {
  const resolved = path.resolve(rootDir, entry);
  return resolved === rootDir || resolved.startsWith(`${rootDir}${path.sep}`)
    ? resolved
    : null;
}
