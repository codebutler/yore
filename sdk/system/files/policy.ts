// Public read-only access to YoreFS folder policies (versioning, sync,
// sharing, search indexing, Desktop/Recents side effects).

export {
  folderPolicyForPath,
  isLinuxRootPath,
  type FolderPolicy,
  type FolderPolicyOptions,
} from "./internal/folder-policy.ts";
