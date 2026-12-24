/** Whether two names, or two paths, differ only in capitals, or in how an
 *  accent is written. Some volumes take them for one, and a rename onto the
 *  other spelling can then delete the item itself: a WebDAV server that is told
 *  to replace, and Linux' own `cifs` when it is refused, first delete what has
 *  the new name. */
export function isRespelled(from: string, to: string): boolean {
  const plain = (words: string) => words.normalize("NFC").toLowerCase();
  return from !== to && plain(from) === plain(to);
}
