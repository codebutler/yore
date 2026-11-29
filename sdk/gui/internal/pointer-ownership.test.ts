import { widgetKernel } from "./widget-kernel-access.ts";
import { expect, test } from "bun:test";
import { Box } from "./widgets/box.ts";
import { Button } from "./widgets/button.ts";
import { Canvas } from "./widgets/canvas.ts";
import { CodeEditor } from "./widgets/code-editor.ts";
import { Input } from "./widgets/input.ts";
import { RichTextEditor } from "./widgets/rich-text-editor.ts";
import { Select } from "./widgets/select.ts";
import { Slider } from "./widgets/slider.ts";
import { TerminalSurface } from "./widgets/terminal-surface.ts";
import { Text } from "./widgets/text.ts";
import { TextArea } from "./widgets/text-area.ts";
import type { Widget } from "./widgets/widget.ts";

const blocks = (widget: Widget) => widgetKernel(widget).state.interactions.dragBlock === true;

test("the kernel marks every pointer-owning control drag-blocking", () => {
  for (const control of [
    new Button("OK"),
    new Input(),
    new TextArea(),
    new Select(),
    new Slider(),
    new CodeEditor(),
    new RichTextEditor(),
    new TerminalSurface(),
  ])
    expect(blocks(control)).toBe(true);
});

test("plain content still drags its window unless it asks with noDrag()", () => {
  const box = new Box();
  expect(blocks(box)).toBe(false);
  expect(blocks(new Text("x"))).toBe(false);
  // A canvas decides for itself (a Wayland surface toggles it per press).
  expect(blocks(new Canvas())).toBe(false);
  expect(blocks(box.noDrag())).toBe(true);
});
