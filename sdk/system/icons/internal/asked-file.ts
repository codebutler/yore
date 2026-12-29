// What of a file is read for somebody else's icon: files that may be the
// asker's own work, so less of them than for the user's own, and by their
// first bytes alone. Drawing it is another's, who may be in another process.

import { movieContainer } from "../../../platform/movie-container.ts";
import { readBlob } from "../../files.ts";

const MAX_ASKED_BYTES = 20 * 1024 * 1024;
/** A player reads the parts of a movie it needs, not the whole. */
const MAX_ASKED_MOVIE_BYTES = 1024 * 1024 * 1024;
const TEXT_BYTES = 4096;
const PAGE_BYTES = 8 * 1024;

/** The part of a file that its picture is drawn from. */
export type AskedFile =
  | { readonly kind: "image" | "video"; readonly bytes: Blob }
  | { readonly kind: "pdf"; readonly bytes: Blob }
  | { readonly kind: "text"; readonly bytes: Blob; readonly page?: boolean };

/** What the file at `path` is drawn from for a neighbor, or null when that is
 *  too much. Its name and type may be the neighbor's own words, and what else
 *  tells a file's type here reads more of it than a stranger should have
 *  read. */
export async function readAskedFile(
  file: { readonly type?: string; readonly size?: number },
  path: string,
): Promise<AskedFile | null> {
  if ((file.size ?? 0) > MAX_ASKED_MOVIE_BYTES) return null;
  const bytes = await readBlob(path);
  if (file.type === "page") return { kind: "text", bytes: bytes.slice(0, PAGE_BYTES), page: true };
  const start = bytes.slice(0, TEXT_BYTES);
  const head = new Uint8Array(await start.arrayBuffer());
  if (movieContainer(head))
    return bytes.size > MAX_ASKED_MOVIE_BYTES ? null : { kind: "video", bytes };
  if (file.type !== "image" && file.type !== "movie" && isWords(head))
    return { kind: "text", bytes: start };
  if (bytes.size > MAX_ASKED_BYTES) return null;
  if (String.fromCharCode(...head.subarray(0, 5)) === "%PDF-") return { kind: "pdf", bytes };
  return { kind: "image", bytes };
}

/** Whether a file begins as text does, and not as a drawing written down. */
function isWords(head: Uint8Array): boolean {
  try {
    // What `head` cuts in two is no error.
    const text = new TextDecoder("utf-8", { fatal: true }).decode(head, { stream: true });
    const controls = head.some((byte) => byte < 0x20 && !(byte >= 0x09 && byte <= 0x0d));
    return !controls && !text.startsWith("%PDF-") && !/<svg[\s>]/i.test(text);
  } catch {
    return false;
  }
}
