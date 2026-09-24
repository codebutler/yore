// Wren mirrors the TypeScript tree: a generated class is imported from the
// Wren module named after the TypeScript module it was generated from.
//
//   the repo-relative path, extension dropped, a leading `js/` or `sdk/`
//   dropped, and a trailing `/index` dropped
//
//   js/time.ts            → "time"          import "time" for Time, Date
//   js/vfs/index.ts       → "vfs"           import "vfs" for VFS
//   js/scripting/bus.ts   → "scripting/bus"
//   sdk/std/json.ts       → "std/json"
//   sdk/system/files.ts   → "system/files"
//
// Nothing else decides a module: no tag, no table. Moving a TypeScript file
// moves its Wren classes with it.
//
// The module's service class is named after the file the same way (below):
// `sdk/system/files.ts` → `Files`. `@wren-service <Name>` overrides it,
// the naming exception for a file whose basename is not the class's name.
//
// Pure: used by the generator (js/wren/gen/) and its tests.

/** The Wren module a TypeScript module's classes are imported from. */
export function wrenModulePath(tsPath: string): string {
  const path = tsPath
    .replaceAll("\\", "/")
    .replace(/^\.\//, "")
    .replace(/\.(ts|tsx|js|mjs)$/, "")
    .replace(/^(js|sdk)\//, "");
  const module = path.replace(/\/index$/, "");
  if (!module || module === "index" || module === "main" || module === "js" || module === "sdk")
    throw new Error(`${tsPath}: no Wren module can be named after this path.`);
  return module;
}

/** The class a module's exported functions form, by the naming rule:
 *  its basename (an `index` file: its directory's) in PascalCase.
 *
 *    js/time.ts           → Time
 *    js/file-picker.ts    → FilePicker
 *    js/vfs/index.ts      → Vfs
 *    sdk/system/files.ts  → Files (module "system/files") */
export function wrenServiceName(tsPath: string): string {
  const module = wrenModulePath(tsPath);
  const base = module.slice(module.lastIndexOf("/") + 1);
  return base
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((w) => w[0]!.toUpperCase() + w.slice(1))
    .join("");
}
