// Wren mirrors the TypeScript tree: a generated class is imported from the
// Wren module named after the TypeScript module it was generated from.
//
//   the repo-relative path, extension dropped, a leading `js/` dropped,
//   and a trailing `/index` dropped
//
//   js/time.ts            → "time"          import "time" for Time, Date
//   js/vfs/index.ts       → "vfs"           import "vfs" for VFS
//   js/scripting/bus.ts   → "scripting/bus"
//   sdk/platform/audio.ts → "sdk/platform/audio"
//
// Nothing else decides a module: no tag, no table. Moving a TypeScript file
// moves its Wren classes with it.
//
// Pure: used by the generator (js/wren/gen/) and its tests.

/** The Wren module a TypeScript module's classes are imported from. */
export function wrenModulePath(tsPath: string): string {
  const path = tsPath
    .replaceAll("\\", "/")
    .replace(/^\.\//, "")
    .replace(/\.(ts|tsx|js|mjs)$/, "")
    .replace(/\/index$/, "");
  const module = path.startsWith("js/") ? path.slice(3) : path;
  if (!module || module === "index" || module === "main")
    throw new Error(`${tsPath}: no Wren module can be named after this path.`);
  return module;
}
