// Form's lifecycle headless: load once, a dialog's answer, the close box.

import { afterEach, expect, test } from "bun:test";
import { Form } from "./form.ts";
import type { WidgetEvent, WidgetId } from "../platform/renderer/types.ts";
import { Box } from "./internal/widgets/box.ts";
import { Button } from "./internal/widgets/button.ts";
import { Text } from "./internal/widgets/text.ts";
import { windowsKeptOpen } from "./internal/window-presenter.ts";
import { recordingEnvironment } from "./test-environment.ts";
import { attachHostServices, memoryWidgetState } from "./internal/host-services.ts";

// Every form here is shown on this environment's recorded window host.
const host = recordingEnvironment();
const env = host.environment;
const shown = host.windows.presented;
afterEach(() => void (shown.length = 0));

const bounds = { left: 10, top: 20, right: 210, bottom: 140, width: 200, height: 120 };
const modifiers = { shift: false, alt: false, ctrl: false, meta: false };
function pointer(id: WidgetId, phase: "down" | "move" | "up"): WidgetEvent {
  return {
    type: "pointer",
    id,
    phase,
    pointerId: 1,
    pointerType: "mouse",
    primary: true,
    button: 0,
    buttons: phase === "up" ? 0 : 1,
    clientX: 35,
    clientY: 55,
    movementX: 0,
    movementY: 0,
    pressure: 0.5,
    bounds,
    modifiers,
  };
}
function press(id: WidgetId): WidgetEvent {
  return {
    type: "press",
    id,
    button: 0,
    clientX: 35,
    clientY: 55,
    clickCount: 1,
    pointerType: "mouse",
    bounds,
    modifiers,
  };
}

test("a form surface counts only its own pointer and press events", () => {
  const local = recordingEnvironment();
  const button = new Button("button");
  const label = new Text("label");
  const surface = new Box().children([button, label]);
  const form = new Form().child(surface).formSurface(surface);
  const seen: string[] = [];
  form.onMouseDown((e) => seen.push(`down ${e.x},${e.y}`));
  form.onMouseMove((e) => seen.push(`move ${e.x},${e.y}`));
  form.onMouseUp((e) => seen.push(`up ${e.x},${e.y}`));
  form.onClick((e) => seen.push(`click ${e.x},${e.y}`));
  local.environment.mount(form);
  const tree = local.renderer.mounts.at(-1)!;

  for (const child of [button, label]) {
    local.renderer.emit(pointer(child.id, "down"), tree);
    local.renderer.emit(pointer(child.id, "move"), tree);
    local.renderer.emit(pointer(child.id, "up"), tree);
    local.renderer.emit(press(child.id), tree);
  }
  expect(seen).toEqual([]);

  tree.inputs.pointerDown({
    press: 1,
    clientX: 35,
    clientY: 55,
    targetWidgets: [surface.id, form.id],
  });
  local.renderer.emit(pointer(surface.id, "down"), tree);
  local.renderer.emit(pointer(surface.id, "move"), tree);
  local.renderer.emit(pointer(surface.id, "up"), tree);
  expect(seen).toEqual(["down 25,35", "move 25,35", "up 25,35"]);
  local.environment.dispose();
});

test("a form surface counts a press armed on that surface", () => {
  const local = recordingEnvironment();
  // A Button surface lets RecordingRenderer deliver a programmatic press;
  // ordinary form surfaces get the same press after their physical stream.
  const surface = new Button("surface");
  const form = new Form().child(surface).formSurface(surface);
  const seen: string[] = [];
  form.onClick((e) => seen.push(`${e.x},${e.y}`));
  local.environment.mount(form);
  const tree = local.renderer.mounts.at(-1)!;
  local.renderer.emit(pointer(surface.id, "down"), tree);
  local.renderer.emit(press(surface.id), tree);
  expect(seen).toEqual(["25,35"]);
  local.environment.dispose();
});

test("a form surface emits no Mouse events while its window is dragging", () => {
  const local = recordingEnvironment();
  const source = new Text("drag").draggable(true);
  const surface = new Box().child(source);
  const form = new Form().child(surface).formSurface(surface);
  const moves: number[] = [];
  form.onMouseMove(() => moves.push(1));
  local.environment.mount(form);
  const tree = local.renderer.mounts.at(-1)!;

  local.renderer.emit(pointer(source.id, "down"), tree);
  local.renderer.emit(
    {
      ...pointer(source.id, "move"),
      clientX: 80,
      movementX: 45,
    },
    tree,
  );
  local.renderer.emit(pointer(surface.id, "move"), tree);
  expect(moves).toEqual([]);
  local.renderer.emit(pointer(source.id, "up"), tree);
  local.renderer.emit(pointer(surface.id, "move"), tree);
  expect(moves).toEqual([1]);
  local.environment.dispose();
});

