// ClassiCube's DOM-free retained driver. The app composes an EngineSurface;
// sdk/platform/vendors/classicube.ts owns the native canvas, Emscripten host,
// resize wiring, and vendored engine lifecycle.

import { Box, EngineSurface, hexColor as hex } from "../../sdk/gui/toolkit.ts";

export interface ClassicubeDriverCallbacks {
  onStatus(text: string): void;
  onReady(): void;
  onError(message: string): void;
  /** Another classic-glue engine is running; the surface told the user. */
  onBusy(): void;
}

export interface ClassicubeDriver {
  boot(): void;
  teardown(): void;
}

export function createClassicubeDriver(
  host: Box,
  callbacks: ClassicubeDriverCallbacks,
): ClassicubeDriver {
  const surface = new EngineSurface("classicube")
    .fill()
    .background(hex("#000"))
    .onStatus((message) => {
      if (message === "Ready") callbacks.onReady();
      else if (message.startsWith("Error:")) callbacks.onError(message);
      else if (message !== "Idle") callbacks.onStatus(message);
    })
    .onBusy(() => callbacks.onBusy());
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
    },
  };
}
