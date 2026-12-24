// focusOnPress(false): a pointer press on a control that declares
// `pressFocus: "keep"` requests no focus in shared control policy (the Skia
// path, whose button and check executors are shared), and the DOM's native
// peer is told to keep its default focus off.

import { expect, test } from "bun:test";
import { required as requiredFixtureValue } from "../../std/testing/required.ts";
import { TestWidgetNode } from "./test-widget-node.ts";
import { RecordingRenderer } from "../widget-kernel.ts";
import { Box } from "./widgets/box.ts";
import { Button } from "./widgets/button.ts";
import { Input } from "./widgets/input.ts";
import { ListView } from "./widgets/list-view.ts";
import { VectorCanvas } from "./widgets/vector-canvas.ts";
import { widgetKernel } from "./widget-kernel-access.ts";
import { Window } from "./widgets/window.ts";

const sample = (down: boolean) => ({
  pointerId: 1,
  pointerType: "mouse" as const,
  primary: true,
  button: 0,
  buttons: down ? 1 : 0,
  clientX: 1,
  clientY: 1,
  bounds: { left: 0, top: 0, right: 2, bottom: 2, width: 2, height: 2 },
  modifiers: { shift: false, alt: false, ctrl: false, meta: false },
});

function pressButton(keep: boolean) {
  const renderer = new RecordingRenderer();
  const button = new Button("Copy");
  if (keep) button.focusOnPress(false);
  let presses = 0;
  button.onClick(() => presses++);
  const mounted = widgetKernel(button).mount(renderer, "desktop");
  const inputs = renderer.mounts[0].inputs;
  const pointer = (phase: "down" | "up") => ({
    type: "button-pointer" as const,
    id: button.id,
    operation: 1,
    phase,
    inside: true,
    sample: sample(phase === "down"),
  });
  inputs.button(pointer("down"));
  inputs.button(pointer("up"));
  const requested = renderer.focusRequests.map((request) => request.id);
  mounted.dispose();
  return { requested, presses, id: button.id };
}

test("focusOnPress(false) declares pressFocus keep, and true takes it back", () => {
  const button = new Button("Copy").focusOnPress(false);
  expect(widgetKernel(button).state.control.pressFocus).toBe("keep");
  expect(button.isFocusOnPress()).toBe(false);
  expect(widgetKernel(new Button("Copy")).state.control.pressFocus).toBeUndefined();
  expect(new Button("Copy").isFocusOnPress()).toBe(true);
  button.focusOnPress(true);
  expect(widgetKernel(button).state.control.pressFocus).toBeUndefined();
  expect(button.isFocusOnPress()).toBe(true);
});

test("focusOnPress(true) leaves a surface that takes the press focus alone", () => {
  const surface = new Box().takeFocusOnPress().focusOnPress(true);
  expect(widgetKernel(surface).state.control.pressFocus).toBe("take");
  expect(surface.isFocusOnPress()).toBe(true);
});

// A calculator's keypad: a key the mouse presses is activated, the focus
// stays on what had it (the window's keys still reach the form), and Tab
// still reaches the key for a keyboard user.
test("a key that does not take the focus on press is pressed, and Tab still focuses it", () => {
  const renderer = new RecordingRenderer();
  const field = new Input();
  const key = new Button("7").focusOnPress(false);
  let presses = 0;
  key.onClick(() => presses++);
  const root = new Box().child(field).child(key);
  const mounted = widgetKernel(root).mount(renderer, "keypad");
  mounted.selectInputLead(true);
  const inputs = renderer.mounts[0].inputs;
  inputs.observeFocus({ id: field.id, focused: true });
  const pointer = (phase: "down" | "up") => ({
    type: "button-pointer" as const,
    id: key.id,
    operation: 1,
    phase,
    inside: true,
    sample: sample(phase === "down"),
  });
  inputs.button(pointer("down"));
  inputs.button(pointer("up"));
  expect(presses).toBe(1);
  expect(renderer.focusRequests).toEqual([]);
  inputs.key({
    kind: "down",
    key: "Tab",
    code: "Tab",
    keyCode: 9,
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
  });
  expect(renderer.commands.at(-1)).toMatchObject({ type: "focus", id: key.id });
  mounted.dispose();
});

test("a pressed button takes the focus by default", () => {
  const { requested, presses, id } = pressButton(false);
  expect(requested).toEqual([id]);
  expect(presses).toBe(1);
});

