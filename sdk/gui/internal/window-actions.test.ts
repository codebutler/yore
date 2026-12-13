// A window's default and cancel buttons on the kernel: Enter or Escape that
// nothing else took presses the first eligible button declaring it, with or
// without a focused control. Both renderers share this policy.

import { widgetKernel } from "./widget-kernel-access.ts";
import { expect, test } from "bun:test";
import type { KeyInput } from "../../platform/keyboard.ts";
import { RecordingRenderer } from "../widget-kernel.ts";
import { Box } from "./widgets/box.ts";
import { Button } from "./widgets/button.ts";
import { Input } from "./widgets/input.ts";
import { Link } from "./widgets/link.ts";
import { CodeEditor } from "./widgets/code-editor.ts";
import { RichTextEditor } from "./widgets/rich-text-editor.ts";
import { recordingEnvironment } from "../test-environment.ts";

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
  const ok = new Button("OK").dialog({ primary: true }).onClick(() => void clicks.push("ok"));
  const cancel = new Button("Cancel").cancelButton(true).onClick(() => void clicks.push("cancel"));
  const other = new Button("Other").onClick(() => void clicks.push("other"));
  const name = new Input();
  const root = new Box().flow("column").children([name, other, ok, cancel]);
  const r = renderer();
  const mounted = widgetKernel(root).mount(r, "form");
  const inputs = r.mounts[0].inputs;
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

test("primary can be cleared or opted out of; mobile sizing leaves an explicit default alone", () => {
  const button = new Button("OK").dialog({ primary: true });
  expect(button.isDefaultButton()).toBe(true);
  button.dialog({ primary: false });
  expect(button.isDefaultButton()).toBe(false);
  button.dialog({ primary: true }).defaultButton(false);
  expect(button.isDefaultButton()).toBe(false);
  button.defaultButton(true).dialog({ mobile: true });
  expect(button.isDefaultButton()).toBe(true);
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

test("Enter on a focused Link opens it instead of pressing Default", () => {
  const { environment, renderer, links } = recordingEnvironment();
  const clicks: string[] = [];
  const link = new Link("yore:help", "Help");
  const ok = new Button("OK").defaultButton(true).onClick(() => void clicks.push("ok"));
  environment.mount(new Box().children([link, ok]));
  const inputs = renderer.mounts[0].inputs;
  inputs.observeFocus({ id: link.id, focused: true });
  inputs.key(key("Enter"));
  expect(links).toEqual(["yore:help"]);
  expect(clicks).toEqual([]);
  environment.dispose();
});

test("CodeEditor and RichTextEditor keep Enter and Shift+Enter", () => {
  for (const editor of [new CodeEditor(), new RichTextEditor()]) {
    const clicks: string[] = [];
    const ok = new Button("OK").defaultButton(true).onClick(() => void clicks.push("ok"));
    const root = new Box().children([editor, ok]);
    const r = renderer();
    const mounted = widgetKernel(root).mount(r, "form");
    const inputs = r.mounts[0].inputs;
    inputs.observeFocus({ id: editor.id, focused: true });
    inputs.key(key("Enter", { inText: true, inMultilineText: true }));
    inputs.key(key("Enter", { inText: true, inMultilineText: true, shift: true }));
    expect(clicks).toEqual([]);
    mounted.dispose();
  }
});

test("Ctrl/Cmd+Enter presses the default button even in a multi-line field", () => {
  const { clicks, name, inputs, mounted } = form();
  inputs.observeFocus({ id: name.id, focused: true });
  inputs.key(key("Enter", { inText: true, inMultilineText: true, ctrl: true }));
  inputs.key(key("Enter", { inText: true, inMultilineText: true, meta: true }));
  expect(clicks).toEqual(["ok", "ok"]);
  mounted.dispose();
});

test("other chords, a repeat, composition or a disabled default button presses nothing", () => {
  const { clicks, ok, inputs, mounted } = form();
  inputs.key(key("Enter", { alt: true }));
  inputs.key(key("Enter", { shift: true }));
  inputs.key(key("Enter", { ctrl: true, shift: true }));
  inputs.key(key("Enter", { repeat: true }));
  inputs.key(key("Enter", { composing: true }));
  ok.enabled(false);
  inputs.key(key("Enter"));
  inputs.key(key("Enter", { ctrl: true }));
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
