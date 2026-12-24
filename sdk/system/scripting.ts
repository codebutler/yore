// The scripting system's program-facing pieces: the Dictionary's model (what
// Scribe and Wrench list), the per-app permission preference key, and
// safeJsonable (a value a script may receive). Implementation lives under scripting/internal/.

export { buildDictionaryTree } from "./scripting/internal/dictionary-model.ts";
export type {
  AppsRegistry,
  DictGroup,
  DictItem,
  Snippet,
} from "./scripting/internal/dictionary-model.ts";
export {
  ASKING_DOING,
  EMULATED_DOING,
  PERMISSIONS_PREF_KEY,
  PROGRAM_ACTIONS,
  SCRIPT_RUN_DOING,
  decisionSubject,
  loadPermissions,
  setPermission,
  type SavedPermission,
  type SavedDecisionSubject,
} from "./scripting/internal/permissions.ts";
export {
  checkMayStart,
  mayStart,
  noteAppMade,
  noteScriptEdited,
  wasWrittenHere,
  programDigest,
} from "./scripting/internal/script-run.ts";
export { tell as tellApp, type TellOptions } from "./scripting/apps.ts";
export {
  verb,
  type InferVerbSchema,
  type VerbDefinition,
  type VerbSchema,
} from "./scripting/verb.ts";
export { safeJsonable } from "./scripting/internal/safe-jsonable.ts";
export { madeAppDictionary, madeAppNameProblem } from "./scripting/internal/droplet-manifest.ts";
