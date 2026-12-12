import { expect, test } from "bun:test";
import {
  validateCanvasSurfaceAction,
  validateCanvasSurfaceState,
} from "./canvas-surface-contract.ts";

test("Canvas surface state requires one closed profile and coherent fixed dimensions", () => {
  expect(() => {
    validateCanvasSurfaceState({
      profile: "blit",
      fixed: true,
      width: 320,
      height: 200,
      pixelated: false,
    });
  }).not.toThrow();
  expect(() => {
    validateCanvasSurfaceState({
      profile: "blit",
      fixed: true,
      width: 0,
      height: 200,
      pixelated: false,
    });
  }).toThrow("positive integer dimensions");
  expect(() => {
    validateCanvasSurfaceState({
      profile: "blit",
      fixed: false,
      width: 320,
      pixelated: true,
    });
  }).toThrow("fluid surfaces");
});

test("Canvas surface actions are admitted only by their declared family", () => {
  expect(() => {
    validateCanvasSurfaceAction("unclaimed", { type: "request-pointer-lock" });
  }).not.toThrow();
  expect(() => {
    validateCanvasSurfaceAction("unclaimed", {
      type: "set-text-input-area",
      area: {
        editable: true,
        composing: true,
        caret: { left: 10, top: 20, width: 2, height: 18 },
      },
    });
  }).not.toThrow();
  expect(() => {
    validateCanvasSurfaceAction("worker", { type: "set-text-input-area", area: null });
  }).not.toThrow();
  expect(() => {
    validateCanvasSurfaceAction("mirror", {
      type: "blit-pixels",
      data: { width: 1, height: 1, data: new Uint8ClampedArray(4) },
      x: 0,
      y: 0,
    });
  }).toThrow("mirror surface does not support blit-pixels");
  expect(() => {
    validateCanvasSurfaceAction("worker", { type: "worker-frame-committed" });
  }).not.toThrow();
  expect(() => {
    validateCanvasSurfaceAction("worker", { type: "encode-png" });
  }).toThrow("worker surface does not support encode-png");
  expect(() => {
    validateCanvasSurfaceAction("drawing", { type: "encode-png" });
  }).not.toThrow();
});
