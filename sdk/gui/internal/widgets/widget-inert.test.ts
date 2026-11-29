import { widgetKernel } from "../widget-kernel-access.ts";
import { expect, test } from "bun:test";
import { signal } from "../../../std/signal.ts";
import { recordingEnvironment } from "../../test-environment.ts";
import { RecordingRenderer } from "../../widget-kernel.ts";
import { Box } from "./box.ts";
import { Button } from "./button.ts";
import { Popover } from "./popover.ts";

test("inert retains a boolean and records mount state and reversible patches", () => {
  const renderer = new RecordingRenderer();
  const child = new Button("Child").tabIndex(3);
  const parent = new Box().inert().child(child);
  const mounted = widgetKernel(parent).mount(renderer, "test");
  expect(renderer.mounts[0].root.state.semantics.inert).toBe(true);
  expect(widgetKernel(child).state.semantics).toMatchObject({ tabIndex: 3 });
  expect(widgetKernel(child).state.semantics.inert).toBeUndefined();
  expect(parent.inert(false)).toBe(parent);
  mounted.flush();
  expect(renderer.batches.flat()).toContainEqual({
    type: "semantics",
    id: parent.id,
    changes: { inert: false },
  });
  parent.inert();
  mounted.flush();
  expect(renderer.batches.flat()).toContainEqual({
    type: "semantics",
    id: parent.id,
    changes: { inert: true },
  });
  expect(widgetKernel(child).state.semantics.tabIndex).toBe(3);
  mounted.dispose();
});

test("bindInert follows its signal before and after mount and stops on disposal", () => {
  const value = signal(true);
  const widget = new Box().bindInert(value);
  expect(widgetKernel(widget).state.semantics.inert).toBe(true);
  value.set(false);
  expect(widgetKernel(widget).state.semantics.inert).toBe(false);
  const renderer = new RecordingRenderer();
  const mounted = widgetKernel(widget).mount(renderer, "test");
  value.set(true);
  mounted.flush();
  expect(renderer.batches.flat()).toContainEqual({
    type: "semantics",
    id: widget.id,
    changes: { inert: true },
  });
  widget.dispose();
  const count = renderer.batches.length;
  value.set(false);
  expect(widgetKernel(widget).state.semantics.inert).toBe(true);
  expect(renderer.batches).toHaveLength(count);
});

test("shared Tab and programmatic focus skip an inert ancestor and restore after toggling", () => {
  const renderer = new RecordingRenderer();
  const first = new Button("First"),
    inside = new Button("Inside"),
    last = new Button("Last");
  const inner = new Box().inert(false).child(inside);
  const parent = new Box().inert().child(inner);
  const root = new Box().children([first, parent, last]);
  const mounted = widgetKernel(root).mount(renderer, "test");
  mounted.selectInputLead(true);
  const inputs = renderer.mounts[0].inputs;
  const tab = (shift = false) =>
    inputs.key({
      kind: "down",
      key: "Tab",
      code: "Tab",
      keyCode: 9,
      location: 0,
      repeat: false,
      shift,
      alt: false,
      ctrl: false,
      meta: false,
      inText: false,
      composing: false,
      preventDefault() {},
      consume() {},
    });
  inputs.observeFocus({ id: first.id, focused: true });
  tab();
  expect(renderer.commands.at(-1)).toMatchObject({ type: "focus", id: last.id });
  inputs.observeFocus({ id: last.id, focused: true });
  tab(true);
  expect(renderer.commands.at(-1)).toMatchObject({ type: "focus", id: first.id });
  const requests = renderer.focusRequests.length;
  inside.focus();
  expect(renderer.focusRequests).toHaveLength(requests);
  parent.inert(false);
  inputs.observeFocus({ id: first.id, focused: true });
  tab();
  expect(renderer.commands.at(-1)).toMatchObject({ type: "focus", id: inside.id });
  mounted.dispose();
});

test("Popover is inert before placement and throughout its dismissal animation", () => {
  const host = recordingEnvironment(320, false);
  const popover = new Popover({
    anchor: { left: 0, top: 0, right: 50, bottom: 20 },
    content: new Button("Pick"),
  });
  expect(widgetKernel(popover).state.semantics.inert).toBe(true);
  host.renderer.commandResults.push(
    { type: "rect", rect: { left: 0, top: 0, right: 80, bottom: 30, width: 80, height: 30 } },
    { type: "rect", rect: { left: 0, top: 20, right: 80, bottom: 50, width: 80, height: 30 } },
  );
  popover.openOverlay(host.environment);
  expect(widgetKernel(popover).state.semantics.inert).toBe(false);
  popover.close();
  expect(popover.lifecycle).toBe("mounted");
  expect(widgetKernel(popover).state.semantics.inert).toBe(true);
  host.scheduler.advance(120);
  expect(popover.lifecycle).toBe("disposed");
  host.environment.dispose();
});
