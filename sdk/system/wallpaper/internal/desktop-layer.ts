// The full-desktop layer (G5): one widget mounted over the whole desktop as a
// wallpaper (behind the windows), a screensaver or a game (over everything).
// It is the one mount every desktop visual uses, a made Wrench app and a
// TypeScript wallpaper alike: what it holds draws like any widget (a Canvas
// paints through G4's drawing thread), and the kind decides only where it
// sits, whether it takes the pointer, and what ends it.
//
// | kind      | sits                  | pointer | ends on                      |
// |-----------|-----------------------|---------|------------------------------|
// | wallpaper | behind the windows    | none    | never (until switched)       |
// | saver     | over everything       | none    | any input (the saver runner) |
// | game      | over everything       | its own | Escape, before the game sees it |
//
// A screensaver's dismiss-on-input is the shell's saver runner's (it owns the
// input shield and the idle timer); the layer only places it.
//
// `localStorage["yore.desktopLayer.debug"]="1"` traces mounts (`[desktop-layer]`).

import { Box } from "../../../gui/toolkit.ts";
import type { Widget } from "../../../gui/toolkit.ts";
import { Z_LAYERS } from "../../../platform/z-bands.ts";
import { flagLog } from "../../../platform/perf-debug.ts";
import { desktopEnvironment } from "../../environment/internal/ui-environment.ts";
import { pushHandler } from "../../keyboard.ts";

/** What a desktop layer is: where it sits and what ends it. */
export type DesktopLayerKind = "wallpaper" | "saver" | "game";

export interface DesktopLayerOptions {
  readonly kind: DesktopLayerKind;
  /** The user asked to leave (a game's Escape). The owner stops: the layer
   *  does not dispose itself. */
  readonly onExit?: () => void;
}

export interface DesktopLayer {
  readonly kind: DesktopLayerKind;
  /** The box filling the desktop that holds the content. */
  readonly root: Box;
  /** Takes the layer off the desktop and disposes what it holds. */
  dispose(): void;
}

const dbg = (...values: unknown[]) =>
  flagLog("yore.desktopLayer.debug", "desktop-layer", ...values);

/** The z-index of each kind. A wallpaper is the desktop's background, above
 *  the blueprint grid only by mounting after it. A saver sits one above the
 *  grid, which saver mode lifts to `saver + 1` and paints black. */
const Z_OF: Readonly<Record<DesktopLayerKind, number>> = {
  wallpaper: Z_LAYERS.background,
  saver: Z_LAYERS.saver + 2,
  game: Z_LAYERS.game,
};

/** Mounts `content` over the whole desktop as a `kind` layer. The content
 *  fills it (give a Canvas `fill()`); a game's takes the keyboard focus. */
export function mountDesktopLayer(content: Widget, options: DesktopLayerOptions): DesktopLayer {
  const { kind } = options;
  const root = new Box()
    .fixed()
    .inset(0)
    .w("100vw")
    .h("100vh")
    .z(Z_OF[kind])
    .pointerEvents(kind === "game" ? "auto" : "none")
    .child(content);
  const mount = desktopEnvironment().mount(root);
  const cleanups: (() => void)[] = [];
  if (kind === "game") {
    // Escape is the desktop's, never the game's: it is consumed before any
    // key handler of the game's own sees it.
    cleanups.push(
      pushHandler("desktop-layer", (e) => {
        if (e.key !== "Escape") return false;
        dbg("escape");
        options.onExit?.();
        return true;
      }),
    );
  }
  dbg("mount", kind);
  let disposed = false;
  return {
    kind,
    root,
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const fn of cleanups.splice(0)) fn();
      // Disposes the root and what it holds.
      mount.dispose();
      dbg("dispose", kind);
    },
  };
}
