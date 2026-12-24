import { expect, test } from "bun:test";
import { RecordingRenderer } from "../../../../sdk/gui/widget-kernel.ts";
import { widgetKernel } from "../../../../sdk/gui/internal/widget-kernel-access.ts";
import { Box, type Widget } from "../../../../sdk/gui/toolkit.ts";
import { signal } from "../../../../sdk/std/signal.ts";
import type { Monitor } from "../../../../sdk/system/monitors.ts";
import { arrangement, fitted } from "./arrangement.ts";

const mode = { width: 1000, height: 500, refresh: 60_000 };
const monitor = (name: string, x: number): Monitor => ({
  name,
  label: name,
  enabled: true,
  modes: [mode],
  mode,
  x,
  y: 0,
  scale: 1,
  rotation: 0,
  width: mode.width,
  height: mode.height,
});

test("a monitor is picked by a press and dropped where it is let go", () => {
  const list = [monitor("A", 0), monitor("B", 1000)];
  const monitors = signal<readonly Monitor[]>(list);
  const picked = signal<Monitor | null>(null);
  const drops: unknown[] = [];
  const picture = arrangement({
    monitors,
    number: (each) => (each.name === "A" ? 1 : 2),
    picked,
    pick(each) {
      picked.set(each);
    },
    place({ name }, { x, y }) {
      drops.push([name, Math.round(x), Math.round(y)]);
    },
  });
  const renderer = new RecordingRenderer();
  widgetKernel(new Box().child(picture)).mount(renderer, "arrangement");
  const labelled = (node: Widget): Widget[] => [
    ...(node.getAriaLabel().endsWith(": B") ? [node] : []),
    ...node.childNodes.flatMap(labelled),
  ];
  const [box] = labelled(picture);
  if (!box) throw new Error("no box for B");
  const { scale } = fitted(list);
  const pointer = (phase: "down" | "move" | "up", x: number, y: number) => {
    renderer.emit({
      type: "pointer",
      id: box.id,
      phase,
      pointerId: 1,
      pointerType: "mouse",
      primary: true,
      button: 0,
      pressure: 0.5,
      buttons: phase === "up" ? 0 : 1,
      clientX: x,
      clientY: y,
      bounds: { left: 0, top: 0, right: 10, bottom: 10, width: 10, height: 10 },
      modifiers: { ctrl: false, meta: false, shift: false, alt: false },
    });
  };
  pointer("down", 100, 50);
  pointer("up", 101, 50);
  expect(picked.get()?.name).toBe("B");
  expect(drops).toEqual([]);
  pointer("down", 100, 50);
  pointer("move", 40, 60);
  pointer("up", 100 - 1500 * scale, 50 + 100 * scale);
  expect(drops).toEqual([["B", -500, 100]]);
});
