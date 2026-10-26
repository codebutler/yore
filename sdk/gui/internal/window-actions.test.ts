// A window's default and cancel buttons on the kernel: Enter or Escape that
// nothing else took presses the first eligible button declaring it, with or
// without a focused control. Both renderers share this policy.

import { expect, test } from "bun:test";
import type { KeyInput } from "../../platform/keyboard.ts";
import { RecordingRenderer } from "../widget-kernel.ts";
import { Box } from "./widgets/box.ts";
import { Button } from "./widgets/button.ts";
import { Input } from "./widgets/input.ts";

function renderer() {
  return new RecordingRenderer({
    keyboardDelivery: "direct",
    tabExecutor: "shared",
    buttonExecutor: { pointer: "shared", key: "shared", programmatic: "shared" },
    checkExecutor: {
      checkbox: { pointer: "shared", key: "shared", programmatic: "shared" },
      radio: { pointer: "shared", key: "shared", programmatic: "shared", arrows: "shared" },
    },
    sliderExecutor: { pointer: "shared", key: "shared" },
    editingExecutor: "shared",
    scrollExecutor: { wheel: "shared", key: "shared", reveal: "shared" },
  });
}

const key = (name: string, extra: Partial<KeyInput> = {}): KeyInput => ({
  kind: "down",
  key: name,
  code: name,
  keyCode: 0,
  location: 0,
  repeat: false,
  shift: false,
  alt: false,
  ctrl: false,
  meta: false,
  inText: false,
  composing: false,
  preventDefault() {},
  consume() {},
  ...extra,
});

function form() {
  const clicks: string[] = [];
  const ok = new Button("OK").defaultButton(true).onClick(() => void clicks.push("ok"));
  const cancel = new Button("Cancel").cancelButton(true).onClick(() => void clicks.push("cancel"));
  const other = new Button("Other").onClick(() => void clicks.push("other"));
  const name = new Input();
  const root = new Box().flow("column").children([name, other, ok, cancel]);
  const r = renderer();
  const mounted = root.mount(r, "form");
  const inputs = r.mounts[0]!.inputs;
  return { clicks, ok, cancel, other, name, inputs, mounted };
}

test("the setters declare one action each and read back", () => {
  const { ok, cancel, mounted } = form();
  expect(ok.isDefaultButton()).toBe(true);
  expect(cancel.isCancelButton()).toBe(true);
  ok.cancelButton(false);
  expect(ok.isDefaultButton()).toBe(true);
  ok.defaultButton(false);
  expect(ok.isDefaultButton()).toBe(false);
  mounted.dispose();
});

test("Enter in a field presses the default button; Escape the cancel button", () => {
  const { clicks, name, inputs, mounted } = form();
  inputs.observeFocus({ id: name.id, focused: true });
  inputs.key(key("Enter", { inText: true }));
  inputs.key(key("Escape", { inText: true }));
  expect(clicks).toEqual(["ok", "cancel"]);
  mounted.dispose();
});

test("with nothing focused, Enter and Escape still reach the window's buttons", () => {
  const { clicks, inputs, mounted } = form();
  inputs.key(key("Enter"));
  inputs.key(key("Escape"));
  expect(clicks).toEqual(["ok", "cancel"]);
  mounted.dispose();
});

test("a focused button keeps its own Enter; a multi-line field types a new line", () => {
  const { clicks, other, name, inputs, mounted } = form();
  inputs.observeFocus({ id: other.id, focused: true });
  inputs.key(key("Enter"));
  expect(clicks).toEqual(["other"]);
  inputs.observeFocus({ id: name.id, focused: true });
  inputs.key(key("Enter", { inText: true, inMultilineText: true }));
  expect(clicks).toEqual(["other"]);
  mounted.dispose();
});

test("a chord, a repeat or a disabled default button presses nothing", () => {
  const { clicks, ok, inputs, mounted } = form();
  inputs.key(key("Enter", { ctrl: true }));
  inputs.key(key("Enter", { repeat: true }));
  ok.enabled(false);
  inputs.key(key("Enter"));
  expect(clicks).toEqual([]);
  mounted.dispose();
});

test("a host that held the key presses the action itself", () => {
  const { clicks, ok, mounted } = form();
  expect(ok.pressWindowAction("cancel")).toBe(true);
  expect(ok.pressWindowAction("default")).toBe(true);
  expect(clicks).toEqual(["cancel", "ok"]);
  mounted.dispose();
});
