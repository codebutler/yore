// What a movie file is, by its first bytes: the one thing asked before a
// media element is given a file nobody chose to play. Its name and stored
// type say nothing. A media element also plays playlists, which are text that
// names other addresses, and fetches those: such a file must never get there.

const ascii = (bytes: Uint8Array, at: number) => String.fromCharCode(...bytes.subarray(at, at + 4));

/** The bytes `movieContainer` needs. */
export const MOVIE_HEAD_BYTES = 12;

/** The type of the movie container that starts with `head`, or null when it
 *  is none that holds its own pictures: MP4 (and QuickTime's form of it),
 *  WebM (and Matroska), Ogg. */
export function movieContainer(head: Uint8Array): "video/mp4" | "video/webm" | "video/ogg" | null {
  if (head.length < MOVIE_HEAD_BYTES) return null;
  if (ascii(head, 4) === "ftyp") return "video/mp4";
  if (ascii(head, 0) === "\x1a\x45\xdf\xa3") return "video/webm";
  if (ascii(head, 0) === "OggS") return "video/ogg";
  return null;
}
