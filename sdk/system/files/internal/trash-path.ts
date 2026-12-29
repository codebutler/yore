/** A Linux volume's own trash (freedesktop.org's Trash specification). */
const ON_A_VOLUME = /\/\.Trash-\d+\/files\/[^/]/;

/** Whether the item at `path` is in the Trash: in the Trash folder `trash`, or
 *  in the trash of another volume, whose items are listed there too. */
export function isInTrash(path: string | null | undefined, trash: string): boolean {
  if (typeof path !== "string") return false;
  return path.startsWith(`${trash}/`) || ON_A_VOLUME.test(path);
}
