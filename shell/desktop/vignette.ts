// Each screen's vignette: a faint darkening toward its edges, over the
// desktop, the windows and the taskbar and under the boot curtain, dialogs
// and menus. It takes no input. It is an ordinary root every renderer
// draws; it used to be a page <div> styled by the DOM's base sheet, so the
// Skia desktops had none.

import { Box, Color } from "../../sdk/gui/toolkit.ts";
import { onScreensChange, ownScreens, screens } from "../../sdk/platform/screens.ts";
import type { UiEnvironment } from "../../sdk/platform/ui-environment.ts";
import { Z_LAYERS } from "../../sdk/platform/z-bands.ts";

/** Clear inside `clearTo` percent of the way out, then darkening to `edge`. */
export const VIGNETTE = { clearTo: 60, edge: Color.black.withOpacity(0.07) } as const;

/** Mounts the vignette; dispose takes it down. */
export function createVignette(environment: UiEnvironment): { dispose(): void } {
  const root = new Box().controlId("vignette").fixed().inset(0).z(Z_LAYERS.vignette).noPointer();
  let edges: Box[] = [];
  const draw = () => {
    const old = edges;
    const several = screens().length > 1;
    edges = ownScreens().map(({ left, top, width, height }) => {
      const edge = new Box()
        .absolute()
        .noPointer()
        .radialGradient("ellipse", 50, 50, [
          { color: Color.transparent, position: VIGNETTE.clearTo },
          { color: VIGNETTE.edge, position: 100 },
        ]);
      return several ? edge.left(left).top(top).w(width).h(height) : edge.inset(0);
    });
    root.replaceChildren(edges);
    for (const edge of old) edge.dispose();
  };
  // One that fills the desktop grows with it.
  const places = () => (screens().length > 1 ? JSON.stringify(ownScreens()) : "");
  let drawn = places();
  draw();
  const mount = environment.mount(root);
  const unfollow = onScreensChange(() => {
    const now = places();
    if (now === drawn) return;
    drawn = now;
    draw();
  });
  return {
    dispose: () => {
      unfollow();
      mount.dispose();
    },
  };
}
