// Frame (it replaced GroupBox, Fieldset and Panel) and Shape (Line folded
// in): a frame's title is made for its look, its children follow it, and
// the readers answer what was set.

import { widgetKernel } from "../widget-kernel-access.ts";
import { expect, test } from "bun:test";
import { Color } from "../../../std/color.ts";
import { Button } from "./button.ts";
import { Frame } from "./frame.ts";
import { Shape } from "./shape.ts";
import type { Text } from "./text.ts";

const textOf = (node: unknown) => (node as Text).getText();

test("a Frame's children follow its face, and replacing them keeps the face", () => {
  const ok = new Button("OK");
  const frame = new Frame("Options").child(ok);
  const [face] = frame.childNodes;
  expect(frame.childNodes).toEqual([face, ok]);
  expect(face.kind).toBe("box");
  expect(textOf(face.childNodes[0])).toBe("Options");
  frame.replaceChildren([new Button("A"), new Button("B")]);
  expect(frame.childNodes[0]).toBe(face);
  expect(frame.childNodes).toHaveLength(3);
  frame.clearChildren();
  expect(frame.childNodes).toEqual([face]);
  frame.title("Settings");
  expect(frame.getTitle()).toBe("Settings");
  expect(widgetKernel(frame).state.semantics.label).toBe("Settings");
  expect(frame.titleWidget?.getText()).toBe("Settings");
});

test("a Frame's look draws its title: a legend, a caption, a section band", () => {
  const frame = new Frame("Network").child(new Button("OK"));
  expect(frame.getLook()).toBe("group");
  frame.look("panel");
  expect(frame.titleWidget?.getStyle()).toBe("body");
  expect(widgetKernel(frame.childNodes[0]).state.layout.hidden === true).toBe(true);
  frame.section("globe", "Storage");
  expect(frame.getLook()).toBe("section");
  expect(frame.titleWidget).toBeNull();
  expect(frame.childNodes).toHaveLength(3);
  expect(frame.getTitle()).toBe("Storage");
  frame.borderless();
  expect(frame.getLook()).toBe("plain");
  expect(frame.childNodes).toHaveLength(2);
});

test("a disabled Frame dims its border and title and is disabled itself", () => {
  const frame = new Frame("x").enabled(false);
  expect(frame.isEnabled()).toBe(false);
  expect(widgetKernel(frame.childNodes[0]).state.paint.opacity).toBe(0.5);
  frame.enabled(true);
  expect(widgetKernel(frame.childNodes[0]).state.paint.opacity).toBe(1);
});

test("a Shape answers what was set, a line figure included", () => {
  const shape = new Shape("circle").fillColor(Color.accent).strokeColor(null).strokeWidth(0);
  expect(shape.getFigure()).toBe("circle");
  expect(shape.getFillColor()?.toString()).toBe("accent");
  expect(shape.getStrokeColor()).toBeNull();
  expect(shape.getStrokeWidth()).toBe(1);
  const line = new Shape("horizontalLine").figure("diagonalUp").strokeWidth(3);
  expect([line.getFigure(), line.getStrokeWidth()]).toEqual(["diagonalUp", 3]);
  expect(line.getStrokeColor()?.toString()).toBe("foreground");
});
