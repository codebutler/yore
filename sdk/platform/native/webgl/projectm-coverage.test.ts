// Gate: the native WebGL2 context implements every context method projectM's
// Emscripten glue (vendor/projectm/projectm.mjs) can call. A re-vendored
// projectM that reaches a new entry point fails here, by name, instead of on
// the native desktop at run time.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { NativeDrawingBuffer } from "./drawing-buffer.ts";
import { glContextCalls } from "./gl-calls.ts";
import { createNativeWebGL, type GlesSymbols } from "./webgl1.ts";

const GLUE = new URL("../../../../vendor/projectm/projectm.mjs", import.meta.url);

/** A WebGL2 context over a GLES table that does nothing. */
function webgl2(): object {
  const gles = new Proxy({}, { get: () => () => 0 }) as GlesSymbols;
  const buffer: NativeDrawingBuffer = {
    glesLibrary: "/nonexistent/libGLESv2.dylib",
    attributes: {
      alpha: true,
      depth: true,
      stencil: false,
      antialias: false,
      premultipliedAlpha: true,
      preserveDrawingBuffer: false,
    },
    width: 1,
    height: 1,
    defaultFramebuffer: () => 0,
    makeCurrent() {},
    readBegin() {},
    readEnd() {},
    isLost: () => false,
    lose() {},
    restore() {},
    resize() {},
    commit: () => true,
    dispose() {},
  };
  return createNativeWebGL(buffer, gles, 2);
}

/** True when `name` is a function somewhere on `object`'s prototype chain. */
function hasMethod(object: object, name: string): boolean {
  let current: unknown = object;
  while (current !== null && typeof current === "object") {
    const descriptor = Object.getOwnPropertyDescriptor(current, name);
    if (descriptor) return typeof descriptor.value === "function";
    current = Reflect.getPrototypeOf(current);
  }
  return false;
}

test("NativeWebGL2RenderingContext implements every method projectM's glue calls", () => {
  const calls = glContextCalls(readFileSync(GLUE, "utf8"));
  // The glue was read at all: an empty list would pass vacuously.
  expect(calls).toContain("drawArrays");
  const gl = webgl2();
  const missing = calls.filter((name) => !hasMethod(gl, name));
  expect(missing).toEqual([]);
});
