// Security settings store — the script-permissions map read/mutation
// (issue #66; hoisted out of settings-sharing when the panel got its own
// app). The map lives on the identity record, which only the system may
// write, so the scripting service owns both halves.

export {
  loadPermissions,
  setPermission,
  type SavedPermission as PermValue,
} from "../../../sdk/system/scripting/internal/permissions.ts";
