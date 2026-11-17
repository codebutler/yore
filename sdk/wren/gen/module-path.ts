import { defined as checkedInvariant } from "../invariants.ts";
// Wren mirrors the TypeScript tree: a generated class is imported from the
// Wren module named after the TypeScript module it was generated from.
//
//   the repo-relative path, extension dropped, a leading `sdk/` dropped,
//   and a trailing `/index` dropped
//
//   sdk/std/time.ts              → "std/time"     import "std/time" for Time, Date
//   sdk/system/files.ts          → "system/files" import "system/files" for Files
//   sdk/system/scripting/bus.ts  → "system/scripting/bus"
//
// Nothing else decides a module: no tag, no table. Moving a TypeScript file
// moves its Wren classes with it.
//
// One exception: an app's own service. `apps/<id>/wren.ts` is the module
// `<id>` (`apps/atlas/wren.ts` → `import "atlas" for Atlas`), generated into
// `sdk/wren/generated/apps/<id>/`. No other file under `apps/` names a module.
//
// The module's service class is named after the file the same way (below):
// `sdk/system/files.ts` → `Files`. `@wren-service <Name>` overrides it,
// the naming exception for a file whose basename is not the class's name.
//
// Pure: used by the generator (sdk/wren/gen/) and its tests.

/** An app's service file, `apps/<id>/wren.ts`. */
const APP_SERVICE = /^apps\/([a-z0-9][a-z0-9-]*)\/wren\.tsx?$/;

const normalized = (tsPath: string) => tsPath.replaceAll("\\", "/").replace(/^\.\//, "");

/** The app id whose Wren service `tsPath` is (`apps/atlas/wren.ts` → "atlas"),
 *  or null for any other file. */
export function appOfServiceFile(tsPath: string): string | null {
  return APP_SERVICE.exec(normalized(tsPath))?.[1] ?? null;
}

/** The Wren module a TypeScript module's classes are imported from. */
export function wrenModulePath(tsPath: string): string {
  const app = appOfServiceFile(tsPath);
  if (app) return app;
  if (normalized(tsPath).startsWith("apps/"))
    throw new Error(
      `${tsPath}: an app's Wren classes are declared in its service file, apps/<id>/wren.ts.`,
    );
  const path = normalized(tsPath)
    .replace(/\.(ts|tsx|js|mjs)$/, "")
    .replace(/^sdk\//, "");
  const module = path.replace(/\/index$/, "");
  if (!module || module === "index" || module === "main" || module === "sdk")
    throw new Error(`${tsPath}: no Wren module can be named after this path.`);
  return module;
}

/** The class a module's exported functions form, by the naming rule:
 *  its basename (an `index` file: its directory's) in PascalCase.
 *
 *    sdk/std/timers.ts                          → Timers
 *    sdk/system/dialog/internal/file-picker.ts  → FilePicker
 *    sdk/system/files/index.ts                  → Files
 *    sdk/system/files.ts                        → Files (module "system/files") */
export function wrenServiceName(tsPath: string): string {
  const module = wrenModulePath(tsPath);
  const base = module.slice(module.lastIndexOf("/") + 1);
  return base
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((w) => checkedInvariant(w[0], "required w[0]").toUpperCase() + w.slice(1))
    .join("");
}
