// Access keys end to end on the kernel (plan 2026-09-25-wrench-g1.md § G1.3):
// a caption's `&x` becomes the widget's access key, and Alt+x — when nothing
// handled the key — presses the first control in the window that marks it,
// or focuses the control a Label labels.

import { widgetKernel } from "./widget-kernel-access.ts";
import { expect, test } from "bun:test";
import type { KeyInput } from "../../platform/keyboard.ts";
import { RecordingRenderer } from "../widget-kernel.ts";
import { Button } from "./widgets/button.ts";
import { Checkbox } from "./widgets/checkbox.ts";
import { Box } from "./widgets/box.ts";
import { Input } from "./widgets/input.ts";
import { Text } from "./widgets/text.ts";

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

const alt = (code: string): KeyInput => ({
  kind: "down",
  key: code.slice(-1).toLowerCase(),
  code,
  keyCode: 0,
  location: 0,
  repeat: false,
  shift: false,
  alt: true,
  ctrl: false,
  meta: false,
  inText: false,
  composing: false,
  preventDefault() {},
  consume() {},
});

function form() {
  const clicks: string[] = [];
  const save = new Button("&Save").onClick(() => void clicks.push("save"));
  const other = new Button("&Stop").onClick(() => void clicks.push("stop"));
  const name = new Input();
  const caption = new Text("&Name:").labelFor(name);
  const wrap = new Checkbox("&Wrap");
  const plain = new Text("Tom & Jerry &Co");
  const root = new Box().flow("column").children([save, other, caption, name, wrap, plain]);
  const r = renderer();
  const mounted = widgetKernel(root).mount(r, "form");
  const inputs = r.mounts[0].inputs;
  inputs.observeFocus({ id: name.id, focused: true });
  return { clicks, save, other, name, caption, wrap, plain, root, r, inputs, mounted };
}

test("a caption's &x is the widget's access key; getText keeps the &", () => {
  const { save, caption, wrap, plain, mounted } = form();
  expect(widgetKernel(save).state.semantics.accessKey).toBe("s");
  expect(save.getText()).toBe("&Save");
  expect(widgetKernel(save).state.content.text).toBe("Save");
  expect(widgetKernel(caption).state.semantics.accessKey).toBe("n");
  expect(widgetKernel(wrap).state.semantics.accessKey).toBe("w");
  // A Label that labels nothing shows its & as written.
  expect(widgetKernel(plain).state.semantics.accessKey).toBeUndefined();
  expect(widgetKernel(plain).state.content.text).toBe("Tom & Jerry &Co");
  mounted.dispose();
});

test("Alt+key presses the first control marking it, in tree order", () => {
  const { clicks, inputs, mounted } = form();
  inputs.key(alt("KeyS"));
  expect(clicks).toEqual(["save"]);
  mounted.dispose();
});

test("Alt+key on a Label moves the focus to its control", () => {
  const { caption, name, wrap, root, r, inputs, mounted } = form();
  inputs.observeFocus({ id: wrap.id, focused: true });
  const before = r.commands.length;
  expect(root.pressAccessKey("n")).toBe(true);
  expect(widgetKernel(caption).state.semantics.accessTarget).toBe(name.id);
  expect(r.commands.slice(before)).toContainEqual({
    type: "focus",
    id: name.id,
    preventScroll: false,
  });
  mounted.dispose();
});

test("Alt+key on a checkbox turns it over", () => {
  const { wrap, inputs, mounted } = form();
  inputs.key(alt("KeyW"));
  expect(wrap.isChecked()).toBe(true);
  mounted.dispose();
});

test("a disabled control is skipped for the next that marks the key", () => {
  const { clicks, save, inputs, mounted } = form();
  save.enabled(false);
  inputs.key(alt("KeyS"));
  expect(clicks).toEqual(["stop"]);
  mounted.dispose();
});

test("a handler that prevents the key's default keeps the access key from acting", () => {
  const { clicks, name, inputs, mounted } = form();
  name.onKeyDown((e) => {
    e.preventDefault();
  });
  inputs.key(alt("KeyS"));
  expect(clicks).toEqual([]);
  mounted.dispose();
});

test("pressAccessKey answers false when nothing marks the key", () => {
  const { root, mounted } = form();
  expect(root.pressAccessKey("q")).toBe(false);
  mounted.dispose();
});
