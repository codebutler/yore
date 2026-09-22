import { afterEach, expect, test } from "bun:test";
import { RecordingRenderer, type WidgetNode } from "../../../sdk/gui/widget-kernel.ts";
import { setPersistentValueStore } from "../../../sdk/platform/renderer/persistent-storage.ts";
import { Window } from "../../../sdk/gui/toolkit.ts";
import { blankForm } from "./form-model.ts";
import { createWrenchStore } from "./store.ts";
import { buildWrenchView } from "./view.ts";

afterEach(() => setPersistentValueStore({ read: () => null, write: () => false }));

function recordingWindow(renderer: RecordingRenderer, target = "test-window"): Window {
  const root = new Window({ frame: { name: target, noTitlebar: true, noResize: true } });
  const mounted = root.mount(renderer, target);
  root.own(() => mounted.unmount());
  root.reveal(false);
  root.selectInputLead(true);
  return root;
}

function descendants(root: WidgetNode): WidgetNode[] {
  return [root, ...root.childNodes.flatMap(descendants)];
}

function texts(root: WidgetNode): string[] {
  return descendants(root)
    .map((node) => node.state.content.text)
    .filter((text): text is string => typeof text === "string");
}

function setup() {
  const values = new Map<string, string>();
  setPersistentValueStore({
    read: (name) => values.get(name) ?? null,
    write: (name, value) => {
      values.set(name, value);
      return true;
    },
  });
  const renderer = new RecordingRenderer();
  const calls: string[] = [];
  const store = createWrenchStore(blankForm());
  const view = buildWrenchView(recordingWindow(renderer), store, {
    onNewProject: () => calls.push("new"),
    onSave: () => calls.push("save"),
    onClose: () => calls.push("close"),
    onHelp: () => calls.push("help"),
  });
  // The DesignSurface's capture layer is its fourth child (grid, items,
  // chrome, capture) — the same seam design-surface.test.ts drives.
  const capture = view.surface.childNodes[3]!;
  const size = () => store.formSize.get();
  const bounds = () => ({
    left: 0,
    top: 0,
    width: size().width,
    height: size().height,
    right: size().width,
    bottom: size().height,
  });
  function pointer(phase: "down" | "move" | "up", x: number, y: number, shift = false) {
    if (phase === "down") renderer.commandResults.push({ type: "rect", rect: bounds() });
    renderer.emit({
      type: "pointer",
      id: capture.id,
      phase,
      pointerId: 1,
      pointerType: "mouse",
      primary: true,
      button: 0,
      buttons: phase === "up" ? 0 : 1,
      clientX: x,
      clientY: y,
      pressure: 0.5,
      bounds: bounds(),
      modifiers: { ctrl: false, meta: false, shift, alt: false },
    });
  }
  function key(key: string, mods: Partial<{ meta: boolean; inText: boolean }> = {}) {
    return renderer.mounts[0]!.inputs.key({
      kind: "down",
      key,
      code: key,
      keyCode: 0,
      location: 0,
      repeat: false,
      shift: false,
      alt: false,
      ctrl: false,
      meta: mods.meta ?? false,
      inText: mods.inText ?? false,
      composing: false,
      preventDefault() {},
      consume() {},
    });
  }
  const wrappers = () => view.surface.childNodes[1]!.childNodes;
  return { renderer, store, view, calls, pointer, key, wrappers };
}

test("the IDE shell retains a menubar, the Toolbox panel, the design tab, and the status readout", () => {
  const s = setup();
  expect(s.renderer.mounts).toHaveLength(1);
  const all = texts(s.view.root);
  for (const label of ["File", "Edit", "View", "Help"]) expect(all).toContain(label);
  for (const row of ["Pointer", "Label", "CommandButton"]) expect(all).toContain(row);
  expect(all).toContain("Toolbox");
  expect(all).toContain("Form1 [Design]");
  expect(all).toContain("Form1 — 480 × 320");
  const surface = s.view.surface;
  expect(surface.state.layout.width).toEqual({ unit: "px", value: 480 });
  expect(surface.state.layout.height).toEqual({ unit: "px", value: 320 });
  s.view.dispose();
});

