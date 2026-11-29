import { expect, test } from "bun:test";
import { spawnPainterWorker } from "./painter-worker-host.ts";
import type { JsonValue } from "../../std/json-value.ts";
import { themePalette } from "../theme-palette.ts";
import type { DrawingPicture, DrawingSurfaceSize } from "./thread.ts";

test("a painter program receives messages queued while its platform entrypoint loads it", async () => {
  const worker = spawnPainterWorker(
    new URL("../../gui/painter-worker-program.fixture.ts", import.meta.url),
  );
  try {
    const received: JsonValue[] = [];
    await new Promise<void>((resolve, reject) => {
      worker.onError((message) => {
        reject(new Error(message));
      });
      worker.onMessage((value) => {
        received.push(value);
        if (received.length === 3) resolve();
      });
      worker.post("first");
      worker.post({ number: 2 });
      worker.post("last");
    });
    expect(received).toEqual(["first", { number: 2 }, "last"]);
  } finally {
    worker.terminate();
  }
}, 30_000);

test("a painter program import failure retires pending surface reads", async () => {
  const worker = spawnPainterWorker(new URL("./missing-painter-program.ts", import.meta.url));
  try {
    const failure = new Promise<string>((resolve) => worker.onError(resolve));
    const read = worker.thread.read(1).then(
      () => "unexpected pixels",
      (error: unknown) => {
        if (!(error instanceof Error)) throw new Error("Expected painter failure");
        return error.message;
      },
    );
    expect(await failure).toContain("missing-painter-program");
    expect(await read).toBe("Canvas: the drawing thread stopped");
  } finally {
    worker.terminate();
  }
});

test("a painter factory attaches, resizes and recolors a real command-stream surface before readback", async () => {
  const worker = spawnPainterWorker(
    new URL("../../gui/painter-surface-program.fixture.ts", import.meta.url),
  );
  const pictures: DrawingPicture[] = [];
  const errors: string[] = [];
  let idle: (() => void) | null = null;
  let failed: ((error: Error) => void) | null = null;
  worker.onError((message) => {
    errors.push(message);
    failed?.(new Error(message));
  });
  try {
    const size = { width: 20, height: 10, density: 1 };
    const surface = worker.thread.attach(
      { type: "drawing-command-stream", displayPaced: true },
      size,
      { colorScheme: "light", palette: themePalette("light") },
      { committed() {}, picture: (value) => pictures.push(value), idle: () => idle?.() },
    );
    const frame = worker.thread.frame?.bind(undefined);
    const read = worker.thread.read?.bind(undefined);
    if (!frame || !read) throw new Error("Painter worker requires frame and read operations");
    const paint = (number: number, dimensions: DrawingSurfaceSize) =>
      new Promise<void>((resolve, reject) => {
        idle = resolve;
        failed = reject;
        frame(surface, { kind: "paint", frame: number, size: dimensions });
      });
    await paint(1, size);
    const first = await read(surface);
    expect([first.width, first.height]).toEqual([20, 10]);
    expect([...first.data.subarray(0, 4)]).toEqual([...themePalette("light").window.rgb, 255]);
    const resized = { width: 12, height: 7, density: 1 };
    worker.thread.resize(surface, resized);
    worker.thread.appearance(surface, { colorScheme: "dark", palette: themePalette("dark") });
    await paint(2, resized);
    const second = await read(surface);
    expect([second.width, second.height]).toEqual([12, 7]);
    expect([...second.data.subarray(0, 4)]).toEqual([...themePalette("dark").window.rgb, 255]);
    expect(pictures.map((picture) => picture.frame)).toEqual([1, 2]);
    expect(errors).toEqual([]);
    worker.thread.detach(surface);
    // Settle the real cross-thread reply before passing its error to a matcher.
    const detached = await read(surface).then(
      () => "unexpected pixels",
      (error: unknown) => {
        if (!(error instanceof Error)) throw new Error("Expected painter failure");
        return error.message;
      },
    );
    expect(detached).toContain("does not hold this surface");
  } finally {
    idle = null;
    failed = null;
    worker.terminate();
  }
}, 30_000);
