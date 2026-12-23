// The video a native host plays: what decodes a film and plays its sound, for
// the renderers of the windows it draws. A browser's renderer has the page's
// own. A host that binds none has a VideoPlayer refused by name.

import type { SkiaApi } from "./renderer/skia-api.ts";
import type { SkiaVideoFactory, SkiaVideoProvider } from "./renderer/skia-video.ts";

/** Makes the players of a renderer that draws with `kit`. */
export type VideoMediaFactory = (kit: SkiaApi) => SkiaVideoFactory;

let bound: VideoMediaFactory | null = null;

export function bindVideoMedia(factory: VideoMediaFactory): () => void {
  if (bound) throw new Error("Video media is already bound");
  bound = factory;
  return () => {
    if (bound === factory) bound = null;
  };
}

/** What a renderer that draws with `kit` is given (`SkiaTarget.videoMedia`),
 *  whether anything is bound yet or not. */
export function boundVideoMedia(kit: SkiaApi): SkiaVideoProvider {
  return {
    available: () => bound !== null,
    create(id, emit, commit) {
      if (!bound) throw new Error("No video media is bound on this host (bindVideoMedia)");
      return bound(kit)(id, emit, commit);
    },
  };
}
