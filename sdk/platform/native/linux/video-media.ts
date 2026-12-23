// Yore's own player on Linux: FFmpeg's pictures (film.ts) and the sound output
// every other player has.
import { createAudioMedia } from "../../media.ts";
import type { VideoMediaFactory } from "../../video-media.ts";
import { filmLoader } from "../film-source.ts";
import { nativeVideoSurfaces } from "../video-surfaces.ts";
import { openLinuxFilm } from "./film.ts";

/** `read`: an asset of the program's own, by its path. */
export function linuxVideoMedia(read: (path: string) => Promise<Uint8Array>): VideoMediaFactory {
  // The computer's /tmp is its memory; this is its disk.
  const load = filmLoader(read, "/var/tmp");
  return (kit) =>
    nativeVideoSurfaces(kit, { load, open: (source) => openLinuxFilm(source), sound: createAudioMedia });
}
