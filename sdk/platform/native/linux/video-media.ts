// Yore's own player on Linux: FFmpeg's pictures and the sound output every other
// player has.
import { createAudioMedia } from "../../media.ts";
import type { VideoMediaFactory } from "../../video-media.ts";
import { filmLoader } from "../film-source.ts";
import type { Film, FilmSource } from "../film.ts";
import { nativeVideoSurfaces } from "../video-surfaces.ts";

/** `read`: an asset of the program's own, by its path. `open`: apart.ts's, so
 *  that a film cannot bring down who shows it. */
export function linuxVideoMedia(
  read: (path: string) => Promise<Uint8Array>,
  open: (source: FilmSource) => Film,
): VideoMediaFactory {
  // The computer's /tmp is its memory; this is its disk.
  const load = filmLoader(read, "/var/tmp");
  return (kit) =>
    nativeVideoSurfaces(kit, {
      load,
      open,
      sound: createAudioMedia,
    });
}
