// Tux Racer's DOM-free retained driver. The app composes an EngineSurface;
// sdk/platform/vendors/tuxracer.ts owns every native canvas/HUD node and the
// vendored engine lifecycle behind the renderer injection boundary.

import { RBox as Box, EngineSurface, hexColor as hex } from "../../../sdk/gui/toolkit.ts";
import { registerEngineSurface } from "../../../sdk/platform/engine-surface-registry.ts";
import { createTuxRacerEngine } from "../../../sdk/platform/vendors/tuxracer.ts";

export interface TuxRacerDriver {
  boot(): Promise<void>;
  teardown(): void;
}

export function createTuxRacerDriver(host: Box): TuxRacerDriver {
  const registration = registerEngineSurface({ create: createTuxRacerEngine });
  const surface = new EngineSurface(registration.id).fill().bg(hex("#000"));
  host.child(surface);
  let disposed = false;

  return {
    async boot(): Promise<void> {
      if (disposed) return;
      surface.load({ url: "tuxracer://game" });
    },
    teardown(): void {
      if (disposed) return;
      disposed = true;
      surface.dispose();
      registration.dispose();
    },
  };
}