test("a code-built form keeps its program alive and closes when that lifetime ends", () => {
  const lifetime = new AbortController();
  const form = new Form().show(null, lifetime.signal, undefined, undefined, env);
  expect(windowsKeptOpen(lifetime.signal)).toBe(1);
  form.close();
  expect(windowsKeptOpen(lifetime.signal)).toBe(0);
  const next = new Form().show(null, lifetime.signal, undefined, undefined, env);
  expect(windowsKeptOpen(lifetime.signal)).toBe(1);
  lifetime.abort();
  expect(windowsKeptOpen(lifetime.signal)).toBe(0);
  expect(() => next.show(null, undefined, undefined, undefined, env)).toThrow("closed");
  expect(() => new Form().show(null, lifetime.signal, undefined, undefined, env)).toThrow(
    "has ended",
  );
});

test("Load runs once, with its argument; close runs Unload and ends the form", () => {
  const seen: string[] = [];
  const form = new Form()
    .onLoad((arg) => seen.push(`load ${JSON.stringify(arg)}`))
    .onUnload(() => seen.push("unload"));
  // Not shown yet: nothing to read from a frame, and not closed.
  expect([form.isClosed(), form.isActive(), form.isMinimized()]).toEqual([false, false, false]);
  form.load(3).load(4);
  expect(form.isLoaded()).toBe(true);
  form.close();
  expect(form.isClosed()).toBe(true);
  form.close();
  expect(seen).toEqual(["load 3", "unload"]);
  expect(form.isLoaded()).toBe(false);
  // Done: it loads no more.
  form.load();
  expect(form.isLoaded()).toBe(false);
});

test("show() loads first and centres it; showDialog() is a sheet on its owner", async () => {
  const owner = new Form();
  const loads: string[] = [];
  const form = new Form().onLoad(() => loads.push("load"));
  form.show(null, undefined, undefined, undefined, env);
  expect(loads).toEqual(["load"]);
  expect(shown[0]!.request).toMatchObject({ owner: null, sheet: false, center: true });
  const dialog = new Form();
  const answer = dialog.showDialog({ name: "Ada" }, owner, env);
  expect(shown[1]!.window).toBe(dialog);
  expect(shown[1]!.request).toMatchObject({ owner, sheet: true });
  expect(() => dialog.showDialog()).toThrow(/already loaded/);
  dialog.close({ ok: true });
  expect(await answer).toEqual({ ok: true });
});

test("the close box closes it (Unload first); a dialog closed by its box answers null", async () => {
  let unloads = 0;
  const dialog = new Form().onUnload(() => unloads++);
  const answer = dialog.showDialog(null, null, env);
  shown[0]!.request.closeRequest?.();
  expect(unloads).toBe(1);
  expect(await answer).toBeNull();
});

test("a dialog closed by its own Load never shows", async () => {
  const dialog = new Form();
  dialog.onLoad(() => dialog.close("early"));
  expect(await dialog.showDialog(null, null, env)).toBe("early");
  expect(shown).toHaveLength(0);
});

test("a form with no environment and no hosted owner has no window host", () => {
  expect(() => new Form().show()).toThrow("no window host");
  expect(() => new Form().showDialog()).toThrow("no window host");
  // Shown on its owner's host when it has no environment of its own.
  const owner = new Form();
  env.mount(owner);
  const dialog = new Form();
  void dialog.showDialog(null, owner);
  expect(shown.map((s) => s.window)).toEqual([dialog]);
});

test("a dialog with no window to sheet onto is a modal on the desktop", async () => {
  const dialog = new Form();
  const answer = dialog.showDialog(null, null, env);
  expect(shown[0]!.request).toMatchObject({ owner: null, sheet: false, modal: true });
  dialog.close();
  expect(await answer).toBeNull();
});

test("close() takes a shown form off through its window host, and it is closed at once", () => {
  // A host that mounts what it shows and animates what it closes: it
  // disposes the window only when its departure has run.
  const leaving: Form[] = [];
  const desk = recordingEnvironment(320, true, { host: null });
  attachHostServices(desk.environment, {
    windows: {
      present: (win) => void desk.environment.mount(win),
      close: (win) => void leaving.push(win as Form),
    },
    widgetState: memoryWidgetState(),
  });
  let unloads = 0;
  const form = new Form().onUnload(() => unloads++);
  form.show(null, undefined, undefined, undefined, desk.environment);
  form.close();
  expect(unloads).toBe(1);
  expect(leaving).toEqual([form]);
  // Still on the desktop while it leaves, but closed from the program's side.
  expect(form.lifecycle).toBe("mounted");
  expect(form.isClosed()).toBe(true);
  // Closed is closed: it does not come back while it is still leaving.
  expect(() => form.show(null, undefined, undefined, undefined, desk.environment)).toThrow(
    /was closed/,
  );
  expect(() => form.showDialog(null, null, desk.environment)).toThrow(/was closed/);
  form.dispose();
  // A form never put on a desktop is disposed at once.
  const unshown = new Form();
  unshown.close();
  expect(unshown.lifecycle).toBe("disposed");
});

test("a dialog whose window is disposed without close() answers null", async () => {
  const dialog = new Form();
  const answer = dialog.showDialog(null, null, env);
  dialog.dispose();
  expect(await answer).toBeNull();
});