test("a keep-focus button is pressed without taking the focus", () => {
  const { requested, presses } = pressButton(true);
  expect(requested).toEqual([]);
  expect(presses).toBe(1);
});

test("a keep-focus check box toggles without taking the focus", () => {
  for (const keep of [false, true]) {
    const checkbox = new TestWidgetNode("checkbox")
      .control({ checked: false, enabled: true, ...(keep ? { pressFocus: "keep" } : {}) })
      .semantics({ checked: false });
    const renderer = new RecordingRenderer();
    const mounted = checkbox.mount(renderer, "check");
    const inputs = renderer.mounts[0].inputs;
    const operation = inputs.beginCheckOperation(checkbox.id, "pointer");
    const pointer = (phase: "down" | "up") =>
      inputs.check({
        type: "check-pointer",
        id: checkbox.id,
        operation,
        phase,
        inside: true,
        sample: sample(phase === "down"),
      });
    pointer("down");
    pointer("up");
    expect(checkbox.state.semantics.checked).toBe(true);
    expect(renderer.focusRequests.map((request) => request.id)).toEqual(keep ? [] : [checkbox.id]);
    mounted.dispose();
  }
});

// Declaring editOperations only routes the Edit commands. A leaf surface that
// nothing native focuses (a drawing) opts in with takeFocusOnPress.
test("a container that declares editing operations is no focus stop", () => {
  const container = new Box().editOperations(["copy", "select-all"]);
  const { control, semantics } = widgetKernel(container).state;
  expect([control.focusStop, control.pressFocus, semantics.focusable]).toEqual([
    undefined,
    undefined,
    undefined,
  ]);
});

test("takeFocusOnPress makes a focus stop that takes the press focus", () => {
  const surface = new Box();
  expect(widgetKernel(surface).state.control.pressFocus).toBeUndefined();
  surface.takeFocusOnPress();
  const { control, semantics } = widgetKernel(surface).state;
  expect([control.focusStop, control.pressFocus, semantics.focusable]).toEqual([
    true,
    "take",
    true,
  ]);
  // A focusability the widget set for itself is left alone.
  const own = widgetKernel(new Box())
    .semantics({ focusable: false } as never)
    .takeFocusOnPress();
  expect(widgetKernel(own).state.semantics.focusable).toBe(false);
});

test("a press inside a container that only declares editing operations requests no focus", () => {
  const renderer = new RecordingRenderer();
  const inner = new Box();
  const container = new Box().editOperations(["copy"]).child(inner);
  const mounted = widgetKernel(container).mount(renderer, "edit-container");
  renderer.mounts[0].inputs.event({
    type: "pointer",
    id: inner.id,
    phase: "down",
    ...sample(true),
  } as never);
  expect(renderer.focusRequests).toEqual([]);
  mounted.dispose();
});

test("a window that answers editing commands (a document's history) stays out of the Tab order", () => {
  const win = new Window({ frame: { name: "doc" } });
  win.editOperations(["undo", "redo"]);
  const { control, semantics } = widgetKernel(win).state;
  expect([control.focusStop, control.pressFocus, semantics.focusable]).toEqual([
    undefined,
    undefined,
    undefined,
  ]);
});

test("a primary press on an editing surface, or inside it, requests its focus", () => {
  const renderer = new RecordingRenderer();
  const inner = new Box();
  const surface = new Box().takeFocusOnPress().editOperations(["copy"]).child(inner);
  const mounted = widgetKernel(surface).mount(renderer, "edit-surface");
  const inputs = renderer.mounts[0].inputs;
  const press = (id: number, button = 0) =>
    inputs.event({
      type: "pointer",
      id,
      phase: "down",
      ...sample(true),
      button,
    } as never);
  press(inner.id);
  expect(renderer.focusRequests.map((request) => request.id)).toEqual([surface.id]);
  // Taking the focus must not scroll the surface under the pointer.
  expect(renderer.focusRequests[0].preventScroll).toBe(true);
  // A secondary press does not move the focus.
  renderer.focusRequests.length = 0;
  press(surface.id, 2);
  expect(renderer.focusRequests).toEqual([]);
  mounted.dispose();
});

