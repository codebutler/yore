// A drawing thread for retained pictures (a Shape's figure, a Line) on a
// renderer that replays whole pictures itself: one that answers a canvas's
// begin-drawing with a `drawing-command-stream` target (the macOS app's
// window renderer, which has no worker surfaces). Such a renderer draws the
// picture during presentation, so there is nothing for a worker to do: the
// picture goes straight to it, on the page's own thread.
//
// A host with a picture worker (the desktop, sdk/gui/internal/picture-thread.ts)
// does not need this; a host with neither has nothing to draw a picture with.

import type {
  DrawingAppearance,
  DrawingSurfaceEvents,
  DrawingSurfaceSize,
  DrawingThread,
} from "./thread.ts";

interface ReplayedSurface {
  size: DrawingSurfaceSize;
  appearance: DrawingAppearance;
  readonly events: DrawingSurfaceEvents;
}

/** A thread that hands each retained picture to the renderer that replays it. */
export function pictureReplayThread(): DrawingThread {
  const surfaces = new Map<number, ReplayedSurface>();
  let next = 0;
  const held = (surface: number): ReplayedSurface => {
    const entry = surfaces.get(surface);
    if (!entry) throw new Error(`Canvas: the picture replay holds no surface ${String(surface)}`);
    return entry;
  };
  return {
    attach(transfer, size, appearance, events) {
      if (transfer.type !== "drawing-command-stream")
        throw new Error(
          "Canvas: a retained picture here needs a renderer that replays pictures itself",
        );
      const surface = ++next;
      surfaces.set(surface, { size, appearance, events });
      return surface;
    },
    resize(surface, size) {
      held(surface).size = size;
    },
    appearance(surface, appearance) {
      held(surface).appearance = appearance;
    },
    picture(surface, frame, picture) {
      const entry = held(surface);
      entry.events.picture({ frame, size: entry.size, appearance: entry.appearance, picture });
      entry.events.committed();
    },
    detach(surface) {
      surfaces.delete(surface);
    },
  };
}
