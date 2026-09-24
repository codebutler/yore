// User-facing write policy for the writable /Home mount.
//
// Library is user-owned data. Apps may manage conventional subdirectories
// beneath it, but Filer must not turn those conventions into permissions: the
// user can rename, move, trash, or delete anything under /Home/Library.
// Trash remains protected because its contents are managed through the Trash
// commands (restore, empty, and permanent delete).

const USER_READONLY_PREFIXES = ["/Home/Trash"];

/**
 * Whether Filer treats path as read-only for the user (system folders under /Home such as the Trash itself).
 *
 * @example
 * ```wren
 * import "vfs" for VFS
 * System.print(VFS.isUserReadOnly("/Home/Documents/a.txt")) //> false
 * ```
 */
export function isUserReadOnly(path: string): boolean {
  if (typeof path !== "string") return false;
  return USER_READONLY_PREFIXES.some((prefix) => path === prefix || path.startsWith(prefix + "/"));
}

export type UserWritableEntry = {
  path: string;
  type?: string;
  writable?: boolean;
};

/** Decide whether Filer may mutate an entry. The mounted backend and path
 * policy are authoritative; record type is not a permissions boundary. */
export function isUserWritableEntry(
  entry: UserWritableEntry | null | undefined,
  backendWritable: boolean,
): boolean {
  if (!entry || isUserReadOnly(entry.path) || entry.writable === false) return false;
  return entry.writable === true || backendWritable;
}
