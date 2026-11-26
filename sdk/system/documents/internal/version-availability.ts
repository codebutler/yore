// Whether a document's file keeps saved versions. A filesystem that keeps none
// (a standalone app's real Mac files) answers `listVersionsById` with ENOTSUP;
// the document commands and the History panel both read it through here, so
// they cannot disagree about it.

/** The file's saved versions, or null when its filesystem keeps none
 *  (ENOTSUP). Any other failure reads as no versions yet, as it always has. */
export async function documentVersions<T>(list: () => Promise<T[]>): Promise<T[] | null> {
  try {
    return await list();
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOTSUP") return null;
    return [];
  }
}
