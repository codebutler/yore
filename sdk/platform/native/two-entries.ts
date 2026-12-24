/** Whether the items at two paths, which both answer, are two for certain: the
 *  first two names that differ stand both in the list of the folder they are in.
 *  That is one list, however deep the paths are.
 *
 *  A disk may take many spellings for one name (capitals, "Straße" and
 *  "Strasse"), each disk its own. A rename onto the other spelling can then
 *  delete the item itself: a WebDAV server that is told to replace, and Linux'
 *  own `cifs` when it is refused, first delete what has the new name. No
 *  spelling is compared here, only what is there. */
export async function areTwoEntries(
  from: string,
  to: string,
  list: (folder: string) => Promise<readonly string[]>,
): Promise<boolean> {
  const place = whereTheyPart(from, to);
  if (!place) return false;
  const { folder, old, now } = place;
  const names = await list(folder);
  // (A server may write an accent another way in its list than it was asked for.)
  const plain = (name: string) => name.normalize("NFC");
  const isThere =
    plain(old) === plain(now)
      ? (name: string) => names.includes(name)
      : (name: string) => names.some((each) => plain(each) === plain(name));
  return isThere(old) && isThere(now);
}

/** The folder that both paths go through last, and where each goes on from
 *  there. Null: one of them ends there. */
export function whereTheyPart(
  from: string,
  to: string,
): { readonly folder: string; readonly old: string; readonly now: string } | null {
  const [olds, nows] = [from.split("/"), to.split("/")];
  const at = nows.findIndex((name, i) => name !== olds[i]);
  const [old, now] = [olds[at], nows[at]];
  if (!old || !now) return null;
  return { folder: nows.slice(0, at).join("/") || "/", old, now };
}
