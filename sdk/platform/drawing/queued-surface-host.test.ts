import { templateText } from "../../std/value-text.ts";
import { fixturePromise } from "../../std/testing/promise.ts";
import { expect, test } from "bun:test";
import {
  createQueuedSurfaceHost,
  type SurfaceAttachMessage,
  type QueuedSurfaceOperations,
} from "./queued-surface-host.ts";
import { drawingBackend, registerSurface } from "./surfaces.ts";
import { themePalette } from "../theme-palette.ts";

function fixture(attach: (data: SurfaceAttachMessage) => Promise<void>) {
  const calls: string[] = [];
  const failures: string[] = [];
  const operations: QueuedSurfaceOperations<SurfaceAttachMessage> = {
    attachSurface: attach,
    resizeSurface: (id) => {
      calls.push(`resize:${String(id)}`);
    },
    setSurfaceAppearance: (id) => {
      calls.push(`appearance:${String(id)}`);
    },
    drawPicture: (id) => {
      calls.push(`picture:${String(id)}`);
      return true;
    },
    readSurface: (id) => {
      calls.push(`read:${String(id)}`);
      return null;
    },
    detachSurface: (id) => {
      calls.push(`detach:${String(id)}`);
    },
    flushSurfaces: () => {
      calls.push("flush");
      return [42];
    },
  };
  let loads = 0;
  const host = createQueuedSurfaceHost(
    {
      trace() {},
      picture() {},
      pictureDrawn: (id) => {
        calls.push(`drawn:${String(id)}`);
      },
      pixels: (id, request, pixels) => {
        calls.push(`pixels:${String(id)}:${String(request)}:${templateText(pixels)}`);
      },
      failed: (message) => {
        failures.push(message);
      },
    },
    () => {
      return fixturePromise(() => {
        loads++;
        return operations;
      });
    },
  );
  return { host, calls, failures, loads: () => loads };
}

test("surface requests wait for attach and preserve complete-frame callback order", async () => {
  let release: () => void = () => {};
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  const value = fixture(async () => {
    await waiting;
  });
  expect(await value.host.flush()).toEqual([]);
  expect(value.loads()).toBe(0);
  value.host.handle({ type: "surface", op: "attach", surface: 42 });
  value.host.handle({
    type: "surface",
    op: "resize",
    surface: 42,
    size: { width: 10, height: 12, density: 2 },
  });
  value.host.handle({
    type: "surface",
    op: "appearance",
    surface: 42,
    appearance: { colorScheme: "light", palette: themePalette("light") },
  });
  value.host.handle({ type: "surface", op: "picture", surface: 42, frame: 1, picture: [] });
  value.host.handle({ type: "surface", op: "read", surface: 42, request: 7 });
  await Promise.resolve();
  expect(value.calls).toEqual([]);
  release();
  await value.host.ready();
  expect(value.loads()).toBe(1);
  expect(value.calls).toEqual([
    "resize:42",
    "appearance:42",
    "picture:42",
    "drawn:42",
    "read:42",
    "pixels:42:7:null",
  ]);
  expect(await value.host.flush()).toEqual([42]);
});

test("attach refusal installs a named failure until detach and permits later reattach", async () => {
  let attempts = 0;
  const value = fixture(() => {
    return fixturePromise(() => {
      if (++attempts === 1) throw new Error("font unavailable");
    });
  });
  value.host.handle({ type: "surface", op: "attach", surface: 8402 });
  value.host.handle({ type: "surface", op: "read", surface: 8402, request: 8 });
  value.host.handle({
    type: "surface",
    op: "resize",
    surface: 8402,
    size: { width: 1, height: 1, density: 1 },
  });
  await value.host.ready();
  expect(value.failures).toEqual(["font unavailable"]);
  expect(value.calls).toEqual(["pixels:8402:8:null"]);
  expect(() => drawingBackend(8402, 1)).toThrow("failed to attach: font unavailable");
  value.host.handle({ type: "surface", op: "detach", surface: 8402 });
  await value.host.ready();
  expect(() => drawingBackend(8402, 1)).toThrow("not drawn here");
  value.host.handle({ type: "surface", op: "attach", surface: 8402 });
  await value.host.ready();
  expect(attempts).toBe(2);
});

for (const cleanupFails of [false, true])
  test(`failed replacement detaches realized ownership even when cleanup throws=${String(cleanupFails)}`, async () => {
    let attempts = 0;
    let disposed = 0;
    const failures: string[] = [];
    const host = createQueuedSurfaceHost<SurfaceAttachMessage>(
      {
        trace() {},
        picture() {},
        pictureDrawn() {},
        pixels() {},
        failed: (message) => {
          failures.push(message);
        },
      },
      () =>
        fixturePromise(() => ({
          attachSurface(data) {
            return fixturePromise(() => {
              if (++attempts === 2) throw new Error("replacement failed before registration");
              registerSurface(data.surface, {
                begin() {
                  throw new Error("original owner");
                },
              });
            });
          },
          resizeSurface() {},
          setSurfaceAppearance() {},
          drawPicture() {
            return false;
          },
          readSurface() {
            return null;
          },
          flushSurfaces() {
            return [];
          },
          detachSurface() {
            disposed++;
            if (cleanupFails) throw new Error("old owner cleanup failed");
          },
        })),
    );
    host.handle({ type: "surface", op: "attach", surface: 8403 });
    host.handle({ type: "surface", op: "attach", surface: 8403 });
    await host.ready();
    expect(() => drawingBackend(8403, 1)).toThrow("replacement failed before registration");
    host.handle({ type: "surface", op: "detach", surface: 8403 });
    await host.ready();
    expect(disposed).toBe(1);
    expect(() => drawingBackend(8403, 1)).toThrow("not drawn here");
    expect(failures).toEqual(
      cleanupFails
        ? ["replacement failed before registration", "old owner cleanup failed"]
        : ["replacement failed before registration"],
    );
  });

test("a rejected surface loader still allows failed-surface detach", async () => {
  const failures: string[] = [];
  const host = createQueuedSurfaceHost<SurfaceAttachMessage>(
    {
      trace() {},
      picture() {},
      pictureDrawn() {},
      pixels() {},
      failed: (message) => {
        failures.push(message);
      },
    },
    () => {
      return fixturePromise(() => {
        throw new Error("loader failed");
      });
    },
  );
  host.handle({ type: "surface", op: "attach", surface: 8404 });
  await host.ready();
  expect(() => drawingBackend(8404, 1)).toThrow("loader failed");
  host.handle({ type: "surface", op: "detach", surface: 8404 });
  await host.ready();
  expect(() => drawingBackend(8404, 1)).toThrow("not drawn here");
  expect(failures).toEqual(["loader failed"]);
});
