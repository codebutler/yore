import { promiseFrom } from "../../sdk/std/promise.ts";
// Tux Racer's DOM-free retained driver. The app composes an EngineSurface;
// the game runs as an engine session (sdk/lib/tuxracer.ts): its own worker,
// drawing the course and its HUD into canvases the surface lays out.

import { Box, EngineSurface, hexColor as hex } from "../../sdk/gui/toolkit.ts";

export interface TuxRacerDriver {
  boot(): Promise<void>;
  teardown(): void;
}

export function createTuxRacerDriver(host: Box): TuxRacerDriver {
  const surface = new EngineSurface("tuxracer").fill().background(hex("#000"));
  host.child(surface);
  let disposed = false;

  return {
    boot(): Promise<void> {
      return promiseFrom(() => {
        if (disposed) return;
        surface.load({ url: "tuxracer://game" });
      });
    },
    teardown(): void {
      if (disposed) return;
      disposed = true;
      surface.dispose();
    },
  };
}
