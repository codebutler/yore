import { expect, test } from "bun:test";
import { NativeWorkerWebGLCanvas } from "./worker-canvas.ts";
import type { WorkerWebGL } from "../../renderer/worker-surface-contract.ts";

test("native WebGL canvas exposes the guest canvas and tracks drawing-buffer resizes", () => {
  const gl = {} as WebGLRenderingContext;
  const resizes: number[][] = [];
  const view = {
    gl,
    width: 240,
    height: 136,
    resize(width: number, height: number) {
      resizes.push([width, height]);
    },
  } as WorkerWebGL;
  const canvas = new NativeWorkerWebGLCanvas(view);
  expect(gl.canvas).toBe(canvas);
  expect(canvas.getContext("webgl")).toBe(gl);
  expect(canvas.getContext("2d")).toBeNull();
  canvas.width = 1024;
  canvas.height = 576;
  expect(resizes).toEqual([
    [1024, 136],
    [1024, 576],
  ]);
  expect(canvas.clientWidth).toBe(1024);
  expect(canvas.clientHeight).toBe(576);
  canvas.style.setProperty("width", "1024px");
  expect(canvas.style.width).toBe("1024px");
  canvas.style.removeProperty("width");
  expect(canvas.style.width).toBeUndefined();
});
