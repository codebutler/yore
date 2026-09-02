// ClassiCube's DOM-free retained driver. The app composes an EngineSurface;
// sdk/platform/vendors/classicube.ts owns the native canvas, Emscripten host,
// resize wiring, and vendored engine lifecycle.

import { RBox as Box, EngineSurface, hexColor as hex } from "../../../sdk/gui/toolkit.ts";
import { registerEngineSurface } from "../../../sdk/platform/engine-surface-registry.ts";
import { createClassicubeEngine } from "../../../sdk/platform/vendors/classicube.ts";
import { releaseSlot } from "../../emscripten-slot.ts";

export interface ClassicubeDriverCallbacks {
  onStatus(text: string): void;
  onReady(): void;
  onError(message: string): void;
}

export interface ClassicubeDriver {
  boot(): void;
  teardown(): void;
}

export function createClassicubeDriver(
  host: Box,
  callbacks: ClassicubeDriverCallbacks,
): ClassicubeDriver {
  const registration = registerEngineSurface({ create: createClassicubeEngine });
  const surface = new EngineSurface(registration.id)
    .fill()
    .bg(hex("#000"))
    .onStatus((message) => {
      if (message === "Ready") callbacks.onReady();
      else if (message.startsWith("Error:")) {
        callbacks.onError(message);
        releaseSlot("classicube");
      } else callbacks.onStatus(message);
    });
  host.child(surface);
  let disposed = false;

  return {
    boot(): void {
      if (disposed) return;
      surface.load({ url: "classicube://game" });
    },
    teardown(): void {
      if (disposed) return;
      disposed = true;
      surface.dispose();
      registration.dispose();
      releaseSlot("classicube");
    },
  };
}
