// Folder-wide YoreFS policy rules (#2562).
//
// `/Home/Library/linux` (the Linux guest root filesystem) is a high-churn POSIX
// tree with 100k+ files. By policy it opts out of Yore's document-centric side
// effects:
//   - no automatic version capture or session snapshots (unless a record or
//     opted-in subtree such as guest home explicitly opts back in);
//   - no folder-sync or YoreLink / neighbor sharing;
//   - no recursive search indexing from outside the folder;
//   - no Desktop or Recents side effects;
//   - guest `unlink` is a hard delete, while Filer deletion still moves to Trash.
//
// Pure, leaf-safe (no DOM/IDB/VFS imports) so every layer (user-fs-core,
// documents, sync, yorelink, Filer, workers) shares one authoritative policy.

export interface FolderPolicy {
  /** Whether writes/renames/sessions capture automatic version history. */
  readonly versioning: boolean;
  /** Whether folder-sync may sync or descend into this path. */
  readonly sync: boolean;
  /** Whether YoreLink / Neighbor sharing may share this path. */
  readonly sharing: boolean;
  /** Whether Filer / search walks into this folder when searching an ancestor. */
  readonly searchIndex: boolean;
  /** Whether mutations here trigger Desktop icon/projection side effects. */
  readonly desktopSideEffects: boolean;
  /** Whether opening/editing files here records into app Recents lists. */
  readonly recents: boolean;
  /** How guest 9P unlink deletes entries here. */
  readonly guestUnlink: "hard-delete" | "trash";
  /** How Filer delete acts on entries here. */
  readonly filerDelete: "trash" | "hard-delete";
}

export interface FolderPolicyOptions {
  /** Explicit per-record `versioning` field (`true` opts back in; `false` disables). */
  readonly recordVersioning?: boolean;
  /** Mount-relative `/Home` subpaths under `/Library/linux` that opt back into
   *  version history (for example `["/Library/linux/home"]`). */
  readonly versioningOptInSubPaths?: readonly string[];
}

/** `/Home`-relative subpath of the Linux 9P guest root (`appDataFolder("linux")`). */
export const LINUX_ROOT_SUBPATH = "/Library/linux";

/** Canonical VFS path of the Linux 9P guest root. */
export const LINUX_ROOT_PATH = "/Home/Library/linux";

const DEFAULT_POLICY: FolderPolicy = Object.freeze({
  versioning: true,
  sync: true,
  sharing: true,
  searchIndex: true,
  desktopSideEffects: true,
  recents: true,
  guestUnlink: "hard-delete",
  filerDelete: "trash",
});

const LINUX_ROOT_POLICY: FolderPolicy = Object.freeze({
  versioning: false,
  sync: false,
  sharing: false,
  searchIndex: false,
  desktopSideEffects: false,
  recents: false,
  guestUnlink: "hard-delete",
  filerDelete: "trash",
});

const LINUX_ROOT_VERSIONED_POLICY: FolderPolicy = Object.freeze({
  ...LINUX_ROOT_POLICY,
  versioning: true,
});

function normalizePath(path: string): string {
  if (!path) return "/";
  const trimmed = path.replace(/\/+$/, "");
  if (!trimmed) return "/";
  return trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
}

function isAtOrUnder(path: string, prefix: string): boolean {
  return path === prefix || path.startsWith(`${prefix}/`);
}

/** Whether a `/Home`-relative subpath is `/Library/linux` or inside it. */
export function isLinuxRootSubPath(subPath: string): boolean {
  return isAtOrUnder(normalizePath(subPath), LINUX_ROOT_SUBPATH);
}

/** Whether a full VFS path is `/Home/Library/linux` or inside it. */
export function isLinuxRootPath(path: string): boolean {
  return isAtOrUnder(normalizePath(path), LINUX_ROOT_PATH);
}

/** Resolve the folder policy for a `/Home`-relative subpath (used inside userFS). */
export function folderPolicyForSubPath(
  subPath: string,
  options: FolderPolicyOptions = {},
): FolderPolicy {
  const normalized = normalizePath(subPath);
  if (!isAtOrUnder(normalized, LINUX_ROOT_SUBPATH)) {
    if (options.recordVersioning === false) {
      return { ...DEFAULT_POLICY, versioning: false };
    }
    return DEFAULT_POLICY;
  }
  const optedIn =
    options.recordVersioning === true ||
    (options.recordVersioning !== false &&
      (options.versioningOptInSubPaths?.some((prefix) =>
        isAtOrUnder(normalized, normalizePath(prefix)),
      ) ??
        false));
  return optedIn ? LINUX_ROOT_VERSIONED_POLICY : LINUX_ROOT_POLICY;
}

/** Resolve the folder policy for a full VFS path (used by documents, sync, YoreLink, Filer). */
export function folderPolicyForPath(path: string, options: FolderPolicyOptions = {}): FolderPolicy {
  const normalized = normalizePath(path);
  if (normalized === "/Home" || normalized.startsWith("/Home/")) {
    const sub = normalized === "/Home" ? "/" : normalized.slice("/Home".length);
    return folderPolicyForSubPath(sub, options);
  }
  if (options.recordVersioning === false) {
    return { ...DEFAULT_POLICY, versioning: false };
  }
  return DEFAULT_POLICY;
}
