// Which popups lie over a question about permission: those it opened itself.

import { afterEach, beforeEach, expect, test } from "bun:test";
import { Z_LAYERS } from "../../platform/z-bands.ts";
import { recordingWindowEnvironment } from "../test-environment.ts";
import { Box, openPopover, Text, type Widget } from "../toolkit.ts";
import type { WidgetNode } from "../widget-kernel.ts";
import { isInAsked, openedBy, setAsked } from "./opened-by.ts";
import { widgetKernel } from "./widget-kernel-access.ts";

let host: ReturnType<typeof recordingWindowEnvironment>;
let question: Box;
beforeEach(() => {
  host = recordingWindowEnvironment();
  // (The recording host lays nothing out: a popover is told its size.)
  const command = host.renderer.command.bind(host.renderer);
  const rect = { left: 0, top: 0, right: 120, bottom: 26, width: 120, height: 26 };
  host.renderer.command = (tree, request) =>
    request.type === "measure" ? { type: "rect", rect } : command(tree, request);
  question = new Box();
});
afterEach(() => {
  setAsked(question, false);
  question.dispose();
  host.environment.dispose();
});

const layer = (node: WidgetNode) => widgetKernel(node).state.layout.zIndex ?? 0;
const open = (content: Widget, trigger: Widget) =>
  openPopover(
    { anchor: { left: 0, right: 10, top: 0, bottom: 10 }, content, trigger },
    host.environment,
  );

test("a popover opened from its own content opens, and lies under the question", () => {
  const inside = new Text("Inside");
  const content = new Box().child(inside);
  const alone = new Text("Alone");
  const loops = [open(content, inside), open(alone, alone)];
  setAsked(question, true);
  for (const each of loops) {
    expect(isInAsked(each)).toBe(false);
    expect(layer(each)).toBe(Z_LAYERS.modal);
    each.close();
  }
});

test("two popovers that open each other lie under the question", () => {
  const [one, other] = [new Text("One"), new Text("Other")];
  const loop = [open(one, other), open(other, one)];
  setAsked(question, true);
  for (const each of loop) {
    expect(isInAsked(each)).toBe(false);
    expect(layer(each)).toBe(Z_LAYERS.modal);
    each.close();
  }
});

test("what the question opened keeps its order over it, under the screensaver", () => {
  setAsked(question, true);
  const [popover, tooltip, menu] = [Z_LAYERS.modal, Z_LAYERS.tooltip, Z_LAYERS.menu].map((z) => {
    const popup = new Box();
    openedBy(popup, question, z);
    return { popup, z };
  });
  if (!popover || !tooltip || !menu) throw new Error("three popups");
  const layers = [popover, tooltip, menu].map(({ popup }) => layer(popup));
  // The window system puts the question itself one over its layer.
  const order = [Z_LAYERS.asked + 1, ...layers, Z_LAYERS.saver, Z_LAYERS.crash];
  expect(order).toEqual([...order].sort((a, b) => a - b));
  expect(new Set(order).size).toBe(order.length);
  setAsked(question, false);
  for (const { popup, z } of [popover, tooltip, menu]) {
    expect(layer(popup)).toBe(z);
    popup.dispose();
  }
});
