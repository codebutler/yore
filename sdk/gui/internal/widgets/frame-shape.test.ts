// Frame (it replaced GroupBox, Fieldset and Panel) and Shape (Line folded
// in): a frame's title is made for its look, its children follow it, and
// the readers answer what was set.

import { expect, test } from "bun:test";
import { Color } from "../../../std/color.ts";
import { Button } from "./button.ts";
import { Frame } from "./frame.ts";
import { Shape } from "./shape.ts";
import type { Text } from "./text.ts";

const textOf = (node: unknown) => (node as Text).getText();

test("a Frame's title leads its children, and a new title keeps them", () => {
  const ok = new Button("OK");
  const frame = new Frame("Options").child(ok);
  expect(frame.kind).toBe("fieldset");
  expect(frame.childNodes).toHaveLength(2);
  expect(textOf(frame.childNodes[0])).toBe("Options");
  expect(frame.titleWidget?.getStyle()).toBe("legend");
  frame.title("Settings");
  expect(frame.childNodes.map((c) => (c === ok ? "ok" : textOf(c)))).toEqual(["Settings", "ok"]);
  expect(frame.getTitle()).toBe("Settings");
  expect(frame.state.semantics.label).toBe("Settings");
  frame.title("");
  expect(frame.childNodes).toEqual([ok]);
});

test("a Frame's look makes its title: a legend, a caption, a section band, none", () => {
  const frame = new Frame("Network");
  expect(frame.getLook()).toBe("group");
  frame.look("panel");
  expect(frame.titleWidget?.getStyle()).toBe("body");
  frame.section("globe", "Storage");
  expect(frame.getLook()).toBe("section");
  expect(frame.titleWidget).toBeNull();
  expect(frame.childNodes).toHaveLength(1);
  expect(frame.getTitle()).toBe("Storage");
  frame.borderless();
  expect(frame.getLook()).toBe("plain");
  expect(frame.childNodes).toHaveLength(0);
});

test("a disabled Frame dims its title and is disabled itself", () => {
  const frame = new Frame("x").enabled(false);
  expect(frame.isEnabled()).toBe(false);
  expect(frame.titleWidget!.state.paint.opacity).toBe(0.5);
  frame.enabled(true);
  expect(frame.titleWidget!.state.paint.opacity).toBe(1);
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
