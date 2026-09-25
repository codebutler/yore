// The scripting system's program-facing pieces: the Dictionary's model (what
// Scribe and Wrench list), the per-app permission preference key, the
// object-model documentation types, and safeJsonable (a value a script may
// receive). Implementation lives under scripting/internal/.

export type { ObjectModelClass } from "./scripting/internal/object-model-doc.ts";
export { buildDictionaryTree } from "./scripting/internal/dictionary-model.ts";
export type {
  AppsRegistry,
  DictGroup,
  DictItem,
  Snippet,
} from "./scripting/internal/dictionary-model.ts";
export {
  PERMISSIONS_PREF_KEY,
  loadPermissions,
  setPermission,
  type SavedPermission,
} from "./scripting/internal/permissions.ts";
export { safeJsonable } from "./scripting/internal/safe-jsonable.ts";
export { madeAppNameProblem } from "./scripting/internal/droplet-manifest.ts";