test("a press on a canvas that declares editing operations requests its focus", () => {
  const renderer = new RecordingRenderer();
  const canvas = new VectorCanvas().takeFocusOnPress().editOperations(["select-all"]);
  const mounted = widgetKernel(canvas).mount(renderer, "edit-canvas");
  renderer.mounts[0].inputs.event({
    type: "vector-canvas-pointer",
    id: canvas.id,
    sample: { phase: "down", x: 1, y: 1, pointerId: 1, pointerType: "mouse", button: 0 },
  } as never);
  expect(renderer.focusRequests.map((request) => request.id)).toEqual([canvas.id]);
  mounted.dispose();
});

test("a button inside an editing surface keeps its own press", () => {
  const renderer = new RecordingRenderer();
  const button = new Button("Go").focusOnPress(false);
  const surface = new Box().takeFocusOnPress().editOperations(["copy"]).child(button);
  const mounted = widgetKernel(surface).mount(renderer, "edit-surface-button");
  renderer.mounts[0].inputs.event({
    type: "pointer",
    id: button.id,
    phase: "down",
    ...sample(true),
  } as never);
  expect(renderer.focusRequests).toEqual([]);
  mounted.dispose();
});

test("a field or another focus stop inside an editing surface keeps its own press", () => {
  const renderer = new RecordingRenderer();
  const field = new Input();
  const stop = new Box().focusStop();
  const plain = new Box().child(stop);
  const surface = new Box().takeFocusOnPress().editOperations(["copy"]).child(field).child(plain);
  const mounted = widgetKernel(surface).mount(renderer, "edit-surface-stops");
  const down = (id: number) =>
    renderer.mounts[0].inputs.event({
      type: "pointer",
      id,
      phase: "down",
      ...sample(true),
    } as never);
  down(field.id);
  expect(renderer.focusRequests).toEqual([]);
  // The inner stop takes its own press; the surface around it is not asked.
  down(stop.id);
  expect(renderer.focusRequests.map((request) => request.id)).toEqual([stop.id]);
  mounted.dispose();
});

test("a plain button inside an editing surface keeps its own press", () => {
  const renderer = new RecordingRenderer();
  const button = new Button("Go");
  const surface = new Box().takeFocusOnPress().editOperations(["copy"]).child(button);
  const mounted = widgetKernel(surface).mount(renderer, "edit-surface-plain-button");
  renderer.mounts[0].inputs.event({
    type: "pointer",
    id: button.id,
    phase: "down",
    ...sample(true),
  } as never);
  // The surface asks for nothing; the button's own policy decides its focus.
  expect(renderer.focusRequests.some((request) => request.id === surface.id)).toBe(false);
  mounted.dispose();
});

// When another window is activated (a key that keeps the focus was pressed
// there, or its titlebar), the window left behind gives up the focus it
// holds; one that holds none asks the renderer for nothing.
test("releaseInputRouteFocus clears only a focus the root holds", () => {
  const renderer = new RecordingRenderer();
  const field = new Input();
  const root = new Box().child(field);
  const mounted = widgetKernel(root).mount(renderer, "window");
  widgetKernel(root).releaseInputRouteFocus();
  expect(renderer.focusRequests).toEqual([]);
  renderer.mounts[0].inputs.observeFocus({ id: field.id, focused: true });
  widgetKernel(root).releaseInputRouteFocus();
  expect(renderer.focusRequests.map((request) => request.id)).toEqual([null]);
  mounted.dispose();
});

// A window that gave up its focus gets it back when it leads again (its
// titlebar or taskbar button reactivates it), as a window system returns the
// keys to the control that last had them.
function releasedField() {
  const renderer = new RecordingRenderer();
  const field = new Input();
  const other = new Input();
  const root = new Box().child(field).child(other);
  const mounted = widgetKernel(root).mount(renderer, "window");
  mounted.selectInputLead(true);
  renderer.mounts[0].inputs.observeFocus({ id: field.id, focused: true });
  mounted.selectInputLead(false);
  widgetKernel(root).releaseInputRouteFocus();
  renderer.mounts[0].inputs.observeFocus({ id: field.id, focused: false });
  renderer.focusRequests.length = 0;
  const settle = () => new Promise((resolve) => setTimeout(resolve, 5));
  return { renderer, field, other, root, mounted, settle };
}

test("a window that leads again restores the focus it released", async () => {
  const { renderer, field, mounted, settle } = releasedField();
  mounted.selectInputLead(true);
  expect(renderer.focusRequests).toEqual([]);
  await settle();
  expect(renderer.focusRequests.map((request) => request.id)).toEqual([field.id]);
  mounted.dispose();
});

