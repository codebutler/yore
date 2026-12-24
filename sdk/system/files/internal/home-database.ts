// What is said where the database of a Home does not open (user-fs.ts,
// backends/idb-meta-store.ts).
//
// A newer Yore may have changed how it is kept. The browser then refuses it to
// an older one (a copy out of its cache, or after a rollback): the files stay as
// they are, and nothing may be put in their place.

const NEWER =
  "Your files were last used by a newer Yore. This one cannot open them, " +
  "and has changed nothing. Reload to get the newest Yore.";

/** The error to give up with, for the one the browser gave. */
export function homeDatabaseError(error: DOMException | null): Error {
  if (error?.name === "VersionError") return new Error(NEWER, { cause: error });
  return error ?? new Error("IndexedDB open failed");
}
