// GroupBox, PictureBox, Shape and Line (plan 2026-09-25-wrench-g1.md §
// G1.3b): the face stays behind whatever a caller does with the children, a
// click is the box's own only on the box, and the readers answer what was set.

import { expect, test } from "bun:test";
import { Color } from "../../../std/color.ts";
import { RecordingRenderer, type WidgetNode } from "../../widget-kernel.ts";
import { Button } from "./button.ts";
import { GroupBox } from "./group-box.ts";
import { PictureBox } from "./picture-box.ts";
import { Line } from "./line.ts";
import { Shape } from "./shape.ts";

const bounds = { left: 0, top: 0, right: 10, bottom: 10, width: 10, height: 10 };
const modifiers = { shift: false, alt: false, ctrl: false, meta: false };
function press(renderer: RecordingRenderer, target: WidgetNode): void {
  renderer.emit({
    type: "press",
    id: target.id,
    button: 0,
    clientX: 1,
    clientY: 1,
    clickCount: 1,
    bounds,
    modifiers,
  });
}

test("a GroupBox's children go inside its frame, and replacing them keeps the frame", () => {
  const ok = new Button("OK");
  const box = new GroupBox("Options").child(ok);
  const [face, content] = box.childNodes;
  expect(box.childNodes).toHaveLength(2);
  expect(ok.parent).toBe(content!);
  box.replaceChildren([new Button("A"), new Button("B")]);
  expect(box.childNodes[0]).toBe(face!);
  expect(content!.childNodes).toHaveLength(2);
  box.clearChildren();
  expect(box.childNodes).toHaveLength(2);
  expect(content!.childNodes).toHaveLength(0);
  expect(box.getTitle()).toBe("Options");
  expect(box.state.semantics.label).toBe("Options");
});

test("a GroupBox's Click is a press on the box, not on a widget it holds", () => {
  const ok = new Button("OK");
  const box = new GroupBox("Options").child(ok);
  const clicks: string[] = [];
  box.onClick(() => void clicks.push("box"));
  const renderer = new RecordingRenderer();
  const mounted = box.mount(renderer, "root");
  press(renderer, ok);
  press(renderer, box);
  press(renderer, box.childNodes[1]!);
  expect(clicks).toEqual(["box", "box"]);
  mounted.dispose();
});

test("a disabled GroupBox greys its frame and is disabled itself", () => {
  const box = new GroupBox("x").enabled(false);
  expect(box.isEnabled()).toBe(false);
  expect(box.childNodes[0]!.state.paint.opacity).toBe(0.5);
  box.enabled(true);
  expect(box.childNodes[0]!.state.paint.opacity).toBe(1);
});

test("a PictureBox's drawing moves the pen, and refresh asks for a paint", () => {
  const pb = new PictureBox().textSize(10);
  let paints = 0;
  pb.onPaint(() => void paints++);
  pb.line(0, 0, 40, 40);
  expect([pb.getPenX(), pb.getPenY()]).toEqual([40, 40]);
  pb.drawText("Hi");
  expect([pb.getPenX(), pb.getPenY()]).toEqual([0, 52]);
  pb.penX(5).penY(6);
  expect([pb.getPenX(), pb.getPenY()]).toEqual([5, 6]);
  pb.refresh();
  expect(paints).toBe(1);
  pb.clear();
  expect([pb.getPenX(), pb.getPenY()]).toEqual([0, 0]);
  expect(pb.stretch().isStretched()).toBe(true);
  expect(pb.bordered(false).isBordered()).toBe(false);
  expect(pb.picture("x.png").getPicture()).toBe("x.png");
  pb.dispose();
});

test("Shape and Line answer what was set", () => {
  const shape = new Shape("circle").fillColor(Color.accent).strokeColor(null).strokeWidth(0);
  expect(shape.getFigure()).toBe("circle");
  expect(shape.getFillColor()?.toString()).toBe("accent");
  expect(shape.getStrokeColor()).toBeNull();
  expect(shape.getStrokeWidth()).toBe(1);
  const line = new Line().direction("up").strokeWidth(3);
  expect([line.getDirection(), line.getStrokeWidth()]).toEqual(["up", 3]);
  expect(line.getStrokeColor().toString()).toBe("foreground");
});
