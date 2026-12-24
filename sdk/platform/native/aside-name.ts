// The name an item has for a while when another takes its place, and keeps when
// it cannot have its own again.
import { randomUUID } from "node:crypto";
import { extname } from "node:path";

/** Names may be so long nearly everywhere, in bytes. */
const MOST = 240;

/** Another name for a while. It shows the first one and is no hidden name, for
 *  whoever finds the file under it; and it has the same end, by which a phone
 *  tells what a file is. */
export function asideOf(name: string, most = MOST): string {
  const last = extname(name);
  const end = Buffer.byteLength(last) > 20 ? "" : last;
  const mark = `.${randomUUID().slice(0, 8)}${end}`;
  const letters = Array.from(name.slice(0, name.length - end.length));
  while (Buffer.byteLength(letters.join("") + mark) > most) letters.pop();
  return letters.join("") + mark;
}
