// A drawing thread's surfaces, attached where the native host attaches them:
// in a Bun worker, as a command-stream surface (no canvas to draw on, so the
// thread records whole pictures for the renderer). The native desktop's Wren
// toy games and painter workers failed here — CanvasKit's glue saw Bun's
// `process`, took its Node branch and threw on `require`, so the surface never
// attached and every Painter was told its canvas "is not drawn here".

import { expect, test } from "bun:test";
import type { SurfaceHostFixtureResult } from "./surface-host.worker.fixture.ts";

const ROOT = new URL("../../../", import.meta.url).href;

function runFixture(root: string): Promise<SurfaceHostFixtureResult> {
  const worker = new Worker(new URL("./surface-host.worker.fixture.ts", import.meta.url), {
    type: "module",
  });
  return new Promise<SurfaceHostFixtureResult>((resolve, reject) => {
    worker.onmessage = (event: MessageEvent<SurfaceHostFixtureResult>) => {
      resolve(event.data);
    };
    worker.onerror = (event) => {
      // Retain the original failure value in this propagation/cleanup regression.
      // oxlint-disable-next-line typescript/prefer-promise-reject-errors
      reject(event.error ?? new Error(event.message));
    };
    worker.postMessage({ root });
  }).finally(() => {
    worker.terminate();
  });
}

test("a command-stream surface attaches in a Bun worker and its frame reaches the page", async () => {
  const result = await runFixture(ROOT);
  expect(result.failures).toEqual([]);
  expect(result.drawError).toBeNull();
  expect(result.flushed).toEqual([1]);
  expect(result.pictures).toHaveLength(1);
  expect(result.pictures[0][0]).toEqual({ op: "clear", args: ["#102030"] });
  expect(result.pictures[0][1].op).toBe("drawPixels");
  // A read draws the last frame again in raster: the clear on the left, the
  // pixels on the right (#1803's camera snapshot).
  expect(result.read).toEqual({
    width: 20,
    height: 10,
    first: [0x10, 0x20, 0x30, 255],
    last: [255, 0, 0, 255],
  });
}, 30_000);

test("a surface that failed to attach tells its Painter why", async () => {
  const result = await runFixture(new URL("file:///nonexistent-yore-root/").href);
  expect(result.failures).toHaveLength(1);
  expect(result.drawError).toStartWith("Painter: this canvas's surface failed to attach: ");
  expect(result.drawError).not.toContain("is not drawn here");
  expect(result.flushed).toEqual([]);
  expect(result.read).toBeNull();
}, 30_000);
