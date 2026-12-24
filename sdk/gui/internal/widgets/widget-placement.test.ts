// Widget's placement members (plan 2026-09-25-wrench-g1.md § G1.3a): move,
// width/height as Fixed sizing, the geometry readers, z-order within the
// container, tag, and enabled.

import { widgetKernel } from "../widget-kernel-access.ts";
import { expect, test } from "bun:test";
import { PROGRAM_Z_MAX, Z_LAYERS } from "../../../platform/z-bands.ts";
import { systemLayer } from "../system-layer.ts";
import { Sizing } from "../../sizing.ts";
import { Box } from "./box.ts";
import { Button } from "./button.ts";

test("move places a widget and makes a given size Fixed", () => {
  const w = new Box().absolute().move(12, 34, 100, 40);
  expect(widgetKernel(w).state.layout.left).toEqual({ unit: "px", value: 12 });
  expect(widgetKernel(w).state.layout.top).toEqual({ unit: "px", value: 34 });
  expect(widgetKernel(w).sizingValue).toEqual({
    width: { mode: "fixed", size: 100 },
    height: { mode: "fixed", size: 40 },
  });
  expect([w.getLeft(), w.getTop(), w.getWidth(), w.getHeight()]).toEqual([12, 34, 100, 40]);
  // Without a size, move leaves the sizing alone.
  w.move(1, 2);
  expect([w.getLeft(), w.getTop(), w.getWidth(), w.getHeight()]).toEqual([1, 2, 100, 40]);
});

test("width and height make their axis Fixed, keeping its min and max", () => {
  const w = new Box().widthSizing(Sizing.fill({ min: 20, max: 300 })).heightSizing("hug");
  w.width(150);
  expect(widgetKernel(w).sizingValue?.width).toEqual({
    mode: "fixed",
    size: 150,
    min: 20,
    max: 300,
  });
  expect(widgetKernel(w).sizingValue?.height).toEqual({ mode: "hug" });
  w.height(30);
  expect(widgetKernel(w).sizingValue?.height).toEqual({ mode: "fixed", size: 30 });
});

test("an unmounted widget with no Fixed size reads its plain length, or 0", () => {
  expect(new Box().getWidth()).toBe(0);
  expect(new Box().w(80).getWidth()).toBe(80);
  expect(new Box().left("auto").getLeft()).toBe(0);
});

test("no widget asks to lie over a question about permission; the system's own layers do", () => {
  expect(new Box().z(Z_LAYERS.menu).getZ()).toBe(Z_LAYERS.menu);
  expect(new Box().z(Number.MAX_SAFE_INTEGER).getZ()).toBe(PROGRAM_Z_MAX);
  expect(new Box().z(null).getZ()).toBeNull();
  expect(systemLayer(new Box(), Z_LAYERS.lock).getZ()).toBe(Z_LAYERS.lock);
});

test("bringToFront and sendToBack order a widget among its siblings", () => {
  const a = new Box();
  const b = new Box().z(5);
  const c = new Box();
  new Box().children([a, b, c]);
  a.bringToFront();
  expect(widgetKernel(a).state.layout.zIndex).toBe(6);
  c.sendToBack();
  expect(widgetKernel(c).state.layout.zIndex).toBe(-1);
  c.sendToBack();
  expect(widgetKernel(c).state.layout.zIndex).toBe(-1);
  b.bringToFront();
  expect(widgetKernel(b).state.layout.zIndex).toBe(7);
});

test("tag keeps a value the toolkit never reads", () => {
  const w = new Button("Go");
  expect(w.getTag()).toBeNull();
  expect(w.tag({ row: 3 }).getTag()).toEqual({ row: 3 });
});

test("enabled is one control state on every widget", () => {
  const box = new Box();
  expect(box.isEnabled()).toBe(true);
  box.enabled(false);
  expect(widgetKernel(box).state.control.enabled).toBe(false);
  expect(box.isEnabled()).toBe(false);
  const button = new Button("Go").enabled(false);
  expect(button.isEnabled()).toBe(false);
  expect(button.enabled().isEnabled()).toBe(true);
});
