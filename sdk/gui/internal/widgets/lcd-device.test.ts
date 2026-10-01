import { colorPaint } from "../../toolkit.ts";
import { expect, test } from "bun:test";
import type { RenderSnapshot } from "../../../platform/renderer/types.ts";
import { RecordingRenderer } from "../../widget-kernel.ts";
import { LcdDevice } from "./lcd-device.ts";
import { rgbColor } from "./widget.ts";
import { lcdDeviceScene } from "../../canvas-surface.ts";

function find(snapshot: RenderSnapshot, kind: RenderSnapshot["kind"]): RenderSnapshot[] {
  return [
    ...(snapshot.kind === kind ? [snapshot] : []),
    ...snapshot.children.flatMap((child) => find(child, kind)),
  ];
}

test("LcdDevice composes one closed retained shell and screen", () => {
  const device = lcdDeviceScene(new LcdDevice(), [
    {
      type: "rectangle",
      origin: [2, 3],
      size: [4, 5],
      fill: colorPaint(rgbColor(34, 34, 34)),
    },
  ]);
  const snapshot = device.snapshot();

  expect(find(snapshot, "canvas")).toHaveLength(1);
  expect(find(snapshot, "button")).toHaveLength(3);
  expect(find(snapshot, "canvas")[0].state.content.canvasScene).toMatchObject({
    width: 48,
    height: 32,
    pixelated: true,
    primitives: [{ type: "rectangle", origin: [2, 3], size: [4, 5] }],
  });
  expect(snapshot.children[0].state.paint.recipe).toBe("lcd-device-shell");
  expect(find(snapshot, "button").map((button) => button.state.content.text)).toEqual([
    "A",
    "B",
    "C",
  ]);
});

test("LcdDevice routes button presses as domain actions", () => {
  const renderer = new RecordingRenderer();
  const actions: string[] = [];
  const device = new LcdDevice().onAction((action) => actions.push(action));
  device.mount(renderer, "egg");
  const middle = find(device.snapshot(), "button")[1];

  renderer.emit({
    type: "press",
    id: middle.id,
    button: 0,
    clientX: 0,
    clientY: 0,
    clickCount: 1,
    bounds: { left: 0, top: 0, right: 32, bottom: 32, width: 32, height: 32 },
    modifiers: { shift: false, alt: false, ctrl: false, meta: false },
  });

  expect(actions).toEqual(["B"]);
});