test("a released widget that is disabled or gone is not restored", async () => {
  const disabled = releasedField();
  disabled.field.enabled(false);
  disabled.mounted.selectInputLead(true);
  await disabled.settle();
  expect(disabled.renderer.focusRequests).toEqual([]);
  disabled.mounted.dispose();

  const gone = releasedField();
  gone.root.remove(gone.field);
  gone.mounted.selectInputLead(true);
  await gone.settle();
  expect(gone.renderer.focusRequests).toEqual([]);
  gone.mounted.dispose();
});

test("a press that focuses another widget in the window wins over the restore", async () => {
  const { renderer, other, mounted, settle } = releasedField();
  mounted.selectInputLead(true);
  renderer.mounts[0].inputs.observeFocus({ id: other.id, focused: true });
  await settle();
  expect(renderer.focusRequests).toEqual([]);
  mounted.dispose();
});

test("losing the lead again before the restore cancels it", async () => {
  const { renderer, mounted, settle } = releasedField();
  mounted.selectInputLead(true);
  mounted.selectInputLead(false);
  await settle();
  expect(renderer.focusRequests).toEqual([]);
  mounted.dispose();
});

// A list, grid or table is one focus stop whose rows never take the focus. A
// browser focuses such a stop when a press lands inside it; shared policy does
// the same, so a renderer with no native focus (Skia) moves the keys there too
// (Filer: a click on the icons after the tree left the tree focused).
const press = (inputs: RecordingRenderer["mounts"][number]["inputs"], id: number) =>
  inputs.event({ type: "pointer", id, phase: "down", ...sample(true) } as never);

test("a press inside a focus-stop container focuses the container, without scrolling", () => {
  const renderer = new RecordingRenderer();
  const row = new Box();
  const list = new Box().focusStop().child(row);
  const mounted = widgetKernel(new Box().child(list)).mount(renderer, "list");
  press(renderer.mounts[0].inputs, row.id);
  expect(renderer.focusRequests.map((request) => [request.id, request.preventScroll])).toEqual([
    [list.id, true],
  ]);
  mounted.dispose();
});

test("a press on a control inside a focus-stop container leaves the focus to the control", () => {
  const renderer = new RecordingRenderer();
  const key = new Button("Copy").focusOnPress(false);
  const field = new Input();
  const list = new Box().focusStop().child(key).child(field);
  const mounted = widgetKernel(list).mount(renderer, "list-controls");
  press(renderer.mounts[0].inputs, key.id);
  press(renderer.mounts[0].inputs, field.id);
  expect(renderer.focusRequests.map((request) => request.id)).not.toContain(list.id);
  mounted.dispose();
});

test("a press inside a capability with its own focusable peer requests no focus", () => {
  const renderer = new RecordingRenderer();
  const inner = new Box();
  const editor = new TestWidgetNode("code-editor").control({ focusStop: true }).append(inner);
  const mounted = editor.mount(renderer, "editor");
  press(renderer.mounts[0].inputs, inner.id);
  expect(renderer.focusRequests).toEqual([]);
  mounted.dispose();
});

test("a renderer whose platform focuses on press (the DOM) is not asked again", () => {
  const renderer = new RecordingRenderer({
    ...new RecordingRenderer().inputConfig,
    pressFocusExecutor: "native-peer",
  });
  const row = new Box();
  const list = new Box().focusStop().child(row);
  const mounted = widgetKernel(list).mount(renderer, "native-list");
  press(renderer.mounts[0].inputs, row.id);
  expect(renderer.focusRequests).toEqual([]);
  mounted.dispose();
});

test("an unclaimed content press releases editing focus while input presses retain it", () => {
  const renderer = new RecordingRenderer();
  const field = new Input();
  const content = new Box().onClick(() => {});
  const root = new Box().children([field, content]);
  const mounted = root.mount(renderer, "content-focus");
  mounted.selectInputLead(true);
  const inputs = requiredFixtureValue(renderer.mounts[0], "content focus mount").inputs;
  try {
    inputs.observeFocus({ id: field.id, focused: true });
    press(inputs, field.id);
    expect(renderer.focusRequests).toEqual([]);
    press(inputs, content.id);
    expect(renderer.focusRequests.map((request) => request.id)).toEqual([null]);
    inputs.observeFocus({ id: field.id, focused: true });
    renderer.focusRequests.length = 0;
    press(inputs, field.id);
    expect(renderer.focusRequests).toEqual([]);
  } finally {
    mounted.dispose();
  }
});

