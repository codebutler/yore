// User-facing write policy for the writable /Home mount.
//
// Library is user-owned data. Apps may manage conventional subdirectories
// beneath it, but Filer must not turn those conventions into permissions: the
// user can rename, move, trash, or delete anything under /Home/Library.
// Trash remains protected because its contents are managed through the Trash
// commands (restore, empty, and permanent delete).

const USER_READONLY_PREFIXES = ["/Home/Trash"];

/** Whether Filer treats path as read-only for the user (Files.isUserReadOnly). */
export function isUserReadOnly(path: string): boolean {
  if (typeof path !== "string") return false;
  return USER_READONLY_PREFIXES.some((prefix) => path === prefix || path.startsWith(prefix + "/"));
}

export type UserWritableEntry = {
  path: string;
  type?: string;
  writable?: boolean;
  /** Where a symbolic link leads. */
  linkTarget?: unknown;
  /** Whether the link itself may be changed, by the folder it is in. */
  linkWritable?: unknown;
};

/** Decide whether Filer may mutate an entry. The mounted backend and path
 * policy are authoritative; record type is not a permissions boundary. A
 * symbolic link is renamed, copied and deleted itself: what it leads to may be
 * read-only, or gone. */
export function isUserWritableEntry(
  entry: UserWritableEntry | null | undefined,
  backendWritable: boolean,
): boolean {
  if (!entry || isUserReadOnly(entry.path)) return false;
  if (typeof entry.linkTarget === "string") return backendWritable && entry.linkWritable === true;
  if (entry.writable === false) return false;
  return entry.writable === true || backendWritable;
}
