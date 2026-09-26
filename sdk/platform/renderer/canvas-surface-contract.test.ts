import { expect, test } from "bun:test";
import {
  validateCanvasSceneState,
  validateCanvasSurfaceAction,
  validateCanvasSurfaceState,
} from "./canvas-surface-contract.ts";

test("Canvas surface state requires one closed profile and coherent fixed dimensions", () => {
  expect(() =>
    validateCanvasSurfaceState({
      profile: "scene",
      fixed: true,
      width: 320,
      height: 200,
      pixelated: false,
    }),
  ).not.toThrow();
  expect(() =>
    validateCanvasSurfaceState({
      profile: "scene",
      fixed: true,
      width: 0,
      height: 200,
      pixelated: false,
    }),
  ).toThrow("positive integer dimensions");
  expect(() =>
    validateCanvasSurfaceState({
      profile: "blit",
      fixed: false,
      width: 320,
      pixelated: true,
    }),
  ).toThrow("fluid surfaces");
});

test("Canvas surface actions are admitted only by their declared family", () => {
  expect(() => validateCanvasSurfaceAction("scene", { type: "client-box" })).not.toThrow();
  expect(() =>
    validateCanvasSurfaceAction("scene", {
      type: "blit-pixels",
      data: { width: 1, height: 1, data: new Uint8ClampedArray(4) },
      x: 0,
      y: 0,
    }),
  ).toThrow("scene surface does not support blit-pixels");
  expect(() =>
    validateCanvasSurfaceAction("worker", { type: "worker-frame-committed" }),
  ).not.toThrow();
  expect(() => validateCanvasSurfaceAction("worker", { type: "borrow-skia-surface" })).toThrow(
    "worker surface does not support borrow-skia-surface",
  );
  expect(() => validateCanvasSurfaceAction("skia", { type: "borrow-skia-surface" })).not.toThrow();
  expect(() =>
    validateCanvasSurfaceAction("camera", {
      type: "camera-overlay",
      color: { token: "accent", opacity: 1 },
    }),
  ).not.toThrow();
});

test("retained scenes stay within scene and camera declarations", () => {
  const scene = { width: 10, height: 8, primitives: [] } as const;
  expect(() => validateCanvasSceneState("scene", scene)).not.toThrow();
  expect(() => validateCanvasSceneState("camera", scene)).not.toThrow();
  expect(() => validateCanvasSceneState("blit", scene)).toThrow("cannot retain a scene");
});