test("native press focus delegates unclaimed content blur to its platform", () => {
  const renderer = new RecordingRenderer({
    ...new RecordingRenderer().inputConfig,
    pressFocusExecutor: "native-peer",
  });
  const field = new Input();
  const content = new Box().onClick(() => {});
  const mounted = new Box().children([field, content]).mount(renderer, "native-content-focus");
  const inputs = requiredFixtureValue(renderer.mounts[0], "native content focus mount").inputs;
  try {
    inputs.observeFocus({ id: field.id, focused: true });
    press(inputs, content.id);
    expect(renderer.focusRequests).toEqual([]);
  } finally {
    mounted.dispose();
  }
});

test("unclaimed content preserves an ordinary keyboard focus owner", () => {
  const renderer = new RecordingRenderer();
  const owner = new Box().tabIndex(0);
  const content = new Box();
  const mounted = new Box().children([owner, content]).mount(renderer, "container-focus");
  mounted.selectInputLead(true);
  try {
    const inputs = requiredFixtureValue(renderer.mounts[0], "ordinary focus mount").inputs;
    inputs.observeFocus({ id: owner.id, focused: true });
    press(inputs, content.id);
    expect(renderer.focusRequests).toEqual([]);
  } finally {
    mounted.dispose();
  }
});

test("unclaimed content releases shared text-area and code-editor editing owners", () => {
  for (const kind of ["text-area", "code-editor"] as const) {
    const renderer = new RecordingRenderer();
    const owner = new TestWidgetNode(kind).control({ focusStop: true });
    const content = new Box();
    const mounted = new Box().children([owner, content]).mount(renderer, "editing-focus");
    mounted.selectInputLead(true);
    try {
      const inputs = requiredFixtureValue(renderer.mounts[0], "editing focus mount").inputs;
      inputs.observeFocus({ id: owner.id, focused: true });
      press(inputs, content.id);
      expect(renderer.focusRequests.map((request) => request.id)).toEqual([null]);
    } finally {
      mounted.dispose();
    }
  }
});

// Closing, moving or resizing a window is not a press on its content: the
// caret stays where it was, so a sheet the close button opened gives the
// keyboard back to the editor.
test("a press on the window's own chrome leaves the caret in its content", () => {
  const renderer = new RecordingRenderer();
  const field = new Input();
  const content = new Box();
  const titlebar = new TestWidgetNode("window-titlebar");
  const body = new TestWidgetNode("window-body");
  body.append(new Box().children([field, content]));
  const root = new TestWidgetNode("box");
  root.append(titlebar);
  root.append(body);
  const mounted = root.mount(renderer, "chrome-focus");
  mounted.selectInputLead(true);
  try {
    const inputs = requiredFixtureValue(renderer.mounts[0], "chrome focus mount").inputs;
    inputs.observeFocus({ id: field.id, focused: true });
    press(inputs, titlebar.id);
    expect(renderer.focusRequests).toEqual([]);
    press(inputs, content.id);
    expect(renderer.focusRequests.map((request) => request.id)).toEqual([null]);
  } finally {
    mounted.dispose();
  }
});

test("picking from a list of suggestions leaves the focus with the field they are for", () => {
  const press = (keysWithOpener: boolean) => {
    const renderer = new RecordingRenderer();
    let picked: unknown = null;
    const list = new ListView<string>()
      .rows([{ id: "string", label: "String" }])
      .onChange((id) => (picked = id));
    const floater = widgetKernel(new Box().child(list)).interactions({ keysWithOpener });
    const mounted = widgetKernel(floater).mount(renderer, "suggestions");
    list.flush();
    const inputs = requiredFixtureValue(renderer.mounts[0], "suggestions mount").inputs;
    const row = requiredFixtureValue(list.childNodes.at(0), "the row");
    inputs.event({ type: "pointer", id: row.id, phase: "down", ...sample(true) } as never);
    inputs.event({ type: "press", id: row.id, clickCount: 1, ...sample(false) } as never);
    mounted.dispose();
    return { picked, focused: renderer.focusRequests.some((request) => request.id === list.id) };
  };
  expect(press(true)).toEqual({ picked: "string", focused: false });
  expect(press(false)).toEqual({ picked: "string", focused: true });
});
