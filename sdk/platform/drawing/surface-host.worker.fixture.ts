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
  /** What a `read` after the frame answered: the frame drawn again in raster. */
  readonly read: { width: number; height: number; first: number[]; last: number[] } | null;
}

const scope = self as unknown as {
  postMessage(message: SurfaceHostFixtureResult): void;
  onmessage: ((event: MessageEvent<{ readonly root: string }>) => void) | null;
};

scope.onmessage = ({ data }) => {
  void (async () => {
    const failures: string[] = [];
    let read: SurfaceHostFixtureResult["read"] = null;
    let readDone: (() => void) | null = null;
    const pictures: (readonly PictureCommand[])[] = [];
    const host = createSurfaceHost({
      trace() {},
      pictureDrawn() {},
      pixels: (_surface, _request, value) => {
        read = value && {
          width: value.width,
          height: value.height,
          first: Array.from(value.data.subarray(0, 4)),
          last: Array.from(value.data.subarray(value.data.length - 4)),
        };
        readDone?.();
      },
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
    try {
      // Half the surface red, as a camera frame's pixels.
      const red = new Uint8Array(10 * 10 * 4);
      for (let i = 0; i < red.length; i += 4) red.set([255, 0, 0, 255], i);
      drawingBackend(1, 1).drawPixels(
        { width: 10, height: 10, data: red },
        10,
        0,
        null,
        null,
        null,
      );
    } catch (error) {
      drawError ??= error instanceof Error ? error.message : String(error);
    }
    const flushed = await host.flush();
    const answered = new Promise<void>((resolve) => (readDone = resolve));
    host.handle({ type: "surface", op: "read", surface: 1, request: 7 });
    await answered;
    scope.postMessage({ failures, drawError, flushed, pictures, read });
  })();
};
