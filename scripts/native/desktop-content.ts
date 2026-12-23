// The repository files a packaged desktop carries for its programs to read by
// path at run time: the macOS package (package-compiled-desktop.mjs), the
// single-file executable (build-single-desktop.ts) and the iOS app
// (build-ios-desktop.ts) all stage this one list.
//
// Whole roots serve the static volumes, wallpapers, engines and fonts. What
// lies outside them is carried only when something says it reads it: an app's
// manifest (`content`, sdk/system/apps/internal/app-registry-types.ts) or the
// Wren library the editors share (LIBRARY_CONTENT). docs/ is not a root: most
// of it is plans, specs and evidence that no program opens.
import { relative } from "node:path";
import { fileURLToPath } from "node:url";
import { LIBRARY_CONTENT } from "../../sdk/wren/language/library.ts";
import { APP_TABLE } from "../../shell/app-table.ts";
import { repository } from "./scriptc/standalone/build.ts";

const CONTENT_ROOTS: ReadonlySet<string> = new Set([
  "apps",
  "sdk",
  "shell",
  "vendor",
  "fonts",
  "img",
  "documents",
  "music",
  "roms",
  "data",
  "soundfonts",
  "templates",
  "web",
  "blog",
]);

/** Everything a manifest or the Wren library declares, as repository paths; a
 *  folder ends in `/`. */
function declared(): string[] {
  return [
    ...Object.values(APP_TABLE).flatMap((manifest) => manifest.content ?? []),
    ...LIBRARY_CONTENT.map(({ href }) => {
      const path = relative(repository, fileURLToPath(href));
      return href.endsWith("/") ? `${path}/` : path;
    }),
  ];
}

/** The tracked files (`git ls-files`) a packaged desktop carries: no tests or
 *  fixtures, and no TypeScript unless the package runs it from source files. A
 *  declared path that names no tracked file fails the build. */
export function desktopContentFiles(
  tracked: readonly string[],
  options: Readonly<{ typescript?: boolean }> = {},
): string[] {
  const names = declared();
  const matches = (path: string, name: string) =>
    name.endsWith("/") ? path.startsWith(name) : path === name;
  for (const name of names)
    if (!tracked.some((path) => matches(path, name)))
      throw new Error(`Declared content is not a tracked file: ${name}`);
  return tracked.filter(
    (path) =>
      (CONTENT_ROOTS.has(path.split("/")[0] ?? "") || names.some((name) => matches(path, name))) &&
      !/(?:^|\/)(?:test-fixtures|fixtures)\//.test(path) &&
      !/\.(?:test|spec)\.[^/]+$/.test(path) &&
      (options.typescript === true || !/\.tsx?$/.test(path)),
  );
}