test("click-to-place and draw-to-size land in the model as real retained control widgets", () => {
  const s = setup();
  s.store.armCreate("button");
  expect(texts(s.view.root)).toContain("Click or drag on the form to place a CommandButton");
  s.pointer("down", 43, 61);
  s.pointer("up", 43, 61);
  const [button] = s.store.doc.get().controls;
  expect(button).toMatchObject({ name: "Command1", x: 40, y: 60, width: 100, height: 30 });
  expect(s.store.tool.get()).toEqual({ kind: "pointer" });
  expect(s.store.selection.get()).toEqual([button!.id]);
  expect(texts(s.view.root)).toContain("Command1 — 40, 60 × 100 × 30");
  // The wrapper hosts a real Button widget carrying the caption.
  expect(s.wrappers()).toHaveLength(1);
  const buttonNode = descendants(s.wrappers()[0]!).find((n) => n.kind === "button");
  expect(buttonNode?.state.content.text).toBe("Command1");
  expect(s.wrappers()[0]!.state.semantics.inert).toBe(true);

  s.store.armCreate("label");
  s.pointer("down", 200, 100);
  s.pointer("move", 290, 150);
  s.pointer("up", 290, 150);
  const label = s.store.doc.get().controls[1];
  expect(label).toMatchObject({ name: "Label1", x: 200, y: 100, width: 90, height: 50 });
  expect(s.wrappers()).toHaveLength(2);
  s.view.dispose();
});

test("move, resize, and the form grip commit one change each and keep the widget alive", () => {
  const s = setup();
  s.store.armCreate("button");
  s.pointer("down", 40, 60);
  s.pointer("up", 40, 60);
  const wrapper = s.wrappers()[0]!;
  const id = s.store.doc.get().controls[0]!.id;

  s.pointer("down", 80, 75);
  s.pointer("move", 102, 98);
  s.pointer("up", 102, 98);
  expect(s.store.doc.get().controls[0]).toMatchObject({ x: 60, y: 80 });
  expect(s.wrappers()[0]).toBe(wrapper);
  expect(wrapper.state.layout.left).toEqual({ unit: "px", value: 60 });

  // South-east handle of the (single) selection: 60,80 100×30 → corner 160,110.
  expect(s.store.selection.get()).toEqual([id]);
  s.pointer("down", 160, 110);
  s.pointer("move", 202, 133);
  s.pointer("up", 202, 133);
  expect(s.store.doc.get().controls[0]).toMatchObject({ x: 60, y: 80, width: 140, height: 50 });
  expect(s.wrappers()[0]).toBe(wrapper);
  expect(wrapper.state.layout.width).toEqual({ unit: "px", value: 140 });

  // The bottom-right grip resizes the form itself.
  s.pointer("down", 475, 315);
  s.pointer("move", 528, 384);
  s.pointer("up", 528, 384);
  expect(s.store.formSize.get()).toEqual({ width: 530, height: 390 });
  expect(s.view.surface.state.layout.width).toEqual({ unit: "px", value: 530 });
  s.store.selection.set([]);
  expect(texts(s.view.root)).toContain("Form1 — 530 × 390");
  s.view.dispose();
});

test("keymap: Delete removes the selection, mod+A selects all, Escape returns to the pointer, typing wins", () => {
  const s = setup();
  s.store.armCreate("label");
  s.pointer("down", 20, 20);
  s.pointer("up", 20, 20);
  s.store.armCreate("label");
  s.pointer("down", 20, 80);
  s.pointer("up", 20, 80);
  expect(s.store.doc.get().controls).toHaveLength(2);
  s.store.selection.set([]);
  expect(s.key("a", { meta: true }).handled).toBe(true);
  expect(s.store.selected.get()).toHaveLength(2);
  expect(s.key("Delete", { inText: true }).handled).toBe(false);
  expect(s.store.doc.get().controls).toHaveLength(2);
  expect(s.key("Delete").handled).toBe(true);
  expect(s.store.doc.get().controls).toHaveLength(0);
  expect(s.wrappers()).toHaveLength(0);
  s.store.armCreate("button");
  expect(s.key("Escape").handled).toBe(true);
  expect(s.store.tool.get()).toEqual({ kind: "pointer" });
  s.view.dispose();
});

test("dispose empties the window and leaves the frame mounted", () => {
  const s = setup();
  s.view.dispose();
  expect(s.view.root.lifecycle).toBe("mounted");
  expect(s.view.root.childNodes).toHaveLength(0);
});
