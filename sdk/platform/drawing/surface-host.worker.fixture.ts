// Test fixture (not a *.test.ts, so the runner does not collect it): the
// worker half of surface-host.test.ts. A drawing thread on the native host is
// a Bun worker like this one, so the test runs the surface host where native
// runs it: attach a command-stream surface (no canvas), draw one frame on it
// as a Painter would, and report what reached the page.

import type { PictureCommand } from "./surfaces.ts";
import { drawingBackend } from "./surfaces.ts";
import { createSurfaceHost } from "./surface-host.ts";
import { themePalette } from "../theme-palette.ts";

export interface SurfaceHostFixtureResult {
  readonly failures: readonly string[];
  /** What the Painter's first call threw, or null when it drew. */
  readonly drawError: string | null;
  readonly flushed: readonly number[];
  readonly pictures: readonly (readonly PictureCommand[])[];
}

const scope = self as unknown as {
  postMessage(message: SurfaceHostFixtureResult): void;
  onmessage: ((event: MessageEvent<{ readonly root: string }>) => void) | null;
};

scope.onmessage = ({ data }) => {
  void (async () => {
    const failures: string[] = [];
    const pictures: (readonly PictureCommand[])[] = [];
    const host = createSurfaceHost({
      trace() {},
      pictureDrawn() {},
      picture: (_surface, value) => pictures.push(value.picture),
      failed: (message) => failures.push(message),
    });
    host.handle({
      type: "surface",
      op: "attach",
      surface: 1,
      canvas: null,
      size: { width: 20, height: 10, density: 1 },
      appearance: { colorScheme: "light", palette: themePalette("light") },
      root: data.root,
    });
    await host.ready();
    let drawError: string | null = null;
    try {
      drawingBackend(1, 1).clear("#102030");
    } catch (error) {
      drawError = error instanceof Error ? error.message : String(error);
    }
    const flushed = await host.flush();
    scope.postMessage({ failures, drawError, flushed, pictures });
  })();
};
