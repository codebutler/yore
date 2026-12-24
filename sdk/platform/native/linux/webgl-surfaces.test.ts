import { expect, test } from "bun:test";
import type { SkiaImage } from "../../renderer/skia-api.ts";
import type { SkiaWorkerSurfaces } from "../../renderer/skia-renderer.ts";
import type { NativeWorkerSurfaces } from "../webgl/worker-surfaces.ts";
import { linuxWebGLSurfaces, type WebGLDriver } from "./webgl-surfaces.ts";

type Context = Parameters<SkiaWorkerSurfaces["open"]>[2];

function computer({ software = false, refuses = false, tryCard = true } = {}) {
  const done: string[] = [];
  const surfaces = (name: string): NativeWorkerSurfaces => ({
    open(width, height, context) {
      done.push(`${name}: ${context}`);
      return {
        transfer: { type: "canvas-worker-transfer", width, height, displayPaced: true },
        take: () => null,
        close() {},
      };
    },
    live: () => 0,
    dispose() {},
  });
  const pictures: number[] = [];
  let take: (surface: number) => SkiaImage | null = () => null;
  const driver: WebGLDriver = {
    inSoftware: () => software,
    start() {
      done.push("ANGLE");
      if (refuses) throw new Error("no display");
    },
    picture: () => pictures.shift() ?? null,
  };
  const adopted: number[] = [];
  const made = linuxWebGLSurfaces({
    library: "libyore-skia.so",
    angleDirectory: "/usr/lib/yore/angle",
    tryCard,
    rest: surfaces("memory"),
    adopt(image) {
      adopted.push(image);
      return {} as SkiaImage; // Only handed on.
    },
    driver: () => driver,
    surfaces(options) {
      take = (surface) => options.window.importWorkerSurface(surface);
      return surfaces("webgl");
    },
  });
  const open = (context: Context) => made.open(40, 30, context, () => {});
  return { open, done, pictures, adopted, take: (surface: number) => take(surface) };
}

test("ANGLE is loaded by the first canvas that asks for WebGL, once", () => {
  const { open, done } = computer();
  open("offscreen");
  expect(done).toEqual(["memory: offscreen"]);
  open("webgl2");
  open("webgl");
  open("webgl-or-software");
  expect(done.slice(1)).toEqual([
    "ANGLE",
    "webgl: webgl2",
    "webgl: webgl",
    "webgl: webgl-or-software",
  ]);
});

test("where the processor draws, a canvas that can do without WebGL does", () => {
  const { open, done } = computer({ software: true });
  open("webgl-or-software");
  expect(done).toEqual(["memory: webgl-or-software"]);
  open("webgl");
  expect(done.slice(1)).toEqual(["ANGLE", "webgl: webgl"]);
});

test("a canvas that can do without WebGL gets it from a card only when that is asked for", () => {
  const { open, done } = computer({ tryCard: false });
  open("webgl-or-software");
  expect(done).toEqual(["memory: webgl-or-software"]);
  open("webgl2");
  expect(done.slice(1)).toEqual(["ANGLE", "webgl: webgl2"]);
});

test("a computer without WebGL says so, and is asked once", () => {
  const { open, done } = computer({ refuses: true });
  expect(() => open("webgl")).toThrow("this computer's graphics driver does not have");
  expect(() => open("webgl2")).toThrow("this computer's graphics driver does not have");
  open("webgl-or-software");
  expect(done).toEqual(["ANGLE", "memory: webgl-or-software"]);
});

test("a frame is adopted once, and none is no image", () => {
  const { open, pictures, adopted, take } = computer();
  open("webgl");
  pictures.push(7);
  expect(take(1)).not.toBeNull();
  expect(take(1)).toBeNull();
  expect(adopted).toEqual([7]);
});
